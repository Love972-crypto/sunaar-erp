/* Sales Overview — the MD's console.
 *
 * Answers, in order: TOTAL kitna hua (vs last month / last year),
 * category ratio, SHOWROOM-wise (code-keyed), RSO performance
 * (emp_code-keyed), VENDOR contribution and daily sales for any range.
 *
 * Data: /sales/pulse (comparisons) + /sales/insights (totals, categories,
 * daily trend) + /sales/showrooms-range (code-keyed, cat mix) +
 * /sales/vendors + /sales/rsos (emp_code, cat mix, current branch).
 * All endpoints are branch-scoped server-side for non-admin roles.
 *
 * UI contract (owner mandate): compact toolbar (no space-hogging picker),
 * shared KpiCard only, every section collapsible, paginated lists, no
 * stray divider lines — rhythm comes from card gaps + consistent padding.
 * Styles: styles/sales-dashboard.css (.sales-overview-page scope).
 */

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { salesApi } from '../../api/sales.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { compactN, compactRs, fullRs, fullN, formatPct, prettyDate } from '../../utils/numberFormat.js';
import { withoutAdminRso } from '../../utils/rso.js';
import { AppButton, AppDataTable, AppDatePicker, AppDropdown, AppFilterBar, AppPagination, AppSearchBar,
    KpiCard, PageContainer, ResponsiveGrid, SectionCard as Section } from '../../components/shared/index.js';
import { CAT_COLOR, SalesCategoryMixValues } from '../../components/sales/SalesCadenceParts.jsx';
import { dailyCalendarRows, SalesDailyShowrooms } from './components/SalesDailyShowrooms.jsx';
import { AsyncContentRegion } from '../../components/ui/AsyncContentRegion.jsx';
import { useClientPager } from '../../components/shared/useClientPager.js';
import { IconRefresh } from '../../components/ui/Icons.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import '../../styles/sales-dashboard.css';

const canonicalCategory = (slug) => slug === 'diamond' ? 'diamond-jewellery' : slug === 'other' ? 'others' : slug;
const hasNumber = (value) => (typeof value === 'number' || typeof value === 'string')
    && String(value).trim() !== '' && Number.isFinite(Number(value));
const amount = (value) => hasNumber(value) ? compactRs(value) : 'No data';
const exactAmount = (value) => hasNumber(value) ? fullRs(value) : 'No data';
const count = (value, digits = 0) => hasNumber(value) ? fullN(value, digits) : 'No data';
const percentage = (value) => hasNumber(value) ? Number(value) === 0 ? '0%' : formatPct(value) : '—';

/* ─── Date helpers ──────────────────────────────────────────────────── */
const ymd = (d) => {
    const x = new Date(d);
    return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};
