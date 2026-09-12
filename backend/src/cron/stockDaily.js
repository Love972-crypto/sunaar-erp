/* ───────────────────────────────────────────────────────────────────────
   Cron: nightly stock snapshot at 00:00 Asia/Kolkata.

   On each fire we call stockAllBranches({ bypassCache:true, source:'cron',
   awaitStorage:true }).  Inside that function the MSSQL SP runs and the
   result is persisted to PostgreSQL (dedup by snapshot_date + tag_id).

   Retry policy — TWO independent ladders:

   1. FAILURE ladder (1m → 2m → 5m → 10m → 15m, uncapped attempts).
      Fires when the run throws: SP error, transient socket drop, empty
      recordset, PG save error. Keeps trying until something persists.

   2. COMPLETENESS ladder (15m → 30m → 1h → 2h → 3h, capped at
      STOCK_CRON_COMPLETENESS_MAX attempts ≈ mid-morning IST).
      Fires when the run SUCCEEDS but the snapshot is missing one or more
      active showrooms.

      Why this exists (incident 2026-08-17/18/19, N18 Sector 18 Noida):
      the SP enumerates linked servers at call time and SILENTLY OMITS a
      branch whose server is unreachable — the recordset still returns
      ~28k rows from the other 7 showrooms, sync_log records `success`,
      error=NULL. N18's linked server was created 2026-08-17 10:13 IST;
      the cron had already run at 00:00:57. With the old "any row for
      today → stop" check, N18 was never re-fetched, and because
      stockHealing derives its expected-branch set from branch_day_sync,
      a branch that never produced a row was invisible to the healer too.
      Result: N18 had ZERO stock rows on any date, while its sales,
      payments, CRM and collections all flowed normally — so every
      sales÷stock ratio in the app (vendor turn, norms, ledger) was
      computed against a denominator missing 3,835 pieces.

      saveStockSnapshot is ON CONFLICT (snapshot_date,_tag_id,_branch_id)
      DO NOTHING, so a completeness re-run is purely additive: it fills
      the missing branch and leaves already-captured rows untouched.

   NOTE: the SP is TODAY-ONLY (no date-range backfill — verified, see
   stockHealing.service.js header). A gap that survives past midnight IST
   is permanent. That is precisely why we retry hard within the same day.
   ─────────────────────────────────────────────────────────────────── */

import cron from 'node-cron';
import { stockAllBranches, invalidateStockCache } from '../services/reports.service.js';
import { pool as pgPool } from '../config/db.js';
import { coveredOn, rosterFor } from '../services/branchRoster.service.js';

const SCHEDULE = process.env.STOCK_CRON_SCHEDULE || '0 0 * * *';   // 00:00 daily
const TZ       = process.env.STOCK_CRON_TZ       || 'Asia/Kolkata';

const BACKOFF_LADDER_SEC = [60, 120, 300, 600, 900];   // 1m, 2m, 5m, 10m, 15m (cap)

/* Completeness ladder — gentler and bounded. A showroom server that is
   down at 00:00 is usually back once staff arrive; the delays walk the
   retries across the trading day without hammering the SP.

   Attempt timing, from the 00:00 IST run (the ladder caps at 3h, so every
   attempt past the fifth adds another 3h):

     #1 00:00  #2 00:15  #3 00:45  #4 01:45  #5 03:45  #6 06:45  #7 09:45
     #8 12:45  #9 15:45  #10 18:45  #11 21:45   ← last run at MAX = 10

   RAISED 6 → 10 on 11-Sep-2026. At 6 the last SP call was 09:45 IST, and on
   that day N18's linked server was still down. The SP omits an unreachable
   branch silently, so all seven calls returned ~28.3k rows without N18 and
   the ladder gave up. The same SP at 19:55 IST returned N18's 4,427 rows
   perfectly — the showroom server had simply come back mid-morning, hours
   after the last retry. A branch recovered in the afternoon was therefore
   unreachable for the rest of the day, and because the SP is TODAY-ONLY
   (see the header note) that gap becomes permanent at midnight.

   10 puts the final attempt at 21:45 IST — late enough to catch an
   afternoon recovery, early enough that the run (the SP takes ~70s when
   every linked server answers) cannot cross into the next IST day and save
   under the wrong snapshot_date. Do not raise it past 10 without also
   adding a same-day guard: #12 would fire at 00:45 the following morning. */
const COMPLETENESS_LADDER_SEC = [900, 1800, 3600, 7200, 10800];  // 15m, 30m, 1h, 2h, 3h (cap)
const COMPLETENESS_MAX_ATTEMPTS =
    Number(process.env.STOCK_CRON_COMPLETENESS_MAX || 10);

let task = null;
let retryTimer = null;
let attempt = 0;                 // failure-ladder position
let completenessAttempt = 0;     // completeness-ladder position

const stamp = () => new Date().toLocaleString('en-IN', { timeZone: TZ });
const todayYMD = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

/**
 * Which active showrooms are missing from today's snapshot?
 *
 * Compares the canonical roster's trading showrooms against the branches
 * actually present in today's snapshot. Registered and future showrooms
 * do not trigger a re-fetch before their own opening date.
 *
 * Returns { expected, captured, missing:[{id,code}], hasAnyRows }.
 * Query failures propagate into the cron's failure retry ladder.
 */
