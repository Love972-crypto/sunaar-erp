/* ───────────────────────────────────────────────────────────────────────
   Vendor Turn 2 (VBI) — Vendor Buy Index dashboard.
   Page: /sales/vendor-turn-2

   Replaces sir's older formula at /sales/vendor-turn (which has 14 known
   structural defects — see docs/vbi/phase6-redteam-findings.md).

   VBI = Confidence × 100 × Σ(weights × normalized scores)
              − Dead_Stock_Penalty − Data_Quality_Penalty   ∈ [0, 100]

   Six action labels: BUY_MORE / SELECTIVE_BUY / HOLD / ROTATE_OR_RETURN /
   STOP_BUYING / TEST_ORDER_ONLY. Each row shows per-cell best/worst with
   a reason string. Drilldown drawer shows all (branch × category × slab)
   cells with per-cell scores, plus L12 monthly trend.

   Tokens-only styling (see web/src/components/shared/shared.css for
   --vbi-* badge palette). No new shared components — all reuse.
   ─────────────────────────────────────────────────────────────────── */
import { useEffect, useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import toast from 'react-hot-toast';

import { salesApi } from '../../api/sales.js';
import {
    IconBox, IconSearch, IconRotate, IconDownload,
    IconInfo, IconChevD,
} from '../../components/ui/Icons.jsx';
import {
    AppPagination, AppButton, AppInput,
    EntityEmptyState, EntitySkeletonList,
} from '../../components/shared/index.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { compactRs } from '../../utils/numberFormat.js';

/* ─── Constants ──────────────────────────────────────────────────── */
const PAGE_SIZE = 25;
const fmtN     = (n) => Number(n || 0).toLocaleString('en-IN');
const fmtPct   = (n) => `${Number(n || 0).toFixed(n >= 100 ? 0 : 1)}%`;
const fmtScore = (n) => (n == null ? '—' : Number(n).toFixed(2));
const fmtVbi   = (n) => (n == null ? '—' : Number(n).toFixed(1));

/* Six action labels — colors map to --vbi-* tokens in shared.css. */
const ACTION_META = {
    BUY_MORE:         { label: 'BUY_MORE',         bg: 'var(--vbi-success-bg)', fg: 'var(--vbi-success-fg)', advice: 'All-round strong — increase orders' },
    SELECTIVE_BUY:    { label: 'SELECTIVE_BUY',    bg: 'var(--vbi-sky-bg)',     fg: 'var(--vbi-sky-fg)',     advice: 'Strong in specific segments — buy only that segment' },
    HOLD:             { label: 'HOLD',             bg: 'var(--vbi-amber-bg)',   fg: 'var(--vbi-amber-fg)',   advice: 'Acceptable but no scale-up — review old stock first' },
    ROTATE_OR_RETURN: { label: 'ROTATE / RETURN',  bg: 'var(--vbi-warning-bg)', fg: 'var(--vbi-warning-fg)', advice: 'Old stock stuck — rotate or RTV' },
    STOP_BUYING:      { label: 'STOP_BUYING',      bg: 'var(--vbi-danger-bg)',  fg: 'var(--vbi-danger-fg)',  advice: 'Sustained underperformance — halt purchases' },
    TEST_ORDER_ONLY:  { label: 'TEST_ORDER_ONLY',  bg: 'var(--vbi-muted-bg)',   fg: 'var(--vbi-muted-fg)',   advice: 'Low confidence — small probe orders only' },
};
const ACTION_ORDER = ['BUY_MORE', 'SELECTIVE_BUY', 'HOLD', 'ROTATE_OR_RETURN', 'STOP_BUYING', 'TEST_ORDER_ONLY'];

const MAIN_CATEGORIES = [
    { slug: 'gold-plain',         label: 'Gold Plain' },
    { slug: 'diamond-jewellery',  label: 'Diamond' },
    { slug: 'pjws',               label: 'PJWS' },
    { slug: 'others',             label: 'Others' },
];

const SORT_OPTIONS = [
    { value: 'vbi_desc',          label: 'VBI (high to low)' },
    { value: 'vbi_asc',           label: 'VBI (low to high)' },
    { value: 'dead_desc',         label: 'Dead stock % (high first)' },
    { value: 'stockvalue_desc',   label: 'Stock value (high first)' },
    { value: 'confidence_desc',   label: 'Confidence (high first)' },
    { value: 'received_desc',     label: 'Pieces sold (365d, high first)' },
    { value: 'relationship_desc', label: 'Tenure (longest first)' },
];

/* ─── Badge + score bar primitives ────────────────────────────────── */
const ActionBadge = ({ label, title }) => {
    const meta = ACTION_META[label] || ACTION_META.HOLD;
    return (
        <span
            title={title || meta.advice}
            aria-label={`Action: ${meta.label}`}
            style={{
                background: meta.bg, color: meta.fg,
                padding: '3px 10px', borderRadius: 'var(--r-md)',
                fontSize: 'var(--font-xs)', fontWeight: 600,
                letterSpacing: '0.04em', whiteSpace: 'nowrap',
            }}>
            {meta.label}
        </span>
    );
};

const ScoreBar = ({ value, label }) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
        <div style={{ fontSize: 'var(--font-xs)', color: 'var(--color-text-soft)' }}>{label}</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <div style={{ flex: 1, height: 4, background: 'var(--color-border)', borderRadius: 2, overflow: 'hidden' }}>
                <div style={{
                    width: `${Math.max(0, Math.min(100, (Number(value) || 0) * 100))}%`,
                    height: '100%', background: 'var(--color-primary)',
                }}/>
            </div>
            <span style={{ fontSize: 'var(--font-xs)', fontWeight: 600, minWidth: 32, textAlign: 'right' }}>
                {fmtScore(value)}
            </span>
        </div>
    </div>
);

