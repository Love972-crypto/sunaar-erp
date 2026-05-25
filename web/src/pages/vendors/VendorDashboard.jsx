import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { vendorProductApi } from '../../api/vendorProduct.api.js';
import { vendorOrderApi } from '../../api/vendorOrder.api.js';
import { AppButton, EntityEmptyState, PageContainer, ResponsiveGrid } from '../../components/shared/index.js';
import {
    IconArrowR,
    IconBox,
    IconCheck,
    IconClock,
    IconPlus,
    IconRefresh,
    IconX,
} from '../../components/ui/Icons.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { compactN, fullN } from '../../utils/numberFormat.js';

/* Approval gate is removed — vendors publish directly. Only Draft /
   Available / Ordered show up in real data now. submitted / under_review
   / rejected statuses are kept in DB enum for back-compat but never
   produced by the live "Publish" flow. */
const PRODUCT_STATUS_KEYS = ['draft', 'approved', 'ordered'];

const EMPTY_PRODUCT_COUNTS = {
    total: 0,
    draft: 0,
    approved: 0,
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

const PRODUCT_STATUS_ROWS = [
    { key: 'draft',    label: 'Drafts',    tone: 'slate' },
    { key: 'approved', label: 'Available', tone: 'green' },
    { key: 'ordered',  label: 'Ordered',   tone: 'ink' },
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

const getProductCounts = async () => {
    const [all, ...byStatus] = await Promise.all([
        vendorProductApi.listMine({ perPage: 1 }),
        ...PRODUCT_STATUS_KEYS.map((status) => vendorProductApi.listMine({ status, perPage: 1 })),
    ]);
    const next = { ...EMPTY_PRODUCT_COUNTS, total: Number(all.pagination?.total || 0) };
    PRODUCT_STATUS_KEYS.forEach((key, index) => {
        next[key] = Number(byStatus[index].pagination?.total || 0);
    });
    return next;
};

const StatValue = ({ busy, value }) => (
    <span className={busy ? 'vd-skeleton vd-skeleton--value' : ''} title={countTitle(value)}>
        {busy ? '' : countText(value)}
    </span>
);

const VendorMetricCard = ({ busy, icon, label, value, meta, tone = 'slate' }) => (
    <article className="vd-kpi-card" data-tone={tone} aria-busy={busy || undefined}>
        <span className="vd-kpi-card__icon" aria-hidden>{icon}</span>
        <div className="vd-kpi-card__body">
            <span className="vd-kpi-card__label">{label}</span>
            <strong className="vd-kpi-card__value">
                <StatValue busy={busy} value={value} />
            </strong>
            <span className={busy ? 'vd-skeleton vd-skeleton--line' : 'vd-kpi-card__meta'}>
                {busy ? '' : meta}
            </span>
        </div>
    </article>
);

const StatusRow = ({ busy, row, total, value }) => {
    const safeTotal = Math.max(Number(total || 0), 1);
    return (
        <div className="vd-status-row" data-tone={row.tone}>
            <div className="vd-status-row__head">
                <span>{row.label}</span>
                <strong title={countTitle(value)}>{busy ? '' : countText(value)}</strong>
            </div>
            <progress
                className="vd-status-row__meter"
                max={safeTotal}
                value={busy ? 0 : Number(value || 0)}
                aria-label={`${row.label} products`}
            />
        </div>
    );
};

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
    const [busy, setBusy] = useState(true);
    const [loadError, setLoadError] = useState('');

    const loadDashboard = async (isAlive = () => true) => {
        setBusy(true);
        setLoadError('');
        const [productResult, orderResult] = await Promise.allSettled([
            getProductCounts(),
            vendorOrderApi.statsMine(),
        ]);

        if (!isAlive()) return;

        if (productResult.status === 'fulfilled') {
            setCounts(productResult.value);
        }
        if (orderResult.status === 'fulfilled') {
            setOrderStats(normalizeOrderStats(orderResult.value));
        }

        const failed = [productResult, orderResult].find((item) => item.status === 'rejected');
        if (failed) {
            const message = getApiErrorMessage(failed.reason, 'Could not load vendor dashboard.');
            setLoadError(message);
            toast.error(message);
        }
        setBusy(false);
    };

    useEffect(() => {
        let alive = true;
        loadDashboard(() => alive);
        return () => {
            alive = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const orderCounts = orderStats.counts || {};
    const newOrders = Number(orderCounts.sent_to_vendor || 0);
    const inProgressOrders = Number(orderCounts.confirmed_by_vendor || 0);
    const completedOrders = Number(orderCounts.completed || 0);
    const hasAnyData = Number(counts.total || 0) + Number(orderStats.total || 0) > 0;

    const metrics = [
        {
            label: 'Catalog',
            value: counts.total,
            meta: `${fullN(counts.approved)} available`,
            tone: 'slate',
            icon: <IconBox size={16} />,
        },
        {
            label: 'Ready for orders',
            value: counts.approved,
            meta: `${fullN(counts.draft)} draft${counts.draft === 1 ? '' : 's'}`,
            tone: 'green',
            icon: <IconCheck size={16} />,
        },
        {
            label: 'Drafts (private)',
            value: counts.draft,
            meta: counts.draft > 0 ? 'Publish to make orderable' : 'No drafts',
            tone: counts.draft > 0 ? 'amber' : 'slate',
            icon: <IconClock size={16} />,
        },
        {
            label: 'New orders',
            value: newOrders,
            meta: `${fullN(inProgressOrders)} in progress`,
            tone: newOrders > 0 ? 'blue' : 'slate',
            icon: <IconBox size={16} />,
        },
    ];

    const insight = useMemo(() => {
        if (newOrders > 0) {
            return {
                tone: 'blue',
                title: 'Orders need response',
                text: `${fullN(newOrders)} showroom orders are waiting for confirmation.`,
            };
        }
        if (counts.draft > 0) {
            return {
                tone: 'amber',
                title: 'Drafts are waiting',
                text: `${fullN(counts.draft)} drafts are private until you publish them.`,
            };
        }
        if (!hasAnyData) {
            return {
                tone: 'slate',
                title: 'Start your catalog',
                text: 'Add product details once, then keep stock updated from My Products.',
            };
        }
        return {
            tone: 'green',
            title: 'Catalog is ready',
            text: `${fullN(counts.approved)} products are available and ${fullN(completedOrders)} orders are completed.`,
        };
    }, [completedOrders, counts.approved, counts.draft, hasAnyData, newOrders]);

    return (
        <PageContainer as="div" className="vendor-dashboard-page">
            <div className="vendor-dashboard">
                <section className="vd-overview-card" aria-labelledby="vendor-dashboard-title">
                    <div className="vd-overview-card__head">
                        <div className="vd-title-block">
                            <span className="vd-kicker">Vendor workspace</span>
                            <h2 id="vendor-dashboard-title">Product and order overview</h2>
                            <p>Current catalog status, showroom orders, and next actions.</p>
                        </div>
                        <div className="vd-heading-actions">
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

                    <ResponsiveGrid mobile={1} tablet={2} desktop={4} className="vd-kpi-grid">
                        {metrics.map((metric) => (
                            <VendorMetricCard
                                key={metric.label}
                                busy={busy}
                                icon={metric.icon}
                                label={metric.label}
                                value={metric.value}
                                meta={metric.meta}
                                tone={metric.tone}
                            />
                        ))}
                    </ResponsiveGrid>
                </section>

                <div className="vd-dashboard-split">
                    <section className="vd-panel" aria-labelledby="vendor-status-title">
                        <div className="vd-panel__head">
                            <div>
                                <span className="vd-kicker">Catalog pipeline</span>
                                <h2 id="vendor-status-title">Product status</h2>
                            </div>
                            <span className="vd-total-chip" title={countTitle(counts.total)}>
                                {busy ? 'Loading' : `${countText(counts.total)} total`}
                            </span>
                        </div>
                        <div className="vd-status-list">
                            {PRODUCT_STATUS_ROWS.map((row) => (
                                <StatusRow
                                    key={row.key}
                                    busy={busy}
                                    row={row}
                                    total={counts.total}
                                    value={counts[row.key]}
                                />
                            ))}
                        </div>
                    </section>

                    <aside className="vd-panel vd-insight-card" data-tone={insight.tone} aria-label="Recommended next action">
                        <div className="vd-panel__head">
                            <div>
                                <span className="vd-kicker">Next action</span>
                                <h2>{busy ? 'Checking workspace' : insight.title}</h2>
                            </div>
                            <span className="vd-insight-card__mark" aria-hidden>
                                {insight.tone === 'rose' ? <IconX size={14} /> : <IconArrowR size={14} />}
                            </span>
                        </div>
                        <p className={busy ? 'vd-skeleton vd-skeleton--copy' : ''}>
                            {busy ? '' : insight.text}
                        </p>
                        <div className="vd-order-mini">
                            <span>
                                <strong title={countTitle(orderStats.total)}>{busy ? '-' : countText(orderStats.total)}</strong>
                                orders
                            </span>
                            <span>
                                <strong title={countTitle(completedOrders)}>{busy ? '-' : countText(completedOrders)}</strong>
                                completed
                            </span>
                        </div>
                    </aside>
                </div>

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
