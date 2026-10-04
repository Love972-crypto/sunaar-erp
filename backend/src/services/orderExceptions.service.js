/* ───────────────────────────────────────────────────────────────────────
   Order and receipt exception queue (W5-02, RCPT-04).

   GET /api/vendors/orders/exceptions, /exceptions/summary and
   /exceptions/export.xlsx all read ONE statement built here: a UNION ALL of
   grouped queries, one per exception type, filtered once, inside one
   REPEATABLE READ READ ONLY snapshot. The list total, the summary counts and
   the export rows therefore always agree for the same filters. No per-row
   LATERAL subquery reads a table.

   Types, and what takes a row out of the queue:
     completed_unreceived            completed order with outstanding pieces        → receipts reflected in stock
     receipt_exception               receipt in state 'exception'                   → verify, reject or resolve
     receipt_awaiting_verification   receipt 'recorded'                             → verify or reject
     receipt_awaiting_stock_proof    receipt 'verified', pieces not yet reflected   → stock proof reconciles it (overdue after 2 days from verified_at)
     legacy_commitment_missing       obligation-holding order line with no commitment → legacy review
     commitment_scope_drift          outstanding commitment on a changed norm scope → scope remap
     cap_rejection                   order_capacity_rejected audit events           (last 90 days)
     advance_direct_done             advance order marked done directly by an admin (last 90 days)
     advance_cancelled_after_ho      advance order cancelled after vendor dispatch  (last 90 days)
     cancellation_requested          post-confirmation cancellation awaiting a decision → approver finalises or declines

   Overdue view (W10-07, owner decision OQ-17): an order is overdue when it is
   not confirmed within 2 days of sending, not delivered (dispatched) within
   15 days of confirmation, or its receipt is not verified within 2 days of
   arrival. Those three thresholds are ORDER_AGEING_SLA_DAYS
   (vendorOrder.rules.js), the constant the ageing grids use. A fourth
   deadline joined them on 21-Sep (GAP-01 part 2, OWNER_DECISIONS batch 15): a
   VERIFIED receipt whose pieces are still not reflected in stock is overdue
   after 2 whole IST days measured from verified_at, held in the local
   STOCK_PROOF_SLA_DAYS and deliberately kept OUT of ORDER_AGEING_SLA_DAYS,
   because the ageing grid's single sent_at rule is a 19-Sep owner answer and
   keeps its three stages. Every one of them is compared the same way: whole
   IST calendar days since the basis time, overdue when the age is GREATER
   than the SLA. Every row of a type with an SLA carries sla { days, overdue } and
   the summary counts overdue rows per type. Two more types exist only for
   the overdue view, because a sent or confirmed order is normal pipeline
   work until it passes its SLA:
     vendor_confirmation_overdue     sent order not confirmed within the SLA        → vendor confirms, or head office cancels
     vendor_dispatch_overdue         confirmed order not dispatched within the SLA  → vendor dispatches, or head office completes
   ?overdue=true with no type lists every SLA-bearing type (these two plus
   receipts awaiting verification and receipts awaiting stock proof) and keeps
   only overdue rows; any of them can also be asked for by name. The default
   queue is unchanged.

   Owner-facing names (owner answer D-Order-exceptions-VendorO-7, 19-Sep):
   every type belongs to one tab, and the tab's name is the type's label in
   the tabs, the summary, the export workbook and each row's type_label.
   Receipt issues holds receipt_exception and receipt_awaiting_verification;
   Advance orders holds both advance-order types. The summary also returns
   `tabs`: each tab's counts are the server's sums of its types' counts from
   the same snapshot, so the screen never adds counts itself.

   Order-line facts (owner answer D-Order-exceptions-VendorO-8, 19-Sep): the
   rows about order lines (legacy_commitment_missing, commitment_scope_drift,
   cap_rejection) carry details.line: the first affected line's number on its
   order, the lines the row covers, the product and slab, and the showroom's
   norm and incoming pieces for that slab (a cap rejection adds the pieces
   asked for and the allowance the refusal recorded). Rows keep their
   grouping, so every count is unchanged; a fact the source does not record
   is null, never 0.

   Visibility (spec): approvers (super_admin, admin, inventory) see every row;
   showroom roles (manager, branch_manager, floor_manager) see only rows of
   their own showrooms, read-only. One refinement, decided here so that no
   row links to a page its viewer cannot open: inventory reaches an order page
   only inside the order list scope (vendorOrder.service.js appendBranchScope:
   replacement orders, orders sent for approval, own showrooms), so for
   inventory the rows whose action opens the order page follow that scope.
   Capacity-review and advance-order rows stay all-showroom for inventory.
   The overdue and cancellation-request types also open the order page; they
   apply the same inventory order scope inside their own part (orderPageScope),
   binding the same placeholder, so the scope condition is written once.
   The ageing grid and list export use the same order scope, so their counts
   agree with the queue for every viewer. A source table that does not exist yet
   (migration not applied) makes its types unavailable: reported as such with
   a null count, never as zero.
   ─────────────────────────────────────────────────────────────────────── */
import { pool } from '../config/db.js';
import { capacityFailure, NON_COMMITTING_ORDER_STATUSES } from './orderCapacity.rules.js';
import { attributionJoinSql, legacyLineDisposedSql, replacementOrderSql, warehouseBranchSql } from './orderCapacity.service.js';
import { ORDER_AGEING_SLA_DAYS, ORDER_APPROVER_ROLES, ORDER_SHOWROOM_ROLES } from './vendorOrder.rules.js';
import { RECEIPT_REASON_LABELS } from './stockReceipt.service.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import { EXPORT_ROW_LIMIT, buildReportWorkbook, exportTooLarge, formatIstDateTime } from './vendorOrder.service.js';

/* Event-sourced types have no closing state; they list the recent window. */
export const EXCEPTION_EVENT_WINDOW_DAYS = 90;

export const EXCEPTION_TYPES = Object.freeze([
    'completed_unreceived',
    'receipt_exception',
    'receipt_awaiting_verification',
    'receipt_awaiting_stock_proof',
    'legacy_commitment_missing',
    'commitment_scope_drift',
    'cap_rejection',
    'advance_direct_done',
    'advance_cancelled_after_ho',
    'cancellation_requested',
]);
/* Types of the overdue view only (see the header): never in the default queue. */
export const EXCEPTION_OVERDUE_TYPES = Object.freeze([
    'vendor_confirmation_overdue',
    'vendor_dispatch_overdue',
]);
/* Every type a filter may name. */
export const ALL_EXCEPTION_TYPES = Object.freeze([...EXCEPTION_TYPES, ...EXCEPTION_OVERDUE_TYPES]);

/* Owner SLAs (OQ-17), in whole IST days, from the shared ageing constant. */
const CONFIRM_SLA_DAYS = ORDER_AGEING_SLA_DAYS.confirm_after_send;
const DISPATCH_SLA_DAYS = ORDER_AGEING_SLA_DAYS.deliver_after_confirm;
const VERIFY_SLA_DAYS = ORDER_AGEING_SLA_DAYS.verify_after_arrival;
/* Receipt stock proof (GAP-01 part 2; owner decision relayed 21-Sep-2026, and
   recorded as batch 15 in OWNER_DECISIONS_2026-09-14.md): 2 whole IST days
   measured from the receipt's verified_at, which is already this type's
   basis_at. Deliberately a LOCAL constant and NOT a fourth entry in
   ORDER_AGEING_SLA_DAYS: the ageing grid's single sent_at rule is a 19-Sep
   owner answer and must keep its three stages. The ground for two days is
   mechanical, not an owner ageing figure: the stock fetch runs daily, so two
   days means at least two fetches have passed without the tag appearing. */
const STOCK_PROOF_SLA_DAYS = 2;
const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;

/* source: which tables a type reads (see readSources). requires: a column
   fact the type also needs (readSources reads it; a vendors-schema.sql that
   was not re-run leaves the type unavailable, never an SQL error). ownerRole:
   an existing role string, never renamed. windowDays: only event-sourced
   types. slaDays: the owner SLA its age is held to, or null when no threshold
   applies. tab: the owner's tab the type is listed under; label is that
   tab's name (EXCEPTION_TAB_LABELS). The overdue types read vendors.orders
   and outstanding commitments, which come with the approved capacity
   migration; each is a tab of its own. */
export const EXCEPTION_TAB_LABELS = Object.freeze({
    no_verified_receipt: 'No verified receipt',
    receipt_issues: 'Receipt issues',
    waiting_for_stock_fetch: 'Waiting for stock fetch',
    old_orders_to_review: 'Old orders to review',
    mapping_issues: 'Mapping issues',
    cap_rejections: 'Cap rejections',
    advance_orders: 'Advance orders',
    cancellation_requests: 'Cancellation requests',
    vendor_confirmation_overdue: `Not confirmed within ${plural(CONFIRM_SLA_DAYS, 'day')} of sending`,
    vendor_dispatch_overdue: `Not dispatched within ${plural(DISPATCH_SLA_DAYS, 'day')} of confirmation`,
});
/* detail: the type's own precise name, used only where a merged tab must say
   which of its parts a note is about (the export's coverage warning). */
