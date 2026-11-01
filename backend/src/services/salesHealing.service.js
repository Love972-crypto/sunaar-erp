/* ───────────────────────────────────────────────────────────────────────
   Sales auto-heal service.

   Problem this solves:
     A showroom's server / network can be down at sync time.  HO MSSQL
     receives no rows for that (date, branch) cell.  PG sync looks
     "successful" because other branches arrived.  The cell stays empty
     until someone notices and runs a manual force-sync.

   Solution:
     1. detectAndQueueMissing()  — every 5 min, scan sales.branch_day_sync
        for cells that look missing (cross-branch + trailing-activity
        inference).  Upsert into sales.branch_heal_queue.

     2. processHealQueue()       — pick due `pending` cells, call
        syncDate(sale_date) which re-fetches the full day from MSSQL.
        After the sync, re-check branch_day_sync — if the cell now has
        value > 0, mark `healed`; otherwise schedule the next attempt
        with exponential backoff.  After MAX_ATTEMPTS, mark `stuck`.

   Backoff ladder (minutes): 10, 30, 60, 120, 360, 720, 1440.
   Stuck cells stop retrying — admin sees them on the Sync Health page
   and investigates the showroom-side replication.
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import { syncDate } from './sales.service.js';

/* Backoff schedule: attempt_count → minutes until next_attempt_at.
 * attempt 0 (just queued) → 10 min, attempt 1 → 30, ..., attempt 6 → 1440. */
const BACKOFF_MINUTES = [10, 30, 60, 120, 360, 720, 1440];
const MAX_ATTEMPTS    = BACKOFF_MINUTES.length;  // after this → stuck

/* Detection thresholds. */
const LOOKBACK_DAYS     = Number(process.env.HEAL_LOOKBACK_DAYS     || 30);
const ACTIVITY_WINDOW   = Number(process.env.HEAL_ACTIVITY_WINDOW   || 14);
const MIN_PEERS_ON_DATE = Number(process.env.HEAL_MIN_PEERS_ON_DATE || 2);

/* Per-cycle heal cap so one bad showroom doesn't hammer the SP. */
const MAX_HEALS_PER_CYCLE = Number(process.env.HEAL_MAX_PER_CYCLE || 5);

/** Find (date, branch) cells that look missing and upsert into the queue.
 *  A cell is missing if ALL hold:
 *    - date < today (today's data is allowed to be in flight)
 *    - branch is is_active in core.v_active_branches AND has booked a sale
 *      in the trailing ACTIVITY_WINDOW days (so it's a live selling
 *      showroom — not closed, and not a warehouse like KHO that never sells)
 *    - the date is on/after the branch's floor_date, so a showroom is never
 *      blamed for dates before it opened
 *    - that date has at least MIN_PEERS_ON_DATE OTHER branches with value > 0
 *      (so it's a real sales day, not a Sunday/holiday/full outage)
 *    - this cell either has no row in branch_day_sync, or value_total = 0
 *
 *  Upsert semantics:
 *    - new cell  → insert with attempt_count = 0, next_attempt_at = NOW
 *    - existing  → leave it alone (pending/healed/stuck untouched). The
 *                  heal cron progresses pending rows; once healed they
 *                  drop out of the missing set on the next detection.
 *
 *  Returns { detected, queued } counts. */
