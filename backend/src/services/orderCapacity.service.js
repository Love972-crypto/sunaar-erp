import { createHash } from 'node:crypto';
import { pool } from '../config/db.js';
import {
    capacityFailure, calculateCapacity, measurementForLine, nonnegativePcs, positiveId, remainingCommitment, assertSourceScopePeers,
    NON_COMMITTING_ORDER_STATUSES, CANONICAL_MEASUREMENT_COLUMNS, calendarDay, capacityDecisionState, lineFailureDetails,
    scopeHealth, sourceProductKey,
} from './orderCapacity.rules.js';
import { resolveSlab, slabContainsSql, slabIsTopSql } from './normSlab.rules.js';
/* Both modules import nothing, so no import cycle with vendorProduct.service.js,
   which imports this one. */
import { photoUrlForRow } from './productPhotoLinks.js';
import { openOrderPcsSql } from './vendorAvailability.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import {
    EMPTY_STOCK_FINGERPRINT, STOCK_FINGERPRINT_VERSION, isLegacyStockProof, legacyStockFingerprintSql,
    readStockProofRosterTx, readStockSnapshotProofTx, stockContentFingerprintSql, stockSourceHealthState,
} from './stockSnapshotProof.service.js';

const STAFF = new Set(['admin','super_admin','inventory','manager','branch_manager','floor_manager']);
const REVIEWERS = new Set(['admin','super_admin','inventory']);
/* Orders in these statuses hold no obligation. Every other status, including
   the vendor 'dispatched' step and any later status, is an obligation. */
const TERMINAL = NON_COMMITTING_ORDER_STATUSES;
const MEASUREMENT_PATTERN = `'^[0-9]+([.][0-9]+)?$'`;
/* A scope's reviewed interval as bound parameters $5 (min), $6 (max), $7 (top). */
const SCOPE_BOUNDS = { min: '$5::numeric', max: '$6::numeric' };
const numericId = positiveId;
const note = (value) => {
    const text = String(value ?? '').trim();
    if (text.length < 3 || text.length > 1000) throw capacityFailure('REVIEW_REASON_REQUIRED', 'Provide a review reason between 3 and 1000 characters.', {}, 422);
    return text;
};
const principal = (actor) => {
    if (!actor || !STAFF.has(actor.role) || !['admin','employee'].includes(actor.account_type)) throw capacityFailure('ORDER_PERMISSION_REQUIRED', 'This account cannot order stock.', {}, 403);
    return { type: actor.account_type, id: numericId(actor.sub, 'Actor ID') };
};
const assertReviewer = (actor) => {
    principal(actor);
    if (!REVIEWERS.has(actor.role)) throw capacityFailure('MAPPING_PERMISSION_REQUIRED', 'Only inventory or admin users can review capacity mappings.', {}, 403);
};
const adminActor = (actor) => ['admin','super_admin'].includes(actor?.role);
const actorBranches = (actor) => (actor?.branch_ids || []).map(Number).filter(Number.isInteger);
const quote = (identifier) => `"${String(identifier).replace(/"/g, '""')}"`;
const unique = (values) => [...new Set(values)];
const ascending = (values) => [...values].sort((a, b) => a - b);
const day = calendarDay;
const businessDay = (value) => new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date(value));
const category = (value) => {
    const key = String(value || '').trim().toLowerCase().replace(/[ _]+/g,'-');
    return ({ diamond: 'diamond-jewellery', 'diamond-jewelry': 'diamond-jewellery', goldplain: 'gold-plain', other: 'others' })[key]
        || (['gold-plain','diamond-jewellery','pjws','others'].includes(key) ? key : null);
};
/* SQL twin of category(): NULL when the value is not a recognisable category. */
const categorySql = (expression) => `(CASE REGEXP_REPLACE(LOWER(BTRIM(COALESCE(${expression}::text,''))),'[ _]+','-','g')
    WHEN 'diamond' THEN 'diamond-jewellery' WHEN 'diamond-jewelry' THEN 'diamond-jewellery' WHEN 'goldplain' THEN 'gold-plain'
    WHEN 'other' THEN 'others' WHEN 'gold-plain' THEN 'gold-plain' WHEN 'diamond-jewellery' THEN 'diamond-jewellery'
    WHEN 'pjws' THEN 'pjws' WHEN 'others' THEN 'others' ELSE NULL END)`;
const measurementBasis = (mainCategory) => (category(mainCategory) === 'diamond-jewellery' ? 'diamond_carat' : 'net_weight_g');
/* Source product identity ignores case and surrounding spaces ('RING' = 'Ring '). */
const sourceProductMatchSql = (alias, column, parameter) => `UPPER(BTRIM(${alias}.${quote(column)}::text))=UPPER(BTRIM(${parameter}::text))`;

/* ─── Norm stock basis (owner decision OQ-09, 14-Sep-2026; W9-03) ─────────
 * Norm stock S counts every on-hand tag of a reviewed scope's source bucket:
 * 'on_hand_all_tags', the default and the owner's rule. Customer-reserved and
 * in-transit pieces still count; they are shown separately and are never
 * subtracted to create allowance. A reviewer may narrow one scope to an
 * explicit, audited eligibility filter, 'eligible_tags': one stock source
 * column and its eligible values, compared like the source product (case and
 * surrounding spaces ignored). Publication, the baseline count at commit and
 * receipt reconciliation then count only matching tags. A commitment's
 * starting-stock baseline still lists every tag of the bucket that could lie
 * in the interval, eligible or not and measured or not: a piece already on
 * hand is never a new vendor delivery. */
export const DEFAULT_STOCK_BASIS = 'on_hand_all_tags';
export const STOCK_BASES = Object.freeze([DEFAULT_STOCK_BASIS, 'eligible_tags']);
export const STOCK_BASIS_LABELS = Object.freeze({ on_hand_all_tags: 'All on-hand tags', eligible_tags: 'Eligible tags only' });
const MAX_ELIGIBLE_VALUES = 50;
/* Snapshot bookkeeping columns. Helper columns start with '_'. Neither decides eligibility. */
const SNAPSHOT_SYSTEM_COLUMNS = new Set(['id', 'snapshot_date', 'source', 'created_at']);

/** The eligibility filter of one reviewed scope: {column, values} with values
 * as UPPER(BTRIM()) identities, or null when S counts every on-hand tag. A
 * scope row read before the additive basis columns existed has the owner
 * default. A stored filter that cannot be applied fails closed (409). */
export const scopeStockEligibility = (scope) => {
    const basis = scope?.stock_basis ?? DEFAULT_STOCK_BASIS;
    if (basis === DEFAULT_STOCK_BASIS) return null;
    const column = typeof scope.stock_eligibility_column === 'string' && scope.stock_eligibility_column.trim() ? scope.stock_eligibility_column : null;
    const values = Array.isArray(scope.stock_eligible_values) ? unique(scope.stock_eligible_values.map(sourceProductKey).filter(Boolean)) : [];
    if (basis !== 'eligible_tags' || !column || !values.length) {
        throw capacityFailure('STOCK_BASIS_INVALID', 'The reviewed stock basis of this scope cannot be applied. Review the scope again.',
            { scope_id: scope?.id == null ? null : Number(scope.id), stock_basis: String(basis) });
    }
    return { column, values };
};

/** SQL predicate: the stock row (alias) holds one of the reviewed eligible
 * values, bound to `parameter` (the identities). NULL for a blank value.
 * Publication, the commit baseline and receipt reconciliation all decide
 * eligibility with this one SQL rule, never a JavaScript twin: BTRIM trims
 * spaces only, so a value padded with a tab or NBSP is ineligible everywhere. */
export const eligibilityPredicateSql =(alias, eligibility, parameter) => `UPPER(BTRIM(${alias}.${quote(eligibility.column)}::text))=ANY(${parameter}::text[])`;
/* SQL: ` AND <predicate>`, or '' when S counts every on-hand tag. */
const eligibilitySql = (alias, eligibility, parameter) => (eligibility ? ` AND ${eligibilityPredicateSql(alias, eligibility, parameter)}` : '');

/** The stock basis a scope's figures rest on, for APIs and audit events. */
export const stockBasisOf = (scope) => {
    const eligibility = scopeStockEligibility(scope);
    const basis = eligibility ? 'eligible_tags' : DEFAULT_STOCK_BASIS;
    const stored = eligibility ? scope.stock_eligible_values.map((value) => String(value ?? '').trim()).filter(Boolean) : null;
    return { basis, label: STOCK_BASIS_LABELS[basis], eligibility_column: eligibility?.column ?? null,
        eligible_values: stored ? stored.filter((value, index) => stored.findIndex((other) => sourceProductKey(other) === sourceProductKey(value)) === index) : null };
};

/* ─── Legacy order review (owner decision OQ-07, 14-Sep-2026; W8-01) ──────
 * A reviewer disposes every line of an existing order that holds no commitment:
 *   commit                      the pieces are still incoming; the full original
 *                               quantity becomes a commitment.
 *   represented_before_cutover  a commercially completed order whose pieces the
 *                               reviewer attests were in showroom stock before
 *                               capacity tracking, with a stock evidence date. It
 *                               holds no allowance: a line that resolves to a
 *                               reviewed scope keeps a commitment with
 *                               reflected_pcs = committed_pcs (remaining 0); any
 *                               other line is recorded by its audit event alone.
 *   not_capacity_relevant       the line has no pieces norm (for example Others),
 *                               so it is outside capacity. Only a line whose
 *                               recognised category has no active PCS norm
 *                               product can take it. A line of a category with a
 *                               PCS norm counts toward capacity even when its
 *                               mapping or scope is missing: fix that and commit
 *                               it, or mark a completed order represented.
 * A completed order's legacy commitment with no starting stock (BUGB-06) can
 * never be reflected by a receipt, so its outstanding pieces would hold
 * allowance forever. The same review marks such a line represented_before_cutover
 * (reflected_pcs = committed_pcs - cancelled_pcs) or keeps it incoming ('commit',
 * nothing written). A completed order has no default disposition: the reviewer
 * chooses one explicitly.
 * Each disposition is a 'legacy_order_line_disposed' audit event listing its
 * order line ids; every obligation check treats a listed line as reconciled.
 * An order recorded without a showroom needs the reviewer to attribute one,
 * audited as 'legacy_order_branch_attributed'. From then on it counts for that
 * showroom only; vendors.orders.branch_id itself is never changed. */
export const LEGACY_DISPOSITIONS = Object.freeze(['commit', 'represented_before_cutover', 'not_capacity_relevant']);
export const LEGACY_LINE_DISPOSED_EVENT = 'legacy_order_line_disposed';
export const LEGACY_BRANCH_ATTRIBUTED_EVENT = 'legacy_order_branch_attributed';

/** SQL, TRUE when a reviewer disposed this order line (OQ-07), so it holds no
 * obligation. `orderId` and `lineId` are SQL expressions. Other readers of
 * "lines without a commitment" should add NOT of this. */
export const legacyLineDisposedSql = (orderId, lineId) => `EXISTS (SELECT 1 FROM audit.stock_order_events disposed
        WHERE disposed.event_type='${LEGACY_LINE_DISPOSED_EVENT}' AND disposed.order_id=${orderId}
          AND disposed.after_state->'order_line_ids' @> to_jsonb(${lineId}))`;

/** SQL, TRUE when `branchExpr` (an SQL expression for a branch id) names a
 * warehouse: core.branches.sells = FALSE. Owner rule, 1-Oct-2026: a warehouse
 * orders any quantity, so enforceOrderCapacityTx never gives its lines a
 * commitment, and no reader of "lines without a commitment" may treat its
 * orders as unreconciled or legacy. Only an explicit FALSE is a warehouse: a
 * NULL branch, a missing row or a NULL flag keeps every check. For an order
 * pass the showroom it counts for, e.g. COALESCE(o.branch_id,attr.branch_id). */
export const warehouseBranchSql = (branchExpr) => `EXISTS (SELECT 1 FROM core.branches wb WHERE wb.id = ${branchExpr} AND wb.sells = FALSE)`;

/* A What Is Sold replacement order (vendors.orders.order_type 'replacement') is not
   limited by the norm and holds no commitment (owner decision 4-Oct-2026,
   OWNER_DECISIONS batch 25), so its lines are never unreconciled legacy lines.
   IS NOT DISTINCT FROM keeps an order without a type in every legacy query. */
export const replacementOrderSql = (alias) => `${alias}.order_type IS NOT DISTINCT FROM 'replacement'`;

/** SQL scalar: the showroom an order counts for, without a join: its own
 * branch, else the one a reviewer attributed (the value attributionJoinSql
 * exposes as attr.branch_id). `order` is the vendors.orders alias. */
export const orderCountsForBranchSql = (order) => `COALESCE(${order}.branch_id,(SELECT MAX((wattr.after_state->>'attributed_branch_id')::int)
            FROM audit.stock_order_events wattr WHERE wattr.event_type='${LEGACY_BRANCH_ATTRIBUTED_EVENT}' AND wattr.order_id=${order}.id))`;

/** LEFT JOIN exposing attr.branch_id: the showroom a reviewer attributed to an
 * order recorded without one (`order` is the vendors.orders alias). An
 * attribution never changes, so MAX is its value. COALESCE(o.branch_id,
 * attr.branch_id) is the showroom an order counts for. */
export const attributionJoinSql = (order) => `LEFT JOIN (SELECT a.order_id,MAX((a.after_state->>'attributed_branch_id')::int) AS branch_id
            FROM audit.stock_order_events a WHERE a.event_type='${LEGACY_BRANCH_ATTRIBUTED_EVENT}' GROUP BY a.order_id) attr
            ON attr.order_id=${order}.id AND ${order}.branch_id IS NULL`;

/* The showroom a reviewer attributed to one order recorded without one, or null. */
const attributedBranchTx = async (client, orderId) => {
    const { rows } = await client.query(`SELECT (after_state->>'attributed_branch_id')::int AS branch_id FROM audit.stock_order_events
        WHERE event_type='${LEGACY_BRANCH_ATTRIBUTED_EVENT}' AND order_id=$1 ORDER BY id DESC LIMIT 1`, [orderId]);
    return rows[0]?.branch_id == null ? null : Number(rows[0].branch_id);
};

/* ─── Warehouse (owner rule, 1-Oct-2026) ──────────────────────────────────
 * A branch whose Sells flag is "Warehouse" (core.branches.sells = FALSE; any
 * such branch, never a fixed code) may order any quantity. Its norm (low, high, zero or missing), stock
 * scope, allowance, over-norm and reconciliation state make no difference to
 * any capacity read: each returns WAREHOUSE_CAPACITY where a showroom would get
 * an allowance or a block, and keeps norm and stock figures only as
 * information. Only an explicit FALSE is a warehouse: NULL, a missing column or
 * an unread flag keeps every cap, never the reverse. */
export const WAREHOUSE_CAPACITY = Object.freeze({ warehouse: true, uncapped: true, blocked: null, allowance: null, over_norm: null });
/** JS twin of warehouseBranchSql for a roster row that selected `sells`. */
export const isWarehouseBranch = (branch) => branch?.sells === false;

export const lockCapacityTx = (client) => client.query('SELECT pg_advisory_xact_lock(19860913, 1)');

const schemaError = (error) => {
    if (error?.code === '42P01' || error?.code === '42703') return capacityFailure('ORDER_CAPACITY_NOT_CONFIGURED', 'Stock order controls are not configured. Ask an administrator to apply the approved capacity migration.');
    return error;
};

export const writeStockOrderEventTx = async (client, { event, actor, orderId = null, scopeId = null, reason = null, before = null, after = null }) => {
    try {
        await client.query(`INSERT INTO audit.stock_order_events
            (event_type,actor_type,actor_id,order_id,scope_id,reason,before_state,after_state)
            VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb)`,
        [event, actor?.account_type || 'system', actor?.sub || null, orderId, scopeId, reason, JSON.stringify(before), JSON.stringify(after)]);
    } catch(error) { throw schemaError(error); }
};

export const recordCapacityRejection = async (actor, orderId, error) => {
    if (!error?.code || !error?.status) return;
    try {
        await writeStockOrderEventTx(pool, { event: 'order_capacity_rejected', actor, orderId,
            reason: error.code, after: error.details || {} });
    } catch { /* An unavailable/unmigrated database cannot persist its own failure. */ }
};

export const beginOrderRequestTx = async (client, { actor, key, payload }) => {
    const identity = principal(actor);
    const requestKey = String(key ?? '').trim();
    if (!/^[a-zA-Z0-9][a-zA-Z0-9:_.-]{7,127}$/.test(requestKey)) throw capacityFailure('IDEMPOTENCY_KEY_REQUIRED', 'A stable order request key is required. Refresh the order form and try again.', {}, 422);
    const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    try {
        const existing = await client.query(`SELECT id,payload_hash,order_id,response_body FROM vendors.order_requests
            WHERE actor_type=$1 AND actor_id=$2 AND request_key=$3 FOR UPDATE`, [identity.type, identity.id, requestKey]);
        if (existing.rowCount) {
            if (existing.rows[0].payload_hash !== hash) throw capacityFailure('IDEMPOTENCY_CONFLICT', 'This request key was already used for a different order.');
            if (!existing.rows[0].order_id && !existing.rows[0].response_body) throw capacityFailure('ORDER_REQUEST_UNRESOLVED', 'The previous order request has no reconciled result.');
            return { requestId: existing.rows[0].id, orderId: existing.rows[0].order_id, response: existing.rows[0].response_body };
        }
        const inserted = await client.query(`INSERT INTO vendors.order_requests (actor_type,actor_id,request_key,payload_hash)
            VALUES ($1,$2,$3,$4) RETURNING id`, [identity.type, identity.id, requestKey, hash]);
        return { requestId: inserted.rows[0].id, orderId: null };
    } catch (error) { throw schemaError(error); }
};

export const finishOrderRequestTx = (client, requestId, orderId) => client.query(
    'UPDATE vendors.order_requests SET order_id=$2 WHERE id=$1 AND order_id IS NULL', [requestId, orderId]);

// A replacement request can create several orders atomically. Preserve its
// confirmed response in the same transaction so a timeout retries that batch.
export const finishOrderBatchRequestTx = (client, requestId, response) => client.query(
    'UPDATE vendors.order_requests SET response_body=$2::jsonb WHERE id=$1 AND response_body IS NULL', [requestId, JSON.stringify(response)]);

const branchForOrderTx = async (client, branchId, actor, central = false) => {
    // An admin cart without a showroom has no capacity scope; ask for one instead of a quantity error.
    if (branchId == null || (typeof branchId === 'string' && !branchId.trim())) throw capacityFailure('ORDER_BRANCH_REQUIRED', 'Select a showroom for this order.', {}, 422);
    const id = numericId(branchId, 'Order branch');
    if (!adminActor(actor) && !(central && actor?.role === 'inventory') && !actorBranches(actor).includes(id)) {
        throw capacityFailure('BRANCH_PERMISSION_REQUIRED', 'You do not have access to this branch.', {}, 403);
    }
    // ROSTER read: production core.v_active_branches has no is_active filter; only an active showroom can order.
    // sells comes from the same roster row (2026_08_19_branch_roster.sql selects it). Only an explicit
    // FALSE marks a warehouse; a missing value keeps the branch capped, never the reverse.
    const result = await client.query(`SELECT id,code,active_since::text,sells FROM core.v_active_branches WHERE id=$1 AND is_active=TRUE`, [id]);
    if (!result.rowCount) throw capacityFailure('BRANCH_UNMAPPED', 'The order branch is not in the active branch roster.', { branch_id: id });
    const branch = result.rows[0];
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    if (!branch.active_since || day(branch.active_since) > today) throw capacityFailure('BRANCH_NOT_TRADING', 'This branch is registered but has not started trading.', { branch_id: id });
    return branch;
};

export const authorizeStockBranchTx = async (client, branchId, actor, review = false) => {
    if (review) assertReviewer(actor); else principal(actor);
    return branchForOrderTx(client, branchId, actor, true);
};

/* Active reviewed mappings and their norm slabs for lines from one or more
   vendors. The caller resolves each line against its own order's vendor. */
const lineResolutionContextTx = async (client, vendorIds, lines) => {
    const productIds = unique(lines.map((line) => line.product_id).filter((id) => id != null).map(Number));
    const codes = unique(lines.filter((line) => line.product_id == null).map((line) => line.snapshot_vendor_tag_id).filter((code) => code != null));
    const { rows: mappings } = await client.query(`SELECT m.*,p.main_category,p.is_active AS norm_product_active,p.norm_type
        FROM inventory.vendor_product_norm_mappings m JOIN inventory.stock_norm_products p ON p.id=m.norm_product_id
        WHERE m.vendor_id=ANY($1::int[]) AND m.is_active=TRUE
          AND (m.vendor_product_id=ANY($2::int[]) OR (m.vendor_product_id IS NULL AND m.replacement_product_code=ANY($3::text[])))`,
    [unique(vendorIds.map(Number)), productIds, codes]);
    const normProductIds = unique(mappings.map((mapping) => Number(mapping.norm_product_id)));
    const { rows: slabs } = normProductIds.length
        ? await client.query(`SELECT s.*,MAX(max_weight) OVER (PARTITION BY product_id) AS top_weight
            FROM inventory.stock_norm_slabs s WHERE product_id=ANY($1::int[]) ORDER BY product_id,min_weight,id`, [normProductIds])
        : { rows: [] };
    return { mappings, slabs };
};

/** Non-throwing resolution of one order line to its reviewed mapping and norm
 * slab. Returns {line,mapping,slab,basis,measurement} or {code,message,details}. */
export const resolveLine = (line, vendorId, { mappings, slabs }) => {
    const details = lineFailureDetails(line);
    const matched = mappings.filter((mapping) => Number(mapping.vendor_id) === Number(vendorId) && (line.product_id != null
        ? mapping.vendor_product_id != null && Number(mapping.vendor_product_id) === Number(line.product_id)
        : mapping.vendor_product_id == null && mapping.replacement_product_code === line.snapshot_vendor_tag_id));
    if (matched.length !== 1) {
        return { code: matched.length ? 'MAPPING_AMBIGUOUS' : 'PRODUCT_MAPPING_MISSING', message: 'The order item needs an explicit reviewed norm-product mapping.', details };
    }
    const mapping = matched[0];
    const mappingDetails = { ...details, mapping_id: Number(mapping.id), norm_product_id: Number(mapping.norm_product_id) };
    const mainCategory = category(mapping.main_category);
    if (!mainCategory || category(line.snapshot_master_category) !== mainCategory) {
        return { code: 'PRODUCT_CATEGORY_MISMATCH', message: 'The item category does not match its reviewed norm product.', details: mappingDetails, mapping };
    }
    if (!mapping.norm_product_active || (mapping.norm_type && mapping.norm_type !== 'product')) {
        return { code: 'NORM_PRODUCT_INELIGIBLE', message: 'The mapped PCS norm product is inactive or incompatible.', details: mappingDetails, mapping };
    }
    const basis = measurementBasis(mainCategory);
    let measurement;
    try { measurement = measurementForLine(line, basis); }
    catch (error) {
        if (!error?.code) throw error;
        return { code: error.code, message: error.message, details: { ...mappingDetails, ...error.details }, mapping };
    }
    const resolution = resolveSlab(slabs.filter((slab) => Number(slab.product_id) === Number(mapping.norm_product_id)), measurement);
    if (!resolution.slab) {
        return resolution.code === 'SLAB_AMBIGUOUS'
            ? { code: 'NORM_AMBIGUOUS', message: 'More than one norm slab matches this item.', details: { ...mappingDetails, slab_ids: resolution.slab_ids }, mapping }
            : { code: 'NORM_MISSING', message: 'No norm slab matches this item.', details: mappingDetails, mapping };
    }
    return { line, mapping, slab: resolution.slab, basis, measurement };
};

const resolvedLinesTx = async (client, order, lines) => {
    const context = await lineResolutionContextTx(client, [order.vendor_id], lines);
    return lines.map((line) => {
        const resolved = resolveLine(line, order.vendor_id, context);
        if (!resolved.slab) throw capacityFailure(resolved.code, resolved.message, resolved.details);
        return resolved;
    });
};

const scopeMatchesSlab = (scope, slab, basis) => scope.state === 'active'
    && Number(scope.norm_product_id) === Number(slab.product_id)
    && scope.measurement_basis === basis
    && Number(scope.min_weight) === Number(slab.min_weight)
    && Number(scope.max_weight) === Number(slab.max_weight)
    && scope.upper_inclusive === (Number(slab.max_weight) === Number(slab.top_weight));

/* Unreconciled lines of existing obligation-holding orders of the showrooms in
   $1 that could belong to one of the requested categories: no commitment and
   no reviewer disposition (OQ-07). An order recorded without a showroom counts
   for the showroom a reviewer attributed; until then it may belong to any
   showroom. A line without a recognisable category stays in: it may belong to
   any scope. An order of a warehouse (core.branches.sells = FALSE, owner rule
   1-Oct-2026) never holds an obligation: its lines get no commitment by design,
   so it is left out (warehouseBranchSql), and so is a What Is Sold replacement
   order (replacementOrderSql, owner decision 4-Oct-2026). */
const LEGACY_LINE_SOURCE = `FROM vendors.orders o JOIN vendors.order_items oi ON oi.order_id=o.id
            LEFT JOIN inventory.order_commitments c ON c.order_line_id=oi.id
            ${attributionJoinSql('o')}
            WHERE (COALESCE(o.branch_id,attr.branch_id)=ANY($1::int[]) OR COALESCE(o.branch_id,attr.branch_id) IS NULL) AND o.id<>$2
              AND o.status<>ALL($3::text[]) AND c.id IS NULL AND NOT ${legacyLineDisposedSql('o.id', 'oi.id')}
              AND NOT ${warehouseBranchSql('COALESCE(o.branch_id,attr.branch_id)')} AND NOT ${replacementOrderSql('o')}
              AND (${categorySql('oi.snapshot_master_category')} IS NULL OR ${categorySql('oi.snapshot_master_category')}=ANY($4::text[]))`;

/** Obligations that make a requested scope's incoming quantity unknown.
 * Only the requested scopes, and scopes sharing their physical source bucket,
 * can block; an unrelated verified scope in the same branch keeps ordering.
 * `scopes` are the resolved requested scope rows. Unattributed NULL-branch
 * orders may belong to any branch, so they block matching scopes everywhere
 * until a reviewer attributes them; an attributed one blocks only its showroom.
 * A reviewer-disposed line (OQ-07) never blocks. */
export const assertScopeObligationsTx = async (client, input) => {
    const { requested, broken, legacy } = await scopeObligationFailuresTx(client, { ...input, stopOnBroken: true });
    // A changed scope anywhere in the request is reported before unreconciled legacy orders.
    for (const failures of [broken, legacy]) {
        const scope = requested.find((candidate) => failures.has(Number(candidate.id)));
        if (scope) throw failures.get(Number(scope.id));
    }
};

/* Batched, non-throwing obligation evaluation: a Map per kind of scope id →
   capacity failure. Each scope is judged for its own showroom (scope.branch_id,
   else `branchId`), so one call can cover every showroom of a capacity map. Two
   queries decide every requested scope unless an unreconciled legacy line
   exists, whatever the number of scopes and showrooms. */
