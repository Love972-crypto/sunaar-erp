import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';

import { advanceOrdersApi } from '../../api/advanceOrders.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useRealTimeEvents } from '../../realtime/useRealTimeEvents.js';
import { fullN } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import {
    AppButton,
    AppDataTable,
    PageContainer,
} from '../../components/shared/index.js';
import {
    IconDownload,
    IconEye,
    IconImage,
    IconRefresh,
} from '../../components/ui/Icons.jsx';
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

const DATE_FORMATTER = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
});
const FILE_DATE_FORMATTER = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: 'Asia/Kolkata',
});
const EVENT_HEADER = {
    confirm: 'SENT / DELIVERY',
    dispatch: 'CONFIRMED / DELIVERY',
    history: 'LAST UPDATE',
};
const EVENT_LABEL = {
    confirm: 'SENT',
    dispatch: 'CONFIRMED',
    history: 'LAST UPDATE',
};

const orderNumber = (row) => row.order_no || row.order_id || '—';
const rowKey = (row) => row.id || `${row.fy_year}-${row.branch_code}-${row.order_id || row.order_no}`;
const productName = (row) => row.product || row.product_name || row.source_product_name || 'Unnamed product';
const categoryLabel = (value) => CATEGORY_LABELS[value] || value || 'Not specified';

const displayDate = (value) => {
    if (!value) return '—';
    const raw = String(value);
    const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    const parsed = dateOnly
        ? new Date(`${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}T00:00:00+05:30`)
        : new Date(raw);
    return Number.isNaN(parsed.getTime()) ? '—' : DATE_FORMATTER.format(parsed);
};

const deliveryLabel = (row) => (
    row.delivery_date ? `Deliver by ${displayDate(row.delivery_date)}` : 'No delivery date'
);

const eventMeta = (row, tab) => {
    if (tab === 'dispatch') {
        return {
            date: row.confirmed_at || row.sent_at,
            detail: deliveryLabel(row),
        };
    }
    if (tab === 'history') {
        const rejected = row.stage === 'rejected_by_vendor';
        return {
            date: rejected ? row.rejected_at : (row.dispatched_at || row.confirmed_at || row.sent_at),
            detail: rejected ? 'Rejection recorded' : 'Dispatch recorded',
        };
    }
    return {
        date: row.sent_at,
        detail: deliveryLabel(row),
    };
};

const saveBlob = (blob, filename) => {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
};