export const detectAndQueueMissing = async () => {
    const sql = `
        WITH active_branches AS (
            /* FIX 2026-08-19 — two bugs, one CTE.
               (1) This used to read DISTINCT branch_code FROM branch_day_sync,
                   i.e. it derived "which branches exist" from the very table
                   whose gaps it is supposed to find. A branch that never
                   synced could never be detected as missing — the one case
                   the healer exists for was the one case it was blind to.
                   The roster now comes from core.v_active_branches, and the
                   liveness signal comes from sales.transactions (the FACT
                   table, filled by an ingest path we verified is automatic)
                   rather than from branch_day_sync (the derived table under
                   audit). KHO, which is a warehouse and has never sold
                   anything, is correctly excluded by that EXISTS.
               (2) There was no opening-date floor, so every branch was
                   expected on every peer date — including dates before it
                   existed. N18 (opened 2026-08-15) and JMI (2026-07-19)
                   accumulated un-healable cells stretching back weeks, and
                   the 6-hourly ON CONFLICT ... DO UPDATE below re-armed them
                   forever. floor_date fixes that, and is deliberately the
                   LATER of the branch's opening date and its first sale, so
                   a branch that opened before this pipeline started
                   receiving its data is not blamed for the difference. */
            SELECT v.code AS branch_code,
                   GREATEST(
                       v.active_since,
                       (SELECT MIN(t.sale_date) FROM sales.transactions t
                         WHERE t._branch_id = v.id)
                   ) AS floor_date
              FROM core.v_active_branches v
             /* ROSTER (W2-10): the view exposes the flag without filtering
                on it, so a closed showroom is dropped here explicitly. */
             WHERE v.is_active = TRUE
               AND v.active_since IS NOT NULL
               AND EXISTS (SELECT 1 FROM sales.transactions t
                            WHERE t._branch_id = v.id
                              AND t.sale_date >= CURRENT_DATE - ($2 || ' days')::interval)
        ),
        peer_dates AS (
            SELECT sale_date
              FROM sales.branch_day_sync
             WHERE sale_date BETWEEN CURRENT_DATE - ($1 || ' days')::interval
                                 AND CURRENT_DATE - INTERVAL '1 day'
               AND value_total > 0
             GROUP BY sale_date
            HAVING COUNT(DISTINCT branch_code) >= $3
        ),
        expected AS (
            SELECT pd.sale_date, ab.branch_code
              FROM peer_dates pd
             CROSS JOIN active_branches ab
             /* Never expect a branch on a date before it opened. */
             WHERE ab.floor_date IS NOT NULL
               AND pd.sale_date >= ab.floor_date
        ),
        missing AS (
            SELECT e.sale_date, e.branch_code
              FROM expected e
         LEFT JOIN sales.branch_day_sync s
                ON s.sale_date  = e.sale_date
               AND s.branch_code = e.branch_code
             WHERE s.branch_code IS NULL
                OR (COALESCE(s.value_total, 0) = 0 AND COALESCE(s.last_source,'') <> 'verified-report-sync')
        )
        INSERT INTO sales.branch_heal_queue (sale_date, branch_code)
        SELECT sale_date, branch_code FROM missing
            ON CONFLICT (sale_date, branch_code) DO UPDATE
               SET status = 'pending', attempt_count = 0,
                   next_attempt_at = NOW(), last_error = NULL
             WHERE branch_heal_queue.status IN ('healed', 'stuck')
               AND COALESCE(branch_heal_queue.last_attempt_at,
                            branch_heal_queue.healed_at,
                            branch_heal_queue.first_detected_at) < NOW() - INTERVAL '6 hours'
        RETURNING sale_date, branch_code
    `;
    const r = await pool.query(sql, [LOOKBACK_DAYS, ACTIVITY_WINDOW, MIN_PEERS_ON_DATE]);
    return { queued: r.rowCount || 0 };
};

/** Drain healed rows from queue: if a cell currently has value > 0 in
 *  branch_day_sync, mark it healed. Runs at the top of every cycle so
 *  cells the user fixed manually (e.g. via force-resync) clear out. */
const reapHealedRows = async () => {
    const r = await pool.query(`
        UPDATE sales.branch_heal_queue q
           SET status       = 'healed',
               healed_at    = NOW(),
               healed_value = s.value_total
          FROM sales.branch_day_sync s
         WHERE q.status     = 'pending'
           AND s.sale_date  = q.sale_date
           AND s.branch_code = q.branch_code
           AND (s.value_total > 0 OR s.last_source='verified-report-sync')
           AND COALESCE(s.last_source,'') NOT ILIKE '%observed%'
           AND (q.last_attempt_at IS NULL OR s.last_sync_at >= q.last_attempt_at)
    `);
    return r.rowCount || 0;
};

/** Process due heal jobs.
 *  - Reaps cells that are already healed (manual fix or prior cycle).
 *  - Picks up to MAX_HEALS_PER_CYCLE pending rows where next_attempt_at <= NOW().
 *  - Groups by sale_date (one syncDate() pulls all branches for that day,
 *    so multiple branches on same date share one SP call).
 *  - After each syncDate, branch_day_sync is refreshed by replaceDay;
 *    reapHealedRows() at the top of the NEXT cycle catches any healed cells. */