const typeMeta = (tab, rest) => Object.freeze({ tab, label: EXCEPTION_TAB_LABELS[tab], detail: EXCEPTION_TAB_LABELS[tab], ...rest });
export const EXCEPTION_TYPE_META = Object.freeze({
    completed_unreceived:          typeMeta('no_verified_receipt', { detail: 'Completed, not received', source: 'commitments', ownerRole: 'inventory', windowDays: null, slaDays: null }),
    receipt_exception:             typeMeta('receipt_issues', { detail: 'Receipt exception', source: 'receipts', ownerRole: 'inventory', windowDays: null, slaDays: null }),
    receipt_awaiting_verification: typeMeta('receipt_issues', { detail: 'Receipt awaiting verification', source: 'receipts', ownerRole: 'inventory', windowDays: null, slaDays: VERIFY_SLA_DAYS }),
    receipt_awaiting_stock_proof:  typeMeta('waiting_for_stock_fetch', { detail: 'Receipt awaiting stock proof', source: 'receipts', ownerRole: 'inventory', windowDays: null, slaDays: STOCK_PROOF_SLA_DAYS }),
    legacy_commitment_missing:     typeMeta('old_orders_to_review', { detail: 'Order lines without commitments', source: 'commitments', ownerRole: 'inventory', windowDays: null, slaDays: null }),
    commitment_scope_drift:        typeMeta('mapping_issues', { detail: 'Commitments on a changed norm scope', source: 'scopes', ownerRole: 'inventory', windowDays: null, slaDays: null }),
    cap_rejection:                 typeMeta('cap_rejections', { detail: 'Capacity rejection', source: 'events', ownerRole: 'inventory', windowDays: EXCEPTION_EVENT_WINDOW_DAYS, slaDays: null }),
    advance_direct_done:           typeMeta('advance_orders', { detail: 'Advance order marked done directly', source: 'advance', ownerRole: 'admin', windowDays: EXCEPTION_EVENT_WINDOW_DAYS, slaDays: null }),
    advance_cancelled_after_ho:    typeMeta('advance_orders', { detail: 'Advance order cancelled after vendor dispatch', source: 'advance', ownerRole: 'inventory', windowDays: EXCEPTION_EVENT_WINDOW_DAYS, slaDays: null }),
    vendor_confirmation_overdue:   typeMeta('vendor_confirmation_overdue', { source: 'commitments', ownerRole: 'inventory', windowDays: null, slaDays: CONFIRM_SLA_DAYS }),
    vendor_dispatch_overdue:       typeMeta('vendor_dispatch_overdue', { source: 'commitments', ownerRole: 'inventory', windowDays: null, slaDays: DISPATCH_SLA_DAYS }),
    cancellation_requested:        typeMeta('cancellation_requests', { detail: 'Cancellation awaiting a decision', source: 'commitments', requires: 'order_cancellation_requests', ownerRole: 'inventory', windowDays: null, slaDays: null }),
});
/* Types whose rows are about order lines and carry details.line (VO-8). */
export const EXCEPTION_LINE_TYPES = Object.freeze(['legacy_commitment_missing', 'commitment_scope_drift', 'cap_rejection']);
/* The types the overdue view reads when no type is named. */
export const EXCEPTION_SLA_TYPES = Object.freeze(ALL_EXCEPTION_TYPES.filter((type) => EXCEPTION_TYPE_META[type].slaDays != null));

/* Advance-order stages a cancellation needs a disposition from
   (fulfilment.service.js POST_DISPATCH_CANCEL_STAGES; W9-06 moved the
   disposition rule to dispatch). */
export const ADVANCE_CANCELLED_AFTER_DISPATCH_STAGES = Object.freeze(['dispatched', 'received_at_ho', 'sent_to_showroom']);

export const EXCEPTION_REASON_LABELS = Object.freeze({
    ...RECEIPT_REASON_LABELS,
    COMPLETED_UNRECEIVED: 'Marked completed, but pieces are still outstanding: no verified receipt has reflected them in stock.',
    RECEIPT_EXCEPTION: 'The receipt needs review.',
    RECEIPT_AWAITING_VERIFICATION: 'A receipt was recorded and is waiting for physical verification.',
    LEGACY_COMMITMENTS_UNRECONCILED: 'Order lines have no commitment, so ordering for this norm scope stays blocked until they are reviewed.',
    LEGACY_ORDER_BRANCH_UNATTRIBUTED: 'The order has no showroom; a reviewer must attribute one before its lines can be reviewed.',
    COMMITMENT_MAPPING_REVIEW: 'Outstanding commitments sit on a norm scope whose slab or state changed; remap them.',
    NORM_CAP_EXCEEDED: 'The request exceeded the norm allowance.',
    APPROVAL_OVER_NORM: 'Approval was blocked because the norm scope is over norm. Approving it needs an audited approver note of 3 to 1000 characters.',
    APPROVAL_OVER_NORM_PERMISSION_REQUIRED: 'Only an inventory or admin approver can approve an order that is over norm.',
    STOCK_BASIS_INVALID: 'The reviewed stock basis of this norm scope cannot be applied; review the scope again.',
    NORM_MISSING: 'No norm is configured for this product and slab.',
    NORM_ZERO: 'The norm is configured as zero.',
    STOCK_COVERAGE_UNVERIFIED: 'Complete stock coverage was not verified for this norm scope.',
    STOCK_STALE: 'The verified stock snapshot had expired.',
    STOCK_DATE_INVALID: 'The stock snapshot was outside the showroom’s trading period.',
    STOCK_BASELINE_MISMATCH: 'Scope tags did not match the verified stock count.',
    PRODUCT_MAPPING_MISSING: 'The item has no reviewed norm-product mapping.',
    MAPPING_AMBIGUOUS: 'The item matched more than one norm-product mapping.',
    PRODUCT_CATEGORY_MISMATCH: 'The item category does not match its norm product.',
    NORM_PRODUCT_INELIGIBLE: 'The mapped norm product is inactive or incompatible.',
    NORM_AMBIGUOUS: 'More than one norm slab matches the item.',
    MEASUREMENT_UNAVAILABLE: 'The item has no valid measurement for its norm basis.',
    CAPACITY_SCOPE_NOT_REVIEWED: 'The showroom and norm slab need a reviewed stock scope.',
    CAPACITY_SCOPE_REVIEW_REQUIRED: 'The norm slab changed; its stock scope needs review.',
    STOCK_CATEGORY_MISMATCH: 'The reviewed stock category does not match the norm product.',
    BRANCH_UNMAPPED: 'The showroom is not in the active roster.',
    BRANCH_NOT_TRADING: 'The showroom has not started trading.',
    ORDER_BRANCH_REQUIRED: 'No showroom was selected for the order.',
    ORDER_EMPTY: 'The order had no lines.',
    INVALID_QUANTITY: 'An order quantity was invalid.',
    ADVANCE_DIRECT_DONE: 'Marked delivered directly by an admin, not through a recorded receipt; check the receipt reference recorded with it.',
    ADVANCE_CANCELLED_AFTER_HO: 'Cancelled after the vendor dispatched the piece; check the recorded disposition (returned to vendor, kept at HO or moved to showroom stock).',
    VENDOR_CONFIRMATION_OVERDUE: `The vendor has not confirmed this order within ${plural(CONFIRM_SLA_DAYS, 'day')} of it being sent.`,
    VENDOR_DISPATCH_OVERDUE: `The vendor has not dispatched this order within ${plural(DISPATCH_SLA_DAYS, 'day')} of confirming it.`,
    CANCELLATION_REQUESTED: 'A cancellation of this confirmed order was requested; inventory or admin must finalise it with the vendor reference, or decline it.',
});

const reasonLabel = (code) => {
    if (!code) return null;
    if (EXCEPTION_REASON_LABELS[code]) return EXCEPTION_REASON_LABELS[code];
    const words = String(code).toLowerCase().replace(/_/g, ' ');
    return words.charAt(0).toUpperCase() + words.slice(1);
};

const inputFailure = (code, message, details = {}) => capacityFailure(code, message, details, 422);
const csvValues = (value) => [...new Set(String(value ?? '').split(',').map((part) => part.trim()).filter(Boolean))];
const positiveInteger = (value, label, code = 'INVALID_ID') => {
    const raw = String(value ?? '').trim();
    if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 2147483647) throw inputFailure(code, `${label} must be a positive whole number.`);
    return Number(raw);
};

/** Query string → validated queue filters. type and branch_id are csv. */
export const normalizeExceptionFilters = (query = {}) => {
    const types = csvValues(query.type);
    for (const type of types) {
        if (!ALL_EXCEPTION_TYPES.includes(type)) throw inputFailure('EXCEPTION_TYPE_INVALID', `Unknown exception type "${type}".`, { allowed: [...ALL_EXCEPTION_TYPES] });
    }
    const branchValues = csvValues(query.branch_id);
    if (branchValues.length > 200) throw inputFailure('INVALID_ID', 'Choose at most 200 showrooms.');
    const ageRaw = String(query.age_min_days ?? '').trim();
    if (ageRaw && (!/^\d+$/.test(ageRaw) || Number(ageRaw) > 36500)) throw inputFailure('AGE_DAYS_INVALID', 'Minimum age must be a whole number of days.');
    const overdueRaw = String(query.overdue ?? '').trim().toLowerCase();
    if (overdueRaw && !['true', 'false'].includes(overdueRaw)) throw inputFailure('OVERDUE_FILTER_INVALID', 'Overdue must be true or false.');
    const pageRaw = String(query.page ?? '').trim();
    /* true keeps only rows past their owner SLA; with no type named it reads
       every SLA-bearing type (the overdue view). */
    const overdueOnly = overdueRaw === 'true';
    return {
        types: types.length ? types : [...(overdueOnly ? EXCEPTION_SLA_TYPES : EXCEPTION_TYPES)],
        typeFiltered: types.length > 0,
        branchIds: branchValues.map((value) => positiveInteger(value, 'Branch')),
        vendorId: String(query.vendor_id ?? '').trim() ? positiveInteger(query.vendor_id, 'Vendor') : null,
        ageMinDays: ageRaw ? Number(ageRaw) : null,
        overdueOnly,
        page: pageRaw ? positiveInteger(pageRaw, 'Page', 'INVALID_PAGE') : 1,
    };
};

