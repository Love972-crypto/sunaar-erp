/* Category dashboards — /sales/gold-plain | diamond | pjws | other.
 *
 * Anvatrix language (.sdx): compact sov-toolbar (presets · dates ·
 * refresh), shared KpiCard pulse row (range vs LM vs LY + fair
 * like-for-like growth), every section in the shared SectionCard.
 * All loaders, URL-param handling (?from&to), pagination, sorting,
 * search, CSV exports and drill links (showroom / RSO) unchanged.
 * Styles: styles/sales-drill.css.
 */
import { useEffect, useMemo, useState } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { AnimatePresence, motion } from 'framer-motion';

import { salesApi } from '../../api/sales.js';
import {
    IconRing, IconGem, IconCircle, IconBox, IconLayers,
    IconRefresh, IconDownload, IconCalendar, IconClock, IconReports,
    IconX, IconChevD, IconChevR,
} from '../../components/ui/Icons.jsx';
import {
    AnimatedRupee, AppButton, BrandLoader, KpiCard, Pager, SectionCard as Section,
    AppSearchBar,
} from '../../components/shared/index.js';
import { AsyncContentRegion, CardGridSkeleton } from '../../components/ui/AsyncContentRegion.jsx';
import {
    SalesEntityRow,
    SalesPeriodRow,
    SalesTrendLineChart,
    SalesCadenceToggle,
    SalesSummaryCard,
    DAILY_LIST_VARIANTS,
    STAGGER_EASE,
} from '../../components/sales/SalesCadenceParts.jsx';
import { SalesSortControl } from '../../components/sales/SalesSortControl.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { toCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import { compactRs, fullRs, prettyMonth, prettyDate } from '../../utils/numberFormat.js';
import { rsoDisplay, withoutAdminRso } from '../../utils/rso.js';
import '../../styles/sales-drill.css';

/* ─── Date helpers (IST) ──────────────────────────────────────────────── */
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
const prevDateYMD = (yyyyMMdd) => {
    const [y, m, d] = String(yyyyMMdd).split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d) - 24 * 60 * 60 * 1000);
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
};

const PRESETS = [
    { key: 'today', label: 'Today',      range: () => ({ from: todayYMD(), to: todayYMD() }) },
    { key: 'mtd',   label: 'This Month', range: () => ({ from: firstOfMonth(), to: todayYMD() }) },
    { key: 'lm',    label: 'Last Month', range: lastMonthRange },
    { key: 'fy',    label: 'This FY',    range: () => ({ from: fyStart(), to: todayYMD() }) },
];
const presetFor = (from, to) =>
    PRESETS.find((p) => { const r = p.range(); return r.from === from && r.to === to; })?.key || 'custom';

const PAGE_SIZE = 20;
const fmtN  = (n, digits = 0) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: digits });
const fmtRs = (n) => compactRs(n);
const fmtRsFull = (n) => fullRs(n);

/* Per-category meta — KpiCard accent slots into the shared palette
 * (amber = gold, cyan = diamond, rose = pjws, violet = others). */
const META = {
    'gold-plain': { label: 'Gold Plain Sales', icon: IconRing,   accent: 'amber',
                    desc: 'Plain gold ornament sales — chains, bangles, kadas, plain rings.' },
    'diamond':    { label: 'Diamond Sales',    icon: IconGem,    accent: 'cyan',
                    desc: 'Diamond-set jewellery sales across all branches.' },
    'pjws':       { label: 'PJWS Sales',       icon: IconCircle, accent: 'rose',
                    desc: 'Precious Jewel With Stone — coloured-stone fine jewellery sales.' },
    'other':      { label: 'Other Sales',      icon: IconBox,    accent: 'violet',
                    desc: 'Sales of items not classified under the three main buckets.' },
};

/* Growth pill — same arrow vocabulary as KpiCard deltas. Renders
 * nothing when there is no comparison base. */
const GrowthPill = ({ pct }) => {
    if (pct === null || pct === undefined) return null;
    const n = Number(pct);
    if (!Number.isFinite(n)) return null;
    const dir = n > 0.05 ? 'up' : n < -0.05 ? 'down' : 'flat';
    const arrow = dir === 'up' ? '▲' : dir === 'down' ? '▼' : '■';
    return (
        <span className={`sdx-pill sdx-pill--${dir}`}>
            {arrow} {Math.abs(n).toFixed(1)}%
        </span>
    );
};

const pctDelta = (now, base) => {
    const n = Number(now) || 0;
    const b = Number(base) || 0;
    if (!b) return n > 0 ? null : 0;
    return Number((((n - b) / b) * 100).toFixed(1));
};
const branchCode = (row) => {
    const key = String(row?.key || '').trim();
    if (key && key !== '—') return key;
    return String(row?.name || '').split('—')[0].trim();
};

/* ═══════════════════════════════════════════════════════════════════════ */

