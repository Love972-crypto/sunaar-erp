import cron from 'node-cron';
import { runReportSyncAlerts } from '../services/reportSyncAlerts.service.js';

let task = null, busy = false;
export const runReportSyncAlertCycle = async () => {
    if (busy) return { state: 'already_running' };
    busy = true;
    try { return await runReportSyncAlerts(); }
    catch { console.error('[report-sync-alerts] ALERT_CYCLE_FAILED'); return { state: 'failed' }; }
    finally { busy = false; }
};
export const startReportSyncAlertsCron = () => {
    if (task || process.env.REPORT_SYNC_ALERTS_ENABLED !== '1') return;
    task = cron.schedule('* * * * *', () => { void runReportSyncAlertCycle(); }, { timezone: 'Asia/Kolkata' });
    void runReportSyncAlertCycle();
};
export const stopReportSyncAlertsCron = () => { task?.stop(); task = null; };
