import { useEffect, useMemo, useState, Fragment } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { AnimatePresence, motion } from 'framer-motion';

import { salesApi } from '../../api/sales.js';
import {
    IconRing, IconGem, IconCircle, IconBox, IconLayers,
    IconSearch, IconRotate, IconDownload, IconCalendar,
    IconExpand, IconClock, IconReports,
} from '../../components/ui/Icons.jsx';
import { AnimatedRupee, AppButton, AppInput, AppPagination } from '../../components/shared/index.js';
import { AsyncContentRegion, CardGridSkeleton } from '../../components/ui/AsyncContentRegion.jsx';
import { TableSkeleton } from '../../components/ui/TableSkeleton.jsx';
import {
    SalesEntityRow,
    SalesPeriodRow,
    SalesTrendLineChart,
    SalesCadenceToggle,
    SalesSummaryCard,
    DAILY_LIST_VARIANTS,
    STAGGER_EASE,
} from '../../components/sales/SalesCadenceParts.jsx';
import { SalesDateField } from '../../components/sales/SalesDateField.jsx';
import { SalesGridColGroup } from '../../components/sales/SalesGridColGroup.jsx';
import {
    SalesMonthTrendExpand,
    SalesShowroomTrendExpand,
} from '../../components/sales/SalesTrendDrillPanel.jsx';
import { SalesTrendMatrix } from '../../components/sales/SalesTrendMatrix.jsx';
import { SalesSortControl } from '../../components/sales/SalesSortControl.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { resolveGridMonths } from '../../utils/salesMonths.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { toCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import { compactRs, fullRs, prettyMonth, prettyDate } from '../../utils/numberFormat.js';

/* ─── Date helpers (IST) ──────────────────────────────────────────────── */
const todayYMD = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const firstOfMonth = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
};
const yesterdayYMD = () => {
    const d = new Date(); d.setDate(d.getDate() - 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const prevDateYMD = (yyyyMMdd) => {
    const [y, m, d] = String(yyyyMMdd).split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d) - 24 * 60 * 60 * 1000);
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
};

const PAGE_SIZE = 20;
const fmtN  = (n, digits = 0) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: digits });
const fmtRs = (n) => compactRs(n);
const fmtRsFull = (n) => fullRs(n);

const META = {
    'gold-plain': { label: 'Gold Plain Sales', icon: IconRing,   color: 'var(--gold)',
                    desc: 'Plain gold ornament sales — chains, bangles, kadas, plain rings.' },
    'diamond':    { label: 'Diamond Sales',    icon: IconGem,    color: 'var(--sapphire)',
                    desc: 'Diamond-set jewellery sales across all branches.' },
    'pjws':       { label: 'PJWS Sales',       icon: IconCircle, color: 'var(--ruby)',
                    desc: 'Precious Jewel With Stone — coloured-stone fine jewellery sales.' },
    'other':      { label: 'Other Sales',      icon: IconBox,    color: 'var(--text-muted)',
                    desc: 'Sales of items not classified under the three main buckets.' },
};

const CAT_META = {
    'gold-plain':        { label: 'Gold Plain', color: 'var(--gold-deep)' },
    'diamond-jewellery': { label: 'Diamond',    color: 'var(--sapphire)' },
    'pjws':              { label: 'PJWS',       color: 'var(--ruby)' },
    'others':            { label: 'Others',     color: 'var(--text)' },
};
const CAT_ORDER = ['gold-plain', 'diamond-jewellery', 'pjws', 'others'];
const CAT_LABEL = (slug) => CAT_META[slug]?.label || slug;
const CAT_COLOR = (slug) => CAT_META[slug]?.color || 'var(--text-muted)';

/* Growth pill (same palette as dashboard). Token-locked sizes so it
 * never renders below the WCAG accessibility floor (12px). */
const GrowthPill = ({ pct, size = 'var(--fs-label)' }) => {
    if (pct === null || pct === undefined) {
        return <span style={{ color: 'var(--text-muted)', fontSize: size }}>— no base</span>;
    }
    const n = Number(pct);
    if (!Number.isFinite(n) || n === 0) {
        return <span style={{ color: 'var(--text-muted)', fontSize: size }}>▬ flat</span>;
    }
    const up = n > 0;
    return (
        <span style={{ color: up ? 'var(--success)' : 'var(--danger)', fontSize: size, fontWeight: 'var(--font-weight-label)', fontFamily: 'var(--font)' }}>
            {up ? '▲' : '▼'} {Math.abs(n).toFixed(1)}%
        </span>
    );
};

