import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { vendorOrderApi } from '../../api/vendorOrder.api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import {
    AppButton, EntityEmptyState,
} from '../../components/shared/index.js';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { PhotoLightbox } from '../../components/ui/PhotoLightbox.jsx';
import { IconRefresh, IconCheck, IconX, IconArrowL } from '../../components/ui/Icons.jsx';
import { useAutoRefresh } from '../../hooks/useAutoRefresh.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';

const STATUS_TONE = {
    draft_cart:           'pill-muted',
    sent_to_vendor:       'pill-mid',
    confirmed_by_vendor:  'pill-success',
    rejected_by_vendor:   'pill-danger',
    cancelled_by_manager: 'pill-muted',
    completed:            'pill-deep',
};

const catLabel = (v) => v === 'gold-plain' ? 'Gold Plain' : v === 'diamond' ? 'Diamond' : v === 'antique' ? 'PJWS Jewellery' : v;

/**
 * Order detail page — works for both manager and vendor mode.
 * Backend endpoint flips on req.user.role; frontend just picks the
 * right method via useAuth(). Includes Phase 7 timeline panel.
 */
export const VendorOrderDetail = () => {
    const { user } = useAuth();
    const isVendor = user?.role === 'vendor';
    const { id } = useParams();
    const navigate = useNavigate();

    const [order, setOrder]       = useState(null);
    const [timeline, setTimeline] = useState([]);
    const [loading, setLoading]   = useState(true);
    const [loadError, setLoadError] = useState('');

    /* Action modals */
    const [actionModal, setActionModal] = useState({ open: false, kind: null });
    const [actionRemarks, setActionRemarks] = useState('');
    const [actionBusy, setActionBusy] = useState(false);
    const [lightboxIdx, setLightboxIdx] = useState(null);

    usePageHeaderSet({
        label: isVendor ? 'Vendor Portal' : 'Vendors',
        title: order ? `Order ${order.order_no}` : 'Order',
        tag: isVendor
            ? 'Review the items and confirm or reject the order.'
            : 'Send to vendor, cancel, or mark complete once delivered.',
    });

    const load = async () => {
        setLoading(true); setLoadError('');
        try {
            const fn  = isVendor ? vendorOrderApi.getMine      : vendorOrderApi.get;
            const tfn = isVendor ? vendorOrderApi.timelineMine : vendorOrderApi.timeline;
            const [o, t] = await Promise.all([fn(id), tfn(id)]);
            setOrder(o.data);
            setTimeline(t.data || []);
        } catch (err) {
            const m = getApiErrorMessage(err, 'Could not load order.');
            setLoadError(m); toast.error(m);
        } finally { setLoading(false); }
    };

    useEffect(() => { load(); /* eslint-disable-line */ }, [id]);
    useAutoRefresh(load);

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
                cancel:  () => vendorOrderApi.cancel(id, actionRemarks.trim() || null),
                complete:() => vendorOrderApi.complete(id, actionRemarks.trim() || null),
                confirm: () => vendorOrderApi.confirmMine(id, actionRemarks.trim() || null),
                reject:  () => vendorOrderApi.rejectMine(id, actionRemarks.trim()),
            };
            await map[kind]();
            toast.success('Order updated.');
            setActionModal({ open: false, kind: null });
            load();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Action failed.'));
        } finally { setActionBusy(false); }
    };

    if (loading) {
        return <div className="page"><div className="entity-list-wrap" style={{ padding: 24 }}>Loading order…</div></div>;
    }
    if (loadError || !order) {
        return (
            <div className="page">
                <EntityEmptyState
                    title="Could not load order"
                    hint={loadError || 'Order not found.'}
                    action={(
                        <AppButton variant="secondary" size="sm" icon={<IconRefresh size={13} />} onClick={load}>Retry</AppButton>
                    )}
                />
            </div>
        );
    }

    /* Action visibility — gated by role + current status */
    const canSend     = !isVendor && order.status === 'draft_cart';
    const canCancel   = !isVendor && ['draft_cart', 'sent_to_vendor'].includes(order.status);
    const canComplete = !isVendor && order.status === 'confirmed_by_vendor';
    const canConfirm  = isVendor  && order.status === 'sent_to_vendor';
    const canReject   = isVendor  && order.status === 'sent_to_vendor';

    const totalPcs = (order.items || []).reduce((s, it) => s + (it.quantity || 1), 0);

    return (
        <div className="page">
            <div className="order-detail-wrap">
                {/* Header bar */}
                <div className="order-detail-header">
                    <div className="order-detail-header__left">
                        <AppButton variant="ghost" size="sm" icon={<IconArrowL size={13} />} onClick={() => navigate(-1)}>
                            Back
                        </AppButton>
                        <div>
                            <div className="ent-card__eyebrow">Order</div>
                            <div className="order-detail-header__title">{order.order_no}</div>
                        </div>
                        <span className={`pill ${STATUS_TONE[order.status] || 'pill-muted'}`}>
                            {order.status_display}
                        </span>
                    </div>
                    <div className="order-detail-header__actions">
                        {canSend     && <AppButton variant="primary" size="sm" icon={<IconCheck size={13} />} onClick={() => openAction('send')}>Send to vendor</AppButton>}
                        {canComplete && <AppButton variant="primary" size="sm" icon={<IconCheck size={13} />} onClick={() => openAction('complete')}>Mark completed</AppButton>}
                        {canConfirm  && <AppButton variant="primary" size="sm" icon={<IconCheck size={13} />} onClick={() => openAction('confirm')}>Confirm order</AppButton>}
                        {canReject   && <AppButton variant="secondary" size="sm" icon={<IconX size={13} />} className="is-danger-subtle" onClick={() => openAction('reject')}>Reject</AppButton>}
                        {canCancel   && <AppButton variant="secondary" size="sm" icon={<IconX size={13} />} className="is-danger-subtle" onClick={() => openAction('cancel')}>Cancel order</AppButton>}
                    </div>
                </div>

                {/* 2-column body: items grid + sidebar */}
                <div className="order-detail-body">
                    {/* ─── Main column: items ─────────────────────────────── */}
                    <div className="order-detail-main">
                        <div className="order-detail-section-head">
                            <h3>Items</h3>
                            <span className="pill pill-mid">
                                {order.items?.length || 0} item{order.items?.length === 1 ? '' : 's'} · {totalPcs} pcs
                            </span>
                        </div>
                        <div className="order-item-grid">
                            {(order.items || []).map((item, idx) => (
                                <div key={item.id} className="order-item-card">
                                    {item.primary_photo_url && (
                                        <div className="order-item-card__photo"
                                             onClick={() => setLightboxIdx(idx)}>
                                            <img src={item.primary_photo_url} alt={item.snapshot_name} />
                                        </div>
                                    )}
                                    <div className="order-item-card__body">
                                        <div className="order-item-card__head">
                                            <div className="order-item-card__title" title={item.snapshot_name}>
                                                {item.snapshot_name}
                                            </div>
                                            <span className="pill pill-deep" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
                                                × {item.quantity || 1}
                                            </span>
                                        </div>
                                        <div className="order-item-card__meta">
                                            <span>{item.snapshot_vendor_tag_id}</span>
                                            <span>·</span>
                                            <span>{catLabel(item.snapshot_master_category)}</span>
                                        </div>
                                        <div className="order-item-card__weights">
                                            <span>Net <strong>{Number(item.snapshot_net_weight).toFixed(2)} g</strong></span>
                                            {item.quantity > 1 && (
                                                <span style={{ color: 'var(--text-muted)' }}>
                                                    total {(Number(item.snapshot_net_weight) * item.quantity).toFixed(2)} g
                                                </span>
                                            )}
                                            {item.snapshot_diamond_carat && (
                                                <span><strong>{Number(item.snapshot_diamond_carat).toFixed(2)} ct</strong></span>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>

                    {/* ─── Sidebar: vendor / dates / remarks / timeline ───── */}
                    <aside className="order-detail-side">
                        <div className="order-side-card">
                            <div className="ent-card__eyebrow">Vendor</div>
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
                                <div className="ent-card__eyebrow">Branch</div>
                                <div className="order-side-card__title">{order.branch_code}</div>
                                {order.branch_name && (
                                    <div className="order-side-card__meta">{order.branch_name}</div>
                                )}
                            </div>
                        )}

                        <div className="order-side-card">
                            <div className="ent-card__eyebrow">Dates</div>
                            <dl className="order-side-dates">
                                <DateRow label="Created"   value={order.created_at} />
                                {order.sent_at      && <DateRow label="Sent"      value={order.sent_at} />}
                                {order.confirmed_at && <DateRow label="Confirmed" value={order.confirmed_at} />}
                                {order.rejected_at  && <DateRow label="Rejected"  value={order.rejected_at} />}
                                {order.cancelled_at && <DateRow label="Cancelled" value={order.cancelled_at} />}
                                {order.completed_at && <DateRow label="Completed" value={order.completed_at} />}
                            </dl>
                        </div>

                        {(order.manager_remarks || order.vendor_remarks) && (
                            <div className="order-side-card">
                                <div className="ent-card__eyebrow">Remarks</div>
                                {order.manager_remarks && (
                                    <div className="order-side-remark">
                                        <div className="order-side-card__meta">Manager</div>
                                        <div style={{ fontSize: 13 }}>{order.manager_remarks}</div>
                                    </div>
                                )}
                                {order.vendor_remarks && (
                                    <div className="order-side-remark">
                                        <div className="order-side-card__meta">Vendor</div>
                                        <div style={{ fontSize: 13 }}>{order.vendor_remarks}</div>
                                    </div>
                                )}
                            </div>
                        )}

                        <div className="order-side-card">
                            <div className="ent-card__eyebrow">Timeline ({timeline.length})</div>
                            {timeline.length === 0 ? (
                                <div style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 6 }}>
                                    No events yet.
                                </div>
                            ) : (
                                <ol className="order-timeline">
                                    {timeline.map((step) => (
                                        <li key={step.id}>
                                            <span className="order-timeline__dot" aria-hidden />
                                            <div>
                                                <div style={{ fontSize: 13 }}>
                                                    <strong>{step.to_status_display}</strong>
                                                </div>
                                                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                                                    {new Date(step.created_at).toLocaleString()}
                                                    {step.actor_name && <> · {step.actor_name}</>}
                                                </div>
                                                {step.remarks && (
                                                    <div style={{ fontSize: 12, marginTop: 4, padding: '6px 10px', background: 'var(--bg-soft)', borderRadius: 6 }}>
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

            <ConfirmDialog
                open={actionModal.open}
                busy={actionBusy}
                tone={actionModal.kind === 'reject' || actionModal.kind === 'cancel' ? 'danger' : 'primary'}
                title={
                    actionModal.kind === 'send'     ? 'Send order to vendor?' :
                    actionModal.kind === 'cancel'   ? 'Cancel this order?'    :
                    actionModal.kind === 'complete' ? 'Mark order as completed?' :
                    actionModal.kind === 'confirm'  ? 'Confirm this order?'   :
                    actionModal.kind === 'reject'   ? 'Reject this order?'    : ''
                }
                message={(
                    <span style={{ display: 'block' }}>
                        <span style={{ display: 'block', marginBottom: 8 }}>
                            {actionModal.kind === 'reject'
                                ? 'Tell the manager why you are rejecting. They will see this reason.'
                                : 'Add optional remarks (visible to the other side).'}
                        </span>
                        <textarea
                            value={actionRemarks}
                            onChange={(e) => setActionRemarks(e.target.value)}
                            rows={3}
                            placeholder={actionModal.kind === 'reject' ? 'Reason (required)' : 'Optional remarks'}
                            style={{
                                width: '100%', padding: 'var(--space-2, 12px)',
                                fontFamily: 'inherit', fontSize: 13,
                                border: '1px solid var(--glass-border)', borderRadius: 8,
                                background: 'var(--surface)', resize: 'vertical', minHeight: 70,
                            }}
                        />
                    </span>
                )}
                confirmLabel={
                    actionModal.kind === 'reject'   ? 'Reject' :
                    actionModal.kind === 'cancel'   ? 'Cancel order' :
                    actionModal.kind === 'complete' ? 'Mark completed' :
                    actionModal.kind === 'confirm'  ? 'Confirm' :
                    actionModal.kind === 'send'     ? 'Send' : 'OK'
                }
                onCancel={() => !actionBusy && setActionModal({ open: false, kind: null })}
                onConfirm={onConfirmAction}
            />
        </div>
    );
};

const Meta = ({ label, value }) => (
    <div>
        <div className="ent-card__eyebrow">{label}</div>
        <div style={{ fontSize: 13, marginTop: 2 }}>{value}</div>
    </div>
);

const DateRow = ({ label, value }) => (
    <>
        <dt>{label}</dt>
        <dd>{value ? new Date(value).toLocaleString() : '—'}</dd>
    </>
);

export default VendorOrderDetail;
