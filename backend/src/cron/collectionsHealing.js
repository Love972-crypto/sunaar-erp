/* Collections auto-heal cron (mirror salesHealing). Every 15 min: detect
   missing (month, branch) cells → re-fetch the month.

   A cycle that HEALED a cell clears the analytics response cache, as
   salesDaily.js and the manual run-now handler do (W6-09 / W9-05); a cycle
   that healed nothing never flushes it. */

import cron from 'node-cron';
import { detectAndQueueMissing, processHealQueue } from '../services/collectionsHealing.service.js';
import { bustNamespace, bustPrefix } from '../lib/responseCache.js';
import { logInternalError } from '../utils/httpError.js';

const SCHEDULE = process.env.COLL_HEAL_SCHEDULE || '*/15 * * * *';
const TZ       = process.env.SALES_CRON_TZ || 'Asia/Kolkata';
let task = null, busy = false;

const bustAnalyticsCache = () => {
    bustPrefix('sales:');
    bustNamespace('targets:dashboard');
};

/* Collaborators, replaceable by tests only (setCollectionsHealingCronDependencies). */
const defaults = Object.freeze({ detectAndQueueMissing, processHealQueue, bustAnalyticsCache });
let deps = { ...defaults };

/** Tests only: replace collaborators; returns a function that restores them. */
export const setCollectionsHealingCronDependencies = (overrides = {}) => {
    const unknown = Object.keys(overrides).filter((name) => !Object.hasOwn(defaults, name));
    if (unknown.length) throw new Error(`Unknown collections heal cron dependencies: ${unknown.join(', ')}`);
    deps = { ...deps, ...overrides };
    return () => { deps = { ...defaults }; };
};

/* A failed bust must not read as a failed heal; the 60 s TTL still bounds it. */
const bustAfterHeal = (proc) => {
    if (!(proc?.healed > 0)) return false;
    try {
        deps.bustAnalyticsCache();
        return true;
    } catch (err) {
        logInternalError('[coll-heal] analytics cache bust failed', err, { level: 'warn' });
        return false;
    }
};

/** One cycle; resolves to the queue outcome, or null when skipped or failed. */
const runOnce = async () => {
    if (busy) return null;
    busy = true;
    try {
        const detect = await deps.detectAndQueueMissing();
        if (detect.queued > 0) console.log(`[coll-heal] queued ${detect.queued} missing cell(s)`);
        const proc = await deps.processHealQueue();
        if (proc.attempts > 0 || proc.reaped > 0)
            console.log(`[coll-heal] reaped=${proc.reaped} attempts=${proc.attempts} healed=${proc.healed} pending=${proc.stillPending} stuck=${proc.stuck}`);
        bustAfterHeal(proc);
        return proc;
    } catch (err) {
        console.error(`[coll-heal] cycle failed: ${err.message}`);
        return null;
    } finally { busy = false; }
};

export const startCollectionsHealingCron = () => {
    if (task) return task;
    task = cron.schedule(SCHEDULE, runOnce, { scheduled: true, timezone: TZ });
    console.log(`✓ Cron scheduled: collections heal '${SCHEDULE}'  TZ=${TZ}`);
    return task;
};
export const runCollectionsHealingNow = () => runOnce();
