import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { FormDrawer } from '../ui/FormDrawer.jsx';
import { SafeProductImg } from './SafeProductImg.jsx';
import { AppButton, AppDropdown } from '../shared/index.js';
import { IconX, IconCheck, IconTrash } from '../ui/Icons.jsx';
import { vendorOrderApi } from '../../api/vendorOrder.api.js';
import { orgApi } from '../../api/org.js';
import { useCart } from '../../context/CartContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { isShowroomOrderRole } from '../../utils/permissions.js';

const catLabel = (v) => v === 'gold-plain' ? 'Gold Plain'
    : v === 'diamond' ? 'Diamond' : v === 'antique' ? 'PJWS Jewellery' : v;

/**
 * Persistent cart side-drawer. Items grouped by vendor; each vendor
 * gets its own "Send order" button → emits one DB order with all that
 * vendor's items + per-item qty.
 *
 * Cart persists in localStorage (see CartContext) so it survives nav.
 * Sending an order clears only that vendor's items — selections for
 * other vendors stay intact.
 */
export const VendorCartDrawer = ({ open, onClose, onSent }) => {
    const { user } = useAuth();
    /* A showroom order does not reach the vendor on send — it waits for head
       office. The wording has to say so, or the user walks away believing the
       vendor already has it. */
    const needsApproval = isShowroomOrderRole(user);
    const { byVendor, itemCount, totalPcs, updateQty, removeItem, clear, clearVendors } = useCart();
    const navigate = useNavigate();
    const [sendingId, setSendingId] = useState(null);
    const [createdOrders, setCreatedOrders] = useState([]);
    const [branches, setBranches] = useState([]);
    const [branchId, setBranchId] = useState('');

    const isAdmin = ['super_admin', 'admin'].includes(user?.role);
    const branchIds = useMemo(
        () => Array.isArray(user?.branch_ids) ? user.branch_ids.map(Number).filter(Boolean) : [],
        [user?.branch_ids],
    );
    const needsBranchChoice = !isAdmin && branchIds.length > 1;
    const branchOptions = useMemo(() => branches.map((branch) => ({
        value: String(branch.id),
        label: `${branch.code} - ${branch.name || branch.city || ''}`.trim(),
    })), [branches]);

    useEffect(() => {
        if (!open || isAdmin || !branchIds.length) return;
        if (branchIds.length === 1) setBranchId(String(branchIds[0]));
        orgApi.branchesLookup()
            .then((rows) => {
                setBranches(rows || []);
                if (branchIds.length === 1) setBranchId(String(branchIds[0]));
            })
            .catch(() => setBranches([]));
    }, [open, isAdmin, branchIds]);

    const onSend = async (group) => {
        if (!group.items.length) return;
        if (needsBranchChoice && !branchId) {
            toast.error('Select a branch for this order.');
            return;
        }
        setSendingId(group.vendor_id);
        try {
            const items = group.items.map((it) => ({ product_id: it.product.id, quantity: it.qty }));
            const { data: order } = await vendorOrderApi.create({
                vendor_id: group.vendor_id,
                items,
                branch_id: branchId || undefined,
            });
            /* One click does create + send. The SERVER decides where that
               lands from the actor's role — showroom to pending_approval,
               approver straight to the vendor — so the client never gets to
               choose, and we read the outcome back off the response. */
            const { data: sent } = await vendorOrderApi.send(order.id, null);
            toast.success(sent?.status === 'pending_approval'
                ? `Order ${order.order_no} submitted for approval. Head office reviews it before ${group.vendor_name} is notified.`
                : `Order ${order.order_no} sent to ${group.vendor_name}.`);
            setCreatedOrders((prev) => [...prev, order]);
            clearVendors([group.vendor_id]);
            /* Tell the parent to refresh its list — catalog needs to
               reflect new active_order_count, possibly stock changes. */
            onSent?.();
        } catch (err) {
            toast.error(getApiErrorMessage(err, needsApproval
                ? 'Could not submit the order for approval.'
                : 'Could not send order.'));
        } finally { setSendingId(null); }
    };

    const goToOrder = (order) => {
        onClose?.();
        navigate(`/vendors/orders/${order.id}`);
    };

    return (
        <FormDrawer
            open={open}
            onClose={onClose}
            title="Your cart"
            sub={itemCount === 0
                ? 'No items yet.'
                : `${itemCount} item${itemCount === 1 ? '' : 's'} · ${totalPcs} pcs across ${byVendor.length} vendor${byVendor.length === 1 ? '' : 's'}`}
            width={560}
            footer={(
                <div className="vp-drawer-foot">
                    {createdOrders.length > 0 && (
                        <div className="vp-drawer-foot__meta">
                            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                                {needsApproval ? 'Submitted' : 'Sent'} {createdOrders.length} order{createdOrders.length === 1 ? '' : 's'}:
                            </span>
                            {createdOrders.map((o) => (
                                <button key={o.id} type="button"
                                        onClick={() => goToOrder(o)}
                                        className="pill pill-mid"
                                        style={{ fontSize: 11, cursor: 'pointer', border: 'none' }}>
                                    {o.order_no}
                                </button>
                            ))}
                        </div>
                    )}
                    <div className="vp-drawer-foot__actions">
                        <AppButton variant="ghost" size="md" onClick={onClose}>
                            Keep shopping
                        </AppButton>
                        {itemCount > 0 && (
                            <AppButton
                                variant="secondary"
                                size="md"
                                icon={<IconTrash size={13} />}
                                onClick={() => { clear(); toast('Cart cleared.'); }}
                                className="is-danger-subtle"
                            >
                                Clear all
                            </AppButton>
                        )}
                    </div>
                </div>
            )}
        >
            {itemCount === 0 ? (
                <div style={{
                    padding: '40px 20px', textAlign: 'center',
                    color: 'var(--text-muted)', fontSize: 13,
                }}>
                    Browse the catalog and tap <strong>Add to cart</strong> on products you want.
                    Items collect here until you {needsApproval ? 'submit the order for approval' : 'send the order'}.
                </div>
            ) : (
                <div className="cart-drawer-body">
                    {needsApproval && (
                        <div className="cart-branch-panel">
                            <p className="cart-branch-panel__hint">
                                Orders from your showroom go to head office first. This one will sit
                                as <strong>Pending Approval</strong> under Vendors → Orders — the
                                vendor is notified only once it is approved.
                            </p>
                        </div>
                    )}
                    {needsBranchChoice && (
                        <div className="cart-branch-panel">
                            <AppDropdown
                                label="Order branch"
                                required
                                value={branchId}
                                onChange={setBranchId}
                                options={branchOptions}
                                placeholder="Select branch..."
                                allowClear={false}
                            />
                            <p className="cart-branch-panel__hint">
                                Orders stay visible only inside the selected branch scope.
                            </p>
                        </div>
                    )}
                    {byVendor.map((group) => (
                        <div key={group.vendor_id} className="cart-group">
                            <div className="cart-group__head">
                                <div>
                                    <div className="ent-card__eyebrow">Vendor</div>
                                    <div style={{ fontSize: 14, fontWeight: 600 }}>
                                        {group.vendor_name}
                                    </div>
                                    {group.contact_person && (
                                        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                                            Contact: {group.contact_person}
                                        </div>
                                    )}
                                </div>
                                <AppButton
                                    variant="primary"
                                    size="sm"
                                    icon={<IconCheck size={12} />}
                                    loading={sendingId === group.vendor_id}
                                    disabled={sendingId !== null && sendingId !== group.vendor_id}
                                    onClick={() => onSend(group)}
                                >
                                    {needsApproval ? 'Submit for approval' : 'Send order'} ({group.items.reduce((s, i) => s + i.qty, 0)} pcs)
                                </AppButton>
                            </div>
                            <ul className="cart-group__list">
                                {group.items.map((it) => (
                                    <CartLine
                                        key={it.product.id}
                                        item={it}
                                        onChangeQty={(q) => updateQty(it.product.id, q)}
                                        onRemove={() => removeItem(it.product.id)}
                                    />
                                ))}
                            </ul>
                        </div>
                    ))}
                </div>
            )}
        </FormDrawer>
    );
};

