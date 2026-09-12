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
     - Actions (Confirm / Reject) — vendor only, when sent_to_vendor
     - "Open full detail →" link to the dedicated page

   Lives in sync with the SSE stream — when a status change event for
   this order arrives we silently re-fetch so the drawer doesn't show
   stale state.
   ─────────────────────────────────────────────────────────────────── */

import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';

import { vendorOrderApi } from '../../api/vendorOrder.api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useRealTimeEvents } from '../../realtime/useRealTimeEvents.js';
import { FormDrawer } from '../ui/FormDrawer.jsx';
import { ConfirmDialog } from '../ui/ConfirmDialog.jsx';
import { AppTextarea, AppButton, AppPagination, EntityEmptyState, EntitySkeletonList } from '../shared/index.js';
import { useClientPager } from '../shared/useClientPager.js';
import { SafeProductImg } from './SafeProductImg.jsx';
import {
    IconArrowR, IconCheck, IconRefresh, IconX,
} from '../ui/Icons.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { canApproveVendorOrders, isShowroomOrderRole } from '../../utils/permissions.js';
import { ConfirmWithReasonDialog } from '../ui/ConfirmWithReasonDialog.jsx';

const STATUS_TONE = {
    draft_cart:           'pill-muted',
    pending_approval:     'pill-info',
    rejected_by_approver: 'pill-danger',
    sent_to_vendor:       'pill-mid',
    confirmed_by_vendor:  'pill-success',
    rejected_by_vendor:   'pill-danger',
    cancelled_by_manager: 'pill-muted',
    completed:            'pill-deep',
};

const ORDER_EVENT_TYPES = [
    'order.items_removed',
    'order.pending_approval',
    'order.approved',
    'order.rejected_by_approver',
    'order.sent_to_vendor',
    'order.confirmed_by_vendor',
    'order.rejected_by_vendor',
    'order.cancelled_by_manager',
    'order.completed',
];

const ORDER_REJECT_PRESETS = [
    'Stock already available at the showroom — order not required.',
    'Quantity is too high for current sales at this branch.',
    'Wrong vendor for these items — raise with the assigned vendor.',
    'This month\u2019s buying budget is already committed.',
];