const scopeObligationFailuresTx = async (client, { branchId = null, scopes, orderId = 0, stopOnBroken = false }) => {
    const requested = (scopes || []).filter(Boolean);
    const broken = new Map(), legacyFailures = new Map();
    const result = { requested, broken, legacy: legacyFailures };
    if (!requested.length) return result;
    const branchOf = (scope) => Number(scope.branch_id ?? branchId);
    const branchIds = ascending(unique(requested.map(branchOf)));
    const scopeIds = requested.map((scope) => Number(scope.id));
    const brokenRows = await client.query(`SELECT COALESCE(json_agg(DISTINCT jsonb_build_object('id',s.id,'branch_id',s.branch_id,'category',s.stock_category_value,
            'source',UPPER(BTRIM(s.stock_product_value)))),'[]'::json) AS unresolved_scopes
        FROM inventory.order_commitments c
        JOIN inventory.order_capacity_scopes s ON s.id=c.scope_id
        JOIN inventory.stock_norm_slabs n ON n.id=s.norm_slab_id
        WHERE s.branch_id=ANY($1::int[]) AND c.committed_pcs>c.cancelled_pcs+c.reflected_pcs
          AND (s.id=ANY($2::bigint[]) OR EXISTS (SELECT 1 FROM inventory.order_capacity_scopes r
              WHERE r.id=ANY($2::bigint[]) AND r.branch_id=s.branch_id AND r.stock_category_value=s.stock_category_value
                AND UPPER(BTRIM(r.stock_product_value))=UPPER(BTRIM(s.stock_product_value))))
          AND (s.state<>'active' OR s.norm_product_id<>n.product_id OR s.min_weight<>n.min_weight OR s.max_weight<>n.max_weight
              OR s.upper_inclusive<>(n.max_weight=(SELECT MAX(n2.max_weight) FROM inventory.stock_norm_slabs n2 WHERE n2.product_id=n.product_id)))`,
    [branchIds, scopeIds]);
    const review = Array.isArray(brokenRows.rows[0]?.unresolved_scopes) ? brokenRows.rows[0].unresolved_scopes : [];
    for (const scope of requested) {
        const affected = review.filter((row) => (row.branch_id == null || Number(row.branch_id) === branchOf(scope))
            && (Number(row.id) === Number(scope.id)
                || (row.category === scope.stock_category_value && row.source === sourceProductKey(scope.stock_product_value))));
        if (affected.length) {
            broken.set(Number(scope.id), capacityFailure('COMMITMENT_MAPPING_REVIEW', 'Outstanding commitments need reconciliation after a norm scope change.',
                { scope_id: Number(scope.id), review_scope_ids: ascending(unique(affected.map((row) => Number(row.id)))) }));
        }
    }
    if (stopOnBroken && broken.size) return result;

    const params = [branchIds, orderId, TERMINAL, unique(requested.map((scope) => scope.stock_category_value).filter(Boolean))];
    const legacy = await client.query(`SELECT EXISTS (SELECT 1 ${LEGACY_LINE_SOURCE}) AS unresolved`, params);
    if (!legacy.rows[0]?.unresolved) return result;
    const { rows: lines } = await client.query(`SELECT oi.*,o.vendor_id AS order_vendor_id,o.branch_id AS order_branch_id,attr.branch_id AS attributed_branch_id
        ${LEGACY_LINE_SOURCE} ORDER BY oi.order_id,oi.id`, params);
    const context = await lineResolutionContextTx(client, lines.map((line) => line.order_vendor_id), lines);
    const blocking = new Map();
    for (const line of lines) {
        const resolved = resolveLine(line, line.order_vendor_id, context);
        const lineCategory = category(line.snapshot_master_category);
        // The showroom the order counts for: its own, else the reviewer's attribution, else unknown (any showroom).
        const lineBranch = line.order_branch_id ?? line.attributed_branch_id ?? null;
        for (const scope of requested) {
            if (lineBranch != null && Number(lineBranch) !== branchOf(scope)) continue;
            // A resolved line blocks only its own slab's scope; an unresolvable line blocks its category.
            const blocks = resolved.slab
                ? Number(resolved.slab.id) === Number(scope.norm_slab_id)
                : (!lineCategory || lineCategory === scope.stock_category_value);
            if (!blocks) continue;
            const entry = blocking.get(Number(scope.id)) || { orders: new Set(), unattributed: new Set() };
            entry.orders.add(Number(line.order_id));
            if (lineBranch == null) entry.unattributed.add(Number(line.order_id));
            blocking.set(Number(scope.id), entry);
        }
    }
    for (const scope of requested) {
        const entry = blocking.get(Number(scope.id));
        if (!entry || legacyFailures.has(Number(scope.id))) continue;
        legacyFailures.set(Number(scope.id), capacityFailure('LEGACY_COMMITMENTS_UNRECONCILED', 'Existing incoming or completed orders have unreconciled commitments for this norm scope. Reconcile the listed orders before ordering.',
            { scope_id: Number(scope.id), order_ids: ascending(entry.orders), unattributed_order_ids: ascending(entry.unattributed) }));
    }
    return result;
};

const currentScopeCapacity = (scope, branch, commitments, requested = 0, context = {}) => {
    const details = { scope_id: Number(scope.id), ...context };
    if (scope.norm_pcs == null) throw capacityFailure('NORM_MISSING', 'Norm is not configured.', { ...details, norm: null });
    if (Number(scope.norm_pcs) === 0) throw capacityFailure('NORM_ZERO', 'Norm is configured as zero.', { ...details, norm: 0 });
    if (scope.stock_state !== 'complete' || scope.stock_pcs == null || !scope.stock_source_reference || !scope.stock_snapshot_fingerprint) {
        throw capacityFailure('STOCK_COVERAGE_UNVERIFIED', 'Complete authoritative stock coverage has not been verified for this scope.', { ...details, allowance: null });
    }
    if (!scope.stock_valid_until || new Date(scope.stock_valid_until).getTime() <= Date.now()) throw capacityFailure('STOCK_STALE', 'The verified stock snapshot has expired. Refresh and reconcile stock before ordering.', { ...details, allowance: null });
    if (!scope.stock_as_of || !Number.isFinite(new Date(scope.stock_as_of).getTime())
        || new Date(scope.stock_as_of).getTime() > Date.now()
        || day(scope.stock_snapshot_date) !== businessDay(scope.stock_as_of)
        || day(scope.stock_snapshot_date) < day(branch.active_since)) {
        throw capacityFailure('STOCK_DATE_INVALID', 'The stock snapshot is outside this branch’s verified trading period.', { ...details, allowance: null });
    }
    // A stored basis that cannot be applied blocks this scope (STOCK_BASIS_INVALID) instead of counting a guessed S.
    const stockBasis = stockBasisOf(scope).basis;
    let capacity;
    try { capacity = calculateCapacity({ norm: scope.norm_pcs, stock: scope.stock_pcs, commitments, requested }); }
    catch (error) { error.details = { ...error.details, ...details, stock_basis: stockBasis }; throw error; }
    return { scope_id: Number(scope.id), ...capacity, stock_basis: stockBasis, stock_as_of: scope.stock_as_of, stock_valid_until: scope.stock_valid_until,
        stock_source_reference: scope.stock_source_reference };
};

/* OQ-10b (owner, sixth batch, 14-Sep-2026; W9-03): an order that was already
   submitted, and so already counted, may be approved after a norm reduction
   (or stock growth) leaves its scope over norm. That adds no new exposure. The
   approver must give a reason, which is audited. Any additional quantity stays
   capped by the allowance. The reason is the approver's note, 3 to 1000 characters. */
const overNormReasonOf = (value) => {
    const text = typeof value === 'string' ? value.trim() : '';
    return text.length >= 3 && text.length <= 1000 ? text : null;
};

/* Staged lines are new demand: they hold no commitment and no disposition. */
const stagedLineRow = (line) => ({ ...line, commitment_id: null, commitment_scope_id: null, committed_pcs: null,
    cancelled_pcs: null, reflected_pcs: null, capacity_disposed: false });

/** Caller owns BEGIN/COMMIT. With lock (the default) this takes the gate
 * before other row locks; lock:false is for read-only snapshots and never
 * commits. Draft checks reserve nothing. Submission atomically persists
 * obligations. Existing obligations retain their identity through commercial
 * completion and are never re-checked as new demand: C includes their
 * remainder and only lines without a commitment are requested.
 *
 * `lines` (optional): staged vendors.order_items-shaped rows checked instead
 * of the order's stored lines, for a read-only preview of lines that are never
 * inserted (replacement orders from What Is Sold). Staged lines never commit.
 *
 * `overNormReason` (optional): the approver's note. Approving an already
 * counted order whose scope is now over norm needs it (OQ-10b). With a note of
 * 3 to 1000 characters an inventory or admin approver approves, and each such
 * scope is audited as 'order_approved_over_norm' with the reason. A caller
 * whose action can carry the approver's note passes the key, null when no
 * note was given: the refusal (APPROVAL_OVER_NORM) then asks for the note and
 * sets details.reason_required. A caller that omits the key cannot approve
 * over norm, and its refusal never promises that a note would unlock it
 * (details.reason_required false).
 *
 * Returns one result per scope: its capacity, stock_basis, existing_remaining,
 * over_norm_approved, health and `lines` (the order lines it covers, with
 * quantity and whether each already holds a commitment), so one check answers
 * every scope of a multi-scope order. */
export const enforceOrderCapacityTx = async (client, { order, actor, commit = false, newSubmission = false, lock = true,
    lines: stagedLines = null, overNormReason = undefined }) => {
    principal(actor);
    if (commit && !lock) throw new Error('Order capacity can be committed only under the capacity gate.');
    if (stagedLines != null && (!Array.isArray(stagedLines) || commit)) throw new Error('Staged order lines are a list checked read-only; they never commit.');
    try {
        if (lock) await lockCapacityTx(client);
        // An existing order recorded without a showroom counts for the one a reviewer attributed (OQ-07); a draft has none.
        const branchId = order.branch_id ?? (TERMINAL.includes(order.status) ? null : await attributedBranchTx(client, order.id));
        const branch = await branchForOrderTx(client, branchId, actor,
            order.order_type === 'replacement' || order.submitted_at != null);
        const { rows: orderLines } = stagedLines ? { rows: stagedLines.map(stagedLineRow) }
            : await client.query(`SELECT oi.*,c.id AS commitment_id,c.scope_id AS commitment_scope_id,
            c.committed_pcs,c.cancelled_pcs,c.reflected_pcs,${legacyLineDisposedSql('oi.order_id', 'oi.id')} AS capacity_disposed
            FROM vendors.order_items oi
            LEFT JOIN inventory.order_commitments c ON c.order_line_id=oi.id WHERE oi.order_id=$1 ORDER BY oi.id`, [order.id]);
        if (!orderLines.length) throw capacityFailure('ORDER_EMPTY', 'An empty order cannot be submitted.', { order_id: Number(order.id) });
        // A warehouse has no norm and no stock scope. It may order any quantity.
        if (branch.sells === false) {
            if (commit) await writeStockOrderEventTx(client, { event: 'order_capacity_committed', actor, orderId: order.id,
                after: { warehouse: true, uncapped: true, branch_id: Number(branch.id) } });
            return [];
        }
        /* A What Is Sold replacement order is not limited by the norm and holds no
           commitment (owner decision 4-Oct-2026, OWNER_DECISIONS batch 25). Only a
           staged dry run, the What Is Sold preview, still reads the norm figures,
           which that screen shows as information and never as a block. */
        if (order.order_type === 'replacement' && !stagedLines) {
            if (commit) await writeStockOrderEventTx(client, { event: 'order_capacity_committed', actor, orderId: order.id,
                after: { replacement: true, uncapped: true, branch_id: Number(branch.id) } });
            return [];
        }
        // A reviewer-disposed legacy line is outside capacity or already represented in stock (OQ-07).
        const lines = orderLines.filter((line) => line.capacity_disposed !== true);
        const uncommitted = lines.filter((line) => !line.commitment_id);
        if (order.status !== 'draft_cart' && !newSubmission && uncommitted.length) {
            throw capacityFailure('LEGACY_COMMITMENTS_UNRECONCILED', 'This existing order must be reviewed and reconciled before it can proceed.',
                { ...lineFailureDetails(uncommitted[0]), order_ids: [Number(order.id)], line_ids: uncommitted.map((line) => Number(line.id)) });
        }
        if (!lines.length) {
            // Every line was disposed outside capacity: nothing is requested or committed.
            if (commit) await writeStockOrderEventTx(client, { event: 'order_capacity_committed', actor, orderId: order.id, after: [] });
            return [];
        }
        const resolved = await resolvedLinesTx(client, order, lines);
        const slabIds = unique(resolved.map(({ slab }) => Number(slab.id)));
        const { rows: scopes } = await client.query(`SELECT s.*,v.norm_pcs FROM inventory.order_capacity_scopes s
            LEFT JOIN inventory.stock_norm_values v ON v.slab_id=s.norm_slab_id AND v.branch_id=s.branch_id
            WHERE s.branch_id=$1 AND s.norm_slab_id=ANY($2::int[]) ORDER BY s.id${lock ? ' FOR UPDATE OF s' : ''}`, [branch.id, slabIds]);
        await assertScopeObligationsTx(client, { branchId: branch.id, scopes, orderId: order.id });
        const { rows: totals } = await client.query(`SELECT scope_id,SUM(committed_pcs-cancelled_pcs-reflected_pcs)::int AS pcs
            FROM inventory.order_commitments WHERE scope_id=ANY($1::bigint[]) AND order_id<>$2 GROUP BY scope_id`, [scopes.map((scope) => scope.id), order.id]);
        const groups = new Map();
        const peers=await client.query(`SELECT s.* FROM inventory.order_capacity_scopes s WHERE s.branch_id=$1
            AND (s.state='active' OR EXISTS (SELECT 1 FROM inventory.order_commitments c WHERE c.scope_id=s.id AND c.committed_pcs>c.cancelled_pcs+c.reflected_pcs)) ORDER BY s.id${lock ? ' FOR UPDATE' : ''}`,[branch.id]);
        for (const item of resolved) {
            const lineDetails = lineFailureDetails(item.line);
            const scope = scopes.find((candidate) => Number(candidate.norm_slab_id) === Number(item.slab.id));
            if (!scope) throw capacityFailure('CAPACITY_SCOPE_NOT_REVIEWED', 'This branch and norm slab need a reviewed stock-source scope.', { ...lineDetails, norm_slab_id: Number(item.slab.id) });
            if (!scopeMatchesSlab(scope, item.slab, item.basis)) throw capacityFailure('CAPACITY_SCOPE_REVIEW_REQUIRED', 'The norm slab or measurement basis changed. Review its stock scope before ordering.', { ...lineDetails, scope_id: Number(scope.id) });
            if (scope.stock_category_value !== category(item.mapping.main_category)) throw capacityFailure('STOCK_CATEGORY_MISMATCH', 'The reviewed stock category does not match the norm product.', { ...lineDetails, scope_id: Number(scope.id) });
            assertSourceScopePeers(scope, peers.rows);
            let quantity;
            try { quantity = nonnegativePcs(item.line.quantity, 'Order quantity'); }
            catch (error) { error.details = { ...error.details, ...lineDetails }; throw error; }
            if (!quantity) throw capacityFailure('INVALID_QUANTITY', 'Order quantity must be positive.', lineDetails);
            if (item.line.commitment_id && (Number(item.line.commitment_scope_id) !== Number(scope.id) || Number(item.line.committed_pcs) !== quantity)) {
                throw capacityFailure('COMMITMENT_MAPPING_REVIEW', 'The existing order obligation does not match its current product or quantity.', { ...lineDetails, scope_id: Number(scope.id) });
            }
            const group = groups.get(String(scope.id)) || { scope, newRequested: 0, existingRemaining: 0, lines: [] };
            if (item.line.commitment_id) group.existingRemaining += remainingCommitment(item.line);
            else group.newRequested += quantity;
            group.lines.push(item);
            groups.set(String(scope.id), group);
        }
        const results = [], overNorm = [];
        const now = new Date();
        for (const group of groups.values()) {
            const { scope } = group;
            const others = Number(totals.find((total) => Number(total.scope_id) === Number(scope.id))?.pcs ?? 0);
            const lineContext = { lines: group.lines.map(({ line }) => lineFailureDetails(line)) };
            // Any new quantity is capped here (NORM_CAP_EXCEEDED), whatever happens to the already-counted remainder.
            const capacity = currentScopeCapacity(scope, branch, others + group.existingRemaining, group.newRequested, lineContext);
            const result = { ...capacity, existing_remaining: group.existingRemaining, over_norm_approved: false,
                lines: group.lines.map(({ line }) => ({ ...lineFailureDetails(line), quantity: Number(line.quantity), committed: Boolean(line.commitment_id) })),
                health: scopeHealth(scope, branch, null, now) };
            // Approving an already-counted order adds nothing: only a scope now over norm needs the approver's reason (OQ-10b).
            if (commit && group.newRequested === 0 && group.existingRemaining > 0 && capacity.over_norm > 0) overNorm.push({ result, lineContext });
            results.push(result);
        }
        const approvedReason = overNorm.length ? overNormReasonOf(overNormReason) : null;
        if (overNorm.length) {
            const [{ result: first, lineContext }] = overNorm;
            const facts = Object.fromEntries(Object.entries(first).filter(([key]) => !['health', 'lines', 'over_norm_approved'].includes(key)));
            // Only an action that carries the approver's note may ask for one (see overNormReason above).
            const reasonAccepted = overNormReason !== undefined;
            const details = { ...facts, ...lineContext, reason_required: reasonAccepted,
                over_norm_scopes: overNorm.map(({ result }) => ({ scope_id: result.scope_id, over_norm: result.over_norm, existing_remaining: result.existing_remaining })) };
            if (!approvedReason) {
                const overNote = `This norm scope is ${first.over_norm} pcs over norm after a norm or stock change. The order is already counted, so approving it adds no new pieces.`;
                throw capacityFailure('APPROVAL_OVER_NORM', reasonAccepted
                    ? `${overNote} Give an approval note of 3 to 1000 characters to approve it; the note is audited.`
                    : `${overNote} Approval over norm needs an audited reason, and this action cannot record one yet, so the order is unchanged.`, details);
            }
            if (!REVIEWERS.has(actor.role)) {
                throw capacityFailure('APPROVAL_OVER_NORM_PERMISSION_REQUIRED', 'Only inventory or admin approvers can approve an order that is over norm.', details, 403);
            }
            for (const { result } of overNorm) result.over_norm_approved = true;
        }
        if (commit) {
            for (const group of groups.values()) {
                const scope=group.scope;
                let baseline=[];
                if(group.lines.some(({line})=>!line.commitment_id)) {
                    /* The count must equal verified S, so it uses the scope's stock basis. With an
                       eligibility filter the baseline lists every tag of the bucket that could lie in
                       the interval, eligible or not, and an unmeasured or invalid one too (the rule of
                       scopeBaselineTagsTx): publication skips such a tag when it is outside the
                       filter, so it can sit in a complete scope, and once measured and eligible it
                       must still never pass as a new vendor delivery. `counted` marks the tags S
                       counts: eligible, measured and inside the interval. With every on-hand tag as
                       the basis an unmeasured tag already makes the scope incomplete. */
                    const eligibility=scopeStockEligibility(scope);
                    const measurement=`NULLIF(BTRIM(ss.${quote(scope.stock_measurement_column)}::text),'')`;
                    const inInterval=`CASE WHEN ${measurement} ~ ${MEASUREMENT_PATTERN} THEN ${slabContainsSql(`${measurement}::numeric`, SCOPE_BOUNDS, '$7::boolean')} ELSE FALSE END`;
                    const result=await client.query(eligibility
                        ? `SELECT ss._tag_id,COALESCE(${eligibilityPredicateSql('ss',eligibility,'$8')} AND ${inInterval},FALSE) AS counted FROM inventory.stock_snapshots ss
                        WHERE ss._branch_id=$1 AND ss.snapshot_date=$2::date AND ${sourceProductMatchSql('ss', scope.stock_product_column, '$3')} AND ss._main_category=$4
                        AND CASE WHEN ${measurement} ~ ${MEASUREMENT_PATTERN} THEN ${slabContainsSql(`${measurement}::numeric`, SCOPE_BOUNDS, '$7::boolean')} ELSE TRUE END ORDER BY ss._tag_id`
                        : `SELECT ss._tag_id FROM inventory.stock_snapshots ss
                        WHERE ss._branch_id=$1 AND ss.snapshot_date=$2::date AND ${sourceProductMatchSql('ss', scope.stock_product_column, '$3')} AND ss._main_category=$4
                        AND ${inInterval} ORDER BY ss._tag_id`,
                    [scope.branch_id,day(scope.stock_snapshot_date),scope.stock_product_value,scope.stock_category_value,scope.min_weight,scope.max_weight,scope.upper_inclusive,
                        ...(eligibility?[eligibility.values]:[])]);
                    baseline=result.rows.map(row=>row._tag_id);
                    const counted=eligibility?result.rows.filter(row=>row.counted===true).length:baseline.length;
                    if(counted!==Number(scope.stock_pcs)||new Set(baseline).size!==baseline.length) {
                        throw capacityFailure('STOCK_BASELINE_MISMATCH','Current scope tags do not match its verified stock count. Refresh authoritative stock.',
                            { scope_id: Number(scope.id), stock: Number(scope.stock_pcs), tags: counted, stock_basis: stockBasisOf(scope).basis });
                    }
                }
                for (const { line, mapping } of group.lines) {
                if (line.commitment_id) continue;
                await client.query(`INSERT INTO inventory.order_commitments (order_id,order_line_id,scope_id,mapping_id,committed_pcs,baseline_stock_tag_ids,baseline_source_reference,baseline_snapshot_fingerprint)
                    VALUES ($1,$2,$3,$4,$5,$6::text[],$7,$8)`, [order.id,line.id,scope.id,mapping.id,line.quantity,baseline,scope.stock_source_reference,scope.stock_snapshot_fingerprint]);
                }
            }
            for (const { result } of overNorm) {
                await writeStockOrderEventTx(client, { event: 'order_approved_over_norm', actor, orderId: order.id, scopeId: result.scope_id, reason: approvedReason,
                    after: { rule: 'OQ-10b', scope_id: result.scope_id, norm: result.norm, stock: result.stock, stock_basis: result.stock_basis,
                        commitments: result.commitments, existing_remaining: result.existing_remaining, over_norm: result.over_norm, requested: result.requested,
                        lines: result.lines } });
            }
            await writeStockOrderEventTx(client, { event: 'order_capacity_committed', actor, orderId: order.id,
                after: results.map(({ health, ...capacity }) => capacity) });
        }
        return results;
    } catch (error) { throw schemaError(error); }
};

/** Normalised Map<lineId, pcs> for a per-line cancellation, or null for the
 * whole order. Accepts a Map, [[lineId, pcs]] pairs or [{line_id, quantity}]. */
const cancellationQuantities = (input) => {
    if (input == null) return null;
    const entries = input instanceof Map ? [...input.entries()]
        : Array.isArray(input)
            ? input.map((entry) => (Array.isArray(entry)
                ? entry
                : [entry?.line_id ?? entry?.lineId, entry?.quantity ?? entry?.pcs]))
            : Object.entries(input);
    const quantities = new Map();
    for (const [rawLine, rawPcs] of entries) {
        const lineId = numericId(rawLine, 'Order line');
        const pcs = nonnegativePcs(rawPcs, 'Cancelled quantity');
        if (!pcs) throw capacityFailure('INVALID_QUANTITY', 'A cancelled quantity must be positive.', { order_line_id: lineId }, 422);
        quantities.set(lineId, (quantities.get(lineId) || 0) + pcs);
    }
    if (!quantities.size) throw capacityFailure('ORDER_LINES_REQUIRED', 'Name at least one order line to cancel.', {}, 422);
    return quantities;
};

/* Pieces of receipt line `alias` whose fate is still open (W10-01 receipt
 * dispositions). A line nobody resolved ('pending') holds every piece until it
 * is reflected or its receipt is rejected. A resolved line holds only the
 * pieces accepted against the order; returned, written-off, retained and
 * excess pieces are settled and never hold an obligation or a cancellation.
 * Compare it with the line's reflected reconciliations. */
export const receiptLineOpenPcsSql = (alias = 'l') => `(CASE ${alias}.disposition WHEN 'pending' THEN ${alias}.quantity
    WHEN 'accepted_against_order' THEN COALESCE(${alias}.disposition_quantity,${alias}.quantity) ELSE 0 END)`;
const reflectedPcsSql = (alias = 'l') => `(SELECT COUNT(*) FROM inventory.stock_receipt_reconciliations x WHERE x.receipt_line_id=${alias}.id AND x.state='reflected')`;

/* Received pieces that are neither reflected in stock nor rejected nor settled
 * by a disposition. Checked per line for a line cancellation: a receipt
 * against line A must not block cancelling the untouched remainder of line B. */
const unresolvedReceiptsTx = async (client, orderId, lineIds = null) => {
    const params = [orderId];
    let lineScope = '';
    if (lineIds) { params.push(lineIds); lineScope = ` AND l.order_line_id=ANY($${params.length}::int[])`; }
    const { rows } = await client.query(`SELECT EXISTS (SELECT 1 FROM inventory.stock_receipts r
        JOIN inventory.stock_receipt_lines l ON l.receipt_id=r.id
        WHERE r.order_id=$1 AND r.state IN ('recorded','exception','verified')${lineScope}
          AND ${receiptLineOpenPcsSql('l')}>${reflectedPcsSql('l')}) AS present`, params);
    return Boolean(rows[0]?.present);
};

/* Map<order line, open received pieces> over every unresolved receipt of the
 * order (W10-01). The 'reserve' cancellation keeps these pieces owed.
 * excludeReceiptId leaves one receipt out, so a receipt disposition can size
 * its own cancellation against the pieces OTHER receipts still hold. */
export const openReceiptPcsByLineTx = async (client, orderId, lineIds, { excludeReceiptId = null } = {}) => {
    const params = [orderId, lineIds];
    let exclude = '';
    if (excludeReceiptId != null) { params.push(excludeReceiptId); exclude = ` AND r.id<>$${params.length}`; }
    const { rows } = await client.query(`SELECT l.order_line_id,COALESCE(SUM(GREATEST(${receiptLineOpenPcsSql('l')}-${reflectedPcsSql('l')},0)),0)::int AS pcs
        FROM inventory.stock_receipts r JOIN inventory.stock_receipt_lines l ON l.receipt_id=r.id
        WHERE r.order_id=$1 AND r.state IN ('recorded','exception','verified') AND l.order_line_id=ANY($2::int[])${exclude}
        GROUP BY l.order_line_id`, params);
    return new Map(rows.map((row) => [Number(row.order_line_id), Number(row.pcs)]));
};

/* Map<order line, open pieces of ONE receipt that were never reflected>
 * (W10-01). A reversal that cancels the obligation cancels these pieces too,
 * so the whole receipt quantity leaves the order, not only its reflected part.
 * Read it before the receipt's reconciliations are marked reversed. */
export const receiptUnreflectedPcsByLineTx = async (client, receiptId) => {
    const { rows } = await client.query(`SELECT l.order_line_id,COALESCE(SUM(GREATEST(${receiptLineOpenPcsSql('l')}-${reflectedPcsSql('l')},0)),0)::int AS pcs
        FROM inventory.stock_receipt_lines l WHERE l.receipt_id=$1
        GROUP BY l.order_line_id ORDER BY l.order_line_id`, [receiptId]);
    return new Map(rows.filter((row) => Number(row.pcs) > 0).map((row) => [Number(row.order_line_id), Number(row.pcs)]));
};

/**
 * Which of these lines carry received pieces that are neither reflected nor
 * rejected (W6-03).
 *
 * The whole-order and named-line cancellations REFUSE on any such line — the
 * caller asked for that line by id. "Cancel every eligible line" instead needs
 * to know WHICH lines are held, so it can release the rest and report these:
 * one line awaiting verification must not strand the other lines of the order.
 */
export const unresolvedReceiptLinesTx = async (client, orderId, lineIds = null) => {
    try {
        const params = [orderId];
        let lineScope = '';
        if (lineIds) { params.push(lineIds); lineScope = ` AND l.order_line_id=ANY($${params.length}::int[])`; }
        const { rows } = await client.query(`SELECT DISTINCT l.order_line_id AS order_line_id
            FROM inventory.stock_receipts r JOIN inventory.stock_receipt_lines l ON l.receipt_id=r.id
            WHERE r.order_id=$1 AND r.state IN ('recorded','exception','verified')${lineScope}
              AND ${receiptLineOpenPcsSql('l')}>${reflectedPcsSql('l')}`, params);
        return rows.map((row) => Number(row.order_line_id)).filter(Number.isInteger);
    } catch (error) { throw schemaError(error); }
};

/**
 * Release order obligations, whole order or per line (W6-03).
 *
 * `lineQuantities` absent → every line's unreceived remainder is finalised
 * (cancel, reject, vendor reject). Present → only the named lines release the
 * named pieces: the unresolved-receipt check runs over those lines, their
 * commitments are locked FOR UPDATE, and each quantity must be at most the
 * line's remaining commitment, else CANCEL_EXCEEDS_REMAINING with no write.
 *
 * Returns one row per released line: { order_line_id, scope_id, remaining_pcs,
 * released_pcs, remaining_after_pcs }. A line with no commitment row (a draft
 * cart line) releases nothing and is reported with released_pcs 0.
 *
 * receiptHold (W10-01): 'refuse' (the default) refuses any named line that
 * still has open received pieces. 'reserve' is for a receipt disposition that
 * cancels pieces returned to the vendor without replacement while other
 * received pieces of the same line wait for stock proof: those open pieces
 * stay owed, so each quantity must be at most remaining minus open received
 * pieces, else CANCEL_EXCEEDS_REMAINING with pending_receipt_pcs. It needs
 * per-line quantities.
 */
