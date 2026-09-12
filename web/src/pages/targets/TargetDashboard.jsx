import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import toast from 'react-hot-toast';

import { AppInput } from '../../components/shared/AppInput.jsx';
import { targetsApi } from '../../api/targets.js';
import { PageContainer, AppButton, AppPagination, KpiCard, SectionCard, BrandLoader } from '../../components/shared/index.js';
import { IconChevR, IconChevD, IconTarget, IconGem, IconSparkle, IconStore, IconDownload } from '../../components/ui/Icons.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { compactRs, prettyMonth } from '../../utils/numberFormat.js';
import { toCsv, downloadCsv } from '../../utils/csv.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAiPageContext } from '../../hooks/useAiPageContext.js';
import '../../styles/targets.css';
import '../../styles/targets-pages.css';

const STORE_HEADS = [
    { slug: 'sale',    label: 'Sale' },
    { slug: 'diamond', label: 'Diamond' },
    { slug: 'antique', label: 'Antique / PJWS' },
    { slug: 'kitty',   label: 'Kitty' },
];
const RSO_HEADS = [...STORE_HEADS, { slug: 'collection', label: 'Collection' }];
const SET_ROLES = ['super_admin', 'admin'];   // BM/manager/user are view-only

const currentMonth = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);

/* Month-transition grace: for the first GRACE days of a new month the
   previous month is still being finalised (late sales/collections), so the
   dashboard lands on LAST month; from day GRACE+1 it lands on the current. */
const GRACE_DAYS = 3;
const activeMonth = () => {
    const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' })
        .format(new Date()).split('-').map(Number);
    if (d <= GRACE_DAYS) {
        const py = m === 1 ? y - 1 : y;
        const pm = m === 1 ? 12 : m - 1;
        return `${py}-${String(pm).padStart(2, '0')}`;
    }
    return `${y}-${String(m).padStart(2, '0')}`;
};

/* Previous calendar month of a 'YYYY-MM' string (for MoM comparison). */
const prevMonthOf = (ym) => {
    const [y, m] = String(ym).split('-').map(Number);
    const py = m === 1 ? y - 1 : y;
    const pm = m === 1 ? 12 : m - 1;
    return `${py}-${String(pm).padStart(2, '0')}`;
};

/* Pills keep status semantics (target met / close / behind). */
const tone = (pct) => (pct == null ? 'na' : pct >= 100 ? 'good' : pct >= 80 ? 'mid' : 'bad');
const pctClass = (pct) => `tva-pill--${tone(pct)}`;
/* Bars use the group's health bands: <60% rose, 60–90% amber, ≥90% emerald. */
const barTone = (pct) => (pct == null ? 'na' : pct >= 90 ? 'good' : pct >= 60 ? 'mid' : 'bad');

/* Achievement bar — span-based so it can live inside buttons and KPI subs. */
const Bar = ({ pct }) => (
    <span className="tgx-bar" aria-hidden>
        <span
            className={`tgx-bar__fill tgx-bar__fill--${barTone(pct)}`}
            style={{ width: `${Math.min(100, Math.max(0, pct || 0))}%` }}
        />
    </span>
);

