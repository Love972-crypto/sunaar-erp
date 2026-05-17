import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { stockApi } from '../../api/stock.js';
import {
    IconRing, IconGem, IconCircle, IconBox, IconLayers,
    IconSearch, IconRotate, IconDownload,
} from '../../components/ui/Icons.jsx';
import { Pagination } from '../../components/ui/Pagination.jsx';
import { DateDisplayField } from '../../components/ui/DateDisplayField.jsx';
import { StockDrilldownModal } from '../../components/stock/StockDrilldownModal.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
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

const fmtCellValue = (v) => {
    if (v === null || v === undefined) return '-';
    if (v instanceof Date) return prettyDate(v);
    if (typeof v === 'object') return JSON.stringify(v);
    if (typeof v === 'number') return v.toLocaleString('en-IN', { maximumFractionDigits: 2 });
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) {
        const d = new Date(v); if (!isNaN(d)) return prettyDate(d);
    }
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return prettyDate(v);
    return String(v);
};

const isNumericColumn = (rows, col) => {
    for (let i = 0; i < Math.min(rows.length, 20); i++) {
        const v = rows[i]?.[col];
        if (v === null || v === undefined || v === '') continue;
        if (typeof v !== 'number') return false;
    }
    return true;
};

const META = {
    'gold-plain': { label: 'Gold Plain',  icon: IconRing,   desc: 'Plain gold ornaments — chains, bangles, kadas, plain rings.' },
    'diamond':    { label: 'Diamond',     icon: IconGem,    desc: 'Diamond-set items across every branch.' },
    'pjws':       { label: 'PJWS',        icon: IconCircle, desc: 'Precious Jewel With Stone — coloured-stone fine jewellery.' },
    'other':      { label: 'Other Stock', icon: IconBox,    desc: 'Items not classified under the three buckets above.' },
};

/* ─── Age donut: SVG with three stacked arcs.
 *    Proportions + headline % are WEIGHT-based (carat for diamond, grams
 *    for everything else). Pieces shown as supplementary detail. */
const AgeDonut = ({ age, unit }) => {
    const total = (age.fresh.weight || 0) + (age.aging.weight || 0) + (age.dead.weight || 0);
    if (total <= 0) {
        return <div className="donut-empty">No stock to chart.</div>;
    }
    const r = 70, c = 80, circ = 2 * Math.PI * r;
    const freshFr = age.fresh.weight / total;
    const agingFr = age.aging.weight / total;
    const deadFr  = age.dead.weight  / total;
    let offset = 0;
    const arc = (fr, color, key) => {
        const len = circ * fr;
        const dash = `${len} ${circ - len}`;
        const off = -offset;
        offset += len;
        return (
            <circle key={key} cx={c} cy={c} r={r} fill="none"
                    stroke={color} strokeWidth="18"
                    strokeDasharray={dash} strokeDashoffset={off}
                    transform={`rotate(-90 ${c} ${c})`} />
        );
    };
    return (
        <div className="donut-wrap">
            <svg viewBox="0 0 160 160" className="donut">
                {arc(freshFr, '#16a34a', 'fresh')}
                {arc(agingFr, '#f59e0b', 'aging')}
                {arc(deadFr,  '#dc2626', 'dead')}
                <text x={c} y={c - 4}  textAnchor="middle" className="donut-num">{fmtN(total, 1)}</text>
                <text x={c} y={c + 14} textAnchor="middle" className="donut-unit">{unit} total</text>
            </svg>
            <div className="donut-legend">
                <div className="dl-row"><span className="dot is-fresh"/>Fresh &lt; 90 d
                    <strong>{age.fresh.pct}%</strong> <em>{fmtN(age.fresh.weight, 1)} {unit} &middot; {fmtN(age.fresh.pieces, 0)} pcs</em></div>
                <div className="dl-row"><span className="dot is-aging"/>Aging 90-180 d
                    <strong>{age.aging.pct}%</strong> <em>{fmtN(age.aging.weight, 1)} {unit} &middot; {fmtN(age.aging.pieces, 0)} pcs</em></div>
                <div className="dl-row"><span className="dot is-dead"/>Dead &gt; 180 d
                    <strong>{age.dead.pct}%</strong> <em>{fmtN(age.dead.weight, 1)} {unit} &middot; {fmtN(age.dead.pieces, 0)} pcs</em></div>
            </div>
        </div>
    );
};

/* ─── Horizontal bar (single row) ────────────────────────────── */
const BarRow = ({ label, sub, pct, weight, unit, dead, deadPct, onDrilldown }) => (
    <div className="bar-row">
        <div className="bar-label">
            <span className="bl-name">{label}</span>
            {sub && <span className="bl-sub">{sub}</span>}
        </div>
        <div className="bar-track">
            <div className="bar-fill" style={{ width: `${Math.min(100, pct)}%` }} />
            {deadPct > 0 && (
                <div className="bar-dead" style={{ width: `${Math.min(100, deadPct * pct / 100)}%` }}
                     title={`Dead: ${deadPct}%`} />
            )}
        </div>
        <div className="bar-stats">
            {onDrilldown ? (
                <button type="button" className="stock-metric-link stock-metric-link-bar" onClick={onDrilldown}>
                    <strong>{fmtN(weight, 1)}</strong> {unit}
                </button>
            ) : (
                <><strong>{fmtN(weight, 1)}</strong> {unit}</>
            )}
            <span className="bar-pct">{pct}%</span>
            {dead > 0 && <span className="bar-dead-pct" title="Dead stock %">⚠ {deadPct}%</span>}
        </div>
    </div>
);

