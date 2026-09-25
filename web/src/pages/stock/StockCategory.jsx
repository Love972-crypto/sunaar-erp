/* Stock Category — Anvatrix layer. Same stock category APIs and exports. */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { api } from '../../api/client.js';
import { stockApi } from '../../api/stock.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { Surface, PageHeader, Tools } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows, Stat } from '../../anvatrix/Data.jsx';
import { MISSING, formatMoney } from '../../anvatrix/format.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { prettyDate } from '../../utils/numberFormat.js';
import { readBlobError, saveWorkbook } from '../../utils/workbookDownload.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import BelowProductNormSection from './components/BelowProductNormSection.jsx';
import { healthParts, measurePart } from './stockMoneyModel.js';
import {
    stockToday as todayYMD, stockNumber, stockMoneyTitle as fullRs,
    stockNumberLabel as fullN, stockPercentLabel as formatPct, stockDecimalSum,
    stockSum, stockRatio, stockStateLabel, stockCoverageText,
} from '../../utils/stockReporting.js';

const EXPORT_PATHS = {
    vendors: 'vendors', showrooms: 'showrooms', products: 'products',
    dead: 'dead-stock', karat: 'karats', tags: 'by-category',
};

/* Source exceptions carried by the report coverage, as on the Stock
   Dashboard: unmapped source codes reach admin and inventory only (the
   server never sends the key to other roles); duplicate tags stay inside the
   viewer's roster. */
const tagCount = (value) => {
    if (stockNumber(value) == null) return MISSING.noData;
    return `${fullN(value)} ${Number(value) === 1 ? 'tag' : 'tags'}`;
};
/* Count + unit only when the figure is known — never "No data products". */
const countLabel = (value, unitLabel) => (
    stockNumber(value) == null ? MISSING.noData : `${fullN(value)} ${unitLabel}`
);
const SourceExceptions = ({ coverage, date }) => {
    const unmapped = Array.isArray(coverage?.unmappedSourceCodes) ? coverage.unmappedSourceCodes : [];
    const duplicates = stockNumber(coverage?.sameDayDuplicateTags?.tags);
    if (!unmapped.length && !(duplicates > 0)) return null;
    const parts = [];
    if (unmapped.length) {
        parts.push('Source codes outside the showroom roster: ' + unmapped.map((item) => `${item.code || 'Blank code'} · ${tagCount(item.tags)}`).join('; '));
    }
    if (duplicates > 0) {
        parts.push(`${tagCount(duplicates)} appear under more than one showroom on ${prettyDate(date)}. Pieces moved or sold between same-day fetches may be counted twice.`);
    }
    return <Banner tone="warning" title="Stock source exceptions" body={parts.join(' ')} />;
};