/** One head inside the expanded panel. target is the resolved ₹ value. */
const HeadMini = ({ label, head }) => {
    if (!head) return (
        <div className="tva-mini">
            <div className="tva-mini__top"><span className="tva-mini__label">{label}</span><span className="tva-pill tva-pill--na">—</span></div>
            <div className="tva-mini__sub">no target</div>
        </div>
    );
    const pending = !!head.pending;
    const pct = pending ? null : head.achievement_pct;        // drives bar + colour
    // % target → show the CURRENT mix %; ₹ target → show achievement %
    const headline = pending ? '—'
        : head.is_ratio
            ? (head.actual_ratio == null ? '—' : `${head.actual_ratio}%`)
            : (pct == null ? '—' : `${pct}%`);
    const sub = pending
        ? <>target <span className="tgx-tgt">{compactRs(head.target)}</span> · pending</>
        : head.is_ratio
            ? <>of total sale · target {head.param}% · <span className="tgx-ach">{compactRs(head.actual)}</span></>
            : <><span className="tgx-ach">{compactRs(head.actual)}</span> <span className="tgx-tgt">/ {compactRs(head.target)}</span></>;
    return (
        <div className="tva-mini">
            <div className="tva-mini__top">
                <span className="tva-mini__label">{label}{head.is_ratio && <span className="tva-tag">% of sale</span>}</span>
                <span className={`tva-pill ${pctClass(pct)}`}>{headline}</span>
            </div>
            <div className="tva-mini__sub">{sub}</div>
            {head.tiers && head.tiers.length > 1 && (
                <div className="tva-tierline">
                    {head.tiers.map((t) => {
                        const met = t.target > 0 && Number(head.actual || 0) >= t.target;
                        const active = t.tier === head.active_tier;
                        const lbl = t.is_ratio ? `${t.param}%` : compactRs(t.target);
                        return (
                            <span key={t.tier} className={`tva-tierbadge ${met ? 'is-met' : ''} ${active ? 'is-active' : ''}`}>
                                {lbl}
                            </span>
                        );
                    })}
                </div>
            )}
            {!pending && <Bar pct={pct} />}
        </div>
    );
};

