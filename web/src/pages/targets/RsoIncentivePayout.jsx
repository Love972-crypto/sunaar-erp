import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import toast from 'react-hot-toast';

import { targetsApi } from '../../api/targets.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import {
    PageContainer,
    AppButton,
    AppDataTable,
    AppPagination,
    BrandLoader,
    KpiCard,
    ResponsiveGrid,
    SectionCard,
} from '../../components/shared/index.js';
import { IconChevR, IconChevD, IconRupee, IconUsers, IconCoins, IconAward, IconGem, IconStore } from '../../components/ui/Icons.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { compactRs, fullN, fullRs, prettyMonth } from '../../utils/numberFormat.js';
import { toCsv, downloadCsv } from '../../utils/csv.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import '../../styles/targets.css';
import '../../styles/targets-pages.css';
import { AppInput } from '../../components/shared/AppInput.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { useTargetOperation } from './useTargetOperation.js';

const currentMonth = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
const rs = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

/* Tabs — RSO uses the saved/finalized snapshot engine; the three non-RSO
   classes are store-level live computes (see Set Staff Incentive). */
const TABS = [
    { v: 'rso',            label: 'RSO',              unit: 'RSO' },
    { v: 'store_manager',  label: 'Showroom Manager', unit: 'manager' },
    { v: 'floor_manager',  label: 'Floor Manager',    unit: 'floor mgr' },
    { v: 'other_staff',    label: 'Other Staff',      unit: 'staff' },
];

/* Incentive-head palette — aligned with the app's category colours. */
const HEAD_DEFS_RSO = [
    { key: 'diamond',       label: 'Diamond',         tone: '#06b6d4' },
    { key: 'antique',       label: 'Antique / PJWS',  tone: '#8b5cf6' },
    { key: 'kitty',         label: 'Kitty',           tone: '#f59e0b' },
    { key: 'collection',    label: 'Collection',      tone: '#10b981' },
    { key: 'special_other', label: 'Special (other)', tone: '#f43f5e' },
];
const HEAD_DEFS_STAFF = [
    { key: 'sale',    label: 'Sale',           tone: '#6366f1' },
    { key: 'diamond', label: 'Diamond',        tone: '#06b6d4' },
    { key: 'antique', label: 'Antique / PJWS', tone: '#8b5cf6' },
    { key: 'kitty',   label: 'Kitty',          tone: '#f59e0b' },
];

/* "2026-07-01".."2026-07-10" → "1–10 Jul" (period window label). */
const fmtWin = (from, to) => {
    const d1 = Number(String(from).slice(8, 10)), d2 = Number(String(to).slice(8, 10));
    const mon = new Date(`${String(to).slice(0, 7)}-01T00:00:00`).toLocaleString('en-IN', { month: 'short' });
    return `${d1}–${d2} ${mon}`;
};

/* Gate metric slugs → owner-readable labels. The saved note strings
   ("kitty_vs_store_kitty < 80%", "collection ≥ 100% ↑1") are PARSED for
   display only — works for live rows and old finalized snapshots alike. */
const GATE_LABEL = {
    kitty_vs_store_kitty: 'Showroom kitty',
    collection:           'Collection',
    store_total_sale:     'Store sale',
    store_category_sale:  'Store category sale',
};
const gateInfo = (s) => {
    const m = /^(\S+)\s*(<|≥)\s*([\d.]+)\s*%(?:\s*↑(\d+))?$/.exec(String(s || '').trim());
    if (!m) return { dir: 'down', text: s };
    const name = GATE_LABEL[m[1]] || m[1].replace(/_/g, ' ');
    return m[2] === '<'
        ? { dir: 'down', text: `${name} was below ${m[3]}% → slab down` }
        : { dir: 'up',   text: `${name} crossed ${m[3]}% → slab up` };
};

/* One head's payout line inside the expanded panel. Kitty in period mode
   (kitty_periods_count ≥ 2) additionally lists each window's own line.
   Reading rule shown to users: ach% GROSS (actual) par, paisa NET par. */
