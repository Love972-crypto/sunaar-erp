import { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useSearchParams } from 'react-router-dom';
import { orgApi } from '../../api/org.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { toReportCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import { businessToday } from '../../utils/salesReporting.js';
import { activityDefaults, activityFilterError, readActivityFilters, writeActivityFilters, orgCount, orgFullCount, orgDate } from './orgReportModel.js';
import { PageHeader, Surface, Tools } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, Pager, RecordList, SkeletonRows, Stat } from '../../anvatrix/Data.jsx';

const positivePage = (value) => (Number.isSafeInteger(Number(value)) && Number(value) >= 1 ? Number(value) : 1);
const STATUSES = [{ value: 'logged_in', label: 'Recorded login' }, { value: 'never', label: 'No recorded login' }];
const signature = (filters) => JSON.stringify(filters);

export const RecentActivity = () => {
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
    const errorRef = useRef(null);
    const invalidApplied = activityFilterError(filters, today);
    const activityQ = useApiQuery(
        ['org', 'activity', { ...filters, page, perPage: PAGINATION_PAGE_SIZE }],
        async () => ({ ...await orgApi.activity({ ...filters, page, perPage: PAGINATION_PAGE_SIZE }), applied: filters }),
        { enabled: !invalidApplied, placeholderData: (previous) => previous },
    );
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
            /* Take the user to the field to correct, where it is on screen (inline filters);
               on a phone the dates sit in the Filters sheet, so focus its trigger instead. */
            const label = problem.field === 'to' ? 'To date · IST' : problem.field === 'q' ? 'Account name, email or employee code' : 'From date · IST';
            requestAnimationFrame(() => {
                const field = [...document.querySelectorAll(`[aria-label="${label}"]`)].find((node) => node.offsetParent);
                const trigger = [...document.querySelectorAll('button.ax-fab, button.ax-appbar-filters')].find((node) => node.offsetParent && /^Filters/.test(node.textContent || ''));
                (field || trigger)?.focus();
            });
            return false;
        }
        setParams(writeActivityFilters(params, next, 1));
        return true;
    };
    const reset = () => {
        const next = activityDefaults(today);
        setDraft(next);
        setValidation(null);
        setParams(writeActivityFilters(params, next, 1));
    };
    const change = (key) => (value) => {
        setDraft((current) => ({ ...current, [key]: value }));
        setValidation((current) => (current?.field === key ? null : current));
    };
    const chooseStatus = (status) => { setParams(writeActivityFilters(params, { ...filters, status }, 1)); };

    const download = async () => {
        if (downloadPending.current || !result || error || showingPrevious || busy) return;
        downloadPending.current = true;
        setDownloading(true);
        setDownloadError('');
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
        } catch (cause) {
            setDownloadError(getApiErrorMessage(cause, 'Could not download the complete activity report. Try again.'));
        } finally {
            downloadPending.current = false;
            setDownloading(false);
        }
    };

    const items = (error ? [] : rows).map((row) => ({
        id: `${row.account_type}-${row.id}`,
        title: row.full_name || 'Name not recorded',
        meta: row.emp_code || row.email || 'ID not recorded',
        figure: row.role_display || row.role || 'Not recorded',
        facts: [
            { k: 'Role', v: row.role_display || row.role || 'Not recorded' },
            { k: 'Primary showroom', v: row.branch_code || (row.account_type === 'admin' ? 'Admin account' : 'Not assigned') },
            { k: 'Created · IST', v: orgDate(row.created_at, true) },
            { k: 'Latest login · IST', v: row.last_login_at ? orgDate(row.last_login_at, true) : 'No recorded login' },
        ],
    }));

    return (
        <Surface className="org-report-page">
            <PageHeader
                title="Recent Activity"
                subtitle="Account creation and latest recorded login, by India business date."
                primary={<Button label="Download" variant="ghost" disabled={!rows.length || Boolean(error) || busy || showingPrevious || downloading} onClick={download} />}
                secondary={<Button label="Refresh" variant="ghost" disabled={Boolean(invalidApplied) || downloading || busy} onClick={activityQ.refetch} />}
            />
            {/* Enter in the search box applies the drafted filters, as the Apply button does (IME composition excluded). */}
            <div style={{ display: 'contents' }} onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.target?.type !== 'search' || event.nativeEvent.isComposing || event.keyCode === 229) return;
                event.preventDefault(); apply();
            }}>
            <Tools
                ariaLabel="Activity filters"
                search={draft.q}
                searchLabel="Account name, email or employee code"
                searchPlaceholder="Name, email or employee code"
                onSearch={(q) => {
                    if (downloadPending.current) return;
                    change('q')(q);
                    if (!q && (filters.q || page !== 1)) {
                        clearDraftRef.current = { ...draft, q: '' };
                        setParams(writeActivityFilters(params, { ...filters, q: '' }, 1));
                    }
                }}
                filters={[
                    {
                        type: 'date',
                        key: 'from',
                        label: 'From date · IST',
                        value: draft.from,
                        onChange: change('from'),
                    },
                    {
                        type: 'date',
                        key: 'to',
                        label: 'To date · IST',
                        value: draft.to,
                        onChange: change('to'),
                    },
                    {
                        type: 'select',
                        key: 'status',
                        label: 'Login status',
                        value: filters.status,
                        options: STATUSES,
                        onChange: chooseStatus,
                        disabled: downloading,
                    },
                ]}
                actions={(
                    <>
                        <Button label="Apply report" onClick={apply} disabled={downloading} />
                        <Button label="Reset" variant="ghost" disabled={downloading} onClick={reset} />
                    </>
                )}
            />
            </div>
            {validation ? <Banner tone="danger" title="Correct the report selection" body={validation.message} /> : null}
            {signature(draft) !== signature(filters) ? <Banner tone="info" title="Filters changed" body="Apply report to update the records." /> : null}
            {/* Counts only once a reply is in: before that they are unknown, not "Not recorded". */}
            {result ? <div className="ax-field-grid">
                {STATUSES.map((status) => (
                    <Stat
                        key={status.value}
                        label={status.label}
                        value={orgCount(result?.counts?.[status.value])}
                        missing={result?.counts?.[status.value] == null ? 'Not recorded' : undefined}
                        caption={filters.status === status.value ? 'Selected status' : 'Change status in the filter above'}
                    />
                ))}
            </div> : null}
            <p className="ax-muted">Applied dates: {orgDate(displayed.from)} – {orgDate(displayed.to)} · India time. Status counts cover these dates before account search.</p>
            <p className="ax-muted">Recorded login uses the latest login date; no recorded login uses account creation date. This is an account snapshot, not a full login-event history.</p>
            {showingPrevious ? <Banner tone="info" title="Loading scope" body="Previously loaded records remain visible." /> : null}
            {activityQ.backgroundError ? <Banner tone="warning" title="Refresh failed" body="Previously loaded records remain visible; use Refresh to retry." /> : null}
            {downloadError ? <p ref={errorRef} tabIndex={-1} role="alert"><Banner tone="danger" title="Download failed" body={downloadError} /></p> : null}

            <div id="org-report-activity">
                <h2 className="ax-section-title">{isLogged ? 'Accounts with a recorded login' : 'Accounts with no recorded login'}</h2>
                <p className="ax-muted">{result && !error ? `${orgFullCount(pg?.total)} matching accounts` : error ? 'Count unavailable' : 'Loading matching accounts'}</p>
                {!invalidApplied && activityQ.loading && !error && !result ? <SkeletonRows count={4} /> : null}
                {error ? <Banner tone="danger" title="Could not load activity" body={String(error)} action={!invalidApplied ? <Button label="Try again" variant="ghost" onClick={activityQ.refetch} /> : null} /> : null}
                {!error && result ? (
                    <>
                        <RecordList items={items} empty={isLogged ? 'No recorded logins in this range' : 'No accounts match this range'} />
                        <Pager page={result ? pg.page : page} pages={result ? pg.pages : 0} records={result ? pg.total : 0} recordLabel="Records" onGo={setPage} />
                    </>
                ) : null}
            </div>
        </Surface>
    );
};

export default RecentActivity;
