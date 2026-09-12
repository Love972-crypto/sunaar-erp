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
import { useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';

import { stockApi } from '../../api/stock.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import {
    IconRefresh, IconDownload, IconClock,
    IconBox, IconLayers, IconReports,
} from '../../components/ui/Icons.jsx';
import {
    AppButton,
    AppDropdown,
    AppDataTable,
    AppFilterBar,
    AppSearchBar,
    EntityEmptyState,
    KpiCard,
    MetricSplit,
    SectionCard as Section,
    PageContainer,
    ResponsiveGrid,
} from '../../components/shared/index.js';
import { AsyncContentRegion } from '../../components/ui/AsyncContentRegion.jsx';
import { StockMovementSummary } from './components/StockMovementSummary.jsx';
import { StockOrderSummary } from './components/StockOrderSummary.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { toCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import { compactRs, fullRs, fullN, formatPct, prettyDate } from '../../utils/numberFormat.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import '../../styles/stock-pages.css';
import { AppDatePicker } from '../../components/shared/AppDatePicker.jsx';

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
    { key: 'normal',    label: 'Normal',    loDays: 0,   hiDays: 90,   color: 'var(--color-success)' },
    { key: 'monitor',   label: 'Monitor',   loDays: 90,  hiDays: 180,  color: 'var(--color-info)' },
    { key: 'push',      label: 'Push',      loDays: 180, hiDays: 270,  color: 'var(--color-warning)' },
    { key: 'clearance', label: 'Clearance', loDays: 270, hiDays: 365,  color: 'var(--color-antique-ink)' },
    { key: 'dead',      label: 'Dead',      loDays: 365, hiDays: null, color: 'var(--color-danger)' },
].map((b) => ({
    ...b,
    range: b.hiDays === null ? `${b.loDays}+ d` : `${b.loDays}–${b.hiDays} d`,
}));

/* App-wide category palette (same as Sales). */
const CATEGORY_ROUTES = { 'gold-plain': 'gold-plain', gold: 'gold-plain', diamond: 'diamond', pjws: 'pjws', other: 'other' };
const countFormat = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 2 });
const covered = (row) => row.coverage !== false;
const coverageLabel = (row) => row.status === 'not_trading' || row.coverage_state === 'not_trading' || row.active_since === null
    ? 'Not trading yet' : row.status === 'not_open' || row.coverage_state === 'pre_opening' ? 'Before opening' : 'No data';
const stockNumber = (row, key, unit = '') => !covered(row) || row[key] == null
    ? <span className="stock-no-data">{coverageLabel(row)}</span>
    : <span title={`${fullN(row[key], 2)}${unit}`}>{countFormat.format(Number(row[key]))}{unit}</span>;
