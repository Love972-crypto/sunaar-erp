import { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';

import { advanceOrdersApi } from '../../api/advanceOrders.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useRealTimeEvents } from '../../realtime/useRealTimeEvents.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { fullN, prettyDate, prettyMonth } from '../../utils/numberFormat.js';
import { PAGINATION_PAGE_SIZE as PAGE_SIZE } from '../../constants/pagination.js';
import { PageHeader, Surface, Tools } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows } from '../../anvatrix/Data.jsx';
import { AdvanceOrderDrawer, STAGE_META } from './AdvanceOrderDrawer.jsx';

const STAGE_LABEL_COLOR = {
    danger: 'var(--danger)',
    success: 'var(--success)',
    warning: 'var(--warning)',
    info: 'var(--info)',
};
const stageLabelStyle = (tone) => {
    const color = STAGE_LABEL_COLOR[tone];
    return color ? { color } : undefined;
};

const EMAIL_STATUS_COLOR = {
    failed: 'var(--danger)',
    sent: 'var(--success)',
    pending: 'var(--warning)',
};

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
const orderNumber = (row) => row.order_no || row.order_id || 'Not recorded';
const rsoName = (row) => row.rso_name || row.rso_name_raw;
const slug = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/* A count is known only when the API returned a finite number for it. Missing
   is never zero: an unknown count renders as 'Not recorded'. */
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

