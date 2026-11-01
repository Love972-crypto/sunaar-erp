import cron from 'node-cron';
import { discoverReportSyncJobs } from '../services/reportSyncCoordinator.service.js';
import { logInternalError } from '../utils/httpError.js';

let task = null;
let busy = false;
export const runReportSyncDiscovery = async () => {
    if (busy) return { state: 'already_running' };
    busy = true;
    try {
        const result = await discoverReportSyncJobs();
        console.log('[report-sync-control]', JSON.stringify(result));
        return result;
    } catch (error) {
        logInternalError('[report-sync-control] discovery failed', error);
        return { state: 'discovery_failed' };
    } finally { busy = false; }
};

export const startReportSyncControlCron = () => {
    if (task || process.env.DISABLE_REPORT_SYNC_CONTROL === '1') return;
    task = cron.schedule('*/5 * * * *', () => { void runReportSyncDiscovery(); }, { timezone: 'Asia/Kolkata' });
    void runReportSyncDiscovery();
};

export const stopReportSyncControlCron = () => { task?.stop(); task = null; };
