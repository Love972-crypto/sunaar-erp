import cron from 'node-cron';
import { runVerifiedReportSync } from '../services/verifiedReportSync.service.js';
import { verifiedReportPublicationEnabled } from '../utils/reportPublicationMode.js';
import { logInternalError } from '../utils/httpError.js';

let task = null, busy = false;
export const runVerifiedReportSyncTick = async () => {
    if (busy) return {state:'already_running'};
    busy = true;
    try { const result = await runVerifiedReportSync(); console.log('[verified-report-sync]',JSON.stringify(result)); return result; }
    catch (error) { logInternalError('[verified-report-sync] failed',error); return {state:'failed'}; }
    finally { busy = false; }
};
export const startVerifiedReportSyncCron = () => {
    if (task || !verifiedReportPublicationEnabled()) return;
    task = cron.schedule('* * * * *',()=>{void runVerifiedReportSyncTick();},{timezone:'Asia/Kolkata'});
    void runVerifiedReportSyncTick();
};
export const stopVerifiedReportSyncCron = () => { task?.stop(); task = null; };