const HeadLine = ({ label, h }) => {
    if (!h) return null;
    const bits = [];
    if (h.slab_pay)              bits.push(`slab ${rs(h.slab_pay)}${h.slab_rate != null ? ` @${h.slab_rate}%` : ''}`);
    if (h.tag_bonus_pay)         bits.push(`tag bonus +${rs(h.tag_bonus_pay)}`);
    if (h.special_pay)           bits.push(`special ${rs(h.special_pay)}`);
    if (h.negative_cut)          bits.push(`pay ${rs(h.pay)} − cut ${rs(h.negative_cut)}`);
    const netDiffers = h.net_value != null && Number(h.net_value) !== Number(h.actual);
    return (
        <div className="tva-mini">
            <div className="tva-mini__top">
                <span className="tva-mini__label">{label}{h.slab_down ? <span className="tva-tag">−{h.slab_down} slab</span> : null}{h.slab_up ? <span className="tva-tag">+{h.slab_up} slab</span> : null}</span>
                <span className="tva-pill tva-pill--good">{rs(h.total)}</span>
            </div>
            <div className="tva-mini__sub">
                {h.target != null && (
                    <>
                        target {compactRs(h.target)} · achieved {compactRs(h.actual)}
                        {h.achievement_pct != null && <> ({h.achievement_pct}%)</>}
                        {netDiffers && <> · net {compactRs(h.net_value)} ← paid on this</>}
                    </>
                )}
                {h.target == null && h.actual != null && <>value {compactRs(h.actual)}</>}
                {bits.length > 0 && <> · {bits.join(' · ')}</>}
            </div>
            {h.gates?.length > 0 && (
                <div className="tva-mini__gates">
                    {h.gates.map((g, i) => {
                        const gi = gateInfo(g);
                        return (
                            <span key={i} className={`tva-mini__gate${gi.dir === 'up' ? ' is-up' : ''}`}>
                                {gi.dir === 'up' ? '▲' : '▼'} {gi.text}
                            </span>
                        );
                    })}
                </div>
            )}
            {h.periods?.length > 0 && (
                <div className="tva-mini__periods">
                    {h.periods.map((p) => {
                        const pNetDiffers = p.net_value != null && Number(p.net_value) !== Number(p.actual);
                        return (
                            <div className="tva-mini__prow" key={p.no}>
                                <span className="tva-mini__pwin">P{p.no} · {fmtWin(p.from, p.to)}</span>
                                <span className="tva-mini__pmid">
                                    target {compactRs(p.target)} · achieved {compactRs(p.actual)} ({p.achievement_pct}%)
                                    {pNetDiffers && <> · net {compactRs(p.net_value)}</>}
                                    {(p.negative_cut > 0 || Number(p.net_value) < 0)
                                        ? <> · cut −{rs(p.negative_cut)}{p.cut_rate != null && <> @{p.cut_rate}%{p.cut_from_period ? ` (P${p.cut_from_period} slab)` : ''}</>}</>
                                        : (p.slab_rate != null && <> → slab {p.slab_rate}%</>)}
                                </span>
                                <span className="tva-pill">{rs(p.total)}</span>
                            </div>
                        );
                    })}
                </div>
            )}
            {h.periods_stale && <div className="tva-mini__note">Period data is syncing — showing the monthly figure for now (switches to period-wise automatically on the next sync).</div>}
            {h.reconcile && <div className="tva-mini__note tva-mini__note--warn">⚠ Period net {compactRs(h.reconcile.periods_net)} ≠ month net {compactRs(h.reconcile.month_net)} — sync catch-up pending; verify before finalizing.</div>}
        </div>
    );
};

const PERCENT_ACTUAL_PARAMS = new Set([
    'bill_vs_bandhan',
    'gap_ratio',
    'kitty_upsell',
    'mystery_audit',
    'data_fill_rate',
]);

const scoreNumber = (value, maximumFractionDigits = 1) => {
    if (value == null || value === '') return '—';
    const number = Number(value);
    if (!Number.isFinite(number)) return '—';
    return number.toLocaleString('en-IN', { maximumFractionDigits });
};

const scorePct = (value, preserveHighPrecision = false) => {
    const number = Number(value);
    if (value == null || !Number.isFinite(number)) return '—';
    const maximumFractionDigits = preserveHighPrecision || Math.abs(number) < 100 ? 1 : 0;
    return `${scoreNumber(number, maximumFractionDigits)}%`;
};

const isPercentageActual = (param) =>
    Number(param.section) === 1
    && (param.source === 'manual' || PERCENT_ACTUAL_PARAMS.has(param.param_key));

const scoringMetricDetail = (param) => {
    if (Number(param.section) === 2) {
        return {
            display: `Actual ${scoreNumber(param.actual)} · Target ${scoreNumber(param.target)}`,
            title: `Actual ${fullN(param.actual, 1)}; target ${fullN(param.target, 1)}`,
        };
    }

    if (isPercentageActual(param)) {
        return {
            display: `Actual ${scorePct(param.actual, true)} · Target ${scorePct(param.target_pct, true)}`,
            title: `Actual ${scorePct(param.actual, true)}; target ${scorePct(param.target_pct, true)}`,
        };
    }

    const targetValue = Number(param.base || 0) * Number(param.target_pct || 0) / 100;
    return {
        display: `Actual ${compactRs(param.actual)} · Target ${compactRs(targetValue)}`,
        title: `Actual ${fullRs(param.actual)}; target ${fullRs(targetValue)} (${scorePct(param.target_pct, true)} of ${fullRs(param.base)})`,
    };
};

