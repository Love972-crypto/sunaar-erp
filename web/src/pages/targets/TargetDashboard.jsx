import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import toast from 'react-hot-toast';

import { targetsApi } from '../../api/targets.js';
import { PageContainer, AppButton, AppSearchBar, AppPagination, DisclosureButton, KpiCard, SectionCard } from '../../components/shared/index.js';
import { IconChevR, IconChevD, IconTarget, IconLayers, IconTags, IconStore, IconDownload } from '../../components/ui/Icons.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { compactRs, prettyMonth } from '../../utils/numberFormat.js';
import { toReportCsv, downloadCsv } from '../../utils/csv.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { AsyncContentRegion, BarListSkeleton } from '../../components/ui/AsyncContentRegion.jsx';
import { summarizeTargetHead } from '../../utils/targetReporting.js';
import { validMonthParam } from './targetEditorModel.js';
import { TargetMonthFilter } from './TargetMonthFilter.jsx';
import '../../styles/targets.css';
import '../../styles/targets-pages.css';
import './TargetDashboard.css';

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

const money = (value, missing = 'No data') => value == null ? missing : compactRs(value);
const fullMoney = (value) => value == null ? 'No data' : Number(value).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
const Amount = ({ value, missing }) => <span title={value == null ? missing || 'No data' : fullMoney(value)}>{money(value, missing)}</span>;
const coverageText = (row) => ({ registered: 'Registered · not yet trading', not_open: 'Not open in this month', missing: 'No actual records available', data_present: 'Observed records' }[row.coverage_state] || '');

/** Currency, source presence and target configuration remain independent. */
const HeadMini = ({ label, head }) => {
    const pct = head?.pending ? null : head?.achievement_pct;
    const headline = head?.is_ratio ? head.actual_ratio : pct;
    return (
        <div className="tva-mini">
            <div className="tva-mini__top">
                {/* A multi-tier head is scored against the tier it is currently in,
                    while the KPI strip above aggregates the base tier — so the row
                    says which one this percentage belongs to. */}
                <span className="tva-mini__label">{label}{head?.is_ratio && <span className="tva-tag">% of sale</span>}{head?.tiers?.length > 1 && <span className="tva-tag">current tier</span>}</span>
                <span className={`tva-pill ${pctClass(pct)}`}>{headline == null ? 'Not available' : `${headline}%`}</span>
            </div>
            <div className="tva-mini__sub">
                Actual <span className="tgx-ach"><Amount value={head?.actual} /></span>
                {' · '}Target <span className="tgx-tgt">{head?.is_ratio ? `${head.param}% of actual sale` : <Amount value={head?.target} missing={!head || head.state === 'not-set' ? 'Not set' : 'Not available'} />}</span>
                {head?.is_ratio && <> · effective <Amount value={head.target} missing="Not available" /></>}
            </div>
            {head?.tiers?.length > 1 && <div className="tva-tierline">
                {head.tiers.map((tier) => <span key={tier.tier} className={`tva-tierbadge ${head.actual != null && tier.target > 0 && head.actual >= tier.target ? 'is-met' : ''} ${tier.tier === head.active_tier ? 'is-active' : ''}`}>
                    {tier.is_ratio ? `${tier.param}%` : money(tier.target, 'Not available')}
                </span>)}
            </div>}
            {pct != null && <Bar pct={pct} />}
        </div>
    );
};

