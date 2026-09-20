/* Stock Category dashboard (gold-plain / diamond / pjws / other).
 *
 * Answers, in order: category posture (value, weight, pieces, dead %,
 * age) → AGE PROFILE (5-bucket, where ₹ sits) → karat/purity cut →
 * product-wise → vendor-wise → showroom-wise → DEAD-STOCK action list
 * → raw tag drill-down (kept, demoted behind its toggle).
 *
 * 100% of the old page's fetches, searches, sorts and pagination are
 * preserved. Shared tables, mobile cards, filter drawers and source-aware
 * states present the same category measures.
 *
 * Exports (SEC-16, W10-07; owner decision OQ-17, export = view): the six
 * section downloads are server XLSX workbooks (/api/stock/<list>/:cat/
 * export.xlsx) behind requireExport('stock'). The server reads every row
 * with the section's search and sort inside one snapshot and opens the
 * workbook with a 'Report info' sheet; the page no longer pages the lists
 * itself, so the export rule is enforced where the data is.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { api } from '../../api/client.js';
import { stockApi } from '../../api/stock.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import {
    IconCircle, IconBox, IconLayers,
    IconRefresh, IconDownload, IconClock, IconReports, IconScale,
} from '../../components/ui/Icons.jsx';
import {
    AppButton,
    AppDropdown,
    AppDatePicker,
    AppDataTable,
    AppFilterBar,
    MobileDataCard,
    PageContainer,
    ResponsiveGrid,
    AppSearchBar,
    KpiCard,
    MetricSplit,
    SectionCard as Section,
} from '../../components/shared/index.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { prettyDate } from '../../utils/numberFormat.js';
/* Saving a server-built workbook: the shared helper does the same thing as the
   three local copies this page used to carry, and also decodes the RFC 5987
   filename*=UTF-8'' form (CLEANUP-R2-G7-FU1). */
import { readBlobError, saveWorkbook } from '../../utils/workbookDownload.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import BelowProductNormSection from './components/BelowProductNormSection.jsx';
import { stockToday as todayYMD, stockNumber, stockMoney as compactRs, stockMoneyTitle as fullRs, stockNumberLabel as fullN, stockPercentLabel as formatPct, stockCsvNumber, stockDecimalSum, stockSum, stockRatio, stockStateLabel, stockCoverageText } from '../../utils/stockReporting.js';
import '../../styles/stock-pages.css';

/* Server export of each section: its list path and the section filters the
   server applies (search and sort as on screen; the date always). */
const EXPORT_PATHS = {
    vendors: 'vendors', showrooms: 'showrooms', products: 'products',
    dead: 'dead-stock', karat: 'karats', tags: 'by-category',
};

/* Source exceptions carried by the report coverage, as on the Stock
   Dashboard: unmapped source codes reach admin and inventory only (the
   server never sends the key to other roles); duplicate tags stay inside the
   viewer's roster. */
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
                    <span className="sov-legend">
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


