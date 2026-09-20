import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { salesApi } from '../../api/sales.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useOwnedDraft } from '../../hooks/useOwnedDraft.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { SalesReportingFilters } from '../../components/sales/SalesReportingFilters.jsx';
import { AppButton, AppDataTable, AppDropdown, AppInput, AppSearchBar, KpiCard, MobileDataCard, PageContainer, ResponsiveGrid, SectionCard as Section } from '../../components/shared/index.js';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { IconDownload, IconRefresh } from '../../components/ui/Icons.jsx';
import { businessToday, reportingFilterError, reportingRange } from '../../utils/salesReporting.js';
import { compactRs, prettyDate } from '../../utils/numberFormat.js';
import { parseRsoLabel } from '../../utils/rso.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { downloadCsv, toReportCsv } from '../../utils/csv.js';
import { rawSalesMoneyTitle } from './salesCategoryModel.js';
import { AUDIT_STATUSES, AUDIT_EXPORT_COLUMNS, auditStatusLabel, auditBranchLabel, auditItemLabel, auditFilters, writeAuditFilters,
    validateAuditReport, auditReviewBody, validateAuditReview, auditReviewSaveError, auditExportRows, auditExportMeta, auditDraftKey, emptyAuditDraft, sanitizeAuditDraft } from './salesAuditModel.js';
import './SalesAudit.css';

const fmtTime = value => value && Number.isFinite(Date.parse(value)) ? new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium', hourCycle: 'h23',
}).format(new Date(value)) : 'Not recorded';
const count = value => value == null ? '—' : new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 2 }).format(value);
const fullCount = value => value == null ? 'No data' : new Intl.NumberFormat('en-IN').format(value);
const money = value => value == null ? 'No data' : <span title={rawSalesMoneyTitle(value)}>{compactRs(value)}</span>;
const RsoCell = ({ raw }) => {
    if (!raw) return <span className="sales-audit__muted">Not set</span>;
    const { name, empCode } = parseRsoLabel(raw);
    return <span className="sales-audit__rso" title={raw}>{empCode && <strong>{empCode}</strong>} {name}</span>;
};
const Status = ({ item }) => <span className={`sales-audit__status is-${item.net_status}`}>{auditStatusLabel(item.net_status)}</span>;
const Identity = ({ item }) => <div className="sales-audit__identity"><strong title={item.invno}>{item.invno}</strong>
    <span title={item.tagid}>{item.tagid} · {prettyDate(item.sale_date)}</span>
    <small>{item.item_kind === 'legacy_review' ? 'Historical review note' : item.item_kind === 'legacy_event' ? 'Historical change' : `Qty ${item.source_qty} · ${item.source_code}`}</small></div>;
const Showroom = ({ item }) => <div className="sales-audit__identity"><span title={item.branch_name || undefined}>{item.branch_code || 'Unresolved'}</span>
    <small>{auditBranchLabel(item)}</small></div>;
const eventLabel = event => ({ change: 'RSO field changed', review: 'Review recorded', revoke: 'Review reopened', legacy_review: 'Historical review note' }[event.event_kind] || 'Historical event');
const EventContent = ({ event }) => event.event_kind === 'change'
    ? <div className="sales-audit__event"><div><RsoCell raw={event.old_rso} /> <span aria-label="changed to">→</span> <RsoCell raw={event.new_rso} /></div>
        {event.identity_state === 'source_verified' ? <small>Captured sales value: {money(event.before_snapshot?.sales_value)} → {money(event.after_snapshot?.sales_value)}</small>
            : <small>Exact showroom and signed quantity were not captured.</small>}</div>
    : <div className="sales-audit__event"><strong>{event.reviewer_name || 'Reviewer not recorded'}</strong>
        <span>{event.note || 'No note recorded'}</span>{event.through_change_id && <small>Reviewed through change {event.through_change_id}</small>}</div>;

