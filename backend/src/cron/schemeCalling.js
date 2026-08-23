/* Active-scheme customer snapshot: Sales-style intraday refresh plus a
   month-boundary refresh. */

import cron from 'node-cron';
import { syncSchemeCallingSource } from '../services/schemeCallingSource.service.js';

const INTRADAY_SCHEDULE = process.env.SCHEME_CALLING_CRON_SCHEDULE || '*/10 6-23 * * *';
const MIDNIGHT_SCHEDULE = process.env.SCHEME_CALLING_MIDNIGHT_SCHEDULE || '5 0 * * *';
const TZ = process.env.SALES_CRON_TZ || 'Asia/Kolkata';

let intradayTask = null;
let midnightTask = null;
let busy = false;

const runOnce = async (source = 'intraday-cron') => {
    if (busy) return { skipped: true, reason: 'already-running' };
    busy = true;
    try {
        const result = await syncSchemeCallingSource({ source });
        const missing = result.missingBranches?.map((branch) => branch.code).join(', ') || 'none';
        console.log(`[scheme-calling] ${result.status} raw=${result.rawRows} actionable=${result.actionableRows} tasks=${result.tasks} missing=${missing}`);
        return result;
    } catch (error) {
        console.error(`[scheme-calling] ${source} failed: ${error.message}`);
        throw error;
    } finally {
        busy = false;
    }
};

export const startSchemeCallingCron = () => {
    if (intradayTask && midnightTask) return { intradayTask, midnightTask };
    intradayTask = cron.schedule(INTRADAY_SCHEDULE, () => {
        runOnce('intraday-cron').catch(() => {});
    }, { scheduled: true, timezone: TZ });
    midnightTask = cron.schedule(MIDNIGHT_SCHEDULE, () => {
        runOnce('midnight-cron').catch(() => {});
    }, { scheduled: true, timezone: TZ });
    console.log(`✓ Cron scheduled: scheme calling '${INTRADAY_SCHEDULE}' + '${MIDNIGHT_SCHEDULE}' TZ=${TZ}`);
    setTimeout(() => runOnce('startup').catch(() => {}), 8_000).unref();
    return { intradayTask, midnightTask };
};

export const stopSchemeCallingCron = () => {
    if (intradayTask) intradayTask.stop();
    if (midnightTask) midnightTask.stop();
    intradayTask = null;
    midnightTask = null;
};

export const runSchemeCallingNow = () => runOnce('manual');