/** Section header — was previously 8.5px which fails WCAG. Locked to
 *  the label token (~12.2px) and standard --ls-label (0.08em) instead
 *  of the legacy 0.22em which spread letters way too wide. */
const SectionHeader = ({ accent = 'var(--text-muted)', children }) => (
    <h3 style={{
        margin: `0 0 var(--space-2)`,
        fontFamily: 'var(--font)',
        fontWeight: 'var(--font-weight-label)',
        fontSize: 'var(--fs-label)',
        letterSpacing: 'var(--ls-label)',
        textTransform: 'uppercase',
        color: accent,
        lineHeight: 'var(--line-height-ui)',
    }}>{children}</h3>
);

const CategoryMixBar = ({ cats = [], height = 8 }) => {
    const total = cats.reduce((acc, c) => acc + (c.value || 0), 0);
    const rows = CAT_ORDER.map((slug) => {
        const c = cats.find((x) => x.slug === slug);
        const value = Number(c?.value) || 0;
        const pct = c?.pct ?? (total > 0 ? (value / total) * 100 : 0);
        return { slug, value, pct: Number(pct) || 0 };
    });
    const visible = rows.filter((row) => row.value > 0 || row.pct > 0);

    if (!visible.length) {
        return <div className="sales-category-text is-empty">No mix</div>;
    }
    return (
        <div className="sales-category-text" role="list" aria-label="Category mix">
            {visible.map((row) => (
                <span
                    className="sales-category-text__item"
                    key={row.slug}
                    role="listitem"
                    title={`${CAT_LABEL(row.slug)} ${row.pct.toFixed(1)}% - ${fmtRsFull(row.value)}`}
                >
                    <strong className="sales-category-text__name">{CAT_LABEL(row.slug)}</strong>
                    <span className="sales-category-text__metrics">
                        <strong title={fmtRsFull(row.value)}>{fmtRs(row.value)}</strong>
                        <em aria-hidden>{'\u00B7'}</em>
                        <b>{row.pct.toFixed(1)}%</b>
                    </span>
                </span>
            ))}
        </div>
    );

};

const CategoryMixLegend = ({ cats = [] }) => (
    <div className="sales-category-legend">
        {CAT_ORDER.map((slug) => {
            const c = cats.find((x) => x.slug === slug);
            if (!c || c.value <= 0) return null;
            return (
                <span key={slug} style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-1)' }}>
                    <span style={{
                        width: 8, height: 8, borderRadius: 'var(--radius-dot)', background: CAT_COLOR(slug),
                        display: 'inline-block', flexShrink: 0,
                    }} />
                    <strong style={{ color: 'var(--text)' }}>{CAT_LABEL(slug)}</strong>
                    <span title={fmtRsFull(c.value)}>{fmtRs(c.value)}</span>
                    <span>·</span>
                    <span>{Number(c.pct).toFixed(1)}%</span>
                </span>
            );
        })}
    </div>
);