/** Expandable performance row. kind = 'store' | 'rso'. */
const PerfRow = ({ row, kind, heads, open, onToggle }) => {
    const reducedMotion = useReducedMotion();
    const sale = row.heads?.sale;
    const salePct = sale?.achievement_pct ?? null;
    const id   = kind === 'store' ? row.branch_code : row.emp_code;
    const name = kind === 'store' ? (row.branch_name || row.branch_code) : row.rso_name;
    /* The region this head opens, so aria-controls names something real
       (CLEANUP-R3-G2-FU5). */
    const panelId = `tva-perf-${kind}-${String(id ?? 'row').replace(/[^a-zA-Z0-9_-]/g, '-')}`;
    return (
        <div className={`tva-rso-card ${open ? 'is-open' : ''}`}>
            <DisclosureButton
                className={`tva-perf-head tva-perf-head--${kind}`}
                onClick={onToggle}
                expanded={open}
                /* The region exists only while the row is open (it is animated in
                   and out), so the id is named only then: aria-controls must never
                   point at an element that is not in the document. */
                controls={open ? panelId : undefined}
            >
                <span className={`tva-perf-id tgx-code${kind === 'rso' ? ' tgx-code--emp' : ''}`}>{id}</span>
                <span className="tva-perf-name">
                    <span className="tva-rso-name__text" title={name}>{name}</span>
                    {kind === 'store' && <span className="tva-coverage">{coverageText(row)}</span>}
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
                            <Amount value={sale?.actual} /> · {sale?.state === 'not-set' || !sale ? 'Sale target not set' : 'Achievement unavailable'}
                        </span>
                    ) : (
                        <>
                            <span className={`tva-pill ${pctClass(salePct)}`}>{salePct}%</span>
                            <span className="tva-perf-metric__val">
                                <span className="tgx-ach"><Amount value={sale?.actual} /></span>
                                {' '}
                                <span className="tgx-tgt">/ <Amount value={sale?.target} missing="Not set" /></span>
                            </span>
                        </>
                    )}
                </span>
                <span className="tva-perf-bar">{salePct != null && <Bar pct={salePct} />}</span>
                <span className="tva-rso-chev">{open ? <IconChevD size={16} /> : <IconChevR size={16} />}</span>
            </DisclosureButton>
            <AnimatePresence initial={false}>
                {open && (
                    <motion.div key="body" id={panelId} className="tva-rso-body"
                        initial={reducedMotion ? false : { height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: reducedMotion ? 0 : 0.22, ease: [0.4, 0, 0.2, 1] }}>
                        <div className="tva-perf-grid">
                            {heads.map((h) => <HeadMini key={h.slug} label={h.label} head={row.heads?.[h.slug]} />)}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};

const KPI_META = { sale: { accent: 'amber', icon: <IconTarget size={16} /> }, diamond: { accent: 'cyan', icon: <IconLayers size={16} /> }, antique: { accent: 'rose', icon: <IconTags size={16} /> } };

const Kpi = ({ label, stores, prevStores, slug }) => {
    const summary = summarizeTargetHead(stores, prevStores, slug);
    const value = summary.isRatio ? summary.mix : summary.achievement;
    const meta = KPI_META[slug];
    return <KpiCard accent={meta.accent} icon={meta.icon}
        label={summary.isRatio ? `${label} · % of sale` : label}
        value={value == null ? 'Not available' : `${value}%`}
        deltas={summary.momPct == null ? [] : [{ value: summary.momPct, label: `vs LM · ${summary.comparedShowrooms} same showrooms` }]}
        sub={<span className="tgx-kpi-sub">
            <span>Observed <Amount value={summary.actual} /></span>
            <span>{summary.targetedShowrooms} with actual + target · <Amount value={summary.targetActual} /> / <Amount value={summary.target} missing="Not available" /></span>
            {summary.achievement != null && <Bar pct={summary.achievement} />}
        </span>} />;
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
    const navigate = useNavigate();
    const canSet = SET_ROLES.includes(user?.role);
    /* ?month is the scope every link into this page carries — the target
       editors' Dashboard button and ShowroomTargetTable's "Open achievement"
       both pass the month being worked on. Read it here (a missing, malformed
       or future month falls back to the month-transition default) and write it
       back when the month changes, so the URL is shareable and Back works. */
    const [params, setParams] = useSearchParams();
    const month = validMonthParam(params.get('month'), currentMonth()) || activeMonth();
    const setMonth = (value) => {
        const next = validMonthParam(value, currentMonth());
        if (!next || next === month) return;
        /* Replace, never push: changing the month is a filter change, not a new
           page, so Back still returns to wherever the user came from instead of
           walking back through every month they looked at. Any other query
           parameter on this route is carried over rather than dropped. */
        setParams((current) => {
            const nextParams = new URLSearchParams(current);
            nextParams.set('month', next);
            return nextParams;
        }, { replace: true });
    };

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
    const error   = dashQ.error;

    /* Last month, same role scope. A separate retry keeps current actuals usable. */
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
    const heads = tab === 'showrooms' ? STORE_HEADS : RSO_HEADS;
    const assessable = stores.filter((s) => s.heads?.sale?.achievement_pct != null);
    const onTrack = assessable.filter((s) => s.heads.sale.achievement_pct >= 100).length;

    /* Export the current view (Showrooms or Salespeople) with every head's
       actual / target / achievement% — matches what's on screen (filtered). */
    const exportPerf = () => {
        if (!rows.length) return;
        const isStore = tab === 'showrooms';
        const num = (v) => (v == null || v === '' ? '' : Number(v));
        const pctFmt = (v) => (v == null ? '' : v);
        /* Identifier columns stay text (SEC-19): a spreadsheet must keep an
           employee or showroom code such as 0012 exactly as recorded. */
        const idCols = isStore
            ? [{ key: 'branch_code', label: 'Showroom Code', text: true }, { key: 'branch_name', label: 'Showroom' }, { key: 'coverage_state', label: 'Coverage' }, { key: 'active_since', label: 'Trading Since' }]
            : [{ key: 'emp_code', label: 'Emp Code', text: true }, { key: 'rso_name', label: 'RSO Name' }, { key: 'branch_code', label: 'Showroom', text: true }];
        const headCols = heads.flatMap((h) => [
            { key: `heads.${h.slug}.actual`,          label: `${h.label} Actual (₹)`, format: num },
            { key: `heads.${h.slug}.target`,          label: `${h.label} Target (₹)`, format: num },
            { key: `heads.${h.slug}.achievement_pct`, label: `${h.label} Ach %`,      format: pctFmt },
        ]);
        const meta = {
            report: isStore ? 'Target achievement by showroom' : 'Target achievement by salesperson',
            scope: user?.role === 'user' ? 'Your own showroom' : 'Showrooms within your access',
            filters: [['Month', prettyMonth(month)], ['Search', q.trim() || 'None'],
                ['Showrooms', 'All showrooms in scope']],
            dateBasis: `Calendar month ${month} (IST), actuals as observed so far`,
            coverage: 'Observed source records; complete synchronization is unverified. A missing actual, target or achievement is blank, never 0.',
        };
        downloadCsv(`achievement-${tab}-${month}.csv`, toReportCsv(meta, rows, [...idCols, ...headCols]));
        toast.success(`${rows.length} ${isStore ? 'showrooms' : 'RSOs'} downloaded.`);
    };

    return (
        <PageContainer className="tgx tgx--achievement">
            <div className="tva-toolbar">
                <TargetMonthFilter month={month} max={currentMonth()} onChange={setMonth} />
                {scheme && (
                    <span className={`tva-status tva-status--${scheme.status}`}>
                        {scheme.status === 'locked' ? 'Locked' : 'Draft'} · {prettyMonth(month)}
                    </span>
                )}
                <span className="tva-toolbar__spacer" />
                {canSet && <AppButton variant="primary" size="sm" onClick={() => navigate(`/targets/set/showroom?month=${month}`)}>Set Targets</AppButton>}
            </div>

            <>
                    {data && !scheme && <p className="tva-coverage-note">Targets are not set for {prettyMonth(month)}. Observed actuals remain visible.</p>}
                    <p className="tva-coverage-note">Observed source records · complete synchronization is unverified. Kitty uses gross new value for the month.</p>
                    {prevQ.error && <p className="tva-coverage-note">Last-month comparison is unavailable. <AppButton variant="ghost" size="sm" onClick={() => prevQ.refetch()}>Retry comparison</AppButton></p>}
                    {/* KPI summary — scoped to what the role can see (own showroom for 'user'). */}
                    {data && !error && <div className="kpi-strip tgx-kpis">
                        <Kpi label="Sale" stores={stores} prevStores={prevStores} slug="sale" />
                        <Kpi label="Diamond" stores={stores} prevStores={prevStores} slug="diamond" />
                        <Kpi label="Antique / PJWS" stores={stores} prevStores={prevStores} slug="antique" />
                        <KpiCard
                            accent="emerald"
                            icon={<IconStore size={16} />}
                            label="Showrooms on track"
                            value={<>{assessable.length ? onTrack : 'Not available'}<span className="tgx-kpi-of"> / {assessable.length} assessed</span></>}
                            sub={
                                <span className="tgx-kpi-sub">
                                    <span>{stores.length} registered showrooms · assessed only with actual + positive target</span>
                                    {assessable.length > 0 && <Bar pct={(onTrack / assessable.length) * 100} />}
                                </span>
                            }
                        />
                    </div>}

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
                                <AppSearchBar className="tva-search"
                                    placeholder={tab === 'showrooms' ? 'Search showroom…' : 'Search name / emp code…'}
                                    value={q} onChange={setQ} ariaLabel="Search" />
                                <AppButton variant="secondary" size="sm" onClick={exportPerf} disabled={!rows.length || Boolean(error) || dashQ.isFetching}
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
                        {/* The shared toggle pattern (Celebrations presets): the
                            active view is the secondary button, the other ghost. */}
                        <div className="tgx-tabs" role="group" aria-label="Performance view">
                            <AppButton size="sm" variant={tab === 'showrooms' ? 'secondary' : 'ghost'} aria-pressed={tab === 'showrooms'}
                                onClick={() => setTab('showrooms')}>
                                Showrooms ({stores.length})
                            </AppButton>
                            <AppButton size="sm" variant={tab === 'rsos' ? 'secondary' : 'ghost'} aria-pressed={tab === 'rsos'}
                                onClick={() => setTab('rsos')}>
                                Salespeople ({allRsos.length})
                            </AppButton>
                        </div>

                        <AsyncContentRegion className="target-performance-body" busy={dashQ.isFetching} ready={Boolean(data || error)} minHeight="calc(var(--space-24) * 4 + var(--space-12))" skeleton={<BarListSkeleton rows={8} />}>
                        {error ? <div className="tva-empty" role="alert">{error}<AppButton variant="secondary" onClick={() => dashQ.refetch()}>Retry achievement</AppButton></div> : rows.length === 0 ? (
                            <div className="tva-empty">{q ? `No match for “${q}”.` : tab === 'showrooms' ? 'No authorized showrooms are available.' : 'No saved salespeople for this month.'}</div>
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
                        </AsyncContentRegion>
                    </SectionCard>
            </>
        </PageContainer>
    );
}