/* ─── KPI strip — 6 action-label tiles ─────────────────────────────── */
const KpiStrip = ({ summary }) => {
    const counts = summary?.byAction || {};
    const total = summary?.totalVendors || 0;
    return (
        <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
            gap: 'var(--space-3)',
            marginBottom: 'var(--space-4)',
        }}>
            {ACTION_ORDER.map((label) => {
                const meta = ACTION_META[label];
                const count = counts[label] || 0;
                const pct = total > 0 ? Math.round(count * 100 / total) : 0;
                return (
                    <div key={label} title={meta.advice}
                        style={{
                            background: 'var(--color-surface)',
                            border: `1px solid ${meta.fg}33`,
                            borderRadius: 'var(--r-md)',
                            padding: 'var(--space-3)',
                            display: 'flex', flexDirection: 'column', gap: 4,
                        }}>
                        <div style={{
                            fontSize: 'var(--font-xs)', fontWeight: 600,
                            color: meta.fg, letterSpacing: '0.04em',
                        }}>{meta.label}</div>
                        <div style={{ fontSize: '1.5rem', fontWeight: 700, color: 'var(--color-text)', fontFamily: 'var(--font)' }}>
                            {fmtN(count)}
                        </div>
                        <div style={{ fontSize: 'var(--font-xs)', color: 'var(--color-text-soft)' }}>
                            {pct}% of vendors
                        </div>
                    </div>
                );
            })}
        </div>
    );
};