const META = {
    'gold-plain': {
        label: 'Gold Plain',
        icon: IconCircle,
        desc: 'Plain gold ornaments, chains, bangles, kadas and plain rings.',
    },
    diamond: {
        label: 'Diamond',
        icon: IconLayers,
        desc: 'Diamond-set inventory across your showrooms.',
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

const riskTone = (pct) => {
    if (stockNumber(pct) == null) return 'empty';
    if (Number(pct) > 25) return 'bad';
    if (Number(pct) > 12) return 'warn';
    return 'good';
};

const visiblePct = formatPct;
const compactMeasure = new Intl.NumberFormat('en-IN',{notation:'compact',maximumFractionDigits:2});

const ageOf = (sortBy, row) => sortBy === 'age_ho' ? row?.avgAgeHo : row?.avgAge;

const fmtCellValue = (v, column) => {
    if (v === null || v === undefined || v === '') return '-';
    if (/stock[\s_-]*value/i.test(String(column || ''))) return <span title={fullRs(v)}>{compactRs(v)}</span>;
    if (v instanceof Date) return prettyDate(v);
    if (typeof v === 'object') return JSON.stringify(v);
    if (typeof v === 'number') return v.toLocaleString('en-IN', { maximumFractionDigits: 2 });
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) {
        const d = new Date(v);
        if (!Number.isNaN(d)) return prettyDate(v.slice(0, 10));
    }
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return prettyDate(v);
    return String(v);
};

/* Action-driven ageing scheme — five buckets driven by the same days
   thresholds used in the backend. Labels + day ranges must stay in
   sync with backend/src/services/insights.service.js AGE_BUCKETS.
   `loDays` / `hiDays` are the single source of truth — `range` text is
   derived so the UI never carries a stale hardcoded number. */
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

const DEAD_BUCKET   = AGE_BUCKETS_UI.find((b) => b.key === 'dead');
const DEAD_LO_DAYS  = DEAD_BUCKET?.loDays ?? 365;

/* ─── Tiny page-local pieces (sov vocabulary) ───────────────────────── */

const ShareBar = ({ pct }) => (
    <span className="sov-sharebar" aria-hidden>
        <span className="sov-sharebar__fill" style={{ width: `${Math.max(0, Math.min(100, Number(pct) || 0))}%` }} />
    </span>
);

const RiskChip = ({ pct }) => (
    <span className={`stx-risk is-${riskTone(pct)}`}>{stockNumber(pct)==null ? 'No data' : `${fullN(pct,1)}% dead`}</span>
);

/* Fresh / Aging / Dead split with visible percentages. */
const HealthMixValues = ({ row }) => {
    const parts = [
        { key: 'fresh', label: 'Fresh', pct: stockNumber(row?.freshPct), value: row?.freshValue, color: 'var(--stx-normal)' },
        { key: 'aging', label: 'Aging', pct: stockNumber(row?.agingPct), value: row?.agingValue, color: 'var(--stx-push)' },
        { key: 'dead',  label: 'Dead',  pct: stockNumber(row?.deadPct), value: row?.deadValue, color: 'var(--stx-dead)' },
    ];
    const hasData = [
        row?.freshPct, row?.agingPct, row?.deadPct,
        row?.freshValue, row?.agingValue, row?.deadValue,
    ].some((value) => value !== null && value !== undefined);
    if (!hasData) {
        return <MetricSplit items={[]} ariaLabel="Stock health percentages" />;
    }

    return (
        <MetricSplit
            items={parts.map((part) => ({
                key: part.key,
                label: part.label,
                value: visiblePct(part.pct),
                color: part.color,
                title: `${part.label}: ${visiblePct(part.pct)}${part.value != null ? ` (${fullRs(part.value)})` : ''}`,
            }))}
            className="stx-health-values"
            ariaLabel="Stock health percentages"
        />
    );
};

const HealthLegend = () => (
    <div className="sov-legend" aria-hidden>
        <span className="sov-legend__item"><span className="sov-legend__dot" style={{ background: 'var(--stx-normal)' }} />Fresh &lt;90 d</span>
        <span className="sov-legend__item"><span className="sov-legend__dot" style={{ background: 'var(--stx-push)' }} />Aging 90–365 d</span>
        <span className="sov-legend__item"><span className="sov-legend__dot" style={{ background: 'var(--stx-dead)' }} />Dead {DEAD_LO_DAYS}+ d</span>
    </div>
);

const SortSelect = ({ value, onChange, options }) => (
    <AppDropdown className="stx-selectwrap" label="Sort" aria-label="Sort records"
        value={value} onChange={onChange} options={options} searchable={false} allowClear={false} />
);

const paginationMeta = (payload) => {
    const rawTotal = Number(payload?.total ?? payload?.pagination?.total);
    const total = Number.isFinite(rawTotal) ? Math.max(0, Math.trunc(rawTotal)) : 0;
    const rawPages = Number(payload?.pages ?? payload?.pagination?.pages);
    const pages = total === 0
        ? 0
        : Math.max(
            1,
            Number.isFinite(rawPages) && rawPages > 0
                ? Math.trunc(rawPages)
                : Math.ceil(total / PAGINATION_PAGE_SIZE),
        );
    return { total, pages };
};

const useSettledPageClamp = (payload, isFetching, page, pageCount, setPage) => {
    useEffect(() => {
        if (!payload || isFetching) return;
        const rawResponsePage = Number(payload.page ?? payload.pagination?.page);
        const responsePage = Number.isFinite(rawResponsePage)
            ? Math.max(1, Math.trunc(rawResponsePage))
            : page;
        const nextPage = Math.min(responsePage, pageCount || 1);
        if (page !== nextPage) setPage(nextPage);
    }, [payload, isFetching, page, pageCount, setPage]);
};

/* ─── Page ──────────────────────────────────────────────────────────── */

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
    const [page, setPage] = useState(1);
    const [showTags, setShowTags] = useState(false);
    const tagSectionToggle = useRef(null);

    const [deadPage, setDeadPage] = useState(1);
    const [deadQ, setDeadQ] = useState('');
    const [deadDebouncedQ, setDeadDQ] = useState('');
    const [deadSortBy, setDeadSortBy] = useState('age');

    const [venPage, setVenPage] = useState(1);
    const [venQ, setVenQ] = useState('');
    const [venDebouncedQ, setVenDQ] = useState('');
    const [venSortBy, setVenSortBy] = useState('weight');

    const [shPage, setShPage] = useState(1);
    const [shQ, setShQ] = useState('');
    const [shDebouncedQ, setShDQ] = useState('');
    const [shSortBy, setShSortBy] = useState('weight');

    const [szPage, setSzPage] = useState(1);
    const [szQ, setSzQ] = useState('');
    const [szDebouncedQ, setSzDQ] = useState('');
    const [szSortBy, setSzSortBy] = useState('weight');

    const [busyExport, setBusyExport] = useState(null);
    const exportLock = useRef(false);
    const exportEpoch = useRef(0);
    useEffect(() => {
        exportEpoch.current += 1; exportLock.current=false;setBusyExport(null);
        return () => {exportEpoch.current += 1;exportLock.current=false;};
    }, [user?.id,user?.sub,user?.account_type,date,cat]);

    /* ── data (React Query). One key per section, every param that shapes the
       response folded into the key so variants cache independently and a
       revisit within the cache window paints instantly (no loader). ── */
    const insightsQ = useApiQuery(
        ['stock', 'insights', { cat, date }],
        () => stockApi.insights(cat, date),
        {refetchInterval:60_000},
    );
    const insights = insightsQ.data;
    const refreshAll = () => Promise.all([insightsQ.refetch(),karatQ.refetch(),szQuery.refetch(),venQuery.refetch(),shQuery.refetch(),deadQuery.refetch(),...(showTags ? [tagsQ.refetch()] : [])]);
    const busyIns = insightsQ.isFetching;
    const insightError = insightsQ.error;
    const loadInsights = () => insightsQ.refetch();

    const unit = insights?.unit || (cat === 'diamond' ? 'ct' : 'g');

    const karatQ = useApiQuery(
        ['stock', 'karats', { cat, date }],
        () => stockApi.karats(cat, date),
        {refetchInterval:60_000},
    );
    const karat = karatQ.data;
    const busyKarat = karatQ.isFetching;
    const karatError = karatQ.error;
    const loadKarat = () => karatQ.refetch();

    const szQuery = useApiQuery(
        ['stock', 'products', { cat, date, page: szPage, perPage: PAGINATION_PAGE_SIZE, q: szDebouncedQ, sortBy: szSortBy }],
        () => stockApi.products(cat, { date, page: szPage, perPage: PAGINATION_PAGE_SIZE, q: szDebouncedQ, sortBy: szSortBy }),
        { refetchInterval: 60_000 },
    );
    const sz = szQuery.data;
    const busySz = szQuery.isFetching;
    const szError = szQuery.error;
    const loadSz = () => szQuery.refetch();

    const venQuery = useApiQuery(
        ['stock', 'cat-vendors', { cat, date, page: venPage, perPage: PAGINATION_PAGE_SIZE, q: venDebouncedQ, sortBy: venSortBy }],
        () => stockApi.vendors(cat, { date, page: venPage, perPage: PAGINATION_PAGE_SIZE, q: venDebouncedQ, sortBy: venSortBy }),
        { refetchInterval: 60_000 },
    );
    const ven = venQuery.data;
    const busyVen = venQuery.isFetching;
    const venError = venQuery.error;
    const loadVen = () => venQuery.refetch();

    const shQuery = useApiQuery(
        ['stock', 'cat-showrooms', { cat, date, page: shPage, perPage: PAGINATION_PAGE_SIZE, q: shDebouncedQ, sortBy: shSortBy }],
        () => stockApi.showrooms(cat, { date, page: shPage, perPage: PAGINATION_PAGE_SIZE, q: shDebouncedQ, sortBy: shSortBy }),
        { refetchInterval: 60_000 },
    );
    const sh = shQuery.data;
    const busySh = shQuery.isFetching;
    const shError = shQuery.error;
    const loadSh = () => shQuery.refetch();

    const deadQuery = useApiQuery(
        ['stock', 'dead', { cat, date, page: deadPage, perPage: PAGINATION_PAGE_SIZE, q: deadDebouncedQ, sortBy: deadSortBy }],
        () => stockApi.deadStock(cat, { date, page: deadPage, perPage: PAGINATION_PAGE_SIZE, q: deadDebouncedQ, sortBy: deadSortBy }),
        { refetchInterval: 60_000 },
    );
    const dead = deadQuery.data;
    const busyDead = deadQuery.isFetching;
    const deadError = deadQuery.error;
    const loadDead = () => deadQuery.refetch();

    /* Tag drill-down stays lazy — only fetched once "Show tags" is on
       (enabled gate). Heavy raw rows are never pulled until asked for. */
    const tagsQ = useApiQuery(
        ['stock', 'by-category', { cat, date, page, perPage: PAGINATION_PAGE_SIZE, q: debouncedQ }],
        () => stockApi.byCategory(cat, { date, q: debouncedQ, page, perPage: PAGINATION_PAGE_SIZE }),
        { enabled: showTags, refetchInterval: 60_000 },
    );
    const data = tagsQ.data;
    const busyTbl = tagsQ.isFetching;
    const tagError = tagsQ.error;
    const loadTable = () => tagsQ.refetch();

    const refreshError = insightsQ.refreshError || karatQ.refreshError || szQuery.refreshError || venQuery.refreshError || shQuery.refreshError || deadQuery.refreshError || (showTags && tagsQ.refreshError);
    const mixedVersions = new Set([insights,karat,sz,ven,sh,dead,...(showTags?[data]:[])].map(report=>report?.sourceVersion).filter(Boolean)).size>1;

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

    /* Footer pagination only moves the page — the key change drives the refetch. */
    const handleTagPage = (nextPage) => setPage(nextPage);
    const handleDeadPage = (nextPage) => setDeadPage(nextPage);
    const handleVendorPage = (nextPage) => setVenPage(nextPage);
    const handleShowroomPage = (nextPage) => setShPage(nextPage);
    const handleSizePage = (nextPage) => setSzPage(nextPage);

    /* Surface load failures the way the old loaders did (toast on error). */
    useEffect(() => { if (insightsQ.error) toast.error(insightsQ.error); }, [insightsQ.error]);
    useEffect(() => { if (karatQ.error)    toast.error(karatQ.error); },    [karatQ.error]);
    useEffect(() => { if (szQuery.error)   toast.error(szQuery.error); },   [szQuery.error]);
    useEffect(() => { if (venQuery.error)  toast.error(venQuery.error); },  [venQuery.error]);
    useEffect(() => { if (shQuery.error)   toast.error(shQuery.error); },   [shQuery.error]);
    useEffect(() => { if (deadQuery.error) toast.error(deadQuery.error); }, [deadQuery.error]);
    useEffect(() => { if (tagsQ.error)     toast.error(tagsQ.error); },     [tagsQ.error]);

    /* New category / date / filter → snap paginated lists back
       to page 1 (the key change then drives the refetch). */
    useEffect(() => {
        setDeadPage(1);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cat, date, deadDebouncedQ, deadSortBy]);

    useEffect(() => {
        setVenPage(1);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cat, date, venDebouncedQ, venSortBy]);

    useEffect(() => {
        setShPage(1);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cat, date, shDebouncedQ, shSortBy]);

    useEffect(() => {
        setSzPage(1);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cat, date, szDebouncedQ, szSortBy]);

    useEffect(() => {
        setPage(1);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [showTags, cat, date, debouncedQ]);

    const exportSection = async (kind) => {
        if (!allowExport || exportLock.current) return;
        const epoch=exportEpoch.current;
        exportLock.current = true;
        setBusyExport(kind);
        try {
            const searches={vendors:[venQ,venDebouncedQ],showrooms:[shQ,shDebouncedQ],tags:[q,debouncedQ],products:[szQ,szDebouncedQ],dead:[deadQ,deadDebouncedQ]};
            if(searches[kind] && searches[kind][0].trim()!==searches[kind][1]) throw new Error('Wait for the search to finish before exporting.');
            /* The section's own filters, exactly as the list reads them. */
            const sectionParams = {
                vendors: { q: venDebouncedQ, sortBy: venSortBy },
                showrooms: { q: shDebouncedQ, sortBy: shSortBy },
                products: { q: szDebouncedQ, sortBy: szSortBy },
                dead: { q: deadDebouncedQ, sortBy: deadSortBy },
                tags: { q: debouncedQ },
                karat: {},
            }[kind];
            const shownTotal = { vendors: venTotal, showrooms: shTotal, products: szTotal, dead: deadTotal, tags: tagTotal, karat: karatRows.length }[kind];
            const shownReport = { vendors: ven, showrooms: sh, products: sz, dead, tags: data, karat }[kind];
            if (!sectionParams || !EXPORT_PATHS[kind]) return;
            /* A loaded section that shows no rows has nothing to export. */
            if (shownReport && shownTotal === 0) {
                toast.error('Nothing to export for this selection.');
                return;
            }
            const params = Object.fromEntries(Object.entries({ date, ...sectionParams }).filter(([, value]) => value !== undefined && value !== null && value !== ''));
            const response = await api.get(`/stock/${EXPORT_PATHS[kind]}/${encodeURIComponent(cat)}/export.xlsx`, {
                params, responseType: 'blob', timeout: 180_000,
            });
            if(epoch!==exportEpoch.current) return;
            saveWorkbook(response, `stock-${EXPORT_PATHS[kind]}-${cat}-${date}.xlsx`);
            toast.success('Excel report downloaded.');
        } catch (err) {
            if(epoch===exportEpoch.current) toast.error(getApiErrorMessage(await readBlobError(err), 'Export failed.'));
        } finally {
            if(epoch===exportEpoch.current) {exportLock.current=false;setBusyExport(null);}
        }
    };

    /* ── derived ── */
    const karatRows = karat?.rows || [];
    const tagRows = data?.rows || [];
    const tagColumns = data?.columns || [];
    const { total: szTotal, pages: szPages } = paginationMeta(sz);
    const { total: venTotal, pages: venPages } = paginationMeta(ven);
    const { total: shTotal, pages: shPages } = paginationMeta(sh);
    const { total: deadTotal, pages: deadPages } = paginationMeta(dead);
    const { total: tagTotal, pages: tagPages } = paginationMeta(data);

    useSettledPageClamp(sz, busySz, szPage, szPages, setSzPage);
    useSettledPageClamp(ven, busyVen, venPage, venPages, setVenPage);
    useSettledPageClamp(sh, busySh, shPage, shPages, setShPage);
    useSettledPageClamp(dead, busyDead, deadPage, deadPages, setDeadPage);
    useSettledPageClamp(data, busyTbl, page, tagPages, setPage);

    const ageRows = useMemo(() => AGE_BUCKETS_UI.map((b) => ({
        ...b,
        data: insights?.age?.[b.key] || {},
    })), [insights]);

    const ageTotal = useMemo(() => ({ pieces:stockSum(ageRows.map(r=>r.data?.pieces)), weight:stockDecimalSum(ageRows.map(r=>r.data?.weight)), value:stockDecimalSum(ageRows.map(r=>r.data?.value)) }), [ageRows]);

    const maxKarat = useMemo(() => Math.max(1, ...karatRows.map((r) => Number(r.value) || 0)), [karatRows]);
    const maxSz    = useMemo(() => Math.max(1, ...(sz?.rows   || []).map((r) => Number(r.value) || 0)), [sz]);
    const maxVen   = useMemo(() => Math.max(1, ...(ven?.rows  || []).map((r) => Number(r.value) || 0)), [ven]);
    const maxSh    = useMemo(() => Math.max(1, ...(sh?.rows   || []).map((r) => Number(r.value) || 0)), [sh]);

    const exportBtn = (kind) => allowExport && (
        <AppButton variant="secondary" size="sm"
            type="button"
            className="stock-category__icon-button"
            onClick={() => exportSection(kind)}
            disabled={Boolean(busyExport)}
            loading={busyExport === kind}
            aria-label="Download Excel"
            title="Download Excel"
            icon={<IconDownload size={14} />}
        />
    );

    const reloadBtn = (onClick, sectionBusy) => (
        <AppButton variant="secondary" size="sm"
            type="button"
            className="stock-category__icon-button"
            onClick={onClick}
            disabled={sectionBusy}
            aria-label="Reload"
            title="Reload"
         icon={<IconRefresh size={14} />} />
    );

    const wtLabel = unit === 'ct' ? 'Carat' : 'Weight';

    const measure = (value,suffix='',digits=0) => stockNumber(value)==null ? 'No data' : <span title={stockCsvNumber(value)+(suffix?' '+suffix:'')}>
        {Math.abs(Number(value))>=1000 ? compactMeasure.format(Number(value)) : fullN(value,digits)}{suffix?' '+suffix:''}
    </span>;
    const valueCell = (row,max) => <span className="stock-category__money" title={fullRs(row.value)+' · '+(stockNumber(row.pct)==null?'No data':visiblePct(row.pct))+' '+wtLabel.toLowerCase()+' share'+(row.deadValue!=null?' · dead '+fullRs(row.deadValue):'')}>
        {max && stockNumber(row.value)!=null ? <ShareBar pct={stockRatio(row.value,max)} /> : null}{compactRs(row.value)}
    </span>;
    const named = (value) => <span title={value}>{value || 'No data'}</span>;
    const vendorIdentity = row => <span className="stock-category__identity"><span className="sov-code">{row.rank}</span>{named(row.name)}</span>;
    const vendorRows = (ven?.rows || []).map((row,index)=>({...row,rank:((ven?.page || 1)-1)*PAGINATION_PAGE_SIZE+index+1}));
    const branchIdentity = row => <span className="stock-category__identity"><span className="sov-code">{row.code}</span>
        <span title={row.name}>{row.name || row.code}<small className="stx-coverage-state">{stockStateLabel(row.state)}</small></span></span>;
    const ageIdentity = row => <span className="stock-category__identity">
        {!row.isTotal && <span className="stx-bdot" style={{background:row.color}} aria-hidden />}
        <span>{row.label}{row.range && <small className="stx-coverage-state">{row.range}</small>}</span>
    </span>;
    const ageDisplayRows = insights?.age ? [...ageRows.map(row=>({...row,...row.data})),{key:'total',label:'Total',isTotal:true,...ageTotal,
        pct:stockRatio(ageTotal.weight,insights.totals?.weight)}] : [];
    const ageColumns = [
        {key:'bucket',header:'Bucket',render:ageIdentity},
        {key:'pieces',header:'Pieces',align:'right',render:row=>measure(row.pieces)},
        {key:'weight',header:wtLabel,align:'right',render:row=>measure(row.weight,unit,2)},
        {key:'value',header:'Stock value',align:'right',render:row=>valueCell(row)},
        {key:'share',header:wtLabel+' share',align:'right',render:row=>stockNumber(row.pct)==null?'No data':visiblePct(row.pct)},
    ];
    const metricColumns = (max,{health=false,sort='age',bothAges=false}={}) => [
        {key:'value',header:'Stock value',align:'right',render:row=>valueCell(row,max)},
        {key:'pieces',header:'Pieces',align:'right',render:row=>measure(row.pieces)},
        {key:'weight',header:wtLabel,align:'right',render:row=>measure(row.weight,unit,2)},
        {key:'deadPct',header:'Dead stock',render:row=><RiskChip pct={row.deadPct} />},
        ...(health?[{key:'health',header:'Health',render:row=><HealthMixValues row={row} />}]:[]),
        {key:'age',header:sort==='age_ho'?'HO age':'Showroom age',align:'right',render:row=><span title={'Showroom '+fullN(row.avgAge)+' d · HO '+fullN(row.avgAgeHo)+' d'}>{measure(ageOf(sort,row),'d')}</span>},
        ...(bothAges?[{key:'ageHo',header:'HO age',align:'right',render:row=>measure(row.avgAgeHo,'d')}]:[]),
    ];
    const productColumns = [{key:'product',header:'Product',render:row=>named(row.product)},...metricColumns(maxSz,{health:true,sort:szSortBy})];
    const vendorColumns = [{key:'vendor',header:'Vendor',render:vendorIdentity},...metricColumns(maxVen,{bothAges:true})];
    const showroomColumns = [{key:'showroom',header:'Showroom',render:branchIdentity},...metricColumns(maxSh,{health:true,sort:shSortBy})];
    const karatColumns = [{key:'karat',header:'Purity',render:row=>named(String(row.karat ?? 'No data'))},...metricColumns(maxKarat),
        {key:'pct',header:wtLabel+' share',align:'right',render:row=>stockNumber(row.pct)==null?'No data':visiblePct(row.pct)}];
    const deadColumns = [
        {key:'tagId',header:'Tag',render:row=><span title={'MFG '+(row.mfgType || 'No data')}>{row.tagId}</span>},
        {key:'branch',header:'Showroom',render:row=>named(row.branch)},
        {key:'vendor',header:'Vendor',render:row=>named(row.vendor)},
        {key:'product',header:'Product',render:row=>named(row.product)},
        {key:'weight',header:wtLabel,align:'right',render:row=>measure(row.weight,unit,2)},
        {key:'value',header:'Stock value',align:'right',render:row=>valueCell(row)},
        {key:'age',header:deadSortBy==='age_ho'?'HO age':'Showroom age',align:'right',render:row=>measure(deadSortBy==='age_ho'?row.ageHoDays:row.ageDays,'d')},
    ];
    const rawColumns = [{key:'_tag_id',header:'Tag',render:row=>named(row._tag_id)},
        {key:'_branch_code',header:'Showroom',render:row=>named(row._branch_code || row._branch_code_now)},
        ...tagColumns.map(column=>({key:column,header:column,render:row=><span title={row[column]==null?'No data':String(row[column])}>{fmtCellValue(row[column],column)}</span>}))];
    const metricCard = (row,title,{health=false,share=true}={}) => <MobileDataCard title={title} fields={[
        {label:'Stock value',value:valueCell(row)}, {label:'Pieces',value:measure(row.pieces)},
        {label:wtLabel,value:measure(row.weight,unit,2)}, {label:'Dead stock',value:<RiskChip pct={row.deadPct} />},
        {label:'Showroom age',value:measure(row.avgAge,'d')}, {label:'HO age',value:measure(row.avgAgeHo,'d')},
        ...(share?[{label:wtLabel+' share',value:stockNumber(row.pct)==null?'No data':visiblePct(row.pct)}]:[]),
        ...(health?[{label:'Health',value:<HealthMixValues row={row} />}]:[]),
    ]} />;
    const categoryFilters = ({title,query,setQuery,sort,setSort,defaultSort='weight',options=SORT_COMMON,reload,loading,kind}) => <AppFilterBar labelPlacement="inline"
        mobileTitle={title} activeCount={Number(Boolean(query))+Number(Boolean(sort&&sort!==defaultSort))}
        onReset={()=>{setQuery('');if(setSort)setSort(defaultSort);}} actions={<>{reloadBtn(reload,loading)}{exportBtn(kind)}</>}>
        <AppSearchBar value={query} onChange={setQuery} placeholder={'Search '+kind+'…'} ariaLabel={'Search '+kind} />
        {setSort && <SortSelect value={sort} onChange={setSort} options={options} />}
    </AppFilterBar>;
    const toggleTags = () => {
        const next = !showTags;setShowTags(next);
        if(next && tagSectionToggle.current?.getAttribute('aria-expanded')==='false')tagSectionToggle.current.click();
    };

    return (
        <PageContainer as="div" className="page stx stock-category-page stock-category-canonical">
            <div className="sov-toolbar" role="group" aria-label="Snapshot date">
                <div className="sov-toolbar__dates">
                    <AppDatePicker label="Snapshot date" value={date} max={todayYMD()} onChange={value => value && setDate(value)} />
                </div>
                <div className="sov-toolbar__end">
                    <span className="stx-lastrun">{meta.label} snapshot · {prettyDate(date)}</span>
                    <AppButton variant="secondary" size="sm" className="stock-category__icon-button" onClick={refreshAll}
                        disabled={busyIns || busyKarat || busySz || busyVen || busySh || busyDead || busyTbl}
                        aria-label="Refresh" title="Refresh" icon={<IconRefresh size={15} />} />
                </div>
            </div>
            {(refreshError || mixedVersions) && <div className="stx-alerts" role="alert"><div className="stx-alert is-warn">
                {refreshError ? 'Refresh failed. Showing the last loaded stock. '+refreshError : 'Stock changed between sections. Refresh all sections to compare the same source.'}
            </div></div>}
            {insightError && <div className="stx-alerts" role="alert"><div className="stx-alert is-warn">{insightError}</div></div>}
            <div className="stx-alerts" role="status"><div className={'stx-alert is-'+(insights?.coverage?.complete?'info':'warn')}>
                {insights ? stockCoverageText(insights.coverage) : insightError ? 'Stock coverage could not be loaded.' : 'Loading stock coverage…'}
                {Number(insights?.totals?.unknownAgePieces)>0 && ' '+fullN(insights.totals.unknownAgePieces)+(Number(insights.totals.unknownAgePieces)===1?' piece has':' pieces have')+' no valid age.'}
            </div></div>
            <SourceExceptions coverage={insights?.coverage} date={date} />
            {insights?.alerts?.length>0 && <div className="stx-alerts">{insights.alerts.map((alert,index)=>
                <div key={alert.level+'-'+index} className={'stx-alert is-'+alert.level}>{alert.message}</div>)}</div>}

            <ResponsiveGrid mobile={2} tablet={3} desktop={3} className="stock-category__kpis">
                <KpiCard accent="indigo" icon={<IconReports size={16} />} label="Stock Value"
                    value={!insights&&!insightError?'Loading…':compactRs(insights?.totals?.value)} title={fullRs(insights?.totals?.value)}
                    sub={fullN(insights?.totals?.branches)+' showrooms · '+fullN(insights?.totals?.vendors)+' vendors'} />
                <KpiCard accent="amber" icon={<IconScale size={16} />} label={'Total '+wtLabel}
                    value={!insights&&!insightError?'Loading…':measure(insights?.totals?.weight,unit,2)} sub="across your showrooms" />
                <KpiCard accent="blue" icon={<IconBox size={16} />} label="Total Pieces"
                    value={!insights&&!insightError?'Loading…':measure(insights?.totals?.pieces)} sub={'tags counted on '+prettyDate(date)} />
                <KpiCard accent="rose" icon={<IconLayers size={16} />} label="Dead Stock"
                    value={!insights&&!insightError?'Loading…':stockNumber(insights?.age?.dead?.pct)==null?'No data':visiblePct(insights.age.dead.pct)}
                    title={fullRs(insights?.age?.dead?.value)}
                    sub={compactRs(insights?.age?.dead?.value)+' · '+fullN(insights?.age?.dead?.weight,1)+' '+unit+' over '+DEAD_LO_DAYS+' d'} />
                <KpiCard accent="teal" icon={<IconClock size={16} />} label="Avg Age"
                    value={!insights&&!insightError?'Loading…':measure(insights?.totals?.avgAge,'d')}
                    sub={'HO → showroom transit avg '+fullN(insights?.totals?.avgTransit)+' d'} />
            </ResponsiveGrid>

            <Section id="stx-age" title="Inventory Age Profile" sub={'normal under 90 d · dead beyond '+DEAD_LO_DAYS+' d'}>
                <AppDataTable caption="Age buckets" columns={ageColumns} rows={ageDisplayRows} getRowId={row=>row.key}
                    density="compact" minRows={6} loading={!insights&&!insightError} refreshing={Boolean(insights&&busyIns)}
                    error={insightError} onRetry={loadInsights} emptyTitle="No age observations" emptyMessage="Choose another date or review source coverage."
                    mobileCard={row=><MobileDataCard title={ageIdentity(row)} fields={[
                        {label:'Pieces',value:measure(row.pieces)},{label:wtLabel,value:measure(row.weight,unit,2)},
                        {label:'Stock value',value:valueCell(row)},{label:wtLabel+' share',value:stockNumber(row.pct)==null?'No data':visiblePct(row.pct)},
                    ]} />} />
            </Section>
            <Section id="stx-karat" title="Karat / Purity Profile" sub={fullN(karatRows.length)+' purity grades'}
                right={<>{reloadBtn(loadKarat,busyKarat)}{exportBtn('karat')}</>}>
                <AppDataTable caption="Karat profile" columns={karatColumns} rows={karatRows} getRowId={row=>String(row.karat)}
                    density="compact" minRows={4} loading={!karat&&!karatError} refreshing={Boolean(karat&&busyKarat)}
                    error={karatError} onRetry={loadKarat} emptyTitle="No purity observations" emptyMessage="Choose another date or review source coverage."
                    mobileCard={row=>metricCard(row,named(String(row.karat ?? 'No data')),{share:true})} />
            </Section>
            <Section id="stx-products" title="Product Analysis" sub={fullN(sz?.total)+' products · '+unit+'-based'}
                right={categoryFilters({title:'Product filters',query:szQ,setQuery:setSzQ,sort:szSortBy,setSort:setSzSortBy,reload:loadSz,loading:busySz,kind:'products'})}>
                <AppDataTable caption="Product analysis" columns={productColumns} rows={sz?.rows || []} getRowId={row=>row.product}
                    minRows={15} loading={!sz&&!szError} refreshing={Boolean(sz&&busySz)} error={szError} onRetry={loadSz}
                    emptyTitle="No product observations" emptyMessage="Clear the search or choose another date."
                    mobileCard={row=>metricCard(row,named(row.product),{health:true})}
                    pagination={{page:szPage,pageCount:szPages,totalRecords:szTotal,onChange:handleSizePage,ariaLabel:'Product analysis pagination'}} />
                <HealthLegend />
            </Section>
            <Section id="stx-vendors" title="Vendor Performance" sub={fullN(ven?.total)+' vendors · weight share + dead stock'}
                right={categoryFilters({title:'Vendor filters',query:venQ,setQuery:setVenQ,sort:venSortBy,setSort:setVenSortBy,
                    options:SORT_COMMON.filter(item=>item.value!=='dead'),reload:loadVen,loading:busyVen,kind:'vendors'})}>
                <AppDataTable caption="Vendor performance" columns={vendorColumns} rows={vendorRows} getRowId={row=>row.name}
                    minRows={15} loading={!ven&&!venError} refreshing={Boolean(ven&&busyVen)} error={venError} onRetry={loadVen}
                    emptyTitle="No vendor observations" emptyMessage="Clear the search or choose another date."
                    mobileCard={row=>metricCard(row,vendorIdentity(row))}
                    pagination={{page:venPage,pageCount:venPages,totalRecords:venTotal,onChange:handleVendorPage,ariaLabel:'Vendor performance pagination'}} />
            </Section>
            <Section id="stx-showrooms" title="Showroom Scorecard" sub={fullN(sh?.total)+' showrooms · weight share + age mix'}
                right={categoryFilters({title:'Showroom filters',query:shQ,setQuery:setShQ,sort:shSortBy,setSort:setShSortBy,
                    options:SORT_COMMON.filter(item=>item.value!=='dead'),reload:loadSh,loading:busySh,kind:'showrooms'})}>
                <AppDataTable caption="Showroom scorecard" columns={showroomColumns} rows={sh?.rows || []} getRowId={row=>row.branchId}
                    minRows={15} loading={!sh&&!shError} refreshing={Boolean(sh&&busySh)} error={shError} onRetry={loadSh}
                    emptyTitle="No showrooms match" emptyMessage="Clear the search to see every showroom in your roster."
                    mobileCard={row=>metricCard(row,branchIdentity(row),{health:true})}
                    pagination={{page:shPage,pageCount:shPages,totalRecords:shTotal,onChange:handleShowroomPage,ariaLabel:'Showroom scorecard pagination'}} />
                <HealthLegend />
            </Section>
            {['gold-plain','diamond','pjws'].includes(cat) && <>
                <BelowProductNormSection mode="below" cat={cat} date={date} allowExport={allowExport} />
                <BelowProductNormSection mode="above" cat={cat} date={date} allowExport={allowExport} />
            </>}
            <Section id="stx-dead" title="Dead Stock Action List" sub={fullN(dead?.total)+' observed tags over '+DEAD_LO_DAYS+' d'}
                right={categoryFilters({title:'Dead stock filters',query:deadQ,setQuery:setDeadQ,sort:deadSortBy,setSort:setDeadSortBy,
                    defaultSort:'age',options:SORT_AGE,reload:loadDead,loading:busyDead,kind:'dead'})}>
                <AppDataTable caption="Dead stock action list" columns={deadColumns} rows={dead?.rows || []} getRowId={row=>JSON.stringify([date,row.branch,row.tagId])}
                    minRows={15} loading={!dead&&!deadError} refreshing={Boolean(dead&&busyDead)} error={deadError} onRetry={loadDead}
                    emptyTitle="No matching dead-stock observations" emptyMessage="This search result does not establish complete stock coverage. Clear the search or review the snapshot source."
                    mobileCard={row=><MobileDataCard title={named(row.tagId)} meta={row.branch} fields={[
                        {label:'Vendor',value:named(row.vendor)},{label:'Product',value:named(row.product)},
                        {label:'Manufacturing type',value:row.mfgType || 'No data'},{label:wtLabel,value:measure(row.weight,unit,2)},
                        {label:'Stock value',value:valueCell(row)},{label:'Showroom age',value:measure(row.ageDays,'d')},
                        {label:'HO age',value:measure(row.ageHoDays,'d')},
                    ]} />}
                    pagination={{page:deadPage,pageCount:deadPages,totalRecords:deadTotal,onChange:handleDeadPage,ariaLabel:'Dead stock action list pagination'}} />
            </Section>
            <Section id="stx-tags" title="Tag-Level Drill-Down" sub={showTags&&data?fullN(tagTotal)+' tags · '+fullN(data.branches)+' showrooms':'individual source fields'}
                defaultOpen={false} toggleRef={tagSectionToggle}
                right={<AppButton variant="secondary" size="sm" onClick={toggleTags}>{showTags?'Hide tags':'Show tags'}</AppButton>}>
                {!showTags?<p className="stock-category__hint">Choose Show tags to load individual tag records.</p>:<>
                    {categoryFilters({title:'Tag filters',query:q,setQuery:setQ,reload:loadTable,loading:busyTbl,kind:'tags'})}
                    <AppDataTable caption="Tag-level stock records" columns={rawColumns} rows={tagRows} getRowId={row=>JSON.stringify([row.snapshot_date || date,row._branch_id ?? row._branch_code ?? row._branch_code_now,row._tag_id])}
                        minRows={15} loading={!data&&!tagError} refreshing={Boolean(data&&busyTbl)} error={tagError} onRetry={loadTable}
                        emptyTitle="No matching tags" emptyMessage="Clear the search or choose another date."
                        mobileCard={row=><MobileDataCard title={named(row._tag_id)} meta={row._branch_code || row._branch_code_now}
                            fields={tagColumns.slice(0,4).map(column=>({label:column,value:fmtCellValue(row[column],column)}))} />}
                        renderExpandedRow={row=><dl className="stock-category__tag-fields">{tagColumns.map(column=>
                            <div key={column}><dt>{column}</dt><dd>{fmtCellValue(row[column],column)}</dd></div>)}</dl>}
                        expandLabel="source fields"
                        pagination={{page,pageCount:tagPages,totalRecords:tagTotal,onChange:handleTagPage,ariaLabel:'Tag-level drill-down pagination'}} />
                </>}
            </Section>
        </PageContainer>
    );
};

export default StockCategory;