export const cancelOrderCommitmentsTx = async (client, { orderId, lineQuantities = null, actor, reason, receiptHold = 'refuse' }) => {
    await lockCapacityTx(client);
    try {
        const quantities = cancellationQuantities(lineQuantities);
        const lineIds = quantities ? [...quantities.keys()] : null;
        if (!['refuse', 'reserve'].includes(receiptHold) || (receiptHold === 'reserve' && !quantities)) {
            throw new Error('receiptHold must be refuse, or reserve with per-line quantities.');
        }
        const held = receiptHold === 'reserve' ? await openReceiptPcsByLineTx(client, orderId, lineIds) : null;
        if (!held && await unresolvedReceiptsTx(client, orderId, lineIds)) {
            throw capacityFailure('CANCEL_RECEIPTS_UNRESOLVED', 'Verify, reconcile or reject pending received pieces before cancelling the unreceived remainder.');
        }
        const { rows } = await client.query(
            `SELECT * FROM inventory.order_commitments WHERE order_id=$1${lineIds ? ' AND order_line_id=ANY($2::int[])' : ''} ORDER BY scope_id,id FOR UPDATE`,
            lineIds ? [orderId, lineIds] : [orderId]);
        /* remainingCommitment validates every locked row before anything is written. */
        const before = rows.map((row) => ({ scope_id: row.scope_id, order_line_id: row.order_line_id, remaining_pcs: remainingCommitment(row) }));
        if (!quantities) {
            await client.query(`UPDATE inventory.order_commitments SET cancelled_pcs=committed_pcs-reflected_pcs,updated_at=NOW() WHERE order_id=$1`, [orderId]);
            await writeStockOrderEventTx(client, { event: 'order_commitment_cancelled', actor, orderId, reason,
                before: before.map(({ scope_id, remaining_pcs }) => ({ scope_id, remaining_pcs })) });
            return before.map((row) => ({ ...row, released_pcs: row.remaining_pcs, remaining_after_pcs: 0 }));
        }
        const byLine = new Map(rows.map((row) => [Number(row.order_line_id), row]));
        const released = [];
        for (const [lineId, pcs] of quantities) {
            const row = byLine.get(lineId);
            /* A draft line holds no obligation yet: nothing to release, and that
               is not an error — the order line still records the cancellation. */
            if (!row) { released.push({ order_line_id: lineId, scope_id: null, remaining_pcs: null, released_pcs: 0, remaining_after_pcs: null }); continue; }
            const remaining = remainingCommitment(row);
            const pendingReceipt = held ? (held.get(lineId) || 0) : 0;
            if (pcs > remaining - pendingReceipt) {
                throw capacityFailure('CANCEL_EXCEEDS_REMAINING', pendingReceipt
                    ? `Only ${Math.max(0, remaining - pendingReceipt)} unreceived pcs can be cancelled on this line; ${pendingReceipt} received pcs still await stock proof.`
                    : `Only ${remaining} unreceived pcs remain on this line.`,
                { order_id: Number(orderId), order_line_id: lineId, scope_id: Number(row.scope_id), remaining_pcs: remaining, requested_pcs: pcs,
                    ...(held ? { pending_receipt_pcs: pendingReceipt } : {}) });
            }
            const updated = await client.query(
                `UPDATE inventory.order_commitments SET cancelled_pcs=cancelled_pcs+$2,updated_at=NOW()
                  WHERE id=$1 AND committed_pcs-cancelled_pcs-reflected_pcs>=$2
              RETURNING committed_pcs-cancelled_pcs-reflected_pcs AS remaining_pcs`, [row.id, pcs]);
            if (!updated.rowCount) {
                throw capacityFailure('CANCEL_EXCEEDS_REMAINING', 'The unreceived remainder changed. Refresh the order and try again.',
                    { order_id: Number(orderId), order_line_id: lineId, requested_pcs: pcs });
            }
            released.push({ order_line_id: lineId, scope_id: Number(row.scope_id), remaining_pcs: remaining,
                released_pcs: pcs, remaining_after_pcs: Number(updated.rows[0].remaining_pcs) });
        }
        await writeStockOrderEventTx(client, { event: 'order_line_commitment_cancelled', actor, orderId, reason,
            before: before.filter((row) => quantities.has(Number(row.order_line_id))), after: released });
        return released;
    } catch (error) { throw schemaError(error); }
};

/**
 * Read-only lookup of one order request by actor and Idempotency-Key (W3-03).
 *
 * When a create's response is lost the cart must be able to ASK whether it
 * committed, instead of replaying the create — a replay of a superseded payload
 * creates a draft that is immediately cancelled. Scoped to the calling actor's
 * own requests; never creates or resolves a request.
 */
export const lookupOrderRequest = async (key, actor) => {
    const identity = principal(actor);
    const requestKey = String(key ?? '').trim();
    if (!/^[a-zA-Z0-9][a-zA-Z0-9:_.-]{7,127}$/.test(requestKey)) {
        throw capacityFailure('IDEMPOTENCY_KEY_REQUIRED', 'A stable order request key is required.', {}, 422);
    }
    try {
        const { rows } = await pool.query(`SELECT r.order_id,r.response_body,r.created_at,o.order_no,o.status
            FROM vendors.order_requests r LEFT JOIN vendors.orders o ON o.id=r.order_id
            WHERE r.actor_type=$1 AND r.actor_id=$2 AND r.request_key=$3`, [identity.type, identity.id, requestKey]);
        if (!rows.length) return { found: false, request_key: requestKey, created_at: null, order: null, response: null };
        const row = rows[0];
        return {
            found: true, request_key: requestKey, created_at: row.created_at,
            order: row.order_id ? { id: Number(row.order_id), order_no: row.order_no ?? null, status: row.status ?? null } : null,
            response: row.response_body ?? null,
        };
    } catch (error) { throw schemaError(error); }
};

/** A branch's source proof facts for capacity health: the last successful
 * publication and the state of today's latest source event. Read-only; raw
 * stock rows are never read as evidence. */
export const readBranchSourceHealthTx = async (client, branchId, now = new Date()) => {
    const today = businessDay(now);
    const { rows } = await client.query(`SELECT
        (SELECT MAX(e.created_at) FROM audit.stock_order_events e
          WHERE e.event_type='capacity_stock_source_published' AND e.after_state->>'branch_id'=$1) AS last_successful_sync,
        (SELECT jsonb_build_object('event_type',e.event_type,'valid_until',e.after_state->>'valid_until','coverage_contract',e.after_state->>'coverage_contract') FROM audit.stock_order_events e
          WHERE e.event_type IN ('capacity_stock_source_published','capacity_stock_source_unverified')
            AND e.after_state->>'branch_id'=$1 AND e.after_state->>'snapshot_date'=$2 ORDER BY e.id DESC LIMIT 1) AS today_event`,
    [String(branchId), today]);
    return sourceHealthOf(rows[0], today, now);
};

/* Source health from one branch's publication facts: today's latest event
   decides. An OQ-08 interim publication reads 'interim', never 'complete'. */
const sourceHealthOf = (row, today, now) => ({
    state: stockSourceHealthState(row?.today_event || null, now),
    snapshot_date: today, last_successful_sync: row?.last_successful_sync ?? null,
});

/* readBranchSourceHealthTx for several showrooms in one statement (the capacity
   map). Returns Map<branchId, health>; idx_stock_order_events_branch_source
   serves both lookups. */
const readBranchesSourceHealthTx = async (client, branchIds, now = new Date()) => {
    const ids = ascending(unique(branchIds.map(Number)));
    if (!ids.length) return new Map();
    const today = businessDay(now);
    const { rows } = await client.query(`SELECT b.id AS branch_id,
        (SELECT MAX(e.created_at) FROM audit.stock_order_events e
          WHERE e.event_type='capacity_stock_source_published' AND e.after_state->>'branch_id'=b.id::text) AS last_successful_sync,
        (SELECT jsonb_build_object('event_type',e.event_type,'valid_until',e.after_state->>'valid_until','coverage_contract',e.after_state->>'coverage_contract') FROM audit.stock_order_events e
          WHERE e.event_type IN ('capacity_stock_source_published','capacity_stock_source_unverified')
            AND e.after_state->>'branch_id'=b.id::text AND e.after_state->>'snapshot_date'=$2 ORDER BY e.id DESC LIMIT 1) AS today_event
        FROM unnest($1::int[]) AS b(id)`, [ids, today]);
    return new Map(rows.map((row) => [Number(row.branch_id), sourceHealthOf(row, today, now)]));
};

/** Read-only order capacity view. One REPEATABLE READ READ ONLY snapshot, no
 * capacity gate and no row locks; send and approve re-validate under the gate.
 * A capacity refusal is returned as `blocked`, never thrown as a 409. */
export const getOrderCapacity = async (orderId, actor) => {
    const id = numericId(orderId, 'Order ID');
    principal(actor);
    const client = await pool.connect();
    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const { rows } = await client.query('SELECT * FROM vendors.orders WHERE id=$1', [id]);
        if (!rows.length) throw capacityFailure('ORDER_NOT_FOUND', 'Order not found.', {}, 404);
        let scopes = [], blocked = null;
        try { scopes = await enforceOrderCapacityTx(client, { order: rows[0], actor, lock: false }); }
        catch (error) {
            if (error?.status !== 409) throw error;
            blocked = { code: error.code, message: error.message, details: error.details || {} };
        }
        if (scopes.length) {
            const source = await readBranchSourceHealthTx(client, rows[0].branch_id ?? await attributedBranchTx(client, rows[0].id));
            scopes = scopes.map((scope) => ({ ...scope, health: { ...scope.health,
                last_successful_sync: source.last_successful_sync ? new Date(source.last_successful_sync).toISOString() : null,
                coverage_state: source.state } }));
        }
        await client.query('COMMIT');
        return { ready: !blocked, scopes, blocked };
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw schemaError(error); }
    finally { client.release(); }
};

/* The norm drawer's stock basis (OQ-09): what S counts, and the pieces it
   counts that are shown apart but never subtracted. reserved_pcs are tags in
   this scope's counted stock that belong to an active customer advance order
   (current send cycle, not cancelled or delivered); in_transit_pcs are the
   outstanding pieces of this scope's commitments whose vendor order is
   dispatched: they count in incoming C, not in S, and the drawer shows them
   under Incoming. The owner confirmed on 19-Sep-2026 (OWNER_DECISIONS
   batch 8, cleanup U172) that in-transit means vendor-dispatched pieces not
   yet received, so they are counted in incoming C and shown under Incoming,
   never under Stock. Both are read only while S and C are verified (capacity known)
   and stay null otherwise, or when advance orders are not installed: unknown
   is never shown as zero. */
const stockBasisViewTx = async (client, scope, capacity) => {
    let described;
    try { described = stockBasisOf(scope); }
    catch (error) {
        if (error?.code !== 'STOCK_BASIS_INVALID') throw error;
        return { basis: scope.stock_basis == null ? null : String(scope.stock_basis), label: null, eligibility_column: null, eligible_values: null, reserved_pcs: null, in_transit_pcs: null };
    }
    if (!capacity) return { ...described, reserved_pcs: null, in_transit_pcs: null };
    const eligibility = scopeStockEligibility(scope);
    const tables = (await client.query(`SELECT (to_regclass('orders.fulfilment_tags') IS NOT NULL
        AND to_regclass('orders.advance_fulfilment') IS NOT NULL) AS advance_orders`)).rows[0];
    let reserved = null;
    if (tables?.advance_orders) {
        const measurement = `NULLIF(BTRIM(ss.${quote(scope.stock_measurement_column)}::text),'')`;
        // The same current-cycle rule as receipt tag guards (stockReceipt.service.js CURRENT_CYCLE_TAG_SQL).
        const { rows } = await client.query(`SELECT COUNT(DISTINCT ss._tag_id)::int AS pcs FROM inventory.stock_snapshots ss
            JOIN (SELECT DISTINCT UPPER(BTRIM(ft.tag_id)) AS tag FROM orders.fulfilment_tags ft JOIN orders.advance_fulfilment f ON f.id=ft.fulfilment_id
                  WHERE f.stage NOT IN ('cancelled','delivered') AND (f.sent_at IS NULL OR ft.entered_at >= f.sent_at)) advance ON advance.tag=UPPER(BTRIM(ss._tag_id))
            WHERE ss._branch_id=$1 AND ss.snapshot_date=$2::date AND ${sourceProductMatchSql('ss', scope.stock_product_column, '$3')} AND ss._main_category=$4
              AND CASE WHEN ${measurement} ~ ${MEASUREMENT_PATTERN} THEN ${slabContainsSql(`${measurement}::numeric`, SCOPE_BOUNDS, '$7::boolean')} ELSE FALSE END${eligibilitySql('ss', eligibility, '$8')}`,
        [scope.branch_id, day(scope.stock_snapshot_date), scope.stock_product_value, scope.stock_category_value, scope.min_weight, scope.max_weight, scope.upper_inclusive,
            ...(eligibility ? [eligibility.values] : [])]);
        reserved = Number(rows[0]?.pcs ?? 0);
    }
    const transit = await client.query(`SELECT COALESCE(SUM(c.committed_pcs-c.cancelled_pcs-c.reflected_pcs),0)::int AS pcs
        FROM inventory.order_commitments c JOIN vendors.orders o ON o.id=c.order_id
        WHERE c.scope_id=$1 AND o.status='dispatched' AND c.committed_pcs>c.cancelled_pcs+c.reflected_pcs`, [scope.id]);
    return { ...described, reserved_pcs: reserved, in_transit_pcs: Number(transit.rows[0]?.pcs ?? 0) };
};

/** Read-only decision view. The same guarded source and obligation checks are
 * used again at create/send; a displayed allowance never reserves stock.
 * lock:false (read-only snapshots) drops every row lock; callers that pass the
 * default hold the capacity gate. */
export const getNormVendorOptionsTx = async (client, { slabId, branchId, page = 1, actor, lock = true }) => {
    principal(actor);
    const id = numericId(slabId, 'Norm slab');
    const requestedPage = numericId(page ?? 1, 'Page');
    const branch = await branchForOrderTx(client, branchId, actor);
    const norm = await client.query(`SELECT n.*,p.name AS product_name,p.main_category,p.is_active,p.norm_type,
        (SELECT MAX(n2.max_weight) FROM inventory.stock_norm_slabs n2 WHERE n2.product_id=n.product_id) AS top_weight
        FROM inventory.stock_norm_slabs n JOIN inventory.stock_norm_products p ON p.id=n.product_id WHERE n.id=$1`, [id]);
    if (!norm.rowCount) throw capacityFailure('NORM_MISSING', 'This norm slab is not configured.', { slab_id: id }, 404);
    const slab = norm.rows[0];
    if (!slab.is_active || slab.norm_type !== 'product') throw capacityFailure('NORM_PRODUCT_INELIGIBLE', 'Only active product PCS norms support ordering.', { slab_id: id });
    const mainCategory = category(slab.main_category);
    if (!mainCategory) throw capacityFailure('NORM_PRODUCT_INELIGIBLE', 'This norm category is not supported for ordering.', { slab_id: id });
    const basis = measurementBasis(mainCategory);
    const isTop = Number(slab.max_weight) === Number(slab.top_weight);
    const found = await client.query(`SELECT s.*,v.norm_pcs FROM inventory.order_capacity_scopes s
        LEFT JOIN inventory.stock_norm_values v ON v.slab_id=s.norm_slab_id AND v.branch_id=s.branch_id
        WHERE s.branch_id=$1 AND s.norm_slab_id=$2${lock ? ' FOR UPDATE OF s' : ''}`, [branch.id, id]);
    const scope = found.rows[0] || null;
    const scopeId = scope ? Number(scope.id) : null;
    const warehouse = isWarehouseBranch(branch);
    let capacity = null, blocked = null, warehouseNorm = null;
    if (warehouse) {
        /* Owner rule (1-Oct-2026): a warehouse orders any quantity. No norm (missing, zero
           or any value), scope, stock proof or obligation check runs for it, so nothing
           blocks it and no allowance caps it. The saved norm is information only. */
        const normValue = await client.query('SELECT norm_pcs FROM inventory.stock_norm_values WHERE slab_id=$1 AND branch_id=$2', [id, branch.id]);
        const saved = normValue.rows[0]?.norm_pcs;
        warehouseNorm = saved == null ? null : Number(saved);
    } else try {
        // The norm decides first: a slab without a norm is NORM_MISSING even when no scope was reviewed.
        const normValue = await client.query('SELECT norm_pcs FROM inventory.stock_norm_values WHERE slab_id=$1 AND branch_id=$2', [id, branch.id]);
        const normPcs = normValue.rows[0]?.norm_pcs;
        if (normPcs == null) throw capacityFailure('NORM_MISSING', 'Norm is not configured.', { slab_id: id, scope_id: scopeId, norm: null });
        if (Number(normPcs) === 0) throw capacityFailure('NORM_ZERO', 'Norm is configured as zero.', { slab_id: id, scope_id: scopeId, norm: 0 });
        if (!scope) throw capacityFailure('CAPACITY_SCOPE_NOT_REVIEWED', 'This branch and norm slab need a reviewed stock-source scope.', { slab_id: id });
        if (!scopeMatchesSlab(scope, slab, basis)) throw capacityFailure('CAPACITY_SCOPE_REVIEW_REQUIRED', 'The norm slab or measurement basis changed. Review its stock scope before ordering.', { scope_id: scopeId });
        if (scope.stock_category_value !== mainCategory) throw capacityFailure('STOCK_CATEGORY_MISMATCH', 'The reviewed stock category does not match the norm product.', { scope_id: scopeId });
        const peers = await client.query(`SELECT s.* FROM inventory.order_capacity_scopes s WHERE s.branch_id=$1
            AND (s.state='active' OR EXISTS (SELECT 1 FROM inventory.order_commitments c WHERE c.scope_id=s.id AND c.committed_pcs>c.cancelled_pcs+c.reflected_pcs)) ORDER BY s.id${lock ? ' FOR UPDATE' : ''}`, [branch.id]);
        assertSourceScopePeers(scope, peers.rows);
        await assertScopeObligationsTx(client, { branchId: branch.id, scopes: [scope] });
        const totals = await client.query(`SELECT COALESCE(SUM(committed_pcs-cancelled_pcs-reflected_pcs),0)::int AS pcs
            FROM inventory.order_commitments WHERE scope_id=$1`, [scope.id]);
        capacity = currentScopeCapacity(scope, branch, totals.rows[0].pcs);
    } catch (error) {
        if (error?.status !== 409) throw error;
        blocked = { code: error.code, message: error.message, details: error.details || {} };
    }
    const source = await readBranchSourceHealthTx(client, branch.id);
    const health = scopeHealth(scope, branch, source, new Date(), blocked?.code || null);
    const stockBasis = scope ? await stockBasisViewTx(client, scope, capacity) : null;

    const measure = basis === 'diamond_carat' ? 'p.diamond_carat' : 'p.net_weight';
    const validMeasure = `${measure}::text ~ ${MEASUREMENT_PATTERN}`;
    const inSlab = slabContainsSql(measure, { min: '$4::numeric', max: '$5::numeric' }, '$6::boolean');
    // Another slab of the same norm product also owning the measurement (overlap or tie for top).
    const otherSlab = `EXISTS (SELECT 1 FROM inventory.stock_norm_slabs n WHERE n.product_id=$1 AND n.id<>$2
              AND ${slabContainsSql(measure, 'n', slabIsTopSql('n'))})`;
    /* Owner decision OQ-11 (U198): a vendor product is offered by the pieces
       actually free: its stock_pcs less the open pieces of pending, sent and
       confirmed orders across every showroom (the rule order validation
       enforces). A product whose pieces are all held is not a candidate. */
    const openPcs = openOrderPcsSql('p.id');
    const availablePcs = `GREATEST(p.stock_pcs - ${openPcs}, 0)`;
    const candidates = `FROM inventory.vendor_product_norm_mappings m
        JOIN vendors.products p ON p.id=m.vendor_product_id AND p.vendor_id=m.vendor_id
        JOIN vendors.accounts a ON a.id=p.vendor_id
        WHERE m.norm_product_id=$1 AND m.is_active=TRUE AND a.is_active=TRUE AND p.status='approved'
          AND p.master_category=$3 AND p.stock_pcs::text ~ '^[0-9]+$' AND ${availablePcs}>0
          AND ${validMeasure} AND ${inSlab}
          AND NOT ${otherSlab}`;
    const params = [slab.product_id, id, mainCategory, slab.min_weight, slab.max_weight, isTop];
    const count = await client.query(`SELECT COUNT(*)::int AS total ${candidates}`, params);
    const total = Number(count.rows[0].total), pages = Math.ceil(total / PAGINATION_PAGE_SIZE), currentPage = Math.min(requestedPage, Math.max(1, pages));
    const products = await client.query(`SELECT p.id,p.vendor_id,p.name,p.vendor_tag_id,p.master_category,p.status,
        p.net_weight,p.diamond_carat,p.stock_pcs,${openPcs} AS open_order_pcs,${availablePcs}::int AS available_pcs,
        a.vendor_name,a.contact_person,m.id AS mapping_id,
        (SELECT ph.id FROM vendors.product_photos ph WHERE ph.product_id=p.id ORDER BY ph.sort_order,ph.id LIMIT 1) AS primary_photo_id
        ${candidates} ORDER BY a.vendor_name,p.name,p.id LIMIT ${PAGINATION_PAGE_SIZE} OFFSET $7`, [...params, (currentPage - 1) * PAGINATION_PAGE_SIZE]);
    // Vendor products of this category that are not candidates, counted by the
    // first failing rule. A product mapped to a different norm product is not
    // a candidate for this slab and is not counted.
    const excludedRows = await client.query(`SELECT reason,COUNT(*)::int AS products FROM (
        SELECT CASE WHEN x.active_mapping IS NULL AND x.retired_mapping IS NULL THEN 'unmapped'
                    WHEN x.active_mapping IS NULL THEN 'mapping_retired'
                    WHEN NOT x.vendor_active THEN 'vendor_inactive'
                    WHEN x.status<>'approved' THEN 'not_approved'
                    WHEN x.stock_pcs IS NULL OR x.stock_pcs<=0 THEN 'zero_vendor_stock'
                    WHEN x.stock_pcs-x.open_order_pcs<=0 THEN 'vendor_pieces_on_open_orders'
                    WHEN NOT x.measurement_valid THEN 'measurement_invalid'
                    WHEN x.slab_ambiguous THEN 'slab_ambiguous' END AS reason
        FROM (SELECT p.status,p.stock_pcs,${openPcs} AS open_order_pcs,COALESCE(a.is_active,FALSE) AS vendor_active,
                COALESCE(${validMeasure},FALSE) AS measurement_valid,
                COALESCE(${validMeasure} AND ${inSlab},FALSE) AS in_slab,
                COALESCE(${otherSlab},FALSE) AS slab_ambiguous,
                (SELECT m.id FROM inventory.vendor_product_norm_mappings m WHERE m.vendor_id=p.vendor_id AND m.vendor_product_id=p.id
                    AND m.norm_product_id=$1 AND m.is_active=TRUE LIMIT 1) AS active_mapping,
                (SELECT m.id FROM inventory.vendor_product_norm_mappings m WHERE m.vendor_id=p.vendor_id AND m.vendor_product_id=p.id
                    AND m.norm_product_id=$1 AND m.is_active=FALSE LIMIT 1) AS retired_mapping,
                EXISTS (SELECT 1 FROM inventory.vendor_product_norm_mappings m WHERE m.vendor_id=p.vendor_id AND m.vendor_product_id=p.id
                    AND m.norm_product_id<>$1 AND m.is_active=TRUE) AS mapped_elsewhere
              FROM vendors.products p JOIN vendors.accounts a ON a.id=p.vendor_id
              WHERE p.master_category=$3) x
        WHERE NOT x.mapped_elsewhere
          AND (x.in_slab OR (NOT x.measurement_valid AND (x.active_mapping IS NOT NULL OR x.retired_mapping IS NOT NULL)))
    ) ranked WHERE reason IS NOT NULL GROUP BY reason`, params.slice(0, 6));
    // vendor_pieces_on_open_orders: stock is positive but every piece is held by open orders (OQ-11).
    const excluded = { unmapped: 0, mapping_retired: 0, vendor_inactive: 0, not_approved: 0, zero_vendor_stock: 0, vendor_pieces_on_open_orders: 0,
        measurement_invalid: 0, slab_ambiguous: 0 };
    for (const row of excludedRows.rows) if (Object.hasOwn(excluded, row.reason)) excluded[row.reason] = Number(row.products);
    return { ready: !blocked, state: warehouse ? 'ready' : capacityDecisionState(capacity, blocked), blocked, capacity, health, excluded, stock_basis: stockBasis,
        /* A warehouse: no limit (WAREHOUSE_CAPACITY). capacity stays null because no allowance
           exists; norm_pcs is its saved norm, information only. */
        ...(warehouse ? { ...WAREHOUSE_CAPACITY, norm_pcs: warehouseNorm } : {}),
        // upper_inclusive: the top slab also owns its maximum ('4.000 to 6.000 g'); every other slab is 'under' its maximum.
        norm: { slab_id: id, product_id: slab.product_id, product_name: slab.product_name, min_weight: slab.min_weight, max_weight: slab.max_weight, upper_inclusive: isTop, measurement_basis: basis },
        branch: { id: branch.id, code: branch.code },
        /* Candidates are approved products shown to staff: their photos are
           signed staff links (OQ-17, U244), never the unsigned public route.
           stock_pcs stays the vendor's count; available_pcs is what can be ordered. */
        products: products.rows.map(({ primary_photo_id: photoId, ...row }) => ({ ...row,
            open_order_pcs: row.open_order_pcs == null ? null : Number(row.open_order_pcs),
            available_pcs: row.available_pcs == null ? null : Number(row.available_pcs),
            primary_photo_url: photoId == null ? null : photoUrlForRow({ id: photoId }, { status: row.status, audience: 'staff' }) })),
        pagination: { page: currentPage, perPage: PAGINATION_PAGE_SIZE, total, pages } };
};

/** Read-only: no capacity gate, no row locks, so it never queues behind a
 * stock import or an order write. */
export const getNormVendorOptions = async (input = {}) => {
    principal(input.actor);
    numericId(input.slabId, 'Norm slab');
    numericId(input.page ?? 1, 'Page');
    if (input.branchId == null || (typeof input.branchId === 'string' && !input.branchId.trim())) throw capacityFailure('ORDER_BRANCH_REQUIRED', 'Select a showroom for this order.', {}, 422);
    const client = await pool.connect();
    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const response = await getNormVendorOptionsTx(client, { ...input, lock: false });
        await client.query('COMMIT'); return response;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw schemaError(error); }
    finally { client.release(); }
};

const blankInput = (value) => value == null || (typeof value === 'string' && !value.trim());

/* A stock evidence date: a real calendar day, not after today in IST. */
const evidenceDateOf = (value) => {
    const text = String(value ?? '').trim();
    const [year, month, date] = text.split('-').map(Number);
    const real = /^\d{4}-\d{2}-\d{2}$/.test(text) && new Date(Date.UTC(year, month - 1, date)).toISOString().slice(0, 10) === text;
    if (!real || text > businessDay(new Date())) {
        throw capacityFailure('LEGACY_EVIDENCE_DATE_INVALID', 'Give the stock evidence date as a real date that is not in the future.', { evidence_date: text || null }, 422);
    }
    return text;
};

/* Input checks that need no database: reason, dispositions, attribution id and evidence date. */
const legacyReviewRequest = (input) => {
    const reason = note(input.reason);
    const dispositionOf = (value, details) => {
        const text = String(value ?? '').trim();
        if (!LEGACY_DISPOSITIONS.includes(text)) {
            throw capacityFailure('LEGACY_DISPOSITION_INVALID', 'Choose commit, represented in stock before cutover, or outside capacity for each line.',
                { ...details, allowed: [...LEGACY_DISPOSITIONS] }, 422);
        }
        return text;
    };
    // Null when omitted: an open order's lines then default to commit; a completed order's lines need an explicit choice.
    const disposition = blankInput(input.disposition) ? null : dispositionOf(input.disposition, { disposition: String(input.disposition) });
    if (input.lines != null && !Array.isArray(input.lines)) throw capacityFailure('LEGACY_LINES_INVALID', 'Send line dispositions as a list of order lines.', {}, 422);
    const overrides = new Map();
    for (const entry of input.lines || []) {
        const lineId = numericId(entry?.order_line_id, 'Order line');
        if (overrides.has(lineId)) throw capacityFailure('LEGACY_LINE_DUPLICATE', 'Give each order line one disposition.', { order_line_id: lineId }, 422);
        overrides.set(lineId, dispositionOf(entry?.disposition, { order_line_id: lineId }));
    }
    return {
        reason, disposition, overrides,
        attributedBranchId: blankInput(input.attributed_branch_id) ? null : numericId(input.attributed_branch_id, 'Attributed showroom'),
        evidenceDate: blankInput(input.evidence_date) ? null : evidenceDateOf(input.evidence_date),
        apply: input.apply === true, expectedFingerprint: input.expected_fingerprint,
    };
};

/* The showroom whose scopes a legacy order's lines count against. An order
   recorded without one needs the reviewer's explicit attribution: it is never
   given a default, and an earlier attribution is never changed. A later review
   of an attributed order (the queue does not ask for the showroom again) keeps
   the earlier attribution. */
const legacyReviewBranchTx = async (client, order, attributedBranchId) => {
    if (order.branch_id != null) {
        if (attributedBranchId != null && attributedBranchId !== Number(order.branch_id)) {
            throw capacityFailure('LEGACY_ORDER_BRANCH_CONFLICT', 'This order already belongs to a showroom, so it cannot be attributed to another one.',
                { order_id: Number(order.id), branch_id: Number(order.branch_id) }, 422);
        }
        return { branchId: order.branch_id, earlier: null };
    }
    const earlier = await attributedBranchTx(client, order.id);
    if (attributedBranchId == null) {
        if (earlier != null) return { branchId: earlier, earlier };
        throw capacityFailure('LEGACY_ORDER_BRANCH_UNATTRIBUTED', 'This order has no showroom. Choose the showroom it was placed for; the attribution is recorded in the audit trail.',
            { order_id: Number(order.id) }, 422);
    }
    if (earlier != null && earlier !== attributedBranchId) {
        throw capacityFailure('LEGACY_ORDER_BRANCH_CONFLICT', 'This order was already attributed to another showroom.',
            { order_id: Number(order.id), attributed_branch_id: earlier }, 422);
    }
    return { branchId: attributedBranchId, earlier };
};

/* The facts every planned legacy line reports about its order line. */
const legacyLineFacts = (line) => {
    let pcs = null;
    try { pcs = nonnegativePcs(line.quantity, 'Original order quantity'); } catch { pcs = null; }
    const { product_id: productId, vendor_product_code: vendorProductCode, source_line_key: sourceLineKey } = lineFailureDetails(line);
    return {
        order_line_id: Number(line.id), product_id: productId, vendor_product_code: vendorProductCode, source_line_key: sourceLineKey,
        name: line.snapshot_name ?? null, category: line.snapshot_master_category ?? null, pcs,
    };
};

/* Categories with at least one active PCS (pieces) norm product. Only a line of
   another recognised category has no pieces norm (OQ-07). */
