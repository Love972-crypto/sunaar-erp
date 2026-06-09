import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';

import { targetsApi } from '../../api/targets.js';
import { PageContainer, AppButton, AppPagination } from '../../components/shared/index.js';
import { IconChevR, IconChevD } from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { compactRs, prettyMonth } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import '../../styles/targets.css';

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

const tone = (pct) => (pct == null ? 'na' : pct >= 100 ? 'good' : pct >= 80 ? 'mid' : 'bad');
const pctClass = (pct) => `tva-pill--${tone(pct)}`;

const Bar = ({ pct }) => (
    <div className="tva-bar">
        <div className={`tva-bar__fill tva-bar__fill--${tone(pct)}`} style={{ width: `${Math.min(100, Math.max(0, pct || 0))}%` }} />
    </div>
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
        ? `target ${compactRs(head.target)} · pending`
        : head.is_ratio
            ? `of total sale · target ${head.param}% · ${compactRs(head.actual)}`
            : `${compactRs(head.actual)} / ${compactRs(head.target)}`;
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
            <button type="button" className="tva-perf-head" onClick={onToggle} aria-expanded={open}>
                <span className="tva-perf-id">{id}</span>
                <span className="tva-perf-name">
                    <span className="tva-rso-name__text">{name}</span>
                    {kind === 'rso' && row.branch_code && <span className="tva-perf-branch">{row.branch_code}</span>}
                </span>
                <span className="tva-perf-metric">
                    {salePct == null ? (
                        <span className="tva-perf-metric__val">
                            {Number(sale?.actual) ? `${compactRs(sale.actual)} sold` : ''} · no sale target
                        </span>
                    ) : (
                        <>
                            <span className={`tva-pill ${pctClass(salePct)}`}>{salePct}%</span>
                            <span className="tva-perf-metric__val">{compactRs(sale?.actual || 0)} / {compactRs(sale?.target || 0)}</span>
                        </>
                    )}
                </span>
                <span className="tva-perf-bar">{salePct != null && <Bar pct={salePct} />}</span>
                <span className="tva-rso-chev">{open ? <IconChevD size={16} /> : <IconChevR size={16} />}</span>
            </button>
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

/** KPI card — always showroom-based. % (mix) head → current overall mix %;
 *  ₹ head → achievement %. Bar/colour always = achievement vs target. */
const Kpi = ({ label, stores, slug }) => {
    const actual = sumHead(stores, slug, 'actual');
    const target = sumHead(stores, slug, 'target');           // effective ₹
    const saleActual = sumHead(stores, 'sale', 'actual');
    const isRatio = stores.some((s) => s.heads?.[slug]?.is_ratio);
    const achievement = target > 0 ? round1((actual / target) * 100) : null;   // bar + colour
    const mix = saleActual > 0 ? round1((actual / saleActual) * 100) : null;
    const value = isRatio ? mix : achievement;
    return (
        <div className="tva-kpi">
            <div className="tva-kpi__label">{label}{isRatio && <span className="tva-tag" style={{ marginLeft: 'var(--space-2)' }}>% of sale</span>}</div>
            <div className="tva-kpi__value">{value == null ? '—' : `${value}%`}</div>
            <div className="tva-kpi__sub">{isRatio ? `${compactRs(actual)} of total sale` : `${compactRs(actual)} / ${compactRs(target)}`}</div>
            <Bar pct={achievement} />
        </div>
    );
};

const bySaleDesc = (a, b) => (b.heads?.sale?.achievement_pct ?? -1) - (a.heads?.sale?.achievement_pct ?? -1);

export default function TargetDashboard() {
    const { user } = useAuth();
    const canSet = SET_ROLES.includes(user?.role);
    const [month, setMonth] = useState(activeMonth());
    const [data, setData]   = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);

    const [tab, setTab] = useState('showrooms');   // 'showrooms' | 'rsos'
    const [q, setQ] = useState('');
    const [page, setPage] = useState(1);
    const [perPage, setPerPage] = useState(25);
    const [openKeys, setOpenKeys] = useState(() => new Set());

    usePageHeaderSet({
        label: 'Performance', title: 'Target vs Achievement',
        tag: 'Showroom & RSO targets against live sales — month to date.',
    });

    useEffect(() => {
        let alive = true;
        setLoading(true); setError(null);
        targetsApi.dashboard(month)
            .then((d) => { if (alive) setData(d); })
            .catch((e) => { if (alive) setError(getApiErrorMessage(e)); })
            .finally(() => { if (alive) setLoading(false); });
        return () => { alive = false; };
    }, [month]);

    useEffect(() => { setPage(1); }, [q, tab, month]);

    const scheme = data?.scheme;
    const stores = useMemo(() => [...(data?.stores || [])].sort(bySaleDesc), [data]);
    const allRsos = data?.rsos || [];

    const toggle = (key) => setOpenKeys((s) => { const n = new Set(s); n.has(key) ? n.delete(key) : n.add(key); return n; });

    const rows = useMemo(() => {
        const src = tab === 'showrooms' ? stores : allRsos;
        const n = q.trim().toLowerCase();
        const txt = (r) => tab === 'showrooms'
            ? `${r.branch_name || ''} ${r.branch_code || ''}`
            : `${r.rso_name || ''} ${r.emp_code || ''} ${r.branch_code || ''}`;
        const filtered = n ? src.filter((r) => txt(r).toLowerCase().includes(n)) : src;
        return [...filtered].sort(bySaleDesc);
    }, [tab, stores, allRsos, q]);

    const pageRows = rows.slice((page - 1) * perPage, (page - 1) * perPage + perPage);
    const heads = tab === 'showrooms' ? STORE_HEADS : RSO_HEADS;
    const onTrack = stores.filter((s) => (s.heads?.sale?.achievement_pct ?? 0) >= 100).length;

    return (
        <PageContainer>
            <div className="tva-toolbar">
                <input type="month" className="tva-input" style={{ width: 'auto' }}
                    value={month} max={currentMonth()} onChange={(e) => setMonth(e.target.value)} aria-label="Select month" />
                {scheme && (
                    <span className={`tva-status tva-status--${scheme.status}`}>
                        {scheme.status === 'locked' ? 'Locked' : 'Draft'} · {prettyMonth(month)}
                    </span>
                )}
                <span className="tva-toolbar__spacer" />
                {canSet && <Link to={`/targets/set/showroom?month=${month}`}><AppButton variant="primary" size="sm">Set Targets</AppButton></Link>}
            </div>

            {loading && <div className="tva-empty">Loading…</div>}
            {!loading && error && <div className="tva-empty">{error}</div>}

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
                    <div className="tva-kpis">
                        <Kpi label="Sale" stores={stores} slug="sale" />
                        <Kpi label="Diamond" stores={stores} slug="diamond" />
                        <Kpi label="Antique / PJWS" stores={stores} slug="antique" />
                        <div className="tva-kpi">
                            <div className="tva-kpi__label">Showrooms on track</div>
                            <div className="tva-kpi__value">{onTrack}<span style={{ fontSize: 'var(--fs-body)', color: 'var(--color-neutral-400)' }}> / {stores.length}</span></div>
                            <div className="tva-kpi__sub">≥ 100% of sale target</div>
                            <Bar pct={stores.length ? (onTrack / stores.length) * 100 : null} />
                        </div>
                    </div>

                    <section className="tva-card">
                        <div className="tva-tabs">
                            <button className={tab === 'showrooms' ? 'is-active' : ''} onClick={() => setTab('showrooms')}>Showrooms ({stores.length})</button>
                            <button className={tab === 'rsos' ? 'is-active' : ''} onClick={() => setTab('rsos')}>Salespeople ({allRsos.length})</button>
                        </div>

                        <div className="tva-card__head">
                            <input type="search" className="tva-input tva-search" placeholder={tab === 'showrooms' ? 'Search showroom…' : 'Search name / emp code…'}
                                value={q} onChange={(e) => setQ(e.target.value)} />
                        </div>

                        {rows.length === 0 ? (
                            <div className="tva-empty">{q ? `No match for “${q}”.` : 'No targets for this month.'}</div>
                        ) : (
                            <>
                                <div className="tva-rso-list">
                                    {pageRows.map((r) => {
                                        const key = tab === 'showrooms' ? `s:${r.branch_id}` : `r:${r.rso_key}`;
                                        return <PerfRow key={key} row={r} kind={tab === 'showrooms' ? 'store' : 'rso'}
                                            heads={heads} open={openKeys.has(key)} onToggle={() => toggle(key)} />;
                                    })}
                                </div>
                                {rows.length > perPage && (
                                    <AppPagination
                                        currentPage={page} totalPages={Math.max(1, Math.ceil(rows.length / perPage))}
                                        totalItems={rows.length} pageSize={perPage}
                                        onPageChange={setPage} onPageSizeChange={(n) => { setPerPage(n); setPage(1); }}
                                        pageSizeOptions={[25, 50, 100]}
                                    />
                                )}
                            </>
                        )}
                    </section>
                </>
            )}
        </PageContainer>
    );
}
