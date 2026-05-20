import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { stockApi } from '../../api/stock.js';
import {
    IconCircle, IconBox, IconLayers,
    IconSearch, IconRotate, IconDownload, IconClock,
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
import { prettyDate } from '../../utils/numberFormat.js';

const todayYMD = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const PAGE_SIZE = 20;

const fmtN = (n, digits = 2) =>
    Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: digits });

const fmtCompact = (n, digits = 2) =>
    new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: digits }).format(Number(n || 0));

const isStockValueColumn = (column) => /stock[\s_-]*value/i.test(String(column || ''));

const fmtCellValue = (v, column) => {
    if (v === null || v === undefined || v === '') return '-';
    if (isStockValueColumn(column)) return `Rs ${fmtN(v, 0)}`;
    if (v instanceof Date) return prettyDate(v);
    if (typeof v === 'object') return JSON.stringify(v);
    if (typeof v === 'number') return v.toLocaleString('en-IN', { maximumFractionDigits: 2 });
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) {
        const d = new Date(v);
        if (!Number.isNaN(d)) return prettyDate(d);
    }
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return prettyDate(v);
    return String(v);
};

const safeId = (value) => String(value || 'row').replace(/[^a-z0-9_-]+/gi, '-').slice(0, 80);

const META = {
    'gold-plain': {
        label: 'Gold Plain',
        icon: IconCircle,
        desc: 'Plain gold ornaments, chains, bangles, kadas and plain rings.',
    },
    diamond: {
        label: 'Diamond',
        icon: IconLayers,
        desc: 'Diamond-set items across every branch.',
    },
    pjws: {
        label: 'PJWS',
        icon: IconCircle,
        desc: 'Precious jewel with stone inventory.',
    },
    other: {
        label: 'Other Stock',
        icon: IconBox,
        desc: 'Items not classified under the three primary buckets.',
    },
};

const SORT_COMMON = [
    { value: 'weight', label: 'Weight' },
    { value: 'dead', label: 'Dead stock' },
    { value: 'age', label: 'Showroom age' },
    { value: 'age_ho', label: 'HO age' },
];

const SORT_AGE = [
    { value: 'age', label: 'Showroom age' },
    { value: 'age_ho', label: 'HO age' },
];

const riskTone = (pct = 0) => {
    if (Number(pct) > 25) return 'bad';
    if (Number(pct) > 12) return 'warn';
    return 'good';
};

const ageOf = (sortBy, row) => sortBy === 'age_ho' ? (row?.avgAgeHo || 0) : (row?.avgAge || 0);