const piecesNormCategoriesTx = async (client) => {
    const { rows } = await client.query(`SELECT DISTINCT main_category FROM inventory.stock_norm_products
        WHERE is_active=TRUE AND COALESCE(norm_type,'product')='product'`);
    return new Set(rows.map((row) => category(row.main_category)).filter(Boolean));
};

/* One unreconciled legacy line under its chosen disposition: what it resolves
   to, which dispositions it allows, what applying writes, and the code that
   blocks the choice (null when it can be applied). */
const legacyLinePlan = (line, { resolved, scopes, completed, disposition, piecesNormCategories }) => {
    const facts = legacyLineFacts(line);
    const { pcs } = facts;
    const positive = pcs != null && pcs > 0;
    const slab = resolved.slab || null;
    const scope = slab ? scopes.find((candidate) => Number(candidate.norm_slab_id) === Number(slab.id)) || null : null;
    const scoped = Boolean(scope && scopeMatchesSlab(scope, slab, resolved.basis));
    // Why the line has no reviewed scope to hold a commitment (null when it has one).
    const resolutionCode = slab ? (scoped ? null : 'CAPACITY_SCOPE_NOT_REVIEWED') : resolved.code;
    /* Outside capacity (OQ-07) is only for a line with no pieces norm: its
       category has no active PCS norm product. A line that resolves to a slab,
       or whose category has one while its mapping, measurement or scope is
       missing, counts toward capacity: fix that and commit it, or mark a
       completed order represented. An unrecognised category may belong to any
       norm, so it is never outside capacity. */
    const lineCategory = category(line.snapshot_master_category);
    const outsideCode = slab || (lineCategory && piecesNormCategories.has(lineCategory)) ? 'LEGACY_LINE_HAS_PIECES_NORM'
        : (lineCategory ? null : 'LEGACY_LINE_CATEGORY_UNKNOWN');
    // Commit needs a reviewed scope; represented needs a completed order; outside capacity needs no pieces norm.
    const allowed = LEGACY_DISPOSITIONS.filter((value) => (value === 'commit' ? scoped && positive
        : value === 'represented_before_cutover' ? completed : !outsideCode));
    const code = disposition == null ? 'LEGACY_DISPOSITION_REQUIRED'
        : disposition === 'commit' ? resolutionCode || (positive ? null : 'INVALID_QUANTITY')
            : disposition === 'represented_before_cutover' ? (completed ? null : 'LEGACY_REPRESENTED_REQUIRES_COMPLETED')
                : outsideCode;
    const commitment = !code && disposition !== 'not_capacity_relevant' && scoped && positive;
    return {
        ...facts,
        disposition, allowed_dispositions: allowed, code, resolution_code: resolutionCode,
        mapping_id: resolved.mapping ? Number(resolved.mapping.id) : null,
        norm_product_id: resolved.mapping ? Number(resolved.mapping.norm_product_id) : null,
        norm_slab_id: slab ? Number(slab.id) : null,
        scope_id: scoped ? Number(scope.id) : null,
        committed_pcs: commitment ? pcs : null,
        reflected_pcs: commitment ? (disposition === 'represented_before_cutover' ? pcs : 0) : null,
        holds_commitment: false, commitment_id: null, cancelled_pcs: null, outstanding_pcs: null,
        records: code ? null : (commitment ? 'commitment' : 'audit_event'),
    };
};

/* A completed order's legacy commitment with no starting stock and pieces
   still outstanding (BUGB-06). No receipt can reflect it, so only a reviewer
   releases its allowance. Every other commitment is reconciled by receipts. */
const retirableCommitment = (line, completed) => completed && line.commitment_id != null
    && line.commitment_baseline_missing === true && remainingCommitment(line) > 0;

/* One retirable commitment under its chosen disposition: represented_before_cutover
   marks the outstanding pieces reflected in stock; commit keeps them incoming
   and writes nothing. It holds a pieces-norm scope, so it is never outside capacity. */
const retirementLinePlan = (line, { disposition }) => {
    const committed = Number(line.committed_pcs), cancelled = Number(line.cancelled_pcs);
    const outstanding = remainingCommitment(line);
    const allowed = ['commit', 'represented_before_cutover'];
    const code = disposition == null ? 'LEGACY_DISPOSITION_REQUIRED' : (allowed.includes(disposition) ? null : 'LEGACY_LINE_HAS_PIECES_NORM');
    const retire = !code && disposition === 'represented_before_cutover';
    return {
        ...legacyLineFacts(line),
        disposition, allowed_dispositions: allowed, code, resolution_code: null,
        mapping_id: numberOrNull(line.commitment_mapping_id), norm_product_id: null, norm_slab_id: null,
        scope_id: numberOrNull(line.commitment_scope_id),
        committed_pcs: committed, reflected_pcs: retire ? committed - cancelled : committed - cancelled - outstanding,
        holds_commitment: true, commitment_id: Number(line.commitment_id), cancelled_pcs: cancelled, outstanding_pcs: outstanding,
        records: code ? null : (retire ? 'retired_commitment' : 'existing_commitment'),
    };
};

/* Owner decision U200 (b), OWNER_DECISIONS batch 8, 19-Sep-2026: a reviewer
   may attribute an old order recorded without a showroom to a showroom that
   has since closed, for history only. The closed showroom never gets new
   ordering allowance: no line of that order may take 'commit' (which would
   hold incoming pieces against the closed showroom's norms), only an explicit
   represented_before_cutover or not_capacity_relevant, and no commitment is
   ever created for it. New carts, sends and approvals for a closed showroom
   stay refused by branchForOrderTx (active roster only). */
export const LEGACY_CLOSED_BRANCH_CODE = 'LEGACY_BRANCH_CLOSED_HISTORY_ONLY';

/* Owner rule 1-Oct-2026: a warehouse order holds no obligation, so a legacy
   review of one is refused with this code. An order recorded without a
   showroom may still be attributed to the warehouse, which records the
   attribution only. */
export const LEGACY_WAREHOUSE_ORDER_CODE = 'LEGACY_WAREHOUSE_ORDER_UNCAPPED';

/* Owner decision 4-Oct-2026 (OWNER_DECISIONS batch 25): a What Is Sold
   replacement order is not limited by the norm and holds no obligation, so a
   legacy review of one is refused with this code. No legacy reader lists it. */
export const LEGACY_REPLACEMENT_ORDER_CODE = 'LEGACY_REPLACEMENT_ORDER_UNCAPPED';

/** The showroom a legacy review works against: the order's own, or the one
 *  being attributed, from the active roster (branchForOrderTx) as before.
 *  Only when an attribution names a showroom the active roster does not hold
 *  is the showroom looked up historically: a closed one comes back with
 *  closed: true (history only); anything else keeps the original refusal. */
export const legacyReviewBranchRowTx = async (client, order, branchId, actor) => {
    try {
        return await branchForOrderTx(client, branchId, actor, true);
    } catch (error) {
        if (error?.code !== 'BRANCH_UNMAPPED' || order?.branch_id != null) throw error;
        // HISTORICAL lookup: the attributed showroom may have closed since, so no is_active filter here.
        const { rows } = await client.query('SELECT id,code,is_active,active_since::text,sells FROM core.v_active_branches WHERE id=$1', [numericId(branchId, 'Order branch')]);
        if (!rows[0] || rows[0].is_active === true) throw error;
        // Only an explicit FALSE marks a (closed) warehouse; otherwise the key is absent.
        return { id: Number(rows[0].id), code: rows[0].code ?? null, active_since: rows[0].active_since ?? null, closed: true,
            ...(rows[0].sells === false ? { sells: false } : {}) };
    }
};

/** History only: a closed showroom's lines lose 'commit', and a line that
 *  still asks for it is blocked with LEGACY_BRANCH_CLOSED_HISTORY_ONLY. Pure;
 *  returns new plan entries. */
export const closedShowroomLegacyPlan = (plan) => plan.map((line) => {
    const allowed = (line.allowed_dispositions || []).filter((value) => value !== 'commit');
    if (line.disposition === 'commit') {
        return { ...line, allowed_dispositions: allowed, code: line.code || LEGACY_CLOSED_BRANCH_CODE, records: null,
            ...(line.holds_commitment ? {} : { committed_pcs: null, reflected_pcs: null }) };
    }
    /* Represented or outside capacity: history only. A new line records its
       disposition in the audit trail and never gets a commitment row; an
       existing commitment of a completed order may still be retired. */
    if (line.records === 'commitment') return { ...line, allowed_dispositions: allowed, records: 'audit_event', committed_pcs: null, reflected_pcs: null };
    return { ...line, allowed_dispositions: allowed };
});

/** POST /:id/commitments/review — explicit preview/apply legacy reconciliation
 * (OQ-07). Input: reason; disposition (default for every line under review;
 * when omitted an open order's lines are committed, while a completed order's
 * lines need an explicit choice); lines [{order_line_id, disposition}]
 * overrides; attributed_branch_id (required for an order recorded without a
 * showroom until a reviewer attributed one; never changes an attribution);
 * evidence_date (required when any line is represented in stock). Lines under
 * review are those holding no commitment and no disposition, plus, on a
 * completed order, legacy commitments with no starting stock that still hold
 * outstanding pieces (BUGB-06). Committed lines capture their full original
 * quantity, even when already over norm; completion is never treated as
 * received unless the reviewer declares it represented. The preview lists every
 * line with the dispositions it allows and never throws for a line; apply needs
 * every line applicable and the unchanged fingerprint, which covers the
 * dispositions, the showroom, the evidence date and each held commitment.
 * A warehouse (sells = FALSE, owner rule 1-Oct-2026) holds no obligation: its
 * own or already-attributed order is refused LEGACY_WAREHOUSE_ORDER_UNCAPPED
 * (409); an order recorded without a showroom may be attributed to it, which
 * previews { warehouse: true, uncapped: true, lines: [] } and applies the
 * attribution only (no commitment row, no disposition). A What Is Sold
 * replacement order (owner decision 4-Oct-2026) is refused
 * LEGACY_REPLACEMENT_ORDER_UNCAPPED (409) before anything is read or written. */
