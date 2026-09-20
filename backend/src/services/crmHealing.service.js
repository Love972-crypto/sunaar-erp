/* ───────────────────────────────────────────────────────────────────────
   CRM auto-heal — same architecture as sales/payments healing.

   Heuristic difference vs sales/payments:
     Customer acquisition is sparse — many days have 0 new customers
     legitimately. So instead of a (DATE, branch) signal, CRM detection
     rolls up to (MONTH, branch_id). A cell is "missing" when:

       - the branch is on the active roster (core.v_active_branches with
         is_active = TRUE and an opening date) and is "live" (appeared in
         crm.branch_day_sync with customer_count > 0 in the last
         ACTIVITY_WINDOW_MONTHS months)
       - a peer branches (>= MIN_PEERS) got >= MIN_PEER_CUSTOMERS in that
         month
       - this branch's customer_count for the same month is 0
       - the month is not earlier than that branch's opening month or its
         first known activity, whichever is later

     Heal action = syncMonth(yyyyMM), which re-fetches the month from
     MSSQL and UPSERTs into crm.customers. branch_day_sync is refreshed
     atomically inside the storage transaction.

     The heal queue still stores rows at (created_date, branch_id) for
     parity with sales/payments — we use the FIRST day of the suspect
     month as the marker.

   Backoff: 10m → 30m → 1h → 2h → 6h → 12h → 24h → stuck.
   Terminal rows stay terminal; they are never reopened on a timer.
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import { syncMonth } from './crmStorage.service.js';

const BACKOFF_MINUTES = [10, 30, 60, 120, 360, 720, 1440];
const MAX_ATTEMPTS    = BACKOFF_MINUTES.length;

const LOOKBACK_MONTHS         = Number(process.env.CRM_HEAL_LOOKBACK_MONTHS         || 12);
const ACTIVITY_WINDOW_MONTHS  = Number(process.env.CRM_HEAL_ACTIVITY_WINDOW_MONTHS  || 3);
const MIN_PEERS               = Number(process.env.CRM_HEAL_MIN_PEERS               || 2);
const MIN_PEER_CUSTOMERS      = Number(process.env.CRM_HEAL_MIN_PEER_CUSTOMERS      || 5);
const MAX_HEALS_PER_CYCLE     = Number(process.env.CRM_HEAL_MAX_PER_CYCLE           || 3);

/** Detect (month, branch_id) cells where a normally-active branch shows
 *  zero customers but peers got plenty. Queue them at the 1st of the
 *  month. */
export const detectAndQueueMissing = async () => {
    /* ROSTER (W2-10): which showrooms exist comes from the roster view, not
       from branch_day_sync (the table whose gaps this hunts). The view exposes
       is_active without filtering on it, so a closed showroom and a registered,
       not-yet-trading one (active_since NULL) are dropped here explicitly.
       Liveness is still customer_count > 0 within the activity window, and the
       floor month is the later of the opening month and the first activity
       month, so no month before a showroom opened is ever queued. Same shape
       as paymentsHealing.service.js. */
    const sql = `
        WITH active_branches AS (
            SELECT v.id AS branch_id,
                   GREATEST(
                       DATE_TRUNC('month', v.active_since)::date,
                       (SELECT DATE_TRUNC('month', MIN(s.created_date))::date
                          FROM crm.branch_day_sync s
                         WHERE s.branch_id = v.id)
                   ) AS first_active_month
              FROM core.v_active_branches v
             WHERE v.is_active = TRUE
               AND v.active_since IS NOT NULL
               AND EXISTS (SELECT 1 FROM crm.branch_day_sync s
                            WHERE s.branch_id = v.id
                              AND s.created_date >= (
                                      DATE_TRUNC('month', CURRENT_DATE)
                                      - ($2 || ' months')::interval
                                  )::date
                              AND s.customer_count > 0)
        ),
        peer_months AS (
            /* months where >= MIN_PEERS branches each got >= MIN_PEER_CUSTOMERS */
            SELECT TO_CHAR(created_date, 'YYYY-MM-01')::date AS month_start
              FROM crm.branch_day_sync
             WHERE created_date >= (DATE_TRUNC('month', CURRENT_DATE)
                                    - ($1 || ' months')::interval)::date
               AND created_date  < DATE_TRUNC('month', CURRENT_DATE)::date  -- skip current month
             GROUP BY TO_CHAR(created_date, 'YYYY-MM-01')::date,
                      branch_id
            HAVING SUM(customer_count) >= $4
               AND branch_id IS NOT NULL
        ),
        active_peer_months AS (
            SELECT month_start
              FROM peer_months
             GROUP BY month_start
            HAVING COUNT(*) >= $3
        ),
        expected AS (
            SELECT pm.month_start, ab.branch_id
              FROM active_peer_months pm
             CROSS JOIN active_branches ab
             WHERE pm.month_start >= ab.first_active_month
        ),
        branch_month_totals AS (
            SELECT TO_CHAR(created_date, 'YYYY-MM-01')::date AS month_start,
                   branch_id,
                   SUM(customer_count)::int                  AS month_count
              FROM crm.branch_day_sync
             GROUP BY 1, 2
        ),
        missing AS (
            SELECT e.month_start, e.branch_id
              FROM expected e
              LEFT JOIN branch_month_totals t
                ON t.month_start = e.month_start
               AND t.branch_id   = e.branch_id
             WHERE COALESCE(t.month_count, 0) = 0
        )
        INSERT INTO crm.branch_heal_queue (created_date, branch_id)
        SELECT month_start, branch_id FROM missing
            /* Existing pending/healed/stuck rows keep their state. Reopening
               legitimate zero-customer months every six hours caused an
               endless loop of expensive historical SP pulls. */
            ON CONFLICT (created_date, branch_id) DO NOTHING
        RETURNING created_date, branch_id
    `;
    const r = await pool.query(sql, [
        LOOKBACK_MONTHS,
        ACTIVITY_WINDOW_MONTHS,
        MIN_PEERS,
        MIN_PEER_CUSTOMERS,
    ]);
    return { queued: r.rowCount || 0 };
};

