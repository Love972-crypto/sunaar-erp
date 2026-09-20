/* ───────────────────────────────────────────────────────────────────────
   Payments auto-heal — same design as sales auto-heal.

   Problem:
     A showroom server / network can be down at sync time. HO MSSQL
     returns no rows for that (date, branch) cell. PG sync looks
     "successful" because OTHER branches arrived. The cell stays empty
     until someone notices.

   ALSO solves the "EOD-tomorrow corrects today's bills" case:
     RSO updates yesterday's bills today before EOD → heal runs
     again on yesterday's date → fresh syncDate(yesterday) pulls
     the corrected rows. branch_day_sync value_total updates,
     cell marked healed.

   Solution mirrors sales:
     1. detectAndQueueMissing() — scan payments.branch_day_sync for
        cells that look missing (cross-branch + trailing-activity).
        Upsert into payments.branch_heal_queue.
     2. processHealQueue() — pick due `pending` cells, call
        syncDate(invoice_date). After sync, recheck branch_day_sync —
        if value > 0 → healed, else exponential backoff next attempt.

   Backoff ladder (minutes): 10, 30, 60, 120, 360, 720, 1440.
   After MAX_ATTEMPTS → status='stuck' (admin investigates).
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import { syncDate } from './payments.service.js';

const BACKOFF_MINUTES = [10, 30, 60, 120, 360, 720, 1440];
const MAX_ATTEMPTS    = BACKOFF_MINUTES.length;

const LOOKBACK_DAYS     = Number(process.env.PAYMENTS_HEAL_LOOKBACK_DAYS     || 30);
const ACTIVITY_WINDOW   = Number(process.env.PAYMENTS_HEAL_ACTIVITY_WINDOW   || 14);
const MIN_PEERS_ON_DATE = Number(process.env.PAYMENTS_HEAL_MIN_PEERS_ON_DATE || 2);
const MAX_HEALS_PER_CYCLE = Number(process.env.PAYMENTS_HEAL_MAX_PER_CYCLE || 5);

/** Find missing (date, branch) cells and queue them. */
export const detectAndQueueMissing = async () => {
    const sql = `
        WITH active_branches AS (
            /* FIX 2026-08-19 — roster from core.v_active_branches, liveness
               from the FACT table, and an opening-date floor. Previously
               this derived "which branches exist" from branch_day_sync, the
               very table whose gaps it hunts, so a branch that never synced
               was invisible to its own healer; and with no floor it queued
               every branch on every peer date, including dates before the
               branch opened (JMI 25 + N18 28 un-healable cells, re-armed
               every 6 hours by the ON CONFLICT below). Same shape as
               salesHealing.service.js — see the full note there. */
            SELECT v.code AS branch_code,
                   GREATEST(
                       v.active_since,
                       (SELECT MIN(c.invoice_date) FROM payments.collections c
                         WHERE c._branch_id = v.id)
                   ) AS floor_date
              FROM core.v_active_branches v
             /* ROSTER (W2-10): the view exposes the flag without filtering
                on it, so a closed showroom is dropped here explicitly. */
             WHERE v.is_active = TRUE
               AND v.active_since IS NOT NULL
               AND EXISTS (SELECT 1 FROM payments.collections c
                            WHERE c._branch_id = v.id
                              AND c.invoice_date >= CURRENT_DATE - ($2 || ' days')::interval)
        ),
        peer_dates AS (
            SELECT invoice_date
              FROM payments.branch_day_sync
             WHERE invoice_date BETWEEN CURRENT_DATE - ($1 || ' days')::interval
                                    AND CURRENT_DATE - INTERVAL '1 day'
               AND value_total > 0
             GROUP BY invoice_date
            HAVING COUNT(DISTINCT branch_code) >= $3
        ),
        expected AS (
            SELECT pd.invoice_date, ab.branch_code
              FROM peer_dates pd
             CROSS JOIN active_branches ab
             WHERE ab.floor_date IS NOT NULL
               AND pd.invoice_date >= ab.floor_date
        ),
        missing AS (
            SELECT e.invoice_date, e.branch_code
              FROM expected e
         LEFT JOIN payments.branch_day_sync s
                ON s.invoice_date = e.invoice_date
               AND s.branch_code  = e.branch_code
             WHERE s.branch_code IS NULL
                OR COALESCE(s.value_total, 0) = 0
        )
        INSERT INTO payments.branch_heal_queue (invoice_date, branch_code)
        SELECT invoice_date, branch_code FROM missing
            ON CONFLICT (invoice_date, branch_code) DO UPDATE
               SET status = 'pending', attempt_count = 0,
                   next_attempt_at = NOW(), last_error = NULL
             WHERE branch_heal_queue.status IN ('healed', 'stuck')
               AND COALESCE(branch_heal_queue.last_attempt_at,
                            branch_heal_queue.healed_at,
                            branch_heal_queue.first_detected_at) < NOW() - INTERVAL '6 hours'
        RETURNING invoice_date, branch_code
    `;
    const r = await pool.query(sql, [LOOKBACK_DAYS, ACTIVITY_WINDOW, MIN_PEERS_ON_DATE]);
    return { queued: r.rowCount || 0 };
};

