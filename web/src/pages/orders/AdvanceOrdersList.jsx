import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';

import { advanceOrdersApi } from '../../api/advanceOrders.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useRealTimeEvents } from '../../realtime/useRealTimeEvents.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { fullN, prettyDate, prettyMonth } from '../../utils/numberFormat.js';
import { PAGINATION_PAGE_SIZE as PAGE_SIZE } from '../../constants/pagination.js';
import {
    AppButton,
    AppDataTable,
    AppDropdown,
    AppFilterBar,
    AppInput,
    PageContainer,
} from '../../components/shared/index.js';
import {
    IconClock,
    IconDownload,
    IconEye,
    IconGem,
    IconRefresh,
} from '../../components/ui/Icons.jsx';
import { AdvanceOrderDrawer, StagePill } from './AdvanceOrderDrawer.jsx';

import '../../styles/advance-orders.css';

const INVENTORY_ROLES = ['super_admin', 'admin', 'inventory'];
const ADMIN_ROLES = ['super_admin', 'admin'];

const QUEUE_VIEWS = [
    { value: 'needs_send', countKey: 'needs_send', label: 'Pending Send' },
    { value: 'awaiting_vendor', countKey: 'awaiting_vendor', label: 'Sent to Vendor' },
    { value: 'confirmed', countKey: 'confirmed', label: 'Vendor Confirmed' },
    { value: 'in_transit', countKey: 'in_transit', label: 'In Transit' },
    { value: 'completed', countKey: 'completed', label: 'Completed' },
    { value: 'all', countKey: 'all', label: 'All' },
];

const ATTENTION_VIEWS = [
    { value: 'delayed', countKey: 'delayed', label: 'Delayed' },
    { value: 'rejected', countKey: 'rejected', label: 'Vendor Rejected' },
    { value: 'email_failed', countKey: 'email_failed', label: 'Email Failed' },
];

const SOURCE_OPTIONS = [
    { value: 'all', label: 'All source records', shortLabel: 'All' },
    { value: 'open', label: 'Source open', shortLabel: 'Open' },
    { value: 'closed', label: 'Source closed', shortLabel: 'Closed' },
];

const SORT_OPTIONS = [
    { value: 'queue_default', label: 'Recommended for queue' },
    { value: 'date_desc', label: 'Newest order first' },
    { value: 'date_asc', label: 'Oldest order first' },
    { value: 'delivery_asc', label: 'Delivery date (soonest)' },
    { value: 'delivery_desc', label: 'Delivery date (latest)' },
    { value: 'weight_desc', label: 'Heaviest first' },
    { value: 'weight_asc', label: 'Lightest first' },
    { value: 'branch', label: 'Showroom (A–Z)' },
];

const LIVE_EVENTS = [
    'fulfilment.sent_to_vendor',
    'fulfilment.confirmed_by_vendor',
    'fulfilment.rejected_by_vendor',
    'fulfilment.dispatched',
    'fulfilment.received_at_ho',
    'fulfilment.sent_to_showroom',
    'fulfilment.received_at_showroom',
    'fulfilment.delivered',
    'fulfilment.cancelled',
    'fulfilment.reassigned',
    'fulfilment.email_sent',
    'fulfilment.email_failed',
    'fulfilment.vendor_email_sent',
    'fulfilment.vendor_email_failed',
    'fulfilment.notification_sent',
    'fulfilment.notification_failed',
];

const CATEGORY_LABELS = {
    pjws: 'PJWS Jewellery',
    antique: 'PJWS Jewellery',
    gold_plain: 'Gold Plain',
    diamond: 'Diamond',
};

const safeCount = (value) => Number(value) || 0;
const hasValue = (value) => value !== undefined && value !== null && value !== '';
const rowKey = (row) => `${row.fy_year ?? 'fy'}-${row.branch_code}-${row.order_id ?? row.order_no}`;
const effectiveProduct = (row) => row.product_name || row.product || row.source_product_name || 'Unnamed product';
const categoryLabel = (value) => CATEGORY_LABELS[value] || value || 'Not specified';
const orderNumber = (row) => row.order_no || row.order_id || '—';

