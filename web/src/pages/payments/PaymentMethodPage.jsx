import { useEffect, useMemo, useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { AnimatePresence, motion } from 'framer-motion';

import { paymentsApi } from '../../api/payments.js';
import {
    IconCalendar, IconChevD, IconClock, IconDownload, IconRefresh, IconReports, IconRotate, IconSearch,
} from '../../components/ui/Icons.jsx';
import { SalesDateField } from '../../components/sales/SalesDateField.jsx';
import { AnimatedRupee, AppButton, AppInput, AppPagination } from '../../components/shared/index.js';
import { AsyncContentRegion, CardGridSkeleton } from '../../components/ui/AsyncContentRegion.jsx';
import { compactRs, compactRsLoss, formatPct, fullRs, fullN, prettyDate } from '../../utils/numberFormat.js';
import { toCsv, downloadCsv } from '../../utils/csv.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';

const VIEW_META = {
    dashboard: {
        label: 'Payments Dashboard',
        tag: 'Payment analytics by showroom, method, RSO and customer.',
        amountLabel: 'Total Collection',
        accent: 'var(--sapphire)',
    },
    gep: {
        label: 'GEP Collections',
        tag: 'Gold Exchange Program collections across the network.',
        amountLabel: 'GEP Amount',
        accent: 'var(--gold-deep)',
    },
    sls: {
        label: 'SLS Collections',
        tag: 'Sales-linked savings collection performance.',
        amountLabel: 'SLS Amount',
        accent: 'var(--ruby)',
    },
    advance: {
        label: 'Advance Collections',
        tag: 'Advance bookings and partial payments.',
        amountLabel: 'Advance Amount',
        accent: 'var(--emerald)',
    },
    booking: {
        label: 'Booking Collections',
        tag: 'Order-booking payment performance.',
        amountLabel: 'Booking Amount',
        accent: 'var(--sapphire)',
    },
    'customer-order': {
        label: 'Customer Order Payments',
        tag: 'Special-order customer payment performance.',
        amountLabel: 'COA Amount',
        accent: 'var(--info)',
    },
    others: {
        label: 'Other Payments',
        tag: 'Cash, cheque, UPI, NEFT, card and adjustment collections.',
        amountLabel: 'Other Amount',
        accent: 'var(--text)',
    },
};

const PAGE_SIZE = 10;
const STAGGER_EASE = [0.32, 0.72, 0, 1];
const LIST_VARIANTS = {
    hidden: { opacity: 1 },
    show: { opacity: 1, transition: { staggerChildren: 0.035 } },
};
const ITEM_VARIANTS = {
    hidden: { opacity: 0, y: 8 },
    show: { opacity: 1, y: 0, transition: { duration: 0.25, ease: STAGGER_EASE } },
};
const METHOD_ACCENTS = [
    'var(--sapphire)',
    'var(--emerald)',
    'var(--gold-deep)',
    'var(--ruby)',
    'var(--info)',
    'var(--success)',
];

const todayYMD = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const firstOfMonth = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
};

/* Backend already labels modes (e.g. "GRN Credit" for the `grn` column)
 * and ships a `pct` per entry. We trust those — only sort/filter here. */
const normaliseMix = (mix = []) => (Array.isArray(mix) ? mix : [])
    .map((m) => ({
        mode:  String(m.mode  || '').toLowerCase(),
        label: String(m.label || m.mode || ''),
        value: Number(m.value) || 0,
        pct:   Number(m.pct)   || 0,
    }))
    .filter((m) => Math.abs(m.value) > 0)
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value));

/* Backend provides `pct` per mode (against the total of all 16 modes).
 * For per-row sub-mixes (branch/RSO/customer method_mix), if `pct` is
 * absent we still compute a fallback within that row. */
const methodShare = (method, mix = []) => {
    if (method && Number.isFinite(Number(method.pct))) return Number(method.pct);
    const total = (Array.isArray(mix) ? mix : []).reduce((s, m) => s + Math.abs(Number(m.value) || 0), 0);
    return total > 0 ? (Math.abs(method?.value || 0) / total) * 100 : 0;
};

const topMethod = (mix = []) => normaliseMix(mix)[0] || null;

const filterRows = (rows = [], q = '', fields = []) => {
    const term = q.trim().toLowerCase();
    if (!term) return rows;
    return rows.filter((row) => fields.some((field) =>
        String(row?.[field] ?? '').toLowerCase().includes(term)
    ));
};

const pageRows = (rows = [], page = 1, perPage = PAGE_SIZE) => {
    const start = (Math.max(1, page) - 1) * perPage;
    return rows.slice(start, start + perPage);
};

const SectionHeader = ({ accent = 'var(--text-muted)', children }) => (
    <h3
        className="payment-section-label"
        style={{ '--payment-section-accent': accent }}
    >
        {children}
    </h3>
);

const SyncBadge = ({ busy, ready }) => (
    <span className={`sales-page__sync-badge ${ready && !busy ? 'is-live' : ''}`.trim()} aria-live="polite">
        <span className="sales-page__sync-badge__dot" />
        {busy && !ready ? 'Loading...' : ready ? 'Updated just now' : 'Waiting'}
    </span>
);

const ModeMixBar = ({ modes = [] }) => {
    const active = normaliseMix(modes);
    const total = active.reduce((sum, m) => sum + Math.abs(m.value), 0);
    if (!active.length || total <= 0) {
        return <div className="payment-method-mixbar is-empty" aria-label="No payment methods" />;
    }
    return (
        <div className="payment-method-mixbar" aria-label="Payment method share">
            {active.map((m, index) => {
                const pct = (Math.abs(m.value) / total) * 100;
                if (pct < 0.25) return null;
                return (
                    <span
                        key={m.mode}
                        title={`${m.label}: ${fullRs(m.value)} (${formatPct(pct)})`}
                        style={{
                            width: `${pct}%`,
                            '--payment-method-color': METHOD_ACCENTS[index % METHOD_ACCENTS.length],
                        }}
                    />
                );
            })}
        </div>
    );
};

/* Clean single-line chips: dot · label · value · share.
 *   • Share is computed against the sum of *this row's* mix (the
 *     local share is the meaningful number — the across-all-modes
 *     pct from backend is misleading on a per-entity breakdown).
 *   • Sub-0.1% shares are dropped, not rendered as "—". The em-dash
 *     was leaking on every chip and the user called it ugly. */
const MethodChips = ({ mix = [], limit = 4 }) => {
    const active = normaliseMix(mix).slice(0, limit);
    if (!active.length) {
        return <div className="payment-method-chips is-empty">No method split</div>;
    }
    const total = active.reduce((s, m) => s + Math.abs(m.value), 0);
    return (
        <div className="payment-method-chips">
            {active.map((m, index) => {
                const share = total > 0 ? (Math.abs(m.value) / total) * 100 : 0;
                const accent = METHOD_ACCENTS[index % METHOD_ACCENTS.length];
                return (
                    <span
                        key={m.mode}
                        style={{ '--payment-method-color': accent }}
                        title={`${m.label}: ${fullRs(m.value)} · ${share.toFixed(1)}% of row`}
                    >
                        <span className="payment-method-chips__dot" aria-hidden />
                        <b>{m.label}</b>
                        <AnimatedRupee className="payment-method-chips__val" value={m.value} duration={0.55} />
                        {share >= 0.1 && (
                            <em>{share >= 10 ? share.toFixed(0) : share.toFixed(1)}%</em>
                        )}
                    </span>
                );
            })}
        </div>
    );
};

/* PaymentMetricStrip — each item can opt-in to rupee animation by
 *  passing `rupee: true` and the numeric `value` (instead of a pre-
 *  formatted string). Falls back to static text for non-currency
 *  fields (bills counts, dates, status labels). */
const PaymentMetricStrip = ({ items = [] }) => (
    <div className="sales-daily-row__metrics payment-detail-metrics">
        {items.filter(Boolean).map(({ label, value, title, rupee }) => (
            <div key={label}>
                <span>{label}</span>
                <strong title={title}>
                    {rupee && Number.isFinite(Number(value))
                        ? <AnimatedRupee value={Number(value)} duration={0.55} />
                        : value}
                </strong>
            </div>
        ))}
    </div>
);

const PaymentMethodDetails = ({ method, mix }) => (
    <div className="payment-detail-stack">
        <PaymentMetricStrip
            items={[
                { label: 'Full Value', value: method.value, rupee: true, title: fullRs(method.value) },
                { label: 'Share', value: formatPct(methodShare(method, mix)) },
                { label: 'Method Code', value: method.mode.toUpperCase() },
            ]}
        />
    </div>
);

const PaymentEntityDetails = ({ row }) => {
    const mix = row.method_mix || row.methodMix || [];
    return (
        <div className="payment-detail-stack">
            <PaymentMetricStrip
                items={[
                    { label: 'Collection', value: Number(row.value) || 0, rupee: true, title: fullRs(row.value || 0) },
                    { label: 'Bills', value: fullN(row.bills || 0) },
                    row.customers !== undefined ? { label: 'Customers', value: fullN(row.customers || 0) } : null,
                    row.last_date ? { label: 'Last Payment', value: prettyDate(row.last_date) } : null,
                ]}
            />
            <ModeMixBar modes={mix} />
            <MethodChips mix={mix} limit={6} />
        </div>
    );
};

/* ─── Shared building blocks for the redesigned leaderboards ─────────
 *  These replace the SalesEntityRow accordion pattern with a denser
 *  table-style row that surfaces rank, value, share %, a proportional
 *  bar, and the top 1–2 methods at a glance.  Click → expand for full
 *  method mix + metric strip. */

const TopMethodChip = ({ method, total }) => {
    if (!method || !Number.isFinite(Number(method.value))) return null;
    const share = total > 0 ? (Math.abs(method.value) / total) * 100 : 0;
    return (
        <span
            title={`${method.label}: ${fullRs(method.value)} · ${formatPct(share)} of this row`}
            style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '2px 8px',
                borderRadius: 999,
                background: 'var(--glass-fill-soft)',
                border: '1px solid var(--glass-border)',
                fontSize: 'var(--fs-body-sm)',
                color: 'var(--text)',
                whiteSpace: 'nowrap',
            }}
        >
            <strong style={{ fontWeight: 600 }}>{method.label}</strong>
            <span style={{ color: 'var(--text-muted)' }}>
                <AnimatedRupee value={Number(method.value) || 0} duration={0.45} />
            </span>
        </span>
    );
};

/* Dense row: rank · entity title/subtitle · value · share · proportional
 * bar · top methods (chips) · expand toggle.  Used by Showroom/RSO/
 * Customer leaderboards and the Method Mix panel (with `compact` prop
 * to drop the per-row method chips). */
