/* ───────────────────────────────────────────────────────────────────────
   Cron: nightly stock snapshot at 00:00 Asia/Kolkata.

   On each fire we call stockAllBranches({ bypassCache:true, source:'cron',
   awaitStorage:true }).  Inside that function the MSSQL SP runs and the
   result is persisted to PostgreSQL. Storage applies owner decision OQ-08
   (2026-09-14): the latest same-day fetch replaces each returned showroom's
   rows for today, and a returned showroom without a source manifest is
   published as "interim completeness" (its own fetch succeeded today with
   rows). A re-run therefore never piles up sold or moved tags.

   Retry policy — TWO independent ladders:

   1. FAILURE ladder (1m → 2m → 5m → 10m → 15m, uncapped attempts).
      Fires when the run throws a transient error: SP error, socket drop or
      PG error. A deterministic source error (the recordset itself is
      malformed: STOCK_TAG_COLUMN_MISSING, STOCK_COLUMN_NAMES_COLLIDE) would
      fail identically every time, so it halts instead. stockAllBranches has
      already recorded that failure against the attempted roster, and
      auto-heal keeps watching on its own bounded backoff.

   2. COMPLETENESS ladder (15m → 30m → 1h → 2h → 3h, capped at
      STOCK_CRON_COMPLETENESS_MAX attempts ≈ mid-morning IST).
      Fires when a rowset is returned but a trading showroom still has no
      verified or interim proof: usually because the SP omitted it.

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

      Under OQ-08 every showroom the SP returns becomes interim complete on
      the first successful run, so the ladder stops as soon as every trading
      showroom has been fetched once today. It keeps re-running only while a
      showroom is missing from the fetch. A showroom the run DID return but
      whose proof storage withheld for its data (an unmapped category, a
      blank measurement) is not a reason to re-run the ~70 s SP: the same
      rows would be rejected again. The cron stops and names it; auto-heal
      retries it on its own backoff.

   NOTE: the SP is TODAY-ONLY (no date-range backfill — verified, see
   stockHealing.service.js header). A gap that survives past midnight IST
   is permanent. That is precisely why we retry hard within the same day.
   ─────────────────────────────────────────────────────────────────── */

import cron from 'node-cron';
import { stockAllBranches, invalidateStockCache } from '../services/reports.service.js';
import { getStockSnapshotGap } from '../services/stockSnapshotProof.service.js';
import { describeStockProofFailure, sweepUnmappedStockDuplicates } from '../services/stockStorage.service.js';
import { bustNamespace, bustPrefix } from '../lib/responseCache.js';

const SCHEDULE = process.env.STOCK_CRON_SCHEDULE || '0 0 * * *';   // 00:00 daily
const TZ       = process.env.STOCK_CRON_TZ       || 'Asia/Kolkata';

const BACKOFF_LADDER_SEC = [60, 120, 300, 600, 900];   // 1m, 2m, 5m, 10m, 15m (cap)

/* Completeness ladder — gentler and bounded. A showroom server that is
   down at 00:00 is usually back once staff arrive; these delays walk the
   retries out to roughly 09:45 IST without hammering the SP. */
const COMPLETENESS_LADDER_SEC = [900, 1800, 3600, 7200, 10800];  // 15m, 30m, 1h, 2h, 3h (cap)
const COMPLETENESS_MAX_ATTEMPTS =
    Number(process.env.STOCK_CRON_COMPLETENESS_MAX || 6);

/** Source errors that repeat identically on every retry: the recordset
 *  itself is malformed. Retrying them only re-runs the ~70 s SP. */
export const DETERMINISTIC_STOCK_ERRORS = Object.freeze(new Set(['STOCK_TAG_COLUMN_MISSING', 'STOCK_COLUMN_NAMES_COLLIDE']));

let task = null;
let retryTimer = null;
let attempt = 0;                 // failure-ladder position
let completenessAttempt = 0;     // completeness-ladder position

const stamp = () => new Date().toLocaleString('en-IN', { timeZone: TZ });
const todayYMD = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

/** Read-only persisted source proof; row presence is never completeness. */
const todaySnapshotGap = () => getStockSnapshotGap({date:todayYMD()});

/** A completed run changes the figures the analytics responses hold. The
 *  60 s TTL bounds staleness; clearing them makes the run visible at once,
 *  as the manual sync paths do (W6-09). */
