import { useEffect, useMemo, useState, Fragment } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { salesApi } from '../../api/sales.js';
import {
    IconRing, IconGem, IconCircle, IconBox, IconLayers,
    IconSearch, IconRotate, IconDownload, IconCalendar,
    IconChevR, IconChevD,
} from '../../components/ui/Icons.jsx';
import { Pagination } from '../../components/ui/Pagination.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { toCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import { compactRs, fullRs, prettyMonth } from '../../utils/numberFormat.js';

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

const PAGE_SIZE = 20;
const fmtN  = (n, digits = 0) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: digits });
const fmtRs = (n) => compactRs(n);
const fmtRsFull = (n) => fullRs(n);

const META = {
    'gold-plain': { label: 'Gold Plain Sales', icon: IconRing,   color: '#c89537',
                    desc: 'Plain gold ornament sales — chains, bangles, kadas, plain rings.' },
    'diamond':    { label: 'Diamond Sales',    icon: IconGem,    color: '#4f46e5',
                    desc: 'Diamond-set jewellery sales across all branches.' },
    'pjws':       { label: 'PJWS Sales',       icon: IconCircle, color: '#e11d48',
                    desc: 'Precious Jewel With Stone — coloured-stone fine jewellery sales.' },
    'other':      { label: 'Other Sales',      icon: IconBox,    color: '#64748b',
                    desc: 'Sales of items not classified under the three main buckets.' },
};

/* Growth pill (same palette as dashboard). */
const GrowthPill = ({ pct, size = 11 }) => {
    if (pct === null || pct === undefined) {
        return <span style={{ color: 'var(--text-muted)', fontSize: size }}>— no base</span>;
    }
    const n = Number(pct);
    if (!Number.isFinite(n) || n === 0) {
        return <span style={{ color: 'var(--text-muted)', fontSize: size }}>▬ flat</span>;
    }
    const up = n > 0;
    return (
        <span style={{ color: up ? '#16a34a' : '#dc2626', fontSize: size, fontWeight: 600, fontFamily: 'var(--font)' }}>
            {up ? '▲' : '▼'} {Math.abs(n).toFixed(1)}%
        </span>
    );
};

const SectionHeader = ({ accent = 'var(--text-muted)', children }) => (
    <h3 style={{
        margin: '0 0 10px',
        fontFamily: 'var(--font)', fontWeight: 600,
        fontSize: 12, letterSpacing: '0.32em',
        textTransform: 'uppercase', color: accent,
    }}>{children}</h3>
);

/* ═══════════════════════════════════════════════════════════════════════ */

