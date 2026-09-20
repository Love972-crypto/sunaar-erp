/* Stock Overview — the owner's stock console.
 *
 * Answers, in order: house stock posture (value, pieces, dead %, age),
 * CATEGORY age profile (where ₹ is stuck, 5-bucket scale),
 * SHOWROOM-wise stock (code-keyed, dead-by-category), VENDOR-wise stock.
 *
 * Data: /stock/overview-insights + /stock/summary (totals, categories,
 * alerts, last run) + /stock/overview/branches + /stock/overview/vendors
 * (paginated, searchable, sortable). 100% of the old page's fetches,
 * filters and sorts are preserved; each list exports as a server Excel
 * workbook with the on-screen search and sort (U245). The presentation
 * uses shared KPI, table, mobile card, filter, and attached pagination
 * components with explicit source coverage and unknown values.
 * Styles: styles/stock-pages.css (.stx namespace).
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';

import { stockApi } from '../../api/stock.js';
import { useApiQuery, useApiQueries } from '../../hooks/useApiQuery.js';
import {
    IconRefresh, IconDownload, IconClock,
    IconBox, IconLayers, IconReports,
} from '../../components/ui/Icons.jsx';
import {
    AppButton,
    AppDropdown,
    AppDatePicker,
    AppDataTable,
    MobileDataCard,
    PageContainer,
    ResponsiveGrid,
    AppFilterBar,
    AppSearchBar,
    KpiCard,
    MetricSplit,
    SectionCard as Section,
} from '../../components/shared/index.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { saveWorkbook, readBlobError } from '../../utils/workbookDownload.js';
import { prettyDate } from '../../utils/numberFormat.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { stockToday as todayYMD, stockNumber, stockMoney as compactRs, stockMoneyTitle as fullRs, stockNumberLabel as fullN, stockPercentLabel as formatPct, stockCsvNumber, stockDecimalSum, stockRatio, stockStateLabel, stockCoverageText } from '../../utils/stockReporting.js';
import '../../styles/stock-pages.css';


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
    { key: 'normal',    label: 'Normal',    loDays: 0,   hiDays: 90,   color: 'var(--stx-normal)' },
    { key: 'monitor',   label: 'Monitor',   loDays: 90,  hiDays: 180,  color: 'var(--stx-monitor)' },
    { key: 'push',      label: 'Push',      loDays: 180, hiDays: 270,  color: 'var(--stx-push)' },
    { key: 'clearance', label: 'Clearance', loDays: 270, hiDays: 365,  color: 'var(--stx-clearance)' },
    { key: 'dead',      label: 'Dead',      loDays: 365, hiDays: null, color: 'var(--stx-dead)' },
].map((b) => ({
    ...b,
    range: b.hiDays === null ? `${b.loDays}+ d` : `${b.loDays}–${b.hiDays} d`,
}));

/* The validated category tokens (styles/theme.css, light and dark), the same
 * colours Sales uses. Keyed by the slugs the stock API sends
 * (insights.service.js: 'gold-plain', 'diamond', 'pjws', 'other'). */
const CAT_COLORS = {
    'gold-plain': 'var(--color-category-gold)',
    diamond: 'var(--color-category-diamond)',
    pjws: 'var(--color-category-pjws)',
    other: 'var(--color-category-others)',
};

const riskTone = (pct) => {
    if (stockNumber(pct) == null) return 'empty';
    if (Number(pct) > 25) return 'bad';
    if (Number(pct) > 12) return 'warn';
    return 'good';
};

const visiblePct = formatPct;
const compactMeasure = new Intl.NumberFormat('en-IN',{notation:'compact',maximumFractionDigits:2});

const deadValueOf = (category) =>
    category?.deadValue ?? category?.buckets?.dead?.value ?? null;

const categoryBreakdown = (row = {}) => ([
    { key: 'gold', label: 'Gold', unit: 'g', metric: row.gold || {} },
    { key: 'diamond', label: 'Dia', unit: 'ct', metric: row.diamond || {} },
    { key: 'pjws', label: 'PJWS', unit: 'g', metric: row.pjws || {} },
    { key: 'other', label: 'Other', unit: 'g', metric: row.other || {} },
]);

/* ─── Tiny page-local pieces (sov vocabulary) ───────────────────────── */

const ShareBar = ({ pct }) => (
    <span className="sov-sharebar" aria-hidden>
        <span className="sov-sharebar__fill" style={{ width: `${Math.max(0, Math.min(100, Number(pct) || 0))}%` }} />
    </span>
);