/** Remove queue rows that predate the branch's first known CRM activity.
 *  These are derived diagnostics, not customer data, and can never heal:
 *  the showroom had no customer stream yet. If older data is later
 *  backfilled, first_active_month moves and normal detection can recreate
 *  any then-valid gap. */
export const prunePreActivityQueueRows = async () => {
    const r = await pool.query(`
        WITH first_activity AS (
            SELECT branch_id,
                   DATE_TRUNC('month', MIN(created_date))::date AS first_active_month
              FROM crm.branch_day_sync
             WHERE branch_id IS NOT NULL
             GROUP BY branch_id
        )
        DELETE FROM crm.branch_heal_queue q
              USING first_activity f
         WHERE q.branch_id = f.branch_id
           AND q.created_date < f.first_active_month
    `);
    return r.rowCount || 0;
};

/** Mark already-healed cells (manual fix or prior cycle) as healed. */
const reapHealedRows = async () => {
    const r = await pool.query(`
        UPDATE crm.branch_heal_queue q
           SET status         = 'healed',
               healed_at      = NOW(),
               healed_count   = mt.month_count
          FROM (
            SELECT TO_CHAR(created_date, 'YYYY-MM-01')::date AS month_start,
                   branch_id,
                   SUM(customer_count)::int                  AS month_count
              FROM crm.branch_day_sync
             GROUP BY 1, 2
          ) mt
         WHERE q.status = 'pending'
           AND mt.month_start = q.created_date
           AND mt.branch_id   = q.branch_id
           AND mt.month_count > 0
    `);
    return r.rowCount || 0;
};

