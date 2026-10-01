/* Norm scope → slab lookup for the vendor cart (D-Norm-coverage-to-order-t-7).
 *
 * The owner decided (19-Sep-2026) that the cart blocks Send while a norm
 * scope's selected pieces exceed its allowance. The allowance is read per norm
 * slab (GET /vendors/orders/capacity/norms/:slabId/vendors), but a cart line
 * carries only norm_scope_id and order_branch_id: CartContext keeps a fixed
 * field list. The norm drawer therefore records here which slab and showroom
 * each scope belongs to, and the cart looks the slab up when it opens.
 *
 * Entries hold ids only (no names, prices or customer data). They are kept per
 * signed-in actor beside that actor's cart, so a reload keeps the check. Browser
 * storage can be missing or throw (private window, blocked site data); an
 * in-memory copy then answers for this tab, and a scope with no entry simply
 * gets no client check. The server re-checks the allowance on every send. */
import { cartStorageKey } from '../../utils/cartQuantity.js';

const MAX_ENTRIES = 200;
const memory = new Map();

const storageKeyFor = (user) => {
    const cartKey = cartStorageKey(user);
    return cartKey ? `${cartKey}.norm-scopes` : null;
};

const positiveId = (value) => {
    const number = Number(value);
    return Number.isSafeInteger(number) && number > 0 ? number : null;
};

const cleanEntries = (value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const entries = {};
    for (const [key, entry] of Object.entries(value)) {
        const scopeId = positiveId(key);
        const slabId = positiveId(entry?.slab_id);
        const branchId = positiveId(entry?.branch_id);
        if (scopeId && slabId && branchId) entries[scopeId] = { slab_id: slabId, branch_id: branchId, at: Number(entry.at) || 0 };
    }
    return entries;
};

/* Storage carries other tabs' entries; this tab's copy carries any entry a
   failed write left out. The newer entry of the two wins. */
const readEntries = (key) => {
    let stored = {};
    try {
        const raw = globalThis.localStorage?.getItem(key);
        if (raw) stored = cleanEntries(JSON.parse(raw));
    } catch { /* unreadable storage: this tab's copy still answers */ }
    const merged = { ...stored };
    for (const [scope, entry] of Object.entries(memory.get(key) || {})) {
        if (!merged[scope] || merged[scope].at < entry.at) merged[scope] = entry;
    }
    return merged;
};

/** Records that `scopeId` is the norm scope of slab `slabId` at showroom
 *  `branchId` for this actor. Invalid ids are ignored. */
export const rememberNormScope = (user, { scopeId, slabId, branchId } = {}) => {
    const key = storageKeyFor(user);
    const scope = positiveId(scopeId), slab = positiveId(slabId), branch = positiveId(branchId);
    if (!key || !scope || !slab || !branch) return;
    const entries = readEntries(key);
    const current = entries[scope];
    if (current && current.slab_id === slab && current.branch_id === branch) return;
    entries[scope] = { slab_id: slab, branch_id: branch, at: Date.now() };
    /* Keep the newest entries only; a scope that falls out just loses the
       client-side check. */
    const kept = Object.fromEntries(Object.entries(entries)
        .sort(([, a], [, b]) => b.at - a.at).slice(0, MAX_ENTRIES));
    memory.set(key, kept);
    try { globalThis.localStorage?.setItem(key, JSON.stringify(kept)); }
    catch { /* quota or blocked storage: the in-memory copy still answers */ }
};

/** The slab id recorded for `scopeId` at showroom `branchId`, or null when
 *  none is recorded (or it was recorded for another showroom). */
export const normScopeSlab = (user, scopeId, branchId) => {
    const key = storageKeyFor(user);
    const scope = positiveId(scopeId), branch = positiveId(branchId);
    if (!key || !scope || !branch) return null;
    const entry = readEntries(key)[scope];
    return entry && entry.branch_id === branch ? entry.slab_id : null;
};

/* Order statuses whose lines already hold capacity commitments: the backend's
   INCOMING_COMMITMENT_ORDER_STATUSES (orderCapacity.rules.js). A refreshed
   allowance already counts such an order's pieces as incoming. */
export const COMMITTED_ORDER_STATUSES = Object.freeze(['pending_approval', 'sent_to_vendor', 'confirmed_by_vendor', 'dispatched', 'completed']);
export const orderCommitted = (status) => COMMITTED_ORDER_STATUSES.includes(status);

/** The allowance the cart checks a norm scope's selected pieces against, from
 *  the refreshed norm-options response of that scope's slab (`result`), or
 *  null when it is not known. Null means no client-side block; the server
 *  checks again on send. Owner rule (1-Oct-2026): a warehouse (any branch
 *  whose Sells flag is Warehouse) may order any quantity, so a response carrying the
 *  warehouse marker, on itself or on its capacity, is never a cap. */
export const normScopeAllowance = (result, scopeId) => {
    const capacity = result?.capacity;
    if (result?.warehouse === true || capacity?.warehouse === true) return null;
    return capacity && Number(capacity.scope_id) === scopeId &&
        capacity.allowance != null && Number.isFinite(Number(capacity.allowance)) ? Number(capacity.allowance) : null;
};

/** Norm lines grouped by scope: [{ scopeId, branchId, slabId, pcs, vendorIds }].
 *  `slabId` is the slab the line carries (first non-null wins); it is null for
 *  a line saved before DESIGN-R1-G5-FU5, and the drawer then falls back to
 *  normScopeSlab's stored entry.
 *  Catalog lines (no norm scope) are left out. `byVendor` is CartContext's.
 *  Vendor groups listed in `skipVendorIds` (an order already submitted for
 *  them) are left out too, so their pieces are not counted twice. */
export const groupNormScopes = (byVendor = [], { skipVendorIds = [] } = {}) => {
    const skipped = new Set(skipVendorIds.map(String));
    const scopes = new Map();
    for (const group of byVendor) {
        if (skipped.has(String(group.vendor_id))) continue;
        for (const item of group.items || []) {
            const scopeId = positiveId(item.product?.norm_scope_id);
            if (!scopeId) continue;
            const branchId = positiveId(item.product?.order_branch_id);
            const key = `${scopeId}:${branchId || ''}`;
            const scope = scopes.get(key) || { scopeId, branchId, slabId: null, pcs: 0, vendorIds: [] };
            if (scope.slabId == null) scope.slabId = positiveId(item.product?.norm_slab_id) || null;
            scope.pcs += Number(item.qty) || 0;
            if (!scope.vendorIds.includes(group.vendor_id)) scope.vendorIds.push(group.vendor_id);
            scopes.set(key, scope);
        }
    }
    return [...scopes.values()];
};
