/* ───────────────────────────────────────────────────────────────────────
   Vendor Dashboard — vendor-side workspace landing.

   .vnx redesign: shared KpiCard strip (catalog / approved / drafts /
   pending / rejected / orders / activity) with SSE pulse, insight cards
   for the clear next steps, status-mix SectionCard (locked status tones)
   and a recent-activity SectionCard. Owner decision OQ-18: sections load
   independently. The toolbar renders at once, each KpiCard shows its own
   skeleton (KpiCard loading) until its query answers, and each SectionCard
   carries its own loading, error and empty state; there is no page loader.

   Every figure is its own query and stays NULL until that query succeeds.
   A failed read renders "—" and an error with Retry — never 0, never "No
   rejections recently", never a silently empty activity feed (AGENTS
   rule 28: missing is not zero).
   ─────────────────────────────────────────────────────────────────── */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import toast from 'react-hot-toast';

import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { vendorProductApi } from '../../api/vendorProduct.api.js';
import { vendorOrderApi } from '../../api/vendorOrder.api.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import {
    AppButton, KpiCard, SectionCard,
} from '../../components/shared/index.js';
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
import { compactN, fullN } from '../../utils/numberFormat.js';

import '../../styles/vendors-pages.css';

/* Approval workflow — vendors Submit → staff Approve. We surface all
   four pipeline states (draft / submitted / approved / rejected) and
   keep `ordered` so the totals stay accurate. */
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

/* Status segments for the stacked mix bar. The tones are class modifiers on
   semantic tokens (draft faint · submitted info · approved success ·
   rejected danger · ordered accent) so the bar, the legend and the rest of
   the app move together. */