export const SalesCategory = () => {
    const { cat }     = useParams();
    const meta        = META[cat] || { label: cat, icon: IconLayers, desc: '', accent: 'indigo' };
    const Icon        = meta.icon;
    const { user }    = useAuth();
    const allowExport = canExportStock(user);
    const navigate    = useNavigate();

    usePageHeaderSet({
        label: 'Sales',
        title: meta.label,
        tag: `${meta.desc} Range pulse, trends, showroom, RSO, vendor and product breakdown.`,
    });

    /* Date state in URL (so Back from RSO/Branch detail returns same view). */
    const [searchParams, setSearchParams] = useSearchParams();
    const [from, setFrom] = useState(searchParams.get('from') || firstOfMonth());
    const [to, setTo]     = useState(searchParams.get('to')   || todayYMD());
    const preset = presetFor(from, to);
    useEffect(() => {
        const sp = new URLSearchParams(searchParams);
        sp.set('from', from); sp.set('to', to);
        setSearchParams(sp, { replace: true });
        // eslint-disable-next-line
    }, [from, to]);

    /* Top-level data, all cat-scoped */
    const [pulse, setPulse]   = useState(null);
    const [range, setRange]   = useState(null);
    const [grid, setGrid]     = useState(null);
    const [busy, setBusy]     = useState(false);
    const [dailyDate, setDailyDate] = useState(todayYMD());
    const [daily, setDaily]         = useState(null);
    const [busyDaily, setBusyDaily] = useState(false);

    /* Vendor + Product lists (RSO list removed — lives on Sales Overview) */
    const [vn, setVn]                   = useState(null);
    const [vnPage, setVnPage]           = useState(1);
    const [vnPerPage, setVnPerPage]     = useState(PAGE_SIZE);
    const [vnQ, setVnQ]                 = useState('');
    const [vnDQ, setVnDQ]               = useState('');
    const [vnSortBy, setVnSortBy]       = useState('value');
    const [busyVn, setBusyVn]           = useState(false);

    const [pr, setPr]                   = useState(null);
    const [prPage, setPrPage]           = useState(1);
    const [prPerPage, setPrPerPage]     = useState(PAGE_SIZE);
    const [prQ, setPrQ]                 = useState('');
    const [prDQ, setPrDQ]               = useState('');
    const [prSortBy, setPrSortBy]       = useState('value');
    const [busyPr, setBusyPr]           = useState(false);

    /* Tag-level drill */
    const [tx, setTx]                   = useState(null);
    const [txPage, setTxPage]           = useState(1);
    const [txPerPage, setTxPerPage]     = useState(PAGE_SIZE);
    const [txQ, setTxQ]                 = useState('');
    const [txDQ, setTxDQ]               = useState('');
    const [busyTx, setBusyTx]           = useState(false);
    const [showTx, setShowTx]           = useState(false);

    const [openBranches, setOpenBranches] = useState({});
    const [openMonths, setOpenMonths]     = useState({});
    /* Monthly Cadence + Showroom Cadence list visibility toggles —
     * default closed so the chart + summary read first. */
    const [showMonthBreakdown, setShowMonthBreakdown] = useState(false);
    const [showShowroomBreakdown, setShowShowroomBreakdown] = useState(false);
    const [busyExport, setBusyExport]   = useState(null);

    /* ─── Navigation helpers (preserve dates) ──────────────────────────── */
    const openBranchDetail = (code) => {
        if (!code || code === '—') return;
        navigate(`/sales/branch/${encodeURIComponent(code)}?from=${from}&to=${to}`);
    };

    const applyPreset = (p) => { const r = p.range(); setFrom(r.from); setTo(r.to); };

    /* ─── Loaders ──────────────────────────────────────────────────────── */
    const loadCore = async () => {
        setBusy(true);
        try {
            const [p, r, g] = await Promise.all([
                /* Pulse follows the from/to picker — default range matches
                 * MTD; custom range gives like-for-like custom-window
                 * comparison vs same window last month / last year. */
                salesApi.pulse({ from, to, cat }),
                salesApi.category(cat, { from, to }),
                salesApi.branchesTrend({ from, to, cat }),
            ]);
            setPulse(p); setRange(r); setGrid(g);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load category dashboard.'));
        } finally { setBusy(false); }
    };

    const loadDaily = async (date = dailyDate) => {
        const compareDate = prevDateYMD(date);
        setBusyDaily(true);
        try {
            const [selectedDay, previousDay, selectedBranches, previousBranches] = await Promise.all([
                salesApi.day({ date, cat }),
                salesApi.day({ date: compareDate, cat }),
                salesApi.branches({ from: date, to: date, cat, page: 1, perPage: 100000, sortBy: 'value' }),
                salesApi.branches({ from: compareDate, to: compareDate, cat, page: 1, perPage: 100000, sortBy: 'value' }),
            ]);
            const previousMap = new Map((previousBranches.rows || []).map((r) => [String(r.key || r.name), r]));
            const rows = (selectedBranches.rows || []).map((r) => {
                const prev = previousMap.get(String(r.key || r.name)) || null;
                return {
                    ...r,
                    code: branchCode(r),
                    previous: prev,
                    growth: pctDelta(r.value, prev?.value),
                };
            });
            setDaily({ date, compareDate, selectedDay, previousDay, rows });
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load showroom category ratio.'));
        } finally { setBusyDaily(false); }
    };

    const loadList = async (kind, nextPage) => {
        const cfgMap = {
            vendors:  { api: salesApi.vendors,  set: setVn, setBusy: setBusyVn, q: vnDQ, sortBy: vnSortBy, perPage: vnPerPage },
            products: { api: salesApi.products, set: setPr, setBusy: setBusyPr, q: prDQ, sortBy: prSortBy, perPage: prPerPage },
        };
        const cfg = cfgMap[kind];
        cfg.setBusy(true);
        try {
            const r = await cfg.api({
                from, to, cat, page: nextPage, perPage: cfg.perPage,
                q: cfg.q, sortBy: cfg.sortBy,
                ...(cfg.withBranch ? { withBranch: 1 } : {}),
            });
            cfg.set(r);
        } catch (err) {
            toast.error(getApiErrorMessage(err, `Could not load ${kind}.`));
        } finally { cfg.setBusy(false); }
    };

    const loadTx = async (nextPage = txPage) => {
        setBusyTx(true);
        try {
            const r = await salesApi.transactions({
                from, to, cat, page: nextPage, perPage: txPerPage, q: txDQ,
            });
            setTx(r);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load transactions.'));
        } finally { setBusyTx(false); }
    };

    const handleListPage = (kind, setPage) => (nextPage) => {
        setPage(nextPage);
        loadList(kind, nextPage);
    };

    const handleTxPage = (nextPage) => {
        setTxPage(nextPage);
        loadTx(nextPage);
    };

    /* Debounce */
    useEffect(() => { const t = setTimeout(() => setVnDQ(vnQ.trim()), 250); return () => clearTimeout(t); }, [vnQ]);
    useEffect(() => { const t = setTimeout(() => setPrDQ(prQ.trim()), 250); return () => clearTimeout(t); }, [prQ]);
    useEffect(() => { const t = setTimeout(() => setTxDQ(txQ.trim()), 250); return () => clearTimeout(t); }, [txQ]);

    /* Re-fetch */
    /* Category switch (Gold Plain → Diamond …) keeps this SAME component
       mounted — without a reset the old category's data stays on screen and
       no Brand loader ever shows. Null everything so every gate fires. */
    useEffect(() => {
        setPulse(null); setRange(null); setGrid(null); setDaily(null);
        setVn(null); setPr(null); setTx(null);
    }, [cat]);

    useEffect(() => { loadCore(); /* eslint-disable-line */ }, [cat, from, to]);
    useEffect(() => { loadDaily(dailyDate); /* eslint-disable-line */ }, [cat, dailyDate]);
    useEffect(() => { setVnPage(1); loadList('vendors', 1); /* eslint-disable-line */ }, [cat, from, to, vnDQ, vnSortBy, vnPerPage]);
    useEffect(() => { if (vnPage > 1) loadList('vendors', vnPage); /* eslint-disable-line */ }, [vnPage]);
    useEffect(() => { setPrPage(1); loadList('products', 1); /* eslint-disable-line */ }, [cat, from, to, prDQ, prSortBy, prPerPage]);
    useEffect(() => { if (prPage > 1) loadList('products', prPage); /* eslint-disable-line */ }, [prPage]);
    useEffect(() => {
        if (!showTx) return;
        setTxPage(1); loadTx(1);
        // eslint-disable-next-line
    }, [showTx, cat, from, to, txDQ, txPerPage]);
    useEffect(() => { if (showTx && txPage > 1) loadTx(txPage); /* eslint-disable-line */ }, [txPage]);

    /* Toggles */
    const toggleBranch = (key) => setOpenBranches((s) => ({ ...s, [key]: !s[key] }));
    const toggleMonth  = (m)   => setOpenMonths((s) => ({ ...s, [m]: !s[m] }));

    /* Trend totals (range.trend is newest-first via backend reverse). */
    const trendWithTotal = useMemo(() => {
        const list = range?.trend || [];
        const tot  = list.reduce(
            (acc, r) => ({
                pieces:    acc.pieces    + (r.pieces    || 0),
                bills:     acc.bills     + (r.bills     || 0),
                value:     acc.value     + (r.value     || 0),
                netWeight: acc.netWeight + (r.netWeight || 0),
                dmdCarat:  acc.dmdCarat  + (r.dmdCarat  || 0),
            }),
            { pieces: 0, bills: 0, value: 0, netWeight: 0, dmdCarat: 0 },
        );
        tot.avgTicket = tot.bills > 0 ? tot.value / tot.bills : 0;
        return { list, total: tot };
    }, [range?.trend]);

    /* 13-month line chart for Showroom Cadence section — sums across
     * all showrooms per month. Backend already cat-scopes the grid
     * when `cat` is passed, so this is the cat-specific network trend. */
    const showroomCadenceChart = useMemo(
        () => (grid?.monthlyTotals || []).map((m) => ({
            month:     m.month,
            value:     Number(m.value)  || 0,
            bills:     Number(m.bills)  || 0,
            pieces:    Number(m.pieces) || 0,
            avgTicket: 0,
            byCategory: [],
        })),
        [grid?.monthlyTotals],
    );

    /* Grand total avg ticket for the Showroom Cadence summary card. */
    const gridAvgTicket = useMemo(() => {
        const v = Number(grid?.grandTotal?.value) || 0;
        const b = Number(grid?.grandTotal?.bills) || 0;
        return b > 0 ? v / b : 0;
    }, [grid?.grandTotal]);
    /* Diamond uses Carat, everyone else NW (g) — matches Stock module convention. */
    const isDiamond     = cat === 'diamond';
    const weightLabel   = isDiamond ? 'Carat'    : 'Net wt (g)';
    const weightOf      = (r) => isDiamond ? (r.dmdCarat || 0) : (r.netWeight || 0);
    const fmtWeight     = (v) => fmtN(v, 2);

    /* CSV exports */
    const exportSection = async (kind) => {
        if (!allowExport) return;
        setBusyExport(kind);
        try {
            const fmt0 = (n) => String(Math.round(Number(n) || 0));
            const fmt1 = (n) => Number(n || 0).toFixed(1);
            const baseCols = (label) => [
                { key: 'name',      label },
                { key: 'pieces',    label: 'Pieces',         format: fmt0 },
                { key: 'bills',     label: 'Bills',          format: fmt0 },
                { key: 'value',     label: 'Sale value (₹)', format: fmt0 },
                { key: 'pct',       label: 'Share %',        format: fmt1 },
                { key: 'avgTicket', label: 'Avg ticket (₹)', format: fmt0 },
            ];
            let rows = [], cols = [], fname = '';
            if (kind === 'vendors') {
                const all = await fetchAllPages((args) => salesApi.vendors(args),
                    { from, to, cat, q: vnDQ, sortBy: vnSortBy });
                rows = all.rows; cols = baseCols('Vendor');
                fname = `sales-vendors-${cat}-${from}-to-${to}.csv`;
            } else if (kind === 'products') {
                const all = await fetchAllPages((args) => salesApi.products(args),
                    { from, to, cat, q: prDQ, sortBy: prSortBy });
                rows = all.rows; cols = baseCols('Product');
                fname = `sales-products-${cat}-${from}-to-${to}.csv`;
            } else if (kind === 'transactions') {
                const all = await fetchAllPages((args) => salesApi.transactions(args),
                    { from, to, cat, q: txDQ }, { perPage: 5000 });
                rows = all.rows;
                cols = Object.keys(rows[0] || {}).map((k) => ({ key: k, label: k }));
                fname = `sales-transactions-${cat}-${from}-to-${to}.csv`;
            } else if (kind === 'branchesGrid') {
                rows = grid.rows.map((r) => {
                    const out = { code: r.code, name: r.name, total: r.total.value,
                                  pieces: r.total.pieces, bills: r.total.bills };
                    for (const m of r.monthly) out[`m_${m.month}`] = m.value;
                    return out;
                });
                cols = [
                    { key: 'code',   label: 'Code' },
                    { key: 'name',   label: 'Showroom' },
                    ...grid.months.map((m) => ({ key: `m_${m}`, label: prettyMonth(m), format: fmt0 })),
                    { key: 'total',  label: '13-mo total', format: fmt0 },
                    { key: 'pieces', label: 'Pieces' },
                    { key: 'bills',  label: 'Bills' },
                ];
                fname = `sales-${cat}-showrooms-13m.csv`;
            }
            if (!rows.length) { toast.error('Nothing to export.'); return; }
            downloadCsv(fname, toCsv(rows, cols));
            toast.success(`${rows.length} rows downloaded.`);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Export failed.'));
        } finally { setBusyExport(null); }
    };

    /* Pulse window labels */
    const isRange   = !!pulse?.rangeMode;
    const thisLabel = isRange ? 'This Range' : 'This MTD';
    const lmLabel   = isRange ? 'Last Month · same dates' : 'Last Month MTD';
    const lyLabel   = isRange ? 'Last Year · same dates'  : 'Last Year MTD';
    const dayIsToday = (daily?.date || dailyDate) === todayYMD();

    /* ═══════════════════════════════════════════════════════════════════ */
    return (
        <div className="page sales-page sales-category-page sdx">

            {/* ── Toolbar: presets · dates · refresh ── */}
            <div className="sov-toolbar" role="group" aria-label="Date range">
                <div className="sov-toolbar__presets">
                    {PRESETS.map((p) => (
                        <button
                            key={p.key}
                            type="button"
                            className={`sov-chip ${preset === p.key ? 'is-on' : ''}`}
                            onClick={() => applyPreset(p)}
                        >
                            {p.label}
                        </button>
                    ))}
                </div>

                <div className="sov-toolbar__dates">
                    <input
                        type="date" className="sov-date" value={from} max={to}
                        onChange={(e) => e.target.value && setFrom(e.target.value)}
                        aria-label="From date"
                    />
                    <span className="sov-toolbar__arrow" aria-hidden>→</span>
                    <input
                        type="date" className="sov-date" value={to} min={from}
                        onChange={(e) => e.target.value && setTo(e.target.value)}
                        aria-label="To date"
                    />
                </div>

                <div className="sov-toolbar__end">
                    <button
                        type="button"
                        className={`sov-iconbtn ${busy ? 'is-busy' : ''}`}
                        onClick={loadCore}
                        disabled={busy}
                        aria-label="Refresh"
                        title="Refresh"
                    >
                        <IconRefresh size={15} />
                    </button>
                </div>
            </div>

            {/* ── Time Pulse — range vs LM vs LY (+ fair like-for-like) ──
               Gated on data EXISTING: gating on `busy` flashes ₹0 cards on
               the first paint (busy is still false there). */}
            {!pulse ? (
                <BrandLoader label="Loading pulse…" className="sov-pageloader" />
            ) : (
            <div className="sov-kpis">
                <KpiCard
                    accent={meta.accent}
                    icon={<Icon size={16} />}
                    label={thisLabel}
                    value={fmtRs(pulse?.thisMtd?.totals?.value)}
                    title={fmtRsFull(pulse?.thisMtd?.totals?.value)}
                    sub={`${fmtN(pulse?.thisMtd?.totals?.bills)} bills · ${fmtN(pulse?.thisMtd?.totals?.pieces)} pcs · ${fmtN(pulse?.thisMtd?.totals?.branches)} SR · ${fmtN(pulse?.thisMtd?.totals?.rsos)} RSOs`}
                    deltas={[
                        { value: pulse?.growth?.mom?.value, label: 'vs LM' },
                        { value: pulse?.growth?.yoy?.value, label: 'vs LY' },
                    ]}
                />
                <KpiCard
                    accent="blue"
                    icon={<IconCalendar size={16} />}
                    label={lmLabel}
                    value={fmtRs(pulse?.lmMtd?.totals?.value)}
                    title={fmtRsFull(pulse?.lmMtd?.totals?.value)}
                    sub={`${fmtN(pulse?.lmMtd?.totals?.bills)} bills · ${fmtN(pulse?.lmMtd?.totals?.pieces)} pcs`}
                />
                <KpiCard
                    accent="emerald"
                    icon={<IconClock size={16} />}
                    label={lyLabel}
                    value={fmtRs(pulse?.lyMtd?.totals?.value)}
                    title={fmtRsFull(pulse?.lyMtd?.totals?.value)}
                    sub={`${fmtN(pulse?.lyMtd?.totals?.bills)} bills · ${fmtN(pulse?.lyMtd?.totals?.pieces)} pcs`}
                />
                {pulse?.comparable && (
                    <KpiCard
                        accent="teal"
                        icon={<IconLayers size={16} />}
                        label="Fair Growth · MoM"
                        value={fmtRs(pulse.comparable.mom.thisMtd.value)}
                        title={fmtRsFull(pulse.comparable.mom.thisMtd.value)}
                        sub={`${fmtN(pulse.comparable.mom.branchCount)} old showrooms · vs ${fmtRs(pulse.comparable.mom.lmMtd.value)}`}
                        deltas={[{ value: pulse.comparable.mom.growth?.value, label: 'like-for-like' }]}
                    />
                )}
                {pulse?.comparable && (
                    <KpiCard
                        accent="indigo"
                        icon={<IconBox size={16} />}
                        label="Fair Growth · YoY"
                        value={fmtRs(pulse.comparable.yoy.thisMtd.value)}
                        title={fmtRsFull(pulse.comparable.yoy.thisMtd.value)}
                        sub={`${fmtN(pulse.comparable.yoy.branchCount)} old showrooms · vs ${fmtRs(pulse.comparable.yoy.lyMtd.value)}`}
                        deltas={[{ value: pulse.comparable.yoy.growth?.value, label: 'like-for-like' }]}
                    />
                )}
            </div>
            )}

            {/* ── Showroom Pulse (picked day vs previous day) ── */}
            <Section
                id="sc-day"
                title="Showroom Pulse"
                sub={`${prettyDate(daily?.date || dailyDate)} vs ${prettyDate(daily?.compareDate || prevDateYMD(dailyDate))}`}
                right={(
                    <div className="sdx-tools">
                        <input
                            type="date" className="sov-date" value={dailyDate} max={todayYMD()}
                            onChange={(e) => e.target.value && setDailyDate(e.target.value)}
                            aria-label="Pulse date"
                        />
                        <button
                            type="button"
                            className={`sov-iconbtn ${busyDaily ? 'is-busy' : ''}`}
                            onClick={() => loadDaily(dailyDate)}
                            disabled={busyDaily}
                            aria-label="Refresh day"
                            title="Refresh day"
                        >
                            <IconRefresh size={15} />
                        </button>
                    </div>
                )}
            >
                <div className="sdx-stack">
                    {!daily ? (
                        <CardGridSkeleton cards={2} />
                    ) : (
                    <div className="sov-kpis">
                        <KpiCard
                            accent={meta.accent}
                            icon={<IconReports size={16} />}
                            label={dayIsToday ? 'Today · live, partial' : 'Selected Day'}
                            value={fmtRs(daily?.selectedDay?.totals?.value)}
                            title={fmtRsFull(daily?.selectedDay?.totals?.value)}
                            sub={`${fmtN(daily?.selectedDay?.totals?.bills)} bills · ${fmtN(daily?.selectedDay?.totals?.pieces)} pcs · avg ${fmtRs(daily?.selectedDay?.totals?.avgTicket)}`}
                            deltas={[{
                                value: pctDelta(daily?.selectedDay?.totals?.value, daily?.previousDay?.totals?.value),
                                label: 'vs prev day',
                            }]}
                        />
                        <KpiCard
                            accent="blue"
                            icon={<IconClock size={16} />}
                            label={dayIsToday ? 'Yesterday · closed' : 'Previous Day · closed'}
                            value={fmtRs(daily?.previousDay?.totals?.value)}
                            title={fmtRsFull(daily?.previousDay?.totals?.value)}
                            sub={`${fmtN(daily?.previousDay?.totals?.bills)} bills · ${fmtN(daily?.previousDay?.totals?.pieces)} pcs · avg ${fmtRs(daily?.previousDay?.totals?.avgTicket)}`}
                        />
                    </div>
                    )}

                    <AsyncContentRegion
                        busy={busyDaily}
                        ready={!!daily}
                        minHeight={320}
                        skeleton={<CardGridSkeleton cards={4} />}
                    >
                        {daily && (
                            <div className="sales-daily-cards">
                                {(daily.rows || []).map((r) => (
                                    <article className="sales-daily-card" key={r.key || r.code || r.name || `row-${r.branchId ?? ''}`}>
                                        <div className="sales-daily-card-top">
                                            <button
                                                type="button"
                                                className="sdx-codebtn"
                                                onClick={() => openBranchDetail(r.code)}
                                                title={`Open ${r.code || r.name} profile`}
                                            >
                                                {r.code || r.name}
                                            </button>
                                            <GrowthPill pct={r.growth} />
                                        </div>
                                        <div className="sales-daily-card-value">
                                            <span title={fmtRsFull(r.value)}>{fmtRs(r.value)}</span>
                                            <small>Prev {fmtRs(r.previous?.value)}</small>
                                        </div>
                                        <div className="sales-daily-meta-row">
                                            <span><strong>{fmtN(r.bills)}</strong> bills</span>
                                            <span><strong>{fmtN(r.pieces)}</strong> pcs</span>
                                            <span>avg <strong title={fmtRsFull(r.avgTicket)}>{fmtRs(r.avgTicket)}</strong></span>
                                        </div>
                                    </article>
                                ))}
                                {!daily.rows?.length && <div className="sov-empty">No showroom sales for this date.</div>}
                            </div>
                        )}
                    </AsyncContentRegion>
                </div>
            </Section>

            {/* ── Monthly Cadence (13 months, cat-scoped) ── */}
            <Section
                id="sc-cadence"
                title="Monthly Cadence"
                sub={`13 months · ${meta.label}`}
            >
                <div className="sdx-stack">
                    {trendWithTotal.list.length > 0 && (
                        <SalesSummaryCard
                            label={`TOTAL · 13 MONTHS · ${weightLabel}: ${fmtWeight(weightOf(trendWithTotal.total))}`}
                            totalValue={trendWithTotal.total.value}
                            totalBills={trendWithTotal.total.bills}
                            totalPieces={trendWithTotal.total.pieces}
                            avgTicket={trendWithTotal.total.avgTicket}
                            byCategory={[]}
                        />
                    )}

                    {busy && !range && <CardGridSkeleton cards={6} />}

                    {trendWithTotal.list.length > 0 && (
                        <SalesTrendLineChart
                            data={trendWithTotal.list}
                            xKey="month"
                            xLabel={prettyMonth}
                            headTitle={`Monthly trend — ${meta.label}`}
                        />
                    )}

                    {trendWithTotal.list.length > 0 && (
                        <SalesCadenceToggle
                            open={showMonthBreakdown}
                            onToggle={() => setShowMonthBreakdown((s) => !s)}
                            label="month-by-month breakdown"
                            count={trendWithTotal.list.length}
                            unit={trendWithTotal.list.length === 1 ? 'month' : 'months'}
                            id="sales-category-month-list"
                        />
                    )}

                    <AnimatePresence initial={false}>
                        {showMonthBreakdown && trendWithTotal.list.length > 0 && (
                            <motion.div
                                id="sales-category-month-list"
                                key="trend-month-list"
                                initial={{ height: 0, opacity: 0 }}
                                animate={{ height: 'auto', opacity: 1 }}
                                exit={{ height: 0, opacity: 0 }}
                                transition={{ duration: 0.3, ease: STAGGER_EASE }}
                                style={{ overflow: 'hidden' }}
                            >
                                <motion.div
                                    className="sales-daily-rows"
                                    role="list"
                                    initial="hidden"
                                    animate="show"
                                    variants={DAILY_LIST_VARIANTS}
                                >
                                    {trendWithTotal.list.map((m) => (
                                        <SalesPeriodRow
                                            key={m.month}
                                            row={m}
                                            isOpen={!!openMonths[m.month]}
                                            onToggle={() => toggleMonth(m.month)}
                                            showCategoryGrid={false}
                                        />
                                    ))}
                                </motion.div>
                            </motion.div>
                        )}
                    </AnimatePresence>

                    {!busy && !trendWithTotal.list.length && (
                        <div className="sov-empty">No monthly trend data.</div>
                    )}
                </div>
            </Section>

            {/* ── Showroom Cadence (13 months per showroom, cat-scoped) ── */}
            <Section
                id="sc-showrooms"
                title="Showroom Cadence"
                sub={`last 13 months · ${meta.label}`}
                right={allowExport && grid?.rows?.length > 0 ? (
                    <AppButton
                        variant="ghost"
                        size="sm"
                        onClick={() => exportSection('branchesGrid')}
                        icon={<IconDownload size={13} />}
                    >
                        CSV
                    </AppButton>
                ) : undefined}
            >
                <div className="sdx-stack">
                    {grid?.rows?.length > 0 && (
                        <SalesSummaryCard
                            label={`TOTAL · ${grid.rows.length} ${grid.rows.length === 1 ? 'SHOWROOM' : 'SHOWROOMS'} · 13 MONTHS · ${meta.label}`}
                            totalValue={grid?.grandTotal?.value || 0}
                            totalBills={grid?.grandTotal?.bills || 0}
                            totalPieces={grid?.grandTotal?.pieces || 0}
                            avgTicket={gridAvgTicket}
                            byCategory={[]}
                        />
                    )}

                    {busy && !grid && <CardGridSkeleton cards={6} />}

                    {grid && showroomCadenceChart.length > 0 && (
                        <SalesTrendLineChart
                            data={showroomCadenceChart}
                            xKey="month"
                            xLabel={prettyMonth}
                            headTitle={`Network 13-month trend — ${meta.label}`}
                        />
                    )}

                    {grid && grid.rows?.length > 0 && (
                        <SalesCadenceToggle
                            open={showShowroomBreakdown}
                            onToggle={() => setShowShowroomBreakdown((s) => !s)}
                            label="showroom-by-showroom breakdown"
                            count={grid.rows.length}
                            unit={grid.rows.length === 1 ? 'showroom' : 'showrooms'}
                            id="sales-category-showroom-list"
                        />
                    )}

                    <AnimatePresence initial={false}>
                        {showShowroomBreakdown && grid && grid.rows?.length > 0 && (
                            <motion.div
                                id="sales-category-showroom-list"
                                key="trend-showroom-list"
                                initial={{ height: 0, opacity: 0 }}
                                animate={{ height: 'auto', opacity: 1 }}
                                exit={{ height: 0, opacity: 0 }}
                                transition={{ duration: 0.3, ease: STAGGER_EASE }}
                                style={{ overflow: 'hidden' }}
                            >
                                <motion.div
                                    className="sales-daily-rows"
                                    role="list"
                                    initial="hidden"
                                    animate="show"
                                    variants={DAILY_LIST_VARIANTS}
                                >
                                    {grid.rows.map((r) => {
                                        const key = `${r.branchId ?? 0}::${r.code}`;
                                        const codeShort = String(r.code || r.name || '').split('—')[0].trim() || '—';
                                        const clickable = codeShort && codeShort !== '—';
                                        const chartData = (r.monthly || []).map((m) => ({
                                            month: m.month,
                                            value: Number(m.value) || 0,
                                            bills: 0, pieces: 0, avgTicket: 0, byCategory: [],
                                        }));
                                        return (
                                            <SalesEntityRow
                                                key={key}
                                                row={{
                                                    value:  r.total?.value  || 0,
                                                    bills:  r.total?.bills  || 0,
                                                    pieces: r.total?.pieces || 0,
                                                }}
                                                isOpen={!!openBranches[key]}
                                                onToggle={() => toggleBranch(key)}
                                                badge={codeShort}
                                                title={r.name || codeShort}
                                                subtitle={`13-month ${meta.label.toLowerCase()}`}
                                                showCategoryGrid={false}
                                                extras={(
                                                    <>
                                                        {chartData.length > 0 && (
                                                            <SalesTrendLineChart
                                                                data={chartData}
                                                                xKey="month"
                                                                xLabel={prettyMonth}
                                                                headTitle={`${codeShort} · 13-month trend — ${meta.label}`}
                                                            />
                                                        )}
                                                        {clickable && (
                                                            <div className="sales-daily-row__actions">
                                                                <AppButton
                                                                    variant="secondary"
                                                                    size="sm"
                                                                    onClick={() => openBranchDetail(codeShort)}
                                                                >
                                                                    Open 13-month profile
                                                                </AppButton>
                                                            </div>
                                                        )}
                                                    </>
                                                )}
                                            />
                                        );
                                    })}
                                </motion.div>
                            </motion.div>
                        )}
                    </AnimatePresence>

                    {grid && !grid.rows?.length && (
                        <div className="sov-empty">No showroom data.</div>
                    )}
                </div>
            </Section>

            {/* ── Karat profile (when present) ── */}
            {range?.karats?.length > 0 && (
                <Section
                    id="sc-karats"
                    title="Karat / Material Profile"
                    sub="sales by raw material grade"
                >
                    <div className="sales-subcat-grid">
                        {range.karats.map((k) => (
                            <div key={k.karat} className="sales-subcat-card">
                                <div className="sales-subcat-card__head">
                                    <strong>{k.karat}</strong>
                                    <span>{Number(k.pct || 0).toFixed(1)}%</span>
                                </div>
                                <div className="sales-subcat-card__value" title={fmtRsFull(k.value)}>
                                    {fmtRs(k.value)}
                                </div>
                                <div className="sales-subcat-card__meta">
                                    {fmtN(k.pieces)} pcs · {fmtN(k.weight, 2)} g
                                </div>
                            </div>
                        ))}
                    </div>
                </Section>
            )}

            {/* RSO Pulse removed (owner 2026-06-12): RSO performance lives on
               the Sales Overview only — category pages don't repeat it. */}

            {/* ── Vendor leaderboard ── */}
            <PaginatedSection
                id="sc-vendors"
                title="Vendor Pulse"
                sub={`${meta.label} · whose stock moves fastest`}
                data={vn} busy={busyVn}
                page={vnPage} setPage={handleListPage('vendors', setVnPage)}
                setPerPage={setVnPerPage}
                q={vnQ} setQ={setVnQ}
                debouncedQ={vnDQ}
                sortBy={vnSortBy} setSortBy={setVnSortBy}
                onReload={() => loadList('vendors', vnPage)}
                onExport={() => exportSection('vendors')}
                exportBusy={busyExport === 'vendors'}
                allowExport={allowExport}
                groupLabel="Vendor"
            />

            {/* ── Products (CAT) ── */}
            <PaginatedSection
                id="sc-products"
                title="Product Pulse"
                sub={`${meta.label} · best-selling product types`}
                data={pr} busy={busyPr}
                page={prPage} setPage={handleListPage('products', setPrPage)}
                setPerPage={setPrPerPage}
                q={prQ} setQ={setPrQ}
                debouncedQ={prDQ}
                sortBy={prSortBy} setSortBy={setPrSortBy}
                onReload={() => loadList('products', prPage)}
                onExport={() => exportSection('products')}
                exportBusy={busyExport === 'products'}
                allowExport={allowExport}
                groupLabel="Product"
            />

            {/* ── Tag-level drill-down (lazy: loads on first open) ──
                Hand-built sov-card so the open state stays in page state —
                the table only fetches when shown. */}
            <section className={`sov-card ${showTx ? '' : 'is-closed'}`} aria-label="Tag-level sales drill-down">
                <header className="sov-card__head">
                    <button
                        type="button"
                        className="sov-card__toggle"
                        onClick={() => setShowTx((s) => !s)}
                        aria-expanded={showTx}
                        aria-controls="sc-tx-body"
                    >
                        <span className="sov-card__chev">{showTx ? <IconChevD size={14} /> : <IconChevR size={14} />}</span>
                        <span className="sov-card__title">Tag-level Drill-down</span>
                        <span className="sov-card__sub">every line item · bill, tag, RSO, vendor</span>
                    </button>
                    {showTx && (
                        <div className="sov-card__right">
                            <div className="sdx-tools">
                                <span className="sov-search">
                                    <input
                                        value={txQ}
                                        onChange={(e) => setTxQ(e.target.value)}
                                        placeholder="Tag, invoice, RSO, vendor…"
                                        aria-label="Search transactions"
                                    />
                                    {txQ && (
                                        <button type="button" className="sov-search__clear" onClick={() => setTxQ('')} aria-label="Clear search">
                                            <IconX size={12} />
                                        </button>
                                    )}
                                </span>
                                <button
                                    type="button"
                                    className={`sov-iconbtn ${busyTx ? 'is-busy' : ''}`}
                                    onClick={() => loadTx(txPage)}
                                    disabled={busyTx}
                                    aria-label="Reload transactions"
                                    title="Reload"
                                >
                                    <IconRefresh size={15} />
                                </button>
                                {allowExport && (
                                    <button
                                        type="button"
                                        className={`sov-iconbtn ${busyExport === 'transactions' ? 'is-busy' : ''}`}
                                        onClick={() => exportSection('transactions')}
                                        disabled={busyExport === 'transactions'}
                                        aria-label="Download CSV"
                                        title="Download CSV"
                                    >
                                        <IconDownload size={15} />
                                    </button>
                                )}
                            </div>
                        </div>
                    )}
                </header>
                {showTx && (
                    <div className="sov-card__body" id="sc-tx-body">
                        <div className="sdx-stack">
                            {tx && (
                                <div className="sdx-meta">
                                    <span><strong>{fmtN(tx.total)}</strong> sale rows</span>
                                    {txDQ && <span>matching "{txDQ}"</span>}
                                    <span>showing {tx.rows?.length || 0} on this page</span>
                                </div>
                            )}
                            <AsyncContentRegion
                                busy={busyTx}
                                ready={!!tx}
                                minHeight={400}
                                skeleton={<CardGridSkeleton cards={10} />}
                            >
                                {tx && (tx.rows || []).length > 0 && (
                                    <motion.div
                                        className="sales-tx-grid"
                                        role="list"
                                        initial="hidden"
                                        animate="show"
                                        variants={DAILY_LIST_VARIANTS}
                                    >
                                        {tx.rows.map((r, i) => (
                                            <motion.article
                                                key={i}
                                                className="sales-tx-card"
                                                variants={{ hidden: { opacity: 0, y: 8 }, show: { opacity: 1, y: 0, transition: { duration: 0.25, ease: STAGGER_EASE } } }}
                                            >
                                                <div className="sales-tx-card__head">
                                                    <strong>{r.invno}</strong>
                                                    <span>{String(r.sale_date).slice(0, 10)}</span>
                                                </div>
                                                <div className="sales-tx-card__value" title={fmtRsFull(r.finalsalepricewithtax)}>
                                                    <AnimatedRupee value={r.finalsalepricewithtax} />
                                                </div>
                                                <div className="sales-tx-card__meta">
                                                    <span><b>{r.branch_code || '—'}</b> · {r.cat || '—'}</span>
                                                    <span>Tag: {r.tagid || '—'} · NW {fmtN(r.nw, 2)}g</span>
                                                    <span>RSO: {r.rsoname || '—'} · Vendor: {r.vendorname || '—'}</span>
                                                    <span>Source: {r.sourcename || '—'}</span>
                                                </div>
                                            </motion.article>
                                        ))}
                                    </motion.div>
                                )}

                                {tx && (!tx.rows || tx.rows.length === 0) && (
                                    <div className="sov-empty">No rows.</div>
                                )}

                                {tx && tx.total > 0 && (
                                    <div className="sdx-pagerwrap">
                                        <select
                                            className="sov-date"
                                            value={tx.perPage}
                                            onChange={(e) => { setTxPage(1); setTxPerPage(Number(e.target.value)); }}
                                            aria-label="Rows per page"
                                        >
                                            {[20, 50, 100].map((n) => <option key={n} value={n}>{n} / page</option>)}
                                        </select>
                                        <Pager page={tx.page} pages={tx.pages} busy={busyTx} onPage={handleTxPage} />
                                    </div>
                                )}
                            </AsyncContentRegion>
                        </div>
                    </div>
                )}
            </section>
        </div>
    );
};