const RiskChip = ({ pct }) => (
    <span className={`stx-risk is-${riskTone(pct)}`}>{stockNumber(pct)==null ? 'No data' : `${fullN(pct,1)}% dead`}</span>
);

/* Five-bucket aging split with percentages visible in every row. */
const AgeMixValues = ({ buckets, basis = 'weight' }) => {
    const safe = buckets || {};
    const hasData = AGE_BUCKETS_UI.some((bucket) => safe[bucket.key]);
    if (!hasData) {
        return <MetricSplit items={[]} ariaLabel={'Age mix percentages by '+basis} />;
    }

    const items = AGE_BUCKETS_UI.map((bucket) => {
        const pct = stockNumber(safe[bucket.key]?.pct);
        const value = safe[bucket.key]?.value ?? null;
        return {
            key: bucket.key,
            label: bucket.key === 'clearance' ? 'Clear' : bucket.label,
            value: visiblePct(pct),
            color: bucket.color,
            title: `${bucket.label} ${bucket.range}: ${visiblePct(pct)} by ${basis} (${fullRs(value)})`,
        };
    });

    return (
        <MetricSplit
            items={items}
            className="stx-age-values"
            ariaLabel={'Age mix percentages by '+basis}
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
                return <span key={key} className="stx-deadcat is-empty" title={`${label}: ${stockNumber(metric?.weight)==null ? 'No data' : 'No stock'}`}><em>{label}</em>—</span>;
            }
            return (
                <span
                    key={key}
                    className={`stx-deadcat is-${riskTone(metric.pct)}`}
                    title={`${label}: ${stockCsvNumber(metric.dead)||'No data'} ${unit} dead of ${stockCsvNumber(metric.weight)||'No data'} ${unit} (${fullN(metric.pct, 1)}%)`}
                >
                    <em>{label}</em>{fullN(metric.pct, 1)}%
                </span>
            );
        })}
    </span>
);

/* Source exceptions from the report coverage. Unmapped codes are sent to
   admin and inventory only; duplicate tags stay within the viewer's roster. */
const tagCount = (value) => `${fullN(value)} ${Number(value) === 1 ? 'tag' : 'tags'}`;
const SourceExceptions = ({ coverage, date }) => {
    const unmapped = Array.isArray(coverage?.unmappedSourceCodes) ? coverage.unmappedSourceCodes : [];
    const duplicates = stockNumber(coverage?.sameDayDuplicateTags?.tags);
    if (!unmapped.length && !(duplicates > 0)) return null;
    return (
        <div className="stx-alerts" role="status" aria-label="Stock source exceptions">
            {unmapped.length > 0 && (
                <div className="stx-alert is-warn">
                    Source codes outside the showroom roster. Their pieces are stored but not counted in any showroom.
                    <span style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-1)', marginTop: 'var(--space-1)' }}>
                        {unmapped.map((item) => (
                            <span key={item.code ?? 'blank'} className="stx-risk is-warn"
                                title={`${item.code || 'Blank source code'}: ${tagCount(item.tags)} on ${prettyDate(date)}`}>
                                {item.code || 'Blank code'} · {tagCount(item.tags)}
                            </span>
                        ))}
                    </span>
                </div>
            )}
            {duplicates > 0 && (
                <div className="stx-alert is-warn">
                    {`${tagCount(duplicates)} ${duplicates === 1 ? 'appears' : 'appear'} under more than one showroom on ${prettyDate(date)}. `
                        + 'Pieces moved or sold between same-day fetches may be counted twice.'}
                </div>
            )}
        </div>
    );
};

const SortSelect = ({ value, onChange, options = SORT_OPTIONS }) => (
    <AppDropdown className="stx-selectwrap" label="Sort" aria-label="Sort records"
        value={value} onChange={onChange} options={options} searchable={false} allowClear={false} />
);

/* ─── Page ──────────────────────────────────────────────────────────── */