const STATUS_SEGMENTS = [
    { key: 'draft',     label: 'Draft' },
    { key: 'submitted', label: 'Submitted' },
    { key: 'approved',  label: 'Approved' },
    { key: 'rejected',  label: 'Rejected' },
    { key: 'ordered',   label: 'Ordered' },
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

/* A figure that has not loaded is "—" with a spoken reason, never 0. */
const NOT_AVAILABLE = 'Not available';
const kpiValue = (value) => (value == null ? '—' : countText(value));
const kpiTitle = (value) => (value == null ? NOT_AVAILABLE : countTitle(value));

/* One call → all status counts. listMine returns `counts` with every key
   we care about. We don't bother with a separate `total` query — the
   pagination total covers the "Catalog" tile. */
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

/* The last 8 rejections, for the reasons shown on the dashboard. Errors are
   NOT swallowed: the caller renders "Reasons unavailable" instead of
   claiming there is nothing to fix. */
const REJECTED_SAMPLE = 8;
const getRejectedSample = async () => {
    const res = await vendorProductApi.listMine({ status: 'rejected', perPage: REJECTED_SAMPLE });
    return Array.isArray(res?.data) ? res.data : [];
};

/* The most recent products (any status), for the tiny activity feed. The
   sample is a ceiling, and the tile says so. */
const ACTIVITY_SAMPLE = 12;
const getRecentActivity = async () => {
    const res = await vendorProductApi.listMine({ perPage: ACTIVITY_SAMPLE });
    return Array.isArray(res?.data) ? res.data : [];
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
    return new Date(then).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' });
};

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

/* Count rows updated within the trailing 7-day window. The input is the
   12-row sample, so the result is capped at 12 — the tile renders "12+"
   when every sampled row is inside the window rather than claiming the
   catalog saw exactly 12 updates. */
const countRecentActivity = (rows) => {
    if (!Array.isArray(rows)) return 0;
    const cutoff = Date.now() - SEVEN_DAYS_MS;
    return rows.reduce((acc, r) => {
        const ts = new Date(r.updated_at || r.created_at || 0).getTime();
        return Number.isFinite(ts) && ts >= cutoff ? acc + 1 : acc;
    }, 0);
};

/* ─── Stacked status mix bar — locked tones, hover tooltip with exact
       counts. ─── */
const StatusMixBar = ({ counts }) => {
    const segments = STATUS_SEGMENTS.map((s) => ({ ...s, value: Number(counts[s.key] || 0) }));
    const total = segments.reduce((acc, s) => acc + s.value, 0);
    if (total === 0) {
        return <div className="vnx-empty">No products yet.</div>;
    }
    const tooltip = segments.map((s) => `${s.label}: ${s.value}`).join('\n');
    return (
        <div className="vnx-mixbar" title={tooltip}>
            {segments.map((s) => {
                if (s.value === 0) return null;
                const pct = (s.value / total) * 100;
                return (
                    <motion.span
                        key={s.key}
                        layout
                        className={`vnx-mixbar__seg vnx-mixbar__seg--${s.key}`}
                        initial={{ width: 0 }}
                        animate={{ width: `${pct}%` }}
                        transition={{ duration: 0.4, ease: [0.32, 0.72, 0, 1] }}
                        title={`${s.label}: ${s.value}`}
                    />
                );
            })}
        </div>
    );
};

const StatusMixLegend = ({ counts }) => (
    <div className="vnx-mixlegend">
        {STATUS_SEGMENTS.map((s) => {
            const v = Number(counts[s.key] || 0);
            return (
                <span key={s.key} className="vnx-mixlegend__item">
                    <span className={`vnx-mixlegend__dot vnx-mixlegend__dot--${s.key}`} />
                    {s.label}
                    <strong title={countTitle(v)}>{countText(v)}</strong>
                </span>
            );
        })}
    </div>
);

/* ─── Action-oriented insight card. Shown when the vendor has a clear
       next step (drafts to submit, rejections to review, new orders). ─── */
const InsightCard = ({ tone = 'info', Icon, title, text, ctaLabel, onCta }) => (
    <motion.article
        layout
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.22, ease: [0.32, 0.72, 0, 1] }}
        className={`vnx-insight vnx-insight--${tone}`}
    >
        <span className="vnx-insight__icon" aria-hidden>
            <Icon size={18} />
        </span>
        <div className="vnx-insight__copy">
            <div className="vnx-insight__title">{title}</div>
            <div className="vnx-insight__text">{text}</div>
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

    /* Pulse map: cardKey -> number that bumps on relevant live event to
       trigger a brief CSS keyframe. */
    const [pulseMap, setPulseMap] = useState({});

    /* Four independent reads (owner decision OQ-18: sections load and fail
       independently). Each keeps its own error so one dead endpoint cannot
       turn the rest of the dashboard into zeros. */
    const countsQ   = useApiQuery(['vendors', 'product-counts'], getProductCounts);
    const statsQ    = useApiQuery(['vendors', 'order-stats', { mine: true }], () => vendorOrderApi.statsMine());
    const rejectedQ = useApiQuery(['vendors', 'rejected-sample'], getRejectedSample);
    const activityQ = useApiQuery(['vendors', 'recent-activity'], getRecentActivity);
    const queries = [countsQ, statsQ, rejectedQ, activityQ];

    const counts         = countsQ.data;
    const orderStats     = statsQ.data ? normalizeOrderStats(statsQ.data) : null;
    const rejectedSample = rejectedQ.data;
    const recentActivity = activityQ.data;
    const busy = queries.some((q) => q.isFetching);
    /* ready = the two headline reads have settled either way. A failed read
       settles too, so the page renders "—" tiles under the error banner
       instead of holding the loader forever (RULEBOOK §5). */
    const ready = !countsQ.loading && !statsQ.loading;
    const loadError = queries.map((q) => q.error).find(Boolean) || '';

    /* loadDashboard() — kept as the name the SSE handler + Retry button use;
       refetches all four queries. */
    const loadDashboard = () => Promise.all(queries.map((q) => q.refetch()));

    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (loadError) toast.error(loadError); }, [loadError]);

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

        loadDashboard();

        const pulseKey = (event.type.includes('approved') ? 'approved'
            : event.type.includes('rejected')  ? 'rejected'
            : event.type.includes('submitted') ? 'submitted'
            : 'pending');
        setPulseMap((m) => ({ ...m, [pulseKey]: (m[pulseKey] || 0) + 1, activity: (m.activity || 0) + 1 }));
    });

    const orderCounts = orderStats?.counts || null;
    const newOrders = orderCounts ? Number(orderCounts.sent_to_vendor || 0) : null;
    const inProgressOrders = orderCounts ? Number(orderCounts.confirmed_by_vendor || 0) : null;
    const completedOrders = orderCounts ? Number(orderCounts.completed || 0) : null;
    const hasAnyData = counts && orderStats
        ? Number(counts.total || 0) + Number(orderStats.total || 0) > 0
        : null;

    /* Activity KPI — updates inside the trailing 7-day window, counted from
       the 12-row sample. Saturation renders "12+", never a flat 12. */
    const activity7d = recentActivity ? countRecentActivity(recentActivity) : null;
    const activitySaturated = Boolean(
        recentActivity && recentActivity.length >= ACTIVITY_SAMPLE && activity7d === recentActivity.length,
    );
    const activityValue = activity7d == null
        ? '—'
        : activitySaturated ? `${ACTIVITY_SAMPLE}+` : countText(activity7d);

    /* Auto-clear pulse keys after a moment so the highlight fades. */
    useEffect(() => {
        if (!Object.keys(pulseMap).length) return undefined;
        const t = setTimeout(() => setPulseMap({}), 1400);
        return () => clearTimeout(t);
    }, [pulseMap]);

    const pulsing = (key) => Boolean(pulseMap[key]);

    /* Top 2 rejection reasons — collapse the sample into reason frequency. */
    const topRejectionReasons = useMemo(() => {
        if (!rejectedSample?.length) return [];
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
                action: ACTIVITY_LABEL[row.status] || 'updated',
                ts: row.updated_at || row.created_at,
            }));
    }, [recentActivity]);

    /* The rejected tile's sub-line. A failed sample says so; it never reads
       as "nothing to fix". */
    const rejectedSub = rejectedQ.error
        ? 'Reasons unavailable'
        : topRejectionReasons.length
            ? `Top reason (last ${REJECTED_SAMPLE} rejections): ${topRejectionReasons[0].n}× ${topRejectionReasons[0].reason}`
            : counts == null
                ? NOT_AVAILABLE
                : counts.rejected > 0
                    ? 'Open My Products → Rejected to see reasons'
                    : 'Nothing rejected right now';

    /* Insight cards — show only when relevant. Each one drives the vendor
       toward a clear next action. Multiple may be active at once. */
    const insights = useMemo(() => {
        const list = [];
        if (!counts) return list;
        if (counts.draft > 0 && counts.submitted === 0) {
            list.push({
                key: 'drafts',
                tone: 'warning',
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
                tone: 'danger',
                Icon: IconShield,
                title: `${fullN(counts.rejected)} product${counts.rejected === 1 ? '' : 's'} need${counts.rejected === 1 ? 's' : ''} fixing`,
                text: rejectedQ.error
                    ? 'Open the rejected list to see the staff feedback and resubmit.'
                    : topRejectionReasons.length
                        ? `Top reason: ${topRejectionReasons[0].reason}`
                        : 'Open the rejected list to see the staff feedback and resubmit.',
                ctaLabel: 'Fix rejections',
                onCta: () => navigate('/vendor/products?tab=rejected'),
            });
        }
        if (newOrders > 0) {
            list.push({
                key: 'orders',
                tone: 'info',
                Icon: IconLayers,
                title: `${fullN(newOrders)} new order${newOrders === 1 ? '' : 's'} waiting`,
                text: 'Confirm them so the showroom team can plan the shipment.',
                ctaLabel: 'Open orders',
                onCta: () => navigate('/vendor/orders'),
            });
        }
        return list;
    }, [counts, newOrders, rejectedQ.error, topRejectionReasons, navigate]);

    const pipelineTotal = counts
        ? counts.draft + counts.submitted + counts.approved + counts.rejected + counts.ordered
        : null;

    return (
        <div className="page vnx">
            {loadError && (
                <div className="vnx-banner vnx-banner--danger" role="alert">
                    <span className="vnx-banner__icon" aria-hidden>
                        <IconShield size={16} />
                    </span>
                    <span className="vnx-banner__body">
                        <span className="vnx-banner__title">Dashboard could not refresh</span>
                        <span className="vnx-banner__sub">{loadError}</span>
                    </span>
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

            {/* No page loader (OQ-18): the layout renders at once and each
                figure and section shows its own skeleton until it arrives. */}
            <>
            {/* Quick-add toolbar row */}
            <div className="vnx-toolbar">
                <div className="vnx-meta">
                    <span>Product and order overview — <strong>live</strong> via real-time events.</span>
                </div>
                <div className="vnx-toolbar__end">
                    <AppButton
                        variant="primary"
                        size="sm"
                        icon={<IconPlus size={13} />}
                        onClick={() => navigate('/vendor/products')}
                    >
                        Add Product
                    </AppButton>
                </div>
            </div>

            {/* KPI strip — shared KpiCard, SSE pulse via .vnx-pulse. */}
            <div className="vnx-kpis">
                <KpiCard
                    accent="indigo"
                    icon={<IconBox size={16} />}
                    label="Catalog total"
                    loading={countsQ.loading}
                    value={kpiValue(counts?.total)}
                    title={kpiTitle(counts?.total)}
                    sub={counts
                        ? `${fullN(counts.approved)} live · ${fullN(counts.draft + counts.submitted + counts.rejected)} in pipeline`
                        : NOT_AVAILABLE}
                />
                <KpiCard
                    accent="emerald"
                    icon={<IconCheck size={16} />}
                    label="Approved (catalog-ready)"
                    loading={countsQ.loading}
                    value={kpiValue(counts?.approved)}
                    title={kpiTitle(counts?.approved)}
                    sub={counts ? 'Live in the company catalog for ordering' : NOT_AVAILABLE}
                    className={pulsing('approved') ? 'vnx-pulse' : ''}
                />
                <KpiCard
                    accent="amber"
                    icon={<IconReports size={16} />}
                    label="Drafts (private)"
                    loading={countsQ.loading}
                    value={kpiValue(counts?.draft)}
                    title={kpiTitle(counts?.draft)}
                    sub={counts
                        ? (counts.draft > 0 ? 'Submit when ready — staff will review' : 'No drafts waiting')
                        : NOT_AVAILABLE}
                />
                <KpiCard
                    accent="blue"
                    icon={<IconClock size={16} />}
                    label="Pending approval"
                    loading={countsQ.loading}
                    value={kpiValue(counts?.submitted)}
                    title={kpiTitle(counts?.submitted)}
                    sub={counts
                        ? (counts.submitted > 0 ? 'Inventory will review shortly' : 'Nothing queued')
                        : NOT_AVAILABLE}
                    className={(pulsing('submitted') || pulsing('pending')) ? 'vnx-pulse' : ''}
                />
                <KpiCard
                    accent="rose"
                    icon={<IconShield size={16} />}
                    label="Rejected — needs fixing"
                    loading={countsQ.loading}
                    value={kpiValue(counts?.rejected)}
                    title={kpiTitle(counts?.rejected)}
                    sub={rejectedSub}
                    className={pulsing('rejected') ? 'vnx-pulse' : ''}
                />
                <KpiCard
                    accent="violet"
                    icon={<IconLayers size={16} />}
                    label="New orders"
                    loading={statsQ.loading}
                    value={kpiValue(newOrders)}
                    title={kpiTitle(newOrders)}
                    sub={orderCounts
                        ? `${fullN(inProgressOrders)} confirmed · ${fullN(completedOrders)} completed`
                        : NOT_AVAILABLE}
                />
                <KpiCard
                    accent="cyan"
                    icon={<IconClock size={16} />}
                    label={`Updated in last 7 days (latest ${ACTIVITY_SAMPLE} shown)`}
                    loading={activityQ.loading}
                    value={activityValue}
                    title={activity7d == null
                        ? NOT_AVAILABLE
                        : activitySaturated
                            ? `At least ${ACTIVITY_SAMPLE} — every product in the sample was updated this week`
                            : countTitle(activity7d)}
                    sub={activityQ.error
                        ? 'Recent updates unavailable'
                        : `Counted from your ${ACTIVITY_SAMPLE} most recently changed products`}
                    className={pulsing('activity') ? 'vnx-pulse' : ''}
                />
            </div>

            {/* Insight cards — only render when there's a clear next step. */}
            {ready && insights.length > 0 && (
                <div className="vnx-insights">
                    <AnimatePresence initial={false}>
                        {insights.map((ins) => (
                            <InsightCard key={ins.key} {...ins} />
                        ))}
                    </AnimatePresence>
                </div>
            )}

            {/* Product status mix — stacked bar in locked tones. */}
            <SectionCard
                id="vnx-status-mix"
                title="Product Status Mix"
                sub={counts ? `${fullN(pipelineTotal)} products across the pipeline` : 'Pipeline count unavailable'}
                loading={countsQ.loading}
                error={countsQ.error}
                errorTitle="Product counts could not load"
                onRetry={() => countsQ.refetch()}
                retrying={countsQ.isFetching}
                backgroundError={countsQ.backgroundError}
                updatedAt={countsQ.updatedAt}
            >
                {counts && (
                    <>
                        <StatusMixBar counts={counts} />
                        <StatusMixLegend counts={counts} />
                    </>
                )}
            </SectionCard>

            {/* Activity feed — derived from listMine sorted by updated_at. A
                failed read shows the error and a Retry, not an absent card. */}
            <SectionCard
                id="vnx-recent-activity"
                title="Recent Product Activity"
                sub={`latest ${ACTIVITY_SAMPLE} changes across your catalog`}
                loading={activityQ.loading}
                error={activityQ.error}
                errorTitle="Recent activity could not load"
                onRetry={() => activityQ.refetch()}
                retrying={activityQ.isFetching}
                backgroundError={activityQ.backgroundError}
                updatedAt={activityQ.updatedAt}
                empty={Boolean(recentActivity && activityFeed.length === 0)}
                emptyTitle="No product activity yet"
                emptyMessage="Changes to your products will show here."
                right={(
                    <AppButton
                        variant="text"
                        size="sm"
                        iconRight={<IconArrowR size={13} />}
                        onClick={() => navigate('/vendor/products')}
                    >
                        Open My Products
                    </AppButton>
                )}
            >
                <ul className="vnx-actlist">
                    <AnimatePresence initial={false}>
                        {activityFeed.map((row) => (
                            <motion.li
                                key={row.id}
                                layout
                                initial={{ opacity: 0, y: 6 }}
                                animate={{ opacity: 1, y: 0 }}
                                exit={{ opacity: 0, x: 12, transition: { duration: 0.18 } }}
                                transition={{ duration: 0.22, ease: [0.32, 0.72, 0, 1] }}
                                className="vnx-actrow"
                                data-status={row.status}
                            >
                                <div className="vnx-actrow__main">
                                    <strong>{row.name}</strong>
                                    <span>{row.action}</span>
                                </div>
                                <div className="vnx-actrow__meta">
                                    <span className="vnx-actrow__tag">{row.tag}</span>
                                    <span title={row.ts}>{fmtRelative(row.ts)}</span>
                                </div>
                            </motion.li>
                        ))}
                    </AnimatePresence>
                </ul>
            </SectionCard>

            {!busy && !loadError && hasAnyData === false && (
                <div className="vnx-empty">
                    <strong>No vendor activity yet</strong>
                    Add your first product to start building the showroom catalog.
                    <div className="vnx-empty__action">
                        <AppButton
                            variant="secondary"
                            size="sm"
                            icon={<IconPlus size={13} />}
                            onClick={() => navigate('/vendor/products')}
                        >
                            Add Product
                        </AppButton>
                    </div>
                </div>
            )}
            </>
        </div>
    );
};

export default VendorDashboard;