export const reviewLegacyOrderCommitments = async (orderId, input = {}, actor) => {
    assertReviewer(actor);
    const orderKey = numericId(orderId, 'Order ID');
    const request = legacyReviewRequest(input || {});
    const { reason } = request;
    const client = await pool.connect();
    try {
        await client.query('BEGIN'); await lockCapacityTx(client);
        const orderResult = await client.query('SELECT * FROM vendors.orders WHERE id=$1 FOR UPDATE', [orderKey]);
        if (!orderResult.rowCount) throw capacityFailure('ORDER_NOT_FOUND','Order not found.',{},404);
        const order = orderResult.rows[0];
        if (TERMINAL.includes(order.status)) throw capacityFailure('ORDER_NOT_COMMITTED','Only an existing incoming or commercially completed order needs legacy reconciliation.');
        if (order.order_type === 'replacement') {
            throw capacityFailure(LEGACY_REPLACEMENT_ORDER_CODE, 'This is a What Is Sold order, which is not limited by the norm, so it has nothing to reconcile.',
                { order_id: Number(order.id), replacement: true, uncapped: true });
        }
        const target = await legacyReviewBranchTx(client, order, request.attributedBranchId);
        // U200 (b): an attribution may name a since-closed showroom, for history only.
        const branch = await legacyReviewBranchRowTx(client, order, target.branchId, actor);
        const historyOnly = branch.closed === true;
        const attributedBranchId = order.branch_id == null ? Number(branch.id) : null;
        const { rows: lines } = await client.query(`SELECT oi.*,c.id AS commitment_id,c.scope_id AS commitment_scope_id,c.mapping_id AS commitment_mapping_id,
                c.committed_pcs,c.cancelled_pcs,c.reflected_pcs,(c.id IS NOT NULL AND c.baseline_stock_tag_ids IS NULL) AS commitment_baseline_missing,
                ${legacyLineDisposedSql('oi.order_id', 'oi.id')} AS capacity_disposed
            FROM vendors.order_items oi LEFT JOIN inventory.order_commitments c ON c.order_line_id=oi.id WHERE oi.order_id=$1 ORDER BY oi.id`, [order.id]);
        if (!lines.length) throw capacityFailure('ORDER_EMPTY','This order has no source lines to reconcile.');
        /* Owner rule 1-Oct-2026: a warehouse (core.branches.sells = FALSE) orders any
           quantity. enforceOrderCapacityTx gives its lines no commitment and no legacy
           reader lists its orders, so a review never commits, disposes or retires a
           warehouse line, and never creates a commitment row for one. The only thing
           left to record is a reviewer's first attribution of an order recorded
           without a showroom to the warehouse; after it every legacy reader leaves the
           order out. Dispositions and the evidence date do not apply and are ignored. */
        if (branch.sells === false) {
            if (attributedBranchId == null || target.earlier != null) {
                throw capacityFailure(LEGACY_WAREHOUSE_ORDER_CODE, 'This order belongs to the warehouse, which orders without a norm limit, so it has nothing to reconcile.',
                    { order_id: Number(order.id), branch_id: Number(branch.id), warehouse: true, uncapped: true });
            }
            const lineIds = lines.map((line) => Number(line.id));
            const fingerprint = createHash('sha256').update(JSON.stringify({ order_id: Number(order.id), status: order.status, branch_id: Number(branch.id),
                attributed_branch_id: attributedBranchId, warehouse: true, line_ids: lineIds })).digest('hex');
            const review = {
                order_id: Number(order.id), order_no: order.order_no ?? null, status: order.status,
                branch: { id: Number(branch.id), code: branch.code ?? null, attributed: true, warehouse: true, ...(historyOnly ? { closed: true, history_only: true } : {}) },
                attributed_branch_id: attributedBranchId, evidence_date: null, warehouse: true, uncapped: true,
                ready: true, blocked: [], summary: Object.fromEntries(LEGACY_DISPOSITIONS.map((value) => [value, { lines: 0, pcs: 0 }])),
                reconciled_lines: 0, retirable_lines: 0, fingerprint, lines: [],
            };
            if (!request.apply) { await client.query('COMMIT'); return { dry_run: true, ...review }; }
            if (request.expectedFingerprint !== fingerprint) throw capacityFailure('LEGACY_PREVIEW_CHANGED','Run the legacy review preview again; the source or mapping changed.');
            const eventState = { branch_id: Number(branch.id), attributed_branch_id: attributedBranchId, fingerprint, warehouse: true, uncapped: true };
            await writeStockOrderEventTx(client, { event: LEGACY_BRANCH_ATTRIBUTED_EVENT, actor, orderId: order.id, reason, before: { branch_id: null },
                after: { ...eventState, branch_code: branch.code ?? null, order_line_ids: lineIds,
                    ...(historyOnly ? { history_only: true, rule: 'OWNER_DECISIONS batch 8 U200 (b)' } : {}) } });
            await writeStockOrderEventTx(client, { event: 'legacy_order_commitments_reviewed', actor, orderId: order.id, reason,
                after: { ...eventState, evidence_date: null, summary: review.summary, lines: [] } });
            await client.query('COMMIT');
            return { dry_run: false, ...review };
        }
        const completed = order.status === 'completed';
        const open = lines.filter((line) => !line.commitment_id && line.capacity_disposed !== true);
        const retirable = lines.filter((line) => retirableCommitment(line, completed));
        const reviewed = lines.filter((line) => open.includes(line) || retirable.includes(line));
        for (const lineId of request.overrides.keys()) {
            const line = lines.find((candidate) => Number(candidate.id) === lineId);
            if (!line) throw capacityFailure('LEGACY_LINE_UNKNOWN', 'A named line does not belong to this order.', { order_id: Number(order.id), order_line_id: lineId }, 422);
            if (!reviewed.includes(line)) throw capacityFailure('LEGACY_LINE_ALREADY_RECONCILED', 'A named line already holds a commitment or a recorded disposition.', { order_id: Number(order.id), order_line_id: lineId });
        }
        if (!reviewed.length) {
            throw capacityFailure('LEGACY_ORDER_ALREADY_RECONCILED', 'Every line of this order already holds a commitment or a recorded disposition, and no older commitment of a completed order is waiting to be marked represented in stock.',
                { order_id: Number(order.id) });
        }
        const context = await lineResolutionContextTx(client, [order.vendor_id], open);
        const piecesNormCategories = open.length ? await piecesNormCategoriesTx(client) : new Set();
        const { rows: scopes } = await client.query(`SELECT s.*
            FROM inventory.order_capacity_scopes s JOIN inventory.stock_norm_slabs n ON n.id=s.norm_slab_id
            WHERE s.branch_id=$1 ORDER BY s.id FOR UPDATE OF s`, [branch.id]);
        // A completed order has no default: committing its lines, or keeping them incoming, is an explicit choice.
        // A closed showroom (history only) has none either: 'commit' is never allowed there.
        const defaultDisposition = request.disposition ?? (completed || historyOnly ? null : 'commit');
        const planned = reviewed.map((line) => {
            const disposition = request.overrides.get(Number(line.id)) ?? defaultDisposition;
            return retirable.includes(line)
                ? retirementLinePlan(line, { disposition })
                : legacyLinePlan(line, { resolved: resolveLine(line, order.vendor_id, context), scopes, completed, disposition, piecesNormCategories });
        });
        const plan = historyOnly ? closedShowroomLegacyPlan(planned) : planned;
        const represented = plan.some((line) => line.disposition === 'represented_before_cutover');
        if (represented && !request.evidenceDate) throw capacityFailure('LEGACY_EVIDENCE_DATE_REQUIRED', 'Give the date the pieces were confirmed in showroom stock.', { order_id: Number(order.id) }, 422);
        const placedOn = order.created_at && Number.isFinite(new Date(order.created_at).getTime()) ? businessDay(order.created_at) : null;
        if (represented && placedOn && request.evidenceDate < placedOn) {
            throw capacityFailure('LEGACY_EVIDENCE_DATE_INVALID', 'The stock evidence date cannot be before the order was placed.', { evidence_date: request.evidenceDate, order_date: placedOn }, 422);
        }
        const evidenceDate = represented ? request.evidenceDate : null;
        const blocked = plan.filter((line) => line.code).map(({ order_line_id: lineId, disposition, code, resolution_code: resolutionCode }) => (
            { order_line_id: lineId, disposition, code, resolution_code: resolutionCode }));
        const fingerprint = createHash('sha256').update(JSON.stringify({
            order_id: Number(order.id), status: order.status, branch_id: Number(branch.id), attributed_branch_id: attributedBranchId, evidence_date: evidenceDate,
            lines: plan, reconciled: lines.filter((line) => !reviewed.includes(line)).map((line) => [Number(line.id), line.commitment_id ? 'commitment' : 'disposed']),
        })).digest('hex');
        const summary = Object.fromEntries(LEGACY_DISPOSITIONS.map((value) => {
            const chosen = plan.filter((line) => line.disposition === value);
            // A held commitment counts its outstanding pieces: what the disposition decides.
            return [value, { lines: chosen.length, pcs: chosen.reduce((sum, line) => sum + ((line.holds_commitment ? line.outstanding_pcs : line.pcs) ?? 0), 0) }];
        }));
        const review = {
            order_id: Number(order.id), order_no: order.order_no ?? null, status: order.status,
            branch: { id: Number(branch.id), code: branch.code ?? null, attributed: attributedBranchId != null, ...(historyOnly ? { closed: true, history_only: true } : {}) },
            attributed_branch_id: attributedBranchId, evidence_date: evidenceDate,
            ready: !blocked.length, blocked, summary, reconciled_lines: lines.length - reviewed.length,
            retirable_lines: retirable.length, fingerprint, lines: plan,
        };
        if (!request.apply) { await client.query('COMMIT'); return { dry_run: true, ...review }; }
        if (blocked.length) {
            throw capacityFailure('LEGACY_DISPOSITION_BLOCKED', 'Some lines cannot take the chosen disposition. Choose another disposition for each listed line and preview again.',
                { order_id: Number(order.id), lines: blocked });
        }
        if (request.expectedFingerprint !== fingerprint) throw capacityFailure('LEGACY_PREVIEW_CHANGED','Run the legacy review preview again; the source or mapping changed.');
        const commitmentIds = new Map();
        for (const line of plan.filter((candidate) => candidate.records === 'commitment')) {
            const inserted = await client.query(`INSERT INTO inventory.order_commitments (order_id,order_line_id,scope_id,mapping_id,committed_pcs,reflected_pcs)
                VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [order.id, line.order_line_id, line.scope_id, line.mapping_id, line.committed_pcs, line.reflected_pcs]);
            commitmentIds.set(line.order_line_id, Number(inserted.rows[0].id));
        }
        const retired = plan.filter((candidate) => candidate.records === 'retired_commitment');
        for (const line of retired) {
            // Guarded: only the previewed, still baseline-less commitment with exactly the previewed outstanding pieces.
            const updated = await client.query(`UPDATE inventory.order_commitments SET reflected_pcs=committed_pcs-cancelled_pcs,updated_at=NOW()
                WHERE id=$1 AND order_line_id=$2 AND baseline_stock_tag_ids IS NULL AND committed_pcs-cancelled_pcs-reflected_pcs=$3 RETURNING id`,
            [line.commitment_id, line.order_line_id, line.outstanding_pcs]);
            if (!updated.rowCount) throw capacityFailure('LEGACY_PREVIEW_CHANGED', 'Run the legacy review preview again; a commitment of this order changed.', { order_line_id: line.order_line_id });
        }
        const recorded = plan.map((line) => ({ ...line, commitment_id: commitmentIds.get(line.order_line_id) ?? line.commitment_id ?? null }));
        const eventState = { branch_id: Number(branch.id), attributed_branch_id: attributedBranchId, fingerprint };
        if (attributedBranchId != null && target.earlier == null) {
            await writeStockOrderEventTx(client, { event: LEGACY_BRANCH_ATTRIBUTED_EVENT, actor, orderId: order.id, reason, before: { branch_id: null },
                after: { ...eventState, branch_code: branch.code ?? null, order_line_ids: lines.map((line) => Number(line.id)),
                    ...(historyOnly ? { history_only: true, rule: 'OWNER_DECISIONS batch 8 U200 (b)' } : {}) } });
        }
        for (const disposition of ['represented_before_cutover', 'not_capacity_relevant']) {
            const disposed = recorded.filter((line) => line.disposition === disposition && line.records !== 'existing_commitment');
            if (!disposed.length) continue;
            const retiring = disposed.filter((line) => line.records === 'retired_commitment');
            await writeStockOrderEventTx(client, { event: LEGACY_LINE_DISPOSED_EVENT, actor, orderId: order.id, reason,
                // A retired commitment's quantities before the review, so the audit trail shows the pieces it released.
                before: retiring.length ? { commitments: retiring.map((line) => ({ commitment_id: line.commitment_id, order_line_id: line.order_line_id,
                    committed_pcs: line.committed_pcs, cancelled_pcs: line.cancelled_pcs, reflected_pcs: line.committed_pcs - line.cancelled_pcs - line.outstanding_pcs })) } : null,
                after: { ...eventState, disposition, evidence_date: disposition === 'represented_before_cutover' ? evidenceDate : null,
                    order_line_ids: disposed.map((line) => line.order_line_id),
                    lines: disposed.map((line) => ({ order_line_id: line.order_line_id, pcs: line.pcs, resolution_code: line.resolution_code,
                        norm_slab_id: line.norm_slab_id, scope_id: line.scope_id, commitment_id: line.commitment_id,
                        ...(line.records === 'retired_commitment' ? { retired_pcs: line.outstanding_pcs } : {}) })) } });
        }
        await writeStockOrderEventTx(client, { event: 'legacy_order_commitments_reviewed', actor, orderId: order.id, reason,
            after: { ...eventState, evidence_date: evidenceDate, summary, lines: recorded } });
        await client.query('COMMIT');
        return { dry_run: false, ...review, lines: recorded };
    } catch(error) { await client.query('ROLLBACK').catch(() => {}); throw schemaError(error); }
    finally { client.release(); }
};

/** Reviewed vendor product → canonical norm product mapping. A catalog
 * product must match the norm product's category and carry a positive
 * measurement for its basis; the response shows which slab it resolves to. */
export const reviewVendorNormMapping = async (input, actor) => {
    assertReviewer(actor);
    const vendorId = numericId(input.vendor_id, 'Vendor ID');
    const normProductId = numericId(input.norm_product_id, 'Norm product ID');
    const productId = input.vendor_product_id == null ? null : numericId(input.vendor_product_id, 'Vendor product ID');
    const code = productId ? null : String(input.replacement_product_code ?? '').trim();
    if (!productId && !code) throw capacityFailure('PRODUCT_MAPPING_KEY_REQUIRED', 'Select a catalog product or an exact replacement vendor product code.', {}, 422);
    const reason = note(input.reason);
    const client = await pool.connect();
    try {
        await client.query('BEGIN'); await lockCapacityTx(client);
        let vendorProduct = null;
        if (productId) {
            const product = await client.query('SELECT id,master_category,net_weight,diamond_carat FROM vendors.products WHERE id=$1 AND vendor_id=$2 FOR SHARE', [productId, vendorId]);
            if (!product.rowCount) throw capacityFailure('VENDOR_PRODUCT_NOT_FOUND', 'This catalog product does not belong to the vendor.', {}, 404);
            vendorProduct = product.rows[0];
        }
        const product = await client.query(`SELECT id,main_category FROM inventory.stock_norm_products WHERE id=$1 AND is_active=TRUE AND COALESCE(norm_type,'product')='product'`, [normProductId]);
        if (!product.rowCount) throw capacityFailure('NORM_PRODUCT_INELIGIBLE', 'Select an active PCS norm product.');
        let slabResolution = null;
        if (vendorProduct) {
            const normCategory = category(product.rows[0].main_category);
            if (!normCategory || category(vendorProduct.master_category) !== normCategory) {
                throw capacityFailure('PRODUCT_CATEGORY_MISMATCH', 'The vendor product category does not match the selected norm product.',
                    { vendor_product_id: productId, product_category: vendorProduct.master_category ?? null, norm_category: product.rows[0].main_category ?? null });
            }
            const basis = measurementBasis(normCategory);
            const raw = basis === 'diamond_carat' ? vendorProduct.diamond_carat : vendorProduct.net_weight;
            if (raw == null || raw === '' || !Number.isFinite(Number(raw)) || Number(raw) <= 0) {
                throw capacityFailure('MEASUREMENT_UNAVAILABLE', `The vendor product has no positive ${basis === 'diamond_carat' ? 'diamond carat' : 'net weight in grams'} measurement.`,
                    { vendor_product_id: productId, measurement_basis: basis });
            }
            const slabs = await client.query('SELECT id,product_id,min_weight,max_weight FROM inventory.stock_norm_slabs WHERE product_id=$1 ORDER BY min_weight,id', [normProductId]);
            const resolution = resolveSlab(slabs.rows, Number(raw));
            slabResolution = resolution.slab ? { slab_id: resolution.slab_id } : { code: resolution.code, slab_ids: resolution.slab_ids };
        }
        const prior = await client.query(`SELECT * FROM inventory.vendor_product_norm_mappings
            WHERE vendor_id=$1 AND vendor_product_id IS NOT DISTINCT FROM $2::int AND replacement_product_code IS NOT DISTINCT FROM $3::text FOR UPDATE`, [vendorId, productId, code]);
        if (prior.rowCount) {
            const outstanding = await client.query(`SELECT EXISTS (SELECT 1 FROM inventory.order_commitments WHERE mapping_id=$1 AND committed_pcs>cancelled_pcs+reflected_pcs) AS present`, [prior.rows[0].id]);
            if (outstanding.rows[0]?.present && Number(prior.rows[0].norm_product_id) !== normProductId) throw capacityFailure('COMMITMENT_MAPPING_REVIEW', 'Resolve outstanding obligations before remapping this product.');
        }
        const result = prior.rowCount
            ? await client.query(`UPDATE inventory.vendor_product_norm_mappings SET norm_product_id=$2,is_active=TRUE,reviewed_by_type=$3,reviewed_by_id=$4,review_reason=$5,reviewed_at=NOW() WHERE id=$1 RETURNING *`, [prior.rows[0].id, normProductId, actor.account_type, actor.sub, reason])
            : await client.query(`INSERT INTO inventory.vendor_product_norm_mappings (vendor_id,vendor_product_id,replacement_product_code,norm_product_id,reviewed_by_type,reviewed_by_id,review_reason) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [vendorId, productId, code, normProductId, actor.account_type, actor.sub, reason]);
        await writeStockOrderEventTx(client, { event: 'vendor_norm_mapping_reviewed', actor, reason, before: prior.rows[0] || null, after: { ...result.rows[0], slab_resolution: slabResolution } });
        await client.query('COMMIT');
        return { ...result.rows[0], slab_resolution: slabResolution };
    } catch (error) { await client.query('ROLLBACK'); throw schemaError(error); }
    finally { client.release(); }
};

/* Owner decision 4-Oct-2026 (OWNER_DECISIONS batch 24): a design sent from
   What Is Sold carries only the vendor's product code, and no screen maps such
   a code to a norm product. Its mapping is made by name, the rule of the
   24-Sep bulk review of catalogue products: the active PCS norm product whose
   name is the piece's product name, in the piece's category (the lowest id if
   two share both). A code that already has a mapping row, active or retired,
   is left as it is; a name that matches no norm product stays unmapped. The
   mapping is recorded as reviewed by the person sending, with
   AUTO_MAPPING_REASON. Since batch 25 (same day) a What Is Sold order is not
   limited by the norm, so only the What Is Sold preview runs this, to show a
   piece's norm figures; it rolls the mapping back with everything else, and
   a send writes no mapping. */
export const AUTO_MAPPING_REASON = 'Auto review: the sold design name matches the norm product (What Is Sold).';

/** groups: [{ vendorId, lines: [{ vendorProductCode, productName, category }] }]
 * (the replacement lines What Is Sold builds). Returns the mapping rows it added. */
export const autoMapReplacementCodesTx = async (client, groups, actor) => {
    const reviewerId = Number(actor?.sub);
    if (!Number.isSafeInteger(reviewerId) || reviewerId <= 0 || !actor?.account_type) return [];
    const wanted = new Map();
    for (const group of Array.isArray(groups) ? groups : []) {
        const vendorId = Number(group?.vendorId);
        if (!Number.isSafeInteger(vendorId) || vendorId <= 0) continue;
        for (const line of Array.isArray(group?.lines) ? group.lines : []) {
            const code = String(line?.vendorProductCode ?? '').trim();
            const name = String(line?.productName ?? '').trim().toUpperCase();
            const lineCategory = category(line?.category);
            if (!code || !name || !lineCategory) continue;
            const key = `${vendorId}\u001f${code}`;
            if (!wanted.has(key)) wanted.set(key, { vendorId, code, name, category: lineCategory });
        }
    }
    if (!wanted.size) return [];
    const entries = [...wanted.values()];
    const { rows: existing } = await client.query(`SELECT vendor_id,replacement_product_code FROM inventory.vendor_product_norm_mappings
        WHERE vendor_product_id IS NULL AND vendor_id=ANY($1::int[]) AND replacement_product_code=ANY($2::text[])`,
    [unique(entries.map((entry) => entry.vendorId)), unique(entries.map((entry) => entry.code))]);
    const mapped = new Set(existing.map((row) => `${Number(row.vendor_id)}\u001f${row.replacement_product_code}`));
    const missing = entries.filter((entry) => !mapped.has(`${entry.vendorId}\u001f${entry.code}`));
    if (!missing.length) return [];
    const { rows: normProducts } = await client.query(`SELECT id,name,main_category FROM inventory.stock_norm_products
        WHERE is_active=TRUE AND COALESCE(norm_type,'product')='product' AND UPPER(BTRIM(name))=ANY($1::text[])
        ORDER BY id`, [unique(missing.map((entry) => entry.name))]);
    const added = [];
    for (const entry of missing) {
        const product = normProducts.find((row) => String(row.name).trim().toUpperCase() === entry.name && category(row.main_category) === entry.category);
        if (!product) continue;
        const { rows } = await client.query(`INSERT INTO inventory.vendor_product_norm_mappings
                (vendor_id,vendor_product_id,replacement_product_code,norm_product_id,reviewed_by_type,reviewed_by_id,review_reason)
            VALUES ($1,NULL,$2,$3,$4,$5,$6)
            ON CONFLICT (vendor_id,replacement_product_code) WHERE vendor_product_id IS NULL DO NOTHING
            RETURNING *`, [entry.vendorId, entry.code, Number(product.id), actor.account_type, reviewerId, AUTO_MAPPING_REASON]);
        if (!rows[0]) continue;
        await writeStockOrderEventTx(client, { event: 'vendor_norm_mapping_reviewed', actor, reason: AUTO_MAPPING_REASON, before: null, after: rows[0] });
        added.push(rows[0]);
    }
    return added;
};

/* The reviewed stock basis (OQ-09), checked before any connection: stock_basis
   'on_hand_all_tags' (the default) takes no filter; 'eligible_tags' needs
   stock_eligibility_column and a non-empty stock_eligible_values list. A
   column without an explicit basis means 'eligible_tags'. Values are trimmed
   and de-duplicated by identity (case and surrounding spaces ignored). A
   request naming none of the three fields is `inherit`: a re-review keeps the
   scope's reviewed basis (inheritedStockBasis), a first review takes the owner
   default, so re-reviewing from a screen without basis controls never drops a
   reviewed filter. */
const stockBasisRequest = (input) => {
    const requested = blankInput(input.stock_basis) ? null : String(input.stock_basis).trim();
    if (requested != null && !STOCK_BASES.includes(requested)) {
        throw capacityFailure('STOCK_BASIS_INVALID', 'Choose all on-hand tags, or an explicit eligibility filter, as the stock basis.', { allowed: [...STOCK_BASES], received: requested }, 422);
    }
    const column = blankInput(input.stock_eligibility_column) ? null : String(input.stock_eligibility_column);
    const rawValues = input.stock_eligible_values;
    if (requested == null && column == null && rawValues == null) return { basis: DEFAULT_STOCK_BASIS, column: null, values: null, inherit: true };
    const basis = requested ?? (column != null ? 'eligible_tags' : DEFAULT_STOCK_BASIS);
    if (basis === DEFAULT_STOCK_BASIS) {
        if (column != null || (Array.isArray(rawValues) ? rawValues.length > 0 : rawValues != null)) {
            throw capacityFailure('STOCK_BASIS_INVALID', 'All on-hand tags counts every tag, so it takes no eligibility column or values.', { stock_basis: basis }, 422);
        }
        return { basis, column: null, values: null };
    }
    if (column == null) throw capacityFailure('STOCK_ELIGIBILITY_COLUMN_REQUIRED', 'Name the stock source column that decides which tags are norm-eligible.', { stock_basis: basis }, 422);
    if (!Array.isArray(rawValues)) throw capacityFailure('STOCK_ELIGIBLE_VALUES_REQUIRED', 'List the eligible values of the stock source column.', { column }, 422);
    const values = [], seen = new Set();
    for (const raw of rawValues) {
        const text = typeof raw === 'string' || (typeof raw === 'number' && Number.isFinite(raw)) ? String(raw).trim() : '';
        if (!text || text.length > 200) throw capacityFailure('STOCK_ELIGIBLE_VALUES_INVALID', 'Each eligible value must be text of 1 to 200 characters.', { column }, 422);
        if (seen.has(sourceProductKey(text))) continue;
        seen.add(sourceProductKey(text));
        values.push(text);
    }
    if (!values.length) throw capacityFailure('STOCK_ELIGIBLE_VALUES_REQUIRED', 'List the eligible values of the stock source column.', { column }, 422);
    if (values.length > MAX_ELIGIBLE_VALUES) throw capacityFailure('STOCK_ELIGIBLE_VALUES_INVALID', `List at most ${MAX_ELIGIBLE_VALUES} eligible values.`, { column, values: values.length }, 422);
    return { basis, column, values };
};

/* Eligibility is a stock source (SP) column: never a snapshot helper or
   bookkeeping column, the product or the measurement column under review. */
const assertEligibilityColumn = (column, validColumns, input) => {
    if (column != null && (!validColumns.has(column) || column.startsWith('_') || SNAPSHOT_SYSTEM_COLUMNS.has(column)
        || [input.stock_product_column, input.stock_measurement_column].includes(column))) {
        throw capacityFailure('STOCK_ELIGIBILITY_COLUMN_INVALID', 'Select an existing stock source column, other than the product and measurement columns, to decide eligibility.',
            { column }, 422);
    }
};

/* The basis a re-review that names none keeps: the prior scope's reviewed one,
   checked again against this review's columns. A stored basis that cannot be
   applied is never carried over: the reviewer chooses one explicitly. */
const inheritedStockBasis = (prior, validColumns, input) => {
    let eligibility;
    try { eligibility = scopeStockEligibility(prior); }
    catch (error) {
        if (error?.code !== 'STOCK_BASIS_INVALID') throw error;
        throw capacityFailure('STOCK_BASIS_INVALID', 'This scope’s stored stock basis cannot be applied. Choose all on-hand tags, or an explicit eligibility filter, in this review.',
            { scope_id: Number(prior.id), stock_basis: prior.stock_basis == null ? null : String(prior.stock_basis) }, 422);
    }
    if (!eligibility) return { basis: DEFAULT_STOCK_BASIS, column: null, values: null, inherited: true };
    assertEligibilityColumn(eligibility.column, validColumns, input);
    return { basis: 'eligible_tags', column: eligibility.column, values: stockBasisOf(prior).eligible_values, inherited: true };
};

/** POST /capacity/scopes/review. Binds a showroom's norm slab to its stock
 * source bucket: canonical category, source product, the canonical NW or Carat
 * measurement column, and the stock basis (OQ-09; all on-hand tags unless an
 * explicit eligibility filter is reviewed). The scope is re-stamped from
 * today's certified snapshot under that basis. */
export const reviewCapacityScope = async (input, actor) => {
    assertReviewer(actor);
    const reason = note(input.reason);
    const slabId = numericId(input.norm_slab_id, 'Norm slab ID');
    const requestedBasis = stockBasisRequest(input);
    const client = await pool.connect();
    try {
        await client.query('BEGIN'); await lockCapacityTx(client);
        const branch = await branchForOrderTx(client, input.branch_id, actor, true);
        const { rows } = await client.query(`SELECT s.*,p.main_category,MAX(s.max_weight) OVER (PARTITION BY s.product_id) AS top_weight
            FROM inventory.stock_norm_slabs s JOIN inventory.stock_norm_products p ON p.id=s.product_id
            WHERE s.product_id=(SELECT product_id FROM inventory.stock_norm_slabs WHERE id=$1) AND p.is_active=TRUE AND COALESCE(p.norm_type,'product')='product'`, [slabId]);
        const slab = rows.find((row) => Number(row.id) === slabId);
        if (!slab) throw capacityFailure('NORM_MISSING', 'Norm slab was not found.');
        const basis = measurementBasis(slab.main_category);
        if (input.measurement_basis !== basis) throw capacityFailure('MEASUREMENT_BASIS_MISMATCH', 'The reviewed stock unit must match the norm product.', { expected: basis, received: input.measurement_basis ?? null });
        // Net vs gross and grams vs carats are never guessed: each basis reads its one canonical column.
        const expectedColumn = CANONICAL_MEASUREMENT_COLUMNS[basis];
        if (input.stock_measurement_column !== expectedColumn) {
            throw capacityFailure('MEASUREMENT_COLUMN_BASIS_MISMATCH', `${basis === 'diamond_carat' ? 'Diamond carat' : 'Net weight'} norms must read the ${expectedColumn} stock column.`,
                { expected: expectedColumn, received: input.stock_measurement_column ?? null }, 422);
        }
        const columns = await client.query(`SELECT column_name FROM information_schema.columns WHERE table_schema='inventory' AND table_name='stock_snapshots'`);
        const validColumns = new Set(columns.rows.map((row) => row.column_name));
        if (![input.stock_product_column,input.stock_measurement_column].every((name) => validColumns.has(name))) throw capacityFailure('STOCK_SOURCE_MAPPING_INVALID', 'Select existing stock-source product and measurement columns.');
        assertEligibilityColumn(requestedBasis.column, validColumns, input);
        const sourceProduct = String(input.stock_product_value ?? '').trim();
        const sourceCategory = String(input.stock_category_value ?? '').trim();
        if (!sourceProduct || !sourceCategory) throw capacityFailure('STOCK_SOURCE_MAPPING_INVALID', 'Exact source product and category values are required.');
        if(!category(sourceCategory)||category(sourceCategory)!==category(slab.main_category)||sourceCategory!==category(sourceCategory)) throw capacityFailure('STOCK_CATEGORY_MISMATCH','The stock category must be the canonical category of the norm product.');
        const peers=await client.query(`SELECT s.* FROM inventory.order_capacity_scopes s WHERE s.branch_id=$1 AND s.norm_slab_id<>$2
            AND (s.state='active' OR EXISTS (SELECT 1 FROM inventory.order_commitments c WHERE c.scope_id=s.id AND c.committed_pcs>c.cancelled_pcs+c.reflected_pcs)) ORDER BY s.id FOR UPDATE`,[branch.id,slabId]);
        assertSourceScopePeers({branch_id:branch.id,norm_product_id:slab.product_id,stock_category_value:sourceCategory,stock_product_column:input.stock_product_column,stock_measurement_column:input.stock_measurement_column,stock_product_value:sourceProduct,min_weight:slab.min_weight,max_weight:slab.max_weight,upper_inclusive:Number(slab.max_weight)===Number(slab.top_weight)},peers.rows);
        const prior = await client.query('SELECT * FROM inventory.order_capacity_scopes WHERE branch_id=$1 AND norm_slab_id=$2 FOR UPDATE', [branch.id, slabId]);
        // A re-review that names no basis keeps the reviewed one (OQ-09): a filter is dropped only explicitly.
        const stockBasis = requestedBasis.inherit && prior.rowCount ? inheritedStockBasis(prior.rows[0], validColumns, input) : requestedBasis;
        const isTop = Number(slab.max_weight) === Number(slab.top_weight);
        // Re-reviewing a scope that holds commitments (for example after a slab change)
        // keeps its source bucket and every commitment in this slab; baselines follow the new interval.
        const rebased = prior.rowCount ? await rebaseScopeCommitmentsTx(client, {
            prior: prior.rows[0], branchId: branch.id, slabs: rows, slabId, basis, acknowledge: input.acknowledge_baseline_loss === true,
            next: { ...prior.rows[0], norm_product_id: slab.product_id, measurement_basis: basis, min_weight: slab.min_weight, max_weight: slab.max_weight, upper_inclusive: isTop,
                stock_product_column: input.stock_product_column, stock_product_value: sourceProduct, stock_measurement_column: input.stock_measurement_column, stock_category_value: sourceCategory },
        }) : [];
        const result = await client.query(`INSERT INTO inventory.order_capacity_scopes
            (branch_id,norm_product_id,norm_slab_id,measurement_basis,min_weight,max_weight,upper_inclusive,
             stock_product_column,stock_product_value,stock_measurement_column,stock_category_value,reviewed_by_type,reviewed_by_id,review_reason,
             stock_basis,stock_eligibility_column,stock_eligible_values)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::text[])
            ON CONFLICT (branch_id,norm_slab_id) DO UPDATE SET norm_product_id=EXCLUDED.norm_product_id,
            measurement_basis=EXCLUDED.measurement_basis,min_weight=EXCLUDED.min_weight,max_weight=EXCLUDED.max_weight,
            upper_inclusive=EXCLUDED.upper_inclusive,stock_product_column=EXCLUDED.stock_product_column,stock_product_value=EXCLUDED.stock_product_value,
            stock_measurement_column=EXCLUDED.stock_measurement_column,stock_category_value=EXCLUDED.stock_category_value,
            stock_basis=EXCLUDED.stock_basis,stock_eligibility_column=EXCLUDED.stock_eligibility_column,stock_eligible_values=EXCLUDED.stock_eligible_values,
            reviewed_by_type=EXCLUDED.reviewed_by_type,reviewed_by_id=EXCLUDED.reviewed_by_id,review_reason=EXCLUDED.review_reason,
            reviewed_at=NOW(),state='active',stock_state='unavailable',updated_at=NOW() RETURNING *`,
        [branch.id,slab.product_id,slabId,basis,slab.min_weight,slab.max_weight,isTop,
            input.stock_product_column,sourceProduct,input.stock_measurement_column,sourceCategory,actor.account_type,actor.sub,reason,
            stockBasis.basis,stockBasis.column,stockBasis.values]);
        await writeCommitmentBaselinesTx(client, rebased);
        await writeStockOrderEventTx(client, { event: 'capacity_scope_reviewed', actor, scopeId: result.rows[0].id, reason,
            before: prior.rowCount ? { ...prior.rows[0], ...(rebased.length ? { commitments: rebased.map((line) => commitmentAuditState(line, false)) } : {}) } : null,
            after: { ...result.rows[0], ...(stockBasis.inherited ? { stock_basis_kept: true } : {}),
                ...(rebased.length ? { commitments: rebased.map((line) => commitmentAuditState(line, true)),
                acknowledge_baseline_loss: rebased.some((line) => line.baseline_mode === 'unavailable') } : {}) } });
        // Spellings of the reviewed source product in the branch's latest snapshot, so the
        // reviewer sees every variant that now counts toward this scope, and how many of
        // its pieces the reviewed stock basis counts (every one for all on-hand tags).
        const productColumn = quote(input.stock_product_column);
        const eligibility = stockBasis.column == null ? null : { column: stockBasis.column, values: stockBasis.values.map(sourceProductKey) };
        const variants = await client.query(`SELECT ss.${productColumn}::text AS value,COUNT(*)::int AS pcs,
                ${eligibility ? `COUNT(*) FILTER (WHERE ${eligibilityPredicateSql('ss', eligibility, '$4')})` : 'COUNT(*)'}::int AS eligible_pcs,ss.snapshot_date::text AS snapshot_date
            FROM inventory.stock_snapshots ss
            WHERE ss._branch_id=$1 AND ss._main_category=$2 AND UPPER(BTRIM(ss.${productColumn}::text))=UPPER(BTRIM($3::text))
              AND ss.snapshot_date=(SELECT MAX(latest.snapshot_date) FROM inventory.stock_snapshots latest WHERE latest._branch_id=$1)
            GROUP BY ss.${productColumn}::text,ss.snapshot_date ORDER BY pcs DESC,value`, [branch.id, sourceCategory, sourceProduct, ...(eligibility ? [eligibility.values] : [])]);
        const { scope: republished, ...republish } = await republishScopeFromCertifiedSnapshotTx(client, { scopeId: result.rows[0].id, actor, reason });
        await client.query('COMMIT');
        return { ...(republished || result.rows[0]), source_variants: variants.rows, republish };
    } catch (error) { await client.query('ROLLBACK'); throw schemaError(error); }
    finally { client.release(); }
};

/* Invalid measurements and in-interval pieces of one reviewed scope in one
   persisted branch snapshot, under the scope's stock basis (OQ-09): with an
   eligibility filter only matching tags are measured or counted, so an
   ineligible unmeasured tag never makes S incomplete. Columns must already be
   verified to exist (scopeColumnsAvailable). */
const measureScopeStockTx = async (client, scope, branchId, date) => {
    const eligibility = scopeStockEligibility(scope);
    const measure = `NULLIF(BTRIM(ss.${quote(scope.stock_measurement_column)}::text),'')`;
    const result = await client.query(`SELECT COUNT(*) FILTER (WHERE measurement IS NULL OR measurement !~ ${MEASUREMENT_PATTERN})::int AS invalid,
        COUNT(*) FILTER (WHERE CASE WHEN measurement ~ ${MEASUREMENT_PATTERN} THEN ${slabContainsSql('measurement::numeric', SCOPE_BOUNDS, '$7::boolean')} ELSE FALSE END)::int AS pcs
        FROM (SELECT ${measure} AS measurement FROM inventory.stock_snapshots ss
            WHERE ss._branch_id=$1 AND ss.snapshot_date=$2::date AND ${sourceProductMatchSql('ss', scope.stock_product_column, '$3')} AND ss._main_category=$4${eligibilitySql('ss', eligibility, '$8')}) stock`,
    [branchId, date, scope.stock_product_value, scope.stock_category_value, scope.min_weight, scope.max_weight, scope.upper_inclusive,
        ...(eligibility ? [eligibility.values] : [])]);
    return { invalid: Number(result.rows[0].invalid), pcs: Number(result.rows[0].pcs) };
};

const stockSnapshotColumnsTx = async (client) => {
    const columns = await client.query(`SELECT column_name FROM information_schema.columns WHERE table_schema='inventory' AND table_name='stock_snapshots'`);
    return new Set(columns.rows.map((row) => row.column_name));
};

/* Every stock source column a scope reads exists: product, measurement and,
   with an eligibility filter, the eligibility column. */
const scopeColumnsAvailable = (scope, columns) => {
    const eligibility = scopeStockEligibility(scope);
    return [scope.stock_product_column, scope.stock_measurement_column, ...(eligibility ? [eligibility.column] : [])].every((name) => columns.has(name));
};

/** Restamp one reviewed scope from today's certified branch snapshot, with no
 * new import: after a scope review, or after a receipt reversal invalidated
 * the scope. The caller holds the capacity gate. Stock is stamped only when
 * today's persisted rows still match the branch's complete source proof;
 * otherwise nothing changes (an unmeasured tag marks the scope incomplete)
 * and the reason code is returned. */
export const republishScopeFromCertifiedSnapshotTx = async (client, { scopeId, actor = null, reason = null, now = new Date() }) => {
    const id = numericId(scopeId, 'Scope ID');
    const found = await client.query('SELECT * FROM inventory.order_capacity_scopes WHERE id=$1 FOR UPDATE', [id]);
    if (!found.rowCount) throw capacityFailure('CAPACITY_SCOPE_NOT_FOUND', 'Capacity scope not found.', { scope_id: id }, 404);
    const scope = found.rows[0];
    const date = businessDay(now);
    const skipped = (code, extra = {}) => ({ republished: false, code, scope_id: id, snapshot_date: date, ...extra });
    if (scope.state !== 'active') return skipped('CAPACITY_SCOPE_INACTIVE');
    // ROSTER read: production core.v_active_branches has no is_active filter.
    const roster = await client.query('SELECT id,code,name,active_since FROM core.v_active_branches WHERE id=$1 AND is_active=TRUE', [scope.branch_id]);
    if (!roster.rowCount) return skipped('BRANCH_UNMAPPED');
    const branchId = Number(roster.rows[0].id);
    const proof = await readStockSnapshotProofTx(client, { date, roster: [{ ...roster.rows[0], id: branchId }], now });
    const certified = proof.coverage.branches.find((branch) => branch.branchId === branchId);
    if (!certified?.complete) return skipped('STOCK_PROOF_INCOMPLETE', { proof_state: certified?.state ?? 'missing' });
    const event = proof.events.rows.find((row) => Number(row.after_state?.branch_id) === branchId);
    const asOf = new Date(event.after_state.as_of), validUntil = new Date(event.after_state.valid_until);
    if (scope.stock_as_of && new Date(scope.stock_as_of).getTime() > asOf.getTime()) return skipped('SOURCE_VERSION_OUT_OF_ORDER');
    const columns = await stockSnapshotColumnsTx(client);
    let available;
    try { available = scopeColumnsAvailable(scope, columns); }
    catch (error) { if (error?.code !== 'STOCK_BASIS_INVALID') throw error; return skipped('STOCK_BASIS_INVALID'); }
    if (!available) return skipped('STOCK_SOURCE_MAPPING_INVALID');
    const measured = await measureScopeStockTx(client, scope, branchId, date);
    if (measured.invalid) {
        await client.query(`UPDATE inventory.order_capacity_scopes SET stock_state='incomplete',updated_at=NOW() WHERE id=$1`, [id]);
        return skipped('STOCK_MEASUREMENT_INVALID', { invalid_pcs: measured.invalid });
    }
    const fact = proof.facts.rows.find((row) => Number(row.branch_id) === branchId);
    const fingerprint = fact?.fingerprint ?? EMPTY_STOCK_FINGERPRINT;
    const sourceReference = String(event.reason);
    const updated = await client.query(`UPDATE inventory.order_capacity_scopes SET stock_state='complete',stock_pcs=$2,stock_snapshot_date=$3::date,
        stock_as_of=$4,stock_valid_until=$5,stock_source_reference=$6,stock_snapshot_fingerprint=$7,updated_at=NOW() WHERE id=$1 RETURNING *`,
    [id, measured.pcs, date, asOf, validUntil, sourceReference, fingerprint]);
    const after = { branch_id: branchId, snapshot_date: date, stock_pcs: measured.pcs, stock_basis: stockBasisOf(scope).basis, as_of: asOf.toISOString(), valid_until: validUntil.toISOString(),
        source_reference: sourceReference, fingerprint, fingerprint_version: STOCK_FINGERPRINT_VERSION };
    await writeStockOrderEventTx(client, { event: 'capacity_scope_republished', actor, scopeId: id, reason,
        before: { stock_state: scope.stock_state, stock_pcs: scope.stock_pcs, stock_as_of: scope.stock_as_of, stock_source_reference: scope.stock_source_reference }, after });
    return { republished: true, code: null, scope_id: id, ...after, scope: updated.rows[0] };
};

/** Trusted source-adapter hook, deliberately NOT an HTTP route or a manual
 * numeric stock override. The adapter must supply actual completeness, an
 * immutable source reference, expected distinct tags and an explicit freshness
 * deadline. Current legacy SP adapter has no such proof and does not call this.
 * Confirmed zero is accepted only from this explicit complete-source contract.
 *
 * Every reviewed scope is evaluated. A scope whose source rows include an
 * unmeasured tag becomes stock_state='incomplete' and is listed in
 * scope_failures; measured scopes still publish. Weight/carat totals for the
 * branch are then not complete, so the branch proof is withheld: the event is
 * capacity_stock_source_unverified with reason STOCK_MEASUREMENT_INVALID and
 * `published:false` is returned. Every other proof failure throws a
 * capacityFailure, which callers isolate per branch. */
export const publishCapacitySnapshotTx = async (client, evidence) => {
    await lockCapacityTx(client);
    const branchId = numericId(evidence.branch_id, 'Branch ID');
    const date = String(evidence.snapshot_date || '');
    const asOf = new Date(evidence.as_of);
    const validUntil = new Date(evidence.valid_until);
    if (evidence.complete !== true || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !evidence.source_reference
        || !Number.isFinite(asOf.getTime()) || !Number.isFinite(validUntil.getTime()) || asOf > new Date() || validUntil <= asOf
        || date !== businessDay(asOf)) {
        throw capacityFailure('SOURCE_EVIDENCE_REQUIRED', 'Complete source identity, timestamps and freshness policy are required.');
    }
    const expected = nonnegativePcs(evidence.expected_distinct_tags, 'Expected source tags');
    // ROSTER read: production core.v_active_branches has no is_active filter.
    const roster=await client.query('SELECT id,active_since::text FROM core.v_active_branches WHERE id=$1 AND is_active=TRUE',[branchId]);
    if(!roster.rowCount||!roster.rows[0].active_since||date<day(roster.rows[0].active_since)) throw capacityFailure('BRANCH_NOT_TRADING','Stock proof must belong to an active trading branch.');
    // v2 is written. v1 is read only to recognise unchanged content that an
    // earlier (pre-v2) publication or scope already identified.
    const counts = await client.query(`SELECT COUNT(*)::int AS rows,COUNT(DISTINCT _tag_id)::int AS tags,
        ${stockContentFingerprintSql('ss')} AS fingerprint,
        ${legacyStockFingerprintSql('ss')} AS legacy_fingerprint
        FROM inventory.stock_snapshots ss WHERE _branch_id=$1 AND snapshot_date=$2::date`, [branchId,date]);
    const fingerprint = counts.rows[0].fingerprint, legacyFingerprint = counts.rows[0].legacy_fingerprint;
    if (Number(counts.rows[0].tags) !== expected || Number(counts.rows[0].rows) !== expected) throw capacityFailure('SNAPSHOT_INCOMPLETE', 'Persisted stock does not match the complete source tag count.');
    // Stock reports also consume source proof before any norm scope has been
    // reviewed. Keep branch publication chronology independent of scope count.
    const previousPublication = await client.query(`SELECT reason,after_state FROM audit.stock_order_events
        WHERE event_type='capacity_stock_source_published' AND after_state->>'branch_id'=$1
        AND after_state->>'snapshot_date'=$2 ORDER BY id DESC LIMIT 1`,[String(branchId),date]);
    const previous = previousPublication.rows[0];
    if (previous?.after_state?.as_of && new Date(previous.after_state.as_of)>asOf) throw capacityFailure('SOURCE_VERSION_OUT_OF_ORDER','An older source version cannot replace newer stock proof.');
    const previousContent = previous && isLegacyStockProof(previous.after_state) ? legacyFingerprint : fingerprint;
    if (previous?.after_state?.fingerprint && previous.after_state.fingerprint!==previousContent
        && (previous.reason===String(evidence.source_reference)||new Date(previous.after_state.as_of).getTime()===asOf.getTime())) {
        throw capacityFailure('SOURCE_VERSION_CONFLICT','This stock source reference or watermark identifies different snapshot content.');
    }
    const { rows: scopes } = await client.query(`SELECT * FROM inventory.order_capacity_scopes WHERE branch_id=$1 AND state='active' ORDER BY id FOR UPDATE`, [branchId]);
    const columnSet = await stockSnapshotColumnsTx(client);
    const scopeFailures = [];
    for (const scope of scopes) {
        assertSourceScopePeers(scope,scopes);
        if(scope.stock_as_of&&new Date(scope.stock_as_of)>asOf) throw capacityFailure('SOURCE_VERSION_OUT_OF_ORDER','An older source version cannot replace newer stock proof.');
        // A scope stamped before v2 holds a v1 fingerprint; either expression identifies unchanged content.
        if(scope.stock_snapshot_fingerprint&&![fingerprint,legacyFingerprint].includes(scope.stock_snapshot_fingerprint)
            && (scope.stock_source_reference===String(evidence.source_reference)||(scope.stock_as_of&&new Date(scope.stock_as_of).getTime()===asOf.getTime()))) throw capacityFailure('SOURCE_VERSION_CONFLICT','This stock source reference or watermark identifies different snapshot content.');
        // A stored stock basis that cannot be applied throws STOCK_BASIS_INVALID: S is never guessed.
        if (!scopeColumnsAvailable(scope, columnSet)) throw capacityFailure('STOCK_SOURCE_MAPPING_INVALID', 'A reviewed stock source column is unavailable.');
        const measured = await measureScopeStockTx(client, scope, branchId, date);
        if (measured.invalid) {
            // Only this scope loses capacity; its earlier stock figures stay but are no longer trusted.
            scopeFailures.push({ scope_id: Number(scope.id), norm_slab_id: scope.norm_slab_id == null ? null : Number(scope.norm_slab_id),
                code: 'STOCK_MEASUREMENT_INVALID', invalid_pcs: measured.invalid });
            await client.query(`UPDATE inventory.order_capacity_scopes SET stock_state='incomplete',updated_at=NOW() WHERE id=$1`, [scope.id]);
            continue;
        }
        await client.query(`UPDATE inventory.order_capacity_scopes SET stock_state='complete',stock_pcs=$2,stock_snapshot_date=$3::date,
            stock_as_of=$4,stock_valid_until=$5,stock_source_reference=$6,stock_snapshot_fingerprint=$7,updated_at=NOW() WHERE id=$1`,
        [scope.id,measured.pcs,date,asOf,validUntil,String(evidence.source_reference),fingerprint]);
    }
    const proof = { branch_id: branchId, snapshot_date: date, distinct_tags: expected, scope_count: scopes.length,
        as_of:asOf.toISOString(),valid_until:validUntil.toISOString(), fingerprint, fingerprint_version: STOCK_FINGERPRINT_VERSION,
        complete:evidence.complete,coverage_contract:evidence.coverage_contract || null,
        source_columns:{tag:evidence.tag_column || null,branch:evidence.branch_column || null,category:evidence.category_column || null},
        scope_failures: scopeFailures };
    if (!scopeFailures.length) {
        await writeStockOrderEventTx(client, { event: 'capacity_stock_source_published', reason: String(evidence.source_reference), after: proof });
    } else {
        await writeStockOrderEventTx(client, { event: 'capacity_stock_source_unverified', reason: 'STOCK_MEASUREMENT_INVALID',
            after: { ...proof, complete: false, code: 'STOCK_MEASUREMENT_INVALID', source_reference: String(evidence.source_reference) } });
    }
    return { scopes: scopes.length, distinct_tags: expected, published: !scopeFailures.length,
        fingerprint_version: STOCK_FINGERPRINT_VERSION, scope_failures: scopeFailures };
};

/* ─── Readiness, review queue, scope remap and capacity map (W4-03) ─────────
 * These read persisted proof only. Nothing here certifies stock, invents a
 * mapping or releases an obligation. Readiness, the review queue and the
 * capacity map are REPEATABLE READ READ ONLY snapshots with no gate and no row
 * locks. Remap is an explicit reviewer action: preview, then apply with the
 * unchanged fingerprint, under the capacity gate, audited. */

/* The shared operational page size (utils/pagination.js), never a literal. */
const REVIEW_PAGE_SIZE = PAGINATION_PAGE_SIZE;
const REVIEW_QUEUE_TYPES = Object.freeze(['products', 'scopes', 'legacy']);

const assertCapacityReviewer = (actor) => {
    principal(actor);
    if (!REVIEWERS.has(actor.role)) throw capacityFailure('CAPACITY_REVIEW_PERMISSION_REQUIRED', 'Only inventory or admin users can open capacity review.', {}, 403);
};

/** Runs `work` in one REPEATABLE READ READ ONLY snapshot on its own connection. */
const readOnlySnapshot = async (work) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw schemaError(error); }
    finally { client.release(); }
};