const fmtDateTime = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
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
        return (
            <div style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 6 }}>
                No events yet.
            </div>
        );
    }
    /* Show the most recent 5, newest at the top so the eye lands on
       the latest transition first. The backend orders ASC so we
       reverse here. */
    const recent = events.slice(-5).reverse();
    return (
        <ol className="order-timeline" style={{ marginTop: 8 }}>
            {recent.map((step) => (
                <li key={step.id}>
                    <span className="order-timeline__dot" aria-hidden />
                    <div>
                        <div style={{ fontSize: 13 }}>
                            <strong>{step.to_status_display}</strong>
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                            {fmtDateTime(step.created_at)}
                            {step.actor_name && <> · {step.actor_name}</>}
                        </div>
                        {step.remarks && (
                            <div style={{
                                fontSize: 12, marginTop: 4,
                                padding: '6px 10px',
                                background: '#f6f8fc',
                                borderRadius: 6,
                            }}>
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
    /* Which order the data in `order`/`timeline` actually belongs to. The state
       deliberately survives a close (so the slide-out does not flash empty), so
       without this a FAILED load for a new id left the PREVIOUS order's items
       and amounts on screen under the new order's identity — the operator would
       act on the wrong order. */
    const [loadedId, setLoadedId] = useState(null);

    const [actionModal, setActionModal] = useState({ open: false, kind: null });
    const [actionRemarks, setActionRemarks] = useState('');
    const [actionBusy, setActionBusy] = useState(false);
    const itemPager = useClientPager(order?.items || []);

    useEffect(() => {
        if (open) itemPager.setPage(1);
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
            setLoadedId(orderId);
        } catch (err) {
            const m = getApiErrorMessage(err, 'Could not load order.');
            setLoadError(m);
            /* An explicit open / id change that fails must NOT keep showing the
               previous order. A SILENT background refresh may keep it — that is
               still the same order, just a failed revalidation. */
            if (!silent) {
                setOrder(null);
                setTimeline([]);
                setLoadedId(null);
                toast.error(m);
            }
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

    const openAction = (kind) => {
        setActionModal({ open: true, kind });
        setActionRemarks('');
    };

    /* Approval rejection is terminal and needs a typed reason, so it goes
       through the shared reason dialog rather than the plain confirm. */
    const [rejectApprovalOpen, setRejectApprovalOpen] = useState(false);
    const doRejectApproval = async (reason) => {
        if (!order) return;
        setActionBusy(true);
        try {
            await vendorOrderApi.rejectApproval(order.id, reason);
            toast.success('Order rejected.');
            await load(true);
            onAfterMutation?.();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not reject the order.'));
        } finally {
            setActionBusy(false);
        }
    };

    const onConfirmAction = async () => {
        const kind = actionModal.kind;
        if (!kind || !order) return;
        if (kind === 'reject' && !actionRemarks.trim()) {
            toast.error('Reject reason is required.');
            return;
        }
        setActionBusy(true);
        try {
            const remarks = actionRemarks.trim() || null;
            const map = {
                send:     () => vendorOrderApi.send(order.id, remarks),
                approve:  () => vendorOrderApi.approve(order.id, remarks),
                cancel:   () => vendorOrderApi.cancel(order.id, remarks),
                complete: () => vendorOrderApi.complete(order.id, remarks),
                confirm:  () => vendorOrderApi.confirmMine(order.id, remarks),
                reject:   () => vendorOrderApi.rejectMine(order.id, actionRemarks.trim()),
            };
            await map[kind]();
            toast.success('Order updated.');
            setActionModal({ open: false, kind: null });
            await load(true);
            onAfterMutation?.();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Action failed.'));
        } finally {
            setActionBusy(false);
        }
    };

    /* Action availability — mirrors VendorOrderDetail.jsx exactly. */
    const isApprover = canApproveVendorOrders(user);
    const isShowroom = isShowroomOrderRole(user);
    /* !isShowroom on send/complete is load-bearing: a showroom user must never
       be handed a button that puts an order in front of the vendor directly. */
    const canSend     = order && !isVendor && !isShowroom && order.status === 'draft_cart';
    /* draft_cart included for the showroom too: if create succeeded but the
       send call did not, they own a stuck draft and must be able to clear it
       themselves rather than wait on an admin. */
    const canCancel   = order && !isVendor && (isShowroom
        ? ['draft_cart', 'pending_approval'].includes(order.status)
        : ['draft_cart', 'pending_approval', 'sent_to_vendor'].includes(order.status));
    const canComplete = order && !isVendor && !isShowroom && order.status === 'confirmed_by_vendor';
    const canApprove  = order && !isVendor && isApprover && order.status === 'pending_approval';
    const canConfirm  = order && isVendor  && order.status === 'sent_to_vendor';
    const canReject   = order && isVendor  && order.status === 'sent_to_vendor';
    const hasActions  = canSend || canCancel || canComplete || canApprove || canConfirm || canReject;

    const totalPcs = (order?.items || []).reduce((sum, item) => sum + itemQuantity(item.quantity), 0);
    const vendorInstructions = order?.order_type === 'replacement'
        ? order.vendor_instructions || order.manager_remarks
        : order?.manager_remarks;
    const vendorReplyLabel = order?.status === 'rejected_by_vendor' ? 'Vendor rejection' : 'Vendor reply';

    const footer = (
        <div className="opd-foot">
            <AppButton
                variant="ghost"
                size="sm"
                onClick={() => { onNavigateFull?.(order?.id); }}
            >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    Open full detail <IconArrowR size={12} />
                </span>
            </AppButton>
            <div style={{ display: 'flex', gap: 8 }}>
                {canSend && (
                    <AppButton variant="primary" size="sm" icon={<IconCheck size={13} />}
                               onClick={() => openAction('send')}>
                        Send to vendor
                    </AppButton>
                )}
                {canApprove && (
                    <AppButton variant="primary" size="sm" icon={<IconCheck size={13} />}
                               onClick={() => openAction('approve')}>
                        Approve &amp; send to vendor
                    </AppButton>
                )}
                {canApprove && (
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
                {canReject && (
                    <AppButton variant="secondary" size="sm" icon={<IconX size={13} />}
                               className="is-danger-subtle"
                               onClick={() => openAction('reject')}>
                        Reject
                    </AppButton>
                )}
                {canCancel && !canConfirm && !canReject && (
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
                sub={order ? `Created ${fmtDateTime(order.created_at)}` : undefined}
                width={540}
                footer={hasActions ? footer : (
                    <div className="opd-foot opd-foot--ghost">
                        <AppButton
                            variant="ghost"
                            size="sm"
                            onClick={() => { onNavigateFull?.(order?.id); }}
                        >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                Open full detail <IconArrowR size={12} />
                            </span>
                        </AppButton>
                    </div>
                )}
            >
                {loading && !order && (
                    <div style={{ padding: '8px 0' }}>
                        <EntitySkeletonList count={3} />
                    </div>
                )}

                {!loading && loadError && !(order && String(loadedId) === String(orderId)) && (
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

                {order && String(loadedId) === String(orderId) && (
                    <div className="opd-body">
                        {/* ── Status banner ─────────────────────────────── */}
                        <div className="opd-banner">
                            <span className="opd-banner__eyebrow">Status</span>
                            <span className="opd-banner__pills">
                                {order.order_type === 'replacement' && (
                                    <span className="pill pill-mid opd-banner__pill">Replacement Order</span>
                                )}
                                <span className={`pill ${STATUS_TONE[order.status] || 'pill-muted'} opd-banner__pill`}>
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
                                            {w.name || 'Item'} — {w.issue === 'not_approved'
                                                ? 'no longer available in the catalog'
                                                : `only ${w.stock_pcs} left, ${w.requested} requested`}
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

            <ConfirmDialog
                open={actionModal.open}
                busy={actionBusy}
                tone={actionModal.kind === 'reject' || actionModal.kind === 'cancel' ? 'danger' : 'primary'}
                title={
                    actionModal.kind === 'send'     ? 'Send order to vendor?' :
                    actionModal.kind === 'approve'  ? `Approve order ${order?.order_no || ''}?` :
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
                                    ? `This sends it to ${order?.vendor_name || 'the vendor'} right away${order?.branch_code ? ` on behalf of ${order.branch_code}` : ''}. Remarks are optional and visible to the vendor.`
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

                .opd-banner {
                    display: flex; align-items: center; justify-content: space-between;
                    gap: var(--space-2);
                    padding: var(--space-2-5, 10px) var(--space-3);
                    background: var(--bg-soft);
                    border: 1px solid var(--border);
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
                    border: 1px solid var(--border);
                    border-radius: var(--radius-md);
                    background: var(--surface);
                    padding: var(--space-3);
                }
                .opd-section__head {
                    display: flex; align-items: center; justify-content: space-between;
                    gap: var(--space-2);
                    margin-bottom: var(--space-2);
                }
                .opd-warn {
                    display: flex; flex-direction: column; gap: 4px;
                    padding: 10px 12px;
                    border: 1px solid rgba(217, 119, 6, 0.28);
                    border-radius: 10px;
                    background: rgba(245, 158, 11, 0.08);
                    font-size: 12.5px; color: #7c4a03;
                }
                .opd-warn strong { font-size: 13px; font-weight: 600; }
                .opd-warn ul { margin: 0; padding-left: 16px; display: flex; flex-direction: column; gap: 2px; }
                .opd-warn > span { color: #8a6534; }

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
                    border: 1px solid var(--border);
                    border-radius: var(--radius-sm, 8px);
                    background: var(--bg-soft);
                }
                .opd-item__thumb {
                    width: 44px; height: 44px; border-radius: var(--radius-xs);
                    overflow: hidden; background: var(--surface);
                    border: 1px solid var(--border);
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
                    border-left: 3px solid var(--border);
                }
                .opd-remark__from {
                    font-size: 10px; text-transform: uppercase;
                    letter-spacing: 0.06em; color: var(--text-muted); font-weight: 600;
                }
                .opd-remark p { margin: 4px 0 0; font-size: 13px; color: var(--text); }

                .opd-foot {
                    display: flex; align-items: center; justify-content: space-between;
                    gap: var(--space-2);
                    flex-wrap: wrap;
                }
                .opd-foot--ghost { justify-content: flex-end; }

                @media (max-width: 640px) {
                    .opd-row { grid-template-columns: 70px 1fr; }
                }
            `}</style>
        </>
    );
};

export default OrderPeekDrawer;
