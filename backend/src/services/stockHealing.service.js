/* ───────────────────────────────────────────────────────────────────────
   Stock auto-heal service.

   Problem this solves:
     A showroom's server / network can be down at stock-snapshot time.
     HO MSSQL receives no rows for that (snapshot_date, branch) cell.
     PG sync looks "successful" because other branches arrived.  The
     cell stays empty until someone notices and runs a manual force-sync.

   Solution:
     1. detectAndQueueMissing()  — every 15 min, scan
        inventory.branch_day_sync for cells that look missing
        (cross-branch + trailing-activity inference).  Upsert into
        inventory.branch_heal_queue.

     2. processHealQueue()       — pick due `pending` cells.  Because
        the stock SP is TODAY-ONLY (verified — SP_StockReportsAllBranchsInHo
        snapshots live inventory, no date-range backfill possible):
          - If snapshot_date == today → call stockAllBranches({ bypassCache,
            source:'auto-heal', awaitStorage:true }) which re-fetches the
            full live snapshot from MSSQL.
          - If snapshot_date  < today → mark `stuck` immediately with note
            "SP does not support date-range backfill" (no point retrying).
        After today-fetch, re-check branch_day_sync — if the cell now has
        rows_count > 0, mark `healed`; otherwise schedule the next attempt
        with exponential backoff.  After MAX_ATTEMPTS, mark `stuck`.

   Backoff ladder (minutes): 10, 30, 60, 120, 360, 720, 1440.
   Stuck cells stop retrying — admin sees them on the Sync Health page
   and investigates the showroom-side replication.
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import { stockAllBranches } from './reports.service.js';

/* Today in IST — must match stockStorage.service.js todayLocalYMD() exactly,
   else cells captured under IST 2026-05-27 (their snapshot_date) would be
   compared against a UTC "today" of 2026-05-26 between 00:00–05:30 IST and
   silently classified as historical → stuck on the very first attempt. */
const HEAL_TZ = process.env.STOCK_CRON_TZ || 'Asia/Kolkata';
const todayLocalYMD = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: HEAL_TZ }).format(new Date());

/* Backoff schedule: attempt_count → minutes until next_attempt_at.
 * attempt 0 (just queued) → 10 min, attempt 1 → 30, ..., attempt 6 → 1440. */
const BACKOFF_MINUTES = [10, 30, 60, 120, 360, 720, 1440];
const MAX_ATTEMPTS    = BACKOFF_MINUTES.length;  // after this → stuck

/* Detection thresholds. */
const LOOKBACK_DAYS     = Number(process.env.STOCK_HEAL_LOOKBACK_DAYS     || 30);
const ACTIVITY_WINDOW   = Number(process.env.STOCK_HEAL_ACTIVITY_WINDOW   || 14);
const MIN_PEERS_ON_DATE = Number(process.env.STOCK_HEAL_MIN_PEERS_ON_DATE || 2);

/* Per-cycle heal cap so one bad showroom doesn't hammer the SP. */
const MAX_HEALS_PER_CYCLE = Number(process.env.STOCK_HEAL_MAX_PER_CYCLE || 5);

/** Find (snapshot_date, _branch_id) cells that look missing and upsert
 *  into the queue.  A cell is missing if ALL hold:
 *    - snapshot_date <= today in IST. Peer rows are committed atomically
 *      with the stock snapshot, so current-day gaps can be retried while
 *      the source is still able to return that day's live stock.
 *    - branch is is_active in core.branches AND showed activity in the
 *      trailing ACTIVITY_WINDOW days in EITHER stock or sales (so it's
 *      normally active — not a closed showroom). Sales counts because a
 *      brand-new showroom sells before it ever lands a stock snapshot.
 *    - the date is on/after the branch's own active_since, so a newly
 *      added showroom is never queued for dates before it existed
 *    - that date has at least MIN_PEERS_ON_DATE OTHER branches with
 *      rows_count > 0 (so it's a real snapshot day, not a full outage)
 *    - this cell either has no row in branch_day_sync, or rows_count = 0
 *
 *  Upsert semantics:
 *    - new cell  → insert with attempt_count = 0, next_attempt_at = NOW
 *    - existing  → leave it alone (pending/healed/stuck untouched). The
 *                  heal cron progresses pending rows; once healed they
 *                  drop out of the missing set on the next detection.
 *
 *  Returns { queued } count. */