/* Fixed operational pagination (PAGINATION_PAGE_SIZE); a page past the end clamps to the last page. */
const reviewPaging = (total, requested) => {
    const pages = Math.ceil(total / REVIEW_PAGE_SIZE);
    const page = Math.min(requested, Math.max(1, pages));
    return { page, perPage: REVIEW_PAGE_SIZE, total, pages, offset: (page - 1) * REVIEW_PAGE_SIZE };
};
const paginationOf = ({ offset, ...pagination }) => pagination;
const numberOrNull = (value) => (value == null || value === '' ? null : Number(value));
const countsFor = (codes, rows, key) => {
    const counts = Object.fromEntries(codes.map((code) => [code, 0]));
    for (const row of rows) if (Object.hasOwn(counts, row.reason)) counts[row.reason] = Number(row[key]);
    return counts;
};

/* Readiness codes. A blocking code stops every order for the showroom; a
   warning blocks only the scopes it concerns. Each names its corrective action. */
export const READINESS_BLOCKING = Object.freeze({
    STOCK_COVERAGE_UNVERIFIED: {
        message: 'No stock fetch with rows is proven for this showroom today.',
        action: 'A stock fetch that returns this showroom’s rows gives interim completeness; the stock cron and auto-heal retry automatically. If rows were fetched, the heal queue names the reason, such as an unmapped category. A sunaar.stock.v1 manifest from the source owner gives verified completeness.',
    },
    STOCK_STALE: {
        message: 'Today’s certified stock proof has expired.',
        action: 'Fetch stock again from the certified source before ordering.',
    },
    CAPACITY_SCOPE_NOT_REVIEWED: {
        message: 'This showroom has no active reviewed stock scope.',
        action: 'Review the showroom’s norm slabs in the Scopes tab.',
    },
    CAPACITY_SCOPE_STOCK_UNPUBLISHED: {
        message: 'No reviewed scope holds a fresh certified stock figure.',
        action: 'Re-review a scope, or fetch certified stock again, so today’s proof reaches the reviewed scopes.',
    },
    PRODUCT_MAPPING_MISSING: {
        message: 'No vendor product has a reviewed norm mapping.',
        action: 'Review vendor product mappings in the Products tab.',
    },
});
export const READINESS_WARNINGS = Object.freeze({
    SCOPE_REVIEW_REQUIRED: { message: 'Some scopes need review after a norm slab change.', action: 'Review or remap them in the Scopes tab.' },
    NORM_MISSING: { message: 'Some reviewed scopes have no norm value.', action: 'Set the norm in norm management.' },
    NORM_SLABS_WITHOUT_SCOPE: { message: 'Some slabs with a positive norm have no reviewed scope.', action: 'Review them in the Scopes tab.' },
    LEGACY_COMMITMENTS_UNRECONCILED: { message: 'Existing orders have lines without commitments.', action: 'Reconcile them in the Legacy orders tab: commit each line as incoming, mark a completed order represented in stock, or mark a line with no pieces norm outside capacity.' },
    LEGACY_ORDER_BRANCH_UNATTRIBUTED: { message: 'Orders with no showroom block matching scopes in every showroom.', action: 'In the Legacy orders tab, attribute each of these orders to the showroom it was placed for, then reconcile its lines.' },
});
const readinessEntry = (catalog, code, details = {}) => ({ code, ...catalog[code], details });

/** GET /capacity/readiness — the Capacity Review screen's cross-showroom
 * view. Per trading showroom: today's certified source proof, scope review
 * and freshness counts, missing norms, unreconciled legacy orders and whether
 * ordering can proceed, with blocking codes. Registered or not-yet-open
 * showrooms are listed separately, never counted as ready or blocked. Nothing
 * is certified here.
 *
 * Capacity reviewers only (inventory, admin). A showroom role (branch_manager,
 * manager, floor_manager) is refused 403 CAPACITY_REVIEW_PERMISSION_REQUIRED
 * before any connection is taken: this is the review surface, and its figures
 * span every showroom. A showroom role asks getOrderingReadiness instead. */
export const getCapacityReadiness = async (actor, { now = new Date() } = {}) => {
    assertCapacityReviewer(actor);
    return readinessSnapshot(actor, { now, reviewer: true });
};

/** GET /capacity/readiness/mine — "can I order?" for the norm drawer and the
 * cart (W5-03). Every ordering role may ask. A capacity reviewer gets the same
 * full view as getCapacityReadiness; every other ordering role reads the same
 * facts for its OWN showrooms only (scope 'assigned_showrooms') and learns
 * neither the count of unattributed legacy orders nor that any exist, because
 * those orders sit outside every showroom it can see or act on. Refusals
 * (a vendor, an unknown role) happen before any connection. */
export const getOrderingReadiness = async (actor, { now = new Date() } = {}) => {
    const reviewer = REVIEWERS.has(actor?.role);
    if (reviewer) assertCapacityReviewer(actor); else principal(actor);
    return readinessSnapshot(actor, { now, reviewer });
};

/* Shared body of both readiness reads. Callers authorise first: a reviewer
   sees every roster showroom and the exact unattributed legacy-order count;
   anyone else only the showrooms in their own branch_ids. */
const readinessSnapshot = (actor, { now, reviewer }) => {
    const allowedBranchIds = reviewer ? null : new Set(actorBranches(actor));
    return readOnlySnapshot(async (client) => {
        const today = businessDay(now);
        // ROSTER read: readStockProofRosterTx adds is_active = TRUE (the production view has no filter).
        const roster = (await readStockProofRosterTx(client))
            .filter((branch) => !allowedBranchIds || allowedBranchIds.has(Number(branch.id)));
        const trading = roster.filter((branch) => branch.activeSince && branch.activeSince <= today);
        const notTrading = roster.filter((branch) => !trading.includes(branch)).map((branch) => ({
            branch_id: branch.id, code: branch.code, name: branch.name, active_since: branch.activeSince || null,
            state: branch.activeSince ? 'not_open' : 'not_trading',
        }));
        const ids = trading.map((branch) => branch.id);
        const proofs = new Map(ids.length
            ? (await readStockSnapshotProofTx(client, { date: today, roster: trading, now })).coverage.branches.map((branch) => [branch.branchId, branch])
            : []);
        // Every roster branch gets a row from unnest, so these counts are measured, never defaulted.
        const { rows: counted } = ids.length ? await client.query(`SELECT b.id AS branch_id,
            (SELECT COUNT(*)::int FROM inventory.order_capacity_scopes s WHERE s.branch_id=b.id) AS reviewed_scopes,
            (SELECT COUNT(*)::int FROM inventory.order_capacity_scopes s WHERE s.branch_id=b.id AND s.state='active') AS active_scopes,
            (SELECT COUNT(*)::int FROM inventory.order_capacity_scopes s WHERE s.branch_id=b.id AND s.state='review_required') AS review_required_scopes,
            (SELECT COUNT(*)::int FROM inventory.order_capacity_scopes s WHERE s.branch_id=b.id AND s.state='active'
                AND s.stock_state='complete' AND s.stock_valid_until>$2) AS fresh_complete_scopes,
            (SELECT COUNT(*)::int FROM inventory.order_capacity_scopes s
                LEFT JOIN inventory.stock_norm_values v ON v.slab_id=s.norm_slab_id AND v.branch_id=s.branch_id
              WHERE s.branch_id=b.id AND s.state='active' AND v.norm_pcs IS NULL) AS missing_norm_scopes,
            (SELECT COUNT(*)::int FROM inventory.stock_norm_values v
                JOIN inventory.stock_norm_slabs n ON n.id=v.slab_id JOIN inventory.stock_norm_products p ON p.id=n.product_id
              WHERE v.branch_id=b.id AND v.norm_pcs>0 AND p.is_active=TRUE AND COALESCE(p.norm_type,'product')='product'
                AND NOT EXISTS (SELECT 1 FROM inventory.order_capacity_scopes s WHERE s.branch_id=b.id AND s.norm_slab_id=v.slab_id)) AS unreviewed_norm_slabs,
            (SELECT COUNT(DISTINCT o.id)::int FROM vendors.orders o JOIN vendors.order_items oi ON oi.order_id=o.id
                LEFT JOIN inventory.order_commitments c ON c.order_line_id=oi.id
                ${attributionJoinSql('o')}
              WHERE COALESCE(o.branch_id,attr.branch_id)=b.id AND o.status<>ALL($3::text[]) AND c.id IS NULL
                AND NOT ${legacyLineDisposedSql('o.id', 'oi.id')}
                AND NOT ${warehouseBranchSql('COALESCE(o.branch_id,attr.branch_id)')} AND NOT ${replacementOrderSql('o')}) AS legacy_unreconciled_orders,
            (SELECT COALESCE(SUM(c.committed_pcs-c.cancelled_pcs-c.reflected_pcs),0)::int FROM inventory.order_commitments c
                JOIN inventory.order_capacity_scopes s ON s.id=c.scope_id WHERE s.branch_id=b.id) AS outstanding_commitment_pcs
            FROM unnest($1::int[]) AS b(id)`, [ids, now, TERMINAL]) : { rows: [] };
        const counts = new Map(counted.map((row) => [Number(row.branch_id), row]));
        /* Unattributed legacy orders (branch_id IS NULL, no reviewer attribution)
           belong to no showroom, and only a reviewer can attribute one. So the
           count is read only for reviewers: a branch manager must not have their
           own showroom reported commitments-incomplete — nor learn such orders
           exist — because of orders nothing in their scope can see or act on. */
        const globals = (await client.query(`SELECT
            (SELECT COUNT(*)::int FROM inventory.vendor_product_norm_mappings WHERE is_active=TRUE) AS active_mappings${reviewer ? `,
            (SELECT COUNT(DISTINCT o.id)::int FROM vendors.orders o JOIN vendors.order_items oi ON oi.order_id=o.id
                LEFT JOIN inventory.order_commitments c ON c.order_line_id=oi.id
                ${attributionJoinSql('o')}
              WHERE o.branch_id IS NULL AND attr.branch_id IS NULL AND o.status<>ALL($1::text[]) AND c.id IS NULL
                AND NOT ${legacyLineDisposedSql('o.id', 'oi.id')}) AS unattributed_legacy_orders` : ''}`,
        reviewer ? [TERMINAL] : [])).rows[0];
        /* ROSTER read: the sells flag of the same active roster rows (the view selects it). Only an
           explicit FALSE is a warehouse; a branch with no row or no value keeps every block. */
        const sellRows = ids.length
            ? (await client.query(`SELECT id,sells FROM core.v_active_branches WHERE is_active=TRUE AND id=ANY($1::int[])`, [ids])).rows
            : [];
        const sellsById = new Map(sellRows.map((row) => [Number(row.id), row.sells !== false]));
        const activeMappings = Number(globals.active_mappings);
        const unattributed = reviewer ? Number(globals.unattributed_legacy_orders) : 0;
        const branches = trading.map((branch) => {
            const proof = proofs.get(branch.id);
            const row = counts.get(branch.id);
            if (!proof || !row) throw new Error(`Readiness facts are missing for roster branch ${branch.id}.`);
            const figures = Object.fromEntries(['reviewed_scopes', 'active_scopes', 'review_required_scopes', 'fresh_complete_scopes', 'missing_norm_scopes',
                'unreviewed_norm_slabs', 'legacy_unreconciled_orders', 'outstanding_commitment_pcs'].map((key) => [key, Number(row[key])]));
            const warehouse = sellsById.get(branch.id) === false;
            const blocking = [];
            if (!warehouse && proof.state === 'stale') blocking.push(readinessEntry(READINESS_BLOCKING, 'STOCK_STALE', { proof_state: proof.state }));
            else if (!warehouse && !proof.complete) blocking.push(readinessEntry(READINESS_BLOCKING, 'STOCK_COVERAGE_UNVERIFIED', { proof_state: proof.state }));
            if (!warehouse && !figures.active_scopes) blocking.push(readinessEntry(READINESS_BLOCKING, 'CAPACITY_SCOPE_NOT_REVIEWED'));
            else if (!warehouse && !figures.fresh_complete_scopes) blocking.push(readinessEntry(READINESS_BLOCKING, 'CAPACITY_SCOPE_STOCK_UNPUBLISHED', { active_scopes: figures.active_scopes }));
            /* Owner rule (1-Oct-2026): a warehouse orders any quantity and the gate reads no
               mapping for it, so it has no PRODUCT_MAPPING_MISSING block and no scope, norm or
               legacy-order warning; its proof and figures stay as information. */
            if (!warehouse && !activeMappings) blocking.push(readinessEntry(READINESS_BLOCKING, 'PRODUCT_MAPPING_MISSING'));
            const warnings = [];
            if (!warehouse && figures.review_required_scopes) warnings.push(readinessEntry(READINESS_WARNINGS, 'SCOPE_REVIEW_REQUIRED', { scopes: figures.review_required_scopes }));
            if (!warehouse && figures.missing_norm_scopes) warnings.push(readinessEntry(READINESS_WARNINGS, 'NORM_MISSING', { scopes: figures.missing_norm_scopes }));
            if (!warehouse && figures.unreviewed_norm_slabs) warnings.push(readinessEntry(READINESS_WARNINGS, 'NORM_SLABS_WITHOUT_SCOPE', { slabs: figures.unreviewed_norm_slabs }));
            if (!warehouse && figures.legacy_unreconciled_orders) warnings.push(readinessEntry(READINESS_WARNINGS, 'LEGACY_COMMITMENTS_UNRECONCILED', { orders: figures.legacy_unreconciled_orders }));
            if (!warehouse && unattributed) warnings.push(readinessEntry(READINESS_WARNINGS, 'LEGACY_ORDER_BRANCH_UNATTRIBUTED', { orders: unattributed }));
            return {
                branch_id: branch.id, code: branch.code, name: branch.name, active_since: branch.activeSince,
                proof: { state: proof.state, complete: proof.complete, certification: proof.certification, pieces: proof.pieces, as_of: proof.asOf, valid_until: proof.validUntil },
                ...figures,
                // False when unreconciled orders make incoming commitments a lower bound; a warehouse has no bound.
                commitments_complete: warehouse || (figures.legacy_unreconciled_orders === 0 && unattributed === 0),
                ordering_enabled: blocking.length === 0,
                blocking, warnings,
                ...(warehouse ? WAREHOUSE_CAPACITY : {}),
            };
        });
        return {
            read_only: true, generated_at: now.toISOString(), snapshot_date: today,
            ordering_enabled: branches.some((branch) => branch.ordering_enabled),
            scope: reviewer ? 'all_showrooms' : 'assigned_showrooms',
            active_mappings: activeMappings,
            /* The count is a review figure (W5-03). Both fields describe only
               what this caller can see, so a showroom role reads null / false
               rather than a figure drawn from outside its own showrooms. */
            unattributed_legacy_orders: reviewer ? unattributed : null,
            has_unattributed_legacy_orders: reviewer && unattributed > 0,
            branches, not_trading_branches: notTrading,
        };
    });
};

/* Product queue: approved products of active vendors, each counted once under
   its first failing rule. MAPPING_RETIRED is a reviewed mapping switched off,
   for example by a product edit, with no active replacement. */
export const PRODUCT_REVIEW_REASONS = Object.freeze(['MAPPING_RETIRED', 'NO_MAPPING', 'CATEGORY_MISMATCH', 'NORM_PRODUCT_INELIGIBLE', 'MEASUREMENT_MISSING', 'NO_SLAB_MATCH', 'SLAB_AMBIGUOUS']);
const productMeasureSql = `(CASE WHEN ${categorySql('p.master_category')}='diamond-jewellery' THEN p.diamond_carat ELSE p.net_weight END)`;
const PRODUCT_REVIEW_SOURCE = `WITH classified AS (
        SELECT p.id AS vendor_product_id,p.vendor_id,a.vendor_name,p.name,p.vendor_tag_id,p.master_category,p.net_weight,p.diamond_carat,
            m.id AS mapping_id,m.is_active AS mapping_active,m.norm_product_id,np.name AS norm_product_name,np.main_category AS norm_category,
            CASE WHEN m.id IS NULL THEN 'NO_MAPPING'
                 WHEN m.is_active IS NOT TRUE THEN 'MAPPING_RETIRED'
                 WHEN ${categorySql('np.main_category')} IS NULL OR ${categorySql('np.main_category')} IS DISTINCT FROM ${categorySql('p.master_category')} THEN 'CATEGORY_MISMATCH'
                 WHEN np.is_active IS NOT TRUE OR COALESCE(np.norm_type,'product')<>'product' THEN 'NORM_PRODUCT_INELIGIBLE'
                 WHEN ${productMeasureSql} IS NULL OR ${productMeasureSql}<=0 THEN 'MEASUREMENT_MISSING'
                 ELSE (SELECT CASE COUNT(*) WHEN 0 THEN 'NO_SLAB_MATCH' WHEN 1 THEN NULL ELSE 'SLAB_AMBIGUOUS' END
                       FROM inventory.stock_norm_slabs n WHERE n.product_id=m.norm_product_id
                         AND ${slabContainsSql(productMeasureSql, 'n', slabIsTopSql('n'))}) END AS reason
        FROM vendors.products p
        JOIN vendors.accounts a ON a.id=p.vendor_id
        LEFT JOIN inventory.vendor_product_norm_mappings m ON m.vendor_id=p.vendor_id AND m.vendor_product_id=p.id
        LEFT JOIN inventory.stock_norm_products np ON np.id=m.norm_product_id
        WHERE p.status='approved' AND a.is_active=TRUE
    )`;

const productQueueTx = async (client, { page }) => {
    const { rows: grouped } = await client.query(`${PRODUCT_REVIEW_SOURCE}
        SELECT reason,COUNT(*)::int AS products FROM classified WHERE reason IS NOT NULL GROUP BY reason`);
    const reasonCounts = countsFor(PRODUCT_REVIEW_REASONS, grouped, 'products');
    const paging = reviewPaging(Object.values(reasonCounts).reduce((sum, value) => sum + value, 0), page);
    const { rows } = paging.total ? await client.query(`${PRODUCT_REVIEW_SOURCE}
        SELECT * FROM classified WHERE reason IS NOT NULL
        ORDER BY array_position($1::text[],reason),vendor_name,name,vendor_product_id LIMIT ${REVIEW_PAGE_SIZE} OFFSET $2`,
    [PRODUCT_REVIEW_REASONS, paging.offset]) : { rows: [] };
    // Suggested norm products are the active PCS norm products of the item's category,
    // each with the slab the item's own measurement resolves to (never a guessed mapping).
    const categories = unique(rows.map((row) => category(row.master_category)).filter(Boolean));
    const { rows: normProducts } = categories.length ? await client.query(`SELECT p.id,p.name,p.main_category FROM inventory.stock_norm_products p
        WHERE p.is_active=TRUE AND COALESCE(p.norm_type,'product')='product' AND ${categorySql('p.main_category')}=ANY($1::text[])
        ORDER BY p.name,p.id`, [categories]) : { rows: [] };
    const { rows: slabs } = normProducts.length ? await client.query(`SELECT id,product_id,min_weight,max_weight FROM inventory.stock_norm_slabs
        WHERE product_id=ANY($1::int[]) ORDER BY product_id,min_weight,id`, [normProducts.map((product) => Number(product.id))]) : { rows: [] };
    const data = rows.map((row) => {
        const rowCategory = category(row.master_category);
        const basis = measurementBasis(rowCategory);
        const raw = basis === 'diamond_carat' ? row.diamond_carat : row.net_weight;
        const measurement = raw == null || raw === '' || !Number.isFinite(Number(raw)) || Number(raw) <= 0 ? null : Number(raw);
        return {
            vendor_product_id: Number(row.vendor_product_id), vendor_id: Number(row.vendor_id), vendor_name: row.vendor_name ?? null,
            name: row.name ?? null, vendor_tag_id: row.vendor_tag_id ?? null, master_category: row.master_category ?? null,
            measurement_basis: basis, measurement, reason: row.reason,
            mapping: row.mapping_id == null ? null : { id: Number(row.mapping_id), is_active: row.mapping_active === true,
                norm_product_id: Number(row.norm_product_id), norm_product_name: row.norm_product_name ?? null, norm_category: row.norm_category ?? null },
            suggested_norm_products: normProducts.filter((product) => rowCategory && category(product.main_category) === rowCategory).map((product) => {
                const productSlabs = slabs.filter((slab) => Number(slab.product_id) === Number(product.id));
                const resolution = measurement == null ? { code: 'MEASUREMENT_MISSING', slab_ids: [] } : resolveSlab(productSlabs, measurement);
                // The top slab also owns its maximum, so its label must not read "under".
                const top = Math.max(...productSlabs.map((slab) => Number(slab.max_weight)));
                return { id: Number(product.id), name: product.name, main_category: product.main_category,
                    slab_resolution: resolution.slab
                        ? { slab_id: Number(resolution.slab.id), min_weight: Number(resolution.slab.min_weight), max_weight: Number(resolution.slab.max_weight),
                            is_top: Number(resolution.slab.max_weight) === top }
                        : { code: resolution.code, slab_ids: resolution.slab_ids } };
            }),
        };
    });
    return { type: 'products', reason_counts: reasonCounts, data, pagination: paginationOf(paging) };
};

/* Scope queue: for each trading showroom, slabs with a positive norm and no
   reviewed scope, and existing scopes that need review, a remap, or a norm. */
export const SCOPE_REVIEW_REASONS = Object.freeze(['SCOPE_SLAB_CHANGED', 'SCOPE_REVIEW_REQUIRED', 'SCOPE_INACTIVE_WITH_OBLIGATIONS', 'NORM_PRODUCT_INELIGIBLE', 'NORM_MISSING', 'SCOPE_NOT_REVIEWED']);
const SCOPE_REVIEW_SOURCE = `WITH roster AS (
        -- ROSTER read: production core.v_active_branches has no is_active filter;
        -- only active showrooms trading on the business date get scope work.
        -- A warehouse (sells=FALSE, owner rule 1-Oct-2026) needs no scope: its norm never
        -- limits its ordering. Only an explicit FALSE is left out; NULL keeps the work.
        SELECT id,code,name FROM core.v_active_branches
        WHERE is_active=TRUE AND active_since IS NOT NULL AND active_since<=$1::date AND ($2::int IS NULL OR id=$2::int)
          AND sells IS NOT FALSE
    ), slabs AS (
        SELECT n.id AS slab_id,n.product_id,n.min_weight,n.max_weight,p.name AS product_name,p.main_category,
            (p.is_active=TRUE AND COALESCE(p.norm_type,'product')='product' AND ${categorySql('p.main_category')} IS NOT NULL) AS product_eligible,
            ${categorySql('p.main_category')} AS canonical_category,
            ${slabIsTopSql('n')} AS is_top
        FROM inventory.stock_norm_slabs n JOIN inventory.stock_norm_products p ON p.id=n.product_id
    ), outstanding AS (
        SELECT scope_id,SUM(committed_pcs-cancelled_pcs-reflected_pcs)::int AS pcs FROM inventory.order_commitments
        WHERE committed_pcs>cancelled_pcs+reflected_pcs GROUP BY scope_id
    ), cells AS (
        SELECT r.id AS branch_id,r.code AS branch_code,r.name AS branch_name,sl.slab_id,sl.product_id,sl.min_weight,sl.max_weight,
            sl.product_name,sl.main_category,sl.is_top,v.norm_pcs,s.id AS scope_id,s.state AS scope_state,s.stock_state,
            s.norm_product_id AS scope_norm_product_id,s.min_weight AS scope_min_weight,s.max_weight AS scope_max_weight,
            s.upper_inclusive AS scope_upper_inclusive,s.measurement_basis AS scope_measurement_basis,s.stock_product_column,
            s.stock_product_value,s.stock_measurement_column,s.stock_category_value,s.stock_basis,s.stock_eligibility_column,s.stock_eligible_values,
            s.reviewed_at,COALESCE(o.pcs,0) AS outstanding_pcs,
            CASE WHEN s.id IS NULL THEN 'SCOPE_NOT_REVIEWED'
                 WHEN s.state='review_required' THEN 'SCOPE_REVIEW_REQUIRED'
                 WHEN s.state<>'active' THEN CASE WHEN COALESCE(o.pcs,0)>0 THEN 'SCOPE_INACTIVE_WITH_OBLIGATIONS' END
                 WHEN NOT sl.product_eligible THEN 'NORM_PRODUCT_INELIGIBLE'
                 -- The same drift ordering refuses: scopeMatchesSlab (product, bounds, top rule, unit) and the canonical category.
                 WHEN s.norm_product_id<>sl.product_id OR s.min_weight<>sl.min_weight OR s.max_weight<>sl.max_weight
                      OR s.upper_inclusive<>sl.is_top
                      OR s.measurement_basis<>(CASE WHEN sl.canonical_category='diamond-jewellery' THEN 'diamond_carat' ELSE 'net_weight_g' END)
                      OR s.stock_category_value IS DISTINCT FROM sl.canonical_category THEN 'SCOPE_SLAB_CHANGED'
                 WHEN v.id IS NULL THEN 'NORM_MISSING' END AS reason
        FROM roster r CROSS JOIN slabs sl
        LEFT JOIN inventory.stock_norm_values v ON v.slab_id=sl.slab_id AND v.branch_id=r.id
        LEFT JOIN inventory.order_capacity_scopes s ON s.branch_id=r.id AND s.norm_slab_id=sl.slab_id
        LEFT JOIN outstanding o ON o.scope_id=s.id
        WHERE s.id IS NOT NULL OR (sl.product_eligible AND v.norm_pcs>0)
    )`;

