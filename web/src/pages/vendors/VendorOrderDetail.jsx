/* Order detail page — works for both manager and vendor mode.
 * Backend endpoint flips on req.user.role; frontend just picks the
 * right method via useAuth(). Includes the timeline panel.
 *
 * .vnx redesign: header bar (back · order chip · status pill · actions)
 * → items grid + sidebar (vendor / branch / dates / remarks / timeline).
 * ONE BrandLoader gated on `!order`, states null-reset on :id change.
 * Action visibility gates and the remarks ConfirmDialog are unchanged.
 */
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { vendorOrderApi } from '../../api/vendorOrder.api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useApiQueries } from '../../hooks/useApiQuery.js';
import { queryClient } from '../../api/queryClient.js';
import { AppTextarea, AppButton, AppPagination, BrandLoader, BulkActionBar } from '../../components/shared/index.js';
import { useClientPager } from '../../components/shared/useClientPager.js';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { PhotoLightbox } from '../../components/ui/PhotoLightbox.jsx';
import { SafeProductImg } from '../../components/vendor/SafeProductImg.jsx';
import { OrderStockReconciliation } from '../../components/vendor/OrderStockReconciliation.jsx';
import { IconRefresh, IconCheck, IconX, IconArrowL, IconDownload, IconTrash } from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { canApproveVendorOrders, isShowroomOrderRole } from '../../utils/permissions.js';
import { ConfirmWithReasonDialog } from '../../components/ui/ConfirmWithReasonDialog.jsx';
import { useRealTimeEvents } from '../../realtime/useRealTimeEvents.js';

import '../../styles/vendors-pages.css';

/* Locked order-state tones (vnx-pill). */
const STATUS_TONE = {
    draft_cart:           'slate',
    pending_approval:     'violet',
    rejected_by_approver: 'rose',
    sent_to_vendor:       'amber',
    confirmed_by_vendor:  'indigo',
    rejected_by_vendor:   'rose',
    cancelled_by_manager: 'slate',
    completed:            'emerald',
};

const ORDER_REJECT_PRESETS = [
    'Stock already available at the showroom — order not required.',
    'Quantity is too high for current sales at this branch.',
    'Wrong vendor for these items — raise with the assigned vendor.',
    'This month\u2019s buying budget is already committed.',
];

const ORDER_EDIT_EVENTS = ['order.items_removed', 'order.approved', 'order.rejected_by_approver',
    'order.sent_to_vendor', 'order.confirmed_by_vendor', 'order.rejected_by_vendor',
    'order.cancelled_by_manager', 'order.completed'];

const CAT_SLUG_ALIAS = { diamond: 'diamond-jewellery', antique: 'pjws' };
const catLabel = (v) => v === 'gold-plain' ? 'Gold Plain'
    : ['diamond', 'diamond-jewellery'].includes(v) ? 'Diamond Jewellery'
        : ['antique', 'pjws'].includes(v) ? 'PJWS Jewellery' : v;

const itemQuantity = (value) => {
    const quantity = Number(value);
    return Number.isInteger(quantity) && quantity > 0 ? quantity : 1;
};

const finiteMetric = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
};

const formatMetric = (value, unit) => {
    const number = finiteMetric(value);
    return number === null ? '—' : `${number.toLocaleString('en-IN', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    })} ${unit}`;
};

/* Summary figures are order-wide totals, so a zero means "this category
   carries none of that measure" — printing "0.00 g" there reads as a real
   quantity. Carat gets a third decimal; stones are bought that finely. */
const summaryAmount = (value, unit) => {
    const number = finiteMetric(value);
    if (number === null || number === 0) return '—';
    const digits = unit === 'ct' ? 3 : 2;
    return `${number.toLocaleString('en-IN', {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
    })} ${unit}`;
};

