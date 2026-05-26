import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { vendorOrderApi } from '../../api/vendorOrder.api.js';
import { vendorApi } from '../../api/vendor.api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import {
    AppButton, AppInput, AppPagination,
    EntityActiveFilters, EntityEmptyState,
    EntityFilterPopover, EntitySkeletonList, EntityToolbar,
} from '../../components/shared/index.js';
import {
    IconSearch, IconRefresh, IconBox,
    IconClock, IconRotate, IconCheck, IconX,
} from '../../components/ui/Icons.jsx';
import { compactN, fullN } from '../../utils/numberFormat.js';
import { useAutoRefresh } from '../../hooks/useAutoRefresh.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useRealTimeEvents } from '../../realtime/useRealTimeEvents.js';
import { OrderPeekDrawer } from '../../components/vendor/OrderPeekDrawer.jsx';
import { SafeProductImg } from '../../components/vendor/SafeProductImg.jsx';

const PER_PAGE = 20;

const STATUS_OPTIONS = [
    { value: 'draft_cart',           label: 'Draft Cart' },
    { value: 'sent_to_vendor',       label: 'Sent to Vendor' },
    { value: 'confirmed_by_vendor',  label: 'Confirmed' },
    { value: 'rejected_by_vendor',   label: 'Rejected' },
    { value: 'cancelled_by_manager', label: 'Cancelled' },
    { value: 'completed',            label: 'Completed' },
];

const STATUS_TONE = {
    draft_cart:           'pill-muted',
    sent_to_vendor:       'pill-mid',
    confirmed_by_vendor:  'pill-success',
    rejected_by_vendor:   'pill-danger',
    cancelled_by_manager: 'pill-muted',
    completed:            'pill-deep',
};

