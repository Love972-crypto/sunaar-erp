import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { downloadTrainingExport, trainingApi } from '../../api/training.js';
import { orgApi } from '../../api/org.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { AppButton } from '../../components/shared/AppButton.jsx';
import { AppDataTable } from '../../components/shared/AppDataTable.jsx';
import { AppDatePicker } from '../../components/shared/AppDatePicker.jsx';
import { AppDropdown } from '../../components/shared/AppDropdown.jsx';
import { AppFilterBar } from '../../components/shared/AppFilterBar.jsx';
import { AppInput } from '../../components/shared/AppInput.jsx';
import { EntityToolbar } from '../../components/shared/EntityList.jsx';
import { KpiCard } from '../../components/shared/KpiCard.jsx';
import { PageContainer } from '../../components/shared/PageContainer.jsx';
import { ResponsiveGrid } from '../../components/shared/ResponsiveGrid.jsx';
import { SectionCard } from '../../components/shared/SectionCard.jsx';
import { AsyncContentRegion } from '../../components/ui/AsyncContentRegion.jsx';
import { IconArrowL, IconClock, IconDownload, IconFile, IconReports, IconSearch, IconUsers } from '../../components/ui/Icons.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { fetchAllPages } from '../../utils/csv.js';
import {
    branchText,
    formatCount,
    formatDateTime,
    formatDuration,
    friendlyError,
    normalizeResource,
    normalizeSession,
    thisMonthRange,
    typeLabel,
} from './trainingPageUtils.js';
import '../../styles/training-pages.css';

const TYPE_OPTIONS = [
    { value: '', label: 'All types' },
    { value: 'video', label: 'Video' },
    { value: 'pdf', label: 'PDF' },
    { value: 'document', label: 'Document' },
];

const ROLE_OPTIONS = [
    { value: '', label: 'All roles' },
    { value: 'super_admin', label: 'Super Admin' },
    { value: 'admin', label: 'Admin' },
    { value: 'branch_manager', label: 'Branch Manager' },
    { value: 'manager', label: 'Manager' },
    { value: 'floor_manager', label: 'Floor Manager' },
    { value: 'inventory', label: 'Inventory' },
    { value: 'user', label: 'User' },
];

const defaultFilters = () => ({
    ...thisMonthRange(),
    resourceId: '',
    type: '',
    branchId: '',
    role: '',
});

const humanize = (value, fallback = '-') => {
    const text = String(value || '').trim();
    if (!text) return fallback;
    return text
        .replaceAll('_', ' ')
        .replace(/\b\w/g, (character) => character.toUpperCase());
};

const readValue = (source, keys, fallback = 0) => {
    for (const key of keys) {
        if (source?.[key] !== undefined && source?.[key] !== null) return source[key];
    }
    return fallback;
};

/* Metric reader: returns null when the API omitted every candidate key, so an
   absent figure renders "No data" instead of a fabricated 0. Identity fields
   (id/title/role) keep using readValue with a real string fallback. */
const readMetric = (source, keys) => {
    for (const key of keys) {
        const value = source?.[key];
        if (value !== undefined && value !== null && value !== ''
            && Number.isFinite(Number(value))) return Number(value);
    }
    return null;
};

const positivePage = (value) => {
    const number = Number(value);
    return Number.isFinite(number) && number >= 1 ? Math.trunc(number) : 1;
};

