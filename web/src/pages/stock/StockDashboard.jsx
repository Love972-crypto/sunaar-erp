/* Stock Overview — the owner's stock console.
 *
 * Answers, in order: house stock posture (value, pieces, dead %, age),
 * CATEGORY age profile (where ₹ is stuck, 5-bucket scale),
 * SHOWROOM-wise stock (code-keyed, dead-by-category), VENDOR-wise stock.
 *
 * Data: /stock/overview-insights + /stock/summary (totals, categories,
 * alerts, last run) + /stock/overview/branches + /stock/overview/vendors
 * (paginated, searchable, sortable). 100% of the old page's fetches,
 * filters, sorts and CSV exports are preserved — only the presentation
 * moved to the approved .sov pattern (KpiCard row → SectionCard grid
 * tables with share bars + aging chips).
 * Styles: styles/stock-pages.css (.stx namespace).
 */

import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';

import { stockApi } from '../../api/stock.js';
import { useApiQuery, useApiQueries } from '../../hooks/useApiQuery.js';
import {
    IconRefresh, IconDownload, IconClock,
    IconBox, IconLayers, IconReports,
} from '../../components/ui/Icons.jsx';
import {
    AppButton,
    AppPagination,
    AppSearchBar,
    BrandLoader,
    EntityEmptyState,
    KpiCard,
    MetricSplit,
    SectionCard as Section,
} from '../../components/shared/index.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { toCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import { compactRs, fullRs, fullN, formatPct, prettyDate } from '../../utils/numberFormat.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import '../../styles/stock-pages.css';

const todayYMD = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const fmtTime = (s) => {
    if (!s) return '-';
    const d = new Date(s);
    return d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
};

const SORT_OPTIONS = [
    { value: 'pieces', label: 'Pieces' },
    { value: 'dead', label: 'Dead stock' },
    { value: 'age', label: 'Showroom age' },
    { value: 'age_ho', label: 'HO age' },
];

/* Action-driven 5-bucket scheme — must mirror the backend AGE_BUCKETS
   and the equivalent UI list in StockCategory.jsx. `loDays`/`hiDays`
   are the single source of truth — the displayable `range` is derived
   so the UI never carries a stale hardcoded boundary. ONE colour scale
   for aging everywhere (stock-pages.css seg-* classes). */
const AGE_BUCKETS_UI = [
    { key: 'normal',    label: 'Normal',    loDays: 0,   hiDays: 90,   color: '#10b981' },
    { key: 'monitor',   label: 'Monitor',   loDays: 90,  hiDays: 180,  color: '#14b8a6' },
    { key: 'push',      label: 'Push',      loDays: 180, hiDays: 270,  color: '#f59e0b' },
    { key: 'clearance', label: 'Clearance', loDays: 270, hiDays: 365,  color: '#f97316' },
    { key: 'dead',      label: 'Dead',      loDays: 365, hiDays: null, color: '#f43f5e' },
].map((b) => ({
    ...b,
    range: b.hiDays === null ? `${b.loDays}+ d` : `${b.loDays}–${b.hiDays} d`,
}));

/* App-wide category palette (same as Sales). */
const CAT_COLORS = { gold: '#f59e0b', diamond: '#06b6d4', pjws: '#f43f5e', other: '#8b5cf6' };

const riskTone = (pct = 0) => {
    if (Number(pct) > 25) return 'bad';
    if (Number(pct) > 12) return 'warn';
    return 'good';
};

const visiblePct = (pct) => Number(pct) === 0 ? '0%' : formatPct(pct);

const deadValueOf = (category) =>
    Number(category?.deadValue ?? category?.buckets?.dead?.value ?? 0) || 0;

const categoryBreakdown = (row = {}) => ([
    { key: 'gold', label: 'Gold', unit: 'g', metric: row.gold || {} },
    { key: 'diamond', label: 'Dia', unit: 'ct', metric: row.diamond || {} },
    { key: 'pjws', label: 'PJWS', unit: 'g', metric: row.pjws || {} },
    { key: 'other', label: 'Other', unit: 'g', metric: row.other || {} },
]);

/* ─── Tiny page-local pieces (sov vocabulary) ───────────────────────── */

const ShareBar = ({ pct }) => (
    <span className="sov-sharebar" aria-hidden>
        <span className="sov-sharebar__fill" style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
    </span>
);