export const processHealQueue = async () => {
    const reaped = await reapHealedRows();

    /* ROSTER (W2-10): only a showroom still on the active roster, and only
       for a date on or after it opened, is worked. A cell queued before a
       showroom closed stays as recorded; the source is never re-run for it.
       Same eligibility as stockHealing.service.js. */
    const dueRes = await pool.query(`
        SELECT q.sale_date::text AS sale_date, q.branch_code, q.attempt_count
          FROM sales.branch_heal_queue q
          JOIN core.v_active_branches v ON v.code = q.branch_code AND v.is_active = TRUE
         WHERE q.status = 'pending'
           AND q.next_attempt_at <= NOW()
           AND v.active_since IS NOT NULL
           AND v.active_since <= q.sale_date
         ORDER BY q.next_attempt_at ASC
         LIMIT $1
    `, [MAX_HEALS_PER_CYCLE]);

    if (dueRes.rowCount === 0) {
        return { reaped, attempts: 0, healed: 0, stillPending: 0, stuck: 0 };
    }

    /* Group by sale_date — one SP call per unique day. */
    const dueByDate = new Map();   // 'YYYY-MM-DD' → [{ branch_code, attempt_count }]
    for (const row of dueRes.rows) {
        const dateKey = row.sale_date;
        if (!dueByDate.has(dateKey)) dueByDate.set(dateKey, []);
        dueByDate.get(dateKey).push({
            branch_code:    row.branch_code,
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
            console.warn(`[sales-heal] syncDate(${date}) failed: ${syncError}`);
        }

        /* Post-sync: check branch_day_sync for each cell. */
        for (const cell of cells) {
            const checkRes = await pool.query(`
                SELECT COALESCE(value_total, 0)::numeric(18,2) AS v, last_source
                  FROM sales.branch_day_sync
                 WHERE sale_date = $1 AND branch_code = $2
            `, [date, cell.branch_code]);
            const value = Number(checkRes.rows[0]?.v || 0);
            const observedOnly = /observed/i.test(checkRes.rows[0]?.last_source || '');

            if (!syncError && !observedOnly && value > 0) {
                /* Healed — value arrived. */
                await pool.query(`
                    UPDATE sales.branch_heal_queue
                       SET status       = 'healed',
                           healed_at    = NOW(),
                           healed_value = $3,
                           last_attempt_at = NOW(),
                           attempt_count   = attempt_count + 1,
                           last_error      = NULL
                     WHERE sale_date = $1 AND branch_code = $2
                `, [date, cell.branch_code, value]);
                healed += 1;
            } else {
                /* Still missing — increment attempts. */
                const nextAttempt = cell.attempt_count + 1;
                // A failed source or explicitly observed-only snapshot is
                // unresolved, even when positive values happen to be stored.
                // Keep retrying with capped delay rather than certifying it.
                if (nextAttempt >= MAX_ATTEMPTS && !syncError && !observedOnly) {
                    await pool.query(`
                        UPDATE sales.branch_heal_queue
                           SET status          = 'stuck',
                               last_attempt_at = NOW(),
                               attempt_count   = $3,
                               last_error      = $4
                         WHERE sale_date = $1 AND branch_code = $2
                    `, [date, cell.branch_code, nextAttempt,
                        syncError || `Cell still empty after ${nextAttempt} attempts — likely HO replication issue.`]);
                    stuck += 1;
                } else {
                    const minutes = BACKOFF_MINUTES[nextAttempt] || BACKOFF_MINUTES[BACKOFF_MINUTES.length - 1];
                    await pool.query(`
                        UPDATE sales.branch_heal_queue
                           SET last_attempt_at = NOW(),
                               attempt_count   = $3,
                               next_attempt_at = NOW() + ($4 || ' minutes')::interval,
                               last_error      = $5
                         WHERE sale_date = $1 AND branch_code = $2
                    `, [date, cell.branch_code, nextAttempt, minutes,
                        syncError || (observedOnly ? 'Observed sales remain unverified; source retry is pending.'
                            : `Still empty after attempt ${nextAttempt} — retrying in ${minutes}m.`)]);
                    stillPending += 1;
                }
            }
        }
    }

    return { reaped, attempts, healed, stillPending, stuck };
};

/** List queue contents for admin endpoint.  Filters by status; default
 *  returns active rows (pending + stuck) — healed history is large and
 *  rarely useful inline. */
export const listHealQueue = async ({ status = 'active', limit = 200 } = {}) => {
    const cap = Math.min(Math.max(1, Number(limit) || 200), 1000);
    let where = '';
    const params = [];

    if (status === 'pending') {
        where = `AND q.status = 'pending'`;
    } else if (status === 'stuck') {
        where = `AND q.status = 'stuck'`;
    } else if (status === 'healed') {
        where = `AND q.status = 'healed'`;
    } else if (status === 'active') {
        where = `AND q.status IN ('pending', 'stuck')`;
    }
    /* status='all' → no filter */

    /* ROSTER (W2-10): Sync Health lists and counts exactly the cells
       processHealQueue may work: a showroom on the active roster, on or after
       its opening date. A closed showroom is never shown as pending or stuck. */
    const eligible = `JOIN core.v_active_branches v ON v.code = q.branch_code AND v.is_active = TRUE
         WHERE v.active_since IS NOT NULL AND v.active_since <= q.sale_date`;

    params.push(cap);
    const { rows } = await pool.query(`
        SELECT q.sale_date, q.branch_code, q.status, q.attempt_count,
               q.first_detected_at, q.last_attempt_at, q.next_attempt_at,
               q.healed_at, q.healed_value, q.last_error
          FROM sales.branch_heal_queue q
          ${eligible}
          ${where}
         ORDER BY q.status ASC,
                  CASE WHEN q.status = 'pending' THEN q.next_attempt_at END ASC NULLS LAST,
                  q.first_detected_at DESC
         LIMIT $${params.length}
    `, params);

    const summary = await pool.query(`
        SELECT q.status, COUNT(*)::int AS n
          FROM sales.branch_heal_queue q
          ${eligible}
         GROUP BY q.status
    `);
    const counts = { pending: 0, healed: 0, stuck: 0 };
    for (const r of summary.rows) counts[r.status] = Number(r.n) || 0;

    return { rows, counts };
};
