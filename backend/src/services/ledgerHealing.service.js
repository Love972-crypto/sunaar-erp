/* ───────────────────────────────────────────────────────────────────────
   Ledger auto-heal service.

   Problem this solves:
     A ledger build for date D can silently miss a branch when its
     upstream stock snapshot for D or D+1 was late / empty.  The
     analytics.ledger_branch_day_sync cell for that (D, branch) ends
     up absent (or cats_count = 0).  Without healing, that branch
     stays a hole in the daily ledger forever — analytics quietly
     under-count it, no one notices until a CEO drill-down.

   Solution:
     1. detectAndQueueMissing()  — every 30 min, scan
        analytics.ledger_branch_day_sync for cells that look missing
        (peer-validated: ≥2 OTHER branches successfully built that
        day, so it's a real ledger day rather than a global outage).
        Upsert into analytics.ledger_branch_heal_queue.

     2. processHealQueue()       — pick due `pending` cells.  The
        ledger storage layer computes ALL branches for a date in a
        single pass (re-compute = full recompute, not per-branch), so
        we group due cells by date and call computeLedgerForDate(date,
        { source:'auto-heal' }) once per distinct date.  Post-compute,
        re-check ledger_branch_day_sync for each cell — if cats_count
        > 0, mark `healed`; otherwise schedule next attempt with
        exponential backoff.  After MAX_ATTEMPTS, mark `stuck`.

   Why a longer backoff than stock healing (10/30/60/120/360/720/1440 m
   for stock vs 30/60/120/240/480/1440 m for ledger):
     - computeLedgerForDate is expensive — full per-date recompute
       touches snapshots, sales, and writes both master rollup +
       tag_movement_events.  Hammering it doesn't help; spacing
       attempts out gives the underlying snapshot heal time to land.

   Stuck cells stop retrying — admin sees them on the Sync Health
   page and investigates the snapshot pipeline upstream.
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import { computeLedgerForDate } from './ledgerStorage.service.js';

/* Today in IST — must match ledgerStorage.service.js exactly, else cells
   captured under IST 2026-05-27 (their ledger_date) would be compared
   against a UTC "today" of 2026-05-26 between 00:00–05:30 IST and silently
   classified as inconsistent. (F1 Phase 1 lesson — same pitfall as stock.) */
const HEAL_TZ = process.env.LEDGER_CRON_TZ || 'Asia/Kolkata';
const todayLocalYMD = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: HEAL_TZ }).format(new Date());

/* Backoff schedule: attempt_count → minutes until next_attempt_at.
 * Longer than stock — ledger compute is heavier and per-date is atomic. */
const BACKOFF_MINUTES = [30, 60, 120, 240, 480, 1440];
const MAX_ATTEMPTS    = BACKOFF_MINUTES.length;  // after this → stuck

/* Detection thresholds. */
const LOOKBACK_DAYS     = Number(process.env.LEDGER_HEAL_LOOKBACK_DAYS     || 30);
const MIN_PEERS_ON_DATE = Number(process.env.LEDGER_HEAL_MIN_PEERS_ON_DATE || 2);

/* Per-cycle heal cap so a stuck date doesn't hammer the compute path.
 * Lower than stock (5) — each ledger compute is heavier. */
const MAX_HEALS_PER_CYCLE = Number(process.env.LEDGER_HEAL_MAX_PER_CYCLE || 3);