const scoringState = (value) => {
    const achievement = Number(value);
    if (value == null || !Number.isFinite(achievement)) {
        return { className: 'is-na', label: 'Not scored' };
    }
    if (achievement >= 100) {
        return { className: 'is-good', label: 'Target met' };
    }
    return { className: 'is-bad', label: 'Below target' };
};

const ScoreMetric = ({ param }) => {
    const detail = scoringMetricDetail(param);
    const state = scoringState(param.ach_pct);
    const rawAchievement = Number(param.ach_pct);
    const progress = Number.isFinite(rawAchievement)
        ? Math.min(100, Math.max(0, rawAchievement))
        : 0;

    return (
        <div className={`tgx-score-metric ${state.className}`}>
            <strong title={param.label}>{param.label}</strong>
            <span className="tgx-score-metric__detail" title={detail.title}>{detail.display}</span>
            <span
                className="tgx-score-progress"
                role="progressbar"
                aria-label={`${param.label} target achievement`}
                aria-valuemin="0"
                aria-valuemax="100"
                aria-valuenow={progress}
                aria-valuetext={param.ach_pct == null ? 'Not scored' : `${scorePct(param.ach_pct, true)} of target`}
            >
                <span style={{ '--score-progress': `${progress}%` }} />
            </span>
        </div>
    );
};

const ScoreAchievement = ({ param }) => {
    const state = scoringState(param.ach_pct);
    return (
        <div className={`tgx-score-achievement ${state.className}`}>
            <strong>{scorePct(param.ach_pct)}</strong>
            <span>{state.label}</span>
        </div>
    );
};

const SCORE_COLUMNS = [
    {
        key: 'metric',
        header: 'Metric',
        render: (param) => <ScoreMetric param={param} />,
    },
    {
        key: 'achievement',
        header: 'Achievement',
        align: 'right',
        render: (param) => <ScoreAchievement param={param} />,
    },
    {
        key: 'weightage',
        header: 'Weight',
        align: 'right',
        render: (param) => scoreNumber(param.weightage),
    },
    {
        key: 'score',
        header: 'Score',
        align: 'right',
        render: (param) => <strong className="tgx-score-points">{scoreNumber(param.score)}</strong>,
    },
];

const scoringMobileCard = (param) => {
    const detail = scoringMetricDetail(param);
    return {
        title: param.label,
        meta: <ScoreAchievement param={param} />,
        fields: [
            { key: 'actual-target', label: 'ACTUAL / TARGET', value: <span title={detail.title}>{detail.display}</span> },
            { key: 'weightage', label: 'WEIGHT', value: scoreNumber(param.weightage) },
            { key: 'score', label: 'SCORE', value: <strong>{scoreNumber(param.score)}</strong> },
        ],
    };
};

const ScoreGroup = ({ title, params }) => {
    if (!params.length) return null;
    return (
        <section className="tgx-score-group" aria-label={title}>
            <header className="tgx-score-group__head">
                <h4>{title}</h4>
                <span>{params.length} parameter{params.length === 1 ? '' : 's'}</span>
            </header>
            <AppDataTable
                className="tgx-score-table"
                caption={`${title} scoring parameters`}
                columns={SCORE_COLUMNS}
                rows={params}
                getRowId={(param) => param.param_key}
                mobileCard={scoringMobileCard}
                minRows={params.length}
            />
        </section>
    );
};

const ScoringBreakdown = ({ row }) => {
    const params = row.scoring?.params || [];
    const percentageParams = params.filter((param) => Number(param.section) === 1);
    const valueParams = params.filter((param) => Number(param.section) === 2);

    return (
        <section className="tgx-score-block" aria-label={`Scoring breakdown for ${row.name || row.emp_code || 'record'}`}>
            <div className="tgx-score-summary">
                <div className="tgx-score-summary__intro">
                    <span>SCORING RESULT</span>
                    <strong>{scorePct(row.scoring.total_score_pct, true)}</strong>
                    <small>Weighted score across {params.length} active parameters</small>
                </div>
                <div className="tgx-score-summary__metric">
                    <span>PAYOUT RATE</span>
                    <strong>{scorePct(row.scoring.payout_pct, true)}</strong>
                    <small>Applied to base incentive</small>
                </div>
                <div className="tgx-score-summary__metric">
                    <span>FINAL INCENTIVE</span>
                    <strong>{rs(row.total)}</strong>
                    <small>
                        {row.base_incentive == null
                            ? 'Scored monthly payout'
                            : `${rs(row.base_incentive)} × ${scorePct(row.scoring.payout_pct, true)}`}
                    </small>
                </div>
            </div>

            <ResponsiveGrid mobile={1} tablet={1} desktop={1} className="tgx-score-groups">
                <ScoreGroup title="Rate-Based Metrics" params={percentageParams} />
                <ScoreGroup title="Count-Based Metrics" params={valueParams} />
            </ResponsiveGrid>
        </section>
    );
};

