import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { downloadTrainingExport, trainingApi } from '../../api/training.js';
import { orgApi } from '../../api/org.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useOwnedDraft } from '../../hooks/useOwnedDraft.js';
import { AppButton } from '../../components/shared/AppButton.jsx';
import { AppDataTable } from '../../components/shared/AppDataTable.jsx';
import { AppDatePicker } from '../../components/shared/AppDatePicker.jsx';
import { AppDropdown } from '../../components/shared/AppDropdown.jsx';
import { AppFilterBar } from '../../components/shared/AppFilterBar.jsx';
import { AppSearchBar } from '../../components/shared/AppSearchBar.jsx';
import { KpiCard } from '../../components/shared/KpiCard.jsx';
import { MobileDataCard } from '../../components/shared/MobileDataCard.jsx';
import { PageContainer } from '../../components/shared/PageContainer.jsx';
import { ResponsiveGrid } from '../../components/shared/ResponsiveGrid.jsx';
import { SectionCard } from '../../components/shared/SectionCard.jsx';
import { IconArrowL, IconClock, IconDownload, IconFile, IconRefresh, IconReports, IconUsers } from '../../components/ui/Icons.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { fetchAllPages } from '../../utils/csv.js';
import { formatDateTime, isoToday } from './trainingPageUtils.js';
import { clearTrainingSearch } from './trainingLibraryModel.js';
import { REPORT_ROLES, REPORT_TYPES, copyTrainingReportFilters, decodeTrainingReportBranches, emptyTrainingReportExport, reportBranchText, reportCount, reportDuration, reportFullCount, reportKpiDuration, reportRole, reportSessionStatus, reportType, sanitizeTrainingReportExport, trainingReportActorKey, trainingReportDefaults, trainingReportFilterError, trainingReportFilters, trainingReportPage, trainingReportParams, trainingReportScope } from './trainingReportsModel.js';
import '../../styles/training-pages.css';

