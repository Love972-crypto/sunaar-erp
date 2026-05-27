/* ───────────────────────────────────────────────────────────────────────
   Stock auto-heal cron — runs every 15 minutes IST.

   One cycle does two things:
     1. Detect new missing (snapshot_date, _branch_id) cells and queue them.
     2. Process due heal jobs (call stockAllBranches for today's cells;
        mark historical cells stuck immediately since the SP is today-only).

   Why 15 min (vs sales' 5 min):
     - The stock pipeline runs once/day (snapshot of live inventory), so
       healing pressure is much lower than the multi-times-a-day sales pull.
     - stockAllBranches is a heavier SP — bypassing cache and pulling all
       branches takes longer. Spacing cycles further apart keeps the SP
       load reasonable.

   Concurrency:
     - Single in-flight guard (`busy`) so two cycles never run together.
       MAX_HEALS_PER_CYCLE=5 caps how many cells one cycle touches; today
       cells share a single SP call.

   Off switch:
     Set DISABLE_STOCK_HEAL_CRON=1 to skip cron start at boot (useful for
     local dev or while investigating an incident).
   ─────────────────────────────────────────────────────────────────── */

import cron from 'node-cron';
import { detectAndQueueMissing, processHealQueue } from '../services/stockHealing.service.js';

const SCHEDULE = process.env.STOCK_HEAL_SCHEDULE || '*/15 * * * *';
const TZ       = process.env.STOCK_CRON_TZ        || 'Asia/Kolkata';

let task = null;
let busy = false;

const stamp = () => new Date().toLocaleString('en-IN', { timeZone: TZ });

const runOnce = async () => {
    if (busy) return;
    busy = true;
    try {
        const detect = await detectAndQueueMissing();
        if (detect.queued > 0) {
            console.log(`[stock-heal ${stamp()}] queued ${detect.queued} new missing cell(s)`);
        }
        const proc = await processHealQueue();
        if (proc.reaped > 0 || proc.attempts > 0) {
            console.log(`[stock-heal ${stamp()}] reaped=${proc.reaped} attempts=${proc.attempts} ` +
                        `healed=${proc.healed} pending=${proc.stillPending} stuck=${proc.stuck}`);
        }
    } catch (err) {
        console.error(`[stock-heal ${stamp()}] cycle failed: ${err.message}`);
    } finally {
        busy = false;
    }
};

export const startStockHealingCron = () => {
    if (task) return task;
    task = cron.schedule(SCHEDULE, runOnce, { scheduled: true, timezone: TZ });
    console.log(`✓ Cron scheduled: stock auto-heal '${SCHEDULE}'  TZ=${TZ}`);
    /* First run shortly after boot so we don't wait 15 min for the first
     * detection on a fresh deploy. */
    setTimeout(runOnce, 15_000).unref();
    return task;
};

export const stopStockHealingCron = () => {
    if (task) { task.stop(); task = null; }
};

/** Manual trigger (for diagnostics / admin "run now" button). */
export const runHealingNow = () => runOnce();
