import { slabsOverlap } from './normSlab.rules.js';
import { isInterimStockReference } from './stockProofReference.rules.js';

export const capacityFailure = (code, message, details = {}, status = 409) =>
    Object.assign(new Error(message), { status, code, details });

export const nonnegativePcs = (value, field) => {
    if (value == null || value === '' || typeof value === 'boolean') throw capacityFailure('INVALID_QUANTITY', `${field} is unavailable.`);
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < 0 || number > 2147483647) throw capacityFailure('INVALID_QUANTITY', `${field} must be a non-negative whole number.`);
    return number;
};

/** A positive 32-bit whole-number identifier, or 422 INVALID_ID. Never 409:
 *  a malformed id is an input error, not a capacity decision. */
export const positiveId = (value, field) => {
    const raw = typeof value === 'string' ? value.trim() : value;
    const valid = (typeof raw === 'number' || typeof raw === 'string')
        && /^\d+$/.test(String(raw)) && Number(raw) >= 1 && Number(raw) <= 2147483647;
    if (!valid) throw capacityFailure('INVALID_ID', `${field} must be a positive whole number.`, {}, 422);
    return Number(raw);
};

/* Order statuses whose lines hold no capacity: a draft reserves nothing, and
 * cancellation or rejection finalises cancelled_pcs. Every other status keeps
 * its remaining commitment in C until stock reflects it or it is cancelled.
 * That includes the vendor 'dispatched' step (in transit) and any status added
 * later: C is summed from commitment rows and never filtered by order status,
 * so a new status can never silently release capacity. */
export const NON_COMMITTING_ORDER_STATUSES = Object.freeze(['draft_cart', 'cancelled_by_manager', 'rejected_by_approver', 'rejected_by_vendor']);
export const INCOMING_COMMITMENT_ORDER_STATUSES = Object.freeze(['pending_approval', 'sent_to_vendor', 'confirmed_by_vendor', 'dispatched', 'completed']);
export const orderHoldsCommitment = (status) => !NON_COMMITTING_ORDER_STATUSES.includes(status);

/** Canonical stock-source measurement columns (owner decision OQ-09):
 *  NW grams for gold, PJWS and others; Carat for diamond. */
export const CANONICAL_MEASUREMENT_COLUMNS = Object.freeze({ net_weight_g: 'NW', diamond_carat: 'Carat' });

export const calculateCapacity = ({ norm, stock, commitments, requested = 0 }) => {
    if (norm == null) throw capacityFailure('NORM_MISSING', 'Norm is not configured.');
    const values = { norm: nonnegativePcs(norm, 'Norm'), stock: nonnegativePcs(stock, 'Stock'),
        commitments: nonnegativePcs(commitments, 'Commitments'), requested: nonnegativePcs(requested, 'Requested quantity') };
    const allowance = Math.max(0, values.norm - values.stock - values.commitments);
    const result = { ...values, allowance, over_norm: Math.max(0, values.stock + values.commitments - values.norm) };
    if (values.norm === 0) throw capacityFailure('NORM_ZERO', 'Norm is configured as zero.', result);
    if (values.requested > allowance) throw capacityFailure('NORM_CAP_EXCEEDED', `Only ${allowance} additional pcs can be ordered for this norm scope.`, result);
    return result;
};

export const remainingCommitment = (row) => {
    const committed = nonnegativePcs(row.committed_pcs, 'Committed quantity');
    const cancelled = nonnegativePcs(row.cancelled_pcs, 'Cancelled quantity');
    const reflected = nonnegativePcs(row.reflected_pcs, 'Stock-reflected quantity');
    if (cancelled + reflected > committed) throw capacityFailure('COMMITMENT_INVALID', 'Commitment quantities do not reconcile.');
    return committed - cancelled - reflected;
};

const idOrNull = (value) => (value == null || value === '' ? null : Number(value));

/** Identifies the order piece behind a failure. vendors.order_items rows are
 *  rolled back with a failed request, so the product, vendor product code and
 *  source line key are what a caller can map back to its own input. */
export const lineFailureDetails = (line) => (line ? {
    line_id: idOrNull(line.id),
    product_id: idOrNull(line.product_id),
    vendor_product_code: line.snapshot_vendor_tag_id ?? null,
    source_line_key: line.source_line_key ?? null,
} : {});

export const measurementForLine = (line, basis) => {
    const raw = basis === 'diamond_carat' ? line.snapshot_diamond_carat : line.snapshot_net_weight;
    if (raw == null || raw === '' || !Number.isFinite(Number(raw)) || Number(raw) < 0) {
        throw capacityFailure('MEASUREMENT_UNAVAILABLE', `The order line has no valid ${basis === 'diamond_carat' ? 'diamond carat' : 'net weight in grams'} measurement.`,
            { ...lineFailureDetails(line), measurement_basis: basis });
    }
    return Number(raw);
};

/** Stock source product identity: case and surrounding spaces never make a
 *  second physical bucket ('RING' and 'Ring ' are one source product). */
export const sourceProductKey = (value) => String(value ?? '').trim().toUpperCase();