const normalizeSummary = (value = {}) => {
    const kpis = value.kpis || value.metrics || value;
    return {
        kpis: {
            uniqueViewers: readMetric(kpis, ['uniqueViewers', 'unique_viewers']),
            sessions: readMetric(kpis, ['sessions', 'sessionCount', 'session_count']),
            resourcesViewed: readMetric(kpis, ['resourcesViewed', 'resources_viewed']),
            totalActiveSeconds: readMetric(kpis, ['totalActiveSeconds', 'total_active_seconds', 'activeSeconds']),
        },
        byResource: (value.byResource || value.by_resource || []).map((row, index) => ({
            ...row,
            id: readValue(row, ['id', 'resourceId', 'resource_id'], `resource-${index}`),
            title: readValue(row, ['title', 'resourceTitle', 'resource_title'], 'Untitled resource'),
            type: readValue(row, ['type', 'resourceType', 'resource_type'], 'document'),
            viewers: readMetric(row, ['viewers', 'uniqueViewers', 'unique_viewers']),
            sessions: readMetric(row, ['sessions', 'sessionCount', 'session_count']),
            activeSeconds: readMetric(row, ['activeSeconds', 'active_seconds', 'totalActiveSeconds']),
        })),
        byUser: (value.byUser || value.by_user || []).map((row, index) => ({
            ...row,
            id: `${readValue(row, ['accountType', 'account_type'], 'unknown')}:${readValue(row, ['accountId', 'account_id'], index)}`,
            name: readValue(row, ['name', 'userName', 'user_name'], 'Unknown user'),
            employeeCode: readValue(row, ['employeeCode', 'employee_code'], '-'),
            role: readValue(row, ['role'], '-'),
            resources: readMetric(row, ['resources', 'resourcesViewed', 'resources_viewed']),
            sessions: readMetric(row, ['sessions', 'sessionCount', 'session_count']),
            activeSeconds: readMetric(row, ['activeSeconds', 'active_seconds', 'totalActiveSeconds']),
        })),
    };
};

const KpiSkeleton = () => (
    <div className="training-kpi-skeleton-grid" aria-hidden="true">
        {Array.from({ length: 4 }, (_, index) => (
            <div className="training-kpi-skeleton" key={index}>
                <span className="training-skeleton-line training-skeleton-line--short" />
                <span className="training-skeleton-line training-skeleton-line--metric" />
            </div>
        ))}
    </div>
);