const ScoringUnavailable = () => (
    <div className="tgx-score-empty" role="status">
        <strong>Scoring unavailable</strong>
        <span>No active scoring parameters were returned for this payout.</span>
    </div>
);

const PayRow = ({ row, open, onToggle, headDefs }) => {
    const panelId = `payout-${String(row.rso_key || row.emp_code || 'row').replace(/[^a-zA-Z0-9_-]/g, '-')}`;

    return (
        <div className={`tva-rso-card ${open ? 'is-open' : ''}`}>
            <AppButton variant="ghost" size="sm" contentLayout="grid"
                type="button"
                className="tva-perf-head tva-perf-head--rso"
                onClick={onToggle}
                aria-expanded={open}
                aria-controls={panelId}
            >
                <span className="tva-perf-id tgx-code tgx-code--emp">{row.emp_code || '—'}</span>
                <span className="tva-perf-name">
                    <span className="tva-rso-name__text">{row.name}</span>
                </span>
                <span className="tva-perf-showroom">
                    <span className="tva-perf-showroom__label">Showroom</span>
                    <span className="tva-perf-branch">{row.branch_code || '—'}</span>
                </span>
                <span className="tva-perf-metric">
                    <span className="tva-pill tva-pill--good">{rs(row.total)}</span>
                </span>
                <span className="tva-rso-chev">{open ? <IconChevD size={16} /> : <IconChevR size={16} />}</span>
            </AppButton>
            <AnimatePresence initial={false}>
                {open && (
                    <motion.div
                        key="body"
                        id={panelId}
                        role="region"
                        aria-label={`Payout details for ${row.name || row.emp_code || 'record'}`}
                        className="tva-rso-body"
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.22, ease: [0.4, 0, 0.2, 1] }}
                    >
                        <div className="tva-perf-grid">
                            {headDefs.map((hd) => <HeadLine key={hd.key} label={hd.label} h={row.heads?.[hd.key]} />)}
                        </div>
                        {row.scoring?.params?.length > 0
                            ? <ScoringBreakdown row={row} />
                            : <ScoringUnavailable />}
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};

/* One breakdown line — label · share-bar · ₹ · % of total · optional meta. */
const BreakdownBar = ({ label, value, total, tone, meta }) => {
    const pct = total > 0 ? Math.round((value / total) * 1000) / 10 : 0;
    return (
        <div className="tgx-bd-row">
            <span className="tgx-bd-label">{label}</span>
            <span className="tgx-bd-track" aria-hidden>
                <span className="tgx-bd-fill" style={{ width: `${Math.min(100, pct)}%`, background: tone }} />
            </span>
            <span className="tgx-bd-val tgx-ach">{rs(value)}</span>
            <span className="tgx-bd-pct">{pct}%</span>
            {meta != null && <span className="tgx-bd-meta">{meta}</span>}
        </div>
    );
};

/* One showroom row — collapsed = share bar of grand total; expanded = head split. */
const ShowroomBar = ({ s, grand, open, onToggle, headDefs, unit }) => {
    const pct = grand > 0 ? Math.round((s.total / grand) * 1000) / 10 : 0;
    const heads = headDefs
        .map((h) => ({ ...h, value: s.heads?.[h.key] || 0 }))
        .filter((h) => h.value > 0)
        .sort((a, b) => b.value - a.value);
    return (
        <div className={`tgx-shroom ${open ? 'is-open' : ''}`}>
            <AppButton variant="ghost" size="sm" contentLayout="grid" type="button" className="tgx-shroom__head" onClick={onToggle} aria-expanded={open}>
                <span className="tgx-bd-label">{s.code}</span>
                <span className="tgx-bd-track" aria-hidden>
                    <span className="tgx-bd-fill" style={{ width: `${Math.min(100, pct)}%`, background: '#6366f1' }} />
                </span>
                <span className="tgx-bd-val tgx-ach">{rs(s.total)}</span>
                <span className="tgx-bd-pct">{pct}%</span>
                <span className="tgx-shroom__chev">{open ? <IconChevD size={15} /> : <IconChevR size={15} />}</span>
                <span className="tgx-bd-meta">{s.paid}/{s.rsos} {unit} paid</span>
            </AppButton>
            <AnimatePresence initial={false}>
                {open && (
                    <motion.div key="body" className="tgx-shroom__body"
                        initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.2, ease: [0.4, 0, 0.2, 1] }}>
                        <div className="tgx-shroom__heads">
                            {heads.length
                                ? heads.map((h) => (
                                    <BreakdownBar key={h.key} label={h.label} value={h.value} total={s.total} tone={h.tone} />
                                  ))
                                : <div className="tva-empty">No head split for this showroom.</div>}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};

export default function RsoIncentivePayout() {
    const operation = useTargetOperation();
    const [params, setParams] = useSearchParams();
    const month = params.get('month') || currentMonth();

    usePageHeaderSet({
        label: 'Sales', title: 'Incentive (₹)',
        tag: 'Computed ₹ incentive from the locked config + live actuals — RSO, Showroom Manager, Floor Manager & Other Staff.',
    });

    const { user } = useAuth();
    const isAdmin = ['super_admin', 'admin'].includes(user?.role);
    /* RSO see only their own RSO incentive; staff tabs are for managers/admins. */
    const showStaffTabs = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager'].includes(user?.role);
    const tabs = showStaffTabs ? TABS : TABS.filter((t) => t.v === 'rso');

    const [tab, setTab] = useState('rso');
    const tabDef = TABS.find((t) => t.v === tab) || TABS[0];
    const isRso = tab === 'rso';
    const headDefs = isRso ? HEAD_DEFS_RSO : HEAD_DEFS_STAFF;

    const [q, setQ] = useState('');
    const [page, setPage] = useState(1);
    const [openKeys, setOpenKeys] = useState(() => new Set());
    const [openShrooms, setOpenShrooms] = useState(() => new Set());
    const [live, setLive] = useState(false);          // admin: view live numbers even when finalized (RSO only)
    const [finalizing, setFinalizing] = useState(false);
    const [confirmFinalize, setConfirmFinalize] = useState(null);
    const [shPage, setShPage] = useState(1);

    /* Branches → branch_id → code map for the showroom breakdown. Rarely
       changes, so cache it longer; never blocks the page. */
    const branchesQ = useApiQuery(
        ['targets', 'branches'],
        () => targetsApi.branches(),
        { staleTime: 10 * 60 * 1000 },
    );
    const branchMap = useMemo(
        () => Object.fromEntries((branchesQ.data || []).map((b) => [b.id, b.code])),
        [branchesQ.data],
    );
    const branchReady = !branchesQ.loading;

    /* Payout — cached 60s, instant on revisit. A finalized RSO snapshot is
       frozen (don't poll); live + staff tabs recompute every 10 min. */
    const payoutQ = useApiQuery(
        ['targets', 'incentive-payout', { month, live, tab }],
        () => targetsApi.incentivePayout(month, live, tab),
        { refetchInterval: (query) => (query.state.data?.finalized && !live ? false : 10 * 60 * 1000) },
    );
    const data    = payoutQ.data;
    const loading = payoutQ.loading;
    const error   = payoutQ.error;
    const load    = payoutQ.refetch;

    useEffect(() => { setPage(1); setOpenKeys(new Set()); }, [q, month, tab, live]);
    useEffect(() => { setShPage(1); setOpenShrooms(new Set()); }, [month, live, tab]);

    const finalize = async () => {
        if (!confirmFinalize || !isAdmin || !operation.start()) return;
        setFinalizing(true);
        try {
            const r = await targetsApi.finalizeIncentive(confirmFinalize.month, confirmFinalize.tab);
            toast.success(`Finalized — ${r.count} ${tabDef.unit}${r.count === 1 ? '' : 's'} · ${rs(r.grandTotal)}`);
            if (r.grandTotalChanged && r.previousGrandTotal != null) {
                toast(`Dhyan dein: pichhle finalize se total badla — ${rs(r.previousGrandTotal)} → ${rs(r.grandTotal)}`, { icon: '⚠️', duration: 7000 });
            }
            setConfirmFinalize(null); setLive(false); load();
        } catch (e) { operation.fail(getApiErrorMessage(e)); toast.error(getApiErrorMessage(e)); }
        finally { setFinalizing(false); operation.finish(); }
    };

    const toggle = (k) => setOpenKeys((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; });
    const toggleShroom = (c) => setOpenShrooms((s) => { const n = new Set(s); n.has(c) ? n.delete(c) : n.add(c); return n; });

    const rows = useMemo(() => {
        const src = data?.rows || [];
        const n = q.trim().toLowerCase();
        return n ? src.filter((r) => `${r.name || ''} ${r.emp_code || ''} ${r.branch_code || ''}`.toLowerCase().includes(n)) : src;
    }, [data, q]);
    const pageCount = rows.length > 0
        ? Math.ceil(rows.length / PAGINATION_PAGE_SIZE)
        : 0;
    const validPage = Math.min(Math.max(1, page), pageCount || 1);
    const pageRows = rows.slice(
        (validPage - 1) * PAGINATION_PAGE_SIZE,
        validPage * PAGINATION_PAGE_SIZE,
    );

    /* ── Analysis (client-side from the full, unfiltered payout) ── */
    const allRows = data?.rows || [];
    const grand = Number(data?.grandTotal) || 0;

    const headTotals = useMemo(() => {
        const sum = (h) => allRows.reduce((a, r) => a + Number(r.heads?.[h]?.total || 0), 0);
        return headDefs
            .map((h) => ({ ...h, value: sum(h.key) }))
            .filter((h) => h.value > 0)
            .sort((a, b) => b.value - a.value);
    }, [data, headDefs]);

    const byShowroom = useMemo(() => {
        const m = {};
        allRows.forEach((r) => {
            if (r.branch_id == null) return;
            const code = branchMap[r.branch_id] || r.branch_code || `#${r.branch_id}`;
            const e = (m[code] ||= { code, total: 0, rsos: 0, paid: 0, heads: {} });
            e.total += Number(r.total || 0);
            e.rsos += 1;
            if (Number(r.total) > 0) e.paid += 1;
            headDefs.forEach((h) => { e.heads[h.key] = (e.heads[h.key] || 0) + Number(r.heads?.[h.key]?.total || 0); });
        });
        return Object.values(m).filter((s) => s.total > 0).sort((a, b) => b.total - a.total);
    }, [data, branchMap, headDefs]);

    const shPages = byShowroom.length > 0
        ? Math.ceil(byShowroom.length / PAGINATION_PAGE_SIZE)
        : 0;
    const shPageSafe = Math.min(Math.max(1, shPage), shPages || 1);
    const shroomRows = byShowroom.slice(
        (shPageSafe - 1) * PAGINATION_PAGE_SIZE,
        shPageSafe * PAGINATION_PAGE_SIZE,
    );

    useEffect(() => {
        if (!data || payoutQ.isFetching) return;
        if (page !== validPage) setPage(validPage);
        if (shPage !== shPageSafe) setShPage(shPageSafe);
    }, [data, page, payoutQ.isFetching, shPage, shPageSafe, validPage]);

    const topEarner = allRows.length ? allRows.reduce((b, r) => (r.total > (b?.total || 0) ? r : b), null) : null;

    const download = () => {
        const rowsAll = data?.rows || [];
        if (!rowsAll.length) return;

        /* Union of scoring parameters across everyone — same scorecard per
           class, but built defensively so columns line up even if a row is
           missing one. Empty when the class has no scoring (RSO/staff pre-scoring). */
        const scoreParams = [];
        const seen = new Set();
        for (const r of rowsAll) {
            for (const p of (r.scoring?.params || [])) {
                if (!seen.has(p.param_key)) { seen.add(p.param_key); scoreParams.push({ key: p.param_key, label: p.label }); }
            }
        }
        const hasScoring = scoreParams.length > 0;
        const num  = (v) => Math.round(Number(v || 0));
        const pctF = (v) => (v == null ? '' : v);
        const findP = (r, key) => (r.scoring?.params || []).find((x) => x.param_key === key);

        const cols = [
            { key: 'emp_code',    label: 'Emp Code', format: (v) => v || '' },
            { key: 'name',        label: 'Name',     format: (v) => v || '' },
            { key: 'branch_code', label: 'Branch',   format: (v) => v || '' },
            ...headDefs.map((h) => ({ key: `heads.${h.key}.total`, label: `${h.label} (₹)`, format: num })),
        ];
        if (hasScoring) cols.push({ key: 'base_incentive', label: 'Base Incentive (₹)', format: (v, r) => num(v ?? r.total) });
        cols.push({ key: 'total', label: 'Incentive Total (₹)', format: num });
        if (hasScoring) {
            cols.push({ key: 'scoring.total_score_pct', label: 'Score %',  format: pctF });
            cols.push({ key: 'scoring.payout_pct',      label: 'Payout %', format: pctF });
            for (const sp of scoreParams) {
                cols.push({ key: `score:${sp.key}:score`, label: `${sp.label} Score`, format: (_v, r) => { const p = findP(r, sp.key); return p ? p.score : ''; } });
                cols.push({ key: `score:${sp.key}:ach`,   label: `${sp.label} Ach %`, format: (_v, r) => { const p = findP(r, sp.key); return p ? pctF(p.ach_pct) : ''; } });
            }
        }
        downloadCsv(`incentive-${tab}-${month}.csv`, toCsv(rowsAll, cols));
        toast.success(`${rowsAll.length} ${tabDef.unit}${rowsAll.length === 1 ? '' : 's'} downloaded${hasScoring ? ' (with scoring)' : ''}.`);
    };

    return (
        <PageContainer as="section" className="tgx tgx--payout">
            <ConfirmDialog open={Boolean(confirmFinalize)} title="Finalize incentive?"
                message={<><p>Save {confirmFinalize?.label} incentive for {prettyMonth(confirmFinalize?.month || month)}. This freezes the month's payout; re-finalizing can update it later.</p>{operation.error && <p role="alert">{operation.error}</p>}</>}
                confirmLabel="Finalize incentive" tone="primary" busy={finalizing}
                onCancel={() => { if (!operation.busy) setConfirmFinalize(null); }} onConfirm={finalize} />
            <div className="tva-toolbar">
                <AppInput layout="inline" type="month" className="sov-date" value={month} max={currentMonth()}
                    onChange={(_value, e) => setParams({ month: e.target.value || currentMonth() })} aria-label="Select month" />
                {data?.scheme && <span className={`tva-status tva-status--${data.scheme.status}`}>{data.locked ? 'Locked' : 'Draft'} · {prettyMonth(month)}</span>}
                {data?.finalized && !live && <span className="tva-status tva-status--locked">✓ Finalized{data.finalized_at ? ` · ${new Date(data.finalized_at).toLocaleDateString('en-IN')}` : ''}</span>}
                {live && <span className="tva-status tva-status--draft">Live (unsaved)</span>}
                {!isRso && !data?.finalized && !live && <span className="tva-status tva-status--draft">Live · config-driven</span>}
                <span className="tva-toolbar__spacer" />
                <AppButton variant="ghost" size="sm" loading={payoutQ.isFetching} onClick={load}>Refresh</AppButton>
                {isAdmin && data?.finalized && (
                    <AppButton variant="ghost" size="sm" onClick={() => setLive((v) => !v)}>{live ? 'View saved' : 'View live'}</AppButton>
                )}
                {isAdmin && (
                    <AppButton variant="primary" size="sm" loading={finalizing} disabled={!data || Boolean(error) || payoutQ.isFetching} onClick={() => setConfirmFinalize({ month, tab, label: tabDef.label })}>{data?.finalized ? 'Re-finalize' : 'Finalize & Save'}</AppButton>
                )}
                {isAdmin && (
                    <AppButton to={isRso ? `/targets/incentive?month=${month}` : `/targets/staff-incentive?month=${month}`} variant="ghost" size="sm">{isRso ? 'Incentive config' : 'Staff config'}</AppButton>
                )}
                {data?.rows?.length > 0 && <AppButton variant="ghost" size="sm" onClick={download}>Download CSV</AppButton>}
            </div>

            {/* class tabs */}
            <div className="tva-tabs" role="tablist"
                 style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', margin: 'var(--space-2) 0 var(--space-3)' }}>
                {tabs.map((t) => (
                    <AppButton key={t.v} role="tab" aria-selected={tab === t.v}
                        variant={tab === t.v ? 'primary' : 'ghost'} size="sm"
                        onClick={() => { if (tab !== t.v) { setTab(t.v); setLive(false); } }}>
                        {t.label}
                    </AppButton>
                ))}
            </div>

            {loading && <BrandLoader label="Computing payout…" className="tgx-loader" />}
            {!loading && error && <div className="tva-empty" role="alert">{error}<AppButton variant="secondary" onClick={load}>Retry</AppButton></div>}
            {payoutQ.backgroundError && <div className="tva-note" role="alert">Payout refresh failed. Previously loaded amounts remain visible.<AppButton variant="secondary" loading={payoutQ.isFetching} onClick={load}>Retry</AppButton></div>}

            {!loading && !error && (
                <>
                    {(() => {
                        const all = data?.rows || [];
                        const paid = all.filter((r) => r.total > 0);
                        const avg = paid.length ? (data.grandTotal || 0) / paid.length : 0;
                        const unitCap = tabDef.unit.charAt(0).toUpperCase() + tabDef.unit.slice(1);
                        return (
                            <div className="kpi-strip tgx-kpis">
                                <KpiCard
                                    accent="indigo"
                                    icon={<IconRupee size={16} />}
                                    label={`Total incentive · ${prettyMonth(month)}`}
                                    value={rs(data?.grandTotal)}
                                    sub={data?.finalized && !live ? '✓ Finalized' : 'Live estimate'}
                                />
                                {all.length >= 1 && (
                                    <>
                                        <KpiCard
                                            accent="blue"
                                            icon={<IconUsers size={16} />}
                                            label={`${unitCap} paid`}
                                            value={paid.length}
                                            sub={`of ${all.length} total`}
                                        />
                                        <KpiCard
                                            accent="violet"
                                            icon={<IconCoins size={16} />}
                                            label={`Avg / paid ${tabDef.unit}`}
                                            value={rs(avg)}
                                            sub="mean incentive"
                                        />
                                        {topEarner && topEarner.total > 0 && (
                                            <KpiCard
                                                accent="amber"
                                                icon={<IconAward size={16} />}
                                                label="Top earner"
                                                value={rs(topEarner.total)}
                                                sub={`${topEarner.name || '—'}${topEarner.branch_code ? ` · ${topEarner.branch_code}` : ''}`}
                                            />
                                        )}
                                    </>
                                )}
                            </div>
                        );
                    })()}

                    {grand > 0 && (
                        <SectionCard
                            id="tgx-by-head"
                            title={<span className="tgx-sc-ttl"><IconGem size={15} /> Incentive by head</span>}
                            sub={`share of ${rs(grand)} · ${prettyMonth(month)}`}
                            defaultOpen
                        >
                            <div className="tgx-bd-list">
                                {headTotals.length
                                    ? headTotals.map((h) => (
                                        <BreakdownBar key={h.key} label={h.label} value={h.value} total={grand} tone={h.tone} />
                                      ))
                                    : <div className="tva-empty">No head breakdown.</div>}
                            </div>
                        </SectionCard>
                    )}

                    {grand > 0 && (
                        <SectionCard
                            id="tgx-by-showroom"
                            footer={(
                                <AppPagination
                                    page={shPageSafe}
                                    pageCount={shPages}
                                    totalRecords={byShowroom.length}
                                    onChange={setShPage}
                                    loading={payoutQ.isFetching || branchesQ.isFetching}
                                    ariaControls="tgx-by-showroom"
                                    ariaLabel="Showroom payout pagination"
                                />
                            )}
                            title={<span className="tgx-sc-ttl"><IconStore size={15} /> Incentive by showroom</span>}
                            sub={`${byShowroom.length} showroom${byShowroom.length === 1 ? '' : 's'} · ${prettyMonth(month)}`}
                            defaultOpen
                        >
                            <div className="tgx-bd-list">
                                {!branchReady ? (
                                    <div className="tva-empty">Resolving showrooms…</div>
                                ) : shroomRows.length ? (
                                    <>
                                        {shroomRows.map((s) => (
                                            <ShowroomBar key={s.code} s={s} grand={grand} headDefs={headDefs} unit={tabDef.unit}
                                                open={openShrooms.has(s.code)} onToggle={() => toggleShroom(s.code)} />
                                        ))}
                                    </>
                                ) : (
                                    <div className="tva-empty">No showroom breakdown.</div>
                                )}
                            </div>
                        </SectionCard>
                    )}

                    <SectionCard
                        id="tgx-payout-list"
                        footer={(
                            <AppPagination
                                page={validPage}
                                pageCount={pageCount}
                                totalRecords={rows.length}
                                onChange={setPage}
                                loading={payoutQ.isFetching}
                                ariaControls="tgx-payout-list"
                                ariaLabel={`${tabDef.label} payout pagination`}
                            />
                        )}
                        title={`Payout by ${tabDef.label}`}
                        sub={`${rows.length} ${tabDef.unit}${rows.length === 1 ? '' : 's'} · ${prettyMonth(month)}`}
                        right={
                            <AppInput layout="inline" type="search" className="tva-input tva-search" placeholder="Search name / emp code / showroom…"
                                value={q} onChange={(_value, e) => setQ(e.target.value)} aria-label="Search" />
                        }
                    >
                        {rows.length === 0 ? (
                            <div className="tva-empty">
                                {q ? `No match for “${q}”.`
                                    : isRso ? 'No RSO incentive for this month — set targets + incentive config first.'
                                        : `No ${tabDef.label} incentive for this month — set store targets + Staff incentive config first.`}
                            </div>
                        ) : (
                            <>
                                <div className="tva-perf-columns tva-perf-columns--payout" aria-hidden="true">
                                    <span>Emp code</span>
                                    <span>Name</span>
                                    <span>Showroom</span>
                                    <span className="tva-perf-columns__right">Incentive</span>
                                    <span />
                                </div>
                                <div className="tva-rso-list">
                                    {pageRows.map((r) => (
                                        <PayRow key={r.rso_key} row={r} headDefs={headDefs} open={openKeys.has(r.rso_key)} onToggle={() => toggle(r.rso_key)} />
                                    ))}
                                </div>
                            </>
                        )}
                        <p className="tva-card__hint" style={{ marginTop: 'var(--space-3)' }}>
                            {isRso
                                ? (data?.finalized && !live
                                    ? <>Saved snapshot — finalized payout for {prettyMonth(month)} (frozen). {isAdmin && '“Re-finalize” recomputes and saves again; “View live” shows current numbers.'}</>
                                    : <>Live — RSO incentive config (slabs + gates + tag bonus + special tags + kitty negative cut) × actual sales/kitty/collection. {isAdmin && '“Finalize & Save” freezes the month’s payout.'}</>)
                                : (data?.finalized && !live
                                    ? <>Saved snapshot — finalized {tabDef.label} payout for {prettyMonth(month)} (frozen). {isAdmin && '“Re-finalize” recomputes and saves again; “View live” shows current numbers.'}</>
                                    : <>Live — each {tabDef.unit} earns on their showroom’s performance: Sale ach%, Diamond/Antique (% of total sale), Kitty ach% × Staff incentive config slabs. Gate: store sale &lt; 80% → Diamond &amp; Antique drop one slab. {isAdmin && '“Finalize & Save” freezes the month; edit slabs via “Staff config”.'}</>)}
                        </p>
                    </SectionCard>
                </>
            )}
        </PageContainer>
    );
}