const fileDateStamp = () => {
    const parts = Object.fromEntries(
        FILE_DATE_FORMATTER.formatToParts(new Date())
            .filter(({ type }) => type !== 'literal')
            .map(({ type, value }) => [type, value]),
    );
    return `${parts.year}-${parts.month}-${parts.day}`;
};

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
                : <span className="aox-order-thumb__empty" aria-label="No reference photo"><IconImage size={16} /></span>}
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
    const [page, setPage] = useState(1);
    const [drawerOrder, setDrawerOrder] = useState(null);
    const [exporting, setExporting] = useState(false);
    const tabRefs = useRef(new Map());

    const listQ = useApiQuery(
        ['vendor-advance-orders', tab, { page, perPage: PAGINATION_PAGE_SIZE }],
        () => advanceOrdersApi.vendorList({
            status: tab,
            page,
            perPage: PAGINATION_PAGE_SIZE,
        }),
        { staleTime: 0, refetchInterval: 60_000 },
    );
    const countsQ = useApiQuery(
        ['vendor-advance-orders', 'counts'],
        () => advanceOrdersApi.vendorCounts(),
        { staleTime: 0, refetchInterval: 60_000, placeholderData: (previous) => previous },
    );

    const refresh = useCallback(
        () => Promise.allSettled([listQ.refetch(), countsQ.refetch()]),
        [listQ.refetch, countsQ.refetch],
    );
    useRealTimeEvents(LIVE_EVENTS, refresh);

    const data = listQ.data || {
        rows: [],
        total: 0,
        page,
        perPage: PAGINATION_PAGE_SIZE,
        pages: 1,
    };
    const rows = data.rows || [];
    const getPhotoUrl = useReferencePhotos(rows);

    useEffect(() => {
        if (!listQ.data || listQ.isFetching) return;
        const validPage = Math.min(page, Math.max(1, Number(data.pages) || 1));
        if (validPage !== page) setPage(validPage);
    }, [data.pages, listQ.data, listQ.isFetching, page]);

    const columns = useMemo(() => [
        {
            key: 'order',
            header: 'ORDER',
            render: (row) => <VendorOrderIdentity row={row} photoUrl={getPhotoUrl(row)} />,
        },
        { key: 'product', header: 'PRODUCT / CATEGORY', render: (row) => <VendorProductCell row={row} /> },
        { key: 'specifications', header: 'SPECIFICATIONS', render: (row) => <span title={specificationSummary(row)}>{specificationSummary(row)}</span> },
        {
            key: 'event',
            header: EVENT_HEADER[tab],
            render: (row) => {
                const meta = eventMeta(row, tab);
                return (
                    <div className="aox-stack-cell">
                        <strong>{displayDate(meta.date)}</strong>
                        <span>{meta.detail}</span>
                    </div>
                );
            },
        },
        { key: 'stage', header: 'STAGE', render: (row) => <StagePill stage={row.stage} /> },
    ], [getPhotoUrl, tab]);

    const mobileCard = useCallback((row) => {
        const meta = eventMeta(row, tab);
        return {
            title: <VendorOrderIdentity row={row} photoUrl={getPhotoUrl(row)} />,
            meta: <StagePill stage={row.stage} />,
            fields: [
                { key: 'product', label: 'PRODUCT', value: <VendorProductCell row={row} /> },
                { key: 'specs', label: 'SPECIFICATIONS', value: specificationSummary(row) },
                {
                    key: 'event',
                    label: EVENT_LABEL[tab],
                    value: (
                        <div className="aox-stack-cell">
                            <strong>{displayDate(meta.date)}</strong>
                            <span>{meta.detail}</span>
                        </div>
                    ),
                },
                { key: 'photos', label: 'PHOTOS', value: fullN(row.photo_count || 0) },
            ],
        };
    }, [getPhotoUrl, tab]);

    const counts = countsQ.data || {};
    const currentTabLabel = TABS.find((item) => item.value === tab)?.label;

    const activateTab = useCallback((value, { focus = false } = {}) => {
        setTab(value);
        setPage(1);
        if (focus) {
            requestAnimationFrame(() => tabRefs.current.get(value)?.focus());
        }
    }, []);

    const onTabKeyDown = useCallback((event, index) => {
        let nextIndex = null;
        if (event.key === 'ArrowRight') nextIndex = (index + 1) % TABS.length;
        if (event.key === 'ArrowLeft') nextIndex = (index - 1 + TABS.length) % TABS.length;
        if (event.key === 'Home') nextIndex = 0;
        if (event.key === 'End') nextIndex = TABS.length - 1;
        if (nextIndex == null) return;
        event.preventDefault();
        activateTab(TABS[nextIndex].value, { focus: true });
    }, [activateTab]);

    const exportOrders = async () => {
        setExporting(true);
        try {
            const blob = await advanceOrdersApi.vendorExport({ status: tab });
            saveBlob(
                blob,
                `vendor-advance-orders-${tab}-${fileDateStamp()}.xlsx`,
            );
            toast.success(`${currentTabLabel} exported`);
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'Could not export orders. Try again.'));
        } finally {
            setExporting(false);
        }
    };

    return (
        <PageContainer className="aox aox-command-page aox-vendor-page">
            <div className="aox-command-strip aox-vendor-command-strip">
                <nav className="aox-queue-tabs aox-vendor-tabs" role="tablist" aria-label="Vendor advance order queues">
                    {TABS.map((item, index) => (
                        <AppButton
                            key={item.value}
                            ref={(node) => {
                                if (node) tabRefs.current.set(item.value, node);
                                else tabRefs.current.delete(item.value);
                            }}
                            id={`vendor-advance-tab-${item.value}`}
                            variant="secondary"
                            size="sm"
                            className={tab === item.value ? 'is-active' : ''}
                            role="tab"
                            aria-selected={tab === item.value}
                            aria-controls="vendor-advance-panel"
                            tabIndex={tab === item.value ? 0 : -1}
                            onKeyDown={(event) => onTabKeyDown(event, index)}
                            onClick={() => activateTab(item.value)}
                        >
                            <span>{item.label}</span>
                            {item.countKey && (
                                <span
                                    className="aox-queue-count"
                                    aria-busy={countsQ.loading || undefined}
                                >
                                    {countsQ.data ? fullN(counts[item.countKey] || 0) : '—'}
                                </span>
                            )}
                        </AppButton>
                    ))}
                </nav>

                <div className="aox-vendor-actions">
                    {countsQ.error && (
                        <span className="aox-count-error" role="status">Queue counts unavailable</span>
                    )}
                    {countsQ.backgroundError && (
                        <span className="aox-count-error" role="status">Queue counts may be outdated</span>
                    )}
                    <AppButton
                        variant="secondary"
                        size="sm"
                        icon={<IconDownload size={14} />}
                        loading={exporting}
                        disabled={!listQ.data || data.total === 0}
                        onClick={exportOrders}
                    >
                        Export Excel
                    </AppButton>
                    <AppButton
                        variant="secondary"
                        size="sm"
                        icon={<IconRefresh size={14} />}
                        loading={listQ.isFetching || countsQ.isFetching}
                        onClick={refresh}
                    >
                        Refresh
                    </AppButton>
                </div>
            </div>

            <section
                id="vendor-advance-panel"
                className="aox-command-region"
                role="tabpanel"
                aria-labelledby={`vendor-advance-tab-${tab}`}
            >
                <div className="aox-region-heading">
                    <div>
                        <h2>{currentTabLabel}</h2>
                        <p>{listQ.data ? `${fullN(data.total)} order${data.total === 1 ? '' : 's'}` : 'Loading orders'}</p>
                    </div>
                    <div className="aox-region-status">
                        {listQ.backgroundError && (
                            <span className="aox-count-error" role="status">Could not refresh orders</span>
                        )}
                        {listQ.isFetching && listQ.data && <span className="aox-refresh-state" role="status">Refreshing</span>}
                    </div>
                </div>
                <AppDataTable
                    className="aox-command-table aox-vendor-table"
                    caption="Vendor advance orders"
                    columns={columns}
                    rows={rows}
                    loading={listQ.loading}
                    refreshing={listQ.isFetching && Boolean(listQ.data)}
                    error={Boolean(listQ.error)}
                    onRetry={() => listQ.refetch()}
                    getRowId={rowKey}
                    emptyTitle={tab === 'history' ? 'No order history yet' : 'No orders need this action'}
                    emptyMessage={tab === 'history'
                        ? 'Rejected and dispatched orders will appear here.'
                        : 'New assignments will appear here as soon as they are sent.'}
                    mobileCard={mobileCard}
                    pagination={{
                        page: listQ.data ? data.page : page,
                        pageCount: listQ.data && data.total ? data.pages : 0,
                        totalRecords: listQ.data ? data.total : 0,
                        onChange: setPage,
                        loading: listQ.isFetching,
                        ariaLabel: 'Vendor advance orders pagination',
                    }}
                    actions={(row) => (
                        <AppButton
                            variant="secondary"
                            size="sm"
                            icon={<IconEye size={13} />}
                            onClick={() => setDrawerOrder(row)}
                            aria-label={`Open order ${orderNumber(row)}`}
                        >
                            Review order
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