const scopeQueueTx = async (client, { page, branchId, now }) => {
    const today = businessDay(now);
    const { rows: grouped } = await client.query(`${SCOPE_REVIEW_SOURCE}
        SELECT reason,COUNT(*)::int AS cells FROM cells WHERE reason IS NOT NULL GROUP BY reason`, [today, branchId]);
    const reasonCounts = countsFor(SCOPE_REVIEW_REASONS, grouped, 'cells');
    const paging = reviewPaging(Object.values(reasonCounts).reduce((sum, value) => sum + value, 0), page);
    const { rows } = paging.total ? await client.query(`${SCOPE_REVIEW_SOURCE}
        SELECT * FROM cells WHERE reason IS NOT NULL
        ORDER BY array_position($3::text[],reason),branch_code,product_name,min_weight,slab_id LIMIT ${REVIEW_PAGE_SIZE} OFFSET $4`,
    [today, branchId, SCOPE_REVIEW_REASONS, paging.offset]) : { rows: [] };
    // Remap targets: active scopes of the same showroom, norm product and stock category that still match their slab.
    const remapBranches = unique(rows.filter((row) => Number(row.outstanding_pcs) > 0).map((row) => Number(row.branch_id)));
    const { rows: targets } = remapBranches.length ? await client.query(`SELECT s.id AS scope_id,s.branch_id,s.norm_slab_id,s.norm_product_id,
            s.min_weight,s.max_weight,s.upper_inclusive,s.stock_category_value,p.name AS product_name
        FROM inventory.order_capacity_scopes s
        JOIN inventory.stock_norm_slabs n ON n.id=s.norm_slab_id JOIN inventory.stock_norm_products p ON p.id=n.product_id
        WHERE s.branch_id=ANY($1::int[]) AND s.state='active' AND p.is_active=TRUE AND COALESCE(p.norm_type,'product')='product'
          AND s.norm_product_id=n.product_id AND s.min_weight=n.min_weight AND s.max_weight=n.max_weight AND s.upper_inclusive=${slabIsTopSql('n')}
        ORDER BY s.branch_id,p.name,s.min_weight,s.id`, [remapBranches]) : { rows: [] };
    const data = rows.map((row) => {
        const canonical = category(row.main_category);
        const basis = measurementBasis(canonical);
        const outstanding = Number(row.outstanding_pcs);
        return {
            key: `${row.branch_id}:${row.slab_id}`, reason: row.reason,
            branch: { id: Number(row.branch_id), code: row.branch_code, name: row.branch_name },
            slab: { id: Number(row.slab_id), product_id: Number(row.product_id), product_name: row.product_name, main_category: row.main_category,
                min_weight: Number(row.min_weight), max_weight: Number(row.max_weight), is_top: row.is_top === true },
            canonical_category: canonical, measurement_basis: basis, expected_measurement_column: CANONICAL_MEASUREMENT_COLUMNS[basis],
            norm_pcs: numberOrNull(row.norm_pcs),
            scope: row.scope_id == null ? null : {
                id: Number(row.scope_id), state: row.scope_state, stock_state: row.stock_state, norm_product_id: Number(row.scope_norm_product_id),
                min_weight: Number(row.scope_min_weight), max_weight: Number(row.scope_max_weight), upper_inclusive: row.scope_upper_inclusive === true,
                measurement_basis: row.scope_measurement_basis, stock_product_column: row.stock_product_column, stock_product_value: row.stock_product_value,
                stock_measurement_column: row.stock_measurement_column, stock_category_value: row.stock_category_value,
                // OQ-09: what S counts for this scope (all on-hand tags unless a reviewed eligibility filter).
                stock_basis: row.stock_basis ?? DEFAULT_STOCK_BASIS, stock_eligibility_column: row.stock_eligibility_column ?? null,
                stock_eligible_values: Array.isArray(row.stock_eligible_values) ? row.stock_eligible_values : null,
                reviewed_at: row.reviewed_at instanceof Date ? row.reviewed_at.toISOString() : row.reviewed_at ?? null,
            },
            outstanding_pcs: row.scope_id == null ? null : outstanding,
            // Commitments never change norm product in a remap, so another product's scope is never offered.
            remap_targets: outstanding > 0 ? targets.filter((target) => Number(target.branch_id) === Number(row.branch_id)
                && Number(target.scope_id) !== Number(row.scope_id) && Number(target.norm_product_id) === Number(row.product_id)
                && target.stock_category_value === row.stock_category_value).map((target) => ({
                scope_id: Number(target.scope_id), norm_slab_id: Number(target.norm_slab_id), product_name: target.product_name,
                min_weight: Number(target.min_weight), max_weight: Number(target.max_weight), upper_inclusive: target.upper_inclusive === true })) : [],
        };
    });
    return { type: 'scopes', branch_id: branchId, reason_counts: reasonCounts, data, pagination: paginationOf(paging) };
};

/* Legacy queue: obligation-holding orders with lines that hold no commitment
   and no reviewer disposition (OQ-07), and completed orders whose legacy
   commitments have no starting stock yet still hold outstanding pieces
   (BUGB-06: no receipt can reflect them, so a reviewer marks them represented).
   An order recorded without a showroom counts for the showroom a reviewer
   attributed; an unattributed one may belong to any showroom, so a showroom
   filter still lists it, flagged LEGACY_ORDER_BRANCH_UNATTRIBUTED. An order of
   a warehouse (core.branches.sells = FALSE, owner rule 1-Oct-2026), its own or
   attributed, is never listed: a warehouse orders without a norm limit and its
   lines never hold a commitment, so there is nothing to reconcile. Turning a
   selling showroom into a warehouse while it still holds baseline-less
   commitments would hide them from the retire arm too: retire them first
   (on 1-Oct-2026 no warehouse held any). */
const LEGACY_REVIEW_SOURCE = `WITH legacy AS (
        SELECT o.id AS order_id,COUNT(l.id)::int AS line_count,
            COUNT(l.id) FILTER (WHERE l.uncommitted AND NOT l.disposed)::int AS unreconciled_lines,
            COALESCE(SUM(l.quantity) FILTER (WHERE l.uncommitted AND NOT l.disposed),0)::int AS unreconciled_pcs,
            COUNT(l.id) FILTER (WHERE l.disposed)::int AS disposed_lines,
            COUNT(l.id) FILTER (WHERE o.status='completed' AND l.baseline_less_pcs>0)::int AS retirable_lines,
            COALESCE(SUM(l.baseline_less_pcs) FILTER (WHERE o.status='completed'),0)::int AS retirable_pcs,
            MAX(attr.branch_id) AS attributed_branch_id
        FROM vendors.orders o
        JOIN (SELECT oi.id,oi.order_id,oi.quantity,c.id IS NULL AS uncommitted,
                CASE WHEN c.id IS NOT NULL AND c.baseline_stock_tag_ids IS NULL THEN c.committed_pcs-c.cancelled_pcs-c.reflected_pcs ELSE 0 END AS baseline_less_pcs,
                ${legacyLineDisposedSql('oi.order_id', 'oi.id')} AS disposed
              FROM vendors.order_items oi LEFT JOIN inventory.order_commitments c ON c.order_line_id=oi.id) l ON l.order_id=o.id
        ${attributionJoinSql('o')}
        WHERE o.status<>ALL($1::text[])
          AND ($2::int IS NULL OR COALESCE(o.branch_id,attr.branch_id)=$2::int OR COALESCE(o.branch_id,attr.branch_id) IS NULL)
          AND NOT ${warehouseBranchSql('COALESCE(o.branch_id,attr.branch_id)')} AND NOT ${replacementOrderSql('o')}
        GROUP BY o.id HAVING COUNT(l.id) FILTER (WHERE l.uncommitted AND NOT l.disposed)>0
            OR (o.status='completed' AND COUNT(l.id) FILTER (WHERE l.baseline_less_pcs>0)>0)
    )`;

/* Why a legacy row cannot be reconciled from the queue: branchForOrderTx refuses
   a showroom that is inactive (BRANCH_UNMAPPED) or not trading yet
   (BRANCH_NOT_TRADING). An order with no showroom is reviewable: the reviewer
   attributes one in the same review. */
const legacyReviewBlock = (row, today) => {
    if (row.branch_id == null && row.attributed_branch_id == null) return null;
    if (row.branch_active !== true) return 'BRANCH_UNMAPPED';
    if (!row.branch_active_since || day(row.branch_active_since) > today) return 'BRANCH_NOT_TRADING';
    return null;
};

const legacyQueueTx = async (client, { page, branchId, now }) => {
    const today = businessDay(now);
    const totals = (await client.query(`${LEGACY_REVIEW_SOURCE}
        SELECT COUNT(*)::int AS total,COUNT(*) FILTER (WHERE o.branch_id IS NULL AND l.attributed_branch_id IS NULL)::int AS unattributed
        FROM legacy l JOIN vendors.orders o ON o.id=l.order_id`, [TERMINAL, branchId])).rows[0];
    const paging = reviewPaging(Number(totals.total), page);
    const { rows } = paging.total ? await client.query(`${LEGACY_REVIEW_SOURCE}
        SELECT l.*,o.order_no,o.status,o.order_type,o.branch_id,o.vendor_id,o.created_at,o.submitted_at,o.completed_at,a.vendor_name,
            b.code AS branch_code,b.name AS branch_name,b.is_active AS branch_active,b.active_since::text AS branch_active_since
        FROM legacy l JOIN vendors.orders o ON o.id=l.order_id
        LEFT JOIN vendors.accounts a ON a.id=o.vendor_id
        -- HISTORICAL join: resolves the showroom recorded on (or attributed to) the order, so a deactivated showroom still names its orders (no is_active filter).
        LEFT JOIN core.v_active_branches b ON b.id=COALESCE(o.branch_id,l.attributed_branch_id)
        ORDER BY (o.branch_id IS NULL AND l.attributed_branch_id IS NULL) DESC,o.created_at,o.id LIMIT ${REVIEW_PAGE_SIZE} OFFSET $3`,
    [TERMINAL, branchId, paging.offset]) : { rows: [] };
    const iso = (value) => (value instanceof Date ? value.toISOString() : value ?? null);
    const data = rows.map((row) => {
        const blocked = legacyReviewBlock(row, today);
        const attributed = row.branch_id == null && row.attributed_branch_id != null;
        const branch = row.branch_id ?? row.attributed_branch_id;
        const unreconciled = Number(row.unreconciled_lines);
        return {
            order_id: Number(row.order_id), order_no: row.order_no ?? null, status: row.status, order_type: row.order_type ?? null,
            branch: branch == null ? null : { id: Number(branch), code: row.branch_code ?? null, name: row.branch_name ?? null, attributed },
            vendor: { id: numberOrNull(row.vendor_id), name: row.vendor_name ?? null },
            created_at: iso(row.created_at), submitted_at: iso(row.submitted_at), completed_at: iso(row.completed_at),
            line_count: Number(row.line_count), unreconciled_lines: unreconciled, unreconciled_pcs: Number(row.unreconciled_pcs),
            disposed_lines: Number(row.disposed_lines),
            // Legacy commitments of a completed order with no starting stock: still outstanding until a reviewer marks them represented.
            retirable_lines: Number(row.retirable_lines ?? 0), retirable_pcs: Number(row.retirable_pcs ?? 0),
            code: branch == null ? 'LEGACY_ORDER_BRANCH_UNATTRIBUTED' : (unreconciled > 0 ? 'LEGACY_COMMITMENTS_UNRECONCILED' : 'LEGACY_COMMITMENTS_OUTSTANDING'),
            // The review must name a showroom for this order (attributed_branch_id).
            needs_attribution: branch == null,
            // Only a commercially completed order can be marked represented in stock.
            represented_allowed: row.status === 'completed',
            reviewable: blocked == null,
            review_blocked_code: blocked,
        };
    });
    /* U200 (b): an order with no showroom may be attributed to a since-closed
       showroom for history only (legacyReviewBranchRowTx). Closed showrooms are
       listed for that choice alone: a read of the deactivated roster rows. */
    const closed = (await client.query(`SELECT id,code,name FROM core.v_active_branches WHERE is_active = FALSE ORDER BY code,id`)).rows
        .map((row) => ({ id: Number(row.id), code: row.code ?? null, name: row.name ?? null, closed: true, history_only: true }));
    return { type: 'legacy', branch_id: branchId, unattributed_orders: Number(totals.unattributed), closed_branches: closed, data, pagination: paginationOf(paging) };
};

/** GET /capacity/review-queue?type=products|scopes|legacy&branch_id=&page=
 * Fixed PAGINATION_PAGE_SIZE per page, read-only. branch_id filters scopes and legacy orders. */
export const listCapacityReviewQueue = async (input = {}, actor, { now = new Date() } = {}) => {
    assertCapacityReviewer(actor);
    const type = String(input.type ?? '').trim();
    if (!REVIEW_QUEUE_TYPES.includes(type)) {
        throw capacityFailure('REVIEW_QUEUE_TYPE_INVALID', 'Choose the products, scopes or legacy review queue.', { allowed: [...REVIEW_QUEUE_TYPES] }, 422);
    }
    const page = numericId(input.page ?? 1, 'Page');
    const blank = input.branchId == null || (typeof input.branchId === 'string' && !input.branchId.trim());
    const branchId = blank ? null : numericId(input.branchId, 'Branch');
    return readOnlySnapshot(async (client) => {
        if (branchId != null) {
            // ROSTER read: production core.v_active_branches has no is_active filter.
            const known = await client.query('SELECT id FROM core.v_active_branches WHERE id=$1 AND is_active=TRUE', [branchId]);
            if (!known.rowCount) throw capacityFailure('BRANCH_UNMAPPED', 'The showroom is not in the active branch roster.', { branch_id: branchId }, 422);
        }
        if (type === 'products') return productQueueTx(client, { page });
        if (type === 'scopes') return scopeQueueTx(client, { page, branchId, now });
        return legacyQueueTx(client, { page, branchId, now });
    });
};

const intervalOf = (row) => ({ min: Number(row.min_weight), max: Number(row.max_weight), isTop: row.upper_inclusive === true });
const ownsMax = (interval) => interval.isTop === true || interval.min === interval.max;
/* True when `outer` owns every measurement `inner` owns, under the shared slab rule. */
const intervalWithin = (inner, outer) => inner.min >= outer.min
    && (inner.max < outer.max || (inner.max === outer.max && (!ownsMax(inner) || ownsMax(outer))));
const sameSourceBucket = (a, b) => a.stock_product_column === b.stock_product_column && a.stock_measurement_column === b.stock_measurement_column
    && a.stock_category_value === b.stock_category_value && sourceProductKey(a.stock_product_value) === sourceProductKey(b.stock_product_value);
const scopeFacts = (scope) => ({ id: Number(scope.id), state: scope.state, norm_slab_id: Number(scope.norm_slab_id), norm_product_id: Number(scope.norm_product_id),
    min_weight: Number(scope.min_weight), max_weight: Number(scope.max_weight), upper_inclusive: scope.upper_inclusive === true,
    source: [scope.stock_product_column, sourceProductKey(scope.stock_product_value), scope.stock_category_value, scope.stock_measurement_column] });

/* The certified snapshot date behind a commitment baseline, only while the
   persisted rows still match the baseline fingerprint; otherwise null. */
const baselineSnapshotDateTx = async (client, { branchId, sourceReference, fingerprint }) => {
    const published = await client.query(`SELECT after_state FROM audit.stock_order_events
        WHERE event_type='capacity_stock_source_published' AND reason=$1 AND after_state->>'branch_id'=$2
        ORDER BY id DESC LIMIT 1`, [sourceReference, String(branchId)]);
    const date = published.rows[0]?.after_state?.snapshot_date;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date ?? ''))) return null;
    const content = await client.query(`SELECT ${stockContentFingerprintSql('ss')} AS fingerprint,${legacyStockFingerprintSql('ss')} AS legacy_fingerprint
        FROM inventory.stock_snapshots ss WHERE ss._branch_id=$1 AND ss.snapshot_date=$2::date`, [branchId, date]);
    const row = content.rows[0] || {};
    return [row.fingerprint, row.legacy_fingerprint].includes(fingerprint) ? date : null;
};

/* Tags a scope's source bucket could own on a snapshot date. An unmeasured tag
   is included: it cannot be proven outside the interval, so it can never later
   pass as a newly received piece. A larger baseline only makes receipts stricter.
   The stock basis (OQ-09) is deliberately not applied: a piece on hand but
   outside an eligibility filter is still not a new vendor delivery. */
const scopeBaselineTagsTx = async (client, scope, date) => {
    const measurement = `NULLIF(BTRIM(ss.${quote(scope.stock_measurement_column)}::text),'')`;
    const { rows } = await client.query(`SELECT ss._tag_id FROM inventory.stock_snapshots ss
        WHERE ss._branch_id=$1 AND ss.snapshot_date=$2::date AND ${sourceProductMatchSql('ss', scope.stock_product_column, '$3')} AND ss._main_category=$4
        AND CASE WHEN ${measurement} ~ ${MEASUREMENT_PATTERN} THEN ${slabContainsSql(`${measurement}::numeric`, SCOPE_BOUNDS, '$7::boolean')} ELSE TRUE END
        ORDER BY ss._tag_id`,
    [scope.branch_id, date, scope.stock_product_value, scope.stock_category_value, scope.min_weight, scope.max_weight, scope.upper_inclusive]);
    return rows.map((row) => row._tag_id);
};

/* ─── Commitment placement and starting-stock baselines ───────────────────
 * Invariant: an outstanding commitment's baseline covers the reviewed interval
 * of the scope it sits on, so a tag already in stock there never counts as a
 * new delivery. A remap keeps it by extending the baseline to the destination
 * scope's interval; a scope re-review with outstanding commitments keeps it by
 * extending to the new slab interval. A baseline that can no longer be proven
 * is cleared only with an explicit acknowledgement, and every change is audited
 * with the full tag list, source reference and fingerprint before and after. */

const OUTSTANDING_COMMITMENTS_SQL = `SELECT c.id,c.order_id,c.order_line_id,c.scope_id,c.mapping_id,c.committed_pcs,c.cancelled_pcs,c.reflected_pcs,
        c.baseline_stock_tag_ids,c.baseline_source_reference,c.baseline_snapshot_fingerprint,
        oi.product_id,oi.snapshot_vendor_tag_id,oi.source_line_key,oi.snapshot_net_weight,oi.snapshot_diamond_carat,
        o.order_no,o.status AS order_status,m.norm_product_id AS mapping_norm_product_id
    FROM inventory.order_commitments c
    JOIN vendors.order_items oi ON oi.id=c.order_line_id
    JOIN vendors.orders o ON o.id=c.order_id
    JOIN inventory.vendor_product_norm_mappings m ON m.id=c.mapping_id
    WHERE c.scope_id=ANY($1::bigint[]) AND c.committed_pcs>c.cancelled_pcs+c.reflected_pcs ORDER BY c.scope_id,c.id FOR UPDATE OF c`;
const outstandingCommitmentsTx = async (client, scopeIds) => (scopeIds.length
    ? (await client.query(OUTSTANDING_COMMITMENTS_SQL, [scopeIds.map(Number)])).rows : []);

/* Orders with a recorded, exception or verified receipt whose open pieces
   (receiptLineOpenPcsSql) are not all reflected. */
const pendingReceiptOrdersTx = async (client, orderIds) => (orderIds.length ? (await client.query(`SELECT DISTINCT r.order_id FROM inventory.stock_receipts r
    JOIN inventory.stock_receipt_lines l ON l.receipt_id=r.id
    WHERE r.order_id=ANY($1::int[]) AND r.state IN ('recorded','exception','verified')
      AND ${receiptLineOpenPcsSql('l')}>${reflectedPcsSql('l')}
    ORDER BY r.order_id`, [orderIds])).rows.map((row) => Number(row.order_id)) : []);

const baselineOf = (row) => ({
    baseline_stock_tag_ids: Array.isArray(row.baseline_stock_tag_ids) ? [...row.baseline_stock_tag_ids] : null,
    baseline_source_reference: row.baseline_source_reference ?? null,
    baseline_snapshot_fingerprint: row.baseline_snapshot_fingerprint ?? null,
});
const hasBaseline = (row) => Array.isArray(row.baseline_stock_tag_ids) && Boolean(row.baseline_source_reference) && Boolean(row.baseline_snapshot_fingerprint);
const CLEARED_BASELINE = Object.freeze({ baseline_stock_tag_ids: null, baseline_source_reference: null, baseline_snapshot_fingerprint: null });

/* Baseline of a commitment whose baseline covers scope `from`, carried to scope
   `to` (a scope row, or a scope's re-reviewed values). Memoised per showroom. */
const baselineResolver = (client, branchId) => {
    const dates = new Map(), tags = new Map();
    let columns = null;
    return async (row, from, to) => {
        const before = baselineOf(row);
        if (!hasBaseline(row)) return { mode: 'unavailable_before', before, after: before };
        if (sameSourceBucket(to, from) && intervalWithin(intervalOf(to), intervalOf(from))) return { mode: 'unchanged', before, after: before };
        const key = JSON.stringify([row.baseline_source_reference, row.baseline_snapshot_fingerprint]);
        if (!dates.has(key)) {
            dates.set(key, await baselineSnapshotDateTx(client, { branchId, sourceReference: row.baseline_source_reference, fingerprint: row.baseline_snapshot_fingerprint }));
        }
        const date = dates.get(key);
        columns ??= await stockSnapshotColumnsTx(client);
        if (!date || !columns.has(to.stock_product_column) || !columns.has(to.stock_measurement_column)) return { mode: 'unavailable', before, after: { ...CLEARED_BASELINE } };
        const bucket = JSON.stringify([date, to.stock_product_column, sourceProductKey(to.stock_product_value), to.stock_category_value, to.stock_measurement_column,
            Number(to.min_weight), Number(to.max_weight), to.upper_inclusive === true]);
        if (!tags.has(bucket)) tags.set(bucket, await scopeBaselineTagsTx(client, { ...to, branch_id: branchId }, date));
        return { mode: 'extended', before, after: { ...before, baseline_stock_tag_ids: [...new Set([...row.baseline_stock_tag_ids, ...tags.get(bucket)])].sort() } };
    };
};

/* One norm product's slab layout with the top rule: [{id,product_id,min_weight,max_weight,top_weight}]. */
const slabLayout = (productId, slabs) => {
    const layout = (slabs || []).map((slab) => ({ id: Number(slab.id), product_id: Number(productId), min_weight: Number(slab.min_weight), max_weight: Number(slab.max_weight) }));
    const top = layout.length ? Math.max(...layout.map((slab) => slab.max_weight)) : null;
    return layout.map((slab) => ({ ...slab, top_weight: top }));
};

/* Where one outstanding commitment belongs under a slab layout of its norm product. */
const placeCommitment = (row, { productId, basis, layout }) => {
    const line = { ...row, id: row.order_line_id };
    const details = { ...lineFailureDetails(line), commitment_id: Number(row.id), order_id: Number(row.order_id), scope_id: Number(row.scope_id) };
    if (Number(row.mapping_norm_product_id) !== Number(productId)) return { details, code: 'REMAP_NORM_PRODUCT_MISMATCH' };
    let measurement;
    try { measurement = measurementForLine(line, basis); }
    catch (error) { if (!error?.code) throw error; return { details, code: error.code }; }
    const resolution = resolveSlab(layout, measurement);
    if (!resolution.slab) {
        return { details: { ...details, measurement, ...(resolution.slab_ids?.length ? { slab_ids: resolution.slab_ids } : {}) },
            code: resolution.code === 'SLAB_AMBIGUOUS' ? 'NORM_AMBIGUOUS' : 'NORM_MISSING' };
    }
    return { details: { ...details, measurement }, code: null, measurement, slab: resolution.slab, slabId: Number(resolution.slab_id) };
};

const plannedLine = (row, place, source, destination, baseline) => ({
    commitment_id: Number(row.id), order_id: Number(row.order_id), order_no: row.order_no ?? null, order_status: row.order_status ?? null,
    order_line_id: Number(row.order_line_id), mapping_id: Number(row.mapping_id), committed_pcs: Number(row.committed_pcs),
    cancelled_pcs: Number(row.cancelled_pcs), reflected_pcs: Number(row.reflected_pcs), remaining_pcs: remainingCommitment(row),
    measurement: place.measurement, moves: Number(destination.id) !== Number(source.id),
    from_scope_id: Number(source.id), from_norm_slab_id: Number(source.norm_slab_id),
    to_scope_id: Number(destination.id), to_norm_slab_id: place.slabId,
    to_slab: { min_weight: place.slab.min_weight, max_weight: place.slab.max_weight, is_top: place.slab.max_weight === place.slab.top_weight },
    baseline_mode: baseline.mode,
    baseline_tags_before: baseline.before.baseline_stock_tag_ids ? baseline.before.baseline_stock_tag_ids.length : null,
    baseline_tags_after: baseline.after.baseline_stock_tag_ids ? baseline.after.baseline_stock_tag_ids.length : null,
    before: baseline.before, after: baseline.after,
});
const publicLine = ({ before, after, ...line }) => line;

/* Plans where every outstanding commitment of `sources` (locked scope rows of one
   norm product) belongs under `layout`. Destinations are locked scope rows of the
   same product and showrooms. With targetSlabId every line must resolve to that
   slab. usableDestinations requires a destination to be active and match its
   current slab; a coordinated slab change passes false because it parks them for
   re-review. Reads stock proof for baselines only; writes nothing. */
const planCommitmentRemapTx = async (client, { productId, basis, layout, sources, destinations, commitments, targetSlabId = null,
    usableDestinations = true, acknowledgeBaselineLoss = false }) => {
    const sourceById = new Map(sources.map((scope) => [Number(scope.id), scope]));
    const resolvers = new Map();
    const lines = [], blocked = [];
    for (const row of commitments) {
        const source = sourceById.get(Number(row.scope_id));
        const place = placeCommitment(row, { productId, basis, layout });
        if (place.code) { blocked.push({ ...place.details, code: place.code }); continue; }
        const where = { ...place.details, norm_slab_id: place.slabId };
        if (targetSlabId != null && place.slabId !== Number(targetSlabId)) { blocked.push({ ...place.details, code: 'REMAP_LINE_OUTSIDE_TARGET_SLAB' }); continue; }
        const stays = place.slabId === Number(source.norm_slab_id);
        const destination = stays ? source
            : destinations.find((scope) => Number(scope.branch_id) === Number(source.branch_id) && Number(scope.norm_slab_id) === place.slabId);
        if (!destination) { blocked.push({ ...where, code: 'CAPACITY_SCOPE_NOT_REVIEWED' }); continue; }
        if (!stays) {
            if (destination.stock_category_value !== source.stock_category_value) {
                blocked.push({ ...where, code: 'STOCK_CATEGORY_MISMATCH', target_scope_id: Number(destination.id) }); continue;
            }
            if (usableDestinations ? !scopeMatchesSlab(destination, place.slab, basis) : destination.state === 'inactive') {
                blocked.push({ ...where, code: usableDestinations ? 'CAPACITY_SCOPE_REVIEW_REQUIRED' : 'CAPACITY_SCOPE_INACTIVE', target_scope_id: Number(destination.id) }); continue;
            }
        }
        const branchKey = Number(source.branch_id);
        if (!resolvers.has(branchKey)) resolvers.set(branchKey, baselineResolver(client, branchKey));
        // A line that stays keeps its baseline; a later re-review carries it to the new interval.
        const baseline = stays ? { mode: hasBaseline(row) ? 'unchanged' : 'unavailable_before', before: baselineOf(row), after: baselineOf(row) }
            : await resolvers.get(branchKey)(row, source, destination);
        lines.push(plannedLine(row, place, source, destination, baseline));
    }
    const pending = blocked.length ? [] : await pendingReceiptOrdersTx(client, ascending(unique(commitments.map((row) => Number(row.order_id)))));
    const losses = lines.filter((line) => line.moves && line.baseline_mode === 'unavailable');
    const acknowledged = losses.length > 0 && acknowledgeBaselineLoss === true;
    const used = unique(lines.map((line) => line.to_scope_id));
    const fingerprint = createHash('sha256').update(JSON.stringify({
        product_id: Number(productId), target_norm_slab_id: targetSlabId == null ? null : Number(targetSlabId),
        layout: layout.map((slab) => [slab.id, slab.min_weight, slab.max_weight]),
        sources: sources.map(scopeFacts), destinations: destinations.filter((scope) => used.includes(Number(scope.id))).map(scopeFacts),
        lines: lines.map(publicLine), baselines: lines.map((line) => [line.before, line.after]), blocked,
        acknowledge_baseline_loss: acknowledged,
    })).digest('hex');
    return {
        product_id: Number(productId), lines, blocked, pending_receipt_order_ids: pending,
        baseline_loss_commitment_ids: losses.map((line) => line.commitment_id), baseline_loss_pcs: losses.reduce((sum, line) => sum + line.remaining_pcs, 0),
        acknowledge_baseline_loss: acknowledged, fingerprint,
    };
};

const writeCommitmentBaselinesTx = async (client, lines) => {
    for (const line of lines) {
        if (line.baseline_mode === 'extended') {
            await client.query('UPDATE inventory.order_commitments SET baseline_stock_tag_ids=$2::text[],updated_at=NOW() WHERE id=$1', [line.commitment_id, line.after.baseline_stock_tag_ids]);
        } else if (line.baseline_mode === 'unavailable') {
            await client.query(`UPDATE inventory.order_commitments SET baseline_stock_tag_ids=NULL,baseline_source_reference=NULL,
                baseline_snapshot_fingerprint=NULL,updated_at=NOW() WHERE id=$1`, [line.commitment_id]);
        }
    }
};

/* A commitment in an audit event with its full starting-stock baseline, so the
   original baseline can always be rebuilt from the event alone. */
const commitmentAuditState = (line, after) => {
    const baseline = after ? line.after : line.before;
    return {
        commitment_id: line.commitment_id, order_id: line.order_id, order_line_id: line.order_line_id, remaining_pcs: line.remaining_pcs,
        scope_id: after ? line.to_scope_id : line.from_scope_id, norm_slab_id: after ? line.to_norm_slab_id : line.from_norm_slab_id,
        ...(after ? { baseline_mode: line.baseline_mode } : {}),
        baseline_tags: baseline.baseline_stock_tag_ids ? baseline.baseline_stock_tag_ids.length : null,
        ...baseline,
    };
};

