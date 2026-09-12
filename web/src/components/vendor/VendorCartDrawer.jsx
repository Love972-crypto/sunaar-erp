import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { FormDrawer } from '../ui/FormDrawer.jsx';
import { SafeProductImg } from './SafeProductImg.jsx';
import { AppInput, AppButton, AppDropdown } from '../shared/index.js';
import { IconX, IconCheck, IconTrash } from '../ui/Icons.jsx';
import { vendorOrderApi } from '../../api/vendorOrder.api.js';
import { orgApi } from '../../api/org.js';
import { useCart } from '../../context/CartContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { isShowroomOrderRole, filterAllowedBranches } from '../../utils/permissions.js';
import '../../styles/norm-procurement.css';

const catLabel = (v) => v === 'gold-plain' ? 'Gold Plain'
    : v === 'diamond' ? 'Diamond' : v === 'antique' ? 'PJWS Jewellery' : v;
const budgetMetric = (value, unit) => value == null ? 'No data'
    : `${Number(value).toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${unit || 'g'}`;

/**
 * Persistent cart side-drawer. Items grouped by vendor; each vendor
 * gets its own "Send order" button → emits one DB order with all that
 * vendor's items + per-item qty.
 *
 * Cart persists in localStorage (see CartContext) so it survives nav.
 * Sending an order clears only that vendor's items — selections for
 * other vendors stay intact.
 */
