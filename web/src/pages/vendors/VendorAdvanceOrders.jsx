import { useCallback, useEffect, useMemo, useState } from 'react';

import { advanceOrdersApi } from '../../api/advanceOrders.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useRealTimeEvents } from '../../realtime/useRealTimeEvents.js';
import { fullN, prettyDate } from '../../utils/numberFormat.js';
import {
    AppButton,
    AppDataTable,
    PageContainer,
} from '../../components/shared/index.js';
import { IconEye, IconGem } from '../../components/ui/Icons.jsx';
import { AdvanceOrderDrawer, StagePill } from '../orders/AdvanceOrderDrawer.jsx';

import '../../styles/advance-orders.css';

const TABS = [
    { value: 'confirm', label: 'New Orders', countKey: 'to_confirm' },
    { value: 'dispatch', label: 'Ready to Dispatch', countKey: 'to_dispatch' },
    { value: 'history', label: 'History' },
];

const LIVE_EVENTS = [
    'fulfilment.sent_to_vendor',
    'fulfilment.confirmed_by_vendor',
    'fulfilment.rejected_by_vendor',
    'fulfilment.dispatched',
    'fulfilment.cancelled',
    'fulfilment.reassigned',
];

const CATEGORY_LABELS = {
    pjws: 'PJWS Jewellery',
    antique: 'PJWS Jewellery',
    gold_plain: 'Gold Plain',
    diamond: 'Diamond',
};

const orderNumber = (row) => row.order_no || row.order_id || '—';
const rowKey = (row) => row.id || `${row.fy_year}-${row.branch_code}-${row.order_id || row.order_no}`;
const productName = (row) => row.product || row.product_name || row.source_product_name || 'Unnamed product';
const categoryLabel = (value) => CATEGORY_LABELS[value] || value || 'Not specified';

const specificationSummary = (row) => {
    const specs = row.specifications || {};
    const category = row.category || specs.category;
    if (category === 'diamond') {
        return [specs.goldCarat, specs.diamondColor, specs.clarity, specs.goldColor].filter(Boolean).join(' · ') || 'Diamond brief';
    }
    if (category === 'pjws' || category === 'antique') {
        return specs.grossWeightMin != null && specs.grossWeightMax != null
            ? `Gross ${fullN(specs.grossWeightMin)}–${fullN(specs.grossWeightMax)} g`
            : 'PJWS brief';
    }
    if (category === 'gold_plain') {
        return specs.netWeightMin != null && specs.netWeightMax != null
            ? `Net ${fullN(specs.netWeightMin)}–${fullN(specs.netWeightMax)} g`
            : 'Gold Plain brief';
    }
    return row.total_order_wt ? `${fullN(row.total_order_wt)} g` : 'Specifications in order';
};

