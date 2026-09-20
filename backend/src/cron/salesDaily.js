/* ───────────────────────────────────────────────────────────────────────
   Sales sync cron — TWO schedules, both IST, plus the thank-you catch-up.

     1. MIDNIGHT  (00:00)         Full re-sync of the just-closed calendar
                                  day's month (1st → yesterday).  This is
                                  the authoritative end-of-day snapshot
                                  with all corrections, refunds, GRNs.
                                  Retry-until-success with exponential
                                  backoff (1m → 15m capped).

     2. INTRADAY  (every 10 min)  06:00 → 23:50 IST, refresh the recent
                                  window (today and the days before it).
                                  Cheap one-day SP pulls.  Skipped silently
                                  on failure (next slot in 10 min retries).
                                  Each date goes through the shared per-date
                                  lock in sales.service.js (syncDateIfStale),
                                  so a dashboard refresh already pulling a
                                  date is joined, never doubled (W2-03).

     3. THANK-YOU (W9-05)         CRM thank-you tasks (crmThankYou.service.js)
                                  are generated ONLY after the midnight sync
                                  succeeds — or finds it already done, so a
                                  restart between the sync and generation
                                  still catches up — and on the catch-up
                                  schedule below. The intraday refresh never
                                  generates: an intraday bill has not been
                                  through the authoritative midnight re-sync.
                                  The catch-up is keyed on the last generated
                                  date and idempotent; a failure retries on
                                  its own ladder and never re-runs the sync.

     4. MONTH END (W9-05)         A month's last day is covered by an
                                  end-of-day sync only on the 1st. When every
                                  attempt that day failed, the next midnight
                                  syncs only the new month, so after its own
                                  sync succeeds the midnight run re-syncs the
                                  previous month once (source
                                  'midnight-cron-month-end'). Otherwise that
                                  day's bills could never become
                                  authoritative for thank-you tasks.

     5. INACTIVITY (GAP-13)      The purchase-inactivity call queue
                                  (crmInactivity.service.js) is raised ONCE
                                  PER INDIA DAY, after the midnight sync and
                                  the thank-you catch-up. It is a database job
                                  only: it reads the shared 3/6/12-month
                                  buckets and writes crm.customer_tasks.
                                  Running it every day is safe — it writes
                                  nothing until the operator sets
                                  'crm_purchase_inactivity_go_live', and one
                                  customer can raise at most ONE task per
                                  India month (source_event_key). So a day the
                                  process was down is not a lost cohort: the
                                  next day's run raises that month's. Like the
                                  thank-you catch-up it never throws, so a
                                  generation failure can never be mistaken for
                                  a sales sync failure and re-run the ~70 s SP.

   A successful sync clears the analytics response cache (W6-09), exactly as
   the manual sync paths do. The 00:00 → 06:00 gap is intentional for sales
   pulls; the thank-you catch-up and the inactivity queue are database jobs
   only.
   ─────────────────────────────────────────────────────────────────── */

import cron from 'node-cron';
import { syncCurrentMonth, syncMonth, syncRecentWindowIfStale } from '../services/sales.service.js';
import { MONTH_END_RESYNC_SOURCE, runThankYouCatchUp, uncoveredMonthEnd } from '../services/crmThankYou.service.js';
import { generateInactivityTasks } from '../services/crmInactivity.service.js';
import { bustNamespace, bustPrefix } from '../lib/responseCache.js';
import { pool } from '../config/db.js';

const MIDNIGHT_SCHEDULE = process.env.SALES_CRON_MIDNIGHT || '0 0 * * *';       // 00:00 IST
const INTRADAY_SCHEDULE = process.env.SALES_CRON_INTRADAY || '*/10 6-23 * * *'; // every 10m, 06:00–23:50
/* After the Kitty snapshot's 00:05 run and again in the morning, so a new
   Kitty account whose full snapshot finished after the sales sync is still
   generated well before it is due. */
const THANK_YOU_SCHEDULE = process.env.CRM_THANK_YOU_CATCH_UP || '30 0,6 * * *';
/* After the 00:30 thank-you catch-up, once per India day (GAP-13). */
const INACTIVITY_SCHEDULE = process.env.CRM_INACTIVITY_SCHEDULE || '45 0 * * *';
const TZ                = process.env.SALES_CRON_TZ       || 'Asia/Kolkata';