const bustAnalyticsCache = () => {
    bustPrefix('sales:');
    bustNamespace('targets:dashboard');
};

const proofSummary = (gap) => `${gap.captured}/${gap.expected} showrooms`
    + (gap.interim ? `, ${gap.interim} on interim completeness` : '');
const codesOf = (branches) => branches.map((branch) => branch.code).join(', ');

/**
 * One cron attempt: check today's proof, fetch, re-check. It never schedules
 * anything; the caller acts on the returned step. Dependencies are
 * injectable so the decision can be tested without the SP or a timer.
 *
 *   complete      every expected showroom has verified or interim proof;
 *   completeness  a showroom is still missing from the fetch: re-run after delaySec;
 *   give_up       the completeness budget is spent, or the only showrooms left
 *                 were returned but their proof was withheld for their data;
 *   retry         a transient failure: failure ladder, after delaySec;
 *   halt          a deterministic source error: no retry.
 */
export const runStockAttempt = async ({
    attempt: failureAttempt = 0,
    completenessAttempt: completenessStep = 0,
    fetchStock = stockAllBranches,
    readGap = todaySnapshotGap,
    clearStockCache = invalidateStockCache,
    bustAnalytics = bustAnalyticsCache,
    maxCompleteness = COMPLETENESS_MAX_ATTEMPTS,
    log = console,
} = {}) => {
    try {
        const gapBefore = await readGap();
        if (gapBefore.complete) {
            log.log(`[cron ${stamp()}] today's snapshot complete (${proofSummary(gapBefore)}) - stopping run`);
            return { action: 'complete', gap: gapBefore };
        }

        /* Distinguish "no snapshot at all" from "snapshot missing a showroom"
           so the log says which situation triggered this run. */
        if (gapBefore.hasAnyRows) {
            log.log(`[cron ${stamp()}] today's snapshot INCOMPLETE — ${proofSummary(gapBefore)}, `
                  + `missing: ${codesOf(gapBefore.missing)}`);
        }

        const label = failureAttempt === 0
            ? (gapBefore.hasAnyRows ? `completeness re-run #${completenessStep + 1}` : 'snapshot')
            : `retry #${failureAttempt}`;
        log.log(`\n[cron ${stamp()}] Stock ${label}`);
        clearStockCache();
        const result = await fetchStock({
            bypassCache:  true,
            source:       failureAttempt === 0 ? 'cron' : 'cron-retry',
            awaitStorage: true,
        });
        const rows = result?.recordset?.length ?? 0;
        const s = result?._storage || {};
        log.log(`[cron] observations stored — ${rows} rows, ${s.inserted ?? '?'} inserted of ${s.total ?? rows}`
              + (s.replacedRows ? `, ${s.replacedRows} earlier same-day rows replaced` : ''));
        if (s.interimBranchIds?.length) {
            log.log(`[cron] ${s.interimBranchIds.length} showroom(s) published as interim completeness (OQ-08)`);
        }
        /* Storage isolates proof failures per showroom: every branch's rows
           still commit and sync_log records the codes. An unmapped category
           is named, because that showroom cannot order until it is mapped. */
        if (s.proofFailures?.length) {
            log.warn(`[cron] stock proof rejected for `
                   + `${s.proofFailures.map((f) => `${f.branch_code ?? f.branch_id} (${describeStockProofFailure(f)})`).join(', ')} `
                   + `— rows stored, showroom left unverified`);
        }
        if (s.unmappedBranchCodes?.length) {
            log.warn(`[cron] stock rows with source codes outside the showroom roster: `
                   + `${s.unmappedBranchCodes.map((u) => `${u.code ?? '(blank)'} ${u.tags} tags`).join(', ')}`);
        }
        try { bustAnalytics(); } catch (error) { log.warn(`[cron] analytics cache clear failed (${error.message})`); }

        /* Re-check completeness. The SP omits unreachable branches without
           erroring, so a "successful" run can still be short a showroom. */
        const gapAfter = await readGap();
        if (gapAfter.complete) {
            log.log(`[cron] all ${gapAfter.expected} active showrooms captured (${proofSummary(gapAfter)})`);
            return { action: 'complete', gap: gapAfter, storage: s };
        }

        /* This run returned rows for a rejected showroom (rows 'replaced'), so
           the SP reached it: re-running would store and reject the same rows. */
        const withheld = new Set((s.proofFailures || []).filter((f) => f.rows === 'replaced').map((f) => Number(f.branch_id)));
        const refetch = gapAfter.missing.filter((branch) => !withheld.has(Number(branch.id)));
        const rejected = gapAfter.missing.filter((branch) => withheld.has(Number(branch.id)));
        if (!refetch.length) {
            log.warn(`[cron] ${codesOf(rejected)} returned by the source but proof was withheld for their data — `
                   + `not re-running the SP. Fix the listed codes; auto-heal keeps watching.`);
            return { action: 'give_up', gap: gapAfter, storage: s, refetch, rejected };
        }
        if (completenessStep >= maxCompleteness) {
            /* Give up for today. stockHealing takes it from here — its
               expected-branch set is seeded from the active roster, so a
               never-seen branch is not invisible to it. */
            log.warn(`[cron] still missing ${codesOf(refetch)} after `
                   + `${completenessStep} completeness re-runs — giving up for today. `
                   + `Check the showroom server / linked server. Auto-heal keeps watching.`);
            return { action: 'give_up', gap: gapAfter, storage: s, refetch, rejected };
        }
        const delaySec = COMPLETENESS_LADDER_SEC[Math.min(completenessStep, COMPLETENESS_LADDER_SEC.length - 1)];
        log.warn(`[cron] snapshot saved but missing ${codesOf(refetch)} — `
               + `re-running in ${Math.round(delaySec / 60)}m `
               + `(completeness attempt #${completenessStep + 1}/${maxCompleteness})`);
        return { action: 'completeness', delaySec, gap: gapAfter, storage: s, refetch, rejected };
    } catch (err) {
        if (DETERMINISTIC_STOCK_ERRORS.has(err?.code)) {
            log.warn(`[cron] attempt failed (${err.message}) — ${err.code} repeats on every retry, not retrying. `
                   + `The failure is recorded and auto-heal keeps watching.`);
            return { action: 'halt', error: err };
        }
        const delaySec = BACKOFF_LADDER_SEC[Math.min(failureAttempt, BACKOFF_LADDER_SEC.length - 1)];
        log.warn(`[cron] attempt failed (${err.message}) — retrying in ${delaySec}s (next attempt #${failureAttempt + 1})`);
        return { action: 'retry', delaySec, error: err };
    }
};

