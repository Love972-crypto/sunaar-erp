/* ───────────────────────────────────────────────────────────────────────
   OrderPeekDrawer — side-drawer "peek" view for a single vendor order.

   Opens from VendorOrdersList row clicks. Shows everything the user
   needs to triage the order without leaving the list:
     - Status banner with order # and big pill
     - Vendor section (contact + email + mobile)
     - Branch section (if assigned)
     - Items summary (total count + scrollable list)
     - Remarks (manager + vendor)
     - Mini timeline of the last 5 status changes
     - Actions — only those the server lists in order.allowed_actions
       (backend vendorOrder.rules.js); no role/status gating here
     - "Open full detail →" link to the dedicated page

   Every action note goes through the shared ConfirmWithReasonDialog: a
   vendor rejection requires a labelled reason, the rest take optional
   remarks. Mark dispatched (owner decision, seventh batch) opens the shared
   DispatchOrderDrawer over this one — the same form as the detail page.
   No raw textarea, no inline px or hex.

   Lives in sync with the SSE stream — when a status change event for
   this order arrives we silently re-fetch so the drawer doesn't show
   stale state.
   ─────────────────────────────────────────────────────────────────── */

import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';

import { vendorOrderApi } from '../../api/vendorOrder.api.js';
import { invalidateOrderCapacityViews } from '../../api/queryClient.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useRealTimeEvents } from '../../realtime/useRealTimeEvents.js';
import { FormDrawer } from '../ui/FormDrawer.jsx';
import { AppButton, AppPagination, EntityEmptyState, EntitySkeletonList } from '../shared/index.js';
import { useClientPager } from '../shared/useClientPager.js';
import { SafeProductImg } from './SafeProductImg.jsx';
import {
    IconArrowR, IconCheck, IconRefresh, IconTruck, IconX,
} from '../ui/Icons.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { isShowroomOrderRole } from '../../utils/permissions.js';
import { ConfirmWithReasonDialog } from '../ui/ConfirmWithReasonDialog.jsx';
import { DispatchOrderDrawer } from './DispatchOrderDrawer.jsx';
/* The catalog-drift warning box (.opd-warn) lives in vendors-pages.css on
   Pearl warning tokens; importing it here keeps the drawer portable. */
import '../../styles/vendors-pages.css';

/* Order-state tones: the same semantic vnx-pill tones VendorOrderDetail.jsx
   uses, so a status reads the same in the drawer and on the full page.
   .vnx-pill is unscoped (vendors-pages.css, loaded by VendorOrdersList.jsx,
   this drawer's only consumer). */
const STATUS_TONE = {
    draft_cart:           'neutral',
    pending_approval:     'waiting',
    rejected_by_approver: 'danger',
    sent_to_vendor:       'warning',
    confirmed_by_vendor:  'info',
    /* In transit: despatched by the vendor, not yet received. */
    dispatched:           'transit',
    rejected_by_vendor:   'danger',
    cancelled_by_manager: 'neutral',
    completed:            'success',
};

/* OQ-10b (U199): approving an already-counted order whose norm scope is now
   over norm needs an audited approver note. The server says so with 409
   APPROVAL_OVER_NORM and details.reason_required; without that flag the
   refusal is only a message. */
const needsOverNormNote = (err) => err?.response?.status === 409
    && err?.response?.data?.code === 'APPROVAL_OVER_NORM'
    && err?.response?.data?.details?.reason_required === true;
const OVER_NORM_NOTE_COPY = 'Your note is audited and visible to the vendor.';

/* Catalog drift since the order was raised, in words. A missing stock count
   is "stock not recorded", never "only null left"; pieces other open orders
   hold are named (OQ-11 vendor availability). */
const pcs = (value) => `${Number(value).toLocaleString('en-IN')} pcs`;
const itemWarningText = (w) => {
    if (w.issue === 'not_approved') return 'no longer available in the catalog';
    if (w.stock_pcs == null) return `stock not recorded, ${pcs(w.requested)} requested`;
    if (w.issue === 'allocated_elsewhere') {
        const available = w.available_pcs == null ? 0 : w.available_pcs;
        const held = w.open_pcs == null ? 0 : w.open_pcs;
        return `${pcs(available)} free of ${pcs(w.stock_pcs)} — ${pcs(held)} held by other open orders, ${pcs(w.requested)} requested`;
    }
    return `only ${pcs(w.stock_pcs)} left, ${pcs(w.requested)} requested`;
};

