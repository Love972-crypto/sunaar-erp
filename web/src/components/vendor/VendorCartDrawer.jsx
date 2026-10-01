import { Button, IconButton } from '../../anvatrix/Button.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { SafeProductImg } from './SafeProductImg.jsx';

import { IconCheck, IconTrash } from '../ui/Icons.jsx';
import { SelectField } from '../../anvatrix/Fields.jsx';
import { Banner } from '../../anvatrix/Data.jsx';
import { vendorOrderApi } from '../../api/vendorOrder.api.js';
/* U177: the per-vendor order slot and the settle flow live in cartDraftSettle.js
   (moved unchanged apart from the settle fix), so they can be unit tested. */
import {
  dropOrderSlot, holdsDraft, httpStatus, orderSlotKey, readOrderSlot, retirePreviousDraft, writeOrderSlot } from
'./cartDraftSettle.js';
import { orgApi } from '../../api/org.js';
import { invalidateOrderCapacityViews } from '../../api/queryClient.js';
import { useCart } from '../../context/CartContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { canApproveVendorOrders, isShowroomOrderRole } from '../../utils/permissions.js';
import { availabilityExhaustedMessage, availabilityShortItems, orderablePcs, validateCartLine } from '../../utils/cartQuantity.js';
import { ConfirmDialog } from '../ui/ConfirmDialog.jsx';
import { useApiQueries, useApiQuery } from '../../hooks/useApiQuery.js';
import { describeBlock, normSlabLabel } from '../stock/NormOrderDrawer.jsx';
import { groupNormScopes, normScopeAllowance, normScopeSlab, orderCommitted } from './normCartScopes.js';
import { Drawer, Section } from '../../anvatrix/Chrome.jsx';
import {
  CapacityReadinessNotice, capacityReviewPath, readinessDisablesOrdering, readinessForBranch } from
'./CapacityReadinessNotice.jsx';

const catLabel = (v) => v === 'gold-plain' ? 'Gold Plain' :
v === 'diamond' ? 'Diamond' : v === 'antique' ? 'PJWS Jewellery' : v;

const pcsText = (value) => Number(value).toLocaleString('en-IN');

const CLEARING = 'clear-all';
const SUPERSEDED_REMARK = 'Superseded by edited cart before sending';
const CLEARED_REMARK = 'Cart cleared before sending';
const REMOVED_REMARK = 'Removed from cart before sending';

/**
 * Persistent cart side-drawer. Items grouped by vendor; each vendor
 * gets its own "Send order" button → emits one DB order with all that
 * vendor's items + per-item qty.
 *
 * Cart persists in localStorage (see CartContext) so it survives nav.
 * Sending an order clears only that vendor's items — selections for
 * other vendors stay intact.
 */