const PaymentRankRow = ({
    rank, badge, accent = 'var(--gold-deep)',
    title, subtitle,
    value, valueNode, valueTitle,
    share, max,
    topMethods = [],
    isOpen = false, onToggle, expandable = false,
    extras,
    leftStripe,
    rightStatus,
}) => {
    return (
        <article
            className={`payment-rank-row${isOpen ? ' is-open' : ''}${expandable ? ' is-clickable' : ''}`}
            data-expandable={expandable ? 'true' : 'false'}
            onClick={expandable ? onToggle : undefined}
            role={expandable ? 'button' : undefined}
            aria-expanded={expandable ? isOpen : undefined}
            tabIndex={expandable ? 0 : undefined}
            onKeyDown={expandable
                ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle?.(); } }
                : undefined}
            style={{
                background: 'var(--surface-glass)',
                border: '1px solid var(--glass-border)',
                borderRadius: 'var(--r-card)',
                padding: 'var(--space-3) var(--space-3)',
                cursor: expandable ? 'pointer' : 'default',
                transition: 'border-color 0.18s, transform 0.18s',
                position: 'relative',
                overflow: 'hidden',
            }}
        >
            {leftStripe && (
                <span aria-hidden style={{
                    position: 'absolute', top: 0, bottom: 0, left: 0, width: 3,
                    background: accent,
                }} />
            )}
            <div className="payment-rank-row__head" style={{
                display: 'grid',
                gridTemplateColumns: 'auto minmax(0, 2fr) minmax(0, 1fr) auto',
                gap: 'var(--space-3)',
                alignItems: 'center',
            }}>
                {/* Rank pill */}
                <span style={{
                    minWidth: 38,
                    height: 28,
                    padding: '0 8px',
                    background: 'var(--glass-fill-soft)',
                    border: '1px solid var(--glass-border)',
                    borderRadius: 999,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 'var(--fs-label)',
                    fontWeight: 'var(--font-weight-label)',
                    color: 'var(--text-muted)',
                    letterSpacing: '0.05em',
                    whiteSpace: 'nowrap',
                }}>{badge ?? `#${rank}`}</span>

                {/* Title / subtitle */}
                <div style={{ minWidth: 0 }}>
                    <strong style={{
                        display: 'block',
                        fontWeight: 600,
                        color: 'var(--text)',
                        fontSize: 'var(--fs-body)',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                    }}>{title}</strong>
                    {subtitle && (
                        <span style={{
                            display: 'block',
                            color: 'var(--text-muted)',
                            fontSize: 'var(--fs-body-sm)',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                        }}>{subtitle}</span>
                    )}
                </div>

                {/* Value + share — animate the rupee count-up when caller
                    passes a numeric `value` (the default). If a custom
                    `valueNode` is provided (e.g. for percentage display in
                    Showroom Health), render that as-is. */}
                <div style={{ textAlign: 'right', minWidth: 0 }}>
                    <strong title={valueTitle}
                        style={{
                            display: 'block',
                            fontWeight: 700,
                            fontSize: 'var(--fs-body)',
                            color: accent,
                            fontVariantNumeric: 'tabular-nums',
                        }}>
                        {valueNode ?? <AnimatedRupee value={value} />}
                    </strong>
                    {(share !== undefined && share !== null) && (
                        <span style={{
                            display: 'block',
                            color: 'var(--text-muted)',
                            fontSize: 'var(--fs-body-sm)',
                            fontVariantNumeric: 'tabular-nums',
                        }}>{formatPct(share)} share</span>
                    )}
                </div>

                {/* Right slot — expand chevron or status */}
                <div style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 'var(--space-2)',
                    color: 'var(--text-muted)',
                }}>
                    {rightStatus}
                    {expandable && (
                        <span aria-hidden style={{
                            display: 'inline-flex',
                            transform: isOpen ? 'rotate(180deg)' : 'none',
                            transition: 'transform 0.2s',
                        }}>
                            <IconChevD size={14} />
                        </span>
                    )}
                </div>
            </div>

            {/* Top methods strip — visible without expand */}
            {topMethods.length > 0 && (
                <div style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 6,
                    marginTop: 'var(--space-2)',
                    paddingLeft: 50,
                }}>
                    {topMethods.map((m) => (
                        <TopMethodChip key={m.mode || m.label} method={m} total={Math.abs(Number(value)) || 0} />
                    ))}
                </div>
            )}

            {/* Expand panel */}
            <AnimatePresence initial={false}>
                {isOpen && extras && (
                    <motion.div
                        key="extras"
                        initial={{ height: 0, opacity: 0, marginTop: 0 }}
                        animate={{ height: 'auto', opacity: 1, marginTop: 16 }}
                        exit={{ height: 0, opacity: 0, marginTop: 0 }}
                        transition={{ duration: 0.22, ease: STAGGER_EASE }}
                        style={{
                            overflow: 'hidden',
                            paddingLeft: 50,
                        }}
                        onClick={(e) => e.stopPropagation()}
                    >
                        {extras}
                    </motion.div>
                )}
            </AnimatePresence>
        </article>
    );
};

const KpiCard = ({ label, valueRs, valueRaw, hint, icon, accent }) => (
    <motion.article
        className="kpi-card payment-kpi-card"
        variants={ITEM_VARIANTS}
        style={accent ? { '--sales-kpi-accent': accent } : undefined}
    >
        <div className="label">{label}</div>
        <div className="value" title={valueRs !== undefined ? fullRs(valueRs) : undefined}>
            {valueRs !== undefined ? <AnimatedRupee value={valueRs} /> : valueRaw}
        </div>
        {hint && <p className="hint">{hint}</p>}
        {icon && <span className="sales-kpi-icon" aria-hidden>{icon}</span>}
    </motion.article>
);

/* ─── Payment Method Mix — expandable row deep-dive ──────────────────
 *  Each method row clicks open to reveal ALL showrooms that used the
 *  method (paginated + searchable). RSOs were dropped (user asked for
 *  showroom-level only). No bars — just dense rows with ₹ value and
 *  share of the row's mode. */
const aggregateByEntity = (rows, entityKey, methodMode) => {
    const out = [];
    for (const r of rows || []) {
        const mix = r.method_mix || r.methodMix || [];
        const hit = mix.find((m) => String(m.mode || '').toLowerCase() === methodMode);
        if (!hit || !Math.abs(Number(hit.value) || 0)) continue;
        out.push({
            key:    String(r[entityKey] || '—'),
            label:  r.name || r[entityKey] || '—',
            sub:    r.code || r.branch_code || '',
            value:  Math.abs(Number(hit.value) || 0),
            bills:  Number(r.bills) || 0,
        });
    }
    return out.sort((a, b) => b.value - a.value);
};

const PER_PAGE_METHOD = 10;

const MethodShowroomList = ({ rows = [], accent }) => {
    const [q, setQ] = useState('');
    const [page, setPage] = useState(1);
    const total = rows.reduce((s, r) => s + r.value, 0);

    const filtered = useMemo(() => {
        const term = q.trim().toLowerCase();
        if (!term) return rows;
        return rows.filter((r) =>
            String(r.label).toLowerCase().includes(term)
            || String(r.sub).toLowerCase().includes(term)
        );
    }, [rows, q]);

    const pages = Math.max(1, Math.ceil(filtered.length / PER_PAGE_METHOD));
    const start = (Math.max(1, page) - 1) * PER_PAGE_METHOD;
    const visible = filtered.slice(start, start + PER_PAGE_METHOD);

    useEffect(() => {
        if (page > pages) setPage(pages);
    }, [page, pages]);

    if (!rows.length) {
        return (
            <div style={{ marginTop: 'var(--space-2)', color: 'var(--text-muted)', fontSize: 'var(--fs-body-sm)' }}>
                No showrooms used this method in the picked window.
            </div>
        );
    }

    return (
        <div style={{ marginTop: 'var(--space-2)' }}>
            <div style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 'var(--space-2)',
                marginBottom: 'var(--space-2)',
                flexWrap: 'wrap',
            }}>
                <div style={{
                    fontSize: 'var(--fs-label)',
                    letterSpacing: 'var(--ls-label)',
                    textTransform: 'uppercase',
                    color: 'var(--text-muted)',
                    fontWeight: 'var(--font-weight-label)',
                }}>
                    Showrooms using this method <span style={{ opacity: 0.7 }}>· {fullN(rows.length)}</span>
                </div>
                <div style={{ minWidth: 220, maxWidth: 320, flex: '1 1 220px' }}>
                    <AppInput
                        placeholder="Search showroom..."
                        value={q}
                        onChange={(value) => { setQ(value); setPage(1); }}
                        prefix={<IconSearch size={13} />}
                        aria-label="Search showrooms using this method"
                    />
                </div>
            </div>

            <div style={{
                background: 'var(--surface-glass)',
                border: '1px solid var(--glass-border)',
                borderRadius: 'var(--r-card)',
                overflow: 'hidden',
            }}>
                {visible.length === 0 && (
                    <div style={{
                        padding: 'var(--space-3)',
                        textAlign: 'center',
                        color: 'var(--text-muted)',
                        fontSize: 'var(--fs-body-sm)',
                    }}>
                        No showroom matches "{q}".
                    </div>
                )}
                {visible.map((r, idx) => {
                    const pct = total > 0 ? (r.value / total) * 100 : 0;
                    const rank = start + idx + 1;
                    return (
                        <div
                            key={r.key}
                            style={{
                                display: 'grid',
                                gridTemplateColumns: 'minmax(40px, auto) minmax(0, 1fr) minmax(0, auto)',
                                alignItems: 'center',
                                gap: 'var(--space-3)',
                                padding: 'var(--space-2) var(--space-3)',
                                borderTop: idx === 0 ? 'none' : '1px solid var(--glass-border)',
                                fontSize: 'var(--fs-body-sm)',
                            }}
                        >
                            <span style={{
                                color: 'var(--text-muted)',
                                fontVariantNumeric: 'tabular-nums',
                                fontSize: 'var(--fs-label)',
                                fontWeight: 600,
                                letterSpacing: '0.04em',
                            }}>#{rank}</span>
                            <div style={{ minWidth: 0, overflow: 'hidden' }}>
                                <strong style={{ color: 'var(--text)', fontWeight: 600, display: 'block', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                    {r.label}
                                </strong>
                                {r.sub && (
                                    <span style={{ color: 'var(--text-muted)' }}>{r.sub} · {fullN(r.bills)} bills</span>
                                )}
                            </div>
                            <div style={{ textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                                <strong style={{ color: accent, fontWeight: 700 }}>
                                    <AnimatedRupee value={r.value} duration={0.45} />
                                </strong>
                                {pct >= 0.1 && (
                                    <span style={{ color: 'var(--text-muted)', marginLeft: 8, fontSize: 'var(--fs-body-sm)' }}>
                                        {pct >= 10 ? pct.toFixed(0) : pct.toFixed(1)}%
                                    </span>
                                )}
                            </div>
                        </div>
                    );
                })}
            </div>

            {filtered.length > PER_PAGE_METHOD && (
                <div style={{ marginTop: 'var(--space-2)' }}>
                    <AppPagination
                        currentPage={page}
                        totalPages={pages}
                        totalItems={filtered.length}
                        pageSize={PER_PAGE_METHOD}
                        pageSizeOptions={[10]}
                        onPageChange={setPage}
                        onPageSizeChange={() => {}}
                    />
                </div>
            )}
        </div>
    );
};

const PaymentMethodDeepDetails = ({ method, branches = [], totals = {} }) => {
    const mode = String(method.mode || '').toLowerCase();
    const accent = method.accent || 'var(--gold-deep)';
    const branchHits = useMemo(() => aggregateByEntity(branches, 'code', mode), [branches, mode]);
    const avgPerBranch = branchHits.length ? method.value / branchHits.length : 0;
    const totalsValue = Number(totals?.value) || 0;
    const shareOfAll  = totalsValue > 0 ? (Math.abs(method.value) / totalsValue) * 100 : 0;

    return (
        <div className="payment-detail-stack">
            <PaymentMetricStrip
                items={[
                    { label: 'Method Value',      value: method.value, rupee: true, title: fullRs(method.value) },
                    { label: 'Share of All',      value: formatPct(shareOfAll) },
                    { label: 'Active Showrooms',  value: fullN(branchHits.length) },
                    { label: 'Avg / Showroom',    value: avgPerBranch, rupee: true, title: fullRs(avgPerBranch) },
                ]}
            />
            <MethodShowroomList rows={branchHits} accent={accent} />
        </div>
    );
};

const PaymentMethodPanel = ({ busy, ready, modes = [], total = 0, branches = [], totals = {}, onExport }) => {
    const active = normaliseMix(modes);
    const totalAbs = active.reduce((s, m) => s + Math.abs(m.value || 0), 0) || Math.abs(total) || 1;
    const maxValue = active.length ? Math.abs(active[0].value) : 0;
    const [openModes, setOpenModes] = useState({});
    const toggle = (mode) => setOpenModes((s) => ({ ...s, [mode]: !s[mode] }));

    return (
        <section className="rise d2 panel payment-method-panel">
            <div className="panel-head">
                <div>
                    <h3>Payment Method Mix</h3>
                    <p>How the money came in — ranked by collection. Click any method to see which showrooms and RSOs drove it.</p>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                    <span style={{
                        fontSize: 'var(--fs-label)',
                        letterSpacing: 'var(--ls-label)',
                        textTransform: 'uppercase',
                        color: 'var(--text-muted)',
                    }}>
                        {active.length} methods · {compactRs(totalAbs)}
                    </span>
                    {onExport && active.length > 0 && (
                        <AppButton variant="secondary" size="sm" onClick={onExport} icon={<IconDownload size={13} />}>
                            Download CSV
                        </AppButton>
                    )}
                </div>
            </div>
            <AsyncContentRegion busy={busy} ready={ready} minHeight={320} skeleton={<CardGridSkeleton cards={6} />}>
                {active.length > 0 ? (
                    <>
                        {/* Hero stacked bar showing all methods proportionally */}
                        <div style={{ marginBottom: 'var(--space-4)' }}>
                            <ModeMixBar modes={active} />
                            <div style={{
                                display: 'flex',
                                flexWrap: 'wrap',
                                gap: 6,
                                marginTop: 'var(--space-2)',
                                fontSize: 'var(--fs-body-sm)',
                            }}>
                                {active.slice(0, 6).map((m, i) => (
                                    <span key={m.mode} style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: 6,
                                    }}>
                                        <span style={{
                                            width: 10, height: 10, borderRadius: 999,
                                            background: METHOD_ACCENTS[i % METHOD_ACCENTS.length],
                                            display: 'inline-block',
                                        }} />
                                        <strong style={{ color: 'var(--text)', fontWeight: 600 }}>{m.label}</strong>
                                        <span style={{ color: 'var(--text-muted)' }}>{formatPct(m.pct)}</span>
                                    </span>
                                ))}
                            </div>
                        </div>

                        {/* Expandable ranked rows */}
                        <motion.div
                            className="payment-method-rows"
                            initial="hidden" animate="show" variants={LIST_VARIANTS}
                            style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}
                        >
                            {active.map((m, index) => {
                                const accent = METHOD_ACCENTS[index % METHOD_ACCENTS.length];
                                return (
                                    <motion.div key={m.mode} variants={ITEM_VARIANTS}>
                                        <PaymentRankRow
                                            rank={index + 1}
                                            badge={`#${String(index + 1).padStart(2, '0')}`}
                                            accent={accent}
                                            title={m.label}
                                            subtitle={`Mode code · ${m.mode.toUpperCase()}`}
                                            value={m.value}
                                            valueTitle={fullRs(m.value)}
                                            share={m.pct}
                                            max={maxValue}
                                            expandable
                                            isOpen={!!openModes[m.mode]}
                                            onToggle={() => toggle(m.mode)}
                                            leftStripe
                                            extras={
                                                <PaymentMethodDeepDetails
                                                    method={{ ...m, accent }}
                                                    branches={branches}
                                                    totals={totals}
                                                />
                                            }
                                        />
                                    </motion.div>
                                );
                            })}
                        </motion.div>
                    </>
                ) : (
                    <div className="empty">No payment collections in this range.</div>
                )}
            </AsyncContentRegion>
        </section>
    );
};