/* ─── Drilldown panel ─────────────────────────────────────────────── */
const VendorDrilldown = ({ canonicalVendorId, onClose }) => {
    const [data, setData] = useState(null);
    const [err, setErr] = useState(null);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        let cancelled = false;
        setLoading(true); setErr(null);
        salesApi.vendorTurn2Breakdown({ canonicalVendorId })
            .then((d) => { if (!cancelled) { setData(d); setLoading(false); } })
            .catch((e) => { if (!cancelled) { setErr(getApiErrorMessage(e)); setLoading(false); } });
        return () => { cancelled = true; };
    }, [canonicalVendorId]);

    if (loading) return <div style={{ padding: 'var(--space-4)', color: 'var(--color-text-soft)' }}>Loading drilldown…</div>;
    if (err)     return <div style={{ padding: 'var(--space-4)', color: 'var(--color-danger)' }}>{err}</div>;
    if (!data)   return null;

    return (
        <div style={{ padding: 'var(--space-4)', background: 'var(--color-surface-muted, #f9fafb)', borderRadius: 'var(--r-md)' }}>
            {/* Cells table */}
            <div style={{ marginBottom: 'var(--space-4)' }}>
                <h4 style={{ fontSize: 'var(--font-md)', fontWeight: 600, margin: '0 0 var(--space-2) 0' }}>
                    Cell breakdown ({data.cells.length} cells)
                </h4>
                <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--font-sm)' }}>
                        <thead>
                            <tr style={{ borderBottom: '1px solid var(--color-border)', textAlign: 'left' }}>
                                <th style={{ padding: '6px 8px' }}>Branch</th>
                                <th style={{ padding: '6px 8px' }}>Category</th>
                                <th style={{ padding: '6px 8px' }}>Slab</th>
                                <th style={{ padding: '6px 8px', textAlign: 'right' }}>VBI</th>
                                <th style={{ padding: '6px 8px', textAlign: 'right' }}>Velocity</th>
                                <th style={{ padding: '6px 8px', textAlign: 'right' }}>Margin</th>
                                <th style={{ padding: '6px 8px', textAlign: 'right' }}>Ageing</th>
                                <th style={{ padding: '6px 8px', textAlign: 'right' }}>Conf</th>
                                <th style={{ padding: '6px 8px', textAlign: 'right' }}>Sold 90d</th>
                                <th style={{ padding: '6px 8px', textAlign: 'right' }}>Stock ₹</th>
                                <th style={{ padding: '6px 8px', textAlign: 'right' }}>Dead ₹</th>
                                <th style={{ padding: '6px 8px', textAlign: 'right' }}>Avg Age</th>
                                <th style={{ padding: '6px 8px', textAlign: 'right' }}>Peers</th>
                            </tr>
                        </thead>
                        <tbody>
                            {data.cells.map((c, i) => (
                                <tr key={i} style={{ borderBottom: '1px solid var(--color-border)' }}>
                                    <td style={{ padding: '6px 8px' }}>{c.branchCode || c.branchId}</td>
                                    <td style={{ padding: '6px 8px' }}>{c.mainCategory}</td>
                                    <td style={{ padding: '6px 8px' }}>{c.weightSlabLabel || c.weightSlab}</td>
                                    <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: 600 }}>{fmtVbi(c.vbi)}</td>
                                    <td style={{ padding: '6px 8px', textAlign: 'right' }}>{fmtScore(c.scores.velocity)}</td>
                                    <td style={{ padding: '6px 8px', textAlign: 'right' }}>{fmtScore(c.scores.margin)}</td>
                                    <td style={{ padding: '6px 8px', textAlign: 'right' }}>{fmtScore(c.scores.ageing)}</td>
                                    <td style={{ padding: '6px 8px', textAlign: 'right' }}>{fmtScore(c.scores.confidence)}</td>
                                    <td style={{ padding: '6px 8px', textAlign: 'right' }}>{fmtN(c.soldPcs90d)}</td>
                                    <td style={{ padding: '6px 8px', textAlign: 'right' }}>{compactRs(c.currentStockValue)}</td>
                                    <td style={{ padding: '6px 8px', textAlign: 'right', color: c.deadStockValue > 0 ? 'var(--color-danger)' : 'inherit' }}>
                                        {compactRs(c.deadStockValue)}
                                    </td>
                                    <td style={{ padding: '6px 8px', textAlign: 'right' }}>
                                        {c.weightedAvgAgeDays != null ? `${Math.round(c.weightedAvgAgeDays)}d` : '—'}
                                    </td>
                                    <td style={{ padding: '6px 8px', textAlign: 'right' }}>{c.peerCount}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* Monthly trend */}
            <div>
                <h4 style={{ fontSize: 'var(--font-md)', fontWeight: 600, margin: '0 0 var(--space-2) 0' }}>
                    L12 monthly trend
                </h4>
                <div style={{ display: 'flex', gap: 4, height: 80, alignItems: 'flex-end' }}>
                    {(() => {
                        const max = Math.max(1, ...data.monthlyTrend.map((m) => m.soldValue));
                        return data.monthlyTrend.map((m) => (
                            <div key={m.month}
                                title={`${m.month}: ${fmtN(m.soldPcs)} pcs · ${compactRs(m.soldValue)}`}
                                style={{
                                    flex: 1,
                                    height: `${(m.soldValue / max) * 100}%`,
                                    background: 'var(--color-primary)',
                                    borderRadius: '2px 2px 0 0',
                                    minHeight: 2,
                                }}/>
                        ));
                    })()}
                </div>
                <div style={{ display: 'flex', gap: 4, fontSize: 'var(--font-xs)', color: 'var(--color-text-soft)', marginTop: 4 }}>
                    {data.monthlyTrend.map((m) => (
                        <div key={m.month} style={{ flex: 1, textAlign: 'center' }}>{m.month.slice(5)}</div>
                    ))}
                </div>
            </div>
        </div>
    );
};

