/* Sales Overview — the MD's console.
 *
 * Answers, in order: TOTAL kitna hua (vs last month / last year),
 * category ratio, SHOWROOM-wise (code-keyed), VENDOR contribution,
 * RSO performance (emp_code-keyed) — all for any date range.
 *
 * Data: /sales/pulse (comparisons) + /sales/insights (totals, categories,
 * daily trend) + /sales/showrooms-range (code-keyed, cat mix) +
 * /sales/vendors + /sales/rsos (emp_code, cat mix, current branch).
 * All endpoints are branch-scoped server-side for non-admin roles.
 *
 * UI contract (owner mandate): compact toolbar (no space-hogging picker),
 * shared KpiCard only, every section collapsible, paginated lists, no
 * stray divider lines — rhythm comes from card gaps + consistent padding.
 * Styles: styles/sales-overview.css (.sov-* namespace).
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { salesApi } from '../../api/sales.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { compactRs, fullRs, fullN, formatPct, prettyDate } from '../../utils/numberFormat.js';
import { withoutAdminRso } from '../../utils/rso.js';
import { KpiCard, BrandLoader, SectionCard as Section, Pager, AppSearchBar } from '../../components/shared/index.js';
import { AsyncContentRegion, BarListSkeleton } from '../../components/ui/AsyncContentRegion.jsx';
import {
    IconRefresh,
    IconLayers, IconReports, IconRing, IconBox,
} from '../../components/ui/Icons.jsx';

/* ─── Category palette — one source for every mix bar on this page ──── */
const CATS = [
    { slug: 'gold-plain',        label: 'Gold Plain', color: '#f59e0b' },
    { slug: 'diamond-jewellery', label: 'Diamond',    color: '#06b6d4' },
    { slug: 'pjws',              label: 'PJWS',       color: '#f43f5e' },
    { slug: 'others',            label: 'Others',     color: '#8b5cf6' },
];
/* The API speaks two slug dialects: insights.categories uses short slugs
   (diamond / other) while byCategory rows use canonical ones
   (diamond-jewellery / others). Alias both to one palette. */
const CAT_BY_SLUG = {
    ...Object.fromEntries(CATS.map((c) => [c.slug, c])),
    diamond: CATS[1],
    other:   CATS[3],
};

/* ─── Date helpers ──────────────────────────────────────────────────── */
const ymd = (d) => {
    const x = new Date(d);
    return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};
const todayYMD     = () => ymd(new Date());
const firstOfMonth = () => { const d = new Date(); d.setDate(1); return ymd(d); };
const lastMonthRange = () => {
    const d = new Date(); d.setDate(1); d.setDate(0);          // last day of prev month
    const to = ymd(d); d.setDate(1);
    return { from: ymd(d), to };
};
const fyStart = () => {
    const d = new Date();
    const fy = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
    return `${fy}-04-01`;
};

const PRESETS = [
    { key: 'today', label: 'Today',      range: () => ({ from: todayYMD(), to: todayYMD() }) },
    { key: 'mtd',   label: 'This Month', range: () => ({ from: firstOfMonth(), to: todayYMD() }) },
    { key: 'lm',    label: 'Last Month', range: lastMonthRange },
    { key: 'fy',    label: 'This FY',    range: () => ({ from: fyStart(), to: todayYMD() }) },
];
const presetFor = (from, to) =>
    PRESETS.find((p) => { const r = p.range(); return r.from === from && r.to === to; })?.key || 'custom';

/* ─── Tiny shared pieces (page-local) ───────────────────────────────── */

/* Horizontal share bar — value as % of the section's max/total. */
const ShareBar = ({ pct }) => (
    <span className="sov-sharebar" aria-hidden>
        <span className="sov-sharebar__fill" style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
    </span>
);

/* Stacked category-mix strip (uses byCategory rows from the API). */
const MixStrip = ({ mix, title }) => {
    const parts = (mix || []).filter((m) => Number(m.value) > 0);
    if (!parts.length) return <span className="sov-mix sov-mix--empty" aria-hidden />;
    return (
        <span className="sov-mix" title={title} aria-hidden>
            {parts.map((m) => (
                <span
                    key={m.slug}
                    className="sov-mix__seg"
                    style={{ width: `${m.pct}%`, background: CAT_BY_SLUG[m.slug]?.color || '#94a3b8' }}
                />
            ))}
        </span>
    );
};