/** Mark already-healed cells (manual fix or prior cycle) as healed. */
const reapHealedRows = async () => {
    const r = await pool.query(`
        UPDATE payments.branch_heal_queue q
           SET status       = 'healed',
               healed_at    = NOW(),
               healed_value = s.value_total
          FROM payments.branch_day_sync s
         WHERE q.status      = 'pending'
           AND s.invoice_date = q.invoice_date
           AND s.branch_code  = q.branch_code
           AND s.value_total  > 0
    `);
    return r.rowCount || 0;
};

/** Process due heal jobs — grouped by date so one syncDate() heals
 *  multiple branches sharing the same date in one MSSQL hit. */
export const processHealQueue = async () => {
    const reaped = await reapHealedRows();

    /* ROSTER (W2-10): only a showroom still on the active roster, and only
       for a date on or after it opened, is worked. A cell queued before a
       showroom closed stays as recorded; the source is never re-run for it.
       Same eligibility as stockHealing.service.js. */
    const dueRes = await pool.query(`
        SELECT q.invoice_date, q.branch_code, q.attempt_count
          FROM payments.branch_heal_queue q
          JOIN core.v_active_branches v ON v.code = q.branch_code AND v.is_active = TRUE
         WHERE q.status = 'pending'
           AND q.next_attempt_at <= NOW()
           AND v.active_since IS NOT NULL
           AND v.active_since <= q.invoice_date
         ORDER BY q.next_attempt_at ASC
         LIMIT $1
    `, [MAX_HEALS_PER_CYCLE]);

    if (dueRes.rowCount === 0) {
        return { reaped, attempts: 0, healed: 0, stillPending: 0, stuck: 0 };
    }

    const dueByDate = new Map();
    for (const row of dueRes.rows) {
        const dateKey = row.invoice_date.toISOString().slice(0, 10);
        if (!dueByDate.has(dateKey)) dueByDate.set(dateKey, []);
        dueByDate.get(dateKey).push({
            branch_code:   row.branch_code,
            attempt_count: row.attempt_count,
        });
    }

    let healed = 0, stillPending = 0, stuck = 0, attempts = 0;

    for (const [date, cells] of dueByDate) {
        attempts += cells.length;
        let syncError = null;
        try {
            await syncDate(date, { source: 'auto-heal' });
        } catch (err) {
            syncError = err.message || String(err);
            console.warn(`[payments-heal] syncDate(${date}) failed: ${syncError}`);
        }

        for (const cell of cells) {
            const checkRes = await pool.query(`
                SELECT COALESCE(value_total, 0)::numeric(18,2) AS v
                  FROM payments.branch_day_sync
                 WHERE invoice_date = $1 AND branch_code = $2
            `, [date, cell.branch_code]);
            const value = Number(checkRes.rows[0]?.v || 0);

            if (value > 0) {
                await pool.query(`
                    UPDATE payments.branch_heal_queue
                       SET status       = 'healed',
                           healed_at    = NOW(),
                           healed_value = $3,
                           last_attempt_at = NOW(),
                           attempt_count   = attempt_count + 1,
                           last_error      = NULL
                     WHERE invoice_date = $1 AND branch_code = $2
                `, [date, cell.branch_code, value]);
                healed += 1;
            } else {
                const nextAttempt = cell.attempt_count + 1;
                if (nextAttempt >= MAX_ATTEMPTS) {
                    await pool.query(`
                        UPDATE payments.branch_heal_queue
                           SET status          = 'stuck',
                               last_attempt_at = NOW(),
                               attempt_count   = $3,
                               last_error      = $4
                         WHERE invoice_date = $1 AND branch_code = $2
                    `, [date, cell.branch_code, nextAttempt,
                        syncError || `Cell still empty after ${nextAttempt} attempts — likely HO replication issue.`]);
                    stuck += 1;
                } else {
                    const minutes = BACKOFF_MINUTES[nextAttempt] || BACKOFF_MINUTES[BACKOFF_MINUTES.length - 1];
                    await pool.query(`
                        UPDATE payments.branch_heal_queue
                           SET last_attempt_at = NOW(),
                               attempt_count   = $3,
                               next_attempt_at = NOW() + ($4 || ' minutes')::interval,
                               last_error      = $5
                         WHERE invoice_date = $1 AND branch_code = $2
                    `, [date, cell.branch_code, nextAttempt, minutes,
                        syncError || `Still empty after attempt ${nextAttempt} — retrying in ${minutes}m.`]);
                    stillPending += 1;
                }
            }
        }
    }

    return { reaped, attempts, healed, stillPending, stuck };
};