const BACKOFF_LADDER_SEC = [60, 120, 300, 600, 900];   // 1m, 2m, 5m, 10m, 15m

let midnightTask = null;
let intradayTask = null;
let thankYouTask = null;
let inactivityTask = null;
let retryTimer = null;
let thankYouRetryTimer = null;
let inactivityRetryTimer = null;
let attempt = 0;
let thankYouAttempt = 0;
let inactivityAttempt = 0;
let midnightBusy = false;
let intradayBusy = false;
let thankYouBusy = false;
let inactivityBusy = false;

const stamp = () => new Date().toLocaleString('en-IN', { timeZone: TZ });
const todayYMD = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

/** Has the midnight sync already succeeded for the current date? */
const midnightAlreadySynced = async () => {
    try {
        const today = todayYMD();
        const { rows } = await pool.query(
            `SELECT 1 FROM sales.sync_log
              WHERE status = 'success'
                AND source IN ('midnight-cron', 'midnight-cron-retry')
                AND (started_at AT TIME ZONE $2)::date = $1::date
              LIMIT 1`,
            [today, TZ],
        );
        return rows.length > 0;
    } catch {
        return false;
    }
};

/* W6-09: the same cache busting as the manual sync paths in the sales, org,
   kitty and collections controllers. */
const bustAnalyticsCache = () => {
    bustPrefix('sales:');
    bustNamespace('targets:dashboard');
};

/* Collaborators, replaceable by tests only (setSalesCronDependencies). */
const defaults = Object.freeze({
    syncCurrentMonth,
    syncMonth,
    syncRecentWindowIfStale,
    runThankYouCatchUp,
    generateInactivityTasks,
    uncoveredMonthEnd,
    midnightAlreadySynced,
    bustAnalyticsCache,
});
let deps = { ...defaults };

/** Tests only: replace collaborators; returns a function that restores them. */
export const setSalesCronDependencies = (overrides = {}) => {
    const unknown = Object.keys(overrides).filter((name) => !Object.hasOwn(defaults, name));
    if (unknown.length) throw new Error(`Unknown sales cron dependencies: ${unknown.join(', ')}`);
    deps = { ...deps, ...overrides };
    return () => { deps = { ...defaults }; };
};

/* Thank-you catch-up. Never throws: a generation failure must not look like
   a sales sync failure (that would re-run the ~70 s SP). It retries on its
   own ladder instead; the next run covers the same days because the
   catch-up is keyed on the last generated date. */
const runThankYouSafely = async (trigger) => {
    if (thankYouBusy) return { skipped: 'already-running' };
    thankYouBusy = true;
    if (thankYouRetryTimer) { clearTimeout(thankYouRetryTimer); thankYouRetryTimer = null; }
    try {
        const r = await deps.runThankYouCatchUp();
        thankYouAttempt = 0;
        const generation = r?.generation;
        const reconcile = r?.reconcile;
        console.log(`[crm-thank-you ${stamp()}] ${trigger}: ${r?.status}`
            + (generation?.range ? ` ${generation.range.from}→${generation.range.to} inserted=${generation.inserted ?? 0}/${generation.candidates ?? 0}` : '')
            + (reconcile ? ` review flagged=${reconcile.flagged} cleared=${reconcile.cleared}`
                + ` source_unavailable=${reconcile.source_unavailable ?? 0}` : '')
            + (r?.gaps || []).map((gap) => ` gap ${gap.from}→${gap.to} (${gap.reason}) needs an admin backfill with preview`).join(''));
        return r;
    } catch (err) {
        const delay = BACKOFF_LADDER_SEC[Math.min(thankYouAttempt, BACKOFF_LADDER_SEC.length - 1)];
        thankYouAttempt += 1;
        console.warn(`[crm-thank-you ${stamp()}] ${trigger} failed (${err.message}) — retrying in ${delay}s`);
        thankYouRetryTimer = setTimeout(() => { runThankYouSafely('retry'); }, delay * 1000);
        thankYouRetryTimer.unref?.();
        return { failed: true };
    } finally {
        thankYouBusy = false;
    }
};

