/* ───────────────────────────────────────────────────────────────────────
   Vendor Dashboard — vendor-side workspace landing.

   Phase E (UI polish): aligned with the staff aesthetic. The KPI strip
   now uses the unified `kpi-card` class (same as VendorTurnDashboard /
   VendorApprovalQueue) with accent borders + `sales-kpi-icon`. Below
   the strip, a stacked status-mix bar gives a one-glance view of where
   the vendor's catalog sits in the pipeline. Action-oriented insight
   cards surface when there's a clear next step. The activity feed wraps
   in Framer Motion so new events glide in.
   ─────────────────────────────────────────────────────────────────── */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import toast from 'react-hot-toast';

import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { vendorProductApi } from '../../api/vendorProduct.api.js';
import { vendorOrderApi } from '../../api/vendorOrder.api.js';
import { AppButton, EntityEmptyState, PageContainer } from '../../components/shared/index.js';
import {
    IconArrowR,
    IconBox,
    IconCheck,
    IconClock,
    IconLayers,
    IconPlus,
    IconRefresh,
    IconReports,
    IconShield,
} from '../../components/ui/Icons.jsx';
import { useRealTimeEvents } from '../../realtime/useRealTimeEvents.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { compactN, fullN } from '../../utils/numberFormat.js';

/* Approval workflow restored — vendors now Submit → Approve. We surface
   all four pipeline states (draft / submitted / approved / rejected) and
   keep `ordered` so the "Ready for orders" tile stays accurate. */
const PRODUCT_STATUS_KEYS = ['draft', 'submitted', 'approved', 'rejected', 'ordered'];

const EMPTY_PRODUCT_COUNTS = {
    total: 0,
    draft: 0,
    submitted: 0,
    approved: 0,
    rejected: 0,
    ordered: 0,
};

const EMPTY_ORDER_STATS = {
    counts: {
        draft_cart: 0,
        sent_to_vendor: 0,
        confirmed_by_vendor: 0,
        rejected_by_vendor: 0,
        cancelled_by_manager: 0,
        completed: 0,
    },
    total: 0,
};

/* Status segments for the stacked mix bar. Token-only colors keep this
   in step with the rest of the design system. */
const STATUS_SEGMENTS = [
    { key: 'draft',     label: 'Draft',     color: 'var(--text-muted)'    },
    { key: 'submitted', label: 'Submitted', color: 'var(--gold)'          },
    { key: 'approved',  label: 'Approved',  color: 'var(--success)'       },
    { key: 'rejected',  label: 'Rejected',  color: 'var(--danger)'        },
    { key: 'ordered',   label: 'Ordered',   color: 'var(--ink-3)'         },
];

const normalizeOrderStats = (value) => ({
    ...EMPTY_ORDER_STATS,
    ...(value || {}),
    counts: {
        ...EMPTY_ORDER_STATS.counts,
        ...((value && value.counts) || {}),
    },
});

const countTitle = (value) => fullN(value || 0);
const countText = (value) => compactN(value || 0, 1);

/* One call → all status counts. listMine returns `counts` with every key
   we care about thanks to the Phase 2 backend change. We don't bother
   with a separate `total` query — sum the visible buckets instead. */
const getProductCounts = async () => {
    const res = await vendorProductApi.listMine({ perPage: 1 });
    const counts = res?.counts || {};
    const next = { ...EMPTY_PRODUCT_COUNTS };
    PRODUCT_STATUS_KEYS.forEach((key) => {
        next[key] = Number(counts[key] || 0);
    });
    /* `total` from pagination excludes the hidden statuses (ordered /
       cancelled) by the same `WHERE status IN (...)` clause the API uses
       for the default vendor list. Keep that for the "Catalog" tile. */
    next.total = Number(res?.pagination?.total || 0);
    return next;
};

/* Fetch the 8 most recent rejected items so we can show their reasons
   inline on the dashboard. Returns [] silently on error. */
const getRejectedSample = async () => {
    try {
        const res = await vendorProductApi.listMine({ status: 'rejected', perPage: 8 });
        return Array.isArray(res?.data) ? res.data : [];
    } catch {
        return [];
    }
};

/* Fetch the most recent products (any status) so we can derive a tiny
   activity feed from updated_at. */
const getRecentActivity = async () => {
    try {
        const res = await vendorProductApi.listMine({ perPage: 12 });
        return Array.isArray(res?.data) ? res.data : [];
    } catch {
        return [];
    }
};

