import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';

import { orgApi } from '../../api/org.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import {
    AppButton, AppSearchBar, BrandLoader, EntityEmptyState, EntityToolbar, Pager, SectionCard,
} from '../../components/shared/index.js';
import { IconDownload, IconUsers, IconCheckCircle, IconRefresh } from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { toCsv, downloadCsv } from '../../utils/csv.js';
import { fullN } from '../../utils/numberFormat.js';
import '../../styles/org-pages.css';

const PER_PAGE = 50;
const todayYMD = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const daysAgoYMD = (n) => {
    const d = new Date(); d.setDate(d.getDate() - n);
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
};
const fmtDateTime = (v) => (v ? new Date(v).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const fmtDate = (v) => (v ? new Date(v).toLocaleDateString('en-IN', { dateStyle: 'medium' }) : '—');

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

    const [status, setStatus] = useState('logged_in');
    const [from, setFrom] = useState(daysAgoYMD(30));
    const [to, setTo]     = useState(todayYMD());
    const [q, setQ]       = useState('');
    const [page, setPage] = useState(1);
    const [perPage, setPerPage] = useState(PER_PAGE);
    const [counts, setCounts] = useState({ logged_in: 0, never: 0 });

    useEffect(() => { setPage(1); }, [status, from, to, q, perPage]);

    const activityQ = useApiQuery(
        ['org', 'activity', { status, from, to, q, page, perPage }],
        () => orgApi.activity({ status, from, to, q, page, perPage }),
        { placeholderData: (prev) => prev },   // keep current tab/page visible while the next loads
    );
    const res = activityQ.data;
    const busy = activityQ.isFetching;
    const error = activityQ.error || '';
    const load = activityQ.refetch;

    /* Persist both-tab totals across tab/page switches (mirrors the old
       `if (d.counts) setCounts(d.counts)` so the tab chips never blank). */
    useEffect(() => { if (res?.counts) setCounts(res.counts); }, [res]);
    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (activityQ.error) toast.error(activityQ.error); }, [activityQ.error]);

    const rows = res?.data || [];
    const pg = res?.pagination || { page: 1, pages: 1, total: 0 };
    const isLogged = status === 'logged_in';

    const download = async () => {
        try {
            const all = await orgApi.activity({ status, from, to, q, page: 1, perPage: 100000 });
            const cols = [
                { key: 'emp_code',      label: 'Emp Code' },
                { key: 'full_name',     label: 'Name' },
                { key: 'email',         label: 'Email' },
                { key: 'role_display',  label: 'Role' },
                { key: 'branch_code',   label: 'Branch' },
                { key: 'created_at',    label: 'Created',    format: fmtDate },
                { key: 'last_login_at', label: 'Last Login', format: fmtDateTime },
            ];
            downloadCsv(`recent-activity-${status}-${from}-to-${to}.csv`, toCsv(all.data || [], cols));
            toast.success(`${(all.data || []).length} rows downloaded.`);
        } catch (e) { toast.error(getApiErrorMessage(e, 'Download failed.')); }
    };

    return (
        <div className="page orgx">
            <EntityToolbar
                search={<AppSearchBar placeholder="Search name, email or emp code…" value={q} onChange={setQ} width="100%" />}
                actions={(
                    <>
                        <input type="date" className="orgx-pp" value={from} max={to} onChange={(e) => setFrom(e.target.value)} aria-label="From date" />
                        <input type="date" className="orgx-pp" value={to} max={todayYMD()} onChange={(e) => setTo(e.target.value)} aria-label="To date" />
                        <AppButton variant="secondary" size="sm" icon={<IconDownload size={13} />} onClick={download} disabled={!rows.length}>Download</AppButton>
                    </>
                )}
            />

            <div className="act-tabs" role="tablist">
                {TABS.map((t) => (
                    <button key={t.v} type="button" role="tab" aria-selected={status === t.v}
                        className={`act-tab${status === t.v ? ' is-active' : ''}`} onClick={() => setStatus(t.v)}>
                        {t.v === 'logged_in' ? <IconCheckCircle size={14} /> : <IconUsers size={14} />}
                        {t.label}
                        <span className="act-tab__count">{fullN(counts[t.v] || 0)}</span>
                    </button>
                ))}
            </div>

            <SectionCard
                id="orgx-activity"
                title={isLogged ? 'Logged in' : 'Never logged in'}
                sub={busy ? 'loading…'
                    : isLogged ? `${fullN(pg.total)} accounts logged in · ${from} → ${to}`
                        : `${fullN(pg.total)} accounts created but never logged in · ${from} → ${to}`}
                right={(
                    <div className="orgx-cardtools">
                        <select className="orgx-pp" value={perPage} onChange={(e) => setPerPage(Number(e.target.value))} aria-label="Rows per page">
                            {[50, 100, 200].map((n) => <option key={n} value={n}>{n} / page</option>)}
                        </select>
                        <Pager page={pg.page} pages={pg.pages} busy={busy} onPage={setPage} />
                    </div>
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