export const StockCategory = () => {
    const { cat } = useParams();
    const { user } = useAuth();
    const meta = META[cat] || { label: cat, icon: IconLayers, desc: '' };
    const Icon = meta.icon;
    const allowExport = canExportStock(user);

    const [date, setDate]         = useState(todayYMD());
    const [q, setQ]               = useState('');
    const [debouncedQ, setDQ]     = useState('');
    const [insights, setInsights] = useState(null);
    const [data, setData]         = useState(null);
    const [busyTbl, setBusyTbl]   = useState(false);
    const [busyIns, setBusyIns]   = useState(false);
    const [page, setPage]         = useState(1);
    const [perPage, setPerPage]   = useState(PAGE_SIZE);
    const [showTags, setShowTags] = useState(false);
    const [drill, setDrill]       = useState(null);

    /* Dead stock list state (paginated, searchable, sort-toggleable) */
    const [dead, setDead]               = useState(null);
    const [deadPage, setDeadPage]       = useState(1);
    const [deadPerPage, setDeadPerPage] = useState(PAGE_SIZE);
    const [deadQ, setDeadQ]             = useState('');
    const [deadDebouncedQ, setDeadDQ]   = useState('');
    const [deadSortBy, setDeadSortBy]   = useState('age');   // 'age' | 'age_ho'
    const [busyDead, setBusyDead]       = useState(false);

    /* Vendor list state */
    const [ven, setVen]                 = useState(null);
    const [venPage, setVenPage]         = useState(1);
    const [venPerPage, setVenPerPage]   = useState(PAGE_SIZE);
    const [venQ, setVenQ]               = useState('');
    const [venDebouncedQ, setVenDQ]     = useState('');
    const [venSortBy, setVenSortBy]     = useState('weight'); // 'weight' | 'age' | 'age_ho'
    const [busyVen, setBusyVen]         = useState(false);

    /* Showroom list state */
    const [sh, setSh]                   = useState(null);
    const [shPage, setShPage]           = useState(1);
    const [shPerPage, setShPerPage]     = useState(PAGE_SIZE);
    const [shQ, setShQ]                 = useState('');
    const [shDebouncedQ, setShDQ]       = useState('');
    const [shSortBy, setShSortBy]       = useState('weight');
    const [busySh, setBusySh]           = useState(false);

    /* Karat profile state (small aggregate, no pagination) */
    const [karat, setKarat]             = useState(null);
    const [busyKarat, setBusyKarat]     = useState(false);

    /* Size list state */
    const [sz, setSz]                   = useState(null);
    const [szPage, setSzPage]           = useState(1);
    const [szPerPage, setSzPerPage]     = useState(PAGE_SIZE);
    const [szQ, setSzQ]                 = useState('');
    const [szDebouncedQ, setSzDQ]       = useState('');
    const [szSortBy, setSzSortBy]       = useState('weight');
    const [busySz, setBusySz]           = useState(false);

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
        try {
            const res = await stockApi.insights(cat, date);
            setInsights(res);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load insights.'));
        } finally { setBusyIns(false); }
    };

    const loadTable = async (nextPage = page) => {
        setBusyTbl(true);
        try {
            const res = await stockApi.byCategory(cat, {
                date, q: debouncedQ, page: nextPage, perPage,
            });
            setData(res);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load stock.'));
        } finally { setBusyTbl(false); }
    };

    const loadDead = async (nextPage = deadPage) => {
        setBusyDead(true);
        try {
            const res = await stockApi.deadStock(cat, {
                date, page: nextPage, perPage: deadPerPage,
                q: deadDebouncedQ, sortBy: deadSortBy,
            });
            setDead(res);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load dead stock.'));
        } finally { setBusyDead(false); }
    };

    const loadVen = async (nextPage = venPage) => {
        setBusyVen(true);
        try {
            const res = await stockApi.vendors(cat, {
                date, page: nextPage, perPage: venPerPage,
                q: venDebouncedQ, sortBy: venSortBy,
            });
            setVen(res);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load vendors.'));
        } finally { setBusyVen(false); }
    };

    const loadSh = async (nextPage = shPage) => {
        setBusySh(true);
        try {
            const res = await stockApi.showrooms(cat, {
                date, page: nextPage, perPage: shPerPage,
                q: shDebouncedQ, sortBy: shSortBy,
            });
            setSh(res);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load showrooms.'));
        } finally { setBusySh(false); }
    };

    const loadKarat = async () => {
        setBusyKarat(true);
        try {
            const res = await stockApi.karats(cat, date);
            setKarat(res);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load karat profile.'));
        } finally { setBusyKarat(false); }
    };

    const loadSz = async (nextPage = szPage) => {
        setBusySz(true);
        try {
            const res = await stockApi.products(cat, {
                date, page: nextPage, perPage: szPerPage,
                q: szDebouncedQ, sortBy: szSortBy,
            });
            setSz(res);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load product analysis.'));
        } finally { setBusySz(false); }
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

    /* Insights reload when date / category changes. */
    useEffect(() => {
        loadInsights();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cat, date]);

    /* Dead stock list — reload on category/date/search/sort change. */
    useEffect(() => {
        setDeadPage(1);
        loadDead(1);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cat, date, deadDebouncedQ, deadSortBy, deadPerPage]);

    /* Vendor list reload */
    useEffect(() => {
        setVenPage(1);
        loadVen(1);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cat, date, venDebouncedQ, venSortBy, venPerPage]);

    /* Showroom list reload */
    useEffect(() => {
        setShPage(1);
        loadSh(1);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cat, date, shDebouncedQ, shSortBy, shPerPage]);

    /* Pagination reloads (page > 1) for each section */
    useEffect(() => { if (deadPage > 1) loadDead(deadPage);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [deadPage]);
    useEffect(() => { if (venPage  > 1) loadVen(venPage);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [venPage]);
    useEffect(() => { if (shPage   > 1) loadSh(shPage);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [shPage]);

    /* Karat profile reload */
    useEffect(() => {
        loadKarat();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cat, date]);

    /* Size list reload */
    useEffect(() => {
        setSzPage(1);
        loadSz(1);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cat, date, szDebouncedQ, szSortBy, szPerPage]);
    useEffect(() => { if (szPage   > 1) loadSz(szPage);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [szPage]);

    /* Tag table loads only when user opens the drill-down. */
    useEffect(() => {
        if (!showTags) return;
        setPage(1);
        loadTable(1);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [showTags, cat, date, debouncedQ, perPage]);

    const unit = insights?.unit || (cat === 'diamond' ? 'ct' : 'g');

    const openStockDrill = ({ title, subtitle, filters = {} }) => {
        setDrill({ title, subtitle, filters });
    };

    /* Helper to show the right age value based on toggle. */
    const ageOf = (sortBy, v) => sortBy === 'age_ho' ? (v.avgAgeHo || 0) : (v.avgAge || 0);

    /* ─── CSV download handlers (all roles except 'user') ────────── */
    const [busyExport, setBusyExport] = useState(null);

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
                    { key: 'name',        label: 'Vendor' },
                    { key: 'pieces',      label: 'Pieces',                 format: fmt0 },
                    { key: 'weight',      label: `Weight (${unit})`,       format: fmt2 },
                    { key: 'pct',         label: 'Share %',                format: fmt1 },
                    { key: 'deadWeight',  label: `Dead weight (${unit})`,  format: fmt2 },
                    { key: 'deadPieces',  label: 'Dead pieces',            format: fmt0 },
                    { key: 'deadPct',     label: 'Dead %',                 format: fmt1 },
                    { key: 'avgAge',      label: 'Avg age (showroom, d)',  format: fmt0 },
                    { key: 'avgAgeHo',    label: 'Avg age (HO, d)',        format: fmt0 },
                ];
                fname = `vendors-${cat}-${date}.csv`;
            } else if (kind === 'showrooms') {
                const all = await fetchAllPages(
                    (args) => stockApi.showrooms(cat, args),
                    { date, q: shDebouncedQ, sortBy: shSortBy },
                );
                rows = all.rows;
                cols = [
                    { key: 'code',        label: 'Code' },
                    { key: 'name',        label: 'Showroom' },
                    { key: 'pieces',      label: 'Pieces',                 format: fmt0 },
                    { key: 'weight',      label: `Weight (${unit})`,       format: fmt2 },
                    { key: 'pct',         label: 'Share %',                format: fmt1 },
                    { key: 'freshPct',    label: 'Fresh %',                format: fmt1 },
                    { key: 'agingPct',    label: 'Aging %',                format: fmt1 },
                    { key: 'deadPct',     label: 'Dead %',                 format: fmt1 },
                    { key: 'avgAge',      label: 'Avg age (showroom, d)',  format: fmt0 },
                    { key: 'avgAgeHo',    label: 'Avg age (HO, d)',        format: fmt0 },
                ];
                fname = `showrooms-${cat}-${date}.csv`;
            } else if (kind === 'tags') {
                /* Loops every page to capture full snapshot — no row limit. */
                const all = await fetchAllPages(
                    (args) => stockApi.byCategory(cat, args),
                    { date, q: debouncedQ },
                    { perPage: 5000 },
                );
                rows = all.rows;
                /* Dynamic columns: Tag + Branch first, then every SP column. */
                cols = [
                    { key: '_tag_id',      label: 'Tag' },
                    { key: '_branch_code', label: 'Branch' },
                    ...((all.columns || []).map((c) => ({
                        key: c, label: c,
                        format: (v) => (v === null || v === undefined) ? ''
                            : typeof v === 'number' ? String(v) : String(v),
                    }))),
                ];
                fname = `tags-${cat}-${date}.csv`;
            } else if (kind === 'karat') {
                const all = await stockApi.karats(cat, date);
                rows = all.rows;
                cols = [
                    { key: 'karat',       label: 'Karat / Purity' },
                    { key: 'pieces',      label: 'Pieces',                 format: fmt0 },
                    { key: 'weight',      label: `Weight (${unit})`,       format: fmt2 },
                    { key: 'pct',         label: 'Share %',                format: fmt1 },
                    { key: 'deadWeight',  label: `Dead weight (${unit})`,  format: fmt2 },
                    { key: 'deadPieces',  label: 'Dead pieces',            format: fmt0 },
                    { key: 'deadPct',     label: 'Dead %',                 format: fmt1 },
                    { key: 'avgAge',      label: 'Avg age (d)',            format: fmt0 },
                ];
                fname = `karats-${cat}-${date}.csv`;
            } else if (kind === 'products') {
                const all = await fetchAllPages(
                    (args) => stockApi.products(cat, args),
                    { date, q: szDebouncedQ, sortBy: szSortBy },
                );
                rows = all.rows;
                cols = [
                    { key: 'product',     label: 'Product' },
                    { key: 'pieces',      label: 'Pieces',                 format: fmt0 },
                    { key: 'weight',      label: `Weight (${unit})`,       format: fmt2 },
                    { key: 'pct',         label: 'Share %',                format: fmt1 },
                    { key: 'freshWeight', label: `Fresh weight (${unit})`, format: fmt2 },
                    { key: 'agingWeight', label: `Aging weight (${unit})`, format: fmt2 },
                    { key: 'deadWeight',  label: `Dead weight (${unit})`,  format: fmt2 },
                    { key: 'freshPct',    label: 'Fresh %',                format: fmt1 },
                    { key: 'agingPct',    label: 'Aging %',                format: fmt1 },
                    { key: 'deadPct',     label: 'Dead %',                 format: fmt1 },
                    { key: 'avgAge',      label: 'Avg age (showroom, d)',  format: fmt0 },
                    { key: 'avgAgeHo',    label: 'Avg age (HO, d)',        format: fmt0 },
                ];
                fname = `products-${cat}-${date}.csv`;
            } else if (kind === 'dead') {
                /* Loops every page to capture full dead-stock list (can be 10K+ rows). */
                const all = await fetchAllPages(
                    (args) => stockApi.deadStock(cat, args),
                    { date, q: deadDebouncedQ, sortBy: deadSortBy },
                );
                rows = all.rows;
                cols = [
                    { key: 'tagId',     label: 'Tag' },
                    { key: 'branch',    label: 'Showroom' },
                    { key: 'vendor',    label: 'Vendor' },
                    { key: 'product',   label: 'Product' },
                    { key: 'mfgType',   label: 'MFG type' },
                    { key: 'weight',    label: unit === 'ct' ? 'Carat' : 'Weight (g)', format: fmt2 },
                    { key: 'ageDays',   label: 'Age in showroom (d)', format: fmt0 },
                    { key: 'ageHoDays', label: 'Age in HO (d)',        format: fmt0 },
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

    return (
        <div className="page stock-category-page">
            <section className="greet rise d1">
                <div className="label"><Icon size={11}/> &nbsp;Stock - {meta.label}</div>
                <h1 className="name">{meta.label} Dashboard</h1>
                <p className="tag">{meta.desc}</p>
            </section>

            {/* Date control — flat row (same style as Stock Overview top bar) */}
            <section className="rise d2 stock-snapshot-controls" style={{ marginBottom: 18 }}>
                <DateDisplayField label="Snapshot date" value={date} onChange={setDate} className="stock-date-field" />
                <button className="btn btn-ghost" onClick={loadInsights} disabled={busyIns}
                        style={{ padding: '11px 16px', fontSize: 11 }}>
                    <IconRotate size={13}/> {busyIns ? 'Loading…' : 'Reload'}
                </button>
            </section>

            {/* Alerts */}
            {insights?.alerts?.length > 0 && (
                <section className="rise d2 insights-alerts" style={{ marginBottom: 18 }}>
                    {insights.alerts.map((a, i) => (
                        <div key={i} className={`alert-pill is-${a.level}`}>
                            <span className="alert-dot" />
                            <span>{a.message}</span>
                        </div>
                    ))}
                </section>
            )}

            {/* HERO KPI strip */}
            <section className="kpi-grid rise d2" style={{ marginBottom: 18 }}>
                <article className="kpi-card">
                    <div className="label">Total {unit === 'ct' ? 'carat' : 'weight'}</div>
                    <button
                        type="button"
                        className="value stock-metric-link stock-metric-link-kpi"
                        onClick={() => openStockDrill({
                            title: `${meta.label} total stock`,
                            subtitle: `All tag-level stock for ${prettyDate(date)}.`,
                        })}
                    >
                        {fmtN(insights?.totals?.weight, 1)}
                    </button>
                    <p className="hint">{unit === 'ct' ? 'ct' : 'g'} across all branches</p>
                </article>
                <article className="kpi-card">
                    <div className="label">Total pieces</div>
                    <button
                        type="button"
                        className="value stock-metric-link stock-metric-link-kpi"
                        onClick={() => openStockDrill({
                            title: `${meta.label} total pieces`,
                            subtitle: `All tag-level stock for ${prettyDate(date)}.`,
                        })}
                    >
                        {fmtN(insights?.totals?.pieces, 0)}
                    </button>
                    <p className="hint">Tags counted on {prettyDate(date)}</p>
                </article>
                <article className="kpi-card">
                    <div className="label">Showrooms</div>
                    <div className="value">{fmtN(insights?.totals?.branches, 0)}</div>
                    <p className="hint">Branches contributing</p>
                </article>
                <article className="kpi-card">
                    <div className="label">Vendors</div>
                    <div className="value">{fmtN(insights?.totals?.vendors, 0)}</div>
                    <p className="hint">Distinct manufacturers</p>
                </article>
                <article className={`kpi-card ${(insights?.age?.dead?.pct || 0) > 15 ? 'is-critical' : (insights?.age?.dead?.pct || 0) > 8 ? 'is-warn' : ''}`}>
                    <div className="label">Dead stock</div>
                    <div className="value">{insights?.age?.dead?.pct || 0}%</div>
                    <p className="hint">{fmtN(insights?.age?.dead?.weight, 1)} {unit} &middot; {fmtN(insights?.age?.dead?.pieces, 0)} pcs &gt; 180 d</p>
                </article>
                <article className="kpi-card">
                    <div className="label">Avg age</div>
                    <div className="value">{fmtN(insights?.totals?.avgAge, 0)}<span style={{ fontSize: 13, marginLeft: 4 }}>d</span></div>
                    <p className="hint">HO→Showroom transit: {fmtN(insights?.totals?.avgTransit, 0)} d</p>
                </article>
            </section>

            {/* AGE BUCKETS — donut */}
            <section className="rise d3 panel" style={{ marginBottom: 18 }}>
                <div className="panel-head">
                    <h3>Inventory Age Profile</h3>
                    <p>Stock health by days in showroom. Industry healthy &lt; 10% dead.</p>
                </div>
                {insights && <AgeDonut age={insights.age} unit={unit} />}
            </section>

            {/* KARAT (PURITY) PROFILE */}
            <section className="rise d3 panel" style={{ marginBottom: 18 }}>
                <div className="panel-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
                    <div>
                        <h3>Karat / Purity Profile</h3>
                        <p>How stock is distributed across purity grades (22kt, 18kt, etc.).</p>
                    </div>
                    {allowExport && (
                        <button className="btn-download" onClick={() => exportSection('karat')}
                                disabled={busyExport === 'karat'}>
                            <IconDownload size={13}/> {busyExport === 'karat' ? 'Exporting…' : 'Download CSV'}
                        </button>
                    )}
                </div>
                {busyKarat && <div className="empty">Loading karat profile…</div>}
                {!busyKarat && karat && karat.rows.length === 0 && (
                    <div className="empty">No karat data for this snapshot.</div>
                )}
                {!busyKarat && karat && karat.rows.length > 0 && (
                    <div className="bar-list">
                        {karat.rows.map((r) => (
                            <BarRow key={r.karat}
                                    label={r.karat}
                                    sub={`${fmtN(r.pieces, 0)} pieces • avg ${fmtN(r.avgAge, 0)} d`}
                                    pct={r.pct}
                                    weight={r.weight}
                                    unit={unit}
                                    dead={r.deadWeight}
                                    deadPct={r.deadPct}
                                    onDrilldown={() => openStockDrill({
                                        title: `${meta.label} - ${r.karat}`,
                                        subtitle: `Tag-level stock for purity ${r.karat}.`,
                                        filters: { karat: r.karat },
                                    })} />
                        ))}
                    </div>
                )}
            </section>

            {/* SIZE ANALYSIS */}
            <section className="rise d3 panel" style={{ marginBottom: 18 }}>
                <div className="panel-head">
                    <h3>Product Analysis</h3>
                    <p>Stock breakdown by product type ({unit}-based) — which products move and which are dead.</p>
                </div>

                <div className="report-controls" style={{ marginBottom: 12, alignItems: 'flex-end' }}>
                    <div className="ds-sort">
                        <span className="ds-sort-label">Sort by</span>
                        <div className="seg-toggle">
                            <button type="button"
                                    className={`seg-btn ${szSortBy === 'weight' ? 'is-on' : ''}`}
                                    onClick={() => setSzSortBy('weight')}>Weight</button>
                            <button type="button"
                                    className={`seg-btn ${szSortBy === 'dead' ? 'is-on' : ''}`}
                                    onClick={() => setSzSortBy('dead')}>Dead</button>
                            <button type="button"
                                    className={`seg-btn ${szSortBy === 'age' ? 'is-on' : ''}`}
                                    onClick={() => setSzSortBy('age')}>Age in Showroom</button>
                            <button type="button"
                                    className={`seg-btn ${szSortBy === 'age_ho' ? 'is-on' : ''}`}
                                    onClick={() => setSzSortBy('age_ho')}>Age in HO</button>
                        </div>
                    </div>
                    <label className="date-field" style={{ flex: 2, minWidth: 220 }}>
                        <span>Search product</span>
                        <div className="search-control">
                            <input type="text"
                                   placeholder="Product name..."
                                   value={szQ}
                                   onChange={(e) => setSzQ(e.target.value)} />
                            <span><IconSearch size={14}/></span>
                        </div>
                    </label>
                    <button className="btn btn-ghost" onClick={() => loadSz(szPage)} disabled={busySz}
                            style={{ padding: '11px 16px', fontSize: 11 }}>
                        <IconRotate size={13}/> {busySz ? 'Loading…' : 'Reload'}
                    </button>
                    {allowExport && (
                        <button className="btn-download" onClick={() => exportSection('products')}
                                disabled={busyExport === 'products'}>
                            <IconDownload size={13}/> {busyExport === 'products' ? 'Exporting…' : 'Download CSV'}
                        </button>
                    )}
                </div>

                {busySz && !sz && <div className="empty">Loading products…</div>}
                {sz && (
                    <>
                        <div className="result-meta" style={{ marginBottom: 8 }}>
                            <span><strong>{fmtN(sz.total, 0)}</strong> products</span>
                            {szDebouncedQ && <span>matching "{szDebouncedQ}"</span>}
                            <span>Showing {sz.rows.length} on this page</span>
                        </div>
                        <div className={`table-wrap ${busySz ? 'is-busy' : ''}`}>
                            <table className="data-table">
                                <thead>
                                    <tr>
                                        <th>Product</th>
                                        <th className="num">Pieces</th>
                                        <th className="num">Weight ({unit})</th>
                                        <th className="num">Share</th>
                                        <th className="num">Dead ({unit})</th>
                                        <th className="num">Dead %</th>
                                        <th className="num">Aging %</th>
                                        <th className="num">Fresh %</th>
                                        <th className="num">
                                            Avg {szSortBy === 'age_ho' ? 'HO age' : 'age'} (d)
                                        </th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {(sz.rows || []).map((r) => (
                                        <tr key={r.product}>
                                            <td><strong>{r.product}</strong></td>
                                            <td className="num">
                                                <button type="button"
                                                        className="stock-metric-link"
                                                        onClick={() => openStockDrill({
                                                            title: `${r.product} pieces`,
                                                            subtitle: `${meta.label} tag-level stock for ${r.product}.`,
                                                            filters: { product: r.product },
                                                        })}>
                                                    {fmtN(r.pieces, 0)}
                                                </button>
                                            </td>
                                            <td className="num">
                                                <button type="button"
                                                        className="stock-metric-link"
                                                        onClick={() => openStockDrill({
                                                            title: `${r.product} stock weight`,
                                                            subtitle: `${meta.label} tag-level stock for ${r.product}.`,
                                                            filters: { product: r.product },
                                                        })}>
                                                    {fmtN(r.weight, 2)}
                                                </button>
                                            </td>
                                            <td className="num">{r.pct}%</td>
                                            <td className="num">
                                                <button type="button"
                                                        className="stock-metric-link"
                                                        onClick={() => openStockDrill({
                                                            title: `${r.product} stock`,
                                                            subtitle: `${meta.label} tag-level stock for ${r.product}.`,
                                                            filters: { product: r.product },
                                                        })}>
                                                    {fmtN(r.deadWeight, 2)}
                                                </button>
                                            </td>
                                            <td className="num">
                                                <span className={`age-pill ${r.deadPct > 25 ? 'is-dead-bad' : r.deadPct > 12 ? 'is-aging' : 'is-fresh'}`}>{r.deadPct}%</span>
                                            </td>
                                            <td className="num"><span className="age-pill is-aging">{r.agingPct}%</span></td>
                                            <td className="num"><span className="age-pill is-fresh">{r.freshPct}%</span></td>
                                            <td className="num">{fmtN(ageOf(szSortBy, r), 0)}</td>
                                        </tr>
                                    ))}
                                    {(!sz.rows || sz.rows.length === 0) && (
                                        <tr><td colSpan="9" className="empty">No product data.</td></tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                        {sz.total > 0 && (
                            <Pagination
                                page={sz.page}
                                pages={sz.pages}
                                total={sz.total}
                                perPage={sz.perPage}
                                onPage={handleSizePage}
                                onPerPage={(v) => { setSzPage(1); setSzPerPage(v); }}
                            />
                        )}
                    </>
                )}
            </section>

            {/* VENDOR PERFORMANCE */}
            <section className="rise d3 panel" style={{ marginBottom: 18 }}>
                <div className="panel-head">
                    <h3>Vendor Performance</h3>
                    <p>All vendors with weight share, dead-stock %, and average age. Red marker = dead stock share.</p>
                </div>

                <div className="report-controls" style={{ marginBottom: 12, alignItems: 'flex-end' }}>
                    <div className="ds-sort">
                        <span className="ds-sort-label">Sort by</span>
                        <div className="seg-toggle">
                            <button type="button"
                                    className={`seg-btn ${venSortBy === 'weight' ? 'is-on' : ''}`}
                                    onClick={() => setVenSortBy('weight')}>Weight</button>
                            <button type="button"
                                    className={`seg-btn ${venSortBy === 'age' ? 'is-on' : ''}`}
                                    onClick={() => setVenSortBy('age')}>Age in Showroom</button>
                            <button type="button"
                                    className={`seg-btn ${venSortBy === 'age_ho' ? 'is-on' : ''}`}
                                    onClick={() => setVenSortBy('age_ho')}>Age in HO</button>
                        </div>
                    </div>
                    <label className="date-field" style={{ flex: 2, minWidth: 220 }}>
                        <span>Search vendor</span>
                        <div className="search-control">
                            <input type="text"
                                   placeholder="Vendor name..."
                                   value={venQ}
                                   onChange={(e) => setVenQ(e.target.value)} />
                            <span><IconSearch size={14}/></span>
                        </div>
                    </label>
                    <button className="btn btn-ghost" onClick={() => loadVen(venPage)} disabled={busyVen}
                            style={{ padding: '11px 16px', fontSize: 11 }}>
                        <IconRotate size={13}/> {busyVen ? 'Loading…' : 'Reload'}
                    </button>
                    {allowExport && (
                        <button className="btn-download" onClick={() => exportSection('vendors')}
                                disabled={busyExport === 'vendors'}>
                            <IconDownload size={13}/> {busyExport === 'vendors' ? 'Exporting…' : 'Download CSV'}
                        </button>
                    )}
                </div>

                {busyVen && (
                    <div className="running-card" style={{ margin: 0 }}>
                        <div className="running-head">
                            <div className="spinner" aria-hidden />
                            <div>
                                <div className="running-title">Loading vendors…</div>
                                <div className="running-sub">Sorted by {venSortBy === 'weight' ? 'weight' : venSortBy === 'age' ? 'showroom age' : 'HO age'}.</div>
                            </div>
                        </div>
                    </div>
                )}

                {!busyVen && ven && (
                    <>
                        <div className="result-meta" style={{ marginBottom: 8 }}>
                            <span><strong>{fmtN(ven.total, 0)}</strong> vendors</span>
                            {venDebouncedQ && <span>matching "{venDebouncedQ}"</span>}
                            <span>Showing {ven.rows.length} on this page</span>
                        </div>
                        {ven.rows.length === 0 && <div className="empty">No vendors found.</div>}
                        <div className="bar-list">
                            {ven.rows.map((v) => (
                                <BarRow key={v.name}
                                        label={v.name}
                                        sub={`${fmtN(v.pieces, 0)} pieces • avg ${fmtN(ageOf(venSortBy, v), 0)} d${venSortBy !== 'weight' ? ' (' + (venSortBy === 'age_ho' ? 'HO' : 'showroom') + ')' : ''}`}
                                        pct={v.pct}
                                        weight={v.weight}
                                        unit={unit}
                                        dead={v.deadWeight}
                                        deadPct={v.deadPct}
                                        onDrilldown={() => openStockDrill({
                                            title: `${v.name} stock`,
                                            subtitle: `${meta.label} tag-level stock for this vendor.`,
                                            filters: { vendor: v.name },
                                        })} />
                            ))}
                        </div>
                        {ven.total > 0 && (
                            <Pagination
                                page={ven.page}
                                pages={ven.pages}
                                total={ven.total}
                                perPage={ven.perPage}
                                onPage={handleVendorPage}
                                onPerPage={(v) => { setVenPage(1); setVenPerPage(v); }}
                            />
                        )}
                    </>
                )}
            </section>

            {/* SHOWROOM SCORECARD */}
            <section className="rise d3 panel" style={{ marginBottom: 18 }}>
                <div className="panel-head">
                    <h3>Showroom Scorecard</h3>
                    <p>Per-branch weight share, age mix, and HO→Showroom transit days.</p>
                </div>

                <div className="report-controls" style={{ marginBottom: 12, alignItems: 'flex-end' }}>
                    <div className="ds-sort">
                        <span className="ds-sort-label">Sort by</span>
                        <div className="seg-toggle">
                            <button type="button"
                                    className={`seg-btn ${shSortBy === 'weight' ? 'is-on' : ''}`}
                                    onClick={() => setShSortBy('weight')}>Weight</button>
                            <button type="button"
                                    className={`seg-btn ${shSortBy === 'age' ? 'is-on' : ''}`}
                                    onClick={() => setShSortBy('age')}>Age in Showroom</button>
                            <button type="button"
                                    className={`seg-btn ${shSortBy === 'age_ho' ? 'is-on' : ''}`}
                                    onClick={() => setShSortBy('age_ho')}>Age in HO</button>
                        </div>
                    </div>
                    <label className="date-field" style={{ flex: 2, minWidth: 220 }}>
                        <span>Search showroom</span>
                        <div className="search-control">
                            <input type="text"
                                   placeholder="Code or name..."
                                   value={shQ}
                                   onChange={(e) => setShQ(e.target.value)} />
                            <span><IconSearch size={14}/></span>
                        </div>
                    </label>
                    <button className="btn btn-ghost" onClick={() => loadSh(shPage)} disabled={busySh}
                            style={{ padding: '11px 16px', fontSize: 11 }}>
                        <IconRotate size={13}/> {busySh ? 'Loading…' : 'Reload'}
                    </button>
                    {allowExport && (
                        <button className="btn-download" onClick={() => exportSection('showrooms')}
                                disabled={busyExport === 'showrooms'}>
                            <IconDownload size={13}/> {busyExport === 'showrooms' ? 'Exporting…' : 'Download CSV'}
                        </button>
                    )}
                </div>

                {busySh && (
                    <div className="running-card" style={{ margin: 0 }}>
                        <div className="running-head">
                            <div className="spinner" aria-hidden />
                            <div>
                                <div className="running-title">Loading showrooms…</div>
                                <div className="running-sub">Sorted by {shSortBy === 'weight' ? 'weight' : shSortBy === 'age' ? 'showroom age' : 'HO age'}.</div>
                            </div>
                        </div>
                    </div>
                )}

                {!busySh && sh && (
                    <>
                        <div className="result-meta" style={{ marginBottom: 8 }}>
                            <span><strong>{fmtN(sh.total, 0)}</strong> showrooms</span>
                            {shDebouncedQ && <span>matching "{shDebouncedQ}"</span>}
                            <span>Showing {sh.rows.length} on this page</span>
                        </div>
                        <div className="table-wrap">
                            <table className="data-table">
                                <thead>
                                    <tr>
                                        <th>Showroom</th>
                                        <th className="num">Weight ({unit})</th>
                                        <th className="num">Share</th>
                                        <th className="num">Pieces</th>
                                        <th className="num">Fresh %</th>
                                        <th className="num">Aging %</th>
                                        <th className="num">Dead %</th>
                                        <th className="num">
                                            Avg {shSortBy === 'age_ho' ? 'HO age' : 'age'} (d)
                                        </th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {(sh.rows || []).map((b) => (
                                        <tr key={b.branchId || b.code}>
                                            <td><strong>{b.code}</strong>{b.name ? ` — ${b.name}` : ''}</td>
                                            <td className="num">
                                                <button type="button"
                                                        className="stock-metric-link"
                                                        onClick={() => openStockDrill({
                                                            title: `${b.code} ${meta.label} stock`,
                                                            subtitle: b.name || `Showroom ${b.code}`,
                                                            filters: { branchId: b.branchId, branchCode: b.code },
                                                        })}>
                                                    {fmtN(b.weight, 1)}
                                                </button>
                                            </td>
                                            <td className="num">{b.pct}%</td>
                                            <td className="num">
                                                <button type="button"
                                                        className="stock-metric-link"
                                                        onClick={() => openStockDrill({
                                                            title: `${b.code} ${meta.label} pieces`,
                                                            subtitle: b.name || `Showroom ${b.code}`,
                                                            filters: { branchId: b.branchId, branchCode: b.code },
                                                        })}>
                                                    {fmtN(b.pieces, 0)}
                                                </button>
                                            </td>
                                            <td className="num"><span className="age-pill is-fresh">{b.freshPct}%</span></td>
                                            <td className="num"><span className="age-pill is-aging">{b.agingPct}%</span></td>
                                            <td className="num">
                                                <span className={`age-pill ${b.deadPct > 25 ? 'is-dead-bad' : b.deadPct > 12 ? 'is-aging' : 'is-fresh'}`}>{b.deadPct}%</span>
                                            </td>
                                            <td className="num">{fmtN(ageOf(shSortBy, b), 0)}</td>
                                        </tr>
                                    ))}
                                    {(!sh.rows || sh.rows.length === 0) && (
                                        <tr><td colSpan="8" className="empty">No showrooms found.</td></tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                        {sh.total > 0 && (
                            <Pagination
                                page={sh.page}
                                pages={sh.pages}
                                total={sh.total}
                                perPage={sh.perPage}
                                onPage={handleShowroomPage}
                                onPerPage={(v) => { setShPage(1); setShPerPage(v); }}
                            />
                        )}
                    </>
                )}
            </section>

            {/* TOP DEAD STOCK ACTION LIST */}
            <section className="rise d3 panel" style={{ marginBottom: 18 }}>
                <div className="panel-head">
                    <h3>🔴 Dead Stock — Action List</h3>
                    <p>Tags &gt; 180 days. Consider vendor return, branch transfer, or promotion.</p>
                </div>

                {/* Sort toggle + Search */}
                <div className="report-controls" style={{ marginBottom: 12, alignItems: 'flex-end' }}>
                    <div className="ds-sort">
                        <span className="ds-sort-label">Sort by</span>
                        <div className="seg-toggle">
                            <button type="button"
                                    className={`seg-btn ${deadSortBy === 'age' ? 'is-on' : ''}`}
                                    onClick={() => setDeadSortBy('age')}>
                                Age in Showroom
                            </button>
                            <button type="button"
                                    className={`seg-btn ${deadSortBy === 'age_ho' ? 'is-on' : ''}`}
                                    onClick={() => setDeadSortBy('age_ho')}>
                                Age in HO
                            </button>
                        </div>
                    </div>
                    <label className="date-field" style={{ flex: 2, minWidth: 220 }}>
                        <span>Search</span>
                        <div className="search-control">
                            <input
                                type="text"
                                placeholder="Tag, vendor, product, showroom..."
                                value={deadQ}
                                onChange={(e) => setDeadQ(e.target.value)}
                            />
                            <span><IconSearch size={14}/></span>
                        </div>
                    </label>
                    <button className="btn btn-ghost" onClick={() => loadDead(deadPage)} disabled={busyDead}
                            style={{ padding: '11px 16px', fontSize: 11 }}>
                        <IconRotate size={13}/> {busyDead ? 'Loading…' : 'Reload'}
                    </button>
                    {allowExport && (
                        <button className="btn-download" onClick={() => exportSection('dead')}
                                disabled={busyExport === 'dead'}>
                            <IconDownload size={13}/> {busyExport === 'dead' ? 'Exporting…' : 'Download CSV'}
                        </button>
                    )}
                </div>

                {busyDead && (
                    <div className="running-card" style={{ margin: 0 }}>
                        <div className="running-head">
                            <div className="spinner" aria-hidden />
                            <div>
                                <div className="running-title">Loading dead stock…</div>
                                <div className="running-sub">Sorting by {deadSortBy === 'age' ? 'showroom age' : 'HO age'}.</div>
                            </div>
                        </div>
                    </div>
                )}

                {!busyDead && dead && (
                    <>
                        <div className="result-meta" style={{ marginBottom: 8 }}>
                            <span><strong>{fmtN(dead.total, 0)}</strong> dead stock tags</span>
                            {deadDebouncedQ && <span>matching "{deadDebouncedQ}"</span>}
                            <span>Sorted by {deadSortBy === 'age' ? 'days in showroom' : 'days at HO'}</span>
                        </div>
                        <div className="table-wrap">
                            <table className="data-table">
                                <thead>
                                    <tr>
                                        <th>Tag</th>
                                        <th>Showroom</th>
                                        <th>Vendor</th>
                                        <th>Product</th>
                                        <th>MFG Type</th>
                                        <th className="num">{unit === 'ct' ? 'Carat' : 'Weight'}</th>
                                        <th className="num">Age in Showroom (d)</th>
                                        <th className="num">Age in HO (d)</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {(dead.rows || []).map((t) => (
                                        <tr key={t.tagId}>
                                            <td>{t.tagId}</td>
                                            <td>{t.branch}</td>
                                            <td>{t.vendor}</td>
                                            <td>{t.product || '—'}</td>
                                            <td>{t.mfgType || '—'}</td>
                                            <td className="num">{fmtN(t.weight, 2)}</td>
                                            <td className="num">
                                                <span className={`age-pill ${deadSortBy === 'age' ? 'is-dead-bad' : ''}`}>{t.ageDays}</span>
                                            </td>
                                            <td className="num">
                                                <span className={`age-pill ${deadSortBy === 'age_ho' ? 'is-dead-bad' : ''}`}>{t.ageHoDays}</span>
                                            </td>
                                        </tr>
                                    ))}
                                    {(!dead.rows || dead.rows.length === 0) && (
                                        <tr><td colSpan="8" className="empty">No dead stock matching this search — all good!</td></tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                        {dead.total > 0 && (
                            <Pagination
                                page={dead.page}
                                pages={dead.pages}
                                total={dead.total}
                                perPage={dead.perPage}
                                onPage={handleDeadPage}
                                onPerPage={(v) => { setDeadPage(1); setDeadPerPage(v); }}
                            />
                        )}
                    </>
                )}
            </section>

            {/* TAG-LEVEL DRILL-DOWN (collapsed by default) */}
            <section className="rise d3 panel" style={{ marginBottom: 18 }}>
                <div className="panel-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
                    <div>
                        <h3>Tag-level Drill-down</h3>
                        <p>Browse and search every tag in the snapshot.</p>
                    </div>
                    <button className="btn btn-ghost" onClick={() => setShowTags((s) => !s)}
                            style={{ padding: '9px 16px', fontSize: 11 }}>
                        {showTags ? 'Hide table' : 'Show table'}
                    </button>
                </div>

                {showTags && (
                    <>
                        <div className="report-controls" style={{ marginTop: 12 }}>
                            <label className="date-field" style={{ flex: 2, minWidth: 220 }}>
                                <span>Search</span>
                                <div className="search-control">
                                    <input
                                        type="text"
                                        placeholder="Tag, branch, or any field..."
                                        value={q}
                                        onChange={(e) => setQ(e.target.value)}
                                    />
                                    <span><IconSearch size={14}/></span>
                                </div>
                            </label>
                            <button className="btn btn-ghost" onClick={() => loadTable(page)} disabled={busyTbl}
                                    style={{ padding: '11px 16px', fontSize: 11 }}>
                                <IconRotate size={13}/> {busyTbl ? 'Loading…' : 'Reload'}
                            </button>
                            {allowExport && (
                                <button className="btn-download" onClick={() => exportSection('tags')}
                                        disabled={busyExport === 'tags'}>
                                    <IconDownload size={13}/> {busyExport === 'tags' ? 'Exporting…' : 'Download CSV'}
                                </button>
                            )}
                        </div>

                        {busyTbl && (
                            <div className="running-card" style={{ marginTop: 12 }}>
                                <div className="running-head">
                                    <div className="spinner" aria-hidden />
                                    <div>
                                        <div className="running-title">Loading {meta.label}…</div>
                                        <div className="running-sub">Fetching tag-level rows.</div>
                                    </div>
                                </div>
                            </div>
                        )}

                        {!busyTbl && data && data.rowCount === 0 && (
                            <div className="empty">No {meta.label.toLowerCase()} rows for {date}.</div>
                        )}

                        {!busyTbl && data && data.rowCount > 0 && (
                            <>
                                <div className="result-meta" style={{ marginTop: 12 }}>
                                    <span><strong>{fmtN(data.rowCount, 0)}</strong> rows on page</span>
                                    <span>Total - {fmtN(data.total, 0)}</span>
                                    <span>Branches - {fmtN(data.branches, 0)}</span>
                                </div>
                                <div className="table-wrap result-fade" style={{ marginTop: 8 }}>
                                    <table className="data-table">
                                        <thead>
                                            <tr>
                                                <th>Tag</th>
                                                <th>Branch</th>
                                                {data.columns.map((c) => (
                                                    <th key={c}
                                                        className={isNumericColumn(data.rows, c) ? 'num' : ''}>{c}</th>
                                                ))}
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {data.rows.map((row, i) => (
                                                <tr key={i}>
                                                    <td>{row._tag_id || '-'}</td>
                                                    <td>{row._branch_code || '-'}</td>
                                                    {data.columns.map((c) => (
                                                        <td key={c} className={isNumericColumn(data.rows, c) ? 'num' : ''}>
                                                            {fmtCellValue(row[c])}
                                                        </td>
                                                    ))}
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                                <Pagination
                                    page={page}
                                    pages={data.pagination?.pages || Math.max(1, Math.ceil((data.total || 0) / perPage))}
                                    total={data.total || 0}
                                    perPage={data.pagination?.perPage || PAGE_SIZE}
                                    onPage={handleTagPage}
                                    onPerPage={(v) => { setPage(1); setPerPage(v); }}
                                />
                            </>
                        )}
                    </>
                )}
            </section>

            <StockDrilldownModal
                open={!!drill}
                onClose={() => setDrill(null)}
                cat={cat}
                date={date}
                unit={unit}
                allowExport={allowExport}
                title={drill?.title}
                subtitle={drill?.subtitle}
                filters={drill?.filters || {}}
            />
        </div>
    );
};

export default StockCategory;