/* Types whose corrective action opens /vendors/orders/:id (see actionFor)
   and whose inventory order scope the shared WHERE applies. The overdue and
   cancellation-request types open it too; each of their rows is exactly one
   order, so they apply the same scope inside their own part (orderPageScope). */
export const EXCEPTION_ORDER_PAGE_TYPES = Object.freeze([
    'completed_unreceived', 'receipt_exception', 'receipt_awaiting_verification', 'receipt_awaiting_stock_proof', 'cap_rejection',
]);

const actorBranchIds = (actor) => (Array.isArray(actor?.branch_ids)
    ? actor.branch_ids.map(Number).filter((id) => Number.isInteger(id) && id > 0)
    : []);

/** Approvers see every row; showroom roles only their showrooms. For
 *  inventory, orderBranchIds narrows order-page rows to the order list scope. */
export const exceptionViewer = (actor) => {
    if (actor?.account_type === 'vendor') {
        throw capacityFailure('EXCEPTION_QUEUE_PERMISSION_REQUIRED', 'Only showroom, inventory or admin users can view order exceptions.', {}, 403);
    }
    if (ORDER_APPROVER_ROLES.includes(actor?.role)) {
        return { approver: true, branchIds: null, orderBranchIds: actor.role === 'inventory' ? actorBranchIds(actor) : null };
    }
    if (ORDER_SHOWROOM_ROLES.includes(actor?.role)) return { approver: false, branchIds: actorBranchIds(actor), orderBranchIds: null };
    throw capacityFailure('EXCEPTION_QUEUE_PERMISSION_REQUIRED', 'Only showroom, inventory or admin users can view order exceptions.', {}, 403);
};

/** Plain-language scope for the screen and the export's Filters sheet. */
export const exceptionScopeLabel = (viewer) => {
    if (!viewer.approver) return 'Your assigned showrooms only (read-only)';
    if (Array.isArray(viewer.orderBranchIds)) {
        return 'All showrooms for capacity-review and advance-order rows; order and receipt rows follow your order list scope (replacement orders, orders sent for approval, and your assigned showrooms)';
    }
    return 'All showrooms';
};

/* Which source tables exist, plus four facts: the post-confirmation
   cancellation request (vendors-schema.sql, W8-02), the advance-order
   disposition and receipt references (orders-schema.sql, W9-06), the norm
   product and value tables (schema.sql) and the order line's product name
   (vendors-schema.sql), the last two read only for details.line. A type whose
   source or required fact is missing is unavailable; a missing line fact only
   leaves its details.line fields null. */
const readSourcesTx = async (client) => (await client.query(`SELECT
        to_regclass('inventory.order_commitments') IS NOT NULL AS commitments,
        (to_regclass('inventory.stock_receipts') IS NOT NULL AND to_regclass('inventory.stock_receipt_lines') IS NOT NULL
            AND to_regclass('inventory.stock_receipt_reconciliations') IS NOT NULL) AS receipts,
        (to_regclass('inventory.order_commitments') IS NOT NULL AND to_regclass('inventory.order_capacity_scopes') IS NOT NULL
            AND to_regclass('inventory.stock_norm_slabs') IS NOT NULL) AS scopes,
        (to_regclass('audit.stock_order_events') IS NOT NULL AND to_regclass('inventory.order_capacity_scopes') IS NOT NULL) AS events,
        (to_regclass('orders.advance_fulfilment') IS NOT NULL AND to_regclass('orders.fulfilment_history') IS NOT NULL) AS advance,
        ((SELECT COUNT(*) FROM information_schema.columns
           WHERE table_schema = 'vendors' AND table_name = 'orders'
             AND column_name IN ('cancellation_requested_at', 'cancellation_request')) = 2) AS order_cancellation_requests,
        ((SELECT COUNT(*) FROM information_schema.columns
           WHERE table_schema = 'orders' AND table_name = 'advance_fulfilment'
             AND column_name IN ('cancel_disposition', 'cancel_disposition_reference', 'done_receipt_reference')) = 3) AS advance_dispositions,
        (to_regclass('inventory.stock_norm_products') IS NOT NULL AND to_regclass('inventory.stock_norm_values') IS NOT NULL) AS norm_facts,
        ((SELECT COUNT(*) FROM information_schema.columns
           WHERE table_schema = 'vendors' AND table_name = 'order_items' AND column_name = 'snapshot_name') = 1) AS order_line_names`)).rows[0];

/* A column fact is read by readSourcesTx on every request; a caller that
   builds a statement from sources without it (the unit fixtures) means the
   current schema, so only an explicit false removes a type or a field. */
const factPresent = (sources, fact) => sources?.[fact] !== false;
const typeAvailable = (sources, type) => {
    const meta = EXCEPTION_TYPE_META[type];
    return sources?.[meta.source] === true && (meta.requires == null || factPresent(sources, meta.requires));
};

const sqlTextList = (values) => `ARRAY[${values.map((value) => `'${String(value).replace(/'/g, "''")}'`).join(',')}]::text[]`;
const istAgeSql = (nowPlaceholder, column) =>
    `GREATEST(0, ((${nowPlaceholder}::timestamptz AT TIME ZONE 'Asia/Kolkata')::date - (${column} AT TIME ZONE 'Asia/Kolkata')::date))`;

const EMPTY_QUEUE_ROW = `NULL::text AS type, NULL::text AS entity_kind, NULL::bigint AS entity_id, NULL::text AS entity_ref,
    NULL::int AS order_id, NULL::text AS order_ref, NULL::int AS branch_id, NULL::int AS vendor_id, NULL::int AS impact_pcs,
    NULL::text AS reason_code, NULL::timestamptz AS basis_at, NULL::int AS attempts, NULL::jsonb AS details`;

/* HISTORICAL join for advance orders without dest_branch_id: resolves the raw
   SP booking code (no is_active filter) exactly like fulfilment.service.js
   resolveBranchId: upper-cased, trimmed, a leading "12 - " prefix stripped.
   Grouped by the normalised code, so a case-variant duplicate code can never
   double a row; the lowest id wins deterministically. */
const ADVANCE_BOOKING_BRANCH_JOIN = `-- HISTORICAL join: resolves the booking showroom code recorded on the order (no is_active filter), normalised like resolveBranchId.
          LEFT JOIN (SELECT UPPER(code) AS code_key, MIN(id) AS id FROM core.branches GROUP BY UPPER(code)) bb
                 ON bb.code_key = regexp_replace(UPPER(BTRIM(f.branch_code)), '^\\d+\\s*-\\s*', '')`;

/* details.line fields a line without a reviewed scope does not record. */
const UNSCOPED_LINE_FIELDS = `'slab_min', NULL::numeric, 'slab_max', NULL::numeric, 'slab_upper_inclusive', NULL::boolean,
                                      'measurement_basis', NULL::text, 'norm_pcs', NULL::int, 'incoming_pcs', NULL::int,
                                      'requested_pcs', NULL::int, 'allowance_pcs', NULL::int`;

/* Each order line's number on its order (1 = first line), as the order page
   lists them (ORDER BY id): one windowed read, joined by line id. */
const LINE_NUMBERS_CTE = `line_numbers AS (
        SELECT oi.id AS line_id, oi.order_id, ROW_NUMBER() OVER (PARTITION BY oi.order_id ORDER BY oi.id)::int AS line_no
          FROM vendors.order_items oi)`;

/* Each reviewed scope's product, slab and basis, the showroom's norm for
   that slab and its incoming pieces (outstanding commitments on the scope,
   as the capacity check counts them): grouped reads, joined by scope id.
   Without the norm tables the product and norm are not recorded (null);
   with the commitments table, a scope with no commitment has 0 incoming. */
const scopeFactsCte = ({ norms, commitments }) => `scope_facts AS (
        SELECT s.id AS scope_id, s.min_weight, s.max_weight, s.upper_inclusive, s.measurement_basis,
               ${norms ? 'np.name::text' : 'NULL::text'} AS product_name,
               ${norms ? 'v.norm_pcs::int' : 'NULL::int'} AS norm_pcs,
               ${commitments ? 'COALESCE(inc.incoming_pcs, 0)::int' : 'NULL::int'} AS incoming_pcs
          FROM inventory.order_capacity_scopes s${norms ? `
          LEFT JOIN inventory.stock_norm_products np ON np.id = s.norm_product_id
          LEFT JOIN inventory.stock_norm_values v ON v.slab_id = s.norm_slab_id AND v.branch_id = s.branch_id` : ''}${commitments ? `
          LEFT JOIN (SELECT scope_id, SUM(committed_pcs - cancelled_pcs - reflected_pcs)::int AS incoming_pcs
                       FROM inventory.order_commitments GROUP BY scope_id) inc ON inc.scope_id = s.id` : ''})`;