const sourceOrderMeta = (row) => [
    hasValue(row.total_order_wt) ? `${fullN(row.total_order_wt, 3)} g` : null,
    hasValue(row.size) ? `Size ${row.size}` : null,
    hasValue(row.making_per) ? `Making ${fullN(row.making_per, 3)}%` : null,
].filter(Boolean).join(' · ');

const sourceVendorLabel = (row) => {
    const parts = [row.src_vendor_name, row.src_vendor_tag ? `Tag ${row.src_vendor_tag}` : null].filter(Boolean);
    return parts.length ? `Source: ${parts.join(' · ')}` : 'No source vendor';
};

const queueCount = (summary, key) => {
    const counts = summary?.queue_counts || summary?.queues || {};
    if (counts[key] != null) return safeCount(counts[key]);
    const camel = {
        needs_send: 'needsSend',
        awaiting_vendor: 'awaitingVendor',
        in_transit: 'inTransit',
    }[key] || key;
    if (counts[camel] != null) return safeCount(counts[camel]);
    const legacy = {
        needs_send: summary?.pending_send_count,
        awaiting_vendor: summary?.sent_to_vendor_count,
        confirmed: summary?.confirmed_by_vendor_count,
        completed: summary?.delivered_count ?? summary?.closed_count,
        all: summary?.total_count != null
            ? summary.total_count
            : safeCount(summary?.open_count) + safeCount(summary?.closed_count),
    }[key];
    return safeCount(legacy);
};

const attentionCount = (summary, key) => {
    const counts = summary?.attention_counts || summary?.attention || {};
    if (counts[key] != null) return safeCount(counts[key]);
    const camel = {
        rejected: 'vendorRejected',
        email_failed: 'emailFailed',
    }[key] || key;
    const alias = key === 'rejected' ? counts.vendor_rejected : undefined;
    return safeCount(counts[camel] ?? alias ?? summary?.[`${key}_count`]);
};

const stageFor = (row) => row.stage || (row.status === 'closed' ? 'delivered' : 'pending_send');

const nextActionFor = (row, user) => {
    const stage = stageFor(row);
    const inventory = INVENTORY_ROLES.includes(user?.role);
    const branchManager = [...INVENTORY_ROLES, 'branch_manager', 'manager', 'floor_manager'].includes(user?.role);
    if (inventory && row.notification_status === 'failed') return 'Retry vendor email';
    if (inventory && ['pending_send', 'rejected_by_vendor'].includes(stage)) return 'Send to vendor';
    if (inventory && stage === 'cancelled') return 'Re-send to vendor';
    if (inventory && ['confirmed_by_vendor', 'dispatched'].includes(stage)) return 'Receive at HO';
    if (inventory && stage === 'received_at_ho') return 'Send to showroom';
    if (branchManager && stage === 'sent_to_showroom') return 'Confirm receiving';
    if (inventory && stage === 'received_at_showroom') return 'Mark delivered';
    if (stage === 'sent_to_vendor') return 'Await vendor response';
    if (stage === 'confirmed_by_vendor') return 'Await dispatch';
    if (stage === 'dispatched') return 'Track to HO';
    if (stage === 'delivered') return 'Completed';
    if (stage === 'cancelled') return 'Cancelled';
    return 'View order';
};

const parseDate = (value) => {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
};

const durationLabel = (milliseconds) => {
    const minutes = Math.max(1, Math.ceil(Math.abs(milliseconds) / 60_000));
    if (minutes < 60) return `${fullN(minutes)} min`;
    const hours = Math.ceil(minutes / 60);
    if (hours < 48) return `${fullN(hours)} hr`;
    return `${fullN(Math.ceil(hours / 24))} days`;
};

const getSendDue = (row) => {
    const authoritative = parseDate(row.send_due_at || row.sendDueAt);
    if (authoritative) return authoritative;
    const firstSeen = parseDate(row.first_seen_at || row.order_date);
    return firstSeen ? new Date(firstSeen.getTime() + 86_400_000) : null;
};

