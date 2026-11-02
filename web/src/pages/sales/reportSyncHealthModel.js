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
    OBSERVATION_BRANCH_UNAVAILABLE:'The source did not provide usable rows for this showroom. Coverage is unknown; automatic retry remains queued.',
    RECENT_SYNC_ATTEMPT_OVERDUE:'A recent date has not had a source attempt within the 10-minute target. Ask IT to check the sync worker; data completeness remains unknown.',
    REPORT_SYNC_LEASE_EXPIRED:'A worker was interrupted. The queued job will retry.',
};
export const healthReason=code=>reasons[code]||'Automatic retry is queued. Share the reason code with IT if this persists.';
export const healthTimestamp=value=>value&&Number.isFinite(Date.parse(value))
    ?`${new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(value))} IST`:'Not recorded';
export const healthNumber=value=>value==null||!Number.isFinite(Number(value))?'Not available':new Intl.NumberFormat('en-IN',{notation:'compact',maximumFractionDigits:2}).format(Number(value));
export const healthFullNumber=value=>value==null||!Number.isFinite(Number(value))?'Not available':new Intl.NumberFormat('en-IN').format(Number(value));
export const healthAttemptLabel=state=>({within_target:'Within attempt target · completeness unverified',awaiting_attempt:'Waiting for first attempt',overdue:'Attempt overdue',
    not_applicable_authoritative:'Not measured in authoritative mode',not_trading:'Not yet trading',not_applicable:'Non-selling branch'}[state]||'Attempt status unavailable');
export const healthAttemptDates=data=>data?.state==='overdue'&&data.overdueDates?.length?data.overdueDates.join(', ')
    :['within_target','awaiting_attempt'].includes(data?.state)?'None at this check':healthAttemptLabel(data?.state);
export const healthAttemptBanner=report=>{
    const freshness=report?.attemptFreshness;
    if(freshness?.state==='not_applicable_authoritative')return {tone:'info',title:'Attempt cadence not measured in authoritative mode',body:'Review authoritative coverage and proof times below. This check does not report the observed worker as healthy.'};
    if(freshness?.state!=='ready')return {tone:'warning',title:'Attempt monitoring unavailable',body:'The recent sync-attempt check is unavailable. Review coverage below; missing monitoring is not evidence that sync is running.'};
    const attempts=healthRows(report).flatMap(branch=>Object.values(branch.attempts)).filter(attempt=>!['not_trading','not_applicable'].includes(attempt.state));
    const overdue=attempts.filter(attempt=>attempt.state==='overdue'),unknown=attempts.filter(attempt=>attempt.state==='unavailable');
    const overdueDays=overdue.reduce((sum,attempt)=>sum+Number(attempt.overdueDays),0);
    const scope=`${freshness.from} to ${freshness.to} · Checked ${healthTimestamp(freshness.checkedAt)}. This checks attempts, not data completeness, and is independent of the selected report dates.`;
    if(overdue.length)return {tone:'warning',title:'Recent sync attempts overdue',body:`${healthFullNumber(overdueDays)} showroom-day checks exceeded the ${healthFullNumber(freshness.targetSeconds/60)}-minute attempt target. Use Needs attention to see the affected dates.${unknown.length?' Some attempt statuses are unavailable.':''} ${scope}`};
    if(unknown.length)return {tone:'warning',title:'Some attempt statuses unavailable',body:`${healthFullNumber(unknown.length)} showroom/report checks have no attempt-monitoring result. Review their coverage below. ${scope}`};
    if(!attempts.length)return {tone:'info',title:'No eligible recent attempt checks',body:'No trading showroom has an eligible recent attempt check in this report. Coverage remains separate from attempt monitoring.'};
    if(attempts.some(attempt=>attempt.state==='awaiting_attempt'))return {tone:'info',title:'Recent sync attempts awaiting first run',body:`New checks are still within their initial attempt window. ${scope}`};
    return {tone:'info',title:'Recent attempts within target',body:`Recorded source attempts are within the ${healthFullNumber(freshness.targetSeconds/60)}-minute target. ${scope}`};
};
export const healthRows=(report,{search='',filter='all'}={})=>{
    const needle=search.trim().toUpperCase(),issues=[...(report?.control?.queueIssues||[]),...(report?.control?.discoveryIssues||[])];
    const completeCounts=new Map((report?.control?.branchIssueCounts||[]).map(row=>[Number(row.branch_id),Number(row.count)]));
    const freshness=report?.attemptFreshness;
    const attemptRows=new Map((freshness?.branches||[]).map(row=>[`${Number(row.branchId)}:${row.pipeline}`,row]));
    const attemptFor=(branch,pipeline)=>{
        if(['not_trading','not_applicable'].includes(branch.state))return {state:branch.state};
        if(freshness?.to&&branch.activeSince>freshness.to)return {state:'not_trading'};
        if(freshness?.state==='not_applicable_authoritative')return {state:freshness.state};
        const row=freshness?.state==='ready'?attemptRows.get(`${Number(branch.id)}:${pipeline}`):null;
        return row&&['within_target','awaiting_attempt','overdue'].includes(row.state)&&row.expectedDays>0?row:{state:'unavailable'};
    };
    const badWindows=branch=>branch.state==='trading'&&(['sales','kitty'].some(pipeline=>branch[pipeline]?.daily?.state==='not_configured')
        ||[...(branch.kitty?.monthly||[]),...(branch.kitty?.periods||[])].some(window=>['no_data','not_configured'].includes(window.state))
        ||(report?.kittyPeriodSettings||[]).some(setting=>setting.state==='invalid_configuration'));
    return(report?.branches||[]).map(branch=>({...branch,attempts:{sales:attemptFor(branch,'sales'),kitty:attemptFor(branch,'kitty')},issues:issues.filter(issue=>Number(issue.branch_id)===Number(branch.id)),
        issueCount:completeCounts.get(Number(branch.id))??(Array.isArray(report?.control?.branchIssueCounts)?0:null),
        needsAttention:['sales','kitty'].some(pipeline=>branch[pipeline]?.daily?.noDataDays>0)||badWindows(branch)
            ||completeCounts.get(Number(branch.id))>0||issues.some(issue=>Number(issue.branch_id)===Number(branch.id))
            ||['sales','kitty'].some(pipeline=>attemptFor(branch,pipeline).state==='overdue')}))
        .filter(branch=>(!needle||`${branch.code} ${branch.name||''}`.toUpperCase().includes(needle))&&(filter!=='attention'||branch.needsAttention));
};
export const healthActiveMode=report=>report?.sourceAdapter?.state?.startsWith('authoritative')||report?.sourceAdapter?.verifiedPublicationEnabled?'live':'observed';
export const healthQueueCount=(report,statuses)=>report?.control?.configured===true
    ?(report.control.rows||[]).filter(row=>row.mode===healthActiveMode(report)&&statuses.includes(row.status)).reduce((sum,row)=>sum+Number(row.jobs||0),0):null;
