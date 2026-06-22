/* ───────────────────────────────────────────────────────────────────────
   CRM auto-heal — same architecture as sales/payments healing.

   Heuristic difference vs sales/payments:
     Customer acquisition is sparse — many days have 0 new customers
     legitimately. So instead of a (DATE, branch) signal, CRM detection
     rolls up to (MONTH, branch_id). A cell is "missing" when:

       - the branch is "active" (appeared in crm.branch_day_sync with
         customer_count > 0 in the last ACTIVITY_WINDOW_MONTHS months)
       - a peer branches (>= MIN_PEERS) got >= MIN_PEER_CUSTOMERS in that
         month
       - this branch's customer_count for the same month is 0

     Heal action = syncMonth(yyyyMM), which re-fetches the month from
     MSSQL and UPSERTs into crm.customers. branch_day_sync is refreshed
     atomically inside the storage transaction.

     The heal queue still stores rows at (created_date, branch_id) for
     parity with sales/payments — we use the FIRST day of the suspect
     month as the marker.

   Backoff: 10m → 30m → 1h → 2h → 6h → 12h → 24h → stuck.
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
    const sql = `
        WITH active_branches AS (
            /* branch was active in the recent window */
            SELECT DISTINCT branch_id
              FROM crm.branch_day_sync
             WHERE created_date >= (DATE_TRUNC('month', CURRENT_DATE)
                                    - ($2 || ' months')::interval)::date
               AND customer_count > 0
               AND branch_id IS NOT NULL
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
            ON CONFLICT (created_date, branch_id) DO UPDATE
               SET status = 'pending', attempt_count = 0,
                   next_attempt_at = NOW(), last_error = NULL
             WHERE branch_heal_queue.status IN ('healed', 'stuck')
               AND COALESCE(branch_heal_queue.last_attempt_at,
                            branch_heal_queue.healed_at,
                            branch_heal_queue.first_detected_at) < NOW() - INTERVAL '6 hours'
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
    const reaped = await reapHealedRows();

    const dueRes = await pool.query(`
        SELECT created_date, branch_id, attempt_count
          FROM crm.branch_heal_queue
         WHERE status = 'pending'
           AND next_attempt_at <= NOW()
         ORDER BY next_attempt_at ASC
         LIMIT $1
    `, [MAX_HEALS_PER_CYCLE]);

    if (dueRes.rowCount === 0) {
        return { reaped, attempts: 0, healed: 0, stillPending: 0, stuck: 0 };
    }

    /* Group by month — one syncMonth() covers all branches for that month. */
    const byMonth = new Map();
    for (const row of dueRes.rows) {
        const monthKey = (row.created_date instanceof Date
            ? row.created_date.toISOString().slice(0, 7)
            : String(row.created_date).slice(0, 7));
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
    return { reaped, attempts, healed, stillPending, stuck };
};

/** List queue for admin diagnostics — mirrors sales/payments listHealQueue. */
export const listHealQueue = async ({ status = 'active', limit = 200 } = {}) => {
    const cap = Math.min(Math.max(1, Number(limit) || 200), 1000);
    let where = '';
    if (status === 'pending')      where = `WHERE status = 'pending'`;
    else if (status === 'stuck')   where = `WHERE status = 'stuck'`;
    else if (status === 'healed')  where = `WHERE status = 'healed'`;
    else if (status === 'active')  where = `WHERE status IN ('pending', 'stuck')`;
    const { rows } = await pool.query(`
        SELECT q.created_date, q.branch_id, b.code AS branch_code,
               q.status, q.attempt_count,
               q.first_detected_at, q.last_attempt_at, q.next_attempt_at,
               q.healed_at, q.healed_count, q.last_error
          FROM crm.branch_heal_queue q
          LEFT JOIN core.branches b ON b.id = q.branch_id
         ${where}
         ORDER BY q.first_detected_at DESC
         LIMIT $1
    `, [cap]);
    return rows;
};