/* ─── Vendor row card ─────────────────────────────────────────────── */
const VendorRow = ({ row, expanded, onToggle }) => {
    const meta = ACTION_META[row.actionLabel] || ACTION_META.HOLD;

    return (
        <article style={{
            background: 'var(--color-surface)',
            border: '1px solid var(--color-border)',
            borderRadius: 'var(--r-md)',
            boxShadow: 'var(--shadow-card)',
            overflow: 'hidden',
        }}>
            <div style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(0, 2fr) auto minmax(0, 1fr) auto',
                gap: 'var(--space-3)',
                alignItems: 'center',
                padding: 'var(--space-3) var(--space-4)',
            }}>
                {/* Vendor name + aka */}
                <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 2 }}>
                        <span style={{
                            fontWeight: 600, fontSize: 'var(--font-md)',
                            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                        }} title={row.canonicalVendorName}>
                            {row.canonicalVendorName}
                        </span>
                        {row.spellingCount > 1 && (
                            <span title={(row.akaSpellings || []).join(' · ')}
                                style={{
                                    fontSize: 'var(--font-xs)', color: 'var(--color-text-soft)',
                                    background: 'var(--vbi-muted-bg)', padding: '1px 6px',
                                    borderRadius: 'var(--r-sm, 4px)',
                                }}>
                                aka {row.spellingCount}
                            </span>
                        )}
                    </div>
                    <div style={{
                        fontSize: 'var(--font-xs)', color: 'var(--color-text-soft)',
                        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                    }} title={row.reasonText}>
                        {row.reasonText}
                    </div>
                </div>

                {/* Action badge */}
                <ActionBadge label={row.actionLabel} />

                {/* VBI + scores */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                    <div style={{ textAlign: 'right' }}>
                        <div style={{ fontSize: 'var(--font-xs)', color: 'var(--color-text-soft)' }}>
                            VBI <span title="0.50 × 90d + 0.30 × 180d + 0.20 × 365d (recency-blended)">ⓘ</span>
                        </div>
                        <div style={{
                            display: 'flex', alignItems: 'baseline', gap: 4, justifyContent: 'flex-end',
                            fontFamily: 'var(--font)', lineHeight: 1,
                        }}>
                            <span style={{ fontSize: 'var(--font-lg)', fontWeight: 700 }}>{fmtVbi(row.finalVbi)}</span>
                            {/* v1.1: trend arrow vs 90d (improving / declining / steady) */}
                            {row.vbi90d != null && row.finalVbi != null && (
                                <span style={{
                                    fontSize: 'var(--font-xs)',
                                    color: row.vbi90d > row.finalVbi + 3 ? 'var(--success, #166534)'
                                          : row.vbi90d < row.finalVbi - 3 ? 'var(--color-danger)'
                                          : 'var(--color-text-soft)',
                                }} title={`90d ${fmtVbi(row.vbi90d)} · 180d ${fmtVbi(row.vbi180d)} · 365d ${fmtVbi(row.vbi365d)}`}>
                                    {row.vbi90d > row.finalVbi + 3 ? '↑' :
                                     row.vbi90d < row.finalVbi - 3 ? '↓' : '→'}
                                </span>
                            )}
                        </div>
                        <div style={{ fontSize: '10px', color: 'var(--color-text-soft)' }} title={`Best segment cell VBI ${fmtVbi(row.vbiBestCell)}`}>
                            90d {fmtVbi(row.vbi90d)} · best {fmtVbi(row.vbiBestCell)}
                        </div>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 140 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--font-xs)' }}>
                            <span style={{ color: 'var(--color-text-soft)' }}>Confidence</span>
                            <span style={{ fontWeight: 600 }}>{fmtScore(row.confidenceAvg)}</span>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--font-xs)' }}>
                            <span style={{ color: 'var(--color-text-soft)' }}>Dead penalty</span>
                            <span style={{
                                fontWeight: 600,
                                color: row.deadPenaltyMax >= 15 ? 'var(--color-danger)' : 'inherit',
                            }}>
                                {row.deadPenaltyMax.toFixed(1)} pts
                            </span>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--font-xs)' }}>
                            <span style={{ color: 'var(--color-text-soft)' }}>Return quality</span>
                            <span style={{ fontWeight: 600 }}>{fmtScore(row.returnQualityAvg)}</span>
                        </div>
                    </div>
                </div>

                {/* Expand chevron */}
                <AppButton variant="ghost" size="sm" onClick={onToggle}
                    aria-expanded={expanded}
                    aria-label={expanded ? 'Collapse details' : 'Expand details'}>
                    <IconChevD style={{ transform: expanded ? 'rotate(180deg)' : 'none', transition: 'transform var(--duration-fast) var(--ease-ios)' }} />
                </AppButton>
            </div>

            {/* Metrics row (always visible) */}
            <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))',
                gap: 'var(--space-3)',
                padding: '0 var(--space-4) var(--space-3) var(--space-4)',
                fontSize: 'var(--font-xs)', color: 'var(--color-text-soft)',
            }}>
                <div>Sold 365d: <strong style={{ color: 'var(--color-text)' }}>{fmtN(row.soldPcs365d)}</strong></div>
                <div>In stock: <strong style={{ color: 'var(--color-text)' }}>{fmtN(row.currentStockPcs)}</strong> ({compactRs(row.currentStockValue)})</div>
                <div>Dead stock: <strong style={{ color: row.deadStockValue > 0 ? 'var(--color-danger)' : 'var(--color-text)' }}>{compactRs(row.deadStockValue)}</strong></div>
                <div title={row.exchangePcs365d > 0 ? `${row.exchangePcs365d} exchanges excluded from this count` : 'true rejections (exchanges excluded)'}>
                    Returns:&nbsp;<strong style={{ color: 'var(--color-text)' }}>{fmtN(row.trueReturnedPcs365d ?? row.returnedPcs365d)}</strong>
                    {row.exchangePcs365d > 0 && (
                        <span style={{ color: 'var(--color-text-soft)', fontSize: '10px' }}> +{fmtN(row.exchangePcs365d)} ex.</span>
                    )}
                </div>
                <div>Tenure: <strong style={{ color: 'var(--color-text)' }}>{Math.round(row.vendorAgeDays / 30)} mo</strong></div>
                {row.snapshotCoveragePct != null && (
                    <div title="% of last 365 days covered by snapshots; drives DQ penalty when low">
                        Coverage: <strong style={{
                            color: row.snapshotCoveragePct < 80 ? 'var(--gold-deep, #92400e)' : 'var(--color-text)',
                        }}>{row.snapshotCoveragePct.toFixed(0)}%</strong>
                    </div>
                )}
            </div>

            {/* Expanded drilldown */}
            <AnimatePresence>
                {expanded && (
                    <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.18, ease: [0.32, 0.72, 0, 1] }}
                        style={{ overflow: 'hidden' }}>
                        <VendorDrilldown canonicalVendorId={row.canonicalVendorId} />
                    </motion.div>
                )}
            </AnimatePresence>
        </article>
    );
};

