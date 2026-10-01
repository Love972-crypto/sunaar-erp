export const cartStorageKey = user => user?.id == null ? null
    : `sunaar.vendor.cart.v2.${user.account_type || 'staff'}.${String(user.id)}.${user.role}.${[...new Set((Array.isArray(user.branch_ids) ? user.branch_ids : []).map(String))].sort().join('-')}`;

const wholePcs = value => {
    if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value.trim()))) return null;
    const number = Number(value);
    return Number.isInteger(number) && number >= 0 && number <= 2147483647 ? number : null;
};

/* Pieces free to order (OQ-11 catalog identity, U177): the vendor's stock less
   the open pieces of pending, sent and confirmed orders, as the catalog sends
   it (available_pcs). Without a whole available_pcs the vendor's stock_pcs is
   the cap, as before. Null when neither is known. */
export const orderablePcs = product => wholePcs(product?.available_pcs) ?? wholePcs(product?.stock_pcs);

export const validateCartLine = (product, quantity) => {
    if (!wholePcs(product?.id) || !wholePcs(product?.vendor_id)) {
        return { ok: false, message: 'This catalog item has no valid product or vendor. Refresh the catalog.' };
    }
    const stock = wholePcs(product.stock_pcs);
    const available = wholePcs(product.available_pcs);
    const cap = available ?? stock;
    if (cap === null) return { ok: false, message: 'Available pieces are not known. Refresh the catalog before adding this item.' };
    const held = available !== null && stock !== null && available < stock;
    if (cap === 0) {
        return { ok: false, message: held
            ? 'Every piece of this item is already on open orders.'
            : 'This vendor has no available pieces for this item.' };
    }
    const qty = wholePcs(quantity);
    if (!qty) return { ok: false, message: 'Enter a positive whole number of pieces.' };
    if (qty > cap) {
        return { ok: false, message: held
            ? `Only ${cap.toLocaleString('en-IN')} of the vendor's ${stock.toLocaleString('en-IN')} pieces are free; the others are on open orders.`
            : `Only ${cap.toLocaleString('en-IN')} pieces are available from this vendor.` };
    }
    return { ok: true, qty, stock, available, cap };
};

/* The server's refusal when other open orders took the pieces first (409
   VENDOR_AVAILABILITY_EXHAUSTED, details stock_pcs, open_pcs, available_pcs,
   requested). Null for any other error, or when a figure is missing. */
export const availabilityExhaustedMessage = error => {
    const body = error?.response?.data;
    if (error?.response?.status !== 409 || body?.code !== 'VENDOR_AVAILABILITY_EXHAUSTED') return null;
    const available = wholePcs(body.details?.available_pcs);
    const requested = wholePcs(body.details?.requested);
    if (available === null || requested === null) return null;
    const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : '');
    const tag = text(body.details?.vendor_tag_id);
    const name = text(body.details?.product_name) ? `${text(body.details.product_name)}${tag ? ` (${tag})` : ''}: ` : '';
    /* The open orders holding the pieces, when the server names them (owner,
       1-Oct-2026: say where the piece went). */
    const heldBy = (Array.isArray(body.details?.held_by) ? body.details.held_by : [])
        .filter((held) => text(held?.order_no))
        .map((held) => `${text(held.order_no)}${text(held.branch_code) ? ` (${text(held.branch_code)})` : ''}`);
    const where = heldBy.length ? `already on open order ${heldBy.join(', ')}` : 'others are on open orders';
    return `${name}Only ${available.toLocaleString('en-IN')} of ${requested.toLocaleString('en-IN')} pcs free — ${where}.`;
};

/* Every short line of a 409 VENDOR_AVAILABILITY_EXHAUSTED (owner, 1-Oct-2026:
   all duplicates at once, not one per click): [{ productId, name, tag,
   requested, available, heldBy: ['VO-1 (KHO)'] }]. The server lists them in
   details.items; an older server sends one item flat. Empty for anything else. */
export const availabilityShortItems = error => {
    const body = error?.response?.data;
    if (error?.response?.status !== 409 || body?.code !== 'VENDOR_AVAILABILITY_EXHAUSTED') return [];
    const details = body.details && typeof body.details === 'object' ? body.details : {};
    const raw = Array.isArray(details.items) && details.items.length ? details.items : [details];
    const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : '');
    return raw.map((item) => {
        const productId = Number(item?.product_id);
        const requested = wholePcs(item?.requested);
        const available = wholePcs(item?.available_pcs);
        if (!Number.isSafeInteger(productId) || productId <= 0 || requested === null || available === null) return null;
        const heldBy = (Array.isArray(item.held_by) ? item.held_by : []).filter((held) => text(held?.order_no))
            .map((held) => `${text(held.order_no)}${text(held.branch_code) ? ` (${text(held.branch_code)})` : ''}`);
        return { productId, name: text(item.product_name) || 'Item', tag: text(item.vendor_tag_id), requested, available, heldBy };
    }).filter(Boolean);
};

export const sanitizeCart = value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const cart = {};
    for (const [id, entry] of Object.entries(value)) {
        const result = validateCartLine(entry?.product, entry?.qty);
        if (result.ok && String(entry.product.id) === id) {
            cart[id] = { product: { ...entry.product, stock_pcs: result.stock, available_pcs: result.available }, qty: result.qty };
        }
    }
    return cart;
};