/* Purchase-inactivity call queue (GAP-13; owner decision 20-Sep-2026, batch
   14: "raise a call task automatically at 3, 6 and 12 months of no
   purchase"). Never throws, for the same reason the thank-you catch-up never
   throws: a generation failure must not look like a sales sync failure. It
   retries on its own ladder, and the next daily run covers the same month
   anyway, because the queue is idempotent per customer per India month. */
const runInactivitySafely = async (trigger) => {
    if (inactivityBusy) return { skipped: 'already-running' };
    inactivityBusy = true;
    if (inactivityRetryTimer) { clearTimeout(inactivityRetryTimer); inactivityRetryTimer = null; }
    try {
        const r = await deps.generateInactivityTasks({ job: 'crm-purchase-inactivity' });
        inactivityAttempt = 0;
        console.log(`[crm-inactivity ${stamp()}] ${trigger}: ${r?.status}${r?.month ? ` ${r.month}` : ''}`
            + (r?.status === 'generated'
                ? ` inserted=${r.inserted ?? 0}/${r.candidates ?? 0} already=${r.already_raised ?? 0}`
                    + ` restricted=${r.restricted ?? 0} unassigned=${r.unassigned ?? 0}`
                : ` (${r?.reason ?? 'no reason reported'})`));
        return r;
    } catch (err) {
        const delay = BACKOFF_LADDER_SEC[Math.min(inactivityAttempt, BACKOFF_LADDER_SEC.length - 1)];
        inactivityAttempt += 1;
        console.warn(`[crm-inactivity ${stamp()}] ${trigger} failed (${err.message}) — retrying in ${delay}s`);
        inactivityRetryTimer = setTimeout(() => { runInactivitySafely('retry'); }, delay * 1000);
        inactivityRetryTimer.unref?.();
        return { failed: true };
    } finally {
        inactivityBusy = false;
    }
};

/* Month-end repair: after the current sync succeeded, re-sync the previous
   month once when its last day was never covered by an end-of-day sync.
   Never throws and never enters the midnight retry ladder: the current
   month is already synced, and the next midnight run (or a restart) checks
   again. */
const resyncUncoveredMonthEnd = async () => {
    try {
        const gap = await deps.uncoveredMonthEnd();
        if (!gap) return null;
        console.log(`[sales-cron ${stamp()}] ${gap.last_day} was never covered by an end-of-day sync — re-syncing ${gap.month}`);
        const r = await deps.syncMonth(gap.month, { source: MONTH_END_RESYNC_SOURCE });
        console.log(`[sales-cron] month-end re-sync complete — month=${gap.month} ins=${r?.inserted} del=${r?.deleted}`);
        return { month: gap.month, synced: true };
    } catch (err) {
        console.warn(`[sales-cron] month-end re-sync failed (${err.message}) — the next midnight run retries`);
        return { failed: true };
    }
};

const runMidnightWithRetries = async () => {
    if (midnightBusy) return;
    midnightBusy = true;
    try {
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }

    if (await deps.midnightAlreadySynced()) {
        if (attempt > 0) console.log(`[sales-cron ${stamp()}] midnight already done — stopping retries`);
        attempt = 0;
        /* The sync-once guard must not skip generation (or the month-end
           repair): the process may have restarted after the sync committed
           but before either ran. */
        const monthEnd = await resyncUncoveredMonthEnd();
        if (monthEnd?.synced) deps.bustAnalyticsCache();
        await runThankYouSafely('midnight-already-synced');
        return;
    }

    const label = attempt === 0 ? 'midnight sync' : `midnight retry #${attempt}`;
    console.log(`\n[sales-cron ${stamp()}] ${label}`);
    let synced = false;
    try {
        const source = attempt === 0 ? 'midnight-cron' : 'midnight-cron-retry';
        const r = await deps.syncCurrentMonth({ source });
        console.log(`[sales-cron] midnight complete — month=${r.yyyyMM} ins=${r.inserted} del=${r.deleted}`);
        attempt = 0;
        synced = true;
    } catch (err) {
        const delay = BACKOFF_LADDER_SEC[Math.min(attempt, BACKOFF_LADDER_SEC.length - 1)];
        attempt += 1;
        console.warn(`[sales-cron] midnight failed (${err.message}) — retrying in ${delay}s`);
        retryTimer = setTimeout(runMidnightWithRetries, delay * 1000);
    }
    if (synced) {
        await resyncUncoveredMonthEnd();
        deps.bustAnalyticsCache();
        await runThankYouSafely('midnight-sync');
    }
    } finally {
        midnightBusy = false;
    }
};