export const VendorCartDrawer = ({ open, onClose, onSent, defaultBranchId }) => {
    const { user } = useAuth();
    /* A showroom order does not reach the vendor on send — it waits for head
       office. The wording has to say so, or the user walks away believing the
       vendor already has it. */
    const needsApproval = isShowroomOrderRole(user);
    const { byVendor, itemCount, totalPcs, updateQty, removeItem, clear, clearVendors } = useCart();
    const navigate = useNavigate();
    const [sendingId, setSendingId] = useState(null);
    const [createdOrders, setCreatedOrders] = useState([]);
    const [draftsByVendor, setDraftsByVendor] = useState({});
    const [branches, setBranches] = useState([]);
    const [branchId, setBranchId] = useState('');
    const [branchesBusy, setBranchesBusy] = useState(false);
    const [branchError, setBranchError] = useState('');
    const [branchRetry, setBranchRetry] = useState(0);
    const [capacity, setCapacity] = useState(null);
    const [capacityBusy, setCapacityBusy] = useState(false);
    const [capacityError, setCapacityError] = useState('');
    const [capacityRetry, setCapacityRetry] = useState(0);
    const capacityItems = useMemo(() => byVendor.flatMap((group) => group.items.map((item) => ({
        product_id: item.product.id, quantity: item.qty,
    }))), [byVendor]);
    const capacityKey = JSON.stringify({ branch_id: branchId, items: capacityItems });
    const checkedCapacity = capacity?.requestKey === capacityKey ? capacity : null;
    const capacityByProduct = new Map((checkedCapacity?.items || []).map((item) => [Number(item.product_id), item]));
    const capacityAllowed = !!checkedCapacity && checkedCapacity.covered === true
        && checkedCapacity.allowed !== false && capacityItems.every((item) => {
            const allowance = capacityByProduct.get(Number(item.product_id));
            return allowance && Number.isFinite(Number(allowance.maxQuantity)) && item.quantity <= Number(allowance.maxQuantity);
        });

    const isAdmin = ['super_admin', 'admin'].includes(user?.role);
    const branchIds = useMemo(
        () => Array.isArray(user?.branch_ids) ? user.branch_ids.map(Number).filter(Boolean) : [],
        [user?.branch_ids],
    );
    const needsBranchChoice = true;
    const branchOptions = useMemo(() => branches.map((branch) => ({
        value: String(branch.id),
        label: `${branch.code} - ${branch.name || branch.city || ''}`.trim(),
    })), [branches]);

    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        setBranchesBusy(true);
        setBranchError('');
        orgApi.branchesLookup()
            .then((rows) => {
                if (cancelled) return;
                const allowed = filterAllowedBranches(user, rows || []);
                setBranches(allowed);
                setBranchId((current) => {
                    if (defaultBranchId && allowed.some((branch) => String(branch.id) === String(defaultBranchId))) return String(defaultBranchId);
                    if (allowed.some((branch) => String(branch.id) === String(current))) return current;
                    return allowed.length === 1 ? String(allowed[0].id) : '';
                });
                if (!allowed.length) setBranchError('No active showroom is assigned. Ask an admin to update your branch access.');
            })
            .catch(() => {
                if (cancelled) return;
                setBranches([]);
                setBranchId('');
                setBranchError('Could not load order showrooms. Retry before placing an order.');
            })
            .finally(() => { if (!cancelled) setBranchesBusy(false); });
        return () => { cancelled = true; };
    }, [open, isAdmin, branchIds, user?.branch_id, defaultBranchId, branchRetry]);

    useEffect(() => {
        if (!open || !branchId || branchesBusy || branchError || !capacityItems.length) return;
        let cancelled = false;
        setCapacityBusy(true);
        setCapacityError('');
        const timer = window.setTimeout(() => {
            vendorOrderApi.capacity({ branch_id: branchId, items: capacityItems })
                .then(({ data }) => { if (!cancelled) setCapacity({ ...data, requestKey: capacityKey }); })
                .catch((error) => {
                    if (cancelled) return;
                    setCapacity(null);
                    setCapacityError(getApiErrorMessage(error, 'Could not check order allowance. Retry before placing an order.'));
                })
                .finally(() => { if (!cancelled) setCapacityBusy(false); });
        }, 300);
        return () => { cancelled = true; window.clearTimeout(timer); };
    }, [open, capacityKey, branchesBusy, branchError, capacityRetry]);

    const onSend = async (group) => {
        if (!group.items.length) return;
        if (branchesBusy || !branches.some((branch) => String(branch.id) === String(branchId))) {
            toast.error('Select a branch for this order.');
            return;
        }
        setSendingId(group.vendor_id);
        try {
            const items = group.items.map((it) => ({ product_id: it.product.id, quantity: it.qty }));
            const payloadKey = JSON.stringify({ branch_id: branchId, items });
            const retained = draftsByVendor[group.vendor_id];
            let draft = retained?.payloadKey === payloadKey ? retained.order : null;
            if (draft) {
                const { data: existing } = await vendorOrderApi.get(draft.id);
                if (['pending_approval', 'sent_to_vendor', 'confirmed_by_vendor', 'completed'].includes(existing?.status)) {
                    setCreatedOrders((previous) => [...previous.filter((order) => order.id !== existing.id), existing]);
                    clearVendors([group.vendor_id]);
                    setDraftsByVendor((previous) => { const next = { ...previous }; delete next[group.vendor_id]; return next; });
                    onSent?.();
                    toast.success(`Order ${existing.order_no} was already submitted. Its existing record has been kept.`);
                    return;
                }
                if (existing?.status !== 'draft_cart') {
                    toast.error(`Order ${existing?.order_no || draft.order_no} is no longer a draft. Open the order to review its status.`);
                    return;
                }
            }
            /* Recheck the complete basket immediately before submitting. The
               server also enforces the allowance transactionally on create/send. */
            const { data: fresh } = await vendorOrderApi.capacity({ branch_id: branchId, items: capacityItems });
            setCapacity({ ...fresh, requestKey: capacityKey });
            const freshItems = new Map((fresh?.items || []).map((item) => [Number(item.product_id), item]));
            if (fresh?.covered !== true || fresh?.allowed === false || capacityItems.some((item) => {
                const allowance = freshItems.get(Number(item.product_id));
                return !allowance || !Number.isFinite(Number(allowance.maxQuantity)) || item.quantity > Number(allowance.maxQuantity);
            })) {
                toast.error('Order allowance changed. Review the quantities shown in your cart.');
                return;
            }
            if (!draft) {
                const { data: created } = await vendorOrderApi.create({
                    vendor_id: group.vendor_id, items, branch_id: branchId,
                });
                draft = created;
                setDraftsByVendor((previous) => ({ ...previous, [group.vendor_id]: { order: created, payloadKey } }));
            }
            const order = draft;
            /* One click does create + send. The SERVER decides where that
               lands from the actor's role — showroom to pending_approval,
               approver straight to the vendor — so the client never gets to
               choose, and we read the outcome back off the response. */
            const { data: sent } = await vendorOrderApi.send(order.id, null);
            toast.success(sent?.status === 'pending_approval'
                ? `Order ${order.order_no} submitted for approval. Head office reviews it before ${group.vendor_name} is notified.`
                : `Order ${order.order_no} sent to ${group.vendor_name}.`);
            setCreatedOrders((prev) => [...prev, order]);
            setDraftsByVendor((previous) => { const next = { ...previous }; delete next[group.vendor_id]; return next; });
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
                                <AppButton variant="ghost" contentLayout="grid" key={o.id} type="button"
                                        onClick={() => goToOrder(o)}
                                        className="pill pill-mid"
                                        style={{ fontSize: 11, cursor: 'pointer', border: 'none' }}>
                                    {o.order_no}
                                </AppButton>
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
                                disabled={branchesBusy || sendingId !== null}
                                options={branchOptions}
                                placeholder="Select branch..."
                                allowClear={false}
                            />
                            <p className="cart-branch-panel__hint">
                                The order is checked against this showroom's norms, actual stock and open orders.
                            </p>
                            {branchError && <p role="alert" className="cart-branch-panel__hint">{branchError} <AppButton variant="secondary" onClick={() => setBranchRetry((value) => value + 1)}>Retry</AppButton></p>}
                            <div aria-live="polite" className="cart-branch-panel__hint">
                                {capacityBusy || (branchId && !checkedCapacity && !capacityError) ? 'Checking norms, showroom stock and open orders…' : null}
                                {checkedCapacity && <p>Order allowance = norm − actual stock − open orders. {checkedCapacity.snapshotDate ? `Stock snapshot: ${String(checkedCapacity.snapshotDate).slice(0, 10)}.` : ''}</p>}
                                {checkedCapacity && !capacityAllowed && <p>Reduce or remove the unavailable quantities below before submitting.</p>}
                                {capacityError && <p role="alert">{capacityError} <AppButton variant="secondary" onClick={() => setCapacityRetry((value) => value + 1)}>Retry allowance</AppButton></p>}
                            </div>
                        </div>
                    )}
                    {byVendor.map((group) => (
                        <div key={group.vendor_id} className="cart-group">
                            {draftsByVendor[group.vendor_id] && <div className="cart-branch-panel">
                                <p className="cart-branch-panel__hint">Draft {draftsByVendor[group.vendor_id].order.order_no} is kept for retry. An unchanged basket reuses this order.</p>
                                <AppButton variant="secondary" onClick={() => goToOrder(draftsByVendor[group.vendor_id].order)}>Open saved draft</AppButton>
                            </div>}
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
                                    disabled={branchesBusy || !!branchError || !branchId || capacityBusy || !capacityAllowed || (sendingId !== null && sendingId !== group.vendor_id)}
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
                                        allowance={capacityByProduct.get(Number(it.product.id))}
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

const CartLine = ({ item, allowance, onChangeQty, onRemove }) => {
    const p = item.product;
    return (
        <li className="cart-line">
            <div className="cart-line__photo">
                {p.primary_photo_url
                    ? <SafeProductImg src={p.primary_photo_url} alt={p.name} />
                    : <span style={{ fontSize: 9, color: 'var(--text-muted)' }}>No photo</span>}
            </div>
            <div className="cart-line__info">
                {allowance && <div className="norm-cart-allowance" aria-live="polite">
                    <strong>Can order: {Number(allowance.maxQuantity || 0).toLocaleString('en-IN')} pcs</strong>
                    <span>Norm {allowance.normPcs == null ? 'Not set' : Number(allowance.normPcs).toLocaleString('en-IN')} · Actual {allowance.actualPcs == null ? 'No data' : Number(allowance.actualPcs).toLocaleString('en-IN')} · Open {allowance.committedPcs == null ? 'No data' : Number(allowance.committedPcs).toLocaleString('en-IN')}</span>
                    {[allowance.normWeight, allowance.actualWeight, allowance.committedWeight, allowance.availableWeight].some((value) => value != null) && <span>
                        Product {allowance.unit === 'ct' ? 'carat' : 'weight'}: Norm {budgetMetric(allowance.normWeight, allowance.unit)} · Actual {budgetMetric(allowance.actualWeight, allowance.unit)} · Open {budgetMetric(allowance.committedWeight, allowance.unit)} · Remaining {budgetMetric(allowance.availableWeight, allowance.unit)}
                    </span>}
                    {allowance.reason && <span>{allowance.reason}</span>}
                    {item.qty > Number(allowance.maxQuantity) && <span role="alert">Selected {item.qty} pcs exceeds this allowance.</span>}
                </div>}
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
                    <AppButton variant="ghost" contentLayout="grid" type="button" className="qty-stepper__btn"
                            aria-label={`Decrease ${p.name} quantity`}
                            onClick={() => onChangeQty(item.qty - 1)}
                            disabled={item.qty <= 1}>−</AppButton>
                    <AppInput layout="inline"
                        aria-label={`Order quantity for ${p.name}`}
                        type="number" min="1" max={p.stock_pcs}
                        value={item.qty}
                        onChange={(_value, e) => onChangeQty(Number(e.target.value))}
                        className="qty-stepper__input"
                    />
                    <AppButton variant="ghost" contentLayout="grid" type="button" className="qty-stepper__btn"
                            aria-label={`Increase ${p.name} quantity`}
                            onClick={() => onChangeQty(item.qty + 1)}
                            disabled={item.qty >= p.stock_pcs || (allowance && item.qty >= Number(allowance.maxQuantity))}>+</AppButton>
                </div>
                <AppButton variant="ghost" contentLayout="grid" type="button" className="qty-stepper__remove"
                        onClick={onRemove} aria-label="Remove" title="Remove">
                    <IconX size={12} />
                </AppButton>
            </div>
        </li>
    );
};

export default VendorCartDrawer;