const knownText = value => value || 'Not recorded';
const countCell = value => <span title={reportFullCount(value)}>{reportCount(value)}</span>;
const durationCell = value => <span title={value == null ? 'Not reported' : `${reportFullCount(value)} seconds`}>{reportDuration(value)}</span>;
const dateText = value => value ? formatDateTime(value) : 'Not recorded';
const resourceTitle = row => row.title || `Resource ${row.resourceId} · title not recorded`;
const userTitle = row => row.userName || `Account ${row.accountType}:${row.accountId} · name not recorded`;
const endedText = row => row.endedAt ? dateText(row.endedAt) : row.status === 'open' ? 'Not ended' : 'Not recorded';
const resourceColumns = [
    { key: 'title', header: 'RESOURCE', render: row => <span className="training-report-resource-title" title={resourceTitle(row)}>{resourceTitle(row)}</span> },
    { key: 'resourceType', header: 'TYPE', render: row => reportType(row.resourceType) },
    { key: 'uniqueViewers', header: 'VIEWERS', align: 'right', render: row => countCell(row.uniqueViewers) },
    { key: 'sessions', header: 'SESSIONS', align: 'right', render: row => countCell(row.sessions) },
    { key: 'totalActiveSeconds', header: 'ACTIVE TIME', align: 'right', render: row => durationCell(row.totalActiveSeconds) },
];
const userColumns = [
    { key: 'userName', header: 'USER', render: row => <div className="training-table-title"><strong>{userTitle(row)}</strong><span>{knownText(row.employeeCode)}</span></div> },
    { key: 'role', header: 'RECORDED ROLE', render: row => reportRole(row.role) },
    { key: 'resourcesViewed', header: 'RESOURCES', align: 'right', render: row => countCell(row.resourcesViewed) },
    { key: 'sessions', header: 'SESSIONS', align: 'right', render: row => countCell(row.sessions) },
    { key: 'totalActiveSeconds', header: 'ACTIVE TIME', align: 'right', render: row => durationCell(row.totalActiveSeconds) },
];
const sessionColumns = [
    { key: 'userName', header: 'USER', render: row => <div className="training-table-title"><strong>{userTitle(row)}</strong><span>{knownText(row.employeeCode)} · {reportRole(row.role)}</span></div> },
    { key: 'resourceTitle', header: 'RESOURCE', render: row => <div className="training-table-title"><strong>{row.resourceTitle || `Resource ${row.resourceId} · title not recorded`}</strong><span>{reportType(row.resourceType)}</span></div> },
    { key: 'branchIds', header: 'RECORDED SHOWROOMS', render: reportBranchText },
    { key: 'startedAt', header: 'START · IST', render: row => dateText(row.startedAt) },
    { key: 'endedAt', header: 'END · IST', render: endedText },
    { key: 'elapsedSeconds', header: 'ELAPSED', align: 'right', render: row => durationCell(row.elapsedSeconds) },
    { key: 'activeSeconds', header: 'ACTIVE TIME', align: 'right', render: row => durationCell(row.activeSeconds) },
    { key: 'lastPositionSeconds', header: 'LAST POSITION', align: 'right', render: row => row.resourceType === 'video' ? durationCell(row.lastPositionSeconds) : row.resourceType ? 'Not applicable' : 'Not recorded' },
    { key: 'status', header: 'STATUS', render: row => reportSessionStatus(row.status) },
    { key: 'endReason', header: 'END REASON', render: row => knownText(row.endReason)?.replaceAll('_', ' ') },
];
const resourceMobileCard = row => <MobileDataCard title={resourceTitle(row)} meta={reportType(row.resourceType)} fields={[
    { label: 'Viewers', value: countCell(row.uniqueViewers) }, { label: 'Sessions', value: countCell(row.sessions) }, { label: 'Active time', value: durationCell(row.totalActiveSeconds) },
]} />;
const userMobileCard = row => <MobileDataCard title={userTitle(row)} meta={`${knownText(row.employeeCode)} · ${reportRole(row.role)}`} fields={[
    { label: 'Resources', value: countCell(row.resourcesViewed) }, { label: 'Sessions', value: countCell(row.sessions) }, { label: 'Active time', value: durationCell(row.totalActiveSeconds) },
]} />;
const sessionMobileCard = row => <MobileDataCard title={row.resourceTitle || `Resource ${row.resourceId} · title not recorded`} meta={`${userTitle(row)} · ${knownText(row.employeeCode)}`} fields={[
    { label: 'Type', value: reportType(row.resourceType) }, { label: 'Recorded role', value: reportRole(row.role) }, { label: 'Recorded showrooms', value: reportBranchText(row) },
    { label: 'Started · IST', value: dateText(row.startedAt) }, { label: 'Ended · IST', value: endedText(row) }, { label: 'Elapsed', value: durationCell(row.elapsedSeconds) },
    { label: 'Active time', value: durationCell(row.activeSeconds) }, { label: 'Last position', value: row.resourceType === 'video' ? durationCell(row.lastPositionSeconds) : row.resourceType ? 'Not applicable' : 'Not recorded' },
    { label: 'Status', value: reportSessionStatus(row.status) }, { label: 'End reason', value: knownText(row.endReason).replaceAll('_', ' ') },
]} />;

export default function TrainingReports() {
    const { user } = useAuth();
    const actorKey = trainingReportActorKey(user);
    return <ReportWorkspace key={actorKey} actorKey={actorKey} />;
}