const SCOPED_LINE_TYPES = new Set(['commitment_scope_drift', 'cap_rejection']);

/* One grouped SELECT per type. Every part has the same 13 columns. */
const TYPE_SQL = Object.freeze({
    completed_unreceived: () => `
        SELECT 'completed_unreceived'::text AS type, 'order'::text AS entity_kind, o.id::bigint AS entity_id, o.order_no::text AS entity_ref,
               o.id::int AS order_id, o.order_no::text AS order_ref, o.branch_id::int AS branch_id, o.vendor_id::int AS vendor_id,
               k.outstanding_pcs::int AS impact_pcs, 'COMPLETED_UNRECEIVED'::text AS reason_code, o.completed_at AS basis_at,
               NULL::int AS attempts, NULL::jsonb AS details
          FROM vendors.orders o
          JOIN (SELECT c.order_id, SUM(c.committed_pcs - c.cancelled_pcs - c.reflected_pcs)::int AS outstanding_pcs
                  FROM inventory.order_commitments c GROUP BY c.order_id) k ON k.order_id = o.id
         WHERE o.status = 'completed' AND k.outstanding_pcs > 0`,
    receipt_exception: () => `
        SELECT 'receipt_exception'::text AS type, 'receipt'::text AS entity_kind, r.id::bigint AS entity_id, r.source_reference::text AS entity_ref,
               o.id::int AS order_id, o.order_no::text AS order_ref, o.branch_id::int AS branch_id, o.vendor_id::int AS vendor_id,
               rp.received_pcs::int AS impact_pcs, COALESCE(r.exception_code, 'RECEIPT_EXCEPTION')::text AS reason_code, r.updated_at AS basis_at,
               NULL::int AS attempts, NULL::jsonb AS details
          FROM inventory.stock_receipts r
          JOIN vendors.orders o ON o.id = r.order_id
          LEFT JOIN receipt_pcs rp ON rp.receipt_id = r.id
         WHERE r.state = 'exception'`,
    receipt_awaiting_verification: () => `
        SELECT 'receipt_awaiting_verification'::text AS type, 'receipt'::text AS entity_kind, r.id::bigint AS entity_id, r.source_reference::text AS entity_ref,
               o.id::int AS order_id, o.order_no::text AS order_ref, o.branch_id::int AS branch_id, o.vendor_id::int AS vendor_id,
               rp.received_pcs::int AS impact_pcs, 'RECEIPT_AWAITING_VERIFICATION'::text AS reason_code, r.received_at AS basis_at,
               NULL::int AS attempts, NULL::jsonb AS details
          FROM inventory.stock_receipts r
          JOIN vendors.orders o ON o.id = r.order_id
          LEFT JOIN receipt_pcs rp ON rp.receipt_id = r.id
         WHERE r.state = 'recorded'`,
    receipt_awaiting_stock_proof: () => `
        SELECT 'receipt_awaiting_stock_proof'::text AS type, 'receipt'::text AS entity_kind, r.id::bigint AS entity_id, r.source_reference::text AS entity_ref,
               o.id::int AS order_id, o.order_no::text AS order_ref, o.branch_id::int AS branch_id, o.vendor_id::int AS vendor_id,
               GREATEST(COALESCE(rp.received_pcs, 0) - COALESCE(rp.reflected_pcs, 0), 0)::int AS impact_pcs,
               COALESCE(r.exception_code, 'RECEIPT_STOCK_PROOF_PENDING')::text AS reason_code, r.verified_at AS basis_at,
               NULL::int AS attempts,
               CASE WHEN jsonb_typeof(r.exception_details -> 'items') = 'array'
                    THEN jsonb_build_object('codes', (SELECT COALESCE(jsonb_agg(codes.code ORDER BY codes.code), '[]'::jsonb)
                                                        FROM (SELECT DISTINCT item ->> 'code' AS code
                                                                FROM jsonb_array_elements(r.exception_details -> 'items') AS item
                                                               WHERE item ->> 'code' IS NOT NULL) codes))
               END AS details
          FROM inventory.stock_receipts r
          JOIN vendors.orders o ON o.id = r.order_id
          LEFT JOIN receipt_pcs rp ON rp.receipt_id = r.id
         WHERE r.state = 'verified'`,
    /* Same predicate as the Capacity Review legacy queue (orderCapacity.service.js
       LEGACY_REVIEW_SOURCE): an obligation-holding order with uncommitted lines
       that no reviewer has disposed of (OQ-07 reviewer cutover). An order
       recorded without a showroom counts for the one a reviewer attributed.
       A warehouse order (core.branches.sells = FALSE, owner rule 1-Oct-2026)
       is never listed: its lines get no commitment by design.
       The disposal check runs only for uncommitted lines, in one derived
       table, and uses the legacy-review index on the audit events. */
    /* details.line (VO-8): the first open line's number, the open lines, and
       the product name recorded on that line. An uncommitted line has no
       reviewed scope, so its slab, norm and incoming pieces are not recorded
       (null), never guessed from a mapping. */
    legacy_commitment_missing: ({ lineNames }) => `
        SELECT 'legacy_commitment_missing'::text AS type, 'order'::text AS entity_kind, o.id::bigint AS entity_id, o.order_no::text AS entity_ref,
               o.id::int AS order_id, o.order_no::text AS order_ref, COALESCE(o.branch_id, attr.branch_id)::int AS branch_id, o.vendor_id::int AS vendor_id,
               COALESCE(SUM(l.quantity) FILTER (WHERE l.uncommitted AND NOT l.disposed), 0)::int AS impact_pcs,
               (CASE WHEN COALESCE(o.branch_id, attr.branch_id) IS NULL THEN 'LEGACY_ORDER_BRANCH_UNATTRIBUTED' ELSE 'LEGACY_COMMITMENTS_UNRECONCILED' END)::text AS reason_code,
               COALESCE(o.submitted_at, o.sent_at, o.created_at) AS basis_at,
               NULL::int AS attempts,
               jsonb_build_object('unreconciled_lines', COUNT(l.id) FILTER (WHERE l.uncommitted AND NOT l.disposed),
                                  'disposed_lines', COUNT(l.id) FILTER (WHERE l.disposed),
                                  'line_count', COUNT(l.id),
                                  'branch_attributed', o.branch_id IS NULL AND attr.branch_id IS NOT NULL,
                                  'line', jsonb_build_object(
                                      'line_no', MIN(l.line_no) FILTER (WHERE l.uncommitted AND NOT l.disposed),
                                      'line_count', COUNT(l.id) FILTER (WHERE l.uncommitted AND NOT l.disposed),
                                      'product_name', (array_agg(l.product_name ORDER BY l.line_no) FILTER (WHERE l.uncommitted AND NOT l.disposed))[1],
                                      ${UNSCOPED_LINE_FIELDS})) AS details
          FROM vendors.orders o
          JOIN (SELECT oi.id, oi.order_id, oi.quantity, c.id IS NULL AS uncommitted,
                       ROW_NUMBER() OVER (PARTITION BY oi.order_id ORDER BY oi.id)::int AS line_no,
                       ${lineNames ? 'oi.snapshot_name::text' : 'NULL::text'} AS product_name,
                       CASE WHEN c.id IS NULL THEN ${legacyLineDisposedSql('oi.order_id', 'oi.id')} ELSE FALSE END AS disposed
                  FROM vendors.order_items oi
                  LEFT JOIN inventory.order_commitments c ON c.order_line_id = oi.id) l ON l.order_id = o.id
          ${attributionJoinSql('o')}
         WHERE o.status <> ALL(${sqlTextList(NON_COMMITTING_ORDER_STATUSES)})
           AND NOT ${warehouseBranchSql('COALESCE(o.branch_id, attr.branch_id)')}
           AND NOT ${replacementOrderSql('o')}
         GROUP BY o.id, attr.branch_id
        HAVING COUNT(l.id) FILTER (WHERE l.uncommitted AND NOT l.disposed) > 0`,
    /* Same drift predicate as orderCapacity.service.js scopeObligationFailuresTx,
       across all showrooms, with the slab top weight from one grouped read.
       No drift start time is recorded, so its age is unknown (null).
       details.line (VO-8): the first drifted line, with the slab its
       commitment was counted under (the scope's bounds), from the shared
       line_numbers and scope_facts reads. */
    commitment_scope_drift: () => `
        SELECT 'commitment_scope_drift'::text AS type, 'order'::text AS entity_kind, o.id::bigint AS entity_id, o.order_no::text AS entity_ref,
               o.id::int AS order_id, o.order_no::text AS order_ref, o.branch_id::int AS branch_id, o.vendor_id::int AS vendor_id,
               SUM(c.committed_pcs - c.cancelled_pcs - c.reflected_pcs)::int AS impact_pcs, 'COMMITMENT_MAPPING_REVIEW'::text AS reason_code,
               NULL::timestamptz AS basis_at, NULL::int AS attempts,
               jsonb_build_object('scope_ids', jsonb_agg(DISTINCT s.id),
                                  'line', (array_agg(jsonb_build_object(
                                              'line_no', ln.line_no, 'product_name', sf.product_name,
                                              'slab_min', s.min_weight, 'slab_max', s.max_weight, 'slab_upper_inclusive', s.upper_inclusive,
                                              'measurement_basis', s.measurement_basis, 'norm_pcs', sf.norm_pcs, 'incoming_pcs', sf.incoming_pcs,
                                              'requested_pcs', NULL::int, 'allowance_pcs', NULL::int)
                                           ORDER BY ln.line_no NULLS LAST, c.order_line_id))[1]
                                          || jsonb_build_object('line_count', COUNT(*)::int)) AS details
          FROM inventory.order_commitments c
          JOIN vendors.orders o ON o.id = c.order_id
          JOIN inventory.order_capacity_scopes s ON s.id = c.scope_id
          JOIN inventory.stock_norm_slabs n ON n.id = s.norm_slab_id
          JOIN (SELECT product_id, MAX(max_weight) AS top_weight FROM inventory.stock_norm_slabs GROUP BY product_id) t ON t.product_id = n.product_id
          LEFT JOIN line_numbers ln ON ln.line_id = c.order_line_id
          LEFT JOIN scope_facts sf ON sf.scope_id = s.id
         WHERE c.committed_pcs > c.cancelled_pcs + c.reflected_pcs
           AND (s.state <> 'active' OR s.norm_product_id <> n.product_id OR s.min_weight <> n.min_weight OR s.max_weight <> n.max_weight
                OR s.upper_inclusive <> (n.max_weight = t.top_weight))
           -- A warehouse's scopes never limit it (owner rule, 1-Oct-2026) and are not in the remap queue.
           AND NOT ${warehouseBranchSql('s.branch_id')}
         GROUP BY o.id`,
    /* Repeated refusals of one order (or one actor's cart request) for one
       reason are one row with an attempt count; age is the latest refusal.
       details.line (VO-8) is read from the latest refusal: its first line,
       the refused scope's product and slab with the showroom's current norm
       and incoming pieces, and the pieces asked for and the allowance the
       refusal recorded. */
    cap_rejection: ({ windowStart }) => `
        SELECT 'cap_rejection'::text AS type,
               (CASE WHEN ev.order_id IS NULL THEN 'order_request' ELSE 'order' END)::text AS entity_kind,
               COALESCE(ev.order_id::bigint, MAX(ev.id)) AS entity_id, MAX(ev.order_no)::text AS entity_ref,
               ev.order_id::int AS order_id, MAX(ev.order_no)::text AS order_ref, ev.branch_id::int AS branch_id, MAX(ev.vendor_id)::int AS vendor_id,
               MAX(ev.impact)::int AS impact_pcs, COALESCE(ev.reason, 'ORDER_CAPACITY_REJECTED')::text AS reason_code, MAX(ev.created_at) AS basis_at,
               COUNT(*)::int AS attempts,
               jsonb_build_object('line', (array_agg(jsonb_build_object(
                                      'line_no', ln.line_no, 'line_count', ev.line_count, 'product_name', sf.product_name,
                                      'slab_min', sf.min_weight, 'slab_max', sf.max_weight, 'slab_upper_inclusive', sf.upper_inclusive,
                                      'measurement_basis', sf.measurement_basis, 'norm_pcs', sf.norm_pcs, 'incoming_pcs', sf.incoming_pcs,
                                      'requested_pcs', ev.requested_pcs, 'allowance_pcs', ev.allowance_pcs)
                                   ORDER BY ev.created_at DESC, ev.id DESC))[1]) AS details
          FROM (SELECT e.id, e.order_id, e.reason, e.created_at, e.actor_type, e.actor_id, o.order_no, o.vendor_id, s.id AS scope_id,
                       COALESCE(o.branch_id, s.branch_id,
                           CASE WHEN e.after_state ->> 'branch_id' ~ '^[0-9]{1,9}$' THEN (e.after_state ->> 'branch_id')::int END) AS branch_id,
                       COALESCE(NULLIF(CASE WHEN e.after_state ->> 'requested' ~ '^[0-9]{1,9}$' THEN (e.after_state ->> 'requested')::int END, 0),
                           CASE WHEN e.after_state ->> 'existing_remaining' ~ '^[0-9]{1,9}$' THEN (e.after_state ->> 'existing_remaining')::int END,
                           CASE WHEN e.after_state ->> 'requested' ~ '^[0-9]{1,9}$' THEN (e.after_state ->> 'requested')::int END) AS impact,
                       CASE WHEN e.after_state ->> 'requested' ~ '^[0-9]{1,9}$' THEN (e.after_state ->> 'requested')::int END AS requested_pcs,
                       CASE WHEN e.after_state ->> 'allowance' ~ '^[0-9]{1,9}$' THEN (e.after_state ->> 'allowance')::int END AS allowance_pcs,
                       CASE WHEN jsonb_typeof(e.after_state -> 'lines') = 'array' THEN jsonb_array_length(e.after_state -> 'lines') END AS line_count,
                       CASE WHEN jsonb_typeof(e.after_state -> 'lines') = 'array' AND e.after_state -> 'lines' -> 0 ->> 'line_id' ~ '^[0-9]{1,9}$'
                            THEN (e.after_state -> 'lines' -> 0 ->> 'line_id')::int END AS line_id
                  FROM audit.stock_order_events e
                  LEFT JOIN vendors.orders o ON o.id = e.order_id
                  LEFT JOIN inventory.order_capacity_scopes s ON s.id::text = e.after_state ->> 'scope_id'
                 WHERE e.event_type = 'order_capacity_rejected' AND e.created_at >= ${windowStart}) ev
          -- A refused line's number on its own order; a cart request's line has none (null).
          LEFT JOIN line_numbers ln ON ln.line_id = ev.line_id AND ln.order_id = ev.order_id
          LEFT JOIN scope_facts sf ON sf.scope_id = ev.scope_id
         GROUP BY ev.order_id, ev.reason, ev.branch_id,
                  CASE WHEN ev.order_id IS NULL THEN ev.actor_type || ':' || COALESCE(ev.actor_id::text, '-') END`,
    advance_direct_done: ({ windowStart, advanceDispositions }) => `
        SELECT 'advance_direct_done'::text AS type, 'advance_order'::text AS entity_kind, f.id::bigint AS entity_id, f.order_no::text AS entity_ref,
               NULL::int AS order_id, NULL::text AS order_ref, COALESCE(f.dest_branch_id, bb.id)::int AS branch_id, f.vendor_id::int AS vendor_id,
               NULL::int AS impact_pcs, 'ADVANCE_DIRECT_DONE'::text AS reason_code, h.created_at AS basis_at,
               NULL::int AS attempts, jsonb_build_object('fy_year', f.fy_year, 'branch_code', f.branch_code, 'source_order_id', f.order_id${advanceDispositions
                   ? `,
                                                         'done_receipt_reference', f.done_receipt_reference` : ''}) AS details
          FROM (SELECT fulfilment_id, MAX(created_at) AS created_at
                  FROM orders.fulfilment_history
                 WHERE event_type = 'direct_done' AND created_at >= ${windowStart}
                 GROUP BY fulfilment_id) h
          JOIN orders.advance_fulfilment f ON f.id = h.fulfilment_id
          ${ADVANCE_BOOKING_BRANCH_JOIN}
         WHERE f.stage = 'delivered'`,
    /* From dispatch on, a cancellation records a physical disposition (W9-06,
       OQ-11), so every cancellation after the vendor dispatched is listed
       with the disposition and its reference. */
    advance_cancelled_after_ho: ({ windowStart, advanceDispositions }) => `
        SELECT 'advance_cancelled_after_ho'::text AS type, 'advance_order'::text AS entity_kind, f.id::bigint AS entity_id, f.order_no::text AS entity_ref,
               NULL::int AS order_id, NULL::text AS order_ref, COALESCE(f.dest_branch_id, bb.id)::int AS branch_id, f.vendor_id::int AS vendor_id,
               NULL::int AS impact_pcs, 'ADVANCE_CANCELLED_AFTER_HO'::text AS reason_code, h.created_at AS basis_at,
               NULL::int AS attempts,
               jsonb_build_object('fy_year', f.fy_year, 'branch_code', f.branch_code, 'source_order_id', f.order_id, 'cancelled_from', h.from_stage${advanceDispositions
                   ? `,
                                  'cancel_disposition', f.cancel_disposition, 'cancel_disposition_reference', f.cancel_disposition_reference` : ''}) AS details
          FROM (SELECT DISTINCT ON (fulfilment_id) fulfilment_id, from_stage, created_at
                  FROM orders.fulfilment_history
                 WHERE to_stage = 'cancelled' AND from_stage IN (${ADVANCE_CANCELLED_AFTER_DISPATCH_STAGES.map((stage) => `'${stage}'`).join(', ')}) AND created_at >= ${windowStart}
                 ORDER BY fulfilment_id, created_at DESC, id DESC) h
          JOIN orders.advance_fulfilment f ON f.id = h.fulfilment_id
          ${ADVANCE_BOOKING_BRANCH_JOIN}
         WHERE f.stage = 'cancelled'`,
    /* Owner SLA: a sent order is confirmed within CONFIRM_SLA_DAYS of sent_at.
       Listed only once overdue; impact is the order's outstanding pieces
       (unknown, never 0, when it has no commitment rows). */
    vendor_confirmation_overdue: ({ now, orderPageScope }) => `
        SELECT 'vendor_confirmation_overdue'::text AS type, 'order'::text AS entity_kind, o.id::bigint AS entity_id, o.order_no::text AS entity_ref,
               o.id::int AS order_id, o.order_no::text AS order_ref, o.branch_id::int AS branch_id, o.vendor_id::int AS vendor_id,
               oo.outstanding_pcs::int AS impact_pcs, 'VENDOR_CONFIRMATION_OVERDUE'::text AS reason_code, o.sent_at AS basis_at,
               NULL::int AS attempts, NULL::jsonb AS details
          FROM vendors.orders o
          LEFT JOIN order_outstanding oo ON oo.order_id = o.id
         WHERE o.status = 'sent_to_vendor' AND o.sent_at IS NOT NULL
           AND ${istAgeSql(now, 'o.sent_at')} > ${Number(CONFIRM_SLA_DAYS)}${orderPageScope('o')}`,
    /* Owner SLA: a confirmed order is delivered (dispatched) within
       DISPATCH_SLA_DAYS of confirmed_at, as in the ageing grid. */
    vendor_dispatch_overdue: ({ now, orderPageScope }) => `
        SELECT 'vendor_dispatch_overdue'::text AS type, 'order'::text AS entity_kind, o.id::bigint AS entity_id, o.order_no::text AS entity_ref,
               o.id::int AS order_id, o.order_no::text AS order_ref, o.branch_id::int AS branch_id, o.vendor_id::int AS vendor_id,
               oo.outstanding_pcs::int AS impact_pcs, 'VENDOR_DISPATCH_OVERDUE'::text AS reason_code, o.confirmed_at AS basis_at,
               NULL::int AS attempts, NULL::jsonb AS details
          FROM vendors.orders o
          LEFT JOIN order_outstanding oo ON oo.order_id = o.id
         WHERE o.status = 'confirmed_by_vendor' AND o.confirmed_at IS NOT NULL
           AND ${istAgeSql(now, 'o.confirmed_at')} > ${Number(DISPATCH_SLA_DAYS)}${orderPageScope('o')}`,
    /* W8-02 approver queue: a pending post-confirmation cancellation request
       (the idx_vo_cancellation_requested partial index). Impact is the
       requested pieces from the request itself. */
    cancellation_requested: ({ orderPageScope }) => `
        SELECT 'cancellation_requested'::text AS type, 'order'::text AS entity_kind, o.id::bigint AS entity_id, o.order_no::text AS entity_ref,
               o.id::int AS order_id, o.order_no::text AS order_ref, o.branch_id::int AS branch_id, o.vendor_id::int AS vendor_id,
               (CASE WHEN jsonb_typeof(o.cancellation_request -> 'lines') = 'array'
                     THEN (SELECT SUM(CASE WHEN line ->> 'quantity' ~ '^[0-9]{1,9}$' THEN (line ->> 'quantity')::int END)
                             FROM jsonb_array_elements(o.cancellation_request -> 'lines') AS line)
                END)::int AS impact_pcs,
               'CANCELLATION_REQUESTED'::text AS reason_code, o.cancellation_requested_at AS basis_at,
               NULL::int AS attempts,
               jsonb_build_object('status', o.status, 'all_eligible', (o.cancellation_request ->> 'all_eligible') = 'true') AS details
          FROM vendors.orders o
         WHERE o.cancellation_requested_at IS NOT NULL${orderPageScope('o')}`,
});