/** Expandable performance row. kind = 'store' | 'rso'. */
const PerfRow = ({ row, kind, heads, open, onToggle }) => {
    const sale = row.heads?.sale;
    const salePct = sale?.achievement_pct ?? null;
    const id   = kind === 'store' ? row.branch_code : row.emp_code;
    const name = kind === 'store' ? (row.branch_name || row.branch_code) : row.rso_name;
    return (
        <div className={`tva-rso-card ${open ? 'is-open' : ''}`}>
            <AppButton variant="ghost" size="sm" contentLayout="grid"
                type="button"
                className={`tva-perf-head tva-perf-head--${kind}`}
                onClick={onToggle}
                aria-expanded={open}
            >
                <span className={`tva-perf-id tgx-code${kind === 'rso' ? ' tgx-code--emp' : ''}`}>{id}</span>
                <span className="tva-perf-name">
                    <span className="tva-rso-name__text">{name}</span>
                </span>
                {kind === 'rso' && (
                    <span className="tva-perf-showroom">
                        <span className="tva-perf-showroom__label">Showroom</span>
                        <span className="tva-perf-branch">{row.branch_code || '—'}</span>
                    </span>
                )}
                <span className="tva-perf-metric">
                    {salePct == null ? (
                        <span className="tva-perf-metric__val">
                            {Number(sale?.actual) ? `${compactRs(sale.actual)} sold` : ''} · no sale target
                        </span>
                    ) : (
                        <>
                            <span className={`tva-pill ${pctClass(salePct)}`}>{salePct}%</span>
                            <span className="tva-perf-metric__val">
                                <span className="tgx-ach">{compactRs(sale?.actual || 0)}</span>
                                {' '}
                                <span className="tgx-tgt">/ {compactRs(sale?.target || 0)}</span>
                            </span>
                        </>
                    )}
                </span>
                <span className="tva-perf-bar">{salePct != null && <Bar pct={salePct} />}</span>
                <span className="tva-rso-chev">{open ? <IconChevD size={16} /> : <IconChevR size={16} />}</span>
            </AppButton>
            <AnimatePresence initial={false}>
                {open && (
                    <motion.div key="body" className="tva-rso-body"
                        initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.22, ease: [0.4, 0, 0.2, 1] }}>
                        <div className="tva-perf-grid">
                            {heads.map((h) => <HeadMini key={h.slug} label={h.label} head={row.heads?.[h.slug]} />)}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};

const sumHead = (rows, slug, field) => rows.reduce((acc, r) => acc + Number(r.heads?.[slug]?.[field] || 0), 0);
const round1 = (n) => Math.round(n * 10) / 10;

const KPI_META = {
    sale:    { accent: 'indigo', icon: <IconTarget size={16} /> },
    diamond: { accent: 'cyan',   icon: <IconGem size={16} /> },
    antique: { accent: 'violet', icon: <IconSparkle size={16} /> },
};

/** KPI card — always showroom-based. % (mix) head → current overall mix %;
 *  ₹ head → achievement %. Bar/colour always = achievement vs target.
 *  `prevStores` (last month, same scope) drives a MoM delta on the actual ₹. */
const Kpi = ({ label, stores, prevStores, slug }) => {
    const actual = sumHead(stores, slug, 'actual');
    const target = sumHead(stores, slug, 'target');           // effective ₹
    const saleActual = sumHead(stores, 'sale', 'actual');
    const isRatio = stores.some((s) => s.heads?.[slug]?.is_ratio);
    const achievement = target > 0 ? round1((actual / target) * 100) : null;   // bar + colour
    const mix = saleActual > 0 ? round1((actual / saleActual) * 100) : null;
    const value = isRatio ? mix : achievement;
    const meta = KPI_META[slug] || KPI_META.sale;

    // MoM: this month's actual ₹ vs last month's actual ₹ (same role scope).
    const prevActual = prevStores ? sumHead(prevStores, slug, 'actual') : null;
    const momPct = (prevActual && prevActual > 0)
        ? round1(((actual - prevActual) / prevActual) * 100) : null;

    return (
        <KpiCard
            accent={meta.accent}
            icon={meta.icon}
            label={isRatio ? `${label} · % of sale` : label}
            value={value == null ? '—' : `${value}%`}
            deltas={momPct == null ? [] : [{ value: momPct, label: 'vs LM' }]}
            sub={
                <span className="tgx-kpi-sub">
                    <span>
                        {isRatio
                            ? <><span className="tgx-ach">{compactRs(actual)}</span> of total sale</>
                            : <><span className="tgx-ach">{compactRs(actual)}</span> <span className="tgx-tgt">/ {compactRs(target)}</span></>}
                    </span>
                    <Bar pct={achievement} />
                </span>
            }
        />
    );
};

const bySaleDesc = (a, b) => (b.heads?.sale?.achievement_pct ?? -1) - (a.heads?.sale?.achievement_pct ?? -1);

/* One compact leaderboard line — RSO chip + name + actual sale ₹ + (when a
   sale target exists) the achievement% pill. */
const LeaderRow = ({ rank, r }) => {
    const s = r.heads?.sale;
    const pct = s?.achievement_pct ?? null;
    return (
        <div className="tgx-leader-row">
            {rank != null && <span className="tgx-leader-rank">{rank}</span>}
            <span className="tgx-code tgx-code--emp">{r.emp_code}</span>
            <span className="tgx-leader-name">
                {r.rso_name}{r.branch_code ? <em> · {r.branch_code}</em> : null}
            </span>
            <span className="tgx-leader-amt tgx-ach">{compactRs(s?.actual || 0)}</span>
            {pct != null && <span className={`tva-pill ${pctClass(pct)}`}>{pct}%</span>}
        </div>
    );
};

export default function TargetDashboard() {
    const { user } = useAuth();
    const canSet = SET_ROLES.includes(user?.role);
    const [month, setMonth] = useState(activeMonth());

    const [tab, setTab] = useState('showrooms');   // 'showrooms' | 'rsos'
    const [q, setQ] = useState('');
    const [showroomPage, setShowroomPage] = useState(1);
    const [rsoPage, setRsoPage] = useState(1);
    const [openKeys, setOpenKeys] = useState(() => new Set());

    usePageHeaderSet({
        label: 'Sales', title: 'Achievement',
        tag: 'Showroom & RSO targets vs live sales, with last-month trend.',
    });

    /* Achievement dashboard — cached 60s, instant on revisit. */
    const dashQ = useApiQuery(['targets', 'dashboard', { month }], () => targetsApi.dashboard(month), { refetchInterval: 60_000 });
    const data    = dashQ.data;
    const loading = dashQ.loading;
    const error   = dashQ.error;

    /* Last month, same role scope → drives the MoM deltas. Best-effort: a
       failure just hides the deltas (no retry, never blocks the page). */
    const prevQ = useApiQuery(
        ['targets', 'dashboard', { month: prevMonthOf(month) }],
        () => targetsApi.dashboard(prevMonthOf(month)),
        { retry: 0 },
    );
    const prevData = prevQ.data;

    useEffect(() => {
        setShowroomPage(1);
        setRsoPage(1);
    }, [q, tab, month]);

    const scheme = data?.scheme;
    const stores = useMemo(() => [...(data?.stores || [])].sort(bySaleDesc), [data]);
    const prevStores = prevData?.stores || null;
    const allRsos = data?.rsos || [];

    /* RSO leaderboard — ranked by ACTUAL sale ₹ (always available; RSO sale
       TARGETS are often not set, so we don't gate on achievement%). The row
       still shows the achievement% pill when a target exists. */
    const rankedRsos = useMemo(
        () => (data?.rsos || [])
            .filter((r) => Number(r.heads?.sale?.actual) > 0)
            .sort((a, b) => Number(b.heads?.sale?.actual || 0) - Number(a.heads?.sale?.actual || 0)),
        [data],
    );
    const topRsos    = rankedRsos.slice(0, 5);
    const bottomRsos = rankedRsos.length > 5 ? rankedRsos.slice(-5).reverse() : [];

    const toggle = (key) => setOpenKeys((s) => { const n = new Set(s); n.has(key) ? n.delete(key) : n.add(key); return n; });

    const filteredRows = useMemo(() => {
        const n = q.trim().toLowerCase();
        const filter = (source, textOf) => {
            const rows = n ? source.filter((row) => textOf(row).toLowerCase().includes(n)) : source;
            return [...rows].sort(bySaleDesc);
        };
        return {
            showrooms: filter(stores, (row) => `${row.branch_name || ''} ${row.branch_code || ''}`),
            rsos: filter(allRsos, (row) => `${row.rso_name || ''} ${row.emp_code || ''} ${row.branch_code || ''}`),
        };
    }, [allRsos, q, stores]);

    const showroomPageCount = filteredRows.showrooms.length > 0
        ? Math.ceil(filteredRows.showrooms.length / PAGINATION_PAGE_SIZE)
        : 0;
    const rsoPageCount = filteredRows.rsos.length > 0
        ? Math.ceil(filteredRows.rsos.length / PAGINATION_PAGE_SIZE)
        : 0;
    const validShowroomPage = Math.min(showroomPage, showroomPageCount || 1);
    const validRsoPage = Math.min(rsoPage, rsoPageCount || 1);

    useEffect(() => {
        if (!data || dashQ.isFetching || error) return;
        if (showroomPage !== validShowroomPage) setShowroomPage(validShowroomPage);
        if (rsoPage !== validRsoPage) setRsoPage(validRsoPage);
    }, [dashQ.isFetching, data, error, rsoPage, showroomPage, validRsoPage, validShowroomPage]);

    const rows = tab === 'showrooms' ? filteredRows.showrooms : filteredRows.rsos;
    const page = tab === 'showrooms' ? validShowroomPage : validRsoPage;
    const pageCount = tab === 'showrooms' ? showroomPageCount : rsoPageCount;
    const setPage = tab === 'showrooms' ? setShowroomPage : setRsoPage;
    const pageRows = rows.slice(
        (page - 1) * PAGINATION_PAGE_SIZE,
        page * PAGINATION_PAGE_SIZE,
    );
    // Scope selected-record help to an expanded row that is actually visible.
    const selectedAiRows = pageRows.filter((row) => openKeys.has(tab === 'showrooms' ? `s:${row.branch_id}` : `r:${row.rso_key}`));
    const selectedAiEntity = selectedAiRows.length === 1
        ? { type: tab === 'showrooms' ? 'showroom' : 'rso', id: String(tab === 'showrooms' ? selectedAiRows[0].branch_id : selectedAiRows[0].rso_key) }
        : null;
    useAiPageContext({
        pageKey: 'targets.achievement', title: 'Achievement',
        filters: { month, tab, search: q, selectedEntity: selectedAiEntity },
    });
    const heads = tab === 'showrooms' ? STORE_HEADS : RSO_HEADS;
    const onTrack = stores.filter((s) => (s.heads?.sale?.achievement_pct ?? 0) >= 100).length;

    /* Export the current view (Showrooms or Salespeople) with every head's
       actual / target / achievement% — matches what's on screen (filtered). */
    const exportPerf = () => {
        if (!rows.length) return;
        const isStore = tab === 'showrooms';
        const num = (v) => (v == null || v === '' ? '' : Math.round(Number(v)));
        const pctFmt = (v) => (v == null ? '' : v);
        const idCols = isStore
            ? [{ key: 'branch_code', label: 'Showroom Code' }, { key: 'branch_name', label: 'Showroom' }]
            : [{ key: 'emp_code', label: 'Emp Code' }, { key: 'rso_name', label: 'RSO Name' }, { key: 'branch_code', label: 'Showroom' }];
        const headCols = heads.flatMap((h) => [
            { key: `heads.${h.slug}.actual`,          label: `${h.label} Actual (₹)`, format: num },
            { key: `heads.${h.slug}.target`,          label: `${h.label} Target (₹)`, format: num },
            { key: `heads.${h.slug}.achievement_pct`, label: `${h.label} Ach %`,      format: pctFmt },
        ]);
        downloadCsv(`achievement-${tab}-${month}.csv`, toCsv(rows, [...idCols, ...headCols]));
        toast.success(`${rows.length} ${isStore ? 'showrooms' : 'RSOs'} downloaded.`);
    };

    return (
        <PageContainer as="section" className="tgx">
            <div className="tva-toolbar">
                <AppInput layout="inline" type="month" className="sov-date"
                    value={month} max={currentMonth()} onChange={(_value, e) => setMonth(e.target.value)} aria-label="Select month" />
                {scheme && (
                    <span className={`tva-status tva-status--${scheme.status}`}>
                        {scheme.status === 'locked' ? 'Locked' : 'Draft'} · {prettyMonth(month)}
                    </span>
                )}
                <span className="tva-toolbar__spacer" />
                {canSet && <AppButton to={`/targets/set/showroom?month=${month}`} variant="primary" size="sm">Set Targets</AppButton>}
            </div>

            {loading && <BrandLoader label="Loading targets…" className="tgx-loader" />}
            {!loading && error && (
                /* `error` is the raw axios message — never show that to an
                   operator (STATE_PATTERNS). Blame-free copy + a real Retry. */
                <div className="tva-card">
                    <div className="tva-empty tva-load-error" role="alert">
                        <strong>Could not load achievement for {prettyMonth(month)}.</strong>
                        <span>Try again, or contact your administrator if this continues.</span>
                        <AppButton variant="secondary" size="sm"
                            loading={dashQ.isFetching} onClick={dashQ.refetch}>
                            Retry
                        </AppButton>
                    </div>
                </div>
            )}

            {!loading && !error && dashQ.backgroundError && (
                /* A failed refresh keeps the last good figures on screen — say so
                   rather than presenting them as current. */
                <div className="tva-stale" role="status">
                    <span>Could not refresh. Showing the last successful load for {prettyMonth(month)}.</span>
                    <AppButton variant="ghost" size="sm" loading={dashQ.isFetching} onClick={dashQ.refetch}>
                        Refresh now
                    </AppButton>
                </div>
            )}

            {!loading && !error && !scheme && (
                <div className="tva-card">
                    <div className="tva-empty">
                        No targets set for {prettyMonth(month)}.
                        {canSet && <> <Link to={`/targets/set/showroom?month=${month}`}>Set targets →</Link></>}
                    </div>
                </div>
            )}

            {!loading && !error && scheme && (
                <>
                    {/* KPI summary — scoped to what the role can see (own showroom for 'user'). */}
                    <div className="kpi-strip tgx-kpis">
                        <Kpi label="Sale" stores={stores} prevStores={prevStores} slug="sale" />
                        <Kpi label="Diamond" stores={stores} prevStores={prevStores} slug="diamond" />
                        <Kpi label="Antique / PJWS" stores={stores} prevStores={prevStores} slug="antique" />
                        <KpiCard
                            accent="emerald"
                            icon={<IconStore size={16} />}
                            label="Showrooms on track"
                            value={<>{onTrack}<span className="tgx-kpi-of"> / {stores.length}</span></>}
                            sub={
                                <span className="tgx-kpi-sub">
                                    <span>≥ 100% of sale target</span>
                                    <Bar pct={stores.length ? (onTrack / stores.length) * 100 : null} />
                                </span>
                            }
                        />
                    </div>

                    {/* RSO leaderboard — at-a-glance best & worst by sale % */}
                    {rankedRsos.length > 1 && (
                        <SectionCard
                            id="tgx-leader"
                            title="RSO Leaderboard"
                            sub={`top & bottom by sale · ${prettyMonth(month)}`}
                            defaultOpen
                        >
                            <div className="tgx-leader-cols">
                                <div className="tgx-leader-col">
                                    <div className="tgx-leader-cap tgx-leader-cap--top">Top performers</div>
                                    {topRsos.map((r, i) => <LeaderRow key={r.rso_key} rank={i + 1} r={r} />)}
                                </div>
                                {bottomRsos.length > 0 && (
                                    <div className="tgx-leader-col">
                                        <div className="tgx-leader-cap tgx-leader-cap--bottom">Needs attention</div>
                                        {bottomRsos.map((r) => <LeaderRow key={r.rso_key} r={r} />)}
                                    </div>
                                )}
                            </div>
                        </SectionCard>
                    )}

                    <SectionCard
                        id="tgx-perf"
                        title={tab === 'showrooms' ? 'Showroom Performance' : 'RSO Performance'}
                        sub={`${rows.length} ${tab === 'showrooms' ? 'showrooms' : 'RSOs'} · ${prettyMonth(month)}`}
                        right={
                            <div className="tgx-tools">
                                <AppInput layout="inline" type="search" className="tva-input tva-search"
                                    placeholder={tab === 'showrooms' ? 'Search showroom…' : 'Search name / emp code…'}
                                    value={q} onChange={(_value, e) => setQ(e.target.value)} aria-label="Search"
                                    maxLength={120} />
                                <AppButton variant="secondary" size="sm" onClick={exportPerf} disabled={!rows.length}
                                    icon={<IconDownload size={13} />} aria-label="Download CSV" title="Download CSV">
                                    CSV
                                </AppButton>
                            </div>
                        }
                        footer={(
                            <AppPagination
                                page={page}
                                pageCount={pageCount}
                                totalRecords={rows.length}
                                onChange={setPage}
                                loading={dashQ.isFetching}
                                ariaControls="tgx-perf"
                                ariaLabel={tab === 'showrooms'
                                    ? 'Showroom performance pagination'
                                    : 'RSO performance pagination'}
                            />
                        )}
                    >
                        <div className="tgx-tabs" role="tablist" aria-label="Performance view">
                            <AppButton variant="ghost" size="sm" type="button" role="tab" aria-selected={tab === 'showrooms'}
                                className={`sov-chip ${tab === 'showrooms' ? 'is-on' : ''}`}
                                onClick={() => setTab('showrooms')}>
                                Showrooms ({stores.length})
                            </AppButton>
                            <AppButton variant="ghost" size="sm" type="button" role="tab" aria-selected={tab === 'rsos'}
                                className={`sov-chip ${tab === 'rsos' ? 'is-on' : ''}`}
                                onClick={() => setTab('rsos')}>
                                Salespeople ({allRsos.length})
                            </AppButton>
                        </div>

                        {rows.length === 0 ? (
                            <div className="tva-empty">{q ? `No match for “${q}”.` : 'No targets for this month.'}</div>
                        ) : (
                            <>
                                <div
                                    className={`tva-perf-columns tva-perf-columns--${tab === 'showrooms' ? 'store' : 'rso'}`}
                                    aria-hidden="true"
                                >
                                    <span>{tab === 'showrooms' ? 'Code' : 'Emp code'}</span>
                                    <span>{tab === 'showrooms' ? 'Showroom' : 'Name'}</span>
                                    {tab === 'rsos' && <span>Showroom</span>}
                                    <span className="tva-perf-columns__right">Achievement</span>
                                    <span className="tva-perf-columns__right tva-perf-columns__progress">Progress</span>
                                    <span />
                                </div>
                                <div className="tva-rso-list">
                                    {pageRows.map((r) => {
                                        const key = tab === 'showrooms' ? `s:${r.branch_id}` : `r:${r.rso_key}`;
                                        return <PerfRow key={key} row={r} kind={tab === 'showrooms' ? 'store' : 'rso'}
                                            heads={heads} open={openKeys.has(key)} onToggle={() => toggle(key)} />;
                                    })}
                                </div>
                            </>
                        )}
                    </SectionCard>
                </>
            )}
        </PageContainer>
    );
}