const MetricSvg = ({ children, size = 15 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24"
         fill="none" stroke="currentColor" strokeWidth="1.7"
         strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        {children}
    </svg>
);

const IconWeight = (props) => (
    <MetricSvg {...props}>
        <path d="M8 7a4 4 0 0 1 8 0" />
        <path d="M6 7h12l2 13H4z" />
        <path d="M9 12h6" />
    </MetricSvg>
);

const IconTagStack = (props) => (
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

const IconRisk = (props) => (
    <MetricSvg {...props}>
        <path d="M12 4l9 16H3z" />
        <path d="M12 9v5" />
        <path d="M12 17h.01" />
    </MetricSvg>
);

const CategorySkeleton = () => (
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
            <span />
        </div>
    </div>
);

const StockSortControl = ({ value, onChange, options = SORT_COMMON }) => {
    const current = options.find((option) => option.value === value)?.label || options[0]?.label || 'Sort';

    return (
        <EntityFilterPopover
            className="stock-sort-filter"
            title="Sort records"
            triggerLabel={`Sort: ${current}`}
            sections={[{
                key: 'sort',
                label: 'Sort by',
                selected: [value],
                options,
                onChange: (next) => {
                    const selected = next[next.length - 1];
                    if (selected) onChange(selected);
                },
            }]}
        />
    );
};

const StockMetricCard = ({ label, value, suffix, hint, icon, tone, action }) => (
    <article className="stock-overview-kpi stock-category-kpi" data-tone={tone}>
        <span className="stock-overview-kpi__copy">
            <strong>
                {value}
                {suffix && <em>{suffix}</em>}
            </strong>
            <span className="stock-overview-kpi__label">{label}</span>
            <span className="stock-overview-kpi__hint">{hint}</span>
            {action && <span className="stock-category-kpi__action">{action}</span>}
        </span>
        <span className="stock-overview-kpi__icon" aria-hidden>{icon}</span>
    </article>
);

const StockRiskPill = ({ pct, label = 'Dead' }) => {
    const safePct = Number(pct || 0);
    return (
        <span className={`stock-risk-pill is-${riskTone(safePct)}`}>
            {label} {fmtN(safePct, 1)}%
        </span>
    );
};

/* Action-driven ageing scheme — five buckets driven by the same days
   thresholds used in the backend. Labels + day ranges must stay in
   sync with backend/src/services/insights.service.js AGE_BUCKETS.
   `loDays` / `hiDays` are the single source of truth — `range` text is
   derived so the UI never carries a stale hardcoded number. */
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

const DEAD_BUCKET   = AGE_BUCKETS_UI.find((b) => b.key === 'dead');
const DEAD_LO_DAYS  = DEAD_BUCKET?.loDays ?? 365;

const StockAgeMeter = ({ buckets }) => {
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

const CategoryToolbar = ({ date, setDate, busy, onReload, lastLabel }) => (
    <section className="stock-overview-toolbar">
        <DateDisplayField label="Snapshot date" value={date} onChange={setDate} className="stock-date-field" />
        <AppButton
            variant="secondary"
            size="sm"
            icon={<IconRotate size={13} />}
            loading={busy}
            onClick={onReload}
        >
            Refresh
        </AppButton>
        {lastLabel && (
            <div className="stock-last-run-pill">
                <IconClock size={12} />
                <span>{lastLabel}</span>
            </div>
        )}
    </section>
);

const CategorySectionHead = ({ title, hint, count }) => (
    <div className="stock-section-head">
        <div>
            <h2>{title}</h2>
            <p>{hint}</p>
        </div>
        {count !== undefined && (
            <span className="stock-report-count">{fmtN(count, 0)} records</span>
        )}
    </div>
);

const SectionToolbar = ({
    search,
    onSearch,
    searchPlaceholder,
    sortBy,
    onSortBy,
    sortOptions,
    busy,
    onReload,
    allowExport,
    exportBusy,
    onExport,
}) => (
    <EntityToolbar
        className="stock-report-toolbar"
        search={(
            <AppInput
                value={search}
                onChange={onSearch}
                placeholder={searchPlaceholder}
                prefix={<IconSearch size={14} />}
                aria-label={searchPlaceholder}
            />
        )}
        actions={(
            <>
                {sortBy && <StockSortControl value={sortBy} onChange={onSortBy} options={sortOptions} />}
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
);

const ResultMeta = ({ total, shown, query, extra }) => (
    <div className="stock-result-meta">
        <span><strong>{fmtN(total, 0)}</strong> total</span>
        {query && <span>Search: {query}</span>}
        {shown !== undefined && <span>Showing {fmtN(shown, 0)} on this page</span>}
        {extra && <span>{extra}</span>}
    </div>
);

const ShareMetric = ({ pct, weight, unit, value, deadPct }) => (
    <div className="stock-category-share">
        <span><strong>{fmtN(weight, 2)}</strong><em>{unit}</em></span>
        <span><strong>Rs {fmtCompact(value)}</strong><em>value</em></span>
        <span><strong>{fmtN(pct, 1)}%</strong><em>share</em></span>
        <StockRiskPill pct={deadPct} />
    </div>
);

/* Card-tone (good/warn/bad) palette used by the expandable "Age bucket
   action" cards. Derived from AGE_BUCKETS_UI so ranges stay in sync
   automatically — only the card-specific tone is maintained here. */
const CARD_TONE_BY_KEY = {
    normal:    'good',
    monitor:   'warn',
    push:      'warn',
    clearance: 'warn',
    dead:      'bad',
};
const AGE_BUCKET_CARDS = AGE_BUCKETS_UI.map((b) => ({
    key:   b.key,
    label: b.label,
    range: b.range,
    tone:  CARD_TONE_BY_KEY[b.key] || 'warn',
}));

const AgeBucketCard = ({ bucket, data, unit, isOpen, onToggle }) => (
    <EntityCard
        id={`age-${bucket.key}`}
        className="stock-report-card stock-age-card"
        tone={bucket.tone}
        isOpen={isOpen}
        onToggle={onToggle}
        eyebrow={bucket.label}
        title={`${fmtN(data?.pct, 1)}%`}
        subtitle={`${bucket.range} - ${fmtN(data?.weight, 1)} ${unit} - ${fmtN(data?.pieces, 0)} pcs`}
        status={<span className={`stock-risk-pill is-${bucket.tone}`}>Share {fmtN(data?.pct, 1)}%</span>}
        details={[
            { label: 'Bucket', value: bucket.label },
            { label: 'Age range', value: bucket.range },
            { label: `Weight (${unit})`, value: fmtN(data?.weight, 2) },
            { label: 'Pieces', value: fmtN(data?.pieces, 0) },
            { label: 'Share', value: `${fmtN(data?.pct, 1)}%` },
            { label: 'Stock value', value: `Rs ${fmtN(data?.value, 0)}` },
        ]}
    />
);

const KaratCard = ({ row, unit, isOpen, onToggle }) => (
    <EntityCard
        id={`karat-${safeId(row.karat)}`}
        className="stock-report-card stock-karat-card"
        tone={riskTone(row.deadPct)}
        isOpen={isOpen}
        onToggle={onToggle}
        eyebrow="Purity"
        title={String(row.karat || '-')}
        subtitle={`${fmtN(row.pieces, 0)} pcs - ${fmtN(row.weight, 2)} ${unit} - avg ${fmtN(row.avgAge, 0)}d`}
        status={<StockRiskPill pct={row.deadPct} />}
        details={[
            { label: 'Pieces', value: fmtN(row.pieces, 0) },
            { label: `Weight (${unit})`, value: fmtN(row.weight, 2) },
            { label: 'Stock value', value: `Rs ${fmtN(row.value, 0)}` },
            { label: 'Share', value: `${fmtN(row.pct, 1)}%` },
            { label: `Dead (${unit})`, value: fmtN(row.deadWeight, 2) },
            { label: 'Dead value', value: `Rs ${fmtN(row.deadValue, 0)}` },
            { label: 'Dead pieces', value: fmtN(row.deadPieces, 0) },
            { label: 'Dead share', value: `${fmtN(row.deadPct, 1)}%` },
            { label: 'Average age', value: `${fmtN(row.avgAge, 0)} d` },
        ]}
        actions={<ShareMetric pct={row.pct} weight={row.weight} unit={unit} value={row.value} deadPct={row.deadPct} />}
    />
);

const ProductCard = ({ row, unit, sortBy, isOpen, onToggle }) => (
    <EntityCard
        id={`product-${safeId(row.product)}`}
        className="stock-report-card stock-category-report-card"
        tone={riskTone(row.deadPct)}
        isOpen={isOpen}
        onToggle={onToggle}
        eyebrow="Product"
        title={row.product}
        subtitle={`${fmtN(row.pieces, 0)} pcs - ${fmtN(row.weight, 2)} ${unit} - avg ${fmtN(ageOf(sortBy, row), 0)}d`}
        status={<StockRiskPill pct={row.deadPct} />}
        details={[
            { label: 'Pieces', value: fmtN(row.pieces, 0) },
            { label: `Weight (${unit})`, value: fmtN(row.weight, 2) },
            { label: 'Stock value', value: `Rs ${fmtN(row.value, 0)}` },
            { label: 'Share', value: `${fmtN(row.pct, 1)}%` },
            { label: 'Fresh value', value: `Rs ${fmtN(row.freshValue, 0)}` },
            { label: 'Aging value', value: `Rs ${fmtN(row.agingValue, 0)}` },
            { label: 'Dead value', value: `Rs ${fmtN(row.deadValue, 0)}` },
            { label: `Dead (${unit})`, value: fmtN(row.deadWeight, 2) },
            { label: 'Fresh', value: `${fmtN(row.freshPct, 1)}%` },
            { label: 'Aging', value: `${fmtN(row.agingPct, 1)}%` },
            { label: 'Showroom age', value: `${fmtN(row.avgAge, 0)} d` },
            { label: 'HO age', value: `${fmtN(row.avgAgeHo, 0)} d` },
        ]}
        actions={<ShareMetric pct={row.pct} weight={row.weight} unit={unit} value={row.value} deadPct={row.deadPct} />}
    />
);

const VendorCard = ({ row, unit, sortBy, isOpen, onToggle }) => (
    <EntityCard
        id={`vendor-${safeId(row.name)}`}
        className="stock-report-card stock-category-report-card"
        tone={riskTone(row.deadPct)}
        isOpen={isOpen}
        onToggle={onToggle}
        eyebrow="Vendor"
        title={row.name}
        subtitle={`${fmtN(row.pieces, 0)} pcs - ${fmtN(row.weight, 2)} ${unit} - avg ${fmtN(ageOf(sortBy, row), 0)}d`}
        status={<StockRiskPill pct={row.deadPct} />}
        details={[
            { label: 'Pieces', value: fmtN(row.pieces, 0) },
            { label: `Weight (${unit})`, value: fmtN(row.weight, 2) },
            { label: 'Stock value', value: `Rs ${fmtN(row.value, 0)}` },
            { label: 'Share', value: `${fmtN(row.pct, 1)}%` },
            { label: `Dead (${unit})`, value: fmtN(row.deadWeight, 2) },
            { label: 'Dead value', value: `Rs ${fmtN(row.deadValue, 0)}` },
            { label: 'Dead pieces', value: fmtN(row.deadPieces, 0) },
            { label: 'Showroom age', value: `${fmtN(row.avgAge, 0)} d` },
            { label: 'HO age', value: `${fmtN(row.avgAgeHo, 0)} d` },
        ]}
        actions={<ShareMetric pct={row.pct} weight={row.weight} unit={unit} value={row.value} deadPct={row.deadPct} />}
    />
);

const ShowroomCard = ({ row, unit, sortBy, isOpen, onToggle }) => (
    <EntityCard
        id={`showroom-${safeId(row.branchId || row.code)}`}
        className="stock-report-card stock-category-report-card"
        tone={riskTone(row.deadPct)}
        isOpen={isOpen}
        onToggle={onToggle}
        eyebrow={row.code || 'BR'}
        title={row.name || row.code}
        subtitle={`${fmtN(row.pieces, 0)} pcs - ${fmtN(row.weight, 2)} ${unit} - avg ${fmtN(ageOf(sortBy, row), 0)}d`}
        status={<StockRiskPill pct={row.deadPct} />}
        details={[
            { label: 'Pieces', value: fmtN(row.pieces, 0) },
            { label: `Weight (${unit})`, value: fmtN(row.weight, 2) },
            { label: 'Stock value', value: `Rs ${fmtN(row.value, 0)}` },
            { label: 'Share', value: `${fmtN(row.pct, 1)}%` },
            { label: 'Fresh value', value: `Rs ${fmtN(row.freshValue, 0)}` },
            { label: 'Aging value', value: `Rs ${fmtN(row.agingValue, 0)}` },
            { label: 'Dead value', value: `Rs ${fmtN(row.deadValue, 0)}` },
            { label: 'Fresh', value: `${fmtN(row.freshPct, 1)}%` },
            { label: 'Aging', value: `${fmtN(row.agingPct, 1)}%` },
            { label: 'Showroom age', value: `${fmtN(row.avgAge, 0)} d` },
            { label: 'HO age', value: `${fmtN(row.avgAgeHo, 0)} d` },
        ]}
        actions={<ShareMetric pct={row.pct} weight={row.weight} unit={unit} value={row.value} deadPct={row.deadPct} />}
    />
);

const DeadStockCard = ({ row, unit, sortBy, isOpen, onToggle }) => (
    <EntityCard
        id={`dead-${safeId(row.tagId)}`}
        className="stock-report-card stock-category-report-card"
        tone="bad"
        isOpen={isOpen}
        onToggle={onToggle}
        eyebrow={row.branch || 'Tag'}
        title={row.tagId}
        subtitle={`${row.product || 'Unmapped product'} - ${fmtN(row.weight, 2)} ${unit}`}
        status={<span className="stock-risk-pill is-bad">{fmtN(sortBy === 'age_ho' ? row.ageHoDays : row.ageDays, 0)} d</span>}
        details={[
            { label: 'Showroom', value: row.branch || '-' },
            { label: 'Vendor', value: row.vendor || '-' },
            { label: 'Product', value: row.product || '-' },
            { label: 'MFG type', value: row.mfgType || '-' },
            { label: unit === 'ct' ? 'Carat' : 'Weight', value: fmtN(row.weight, 2) },
            { label: 'Stock value', value: `Rs ${fmtN(row.value, 0)}` },
            { label: 'Showroom age', value: `${fmtN(row.ageDays, 0)} d` },
            { label: 'HO age', value: `${fmtN(row.ageHoDays, 0)} d` },
        ]}
    />
);

const TagCard = ({ row, columns, isOpen, onToggle }) => (
    <EntityCard
        id={`tag-${safeId(row._tag_id)}`}
        className="stock-report-card stock-category-report-card"
        tone="good"
        isOpen={isOpen}
        onToggle={onToggle}
        eyebrow={row._branch_code || 'Tag'}
        title={row._tag_id || '-'}
        subtitle={row._branch_name_now || row._branch_name || row._branch_code || 'Tag-level row'}
        details={[
            { label: 'Tag', value: row._tag_id || '-' },
            { label: 'Branch', value: row._branch_code || row._branch_code_now || '-' },
            ...columns.map((column) => ({
                label: column,
                value: fmtCellValue(row[column], column),
            })),
        ]}
    />
);

const PaginatedCardPanel = ({
    title,
    hint,
    rowsData,
    busy,
    error,
    query,
    debouncedQuery,
    onQuery,
    searchPlaceholder,
    sortBy,
    onSortBy,
    sortOptions,
    onReload,
    allowExport,
    exportBusy,
    onExport,
    emptyTitle,
    emptyHint,
    children,
    onPageChange,
    onPageSizeChange,
}) => {
    const rows = rowsData?.rows || [];
    const total = Number(rowsData?.total || 0);
    const loadingFirstPage = busy && !rowsData;

    return (
        <section className="stock-report-panel stock-category-panel-block">
            <CategorySectionHead title={title} hint={hint} count={rowsData ? total : undefined} />
            <SectionToolbar
                search={query}
                onSearch={onQuery}
                searchPlaceholder={searchPlaceholder}
                sortBy={sortBy}
                onSortBy={onSortBy}
                sortOptions={sortOptions}
                busy={busy}
                onReload={onReload}
                allowExport={allowExport}
                exportBusy={exportBusy}
                onExport={onExport}
            />
            {rowsData && (
                <ResultMeta
                    total={total}
                    shown={rows.length}
                    query={debouncedQuery}
                    extra={sortBy ? `Sorted by ${sortOptions.find((item) => item.value === sortBy)?.label || sortBy}` : undefined}
                />
            )}
            {error && rowsData && <div className="stock-alert is-warn stock-panel-alert">{error}</div>}
            {loadingFirstPage && <EntitySkeletonList count={5} className="stock-report-skeleton" />}
            {!loadingFirstPage && error && !rowsData && (
                <EntityEmptyState
                    title={`Could not load ${title.toLowerCase()}`}
                    hint={error}
                    action={(
                        <AppButton variant="secondary" size="sm" icon={<IconRotate size={13} />} onClick={onReload}>
                            Retry
                        </AppButton>
                    )}
                />
            )}
            {!loadingFirstPage && rowsData && rows.length === 0 && (
                <EntityEmptyState title={emptyTitle} hint={emptyHint} />
            )}
            {!loadingFirstPage && rowsData && rows.length > 0 && (
                <>
                    <div className={`entity-list stock-report-list ${busy ? 'is-busy' : ''}`}>
                        {children(rows)}
                    </div>
                    {total > 0 && (
                        <AppPagination
                            currentPage={rowsData.page}
                            totalPages={rowsData.pages}
                            totalItems={rowsData.total}
                            pageSize={rowsData.perPage}
                            onPageChange={onPageChange}
                            onPageSizeChange={onPageSizeChange}
                        />
                    )}
                </>
            )}
        </section>
    );
};

export const StockCategory = () => {
    const { cat } = useParams();
    const { user } = useAuth();
    const meta = META[cat] || { label: cat, icon: IconLayers, desc: '' };
    const allowExport = canExportStock(user);

    usePageHeaderSet({
        label: 'Stock',
        title: `${meta.label} Dashboard`,
        tag: meta.desc,
    });

    const [date, setDate] = useState(todayYMD());
    const [q, setQ] = useState('');
    const [debouncedQ, setDQ] = useState('');
    const [insights, setInsights] = useState(null);
    const [data, setData] = useState(null);
    const [busyTbl, setBusyTbl] = useState(false);
    const [busyIns, setBusyIns] = useState(false);
    const [insightError, setInsightError] = useState('');
    const [tagError, setTagError] = useState('');
    const [page, setPage] = useState(1);
    const [perPage, setPerPage] = useState(PAGE_SIZE);
    const [showTags, setShowTags] = useState(false);

    const [dead, setDead] = useState(null);
    const [deadPage, setDeadPage] = useState(1);
    const [deadPerPage, setDeadPerPage] = useState(PAGE_SIZE);
    const [deadQ, setDeadQ] = useState('');
    const [deadDebouncedQ, setDeadDQ] = useState('');
    const [deadSortBy, setDeadSortBy] = useState('age');
    const [busyDead, setBusyDead] = useState(false);
    const [deadError, setDeadError] = useState('');

    const [ven, setVen] = useState(null);
    const [venPage, setVenPage] = useState(1);
    const [venPerPage, setVenPerPage] = useState(PAGE_SIZE);
    const [venQ, setVenQ] = useState('');
    const [venDebouncedQ, setVenDQ] = useState('');
    const [venSortBy, setVenSortBy] = useState('weight');
    const [busyVen, setBusyVen] = useState(false);
    const [venError, setVenError] = useState('');

    const [sh, setSh] = useState(null);
    const [shPage, setShPage] = useState(1);
    const [shPerPage, setShPerPage] = useState(PAGE_SIZE);
    const [shQ, setShQ] = useState('');
    const [shDebouncedQ, setShDQ] = useState('');
    const [shSortBy, setShSortBy] = useState('weight');
    const [busySh, setBusySh] = useState(false);
    const [shError, setShError] = useState('');

    const [karat, setKarat] = useState(null);
    const [busyKarat, setBusyKarat] = useState(false);
    const [karatError, setKaratError] = useState('');

    const [sz, setSz] = useState(null);
    const [szPage, setSzPage] = useState(1);
    const [szPerPage, setSzPerPage] = useState(PAGE_SIZE);
    const [szQ, setSzQ] = useState('');
    const [szDebouncedQ, setSzDQ] = useState('');
    const [szSortBy, setSzSortBy] = useState('weight');
    const [busySz, setBusySz] = useState(false);
    const [szError, setSzError] = useState('');

    const [busyExport, setBusyExport] = useState(null);
    const [openCards, setOpenCards] = useState({});

    const unit = insights?.unit || (cat === 'diamond' ? 'ct' : 'g');
    const ready = !!insights && !insightError;

    const toggleCard = (key) => {
        setOpenCards((current) => ({ ...current, [key]: !current[key] }));
    };

    useEffect(() => {
        const t = setTimeout(() => setDQ(q.trim()), 250);
        return () => clearTimeout(t);
    }, [q]);

    useEffect(() => {
        const t = setTimeout(() => setDeadDQ(deadQ.trim()), 250);
        return () => clearTimeout(t);
    }, [deadQ]);

    useEffect(() => {
        const t = setTimeout(() => setVenDQ(venQ.trim()), 250);
        return () => clearTimeout(t);
    }, [venQ]);

    useEffect(() => {
        const t = setTimeout(() => setShDQ(shQ.trim()), 250);
        return () => clearTimeout(t);
    }, [shQ]);

    useEffect(() => {
        const t = setTimeout(() => setSzDQ(szQ.trim()), 250);
        return () => clearTimeout(t);
    }, [szQ]);

    const loadInsights = async () => {
        setBusyIns(true);
        setInsightError('');
        try {
            const res = await stockApi.insights(cat, date);
            setInsights(res);
        } catch (err) {
            const message = getApiErrorMessage(err, 'Could not load insights.');
            setInsightError(message);
            toast.error(message);
        } finally {
            setBusyIns(false);
        }
    };

    const loadTable = async (nextPage = page) => {
        setBusyTbl(true);
        setTagError('');
        try {
            const res = await stockApi.byCategory(cat, {
                date, q: debouncedQ, page: nextPage, perPage,
            });
            setData(res);
        } catch (err) {
            const message = getApiErrorMessage(err, 'Could not load stock.');
            setTagError(message);
            toast.error(message);
        } finally {
            setBusyTbl(false);
        }
    };

    const loadDead = async (nextPage = deadPage) => {
        setBusyDead(true);
        setDeadError('');
        try {
            const res = await stockApi.deadStock(cat, {
                date, page: nextPage, perPage: deadPerPage,
                q: deadDebouncedQ, sortBy: deadSortBy,
            });
            setDead(res);
        } catch (err) {
            const message = getApiErrorMessage(err, 'Could not load dead stock.');
            setDeadError(message);
            toast.error(message);
        } finally {
            setBusyDead(false);
        }
    };

    const loadVen = async (nextPage = venPage) => {
        setBusyVen(true);
        setVenError('');
        try {
            const res = await stockApi.vendors(cat, {
                date, page: nextPage, perPage: venPerPage,
                q: venDebouncedQ, sortBy: venSortBy,
            });
            setVen(res);
        } catch (err) {
            const message = getApiErrorMessage(err, 'Could not load vendors.');
            setVenError(message);
            toast.error(message);
        } finally {
            setBusyVen(false);
        }
    };

    const loadSh = async (nextPage = shPage) => {
        setBusySh(true);
        setShError('');
        try {
            const res = await stockApi.showrooms(cat, {
                date, page: nextPage, perPage: shPerPage,
                q: shDebouncedQ, sortBy: shSortBy,
            });
            setSh(res);
        } catch (err) {
            const message = getApiErrorMessage(err, 'Could not load showrooms.');
            setShError(message);
            toast.error(message);
        } finally {
            setBusySh(false);
        }
    };

    const loadKarat = async () => {
        setBusyKarat(true);
        setKaratError('');
        try {
            const res = await stockApi.karats(cat, date);
            setKarat(res);
        } catch (err) {
            const message = getApiErrorMessage(err, 'Could not load karat profile.');
            setKaratError(message);
            toast.error(message);
        } finally {
            setBusyKarat(false);
        }
    };

    const loadSz = async (nextPage = szPage) => {
        setBusySz(true);
        setSzError('');
        try {
            const res = await stockApi.products(cat, {
                date, page: nextPage, perPage: szPerPage,
                q: szDebouncedQ, sortBy: szSortBy,
            });
            setSz(res);
        } catch (err) {
            const message = getApiErrorMessage(err, 'Could not load product analysis.');
            setSzError(message);
            toast.error(message);
        } finally {
            setBusySz(false);
        }
    };

    const handleTagPage = (nextPage) => {
        setPage(nextPage);
        loadTable(nextPage);
    };

    const handleDeadPage = (nextPage) => {
        setDeadPage(nextPage);
        loadDead(nextPage);
    };

    const handleVendorPage = (nextPage) => {
        setVenPage(nextPage);
        loadVen(nextPage);
    };

    const handleShowroomPage = (nextPage) => {
        setShPage(nextPage);
        loadSh(nextPage);
    };

    const handleSizePage = (nextPage) => {
        setSzPage(nextPage);
        loadSz(nextPage);
    };

    useEffect(() => {
        setInsights(null);
        loadInsights();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cat, date]);

    useEffect(() => {
        setDeadPage(1);
        loadDead(1);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cat, date, deadDebouncedQ, deadSortBy, deadPerPage]);

    useEffect(() => {
        setVenPage(1);
        loadVen(1);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cat, date, venDebouncedQ, venSortBy, venPerPage]);

    useEffect(() => {
        setShPage(1);
        loadSh(1);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cat, date, shDebouncedQ, shSortBy, shPerPage]);

    useEffect(() => {
        if (deadPage > 1) loadDead(deadPage);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [deadPage]);

    useEffect(() => {
        if (venPage > 1) loadVen(venPage);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [venPage]);

    useEffect(() => {
        if (shPage > 1) loadSh(shPage);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [shPage]);

    useEffect(() => {
        setKarat(null);
        loadKarat();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cat, date]);

    useEffect(() => {
        setSzPage(1);
        loadSz(1);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cat, date, szDebouncedQ, szSortBy, szPerPage]);

    useEffect(() => {
        if (szPage > 1) loadSz(szPage);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [szPage]);

    useEffect(() => {
        if (!showTags) return;
        setPage(1);
        loadTable(1);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [showTags, cat, date, debouncedQ, perPage]);

    const exportSection = async (kind) => {
        if (!allowExport) return;
        setBusyExport(kind);
        try {
            const fmt2 = (n) => Number(n || 0).toFixed(2);
            const fmt1 = (n) => Number(n || 0).toFixed(1);
            const fmt0 = (n) => String(Math.round(Number(n) || 0));
            let rows = [];
            let cols = [];
            let fname = '';

            if (kind === 'vendors') {
                const all = await fetchAllPages(
                    (args) => stockApi.vendors(cat, args),
                    { date, q: venDebouncedQ, sortBy: venSortBy },
                );
                rows = all.rows;
                cols = [
                    { key: 'name', label: 'Vendor' },
                    { key: 'pieces', label: 'Pieces', format: fmt0 },
                    { key: 'weight', label: `Weight (${unit})`, format: fmt2 },
                    { key: 'value', label: 'Stock value', format: fmt0 },
                    { key: 'pct', label: 'Share %', format: fmt1 },
                    { key: 'deadWeight', label: `Dead weight (${unit})`, format: fmt2 },
                    { key: 'deadValue', label: 'Dead stock value', format: fmt0 },
                    { key: 'deadPieces', label: 'Dead pieces', format: fmt0 },
                    { key: 'deadPct', label: 'Dead %', format: fmt1 },
                    { key: 'avgAge', label: 'Avg age (showroom, d)', format: fmt0 },
                    { key: 'avgAgeHo', label: 'Avg age (HO, d)', format: fmt0 },
                ];
                fname = `vendors-${cat}-${date}.csv`;
            } else if (kind === 'showrooms') {
                const all = await fetchAllPages(
                    (args) => stockApi.showrooms(cat, args),
                    { date, q: shDebouncedQ, sortBy: shSortBy },
                );
                rows = all.rows;
                cols = [
                    { key: 'code', label: 'Code' },
                    { key: 'name', label: 'Showroom' },
                    { key: 'pieces', label: 'Pieces', format: fmt0 },
                    { key: 'weight', label: `Weight (${unit})`, format: fmt2 },
                    { key: 'value', label: 'Stock value', format: fmt0 },
                    { key: 'pct', label: 'Share %', format: fmt1 },
                    { key: 'freshValue', label: 'Fresh value', format: fmt0 },
                    { key: 'agingValue', label: 'Aging value', format: fmt0 },
                    { key: 'deadValue', label: 'Dead stock value', format: fmt0 },
                    { key: 'freshPct', label: 'Fresh %', format: fmt1 },
                    { key: 'agingPct', label: 'Aging %', format: fmt1 },
                    { key: 'deadPct', label: 'Dead %', format: fmt1 },
                    { key: 'avgAge', label: 'Avg age (showroom, d)', format: fmt0 },
                    { key: 'avgAgeHo', label: 'Avg age (HO, d)', format: fmt0 },
                ];
                fname = `showrooms-${cat}-${date}.csv`;
            } else if (kind === 'tags') {
                const all = await fetchAllPages(
                    (args) => stockApi.byCategory(cat, args),
                    { date, q: debouncedQ },
                    { perPage: 5000 },
                );
                rows = all.rows;
                cols = [
                    { key: '_tag_id', label: 'Tag' },
                    { key: '_branch_code', label: 'Branch' },
                    ...((all.columns || []).map((c) => ({
                        key: c,
                        label: c,
                        format: (v) => (v === null || v === undefined) ? '' : String(v),
                    }))),
                ];
                fname = `tags-${cat}-${date}.csv`;
            } else if (kind === 'karat') {
                const all = await stockApi.karats(cat, date);
                rows = all.rows;
                cols = [
                    { key: 'karat', label: 'Karat / Purity' },
                    { key: 'pieces', label: 'Pieces', format: fmt0 },
                    { key: 'weight', label: `Weight (${unit})`, format: fmt2 },
                    { key: 'value', label: 'Stock value', format: fmt0 },
                    { key: 'pct', label: 'Share %', format: fmt1 },
                    { key: 'deadWeight', label: `Dead weight (${unit})`, format: fmt2 },
                    { key: 'deadValue', label: 'Dead stock value', format: fmt0 },
                    { key: 'deadPieces', label: 'Dead pieces', format: fmt0 },
                    { key: 'deadPct', label: 'Dead %', format: fmt1 },
                    { key: 'avgAge', label: 'Avg age (d)', format: fmt0 },
                ];
                fname = `karats-${cat}-${date}.csv`;
            } else if (kind === 'products') {
                const all = await fetchAllPages(
                    (args) => stockApi.products(cat, args),
                    { date, q: szDebouncedQ, sortBy: szSortBy },
                );
                rows = all.rows;
                cols = [
                    { key: 'product', label: 'Product' },
                    { key: 'pieces', label: 'Pieces', format: fmt0 },
                    { key: 'weight', label: `Weight (${unit})`, format: fmt2 },
                    { key: 'value', label: 'Stock value', format: fmt0 },
                    { key: 'pct', label: 'Share %', format: fmt1 },
                    { key: 'freshWeight', label: `Fresh weight (${unit})`, format: fmt2 },
                    { key: 'agingWeight', label: `Aging weight (${unit})`, format: fmt2 },
                    { key: 'deadWeight', label: `Dead weight (${unit})`, format: fmt2 },
                    { key: 'freshValue', label: 'Fresh value', format: fmt0 },
                    { key: 'agingValue', label: 'Aging value', format: fmt0 },
                    { key: 'deadValue', label: 'Dead value', format: fmt0 },
                    { key: 'freshPct', label: 'Fresh %', format: fmt1 },
                    { key: 'agingPct', label: 'Aging %', format: fmt1 },
                    { key: 'deadPct', label: 'Dead %', format: fmt1 },
                    { key: 'avgAge', label: 'Avg age (showroom, d)', format: fmt0 },
                    { key: 'avgAgeHo', label: 'Avg age (HO, d)', format: fmt0 },
                ];
                fname = `products-${cat}-${date}.csv`;
            } else if (kind === 'dead') {
                const all = await fetchAllPages(
                    (args) => stockApi.deadStock(cat, args),
                    { date, q: deadDebouncedQ, sortBy: deadSortBy },
                );
                rows = all.rows;
                cols = [
                    { key: 'tagId', label: 'Tag' },
                    { key: 'branch', label: 'Showroom' },
                    { key: 'vendor', label: 'Vendor' },
                    { key: 'product', label: 'Product' },
                    { key: 'mfgType', label: 'MFG type' },
                    { key: 'weight', label: unit === 'ct' ? 'Carat' : 'Weight (g)', format: fmt2 },
                    { key: 'value', label: 'Stock value', format: fmt0 },
                    { key: 'ageDays', label: 'Age in showroom (d)', format: fmt0 },
                    { key: 'ageHoDays', label: 'Age in HO (d)', format: fmt0 },
                ];
                fname = `dead-stock-${cat}-${date}.csv`;
            }

            if (!rows.length) {
                toast.error('Nothing to export for this selection.');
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

    const karatRows = karat?.rows || [];
    const tagRows = data?.rows || [];
    const tagTotal = data?.total || 0;
    const tagPages = data?.pagination?.pages || Math.max(1, Math.ceil(tagTotal / perPage));
    const tagPerPage = data?.pagination?.perPage || perPage;

    return (
        <div className="page stock-category-page stock-overview-page">
            {insightError && !insights ? (
                <EntityEmptyState
                    title={`Could not load ${meta.label} dashboard`}
                    hint={insightError}
                    action={(
                        <AppButton variant="secondary" size="sm" icon={<IconRotate size={13} />} onClick={loadInsights}>
                            Retry
                        </AppButton>
                    )}
                />
            ) : (
                <AsyncContentRegion
                    busy={busyIns}
                    ready={ready}
                    minHeight={420}
                    className="stock-overview-region stock-category-region"
                    skeleton={<CategorySkeleton />}
                >
                    <CategoryToolbar
                        date={date}
                        setDate={setDate}
                        busy={busyIns}
                        onReload={loadInsights}
                        lastLabel={`${meta.label} snapshot - ${prettyDate(date)}`}
                    />

                    {insightError && insights && (
                        <section className="stock-alert-list">
                            <div className="stock-alert is-warn">{insightError}</div>
                        </section>
                    )}

                    {insights?.alerts?.length > 0 && (
                        <section className="stock-alert-list">
                            {insights.alerts.map((alert, index) => (
                                <div key={`${alert.level}-${index}`} className={`stock-alert is-${alert.level}`}>
                                    {alert.message}
                                </div>
                            ))}
                        </section>
                    )}

                    <section className="stock-overview-kpi-grid" aria-label={`${meta.label} totals`}>
                        <StockMetricCard
                            label={`Total ${unit === 'ct' ? 'carat' : 'weight'}`}
                            value={fmtCompact(insights?.totals?.weight, 2)}
                            suffix={unit}
                            hint="Across all branches"
                            icon={<IconWeight size={15} />}
                            tone="blue"
                        />
                        <StockMetricCard
                            label="Total pieces"
                            value={fmtCompact(insights?.totals?.pieces, 2)}
                            hint={`Tags counted on ${prettyDate(date)}`}
                            icon={<IconTagStack size={15} />}
                            tone="green"
                        />
                        <StockMetricCard
                            label="Stock value"
                            value={`Rs ${fmtCompact(insights?.totals?.value)}`}
                            hint="Inventory value for this category"
                            icon={<IconStockValue size={15} />}
                            tone="gold"
                        />
                        <StockMetricCard
                            label="Showrooms"
                            value={fmtN(insights?.totals?.branches, 0)}
                            hint="Branches contributing"
                            icon={<IconShowrooms size={15} />}
                            tone="violet"
                        />
                        <StockMetricCard
                            label="Vendors"
                            value={fmtN(insights?.totals?.vendors, 0)}
                            hint="Distinct manufacturers"
                            icon={<IconVendors size={15} />}
                            tone="orange"
                        />
                        <StockMetricCard
                            label="Dead stock"
                            value={`${fmtN(insights?.age?.dead?.pct, 1)}%`}
                            hint={`Rs ${fmtCompact(insights?.age?.dead?.value)} - ${fmtN(insights?.age?.dead?.weight, 1)} ${unit}, ${fmtN(insights?.age?.dead?.pieces, 0)} pcs over ${DEAD_LO_DAYS} d`}
                            icon={<IconRisk size={15} />}
                            tone="rose"
                        />
                        <StockMetricCard
                            label="Avg age"
                            value={fmtN(insights?.totals?.avgAge, 0)}
                            suffix="d"
                            hint={`Transit avg ${fmtN(insights?.totals?.avgTransit, 0)} d`}
                            icon={<IconClock size={15} />}
                            tone="teal"
                        />
                    </section>

                    <section className="stock-category-panel">
                        <CategorySectionHead
                            title="Inventory age profile"
                            hint="Stock health by days in showroom. Action-driven scheme — Normal under 90 days, Dead beyond 365 days. Value column shows the ₹ tied up in each bucket."
                        />
                        <div className="entity-list stock-report-list stock-age-bucket-list">
                            {AGE_BUCKET_CARDS.map((bucket) => {
                                const key = `age-${bucket.key}`;
                                return (
                                    <AgeBucketCard
                                        key={key}
                                        bucket={bucket}
                                        data={insights?.age?.[bucket.key] || {}}
                                        unit={unit}
                                        isOpen={!!openCards[key]}
                                        onToggle={() => toggleCard(key)}
                                    />
                                );
                            })}
                        </div>
                        <div className="stock-age-meter-panel">
                            <StockAgeMeter buckets={insights?.age} />
                        </div>
                    </section>

                    <section className="stock-category-panel">
                        <CategorySectionHead
                            title="Karat / purity profile"
                            hint="Distribution across purity grades with dead-stock share."
                            count={karat?.rows?.length}
                        />
                        <div className="stock-category-section-actions">
                            {allowExport && (
                                <AppButton
                                    variant="secondary"
                                    size="sm"
                                    icon={<IconDownload size={13} />}
                                    loading={busyExport === 'karat'}
                                    onClick={() => exportSection('karat')}
                                >
                                    Download CSV
                                </AppButton>
                            )}
                        </div>
                        {busyKarat && !karat && <EntitySkeletonList count={4} className="stock-report-skeleton" />}
                        {karatError && !karat && (
                            <EntityEmptyState title="Could not load karat profile" hint={karatError} />
                        )}
                        {!busyKarat && karat && karatRows.length === 0 && (
                            <EntityEmptyState title="No karat data" hint="Try another snapshot date." />
                        )}
                        {karat && karatRows.length > 0 && (
                            <div className={`entity-list stock-report-list stock-karat-list ${busyKarat ? 'is-busy' : ''}`}>
                                {karatRows.map((row) => {
                                    const key = `karat-${safeId(row.karat)}`;
                                    return (
                                        <KaratCard
                                            key={key}
                                            row={row}
                                            unit={unit}
                                            isOpen={!!openCards[key]}
                                            onToggle={() => toggleCard(key)}
                                        />
                                    );
                                })}
                            </div>
                        )}
                    </section>

                    <PaginatedCardPanel
                        title="Product analysis"
                        hint={`Stock breakdown by product type (${unit}-based).`}
                        rowsData={sz}
                        busy={busySz}
                        error={szError}
                        query={szQ}
                        debouncedQuery={szDebouncedQ}
                        onQuery={setSzQ}
                        searchPlaceholder="Search product..."
                        sortBy={szSortBy}
                        onSortBy={setSzSortBy}
                        sortOptions={SORT_COMMON}
                        onReload={() => loadSz(szPage)}
                        allowExport={allowExport}
                        exportBusy={busyExport === 'products'}
                        onExport={() => exportSection('products')}
                        emptyTitle="No product data"
                        emptyHint="Try another search or snapshot date."
                        onPageChange={handleSizePage}
                        onPageSizeChange={(value) => { setSzPage(1); setSzPerPage(value); }}
                    >
                        {(rows) => rows.map((row) => {
                            const key = `products-${safeId(row.product)}`;
                            return (
                                <ProductCard
                                    key={key}
                                    row={row}
                                    unit={unit}
                                    sortBy={szSortBy}
                                    isOpen={!!openCards[key]}
                                    onToggle={() => toggleCard(key)}
                                />
                            );
                        })}
                    </PaginatedCardPanel>

                    <PaginatedCardPanel
                        title="Vendor performance"
                        hint="Vendors with weight share, dead-stock percent and average age."
                        rowsData={ven}
                        busy={busyVen}
                        error={venError}
                        query={venQ}
                        debouncedQuery={venDebouncedQ}
                        onQuery={setVenQ}
                        searchPlaceholder="Search vendor..."
                        sortBy={venSortBy}
                        onSortBy={setVenSortBy}
                        sortOptions={SORT_COMMON.filter((item) => item.value !== 'dead')}
                        onReload={() => loadVen(venPage)}
                        allowExport={allowExport}
                        exportBusy={busyExport === 'vendors'}
                        onExport={() => exportSection('vendors')}
                        emptyTitle="No vendors found"
                        emptyHint="Try another search or snapshot date."
                        onPageChange={handleVendorPage}
                        onPageSizeChange={(value) => { setVenPage(1); setVenPerPage(value); }}
                    >
                        {(rows) => rows.map((row) => {
                            const key = `vendors-${safeId(row.name)}`;
                            return (
                                <VendorCard
                                    key={key}
                                    row={row}
                                    unit={unit}
                                    sortBy={venSortBy}
                                    isOpen={!!openCards[key]}
                                    onToggle={() => toggleCard(key)}
                                />
                            );
                        })}
                    </PaginatedCardPanel>

                    <PaginatedCardPanel
                        title="Showroom scorecard"
                        hint="Per-branch weight share, age mix and HO to showroom transit days."
                        rowsData={sh}
                        busy={busySh}
                        error={shError}
                        query={shQ}
                        debouncedQuery={shDebouncedQ}
                        onQuery={setShQ}
                        searchPlaceholder="Search showroom..."
                        sortBy={shSortBy}
                        onSortBy={setShSortBy}
                        sortOptions={SORT_COMMON.filter((item) => item.value !== 'dead')}
                        onReload={() => loadSh(shPage)}
                        allowExport={allowExport}
                        exportBusy={busyExport === 'showrooms'}
                        onExport={() => exportSection('showrooms')}
                        emptyTitle="No showrooms found"
                        emptyHint="Try another search or snapshot date."
                        onPageChange={handleShowroomPage}
                        onPageSizeChange={(value) => { setShPage(1); setShPerPage(value); }}
                    >
                        {(rows) => rows.map((row) => {
                            const key = `showrooms-${safeId(row.branchId || row.code)}`;
                            return (
                                <ShowroomCard
                                    key={key}
                                    row={row}
                                    unit={unit}
                                    sortBy={shSortBy}
                                    isOpen={!!openCards[key]}
                                    onToggle={() => toggleCard(key)}
                                />
                            );
                        })}
                    </PaginatedCardPanel>

                    <PaginatedCardPanel
                        title="Dead stock action list"
                        hint={`Tags over ${DEAD_LO_DAYS} days. Use this list for return, transfer or promotion decisions.`}
                        rowsData={dead}
                        busy={busyDead}
                        error={deadError}
                        query={deadQ}
                        debouncedQuery={deadDebouncedQ}
                        onQuery={setDeadQ}
                        searchPlaceholder="Search tag, vendor, product..."
                        sortBy={deadSortBy}
                        onSortBy={setDeadSortBy}
                        sortOptions={SORT_AGE}
                        onReload={() => loadDead(deadPage)}
                        allowExport={allowExport}
                        exportBusy={busyExport === 'dead'}
                        onExport={() => exportSection('dead')}
                        emptyTitle="No dead stock matching this search"
                        emptyHint="Healthy result. Try another search if needed."
                        onPageChange={handleDeadPage}
                        onPageSizeChange={(value) => { setDeadPage(1); setDeadPerPage(value); }}
                    >
                        {(rows) => rows.map((row) => {
                            const key = `dead-${safeId(row.tagId)}`;
                            return (
                                <DeadStockCard
                                    key={key}
                                    row={row}
                                    unit={unit}
                                    sortBy={deadSortBy}
                                    isOpen={!!openCards[key]}
                                    onToggle={() => toggleCard(key)}
                                />
                            );
                        })}
                    </PaginatedCardPanel>

                    <section className="stock-report-panel stock-category-panel-block">
                        <CategorySectionHead
                            title="Tag-level drill-down"
                            hint="Browse and search every tag in the snapshot."
                            count={showTags && data ? tagTotal : undefined}
                        />
                        <div className="stock-category-section-actions">
                            <AppButton
                                variant="secondary"
                                size="sm"
                                onClick={() => setShowTags((current) => !current)}
                            >
                                {showTags ? 'Hide tags' : 'Show tags'}
                            </AppButton>
                        </div>
                        {showTags && (
                            <>
                                <SectionToolbar
                                    search={q}
                                    onSearch={setQ}
                                    searchPlaceholder="Search tag, branch or any field..."
                                    busy={busyTbl}
                                    onReload={() => loadTable(page)}
                                    allowExport={allowExport}
                                    exportBusy={busyExport === 'tags'}
                                    onExport={() => exportSection('tags')}
                                />
                                {data && (
                                    <ResultMeta
                                        total={tagTotal}
                                        shown={tagRows.length}
                                        query={debouncedQ}
                                        extra={`Branches ${fmtN(data.branches, 0)}`}
                                    />
                                )}
                                {tagError && data && <div className="stock-alert is-warn stock-panel-alert">{tagError}</div>}
                                {busyTbl && !data && <EntitySkeletonList count={5} className="stock-report-skeleton" />}
                                {!busyTbl && tagError && !data && (
                                    <EntityEmptyState title="Could not load tags" hint={tagError} />
                                )}
                                {!busyTbl && data && tagRows.length === 0 && (
                                    <EntityEmptyState title={`No ${meta.label.toLowerCase()} rows`} hint={`No rows for ${prettyDate(date)}.`} />
                                )}
                                {data && tagRows.length > 0 && (
                                    <>
                                        <div className={`entity-list stock-report-list ${busyTbl ? 'is-busy' : ''}`}>
                                            {tagRows.map((row, index) => {
                                                const key = `tags-${safeId(row._tag_id || index)}`;
                                                return (
                                                    <TagCard
                                                        key={key}
                                                        row={row}
                                                        columns={data.columns || []}
                                                        isOpen={!!openCards[key]}
                                                        onToggle={() => toggleCard(key)}
                                                    />
                                                );
                                            })}
                                        </div>
                                        <AppPagination
                                            currentPage={page}
                                            totalPages={tagPages}
                                            totalItems={tagTotal}
                                            pageSize={tagPerPage}
                                            onPageChange={handleTagPage}
                                            onPageSizeChange={(value) => { setPage(1); setPerPage(value); }}
                                        />
                                    </>
                                )}
                            </>
                        )}
                    </section>

                </AsyncContentRegion>
            )}
        </div>
    );
};

export default StockCategory;