/**
 * Shared orders list — vendor mode (sees only own) vs manager mode (cross-vendor).
 * Detects via useAuth().user.role === 'vendor'.
 */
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
            : 'Carts and confirmed orders across vendors. Send drafts when ready, complete when fulfilled.',
    });

    const [data, setData]       = useState({ data: [], pagination: { page: 1, pages: 1, total: 0, perPage: PER_PAGE } });
    const [busy, setBusy]       = useState(false);
    const [loadError, setLoadError] = useState('');
    const [q, setQ]             = useState('');
    const [statusF, setStatusF] = useState([]);
    const [vendorF, setVendorF] = useState([]);
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo]     = useState('');
    const [page, setPage]       = useState(1);
    const [perPage, setPerPage] = useState(PER_PAGE);
    const [vendors, setVendors] = useState([]);
    const [stats, setStats]     = useState({ counts: {}, total: 0 });
    /* Peek drawer state — currently-selected order id, or null. */
    const [peekId, setPeekId]   = useState(null);

    /* Latest known vendor_id set, for filtering toast noise on vendor
       events (defensive — backend already targets per-vendor channels,
       but a stale tab could in theory receive an event for the other
       side). */
    const userIdRef = useRef(user?.id);
    userIdRef.current = user?.id;

    useEffect(() => {
        if (canFilterVendors) vendorApi.list({ perPage: 200 }).then((r) => setVendors(r.data || [])).catch(() => {});
    }, [canFilterVendors]);

    const loadStats = async () => {
        try {
            const fn = isVendor ? vendorOrderApi.statsMine : vendorOrderApi.stats;
            const params = !isVendor && vendorF.length ? { vendor_id: vendorF[0] } : undefined;
            const res = await fn(params);
            setStats(res || { counts: {}, total: 0 });
        } catch { /* silent — tiles just show 0 */ }
    };

    const load = async () => {
        setBusy(true); setLoadError('');
        try {
            const fn = isVendor ? vendorOrderApi.listMine : vendorOrderApi.list;
            const params = { q, status: statusF, page, perPage, date_from: dateFrom, date_to: dateTo };
            if (!isVendor && vendorF.length) params.vendor_id = vendorF[0];
            const res = await fn(params);
            setData(res);
        } catch (err) {
            const m = getApiErrorMessage(err, 'Could not load orders.');
            setLoadError(m); toast.error(m);
        } finally { setBusy(false); }
        loadStats();
    };

    useEffect(() => { load(); /* eslint-disable-line */ }, [q, statusF, vendorF, dateFrom, dateTo, page, perPage]);
    useAutoRefresh(load);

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
                toast.success(`New order received — ${orderNo}`, {
                    duration: 6000,
                    icon: '✨',
                });
            } else if (type === 'order.cancelled_by_manager') {
                toast(`Order ${orderNo} was cancelled — review the reason.`, {
                    duration: 6000,
                    icon: '⚠️',
                });
            }
        } else {
            if (type === 'order.confirmed_by_vendor') {
                toast.success(`Vendor confirmed order ${orderNo}`, { duration: 5000 });
            } else if (type === 'order.rejected_by_vendor') {
                toast(`Vendor rejected order ${orderNo} — review the reason.`, {
                    duration: 6000,
                    icon: '⚠️',
                });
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
    const showSkeleton = busy && rows.length === 0 && !loadError;
    const showError = !!loadError && rows.length === 0;
    const showEmpty = !busy && !showError && rows.length === 0;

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

    /* Each tile = a KPI card with label, count, accent borderTop, icon
       and a one-line hint. `key === '__all__'` clears the status filter. */
    const tiles = isVendor
        ? [
            { key: '__all__',             label: 'All Orders',         tone: 'muted', value: allCount,                   accent: 'var(--text-muted)', Icon: IconBox,    hint: 'Every order you have received' },
            { key: 'sent_to_vendor',      label: 'New (Awaiting You)', tone: 'amber', value: c.sent_to_vendor || 0,      accent: 'var(--gold)',       Icon: IconClock,  hint: 'Confirm or reject these now' },
            { key: 'confirmed_by_vendor', label: 'In Progress',        tone: 'blue',  value: c.confirmed_by_vendor || 0, accent: 'var(--sapphire)',   Icon: IconRotate, hint: 'Being fulfilled by you' },
            { key: 'completed',           label: 'Completed',          tone: 'green', value: c.completed || 0,           accent: 'var(--success)',    Icon: IconCheck,  hint: 'Delivered and closed' },
            { key: 'rejected_by_vendor',  label: 'Rejected',           tone: 'rose',  value: c.rejected_by_vendor || 0,  accent: 'var(--danger)',     Icon: IconX,      hint: 'Declined — reason on file' },
          ]
        : [
            { key: '__all__',             label: 'All Orders',         tone: 'muted', value: allCount,                   accent: 'var(--text-muted)', Icon: IconBox,    hint: 'Every order across vendors' },
            { key: 'draft_cart',          label: 'Draft Carts',        tone: 'slate', value: c.draft_cart || 0,          accent: 'var(--text-muted)', Icon: IconBox,    hint: 'Being built — not sent yet' },
            { key: 'sent_to_vendor',      label: 'Sent · Pending',     tone: 'amber', value: c.sent_to_vendor || 0,      accent: 'var(--gold)',       Icon: IconClock,  hint: 'Waiting on vendor action' },
            { key: 'confirmed_by_vendor', label: 'Confirmed',          tone: 'blue',  value: c.confirmed_by_vendor || 0, accent: 'var(--sapphire)',   Icon: IconRotate, hint: 'Vendor in production' },
            { key: 'completed',           label: 'Completed',          tone: 'green', value: c.completed || 0,           accent: 'var(--success)',    Icon: IconCheck,  hint: 'Fulfilled and closed' },
          ];

    return (
        <div className="page">
            {/* Status filter strip — KPI-card pattern. Active card gets a
                gold tint + inset ring; everything else inherits the same
                glass look the dashboards use. Clickable filter; the All
                tile clears the status filter. */}
            <section
                className="kpi-grid kpi-filter-strip"
                role="list"
                aria-label="Filter by order status"
            >
                {tiles.map((t) => {
                    const active = t.key === '__all__'
                        ? statusF.length === 0
                        : (statusF.length === 1 && statusF[0] === t.key);
                    const Icon = t.Icon;
                    const v = Number(t.value || 0);
                    return (
                        <button
                            key={t.key}
                            type="button"
                            role="listitem"
                            className={`kpi-card kpi-card--clickable${active ? ' is-active' : ''}`}
                            style={t.accent ? { borderTop: `2px solid ${t.accent}` } : undefined}
                            onClick={() => toggleStatus(t.key)}
                            aria-pressed={active}
                            aria-label={`${t.label}: ${v}. Click to ${active ? 'clear filter' : 'filter to this status'}.`}
                        >
                            <div className="label">{t.label}</div>
                            <div className="value" title={fullN(v)}>{compactN(v)}</div>
                            <p className="hint">{t.hint}</p>
                            {Icon && (
                                <span className="sales-kpi-icon" aria-hidden>
                                    <Icon />
                                </span>
                            )}
                        </button>
                    );
                })}
            </section>

            <EntityToolbar
                search={(
                    <AppInput
                        placeholder={isVendor ? 'Search order number...' : 'Search order number or vendor name...'}
                        value={q}
                        onChange={(value) => { setPage(1); setQ(value); }}
                        prefix={<IconSearch size={14} />}
                    />
                )}
                actions={(
                    <>
                        <input
                            type="date"
                            value={dateFrom}
                            onChange={(e) => { setPage(1); setDateFrom(e.target.value); }}
                            aria-label="From date"
                            style={{ padding: '6px 10px', fontSize: 12, border: '1px solid var(--glass-border)', borderRadius: 8, background: 'var(--surface)' }}
                        />
                        <input
                            type="date"
                            value={dateTo}
                            onChange={(e) => { setPage(1); setDateTo(e.target.value); }}
                            aria-label="To date"
                            style={{ padding: '6px 10px', fontSize: 12, border: '1px solid var(--glass-border)', borderRadius: 8, background: 'var(--surface)' }}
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

            <div className="entity-list-wrap">
                {showSkeleton && <EntitySkeletonList count={6} />}
                {showError && (
                    <EntityEmptyState
                        title="Could not load orders"
                        hint={loadError}
                        action={(
                            <AppButton variant="secondary" size="sm" icon={<IconRefresh size={13} />} onClick={load}>
                                Retry
                            </AppButton>
                        )}
                    />
                )}
                {showEmpty && (
                    <EntityEmptyState
                        title={hasFilters ? 'No orders match your filters' : 'No orders yet'}
                        hint={hasFilters
                            ? 'Try a shorter search or clear one of the filters.'
                            : (isVendor
                                ? 'Orders sent to you by showroom managers will appear here.'
                                : 'Add approved products to a cart from Product Review to create your first order.')}
                    />
                )}

                {rows.length > 0 && (
                    <div className={`entity-list vol-list${busy ? ' is-busy' : ''}`}
                         role="list" aria-busy={busy || undefined}>
                        {rows.map((row) => (
                            <article
                                key={row.id}
                                className="vol-card"
                                role="listitem"
                                tabIndex={0}
                                onClick={() => openPeek(row.id)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                        e.preventDefault();
                                        openPeek(row.id);
                                    }
                                }}
                                aria-label={`Open peek for ${row.order_no}`}
                            >
                                <div className="vol-card__thumb" aria-hidden>
                                    {row.cover_photo_url ? (
                                        <SafeProductImg src={row.cover_photo_url} alt="" />
                                    ) : (
                                        <span className="vol-card__thumb-empty"><IconBox size={20} /></span>
                                    )}
                                </div>
                                <div className="vol-card__body">
                                    <div className="vol-card__eyebrow">
                                        {row.order_no}
                                        {!isVendor && row.vendor_name && <> · {row.vendor_name}</>}
                                    </div>
                                    <div className="vol-card__title">
                                        {row.item_count} item{row.item_count === 1 ? '' : 's'}
                                        {row.branch_code && <> · {row.branch_code}</>}
                                    </div>
                                    <div className="vol-card__meta">
                                        <span>{new Date(row.created_at).toLocaleString()}</span>
                                        {row.sent_at && (<><span>·</span><span>sent {new Date(row.sent_at).toLocaleDateString()}</span></>)}
                                    </div>
                                </div>
                                <span className={`pill ${STATUS_TONE[row.status] || 'pill-muted'} vol-card__status`}>
                                    {row.status_display}
                                </span>
                            </article>
                        ))}
                    </div>
                )}

                {rows.length > 0 && data.pagination.total > 0 && (
                    <AppPagination
                        currentPage={data.pagination.page}
                        totalPages={data.pagination.pages}
                        totalItems={data.pagination.total}
                        pageSize={data.pagination.perPage}
                        onPageChange={setPage}
                        onPageSizeChange={(value) => { setPage(1); setPerPage(value); }}
                    />
                )}
            </div>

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

            <style>{`
                .vol-list { display: flex; flex-direction: column; gap: var(--space-2); }
                .vol-card {
                    display: grid;
                    grid-template-columns: 56px 1fr auto;
                    align-items: center;
                    gap: var(--space-3);
                    padding: var(--space-2-5, 10px) var(--space-3);
                    background: var(--surface);
                    border: var(--app-border-width, 1px) solid var(--border);
                    border-radius: var(--radius-md);
                    cursor: pointer;
                    transition: border-color 0.18s var(--ease-ios, ease),
                                box-shadow 0.18s var(--ease-ios, ease),
                                transform 0.18s var(--ease-ios, ease);
                    text-align: left;
                }
                .vol-card:hover {
                    border-color: var(--gold, #c5a572);
                    box-shadow: 0 4px 14px -8px rgba(0,0,0,0.18);
                }
                .vol-card:focus-visible {
                    outline: none;
                    box-shadow: 0 0 0 2px var(--gold, #c5a572);
                }
                .vol-card__thumb {
                    width: 56px; height: 56px;
                    border-radius: var(--radius-xs, 6px);
                    overflow: hidden;
                    background: var(--bg-soft);
                    border: 1px solid var(--border);
                    display: flex; align-items: center; justify-content: center;
                }
                .vol-card__thumb img { width: 100%; height: 100%; object-fit: cover; }
                .vol-card__thumb .safe-img--empty {
                    width: 100%; height: 100%;
                    display: flex; align-items: center; justify-content: center;
                    font-size: 9px; color: var(--text-muted); text-align: center;
                }
                .vol-card__thumb-empty {
                    color: var(--text-muted);
                    display: inline-flex; align-items: center; justify-content: center;
                }
                .vol-card__body { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
                .vol-card__eyebrow {
                    font-size: 11px; letter-spacing: 0.04em;
                    color: var(--text-muted); font-weight: 600;
                    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
                }
                .vol-card__title {
                    font-size: var(--fs-body, 14px);
                    color: var(--text);
                    line-height: 1.25;
                    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
                }
                .vol-card__meta {
                    margin-top: 2px;
                    font-size: 11px; color: var(--text-muted);
                    display: flex; gap: 4px; flex-wrap: wrap; align-items: center;
                }
                .vol-card__status { white-space: nowrap; font-size: 11px; }

                @media (max-width: 640px) {
                    .vol-card {
                        grid-template-columns: 48px 1fr;
                        grid-template-rows: auto auto;
                    }
                    .vol-card__thumb { width: 48px; height: 48px; }
                    .vol-card__status {
                        grid-column: 1 / -1; grid-row: 2;
                        justify-self: start;
                    }
                }
            `}</style>
        </div>
    );
};

export default VendorOrdersList;