export const detectAndQueueMissing = async () => {
    const sql = `
        WITH active_branches AS (
            /* Seeded from core.branches (the master list), NOT from
               branch_day_sync.
               FIX 2026-08-19 (N18 Sector 18 Noida): deriving the expected
               set from branch_day_sync meant a showroom that had NEVER
               produced a single stock row could not appear in it — so the
               one case the healer exists for was the one case it was blind
               to. N18 had zero rows in branch_day_sync AND zero rows in
               branch_heal_queue for 08-17/18/19, so those gaps would never
               have been queued, retried, or even marked visible.

               Guards kept:
                 - is_active = TRUE          → closed showrooms excluded
                 - recent activity in EITHER pipeline within ACTIVITY_WINDOW
                                             → dormant branches excluded
                 - active_since (below)      → never queue a date from
                                               before the showroom existed,
                                               which would otherwise flood
                                               the queue with stuck cells
                                               the moment a branch is added.
               LEAST() ignores NULL args in PostgreSQL, so a branch present
               in only one pipeline still resolves; NULL means no activity
               anywhere and is filtered out in the expected CTE. */
            /* REFACTORED 2026-08-19: active_since now comes from the
               canonical core.v_active_branches instead of being derived
               inline here. This file was the first place the derivation was
               written and it was the only place that had it — the whole
               point of the roster view is that there is now exactly ONE
               answer to "when did this branch start", shared by every
               pipeline and screen. See the Branch Roster Contract in
               AGENTS.md and backend/src/services/branchRoster.service.js. */
            SELECT v.id AS _branch_id, v.active_since
              FROM core.v_active_branches v
             WHERE v.is_active = TRUE
               AND v.active_since IS NOT NULL
               /* Liveness across EITHER pipeline: a showroom whose stock
                  feed has never worked still proves it is trading through
                  its sales, which is exactly the N18 case this healer
                  exists to catch. */
               AND (
                    EXISTS (SELECT 1 FROM inventory.branch_day_sync s
                             WHERE s._branch_id   = v.id
                               AND s.rows_count   > 0
                               AND s.snapshot_date >= $4::date - ($2 || ' days')::interval)
                 OR EXISTS (SELECT 1 FROM sales.transactions t
                             WHERE t._branch_id = v.id
                               AND t.sale_date  >= $4::date - ($2 || ' days')::interval)
               )
        ),
        peer_dates AS (
            SELECT snapshot_date
              FROM inventory.branch_day_sync
             WHERE snapshot_date BETWEEN $4::date - ($1 || ' days')::interval
                                     AND $4::date
               AND rows_count > 0
             GROUP BY snapshot_date
            HAVING COUNT(DISTINCT _branch_id) >= $3
        ),
        expected AS (
            SELECT pd.snapshot_date, ab._branch_id
              FROM peer_dates pd
             CROSS JOIN active_branches ab
             WHERE ab.active_since IS NOT NULL
               AND pd.snapshot_date >= ab.active_since
        ),
        missing AS (
            SELECT e.snapshot_date, e._branch_id
              FROM expected e
         LEFT JOIN inventory.branch_day_sync s
                ON s.snapshot_date = e.snapshot_date
               AND s._branch_id    = e._branch_id
             WHERE s._branch_id IS NULL
                OR COALESCE(s.rows_count, 0) = 0
        )
        INSERT INTO inventory.branch_heal_queue (snapshot_date, _branch_id)
        SELECT snapshot_date, _branch_id FROM missing
            ON CONFLICT (snapshot_date, _branch_id) DO UPDATE
               SET status = 'pending', attempt_count = 0,
                   next_attempt_at = NOW(), last_error = NULL
             WHERE branch_heal_queue.status IN ('healed', 'stuck')
               AND COALESCE(branch_heal_queue.last_attempt_at,
                            branch_heal_queue.healed_at,
                            branch_heal_queue.first_detected_at) < NOW() - INTERVAL '6 hours'
        RETURNING snapshot_date, _branch_id
    `;
    const r = await pool.query(sql, [LOOKBACK_DAYS, ACTIVITY_WINDOW, MIN_PEERS_ON_DATE, todayLocalYMD()]);
    return { queued: r.rowCount || 0 };
};