/* ─── TEST_ORDER_ONLY sub-group (Phase 6 P-11) ────────────────────── */
const TestOrderSubgroup = ({ rows, expandedId, setExpandedId }) => {
    const [open, setOpen] = useState(false);
    return (
        <div style={{ marginTop: 'var(--space-4)' }}>
            <button onClick={() => setOpen((v) => !v)}
                style={{
                    width: '100%', padding: 'var(--space-3)',
                    background: 'var(--vbi-muted-bg)', color: 'var(--vbi-muted-fg)',
                    border: '1px solid var(--color-border)', borderRadius: 'var(--r-md)',
                    fontFamily: 'var(--font)', fontWeight: 600, fontSize: 'var(--font-sm)',
                    cursor: 'pointer', textAlign: 'left',
                    display: 'flex', alignItems: 'center', gap: 'var(--space-2)',
                }}>
                <IconChevD style={{
                    transform: open ? 'rotate(180deg)' : 'rotate(-90deg)',
                    transition: 'transform var(--duration-fast) var(--ease-ios)',
                }}/>
                {rows.length} TEST_ORDER_ONLY {rows.length === 1 ? 'vendor' : 'vendors'} — low confidence or new
                <span style={{ marginLeft: 'auto', fontWeight: 400, fontSize: 'var(--font-xs)' }}>
                    {open ? 'Hide' : 'Show'}
                </span>
            </button>
            <AnimatePresence>
                {open && (
                    <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.18, ease: [0.32, 0.72, 0, 1] }}
                        style={{ overflow: 'hidden', marginTop: 'var(--space-2)' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                            {rows.map((row) => (
                                <VendorRow key={row.canonicalVendorId}
                                    row={row}
                                    expanded={expandedId === row.canonicalVendorId}
                                    onToggle={() => setExpandedId(expandedId === row.canonicalVendorId ? null : row.canonicalVendorId)}
                                />
                            ))}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};

/* ─── Main page ───────────────────────────────────────────────────── */
export default function VendorTurn2Dashboard() {
    const { user } = useAuth();
    const isAdmin = ['super_admin', 'admin'].includes(user?.role);

    /* Filters */
    const [page, setPage]       = useState(1);
    const [q, setQ]             = useState('');
    const [sortBy, setSortBy]   = useState('vbi_desc');
    const [minPieces, setMinPieces] = useState(5);
    const [confMin, setConfMin] = useState(0);
    const [actions, setActions] = useState([]);
    const [cats, setCats]       = useState([]);

    /* Data */
    const [loading, setLoading] = useState(true);
    const [err, setErr]         = useState(null);
    const [data, setData]       = useState(null);
    const [expandedId, setExpandedId] = useState(null);
    const [refreshing, setRefreshing] = useState(false);

    /* Header */
    usePageHeaderSet({
        title: 'Vendor Turn 2',
        subtitle: 'VBI score · 6 action labels · peer-normalized · drilldown by cell',
        icon: IconBox,
    });

    /* Fetch */
    const fetchData = async () => {
        setLoading(true); setErr(null);
        try {
            const d = await salesApi.vendorTurn2({
                page, perPage: PAGE_SIZE,
                q: q.trim() || undefined,
                sortBy,
                minPieces,
                confidenceMin: confMin > 0 ? confMin : undefined,
                actions: actions.length ? actions : undefined,
                mainCategories: cats.length ? cats : undefined,
            });
            setData(d);
        } catch (e) {
            setErr(getApiErrorMessage(e));
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => { fetchData(); /* eslint-disable-next-line */ }, [page, sortBy, minPieces, confMin, actions.join(','), cats.join(',')]);
    useEffect(() => {
        const t = setTimeout(() => { setPage(1); fetchData(); }, 400);
        return () => clearTimeout(t);
        // eslint-disable-next-line
    }, [q]);

    const toggleAction = (a) => setActions((prev) => prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]);
    const toggleCat    = (c) => setCats((prev)    => prev.includes(c) ? prev.filter((x) => x !== c) : [...prev, c]);

    /* Manual refresh (admin only) */
    const onRefresh = async () => {
        if (!isAdmin) return;
        setRefreshing(true);
        try {
            const r = await salesApi.vendorTurn2Refresh({ force: false });
            toast.success(`Refreshed in ${(r.totalDurationMs / 1000).toFixed(1)}s`);
            await fetchData();
        } catch (e) {
            toast.error(getApiErrorMessage(e));
        } finally {
            setRefreshing(false);
        }
    };

    /* XLSX export */
    const onExport = async () => {
        try {
            const blob = await salesApi.vendorTurn2ExportXlsx({
                q: q.trim() || undefined, sortBy, minPieces,
                confidenceMin: confMin > 0 ? confMin : undefined,
                actions: actions.length ? actions : undefined,
                mainCategories: cats.length ? cats : undefined,
            });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url; a.download = `vendor-turn-2-${new Date().toISOString().slice(0, 10)}.xlsx`;
            document.body.appendChild(a); a.click(); a.remove();
            URL.revokeObjectURL(url);
        } catch (e) { toast.error(getApiErrorMessage(e)); }
    };

    /* Freshness label */
    const freshness = useMemo(() => {
        const s = data?.lastRefreshSecondsAgo;
        if (s == null) return { label: '—', tone: 'soft' };
        if (s < 6 * 3600)  return { label: `Refreshed ${Math.round(s / 60)}m ago`, tone: 'soft' };
        if (s < 24 * 3600) return { label: `Refreshed ${Math.round(s / 3600)}h ago`, tone: 'warn' };
        if (s < 36 * 3600) return { label: `Refresh recommended (${Math.round(s / 3600)}h)`, tone: 'warn' };
        return { label: `Refresh required (${Math.round(s / 3600)}h)`, tone: 'bad' };
    }, [data?.lastRefreshSecondsAgo]);

    /* ─── Render ─────────────────────────────────────────────────── */
    return (
        <div style={{ maxWidth: 'var(--container-page-max)', margin: '0 auto', padding: 'var(--space-4)' }}>

            {/* KPI strip */}
            <KpiStrip summary={data?.summary} />

            {/* Toolbar */}
            <div style={{
                display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)',
                alignItems: 'center', marginBottom: 'var(--space-3)',
                position: 'sticky', top: 0, zIndex: 5,
                background: 'var(--color-surface)',
                padding: 'var(--space-3)',
                borderRadius: 'var(--r-md)',
                border: '1px solid var(--color-border)',
            }}>
                {/* Category chips */}
                {MAIN_CATEGORIES.map((c) => (
                    <button key={c.slug} onClick={() => toggleCat(c.slug)}
                        style={{
                            padding: '4px 10px', borderRadius: 'var(--r-md)',
                            border: `1px solid ${cats.includes(c.slug) ? 'var(--color-primary)' : 'var(--color-border)'}`,
                            background: cats.includes(c.slug) ? 'var(--color-primary)' : 'transparent',
                            color: cats.includes(c.slug) ? 'var(--color-text-inverse)' : 'var(--color-text)',
                            fontSize: 'var(--font-xs)', fontWeight: 600, cursor: 'pointer',
                            fontFamily: 'var(--font)',
                        }}>
                        {c.label}
                    </button>
                ))}

                <span style={{ width: 1, alignSelf: 'stretch', background: 'var(--color-border)', margin: '0 var(--space-2)' }} />

                {/* Action chips */}
                {ACTION_ORDER.map((a) => {
                    const m = ACTION_META[a];
                    const on = actions.includes(a);
                    return (
                        <button key={a} onClick={() => toggleAction(a)}
                            title={m.advice}
                            style={{
                                padding: '4px 10px', borderRadius: 'var(--r-md)',
                                border: `1px solid ${on ? m.fg : 'var(--color-border)'}`,
                                background: on ? m.bg : 'transparent',
                                color: on ? m.fg : 'var(--color-text-soft)',
                                fontSize: 'var(--font-xs)', fontWeight: 600, cursor: 'pointer',
                                fontFamily: 'var(--font)', letterSpacing: '0.02em',
                            }}>
                            {m.label}
                        </button>
                    );
                })}

                <div style={{ flex: 1 }} />

                {/* Search */}
                <AppInput
                    placeholder="Search vendor name…"
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    leftIcon={IconSearch}
                    style={{ minWidth: 200 }}
                />

                {/* Sort */}
                <select value={sortBy} onChange={(e) => setSortBy(e.target.value)}
                    style={{
                        height: 'var(--control-height-md)', padding: '0 var(--space-2)',
                        border: '1px solid var(--color-border)', borderRadius: 'var(--r-md)',
                        background: 'var(--color-surface)', color: 'var(--color-text)',
                        fontFamily: 'var(--font)', fontSize: 'var(--font-sm)',
                    }}>
                    {SORT_OPTIONS.map((s) => (
                        <option key={s.value} value={s.value}>{s.label}</option>
                    ))}
                </select>

                {/* Min pieces */}
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--font-xs)', color: 'var(--color-text-soft)' }}>
                    Min pcs
                    <input type="number" min={0} value={minPieces}
                        onChange={(e) => setMinPieces(Math.max(0, Number(e.target.value) || 0))}
                        style={{
                            width: 60, height: 'var(--control-height-sm)',
                            border: '1px solid var(--color-border)',
                            borderRadius: 'var(--r-md)', padding: '0 6px',
                            fontFamily: 'var(--font)',
                        }}/>
                </label>

                {/* Confidence min */}
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--font-xs)', color: 'var(--color-text-soft)' }}>
                    Conf ≥ {confMin.toFixed(2)}
                    <input type="range" min={0} max={1} step={0.05} value={confMin}
                        onChange={(e) => setConfMin(Number(e.target.value))}
                        style={{ width: 80 }}/>
                </label>

                {/* Refresh */}
                {isAdmin && (
                    <AppButton variant="ghost" size="sm" onClick={onRefresh} disabled={refreshing}
                        title={refreshing ? 'Refreshing…' : 'Refresh VBI'}>
                        <IconRotate />
                    </AppButton>
                )}

                {/* Export */}
                <AppButton variant="ghost" size="sm" onClick={onExport} title="Download XLSX">
                    <IconDownload />
                </AppButton>
            </div>

            {/* Freshness chip */}
            <div style={{
                fontSize: 'var(--font-xs)',
                color: freshness.tone === 'bad' ? 'var(--color-danger)'
                       : freshness.tone === 'warn' ? 'var(--gold-deep, #92400e)'
                       : 'var(--color-text-soft)',
                marginBottom: 'var(--space-3)',
            }}>
                <IconInfo style={{ verticalAlign: 'middle', marginRight: 4, width: 14, height: 14 }} />
                {freshness.label}
                {data?.summary?.totalVendors != null && (
                    <span style={{ marginLeft: 12 }}>· {fmtN(data.summary.totalVendors)} vendors</span>
                )}
                {data?.summary?.deadStockValueTotal > 0 && (
                    <span style={{ marginLeft: 12 }}>
                        · Total dead stock {compactRs(data.summary.deadStockValueTotal)}
                    </span>
                )}
            </div>

            {/* List */}
            {err && (
                <EntityEmptyState
                    title="Couldn't load Vendor Turn 2"
                    hint={err}
                    action={<AppButton onClick={fetchData}>Retry</AppButton>}
                />
            )}
            {!err && loading && <EntitySkeletonList count={6} />}
            {!err && !loading && (!data?.rows || data.rows.length === 0) && (
                <EntityEmptyState
                    title="No vendors match"
                    hint="Try removing filters or running a refresh from the toolbar."
                />
            )}
            {!err && !loading && data?.rows && data.rows.length > 0 && (() => {
                /* Phase 6 P-11: separate TEST_ORDER_ONLY rows into a collapsed sub-group
                 * so the main list stays signal-dense for buying decisions. */
                const mainRows = data.rows.filter((r) => r.actionLabel !== 'TEST_ORDER_ONLY');
                const testRows = data.rows.filter((r) => r.actionLabel === 'TEST_ORDER_ONLY');
                return (
                    <>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                            {mainRows.map((row) => (
                                <VendorRow key={row.canonicalVendorId}
                                    row={row}
                                    expanded={expandedId === row.canonicalVendorId}
                                    onToggle={() => setExpandedId(expandedId === row.canonicalVendorId ? null : row.canonicalVendorId)}
                                />
                            ))}
                        </div>
                        {testRows.length > 0 && (
                            <TestOrderSubgroup rows={testRows}
                                expandedId={expandedId}
                                setExpandedId={setExpandedId}/>
                        )}
                    </>
                );
            })()}

            {/* Pagination */}
            {data?.pagination?.totalPages > 1 && (
                <div style={{ marginTop: 'var(--space-4)' }}>
                    <AppPagination
                        page={data.pagination.page}
                        totalPages={data.pagination.totalPages}
                        onChange={setPage}
                    />
                </div>
            )}
        </div>
    );
}
