/* Stock Category dashboard (gold-plain / diamond / pjws / other).
 *
 * Answers, in order: category posture (value, weight, pieces, dead %,
 * age) → AGE PROFILE (5-bucket, where ₹ sits) → karat/purity cut →
 * product-wise → vendor-wise → showroom-wise → DEAD-STOCK action list
 * → raw tag drill-down (kept, demoted behind its toggle).
 *
 * 100% of the old page's fetches, searches, sorts, pagination and six
 * CSV exports are preserved — presentation moved to the approved .sov
 * pattern (KpiCard row → SectionCard grid tables, ONE aging colour
 * scale). Styles: styles/stock-pages.css (.stx namespace).
 */

import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { stockApi } from '../../api/stock.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import {
    IconCircle, IconBox, IconLayers,
    IconRefresh, IconDownload, IconClock, IconReports, IconScale,
} from '../../components/ui/Icons.jsx';
import {
    AppButton,
    AppPagination,
    AppSearchBar,
    BrandLoader,
    EntityEmptyState,
    KpiCard,
    SectionCard as Section,
} from '../../components/shared/index.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { toCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import { compactRs, fullRs, fullN, prettyDate } from '../../utils/numberFormat.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import BelowProductNormSection from './components/BelowProductNormSection.jsx';
import '../../styles/stock-pages.css';

const todayYMD = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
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

const fmtCellValue = (v, column) => {
    if (v === null || v === undefined || v === '') return '-';
    if (/stock[\s_-]*value/i.test(String(column || ''))) return `₹${fullN(v, 0)}`;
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
    { key: 'normal',    label: 'Normal',    loDays: 0,   hiDays: 90,   color: '#10b981' },
    { key: 'monitor',   label: 'Monitor',   loDays: 90,  hiDays: 180,  color: '#14b8a6' },
    { key: 'push',      label: 'Push',      loDays: 180, hiDays: 270,  color: '#f59e0b' },
    { key: 'clearance', label: 'Clearance', loDays: 270, hiDays: 365,  color: '#f97316' },
    { key: 'dead',      label: 'Dead',      loDays: 365, hiDays: null, color: '#f43f5e' },
].map((b) => ({
    ...b,
    range: b.hiDays === null ? `${b.loDays}+ d` : `${b.loDays}–${b.hiDays} d`,
}));

const DEAD_BUCKET   = AGE_BUCKETS_UI.find((b) => b.key === 'dead');
const DEAD_LO_DAYS  = DEAD_BUCKET?.loDays ?? 365;

/* ─── Tiny page-local pieces (sov vocabulary) ───────────────────────── */

const ShareBar = ({ pct }) => (
    <span className="sov-sharebar" aria-hidden>
        <span className="sov-sharebar__fill" style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
    </span>
);

const RiskChip = ({ pct }) => (
    <span className={`stx-risk is-${riskTone(pct)}`}>{fullN(pct, 1)}% dead</span>
);

/* Fresh / Aging / Dead health strip (rows that carry the three pcts). */
const HealthMix = ({ row }) => {
    const parts = [
        { key: 'fresh', label: 'Fresh', pct: Number(row?.freshPct || 0), value: row?.freshValue },
        { key: 'aging', label: 'Aging', pct: Number(row?.agingPct || 0), value: row?.agingValue },
        { key: 'dead',  label: 'Dead',  pct: Number(row?.deadPct  || 0), value: row?.deadValue },
    ].filter((p) => p.pct > 0);
    if (!parts.length) return <span className="stx-agemix" aria-hidden />;
    const title = parts
        .map((p) => `${p.label} ${fullN(p.pct, 1)}%${p.value != null ? ` (${compactRs(p.value)})` : ''}`)
        .join(' · ');
    return (
        <span className="stx-agemix" title={title} aria-hidden>
            {parts.map((p) => <span key={p.key} className={`seg-${p.key}`} style={{ width: `${p.pct}%` }} />)}
        </span>
    );
};