const PaymentLeaderboardSection = ({
    title,
    subtitle,
    rows = [],
    fields,
    search,
    setSearch,
    page,
    setPage,
    perPage,
    setPerPage,
    busy,
    ready,
    emptyText,
    renderTitle,
    renderSubtitle,
    openMap = {},
    onToggle,
    rowKey,
    accent = 'var(--gold-deep)',
    onExport,
}) => {
    const filtered = useMemo(() => filterRows(rows, search, fields), [rows, search, fields]);
    const pages = Math.max(1, Math.ceil(filtered.length / perPage));
    const visible = pageRows(filtered, page, perPage);
    /* Total + max for proportional bars and the panel header pill. */
    const total = useMemo(
        () => rows.reduce((s, r) => s + Math.abs(Number(r.value) || 0), 0),
        [rows],
    );
    const visibleMax = useMemo(
        () => visible.reduce((m, r) => Math.max(m, Math.abs(Number(r.value) || 0)), 0),
        [visible],
    );

    useEffect(() => {
        if (page > pages) setPage(pages);
    }, [page, pages, setPage]);

    return (
        <section className="rise d3 panel payment-leaderboard-panel">
            <div className="panel-head">
                <div>
                    <h3>{title}</h3>
                    <p>{subtitle}</p>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                    <span style={{
                        fontSize: 'var(--fs-label)',
                        letterSpacing: 'var(--ls-label)',
                        textTransform: 'uppercase',
                        color: 'var(--text-muted)',
                        whiteSpace: 'nowrap',
                    }}>
                        {fullN(rows.length)} entries · {compactRs(total)}
                    </span>
                    {onExport && rows.length > 0 && (
                        <AppButton variant="secondary" size="sm" onClick={onExport} icon={<IconDownload size={13} />}>
                            Download CSV
                        </AppButton>
                    )}
                </div>
            </div>
            <div className="report-controls payment-report-controls">
                <div className="sales-toolbar-search">
                    <AppInput
                        placeholder={`Search ${title.toLowerCase()}...`}
                        value={search}
                        onChange={(value) => {
                            setSearch(value);
                            setPage(1);
                        }}
                        prefix={<IconSearch size={14} />}
                        aria-label={`Search ${title}`}
                    />
                </div>
            </div>
            {ready && (
                <div className="result-meta">
                    <span><strong>{fullN(filtered.length)}</strong> rows</span>
                    {search && <span>matching "{search}"</span>}
                    <span>Showing {fullN(visible.length)} on this page</span>
                </div>
            )}
            <AsyncContentRegion busy={busy} ready={ready} minHeight={400} skeleton={<CardGridSkeleton cards={8} />}>
                {visible.length > 0 ? (
                    <motion.div
                        className="payment-rank-list"
                        initial="hidden" animate="show" variants={LIST_VARIANTS}
                        style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}
                    >
                        {visible.map((row, index) => {
                            const rank = (page - 1) * perPage + index + 1;
                            const key = rowKey ? rowKey(row, rank) : (row.id || row.code || row.name || `${title}-${rank}`);
                            const isOpen = !!openMap[key];
                            const mix = row.method_mix || row.methodMix || [];
                            const topThree = normaliseMix(mix).slice(0, 3);
                            const share = total > 0 ? (Math.abs(Number(row.value) || 0) / total) * 100 : 0;
                            return (
                                <motion.div key={key} variants={ITEM_VARIANTS}>
                                    <PaymentRankRow
                                        rank={rank}
                                        badge={`#${rank}`}
                                        accent={accent}
                                        title={renderTitle(row)}
                                        subtitle={
                                            <>
                                                {renderSubtitle(row)}
                                                {' · '}
                                                {fullN(row.bills || 0)} bills
                                                {row.customers !== undefined && (
                                                    <> · {fullN(row.customers || 0)} customers</>
                                                )}
                                            </>
                                        }
                                        value={Number(row.value) || 0}
                                        valueTitle={fullRs(row.value || 0)}
                                        share={share}
                                        max={visibleMax}
                                        topMethods={topThree}
                                        expandable
                                        isOpen={isOpen}
                                        onToggle={() => onToggle?.(key)}
                                        leftStripe
                                        extras={<PaymentEntityDetails row={row} />}
                                    />
                                </motion.div>
                            );
                        })}
                    </motion.div>
                ) : (
                    <div className="empty">{emptyText}</div>
                )}
                {filtered.length > 0 && (
                    <AppPagination
                        currentPage={page}
                        totalPages={pages}
                        totalItems={filtered.length}
                        pageSize={perPage}
                        pageSizeOptions={[10, 20, 50]}
                        onPageChange={setPage}
                        onPageSizeChange={(value) => {
                            setPerPage(value);
                            setPage(1);
                        }}
                    />
                )}
            </AsyncContentRegion>
        </section>
    );
};

/* Payment Integrity panel removed (2026-05-23): the 3-card statement
 * was duplicating numbers that already live in the top KPI strip. The
 * extra detail (GRN bills affected, full/partial split, Sales↔Pay
 * reconciliation gap) now ships as additional KPI cards on the
 * dashboard view only. */

/* Severity bucket for an "Other Charges" diff. Drives the chip color
 * + label so CEO sees instantly whether a row is paise rounding (safe
 * to ignore) or a real ₹100+ discrepancy that needs investigation. */
const diffSeverity = (rupees) => {
    const abs = Math.abs(Number(rupees) || 0);
    if (abs <  10)  return { label: 'PAISE',   tone: 'var(--text-muted)',   weight: 400 };
    if (abs < 100)  return { label: 'MINOR',   tone: 'var(--sapphire)',     weight: 500 };
    if (abs < 1000) return { label: 'CHECK',   tone: 'var(--gold-deep)',    weight: 600 };
    return                  { label: 'REVIEW', tone: 'var(--ruby)',         weight: 700 };
};

/* Plain-English explanation of why a value diff exists. Branch CEOs
 * shouldn't need a finance background to read this — the goal is "do
 * I act on it?" answered in one sentence. */
const explainDiff = (diff, sev) => {
    const abs = Math.abs(diff);
    const dir = diff > 0
        ? `Customer paid ${compactRs(abs)} more than the invoice.`
        : diff < 0
        ? `Customer paid ${compactRs(abs)} less than the invoice.`
        : 'No actual rupee gap.';

    if (sev.label === 'PAISE') {
        return {
            headline: 'Rounding noise — safe to ignore.',
            body: `Diff is under ₹10 — this is just floating-point or paise rounding from invoice maths. ${dir}`,
            action: 'No action needed.',
        };
    }
    if (sev.label === 'MINOR') {
        return {
            headline: 'Cash-handling round-off.',
            body: `Diff is under ₹100 — usually the cashier or customer rounded to the nearest ₹50/₹100. ${dir}`,
            action: 'Single-bill impact is negligible. Flag the RSO only if the same name keeps showing up.',
        };
    }
    if (sev.label === 'CHECK') {
        return {
            headline: 'Possible adjustment or extra payment.',
            body: `Diff is between ₹100 and ₹1,000. ${dir} Common causes: customer paid a round amount, branch added a service charge not in the invoice, or an advance was partially carried over.`,
            action: 'Verify with the branch — refund the extra, hold as advance, or adjust into the next bill.',
        };
    }
    return {
        headline: 'Significant gap — needs investigation.',
        body: `Diff is ₹1,000 or more. ${dir} Likely cause: a voucher entry was missed, a partial payment was logged without follow-up, or an invoice line is missing from this bill.`,
        action: 'Resolve before month-close. Pull the bill copy and the day\'s voucher register at the branch and reconcile manually.',
    };
};

/* Value-difference ROW (replaces the older 3-col grid card). Collapsed:
 * one tight line with bill #, customer, sales/pay/diff inline, severity
 * badge, chevron. Click → expands to reveal the plain-English "why this
 * diff exists" message + voucher breakdown + recommended action. */
