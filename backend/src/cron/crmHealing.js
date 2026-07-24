/* ───────────────────────────────────────────────────────────────────────
   CRM auto-heal cron — every 15 min IST. Detects + processes missing
   (month, branch) cells. Mirrors sales / payments healing crons, but
   runs less often because CRM data is less time-sensitive.

   Off switch: DISABLE_CRM_HEAL_CRON=1
   ─────────────────────────────────────────────────────────────────── */

import cron from 'node-cron';
import { detectAndQueueMissing, processHealQueue } from '../services/crmHealing.service.js';

const SCHEDULE = process.env.CRM_HEAL_SCHEDULE || '*/15 * * * *';
const TZ       = process.env.CRM_CRON_TZ       || 'Asia/Kolkata';

let task = null;
let busy = false;

const stamp = () => new Date().toLocaleString('en-IN', { timeZone: TZ });

const runOnce = async () => {
    if (busy) return;
    busy = true;
    try {
        const detect = await detectAndQueueMissing();
        if (detect.queued > 0) {
            console.log(`[crm-heal ${stamp()}] queued ${detect.queued} new missing (month, branch) cell(s)`);
        }
        const proc = await processHealQueue();
        if (proc.pruned > 0 || proc.reaped > 0 || proc.attempts > 0) {
            console.log(`[crm-heal ${stamp()}] pruned=${proc.pruned} reaped=${proc.reaped} attempts=${proc.attempts} ` +
                        `healed=${proc.healed} pending=${proc.stillPending} stuck=${proc.stuck}`);
        }
    } catch (err) {
        console.error(`[crm-heal ${stamp()}] cycle failed: ${err.message}`);
    } finally {
        busy = false;
    }
};

export const startCrmHealingCron = () => {
    if (task) return task;
    task = cron.schedule(SCHEDULE, runOnce, { scheduled: true, timezone: TZ });
    console.log(`✓ Cron scheduled: crm auto-heal '${SCHEDULE}'  TZ=${TZ}`);
    /* First run a minute after boot — gives the schema bootstrap +
       branch cache time to settle. */
    setTimeout(runOnce, 60_000).unref();
    return task;
};

export const stopCrmHealingCron = () => {
    if (task) { task.stop(); task = null; }
};

export const runCrmHealingNow = () => runOnce();