export const VendorCartDrawer = ({ open, onClose, onSent, initialBranchId }) => {
  const { user } = useAuth();
  /* A showroom order does not reach the vendor on send — it waits for head
     office. The wording has to say so, or the user walks away believing the
     vendor already has it. */
  const needsApproval = isShowroomOrderRole(user);
  const { byVendor, itemCount, totalPcs, updateQty, removeItem, clear, clearVendors } = useCart();
  const navigate = useNavigate();
  const [sendingId, setSendingId] = useState(null);
  const [createdOrders, setCreatedOrders] = useState([]);
  /* Owner, 1-Oct-2026: every line whose vendor pieces are already on other open
     orders, shown at once in one modal: { vendorId, items } (availabilityShortItems). */
  const [duplicates, setDuplicates] = useState(null);
  const [branches, setBranches] = useState([]);
  const [branchId, setBranchId] = useState('');
  const sending = useRef(false);
  const mappedBranches = useMemo(() => [...new Set(byVendor.flatMap((group) => group.items).
  map((item) => Number(item.product.order_branch_id)).filter(Boolean))], [byVendor]);
  const lockedBranchId = mappedBranches.length === 1 ? mappedBranches[0] : null;

  const isAdmin = ['super_admin', 'admin'].includes(user?.role);
  /* /me revalidation replaces the user object, and its branch_ids array, every
     90 seconds and whenever the tab becomes visible. Depend on the branch set's
     value so an unchanged set never re-runs the fetch or seeding below. */
  const branchKey = JSON.stringify([...new Set((Array.isArray(user?.branch_ids) ? user.branch_ids : []).
  map(Number).filter(Boolean))].sort((a, b) => a - b));
  const branchIds = useMemo(() => JSON.parse(branchKey), [branchKey]);
  const needsBranchChoice = isAdmin || branchIds.length > 1;
  const loadsBranches = isAdmin || branchIds.length > 0;
  const branchOptions = useMemo(() => branches.map((branch) => ({
    value: String(branch.id),
    label: `${branch.code} - ${branch.name || branch.city || ''}`.trim()
  })), [branches]);

  const canReviewCapacity = canApproveVendorOrders(user);
  /* W5-03: every ordering role reads /capacity/readiness/mine. Showroom
     staff must see why Send is disabled; the reviewer-only readiness
     endpoint 403s them. */
  const checksReadiness = Boolean(open && itemCount > 0);
  const readinessQuery = useApiQuery(['vendors', 'ordering-readiness'], () => vendorOrderApi.orderingReadiness(),
  { enabled: checksReadiness, retry: false, staleTime: 0 });
  const readiness = readinessForBranch(readinessQuery.data, branchId);
  const readinessBlocksSend = readinessDisablesOrdering(readiness);
  const checkingReadiness = checksReadiness && readinessQuery.isFetching;

  /* D-Norm-coverage-to-order-t-7 (owner, 19-Sep-2026): norm lines are
     grouped by norm scope, and each scope's allowance is read again when the
     cart opens. Pieces selected above it disable Send for every vendor
     group holding that scope's lines, before anything is placed; the server
     still refuses on send. A scope whose slab or allowance is not known gets
     no client-side block. Neither does a warehouse (owner rule, 1-Oct-2026):
     the norm drawer gives its lines no norm scope, so they are never grouped
     here, and options that carry the warehouse marker are never a cap. */
  const normScopes = useMemo(() => groupNormScopes(byVendor)
  /* The line's own slab first (DESIGN-R1-G5-FU5); normScopeSlab's stored
     entry is only the fallback for a cart saved before that. A scope with
     neither still gets no client check — the server 409 is the real guard. */.
  map((scope) => ({ ...scope, slabId: scope.slabId ?? normScopeSlab(user, scope.scopeId, scope.branchId) })).
  filter((scope) => scope.slabId), [byVendor, user]);
  const normCapQueries = useApiQueries(normScopes.map((scope) => ({
    key: ['vendors', 'norm-options', 'cart-cap', user?.id, scope.branchId, scope.slabId],
    fetcher: () => vendorOrderApi.normVendors(scope.slabId, { branch_id: scope.branchId, page: 1 }),
    options: { enabled: Boolean(open), retry: false, staleTime: 0 }
  })));
  const normCaps = normScopes.map((scope, index) => {
    const result = normCapQueries.results[index];
    /* Null (no client block) when the allowance is not known, and for a
       warehouse, which is never capped (owner rule, 1-Oct-2026). */
    const allowance = normScopeAllowance(result, scope.scopeId);
    return { ...scope, allowance, label: normSlabLabel(result?.norm) || 'this norm slab' };
  });
  const overCap = (scope) => scope.allowance != null && scope.pcs > scope.allowance;
  /* A Send whose response was lost can leave its order already submitted;
     the refreshed allowance then counts those pieces as incoming. So, only
     for a scope that reads over its cap, each vendor group whose order slot
     holds a created order is read back. Once that order holds commitments,
     its pieces leave the sum and its Send is not blocked, so the safe replay
     can confirm it. The slot is read on every render: it changes only
     around a send, which re-renders the drawer. */
  const slotOrders = open ? [...new Set(normCaps.filter(overCap).flatMap((scope) => scope.vendorIds))].
  map((vendorId) => ({ vendorId, orderId: readOrderSlot(orderSlotKey(user, vendorId))?.orderId })).
  filter((entry) => entry.orderId) : [];
  const slotOrderQueries = useApiQueries(slotOrders.map((entry) => ({
    key: ['vendors', 'orders', 'cart-slot', user?.id, entry.orderId],
    fetcher: () => vendorOrderApi.get(entry.orderId),
    options: { enabled: Boolean(open), retry: false, staleTime: 0 }
  })));
  const submittedVendors = slotOrders.
  filter((entry, index) => orderCommitted(slotOrderQueries.results[index]?.data?.status)).
  map((entry) => entry.vendorId);
  const counted = submittedVendors.length ? groupNormScopes(byVendor, { skipVendorIds: submittedVendors }) : null;
  const overCapScopes = (counted ? normCaps.map((scope) => {
    const left = counted.find((entry) => entry.scopeId === scope.scopeId && entry.branchId === scope.branchId);
    return { ...scope, pcs: left?.pcs || 0, vendorIds: left?.vendorIds || [] };
  }) : normCaps).filter(overCap);
  const overCapVendors = new Set(overCapScopes.flatMap((scope) => scope.vendorIds));
  const checkingNormCaps = Boolean(open) && (normCapQueries.isFetching || slotOrderQueries.isFetching);
  const normCheckedVendors = new Set(normScopes.flatMap((scope) => scope.vendorIds));
  const normBlocksSend = (vendorId) => overCapVendors.has(vendorId) || checkingNormCaps && normCheckedVendors.has(vendorId);

  useEffect(() => {
    if (!open || !loadsBranches) return undefined;
    let alive = true;
    orgApi.branchesLookup().
    then((rows) => {if (alive) setBranches(rows || []);}).
    catch(() => {if (alive) setBranches([]);});
    return () => {alive = false;};
  }, [open, loadsBranches, branchKey]);

  /* Seed the order branch when the drawer opens, or when norm selections lock
     it to a branch. A branch chosen while the drawer is open is never
     overwritten by a re-render. */
  const wasOpen = useRef(false);
  const seededLock = useRef(null);
  useEffect(() => {
    const opening = open && !wasOpen.current;
    wasOpen.current = open;
    if (!open) {seededLock.current = null;return;}
    if (!needsBranchChoice) {
      /* A single-branch user has no selector, so nothing manual to keep. */
      if (branchIds.length === 1) setBranchId(String(branchIds[0]));
      return;
    }
    if (lockedBranchId) {
      if (seededLock.current !== lockedBranchId) {seededLock.current = lockedBranchId;setBranchId(String(lockedBranchId));}
      return;
    }
    seededLock.current = null;
    if (opening && initialBranchId) setBranchId(String(initialBranchId));
  }, [open, needsBranchChoice, branchIds, lockedBranchId, initialBranchId]);

  const begin = (id) => {
    if (sending.current) return false;
    sending.current = true;
    setSendingId(id);
    return true;
  };
  const finish = () => {sending.current = false;setSendingId(null);};
  const submittedNotice = (orderNo) => `${orderNo ? `Order ${orderNo}` : 'The order'} was already submitted, so it was not cancelled. Review it under Vendors → Orders.`;

  const onSend = async (group) => {
    if (!group.items.length || sending.current || checkingReadiness) return;
    if (readinessBlocksSend) {
      toast.error('Ordering is disabled for this showroom. Resolve the readiness reasons shown in the cart first.');
      return;
    }
    if (overCapVendors.has(group.vendor_id)) {
      toast.error('These pieces exceed a norm allowance. Remove the extra pieces shown in the cart first.');
      return;
    }
    if (normBlocksSend(group.vendor_id)) return;
    if (group.items.some((item) => item.product.order_branch_id && Number(item.product.order_branch_id) !== Number(branchId))) {
      toast.error('These norm selections belong to another branch. Review or remove them before sending.');return;
    }
    const invalid = group.items.map((item) => validateCartLine(item.product, item.qty)).find((result) => !result.ok);
    if (invalid) {toast.error(invalid.message);return;}
    if (needsBranchChoice && !branchId) {
      toast.error('Select a branch for this order.');
      return;
    }
    if (!begin(group.vendor_id)) return;
    const slot = orderSlotKey(user, group.vendor_id);
    let order = null;
    let retrying = false;
    try {
      const items = group.items.map((it) => ({ product_id: it.product.id, quantity: it.qty }));
      const payload = {
        vendor_id: group.vendor_id,
        items: items.sort((a, b) => a.product_id - b.product_id),
        branch_id: branchId || undefined
      };
      const fingerprint = JSON.stringify(payload);
      let previous = readOrderSlot(slot);
      /* An edited cart (quantities, items or branch) must not leave the
         draft the failed attempt created behind: settle it first. */
      if (previous && previous.fingerprint !== fingerprint && holdsDraft(previous)) {
        const retired = await retirePreviousDraft(slot, previous, SUPERSEDED_REMARK);
        if (retired.outcome !== 'clear') invalidateOrderCapacityViews();
        if (retired.outcome === 'submitted') {
          toast(`${retired.orderNo ? `Order ${retired.orderNo}` : 'The earlier order'} was already submitted. Review it under Vendors → Orders before sending this cart again.`);
          onSent?.();
          return;
        }
        previous = null;
      }
      if (previous?.orderId) {
        /* Same cart as the attempt that created this draft: send it
           again instead of creating another. Send replays safely. */
        retrying = true;
        order = { id: previous.orderId, order_no: previous.orderNo };
      } else {
        const identity = previous?.fingerprint === fingerprint && previous?.key ?
        { fingerprint, key: previous.key } : { fingerprint, key: crypto.randomUUID() };
        try {writeOrderSlot(slot, { ...identity, uncertain: true });}
        catch {throw new Error('The order request could not be saved for safe retries. Enable browser storage and try again.');}
        try {
          ({ data: order } = await vendorOrderApi.create(payload, identity.key));
        } catch (error) {
          /* A 4xx means the server rolled the request back. A lost
             response or a gateway error leaves the outcome uncertain. */
          const status = httpStatus(error);
          if (status >= 400 && status < 500) {
            try {writeOrderSlot(slot, identity);} catch {/* the identity stays marked uncertain */}
          }
          throw error;
        }
        try {writeOrderSlot(slot, { ...identity, orderId: order.id, orderNo: order.order_no });}
        catch {/* the send below follows at once; a failure there is reported with the order number */}
      }
      /* One click does create + send. The SERVER decides where that
         lands from the actor's role — showroom to pending_approval,
         approver straight to the vendor — so the client never gets to
         choose, and we read the outcome back off the response. */
      const { data: sent } = await vendorOrderApi.send(order.id, null);
      dropOrderSlot(slot);
      invalidateOrderCapacityViews();
      const orderNo = sent?.order_no || order.order_no;
      toast.success(sent?.status === 'pending_approval' ?
      `Order ${orderNo} submitted for approval. Head office reviews it before ${group.vendor_name} is notified.` :
      `Order ${orderNo} sent to ${group.vendor_name}.`);
      setCreatedOrders((prev) => [...prev.filter((created) => created.id !== order.id), { ...order, order_no: orderNo }]);
      clearVendors([group.vendor_id]);
      /* Tell the parent to refresh its list — catalog needs to
         reflect new active_order_count, possibly stock changes. */
      onSent?.();
    } catch (err) {
      /* Another open order took the pieces first (OQ-11): say how many are free. */
      const message = availabilityExhaustedMessage(err) || getApiErrorMessage(err, needsApproval ?
      'Could not submit the order for approval.' :
      'Could not send order.');
      const values = err?.response?.data?.details;
      const quantities = values && ['norm', 'stock', 'commitments', 'allowance'].every((key) => Number.isFinite(values[key])) ?
      ` Norm ${values.norm} pcs · Stock ${values.stock} pcs · Incoming ${values.commitments} pcs · Allowance ${values.allowance} pcs.` : '';
      let stale = '';
      if (retrying && [404, 409].includes(httpStatus(err))) {
        /* A draft cancelled or removed elsewhere can never be sent; forget
           it so the next attempt creates a fresh order. */
        const stillOpen = httpStatus(err) === 404 ? false :
        await vendorOrderApi.get(order.id).then(({ data }) => data?.status !== 'cancelled_by_manager').catch(() => true);
        if (!stillOpen) {
          dropOrderSlot(slot);
          stale = ` ${order.order_no ? `Draft ${order.order_no}` : 'The earlier draft'} is no longer open; sending again creates a new order.`;
        }
      }
      /* Pieces already on other open orders: list every such line at once,
         with a one-click remove-and-send, instead of one toast per click. */
      const shortItems = availabilityShortItems(err);
      if (shortItems.length) {
        setDuplicates({ vendorId: group.vendor_id, items: shortItems });
        if (stale) toast(stale.trim());
        return;
      }
      const code = err?.response?.data?.code;
      const block = httpStatus(err) === 409 && code ? describeBlock(code, canReviewCapacity) : null;
      const hint = block?.action && !message.includes(block.action) ? ` ${block.action}` : '';
      toast.error(`${message}${quantities}${stale}${hint}`);
    } finally {finish();}
  };

  /* The modal's confirm: a line with no free piece leaves the cart, a line with
     some free pieces is lowered to them, and the rest of the order is sent at
     once. Nothing left: the unsent draft is cancelled, as when a vendor's last
     line is removed by hand. */
  const removeDuplicatesAndSend = async () => {
    const pending = duplicates;
    if (!pending || sending.current) return;
    const group = byVendor.find((entry) => Number(entry.vendor_id) === Number(pending.vendorId));
    if (!group) {setDuplicates(null);return;}
    const short = new Map(pending.items.map((item) => [Number(item.productId), item]));
    const kept = [], lowered = [], dropped = [];
    for (const item of group.items) {
      const hit = short.get(Number(item.product.id));
      if (!hit) kept.push(item);
      else if (hit.available > 0 && hit.available < item.qty) {kept.push({ ...item, qty: hit.available });lowered.push(item);}
      else dropped.push(item);
    }
    if (!kept.length) {
      if (!begin(group.vendor_id)) return;
      try {
        const { submitted } = await retireVendorDrafts([group.vendor_id], REMOVED_REMARK);
        for (const item of dropped) removeItem(item.product.id);
        setDuplicates(null);
        toast(`Every item for ${group.vendor_name} was already on an open order, so nothing was sent.${submitted.length ? ` ${submitted.map(submittedNotice).join(' ')}` : ''}`);
      } catch (error) {
        toast.error(`${getApiErrorMessage(error, 'Could not cancel the unsent draft order.')} The items were kept so you can try again.`);
      } finally {finish();}
      return;
    }
    for (const item of lowered) {
      const result = updateQty(item.product.id, short.get(Number(item.product.id)).available);
      if (!result.ok) {toast.error(result.message);return;}
    }
    for (const item of dropped) removeItem(item.product.id);
    setDuplicates(null);
    toast(`${dropped.length ? `Removed ${dropped.length} item${dropped.length === 1 ? '' : 's'}` : ''}${dropped.length && lowered.length ? ', ' : ''}${lowered.length ? `lowered ${lowered.length} to the free pieces` : ''}. Sending the rest.`);
    await onSend({ ...group, items: kept });
  };

  /* Clear all and removing a vendor's last line discard that cart, so any
     draft an earlier failed send created for it is cancelled first. If that
     cannot be confirmed the cart is kept, so the user can try again. */
  const retireVendorDrafts = async (vendorIds, remark) => {
    const result = { changed: false, submitted: [] };
    for (const vendorId of vendorIds) {
      const slot = orderSlotKey(user, vendorId);
      const previous = readOrderSlot(slot);
      if (!previous) continue;
      if (!holdsDraft(previous)) {dropOrderSlot(slot);continue;}
      const retired = await retirePreviousDraft(slot, previous, remark);
      if (retired.outcome !== 'clear') result.changed = true;
      if (retired.outcome === 'submitted') result.submitted.push(retired.orderNo);
    }
    if (result.changed) {invalidateOrderCapacityViews();onSent?.();}
    return result;
  };

  const onClearAll = async () => {
    if (!begin(CLEARING)) return;
    try {
      const { submitted } = await retireVendorDrafts(byVendor.map((group) => group.vendor_id), CLEARED_REMARK);
      clear();
      if (submitted.length) toast(`Cart cleared. ${submitted.map(submittedNotice).join(' ')}`);else
      toast('Cart cleared.');
    } catch (error) {
      toast.error(`${getApiErrorMessage(error, 'Could not cancel the unsent draft order.')} The cart was kept so you can try again.`);
    } finally {finish();}
  };

  const onRemoveItem = async (group, item) => {
    if (group.items.length > 1) {removeItem(item.product.id);return;}
    const slot = orderSlotKey(user, group.vendor_id);
    if (!holdsDraft(readOrderSlot(slot))) {dropOrderSlot(slot);removeItem(item.product.id);return;}
    if (!begin(group.vendor_id)) return;
    try {
      const { submitted } = await retireVendorDrafts([group.vendor_id], REMOVED_REMARK);
      removeItem(item.product.id);
      if (submitted.length) toast(submitted.map(submittedNotice).join(' '));
    } catch (error) {
      toast.error(`${getApiErrorMessage(error, 'Could not cancel the unsent draft order.')} The item was kept so you can try again.`);
    } finally {finish();}
  };

  const goToOrder = (order) => {
    onClose?.();
    navigate(`/vendors/orders/${order.id}`);
  };

  const duplicateGroup = duplicates ? byVendor.find((entry) => Number(entry.vendor_id) === Number(duplicates.vendorId)) : null;
  const duplicateIds = new Set((duplicates?.items || []).map((item) => Number(item.productId)));
  const sendableAfter = duplicateGroup ? duplicateGroup.items.filter((item) => {
    const hit = duplicates.items.find((entry) => Number(entry.productId) === Number(item.product.id));
    return !duplicateIds.has(Number(item.product.id)) || (hit && hit.available > 0);
  }).length : 0;

  return (
    <>
    <ConfirmDialog
      open={Boolean(duplicates)}
      tone="primary"
      busy={sendingId !== null}
      title={`${duplicates?.items.length || 0} item${duplicates?.items.length === 1 ? ' is' : 's are'} already on other open orders`}
      cancelLabel="Keep editing"
      confirmLabel={sendableAfter ? `Remove duplicates & ${needsApproval ? 'submit' : 'send'} the rest` : 'Remove duplicates'}
      onCancel={() => setDuplicates(null)}
      onConfirm={removeDuplicatesAndSend}
      message={duplicates && <>
          <p>{sendableAfter ?
          `These vendor pieces are already ordered, so they cannot be ordered again. Remove them (a line with some free pieces is lowered to them) and ${needsApproval ? 'submit' : 'send'} the other ${sendableAfter} item${sendableAfter === 1 ? '' : 's'}.` :
          'Every item in this order is already on another open order. Remove them; nothing is sent.'}</p>
          <ul aria-label="Items already on other open orders" style={{ maxHeight: '50vh', overflowY: 'auto', margin: 0, paddingLeft: 'var(--space-4)' }}>
              {duplicates.items.map((item) =>
          <li key={item.productId}>
                      {`${item.name}${item.tag ? ` (${item.tag})` : ''} · asked ${pcsText(item.requested)} · free ${pcsText(item.available)}${item.heldBy.length ? ` · already on ${item.heldBy.join(', ')}` : ''}`}
                  </li>
          )}
          </ul>
      </>} />
    <Drawer
      open={open}
      onClose={onClose}
      title="Your cart"
      sub={itemCount === 0 ?
      'No items yet.' :
      `${itemCount} item${itemCount === 1 ? '' : 's'} · ${totalPcs} pcs across ${byVendor.length} vendor${byVendor.length === 1 ? '' : 's'}`}
      width={560}
      footer={
      <div className="vp-drawer-foot">
                    {createdOrders.length > 0 &&
        <div className="vp-drawer-foot__meta">
                            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                                {needsApproval ? 'Submitted' : 'Sent'} {createdOrders.length} order{createdOrders.length === 1 ? '' : 's'}:
                            </span>
                            {createdOrders.map((o) =>
          <Button key={o.id} type="button"
          onClick={() => goToOrder(o)}
          label={o.order_no}
          variant="ghost"
          size="sm"
          style={{ fontSize: 11, cursor: 'pointer', border: 'none' }} />
          )}
                        </div>
        }
                    <div className="vp-drawer-foot__actions">
                        <Button label="Keep shopping" variant="ghost" size="md" onClick={onClose} />

          
                        {itemCount > 0 && <Button label="Clear all"

          variant="secondary"
          size="md"

          onClick={onClearAll}
          loading={sendingId === CLEARING}
          disabled={sendingId !== null && sendingId !== CLEARING}
          className="is-danger-subtle" icon={<IconTrash size={13} />} />



          }
                    </div>
                </div>
      }>
      
            {itemCount === 0 ?
      <div style={{
        padding: '40px 20px', textAlign: 'center',
        color: 'var(--text-muted)', fontSize: 13
      }}>
                    Browse the catalog and tap <strong>Add to cart</strong> on products you want.
                    Items collect here until you {needsApproval ? 'submit the order for approval' : 'send the order'}.
                </div> :

      <div className="cart-drawer-body">
                    {needsApproval &&
        <div className="cart-branch-panel">
                            <p className="cart-branch-panel__hint">
                                Orders from your showroom go to head office first. This one will sit
                                as <strong>Pending Approval</strong> under Vendors → Orders — the
                                vendor is notified only once it is approved.
                            </p>
                        </div>
        }
                    {needsBranchChoice &&
        <div className="cart-branch-panel">
                            <SelectField
            label="Order branch"
            value={branchId}
            onChange={setBranchId}
            options={branchOptions}
            placeholder="Select branch..."
            disabled={Boolean(lockedBranchId) || sendingId !== null} />
          
                            <p className="cart-branch-panel__hint">
                                Orders stay visible only inside the selected branch scope.
                            </p>
                        </div>
        }
                    <CapacityReadinessNotice
          query={readinessQuery}
          view={readiness}
          actionLabel="send"
          onResolve={canReviewCapacity ?
          (tab) => {onClose?.();navigate(capacityReviewPath(tab, branchId));} :
          undefined} />
        
                    {overCapScopes.map((scope) =>
        <Banner
          key={`${scope.scopeId}:${scope.branchId}`}
          tone="danger"
          title={`${pcsText(scope.pcs)} pcs selected, but only ${pcsText(scope.allowance)} pcs can be ordered for ${scope.label}.`}
          body={`Remove ${pcsText(scope.pcs - scope.allowance)} pcs. Nothing has been placed.`} />
        )}
                    {byVendor.map((group) =>
        <Section
          key={group.vendor_id}
          title={group.vendor_name}
          headingLevel={3}
          sub={group.contact_person ? `Contact: ${group.contact_person}` : undefined}
          actions={
          <Button
            variant="primary"
            size="sm"
            loading={sendingId === group.vendor_id}
            disabled={sendingId !== null && sendingId !== group.vendor_id ||
            sendingId === null && (readinessBlocksSend || checkingReadiness || normBlocksSend(group.vendor_id))}
            onClick={() => onSend(group)}
            icon={<IconCheck size={12} />}>
            {needsApproval ? 'Submit for approval' : 'Send order'} ({group.items.reduce((s, i) => s + i.qty, 0)} pcs)
          </Button>
          }>
        
                            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                                {group.items.map((it) =>
            <CartLine
              key={it.product.id}
              item={it}
              disabled={sendingId !== null}
              onChangeQty={(q) => {
                const result = updateQty(it.product.id, q);
                if (!result.ok) toast.error(result.message);
              }}
              onRemove={() => onRemoveItem(group, it)} />

            )}
                            </ul>
                        </Section>
        )}
                </div>
      }
        </Drawer>
    </>);

};

