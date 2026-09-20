import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import toast from 'react-hot-toast';

import { targetsApi } from '../../api/targets.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import {
    PageContainer,
    AppButton,
    AppDataTable,
    AppPagination,
    AppSearchBar,
    DisclosureButton,
    KpiCard,
    ResponsiveGrid,
    SectionCard,
} from '../../components/shared/index.js';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { IconChevR, IconChevD, IconRupee, IconUsers, IconCoins, IconAward, IconChartBars, IconStore } from '../../components/ui/Icons.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { compactRs, fullN, fullRs, prettyMonth } from '../../utils/numberFormat.js';
import { downloadCsv } from '../../utils/csv.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import {
    TargetLoadFailure, TargetLoadingState, istDateTime, istTime, payoutBreakdownGap, payoutReportCsv, payoutShowroomRows, payoutTargetText,
} from './targetEditorModel.js';
import { TargetMonthFilter } from './TargetMonthFilter.jsx';
import '../../styles/targets.css';
import '../../styles/targets-pages.css';

const currentMonth = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);

/** A known, finite amount. A missing figure is never shown as ₹0 — a real
 *  zero payout and "we do not have this number" are different facts. */
const known = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const rs = (n) => (known(n) ? `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 0 })}` : '—');

/* Tabs — RSO uses the saved/finalized snapshot engine; the three non-RSO
   classes are store-level live computes (see Set Staff Incentive). */
const TABS = [
    { v: 'rso',            label: 'RSO',              unit: 'RSO' },
    { v: 'store_manager',  label: 'Showroom Manager', unit: 'manager' },
    { v: 'floor_manager',  label: 'Floor Manager',    unit: 'floor mgr' },
    { v: 'other_staff',    label: 'Other Staff',      unit: 'staff' },
];

/* Incentive-head tones — semantic runtime tokens, never literal colours, and
   every bar is paired with its head's text label. */