export const StockDashboard = () => {
    usePageHeaderSet({
        label: 'Stock',
        title: 'Stock Overview',
        tag: 'Inventory health across your showrooms and categories.',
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
    const exportLock = useRef(false);
    const exportEpoch = useRef(0);
    useEffect(() => {
        exportEpoch.current += 1; exportLock.current=false;setBusyExport(null);
        return () => {exportEpoch.current += 1;exportLock.current=false;};
    }, [user?.id,user?.sub,user?.account_type,date]);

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
    const load = () => Promise.all([coreQ.refetchAll(),brQuery.refetch(),vnQuery.refetch()]);

    /* Every selected scope has a distinct key. Old-scope rows are not shown
       while a different date, search, sort, or page loads. */
    const brQuery = useApiQuery(
        ['stock', 'overview-branches', { date, page: brPage, perPage: PAGINATION_PAGE_SIZE, q: brDebouncedQ, sortBy: brSortBy }],
        () => stockApi.overviewBranches({ date, page: brPage, perPage: PAGINATION_PAGE_SIZE, q: brDebouncedQ, sortBy: brSortBy }),
        { refetchInterval: 60_000 },
    );
    const br = brQuery.data;
    const busyBr = brQuery.isFetching;
    const brError = brQuery.error;
    const loadBr = () => brQuery.refetch();

    const vnQuery = useApiQuery(
        ['stock', 'overview-vendors', { date, page: vnPage, perPage: PAGINATION_PAGE_SIZE, q: vnDebouncedQ, sortBy: vnSortBy }],
        () => stockApi.overviewVendors({ date, page: vnPage, perPage: PAGINATION_PAGE_SIZE, q: vnDebouncedQ, sortBy: vnSortBy }),
        { refetchInterval: 60_000 },
    );
    const vn = vnQuery.data;
    const busyVn = vnQuery.isFetching;
    const vnError = vnQuery.error;
    const loadVn = () => vnQuery.refetch();

    const refreshError = coreQ.refreshError || brQuery.refreshError || vnQuery.refreshError;
    const mixedVersions = new Set([data,summary,br,vn].map(report=>report?.sourceVersion).filter(Boolean)).size>1;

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

    /* Server XLSX export of a list (requireExport('stock')), built from the
       same list service in one read snapshot, with the search and sort the
       screen shows. */
    const exportSection = async (kind) => {
        if (!allowExport || exportLock.current) return;
        const epoch=exportEpoch.current;
        exportLock.current = true;
        setBusyExport(kind);
        try {
            if ((kind==='branches' && brQ.trim()!==brDebouncedQ)||(kind==='vendors' && vnQ.trim()!==vnDebouncedQ)) throw new Error('Wait for the search to finish before exporting.');
            const request = {
                branches: { run: stockApi.overviewBranchesExportXlsx, params: { date, q: brDebouncedQ, sortBy: brSortBy }, shown: br, fallback: `stock-showrooms-overview-${date}.xlsx` },
                vendors:  { run: stockApi.overviewVendorsExportXlsx,  params: { date, q: vnDebouncedQ, sortBy: vnSortBy }, shown: vn, fallback: `stock-vendors-overview-${date}.xlsx` },
            }[kind];
            if (!request) return;
            /* A loaded list that shows no rows has nothing to export. */
            if (request.shown && stockNumber(request.shown.total) === 0) {
                toast.error('Nothing to export for this selection.');
                return;
            }
            const response = await request.run(request.params);
            if(epoch!==exportEpoch.current) return;
            saveWorkbook(response, request.fallback);
            toast.success('Excel report downloaded.');
        } catch (err) {
            if(epoch===exportEpoch.current) toast.error(getApiErrorMessage(await readBlobError(err), 'Export failed.'));
        } finally {
            if(epoch===exportEpoch.current) {exportLock.current=false;setBusyExport(null);}
        }
    };

    /* ── derived ── */
    const totals = data?.totals;
    const categories = data?.categories || [];

    /* Only categories with stock AND a known dead % can be "worst". An
       unknown dead % (null weight basis) is not 0% — it is excluded, and
       when nothing qualifies the KPI falls back to the plain stuck line. */
    const worstDeadCategory = useMemo(() => {
        const cats = categories.filter((c) => Number(stockNumber(c.pieces)) > 0 && stockNumber(c.deadPct) != null);
        if (!cats.length) return null;
        return [...cats].sort((a, b) => Number(b.deadPct) - Number(a.deadPct))[0];
    }, [categories]);

    /* House dead position — ₹ across all categories' dead buckets. */
    const deadHouse = useMemo(() => {
        const deadValue = stockDecimalSum(categories.map(deadValueOf));
        const totalValue = stockNumber(totals?.value);
        return { value: deadValue, pct: stockRatio(deadValue,totalValue) };
    }, [categories, totals]);

    /* Overall age mix by VALUE (₹ tied per bucket, summed across cats). */
    const houseBuckets = useMemo(() => {
        const out = {};

        for (const b of AGE_BUCKETS_UI) {
            const v = stockDecimalSum(categories.map(c => c?.buckets?.[b.key]?.value));
            out[b.key] = { value: v };

        }
        const total = stockDecimalSum(Object.values(out).map(bucket => bucket.value));
        for (const b of AGE_BUCKETS_UI) {
            out[b.key].pct = stockRatio(out[b.key].value,total);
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

    const measure = (value,unit='',digits=0) => stockNumber(value)==null ? 'No data' : <span title={`${stockCsvNumber(value)}${unit ? ` ${unit}` : ''}`}>
        {Math.abs(Number(value))>=1000 ? compactMeasure.format(Number(value)) : fullN(value,digits)}{unit ? ` ${unit}` : ''}
    </span>;
    const moneyCell = (value,max) => <span className="stock-dashboard__money" title={fullRs(value)}>
        {stockNumber(value)!=null && <ShareBar pct={stockRatio(value,max)} />}{compactRs(value)}
    </span>;
    const branchIdentity = row => <span className="stock-dashboard__identity">
        <span className="sov-code">{row.code}</span><span title={row.name}>{row.name || row.code}<small className="stx-coverage-state">{stockStateLabel(row.state)}</small></span>
    </span>;
    const vendorIdentity = row => <span title={row.name}>{row.name || 'Vendor'}</span>;
    const categoryIdentity = row => <span className="stock-dashboard__identity">
        {!row.isTotal && <span className="stx-bdot" style={{background:CAT_COLORS[row.key]}} aria-hidden />}
        <span className={row.isTotal?'stock-dashboard__total':''}>{row.label}</span>
    </span>;
    const commonColumns = max => [
        {key:'value',header:'Stock value',align:'right',render:row=>moneyCell(row.value,max)},
        {key:'pieces',header:'Pieces',align:'right',render:row=><span title={stockCsvNumber(row.pieces)}>{measure(row.pieces)}</span>},
        {key:'avgAge',header:'Showroom age',align:'right',render:row=>measure(row.avgAge,'d')},
        {key:'avgAgeHo',header:'HO age',align:'right',render:row=>measure(row.avgAgeHo,'d')},
        {key:'dead',header:'Dead stock by category',render:row=><DeadCats row={row} />},
    ];
    const branchColumns=[{key:'branch',header:'Showroom',render:branchIdentity},...commonColumns(maxBrValue)];
    const vendorColumns=[{key:'name',header:'Vendor',render:vendorIdentity},...commonColumns(maxVnValue)];
    const categoryRows=categories.length?[...categories,{key:'total',label:'Total',isTotal:true,value:totals?.value,pieces:totals?.pieces,
        weight:null,unit:'',avgAge:totals?.avgAge,deadPct:deadHouse.pct,buckets:houseBuckets}]:[];
    const categoryColumns=[
        {key:'category',header:'Category',render:categoryIdentity},
        {key:'value',header:'Stock value',align:'right',render:row=>moneyCell(row.value,maxCatValue)},
        {key:'pieces',header:'Pieces',align:'right',render:row=>measure(row.pieces)},
        {key:'weight',header:'Weight / carat',align:'right',render:row=><span title={row.isTotal?'Different units are not added together.':`${stockCsvNumber(row.weight)} ${row.unit}`}>{row.isTotal?'Mixed units':measure(row.weight,row.unit,2)}</span>},
        {key:'avgAge',header:'Showroom age',align:'right',render:row=>measure(row.avgAge,'d')},
        {key:'dead',header:'Dead stock',render:row=><RiskChip pct={row.deadPct} />},
        {key:'ageMix',header:'Age mix',render:row=><div title={row.isTotal?'Percentages by stock value across categories':'Percentages by '+(row.unit==='ct'?'carat':'weight')}><AgeMixValues buckets={row.buckets} basis={row.isTotal?'stock value':row.unit==='ct'?'carat':'weight'} /></div>},
    ];
    const stockMobileCard = (row,isBranch) => <MobileDataCard
        title={isBranch?branchIdentity(row):vendorIdentity(row)}
        meta={isBranch?null:'Observed vendor stock'}
        fields={[
            {label:'Stock value',value:<span title={fullRs(row.value)}>{compactRs(row.value)}</span>},
            {label:'Pieces',value:measure(row.pieces)},
            {label:'Showroom age',value:measure(row.avgAge,'d')},
            {label:'HO age',value:measure(row.avgAgeHo,'d')},
            {label:'Dead by category',value:<DeadCats row={row} />},
        ]} />;
    const categoryMobileCard = row => <MobileDataCard title={categoryIdentity(row)} fields={[
        {label:'Stock value',value:<span title={fullRs(row.value)}>{compactRs(row.value)}</span>},
        {label:'Pieces',value:measure(row.pieces)},
        {label:'Weight / carat',value:row.isTotal?'Mixed units':measure(row.weight,row.unit,2)},
        {label:'Showroom age',value:measure(row.avgAge,'d')},
        {label:'Dead stock',value:<RiskChip pct={row.deadPct} />},
        {label:'Age mix by '+(row.isTotal?'value':row.unit==='ct'?'carat':'weight'),value:<AgeMixValues buckets={row.buckets} basis={row.isTotal?'stock value':row.unit==='ct'?'carat':'weight'} />},
    ]} />;

    const exportBtn = (kind) => allowExport && (
        <AppButton variant="secondary" size="sm"
            type="button"
            className="stock-dashboard__icon-button"
            onClick={() => exportSection(kind)}
            disabled={Boolean(busyExport)}
            aria-label="Download Excel"
            title="Download Excel"
            icon={<IconDownload size={14} />}
        />
    );

    const reloadBtn = (onClick, sectionBusy) => (
        <AppButton variant="secondary" size="sm"
            type="button"
            className="stock-dashboard__icon-button"
            onClick={onClick}
            disabled={sectionBusy}
            aria-label="Reload"
            title="Reload"
         icon={<IconRefresh size={14} />} />
    );

    return (
        <PageContainer as="div" className="page stx stock-dashboard-page">

            {/* ── Toolbar — snapshot date · refresh · last run ── */}
            <div className="sov-toolbar" role="group" aria-label="Snapshot date">
                <div className="sov-toolbar__dates">
                    <AppDatePicker label="Snapshot date" value={date} max={todayYMD()} onChange={value => value && setDate(value)} />
                </div>
                <div className="sov-toolbar__end">
                    {summary?.lastRun && (
                        <span className="stx-lastrun" title="Last pipeline run">
                            <IconClock size={12} />
                            {summary.lastRun.source} · {fmtTime(summary.lastRun.created_at)}
                        </span>
                    )}
                    <AppButton variant="secondary" size="sm"
                        type="button"
                        className="stock-dashboard__icon-button"
                        onClick={() => load(date)}
                        disabled={busy}
                        aria-label="Refresh"
                        title="Refresh"
                        icon={<IconRefresh size={15} />}
                    />
                </div>
            </div>

            {(refreshError || mixedVersions) && <div className="stx-alerts" role="alert"><div className="stx-alert is-warn">{refreshError ? `Refresh failed. Showing the last loaded stock. ${refreshError}` : 'Stock changed between sections. Refresh all sections to compare the same source.'}</div></div>}
            {loadError && (
                <div className="stx-alerts">
                    <div className="stx-alert is-warn">{loadError}</div>
                </div>
            )}

            <div className="stx-alerts" role="status"><div className={`stx-alert is-${data?.coverage?.complete ? 'info' : 'warn'}`}>{data ? stockCoverageText(data.coverage) : loadError ? 'Stock coverage could not be loaded.' : 'Loading stock coverage…'}{Number(totals?.unknownAgePieces)>0 && ` ${fullN(totals.unknownAgePieces)} ${Number(totals.unknownAgePieces)===1?"piece has":"pieces have"} no valid age.`}{Number(totals?.unclassifiedPieces)>0 && ` ${fullN(totals.unclassifiedPieces)} pieces need category mapping.`}</div></div>
            <SourceExceptions coverage={data?.coverage} date={date} />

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
            <ResponsiveGrid mobile={2} tablet={4} desktop={4} className="stock-dashboard__kpis">
                <KpiCard
                    accent="indigo"
                    icon={<IconReports size={16} />}
                    label="Stock Value"
                    value={!data&&!loadError ? 'Loading…' : compactRs(totals?.value)}
                    title={fullRs(totals?.value)}
                    sub={`${fullN(totals?.branches)} showrooms · ${fullN(totals?.vendors)} vendors`}
                />
                <KpiCard
                    accent="blue"
                    icon={<IconBox size={16} />}
                    label="Total Pieces"
                    value={!data&&!loadError ? 'Loading…' : measure(totals?.pieces)}
                    sub={`tags counted · ${fullN(totals?.categories)} categories`}
                />
                <KpiCard
                    accent="rose"
                    icon={<IconLayers size={16} />}
                    label="Dead Stock"
                    value={!data&&!loadError ? 'Loading…' : stockNumber(deadHouse.pct)==null ? 'No data' : `${fullN(deadHouse.pct,1)}%`}
                    title={fullRs(deadHouse.value)}
                    sub={worstDeadCategory
                        ? `${compactRs(deadHouse.value)} stuck · worst: ${worstDeadCategory.label} ${fullN(worstDeadCategory.deadPct, 1)}%`
                        : `${compactRs(deadHouse.value)} stuck over 365 d`}
                />
                <KpiCard
                    accent="teal"
                    icon={<IconClock size={16} />}
                    label="Avg Age"
                    value={!data&&!loadError ? 'Loading…' : measure(totals?.avgAge,'d')}
                    sub="for this showroom snapshot"
                />
            </ResponsiveGrid>

            <Section id="stx-cats" title="Category Age Profile" sub={`value tied per age bucket · ${prettyDate(date)}`}>
                <AppDataTable caption="Category age profile" columns={categoryColumns} rows={categoryRows}
                    getRowId={row=>row.key} mobileCard={categoryMobileCard} density="compact" minRows={5}
                    loading={!data&&!loadError} refreshing={Boolean(data&&busy)} error={loadError} onRetry={load}
                    emptyTitle="No category observations" emptyMessage="Choose another snapshot date or review source coverage." />
                <AgeLegend />
            </Section>

            <Section id="stx-showrooms" title="Showroom Stock" sub={`${fullN(br?.total)} showrooms · current roster`}
                right={<AppFilterBar labelPlacement="inline" mobileTitle="Showroom filters" activeCount={Number(Boolean(brQ))+Number(brSortBy!=='pieces')}
                    onReset={()=>{setBrQ('');setBrSortBy('pieces');}} actions={<>{reloadBtn(loadBr,busyBr)}{exportBtn('branches')}</>}>
                    <AppSearchBar value={brQ} onChange={setBrQ} placeholder="Search showroom…" ariaLabel="Search showroom" />
                    <SortSelect value={brSortBy} onChange={setBrSortBy} />
                </AppFilterBar>}>
                <AppDataTable caption="Showroom stock" columns={branchColumns} rows={br?.rows || []}
                    getRowId={row=>row.branchId} mobileCard={row=>stockMobileCard(row,true)} minRows={15}
                    loading={!br&&!brError} refreshing={Boolean(br&&busyBr)} error={brError} onRetry={loadBr}
                    emptyTitle="No showrooms match" emptyMessage="Clear the search to see every showroom in your roster."
                    pagination={{page:br?.page || brPage,pageCount:br?.pages || 0,totalRecords:br?.total || 0,
                        onChange:handleBrPage,ariaLabel:'Showroom stock pagination'}} />
            </Section>

            <Section id="stx-vendors" title="Vendor Stock" sub={`${fullN(vn?.total)} vendors · all categories`}
                right={<AppFilterBar labelPlacement="inline" mobileTitle="Vendor filters" activeCount={Number(Boolean(vnQ))+Number(vnSortBy!=='pieces')}
                    onReset={()=>{setVnQ('');setVnSortBy('pieces');}} actions={<>{reloadBtn(loadVn,busyVn)}{exportBtn('vendors')}</>}>
                    <AppSearchBar value={vnQ} onChange={setVnQ} placeholder="Search vendor…" ariaLabel="Search vendor" />
                    <SortSelect value={vnSortBy} onChange={setVnSortBy} />
                </AppFilterBar>}>
                <AppDataTable caption="Vendor stock" columns={vendorColumns} rows={vn?.rows || []}
                    getRowId={row=>row.name} mobileCard={row=>stockMobileCard(row,false)} minRows={15}
                    loading={!vn&&!vnError} refreshing={Boolean(vn&&busyVn)} error={vnError} onRetry={loadVn}
                    emptyTitle="No vendor observations" emptyMessage="Clear the search or choose another snapshot date."
                    pagination={{page:vn?.page || vnPage,pageCount:vn?.pages || 0,totalRecords:vn?.total || 0,
                        onChange:handleVnPage,ariaLabel:'Vendor stock pagination'}} />
            </Section>
        </PageContainer>
    );
};

export default StockDashboard;