const mixTitle = (mix) =>
    (mix || [])
        .filter((m) => Number(m.value) > 0)
        .map((m) => `${CAT_BY_SLUG[m.slug]?.label || m.slug} ${compactRs(m.value)} (${m.pct}%)`)
        .join(' · ');

/* Category colour legend — shown under EVERY table that renders MixStrips. */
const CatLegend = () => (
    <div className="sov-legend" aria-hidden>
        {CATS.map((c) => (
            <span key={c.slug} className="sov-legend__item">
                <span className="sov-legend__dot" style={{ background: c.color }} />{c.label}
            </span>
        ))}
    </div>
);

/* Section + Pager are the shared SectionCard/Pager components — one
   wrapper everywhere so every report page has identical rhythm. */

/* ─── Page ──────────────────────────────────────────────────────────── */

export const SalesDashboard = () => {
    usePageHeaderSet({
        label: 'Sales',
        title: 'Sales Overview',
        tag: 'Total, showroom-wise, vendor contribution and RSO performance for any range.',
    });

    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();

    /* Dates persist in the URL so Back from a drill page restores them. */
    const [from, setFrom] = useState(searchParams.get('from') || firstOfMonth());
    const [to, setTo]     = useState(searchParams.get('to')   || todayYMD());
    const preset = presetFor(from, to);

    const [pulse, setPulse]         = useState(null);
    const [overview, setOverview]   = useState(null);
    const [showrooms, setShowrooms] = useState(null);
    const [busyCore, setBusyCore]   = useState(true);

    const [vend, setVend]         = useState(null);
    const [vendPage, setVendPage] = useState(1);
    const [busyVend, setBusyVend] = useState(false);

    const [rs, setRs]             = useState(null);
    const [rsPage, setRsPage]     = useState(1);
    const [rsQ, setRsQ]           = useState('');
    const [rsDQ, setRsDQ]         = useState('');
    const [busyRs, setBusyRs]     = useState(false);

    const [lastSyncAt, setLastSyncAt] = useState(null);
    const refreshSeq = useRef(0);

    useEffect(() => {
        setSearchParams({ from, to }, { replace: true });
    }, [from, to, setSearchParams]);

    /* ── loaders ── */
    const loadCore = async () => {
        const seq = ++refreshSeq.current;
        setBusyCore(true);
        try {
            const [p, o, s] = await Promise.all([
                salesApi.pulse({ from, to }),
                salesApi.overview({ from, to }),
                salesApi.showroomsByRange({ from, to, page: 1, perPage: 50 }),
            ]);
            if (seq !== refreshSeq.current) return;
            setPulse(p); setOverview(o); setShowrooms(s);
            setLastSyncAt(new Date());
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load sales overview.'));
        } finally {
            if (seq === refreshSeq.current) setBusyCore(false);
        }
    };

    const loadVendors = async (page = vendPage) => {
        setBusyVend(true);
        try {
            const v = await salesApi.vendors({ from, to, page, perPage: 8, sortBy: 'value' });
            setVend(v);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load vendors.'));
        } finally { setBusyVend(false); }
    };

    const loadRsos = async (page = rsPage) => {
        setBusyRs(true);
        try {
            const r = await salesApi.rsos({
                from, to, page, perPage: 10, q: rsDQ,
                sortBy: 'value', withMix: 1, withBranch: 1,
            });
            /* ADMIN (shared counter login) is not an RSO — the backend now
               excludes it too; this guard covers the not-yet-deployed API. */
            setRs({ ...r, rows: withoutAdminRso(r.rows) });
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load RSOs.'));
        } finally { setBusyRs(false); }
    };

    useEffect(() => { loadCore(); /* eslint-disable-line */ }, [from, to]);
    useEffect(() => { setVendPage(1); loadVendors(1); /* eslint-disable-line */ }, [from, to]);
    useEffect(() => { const t = setTimeout(() => setRsDQ(rsQ.trim()), 250); return () => clearTimeout(t); }, [rsQ]);
    useEffect(() => { setRsPage(1); loadRsos(1); /* eslint-disable-line */ }, [from, to, rsDQ]);

    const refreshAll = () => { loadCore(); loadVendors(vendPage); loadRsos(rsPage); };

    const applyPreset = (p) => { const r = p.range(); setFrom(r.from); setTo(r.to); };

    /* ── derived ── */
    const totals = overview?.totals;
    const g      = pulse?.growth;

    const avgTicketMoM = useMemo(() => {
        const a = pulse?.thisMtd?.totals?.avgTicket, b = pulse?.lmMtd?.totals?.avgTicket;
        if (!a || !b) return null;
        return ((a - b) / b) * 100;
    }, [pulse]);

    const catRows = useMemo(() => (overview?.categories || []).map((c) => ({
        ...c,
        meta: c.slug === 'diamond'
            ? `${fullN(c.dmdCarat, 1)} ct`
            : `${fullN(c.netWeight, 0)} g`,
    })), [overview]);

    const maxShowroom = useMemo(
        () => Math.max(1, ...(showrooms?.rows || []).map((r) => Number(r.value) || 0)),
        [showrooms],
    );

    /* TOTAL footer for the showroom grid (owner mandate: decision numbers
       carry a TOTAL row). Mix aggregates by_category across showrooms. */
    const showroomTotals = useMemo(() => {
        const rows = showrooms?.rows;
        if (!rows?.length) return null;
        const sum = (k) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
        const value = sum('value'), pieces = sum('pieces'), bills = sum('bills');
        const byCat = {};
        rows.forEach((r) => (r.by_category || []).forEach((m) => {
            byCat[m.slug] = (byCat[m.slug] || 0) + (Number(m.value) || 0);
        }));
        const mix = Object.entries(byCat).map(([slug, v]) => ({
            slug, value: v, pct: value ? +((v / value) * 100).toFixed(1) : 0,
        }));
        return { value, pieces, bills, avgTicket: bills ? value / bills : 0, mix };
    }, [showrooms]);
    const maxVendor = useMemo(
        () => Math.max(1, ...(vend?.rows || []).map((r) => Number(r.value) || 0)),
        [vend],
    );
    const maxRso = useMemo(
        () => Math.max(1, ...(rs?.rows || []).map((r) => Number(r.value) || 0)),
        [rs],
    );

    const daily = overview?.dailyTrend || [];
    const maxDaily = Math.max(1, ...daily.map((d) => Number(d.value) || 0));

    const openBranch = (code) => navigate(`/sales/branch/${encodeURIComponent(code)}?from=${from}&to=${to}`);
    const openRso    = (row)  => {
        const slug = row.emp_code ? `${row.name}-${row.emp_code}` : row.name;
        navigate(`/sales/rso/${encodeURIComponent(slug)}?from=${from}&to=${to}`);
    };

    const rangeLabel = `${prettyDate(from)} → ${prettyDate(to)}`;

    /* ── render ── */
    return (
        <div className="page sov">

            {/* ── Toolbar — one slim row: presets · custom dates · refresh ── */}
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
                        type="date" className="sov-date" value={to} min={from} max={todayYMD()}
                        onChange={(e) => e.target.value && setTo(e.target.value)}
                        aria-label="To date"
                    />
                </div>

                <div className="sov-toolbar__end">
                    {lastSyncAt && (
                        <span className="sov-toolbar__sync" title="Last refreshed">
                            {lastSyncAt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                        </span>
                    )}
                    <button
                        type="button"
                        className={`sov-iconbtn ${busyCore ? 'is-busy' : ''}`}
                        onClick={refreshAll}
                        disabled={busyCore}
                        aria-label="Refresh"
                        title="Refresh"
                    >
                        <IconRefresh size={15} />
                    </button>
                </div>
            </div>

            {/* ONE Brand loader for the whole page, gated on data EXISTENCE —
               gating on `busyCore` flashes ₹0 KPIs on the first paint. The
               vendor/RSO sections below use skeletons, never a 2nd loader. */}
            {!overview ? (
                <BrandLoader label="Loading sales overview…" className="sov-pageloader" />
            ) : (
            <>
            {/* ── KPI row — the MD's first four answers ── */}
            <div className="sov-kpis">
                <KpiCard
                    accent="indigo"
                    icon={<IconReports size={16} />}
                    label="Total Sale"
                    value={compactRs(totals?.value)}
                    title={fullRs(totals?.value)}
                    sub={`${fullN(totals?.bills)} bills · ${fullN(totals?.pieces)} pcs`}
                    deltas={[
                        { value: g?.mom?.value, label: 'vs LM' },
                        { value: g?.yoy?.value, label: 'vs LY' },
                    ]}
                />
                <KpiCard
                    accent="violet"
                    icon={<IconRing size={16} />}
                    label="Avg Ticket"
                    value={compactRs(totals?.avgTicket)}
                    title={fullRs(totals?.avgTicket)}
                    sub={`${fullN(totals?.rsos)} RSOs · ${fullN(totals?.branches)} showrooms`}
                    deltas={avgTicketMoM == null ? [] : [{ value: avgTicketMoM, label: 'vs LM' }]}
                />
                <KpiCard
                    accent="blue"
                    icon={<IconLayers size={16} />}
                    label="Last Month · same dates"
                    value={compactRs(pulse?.lmMtd?.totals?.value)}
                    title={fullRs(pulse?.lmMtd?.totals?.value)}
                    sub={pulse?.lmMtd?.totals
                        ? `${fullN(pulse.lmMtd.totals.bills)} bills · ${fullN(pulse.lmMtd.totals.pieces)} pcs`
                        : ''}
                />
                <KpiCard
                    accent="emerald"
                    icon={<IconBox size={16} />}
                    label="Last Year · same dates"
                    value={compactRs(pulse?.lyMtd?.totals?.value)}
                    title={fullRs(pulse?.lyMtd?.totals?.value)}
                    sub={pulse?.comparable?.yoy
                        ? `like-for-like ${formatPct(pulse.comparable.yoy.growth?.value)} (${pulse.comparable.yoy.branchCount} showrooms)`
                        : pulse?.lyMtd?.totals
                            ? `${fullN(pulse.lyMtd.totals.bills)} bills · ${fullN(pulse.lyMtd.totals.pieces)} pcs`
                            : ''}
                />
            </div>

            {/* ── Category ratio ── */}
            <Section
                id="sov-cats"
                title="Category Mix"
                sub={rangeLabel}
            >
                <div className="sov-cats">
                    {catRows.map((c) => (
                        <div key={c.slug} className="sov-cats__row">
                            <span className="sov-cats__dot" style={{ background: CAT_BY_SLUG[c.slug]?.color }} aria-hidden />
                            <span className="sov-cats__name">{c.label}</span>
                            <span className="sov-cats__bar">
                                <span
                                    className="sov-cats__fill"
                                    style={{ width: `${c.pct}%`, background: CAT_BY_SLUG[c.slug]?.color }}
                                />
                            </span>
                            <span className="sov-cats__val" title={fullRs(c.value)}>{compactRs(c.value)}</span>
                            <span className="sov-cats__pct">{formatPct(c.pct)}</span>
                            <span className="sov-cats__meta">{fullN(c.pieces)} pcs · {c.meta}</span>
                        </div>
                    ))}
                </div>
            </Section>

            {/* ── Showroom-wise (code-keyed) ── */}
            <Section
                id="sov-showrooms"
                title="Showroom Performance"
                sub={`${showrooms?.total ?? 0} showrooms · ${rangeLabel}`}
            >
                <div className="sov-table sov-table--showrooms" role="table" aria-label="Showroom performance">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader">Showroom</span>
                        <span role="columnheader" className="num">Sale</span>
                        <span role="columnheader" className="num">Share</span>
                        <span role="columnheader" className="num hide-md">Pieces</span>
                        <span role="columnheader" className="num hide-md">Bills</span>
                        <span role="columnheader" className="num hide-sm">Avg ticket</span>
                        <span role="columnheader" className="hide-sm">Category mix</span>
                    </div>
                    {(showrooms?.rows || []).map((r) => (
                        <button
                            type="button"
                            key={r.branch_code}
                            className="sov-tr sov-tr--click"
                            role="row"
                            onClick={() => openBranch(r.branch_code)}
                            title={`Open ${r.branch_name}`}
                        >
                            <span className="sov-entity" role="cell">
                                <span className="sov-code">{r.branch_code}</span>
                                <span className="sov-entity__name">{r.branch_name}</span>
                            </span>
                            <span className="num strong" role="cell" title={fullRs(r.value)}>{compactRs(r.value)}</span>
                            <span className="num" role="cell">
                                <ShareBar pct={(r.value / maxShowroom) * 100} />
                                {formatPct(r.ratio_pct)}
                            </span>
                            <span className="num hide-md" role="cell">{fullN(r.pieces)}</span>
                            <span className="num hide-md" role="cell">{fullN(r.bills)}</span>
                            <span className="num hide-sm" role="cell">{compactRs(r.avg_ticket)}</span>
                            <span className="hide-sm" role="cell">
                                <MixStrip mix={r.by_category} title={mixTitle(r.by_category)} />
                            </span>
                        </button>
                    ))}
                    {showroomTotals && (
                        <div className="sov-tr sov-tr--total" role="row">
                            <span className="sov-entity" role="cell">
                                <span className="sov-totallabel">Total</span>
                            </span>
                            <span className="num strong" role="cell" title={fullRs(showroomTotals.value)}>
                                {compactRs(showroomTotals.value)}
                            </span>
                            <span className="num" role="cell">100%</span>
                            <span className="num hide-md" role="cell">{fullN(showroomTotals.pieces)}</span>
                            <span className="num hide-md" role="cell">{fullN(showroomTotals.bills)}</span>
                            <span className="num hide-sm" role="cell" title={fullRs(showroomTotals.avgTicket)}>
                                {compactRs(showroomTotals.avgTicket)}
                            </span>
                            <span className="hide-sm" role="cell">
                                <MixStrip mix={showroomTotals.mix} title={mixTitle(showroomTotals.mix)} />
                            </span>
                        </div>
                    )}
                </div>
                <CatLegend />
            </Section>

            {/* ── Vendor contribution ── */}
            <Section
                id="sov-vendors"
                title="Vendor Contribution"
                sub={vend ? `${vend.total} vendors · sold in range` : 'loading…'}
                right={<Pager page={vend?.page || 1} pages={vend?.pages || 1} busy={busyVend} onPage={(p) => { setVendPage(p); loadVendors(p); }} />}
            >
                {/* Section-level load → skeleton (page loader may still be
                   the only BrandLoader; never two at once). */}
                <AsyncContentRegion
                    busy={busyVend}
                    ready={!!vend}
                    minHeight={300}
                    skeleton={<BarListSkeleton rows={8} />}
                >
                {vend && (
                <div className={`sov-table sov-table--vendors ${busyVend ? 'is-busy' : ''}`} role="table" aria-label="Vendor contribution">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader">Vendor</span>
                        <span role="columnheader" className="num">Sale</span>
                        <span role="columnheader" className="num">Share</span>
                        <span role="columnheader" className="num hide-md">Pieces</span>
                        <span role="columnheader" className="num hide-md">Bills</span>
                        <span role="columnheader" className="num hide-sm">Weight</span>
                    </div>
                    {(vend?.rows || []).map((r, i) => (
                        <div key={r.key} className="sov-tr" role="row">
                            <span className="sov-entity" role="cell">
                                <span className="sov-rank">{(vend.page - 1) * vend.perPage + i + 1}</span>
                                <span className="sov-entity__name" title={r.name}>{r.name}</span>
                            </span>
                            <span className="num strong" role="cell" title={fullRs(r.value)}>{compactRs(r.value)}</span>
                            <span className="num" role="cell">
                                <ShareBar pct={(r.value / maxVendor) * 100} />
                                {formatPct(r.pct)}
                            </span>
                            <span className="num hide-md" role="cell">{fullN(r.pieces)}</span>
                            <span className="num hide-md" role="cell">{fullN(r.bills)}</span>
                            <span className="num hide-sm" role="cell">
                                {r.dmdCarat > 0 ? `${fullN(r.dmdCarat, 1)} ct` : `${fullN(r.netWeight, 0)} g`}
                            </span>
                        </div>
                    ))}
                </div>
                )}
                </AsyncContentRegion>
            </Section>

            {/* ── RSO performance (emp_code-keyed) ── */}
            <Section
                id="sov-rsos"
                title="RSO Performance"
                sub={rs ? `${rs.total} RSOs · by emp code` : 'loading…'}
                right={
                    <div className="sov-rso-tools">
                        <AppSearchBar
                            value={rsQ}
                            onChange={setRsQ}
                            placeholder="Search name / emp code…"
                            ariaLabel="Search RSOs"
                        />
                        <Pager page={rs?.page || 1} pages={rs?.pages || 1} busy={busyRs} onPage={(p) => { setRsPage(p); loadRsos(p); }} />
                    </div>
                }
            >
                <AsyncContentRegion
                    busy={busyRs}
                    ready={!!rs}
                    minHeight={340}
                    skeleton={<BarListSkeleton rows={10} />}
                >
                {rs && (
                <div className={`sov-table sov-table--rsos ${busyRs ? 'is-busy' : ''}`} role="table" aria-label="RSO performance">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader">RSO</span>
                        <span role="columnheader" className="hide-md">Showroom (now)</span>
                        <span role="columnheader" className="num">Sale</span>
                        <span role="columnheader" className="num">Share</span>
                        <span role="columnheader" className="num hide-md">Bills</span>
                        <span role="columnheader" className="num hide-sm">Avg ticket</span>
                        <span role="columnheader" className="hide-sm">Category mix</span>
                    </div>
                    {(rs?.rows || []).map((r) => (
                        <button
                            type="button"
                            key={r.key}
                            className="sov-tr sov-tr--click"
                            role="row"
                            onClick={() => openRso(r)}
                            title={`Open ${r.name}`}
                        >
                            <span className="sov-entity" role="cell">
                                <span className="sov-code sov-code--emp">{r.emp_code || '—'}</span>
                                <span className="sov-entity__name">{r.name}</span>
                            </span>
                            <span className="hide-md" role="cell">
                                {r.currentBranch?.code
                                    ? <span className="sov-code sov-code--soft" title={r.currentBranch.name}>{r.currentBranch.code}</span>
                                    : <span className="sov-muted">—</span>}
                            </span>
                            <span className="num strong" role="cell" title={fullRs(r.value)}>{compactRs(r.value)}</span>
                            <span className="num" role="cell">
                                <ShareBar pct={(r.value / maxRso) * 100} />
                                {formatPct(r.pct)}
                            </span>
                            <span className="num hide-md" role="cell">{fullN(r.bills)}</span>
                            <span className="num hide-sm" role="cell">{compactRs(r.avgTicket)}</span>
                            <span className="hide-sm" role="cell">
                                <MixStrip mix={r.byCategory} title={mixTitle(r.byCategory)} />
                            </span>
                        </button>
                    ))}
                    {!busyRs && rs && rs.rows?.length === 0 && (
                        <div className="sov-empty">No RSOs match “{rsDQ}”.</div>
                    )}
                </div>
                )}
                </AsyncContentRegion>
                <CatLegend />
            </Section>

            {/* ── Daily trend ── */}
            <Section
                id="sov-daily"
                title="Daily Trend"
                sub={`${daily.length} days · hover for detail`}
                defaultOpen={daily.length > 1}
            >
                <div className="sov-daily" role="img" aria-label="Daily sales bar chart">
                    {daily.slice().reverse().map((d) => (
                        <div
                            key={d.date}
                            className="sov-daily__col"
                            title={`${prettyDate(d.date)} — ${compactRs(d.value)} · ${fullN(d.bills)} bills · ${fullN(d.pieces)} pcs`}
                        >
                            <span className="sov-daily__val">{compactRs(d.value, 1)}</span>
                            <span className="sov-daily__bar" style={{ height: `${Math.max(3, (d.value / maxDaily) * 100)}%` }} />
                            <span className="sov-daily__day">{String(d.date).slice(8)}</span>
                        </div>
                    ))}
                </div>
            </Section>
            </>
            )}
        </div>
    );
};

export default SalesDashboard;