const catMetric = (cats = [], slug) => cats.find((c) => c.slug === slug) || { value: 0, pieces: 0, pct: 0 };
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
    const meta        = META[cat] || { label: cat, icon: IconLayers, desc: '', color: 'var(--text-muted)' };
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
    useEffect(() => {
        const sp = new URLSearchParams(searchParams);
        sp.set('from', from); sp.set('to', to);
        setSearchParams(sp, { replace: true });
        // eslint-disable-next-line
    }, [from, to]);

    /* Top-level data, all cat-scoped */
    const [pulse, setPulse]   = useState(null);
    /* yest/today removed — Daily Showroom Mix block renders Today/Yesterday cards
     * directly from the `daily` payload below, no extra fetches needed. */
    const [range, setRange]   = useState(null);
    const [grid, setGrid]     = useState(null);
    const [busy, setBusy]     = useState(false);
    const [dailyDate, setDailyDate] = useState(todayYMD());
    const [daily, setDaily]         = useState(null);
    const [busyDaily, setBusyDaily] = useState(false);

    /* RSO + Vendor + Product lists */
    const [rs, setRs]                   = useState(null);
    const [rsPage, setRsPage]           = useState(1);
    const [rsPerPage, setRsPerPage]     = useState(PAGE_SIZE);
    const [rsQ, setRsQ]                 = useState('');
    const [rsDQ, setRsDQ]               = useState('');
    const [rsSortBy, setRsSortBy]       = useState('value');
    const [busyRs, setBusyRs]           = useState(false);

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

    const todayStr     = todayYMD();
    /* yesterdayStr no longer used — pulse uses today as asOf. */

    /* ─── Navigation helpers (preserve dates) ──────────────────────────── */
    const openRsoDetail = (name) => {
        if (!name || name === '(UNASSIGNED)') return;
        navigate(`/sales/rso/${encodeURIComponent(name)}?from=${from}&to=${to}`);
    };
    const openBranchDetail = (code) => {
        if (!code || code === '—') return;
        navigate(`/sales/branch/${encodeURIComponent(code)}?from=${from}&to=${to}`);
    };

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
            rsos:     { api: salesApi.rsos,     set: setRs, setBusy: setBusyRs, q: rsDQ, sortBy: rsSortBy, perPage: rsPerPage, withBranch: 1 },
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
    useEffect(() => { const t = setTimeout(() => setRsDQ(rsQ.trim()), 250); return () => clearTimeout(t); }, [rsQ]);
    useEffect(() => { const t = setTimeout(() => setVnDQ(vnQ.trim()), 250); return () => clearTimeout(t); }, [vnQ]);
    useEffect(() => { const t = setTimeout(() => setPrDQ(prQ.trim()), 250); return () => clearTimeout(t); }, [prQ]);
    useEffect(() => { const t = setTimeout(() => setTxDQ(txQ.trim()), 250); return () => clearTimeout(t); }, [txQ]);

    /* Re-fetch */
    useEffect(() => { loadCore(); /* eslint-disable-line */ }, [cat, from, to]);
    useEffect(() => { loadDaily(dailyDate); /* eslint-disable-line */ }, [cat, dailyDate]);
    useEffect(() => { setRsPage(1); loadList('rsos', 1); /* eslint-disable-line */ }, [cat, from, to, rsDQ, rsSortBy, rsPerPage]);
    useEffect(() => { if (rsPage > 1) loadList('rsos', rsPage); /* eslint-disable-line */ }, [rsPage]);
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

    /* Trend totals (range.trend is newest-first via backend reverse).
     * Aggregates everything needed for the table footer: pieces, bills,
     * total value, avg ticket (recomputed), weight, carat. */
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

    const gridMonths = useMemo(
        () => resolveGridMonths(grid?.months),
        [grid?.months],
    );
    const gridHeaderLabels = useMemo(
        () => ['Showroom', ...gridMonths.map((m) => prettyMonth(m)), '13-mo total'],
        [gridMonths],
    );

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
            if (kind === 'rsos') {
                const all = await fetchAllPages((args) => salesApi.rsos(args),
                    { from, to, cat, q: rsDQ, sortBy: rsSortBy });
                rows = all.rows; cols = baseCols('RSO');
                fname = `sales-rsos-${cat}-${from}-to-${to}.csv`;
            } else if (kind === 'vendors') {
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

    /* ═══════════════════════════════════════════════════════════════════ */
    return (
        <div className="page sales-page sales-category-page">
            <section className="greet rise d1">
                <div className="label"><Icon size={11}/> &nbsp;Sales - {meta.label}</div>
                <h1 className="name">{meta.label}</h1>
                <p className="tag">{meta.desc} CEO pulse, 13-month trend, showroom breakdown.</p>
            </section>

            <section className="rise d2 sales-range-controls is-sticky" style={{ marginBottom: 'var(--section-gap)' }}>
                <SalesDateField label="From" value={from} onChange={setFrom} />
                <SalesDateField label="To" value={to} onChange={setTo} />
                <AppButton variant="ghost" size="sm" onClick={loadCore} loading={busy} icon={<IconRotate size={13}/>}>
                    {busy ? 'Loading...' : 'Refresh'}
                </AppButton>
            </section>

            {/* TIME PULSE — MTD (default) or custom range vs LM / LY */}
            {(() => {
                const isRange = !!pulse?.rangeMode;
                const thisLabel = isRange ? 'This range' : 'This MTD';
                const lmLabel   = isRange ? 'Last month (same dates)' : 'Last Month MTD';
                const lyLabel   = isRange ? 'Last year (same dates)'  : 'Last Year MTD';
                const headerTitle = isRange
                    ? 'Time Pulse · range vs same window last month / last year'
                    : `Time Pulse · MTD vs last month / last year (through ${prettyDate(pulse?.asOf || todayYMD())})`;
                return (
                    <>
                        <SectionHeader accent="var(--accent)">{headerTitle}</SectionHeader>
                        <section className="rise d2" style={{ marginBottom: 'var(--space-6)' }}>
                            <div className="kpi-grid sales-pulse-grid">
                                <article className="kpi-card" style={{ borderTop: `3px solid ${meta.color}` }}>
                                    <div className="label">{thisLabel} ({prettyDate(pulse?.thisMtd?.window?.from)} to {prettyDate(pulse?.thisMtd?.window?.to)})</div>
                                    <div className="value" title={fmtRsFull(pulse?.thisMtd?.totals?.value)}>
                                        {fmtRs(pulse?.thisMtd?.totals?.value)}
                                    </div>
                                    <p className="hint">
                                        {fmtN(pulse?.thisMtd?.totals?.bills)} bills · {fmtN(pulse?.thisMtd?.totals?.pieces)} pieces
                                        · avg <span title={fmtRsFull(pulse?.thisMtd?.totals?.avgTicket)}>{fmtRs(pulse?.thisMtd?.totals?.avgTicket)}</span>
                                    </p>
                                    <p className="hint" style={{ marginTop: 2 }}>
                                        {fmtN(pulse?.thisMtd?.totals?.branches)} showrooms · {fmtN(pulse?.thisMtd?.totals?.rsos)} RSOs active
                                    </p>
                                                                    <span className="sales-kpi-icon" aria-hidden><Icon /></span>
</article>
                                <article className="kpi-card">
                                    <div className="label">{lmLabel} ({prettyDate(pulse?.lmMtd?.window?.from)} to {prettyDate(pulse?.lmMtd?.window?.to)})</div>
                                    <div className="value" title={fmtRsFull(pulse?.lmMtd?.totals?.value)}>
                                        {fmtRs(pulse?.lmMtd?.totals?.value)}
                                    </div>
                                    <p className="hint" style={{ display: 'flex', justifyContent: 'space-between' }}>
                                        <span>{fmtN(pulse?.lmMtd?.totals?.bills)} bills · {fmtN(pulse?.lmMtd?.totals?.pieces)} pieces</span>
                                        <span>vs this: <GrowthPill pct={pulse?.growth?.mom?.value} /></span>
                                    </p>
                                    <p className="hint" style={{ marginTop: 2 }}>
                                        {fmtN(pulse?.lmMtd?.totals?.branches)} showrooms · {fmtN(pulse?.lmMtd?.totals?.rsos)} RSOs active
                                    </p>
                                                                    <span className="sales-kpi-icon" aria-hidden><IconCalendar /></span>
</article>
                                <article className="kpi-card">
                                    <div className="label">{lyLabel} ({prettyDate(pulse?.lyMtd?.window?.from)} to {prettyDate(pulse?.lyMtd?.window?.to)})</div>
                                    <div className="value" title={fmtRsFull(pulse?.lyMtd?.totals?.value)}>
                                        {fmtRs(pulse?.lyMtd?.totals?.value)}
                                    </div>
                                    <p className="hint" style={{ display: 'flex', justifyContent: 'space-between' }}>
                                        <span>{fmtN(pulse?.lyMtd?.totals?.bills)} bills · {fmtN(pulse?.lyMtd?.totals?.pieces)} pieces</span>
                                        <span>vs this: <GrowthPill pct={pulse?.growth?.yoy?.value} /></span>
                                    </p>
                                    <p className="hint" style={{ marginTop: 2 }}>
                                        {fmtN(pulse?.lyMtd?.totals?.branches)} showrooms · {fmtN(pulse?.lyMtd?.totals?.rsos)} RSOs active
                                    </p>
                                                                    <span className="sales-kpi-icon" aria-hidden><IconClock /></span>
</article>
                            </div>

                {pulse?.comparable && (
                    <div className="panel" style={{ marginTop: 'var(--space-3)', padding: 'var(--card-pad-sm)', background: 'var(--surface)' }}>
                        <div style={{ fontSize: 'var(--fs-label)', color: 'var(--text-muted)', textTransform: 'uppercase',
                                      letterSpacing: 'var(--ls-label)', marginBottom: 4, fontWeight: 600 }}>
                            Fair growth (only old showrooms counted)
                        </div>
                        <div className="sales-compare-grid">
                            <div style={{ padding: 'var(--card-pad-sm)', border: 'var(--app-border-width) solid var(--glass-border)', borderRadius: 'var(--r-control)', background: 'var(--surface)' }}>
                                <div style={{ fontSize: 'var(--fs-label)', color: 'var(--text-muted)', marginBottom: 4 }}>
                                    MoM · {pulse.comparable.mom.branchCount} showrooms
                                </div>
                                <div style={{ fontSize: 'var(--fs-body-sm)', fontWeight: 'var(--font-weight-heading)', fontFamily: 'var(--font)' }}>
                                    <span title={fmtRsFull(pulse.comparable.mom.thisMtd.value)}>{fmtRs(pulse.comparable.mom.thisMtd.value)}</span>
                                    <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}> vs </span>
                                    <span title={fmtRsFull(pulse.comparable.mom.lmMtd.value)}>{fmtRs(pulse.comparable.mom.lmMtd.value)}</span>
                                </div>
                                <div style={{ marginTop: 4 }}>
                                    <GrowthPill pct={pulse.comparable.mom.growth.value} size={13} />
                                </div>
                            </div>
                            <div style={{ padding: 'var(--card-pad-sm)', border: 'var(--app-border-width) solid var(--glass-border)', borderRadius: 'var(--r-control)', background: 'var(--surface)' }}>
                                <div style={{ fontSize: 'var(--fs-label)', color: 'var(--text-muted)', marginBottom: 4 }}>
                                    YoY · {pulse.comparable.yoy.branchCount} showrooms
                                </div>
                                <div style={{ fontSize: 'var(--fs-body-sm)', fontWeight: 'var(--font-weight-heading)', fontFamily: 'var(--font)' }}>
                                    <span title={fmtRsFull(pulse.comparable.yoy.thisMtd.value)}>{fmtRs(pulse.comparable.yoy.thisMtd.value)}</span>
                                    <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}> vs </span>
                                    <span title={fmtRsFull(pulse.comparable.yoy.lyMtd.value)}>{fmtRs(pulse.comparable.yoy.lyMtd.value)}</span>
                                </div>
                                <div style={{ marginTop: 4 }}>
                                    <GrowthPill pct={pulse.comparable.yoy.growth.value} size={13} />
                                </div>
                            </div>
                        </div>
                    </div>
                )}
            </section>
                    </>
                );
            })()}

            {/* Yesterday + Today are now rendered as the "Today / Yesterday"
                cards inside the Daily Showroom Mix block below — no duplicate. */}

            <SectionHeader>Showroom Pulse ({prettyDate(daily?.date || dailyDate)} vs {prettyDate(daily?.compareDate || prevDateYMD(dailyDate))})</SectionHeader>
            <section className="rise d2 panel sales-daily-mix-panel" style={{ marginBottom: 'var(--space-6)' }}>
                <div className="panel-head sales-daily-head">
                    <div>
                        <h3>Showroom Pulse</h3>
                        <p>Per-showroom performance for the picked day, expandable for category split.</p>
                    </div>
                    <div className="sales-range-controls sales-inline-date-controls is-compact">
                        <SalesDateField label="Date" value={dailyDate} onChange={setDailyDate} />
                        <button className="btn btn-ghost" onClick={() => loadDaily(dailyDate)} disabled={busyDaily}
                                style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--fs-label)' }}>
                            <IconRotate size={13}/> {busyDaily ? 'Loading...' : 'Refresh'}
                        </button>
                    </div>
                </div>

                {(() => {
                    /* Label cards as Today / Yesterday when the picker is on today,
                     * else fall back to Selected / Previous with the actual date. */
                    const isToday = (daily?.date || dailyDate) === todayYMD();
                    const selLabel = isToday
                        ? `Today (${prettyDate(daily?.date || dailyDate)}) · live, partial`
                        : `Selected (${prettyDate(daily?.date || dailyDate)})`;
                    const prevLabel = isToday
                        ? `Yesterday (${prettyDate(daily?.compareDate || prevDateYMD(dailyDate))}) · closed`
                        : `Previous (${prettyDate(daily?.compareDate || prevDateYMD(dailyDate))}) · closed`;
                    return (
                        <div className="sales-day-grid sales-daily-summary">
                            <article className="kpi-card" style={{ borderLeft: isToday ? `3px solid ${meta.color}` : '3px solid var(--text-muted)' }}>
                                <div className="label">{selLabel}</div>
                                <div className="value" title={fmtRsFull(daily?.selectedDay?.totals?.value)}>
                                    {fmtRs(daily?.selectedDay?.totals?.value)}
                                </div>
                                <p className="hint">{fmtN(daily?.selectedDay?.totals?.bills)} bills · {fmtN(daily?.selectedDay?.totals?.pieces)} pieces · avg <span title={fmtRsFull(daily?.selectedDay?.totals?.avgTicket)}>{fmtRs(daily?.selectedDay?.totals?.avgTicket)}</span></p>
                                                            <span className="sales-kpi-icon" aria-hidden><IconReports /></span>
</article>
                            <article className="kpi-card" style={{ borderLeft: '3px solid var(--text-muted)' }}>
                                <div className="label">{prevLabel}</div>
                                <div className="value" title={fmtRsFull(daily?.previousDay?.totals?.value)}>
                                    {fmtRs(daily?.previousDay?.totals?.value)}
                                </div>
                                <p className="hint">{fmtN(daily?.previousDay?.totals?.bills)} bills · {fmtN(daily?.previousDay?.totals?.pieces)} pieces · avg <span title={fmtRsFull(daily?.previousDay?.totals?.avgTicket)}>{fmtRs(daily?.previousDay?.totals?.avgTicket)}</span></p>
                                                            <span className="sales-kpi-icon" aria-hidden><IconClock /></span>
</article>
                        </div>
                    );
                })()}

                <AsyncContentRegion
                    busy={busyDaily}
                    ready={!!daily}
                    minHeight={320}
                    skeleton={<CardGridSkeleton cards={4} />}
                >
                {daily && (
                    <>
                        {/* Compact showroom cards — category-scoped, so main-cat
                            mix is meaningless. Show pieces / bills / avg ticket instead. */}
                        <div className="sales-daily-cards">
                            {(daily.rows || []).map((r) => (
                                <article className="sales-daily-card" key={r.key || r.code || r.name || `row-${r.branchId ?? ''}`}>
                                    <div className="sales-daily-card-top">
                                        <button type="button" onClick={() => openBranchDetail(r.code)}>
                                            {r.code || r.name}
                                        </button>
                                        <GrowthPill pct={r.growth} size={12} />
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
                            {!daily.rows?.length && <div className="empty">No showroom sales for this date.</div>}
                        </div>

                    </>
                )}
                </AsyncContentRegion>
            </section>

            {/* 13-MONTH TREND for this category — chart + summary + toggle + expandable month rows. */}
            <section className="rise d3 panel" style={{ marginBottom: 'var(--section-gap)' }}>
                <div className="panel-head sales-trend-head">
                    <h3>Monthly Cadence (13 months) — {meta.label}</h3>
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
                </div>

                {busy && !range && (
                    <CardGridSkeleton cards={6} />
                )}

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
                    <div className="empty">No monthly trend data.</div>
                )}
            </section>

            {/* SHOWROOM 13-month cadence (cat-scoped) — expandable rows, per-showroom mini chart. */}
            <section className="rise d3 panel" style={{ marginBottom: 'var(--section-gap)' }}>
                <div className="panel-head sales-trend-head">
                    <div className="sales-trend-head__row">
                        <h3>Showroom Cadence (last 13 months) — {meta.label}</h3>
                        {allowExport && grid?.rows?.length > 0 && (
                            <AppButton
                                variant="secondary"
                                size="sm"
                                onClick={() => exportSection('branchesGrid')}
                                icon={<IconDownload size={13}/>}
                            >
                                Download CSV
                            </AppButton>
                        )}
                    </div>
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
                </div>

                {busy && !grid && (
                    <CardGridSkeleton cards={6} />
                )}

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
                    <div className="empty">No showroom data.</div>
                )}
            </section>

            {/* Karat profile (when present) — grid of mini-cards. */}
            {range?.karats?.length > 0 && (
                <section className="rise d3 panel" style={{ marginBottom: 'var(--section-gap)' }}>
                    <div className="panel-head">
                        <h3>Karat / Material Profile</h3>
                        <p>Sales by raw material grade (22 KT, 18 KT, etc.).</p>
                    </div>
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
                </section>
            )}

            {/* RSO Leaderboard — clickable rows */}
            <PaginatedSection
                title={`RSO Pulse — ${meta.label}`}
                desc="Per-RSO leaderboard scoped to this category. Click a row for the 13-month profile."
                data={rs} busy={busyRs}
                page={rsPage} setPage={handleListPage('rsos', setRsPage)}
                setPerPage={setRsPerPage}
                q={rsQ} setQ={setRsQ}
                debouncedQ={rsDQ}
                sortBy={rsSortBy} setSortBy={setRsSortBy}
                onReload={() => loadList('rsos', rsPage)}
                onExport={() => exportSection('rsos')}
                exportBusy={busyExport === 'rsos'}
                allowExport={allowExport}
                groupLabel="RSO"
                onRowClick={(row) => openRsoDetail(row.name)}
                rowClickableWhen={(row) => row.name && row.name !== '(UNASSIGNED)'}
                showCurrentBranch
            />

            {/* Vendor leaderboard */}
            <PaginatedSection
                title={`Vendor Pulse — ${meta.label}`}
                desc="Per-vendor sales in this category — whose stock moves fastest."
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

            {/* Products (CAT) */}
            <PaginatedSection
                title={`Product Pulse — ${meta.label}`}
                desc="Best-selling product types in this category."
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

            {/* Tag-level drill-down */}
            <section className="rise d3 panel" style={{ marginBottom: 'var(--section-gap)' }}>
                <div className="panel-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
                    <div>
                        <h3>Tag-level Sales Drill-down</h3>
                        <p>Every line item — bill, tag, RSO, vendor, prices.</p>
                    </div>
                    <button className="btn btn-ghost" onClick={() => setShowTx((s) => !s)}
                            style={{ padding: 'var(--space-2) var(--space-4)', fontSize: 'var(--fs-label)' }}>
                        {showTx ? 'Hide table' : 'Show table'}
                    </button>
                </div>
                {showTx && (
                    <>
                        <div className="report-controls" style={{ marginBottom: 'var(--space-3)', alignItems: 'flex-end' }}>
                            <label className="date-field" style={{ flex: 2, minWidth: 220 }}>
                                <span>Search</span>
                                <div className="search-control">
                                    <input type="text" placeholder="Tag, invoice, RSO, vendor..."
                                           value={txQ} onChange={(e) => setTxQ(e.target.value)} />
                                    <span><IconSearch size={14}/></span>
                                </div>
                            </label>
                            <button className="btn btn-ghost" onClick={() => loadTx(txPage)} disabled={busyTx}
                                    style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--fs-label)' }}>
                                <IconRotate size={13}/> {busyTx ? 'Loading…' : 'Reload'}
                            </button>
                            {allowExport && (
                                <button className="btn-download" onClick={() => exportSection('transactions')}
                                        disabled={busyExport === 'transactions'}>
                                    <IconDownload size={13}/> {busyExport === 'transactions' ? 'Exporting…' : 'Download CSV'}
                                </button>
                            )}
                        </div>
                        {tx && (
                            <div className="result-meta" style={{ marginBottom: 'var(--space-2)' }}>
                                <span><strong>{fmtN(tx.total)}</strong> sale rows</span>
                                {txDQ && <span>matching "{txDQ}"</span>}
                                <span>Showing {tx.rows?.length || 0} on this page</span>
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
                                <div className="empty">No rows.</div>
                            )}

                            {tx && tx.total > 0 && (
                                <div style={{ marginTop: 'var(--space-3)' }}>
                                    <AppPagination
                                        currentPage={tx.page}
                                        totalPages={tx.pages}
                                        totalItems={tx.total}
                                        pageSize={tx.perPage}
                                        onPageChange={handleTxPage}
                                        onPageSizeChange={(v) => { setTxPage(1); setTxPerPage(v); }}
                                    />
                                </div>
                            )}
                        </AsyncContentRegion>
                    </>
                )}
            </section>
        </div>
    );
};

