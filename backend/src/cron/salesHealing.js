/* ───────────────────────────────────────────────────────────────────────
   Sales auto-heal cron — runs every 5 minutes IST.

   One cycle does two things:
     1. Detect new missing (date, branch) cells and queue them.
     2. Process due heal jobs (call syncDate; record outcome).

   Concurrency:
     - Single in-flight guard (`busy`) so two cycles never run together.
       Each syncDate call inside processHealQueue takes ~5-10s; with
       MAX_HEALS_PER_CYCLE=5 and grouping by date, a cycle finishes well
       inside the 5-minute window even worst case.

   Off switch:
     Set DISABLE_HEAL_CRON=1 to skip cron start at boot (useful for
     local dev or while investigating an incident).

   Analytics cache (W6-09 / W9-05):
     A cycle that HEALED a cell rewrote figures the analytics responses
     hold, so it clears them exactly as salesDaily.js and the manual
     run-now handler do; otherwise the healed day could stay stale for a
     full ANALYTICS_TTL_MS. A cycle that healed nothing — the usual idle
     5-minute tick, or a retry whose cell is still missing — leaves the
     cache alone, so the heal cron never flushes it on a timer.
   ─────────────────────────────────────────────────────────────────── */

import cron from 'node-cron';
import { detectAndQueueMissing, processHealQueue } from '../services/salesHealing.service.js';
import { bustNamespace, bustPrefix } from '../lib/responseCache.js';
import { logInternalError } from '../utils/httpError.js';

const SCHEDULE = process.env.SALES_HEAL_SCHEDULE || '*/5 * * * *';
const TZ       = process.env.SALES_CRON_TZ        || 'Asia/Kolkata';

let task = null;
let busy = false;

const stamp = () => new Date().toLocaleString('en-IN', { timeZone: TZ });

const bustAnalyticsCache = () => {
    bustPrefix('sales:');
    bustNamespace('targets:dashboard');
};

/* Collaborators, replaceable by tests only (setSalesHealingCronDependencies). */
const defaults = Object.freeze({ detectAndQueueMissing, processHealQueue, bustAnalyticsCache });
let deps = { ...defaults };

/** Tests only: replace collaborators; returns a function that restores them. */
export const setSalesHealingCronDependencies = (overrides = {}) => {
    const unknown = Object.keys(overrides).filter((name) => !Object.hasOwn(defaults, name));
    if (unknown.length) throw new Error(`Unknown sales heal cron dependencies: ${unknown.join(', ')}`);
    deps = { ...deps, ...overrides };
    return () => { deps = { ...defaults }; };
};

/* A failed bust must not read as a failed heal: the rows are already written,
   and the 60 s TTL still bounds how long the old figures can be served. */
const bustAfterHeal = (proc) => {
    if (!(proc?.healed > 0)) return false;
    try {
        deps.bustAnalyticsCache();
        return true;
    } catch (err) {
        logInternalError('[sales-heal] analytics cache bust failed', err, { level: 'warn' });
        return false;
    }
};

/** One cycle. Resolves to the queue outcome (null when another cycle is
 *  already running or this one failed); never rejects. */
const runOnce = async () => {
    if (busy) return null;
    busy = true;
    try {
        const detect = await deps.detectAndQueueMissing();
        if (detect.queued > 0) {
            console.log(`[sales-heal ${stamp()}] queued ${detect.queued} new missing cell(s)`);
        }
        const proc = await deps.processHealQueue();
        if (proc.reaped > 0 || proc.attempts > 0) {
            console.log(`[sales-heal ${stamp()}] reaped=${proc.reaped} attempts=${proc.attempts} ` +
                        `healed=${proc.healed} pending=${proc.stillPending} stuck=${proc.stuck}`);
        }
        bustAfterHeal(proc);
        return proc;
    } catch (err) {
        console.error(`[sales-heal ${stamp()}] cycle failed: ${err.message}`);
        return null;
    } finally {
        busy = false;
    }
};

export const startSalesHealingCron = () => {
    if (task) return task;
    task = cron.schedule(SCHEDULE, runOnce, { scheduled: true, timezone: TZ });
    console.log(`✓ Cron scheduled: sales auto-heal '${SCHEDULE}'  TZ=${TZ}`);
    /* First run shortly after boot so we don't wait 5 min for the first
     * detection on a fresh deploy. */
    setTimeout(runOnce, 15_000).unref();
    return task;
};

export const stopSalesHealingCron = () => {
    if (task) { task.stop(); task = null; }
};

/** Manual trigger (for diagnostics / admin "run now" button). */
export const runHealingNow = () => runOnce();