/* Outstanding pieces per order, read once for the SLA types. */
const ORDER_OUTSTANDING_CTE = `order_outstanding AS (
        SELECT c.order_id, SUM(c.committed_pcs - c.cancelled_pcs - c.reflected_pcs)::int AS outstanding_pcs
          FROM inventory.order_commitments c
          JOIN vendors.orders open_order ON open_order.id = c.order_id
         WHERE open_order.status IN ('sent_to_vendor', 'confirmed_by_vendor')
         GROUP BY c.order_id)`;
const OUTSTANDING_TYPES = new Set(['vendor_confirmation_overdue', 'vendor_dispatch_overdue']);

/* CASE mapping a queue row's type to its owner SLA in days (NULL = none). */
const SLA_DAYS_SQL = `CASE ex.type ${EXCEPTION_SLA_TYPES
    .map((type) => `WHEN '${type}' THEN ${Number(EXCEPTION_TYPE_META[type].slaDays)}`).join(' ')} END`;

const RECEIPT_PCS_CTE = `receipt_pcs AS (
        SELECT l.receipt_id, SUM(l.quantity)::int AS received_pcs, COALESCE(SUM(x.pcs), 0)::int AS reflected_pcs
          FROM inventory.stock_receipt_lines l
          LEFT JOIN (SELECT receipt_line_id, COUNT(*)::int AS pcs
                       FROM inventory.stock_receipt_reconciliations
                      WHERE state = 'reflected'
                      GROUP BY receipt_line_id) x ON x.receipt_line_id = l.id
         GROUP BY l.receipt_id)`;

