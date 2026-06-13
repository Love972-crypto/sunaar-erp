/* ───────────────────────────────────────────────────────────────────────
   Vendor Dashboard — vendor-side workspace landing.

   .vnx redesign: shared KpiCard strip (catalog / approved / drafts /
   pending / rejected / orders / activity) with SSE pulse, insight cards
   for the clear next steps, status-mix SectionCard (locked status tones)
   and a recent-activity SectionCard. ONE BrandLoader gated on the first
   data arrival. All data wiring, live events and pulse logic unchanged.
   ─────────────────────────────────────────────────────────────────── */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import toast from 'react-hot-toast';

import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { vendorProductApi } from '../../api/vendorProduct.api.js';
import { vendorOrderApi } from '../../api/vendorOrder.api.js';
import {
    AppButton, BrandLoader, KpiCard, SectionCard,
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
import { getApiErrorMessage } from '../../utils/errorText.js';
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

/* Status segments for the stacked mix bar — locked product-status tones:
   draft slate · submitted indigo · approved emerald · rejected rose ·
   ordered violet (RULEBOOK status discipline). */
const STATUS_SEGMENTS = [
    { key: 'draft',     label: 'Draft',     color: '#94a3b8' },
    { key: 'submitted', label: 'Submitted', color: '#6366f1' },
    { key: 'approved',  label: 'Approved',  color: '#10b981' },
    { key: 'rejected',  label: 'Rejected',  color: '#f43f5e' },
    { key: 'ordered',   label: 'Ordered',   color: '#8b5cf6' },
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
                        className="vnx-mixbar__seg"
                        initial={{ width: 0 }}
                        animate={{ width: `${pct}%` }}
                        transition={{ duration: 0.4, ease: [0.32, 0.72, 0, 1] }}
                        style={{ background: s.color }}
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
                    <span className="vnx-mixlegend__dot" style={{ background: s.color }} />
                    {s.label}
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
        className="vnx-insight"
        style={{ '--ins': accent }}
    >
        <span className="vnx-insight__icon" aria-hidden>
            <Icon size={18} />
        </span>
        <div style={{ minWidth: 0 }}>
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

    const [counts, setCounts] = useState(EMPTY_PRODUCT_COUNTS);
    const [orderStats, setOrderStats] = useState(EMPTY_ORDER_STATS);
    const [rejectedSample, setRejectedSample] = useState([]);
    const [recentActivity, setRecentActivity] = useState([]);
    const [busy, setBusy] = useState(true);
    /* ready flips true after the FIRST load settles — the single
       BrandLoader gates on it (counts start as zero-objects, so gating
       on data shape alone would flash 0-KPIs; RULEBOOK §5). */
    const [ready, setReady] = useState(false);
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
        setReady(true);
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
                action: ACTIVITY_LABEL[row.status] || 'updated',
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
                accent: '#f59e0b',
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
                accent: '#f43f5e',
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
                accent: '#6366f1',
                Icon: IconLayers,
                title: `${fullN(newOrders)} new order${newOrders === 1 ? '' : 's'} waiting`,
                text: 'Confirm them so the showroom team can plan the shipment.',
                ctaLabel: 'Open orders',
                onCta: () => navigate('/vendor/orders'),
            });
        }
        return list;
    }, [counts.draft, counts.submitted, counts.rejected, newOrders, topRejectionReasons, navigate]);

    const pipelineTotal = counts.draft + counts.submitted + counts.approved + counts.rejected + counts.ordered;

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

            {/* ONE Brand loader for the whole page on first load. */}
            {!ready ? (
                <BrandLoader label="Loading your workspace…" className="vnx-pageloader" />
            ) : (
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
                    value={countText(counts.total)}
                    title={countTitle(counts.total)}
                    sub={`${fullN(counts.approved)} live · ${fullN(counts.draft + counts.submitted + counts.rejected)} in pipeline`}
                />
                <KpiCard
                    accent="emerald"
                    icon={<IconCheck size={16} />}
                    label="Approved (catalog-ready)"
                    value={countText(counts.approved)}
                    title={countTitle(counts.approved)}
                    sub="Live in the company catalog for ordering"
                    className={pulsing('approved') ? 'vnx-pulse' : ''}
                />
                <KpiCard
                    accent="amber"
                    icon={<IconReports size={16} />}
                    label="Drafts (private)"
                    value={countText(counts.draft)}
                    title={countTitle(counts.draft)}
                    sub={counts.draft > 0 ? 'Submit when ready — staff will review' : 'No drafts waiting'}
                />
                <KpiCard
                    accent="blue"
                    icon={<IconClock size={16} />}
                    label="Pending approval"
                    value={countText(counts.submitted)}
                    title={countTitle(counts.submitted)}
                    sub={counts.submitted > 0 ? 'Inventory will review shortly' : 'Nothing queued'}
                    className={(pulsing('submitted') || pulsing('pending')) ? 'vnx-pulse' : ''}
                />
                <KpiCard
                    accent="rose"
                    icon={<IconShield size={16} />}
                    label="Recently rejected"
                    value={countText(counts.rejected)}
                    title={countTitle(counts.rejected)}
                    sub={topRejectionReasons.length
                        ? `${topRejectionReasons[0].n}× ${topRejectionReasons[0].reason}`
                        : counts.rejected > 0
                            ? 'Open My Products → Rejected to see reasons'
                            : 'No rejections recently'}
                    className={pulsing('rejected') ? 'vnx-pulse' : ''}
                />
                <KpiCard
                    accent="violet"
                    icon={<IconLayers size={16} />}
                    label="New orders"
                    value={countText(newOrders)}
                    title={countTitle(newOrders)}
                    sub={`${fullN(inProgressOrders)} confirmed · ${fullN(completedOrders)} completed`}
                />
                <KpiCard
                    accent="cyan"
                    icon={<IconClock size={16} />}
                    label="Activity (7d)"
                    value={countText(activity7d)}
                    title={countTitle(activity7d)}
                    sub="Updates on your products in the last 7 days"
                    className={pulsing('activity') ? 'vnx-pulse' : ''}
                />
            </div>

            {/* Insight cards — only render when there's a clear next step. */}
            {insights.length > 0 && (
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
                sub={`${fullN(pipelineTotal)} products across the pipeline`}
            >
                <StatusMixBar counts={counts} />
                <StatusMixLegend counts={counts} />
            </SectionCard>

            {/* Activity feed — derived from listMine sorted by updated_at. */}
            {activityFeed.length > 0 && (
                <SectionCard
                    id="vnx-recent-activity"
                    title="Recent Product Activity"
                    sub="latest changes across your catalog"
                    right={(
                        <button
                            type="button"
                            className="vnx-link"
                            onClick={() => navigate('/vendor/products')}
                        >
                            Open My Products →
                        </button>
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
            )}

            {!busy && !loadError && !hasAnyData && (
                <div className="vnx-empty">
                    <strong>No vendor activity yet</strong>
                    Add your first product to start building the showroom catalog.
                    <div style={{ marginTop: 10 }}>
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
            )}
        </div>
    );
};

export default VendorDashboard;
