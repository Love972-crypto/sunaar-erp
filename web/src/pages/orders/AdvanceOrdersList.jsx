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
    SectionCard,
} from '../../components/shared/index.js';
import {
    IconClock,
    IconDownload,
    IconEye,
    IconImage,
    IconRefresh,
} from '../../components/ui/Icons.jsx';
import { AdvanceOrderDrawer, StagePill } from './AdvanceOrderDrawer.jsx';

import '../../styles/advance-orders.css';

const INVENTORY_ROLES = ['super_admin', 'admin', 'inventory'];
const ADMIN_ROLES = ['super_admin', 'admin'];
/* Who may read the ageing of orders with vendors (advanceOrders.routes.js
   allowBM). A plain 'user' never sees it. */
const AGEING_ROLES = [...INVENTORY_ROLES, 'branch_manager', 'manager', 'floor_manager'];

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

const IST_CLOCK = new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Kolkata' });
const IST_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });

const hasValue = (value) => value !== undefined && value !== null && value !== '';
const rowKey = (row) => `${row.fy_year ?? 'fy'}-${row.branch_code}-${row.order_id ?? row.order_no}`;
const effectiveProduct = (row) => row.product_name || row.product || row.source_product_name || 'Unnamed product';
const categoryLabel = (value) => CATEGORY_LABELS[value] || value || 'Not specified';
const orderNumber = (row) => row.order_no || row.order_id || '—';
const rsoName = (row) => row.rso_name || row.rso_name_raw;
const slug = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/* A count is known only when the API returned a finite number for it. Missing
   is never zero: an unknown count renders as '—'. */
const knownCount = (value) => {
    if (!hasValue(value)) return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
};

/* HH:MM IST for today, with the date for an older time. Null when unknown. */
const istStamp = (value, now) => {
    if (!hasValue(value)) return null;
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) return null;
    const day = IST_DAY.format(date);
    const clock = `${IST_CLOCK.format(date)} IST`;
    return day === IST_DAY.format(new Date(now)) ? clock : `${prettyDate(day)} ${clock}`;
};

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
    if (!summary) return null;
    const counts = summary.queue_counts || summary.queues || {};
    const camel = {
        needs_send: 'needsSend',
        awaiting_vendor: 'awaitingVendor',
        in_transit: 'inTransit',
    }[key] || key;
    const direct = knownCount(counts[key]) ?? knownCount(counts[camel]);
    if (direct != null) return direct;
    if (key === 'all') {
        const total = knownCount(summary.total_count);
        if (total != null) return total;
        const open = knownCount(summary.open_count);
        const closed = knownCount(summary.closed_count);
        return open != null && closed != null ? open + closed : null;
    }
    return knownCount({
        needs_send: summary.pending_send_count,
        awaiting_vendor: summary.sent_to_vendor_count,
        confirmed: summary.confirmed_by_vendor_count,
        completed: summary.delivered_count ?? summary.closed_count,
    }[key]);
};

const attentionCount = (summary, key) => {
    if (!summary) return null;
    const counts = summary.attention_counts || summary.attention || {};
    const camel = {
        rejected: 'vendorRejected',
        email_failed: 'emailFailed',
    }[key] || key;
    return knownCount(counts[key])
        ?? knownCount(counts[camel])
        ?? (key === 'rejected' ? knownCount(counts.vendor_rejected) : null)
        ?? knownCount(summary[`${key}_count`]);
};

/* '—' while the summary is loading, when it failed, or when it lacks the key. */
const CountBadge = ({ className, count, loading, failed }) => (
    <span
        className={className}
        aria-busy={loading || undefined}
        title={count == null && failed ? 'Count unavailable' : undefined}
    >
        {count == null ? '—' : fullN(count)}
    </span>
);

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