export const SalesCategory = () => {
    const { cat }     = useParams();
    const meta        = META[cat] || { label: cat, icon: IconLayers, desc: '', color: '#999' };
    const Icon        = meta.icon;
    const { user }    = useAuth();
    const allowExport = canExportStock(user);
    const navigate    = useNavigate();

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
    const [yest, setYest]     = useState(null);
    const [today, setToday]   = useState(null);
    const [range, setRange]   = useState(null);
    const [grid, setGrid]     = useState(null);
    const [busy, setBusy]     = useState(false);

    /* RSO + Vendor + Product lists */
    const [rs, setRs]                   = useState(null);
    const [rsPage, setRsPage]           = useState(1);
    const [rsQ, setRsQ]                 = useState('');
    const [rsDQ, setRsDQ]               = useState('');
    const [rsSortBy, setRsSortBy]       = useState('value');
    const [busyRs, setBusyRs]           = useState(false);

    const [vn, setVn]                   = useState(null);
    const [vnPage, setVnPage]           = useState(1);
    const [vnQ, setVnQ]                 = useState('');
    const [vnDQ, setVnDQ]               = useState('');
    const [vnSortBy, setVnSortBy]       = useState('value');
    const [busyVn, setBusyVn]           = useState(false);

    const [pr, setPr]                   = useState(null);
    const [prPage, setPrPage]           = useState(1);
    const [prQ, setPrQ]                 = useState('');
    const [prDQ, setPrDQ]               = useState('');
    const [prSortBy, setPrSortBy]       = useState('value');
    const [busyPr, setBusyPr]           = useState(false);

    /* Tag-level drill */
    const [tx, setTx]                   = useState(null);
    const [txPage, setTxPage]           = useState(1);
    const [txQ, setTxQ]                 = useState('');
    const [txDQ, setTxDQ]               = useState('');
    const [busyTx, setBusyTx]           = useState(false);
    const [showTx, setShowTx]           = useState(false);

    const [openBranches, setOpenBranches] = useState({});
    const [openMonths, setOpenMonths]     = useState({});
    const [busyExport, setBusyExport]   = useState(null);

    const todayStr     = todayYMD();
    const yesterdayStr = yesterdayYMD();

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
            const [p, y, t, r, g] = await Promise.all([
                salesApi.pulse({ asOf: yesterdayStr, cat }),
                salesApi.day({ date: yesterdayStr, cat }),
                salesApi.day({ date: todayStr, cat }),
                salesApi.category(cat, { from, to }),
                salesApi.branchesTrend({ from, to, cat }),
            ]);
            setPulse(p); setYest(y); setToday(t); setRange(r); setGrid(g);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load category dashboard.'));
        } finally { setBusy(false); }
    };

    const loadList = async (kind, nextPage) => {
        const cfgMap = {
            rsos:     { api: salesApi.rsos,     set: setRs, setBusy: setBusyRs, q: rsDQ, sortBy: rsSortBy },
            vendors:  { api: salesApi.vendors,  set: setVn, setBusy: setBusyVn, q: vnDQ, sortBy: vnSortBy },
            products: { api: salesApi.products, set: setPr, setBusy: setBusyPr, q: prDQ, sortBy: prSortBy },
        };
        const cfg = cfgMap[kind];
        cfg.setBusy(true);
        try {
            const r = await cfg.api({
                from, to, cat, page: nextPage, perPage: PAGE_SIZE,
                q: cfg.q, sortBy: cfg.sortBy,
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
                from, to, cat, page: nextPage, perPage: PAGE_SIZE, q: txDQ,
            });
            setTx(r);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load transactions.'));
        } finally { setBusyTx(false); }
    };

    /* Debounce */
    useEffect(() => { const t = setTimeout(() => setRsDQ(rsQ.trim()), 250); return () => clearTimeout(t); }, [rsQ]);
    useEffect(() => { const t = setTimeout(() => setVnDQ(vnQ.trim()), 250); return () => clearTimeout(t); }, [vnQ]);
    useEffect(() => { const t = setTimeout(() => setPrDQ(prQ.trim()), 250); return () => clearTimeout(t); }, [prQ]);
    useEffect(() => { const t = setTimeout(() => setTxDQ(txQ.trim()), 250); return () => clearTimeout(t); }, [txQ]);

    /* Re-fetch */
    useEffect(() => { loadCore(); /* eslint-disable-line */ }, [cat, from, to]);
    useEffect(() => { setRsPage(1); loadList('rsos', 1); /* eslint-disable-line */ }, [cat, from, to, rsDQ, rsSortBy]);
    useEffect(() => { if (rsPage > 1) loadList('rsos', rsPage); /* eslint-disable-line */ }, [rsPage]);
    useEffect(() => { setVnPage(1); loadList('vendors', 1); /* eslint-disable-line */ }, [cat, from, to, vnDQ, vnSortBy]);
    useEffect(() => { if (vnPage > 1) loadList('vendors', vnPage); /* eslint-disable-line */ }, [vnPage]);
    useEffect(() => { setPrPage(1); loadList('products', 1); /* eslint-disable-line */ }, [cat, from, to, prDQ, prSortBy]);
    useEffect(() => { if (prPage > 1) loadList('products', prPage); /* eslint-disable-line */ }, [prPage]);
    useEffect(() => {
        if (!showTx) return;
        setTxPage(1); loadTx(1);
        // eslint-disable-next-line
    }, [showTx, cat, from, to, txDQ]);
    useEffect(() => { if (showTx && txPage > 1) loadTx(txPage); /* eslint-disable-line */ }, [txPage]);

    /* Toggles */
    const toggleBranch = (key) => setOpenBranches((s) => ({ ...s, [key]: !s[key] }));
    const toggleMonth  = (m)   => setOpenMonths((s) => ({ ...s, [m]: !s[m] }));

    /* Trend totals (range.trend is newest-first via backend reverse). */
    const trendWithTotal = useMemo(() => {
        const list = range?.trend || [];
        const tot  = list.reduce(
            (acc, r) => ({ pieces: acc.pieces + (r.pieces || 0), value: acc.value + (r.value || 0) }),
            { pieces: 0, value: 0 },
        );
        return { list, total: tot };
    }, [range?.trend]);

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
                <p className="tag">{meta.desc} CEO pulse, 13-month trend, showroom + RSO breakdown.</p>
            </section>

            <section className="rise d2" style={{ display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap', marginBottom: 18 }}>
                <label className="date-field">
                    <span><IconCalendar size={11}/> &nbsp;From</span>
                    <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
                </label>
                <label className="date-field">
                    <span><IconCalendar size={11}/> &nbsp;To</span>
                    <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
                </label>
                <button className="btn btn-ghost" onClick={loadCore} disabled={busy}
                        style={{ padding: '11px 16px', fontSize: 11 }}>
                    <IconRotate size={13}/> {busy ? 'Loading…' : 'Refresh'}
                </button>
            </section>

            {/* TIME PULSE — MTD vs LM-MTD vs LY-MTD (scoped to this category) */}
            <SectionHeader accent="var(--accent)">
                Time Pulse · MTD vs last month / last year (through {pulse?.asOf || yesterdayStr})
            </SectionHeader>
            <section className="rise d2" style={{ marginBottom: 24 }}>
                <div className="kpi-grid sales-pulse-grid">
                    <article className="kpi-card" style={{ borderTop: `3px solid ${meta.color}` }}>
                        <div className="label">This MTD</div>
                        <div className="value" title={fmtRsFull(pulse?.thisMtd?.totals?.value)}>
                            {fmtRs(pulse?.thisMtd?.totals?.value)}
                        </div>
                        <p className="hint">{fmtN(pulse?.thisMtd?.totals?.bills)} bills · {fmtN(pulse?.thisMtd?.totals?.pieces)} pieces</p>
                    </article>
                    <article className="kpi-card">
                        <div className="label">Last Month MTD ({pulse?.lmMtd?.window?.from?.slice(5)} → {pulse?.lmMtd?.window?.to?.slice(5)})</div>
                        <div className="value" title={fmtRsFull(pulse?.lmMtd?.totals?.value)}>
                            {fmtRs(pulse?.lmMtd?.totals?.value)}
                        </div>
                        <p className="hint" style={{ display: 'flex', justifyContent: 'space-between' }}>
                            <span>{fmtN(pulse?.lmMtd?.totals?.bills)} bills</span>
                            <span>vs this: <GrowthPill pct={pulse?.growth?.mom?.value} /></span>
                        </p>
                    </article>
                    <article className="kpi-card">
                        <div className="label">Last Year MTD ({pulse?.lyMtd?.window?.from?.slice(5)} → {pulse?.lyMtd?.window?.to?.slice(5)})</div>
                        <div className="value" title={fmtRsFull(pulse?.lyMtd?.totals?.value)}>
                            {fmtRs(pulse?.lyMtd?.totals?.value)}
                        </div>
                        <p className="hint" style={{ display: 'flex', justifyContent: 'space-between' }}>
                            <span>{fmtN(pulse?.lyMtd?.totals?.bills)} bills</span>
                            <span>vs this: <GrowthPill pct={pulse?.growth?.yoy?.value} /></span>
                        </p>
                    </article>
                </div>

                {pulse?.comparable && (
                    <div className="panel" style={{ marginTop: 14, padding: 14, background: '#fffbf2' }}>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase',
                                      letterSpacing: '0.24em', marginBottom: 10, fontWeight: 600 }}>
                            Like-for-like (same showrooms in both windows)
                        </div>
                        <div className="sales-compare-grid">
                            <div style={{ padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 8, background: '#fff' }}>
                                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>
                                    MoM · {pulse.comparable.mom.branchCount} showrooms
                                </div>
                                <div style={{ fontSize: 15, fontWeight: 700, fontFamily: 'var(--font)' }}>
                                    <span title={fmtRsFull(pulse.comparable.mom.thisMtd.value)}>{fmtRs(pulse.comparable.mom.thisMtd.value)}</span>
                                    <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}> vs </span>
                                    <span title={fmtRsFull(pulse.comparable.mom.lmMtd.value)}>{fmtRs(pulse.comparable.mom.lmMtd.value)}</span>
                                </div>
                                <div style={{ marginTop: 4 }}>
                                    <GrowthPill pct={pulse.comparable.mom.growth.value} size={13} />
                                </div>
                            </div>
                            <div style={{ padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 8, background: '#fff' }}>
                                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>
                                    YoY · {pulse.comparable.yoy.branchCount} showrooms
                                </div>
                                <div style={{ fontSize: 15, fontWeight: 700, fontFamily: 'var(--font)' }}>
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

            {/* YESTERDAY + TODAY (scoped to this category) */}
            <SectionHeader>Yesterday + Today (live)</SectionHeader>
            <section className="rise d2" style={{ marginBottom: 24 }}>
                <div className="sales-day-grid">
                    <article className="kpi-card" style={{ borderLeft: '3px solid var(--text-muted)' }}>
                        <div className="label">Yesterday ({yesterdayStr}) · closed</div>
                        <div className="value" title={fmtRsFull(yest?.totals?.value)}>{fmtRs(yest?.totals?.value)}</div>
                        <p className="hint">
                            {fmtN(yest?.totals?.bills)} bills · {fmtN(yest?.totals?.pieces)} pieces · avg{' '}
                            <span title={fmtRsFull(yest?.totals?.avgTicket)}>{fmtRs(yest?.totals?.avgTicket)}</span>
                        </p>
                    </article>
                    <article className="kpi-card" style={{ borderLeft: `3px solid ${meta.color}` }}>
                        <div className="label">Today ({todayStr}) · live, partial</div>
                        <div className="value" title={fmtRsFull(today?.totals?.value)}>{fmtRs(today?.totals?.value)}</div>
                        <p className="hint">
                            {fmtN(today?.totals?.bills)} bills · {fmtN(today?.totals?.pieces)} pieces · avg{' '}
                            <span title={fmtRsFull(today?.totals?.avgTicket)}>{fmtRs(today?.totals?.avgTicket)}</span>
                        </p>
                    </article>
                </div>
            </section>

            {/* CUSTOM RANGE — KPIs scoped to category */}
            <SectionHeader>Custom Range ({from} → {to})</SectionHeader>
            <section className="kpi-grid rise d2" style={{ marginBottom: 18 }}>
                <article className="kpi-card">
                    <div className="label">Sale value</div>
                    <div className="value" title={fmtRsFull(range?.totals?.value)}>{fmtRs(range?.totals?.value)}</div>
                    <p className="hint">In selected range.</p>
                </article>
                <article className="kpi-card">
                    <div className="label">Pieces</div>
                    <div className="value">{fmtN(range?.totals?.pieces)}</div>
                    <p className="hint">Tag line items.</p>
                </article>
                <article className="kpi-card">
                    <div className="label">Bills</div>
                    <div className="value">{fmtN(range?.totals?.bills)}</div>
                    <p className="hint">Invoices.</p>
                </article>
                <article className="kpi-card">
                    <div className="label">Avg ticket</div>
                    <div className="value" title={fmtRsFull(range?.totals?.avgTicket)}>{fmtRs(range?.totals?.avgTicket)}</div>
                    <p className="hint">Per bill.</p>
                </article>
                <article className="kpi-card">
                    <div className="label">Showrooms</div>
                    <div className="value">{fmtN(range?.totals?.branches)}</div>
                    <p className="hint">Branches.</p>
                </article>
                <article className="kpi-card">
                    <div className="label">RSOs / Vendors</div>
                    <div className="value">{fmtN(range?.totals?.rsos)} / {fmtN(range?.totals?.vendors)}</div>
                    <p className="hint">{fmtN(range?.totals?.newCustRows)} new · {fmtN(range?.totals?.existingCustRows)} existing</p>
                </article>
            </section>

            {/* 13-MONTH TREND for this category (expandable just shows totals; cat already filtered) */}
            <section className="rise d3 panel" style={{ marginBottom: 18 }}>
                <div className="panel-head">
                    <h3>Monthly Trend (13 months) — {meta.label}</h3>
                    <p>Newest first. Rolled-up total at the bottom.</p>
                </div>
                <div className="table-wrap">
                    <table className="data-table">
                        <thead>
                            <tr>
                                <th>Month</th>
                                <th className="num">Pieces</th>
                                <th className="num">Sale value</th>
                            </tr>
                        </thead>
                        <tbody>
                            {trendWithTotal.list.map((t) => (
                                <tr key={t.month}>
                                    <td><strong>{prettyMonth(t.month)}</strong></td>
                                    <td className="num">{fmtN(t.pieces)}</td>
                                    <td className="num" title={fmtRsFull(t.value)}>{fmtRs(t.value)}</td>
                                </tr>
                            ))}
                            {!trendWithTotal.list.length && (
                                <tr><td colSpan={3} className="empty">No data.</td></tr>
                            )}
                        </tbody>
                        {trendWithTotal.list.length > 0 && (
                            <tfoot>
                                <tr style={{ background: '#f8fafc', fontWeight: 700 }}>
                                    <td><strong>TOTAL (13 months)</strong></td>
                                    <td className="num">{fmtN(trendWithTotal.total.pieces)}</td>
                                    <td className="num" title={fmtRsFull(trendWithTotal.total.value)}>{fmtRs(trendWithTotal.total.value)}</td>
                                </tr>
                            </tfoot>
                        )}
                    </table>
                </div>
            </section>

            {/* SHOWROOM 13-month grid (cat-scoped) — clickable code → branch detail */}
            <section className="rise d3 panel" style={{ marginBottom: 18 }}>
                <div className="panel-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <div>
                        <h3>Showroom Trend (last 13 months) — {meta.label}</h3>
                        <p>Newest month first. Click showroom code for the showroom profile.</p>
                    </div>
                    {allowExport && grid?.rows?.length > 0 && (
                        <button className="btn-download" onClick={() => exportSection('branchesGrid')}>
                            <IconDownload size={13}/> Download CSV
                        </button>
                    )}
                </div>
                <div className="table-wrap">
                    <table className="data-table sales-wide-table">
                        <thead>
                            <tr>
                                <th>Showroom</th>
                                {(grid?.months || []).map((m) => (
                                    <th key={m} className="num" title={m}>{prettyMonth(m)}</th>
                                ))}
                                <th className="num" style={{ background: '#f8fafc' }}>13-mo total</th>
                            </tr>
                        </thead>
                        <tbody>
                            {(grid?.rows || []).map((r, i) => {
                                const key = `${r.branchId ?? 0}::${r.code}`;
                                const clickable = r.code && r.code !== '—';
                                return (
                                    <tr key={key}
                                        onClick={() => clickable && openBranchDetail(r.code)}
                                        style={{ cursor: clickable ? 'pointer' : 'default' }}
                                        title={clickable ? 'Open showroom profile' : ''}>
                                        <td>
                                            <strong style={{ color: clickable ? 'var(--accent)' : 'inherit' }}>{r.code}</strong>
                                            {r.name && <span style={{ color: 'var(--text-muted)', marginLeft: 6 }}>— {r.name}</span>}
                                        </td>
                                        {r.monthly.map((m) => (
                                            <td key={m.month} className="num" title={`${m.month} · ${fmtRsFull(m.value)}`}>
                                                {m.value > 0 ? fmtRs(m.value) : '—'}
                                            </td>
                                        ))}
                                        <td className="num" style={{ background: '#f8fafc', fontWeight: 700 }}
                                            title={fmtRsFull(r.total.value)}>
                                            {fmtRs(r.total.value)}
                                        </td>
                                    </tr>
                                );
                            })}
                            {!grid?.rows?.length && (
                                <tr><td colSpan={(grid?.months?.length || 0) + 2} className="empty">No showroom data.</td></tr>
                            )}
                        </tbody>
                        {grid?.monthlyTotals?.length > 0 && (
                            <tfoot>
                                <tr style={{ background: '#f1f5f9', fontWeight: 700 }}>
                                    <td><strong>TOTAL</strong></td>
                                    {grid.monthlyTotals.map((m) => (
                                        <td key={m.month} className="num" title={fmtRsFull(m.value)}>{fmtRs(m.value)}</td>
                                    ))}
                                    <td className="num" title={fmtRsFull(grid.grandTotal.value)}>{fmtRs(grid.grandTotal.value)}</td>
                                </tr>
                            </tfoot>
                        )}
                    </table>
                </div>
            </section>

            {/* Sub-category breakdown */}
            <section className="rise d3 panel" style={{ marginBottom: 18 }}>
                <div className="panel-head">
                    <h3>Sub-Category Mix</h3>
                    <p>Product types within {meta.label} (Finger Ring, Bangle, Chain, etc.).</p>
                </div>
                <div className="table-wrap">
                    <table className="data-table">
                        <thead>
                            <tr>
                                <th>Sub-category</th>
                                <th className="num">Pieces</th>
                                <th className="num">Sale value</th>
                                <th className="num">Share</th>
                            </tr>
                        </thead>
                        <tbody>
                            {(range?.subCategories || []).map((s) => (
                                <tr key={s.subcat}>
                                    <td><strong>{s.subcat}</strong></td>
                                    <td className="num">{fmtN(s.pieces)}</td>
                                    <td className="num" title={fmtRsFull(s.value)}>{fmtRs(s.value)}</td>
                                    <td className="num">{s.pct}%</td>
                                </tr>
                            ))}
                            {!range?.subCategories?.length && (
                                <tr><td colSpan={4} className="empty">No data.</td></tr>
                            )}
                        </tbody>
                    </table>
                </div>
            </section>

            {/* Karat profile (when present) */}
            {range?.karats?.length > 0 && (
                <section className="rise d3 panel" style={{ marginBottom: 18 }}>
                    <div className="panel-head">
                        <h3>Karat / Material Profile</h3>
                        <p>Sales by raw material grade (22 KT, 18 KT, etc.).</p>
                    </div>
                    <div className="table-wrap">
                        <table className="data-table">
                            <thead>
                                <tr>
                                    <th>Material</th>
                                    <th className="num">Pieces</th>
                                    <th className="num">Weight (g)</th>
                                    <th className="num">Sale value</th>
                                    <th className="num">Share</th>
                                </tr>
                            </thead>
                            <tbody>
                                {range.karats.map((k) => (
                                    <tr key={k.karat}>
                                        <td><strong>{k.karat}</strong></td>
                                        <td className="num">{fmtN(k.pieces)}</td>
                                        <td className="num">{fmtN(k.weight, 2)}</td>
                                        <td className="num" title={fmtRsFull(k.value)}>{fmtRs(k.value)}</td>
                                        <td className="num">{k.pct}%</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </section>
            )}

            {/* RSO Leaderboard — clickable rows */}
            <PaginatedSection
                title={`RSO Performance — ${meta.label}`}
                desc="Per-RSO leaderboard scoped to this category. Click a row for the 13-month profile."
                data={rs} busy={busyRs}
                page={rsPage} setPage={setRsPage}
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
            />

            {/* Vendor performance */}
            <PaginatedSection
                title="Vendor Performance"
                desc="Per-vendor sales in this category — whose stock moves fastest."
                data={vn} busy={busyVn}
                page={vnPage} setPage={setVnPage}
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
                title="Products"
                desc="Best-selling product types in this category."
                data={pr} busy={busyPr}
                page={prPage} setPage={setPrPage}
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
            <section className="rise d3 panel" style={{ marginBottom: 18 }}>
                <div className="panel-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
                    <div>
                        <h3>Tag-level Sales Drill-down</h3>
                        <p>Every line item — bill, tag, RSO, vendor, prices.</p>
                    </div>
                    <button className="btn btn-ghost" onClick={() => setShowTx((s) => !s)}
                            style={{ padding: '9px 16px', fontSize: 11 }}>
                        {showTx ? 'Hide table' : 'Show table'}
                    </button>
                </div>
                {showTx && (
                    <>
                        <div className="report-controls" style={{ marginBottom: 12, alignItems: 'flex-end' }}>
                            <label className="date-field" style={{ flex: 2, minWidth: 220 }}>
                                <span>Search</span>
                                <div className="search-control">
                                    <input type="text" placeholder="Tag, invoice, RSO, vendor..."
                                           value={txQ} onChange={(e) => setTxQ(e.target.value)} />
                                    <span><IconSearch size={14}/></span>
                                </div>
                            </label>
                            <button className="btn btn-ghost" onClick={() => loadTx(txPage)} disabled={busyTx}
                                    style={{ padding: '11px 16px', fontSize: 11 }}>
                                <IconRotate size={13}/> {busyTx ? 'Loading…' : 'Reload'}
                            </button>
                            {allowExport && (
                                <button className="btn-download" onClick={() => exportSection('transactions')}
                                        disabled={busyExport === 'transactions'}>
                                    <IconDownload size={13}/> {busyExport === 'transactions' ? 'Exporting…' : 'Download CSV'}
                                </button>
                            )}
                        </div>
                        {busyTx && <div className="empty">Loading transactions…</div>}
                        {!busyTx && tx && (
                            <>
                                <div className="result-meta" style={{ marginBottom: 8 }}>
                                    <span><strong>{fmtN(tx.total)}</strong> sale rows</span>
                                    {txDQ && <span>matching "{txDQ}"</span>}
                                    <span>Showing {tx.rows?.length || 0} on this page</span>
                                </div>
                                <div className="table-wrap">
                                    <table className="data-table">
                                        <thead>
                                            <tr>
                                                <th>Date</th>
                                                <th>Bill</th>
                                                <th>Tag</th>
                                                <th>Branch</th>
                                                <th>Product</th>
                                                <th>RSO</th>
                                                <th>Vendor</th>
                                                <th>Source</th>
                                                <th className="num">NW (g)</th>
                                                <th className="num">Sale (₹)</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {(tx.rows || []).map((r, i) => (
                                                <tr key={i}>
                                                    <td>{String(r.sale_date).slice(0,10)}</td>
                                                    <td>{r.invno}</td>
                                                    <td>{r.tagid}</td>
                                                    <td>{r.branch_code}</td>
                                                    <td>{r.cat || '—'}</td>
                                                    <td>{r.rsoname || '—'}</td>
                                                    <td>{r.vendorname || '—'}</td>
                                                    <td>{r.sourcename || '—'}</td>
                                                    <td className="num">{fmtN(r.nw, 2)}</td>
                                                    <td className="num">{fmtRs(r.finalsalepricewithtax)}</td>
                                                </tr>
                                            ))}
                                            {(!tx.rows || tx.rows.length === 0) && (
                                                <tr><td colSpan={10} className="empty">No rows.</td></tr>
                                            )}
                                        </tbody>
                                    </table>
                                </div>
                                {tx.total > PAGE_SIZE && (
                                    <Pagination page={tx.page} pages={tx.pages} total={tx.total}
                                                perPage={tx.perPage} onPage={setTxPage} />
                                )}
                            </>
                        )}
                    </>
                )}
            </section>
        </div>
    );
};

/* ─── Reusable paginated leaderboard section ──────────────────────────── */
const PaginatedSection = ({
    title, desc, data, busy, page, setPage, q, setQ, debouncedQ,
    sortBy, setSortBy, onReload, onExport, exportBusy, allowExport, groupLabel,
    onRowClick, rowClickableWhen,
}) => (
    <section className="rise d3 panel" style={{ marginBottom: 18 }}>
        <div className="panel-head">
            <h3>{title}</h3>
            <p>{desc}</p>
        </div>
        <div className="report-controls" style={{ marginBottom: 12, alignItems: 'flex-end' }}>
            <div className="ds-sort">
                <span className="ds-sort-label">Sort by</span>
                <div className="seg-toggle">
                    <button type="button" className={`seg-btn ${sortBy === 'value' ? 'is-on' : ''}`}
                            onClick={() => setSortBy('value')}>Value</button>
                    <button type="button" className={`seg-btn ${sortBy === 'pieces' ? 'is-on' : ''}`}
                            onClick={() => setSortBy('pieces')}>Pieces</button>
                    <button type="button" className={`seg-btn ${sortBy === 'avg_ticket' ? 'is-on' : ''}`}
                            onClick={() => setSortBy('avg_ticket')}>Avg ticket</button>
                </div>
            </div>
            <label className="date-field" style={{ flex: 2, minWidth: 220 }}>
                <span>Search</span>
                <div className="search-control">
                    <input type="text" placeholder={`Search ${groupLabel}...`}
                           value={q} onChange={(e) => setQ(e.target.value)} />
                    <span><IconSearch size={14}/></span>
                </div>
            </label>
            <button className="btn btn-ghost" onClick={onReload} disabled={busy}
                    style={{ padding: '11px 16px', fontSize: 11 }}>
                <IconRotate size={13}/> {busy ? 'Loading…' : 'Reload'}
            </button>
            {allowExport && (
                <button className="btn-download" onClick={onExport} disabled={exportBusy}>
                    <IconDownload size={13}/> {exportBusy ? 'Exporting…' : 'Download CSV'}
                </button>
            )}
        </div>
        {busy && <div className="empty">Loading…</div>}
        {!busy && data && (
            <>
                <div className="result-meta" style={{ marginBottom: 8 }}>
                    <span><strong>{fmtN(data.total)}</strong> {groupLabel.toLowerCase()}s</span>
                    {debouncedQ && <span>matching "{debouncedQ}"</span>}
                    <span>Showing {data.rows?.length || 0} on this page</span>
                </div>
                <div className="table-wrap">
                    <table className="data-table">
                        <thead>
                            <tr>
                                <th>{groupLabel}</th>
                                <th className="num">Pieces</th>
                                <th className="num">Bills</th>
                                <th className="num">Sale value</th>
                                <th className="num">Share</th>
                                <th className="num">Avg ticket</th>
                            </tr>
                        </thead>
                        <tbody>
                            {(data.rows || []).map((r, i) => {
                                const clickable = onRowClick && (rowClickableWhen ? rowClickableWhen(r) : true);
                                return (
                                    <tr key={r.name || i}
                                        onClick={() => clickable && onRowClick(r)}
                                        style={{ cursor: clickable ? 'pointer' : 'default' }}
                                        title={clickable ? 'Click for detail' : ''}>
                                        <td><strong style={{ color: clickable ? 'var(--accent)' : 'inherit' }}>{r.name}</strong></td>
                                        <td className="num">{fmtN(r.pieces)}</td>
                                        <td className="num">{fmtN(r.bills)}</td>
                                        <td className="num" title={fmtRsFull(r.value)}>{fmtRs(r.value)}</td>
                                        <td className="num">{r.pct}%</td>
                                        <td className="num" title={fmtRsFull(r.avgTicket)}>{fmtRs(r.avgTicket)}</td>
                                    </tr>
                                );
                            })}
                            {(!data.rows || data.rows.length === 0) && (
                                <tr><td colSpan={6} className="empty">No data.</td></tr>
                            )}
                        </tbody>
                    </table>
                </div>
                {data.total > PAGE_SIZE && (
                    <Pagination page={data.page} pages={data.pages} total={data.total}
                                perPage={data.perPage} onPage={setPage} />
                )}
            </>
        )}
    </section>
);

export default SalesCategory;
