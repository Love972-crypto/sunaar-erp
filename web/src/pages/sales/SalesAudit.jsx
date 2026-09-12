/* RSO Change Audit (net-status view).
 *
 * Anvatrix language (.sdx): compact sov-toolbar (presets · dates ·
 * search · refresh · export), status-filter sov-chips, shared KpiCard
 * strip, audit table inside the shared SectionCard. The table keeps
 * its <table> + colSpan expander markup (note form + change timeline)
 * — restyled via .sdx in styles/sales-drill.css. All loaders,
 * mark/unmark-reviewed admin actions and CSV export unchanged.
 */
import { useEffect, useState, Fragment } from 'react';
import toast from 'react-hot-toast';

import { salesApi } from '../../api/sales.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { queryClient } from '../../api/queryClient.js';
import {
    IconRefresh, IconDownload, IconCheck, IconX,
    IconShield, IconReports, IconClock,
} from '../../components/ui/Icons.jsx';
import {
    AppButton, AppInput, AppDatePicker, AppDropdown, AppFilterBar, AppPagination, BrandLoader, KpiCard, SectionCard as Section,
} from '../../components/shared/index.js';
import { BarListSkeleton } from '../../components/ui/AsyncContentRegion.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { parseRsoLabel } from '../../utils/rso.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { toCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import { prettyDate } from '../../utils/numberFormat.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import '../../styles/sales-drill.css';
import '../../styles/sales-drill-foundation.css';

const todayYMD = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const firstOfMonth = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
};
const lastMonthRange = () => {
    const d = new Date(); d.setDate(1); d.setDate(0);
    const to = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    d.setDate(1);
    const from = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return { from, to };
};
const fyStart = () => {
    const d = new Date();
    const fy = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
    return `${fy}-04-01`;
};
const PRESETS = [
    { key: 'today', label: 'Today',      range: () => ({ from: todayYMD(), to: todayYMD() }) },
    { key: 'mtd',   label: 'This Month', range: () => ({ from: firstOfMonth(), to: todayYMD() }) },
    { key: 'lm',    label: 'Last Month', range: lastMonthRange },
    { key: 'fy',    label: 'This FY',    range: () => ({ from: fyStart(), to: todayYMD() }) },
];
const presetFor = (from, to) =>
    PRESETS.find((p) => { const r = p.range(); return r.from === from && r.to === to; })?.key || 'custom';

const fmtN = (n) => Number(n || 0).toLocaleString('en-IN');
const fmtTime = (s) => {
    if (!s) return '-';
    const d = new Date(s);
    return d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
};

const isAdmin = (user) => ['super_admin', 'admin'].includes(user?.role);

/* Owner-locked RSO standard: emp-code chip + clean name — never "Name-259".
 * Audit rows carry raw composite labels; format for display only. */
const RsoCell = ({ raw, tone }) => {
    if (!raw) return <span className={tone}>(unset)</span>;
    const { name, empCode } = parseRsoLabel(raw);
    return (
        <span className={`${tone} sdx-rso`}>
            {empCode && <span className="sdx-rso__emp">{empCode}</span>}
            {name}
        </span>
    );
};

/* Status pill — colour-coded chip for net_status. */
const StatusPill = ({ status }) => {
    const map = {
        active:   { label: 'Active',   tone: 'is-active' },
        resolved: { label: 'Resolved', tone: 'is-resolved' },
        reviewed: { label: 'Reviewed', tone: 'is-reviewed' },
    };
    const m = map[status] || map.active;
    return (
        <span className={`sales-status-pill ${m.tone}`}>
            <span className={`sales-status-dot ${m.tone}`} />
            {m.label}
        </span>
    );
};

const STATUS_FILTERS = [
    { key: 'active',   label: 'Active',   countKey: 'active_count' },
    { key: 'resolved', label: 'Resolved', countKey: 'resolved_count' },
    { key: 'reviewed', label: 'Reviewed', countKey: 'reviewed_count' },
    { key: 'all',      label: 'All',      countKey: 'total_groups' },
];