export const VendorOrderDetail = () => {
    const { user } = useAuth();
    const isVendor = user?.role === 'vendor';
    const { id } = useParams();
    const navigate = useNavigate();

    const [loadError, setLoadError] = useState('');

    /* Action modals */
    const [actionModal, setActionModal] = useState({ open: false, kind: null });
    const [actionRemarks, setActionRemarks] = useState('');
    const [actionBusy, setActionBusy] = useState(false);
    /* Approval rejection is terminal and needs a typed reason — the shared
       reason dialog, not the plain confirm with an optional textarea. */
    const [rejectApprovalOpen, setRejectApprovalOpen] = useState(false);
    /* Which download is in flight — 'xlsx' | 'pdf' | 'zip' | `item-<line>` |
       null. A single key (rather than a boolean per control) keeps the
       buttons mutually exclusive without four pieces of state. */
    const [busyDownload, setBusyDownload] = useState(null);
    const [lightboxIdx, setLightboxIdx] = useState(null);
    const selectionKey = `${user?.role}:${id}`;
    const currentSelectionKey = useRef(selectionKey);
    currentSelectionKey.current = selectionKey;
    const [itemSelection, setItemSelection] = useState({ key: selectionKey, ids: new Set() });
    const [removeModal, setRemoveModal] = useState(null);
    const [removeBusy, setRemoveBusy] = useState(false);
    const [removeError, setRemoveError] = useState('');
    const removalInFlight = useRef(false);
    const itemsHeadingRef = useRef(null);

    /* Order + timeline read (React Query). Keyed by :id + role so a route
       param change refetches and the single BrandLoader fires again — no
       manual setOrder(null)-on-id-change effect needed. data is null until
       the first success (RULEBOOK §5 loader gate stays on `!order`). */
    const coreQ = useApiQueries([
        { key: ['vendors', 'order', { id, mine: isVendor }],
          fetcher: () => (isVendor ? vendorOrderApi.getMine(id) : vendorOrderApi.get(id)).then((r) => r.data) },
        { key: ['vendors', 'order-timeline', { id, mine: isVendor }],
          fetcher: () => (isVendor ? vendorOrderApi.timelineMine(id) : vendorOrderApi.timeline(id)).then((r) => r.data || []) },
    ]);
    const [order, timelineData] = coreQ.results;
    const timeline = timelineData || [];
    /* useApiQueries returns `data ?? null` per query, so a FAILED timeline read
       arrived as null and rendered "No events yet." — telling the operator this
       order has no history when the request simply failed. An order that loaded
       while its timeline did not is the tell. */
    const timelineFailed = Boolean(order) && timelineData == null;
    const itemPager = useClientPager(order?.items || []);
    const canRemoveItems = !isVendor && canApproveVendorOrders(user) && order?.can_remove_items === true;
    const selectedItems = canRemoveItems && itemSelection.key === selectionKey
        ? (order?.items || []).filter((item) => itemSelection.ids.has(item.id)) : [];
    const selectedItemIds = new Set(selectedItems.map((item) => item.id));
    const removalOpen = removeModal?.key === selectionKey;

    const clearItemSelection = () => setItemSelection({ key: selectionKey, ids: new Set() });
    const toggleItem = (itemId, checked) => setItemSelection((previous) => {
        const ids = new Set(previous.key === selectionKey ? previous.ids : []);
        if (checked) ids.add(itemId); else ids.delete(itemId);
        return { key: selectionKey, ids };
    });
    const openRemoval = (items) => {
        if (!canRemoveItems || !items.length || removeBusy || actionBusy || busyDownload) return;
        setRemoveError('');
        setRemoveModal({ key: selectionKey, items });
    };
    const confirmRemoval = async (reason) => {
        if (!removalOpen || removalInFlight.current) return;
        if (busyDownload) return;
        if (!canRemoveItems) {
            setRemoveError('This order can no longer be edited. Close this dialog and refresh the order.');
            return;
        }
        const requestId = id;
        const requestKey = selectionKey;
        const items = removeModal.items;
        removalInFlight.current = true;
        setRemoveBusy(true);
        setRemoveError('');
        try {
            const response = await vendorOrderApi.removeItems(requestId, items.map((item) => item.id), reason);
            /* Cancel any older read before publishing the committed server result. */
            await queryClient.cancelQueries({ queryKey: ['vendors', 'order', { id: requestId, mine: false }] });
            queryClient.setQueryData(['vendors', 'order', { id: requestId, mine: false }], response.data);
            for (const key of ['order', 'order-timeline', 'orders', 'order-stats', 'order-analytics', 'products', 'my-products']) {
                queryClient.invalidateQueries({ queryKey: ['vendors', key] });
            }
            if (currentSelectionKey.current === requestKey) {
                setRemoveModal(null);
                const removedIds = new Set(items.map((item) => item.id));
                setItemSelection((previous) => previous.key === requestKey
                    ? { key: requestKey, ids: new Set([...previous.ids].filter((itemId) => !removedIds.has(itemId))) }
                    : previous);
                setLightboxIdx(null);
                toast.success(response.data?.status === 'cancelled_by_manager'
                    ? 'All items removed. Order cancelled; history retained.'
                    : `${items.length} item${items.length === 1 ? '' : 's'} removed from the order.`);
            }
        } catch (err) {
            if (currentSelectionKey.current === requestKey) {
                setRemoveError(getApiErrorMessage(err, 'Could not remove items. Your selection and reason are kept; try again.'));
                if ([403, 404, 409].includes(err.response?.status)) load();
            }
        } finally {
            removalInFlight.current = false;
            setRemoveBusy(false);
        }
    };

    usePageHeaderSet({
        label: isVendor ? 'Vendor Portal' : 'Vendors',
        title: order ? `Order ${order.order_no}` : 'Order',
        tag: isVendor
            ? 'Review the items and confirm or reject the order.'
            : 'Send to vendor, cancel, or mark complete once delivered.',
    });

    /* refetch both order + timeline (mutations + Retry button). */
    const load = () => coreQ.refetchAll();
    useRealTimeEvents(ORDER_EDIT_EVENTS, (event) => {
        if (String(event?.payload?.order_id) === String(id)) load();
    });

    /* Surface load failures as a toast the way the old loader did. */
    useEffect(() => { if (coreQ.error) { setLoadError(coreQ.error); toast.error(coreQ.error); } }, [coreQ.error]);

    /* New route param → reset transient UI (lightbox) + clear any stale
       error from a previous order. Data refetch is handled by the id being
       part of the query key above. */
    useEffect(() => {
        setLightboxIdx(null);
        setLoadError('');
        itemPager.setPage(1);
    // itemPager.setPage is stable React state dispatch; route id is the reset key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id]);

    useEffect(() => {
        setItemSelection({ key: selectionKey, ids: new Set() });
        setRemoveModal(null);
        setRemoveError('');
    }, [selectionKey]);

    const openAction = (kind) => {
        setActionModal({ open: true, kind });
        setActionRemarks('');
    };

    const onConfirmAction = async () => {
        const kind = actionModal.kind;
        if (!kind) return;
        if (kind === 'reject' && !actionRemarks.trim()) {
            toast.error('Reject reason is required.');
            return;
        }
        setActionBusy(true);
        try {
            const map = {
                send:    () => vendorOrderApi.send(id, actionRemarks.trim() || null),
                approve: () => vendorOrderApi.approve(id, actionRemarks.trim() || null),
                cancel:  () => vendorOrderApi.cancel(id, actionRemarks.trim() || null),
                complete:() => vendorOrderApi.complete(id, actionRemarks.trim() || null),
                confirm: () => vendorOrderApi.confirmMine(id, actionRemarks.trim() || null),
                reject:  () => vendorOrderApi.rejectMine(id, actionRemarks.trim()),
            };
            await map[kind]();
            toast.success('Order updated.');
            setActionModal({ open: false, kind: null });
            load();
            /* Order status changed → refresh any orders list / analytics
               that may be cached so they reflect the new state. */
            queryClient.invalidateQueries({ queryKey: ['vendors', 'orders'] });
            queryClient.invalidateQueries({ queryKey: ['vendors', 'order-stats'] });
            queryClient.invalidateQueries({ queryKey: ['vendors', 'order-analytics'] });
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Action failed.'));
        } finally { setActionBusy(false); }
    };

    /* One download pipeline for Excel, the order PDF, a single item's PDF and
       the all-items ZIP. `key` drives which control shows its busy state, so
       downloading item 7 never freezes the header buttons.

       Large orders are slow on purpose — a 324-line PDF takes ~10s to render
       and its ZIP is ~9 MB — hence the explicit busy labels rather than an
       optimistic "Saved!". */
    const runDownload = async ({ key, fetcher, filename, success, failure }) => {
        if (busyDownload || removalInFlight.current) return;
        setBusyDownload(key);
        try {
            const blob = await fetcher();
            if (!blob || (typeof blob.size === 'number' && blob.size === 0)) {
                toast.error('That file came back empty. Try again.');
                return;
            }

            const objectUrl = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = objectUrl;
            link.download = filename;
            document.body.appendChild(link);
            try {
                link.click();
            } finally {
                link.remove();
                window.setTimeout(() => URL.revokeObjectURL(objectUrl), 100);
            }
            toast.success(success);
        } catch (err) {
            toast.error(getApiErrorMessage(err, failure));
        } finally {
            setBusyDownload(null);
        }
    };

    const downloadExcel = () => runDownload({
        key: 'xlsx',
        fetcher: () => vendorOrderApi.exportMineXlsx(id),
        filename: `vendor-order-${order.order_no}.xlsx`,
        success: 'Order Excel downloaded.',
        failure: 'Could not download the order Excel. Try again.',
    });

    const downloadOrderPdf = () => runDownload({
        key: 'pdf',
        fetcher: () => (isVendor ? vendorOrderApi.exportMinePdf(id) : vendorOrderApi.exportPdf(id)),
        filename: `vendor-order-${order.order_no}.pdf`,
        success: 'Order PDF downloaded.',
        failure: 'Could not download the order PDF. Try again.',
    });

    const downloadItemsZip = () => runDownload({
        key: 'zip',
        fetcher: () => (isVendor ? vendorOrderApi.exportMineItemsZip(id) : vendorOrderApi.exportItemsZip(id)),
        filename: `vendor-order-${order.order_no}-items.zip`,
        success: 'All item PDFs downloaded.',
        failure: 'Could not build the item PDFs. Try again.',
    });

    const downloadItemPdf = (item, line) => runDownload({
        key: `item-${line}`,
        fetcher: () => (isVendor
            ? vendorOrderApi.exportMineItemPdf(id, line, item.id)
            : vendorOrderApi.exportItemPdf(id, line, item.id)),
        filename: `${order.order_no}-item-${String(line).padStart(3, '0')}.pdf`,
        success: `Item ${line} PDF downloaded.`,
        failure: 'Could not download that item. Try again.',
    });

    if (loadError && !order) {
        return (
            <div className="page vnx">
                <div className="vnx-empty" role="alert">
                    <strong>Could not load order</strong>
                    {loadError || 'Order not found.'}
                    <div style={{ marginTop: 10 }}>
                        <AppButton variant="secondary" size="sm" icon={<IconRefresh size={13} />} onClick={load}>
                            Retry
                        </AppButton>
                    </div>
                </div>
            </div>
        );
    }

    /* ONE BrandLoader for the page, gated on data EXISTENCE. */
    if (!order) {
        return (
            <div className="page vnx">
                <BrandLoader label="Loading order…" className="vnx-pageloader" />
            </div>
        );
    }

    /* Action visibility — gated by role + current status */
    const isApprover = canApproveVendorOrders(user);
    const isShowroom = isShowroomOrderRole(user);
    const canSend     = !isVendor && !isShowroom && order.status === 'draft_cart';
    /* draft_cart included for the showroom too — see OrderPeekDrawer. */
    const canCancel   = !isVendor && (isShowroom
        ? ['draft_cart', 'pending_approval'].includes(order.status)
        : ['draft_cart', 'pending_approval', 'sent_to_vendor'].includes(order.status));
    const canComplete = !isVendor && !isShowroom && order.status === 'confirmed_by_vendor';
    const canApprove  = !isVendor && isApprover && order.status === 'pending_approval';
    const canConfirm  = isVendor  && order.status === 'sent_to_vendor';
    const canReject   = isVendor  && order.status === 'sent_to_vendor';

    const totalPcs = (order.items || []).reduce((sum, item) => sum + itemQuantity(item.quantity), 0);
    /* Line numbers are absolute across the whole order, not per page — they
       must match the "Item N" on the PDF and the archive entry name, so they
       come from the full item list rather than the pager's slice. */
    const lineByItemId = new Map((order.items || []).map((item, index) => [item.id, index + 1]));
    /* Category → product rollup comes from the API (same numbers the Excel
       and PDF print); older cached responses may predate it. */
    const summary = order.summary || { totals: null, categories: [] };
    const vendorInstructions = order.order_type === 'replacement'
        ? order.vendor_instructions || order.manager_remarks
        : order.manager_remarks;
    const vendorReplyLabel = order.status === 'rejected_by_vendor' ? 'Vendor rejection' : 'Vendor reply';

    return (
        <div className="page vnx">
            <div className="order-detail-wrap">
                {/* Header bar */}
                <div className="order-detail-header">
                    <div className="order-detail-header__left">
                        <AppButton variant="ghost" size="sm" icon={<IconArrowL size={13} />} onClick={() => navigate(-1)}>
                            Back
                        </AppButton>
                        <div>
                            <div className="order-detail-header__eyebrow">Order</div>
                            <div className="order-detail-header__title">{order.order_no}</div>
                        </div>
                        <span className={`vnx-pill vnx-pill--${STATUS_TONE[order.status] || 'slate'}`}>
                            {order.status_display}
                        </span>
                        {order.order_type === 'replacement' && (
                            <span className="vnx-pill vnx-pill--indigo">Replacement Order</span>
                        )}
                    </div>
                    <div className="order-detail-header__actions">
                        {isVendor && (
                            <AppButton
                                variant="secondary"
                                size="sm"
                                icon={<IconDownload size="var(--icon-sm)" />}
                                loading={busyDownload === 'xlsx'}
                                disabled={removeBusy || (!!busyDownload && busyDownload !== 'xlsx')}
                                onClick={downloadExcel}
                            >
                                {busyDownload === 'xlsx' ? 'Downloading…' : 'Excel'}
                            </AppButton>
                        )}
                        {/* PDF is available to staff and vendor alike — the
                            manager side previously had no download at all. */}
                        <AppButton
                            variant="secondary"
                            size="sm"
                            icon={<IconDownload size="var(--icon-sm)" />}
                            loading={busyDownload === 'pdf'}
                            disabled={removeBusy || (!!busyDownload && busyDownload !== 'pdf')}
                            onClick={downloadOrderPdf}
                        >
                            {busyDownload === 'pdf' ? 'Building…' : 'Order PDF'}
                        </AppButton>
                        {(order.items?.length || 0) > 0 && (
                            <AppButton
                                variant="secondary"
                                size="sm"
                                icon={<IconDownload size="var(--icon-sm)" />}
                                loading={busyDownload === 'zip'}
                                disabled={removeBusy || (!!busyDownload && busyDownload !== 'zip')}
                                onClick={downloadItemsZip}
                                title={`One PDF per item (${order.items.length}), zipped together`}
                            >
                                {busyDownload === 'zip' ? 'Building…' : 'All items (ZIP)'}
                            </AppButton>
                        )}
                        {canSend     && <AppButton variant="primary" size="sm" icon={<IconCheck size={13} />} onClick={() => openAction('send')}>Send to vendor</AppButton>}
                        {/* Placed with the actions so an approver cannot miss
                            it on the way to the Approve button. */}
                        {!isVendor && (order.item_warnings || []).length > 0 && (
                            <span className="vnx-pill vnx-pill--amber" title={order.item_warnings.map((w) => `${w.name || 'Item'}: ${w.issue === 'not_approved' ? 'no longer in the catalog' : `only ${w.stock_pcs} left, ${w.requested} requested`}`).join(' · ')}>
                                {order.item_warnings.length} item{order.item_warnings.length === 1 ? '' : 's'} changed since raised
                            </span>
                        )}
                        {canApprove  && <AppButton variant="primary" size="sm" icon={<IconCheck size={13} />} onClick={() => openAction('approve')}>Approve &amp; send to vendor</AppButton>}
                        {canApprove  && <AppButton variant="secondary" size="sm" icon={<IconX size={13} />} className="is-danger-subtle" onClick={() => setRejectApprovalOpen(true)}>Reject</AppButton>}
                        {canComplete && <AppButton variant="primary" size="sm" icon={<IconCheck size={13} />} onClick={() => openAction('complete')}>Mark completed</AppButton>}
                        {canConfirm  && <AppButton variant="primary" size="sm" icon={<IconCheck size={13} />} onClick={() => openAction('confirm')}>Confirm order</AppButton>}
                        {canReject   && <AppButton variant="secondary" size="sm" icon={<IconX size={13} />} className="is-danger-subtle" onClick={() => openAction('reject')}>Reject</AppButton>}
                        {canCancel   && <AppButton variant="secondary" size="sm" icon={<IconX size={13} />} className="is-danger-subtle" onClick={() => openAction('cancel')}>Cancel order</AppButton>}
                    </div>
                </div>

                <OrderStockReconciliation order={order} onSaved={(updated) => {
                    if (updated) queryClient.setQueryData(['vendors', 'order', { id, mine: isVendor }], updated);
                    for (const key of ['order', 'order-timeline', 'orders', 'order-stats', 'products']) {
                        queryClient.invalidateQueries({ queryKey: ['vendors', key] });
                    }
                    queryClient.invalidateQueries({ queryKey: ['stock'] });
                }} />

                {/* 2-column body: items grid + sidebar */}
                <div className="order-detail-body">
                    {/* ─── Main column: items ─────────────────────────────── */}
                    <div className="order-detail-main">
                        {/* Category rollup — a 324-line order can't be read
                            item by item; this answers "how much gold, how many
                            carats, how many rings" in one look. */}
                        {summary.categories.length > 0 && (
                            <div className="order-side-card order-summary">
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                                    <div className="order-side-card__eyebrow">Category Summary</div>
                                    {summary.totals && (
                                        <span className="vnx-pill vnx-pill--slate">
                                            {summary.totals.lines} line{summary.totals.lines === 1 ? '' : 's'} · {summary.totals.pieces} pcs
                                        </span>
                                    )}
                                </div>

                                <div className="order-summary__cats">
                                    {summary.categories.map((cat) => (
                                        <div key={cat.key} className="order-summary__cat">
                                            <div className="order-summary__cathead">
                                                <span className={`vnx-cat vnx-cat--${cat.key}`}>{cat.label}</span>
                                                <span className="order-summary__headline">
                                                    {/* Diamond is bought by carat, gold and PJWS by weight. */}
                                                    {cat.measure === 'carat'
                                                        ? summaryAmount(cat.diamondCarat, 'ct')
                                                        : summaryAmount(cat.netWeight, 'g')}
                                                </span>
                                                <span className="order-summary__pcs">{cat.pieces} pcs</span>
                                            </div>

                                            <div className="order-summary__rows" role="table" aria-label={`${cat.label} products`}>
                                                <div className="order-summary__row order-summary__row--head" role="row">
                                                    <span role="columnheader">Product</span>
                                                    <span role="columnheader">Pcs</span>
                                                    <span role="columnheader">Net wt</span>
                                                    <span role="columnheader">{cat.measure === 'carat' ? 'Carat' : 'Gross wt'}</span>
                                                </div>
                                                {cat.products.map((product) => (
                                                    <div key={product.name} className="order-summary__row" role="row">
                                                        <span role="cell" title={product.name}>{product.name}</span>
                                                        <span role="cell">{product.pieces}</span>
                                                        <span role="cell">{summaryAmount(product.netWeight, 'g')}</span>
                                                        <span role="cell">
                                                            {cat.measure === 'carat'
                                                                ? summaryAmount(product.diamondCarat, 'ct')
                                                                : summaryAmount(product.grossWeight, 'g')}
                                                        </span>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        <div className="order-side-card">
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                                <div className="order-side-card__eyebrow" ref={itemsHeadingRef} tabIndex={-1} role="heading" aria-level={2}>Items</div>
                                <span className="vnx-pill vnx-pill--indigo">
                                    {order.items?.length || 0} item{order.items?.length === 1 ? '' : 's'} · {totalPcs} pcs
                                </span>
                            </div>
                            {canRemoveItems && (
                                <div className="order-items-selection" role="group" aria-label="Select order items">
                                    <span>Remove items individually or select several. Selection stays across pages.</span>
                                    <div className="order-items-selection__actions">
                                        <AppButton variant="secondary" size="sm" disabled={removeBusy || actionBusy || !!busyDownload || !itemPager.pageRows.length}
                                            onClick={() => setItemSelection({ key: selectionKey, ids: new Set([...selectedItemIds, ...itemPager.pageRows.map((item) => item.id)]) })}>
                                            Select this page
                                        </AppButton>
                                        <AppButton variant="ghost" size="sm" disabled={removeBusy || actionBusy || !!busyDownload || !order.items?.length}
                                            onClick={() => setItemSelection({ key: selectionKey, ids: new Set(order.items.map((item) => item.id)) })}>
                                            Select all {order.items?.length} items
                                        </AppButton>
                                    </div>
                                </div>
                            )}
                            {!order.items?.length && (
                                <div className="order-items-empty" role="status">
                                    <strong>No items in this order</strong>
                                    <span>{order.status === 'cancelled_by_manager' ? 'This order is cancelled. Item removal details are retained in the timeline.' : 'This order has no item lines.'}</span>
                                </div>
                            )}
                            <div className="order-item-grid" style={{ marginTop: 12 }}>
                                {itemPager.pageRows.map((item) => (
                                    <div key={item.id} className={`order-item-card${selectedItemIds.has(item.id) ? ' is-selected' : ''}`}>
                                        {canRemoveItems && (
                                            <div className="order-item-card__selection">
                                                <label className="order-item-select">
                                                    <input type="checkbox" checked={selectedItemIds.has(item.id)}
                                                        disabled={removeBusy || actionBusy || !!busyDownload}
                                                        onChange={(e) => toggleItem(item.id, e.target.checked)}
                                                        aria-label={`Select item ${lineByItemId.get(item.id)}: ${item.snapshot_name}`} />
                                                    <span>Select item {lineByItemId.get(item.id)}</span>
                                                </label>
                                                <AppButton variant="ghost" size="sm" icon={<IconTrash size={14} />}
                                                    disabled={removeBusy || actionBusy || !!busyDownload}
                                                    aria-label={`Remove item ${lineByItemId.get(item.id)}: ${item.snapshot_name}`}
                                                    onClick={() => openRemoval([item])}>Remove</AppButton>
                                            </div>
                                        )}
                                        <div className="order-item-card__photo"
                                             onClick={() => {
                                                 if (!item.primary_photo_url) return;
                                                 const photoIndex = (order.items || [])
                                                     .filter((entry) => entry.primary_photo_url)
                                                     .findIndex((entry) => entry.id === item.id);
                                                 if (photoIndex >= 0) setLightboxIdx(photoIndex);
                                             }}>
                                            <SafeProductImg src={item.primary_photo_url} alt={item.snapshot_name} />
                                        </div>
                                        <div className="order-item-card__body">
                                            <div className="order-item-card__head">
                                                <div className="order-item-card__title" title={item.snapshot_name}>
                                                    {item.snapshot_name}
                                                </div>
                                                <span className="vnx-code">× {itemQuantity(item.quantity)}</span>
                                                <AppButton variant="ghost" contentLayout="grid"
                                                    type="button"
                                                    className="order-item-card__pdf"
                                                    title={`Download item ${lineByItemId.get(item.id)} as PDF`}
                                                    aria-label={`Download ${item.snapshot_name} as PDF`}
                                                    disabled={!!busyDownload || removeBusy}
                                                    onClick={() => downloadItemPdf(item, lineByItemId.get(item.id))}
                                                >
                                                    {busyDownload === `item-${lineByItemId.get(item.id)}`
                                                        ? '…'
                                                        : <IconDownload size={12} />}
                                                </AppButton>
                                            </div>
                                            <div className="order-item-card__meta">
                                                <span className="vnx-code vnx-code--soft" title="Vendor Product Code">
                                                    Vendor Product Code: {item.snapshot_vendor_tag_id || '—'}
                                                </span>
                                                <span className={`vnx-cat vnx-cat--${CAT_SLUG_ALIAS[item.snapshot_master_category] || item.snapshot_master_category}`}>
                                                    {catLabel(item.snapshot_master_category)}
                                                </span>
                                            </div>
                                            <div className="order-item-card__weights">
                                                <span>Net <strong>{formatMetric(item.snapshot_net_weight, 'g')}</strong></span>
                                                <span>Gross <strong>{formatMetric(item.snapshot_gross_weight, 'g')}</strong></span>
                                                {itemQuantity(item.quantity) > 1 && finiteMetric(item.snapshot_net_weight) !== null && (
                                                    <span className="vnx-muted">
                                                        net total {formatMetric(finiteMetric(item.snapshot_net_weight) * itemQuantity(item.quantity), 'g')}
                                                    </span>
                                                )}
                                                {finiteMetric(item.snapshot_diamond_carat) !== null && (
                                                    <span>Diamond <strong>{formatMetric(item.snapshot_diamond_carat, 'ct')}</strong></span>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                ))}
                            </div>
                            <AppPagination
                                page={itemPager.page}
                                pageCount={itemPager.pages}
                                totalRecords={itemPager.filteredTotal}
                                onChange={itemPager.setPage}
                                ariaLabel="Order items pagination"
                            />
                            <BulkActionBar
                                selected={selectedItemIds}
                                totalAvailable={order.items?.length || 0}
                                onClear={removeBusy ? undefined : clearItemSelection}
                                className="order-items-bulk"
                                actions={[{ key: 'remove', label: 'Remove selected', icon: <IconTrash size={14} />,
                                    variant: 'danger', disabled: actionBusy || removeBusy || !!busyDownload, loading: removeBusy,
                                    onClick: () => openRemoval(selectedItems) }]}
                            />
                        </div>
                    </div>

                    {/* ─── Sidebar: vendor / dates / remarks / timeline ───── */}
                    <aside className="order-detail-side">
                        <div className="order-side-card">
                            <div className="order-side-card__eyebrow">Vendor</div>
                            <div className="order-side-card__title">{order.vendor_name}</div>
                            {order.contact_person && (
                                <div className="order-side-card__meta">Contact: {order.contact_person}</div>
                            )}
                            {order.vendor_email && (
                                <div className="order-side-card__meta">{order.vendor_email}</div>
                            )}
                            {order.vendor_mobile && (
                                <div className="order-side-card__meta">{order.vendor_mobile}</div>
                            )}
                        </div>

                        {order.branch_code && (
                            <div className="order-side-card">
                                <div className="order-side-card__eyebrow">Showroom</div>
                                <div className="order-side-card__title">{order.branch_code}</div>
                                {order.branch_name && (
                                    <div className="order-side-card__meta">{order.branch_name}</div>
                                )}
                                {!isVendor && order.created_by_name && (
                                    <div className="order-side-card__meta">Requested by {order.created_by_name}</div>
                                )}
                                {!isVendor && order.approved_by_name && (
                                    <div className="order-side-card__meta">
                                        {order.status === 'rejected_by_approver' ? 'Rejected' : 'Approved'} by {order.approved_by_name}
                                    </div>
                                )}
                            </div>
                        )}

                        <div className="order-side-card">
                            <div className="order-side-card__eyebrow">Dates</div>
                            <dl className="order-side-dates">
                                <DateRow label="Created"   value={order.created_at} />
                                {order.submitted_at && <DateRow label="Submitted for approval" value={order.submitted_at} />}
                                {order.sent_at      && <DateRow label="Sent"      value={order.sent_at} />}
                                {order.confirmed_at && <DateRow label="Confirmed" value={order.confirmed_at} />}
                                {order.rejected_at  && <DateRow label="Rejected"  value={order.rejected_at} />}
                                {order.cancelled_at && <DateRow label="Cancelled" value={order.cancelled_at} />}
                                {order.completed_at && <DateRow label="Completed" value={order.completed_at} />}
                            </dl>
                        </div>

                        {(vendorInstructions || order.vendor_remarks || (!isVendor && order.approval_reason)) && (
                            <div className="order-side-card">
                                <div className="order-side-card__eyebrow">Instructions &amp; Replies</div>
                                {!isVendor && order.approval_reason && (
                                    <div className="order-side-remark">
                                        <div className="order-side-card__meta">
                                            {order.status === 'rejected_by_approver' ? 'Approval rejected' : 'Approval note'}
                                        </div>
                                        <p>{order.approval_reason}</p>
                                    </div>
                                )}
                                {vendorInstructions && (
                                    <div className="order-side-remark">
                                        <div className="order-side-card__meta">
                                            {order.order_type === 'replacement' ? 'Vendor Instructions' : 'From Sunaar'}
                                        </div>
                                        <p>{vendorInstructions}</p>
                                    </div>
                                )}
                                {order.vendor_remarks && (
                                    <div className="order-side-remark">
                                        <div className="order-side-card__meta">{vendorReplyLabel}</div>
                                        <p>{order.vendor_remarks}</p>
                                    </div>
                                )}
                            </div>
                        )}

                        <div className="order-side-card">
                            <div className="order-side-card__eyebrow">
                                Timeline{timelineFailed ? '' : ` (${timeline.length})`}
                            </div>
                            {timelineFailed ? (
                                <div className="order-side-card__meta order-timeline-error" role="alert">
                                    <span>Timeline unavailable. This order&apos;s history could not be loaded.</span>
                                    <AppButton variant="secondary" size="sm" onClick={load} loading={coreQ.isFetching}>
                                        Retry
                                    </AppButton>
                                </div>
                            ) : timeline.length === 0 ? (
                                <div className="order-side-card__meta order-timeline-empty">
                                    No events yet.
                                </div>
                            ) : (
                                <ol className="order-timeline">
                                    {timeline.map((step) => (
                                        <li key={step.id}>
                                            <span className="order-timeline__dot" aria-hidden />
                                            <div>
                                                <div className="order-timeline__title">
                                                    {step.to_status_display}
                                                </div>
                                                <div className="order-timeline__when">
                                                    {new Date(step.created_at).toLocaleString()}
                                                    {step.actor_name && <> · {step.actor_name}</>}
                                                </div>
                                                {step.remarks && (
                                                    <div className="order-timeline__remarks">
                                                        {step.remarks}
                                                    </div>
                                                )}
                                            </div>
                                        </li>
                                    ))}
                                </ol>
                            )}
                        </div>
                    </aside>
                </div>
            </div>

            <PhotoLightbox
                open={lightboxIdx !== null}
                onClose={() => setLightboxIdx(null)}
                photos={(order.items || [])
                    .filter((it) => it.primary_photo_url)
                    .map((it) => ({ url: it.primary_photo_url, alt: it.snapshot_name, caption: `${it.snapshot_name} · ${it.snapshot_vendor_tag_id}` }))}
                index={lightboxIdx ?? 0}
                onIndexChange={setLightboxIdx}
            />

            <ConfirmWithReasonDialog
                open={removalOpen}
                title={`Remove ${removeModal?.items.length || 0} item${removeModal?.items.length === 1 ? '' : 's'} from ${order.order_no}?`}
                message={<>
                    <span className="order-removal-preview" tabIndex={0} role="region" aria-label="Items to remove">
                        {removeModal?.items.map((item) => (
                            <span key={item.id}>{item.snapshot_name} · {item.snapshot_vendor_tag_id || 'No product code'} · {itemQuantity(item.quantity)} pcs</span>
                        ))}
                    </span>
                    <span className="order-removal-note">
                        {removeModal?.items.length === order.items?.length
                            ? 'This removes every item and cancels the order. The removed items and your reason stay in its history.'
                            : 'The selected items will be removed from this order. The removed items and your reason stay in its history.'}
                    </span>
                    {removeError && <span className="order-removal-error" role="alert">{removeError}</span>}
                </>}
                reasonLabel="Reason for removal"
                fallbackFocusRef={itemsHeadingRef}
                confirmDisabled={!canRemoveItems}
                placeholder="Explain why these items are no longer needed…"
                confirmLabel={removeModal?.items.length === order.items?.length ? 'Remove all & cancel order' : 'Remove items'}
                tone="danger"
                busy={removeBusy}
                onCancel={() => !removeBusy && setRemoveModal(null)}
                onConfirm={confirmRemoval}
            />

            <ConfirmDialog
                open={actionModal.open}
                busy={actionBusy}
                tone={actionModal.kind === 'reject' || actionModal.kind === 'cancel' ? 'danger' : 'primary'}
                title={
                    actionModal.kind === 'send'     ? 'Send order to vendor?' :
                    actionModal.kind === 'approve'  ? `Approve order ${order.order_no}?` :
                    actionModal.kind === 'cancel'   ? 'Cancel this order?'    :
                    actionModal.kind === 'complete' ? 'Mark order as completed?' :
                    actionModal.kind === 'confirm'  ? 'Confirm this order?'   :
                    actionModal.kind === 'reject'   ? 'Reject this order?'    : ''
                }
                message={(
                    <div style={{ display: 'block' }}>
                        <span style={{ display: 'block', marginBottom: 8 }}>
                            {actionModal.kind === 'reject'
                                ? 'Tell the manager why you are rejecting. They will see this reason.'
                                : actionModal.kind === 'approve'
                                    ? `This sends it to ${order.vendor_name || 'the vendor'} right away${order.branch_code ? ` on behalf of ${order.branch_code}` : ''}. Remarks are optional and visible to the vendor.`
                                    : 'Add optional remarks (visible to the other side).'}
                        </span>
                        <AppTextarea autoGrow={false}
                            value={actionRemarks}
                            onChange={(_value, e) => setActionRemarks(e.target.value)}
                            rows={3}
                            placeholder={actionModal.kind === 'reject' ? 'Reason (required)' : 'Optional remarks'}
                            style={{ resize: 'vertical' }}
                        />
                    </div>
                )}
                confirmLabel={
                    actionModal.kind === 'reject'   ? 'Reject' :
                    actionModal.kind === 'cancel'   ? 'Cancel order' :
                    actionModal.kind === 'complete' ? 'Mark completed' :
                    actionModal.kind === 'confirm'  ? 'Confirm' :
                    actionModal.kind === 'send'     ? 'Send' :
                    actionModal.kind === 'approve'  ? 'Approve & send' : 'OK'
                }
                onCancel={() => !actionBusy && setActionModal({ open: false, kind: null })}
                onConfirm={onConfirmAction}
            />

            <ConfirmWithReasonDialog
                open={rejectApprovalOpen}
                title={`Reject order ${order.order_no}?`}
                message={`This is final — ${order.branch_code || 'the showroom'} has to raise a fresh order. ${order.vendor_name || 'The vendor'} is never notified.`}
                reasonLabel="Reason for rejection"
                presets={ORDER_REJECT_PRESETS}
                confirmLabel="Reject order"
                tone="danger"
                busy={actionBusy}
                onCancel={() => !actionBusy && setRejectApprovalOpen(false)}
                onConfirm={async (reason) => {
                    setRejectApprovalOpen(false);
                    setActionBusy(true);
                    try {
                        await vendorOrderApi.rejectApproval(id, reason);
                        toast.success('Order rejected.');
                        load();
                        queryClient.invalidateQueries({ queryKey: ['vendors', 'orders'] });
                    } catch (err) {
                        toast.error(getApiErrorMessage(err, 'Could not reject the order.'));
                    } finally {
                        setActionBusy(false);
                    }
                }}
            />
        </div>
    );
};

const DateRow = ({ label, value }) => (
    <>
        <dt>{label}</dt>
        <dd>{value ? new Date(value).toLocaleString() : '—'}</dd>
    </>
);

export default VendorOrderDetail;