function AuditHistory({ item, actor, page, onPage }) {
    const query = useApiQuery(['sales','rso-audit','history',actor,item.group_id,page],()=>salesApi.rsoAudit({
        from:item.sale_date,to:item.sale_date,group_id:item.group_id,page,perPage:15,
    }),{retry:false});
    const report=query.data;
    const error=query.error || query.backgroundError;
    const rows=report?.rows || [];
    const columns=[
        {key:'detected_at',label:'Recorded · IST',render:event=><span title={event.detected_at}>{fmtTime(event.detected_at)}</span>},
        {key:'event_kind',label:'Event',render:event=><div className="sales-audit__identity"><strong>{eventLabel(event)}</strong><small>{event.event_id}</small></div>},
        {key:'details',label:'Captured Evidence',render:event=><EventContent event={event} />},
    ];
    return <div className="sales-audit__history">
        <div className="sales-audit__history-head"><strong>Change And Review History</strong><AppButton variant="secondary" onClick={()=>query.refetch()} loading={query.isFetching}>Refresh history</AppButton></div>
        <p className="sales-audit__muted">Newest recorded event first · IST. RSO text changes are observations; an assignment or its reason is not inferred.</p>
        {item.identity_state === 'source_verified'
            ? <dl className="sales-audit__evidence"><div><dt>Source row</dt><dd>{item.source_row_id}</dd></div><div><dt>Showroom / FY / invoice</dt><dd>{item.unique_bill_id || 'Canonical showroom identity unavailable'}</dd></div></dl>
            : <p className="sales-audit__notice">This historical item has incomplete source identity. It remains separate from verified source rows and cannot mark them reviewed.</p>}
        <AppDataTable caption={`History for ${auditItemLabel(item)}`} columns={columns} rows={rows} density="compact" minRows={3}
            getRowId={event=>event.event_id} loading={!report&&query.loading} refreshing={query.isFetching&&Boolean(report)}
            error={error?'History could not be refreshed. Try again.':null} onRetry={()=>query.refetch()}
            emptyTitle="No History In This View" emptyMessage="Refresh the audit item to check the latest recorded evidence."
            mobileCard={event=><MobileDataCard title={eventLabel(event)} meta={fmtTime(event.detected_at)} fields={[
                {label:'Evidence',value:<EventContent event={event}/>},{label:'Event ID',value:event.event_id},
            ]}/>}
            pagination={{page:report?.page||page,pageCount:report?.pages,totalRecords:report?.total,onChange:onPage,loading:query.isFetching,ariaLabel:'Audit history pagination'}} />
    </div>;
}