/** Find (ledger_date, _branch_id) cells that look missing and upsert
 *  into the queue.  A cell is missing if ALL hold:
 *    - ledger_date < today (today is still in flight)
 *    - ledger_date >= today - LOOKBACK_DAYS (don't backfill ancient)
 *    - this cell either has no row in ledger_branch_day_sync, or
 *      cats_count = 0
 *    - that date has at least MIN_PEERS_ON_DATE OTHER branches with
 *      cats_count > 0 (so it's a real ledger day, not a global outage
 *      or a not-yet-built date)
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
            /* FIX 2026-08-19 — roster from core.v_active_branches, liveness
               from the FACT table, and an opening-date floor. Same shape as
               salesHealing.service.js; see the full note there.
               The ledger is derived from consecutive stock snapshots, so the
               honest floor is the branch's FIRST SNAPSHOT, not its first
               sale: there is no prior day to diff against before that, and
               a cell queued for such a date can never heal. That is what
               produced KHO's 28 and JMI's 25 permanently-stuck cells. */
            SELECT v.id AS _branch_id,
                   GREATEST(
                       v.active_since,
                       (SELECT MIN(s.snapshot_date) FROM inventory.stock_snapshots s
                         WHERE s._branch_id = v.id)
                   ) AS floor_date
              FROM core.v_active_branches v
             /* ROSTER (W2-10): the view exposes the flag without filtering
                on it, so a closed showroom is dropped here explicitly. */
             WHERE v.is_active = TRUE
               AND v.active_since IS NOT NULL
               AND EXISTS (SELECT 1 FROM inventory.stock_snapshots s
                            WHERE s._branch_id = v.id
                              AND s.snapshot_date >= CURRENT_DATE - ($1 || ' days')::interval)
        ),
        peer_dates AS (
            SELECT ledger_date
              FROM analytics.ledger_branch_day_sync
             WHERE ledger_date BETWEEN CURRENT_DATE - ($1 || ' days')::interval
                                   AND CURRENT_DATE - INTERVAL '1 day'
               AND cats_count > 0
             GROUP BY ledger_date
            HAVING COUNT(DISTINCT _branch_id) >= $2
        ),
        expected AS (
            SELECT pd.ledger_date, ab._branch_id
              FROM peer_dates pd
             CROSS JOIN active_branches ab
             /* Strictly AFTER the first snapshot: the ledger diffs day N
                against day N-1, so the very first snapshot date has no
                predecessor and is not a healable cell either. */
             WHERE ab.floor_date IS NOT NULL
               AND pd.ledger_date > ab.floor_date
        ),
        missing AS (
            SELECT e.ledger_date, e._branch_id
              FROM expected e
         LEFT JOIN analytics.ledger_branch_day_sync s
                ON s.ledger_date = e.ledger_date
               AND s._branch_id  = e._branch_id
             WHERE s._branch_id IS NULL
                OR COALESCE(s.cats_count, 0) = 0
        )
        INSERT INTO analytics.ledger_branch_heal_queue (ledger_date, _branch_id)
        SELECT ledger_date, _branch_id FROM missing
            ON CONFLICT (ledger_date, _branch_id) DO UPDATE
               SET status = 'pending', attempt_count = 0,
                   next_attempt_at = NOW(), last_error = NULL
             WHERE ledger_branch_heal_queue.status IN ('healed', 'stuck')
               AND COALESCE(ledger_branch_heal_queue.last_attempt_at,
                            ledger_branch_heal_queue.healed_at,
                            ledger_branch_heal_queue.first_detected_at) < NOW() - INTERVAL '6 hours'
        RETURNING ledger_date, _branch_id
    `;
    const r = await pool.query(sql, [LOOKBACK_DAYS, MIN_PEERS_ON_DATE]);
    return { queued: r.rowCount || 0 };
};

/** Drain healed rows from queue: if a cell currently has cats_count > 0
 *  in ledger_branch_day_sync, mark it healed. Runs at the top of every
 *  cycle so cells the user fixed manually (e.g. via a manual recompute)
 *  clear out without consuming a heal attempt. */
const reapHealedRows = async () => {
    const r = await pool.query(`
        UPDATE analytics.ledger_branch_heal_queue q
           SET status      = 'healed',
               healed_at   = NOW(),
               healed_rows = s.cats_count
          FROM analytics.ledger_branch_day_sync s
         WHERE q.status      = 'pending'
           AND s.ledger_date = q.ledger_date
           AND s._branch_id  = q._branch_id
           AND s.cats_count > 0
    `);
    return r.rowCount || 0;
};

/** Process due heal jobs.
 *  - Reaps cells that are already healed (manual fix or prior cycle).
 *  - Picks up to MAX_HEALS_PER_CYCLE pending rows where
 *    next_attempt_at <= NOW().
 *  - Groups due cells by ledger_date (re-compute is per-date — one call
 *    rebuilds ALL branches for that date) and calls
 *    computeLedgerForDate() once per distinct date.
 *  - After each per-date compute, re-checks ledger_branch_day_sync for
 *    each (date, branch) cell that was queued for that date.  cats_count
 *    > 0 → healed; otherwise increment attempt_count and either schedule
 *    next backoff or mark stuck. */
export const processHealQueue = async () => {
    const reaped = await reapHealedRows();

    /* ROSTER (W2-10): only a showroom still on the active roster, and only
       for a date on or after it opened, is recomputed. Same eligibility as
       stockHealing.service.js. */
    const dueRes = await pool.query(`
        SELECT q.ledger_date, q._branch_id, q.attempt_count
          FROM analytics.ledger_branch_heal_queue q
          JOIN core.v_active_branches v ON v.id = q._branch_id AND v.is_active = TRUE
         WHERE q.status = 'pending'
           AND q.next_attempt_at <= NOW()
           AND v.active_since IS NOT NULL
           AND v.active_since <= q.ledger_date
         ORDER BY q.next_attempt_at ASC
         LIMIT $1
    `, [MAX_HEALS_PER_CYCLE]);

    if (dueRes.rowCount === 0) {
        return { reaped, attempts: 0, healed: 0, stillPending: 0, stuck: 0 };
    }

    /* Format the PG DATE back to YYYY-MM-DD in IST so it matches what
       ledgerStorage.service.js will use as its primary key. */
    const fmtDate = (d) =>
        new Intl.DateTimeFormat('en-CA', { timeZone: HEAL_TZ }).format(d);

    /* Group due cells by date — one computeLedgerForDate call covers
       all branches for that date. */
    const cellsByDate = new Map();   // dateKey → [{date_key, _branch_id, attempt_count}]
    for (const row of dueRes.rows) {
        const dateKey = fmtDate(row.ledger_date);
        if (!cellsByDate.has(dateKey)) cellsByDate.set(dateKey, []);
        cellsByDate.get(dateKey).push({
            ledger_date:   dateKey,
            _branch_id:    row._branch_id,
            attempt_count: row.attempt_count,
        });
    }

    /* Guard: don't recompute today — the daily cron owns it and any
       healing of today would race with the live build.  Mark today
       cells as not-yet-due-to-process (push next_attempt_at past
       midnight IST) so they get a fair shake tomorrow. */
    const todayKey = todayLocalYMD();
    const todayCells = cellsByDate.get(todayKey) || [];
    cellsByDate.delete(todayKey);

    let healed = 0, stillPending = 0, stuck = 0, attempts = 0;

    for (const cell of todayCells) {
        attempts += 1;
        await pool.query(`
            UPDATE analytics.ledger_branch_heal_queue
               SET last_attempt_at = NOW(),
                   next_attempt_at = (CURRENT_DATE + INTERVAL '1 day' + INTERVAL '1 hour')
                                      AT TIME ZONE $3,
                   last_error      = $4
             WHERE ledger_date = $1 AND _branch_id = $2
        `, [cell.ledger_date, cell._branch_id, HEAL_TZ,
            'Skipping today — owned by daily cron. Will retry after midnight IST.']);
        stillPending += 1;
    }

    /* Process each distinct historical date with a single compute call. */
    for (const [dateKey, cells] of cellsByDate.entries()) {
        attempts += cells.length;
        let computeError = null;
        try {
            await computeLedgerForDate(dateKey, { source: 'auto-heal' });
        } catch (err) {
            computeError = err.message || String(err);
            console.warn(`[ledger-heal] computeLedgerForDate(${dateKey}) failed: ${computeError}`);
        }

        /* Post-compute: per-cell check of ledger_branch_day_sync. */
        for (const cell of cells) {
            const checkRes = await pool.query(`
                SELECT COALESCE(cats_count, 0)::int AS n
                  FROM analytics.ledger_branch_day_sync
                 WHERE ledger_date = $1 AND _branch_id = $2
            `, [cell.ledger_date, cell._branch_id]);
            const cats = Number(checkRes.rows[0]?.n || 0);

            if (cats > 0) {
                await pool.query(`
                    UPDATE analytics.ledger_branch_heal_queue
                       SET status          = 'healed',
                           healed_at       = NOW(),
                           healed_rows     = $3,
                           last_attempt_at = NOW(),
                           attempt_count   = attempt_count + 1,
                           last_error      = NULL
                     WHERE ledger_date = $1 AND _branch_id = $2
                `, [cell.ledger_date, cell._branch_id, cats]);
                healed += 1;
            } else {
                const nextAttempt = cell.attempt_count + 1;
                if (nextAttempt >= MAX_ATTEMPTS) {
                    await pool.query(`
                        UPDATE analytics.ledger_branch_heal_queue
                           SET status          = 'stuck',
                               last_attempt_at = NOW(),
                               attempt_count   = $3,
                               last_error      = $4
                         WHERE ledger_date = $1 AND _branch_id = $2
                    `, [cell.ledger_date, cell._branch_id, nextAttempt,
                        computeError || `Cell still empty after ${nextAttempt} attempts — likely missing upstream snapshot for ${dateKey} or ${dateKey} + 1 day.`]);
                    stuck += 1;
                } else {
                    const minutes = BACKOFF_MINUTES[nextAttempt]
                                 || BACKOFF_MINUTES[BACKOFF_MINUTES.length - 1];
                    await pool.query(`
                        UPDATE analytics.ledger_branch_heal_queue
                           SET last_attempt_at = NOW(),
                               attempt_count   = $3,
                               next_attempt_at = NOW() + ($4 || ' minutes')::interval,
                               last_error      = $5
                         WHERE ledger_date = $1 AND _branch_id = $2
                    `, [cell.ledger_date, cell._branch_id, nextAttempt, minutes,
                        computeError || `Still empty after attempt ${nextAttempt} — retrying in ${minutes}m.`]);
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
    const eligible = `JOIN core.v_active_branches v ON v.id = q._branch_id AND v.is_active = TRUE
         WHERE v.active_since IS NOT NULL AND v.active_since <= q.ledger_date`;

    params.push(cap);
    const { rows } = await pool.query(`
        SELECT q.ledger_date, q._branch_id, q.status, q.attempt_count,
               q.first_detected_at, q.last_attempt_at, q.next_attempt_at,
               q.healed_at, q.healed_rows, q.last_error
          FROM analytics.ledger_branch_heal_queue q
          ${eligible}
          ${where}
         ORDER BY q.status ASC,
                  CASE WHEN q.status = 'pending' THEN q.next_attempt_at END ASC NULLS LAST,
                  q.first_detected_at DESC
         LIMIT $${params.length}
    `, params);

    const summary = await pool.query(`
        SELECT q.status, COUNT(*)::int AS n
          FROM analytics.ledger_branch_heal_queue q
          ${eligible}
         GROUP BY q.status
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