const ValueDiffRow = ({ bill }) => {
    const [open, setOpen] = useState(false);
    const diff = Number(bill.net_value_diff) || 0;
    const sev  = diffSeverity(diff);
    const sale = Number(bill.sale_net_value) || 0;
    const pay  = Number(bill.pay_net_value)  || 0;
    const reason = explainDiff(diff, sev);

    return (
        <article
            className="payment-diff-row"
            onClick={() => setOpen((o) => !o)}
            role="button"
            tabIndex={0}
            aria-expanded={open}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen((o) => !o); } }}
            style={{
                background: 'var(--surface-glass)',
                border: `1px solid color-mix(in srgb, ${sev.tone} 28%, var(--glass-border))`,
                borderLeft: `3px solid ${sev.tone}`,
                borderRadius: 'var(--r-card)',
                cursor: 'pointer',
                overflow: 'hidden',
                transition: 'border-color 0.18s',
            }}
        >
            {/* Collapsed head — single dense row */}
            <div style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(95px, auto) minmax(0, 1.4fr) minmax(0, 1.8fr) auto auto',
                gap: 'var(--space-3)',
                alignItems: 'center',
                padding: 'var(--space-2) var(--space-3)',
            }}>
                {/* Bill # + date */}
                <div style={{ minWidth: 0 }}>
                    <strong style={{
                        fontSize: 'var(--fs-body)',
                        color: 'var(--text)',
                        display: 'block',
                        whiteSpace: 'nowrap',
                        fontVariantNumeric: 'tabular-nums',
                    }}>#{bill.invoice_no || '—'}</strong>
                    <span style={{
                        fontSize: 'var(--fs-body-sm)',
                        color: 'var(--text-muted)',
                        whiteSpace: 'nowrap',
                    }}>{prettyDate(bill.sale_date)}</span>
                </div>

                {/* Customer */}
                <div style={{ minWidth: 0 }}>
                    <strong style={{
                        display: 'block',
                        fontSize: 'var(--fs-body)',
                        fontWeight: 600,
                        color: 'var(--text)',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                    }}>{bill.customer_name || 'Walk-in / Unknown'}</strong>
                    <span style={{
                        fontSize: 'var(--fs-body-sm)',
                        color: 'var(--text-muted)',
                        whiteSpace: 'nowrap',
                    }}>{bill.customer_id ? `#${bill.customer_id}` : '—'}</span>
                </div>

                {/* Sales · Pay · Diff inline equation */}
                <div style={{
                    display: 'flex',
                    gap: 'var(--space-3)',
                    fontSize: 'var(--fs-body-sm)',
                    fontVariantNumeric: 'tabular-nums',
                    minWidth: 0,
                    flexWrap: 'wrap',
                }}>
                    <span style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                        Sale <strong style={{ color: 'var(--text)', fontWeight: 600 }} title={fullRs(sale)}>
                            <AnimatedRupee value={sale} duration={0.4} />
                        </strong>
                    </span>
                    <span style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                        Pay <strong style={{ color: 'var(--text)', fontWeight: 600 }} title={fullRs(pay)}>
                            <AnimatedRupee value={pay} duration={0.4} />
                        </strong>
                    </span>
                    <span style={{ color: sev.tone, fontWeight: sev.weight, whiteSpace: 'nowrap' }} title={fullRs(diff)}>
                        Diff {diff < 0 ? '−' : (diff > 0 ? '+' : '')}
                        <AnimatedRupee value={Math.abs(diff)} duration={0.4} />
                    </span>
                </div>

                {/* Severity badge */}
                <span style={{
                    fontSize: '0.6rem',
                    fontWeight: 700,
                    letterSpacing: '0.08em',
                    padding: '3px 9px',
                    borderRadius: 999,
                    background: sev.tone,
                    color: sev.tone === 'var(--text-muted)' ? 'var(--surface-glass)' : 'white',
                    whiteSpace: 'nowrap',
                }}>{sev.label}</span>

                {/* Chevron */}
                <span aria-hidden style={{
                    color: 'var(--text-muted)',
                    transform: open ? 'rotate(180deg)' : 'none',
                    transition: 'transform 0.2s',
                    display: 'inline-flex',
                }}><IconChevD size={14} /></span>
            </div>

            {/* Expand — "kyu hua" explanation */}
            <AnimatePresence initial={false}>
                {open && (
                    <motion.div
                        key="explain"
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.22, ease: STAGGER_EASE }}
                        style={{ overflow: 'hidden' }}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div style={{
                            padding: 'var(--space-3)',
                            borderTop: '1px dashed var(--glass-border)',
                            background: `color-mix(in srgb, ${sev.tone} 5%, var(--glass-fill-soft))`,
                            display: 'grid',
                            gap: 'var(--space-3)',
                        }}>
                            {/* Why this happened */}
                            <div>
                                <div style={{
                                    fontSize: 'var(--fs-label)',
                                    letterSpacing: 'var(--ls-label)',
                                    textTransform: 'uppercase',
                                    color: sev.tone,
                                    fontWeight: 700,
                                    marginBottom: 4,
                                }}>Why this diff exists</div>
                                <p style={{ margin: '0 0 6px', fontSize: 'var(--fs-body)', fontWeight: 600, color: 'var(--text)' }}>
                                    {reason.headline}
                                </p>
                                <p style={{ margin: 0, fontSize: 'var(--fs-body-sm)', color: 'var(--text-muted)', lineHeight: 1.5 }}>
                                    {reason.body}
                                </p>
                            </div>

                            {/* Recommended action */}
                            <div>
                                <div style={{
                                    fontSize: 'var(--fs-label)',
                                    letterSpacing: 'var(--ls-label)',
                                    textTransform: 'uppercase',
                                    color: 'var(--text-muted)',
                                    fontWeight: 700,
                                    marginBottom: 4,
                                }}>Recommended action</div>
                                <p style={{ margin: 0, fontSize: 'var(--fs-body-sm)', color: 'var(--text)' }}>{reason.action}</p>
                            </div>

                            {/* Voucher + RSO breakdown */}
                            <div style={{
                                display: 'grid',
                                gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
                                gap: 'var(--space-2)',
                                padding: 'var(--space-2) var(--space-3)',
                                background: 'var(--surface-glass)',
                                border: '1px solid var(--glass-border)',
                                borderRadius: 'var(--r-md, var(--r-card))',
                            }}>
                                <div>
                                    <div style={{ fontSize: 'var(--fs-label)', color: 'var(--text-muted)', letterSpacing: 'var(--ls-label)', textTransform: 'uppercase' }}>RSO</div>
                                    <strong style={{ fontSize: 'var(--fs-body)', color: 'var(--text)' }}>{bill.rso_name || 'Unassigned'}</strong>
                                </div>
                                <div>
                                    <div style={{ fontSize: 'var(--fs-label)', color: 'var(--text-muted)', letterSpacing: 'var(--ls-label)', textTransform: 'uppercase' }}>Branch</div>
                                    <strong style={{ fontSize: 'var(--fs-body)', color: 'var(--text)' }}>{bill.branch_code || '—'}</strong>
                                </div>
                                {bill.top_mode_label && (
                                    <div>
                                        <div style={{ fontSize: 'var(--fs-label)', color: 'var(--text-muted)', letterSpacing: 'var(--ls-label)', textTransform: 'uppercase' }}>Paid Via</div>
                                        <strong style={{ fontSize: 'var(--fs-body)', color: 'var(--text)' }}>
                                            {bill.top_mode_label}
                                            {bill.top_mode_value > 0 && (
                                                <span style={{ color: 'var(--text-muted)', fontWeight: 400, marginLeft: 6 }}>
                                                    ({compactRs(bill.top_mode_value)})
                                                </span>
                                            )}
                                        </strong>
                                    </div>
                                )}
                                {bill.sale_has_return && (
                                    <div>
                                        <div style={{ fontSize: 'var(--fs-label)', color: 'var(--text-muted)', letterSpacing: 'var(--ls-label)', textTransform: 'uppercase' }}>Return Component</div>
                                        <strong style={{ fontSize: 'var(--fs-body)', color: 'var(--ruby)' }} title={fullRs(bill.sale_return || 0)}>
                                            <AnimatedRupee value={Number(bill.sale_return) || 0} duration={0.4} />
                                        </strong>
                                    </div>
                                )}
                            </div>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </article>
    );
};

/* Missing-bill ROW — same expandable pattern, but the explanation is
 * fixed (sale recorded · no voucher), so the expand reveals required
 * follow-up steps for the branch. */