/* ─── Reusable paginated leaderboard section ──────────────────────────── */
const PaginatedSection = ({
    title, desc, data, busy, page, setPage, setPerPage, q, setQ, debouncedQ,
    sortBy, setSortBy, onReload, onExport, exportBusy, allowExport, groupLabel,
    onRowClick, rowClickableWhen,
    showCurrentBranch = false,
}) => (
    <section className="rise d3 panel" style={{ marginBottom: 'var(--section-gap)' }}>
        <div className="panel-head">
            <h3>{title}</h3>
            <p>{desc}</p>
        </div>
        <div className="report-controls" style={{ marginBottom: 'var(--space-3)', alignItems: 'flex-end' }}>
            <SalesSortControl value={sortBy} onChange={setSortBy} />
            <div className="sales-toolbar-search">
                <AppInput
                    placeholder={`Search ${groupLabel}...`}
                    value={q}
                    onChange={setQ}
                    prefix={<IconSearch size={14}/>}
                    aria-label={`Search ${groupLabel}`}
                />
            </div>
            <button className="btn btn-ghost" onClick={onReload} disabled={busy}
                    style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--fs-label)' }}>
                <IconRotate size={13}/> {busy ? 'Loading…' : 'Reload'}
            </button>
            {allowExport && (
                <button className="btn-download" onClick={onExport} disabled={exportBusy}>
                    <IconDownload size={13}/> {exportBusy ? 'Exporting…' : 'Download CSV'}
                </button>
            )}
        </div>
        {data && (
            <div className="result-meta" style={{ marginBottom: 'var(--space-2)' }}>
                <span><strong>{fmtN(data.total)}</strong> {groupLabel.toLowerCase()}s</span>
                {debouncedQ && <span>matching "{debouncedQ}"</span>}
                <span>Showing {data.rows?.length || 0} on this page</span>
            </div>
        )}
        <AsyncContentRegion
            busy={busy}
            ready={!!data}
            minHeight={360}
            skeleton={<CardGridSkeleton cards={10} />}
        >
            {data && (data.rows || []).length > 0 && (
                <motion.div
                    className="sales-daily-rows"
                    role="list"
                    initial="hidden"
                    animate="show"
                    variants={DAILY_LIST_VARIANTS}
                >
                    {(data.rows || []).map((r, i) => {
                        const clickable = onRowClick && (rowClickableWhen ? rowClickableWhen(r) : true);
                        const name = r.name || '(UNASSIGNED)';
                        const badge = String(name).trim().split(/\s+/)[0].slice(0, 3).toUpperCase() || groupLabel.slice(0, 3).toUpperCase();
                        const branchSub = showCurrentBranch && r.currentBranch?.code
                            ? `${r.currentBranch.code}`
                            : '';
                        return (
                            <SalesEntityRow
                                key={`${name}-${i}`}
                                row={r}
                                onClick={clickable ? () => onRowClick(r) : undefined}
                                badge={badge}
                                title={name}
                                subtitle={branchSub ? `${branchSub} · ${Number(r.pct || 0).toFixed(1)}% share` : `${Number(r.pct || 0).toFixed(1)}% share`}
                                showCategoryGrid={false}
                            />
                        );
                    })}
                </motion.div>
            )}

            {data && (!data.rows || data.rows.length === 0) && (
                <div className="empty">No data.</div>
            )}

            {data && data.total > 0 && (
                <div style={{ marginTop: 'var(--space-3)' }}>
                    <AppPagination
                        currentPage={data.page}
                        totalPages={data.pages}
                        totalItems={data.total}
                        pageSize={data.perPage}
                        onPageChange={setPage}
                        onPageSizeChange={setPerPage ? (v) => { setPage(1); setPerPage(v); } : undefined}
                    />
                </div>
            )}
        </AsyncContentRegion>
    </section>
);

export default SalesCategory;
