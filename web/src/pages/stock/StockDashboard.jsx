import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';

import { stockApi } from '../../api/stock.js';
import {
    IconBox, IconLayers, IconCircle, IconClock,
    IconRotate, IconSearch, IconDownload,
} from '../../components/ui/Icons.jsx';
import { DateDisplayField } from '../../components/ui/DateDisplayField.jsx';
import { AsyncContentRegion } from '../../components/ui/AsyncContentRegion.jsx';
import {
    AppButton,
    AppInput,
    AppPagination,
    EntityCard,
    EntityEmptyState,
    EntityFilterPopover,
    EntitySkeletonList,
    EntityToolbar,
} from '../../components/shared/index.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { toCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';

const todayYMD = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const PAGE_SIZE = 20;

const fmtN = (n, digits = 0) =>
    Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: digits });

const fmtCompact = (n, digits = 2) =>
    new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: digits }).format(Number(n || 0));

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

const CAT_ICON = {
    'gold-plain': IconCircle,
    diamond: IconLayers,
    pjws: IconLayers,
    other: IconBox,
};

const CAT_ROUTE = {
    'gold-plain': '/stock/gold-plain',
    diamond: '/stock/diamond',
    pjws: '/stock/pjws',
    other: '/stock/other',
};

const MetricSvg = ({ children, size = 15 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24"
         fill="none" stroke="currentColor" strokeWidth="1.7"
         strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        {children}
    </svg>
);

const IconStockTags = (props) => (
    <MetricSvg {...props}>
        <path d="M4 5h10l6 6v8H4z" />
        <path d="M14 5v6h6" />
        <path d="M8 15h8" />
        <path d="M8 18h5" />
    </MetricSvg>
);

const IconStockValue = (props) => (
    <MetricSvg {...props}>
        <path d="M7 4h10v16H7z" />
        <path d="M9 8h6" />
        <path d="M9 12h6" />
        <path d="M9 16h4" />
    </MetricSvg>
);

const IconShowrooms = (props) => (
    <MetricSvg {...props}>
        <path d="M4 10h16" />
        <path d="M5 10l1.2-5h11.6L19 10" />
        <path d="M6 10v9h12v-9" />
        <path d="M9 19v-5h6v5" />
        <path d="M7 10v2" />
        <path d="M12 10v2" />
        <path d="M17 10v2" />
    </MetricSvg>
);

const IconVendors = (props) => (
    <MetricSvg {...props}>
        <path d="M5 19V8l7-4 7 4v11" />
        <path d="M8 19v-7h8v7" />
        <path d="M10 15h4" />
        <path d="M12 4v4" />
    </MetricSvg>
);

const IconCategories = (props) => (
    <MetricSvg {...props}>
        <path d="M12 3l8 4-8 4-8-4 8-4z" />
        <path d="M4 12l8 4 8-4" />
        <path d="M4 17l8 4 8-4" />
    </MetricSvg>
);

const IconRisk = (props) => (
    <MetricSvg {...props}>
        <path d="M12 4l9 16H3z" />
        <path d="M12 9v5" />
        <path d="M12 17h.01" />
    </MetricSvg>
);

const IconAverageAge = (props) => (
    <MetricSvg {...props}>
        <circle cx="12" cy="12" r="8" />
        <path d="M12 8v5l3 2" />
    </MetricSvg>
);

const toneForPct = (pct = 0) => {
    if (Number(pct) > 25) return 'bad';
    if (Number(pct) > 12) return 'warn';
    return 'good';
};

const categoryBreakdown = (row = {}) => ([
    { key: 'gold', label: 'Gold', unit: 'g', metric: row.gold || {} },
    { key: 'diamond', label: 'Diamond', unit: 'ct', metric: row.diamond || {} },
    { key: 'pjws', label: 'PJWS', unit: 'g', metric: row.pjws || {} },
    { key: 'other', label: 'Other', unit: 'g', metric: row.other || {} },
]);

const maxDeadPct = (row) => categoryBreakdown(row).reduce((max, item) => {
    if (Number(item.metric?.weight || 0) <= 0) return max;
    return Math.max(max, Number(item.metric?.pct || 0));
}, 0);

const deadValueOf = (category) =>
    Number(category?.deadValue ?? category?.buckets?.dead?.value ?? 0) || 0;

const StockOverviewSkeleton = () => (
    <div className="stock-overview-skeleton" aria-hidden>
        <span className="stock-overview-skeleton__toolbar" />
        <div className="stock-overview-skeleton__grid">
            {Array.from({ length: 6 }).map((_, index) => (
                <span key={index} className="stock-overview-skeleton__card" />
            ))}
        </div>
        <div className="stock-overview-skeleton__reports">
            <span />
            <span />
        </div>
    </div>
);

const StockMetricCard = ({ label, value, suffix, hint, icon, tone }) => (
    <article className="stock-overview-kpi" data-tone={tone}>
        <span className="stock-overview-kpi__copy">
            <strong>
                {value}
                {suffix && <em>{suffix}</em>}
            </strong>
            <span className="stock-overview-kpi__label">{label}</span>
            <span className="stock-overview-kpi__hint">{hint}</span>
        </span>
        <span className="stock-overview-kpi__icon" aria-hidden>{icon}</span>
    </article>
);

const StockRiskPill = ({ pct }) => {
    const safePct = Number(pct || 0);
    return (
        <span className={`stock-risk-pill is-${toneForPct(safePct)}`}>
            Dead {fmtN(safePct, 1)}%
        </span>
    );
};

const DeadMetric = ({ metric = {}, unit }) => {
    if (Number(metric.weight || 0) <= 0) {
        return <span className="stock-muted-value">No stock</span>;
    }

    return (
        <span className="stock-dead-metric">
            <strong>{fmtN(metric.dead, 1)} {unit}</strong>
            <StockRiskPill pct={metric.pct} />
        </span>
    );
};

/* Action-driven 5-bucket scheme — must mirror the backend AGE_BUCKETS
   and the equivalent UI list in StockCategory.jsx. Tone strings drive
   the .is-{tone} CSS variants. `loDays`/`hiDays` are the single source
   of truth — the displayable `range` is derived so the UI never carries
   a stale hardcoded boundary. */
const AGE_BUCKETS_UI = [
    { key: 'normal',    label: 'Normal',    loDays: 0,   hiDays: 90,   tone: 'fresh'  },
    { key: 'monitor',   label: 'Monitor',   loDays: 90,  hiDays: 180,  tone: 'watch'  },
    { key: 'push',      label: 'Push',      loDays: 180, hiDays: 270,  tone: 'push'   },
    { key: 'clearance', label: 'Clearance', loDays: 270, hiDays: 365,  tone: 'clear'  },
    { key: 'dead',      label: 'Dead',      loDays: 365, hiDays: null, tone: 'dead'   },
].map((b) => ({
    ...b,
    range: b.hiDays === null ? `${b.loDays}+ d` : `${b.loDays}–${b.hiDays} d`,
}));

const DEAD_BUCKET  = AGE_BUCKETS_UI.find((b) => b.key === 'dead');
const DEAD_LO_DAYS = DEAD_BUCKET?.loDays ?? 365;

const AgeMeter = ({ buckets }) => {
    const safe = buckets || {};
    return (
        <div className="stock-age-meter"
             aria-label={AGE_BUCKETS_UI.map((b) => `${b.label} ${Number(safe[b.key]?.pct || 0)}%`).join(', ')}>
            {AGE_BUCKETS_UI.map((b) => {
                const v = Number(safe[b.key]?.pct || 0);
                return (
                    <div key={b.key} className={`stock-age-meter__row is-${b.tone}`}>
                        <span>{b.label}</span>
                        <progress value={v} max="100" />
                        <strong>{fmtN(v, 1)}%</strong>
                    </div>
                );
            })}
        </div>
    );
};

const StockBreakdownStrip = ({ row }) => (
    <div className="stock-breakdown-strip" aria-label="Dead stock by category">
        {categoryBreakdown(row).map((item) => {
            const metric = item.metric || {};
            const hasStock = Number(metric.weight || 0) > 0;
            return (
                <span key={item.key} className={`stock-breakdown-chip is-${hasStock ? toneForPct(metric.pct) : 'empty'}`}>
                    <em>{item.label}</em>
                    <strong>{hasStock ? `${fmtN(metric.dead, 1)} ${item.unit}` : '-'}</strong>
                    <small>{hasStock ? `${fmtN(metric.pct, 1)}% dead` : 'No stock'}</small>
                </span>
            );
        })}
    </div>
);

const StockSortControl = ({ value, onChange }) => {
    const current = SORT_OPTIONS.find((option) => option.value === value)?.label || 'Pieces';

    return (
        <EntityFilterPopover
            className="stock-sort-filter"
            title="Sort records"
            triggerLabel={`Sort: ${current}`}
            sections={[{
                key: 'sort',
                label: 'Sort by',
                selected: [value],
                options: SORT_OPTIONS,
                onChange: (next) => {
                    const selected = next[next.length - 1];
                    if (selected) onChange(selected);
                },
            }]}
        />
    );
};

const StockReportCard = ({ kind, row, sortBy, isOpen, onToggle }) => {
    const isBranch = kind === 'branches';
    const maxPct = maxDeadPct(row);
    const displayAge = sortBy === 'age_ho' ? row.avgAgeHo : row.avgAge;
    const id = isBranch ? (row.branchId || row.code) : row.name;
    const title = isBranch ? (row.name || row.code || 'Showroom') : (row.name || 'Vendor');
    const subtitle = isBranch
        ? `${fmtN(row.pieces)} pieces - avg ${fmtN(displayAge)}d`
        : `${fmtN(row.pieces)} pieces - max dead ${fmtN(maxPct, 1)}%`;
    const eyebrow = isBranch ? (row.code || 'BR') : 'Vendor';

    const details = [
        { label: 'Total pieces', value: fmtN(row.pieces) },
        { label: 'Stock value', value: `Rs ${fmtN(row.value, 0)}` },
        { label: 'Gold dead', value: <DeadMetric metric={row.gold} unit="g" /> },
        { label: 'Diamond dead', value: <DeadMetric metric={row.diamond} unit="ct" /> },
        { label: 'PJWS dead', value: <DeadMetric metric={row.pjws} unit="g" /> },
        { label: 'Other dead', value: <DeadMetric metric={row.other} unit="g" /> },
        { label: 'Showroom age', value: `${fmtN(row.avgAge)} d` },
        { label: 'HO age', value: `${fmtN(row.avgAgeHo)} d` },
    ];

    return (
        <EntityCard
            id={`${kind}-${id}`}
            className="stock-report-card"
            tone={toneForPct(maxPct)}
            isOpen={isOpen}
            onToggle={onToggle}
            eyebrow={eyebrow}
            title={title}
            subtitle={subtitle}
            status={<StockRiskPill pct={maxPct} />}
            details={details}
            actions={<StockBreakdownStrip row={row} />}
        />
    );
};

const CategoryAgeProfileCard = ({ category, isOpen, onToggle }) => {
    const buckets = category?.buckets || {};
    const details = [
        { label: 'Stock value', value: `Rs ${fmtN(category.value, 0)}` },
        { label: 'Pieces', value: fmtN(category.pieces, 0) },
        { label: `Weight (${category.unit})`, value: fmtN(category.weight, 1) },
        { label: 'Average age', value: `${fmtN(category.avgAge, 0)} d` },
        ...AGE_BUCKETS_UI.map((bucket) => ({
            label: bucket.label,
            value: `Rs ${fmtN(buckets[bucket.key]?.value, 0)} - ${fmtN(buckets[bucket.key]?.pct, 1)}%`,
        })),
    ];

    return (
        <EntityCard
            id={`category-age-${category.key}`}
            className="stock-report-card stock-overview-age-card"
            tone={toneForPct(category.deadPct)}
            isOpen={isOpen}
            onToggle={onToggle}
            eyebrow={category.label}
            title={`Rs ${fmtCompact(category.value)}`}
            subtitle={`${fmtN(category.pieces, 0)} pcs - ${fmtN(category.weight, 1)} ${category.unit} - avg ${fmtN(category.avgAge, 0)}d`}
            status={<StockRiskPill pct={category.deadPct} />}
            details={details}
            actions={<AgeMeter buckets={buckets} />}
        />
    );
};

const StockReportPanel = ({
    kind,
    title,
    hint,
    rowsData,
    busy,
    error,
    query,
    onQueryChange,
    sortBy,
    onSortByChange,
    onReload,
    allowExport,
    exportBusy,
    onExport,
    onPageChange,
    onPageSizeChange,
    openCards,
    onToggleCard,
}) => {
    const rows = rowsData?.rows || [];
    const total = Number(rowsData?.total || 0);
    const ready = !!rowsData;
    const loadingFirstPage = busy && !rowsData;

    return (
        <section className="stock-report-panel">
            <div className="stock-section-head">
                <div>
                    <h2>{title}</h2>
                    <p>{hint}</p>
                </div>
                <span className="stock-report-count">{fmtN(total)} records</span>
            </div>

            <EntityToolbar
                className="stock-report-toolbar"
                search={(
                    <AppInput
                        value={query}
                        onChange={onQueryChange}
                        placeholder={kind === 'branches' ? 'Search showroom...' : 'Search vendor...'}
                        prefix={<IconSearch size={14} />}
                        aria-label={kind === 'branches' ? 'Search showroom' : 'Search vendor'}
                    />
                )}
                actions={(
                    <>
                        <StockSortControl value={sortBy} onChange={onSortByChange} />
                        <AppButton
                            variant="secondary"
                            size="sm"
                            icon={<IconRotate size={13} />}
                            loading={busy}
                            onClick={onReload}
                        >
                            Reload
                        </AppButton>
                        {allowExport && (
                            <AppButton
                                variant="secondary"
                                size="sm"
                                icon={<IconDownload size={13} />}
                                loading={exportBusy}
                                onClick={onExport}
                            >
                                Download CSV
                            </AppButton>
                        )}
                    </>
                )}
            />

            {ready && (
                <div className="stock-result-meta">
                    <span><strong>{fmtN(total)}</strong> total</span>
                    {query?.trim() && <span>Search: {query.trim()}</span>}
                    <span>Showing {fmtN(rows.length)} on this page</span>
                </div>
            )}

            {error && rowsData && (
                <div className="stock-alert is-warn stock-panel-alert">{error}</div>
            )}

            {loadingFirstPage && <EntitySkeletonList count={5} className="stock-report-skeleton" />}

            {!loadingFirstPage && error && !rowsData && (
                <EntityEmptyState
                    title={`Could not load ${kind === 'branches' ? 'showrooms' : 'vendors'}`}
                    hint={error}
                    action={(
                        <AppButton variant="secondary" size="sm" icon={<IconRotate size={13} />} onClick={onReload}>
                            Retry
                        </AppButton>
                    )}
                />
            )}

            {!loadingFirstPage && ready && rows.length === 0 && (
                <EntityEmptyState
                    title={kind === 'branches' ? 'No showrooms found' : 'No vendors found'}
                    hint="Adjust the search or snapshot date."
                />
            )}

            {!loadingFirstPage && ready && rows.length > 0 && (
                <>
                    <div className={`entity-list stock-report-list ${busy ? 'is-busy' : ''}`}>
                        {rows.map((row) => {
                            const key = `${kind}-${kind === 'branches' ? (row.branchId || row.code) : row.name}`;
                            return (
                                <StockReportCard
                                    key={key}
                                    kind={kind}
                                    row={row}
                                    sortBy={sortBy}
                                    isOpen={!!openCards[key]}
                                    onToggle={() => onToggleCard(key)}
                                />
                            );
                        })}
                    </div>
                    <AppPagination
                        currentPage={rowsData.page}
                        totalPages={rowsData.pages}
                        totalItems={rowsData.total}
                        pageSize={rowsData.perPage}
                        onPageChange={onPageChange}
                        onPageSizeChange={onPageSizeChange}
                    />
                </>
            )}
        </section>
    );
};

export const StockDashboard = () => {
    usePageHeaderSet({
        label: 'Stock',
        title: 'Stock Overview',
        tag: 'Company-wide inventory health across every showroom and category.',
    });

    const { user } = useAuth();
    const allowExport = canExportStock(user);

    const [date, setDate] = useState(todayYMD());
    const [data, setData] = useState(null);
    const [summary, setSummary] = useState(null);
    const [busy, setBusy] = useState(false);
    const [loadError, setLoadError] = useState('');

    const [br, setBr] = useState(null);
    const [brPage, setBrPage] = useState(1);
    const [brPerPage, setBrPerPage] = useState(PAGE_SIZE);
    const [brQ, setBrQ] = useState('');
    const [brDebouncedQ, setBrDQ] = useState('');
    const [brSortBy, setBrSortBy] = useState('pieces');
    const [busyBr, setBusyBr] = useState(false);
    const [brError, setBrError] = useState('');

    const [vn, setVn] = useState(null);
    const [vnPage, setVnPage] = useState(1);
    const [vnPerPage, setVnPerPage] = useState(PAGE_SIZE);
    const [vnQ, setVnQ] = useState('');
    const [vnDebouncedQ, setVnDQ] = useState('');
    const [vnSortBy, setVnSortBy] = useState('pieces');
    const [busyVn, setBusyVn] = useState(false);
    const [vnError, setVnError] = useState('');

    const [busyExport, setBusyExport] = useState(null);
    const [openCards, setOpenCards] = useState({});

    const load = async (d) => {
        setBusy(true);
        setLoadError('');
        try {
            const [o, s] = await Promise.all([
                stockApi.overview(d),
                stockApi.summary(d),
            ]);
            setData(o);
            setSummary(s);
        } catch (err) {
            const message = getApiErrorMessage(err, 'Could not load overview.');
            setLoadError(message);
            toast.error(message);
        } finally {
            setBusy(false);
        }
    };

    const loadBr = async (nextPage = brPage) => {
        setBusyBr(true);
        setBrError('');
        try {
            const res = await stockApi.overviewBranches({
                date, page: nextPage, perPage: brPerPage,
                q: brDebouncedQ, sortBy: brSortBy,
            });
            setBr(res);
        } catch (err) {
            const message = getApiErrorMessage(err, 'Could not load showrooms.');
            setBrError(message);
            toast.error(message);
        } finally {
            setBusyBr(false);
        }
    };

    const loadVn = async (nextPage = vnPage) => {
        setBusyVn(true);
        setVnError('');
        try {
            const res = await stockApi.overviewVendors({
                date, page: nextPage, perPage: vnPerPage,
                q: vnDebouncedQ, sortBy: vnSortBy,
            });
            setVn(res);
        } catch (err) {
            const message = getApiErrorMessage(err, 'Could not load vendors.');
            setVnError(message);
            toast.error(message);
        } finally {
            setBusyVn(false);
        }
    };

    const handleBrPage = (nextPage) => {
        setBrPage(nextPage);
        loadBr(nextPage);
    };

    const handleVnPage = (nextPage) => {
        setVnPage(nextPage);
        loadVn(nextPage);
    };

    const toggleCard = (key) => {
        setOpenCards((current) => ({ ...current, [key]: !current[key] }));
    };

    useEffect(() => { load(date); /* eslint-disable-line */ }, [date]);

    useEffect(() => {
        const t = setTimeout(() => setBrDQ(brQ.trim()), 250);
        return () => clearTimeout(t);
    }, [brQ]);

    useEffect(() => {
        const t = setTimeout(() => setVnDQ(vnQ.trim()), 250);
        return () => clearTimeout(t);
    }, [vnQ]);

    useEffect(() => {
        setBrPage(1);
        loadBr(1);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [date, brDebouncedQ, brSortBy, brPerPage]);

    useEffect(() => {
        if (brPage > 1) loadBr(brPage);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [brPage]);

    useEffect(() => {
        setVnPage(1);
        loadVn(1);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [date, vnDebouncedQ, vnSortBy, vnPerPage]);

    useEffect(() => {
        if (vnPage > 1) loadVn(vnPage);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [vnPage]);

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

    const worstDeadCategory = useMemo(() => {
        const cats = (data?.categories || []).filter((c) => c.pieces > 0);
        if (!cats.length) return null;
        return [...cats].sort((a, b) => b.deadPct - a.deadPct)[0];
    }, [data?.categories]);

    const ready = !!data && !loadError;

    return (
        <div className="page stock-page stock-dashboard-page stock-overview-page">
            {loadError && !data ? (
                <EntityEmptyState
                    title="Could not load stock overview"
                    hint={loadError}
                    action={(
                        <AppButton variant="secondary" size="sm" icon={<IconRotate size={13} />} onClick={() => load(date)}>
                            Retry
                        </AppButton>
                    )}
                />
            ) : (
                <AsyncContentRegion
                    busy={busy}
                    ready={ready}
                    minHeight={420}
                    className="stock-overview-region"
                    skeleton={<StockOverviewSkeleton />}
                >
                    <section className="stock-overview-toolbar">
                        <DateDisplayField label="Snapshot date" value={date} onChange={setDate} className="stock-date-field" />
                        <AppButton
                            variant="secondary"
                            size="sm"
                            icon={<IconRotate size={13} />}
                            loading={busy}
                            onClick={() => load(date)}
                        >
                            Refresh
                        </AppButton>
                        {summary?.lastRun && (
                            <div className="stock-last-run-pill">
                                <IconClock size={12} />
                                <span>Last run - {summary.lastRun.source} - {fmtTime(summary.lastRun.created_at)}</span>
                            </div>
                        )}
                    </section>

                    {loadError && data && (
                        <section className="stock-alert-list">
                            <div className="stock-alert is-warn">{loadError}</div>
                        </section>
                    )}

                    {data?.alerts?.length > 0 && (
                        <section className="stock-alert-list">
                            {data.alerts.map((alert, index) => (
                                <div key={`${alert.level}-${index}`} className={`stock-alert is-${alert.level}`}>
                                    {alert.message}
                                </div>
                            ))}
                        </section>
                    )}

                    <section className="stock-overview-kpi-grid" aria-label="Stock totals">
                        <StockMetricCard
                            label="Total pieces"
                            value={fmtN(data?.totals?.pieces)}
                            hint={`Tags counted on ${date}`}
                            icon={<IconStockTags size={15} />}
                            tone="blue"
                        />
                        <StockMetricCard
                            label="Stock value"
                            value={`Rs ${fmtCompact(data?.totals?.value)}`}
                            hint="Inventory value across all tags"
                            icon={<IconStockValue size={15} />}
                            tone="gold"
                        />
                        <StockMetricCard
                            label="Showrooms"
                            value={fmtN(data?.totals?.branches)}
                            hint="Branches contributing stock"
                            icon={<IconShowrooms size={15} />}
                            tone="green"
                        />
                        <StockMetricCard
                            label="Vendors"
                            value={fmtN(data?.totals?.vendors)}
                            hint="Distinct manufacturers"
                            icon={<IconVendors size={15} />}
                            tone="violet"
                        />
                        <StockMetricCard
                            label="Categories"
                            value={fmtN(data?.totals?.categories)}
                            hint="Active stock buckets"
                            icon={<IconCategories size={15} />}
                            tone="orange"
                        />
                        <StockMetricCard
                            label="Worst dead category"
                            value={worstDeadCategory ? `${fmtN(worstDeadCategory.deadPct, 1)}%` : '-'}
                            hint={worstDeadCategory ? `${worstDeadCategory.label} - ${fmtN(worstDeadCategory.deadWeight, 1)} ${worstDeadCategory.unit} - Rs ${fmtCompact(deadValueOf(worstDeadCategory))}` : 'No aged stock'}
                            icon={<IconRisk size={15} />}
                            tone="rose"
                        />
                        <StockMetricCard
                            label="Avg age"
                            value={fmtN(data?.totals?.avgAge)}
                            suffix="d"
                            hint="Across all stock"
                            icon={<IconAverageAge size={15} />}
                            tone="teal"
                        />
                    </section>

                    <section className="stock-category-panel">
                        <div className="stock-section-head">
                            <div>
                                <h2>Inventory age profile</h2>
                                <p>All categories with value tied up by age bucket.</p>
                            </div>
                        </div>
                        {(data?.categories || []).length === 0 ? (
                            <EntityEmptyState title="No age profile found" hint="Try another snapshot date." />
                        ) : (
                            <div className="entity-list stock-report-list stock-overview-age-list">
                                {(data?.categories || []).map((category) => {
                                    const key = `category-age-${category.key}`;
                                    return (
                                        <CategoryAgeProfileCard
                                            key={key}
                                            category={category}
                                            isOpen={!!openCards[key]}
                                            onToggle={() => toggleCard(key)}
                                        />
                                    );
                                })}
                            </div>
                        )}
                    </section>

                    <section className="stock-category-panel">
                        <div className="stock-section-head">
                            <div>
                                <h2>By category</h2>
                                <p>Pieces, weight and ageing distribution by main stock bucket.</p>
                            </div>
                        </div>
                        {(data?.categories || []).length === 0 ? (
                            <EntityEmptyState title="No category stock found" hint="Try another snapshot date." />
                        ) : (
                            <div className="stock-category-card-grid">
                                {(data?.categories || []).map((category) => {
                                    const Icon = CAT_ICON[category.key] || IconBox;
                                    const categoryStats = [
                                        {
                                            className: 'is-pieces',
                                            value: fmtCompact(category.pieces, 1),
                                            label: 'pieces',
                                            title: `${fmtN(category.pieces)} pieces`,
                                        },
                                        {
                                            className: 'is-weight',
                                            value: fmtCompact(category.weight, 1),
                                            label: category.unit,
                                            title: `${fmtN(category.weight, 2)} ${category.unit}`,
                                        },
                                        {
                                            className: 'is-value',
                                            value: `Rs ${fmtCompact(category.value)}`,
                                            label: 'stock value',
                                            title: `Rs ${fmtN(category.value, 2)}`,
                                        },
                                        {
                                            className: 'is-age',
                                            value: fmtN(category.avgAge),
                                            label: 'avg days',
                                            title: `${fmtN(category.avgAge)} average days`,
                                        },
                                    ];
                                    return (
                                        <Link key={category.key} to={CAT_ROUTE[category.key]} className="stock-category-card" data-tone={category.key}>
                                            <span className="stock-category-card__head">
                                                <span className="stock-category-card__icon"><Icon size={15} /></span>
                                                <span className="stock-category-card__title">{category.label}</span>
                                                <span className="stock-category-card__cta">Open</span>
                                            </span>
                                            <span className="stock-category-card__stats">
                                                {categoryStats.map((stat) => (
                                                    <span key={stat.className} className={`stock-category-card__stat ${stat.className}`} title={stat.title}>
                                                        <strong>{stat.value}</strong>
                                                        <em>{stat.label}</em>
                                                    </span>
                                                ))}
                                            </span>
                                            {category.pieces > 0 ? (
                                                <AgeMeter buckets={category.buckets} />
                                            ) : (
                                                <span className="stock-category-empty">No stock on this date.</span>
                                            )}
                                        </Link>
                                    );
                                })}
                            </div>
                        )}
                    </section>

                    <StockReportPanel
                        kind="branches"
                        title="Showroom snapshot"
                        hint="Expandable branch cards with dead stock and age signals."
                        rowsData={br}
                        busy={busyBr}
                        error={brError}
                        query={brQ}
                        onQueryChange={setBrQ}
                        sortBy={brSortBy}
                        onSortByChange={setBrSortBy}
                        onReload={() => loadBr(brPage)}
                        allowExport={allowExport}
                        exportBusy={busyExport === 'branches'}
                        onExport={() => exportSection('branches')}
                        onPageChange={handleBrPage}
                        onPageSizeChange={(value) => { setBrPage(1); setBrPerPage(value); }}
                        openCards={openCards}
                        onToggleCard={toggleCard}
                    />

                    <StockReportPanel
                        kind="vendors"
                        title="Vendors - all categories"
                        hint="Expandable vendor cards with category-wise dead stock."
                        rowsData={vn}
                        busy={busyVn}
                        error={vnError}
                        query={vnQ}
                        onQueryChange={setVnQ}
                        sortBy={vnSortBy}
                        onSortByChange={setVnSortBy}
                        onReload={() => loadVn(vnPage)}
                        allowExport={allowExport}
                        exportBusy={busyExport === 'vendors'}
                        onExport={() => exportSection('vendors')}
                        onPageChange={handleVnPage}
                        onPageSizeChange={(value) => { setVnPage(1); setVnPerPage(value); }}
                        openCards={openCards}
                        onToggleCard={toggleCard}
                    />
                </AsyncContentRegion>
            )}
        </div>
    );
};

export default StockDashboard;