function ReportWorkspace({ actorKey }) {
    const navigate = useNavigate();
    const [params, setParams] = useSearchParams();
    const [today] = useState(isoToday);
    const filters = useMemo(() => trainingReportFilters(params, today), [params, today]);
    const filterKey = JSON.stringify(filters);
    const [draft, setDraft] = useState(filters);
    const [attempted, setAttempted] = useState(false);
    const clearDraftRef = useRef(null);
    const page = trainingReportPage(params.get('page'));
    const [resourcePage, setResourcePage] = useState(1);
    const [userPage, setUserPage] = useState(1);
    const appliedError = trainingReportFilterError(filters);
    const draftError = attempted ? trainingReportFilterError(draft) : null;
    const fieldError = field => draftError?.field === field ? draftError.message : undefined;
    const commit = (next, nextPage = 1, replace = false) => setParams(trainingReportParams(params, next, nextPage), { replace });
    useEffect(() => {
        setDraft(clearDraftRef.current?.key === filterKey ? clearDraftRef.current.draft : JSON.parse(filterKey));
        clearDraftRef.current = null; setAttempted(false); setResourcePage(1); setUserPage(1);
    }, [filterKey]);
    const update = field => value => setDraft(current => ({ ...current, [field]: value }));
    const apply = () => {
        const next = trainingReportFilters(new URLSearchParams(draft), today);
        const invalid = trainingReportFilterError(next); setAttempted(true);
        if (invalid) {
            requestAnimationFrame(() => [...document.querySelectorAll(`.training-report-field-${invalid.field} input, .training-report-field-${invalid.field} [role="combobox"]`)].find(node => node.offsetParent !== null)?.focus());
            return false;
        }
        setDraft(next); setAttempted(false); commit(next);
        if (JSON.stringify(next) === filterKey && page === 1) query.refetch();
        return true;
    };
    const reset = () => { const next = trainingReportDefaults(today); setDraft(next); setAttempted(false); commit(next); };
    const changeSearch = q => {
        update('q')(q);
        if (!q && filters.q) {
            const cleared = clearTrainingSearch(filters, draft);
            clearDraftRef.current = { key: JSON.stringify(cleared.applied), draft: cleared.draft };
            commit(cleared.applied);
        }
    };
    const request = { ...filters, page, perPage: PAGINATION_PAGE_SIZE };
    const query = useApiQuery(['training', 'report-snapshot', actorKey, request], ({ signal }) => trainingApi.reportSnapshot(request, signal),
        { enabled: !appliedError, retry: false, staleTime: 0 });
    const result = query.data;
    const error = appliedError ? `${appliedError.message} Apply corrected filters to load the report.` : query.error;
    const loading = !error && !result;
    const busy = !appliedError && query.isFetching;
    const resources = result?.summary.byResource || [];
    const users = result?.summary.byUser || [];
    const resourcePages = Math.max(1, Math.ceil(resources.length / PAGINATION_PAGE_SIZE));
    const userPages = Math.max(1, Math.ceil(users.length / PAGINATION_PAGE_SIZE));
    const visibleResourcePage = Math.min(resourcePage, resourcePages);
    const visibleUserPage = Math.min(userPage, userPages);
    useEffect(() => {
        if (result && !busy && !error && result.sessions.pagination.page !== page) commit(filters, result.sessions.pagination.page, true);
    }, [result, busy, error, page]);

    const resourceLookup = useApiQuery(['training', 'report-resource-lookup', actorKey], async ({ signal }) => {
        const complete = await fetchAllPages(async args => {
            const response = await trainingApi.listResources(args, signal);
            return { rows: response.data, pagination: response.pagination };
        }, { status: 'all' }, { perPage: PAGINATION_PAGE_SIZE });
        const options = complete.rows.map(row => ({ value: String(Number(row.id ?? row.resourceId ?? row.resource_id)), label: row.title || row.name || `Resource ${row.id ?? row.resourceId ?? row.resource_id}` }));
        if (new Set(options.map(option => option.value)).size !== options.length) throw new Error('The resource list contains repeated identities. Retry the resource list.');
        return options;
    }, { retry: false, staleTime: 0 });
    const branchLookup = useApiQuery(['training', 'report-branch-lookup', actorKey], async () => decodeTrainingReportBranches(await orgApi.branchesLookup()), { retry: false, staleTime: 0 });
    const withSaved = (options, value, label) => value && !options.some(option => option.value === value) ? [...options, { value, label, disabled: true }] : options;
    const resourceOptions = withSaved([{ value: '', label: 'All resources' }, ...(resourceLookup.data || [])], draft.resourceId,
        `Resource ${draft.resourceId} · ${resourceLookup.data ? 'outside current catalogue' : 'catalogue unavailable'}`);
    const branchOptions = withSaved([{ value: '', label: 'All showrooms' }, ...(branchLookup.data || [])], draft.branchId,
        `Showroom ${draft.branchId} · ${branchLookup.data ? 'outside active roster' : 'roster unavailable'}`);
    const roleOptions = withSaved(REPORT_ROLES, draft.role, `${reportRole(draft.role)} · saved role`);
    const exportOwner = useOwnedDraft(['training', 'report-export', actorKey], emptyTrainingReportExport, sanitizeTrainingReportExport, ['training', 'report-export']);
    const exportState = exportOwner.state;
    const exportReport = async () => {
        if (appliedError || !result) return;
        const submitted = copyTrainingReportFilters(filters);
        const ticket = exportOwner.begin('export', submitted);
        if (!ticket) return;
        exportOwner.update({ failure: '', failedScope: null }, ticket);
        try {
            const file = await trainingApi.exportReport(submitted);
            if (!exportOwner.current(ticket)) return;
            downloadTrainingExport(file); exportOwner.reset(ticket);
            if (exportOwner.visible()) toast.success('Complete engagement report downloaded');
        } catch {
            if (exportOwner.current(ticket)) exportOwner.update({ failure: 'The report could not be downloaded. Retry when the connection is ready.', failedScope: submitted }, ticket);
        } finally { exportOwner.finish(ticket); }
    };
    const filterCount = Object.entries(filters).filter(([key, value]) => value && (key === 'from' ? value !== `${today.slice(0, 7)}-01` : key === 'to' ? value !== today : true)).length;
    const summaryPager = (currentPage, total, pages, onChange, label) => ({ page: currentPage, totalRecords: result ? total : 0, pageCount: result ? pages : 0, onChange, loading: busy, ariaLabel: label });
    const tableState = { loading, refreshing: busy && Boolean(result), error, onRetry: appliedError ? undefined : () => query.refetch(), minRows: 5 };
    const kpis = [
        { key: 'uniqueViewers', label: 'Unique viewers', sub: 'Distinct recorded accounts', icon: IconUsers, accent: 'blue' },
        { key: 'sessions', label: 'Sessions', sub: 'Started within the applied dates', icon: IconReports, accent: 'violet' },
        { key: 'resourcesViewed', label: 'Resources viewed', sub: 'Resources with recorded sessions', icon: IconFile, accent: 'emerald' },
        { key: 'totalActiveSeconds', label: 'Active time', sub: 'Recorded engagement time', icon: IconClock, accent: 'amber' },
    ];
    return <PageContainer as="section" className="training-page training-reports-page" title="Training Reports"
        subtitle="Review recorded engagement across resources and staff."
        actions={<><AppButton variant="secondary" icon={<IconArrowL size={15} />} onClick={() => navigate('/training')}>Resource library</AppButton>
            <AppButton icon={<IconDownload size={15} />} loading={exportState.operation === 'export'} disabled={Boolean(appliedError || !result)} onClick={exportReport}>Export Excel</AppButton></>}>
        <AppFilterBar className="training-report-filter" mobileTitle="Report filters" activeCount={filterCount} onApply={apply} onReset={reset}
            keyboardShortcut="/" shortcutFocusSelector=".training-report-search input"
            actions={<><AppButton className="training-report-apply" onClick={apply}>Apply filters</AppButton><AppButton variant="secondary" icon={<IconRefresh size={15} />} loading={busy} disabled={Boolean(appliedError)} onClick={() => query.refetch()}>Refresh</AppButton></>}>
            <AppSearchBar label="User search" className="training-report-search training-report-field-q" value={draft.q} onChange={changeSearch} onSubmit={apply} maxLength={160} placeholder="Name or employee code" error={fieldError('q')} />
            <AppDatePicker className="training-report-field-from" label="From" value={draft.from} onChange={update('from')} max={draft.to || undefined} error={fieldError('from')} />
            <AppDatePicker className="training-report-field-to" label="To" value={draft.to} onChange={update('to')} min={draft.from || undefined} error={fieldError('to')} />
            <AppDropdown className="training-report-field-resourceId" label="Resource" value={draft.resourceId} onChange={update('resourceId')} options={resourceOptions} disabled={!resourceLookup.data} error={fieldError('resourceId')} />
            <AppDropdown className="training-report-field-type" label="Type" value={draft.type} onChange={update('type')} options={REPORT_TYPES} searchable={false} error={fieldError('type')} />
            <AppDropdown className="training-report-field-branchId" label="Showroom" value={draft.branchId} onChange={update('branchId')} options={branchOptions} disabled={!branchLookup.data} error={fieldError('branchId')} />
            <AppDropdown className="training-report-field-role" label="Role" value={draft.role} onChange={update('role')} options={roleOptions} error={fieldError('role')} />
        </AppFilterBar>
        <div className="training-report-context">
            <p><strong>Applied report:</strong> {trainingReportScope(filters)}</p>
            {JSON.stringify(draft) !== filterKey && <p role="status">Filters have changed. Apply them to update the report and export.</p>}
            <p>Dates include sessions started during the selected days in IST. Active time records engagement; elapsed time can include idle time. Open sessions are measured when the report loads and do not confirm current activity.</p>
        </div>
        {[[resourceLookup, 'resource', 'Resource'], [branchLookup, 'showroom', 'Active showroom']].map(([lookup, key, label]) => lookup.refreshError
            ? <div className="training-report-notice" role="alert" key={key}><p>{label} choices could not {lookup.data ? 'refresh. Previously loaded choices remain available.' : 'load. Saved report filters remain applied.'}</p><AppButton variant="secondary" onClick={() => lookup.refetch()}>Retry {key} list</AppButton></div>
            : !lookup.data ? <p className="training-report-lookup-status" role="status" key={key}>Loading {label.toLowerCase()} choices…</p> : null)}
        {query.backgroundError && <div className="training-report-notice" role="alert"><p>The report could not refresh. The last successful snapshot for these applied filters remains visible.</p><AppButton variant="secondary" onClick={() => query.refetch()}>Retry report</AppButton></div>}
        {exportState.operation && <p className="training-report-notice" role="status">Preparing the complete Excel file for {trainingReportScope(exportState.submitted)}. The request continues if you move to another page.</p>}
        {exportState.failure && <div className="training-report-notice" role="alert"><p>{exportState.failure} Failed request: {trainingReportScope(exportState.failedScope)}. Export Excel uses the currently applied filters.</p><AppButton variant="secondary" disabled={!result || Boolean(appliedError)} onClick={exportReport}>Retry export</AppButton></div>}
        <ResponsiveGrid mobile={2} tablet={4} desktop={4} className="training-report-kpis" aria-busy={loading || undefined}>
            {kpis.map(({ key, label, sub, icon: Icon, accent }) => <KpiCard key={key} label={label} sub={sub} icon={<Icon size={17} />} accent={accent}
                value={loading ? <span className="training-skeleton-line" aria-label="Loading metric" /> : !result || result.summary.kpis[key] == null ? <span className="training-report-kpi-text">{result ? 'Not reported' : 'Unavailable'}</span> : key === 'totalActiveSeconds' ? reportKpiDuration(result.summary.kpis[key]) : reportCount(result.summary.kpis[key])}
                title={result ? `${reportFullCount(result.summary.kpis[key])}${key === 'totalActiveSeconds' && result.summary.kpis[key] != null ? ' seconds' : ''}` : undefined} />)}
        </ResponsiveGrid>
        <div className="training-report-summaries">
            <SectionCard id="training-resource-summary" title="By Resource" sub={result ? `${reportFullCount(resources.length)} resources with recorded sessions` : error ? 'Resource count unavailable' : 'Loading resources…'}>
                <AppDataTable className="training-report-table training-report-summary-table" caption="Engagement summary by resource" columns={resourceColumns}
                    rows={resources.slice((visibleResourcePage - 1) * PAGINATION_PAGE_SIZE, visibleResourcePage * PAGINATION_PAGE_SIZE)} {...tableState}
                    emptyTitle="No resource activity found" emptyMessage="No resource sessions match the applied report filters." mobileCard={resourceMobileCard}
                    pagination={summaryPager(visibleResourcePage, resources.length, resourcePages, setResourcePage, 'Resource engagement pagination')} />
            </SectionCard>
            <SectionCard id="training-user-summary" title="By User" sub={result ? `${reportFullCount(users.length)} viewers · role from each user's latest matching session` : error ? 'Viewer count unavailable' : 'Loading viewers…'}>
                <AppDataTable className="training-report-table training-report-summary-table" caption="Engagement summary by staff member" columns={userColumns}
                    rows={users.slice((visibleUserPage - 1) * PAGINATION_PAGE_SIZE, visibleUserPage * PAGINATION_PAGE_SIZE)} {...tableState}
                    emptyTitle="No user activity found" emptyMessage="No staff sessions match the applied report filters." mobileCard={userMobileCard}
                    pagination={summaryPager(visibleUserPage, users.length, userPages, setUserPage, 'User engagement pagination')} />
            </SectionCard>
        </div>
        <SectionCard id="training-session-details" title="Session Details" sub={result ? `${reportFullCount(result.sessions.pagination.total)} matching sessions · role and showrooms recorded at session start` : error ? 'Session count unavailable' : 'Loading sessions…'}>
            <AppDataTable className="training-report-table training-report-session-table" caption="Training engagement session details" columns={sessionColumns} rows={result?.sessions.data || []}
                {...tableState} emptyTitle="No engagement sessions found" emptyMessage="Try a wider date range or clear a report filter." mobileCard={sessionMobileCard}
                pagination={{ page: result?.sessions.pagination.page || page, pageCount: result?.sessions.pagination.pages || 0, totalRecords: result?.sessions.pagination.total || 0,
                    loading: busy, onChange: nextPage => commit(filters, nextPage), ariaLabel: 'Training session pagination' }} />
        </SectionCard>
    </PageContainer>;
}