const ACTIVITY_LABEL = {
    draft:     'saved as draft',
    submitted: 'submitted for review',
    approved:  'was approved',
    rejected:  'was rejected',
    ordered:   'received an order',
};

const fmtRelative = (iso) => {
    if (!iso) return '';
    const then = new Date(iso).getTime();
    if (!Number.isFinite(then)) return '';
    const diff = Math.max(0, Date.now() - then);
    const sec = Math.floor(diff / 1000);
    if (sec < 60)  return 'just now';
    const min = Math.floor(sec / 60);
    if (min < 60)  return `${min}m ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24)   return `${hr}h ago`;
    const day = Math.floor(hr / 24);
    if (day < 7)   return `${day}d ago`;
    return new Date(then).toLocaleDateString();
};

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

/* Count rows updated within the trailing 7-day window. Used by the
   Activity KPI tile so the vendor sees how lively their catalog has
   been recently. */
const countRecentActivity = (rows) => {
    if (!Array.isArray(rows)) return 0;
    const cutoff = Date.now() - SEVEN_DAYS_MS;
    return rows.reduce((acc, r) => {
        const ts = new Date(r.updated_at || r.created_at || 0).getTime();
        return Number.isFinite(ts) && ts >= cutoff ? acc + 1 : acc;
    }, 0);
};

/* ─── KPI tile (unified `kpi-card` pattern, matches VendorTurnDashboard
       + VendorApprovalQueue). Accent border colour comes from token. ─── */
const Kpi = ({ label, value, hint, Icon, accent, busy, pulse }) => (
    <motion.article
        layout
        className={`kpi-card${pulse ? ' kpi-card--pulse' : ''}`}
        style={accent ? { borderTop: `var(--app-border-width) solid ${accent}` } : undefined}
        aria-busy={busy || undefined}
    >
        <div className="label">{label}</div>
        <div className="value" title={value?.title}>
            {busy ? <span className="vd-skeleton vd-skeleton--value" /> : value?.node}
        </div>
        {hint ? (
            busy
                ? <div className="vd-skeleton vd-skeleton--line" />
                : <div className="hint">{hint}</div>
        ) : null}
        {Icon && <span className="sales-kpi-icon" aria-hidden><Icon /></span>}
    </motion.article>
);

/* ─── Stacked status mix bar — same pattern as VendorTurnDashboard's
       AgingStack. Each segment width = % of total. Hover tooltip shows
       exact counts. ─── */
const StatusMixBar = ({ counts }) => {
    const segments = STATUS_SEGMENTS.map((s) => ({ ...s, value: Number(counts[s.key] || 0) }));
    const total = segments.reduce((acc, s) => acc + s.value, 0);
    if (total === 0) {
        return <span style={{ color: 'var(--text-muted)' }}>No products yet</span>;
    }
    const tooltip = segments.map((s) => `${s.label}: ${s.value}`).join('\n');
    return (
        <div
            title={tooltip}
            style={{
                display: 'flex',
                width: '100%',
                height: 14,
                borderRadius: 'var(--radius-xs)',
                overflow: 'hidden',
                background: 'var(--color-canvas-very-subtle)',
                border: 'var(--app-border-width) solid var(--glass-border)',
            }}
        >
            {segments.map((s) => {
                if (s.value === 0) return null;
                const pct = (s.value / total) * 100;
                return (
                    <motion.div
                        key={s.key}
                        layout
                        initial={{ width: 0 }}
                        animate={{ width: `${pct}%` }}
                        transition={{ duration: 0.4, ease: [0.32, 0.72, 0, 1] }}
                        style={{
                            background: s.color,
                        }}
                        title={`${s.label}: ${s.value}`}
                    />
                );
            })}
        </div>
    );
};

const StatusMixLegend = ({ counts }) => (
    <div
        style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 'var(--space-2)',
            marginTop: 'var(--space-3)',
        }}
    >
        {STATUS_SEGMENTS.map((s) => {
            const v = Number(counts[s.key] || 0);
            return (
                <span
                    key={s.key}
                    style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '4px 10px',
                        borderRadius: 'var(--radius-xs)',
                        background: 'var(--color-canvas-very-subtle)',
                        border: 'var(--app-border-width) solid var(--glass-border)',
                        fontSize: 'var(--fs-label)',
                    }}
                >
                    <span
                        style={{
                            width: 8,
                            height: 8,
                            borderRadius: '50%',
                            background: s.color,
                            display: 'inline-block',
                        }}
                    />
                    <span style={{ color: 'var(--text-muted)' }}>{s.label}</span>
                    <strong title={countTitle(v)}>{countText(v)}</strong>
                </span>
            );
        })}
    </div>
);

/* ─── Action-oriented insight card. Shown when the vendor has a clear
       next step (drafts to submit, rejections to review, new orders). ─── */
const InsightCard = ({ accent, Icon, title, text, ctaLabel, onCta }) => (
    <motion.article
        layout
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.22, ease: [0.32, 0.72, 0, 1] }}
        className="panel"
        style={{
            marginTop: 0,
            display: 'grid',
            gridTemplateColumns: 'auto minmax(0, 1fr) auto',
            gap: 'var(--space-4)',
            alignItems: 'center',
            borderTop: `var(--app-border-width) solid ${accent}`,
        }}
    >
        <span
            aria-hidden
            style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 44,
                height: 44,
                borderRadius: 'var(--r-md)',
                color: accent,
                background: `color-mix(in srgb, ${accent} 12%, var(--surface))`,
                border: `1px solid color-mix(in srgb, ${accent} 25%, var(--glass-border))`,
            }}
        >
            <Icon size={20} />
        </span>
        <div style={{ minWidth: 0 }}>
            <div
                style={{
                    fontSize: 'var(--fs-card-title)',
                    fontWeight: 600,
                    color: 'var(--text)',
                    lineHeight: 'var(--lh-tight)',
                }}
            >
                {title}
            </div>
            <div
                style={{
                    marginTop: 4,
                    fontSize: 'var(--fs-body-sm)',
                    color: 'var(--text-soft)',
                    lineHeight: 'var(--lh-body)',
                }}
            >
                {text}
            </div>
        </div>
        <AppButton variant="primary" size="sm" iconRight={<IconArrowR size={13} />} onClick={onCta}>
            {ctaLabel}
        </AppButton>
    </motion.article>
);

export const VendorDashboard = () => {
    const { user } = useAuth();
    const navigate = useNavigate();
    const firstName = useMemo(() => (user?.full_name || '').split(' ')[0] || 'Vendor', [user]);

    usePageHeaderSet({
        label: 'Vendor Portal',
        title: `Welcome, ${firstName}`,
        tag: 'Track your uploaded products, review orders from showrooms, and respond to manager requests.',
    });

    const [counts, setCounts] = useState(EMPTY_PRODUCT_COUNTS);
    const [orderStats, setOrderStats] = useState(EMPTY_ORDER_STATS);
    const [rejectedSample, setRejectedSample] = useState([]);
    const [recentActivity, setRecentActivity] = useState([]);
    const [busy, setBusy] = useState(true);
    const [loadError, setLoadError] = useState('');
    /* Pulse map: cardKey -> number that bumps on relevant live event to
       trigger a brief CSS keyframe. */
    const [pulseMap, setPulseMap] = useState({});
    const aliveRef = useRef(true);

    const loadDashboard = useCallback(async ({ silent } = {}) => {
        if (!silent) setBusy(true);
        setLoadError('');
        const [productResult, orderResult, rejResult, recentResult] = await Promise.allSettled([
            getProductCounts(),
            vendorOrderApi.statsMine(),
            getRejectedSample(),
            getRecentActivity(),
        ]);

        if (!aliveRef.current) return;

        if (productResult.status === 'fulfilled') setCounts(productResult.value);
        if (orderResult.status   === 'fulfilled') setOrderStats(normalizeOrderStats(orderResult.value));
        if (rejResult.status     === 'fulfilled') setRejectedSample(rejResult.value);
        if (recentResult.status  === 'fulfilled') setRecentActivity(recentResult.value);

        const failed = [productResult, orderResult].find((item) => item.status === 'rejected');
        if (failed && !silent) {
            const message = getApiErrorMessage(failed.reason, 'Could not load vendor dashboard.');
            setLoadError(message);
            toast.error(message);
        }
        if (!silent) setBusy(false);
    }, []);

    useEffect(() => {
        aliveRef.current = true;
        loadDashboard();
        return () => { aliveRef.current = false; };
    }, [loadDashboard]);

    /* Live events — for the vendor's own products, refetch silently and
       pulse the most relevant card. */
    const myVendorId = user?.account_type === 'vendor' ? user?.id : null;
    useRealTimeEvents([
        'product.approved',
        'product.rejected',
        'product.submitted',
        'product.deleted_by_staff',
        'product.bulk.approved',
        'product.bulk.rejected',
        'product.bulk.submitted',
        'product.bulk.deleted',
    ], (event) => {
        const p = event?.payload || {};
        const byV = p.by_vendor || {};
        const matchesMine =
            (p.vendor_id != null && Number(p.vendor_id) === Number(myVendorId)) ||
            (myVendorId != null && Object.keys(byV).map(String).includes(String(myVendorId)));
        if (!myVendorId || !matchesMine) return;

        loadDashboard({ silent: true });

        const pulseKey = (event.type.includes('approved') ? 'approved'
            : event.type.includes('rejected')  ? 'rejected'
            : event.type.includes('submitted') ? 'submitted'
            : 'pending');
        setPulseMap((m) => ({ ...m, [pulseKey]: (m[pulseKey] || 0) + 1, activity: (m.activity || 0) + 1 }));
    });

    const orderCounts = orderStats.counts || {};
    const newOrders = Number(orderCounts.sent_to_vendor || 0);
    const inProgressOrders = Number(orderCounts.confirmed_by_vendor || 0);
    const completedOrders = Number(orderCounts.completed || 0);
    const hasAnyData = Number(counts.total || 0) + Number(orderStats.total || 0) > 0;

    /* Activity KPI — count of recent events on vendor's products in the
       trailing 7-day window. Derived from recentActivity so we don't
       need an additional endpoint. */
    const activity7d = useMemo(() => countRecentActivity(recentActivity), [recentActivity]);

    /* Auto-clear pulse keys after a moment so the highlight fades. */
    useEffect(() => {
        if (!Object.keys(pulseMap).length) return undefined;
        const t = setTimeout(() => setPulseMap({}), 1400);
        return () => clearTimeout(t);
    }, [pulseMap]);

    const pulsing = (key) => Boolean(pulseMap[key]);

    /* Top 2 rejection reasons — collapse the sample into reason frequency. */
    const topRejectionReasons = useMemo(() => {
        if (!rejectedSample.length) return [];
        const freq = new Map();
        rejectedSample.forEach((r) => {
            const reason = (r.review_reason || r.status_reason || '').trim();
            if (!reason) return;
            freq.set(reason, (freq.get(reason) || 0) + 1);
        });
        return [...freq.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 2)
            .map(([reason, n]) => ({ reason, n }));
    }, [rejectedSample]);

    /* Activity feed — combine recent timestamps + status into a tiny list. */
    const activityFeed = useMemo(() => {
        if (!recentActivity?.length) return [];
        return [...recentActivity]
            .sort((a, b) => {
                const at = new Date(a.updated_at || a.created_at || 0).getTime();
                const bt = new Date(b.updated_at || b.created_at || 0).getTime();
                return bt - at;
            })
            .slice(0, 10)
            .map((row) => ({
                id: row.id,
                name: row.name,
                tag: row.vendor_tag_id,
                status: row.status,
                action: ACTIVITY_LABEL[row.status] || `updated`,
                ts: row.updated_at || row.created_at,
            }));
    }, [recentActivity]);

    /* Insight cards — show only when relevant. Each one drives the vendor
       toward a clear next action. Multiple may be active at once. */
    const insights = useMemo(() => {
        const list = [];
        if (counts.draft > 0 && counts.submitted === 0) {
            list.push({
                key: 'drafts',
                accent: 'var(--gold)',
                Icon: IconReports,
                title: `${fullN(counts.draft)} draft${counts.draft === 1 ? '' : 's'} ready to submit`,
                text: 'Send them to inventory staff so they can be reviewed and added to the catalog.',
                ctaLabel: 'Review drafts',
                onCta: () => navigate('/vendor/products?tab=draft'),
            });
        }
        if (counts.rejected > 0) {
            list.push({
                key: 'rejected',
                accent: 'var(--danger)',
                Icon: IconShield,
                title: `${fullN(counts.rejected)} product${counts.rejected === 1 ? '' : 's'} need${counts.rejected === 1 ? 's' : ''} fixing`,
                text: topRejectionReasons.length
                    ? `Top reason: ${topRejectionReasons[0].reason}`
                    : 'Open the rejected list to see the staff feedback and resubmit.',
                ctaLabel: 'Fix rejections',
                onCta: () => navigate('/vendor/products?tab=rejected'),
            });
        }
        if (newOrders > 0) {
            list.push({
                key: 'orders',
                accent: 'var(--color-info, var(--ink-3))',
                Icon: IconLayers,
                title: `${fullN(newOrders)} new order${newOrders === 1 ? '' : 's'} waiting`,
                text: 'Confirm them so the showroom team can plan the shipment.',
                ctaLabel: 'Open orders',
                onCta: () => navigate('/vendor/orders'),
            });
        }
        return list;
    }, [counts.draft, counts.submitted, counts.rejected, newOrders, topRejectionReasons, navigate]);

    return (
        <PageContainer as="div" className="vendor-dashboard-page">
            <div className="vendor-dashboard">
                {loadError && (
                    <div className="vd-alert" role="alert">
                        <div>
                            <strong>Dashboard could not refresh</strong>
                            <span>{loadError}</span>
                        </div>
                        <AppButton
                            variant="secondary"
                            size="sm"
                            icon={<IconRefresh size={13} />}
                            loading={busy}
                            onClick={() => loadDashboard()}
                        >
                            Retry
                        </AppButton>
                    </div>
                )}

                {/* Heading row with quick-add action. */}
                <div
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 'var(--space-3)',
                        flexWrap: 'wrap',
                        marginBottom: 'var(--space-3)',
                    }}
                >
                    <div>
                        <span className="vd-kicker">Vendor workspace</span>
                        <h2 style={{ margin: '4px 0 0', fontSize: 'var(--fs-section-title)' }}>
                            Product and order overview
                        </h2>
                    </div>
                    <AppButton
                        variant="primary"
                        size="sm"
                        icon={<IconPlus size={13} />}
                        onClick={() => navigate('/vendor/products')}
                    >
                        Add Product
                    </AppButton>
                </div>

                {/* KPI strip — unified `kpi-card` pattern. */}
                <section className="kpi-grid rise d1" style={{ marginBottom: 'var(--section-gap)' }}>
                    <Kpi
                        label="Catalog total"
                        value={{ node: countText(counts.total), title: countTitle(counts.total) }}
                        hint={`${fullN(counts.approved)} live · ${fullN(counts.draft + counts.submitted + counts.rejected)} in pipeline`}
                        Icon={IconBox}
                        busy={busy}
                    />
                    <Kpi
                        label="Approved (catalog-ready)"
                        value={{ node: countText(counts.approved), title: countTitle(counts.approved) }}
                        hint="Live in the company catalog for ordering."
                        Icon={IconCheck}
                        accent="var(--success)"
                        busy={busy}
                        pulse={pulsing('approved')}
                    />
                    <Kpi
                        label="Drafts (your private)"
                        value={{ node: countText(counts.draft), title: countTitle(counts.draft) }}
                        hint={counts.draft > 0 ? 'Submit when ready — staff will review.' : 'No drafts waiting.'}
                        Icon={IconReports}
                        accent={counts.draft > 0 ? 'var(--gold)' : undefined}
                        busy={busy}
                    />
                    <Kpi
                        label="Pending approval"
                        value={{ node: countText(counts.submitted), title: countTitle(counts.submitted) }}
                        hint={counts.submitted > 0 ? 'Inventory will review shortly.' : 'Nothing queued.'}
                        Icon={IconClock}
                        accent={counts.submitted > 0 ? 'var(--color-info, var(--ink-3))' : undefined}
                        busy={busy}
                        pulse={pulsing('submitted') || pulsing('pending')}
                    />
                    <Kpi
                        label="Recently rejected"
                        value={{ node: countText(counts.rejected), title: countTitle(counts.rejected) }}
                        hint={
                            topRejectionReasons.length
                                ? topRejectionReasons.map((r, i) => (
                                    <span key={i} style={{ display: 'block' }}>
                                        <strong>{r.n}×</strong> {r.reason}
                                    </span>
                                ))
                                : counts.rejected > 0
                                    ? 'Open My Products → Rejected to see reasons.'
                                    : 'No rejections recently — good job.'
                        }
                        Icon={IconShield}
                        accent={counts.rejected > 0 ? 'var(--danger)' : undefined}
                        busy={busy}
                        pulse={pulsing('rejected')}
                    />
                    <Kpi
                        label="New orders"
                        value={{ node: countText(newOrders), title: countTitle(newOrders) }}
                        hint={`${fullN(inProgressOrders)} confirmed · ${fullN(completedOrders)} completed`}
                        Icon={IconLayers}
                        accent={newOrders > 0 ? 'var(--color-info, var(--ink-3))' : undefined}
                        busy={busy}
                    />
                    <Kpi
                        label="Activity (7d)"
                        value={{ node: countText(activity7d), title: countTitle(activity7d) }}
                        hint="Updates on your products in the last 7 days."
                        Icon={IconClock}
                        busy={busy}
                        pulse={pulsing('activity')}
                    />
                </section>

                {/* Insight cards — only render when there's a clear next step. */}
                {insights.length > 0 && (
                    <section
                        className="rise d2"
                        style={{
                            display: 'grid',
                            gap: 'var(--space-3)',
                            marginBottom: 'var(--section-gap)',
                        }}
                    >
                        <AnimatePresence initial={false}>
                            {insights.map((ins) => (
                                <InsightCard key={ins.key} {...ins} />
                            ))}
                        </AnimatePresence>
                    </section>
                )}

                {/* Product status mix — stacked bar (token-only colors). */}
                <section className="panel rise d3" style={{ marginBottom: 'var(--section-gap)', marginTop: 0 }}>
                    <div
                        style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'baseline',
                            gap: 'var(--space-3)',
                            marginBottom: 'var(--space-3)',
                            flexWrap: 'wrap',
                        }}
                    >
                        <div>
                            <h3 style={{ margin: 0 }}>Product status mix</h3>
                            <p style={{ margin: '4px 0 0', color: 'var(--text-muted)', fontSize: 'var(--fs-body-sm)' }}>
                                {busy
                                    ? 'Loading pipeline…'
                                    : `${fullN(counts.draft + counts.submitted + counts.approved + counts.rejected + counts.ordered)} products across the pipeline`}
                            </p>
                        </div>
                        <span
                            title={countTitle(counts.total)}
                            style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                padding: '4px 12px',
                                background: 'var(--color-canvas-subtle)',
                                border: '1px solid var(--glass-border)',
                                borderRadius: 'var(--r-pill)',
                                fontSize: 'var(--fs-caption)',
                                color: 'var(--text-soft)',
                            }}
                        >
                            {busy ? 'Loading…' : `${countText(counts.total)} catalog`}
                        </span>
                    </div>
                    <StatusMixBar counts={counts} />
                    <StatusMixLegend counts={counts} />
                </section>

                {/* Activity feed — derived from listMine sorted by updated_at. */}
                {activityFeed.length > 0 && (
                    <section className="panel vd-activity-panel rise d4" style={{ marginTop: 0 }}>
                        <div
                            style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                gap: 'var(--space-3)',
                                marginBottom: 'var(--space-3)',
                                flexWrap: 'wrap',
                            }}
                        >
                            <div>
                                <h3 style={{ margin: 0 }}>Recent product activity</h3>
                                <p style={{ margin: '4px 0 0', color: 'var(--text-muted)', fontSize: 'var(--fs-body-sm)' }}>
                                    Latest changes across your catalog.
                                </p>
                            </div>
                            <button
                                type="button"
                                className="vp-bulk-link"
                                onClick={() => navigate('/vendor/products')}
                            >
                                Open My Products →
                            </button>
                        </div>
                        <ul className="vd-activity-list">
                            <AnimatePresence initial={false}>
                                {activityFeed.map((row) => (
                                    <motion.li
                                        key={row.id}
                                        layout
                                        initial={{ opacity: 0, y: 6 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        exit={{ opacity: 0, x: 12, transition: { duration: 0.18 } }}
                                        transition={{ duration: 0.22, ease: [0.32, 0.72, 0, 1] }}
                                        className="vd-activity-row"
                                        data-status={row.status}
                                    >
                                        <div className="vd-activity-row__main">
                                            <strong>{row.name}</strong>
                                            <span>{row.action}</span>
                                        </div>
                                        <div className="vd-activity-row__meta">
                                            <span className="vd-activity-row__tag">{row.tag}</span>
                                            <span title={row.ts}>{fmtRelative(row.ts)}</span>
                                        </div>
                                    </motion.li>
                                ))}
                            </AnimatePresence>
                        </ul>
                    </section>
                )}

                {!busy && !loadError && !hasAnyData && (
                    <EntityEmptyState
                        className="vd-empty-state"
                        title="No vendor activity yet"
                        hint="Add your first product to start building the showroom catalog."
                        action={(
                            <AppButton
                                variant="secondary"
                                size="sm"
                                icon={<IconPlus size={13} />}
                                onClick={() => navigate('/vendor/products')}
                            >
                                Add Product
                            </AppButton>
                        )}
                    />
                )}
            </div>
        </PageContainer>
    );
};

export default VendorDashboard;