const runWithRetries = async () => {
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    const step = await runStockAttempt({ attempt, completenessAttempt });
    if (step.action === 'retry') {
        attempt += 1;
        retryTimer = setTimeout(runWithRetries, step.delaySec * 1000);
        return step;
    }
    attempt = 0;                 // any completed attempt resets the failure ladder
    if (step.action === 'completeness') {
        completenessAttempt += 1;
        retryTimer = setTimeout(runWithRetries, step.delaySec * 1000);
        return step;
    }
    completenessAttempt = 0;     // complete, give_up or halt ends today's run
    return step;
};

/* Unmapped stock rows (a source code outside the roster) may hold copies or
   linked twins stored before W2-01. branchRoster.relinkBranch links a newly
   registered code with a plain UPDATE, on registration and in the 01:00
   relink cron, and fails on the first such row. Imports never create them
   again, so this sweep runs at boot and before each 00:00 run, ahead of the
   relink. It never throws: a failed sweep is retried on the next tick. */
export const runUnmappedStockSweep = async () => {
    try {
        const result = await sweepUnmappedStockDuplicates();
        if (result.removed) {
            console.log(`[cron ${stamp()}] removed ${result.removed} duplicate unmapped stock rows `
                      + `(${result.copies} copies, ${result.twins} linked twins) across ${result.dates} dates`);
        }
        return result;
    } catch (err) {
        console.warn(`[cron ${stamp()}] unmapped stock sweep failed (${err.message}) — the next tick retries`);
        return { removed: 0, error: err.message };
    }
};

export const startStockCron = () => {
    if (task) return task;
    task = cron.schedule(SCHEDULE, () => {
        attempt = 0;               // fresh run, clear any leftover retry state
        completenessAttempt = 0;
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
        runUnmappedStockSweep().then(runWithRetries);
    }, { scheduled: true, timezone: TZ });

    console.log(`✓ Cron scheduled: stock snapshot  '${SCHEDULE}'  TZ=${TZ}  `
              + `(retry-until-success + branch-completeness re-runs enabled)`);
    runUnmappedStockSweep();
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
