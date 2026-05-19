/* ───────────────────────────────────────────────────────────────────────
   Payments auto-heal cron — every 5 minutes IST.
   Detects + processes missing (date, branch) cells. Mirrors sales-heal.

   Off switch: DISABLE_PAYMENTS_HEAL_CRON=1
   ─────────────────────────────────────────────────────────────────── */

import cron from 'node-cron';
import { detectAndQueueMissing, processHealQueue } from '../services/paymentsHealing.service.js';

const SCHEDULE = process.env.PAYMENTS_HEAL_SCHEDULE || '*/5 * * * *';
const TZ       = process.env.PAYMENTS_CRON_TZ      || 'Asia/Kolkata';

let task = null;
let busy = false;

const stamp = () => new Date().toLocaleString('en-IN', { timeZone: TZ });

const runOnce = async () => {
    if (busy) return;
    busy = true;
    try {
        const detect = await detectAndQueueMissing();
        if (detect.queued > 0) {
            console.log(`[payments-heal ${stamp()}] queued ${detect.queued} new missing cell(s)`);
        }
        const proc = await processHealQueue();
        if (proc.reaped > 0 || proc.attempts > 0) {
            console.log(`[payments-heal ${stamp()}] reaped=${proc.reaped} attempts=${proc.attempts} ` +
                        `healed=${proc.healed} pending=${proc.stillPending} stuck=${proc.stuck}`);
        }
    } catch (err) {
        console.error(`[payments-heal ${stamp()}] cycle failed: ${err.message}`);
    } finally {
        busy = false;
    }
};

export const startPaymentsHealingCron = () => {
    if (task) return task;
    task = cron.schedule(SCHEDULE, runOnce, { scheduled: true, timezone: TZ });
    console.log(`✓ Cron scheduled: payments auto-heal '${SCHEDULE}'  TZ=${TZ}`);
    /* First run shortly after boot so we don't wait 5 min for first detection. */
    setTimeout(runOnce, 20_000).unref();
    return task;
};

export const stopPaymentsHealingCron = () => {
    if (task) { task.stop(); task = null; }
};

export const runHealingNow = () => runOnce();