/* Neutral image placeholder (AGENTS rule 3: no gem or diamond icons). */
const OrderThumb = ({ row, url }) => (
    <span className="aox-order-thumb">
        {url ? (
            <img src={url} alt={`Reference for order ${orderNumber(row)}`} loading="lazy" />
        ) : (
            <span className="aox-order-thumb__empty" role="img" aria-label="No reference photo"><IconImage size={16} /></span>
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
        <strong title={row.assigned_vendor || 'Not assigned'}>{row.assigned_vendor || 'Not assigned'}</strong>
        {row.notification_status === 'failed' && <span className="aox-email-state is-failed">Email failed</span>}
        {row.notification_status === 'sent' && <span className="aox-email-state">Email sent</span>}
        {row.notification_status === 'pending' && <span className="aox-email-state is-pending">Email pending</span>}
        <small title={sourceVendorLabel(row)}>{sourceVendorLabel(row)}</small>
    </div>
);

const OwnerCell = ({ row }) => {
    const owner = `${rsoName(row) || 'No RSO'}${row.emp_code ? ` · #${row.emp_code}` : ''}`;
    return (
        <div className="aox-stack-cell">
            <strong>{row.branch_code || '—'}</strong>
            <span title={owner}>{owner}</span>
        </div>
    );
};

const IdentityCell = ({ row, photoUrl }) => (
    <div className="aox-order-cell">
        <OrderThumb row={row} url={photoUrl} />
        <span>
            <strong>#{orderNumber(row)}</strong>
            <small>{row.order_date ? prettyDate(String(row.order_date).slice(0, 10)) : 'Date unavailable'}</small>
        </span>
    </div>
);

/* Ageing of advance orders already with a vendor (RCPT-06, U252): the
   server's totals per stage and age bucket (whole IST days), and how many are
   past the owner SLAs (OQ-17: confirm within 2 days of sending, supply within
   15 days of confirmation). The card owns its loading, error, empty and stale
   state (OQ-18); a figure the server did not send reads 'No data', never 0. */
const NO_DATA = 'No data';
const ageingBucketLabel = (bucket) => {
    if (bucket.key === 'undated') return 'No date';
    if (bucket.max == null) return `${fullN(bucket.min)}+ days`;
    return `${fullN(bucket.min)}–${fullN(bucket.max)} days`;
};
const countText = (value) => (value == null ? NO_DATA : fullN(value));

const AdvanceAgeingSummary = () => {
    const ageingQ = useApiQuery(
        ['adv-orders', 'ageing', 'vendor'],
        () => advanceOrdersApi.ageing({ group_by: 'vendor' }),
        { staleTime: 60_000, refetchInterval: 60_000, placeholderData: (previous) => previous },
    );
    const data = ageingQ.data;
    const buckets = data?.buckets || [];
    const totals = data?.totals?.stages || {};
    const slaDays = data?.sla_days || {};
    const rows = (data?.stages || []).map((stage) => {
        const figures = totals[stage.key];
        const slaDaysKnown = knownCount(stage.sla_days);
        return {
            key: stage.key,
            label: stage.label || stage.key,
            slaDays: slaDaysKnown,
            total: knownCount(figures?.total?.orders),
            overdue: slaDaysKnown == null ? null : knownCount(figures?.total?.overdue),
            buckets: Object.fromEntries(buckets.map((bucket) => [bucket.key, knownCount(figures?.buckets?.[bucket.key]?.orders)])),
        };
    });
    const empty = Boolean(data) && rows.length > 0 && rows.every((row) => row.total === 0);
    const overdueRows = rows.filter((row) => row.slaDays != null);
    const overdueTotal = overdueRows.length && overdueRows.every((row) => row.overdue != null)
        ? overdueRows.reduce((sum, row) => sum + row.overdue, 0)
        : null;
    const confirmDays = knownCount(slaDays.confirm_after_send);
    const supplyDays = knownCount(slaDays.deliver_after_confirm);
    const slaText = `Owner SLAs: confirm within ${confirmDays == null ? NO_DATA : `${fullN(confirmDays)} days`} of sending, `
        + `supply within ${supplyDays == null ? NO_DATA : `${fullN(supplyDays)} days`} of confirmation.`;

    const pastSla = (row) => {
        if (row.slaDays == null) return <span className="aox-ageing-muted">No SLA</span>;
        if (row.overdue == null) return NO_DATA;
        return <strong className={row.overdue > 0 ? 'aox-ageing-overdue' : undefined}>{fullN(row.overdue)}</strong>;
    };
    const columns = [
        { key: 'stage', header: 'STAGE', render: (row) => <strong>{row.label}</strong> },
        ...buckets.map((bucket) => ({
            key: `bucket-${bucket.key}`,
            header: ageingBucketLabel(bucket).toUpperCase(),
            render: (row) => countText(row.buckets[bucket.key]),
        })),
        { key: 'total', header: 'TOTAL', render: (row) => <strong>{countText(row.total)}</strong> },
        { key: 'past-sla', header: 'PAST SLA', render: pastSla },
    ];
    const mobileCard = (row) => ({
        title: <strong>{row.label}</strong>,
        meta: <span>{`${countText(row.total)} total`}</span>,
        fields: [
            ...buckets.map((bucket) => ({
                key: `bucket-${bucket.key}`,
                label: ageingBucketLabel(bucket).toUpperCase(),
                value: countText(row.buckets[bucket.key]),
            })),
            { key: 'past-sla', label: 'PAST SLA', value: pastSla(row) },
        ],
    });

    return (
        <SectionCard
            id="aox-ageing"
            title="Ageing With Vendors"
            sub={data
                ? `${data.scope || 'Your scope'} · past SLA ${countText(overdueTotal)}`
                : 'Orders already sent to a vendor'}
            loading={ageingQ.loading}
            skeletonRows={6}
            error={ageingQ.error}
            errorTitle="Ageing could not load"
            onRetry={() => ageingQ.refetch()}
            retrying={ageingQ.isFetching}
            backgroundError={ageingQ.backgroundError}
            updatedAt={ageingQ.updatedAt}
            empty={empty}
            emptyTitle="No advance orders are with a vendor"
            emptyMessage="Orders appear here once they are sent to a vendor, until they are delivered, rejected or cancelled."
        >
            <p className="aox-ageing-note" role="note" data-testid="aox-ageing-sla">
                {slaText} Ages are whole IST days in the current stage.
            </p>
            <AppDataTable
                className="aox-ageing-table"
                caption="Ageing of advance orders with vendors, by stage"
                columns={columns}
                rows={rows}
                getRowId={(row) => row.key}
                mobileCard={mobileCard}
                emptyTitle="No ageing stages"
            />
        </SectionCard>
    );
};

export const AdvanceOrdersList = () => {
    usePageHeaderSet({
        label: 'Sales',
        title: 'Advance Orders',
        tag: 'Track vendor handoff, confirmations, transit, and delivery from one queue.',
    });

    const { user } = useAuth();
    const searchRef = useRef(null);
    const tabRefs = useRef(new Map());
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
    /* Month counts follow the list's source status and search (the list
       defaults to open orders), so a label never counts closed or
       non-matching orders the list does not show. */
    const byMonthQ = useApiQuery(
        ['adv-orders', 'command-months', { branch, sourceStatus, q: debouncedSearch }],
        () => advanceOrdersApi.byMonth({ branch, sourceStatus, q: debouncedSearch }),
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
    const summary = summaryQ.data;
    const countsLoading = summaryQ.loading;
    const countsFailed = Boolean(summaryQ.error);
    const getPhotoUrl = useRowPhotos(rows);
    const branches = summary?.branches || [];
    const branchOptions = [
        { value: '', label: 'All showrooms' },
        ...branches.map((item) => ({
            value: item.branch_code || item.code,
            label: item.branch_name || item.name || item.branch_code || item.code,
        })),
    ];
    const monthOptions = [
        { value: '', label: 'All order dates' },
        ...[...(byMonthQ.data || [])].reverse().map((item) => {
            const orders = knownCount(item.orders);
            return {
                value: item.month,
                label: orders == null ? prettyMonth(item.month) : `${prettyMonth(item.month)} · ${fullN(orders)}`,
            };
        }),
    ];
    const sortOptions = queue === 'needs_send'
        ? SORT_OPTIONS.map((item) => item.value === 'queue_default' ? { ...item, label: 'Queue priority' } : item)
        : [
            { value: 'queue_default', label: 'Newest order first' },
            ...SORT_OPTIONS.filter((item) => !['queue_default', 'date_desc'].includes(item.value)),
        ];
    const queueLabel = QUEUE_VIEWS.find((item) => item.value === queue)?.label || 'All';
    const attentionLabel = ATTENTION_VIEWS.find((item) => item.value === attention)?.label || '';

    const activateQueue = useCallback((value, { focus = false } = {}) => {
        setQueue(value);
        setSortBy('queue_default');
        if (focus) requestAnimationFrame(() => tabRefs.current.get(value)?.focus());
    }, []);

    const onQueueKeyDown = useCallback((event, index) => {
        let nextIndex = null;
        if (event.key === 'ArrowRight') nextIndex = (index + 1) % QUEUE_VIEWS.length;
        if (event.key === 'ArrowLeft') nextIndex = (index - 1 + QUEUE_VIEWS.length) % QUEUE_VIEWS.length;
        if (event.key === 'Home') nextIndex = 0;
        if (event.key === 'End') nextIndex = QUEUE_VIEWS.length - 1;
        if (nextIndex == null) return;
        event.preventDefault();
        activateQueue(QUEUE_VIEWS[nextIndex].value, { focus: true });
    }, [activateQueue]);

    const openOrder = useCallback((row) => setDrawerOrder(row), []);
    /* Eight prioritised desktop columns (seven stacks plus the row action), so
       the Open action stays in view at 1280 and 1440. */
    const columns = useMemo(() => [
        {
            key: 'order',
            header: 'ORDER',
            render: (row) => <IdentityCell row={row} photoUrl={getPhotoUrl(row)} />,
        },
        { key: 'product', header: 'PRODUCT', render: (row) => <ProductCell row={row} /> },
        { key: 'owner', header: 'SHOWROOM / RSO', render: (row) => <OwnerCell row={row} /> },
        { key: 'vendor', header: 'VENDOR', render: (row) => <VendorCell row={row} /> },
        { key: 'stage', header: 'STAGE', render: (row) => <StagePill stage={stageFor(row)} /> },
        { key: 'sla', header: 'SLA / DELIVERY', render: (row) => <SlaCell row={row} now={now} /> },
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

    /* Filters narrow the result. Sort only orders it, so it is not counted
       here and stays visible in its own dropdown. */
    const activeFilters = [
        attention ? {
            key: 'attention',
            label: attentionLabel,
            onRemove: () => setAttention(''),
        } : null,
        branch ? { key: 'branch', label: branch, onRemove: () => setBranch('') } : null,
        month ? { key: 'month', label: prettyMonth(month), onRemove: () => setMonth('') } : null,
        sourceStatus !== 'all' ? {
            key: 'source',
            label: SOURCE_OPTIONS.find((item) => item.value === sourceStatus)?.label,
            onRemove: () => setSourceStatus('all'),
        } : null,
        search ? { key: 'search', label: `Search: ${search}`, onRemove: () => setSearch('') } : null,
    ].filter(Boolean);
    const filtersActive = activeFilters.length > 0;

    const resetFilters = () => {
        setAttention('');
        setBranch('');
        setMonth('');
        setSourceStatus('all');
        setSearch('');
    };

    const runSync = async () => {
        setSyncing(true);
        try {
            const result = await advanceOrdersApi.syncNow();
            const counts = [
                hasValue(result?.opened) ? `${fullN(result.opened)} new` : null,
                hasValue(result?.updated) ? `${fullN(result.updated)} updated` : null,
            ].filter(Boolean);
            toast.success(['Orders synced', ...counts].join(' · '));
            refresh();
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'Could not sync orders. Try again.'));
        } finally {
            setSyncing(false);
        }
    };

    /* The export sends the queue, attention and every filter; the server
       applies the list's own predicates and scope. */
    const exportReport = async () => {
        setExporting(true);
        const viewName = [queueLabel, attentionLabel].filter(Boolean).join(' · ');
        try {
            const blob = await advanceOrdersApi.exportReport(listParams);
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = `advance-orders-${[slug(queueLabel), slug(attentionLabel)].filter(Boolean).join('-')}-${IST_DAY.format(new Date())}.xlsx`;
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            URL.revokeObjectURL(url);
            toast.success(`${viewName} report downloaded`);
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'Could not export orders. Try again.'));
        } finally {
            setExporting(false);
        }
    };

    const updatedLabel = data ? istStamp(listQ.updatedAt, now) : null;
    const sourceSyncedLabel = istStamp(summary?.source_synced_at, now);
    const refreshFailed = Boolean(listQ.backgroundError || summaryQ.backgroundError);
    const staleFrom = listQ.backgroundError ? updatedLabel : istStamp(summaryQ.updatedAt, now);

    return (
        <PageContainer className="aox aox-command-page">
            <div className="aox-command-strip">
                <div className="aox-queue-tabs" role="tablist" aria-label="Advance order queues">
                    {QUEUE_VIEWS.map((item, index) => {
                        const selected = queue === item.value;
                        return (
                            <AppButton
                                key={item.value}
                                ref={(node) => {
                                    if (node) tabRefs.current.set(item.value, node);
                                    else tabRefs.current.delete(item.value);
                                }}
                                id={`aox-queue-tab-${item.value}`}
                                variant="secondary"
                                size="sm"
                                className={selected ? 'is-active' : ''}
                                role="tab"
                                aria-selected={selected}
                                aria-controls="aox-results"
                                tabIndex={selected ? 0 : -1}
                                onKeyDown={(event) => onQueueKeyDown(event, index)}
                                onClick={() => activateQueue(item.value)}
                            >
                                <span>{item.label}</span>
                                <CountBadge
                                    className="aox-queue-count"
                                    count={queueCount(summary, item.countKey)}
                                    loading={countsLoading}
                                    failed={countsFailed}
                                />
                            </AppButton>
                        );
                    })}
                </div>

                <div className="aox-attention-row" role="group" aria-label="Attention filters">
                    <span className="aox-attention-label">NEEDS ATTENTION</span>
                    {ATTENTION_VIEWS.map((item) => (
                        <AppButton
                            key={item.value}
                            variant="ghost"
                            size="sm"
                            className={attention === item.value ? 'is-active' : ''}
                            aria-pressed={attention === item.value}
                            onClick={() => setAttention((current) => current === item.value ? '' : item.value)}
                        >
                            {item.label}
                            {' '}
                            <CountBadge
                                className="aox-attention-count"
                                count={attentionCount(summary, item.countKey)}
                                loading={countsLoading}
                                failed={countsFailed}
                            />
                        </AppButton>
                    ))}
                    {countsFailed && <span className="aox-count-error" role="status">Counts unavailable</span>}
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

            <section
                id="aox-results"
                className="aox-command-region"
                role="tabpanel"
                aria-labelledby={`aox-queue-tab-${queue}`}
            >
                <h2 className="sr-only">{queueLabel} advance orders</h2>
                <div className="aox-result-row">
                    <span className="aox-result-count">
                        {data
                            ? `${fullN(data.total)} order${data.total === 1 ? '' : 's'}`
                            : listQ.error ? 'Orders unavailable' : 'Loading orders'}
                    </span>
                    <span className="aox-freshness" aria-live="polite">
                        {listQ.isFetching && data && <span className="aox-refresh-state">Refreshing</span>}
                        {updatedLabel && <span className="aox-freshness__item">Updated {updatedLabel}</span>}
                        {sourceSyncedLabel && (
                            <span
                                className="aox-freshness__item"
                                title="Latest time the source sync covered the orders in this view"
                            >
                                Source synced {sourceSyncedLabel}
                            </span>
                        )}
                    </span>
                </div>
                {refreshFailed && (
                    <div className="aox-refresh-notice" role="status">
                        <span>
                            Latest refresh failed. Showing the last loaded {listQ.backgroundError ? 'queue' : 'counts'}
                            {staleFrom ? ` from ${staleFrom}` : ''}.
                        </span>
                        <AppButton
                            variant="secondary"
                            size="sm"
                            icon={<IconRefresh size={13} />}
                            loading={listQ.isFetching || summaryQ.isFetching}
                            onClick={refresh}
                        >
                            Try again
                        </AppButton>
                    </div>
                )}

                <AppDataTable
                    className="aox-command-table aox-queue-table"
                    caption="Advance order operational queue"
                    columns={columns}
                    rows={rows}
                    loading={listQ.loading}
                    refreshing={listQ.isFetching && Boolean(data)}
                    error={listQ.error}
                    onRetry={() => listQ.refetch()}
                    getRowId={rowKey}
                    emptyTitle={attention ? 'No orders need this attention' : 'No orders in this queue'}
                    emptyMessage={filtersActive
                        ? 'Clear one or more filters to widen the result.'
                        : 'Orders will appear here when they reach this stage.'}
                    emptyAction={filtersActive ? (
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
                    stickyActions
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

            {AGEING_ROLES.includes(user?.role) && <AdvanceAgeingSummary />}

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
