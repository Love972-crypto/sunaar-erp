/* Scheme-calling roster gap detector/healer. */

import cron from 'node-cron';
import {
    detectAndQueueMissing,
    processHealQueue,
} from '../services/schemeCallingHealing.service.js';

const SCHEDULE = process.env.SCHEME_CALLING_HEAL_SCHEDULE || '*/15 * * * *';
const TZ = process.env.SALES_CRON_TZ || 'Asia/Kolkata';
let task = null;
let busy = false;

const runOnce = async () => {
    if (busy) return { skipped: true };
    busy = true;
    try {
        const detected = await detectAndQueueMissing();
        const processed = await processHealQueue();
        if (detected.queued || processed.attempts || processed.reaped) {
            console.log(`[scheme-calling-heal] queued=${detected.queued} attempts=${processed.attempts} healed=${processed.healed} stuck=${processed.stuck}`);
        }
        return { detected, processed };
    } catch (error) {
        console.error(`[scheme-calling-heal] cycle failed: ${error.message}`);
        throw error;
    } finally {
        busy = false;
    }
};

export const startSchemeCallingHealingCron = () => {
    if (task) return task;
    task = cron.schedule(SCHEDULE, () => runOnce().catch(() => {}), {
        scheduled: true,
        timezone: TZ,
    });
    console.log(`✓ Cron scheduled: scheme calling heal '${SCHEDULE}' TZ=${TZ}`);
    return task;
};

export const runSchemeCallingHealingNow = () => runOnce();