const ORDER_EVENT_TYPES = [
    'order.pending_approval',
    'order.approved',
    'order.rejected_by_approver',
    'order.sent_to_vendor',
    'order.confirmed_by_vendor',
    'order.dispatched',
    'order.rejected_by_vendor',
    'order.cancelled_by_manager',
    'order.completed',
];

const ORDER_REJECT_PRESETS = [
    'Stock already available at the showroom — order not required.',
    'Quantity is too high for current sales at this branch.',
    'Wrong vendor for these items — raise with the assigned vendor.',
    'This month’s buying budget is already committed.',
];

/* The vendor refusing an order is a different act with different reasons. */
const VENDOR_REJECT_PRESETS = [
    'We cannot supply these items in the requested weight range.',
    'Our production is full for this delivery window.',
    'This design is no longer in production with us.',
    'The quantity is more than we can make in this window.',
];

/* Business time, always: IST regardless of where the vendor is reading. */
const DATE_TIME = new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Kolkata',
});

const fmtDateTime = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return DATE_TIME.format(d);
};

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

/* Tiny inline timeline (last 5). Re-uses the existing
   .order-timeline CSS already shipped with VendorOrderDetail. */
const MiniTimeline = ({ events }) => {
    if (!events?.length) {
        return <div className="opd-note">No events yet.</div>;
    }
    /* Show the most recent 5, newest at the top so the eye lands on
       the latest transition first. The backend orders ASC so we
       reverse here. */
    const recent = events.slice(-5).reverse();
    return (
        <ol className="order-timeline opd-mini">
            {recent.map((step) => (
                <li key={step.id}>
                    <span className="order-timeline__dot" aria-hidden />
                    <div>
                        <div className="opd-mini__title">
                            <strong>{step.to_status_display}</strong>
                        </div>
                        <div className="opd-mini__when">
                            {fmtDateTime(step.created_at)}
                            {step.actor_name && <> · {step.actor_name}</>}
                        </div>
                        {step.remarks && (
                            <div className="opd-mini__remarks">
                                {step.remarks}
                            </div>
                        )}
                    </div>
                </li>
            ))}
        </ol>
    );
};