const SendSlaCell = ({ row, now }) => {
    const stage = stageFor(row);
    const due = getSendDue(row);
    const pending = ['pending_send', 'rejected_by_vendor'].includes(stage);
    const delayed = row.is_delayed === true || row.isDelayed === true || (pending && due && due.getTime() <= now);
    if (pending && due) {
        return (
            <strong className={`aox-send-sla ${delayed ? 'is-overdue' : ''}`}>
                <IconClock size={12} />
                {delayed ? `Overdue by ${durationLabel(now - due.getTime())}` : `Send within ${durationLabel(due.getTime() - now)}`}
            </strong>
        );
    }
    if (row.sent_at) {
        return <strong className="aox-send-sla">Sent {prettyDate(String(row.sent_at).slice(0, 10))}</strong>;
    }
    return <strong className="aox-send-sla">No send deadline</strong>;
};

const deliveryLabel = (row, prefix = '') => row.delivery_date
    ? `${prefix}${prettyDate(String(row.delivery_date).slice(0, 10))}`
    : 'No delivery date';

const SlaCell = ({ row, now }) => {
    return (
        <div className="aox-sla-cell">
            <SendSlaCell row={row} now={now} />
            <span>{deliveryLabel(row, 'Deliver by ')}</span>
        </div>
    );
};

const photoDescriptor = (row) => {
    if (row.reference_photo_id) return { id: row.reference_photo_id, kind: 'fulfilment' };
    if (row.photo_id) return { id: row.photo_id, kind: 'source' };
    return null;
};

const photoToken = (descriptor) => descriptor ? `${descriptor.kind}:${descriptor.id}` : '';