/* 'Not recorded' while the summary is loading, when it failed, or when it lacks the key. */
const countLabel = (count, loading, failed) => {
    if (count == null) return loading ? 'Loading' : (failed ? 'Not recorded' : 'Not recorded');
    return fullN(count);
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

const sendSlaText = (row, now) => {
    const stage = stageFor(row);
    const due = getSendDue(row);
    const pending = ['pending_send', 'rejected_by_vendor'].includes(stage);
    const delayed = row.is_delayed === true || row.isDelayed === true || (pending && due && due.getTime() <= now);
    if (pending && due) {
        return delayed ? `Overdue by ${durationLabel(now - due.getTime())}` : `Send within ${durationLabel(due.getTime() - now)}`;
    }
    if (row.sent_at) return `Sent ${prettyDate(String(row.sent_at).slice(0, 10))}`;
    return 'No send deadline';
};

const deliveryLabel = (row, prefix = '') => row.delivery_date
    ? `${prefix}${prettyDate(String(row.delivery_date).slice(0, 10))}`
    : 'No delivery date';

const emailStatusText = (row) => {
    if (row.notification_status === 'failed') return 'Email failed';
    if (row.notification_status === 'sent') return 'Email sent';
    if (row.notification_status === 'pending') return 'Email pending';
    return 'Not recorded';
};

const emailStatusMeta = (row) => {
    const label = emailStatusText(row);
    const color = EMAIL_STATUS_COLOR[row.notification_status];
    return color
        ? <span className="ax-list-meta" style={{ color }}>{label}</span>
        : label;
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

    const pastSlaText = (row) => {
        if (row.slaDays == null) return 'No SLA';
        if (row.overdue == null) return NO_DATA;
        return fullN(row.overdue);
    };

    const items = rows.map((row) => ({
        id: row.key,
        title: row.label,
        meta: `${countText(row.total)} total`,
        figure: pastSlaText(row),
        facts: [
            ...buckets.map((bucket) => ({
                k: ageingBucketLabel(bucket),
                v: countText(row.buckets[bucket.key]),
            })),
            { k: 'Total', v: countText(row.total) },
            { k: 'Past SLA', v: pastSlaText(row) },
        ],
    }));

    return (
        <div id="aox-ageing">
            <h2 className="ax-section-title">Ageing With Vendors</h2>
            <p className="ax-muted">
                {data
                    ? `${data.scope || 'Your scope'} · past SLA ${countText(overdueTotal)}`
                    : 'Orders already sent to a vendor'}
            </p>
            <p className="ax-muted" role="note" data-testid="aox-ageing-sla">{slaText} Ages are whole IST days in the current stage.</p>
            {ageingQ.loading && !data && !ageingQ.error ? <SkeletonRows count={4} /> : null}
            {ageingQ.error ? (
                <Banner
                    tone="danger"
                    title="Ageing could not load"
                    body={String(ageingQ.error)}
                    action={<Button label="Try again" variant="ghost" onClick={() => ageingQ.refetch()} />}
                />
            ) : null}
            {ageingQ.backgroundError ? <Banner tone="warning" title="Ageing refresh failed" body="Previously loaded figures remain visible." /> : null}
            {!ageingQ.error && data ? (
                empty ? (
                    <EmptyState
                        title="No advance orders are with a vendor"
                        body="Orders appear here once they are sent to a vendor, until they are delivered, rejected or cancelled."
                    />
                ) : (
                    <RecordList items={items} empty="No ageing stages" />
                )
            ) : null}
        </div>
    );
};

export const AdvanceOrdersList = () => {

    const { user } = useAuth();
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

    const activateQueue = useCallback((value) => {
        setQueue(value);
        setSortBy('queue_default');
    }, []);

    /* The queue row is a tablist: one tab stop (roving tabindex); Arrow keys
       wrap, Home / End jump, and moving the focus selects the queue. */
    const onQueueKeyDown = (index) => (event) => {
        const last = QUEUE_VIEWS.length - 1;
        const target = { ArrowRight: index === last ? 0 : index + 1, ArrowLeft: index === 0 ? last : index - 1, Home: 0, End: last }[event.key];
        if (target === undefined) return;
        event.preventDefault();
        const next = QUEUE_VIEWS[target].value;
        activateQueue(next);
        document.getElementById(`aox-queue-tab-${next}`)?.focus();
    };

    const openOrder = useCallback((row) => setDrawerOrder(row), []);

    /* Filters narrow the result. Sort only orders it, so it is not counted
       here and stays visible in its own dropdown. */
    const filtersActive = Boolean(
        attention || branch || month || sourceStatus !== 'all' || search,
    );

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

    const items = (listQ.error ? [] : rows).map((row) => {
        const stage = stageFor(row);
        const meta = STAGE_META[stage] || STAGE_META.pending_send;
        const owner = `${rsoName(row) || 'No RSO'}${row.emp_code ? ` · #${row.emp_code}` : ''}`;
        return {
            id: rowKey(row),
            title: `#${orderNumber(row)}`,
            meta: (
                <>
                    {row.order_date ? prettyDate(String(row.order_date).slice(0, 10)) : 'Date unavailable'}
                    {' · '}
                    <span style={stageLabelStyle(meta.tone)}>{meta.label}</span>
                </>
            ),
            figure: nextActionFor(row, user),
            facts: [
                { k: 'Product', v: effectiveProduct(row) },
                { k: 'Category', v: categoryLabel(row.category) },
                { k: 'Source brief', v: sourceOrderMeta(row) || 'Not recorded' },
                { k: 'Showroom', v: row.branch_code || 'Not recorded' },
                { k: 'RSO', v: owner },
                { k: 'Vendor', v: row.assigned_vendor || 'Not assigned' },
                { k: 'Email', v: emailStatusMeta(row) },
                { k: 'Source vendor', v: sourceVendorLabel(row) },
                { k: 'SLA', v: sendSlaText(row, now) },
                { k: 'Delivery', v: deliveryLabel(row, 'Deliver by ') },
                { k: 'Photo', v: getPhotoUrl(row) ? 'On file' : 'No reference photo' },
            ],
            actions: <Button label="Open" variant="ghost" size="sm" onClick={() => openOrder(row)} />,
        };
    });

    return (
        <Surface className="aox-command-page" themeControl={false}>
            <PageHeader
                title="Advance Orders"
                subtitle="Track vendor handoff, confirmations, transit, and delivery from one queue."
                primary={<Button label={exporting ? 'Exporting…' : 'Export'} variant="ghost" disabled={exporting} onClick={exportReport} />}
                secondary={(
                    <div className="ax-inline-actions">
                        <Button
                            label={listQ.isFetching || summaryQ.isFetching ? 'Refreshing…' : 'Refresh'}
                            variant="ghost"
                            disabled={listQ.isFetching || summaryQ.isFetching}
                            onClick={refresh}
                        />
                        {ADMIN_ROLES.includes(user?.role) ? (
                            <Button label={syncing ? 'Syncing…' : 'Sync now'} variant="ghost" disabled={syncing} onClick={runSync} />
                        ) : null}
                    </div>
                )}
            />

            <div className="ax-inline-actions aox-tabstrip" role="tablist" aria-label="Advance order queues" style={{ flexWrap: 'wrap' }}>
                {QUEUE_VIEWS.map((item, index) => {
                    const selected = queue === item.value;
                    const count = queueCount(summary, item.countKey);
                    return (
                        <Button
                            key={item.value}
                            id={`aox-queue-tab-${item.value}`}
                            role="tab"
                            aria-selected={selected}
                            aria-controls="aox-results"
                            tabIndex={selected ? 0 : -1}
                            label={`${item.label} (${countLabel(count, countsLoading, countsFailed)})`}
                            variant={selected ? 'primary' : 'ghost'}
                            size="sm"
                            onKeyDown={onQueueKeyDown(index)}
                            onClick={() => activateQueue(item.value)}
                        />
                    );
                })}
            </div>

            <div className="ax-inline-actions aox-tabstrip" role="group" aria-label="Attention filters" style={{ flexWrap: 'wrap' }}>
                <span className="ax-muted">Needs attention</span>
                {ATTENTION_VIEWS.map((item) => {
                    const count = attentionCount(summary, item.countKey);
                    return (
                        <Button
                            key={item.value}
                            label={`${item.label} (${countLabel(count, countsLoading, countsFailed)})`}
                            variant={attention === item.value ? 'primary' : 'ghost'}
                            size="sm"
                            aria-pressed={attention === item.value}
                            onClick={() => setAttention((current) => (current === item.value ? '' : item.value))}
                        />
                    );
                })}
                {countsFailed ? <span className="ax-muted">Counts unavailable</span> : null}
            </div>

            <Tools
                ariaLabel="Advance order filters"
                search={search}
                searchLabel="Search"
                searchPlaceholder="Order, product, vendor, RSO"
                onSearch={setSearch}
                filters={[
                    {
                        type: 'select',
                        key: 'branch',
                        label: 'Showroom',
                        value: branch,
                        onChange: setBranch,
                        options: branchOptions,
                    },
                    {
                        type: 'select',
                        key: 'month',
                        label: 'Order month',
                        value: month,
                        onChange: setMonth,
                        options: monthOptions,
                        placeholder: byMonthQ.loading ? 'Loading months…' : 'All order dates',
                    },
                    {
                        type: 'select',
                        key: 'sourceStatus',
                        label: 'Source status',
                        value: sourceStatus,
                        all: 'all',
                        onChange: setSourceStatus,
                        options: SOURCE_OPTIONS,
                    },
                    {
                        type: 'select',
                        key: 'sortBy',
                        label: 'Sort by',
                        value: sortBy,
                        /* Sort only orders the list: no sort value ever counts as a filter. */
                        all: sortBy,
                        onChange: setSortBy,
                        options: sortOptions,
                    },
                ]}
                actions={filtersActive ? <Button label="Clear filters" variant="ghost" onClick={resetFilters} /> : null}
            />

            <div id="aox-results" role="tabpanel" aria-labelledby={`aox-queue-tab-${queue}`}>
                <h2 className="ax-section-title">{queueLabel} advance orders</h2>
                <p className="ax-muted">
                    {data
                        ? `${fullN(data.total)} order${data.total === 1 ? '' : 's'}`
                        : listQ.error ? 'Orders unavailable' : 'Loading orders'}
                    {updatedLabel ? ` · Updated ${updatedLabel}` : ''}
                    {sourceSyncedLabel ? ` · Source synced ${sourceSyncedLabel}` : ''}
                </p>
                {refreshFailed ? (
                    <Banner
                        tone="warning"
                        title="Latest refresh failed"
                        body={`Showing the last loaded ${listQ.backgroundError ? 'queue' : 'counts'}${staleFrom ? ` from ${staleFrom}` : ''}.`}
                        action={<Button label="Try again" variant="ghost" onClick={refresh} />}
                    />
                ) : null}

                {listQ.loading && !data && !listQ.error ? <SkeletonRows count={6} /> : null}
                {listQ.error ? (
                    <Banner
                        tone="danger"
                        title="Could not load orders"
                        body={String(listQ.error)}
                        action={<Button label="Try again" variant="ghost" onClick={() => listQ.refetch()} />}
                    />
                ) : null}
                {!listQ.error && (data || !listQ.loading) ? (
                    <>
                        <RecordList
                            items={items}
                            empty={attention ? 'No orders need this attention' : 'No orders in this queue'}
                        />
                        {!rows.length ? (
                            <EmptyState
                                title={attention ? 'No orders need this attention' : 'No orders in this queue'}
                                body={filtersActive
                                    ? 'Clear one or more filters to widen the result.'
                                    : 'Orders will appear here when they reach this stage.'}
                                action={filtersActive ? <Button label="Clear filters" variant="ghost" onClick={resetFilters} /> : null}
                            />
                        ) : null}
                        <Pager
                            page={data ? data.page : page}
                            pages={data ? data.pages : 0}
                            records={data ? data.total : 0}
                            recordLabel="Orders"
                            onGo={setPage}
                        />
                    </>
                ) : null}
            </div>

            {AGEING_ROLES.includes(user?.role) && <AdvanceAgeingSummary />}

            {drawerOrder && (
                <AdvanceOrderDrawer
                    order={drawerOrder}
                    user={user}
                    onClose={() => setDrawerOrder(null)}
                    onChanged={refresh}
                />
            )}
        </Surface>
    );
};

export default AdvanceOrdersList;
