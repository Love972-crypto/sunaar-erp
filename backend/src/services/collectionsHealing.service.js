/* ───────────────────────────────────────────────────────────────────────
   Collections auto-heal — mirror of salesHealing, month-grained.
   Detects (month, branch) cells that look missing vs peers and re-fetches
   the month from MSSQL. "no collection silently slips."
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import { syncMonth } from './collections.service.js';

const BACKOFF_MINUTES = [30, 60, 120, 360, 720, 1440];
const MAX_ATTEMPTS    = BACKOFF_MINUTES.length;

const LOOKBACK_DAYS     = Number(process.env.COLL_HEAL_LOOKBACK_DAYS   || 400);  // ~13 months of month-start cells
const ACTIVITY_WINDOW   = Number(process.env.COLL_HEAL_ACTIVITY_WINDOW || 120);
const MIN_PEERS_ON_DATE = Number(process.env.COLL_HEAL_MIN_PEERS       || 2);
const MAX_HEALS_PER_CYCLE = Number(process.env.COLL_HEAL_MAX_PER_CYCLE || 4);

export const detectAndQueueMissing = async () => {
    const r = await pool.query(`
        WITH active_branches AS (
            /* FIX 2026-08-19 — roster from core.v_active_branches, liveness
               from the FACT table, and an opening-date floor. Same shape as
               salesHealing.service.js; see the full note there.
               EXTRA REASON HERE: liveness used to test value_total > 0, but
               collectionsStorage computes collection_value = COLLECTION -
               NEW_ENROLLMENT, which is 0 for a brand-new showroom. N18 had
               5 branch_day_sync cells all sitting at value_total = 0, so
               this healer could not see it at all while thrashing on JMI.
               Presence of a daily_performance row is the honest signal. */
            SELECT v.code AS branch_code,
                   GREATEST(
                       v.active_since,
                       (SELECT MIN(d.collection_date) FROM collections.daily_performance d
                         WHERE d._branch_id = v.id)
                   ) AS floor_date
              FROM core.v_active_branches v
             /* ROSTER (W2-10): the view exposes the flag without filtering
                on it, so a closed showroom is dropped here explicitly. */
             WHERE v.is_active = TRUE
               AND v.active_since IS NOT NULL
               AND EXISTS (SELECT 1 FROM collections.daily_performance d
                            WHERE d._branch_id = v.id
                              AND d.collection_date >= CURRENT_DATE - ($2 || ' days')::interval)
        ),
        peer_dates AS (
            SELECT sale_date FROM collections.branch_day_sync
             WHERE sale_date BETWEEN CURRENT_DATE - ($1 || ' days')::interval AND CURRENT_DATE
               AND value_total > 0
             GROUP BY sale_date HAVING COUNT(DISTINCT branch_code) >= $3
        ),
        expected AS (
            SELECT pd.sale_date, ab.branch_code
              FROM peer_dates pd CROSS JOIN active_branches ab
             WHERE ab.floor_date IS NOT NULL AND pd.sale_date >= ab.floor_date
        ),
        missing AS (
            SELECT e.sale_date, e.branch_code FROM expected e
            LEFT JOIN collections.branch_day_sync s ON s.sale_date=e.sale_date AND s.branch_code=e.branch_code
             WHERE s.branch_code IS NULL OR COALESCE(s.value_total,0) = 0
        )
        INSERT INTO collections.branch_heal_queue (sale_date, branch_code)
        SELECT sale_date, branch_code FROM missing
            ON CONFLICT (sale_date, branch_code) DO UPDATE
               SET status = 'pending', attempt_count = 0,
                   next_attempt_at = NOW(), last_error = NULL
             WHERE branch_heal_queue.status IN ('healed', 'stuck')
               AND COALESCE(branch_heal_queue.last_attempt_at,
                            branch_heal_queue.healed_at,
                            branch_heal_queue.first_detected_at) < NOW() - INTERVAL '6 hours'
        RETURNING sale_date
    `, [LOOKBACK_DAYS, ACTIVITY_WINDOW, MIN_PEERS_ON_DATE]);
    return { queued: r.rowCount || 0 };
};

const reapHealedRows = async () => {
    const r = await pool.query(`
        UPDATE collections.branch_heal_queue q
           SET status='healed', healed_at=NOW(), healed_value=s.value_total
          FROM collections.branch_day_sync s
         WHERE q.status='pending' AND s.sale_date=q.sale_date AND s.branch_code=q.branch_code AND s.value_total>0
    `);
    return r.rowCount || 0;
};

export const processHealQueue = async () => {
    const reaped = await reapHealedRows();
    /* ROSTER (W2-10): only a showroom still on the active roster, and only
       from the month it opened, is worked. Same eligibility as
       stockHealing.service.js, at month grain. */
    const dueRes = await pool.query(`
        SELECT q.sale_date, q.branch_code, q.attempt_count FROM collections.branch_heal_queue q
          JOIN core.v_active_branches v ON v.code = q.branch_code AND v.is_active = TRUE
         WHERE q.status='pending' AND q.next_attempt_at <= NOW()
           AND v.active_since IS NOT NULL AND DATE_TRUNC('month', v.active_since) <= q.sale_date
         ORDER BY q.next_attempt_at ASC LIMIT $1
    `, [MAX_HEALS_PER_CYCLE]);
    if (dueRes.rowCount === 0) return { reaped, attempts: 0, healed: 0, stillPending: 0, stuck: 0 };

    /* group by month (sale_date = month start) → one syncMonth per month */
    const byMonth = new Map();
    for (const row of dueRes.rows) {
        const dateKey = row.sale_date.toISOString().slice(0, 10);
        const monthKey = dateKey.slice(0, 7);
        if (!byMonth.has(monthKey)) byMonth.set(monthKey, []);
        byMonth.get(monthKey).push({ sale_date: dateKey, branch_code: row.branch_code, attempt_count: row.attempt_count });
    }

    let healed = 0, stillPending = 0, stuck = 0, attempts = 0;
    for (const [monthKey, cells] of byMonth) {
        attempts += cells.length;
        let syncError = null;
        try { await syncMonth(monthKey, { source: 'auto-heal' }); }
        catch (err) { syncError = err.message || String(err); console.warn(`[coll-heal] syncMonth(${monthKey}) failed: ${syncError}`); }

        for (const cell of cells) {
            const checkRes = await pool.query(
                `SELECT COALESCE(value_total,0)::numeric(18,2) AS v FROM collections.branch_day_sync WHERE sale_date=$1 AND branch_code=$2`,
                [cell.sale_date, cell.branch_code]);
            const value = Number(checkRes.rows[0]?.v || 0);
            if (value > 0) {
                await pool.query(`UPDATE collections.branch_heal_queue SET status='healed', healed_at=NOW(), healed_value=$3, last_attempt_at=NOW(), attempt_count=attempt_count+1, last_error=NULL WHERE sale_date=$1 AND branch_code=$2`,
                    [cell.sale_date, cell.branch_code, value]);
                healed += 1;
            } else {
                const nextAttempt = cell.attempt_count + 1;
                if (nextAttempt >= MAX_ATTEMPTS) {
                    await pool.query(`UPDATE collections.branch_heal_queue SET status='stuck', last_attempt_at=NOW(), attempt_count=$3, last_error=$4 WHERE sale_date=$1 AND branch_code=$2`,
                        [cell.sale_date, cell.branch_code, nextAttempt, syncError || `Still empty after ${nextAttempt} attempts.`]);
                    stuck += 1;
                } else {
                    const minutes = BACKOFF_MINUTES[nextAttempt] || BACKOFF_MINUTES[BACKOFF_MINUTES.length - 1];
                    await pool.query(`UPDATE collections.branch_heal_queue SET last_attempt_at=NOW(), attempt_count=$3, next_attempt_at=NOW() + ($4 || ' minutes')::interval, last_error=$5 WHERE sale_date=$1 AND branch_code=$2`,
                        [cell.sale_date, cell.branch_code, nextAttempt, minutes, syncError || `Retrying in ${minutes}m.`]);
                    stillPending += 1;
                }
            }
        }
    }
    return { reaped, attempts, healed, stillPending, stuck };
};

export const listHealQueue = async ({ status = 'active', limit = 200 } = {}) => {
    const cap = Math.min(Math.max(1, Number(limit) || 200), 1000);
    let where = '';
    if (status === 'pending') where = `AND q.status='pending'`;
    else if (status === 'stuck') where = `AND q.status='stuck'`;
    else if (status === 'healed') where = `AND q.status='healed'`;
    else if (status === 'active') where = `AND q.status IN ('pending','stuck')`;
    /* ROSTER (W2-10): list and count exactly the cells processHealQueue may
       work — a showroom on the active roster, from the month it opened. */
    const eligible = `JOIN core.v_active_branches v ON v.code = q.branch_code AND v.is_active = TRUE
         WHERE v.active_since IS NOT NULL AND DATE_TRUNC('month', v.active_since) <= q.sale_date`;
    const { rows } = await pool.query(`
        SELECT q.sale_date, q.branch_code, q.status, q.attempt_count, q.first_detected_at, q.last_attempt_at, q.next_attempt_at, q.healed_at, q.healed_value, q.last_error
          FROM collections.branch_heal_queue q ${eligible} ${where}
         ORDER BY q.status ASC, q.first_detected_at DESC LIMIT $1`, [cap]);
    const summary = await pool.query(`SELECT q.status, COUNT(*)::int AS n FROM collections.branch_heal_queue q ${eligible} GROUP BY q.status`);
    const counts = { pending: 0, healed: 0, stuck: 0 };
    for (const r of summary.rows) counts[r.status] = Number(r.n) || 0;
    return { rows, counts };
};