const META = {
    'gold-plain': { label: 'Gold Plain', desc: 'Plain gold ornaments, chains, bangles, kadas and plain rings.' },
    diamond: { label: 'Diamond', desc: 'Diamond-set inventory across your showrooms.' },
    pjws: { label: 'PJWS', desc: 'Precious jewel with stone inventory.' },
    other: { label: 'Other Stock', desc: 'Items not classified under the three primary buckets.' },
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

const visiblePct = formatPct;

const AGE_BUCKETS_UI = [
    { key: 'normal',    label: 'Normal',    loDays: 0,   hiDays: 90,   color: 'var(--success)' },
    { key: 'monitor',   label: 'Monitor',   loDays: 90,  hiDays: 180,  color: 'var(--warning)' },
    { key: 'push',      label: 'Push',      loDays: 180, hiDays: 270,  color: 'var(--accent)' },
    { key: 'clearance', label: 'Clearance', loDays: 270, hiDays: 365,  color: 'var(--danger)' },
    { key: 'dead',      label: 'Dead',      loDays: 365, hiDays: null, color: 'var(--ink-muted)' },
].map((b) => ({
    ...b,
    range: b.hiDays === null ? `${b.loDays}+ d` : `${b.loDays}–${b.hiDays} d`,
}));

const DEAD_BUCKET   = AGE_BUCKETS_UI.find((b) => b.key === 'dead');
const DEAD_LO_DAYS  = DEAD_BUCKET?.loDays ?? 365;

/* ─── Tiny page-local pieces (sov vocabulary) ───────────────────────── */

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
    const meta = META[cat] || { label: cat, desc: '' };
    const allowExport = canExportStock(user);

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

    const known = (value) => stockNumber(value) != null;
    /* SKC-02 (restored 25-Sep-2026): a weight, carat or piece count compacted
       from 1,000 ("12.35K g") or rounded ("2.35 g") keeps the exact source
       digits in its title. */
    const measureText = (value, suffix = '', digits = 0) => {
        const part = measurePart(value, suffix, digits);
        return part.title ? <span title={part.title}>{part.text}</span> : part.text;
    };
    const moneyText = (value) => (known(value) ? formatMoney(value, { compact: true }) : MISSING.noData);
    /* List figures keep the exact source amount (decimal carry included) in
       their title, as the pre-batch-18 value cells did. */
    const moneyCell = (value) => (known(value) ? <span title={fullRs(value)}>{moneyText(value)}</span> : MISSING.noData);
    /** Dead% status beside RecordList meta — token color only for danger/success/warning. */
    const statusMeta = (label, tone) => {
        if (!label) return null;
        const color = tone === 'danger' ? 'var(--danger)'
            : tone === 'success' ? 'var(--success)'
                : tone === 'warning' ? 'var(--warning)'
                    : tone === 'info' ? 'var(--info)'
                        : undefined;
        return <span className="ax-list-meta" style={color ? { color } : undefined}>{label}</span>;
    };
    const withStatus = (base, status) => (
        <>
            {base}
            {status ? <>{base ? ' · ' : ''}{status}</> : null}
        </>
    );
    const deadStatus = (pct) => {
        if (!known(pct)) return statusMeta(MISSING.noData, 'neutral');
        const n = Number(pct);
        return statusMeta(`${fullN(pct, 1)}% dead`, n > 25 ? 'danger' : n > 12 ? 'warning' : 'success');
    };
    /* SKC-01 (restored 25-Sep-2026): each Fresh / Aging / Dead share carries
       the rupees behind it, exact amount in the title; unknown is No data
       (a part with neither share nor rupees reads "Fresh No data"). */
    const healthLine = (row) => {
        const parts = healthParts(row);
        if (!parts) return MISSING.noData;
        return parts.map((part, index) => (
            <span key={part.key} data-health={part.key}>
                {index ? ' · ' : ''}{part.text}
                {part.money ? <> ({part.money.title ? <span title={part.money.title}>{part.money.text}</span> : part.money.text})</> : null}
            </span>
        ));
    };
    const shareText = (row) => (known(row?.pct) ? visiblePct(row.pct) : MISSING.noData);
    const wtLabel = unit === 'ct' ? 'Carat' : 'Weight';
    const vendorRows = (ven?.rows || []).map((row, index) => ({
        ...row,
        rank: ((ven?.page || 1) - 1) * PAGINATION_PAGE_SIZE + index + 1,
    }));

    const fmtPlain = (v, column) => {
        if (v === null || v === undefined || v === '') return MISSING.noData;
        if (/stock[\s_-]*value/i.test(String(column || ''))) return fullRs(v);
        if (typeof v === 'number') return v.toLocaleString('en-IN', { maximumFractionDigits: 2 });
        if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) return prettyDate(v.slice(0, 10));
        return String(v);
    };

    const ageItems = (insights?.age ? [
        ...ageRows.map((row) => ({ ...row, ...row.data })),
        {
            key: 'total',
            label: 'Total',
            isTotal: true,
            ...ageTotal,
            pct: stockRatio(ageTotal.weight, insights.totals?.weight),
        },
    ] : []).map((row) => ({
        id: row.key,
        title: row.label,
        meta: row.range || (row.isTotal ? 'All buckets' : ''),
        figure: moneyCell(row.value),
        facts: [
            { k: 'Pieces', v: measureText(row.pieces) },
            { k: wtLabel, v: measureText(row.weight, unit, 2) },
            { k: 'Stock value', v: moneyCell(row.value) },
            { k: `${wtLabel} share`, v: known(row.pct) ? visiblePct(row.pct) : MISSING.noData },
        ],
    }));

    const karatItems = karatRows.map((row) => ({
        id: String(row.karat ?? 'none'),
        title: String(row.karat ?? MISSING.noData),
        meta: deadStatus(row.deadPct),
        figure: moneyCell(row.value),
        facts: [
            { k: 'Pieces', v: measureText(row.pieces) },
            { k: wtLabel, v: measureText(row.weight, unit, 2) },
            { k: 'Showroom age', v: measureText(row.avgAge, 'd') },
            { k: 'HO age', v: measureText(row.avgAgeHo, 'd') },
            { k: `${wtLabel} share`, v: shareText(row) },
            { k: 'Dead value', v: moneyCell(row.deadValue) },
        ],
    }));

    const productItems = (sz?.rows || []).map((row) => ({
        id: String(row.product),
        title: row.product || MISSING.noData,
        meta: deadStatus(row.deadPct),
        figure: moneyCell(row.value),
        facts: [
            { k: 'Pieces', v: measureText(row.pieces) },
            { k: wtLabel, v: measureText(row.weight, unit, 2) },
            { k: `${wtLabel} share`, v: shareText(row) },
            /* Each age under its own label, whatever the sort (SKC-03). */
            { k: 'Showroom age', v: measureText(row.avgAge, 'd') },
            { k: 'HO age', v: measureText(row.avgAgeHo, 'd') },
            { k: 'Dead value', v: moneyCell(row.deadValue) },
            { k: 'Health', v: healthLine(row) },
        ],
    }));

    const vendorItems = vendorRows.map((row) => ({
        id: String(row.name),
        title: row.name || MISSING.noData,
        meta: withStatus(`#${row.rank}`, deadStatus(row.deadPct)),
        figure: moneyCell(row.value),
        facts: [
            { k: 'Pieces', v: measureText(row.pieces) },
            { k: wtLabel, v: measureText(row.weight, unit, 2) },
            { k: `${wtLabel} share`, v: shareText(row) },
            { k: 'Showroom age', v: measureText(row.avgAge, 'd') },
            { k: 'HO age', v: measureText(row.avgAgeHo, 'd') },
            { k: 'Dead value', v: moneyCell(row.deadValue) },
        ],
    }));

    const showroomItems = (sh?.rows || []).map((row) => ({
        id: String(row.branchId),
        title: row.name || row.code || MISSING.noData,
        meta: withStatus(`${row.code || ''} · ${stockStateLabel(row.state)}`, deadStatus(row.deadPct)),
        figure: moneyCell(row.value),
        facts: [
            { k: 'Pieces', v: measureText(row.pieces) },
            { k: wtLabel, v: measureText(row.weight, unit, 2) },
            { k: `${wtLabel} share`, v: shareText(row) },
            { k: 'Showroom age', v: measureText(row.avgAge, 'd') },
            { k: 'HO age', v: measureText(row.avgAgeHo, 'd') },
            { k: 'Dead value', v: moneyCell(row.deadValue) },
            { k: 'Health', v: healthLine(row) },
            { k: 'Coverage', v: stockStateLabel(row.state) },
        ],
    }));

    const deadItems = (dead?.rows || []).map((row) => ({
        id: `${date}-${row.branch}-${row.tagId}`,
        title: String(row.tagId || MISSING.noData),
        meta: row.branch || MISSING.noData,
        figure: moneyCell(row.value),
        facts: [
            { k: 'Vendor', v: row.vendor || MISSING.noData },
            { k: 'Product', v: row.product || MISSING.noData },
            { k: 'Manufacturing type', v: row.mfgType || MISSING.noData },
            { k: wtLabel, v: measureText(row.weight, unit, 2) },
            { k: 'Showroom age', v: measureText(row.ageDays, 'd') },
            { k: 'HO age', v: measureText(row.ageHoDays, 'd') },
        ],
    }));

    const tagItems = tagRows.map((row) => ({
        id: JSON.stringify([row.snapshot_date || date, row._branch_id ?? row._branch_code ?? row._branch_code_now, row._tag_id]),
        title: String(row._tag_id || MISSING.noData),
        meta: row._branch_code || row._branch_code_now || MISSING.noData,
        facts: tagColumns.slice(0, 8).map((column) => ({
            k: column,
            v: fmtPlain(row[column], column),
        })),
    }));

    const sectionFilters = ({
        query, setQuery, sort, setSort, options, kind, onReload, loading, exportKind, defaultSort,
    }) => (
        <Tools
            ariaLabel={`${kind} filters`}
            search={query}
            searchLabel={`Search ${kind}`}
            searchPlaceholder={`Search ${kind}…`}
            onSearch={setQuery}
            filters={setSort ? [{
                type: 'select',
                key: 'sort',
                label: 'Sort',
                value: sort,
                options,
                onChange: setSort,
            }] : []}
            actions={(
                <>
                    <Button label={loading ? 'Refreshing…' : 'Reload'} variant="ghost" disabled={loading} onClick={onReload} />
                    {allowExport ? (
                        <Button
                            label={busyExport === exportKind ? 'Exporting…' : 'Export'}
                            variant="secondary"
                            disabled={Boolean(busyExport)}
                            onClick={() => exportSection(exportKind)}
                        />
                    ) : null}
                    {(query || (setSort && sort !== defaultSort)) ? (
                        <Button
                            label="Reset"
                            variant="ghost"
                            onClick={() => { setQuery(''); if (setSort) setSort(defaultSort); }}
                        />
                    ) : null}
                </>
            )}
        />
    );

    const AxSection = ({ id, title, sub, children, actions }) => (
        <section className="ax-section" id={id}>
            <div className="ax-pagehead" style={{ marginBottom: 'var(--space-2)' }}>
                <div>
                    <h2 className="ax-section-title">{title}</h2>
                    {sub ? <p className="ax-section-sub">{sub}</p> : null}
                </div>
                {actions ? <div className="ax-pagehead-actions">{actions}</div> : null}
            </div>
            {children}
        </section>
    );

    const hasInsights = Boolean(insights);
    const busyAny = busyIns || busyKarat || busySz || busyVen || busySh || busyDead || busyTbl;

    return (
        <Surface className="stock-category-page">
            <PageHeader
                title={`${meta.label} stock`}
                subtitle={meta.desc || 'Category inventory posture'}
                primary={(
                    <Button
                        label={busyAny ? 'Refreshing…' : 'Refresh'}
                        variant="secondary"
                        disabled={busyAny}
                        onClick={refreshAll}
                    />
                )}
            />

            <Tools
                ariaLabel="Stock snapshot date"
                filters={[
                    {
                        type: 'date',
                        key: 'date',
                        label: 'Snapshot date',
                        value: date,
                        onChange: (value) => { if (value) setDate(value); },
                    },
                ]}
            />
            <p className="ax-muted">{meta.label} snapshot · {prettyDate(date)}</p>

            {(refreshError || mixedVersions) ? (
                <Banner
                    tone="warning"
                    title="Refresh notice"
                    body={refreshError
                        ? `Refresh failed. Showing the last loaded stock. ${refreshError}`
                        : 'Stock changed between sections. Refresh all sections to compare the same source.'}
                />
            ) : null}
            {insightError ? (
                <Banner
                    tone="danger"
                    title="Could not load insights"
                    body={String(insightError)}
                    action={<Button label="Retry" variant="ghost" onClick={loadInsights} />}
                />
            ) : null}
            <Banner
                tone={insights?.coverage?.complete ? 'info' : 'warning'}
                title="Stock coverage"
                body={[
                    insights ? stockCoverageText(insights.coverage) : (insightError ? 'Stock coverage could not be loaded.' : 'Loading stock coverage…'),
                    Number(insights?.totals?.unknownAgePieces) > 0
                        ? ` ${fullN(insights.totals.unknownAgePieces)}${Number(insights.totals.unknownAgePieces) === 1 ? ' piece has' : ' pieces have'} no valid age.`
                        : '',
                ].join('')}
            />
            <SourceExceptions coverage={insights?.coverage} date={date} />
            {(insights?.alerts || []).map((alert, index) => (
                <Banner
                    key={`${alert.level}-${index}`}
                    tone={alert.level === 'bad' || alert.level === 'danger' ? 'danger' : 'warning'}
                    title="Stock alert"
                    body={alert.message}
                />
            ))}

            {!hasInsights && !insightError ? <SkeletonRows count={4} /> : (
                <div className="ax-field-grid">
                    <Stat
                        label="Stock value"
                        value={hasInsights && known(insights?.totals?.value) ? moneyCell(insights?.totals?.value) : undefined}
                        missing={!hasInsights || !known(insights?.totals?.value) ? MISSING.noData : undefined}
                        caption={(() => {
                            const branches = known(insights?.totals?.branches) ? `${fullN(insights.totals.branches)} showrooms` : null;
                            const vendors = known(insights?.totals?.vendors) ? `${fullN(insights.totals.vendors)} vendors` : null;
                            const parts = [branches, vendors].filter(Boolean);
                            return parts.length ? parts.join(' · ') : MISSING.noData;
                        })()}
                    />
                    <Stat
                        label={`Total ${wtLabel}`}
                        value={hasInsights && known(insights?.totals?.weight) ? measureText(insights?.totals?.weight, unit, 2) : undefined}
                        missing={!hasInsights || !known(insights?.totals?.weight) ? MISSING.noData : undefined}
                        caption="Across your showrooms"
                    />
                    <Stat
                        label="Total pieces"
                        value={hasInsights && known(insights?.totals?.pieces) ? measureText(insights?.totals?.pieces) : undefined}
                        missing={!hasInsights || !known(insights?.totals?.pieces) ? MISSING.noData : undefined}
                        caption={`Tags counted on ${prettyDate(date)}`}
                    />
                    <Stat
                        label="Dead stock"
                        value={hasInsights && known(insights?.age?.dead?.pct) ? visiblePct(insights.age.dead.pct) : undefined}
                        missing={!hasInsights || !known(insights?.age?.dead?.pct) ? MISSING.noData : undefined}
                        caption={(() => {
                            /* SKC-02: the dead rupees keep their exact amount in a title. */
                            const value = known(insights?.age?.dead?.value) ? moneyCell(insights.age.dead.value) : null;
                            const weight = known(insights?.age?.dead?.weight)
                                ? `${fullN(insights.age.dead.weight, 1)} ${unit}`
                                : null;
                            if (!value && !weight) return MISSING.noData;
                            return <>{value}{value && weight ? ' · ' : ''}{weight}{` over ${DEAD_LO_DAYS} d`}</>;
                        })()}
                    />
                    <Stat
                        label="Avg age"
                        value={hasInsights && known(insights?.totals?.avgAge) ? measureText(insights?.totals?.avgAge, 'd') : undefined}
                        missing={!hasInsights || !known(insights?.totals?.avgAge) ? MISSING.noData : undefined}
                        caption={known(insights?.totals?.avgTransit)
                            ? `HO → showroom transit avg ${fullN(insights.totals.avgTransit)} d`
                            : MISSING.noData}
                    />
                </div>
            )}

            <AxSection id="stx-age" title="Inventory age profile" sub={`Normal under 90 d · dead beyond ${DEAD_LO_DAYS} d`}>
                {!insights && !insightError ? <SkeletonRows count={5} /> : null}
                {insightError ? null : <RecordList items={ageItems} empty="No age observations" />}
            </AxSection>

            <AxSection
                id="stx-karat"
                title="Karat / purity profile"
                sub={countLabel(karatRows.length, "purity grades")}
                actions={(
                    <>
                        <Button label={busyKarat ? 'Refreshing…' : 'Reload'} variant="ghost" disabled={busyKarat} onClick={loadKarat} />
                        {allowExport ? (
                            <Button
                                label={busyExport === 'karat' ? 'Exporting…' : 'Export'}
                                variant="secondary"
                                disabled={Boolean(busyExport)}
                                onClick={() => exportSection('karat')}
                            />
                        ) : null}
                    </>
                )}
            >
                {!karat && !karatError ? <SkeletonRows count={4} /> : null}
                {karatError ? (
                    <Banner tone="danger" title="Could not load purity" body={String(karatError)} action={<Button label="Retry" variant="ghost" onClick={loadKarat} />} />
                ) : null}
                {!karatError ? <RecordList items={karatItems} empty="No purity observations" /> : null}
            </AxSection>

            <AxSection id="stx-products" title="Product analysis" sub={stockNumber(sz?.total) == null ? MISSING.noData : `${fullN(sz.total)} products · ${unit}-based`}>
                {sectionFilters({
                    query: szQ, setQuery: setSzQ, sort: szSortBy, setSort: setSzSortBy,
                    options: SORT_COMMON, kind: 'products', onReload: loadSz, loading: busySz,
                    exportKind: 'products', defaultSort: 'weight',
                })}
                {!sz && !szError ? <SkeletonRows count={5} /> : null}
                {szError ? (
                    <Banner tone="danger" title="Could not load products" body={String(szError)} action={<Button label="Retry" variant="ghost" onClick={loadSz} />} />
                ) : null}
                {!szError ? (
                    <>
                        <RecordList items={productItems} empty="No product observations" />
                        <Pager page={szPage} pages={szPages} records={szTotal} recordLabel="Products" onGo={handleSizePage} />
                    </>
                ) : null}
                <p className="ax-muted">Fresh &lt;90 d · Aging 90–365 d · Dead {DEAD_LO_DAYS}+ d</p>
            </AxSection>

            <AxSection id="stx-vendors" title="Vendor performance" sub={stockNumber(ven?.total) == null ? MISSING.noData : `${fullN(ven.total)} vendors · weight share + dead stock`}>
                {sectionFilters({
                    query: venQ, setQuery: setVenQ, sort: venSortBy, setSort: setVenSortBy,
                    options: SORT_COMMON.filter((item) => item.value !== 'dead'), kind: 'vendors',
                    onReload: loadVen, loading: busyVen, exportKind: 'vendors', defaultSort: 'weight',
                })}
                {!ven && !venError ? <SkeletonRows count={5} /> : null}
                {venError ? (
                    <Banner tone="danger" title="Could not load vendors" body={String(venError)} action={<Button label="Retry" variant="ghost" onClick={loadVen} />} />
                ) : null}
                {!venError ? (
                    <>
                        <RecordList items={vendorItems} empty="No vendor observations" />
                        <Pager page={venPage} pages={venPages} records={venTotal} recordLabel="Vendors" onGo={handleVendorPage} />
                    </>
                ) : null}
            </AxSection>

            <AxSection id="stx-showrooms" title="Showroom scorecard" sub={stockNumber(sh?.total) == null ? MISSING.noData : `${fullN(sh.total)} showrooms · weight share + age mix`}>
                {sectionFilters({
                    query: shQ, setQuery: setShQ, sort: shSortBy, setSort: setShSortBy,
                    options: SORT_COMMON.filter((item) => item.value !== 'dead'), kind: 'showrooms',
                    onReload: loadSh, loading: busySh, exportKind: 'showrooms', defaultSort: 'weight',
                })}
                {!sh && !shError ? <SkeletonRows count={5} /> : null}
                {shError ? (
                    <Banner tone="danger" title="Could not load showrooms" body={String(shError)} action={<Button label="Retry" variant="ghost" onClick={loadSh} />} />
                ) : null}
                {!shError ? (
                    <>
                        <RecordList items={showroomItems} empty="No showrooms match" />
                        <Pager page={shPage} pages={shPages} records={shTotal} recordLabel="Showrooms" onGo={handleShowroomPage} />
                    </>
                ) : null}
            </AxSection>

            {['gold-plain', 'diamond', 'pjws'].includes(cat) ? (
                <>
                    <BelowProductNormSection mode="below" cat={cat} date={date} allowExport={allowExport} />
                    <BelowProductNormSection mode="above" cat={cat} date={date} allowExport={allowExport} />
                </>
            ) : null}

            <AxSection id="stx-dead" title="Dead stock action list" sub={stockNumber(dead?.total) == null ? MISSING.noData : `${fullN(dead.total)} observed tags over ${DEAD_LO_DAYS} d`}>
                {sectionFilters({
                    query: deadQ, setQuery: setDeadQ, sort: deadSortBy, setSort: setDeadSortBy,
                    options: SORT_AGE, kind: 'dead', onReload: loadDead, loading: busyDead,
                    exportKind: 'dead', defaultSort: 'age',
                })}
                {!dead && !deadError ? <SkeletonRows count={5} /> : null}
                {deadError ? (
                    <Banner tone="danger" title="Could not load dead stock" body={String(deadError)} action={<Button label="Retry" variant="ghost" onClick={loadDead} />} />
                ) : null}
                {!deadError ? (
                    <>
                        <RecordList items={deadItems} empty="No matching dead-stock observations" />
                        <Pager page={deadPage} pages={deadPages} records={deadTotal} recordLabel="Tags" onGo={handleDeadPage} />
                    </>
                ) : null}
            </AxSection>

            <AxSection
                id="stx-tags"
                title="Tag-level drill-down"
                sub={showTags && data ? (() => {
                    const tags = stockNumber(tagTotal) == null ? null : `${fullN(tagTotal)} tags`;
                    const branches = stockNumber(data.branches) == null ? null : `${fullN(data.branches)} showrooms`;
                    const parts = [tags, branches].filter(Boolean);
                    return parts.length ? parts.join(' · ') : MISSING.noData;
                })() : 'Individual source fields'}
                actions={<Button label={showTags ? 'Hide tags' : 'Show tags'} variant="secondary" onClick={() => setShowTags((v) => !v)} />}
            >
                {!showTags ? (
                    <p className="ax-muted">Choose Show tags to load individual tag records.</p>
                ) : (
                    <>
                        {sectionFilters({
                            query: q, setQuery: setQ, kind: 'tags', onReload: loadTable,
                            loading: busyTbl, exportKind: 'tags', defaultSort: 'weight',
                        })}
                        {!data && !tagError ? <SkeletonRows count={5} /> : null}
                        {tagError ? (
                            <Banner tone="danger" title="Could not load tags" body={String(tagError)} action={<Button label="Retry" variant="ghost" onClick={loadTable} />} />
                        ) : null}
                        {!tagError ? (
                            <>
                                <RecordList items={tagItems} empty="No matching tags" />
                                <Pager page={page} pages={tagPages} records={tagTotal} recordLabel="Tags" onGo={handleTagPage} />
                            </>
                        ) : null}
                    </>
                )}
            </AxSection>
        </Surface>
    );
};

export default StockCategory;