/** The shared statement: `queue` CTE plus the WHERE every read applies. */
export const buildExceptionStatement = ({ filters, viewer, sources, now = new Date() }) => {
    const params = [];
    const bind = (value) => { params.push(value); return `$${params.length}`; };
    const nowPlaceholder = bind(now.toISOString());
    const windowStart = `(${nowPlaceholder}::timestamptz - INTERVAL '${EXCEPTION_EVENT_WINDOW_DAYS} days')`;
    /* Inventory's order-page rows follow the order list scope. Its showroom
       list is bound once, here, and used both by the shared WHERE and by the
       self-scoped types' own parts. */
    const orderScoped = Array.isArray(viewer.orderBranchIds);
    const orderBranchPlaceholder = orderScoped && viewer.orderBranchIds.length ? bind(viewer.orderBranchIds) : null;
    const orderPageScope = (alias) => {
        if (!orderScoped) return '';
        const visible = [`${alias}.order_type = 'replacement'`, `${alias}.submitted_at IS NOT NULL`];
        if (orderBranchPlaceholder) visible.push(`${alias}.branch_id = ANY(${orderBranchPlaceholder}::int[])`);
        return `\n           AND (${visible.join(' OR ')})`;
    };
    const included = filters.types.filter((type) => typeAvailable(sources, type));
    const advanceDispositions = factPresent(sources, 'advance_dispositions');
    const lineNames = factPresent(sources, 'order_line_names');
    const parts = included.map((type) => TYPE_SQL[type]({ windowStart, now: nowPlaceholder, orderPageScope, advanceDispositions, lineNames }));
    /* The scoped line types (drift, cap rejection) share the line-number and
       scope-fact reads; both need the scope table their source guarantees. */
    const scopedLines = included.some((type) => SCOPED_LINE_TYPES.has(type));
    const ctes = [
        ...(included.some((type) => type.startsWith('receipt_')) ? [RECEIPT_PCS_CTE] : []),
        ...(included.some((type) => OUTSTANDING_TYPES.has(type)) ? [ORDER_OUTSTANDING_CTE] : []),
        ...(scopedLines ? [LINE_NUMBERS_CTE, scopeFactsCte({ norms: factPresent(sources, 'norm_facts'), commitments: sources?.commitments === true })] : []),
    ];
    const union = parts.length ? parts.join('\n        UNION ALL\n') : `SELECT ${EMPTY_QUEUE_ROW} WHERE FALSE`;
    const ageDays = `CASE WHEN ex.basis_at IS NULL THEN NULL ELSE ${istAgeSql(nowPlaceholder, 'ex.basis_at')}::int END AS age_days`;
    const slaDays = `(${SLA_DAYS_SQL})::int AS sla_days`;
    /* One hash join to the order for inventory, no per-row lookup. */
    const queueSql = orderScoped
        ? `SELECT ex.*, ${ageDays}, ${slaDays},
                  (so.order_type = 'replacement' OR so.submitted_at IS NOT NULL) AS order_centrally_visible,
                  so.branch_id AS order_branch_id
             FROM ex LEFT JOIN vendors.orders so ON so.id = ex.order_id`
        : `SELECT ex.*, ${ageDays}, ${slaDays} FROM ex`;
    const cte = `WITH ${ctes.map((sql) => `${sql},`).join('\n')}
        ex AS (${union}),
        queue AS (${queueSql})`;
    const where = [];
    if (viewer.branchIds) where.push(`q.branch_id = ANY(${bind(viewer.branchIds)}::int[])`);
    if (orderScoped) {
        const visible = [`q.type <> ALL(${sqlTextList(EXCEPTION_ORDER_PAGE_TYPES)})`, 'q.order_id IS NULL', 'q.order_centrally_visible'];
        if (orderBranchPlaceholder) visible.push(`q.order_branch_id = ANY(${orderBranchPlaceholder}::int[])`);
        where.push(`(${visible.join(' OR ')})`);
    }
    if (filters.branchIds.length) where.push(`q.branch_id = ANY(${bind(filters.branchIds)}::int[])`);
    if (filters.vendorId) where.push(`q.vendor_id = ${bind(filters.vendorId)}`);
    if (filters.ageMinDays != null) where.push(`q.age_days >= ${bind(filters.ageMinDays)}`);
    /* Overdue: past the owner SLA in whole IST days, exactly as the ageing grids count it. */
    if (filters.overdueOnly) where.push('q.age_days > q.sla_days');
    return {
        cte,
        whereSql: where.length ? `WHERE ${where.join(' AND ')}` : '',
        params,
        included,
        unavailable: filters.types.filter((type) => !included.includes(type)),
    };
};