export const OrderPeekDrawer = ({ orderId, open, onClose, onNavigateFull, onAfterMutation }) => {
    const { user } = useAuth();
    const isVendor = user?.role === 'vendor';

    const [order, setOrder]       = useState(null);
    const [timeline, setTimeline] = useState([]);
    const [loading, setLoading]   = useState(false);
    const [loadError, setLoadError] = useState('');

    const [actionModal, setActionModal] = useState({ open: false, kind: null });
    const [actionBusy, setActionBusy] = useState(false);
    /* Set when approve came back asking for the approver's note (OQ-10b):
       the server's own message, shown in the reopened approve dialog. */
    const [overNormNote, setOverNormNote] = useState('');
    const [dispatchOpen, setDispatchOpen] = useState(false);
    const itemPager = useClientPager(order?.items || []);

    useEffect(() => {
        if (open) itemPager.setPage(1);
        if (!open) setDispatchOpen(false);
    // State dispatch is stable; opening/order identity resets the item register.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, orderId]);

    const load = useCallback(async (silent = false) => {
        if (!orderId) return;
        if (!silent) setLoading(true);
        setLoadError('');
        try {
            const getFn  = isVendor ? vendorOrderApi.getMine      : vendorOrderApi.get;
            const tFn    = isVendor ? vendorOrderApi.timelineMine : vendorOrderApi.timeline;
            const [o, t] = await Promise.all([getFn(orderId), tFn(orderId)]);
            setOrder(o?.data || null);
            setTimeline(t?.data || []);
        } catch (err) {
            const m = getApiErrorMessage(err, 'Could not load order.');
            setLoadError(m);
            if (!silent) toast.error(m);
        } finally {
            if (!silent) setLoading(false);
        }
    }, [orderId, isVendor]);

    /* Open / orderId change → load fresh. Closing leaves the data in
       place so the slide-out animation doesn't show a flash of empty.
       The next open will overwrite. */
    useEffect(() => {
        if (open && orderId) load(false);
        /* eslint-disable-next-line react-hooks/exhaustive-deps */
    }, [open, orderId]);

    /* Live updates for the currently open order. Only refetch when
       the event payload's order_id matches — otherwise we'd thrash
       on every order across the whole tenant. */
    useRealTimeEvents(ORDER_EVENT_TYPES, useCallback((envelope) => {
        if (!open || !orderId) return;
        const pid = Number(envelope?.payload?.order_id);
        if (Number.isFinite(pid) && pid === Number(orderId)) {
            load(true);
        }
    }, [open, orderId, load]));

    const openAction = (kind) => { setOverNormNote(''); setActionModal({ open: true, kind }); };
    const closeAction = () => { setOverNormNote(''); setActionModal({ open: false, kind: null }); };

    /* Approval rejection is terminal and needs a typed reason, so it goes
       through its own instance of the shared reason dialog. */
    const [rejectApprovalOpen, setRejectApprovalOpen] = useState(false);
    const doRejectApproval = async (reason) => {
        if (!order) return;
        setActionBusy(true);
        try {
            await vendorOrderApi.rejectApproval(order.id, reason);
            toast.success('Order rejected.');
            /* Rejection releases the order's commitments. */
            invalidateOrderCapacityViews();
            await load(true);
            onAfterMutation?.();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not reject the order.'));
            if ([403, 409].includes(err?.response?.status)) { invalidateOrderCapacityViews(); await load(true); }
        } finally {
            setActionBusy(false);
        }
    };

    const onConfirmAction = async (reason) => {
        const kind = actionModal.kind;
        if (!kind || !order) return;
        const typed = (reason || '').trim();
        setActionBusy(true);
        try {
            const remarks = typed || null;
            const map = {
                send:     () => vendorOrderApi.send(order.id, remarks),
                approve:  () => vendorOrderApi.approve(order.id, remarks),
                cancel:   () => vendorOrderApi.cancel(order.id, remarks),
                complete: () => vendorOrderApi.complete(order.id, remarks),
                confirm:  () => vendorOrderApi.confirmMine(order.id, remarks),
                reject:   () => vendorOrderApi.rejectMine(order.id, typed),
            };
            await map[kind]();
            toast.success('Order updated.');
            closeAction();
            /* Send, approve, cancel and complete change commitments, which the
               norm allowance and stock norm views are computed from. */
            invalidateOrderCapacityViews();
            await load(true);
            onAfterMutation?.();
        } catch (err) {
            if (kind === 'approve' && needsOverNormNote(err)) {
                /* Over norm, already counted: reopen approve asking for the
                   audited note, and retry with what the approver types. */
                setOverNormNote(getApiErrorMessage(err, 'This order is over norm. Give an approval note to approve it.'));
                setActionModal({ open: true, kind: 'approve' });
                return;
            }
            /* Any other refusal (including 403 APPROVAL_OVER_NORM_PERMISSION_REQUIRED
               and an over-norm refusal that cannot take a note) as it comes. */
            toast.error(getApiErrorMessage(err, 'Action failed.'));
            /* 409/403: the order moved on (or the matrix refused this role).
               Re-read so the footer re-derives from fresh allowed_actions.
               Whoever moved it also moved its commitments. */
            if ([403, 409].includes(err?.response?.status)) { invalidateOrderCapacityViews(); load(true); }
        } finally {
            setActionBusy(false);
        }
    };

    /* Action availability comes ONLY from the server's allowed_actions — the
       same transition matrix VendorOrderDetail.jsx reads and the mutation
       re-checks under FOR UPDATE. A showroom send lands in the approval queue
       (never in front of the vendor), and a showroom can still clear its own
       stuck draft, because the matrix says so, not because this file does. */
    const allowed = new Set(Array.isArray(order?.allowed_actions) ? order.allowed_actions : []);
    const canSend           = allowed.has('send');
    const canApprove        = allowed.has('approve');
    const canRejectApproval = allowed.has('reject_approval');
    const canCancel         = allowed.has('cancel');
    const canComplete       = allowed.has('complete');
    const canConfirm        = allowed.has('vendor_confirm');
    const canReject         = allowed.has('vendor_reject');
    const canDispatch       = allowed.has('vendor_dispatch');
    const hasActions  = canSend || canApprove || canRejectApproval || canCancel
        || canComplete || canConfirm || canReject || canDispatch;
    /* Wording only, never visibility. */
    const sendsForApproval = isShowroomOrderRole(user);

    const totalPcs = (order?.items || []).reduce((sum, item) => sum + itemQuantity(item.quantity), 0);
    const vendorInstructions = order?.order_type === 'replacement'
        ? order.vendor_instructions || order.manager_remarks
        : order?.manager_remarks;
    const vendorReplyLabel = order?.status === 'rejected_by_vendor' ? 'Vendor rejection' : 'Vendor reply';

    /* Completion is commercial, not physical: outstanding pieces stay
       committed until a receipt is verified and reflected in stock.
       outstanding_pcs is staff-only and absent on drafts and legacy orders. */
    const outstandingPcs = order?.outstanding_pcs == null || !Number.isFinite(Number(order?.outstanding_pcs))
        ? null
        : Number(order.outstanding_pcs);
    const completeMessage = outstandingPcs == null
        ? 'Marking completed does not receive stock. Committed pieces stay committed until receipts are verified and reflected in stock.'
        : `Marking completed does not receive stock. ${outstandingPcs.toLocaleString('en-IN')} pcs stay committed until receipts are verified and reflected in stock.`;

    const kind = actionModal.kind;
    const approveNeedsNote = kind === 'approve' && Boolean(overNormNote);
    const actionTitle = {
        send:     sendsForApproval ? 'Submit order for approval?' : 'Send order to vendor?',
        approve:  `Approve order ${order?.order_no || ''}?`,
        cancel:   'Cancel this order?',
        complete: 'Mark order as completed?',
        confirm:  'Confirm this order?',
        reject:   'Reject this order?',
    }[kind] || '';
    const actionMessage = {
        send:     sendsForApproval
            ? 'Head office reviews it before the vendor sees it. Remarks are optional and reach the vendor once it is approved.'
            : 'Remarks are optional and reach the vendor with the order.',
        approve:  approveNeedsNote
            ? `${overNormNote} ${OVER_NORM_NOTE_COPY}`
            : `This sends it to ${order?.vendor_name || 'the vendor'} right away${order?.branch_code ? ` on behalf of ${order.branch_code}` : ''}. Remarks are optional and visible to the vendor.`,
        cancel:   'Remarks are optional and visible to the other side.',
        complete: completeMessage,
        confirm:  'Remarks are optional and visible to the showroom.',
        reject:   'Tell the manager why you are rejecting. They will see this reason.',
    }[kind] || '';
    const actionConfirmLabel = {
        send:     sendsForApproval ? 'Submit' : 'Send',
        approve:  'Approve & send',
        cancel:   'Cancel order',
        complete: 'Mark completed',
        confirm:  'Confirm',
        reject:   'Reject',
    }[kind] || 'OK';

    const openFullButton = (
        <AppButton
            variant="ghost"
            size="sm"
            iconRight={<IconArrowR size={12} />}
            onClick={() => { onNavigateFull?.(order?.id); }}
        >
            Open full detail
        </AppButton>
    );

    const footer = (
        <div className="opd-foot">
            {openFullButton}
            <div className="opd-foot__actions">
                {canSend && (
                    <AppButton variant="primary" size="sm" icon={<IconCheck size={13} />}
                               onClick={() => openAction('send')}>
                        {sendsForApproval ? 'Submit for approval' : 'Send to vendor'}
                    </AppButton>
                )}
                {canApprove && (
                    <AppButton variant="primary" size="sm" icon={<IconCheck size={13} />}
                               onClick={() => openAction('approve')}>
                        Approve &amp; send to vendor
                    </AppButton>
                )}
                {canRejectApproval && (
                    <AppButton variant="secondary" size="sm" icon={<IconX size={13} />}
                               className="is-danger-subtle"
                               onClick={() => setRejectApprovalOpen(true)}>
                        Reject
                    </AppButton>
                )}
                {canComplete && (
                    <AppButton variant="primary" size="sm" icon={<IconCheck size={13} />}
                               onClick={() => openAction('complete')}>
                        Mark completed
                    </AppButton>
                )}
                {canConfirm && (
                    <AppButton variant="primary" size="sm" icon={<IconCheck size={13} />}
                               onClick={() => openAction('confirm')}>
                        Confirm
                    </AppButton>
                )}
                {canDispatch && (
                    <AppButton variant="primary" size="sm" icon={<IconTruck size={13} />}
                               onClick={() => setDispatchOpen(true)}>
                        Mark dispatched
                    </AppButton>
                )}
                {canReject && (
                    <AppButton variant="secondary" size="sm" icon={<IconX size={13} />}
                               className="is-danger-subtle"
                               onClick={() => openAction('reject')}>
                        Reject
                    </AppButton>
                )}
                {canCancel && (
                    <AppButton variant="secondary" size="sm" icon={<IconX size={13} />}
                               className="is-danger-subtle"
                               onClick={() => openAction('cancel')}>
                        Cancel
                    </AppButton>
                )}
            </div>
        </div>
    );

    return (
        <>
            <FormDrawer
                open={open}
                onClose={onClose}
                title={order ? `Order ${order.order_no}` : 'Order'}
                sub={order ? `Created ${fmtDateTime(order.created_at)} IST` : undefined}
                width={540}
                footer={hasActions ? footer : (
                    <div className="opd-foot opd-foot--ghost">
                        {openFullButton}
                    </div>
                )}
            >
                {loading && !order && (
                    <div className="opd-loading">
                        <EntitySkeletonList count={3} />
                    </div>
                )}

                {!loading && loadError && !order && (
                    <EntityEmptyState
                        title="Could not load order"
                        hint={loadError}
                        action={(
                            <AppButton variant="secondary" size="sm"
                                       icon={<IconRefresh size={13} />}
                                       onClick={() => load(false)}>
                                Retry
                            </AppButton>
                        )}
                    />
                )}

                {order && (
                    <div className="opd-body">
                        {/* ── Status banner ─────────────────────────────── */}
                        <div className="opd-banner">
                            <span className="opd-banner__eyebrow">Status</span>
                            <span className="opd-banner__pills">
                                {order.order_type === 'replacement' && (
                                    <span className="pill pill-mid opd-banner__pill">Replacement Order</span>
                                )}
                                <span className={`vnx-pill vnx-pill--${STATUS_TONE[order.status] || 'neutral'} opd-banner__pill`}>
                                    {order.status_display}
                                </span>
                            </span>
                        </div>

                        {/* ── Catalog drift ──────────────────────────────
                            Between submit and approve a product can be pulled
                            or run down. Shown, never blocking — the approver
                            decides (rejection is terminal, so a hard block
                            would strand the order). */}
                        {!isVendor && (order.item_warnings || []).length > 0 && (
                            <div className="opd-warn" role="status">
                                <strong>
                                    {order.item_warnings.length} item{order.item_warnings.length === 1 ? '' : 's'} changed since this was raised
                                </strong>
                                <ul>
                                    {order.item_warnings.map((w) => (
                                        <li key={w.product_id}>
                                            {w.name || 'Item'} — {itemWarningText(w)}
                                        </li>
                                    ))}
                                </ul>
                                <span>Approve anyway, or reject with a reason.</span>
                            </div>
                        )}

                        {/* ── Vendor ─────────────────────────────────────── */}
                        <section className="opd-section">
                            <h4 className="opd-section__title">Vendor</h4>
                            <div className="opd-section__body">
                                <div className="opd-row"><span>Name</span><strong>{order.vendor_name || '—'}</strong></div>
                                {order.contact_person && (
                                    <div className="opd-row"><span>Contact</span><span>{order.contact_person}</span></div>
                                )}
                                {order.vendor_email && (
                                    <div className="opd-row"><span>Email</span><span>{order.vendor_email}</span></div>
                                )}
                                {order.vendor_mobile && (
                                    <div className="opd-row"><span>Mobile</span><span>{order.vendor_mobile}</span></div>
                                )}
                            </div>
                        </section>

                        {/* ── Showroom + who raised it ───────────────────── */}
                        {(order.branch_code || order.created_by_name) && (
                            <section className="opd-section">
                                <h4 className="opd-section__title">Showroom</h4>
                                <div className="opd-section__body">
                                    {order.branch_code && (
                                        <div className="opd-row">
                                            <span>Code</span>
                                            <strong>{order.branch_code}</strong>
                                        </div>
                                    )}
                                    {order.branch_name && (
                                        <div className="opd-row">
                                            <span>Name</span>
                                            <span>{order.branch_name}</span>
                                        </div>
                                    )}
                                    {!isVendor && order.created_by_name && (
                                        <div className="opd-row">
                                            <span>Requested by</span>
                                            <strong>{order.created_by_name}</strong>
                                        </div>
                                    )}
                                    {!isVendor && (
                                        <div className="opd-row">
                                            <span>Placed on</span>
                                            <span>{fmtDateTime(order.created_at)}</span>
                                        </div>
                                    )}
                                </div>
                            </section>
                        )}

                        {/* ── Approval ───────────────────────────────────────
                            Only rendered once there is something to say, so an
                            admin's own direct order keeps the drawer short. */}
                        {!isVendor && order.approved_by_name && (
                            <section className="opd-section">
                                <h4 className="opd-section__title">Approval</h4>
                                <div className="opd-section__body">
                                    <div className="opd-row">
                                        <span>{order.status === 'rejected_by_approver' ? 'Rejected by' : 'Approved by'}</span>
                                        <strong>{order.approved_by_name}</strong>
                                    </div>
                                    <div className="opd-row">
                                        <span>Decided on</span>
                                        <span>{fmtDateTime(order.status === 'rejected_by_approver' ? order.rejected_at : order.sent_at)}</span>
                                    </div>
                                    {order.approval_reason && (
                                        <div className="opd-row">
                                            <span>{order.status === 'rejected_by_approver' ? 'Reason' : 'Note'}</span>
                                            <span>{order.approval_reason}</span>
                                        </div>
                                    )}
                                </div>
                            </section>
                        )}

                        {/* ── Dispatch (in transit) ──────────────────────── */}
                        {order.dispatched_at && (
                            <section className="opd-section">
                                <h4 className="opd-section__title">Dispatch</h4>
                                <div className="opd-section__body">
                                    <div className="opd-row">
                                        <span>Dispatched</span>
                                        <span>{fmtDateTime(order.dispatched_at) || '—'} IST</span>
                                    </div>
                                    {order.dispatch_reference && (
                                        <div className="opd-row">
                                            <span>Reference</span>
                                            <strong>{order.dispatch_reference}</strong>
                                        </div>
                                    )}
                                </div>
                            </section>
                        )}

                        {/* ── Items ──────────────────────────────────────── */}
                        <section className="opd-section">
                            <div className="opd-section__head">
                                <h4 className="opd-section__title">Items</h4>
                                <span className="pill pill-mid">
                                    {order.items?.length || 0} item{order.items?.length === 1 ? '' : 's'} · {totalPcs} pcs
                                </span>
                            </div>
                            <ul className="opd-items">
                                {itemPager.pageRows.map((it) => (
                                    <li key={it.id} className="opd-item">
                                        <div className="opd-item__thumb">
                                            <SafeProductImg src={it.primary_photo_url} alt={it.snapshot_name} />
                                        </div>
                                        <div className="opd-item__body">
                                            <div className="opd-item__name" title={it.snapshot_name}>
                                                {it.snapshot_name || '—'}
                                            </div>
                                            <div className="opd-item__meta">
                                                <span>Vendor Product Code: {it.snapshot_vendor_tag_id || '—'}</span>
                                                <span>Net {formatMetric(it.snapshot_net_weight, 'g')}</span>
                                                <span>Gross {formatMetric(it.snapshot_gross_weight, 'g')}</span>
                                                {finiteMetric(it.snapshot_diamond_carat) !== null && (
                                                    <span>Diamond {formatMetric(it.snapshot_diamond_carat, 'ct')}</span>
                                                )}
                                            </div>
                                        </div>
                                        <span className="pill pill-deep opd-item__qty">× {itemQuantity(it.quantity)}</span>
                                    </li>
                                ))}
                            </ul>
                            <AppPagination
                                page={itemPager.page}
                                pageCount={itemPager.pages}
                                totalRecords={itemPager.filteredTotal}
                                onChange={itemPager.setPage}
                                ariaLabel="Order items pagination"
                            />
                        </section>

                        {/* ── Remarks ────────────────────────────────────── */}
                        {(vendorInstructions || order.vendor_remarks) && (
                            <section className="opd-section">
                                <h4 className="opd-section__title">Instructions &amp; Replies</h4>
                                <div className="opd-section__body">
                                    {vendorInstructions && (
                                        <div className="opd-remark">
                                            <span className="opd-remark__from">
                                                {order.order_type === 'replacement' ? 'Vendor Instructions' : 'From Sunaar'}
                                            </span>
                                            <p>{vendorInstructions}</p>
                                        </div>
                                    )}
                                    {order.vendor_remarks && (
                                        <div className="opd-remark">
                                            <span className="opd-remark__from">{vendorReplyLabel}</span>
                                            <p>{order.vendor_remarks}</p>
                                        </div>
                                    )}
                                </div>
                            </section>
                        )}

                        {/* ── Mini timeline ──────────────────────────────── */}
                        <section className="opd-section">
                            <div className="opd-section__head">
                                <h4 className="opd-section__title">Recent activity</h4>
                                <span className="opd-section__count">{timeline.length}</span>
                            </div>
                            <MiniTimeline events={timeline} />
                        </section>
                    </div>
                )}
            </FormDrawer>

            {/* One labelled, counted note field for every row action. */}
            <ConfirmWithReasonDialog
                open={actionModal.open}
                busy={actionBusy}
                tone={kind === 'reject' || kind === 'cancel' ? 'danger' : 'primary'}
                title={actionTitle}
                message={actionMessage}
                reasonRequired={kind === 'reject' || approveNeedsNote}
                reasonLabel={kind === 'reject' ? 'Reason for rejecting'
                    : (approveNeedsNote ? 'Approval note (audited, visible to the vendor)' : 'Remarks (optional)')}
                placeholder={approveNeedsNote ? 'Why approve this order over norm? 3 to 1000 characters.' : undefined}
                maxLength={1000}
                presets={kind === 'reject' ? VENDOR_REJECT_PRESETS : []}
                confirmLabel={actionConfirmLabel}
                onCancel={() => !actionBusy && closeAction()}
                onConfirm={onConfirmAction}
            />

            {(canDispatch || dispatchOpen) && (
                <DispatchOrderDrawer
                    open={Boolean(open && dispatchOpen)}
                    order={order}
                    isVendor={isVendor}
                    onClose={() => setDispatchOpen(false)}
                    onDispatched={async () => { setDispatchOpen(false); await load(true); onAfterMutation?.(); }}
                    onStale={() => { setDispatchOpen(false); load(true); }}
                />
            )}

            <ConfirmWithReasonDialog
                open={rejectApprovalOpen}
                title={`Reject order ${order?.order_no || ''}?`}
                message={`This is final — ${order?.branch_code || 'the showroom'} has to raise a fresh order. ${order?.vendor_name || 'The vendor'} is never notified.`}
                reasonLabel="Reason for rejection"
                presets={ORDER_REJECT_PRESETS}
                confirmLabel="Reject order"
                tone="danger"
                busy={actionBusy}
                onCancel={() => !actionBusy && setRejectApprovalOpen(false)}
                onConfirm={async (reason) => { setRejectApprovalOpen(false); await doRejectApproval(reason); }}
            />

            {/* Inline styles — kept local so the drawer is portable.
                Tokens only. */}
            <style>{`
                .opd-body { display: flex; flex-direction: column; gap: var(--space-3); }
                .opd-loading { padding-block: var(--space-2); }

                .opd-banner {
                    display: flex; align-items: center; justify-content: space-between;
                    gap: var(--space-2);
                    padding: var(--space-2-5) var(--space-3);
                    background: var(--bg-soft);
                    border: 1px solid var(--color-border);
                    border-radius: var(--radius-md);
                }
                .opd-banner__eyebrow {
                    font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase;
                    color: var(--text-muted); font-weight: 600;
                }
                .opd-banner__pills {
                    display: flex; align-items: center; justify-content: flex-end;
                    gap: var(--space-1); flex-wrap: wrap;
                }
                .opd-banner__pill { font-size: 12px; padding: 4px 10px; }

                .opd-section {
                    border: 1px solid var(--color-border);
                    border-radius: var(--radius-md);
                    background: var(--surface);
                    padding: var(--space-3);
                }
                .opd-section__head {
                    display: flex; align-items: center; justify-content: space-between;
                    gap: var(--space-2);
                    margin-bottom: var(--space-2);
                }
                .opd-section__title {
                    margin: 0 0 var(--space-2);
                    font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase;
                    color: var(--text-muted); font-weight: 600;
                }
                .opd-section__head .opd-section__title { margin-bottom: 0; }
                .opd-section__count {
                    font-size: 11px; color: var(--text-muted);
                    background: var(--bg-soft); padding: 2px 8px; border-radius: 999px;
                }
                .opd-section__body { display: flex; flex-direction: column; gap: 6px; }

                .opd-row {
                    display: grid;
                    grid-template-columns: 80px 1fr;
                    gap: var(--space-2);
                    font-size: 13px;
                    align-items: start;
                }
                .opd-row > span:first-child { color: var(--text-muted); font-size: 12px; }
                .opd-row > strong, .opd-row > span:last-child {
                    color: var(--text); word-break: break-word;
                }

                .opd-items {
                    list-style: none; margin: 0; padding: 0;
                    display: flex; flex-direction: column; gap: 8px;
                    max-height: 320px; overflow-y: auto;
                    margin-right: -8px; padding-right: 8px;
                }
                .opd-item {
                    display: grid;
                    grid-template-columns: 44px 1fr auto;
                    gap: var(--space-2);
                    align-items: center;
                    padding: 8px;
                    border: 1px solid var(--color-border);
                    border-radius: var(--radius-sm, 8px);
                    background: var(--bg-soft);
                }
                .opd-item__thumb {
                    width: 44px; height: 44px; border-radius: var(--radius-xs);
                    overflow: hidden; background: var(--surface);
                    border: 1px solid var(--color-border);
                }
                .opd-item__thumb img { width: 100%; height: 100%; object-fit: cover; }
                .opd-item__thumb .safe-img--empty {
                    width: 100%; height: 100%;
                    display: flex; align-items: center; justify-content: center;
                    font-size: 9px; color: var(--text-muted); text-align: center;
                }
                .opd-item__body { min-width: 0; }
                .opd-item__name {
                    font-size: 13px; font-weight: 500; color: var(--text);
                    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
                }
                .opd-item__meta {
                    margin-top: 2px;
                    font-size: 11px; color: var(--text-muted);
                    display: flex; gap: 4px; flex-wrap: wrap;
                }
                .opd-item__qty { font-size: 11px; white-space: nowrap; }

                .opd-remark {
                    padding: 8px 10px;
                    background: var(--bg-soft);
                    border-radius: var(--radius-xs);
                    border-left: 3px solid var(--color-border);
                }
                .opd-remark__from {
                    font-size: 10px; text-transform: uppercase;
                    letter-spacing: 0.06em; color: var(--text-muted); font-weight: 600;
                }
                .opd-remark p { margin: 4px 0 0; font-size: 13px; color: var(--text); }

                /* Mini timeline — tokens, no inline px or hex. */
                .opd-note {
                    margin-top: var(--space-2);
                    font-size: var(--fs-xs);
                    color: var(--text-muted);
                }
                .opd-mini { margin-top: var(--space-2); }
                .opd-mini__title { font-size: var(--fs-sm); color: var(--text); }
                .opd-mini__when {
                    margin-top: var(--space-1);
                    font-size: var(--fs-2xs);
                    color: var(--text-muted);
                }
                .opd-mini__remarks {
                    margin-top: var(--space-1);
                    padding: var(--space-1) var(--space-2);
                    background: var(--bg-soft);
                    border-radius: var(--radius-xs);
                    font-size: var(--fs-xs);
                    color: var(--text);
                }

                .opd-foot {
                    display: flex; align-items: center; justify-content: space-between;
                    gap: var(--space-2);
                    flex-wrap: wrap;
                }
                .opd-foot--ghost { justify-content: flex-end; }
                .opd-foot__actions {
                    display: flex; align-items: center; gap: var(--space-2);
                    flex-wrap: wrap;
                }

                @media (max-width: 640px) {
                    .opd-row { grid-template-columns: 70px 1fr; }
                    .opd-foot__actions { width: 100%; }
                    .opd-foot__actions .app-button { flex: 1 1 auto; }
                }
            `}</style>
        </>
    );
};

export default OrderPeekDrawer;
