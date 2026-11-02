import { useMemo,useState } from 'react';
import { salesApi } from '../../api/sales.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { businessToday } from '../../utils/salesReporting.js';
import { PageHeader,Surface,Tools,Section,Button,Banner,Pager,RecordList,SkeletonRows,Stat,EmptyState } from '../../anvatrix/index.js';
import { AsyncContentRegion } from '../../components/ui/AsyncContentRegion.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { reportHealthDefaults,reportHealthRangeError,healthStateLabel,healthReason,healthTimestamp,healthNumber,healthFullNumber,healthRows,healthQueueCount,healthAttemptBanner,healthAttemptLabel,healthAttemptDates } from './reportSyncHealthModel.js';
import './reportSyncHealth.css';

const period=data=>!data||data.eligibleDays==null?'Not available':!data.eligibleDays?healthStateLabel(data.state)
    :`${healthFullNumber(data.verifiedDays)} verified / ${healthFullNumber(data.eligibleDays)} eligible days · ${healthFullNumber(data.observedDays)} with rows · ${healthFullNumber(data.noDataDays)} missing`;
const current=data=>!data?'Outside date range':data.state==='verified'?'Verified snapshot':data.state==='certified_empty'?'Verified empty snapshot':healthStateLabel(data.state);
export default function ReportSyncHealth(){
    const today=businessToday();
    const [range,setRange]=useState(()=>reportHealthDefaults(today)),[draft,setDraft]=useState(range),[validation,setValidation]=useState(null);
    const [search,setSearch]=useState(''),[filter,setFilter]=useState('all'),[page,setPage]=useState(1);
    const health=useApiQuery(['report-sync-health',range],()=>salesApi.syncHealth(range),{retry:false});
    const report=health.data,rows=useMemo(()=>healthRows(report,{search,filter}),[report,search,filter]);
    const pages=Math.max(1,Math.ceil(rows.length/PAGINATION_PAGE_SIZE)),currentPage=Math.min(page,pages);
    const apply=()=>{const error=reportHealthRangeError(draft,today);setValidation(error);if(!error){setRange({...draft});setPage(1);}};
    const items=rows.slice((currentPage-1)*PAGINATION_PAGE_SIZE,currentPage*PAGINATION_PAGE_SIZE).map(branch=>({
        id:branch.id,title:branch.code,
        meta:`Sales today: ${current(branch.sales.currentDay)} · Kitty today: ${current(branch.kitty.currentDay)}`,
        badge:{label:branch.needsAttention?'Needs attention':branch.state==='trading'?'View coverage':healthStateLabel(branch.state),tone:branch.needsAttention?'warning':'neutral'},
        facts:[{k:'Trading since',v:branch.activeSince||'Not yet trading'},
            ...['sales','kitty'].flatMap(pipeline=>{const label=pipeline==='sales'?'Sales':'Kitty',attempt=branch.attempts[pipeline];return [
                {k:`${label} · recent attempts`,v:healthAttemptLabel(attempt.state)},
                {k:`${label} · latest attempt · IST`,v:healthTimestamp(attempt.lastAttemptAt)},
                {k:`${label} · overdue attempt dates`,v:healthAttemptDates(attempt)},
            ];}),
            {k:'Sales · selected dates',v:period(branch.sales.daily)},{k:'Kitty · selected dates',v:period(branch.kitty.daily)},
            {k:'Sales · proof as of',v:healthTimestamp(branch.sales.daily.verifiedAsOf)},{k:'Kitty · proof as of',v:healthTimestamp(branch.kitty.daily.verifiedAsOf)},
            {k:'Sales today · proof as of',v:healthTimestamp(branch.sales.currentDay?.verifiedAsOf)},{k:'Kitty today · proof as of',v:healthTimestamp(branch.kitty.currentDay?.verifiedAsOf)},
            {k:'Sales · last stored',v:healthTimestamp(branch.sales.daily.lastStoredAt)},{k:'Kitty · last stored',v:healthTimestamp(branch.kitty.daily.lastStoredAt)},
            {k:'Sales · missing days',v:branch.sales.daily.missingDates?.length?branch.sales.daily.missingDates.join(', '):branch.sales.daily.missingDates?'None in eligible dates':'Not available'},
            {k:'Kitty · missing days',v:branch.kitty.daily.missingDates?.length?branch.kitty.daily.missingDates.join(', '):branch.kitty.daily.missingDates?'None in eligible dates':'Not available'},
            {k:'Kitty · monthly windows',v:branch.kitty.monthly?.length?branch.kitty.monthly.map(window=>`${window.month}: ${healthStateLabel(window.state)}`).join(' · '):'No monthly window in this report'},
            {k:'Kitty · period windows',v:branch.kitty.periods?.length?branch.kitty.periods.map(window=>`${window.month} P${window.periodNo}: ${healthStateLabel(window.state)}`).join(' · '):'Periods not configured for these dates'},
            {k:'Retry issue',v:branch.issues.length?`${branch.issues[0].pipeline}: ${healthReason(branch.issues[0].error_code)}`:branch.issueCount>0?'Retry details are outside this sample':branch.issueCount===0?'No outstanding retry issue':'No rejected attempt in this issue sample'},
            {k:'Outstanding issues',v:healthFullNumber(branch.issueCount)},
            ...(branch.issues.length?[{k:'Reason code',v:branch.issues[0].error_code},{k:'Next attempt · IST',v:healthTimestamp(branch.issues[0].next_attempt_at)}]:[])],
        detail:<p className="ax-muted">A stored row is an observation. Verified coverage requires source evidence for the exact showroom and dates. An open day is a snapshot as of its proof time.</p>,
    }));
    const adapter=report?.sourceAdapter,alerts=report?.alerts,delivery=alerts?.deliveryStatus;
    const attemptBanner=healthAttemptBanner(report);
    return <Surface className="report-sync-health">
        <PageHeader title="Report Sync Health" subtitle="Sales and Kitty coverage for every active branch. India business dates."
            primary={<Button label={health.isFetching?'Refreshing…':'Refresh health'} disabled={health.isFetching} onClick={health.refetch}/>}/>
        <Tools ariaLabel="Report health filters" search={search} searchLabel="Find branch" searchPlaceholder="Branch code" onSearch={value=>{setSearch(value);setPage(1);}}
            filters={[{type:'date',key:'from',label:'From date · IST',value:draft.from,onChange:from=>setDraft({...draft,from})},
                {type:'date',key:'to',label:'To date · IST',value:draft.to,onChange:to=>setDraft({...draft,to})},
                {type:'select',key:'coverage',label:'Coverage filter',value:filter,options:[{value:'all',label:'All active branches'},{value:'attention',label:'Needs attention'}],onChange:value=>{setFilter(value);setPage(1);}}]}
            actions={<Button label="Apply dates" variant="ghost" onClick={apply}/>}/>
        {validation?<Banner tone="danger" title="Check the dates" body={validation}/>:null}
        <p className="ax-muted">Selected dates: {range.from} to {range.to} · Current-day status is shown when today is included. Read-only; refresh does not trigger a sync.</p>
        {health.backgroundError?<Banner tone="warning" title="Refresh failed" body={`Showing the last loaded report from ${healthTimestamp(report?.generatedAt)}. Try Refresh health again.`}/>:null}
        <AsyncContentRegion busy={health.isFetching} ready={Boolean(report||health.error)} minHeight="calc(var(--space-6) * 20)" className="report-sync-health-region" skeleton={<SkeletonRows count={6}/>}>
            {health.error?<Banner tone="danger" title="Could not load report health" body={health.error} action={<Button label="Try again" variant="ghost" onClick={health.refetch}/>}/>:null}
            {report?<>
                <div className="report-sync-health-stats">
                    <Stat label="Active branches" value={healthNumber(report.roster?.activeBranches)} exact={healthFullNumber(report.roster?.activeBranches)} caption="Includes registered and non-selling branches"/>
                    <Stat label="Waiting or retrying" value={healthNumber(healthQueueCount(report,['pending','retry','source_blocked','observed_partial']))} exact={healthFullNumber(healthQueueCount(report,['pending','retry','source_blocked','observed_partial']))} caption="Active mode only · includes incomplete observations"/>
                    <Stat label="Sales verified days" value={healthNumber(report.summary?.sales?.verifiedBranchDays)} exact={healthFullNumber(report.summary?.sales?.verifiedBranchDays)} caption="Showroom-days in selected dates"/>
                    <Stat label="Kitty verified days" value={healthNumber(report.summary?.kitty?.verifiedBranchDays)} exact={healthFullNumber(report.summary?.kitty?.verifiedBranchDays)} caption="Showroom-days in selected dates"/>
                </div>
                <Banner tone={adapter?.verifiedPublicationEnabled?'info':'warning'} title={adapter?.verifiedPublicationEnabled?'Authoritative sync enabled':adapter?.observedRecoveryEnabled?'Observed recovery enabled':'Automatic report sync not enabled'}
                    body={adapter?.verifiedPublicationEnabled?'Review each showroom’s proof time and missing dates. Current windows remain snapshots.':'Available rows can be recovered, but source completeness is not certified. Ask the source DBA or IT team to complete the authoritative connection.'}/>
                <Banner {...attemptBanner}/>
                <p className="ax-muted">Alerts: {!alerts?.configured?'Webhook not configured':!alerts.enabled?'Webhook configured · disabled':!alerts.schedulerEnabled?'Webhook enabled · scheduler disabled':'Webhook enabled'} · Report generated {healthTimestamp(report.generatedAt)}.</p>
                {delivery?<p className="ax-muted">Alert deliveries: {healthFullNumber(delivery.pending)} pending · {healthFullNumber(delivery.failed)} failed · Last delivered {healthTimestamp(delivery.lastDeliveredAt)}.</p>:null}
                <Section title="Branch Coverage" sub={`${healthFullNumber(rows.length)} active branches in this view · ${healthFullNumber(report.control?.queueIssueCount)} rejected jobs across all dates; ${report.control?.queueIssues?.length||0} shown in the issue sample.`}>
                    <div className="report-sync-health-list" aria-label="Branch sync coverage" aria-busy={health.isFetching}>
                        <RecordList items={items} empty={<EmptyState title="No branches match this view" body="Clear the branch search or choose all active branches."/>}/>
                    </div>
                    <Pager page={currentPage} pages={rows.length?pages:0} records={rows.length} onGo={setPage}/>
                </Section>
            </>:null}
        </AsyncContentRegion>
    </Surface>;
}