const todaySnapshotGap = async () => {
    const today = todayYMD();
    const [roster, { rows }] = await Promise.all([
        rosterFor(null),
        pgPool.query(`SELECT DISTINCT _branch_id FROM inventory.stock_snapshots
                       WHERE snapshot_date = $1::date AND _branch_id IS NOT NULL`, [today]),
    ]);
    const eligible = roster.filter((branch) => coveredOn(branch, today));
    const captured = new Set(rows.map((row) => Number(row._branch_id)));
    const missing = eligible.filter((branch) => !captured.has(Number(branch.id)))
        .map(({ id, code }) => ({ id, code }));
    return {
        expected: eligible.length,
        captured: eligible.length - missing.length,
        missing,
        hasAnyRows: eligible.some((branch) => captured.has(Number(branch.id))),
    };
};

const runWithRetries = async () => {
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    try {
        const gapBefore = await todaySnapshotGap();
        if (gapBefore.hasAnyRows && gapBefore.missing.length === 0) {
            console.log(`[cron ${stamp()}] today's snapshot complete `
                      + `(${gapBefore.captured}/${gapBefore.expected} showrooms) - stopping run`);
            attempt = 0;
            completenessAttempt = 0;
            return;
        }

        /* Distinguish "no snapshot at all" from "snapshot missing a showroom"
           so the log says which situation triggered this run. */
        if (gapBefore.hasAnyRows) {
            console.log(`[cron ${stamp()}] today's snapshot INCOMPLETE — `
                      + `${gapBefore.captured}/${gapBefore.expected} showrooms, `
                      + `missing: ${gapBefore.missing.map((m) => m.code).join(', ')}`);
        }

        const label = attempt === 0
            ? (gapBefore.hasAnyRows ? `completeness re-run #${completenessAttempt + 1}` : 'snapshot')
            : `retry #${attempt}`;
        console.log(`\n[cron ${stamp()}] Stock ${label}`);
        invalidateStockCache();
        const result = await stockAllBranches({
            bypassCache:  true,
            source:       attempt === 0 ? 'cron' : 'cron-retry',
            awaitStorage: true,
        });
        const rows = result.recordset?.length ?? 0;
        if (rows === 0) throw new Error('SP returned 0 rows');

        const s = result._storage || {};
        console.log(`[cron] complete — ${rows} rows, ${s.inserted ?? '?'} inserted of ${s.total ?? rows}`);
        attempt = 0;             // reset the failure ladder

        /* Re-check completeness. The SP omits unreachable branches without
           erroring, so a "successful" run can still be short a showroom. */
        const gapAfter = await todaySnapshotGap();
        if (gapAfter.missing.length === 0) {
            console.log(`[cron] all ${gapAfter.expected} active showrooms captured`);
            completenessAttempt = 0;
            return;
        }

        const codes = gapAfter.missing.map((m) => m.code).join(', ');
        if (completenessAttempt >= COMPLETENESS_MAX_ATTEMPTS) {
            /* Give up for today. stockHealing takes it from here — its
               expected-branch set uses the canonical trading roster, so a
               never-seen branch is no longer invisible to it. */
            console.warn(`[cron] still missing ${codes} after `
                       + `${completenessAttempt} completeness re-runs — giving up for today. `
                       + `Check the showroom server / linked server. Auto-heal keeps watching.`);
            completenessAttempt = 0;
            return;
        }
        const delaySec = COMPLETENESS_LADDER_SEC[
            Math.min(completenessAttempt, COMPLETENESS_LADDER_SEC.length - 1)];
        completenessAttempt += 1;
        console.warn(`[cron] snapshot saved but missing ${codes} — `
                   + `re-running in ${Math.round(delaySec / 60)}m `
                   + `(completeness attempt #${completenessAttempt}/${COMPLETENESS_MAX_ATTEMPTS})`);
        retryTimer = setTimeout(runWithRetries, delaySec * 1000);
    } catch (err) {
        const delaySec = BACKOFF_LADDER_SEC[Math.min(attempt, BACKOFF_LADDER_SEC.length - 1)];
        attempt += 1;
        console.warn(`[cron] attempt failed (${err.message}) — retrying in ${delaySec}s (next attempt #${attempt})`);
        retryTimer = setTimeout(runWithRetries, delaySec * 1000);
    }
};

export const startStockCron = () => {
    if (task) return task;
    task = cron.schedule(SCHEDULE, () => {
        attempt = 0;               // fresh run, clear any leftover retry state
        completenessAttempt = 0;
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
        runWithRetries();
    }, { scheduled: true, timezone: TZ });

    console.log(`✓ Cron scheduled: stock snapshot  '${SCHEDULE}'  TZ=${TZ}  `
              + `(retry-until-success + branch-completeness re-runs enabled)`);
    return task;
};

export const stopStockCron = () => {
    if (task)        { task.stop(); task = null; }
    if (retryTimer)  { clearTimeout(retryTimer); retryTimer = null; }
    attempt = 0;
    completenessAttempt = 0;
};

/** Manual trigger for testing — runs the same flow as the cron. */
export const runStockCronNow = () => {
    attempt = 0;
    completenessAttempt = 0;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    return runWithRetries();
};

/** Read-only completeness probe — exported so diagnostics and the sync
 *  health page can ask "is today's snapshot missing a showroom?" without
 *  triggering a run. */
export const getTodaySnapshotGap = todaySnapshotGap;