const HealthLegend = () => (
    <div className="sov-legend" aria-hidden>
        <span className="sov-legend__item"><span className="sov-legend__dot" style={{ background: '#10b981' }} />Fresh &lt;90 d</span>
        <span className="sov-legend__item"><span className="sov-legend__dot" style={{ background: '#f59e0b' }} />Aging 90–365 d</span>
        <span className="sov-legend__item"><span className="sov-legend__dot" style={{ background: '#f43f5e' }} />Dead {DEAD_LO_DAYS}+ d</span>
    </div>
);

const SortSelect = ({ value, onChange, options }) => (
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

    /* ── data (React Query). One key per section, every param that shapes the
       response folded into the key so variants cache independently and a
       revisit within the cache window paints instantly (no loader). ── */
    const insightsQ = useApiQuery(
        ['stock', 'insights', { cat, date }],
        () => stockApi.insights(cat, date),
    );
    const insights = insightsQ.data;
    const busyIns = insightsQ.isFetching;
    const insightError = insightsQ.error;
    const loadInsights = () => insightsQ.refetch();

    const unit = insights?.unit || (cat === 'diamond' ? 'ct' : 'g');

    const karatQ = useApiQuery(
        ['stock', 'karats', { cat, date }],
        () => stockApi.karats(cat, date),
    );
    const karat = karatQ.data;
    const busyKarat = karatQ.isFetching;
    const karatError = karatQ.error;
    const loadKarat = () => karatQ.refetch();

    const szQuery = useApiQuery(
        ['stock', 'products', { cat, date, page: szPage, perPage: PAGINATION_PAGE_SIZE, q: szDebouncedQ, sortBy: szSortBy }],
        () => stockApi.products(cat, { date, page: szPage, perPage: PAGINATION_PAGE_SIZE, q: szDebouncedQ, sortBy: szSortBy }),
        { placeholderData: (prev) => prev },
    );
    const sz = szQuery.data;
    const busySz = szQuery.isFetching;
    const szError = szQuery.error;
    const loadSz = () => szQuery.refetch();

    const venQuery = useApiQuery(
        ['stock', 'cat-vendors', { cat, date, page: venPage, perPage: PAGINATION_PAGE_SIZE, q: venDebouncedQ, sortBy: venSortBy }],
        () => stockApi.vendors(cat, { date, page: venPage, perPage: PAGINATION_PAGE_SIZE, q: venDebouncedQ, sortBy: venSortBy }),
        { placeholderData: (prev) => prev },
    );
    const ven = venQuery.data;
    const busyVen = venQuery.isFetching;
    const venError = venQuery.error;
    const loadVen = () => venQuery.refetch();

    const shQuery = useApiQuery(
        ['stock', 'cat-showrooms', { cat, date, page: shPage, perPage: PAGINATION_PAGE_SIZE, q: shDebouncedQ, sortBy: shSortBy }],
        () => stockApi.showrooms(cat, { date, page: shPage, perPage: PAGINATION_PAGE_SIZE, q: shDebouncedQ, sortBy: shSortBy }),
        { placeholderData: (prev) => prev },
    );
    const sh = shQuery.data;
    const busySh = shQuery.isFetching;
    const shError = shQuery.error;
    const loadSh = () => shQuery.refetch();

    const deadQuery = useApiQuery(
        ['stock', 'dead', { cat, date, page: deadPage, perPage: PAGINATION_PAGE_SIZE, q: deadDebouncedQ, sortBy: deadSortBy }],
        () => stockApi.deadStock(cat, { date, page: deadPage, perPage: PAGINATION_PAGE_SIZE, q: deadDebouncedQ, sortBy: deadSortBy }),
        { placeholderData: (prev) => prev },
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
        { enabled: showTags, placeholderData: (prev) => prev },
    );
    const data = tagsQ.data;
    const busyTbl = tagsQ.isFetching;
    const tagError = tagsQ.error;
    const loadTable = () => tagsQ.refetch();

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
                    { perPage: PAGINATION_PAGE_SIZE },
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
                    { perPage: PAGINATION_PAGE_SIZE },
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
                    { perPage: PAGINATION_PAGE_SIZE },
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
                    { perPage: PAGINATION_PAGE_SIZE },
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
                    { perPage: PAGINATION_PAGE_SIZE },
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

    const ageTotal = useMemo(() => ageRows.reduce((acc, r) => ({
        pieces: acc.pieces + Number(r.data?.pieces || 0),
        weight: acc.weight + Number(r.data?.weight || 0),
        value:  acc.value  + Number(r.data?.value  || 0),
    }), { pieces: 0, weight: 0, value: 0 }), [ageRows]);

    const maxKarat = useMemo(() => Math.max(1, ...karatRows.map((r) => Number(r.value) || 0)), [karatRows]);
    const maxSz    = useMemo(() => Math.max(1, ...(sz?.rows   || []).map((r) => Number(r.value) || 0)), [sz]);
    const maxVen   = useMemo(() => Math.max(1, ...(ven?.rows  || []).map((r) => Number(r.value) || 0)), [ven]);
    const maxSh    = useMemo(() => Math.max(1, ...(sh?.rows   || []).map((r) => Number(r.value) || 0)), [sh]);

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

    const wtLabel = unit === 'ct' ? 'Carat' : 'Weight';

    return (
        <div className="page stx stock-category-page">

            {/* ── Toolbar — snapshot date · refresh ── */}
            <div className="sov-toolbar" role="group" aria-label="Snapshot date">
                <div className="sov-toolbar__dates">
                    <input
                        type="date" className="sov-date" value={date} max={todayYMD()}
                        onChange={(e) => e.target.value && setDate(e.target.value)}
                        aria-label="Snapshot date"
                    />
                </div>
                <div className="sov-toolbar__end">
                    <span className="stx-lastrun">{meta.label} snapshot · {prettyDate(date)}</span>
                    <button
                        type="button"
                        className={`sov-iconbtn ${busyIns ? 'is-busy' : ''}`}
                        onClick={loadInsights}
                        disabled={busyIns}
                        aria-label="Refresh"
                        title="Refresh"
                    >
                        <IconRefresh size={15} />
                    </button>
                </div>
            </div>

            {insightError && !insights ? (
                <EntityEmptyState
                    title={`Could not load ${meta.label} dashboard`}
                    hint={insightError}
                    action={(
                        <AppButton variant="secondary" size="sm" icon={<IconRefresh size={13} />} onClick={loadInsights}>
                            Retry
                        </AppButton>
                    )}
                />
            ) : !insights ? (
                <BrandLoader label={`Loading ${meta.label} stock…`} className="stx-pageloader" />
            ) : (
            <>
            {insightError && (
                <div className="stx-alerts"><div className="stx-alert is-warn">{insightError}</div></div>
            )}

            {insights?.alerts?.length > 0 && (
                <div className="stx-alerts">
                    {insights.alerts.map((alert, index) => (
                        <div key={`${alert.level}-${index}`} className={`stx-alert is-${alert.level}`}>
                            {alert.message}
                        </div>
                    ))}
                </div>
            )}

            {/* ── KPI row ── */}
            <div className="sov-kpis">
                <KpiCard
                    accent="indigo"
                    icon={<IconReports size={16} />}
                    label="Stock Value"
                    value={compactRs(insights?.totals?.value)}
                    title={fullRs(insights?.totals?.value)}
                    sub={`${fullN(insights?.totals?.branches, 0)} showrooms · ${fullN(insights?.totals?.vendors, 0)} vendors`}
                />
                <KpiCard
                    accent="amber"
                    icon={<IconScale size={16} />}
                    label={`Total ${wtLabel}`}
                    value={`${fullN(insights?.totals?.weight, 2)} ${unit}`}
                    sub="across all branches"
                />
                <KpiCard
                    accent="blue"
                    icon={<IconBox size={16} />}
                    label="Total Pieces"
                    value={fullN(insights?.totals?.pieces)}
                    sub={`tags counted on ${prettyDate(date)}`}
                />
                <KpiCard
                    accent="rose"
                    icon={<IconLayers size={16} />}
                    label="Dead Stock"
                    value={`${fullN(insights?.age?.dead?.pct, 1)}%`}
                    title={fullRs(insights?.age?.dead?.value)}
                    sub={`${compactRs(insights?.age?.dead?.value)} · ${fullN(insights?.age?.dead?.weight, 1)} ${unit} over ${DEAD_LO_DAYS} d`}
                />
                <KpiCard
                    accent="teal"
                    icon={<IconClock size={16} />}
                    label="Avg Age"
                    value={`${fullN(insights?.totals?.avgAge, 0)} d`}
                    sub={`HO → showroom transit avg ${fullN(insights?.totals?.avgTransit, 0)} d`}
                />
            </div>

            {/* ── Age profile — 5-bucket action scheme ── */}
            <Section
                id="stx-age"
                title="Inventory Age Profile"
                sub={`normal under 90 d · dead beyond ${DEAD_LO_DAYS} d`}
            >
                <AgeOverviewStrip rows={ageRows} />
                <div className="sov-table stx-t--buckets" role="table" aria-label="Age buckets">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader">Bucket</span>
                        <span role="columnheader" className="num hide-sm">Pieces</span>
                        <span role="columnheader" className="num hide-sm">{wtLabel}</span>
                        <span role="columnheader" className="num">Value</span>
                        <span role="columnheader" className="num">Share</span>
                    </div>
                    {ageRows.map((b) => (
                        <div key={b.key} className="sov-tr" role="row">
                            <span className="sov-entity" role="cell">
                                <span className="stx-bdot" style={{ background: b.color }} aria-hidden />
                                <span className="sov-entity__name">{b.label}</span>
                                <span className="sov-muted" style={{ fontSize: 'var(--fs-2xs)' }}>{b.range}</span>
                            </span>
                            <span className="num hide-sm" role="cell">{fullN(b.data?.pieces, 0)}</span>
                            <span className="num hide-sm" role="cell">{fullN(b.data?.weight, 2)} {unit}</span>
                            <span className="num strong" role="cell" title={fullRs(b.data?.value)}>{compactRs(b.data?.value)}</span>
                            <span className="num" role="cell">
                                <ShareBar pct={Number(b.data?.pct || 0)} />
                                {fullN(b.data?.pct, 1)}%
                            </span>
                        </div>
                    ))}
                    <div className="sov-tr sov-tr--total" role="row">
                        <span className="stx-totallabel" role="cell">Total</span>
                        <span className="num hide-sm" role="cell">{fullN(ageTotal.pieces, 0)}</span>
                        <span className="num hide-sm" role="cell">{fullN(ageTotal.weight, 2)} {unit}</span>
                        <span className="num" role="cell" title={fullRs(ageTotal.value)}>{compactRs(ageTotal.value)}</span>
                        <span className="num" role="cell">100%</span>
                    </div>
                </div>
            </Section>

            {/* ── Karat / purity ── */}
            <Section
                id="stx-karat"
                title="Karat / Purity Profile"
                sub={`${fullN(karatRows.length, 0)} purity grades`}
                right={<div className="stx-tools">{exportBtn('karat')}</div>}
            >
                {karatError && !karat && <div className="sov-empty">{karatError}</div>}
                {busyKarat && !karat && <SkRows rows={4} />}
                {karat && karatRows.length === 0 && (
                    <div className="sov-empty">No karat data for {prettyDate(date)}.</div>
                )}
                {karat && karatRows.length > 0 && (
                <div className={`sov-table stx-t--karat ${busyKarat ? 'is-busy' : ''}`} role="table" aria-label="Karat profile">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader">Purity</span>
                        <span role="columnheader" className="num">Pieces</span>
                        <span role="columnheader" className="num hide-sm">{wtLabel}</span>
                        <span role="columnheader" className="num">Value</span>
                        <span role="columnheader" className="num hide-sm">Share</span>
                        <span role="columnheader" className="num">Dead</span>
                        <span role="columnheader" className="num hide-md">Age</span>
                    </div>
                    {karatRows.map((r) => (
                        <div key={String(r.karat)} className="sov-tr" role="row">
                            <span className="sov-entity" role="cell">
                                <span className="sov-code sov-code--soft">{String(r.karat || '—')}</span>
                            </span>
                            <span className="num" role="cell">{fullN(r.pieces, 0)}</span>
                            <span className="num hide-sm" role="cell">{fullN(r.weight, 2)} {unit}</span>
                            <span className="num strong" role="cell" title={fullRs(r.value)}>{compactRs(r.value)}</span>
                            <span className="num hide-sm" role="cell">
                                <ShareBar pct={(Number(r.value) / maxKarat) * 100} />
                                {fullN(r.pct, 1)}%
                            </span>
                            <span className="num" role="cell"><RiskChip pct={r.deadPct} /></span>
                            <span className="num hide-md" role="cell">{fullN(r.avgAge, 0)} d</span>
                        </div>
                    ))}
                </div>
                )}
            </Section>

            {/* ── Product-wise ── */}
            <Section
                id="stx-products"
                title="Product Analysis"
                sub={`${fullN(sz?.total ?? 0)} products · ${unit}-based`}
                footer={(
                    <AppPagination
                        page={szPage}
                        pageCount={szPages}
                        totalRecords={szTotal}
                        onChange={handleSizePage}
                        loading={busySz}
                        ariaControls="stx-products"
                        ariaLabel="Product analysis pagination"
                    />
                )}
                right={
                    <div className="stx-tools">
                        <AppSearchBar value={szQ} onChange={setSzQ} placeholder="Search product…" ariaLabel="Search product" />
                        <SortSelect value={szSortBy} onChange={setSzSortBy} options={SORT_COMMON} />
                        {reloadBtn(() => loadSz(szPage), busySz)}
                        {exportBtn('products')}
                    </div>
                }
            >
                {szError && sz && <div className="stx-alert is-warn">{szError}</div>}
                {!sz ? (
                    szError ? <div className="sov-empty">{szError}</div> : <SkRows rows={6} />
                ) : sz.rows?.length === 0 ? (
                    <div className="sov-empty">No product data. Try another search or snapshot date.</div>
                ) : (
                <>
                <div className={`sov-table stx-t--products ${busySz ? 'is-busy' : ''}`} role="table" aria-label="Product analysis">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader">Product</span>
                        <span role="columnheader" className="num">Value</span>
                        <span role="columnheader" className="num hide-sm">Pieces</span>
                        <span role="columnheader" className="num hide-sm">{wtLabel}</span>
                        <span role="columnheader" className="num">Dead</span>
                        <span role="columnheader" className="hide-sm">Health</span>
                        <span role="columnheader" className="num hide-md">Age</span>
                    </div>
                    {(sz.rows || []).map((r) => (
                        <div key={r.product} className="sov-tr" role="row">
                            <span className="sov-entity" role="cell">
                                <span className="sov-entity__name" title={r.product}>{r.product}</span>
                            </span>
                            <span className="num strong" role="cell" title={`${fullRs(r.value)} · ${fullN(r.pct, 1)}% share`}>
                                <ShareBar pct={(Number(r.value) / maxSz) * 100} />
                                {compactRs(r.value)}
                            </span>
                            <span className="num hide-sm" role="cell">{fullN(r.pieces, 0)}</span>
                            <span className="num hide-sm" role="cell">{fullN(r.weight, 2)} {unit}</span>
                            <span className="num" role="cell"><RiskChip pct={r.deadPct} /></span>
                            <span className="hide-sm" role="cell"><HealthMix row={r} /></span>
                            <span className="num hide-md" role="cell" title={`Showroom ${fullN(r.avgAge, 0)} d · HO ${fullN(r.avgAgeHo, 0)} d`}>
                                {fullN(ageOf(szSortBy, r), 0)} d
                            </span>
                        </div>
                    ))}
                </div>
                <HealthLegend />
                </>
                )}
            </Section>

            {/* ── Vendor-wise ── */}
            <Section
                id="stx-vendors"
                title="Vendor Performance"
                sub={`${fullN(ven?.total ?? 0)} vendors · weight share + dead stock`}
                footer={(
                    <AppPagination
                        page={venPage}
                        pageCount={venPages}
                        totalRecords={venTotal}
                        onChange={handleVendorPage}
                        loading={busyVen}
                        ariaControls="stx-vendors"
                        ariaLabel="Vendor performance pagination"
                    />
                )}
                right={
                    <div className="stx-tools">
                        <AppSearchBar value={venQ} onChange={setVenQ} placeholder="Search vendor…" ariaLabel="Search vendor" />
                        <SortSelect value={venSortBy} onChange={setVenSortBy} options={SORT_COMMON.filter((item) => item.value !== 'dead')} />
                        {reloadBtn(() => loadVen(venPage), busyVen)}
                        {exportBtn('vendors')}
                    </div>
                }
            >
                {venError && ven && <div className="stx-alert is-warn">{venError}</div>}
                {!ven ? (
                    venError ? <div className="sov-empty">{venError}</div> : <SkRows rows={6} />
                ) : ven.rows?.length === 0 ? (
                    <div className="sov-empty">No vendors found. Try another search or snapshot date.</div>
                ) : (
                <div className={`sov-table stx-t--cvendors ${busyVen ? 'is-busy' : ''}`} role="table" aria-label="Vendor performance">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader">Vendor</span>
                        <span role="columnheader" className="num">Value</span>
                        <span role="columnheader" className="num hide-sm">Pieces</span>
                        <span role="columnheader" className="num hide-sm">{wtLabel}</span>
                        <span role="columnheader" className="num">Dead</span>
                        <span role="columnheader" className="num hide-sm">Age</span>
                        <span role="columnheader" className="num hide-md">HO age</span>
                    </div>
                    {(ven.rows || []).map((r, i) => (
                        <div key={r.name || i} className="sov-tr" role="row">
                            <span className="sov-entity" role="cell">
                                <span className="sov-rank">{((ven.page || 1) - 1) * PAGINATION_PAGE_SIZE + i + 1}</span>
                                <span className="sov-entity__name" title={r.name}>{r.name}</span>
                            </span>
                            <span className="num strong" role="cell" title={`${fullRs(r.value)} · ${fullN(r.pct, 1)}% share · dead ${compactRs(r.deadValue)}`}>
                                <ShareBar pct={(Number(r.value) / maxVen) * 100} />
                                {compactRs(r.value)}
                            </span>
                            <span className="num hide-sm" role="cell">{fullN(r.pieces, 0)}</span>
                            <span className="num hide-sm" role="cell">{fullN(r.weight, 2)} {unit}</span>
                            <span className="num" role="cell"><RiskChip pct={r.deadPct} /></span>
                            <span className="num hide-sm" role="cell">{fullN(r.avgAge, 0)} d</span>
                            <span className="num hide-md" role="cell">{fullN(r.avgAgeHo, 0)} d</span>
                        </div>
                    ))}
                </div>
                )}
            </Section>

            {/* ── Showroom-wise ── */}
            <Section
                id="stx-showrooms"
                title="Showroom Scorecard"
                sub={`${fullN(sh?.total ?? 0)} showrooms · weight share + age mix`}
                footer={(
                    <AppPagination
                        page={shPage}
                        pageCount={shPages}
                        totalRecords={shTotal}
                        onChange={handleShowroomPage}
                        loading={busySh}
                        ariaControls="stx-showrooms"
                        ariaLabel="Showroom scorecard pagination"
                    />
                )}
                right={
                    <div className="stx-tools">
                        <AppSearchBar value={shQ} onChange={setShQ} placeholder="Search showroom…" ariaLabel="Search showroom" />
                        <SortSelect value={shSortBy} onChange={setShSortBy} options={SORT_COMMON.filter((item) => item.value !== 'dead')} />
                        {reloadBtn(() => loadSh(shPage), busySh)}
                        {exportBtn('showrooms')}
                    </div>
                }
            >
                {shError && sh && <div className="stx-alert is-warn">{shError}</div>}
                {!sh ? (
                    shError ? <div className="sov-empty">{shError}</div> : <SkRows rows={6} />
                ) : sh.rows?.length === 0 ? (
                    <div className="sov-empty">No showrooms found. Try another search or snapshot date.</div>
                ) : (
                <>
                <div className={`sov-table stx-t--cstock ${busySh ? 'is-busy' : ''}`} role="table" aria-label="Showroom scorecard">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader">Showroom</span>
                        <span role="columnheader" className="num">Value</span>
                        <span role="columnheader" className="num hide-sm">Pieces</span>
                        <span role="columnheader" className="num hide-sm">{wtLabel}</span>
                        <span role="columnheader" className="num">Dead</span>
                        <span role="columnheader" className="hide-sm">Health</span>
                        <span role="columnheader" className="num hide-md">Age</span>
                    </div>
                    {(sh.rows || []).map((r) => (
                        <div key={r.branchId || r.code} className="sov-tr" role="row">
                            <span className="sov-entity" role="cell">
                                <span className="sov-code">{r.code || 'BR'}</span>
                                <span className="sov-entity__name" title={r.name}>{r.name || r.code}</span>
                            </span>
                            <span className="num strong" role="cell" title={`${fullRs(r.value)} · ${fullN(r.pct, 1)}% share`}>
                                <ShareBar pct={(Number(r.value) / maxSh) * 100} />
                                {compactRs(r.value)}
                            </span>
                            <span className="num hide-sm" role="cell">{fullN(r.pieces, 0)}</span>
                            <span className="num hide-sm" role="cell">{fullN(r.weight, 2)} {unit}</span>
                            <span className="num" role="cell"><RiskChip pct={r.deadPct} /></span>
                            <span className="hide-sm" role="cell"><HealthMix row={r} /></span>
                            <span className="num hide-md" role="cell" title={`Showroom ${fullN(r.avgAge, 0)} d · HO ${fullN(r.avgAgeHo, 0)} d`}>
                                {fullN(ageOf(shSortBy, r), 0)} d
                            </span>
                        </div>
                    ))}
                </div>
                <HealthLegend />
                </>
                )}
            </Section>

            {['gold-plain', 'diamond', 'pjws'].includes(cat) && (
                <>
                    <BelowProductNormSection
                        mode="below"
                        cat={cat}
                        date={date}
                        allowExport={allowExport}
                    />
                    <BelowProductNormSection
                        mode="above"
                        cat={cat}
                        date={date}
                        allowExport={allowExport}
                    />
                </>
            )}

            {/* ── Dead stock action list ── */}
            <Section
                id="stx-dead"
                title="Dead Stock Action List"
                sub={`${fullN(dead?.total ?? 0)} tags over ${DEAD_LO_DAYS} d · return / transfer / promote`}
                footer={(
                    <AppPagination
                        page={deadPage}
                        pageCount={deadPages}
                        totalRecords={deadTotal}
                        onChange={handleDeadPage}
                        loading={busyDead}
                        ariaControls="stx-dead"
                        ariaLabel="Dead stock action list pagination"
                    />
                )}
                right={
                    <div className="stx-tools">
                        <AppSearchBar value={deadQ} onChange={setDeadQ} placeholder="Search tag, vendor, product…" ariaLabel="Search dead stock" />
                        <SortSelect value={deadSortBy} onChange={setDeadSortBy} options={SORT_AGE} />
                        {reloadBtn(() => loadDead(deadPage), busyDead)}
                        {exportBtn('dead')}
                    </div>
                }
            >
                {deadError && dead && <div className="stx-alert is-warn">{deadError}</div>}
                {!dead ? (
                    deadError ? <div className="sov-empty">{deadError}</div> : <SkRows rows={6} />
                ) : dead.rows?.length === 0 ? (
                    <div className="sov-empty">No dead stock matching this search — healthy result.</div>
                ) : (
                <div className={`sov-table stx-t--dead ${busyDead ? 'is-busy' : ''}`} role="table" aria-label="Dead stock action list">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader">Tag</span>
                        <span role="columnheader">Showroom</span>
                        <span role="columnheader" className="hide-sm">Vendor</span>
                        <span role="columnheader" className="hide-md">Product</span>
                        <span role="columnheader" className="num hide-sm">{unit === 'ct' ? 'Carat' : 'Weight'}</span>
                        <span role="columnheader" className="num">Value</span>
                        <span role="columnheader" className="num">Age</span>
                    </div>
                    {(dead.rows || []).map((r) => (
                        <div key={r.tagId} className="sov-tr" role="row">
                            <span className="sov-entity" role="cell">
                                <span className="sov-entity__name" title={`${r.tagId} · MFG ${r.mfgType || '—'}`}>{r.tagId}</span>
                            </span>
                            <span role="cell"><span className="sov-code sov-code--soft">{r.branch || '—'}</span></span>
                            <span className="hide-sm" role="cell">
                                <span className="sov-entity__name" title={r.vendor}>{r.vendor || '—'}</span>
                            </span>
                            <span className="hide-md" role="cell">
                                <span className="sov-entity__name" title={r.product}>{r.product || '—'}</span>
                            </span>
                            <span className="num hide-sm" role="cell">{fullN(r.weight, 2)} {unit}</span>
                            <span className="num strong" role="cell" title={fullRs(r.value)}>{compactRs(r.value)}</span>
                            <span className="num" role="cell">
                                <span className="stx-risk is-bad">{fullN(deadSortBy === 'age_ho' ? r.ageHoDays : r.ageDays, 0)} d</span>
                            </span>
                        </div>
                    ))}
                </div>
                )}
            </Section>

            {/* ── Tag-level drill-down (raw rows — kept, demoted) ── */}
            <Section
                id="stx-tags"
                title="Tag-Level Drill-Down"
                sub={showTags && data ? `${fullN(tagTotal, 0)} tags · ${fullN(data.branches, 0)} branches` : 'every raw tag in the snapshot'}
                defaultOpen={false}
                footer={showTags ? (
                    <AppPagination
                        page={page}
                        pageCount={tagPages}
                        totalRecords={tagTotal}
                        onChange={handleTagPage}
                        loading={busyTbl}
                        ariaControls="stx-tags"
                        ariaLabel="Tag-level drill-down pagination"
                    />
                ) : null}
                right={
                    <div className="stx-tools">
                        <AppButton variant="secondary" size="sm" onClick={() => setShowTags((current) => !current)}>
                            {showTags ? 'Hide tags' : 'Show tags'}
                        </AppButton>
                    </div>
                }
            >
                {!showTags ? (
                    <div className="sov-empty">Raw tag rows stay hidden until you press “Show tags” — they are heavy and rarely needed.</div>
                ) : (
                <>
                    <div className="stx-tools" style={{ marginBottom: 10 }}>
                        <AppSearchBar value={q} onChange={setQ} placeholder="Search tag, branch or any field…" ariaLabel="Search tags" />
                        {reloadBtn(() => loadTable(page), busyTbl)}
                        {exportBtn('tags')}
                    </div>
                    {tagError && data && <div className="stx-alert is-warn">{tagError}</div>}
                    {busyTbl && !data && <SkRows rows={6} />}
                    {!busyTbl && tagError && !data && <div className="sov-empty">{tagError}</div>}
                    {!busyTbl && data && tagRows.length === 0 && (
                        <div className="sov-empty">No {meta.label.toLowerCase()} rows for {prettyDate(date)}.</div>
                    )}
                    {data && tagRows.length > 0 && (
                        <div className={`stx-rawwrap ${busyTbl ? 'is-busy' : ''}`}>
                            <table className="stx-rawtable">
                                <thead>
                                    <tr>
                                        <th>Tag</th>
                                        <th>Branch</th>
                                        {tagColumns.map((c) => <th key={c}>{c}</th>)}
                                    </tr>
                                </thead>
                                <tbody>
                                    {tagRows.map((row, index) => (
                                        <tr key={row._tag_id || index}>
                                            <td><strong>{row._tag_id || '—'}</strong></td>
                                            <td>{row._branch_code || row._branch_code_now || '—'}</td>
                                            {tagColumns.map((c) => <td key={c}>{fmtCellValue(row[c], c)}</td>)}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </>
                )}
            </Section>
            </>
            )}
        </div>
    );
};

/* Overall age strip above the bucket table — one wide stacked bar. */
const AgeOverviewStrip = ({ rows }) => {
    const parts = rows.filter((b) => Number(b.data?.pct || 0) > 0);
    return (
        <>
            <span className="stx-agemix stx-agemix--lg" style={{ marginBottom: 12, display: 'flex' }} aria-hidden>
                {parts.map((b) => (
                    <span
                        key={b.key}
                        className={`seg-${b.key}`}
                        style={{ width: `${Number(b.data?.pct || 0)}%` }}
                        title={`${b.label} ${fullN(b.data?.pct, 1)}%`}
                    />
                ))}
            </span>
            <div className="sov-legend" style={{ marginTop: 0, marginBottom: 10 }} aria-hidden>
                {rows.map((b) => (
                    <span key={b.key} className="sov-legend__item">
                        <span className="sov-legend__dot" style={{ background: b.color }} />
                        {b.label} {b.range}
                    </span>
                ))}
            </div>
        </>
    );
};

export default StockCategory;