const todayYMD     = () => ymd(new Date());
const firstOfMonth = () => { const d = new Date(); d.setDate(1); return ymd(d); };
const lastMonthRange = () => {
    const d = new Date(); d.setDate(1); d.setDate(0);          // last day of prev month
    const to = ymd(d); d.setDate(1);
    return { from: ymd(d), to };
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

/* ─── Tiny shared pieces (page-local) ───────────────────────────────── */

const SalesMetric = ({ loaded, loading, label, value, title, sub, deltas = [] }) => (
    <AsyncContentRegion busy={loading && !loaded} ready={loaded || !loading}
        minHeight="var(--sales-metric-min-height)" className="sales-overview__metric"
        skeleton={<KpiCard accent="neutral" label={label}
            value={<span className="sk-cell sales-overview__skeleton-value" />}
            sub={<span className="sk-cell sales-overview__skeleton-copy" />} aria-hidden="true" />}>
        <KpiCard accent="neutral" label={label} value={loaded ? value : '—'}
            title={loaded ? title : 'Unavailable'} sub={loaded ? sub : 'Unavailable'}
            deltas={loaded ? deltas.filter((delta) => hasNumber(delta.value)) : []} />
    </AsyncContentRegion>
);

/* Section + AppPagination are shared so every operational register keeps
   the same attached footer and fixed page contract. */

/* ─── Page ──────────────────────────────────────────────────────────── */

export const SalesDashboard = () => {
    usePageHeaderSet({
        label: 'Sales',
        title: 'Sales Overview',
        tag: 'Total, showroom-wise, vendor contribution and RSO performance for any range.',
    });

    const [searchParams, setSearchParams] = useSearchParams();

    /* Dates persist in the URL so Back from a drill page restores them. */
    const [from, setFrom] = useState(searchParams.get('from') || firstOfMonth());
    const [to, setTo]     = useState(searchParams.get('to')   || todayYMD());
    const [customPeriod, setCustomPeriod] = useState(false);
    const preset = customPeriod ? 'custom' : presetFor(from, to);

    /* Showroom filter. Uppercase branch code, '' = all showrooms.
       Seeded from the URL so a shared link and Back-from-a-drill restore it. */
    const [branch, setBranch] = useState((searchParams.get('branch') || '').toUpperCase());

    const [showroomPage, setShowroomPage] = useState(1);
    const [vendPage, setVendPage]         = useState(1);
    const [rsPage, setRsPage]             = useState(1);
    const [rsQ, setRsQ]           = useState('');
    const [rsDQ, setRsDQ]         = useState('');
    const [lastSyncAt, setLastSyncAt] = useState(null);

    useEffect(() => {
        setSearchParams({ from, to, ...(branch ? { branch } : {}) }, { replace: true });
    }, [from, to, branch, setSearchParams]);

    /* Debounce the RSO search into rsDQ (part of the query key below). */
    useEffect(() => { const t = setTimeout(() => setRsDQ(rsQ.trim()), 250); return () => clearTimeout(t); }, [rsQ]);
    /* New date range → paginated lists snap back to page 1. */
    useEffect(() => { setShowroomPage(1); setVendPage(1); setRsPage(1); }, [from, to, branch]);
    useEffect(() => { setRsPage(1); }, [rsDQ]);

    /* ── data (React Query: cached 60s, instant on revisit; stale data
       revalidates in the background). Keys vary by range/page/search so each
       variant caches independently. ── */
    /* `branch` is in EVERY key. Miss one and React Query serves the previous
       showroom's payload from its own cache — no request, no error. */
    const branchCode = branch || undefined;
    const pulseQ = useApiQuery(
        ['sales', 'pulse', { from, to, branch }],
        () => salesApi.pulse({ from, to, branchCode }),
        { refetchInterval: 60_000 },
    );
    const overviewQ = useApiQuery(
        ['sales', 'overview', { from, to, branch }],
        () => salesApi.overview({ from, to, branchCode }),
        { refetchInterval: 60_000 },
    );
    const kittyQ = useApiQuery(
        ['sales', 'kitty-range', { from, to, branch }],
        () => salesApi.kittyRange({ from, to, branchCode }),
        { staleTime: 60_000 },
    );
    const kitty = kittyQ.data;
    const kittySummary = kitty?.summary;
    const kittyLoading = !kitty && (kittyQ.loading || kittyQ.isFetching);
    const pulse = pulseQ.data;
    const overview = overviewQ.data;
    const showroomsQ = useApiQuery(
        ['sales', 'showrooms', { from, to, branch, page: showroomPage, perPage: PAGINATION_PAGE_SIZE }],
        () => salesApi.showroomsByRange({
            from,
            to,
            page: showroomPage,
            perPage: PAGINATION_PAGE_SIZE,
            branchCode,
        }),
        { placeholderData: (prev) => prev, refetchInterval: 60_000 },
    );
    const showrooms = showroomsQ.data;
    const showroomPageCount = Number(showrooms?.total) > 0
        ? Math.ceil(Number(showrooms.total) / (Number(showrooms.perPage) || PAGINATION_PAGE_SIZE)) : 0;
    const busyShowrooms = showroomsQ.isFetching;
    const busyCore = pulseQ.isFetching || overviewQ.isFetching || busyShowrooms;

    const vendorsQ = useApiQuery(
        ['sales', 'vendors', { from, to, branch, page: vendPage, perPage: PAGINATION_PAGE_SIZE }],
        () => salesApi.vendors({ from, to, page: vendPage, perPage: PAGINATION_PAGE_SIZE, sortBy: 'value', branchCode }),
        { placeholderData: (prev) => prev },   // keep current page visible while the next loads
    );
    const vend = vendorsQ.data;
    const busyVend = vendorsQ.isFetching;

    const rsosQ = useApiQuery(
        ['sales', 'rsos', { from, to, branch, page: rsPage, perPage: PAGINATION_PAGE_SIZE, q: rsDQ }],
        () => salesApi.rsos({ from, to, page: rsPage, perPage: PAGINATION_PAGE_SIZE, q: rsDQ, sortBy: 'value', withMix: 1, withBranch: 1, branchCode })
            /* ADMIN (shared counter login) is not an RSO — guard covers any API
               build that hasn't excluded it server-side yet. */
            .then((r) => ({ ...r, rows: withoutAdminRso(r.rows) })),
        { placeholderData: (prev) => prev },
    );
    const rs = rsosQ.data;
    const busyRs = rsosQ.isFetching;

    useEffect(() => {
        if (!showrooms || busyShowrooms) return;
        const validPage = Math.min(
            Math.max(1, Number.parseInt(showrooms.page, 10) || 1),
            Math.max(1, showroomPageCount),
        );
        if (showroomPage !== validPage) setShowroomPage(validPage);
    }, [busyShowrooms, showroomPage, showroomPageCount, showrooms]);
    useEffect(() => {
        if (!vend || busyVend) return;
        const validPage = Math.min(
            Math.max(1, Number.parseInt(vend.page, 10) || 1),
            Math.max(1, Number.parseInt(vend.pages, 10) || 1),
        );
        if (vendPage !== validPage) setVendPage(validPage);
    }, [busyVend, vend, vendPage]);
    useEffect(() => {
        if (!rs || busyRs) return;
        const validPage = Math.min(
            Math.max(1, Number.parseInt(rs.page, 10) || 1),
            Math.max(1, Number.parseInt(rs.pages, 10) || 1),
        );
        if (rsPage !== validPage) setRsPage(validPage);
    }, [busyRs, rs, rsPage]);

    /* Last refreshed = when the core data last updated. */
    useEffect(() => { if (overview) setLastSyncAt(new Date()); }, [overview]);

    const refreshAll = () => { pulseQ.refetch(); overviewQ.refetch(); showroomsQ.refetch(); vendorsQ.refetch(); rsosQ.refetch(); kittyQ.refetch(); };

    const applyPreset = (p) => { const r = p.range(); setFrom(r.from); setTo(r.to); setCustomPeriod(false); };

    /* ── derived ── */
    const totals = overview?.totals;
    const g      = pulse?.growth;

    /* Showroom picker options come from overview.branches, which the API
       builds from core.v_active_branches — the master roster, not from
       transaction data. So a showroom that has not sold yet still appears,
       a newly registered one appears the moment it is added, and nothing
       here is hardcoded. The list stays complete while one is selected. */
    const showroomOptions = useMemo(() => [
        { value: '', label: 'All showrooms' },
        ...(overview?.branches || [])
            .filter((b) => b.code && b.code !== '—')
            .map((b) => ({
                value: String(b.code).toUpperCase(),
                label: b.name ? `${b.code} · ${b.name}` : b.code,
            })),
    ], [overview?.branches]);

    /* ROSTER GAP (AGENTS.md rule 27/31: never drop, fail loud). The showroom
       table below is SERVER-paginated, so roster-only rows cannot be merged in
       client-side without corrupting `total` and the page boundaries — that
       needs the endpoint to left-join the roster. Until then, name the gap
       explicitly instead of letting a showroom disappear silently: these are
       roster showrooms that were trading in this window but returned no sales
       row. Registered-but-not-yet-open showrooms (`activeSince` null) are a
       valid third state and are NOT counted here. */
    const rosterSilent = useMemo(() => (overview?.branches || [])
        .filter((b) => b.code && b.code !== '—' && b.activeSince && !b.traded)
        .map((b) => b.code), [overview?.branches]);

    const branchRow   = (overview?.branches || []).find((b) => b.code === branch) || null;
    const branchLabel = branchRow ? (branchRow.name ? `${branch} · ${branchRow.name}` : branch) : branch;

    /* A selected showroom with zero sales is one of two very different
       things, and the roster tells us which. */
    const branchNotOpenYet = !!(branch && branchRow && !branchRow.activeSince);
    const branchNoSales    = !!(branch && branchRow && branchRow.activeSince && !branchRow.traded);

    /* Growth pills: the API nulls these out and sets basis='new-showroom'
       when the comparison window predates the showroom, so a branch that
       opened mid-window never renders a +209,401% arrow. */
    const momNew = g?.momBasis === 'new-showroom';
    const yoyNew = g?.yoyBasis === 'new-showroom';

    const avgTicketMoM = useMemo(() => {
        /* Same new-showroom guard as the value/pieces/bills deltas — this
           one is computed client-side, so it needs the check explicitly or
           it would be the last place a degenerate base still shows up. */
        if (pulse?.growth?.momBasis === 'new-showroom') return null;
        const a = pulse?.thisMtd?.totals?.avgTicket, b = pulse?.lmMtd?.totals?.avgTicket;
        if (!a || !b) return null;
        return ((a - b) / b) * 100;
    }, [pulse]);

    const catRows = useMemo(() => (overview?.categories || []).map((c) => ({
        ...c,
        meta: c.slug === 'diamond'
            ? hasNumber(c.dmdCarat) ? `${count(c.dmdCarat, 1)} ct` : 'No data'
            : hasNumber(c.netWeight) ? `${count(c.netWeight)} g` : 'No data',
    })), [overview]);

    /* TOTAL footer for the showroom grid (owner mandate: decision numbers
       carry a TOTAL row). Mix aggregates by_category across showrooms. */
    const showroomTotals = useMemo(() => {
        const rows = showrooms?.rows;
        if (!rows?.length) return null;
        const sum = (k) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
        const value = sum('value'), pieces = sum('pieces'), bills = sum('bills');
        const byCat = {};
        rows.forEach((r) => (r.by_category || []).forEach((m) => {
            byCat[m.slug] = (byCat[m.slug] || 0) + (Number(m.value) || 0);
        }));
        const mix = Object.entries(byCat).map(([slug, v]) => ({
            slug, value: v, pct: value ? +((v / value) * 100).toFixed(1) : 0,
        }));
        return { value, pieces, bills, avgTicket: bills ? value / bills : 0, mix };
    }, [showrooms]);
    const dailyRows = useMemo(() => dailyCalendarRows(from, to, overview?.dailyTrend), [from, to, overview?.dailyTrend]);
    const dailyPager = useClientPager(dailyRows);
    const [expandedDays, setExpandedDays] = useState(new Set());
    useEffect(() => { dailyPager.setPage(1); setExpandedDays(new Set()); }, [from, to, branch, dailyPager.setPage]);

    const branchHref = (code) => `/sales/branch/${encodeURIComponent(code)}?from=${from}&to=${to}`;
    const rsoHref = (row) => {
        const slug = row.emp_code ? `${row.name}-${row.emp_code}` : row.name;
        return `/sales/rso/${encodeURIComponent(slug)}?from=${from}&to=${to}`;
    };

    const rangeLabel = `${prettyDate(from)} → ${prettyDate(to)}`;

    const overviewLoading = !overview && (overviewQ.loading || overviewQ.isFetching);
    const pulseLoading = !pulse && (pulseQ.loading || pulseQ.isFetching);
    const overviewUnavailable = !overview && !overviewLoading;
    const pulseUnavailable = !pulse && !pulseLoading;
    const refreshing = busyCore || busyVend || busyRs || kittyQ.isFetching;
    const responseRange = overview?.range?.from && overview?.range?.to
        ? `${prettyDate(overview.range.from)} – ${prettyDate(overview.range.to)}` : rangeLabel;
    const resetFilters = () => { applyPreset(PRESETS.find((p) => p.key === 'mtd')); setBranch(''); };
    const activeFilters = [
        ...(preset !== 'mtd' ? [{ key: 'period', label: rangeLabel,
            onRemove: () => applyPreset(PRESETS.find((p) => p.key === 'mtd')) }] : []),
        ...(branch ? [{ key: 'showroom', label: branchLabel, onRemove: () => setBranch('') }] : []),
    ];
    const periodDetails = (period, isNew, comparable) => {
        if (!period) return 'Comparison unavailable';
        const periodLabel = period.window?.from && period.window?.to
            ? `${prettyDate(period.window.from)} – ${prettyDate(period.window.to)}` : 'Period unavailable';
        const detail = comparable?.branchCount > 0 && comparable.basis !== 'new-showroom'
            && hasNumber(comparable.growth?.value)
            ? `Like-for-like ${percentage(comparable.growth.value)} (${comparable.branchCount} showroom${comparable.branchCount === 1 ? '' : 's'})`
            : isNew ? 'No comparable period — showroom opened later'
                : `${count(period.totals?.bills)} bills · ${count(period.totals?.pieces)} pcs`;
        return <>{periodLabel}<br />{detail}</>;
    };
    const moneyCell = (value) => <span className="sales-overview__number" title={exactAmount(value)}>{amount(value)}</span>;
    const numberCell = (value) => <span className="sales-overview__number" title={count(value)}>{hasNumber(value) ? compactN(value) : 'No data'}</span>;
    const percentCell = (value) => <span className="sales-overview__number">{percentage(value)}</span>;
    const mixCell = (values) => <span className="sales-overview__mix">
        {values?.length ? <SalesCategoryMixValues byCategory={values} /> : <span className="sales-overview__muted">No data</span>}
    </span>;
    const showroomIdentity = (row) => <AppButton to={branchHref(row.branch_code)} variant="ghost"
        className="sales-overview__identity" title={`Open ${row.branch_name || row.branch_code}`}
        aria-label={`Sales details for ${row.branch_name || row.branch_code} (${row.branch_code})`}>
        <span className="sales-overview__code">{row.branch_code}</span>
        <span className="sales-overview__name">{row.branch_name || row.branch_code}</span>
    </AppButton>;
    const rsoIdentity = (row) => <AppButton to={rsoHref(row)} variant="ghost"
        className="sales-overview__identity" title={`Open ${row.name}`}
        aria-label={`Sales details for ${row.name}${row.emp_code ? ` (${row.emp_code})` : ''}`}>
        <span className="sales-overview__code">{row.emp_code || '—'}</span>
        <span className="sales-overview__name">{row.name}</span>
    </AppButton>;
    const vendorIdentity = (row) => <span className="sales-overview__identity">
        <span className="sales-overview__code">{(vend.page - 1) * vend.perPage + vend.rows.indexOf(row) + 1}</span>
        <span className="sales-overview__name" title={row.name}>{row.name}</span>
    </span>;
    const currentShowroom = (row) => row.currentBranch?.code
        ? <span className="sales-overview__code" title={row.currentBranch.name}>{row.currentBranch.code}</span>
        : <span className="sales-overview__muted">—</span>;
    const vendorWeight = (row) => <span className="sales-overview__number">
        {row.dmdCarat > 0 ? `${count(row.dmdCarat, 1)} ct` : hasNumber(row.netWeight) ? `${count(row.netWeight)} g` : 'No data'}
    </span>;
    const showroomColumns = [
        { key: 'showroom', header: 'Showroom', render: showroomIdentity },
        { key: 'value', header: 'Sale', align: 'right', render: (row) => moneyCell(row.value) },
        { key: 'ratio_pct', header: 'Share', align: 'right', render: (row) => percentCell(row.ratio_pct) },
        { key: 'pieces', header: 'Pieces', align: 'right', render: (row) => numberCell(row.pieces) },
        { key: 'bills', header: 'Bills', align: 'right', render: (row) => numberCell(row.bills) },
        { key: 'avg_ticket', header: 'Avg ticket', align: 'right', render: (row) => moneyCell(row.avg_ticket) },
        { key: 'by_category', header: 'Category mix', render: (row) => mixCell(row.by_category) },
    ];
    const rsoColumns = [
        { key: 'rso', header: 'RSO', render: rsoIdentity },
        { key: 'currentBranch', header: 'Showroom in range', render: currentShowroom },
        { key: 'value', header: 'Sale', align: 'right', render: (row) => moneyCell(row.value) },
        { key: 'pct', header: 'Share', align: 'right', render: (row) => percentCell(row.pct) },
        { key: 'bills', header: 'Bills', align: 'right', render: (row) => numberCell(row.bills) },
        { key: 'avgTicket', header: 'Avg ticket', align: 'right', render: (row) => moneyCell(row.avgTicket) },
        { key: 'byCategory', header: 'Category mix', render: (row) => mixCell(row.byCategory) },
    ];
    const vendorColumns = [
        { key: 'vendor', header: 'Vendor', render: vendorIdentity },
        { key: 'value', header: 'Sale', align: 'right', render: (row) => moneyCell(row.value) },
        { key: 'pct', header: 'Share', align: 'right', render: (row) => percentCell(row.pct) },
        { key: 'pieces', header: 'Pieces', align: 'right', render: (row) => numberCell(row.pieces) },
        { key: 'bills', header: 'Bills', align: 'right', render: (row) => numberCell(row.bills) },
        { key: 'weight', header: 'Weight', align: 'right', render: vendorWeight },
    ];
    const dailyColumns = [
        { key: 'date', header: 'Date', render: (row) => prettyDate(row.date) },
        { key: 'value', header: 'Sale', align: 'right', render: (row) => moneyCell(row.value) },
        { key: 'bills', header: 'Bills', align: 'right', render: (row) => numberCell(row.bills) },
        { key: 'pieces', header: 'Pieces', align: 'right', render: (row) => numberCell(row.pieces) },
    ];
    const backgroundNotice = (query, data, label) => query.backgroundError && data
        ? <div className="sales-overview__source-note" role="status">
            <span>{label} could not refresh. Showing the previous result.</span>
            <AppButton variant="ghost" loading={query.isFetching} onClick={query.refetch}>Retry {label.toLowerCase()}</AppButton>
        </div>
        : query.isFetching && data ? <p className="sales-overview__source-note" role="status">Updating {label.toLowerCase()} results. Previous values remain visible.</p> : null;
    const showroomEmptyMessage = branchNotOpenYet
        ? `${branchLabel} is registered but has not started trading yet.`
        : branchNoSales || branch ? `No sales for ${branchLabel} in this range. Change the period or showroom filter.`
            : 'No showroom sales in this range. Change the period to check another window.';

    return (
        <PageContainer as="section" className="sales-overview-page">
            <div className="sales-overview__context">
                <div>
                    <h2>Sales Overview</h2>
                    <p>{branch ? branchLabel : 'All visible showrooms'} · {rangeLabel}</p>
                </div>
                {lastSyncAt && <span className="sales-overview__muted" title="When the overview result last updated">
                    Report refreshed {lastSyncAt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                </span>}
            </div>
            <AppFilterBar className="sales-overview__filters" mobileTitle="Sales filters" applyLabel="Show results"
                onReset={resetFilters} activeFilters={activeFilters}
                actions={<AppButton variant="secondary" icon={<IconRefresh />} loading={refreshing} onClick={refreshAll}>
                    {refreshing ? 'Refreshing…' : 'Refresh'}
                </AppButton>}>
                <AppDropdown className="sales-overview__filter-field" label="Period" value={preset}
                    options={[...PRESETS.map((p) => ({ value: p.key, label: p.label })), { value: 'custom', label: 'Custom' }]}
                    allowClear={false} searchable={false}
                    onChange={(key) => {
                        if (key === 'custom') setCustomPeriod(true);
                        else { const selected = PRESETS.find((p) => p.key === key); if (selected) applyPreset(selected); }
                    }} />
                <AppDatePicker className="sales-overview__filter-field" label="From date" value={from} max={to}
                    onChange={(value) => { if (value) { setFrom(value); setCustomPeriod(true); } }} />
                <AppDatePicker className="sales-overview__filter-field" label="To date" value={to} min={from} max={todayYMD()}
                    onChange={(value) => { if (value) { setTo(value); setCustomPeriod(true); } }} />
                <AppDropdown className="sales-overview__filter-field" label="Showroom" value={branch}
                    onChange={setBranch} options={showroomOptions} allowClear={false} searchable
                    loading={overviewLoading} disabled={overviewLoading}
                    placeholder="All showrooms" />
            </AppFilterBar>

            <section aria-label="Sales summary">
                <ResponsiveGrid mobile={2} tablet={2} desktop={4} className="sales-overview__kpis">
                    <SalesMetric loaded={!!overview} loading={overviewLoading} label="Total Sale"
                        value={amount(totals?.value)} title={exactAmount(totals?.value)}
                        sub={<>{responseRange}<br />Jewellery sales</>} />
                    <SalesMetric loaded={!!kitty} loading={kittyLoading} label="Kitty"
                        value={<>{kittySummary?.complete === false && hasNumber(kittySummary?.value)
                            && <span className="sales-overview__available">Available </span>}{amount(kittySummary?.value)}</>}
                        title={`Gross new Kitty: ${exactAmount(kittySummary?.value)}`}
                        sub={<>{kitty?.range ? `${prettyDate(kitty.range.from)} – ${prettyDate(kitty.range.to)}` : rangeLabel}<br />
                            {count(kittySummary?.accounts)} new accounts
                            {kittySummary && !kittySummary.complete && <><br />{count(kittySummary.coveredShowrooms)} of {count(kittySummary.eligibleShowrooms)} showrooms covered</>}
                        </>} />
                    <SalesMetric loaded={!!overview} loading={overviewLoading} label="Bills"
                        value={hasNumber(totals?.bills) ? compactN(totals.bills) : 'No data'} title={count(totals?.bills)}
                        sub={`${count(totals?.pieces)} pieces · Sales period`} />
                    <SalesMetric loaded={!!overview} loading={overviewLoading} label="Avg Bill Value"
                        value={amount(totals?.avgTicket)} title={exactAmount(totals?.avgTicket)}
                        sub={<>Per bill · Sales period{avgTicketMoM != null && <><br />{percentage(avgTicketMoM)} vs LM</>}</>} />
                </ResponsiveGrid>
                <ResponsiveGrid mobile={2} tablet={2} desktop={2} className="sales-overview__comparisons" aria-label="Sales period comparisons">
                    <SalesMetric loaded={!!pulse} loading={pulseLoading} label="Last Month · same dates"
                        value={momNew ? 'Not comparable' : amount(pulse?.lmMtd?.totals?.value)}
                        title={momNew ? 'No comparable period — showroom opened later' : exactAmount(pulse?.lmMtd?.totals?.value)}
                        sub={periodDetails(pulse?.lmMtd, momNew, pulse?.comparable?.mom)}
                        deltas={momNew ? [] : [{ value: g?.mom?.value, label: 'Current vs LM' }]} />
                    <SalesMetric loaded={!!pulse} loading={pulseLoading} label="Last Year · same dates"
                        value={yoyNew ? 'Not comparable' : amount(pulse?.lyMtd?.totals?.value)}
                        title={yoyNew ? 'No comparable period — showroom opened later' : exactAmount(pulse?.lyMtd?.totals?.value)}
                        sub={periodDetails(pulse?.lyMtd, yoyNew, pulse?.comparable?.yoy)}
                        deltas={yoyNew ? [] : [{ value: g?.yoy?.value, label: 'Current vs LY' }]} />
                </ResponsiveGrid>
                <div className="sales-overview__source-note">
                    <span>{overview ? `Sales period: ${responseRange}.` : 'Sales period unavailable.'} Headline comparisons use all visible sales; like-for-like compares common showrooms.</span>
                </div>
                <div className="sales-overview__source-note" role="status">
                    <span>Kitty is gross new value (₹), shown as a separate sales head. {kitty?.scope?.label ? `${kitty.scope.label}. ` : ''}
                        {kittySummary?.complete === false && (hasNumber(kittySummary.value)
                            ? 'Available Kitty is a partial amount; some showroom data is missing.' : 'No Kitty data is available for this period.')}
                        {kittyQ.error ? 'Kitty could not be loaded.' : ''}</span>
                    {(kittyQ.error || (kittySummary && !kittySummary.complete)) && <AppButton variant="ghost"
                        onClick={kittyQ.refetch} loading={kittyQ.isFetching}>Retry Kitty</AppButton>}
                </div>
                {backgroundNotice(overviewQ, overview, 'Overview')}
                {backgroundNotice(pulseQ, pulse, 'Comparisons')}
                {backgroundNotice(kittyQ, kitty, 'Kitty')}
                {overviewUnavailable && <div className="sales-overview__state" role="alert">
                    <span>Sales overview could not be loaded. Retry to load the current totals and categories.</span>
                    <AppButton variant="secondary" onClick={overviewQ.refetch} loading={overviewQ.isFetching}>Retry overview</AppButton>
                </div>}
                {pulseUnavailable && <div className="sales-overview__state" role="alert">
                    <span>Comparisons could not be loaded. Retry to load the previous periods.</span>
                    <AppButton variant="secondary" onClick={pulseQ.refetch} loading={pulseQ.isFetching}>Retry comparisons</AppButton>
                </div>}
                <div className="sales-overview__data-details">
                    <Section id="sales-overview-data-details" title="Data details" defaultOpen={false}>
                        {overview && <p>{count(totals?.rsos)} RSOs · {branch ? branchLabel
                            : `${count(totals?.showroomsTrading ?? totals?.branches)} of ${count(totals?.showrooms ?? totals?.branches)} showrooms traded`} · {responseRange}</p>}
                        <p>Sale, bills, pieces and average bill value use the selected sales period. Kitty is gross new value (₹), shown separately from jewellery sales.</p>
                        <p>Previous-period values include all reported sales. Like-for-like growth uses only common showrooms; newly opened showrooms may have no comparable period.</p>
                    </Section>
                </div>
            </section>

            <Section id="sales-overview-categories" title="Category Mix" sub={responseRange}>
                <AsyncContentRegion busy={overviewLoading} ready={!!overview || !overviewLoading}
                    minHeight="calc(var(--control-height-md) * 4)" className="sales-overview__categories"
                    skeleton={<ResponsiveGrid mobile={1} tablet={2} desktop={4} className="sales-overview__category-grid">
                        {Array.from({ length: 4 }, (_, index) => <div key={index} className="sales-overview__category-card" aria-hidden="true">
                            <span className="sk-cell sales-overview__skeleton-copy" /><span className="sk-cell sales-overview__skeleton-value" />
                        </div>)}
                    </ResponsiveGrid>}>
                    {overview ? catRows.length ? <ResponsiveGrid mobile={1} tablet={2} desktop={4} className="sales-overview__category-grid">
                        {catRows.map((category) => <article key={category.slug} className="sales-overview__category-card">
                            <div className="sales-overview__category-heading">
                                <span className="sales-overview__category-dot" style={{ backgroundColor: CAT_COLOR(canonicalCategory(category.slug)) }} aria-hidden="true" />
                                <h3>{category.label}</h3>
                            </div>
                            <div className="sales-overview__category-summary">
                                <strong className="sales-overview__category-value" title={exactAmount(category.value)}>{amount(category.value)}</strong>
                                <span className="sales-overview__category-share">{percentage(category.pct)}<span> of sale</span></span>
                            </div>
                            <dl className="sales-overview__category-details">
                                <div><dt>Pieces</dt><dd>{numberCell(category.pieces)}</dd></div>
                                <div><dt>Weight</dt><dd>{category.meta}</dd></div>
                            </dl>
                        </article>)}
                    </ResponsiveGrid> : <p className="sales-overview__muted">No category sales in this range. Change the period or showroom filter to check another window.</p>
                        : <p className="sales-overview__muted">Category sales unavailable. Retry the overview above.</p>}
                </AsyncContentRegion>
            </Section>

            <Section id="sales-overview-showrooms" title="Showroom Performance"
                sub={branch ? `${branchLabel} · ${rangeLabel}` : `${count(showrooms?.total)} showrooms with sales records · ${rangeLabel}`}
                footer={<AppPagination page={showrooms?.page ?? showroomPage} pageCount={showroomPageCount}
                    totalRecords={showrooms?.total ?? 0} onChange={setShowroomPage} loading={busyShowrooms}
                    ariaControls="sales-overview-showrooms-table" ariaLabel="Showroom performance pagination" />}>
                <p className="sales-overview__source-note">Share is of accessible network sales. This report lists showrooms with sales records in the range.</p>
                {!branch && rosterSilent.length > 0 && (
                    <p className="sales-overview__source-note" role="status">
                        {count(rosterSilent.length)} trading showroom{rosterSilent.length === 1 ? '' : 's'} returned
                        no sales row for this range and {rosterSilent.length === 1 ? 'is' : 'are'} therefore not
                        listed above: {rosterSilent.join(', ')}. Treat as no data, not zero sales.
                    </p>
                )}
                {backgroundNotice(showroomsQ, showrooms, 'Showrooms')}
                <div id="sales-overview-showrooms-table">
                    <AppDataTable className="sales-overview__table sales-overview__table--showrooms"
                        columns={showroomColumns} rows={showrooms?.rows || []} getRowId={(row) => row.branch_code}
                        caption={`Showroom performance for ${rangeLabel}`} loading={showroomsQ.loading && !showrooms}
                        refreshing={busyShowrooms && !!showrooms}
                        error={showroomsQ.error ? 'Showroom sales could not be loaded. Retry or contact your administrator if this continues.' : null}
                        onRetry={showroomsQ.refetch} retryLabel="Retry showrooms"
                        emptyTitle="No showroom sales in this range" emptyMessage={showroomEmptyMessage}
                        mobileCard={(row) => ({ title: showroomIdentity(row), fields: [
                            { key: 'value', label: 'Sale', value: moneyCell(row.value) },
                            { key: 'ratio_pct', label: 'Share', value: percentCell(row.ratio_pct) },
                            { key: 'pieces', label: 'Pieces', value: numberCell(row.pieces) },
                            { key: 'bills', label: 'Bills', value: numberCell(row.bills) },
                            { key: 'avg_ticket', label: 'Avg ticket', value: moneyCell(row.avg_ticket) },
                            { key: 'by_category', label: 'Category mix', value: mixCell(row.by_category) },
                        ] })} />
                </div>
                {showroomTotals && (showrooms?.rows?.length ?? 0) > 1 && <div className="sales-overview__page-total" aria-label="Showroom page total">
                    <strong>Page total</strong>
                    <dl>
                        <div><dt>Sale</dt><dd>{moneyCell(showroomTotals.value)}</dd></div>
                        <div><dt>Pieces</dt><dd>{numberCell(showroomTotals.pieces)}</dd></div>
                        <div><dt>Bills</dt><dd>{numberCell(showroomTotals.bills)}</dd></div>
                        <div><dt>Avg ticket</dt><dd>{moneyCell(showroomTotals.avgTicket)}</dd></div>
                        <div><dt>Category mix</dt><dd>{mixCell(showroomTotals.mix)}</dd></div>
                    </dl>
                </div>}
            </Section>

            <Section id="sales-overview-daily" title="Daily Trend" sub={`${count(dailyRows.length)} days · ${rangeLabel}`}
                defaultOpen
                footer={<AppPagination page={dailyPager.page} pageCount={dailyPager.pages} totalRecords={dailyPager.filteredTotal}
                    onChange={dailyPager.setPage} loading={overviewQ.isFetching} ariaControls="sales-overview-daily-table" ariaLabel="Daily sales pagination" />}>
                <p className="sales-overview__source-note">Open a date for all showrooms and Kitty. Open a showroom for category-wise sale and new Kitty accounts.</p>
                <div id="sales-overview-daily-table">
                    <AppDataTable className={`sales-overview__table sales-overview__daily${expandedDays.size ? ' has-expanded-days' : ''}`}
                        columns={dailyColumns} rows={dailyPager.pageRows} getRowId={(row) => row.date}
                        caption={`Daily sales and showroom details for ${rangeLabel}`} loading={overviewLoading} refreshing={overviewQ.isFetching && !!overview}
                        expanded={expandedDays} onExpandedChange={setExpandedDays}
                        expandLabel={(row) => `showrooms and Kitty for ${prettyDate(row.date)}`}
                        renderExpandedRow={(row) => <SalesDailyShowrooms key={`${row.date}-${branch}`} date={row.date} branch={branch} />}
                        emptyTitle="No daily sales in this range" emptyMessage="Change the period or showroom filter to check another window."
                        mobileCard={(row) => ({ title: prettyDate(row.date), fields: [
                            { key: 'value', label: 'Sale', value: moneyCell(row.value) },
                            { key: 'bills', label: 'Bills', value: numberCell(row.bills) },
                            { key: 'pieces', label: 'Pieces', value: numberCell(row.pieces) },
                        ] })} />
                </div>
            </Section>

            <Section id="sales-overview-rsos" title="RSO Performance"
                sub={rs ? `${count(rs.total)} RSOs · by employee code` : 'Sales by employee code'}
                right={<div className="sales-overview__list-tools">
                    <AppSearchBar value={rsQ} onChange={setRsQ} placeholder="Search name / emp code…" ariaLabel="Search RSOs" />
                </div>}
                footer={<AppPagination page={rs?.page ?? rsPage} pageCount={rs?.pages ?? 0} totalRecords={rs?.total ?? 0}
                    onChange={setRsPage} loading={busyRs} ariaControls="sales-overview-rsos-table" ariaLabel="RSO performance pagination" />}>
                <p className="sales-overview__source-note">Share is of matching RSO sales. Showroom is the latest recorded sale location in this range.</p>
                {backgroundNotice(rsosQ, rs, 'RSOs')}
                <div id="sales-overview-rsos-table">
                    <AppDataTable className="sales-overview__table sales-overview__table--rsos"
                        columns={rsoColumns} rows={rs?.rows || []} getRowId={(row) => row.key}
                        caption={`RSO performance for ${rangeLabel}`} loading={rsosQ.loading && !rs} refreshing={busyRs && !!rs}
                        error={rsosQ.error ? 'RSO sales could not be loaded. Retry or contact your administrator if this continues.' : null}
                        onRetry={rsosQ.refetch} retryLabel="Retry RSOs"
                        emptyTitle={rsDQ ? 'No matching RSOs' : 'No RSO sales in this range'}
                        emptyMessage={rsDQ ? `No RSOs match “${rsDQ}”. Clear the search or try another name or employee code.` : 'Change the period or showroom filter to check another window.'}
                        emptyAction={rsDQ ? <AppButton variant="secondary" onClick={() => setRsQ('')}>Clear RSO search</AppButton> : undefined}
                        mobileCard={(row) => ({ title: rsoIdentity(row), meta: currentShowroom(row), fields: [
                            { key: 'value', label: 'Sale', value: moneyCell(row.value) },
                            { key: 'pct', label: 'Share', value: percentCell(row.pct) },
                            { key: 'bills', label: 'Bills', value: numberCell(row.bills) },
                            { key: 'avgTicket', label: 'Avg ticket', value: moneyCell(row.avgTicket) },
                            { key: 'byCategory', label: 'Category mix', value: mixCell(row.byCategory) },
                        ] })} />
                </div>
            </Section>

            <Section id="sales-overview-vendors" title="Vendor Contribution"
                sub={vend ? `${count(vend.total)} vendors · sold in range` : 'Vendors with sales in range'}
                footer={<AppPagination page={vend?.page ?? vendPage} pageCount={vend?.pages ?? 0}
                    totalRecords={vend?.total ?? 0} onChange={setVendPage} loading={busyVend}
                    ariaControls="sales-overview-vendors-table" ariaLabel="Vendor contribution pagination" />}>
                {backgroundNotice(vendorsQ, vend, 'Vendors')}
                <div id="sales-overview-vendors-table">
                    <AppDataTable className="sales-overview__table sales-overview__table--vendors"
                        columns={vendorColumns} rows={vend?.rows || []} getRowId={(row) => row.key}
                        caption={`Vendor contribution for ${rangeLabel}`} loading={vendorsQ.loading && !vend} refreshing={busyVend && !!vend}
                        error={vendorsQ.error ? 'Vendor sales could not be loaded. Retry or contact your administrator if this continues.' : null}
                        onRetry={vendorsQ.refetch} retryLabel="Retry vendors"
                        emptyTitle="No vendor sales in this range" emptyMessage="Change the period or showroom filter to check another window."
                        mobileCard={(row) => ({ title: vendorIdentity(row), fields: [
                            { key: 'value', label: 'Sale', value: moneyCell(row.value) },
                            { key: 'pct', label: 'Share', value: percentCell(row.pct) },
                            { key: 'pieces', label: 'Pieces', value: numberCell(row.pieces) },
                            { key: 'bills', label: 'Bills', value: numberCell(row.bills) },
                            { key: 'weight', label: 'Weight', value: vendorWeight(row) },
                        ] })} />
                </div>
            </Section>


        </PageContainer>
    );
};

export default SalesDashboard;
