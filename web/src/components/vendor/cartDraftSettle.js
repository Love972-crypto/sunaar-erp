import { vendorOrderApi } from '../../api/vendorOrder.api.js';

/* The cart's order-request slot and the settle flow for a draft an earlier
   send attempt left behind (W3-03, BUGF-01, U177). Moved out of
   VendorCartDrawer.jsx so web/test/cartDraftSettle.test.mjs can exercise it;
   the drawer imports everything from here. */

export const httpStatus = (error) => error?.response?.status;

/* One sessionStorage slot per actor and vendor, never per branch: changing the
   order branch must still find the draft the previous attempt created. The slot
   holds only IDs, quantities and the request identity:
     { fingerprint, key }                     request identity, nothing created
     { fingerprint, key, uncertain: true }    create sent, response never arrived
     { fingerprint, key, orderId, orderNo }   draft created, send not confirmed
   It is removed once a send or a cancellation is confirmed. */
export const orderSlotKey = (user, vendorId) => `sunaar.order-request:${user?.account_type}:${user?.id || user?.sub}:${vendorId}`;
export const readOrderSlot = (slot) => {
    try {
        const value = JSON.parse(sessionStorage.getItem(slot) || 'null');
        return value && typeof value === 'object' && typeof value.fingerprint === 'string' ? value : null;
    } catch { return null; }
};
export const writeOrderSlot = (slot, value) => sessionStorage.setItem(slot, JSON.stringify(value));
export const dropOrderSlot = (slot) => {
    try { sessionStorage.removeItem(slot); } catch { /* storage unavailable: nothing is left to retry */ }
};
export const holdsDraft = (slot) => Boolean(slot && (slot.orderId || slot.uncertain));

/* Settle the draft an earlier attempt left for this vendor before the cart
   changes shape. Outcomes:
     clear      no open draft remains (never created, already cancelled, gone)
     cancelled  the stale draft_cart order was cancelled
     submitted  the order already left draft_cart; it is never cancelled here
   Throws when the outcome cannot be confirmed; the slot is then kept so the
   next attempt settles it again instead of creating a second order. */
export const retirePreviousDraft = async (slot, previous, remark) => {
    let orderId = previous.orderId;
    let orderNo = previous.orderNo;
    if (!orderId && previous.uncertain) {
        /* The create response was lost. ASK whether that request committed
           (GET /vendors/orders/requests/:key, read-only, own requests only)
           instead of replaying the create: a replay that never committed would
           open a new draft only to cancel it here (U177). Not found means the
           create never committed; an order found is settled below. */
        if (!previous.key) { dropOrderSlot(slot); return { outcome: 'clear' }; }
        let request = null;
        try { request = await vendorOrderApi.orderRequest(previous.key); }
        catch (error) {
            /* 404: no such request. 422: the key was never a valid request key,
               so no create could have committed under it. */
            if ([404, 422].includes(httpStatus(error))) { dropOrderSlot(slot); return { outcome: 'clear' }; }
            throw error;
        }
        if (!request?.found || request.order?.id == null) { dropOrderSlot(slot); return { outcome: 'clear' }; }
        orderId = request.order.id; orderNo = request.order.order_no || orderNo;
    }
    if (!orderId) { dropOrderSlot(slot); return { outcome: 'clear' }; }
    /* Cancel is also allowed from pending_approval (and for approvers from
       sent_to_vendor), so a send that committed without its response arriving
       must be recognised before cancelling, not after. */
    let current = null;
    try { ({ data: current } = await vendorOrderApi.get(orderId)); }
    catch (error) {
        if (httpStatus(error) === 404) { dropOrderSlot(slot); return { outcome: 'clear' }; }
        throw error;
    }
    orderNo = current?.order_no || orderNo;
    if (current?.status === 'cancelled_by_manager') { dropOrderSlot(slot); return { outcome: 'clear' }; }
    if (current?.status !== 'draft_cart') { dropOrderSlot(slot); return { outcome: 'submitted', orderId, orderNo }; }
    /* expectedStatus: the server refuses (409) if the draft moved on after the
       read above, so a send that landed in between is never cancelled. */
    try { await vendorOrderApi.cancel(orderId, remark, { expectedStatus: 'draft_cart' }); }
    catch (error) {
        if (httpStatus(error) === 409) { dropOrderSlot(slot); return { outcome: 'submitted', orderId, orderNo }; }
        throw error;
    }
    dropOrderSlot(slot);
    return { outcome: 'cancelled', orderId, orderNo };
};
