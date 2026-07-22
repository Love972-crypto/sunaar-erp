/* Vendor Orders list — vendor mode (sees only own) vs manager mode
 * (cross-vendor). Detects via useAuth().user.role === 'vendor'.
 *
 * .vnx redesign: clickable KpiCard status strip (toggle filter) →
 * toolbar (search · dates · filters) → SectionCard grid table with
 * 44px photo thumbs; row click opens the OrderPeekDrawer. SSE wiring,
 * stats math and all handlers unchanged.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { vendorOrderApi } from '../../api/vendorOrder.api.js';
import { vendorApi } from '../../api/vendor.api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import {
    AppButton, AppPagination, AppSearchBar, BrandLoader, KpiCard, SectionCard,
    EntityActiveFilters, EntityFilterPopover, EntityToolbar,
} from '../../components/shared/index.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import {
    IconRefresh, IconBox,
    IconClock, IconRotate, IconCheck, IconX,
} from '../../components/ui/Icons.jsx';
import { compactN, fullN } from '../../utils/numberFormat.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useRealTimeEvents } from '../../realtime/useRealTimeEvents.js';
import { OrderPeekDrawer } from '../../components/vendor/OrderPeekDrawer.jsx';
import { SafeProductImg } from '../../components/vendor/SafeProductImg.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';

import '../../styles/vendors-pages.css';

const STATUS_OPTIONS = [
    { value: 'draft_cart',           label: 'Draft Cart' },
    { value: 'sent_to_vendor',       label: 'Sent to Vendor' },
    { value: 'confirmed_by_vendor',  label: 'Confirmed' },
    { value: 'rejected_by_vendor',   label: 'Rejected' },
    { value: 'cancelled_by_manager', label: 'Cancelled' },
    { value: 'completed',            label: 'Completed' },
];

/* Locked order-state tones (vnx-pill): draft slate · sent amber ·
   confirmed indigo · completed emerald · rejected rose · cancelled slate */
const STATUS_TONE = {
    draft_cart:           'slate',
    sent_to_vendor:       'amber',
    confirmed_by_vendor:  'indigo',
    rejected_by_vendor:   'rose',
    cancelled_by_manager: 'slate',
    completed:            'emerald',
};

