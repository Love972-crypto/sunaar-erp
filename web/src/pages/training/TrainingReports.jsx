import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { downloadTrainingExport, trainingApi } from '../../api/training.js';
import { orgApi } from '../../api/org.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useOwnedDraft } from '../../hooks/useOwnedDraft.js';
import { PageHeader, Surface, Tools } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows, Stat } from '../../anvatrix/Data.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { fetchAllPages } from '../../utils/csv.js';
import { formatDateTime, isoToday } from './trainingPageUtils.js';
import { clearTrainingSearch } from './trainingLibraryModel.js';
import {
    REPORT_ROLES,
    REPORT_TYPES,
    copyTrainingReportFilters,
    decodeTrainingReportBranches,
    emptyTrainingReportExport,
    reportBranchText,
    reportCount,
    reportDuration,
    reportFullCount,
    reportKpiDuration,
    reportRole,
    reportSessionStatus,
    reportType,
    sanitizeTrainingReportExport,
    trainingReportActorKey,
    trainingReportDefaults,
    trainingReportFilterError,
    trainingReportFilters,
    trainingReportPage,
    trainingReportParams,
    trainingReportScope,
} from './trainingReportsModel.js';

const FILTER_LABELS = { q: 'User search', from: 'From', to: 'To', resourceId: 'Resource', type: 'Type', branchId: 'Showroom', role: 'Role' };
const knownText = (value) => value || 'Not recorded';
const countText = (value) => reportCount(value);
const durationText = (value) => reportDuration(value);
const dateText = (value) => (value ? formatDateTime(value) : 'Not recorded');
const resourceTitle = (row) => row.title || `Resource ${row.resourceId} · title not recorded`;
const userTitle = (row) => row.userName || `Account ${row.accountType}:${row.accountId} · name not recorded`;
const endedText = (row) => (row.endedAt ? dateText(row.endedAt) : row.status === 'open' ? 'Not ended' : 'Not recorded');
const lastPositionText = (row) => {
    if (row.resourceType === 'video') return durationText(row.lastPositionSeconds);
    if (row.resourceType) return 'Not applicable';
    return 'Not recorded';
};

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
    const fieldError = (field) => (draftError?.field === field ? draftError.message : undefined);
    const commit = (next, nextPage = 1, replace = false) => setParams(trainingReportParams(params, next, nextPage), { replace });
    useEffect(() => {
        setDraft(clearDraftRef.current?.key === filterKey ? clearDraftRef.current.draft : JSON.parse(filterKey));
        clearDraftRef.current = null;
        setAttempted(false);
        setResourcePage(1);
        setUserPage(1);
    }, [filterKey]);
    const update = (field) => (value) => setDraft((current) => ({ ...current, [field]: value }));
    const apply = () => {
        const next = trainingReportFilters(new URLSearchParams(draft), today);
        const invalid = trainingReportFilterError(next);
        setAttempted(true);
        if (invalid) {
            /* The Tools filters carry no per-field class; find the first visible control by its accessible name. */
            requestAnimationFrame(() => [...document.querySelectorAll(`.training-reports [aria-label="${FILTER_LABELS[invalid.field]}"]`)].find((node) => node.offsetParent !== null)?.focus());
            return false;
        }
        setDraft(next);
        setAttempted(false);
        commit(next);
        if (JSON.stringify(next) === filterKey && page === 1) query.refetch();
        return true;
    };
    const reset = () => {
        const next = trainingReportDefaults(today);
        setDraft(next);
        setAttempted(false);
        commit(next);
    };
    const changeSearch = (q) => {
        update('q')(q);
        if (!q && filters.q) {
            const cleared = clearTrainingSearch(filters, draft);
            clearDraftRef.current = { key: JSON.stringify(cleared.applied), draft: cleared.draft };
            commit(cleared.applied);
        }
    };
    const request = { ...filters, page, perPage: PAGINATION_PAGE_SIZE };
    const query = useApiQuery(
        ['training', 'report-snapshot', actorKey, request],
        ({ signal }) => trainingApi.reportSnapshot(request, signal),
        { enabled: !appliedError, retry: false, staleTime: 0 },
    );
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
        const complete = await fetchAllPages(async (args) => {
            const response = await trainingApi.listResources(args, signal);
            return { rows: response.data, pagination: response.pagination };
        }, { status: 'all' }, { perPage: PAGINATION_PAGE_SIZE });
        const options = complete.rows.map((row) => ({
            value: String(Number(row.id ?? row.resourceId ?? row.resource_id)),
            label: row.title || row.name || `Resource ${row.id ?? row.resourceId ?? row.resource_id}`,
        }));
        if (new Set(options.map((option) => option.value)).size !== options.length) {
            throw new Error('The resource list contains repeated identities. Retry the resource list.');
        }
        return options;
    }, { retry: false, staleTime: 0 });
    const branchLookup = useApiQuery(
        ['training', 'report-branch-lookup', actorKey],
        async () => decodeTrainingReportBranches(await orgApi.branchesLookup()),
        { retry: false, staleTime: 0 },
    );
    const withSaved = (options, value, label) => (
        value && !options.some((option) => option.value === value)
            ? [...options, { value, label, disabled: true }]
            : options
    );
    const resourceOptions = withSaved(
        [{ value: '', label: 'All resources' }, ...(resourceLookup.data || [])],
        draft.resourceId,
        `Resource ${draft.resourceId} · ${resourceLookup.data ? 'outside current catalogue' : 'catalogue unavailable'}`,
    );
    const branchOptions = withSaved(
        [{ value: '', label: 'All showrooms' }, ...(branchLookup.data || [])],
        draft.branchId,
        `Showroom ${draft.branchId} · ${branchLookup.data ? 'outside active roster' : 'roster unavailable'}`,
    );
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
            downloadTrainingExport(file);
            exportOwner.reset(ticket);
            if (exportOwner.visible()) toast.success('Complete engagement report downloaded');
        } catch {
            if (exportOwner.current(ticket)) {
                exportOwner.update({
                    failure: 'The report could not be downloaded. Retry when the connection is ready.',
                    failedScope: submitted,
                }, ticket);
            }
        } finally { exportOwner.finish(ticket); }
    };

    const kpis = [
        { key: 'uniqueViewers', label: 'Unique viewers', caption: 'Distinct recorded accounts' },
        { key: 'sessions', label: 'Sessions', caption: 'Started within the applied dates' },
        { key: 'resourcesViewed', label: 'Resources viewed', caption: 'Resources with recorded sessions' },
        { key: 'totalActiveSeconds', label: 'Active time', caption: 'Recorded engagement time' },
    ];

    const resourceItems = resources
        .slice((visibleResourcePage - 1) * PAGINATION_PAGE_SIZE, visibleResourcePage * PAGINATION_PAGE_SIZE)
        .map((row) => ({
            id: row.resourceId,
            title: resourceTitle(row),
            meta: reportType(row.resourceType),
            figure: durationText(row.totalActiveSeconds),
            facts: [
                { k: 'Type', v: reportType(row.resourceType) },
                { k: 'Viewers', v: countText(row.uniqueViewers) },
                { k: 'Sessions', v: countText(row.sessions) },
                { k: 'Active time', v: durationText(row.totalActiveSeconds) },
            ],
        }));

    const userItems = users
        .slice((visibleUserPage - 1) * PAGINATION_PAGE_SIZE, visibleUserPage * PAGINATION_PAGE_SIZE)
        .map((row) => ({
            id: `${row.accountType}:${row.accountId}`,
            title: userTitle(row),
            meta: `${knownText(row.employeeCode)} · ${reportRole(row.role)}`,
            figure: durationText(row.totalActiveSeconds),
            facts: [
                { k: 'Recorded role', v: reportRole(row.role) },
                { k: 'Resources', v: countText(row.resourcesViewed) },
                { k: 'Sessions', v: countText(row.sessions) },
                { k: 'Active time', v: durationText(row.totalActiveSeconds) },
            ],
        }));

    const sessionItems = (result?.sessions.data || []).map((row) => {
        const status = reportSessionStatus(row.status);
        const open = row.status === 'open';
        return {
            id: row.sessionId,
            title: row.resourceTitle || `Resource ${row.resourceId} · title not recorded`,
            meta: (
                <>
                    {`${userTitle(row)} · ${knownText(row.employeeCode)}`}
                    {' · '}
                    <span style={open ? { color: 'var(--warning)' } : undefined}>{status}</span>
                </>
            ),
            figure: durationText(row.activeSeconds),
            facts: [
                { k: 'Type', v: reportType(row.resourceType) },
                { k: 'Recorded role', v: reportRole(row.role) },
                { k: 'Recorded showrooms', v: reportBranchText(row) },
                { k: 'Started · IST', v: dateText(row.startedAt) },
                { k: 'Ended · IST', v: endedText(row) },
                { k: 'Elapsed', v: durationText(row.elapsedSeconds) },
                { k: 'Active time', v: durationText(row.activeSeconds) },
                { k: 'Last position', v: lastPositionText(row) },
                { k: 'Status', v: status },
                { k: 'End reason', v: knownText(row.endReason)?.replaceAll('_', ' ') },
            ],
        };
    });

    const listBlock = ({ loading: listLoading, emptyTitle, emptyBody, items, page: listPage, pages, records, onGo }) => {
        if (error) {
            return (
                <Banner
                    tone="danger"
                    title="Report unavailable"
                    body={String(error.message || error)}
                    action={appliedError ? undefined : <Button label="Try again" variant="ghost" onClick={() => query.refetch()} />}
                />
            );
        }
        if (listLoading) return <SkeletonRows count={5} />;
        if (!items.length) return <EmptyState title={emptyTitle} body={emptyBody} />;
        return (
            <>
                <RecordList items={items} empty={emptyTitle} />
                <Pager page={listPage} pages={pages} records={records} recordLabel="Records" onGo={onGo} />
            </>
        );
    };

    return (
        <Surface className="training-reports" themeControl={false}>
            <PageHeader
                title="Training Reports"
                subtitle="Review recorded engagement across resources and staff."
                primary={(
                    <Button
                        label={exportState.operation === 'export' ? 'Exporting…' : 'Export Excel'}
                        disabled={Boolean(appliedError || !result || exportState.operation === 'export')}
                        onClick={exportReport}
                    />
                )}
                secondary={<Button label="Resource library" variant="ghost" onClick={() => navigate('/training')} />}
            />

            <Tools
                ariaLabel="Training report filters"
                search={draft.q}
                searchLabel="User search"
                searchPlaceholder="Name or employee code"
                onSearch={changeSearch}
                filters={[
                    {
                        type: 'date',
                        key: 'from',
                        label: 'From',
                        value: draft.from,
                        onChange: update('from'),
                        error: fieldError('from'),
                    },
                    {
                        type: 'date',
                        key: 'to',
                        label: 'To',
                        value: draft.to,
                        onChange: update('to'),
                        error: fieldError('to'),
                    },
                    {
                        type: 'select',
                        key: 'resourceId',
                        label: 'Resource',
                        value: draft.resourceId,
                        onChange: update('resourceId'),
                        options: resourceOptions,
                        disabled: !resourceLookup.data,
                        error: fieldError('resourceId'),
                    },
                    {
                        type: 'select',
                        key: 'type',
                        label: 'Type',
                        value: draft.type,
                        onChange: update('type'),
                        options: REPORT_TYPES,
                        error: fieldError('type'),
                    },
                    {
                        type: 'select',
                        key: 'branchId',
                        label: 'Showroom',
                        value: draft.branchId,
                        onChange: update('branchId'),
                        options: branchOptions,
                        disabled: !branchLookup.data,
                        error: fieldError('branchId'),
                    },
                    {
                        type: 'select',
                        key: 'role',
                        label: 'Role',
                        value: draft.role,
                        onChange: update('role'),
                        options: roleOptions,
                        error: fieldError('role'),
                    },
                ]}
                actions={(
                    <>
                        <Button label="Apply filters" onClick={apply} />
                        <Button label="Reset" variant="ghost" onClick={reset} />
                        <Button label="Refresh" variant="ghost" disabled={Boolean(appliedError) || busy} onClick={() => query.refetch()} />
                    </>
                )}
            />
            {fieldError('q') ? <p className="ax-field-error" role="alert">{fieldError('q')}</p> : null}

            <div className="ax-stack">
                <p className="ax-muted"><strong>Applied report:</strong> {trainingReportScope(filters)}</p>
                {JSON.stringify(draft) !== filterKey ? (
                    <p className="ax-focus-help" role="status">Filters have changed. Apply them to update the report and export.</p>
                ) : null}
                <p className="ax-muted">
                    Dates include sessions started during the selected days in IST. Active time records engagement; elapsed time can include idle time. Open sessions are measured when the report loads and do not confirm current activity.
                </p>
            </div>

            {[[resourceLookup, 'resource', 'Resource'], [branchLookup, 'showroom', 'Active showroom']].map(([lookup, key, label]) => (
                lookup.refreshError ? (
                    <Banner
                        key={key}
                        tone="danger"
                        title={`${label} choices unavailable`}
                        body={lookup.data
                            ? 'Choices could not refresh. Previously loaded choices remain available.'
                            : 'Choices could not load. Saved report filters remain applied.'}
                        action={<Button label={`Retry ${key} list`} variant="ghost" onClick={() => lookup.refetch()} />}
                    />
                ) : !lookup.data ? (
                    <p className="ax-focus-help" role="status" key={key}>Loading {label.toLowerCase()} choices…</p>
                ) : null
            ))}
            {query.backgroundError ? (
                <Banner
                    tone="danger"
                    title="Report could not refresh"
                    body="The last successful snapshot for these applied filters remains visible."
                    action={<Button label="Retry report" variant="ghost" onClick={() => query.refetch()} />}
                />
            ) : null}
            {exportState.operation ? (
                <Banner
                    tone="info"
                    title="Preparing export"
                    body={`Preparing the complete Excel file for ${trainingReportScope(exportState.submitted)}. The request continues if you move to another page.`}
                />
            ) : null}
            {exportState.failure ? (
                <Banner
                    tone="danger"
                    title="Export failed"
                    body={`${exportState.failure} Failed request: ${trainingReportScope(exportState.failedScope)}. Export Excel uses the currently applied filters.`}
                    action={<Button label="Retry export" variant="ghost" disabled={!result || Boolean(appliedError)} onClick={exportReport} />}
                />
            ) : null}

            <div className="ax-field-grid" aria-busy={loading || undefined}>
                {kpis.map(({ key, label, caption }) => {
                    const raw = result?.summary.kpis[key];
                    const missing = loading
                        ? 'Loading…'
                        : !result || raw == null
                            ? (result ? 'Not reported' : 'Unavailable')
                            : undefined;
                    const value = key === 'totalActiveSeconds'
                        ? reportKpiDuration(raw)
                        : <span title={reportFullCount(raw)}>{reportCount(raw)}</span>;
                    return <Stat key={key} label={label} value={value} missing={missing} caption={caption} />;
                })}
            </div>

            <section className="ax-section" id="training-resource-summary">
                <h2 className="ax-section-title">By Resource</h2>
                <p className="ax-section-sub">
                    {result
                        ? `${reportFullCount(resources.length)} resources with recorded sessions`
                        : error ? 'Resource count unavailable' : 'Loading resources…'}
                </p>
                {listBlock({
                    loading,
                    emptyTitle: 'No resource activity found',
                    emptyBody: 'No resource sessions match the applied report filters.',
                    items: resourceItems,
                    page: visibleResourcePage,
                    pages: result ? resourcePages : 0,
                    records: result ? resources.length : 0,
                    onGo: setResourcePage,
                })}
            </section>

            <section className="ax-section" id="training-user-summary">
                <h2 className="ax-section-title">By User</h2>
                <p className="ax-section-sub">
                    {result
                        ? `${reportFullCount(users.length)} viewers · role from each user's latest matching session`
                        : error ? 'Viewer count unavailable' : 'Loading viewers…'}
                </p>
                {listBlock({
                    loading,
                    emptyTitle: 'No user activity found',
                    emptyBody: 'No staff sessions match the applied report filters.',
                    items: userItems,
                    page: visibleUserPage,
                    pages: result ? userPages : 0,
                    records: result ? users.length : 0,
                    onGo: setUserPage,
                })}
            </section>

            <section className="ax-section" id="training-session-details">
                <h2 className="ax-section-title">Session Details</h2>
                <p className="ax-section-sub">
                    {result
                        ? `${reportFullCount(result.sessions.pagination.total)} matching sessions · role and showrooms recorded at session start`
                        : error ? 'Session count unavailable' : 'Loading sessions…'}
                </p>
                {listBlock({
                    loading,
                    emptyTitle: 'No engagement sessions found',
                    emptyBody: 'Try a wider date range or clear a report filter.',
                    items: sessionItems,
                    page: result?.sessions.pagination.page || page,
                    pages: result?.sessions.pagination.pages || 0,
                    records: result?.sessions.pagination.total || 0,
                    onGo: (nextPage) => commit(filters, nextPage),
                })}
            </section>
        </Surface>
    );
}