const useRowPhotos = (rows) => {
    const [urls, setUrls] = useState({});
    const descriptors = useMemo(() => {
        const map = new Map();
        rows.forEach((row) => {
            const descriptor = photoDescriptor(row);
            if (descriptor) map.set(photoToken(descriptor), descriptor);
        });
        return [...map.values()];
    }, [rows]);
    const descriptorKey = descriptors.map(photoToken).sort().join('|');

    useEffect(() => {
        if (!descriptors.length) {
            setUrls({});
            return undefined;
        }
        let active = true;
        const created = [];
        Promise.all(descriptors.map(async (descriptor) => {
            const getUrl = descriptor.kind === 'fulfilment'
                ? advanceOrdersApi.fulfilmentPhotoUrl
                : advanceOrdersApi.orderPhotoUrl;
            try {
                const url = await getUrl(descriptor.id);
                return [photoToken(descriptor), url];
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
    // `descriptorKey` is the stable identity; descriptors is intentionally derived from it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [descriptorKey]);

    return (row) => urls[photoToken(photoDescriptor(row))] || null;
};

const OrderThumb = ({ row, url }) => (
    <span className="aox-order-thumb">
        {url ? (
            <img src={url} alt={`Reference for order ${orderNumber(row)}`} loading="lazy" />
        ) : (
            <span className="aox-order-thumb__empty" aria-label="No reference photo"><IconGem size={16} /></span>
        )}
    </span>
);

const ProductCell = ({ row }) => (
    <div className="aox-product-cell">
        <strong title={effectiveProduct(row)}>{effectiveProduct(row)}</strong>
        <span>{categoryLabel(row.category)}</span>
        {sourceOrderMeta(row) && <small title={sourceOrderMeta(row)}>{sourceOrderMeta(row)}</small>}
    </div>
);

const VendorCell = ({ row }) => (
    <div className="aox-stack-cell">
        <strong title={row.assigned_vendor}>{row.assigned_vendor || 'Not assigned'}</strong>
        {row.notification_status === 'failed' && <span className="aox-email-state is-failed">Email failed</span>}
        {row.notification_status === 'sent' && <span className="aox-email-state">Email sent</span>}
        <small title={sourceVendorLabel(row)}>{sourceVendorLabel(row)}</small>
    </div>
);

const OwnerCell = ({ row }) => (
    <div className="aox-stack-cell">
        <strong>{row.branch_code || '—'}</strong>
        <span title={row.rso_name}>{row.rso_name || 'No RSO'}{row.emp_code ? ` · #${row.emp_code}` : ''}</span>
    </div>
);

const IdentityCell = ({ row, photoUrl }) => (
    <div className="aox-order-cell">
        <OrderThumb row={row} url={photoUrl} />
        <span>
            <strong>#{orderNumber(row)}</strong>
            <small>{row.order_date ? prettyDate(String(row.order_date).slice(0, 10)) : 'Date unavailable'}</small>
        </span>
    </div>
);

const TableValue = ({ value, className = '' }) => {
    const displayValue = hasValue(value) ? String(value) : '—';
    return (
        <span
            className={['aox-table-value', className].filter(Boolean).join(' ')}
            title={displayValue}
        >
            {displayValue}
        </span>
    );
};

const emailStatusLabel = (status) => {
    if (status === 'failed') return 'Email failed';
    if (status === 'sent') return 'Email sent';
    if (status === 'pending') return 'Email pending';
    return 'Not sent';
};

export const AdvanceOrdersList = () => {
    usePageHeaderSet({
        label: 'Sales',
        title: 'Advance Orders',
        tag: 'Track vendor handoff, confirmations, transit, and delivery from one queue.',
    });

    const { user } = useAuth();
    const searchRef = useRef(null);
    const [queue, setQueue] = useState('needs_send');
    const [attention, setAttention] = useState('');
    const [sourceStatus, setSourceStatus] = useState('all');
    const [branch, setBranch] = useState('');
    const [month, setMonth] = useState('');
    const [sortBy, setSortBy] = useState('queue_default');
    const [search, setSearch] = useState('');
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const [page, setPage] = useState(1);
    const [drawerOrder, setDrawerOrder] = useState(null);
    const [syncing, setSyncing] = useState(false);
    const [exporting, setExporting] = useState(false);
    const [now, setNow] = useState(Date.now());

    useEffect(() => {
        const timer = setTimeout(() => setDebouncedSearch(search.trim()), 250);
        return () => clearTimeout(timer);
    }, [search]);

    useEffect(() => {
        setPage(1);
    }, [queue, attention, sourceStatus, branch, month, sortBy, debouncedSearch]);
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 60_000);
        return () => clearInterval(timer);
    }, []);

    const summaryParams = useMemo(() => ({
        branch,
        month,
        q: debouncedSearch,
        sourceStatus,
    }), [branch, debouncedSearch, month, sourceStatus]);
    const listParams = useMemo(() => ({
        ...summaryParams,
        queue,
        attention,
        sortBy: sortBy === 'queue_default' ? undefined : sortBy,
        page,
        perPage: PAGE_SIZE,
    }), [summaryParams, queue, attention, sortBy, page]);

    const summaryQ = useApiQuery(
        ['adv-orders', 'command-summary', summaryParams],
        () => advanceOrdersApi.summary(summaryParams),
        { staleTime: 0, refetchInterval: 60_000, placeholderData: (previous) => previous },
    );
    const listQ = useApiQuery(
        ['adv-orders', 'command-list', listParams],
        () => advanceOrdersApi.list(listParams),
        { staleTime: 0, refetchInterval: 60_000, placeholderData: (previous) => previous },
    );
    const byMonthQ = useApiQuery(
        ['adv-orders', 'command-months', { branch }],
        () => advanceOrdersApi.byMonth({ branch }),
        { staleTime: 60_000, placeholderData: (previous) => previous },
    );

    const refresh = useCallback(() => {
        summaryQ.refetch();
        listQ.refetch();
        byMonthQ.refetch();
    }, [summaryQ.refetch, listQ.refetch, byMonthQ.refetch]);
    useRealTimeEvents(LIVE_EVENTS, refresh);

    const data = listQ.data;
    const rows = data?.rows || [];
    const summary = summaryQ.data || {};
    const getPhotoUrl = useRowPhotos(rows);
    const branches = summary.branches || [];
    const branchOptions = [
        { value: '', label: 'All showrooms' },
        ...branches.map((item) => ({
            value: item.branch_code || item.code,
            label: item.branch_name || item.name || item.branch_code || item.code,
        })),
    ];
    const monthOptions = [
        { value: '', label: 'All order dates' },
        ...[...(byMonthQ.data || [])].reverse().map((item) => ({
            value: item.month,
            label: `${prettyMonth(item.month)} · ${fullN(item.orders || 0)}`,
        })),
    ];
    const sortOptions = queue === 'needs_send'
        ? SORT_OPTIONS.map((item) => item.value === 'queue_default' ? { ...item, label: 'Queue priority' } : item)
        : [
            { value: 'queue_default', label: 'Newest order first' },
            ...SORT_OPTIONS.filter((item) => !['queue_default', 'date_desc'].includes(item.value)),
        ];

    const openOrder = useCallback((row) => setDrawerOrder(row), []);
    const columns = useMemo(() => [
        {
            key: 'photo',
            header: 'PHOTO',
            render: (row) => <OrderThumb row={row} url={getPhotoUrl(row)} />,
        },
        { key: 'order', header: 'ORDER', render: (row) => <TableValue value={`#${orderNumber(row)}`} /> },
        {
            key: 'orderDate',
            header: 'ORDER DATE',
            render: (row) => <TableValue value={row.order_date ? prettyDate(String(row.order_date).slice(0, 10)) : null} />,
        },
        { key: 'product', header: 'PRODUCT', render: (row) => <TableValue value={effectiveProduct(row)} /> },
        { key: 'category', header: 'CATEGORY', render: (row) => <TableValue value={categoryLabel(row.category)} /> },
        {
            key: 'weight',
            header: 'WEIGHT',
            align: 'right',
            render: (row) => <TableValue value={hasValue(row.total_order_wt) ? `${fullN(row.total_order_wt, 3)} g` : null} />,
        },
        { key: 'size', header: 'SIZE', render: (row) => <TableValue value={row.size} /> },
        {
            key: 'making',
            header: 'MAKING %',
            align: 'right',
            render: (row) => <TableValue value={hasValue(row.making_per) ? `${fullN(row.making_per, 3)}%` : null} />,
        },
        { key: 'showroom', header: 'SHOWROOM', render: (row) => <TableValue value={row.branch_code} /> },
        { key: 'rso', header: 'RSO', render: (row) => <TableValue value={row.rso_name || row.rso_name_raw} /> },
        { key: 'employeeCode', header: 'EMP CODE', render: (row) => <TableValue value={row.emp_code ? `#${row.emp_code}` : null} /> },
        { key: 'vendor', header: 'ASSIGNED VENDOR', render: (row) => <TableValue value={row.assigned_vendor || 'Not assigned'} /> },
        {
            key: 'emailStatus',
            header: 'EMAIL STATUS',
            render: (row) => (
                <TableValue
                    value={emailStatusLabel(row.notification_status)}
                    className={`aox-email-state is-${row.notification_status || 'unsent'}`}
                />
            ),
        },
        { key: 'sourceVendor', header: 'SOURCE VENDOR', render: (row) => <TableValue value={row.src_vendor_name} /> },
        { key: 'vendorTag', header: 'VENDOR TAG', render: (row) => <TableValue value={row.src_vendor_tag} /> },
        { key: 'stage', header: 'STAGE', render: (row) => <StagePill stage={stageFor(row)} /> },
        { key: 'sla', header: 'SLA', render: (row) => <SendSlaCell row={row} now={now} /> },
        { key: 'delivery', header: 'DELIVERY', render: (row) => <TableValue value={deliveryLabel(row)} /> },
        {
            key: 'next',
            header: 'NEXT ACTION',
            render: (row) => <span className="aox-next-action">{nextActionFor(row, user)}</span>,
        },
    ], [getPhotoUrl, now, user]);

    const mobileCard = useCallback((row) => ({
        title: <IdentityCell row={row} photoUrl={getPhotoUrl(row)} />,
        meta: <StagePill stage={stageFor(row)} />,
        fields: [
            { key: 'product', label: 'PRODUCT', value: <ProductCell row={row} /> },
            { key: 'vendor', label: 'VENDOR', value: <VendorCell row={row} /> },
            { key: 'showroom', label: 'SHOWROOM / RSO', value: <OwnerCell row={row} /> },
            { key: 'sla', label: 'DEADLINE', value: <SlaCell row={row} now={now} /> },
            { key: 'next', label: 'NEXT', value: nextActionFor(row, user) },
        ],
    }), [getPhotoUrl, now, user]);

    const activeFilters = [
        attention ? {
            key: 'attention',
            label: ATTENTION_VIEWS.find((item) => item.value === attention)?.label,
            onRemove: () => setAttention(''),
        } : null,
        branch ? { key: 'branch', label: branch, onRemove: () => setBranch('') } : null,
        month ? { key: 'month', label: prettyMonth(month), onRemove: () => setMonth('') } : null,
        sourceStatus !== 'all' ? {
            key: 'source',
            label: SOURCE_OPTIONS.find((item) => item.value === sourceStatus)?.label,
            onRemove: () => setSourceStatus('all'),
        } : null,
        sortBy !== 'queue_default' ? {
            key: 'sort',
            label: sortOptions.find((item) => item.value === sortBy)?.label,
            onRemove: () => setSortBy('queue_default'),
        } : null,
        search ? { key: 'search', label: `Search: ${search}`, onRemove: () => setSearch('') } : null,
    ].filter(Boolean);

    const resetFilters = () => {
        setAttention('');
        setBranch('');
        setMonth('');
        setSourceStatus('all');
        setSortBy('queue_default');
        setSearch('');
    };

    const runSync = async () => {
        setSyncing(true);
        try {
            const result = await advanceOrdersApi.syncNow();
            toast.success(`Orders synced · ${fullN(result.opened || 0)} new · ${fullN(result.updated || 0)} updated`);
            refresh();
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'Could not sync orders. Try again.'));
        } finally {
            setSyncing(false);
        }
    };

    const exportReport = async () => {
        setExporting(true);
        try {
            const blob = await advanceOrdersApi.exportReport(listParams);
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = `advance-orders-${new Date().toISOString().slice(0, 10)}.xlsx`;
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            URL.revokeObjectURL(url);
            toast.success('Advance order report downloaded');
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'Could not export orders. Try again.'));
        } finally {
            setExporting(false);
        }
    };

    return (
        <PageContainer className="aox aox-command-page">
            <div className="aox-command-strip">
                <nav className="aox-queue-tabs" aria-label="Advance order queues">
                    {QUEUE_VIEWS.map((item) => (
                        <AppButton
                            key={item.value}
                            variant="secondary"
                            size="sm"
                            className={queue === item.value ? 'is-active' : ''}
                            aria-pressed={queue === item.value}
                            onClick={() => {
                                setQueue(item.value);
                                setSortBy('queue_default');
                            }}
                        >
                            <span>{item.label}</span>
                            <span className="aox-queue-count">{fullN(queueCount(summary, item.countKey))}</span>
                        </AppButton>
                    ))}
                </nav>

                <div className="aox-attention-row" role="group" aria-label="Attention filters">
                    <span className="aox-attention-label">NEEDS ATTENTION</span>
                    {ATTENTION_VIEWS.map((item) => {
                        const count = attentionCount(summary, item.countKey);
                        return (
                            <AppButton
                                key={item.value}
                                variant="ghost"
                                size="sm"
                                className={attention === item.value ? 'is-active' : ''}
                                aria-pressed={attention === item.value}
                                onClick={() => setAttention((current) => current === item.value ? '' : item.value)}
                            >
                                {item.label} <span className="aox-attention-count">{fullN(count)}</span>
                            </AppButton>
                        );
                    })}
                    {summaryQ.error && <span className="aox-count-error" role="status">Counts unavailable</span>}
                </div>
            </div>

            <AppFilterBar
                className="aox-filter-bar"
                activeFilters={activeFilters}
                activeCount={activeFilters.length}
                onReset={resetFilters}
                onApply={() => setPage(1)}
                mobileTitle="Search & filters"
                keyboardShortcut="/"
                shortcutFocusRef={searchRef}
                actions={(
                    <>
                        <AppButton
                            variant="secondary"
                            size="md"
                            className="aox-toolbar-action"
                            icon={<IconDownload size={14} />}
                            loading={exporting}
                            onClick={exportReport}
                        >
                            Export
                        </AppButton>
                        <AppButton
                            variant="secondary"
                            size="md"
                            className="aox-toolbar-action"
                            icon={<IconRefresh size={14} />}
                            loading={listQ.isFetching || summaryQ.isFetching}
                            onClick={refresh}
                        >
                            Refresh
                        </AppButton>
                        {ADMIN_ROLES.includes(user?.role) && (
                            <AppButton
                                variant="secondary"
                                size="md"
                                className="aox-toolbar-action"
                                loading={syncing}
                                onClick={runSync}
                            >
                                Sync now
                            </AppButton>
                        )}
                    </>
                )}
            >
                <AppInput
                    ref={searchRef}
                    className="aox-filter-search"
                    label="Search"
                    value={search}
                    onChange={setSearch}
                    placeholder="Order, product, vendor, RSO"
                    type="search"
                    aria-keyshortcuts="/"
                />
                <AppDropdown
                    className="aox-filter-control"
                    label="Showroom"
                    value={branch}
                    onChange={setBranch}
                    options={branchOptions}
                    allowClear={false}
                    searchable
                />
                <AppDropdown
                    className="aox-filter-control"
                    label="Order Month"
                    value={month}
                    onChange={setMonth}
                    options={monthOptions}
                    placeholder={byMonthQ.loading ? 'Loading months...' : 'All order dates'}
                    allowClear={false}
                    searchable
                    loading={byMonthQ.loading}
                />
                <div className="app-field aox-filter-control aox-source-filter">
                    <span className="app-field__label" id="aox-source-status-label">Source Status</span>
                    <div className="aox-source-toggle" role="group" aria-labelledby="aox-source-status-label">
                        {SOURCE_OPTIONS.map((item) => (
                            <AppButton
                                key={item.value}
                                variant="secondary"
                                size="md"
                                className={sourceStatus === item.value ? 'is-active' : ''}
                                aria-pressed={sourceStatus === item.value}
                                onClick={() => setSourceStatus(item.value)}
                            >
                                {item.shortLabel}
                            </AppButton>
                        ))}
                    </div>
                </div>
                <AppDropdown
                    className="aox-filter-control aox-sort-control"
                    label="Sort By"
                    value={sortBy}
                    onChange={setSortBy}
                    options={sortOptions}
                    allowClear={false}
                    searchable
                />
            </AppFilterBar>

            <section className="aox-command-region" aria-labelledby="aox-results-title">
                <h2 id="aox-results-title" className="sr-only">
                    {QUEUE_VIEWS.find((item) => item.value === queue)?.label} advance orders
                </h2>
                <div className="aox-result-row">
                    <span>{data ? `${fullN(data.total)} order${data.total === 1 ? '' : 's'}` : 'Loading orders'}</span>
                    {listQ.isFetching && data && <span className="aox-refresh-state" role="status">Refreshing</span>}
                </div>

                <AppDataTable
                    className="aox-command-table"
                    caption="Advance order operational queue"
                    columns={columns}
                    rows={rows}
                    loading={listQ.loading}
                    refreshing={listQ.isFetching && Boolean(data)}
                    error={listQ.error}
                    onRetry={() => listQ.refetch()}
                    getRowId={rowKey}
                    emptyTitle={attention ? 'No orders need this attention' : 'No orders in this queue'}
                    emptyMessage={activeFilters.length
                        ? 'Clear one or more filters to widen the result.'
                        : 'Orders will appear here when they reach this stage.'}
                    emptyAction={activeFilters.length ? (
                        <AppButton variant="secondary" size="sm" onClick={resetFilters}>Clear filters</AppButton>
                    ) : null}
                    mobileCard={mobileCard}
                    pagination={data ? {
                        page: data.page,
                        pageCount: data.pages,
                        totalRecords: data.total,
                        onChange: setPage,
                        loading: listQ.isFetching,
                        ariaLabel: 'Advance orders pagination',
                    } : null}
                    actions={(row) => (
                        <AppButton
                            variant="secondary"
                            size="sm"
                            icon={<IconEye size={13} />}
                            onClick={() => openOrder(row)}
                            aria-label={`Open order ${orderNumber(row)}`}
                        >
                            Open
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

export default AdvanceOrdersList;