/** List queue for admin diagnostics — same shape as sales listHealQueue. */
export const listHealQueue = async ({ status = 'active', limit = 200 } = {}) => {
    const cap = Math.min(Math.max(1, Number(limit) || 200), 1000);
    let where = '';
    if (status === 'pending')      where = `AND q.status = 'pending'`;
    else if (status === 'stuck')   where = `AND q.status = 'stuck'`;
    else if (status === 'healed')  where = `AND q.status = 'healed'`;
    else if (status === 'active')  where = `AND q.status IN ('pending', 'stuck')`;

    /* ROSTER (W2-10): Sync Health lists and counts exactly the cells
       processHealQueue may work: a showroom on the active roster, on or after
       its opening date. A closed showroom is never shown as pending or stuck. */
    const eligible = `JOIN core.v_active_branches v ON v.code = q.branch_code AND v.is_active = TRUE
         WHERE v.active_since IS NOT NULL AND v.active_since <= q.invoice_date`;

    const { rows } = await pool.query(`
        SELECT q.invoice_date, q.branch_code, q.status, q.attempt_count,
               q.first_detected_at, q.last_attempt_at, q.next_attempt_at,
               q.healed_at, q.healed_value, q.last_error
          FROM payments.branch_heal_queue q
          ${eligible}
          ${where}
         ORDER BY q.status ASC,
                  CASE WHEN q.status = 'pending' THEN q.next_attempt_at END ASC NULLS LAST,
                  q.first_detected_at DESC
         LIMIT $1
    `, [cap]);

    const summary = await pool.query(`
        SELECT q.status, COUNT(*)::int AS n FROM payments.branch_heal_queue q ${eligible} GROUP BY q.status
    `);
    const counts = { pending: 0, healed: 0, stuck: 0 };
    for (const r of summary.rows) counts[r.status] = Number(r.n) || 0;

    return { rows, counts };
};