const useReferencePhotos = (rows) => {
    const [urls, setUrls] = useState({});
    const ids = useMemo(
        () => [...new Set(rows.map((row) => row.reference_photo_id).filter(Boolean))],
        [rows],
    );
    const key = ids.join(',');

    useEffect(() => {
        if (!ids.length) {
            setUrls({});
            return undefined;
        }
        let active = true;
        const created = [];
        Promise.all(ids.map(async (id) => {
            try {
                return [id, await advanceOrdersApi.fulfilmentPhotoUrl(id)];
            } catch {
                return null;
            }
        })).then((pairs) => {
            if (!active) {
                pairs.forEach((pair) => pair?.[1] && URL.revokeObjectURL(pair[1]));
                return;
            }
            const next = {};
            pairs.forEach((pair) => {
                if (!pair) return;
                next[pair[0]] = pair[1];
                created.push(pair[1]);
            });
            setUrls(next);
        });
        return () => {
            active = false;
            created.forEach((url) => URL.revokeObjectURL(url));
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);

    return (row) => urls[row.reference_photo_id] || null;
};

const VendorOrderIdentity = ({ row, photoUrl }) => (
    <div className="aox-order-cell">
        <span className="aox-order-thumb">
            {photoUrl
                ? <img src={photoUrl} alt={`Reference for order ${orderNumber(row)}`} loading="lazy" />
                : <span className="aox-order-thumb__empty" aria-label="No reference photo"><IconGem size={16} /></span>}
        </span>
        <span>
            <strong>#{orderNumber(row)}</strong>
            <small>{row.branch_code || '—'}</small>
        </span>
    </div>
);

const VendorProductCell = ({ row }) => (
    <div className="aox-product-cell">
        <strong title={productName(row)}>{productName(row)}</strong>
        <span>{categoryLabel(row.category || row.specifications?.category)}</span>
    </div>
);

export const VendorAdvanceOrders = () => {
    usePageHeaderSet({
        label: 'Vendor',
        title: 'Advance Orders',
        tag: 'Review new order briefs, confirm them, and record dispatch.',
    });

    const { user } = useAuth();
    const [tab, setTab] = useState('confirm');
    const [drawerOrder, setDrawerOrder] = useState(null);
    const listStatus = tab === 'history' ? 'history' : 'active';

    const listQ = useApiQuery(
        ['vendor-advance-orders', listStatus],
        () => advanceOrdersApi.vendorList(listStatus),
        { staleTime: 0, refetchInterval: 60_000, placeholderData: (previous) => previous },
    );
    const countsQ = useApiQuery(
        ['vendor-advance-orders', 'counts'],
        () => advanceOrdersApi.vendorCounts(),
        { staleTime: 0, refetchInterval: 60_000, placeholderData: (previous) => previous },
    );

    const refresh = useCallback(() => {
        listQ.refetch();
        countsQ.refetch();
    }, [listQ.refetch, countsQ.refetch]);
    useRealTimeEvents(LIVE_EVENTS, refresh);

    const sourceRows = listQ.data || [];
    const rows = tab === 'confirm'
        ? sourceRows.filter((row) => row.stage === 'sent_to_vendor')
        : tab === 'dispatch'
            ? sourceRows.filter((row) => row.stage === 'confirmed_by_vendor')
            : sourceRows;
    const getPhotoUrl = useReferencePhotos(rows);

    const columns = useMemo(() => [
        {
            key: 'order',
            header: 'ORDER',
            render: (row) => <VendorOrderIdentity row={row} photoUrl={getPhotoUrl(row)} />,
        },
        { key: 'product', header: 'PRODUCT / CATEGORY', render: (row) => <VendorProductCell row={row} /> },
        { key: 'specifications', header: 'SPECIFICATIONS', render: (row) => <span title={specificationSummary(row)}>{specificationSummary(row)}</span> },
        {
            key: 'sent',
            header: 'SENT',
            render: (row) => (
                <div className="aox-stack-cell">
                    <strong>{row.sent_at ? prettyDate(String(row.sent_at).slice(0, 10)) : '—'}</strong>
                    <span>{row.delivery_date ? `Deliver by ${prettyDate(String(row.delivery_date).slice(0, 10))}` : 'No delivery date'}</span>
                </div>
            ),
        },
        { key: 'stage', header: 'STAGE', render: (row) => <StagePill stage={row.stage} /> },
    ], [getPhotoUrl]);

    const mobileCard = useCallback((row) => ({
        title: <VendorOrderIdentity row={row} photoUrl={getPhotoUrl(row)} />,
        meta: <StagePill stage={row.stage} />,
        fields: [
            { key: 'product', label: 'PRODUCT', value: <VendorProductCell row={row} /> },
            { key: 'specs', label: 'SPECIFICATIONS', value: specificationSummary(row) },
            { key: 'sent', label: 'SENT', value: row.sent_at ? prettyDate(String(row.sent_at).slice(0, 10)) : '—' },
            { key: 'photos', label: 'PHOTOS', value: fullN(row.photo_count || 0) },
        ],
    }), [getPhotoUrl]);

    const counts = countsQ.data || {};
    const currentTabLabel = TABS.find((item) => item.value === tab)?.label;

    return (
        <PageContainer className="aox aox-command-page aox-vendor-page">
            <nav className="aox-queue-tabs aox-vendor-tabs" role="tablist" aria-label="Vendor advance order queues">
                {TABS.map((item) => (
                    <AppButton
                        key={item.value}
                        variant="secondary"
                        size="sm"
                        className={tab === item.value ? 'is-active' : ''}
                        role="tab"
                        aria-selected={tab === item.value}
                        onClick={() => setTab(item.value)}
                    >
                        <span>{item.label}</span>
                        {item.countKey && <span className="aox-queue-count">{fullN(counts[item.countKey] || 0)}</span>}
                    </AppButton>
                ))}
            </nav>

            <section className="aox-command-region" aria-label={currentTabLabel}>
                <div className="aox-region-heading">
                    <div>
                        <h2>{currentTabLabel}</h2>
                        <p>{listQ.data ? `${fullN(rows.length)} order${rows.length === 1 ? '' : 's'}` : 'Loading orders'}</p>
                    </div>
                    {listQ.isFetching && listQ.data && <span className="aox-refresh-state" role="status">Refreshing</span>}
                </div>
                <AppDataTable
                    className="aox-command-table aox-vendor-table"
                    caption="Vendor advance orders"
                    columns={columns}
                    rows={rows}
                    loading={listQ.loading}
                    refreshing={listQ.isFetching && Boolean(listQ.data)}
                    error={listQ.error}
                    onRetry={() => listQ.refetch()}
                    getRowId={rowKey}
                    emptyTitle={tab === 'history' ? 'No order history yet' : 'No orders need this action'}
                    emptyMessage={tab === 'history'
                        ? 'Confirmed, rejected, and dispatched orders will appear here.'
                        : 'New assignments will appear here as soon as they are sent.'}
                    mobileCard={mobileCard}
                    actions={(row) => (
                        <AppButton
                            variant="secondary"
                            size="sm"
                            icon={<IconEye size={13} />}
                            onClick={() => setDrawerOrder(row)}
                            aria-label={`Open order ${orderNumber(row)}`}
                        >
                            Review
                        </AppButton>
                    )}
                />
            </section>

            {drawerOrder && (
                <AdvanceOrderDrawer
                    order={drawerOrder}
                    user={user}
                    onClose={() => setDrawerOrder(null)}
                    onChanged={refresh}
                />
            )}
        </PageContainer>
    );
};

export default VendorAdvanceOrders;
