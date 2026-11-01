export const reportHealthDefaults = today => ({from:new Date(Date.parse(`${today}T00:00:00Z`)-29*86400000).toISOString().slice(0,10),to:today});
export const reportHealthRangeError = ({from,to},today) => {
    const valid=value=>/^\d{4}-\d{2}-\d{2}$/.test(value||'') && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0,10)===value;
    if(!valid(from)||!valid(to))return 'Choose valid From and To dates.';
    if(from>to)return 'From must be on or before To.';
    if(to>today)return 'Choose dates through today in India time.';
    if((Date.parse(to)-Date.parse(from))/86400000>=90)return 'Choose at most 90 days.';
    return null;
};
export const healthStateLabel = state => ({verified:'Verified',certified_empty:'Verified empty',observed:'Observed · unverified',no_data:'No data',
    not_trading:'Not yet trading',not_open:'Not open in range',not_applicable:'Non-selling branch',not_configured:'Storage not configured'}[state]||'Not available');
const reasons={
    SOURCE_REPORT_INCOMPLETE:'Source returned incomplete data. Automatic retry remains queued.',
    SOURCE_REPORT_UNVERIFIED:'Rows are stored; the source has not certified completeness.',
    SALES_OBSERVED_OWNER_REVIEW_REQUIRED:'Review the source RSO assignment. Existing ownership is preserved.',
    REPORT_SOURCE_CONFIGURATION_INVALID:'Ask IT to check the authoritative source configuration.',
    REPORT_SOURCE_CAPABILITIES_INVALID:'Ask the source DBA to check the required report contract.',
    REPORT_SOURCE_CAPABILITIES_MISMATCH:'Ask the source DBA to check the report contract and source identity.',
    REPORT_SOURCE_UNAVAILABLE:'The source service is unavailable. Ask IT to check connectivity; the scheduler will retry.',
    REPORT_SOURCE_TIMEOUT:'The source service timed out. Ask the DBA to check report duration; the scheduler will retry.',
    REPORT_SOURCE_AUTH_FAILED:'Ask IT to check the source service credentials.',
    REPORT_SOURCE_REQUEST_FAILED:'Source request failed. Automatic retry remains queued.',
    SOURCE_BRANCH_ABSENT:'This showroom was absent from the source response. Automatic retry remains queued.',
    REPORT_SYNC_LEASE_EXPIRED:'A worker was interrupted. The queued job will retry.',
};
export const healthReason=code=>reasons[code]||'Automatic retry is queued. Share the reason code with IT if this persists.';
export const healthTimestamp=value=>value&&Number.isFinite(Date.parse(value))
    ?`${new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(value))} IST`:'Not recorded';
export const healthNumber=value=>value==null||!Number.isFinite(Number(value))?'Not available':new Intl.NumberFormat('en-IN',{notation:'compact',maximumFractionDigits:2}).format(Number(value));
export const healthFullNumber=value=>value==null||!Number.isFinite(Number(value))?'Not available':new Intl.NumberFormat('en-IN').format(Number(value));
export const healthRows=(report,{search='',filter='all'}={})=>{
    const needle=search.trim().toUpperCase(),issues=[...(report?.control?.queueIssues||[]),...(report?.control?.discoveryIssues||[])];
    const completeCounts=new Map((report?.control?.branchIssueCounts||[]).map(row=>[Number(row.branch_id),Number(row.count)]));
    const badWindows=branch=>branch.state==='trading'&&(['sales','kitty'].some(pipeline=>branch[pipeline]?.daily?.state==='not_configured')
        ||[...(branch.kitty?.monthly||[]),...(branch.kitty?.periods||[])].some(window=>['no_data','not_configured'].includes(window.state))
        ||(report?.kittyPeriodSettings||[]).some(setting=>setting.state==='invalid_configuration'));
    return(report?.branches||[]).map(branch=>({...branch,issues:issues.filter(issue=>Number(issue.branch_id)===Number(branch.id)),
        issueCount:completeCounts.get(Number(branch.id))??(Array.isArray(report?.control?.branchIssueCounts)?0:null),
        needsAttention:['sales','kitty'].some(pipeline=>branch[pipeline]?.daily?.noDataDays>0)||badWindows(branch)
            ||completeCounts.get(Number(branch.id))>0||issues.some(issue=>Number(issue.branch_id)===Number(branch.id))}))
        .filter(branch=>(!needle||`${branch.code} ${branch.name||''}`.toUpperCase().includes(needle))&&(filter!=='attention'||branch.needsAttention));
};
export const healthActiveMode=report=>report?.sourceAdapter?.state?.startsWith('authoritative')||report?.sourceAdapter?.verifiedPublicationEnabled?'live':'observed';
export const healthQueueCount=(report,statuses)=>report?.control?.configured===true
    ?(report.control.rows||[]).filter(row=>row.mode===healthActiveMode(report)&&statuses.includes(row.status)).reduce((sum,row)=>sum+Number(row.jobs||0),0):null;
