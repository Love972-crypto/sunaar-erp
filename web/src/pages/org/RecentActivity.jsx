import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useSearchParams } from 'react-router-dom';

import { orgApi } from '../../api/org.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import {
    AppDatePicker, AppButton, AppPagination, AppSearchBar, BrandLoader, EntityEmptyState, EntityToolbar, SectionCard,
} from '../../components/shared/index.js';
import { IconDownload, IconUsers, IconCheckCircle, IconRefresh } from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { toCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import { fullN } from '../../utils/numberFormat.js';
import '../../styles/org-pages.css';

const todayYMD = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const daysAgoYMD = (n) => {
    const d = new Date(); d.setDate(d.getDate() - n);
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
};
const fmtDateTime = (v) => (v ? new Date(v).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const fmtDate = (v) => (v ? new Date(v).toLocaleDateString('en-IN', { dateStyle: 'medium' }) : '—');

const positivePage = (value) => {
    const number = Number(value);
    return Number.isFinite(number) && number >= 1 ? Math.trunc(number) : 1;
};

const TABS = [
    { v: 'logged_in', label: 'Logged In' },
    { v: 'never',      label: 'Never Logged In' },
];

export const RecentActivity = () => {
    usePageHeaderSet({
        label: 'Organisation',
        title: 'Recent Activity',
        tag: 'Account creates & logins — who has logged into the app and who hasn’t.',
    });

    const [searchParams, setSearchParams] = useSearchParams();
    const [status, setStatus] = useState('logged_in');
    const [from, setFrom] = useState(daysAgoYMD(30));
    const [to, setTo]     = useState(todayYMD());
    const [q, setQ]       = useState('');
    const page = positivePage(searchParams.get('page'));
    const setPage = useCallback((nextPage) => {
        const nextParams = new URLSearchParams(searchParams);
        nextParams.set('page', String(positivePage(nextPage)));
        setSearchParams(nextParams, { replace: true });
    }, [searchParams, setSearchParams]);
    /* null until the API reports counts. Seeding 0 fabricated a real count —
       "0 accounts logged in" is a business claim, not a placeholder
       (STATE_PATTERNS: missing is not zero). The persistence in the effect
       below still keeps the chips stable across tab switches. */
    const [counts, setCounts] = useState(null);

    useEffect(() => {
        if (searchParams.get('page') === String(page)) return;
        const nextParams = new URLSearchParams(searchParams);
        nextParams.set('page', String(page));
        setSearchParams(nextParams, { replace: true });
    }, [page, searchParams, setSearchParams]);

    const activityQ = useApiQuery(
        ['org', 'activity', { status, from, to, q, page, perPage: PAGINATION_PAGE_SIZE }],
        () => orgApi.activity({ status, from, to, q, page, perPage: PAGINATION_PAGE_SIZE }),
        { placeholderData: (prev) => prev },   // keep current tab/page visible while the next loads
    );
    const res = activityQ.data;
    const busy = activityQ.isFetching;
    const error = activityQ.error || '';
    /* useApiQuery only fills `error` while data is null; once a page has
       loaded every later failure lands in backgroundError and was dropped
       here, leaving stale rows with no signal. */
    const stale = activityQ.backgroundError || '';
    const load = activityQ.refetch;

    /* Persist both-tab totals across tab/page switches (mirrors the old
       `if (d.counts) setCounts(d.counts)` so the tab chips never blank). */
    useEffect(() => { if (res?.counts) setCounts(res.counts); }, [res]);
    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (activityQ.error) toast.error(activityQ.error); }, [activityQ.error]);

    const rows = res?.data || [];
    const pg = res?.pagination || { page: 1, pages: 1, total: 0 };
    const isLogged = status === 'logged_in';

    useEffect(() => {
        if (!res || activityQ.isFetching) return;
        const responsePage = positivePage(pg.page);
        const lastPage = positivePage(pg.pages);
        const validPage = Math.min(responsePage, lastPage);
        if (page !== validPage) setPage(validPage);
    }, [activityQ.isFetching, page, pg.page, pg.pages, res, setPage]);

    /* `fetchAllPages` walks EVERY page. Without a busy guard a second click
       starts a second full crawl and writes a second file (STATE_PATTERNS:
       a submitting action is disabled to prevent double-submit). */
    const [downloading, setDownloading] = useState(false);
    const download = async () => {
        if (downloading) return;
        setDownloading(true);
        try {
            const all = await fetchAllPages(
                async (args) => {
                    const result = await orgApi.activity(args);
                    return {
                        rows: result.data || [],
                        pagination: result.pagination,
                    };
                },
                { status, from, to, q },
                { perPage: PAGINATION_PAGE_SIZE },
            );
            const cols = [
                { key: 'emp_code',      label: 'Emp Code' },
                { key: 'full_name',     label: 'Name' },
                { key: 'email',         label: 'Email' },
                { key: 'role_display',  label: 'Role' },
                { key: 'branch_code',   label: 'Branch' },
                { key: 'created_at',    label: 'Created',    format: fmtDate },
                { key: 'last_login_at', label: 'Last Login', format: fmtDateTime },
            ];
            downloadCsv(`recent-activity-${status}-${from}-to-${to}.csv`, toCsv(all.rows, cols));
            toast.success(`${all.rows.length} rows downloaded.`);
        } catch (e) {
            toast.error(getApiErrorMessage(e, 'Download failed.'));
        } finally {
            setDownloading(false);
        }
    };

    return (
        <div className="page orgx">
            <EntityToolbar
                search={<AppSearchBar placeholder="Search name, email or emp code…" value={q} onChange={(value) => { setPage(1); setQ(value); }} width="100%" />}
                actions={(
                    <>
                        <AppDatePicker value={from} max={to} onChange={(value) => { setPage(1); setFrom(value); }} label="From date" />
                        <AppDatePicker value={to} max={todayYMD()} onChange={(value) => { setPage(1); setTo(value); }} label="To date" />
                        <AppButton variant="secondary" size="sm" icon={<IconDownload size={13} />} onClick={download} loading={downloading} disabled={!rows.length || downloading}>Download</AppButton>
                    </>
                )}
            />

            {stale && !error && (
                <div className="act-stale" role="status">
                    <span>Could not refresh. Showing the last successful load.</span>
                    <AppButton variant="ghost" size="sm" loading={busy} onClick={load}>Refresh now</AppButton>
                </div>
            )}

            <div className="act-tabs" role="tablist">
                {TABS.map((t) => (
                    <AppButton variant="ghost" contentLayout="grid" key={t.v} type="button" role="tab" aria-selected={status === t.v}
                        className={`act-tab${status === t.v ? ' is-active' : ''}`} onClick={() => { setPage(1); setStatus(t.v); }}>
                        {t.v === 'logged_in' ? <IconCheckCircle size={14} /> : <IconUsers size={14} />}
                        {t.label}
                        <span className="act-tab__count">
                            {counts && counts[t.v] != null ? fullN(counts[t.v]) : '—'}
                        </span>
                    </AppButton>
                ))}
            </div>

            <SectionCard
                id="orgx-activity"
                title={isLogged ? 'Logged in' : 'Never logged in'}
                sub={busy ? 'loading…'
                    : isLogged ? `${fullN(pg.total)} accounts logged in · ${from} → ${to}`
                        : `${fullN(pg.total)} accounts created but never logged in · ${from} → ${to}`}
                footer={(
                    <AppPagination
                        page={res ? pg.page : page}
                        pageCount={res ? pg.pages : 0}
                        totalRecords={res ? pg.total : 0}
                        onChange={setPage}
                        loading={busy}
                        ariaControls="orgx-activity"
                        ariaLabel="Recent activity pagination"
                    />
                )}
            >
                {busy && rows.length === 0 ? (
                    <BrandLoader label="Loading…" className="orgx-loader" />
                ) : error ? (
                    <EntityEmptyState title="Could not load activity" hint={error}
                        action={<AppButton variant="secondary" size="sm" icon={<IconRefresh size={13} />} onClick={load}>Retry</AppButton>} />
                ) : rows.length === 0 ? (
                    <EntityEmptyState
                        title={isLogged ? 'No logins in this range' : 'Everyone in this range has logged in'}
                        hint="Try a wider date range above." />
                ) : (
                    <div className="act-table" role="table" aria-label="Recent activity">
                        <div className="act-row act-row--head" role="row">
                            <span role="columnheader">User</span>
                            <span role="columnheader" className="hide-sm">Role</span>
                            <span role="columnheader" className="hide-sm">Branch</span>
                            <span role="columnheader" className="hide-md">Created</span>
                            <span role="columnheader">{isLogged ? 'Last login' : 'Status'}</span>
                        </div>
                        {rows.map((r) => (
                            <div className="act-row" role="row" key={`${r.account_type}-${r.id}`}>
                                <span role="cell" className="act-who">
                                    <strong title={r.full_name}>{r.full_name || '—'}</strong>
                                    <span title={r.email}>{r.emp_code || r.email || '—'}</span>
                                </span>
                                <span role="cell" className="hide-sm"><span className="orgx-chip orgx-chip--slate">{r.role_display}</span></span>
                                <span role="cell" className="hide-sm">{r.branch_code ? <span className="sov-code sov-code--soft">{r.branch_code}</span> : <span className="orgx-muted">—</span>}</span>
                                <span role="cell" className="hide-md act-muted">{fmtDate(r.created_at)}</span>
                                <span role="cell">
                                    {isLogged
                                        ? <span className="act-login">{fmtDateTime(r.last_login_at)}</span>
                                        : <span className="orgx-state orgx-state--off"><span className="orgx-state__dot" aria-hidden />Never</span>}
                                </span>
                            </div>
                        ))}
                    </div>
                )}
            </SectionCard>
        </div>
    );
};

export default RecentActivity;
