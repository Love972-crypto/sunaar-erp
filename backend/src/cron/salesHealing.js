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
   ─────────────────────────────────────────────────────────────────── */

import cron from 'node-cron';
import { detectAndQueueMissing, processHealQueue } from '../services/salesHealing.service.js';

const SCHEDULE = process.env.SALES_HEAL_SCHEDULE || '*/5 * * * *';
const TZ       = process.env.SALES_CRON_TZ        || 'Asia/Kolkata';

let task = null;
let busy = false;

const stamp = () => new Date().toLocaleString('en-IN', { timeZone: TZ });

const runOnce = async () => {
    if (busy) return;
    busy = true;
    try {
        const detect = await detectAndQueueMissing();
        if (detect.queued > 0) {
            console.log(`[sales-heal ${stamp()}] queued ${detect.queued} new missing cell(s)`);
        }
        const proc = await processHealQueue();
        if (proc.reaped > 0 || proc.attempts > 0) {
            console.log(`[sales-heal ${stamp()}] reaped=${proc.reaped} attempts=${proc.attempts} ` +
                        `healed=${proc.healed} pending=${proc.stillPending} stuck=${proc.stuck}`);
        }
    } catch (err) {
        console.error(`[sales-heal ${stamp()}] cycle failed: ${err.message}`);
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