/** Drain healed rows from queue: if a cell currently has rows_count > 0
 *  in branch_day_sync, mark it healed. Runs at the top of every cycle
 *  so cells the user fixed manually (e.g. via force-resync) clear out. */
const reapHealedRows = async () => {
    const r = await pool.query(`
        UPDATE inventory.branch_heal_queue q
           SET status       = 'healed',
               healed_at    = NOW(),
               healed_rows  = s.rows_count
          FROM inventory.branch_day_sync s
         WHERE q.status        = 'pending'
           AND s.snapshot_date = q.snapshot_date
           AND s._branch_id    = q._branch_id
           AND s.rows_count > 0
    `);
    return r.rowCount || 0;
};

/** Process due heal jobs.
 *  - Reaps cells that are already healed (manual fix or prior cycle).
 *  - Picks up to MAX_HEALS_PER_CYCLE pending rows where
 *    next_attempt_at <= NOW().
 *  - For HISTORICAL cells (snapshot_date < today): immediately mark
 *    `stuck` — the stock SP only returns live inventory.
 *  - For TODAY's cells: call stockAllBranches() once (bypassCache so
 *    we hit MSSQL fresh). After the fetch, re-check branch_day_sync
 *    for each cell. */
export const processHealQueue = async () => {
    const reaped = await reapHealedRows();

    const dueRes = await pool.query(`
        SELECT snapshot_date, _branch_id, attempt_count
          FROM inventory.branch_heal_queue
         WHERE status = 'pending'
           AND next_attempt_at <= NOW()
         ORDER BY next_attempt_at ASC
         LIMIT $1
    `, [MAX_HEALS_PER_CYCLE]);

    if (dueRes.rowCount === 0) {
        return { reaped, attempts: 0, healed: 0, stillPending: 0, stuck: 0 };
    }

    /* Split cells into historical (immediate stuck) vs today (fetch). */
    const todayKey = todayLocalYMD();
    const todayCells     = [];
    const historicalCells = [];

    for (const row of dueRes.rows) {
        /* PG DATE comes back as a Date at UTC midnight; format it in the
           same TZ as todayKey so the equality check is meaningful. */
        const dateKey = new Intl.DateTimeFormat('en-CA', { timeZone: HEAL_TZ })
            .format(row.snapshot_date);
        const cell = {
            snapshot_date: dateKey,
            _branch_id:    row._branch_id,
            attempt_count: row.attempt_count,
        };
        if (dateKey === todayKey) todayCells.push(cell);
        else                       historicalCells.push(cell);
    }

    let healed = 0, stillPending = 0, stuck = 0, attempts = 0;

    /* ─── 1. Historical cells: SP can't backfill, mark stuck immediately. */
    for (const cell of historicalCells) {
        attempts += 1;
        await pool.query(`
            UPDATE inventory.branch_heal_queue
               SET status          = 'stuck',
                   last_attempt_at = NOW(),
                   attempt_count   = attempt_count + 1,
                   last_error      = $3
             WHERE snapshot_date = $1 AND _branch_id = $2
        `, [cell.snapshot_date, cell._branch_id,
            'SP does not support date-range backfill — historical stock snapshot cannot be re-fetched.']);
        stuck += 1;
    }

    /* ─── 2. Today's cells: one stockAllBranches() call covers all branches. */
    if (todayCells.length > 0) {
        attempts += todayCells.length;
        let syncError = null;
        try {
            await stockAllBranches({
                bypassCache:  true,
                source:       'auto-heal',
                awaitStorage: true,
            });
        } catch (err) {
            syncError = err.message || String(err);
            console.warn(`[stock-heal] stockAllBranches() failed: ${syncError}`);
        }

        /* Post-fetch: check branch_day_sync for each today cell. */
        for (const cell of todayCells) {
            const checkRes = await pool.query(`
                SELECT COALESCE(rows_count, 0)::int AS n
                  FROM inventory.branch_day_sync
                 WHERE snapshot_date = $1 AND _branch_id = $2
            `, [cell.snapshot_date, cell._branch_id]);
            const rows = Number(checkRes.rows[0]?.n || 0);

            if (rows > 0) {
                /* Healed — snapshot arrived. */
                await pool.query(`
                    UPDATE inventory.branch_heal_queue
                       SET status          = 'healed',
                           healed_at       = NOW(),
                           healed_rows     = $3,
                           last_attempt_at = NOW(),
                           attempt_count   = attempt_count + 1,
                           last_error      = NULL
                     WHERE snapshot_date = $1 AND _branch_id = $2
                `, [cell.snapshot_date, cell._branch_id, rows]);
                healed += 1;
            } else {
                /* Still missing — increment attempts. */
                const nextAttempt = cell.attempt_count + 1;
                if (nextAttempt >= MAX_ATTEMPTS) {
                    await pool.query(`
                        UPDATE inventory.branch_heal_queue
                           SET status          = 'stuck',
                               last_attempt_at = NOW(),
                               attempt_count   = $3,
                               last_error      = $4
                         WHERE snapshot_date = $1 AND _branch_id = $2
                    `, [cell.snapshot_date, cell._branch_id, nextAttempt,
                        syncError || `Cell still empty after ${nextAttempt} attempts — likely HO replication issue.`]);
                    stuck += 1;
                } else {
                    const minutes = BACKOFF_MINUTES[nextAttempt] || BACKOFF_MINUTES[BACKOFF_MINUTES.length - 1];
                    await pool.query(`
                        UPDATE inventory.branch_heal_queue
                           SET last_attempt_at = NOW(),
                               attempt_count   = $3,
                               next_attempt_at = NOW() + ($4 || ' minutes')::interval,
                               last_error      = $5
                         WHERE snapshot_date = $1 AND _branch_id = $2
                    `, [cell.snapshot_date, cell._branch_id, nextAttempt, minutes,
                        syncError || `Still empty after attempt ${nextAttempt} — retrying in ${minutes}m.`]);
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
        where = `WHERE status = 'pending'`;
    } else if (status === 'stuck') {
        where = `WHERE status = 'stuck'`;
    } else if (status === 'healed') {
        where = `WHERE status = 'healed'`;
    } else if (status === 'active') {
        where = `WHERE status IN ('pending', 'stuck')`;
    }
    /* status='all' → no filter */

    params.push(cap);
    const { rows } = await pool.query(`
        SELECT snapshot_date, _branch_id, status, attempt_count,
               first_detected_at, last_attempt_at, next_attempt_at,
               healed_at, healed_rows, last_error
          FROM inventory.branch_heal_queue
          ${where}
         ORDER BY status ASC,
                  CASE WHEN status = 'pending' THEN next_attempt_at END ASC NULLS LAST,
                  first_detected_at DESC
         LIMIT $${params.length}
    `, params);

    const summary = await pool.query(`
        SELECT status, COUNT(*)::int AS n
          FROM inventory.branch_heal_queue
         GROUP BY status
    `);
    const counts = { pending: 0, healed: 0, stuck: 0 };
    for (const r of summary.rows) counts[r.status] = Number(r.n) || 0;

    return { rows, counts };
};

/** Manual trigger: run a single heal cycle (detect + process) and
 *  return the combined result.  Useful for the admin "run now" button
 *  and for the cron's first-run-after-boot helper. */
export const runHealingNow = async () => {
    const detect = await detectAndQueueMissing();
    const proc   = await processHealQueue();
    return { detect, proc };
};