const RiskChip = ({ pct }) => (
    <span className={`stx-risk is-${riskTone(pct)}`}>{fullN(pct, 1)}% dead</span>
);

/* Five-bucket aging split with percentages visible in every row. */
const AgeMixValues = ({ buckets }) => {
    const safe = buckets || {};
    const hasData = AGE_BUCKETS_UI.some((bucket) => safe[bucket.key]);
    if (!hasData) {
        return <MetricSplit items={[]} ariaLabel="Age mix percentages" />;
    }

    const items = AGE_BUCKETS_UI.map((bucket) => {
        const pct = Number(safe[bucket.key]?.pct || 0);
        const value = Number(safe[bucket.key]?.value || 0);
        return {
            key: bucket.key,
            label: bucket.key === 'clearance' ? 'Clear' : bucket.label,
            value: visiblePct(pct),
            color: bucket.color,
            title: `${bucket.label} ${bucket.range}: ${visiblePct(pct)} (${fullRs(value)})`,
        };
    });

    return (
        <MetricSplit
            items={items}
            className="stx-age-values"
            ariaLabel="Age mix percentages"
        />
    );
};

const AgeLegend = () => (
    <div className="sov-legend" aria-hidden>
        {AGE_BUCKETS_UI.map((b) => (
            <span key={b.key} className="sov-legend__item">
                <span className="sov-legend__dot" style={{ background: b.color }} />
                {b.label} {b.range}
            </span>
        ))}
    </div>
);

/* Dead-by-category chips (overview branch / vendor rows). */
const DeadCats = ({ row }) => (
    <span className="stx-deadcats">
        {categoryBreakdown(row).map(({ key, label, unit, metric }) => {
            const hasStock = Number(metric?.weight || 0) > 0;
            if (!hasStock) {
                return <span key={key} className="stx-deadcat is-empty" title={`${label}: no stock`}><em>{label}</em>—</span>;
            }
            return (
                <span
                    key={key}
                    className={`stx-deadcat is-${riskTone(metric.pct)}`}
                    title={`${label}: ${fullN(metric.dead, 1)} ${unit} dead of ${fullN(metric.weight, 1)} ${unit} (${fullN(metric.pct, 1)}%)`}
                >
                    <em>{label}</em>{fullN(metric.pct, 1)}%
                </span>
            );
        })}
    </span>
);