/* Runs `work` in one REPEATABLE READ READ ONLY snapshot. */
const readSnapshot = async (work) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
};

const ROW_ORDER = 'ORDER BY q.age_days DESC NULLS LAST, q.type, q.entity_id DESC, q.reason_code, q.branch_id NULLS LAST';

const rowsSql = (statement, tail = '') => `${statement.cte}
    SELECT q.*, b.code AS branch_code, b.name AS branch_name, v.vendor_name
      FROM queue q
      -- HISTORICAL joins: name the showroom and vendor recorded on the source row; a deactivated showroom still names its exceptions (no is_active filter).
      LEFT JOIN core.branches b ON b.id = q.branch_id
      LEFT JOIN vendors.accounts v ON v.id = q.vendor_id
     ${statement.whereSql}
     ${ROW_ORDER}
     ${tail}`;

const actionFor = (row, viewer) => {
    const orderPath = row.order_id != null ? `/vendors/orders/${row.order_id}` : null;
    const branchQuery = row.branch_id != null ? `&branch_id=${row.branch_id}` : '';
    switch (row.type) {
        /* Showroom staff may record receipts on the order page; every other
           corrective action belongs to inventory or admin. */
        case 'completed_unreceived': return { kind: 'record_receipt', label: 'Record receipt', path: orderPath, allowed: true };
        case 'receipt_exception': return { kind: 'resolve_receipt_exception', label: 'Review receipt', path: orderPath, allowed: viewer.approver };
        case 'receipt_awaiting_verification': return { kind: 'verify_receipt', label: 'Verify receipt', path: orderPath, allowed: viewer.approver };
        case 'receipt_awaiting_stock_proof': return { kind: 'check_stock_proof', label: 'Check stock proof', path: orderPath, allowed: viewer.approver };
        case 'legacy_commitment_missing': return { kind: 'review_legacy_commitments', label: 'Review legacy order', path: `/vendors/capacity-review?tab=legacy${branchQuery}`, allowed: viewer.approver };
        case 'commitment_scope_drift': return { kind: 'remap_scope_commitments', label: 'Remap commitments', path: `/vendors/capacity-review?tab=scopes${branchQuery}`, allowed: viewer.approver };
        case 'cap_rejection': return { kind: 'review_capacity', label: 'Review capacity', path: orderPath || `/vendors/capacity-review?tab=scopes${branchQuery}`, allowed: viewer.approver };
        /* Chasing the vendor, or cancelling a sent order, is head office's (OQ-10). */
        case 'vendor_confirmation_overdue': return { kind: 'chase_vendor_confirmation', label: 'Chase vendor', path: orderPath, allowed: viewer.approver };
        case 'vendor_dispatch_overdue': return { kind: 'chase_vendor_dispatch', label: 'Chase dispatch', path: orderPath, allowed: viewer.approver };
        case 'cancellation_requested': return { kind: 'decide_cancellation', label: 'Decide cancellation', path: orderPath, allowed: viewer.approver };
        default: return { kind: 'review_advance_order', label: 'Open advance orders', path: '/advance-orders', allowed: viewer.approver };
    }
};

/** The owner SLA a row is held to, or null for a type without one. Overdue
 *  when its whole-IST-day age is greater than the SLA; unknown age is never
 *  overdue. */
export const exceptionSla = (type, ageDays) => {
    const days = EXCEPTION_TYPE_META[type]?.slaDays;
    if (days == null) return null;
    const age = ageDays == null ? null : Number(ageDays);
    return { days, overdue: age != null && Number.isFinite(age) && age > days };
};

const iso = (value) => (value instanceof Date ? value.toISOString() : (value ?? null));
const numberOrNull = (value) => (value == null ? null : Number(value));
const finiteOrNull = (value) => (value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));

/** Approved slab copy: '16.000 to under 24.000 g'; a slab that owns its
 *  maximum reads '16.000 to 24.000 g'; carat slabs use 'ct'. Null when a
 *  bound or the upper-bound rule is not recorded. */
export const exceptionSlabLabel = (line) => {
    const min = finiteOrNull(line?.slab_min);
    const max = finiteOrNull(line?.slab_max);
    if (min == null || max == null || typeof line.slab_upper_inclusive !== 'boolean') return null;
    const unit = line.measurement_basis === 'diamond_carat' ? 'ct' : 'g';
    return `${min.toFixed(3)} to ${line.slab_upper_inclusive ? '' : 'under '}${max.toFixed(3)} ${unit}`;
};

/** details.line of a row about order lines (EXCEPTION_LINE_TYPES), shaped;
 *  null for every other type. Unrecorded facts stay null. */
export const exceptionLineOf = (row) => {
    if (!EXCEPTION_LINE_TYPES.includes(row.type)) return null;
    const line = row.details?.line && typeof row.details.line === 'object' ? row.details.line : {};
    return {
        line_no: finiteOrNull(line.line_no),
        line_count: finiteOrNull(line.line_count),
        product_name: line.product_name == null || String(line.product_name).trim() === '' ? null : String(line.product_name),
        slab_label: exceptionSlabLabel(line),
        norm_pcs: finiteOrNull(line.norm_pcs),
        incoming_pcs: finiteOrNull(line.incoming_pcs),
        requested_pcs: finiteOrNull(line.requested_pcs),
        allowance_pcs: finiteOrNull(line.allowance_pcs),
    };
};

export const toExceptionRow = (row, viewer) => {
    const meta = EXCEPTION_TYPE_META[row.type];
    return {
        type: row.type,
        type_label: meta?.label ?? row.type,
        entity: { kind: row.entity_kind, id: numberOrNull(row.entity_id), ref: row.entity_ref ?? null },
        order: row.order_id == null ? null : { id: Number(row.order_id), ref: row.order_ref ?? null },
        branch: row.branch_id == null ? null : { id: Number(row.branch_id), code: row.branch_code ?? null, name: row.branch_name ?? null },
        vendor: row.vendor_id == null ? null : { id: Number(row.vendor_id), name: row.vendor_name ?? null },
        impact_pcs: numberOrNull(row.impact_pcs),
        reason_code: row.reason_code ?? null,
        reason_label: reasonLabel(row.reason_code),
        age_days: numberOrNull(row.age_days),
        occurred_at: iso(row.basis_at),
        attempts: numberOrNull(row.attempts),
        details: row.details ?? null,
        line: exceptionLineOf(row),
        owner_role: meta?.ownerRole ?? null,
        sla: exceptionSla(row.type, row.age_days),
        action: actionFor(row, viewer),
    };
};

/** The summary's types folded into the owner's tabs (VO-7), in the order of
 *  each tab's first type. A tab's figures are sums of its types' server
 *  counts from the same snapshot. A tab whose types are only partly
 *  configured has no figures (null): a partial sum would read as the whole.
 *  overdue is null when no type of the tab has an owner SLA, and sla_days is
 *  the one SLA its types share (null when none or several). */
export const exceptionTabsOf = (types) => {
    const groups = new Map();
    for (const item of types) {
        const key = EXCEPTION_TYPE_META[item.type]?.tab ?? item.type;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
    }
    const unique = (values) => [...new Set(values.filter((value) => value != null))];
    return [...groups.entries()].map(([key, members]) => {
        const complete = members.every((item) => item.available);
        const sum = (field) => (complete ? members.reduce((total, item) => total + Number(item[field] ?? 0), 0) : null);
        const impacts = members.map((item) => item.impact_pcs).filter((value) => value != null);
        const ages = members.map((item) => item.oldest_age_days).filter((value) => value != null);
        const deadlines = members.filter((item) => item.sla_days != null);
        const slaDays = unique(deadlines.map((item) => item.sla_days));
        const windows = unique(members.map((item) => item.window_days));
        return {
            key,
            label: EXCEPTION_TAB_LABELS[key] ?? members[0].label,
            types: members.map((item) => item.type),
            owner_roles: unique(members.map((item) => item.owner_role)),
            window_days: windows.length ? Math.max(...windows) : null,
            sla_days: slaDays.length === 1 ? slaDays[0] : null,
            available: members.some((item) => item.available),
            complete,
            count: sum('count'),
            impact_pcs: complete ? (impacts.length ? impacts.reduce((total, value) => total + Number(value), 0) : (sum('count') === 0 ? 0 : null)) : null,
            impact_unknown: sum('impact_unknown'),
            oldest_age_days: complete && ages.length ? Math.max(...ages.map(Number)) : null,
            age_unknown: sum('age_unknown'),
            overdue: deadlines.length && complete && deadlines.every((item) => item.overdue != null)
                ? deadlines.reduce((total, item) => total + Number(item.overdue), 0)
                : null,
        };
    });
};

const sourcesAvailability = (sources) => Object.fromEntries(
    ['commitments', 'receipts', 'scopes', 'events', 'advance'].map((key) => [key, sources?.[key] === true]));

