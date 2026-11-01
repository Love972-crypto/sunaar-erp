import cron from 'node-cron';
import { runObservedReportRecovery } from '../services/observedReportRecovery.service.js';
import { logInternalError } from '../utils/httpError.js';
import { verifiedReportPublicationEnabled } from '../utils/reportPublicationMode.js';

let task=null,busy=false;
export const runObservedRecoveryTick=async()=>{
    if(verifiedReportPublicationEnabled())return {state:'authoritative_mode'};
    if(busy)return {state:'already_running'};
    busy=true;
    try{
        const result=await runObservedReportRecovery();
        console.log('[observed-report-recovery]',JSON.stringify(result));
        return result;
    }catch(error){logInternalError('[observed-report-recovery] failed',error);return {state:'failed'};}
    finally{busy=false;}
};
export const startObservedReportRecoveryCron=()=>{
    if(task||process.env.DISABLE_OBSERVED_REPORT_RECOVERY==='1'||verifiedReportPublicationEnabled())return;
    task=cron.schedule('*/2 * * * *',()=>{void runObservedRecoveryTick();},{timezone:'Asia/Kolkata'});
    void runObservedRecoveryTick();
};
export const stopObservedReportRecoveryCron=()=>{task?.stop();task=null;};