export default function TrainingReports() {
    usePageHeaderSet({
        label: 'Training & Resources',
        title: 'Engagement Reports',
        tag: 'See who viewed each resource, when they viewed it, and for how long.',
    });

    const navigate = useNavigate();
    const searchRef = useRef(null);
    const [pendingFilters, setPendingFilters] = useState(defaultFilters);
    const [appliedFilters, setAppliedFilters] = useState(defaultFilters);
    const [search, setSearch] = useState('');
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const [resources, setResources] = useState([]);
    const [branches, setBranches] = useState([]);
    const [summary, setSummary] = useState(() => normalizeSummary());
    const [summaryLoading, setSummaryLoading] = useState(true);
    const [summaryError, setSummaryError] = useState('');
    const [sessions, setSessions] = useState({ data: [], pagination: { page: 1, perPage: PAGINATION_PAGE_SIZE, total: 0, pages: 1 } });
    const [sessionsLoading, setSessionsLoading] = useState(true);
    const [sessionsError, setSessionsError] = useState('');
    const [resourcePage, setResourcePage] = useState(1);
    const [userPage, setUserPage] = useState(1);
    const [sessionPage, setSessionPage] = useState(1);
    const [reloadKey, setReloadKey] = useState(0);
    const [exporting, setExporting] = useState(false);

    const resetPages = useCallback(() => {
        setResourcePage(1);
        setUserPage(1);
        setSessionPage(1);
    }, []);

    useEffect(() => {
        const timer = window.setTimeout(() => {
            setDebouncedSearch(search.trim());
            resetPages();
        }, 250);
        return () => window.clearTimeout(timer);
    }, [resetPages, search]);

    useEffect(() => {
        const focusSearch = (event) => {
            const target = event.target;
            const isEditing = target instanceof HTMLElement && (
                ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
                || target.isContentEditable
            );
            if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || isEditing) return;
            event.preventDefault();
            searchRef.current?.focus({ preventScroll: true });
        };
        window.addEventListener('keydown', focusSearch);
        return () => window.removeEventListener('keydown', focusSearch);
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        fetchAllPages(
            async ({ page, perPage }) => {
                const response = await trainingApi.listResources(
                    { status: 'all', page, perPage },
                    controller.signal,
                );
                return { rows: response.data, pagination: response.pagination };
            },
            {},
            { perPage: PAGINATION_PAGE_SIZE },
        )
            .then(({ rows }) => setResources(rows.map(normalizeResource)))
            .catch(() => setResources([]));
        orgApi.branchesLookup().then(setBranches).catch(() => setBranches([]));
        return () => controller.abort();
    }, []);

    const reportFilters = useMemo(() => ({
        ...appliedFilters,
        user: debouncedSearch,
    }), [appliedFilters, debouncedSearch]);

    const requestParams = useMemo(() => ({
        ...reportFilters,
        page: sessionPage,
        perPage: PAGINATION_PAGE_SIZE,
    }), [reportFilters, sessionPage]);

    const loadReport = useCallback(() => {
        const controller = new AbortController();
        setSummaryLoading(true);
        setSessionsLoading(true);
        setSummaryError('');
        setSessionsError('');

        trainingApi.reportSummary(reportFilters, controller.signal)
            .then((response) => setSummary(normalizeSummary(response.data)))
            .catch((requestError) => {
                if (requestError?.name !== 'CanceledError' && requestError?.code !== 'ERR_CANCELED') {
                    setSummaryError(friendlyError(requestError, 'Could not load report totals. Try again.'));
                }
            })
            .finally(() => {
                if (!controller.signal.aborted) setSummaryLoading(false);
            });

        trainingApi.reportSessions(requestParams, controller.signal)
            .then((response) => setSessions({ ...response, data: response.data.map(normalizeSession) }))
            .catch((requestError) => {
                if (requestError?.name !== 'CanceledError' && requestError?.code !== 'ERR_CANCELED') {
                    setSessionsError(friendlyError(requestError, 'Could not load engagement sessions. Try again.'));
                }
            })
            .finally(() => {
                if (!controller.signal.aborted) setSessionsLoading(false);
            });

        return () => controller.abort();
    }, [reportFilters, requestParams, reloadKey]);

    useEffect(loadReport, [loadReport]);

    const resourceTotal = summary.byResource.length;
    const resourcePageCount = resourceTotal > 0
        ? Math.ceil(resourceTotal / PAGINATION_PAGE_SIZE)
        : 0;
    const visibleResourceRows = useMemo(() => {
        const validPage = Math.min(positivePage(resourcePage), resourcePageCount || 1);
        const start = (validPage - 1) * PAGINATION_PAGE_SIZE;
        return summary.byResource.slice(start, start + PAGINATION_PAGE_SIZE);
    }, [resourcePage, resourcePageCount, summary.byResource]);

    const userTotal = summary.byUser.length;
    const userPageCount = userTotal > 0
        ? Math.ceil(userTotal / PAGINATION_PAGE_SIZE)
        : 0;
    const visibleUserRows = useMemo(() => {
        const validPage = Math.min(positivePage(userPage), userPageCount || 1);
        const start = (validPage - 1) * PAGINATION_PAGE_SIZE;
        return summary.byUser.slice(start, start + PAGINATION_PAGE_SIZE);
    }, [summary.byUser, userPage, userPageCount]);

    useEffect(() => {
        if (summaryLoading || summaryError) return;
        const validResourcePage = Math.min(positivePage(resourcePage), resourcePageCount || 1);
        const validUserPage = Math.min(positivePage(userPage), userPageCount || 1);
        if (resourcePage !== validResourcePage) setResourcePage(validResourcePage);
        if (userPage !== validUserPage) setUserPage(validUserPage);
    }, [resourcePage, resourcePageCount, summaryError, summaryLoading, userPage, userPageCount]);

    useEffect(() => {
        if (sessionsLoading || sessionsError) return;
        const responsePage = positivePage(sessions.pagination.page);
        const lastPage = positivePage(sessions.pagination.pages);
        const validPage = Math.min(responsePage, lastPage);
        if (sessionPage !== validPage) setSessionPage(validPage);
    }, [sessionPage, sessions.pagination.page, sessions.pagination.pages, sessionsError, sessionsLoading]);

    const updatePending = (key, value) => setPendingFilters((current) => ({ ...current, [key]: value }));

    const applyFilters = () => {
        resetPages();
        setAppliedFilters({ ...pendingFilters });
        setReloadKey((value) => value + 1);
    };

    const resetFilters = () => {
        const next = defaultFilters();
        setPendingFilters(next);
        setAppliedFilters(next);
        setSearch('');
        setDebouncedSearch('');
        resetPages();
        setReloadKey((value) => value + 1);
    };

    const exportReport = async () => {
        setExporting(true);
        try {
            const file = await trainingApi.exportReport(reportFilters);
            downloadTrainingExport(file);
            toast.success('Engagement report downloaded');
        } catch (requestError) {
            toast.error(friendlyError(requestError, 'Could not download the report. Try again.'));
        } finally {
            setExporting(false);
        }
    };

    const resourceOptions = useMemo(() => [
        { value: '', label: 'All resources' },
        ...resources.map((resource) => ({ value: resource.id, label: resource.title })),
    ], [resources]);

    const branchOptions = useMemo(() => [
        { value: '', label: 'All branches' },
        ...branches.map((branch) => ({
            value: branch.id,
            label: `${branch.code || branch.id} - ${branch.name || branch.city || branch.location || 'Branch'}`,
        })),
    ], [branches]);

    const resourceColumns = useMemo(() => [
        {
            key: 'title',
            header: 'RESOURCE',
            render: (row) => <span className="training-report-resource-title" title={row.title}>{row.title}</span>,
        },
        { key: 'type', header: 'TYPE', render: (row) => typeLabel(row.type) },
        { key: 'viewers', header: 'VIEWERS', align: 'right', render: (row) => formatCount(row.viewers) },
        { key: 'sessions', header: 'SESSIONS', align: 'right', render: (row) => formatCount(row.sessions) },
        { key: 'activeSeconds', header: 'ACTIVE TIME', align: 'right', render: (row) => formatDuration(row.activeSeconds) },
    ], []);

    const userColumns = useMemo(() => [
        {
            key: 'name',
            header: 'USER',
            render: (row) => (
                <div className="training-table-title">
                    <strong>{row.name}</strong>
                    <span>{row.employeeCode}</span>
                </div>
            ),
        },
        { key: 'role', header: 'ROLE', render: (row) => humanize(row.role) },
        { key: 'resources', header: 'RESOURCES', align: 'right', render: (row) => formatCount(row.resources) },
        { key: 'sessions', header: 'SESSIONS', align: 'right', render: (row) => formatCount(row.sessions) },
        { key: 'activeSeconds', header: 'ACTIVE TIME', align: 'right', render: (row) => formatDuration(row.activeSeconds) },
    ], []);

    const sessionColumns = useMemo(() => [
        {
            key: 'userName',
            header: 'USER',
            render: (row) => (
                <div className="training-table-title">
                    <strong>{row.userName}</strong>
                    <span>{row.employeeCode} {'·'} {humanize(row.role)}</span>
                </div>
            ),
        },
        {
            key: 'resourceTitle',
            header: 'RESOURCE',
            render: (row) => (
                <div className="training-table-title">
                    <strong>{row.resourceTitle}</strong>
                    <span>{typeLabel(row.resourceType)}</span>
                </div>
            ),
        },
        { key: 'branchIds', header: 'BRANCHES', render: (row) => branchText(row.branchIds, row.branches) },
        { key: 'startedAt', header: 'START', render: (row) => formatDateTime(row.startedAt) },
        { key: 'endedAt', header: 'END', render: (row) => formatDateTime(row.endedAt) },
        {
            key: 'elapsedSeconds',
            header: 'ELAPSED',
            align: 'right',
            render: (row) => formatDuration(row.elapsedSeconds || (
                row.endedAt && row.startedAt
                    ? Math.max(0, (new Date(row.endedAt) - new Date(row.startedAt)) / 1000)
                    : 0
            )),
        },
        { key: 'activeSeconds', header: 'ACTIVE TIME', align: 'right', render: (row) => formatDuration(row.activeSeconds) },
        {
            key: 'lastPositionSeconds',
            header: 'LAST POSITION',
            align: 'right',
            render: (row) => row.resourceType === 'video' ? formatDuration(row.lastPositionSeconds) : '-',
        },
        { key: 'endReason', header: 'END REASON', render: (row) => humanize(row.endReason, 'Active') },
    ], []);

    const resourceMobileCard = useCallback((row) => ({
        title: row.title,
        meta: typeLabel(row.type),
        fields: [
            { key: 'viewers', label: 'Viewers', value: formatCount(row.viewers) },
            { key: 'sessions', label: 'Sessions', value: formatCount(row.sessions) },
            { key: 'active-time', label: 'Active time', value: formatDuration(row.activeSeconds) },
        ],
    }), []);

    const userMobileCard = useCallback((row) => ({
        title: row.name,
        meta: `${row.employeeCode || '-'} · ${humanize(row.role)}`,
        fields: [
            { key: 'resources', label: 'Resources', value: formatCount(row.resources) },
            { key: 'sessions', label: 'Sessions', value: formatCount(row.sessions) },
            { key: 'active-time', label: 'Active time', value: formatDuration(row.activeSeconds) },
        ],
    }), []);

    const sessionMobileCard = useCallback((row) => ({
        title: row.resourceTitle,
        meta: `${row.userName} · ${row.employeeCode || '-'}`,
        fields: [
            { key: 'role', label: 'Role', value: humanize(row.role) },
            { key: 'branches', label: 'Branches', value: branchText(row.branchIds, row.branches) },
            { key: 'start', label: 'Started', value: formatDateTime(row.startedAt) },
            { key: 'end', label: 'Ended', value: formatDateTime(row.endedAt) },
            {
                key: 'elapsed',
                label: 'Elapsed',
                value: formatDuration(row.elapsedSeconds || (
                    row.endedAt && row.startedAt
                        ? Math.max(0, (new Date(row.endedAt) - new Date(row.startedAt)) / 1000)
                        : 0
                )),
            },
            { key: 'active-time', label: 'Active time', value: formatDuration(row.activeSeconds) },
            ...(row.resourceType === 'video' ? [{
                key: 'last-position',
                label: 'Last position',
                value: formatDuration(row.lastPositionSeconds),
            }] : []),
            { key: 'end-reason', label: 'End reason', value: humanize(row.endReason, 'Active') },
        ],
    }), []);

    const clearAppliedFilter = useCallback((key, value = '') => {
        setPendingFilters((current) => ({ ...current, [key]: value }));
        setAppliedFilters((current) => ({ ...current, [key]: value }));
        resetPages();
    }, [resetPages]);

    const activeFilters = useMemo(() => {
        const defaults = defaultFilters();
        const filters = [];
        if (appliedFilters.from !== defaults.from || appliedFilters.to !== defaults.to) {
            filters.push({
                key: 'date',
                label: `Date: ${appliedFilters.from} to ${appliedFilters.to}`,
                onRemove: () => {
                    setPendingFilters((current) => ({ ...current, from: defaults.from, to: defaults.to }));
                    setAppliedFilters((current) => ({ ...current, from: defaults.from, to: defaults.to }));
                    resetPages();
                },
            });
        }
        if (appliedFilters.resourceId) {
            filters.push({
                key: 'resource',
                label: `Resource: ${resourceOptions.find((option) => String(option.value) === String(appliedFilters.resourceId))?.label || 'Selected'}`,
                onRemove: () => clearAppliedFilter('resourceId'),
            });
        }
        if (appliedFilters.type) {
            filters.push({
                key: 'type',
                label: `Type: ${TYPE_OPTIONS.find((option) => option.value === appliedFilters.type)?.label || humanize(appliedFilters.type)}`,
                onRemove: () => clearAppliedFilter('type'),
            });
        }
        if (appliedFilters.branchId) {
            filters.push({
                key: 'branch',
                label: `Branch: ${branchOptions.find((option) => String(option.value) === String(appliedFilters.branchId))?.label || 'Selected'}`,
                onRemove: () => clearAppliedFilter('branchId'),
            });
        }
        if (appliedFilters.role) {
            filters.push({
                key: 'role',
                label: `Role: ${humanize(appliedFilters.role)}`,
                onRemove: () => clearAppliedFilter('role'),
            });
        }
        if (search.trim()) {
            filters.push({
                key: 'user',
                label: `User: ${search.trim()}`,
                onRemove: () => {
                    setSearch('');
                    setDebouncedSearch('');
                    resetPages();
                },
            });
        }
        return filters;
    }, [appliedFilters, branchOptions, clearAppliedFilter, resetPages, resourceOptions, search]);

    return (
        <PageContainer as="div" className="training-page training-reports-page">
            <EntityToolbar
                className="training-report-toolbar"
                search={(
                    <AppInput
                        ref={searchRef}
                        className="training-report-search"
                        inputClassName="training-report-search__input"
                        type="search"
                        value={search}
                        onChange={setSearch}
                        onKeyDown={(event) => {
                            if (event.key === 'Escape' && search) {
                                event.preventDefault();
                                setSearch('');
                            }
                        }}
                        prefix={<IconSearch size={14} />}
                        placeholder="Search user or employee code"
                        aria-label="Search report by user name or employee code"
                        aria-keyshortcuts="/"
                    />
                )}
                actions={(
                    <>
                        <AppButton
                            variant="secondary"
                            size="sm"
                            icon={<IconArrowL size={14} />}
                            onClick={() => navigate('/training')}
                        >
                            Resource library
                        </AppButton>
                        <AppButton
                            size="sm"
                            icon={<IconDownload size={14} />}
                            loading={exporting}
                            onClick={exportReport}
                        >
                            Export Excel
                        </AppButton>
                    </>
                )}
            />

            <AppFilterBar
                className="training-report-filter"
                mobileTitle="Report filters"
                onApply={applyFilters}
                onReset={resetFilters}
                activeFilters={activeFilters}
                activeCount={activeFilters.length}
                applyLabel="Apply filters"
                resetLabel="Reset filters"
                actions={(
                    <AppButton variant="secondary" size="sm" onClick={applyFilters}>Apply filters</AppButton>
                )}
            >
                <div className="training-report-filter__field">
                    <AppDatePicker label="FROM DATE" value={pendingFilters.from} onChange={(value) => updatePending('from', value)} max={pendingFilters.to} />
                </div>
                <div className="training-report-filter__field">
                    <AppDatePicker label="TO DATE" value={pendingFilters.to} onChange={(value) => updatePending('to', value)} min={pendingFilters.from} />
                </div>
                <div className="training-report-filter__field">
                    <AppDropdown
                        label="RESOURCE"
                        value={pendingFilters.resourceId}
                        onChange={(value) => updatePending('resourceId', value)}
                        options={resourceOptions}
                        placeholder="All resources"
                        allowClear={false}
                    />
                </div>
                <div className="training-report-filter__field">
                    <AppDropdown
                        label="TYPE"
                        value={pendingFilters.type}
                        onChange={(value) => updatePending('type', value)}
                        options={TYPE_OPTIONS}
                        searchable={false}
                        allowClear={false}
                    />
                </div>
                <div className="training-report-filter__field">
                    <AppDropdown
                        label="BRANCH"
                        value={pendingFilters.branchId}
                        onChange={(value) => updatePending('branchId', value)}
                        options={branchOptions}
                        placeholder="All branches"
                        allowClear={false}
                    />
                </div>
                <div className="training-report-filter__field">
                    <AppDropdown
                        label="ROLE"
                        value={pendingFilters.role}
                        onChange={(value) => updatePending('role', value)}
                        options={ROLE_OPTIONS}
                        searchable={false}
                        allowClear={false}
                    />
                </div>
            </AppFilterBar>

            <AsyncContentRegion busy={summaryLoading} ready={!summaryLoading} skeleton={<KpiSkeleton />}>
                {summaryError ? (
                    <section className="training-state training-state--compact glass" role="alert">
                        <IconReports size={22} aria-hidden />
                        <h2>Could Not Load Report Totals</h2>
                        <p>{summaryError}</p>
                        <AppButton variant="secondary" onClick={() => setReloadKey((value) => value + 1)}>Try again</AppButton>
                    </section>
                ) : (
                    <ResponsiveGrid mobile={2} tablet={2} desktop={4} className="training-kpi-grid" aria-label="Report totals">
                        <KpiCard accent="violet" label="UNIQUE VIEWERS" value={formatCount(summary.kpis.uniqueViewers)} title={formatCount(summary.kpis.uniqueViewers)} sub="People who opened a resource" icon={<IconUsers size={17} />} />
                        <KpiCard accent="blue" label="SESSIONS" value={formatCount(summary.kpis.sessions)} title={formatCount(summary.kpis.sessions)} sub="Tracked viewing sessions" icon={<IconReports size={17} />} />
                        <KpiCard accent="teal" label="RESOURCES VIEWED" value={formatCount(summary.kpis.resourcesViewed)} title={formatCount(summary.kpis.resourcesViewed)} sub="Distinct resources opened" icon={<IconFile size={17} />} />
                        <KpiCard accent="amber" label="TOTAL ACTIVE TIME" value={formatDuration(summary.kpis.totalActiveSeconds)} title={formatDuration(summary.kpis.totalActiveSeconds)} sub="Playback and active view time" icon={<IconClock size={17} />} />
                    </ResponsiveGrid>
                )}
            </AsyncContentRegion>

            <section className="training-report-summaries" aria-label="Engagement summaries">
                <SectionCard
                    id="training-resource-summary"
                    title="By Resource"
                    sub={summaryLoading
                        ? 'Loading resources…'
                        : `${formatCount(summary.byResource.length)} resources viewed`}
                >
                    <AppDataTable
                        className="training-report-table training-report-summary-table"
                        caption="Engagement summary by training resource"
                        columns={resourceColumns}
                        rows={visibleResourceRows}
                        loading={summaryLoading}
                        error={summaryError}
                        onRetry={() => setReloadKey((value) => value + 1)}
                        emptyTitle="No resource activity found"
                        emptyMessage="No resource activity matches the current report filters."
                        pagination={{
                            page: resourcePage,
                            pageCount: summaryError ? 0 : resourcePageCount,
                            totalRecords: summaryError ? 0 : resourceTotal,
                            onChange: setResourcePage,
                            loading: summaryLoading,
                            ariaLabel: 'Resource engagement pagination',
                        }}
                        mobileCard={resourceMobileCard}
                        minRows={3}
                    />
                </SectionCard>

                <SectionCard
                    id="training-user-summary"
                    title="By User"
                    sub={summaryLoading
                        ? 'Loading users…'
                        : `${formatCount(summary.byUser.length)} viewers`}
                >
                    <AppDataTable
                        className="training-report-table training-report-summary-table"
                        caption="Engagement summary by staff member"
                        columns={userColumns}
                        rows={visibleUserRows}
                        loading={summaryLoading}
                        error={summaryError}
                        onRetry={() => setReloadKey((value) => value + 1)}
                        emptyTitle="No user activity found"
                        emptyMessage="No staff activity matches the current report filters."
                        pagination={{
                            page: userPage,
                            pageCount: summaryError ? 0 : userPageCount,
                            totalRecords: summaryError ? 0 : userTotal,
                            onChange: setUserPage,
                            loading: summaryLoading,
                            ariaLabel: 'User engagement pagination',
                        }}
                        mobileCard={userMobileCard}
                        minRows={3}
                    />
                </SectionCard>
            </section>

            <SectionCard
                id="training-session-details"
                title="Session Details"
                sub={sessionsLoading
                    ? 'Loading sessions…'
                    : sessionsError
                        ? 'Session count unavailable'
                        : `${formatCount(sessions.pagination.total)} matching sessions`}
            >
                <AppDataTable
                    className="training-report-table training-report-session-table"
                    caption="Training engagement session details"
                    columns={sessionColumns}
                    rows={sessions.data}
                    loading={sessionsLoading}
                    error={sessionsError}
                    onRetry={() => setReloadKey((value) => value + 1)}
                    emptyTitle="No engagement sessions found"
                    emptyMessage="Try a wider date range or clear one of the report filters."
                    pagination={{
                        page: sessions.pagination.page || sessionPage,
                        pageCount: sessionsError ? 0 : sessions.pagination.pages,
                        totalRecords: sessionsError ? 0 : sessions.pagination.total,
                        onChange: setSessionPage,
                        loading: sessionsLoading,
                        ariaLabel: 'Training session pagination',
                    }}
                    mobileCard={sessionMobileCard}
                    minRows={4}
                />
            </SectionCard>
        </PageContainer>
    );
}