/** GET /exceptions — fixed 15 per page, server-side total. */
export const listOrderExceptions = async (filters, actor, { now = new Date() } = {}) => {
    const viewer = exceptionViewer(actor);
    return readSnapshot(async (client) => {
        const sources = await readSourcesTx(client);
        const statement = buildExceptionStatement({ filters, viewer, sources, now });
        const total = Number((await client.query(`${statement.cte} SELECT COUNT(*)::int AS total FROM queue q ${statement.whereSql}`, statement.params)).rows[0].total);
        const offset = (filters.page - 1) * PAGINATION_PAGE_SIZE;
        const { rows } = total > offset
            ? await client.query(rowsSql(statement, `LIMIT ${PAGINATION_PAGE_SIZE} OFFSET ${offset}`), statement.params)
            : { rows: [] };
        return {
            data: rows.map((row) => toExceptionRow(row, viewer)),
            pagination: { page: filters.page, perPage: PAGINATION_PAGE_SIZE, total, pages: Math.max(1, Math.ceil(total / PAGINATION_PAGE_SIZE)) },
            sources: sourcesAvailability(sources),
            unavailable_types: statement.unavailable,
            window_days: EXCEPTION_EVENT_WINDOW_DAYS,
            sla_days: { ...ORDER_AGEING_SLA_DAYS },
            read_only: !viewer.approver,
            scope: exceptionScopeLabel(viewer),
            generated_at: now.toISOString(),
        };
    });
};

/** GET /exceptions/summary — per type counts over the same filters. An
 *  unavailable type has null figures; the total covers available types.
 *  `overdue` counts rows past their owner SLA; it is null for a type that
 *  has no SLA (no threshold, not zero overdue) or is unavailable. */
export const summarizeOrderExceptions = async (filters, actor, { now = new Date() } = {}) => {
    const viewer = exceptionViewer(actor);
    return readSnapshot(async (client) => {
        const sources = await readSourcesTx(client);
        const statement = buildExceptionStatement({ filters, viewer, sources, now });
        const { rows } = await client.query(`${statement.cte}
            SELECT q.type, COUNT(*)::int AS count, SUM(q.impact_pcs)::int AS impact_pcs,
                   COUNT(*) FILTER (WHERE q.impact_pcs IS NULL)::int AS impact_unknown,
                   MAX(q.age_days)::int AS oldest_age_days,
                   COUNT(*) FILTER (WHERE q.age_days IS NULL)::int AS age_unknown,
                   COUNT(*) FILTER (WHERE q.age_days > q.sla_days)::int AS overdue
              FROM queue q ${statement.whereSql}
             GROUP BY q.type`, statement.params);
        const byType = new Map(rows.map((row) => [row.type, row]));
        const types = filters.types.map((type) => {
            const meta = EXCEPTION_TYPE_META[type];
            const available = statement.included.includes(type);
            const row = byType.get(type);
            const hasSla = meta.slaDays != null;
            return {
                type,
                label: meta.label,
                owner_role: meta.ownerRole,
                window_days: meta.windowDays,
                sla_days: meta.slaDays,
                available,
                count: available ? (row?.count ?? 0) : null,
                impact_pcs: available ? (row ? numberOrNull(row.impact_pcs) : 0) : null,
                impact_unknown: available ? (row?.impact_unknown ?? 0) : null,
                oldest_age_days: available ? numberOrNull(row?.oldest_age_days) : null,
                age_unknown: available ? (row?.age_unknown ?? 0) : null,
                overdue: available && hasSla ? Number(row?.overdue ?? 0) : null,
            };
        });
        return {
            types,
            tabs: exceptionTabsOf(types),
            total: types.reduce((sum, type) => sum + (type.available ? type.count : 0), 0),
            overdue_total: types.reduce((sum, type) => sum + (type.overdue ?? 0), 0),
            sources: sourcesAvailability(sources),
            unavailable_types: statement.unavailable,
            window_days: EXCEPTION_EVENT_WINDOW_DAYS,
            sla_days: { ...ORDER_AGEING_SLA_DAYS },
            read_only: !viewer.approver,
            scope: exceptionScopeLabel(viewer),
            generated_at: now.toISOString(),
        };
    });
};

const EXCEPTION_EXPORT_HEADERS = Object.freeze([
    'Type', 'Reason', 'Reason Code', 'Record', 'Reference', 'Order No', 'Showroom Code', 'Showroom', 'Vendor',
    'Impact PCS', 'Age (IST days)', 'Since (IST)', 'Attempts', 'Owner Role', 'Corrective Action', 'Action Link',
    'SLA (IST days)', 'Overdue',
    'Order Line', 'Lines', 'Product', 'Slab', 'Showroom Norm PCS', 'Showroom Incoming PCS', 'Requested PCS', 'Allowance PCS',
]);

const slaSummary = () => `Confirm within ${plural(CONFIRM_SLA_DAYS, 'day')} of sending, dispatch within ${plural(DISPATCH_SLA_DAYS, 'day')} of confirmation, `
    + `verify a receipt within ${plural(VERIFY_SLA_DAYS, 'day')} of arrival (owner decision OQ-17). Overdue means the whole-IST-day age is greater than the SLA.`;

/** GET /exceptions/export.xlsx — every filtered row, same scope as the screen. */
export const exportOrderExceptionsXlsx = async (filters, actor, { now = new Date(), limit = EXPORT_ROW_LIMIT } = {}) => {
    const viewer = exceptionViewer(actor);
    const { rows, statement } = await readSnapshot(async (client) => {
        const sources = await readSourcesTx(client);
        const built = buildExceptionStatement({ filters, viewer, sources, now });
        const found = await client.query(rowsSql(built, `LIMIT ${limit + 1}`), built.params);
        return { rows: found.rows, statement: built };
    });
    if (rows.length > limit) throw exportTooLarge(limit, 'exceptions');
    const shaped = rows.map((row) => toExceptionRow(row, viewer));
    const data = shaped.map((row) => [
        row.type_label, row.reason_label, row.reason_code, row.entity.kind, row.entity.ref, row.order?.ref ?? '',
        row.branch?.code ?? '', row.branch?.name ?? '', row.vendor?.name ?? '',
        row.impact_pcs, row.age_days, formatIstDateTime(row.occurred_at), row.attempts,
        row.owner_role, row.action.label, row.action.path,
        row.sla?.days ?? null, row.sla ? (row.sla.overdue ? 'Yes' : 'No') : '',
        /* Order-line facts (VO-8): blank for other rows and for an unrecorded fact, never 0. */
        row.line?.line_no != null ? `L${row.line.line_no}` : '', row.line?.line_count ?? null,
        row.line?.product_name ?? '', row.line?.slab_label ?? '', row.line?.norm_pcs ?? null, row.line?.incoming_pcs ?? null,
        row.line?.requested_pcs ?? null, row.line?.allowance_pcs ?? null,
    ]);
    /* Merged tabs share one name, so each name is listed once. */
    const typeLabels = (types) => [...new Set(types.map((type) => EXCEPTION_TYPE_META[type].label))].join(', ');
    /* An unconfigured part of a merged tab is named with its tab and its own detail. */
    const coverageLabels = (missing) => [...new Set(missing.map((type) => EXCEPTION_TYPE_META[type].tab))].map((tab) => {
        const merged = ALL_EXCEPTION_TYPES.filter((type) => EXCEPTION_TYPE_META[type].tab === tab).length > 1;
        const parts = missing.filter((type) => EXCEPTION_TYPE_META[type].tab === tab);
        return merged ? `${EXCEPTION_TAB_LABELS[tab]} (${parts.map((type) => EXCEPTION_TYPE_META[type].detail).join(', ')})` : EXCEPTION_TAB_LABELS[tab];
    }).join(', ');
    /* Structured 'Report info' (SEC-19): each filter reads 'Filter: …'. */
    return buildReportWorkbook({
        sheetName: 'Exceptions',
        headers: EXCEPTION_EXPORT_HEADERS,
        rows: data,
        filenameStem: 'order-exceptions',
        generatedAt: now,
        meta: {
            title: 'Order and receipt exceptions',
            scopeLabel: exceptionScopeLabel(viewer),
            dateBasis: 'Ages are whole IST calendar days from each row’s basis time (sent, confirmed, received, verified, completed, requested or event time) to the generation time.',
            asOf: [['Data as of', now]],
            filters: [
                ['Types', filters.typeFiltered ? typeLabels(filters.types)
                    : (filters.overdueOnly ? `Every type with an owner SLA (${typeLabels(filters.types)})` : 'All')],
                ['Showroom IDs', filters.branchIds.length ? filters.branchIds.join(', ') : 'All'],
                ['Vendor ID', filters.vendorId ?? 'All'],
                ['Minimum age (IST days)', filters.ageMinDays ?? 'Any'],
                ['Overdue only', filters.overdueOnly ? 'Yes' : 'No'],
            ],
            coverage: statement.unavailable.length
                ? [['Coverage warning', `Not configured on this database, so not included: ${coverageLabels(statement.unavailable)}.`]]
                : [['Coverage', 'Every requested exception source was available.']],
            details: [
                ['Rows', data.length],
                ['Event window', `Capacity rejections and advance-order exceptions cover the last ${EXCEPTION_EVENT_WINDOW_DAYS} days.`],
                ['Age', 'Blank means the start time is not recorded (commitment scope drift).'],
                ['Impact', 'Pieces affected. Blank means the source does not record a piece count, never zero.'],
                ['Order line', 'Old orders to review, Mapping issues and Cap rejections name the first affected order line (L1 is the first line on the order), the lines the row covers, the product and slab, and the showroom’s current norm and incoming pieces for that slab; a cap rejection adds the pieces requested and the allowance it recorded. Blank means not recorded.'],
                ['SLA', slaSummary()],
            ],
        },
    });
};