const SortSelect = ({ value, onChange, options = SORT_OPTIONS }) => (
    <label className="stx-selectwrap">
        <span>Sort</span>
        <select className="stx-select" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Sort records">
            {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
    </label>
);

const SkRows = ({ rows = 5 }) => (
    <div className="stx-skel" aria-hidden>
        {Array.from({ length: rows }).map((_, i) => <span key={i} className="sk-cell" />)}
    </div>
);

/* ─── Page ──────────────────────────────────────────────────────────── */

export const StockDashboard = () => {
    usePageHeaderSet({
        label: 'Stock',
        title: 'Stock Overview',
        tag: 'Company-wide inventory health across every showroom and category.',
    });

    const { user } = useAuth();
    const allowExport = canExportStock(user);

    const [date, setDate] = useState(todayYMD());

    const [brPage, setBrPage] = useState(1);
    const [brQ, setBrQ] = useState('');
    const [brDebouncedQ, setBrDQ] = useState('');
    const [brSortBy, setBrSortBy] = useState('pieces');

    const [vnPage, setVnPage] = useState(1);
    const [vnQ, setVnQ] = useState('');
    const [vnDebouncedQ, setVnDQ] = useState('');
    const [vnSortBy, setVnSortBy] = useState('pieces');

    const [busyExport, setBusyExport] = useState(null);

    /* Core posture — overview + summary in parallel under one gate. The key
       carries the snapshot date so a new date refetches; a revisit within the
       cache window paints instantly with no loader. */
    const coreQ = useApiQueries([
        { key: ['stock', 'overview', { date }], fetcher: () => stockApi.overview(date) },
        { key: ['stock', 'summary',  { date }], fetcher: () => stockApi.summary(date) },
    ], { refetchInterval: 60_000 });   // auto-refresh while viewing
    const [data, summary] = coreQ.results;
    const busy = coreQ.isFetching;
    const loadError = coreQ.error;
    const load = () => coreQ.refetchAll();

    /* Showroom-wise — paginated / searched / sorted; key carries every param
       so each variant caches independently. placeholderData keeps the current
       page visible while the next loads. */
    const brQuery = useApiQuery(
        ['stock', 'overview-branches', { date, page: brPage, perPage: PAGINATION_PAGE_SIZE, q: brDebouncedQ, sortBy: brSortBy }],
        () => stockApi.overviewBranches({ date, page: brPage, perPage: PAGINATION_PAGE_SIZE, q: brDebouncedQ, sortBy: brSortBy }),
        { placeholderData: (prev) => prev },
    );
    const br = brQuery.data;
    const busyBr = brQuery.isFetching;
    const brError = brQuery.error;
    const loadBr = () => brQuery.refetch();

    const vnQuery = useApiQuery(
        ['stock', 'overview-vendors', { date, page: vnPage, perPage: PAGINATION_PAGE_SIZE, q: vnDebouncedQ, sortBy: vnSortBy }],
        () => stockApi.overviewVendors({ date, page: vnPage, perPage: PAGINATION_PAGE_SIZE, q: vnDebouncedQ, sortBy: vnSortBy }),
        { placeholderData: (prev) => prev },
    );
    const vn = vnQuery.data;
    const busyVn = vnQuery.isFetching;
    const vnError = vnQuery.error;
    const loadVn = () => vnQuery.refetch();

    /* Footer navigation just moves the page; the query-key change refetches. */
    const handleBrPage = (nextPage) => setBrPage(nextPage);
    const handleVnPage = (nextPage) => setVnPage(nextPage);

    /* Surface load failures the way the old loaders did (toast on error). */
    useEffect(() => { if (coreQ.error) toast.error(coreQ.error); }, [coreQ.error]);
    useEffect(() => { if (brQuery.error) toast.error(brQuery.error); }, [brQuery.error]);
    useEffect(() => { if (vnQuery.error) toast.error(vnQuery.error); }, [vnQuery.error]);

    useEffect(() => {
        const t = setTimeout(() => setBrDQ(brQ.trim()), 250);
        return () => clearTimeout(t);
    }, [brQ]);

    useEffect(() => {
        const t = setTimeout(() => setVnDQ(vnQ.trim()), 250);
        return () => clearTimeout(t);
    }, [vnQ]);

    /* New date/filter → snap the fixed-size list back to page 1. */
    useEffect(() => {
        setBrPage(1);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [date, brDebouncedQ, brSortBy]);

    useEffect(() => {
        setVnPage(1);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [date, vnDebouncedQ, vnSortBy]);

    useEffect(() => {
        if (!br || busyBr) return;
        const validPage = Math.min(
            Math.max(1, Number.parseInt(br.page, 10) || 1),
            Math.max(1, Number.parseInt(br.pages, 10) || 1),
        );
        if (brPage !== validPage) setBrPage(validPage);
    }, [br, brPage, busyBr]);

    useEffect(() => {
        if (!vn || busyVn) return;
        const validPage = Math.min(
            Math.max(1, Number.parseInt(vn.page, 10) || 1),
            Math.max(1, Number.parseInt(vn.pages, 10) || 1),
        );
        if (vnPage !== validPage) setVnPage(validPage);
    }, [busyVn, vn, vnPage]);

    const exportSection = async (kind) => {
        if (!allowExport) return;
        setBusyExport(kind);
        try {
            const fmt0 = (n) => String(Math.round(Number(n) || 0));
            const fmt1 = (n) => Number(n || 0).toFixed(1);
            const fmt2 = (n) => Number(n || 0).toFixed(2);
            let rows = [], cols = [], fname = '';
            if (kind === 'branches') {
                const all = await fetchAllPages(
                    (args) => stockApi.overviewBranches(args),
                    { date, q: brDebouncedQ, sortBy: brSortBy },
                    { perPage: PAGINATION_PAGE_SIZE },
                );
                rows = all.rows;
                cols = [
                    { key: 'code', label: 'Code' },
                    { key: 'name', label: 'Showroom' },
                    { key: 'pieces', label: 'Pieces', format: fmt0 },
                    { key: 'value', label: 'Stock value', format: fmt0 },
                    { key: 'gold.weight', label: 'Gold weight (g)', format: fmt2 },
                    { key: 'gold.dead', label: 'Gold dead (g)', format: fmt2 },
                    { key: 'gold.pct', label: 'Gold dead %', format: fmt1 },
                    { key: 'diamond.weight', label: 'Diamond carat (ct)', format: fmt2 },
                    { key: 'diamond.dead', label: 'Diamond dead (ct)', format: fmt2 },
                    { key: 'diamond.pct', label: 'Diamond dead %', format: fmt1 },
                    { key: 'pjws.weight', label: 'PJWS weight (g)', format: fmt2 },
                    { key: 'pjws.dead', label: 'PJWS dead (g)', format: fmt2 },
                    { key: 'pjws.pct', label: 'PJWS dead %', format: fmt1 },
                    { key: 'other.weight', label: 'Other weight (g)', format: fmt2 },
                    { key: 'other.dead', label: 'Other dead (g)', format: fmt2 },
                    { key: 'avgAge', label: 'Avg age (showroom, d)', format: fmt0 },
                    { key: 'avgAgeHo', label: 'Avg age (HO, d)', format: fmt0 },
                ];
                fname = `showrooms-overview-${date}.csv`;
            } else if (kind === 'vendors') {
                const all = await fetchAllPages(
                    (args) => stockApi.overviewVendors(args),
                    { date, q: vnDebouncedQ, sortBy: vnSortBy },
                    { perPage: PAGINATION_PAGE_SIZE },
                );
                rows = all.rows;
                cols = [
                    { key: 'name', label: 'Vendor' },
                    { key: 'pieces', label: 'Total pieces', format: fmt0 },
                    { key: 'value', label: 'Stock value', format: fmt0 },
                    { key: 'gold.weight', label: 'Gold weight (g)', format: fmt2 },
                    { key: 'gold.dead', label: 'Gold dead (g)', format: fmt2 },
                    { key: 'gold.pct', label: 'Gold dead %', format: fmt1 },
                    { key: 'diamond.weight', label: 'Diamond carat (ct)', format: fmt2 },
                    { key: 'diamond.dead', label: 'Diamond dead (ct)', format: fmt2 },
                    { key: 'diamond.pct', label: 'Diamond dead %', format: fmt1 },
                    { key: 'pjws.weight', label: 'PJWS weight (g)', format: fmt2 },
                    { key: 'pjws.dead', label: 'PJWS dead (g)', format: fmt2 },
                    { key: 'pjws.pct', label: 'PJWS dead %', format: fmt1 },
                    { key: 'other.weight', label: 'Other weight (g)', format: fmt2 },
                    { key: 'other.dead', label: 'Other dead (g)', format: fmt2 },
                    { key: 'avgAge', label: 'Avg age (showroom, d)', format: fmt0 },
                    { key: 'avgAgeHo', label: 'Avg age (HO, d)', format: fmt0 },
                ];
                fname = `vendors-overview-${date}.csv`;
            }
            if (!rows.length) {
                toast.error('Nothing to export.');
                return;
            }
            downloadCsv(fname, toCsv(rows, cols));
            toast.success(`${rows.length} rows downloaded.`);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Export failed.'));
        } finally {
            setBusyExport(null);
        }
    };

    /* ── derived ── */
    const totals = data?.totals;
    const categories = data?.categories || [];

    const worstDeadCategory = useMemo(() => {
        const cats = categories.filter((c) => c.pieces > 0);
        if (!cats.length) return null;
        return [...cats].sort((a, b) => b.deadPct - a.deadPct)[0];
    }, [categories]);

    /* House dead position — ₹ across all categories' dead buckets. */
    const deadHouse = useMemo(() => {
        const deadValue = categories.reduce((sum, c) => sum + deadValueOf(c), 0);
        const totalValue = Number(totals?.value || 0);
        return { value: deadValue, pct: totalValue > 0 ? (deadValue / totalValue) * 100 : 0 };
    }, [categories, totals]);

    /* Overall age mix by VALUE (₹ tied per bucket, summed across cats). */
    const houseBuckets = useMemo(() => {
        const out = {};
        let total = 0;
        for (const b of AGE_BUCKETS_UI) {
            const v = categories.reduce((sum, c) => sum + Number(c?.buckets?.[b.key]?.value || 0), 0);
            out[b.key] = { value: v };
            total += v;
        }
        for (const b of AGE_BUCKETS_UI) {
            out[b.key].pct = total > 0 ? (out[b.key].value / total) * 100 : 0;
        }
        return out;
    }, [categories]);

    const maxCatValue = useMemo(
        () => Math.max(1, ...categories.map((c) => Number(c.value) || 0)),
        [categories],
    );
    const maxBrValue = useMemo(
        () => Math.max(1, ...(br?.rows || []).map((r) => Number(r.value) || 0)),
        [br],
    );
    const maxVnValue = useMemo(
        () => Math.max(1, ...(vn?.rows || []).map((r) => Number(r.value) || 0)),
        [vn],
    );

    const exportBtn = (kind) => allowExport && (
        <button
            type="button"
            className={`sov-iconbtn ${busyExport === kind ? 'is-busy' : ''}`}
            onClick={() => exportSection(kind)}
            disabled={busyExport === kind}
            aria-label="Download CSV"
            title="Download CSV"
        >
            <IconDownload size={14} />
        </button>
    );

    const reloadBtn = (onClick, sectionBusy) => (
        <button
            type="button"
            className={`sov-iconbtn ${sectionBusy ? 'is-busy' : ''}`}
            onClick={onClick}
            disabled={sectionBusy}
            aria-label="Reload"
            title="Reload"
        >
            <IconRefresh size={14} />
        </button>
    );

    return (
        <div className="page stx stock-dashboard-page">

            {/* ── Toolbar — snapshot date · refresh · last run ── */}
            <div className="sov-toolbar" role="group" aria-label="Snapshot date">
                <div className="sov-toolbar__dates">
                    <input
                        type="date" className="sov-date" value={date} max={todayYMD()}
                        onChange={(e) => e.target.value && setDate(e.target.value)}
                        aria-label="Snapshot date"
                    />
                </div>
                <div className="sov-toolbar__end">
                    {summary?.lastRun && (
                        <span className="stx-lastrun" title="Last pipeline run">
                            <IconClock size={12} />
                            {summary.lastRun.source} · {fmtTime(summary.lastRun.created_at)}
                        </span>
                    )}
                    <button
                        type="button"
                        className={`sov-iconbtn ${busy ? 'is-busy' : ''}`}
                        onClick={() => load(date)}
                        disabled={busy}
                        aria-label="Refresh"
                        title="Refresh"
                    >
                        <IconRefresh size={15} />
                    </button>
                </div>
            </div>

            {loadError && !data ? (
                <EntityEmptyState
                    title="Could not load stock overview"
                    hint={loadError}
                    action={(
                        <AppButton variant="secondary" size="sm" icon={<IconRefresh size={13} />} onClick={() => load(date)}>
                            Retry
                        </AppButton>
                    )}
                />
            ) : !data ? (
                <BrandLoader label="Loading stock overview…" className="stx-pageloader" />
            ) : (
            <>
            {loadError && (
                <div className="stx-alerts">
                    <div className="stx-alert is-warn">{loadError}</div>
                </div>
            )}

            {data?.alerts?.length > 0 && (
                <div className="stx-alerts">
                    {data.alerts.map((alert, index) => (
                        <div key={`${alert.level}-${index}`} className={`stx-alert is-${alert.level}`}>
                            {alert.message}
                        </div>
                    ))}
                </div>
            )}

            {/* ── KPI row — the owner's first four answers ── */}
            <div className="sov-kpis">
                <KpiCard
                    accent="indigo"
                    icon={<IconReports size={16} />}
                    label="Stock Value"
                    value={compactRs(totals?.value)}
                    title={fullRs(totals?.value)}
                    sub={`${fullN(totals?.branches)} showrooms · ${fullN(totals?.vendors)} vendors`}
                />
                <KpiCard
                    accent="blue"
                    icon={<IconBox size={16} />}
                    label="Total Pieces"
                    value={fullN(totals?.pieces)}
                    sub={`tags counted · ${fullN(totals?.categories)} categories`}
                />
                <KpiCard
                    accent="rose"
                    icon={<IconLayers size={16} />}
                    label="Dead Stock"
                    value={`${fullN(deadHouse.pct, 1)}%`}
                    title={fullRs(deadHouse.value)}
                    sub={worstDeadCategory
                        ? `${compactRs(deadHouse.value)} stuck · worst: ${worstDeadCategory.label} ${fullN(worstDeadCategory.deadPct, 1)}%`
                        : `${compactRs(deadHouse.value)} stuck over 365 d`}
                />
                <KpiCard
                    accent="teal"
                    icon={<IconClock size={16} />}
                    label="Avg Age"
                    value={`${fullN(totals?.avgAge)} d`}
                    sub="across all stock in showrooms"
                />
            </div>

            {/* ── Category age profile — where the ₹ is stuck ── */}
            <Section
                id="stx-cats"
                title="Category Age Profile"
                sub={`value tied per age bucket · ${prettyDate(date)}`}
            >
                <div className="sov-table stx-t--cats" role="table" aria-label="Category age profile">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader">Category</span>
                        <span role="columnheader" className="num">Stock value</span>
                        <span role="columnheader" className="num hide-sm">Pieces</span>
                        <span role="columnheader" className="num hide-md">Weight</span>
                        <span role="columnheader" className="num hide-md">Avg age</span>
                        <span role="columnheader" className="num">Dead</span>
                        <span role="columnheader" className="hide-sm">Age mix</span>
                    </div>
                    {categories.map((c) => (
                        <div key={c.key} className="sov-tr" role="row">
                            <span className="sov-entity" role="cell">
                                <span className="stx-bdot" style={{ background: CAT_COLORS[c.key] || '#8b5cf6' }} aria-hidden />
                                <span className="sov-entity__name">{c.label}</span>
                            </span>
                            <span className="num strong" role="cell" title={fullRs(c.value)}>
                                <ShareBar pct={(Number(c.value) / maxCatValue) * 100} />
                                {compactRs(c.value)}
                            </span>
                            <span className="num hide-sm" role="cell">{fullN(c.pieces)}</span>
                            <span className="num hide-md" role="cell">{fullN(c.weight, 1)} {c.unit}</span>
                            <span className="num hide-md" role="cell">{fullN(c.avgAge)} d</span>
                            <span className="num" role="cell"><RiskChip pct={c.deadPct} /></span>
                            <span className="hide-sm" role="cell"><AgeMixValues buckets={c.buckets} /></span>
                        </div>
                    ))}
                    {categories.length > 0 && (
                        <div className="sov-tr sov-tr--total" role="row">
                            <span className="stx-totallabel" role="cell">Total</span>
                            <span className="num" role="cell" title={fullRs(totals?.value)}>{compactRs(totals?.value)}</span>
                            <span className="num hide-sm" role="cell">{fullN(totals?.pieces)}</span>
                            <span className="num hide-md" role="cell">—</span>
                            <span className="num hide-md" role="cell">{fullN(totals?.avgAge)} d</span>
                            <span className="num" role="cell"><RiskChip pct={deadHouse.pct} /></span>
                            <span className="hide-sm" role="cell"><AgeMixValues buckets={houseBuckets} /></span>
                        </div>
                    )}
                    {categories.length === 0 && (
                        <div className="sov-empty">No age profile for {prettyDate(date)}. Try another snapshot date.</div>
                    )}
                </div>
                <AgeLegend />
            </Section>

            {/* ── Showroom-wise stock ── */}
            <Section
                id="stx-showrooms"
                title="Showroom Stock"
                sub={`${fullN(br?.total ?? 0)} showrooms · sorted by ${SORT_OPTIONS.find((o) => o.value === brSortBy)?.label?.toLowerCase() || brSortBy}`}
                right={
                    <div className="stx-tools">
                        <AppSearchBar value={brQ} onChange={setBrQ} placeholder="Search showroom…" ariaLabel="Search showroom" />
                        <SortSelect value={brSortBy} onChange={setBrSortBy} />
                        {reloadBtn(() => loadBr(brPage), busyBr)}
                        {exportBtn('branches')}
                    </div>
                }
                footer={(
                    <AppPagination
                        page={br ? br.page : brPage}
                        pageCount={br ? br.pages : 0}
                        totalRecords={br ? br.total : 0}
                        onChange={handleBrPage}
                        loading={busyBr}
                        ariaControls="stx-showrooms-table"
                        ariaLabel="Showroom stock pagination"
                    />
                )}
            >
                {brError && br && <div className="stx-alert is-warn">{brError}</div>}
                {!br ? (
                    brError
                        ? <div className="sov-empty">{brError}</div>
                        : <SkRows rows={6} />
                ) : (
                <div id="stx-showrooms-table" className={`sov-table stx-t--branches ${busyBr ? 'is-busy' : ''}`} role="table" aria-label="Showroom stock">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader">Showroom</span>
                        <span role="columnheader" className="num">Stock value</span>
                        <span role="columnheader" className="num">Pieces</span>
                        <span role="columnheader" className="num hide-md">Age</span>
                        <span role="columnheader" className="num hide-md">HO age</span>
                        <span role="columnheader" className="hide-sm">Dead stock by category</span>
                    </div>
                    {(br.rows || []).map((r) => (
                        <div key={r.branchId || r.code} className="sov-tr" role="row">
                            <span className="sov-entity" role="cell">
                                <span className="sov-code">{r.code || 'BR'}</span>
                                <span className="sov-entity__name" title={r.name}>{r.name || r.code}</span>
                            </span>
                            <span className="num strong" role="cell" title={fullRs(r.value)}>
                                <ShareBar pct={(Number(r.value) / maxBrValue) * 100} />
                                {compactRs(r.value)}
                            </span>
                            <span className="num" role="cell">{fullN(r.pieces)}</span>
                            <span className="num hide-md" role="cell">{fullN(r.avgAge)} d</span>
                            <span className="num hide-md" role="cell">{fullN(r.avgAgeHo)} d</span>
                            <span className="hide-sm" role="cell"><DeadCats row={r} /></span>
                        </div>
                    ))}
                    {br.rows?.length === 0 && (
                        <div className="sov-empty">No showrooms found. Adjust the search or snapshot date.</div>
                    )}
                </div>
                )}
            </Section>

            {/* ── Vendor-wise stock ── */}
            <Section
                id="stx-vendors"
                title="Vendor Stock"
                sub={`${fullN(vn?.total ?? 0)} vendors · all categories`}
                right={
                    <div className="stx-tools">
                        <AppSearchBar value={vnQ} onChange={setVnQ} placeholder="Search vendor…" ariaLabel="Search vendor" />
                        <SortSelect value={vnSortBy} onChange={setVnSortBy} />
                        {reloadBtn(() => loadVn(vnPage), busyVn)}
                        {exportBtn('vendors')}
                    </div>
                }
                footer={(
                    <AppPagination
                        page={vn ? vn.page : vnPage}
                        pageCount={vn ? vn.pages : 0}
                        totalRecords={vn ? vn.total : 0}
                        onChange={handleVnPage}
                        loading={busyVn}
                        ariaControls="stx-vendors-table"
                        ariaLabel="Vendor stock pagination"
                    />
                )}
            >
                {vnError && vn && <div className="stx-alert is-warn">{vnError}</div>}
                {!vn ? (
                    vnError
                        ? <div className="sov-empty">{vnError}</div>
                        : <SkRows rows={6} />
                ) : (
                <div id="stx-vendors-table" className={`sov-table stx-t--vendors ${busyVn ? 'is-busy' : ''}`} role="table" aria-label="Vendor stock">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader">Vendor</span>
                        <span role="columnheader" className="num">Stock value</span>
                        <span role="columnheader" className="num">Pieces</span>
                        <span role="columnheader" className="num hide-md">Age</span>
                        <span role="columnheader" className="num hide-md">HO age</span>
                        <span role="columnheader" className="hide-sm">Dead stock by category</span>
                    </div>
                    {(vn.rows || []).map((r, i) => (
                        <div key={r.name || i} className="sov-tr" role="row">
                            <span className="sov-entity" role="cell">
                                <span className="sov-rank">{(vn.page - 1) * vn.perPage + i + 1}</span>
                                <span className="sov-entity__name" title={r.name}>{r.name || 'Vendor'}</span>
                            </span>
                            <span className="num strong" role="cell" title={fullRs(r.value)}>
                                <ShareBar pct={(Number(r.value) / maxVnValue) * 100} />
                                {compactRs(r.value)}
                            </span>
                            <span className="num" role="cell">{fullN(r.pieces)}</span>
                            <span className="num hide-md" role="cell">{fullN(r.avgAge)} d</span>
                            <span className="num hide-md" role="cell">{fullN(r.avgAgeHo)} d</span>
                            <span className="hide-sm" role="cell"><DeadCats row={r} /></span>
                        </div>
                    ))}
                    {vn.rows?.length === 0 && (
                        <div className="sov-empty">No vendors found. Adjust the search or snapshot date.</div>
                    )}
                </div>
                )}
            </Section>
            </>
            )}
        </div>
    );
};

export default StockDashboard;