const MissingBillRow = ({ bill }) => {
    const [open, setOpen] = useState(false);
    const value = Number(bill.sale_net_value) || 0;
    return (
        <article
            className="payment-diff-row payment-diff-row--missing"
            onClick={() => setOpen((o) => !o)}
            role="button"
            tabIndex={0}
            aria-expanded={open}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen((o) => !o); } }}
            style={{
                background: 'color-mix(in srgb, var(--ruby) 5%, var(--surface-glass))',
                border: '1px solid color-mix(in srgb, var(--ruby) 30%, var(--glass-border))',
                borderLeft: '3px solid var(--ruby)',
                borderRadius: 'var(--r-card)',
                cursor: 'pointer',
                overflow: 'hidden',
            }}
        >
            <div style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(95px, auto) minmax(0, 1.4fr) minmax(0, 1.8fr) auto auto',
                gap: 'var(--space-3)',
                alignItems: 'center',
                padding: 'var(--space-2) var(--space-3)',
            }}>
                <div style={{ minWidth: 0 }}>
                    <strong style={{ fontSize: 'var(--fs-body)', color: 'var(--text)', display: 'block', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                        #{bill.invoice_no || '—'}
                    </strong>
                    <span style={{ fontSize: 'var(--fs-body-sm)', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                        {prettyDate(bill.sale_date)}
                    </span>
                </div>
                <div style={{ minWidth: 0 }}>
                    <strong style={{
                        display: 'block', fontSize: 'var(--fs-body)', fontWeight: 600, color: 'var(--text)',
                        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                    }}>{bill.customer_name || 'Walk-in / Unknown'}</strong>
                    <span style={{ fontSize: 'var(--fs-body-sm)', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                        {bill.customer_id ? `#${bill.customer_id}` : '—'}
                    </span>
                </div>
                <div style={{ fontSize: 'var(--fs-body-sm)', color: 'var(--text-muted)' }}>
                    Sale recorded <strong style={{ color: 'var(--ruby)', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }} title={fullRs(value)}>
                        <AnimatedRupee value={value} duration={0.4} />
                    </strong>
                    {' '}— <span style={{ color: 'var(--ruby)' }}>no voucher received</span>
                </div>
                <span style={{
                    fontSize: '0.6rem', fontWeight: 700, letterSpacing: '0.08em',
                    padding: '3px 9px', borderRadius: 999, background: 'var(--ruby)', color: 'white', whiteSpace: 'nowrap',
                }}>NO PAYMENT</span>
                <span aria-hidden style={{
                    color: 'var(--text-muted)',
                    transform: open ? 'rotate(180deg)' : 'none',
                    transition: 'transform 0.2s',
                    display: 'inline-flex',
                }}><IconChevD size={14} /></span>
            </div>
            <AnimatePresence initial={false}>
                {open && (
                    <motion.div
                        key="explain-miss"
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.22, ease: STAGGER_EASE }}
                        style={{ overflow: 'hidden' }}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div style={{
                            padding: 'var(--space-3)',
                            borderTop: '1px dashed var(--glass-border)',
                            background: 'color-mix(in srgb, var(--ruby) 5%, var(--glass-fill-soft))',
                            display: 'grid',
                            gap: 'var(--space-3)',
                        }}>
                            <div>
                                <div style={{
                                    fontSize: 'var(--fs-label)', letterSpacing: 'var(--ls-label)',
                                    textTransform: 'uppercase', color: 'var(--ruby)', fontWeight: 700, marginBottom: 4,
                                }}>What's missing</div>
                                <p style={{ margin: '0 0 6px', fontSize: 'var(--fs-body)', fontWeight: 600, color: 'var(--text)' }}>
                                    Sale was recorded but no matching payment voucher came in.
                                </p>
                                <p style={{ margin: 0, fontSize: 'var(--fs-body-sm)', color: 'var(--text-muted)', lineHeight: 1.5 }}>
                                    Either the payment is genuinely outstanding (customer hasn’t paid yet) OR the voucher entry was missed at the branch when the customer paid.
                                </p>
                            </div>
                            <div>
                                <div style={{
                                    fontSize: 'var(--fs-label)', letterSpacing: 'var(--ls-label)',
                                    textTransform: 'uppercase', color: 'var(--text-muted)', fontWeight: 700, marginBottom: 4,
                                }}>Recommended action</div>
                                <p style={{ margin: 0, fontSize: 'var(--fs-body-sm)', color: 'var(--text)' }}>
                                    Ask the branch to either log the voucher (if paid) or move this bill to outstanding receivables and follow up with the customer.
                                </p>
                            </div>
                            <div style={{
                                display: 'grid',
                                gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
                                gap: 'var(--space-2)',
                                padding: 'var(--space-2) var(--space-3)',
                                background: 'var(--surface-glass)',
                                border: '1px solid var(--glass-border)',
                                borderRadius: 'var(--r-md, var(--r-card))',
                            }}>
                                <div>
                                    <div style={{ fontSize: 'var(--fs-label)', color: 'var(--text-muted)', letterSpacing: 'var(--ls-label)', textTransform: 'uppercase' }}>RSO</div>
                                    <strong style={{ fontSize: 'var(--fs-body)', color: 'var(--text)' }}>{bill.rso_name || 'Unassigned'}</strong>
                                </div>
                                <div>
                                    <div style={{ fontSize: 'var(--fs-label)', color: 'var(--text-muted)', letterSpacing: 'var(--ls-label)', textTransform: 'uppercase' }}>Branch</div>
                                    <strong style={{ fontSize: 'var(--fs-body)', color: 'var(--text)' }}>{bill.branch_code || '—'}</strong>
                                </div>
                            </div>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </article>
    );
};

const HealthBillList = ({ title, subtitle, total, rows = [], type, tone = 'var(--gold-deep)' }) => {
    if (!rows.length) return null;
    return (
        <div className="payment-health-bills" style={{ marginTop: 'var(--space-3)' }}>
            <div style={{
                display: 'flex',
                alignItems: 'center',
                gap: 'var(--space-2)',
                marginBottom: 'var(--space-2)',
                flexWrap: 'wrap',
            }}>
                <h4 style={{ margin: 0, fontSize: 'var(--fs-body)', fontWeight: 700, color: 'var(--text)' }}>{title}</h4>
                <span style={{
                    fontSize: '0.7rem',
                    fontWeight: 700,
                    padding: '2px 8px',
                    borderRadius: 999,
                    background: tone,
                    color: 'white',
                }}>{fullN(total ?? rows.length)}</span>
                {subtitle && (
                    <span style={{ fontSize: 'var(--fs-body-sm)', color: 'var(--text-muted)' }}>· {subtitle}</span>
                )}
            </div>
            {/* Vertical row stack (no grid). Each bill is a single
             *  click-to-expand row with plain-English "why this diff
             *  happened" inside the expand. */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                {rows.map((bill) => (
                    type === 'missing'
                        ? <MissingBillRow key={bill.unique_bill_id || `${bill.invoice_no}-${bill.sale_date}`} bill={bill} />
                        : <ValueDiffRow   key={bill.unique_bill_id || `${bill.invoice_no}-${bill.sale_date}`} bill={bill} />
                ))}
            </div>
        </div>
    );
};

const ShowroomHealthDrilldown = ({ detail }) => {
    if (!detail || detail.busy) {
        return <div className="payment-health-note">Loading bill details...</div>;
    }
    const diff = detail.diffBills    || [];
    const miss = detail.missingBills || [];
    if (!diff.length && !miss.length) {
        return <div className="payment-health-note is-good">No actionable differences — all bills reconcile for this showroom.</div>;
    }
    return (
        <div className="payment-health-drilldown">
            <HealthBillList
                title="Missing payment vouchers"
                subtitle="sale recorded but no payment came in"
                total={detail.missTotal ?? miss.length}
                rows={miss}
                type="missing"
                tone="var(--ruby)"
            />
            <HealthBillList
                title="Other Charges differences"
                subtitle="paise rounding, extra payment, or manual adjustment (GRN-driven diffs not shown here — already explained by GRN Returns block)"
                total={detail.diffTotal ?? diff.length}
                rows={diff}
                type="diff"
                tone="var(--gold-deep)"
            />
        </div>
    );
};

/* ─── Showroom Master — Wise Payments + Health merged ──────────────
 *  Single canonical view of "what each showroom collected" plus the
 *  reconciliation status (sales-net vs payments-net). Each row clicks
 *  open to reveal full method-mix bar, the health metric strip, and
 *  the bill-level drilldown (missing vouchers + Other Charges diffs).
 *
 *  Status priority (from worst → cleanest): MISSING → OTHER → GRN → CLEAN.
 *  Filter chips let the user instantly focus on actionable rows. */
const computeShowroomStatus = (row) => {
    const billsOther = Number(row?.bills_diff_other) || 0;
    const billsGrn   = Number(row?.bills_diff_grn)   || 0;
    const billsMiss  = Number(row?.bills_missing)    || 0;
    if (billsMiss > 0) return { key: 'missing', label: 'MISSING', tone: 'var(--ruby)' };
    if (billsOther > 0) return { key: 'other', label: `${billsOther} OTHER`, tone: 'var(--gold-deep)' };
    if (billsGrn > 0)   return { key: 'grn',   label: 'GRN ONLY', tone: 'var(--sapphire)' };
    return { key: 'clean', label: 'CLEAN', tone: 'var(--emerald)' };
};

const STATUS_FILTER_OPTIONS = [
    { value: 'all',     label: 'All' },
    { value: 'issues',  label: 'Has Issues' },
    { value: 'missing', label: 'Missing' },
    { value: 'other',   label: 'Other Diff' },
    { value: 'clean',   label: 'Clean' },
];

const ShowroomMasterDetails = ({ row, detail }) => {
    const mix = row.method_mix || row.methodMix || [];
    return (
        <div className="payment-detail-stack">
            <PaymentMetricStrip
                items={[
                    { label: 'Collection',    value: Number(row.value) || 0, rupee: true, title: fullRs(row.value || 0) },
                    { label: 'Sales Net',     value: Number(row.sale_net_value) || 0, rupee: true, title: fullRs(row.sale_net_value || 0) },
                    { label: 'Payments Net',  value: Number(row.pay_net_value)  || 0, rupee: true, title: fullRs(row.pay_net_value  || 0) },
                    { label: 'GRN Diff',      value: Number(row.value_diff_grn) || 0, rupee: true, title: fullRs(row.value_diff_grn || 0) },
                    { label: 'Other Diff',    value: Number(row.value_diff_other) || 0, rupee: true, title: fullRs(row.value_diff_other || 0) },
                    { label: 'Bills',         value: fullN(row.bills_total || row.bills || 0) },
                    { label: 'Matched',       value: fullN(row.bills_match || 0) },
                    { label: 'Issues',        value: fullN((row.bills_diff_other || 0) + (row.bills_missing || 0)) },
                ]}
            />
            {mix.length > 0 && (
                <>
                    <ModeMixBar modes={mix} />
                    <MethodChips mix={mix} limit={8} />
                </>
            )}
            {detail && <ShowroomHealthDrilldown detail={detail} />}
        </div>
    );
};

const ShowroomMasterSection = ({
    branches = [],
    healthRows = [],
    busy,
    ready,
    search,
    setSearch,
    statusFilter,
    setStatusFilter,
    page,
    setPage,
    perPage,
    setPerPage,
    openCodes = {},
    onToggle,
    detailFor,
    onExport,
}) => {
    /* Join collection-side branches with health-side rollup on `code`.
     * Branches list is sorted by ₹ collected (the canonical ranking).
     * Showrooms only present in health (no collection in this window)
     * are appended after, so reconciliation completeness isn't lost. */
    const merged = useMemo(() => {
        const healthByCode = new Map();
        for (const h of healthRows) {
            if (h?.code) healthByCode.set(String(h.code).toUpperCase(), h);
        }
        const seen = new Set();
        const rows = [];
        for (const b of branches) {
            const upper = String(b.code || '').toUpperCase();
            seen.add(upper);
            const h = healthByCode.get(upper) || {};
            rows.push({ ...h, ...b, _hasCollection: true });
        }
        for (const h of healthRows) {
            const upper = String(h.code || '').toUpperCase();
            if (seen.has(upper)) continue;
            rows.push({
                ...h,
                code: h.code,
                name: h.name,
                value: 0,
                bills: h.bills_total || 0,
                method_mix: [],
                _hasCollection: false,
            });
        }
        return rows;
    }, [branches, healthRows]);

    const counts = useMemo(() => {
        const c = { all: merged.length, missing: 0, other: 0, grn: 0, clean: 0, issues: 0 };
        for (const r of merged) {
            const s = computeShowroomStatus(r);
            c[s.key] += 1;
            if (s.key === 'missing' || s.key === 'other') c.issues += 1;
        }
        return c;
    }, [merged]);

    const filtered = useMemo(() => {
        const bySearch = filterRows(merged, search, ['code', 'name']);
        if (statusFilter === 'all') return bySearch;
        return bySearch.filter((r) => {
            const s = computeShowroomStatus(r);
            if (statusFilter === 'issues') return s.key === 'missing' || s.key === 'other';
            return s.key === statusFilter;
        });
    }, [merged, search, statusFilter]);

    const pages = Math.max(1, Math.ceil(filtered.length / perPage));
    const visible = pageRows(filtered, page, perPage);
    const visibleMax = useMemo(
        () => visible.reduce((m, r) => Math.max(m, Math.abs(Number(r.value) || 0)), 0),
        [visible],
    );
    const totalCollection = useMemo(
        () => merged.reduce((s, r) => s + Math.abs(Number(r.value) || 0), 0),
        [merged],
    );

    useEffect(() => {
        if (page > pages) setPage(pages);
    }, [page, pages, setPage]);

    return (
        <section className="rise d3 panel payment-leaderboard-panel">
            <div className="panel-head">
                <div>
                    <h3>Showroom Wise — Collection & Health</h3>
                    <p>What each showroom collected, the method mix, and whether sales-net reconciles with payment vouchers.</p>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                    <span style={{
                        fontSize: 'var(--fs-label)',
                        letterSpacing: 'var(--ls-label)',
                        textTransform: 'uppercase',
                        color: 'var(--text-muted)',
                        whiteSpace: 'nowrap',
                    }}>
                        {fullN(merged.length)} showrooms · {compactRs(totalCollection)}
                    </span>
                    {onExport && merged.length > 0 && (
                        <AppButton variant="secondary" size="sm" onClick={onExport} icon={<IconDownload size={13} />}>
                            Download CSV
                        </AppButton>
                    )}
                </div>
            </div>
            <div className="report-controls payment-report-controls">
                <div className="sales-toolbar-search">
                    <AppInput
                        placeholder="Search showroom by code or name..."
                        value={search}
                        onChange={(value) => {
                            setSearch(value);
                            setPage(1);
                        }}
                        prefix={<IconSearch size={14} />}
                        aria-label="Search showrooms"
                    />
                </div>
            </div>

            {/* Status filter chips */}
            <div style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 6,
                marginBottom: 'var(--space-2)',
            }}>
                {STATUS_FILTER_OPTIONS.map((opt) => {
                    const active = statusFilter === opt.value;
                    const cnt = opt.value === 'all' ? counts.all
                              : opt.value === 'issues' ? counts.issues
                              : counts[opt.value] || 0;
                    return (
                        <button
                            key={opt.value}
                            type="button"
                            onClick={() => { setStatusFilter(opt.value); setPage(1); }}
                            style={{
                                cursor: 'pointer',
                                padding: '6px 12px',
                                borderRadius: 999,
                                border: '1px solid var(--glass-border)',
                                background: active ? 'var(--accent-soft, var(--glass-fill-soft))' : 'transparent',
                                color: active ? 'var(--accent, var(--text))' : 'var(--text-muted)',
                                fontWeight: active ? 600 : 500,
                                fontSize: 'var(--fs-body-sm)',
                                transition: 'background 0.15s, color 0.15s, border-color 0.15s',
                            }}
                        >
                            {opt.label} <span style={{
                                marginLeft: 6,
                                color: active ? 'var(--text)' : 'var(--text-muted)',
                                opacity: 0.7,
                            }}>{fullN(cnt)}</span>
                        </button>
                    );
                })}
            </div>

            {ready && (
                <div className="result-meta">
                    <span><strong>{fullN(filtered.length)}</strong> showrooms</span>
                    {search && <span>matching "{search}"</span>}
                    {statusFilter !== 'all' && <span>· filter: {STATUS_FILTER_OPTIONS.find((o) => o.value === statusFilter)?.label}</span>}
                </div>
            )}

            <AsyncContentRegion busy={busy} ready={ready} minHeight={420} skeleton={<CardGridSkeleton cards={8} />}>
                {visible.length > 0 ? (
                    <motion.div
                        className="payment-rank-list"
                        initial="hidden" animate="show" variants={LIST_VARIANTS}
                        style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}
                    >
                        {visible.map((row, index) => {
                            const rank          = (page - 1) * perPage + index + 1;
                            const billsOther    = Number(row.bills_diff_other) || 0;
                            const billsGrn      = Number(row.bills_diff_grn)   || 0;
                            const billsMiss     = Number(row.bills_missing)    || 0;
                            const status        = computeShowroomStatus(row);
                            const isOpen        = !!openCodes[row.code];
                            const mix           = row.method_mix || row.methodMix || [];
                            const topThree      = normaliseMix(mix).slice(0, 3);
                            const collectionVal = Math.abs(Number(row.value) || 0);
                            const billsCount    = row.bills_total || row.bills || 0;
                            const matchCount    = Number(row.bills_match) || 0;
                            const expandable    = true;

                            const statusBadge = (
                                <span
                                    title={`Match ${fullN(matchCount)} · GRN ${fullN(billsGrn)} · Other ${fullN(billsOther)} · Missing ${fullN(billsMiss)}`}
                                    style={{
                                        fontSize: '0.65rem',
                                        fontWeight: 700,
                                        letterSpacing: '0.06em',
                                        padding: '2px 8px',
                                        borderRadius: 999,
                                        background: status.tone,
                                        color: 'white',
                                        whiteSpace: 'nowrap',
                                    }}
                                >
                                    {status.label}
                                </span>
                            );

                            return (
                                <motion.div key={row.code || rank} variants={ITEM_VARIANTS}>
                                    <PaymentRankRow
                                        rank={rank}
                                        badge={row.code || `#${rank}`}
                                        accent="var(--emerald)"
                                        title={row.name || row.code}
                                        subtitle={
                                            <>
                                                {row.code || '—'}
                                                {' · '}
                                                {fullN(billsCount)} bills
                                                {row.customers !== undefined && (
                                                    <> · {fullN(row.customers || 0)} customers</>
                                                )}
                                                {matchCount > 0 && (
                                                    <> · <span style={{ color: 'var(--emerald)' }}>{fullN(matchCount)} match</span></>
                                                )}
                                                {billsGrn > 0 && (
                                                    <> · <span style={{ color: 'var(--sapphire)' }}>{fullN(billsGrn)} GRN</span></>
                                                )}
                                                {billsOther > 0 && (
                                                    <> · <span style={{ color: 'var(--gold-deep)' }}>{fullN(billsOther)} other</span></>
                                                )}
                                                {billsMiss > 0 && (
                                                    <> · <span style={{ color: 'var(--ruby)' }}>{fullN(billsMiss)} missing</span></>
                                                )}
                                            </>
                                        }
                                        value={collectionVal}
                                        valueTitle={fullRs(collectionVal)}
                                        share={null}
                                        max={visibleMax}
                                        topMethods={topThree}
                                        expandable={expandable}
                                        isOpen={isOpen}
                                        onToggle={() => onToggle(row.code, billsOther > 0 || billsMiss > 0)}
                                        leftStripe
                                        rightStatus={statusBadge}
                                        extras={<ShowroomMasterDetails row={row} detail={detailFor(row.code)} />}
                                    />
                                </motion.div>
                            );
                        })}
                    </motion.div>
                ) : (
                    <div className="empty">No showrooms match this filter.</div>
                )}
                {filtered.length > 0 && (
                    <AppPagination
                        currentPage={page}
                        totalPages={pages}
                        totalItems={filtered.length}
                        pageSize={perPage}
                        pageSizeOptions={[10, 20, 50]}
                        onPageChange={setPage}
                        onPageSizeChange={(value) => {
                            setPerPage(value);
                            setPage(1);
                        }}
                    />
                )}
            </AsyncContentRegion>
        </section>
    );
};

/* ─── Per-mode bill list (only visible on /payments/gep, /sls, /coa, etc.)
 *
 *  Shows every bill where this mode's amount > 0, paginated + searchable.
 *  Lets the user verify the dashboard figure bill-by-bill against any
 *  legacy report (e.g. the Revenue Report's GEP-issued column).
 *
 *  Includes a Download CSV button so the user can take the list into
 *  Excel and reconcile row-by-row against the legacy ERP. */
const VIEW_TO_MODE_FIELD = {
    gep:               'gep',
    sls:               'sls',
    advance:           'adv',
    booking:           'bok',
    'customer-order':  'coa',
    /* "others" view sums many fields; bill-list still works but the
     *  per-row amount we show is the sum of all "others" modes. */
    others: null,
};

const OTHERS_FIELDS = ['cash', 'cheque', 'upi', 'neft', 'cc', 'app', 'credit', 'cn', 'grn', 'ibt', 'sep'];

const modeAmountOf = (row, view) => {
    const k = VIEW_TO_MODE_FIELD[view];
    if (k) return Number(row[k]) || 0;
    if (view === 'others') {
        return OTHERS_FIELDS.reduce((s, f) => s + (Number(row[f]) || 0), 0);
    }
    return Number(row.view_amount) || 0;
};

/* ─── GEP Issued vs Applied — Revenue Report parity ─────────────────
 *  Only renders on /payments/gep. Calls a NEW backend endpoint that
 *  hits the legacy ERP's temp_sp (the source the Revenue Report uses
 *  for its "GEP Exempted Purchase through C/N" deduction line).
 *
 *  Shows per-branch:
 *    • Issued ₹  — vouchers given to customers when their old gold was
 *                  bought (this matches the Revenue Report's GEP line)
 *    • Applied ₹ — vouchers later used to pay sales invoices (what
 *                  payments.collections.gep tracks)
 *    • Delta     — Issued − Applied (pending voucher liability) */
const GepIssuedPanel = ({ from, to, byBranchApplied = [] }) => {
    const [data,    setData]    = useState(null);
    const [busy,    setBusy]    = useState(false);
    const [ready,   setReady]   = useState(false);
    const [error,   setError]   = useState('');

    useEffect(() => {
        let cancelled = false;
        const run = async () => {
            setBusy(true); setError('');
            try {
                const res = await paymentsApi.gepIssued({ from, to });
                if (cancelled) return;
                setData(res);
                setReady(true);
            } catch (err) {
                if (cancelled) return;
                setError(getApiErrorMessage(err, 'Could not load GEP issued data.'));
            } finally {
                if (!cancelled) setBusy(false);
            }
        };
        run();
        return () => { cancelled = true; };
    }, [from, to]);

    /* Map applied GEP per branch from the main insights response */
    const appliedByCode = useMemo(() => {
        const m = new Map();
        for (const b of byBranchApplied) {
            const code = String(b.code || '').toUpperCase();
            const gepHit = (b.method_mix || []).find((x) => String(x.mode || '').toLowerCase() === 'gep');
            m.set(code, Math.abs(Number(gepHit?.value) || 0));
        }
        return m;
    }, [byBranchApplied]);

    const rows = useMemo(() => {
        const issued = data?.byBranch || [];
        return issued.map((b) => {
            const applied = appliedByCode.get(String(b.branch_code).toUpperCase()) || 0;
            const delta = b.total_value - applied;
            return { ...b, applied, delta };
        });
    }, [data, appliedByCode]);

    const totals = useMemo(() => rows.reduce((acc, r) => ({
        issued:  acc.issued  + r.total_value,
        applied: acc.applied + r.applied,
        delta:   acc.delta   + r.delta,
    }), { issued: 0, applied: 0, delta: 0 }), [rows]);

    return (
        <section className="rise d3 panel payment-leaderboard-panel">
            <div className="panel-head">
                <div>
                    <h3>GEP Issued vs Applied (Revenue Report parity)</h3>
                    <p>
                        <strong>Issued</strong> = vouchers given to customers when their old gold was bought
                        (live from the legacy ERP's purchase ledger — same source as the Revenue Report).
                        {' '}<strong>Applied</strong> = vouchers later used to pay sales invoices.
                        {' '}<strong>Delta</strong> = pending voucher liability (issued but not yet redeemed in this period).
                    </p>
                </div>
                <span style={{
                    fontSize: 'var(--fs-label)',
                    letterSpacing: 'var(--ls-label)',
                    textTransform: 'uppercase',
                    color: 'var(--text-muted)',
                    whiteSpace: 'nowrap',
                }}>
                    {fullN(totals?.issued || 0) > 0 ? `${rows.length} branches` : 'Loading…'}
                </span>
            </div>

            {/* Summary KPI strip */}
            {ready && (
                <PaymentMetricStrip
                    items={[
                        { label: 'Issued (Total)',      value: totals.issued,  rupee: true, title: fullRs(totals.issued) },
                        { label: 'Applied (Total)',     value: totals.applied, rupee: true, title: fullRs(totals.applied) },
                        { label: 'Δ Pending Liability', value: totals.delta,   rupee: true, title: fullRs(totals.delta) },
                        { label: 'Receipts',            value: fullN(data?.totals?.receipts || 0) },
                        { label: 'Old Gold (g)',        value: (Number(data?.totals?.weight) || 0).toFixed(1) },
                    ]}
                />
            )}

            <AsyncContentRegion busy={busy && !ready} ready={ready} minHeight={280} skeleton={<CardGridSkeleton cards={5} />}>
                {error && (
                    <div className="empty" style={{ color: 'var(--ruby)' }}>{error}</div>
                )}
                {!error && rows.length > 0 && (
                    <div style={{
                        background: 'var(--surface-glass)',
                        border: '1px solid var(--glass-border)',
                        borderRadius: 'var(--r-card)',
                        overflow: 'hidden',
                        marginTop: 'var(--space-3)',
                    }}>
                        {/* Header */}
                        <div style={{
                            display: 'grid',
                            gridTemplateColumns: 'minmax(80px, auto) minmax(0, auto) minmax(110px, auto) minmax(110px, auto) minmax(110px, auto) minmax(80px, auto)',
                            gap: 'var(--space-3)',
                            padding: 'var(--space-2) var(--space-3)',
                            background: 'var(--glass-fill-soft)',
                            fontSize: 'var(--fs-label)',
                            letterSpacing: 'var(--ls-label)',
                            textTransform: 'uppercase',
                            color: 'var(--text-muted)',
                            fontWeight: 'var(--font-weight-label)',
                        }}>
                            <span>Branch</span>
                            <span>Receipts</span>
                            <span style={{ textAlign: 'right', color: 'var(--gold-deep)' }}>Issued ₹</span>
                            <span style={{ textAlign: 'right', color: 'var(--emerald)' }}>Applied ₹</span>
                            <span style={{ textAlign: 'right', color: 'var(--ruby)' }}>Δ Pending</span>
                            <span style={{ textAlign: 'right' }}>Wt (g)</span>
                        </div>
                        {rows.map((r) => (
                            <div key={r.boid} style={{
                                display: 'grid',
                                gridTemplateColumns: 'minmax(80px, auto) minmax(0, auto) minmax(110px, auto) minmax(110px, auto) minmax(110px, auto) minmax(80px, auto)',
                                gap: 'var(--space-3)',
                                padding: 'var(--space-2) var(--space-3)',
                                borderTop: '1px solid var(--glass-border)',
                                fontSize: 'var(--fs-body-sm)',
                                alignItems: 'baseline',
                            }}>
                                <strong style={{ color: 'var(--text)', fontWeight: 700 }}>{r.branch_code}</strong>
                                <span style={{ color: 'var(--text-muted)' }}>{fullN(r.receipt_count)}</span>
                                <strong style={{ color: 'var(--gold-deep)', fontWeight: 700, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }} title={fullRs(r.total_value)}>
                                    <AnimatedRupee value={r.total_value} duration={0.45} />
                                </strong>
                                <strong style={{ color: 'var(--emerald)', fontWeight: 600, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }} title={fullRs(r.applied)}>
                                    <AnimatedRupee value={r.applied} duration={0.45} />
                                </strong>
                                <strong style={{
                                    color: Math.abs(r.delta) < 1000 ? 'var(--text-muted)' : (r.delta > 0 ? 'var(--ruby)' : 'var(--emerald)'),
                                    fontWeight: 700,
                                    textAlign: 'right',
                                    fontVariantNumeric: 'tabular-nums',
                                }} title={fullRs(r.delta)}>
                                    {r.delta < 0 ? '−' : ''}<AnimatedRupee value={Math.abs(r.delta)} duration={0.45} />
                                </strong>
                                <span style={{ color: 'var(--text-muted)', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                                    {(Number(r.total_weight) || 0).toFixed(1)}
                                </span>
                            </div>
                        ))}
                    </div>
                )}
                {!error && ready && rows.length === 0 && (
                    <div className="empty">No GEP voucher receipts found for this period.</div>
                )}
            </AsyncContentRegion>
        </section>
    );
};

const ModeInfoBanner = ({ view, meta }) => {
    if (view === 'dashboard') return null;
    const label = meta?.amountLabel || view.toUpperCase();
    return (
        <section className="rise d2" style={{
            marginBottom: 'var(--space-3)',
            background: 'color-mix(in srgb, var(--info) 6%, var(--surface-glass))',
            border: '1px dashed color-mix(in srgb, var(--info) 35%, var(--glass-border))',
            borderRadius: 'var(--r-card)',
            padding: 'var(--space-3) var(--space-4)',
            fontSize: 'var(--fs-body-sm)',
            color: 'var(--text)',
            display: 'flex',
            gap: 'var(--space-3)',
            alignItems: 'flex-start',
        }}>
            <span aria-hidden style={{
                width: 28, height: 28, flexShrink: 0,
                borderRadius: 999,
                background: 'var(--info)',
                color: 'white',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontWeight: 700,
                fontSize: 16,
            }}>i</span>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                <strong style={{ color: 'var(--text)', fontWeight: 700 }}>
                    {label} dikhata kya hai
                </strong>
                <p style={{ margin: 0, lineHeight: 1.5, color: 'var(--text-muted)' }}>
                    Yeh page un sale-invoices ko count karta hai jin pe {label} use hua tha
                    (i.e. <em>vouchers <strong style={{ color: 'var(--text)' }}>applied</strong> to invoices</em>).
                    Legacy ERP ka "Revenue Report" wala {view === 'gep' ? 'GEP' : label} alag event measure karta hai —
                    woh tab record hota hai jab showroom ne customer se old gold liya aur
                    voucher <strong style={{ color: 'var(--text)' }}>issue</strong> kiya tha. Issued ≠ applied
                    (timing different hota hai), so dono numbers same nahi aayenge.
                    Niche bill-by-bill list neeche CSV download karke aap revenue report ke saath
                    cross-verify kar sakte hain.
                </p>
            </div>
        </section>
    );
};

const ModeBillsSection = ({ view, viewMeta, from, to, branchCode }) => {
    const [rows, setRows]       = useState([]);
    const [total, setTotal]     = useState(0);
    const [page, setPage]       = useState(1);
    const [perPage, setPerPage] = useState(25);
    const [q, setQ]             = useState('');
    const [busy, setBusy]       = useState(false);
    const [ready, setReady]     = useState(false);
    const [exporting, setExporting] = useState(false);

    const label = viewMeta?.amountLabel || view.toUpperCase();
    const accent = viewMeta?.accent || 'var(--gold-deep)';

    useEffect(() => { setPage(1); }, [view, from, to, q, branchCode]);

    useEffect(() => {
        let cancelled = false;
        const fetchRows = async () => {
            setBusy(true);
            try {
                const res = await paymentsApi.transactions({
                    view, from, to, page, perPage, q,
                    branchCode: branchCode || null,
                });
                if (cancelled) return;
                setRows(res.rows || []);
                setTotal(res.total || 0);
                setReady(true);
            } catch (err) {
                if (cancelled) return;
                toast.error(getApiErrorMessage(err, `Could not load ${label} bills.`));
            } finally {
                if (!cancelled) setBusy(false);
            }
        };
        fetchRows();
        return () => { cancelled = true; };
    }, [view, from, to, q, page, perPage, branchCode, label]);

    const pages = Math.max(1, Math.ceil(total / perPage));

    const exportCsv = async () => {
        if (exporting) return;
        setExporting(true);
        try {
            /* Paginate through up to 20k rows */
            const all = [];
            const PER = 500;
            const maxPages = 40;
            for (let p = 1; p <= maxPages; p++) {
                const res = await paymentsApi.transactions({
                    view, from, to, page: p, perPage: PER, q,
                    branchCode: branchCode || null,
                });
                const list = res.rows || [];
                all.push(...list);
                if (list.length < PER) break;
                if (p >= Math.ceil((res.total || 0) / PER)) break;
            }
            const cols = [
                { key: 'date',         label: 'Date' },
                { key: 'branch_code',  label: 'Branch' },
                { key: 'invoice_no',   label: 'Bill #' },
                { key: 'customer_id',  label: 'Customer ID' },
                { key: 'cut_name',     label: 'Customer Name' },
                { key: 'rso_name',     label: 'RSO' },
                { key: 'mode_amount',  label: `${label} (₹)`, format: (_, r) => String(Math.round(modeAmountOf(r, view))) },
                { key: 'invoice_amt',  label: 'Total Invoice (₹)', format: (v) => String(Math.round(Number(v) || 0)) },
            ];
            downloadCsv(`payments-${view}-bills-${from}-to-${to}.csv`, toCsv(all, cols));
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'CSV export failed.'));
        } finally {
            setExporting(false);
        }
    };

    if (view === 'dashboard') return null;

    return (
        <section className="rise d3 panel payment-leaderboard-panel">
            <div className="panel-head">
                <div>
                    <h3>Every {label} Bill</h3>
                    <p>Bill-by-bill list of invoices where {label.toLowerCase()} was used. Use this to cross-verify against the legacy Revenue Report.</p>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                    <span style={{
                        fontSize: 'var(--fs-label)',
                        letterSpacing: 'var(--ls-label)',
                        textTransform: 'uppercase',
                        color: 'var(--text-muted)',
                        whiteSpace: 'nowrap',
                    }}>
                        {fullN(total)} bills
                    </span>
                    {total > 0 && (
                        <AppButton variant="secondary" size="sm" onClick={exportCsv} icon={<IconDownload size={13} />} loading={exporting}>
                            {exporting ? 'Exporting…' : 'Download CSV'}
                        </AppButton>
                    )}
                </div>
            </div>

            <div className="report-controls payment-report-controls">
                <div className="sales-toolbar-search">
                    <AppInput
                        placeholder="Search bill #, customer name/ID, RSO, branch..."
                        value={q}
                        onChange={(value) => { setQ(value); setPage(1); }}
                        prefix={<IconSearch size={14} />}
                        aria-label={`Search ${label} bills`}
                    />
                </div>
            </div>

            <AsyncContentRegion busy={busy && !ready} ready={ready} minHeight={420} skeleton={<CardGridSkeleton cards={8} />}>
                {rows.length > 0 ? (
                    <div style={{
                        background: 'var(--surface-glass)',
                        border: '1px solid var(--glass-border)',
                        borderRadius: 'var(--r-card)',
                        overflow: 'hidden',
                    }}>
                        {/* Header row */}
                        <div style={{
                            display: 'grid',
                            gridTemplateColumns: 'minmax(90px, auto) minmax(60px, auto) minmax(90px, auto) minmax(0, 1.6fr) minmax(0, 1.2fr) minmax(90px, auto) minmax(110px, auto)',
                            gap: 'var(--space-3)',
                            padding: 'var(--space-2) var(--space-3)',
                            fontSize: 'var(--fs-label)',
                            letterSpacing: 'var(--ls-label)',
                            textTransform: 'uppercase',
                            color: 'var(--text-muted)',
                            fontWeight: 'var(--font-weight-label)',
                            background: 'var(--glass-fill-soft)',
                        }}>
                            <span>Date</span>
                            <span>Branch</span>
                            <span>Bill #</span>
                            <span>Customer</span>
                            <span>RSO</span>
                            <span style={{ textAlign: 'right' }}>Invoice</span>
                            <span style={{ textAlign: 'right', color: accent }}>{label}</span>
                        </div>
                        {rows.map((r, idx) => {
                            const mAmt = modeAmountOf(r, view);
                            return (
                                <div
                                    key={r.unique_bill_id || `${r.branch_code}-${r.invoice_no}-${idx}`}
                                    style={{
                                        display: 'grid',
                                        gridTemplateColumns: 'minmax(90px, auto) minmax(60px, auto) minmax(90px, auto) minmax(0, 1.6fr) minmax(0, 1.2fr) minmax(90px, auto) minmax(110px, auto)',
                                        gap: 'var(--space-3)',
                                        padding: 'var(--space-2) var(--space-3)',
                                        borderTop: '1px solid var(--glass-border)',
                                        fontSize: 'var(--fs-body-sm)',
                                        alignItems: 'baseline',
                                    }}
                                >
                                    <span style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{prettyDate(r.date)}</span>
                                    <span style={{ color: 'var(--text)', fontWeight: 600 }}>{r.branch_code || '—'}</span>
                                    <span style={{ color: 'var(--text)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>#{r.invoice_no || '—'}</span>
                                    <div style={{ minWidth: 0, overflow: 'hidden' }}>
                                        <strong style={{ color: 'var(--text)', fontWeight: 600, display: 'block', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                            {r.cut_name || 'Walk-in / Unknown'}
                                        </strong>
                                        {r.customer_id && (
                                            <span style={{ color: 'var(--text-muted)' }}>#{r.customer_id}</span>
                                        )}
                                    </div>
                                    <span style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                        {r.rso_name || '—'}
                                    </span>
                                    <span style={{ color: 'var(--text-muted)', textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }} title={fullRs(r.invoice_amt)}>
                                        <AnimatedRupee value={Number(r.invoice_amt) || 0} duration={0.35} />
                                    </span>
                                    <strong style={{ color: accent, fontWeight: 700, textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }} title={fullRs(mAmt)}>
                                        <AnimatedRupee value={mAmt} duration={0.35} />
                                    </strong>
                                </div>
                            );
                        })}
                    </div>
                ) : (
                    <div className="empty">No {label.toLowerCase()} bills in this range{q ? ` matching "${q}"` : ''}.</div>
                )}
                {total > 0 && (
                    <AppPagination
                        currentPage={page}
                        totalPages={pages}
                        totalItems={total}
                        pageSize={perPage}
                        pageSizeOptions={[10, 25, 50, 100]}
                        onPageChange={setPage}
                        onPageSizeChange={(value) => { setPerPage(value); setPage(1); }}
                    />
                )}
            </AsyncContentRegion>
        </section>
    );
};

export const PaymentMethodPage = () => {
    const { view: routeView = 'dashboard' } = useParams();
    const view = VIEW_META[routeView] ? routeView : 'dashboard';
    const meta = VIEW_META[view];

    usePageHeaderSet({
        label: 'Payments',
        title: meta.label,
        tag: meta.tag,
    });

    const [from, setFrom] = useState(firstOfMonth());
    const [to, setTo] = useState(todayYMD());
    const [busy, setBusy] = useState(false);
    const [ready, setReady] = useState(false);
    const [data, setData] = useState(null);
    const [refreshKey, setRefreshKey] = useState(0);
    const [error, setError] = useState('');

    /* Showroom merged section state — search + status filter +
     * pagination + multi-open expand. The old separate branch/health
     * states are merged here. */
    const [showroomQ, setShowroomQ] = useState('');
    const [showroomStatus, setShowroomStatus] = useState('all');
    const [showroomPage, setShowroomPage] = useState(1);
    const [showroomPerPage, setShowroomPerPage] = useState(PAGE_SIZE);
    const [openShowroomCodes, setOpenShowroomCodes] = useState({});
    const [healthDetails, setHealthDetails] = useState({});

    const [rsoQ, setRsoQ] = useState('');
    const [rsoPage, setRsoPage] = useState(1);
    const [rsoPerPage, setRsoPerPage] = useState(PAGE_SIZE);
    const [openRsos, setOpenRsos] = useState({});

    useEffect(() => {
        let cancelled = false;
        const fetchData = async () => {
            setBusy(true);
            setError('');
            try {
                const response = await paymentsApi.insights({
                    view,
                    from,
                    to,
                });
                if (cancelled) return;
                setData(response);
                setReady(true);
            } catch (err) {
                if (cancelled) return;
                const message = getApiErrorMessage(err, 'Could not load payments dashboard.');
                setError(message);
                toast.error(message);
            } finally {
                if (!cancelled) setBusy(false);
            }
        };
        fetchData();
        return () => { cancelled = true; };
    }, [view, from, to, refreshKey]);

    useEffect(() => {
        setShowroomPage(1);
        setRsoPage(1);
        setOpenShowroomCodes({});
        setHealthDetails({});
        setOpenRsos({});
    }, [view, from, to]);

    if (!VIEW_META[routeView]) return <Navigate to="/payments/dashboard" replace />;

    const totals = data?.totals || {};
    const byMode = data?.byMode || [];
    const branches = data?.branches || [];
    const rsos = data?.rsos || [];
    const returns = data?.returns || {};
    const showroomHealth = data?.showroomHealth || [];
    const recon = data?.reconciliation || null;

    const activeModes = normaliseMix(byMode);
    const methodSummary = data?.methodSummary || {};
    const headline = data?.headline || { value: totals.value || 0, basis: 'gross', label: meta.amountLabel };
    /* Frontend MUST consume backend's canonical headline.value (locked
     * per PAYMENTS_CALCULATION_SPEC.md §2.1). No view-switch here. */
    const headlineValue = headline.value;
    const headlineBasis = headline.basis;            // 'net' | 'gross' | 'mode-gross'
    const headlineLabel = headline.label || meta.amountLabel;
    const headlineBills = (returns?.bills_total ?? totals.bills) || 0;
    const avgBill       = (returns?.avg_bill_net != null && view === 'dashboard')
        ? Number(returns.avg_bill_net) || 0
        : (Number(totals.avg_bill) || 0);
    const activeMethodCount = Number.isFinite(methodSummary.activeMethodCount)
        ? methodSummary.activeMethodCount
        : activeModes.length;
    const topMode = topMethod(byMode);

    const toggleOpen = (setter) => (key) => {
        setter((state) => ({ ...state, [key]: !state[key] }));
    };

    const cacheKey = (code) => `${code}:${from}:${to}`;
    const toggleShowroomRow = async (code, hasIssues = true) => {
        /* Multi-open: toggle this row's flag independently of others.
         * Closing the row preserves its loaded details in the cache so
         * re-opening is instant. */
        const willOpen = !openShowroomCodes[code];
        setOpenShowroomCodes((state) => ({ ...state, [code]: willOpen }));
        if (!willOpen) return;
        const key = cacheKey(code);
        if (!hasIssues) {
            setHealthDetails((state) => ({
                ...state,
                [key]: { diffBills: [], missingBills: [], loaded: true, busy: false },
            }));
            return;
        }
        if (healthDetails[key]?.loaded) return;
        setHealthDetails((state) => ({ ...state, [key]: { ...(state[key] || {}), busy: true } }));
        try {
            /* Fetch only DIFF_OTHER (non-return mismatches) for the
             * drilldown — GRN-driven diffs are already explained by
             * the GRN Returns block. */
            const [diff, miss] = await Promise.all([
                paymentsApi.billHealth({ from, to, branchCode: code, status: 'DIFF_OTHER', perPage: 200 }),
                paymentsApi.billHealth({ from, to, branchCode: code, status: 'MISSING',    perPage: 200 }),
            ]);
            setHealthDetails((state) => ({
                ...state,
                [key]: {
                    diffBills:    diff.rows  || [],
                    missingBills: miss.rows  || [],
                    diffTotal:    diff.total || 0,
                    missTotal:    miss.total || 0,
                    loaded: true,
                    busy: false,
                },
            }));
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load bill details.'));
            setHealthDetails((state) => ({ ...state, [key]: { ...(state[key] || {}), busy: false } }));
        }
    };

    /* CSV exports — flatten the in-memory data so the user can download
     * what's currently on screen for the picked from/to window. Backend
     * already gates per-mode SQL; the export must mirror the visible
     * rows, not just the page slice (so users can drop the CSV into
     * Excel and pivot it themselves). */
    const exportMethodMixCsv = () => {
        const active = normaliseMix(byMode);
        const rows = active.map((m, idx) => ({
            rank: idx + 1,
            code: m.mode.toUpperCase(),
            method: m.label,
            value: Math.round(m.value || 0),
            share_pct: Number((m.pct || 0).toFixed(2)),
        }));
        const cols = [
            { key: 'rank',      label: 'Rank' },
            { key: 'code',      label: 'Code' },
            { key: 'method',    label: 'Method' },
            { key: 'value',     label: 'Value (₹)' },
            { key: 'share_pct', label: 'Share %' },
        ];
        downloadCsv(`payments-method-mix-${from}-to-${to}.csv`, toCsv(rows, cols));
    };

    const flattenMethodMix = (mix = []) => {
        const out = {};
        for (const m of mix) {
            const code = String(m.mode || '').toUpperCase();
            if (!code) continue;
            out[`mode_${code}`] = Math.round(Number(m.value) || 0);
        }
        return out;
    };

    const collectMethodCodes = () => {
        const codes = new Set();
        for (const m of byMode) codes.add(String(m.mode || '').toUpperCase());
        return Array.from(codes);
    };

    const exportShowroomsCsv = () => {
        const allMethodCodes = collectMethodCodes();
        const healthByCode = new Map();
        for (const h of showroomHealth) {
            if (h?.code) healthByCode.set(String(h.code).toUpperCase(), h);
        }
        const seen = new Set();
        const rows = [];
        for (const b of branches) {
            const upper = String(b.code || '').toUpperCase();
            seen.add(upper);
            const h = healthByCode.get(upper) || {};
            rows.push({
                code: b.code,
                name: b.name,
                collection:   Math.round(Number(b.value) || 0),
                bills:        Number(b.bills) || 0,
                customers:    Number(b.customers) || 0,
                sale_net:     Math.round(Number(h.sale_net_value) || 0),
                pay_net:      Math.round(Number(h.pay_net_value)  || 0),
                value_diff:   Math.round(Number(h.value_diff) || 0),
                bills_match:    Number(h.bills_match) || 0,
                bills_diff_grn: Number(h.bills_diff_grn) || 0,
                bills_diff_oth: Number(h.bills_diff_other) || 0,
                bills_missing:  Number(h.bills_missing) || 0,
                ...flattenMethodMix(b.method_mix),
            });
        }
        for (const h of showroomHealth) {
            const upper = String(h.code || '').toUpperCase();
            if (seen.has(upper)) continue;
            rows.push({
                code: h.code, name: h.name,
                collection: 0, bills: h.bills_total || 0, customers: 0,
                sale_net:   Math.round(Number(h.sale_net_value) || 0),
                pay_net:    Math.round(Number(h.pay_net_value)  || 0),
                value_diff: Math.round(Number(h.value_diff) || 0),
                bills_match:    Number(h.bills_match) || 0,
                bills_diff_grn: Number(h.bills_diff_grn) || 0,
                bills_diff_oth: Number(h.bills_diff_other) || 0,
                bills_missing:  Number(h.bills_missing) || 0,
            });
        }
        const cols = [
            { key: 'code',          label: 'Code' },
            { key: 'name',          label: 'Showroom' },
            { key: 'collection',    label: 'Collection (₹)' },
            { key: 'bills',         label: 'Bills' },
            { key: 'customers',     label: 'Customers' },
            { key: 'sale_net',      label: 'Sales Net (₹)' },
            { key: 'pay_net',       label: 'Payments Net (₹)' },
            { key: 'value_diff',    label: 'Diff (₹)' },
            { key: 'bills_match',   label: 'Bills Match' },
            { key: 'bills_diff_grn',label: 'Bills GRN' },
            { key: 'bills_diff_oth',label: 'Bills Other Diff' },
            { key: 'bills_missing', label: 'Bills Missing' },
            ...allMethodCodes.map((c) => ({ key: `mode_${c}`, label: `${c} (₹)` })),
        ];
        downloadCsv(`payments-showrooms-${from}-to-${to}.csv`, toCsv(rows, cols));
    };

    const exportRsosCsv = () => {
        const allMethodCodes = collectMethodCodes();
        const rows = rsos.map((r, idx) => ({
            rank: idx + 1,
            name: r.name,
            value: Math.round(Number(r.value) || 0),
            bills: Number(r.bills) || 0,
            customers: Number(r.customers) || 0,
            ...flattenMethodMix(r.method_mix),
        }));
        const cols = [
            { key: 'rank',      label: 'Rank' },
            { key: 'name',      label: 'RSO' },
            { key: 'value',     label: 'Collection (₹)' },
            { key: 'bills',     label: 'Bills' },
            { key: 'customers', label: 'Customers' },
            ...allMethodCodes.map((c) => ({ key: `mode_${c}`, label: `${c} (₹)` })),
        ];
        downloadCsv(`payments-rsos-${from}-to-${to}.csv`, toCsv(rows, cols));
    };

    return (
        <div className="page sales-page payments-page payments-dashboard-page">
            <section className="greet rise d1">
                <div className="label">
                    <IconReports size={11} /> Payments
                    <span className="payment-sync-inline">
                        <SyncBadge busy={busy} ready={ready} />
                    </span>
                </div>
                <h1 className="name">{meta.label}</h1>
                <p className="tag">{meta.tag}</p>
            </section>

            <section className="rise d2 sales-range-controls payments-range-controls is-sticky">
                <SalesDateField label="From" value={from} onChange={setFrom} />
                <SalesDateField label="To" value={to} onChange={setTo} />
                <AppButton
                    variant="ghost"
                    size="sm"
                    onClick={() => setRefreshKey((key) => key + 1)}
                    loading={busy}
                    icon={<IconRotate size={13} />}
                >
                    {busy ? 'Loading...' : 'Refresh'}
                </AppButton>
            </section>

            {error && !ready && (
                <section className="payment-error-banner" role="alert">
                    <div>
                        <strong>Could not load payments</strong>
                        <span>{error}</span>
                    </div>
                    <AppButton
                        variant="secondary"
                        size="sm"
                        icon={<IconRefresh size={13} />}
                        onClick={() => setRefreshKey((key) => key + 1)}
                    >
                        Retry
                    </AppButton>
                </section>
            )}

            <SectionHeader accent={meta.accent}>Payment Pulse</SectionHeader>
            <section className="rise d2 payment-kpi-shell">
                <AsyncContentRegion
                    busy={busy}
                    ready={ready}
                    minHeight={220}
                    skeleton={<CardGridSkeleton cards={4} />}
                >
                    <motion.div className="kpi-grid payment-kpi-grid" initial="hidden" animate="show" variants={LIST_VARIANTS}>
                        <KpiCard
                            label={headlineLabel}
                            valueRs={headlineValue}
                            hint={view === 'dashboard'
                                ? `Gross ${compactRs(returns?.gross_value || 0)} ${compactRsLoss(Math.abs(returns?.return_value || 0))} GRN = Net`
                                : `${headlineBasis === 'mode-gross' ? 'Gross collection (this mode)' : 'Mode total'}`}
                            icon={<IconReports />}
                            accent={meta.accent}
                        />
                        {view === 'dashboard' && (
                            <KpiCard
                                label="Gross Collection"
                                valueRs={Number(returns?.gross_value) || 0}
                                hint={`Before GRN impact · ${fullN(headlineBills)} bills`}
                                icon={<IconReports />}
                                accent="var(--sapphire)"
                            />
                        )}
                        {view === 'dashboard' && (
                            <KpiCard
                                label="GRN Returns"
                                valueRs={Math.abs(Number(returns?.return_value) || 0)}
                                hint={`${fullN(returns?.bills_with_return || 0)} bills · ${fullN(returns?.bills_fully_returned || 0)} full · ${fullN(returns?.bills_partial_return || 0)} partial`}
                                icon={<IconRotate />}
                                accent="var(--ruby)"
                            />
                        )}
                        {view === 'dashboard' && recon && (
                            <KpiCard
                                label="Sales ↔ Pay Diff"
                                valueRs={Math.abs(Number(recon.diff_net) || 0)}
                                hint={`Sales ${compactRs(recon.sales_net || 0)} − Pay ${compactRs(recon.pay_net || 0)} = GRN by math`}
                                icon={<IconClock />}
                                accent="var(--info)"
                            />
                        )}
                        <KpiCard
                            label="Payment Methods"
                            valueRaw={fullN(activeMethodCount)}
                            hint={topMode ? `Top ${topMode.label} · ${compactRs(topMode.value)}` : 'No method split yet'}
                            icon={<IconCalendar />}
                            accent="var(--emerald)"
                        />
                        <KpiCard
                            label={view === 'dashboard' ? 'Average Bill (net)' : `Average ${meta.amountLabel.split(' ')[0]}/Bill`}
                            valueRs={avgBill || (totals.bills > 0 ? totals.value / totals.bills : 0)}
                            hint={view === 'dashboard'
                                ? `Net ÷ ${fullN(headlineBills)} bills · ${fullN(totals.branches || 0)} showrooms`
                                : `${meta.amountLabel} ÷ ${fullN(totals.bills || 0)} bills (this mode only)`}
                            icon={<IconClock />}
                            accent="var(--gold-deep)"
                        />
                        <KpiCard
                            label="Customers Touched"
                            valueRaw={fullN(totals.customers || 0)}
                            hint={`${fullN(totals.rsos || 0)} RSOs active`}
                            icon={<IconSearch />}
                            accent="var(--ruby)"
                        />
                    </motion.div>
                </AsyncContentRegion>
            </section>

            <PaymentMethodPanel
                busy={busy}
                ready={ready}
                modes={byMode}
                total={methodSummary?.total || 0}
                branches={branches}
                totals={totals}
                onExport={exportMethodMixCsv}
            />

            <SectionHeader accent="var(--emerald)">Showroom Wise</SectionHeader>
            <ShowroomMasterSection
                branches={branches}
                healthRows={showroomHealth}
                busy={busy}
                ready={ready}
                search={showroomQ}
                setSearch={setShowroomQ}
                statusFilter={showroomStatus}
                setStatusFilter={setShowroomStatus}
                page={showroomPage}
                setPage={setShowroomPage}
                perPage={showroomPerPage}
                setPerPage={setShowroomPerPage}
                openCodes={openShowroomCodes}
                onToggle={toggleShowroomRow}
                detailFor={(code) => healthDetails[cacheKey(code)]}
                onExport={exportShowroomsCsv}
            />

            <SectionHeader accent="var(--gold-deep)">RSO Wise</SectionHeader>
            <PaymentLeaderboardSection
                title="RSO Wise Payments"
                subtitle="Every RSO's collection contribution with customer count and method mix."
                rows={rsos}
                fields={['name']}
                search={rsoQ}
                setSearch={setRsoQ}
                page={rsoPage}
                setPage={setRsoPage}
                perPage={rsoPerPage}
                setPerPage={setRsoPerPage}
                busy={busy}
                ready={ready}
                emptyText="No RSO payment data for this range."
                renderTitle={(row) => row.name || 'Unassigned RSO'}
                renderSubtitle={() => 'RSO'}
                rowKey={(row, rank) => row.name || `rso-${rank}`}
                openMap={openRsos}
                onToggle={toggleOpen(setOpenRsos)}
                accent="var(--gold-deep)"
                onExport={exportRsosCsv}
            />

            {/* Per-mode views (gep / sls / coa / advance / booking / others)
             *  get an extra banner + bill-by-bill list so users can
             *  reconcile our "voucher applied" figure with legacy
             *  reports' "voucher issued" figure invoice-by-invoice. */}
            {view !== 'dashboard' && (
                <>
                    <SectionHeader accent={meta.accent}>{meta.amountLabel} · Bill Level</SectionHeader>
                    <ModeInfoBanner view={view} meta={meta} />
                    <ModeBillsSection view={view} viewMeta={meta} from={from} to={to} />
                </>
            )}

            {/* GEP-specific: surface the legacy Revenue Report's GEP-issued
             *  ledger so the user can reconcile "vouchers issued" (this
             *  panel) vs "vouchers applied" (the bill-level section above)
             *  side-by-side, per branch, with the pending-liability delta. */}
            {view === 'gep' && (
                <>
                    <SectionHeader accent="var(--ruby)">Revenue Report Reconciliation</SectionHeader>
                    <GepIssuedPanel from={from} to={to} byBranchApplied={branches} />
                </>
            )}
        </div>
    );
};

export default PaymentMethodPage;
