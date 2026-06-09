/* Kitty auto-heal cron (mirror collectionsHealing). Every 15 min: detect
   missing (month, branch) cells → re-fetch the month. */

import cron from 'node-cron';
import { detectAndQueueMissing, processHealQueue } from '../services/kittyHealing.service.js';

const SCHEDULE = process.env.KITTY_HEAL_SCHEDULE || '*/15 * * * *';
const TZ       = process.env.SALES_CRON_TZ || 'Asia/Kolkata';
let task = null, busy = false;

const runOnce = async () => {
    if (busy) return;
    busy = true;
    try {
        const detect = await detectAndQueueMissing();
        if (detect.queued > 0) console.log(`[kitty-heal] queued ${detect.queued} missing cell(s)`);
        const proc = await processHealQueue();
        if (proc.attempts > 0 || proc.reaped > 0)
            console.log(`[kitty-heal] reaped=${proc.reaped} attempts=${proc.attempts} healed=${proc.healed} pending=${proc.stillPending} stuck=${proc.stuck}`);
    } catch (err) {
        console.error(`[kitty-heal] cycle failed: ${err.message}`);
    } finally { busy = false; }
};

export const startKittyHealingCron = () => {
    if (task) return task;
    task = cron.schedule(SCHEDULE, runOnce, { scheduled: true, timezone: TZ });
    console.log(`✓ Cron scheduled: kitty heal '${SCHEDULE}'  TZ=${TZ}`);
    return task;
};
export const runKittyHealingNow = () => runOnce();