const HEAD_DEFS_RSO = [
    { key: 'diamond',       label: 'Diamond',         tone: 'var(--color-info)' },
    { key: 'antique',       label: 'Antique / PJWS',  tone: 'var(--color-accent)' },
    { key: 'kitty',         label: 'Kitty',           tone: 'var(--color-warning)' },
    { key: 'collection',    label: 'Collection',      tone: 'var(--color-success)' },
    { key: 'special_other', label: 'Special (other)', tone: 'var(--color-danger)' },
];
const HEAD_DEFS_STAFF = [
    { key: 'sale',    label: 'Sale',           tone: 'var(--color-text-muted)' },
    { key: 'diamond', label: 'Diamond',        tone: 'var(--color-info)' },
    { key: 'antique', label: 'Antique / PJWS', tone: 'var(--color-accent)' },
    { key: 'kitty',   label: 'Kitty',          tone: 'var(--color-warning)' },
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
    const netDiffers = known(h.net_value) && Number(h.net_value) !== Number(h.actual);
    return (
        <div className="tva-mini">
            <div className="tva-mini__top">
                <span className="tva-mini__label">{label}{h.slab_down ? <span className="tva-tag">−{h.slab_down} slab</span> : null}{h.slab_up ? <span className="tva-tag">+{h.slab_up} slab</span> : null}</span>
                <span className="tva-pill tva-pill--good">{rs(h.total)}</span>
            </div>
            <div className="tva-mini__sub">
                {h.target != null && (
                    <>
                        target {payoutTargetText(h, compactRs)} · achieved {known(h.actual) ? compactRs(h.actual) : 'not reported'}
                        {h.achievement_pct != null && <> ({h.achievement_pct}%)</>}
                        {netDiffers && <> · net {compactRs(h.net_value)} ← paid on this</>}
                    </>
                )}
                {h.target == null && h.actual != null && <>value {known(h.actual) ? compactRs(h.actual) : 'not reported'}</>}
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
                        const pNetDiffers = known(p.net_value) && Number(p.net_value) !== Number(p.actual);
                        return (
                            <div className="tva-mini__prow" key={p.no}>
                                <span className="tva-mini__pwin">P{p.no} · {fmtWin(p.from, p.to)}</span>
                                <span className="tva-mini__pmid">
                                    target {known(p.target) ? compactRs(p.target) : 'not set'} · achieved {known(p.actual) ? compactRs(p.actual) : 'not reported'} ({p.achievement_pct}%)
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

/* Two different facts, never merged: the scorecard returned no active
   parameters (normal for a month with no scorecard — payout stays 100%), or
   the scorecard could not be READ at all, in which case there is no payable
   figure for this person and the pre-scoring ₹ must not be mistaken for one. */
const ScoringUnavailable = ({ row }) => (
    <div className="tgx-score-empty" role="status">
        <strong>{row?.scoring_unavailable ? 'Scorecard could not be read' : 'Scoring unavailable'}</strong>
        <span>
            {row?.scoring_unavailable
                ? `The scored payout cannot be worked out, so no incentive is shown for this month. Before scoring this row came to ${rs(row?.base_incentive)} — that is not the amount to pay. Refresh to try again.`
                : 'No active scoring parameters were returned for this payout.'}
        </span>
    </div>
);

const PayRow = ({ row, open, onToggle, headDefs }) => {
    const panelId = `payout-${String(row.rso_key || row.emp_code || 'row').replace(/[^a-zA-Z0-9_-]/g, '-')}`;

    return (
        <div className={`tva-rso-card ${open ? 'is-open' : ''}`}>
            <DisclosureButton
                className="tva-perf-head tva-perf-head--rso"
                onClick={onToggle}
                expanded={open}
                /* Named only while the region is in the document (see below): a
                   dangling aria-controls is an error, not a hint. */
                controls={open ? panelId : undefined}
            >
                <span className="tva-perf-id tgx-code tgx-code--emp">{row.emp_code || '—'}</span>
                <span className="tva-perf-name">
                    <span className="tva-rso-name__text">{row.name}</span>
                </span>
                <span className="tva-perf-showroom">
                    <span className="tva-perf-showroom__label">Showroom</span>
                    <span className="tva-perf-branch">{row.branch_code || '—'}</span>
                </span>
                {/* The visual column caption is decorative (aria-hidden), so the
                    amount carries its own name here instead of being read as a
                    bare number. */}
                <span className="tva-perf-metric">
                    <span className="sr-only">Incentive</span>
                    <span className="tva-pill tva-pill--good">{rs(row.total)}</span>
                </span>
                <span className="tva-rso-chev">{open ? <IconChevD size={16} /> : <IconChevR size={16} />}</span>
            </DisclosureButton>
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
                            : <ScoringUnavailable row={row} />}
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};

/* Share of a total, 0.1% steps. The bar width is clamped to 0–100%: a ₹0 or
   below-zero line (a kitty negative cut) draws an empty bar, never a full one. */
const shareOf = (value, total) => (total > 0 && Number.isFinite(Number(value)) ? Math.round((Number(value) / total) * 1000) / 10 : 0);
const barWidth = (pct) => `${Math.min(100, Math.max(0, pct))}%`;

/* One breakdown line — label · share-bar · ₹ · % of total · optional meta. */
const BreakdownBar = ({ label, value, total, tone, meta }) => {
    const pct = shareOf(value, total);
    return (
        <div className="tgx-bd-row">
            <span className="tgx-bd-label">{label}</span>
            <span className="tgx-bd-track" aria-hidden>
                <span className="tgx-bd-fill" style={{ width: barWidth(pct), background: tone }} />
            </span>
            <span className="tgx-bd-val tgx-ach">{rs(value)}</span>
            <span className="tgx-bd-pct">{pct}%</span>
            {meta != null && <span className="tgx-bd-meta">{meta}</span>}
        </div>
    );
};

/* The small line under a showroom bar: who is on the payout there, and why a
   ₹0 bar is ₹0 (nobody on the payout, or nobody earned). A showroom off the
   viewer's roster is only known to be closed when the roster is every active
   showroom (admins). For anyone else it may also be an active showroom outside
   their own: a live RSO row carries the showroom the RSO mostly sold at, which
   need not be the one they are assigned to. */
const showroomMeta = (s, unit, allShowrooms) => {
    const parts = [];
    if (s.unassigned) parts.push(`${s.rsos} ${unit}${s.rsos === 1 ? '' : 's'} with no showroom on record`);
    else if (s.rsos === 0) parts.push(`no ${unit}s on this payout`);
    else parts.push(`${s.paid}/${s.rsos} ${unit} paid`);
    if (s.missing > 0) parts.push(`${s.missing} without a figure`);
    if (s.onRoster === false) {
        /* Short enough to stay on the one-line meta at 360px. */
        parts.push(allShowrooms ? 'not on the active showroom list' : 'closed, or not one of your showrooms');
    }
    return parts.join(' · ');
};

/* One showroom row — collapsed = share bar of grand total; expanded = head split. */
const ShowroomBar = ({ s, grand, open, onToggle, headDefs, unit, allShowrooms }) => {
    const pct = shareOf(s.total, grand);
    const heads = headDefs
        .map((h) => ({ ...h, value: s.heads?.[h.key] || 0 }))
        .filter((h) => h.value > 0)
        .sort((a, b) => b.value - a.value);
    /* The region this head opens (CLEANUP-R3-G2-FU5). */
    const shroomPanelId = `tgx-shroom-${String(s.code || 'row').replace(/[^a-zA-Z0-9_-]/g, '-')}`;
    return (
        <div className={`tgx-shroom ${open ? 'is-open' : ''}`}>
            <DisclosureButton className="tgx-shroom__head" onClick={onToggle} expanded={open}
                controls={open ? shroomPanelId : undefined}>
                <span className="tgx-bd-label">{s.code}</span>
                <span className="tgx-bd-track" aria-hidden>
                    <span className="tgx-bd-fill" style={{ width: barWidth(pct) }} />
                </span>
                <span className="tgx-bd-val tgx-ach">{rs(s.total)}</span>
                <span className="tgx-bd-pct">{pct}%</span>
                <span className="tgx-shroom__chev">{open ? <IconChevD size={15} /> : <IconChevR size={15} />}</span>
                <span className="tgx-bd-meta">{showroomMeta(s, unit, allShowrooms)}</span>
            </DisclosureButton>
            <AnimatePresence initial={false}>
                {open && (
                    <motion.div key="body" id={shroomPanelId} className="tgx-shroom__body"
                        initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.2, ease: [0.4, 0, 0.2, 1] }}>
                        <div className="tgx-shroom__heads">
                            {heads.length
                                ? heads.map((h) => (
                                    <BreakdownBar key={h.key} label={h.label} value={h.value} total={s.total} tone={h.tone} />
                                  ))
                                : <div className="tva-empty">{s.rsos === 0 ? `No ${unit}s on this payout for this showroom.` : 'No incentive earned under any head here.'}</div>}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};

export default function RsoIncentivePayout() {
    const [params, setParams] = useSearchParams();
    const navigate = useNavigate();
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
    const [confirmFinalize, setConfirmFinalize] = useState(false);
    const [finalizeFailure, setFinalizeFailure] = useState('');
    const [moreOpen, setMoreOpen] = useState(false);
    /* A (re-)finalize that moved the frozen grand total stays visible until dismissed. */
    const [totalChange, setTotalChange] = useState(null);
    const finalizePending = useRef(false);
    const finalizeRef = useRef(null);
    const tabRefs = useRef({});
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
    const payoutKey = useMemo(() => ['targets', 'incentive-payout', { month, live, tab }], [month, live, tab]);
    const payoutQ = useApiQuery(
        payoutKey,
        () => targetsApi.incentivePayout(month, live, tab),
        { refetchInterval: (query) => (query.state.data?.finalized && !live ? false : 10 * 60 * 1000) },
    );
    const data    = payoutQ.data;
    const loading = payoutQ.loading;
    const error   = payoutQ.error;
    const load    = payoutQ.refetch;
    const loadMessage = error
        ? getApiErrorMessage(queryClient.getQueryState(payoutKey)?.error, 'The incentive payout could not be computed.')
        : '';
    /* A live payout carries computed_at (when the engine ran). An older API
       without it falls back to when this copy was last fetched successfully —
       never a guess, and always IST. */
    const computedSource = data?.computed_at || payoutQ.updatedAt;
    const computedAt = istDateTime(computedSource);
    const computedTime = istTime(computedSource);
    const finalizedAt = istDateTime(data?.finalized_at);

    useEffect(() => { setPage(1); setOpenKeys(new Set()); }, [q, month, tab, live]);
    useEffect(() => { setShPage(1); setOpenShrooms(new Set()); }, [month, live, tab]);

    /* Runs from the ConfirmDialog. The ref blocks a second activation that
       lands before React re-renders the dialog as busy. */
    const finalize = async () => {
        if (finalizePending.current || !isAdmin) return;
        finalizePending.current = true;
        setFinalizing(true); setFinalizeFailure('');
        const label = tabDef.label;
        try {
            const r = await targetsApi.finalizeIncentive(month, tab);
            toast.success(`Finalized — ${r.count} ${tabDef.unit}${r.count === 1 ? '' : 's'} · ${rs(r.grandTotal)}`);
            setTotalChange(r.grandTotalChanged && r.previousGrandTotal != null
                ? { month, tab, label, from: r.previousGrandTotal, to: r.grandTotal }
                : null);
            setLive(false); load();
        } catch (e) { setFinalizeFailure(getApiErrorMessage(e, `Could not finalize ${label} incentive.`)); }
        finally { finalizePending.current = false; setFinalizing(false); setConfirmFinalize(false); }
    };

    const toggle = (k) => setOpenKeys((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; });
    const toggleShroom = (c) => setOpenShrooms((s) => { const n = new Set(s); n.has(c) ? n.delete(c) : n.add(c); return n; });

    /* Tabs pattern: one tab stop for the whole list (roving tabIndex), arrows
       and Home/End move focus, Enter/Space activates the focused tab. */
    const selectTab = (value) => { if (tab !== value) { setTab(value); setLive(false); } };
    const onTabKeyDown = (index) => (event) => {
        const last = tabs.length - 1;
        const target = event.key === 'ArrowRight' ? (index === last ? 0 : index + 1)
            : event.key === 'ArrowLeft' ? (index === 0 ? last : index - 1)
            : event.key === 'Home' ? 0
            : event.key === 'End' ? last
            : null;
        if (target === null) return;
        event.preventDefault();
        tabRefs.current[tabs[target].v]?.focus();
    };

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
    /* The scorecard could not be READ, so no row has a payable figure: every
       total is null and the grand total is null. Nothing derived from them may
       be shown — a ₹0 here would read as "this showroom earned nothing", which
       is a different fact from "we do not have this number" (see `known`). */
    const scoringUnavailable = Boolean(data?.scoring_unavailable);
    /* Numeric ONLY for bar widths and share %, never for a displayed amount:
       a null grand total collapses to 0 here, so every ₹ on screen is
       formatted from data.grandTotal / the row figure through rs(). */
    const grand = Number(data?.grandTotal) || 0;

    const headTotals = useMemo(() => {
        const sum = (h) => allRows.reduce((a, r) => a + Number(r.heads?.[h]?.total || 0), 0);
        return headDefs
            .map((h) => ({ ...h, value: sum(h.key) }))
            .filter((h) => h.value > 0)
            .sort((a, b) => b.value - a.value);
    }, [data, headDefs]);

    /* Owner decision OQ-16: the breakdown lists EVERY showroom in the viewer's
       roster, even at ₹0, plus one "Unassigned" row for payout rows that carry
       no showroom (an RSO saved by emp code with no user record), so it adds up
       to the grand total by construction. The roster is GET /targets/branches
       (scoped, active showrooms); a showroom that is on the payout but not on
       the roster (closed since, or outside a scoped viewer's showrooms) is
       still listed, and says so. */
    const rosterKnown = Boolean(branchesQ.data) && !branchesQ.error;
    const breakdown = useMemo(
        () => payoutShowroomRows(allRows, {
            branches: branchesQ.data || [], branchMap, headKeys: headDefs.map((head) => head.key), rosterKnown,
        }),
        [data, branchesQ.data, branchMap, headDefs, rosterKnown],
    );
    const byShowroom = breakdown.showrooms;
    const unassigned = breakdown.unassigned;
    /* 0 whenever every row is placed, which is always, unless the API's grand
       total and its own rows disagree — then the card says so, with both figures. */
    const unreconciled = payoutBreakdownGap(data?.grandTotal, breakdown);
    const showroomSub = `${byShowroom.length} showroom${byShowroom.length === 1 ? '' : 's'}${unassigned ? ' + Unassigned' : ''} · ${rs(breakdown.total)} of ${rs(data?.grandTotal)} grand total`;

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

    /* CSV (SEC-19): the report block names the month, class, view and as-of
       time, then one row per person; emp and showroom codes are text columns. */
    const download = () => {
        const rowsAll = data?.rows || [];
        if (!rowsAll.length) return;
        const snapshot = data?.finalized && !live;
        const scope = ['super_admin', 'admin'].includes(user?.role) ? 'All showrooms'
            : user?.role === 'user' ? 'Your own payout' : 'Your assigned showrooms';
        const { csv, hasScoring } = payoutReportCsv({
            rows: rowsAll,
            headDefs,
            meta: {
                report: `${tabDef.label} incentive payout`,
                scope,
                filters: [['Month', prettyMonth(month)], ['Class', tabDef.label], ['View', snapshot ? 'Finalized snapshot' : 'Live estimate']],
                dateBasis: `Sales, Kitty and collection in ${prettyMonth(month)} (IST)`,
                asOf: snapshot ? (finalizedAt ? `Finalized ${finalizedAt}` : 'Finalized (time not recorded)')
                    : (computedAt ? `Computed ${computedAt}` : 'Computed time unavailable'),
                coverage: `${rowsAll.length} ${tabDef.unit}${rowsAll.length === 1 ? '' : 's'} · grand total ${rs(data?.grandTotal)}`,
                /* The file must carry the same fact the page does. Without this
                   line the export of a month whose scorecard could not be read
                   looks ordinary: a blank Incentive Total column (toReportCsv
                   never writes 0 for a missing figure) beside per-head rupees
                   that are PRE-scoring, with nothing to say why. */
                notes: [
                    ...(scoringUnavailable
                        ? [['Scorecard', 'Could not be read, so there is no payable figure for this month. '
                            + 'The Incentive Total column is deliberately blank and the head columns are pre-scoring amounts. '
                            + 'Do not pay from this file.']]
                        : []),
                    ...(unassigned ? [['Unassigned', `${unassigned.rsos} ${tabDef.unit}${unassigned.rsos === 1 ? '' : 's'} with no showroom on record carr${unassigned.rsos === 1 ? 'ies' : 'y'} ${rs(unassigned.total)}`]] : []),
                ],
            },
        });
        downloadCsv(`incentive-${tab}-${month}.csv`, csv);
        toast.success(`${rowsAll.length} ${tabDef.unit}${rowsAll.length === 1 ? '' : 's'} downloaded${hasScoring ? ' (with scoring)' : ''}.`);
    };

    return (
        <PageContainer className="tgx tgx--payout">
            <div className="tva-toolbar">
                <TargetMonthFilter month={month} max={currentMonth()}
                    onChange={(value) => setParams({ month: value || currentMonth() })} />
                <div className="tgx-toolbar-status">
                    {data?.scheme && <span className={`tva-status tva-status--${data.scheme.status}`}>{data.locked ? 'Locked' : 'Draft'} · {prettyMonth(month)}</span>}
                    {data?.finalized && !live && <span className="tva-status tva-status--locked">✓ Finalized{finalizedAt ? ` · ${finalizedAt}` : ''}</span>}
                    {live && <span className="tva-status tva-status--draft">Live (unsaved)</span>}
                    {!isRso && !data?.finalized && !live && <span className="tva-status tva-status--draft">Live · config-driven</span>}
                    {data && !(data.finalized && !live) && (
                        <span className="tva-resolved">{computedAt ? `Computed ${computedAt}` : 'Computed time unavailable'}</span>
                    )}
                </div>
                <span className="tva-toolbar__spacer" />
                {isAdmin && (
                    <AppButton ref={finalizeRef} variant="primary" size="sm" loading={finalizing}
                        disabled={!data || Boolean(error) || Boolean(data?.scoring_unavailable)}
                        onClick={() => { if (!finalizePending.current) { setFinalizeFailure(''); setConfirmFinalize(true); } }}>
                        {data?.finalized ? 'Re-finalize' : 'Finalize & Save'}
                    </AppButton>
                )}
                {/* Secondary actions: inline from 768px, behind one button on a phone. */}
                <div className="tgx-more">
                    <AppButton variant="secondary" size="sm" className="tgx-more__toggle"
                        aria-expanded={moreOpen} aria-controls="payout-more-actions"
                        onClick={() => setMoreOpen((open) => !open)}>
                        More actions
                    </AppButton>
                    <div id="payout-more-actions" className={`tgx-more__group${moreOpen ? '' : ' is-collapsed'}`}>
                        <AppButton variant="ghost" size="sm" loading={payoutQ.isFetching} onClick={load}>Refresh</AppButton>
                        {isAdmin && data?.finalized && (
                            <AppButton variant="ghost" size="sm" onClick={() => setLive((v) => !v)}>{live ? 'View saved' : 'View live'}</AppButton>
                        )}
                        {isAdmin && (
                            <AppButton variant="secondary" size="sm"
                                onClick={() => navigate(isRso ? `/targets/incentive?month=${month}` : `/targets/staff-incentive?month=${month}`)}>
                                {isRso ? 'Incentive config' : 'Staff config'}
                            </AppButton>
                        )}
                        {data?.rows?.length > 0 && <AppButton variant="ghost" size="sm" onClick={download}>Download CSV</AppButton>}
                    </div>
                </div>
            </div>

            {finalizeFailure && <p className="tgx-feedback" role="alert">{finalizeFailure}</p>}
            {/* The scorecard read FAILED (not "the scorecard is empty"): the
                scored payout cannot be worked out, so the page says so beside
                the grand total and Finalize is blocked — an un-scored total must
                never reach the official snapshot. */}
            {data?.scoring_unavailable && (
                <div className="tgx-feedback tgx-feedback--warning" role="alert">
                    <p>
                        The scorecard could not be read, so no {tabDef.label} incentive figure can be shown or saved
                        for {prettyMonth(month)}. The amounts below are the pre-scoring figures
                        {known(data.base_grand_total) ? ` (${rs(data.base_grand_total)} in total)` : ''} — they are not
                        what is payable. Finalizing is blocked until the scorecard reads again; use Refresh to retry.
                    </p>
                </div>
            )}
            {totalChange && totalChange.month === month && totalChange.tab === tab && (
                <div className="tgx-feedback tgx-feedback--warning" role="status">
                    <p>
                        Grand total changed from {rs(totalChange.from)} to {rs(totalChange.to)} since the previous finalize
                        of {totalChange.label} incentive for {prettyMonth(totalChange.month)}. Review before paying out.
                    </p>
                    <AppButton variant="secondary" size="sm" onClick={() => setTotalChange(null)}>Dismiss</AppButton>
                </div>
            )}

            {/* class tabs */}
            <div className="tva-tabs" role="tablist" aria-label="Incentive class">
                {tabs.map((t, index) => (
                    <AppButton
                        key={t.v}
                        ref={(node) => { tabRefs.current[t.v] = node; }}
                        role="tab"
                        id={`payout-tab-${t.v}`}
                        aria-selected={tab === t.v}
                        aria-controls="payout-panel"
                        tabIndex={tab === t.v ? 0 : -1}
                        variant={tab === t.v ? 'secondary' : 'ghost'}
                        size="sm"
                        onKeyDown={onTabKeyDown(index)}
                        onClick={() => selectTab(t.v)}
                    >
                        {t.label}
                    </AppButton>
                ))}
            </div>

            <div className="tva-tabpanel" role="tabpanel" id="payout-panel" aria-labelledby={`payout-tab-${tab}`}>
            {loading && <TargetLoadingState label="Computing payout" rows={8} />}
            {!loading && error && (
                <TargetLoadFailure title={`Could not load ${tabDef.label} incentive`} message={loadMessage}>
                    <AppButton variant="secondary" loading={payoutQ.isFetching} onClick={() => load()}>Try again</AppButton>
                </TargetLoadFailure>
            )}

            {!loading && !error && (
                <>
                    {(() => {
                        const all = data?.rows || [];
                        const paid = all.filter((r) => r.total > 0);
                        const avg = paid.length ? (data.grandTotal || 0) / paid.length : null;
                        const unitCap = tabDef.unit.charAt(0).toUpperCase() + tabDef.unit.slice(1);
                        return (
                            <div className="kpi-strip tgx-kpis">
                                <KpiCard
                                    accent="neutral"
                                    icon={<IconRupee size={16} />}
                                    label={`Total incentive · ${prettyMonth(month)}`}
                                    value={rs(data?.grandTotal)}
                                    sub={data?.scoring_unavailable
                                        ? 'Scorecard could not be read — no payable figure'
                                        : data?.finalized && !live
                                            ? `✓ Finalized${finalizedAt ? ` · ${finalizedAt}` : ''}`
                                            : `Live estimate${computedTime ? ` · computed ${computedTime}` : ''}`}
                                />
                                {all.length >= 1 && (
                                    <>
                                        <KpiCard
                                            accent="info"
                                            icon={<IconUsers size={16} />}
                                            label={`${unitCap} paid`}
                                            /* Nobody is KNOWN to be paid or unpaid while the
                                               scorecard cannot be read: "0" would be a claim. */
                                            value={scoringUnavailable ? '—' : paid.length}
                                            sub={`of ${all.length} total`}
                                        />
                                        <KpiCard
                                            accent="neutral"
                                            icon={<IconCoins size={16} />}
                                            label={`Avg / paid ${tabDef.unit}`}
                                            value={rs(avg)}
                                            sub="mean incentive"
                                        />
                                        {topEarner && topEarner.total > 0 && (
                                            <KpiCard
                                                accent="warning"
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
                            ariaLabel="Incentive by head"
                            title={<span className="tgx-sc-ttl"><IconChartBars size={15} /> Incentive by head</span>}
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

                    {/* Hidden while the scorecard cannot be read, for the same reason
                        "Incentive by head" above is: with every row total null there is
                        no share to split, and a card of ₹0 bars beside a "—" grand total
                        would show missing data as zero. The people are still listed, with
                        "—" amounts, in "Payout by ..." below. */}
                    {allRows.length > 0 && !scoringUnavailable && (
                        <SectionCard
                            id="tgx-by-showroom"
                            ariaLabel="Incentive by showroom"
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
                            sub={showroomSub}
                            defaultOpen
                        >
                            <div className="tgx-bd-list">
                                {!branchReady ? (
                                    <div className="tva-empty">Resolving showrooms…</div>
                                ) : (
                                    <>
                                        {shroomRows.map((s) => (
                                            <ShowroomBar key={s.key} s={s} grand={grand} headDefs={headDefs} unit={tabDef.unit}
                                                allShowrooms={isAdmin}
                                                open={openShrooms.has(s.key)} onToggle={() => toggleShroom(s.key)} />
                                        ))}
                                        {/* Always shown, on every page: it is part of the total. */}
                                        {unassigned && (
                                            <ShowroomBar key={unassigned.key} s={unassigned} grand={grand} headDefs={headDefs} unit={tabDef.unit}
                                                open={openShrooms.has(unassigned.key)} onToggle={() => toggleShroom(unassigned.key)} />
                                        )}
                                        {shroomRows.length === 0 && !unassigned && <div className="tva-empty">No showroom breakdown.</div>}
                                    </>
                                )}
                            </div>
                            {branchReady && !rosterKnown && (
                                <p className="tgx-bd-note" role="status">
                                    The showroom list could not be loaded, so only showrooms with {tabDef.unit}s on this payout are listed.
                                </p>
                            )}
                            {branchReady && unreconciled !== null && unreconciled !== 0 && (
                                <p className="tgx-bd-note" role="status">
                                    The payout rows add up to {rs(breakdown.total)}, {rs(Math.abs(unreconciled))} {unreconciled > 0 ? 'short of' : 'above'} the
                                    {' '}{rs(grand)} grand total. Refresh, and check the CSV before paying out.
                                </p>
                            )}
                            {branchReady && breakdown.missing > 0 && (
                                <p className="tgx-bd-note" role="status">
                                    {breakdown.missing} {tabDef.unit}{breakdown.missing === 1 ? '' : 's'} came back without an incentive figure and {breakdown.missing === 1 ? 'is' : 'are'} not counted in any showroom total.
                                </p>
                            )}
                        </SectionCard>
                    )}

                    <SectionCard
                        id="tgx-payout-list"
                        backgroundError={payoutQ.backgroundError}
                        updatedAt={payoutQ.updatedAt}
                        onRetry={load}
                        retrying={payoutQ.isFetching}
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
                            <AppSearchBar
                                value={q}
                                onChange={setQ}
                                placeholder="Search name, emp code or showroom"
                                ariaLabel="Search payout rows"
                            />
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
                        <p className="tva-card__hint">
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
            </div>

            <ConfirmDialog
                open={confirmFinalize}
                tone="primary"
                title={`${data?.finalized ? 'Re-finalize' : 'Finalize'} ${tabDef.label} incentive — ${prettyMonth(month)}?`}
                message={`Showing ${allRows.length} ${tabDef.unit}${allRows.length === 1 ? '' : 's'} with a ${data?.finalized && !live ? 'saved snapshot' : 'live'} total of ${rs(data?.grandTotal)}. Finalizing recomputes and freezes the payout snapshot for ${prettyMonth(month)}; Re-finalize can update it later.`}
                confirmLabel="Finalize & save"
                busy={finalizing}
                fallbackFocusRef={finalizeRef}
                onCancel={() => { if (!finalizePending.current) setConfirmFinalize(false); }}
                onConfirm={finalize}
            />
        </PageContainer>
    );
}