const stockValue = (row) => !covered(row) || row.value == null
    ? <span className="stock-no-data">{coverageLabel(row)}</span>
    : <span title={fullRs(row.value)}>{compactRs(row.value)}</span>;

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
    const hasData = AGE_BUCKETS_UI.some((bucket) => safe[bucket.key]?.pct != null || safe[bucket.key]?.value != null);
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
const DeadCats = ({ row }) => !covered(row) ? <span className="stock-no-data">{coverageLabel(row)}</span> : (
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
    <div className="stx-selectwrap">
        <span>Sort</span>
        <AppDropdown value={value} onChange={(nextValue) => onChange(nextValue)} options={options}
            searchable={false} allowClear={false} aria-label="Sort records" />
    </div>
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
    const queryClient = useQueryClient();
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

    // The stock posture and pipeline metadata have separate error/loading
    // boundaries: a slow history/summary must not hide a usable overview.
    const overviewQ = useApiQuery(['stock', 'overview', { date }],
        () => stockApi.overview(date), { refetchInterval: 60_000 });
    const summaryQ = useApiQuery(['stock', 'summary', { date }],
        () => stockApi.summary(date), { refetchInterval: 60_000 });
    const data = overviewQ.data;
    const summary = summaryQ.data;
    const busy = overviewQ.isFetching;
    const loadError = overviewQ.error || overviewQ.backgroundError;
    const load = () => {
        overviewQ.refetch();
        summaryQ.refetch();
        brQuery.refetch();
        vnQuery.refetch();
        queryClient.invalidateQueries({ queryKey: ['stock', 'operations-summary'] });
        queryClient.invalidateQueries({ queryKey: ['vendors', 'current-commitments'] });
    };

    /* Every scope has its own cache; never show a previous date's stock while
       a newly selected snapshot is loading. */
    const brQuery = useApiQuery(
        ['stock', 'overview-branches', { date, page: brPage, perPage: PAGINATION_PAGE_SIZE, q: brDebouncedQ, sortBy: brSortBy }],
        () => stockApi.overviewBranches({ date, page: brPage, perPage: PAGINATION_PAGE_SIZE, q: brDebouncedQ, sortBy: brSortBy }),
        { refetchInterval: 60_000 },
    );
    const br = brQuery.data;
    const busyBr = brQuery.isFetching;
    const brError = brQuery.error || brQuery.backgroundError;
    const loadBr = () => brQuery.refetch();

    const vnQuery = useApiQuery(
        ['stock', 'overview-vendors', { date, page: vnPage, perPage: PAGINATION_PAGE_SIZE, q: vnDebouncedQ, sortBy: vnSortBy }],
        () => stockApi.overviewVendors({ date, page: vnPage, perPage: PAGINATION_PAGE_SIZE, q: vnDebouncedQ, sortBy: vnSortBy }),
        { refetchInterval: 60_000 },
    );
    const vn = vnQuery.data;
    const busyVn = vnQuery.isFetching;
    const vnError = vnQuery.error || vnQuery.backgroundError;
    const loadVn = () => vnQuery.refetch();

    /* Footer navigation just moves the page; the query-key change refetches. */
    const handleBrPage = (nextPage) => setBrPage(nextPage);
    const handleVnPage = (nextPage) => setVnPage(nextPage);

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
            const metric = (n, row, digits) => !covered(row) ? coverageLabel(row)
                : n == null ? 'No data' : Number(n).toFixed(digits);
            const fmt0 = (n, row) => metric(n, row, 0);
            const fmt1 = (n, row) => metric(n, row, 1);
            const fmt2 = (n, row) => metric(n, row, 2);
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
                    { key: 'coverage', label: 'Snapshot coverage', format: (_, row) => covered(row) ? 'Covered' : coverageLabel(row) },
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

    const exportBtn = (kind) => allowExport && (
        <AppButton variant="ghost" size="sm"
            type="button"
            className={`sov-iconbtn ${busyExport === kind ? 'is-busy' : ''}`}
            onClick={() => exportSection(kind)}
            disabled={busyExport === kind}
            aria-label="Download CSV"
            title="Download CSV"
        >
            <IconDownload size={14} />
        </AppButton>
    );

    const reloadBtn = (onClick, sectionBusy) => (
        <AppButton variant="ghost" size="sm"
            type="button"
            className={`sov-iconbtn ${sectionBusy ? 'is-busy' : ''}`}
            onClick={onClick}
            disabled={sectionBusy}
            aria-label="Reload"
            title="Reload"
        >
            <IconRefresh size={14} />
        </AppButton>
    );

    const categoryColumns = [
        { key: 'label', header: 'Category', render: (row) => <AppButton variant="text" size="sm" to={`/stock/${CATEGORY_ROUTES[row.key] || 'other'}?date=${encodeURIComponent(date)}`} aria-label={`Review ${row.label} stock`}>{row.label}</AppButton> },
        { key: 'value', header: 'Stock Value', align: 'right', render: stockValue },
        { key: 'pieces', header: 'Pieces', align: 'right', render: (row) => stockNumber(row, 'pieces') },
        { key: 'weight', header: 'Weight / Carat', align: 'right', render: (row) => stockNumber(row, 'weight', ` ${row.unit}`) },
        { key: 'avgAge', header: 'Avg Age', align: 'right', render: (row) => stockNumber(row, 'avgAge', ' d') },
        { key: 'deadPct', header: 'Dead Stock', align: 'right', render: (row) => row.deadPct == null ? <span className="stock-no-data">No data</span> : <RiskChip pct={row.deadPct} /> },
        { key: 'buckets', header: 'Age Mix by Value', render: (row) => <AgeMixValues buckets={row.buckets} /> },
    ];
    const listColumns = (kind) => [
        { key: 'name', header: kind === 'branches' ? 'Showroom' : 'Vendor', render: (row) => <span className="stock-identity" title={row.name}>{row.code && <strong>{row.code}</strong>}<span>{row.name || row.code}</span></span> },
        { key: 'value', header: 'Stock Value', align: 'right', render: stockValue },
        { key: 'pieces', header: 'Pieces', align: 'right', render: (row) => stockNumber(row, 'pieces') },
        { key: 'avgAge', header: 'Showroom Age', align: 'right', render: (row) => stockNumber(row, 'avgAge', ' d') },
        { key: 'avgAgeHo', header: 'HO Age', align: 'right', render: (row) => stockNumber(row, 'avgAgeHo', ' d') },
        { key: 'health', header: 'Dead Stock by Category', render: (row) => <DeadCats row={row} /> },
    ];
    const listCard = (row) => ({
        title: <span title={row.name}>{row.name || row.code}</span>,
        meta: covered(row) ? row.code : `${row.code || ''} · ${coverageLabel(row)}`,
        fields: [
            { label: 'Stock value', value: stockValue(row) },
            { label: 'Pieces', value: stockNumber(row, 'pieces') },
            { label: 'Showroom age', value: stockNumber(row, 'avgAge', ' d') },
            { label: 'HO age', value: stockNumber(row, 'avgAgeHo', ' d') },
            { label: 'Dead stock', value: <DeadCats row={row} /> },
        ],
    });
    const summaryError = summaryQ.error || summaryQ.backgroundError;
    /* The coverage warning must survive a /stock/summary outage. Summary is
       the heaviest of the four calls; when it failed, this banner silently
       vanished while the KPI cards kept showing house totals built from only
       the covered showrooms — "looks complete, isn't", the exact failure the
       banner exists to prevent. /stock/overview-insights carries its own
       coverage envelope, so fall back to it, and when NEITHER has loaded say
       coverage is unknown rather than rendering nothing. */
    const summaryMissing = (summary?.byBranch || []).filter((row) => row.coverage === false);
    const missingLabels = summaryMissing.length
        ? summaryMissing.map((row) => `${row.branch_code || row.code}: ${coverageLabel(row)}`)
        : (data?.coverage?.missingShowrooms || []).map((b) => `${b.code}: No data`);
    const coverageUnknown = !summary?.byBranch && !data?.coverage;
    const latestSnapshot = summary?.recentDays?.[0]?.snapshot_date?.slice(0, 10);
    const postureReady = !!data || !overviewQ.loading;
    const reviewDate = `?date=${encodeURIComponent(date)}`;

    return (
        <PageContainer className="page stx stock-dashboard-page">
            <div className="sov-toolbar" role="group" aria-label="Snapshot date">
                <AppDatePicker value={date} max={todayYMD()}
                    onChange={(next) => next && setDate(next)} label="Snapshot date" />
                <div className="sov-toolbar__end">
                    {summary?.lastRun && <span className="stx-lastrun" title="Last pipeline run"><IconClock size={12} />{summary.lastRun.source} · {fmtTime(summary.lastRun.created_at)}</span>}
                    <AppButton variant="secondary" size="sm" icon={<IconRefresh size={15} />} onClick={load} loading={busy}>Refresh stock</AppButton>
                </div>
            </div>
            {summaryError && <div className="stock-notice" role="status">Stock sync details could not refresh. <AppButton variant="text" size="sm" onClick={() => summaryQ.refetch()}>Retry sync details</AppButton></div>}
            {missingLabels.length > 0 && <div className="stock-notice" role="status"><strong>Snapshot coverage</strong><span>{missingLabels.join(' · ')}. Check coverage before planning a purchase.</span></div>}
            {coverageUnknown && <div className="stock-notice" role="status"><strong>Snapshot coverage unknown</strong><span>Showroom coverage could not be loaded. Do not treat these totals as complete stock.</span></div>}
            {data?.alerts?.map((alert, index) => <div key={index} className={`stx-alert is-${alert.level}`} role="status">{alert.message}</div>)}
            {overviewQ.backgroundError && <div className="stock-notice" role="status">Showing the last loaded stock for {prettyDate(date)}. Refresh failed; retry before ordering.</div>}

            <AsyncContentRegion busy={busy} ready={postureReady} minHeight="calc(var(--control-height-md) * 8)" skeleton={<SkRows rows={6} />}>
                {!data && !overviewQ.loading ? <EntityEmptyState title="Could not load stock overview" hint="Check your connection and try again. Other stock sections can still load below." action={<AppButton variant="secondary" onClick={() => overviewQ.refetch()}>Retry overview</AppButton>} /> : data && <>
                    {Number(totals?.pieces) === 0 && <div className="stock-notice"><strong>{totals?.pieces == null ? 'Stock snapshot is unavailable' : 'No stock in this snapshot'}</strong><span>Select a date with available stock before reviewing shortages.</span>{latestSnapshot && latestSnapshot !== date && <AppButton variant="secondary" size="sm" onClick={() => setDate(latestSnapshot)}>View {prettyDate(latestSnapshot)}</AppButton>}</div>}
                    <ResponsiveGrid mobile={2} tablet={4} desktop={4} className="stock-posture">
                        <KpiCard accent="neutral" icon={<IconReports size={16} />} label="Stock Value" value={totals?.value == null ? 'No data' : compactRs(totals.value)} title={totals?.value == null ? '' : fullRs(totals.value)} sub={`${data?.coverage ? `${fullN(data.coverage.coveredShowrooms)} of ${fullN(data.coverage.eligibleShowrooms)} trading showrooms covered` : summary?.byBranch ? `${fullN(summary.byBranch.length)} registered showrooms` : 'Coverage unknown'} · ${totals?.vendors == null ? 'No vendor data' : `${fullN(totals.vendors)} vendors`}`} />
                        <KpiCard accent="neutral" icon={<IconBox size={16} />} label="Total Pieces" value={totals?.pieces == null ? 'No data' : countFormat.format(Number(totals.pieces))} title={totals?.pieces == null ? '' : fullN(totals.pieces)} sub={`${totals?.categories == null ? 'No category data' : `${fullN(totals.categories)} categories`} · ${prettyDate(date)}`} />
                        <KpiCard accent="neutral" icon={<IconLayers size={16} />} label="Dead Stock Value" value={totals?.value == null ? 'No data' : compactRs(deadHouse.value)} title={totals?.value == null ? '' : fullRs(deadHouse.value)} sub={totals?.value == null ? 'Awaiting stock snapshot' : `${fullN(deadHouse.pct, 1)}% of stock value · 365+ days`} />
                        <KpiCard accent="neutral" icon={<IconClock size={16} />} label="Avg Showroom Age" value={totals?.avgAge == null ? 'No data' : `${fullN(totals.avgAge)} d`} sub="Time held in the current showroom" />
                    </ResponsiveGrid>
                </>}
            </AsyncContentRegion>

            <Section id="stock-decisions" title="Stock Decisions" sub="Review shortages, existing orders and excess before buying">
                <ResponsiveGrid mobile={1} tablet={3} desktop={3} className="stock-decisions">
                    <article><h3>Replenish by Norm</h3><p>Review branch shortages by product and weight or carat slab. Open a norm number to find matching vendor pieces.</p><div className="stock-decision-links">{[['gold-plain', 'Gold'], ['diamond-jewellery', 'Diamond'], ['pjws', 'PJWS']].map(([main, label]) => <AppButton variant="secondary" size="sm" key={main} to={`/stock/norms/${main}${reviewDate}`}>{label} norms</AppButton>)}</div></article>
                    <article><h3>Review Before Reordering</h3><p>Check pending and sent orders, then compare shortages with excess pieces in other showrooms before adding new stock.</p><AppButton variant="text" size="sm" to="/vendors/orders">Review orders</AppButton></article>
                    <article><h3>Act on Ageing Stock</h3><p>{worstDeadCategory ? `${worstDeadCategory.label} has the highest dead-stock share at ${fullN(worstDeadCategory.deadPct, 1)}%. Review its oldest pieces for transfer or clearance.` : 'Review pieces held over 180 days for selling focus, over 270 days for clearance review and over 365 days as dead stock.'}</p><AppButton variant="text" size="sm" to={`/stock/${CATEGORY_ROUTES[worstDeadCategory?.key] || 'gold-plain'}${reviewDate}`}>Review stock age</AppButton></article>
                </ResponsiveGrid>
            </Section>

            <StockMovementSummary date={date} />
            <StockOrderSummary />

            <Section id="stx-cats" title="Category Age Profile" sub={`Value held by age · ${prettyDate(date)}`}>
                <AppDataTable className="stock-category-table" columns={categoryColumns} rows={categories} caption="Category age profile" getRowId={(row) => row.key}
                    loading={overviewQ.loading} error={!data && !overviewQ.loading ? 'The category profile could not load. Check your connection and retry.' : null} onRetry={() => overviewQ.refetch()}
                    emptyTitle="No category stock in this snapshot" emptyMessage="Select another snapshot date to review stock age."
                    mobileCard={(row) => ({ title: categoryColumns[0].render(row), meta: stockValue(row), fields: [
                        { label: 'Pieces', value: stockNumber(row, 'pieces') }, { label: 'Weight / carat', value: stockNumber(row, 'weight', ` ${row.unit}`) },
                        { label: 'Avg age', value: stockNumber(row, 'avgAge', ' d') }, { label: 'Dead stock', value: categoryColumns[5].render(row) },
                        { label: 'Age mix', value: <AgeMixValues buckets={row.buckets} /> },
                    ] })} />
                {totals?.pieces != null && categories.length > 0 && <div className="stock-table-total"><strong>Total</strong><span title={fullRs(totals?.value)}>{compactRs(totals?.value)}</span><span>{fullN(totals?.pieces)} pcs</span><span>{fullN(deadHouse.pct, 1)}% dead by value</span></div>}
                <AgeLegend />
            </Section>

            <Section id="stx-showrooms" title="Showroom Stock" sub={br ? `${fullN(br.total)} showrooms · ${prettyDate(date)}` : 'Snapshot coverage by showroom'}>
                <AppFilterBar mobileTitle="Showroom filters" activeFilters={brQ ? [{ key: 'q', label: brQ, onRemove: () => { setBrQ(''); setBrDQ(''); setBrPage(1); } }] : []} actions={<>{reloadBtn(loadBr, busyBr)}{exportBtn('branches')}</>}>
                    <AppSearchBar value={brQ} onChange={(value) => { setBrQ(value); setBrPage(1); if (!value) setBrDQ(''); }} placeholder="Search showroom…" ariaLabel="Search showroom" />
                    <SortSelect value={brSortBy} onChange={(value) => { setBrSortBy(value); setBrPage(1); }} />
                </AppFilterBar>
                {brQuery.backgroundError && <div className="stock-notice" role="status">Showroom refresh failed. Showing the last loaded snapshot.</div>}
                <AppDataTable className="stock-operational-table" columns={listColumns('branches')} rows={br?.rows || []} caption="Showroom stock" getRowId={(row) => row.branchId || row.code}
                    loading={brQuery.loading} refreshing={busyBr && !!br} error={!br && !brQuery.loading ? 'Showroom stock could not load. Check your connection and retry.' : null} onRetry={loadBr} mobileCard={listCard}
                    emptyTitle="No showrooms match" emptyMessage="Clear the search or choose another snapshot date."
                    pagination={{ page: br?.page || brPage, pageCount: br?.pages || 0, totalRecords: br?.total || 0, onChange: handleBrPage, ariaLabel: 'Showroom stock pagination' }} />
            </Section>

            <Section id="stx-vendors" title="Vendor Stock" sub={vn ? `${fullN(vn.total)} vendors · ${prettyDate(date)}` : 'Stock held by supplier'}>
                <AppFilterBar mobileTitle="Vendor filters" activeFilters={vnQ ? [{ key: 'q', label: vnQ, onRemove: () => { setVnQ(''); setVnDQ(''); setVnPage(1); } }] : []} actions={<>{reloadBtn(loadVn, busyVn)}{exportBtn('vendors')}</>}>
                    <AppSearchBar value={vnQ} onChange={(value) => { setVnQ(value); setVnPage(1); if (!value) setVnDQ(''); }} placeholder="Search vendor…" ariaLabel="Search vendor" />
                    <SortSelect value={vnSortBy} onChange={(value) => { setVnSortBy(value); setVnPage(1); }} />
                </AppFilterBar>
                {vnQuery.backgroundError && <div className="stock-notice" role="status">Vendor refresh failed. Showing the last loaded snapshot.</div>}
                <AppDataTable className="stock-operational-table" columns={listColumns('vendors')} rows={vn?.rows || []} caption="Vendor stock" getRowId={(row) => row.name}
                    loading={vnQuery.loading} refreshing={busyVn && !!vn} error={!vn && !vnQuery.loading ? 'Vendor stock could not load. Check your connection and retry.' : null} onRetry={loadVn} mobileCard={listCard}
                    emptyTitle="No vendors match" emptyMessage="Clear the search or choose another snapshot date."
                    pagination={{ page: vn?.page || vnPage, pageCount: vn?.pages || 0, totalRecords: vn?.total || 0, onChange: handleVnPage, ariaLabel: 'Vendor stock pagination' }} />
            </Section>
        </PageContainer>
    );
};

export default StockDashboard;