function AuditWorkspace({ actor }) {
    const [params,setParams]=useSearchParams();
    const filters=auditFilters(params,businessToday());
    const scope=JSON.stringify(filters);
    const dateError=reportingFilterError(filters);
    const page=Math.max(1,Number.parseInt(params.get('page'),10)||1);
    const [expanded,setExpanded]=useState(new Set());
    const [historyPages,setHistoryPages]=useState({});
    const draft=useOwnedDraft(auditDraftKey(actor),emptyAuditDraft,sanitizeAuditDraft);
    const form=draft.state.form;
    const setForm=draft.setter('form');
    const [discard,setDiscard]=useState(false);
    const [busyExport,setBusyExport]=useState(false);
    const [exportError,setExportError]=useState('');
    const live=useRef(true), exportVersion=useRef(0), ownerScope=useRef(scope), refreshButton=useRef(null);
    ownerScope.current=scope;
    useEffect(()=>{live.current=true;return()=>{live.current=false;exportVersion.current++;};},[]);
    useEffect(()=>{setExpanded(new Set());setHistoryPages({});exportVersion.current++;setBusyExport(false);setExportError('');},[scope,page]);
    const query=useApiQuery(['sales','rso-audit','summary',actor,filters,page],async()=>validateAuditReport(await salesApi.rsoAuditSummary({...filters,page,perPage:15})),{enabled:!dateError,retry:false});
    const data=query.data;
    const invalid=data?.selection?.valid===false;
    const blocked=Boolean(dateError||invalid||query.error||query.backgroundError);
    const setPage=next=>setParams(previous=>{const value=new URLSearchParams(previous);if(next>1)value.set('page',String(next));else value.delete('page');return value;});
    useEffect(()=>{if(data&&!query.isFetching&&!blocked&&page>data.pages)setPage(Math.max(1,data.pages));},[data,query.isFetching,page,blocked]); // eslint-disable-line react-hooks/exhaustive-deps
    const apply=next=>{if(reportingFilterError(next))return false;setParams(previous=>writeAuditFilters(previous,next));return true;};
    const reset=()=>apply({...reportingRange(),branchCodes:[],q:'',status:'all'});
    const closeForm=()=>{if(form?.busy)return;if(form?.note){setDiscard(true);return;}setForm(null);};
    const openForm=(item,action)=>setForm({item,action,note:'',busy:false,error:'',conflict:false});
    const invalidate=()=>draft.current()&&queryClient.invalidateQueries({queryKey:['sales','rso-audit']});
    const saveReview=async event=>{
        event?.preventDefault();
        const captured=draft.read().form;
        if(!captured||captured.conflict)return;
        const ticket=draft.begin('review');if(!ticket)return;
        draft.update({form:{...captured,error:''}},ticket);
        try {
            const method=captured.action==='revoke'?salesApi.rsoAuditUnmarkReviewed:salesApi.rsoAuditMarkReviewed;
            const response=await method(auditReviewBody(captured.item,captured.note));
            validateAuditReview(response,captured.item,captured.action);
            if(!draft.current(ticket))return;
            const visible=draft.visible();draft.reset(ticket);invalidate();
            if(visible&&draft.visible())toast.success(captured.action==='revoke'?'Review reopened. Earlier notes remain in history.':'Review recorded.');
        } catch(error) {
            draft.update({form:{...captured,...auditReviewSaveError(error)}},ticket);
        } finally {draft.finish(ticket);}
    };
    const refreshItem=async()=>{
        const captured=draft.read().form;if(!captured)return;
        const ticket=draft.begin('refresh');if(!ticket)return;
        try {
            const report=await salesApi.rsoAudit({from:captured.item.sale_date,to:captured.item.sale_date,group_id:captured.item.group_id,page:1,perPage:15});
            if(!report.item||report.item.group_id!==captured.item.group_id||report.item.identity_state!=='source_verified')throw new Error('The exact audit item could not be refreshed.');
            if(!draft.current(ticket))return;
            const canUndo=captured.action!=='revoke'||report.item.net_status==='reviewed';
            draft.update({form:{...captured,item:report.item,conflict:!canUndo,error:canUndo?'': 'This item no longer has a current review to undo.'}},ticket);
            invalidate();
        } catch{draft.update({form:{...captured,error:'Could not refresh this audit item. Try again.'}},ticket);}
        finally{draft.finish(ticket);}
    };
    const exportCsv=async()=>{
        if(busyExport||blocked||query.isFetching)return;
        const version=++exportVersion.current,capturedScope=scope;
        const current=()=>live.current&&draft.current()&&version===exportVersion.current&&ownerScope.current===capturedScope;
        setBusyExport(true);setExportError('');
        try {
            const report=await salesApi.rsoAuditExport(filters);
            const rows=auditExportRows(report,filters);
            if(!current())return;
            if(!rows.length){setExportError('No audit items match the applied filters.');return;}
            downloadCsv(`sales-rso-audit-${filters.from}-to-${filters.to}.csv`,toReportCsv(auditExportMeta(filters),rows,AUDIT_EXPORT_COLUMNS));
            toast.success(`${rows.length} audit items downloaded.`);
        } catch(error){if(current())setExportError(getApiErrorMessage(error,'Audit export could not be completed. Try again.'));}
        finally{if(current())setBusyExport(false);}
    };
    const head=blocked?null:data?.head;
    const columns=[
        {key:'invno',label:'Invoice / Tag',render:item=><Identity item={item}/>},
        {key:'branch_code',label:'Captured Showroom',render:item=><Showroom item={item}/>},
        {key:'first_old_rso',label:'First Observed RSO',render:item=>item.item_kind==='legacy_review'?'Not recorded':<RsoCell raw={item.first_old_rso}/>},
        {key:'last_new_rso',label:'Latest Observed RSO',render:item=>item.item_kind==='legacy_review'?'Not recorded':<RsoCell raw={item.last_new_rso}/>},
        {key:'flips',label:'Changes',align:'right',render:item=><span title={fullCount(item.flips)}>{count(item.flips)}</span>},
        {key:'net_status',label:'Review Status',render:item=><div className="sales-audit__identity"><Status item={item}/>{item.review_expired&&<small>Later change after review</small>}</div>},
    ];
    const actions=item=>item.identity_state==='source_verified'
        ? <AppButton variant="secondary" disabled={query.isFetching||blocked} onClick={()=>openForm(item,item.net_status==='reviewed'?'revoke':'review')}>
            {item.net_status==='reviewed'?'Undo review':'Review item'}</AppButton> : <span className="sales-audit__muted">Identity unresolved</span>;
    const tableError=dateError?.message||(invalid?'This showroom selection is unavailable. Reset the filters or choose active showrooms.':null)
        ||(query.error||query.backgroundError?'Audit items could not be refreshed. Try again.':null);
    return <PageContainer className="sales-audit">
        <SalesReportingFilters value={filters} onApply={apply} onReset={reset} showrooms={data?.showrooms||[]}
            loading={!data&&query.loading&&!dateError} error={query.error||query.backgroundError} onRetry={()=>query.refetch()}
            mobileTitle="Audit filters" emptyShowroomsLabel="All historical showrooms"
            showroomHint="Choices are active showrooms. No selection includes inactive and unmapped history."
            additionalActiveCount={Number(Boolean(filters.q))+Number(filters.status!=='all')}
            renderFields={({draft,setDraft,apply:applyDraft,commitPatch})=><>
                <AppDropdown label="Review status" value={draft.status||'all'} options={AUDIT_STATUSES} searchable={false} allowClear={false}
                    onChange={status=>setDraft(current=>({...current,status}))}/>
                <AppSearchBar label="Search audit" value={draft.q||''} onChange={q=>{
                    if(!q&&(filters.q||page>1))commitPatch({q:''});
                    else setDraft(current=>({...current,q}));
                }} onSubmit={applyDraft}
                    placeholder="Invoice, tag or RSO" maxLength={200}/>
            </>}
            actions={<><AppButton ref={refreshButton} variant="secondary" icon={<IconRefresh size={16}/>} loading={query.isFetching} disabled={Boolean(dateError)} onClick={()=>query.refetch()}>Reload</AppButton>
                <AppButton variant="secondary" icon={<IconDownload size={16}/>} loading={busyExport} disabled={blocked||query.isFetching||!data} onClick={exportCsv}>Export CSV</AppButton></>}/>
        <p className="sales-audit__applied">Status: {auditStatusLabel(filters.status)}{filters.q&&` · Search: ${filters.q}`} · Dates refer to source sale dates. Counts include all review statuses.</p>
        {exportError&&<p role="alert" className="sales-audit__error">{exportError}</p>}
        <ResponsiveGrid mobile={2} tablet={4} desktop={4}>
            <KpiCard label="Audit Items" value={count(head?.total_groups)} sub="Exact source groups and separate history" title={fullCount(head?.total_groups)}/>
            <KpiCard label="Identified Bills" value={count(head?.identified_bills)} sub="Latest captured showroom / FY / invoice" title={fullCount(head?.identified_bills)}/>
            <KpiCard label="Unreviewed Changes" value={count(head?.active_count)} sub="Latest field differs from first observation" title={fullCount(head?.active_count)}/>
            <KpiCard label="Unresolved History" value={count(head?.unresolved_count)} sub="Source identity was not captured" title={fullCount(head?.unresolved_count)}/>
        </ResponsiveGrid>
        <Section id="sales-audit-items" title="Audit Items" sub="Source field observations and retained review history">
            <p className="sales-audit__notice">Reviews cover the displayed latest change. Later changes reopen the item. Historical notes remain separate when the exact source row is unknown.</p>
            <AppDataTable caption="Sales audit items" columns={columns} rows={data?.rows||[]} density="compact" minRows={5} getRowId={item=>item.group_id}
                loading={!data&&query.loading&&!dateError} refreshing={Boolean(data)&&query.isFetching} error={tableError}
                onRetry={invalid||dateError?reset:()=>query.refetch()} retryLabel={invalid||dateError?'Reset filters':'Try again'}
                emptyTitle="No Audit Items Match" emptyMessage="Try another sale-date range, clear the search, or include all historical showrooms."
                actions={actions} expanded={expanded} onExpandedChange={setExpanded} expandLabel={item=>`History for ${auditItemLabel(item)}`}
                renderExpandedRow={item=><AuditHistory item={item} actor={actor} page={historyPages[item.group_id]||1}
                    onPage={next=>setHistoryPages(current=>({...current,[item.group_id]:next}))}/>}
                mobileCard={item=><MobileDataCard title={<Identity item={item}/>} meta={<Status item={item}/>} fields={[
                    {label:'Showroom',value:<Showroom item={item}/>},{label:'First RSO',value:item.item_kind==='legacy_review'?'Not recorded':<RsoCell raw={item.first_old_rso}/>},
                    {label:'Latest RSO',value:item.item_kind==='legacy_review'?'Not recorded':<RsoCell raw={item.last_new_rso}/>},
                    {label:'Changes',value:count(item.flips)},
                ]}/>}
                pagination={{page,pageCount:data?.pages,totalRecords:data?.total,onChange:setPage,loading:query.isFetching||Boolean(tableError),ariaLabel:'Audit items pagination'}}/>
        </Section>
        <FormDrawer open={Boolean(form)} title={form?.action==='revoke'?'Undo Review':'Review Audit Item'}
            sub={form?auditItemLabel(form.item):undefined} width="var(--drawer-w-responsive)" onClose={closeForm} fallbackFocusRef={refreshButton}
            footer={<><AppButton variant="secondary" disabled={form?.busy} onClick={closeForm}>Cancel</AppButton>
                <AppButton form="sales-audit-review-form" type="submit" loading={form?.busy} disabled={form?.conflict}>{form?.action==='revoke'?'Undo review':'Save review'}</AppButton></>}>
            {form&&<form id="sales-audit-review-form" noValidate onSubmit={saveReview} className="sales-audit__review-form">
                <Showroom item={form.item}/><Status item={form.item}/>
                <p>First observed: <RsoCell raw={form.item.first_old_rso}/></p><p>Latest observed: <RsoCell raw={form.item.last_new_rso}/></p>
                <p className="sales-audit__muted">{form.action==='revoke'?'This adds a reopen event. Earlier reviews and notes remain in history.':`This review covers change ${form.item.latest_change_id}. A later source change will need another review.`}</p>
                <AppInput label="Review note (optional)" value={form.note} onChange={note=>setForm(current=>({...current,note}))} maxLength={1000} disabled={form.busy} helper="Describe what you verified."/>
                {form.error&&<p role="alert" className="sales-audit__error">{form.error}</p>}
                {form.conflict&&<AppButton variant="secondary" loading={form.busy} onClick={refreshItem}>Refresh item</AppButton>}
            </form>}
        </FormDrawer>
        <ConfirmDialog open={discard} title="Discard Review Note?" message="Your unsaved note will be cleared. Recorded audit history stays available."
            confirmLabel="Discard note" onCancel={()=>setDiscard(false)} onConfirm={()=>{setDiscard(false);setForm(null);}} fallbackFocusRef={refreshButton}/>
    </PageContainer>;
}

export const SalesAudit = () => {
    const {user}=useAuth();
    usePageHeaderSet({label:'Sales',title:'Audit Log',tag:'Inspect RSO field changes and preserve review history.'});
    if(!['admin','super_admin'].includes(user?.role))return <PageContainer><p role="alert">Sales Audit is available to administrators.</p></PageContainer>;
    const actor=JSON.stringify([user.account_type,user.sub??user.id,user.role]);
    return <AuditWorkspace key={actor} actor={actor}/>;
};
export default SalesAudit;