export const VendorOrdersList = () => {
    const { user } = useAuth();
    const isVendor = user?.role === 'vendor';
    const canFilterVendors = ['super_admin', 'admin', 'branch_manager', 'inventory'].includes(user?.role);
    const navigate = useNavigate();

    usePageHeaderSet({
        label: isVendor ? 'Vendor Portal' : 'Vendors',
        title: isVendor ? 'Orders Received' : 'Vendor Orders',
        tag: isVendor
            ? 'Orders sent to you by showroom managers. Confirm or reject — they wait on your action.'
            : 'Catalog drafts and What Is Sold replacement orders across vendors, with confirmation through completion.',
    });

    const [q, setQ]             = useState('');
    const [statusF, setStatusF] = useState([]);
    const [vendorF, setVendorF] = useState([]);
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo]     = useState('');
    const [page, setPage]       = useState(1);
    /* Peek drawer state — currently-selected order id, or null. */
    const [peekId, setPeekId]   = useState(null);

    /* Latest known vendor_id set, for filtering toast noise on vendor
       events (defensive — backend already targets per-vendor channels,
       but a stale tab could in theory receive an event for the other
       side). */
    const userIdRef = useRef(user?.id);
    userIdRef.current = user?.id;

    /* Vendor list for the filter (manager-only, cached read). */
    const vendorsQ = useApiQuery(
        ['vendors', 'lookup'],
        () => vendorApi.lookup(),
        { enabled: canFilterVendors },
    );
    const vendors = canFilterVendors ? (vendorsQ.data?.data || []) : [];

    /* Orders list read (React Query). Key carries every param that changes
       the response; placeholderData keeps the current page visible (never
       null-flashed) during the silent refetches the SSE handler + peek
       drawer trigger. refetchOnWindowFocus (global default) replaces the
       old useAutoRefresh focus-reload. */
    const listQ = useApiQuery(
        ['vendors', 'orders', {
            mine: isVendor,
            q,
            status: statusF,
            vendor_id: isVendor ? null : vendorF,
            dateFrom,
            dateTo,
            page,
            perPage: PAGINATION_PAGE_SIZE,
        }],
        () => {
            const fn = isVendor ? vendorOrderApi.listMine : vendorOrderApi.list;
            const params = {
                q,
                status: statusF,
                page,
                perPage: PAGINATION_PAGE_SIZE,
                date_from: dateFrom,
                date_to: dateTo,
            };
            if (!isVendor && vendorF.length) params.vendor_id = vendorF[0];
            return fn(params);
        },
        { placeholderData: (prev) => prev },
    );
    const data = listQ.data ?? {
        data: [],
        pagination: { page: 1, pages: 1, total: 0, perPage: PAGINATION_PAGE_SIZE },
    };
    const busy = listQ.isFetching;
    const loadError = listQ.error;

    /* Status-tile counts (silent — tiles just show 0 on failure). */
    const statsQ = useApiQuery(
        ['vendors', 'order-stats', { mine: isVendor, vendor_id: isVendor ? null : (vendorF[0] || null) }],
        () => {
            const fn = isVendor ? vendorOrderApi.statsMine : vendorOrderApi.stats;
            const params = !isVendor && vendorF.length ? { vendor_id: vendorF[0] } : undefined;
            return fn(params);
        },
    );
    const stats = statsQ.data ?? { counts: {}, total: 0 };

    /* SSE handler + peek-drawer onAfterMutation call load() to revalidate
       both the list and the tile counts. */
    const load = () => { listQ.refetch(); statsQ.refetch(); };

    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (listQ.error) toast.error(listQ.error); }, [listQ.error]);

    /* ── Live order events ──────────────────────────────────────────────
       The handler always silently re-fetches the list. We additionally
       surface a short toast for events that matter to the current role:
         - vendor: hears about new orders sent to them + cancellations
         - staff:  hears about vendor confirm / reject decisions

       Toasts are de-duped by relying on the SSE channel scoping — the
       backend already pushes each event only to the relevant `vendor:<id>`
       and `staff:orders` audiences, so we just need a soft role filter
       here for the message wording.
    */
    const handleOrderEvent = useCallback((env) => {
        const type    = env?.type;
        const payload = env?.payload || {};
        const orderNo = payload.order_no || `#${payload.order_id}`;

        if (isVendor) {
            const isMine = payload.vendor_id != null && payload.vendor_id === userIdRef.current;
            if (!isMine) return; // defensive
            if (type === 'order.sent_to_vendor') {
                toast.success(`New order received — ${orderNo}`, { duration: 6000 });
            } else if (type === 'order.cancelled_by_manager') {
                toast(`Order ${orderNo} was cancelled — review the reason.`, { duration: 6000 });
            }
        } else {
            if (type === 'order.confirmed_by_vendor') {
                toast.success(`Vendor confirmed order ${orderNo}`, { duration: 5000 });
            } else if (type === 'order.rejected_by_vendor') {
                toast(`Vendor rejected order ${orderNo} — review the reason.`, { duration: 6000 });
            }
        }

        /* Silent refresh — every status transition can affect counts
           and ordering. The drawer manages its own refetch on the
           same event when it's open. */
        load();
    }, [isVendor]); /* eslint-disable-line react-hooks/exhaustive-deps */

    useRealTimeEvents(
        [
            'order.sent_to_vendor',
            'order.confirmed_by_vendor',
            'order.rejected_by_vendor',
            'order.cancelled_by_manager',
            'order.completed',
        ],
        handleOrderEvent,
    );

    const toggleStatus = (value) => {
        setPage(1);
        /* Synthetic "all" key clears the status filter outright; clicking
           it when already-cleared is a no-op (stays cleared). For real
           statuses, click-again-to-deselect is preserved. */
        if (value === '__all__') {
            setStatusF([]);
            return;
        }
        setStatusF((prev) => (prev.length === 1 && prev[0] === value ? [] : [value]));
    };

    const openPeek = (id) => setPeekId(id);
    const closePeek = () => setPeekId(null);

    const rows = data.data || [];
    const hasFilters = q.trim() || statusF.length || vendorF.length || dateFrom || dateTo;
    /* loader only when nothing is cached yet (first visit); a revisit
       within the cache window renders instantly. */
    const showLoader = listQ.loading && !loadError;
    const showError = !!loadError && rows.length === 0;
    const showEmpty = !!listQ.data && !busy && !showError && rows.length === 0;

    useEffect(() => {
        if (!listQ.data || listQ.isFetching) return;
        const responsePage = Math.max(1, Number.parseInt(data.pagination?.page, 10) || 1);
        const lastPage = Math.max(1, Number.parseInt(data.pagination?.pages, 10) || 1);
        const validPage = Math.min(responsePage, lastPage);
        if (page !== validPage) setPage(validPage);
    }, [data.pagination?.page, data.pagination?.pages, listQ.data, listQ.isFetching, page]);

    const filterGroups = useMemo(() => [
        {
            key: 'status', label: 'Status', shortLabel: 'Status',
            options: STATUS_OPTIONS, selected: statusF,
            onChange: (next) => { setPage(1); setStatusF(next); },
        },
        ...(canFilterVendors ? [{
            key: 'vendor_id', label: 'Vendor', shortLabel: 'Vendor',
            options: vendors.map((v) => ({ value: String(v.id), label: v.vendor_name })),
            selected: vendorF,
            onChange: (next) => { setPage(1); setVendorF(next); },
        }] : []),
    ], [statusF, vendorF, vendors, canFilterVendors]);

    const baseDetailPath = isVendor ? '/vendor/orders' : '/vendors/orders';

    const c = stats.counts || {};
    /* Total across visible statuses for the "All" tile. Kept separate from
       stats.total so the math stays transparent — what you see summed
       across tiles always equals the All count. */
    const allCount = isVendor
        ? (Number(c.sent_to_vendor || 0) + Number(c.confirmed_by_vendor || 0)
            + Number(c.completed || 0) + Number(c.rejected_by_vendor || 0))
        : (Number(c.draft_cart || 0) + Number(c.sent_to_vendor || 0)
            + Number(c.confirmed_by_vendor || 0) + Number(c.completed || 0));

    /* Each tile = a clickable shared KpiCard. `key === '__all__'` clears
       the status filter. Accents follow the locked order-state tones. */
    const tiles = isVendor
        ? [
            { key: '__all__',             label: 'All Orders',         accent: 'indigo',  value: allCount,                   Icon: IconBox,    hint: 'Every order you have received' },
            { key: 'sent_to_vendor',      label: 'New (Awaiting You)', accent: 'amber',   value: c.sent_to_vendor || 0,      Icon: IconClock,  hint: 'Confirm or reject these now' },
            { key: 'confirmed_by_vendor', label: 'In Progress',        accent: 'blue',    value: c.confirmed_by_vendor || 0, Icon: IconRotate, hint: 'Being fulfilled by you' },
            { key: 'completed',           label: 'Completed',          accent: 'emerald', value: c.completed || 0,           Icon: IconCheck,  hint: 'Delivered and closed' },
            { key: 'rejected_by_vendor',  label: 'Rejected',           accent: 'rose',    value: c.rejected_by_vendor || 0,  Icon: IconX,      hint: 'Declined — reason on file' },
          ]
        : [
            { key: '__all__',             label: 'All Orders',         accent: 'indigo',  value: allCount,                   Icon: IconBox,    hint: 'Every order across vendors' },
            { key: 'draft_cart',          label: 'Draft Carts',        accent: 'violet',  value: c.draft_cart || 0,          Icon: IconBox,    hint: 'Being built — not sent yet' },
            { key: 'sent_to_vendor',      label: 'Sent · Pending',     accent: 'amber',   value: c.sent_to_vendor || 0,      Icon: IconClock,  hint: 'Waiting on vendor action' },
            { key: 'confirmed_by_vendor', label: 'Confirmed',          accent: 'blue',    value: c.confirmed_by_vendor || 0, Icon: IconRotate, hint: 'Vendor in production' },
            { key: 'completed',           label: 'Completed',          accent: 'emerald', value: c.completed || 0,           Icon: IconCheck,  hint: 'Fulfilled and closed' },
          ];

    return (
        <div className="page vnx">
            {/* Status filter strip — clickable KpiCards. Active card gets a
                subtle indigo tint + 3px left bar (RULEBOOK selection rule). */}
            <div className="vnx-kpis" role="group" aria-label="Filter by order status">
                {tiles.map((t) => {
                    const active = t.key === '__all__'
                        ? statusF.length === 0
                        : (statusF.length === 1 && statusF[0] === t.key);
                    const v = Number(t.value || 0);
                    return (
                        <button
                            key={t.key}
                            type="button"
                            className={`vnx-kpibtn${active ? ' is-on' : ''}`}
                            onClick={() => toggleStatus(t.key)}
                            aria-pressed={active}
                            aria-label={`${t.label}: ${v}. Click to ${active ? 'clear filter' : 'filter to this status'}.`}
                        >
                            <KpiCard
                                accent={t.accent}
                                icon={<t.Icon size={16} />}
                                label={t.label}
                                value={compactN(v)}
                                title={fullN(v)}
                                sub={t.hint}
                            />
                        </button>
                    );
                })}
            </div>

            <EntityToolbar
                search={(
                    <AppSearchBar
                        placeholder={isVendor ? 'Search order number…' : 'Search order number or vendor name…'}
                        value={q}
                        onChange={(value) => { setPage(1); setQ(value); }}
                        width="100%"
                        ariaLabel="Search orders"
                    />
                )}
                actions={(
                    <>
                        <input
                            type="date"
                            className="vnx-date"
                            value={dateFrom}
                            onChange={(e) => { setPage(1); setDateFrom(e.target.value); }}
                            aria-label="From date"
                        />
                        <input
                            type="date"
                            className="vnx-date"
                            value={dateTo}
                            onChange={(e) => { setPage(1); setDateTo(e.target.value); }}
                            aria-label="To date"
                        />
                        <EntityFilterPopover
                            title="Filter orders"
                            triggerLabel="Filters"
                            sections={filterGroups}
                        />
                    </>
                )}
            />
            <EntityActiveFilters groups={filterGroups} />

            <SectionCard
                id="vnx-orders-list"
                title="Orders"
                sub={showLoader ? 'loading…' : `${fullN(data.pagination.total)} in view`}
                footer={(
                    <AppPagination
                        page={listQ.data ? data.pagination.page : page}
                        pageCount={listQ.data ? data.pagination.pages : 0}
                        totalRecords={listQ.data ? data.pagination.total : 0}
                        onChange={setPage}
                        loading={busy}
                        ariaControls="vnx-orders-list"
                        ariaLabel="Vendor orders pagination"
                    />
                )}
            >
                <div className="vnx-paged-region" aria-busy={busy || undefined}>
                {showLoader && <BrandLoader label="Loading orders…" className="vnx-pageloader" />}
                {showError && (
                    <div className="vnx-empty" role="alert">
                        <strong>Could not load orders</strong>
                        {getApiErrorMessage(loadError, 'Try again or contact support if this continues.')}
                        <div style={{ marginTop: 10 }}>
                            <AppButton variant="secondary" size="sm" icon={<IconRefresh size={13} />} onClick={load}>
                                Retry
                            </AppButton>
                        </div>
                    </div>
                )}
                {showEmpty && (
                    <div className="vnx-empty">
                        <strong>{hasFilters ? 'No orders match your filters' : 'No orders yet'}</strong>
                        {hasFilters
                            ? 'Try a shorter search or clear one of the filters.'
                            : (isVendor
                                ? 'Orders sent to you by showroom managers will appear here.'
                                : 'Send eligible sold pieces from What Is Sold, or add approved products from the Vendor Catalog.')}
                    </div>
                )}

                {rows.length > 0 && (
                    <div
                        className={`vnx-table vnx-table--orders${busy ? ' is-busy' : ''}`}
                        role="table"
                        aria-label="Vendor orders"
                        aria-busy={busy || undefined}
                    >
                        <div className="vnx-tr vnx-tr--head" role="row">
                            <span role="columnheader" aria-label="Photo" />
                            <span role="columnheader">Order</span>
                            <span role="columnheader" className="hide-md">Branch</span>
                            <span role="columnheader" className="num">Items</span>
                            <span role="columnheader" className="num">Created</span>
                            <span role="columnheader" className="hide-sm">Sent</span>
                            <span role="columnheader" style={{ textAlign: 'right' }}>Status</span>
                        </div>
                        {rows.map((row) => (
                            <button
                                type="button"
                                key={row.id}
                                className="vnx-tr vnx-tr--click"
                                role="row"
                                onClick={() => openPeek(row.id)}
                                aria-label={`Open peek for ${row.order_no}`}
                            >
                                <span role="cell" className="vnx-thumb" aria-hidden>
                                    {row.cover_photo_url
                                        ? <SafeProductImg src={row.cover_photo_url} alt="" />
                                        : <IconBox size={18} />}
                                </span>
                                <span role="cell" className="vnx-entity">
                                    <span className="vnx-code">{row.order_no}</span>
                                    {row.order_type === 'replacement' && (
                                        <span className="vnx-pill vnx-pill--indigo" title="Created from the What Is Sold replacement queue">
                                            Replacement
                                        </span>
                                    )}
                                    {!isVendor && row.vendor_name && (
                                        <span className="vnx-entity__name" title={row.vendor_name}>
                                            {row.vendor_name}
                                        </span>
                                    )}
                                </span>
                                <span role="cell" className="hide-md">
                                    {row.branch_code
                                        ? <span className="vnx-code vnx-code--soft" title={row.branch_name}>{row.branch_code}</span>
                                        : <span className="vnx-muted">—</span>}
                                </span>
                                <span role="cell" className="num strong">{fullN(row.item_count)}</span>
                                <span role="cell" className="num">
                                    <span className="vnx-when">{new Date(row.created_at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}</span>
                                </span>
                                <span role="cell" className="hide-sm">
                                    <span className="vnx-when">
                                        {row.sent_at
                                            ? new Date(row.sent_at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })
                                            : '—'}
                                    </span>
                                </span>
                                <span role="cell" style={{ textAlign: 'right' }}>
                                    <span className={`vnx-pill vnx-pill--${STATUS_TONE[row.status] || 'slate'}`}>
                                        {row.status_display}
                                    </span>
                                </span>
                            </button>
                        ))}
                    </div>
                )}
                </div>
            </SectionCard>

            <OrderPeekDrawer
                orderId={peekId}
                open={peekId != null}
                onClose={closePeek}
                onNavigateFull={(id) => {
                    closePeek();
                    if (id) navigate(`${baseDetailPath}/${id}`);
                }}
                onAfterMutation={() => load()}
            />
        </div>
    );
};

export default VendorOrdersList;