/* ─── Reusable paginated leaderboard section ──────────────────────────── */
const PaginatedSection = ({
    id, title, sub, data, busy, page, setPage, setPerPage, q, setQ, debouncedQ,
    sortBy, setSortBy, onReload, onExport, exportBusy, allowExport, groupLabel,
    onRowClick, rowClickableWhen,
    showCurrentBranch = false,
}) => {
    const isRsoGroup = groupLabel === 'RSO';
    /* ADMIN (shared counter login) is not an RSO — backend excludes it too;
       this guards until the API deploy reaches the VPS. */
    const visibleRows = isRsoGroup ? withoutAdminRso(data?.rows) : (data?.rows || []);
    return (
    <Section
        id={id}
        title={title}
        sub={sub}
        right={(
            <div className="sdx-tools">
                <SalesSortControl value={sortBy} onChange={setSortBy} />
                <AppSearchBar
                    value={q}
                    onChange={setQ}
                    placeholder={`Search ${groupLabel.toLowerCase()}…`}
                    ariaLabel={`Search ${groupLabel}`}
                />
                <button
                    type="button"
                    className={`sov-iconbtn ${busy ? 'is-busy' : ''}`}
                    onClick={onReload}
                    disabled={busy}
                    aria-label={`Reload ${groupLabel}`}
                    title="Reload"
                >
                    <IconRefresh size={15} />
                </button>
                {allowExport && (
                    <button
                        type="button"
                        className={`sov-iconbtn ${exportBusy ? 'is-busy' : ''}`}
                        onClick={onExport}
                        disabled={exportBusy}
                        aria-label="Download CSV"
                        title="Download CSV"
                    >
                        <IconDownload size={15} />
                    </button>
                )}
            </div>
        )}
    >
        <div className="sdx-stack">
            {data && (
                <div className="sdx-meta">
                    <span><strong>{fmtN(data.total)}</strong> {groupLabel.toLowerCase()}s</span>
                    {debouncedQ && <span>matching "{debouncedQ}"</span>}
                    <span>showing {data.rows?.length || 0} on this page</span>
                </div>
            )}
            <AsyncContentRegion
                busy={busy}
                ready={!!data}
                minHeight={360}
                skeleton={<CardGridSkeleton cards={10} />}
            >
                {data && visibleRows.length > 0 && (
                    <motion.div
                        className="sales-daily-rows"
                        role="list"
                        initial="hidden"
                        animate="show"
                        variants={DAILY_LIST_VARIANTS}
                    >
                        {visibleRows.map((r, i) => {
                            const clickable = onRowClick && (rowClickableWhen ? rowClickableWhen(r) : true);
                            const name = r.name || '(UNASSIGNED)';
                            /* RSO standard: emp-code chip + clean name (never
                               "Name-259" composites, never 3-letter initials). */
                            const rso = isRsoGroup ? rsoDisplay(r) : null;
                            const badge = isRsoGroup
                                ? (rso.empCode || '—')
                                : (String(name).trim().split(/\s+/)[0].slice(0, 3).toUpperCase() || groupLabel.slice(0, 3).toUpperCase());
                            const branchSub = showCurrentBranch && r.currentBranch?.code
                                ? `${r.currentBranch.code}`
                                : '';
                            return (
                                <SalesEntityRow
                                    key={`${name}-${i}`}
                                    row={r}
                                    onClick={clickable ? () => onRowClick(r) : undefined}
                                    badge={badge}
                                    className={isRsoGroup ? 'is-rso' : ''}
                                    title={isRsoGroup ? (rso.name || name) : name}
                                    subtitle={branchSub ? `${branchSub} · ${Number(r.pct || 0).toFixed(1)}% share` : `${Number(r.pct || 0).toFixed(1)}% share`}
                                    showCategoryGrid={false}
                                />
                            );
                        })}
                    </motion.div>
                )}

                {data && visibleRows.length === 0 && (
                    <div className="sov-empty">No data.</div>
                )}

                {data && data.total > 0 && (
                    <div className="sdx-pagerwrap">
                        {setPerPage && (
                            <select
                                className="sov-date"
                                value={data.perPage}
                                onChange={(e) => { setPage(1); setPerPage(Number(e.target.value)); }}
                                aria-label="Rows per page"
                            >
                                {[10, 20, 50].map((n) => <option key={n} value={n}>{n} / page</option>)}
                            </select>
                        )}
                        <Pager page={data.page} pages={data.pages} busy={busy} onPage={setPage} />
                    </div>
                )}
            </AsyncContentRegion>
        </div>
    </Section>
    );
};

export default SalesCategory;