const remapBlockedFailure = (plan, details, targeted) => capacityFailure(
    plan.blocked.some((line) => line.code === 'REMAP_LINE_OUTSIDE_TARGET_SLAB') ? 'REMAP_LINE_OUTSIDE_TARGET_SLAB' : 'REMAP_LINES_INELIGIBLE',
    targeted ? 'Every outstanding line must belong to the target slab. Nothing was moved.'
        : 'Every outstanding line needs a reviewed scope for the slab its measurement falls in. Nothing was moved.',
    { ...details, lines: plan.blocked });
const baselineLossFailure = (plan, details) => capacityFailure('REMAP_BASELINE_WOULD_BE_LOST',
    `Starting stock for ${plan.baseline_loss_commitment_ids.length} commitment${plan.baseline_loss_commitment_ids.length === 1 ? '' : 's'} (${plan.baseline_loss_pcs} pcs) cannot be proven for the new scope. Acknowledge this in the preview before moving them; their receipts will then need independent evidence.`,
    { ...details, commitment_ids: plan.baseline_loss_commitment_ids, pcs: plan.baseline_loss_pcs });

/** Applies a commitment remap plan built in the same transaction under the
 * capacity gate. Moves only planned outstanding commitments, writes their
 * baselines and one commitment_scope_remapped event per source scope listing
 * every moved commitment with its full baseline before and after. Throws,
 * before any write, for blocked lines, pending receipts, an unacknowledged
 * baseline loss or a fingerprint other than the plan's; a commitment that
 * changed since planning throws REMAP_PREVIEW_CHANGED (the caller rolls back). */
export const applyCommitmentRemapPlanTx = async (client, { plan, actor, reason, expectedFingerprint }) => {
    if (!plan || !Array.isArray(plan.lines) || !Array.isArray(plan.blocked)) throw new Error('A commitment remap plan is required.');
    if (plan.blocked.length) throw remapBlockedFailure(plan, {}, false);
    if (plan.pending_receipt_order_ids.length) {
        throw capacityFailure('REMAP_RECEIPTS_UNRESOLVED', 'Verify, reconcile or reject pending received pieces before moving these commitments.', { order_ids: plan.pending_receipt_order_ids });
    }
    if (plan.baseline_loss_commitment_ids.length && !plan.acknowledge_baseline_loss) throw baselineLossFailure(plan, {});
    if (expectedFingerprint !== plan.fingerprint) {
        throw capacityFailure('REMAP_PREVIEW_CHANGED', 'The commitments or scopes changed since the preview. Preview the remap again.', {});
    }
    const moving = plan.lines.filter((line) => line.moves);
    const groups = new Map();
    for (const line of moving) {
        const key = `${line.from_scope_id}:${line.to_scope_id}`;
        groups.set(key, [...(groups.get(key) || []), line]);
    }
    for (const group of groups.values()) {
        const moved = await client.query(`UPDATE inventory.order_commitments SET scope_id=$2,updated_at=NOW()
            WHERE scope_id=$1 AND id=ANY($3::bigint[]) AND committed_pcs>cancelled_pcs+reflected_pcs RETURNING id`,
        [group[0].from_scope_id, group[0].to_scope_id, group.map((line) => line.commitment_id)]);
        if (moved.rowCount !== group.length) {
            throw capacityFailure('REMAP_PREVIEW_CHANGED', 'The commitments or scopes changed since the preview. Preview the remap again.', { scope_id: group[0].from_scope_id });
        }
    }
    await writeCommitmentBaselinesTx(client, moving);
    for (const sourceId of unique(moving.map((line) => line.from_scope_id))) {
        const lines = moving.filter((line) => line.from_scope_id === sourceId);
        await writeStockOrderEventTx(client, { event: 'commitment_scope_remapped', actor, scopeId: sourceId, reason,
            before: { scope_id: sourceId, norm_slab_id: lines[0].from_norm_slab_id, commitments: lines.map((line) => commitmentAuditState(line, false)) },
            after: { target_scope_ids: ascending(unique(lines.map((line) => line.to_scope_id))), fingerprint: plan.fingerprint,
                acknowledge_baseline_loss: plan.acknowledge_baseline_loss, commitments: lines.map((line) => commitmentAuditState(line, true)) } });
    }
    return { moved: moving.length, commitment_ids: moving.map((line) => line.commitment_id) };
};

/** For the norm service (requested integration; norm.service.js does not call it
 * yet): the commitment plan of a COMPLETE proposed slab layout of one norm
 * product, across every showroom. layout is [{id, min_weight, max_weight}] with
 * id 0 for a new slab. Call it under the capacity gate in the transaction that
 * saves the layout, return its preview and fingerprint to the editor, and on
 * save apply it with applyCommitmentRemapPlanTx before parking the affected
 * scopes. A destination scope must exist and not be inactive; it need not match
 * its current slab, because the layout change parks it for re-review, and
 * reviewCapacityScope then carries each baseline to the new interval. */
export const planSlabLayoutRemapTx = async (client, { productId, layout, acknowledgeBaselineLoss = false }) => {
    const id = numericId(productId, 'Norm product ID');
    const invalid = () => capacityFailure('REMAP_LAYOUT_INVALID', 'Provide the complete proposed slab layout of the norm product.', { product_id: id }, 422);
    if (!Array.isArray(layout)) throw invalid();
    const proposed = layout.map((slab) => ({ id: Number(slab?.id ?? 0), min_weight: Number(slab?.min_weight), max_weight: Number(slab?.max_weight) }));
    const known = proposed.filter((slab) => slab.id > 0).map((slab) => slab.id);
    if (proposed.some((slab) => !Number.isSafeInteger(slab.id) || slab.id < 0 || !Number.isFinite(slab.min_weight) || !Number.isFinite(slab.max_weight)
        || slab.min_weight < 0 || slab.max_weight < slab.min_weight) || new Set(known).size !== known.length) throw invalid();
    const product = await client.query(`SELECT id,main_category FROM inventory.stock_norm_products WHERE id=$1`, [id]);
    if (!product.rowCount) throw capacityFailure('NORM_MISSING', 'Norm product not found.', { product_id: id }, 404);
    const mainCategory = category(product.rows[0].main_category);
    if (!mainCategory) throw capacityFailure('NORM_PRODUCT_INELIGIBLE', 'This norm category is not supported for ordering.', { product_id: id });
    const { rows: scopes } = await client.query(`SELECT s.* FROM inventory.order_capacity_scopes s JOIN inventory.stock_norm_slabs n ON n.id=s.norm_slab_id
        WHERE n.product_id=$1 ORDER BY s.id FOR UPDATE OF s`, [id]);
    const commitments = await outstandingCommitmentsTx(client, scopes.map((scope) => Number(scope.id)));
    const holding = unique(commitments.map((row) => Number(row.scope_id)));
    const sources = scopes.filter((scope) => holding.includes(Number(scope.id)));
    const plan = await planCommitmentRemapTx(client, { productId: id, basis: measurementBasis(mainCategory), layout: slabLayout(id, proposed),
        sources, destinations: scopes, commitments, usableDestinations: false, acknowledgeBaselineLoss });
    return { ...plan, source_scope_ids: sources.map((scope) => Number(scope.id)) };
};

/* Scope re-review with outstanding commitments. Allowed only when the reviewed
   source bucket stays the same and every commitment still belongs to the slab;
   each baseline is carried to the new interval (unchanged, extended from its
   certified snapshot, or cleared only when acknowledged). Returns the lines
   for writeCommitmentBaselinesTx and the capacity_scope_reviewed audit event. */
const rebaseScopeCommitmentsTx = async (client, { prior, next, branchId, slabs, slabId, basis, acknowledge }) => {
    const commitments = await outstandingCommitmentsTx(client, [prior.id]);
    if (!commitments.length) return [];
    const scopeId = Number(prior.id);
    if (!sameSourceBucket(next, prior)) {
        throw capacityFailure('COMMITMENT_MAPPING_REVIEW', 'Outstanding commitments count against this scope’s reviewed source product. Keep the same source product and columns, or remap the commitments first.', { scope_id: scopeId });
    }
    const layout = slabLayout(Number(next.norm_product_id), slabs);
    const placed = [], misplaced = [];
    for (const row of commitments) {
        const place = placeCommitment(row, { productId: next.norm_product_id, basis, layout });
        if (place.code) misplaced.push({ ...place.details, code: place.code });
        else if (place.slabId !== Number(slabId)) misplaced.push({ ...place.details, code: 'COMMITMENT_OUTSIDE_SLAB', norm_slab_id: place.slabId });
        else placed.push({ row, place });
    }
    if (misplaced.length) {
        throw capacityFailure('COMMITMENT_MAPPING_REVIEW', 'Some outstanding commitments no longer belong to this slab. Remap them before reviewing the scope.', { scope_id: scopeId, lines: misplaced });
    }
    const pending = await pendingReceiptOrdersTx(client, ascending(unique(commitments.map((row) => Number(row.order_id)))));
    if (pending.length) {
        throw capacityFailure('SCOPE_REVIEW_RECEIPTS_UNRESOLVED', 'Verify, reconcile or reject pending received pieces before reviewing a scope that holds their commitments.', { scope_id: scopeId, order_ids: pending });
    }
    const resolve = baselineResolver(client, Number(branchId));
    const lines = [];
    for (const { row, place } of placed) lines.push(plannedLine(row, place, prior, prior, await resolve(row, prior, next)));
    const losses = lines.filter((line) => line.baseline_mode === 'unavailable');
    if (losses.length && acknowledge !== true) {
        const pcs = losses.reduce((sum, line) => sum + line.remaining_pcs, 0);
        throw capacityFailure('SCOPE_REVIEW_BASELINE_WOULD_BE_LOST',
            `Starting stock for ${losses.length} commitment${losses.length === 1 ? '' : 's'} (${pcs} pcs) cannot be proven for the new slab interval. Acknowledge this to review the scope anyway; their receipts will then need independent evidence.`,
            { scope_id: scopeId, commitment_ids: losses.map((line) => line.commitment_id), pcs });
    }
    return lines;
};

/** POST /capacity/scopes/:scopeId/remap {target_norm_slab_id?, reason, apply, expected_fingerprint, acknowledge_baseline_loss?}
 * Moves a scope's outstanding commitments to the reviewed scopes of the slabs
 * they belong to in the same showroom and norm product. Without a target each
 * line goes to the slab its measurement falls in (a line of this scope's own
 * slab stays; review the scope for it); with a target every line must fall in
 * that slab. Blocked lines or pending receipts move nothing. Preview is the
 * default; apply needs the unchanged fingerprint, and a baseline that can no
 * longer be proven needs acknowledge_baseline_loss, which is part of it. */
export const remapScopeCommitments = async (scopeId, input = {}, actor) => {
    assertCapacityReviewer(actor);
    const sourceId = numericId(scopeId, 'Scope ID');
    const blankTarget = input.target_norm_slab_id == null || (typeof input.target_norm_slab_id === 'string' && !input.target_norm_slab_id.trim());
    const targetSlabId = blankTarget ? null : numericId(input.target_norm_slab_id, 'Target norm slab');
    const reason = note(input.reason);
    const client = await pool.connect();
    try {
        await client.query('BEGIN'); await lockCapacityTx(client);
        const found = await client.query('SELECT * FROM inventory.order_capacity_scopes WHERE id=$1 FOR UPDATE', [sourceId]);
        if (!found.rowCount) throw capacityFailure('CAPACITY_SCOPE_NOT_FOUND', 'Capacity scope not found.', { scope_id: sourceId }, 404);
        const source = found.rows[0];
        const branch = await branchForOrderTx(client, source.branch_id, actor, true);
        if (targetSlabId != null && Number(source.norm_slab_id) === targetSlabId) throw capacityFailure('REMAP_TARGET_SAME_SCOPE', 'Choose a different norm slab to move these commitments to.', { scope_id: sourceId }, 422);
        const { rows: slabRows } = await client.query(`SELECT n.id,n.product_id,n.min_weight,n.max_weight,p.main_category,p.is_active AS product_active,
                COALESCE(p.norm_type,'product') AS norm_type
            FROM inventory.stock_norm_slabs n JOIN inventory.stock_norm_products p ON p.id=n.product_id
            WHERE n.product_id=(SELECT product_id FROM inventory.stock_norm_slabs WHERE id=$1) ORDER BY n.min_weight,n.id`, [source.norm_slab_id]);
        if (!slabRows.length) throw capacityFailure('NORM_MISSING', 'The scope’s norm slab was not found.', { norm_slab_id: Number(source.norm_slab_id) }, 404);
        const productId = Number(slabRows[0].product_id);
        if (targetSlabId != null && !slabRows.some((slab) => Number(slab.id) === targetSlabId)) {
            const other = await client.query('SELECT product_id FROM inventory.stock_norm_slabs WHERE id=$1', [targetSlabId]);
            if (!other.rowCount) throw capacityFailure('NORM_MISSING', 'The target norm slab was not found.', { norm_slab_id: targetSlabId }, 404);
            throw capacityFailure('REMAP_NORM_PRODUCT_MISMATCH', 'Commitments can move only to a slab of their own norm product.', { scope_id: sourceId, norm_slab_id: targetSlabId });
        }
        const mainCategory = category(slabRows[0].main_category);
        if (!slabRows[0].product_active || slabRows[0].norm_type !== 'product' || !mainCategory) {
            throw capacityFailure('NORM_PRODUCT_INELIGIBLE', 'Commitments can move only between slabs of an active PCS norm product.', { scope_id: sourceId, product_id: productId });
        }
        const basis = measurementBasis(mainCategory);
        const layout = slabLayout(productId, slabRows);
        const { rows: destinations } = await client.query(`SELECT * FROM inventory.order_capacity_scopes
            WHERE branch_id=$1 AND norm_slab_id=ANY($2::int[]) AND id<>$3 ORDER BY id FOR UPDATE`, [branch.id, layout.map((slab) => slab.id), sourceId]);
        let target = null;
        if (targetSlabId != null) {
            target = destinations.find((scope) => Number(scope.norm_slab_id) === targetSlabId);
            if (!target) throw capacityFailure('CAPACITY_SCOPE_NOT_REVIEWED', 'Review the target slab’s stock scope for this showroom first.', { branch_id: Number(branch.id), norm_slab_id: targetSlabId });
            if (!scopeMatchesSlab(target, layout.find((slab) => slab.id === targetSlabId), basis)) {
                throw capacityFailure('CAPACITY_SCOPE_REVIEW_REQUIRED', 'The target scope no longer matches its norm slab. Review it before moving commitments.', { scope_id: Number(target.id) });
            }
            if (target.stock_category_value !== source.stock_category_value) {
                throw capacityFailure('STOCK_CATEGORY_MISMATCH', 'Commitments can move only to a scope of the same stock category.', { scope_id: sourceId, target_scope_id: Number(target.id) });
            }
        }
        const commitments = await outstandingCommitmentsTx(client, [sourceId]);
        if (!commitments.length) throw capacityFailure('REMAP_NOTHING_OUTSTANDING', 'This scope has no outstanding commitments to move.', { scope_id: sourceId });
        const plan = await planCommitmentRemapTx(client, { productId, basis, layout, sources: [source], destinations, commitments, targetSlabId,
            usableDestinations: true, acknowledgeBaselineLoss: input.acknowledge_baseline_loss === true });
        const context = { scope_id: sourceId, ...(target ? { target_scope_id: Number(target.id) } : {}) };
        if (plan.blocked.length) throw remapBlockedFailure(plan, context, targetSlabId != null);
        if (plan.pending_receipt_order_ids.length) {
            throw capacityFailure('REMAP_RECEIPTS_UNRESOLVED', 'Verify, reconcile or reject pending received pieces before moving these commitments.',
                { scope_id: sourceId, order_ids: plan.pending_receipt_order_ids });
        }
        const moving = plan.lines.filter((line) => line.moves);
        if (!moving.length) {
            throw capacityFailure('REMAP_NOTHING_TO_MOVE', 'Every outstanding commitment already belongs to this scope’s slab. Review the scope instead.', { scope_id: sourceId });
        }
        const targetIds = ascending(unique(moving.map((line) => line.to_scope_id)));
        const totals = await client.query(`SELECT scope_id,COALESCE(SUM(committed_pcs-cancelled_pcs-reflected_pcs),0)::int AS pcs
            FROM inventory.order_commitments WHERE scope_id=ANY($1::bigint[]) GROUP BY scope_id`, [targetIds]);
        const targets = targetIds.map((id) => {
            const scope = destinations.find((candidate) => Number(candidate.id) === id);
            const slab = layout.find((candidate) => candidate.id === Number(scope.norm_slab_id));
            const before = Number(totals.rows.find((row) => Number(row.scope_id) === id)?.pcs ?? 0);
            const pcs = moving.filter((line) => line.to_scope_id === id).reduce((sum, line) => sum + line.remaining_pcs, 0);
            return { scope_id: id, norm_slab_id: slab.id, min_weight: slab.min_weight, max_weight: slab.max_weight, is_top: slab.max_weight === slab.top_weight,
                moving_pcs: pcs, outstanding_before: before, outstanding_after: before + pcs };
        });
        const summary = {
            scope_id: sourceId, branch_id: Number(branch.id), source_norm_slab_id: Number(source.norm_slab_id), target_norm_slab_id: targetSlabId,
            outstanding_pcs: moving.reduce((sum, line) => sum + line.remaining_pcs, 0),
            staying_pcs: plan.lines.filter((line) => !line.moves).reduce((sum, line) => sum + line.remaining_pcs, 0),
            targets,
            ...(targets.length === 1 ? { target_scope_id: targets[0].scope_id, target_outstanding_before: targets[0].outstanding_before, target_outstanding_after: targets[0].outstanding_after } : {}),
            baseline_loss: { commitments: plan.baseline_loss_commitment_ids.length, pcs: plan.baseline_loss_pcs },
            requires_acknowledgement: plan.baseline_loss_commitment_ids.length > 0,
            acknowledge_baseline_loss: plan.acknowledge_baseline_loss,
            fingerprint: plan.fingerprint,
            commitments: plan.lines.map(publicLine),
        };
        if (input.apply !== true) { await client.query('COMMIT'); return { dry_run: true, ...summary }; }
        if (summary.requires_acknowledgement && !plan.acknowledge_baseline_loss) throw baselineLossFailure(plan, { scope_id: sourceId });
        if (input.expected_fingerprint !== plan.fingerprint) {
            throw capacityFailure('REMAP_PREVIEW_CHANGED', 'The commitments or scopes changed since the preview. Preview the remap again.', { scope_id: sourceId });
        }
        const applied = await applyCommitmentRemapPlanTx(client, { plan, actor, reason, expectedFingerprint: input.expected_fingerprint });
        await client.query('COMMIT');
        return { dry_run: false, moved: applied.moved, ...summary };
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw schemaError(error); }
    finally { client.release(); }
};

/** Capacity per norm slab and showroom for norm management (consumed by W5-04).
 * The caller owns a REPEATABLE READ READ ONLY transaction; this takes no gate
 * and no row lock. Returns {slab_id: {branch_id: cell}}. A blocked cell keeps
 * allowance and over_norm null; stock is null unless verified; commitments and
 * commitments_complete are null without a scope. For every existing scope the
 * obligation checks run whatever blocked the cell earlier (one batch for all
 * showrooms, as is source health), and commitments_complete is false while one
 * fails: unreconciled legacy orders or commitments on a changed scope of the
 * same source bucket.
 * matching_vendor_items uses the vendor-candidate predicate of
 * getNormVendorOptionsTx. */
export const readScopeCapacityMap = async (client, { branchIds = [], slabIds = [], now = new Date() } = {}) => {
    const branches = ascending(unique((branchIds || []).map((value) => numericId(value, 'Branch ID'))));
    const slabs = ascending(unique((slabIds || []).map((value) => numericId(value, 'Norm slab'))));
    if (!branches.length || !slabs.length) return {};
    // ROSTER read: production core.v_active_branches has no is_active filter.
    const { rows: roster } = await client.query('SELECT id,code,name,active_since FROM core.v_active_branches WHERE id=ANY($1::int[]) AND is_active=TRUE', [branches]);
    const rosterById = new Map(roster.map((branch) => [Number(branch.id), branch]));
    const { rows: cells } = await client.query(`SELECT b.id AS branch_id,n.id AS slab_id,n.product_id,n.min_weight,n.max_weight,
            p.main_category,p.is_active AS product_active,COALESCE(p.norm_type,'product') AS norm_type,
            (SELECT MAX(t.max_weight) FROM inventory.stock_norm_slabs t WHERE t.product_id=n.product_id) AS top_weight,
            v.norm_pcs,s.id AS scope_id,oc.pcs AS commitments,
            ${warehouseBranchSql('b.id')} AS warehouse
        FROM unnest($1::int[]) AS b(id) CROSS JOIN inventory.stock_norm_slabs n
        JOIN inventory.stock_norm_products p ON p.id=n.product_id
        LEFT JOIN inventory.stock_norm_values v ON v.slab_id=n.id AND v.branch_id=b.id
        LEFT JOIN inventory.order_capacity_scopes s ON s.branch_id=b.id AND s.norm_slab_id=n.id
        LEFT JOIN (SELECT scope_id,SUM(committed_pcs-cancelled_pcs-reflected_pcs)::int AS pcs FROM inventory.order_commitments
            WHERE scope_id IN (SELECT id FROM inventory.order_capacity_scopes WHERE branch_id=ANY($1::int[]) AND norm_slab_id=ANY($2::int[]))
            GROUP BY scope_id) oc ON oc.scope_id=s.id
        WHERE n.id=ANY($2::int[]) ORDER BY n.id,b.id`, [branches, slabs]);
    const { rows: scopeRows } = await client.query(`SELECT * FROM inventory.order_capacity_scopes
        WHERE branch_id=ANY($1::int[]) AND norm_slab_id=ANY($2::int[]) ORDER BY id`, [branches, slabs]);
    const scopes = new Map(scopeRows.map((scope) => [Number(scope.id), scope]));
    const today = businessDay(now);
    /* Owner rule (1-Oct-2026): an active, trading warehouse orders any quantity, so its
       cells are never judged against norm, scope, stock or obligations, and its scopes
       are left out of the obligation batch. An inactive or not-yet-trading warehouse
       keeps the roster refusals below. */
    const tradingWarehouses = new Set(cells.filter((row) => row.warehouse === true).map((row) => Number(row.branch_id))
        .filter((id) => rosterById.has(id) && rosterById.get(id).active_since && day(rosterById.get(id).active_since) <= today));
    // Obligations are evaluated for every existing scope, independent of the other
    // checks, in one batch for all showrooms (each scope judged for its own), so
    // commitments_complete is always measured and a page click costs two queries.
    const evaluated = scopeRows.filter((scope) => !tradingWarehouses.has(Number(scope.branch_id)));
    const obligations = new Map();
    if (evaluated.length) {
        const { broken, legacy } = await scopeObligationFailuresTx(client, { scopes: evaluated });
        for (const scope of evaluated) obligations.set(Number(scope.id), broken.get(Number(scope.id)) || legacy.get(Number(scope.id)) || null);
    }
    const { rows: peerRows } = await client.query(`SELECT s.* FROM inventory.order_capacity_scopes s WHERE s.branch_id=ANY($1::int[])
        AND (s.state='active' OR EXISTS (SELECT 1 FROM inventory.order_commitments c WHERE c.scope_id=s.id AND c.committed_pcs>c.cancelled_pcs+c.reflected_pcs))
        ORDER BY s.id`, [branches]);
    const measure = `(CASE WHEN ${categorySql('np.main_category')}='diamond-jewellery' THEN p.diamond_carat ELSE p.net_weight END)`;
    const { rows: vendorRows } = await client.query(`SELECT n.id AS slab_id,COUNT(p.id)::int AS items
        FROM inventory.stock_norm_slabs n
        JOIN inventory.stock_norm_products np ON np.id=n.product_id
        JOIN inventory.vendor_product_norm_mappings m ON m.norm_product_id=n.product_id AND m.is_active=TRUE
        JOIN vendors.products p ON p.id=m.vendor_product_id AND p.vendor_id=m.vendor_id
        JOIN vendors.accounts a ON a.id=p.vendor_id
        WHERE n.id=ANY($1::int[]) AND a.is_active=TRUE AND p.status='approved' AND p.master_category=${categorySql('np.main_category')}
          AND p.stock_pcs>0 AND p.stock_pcs::text ~ '^[0-9]+$' AND ${measure}::text ~ ${MEASUREMENT_PATTERN}
          AND ${slabContainsSql(measure, 'n', slabIsTopSql('n'))}
          AND NOT EXISTS (SELECT 1 FROM inventory.stock_norm_slabs other WHERE other.product_id=n.product_id AND other.id<>n.id
              AND ${slabContainsSql(measure, 'other', slabIsTopSql('other'))})
        GROUP BY n.id`, [slabs]);
    const vendorItems = new Map(vendorRows.map((row) => [Number(row.slab_id), Number(row.items)]));
    const sources = await readBranchesSourceHealthTx(client, branches.filter((id) => rosterById.has(id)), now);
    const map = {};
    for (const row of cells) {
        const branchId = Number(row.branch_id), slabId = Number(row.slab_id);
        const branch = rosterById.get(branchId) || null;
        const scope = row.scope_id == null ? null : scopes.get(Number(row.scope_id)) || null;
        const obligation = scope ? obligations.get(Number(scope.id)) ?? null : null;
        /* Product eligibility is not a norm limit: an inactive or non-PCS norm product stays
           NORM_PRODUCT_INELIGIBLE for a warehouse too (below), exactly as the drawer refuses it. */
        const eligible = row.product_active && row.norm_type === 'product' && Boolean(category(row.main_category));
        if (tradingWarehouses.has(branchId) && eligible) {
            /* Owner rule (1-Oct-2026): a trading warehouse's cell is never blocked and has no
               allowance or over-norm. Its norm, fresh verified stock and commitments stay as
               information; reconciliation makes no difference, so commitments_complete is true. */
            const health = scopeHealth(scope, branch, sources.get(branchId) || null, now, null);
            map[slabId] ??= {};
            map[slabId][branchId] = {
                scope_id: scope ? Number(scope.id) : null,
                health,
                state: 'ready',
                norm: numberOrNull(row.norm_pcs),
                stock: ['ready', 'confirmed_zero', 'interim'].includes(health.state) ? Number(scope.stock_pcs) : null,
                commitments: scope ? Number(row.commitments ?? 0) : null,
                commitments_complete: true,
                blocked_code: null,
                blocked_message: null,
                matching_vendor_items: vendorItems.get(slabId) ?? 0,
                ...WAREHOUSE_CAPACITY,
            };
            continue;
        }
        let capacity = null, blocked = null;
        try {
            if (!branch) throw capacityFailure('BRANCH_UNMAPPED', 'The branch is not in the active branch roster.', { branch_id: branchId });
            if (!branch.active_since || day(branch.active_since) > today) throw capacityFailure('BRANCH_NOT_TRADING', 'This branch is registered but has not started trading.', { branch_id: branchId });
            const mainCategory = category(row.main_category);
            if (!row.product_active || row.norm_type !== 'product' || !mainCategory) throw capacityFailure('NORM_PRODUCT_INELIGIBLE', 'Only active product PCS norms support ordering.', { slab_id: slabId });
            if (row.norm_pcs == null) throw capacityFailure('NORM_MISSING', 'Norm is not configured.', { slab_id: slabId });
            if (Number(row.norm_pcs) === 0) throw capacityFailure('NORM_ZERO', 'Norm is configured as zero.', { slab_id: slabId });
            if (!scope) throw capacityFailure('CAPACITY_SCOPE_NOT_REVIEWED', 'This branch and norm slab need a reviewed stock-source scope.', { slab_id: slabId });
            if (!scopeMatchesSlab(scope, row, measurementBasis(mainCategory))) throw capacityFailure('CAPACITY_SCOPE_REVIEW_REQUIRED', 'The norm slab or measurement basis changed. Review its stock scope before ordering.', { scope_id: Number(scope.id) });
            if (scope.stock_category_value !== mainCategory) throw capacityFailure('STOCK_CATEGORY_MISMATCH', 'The reviewed stock category does not match the norm product.', { scope_id: Number(scope.id) });
            assertSourceScopePeers(scope, peerRows.filter((peer) => Number(peer.branch_id) === branchId));
            if (obligation) throw obligation;
            capacity = currentScopeCapacity({ ...scope, norm_pcs: row.norm_pcs }, branch, Number(row.commitments ?? 0));
        } catch (error) {
            if (error?.status !== 409) throw error;
            blocked = { code: error.code, message: error.message };
        }
        map[slabId] ??= {};
        map[slabId][branchId] = {
            scope_id: scope ? Number(scope.id) : null,
            health: scopeHealth(scope, branch, sources.get(branchId) || null, now, blocked?.code || null),
            state: capacityDecisionState(capacity, blocked),
            norm: numberOrNull(row.norm_pcs),
            stock: capacity ? capacity.stock : null,
            commitments: scope ? Number(row.commitments ?? 0) : null,
            // Null without a scope (nothing to evaluate); otherwise false while any obligation check fails.
            commitments_complete: scope ? !obligation : null,
            allowance: capacity ? capacity.allowance : null,
            over_norm: capacity ? capacity.over_norm : null,
            blocked_code: blocked?.code ?? null,
            blocked_message: blocked?.message ?? null,
            matching_vendor_items: vendorItems.get(slabId) ?? 0,
        };
    }
    return map;
};