const CartLine = ({ item, onChangeQty, onRemove }) => {
    const p = item.product;
    return (
        <li className="cart-line">
            <div className="cart-line__photo">
                {p.primary_photo_url
                    ? <SafeProductImg src={p.primary_photo_url} alt={p.name} />
                    : <span style={{ fontSize: 9, color: 'var(--text-muted)' }}>No photo</span>}
            </div>
            <div className="cart-line__info">
                <div className="cart-line__title" title={p.name}>{p.name}</div>
                <div className="cart-line__meta">
                    {p.vendor_tag_id} · {catLabel(p.master_category)} · Net {Number(p.net_weight || 0).toFixed(2)} g
                </div>
                <div className="cart-line__meta" style={{ color: 'var(--text-muted)' }}>
                    Available: {p.stock_pcs} pcs
                </div>
            </div>
            <div className="cart-line__actions">
                <div className="qty-stepper" role="group" aria-label="Quantity">
                    <button type="button" className="qty-stepper__btn"
                            onClick={() => onChangeQty(item.qty - 1)}
                            disabled={item.qty <= 1}>−</button>
                    <input
                        type="number" min="1" max={p.stock_pcs}
                        value={item.qty}
                        onChange={(e) => onChangeQty(Number(e.target.value))}
                        className="qty-stepper__input"
                    />
                    <button type="button" className="qty-stepper__btn"
                            onClick={() => onChangeQty(item.qty + 1)}
                            disabled={item.qty >= p.stock_pcs}>+</button>
                </div>
                <button type="button" className="qty-stepper__remove"
                        onClick={onRemove} aria-label="Remove" title="Remove">
                    <IconX size={12} />
                </button>
            </div>
        </li>
    );
};

export default VendorCartDrawer;