export const processHealQueue = async () => {
    const pruned = await prunePreActivityQueueRows();
    const reaped = await reapHealedRows();

    /* ROSTER (W2-10): only a showroom still on the active roster, and only
       for a month that ends after it opened, is worked. A cell queued before
       a showroom closed stays as recorded; the source is never re-run for it.
       Same eligibility idea as paymentsHealing.service.js, at month grain. */
    const dueRes = await pool.query(`
        SELECT TO_CHAR(q.created_date, 'YYYY-MM-DD') AS created_date,
               q.branch_id,
               q.attempt_count
          FROM crm.branch_heal_queue q
          JOIN core.v_active_branches v ON v.id = q.branch_id AND v.is_active = TRUE
         WHERE q.status = 'pending'
           AND q.next_attempt_at <= NOW()
           AND v.active_since IS NOT NULL
           AND v.active_since < (q.created_date + INTERVAL '1 month')
         ORDER BY q.next_attempt_at ASC
         LIMIT $1
    `, [MAX_HEALS_PER_CYCLE]);

    if (dueRes.rowCount === 0) {
        return {
            pruned,
            reaped,
            attempts: 0,
            healed: 0,
            stillPending: 0,
            stuck: 0,
        };
    }

    /* Group by month — one syncMonth() covers all branches for that month. */
    const byMonth = new Map();
    for (const row of dueRes.rows) {
        const monthKey = String(row.created_date).slice(0, 7);
        if (!byMonth.has(monthKey)) byMonth.set(monthKey, []);
        byMonth.get(monthKey).push({
            branch_id:    row.branch_id,
            created_date: row.created_date,
            attempt_count: row.attempt_count,
        });
    }

    let healed = 0, stillPending = 0, stuck = 0, attempts = 0;
    for (const [yyyyMM, cells] of byMonth) {
        attempts += cells.length;
        let syncError = null;
        try {
            await syncMonth(yyyyMM, 'auto-heal');
        } catch (err) {
            syncError = err.message || String(err);
            console.warn(`[crm-heal] syncMonth(${yyyyMM}) failed: ${syncError}`);
        }

        for (const cell of cells) {
            const check = await pool.query(`
                SELECT COALESCE(SUM(customer_count), 0)::int AS c
                  FROM crm.branch_day_sync
                 WHERE branch_id = $1
                   AND created_date >= $2::date
                   AND created_date  < ($2::date + INTERVAL '1 month')
            `, [cell.branch_id, cell.created_date]);
            const count = Number(check.rows[0]?.c || 0);

            if (count > 0) {
                await pool.query(`
                    UPDATE crm.branch_heal_queue
                       SET status          = 'healed',
                           healed_at       = NOW(),
                           healed_count    = $3,
                           last_attempt_at = NOW(),
                           attempt_count   = attempt_count + 1,
                           last_error      = NULL
                     WHERE created_date = $1 AND branch_id = $2
                `, [cell.created_date, cell.branch_id, count]);
                healed++;
            } else {
                const nextAttempt = cell.attempt_count + 1;
                if (nextAttempt >= MAX_ATTEMPTS) {
                    await pool.query(`
                        UPDATE crm.branch_heal_queue
                           SET status          = 'stuck',
                               last_attempt_at = NOW(),
                               attempt_count   = $3,
                               last_error      = $4
                         WHERE created_date = $1 AND branch_id = $2
                    `, [cell.created_date, cell.branch_id, nextAttempt,
                        syncError || `Still 0 customers after ${nextAttempt} attempts — branch may legitimately have had none.`]);
                    stuck++;
                } else {
                    const minutes = BACKOFF_MINUTES[nextAttempt] || BACKOFF_MINUTES[BACKOFF_MINUTES.length - 1];
                    await pool.query(`
                        UPDATE crm.branch_heal_queue
                           SET last_attempt_at = NOW(),
                               attempt_count   = $3,
                               next_attempt_at = NOW() + ($4 || ' minutes')::interval,
                               last_error      = $5
                         WHERE created_date = $1 AND branch_id = $2
                    `, [cell.created_date, cell.branch_id, nextAttempt, minutes,
                        syncError || `Still 0 customers after attempt ${nextAttempt} — retrying in ${minutes}m.`]);
                    stillPending++;
                }
            }
        }
    }
    return { pruned, reaped, attempts, healed, stillPending, stuck };
};

/** List queue for admin diagnostics — mirrors sales/payments listHealQueue. */
export const listHealQueue = async ({ status = 'active', limit = 200 } = {}) => {
    const cap = Math.min(Math.max(1, Number(limit) || 200), 1000);
    let where = '';
    if (status === 'pending')      where = `AND q.status = 'pending'`;
    else if (status === 'stuck')   where = `AND q.status = 'stuck'`;
    else if (status === 'healed')  where = `AND q.status = 'healed'`;
    else if (status === 'active')  where = `AND q.status IN ('pending', 'stuck')`;

    /* ROSTER (W2-10): list exactly the cells processHealQueue may work, a
       showroom on the active roster for a month ending after it opened. A
       closed showroom is never shown as pending or stuck. */
    const { rows } = await pool.query(`
        SELECT q.created_date, q.branch_id, b.code AS branch_code,
               q.status, q.attempt_count,
               q.first_detected_at, q.last_attempt_at, q.next_attempt_at,
               q.healed_at, q.healed_count, q.last_error
          FROM crm.branch_heal_queue q
          JOIN core.v_active_branches b ON b.id = q.branch_id AND b.is_active = TRUE
         WHERE b.active_since IS NOT NULL
           AND b.active_since < (q.created_date + INTERVAL '1 month')
         ${where}
         ORDER BY q.first_detected_at DESC
         LIMIT $1
    `, [cap]);
    return rows;
};