export const SalesAudit = () => {
    usePageHeaderSet({
        label: 'Sales',
        title: 'Audit Log',
        tag: 'Review RSO changes with status, notes and drill-down timelines.',
    });

    const { user } = useAuth();
    const allowExport = canExportStock(user);
    const admin = isAdmin(user);

    const [from, setFrom]               = useState(firstOfMonth());
    const [to, setTo]                   = useState(todayYMD());
    const [q, setQ]                     = useState('');
    const [dQ, setDQ]                   = useState('');
    const [statusFilter, setStatusFilter] = useState('active');
    const [page, setPage]               = useState(1);
    const [busyExport, setBusyExport]   = useState(false);
    const [busyRow, setBusyRow]         = useState(null);
    const [noteFor, setNoteFor]         = useState(null);   // { key, note } when open
    const [expanded, setExpanded]       = useState({});
    const [detailRows, setDetailRows]   = useState({});
    const [detailBusy, setDetailBusy]   = useState({});
    const [detailError, setDetailError] = useState({});

    const [customPeriod, setCustomPeriod] = useState(false);
    const preset = customPeriod ? 'custom' : presetFor(from, to);
    const applyPreset = (p) => { const r = p.range(); setCustomPeriod(false); setFrom(r.from); setTo(r.to); };

    const rowKey = (r) =>
        `${String(r.sale_date).slice(0, 10)}::${r.invno}::${r.tagid}`;

    /* Audit summary — keyed by range/page/search/status so each variant
       caches independently; cached 60s, instant on revisit. Keep the
       current page visible while the next loads. */
    const auditQuery = useApiQuery(
        ['sales', 'rso-audit', { from, to, page, perPage: PAGINATION_PAGE_SIZE, q: dQ, status: statusFilter }],
        () => salesApi.rsoAuditSummary({
            from,
            to,
            page,
            perPage: PAGINATION_PAGE_SIZE,
            q: dQ,
            status: statusFilter,
        }),
        { placeholderData: (prev) => prev },
    );
    const data = auditQuery.data;
    const busy = auditQuery.isFetching;
    const load = auditQuery.refetch;

    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (auditQuery.error) toast.error(auditQuery.error); }, [auditQuery.error]);

    /* When the list view changes (page/filter/range), collapse open rows and
       drop their cached per-row timelines — same reset the old loader did on
       every fetch. */
    useEffect(() => {
        setExpanded({});
        setDetailRows({});
        setDetailBusy({});
        setDetailError({});
    }, [from, to, page, dQ, statusFilter]);

    const handlePage = (nextPage) => {
        setPage(nextPage);
    };

    /* Reconcile a stale controlled page only after the server response has
       settled, so placeholder data cannot move the user backwards mid-fetch. */
    useEffect(() => {
        if (!auditQuery.data || auditQuery.isFetching) return;
        const responsePage = Math.max(1, Number.parseInt(data.page, 10) || 1);
        const lastPage = Math.max(1, Number.parseInt(data.pages, 10) || 1);
        const validPage = Math.min(responsePage, lastPage);
        if (page !== validPage) setPage(validPage);
    }, [auditQuery.data, auditQuery.isFetching, data?.page, data?.pages, page]);

    const loadDetail = async (r, key = rowKey(r)) => {
        if (detailRows[key] || detailBusy[key]) return;
        const saleDate = String(r.sale_date).slice(0, 10);
        setDetailBusy((s) => ({ ...s, [key]: true }));
        setDetailError((s) => ({ ...s, [key]: '' }));
        try {
            const detail = await salesApi.rsoAudit({
                from: saleDate,
                to: saleDate,
                page: 1,
                perPage: 200,
                sale_date: saleDate,
                invno: r.invno,
                tagid: r.tagid,
            });
            setDetailRows((s) => ({ ...s, [key]: detail.rows || [] }));
        } catch (err) {
            const message = getApiErrorMessage(err, 'Could not load change timeline.');
            setDetailError((s) => ({ ...s, [key]: message }));
            toast.error(message);
        } finally {
            setDetailBusy((s) => ({ ...s, [key]: false }));
        }
    };

    const toggleDetail = (r) => {
        const key = rowKey(r);
        const willOpen = !expanded[key];
        setExpanded((s) => ({ ...s, [key]: willOpen }));
        if (willOpen) loadDetail(r, key);
    };

    useEffect(() => { const t = setTimeout(() => setDQ(q.trim()), 250); return () => clearTimeout(t); }, [q]);
    /* New range/filter → snap back to page 1 (the query key carries page, so
       React Query refetches on change automatically). */
    useEffect(() => { setPage(1); }, [from, to, dQ, statusFilter]);

    const exportCsv = async () => {
        if (!allowExport) return;
        setBusyExport(true);
        try {
            const all = await fetchAllPages(
                (args) => salesApi.rsoAuditSummary(args),
                { from, to, q: dQ, status: statusFilter },
                { perPage: PAGINATION_PAGE_SIZE },
            );
            if (!all.rows.length) { toast.error('Nothing to export.'); return; }
            const cols = [
                { key: 'sale_date',    label: 'Sale date',  format: (v) => String(v).slice(0, 10) },
                { key: 'invno',        label: 'Bill (INVNO)' },
                { key: 'tagid',        label: 'Tag ID' },
                { key: 'branch_code',  label: 'Showroom' },
                { key: 'first_old_rso', label: 'First / Original RSO' },
                { key: 'last_new_rso', label: 'Latest / Current RSO' },
                { key: 'flips',        label: 'Flip count' },
                { key: 'net_status',   label: 'Status' },
                { key: 'first_detected', label: 'First detected', format: (v) => fmtTime(v) },
                { key: 'last_detected',  label: 'Last detected',  format: (v) => fmtTime(v) },
                { key: 'reviewer_name',  label: 'Reviewed by' },
                { key: 'reviewed_at',    label: 'Reviewed at',    format: (v) => fmtTime(v) },
                { key: 'review_note',    label: 'Review note' },
            ];
            downloadCsv(`sales-rso-audit-summary-${from}-to-${to}.csv`, toCsv(all.rows, cols));
            toast.success(`${all.rows.length} rows downloaded.`);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Export failed.'));
        } finally { setBusyExport(false); }
    };

    const markReviewed = async (r, note = null) => {
        if (!admin) return;
        const key = rowKey(r);
        setBusyRow(key);
        try {
            await salesApi.rsoAuditMarkReviewed({
                sale_date: String(r.sale_date).slice(0, 10),
                invno: r.invno, tagid: r.tagid, note,
            });
            toast.success('Marked reviewed.');
            setNoteFor(null);
            queryClient.invalidateQueries({ queryKey: ['sales', 'rso-audit'] });
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not mark reviewed.'));
        } finally { setBusyRow(null); }
    };

    const unmarkReviewed = async (r) => {
        if (!admin) return;
        const key = rowKey(r);
        setBusyRow(key);
        try {
            await salesApi.rsoAuditUnmarkReviewed({
                sale_date: String(r.sale_date).slice(0, 10),
                invno: r.invno, tagid: r.tagid,
            });
            toast.success('Review removed.');
            queryClient.invalidateQueries({ queryKey: ['sales', 'rso-audit'] });
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not undo review.'));
        } finally { setBusyRow(null); }
    };

    const head = data?.head || {};

    const tableTitle =
        statusFilter === 'active'   ? 'Active changes' :
        statusFilter === 'resolved' ? 'Auto-resolved'  :
        statusFilter === 'reviewed' ? 'Reviewed by admin' :
                                      'All changes';
    const tableSub =
        statusFilter === 'active'   ? 'needs review · one row per (bill, tag)' :
        statusFilter === 'resolved' ? 'no net change · one row per (bill, tag)' :
        statusFilter === 'reviewed' ? 'manually OK’d · one row per (bill, tag)' :
                                      'one row per (bill, tag)';

    return (
        <div className="page sales-page sales-audit-page sdx">

            {/* ── Toolbar: presets · dates · search · refresh · export ── */}
            <AppFilterBar className="sdx-filters" mobileTitle="Audit filters" applyLabel="Show results"
                actions={<><div className="sov-toolbar__end">

                    <AppButton variant="ghost"
                        type="button"
                        className={`sov-iconbtn ${busy ? 'is-busy' : ''}`}
                        onClick={() => load(page)}
                        disabled={busy}
                        aria-label="Reload"
                        title="Reload"
                    >
                        <IconRefresh size={15} />
                    </AppButton>
                    {allowExport && (
                        <AppButton variant="ghost"
                            type="button"
                            className={`sov-iconbtn ${busyExport ? 'is-busy' : ''}`}
                            onClick={exportCsv}
                            disabled={busyExport}
                            aria-label="Download CSV"
                            title="Download CSV"
                        >
                            <IconDownload size={15} />
                        </AppButton>
                    )}
                </div></>}>
<AppDropdown label="Period" value={preset}
                    options={[...PRESETS.map((p) => ({ value: p.key, label: p.label })), { value: 'custom', label: 'Custom' }]}
                    allowClear={false} searchable={false}
                    onChange={(key) => {
                        if (key === 'custom') { setCustomPeriod(true); return; }
                        const selected = PRESETS.find((p) => p.key === key);
                        if (selected) applyPreset(selected);
                    }} />
<div className="sov-toolbar__dates">
                    <AppDatePicker
                         className="sdx-date-field" value={from} max={to}
                        onChange={(value) => { if (value) { setCustomPeriod(true); setFrom(value); } }}
                        label="From date"
                    />
                    <span className="sov-toolbar__arrow" aria-hidden>→</span>
                    <AppDatePicker
                         className="sdx-date-field" value={to} min={from}
                        onChange={(value) => { if (value) { setCustomPeriod(true); setTo(value); } }}
                        label="To date"
                    />
                </div>
<span className="sov-search">
                        <AppInput layout="inline"
                            value={q}
                            onChange={(_value, e) => setQ(e.target.value)}
                            placeholder="Bill #, tag ID or RSO…"
                            aria-label="Search bill, tag or RSO"
                        />
                        {q && (
                            <AppButton variant="ghost" type="button" className="sov-search__clear" onClick={() => setQ('')} aria-label="Clear search">
                                <IconX size={12} />
                            </AppButton>
                        )}
                    </span>
            </AppFilterBar>

            {/* Summary controls stay hidden until real data exists so counts
               never flash fake zeros during the first request. */}
            {data && (
            <>
            {/* ── Status filter chips ── */}
            <div className="sdx-chiprow" role="group" aria-label="Status filter">
                {STATUS_FILTERS.map((f) => (
                    <AppButton variant="ghost"
                        key={f.key}
                        type="button"
                        className={`sov-chip ${statusFilter === f.key ? 'is-on' : ''}`}
                        aria-pressed={statusFilter === f.key}
                        onClick={() => setStatusFilter(f.key)}
                    >
                        {f.label}
                        <span className="sdx-chipcount">{fmtN(head[f.countKey])}</span>
                    </AppButton>
                ))}
            </div>

            {/* ── Headline KPI strip ── */}
            <div className="sov-kpis">
                <KpiCard
                    accent="indigo"
                    icon={<IconReports size={16} />}
                    label="Bills With Changes"
                    value={fmtN(head.total_groups)}
                    sub="Unique (bill, tag) groups in range"
                />
                <KpiCard
                    accent="rose"
                    icon={<IconShield size={16} />}
                    label="Active · Needs Attention"
                    value={fmtN(head.active_count)}
                    sub="RSO actually changed, not yet reviewed"
                />
                <KpiCard
                    accent="emerald"
                    icon={<IconCheck size={16} />}
                    label="Resolved · Auto"
                    value={fmtN(head.resolved_count)}
                    sub="Flip got reverted — net change zero"
                />
                <KpiCard
                    accent="blue"
                    icon={<IconClock size={16} />}
                    label="Reviewed By Admin"
                    value={fmtN(head.reviewed_count)}
                    sub="Manually checked and noted"
                />
            </div>
            </>
            )}

            {/* ── Audit table ── */}
            <Section
                id="sa-table"
                title={tableTitle}
                sub={tableSub}
                footer={(
                    <AppPagination
                        page={data ? data.page : page}
                        pageCount={data ? data.pages : 0}
                        totalRecords={data ? data.total : 0}
                        onChange={handlePage}
                        loading={busy}
                        ariaControls="sa-table-region"
                        ariaLabel="Sales audit pagination"
                    />
                )}
            >
                <div id="sa-table-region" className="sdx-stack" aria-busy={busy || undefined}>
                    {auditQuery.backgroundError && <div className="sdx-meta" role="status">Audit refresh failed. Showing the last loaded page; use Refresh to retry.</div>}
                    {!data && busy && (
                        <BrandLoader label="Loading audit log…" className="sov-pageloader" />
                    )}
                    {!data && !busy && (
                        <div className="sov-empty" role="alert">
                            <p>{auditQuery.error || 'Audit log unavailable. Check your connection, then try again.'}</p>
                            <AppButton variant="secondary" size="sm" loading={busy} onClick={load}>
                                Try again
                            </AppButton>
                        </div>
                    )}
                    {data && (
                    <>
                        <div className="sdx-meta">
                            <span><strong>{fmtN(data.total)}</strong> groups</span>
                            {dQ && <span>matching "{dQ}"</span>}
                            <span>showing {data.rows?.length || 0} on this page</span>
                        </div>
                        <div className={`sdx-tablewrap ${busy ? 'is-busy' : ''}`}>
                            <table className="data-table">
                                <thead>
                                    <tr>
                                        <th>Sale date</th>
                                        <th>Bill</th>
                                        <th className="hide-md">Tag</th>
                                        <th>Showroom</th>
                                        <th>Original RSO</th>
                                        <th aria-hidden></th>
                                        <th>Current RSO</th>
                                        <th className="num hide-md">Flips</th>
                                        <th>Status</th>
                                        <th>Action</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {(data.rows || []).map((r) => {
                                        const key = rowKey(r);
                                        const isExpanded = !!expanded[key];
                                        const showNoteInput = noteFor?.key === key;
                                        return (
                                            <Fragment key={key}>
                                                <tr className="sdx-mainrow">
                                                    <td>{prettyDate(String(r.sale_date).slice(0, 10))}</td>
                                                    <td><strong>{r.invno}</strong></td>
                                                    <td className="hide-md">{r.tagid}</td>
                                                    <td><span className="sov-code">{r.branch_code || '—'}</span></td>
                                                    <td><RsoCell raw={r.first_old_rso} tone="sdx-old" /></td>
                                                    <td className="sdx-arrow" aria-hidden>→</td>
                                                    <td><RsoCell raw={r.last_new_rso} tone="sdx-new" /></td>
                                                    <td className="num hide-md">{r.flips}</td>
                                                    <td><StatusPill status={r.net_status} /></td>
                                                    <td>
                                                        <div className="sdx-btnrow">
                                                            <AppButton variant="ghost"
                                                                type="button"
                                                                className="sdx-btn"
                                                                onClick={() => toggleDetail(r)}
                                                            >
                                                                {isExpanded ? 'Hide' : 'Detail'}
                                                            </AppButton>
                                                            {admin && r.net_status !== 'reviewed' && (
                                                                <AppButton variant="ghost"
                                                                    type="button"
                                                                    className="sdx-btn sdx-btn--ok"
                                                                    disabled={busyRow === key}
                                                                    onClick={() => setNoteFor({ key, note: '' })}
                                                                >
                                                                    <IconCheck size={11} /> Mark Reviewed
                                                                </AppButton>
                                                            )}
                                                            {admin && r.net_status === 'reviewed' && (
                                                                <AppButton variant="ghost"
                                                                    type="button"
                                                                    className="sdx-btn"
                                                                    disabled={busyRow === key}
                                                                    onClick={() => unmarkReviewed(r)}
                                                                >
                                                                    <IconX size={11} /> Undo review
                                                                </AppButton>
                                                            )}
                                                        </div>
                                                    </td>
                                                </tr>
                                                {showNoteInput && (
                                                    <tr className="sdx-noterow">
                                                        <td colSpan={10}>
                                                            <div className="sdx-noteform">
                                                                <span>Reason / note (optional):</span>
                                                                <AppInput layout="inline"
                                                                    type="text" aria-label="Review note (optional)"
                                                                    value={noteFor.note}
                                                                    onChange={(_value, e) => setNoteFor({ ...noteFor, note: e.target.value })}
                                                                    placeholder="e.g. Manager approved transfer to Avinash"
                                                                    autoFocus
                                                                />
                                                                <AppButton variant="ghost"
                                                                    type="button"
                                                                    className="sdx-btn sdx-btn--ok"
                                                                    disabled={busyRow === key}
                                                                    onClick={() => markReviewed(r, noteFor.note || null)}
                                                                >
                                                                    {busyRow === key ? 'Saving…' : 'Save review'}
                                                                </AppButton>
                                                                <AppButton variant="ghost"
                                                                    type="button"
                                                                    className="sdx-btn"
                                                                    onClick={() => setNoteFor(null)}
                                                                >
                                                                    Cancel
                                                                </AppButton>
                                                            </div>
                                                        </td>
                                                    </tr>
                                                )}
                                                {isExpanded && (
                                                    <tr className="sdx-detailrow">
                                                        <td colSpan={10}>
                                                            <div className="sdx-detail">
                                                                <div><strong>First detected:</strong> {fmtTime(r.first_detected)}</div>
                                                                <div><strong>Last detected:</strong> {fmtTime(r.last_detected)}</div>
                                                                <div><strong>Total flips:</strong> {r.flips}</div>
                                                                {/* Section-level load → skeleton (the page's single
                                                                   Brand loader must never get a sibling). */}
                                                                {detailBusy[key] && <BarListSkeleton rows={2} />}
                                                                {detailError[key] && <div className="rso-audit-error">{detailError[key]}</div>}
                                                                {!detailBusy[key] && !detailError[key] && (
                                                                    <div className="rso-audit-timeline">
                                                                        {(detailRows[key] || []).slice().reverse().map((d, i) => (
                                                                            <div className="rso-audit-step" key={d.id || `${key}-${i}`}>
                                                                                <div className="rso-audit-step-index">{i + 1}</div>
                                                                                <div className="rso-audit-step-body">
                                                                                    <div className="rso-audit-step-top">
                                                                                        <strong>{fmtTime(d.detected_at)}</strong>
                                                                                        <span>{prettyDate(String(d.sale_date).slice(0, 10))}</span>
                                                                                    </div>
                                                                                    <div className="rso-audit-change">
                                                                                        <RsoCell raw={d.old_rso} tone="is-old" />
                                                                                        <span>to</span>
                                                                                        <RsoCell raw={d.new_rso} tone="is-new" />
                                                                                        <small>{d.branch_code || r.branch_code || '-'}</small>
                                                                                    </div>
                                                                                </div>
                                                                            </div>
                                                                        ))}
                                                                        {!(detailRows[key] || []).length && (
                                                                            <div className="rso-audit-loading">No timeline rows found for this bill/tag.</div>
                                                                        )}
                                                                    </div>
                                                                )}
                                                                {r.reviewed_at && (
                                                                    <>
                                                                        <div>
                                                                            <strong>Reviewed by:</strong> {r.reviewer_name || '—'} at {fmtTime(r.reviewed_at)}
                                                                        </div>
                                                                        {r.review_note && <div><strong>Note:</strong> {r.review_note}</div>}
                                                                    </>
                                                                )}
                                                            </div>
                                                        </td>
                                                    </tr>
                                                )}
                                            </Fragment>
                                        );
                                    })}
                                    {(!data.rows || data.rows.length === 0) && (
                                        <tr><td colSpan={10} className="sov-empty">
                                            {statusFilter === 'active'
                                                ? 'No active RSO changes in this range.'
                                                : 'No rows in this view.'}
                                        </td></tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </>
                    )}
                </div>
            </Section>
        </div>
    );
};

export default SalesAudit;