const runIntradayOnce = async () => {
    if (intradayBusy) return;   // skip if the previous slot is still running
    intradayBusy = true;
    try {
        /* maxAgeSec 0: always re-pull, but join a refresh of the same date
           that is already running instead of starting a second SP call. */
        const r = await deps.syncRecentWindowIfStale({ source: 'intraday-cron', maxAgeSec: 0 });
        const results = r?.results || [];
        const inserted = results.reduce((sum, item) => sum + (Number(item?.inserted) || 0), 0);
        const deleted = results.reduce((sum, item) => sum + (Number(item?.deleted) || 0), 0);
        const joined = results.filter((item) => item?.skipped).length;
        console.log(`[sales-intraday ${stamp()}] ok — ins=${inserted} del=${deleted}${joined ? ` skipped=${joined}` : ''}`);
        if (results.some((item) => item?.success)) deps.bustAnalyticsCache();
        /* Deliberately no thank-you generation here (W9-05). */
    } catch (err) {
        console.warn(`[sales-intraday ${stamp()}] failed: ${err.message} (next slot retries)`);
    } finally {
        intradayBusy = false;
    }
};

export const startSalesCron = () => {
    if (midnightTask && intradayTask && thankYouTask && inactivityTask) {
        return { midnightTask, intradayTask, thankYouTask, inactivityTask };
    }

    midnightTask = cron.schedule(MIDNIGHT_SCHEDULE, () => {
        attempt = 0;
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
        runMidnightWithRetries();
    }, { scheduled: true, timezone: TZ });

    intradayTask = cron.schedule(INTRADAY_SCHEDULE, () => {
        runIntradayOnce();
    }, { scheduled: true, timezone: TZ });

    thankYouTask = cron.schedule(THANK_YOU_SCHEDULE, () => {
        thankYouAttempt = 0;
        runThankYouSafely('scheduled-catch-up');
    }, { scheduled: true, timezone: TZ });

    inactivityTask = cron.schedule(INACTIVITY_SCHEDULE, () => {
        inactivityAttempt = 0;
        runInactivitySafely('scheduled-daily');
    }, { scheduled: true, timezone: TZ });

    console.log(`✓ Cron scheduled: sales midnight '${MIDNIGHT_SCHEDULE}'  TZ=${TZ} (retry-until-success)`);
    console.log(`✓ Cron scheduled: sales intraday '${INTRADAY_SCHEDULE}'  TZ=${TZ} (every 10m, 06–23 IST)`);
    console.log(`✓ Cron scheduled: CRM thank-you catch-up '${THANK_YOU_SCHEDULE}'  TZ=${TZ} (after the midnight sync, never intraday)`);
    console.log(`✓ Cron scheduled: CRM purchase-inactivity queue '${INACTIVITY_SCHEDULE}'  TZ=${TZ} (once per India day, idempotent per month)`);
    setTimeout(runMidnightWithRetries, 1000).unref();
    return { midnightTask, intradayTask, thankYouTask, inactivityTask };
};

export const stopSalesCron = () => {
    if (midnightTask) { midnightTask.stop(); midnightTask = null; }
    if (intradayTask) { intradayTask.stop(); intradayTask = null; }
    if (thankYouTask) { thankYouTask.stop(); thankYouTask = null; }
    if (inactivityTask) { inactivityTask.stop(); inactivityTask = null; }
    if (retryTimer)   { clearTimeout(retryTimer); retryTimer = null; }
    if (thankYouRetryTimer) { clearTimeout(thankYouRetryTimer); thankYouRetryTimer = null; }
    if (inactivityRetryTimer) { clearTimeout(inactivityRetryTimer); inactivityRetryTimer = null; }
    attempt = 0;
    thankYouAttempt = 0;
    inactivityAttempt = 0;
};

/** Manual triggers (useful for testing). */
export const runSalesCronNow = () => {
    attempt = 0;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    return runMidnightWithRetries();
};
export const runIntradayNow = () => runIntradayOnce();
export const runThankYouCatchUpNow = () => {
    thankYouAttempt = 0;
    return runThankYouSafely('manual');
};
export const runInactivityNow = () => {
    inactivityAttempt = 0;
    return runInactivitySafely('manual');
};