/** A physical source bucket cannot grant independent allowances to two
 * canonical products, or two overlapping intervals of the same product. */
export const assertSourceScopePeers = (scope, peers) => {
    for (const peer of peers) {
        if (Number(peer.id) === Number(scope.id) || Number(peer.branch_id) !== Number(scope.branch_id) || peer.stock_category_value !== scope.stock_category_value) continue;
        if (peer.stock_product_column !== scope.stock_product_column || peer.stock_measurement_column !== scope.stock_measurement_column) {
            throw capacityFailure('SOURCE_SCHEMA_CONFLICT', 'A branch category must use one reviewed source product and measurement column.', { scope_id: idOrNull(scope.id), peer_scope_id: idOrNull(peer.id) });
        }
        const sameProduct = Number(peer.norm_product_id) === Number(scope.norm_product_id);
        const sameSource = sourceProductKey(peer.stock_product_value) === sourceProductKey(scope.stock_product_value);
        if (sameProduct !== sameSource) {
            throw capacityFailure('SOURCE_PRODUCT_SCOPE_CONFLICT', 'A source product must identify exactly one canonical norm product in this branch.', { scope_id: idOrNull(scope.id), peer_scope_id: idOrNull(peer.id) });
        }
        const overlaps = slabsOverlap(
            { min: Number(peer.min_weight), max: Number(peer.max_weight), isTop: peer.upper_inclusive === true },
            { min: Number(scope.min_weight), max: Number(scope.max_weight), isTop: scope.upper_inclusive === true });
        if (sameSource && overlaps) {
            throw capacityFailure('SOURCE_SCOPE_OVERLAP', 'This source interval overlaps an existing reviewed stock scope.', { scope_id: idOrNull(scope.id), peer_scope_id: idOrNull(peer.id) });
        }
    }
};

// node-postgres parses DATE as local midnight. UTC conversion can shift an IST
// calendar date backwards; preserve its calendar fields instead of its instant.
export const calendarDay = (value) => (value instanceof Date
    ? `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
    : String(value ?? '').slice(0, 10));

const isoOrNull = (value) => {
    if (value == null || value === '') return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};

export const UNRECONCILED_CODES = Object.freeze(['LEGACY_COMMITMENTS_UNRECONCILED', 'COMMITMENT_MAPPING_REVIEW', 'LEGACY_ORDER_BRANCH_UNATTRIBUTED']);
export const SCOPE_HEALTH_STATES = Object.freeze(['ready', 'interim', 'confirmed_zero', 'incomplete', 'stale', 'unavailable', 'unmapped_branch', 'unreconciled', 'not_reviewed']);

/** Stock health of one branch/norm-slab scope, derived only from persisted
 * proof. `branch` is the active roster row (null when unmapped), `proofBranch`
 * the branch's latest source publication facts ({state,last_successful_sync}),
 * and `blockedCode` the capacity decision code, when there is one.
 * Missing stock is never reported as confirmed zero, and stock stamped from
 * OQ-08 interim completeness reads 'interim', never 'ready' or
 * 'confirmed_zero' (interim still lets the showroom order). */
export const scopeHealth = (scope, branch, proofBranch = null, now = new Date(), blockedCode = null) => {
    const facts = {
        as_of: isoOrNull(scope?.stock_as_of),
        valid_until: isoOrNull(scope?.stock_valid_until),
        snapshot_date: scope?.stock_snapshot_date ? calendarDay(scope.stock_snapshot_date) : null,
        source_reference: scope?.stock_source_reference ?? null,
        last_successful_sync: isoOrNull(proofBranch?.last_successful_sync),
        coverage_state: proofBranch?.state ?? null,
    };
    let state;
    if (!branch) state = 'unmapped_branch';
    else if (!scope || scope.state !== 'active') state = 'not_reviewed';
    else if (UNRECONCILED_CODES.includes(blockedCode)) state = 'unreconciled';
    else if (scope.stock_state === 'incomplete') state = 'incomplete';
    else if (scope.stock_state !== 'complete' || scope.stock_pcs == null || !scope.stock_source_reference
        || !scope.stock_snapshot_fingerprint || !facts.valid_until || !facts.as_of || blockedCode === 'STOCK_DATE_INVALID') state = 'unavailable';
    else if (Date.parse(facts.valid_until) <= now.getTime()) state = 'stale';
    // OQ-08: stock stamped from interim completeness is never reported as verified ('ready' or 'confirmed_zero').
    else if (isInterimStockReference(scope.stock_source_reference)) state = 'interim';
    else if (Number(scope.stock_pcs) === 0) state = 'confirmed_zero';
    else state = 'ready';
    return { state, ...facts };
};

/** Norm-to-vendor decision state: 'blocked' whenever capacity is unknown or
 *  refused, 'exhausted' when the verified allowance is zero, otherwise 'ready'. */
export const capacityDecisionState = (capacity, blocked) => {
    if (blocked || !capacity) return 'blocked';
    return Number(capacity.allowance) === 0 ? 'exhausted' : 'ready';
};
