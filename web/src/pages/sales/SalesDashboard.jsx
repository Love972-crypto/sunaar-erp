import { useEffect, useMemo, useState, Fragment } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { salesApi } from '../../api/sales.js';
import {
    IconBox, IconLayers, IconRing, IconGem, IconCircle,
    IconCalendar, IconRotate, IconSearch, IconDownload, IconReports,
    IconChevR, IconChevD,
} from '../../components/ui/Icons.jsx';
import { Pagination } from '../../components/ui/Pagination.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { SalesDateField } from '../../components/sales/SalesDateField.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { canExportStock } from '../../utils/permissions.js';
import { toCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import { compactN, compactRs, fullRs, fullN, prettyMonth, prettyDate } from '../../utils/numberFormat.js';

/* ─── Date helpers (IST-friendly via local TZ; backend uses Asia/Kolkata) ─── */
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

const fmtN     = (n) => Number(n || 0).toLocaleString('en-IN');
const fmtRs    = (n) => compactRs(n);
const fmtRsFull = (n) => fullRs(n);

/* Cat label / color / route maps */
const CAT_META = {
    'gold-plain':        { label: 'Gold Plain', short: 'gold-plain', color: '#c89537', route: '/sales/gold-plain' },
    'diamond-jewellery': { label: 'Diamond',    short: 'diamond',    color: '#4f46e5', route: '/sales/diamond' },
    'pjws':              { label: 'PJWS',       short: 'pjws',       color: '#e11d48', route: '/sales/pjws' },
    'others':            { label: 'Others',     short: 'other',      color: '#64748b', route: '/sales/other' },
};
const CAT_ORDER  = ['gold-plain', 'diamond-jewellery', 'pjws', 'others'];
const CAT_LABEL  = (slug) => CAT_META[slug]?.label || slug;
const CAT_COLOR  = (slug) => CAT_META[slug]?.color || '#999';
const CAT_ICON   = { 'gold-plain': IconRing, 'diamond': IconGem, 'pjws': IconCircle, 'other': IconBox };
const CAT_ROUTE  = (shortSlug) =>
    ({ 'gold-plain': '/sales/gold-plain', 'diamond': '/sales/diamond',
       'pjws':       '/sales/pjws',       'other':   '/sales/other' }[shortSlug] || '/sales');

/* ─── Tiny presentational components ───────────────────────────────── */

/** Coloured growth pill — ▲ green / ▼ red / ▬ flat / — when no base. */
const GrowthPill = ({ pct, size = 11 }) => {
    if (pct === null || pct === undefined) {
        return <span style={{ color: 'var(--text-muted)', fontSize: size }}>— no base</span>;
    }
    const n = Number(pct);
    if (!Number.isFinite(n) || n === 0) {
        return <span style={{ color: 'var(--text-muted)', fontSize: size }}>▬ flat</span>;
    }
    const up = n > 0;
    const color = up ? '#16a34a' : '#dc2626';
    return (
        <span style={{ color, fontSize: size, fontWeight: 600, fontFamily: 'var(--font)' }}>
            {up ? '▲' : '▼'} {Math.abs(n).toFixed(1)}%
        </span>
    );
};

/** Stacked horizontal main-category ratio bar (gold/diamond/pjws/others). */
const CategoryMixBar = ({ cats = [], height = 8 }) => {
    const total = cats.reduce((acc, c) => acc + (c.value || 0), 0);
    if (total <= 0) {
        return <div style={{ height, background: '#eef0f3', borderRadius: 999 }} />;
    }
    return (
        <div style={{ display: 'flex', height, borderRadius: 999, overflow: 'hidden', background: '#eef0f3' }}>
            {CAT_ORDER.map((slug) => {
                const c = cats.find((x) => x.slug === slug);
                const pct = c?.pct ?? (total > 0 ? ((c?.value || 0) / total) * 100 : 0);
                if (!pct) return null;
                return (
                    <div key={slug}
                         title={`${CAT_LABEL(slug)} ${Number(pct).toFixed(1)}% · ${fmtRsFull(c?.value)}`}
                         style={{ width: `${pct}%`, background: CAT_COLOR(slug) }} />
                );
            })}
        </div>
    );
};

/** Legend dots — under a CategoryMixBar to show numbers. */
const CategoryMixLegend = ({ cats = [], compact = false }) => (
    <div style={{
        display: 'flex', flexWrap: 'wrap',
        gap: compact ? 8 : 14,
        marginTop: 6, fontSize: 11, color: 'var(--text-muted)',
        fontFamily: 'var(--font)',
    }}>
        {CAT_ORDER.map((slug) => {
            const c = cats.find((x) => x.slug === slug);
            if (!c || c.value <= 0) return null;
            return (
                <span key={slug} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <span style={{
                        width: 8, height: 8, borderRadius: 2, background: CAT_COLOR(slug),
                        display: 'inline-block',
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

/** Section header used between blocks. */
const SectionHeader = ({ accent = 'var(--text-muted)', children }) => (
    <h3 style={{
        margin: '0 0 6px',
        fontFamily: 'var(--font)', fontWeight: 600,
        fontSize: 8.5, letterSpacing: '0.22em',
        textTransform: 'uppercase', color: accent,
        lineHeight: 1.5,
    }}>{children}</h3>
);

/* ═══════════════════════════════════════════════════════════════════════ */

export const SalesDashboard = () => {
    const { user } = useAuth();
    const allowExport = canExportStock(user);
    const navigate = useNavigate();

    /* Dates persist in URL — so Back from RSO detail restores them. */
    const [searchParams, setSearchParams] = useSearchParams();
    const [from, setFrom] = useState(searchParams.get('from') || firstOfMonth());
    const [to, setTo]     = useState(searchParams.get('to')   || todayYMD());

    /* Keep URL synced with date pickers (no history spam). */
    useEffect(() => {
        const sp = new URLSearchParams(searchParams);
        sp.set('from', from); sp.set('to', to);
        setSearchParams(sp, { replace: true });
        // eslint-disable-next-line
    }, [from, to]);

    /* Top-level data */
    const [pulse, setPulse]             = useState(null);          // pulseInsights
    const [range, setRange]             = useState(null);          // overviewInsights(from→to)
    const [grid, setGrid]               = useState(null);          // branchTrendGrid
    const [busy, setBusy]               = useState(false);
    const [dailyDate, setDailyDate]     = useState(todayYMD());
    const [daily, setDaily]             = useState(null);
    const [busyDaily, setBusyDaily]     = useState(false);
    const [adjustments, setAdjustments] = useState(null);
    /* Back-date row expansion: key = "saleDate::code", value = { busy, rows } */
    const [adjDrill, setAdjDrill]       = useState({});
    /* Reset back-date history modal state (admin / super_admin only) */
    const [resetOpen, setResetOpen]     = useState(false);
    const [resetBusy, setResetBusy]     = useState(false);
    const canResetAdjustments           = ['super_admin', 'admin'].includes(user?.role);

    /* RSO + Branch leaderboards (with cat mix) */
    const [rs, setRs]                   = useState(null);
    const [rsPage, setRsPage]           = useState(1);
    const [rsPerPage, setRsPerPage]     = useState(PAGE_SIZE);
    const [rsQ, setRsQ]                 = useState('');
    const [rsDQ, setRsDQ]               = useState('');
    const [rsSortBy, setRsSortBy]       = useState('value');
    const [busyRs, setBusyRs]           = useState(false);

    /* Showroom + Monthly-trend expansion state */
    const [openBranches, setOpenBranches] = useState({});
    const [openMonths, setOpenMonths]     = useState({});

    const [busyExport, setBusyExport]   = useState(null);

    /* (yesterdayStr removed — pulse now uses today as asOf) */

    /* ─── Loaders ──────────────────────────────────────────────────────── */
    const loadCore = async () => {
        setBusy(true);
        try {
            const [p, r, g] = await Promise.all([
                /* User wants the pulse range to include TODAY (current date),
                 * not closed-at-yesterday. Today is partial but the live
                 * picture is what they want to see. */
                salesApi.pulse({ asOf: todayYMD() }),
                salesApi.overview({ from, to }),
                salesApi.branchesTrend({ from, to }),
            ]);
            setPulse(p);
            setRange(r);
            setGrid(g);
            const today = todayYMD();
            const adj = await salesApi.saleAdjustments({
                from,
                to,
                detectedFrom: today,
                detectedTo: today,
                page: 1,
                perPage: 6,
            });
            setAdjustments(adj);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load sales dashboard.'));
        } finally { setBusy(false); }
    };

    const loadDaily = async (date = dailyDate) => {
        const compareDate = prevDateYMD(date);
        setBusyDaily(true);
        try {
            const [selectedDay, previousDay, selectedBranches, previousBranches] = await Promise.all([
                salesApi.day({ date }),
                salesApi.day({ date: compareDate }),
                salesApi.branches({ from: date, to: date, page: 1, perPage: 100000, sortBy: 'value', withMix: 1 }),
                salesApi.branches({ from: compareDate, to: compareDate, page: 1, perPage: 100000, sortBy: 'value', withMix: 1 }),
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
            toast.error(getApiErrorMessage(err, 'Could not load daily showroom mix.'));
        } finally { setBusyDaily(false); }
    };

    const loadRs = async (nextPage = rsPage) => {
        setBusyRs(true);
        try {
            const r = await salesApi.rsos({
                from, to, page: nextPage, perPage: rsPerPage,
                q: rsDQ, sortBy: rsSortBy, withMix: 1, withBranch: 1,
            });
            setRs(r);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load RSOs.'));
        } finally { setBusyRs(false); }
    };

    const handleRsPage = (nextPage) => {
        setRsPage(nextPage);
        loadRs(nextPage);
    };

    /* Debounce + reload */
    useEffect(() => { const t = setTimeout(() => setRsDQ(rsQ.trim()), 250); return () => clearTimeout(t); }, [rsQ]);
    useEffect(() => { loadCore(); /* eslint-disable-line */ }, [from, to]);
    useEffect(() => { loadDaily(dailyDate); /* eslint-disable-line */ }, [dailyDate]);
    useEffect(() => { setRsPage(1); loadRs(1); /* eslint-disable-line */ }, [from, to, rsDQ, rsSortBy, rsPerPage]);
    useEffect(() => { if (rsPage > 1) loadRs(rsPage); /* eslint-disable-line */ }, [rsPage]);

    /* ─── CSV export ───────────────────────────────────────────────────── */
    const exportRsos = async () => {
        if (!allowExport) return;
        setBusyExport('rsos');
        try {
            const fmt0 = (n) => String(Math.round(Number(n) || 0));
            const fmt1 = (n) => Number(n || 0).toFixed(1);
            const all  = await fetchAllPages(
                (args) => salesApi.rsos(args),
                { from, to, q: rsDQ, sortBy: rsSortBy, withMix: 1, withBranch: 1 },
            );
            if (!all.rows.length) { toast.error('Nothing to export.'); return; }
            const cols = [
                { key: 'name',      label: 'RSO' },
                { key: 'branch',    label: 'Showroom (now)', format: (_, row) =>
                    row.currentBranch?.code || '' },
                { key: 'pieces',    label: 'Pieces',         format: fmt0 },
                { key: 'bills',     label: 'Bills',          format: fmt0 },
                { key: 'value',     label: 'Sale value (₹)', format: fmt0 },
                { key: 'pct',       label: 'Share %',        format: fmt1 },
                { key: 'avgTicket', label: 'Avg ticket (₹)', format: fmt0 },
                { key: 'gold',      label: 'Gold ₹',         format: (_, row) =>
                    fmt0(row.byCategory?.find(c => c.slug === 'gold-plain')?.value) },
                { key: 'dmd',       label: 'Diamond ₹',      format: (_, row) =>
                    fmt0(row.byCategory?.find(c => c.slug === 'diamond-jewellery')?.value) },
                { key: 'pjws',      label: 'PJWS ₹',         format: (_, row) =>
                    fmt0(row.byCategory?.find(c => c.slug === 'pjws')?.value) },
                { key: 'other',     label: 'Others ₹',       format: (_, row) =>
                    fmt0(row.byCategory?.find(c => c.slug === 'others')?.value) },
            ];
            downloadCsv(`sales-rsos-${from}-to-${to}.csv`, toCsv(all.rows, cols));
            toast.success(`${all.rows.length} rows downloaded.`);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Export failed.'));
        } finally { setBusyExport(null); }
    };

    const exportBranchesGrid = () => {
        if (!allowExport || !grid) return;
        const rows = grid.rows.map((r) => {
            const out = {
                code: r.code, name: r.name,
                total: r.total.value,
                pieces: r.total.pieces,
                bills: r.total.bills,
            };
            for (const m of r.monthly) out[`m_${m.month}`] = m.value;
            for (const c of (r.byCategory || [])) out[`cat_${c.slug}`] = c.value;
            return out;
        });
        const cols = [
            { key: 'code',   label: 'Code' },
            { key: 'name',   label: 'Showroom' },
            ...grid.months.map((m) => ({ key: `m_${m}`, label: m, format: (v) => String(Math.round(v || 0)) })),
            { key: 'total',  label: '13-month total', format: (v) => String(Math.round(v || 0)) },
            { key: 'pieces', label: 'Pieces' },
            { key: 'bills',  label: 'Bills' },
            ...CAT_ORDER.map((slug) => ({
                key: `cat_${slug}`, label: `${CAT_LABEL(slug)} (range ₹)`,
                format: (v) => String(Math.round(v || 0)),
            })),
        ];
        downloadCsv(`sales-branches-13m-${from}-to-${to}.csv`, toCsv(rows, cols));
    };

    /* ─── Trend + totals (derived from range.trend) ────────────────────── */
    const trendWithTotal = useMemo(() => {
        const list = range?.trend || [];
        const tot  = list.reduce(
            (acc, r) => ({
                pieces: acc.pieces + (r.pieces || 0),
                bills:  acc.bills  + (r.bills  || 0),
                value:  acc.value  + (r.value  || 0),
            }),
            { pieces: 0, bills: 0, value: 0 },
        );
        const avgTicket = tot.bills > 0 ? tot.value / tot.bills : 0;
        return { list, total: { ...tot, avgTicket } };
    }, [range?.trend]);

    /* ─── Toggles + navigation ─────────────────────────────────────────── */
    const toggleBranch = (key) =>
        setOpenBranches((s) => ({ ...s, [key]: !s[key] }));
    const toggleMonth = (m) =>
        setOpenMonths((s) => ({ ...s, [m]: !s[m] }));

    /* Open RSO detail page; keep current from/to so Back returns here. */
    const openRsoDetail = (name) => {
        if (!name || name === '(UNASSIGNED)') return;
        navigate(`/sales/rso/${encodeURIComponent(name)}?from=${from}&to=${to}`);
    };
    const openBranchDetail = (code) => {
        if (!code || code === '—') return;
        navigate(`/sales/branch/${encodeURIComponent(code)}?from=${from}&to=${to}`);
    };

    /* Toggle one expanded row in the Back-date Watch panel; fetch drill
     * data on first open and cache it under the (sale_date::code) key. */
    const toggleAdjDrill = async (saleDate, code) => {
        const key = `${saleDate}::${code}`;
        const cur = adjDrill[key];
        if (cur && cur.open) {
            setAdjDrill((s) => ({ ...s, [key]: { ...s[key], open: false } }));
            return;
        }
        if (cur && cur.rows) {
            setAdjDrill((s) => ({ ...s, [key]: { ...s[key], open: true } }));
            return;
        }
        setAdjDrill((s) => ({ ...s, [key]: { open: true, busy: true, rows: null } }));
        try {
            const today = todayYMD();
            const r = await salesApi.saleAdjustmentsDrill({
                saleDate, code, detectedFrom: today, detectedTo: today,
            });
            setAdjDrill((s) => ({ ...s, [key]: { open: true, busy: false, rows: r.rows || [] } }));
        } catch (err) {
            setAdjDrill((s) => ({ ...s, [key]: { open: false, busy: false, rows: null } }));
            toast.error(getApiErrorMessage(err, 'Could not load drill-down.'));
        }
    };

    /* Reset back-date history — admin/super_admin only.
     * Truncates sales.sale_adjustments on backend, reloads dashboard data. */
    const confirmResetAdjustments = async () => {
        if (!canResetAdjustments || resetBusy) return;
        setResetBusy(true);
        try {
            const r = await salesApi.saleAdjustmentsWipe();
            toast.success(`${r.rows_before} legacy rows cleared. Fresh tracking starts now.`);
            setResetOpen(false);
            await loadCore();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Reset failed.'));
        } finally { setResetBusy(false); }
    };

    /* ═══════════════════════════════════════════════════════════════════ */
    return (
        <div className="page sales-page sales-dashboard-page">
            <section className="greet rise d1">
                <div className="label"><IconReports size={11}/> &nbsp;Sales - CEO Pulse</div>
                <h1 className="name">Sales Overview</h1>
                <p className="tag">
                    Where are we vs last month and last year? What's growing, what's falling, who's selling.
                </p>
            </section>

            {/* Date range + reload */}
            <section className="rise d2 sales-range-controls" style={{ marginBottom: 18 }}>
                <SalesDateField label="From" value={from} onChange={setFrom} />
                <SalesDateField label="To" value={to} onChange={setTo} />
                <button className="btn btn-ghost" onClick={loadCore} disabled={busy}
                        style={{ padding: '11px 16px', fontSize: 11 }}>
                    <IconRotate size={13}/> {busy ? 'Loading…' : 'Refresh'}
                </button>
            </section>

            {/* ═══════════════════════════════════════════════════════════ */}
            {/* 1.  TIME PULSE — MTD vs Last Month MTD vs Last Year MTD     */}
            {/* ═══════════════════════════════════════════════════════════ */}
            <SectionHeader accent="var(--accent)">
                Time Pulse · MTD vs last month / last year (through {prettyDate(pulse?.asOf || todayYMD())})
            </SectionHeader>
            <section className="rise d2" style={{ marginBottom: 24 }}>
                <div className="kpi-grid sales-pulse-grid">
                    {/* THIS MTD */}
                    <article className="kpi-card" style={{ borderTop: '3px solid var(--accent)' }}>
                        <div className="label">This MTD ({prettyDate(pulse?.thisMtd?.window?.from)} to {prettyDate(pulse?.thisMtd?.window?.to)})</div>
                        <div className="value" title={fmtRsFull(pulse?.thisMtd?.totals?.value)}>
                            {fmtRs(pulse?.thisMtd?.totals?.value)}
                        </div>
                        <p className="hint">
                            {fmtN(pulse?.thisMtd?.totals?.bills)} bills · {fmtN(pulse?.thisMtd?.totals?.pieces)} pieces
                            · avg <span title={fmtRsFull(pulse?.thisMtd?.totals?.avgTicket)}>{fmtRs(pulse?.thisMtd?.totals?.avgTicket)}</span>
                        </p>
                        <div style={{ marginTop: 10 }}>
                            <CategoryMixBar cats={pulse?.thisMtd?.byCategory || []} height={6} />
                        </div>
                    </article>

                    {/* LM MTD */}
                    <article className="kpi-card">
                        <div className="label">Last Month MTD ({prettyDate(pulse?.lmMtd?.window?.from)} to {prettyDate(pulse?.lmMtd?.window?.to)})</div>
                        <div className="value" title={fmtRsFull(pulse?.lmMtd?.totals?.value)}>
                            {fmtRs(pulse?.lmMtd?.totals?.value)}
                        </div>
                        <p className="hint" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span>{fmtN(pulse?.lmMtd?.totals?.bills)} bills · {fmtN(pulse?.lmMtd?.totals?.pieces)} pieces</span>
                            <span>vs this: <GrowthPill pct={pulse?.growth?.mom?.value} /></span>
                        </p>
                        <div style={{ marginTop: 10 }}>
                            <CategoryMixBar cats={pulse?.lmMtd?.byCategory || []} height={6} />
                        </div>
                    </article>

                    {/* LY MTD */}
                    <article className="kpi-card">
                        <div className="label">Last Year MTD ({prettyDate(pulse?.lyMtd?.window?.from)} to {prettyDate(pulse?.lyMtd?.window?.to)})</div>
                        <div className="value" title={fmtRsFull(pulse?.lyMtd?.totals?.value)}>
                            {fmtRs(pulse?.lyMtd?.totals?.value)}
                        </div>
                        <p className="hint" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span>{fmtN(pulse?.lyMtd?.totals?.bills)} bills · {fmtN(pulse?.lyMtd?.totals?.pieces)} pieces</span>
                            <span>vs this: <GrowthPill pct={pulse?.growth?.yoy?.value} /></span>
                        </p>
                        <div style={{ marginTop: 10 }}>
                            <CategoryMixBar cats={pulse?.lyMtd?.byCategory || []} height={6} />
                        </div>
                    </article>
                </div>

                {/* Per-category MoM + YoY growth strip */}
                <div className="panel" style={{ marginTop: 14, padding: 14 }}>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase',
                                  letterSpacing: '0.24em', marginBottom: 10, fontWeight: 600 }}>
                        Category-level growth (MTD value)
                    </div>
                    <div style={{
                        display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                        gap: 10,
                    }}>
                        {CAT_ORDER.map((slug) => {
                            const t = pulse?.thisMtd?.byCategory?.find((c) => c.slug === slug);
                            const mom = pulse?.growth?.mom?.byCategory?.find((c) => c.slug === slug)?.pct;
                            const yoy = pulse?.growth?.yoy?.byCategory?.find((c) => c.slug === slug)?.pct;
                            return (
                                <div key={slug} style={{
                                    padding: '10px 12px', border: '1px solid var(--border)',
                                    borderRadius: 8, background: '#fff',
                                }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                                        <span style={{ width: 10, height: 10, borderRadius: 2, background: CAT_COLOR(slug) }} />
                                        <strong style={{ fontSize: 13 }}>{CAT_LABEL(slug)}</strong>
                                    </div>
                                    <div style={{ fontSize: 16, fontWeight: 700, fontFamily: 'var(--font)', marginBottom: 4 }}
                                         title={fmtRsFull(t?.value)}>
                                        {fmtRs(t?.value)}
                                    </div>
                                    <div style={{ display: 'flex', gap: 14, fontSize: 11 }}>
                                        <span style={{ color: 'var(--text-muted)' }}>MoM: <GrowthPill pct={mom} /></span>
                                        <span style={{ color: 'var(--text-muted)' }}>YoY: <GrowthPill pct={yoy} /></span>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>

                {/* COMPARABLE-SET GROWTH — only showrooms present in BOTH periods.
                    Cuts out the inflation when new showrooms opened in between. */}
                {pulse?.comparable && (
                    <div className="panel" style={{ marginTop: 14, padding: 14, background: '#fffbf2' }}>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase',
                                      letterSpacing: '0.24em', marginBottom: 4, fontWeight: 600 }}>
                            Fair growth (only old showrooms counted)
                        </div>
                        <div className="sales-compare-grid">
                            <div style={{ padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 8, background: '#fff' }}>
                                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>
                                    MoM · {pulse.comparable.mom.branchCount} showrooms in both windows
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
                                    YoY · {pulse.comparable.yoy.branchCount} showrooms in both windows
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

            {/* ═══════════════════════════════════════════════════════════ */}
            {/* 2.  YESTERDAY + TODAY snapshot with main-cat ratio          */}
            {/* ═══════════════════════════════════════════════════════════ */}
            <SectionHeader>Daily Showroom Mix ({prettyDate(daily?.date || dailyDate)} vs {prettyDate(daily?.compareDate || prevDateYMD(dailyDate))})</SectionHeader>
            <section id="daily-showroom-mix" className="rise d2 panel sales-daily-mix-panel" style={{ marginBottom: 24 }}>
                <div className="panel-head sales-daily-head">
                    <div>
                        <h3>Showroom Mix</h3>
                        <p>Selected day vs previous day, with category split per showroom.</p>
                    </div>
                    <div className="sales-range-controls sales-inline-date-controls">
                        <SalesDateField label="Date" value={dailyDate} onChange={setDailyDate} />
                        <button className="btn btn-ghost" onClick={() => loadDaily(dailyDate)} disabled={busyDaily}
                                style={{ padding: '11px 16px', fontSize: 11 }}>
                            <IconRotate size={13}/> {busyDaily ? 'Loading...' : 'Refresh'}
                        </button>
                    </div>
                </div>

                <div className="sales-day-grid sales-daily-summary">
                    <article className="kpi-card">
                        <div className="label">{prettyDate(daily?.date || dailyDate)} total</div>
                        <div className="value" title={fmtRsFull(daily?.selectedDay?.totals?.value)}>
                            {fmtRs(daily?.selectedDay?.totals?.value)}
                        </div>
                        <p className="hint">{fmtN(daily?.selectedDay?.totals?.bills)} bills · {fmtN(daily?.selectedDay?.totals?.pieces)} pieces · avg <span title={fmtRsFull(daily?.selectedDay?.totals?.avgTicket)}>{fmtRs(daily?.selectedDay?.totals?.avgTicket)}</span></p>
                        <div style={{ marginTop: 10 }}>
                            <CategoryMixBar cats={daily?.selectedDay?.byCategory || []} height={10} />
                            <CategoryMixLegend cats={daily?.selectedDay?.byCategory || []} />
                        </div>
                    </article>
                    <article className="kpi-card">
                        <div className="label">{prettyDate(daily?.compareDate || prevDateYMD(dailyDate))} total</div>
                        <div className="value" title={fmtRsFull(daily?.previousDay?.totals?.value)}>
                            {fmtRs(daily?.previousDay?.totals?.value)}
                        </div>
                        <p className="hint">{fmtN(daily?.previousDay?.totals?.bills)} bills · {fmtN(daily?.previousDay?.totals?.pieces)} pieces · avg <span title={fmtRsFull(daily?.previousDay?.totals?.avgTicket)}>{fmtRs(daily?.previousDay?.totals?.avgTicket)}</span></p>
                        <div style={{ marginTop: 10 }}>
                            <CategoryMixBar cats={daily?.previousDay?.byCategory || []} height={10} />
                            <CategoryMixLegend cats={daily?.previousDay?.byCategory || []} />
                        </div>
                    </article>
                </div>

                {busyDaily && <div className="empty">Loading showroom mix...</div>}
                {!busyDaily && daily && (
                    <>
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
                                    <CategoryMixBar cats={r.byCategory || []} height={10} />
                                    <div className="sales-daily-cat-grid">
                                        {CAT_ORDER.map((slug) => {
                                            const c = catMetric(r.byCategory || [], slug);
                                            return (
                                                <div key={slug}>
                                                    <span style={{ color: CAT_COLOR(slug) }}>{CAT_LABEL(slug)}</span>
                                                    <strong>{Number(c.pct || 0).toFixed(1)}%</strong>
                                                    <small title={fmtRsFull(c.value)}>{fmtRs(c.value)}</small>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </article>
                            ))}
                            {!daily.rows?.length && <div className="empty">No showroom sales for this date.</div>}
                        </div>

                        <div className="table-wrap sales-daily-table-wrap">
                            <table className="data-table sales-daily-table">
                                <thead>
                                    <tr>
                                        <th>Showroom</th>
                                        <th className="num">{prettyDate(daily.date)}</th>
                                        <th className="num">{prettyDate(daily.compareDate)}</th>
                                        <th className="num">Growth</th>
                                        {CAT_ORDER.map((slug) => <th key={slug} className="num">{CAT_LABEL(slug)}</th>)}
                                        <th>Ratio</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {(daily.rows || []).map((r) => (
                                        <tr key={r.key || r.code || r.name || `row-${r.branchId ?? ''}`}>
                                            <td>
                                                <button type="button" className="sales-link-cell" onClick={() => openBranchDetail(r.code)}>
                                                    {r.name}
                                                </button>
                                            </td>
                                            <td className="num" title={fmtRsFull(r.value)}>{fmtRs(r.value)}</td>
                                            <td className="num" title={fmtRsFull(r.previous?.value)}>{fmtRs(r.previous?.value)}</td>
                                            <td className="num"><GrowthPill pct={r.growth} /></td>
                                            {CAT_ORDER.map((slug) => {
                                                const c = catMetric(r.byCategory || [], slug);
                                                return (
                                                    <td key={slug} className="num" title={fmtRsFull(c.value)}>
                                                        {Number(c.pct || 0).toFixed(1)}%
                                                    </td>
                                                );
                                            })}
                                            <td><CategoryMixBar cats={r.byCategory || []} height={8} /></td>
                                        </tr>
                                    ))}
                                    {!daily.rows?.length && (
                                        <tr><td colSpan={9} className="empty">No showroom sales for this date.</td></tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </>
                )}
            </section>

            {/* ═══════════════════════════════════════════════════════════ */}
            {/* 3.  CUSTOM RANGE — KPI strip + category cards               */}
            {/* ═══════════════════════════════════════════════════════════ */}
            <SectionHeader>Back-date Watch ({prettyDate(todayYMD())})</SectionHeader>
            <section className="rise d2 panel sales-adjustments-panel" style={{ marginBottom: 24 }}>
                <div className="panel-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
                    <div style={{ flex: 1, minWidth: 200 }}>
                        <h3>Sales back-dated today</h3>
                        <p>Showrooms that posted sales today for earlier dates. Net change only.</p>
                    </div>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                        {canResetAdjustments && (
                            <button type="button"
                                    onClick={() => setResetOpen(true)}
                                    className="btn btn-ghost"
                                    title="Reset back-date history (admin only)"
                                    style={{ padding: '7px 14px', fontSize: 10 }}>
                                Reset history
                            </button>
                        )}
                        <strong className="sales-adjustment-total" title={fmtRsFull(adjustments?.head?.delta_value)}>
                            {(adjustments?.head?.delta_value ?? 0) >= 0 ? '+' : '−'}
                            {fmtRs(Math.abs(adjustments?.head?.delta_value || 0))}
                        </strong>
                    </div>
                </div>
                {(() => {
                    /* Collapse late_add + removed + value_change for the same
                     * (detected, sale_date, code) into ONE net row.
                     * Filter micro-noise from SP shuffling. */
                    const NOISE_THRESHOLD = 10_000;
                    const groups = new Map();
                    for (const r of (adjustments?.rows || [])) {
                        const key = `${r.detected_business_date}::${r.sale_date}::${r.code}`;
                        if (!groups.has(key)) {
                            groups.set(key, {
                                detected: r.detected_business_date,
                                sale_date: r.sale_date,
                                code: r.code,
                                added_value: 0, removed_value: 0, changed_value: 0,
                                bills: 0,
                            });
                        }
                        const g = groups.get(key);
                        g.bills = Math.max(g.bills, Number(r.bills) || 0);
                        const v = Number(r.delta_value) || 0;
                        if (r.change_type === 'late_add')     g.added_value   += v;
                        else if (r.change_type === 'removed') g.removed_value += v;
                        else                                  g.changed_value += v;
                    }
                    const collapsed = [...groups.values()]
                        .map((g) => ({ ...g, net: g.added_value + g.removed_value + g.changed_value }))
                        .filter((g) => Math.abs(g.net) >= NOISE_THRESHOLD)
                        .sort((a, b) => Math.abs(b.net) - Math.abs(a.net));

                    if (!collapsed.length) {
                        return <div className="empty">No material back-date sales detected today.</div>;
                    }

                    return (
                        <div className="table-wrap sales-adjustments-table">
                            <table className="data-table">
                                <thead>
                                    <tr>
                                        <th></th>
                                        <th>Sale date</th>
                                        <th>Showroom</th>
                                        <th className="num">Bills</th>
                                        <th className="num">Net change</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {collapsed.map((g, i) => {
                                        const isPositive = g.net >= 0;
                                        const sign       = isPositive ? '+' : '−';
                                        const color      = isPositive ? '#16a34a' : '#dc2626';
                                        const breakdown  = `Added ${fmtRsFull(g.added_value)} · Removed ${fmtRsFull(g.removed_value)}${g.changed_value ? ' · Adjusted ' + fmtRsFull(g.changed_value) : ''}`;
                                        const drillKey   = `${g.sale_date}::${g.code}`;
                                        const drill      = adjDrill[drillKey];
                                        const isOpen     = !!drill?.open;
                                        return (
                                            <Fragment key={`${g.detected}-${g.sale_date}-${g.code}-${i}`}>
                                                <tr style={{ cursor: 'pointer' }}
                                                    onClick={() => toggleAdjDrill(g.sale_date, g.code)}
                                                    title={isOpen ? 'Hide bill-level breakdown' : 'Show bill / RSO breakdown'}>
                                                    <td style={{ width: 22 }}>
                                                        {isOpen ? <IconChevD size={11}/> : <IconChevR size={11}/>}
                                                    </td>
                                                    <td>{prettyDate(g.sale_date)}</td>
                                                    <td><strong>{g.code}</strong></td>
                                                    <td className="num">{fmtN(g.bills)}</td>
                                                    <td className="num" style={{ color, fontWeight: 700 }} title={fmtRsFull(g.net) + ' — ' + breakdown}>
                                                        {sign}{fmtRs(Math.abs(g.net))}
                                                    </td>
                                                </tr>
                                                {isOpen && (
                                                    <tr style={{ background: '#fafbfc' }}>
                                                        <td></td>
                                                        <td colSpan={4}>
                                                            {drill?.busy ? (
                                                                <div style={{ padding: '10px 6px', color: 'var(--text-muted)', fontSize: 11 }}>
                                                                    Loading bill / RSO breakdown…
                                                                </div>
                                                            ) : (drill?.rows?.length ? (
                                                                <div style={{ padding: '8px 4px 12px' }}>
                                                                    <div style={{ fontSize: 9.5, color: 'var(--text-muted)',
                                                                                  textTransform: 'uppercase', letterSpacing: '0.22em',
                                                                                  marginBottom: 6, fontWeight: 600 }}>
                                                                        Per-bill breakdown · {drill.rows.length} rows
                                                                    </div>
                                                                    <table className="data-table" style={{ background: '#fff' }}>
                                                                        <thead>
                                                                            <tr>
                                                                                <th>Bill</th>
                                                                                <th>RSO</th>
                                                                                <th className="num">+Added</th>
                                                                                <th className="num">−Removed</th>
                                                                                <th className="num">Net</th>
                                                                            </tr>
                                                                        </thead>
                                                                        <tbody>
                                                                            {drill.rows.map((d, j) => {
                                                                                const np = (d.net || 0) >= 0;
                                                                                return (
                                                                                    <tr key={`${d.invno}-${d.rso}-${j}`}>
                                                                                        <td><strong>{d.invno}</strong></td>
                                                                                        <td>{d.rso}</td>
                                                                                        <td className="num" title={fmtRsFull(d.added)}>
                                                                                            {d.added > 0 ? `+${fmtRs(d.added)}` : '—'}
                                                                                        </td>
                                                                                        <td className="num" title={fmtRsFull(d.removed)}>
                                                                                            {d.removed < 0 ? fmtRs(d.removed) : '—'}
                                                                                        </td>
                                                                                        <td className="num" style={{ color: np ? '#16a34a' : '#dc2626', fontWeight: 700 }}
                                                                                            title={fmtRsFull(d.net)}>
                                                                                            {np ? '+' : '−'}{fmtRs(Math.abs(d.net))}
                                                                                        </td>
                                                                                    </tr>
                                                                                );
                                                                            })}
                                                                        </tbody>
                                                                    </table>
                                                                </div>
                                                            ) : (
                                                                <div style={{ padding: '10px 6px', color: 'var(--text-muted)', fontSize: 11 }}>
                                                                    No per-bill data for this group.
                                                                </div>
                                                            ))}
                                                        </td>
                                                    </tr>
                                                )}
                                            </Fragment>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    );
                })()}
            </section>

            <SectionHeader>Custom Range ({prettyDate(from)} to {prettyDate(to)})</SectionHeader>
            <section className="kpi-grid rise d2" style={{ marginBottom: 18 }}>
                <article className="kpi-card">
                    <div className="label">Sale value</div>
                    <div className="value" title={fmtRsFull(range?.totals?.value)}>{fmtRs(range?.totals?.value)}</div>
                    <p className="hint">Total in selected range.</p>
                </article>
                <article className="kpi-card">
                    <div className="label">Pieces</div>
                    <div className="value">{fmtN(range?.totals?.pieces)}</div>
                    <p className="hint">Tag-level line items.</p>
                </article>
                <article className="kpi-card">
                    <div className="label">Bills</div>
                    <div className="value">{fmtN(range?.totals?.bills)}</div>
                    <p className="hint">Unique invoices.</p>
                </article>
                <article className="kpi-card">
                    <div className="label">Avg ticket</div>
                    <div className="value" title={fmtRsFull(range?.totals?.avgTicket)}>{fmtRs(range?.totals?.avgTicket)}</div>
                    <p className="hint">Per-bill average.</p>
                </article>
                <article className="kpi-card">
                    <div className="label">Showrooms</div>
                    <div className="value">{fmtN(range?.totals?.branches)}</div>
                    <p className="hint">Branches with sales.</p>
                </article>
                <article className="kpi-card">
                    <div className="label">RSOs active</div>
                    <div className="value">{fmtN(range?.totals?.rsos)}</div>
                    <p className="hint">{fmtN(range?.totals?.newCustRows)} new · {fmtN(range?.totals?.existingCustRows)} existing</p>
                </article>
            </section>

            {/* Category cards (clickable) */}
            <section className="rise d3" style={{ marginBottom: 18 }}>
                <div className="cat-grid">
                    {(range?.categories || []).map((c) => {
                        const Icon = CAT_ICON[c.slug] || IconBox;
                        return (
                            <Link key={c.key} to={CAT_ROUTE(c.slug)} className="cat-card">
                                <div className="cat-head">
                                    <span className="cat-icon"><Icon size={16}/></span>
                                    <span className="cat-label">{c.label}</span>
                                    <span className="cat-arrow">›</span>
                                </div>
                                <div className="cat-stats">
                                    <div className="cat-stat">
                                        <span className="cs-num" title={fmtRsFull(c.value)}>{fmtRs(c.value)}</span>
                                        <span className="cs-unit">sale value</span>
                                    </div>
                                    <div className="cat-stat">
                                        <span className="cs-num">{fmtN(c.pieces)}</span>
                                        <span className="cs-unit">pieces</span>
                                    </div>
                                </div>
                                {c.pieces > 0 ? (
                                    <div className="cat-age-meta">
                                        <span className="age-pill is-fresh">{Number(c.pct || 0).toFixed(1)}%</span>
                                        <span className="cat-avg">avg <span title={fmtRsFull(c.avgTicket)}>{fmtRs(c.avgTicket)}</span></span>
                                    </div>
                                ) : (
                                    <div className="cat-empty">No sales in this range.</div>
                                )}
                            </Link>
                        );
                    })}
                </div>
            </section>

            {/* ═══════════════════════════════════════════════════════════ */}
            {/* 4.  13-MONTH TREND — expandable per month + TOTAL footer    */}
            {/* ═══════════════════════════════════════════════════════════ */}
            <section className="rise d3 panel" style={{ marginBottom: 18 }}>
                <div className="panel-head">
                    <h3>Monthly Trend (13 months)</h3>
                    <p>Click a month for showroom-wise breakdown. Rolled-up total at the bottom.</p>
                </div>
                <div className="table-wrap">
                    <table className="data-table sales-trend-table">
                        <thead>
                            <tr>
                                <th>Month</th>
                                <th className="num">Pieces</th>
                                <th className="num">Bills</th>
                                <th className="num">Sale value</th>
                                <th className="num">Avg ticket</th>
                            </tr>
                        </thead>
                        <tbody>
                            {trendWithTotal.list.map((t) => {
                                const open = !!openMonths[t.month];
                                /* Derive per-showroom slice for this month from grid.rows. */
                                const rowsForMonth = (grid?.rows || [])
                                    .map((b) => {
                                        const m = (b.monthly || []).find((x) => x.month === t.month);
                                        return {
                                            code: b.code, name: b.name,
                                            value: m?.value || 0,
                                            pieces: m?.pieces || 0,
                                            bills: m?.bills || 0,
                                        };
                                    })
                                    .filter((r) => r.value > 0 || r.pieces > 0)
                                    .sort((a, b) => b.value - a.value);
                                return (
                                    <Fragment key={t.month}>
                                        <tr style={{ cursor: 'pointer' }} onClick={() => toggleMonth(t.month)}>
                                            <td>
                                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                                                    {open ? <IconChevD size={12}/> : <IconChevR size={12}/>}
                                                    <strong>{prettyMonth(t.month)}</strong>
                                                </span>
                                            </td>
                                            <td className="num">{fmtN(t.pieces)}</td>
                                            <td className="num">{fmtN(t.bills)}</td>
                                            <td className="num" title={fmtRsFull(t.value)}>{fmtRs(t.value)}</td>
                                            <td className="num" title={fmtRsFull(t.avgTicket)}>{fmtRs(t.avgTicket)}</td>
                                        </tr>
                                        {open && (
                                            <tr style={{ background: '#fafbfc' }}>
                                                <td colSpan={5}>
                                                    <div style={{ padding: '8px 6px 12px' }}>
                                                        <div style={{ fontSize: 9.5, color: 'var(--text-muted)',
                                                                       textTransform: 'uppercase', letterSpacing: '0.22em',
                                                                       marginBottom: 8, fontWeight: 600 }}>
                                                            {prettyMonth(t.month)} — showroom breakdown
                                                        </div>
                                                        {rowsForMonth.length ? (
                                                            <>
                                                                <CategoryMixBar cats={t.byCategory || []} height={8} />
                                                                <CategoryMixLegend cats={t.byCategory || []} />
                                                                <table className="data-table" style={{ marginTop: 10, background: '#fff' }}>
                                                                    <thead>
                                                                        <tr>
                                                                            <th>Showroom</th>
                                                                            <th className="num">Sale value</th>
                                                                            <th className="num">Share %</th>
                                                                            <th className="num">Pieces</th>
                                                                            <th className="num">Bills</th>
                                                                        </tr>
                                                                    </thead>
                                                                    <tbody>
                                                                        {rowsForMonth.map((r) => {
                                                                            const pct = t.value > 0 ? (r.value / t.value) * 100 : 0;
                                                                            return (
                                                                                <tr key={`${t.month}-${r.code}`}>
                                                                                    <td>
                                                                                        <strong>{r.code}</strong>
                                                                                        {r.name && <span style={{ color: 'var(--text-muted)', marginLeft: 5 }}>— {r.name}</span>}
                                                                                    </td>
                                                                                    <td className="num" title={fmtRsFull(r.value)}>{fmtRs(r.value)}</td>
                                                                                    <td className="num">{pct.toFixed(1)}%</td>
                                                                                    <td className="num">{fmtN(r.pieces)}</td>
                                                                                    <td className="num">{fmtN(r.bills)}</td>
                                                                                </tr>
                                                                            );
                                                                        })}
                                                                    </tbody>
                                                                </table>
                                                            </>
                                                        ) : (
                                                            <div style={{ color: 'var(--text-muted)', fontSize: 11 }}>
                                                                Showroom data load nahi hua — Showroom Trend grid se aata hai.
                                                            </div>
                                                        )}
                                                    </div>
                                                </td>
                                            </tr>
                                        )}
                                    </Fragment>
                                );
                            })}
                            {!trendWithTotal.list.length && (
                                <tr><td colSpan={5} className="empty">No data.</td></tr>
                            )}
                        </tbody>
                        {trendWithTotal.list.length > 0 && (
                            <tfoot>
                                <tr style={{ background: '#f8fafc', fontWeight: 700 }}>
                                    <td><strong>TOTAL (13 months)</strong></td>
                                    <td className="num">{fmtN(trendWithTotal.total.pieces)}</td>
                                    <td className="num">{fmtN(trendWithTotal.total.bills)}</td>
                                    <td className="num" title={fmtRsFull(trendWithTotal.total.value)}>{fmtRs(trendWithTotal.total.value)}</td>
                                    <td className="num" title={fmtRsFull(trendWithTotal.total.avgTicket)}>{fmtRs(trendWithTotal.total.avgTicket)}</td>
                                </tr>
                            </tfoot>
                        )}
                    </table>
                </div>
            </section>

            {/* ═══════════════════════════════════════════════════════════ */}
            {/* 5.  SHOWROOM × 13-month GRID (expandable with cat ratio)    */}
            {/* ═══════════════════════════════════════════════════════════ */}
            <section className="rise d3 panel" style={{ marginBottom: 18 }}>
                <div className="panel-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <div>
                        <h3>Showroom Trend (last 13 months)</h3>
                        <p>Newest month first. Click the chevron to expand category mix; click the code to open the showroom profile.</p>
                    </div>
                    {allowExport && (
                        <button className="btn-download" onClick={exportBranchesGrid}>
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
                                const key  = `${r.branchId ?? 0}::${r.code}`;
                                const open = !!openBranches[key];
                                const clickable = r.code && r.code !== '—';
                                return (
                                    <Fragment key={key}>
                                        <tr>
                                            <td>
                                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                                                    <span onClick={(e) => { e.stopPropagation(); toggleBranch(key); }}
                                                          style={{ cursor: 'pointer', display: 'inline-flex' }}
                                                          title="Toggle category mix">
                                                        {open ? <IconChevD size={12}/> : <IconChevR size={12}/>}
                                                    </span>
                                                    <span onClick={() => clickable && openBranchDetail(r.code)}
                                                          style={{ cursor: clickable ? 'pointer' : 'default' }}
                                                          title={clickable ? 'Open showroom profile' : ''}>
                                                        <strong style={{ color: clickable ? 'var(--accent)' : 'inherit' }}>{r.code}</strong>
                                                        {r.name && <span style={{ color: 'var(--text-muted)', marginLeft: 6 }}>— {r.name}</span>}
                                                    </span>
                                                </span>
                                            </td>
                                            {r.monthly.map((m) => (
                                                <td key={m.month} className="num"
                                                    title={`${m.month} · ${fmtRsFull(m.value)}`}>
                                                    {m.value > 0 ? fmtRs(m.value) : '—'}
                                                </td>
                                            ))}
                                            <td className="num" style={{ background: '#f8fafc', fontWeight: 700 }}
                                                title={fmtRsFull(r.total.value)}>
                                                {fmtRs(r.total.value)}
                                            </td>
                                        </tr>
                                        {open && (
                                            <tr style={{ background: '#fafbfc' }}>
                                                <td colSpan={(grid?.months?.length || 0) + 2}>
                                                    <div style={{ padding: '8px 6px 12px' }}>
                                                        <div style={{ fontSize: 11, color: 'var(--text-muted)',
                                                                       textTransform: 'uppercase', letterSpacing: '0.2em',
                                                                       marginBottom: 8, fontWeight: 600 }}>
                                                            Category mix for {prettyDate(from)} to {prettyDate(to)}
                                                        </div>
                                                        <CategoryMixBar cats={r.byCategory || []} height={12} />
                                                        <CategoryMixLegend cats={r.byCategory || []} />
                                                    </div>
                                                </td>
                                            </tr>
                                        )}
                                    </Fragment>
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

            {/* ═══════════════════════════════════════════════════════════ */}
            {/* 6.  RSO LEADERBOARD with category-mix bar                   */}
            {/* ═══════════════════════════════════════════════════════════ */}
            <section className="rise d3 panel" style={{ marginBottom: 18 }}>
                <div className="panel-head">
                    <h3>RSO Performance — with category mix</h3>
                    <p>Who sold how much in the selected range. Each row shows their gold / diamond / pjws / others split.</p>
                </div>
                <div className="report-controls" style={{ marginBottom: 12, alignItems: 'flex-end' }}>
                    <div className="ds-sort">
                        <span className="ds-sort-label">Sort by</span>
                        <div className="seg-toggle">
                            <button type="button" className={`seg-btn ${rsSortBy === 'value' ? 'is-on' : ''}`}
                                    onClick={() => setRsSortBy('value')}>Value</button>
                            <button type="button" className={`seg-btn ${rsSortBy === 'pieces' ? 'is-on' : ''}`}
                                    onClick={() => setRsSortBy('pieces')}>Pieces</button>
                            <button type="button" className={`seg-btn ${rsSortBy === 'avg_ticket' ? 'is-on' : ''}`}
                                    onClick={() => setRsSortBy('avg_ticket')}>Avg ticket</button>
                        </div>
                    </div>
                    <label className="date-field" style={{ flex: 2, minWidth: 220 }}>
                        <span>Search RSO</span>
                        <div className="search-control">
                            <input type="text" placeholder="RSO name..."
                                   value={rsQ} onChange={(e) => setRsQ(e.target.value)} />
                            <span><IconSearch size={14}/></span>
                        </div>
                    </label>
                    <button className="btn btn-ghost" onClick={() => loadRs(rsPage)} disabled={busyRs}
                            style={{ padding: '11px 16px', fontSize: 11 }}>
                        <IconRotate size={13}/> {busyRs ? 'Loading…' : 'Reload'}
                    </button>
                    {allowExport && (
                        <button className="btn-download" onClick={exportRsos}
                                disabled={busyExport === 'rsos'}>
                            <IconDownload size={13}/> {busyExport === 'rsos' ? 'Exporting…' : 'Download CSV'}
                        </button>
                    )}
                </div>
                {busyRs && !rs && <div className="empty">Loading RSOs…</div>}
                {rs && (
                    <>
                        <div className="result-meta" style={{ marginBottom: 8 }}>
                            <span><strong>{fmtN(rs.total)}</strong> RSOs</span>
                            {rsDQ && <span>matching "{rsDQ}"</span>}
                            <span>Showing {rs.rows.length} on this page</span>
                        </div>
                        <div className={`table-wrap ${busyRs ? 'is-busy' : ''}`}>
                            <table className="data-table sales-rso-table">
                                <thead>
                                    <tr>
                                        <th>RSO</th>
                                        <th>Showroom (now)</th>
                                        <th className="num">Pieces</th>
                                        <th className="num">Bills</th>
                                        <th className="num">Sale value</th>
                                        <th className="num">Share</th>
                                        <th className="num">Avg ticket</th>
                                        <th style={{ minWidth: 220 }}>Category mix</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {(rs.rows || []).map((r, i) => {
                                        const clickable = r.name && r.name !== '(UNASSIGNED)';
                                        return (
                                            <tr key={`${r.name || '_'}-${i}`}
                                                onClick={() => clickable && openRsoDetail(r.name)}
                                                style={{ cursor: clickable ? 'pointer' : 'default' }}
                                                title={clickable ? 'Click for 13-month profile' : ''}>
                                                <td><strong style={{ color: clickable ? 'var(--accent)' : 'inherit' }}>{r.name}</strong></td>
                                                <td>
                                                    {r.currentBranch ? (
                                                        <span title={r.currentBranch.name || r.currentBranch.code}
                                                              style={{
                                                                  display: 'inline-block', padding: '2px 7px',
                                                                  background: '#f1f5f9', borderRadius: 4,
                                                                  fontSize: 11, fontWeight: 600,
                                                              }}>{r.currentBranch.code}</span>
                                                    ) : <span style={{ color: 'var(--text-muted)' }}>—</span>}
                                                </td>
                                                <td className="num">{fmtN(r.pieces)}</td>
                                                <td className="num">{fmtN(r.bills)}</td>
                                                <td className="num" title={fmtRsFull(r.value)}>{fmtRs(r.value)}</td>
                                                <td className="num">{Number(r.pct || 0).toFixed(1)}%</td>
                                                <td className="num" title={fmtRsFull(r.avgTicket)}>{fmtRs(r.avgTicket)}</td>
                                                <td>
                                                    <CategoryMixBar cats={r.byCategory || []} height={8} />
                                                    <CategoryMixLegend cats={r.byCategory || []} compact />
                                                </td>
                                            </tr>
                                        );
                                    })}
                                    {(!rs.rows || rs.rows.length === 0) && (
                                        <tr><td colSpan={8} className="empty">No RSOs found.</td></tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                        {rs.total > 0 && (
                            <Pagination page={rs.page} pages={rs.pages} total={rs.total}
                                        perPage={rs.perPage} onPage={handleRsPage}
                                        onPerPage={(v) => { setRsPage(1); setRsPerPage(v); }} />
                        )}
                    </>
                )}
            </section>

            {/* Reset back-date history confirmation (admin / super_admin only) */}
            <ConfirmDialog
                open={resetOpen}
                title="Reset back-date history?"
                message="All back-date change records will be cleared. Sales totals stay intact. Tracking restarts from the next sync."
                confirmLabel="Reset"
                cancelLabel="Cancel"
                tone="danger"
                busy={resetBusy}
                onConfirm={confirmResetAdjustments}
                onCancel={() => !resetBusy && setResetOpen(false)}
            />
        </div>
    );
};

export default SalesDashboard;