/* Quantity and removal wait while an order for this cart is being sent or
   cancelled, so the cart cannot change under a request that is still running. */
const CartLine = ({ item, disabled, onChangeQty, onRemove }) => {
  const p = item.product;
  /* OQ-11 (U177): the pieces free to order (available_pcs), else the vendor's
     stock, as the catalog last reported them; the server checks again on send. */
  const free = orderablePcs(p);
  const stock = Number(p.stock_pcs);
  const held = free != null && Number.isInteger(stock) && free < stock;
  return (
    <li className="cart-line">
            <div className="cart-line__photo">
                {p.primary_photo_url ?
        <SafeProductImg src={p.primary_photo_url} alt={p.name} /> :
        <span style={{ fontSize: 9, color: 'var(--text-muted)' }}>No photo</span>}
            </div>
            <div className="cart-line__info">
                <div className="cart-line__title" title={p.name}>{p.name}</div>
                <div className="cart-line__meta">
                    {p.vendor_tag_id} · {catLabel(p.master_category)} · Net {Number(p.net_weight || 0).toFixed(2)} g
                </div>
                <div className="cart-line__meta" style={{ color: 'var(--text-muted)' }}>
                    {free == null ? 'Available: not known' : `Available: ${free} pcs`}
                    {held ? ` of ${stock} · ${stock - free} on open orders` : ''}
                </div>
            </div>
            <div className="cart-line__actions">
                {/* D-Norm-coverage-to-order-t-8: each control names the item it changes. */}
                <div className="qty-stepper" role="group" aria-label={`Pieces of ${p.name}`}>
                    <IconButton
          label={`Fewer pieces of ${p.name}`}
          icon="minus"
          size="sm"
          className="qty-stepper__btn"
          onClick={() => onChangeQty(item.qty - 1)}
          disabled={disabled || item.qty <= 1} />
                    <input
            type="number" min="1" max={free ?? undefined}
            aria-label={`Pieces of ${p.name}`}
            value={item.qty}
            disabled={disabled}
            onChange={(e) => onChangeQty(Number(e.target.value))}
            className="qty-stepper__input" />
          
                    <IconButton
          label={`More pieces of ${p.name}`}
          icon="plus"
          size="sm"
          className="qty-stepper__btn"
          onClick={() => onChangeQty(item.qty + 1)}
          disabled={disabled || free == null || item.qty >= free} />
                </div>
                <IconButton type="button" className="qty-stepper__remove"
        icon="close" size="sm"
        onClick={onRemove} disabled={disabled} label={`Remove ${p.name}`} title="Remove" />
            </div>
        </li>);

};

export default VendorCartDrawer;