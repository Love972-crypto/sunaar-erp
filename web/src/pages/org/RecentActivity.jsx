import { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useSearchParams } from 'react-router-dom';
import { orgApi } from '../../api/org.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { AppButton, AppDataTable, AppDatePicker, AppFilterBar, AppSearchBar, MobileDataCard, PageContainer, SectionCard } from '../../components/shared/index.js';
import { IconDownload, IconRefresh } from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { toReportCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import { businessToday } from '../../utils/salesReporting.js';
import { activityDefaults, activityFilterError, readActivityFilters, writeActivityFilters, orgCount, orgFullCount, orgDate } from './orgReportModel.js';
import '../../styles/org-pages.css';

const positivePage = (value) => Number.isSafeInteger(Number(value)) && Number(value) >= 1 ? Number(value) : 1;
const STATUSES = [{ value: 'logged_in', label: 'Recorded login' }, { value: 'never', label: 'No recorded login' }];
const signature = (filters) => JSON.stringify(filters);

export const RecentActivity = () => {
    usePageHeaderSet({ label: 'Organisation', title: 'Recent Activity', tag: 'Account creation and latest recorded login, by India business date.' });
    const [params, setParams] = useSearchParams();
    const today = businessToday();
    const filters = useMemo(() => readActivityFilters(params, today), [params, today]);
    const page = positivePage(params.get('page'));
    const [draft, setDraft] = useState(filters);
    const clearDraftRef = useRef(null);
    const [validation, setValidation] = useState(null);
    const [downloading, setDownloading] = useState(false);
    const [downloadError, setDownloadError] = useState('');
    const downloadPending = useRef(false);
    const formRef = useRef(null);
    const errorRef = useRef(null);
    const invalidApplied = activityFilterError(filters, today);
    const activityQ = useApiQuery(['org', 'activity', { ...filters, page, perPage: PAGINATION_PAGE_SIZE }],
        async () => ({ ...await orgApi.activity({ ...filters, page, perPage: PAGINATION_PAGE_SIZE }), applied: filters }),
        { enabled: !invalidApplied, placeholderData: (previous) => previous });
    const result = activityQ.data;
    const busy = activityQ.isFetching;
    const showingPrevious = Boolean(result && signature(result.applied) !== signature(filters));
    const displayed = result?.applied || filters;
    const rows = result?.data || [];
    const pg = result?.pagination;
    const error = invalidApplied?.message || activityQ.error;
    const isLogged = displayed.status === 'logged_in';
    const setPage = (value) => setParams(writeActivityFilters(params, filters, positivePage(value)), { replace: true });
    useEffect(() => { setDraft(clearDraftRef.current || filters); clearDraftRef.current = null; setValidation(null); }, [filters]);
    useEffect(() => { if (downloadError) errorRef.current?.focus(); }, [downloadError]);
    useEffect(() => {
        if (!result || busy || showingPrevious || error) return;
        const next = Math.min(positivePage(pg.page), Math.max(1, positivePage(pg.pages)));
        if (page !== next) setPage(next);
    }, [result, busy, showingPrevious, error, page, pg?.page, pg?.pages]);
    const apply = (event) => {
        event?.preventDefault();
        const next = { ...draft, q: draft.q.trim() };
        const problem = activityFilterError(next, today);
        setValidation(problem);
        if (problem) {
            requestAnimationFrame(() => {
                const selector = problem.field === 'q' ? 'input[type="text"]' : 'input[type="date"]';
                const visible = [...(formRef.current?.querySelectorAll(selector) || [])].filter((field) => field.getClientRects().length && field.closest('.app-filter-bar__desktop')?.getClientRects().length !== 0);
                visible[problem.field === 'to' ? 1 : 0]?.focus();
            });
            return false;
        }
        setParams(writeActivityFilters(params, next, 1)); return true;
    };
    const reset = () => { const next = activityDefaults(today); setDraft(next); setValidation(null); setParams(writeActivityFilters(params, next, 1)); };
    const change = (key) => (value) => { setDraft((current) => ({ ...current, [key]: value })); setValidation((current) => current?.field === key ? null : current); };
    const chooseStatus = (status) => { setParams(writeActivityFilters(params, { ...filters, status }, 1)); };
    const download = async () => {
        if (downloadPending.current || !result || error || showingPrevious || busy) return;
        downloadPending.current = true; setDownloading(true); setDownloadError('');
        const applied = { ...filters };
        try {
            const all = await fetchAllPages(async (args) => {
                const response = await orgApi.activity(args);
                return { rows: response.data || [], pagination: response.pagination };
            }, applied, { perPage: PAGINATION_PAGE_SIZE });
            const cols = [
                { key: 'emp_code', label: 'Emp Code', text: true }, { key: 'full_name', label: 'Name' }, { key: 'email', label: 'Email' },
                { key: 'role_display', label: 'Role' }, { key: 'branch_code', label: 'Branch', text: true },
                { key: 'created_at', label: 'Created · IST', format: (value) => orgDate(value, true) },
                { key: 'last_login_at', label: 'Last Login · IST', format: (value) => orgDate(value, true) },
            ];
            /* SEC-19: the file states what it is and which filters made it. */
            const meta = {
                report: 'Recent account activity',
                scope: 'All staff and admin accounts',
                filters: [
                    ['Login status', STATUSES.find((status) => status.value === applied.status)?.label || applied.status],
                    ['From', applied.from], ['To', applied.to],
                    ['Search', applied.q?.trim() || 'None'],
                ],
                dateBasis: applied.status === 'never'
                    ? 'Account created date (IST), end day inclusive'
                    : 'Latest login date (IST), end day inclusive',
                coverage: 'Every record matching the filters, all pages, when the file was made',
            };
            downloadCsv(`recent-activity-${applied.status}-${applied.from}-to-${applied.to}.csv`, toReportCsv(meta, all.rows, cols));
            toast.success(`${orgFullCount(all.rows.length)} rows downloaded.`);
        } catch (cause) { setDownloadError(getApiErrorMessage(cause, 'Could not download the complete activity report. Try again.')); }
        finally { downloadPending.current = false; setDownloading(false); }
    };
    const columns = [
        { key: 'full_name', label: 'Account', render: (row) => <div className="org-report-cell"><strong title={row.full_name}>{row.full_name || 'Name not recorded'}</strong><small title={row.email}>{row.emp_code || row.email || 'ID not recorded'}</small></div> },
        { key: 'role_display', label: 'Role', render: (row) => row.role_display || row.role || 'Not recorded' },
        { key: 'branch_code', label: 'Primary showroom', render: (row) => row.branch_code || (row.account_type === 'admin' ? 'Admin account' : 'Not assigned') },
        { key: 'created_at', label: 'Created · IST', render: (row) => orgDate(row.created_at, true) },
        { key: 'last_login_at', label: 'Latest login · IST', render: (row) => row.last_login_at ? orgDate(row.last_login_at, true) : 'No recorded login' },
    ];
    return <PageContainer className="org-report-page">
        <form ref={formRef} noValidate onSubmit={apply}>
            <AppFilterBar className="org-report-filters" mobileTitle="Filters" onApply={apply} applyLabel="Apply report" onReset={reset}
                activeCount={Number(Boolean(filters.q))} activeFilters={filters.q ? [{ label: 'Account search applied', onRemove: () => setParams(writeActivityFilters(params, { ...filters, q: '' }, 1)) }] : []}
                actions={<><AppButton type="submit" className="org-report-apply" disabled={downloading}>Apply report</AppButton><AppButton variant="secondary" icon={<IconRefresh size={13} />} loading={busy} disabled={Boolean(invalidApplied) || downloading} onClick={activityQ.refetch}>Refresh</AppButton><AppButton variant="secondary" icon={<IconDownload size={13} />} loading={downloading} disabled={!rows.length || Boolean(error) || busy || showingPrevious} onClick={download}>Download</AppButton></>}>
                <AppSearchBar label="Account name, email or employee code" value={draft.q} onSubmit={apply} onChange={(q) => { if (downloadPending.current) return; change('q')(q); if (!q && (filters.q || page !== 1)) { clearDraftRef.current = { ...draft, q: '' }; setParams(writeActivityFilters(params, { ...filters, q: '' }, 1)); } }} maxLength={100} disabled={downloading} error={validation?.field === 'q' ? validation.message : undefined} />
                <AppDatePicker label="From date · IST" value={draft.from} onChange={change('from')} max={today} disabled={downloading} error={validation?.field === 'from' ? validation.message : undefined} />
                <AppDatePicker label="To date · IST" value={draft.to} onChange={change('to')} min={draft.from} max={today} disabled={downloading} error={validation?.field === 'to' ? validation.message : undefined} />
            </AppFilterBar>
        </form>
        {signature(draft) !== signature(filters) && <p className="org-report-note" role="status">Filters changed. Apply report to update the records.</p>}
        <div className="org-report-statuses" role="group" aria-label="Account login status">
            {STATUSES.map((status) => <AppButton key={status.value} variant={filters.status === status.value ? 'primary' : 'secondary'}
                disabled={downloading} aria-pressed={filters.status === status.value} onClick={() => chooseStatus(status.value)}>
                {status.label} · <span title={orgFullCount(result?.counts?.[status.value])}>{orgCount(result?.counts?.[status.value])}</span>
            </AppButton>)}
        </div>
        <p className="org-report-note">Applied dates: {orgDate(displayed.from)} – {orgDate(displayed.to)} · India time. Status counts cover these dates before account search.</p>
        <p className="org-report-note">Recorded login uses the latest login date; no recorded login uses account creation date. This is an account snapshot, not a full login-event history.</p>
        {showingPrevious && <p className="org-report-notice" role="status">Loading the requested scope. Previously loaded records remain visible.</p>}
        {activityQ.backgroundError && <p className="org-report-notice" role="status">Refresh failed. Previously loaded records remain visible; use Refresh to retry.</p>}
        {downloadError && <p ref={errorRef} tabIndex={-1} className="org-report-error" role="alert">{downloadError}</p>}
        <SectionCard id="org-report-activity" title={isLogged ? 'Accounts with a recorded login' : 'Accounts with no recorded login'}
            sub={result && !error ? `${orgFullCount(pg?.total)} matching accounts` : error ? 'Count unavailable' : 'Loading matching accounts'}>
            <AppDataTable caption="Account activity" rows={error ? [] : rows} columns={columns} getRowId={(row) => `${row.account_type}-${row.id}`}
                loading={!invalidApplied && activityQ.loading && !error} refreshing={busy && Boolean(result)} error={error} onRetry={!invalidApplied ? activityQ.refetch : undefined}
                emptyTitle={isLogged ? 'No recorded logins in this range' : 'No accounts match this range'} emptyMessage="Try a wider date range or clear the account search."
                mobileCard={(row) => <MobileDataCard title={row.full_name || 'Name not recorded'} meta={row.emp_code || row.email || 'ID not recorded'} fields={[
                    { label: 'Role', value: row.role_display || row.role || 'Not recorded' }, { label: 'Primary showroom', value: row.branch_code || (row.account_type === 'admin' ? 'Admin account' : 'Not assigned') },
                    { label: 'Created · IST', value: orgDate(row.created_at, true) }, { label: 'Latest login · IST', value: row.last_login_at ? orgDate(row.last_login_at, true) : 'No recorded login' },
                ]} />}
                pagination={{ page: result ? pg.page : page, pageCount: result ? pg.pages : 0, totalRecords: result ? pg.total : 0, onChange: setPage, loading: busy || downloading }} />
        </SectionCard>
    </PageContainer>;
};

export default RecentActivity;
