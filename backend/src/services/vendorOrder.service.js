/* ───────────────────────────────────────────────────────────────────────
   Vendor order service — cart creation, send / submit for approval,
   approver approve / reject, vendor confirm / reject, cancel, complete.

   Lifecycle. The DB CHECK (vendors_orders_status_check) holds the status
   names; vendorOrder.rules.js (ORDER_TRANSITIONS) holds who may move an
   order between them:

     (new)                → draft_cart            create_cart      showroom or approver
     draft_cart           → pending_approval      send             showroom
     draft_cart           → sent_to_vendor        send             approver (is the approval)
     pending_approval     → sent_to_vendor        approve          approver
     pending_approval     → rejected_by_approver  reject_approval  approver (terminal)
     draft_cart           → cancelled_by_manager  cancel           showroom or approver
     pending_approval     → cancelled_by_manager  cancel           showroom or approver
     sent_to_vendor       → cancelled_by_manager  cancel           approver only
     sent_to_vendor       → confirmed_by_vendor   vendor_confirm   owning vendor
     sent_to_vendor       → rejected_by_vendor    vendor_reject    owning vendor (terminal)
     confirmed_by_vendor  → dispatched            vendor_dispatch  owning vendor, or approver on its behalf
     confirmed_by_vendor  → completed             complete         approver only
     dispatched           → completed             complete         approver only
     (What Is Sold)       → sent_to_vendor        replacement orders are created already sent

   The line actions cancel_lines, request and decide_cancellation (the
   paragraph below) are in the same matrix; they are never header buttons.

   Line and remainder cancellation (W6-03, W8-02 / owner OQ-10) releases only
   unreceived pieces. Before confirmation it follows 'cancel'. After it
   (confirmed_by_vendor, dispatched, completed) inventory or admin finalise
   with the vendor's reference; anyone else records a request that inventory
   or admin accept or decline. When no line still owes a piece the order
   closes: completed if any piece was received, else cancelled_by_manager —
   the same rule a whole-order cancel of a sent order follows.

   Every mutation re-reads the order FOR UPDATE and asserts the matrix on
   that locked row before any UPDATE or commitment write. Retrying an action
   that already committed (same actor, same remarks) returns the order as it
   stands, with no history row, event or broadcast. A timeout retry therefore
   never reports a failure that did not happen. The same actor with different
   remarks gets 409; empty and missing remarks are the same remarks.

   Reads for staff also carry the receipt picture (W5-02): outstanding and
   reflected pieces from inventory.order_commitments and a receipt_state
   derived from inventory.stock_receipts, both as grouped joins. Vendor
   projections never carry them. Ageing, the list export and the receipt
   register export live here too; the exception queue is
   orderExceptions.service.js.

   Every status transition writes a row to vendors.order_status_history
   for the timeline view (Phase 7). Physical receipt, verification and
   stock posting are a separate lifecycle in stockReceipt.service.js —
   "completed" is commercial completion and keeps outstanding commitments.
   ─────────────────────────────────────────────────────────────────── */

import { createHash } from 'node:crypto';
import * as XLSX from 'xlsx';
import { pool } from '../config/db.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import { broadcastEvent } from '../realtime/eventBus.js';
import {
    CATEGORY_DISPLAY, buildOrderSummary, linePieces, orderHidesWeights, withoutHiddenWeights,
} from './vendorOrderSummary.service.js';
import {
    lockCapacityTx, beginOrderRequestTx, finishOrderRequestTx, enforceOrderCapacityTx,
    cancelOrderCommitmentsTx, unresolvedReceiptLinesTx, recordCapacityRejection, writeStockOrderEventTx,
    receiptLineOpenPcsSql,
} from './orderCapacity.service.js';
import { INCOMING_COMMITMENT_ORDER_STATUSES, calculateCapacity, capacityFailure, calendarDay } from './orderCapacity.rules.js';
import {
    STATUS_DISPLAY, ORDER_STATUSES, RECEIVABLE_ORDER_STATUSES, ORDER_APPROVER_ROLES,
    ORDER_AGEING_BUCKETS, ORDER_AGEING_STAGES, ORDER_AGEING_SLA_DAYS, ORDER_TRANSITIONS,
    allowedActions, assertOrderActionRole, assertOrderActor, assertOrderTransition, orderActorGroup,
} from './vendorOrder.rules.js';
import { appendReportInfoSheet, exportId } from '../utils/exportMeta.js';
import {
    RECEIPT_REASON_LABELS, RECEIPT_STATE_LABELS, listReceiptRegister, normalizeReceiptRegisterFilters, RECEIPT_REGISTER_DISPOSITIONS_AVAILABLE,
} from './stockReceipt.service.js';
import { canSeeVendorContacts } from './vendor.service.js';
import { VENDOR_AVAILABILITY_CONSUMING_STATUSES, orderPhotoUrl } from './vendorProduct.service.js';
import { whatIsSoldPhotoUrl } from './productPhotoLinks.js';

/* Wrap broadcastEvent so SSE plumbing failures (rare) never bubble up
   and abort an API call that has already committed. The event is a
   best-effort signal — if it drops we still rely on the next refetch /
   refresh tick to heal client state. `options.branchId` scopes staff:*
   deliveries in the event bus. */
const safeBroadcast = (channels, event, options) => {
    try {
        broadcastEvent(channels, event, options);
        return true;
    } catch (err) {
        console.warn('[vendorOrder] broadcast failed:', err?.message || err);
        return false;
    }
};

/* Staff order events name their showroom explicitly; the event bus delivers
   a staff:* event only to head-office roles and that showroom's users. */
const orderBroadcastScope = (order) => ({ branchId: order?.branch_id ?? null });

/* Build a compact, stable payload for every order.* event. Lives at
   module scope so we keep one shape across all transitions and the
   frontend can read fields without optional chaining at every step. */
export const buildOrderEventPayload = (row) => ({
    order_id:    row.id,
    vendor_id:   row.vendor_id,
    vendor_name: row.vendor_name || null,
    order_no:    row.order_no || null,
    status:      row.status || null,
    /* staff:orders IS branch-scoped on the server: the event bus delivers a
       staff:* event only to head-office roles and to users whose branch_ids
       include this branch (every publish passes { branchId } explicitly, and
       the bus falls back to this field). The branch still travels with the
       event so the client can filter as defence in depth. */
    branch_id:   row.branch_id ?? null,
    branch_code: row.branch_code || null,
    created_by_name: row.created_by_name || null,
    ts:          new Date().toISOString(),
});

/* STATUS_DISPLAY (status → label) lives with the transition matrix in
   vendorOrder.rules.js; it is imported above and re-exported at the end of
   this file for existing importers. */

const ORDER_TYPE_DISPLAY = {
    catalog:     'Catalog',
    replacement: 'Replacement',
};

/* CATEGORY_DISPLAY lives with the summary builder — both need the same
   slug→label map (including the legacy aliases), and one copy beats two. */

const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const IST_DATE_TIME_FORMATTER = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
});

const safeXlsxText = (value) => {
    const text = String(value ?? '').replace(/\u0000/g, '');
    return /^\s*[=+\-@]/u.test(text) ? `'${text}` : text;
};

/* Exported so the PDF builder stamps exactly the same IST timestamps the
   Excel export does — a vendor comparing the two must not see them differ. */
export const formatIstDateTime = (value) => {
    if (value === null || value === undefined || value === '') return '';
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return safeXlsxText(value);
    const parts = Object.fromEntries(
        IST_DATE_TIME_FORMATTER.formatToParts(date)
            .filter(({ type }) => type !== 'literal')
            .map(({ type, value: partValue }) => [type, partValue]),
    );
    return `${parts.day}-${parts.month}-${parts.year} ${parts.hour}:${parts.minute}:${parts.second} IST`;
};

const numberOrBlank = (value) => {
    if (value === null || value === undefined || value === '') return '';
    const number = Number(value);
    return Number.isFinite(number) ? number : '';
};

const itemQuantity = (value) => {
    const quantity = Number(value);
    return Number.isInteger(quantity) && quantity > 0 ? quantity : 1;
};

const fail = (status, message) => Object.assign(new Error(message), { status });

const ADMIN_ROLES = new Set(['super_admin', 'admin']);

const branchIdsForActor = (actor) => (
    Array.isArray(actor?.branch_ids)
        ? actor.branch_ids.map(Number).filter(Boolean)
        : []
);

const isAdminActor = (actor) => ADMIN_ROLES.has(actor?.role);
const isInventoryActor = (actor) => actor?.role === 'inventory';

/* Showroom roles raise orders; approver roles sign them off. The role sets
   and every "who may do what from which status" rule live in
   vendorOrder.rules.js. The sets are deliberately disjoint — an approver
   never has an order of their own stuck in the queue, which is why
   self-approval cannot happen and needs no separate guard.

   The send target is keyed on the actor who SENDS, not who created: an
   admin pushing a showroom's draft along is an implicit approval, and a
   showroom user can never reach another branch's draft
   (assertOrderBranchAccess). */

const approverType = (actor) => (actor?.account_type === 'admin' ? 'admin' : 'employee');

/* Local copy on purpose — vendorProduct.service.js has the same rule but
   importing across services would couple two unrelated lifecycles. */
const validateReason = (reason, label = 'Reason') => {
    const s = String(reason || '').trim();
    if (s.length < 3)    throw fail(400, `${label} is required (minimum 3 characters).`);
    if (s.length > 1000) throw fail(400, `${label} cannot exceed 1000 characters.`);
    return s;
};

const resolveOrderBranchId = ({ requestedBranchId, actor }) => {
    const requested = Number(requestedBranchId);
    const hasRequested = Number.isFinite(requested) && requested > 0;

    if (isAdminActor(actor)) return hasRequested ? requested : null;

    const allowed = branchIdsForActor(actor);
    if (!allowed.length) throw fail(403, 'No branch access is assigned to this account.');

    if (hasRequested) {
        if (allowed.includes(requested)) return requested;
        throw fail(403, 'You do not have access to this branch.');
    }

    if (allowed.length === 1) return allowed[0];
    throw fail(422, 'Select a branch for this order.');
};

const appendBranchScope = ({ actor, alias = 'o', params }) => {
    if (isAdminActor(actor)) return '';

    const allowed = branchIdsForActor(actor);
    /* Inventory owns the central What Is Sold queue, so replacement orders
       remain globally trackable. Legacy/catalog orders retain the actor's
       normal branch scope. */
    /* submitted_at, not status='pending_approval': the approver must keep
       sight of what they signed off, not lose it the moment they approve. */
    if (isInventoryActor(actor)) {
        if (!allowed.length) return `AND (${alias}.order_type = 'replacement' OR ${alias}.submitted_at IS NOT NULL)`;
        params.push(allowed);
        return `AND (${alias}.order_type = 'replacement'
                     OR ${alias}.submitted_at IS NOT NULL
                     OR ${alias}.branch_id = ANY($${params.length}::int[]))`;
    }
    if (!allowed.length) return 'AND 1=0';

    params.push(allowed);
    return `AND ${alias}.branch_id = ANY($${params.length}::int[])`;
};

const assertOrderBranchAccess = (order, actor) => {
    if (isAdminActor(actor)) return;
    if (isInventoryActor(actor)
        && (order?.order_type === 'replacement' || order?.submitted_at != null)) return;
    const allowed = branchIdsForActor(actor);
    if (!allowed.includes(Number(order?.branch_id))) {
        throw fail(404, 'Order not found.');
    }
};

/**
 * Generate a human-friendly order number: VO-YYYYMM-####.
 *
 * Allocation must run on the caller's transaction client. The advisory
 * transaction lock serialises only this month's order-number allocation;
 * using MAX instead of COUNT also avoids reusing an existing suffix when
 * historical rows contain a gap.
 */
const nextOrderNo = async (client) => {
    const ym = new Date().toISOString().slice(0, 7).replace('-', '');
    await client.query(
        `SELECT pg_advisory_xact_lock(hashtext('vendors.orders'), hashtext($1))`,
        [ym],
    );
    const seq = await client.query(
        `SELECT COALESCE(MAX((SUBSTRING(order_no FROM '([0-9]+)$'))::int), 0)::int AS c
           FROM vendors.orders
          WHERE order_no LIKE $1`,
        [`VO-${ym}-%`],
    );
    return `VO-${ym}-${String(Number(seq.rows[0]?.c || 0) + 1).padStart(4, '0')}`;
};

const insertHistory = async (client, { orderId, fromStatus, toStatus, actor, remarks }) => {
    await client.query(
        `INSERT INTO vendors.order_status_history
             (order_id, from_status, to_status, actor_type, actor_id, actor_name, remarks)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
            orderId,
            fromStatus || null,
            toStatus,
            actor?.account_type || 'system',
            actor?.sub || null,
            actor?.full_name || null,
            remarks || null,
        ],
    );
};

/* ─── REPLAYS ─────────────────────────────────────────────────────────
   A double-click or a timeout retry must not report a failure for an action
   that already committed, and it must not write a second history row, event
   or broadcast either. Replays are recognised on the row read FOR UPDATE:
     already in the target status + same actor + same remarks → return as is
     already in the target status + same actor + other remarks → 409
     anything else (another actor, another status) → the matrix decides */

/* send predates the matrix and replays from any later status. Kept as is:
   a showroom retry of a send that head office has since approved is still
   the same send. */
const SEND_REPLAY_STATUSES = ['pending_approval', 'sent_to_vendor', 'confirmed_by_vendor', 'dispatched', 'completed'];

const DIFFERENT_REMARKS = 'The original action used different remarks.';

/* Owner decision (seventh batch): empty and missing remarks are the same
   request. Remarks are normalised before they are hashed, compared or stored. */
const cleanRemarks = (value) => {
    const text = value == null ? '' : String(value).trim();
    return text || null;
};

/* approve / reject-approval record the decision on the order row itself. */
const isApprovalReplay = (row, { toStatus, actor, reason }) => {
    if (row.status !== toStatus || row.approved_by_id == null || actor?.sub == null) return false;
    if (row.approved_by_type !== approverType(actor)
        || Number(row.approved_by_id) !== Number(actor.sub)) return false;
    if (cleanRemarks(row.approval_reason) !== cleanRemarks(reason)) throw fail(409, DIFFERENT_REMARKS);
    return true;
};

/* cancel / complete / vendor confirm / vendor reject keep optional remarks in
   columns that COALESCE over earlier text, so the exact remarks and the actor
   come from the history row that made the transition. */
const isHistoryReplayTx = async (client, row, { toStatus, actor, remarks, fromStatuses = null, madeBy = null }) => {
    if (row.status !== toStatus || actor?.sub == null) return false;
    /* from_status = to_status rows record pieces cancelled without a status
       move (W8-02); they never made the transition a replay is looking for.
       fromStatuses narrows the match to transitions that started there, and
       madeBy (a test of the row's remarks) to the action that writes them. */
    const { rows } = await client.query(
        `SELECT actor_type, actor_id, remarks
           FROM vendors.order_status_history
          WHERE order_id = $1 AND to_status = $2
            AND from_status IS DISTINCT FROM to_status
            AND ($3::text[] IS NULL OR from_status = ANY($3::text[]))
          ORDER BY created_at DESC, id DESC
          LIMIT 1`,
        [row.id, toStatus, fromStatuses],
    );
    const last = rows[0];
    if (!last || last.actor_id == null) return false;
    if (madeBy && !madeBy(last.remarks)) return false;
    if (last.actor_type !== (actor.account_type || 'system')
        || Number(last.actor_id) !== Number(actor.sub)) return false;
    if (cleanRemarks(last.remarks) !== cleanRemarks(remarks)) throw fail(409, DIFFERENT_REMARKS);
    return true;
};

const decorate = (row, items = []) => row && ({
    ...row,
    status_display: STATUS_DISPLAY[row.status] || row.status,
    items,
    /* Category → product-name rollup (weight for gold/pjws, carat for
       diamond). Computed here so the detail screen, the Excel export and
       the PDF all read the same numbers instead of each re-deriving them.
       List endpoints pass no items, so this stays an empty summary there. */
    summary: buildOrderSummary(items),
});

/* ─── MANAGER SIDE ──────────────────────────────────────────────────── */

const positiveCatalogInteger = (value, field) => {
    const number = Number(value);
    if ((typeof value !== 'number' && typeof value !== 'string')
        || String(value).trim() === '' || !Number.isInteger(number)
        || number <= 0 || number > 2147483647) {
        throw fail(422, `${field} must be a positive whole number.`);
    }
    return number;
};

const normalizeCatalogLines = ({ items, productIds }) => {
    if (items !== undefined && !Array.isArray(items)) throw fail(422, 'items must be an array.');
    if (productIds !== undefined && !Array.isArray(productIds)) throw fail(422, 'product_ids must be an array.');
    const source = items?.length ? items : (productIds || []).map((product_id) => ({ product_id, quantity: 1 }));
    if (!source.length) throw fail(422, 'At least one product is required.');
    const byProduct = new Map();
    for (const item of source) {
        const productId = positiveCatalogInteger(item?.product_id, 'product_id');
        const quantity = positiveCatalogInteger(item?.quantity, 'quantity');
        const combined = positiveCatalogInteger((byProduct.get(productId) || 0) + quantity, 'Combined quantity');
        byProduct.set(productId, combined);
    }
    return [...byProduct].map(([product_id, quantity]) => ({ product_id, quantity }));
};

/* Both direct sends and approval sends use the same current catalog facts.
   Shared row locks prevent product edits/deactivation until the order mutation
   commits. This protects eligibility; norm capacity is a separate contract.

   Vendor availability (owner decision OQ-11, sixth batch): a catalog product
   is a QUANTITY SKU. Its stock_pcs is consumed by the open lines of every
   order in VENDOR_AVAILABILITY_CONSUMING_STATUSES (pending approval, sent,
   confirmed) across ALL showrooms, so the same pieces are never ordered
   twice. A line may take at most stock_pcs − open pieces of other orders
   (`excludeOrderId` is the order being validated, so its own lines are not
   counted against it) — otherwise 409 VENDOR_AVAILABILITY_EXHAUSTED. Every
   caller holds the capacity gate (lockCapacityTx), which serialises the
   consuming transitions, and the product rows FOR SHARE, which hold off a
   concurrent stock_pcs edit; after the gate a READ COMMITTED statement sees
   every committed allocation. Exported for the PostgreSQL concurrency test. */
export const validateCatalogProductsTx = async (client, vendorId, lines, { excludeOrderId = null } = {}) => {
    const vendor = await client.query(
        `SELECT id, is_active FROM vendors.accounts WHERE id = $1 FOR SHARE`, [vendorId],
    );
    if (!vendor.rowCount) throw fail(404, 'Vendor not found.');
    if (vendor.rows[0].is_active !== true) throw fail(409, 'This vendor account is inactive.');
    const ids = lines.map((line) => line.product_id).sort((a, b) => a - b);
    const products = await client.query(
        `SELECT p.*, (SELECT file_path FROM vendors.product_photos
                       WHERE product_id = p.id ORDER BY sort_order, id LIMIT 1) AS primary_photo
           FROM vendors.products p
          WHERE p.id = ANY($1::int[])
          ORDER BY p.id FOR SHARE OF p`, [ids],
    );
    if (products.rows.length !== ids.length) throw fail(404, 'One or more products were not found.');
    const byId = new Map(products.rows.map((product) => [Number(product.id), product]));
    for (const line of lines) {
        const product = byId.get(line.product_id);
        if (Number(product.vendor_id) !== vendorId) throw fail(422, `Product "${product.name}" does not belong to this vendor.`);
        if (product.status !== 'approved') throw fail(409, `Product "${product.name}" is no longer approved for ordering.`);
        const stock = Number(product.stock_pcs);
        if (product.stock_pcs == null || !Number.isInteger(stock) || stock < 0) {
            throw fail(409, `Availability for product "${product.name}" is unavailable.`);
        }
    }
    const open = await openVendorAllocationsTx(client, ids, { excludeOrderId });
    /* Every short line is collected, not just the first (owner, 1-Oct-2026: with
       50 duplicates in a 300-line cart the refusal came one item at a time). */
    const short = [];
    for (const line of lines) {
        const product = byId.get(line.product_id);
        const stock = Number(product.stock_pcs);
        const openPcs = open.get(line.product_id) ?? 0;
        const available = Math.max(0, stock - openPcs);
        if (line.quantity > available) short.push({ line, product, stock, openPcs, available });
    }
    if (short.length) {
        /* Owner, 1-Oct-2026: "Only 0 of 1 pcs free" did not say where the piece
           went. Name the open orders that hold each one (and the vendor tag). */
        const heldByProduct = await heldByOrdersTx(client,
            short.filter((entry) => entry.openPcs > 0).map((entry) => Number(entry.product.id)), { excludeOrderId });
        const items = short.map(({ line, product, stock, openPcs, available }) => ({
            product_id: Number(product.id),
            product_name: product.name ?? null,
            vendor_tag_id: product.vendor_tag_id ?? null,
            stock_pcs: stock,
            open_pcs: openPcs,
            available_pcs: available,
            requested: line.quantity,
            held_by: heldByProduct.get(Number(product.id)) || [],
        }));
        const describe = (item) => {
            const tag = item.vendor_tag_id ? ` (${item.vendor_tag_id})` : '';
            const heldText = item.held_by.map((held) => `${held.order_no}${held.branch_code ? ` (${held.branch_code})` : ''}`).join(', ');
            return item.open_pcs > 0
                ? `Product "${item.product_name}"${tag} has ${item.available_pcs} of ${item.stock_pcs} pcs free — ${heldText ? `already on open order ${heldText}` : `${item.open_pcs} are already on other open orders`}. You asked for ${item.requested}.`
                : `Product "${item.product_name}"${tag} has only ${item.stock_pcs} pcs in stock — you asked for ${item.requested}.`;
        };
        const message = items.length === 1 ? describe(items[0])
            : `${items.length} items are already on other open orders or short of vendor pieces. Remove them (or lower them to the free pieces) and send the rest. First: ${describe(items[0])}`;
        // The first item's figures stay at the top level for callers that read one item; `items` lists them all.
        throw capacityFailure('VENDOR_AVAILABILITY_EXHAUSTED', message, { ...items[0], items });
    }
    return byId;
};

/* Pieces of each product held by the open lines of consuming orders (every
   showroom), less pieces cancelled from those lines; the order being
   validated is left out. A product with no such line holds nothing. */
const openVendorAllocationsTx = async (client, productIds, { excludeOrderId = null } = {}) => {
    const { rows } = await client.query(
        `SELECT oi.product_id, SUM(oi.quantity - oi.cancelled_qty)::int AS open_pcs
           FROM vendors.order_items oi
           JOIN vendors.orders o ON o.id = oi.order_id
          WHERE oi.product_id = ANY($1::int[])
            AND o.status = ANY($2::text[])
            AND ($3::int IS NULL OR o.id <> $3::int)
          GROUP BY oi.product_id`,
        [productIds, [...VENDOR_AVAILABILITY_CONSUMING_STATUSES], excludeOrderId],
    );
    return new Map(rows.map((row) => [Number(row.product_id), Math.max(0, Number(row.open_pcs) || 0)]));
};

/* The open orders that hold each product's pieces, for the refusal message:
   Map<product id, up to three {order_no, branch_code, status}>, oldest first,
   read in one statement for every short product. Best-effort: the refusal
   stands either way, so a failed read just names none. */
const heldByOrdersTx = async (client, productIds, { excludeOrderId = null } = {}) => {
    const held = new Map();
    if (!productIds.length) return held;
    try {
        const { rows } = await client.query(
            `SELECT product_id, order_no, branch_code, status FROM (
                SELECT oi.product_id, o.order_no, b.code AS branch_code, o.status,
                       ROW_NUMBER() OVER (PARTITION BY oi.product_id ORDER BY MIN(o.created_at), o.id) AS held_rank
                  FROM vendors.order_items oi
                  JOIN vendors.orders o ON o.id = oi.order_id
                  LEFT JOIN core.branches b ON b.id = o.branch_id
                 WHERE oi.product_id = ANY($1::int[])
                   AND o.status = ANY($2::text[])
                   AND oi.quantity > oi.cancelled_qty
                   AND ($3::int IS NULL OR o.id <> $3::int)
                 GROUP BY oi.product_id, o.id, o.order_no, b.code, o.status) holders
              WHERE held_rank <= 3
              ORDER BY product_id, held_rank`,
            [productIds, [...VENDOR_AVAILABILITY_CONSUMING_STATUSES], excludeOrderId],
        );
        for (const row of rows || []) {
            if (!row?.order_no) continue;
            const id = Number(row.product_id);
            if (!held.has(id)) held.set(id, []);
            held.get(id).push({ order_no: String(row.order_no), branch_code: row.branch_code ?? null, status: row.status ?? null });
        }
    } catch {
        held.clear();
    }
    return held;
};

const revalidateCatalogOrderTx = async (client, order) => {
    if (order.order_type === 'replacement') return;
    const result = await client.query(
        `SELECT product_id, quantity, snapshot_name, snapshot_master_category,
                snapshot_net_weight, snapshot_gross_weight, snapshot_diamond_carat, cancelled_qty
           FROM vendors.order_items WHERE order_id = $1 ORDER BY id`, [order.id],
    );
    /* A line asks for its open pieces: ordered less any already cancelled
       (W6-03). A fully cancelled line asks for nothing and is not checked. */
    const openRows = result.rows
        .map((row) => ({ ...row, open_quantity: Number(row.quantity) - Number(row.cancelled_qty || 0) }))
        .filter((row) => row.open_quantity > 0);
    if (!openRows.length) throw fail(409, 'This order has no pieces left to send.');
    const lines = normalizeCatalogLines({ items: openRows.map((row) => ({ product_id: row.product_id, quantity: row.open_quantity })) });
    const products = await validateCatalogProductsTx(client, positiveCatalogInteger(order.vendor_id, 'vendor_id'), lines,
        { excludeOrderId: Number(order.id) });
    for (const line of openRows) {
        const product = products.get(Number(line.product_id));
        const changed = ['name','master_category','net_weight','gross_weight','diamond_carat'].some((field) => {
            const expected = line[`snapshot_${field}`];
            const current = product[field];
            if (['name','master_category'].includes(field)) return expected !== current;
            return expected == null || current == null ? expected != current : Number(expected) !== Number(current);
        });
        if (changed) throw fail(409, 'The catalog item details changed after this cart was created. Review a new cart before submitting.');
    }
};

/**
 * Create a draft cart for a vendor. Accepts either:
 *   { productIds: [1,2,3] }                        — legacy, qty defaults to 1
 *   { items: [{ product_id, quantity }, ...] }     — explicit quantities
 *
 * Same product CAN be ordered repeatedly (no status lock). Each line
 * item's `quantity` is validated against the product's `stock_pcs`.
 */
export const createCartForVendor = async ({ vendorId, productIds, items, branchId, actor, remarks, idempotencyKey }) => {
    assertOrderTransition('create_cart', null, actor);
    vendorId = positiveCatalogInteger(vendorId, 'vendor_id');
    const orderBranchId = resolveOrderBranchId({ requestedBranchId: branchId, actor });
    const lines = normalizeCatalogLines({ items, productIds });

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const request = await beginOrderRequestTx(client, { actor, key: idempotencyKey,
            payload: { vendor_id: vendorId, branch_id: orderBranchId, items: [...lines].sort((a,b) => a.product_id-b.product_id), remarks: cleanRemarks(remarks) } });
        if (request.orderId) {
            await client.query('COMMIT');
            return await getOrder(request.orderId, { actor });
        }
        const productById = await validateCatalogProductsTx(client, vendorId, lines);
        const orderNo = await nextOrderNo(client);
        const orderInsert = await client.query(
            `INSERT INTO vendors.orders
                 (order_no, vendor_id, branch_id, status, manager_remarks,
                  created_by_type, created_by_id)
             VALUES ($1, $2, $3, 'draft_cart', $4, $5, $6)
          RETURNING *`,
            [
                orderNo, vendorId, orderBranchId,
                cleanRemarks(remarks), actor?.account_type || null, actor?.sub || null,
            ],
        );
        const order = orderInsert.rows[0];

        for (const line of lines) {
            const p = productById.get(line.product_id);
            await client.query(
                `INSERT INTO vendors.order_items
                     (order_id, product_id, quantity,
                      snapshot_name, snapshot_vendor_tag_id, snapshot_master_category,
                      snapshot_gross_weight, snapshot_net_weight, snapshot_diamond_carat,
                      snapshot_primary_photo)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
                [
                    order.id, p.id, line.quantity,
                    p.name, p.vendor_tag_id, p.master_category,
                    p.gross_weight, p.net_weight, p.diamond_carat,
                    p.primary_photo || null,
                ],
            );
        }

        const totalPcs = lines.reduce((sum, l) => sum + l.quantity, 0);
        await enforceOrderCapacityTx(client, { order, actor });
        await finishOrderRequestTx(client, request.requestId, order.id);
        await insertHistory(client, {
            orderId: order.id,
            fromStatus: null,
            toStatus: 'draft_cart',
            actor,
            remarks: `Cart created — ${lines.length} item(s), ${totalPcs} pcs.`,
        });

        await client.query('COMMIT');
        return await getOrder(order.id, { actor });
    } catch (err) {
        await client.query('ROLLBACK');
        await recordCapacityRejection(actor, null, err);
        throw err;
    } finally {
        client.release();
    }
};

const REPLACEMENT_CATEGORIES = new Set(['gold-plain', 'diamond-jewellery', 'pjws', 'others']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const requiredReplacementText = (value, field, maxLength) => {
    const text = String(value ?? '').trim();
    if (!text) throw fail(422, `${field} is required for every replacement line.`);
    if (text.length > maxLength) throw fail(422, `${field} must be ${maxLength} characters or fewer.`);
    return text;
};

const replacementWeight = (value, field) => {
    if (value === null || value === undefined || value === '') {
        throw fail(422, `${field} is required for every replacement line.`);
    }
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) {
        throw fail(422, `${field} must be a positive number.`);
    }
    return number;
};

const optionalReplacementWeight = (value, field) => {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0) {
        throw fail(422, `${field} must be a non-negative number when supplied.`);
    }
    return number;
};

const normalizeReplacementLines = (input) => {
    if (!Array.isArray(input) || input.length === 0) {
        throw fail(422, 'At least one replacement line is required.');
    }
    if (input.length > 500) throw fail(422, 'A maximum of 500 replacement lines is allowed.');

    const seenKeys = new Set();
    return input.map((raw) => {
        const sourceLineKey = requiredReplacementText(raw?.sourceLineKey, 'sourceLineKey', 500);
        if (seenKeys.has(sourceLineKey)) {
            throw fail(409, `Duplicate replacement sourceLineKey: "${sourceLineKey}".`);
        }
        seenKeys.add(sourceLineKey);

        const productName = requiredReplacementText(raw?.productName, 'productName', 180);
        const vendorProductCode = requiredReplacementText(raw?.vendorProductCode, 'vendorProductCode', 80);
        const category = requiredReplacementText(raw?.category, 'category', 20).toLowerCase();
        if (!REPLACEMENT_CATEGORIES.has(category)) {
            throw fail(422, `Unsupported replacement category: "${category}".`);
        }

        const grossWeight = replacementWeight(raw?.grossWeight, 'grossWeight');
        const netWeight = replacementWeight(raw?.netWeight, 'netWeight');
        if (netWeight > grossWeight) {
            throw fail(422, `netWeight cannot exceed grossWeight for "${productName}".`);
        }
        const diamondCarat = optionalReplacementWeight(raw?.diamondCarat, 'diamondCarat');
        if (category === 'diamond-jewellery' && !(diamondCarat > 0)) {
            throw fail(422, `diamondCarat must be positive for Diamond Jewellery line "${productName}".`);
        }
        const quantity = Number(raw?.quantity ?? 1);
        if (!Number.isInteger(quantity) || quantity <= 0) {
            throw fail(422, `quantity must be a positive integer for "${productName}".`);
        }

        return {
            sourceLineKey,
            productName,
            vendorProductCode,
            category,
            grossWeight,
            netWeight,
            diamondCarat,
            quantity,
        };
    });
};

const replacementInstructions = (value) => {
    const text = String(value ?? '').trim();
    if (text.length > 4000) throw fail(422, 'vendorInstructions must be 4000 characters or fewer.');
    return text || null;
};

const loadReplacementOrderTx = async (client, row, { notificationRequired }) => {
    const items = await client.query(
        `SELECT id, product_id, source_line_key, quantity,
                snapshot_name, snapshot_vendor_tag_id, snapshot_master_category,
                snapshot_gross_weight, snapshot_net_weight, snapshot_diamond_carat,
                snapshot_primary_photo, added_at,
                NULL::text AS primary_photo_url
           FROM vendors.order_items
          WHERE order_id = $1
          ORDER BY id`,
        [row.id],
    );
    return {
        ...decorate(row, items.rows),
        was_created: notificationRequired,
        notification_required: notificationRequired,
    };
};

const withoutSourceLineKeys = (order) => ({
    ...order,
    items: (order.items || []).map(({ source_line_key: _privateSourceKey, ...item }) => item),
});

/* Vendor-facing order responses must contain the order they need to fulfil,
   never internal correlation or staff identity fields. */
const withoutInternalOrderFields = (order) => {
    const {
        source_batch_id: _sourceBatchId,
        created_by_type: _createdByType,
        created_by_id: _createdById,
        /* The approval trail is internal. A vendor must never learn who in the
           showroom asked for the order, nor read the approver's private note. */
        created_by_name: _createdByName,
        created_by_role: _createdByRole,
        approved_by_type: _approvedByType,
        approved_by_id: _approvedById,
        approved_by_name: _approvedByName,
        approval_reason: _approvalReason,
        submitted_at: _submittedAt,
        /* Which staff account dispatched on the vendor's behalf is internal;
           the dispatch date and reference stay visible to the vendor. */
        dispatched_by_type: _dispatchedByType,
        dispatched_by_id: _dispatchedById,
        /* The receipt picture is staff-only (outstanding, reflected, state). */
        committed_pcs: _committedPcs,
        cancelled_pcs: _cancelledPcs,
        reflected_pcs: _reflectedPcs,
        outstanding_pcs: _outstandingPcs,
        receipt_state: _receiptState,
        /* A cancellation request is an internal conversation until inventory or
           admin finalise it with the vendor's reference (W8-02). The vendor
           sees the finalised quantities, never the request or who raised it. */
        cancellation_request: _cancellationRequest,
        cancellation_requested_at: _cancellationRequestedAt,
        cancellation_requested_by_type: _cancellationRequestedByType,
        cancellation_requested_by_id: _cancellationRequestedById,
        line_cancellation: _lineCancellation,
        ...safeOrder
    } = order;
    return safeOrder;
};

/* The vendor's view of an order line: what is still owed. Cancelled pieces
   are shown so the vendor never makes pieces that were dropped; the reason,
   actor and staff commitment picture stay internal. */
const VENDOR_HIDDEN_ITEM_FIELDS = Object.freeze([
    'cancel_reason', 'cancelled_by_type', 'cancelled_by_id', 'cancel_vendor_reference',
    'committed_pcs', 'commitment_cancelled_pcs', 'received_pcs', 'unreceived_pcs', 'line_cancelled_pcs', 'receipt_held', 'cancellation',
]);
const vendorSafeItem = (item) => Object.fromEntries(
    Object.entries(item).filter(([key]) => !VENDOR_HIDDEN_ITEM_FIELDS.includes(key)),
);

const replacementPayloadSignature = (lines, instructions) => JSON.stringify({
    instructions: String(instructions ?? '').trim() || null,
    lines: [...lines]
        .map((line) => ({
            sourceLineKey: String(line.sourceLineKey ?? line.source_line_key ?? '').trim(),
            productName: String(line.productName ?? line.snapshot_name ?? '').trim(),
            vendorProductCode: String(line.vendorProductCode ?? line.snapshot_vendor_tag_id ?? '').trim(),
            category: String(line.category ?? line.snapshot_master_category ?? '').trim().toLowerCase(),
            grossWeight: Number(line.grossWeight ?? line.snapshot_gross_weight),
            netWeight: Number(line.netWeight ?? line.snapshot_net_weight),
            diamondCarat: (line.diamondCarat ?? line.snapshot_diamond_carat) == null
                ? null
                : Number(line.diamondCarat ?? line.snapshot_diamond_carat),
            quantity: Number(line.quantity),
        }))
        .sort((left, right) => left.sourceLineKey.localeCompare(right.sourceLineKey)),
});

/* A capacity refusal (409) or capacity input error (422) that carries a code
   is a decision about the pieces; anything else is a failure of the request. */
const isCapacityDecision = (error) => Boolean(error?.code) && [409, 422].includes(Number(error?.status));

/** Source line keys a capacity failure names: one for a line-level failure,
 * every listed line for a scope-level failure (details.lines[]). */
export const replacementFailureLineKeys = (error) => {
    const details = error?.details || {};
    const keys = [];
    if (details.source_line_key) keys.push(String(details.source_line_key));
    for (const line of Array.isArray(details.lines) ? details.lines : []) {
        if (line?.source_line_key) keys.push(String(line.source_line_key));
    }
    return [...new Set(keys)];
};

/**
 * Name the source pieces behind a capacity failure. The order lines it refers
 * to were rolled back, so their line ids mean nothing to the caller; the
 * private source line key is mapped to the caller's own item identity.
 * `sourceItems` maps sourceLineKey → { saleDate, branchCode, invoiceNo, tagId }.
 * A failure that names no line (a branch or order-level refusal) applies to
 * every item of the order. Idempotent: existing details.items are kept.
 */
export const attachReplacementFailureItems = (error, sourceItems) => {
    if (!isCapacityDecision(error)) return error;
    const byLineKey = sourceItems instanceof Map ? sourceItems : new Map(Object.entries(sourceItems || {}));
    if (!byLineKey.size || Array.isArray(error.details?.items)) return error;
    const named = replacementFailureLineKeys(error).map((key) => byLineKey.get(key)).filter(Boolean);
    const affected = named.length ? named : [...byLineKey.values()];
    error.details = {
        ...(error.details || {}),
        items: affected.map((item) => ({
            saleDate: item.saleDate,
            branchCode: item.branchCode,
            invoiceNo: item.invoiceNo,
            tagId: item.tagId,
            code: error.code,
            message: error.message,
        })),
    };
    return error;
};

/**
 * Insert and mark a What Is Sold replacement order as sent inside an
 * existing transaction. The caller owns BEGIN / COMMIT / ROLLBACK and must
 * call notifyReplacementOrderSent only after COMMIT succeeds.
 *
 * Replacement lines deliberately have product_id = NULL: they snapshot the
 * sold piece's product/specification and vendor product code without
 * pretending an approved portal-catalog product exists.
 *
 * `sourceItems` (optional) maps each sourceLineKey to the caller's source
 * item so a capacity refusal can name the pieces (details.items).
 */
export const createAndSendReplacementOrderTx = async (client, {
    vendorId,
    branchId,
    lines,
    actor,
    vendorInstructions,
    sourceBatchId,
    sourceItems,
}) => {
    if (!client?.query) throw fail(500, 'A transaction client is required.');

    const resolvedVendorId = Number(vendorId);
    if (!Number.isInteger(resolvedVendorId) || resolvedVendorId <= 0) {
        throw fail(422, 'A valid portal vendorId is required.');
    }
    const resolvedBranchId = Number(branchId);
    if (!Number.isInteger(resolvedBranchId) || resolvedBranchId <= 0) {
        throw fail(422, 'A resolved branchId is required for a replacement order.');
    }
    const batchId = String(sourceBatchId ?? '').trim();
    if (!UUID_RE.test(batchId)) throw fail(422, 'A valid sourceBatchId UUID is required.');

    const normalizedLines = normalizeReplacementLines(lines);
    const instructions = replacementInstructions(vendorInstructions);
    const groupKey = `${batchId}:${resolvedVendorId}:${resolvedBranchId}`;
    await lockCapacityTx(client);

    /* Serialise retries of the same source batch group so the second caller
       observes the first row instead of losing its transaction to a unique
       index race. The outer transaction owns the lock lifetime. */
    await client.query(
        `SELECT pg_advisory_xact_lock(hashtext('vendors.replacement'), hashtext($1))`,
        [groupKey],
    );

    const existing = await client.query(
        `SELECT o.*, v.vendor_name
           FROM vendors.orders o
           JOIN vendors.accounts v ON v.id = o.vendor_id
          WHERE o.order_type = 'replacement'
            AND o.source_batch_id = $1::uuid
            AND o.vendor_id = $2
            AND COALESCE(o.branch_id, 0) = $3
          LIMIT 1
          FOR UPDATE OF o`,
        [batchId, resolvedVendorId, resolvedBranchId],
    );
    if (existing.rowCount) {
        const replay = await loadReplacementOrderTx(client, existing.rows[0], { notificationRequired: false });
        const expectedPayload = replacementPayloadSignature(normalizedLines, instructions);
        const actualPayload = replacementPayloadSignature(
            replay.items,
            replay.vendor_instructions ?? replay.manager_remarks,
        );
        if (expectedPayload !== actualPayload) {
            throw fail(409, 'sourceBatchId already belongs to a different replacement order payload.');
        }
        return withoutSourceLineKeys(replay);
    }

    const branch = await client.query(
        `SELECT id
           FROM core.branches
          WHERE id = $1
          FOR SHARE`,
        [resolvedBranchId],
    );
    if (!branch.rowCount) throw fail(404, 'Resolved order branch not found.');

    const vendor = await client.query(
        `SELECT id, vendor_name, is_active
           FROM vendors.accounts
          WHERE id = $1
          FOR SHARE`,
        [resolvedVendorId],
    );
    if (!vendor.rowCount) throw fail(404, 'Portal vendor account not found.');
    if (vendor.rows[0].is_active === false) throw fail(409, 'That portal vendor account is inactive.');

    const orderNo = await nextOrderNo(client);
    const actorType = ['admin', 'employee'].includes(actor?.account_type)
        ? actor.account_type
        : null;
    const inserted = await client.query(
        `INSERT INTO vendors.orders
             (order_no, vendor_id, branch_id, order_type, source_batch_id,
              status, vendor_instructions, manager_remarks,
              created_by_type, created_by_id, sent_at)
         VALUES ($1, $2, $3, 'replacement', $4::uuid,
                 'sent_to_vendor', $5, $5, $6, $7, NOW())
      RETURNING *`,
        [
            orderNo,
            resolvedVendorId,
            resolvedBranchId,
            batchId,
            instructions,
            actorType,
            actor?.sub || null,
        ],
    );
    const order = { ...inserted.rows[0], vendor_name: vendor.rows[0].vendor_name };
    const itemRows = [];
    for (const line of normalizedLines) {
        const item = await client.query(
            `INSERT INTO vendors.order_items
                 (order_id, product_id, source_line_key, quantity,
                  snapshot_name, snapshot_vendor_tag_id, snapshot_master_category,
                  snapshot_gross_weight, snapshot_net_weight, snapshot_diamond_carat,
                  snapshot_primary_photo)
             VALUES ($1, NULL, $2, $3, $4, $5, $6, $7, $8, $9, NULL)
          RETURNING id, product_id, source_line_key, quantity,
                    snapshot_name, snapshot_vendor_tag_id, snapshot_master_category,
                    snapshot_gross_weight, snapshot_net_weight, snapshot_diamond_carat,
                    snapshot_primary_photo, added_at`,
            [
                order.id,
                line.sourceLineKey,
                line.quantity,
                line.productName,
                line.vendorProductCode,
                line.category,
                line.grossWeight,
                line.netWeight,
                line.diamondCarat,
            ],
        );
        itemRows.push({ ...item.rows[0], primary_photo_url: null });
    }

    const totalPcs = normalizedLines.reduce((sum, line) => sum + line.quantity, 0);
    try {
        /* Not limited by the norm (owner decision 4-Oct-2026): for a replacement order this
           validates the showroom and records the uncapped decision; it commits nothing. */
        await enforceOrderCapacityTx(client, { order, actor, commit: true, newSubmission: true });
    } catch (error) {
        throw attachReplacementFailureItems(error, sourceItems);
    }
    await insertHistory(client, {
        orderId: order.id,
        fromStatus: null,
        toStatus: 'sent_to_vendor',
        actor,
        remarks: instructions
            ? `Replacement order created and sent — ${normalizedLines.length} line(s), ${totalPcs} pcs. Instructions: ${instructions}`
            : `Replacement order created and sent — ${normalizedLines.length} line(s), ${totalPcs} pcs.`,
    });

    return withoutSourceLineKeys({
        ...decorate(order, itemRows),
        was_created: true,
        notification_required: true,
    });
};

/* ─── REPLACEMENT CAPACITY PREVIEW ────────────────────────────────────
   The norm figures of replacement lines, for information: a replacement
   order is not limited by the norm (owner decision 4-Oct-2026), so
   createAndSendReplacementOrderTx never checks them. It runs
   enforceOrderCapacityTx over lines that are never inserted (its `lines`
   option: staged rows, checked read-only and never committed) in a
   snapshot the caller always rolls back. */

/* No real order has a negative id, so a read keyed on the preview order (its
   other commitments, its showroom attribution) can never match a real one. */
const PREVIEW_ORDER_ID = -1;

const finiteOrNull = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
};

/* The row shape vendors.order_items would hold for a new replacement line. */
const previewLineRow = (line) => ({
    id: null,
    order_id: PREVIEW_ORDER_ID,
    product_id: null,
    source_line_key: line.sourceLineKey,
    quantity: line.quantity,
    snapshot_name: line.productName,
    snapshot_vendor_tag_id: line.vendorProductCode,
    snapshot_master_category: line.category,
    snapshot_gross_weight: line.grossWeight,
    snapshot_net_weight: line.netWeight,
    snapshot_diamond_carat: line.diamondCarat,
    snapshot_primary_photo: null,
    commitment_id: null,
    commitment_scope_id: null,
    committed_pcs: null,
    cancelled_pcs: null,
    reflected_pcs: null,
});

/* Norm, stock, commitments and allowance exactly as the capacity service
   reported them. Absent facts stay null; they are never shown as zero. */
const capacityFacts = (source) => ({
    scopeId: finiteOrNull(source?.scope_id),
    norm: finiteOrNull(source?.norm),
    stock: finiteOrNull(source?.stock),
    commitments: finiteOrNull(source?.commitments),
    allowance: finiteOrNull(source?.allowance),
    overNorm: finiteOrNull(source?.over_norm),
});

/**
 * Preview the capacity decision for replacement orders without writing.
 *
 * `groups` are [{ vendorId, branchId, lines }] with the same lines
 * createAndSendReplacementOrderTx accepts. The caller owns the transaction
 * (REPEATABLE READ, always rolled back). No capacity gate or row lock is
 * taken.
 *
 * Every line gets its own outcome. Pieces of one norm scope are summed
 * across all groups, because a batch that sends to two vendors for the same
 * showroom consumes one allowance: `requested` is that sum.
 *
 * A replacement order is not limited by the norm (owner decision
 * 4-Oct-2026, OWNER_DECISIONS batch 25): the send never checks capacity, so
 * a norm refusal here is information only. It is reported as normCode and
 * normMessage and never makes a line not ready. Only what the send still
 * refuses does (SEND_BLOCKING_CODES): an invalid line, and the showroom
 * checks enforceOrderCapacityTx makes before its replacement exemption.
 *
 * Returns { ready, normLimit: false, lines: [{ sourceLineKey, vendorId,
 * branchId, quantity, ready, code, message, normCode, normMessage, scopeId,
 * norm, stock, commitments, requested, allowance, overNorm }], scopes: [...] }.
 */
const SEND_BLOCKING_CODES = new Set(['INVALID_REPLACEMENT_LINE', 'ORDER_BRANCH_REQUIRED', 'BRANCH_UNMAPPED', 'BRANCH_NOT_TRADING']);

export const previewReplacementOrderCapacityTx = async (client, { groups, actor } = {}, { enforce = enforceOrderCapacityTx } = {}) => {
    if (!client?.query) throw fail(500, 'A transaction client is required.');
    if (!Array.isArray(groups)) throw fail(422, 'Replacement order groups are required.');

    const checked = [];
    const seenKeys = new Set();
    for (const rawGroup of groups) {
        const group = { vendorId: Number(rawGroup?.vendorId), branchId: Number(rawGroup?.branchId) };
        const candidates = [];
        for (const raw of Array.isArray(rawGroup?.lines) ? rawGroup.lines : []) {
            const key = String(raw?.sourceLineKey ?? '').trim();
            if (!key) throw fail(422, 'sourceLineKey is required for every replacement line.');
            try {
                if (seenKeys.has(key)) throw fail(409, `Duplicate replacement sourceLineKey: "${key}".`);
                seenKeys.add(key);
                candidates.push(normalizeReplacementLines([raw])[0]);
            } catch (error) {
                checked.push({ group, key, quantity: null, facts: capacityFacts(null), code: 'INVALID_REPLACEMENT_LINE', message: error.message });
            }
        }
        if (!candidates.length) continue;

        const order = {
            id: PREVIEW_ORDER_ID,
            vendor_id: group.vendorId,
            branch_id: group.branchId,
            order_type: 'replacement',
            status: 'sent_to_vendor',
            submitted_at: null,
        };
        /* The staged lines go to enforceOrderCapacityTx as its `lines` option;
           every other read runs in the caller's snapshot unchanged. */
        const check = async (lines) => {
            try {
                return await enforce(client, { order, actor, lock: false, newSubmission: true, lines: lines.map(previewLineRow) });
            } catch (error) {
                if (error?.code === 'ORDER_EMPTY') throw new Error('The capacity preview could not stage its replacement lines.');
                throw error;
            }
        };
        const record = (line, source, error = null) => checked.push({
            group, key: line.sourceLineKey, quantity: line.quantity, facts: capacityFacts(source),
            code: error?.code ?? null, message: error?.message ?? null,
        });
        /* Each result names the lines of its scope (lines[].source_line_key),
           so a multi-scope group is still answered by one check. A piece no
           result covers was never checked: fail loudly rather than report it. */
        const resultsByKey = (results) => {
            const byKey = new Map();
            for (const result of Array.isArray(results) ? results : []) {
                for (const covered of Array.isArray(result?.lines) ? result.lines : []) {
                    if (covered?.source_line_key != null) byKey.set(String(covered.source_line_key), result);
                }
            }
            return byKey;
        };
        const resultFor = (byKey, line) => {
            const result = byKey.get(String(line.sourceLineKey));
            if (!result) throw new Error(`The capacity preview did not report replacement line "${line.sourceLineKey}".`);
            return result;
        };

        /* One check for the whole group, each piece recorded against its own
           scope's result. Only a capacity refusal falls back to checking each
           piece alone, so one refused piece never hides the others; the scope
           totals are summed below. */
        let unchecked = candidates;
        try {
            const byKey = resultsByKey(await check(candidates));
            const results = candidates.map((line) => resultFor(byKey, line));
            candidates.forEach((line, index) => record(line, results[index]));
            unchecked = [];
        } catch (error) {
            if (!isCapacityDecision(error)) throw error;
        }
        for (const line of unchecked) {
            try {
                record(line, resultFor(resultsByKey(await check([line])), line));
            } catch (error) {
                if (!isCapacityDecision(error)) throw error;
                record(line, error.details, error);
            }
        }
    }

    const scopes = new Map();
    for (const entry of checked) {
        if (entry.facts.scopeId == null) continue;
        const scope = scopes.get(entry.facts.scopeId)
            || { scopeId: entry.facts.scopeId, branchId: entry.group.branchId, requested: 0, facts: entry.facts, refusal: null };
        scope.requested += entry.quantity;
        if (scope.facts.norm == null && entry.facts.norm != null) scope.facts = entry.facts;
        /* A scope-level refusal other than the cap (norm, stock proof, review)
           applies to every piece of the scope. */
        if (entry.code && entry.code !== 'NORM_CAP_EXCEEDED' && !scope.refusal) {
            scope.refusal = { code: entry.code, message: entry.message, facts: entry.facts };
        }
        scopes.set(entry.facts.scopeId, scope);
    }
    for (const scope of scopes.values()) {
        if (scope.refusal) {
            Object.assign(scope, { code: scope.refusal.code, message: scope.refusal.message, facts: scope.refusal.facts });
            continue;
        }
        try {
            const capacity = calculateCapacity({
                norm: scope.facts.norm, stock: scope.facts.stock,
                commitments: scope.facts.commitments, requested: scope.requested,
            });
            Object.assign(scope, { code: null, message: null,
                facts: { ...scope.facts, allowance: capacity.allowance, overNorm: capacity.over_norm } });
        } catch (error) {
            if (!error?.code) throw error;
            Object.assign(scope, { code: error.code, message: error.message });
        }
    }

    const lines = checked.map((entry) => {
        const scope = entry.facts.scopeId == null ? null : scopes.get(entry.facts.scopeId);
        const facts = scope ? scope.facts : entry.facts;
        const blocking = SEND_BLOCKING_CODES.has(entry.code);
        const normCode = blocking ? null : ((scope ? scope.code : entry.code) ?? null);
        return {
            sourceLineKey: entry.key,
            vendorId: entry.group.vendorId,
            branchId: entry.group.branchId,
            quantity: entry.quantity,
            ready: !blocking,
            code: blocking ? entry.code : null,
            message: blocking ? entry.message : null,
            normCode,
            normMessage: normCode ? ((scope ? scope.message : entry.message) ?? null) : null,
            scopeId: facts.scopeId,
            norm: facts.norm,
            stock: facts.stock,
            commitments: facts.commitments,
            requested: scope ? scope.requested : null,
            allowance: facts.allowance,
            overNorm: facts.overNorm,
        };
    });
    return {
        ready: lines.every((line) => line.ready),
        normLimit: false,
        lines,
        scopes: [...scopes.values()].map((scope) => ({
            scopeId: scope.scopeId,
            branchId: scope.branchId,
            normCode: scope.code ?? null,
            normMessage: scope.message ?? null,
            norm: scope.facts.norm,
            stock: scope.facts.stock,
            commitments: scope.facts.commitments,
            requested: scope.requested,
            allowance: scope.facts.allowance,
            overNorm: scope.facts.overNorm,
        })),
    };
};

/**
 * Post-commit notification for createAndSendReplacementOrderTx.
 * Calling this before the owning transaction commits is a contract error.
 * Idempotent replays carry notification_required=false and are not rebroadcast.
 */
export const notifyReplacementOrderSent = (order) => {
    if (!order?.notification_required) return false;
    return safeBroadcast(
        [`vendor:${order.vendor_id}`, 'staff:orders'],
        { type: 'order.sent_to_vendor', payload: buildOrderEventPayload(order) },
        orderBroadcastScope(order),
    );
};

export const sendOrderToVendor = async (id, { actor, remarks }) => {
    assertOrderActionRole('send', actor);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const cur = await client.query(`SELECT * FROM vendors.orders WHERE id = $1 FOR UPDATE`, [id]);
        if (!cur.rowCount) throw fail(404, 'Order not found.');
        const row = cur.rows[0];
        assertOrderBranchAccess(row, actor);
        if (SEND_REPLAY_STATUSES.includes(row.status)) {
            if (cleanRemarks(remarks) != null && cleanRemarks(remarks) !== cleanRemarks(row.manager_remarks)) throw fail(409, 'The original send used different remarks.');
            await client.query('COMMIT');
            return await getOrder(id, { actor });
        }
        /* Showroom staff submit for approval; approvers go straight out —
           they ARE the approval, so routing their own order into the queue
           would just make them approve themselves. The matrix names which. */
        const nextStatus = assertOrderTransition('send', row, actor);
        const needsApproval = nextStatus === 'pending_approval';
        await revalidateCatalogOrderTx(client, row);
        /* An approver's own send is the approval (OQ-10b, U200): its remarks are
           the approver's note, so an already-counted scope now over norm asks for
           one instead of refusing outright. A showroom submit carries no note. */
        await enforceOrderCapacityTx(client, needsApproval
            ? { order: row, actor, commit: true }
            : { order: row, actor, commit: true, overNormReason: cleanRemarks(remarks) });

        await client.query(
            /* $3::text on EVERY occurrence, not just the CASEs. Without the
               casts Postgres deduces the parameter twice — varchar from
               "status = $3", text from the literal comparison — and refuses
               the whole statement with 42P08 "inconsistent types deduced". */
            `UPDATE vendors.orders SET
                 status = $3::text,
                 sent_at      = CASE WHEN $3::text = 'sent_to_vendor'   THEN NOW() ELSE sent_at      END,
                 submitted_at = CASE WHEN $3::text = 'pending_approval' THEN NOW() ELSE submitted_at END,
                 manager_remarks = COALESCE($1, manager_remarks),
                 updated_at = NOW()
              WHERE id = $2 AND status = 'draft_cart'`,
            [cleanRemarks(remarks), id, nextStatus],
        );

        /* Products stay 'approved' even when in active orders — same
         * jewellery design can be ordered multiple times. Order tracking
         * happens at the order_items level, not on product status. */

        await insertHistory(client, {
            orderId: id, fromStatus: row.status, toStatus: nextStatus, actor,
            remarks: cleanRemarks(remarks) || (needsApproval ? 'Submitted for approval.' : null),
        });
        await client.query('COMMIT');
        const fresh = await getOrder(id, { actor });

        if (needsApproval) {
            /* staff:orders ONLY. Telling the vendor about an order nobody has
               approved is precisely what this feature exists to prevent. */
            safeBroadcast(['staff:orders'],
                { type: 'order.pending_approval', payload: buildOrderEventPayload(fresh) },
                orderBroadcastScope(fresh));
        } else {
            safeBroadcast(
                [`vendor:${fresh.vendor_id}`, 'staff:orders'],
                { type: 'order.sent_to_vendor', payload: buildOrderEventPayload(fresh) },
                orderBroadcastScope(fresh),
            );
        }
        return fresh;
    } catch (err) {
        await client.query('ROLLBACK');
        await recordCapacityRejection(actor, id, err);
        throw err;
    } finally { client.release(); }
};

/**
 * Catalog drift between submit and approve: a product can be un-approved,
 * deleted or drop below the requested stock while the order waits.
 *
 * Read-only warning preview. Both send and approve repeat eligibility checks
 * under row locks at mutation time; a warning preview is never authorization.
 * Replacement lines carry product_id = NULL and are skipped.
 */
export const orderItemWarnings = async (orderId) => {
    /* Availability is the vendor's count less the pieces other open orders
       (every showroom, VENDOR_AVAILABILITY_CONSUMING_STATUSES) already hold —
       the same rule approval enforces. One grouped read, never per line. */
    const { rows } = await pool.query(
        `SELECT oi.product_id, (oi.quantity - oi.cancelled_qty) AS requested, oi.snapshot_name AS name,
                p.status AS current_status, p.stock_pcs,
                COALESCE(held.open_pcs, 0)::int AS open_pcs,
                GREATEST(p.stock_pcs - COALESCE(held.open_pcs, 0), 0)::int AS available_pcs
           FROM vendors.order_items oi
           JOIN vendors.products p ON p.id = oi.product_id
      LEFT JOIN (SELECT other.product_id, SUM(other.quantity - other.cancelled_qty)::int AS open_pcs
                   FROM vendors.order_items other
                   JOIN vendors.orders o ON o.id = other.order_id
                  WHERE o.status = ANY($2::text[]) AND o.id <> $1
                    AND other.product_id IN (SELECT mine.product_id FROM vendors.order_items mine WHERE mine.order_id = $1)
                  GROUP BY other.product_id) held ON held.product_id = oi.product_id
          WHERE oi.order_id = $1
            AND oi.quantity > oi.cancelled_qty
            AND (p.status <> 'approved' OR p.stock_pcs IS NULL
                 OR p.stock_pcs - COALESCE(held.open_pcs, 0) < oi.quantity - oi.cancelled_qty)
          ORDER BY oi.id`,
        [orderId, [...VENDOR_AVAILABILITY_CONSUMING_STATUSES]],
    );
    return rows.map((r) => ({
        ...r,
        available_pcs: r.stock_pcs == null ? null : r.available_pcs,
        issue: r.current_status !== 'approved' ? 'not_approved'
            : (r.stock_pcs != null && Number(r.stock_pcs) >= Number(r.requested) ? 'allocated_elsewhere' : 'insufficient_stock'),
    }));
};

/**
 * Approver signs off a showroom order — it goes to the vendor exactly as a
 * direct send would, and the vendor's existing order.sent_to_vendor listener
 * needs no change.
 */
export const approveOrder = async (id, { actor, remarks } = {}) => {
    assertOrderActionRole('approve', actor);
    const note = remarks == null || String(remarks).trim() === ''
        ? null : validateReason(remarks, 'Approval note');

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const cur = await client.query(`SELECT * FROM vendors.orders WHERE id = $1 FOR UPDATE`, [id]);
        if (!cur.rowCount) throw fail(404, 'Order not found.');
        const row = cur.rows[0];
        assertOrderBranchAccess(row, actor);
        if (isApprovalReplay(row, { toStatus: 'sent_to_vendor', actor, reason: note })) {
            await client.query('COMMIT');
            return await getOrder(id, { actor });
        }
        assertOrderTransition('approve', row, actor);
        await revalidateCatalogOrderTx(client, row);
        await enforceOrderCapacityTx(client, { order: row, actor, commit: true, overNormReason: note });

        /* FOR UPDATE already serialises two approvers; repeating the status
           predicate here keeps that guarantee if anyone later refactors the
           lock away. The rowCount check is what turns it into an error. */
        const upd = await client.query(
            `UPDATE vendors.orders SET
                 status = 'sent_to_vendor',
                 sent_at = NOW(),
                 approved_by_type = $2,
                 approved_by_id   = $3,
                 approval_reason  = $4,
                 updated_at = NOW()
              WHERE id = $1 AND status = 'pending_approval'
          RETURNING id`,
            [id, approverType(actor), actor?.sub || null, note],
        );
        if (!upd.rowCount) throw fail(409, 'Order status changed — please refresh.');

        await insertHistory(client, {
            orderId: id, fromStatus: row.status, toStatus: 'sent_to_vendor', actor,
            remarks: note || 'Approved and sent to vendor.',
        });
        await client.query('COMMIT');

        const fresh = await getOrder(id, { actor });
        safeBroadcast(
            [`vendor:${fresh.vendor_id}`, 'staff:orders'],
            { type: 'order.sent_to_vendor', payload: buildOrderEventPayload(fresh) },
            orderBroadcastScope(fresh),
        );
        safeBroadcast(['staff:orders'],
            { type: 'order.approved', payload: buildOrderEventPayload(fresh) },
            orderBroadcastScope(fresh));
        return fresh;
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        await recordCapacityRejection(actor, id, err);
        throw err;
    } finally { client.release(); }
};

/** Approver refuses the order. TERMINAL — the showroom raises a fresh one. */
export const rejectOrder = async (id, { reason, actor } = {}) => {
    assertOrderActionRole('reject_approval', actor);
    const cleanReason = validateReason(reason, 'Rejection reason');

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const cur = await client.query(`SELECT * FROM vendors.orders WHERE id = $1 FOR UPDATE`, [id]);
        if (!cur.rowCount) throw fail(404, 'Order not found.');
        const row = cur.rows[0];
        assertOrderBranchAccess(row, actor);
        if (isApprovalReplay(row, { toStatus: 'rejected_by_approver', actor, reason: cleanReason })) {
            await client.query('COMMIT');
            return await getOrder(id, { actor });
        }
        assertOrderTransition('reject_approval', row, actor);
        await cancelOrderCommitmentsTx(client, { orderId: id, actor, reason });

        const upd = await client.query(
            `UPDATE vendors.orders SET
                 status = 'rejected_by_approver',
                 rejected_at = NOW(),
                 approved_by_type = $2,
                 approved_by_id   = $3,
                 approval_reason  = $4,
                 updated_at = NOW()
              WHERE id = $1 AND status = 'pending_approval'
          RETURNING id`,
            [id, approverType(actor), actor?.sub || null, cleanReason],
        );
        if (!upd.rowCount) throw fail(409, 'Order status changed — please refresh.');

        await insertHistory(client, {
            orderId: id, fromStatus: row.status, toStatus: 'rejected_by_approver',
            actor, remarks: cleanReason,
        });
        await client.query('COMMIT');

        const fresh = await getOrder(id, { actor });
        /* staff:orders only — the vendor never saw this order and never will. */
        safeBroadcast(['staff:orders'], {
            type: 'order.rejected_by_approver',
            payload: { ...buildOrderEventPayload(fresh), reason: cleanReason },
        }, orderBroadcastScope(fresh));
        return fresh;
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally { client.release(); }
};

/* ─── CANCELLATION PRECONDITIONS (W3-03, W6-03) ───────────────────────
   A cancel may carry the state the caller believed it was acting on: the cart
   sends the status it read, a bulk cancel sends the updated_at it previewed.
   Both are optional; when they disagree with the locked row the answer is 409
   STATUS_CHANGED and nothing is written. Without them a cart that withdraws a
   draft can still hit an order head office approved a second earlier. */

const cancelFailure = (code, message, details = {}, status = 409) => capacityFailure(code, message, details, status);

const parseExpectedTimestamp = (value, label) => {
    if (value == null || String(value).trim() === '') return null;
    const parsed = new Date(value);
    if (!Number.isFinite(parsed.getTime())) throw fail(422, `${label} must be a timestamp.`);
    return parsed;
};

const assertExpectedOrderState = (row, { expectedStatus = null, expectedUpdatedAt = null } = {}) => {
    if (expectedStatus && String(expectedStatus) !== row.status) {
        throw cancelFailure('STATUS_CHANGED', 'Order status changed — please refresh.',
            { order_id: Number(row.id), status: row.status, expected_status: String(expectedStatus) });
    }
    if (!expectedUpdatedAt) return;
    const current = row.updated_at instanceof Date ? row.updated_at : new Date(row.updated_at);
    if (!Number.isFinite(current.getTime()) || current.getTime() !== expectedUpdatedAt.getTime()) {
        throw cancelFailure('STATUS_CHANGED', 'This order changed after it was selected — please refresh.',
            { order_id: Number(row.id), status: row.status,
                updated_at: Number.isFinite(current.getTime()) ? current.toISOString() : null });
    }
};

export const cancelOrder = async (id, { actor, remarks, expectedStatus = null, expectedUpdatedAt = null } = {}) => {
    assertOrderActionRole('cancel', actor);
    if (expectedStatus != null && String(expectedStatus).trim() !== '' && !ORDER_STATUSES.includes(String(expectedStatus))) {
        throw fail(422, 'expected_status must be a known order status.');
    }
    const wantStatus = expectedStatus == null || String(expectedStatus).trim() === '' ? null : String(expectedStatus);
    const wantUpdatedAt = parseExpectedTimestamp(expectedUpdatedAt, 'expected_updated_at');
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const cur = await client.query(`SELECT * FROM vendors.orders WHERE id = $1 FOR UPDATE`, [id]);
        if (!cur.rowCount) throw fail(404, 'Order not found.');
        const row = cur.rows[0];
        assertOrderBranchAccess(row, actor);
        /* The replay check comes first: a retry of a cancel this same actor
           already made is still that cancel, even though it moved updated_at.
           A cancel that ended as 'completed' (pieces had been received) is
           recognised by its history row, which started from a cancellable
           status — never from a commercial completion. */
        if (await isHistoryReplayTx(client, row, { toStatus: 'cancelled_by_manager', actor, remarks })
            || await isHistoryReplayTx(client, row, {
                toStatus: 'completed', actor, remarks: cancelledWithReceivedRemarks(cleanRemarks(remarks)),
                fromStatuses: PRE_CONFIRMATION_CANCEL_STATUSES,
            })) {
            await client.query('COMMIT');
            return await getOrder(id, { actor });
        }
        assertExpectedOrderState(row, { expectedStatus: wantStatus, expectedUpdatedAt: wantUpdatedAt });
        /* pending_approval is cancellable so a showroom user can withdraw their
           own request instead of leaving a zombie in the approver's queue — a
           withdrawal, not a rejection; the two stay separate statuses. Once the
           vendor has the order only an approver may pull it back: the matrix
           answers a showroom role 403 before commitments are touched. */
        assertOrderTransition('cancel', row, actor);
        const note = cleanRemarks(remarks);
        const released = await cancelOrderCommitmentsTx(client, { orderId: id, actor, reason: note || 'Order cancelled.' });

        /* Owner decision OQ-10: when the whole unreceived remainder is
           cancelled and some pieces were already received (reflected in
           stock), the order is COMPLETED, not cancelled — those pieces are
           real and keep their history. Nothing received → cancelled. */
        const receivedPcs = await receivedPiecesTx(client, id);
        const finalStatus = receivedPcs > 0 ? 'completed' : 'cancelled_by_manager';
        /* A completed order stays open to line figures and to later
           cancellation, so its lines must record what the commitments just
           released: ordered 20, received 12 → cancelled 8, nothing owed. A
           cancelled order is closed and its lines are read as such. */
        if (finalStatus === 'completed') {
            await recordWholeCancelOnLinesTx(client, { orderId: id, released, actor, reason: note });
        }
        const upd = finalStatus === 'completed'
            ? await client.query(
                `UPDATE vendors.orders SET
                     status = 'completed',
                     completed_at = COALESCE(completed_at, NOW()),
                     manager_remarks = COALESCE($1, manager_remarks),
                     updated_at = NOW()
                  WHERE id = $2 AND status = $3
              RETURNING id`,
                [note, id, row.status],
            )
            : await client.query(
                `UPDATE vendors.orders SET
                     status = 'cancelled_by_manager',
                     cancelled_at = NOW(),
                     manager_remarks = COALESCE($1, manager_remarks),
                     updated_at = NOW()
                  WHERE id = $2 AND status = $3
              RETURNING id`,
                [note, id, row.status],
            );
        if (!upd.rowCount) throw fail(409, 'Order status changed — please refresh.');
        /* No product status flip needed — products stay 'approved'. */

        await insertHistory(client, {
            orderId: id, fromStatus: row.status, toStatus: finalStatus, actor,
            remarks: finalStatus === 'completed' ? cancelledWithReceivedRemarks(note) : note,
        });
        await client.query('COMMIT');
        const fresh = await getOrder(id, { actor });
        /* Only tell the vendor if they were ever told about it in the first
           place. A withdrawn draft_cart / pending_approval order was never
           sent, so a cancellation toast would name an order the vendor cannot
           open — the same floor listOrders applies. */
        safeBroadcast(
            fresh.sent_at ? [`vendor:${fresh.vendor_id}`, 'staff:orders'] : ['staff:orders'],
            {
                type: finalStatus === 'completed' ? 'order.completed' : 'order.cancelled_by_manager',
                payload: buildOrderEventPayload(fresh),
            },
            orderBroadcastScope(fresh),
        );
        return fresh;
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally { client.release(); }
};

/* ─── LINE, REMAINDER AND BULK CANCELLATION (W6-03, W8-02) ─────────────
   Three entry points over one core:

   • cancelOrderLines — the pieces of named lines, or every eligible line, in
     ONE transaction: the capacity gate, the order FOR UPDATE, the policy on
     the locked status, the line rows FOR UPDATE, then
     cancelOrderCommitmentsTx per line.

       Before the vendor confirms (draft_cart, pending_approval,
       sent_to_vendor) the matrix's 'cancel' rule decides who may act, and
       the cancellation is final at once.

       After the vendor confirms (confirmed_by_vendor, dispatched, completed)
       the owner's OQ-10 policy applies. Inventory or admin FINALISE with the
       vendor's reference and a reason; there is no vendor acceptance step.
       Anyone else, or an approver still waiting for the vendor's reference,
       records a REQUEST, which moves nothing until it is decided. Every line
       carries the unreceived remainder the caller reviewed
       (expected_remaining); a difference is 409 COMMITMENT_CHANGED with the
       current figures.

   • decideCancellationRequest — inventory or admin accept a pending request
     through the same finalisation (with the vendor's reference), or decline
     it. Either way the request is cleared and the decision audited.

   • cancelOrdersBulk — each order in its OWN transaction through cancelOrder,
     so one refusal never rolls back the others: { cancelled, skipped, failed }.

   Only the UNRECEIVED remainder is ever released: a line's open quantity
   capped by its commitment's committed − cancelled − reflected (ordered 20,
   received 12, cancel the remaining 8 — Stock + Norms §11A). Received pieces
   keep their history. When no line still owes a piece the header follows the
   owner rule: some pieces received → completed; none received → cancelled.
   An active order is never left with nothing to fulfil. */

export const PRE_CONFIRMATION_CANCEL_STATUSES = Object.freeze(['draft_cart', 'pending_approval', 'sent_to_vendor']);
export const POST_CONFIRMATION_CANCEL_STATUSES = Object.freeze(['confirmed_by_vendor', 'dispatched', 'completed']);
/* The W6-03 name for the post-confirmation statuses, kept for its importers.
   Until OQ-10 was answered these statuses were refused with
   CANCELLATION_REQUIRES_POLICY; they now follow the policy above. */
export const CANCELLATION_POLICY_STATUSES = POST_CONFIRMATION_CANCEL_STATUSES;
export const ORDER_CANCEL_SELECTION_LIMIT = 500;
export const ORDER_CANCELLATION_MODES = Object.freeze(['finalise', 'request']);
export const ORDER_CANCEL_REASON_LABELS = Object.freeze({
    STATUS_NOT_CANCELLABLE:       'Cannot be cancelled in its current state',
    STATUS_CHANGED:               'Changed after it was selected',
    RECEIPTS_UNRESOLVED:          'Received pieces are not resolved yet',
    ROLE_NOT_PERMITTED:           'Your role cannot cancel this order',
    CANCELLATION_REQUIRES_POLICY: 'Confirmed by the vendor — cancel it from the order with the vendor reference',
    CANCELLATION_REQUEST_PENDING: 'A cancellation request is waiting for a decision',
    RECEIPT_TRACKING_UNAVAILABLE: 'Received pieces are not tracked for this line',
    NOTHING_UNRECEIVED:           'Every piece is received or cancelled',
    NOT_FOUND:                    'No longer visible to you',
});

/** 'pre_confirmation' | 'post_confirmation' | 'closed' for an order status. */
export const cancellationStage = (status) => {
    if (PRE_CONFIRMATION_CANCEL_STATUSES.includes(status)) return 'pre_confirmation';
    if (POST_CONFIRMATION_CANCEL_STATUSES.includes(status)) return 'post_confirmation';
    return 'closed';
};

const isoOrNull = (value) => {
    if (value == null || value === '') return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};

/* The pending request as the detail page reads it; null when none is pending. */
const pendingRequestView = (order) => {
    const request = order?.cancellation_request;
    if (!request || typeof request !== 'object') return null;
    const lines = (Array.isArray(request.lines) ? request.lines : []).map((line) => ({
        line_id: Number(line.line_id),
        name: line.name ?? null,
        vendor_product_code: line.vendor_product_code ?? null,
        quantity: Number(line.quantity),
        remaining_at_request: line.remaining_at_request == null ? null : Number(line.remaining_at_request),
    }));
    return {
        requested_at: isoOrNull(order.cancellation_requested_at),
        requested_by_type: order.cancellation_requested_by_type ?? null,
        requested_by_id: order.cancellation_requested_by_id ?? null,
        requested_by_name: request.requested_by_name ?? null,
        reason: request.reason ?? null,
        all_eligible: request.all_eligible === true,
        requested_pcs: lines.reduce((sum, line) => sum + (Number.isFinite(line.quantity) ? line.quantity : 0), 0),
        lines,
    };
};

/**
 * What this viewer may do about cancelling pieces of this order now. The
 * detail page draws its cancellation controls from this and nothing else;
 * every mutation re-applies the same rules to the row read FOR UPDATE.
 *
 * vendorOrder.rules.js states the same rules as its line actions
 * (cancel_lines, request, decide_cancellation; cleanup U192), and
 * vendorOrderValidation.test.js pins that this policy and the matrix agree
 * for every role, status and request state.
 */
export const lineCancellationPolicy = (order, actor) => {
    const stage = cancellationStage(order?.status);
    const group = orderActorGroup(actor);
    const pending = pendingRequestView(order);
    const policy = {
        stage,
        mode: null,
        can_finalise: false,
        can_request: false,
        can_decide: false,
        requires_vendor_reference: false,
        requires_expected_remaining: stage === 'post_confirmation',
        pending_request: pending,
    };
    if (!order || !['showroom', 'approver'].includes(group)) return policy;
    if (stage === 'pre_confirmation') {
        let permitted = true;
        try { assertOrderTransition('cancel', order, actor); } catch { permitted = false; }
        return { ...policy, mode: permitted ? 'finalise' : null, can_finalise: permitted };
    }
    if (stage !== 'post_confirmation') return policy;
    /* One pending request at a time: it is decided before anything else moves. */
    if (pending) return { ...policy, can_decide: group === 'approver', requires_vendor_reference: group === 'approver' };
    return {
        ...policy,
        mode: group === 'approver' ? 'finalise' : 'request',
        can_finalise: group === 'approver',
        can_request: true,
        requires_vendor_reference: group === 'approver',
    };
};

/* The cancellation picture of one order line, from the line row and its
   commitment (read together). A line without a commitment row is releasable
   in full only before confirmation — a draft line holds no obligation yet.
   After confirmation its received pieces are unknown, so it is never guessed
   releasable (releasable null, never 0). A closed order (cancelled or
   rejected, by a whole-order action) owes nothing and releases nothing, so
   every line reads 0 unreceived whatever its own record says. */
const lineCancellationFacts = (line, stage) => {
    const quantity = Number(line.quantity);
    const cancelledQty = Number(line.cancelled_qty || 0);
    const open = Math.max(0, quantity - cancelledQty);
    const tracked = line.committed_pcs != null;
    const received = tracked ? Number(line.reflected_pcs || 0) : null;
    if (stage === 'closed') return { quantity, cancelledQty, open, tracked, received, releasable: 0, outstanding: 0 };
    let releasable;
    if (tracked) {
        const commitmentRemaining = Number(line.committed_pcs) - Number(line.cancelled_pcs || 0) - Number(line.reflected_pcs || 0);
        releasable = Math.max(0, Math.min(open, commitmentRemaining));
    } else {
        releasable = stage === 'post_confirmation' ? null : open;
    }
    /* Still owed by the vendor: ordered, not cancelled, not received. */
    const outstanding = Math.max(0, open - (received ?? 0));
    return { quantity, cancelledQty, open, tracked, received, releasable, outstanding };
};

/* Why "every eligible line" leaves this line out, or null when it is in. */
const lineIneligibility = (facts, held) => {
    if (facts.releasable == null) return 'RECEIPT_TRACKING_UNAVAILABLE';
    if (facts.releasable <= 0) return 'NOTHING_UNRECEIVED';
    if (held) return 'RECEIPTS_UNRESOLVED';
    return null;
};

const cancelWholeNumber = (value, label, { min = 1 } = {}) => {
    const raw = typeof value === 'string' ? value.trim() : value;
    if (!/^\d+$/.test(String(raw ?? '')) || Number(raw) < min || Number(raw) > 2147483647) {
        throw fail(422, `${label} must be a whole number of at least ${min}.`);
    }
    return Number(raw);
};

const normalizeCancelLineInput = (lines) => {
    if (lines == null) return [];
    if (!Array.isArray(lines)) throw fail(422, 'lines must be an array of order lines.');
    if (lines.length > ORDER_CANCEL_SELECTION_LIMIT) throw fail(422, `Cancel at most ${ORDER_CANCEL_SELECTION_LIMIT} lines in one request.`);
    const seen = new Set();
    return lines.map((entry) => {
        const lineId = cancelWholeNumber(entry?.line_id ?? entry?.lineId ?? entry?.id, 'line_id');
        if (seen.has(lineId)) throw fail(422, `Line ${lineId} is listed twice.`);
        seen.add(lineId);
        const rawQuantity = entry?.quantity ?? entry?.pcs ?? null;
        const quantity = rawQuantity == null || String(rawQuantity).trim() === ''
            ? null
            : cancelWholeNumber(rawQuantity, 'quantity');
        const rawExpected = entry?.expected_remaining ?? entry?.expectedRemaining ?? null;
        const expectedRemaining = rawExpected == null || String(rawExpected).trim() === ''
            ? null
            : cancelWholeNumber(rawExpected, 'Expected unreceived quantity', { min: 0 });
        return { lineId, quantity, expectedRemaining };
    });
};

/* expected_remaining as { "<line id>": pcs } or [{ line_id, expected_remaining }]. */
const normalizeExpectedRemaining = (value) => {
    if (value == null) return null;
    let entries = null;
    if (Array.isArray(value)) {
        entries = value.map((entry) => [entry?.line_id ?? entry?.lineId, entry?.expected_remaining ?? entry?.expectedRemaining]);
    } else if (typeof value === 'object') {
        entries = Object.entries(value);
    }
    if (!entries) throw fail(422, 'The expected unreceived quantities must list each line and its pieces.');
    if (entries.length > ORDER_CANCEL_SELECTION_LIMIT) throw fail(422, `Name at most ${ORDER_CANCEL_SELECTION_LIMIT} lines in one request.`);
    const byLine = new Map();
    for (const [rawLineId, rawPcs] of entries) {
        const lineId = cancelWholeNumber(rawLineId, 'line_id');
        if (byLine.has(lineId)) throw fail(422, `Line ${lineId} is listed twice.`);
        byLine.set(lineId, cancelWholeNumber(rawPcs, 'Expected unreceived quantity', { min: 0 }));
    }
    return byLine;
};

const normalizeCancelMode = (value) => {
    if (value == null || String(value).trim() === '') return null;
    const mode = String(value).trim().toLowerCase() === 'finalize' ? 'finalise' : String(value).trim().toLowerCase();
    if (!ORDER_CANCELLATION_MODES.includes(mode)) throw fail(422, 'Choose whether to finalise the cancellation or record a request.');
    return mode;
};

const normalizeVendorReference = (value) => {
    const text = String(value ?? '').trim();
    if (!text) return null;
    if (text.length < 3 || text.length > 200) {
        throw capacityFailure('VENDOR_REFERENCE_INVALID',
            'Enter the vendor reference in 3 to 200 characters, such as the credit note, e-mail or call reference.', {}, 422);
    }
    return text;
};

const vendorReferenceRequired = (row) => cancelFailure('VENDOR_REFERENCE_REQUIRED',
    'Enter the vendor’s reference for this cancellation, such as the credit note, e-mail or call reference.',
    { order_id: Number(row?.id ?? 0) || null, status: row?.status ?? null }, 422);

const lockOrderForCancellationTx = async (client, id, actor) => {
    const cur = await client.query(`SELECT * FROM vendors.orders WHERE id = $1 FOR UPDATE`, [id]);
    if (!cur.rowCount) throw fail(404, 'Order not found.');
    const row = cur.rows[0];
    assertOrderBranchAccess(row, actor);
    return row;
};

/* Each line beside its commitment, the lines locked FOR UPDATE, so an open
   piece can be told from an unreceived one. */
const readCancellationLinesTx = async (client, id) => {
    try {
        const { rows } = await client.query(
            `SELECT oi.id, oi.quantity, oi.cancelled_qty, oi.snapshot_name, oi.snapshot_vendor_tag_id,
                    c.committed_pcs, c.cancelled_pcs, c.reflected_pcs
               FROM vendors.order_items oi
          LEFT JOIN inventory.order_commitments c ON c.order_line_id = oi.id
              WHERE oi.order_id = $1
              ORDER BY oi.id
                FOR UPDATE OF oi`,
            [id],
        );
        return rows;
    } catch (error) {
        if (!RECEIPT_SCHEMA_ERRORS.has(error?.code)) throw error;
        throw capacityFailure('ORDER_CAPACITY_NOT_CONFIGURED',
            'Stock order controls are not configured. Ask an administrator to apply the approved capacity migration.');
    }
};

/* After confirmation a cancellation is either finalised by an approver with
   the vendor's reference, or recorded as a request. */
const resolvePostConfirmationMode = (row, actor, { requestedMode, vendorReference }) => {
    if (row.cancellation_request) {
        throw cancelFailure('CANCELLATION_REQUEST_PENDING',
            'A cancellation request is already waiting on this order. Inventory or admin must accept or decline it first.',
            { order_id: Number(row.id), status: row.status, requested_at: isoOrNull(row.cancellation_requested_at) });
    }
    const group = orderActorGroup(actor);
    const mode = requestedMode ?? (group === 'approver' && vendorReference ? 'finalise' : 'request');
    if (mode === 'finalise') {
        if (group !== 'approver') {
            throw cancelFailure('CANCELLATION_FINALISE_NOT_PERMITTED',
                'Only inventory or admin can finalise a cancellation after the vendor has confirmed. Record a cancellation request instead.',
                { order_id: Number(row.id), status: row.status }, 403);
        }
        if (!vendorReference) throw vendorReferenceRequired(row);
    }
    return mode;
};

/* After confirmation every cancelled or requested line names the unreceived
   remainder its caller reviewed; any difference (a receipt reconciled, or
   someone else cancelled) refuses the whole request with the current figures.
   Before confirmation the check applies only when the caller sends one. */
const assertExpectedRemaining = ({ orderId, stage, targets, expectedMap, allEligible, lines, held, factsOf }) => {
    const post = stage === 'post_confirmation';
    /* "Every eligible line" with figures is reviewed as a whole: a line that
       became cancellable after the review is a change, not an omission. */
    const reviewedAsWhole = allEligible && Boolean(expectedMap);
    if (post && !reviewedAsWhole) {
        const missing = targets.filter((target) => target.expected == null);
        if (missing.length) {
            throw cancelFailure('EXPECTED_REMAINING_REQUIRED',
                'After the vendor has confirmed, send the unreceived quantity you reviewed for every line, so nothing is cancelled on figures that have since changed.',
                { order_id: Number(orderId), order_line_ids: missing.map(({ line }) => Number(line.id)) }, 422);
        }
    }
    const changed = [];
    const seen = new Set();
    for (const target of targets) {
        const lineId = Number(target.line.id);
        seen.add(lineId);
        if (target.expected == null && !(post && reviewedAsWhole)) continue;
        const current = factsOf(target.line).releasable;
        if (target.expected == null || current !== target.expected) {
            changed.push({ line_id: lineId, name: target.line.snapshot_name ?? null, expected_remaining: target.expected ?? null, remaining_pcs: current });
        }
    }
    if (allEligible && expectedMap) {
        const byId = new Map(lines.map((line) => [Number(line.id), line]));
        for (const [lineId, expected] of expectedMap) {
            if (seen.has(lineId) || held.has(lineId)) continue;
            const line = byId.get(lineId);
            const current = line ? factsOf(line).releasable : null;
            if ((current ?? 0) !== expected) {
                changed.push({ line_id: lineId, name: line?.snapshot_name ?? null, expected_remaining: expected, remaining_pcs: current });
            }
        }
    }
    if (changed.length) {
        throw cancelFailure('COMMITMENT_CHANGED',
            'The unreceived quantity on this order changed since you reviewed it. Check the current figures and try again.',
            { order_id: Number(orderId), lines: changed });
    }
};

/* A named line: must be tracked (after confirmation), must still owe the
   pieces asked for, and must not be held by an unresolved receipt. */
const assertNamedTargets = ({ orderId, targets, held, factsOf }) => {
    for (const target of targets) {
        const { line } = target;
        const facts = factsOf(line);
        if (facts.releasable == null) {
            throw cancelFailure('CANCEL_RECEIPT_TRACKING_UNAVAILABLE',
                'Received pieces are not tracked for this line, so its unreceived remainder is unknown. Review the order’s commitments first.',
                { order_id: Number(orderId), order_line_id: Number(line.id) });
        }
        const pcs = target.pcs ?? facts.releasable;
        if (facts.releasable <= 0 || pcs > facts.releasable) {
            throw cancelFailure('CANCEL_EXCEEDS_REMAINING',
                facts.releasable > 0
                    ? `Only ${facts.releasable} unreceived pcs remain on this line.`
                    : (facts.open > 0
                        ? 'Every remaining piece on this line has already been received.'
                        : 'This line is already fully cancelled.'),
                { order_id: Number(orderId), order_line_id: Number(line.id), remaining_pcs: facts.releasable, requested_pcs: pcs });
        }
        target.pcs = pcs;
    }
    const heldTargets = targets.filter(({ line }) => held.has(Number(line.id)));
    if (heldTargets.length) {
        throw capacityFailure('CANCEL_RECEIPTS_UNRESOLVED',
            'Verify, reconcile or reject pending received pieces before cancelling the unreceived remainder.',
            { order_id: Number(orderId), order_line_ids: heldTargets.map(({ line }) => Number(line.id)) });
    }
};

/* Nothing to release. Say WHICH it is: lines held by receipts the caller must
   resolve first, lines whose received pieces are not tracked, or nothing
   unreceived left at all. */
const nothingToCancel = (orderId, ineligible) => {
    const held = ineligible.filter(({ reasonCode }) => reasonCode === 'RECEIPTS_UNRESOLVED');
    if (held.length) {
        return capacityFailure('CANCEL_RECEIPTS_UNRESOLVED',
            'Verify, reconcile or reject pending received pieces before cancelling the unreceived remainder.',
            { order_id: Number(orderId), order_line_ids: held.map(({ line }) => Number(line.id)) });
    }
    const untracked = ineligible.filter(({ reasonCode }) => reasonCode === 'RECEIPT_TRACKING_UNAVAILABLE');
    if (untracked.length) {
        return cancelFailure('CANCEL_RECEIPT_TRACKING_UNAVAILABLE',
            'Received pieces are not tracked for the remaining lines, so their unreceived remainder is unknown. Review the order’s commitments first.',
            { order_id: Number(orderId), order_line_ids: untracked.map(({ line }) => Number(line.id)) });
    }
    return cancelFailure('CANCEL_NOTHING_REMAINING', 'Nothing unreceived is left to cancel on this order.', { order_id: Number(orderId) });
};

const withVendorReference = (lead, vendorReference, reason) => [
    lead,
    vendorReference ? `Vendor reference ${vendorReference}.` : null,
    reason,
].filter(Boolean).join(' ');

/* "Gold Ring × 8, Gold Chain × 5" — capped, so a 324-line order still writes
   a readable timeline entry. */
const piecesSummary = (targets) => {
    const shown = targets.slice(0, 8).map(({ line, pcs }) => `${line.snapshot_name || 'Item'} × ${pcs}`);
    const more = targets.length > shown.length ? `, and ${targets.length - shown.length} more line(s)` : '';
    const pcs = targets.reduce((sum, target) => sum + target.pcs, 0);
    return `Cancelled ${pcs} pcs on ${targets.length} line(s): ${shown.join(', ')}${more}.`;
};

/* The history remark a cancel that ended as 'completed' writes. It carries no
   figures, so a retry of the same cancel can be recognised by its text. */
const WHOLE_CANCEL_COMPLETION_LEAD = 'Unreceived remainder cancelled; received pieces kept, so the order is completed.';
const cancelledWithReceivedRemarks = (note) => [WHOLE_CANCEL_COMPLETION_LEAD, note].filter(Boolean).join(' ');

/* The lead of the history remark a line or remainder cancellation writes when
   it empties the order and completes it (finaliseLineCancellationTx). */
const LINE_CANCEL_COMPLETION_LEAD = 'Every unreceived piece cancelled (';

/* Whether a 'completed' history row was written by a cancellation rather than
   by completeOrder: its remarks open with one of the two leads above. */
const isCancellationCompletionRemark = (remarks) => {
    const text = String(remarks ?? '');
    return text.startsWith(WHOLE_CANCEL_COMPLETION_LEAD) || text.startsWith(LINE_CANCEL_COMPLETION_LEAD);
};

/* The statuses completeOrder moves an order from, as the matrix states them. */
const COMPLETE_FROM_STATUSES = Object.freeze([
    ...(ORDER_TRANSITIONS.find(({ action }) => action === 'complete')?.from ?? ['confirmed_by_vendor', 'dispatched']),
]);

/* Σ reflected pieces over the order's commitments; 0 when it has none. */
const receivedPiecesTx = async (client, orderId) => {
    const { rows } = await client.query(
        `SELECT COALESCE(SUM(c.reflected_pcs), 0)::int AS reflected_pcs, COUNT(c.committed_pcs)::int AS lines
           FROM inventory.order_commitments c
          WHERE c.order_id = $1`,
        [orderId],
    );
    return Number(rows[0]?.reflected_pcs || 0);
};

/* Record a whole-order cancel's released remainder on the lines: each line's
   released pieces are added to its cancelled quantity, with the reason and
   actor, in one statement. Capped at the line's open quantity, so the
   line's CHECK always holds. A line whose commitment released nothing (or
   that has no commitment) is left as it is. A database without the W6-03
   line columns keeps the release — the commitments did move — and has no
   line record to write. */
const recordWholeCancelOnLinesTx = async (client, { orderId, released, actor, reason }) => {
    const byLine = new Map();
    for (const entry of released || []) {
        const lineId = Number(entry?.order_line_id);
        const pcs = Number(entry?.released_pcs);
        if (!Number.isInteger(lineId) || lineId <= 0 || !Number.isInteger(pcs) || pcs <= 0) continue;
        byLine.set(lineId, (byLine.get(lineId) || 0) + pcs);
    }
    if (!byLine.size) return;
    await client.query('SAVEPOINT whole_cancel_lines');
    try {
        await client.query(
            `UPDATE vendors.order_items oi
                SET cancelled_qty     = oi.cancelled_qty + LEAST(oi.quantity - oi.cancelled_qty, r.pcs),
                    cancel_reason     = $4,
                    cancelled_by_type = $5,
                    cancelled_by_id   = $6,
                    cancelled_at      = NOW()
               FROM unnest($2::int[], $3::int[]) AS r(line_id, pcs)
              WHERE oi.order_id = $1 AND oi.id = r.line_id AND oi.quantity > oi.cancelled_qty`,
            [orderId, [...byLine.keys()], [...byLine.values()],
                reason || 'Order cancelled; unreceived remainder released.', actor?.account_type || null, actor?.sub ?? null],
        );
        await client.query('RELEASE SAVEPOINT whole_cancel_lines');
    } catch (error) {
        if (error?.code !== '42703') throw error;
        await client.query('ROLLBACK TO SAVEPOINT whole_cancel_lines');
    }
};

/**
 * Settle the order header after pieces left its lines (owner decision
 * OQ-10). `lines` are the order's lines as readCancellationLinesTx returns
 * them, read (or updated) AFTER the cancellation, and `row` is the order row
 * locked FOR UPDATE. Nothing left owed on any line → the order closes:
 * pieces were received → completed (they are real and keep their history);
 * nothing received → cancelled_by_manager. Otherwise the status stays, and
 * with `unmovedRemarks` a "pieces cancelled" history row (from = to) is
 * written; without it the caller has written its own.
 *
 * Shared by the line cancellation (finaliseLineCancellationTx) and by the
 * receipt dispositions and reversals that cancel pieces
 * (stockReceipt.service.js, cleanup U195), so both close an order the same
 * way. An order already closed by a whole-order action (cancelled or
 * rejected) is never moved. Runs inside the caller's transaction.
 *
 * Returns { finalStatus, moved, fromStatus, cancelledPcs, outstandingPcs, receivedPcs }.
 */
export const settleOrderAfterLineCancellationTx = async (client, {
    row, lines, stage = cancellationStage(row?.status), actor, reason, vendorReference = null, cancelledPcs = 0, unmovedRemarks = null,
}) => {
    const orderId = Number(row.id);
    if (stage === 'closed') {
        return { finalStatus: row.status, moved: false, fromStatus: row.status, cancelledPcs, outstandingPcs: 0, receivedPcs: null };
    }
    const after = lines.map((line) => lineCancellationFacts(line, stage));
    const outstandingAfter = after.reduce((sum, facts) => sum + facts.outstanding, 0);
    const receivedTotal = after.reduce((sum, facts) => sum + (facts.received ?? 0), 0);
    const finalStatus = outstandingAfter === 0
        ? (receivedTotal > 0 ? 'completed' : 'cancelled_by_manager')
        : row.status;
    const moved = finalStatus !== row.status;

    if (moved && finalStatus === 'cancelled_by_manager') {
        const upd = await client.query(
            `UPDATE vendors.orders SET
                 status = 'cancelled_by_manager',
                 cancelled_at = NOW(),
                 manager_remarks = COALESCE($1, manager_remarks),
                 updated_at = NOW()
              WHERE id = $2 AND status = $3
          RETURNING id`,
            [reason, orderId, row.status],
        );
        if (!upd.rowCount) throw fail(409, 'Order status changed — please refresh.');
        await insertHistory(client, {
            orderId, fromStatus: row.status, toStatus: 'cancelled_by_manager', actor,
            remarks: withVendorReference('Every remaining piece cancelled.', vendorReference, reason),
        });
    } else if (moved) {
        const upd = await client.query(
            `UPDATE vendors.orders SET
                 status = 'completed',
                 completed_at = COALESCE(completed_at, NOW()),
                 updated_at = NOW()
              WHERE id = $1 AND status = $2
          RETURNING id`,
            [orderId, row.status],
        );
        if (!upd.rowCount) throw fail(409, 'Order status changed — please refresh.');
        await insertHistory(client, {
            orderId, fromStatus: row.status, toStatus: 'completed', actor,
            remarks: withVendorReference(
                `${LINE_CANCEL_COMPLETION_LEAD}${cancelledPcs} pcs); ${receivedTotal} received pcs kept, so the order is completed.`,
                vendorReference, reason),
        });
    } else if (unmovedRemarks) {
        await client.query(`UPDATE vendors.orders SET updated_at = NOW() WHERE id = $1`, [orderId]);
        await insertHistory(client, {
            orderId, fromStatus: row.status, toStatus: row.status, actor, remarks: unmovedRemarks,
        });
    }
    return { finalStatus, moved, fromStatus: row.status, cancelledPcs, outstandingPcs: outstandingAfter, receivedPcs: receivedTotal };
};

/* The receipt side of U195: re-read the order row FOR UPDATE and its lines
   (with their commitments) after a receipt disposition or reversal cancelled
   pieces, then settle the header. The caller already wrote the "pieces
   cancelled" history row. Returns the settle outcome. */
export const settleOrderAfterReceiptCancellationTx = async (client, { orderId, actor, reason, vendorReference = null, cancelledPcs = 0 }) => {
    const found = await client.query(`SELECT * FROM vendors.orders WHERE id = $1 FOR UPDATE`, [orderId]);
    if (!found.rowCount) throw fail(404, 'Order not found.');
    const row = found.rows[0];
    const lines = await readCancellationLinesTx(client, orderId);
    return settleOrderAfterLineCancellationTx(client, {
        row, lines, stage: cancellationStage(row.status), actor, reason, vendorReference, cancelledPcs,
    });
};

/**
 * Release the named pieces and settle the order header. Runs inside the
 * caller's transaction after every check has passed.
 *
 * Returns { finalStatus, moved, cancelledPcs, releasedByLine }.
 */
const finaliseLineCancellationTx = async (client, { row, lines, targets, actor, reason, vendorReference, stage, request = null }) => {
    const orderId = Number(row.id);
    const before = targets.map(({ line }) => {
        const facts = lineCancellationFacts(line, stage);
        return {
            order_line_id: Number(line.id), quantity: facts.quantity, cancelled_qty: facts.cancelledQty,
            received_pcs: facts.received, unreceived_pcs: facts.releasable,
        };
    });
    /* Capacity first: it refuses an over-cancellation or an unresolved receipt
       before a single order line is touched. */
    const released = await cancelOrderCommitmentsTx(client, {
        orderId, actor, reason,
        lineQuantities: new Map(targets.map(({ line, pcs }) => [Number(line.id), pcs])),
    });
    const releasedByLine = new Map(released.map((entry) => [Number(entry.order_line_id), entry]));

    for (const { line, pcs } of targets) {
        const params = [line.id, orderId, pcs, reason, actor?.account_type || null, actor?.sub ?? null];
        /* The vendor's reference is written only when there is one, so a
           pre-confirmation withdrawal never needs the W8-02 column. */
        let referenceSql = '';
        if (vendorReference) {
            params.push(vendorReference);
            referenceSql = `,
                        cancel_vendor_reference = $${params.length}`;
        }
        const updated = await client.query(
            `UPDATE vendors.order_items
                SET cancelled_qty     = cancelled_qty + $3,
                    cancel_reason     = $4,
                    cancelled_by_type = $5,
                    cancelled_by_id   = $6,
                    cancelled_at      = NOW()${referenceSql}
              WHERE id = $1 AND order_id = $2 AND quantity - cancelled_qty >= $3
          RETURNING quantity - cancelled_qty AS remaining_qty`,
            params,
        );
        if (!updated.rowCount) throw fail(409, 'Order lines changed — please refresh.');
        line.cancelled_qty = Number(line.cancelled_qty || 0) + pcs;
        if (line.committed_pcs != null) line.cancelled_pcs = Number(line.cancelled_pcs || 0) + pcs;
    }

    const cancelledPcs = targets.reduce((sum, target) => sum + target.pcs, 0);
    const { finalStatus, moved } = await settleOrderAfterLineCancellationTx(client, {
        row, lines, stage, actor, reason, vendorReference, cancelledPcs,
        /* The status does not move, so the history row keeps it: from_status =
           to_status is the "pieces cancelled" shape the timeline labels. The
           per-line before/after is in audit.stock_order_events. */
        unmovedRemarks: withVendorReference(piecesSummary(targets), vendorReference, reason),
    });

    if (stage === 'post_confirmation') {
        await writeStockOrderEventTx(client, {
            event: 'order_remainder_cancelled', actor, orderId, reason, before,
            after: {
                vendor_reference: vendorReference,
                decided_via: request ? 'request' : 'direct',
                request,
                from_status: row.status,
                to_status: finalStatus,
                lines: targets.map(({ line, pcs }) => {
                    const facts = lineCancellationFacts(line, stage);
                    return {
                        order_line_id: Number(line.id), cancelled_pcs: pcs, cancelled_qty: facts.cancelledQty,
                        received_pcs: facts.received, unreceived_pcs: facts.releasable,
                        released_commitment_pcs: releasedByLine.get(Number(line.id))?.released_pcs ?? 0,
                    };
                }),
            },
        });
    }
    return { finalStatus, moved, cancelledPcs, releasedByLine };
};

/* The per-line entries a cancellation answers with: one per line the caller
   acted on, cancelled, requested or not — a line skipped because its receipts
   are unresolved is reported, never silently absent. */
const lineResult = (line, stage, { status, pcs = 0, reasonCode = null, releasedByLine = null }) => {
    const facts = lineCancellationFacts(line, stage);
    return {
        line_id: Number(line.id),
        name: line.snapshot_name ?? null,
        vendor_product_code: line.snapshot_vendor_tag_id ?? null,
        status,
        reason_code: reasonCode,
        reason_label: reasonCode ? (ORDER_CANCEL_REASON_LABELS[reasonCode] ?? null) : null,
        cancelled_pcs: status === 'cancelled' ? pcs : 0,
        requested_pcs: status === 'requested' ? pcs : 0,
        remaining_pcs: facts.open,
        received_pcs: facts.received,
        remaining_releasable_pcs: facts.releasable,
        released_commitment_pcs: status === 'cancelled' ? (releasedByLine?.get(Number(line.id))?.released_pcs ?? 0) : 0,
    };
};

const orderPieceTotals = (lines, stage) => {
    const facts = lines.map((line) => lineCancellationFacts(line, stage));
    return {
        open_pcs: facts.reduce((sum, entry) => sum + entry.open, 0),
        outstanding_pcs: facts.reduce((sum, entry) => sum + entry.outstanding, 0),
        releasable_pcs: facts.reduce((sum, entry) => sum + (entry.releasable ?? 0), 0),
        /* Lines whose unreceived remainder is unknown are counted, not zeroed. */
        untracked_lines: facts.filter((entry) => entry.releasable == null).length,
    };
};

export const finalisedEventType = ({ moved, finalStatus }) => {
    if (moved && finalStatus === 'cancelled_by_manager') return 'order.cancelled_by_manager';
    if (moved && finalStatus === 'completed') return 'order.completed';
    return 'order.lines_cancelled';
};

/**
 * Cancel pieces of one order's lines.
 *
 * input: { lines: [{ line_id, quantity?, expected_remaining? }] } or
 * { all_eligible: true, expected_remaining?: { <line_id>: pcs } }, plus
 * `reason`, optional `expected_updated_at`, and after vendor confirmation
 * `vendor_reference` and `mode` ('finalise' | 'request'). A missing quantity
 * means the line's whole unreceived remainder.
 *
 * Returns { order, mode: 'finalised'|'requested', final_status,
 * order_cancelled, order_completed, open_pcs, outstanding_pcs,
 * releasable_pcs, untracked_lines, results: [...] }.
 */
export const cancelOrderLines = async (id, input = {}, actor) => {
    assertOrderActionRole('cancel', actor);
    const reason = validateReason(input?.reason, 'Cancellation reason');
    const allEligible = input?.all_eligible === true || input?.allEligible === true;
    const requested = normalizeCancelLineInput(input?.lines);
    if (allEligible && requested.length) throw fail(422, 'Cancel either the named lines or every eligible line, not both.');
    if (!allEligible && !requested.length) throw fail(422, 'Select at least one order line to cancel.');
    const expectedUpdatedAt = parseExpectedTimestamp(input?.expected_updated_at ?? input?.expectedUpdatedAt, 'expected_updated_at');
    const vendorReference = normalizeVendorReference(input?.vendor_reference ?? input?.vendorReference);
    const requestedMode = normalizeCancelMode(input?.mode);
    const expectedMap = normalizeExpectedRemaining(input?.expected_remaining ?? input?.expectedRemaining);

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const row = await lockOrderForCancellationTx(client, id, actor);
        assertExpectedOrderState(row, { expectedUpdatedAt });
        const stage = cancellationStage(row.status);
        let mode = 'finalise';
        if (stage === 'post_confirmation') {
            mode = resolvePostConfirmationMode(row, actor, { requestedMode, vendorReference });
        } else {
            /* Before confirmation the matrix a whole-order cancel uses decides:
               a showroom may withdraw its own draft or pending request, only an
               approver may pull back an order the vendor already has, and a
               closed order is 409. Read from 'cancel', which the rules'
               cancel_lines entry mirrors before confirmation. */
            assertOrderTransition('cancel', row, actor);
            if (requestedMode === 'request') {
                throw cancelFailure('CANCELLATION_REQUEST_NOT_NEEDED',
                    'The vendor has not confirmed this order, so its pieces are cancelled directly; no request is needed.',
                    { order_id: Number(id), status: row.status }, 422);
            }
        }

        const lines = await readCancellationLinesTx(client, id);
        if (!lines.length) throw fail(409, 'This order has no lines to cancel.');
        const byId = new Map(lines.map((line) => [Number(line.id), line]));
        const factsOf = (line) => lineCancellationFacts(line, stage);
        /* Which lines a received-but-unresolved piece still holds. "Every
           eligible line" leaves them out and reports them — one line awaiting
           verification must not strand the order's other lines. A line named
           by id is refused: the caller asked for that line. */
        const held = new Set(await unresolvedReceiptLinesTx(client, id, lines.map((line) => Number(line.id))));

        const targets = [];
        const ineligible = [];
        if (allEligible) {
            for (const line of lines) {
                const facts = factsOf(line);
                if (facts.open <= 0) continue;
                const reasonCode = lineIneligibility(facts, held.has(Number(line.id)));
                if (reasonCode === 'NOTHING_UNRECEIVED') continue;
                if (reasonCode) { ineligible.push({ line, reasonCode }); continue; }
                targets.push({ line, pcs: facts.releasable, expected: expectedMap?.get(Number(line.id)) ?? null });
            }
        } else {
            for (const ask of requested) {
                const line = byId.get(ask.lineId);
                if (!line) {
                    throw cancelFailure('ORDER_LINE_NOT_FOUND', 'That line is not on this order.',
                        { order_id: Number(id), order_line_id: ask.lineId }, 404);
                }
                targets.push({ line, pcs: ask.quantity, expected: ask.expectedRemaining ?? expectedMap?.get(ask.lineId) ?? null });
            }
        }

        /* The figures the caller reviewed come first: a changed remainder is
           reported with the current numbers before any other refusal. */
        assertExpectedRemaining({ orderId: id, stage, targets, expectedMap, allEligible, lines, held, factsOf });
        if (!allEligible) assertNamedTargets({ orderId: id, targets, held, factsOf });
        if (!targets.length) throw nothingToCancel(id, ineligible);

        if (mode === 'request') {
            const request = {
                lines: targets.map(({ line, pcs }) => ({
                    line_id: Number(line.id),
                    name: line.snapshot_name ?? null,
                    vendor_product_code: line.snapshot_vendor_tag_id ?? null,
                    quantity: pcs,
                    remaining_at_request: factsOf(line).releasable,
                })),
                all_eligible: allEligible,
                reason,
                requested_by_name: actor?.full_name ?? null,
                ineligible: ineligible.map(({ line, reasonCode }) => ({ line_id: Number(line.id), reason_code: reasonCode })),
            };
            const upd = await client.query(
                `UPDATE vendors.orders SET
                     cancellation_request = $2::jsonb,
                     cancellation_requested_at = NOW(),
                     cancellation_requested_by_type = $3,
                     cancellation_requested_by_id = $4,
                     updated_at = NOW()
                  WHERE id = $1 AND status = $5 AND cancellation_request IS NULL
              RETURNING id`,
                [id, JSON.stringify(request), approverType(actor), actor?.sub ?? null, row.status],
            );
            if (!upd.rowCount) throw fail(409, 'Order changed — please refresh.');
            /* A request moves no commitment and no status: it is an audit
               event, not a status-history row, and the vendor never sees it. */
            await writeStockOrderEventTx(client, { event: 'order_cancellation_requested', actor, orderId: Number(id), reason, after: request });
            await client.query('COMMIT');

            const fresh = await getOrder(id, { actor });
            safeBroadcast(['staff:orders'],
                { type: 'order.cancellation_requested', payload: buildOrderEventPayload(fresh || row) },
                orderBroadcastScope(fresh || row));
            return {
                order: fresh,
                mode: 'requested',
                final_status: fresh?.status ?? row.status,
                order_cancelled: false,
                order_completed: false,
                ...orderPieceTotals(lines, stage),
                results: [
                    ...targets.map(({ line, pcs }) => lineResult(line, stage, { status: 'requested', pcs })),
                    ...ineligible.map(({ line, reasonCode }) => lineResult(line, stage, { status: 'ineligible', reasonCode })),
                ],
            };
        }

        const outcome = await finaliseLineCancellationTx(client, {
            row, lines, targets, actor, reason, vendorReference: vendorReference ?? null, stage,
        });
        await client.query('COMMIT');

        const fresh = await getOrder(id, { actor });
        /* Broadcast on EVERY commitment-changing path, not only when the order
           closes: a partial cancellation moves the released pieces out of the
           outstanding and norm-allowance figures other staff are looking at,
           and a vendor holding the order has just had its quantities changed.
           Same channel floor as a whole-order cancel — an order the vendor
           never saw produces no vendor event. */
        const scope = fresh || row;
        safeBroadcast(
            scope.sent_at ? [`vendor:${scope.vendor_id}`, 'staff:orders'] : ['staff:orders'],
            { type: finalisedEventType(outcome), payload: buildOrderEventPayload(scope) },
            orderBroadcastScope(scope),
        );
        return {
            order: fresh,
            mode: 'finalised',
            final_status: outcome.finalStatus,
            order_cancelled: outcome.moved && outcome.finalStatus === 'cancelled_by_manager',
            order_completed: outcome.moved && outcome.finalStatus === 'completed',
            ...orderPieceTotals(lines, stage),
            results: [
                ...targets.map(({ line, pcs }) => lineResult(line, stage, { status: 'cancelled', pcs, releasedByLine: outcome.releasedByLine })),
                ...ineligible.map(({ line, reasonCode }) => lineResult(line, stage, { status: 'ineligible', reasonCode })),
            ],
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        await recordCapacityRejection(actor, id, err);
        throw err;
    } finally { client.release(); }
};

/* A retried decision that already committed returns the order as it stands:
   the latest decision event on this order is the same actor's, with the same
   outcome, reason and vendor reference. Different remarks are 409. */
const isCancellationDecisionReplayTx = async (client, row, { accept, reason, vendorReference, actor }) => {
    if (actor?.sub == null) return false;
    const { rows } = await client.query(
        `SELECT event_type, actor_type, actor_id, reason, after_state
           FROM audit.stock_order_events
          WHERE order_id = $1 AND event_type = ANY($2::text[])
          ORDER BY id DESC
          LIMIT 1`,
        [row.id, ['order_cancellation_requested', 'order_cancellation_declined', 'order_remainder_cancelled']],
    );
    const last = rows[0];
    if (!last || last.actor_id == null) return false;
    if (last.actor_type !== (actor.account_type || 'system') || Number(last.actor_id) !== Number(actor.sub)) return false;
    const after = last.after_state && typeof last.after_state === 'object' ? last.after_state : {};
    const sameDecision = accept
        ? last.event_type === 'order_remainder_cancelled' && after.decided_via === 'request'
            && cleanRemarks(after.vendor_reference) === cleanRemarks(vendorReference)
        : last.event_type === 'order_cancellation_declined';
    if (!sameDecision) return false;
    if (cleanRemarks(last.reason) !== cleanRemarks(reason)) throw fail(409, DIFFERENT_REMARKS);
    return true;
};

/**
 * Accept or decline the order's pending cancellation request (W8-02).
 *
 * input: { accept: true, reason, vendor_reference, expected_updated_at?,
 * expected_remaining? } or { accept: false, reason, expected_updated_at? }.
 * Inventory or admin only. Accepting finalises exactly the requested pieces,
 * after checking each line's unreceived remainder against the figure the
 * request recorded (or the caller's expected_remaining); a difference is 409
 * COMMITMENT_CHANGED and nothing moves. Either decision clears the request.
 */
export const decideCancellationRequest = async (id, input = {}, actor) => {
    if (orderActorGroup(actor) !== 'approver') {
        throw cancelFailure('CANCELLATION_DECISION_NOT_PERMITTED',
            'Only inventory or admin can accept or decline a cancellation request.', {}, 403);
    }
    const accept = input?.accept;
    if (accept !== true && accept !== false) throw fail(422, 'Choose whether to accept or decline the cancellation request.');
    const reason = validateReason(input?.reason, accept ? 'Cancellation reason' : 'Decline reason');
    const vendorReference = normalizeVendorReference(input?.vendor_reference ?? input?.vendorReference);
    if (accept && !vendorReference) throw vendorReferenceRequired({ id });
    const expectedUpdatedAt = parseExpectedTimestamp(input?.expected_updated_at ?? input?.expectedUpdatedAt, 'expected_updated_at');
    const expectedMap = normalizeExpectedRemaining(input?.expected_remaining ?? input?.expectedRemaining);

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const row = await lockOrderForCancellationTx(client, id, actor);
        if (!row.cancellation_request) {
            if (await isCancellationDecisionReplayTx(client, row, { accept, reason, vendorReference, actor })) {
                await client.query('COMMIT');
                return { order: await getOrder(id, { actor }), decision: accept ? 'accepted' : 'declined', replayed: true, final_status: row.status, results: [] };
            }
            throw cancelFailure('CANCELLATION_REQUEST_NOT_FOUND',
                'No cancellation request is waiting on this order. Refresh the order.',
                { order_id: Number(id), status: row.status });
        }
        assertExpectedOrderState(row, { expectedUpdatedAt });
        const stage = cancellationStage(row.status);
        if (stage !== 'post_confirmation') {
            throw cancelFailure('STATUS_CHANGED', 'Order status changed — please refresh.',
                { order_id: Number(id), status: row.status });
        }
        const pending = pendingRequestView(row);
        const requestMeta = {
            requested_at: pending.requested_at,
            requested_by_type: pending.requested_by_type,
            requested_by_id: pending.requested_by_id,
            requested_by_name: pending.requested_by_name,
            reason: pending.reason,
            all_eligible: pending.all_eligible,
        };

        const cleared = await client.query(
            `UPDATE vendors.orders SET
                 cancellation_request = NULL,
                 cancellation_requested_at = NULL,
                 cancellation_requested_by_type = NULL,
                 cancellation_requested_by_id = NULL,
                 updated_at = NOW()
              WHERE id = $1 AND cancellation_request IS NOT NULL
          RETURNING id`,
            [id],
        );
        if (!cleared.rowCount) throw fail(409, 'Order changed — please refresh.');

        if (!accept) {
            await writeStockOrderEventTx(client, {
                event: 'order_cancellation_declined', actor, orderId: Number(id), reason,
                before: row.cancellation_request, after: { decision: 'declined', request: requestMeta },
            });
            await client.query('COMMIT');
            const fresh = await getOrder(id, { actor });
            safeBroadcast(['staff:orders'],
                { type: 'order.cancellation_declined', payload: buildOrderEventPayload(fresh || row) },
                orderBroadcastScope(fresh || row));
            return {
                order: fresh,
                decision: 'declined',
                final_status: fresh?.status ?? row.status,
                results: pending.lines.map((line) => ({
                    line_id: line.line_id, name: line.name, vendor_product_code: line.vendor_product_code,
                    status: 'declined', reason_code: null, reason_label: null,
                    cancelled_pcs: 0, requested_pcs: line.quantity,
                })),
            };
        }

        const lines = await readCancellationLinesTx(client, id);
        const byId = new Map(lines.map((line) => [Number(line.id), line]));
        const factsOf = (line) => lineCancellationFacts(line, stage);
        const held = new Set(await unresolvedReceiptLinesTx(client, id, lines.map((line) => Number(line.id))));
        if (!pending.lines.length) {
            throw cancelFailure('CANCELLATION_REQUEST_EMPTY', 'This cancellation request names no pieces. Decline it and raise a new one.', { order_id: Number(id) });
        }
        const targets = pending.lines.map((entry) => {
            const line = byId.get(entry.line_id);
            if (!line) {
                throw cancelFailure('ORDER_LINE_NOT_FOUND', 'A requested line is no longer on this order.',
                    { order_id: Number(id), order_line_id: entry.line_id }, 404);
            }
            return { line, pcs: entry.quantity, expected: expectedMap?.get(entry.line_id) ?? entry.remaining_at_request };
        });
        assertExpectedRemaining({ orderId: id, stage, targets, expectedMap: null, allEligible: false, lines, held, factsOf });
        assertNamedTargets({ orderId: id, targets, held, factsOf });

        const outcome = await finaliseLineCancellationTx(client, {
            row, lines, targets, actor, reason, vendorReference, stage, request: requestMeta,
        });
        await client.query('COMMIT');

        const fresh = await getOrder(id, { actor });
        const scope = fresh || row;
        safeBroadcast(
            [`vendor:${scope.vendor_id}`, 'staff:orders'],
            { type: finalisedEventType(outcome), payload: buildOrderEventPayload(scope) },
            orderBroadcastScope(scope),
        );
        return {
            order: fresh,
            decision: 'accepted',
            mode: 'finalised',
            final_status: outcome.finalStatus,
            order_cancelled: outcome.moved && outcome.finalStatus === 'cancelled_by_manager',
            order_completed: outcome.moved && outcome.finalStatus === 'completed',
            ...orderPieceTotals(lines, stage),
            results: targets.map(({ line, pcs }) => lineResult(line, stage, { status: 'cancelled', pcs, releasedByLine: outcome.releasedByLine })),
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        await recordCapacityRejection(actor, id, err);
        throw err;
    } finally { client.release(); }
};

const normalizeCancelSelectionIds = (orderIds) => {
    if (orderIds == null) return [];
    if (!Array.isArray(orderIds)) throw fail(422, 'order_ids must be an array of order ids.');
    if (orderIds.length > ORDER_CANCEL_SELECTION_LIMIT) {
        throw fail(422, `Select at most ${ORDER_CANCEL_SELECTION_LIMIT} orders at a time.`);
    }
    return [...new Set(orderIds.map((value) => cancelWholeNumber(value, 'order id')))];
};

/* Why one order cannot be cancelled now, from the same matrix the mutation
   asserts. Role first (403), then the status (409). */
const cancelIneligibility = (row, actor) => {
    try {
        assertOrderTransition('cancel', row, actor);
    } catch (error) {
        return error?.status === 403 ? 'ROLE_NOT_PERMITTED' : 'STATUS_NOT_CANCELLABLE';
    }
    if (row.receipts_unresolved) return 'RECEIPTS_UNRESOLVED';
    return null;
};

/**
 * Preview a cancellation selection: the visible page (`orderIds`) or every
 * order matching the list `filters`, capped at 500 and scoped exactly like the
 * list. Returns { selection_fingerprint, total, eligible, ineligible }.
 */
export const resolveOrderCancelSelection = async ({ orderIds = [], filters = null } = {}, actor) => {
    assertOrderActionRole('cancel', actor);
    const ids = normalizeCancelSelectionIds(orderIds);
    if (!ids.length && !filters) throw fail(422, 'Name the orders to cancel, or the filters that select them.');

    const build = () => {
        if (!ids.length) return buildOrderListWhere(filters, { actor });
        const params = [ids];
        const branchScope = actor ? appendBranchScope({ actor, params }) : '';
        return { params, whereSql: `WHERE o.id = ANY($1::int[]) ${branchScope}`.trim() };
    };

    const run = async (withReceipts) => {
        const { params, whereSql } = build();
        /* Grouped receipt totals (never a per-row LATERAL), and one EXISTS for
           the receipt pieces that are neither reflected nor rejected nor
           settled by a disposition (returned, written off, retained): the
           open-piece rule the write path uses (receiptLineOpenPcsSql). */
        const unresolvedSql = `EXISTS (SELECT 1 FROM inventory.stock_receipts r
                     JOIN inventory.stock_receipt_lines l ON l.receipt_id = r.id
                    WHERE r.order_id = o.id AND r.state IN ('recorded','exception','verified')
                      AND ${receiptLineOpenPcsSql('l')} > (SELECT COUNT(*) FROM inventory.stock_receipt_reconciliations x
                                         WHERE x.receipt_line_id = l.id AND x.state = 'reflected'))`;
        const dataSql = `
        SELECT o.id, o.order_no, o.status, o.updated_at, o.branch_id, o.vendor_id, o.order_type,
               o.submitted_at, o.sent_at,
               ${withReceipts ? `k.outstanding_pcs, ${unresolvedSql} AS receipts_unresolved`
                              : 'NULL::int AS outstanding_pcs, FALSE AS receipts_unresolved'}
          FROM vendors.orders o
          JOIN vendors.accounts v ON v.id = o.vendor_id
          ${withReceipts ? receiptTotalsJoinSql() : ''}
          ${whereSql}
         ORDER BY o.created_at DESC, o.id DESC
         LIMIT $${params.length + 1}`;
        const countSql = `SELECT COUNT(*)::int AS total
                            FROM vendors.orders o
                            JOIN vendors.accounts v ON v.id = o.vendor_id
                            ${withReceipts ? receiptTotalsJoinSql() : ''}
                            ${whereSql}`;
        const [c, r] = await Promise.all([
            pool.query(countSql, params),
            pool.query(dataSql, [...params, ORDER_CANCEL_SELECTION_LIMIT]),
        ]);
        return { total: c.rows[0].total, rows: r.rows };
    };

    let result;
    try {
        result = await run(true);
    } catch (error) {
        if (!RECEIPT_SCHEMA_ERRORS.has(error?.code)) throw error;
        /* The same rule listOrders and statsOrders apply: a filter that MEANS a
           receipt fact cannot be answered at all without the receipt tables.
           buildOrderListWhere still emits `k.outstanding_pcs > 0` (and the
           receipt-state expression) for those filters, so retrying without the
           join would reference alias k with no join and fail again as a raw 500
           instead of this module's clean RECEIPTS_NOT_CONFIGURED. */
        if (filters && filtersNeedReceipts(filters)) throw receiptsNotConfigured();
        result = await run(false);
    }

    const eligible = [];
    const ineligible = [];
    for (const row of result.rows) {
        const view = {
            id: Number(row.id),
            order_no: row.order_no,
            status: row.status,
            status_display: STATUS_DISPLAY[row.status] || row.status,
            updated_at: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at,
            branch_id: row.branch_id ?? null,
            outstanding_pcs: row.outstanding_pcs ?? null,
        };
        const reasonCode = cancelIneligibility(row, actor);
        if (reasonCode) ineligible.push({ ...view, reason_code: reasonCode, reason_label: ORDER_CANCEL_REASON_LABELS[reasonCode] });
        else eligible.push(view);
    }
    /* The fingerprint covers exactly what the caller is about to act on, so a
       confirmation that arrives after someone else moved an order is detectable
       without re-reading the whole selection. */
    const selectionFingerprint = createHash('sha256')
        .update(JSON.stringify(eligible.map((row) => [row.id, row.updated_at])))
        .digest('hex')
        .slice(0, 32);
    return {
        selection_fingerprint: selectionFingerprint,
        limit: ORDER_CANCEL_SELECTION_LIMIT,
        total: result.total,
        truncated: result.total > result.rows.length,
        eligible,
        ineligible,
    };
};

/* A refusal this bulk run should report as "skipped, here is why" rather than
   as a failure. Anything else is a real failure of that one order. */
const bulkSkipCode = (error) => {
    if (error?.code === 'STATUS_CHANGED') return 'STATUS_CHANGED';
    if (error?.code === 'CANCEL_RECEIPTS_UNRESOLVED') return 'RECEIPTS_UNRESOLVED';
    if (error?.code === 'CANCELLATION_REQUIRES_POLICY') return 'CANCELLATION_REQUIRES_POLICY';
    if (Number(error?.status) === 404) return 'NOT_FOUND';
    if (Number(error?.status) === 403) return 'ROLE_NOT_PERMITTED';
    if (Number(error?.status) === 409) return 'STATUS_NOT_CANCELLABLE';
    return null;
};

/**
 * Cancel many orders, one transaction each, through the cancelOrder core.
 *
 * input: { orders: [{ id, expected_updated_at? }], reason }. An order that
 * moved since the preview is skipped with STATUS_CHANGED — never cancelled on
 * stale information. Returns { requested, cancelled, skipped, failed }.
 */
export const cancelOrdersBulk = async ({ orders = [], reason } = {}, actor) => {
    assertOrderActionRole('cancel', actor);
    const cleanReason = validateReason(reason, 'Cancellation reason');
    if (!Array.isArray(orders) || !orders.length) throw fail(422, 'Name at least one order to cancel.');
    if (orders.length > ORDER_CANCEL_SELECTION_LIMIT) {
        throw fail(422, `Cancel at most ${ORDER_CANCEL_SELECTION_LIMIT} orders in one request.`);
    }
    const seen = new Set();
    const targets = orders.map((entry) => {
        const id = cancelWholeNumber(entry?.id ?? entry?.order_id, 'order id');
        if (seen.has(id)) throw fail(422, `Order ${id} is listed twice.`);
        seen.add(id);
        return { id, expectedUpdatedAt: parseExpectedTimestamp(entry?.expected_updated_at ?? entry?.expectedUpdatedAt, 'expected_updated_at') };
    });

    /* Names for the result summary: a person recognises VO-202609-0042, never
       "order 91", and a skipped order is exactly the one they most need to
       identify. Scoped like every other read, so an id outside this actor's
       showrooms stays nameless — it is skipped as NOT_FOUND anyway. */
    const nameParams = [targets.map((target) => target.id)];
    const nameScope = appendBranchScope({ actor, params: nameParams });
    const { rows: named } = await pool.query(
        `SELECT o.id, o.order_no FROM vendors.orders o WHERE o.id = ANY($1::int[]) ${nameScope}`,
        nameParams,
    );
    const orderNoById = new Map(named.map((row) => [Number(row.id), row.order_no]));

    const cancelled = [];
    const skipped = [];
    const failed = [];
    for (const target of targets) {
        const orderNo = orderNoById.get(target.id) ?? null;
        try {
            const order = await cancelOrder(target.id, {
                actor, remarks: cleanReason, expectedUpdatedAt: target.expectedUpdatedAt,
            });
            cancelled.push({ id: target.id, order_no: order?.order_no ?? orderNo, status: order?.status ?? null });
        } catch (error) {
            const code = bulkSkipCode(error);
            if (code) {
                skipped.push({
                    id: target.id, order_no: orderNo, reason_code: code, reason_label: ORDER_CANCEL_REASON_LABELS[code],
                    message: Number(error?.status) < 500 ? error.message : null,
                });
            } else {
                /* Internal error text never reaches a client (SEC-10). */
                failed.push({ id: target.id, order_no: orderNo, message: 'This order could not be cancelled. Try again.' });
                console.error('[vendorOrder] bulk cancel failed for order', target.id, error?.message || error);
            }
        }
    }
    return { requested: targets.length, cancelled, skipped, failed };
};

export const completeOrder = async (id, { actor, remarks }) => {
    /* Approver-only, and refused before a connection is taken. */
    assertOrderActionRole('complete', actor);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const cur = await client.query(`SELECT * FROM vendors.orders WHERE id = $1 FOR UPDATE`, [id]);
        if (!cur.rowCount) throw fail(404, 'Order not found.');
        const row = cur.rows[0];
        assertOrderBranchAccess(row, actor);
        /* Only a completion this action made is its replay. A line or remainder
           cancellation that emptied the order also moved it to 'completed'
           (owner rule OQ-10); a stale "Mark completed" after that is a status
           conflict ("order is Completed"), not a remarks mismatch. */
        if (await isHistoryReplayTx(client, row, {
            toStatus: 'completed', actor, remarks,
            fromStatuses: COMPLETE_FROM_STATUSES,
            madeBy: (historyRemarks) => !isCancellationCompletionRemark(historyRemarks),
        })) {
            await client.query('COMMIT');
            return await getOrder(id, { actor });
        }
        assertOrderTransition('complete', row, actor);

        /* From confirmed_by_vendor or dispatched — the status read under the lock. */
        const upd = await client.query(
            `UPDATE vendors.orders SET
                 status = 'completed', completed_at = NOW(), updated_at = NOW()
              WHERE id = $1 AND status = $2
          RETURNING id`,
            [id, row.status],
        );
        if (!upd.rowCount) throw fail(409, 'Order status changed — please refresh.');
        await insertHistory(client, {
            orderId: id, fromStatus: row.status, toStatus: 'completed', actor, remarks: cleanRemarks(remarks),
        });
        await writeStockOrderEventTx(client, { event: 'order_completed_commitment_retained', actor, orderId: id,
            reason: 'Commercial completion does not prove receipt or stock posting.' });
        await client.query('COMMIT');
        const fresh = await getOrder(id, { actor });
        safeBroadcast(
            [`vendor:${fresh.vendor_id}`, 'staff:orders'],
            { type: 'order.completed', payload: buildOrderEventPayload(fresh) },
            orderBroadcastScope(fresh),
        );
        return fresh;
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally { client.release(); }
};

/* ─── VENDOR SIDE ───────────────────────────────────────────────────── */

export const vendorConfirmOrder = async (id, { actor, remarks }) => {
    assertOrderActionRole('vendor_confirm', actor);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const cur = await client.query(`SELECT * FROM vendors.orders WHERE id = $1 FOR UPDATE`, [id]);
        if (!cur.rowCount) throw fail(404, 'Order not found.');
        const row = cur.rows[0];
        /* Ownership before the replay check, so another vendor's retry can
           never be answered with this order. */
        assertOrderActor('vendor_confirm', row, actor);
        if (await isHistoryReplayTx(client, row, { toStatus: 'confirmed_by_vendor', actor, remarks })) {
            await client.query('COMMIT');
            return await getOrder(id, { vendorId: actor?.sub });
        }
        assertOrderTransition('vendor_confirm', row, actor);

        const upd = await client.query(
            `UPDATE vendors.orders SET
                 status = 'confirmed_by_vendor',
                 confirmed_at = NOW(),
                 vendor_remarks = COALESCE($1, vendor_remarks),
                 updated_at = NOW()
              WHERE id = $2 AND status = 'sent_to_vendor'
          RETURNING id`,
            [cleanRemarks(remarks), id],
        );
        if (!upd.rowCount) throw fail(409, 'Order status changed — please refresh.');
        await insertHistory(client, {
            orderId: id, fromStatus: row.status, toStatus: 'confirmed_by_vendor', actor, remarks: cleanRemarks(remarks),
        });
        await client.query('COMMIT');
        const fresh = await getOrder(id, { vendorId: actor?.sub });
        safeBroadcast(
            [`vendor:${fresh.vendor_id}`, 'staff:orders'],
            { type: 'order.confirmed_by_vendor', payload: buildOrderEventPayload(fresh) },
            orderBroadcastScope(fresh),
        );
        return fresh;
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally { client.release(); }
};

export const vendorRejectOrder = async (id, { actor, remarks }) => {
    assertOrderActionRole('vendor_reject', actor);
    if (!remarks || !String(remarks).trim())
        throw fail(422, 'A reject reason is required.');

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const cur = await client.query(`SELECT * FROM vendors.orders WHERE id = $1 FOR UPDATE`, [id]);
        if (!cur.rowCount) throw fail(404, 'Order not found.');
        const row = cur.rows[0];
        assertOrderActor('vendor_reject', row, actor);
        if (await isHistoryReplayTx(client, row, { toStatus: 'rejected_by_vendor', actor, remarks })) {
            await client.query('COMMIT');
            return await getOrder(id, { vendorId: actor?.sub });
        }
        assertOrderTransition('vendor_reject', row, actor);
        await cancelOrderCommitmentsTx(client, { orderId: id, actor, reason: String(remarks).trim() });

        const upd = await client.query(
            `UPDATE vendors.orders SET
                 status = 'rejected_by_vendor',
                 rejected_at = NOW(),
                 vendor_remarks = $1,
                 updated_at = NOW()
              WHERE id = $2 AND status = 'sent_to_vendor'
          RETURNING id`,
            [String(remarks).trim(), id],
        );
        if (!upd.rowCount) throw fail(409, 'Order status changed — please refresh.');
        /* No product status flip — products stay 'approved' for re-order. */
        await insertHistory(client, {
            orderId: id, fromStatus: row.status, toStatus: 'rejected_by_vendor', actor, remarks,
        });
        await client.query('COMMIT');
        const fresh = await getOrder(id, { vendorId: actor?.sub });
        safeBroadcast(
            [`vendor:${fresh.vendor_id}`, 'staff:orders'],
            { type: 'order.rejected_by_vendor', payload: buildOrderEventPayload(fresh) },
            orderBroadcastScope(fresh),
        );
        return fresh;
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally { client.release(); }
};

/* ─── DISPATCH (owner decision, seventh batch) ─────────────────────────
   The owning vendor records when the pieces left and under which reference;
   inventory or admin may record it on the vendor's behalf. Dispatched pieces
   are in transit: every commitment is retained until a receipt is verified
   and reflected in stock. Replays: the same actor with the same reference
   (and the same normalised remarks) returns the order; a different reference
   or remarks is 409. */

const DISPATCH_CLOCK_SKEW_MS = 5 * 60 * 1000;

export const normalizeDispatchInput = (input = {}, now = new Date()) => {
    const reference = String(input.dispatch_reference ?? input.reference ?? '').trim();
    if (reference.length < 3 || reference.length > 200) {
        throw capacityFailure('DISPATCH_REFERENCE_REQUIRED', 'Enter the dispatch reference (3 to 200 characters), such as the courier or challan number.', {}, 422);
    }
    const rawAt = input.dispatched_at;
    let dispatchedAt = null;
    if (rawAt != null && String(rawAt).trim() !== '') {
        const parsed = new Date(rawAt);
        if (!Number.isFinite(parsed.getTime()) || parsed.getTime() > now.getTime() + DISPATCH_CLOCK_SKEW_MS) {
            throw capacityFailure('DISPATCH_DATE_INVALID', 'Enter an actual dispatch date and time that is not in the future.', {}, 422);
        }
        dispatchedAt = parsed;
    }
    const remarks = cleanRemarks(input.remarks);
    if (remarks && remarks.length > 1000) throw capacityFailure('DISPATCH_REMARKS_TOO_LONG', 'Remarks cannot exceed 1000 characters.', {}, 422);
    return { reference, dispatchedAt, remarks };
};

export const dispatchOrder = async (id, { actor, input } = {}) => {
    const group = assertOrderActionRole('vendor_dispatch', actor);
    const { reference, dispatchedAt, remarks } = normalizeDispatchInput(input);
    const byVendor = group === 'vendor';
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const cur = await client.query(`SELECT * FROM vendors.orders WHERE id = $1 FOR UPDATE`, [id]);
        if (!cur.rowCount) throw fail(404, 'Order not found.');
        const row = cur.rows[0];
        /* Ownership (vendor) or showroom scope (staff) before the replay check,
           so nobody else's retry is ever answered with this order. */
        if (byVendor) {
            assertOrderActor('vendor_dispatch', row, actor);
            if (row.sent_at == null) throw fail(404, 'Order not found.');
        } else {
            assertOrderBranchAccess(row, actor);
        }
        const actorType = actor?.account_type || (byVendor ? 'vendor' : 'employee');
        const view = () => (byVendor ? getOrder(id, { vendorId: actor?.sub }) : getOrder(id, { actor }));
        if (row.status === 'dispatched' && row.dispatched_by_type === actorType
            && Number(row.dispatched_by_id) === Number(actor?.sub)) {
            if (cleanRemarks(row.dispatch_reference) !== reference) throw fail(409, 'The original dispatch used a different reference.');
            const { rows } = await client.query(
                `SELECT remarks FROM vendors.order_status_history
                  WHERE order_id = $1 AND to_status = 'dispatched'
                  ORDER BY created_at DESC, id DESC LIMIT 1`, [id]);
            if (cleanRemarks(rows[0]?.remarks) !== cleanRemarks(dispatchHistoryRemarks(reference, remarks))) throw fail(409, DIFFERENT_REMARKS);
            await client.query('COMMIT');
            return await view();
        }
        assertOrderTransition('vendor_dispatch', row, actor);
        const at = dispatchedAt || new Date();
        const earliest = row.confirmed_at || row.sent_at;
        if (earliest && at.getTime() < new Date(earliest).getTime()) {
            throw capacityFailure('DISPATCH_BEFORE_CONFIRMATION', 'The dispatch time cannot precede the vendor confirmation.', {}, 422);
        }

        const upd = await client.query(
            `UPDATE vendors.orders SET
                 status = 'dispatched',
                 dispatched_at = $2,
                 dispatch_reference = $3,
                 dispatched_by_type = $4,
                 dispatched_by_id = $5,
                 vendor_remarks = CASE WHEN $6::boolean THEN COALESCE($7, vendor_remarks) ELSE vendor_remarks END,
                 updated_at = NOW()
              WHERE id = $1 AND status = 'confirmed_by_vendor'
          RETURNING id`,
            [id, at.toISOString(), reference, actorType, actor?.sub ?? null, byVendor, remarks],
        );
        if (!upd.rowCount) throw fail(409, 'Order status changed — please refresh.');
        await insertHistory(client, {
            orderId: id, fromStatus: row.status, toStatus: 'dispatched', actor,
            remarks: dispatchHistoryRemarks(reference, remarks),
        });
        await writeStockOrderEventTx(client, { event: 'order_dispatched_commitment_retained', actor, orderId: id,
            reason: 'Dispatched pieces stay an incoming commitment until a receipt is verified in stock.',
            after: { dispatch_reference: reference, dispatched_at: at.toISOString(), on_behalf_of_vendor: !byVendor } });
        await client.query('COMMIT');
        const fresh = await view();
        safeBroadcast(
            [`vendor:${row.vendor_id}`, 'staff:orders'],
            { type: 'order.dispatched', payload: buildOrderEventPayload({ ...row, ...fresh, branch_id: row.branch_id, status: 'dispatched' }) },
            orderBroadcastScope(row),
        );
        return fresh;
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally { client.release(); }
};

/* The history row keeps the reference beside any remarks, so the timeline
   reads the dispatch without joining the order row. */
const dispatchHistoryRemarks = (reference, remarks) => (remarks
    ? `Dispatch reference ${reference}. ${remarks}`
    : `Dispatch reference ${reference}.`);

/* ─── RECEIPT PICTURE (W5-02) ─────────────────────────────────────────
   Outstanding and reflected pieces come from inventory.order_commitments;
   receipt_state is derived from inventory.stock_receipts. Both are grouped
   joins keyed by order, never per-row LATERAL subqueries. An order with no
   commitment rows (a draft or a legacy order) has NULL pieces, not zero. */

export const ORDER_RECEIPT_STATES = Object.freeze([
    'not_applicable', 'awaiting_receipt', 'partially_received', 'awaiting_verification',
    'awaiting_stock_proof', 'exception', 'reconciled', 'represented_in_stock',
]);
export const ORDER_RECEIPT_STATE_LABELS = Object.freeze({
    not_applicable: 'Not applicable',
    awaiting_receipt: 'Awaiting receipt',
    partially_received: 'Partially received',
    awaiting_verification: 'Receipt awaiting verification',
    awaiting_stock_proof: 'Awaiting stock proof',
    exception: 'Receipt exception',
    reconciled: 'Reflected in stock',
    /* U200 (d): pieces a reviewer recorded as already in stock (OQ-07), no receipt behind them. */
    represented_in_stock: 'Represented in stock',
});

/* Receipt tables missing (migration not applied): reads fall back to NULL fields. */
const RECEIPT_SCHEMA_ERRORS = new Set(['42P01', '42703']);
const receiptsNotConfigured = () => capacityFailure('RECEIPTS_NOT_CONFIGURED',
    'Receipt tracking is not configured. Ask an administrator to apply the approved receipt migration.');

/* Dispatch columns live in vendors-schema.sql and the dispatched migration.
   A DB that has neither still answers list/export/ageing: never treat this
   42703 as RECEIPTS_NOT_CONFIGURED, and never retry a query that still
   names o.dispatched_at. */
const missingDispatchColumn = (error) =>
    error?.code === '42703' && /\bdispatched_at\b|\bdispatch_reference\b/i.test(String(error.message || ''));
const dispatchSelectSql = (withDispatch) => (withDispatch
    ? 'o.dispatched_at, o.dispatch_reference'
    : 'NULL::timestamptz AS dispatched_at, NULL::text AS dispatch_reference');
const queryWithOrderSchemaFallback = async (run, { staff = false, receiptsRequired = false } = {}) => {
    const attempt = async (withReceipts, withDispatch) => {
        try {
            return await run({ withReceipts, withDispatch });
        } catch (error) {
            if (withDispatch && missingDispatchColumn(error)) {
                return attempt(withReceipts, false);
            }
            if (staff && withReceipts && RECEIPT_SCHEMA_ERRORS.has(error?.code)) {
                if (receiptsRequired) throw receiptsNotConfigured();
                return attempt(false, withDispatch);
            }
            throw error;
        }
    };
    return attempt(staff, true);
};

/* SQL text array from constants only (never from input). */
const sqlTextList = (values) => `ARRAY[${values.map((value) => `'${String(value).replace(/'/g, "''")}'`).join(',')}]::text[]`;

/* Whole IST calendar days between a timestamp and a bound "now", never negative. */
const istAgeSql = (nowPlaceholder, column) =>
    `GREATEST(0, ((${nowPlaceholder}::timestamptz AT TIME ZONE 'Asia/Kolkata')::date - (${column} AT TIME ZONE 'Asia/Kolkata')::date))`;

/* k = commitment totals per order, rc = receipt counts per state per order.
   `orderPlaceholder` narrows both to one order (the detail read). */
const receiptTotalsJoinSql = (orderPlaceholder = null) => `
     LEFT JOIN (SELECT c.order_id,
                       SUM(c.committed_pcs)::int AS committed_pcs,
                       SUM(c.cancelled_pcs)::int AS cancelled_pcs,
                       SUM(c.reflected_pcs)::int AS reflected_pcs,
                       SUM(c.committed_pcs - c.cancelled_pcs - c.reflected_pcs)::int AS outstanding_pcs
                  FROM inventory.order_commitments c
                 ${orderPlaceholder ? `WHERE c.order_id = ${orderPlaceholder}` : ''}
                 GROUP BY c.order_id) k ON k.order_id = o.id
     LEFT JOIN (SELECT sr.order_id,
                       COUNT(*) FILTER (WHERE sr.state = 'recorded')::int AS recorded,
                       COUNT(*) FILTER (WHERE sr.state = 'exception')::int AS exceptions,
                       COUNT(*) FILTER (WHERE sr.state = 'verified')::int AS verified,
                       COUNT(*) FILTER (WHERE sr.state = 'reconciled')::int AS reconciled
                  FROM inventory.stock_receipts sr
                 ${orderPlaceholder ? `WHERE sr.order_id = ${orderPlaceholder}` : ''}
                 GROUP BY sr.order_id) rc ON rc.order_id = o.id`;

/* Precedence: an open receipt problem first (exception, then unverified,
   then awaiting stock proof); otherwise the pieces decide. An order the vendor
   never had, or one whose remainder was cancelled, is not_applicable unless
   pieces were reflected. Pieces reflected with no reconciled receipt behind
   them were recorded by a reviewer as already in stock (legacy review, OQ-07):
   represented_in_stock, never reconciled (U200 d). */
const RECEIPT_STATE_SQL = `(CASE
        WHEN k.order_id IS NULL THEN 'not_applicable'
        WHEN COALESCE(rc.exceptions, 0) > 0 THEN 'exception'
        WHEN COALESCE(rc.recorded, 0) > 0 THEN 'awaiting_verification'
        WHEN COALESCE(rc.verified, 0) > 0 THEN 'awaiting_stock_proof'
        WHEN k.outstanding_pcs <= 0 OR o.status <> ALL(${sqlTextList(RECEIVABLE_ORDER_STATUSES)})
            THEN CASE WHEN k.reflected_pcs > 0 AND COALESCE(rc.reconciled, 0) = 0 THEN 'represented_in_stock'
                      WHEN k.reflected_pcs > 0 THEN 'reconciled' ELSE 'not_applicable' END
        WHEN k.reflected_pcs > 0 THEN 'partially_received'
        ELSE 'awaiting_receipt' END)`;

const RECEIPT_PICTURE_COLUMNS = `k.committed_pcs, k.cancelled_pcs, k.reflected_pcs, k.outstanding_pcs, ${RECEIPT_STATE_SQL} AS receipt_state`;
const RECEIPT_PICTURE_NULLS = 'NULL::int AS committed_pcs, NULL::int AS cancelled_pcs, NULL::int AS reflected_pcs, NULL::int AS outstanding_pcs, NULL::text AS receipt_state';

const withReceiptLabel = (row) => ({
    ...row,
    receipt_state: row.receipt_state ?? null,
    receipt_state_label: row.receipt_state ? (ORDER_RECEIPT_STATE_LABELS[row.receipt_state] || row.receipt_state) : null,
});

/* ─── LINE CANCELLATION PICTURE (W8-02) ────────────────────────────────
   Each staff line carries its own commitment figures and whether a pending
   receipt holds it; the order carries the viewer's cancellation policy
   (lineCancellationPolicy), so the detail page draws every cancellation
   control from the server. The figures come from getOrder's item statement
   (grouped joins keyed by order). Missing capacity or receipt tables leave
   the per-line figures null — never 0 — and then nothing is offered after
   confirmation.

   line_cancelled_pcs is the line's pieces that are no longer owed. While the
   order is open that is the line's own cancelled quantity. Once a
   whole-order cancel or rejection has closed the order, every piece not
   received is no longer owed, whatever the line's own record says — and it
   is null (unknown) when the received count is unknown. */
const attachLineCancellationPicture = (order, actor) => {
    const stage = cancellationStage(order.status);
    const closed = stage === 'closed';
    const items = Array.isArray(order.items) ? order.items : [];
    const pictured = items.length > 0 && items.every((item) => item.line_picture === true);
    /* Without the cancellation columns nothing can be cancelled line by line;
       after confirmation the commitment picture is needed too. */
    const available = items.every((item) => item.cancelled_qty != null)
        && (stage !== 'post_confirmation' || pictured);
    const base = lineCancellationPolicy(order, actor);
    const policy = available ? base : { ...base, mode: null, can_finalise: false, can_request: false, can_decide: false };
    const acting = policy.can_finalise || policy.can_request;

    let receivedTotal = 0;
    let anyTracked = false;
    let outstandingTotal = 0;
    let eligibleUnreceived = 0;
    let untrackedLines = 0;
    const eligibleLineIds = [];
    for (const item of items) {
        const tracked = pictured && item.committed_pcs != null;
        const facts = lineCancellationFacts({
            quantity: item.quantity,
            cancelled_qty: item.cancelled_qty ?? 0,
            committed_pcs: tracked ? item.committed_pcs : null,
            cancelled_pcs: tracked ? item.commitment_cancelled_pcs : null,
            reflected_pcs: tracked ? item.received_pcs : null,
        }, stage);
        /* An order that never reached the vendor cannot have received a piece. */
        const received = facts.received ?? (closed && !order.sent_at ? 0 : null);
        const heldLine = pictured ? item.receipt_held === true : false;
        const reasonCode = facts.open <= 0 ? 'NOTHING_UNRECEIVED' : lineIneligibility(facts, heldLine);
        const eligible = acting && !reasonCode;
        delete item.line_picture;
        item.committed_pcs = tracked ? Number(item.committed_pcs) : null;
        item.commitment_cancelled_pcs = tracked ? Number(item.commitment_cancelled_pcs) : null;
        item.received_pcs = received;
        item.unreceived_pcs = facts.releasable;
        item.line_cancelled_pcs = closed
            ? (received == null ? null : Math.max(0, facts.quantity - received))
            : (item.cancelled_qty == null ? null : facts.cancelledQty);
        item.receipt_held = pictured ? heldLine : null;
        item.cancellation = {
            eligible,
            reason_code: reasonCode,
            reason_label: reasonCode ? ORDER_CANCEL_REASON_LABELS[reasonCode] : null,
        };
        if (received != null) { anyTracked = true; receivedTotal += received; }
        if (facts.releasable == null) untrackedLines += 1;
        outstandingTotal += facts.outstanding;
        if (eligible) { eligibleLineIds.push(Number(item.id)); eligibleUnreceived += facts.releasable; }
    }
    /* What cancelling every eligible line would do to the header: close it
       (owner rule OQ-10) only when those lines are everything still owed. */
    const closes = eligibleLineIds.length > 0 && outstandingTotal - eligibleUnreceived === 0 && untrackedLines === 0;
    order.line_cancellation = {
        ...policy,
        available,
        eligible_line_ids: eligibleLineIds,
        eligible_unreceived_pcs: eligibleUnreceived,
        received_pcs: anyTracked ? receivedTotal : null,
        untracked_lines: untrackedLines,
        final_status_if_all_cancelled: closes ? (receivedTotal > 0 ? 'completed' : 'cancelled_by_manager') : null,
    };
};

/* ─── READ ──────────────────────────────────────────────────────────── */

/* A What Is Sold line with no piece photo shows the vendor's OWN catalog
   photo of the same design (18-Oct-2026), so the order looks like a catalog
   order. The design is picked first, then its photo, the same way every
   time: of the order vendor's APPROVED or ORDERED products whose design
   code, trimmed and upper-cased, is the line's, the lowest product id; then
   that product's first photo by sort order. A draft, submitted, rejected or
   cancelled product never stands for the design, and a picked product
   without a photo gives no photo (never another product's). `$1` is the
   line ids; catalog lines and a line without a design code never match.

   Nothing indexes the normalized code, so the products are read once, only
   the order vendor's approved / ordered ones (idx_vp_vendor_status, the
   vendor id given as an array so the index takes it), and matched to the
   lines in one join: a 500-line order costs one pass over its vendor's
   catalog, not one per line. getOrder signs the photo's id for the viewer
   and the order PDF reads its bytes, so both always show the same photo.
   `columns` may name `design` (the picked product's id and status) and
   `photo` (a vendors.product_photos row). The only FROM on a vendors table
   is the products one, so the stubbed suites tell this query apart. */
export const catalogDesignPhotoSql = (columns) => `
    WITH line AS (
        SELECT oi.id, o.vendor_id, UPPER(BTRIM(oi.snapshot_vendor_tag_id)) AS code
          FROM unnest($1::int[]) AS wanted(id)
          JOIN vendors.order_items oi ON oi.id = wanted.id
          JOIN vendors.orders o ON o.id = oi.order_id
         WHERE oi.product_id IS NULL
           AND BTRIM(oi.snapshot_vendor_tag_id) <> ''
    ), design AS (
        SELECT DISTINCT ON (line.id) line.id AS order_item_id, design.id, design.status
          FROM vendors.products design
          JOIN line ON line.vendor_id = design.vendor_id AND line.code = UPPER(BTRIM(design.vendor_tag_id))
         WHERE design.vendor_id = ANY (ARRAY(SELECT DISTINCT line.vendor_id FROM line))
           AND design.status IN ('approved', 'ordered')
         ORDER BY line.id, design.id
    )
    SELECT DISTINCT ON (design.order_item_id) design.order_item_id, ${columns}
      FROM design
      JOIN vendors.product_photos photo ON photo.product_id = design.id
     ORDER BY design.order_item_id, photo.sort_order, photo.id`;

export const getOrder = async (id, { vendorId, actor } = {}) => {
    const params = [id];
    let where = 'o.id = $1';
    if (vendorId) {
        params.push(vendorId);
        /* sent_at is the single honest test of "this reached the vendor" — it
           closes draft_cart, pending_approval, rejected_by_approver and
           anything cancelled before sending, all at once. */
        where += ' AND o.vendor_id = $2 AND o.sent_at IS NOT NULL';
    }
    const branchScope = actor ? appendBranchScope({ actor, params }) : '';
    /* Staff read the receipt picture in the same statement; vendors never do. */
    const withReceipts = !vendorId && Boolean(actor);
    const orderSql = (receipts) => `
        SELECT o.*, b.code AS branch_code, b.name AS branch_name,
               v.vendor_name, v.contact_person, v.email AS vendor_email, v.mobile AS vendor_mobile,
               ${receipts ? `${RECEIPT_PICTURE_COLUMNS},` : ''}
               /* Same four joins listOrders uses. Without them created_by_name
                  and approved_by_name are undefined here, and every block on
                  the detail page and peek drawer that shows who raised or
                  decided the order silently renders nothing. */
               COALESCE(ca.full_name, ce.full_name) AS created_by_name,
               COALESCE(ca.role,      ce.role)      AS created_by_role,
               COALESCE(aa.full_name, ae.full_name) AS approved_by_name
          FROM vendors.orders o
          JOIN vendors.accounts v ON v.id = o.vendor_id
     LEFT JOIN core.branches b ON b.id = o.branch_id
     LEFT JOIN identity.admins ca ON o.created_by_type  = 'admin'    AND ca.id = o.created_by_id
     LEFT JOIN hr.employees    ce ON o.created_by_type  = 'employee' AND ce.id = o.created_by_id
     LEFT JOIN identity.admins aa ON o.approved_by_type = 'admin'    AND aa.id = o.approved_by_id
     LEFT JOIN hr.employees    ae ON o.approved_by_type = 'employee' AND ae.id = o.approved_by_id
          ${receipts ? receiptTotalsJoinSql('$1') : ''}
         WHERE ${where} ${branchScope}
         LIMIT 1`;
    let o;
    try {
        o = await pool.query(orderSql(withReceipts), params);
    } catch (error) {
        if (!withReceipts || !RECEIPT_SCHEMA_ERRORS.has(error?.code)) throw error;
        o = await pool.query(orderSql(false), params);
    }
    if (!o.rowCount) return null;
    /* Cancelled pieces per line (W6-03/W8-02): the vendor sees how many are
       no longer owed; staff also see why, by whom and the vendor reference,
       plus each line's commitment and whether a pending receipt holds it —
       grouped joins in the same statement, never one query per line. A
       database without those columns or tables still answers, with the
       missing fields null rather than a guessed zero. */
    /* Levels: 'full' is the W8-02 schema (line cancellation picture and the
       vendor reference); 'cancellation' is exactly the W6-03 line columns,
       so a database migrated to W6-03 but not yet W8-02 still reads its
       cancelled quantities; 'base' predates both. */
    const itemSql = (level) => {
        const cancellation = level === 'full' || level === 'cancellation';
        const picture = level === 'full';
        return `
        SELECT oi.id, oi.product_id, oi.quantity,
               ${cancellation
        ? (withReceipts
            ? `oi.cancelled_qty, oi.cancel_reason, oi.cancelled_at, oi.cancelled_by_type, oi.cancelled_by_id,${picture ? ' oi.cancel_vendor_reference,' : ''}`
            : 'oi.cancelled_qty, oi.cancelled_at,')
        : ''}
               ${picture
        ? `c.committed_pcs, c.cancelled_pcs AS commitment_cancelled_pcs, c.reflected_pcs AS received_pcs,
               (h.order_line_id IS NOT NULL) AS receipt_held, TRUE AS line_picture,`
        : ''}
               oi.snapshot_name, oi.snapshot_vendor_tag_id, oi.snapshot_master_category,
               oi.snapshot_gross_weight, oi.snapshot_net_weight, oi.snapshot_diamond_carat,
               oi.snapshot_primary_photo, oi.added_at,
               NULL::text AS primary_photo_url
          FROM vendors.order_items oi
          ${picture
        ? `LEFT JOIN inventory.order_commitments c ON c.order_line_id = oi.id
          LEFT JOIN (SELECT DISTINCT l.order_line_id
                       FROM inventory.stock_receipts r
                       JOIN inventory.stock_receipt_lines l ON l.receipt_id = r.id
                      WHERE r.order_id = $1 AND r.state IN ('recorded', 'exception', 'verified')
                        AND ${receiptLineOpenPcsSql('l')} > (SELECT COUNT(*) FROM inventory.stock_receipt_reconciliations x
                                           WHERE x.receipt_line_id = l.id AND x.state = 'reflected')) h
                 ON h.order_line_id = oi.id`
        : ''}
         WHERE oi.order_id = $1
         ORDER BY oi.id`;
    };
    const levels = withReceipts ? ['full', 'cancellation', 'base'] : ['cancellation', 'base'];
    let items;
    for (const [index, level] of levels.entries()) {
        try {
            items = await pool.query(itemSql(level), [id]);
            break;
        } catch (error) {
            if (index === levels.length - 1 || !RECEIPT_SCHEMA_ERRORS.has(error?.code)) throw error;
        }
    }

    /* Always prefer the product's current photo (served from BYTEA by the
       route orderPhotoUrl picks). Snapshot file_path strings (captured at
       order time) used to be served from disk, but since the photo
       migration moved everything into the DB and the on-disk files were
       removed, snapshot URLs would 404. We keep snapshot_primary_photo
       in the response for backward compat / debugging, but the URL the
       UI consumes points at the product's current photo when one exists. */
    /* One query for every line's photo, not one per line. This used to loop
       and await per item: a 324-line order (VO-202607-0026) issued 324
       round-trips and took ~15s to open. DISTINCT ON gives the same "first
       photo by sort_order" the per-row LIMIT 1 did.

       Replacement orders intentionally carry no catalog product_id — their
       snapshot is self-contained, so they never enter the lookup. */
    const photoProductIds = [...new Set(
        items.rows.map((it) => it.product_id).filter(Boolean),
    )];
    const photoByProduct = new Map();
    if (photoProductIds.length) {
        /* orderPhotoUrl turns the photo id into a signed, short-lived link on
           the viewer's own route — the vendor route for the order's vendor, the
           staff route for everyone else (OQ-17, U244). Since U254(b) the
           product's CURRENT status no longer decides whether a link is issued:
           an old order keeps the photo of a product that has left the catalog,
           with sign-in still required. The status is still selected and passed
           through for the response and for the export. See
           vendorProduct.service.js for why that does not widen the catalog's
           status whitelist. */
        const cur = await pool.query(
            `SELECT DISTINCT ON (pp.product_id) pp.product_id, pp.id, p.status AS product_status
               FROM vendors.product_photos pp
               JOIN vendors.products p ON p.id = pp.product_id
              WHERE pp.product_id = ANY($1::int[])
              ORDER BY pp.product_id, pp.sort_order, pp.id`,
            [photoProductIds],
        );
        for (const row of cur.rows) photoByProduct.set(row.product_id, row);
    }
    const photoViewer = vendorId ? { viewer: 'vendor' } : { viewer: 'staff', actorRole: actor?.role ?? null };

    /* A replacement line's photos are the ones staff added to its sold piece
       on What Is Sold (owner request 4-Oct-2026), found by the line's
       source_line_key: one query for every replacement line, joined in the
       database, so the key itself never reaches this response. Each URL is a
       signed link on the viewer's own route; a vendor link is bound to this
       order's vendor. Before the photo table exists the lines simply have
       none. */
    const replacementLineIds = items.rows.filter((it) => !it.product_id).map((it) => it.id);
    const piecePhotosByLine = new Map();
    if (replacementLineIds.length) {
        let pieceRows = [];
        try {
            ({ rows: pieceRows } = await pool.query(
                `SELECT oi.id AS order_item_id, photo.id AS photo_id
                   FROM sales.what_is_sold_photos photo
                   JOIN vendors.order_items oi ON oi.source_line_key = photo.source_line_key
                  WHERE oi.order_id = $1
                    AND oi.product_id IS NULL
                  ORDER BY oi.id, photo.sort_order, photo.id`,
                [id],
            ));
        } catch (error) {
            if (error?.code !== '42P01') throw error;
        }
        for (const row of pieceRows) {
            const lineId = Number(row.order_item_id);
            if (!piecePhotosByLine.has(lineId)) piecePhotosByLine.set(lineId, []);
            piecePhotosByLine.get(lineId).push(row.photo_id);
        }
    }
    const piecePhotoViewer = vendorId ? { audience: 'vendor', vendorId } : { audience: 'staff' };

    /* A line whose piece has no photo falls back to the vendor's own catalog
       photo of the same design (catalogDesignPhotoSql). It is a catalog
       photo, so it is signed exactly like a catalog line's: the vendor route
       (the vendor's own products) for the vendor, the staff route otherwise. */
    const linesWithoutPiecePhoto = replacementLineIds.filter((lineId) => !piecePhotosByLine.has(Number(lineId)));
    const designPhotoByLine = new Map();
    if (linesWithoutPiecePhoto.length) {
        const { rows } = await pool.query(
            catalogDesignPhotoSql('photo.id AS photo_id, design.status AS product_status'),
            [linesWithoutPiecePhoto],
        );
        for (const row of rows) designPhotoByLine.set(Number(row.order_item_id), row);
    }

    for (const it of items.rows) {
        if (!it.product_id) {
            /* Replacement line: every photo of its piece, in order; the first
               is the card's photo. Piece photos always win; without any, the
               catalog photo of its design; without that, null and an empty
               list. */
            it.photo_urls = (piecePhotosByLine.get(Number(it.id)) || [])
                .map((photoId) => whatIsSoldPhotoUrl(photoId, piecePhotoViewer))
                .filter(Boolean);
            const design = it.photo_urls.length ? null : designPhotoByLine.get(Number(it.id));
            const designUrl = design ? orderPhotoUrl(design.photo_id, { productStatus: design.product_status, ...photoViewer }) : null;
            if (designUrl) it.photo_urls = [designUrl];
            it.primary_photo_url = it.photo_urls[0] ?? null;
            continue;
        }
        const photo = photoByProduct.get(it.product_id);
        if (photo) {
            /* A signed link for this viewer's route, whatever the product's
               current status (U254(b)); null only when the photo has no id to
               sign. The legacy file mount needs the same signature, so it is
               not a way round it. */
            it.primary_photo_url = orderPhotoUrl(photo.id, { productStatus: photo.product_status, ...photoViewer });
        } else {
            /* No current photo (the product's photos were hard-deleted).
               Since OQ-17 (U244)
               the legacy /api/uploads mount serves a file only with a signed
               link for a photo row that still holds that path, and no such
               row exists here, so an /api/uploads URL could only 404: no URL,
               and the screen shows "No photo". snapshot_primary_photo stays
               in the response for reference. */
            it.primary_photo_url = null;
        }
    }

    for (const it of items.rows) {
        it.cancelled_qty = it.cancelled_qty == null ? null : Number(it.cancelled_qty);
    }

    const order = decorate(o.rows[0], items.rows);
    /* allowed_actions is the transition matrix evaluated for THIS viewer on
       the row just read. Screens render action buttons from it and nothing
       else; every mutation re-asserts the matrix under FOR UPDATE anyway.
       The vendor projection's viewer is the vendor whose id scoped the read.
       A What Is Sold order reaches its vendor without a gross or net weight
       on any line or in its summary (withoutHiddenWeights, 18-Oct-2026); every
       vendor JSON, PDF, ZIP and Excel is built from this projection. */
    if (vendorId) {
        return {
            ...withoutInternalOrderFields(withoutHiddenWeights({ ...order, items: order.items.map(vendorSafeItem) })),
            allowed_actions: allowedActions(order, { role: 'vendor', account_type: 'vendor', sub: Number(vendorId) }),
        };
    }
    order.allowed_actions = actor ? allowedActions(order, actor) : [];
    if (actor) {
        attachLineCancellationPicture(order, actor);
        /* The rollup counts pieces still to supply (cleanup U192); once the
           line picture has set line_cancelled_pcs, count it on that. */
        order.summary = buildOrderSummary(order.items);
    }
    Object.assign(order, withReceiptLabel({
        committed_pcs: order.committed_pcs ?? null,
        cancelled_pcs: order.cancelled_pcs ?? null,
        reflected_pcs: order.reflected_pcs ?? null,
        outstanding_pcs: order.outstanding_pcs ?? null,
        receipt_state: order.receipt_state ?? null,
    }));
    /* W2-06: vendor email and mobile only for the vendor-contact roles. The
       showroom roles still see the vendor's name and contact person. */
    if (!canSeeVendorContacts(actor)) {
        delete order.vendor_email;
        delete order.vendor_mobile;
    }

    /* Preview catalog drift while approval is open. Mutation-time validation
       still checks the current vendor and products under transaction locks. */
    if (order.status === 'pending_approval') {
        order.item_warnings = await orderItemWarnings(order.id);
    }
    return order;
};

/**
 * Build a vendor-safe order workbook from an already authorised order.
 * Only explicit operational fields are exported; IDs, photos and internal
 * actor/correlation fields are deliberately excluded.
 */
export const buildVendorOrderXlsx = (sourceOrder, { generatedAt = new Date() } = {}) => {
    /* A What Is Sold order's workbook has no gross or net weight for any
       viewer (withoutHiddenWeights, 18-Oct-2026): staff forward it to vendors. */
    const order = withoutHiddenWeights(sourceOrder);
    const weights = !orderHidesWeights(order);
    const items = Array.isArray(order?.items) ? order.items : [];
    const quantities = items.map((item) => itemQuantity(item?.quantity));
    const totalPieces = quantities.reduce((sum, quantity) => sum + quantity, 0);
    /* What is still owed after per-line cancellation (cleanup U192): the same
       rule as the summary and the vendor screen ("N cancelled · M to supply"). */
    const pieces = items.map((item) => linePieces(item));
    const cancelledPieces = pieces.reduce((sum, line) => sum + line.cancelled, 0);
    const piecesToSupply = pieces.reduce((sum, line) => sum + line.toSupply, 0);

    const orderType = ORDER_TYPE_DISPLAY[order?.order_type] || order?.order_type;
    const status = order?.status_display || STATUS_DISPLAY[order?.status] || order?.status;
    const instructions = order?.order_type === 'replacement'
        ? (order?.vendor_instructions || order?.manager_remarks)
        : order?.manager_remarks;
    const summaryRows = [
        ['Field', 'Value'],
        ['Order Number', safeXlsxText(order?.order_no)],
        ['Order Type', safeXlsxText(orderType)],
        ['Status', safeXlsxText(status)],
        ['Vendor', safeXlsxText(order?.vendor_name)],
        ['Contact Person', safeXlsxText(order?.contact_person)],
        /* getOrder DELETES these two keys for roles that may not see vendor
           contacts (W2-06), so a missing key means "hidden", not "blank": the
           row is left out rather than exported empty, which would read as if
           the vendor had no email or mobile. Same rule as the PDF (U255,
           vendorOrderPdf.service.js orderFacts). A key that is present but
           blank still exports its empty cell. */
        ...(Object.hasOwn(order ?? {}, 'vendor_email') ? [['Email', safeXlsxText(order.vendor_email)]] : []),
        ...(Object.hasOwn(order ?? {}, 'vendor_mobile') ? [['Mobile', safeXlsxText(order.vendor_mobile)]] : []),
        ['Branch Code', safeXlsxText(order?.branch_code)],
        ['Branch', safeXlsxText(order?.branch_name)],
        ['Created (IST)', formatIstDateTime(order?.created_at)],
        ['Sent (IST)', formatIstDateTime(order?.sent_at)],
        ['Confirmed (IST)', formatIstDateTime(order?.confirmed_at)],
        ['Rejected (IST)', formatIstDateTime(order?.rejected_at)],
        ['Cancelled (IST)', formatIstDateTime(order?.cancelled_at)],
        ['Completed (IST)', formatIstDateTime(order?.completed_at)],
        ['Instructions', safeXlsxText(instructions)],
        ['Vendor Reply', safeXlsxText(order?.vendor_remarks)],
        ['Item Lines', items.length],
        ['Total Pieces', totalPieces],
        ['Cancelled Pieces', cancelledPieces],
        ['Pieces To Supply', piecesToSupply],
    ];

    /* Totals are on the pieces still to supply. Weight columns are left out
       of a What Is Sold order's sheets, header, values and width together. */
    const itemColumns = [
        { header: 'Line', width: 8 },
        { header: 'Product', width: 28 },
        { header: 'Vendor Product Code', width: 24 },
        { header: 'Category', width: 22 },
        { header: 'Quantity (PCS)', width: 16 },
        { header: 'Cancelled PCS', width: 15 },
        { header: 'To Supply PCS', width: 15 },
        { header: 'Net Weight / Piece (g)', width: 24, weight: true },
        { header: 'Total Net Weight (g)', width: 24, weight: true },
        { header: 'Gross Weight / Piece (g)', width: 26, weight: true },
        { header: 'Total Gross Weight (g)', width: 25, weight: true },
        { header: 'Diamond / Piece (ct)', width: 22 },
        { header: 'Total Diamond (ct)', width: 21 },
    ];
    const shownColumns = (columns) => columns.filter((column) => weights || !column.weight);
    const shownCells = (columns, cells) => cells.filter((_cell, index) => weights || !columns[index].weight);
    const itemHeaders = shownColumns(itemColumns).map((column) => column.header);
    const itemRows = items.map((item, index) => {
        const quantity = quantities[index];
        const { cancelled, toSupply } = pieces[index];
        const netWeight = numberOrBlank(item?.snapshot_net_weight);
        const grossWeight = numberOrBlank(item?.snapshot_gross_weight);
        const diamondCarat = numberOrBlank(item?.snapshot_diamond_carat);
        const categoryKey = String(item?.snapshot_master_category ?? '').trim().toLowerCase();
        const category = CATEGORY_DISPLAY[categoryKey] || item?.snapshot_master_category;
        return shownCells(itemColumns, [
            index + 1,
            safeXlsxText(item?.snapshot_name),
            safeXlsxText(item?.snapshot_vendor_tag_id),
            safeXlsxText(category),
            quantity,
            cancelled,
            toSupply,
            netWeight,
            netWeight === '' ? '' : netWeight * toSupply,
            grossWeight,
            grossWeight === '' ? '' : grossWeight * toSupply,
            diamondCarat,
            diamondCarat === '' ? '' : diamondCarat * toSupply,
        ]);
    });

    const workbook = XLSX.utils.book_new();
    const summarySheet = XLSX.utils.aoa_to_sheet(summaryRows);
    summarySheet['!cols'] = [{ wch: 24 }, { wch: 48 }];
    XLSX.utils.book_append_sheet(workbook, summarySheet, 'Order Summary');

    /* Category rollup sheet — the "how much gold / how many carats / how
       many rings" question the flat Items sheet can't answer at 250 lines.
       Same numbers the detail screen and the PDF show. */
    const summary = order?.summary || buildOrderSummary(items);
    /* Pieces and weights are what is still to supply; cancelled pieces beside them. */
    const categoryColumns = [
        { header: 'Category', width: 22 },
        { header: 'Product', width: 28 },
        { header: 'Item Lines', width: 12 },
        { header: 'Cancelled Pieces', width: 16 },
        { header: 'Pieces To Supply', width: 16 },
        { header: 'Net Weight (g)', width: 16, weight: true },
        { header: 'Gross Weight (g)', width: 18, weight: true },
        { header: 'Diamond (ct)', width: 14 },
    ];
    const categoryRows = [shownColumns(categoryColumns).map((column) => column.header)];
    for (const category of summary.categories) {
        categoryRows.push(shownCells(categoryColumns, [
            safeXlsxText(category.label),
            'All products',
            category.lines,
            category.cancelledPieces ?? 0,
            category.pieces,
            category.netWeight,
            category.grossWeight,
            category.diamondCarat,
        ]));
        for (const product of category.products) {
            categoryRows.push(shownCells(categoryColumns, [
                safeXlsxText(category.label),
                safeXlsxText(product.name),
                product.lines,
                product.cancelledPieces ?? 0,
                product.pieces,
                product.netWeight,
                product.grossWeight,
                product.diamondCarat,
            ]));
        }
    }
    categoryRows.push(shownCells(categoryColumns, [
        'Total', '', summary.totals.lines, summary.totals.cancelledPieces ?? 0, summary.totals.pieces,
        summary.totals.netWeight, summary.totals.grossWeight, summary.totals.diamondCarat,
    ]));

    const categorySheet = XLSX.utils.aoa_to_sheet(categoryRows);
    categorySheet['!freeze'] = { xSplit: 0, ySplit: 1 };
    categorySheet['!cols'] = shownColumns(categoryColumns).map((column) => ({ wch: column.width }));
    XLSX.utils.book_append_sheet(workbook, categorySheet, 'Category Summary');

    const itemsSheet = XLSX.utils.aoa_to_sheet([itemHeaders, ...itemRows]);
    itemsSheet['!freeze'] = { xSplit: 0, ySplit: 1 };
    itemsSheet['!cols'] = shownColumns(itemColumns).map((column) => ({ wch: column.width }));
    itemsSheet['!autofilter'] = {
        ref: XLSX.utils.encode_range({
            s: { r: 0, c: 0 },
            e: { r: Math.max(0, itemRows.length), c: itemHeaders.length - 1 },
        }),
    };
    XLSX.utils.book_append_sheet(workbook, itemsSheet, 'Items');

    /* SEC-19: the workbook says what it is, on a first 'Report info' sheet. */
    appendReportInfoSheet(workbook, {
        title: `Vendor order ${String(order?.order_no ?? '').trim() || '(no number)'}`,
        scopeLabel: 'This order only',
        dateBasis: 'Order lifecycle dates (IST), as recorded on the order',
        generatedAt,
        asOf: generatedAt,
        filters: [['Order number', exportId(order?.order_no)]],
        coverage: `Every line on the order, with the product details captured when it was ordered. Quantity is as ordered; cancelled pieces and the pieces still to supply are shown beside it, and ${weights ? 'weight' : 'diamond'} totals count the pieces to supply.`,
        details: [['Item lines', items.length], ['Total pieces', totalPieces], ['Cancelled pieces', cancelledPieces], ['Pieces to supply', piecesToSupply]],
    });

    const orderNumber = String(order?.order_no ?? '')
        .replace(/\u0000/g, '')
        .trim()
        .replace(/[^A-Za-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 80) || 'order';

    return {
        buffer: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }),
        filename: `vendor-order-${orderNumber}.xlsx`,
        contentType: XLSX_CONTENT_TYPE,
    };
};

export const exportOrderXlsx = async (id, { vendorId, actor } = {}) => {
    const order = await getOrder(id, { vendorId, actor });
    return order ? buildVendorOrderXlsx(order) : null;
};

/* ─── LIST FILTERS (W5-02) ─────────────────────────────────────────────
   One validated filter object feeds the list, its count, the stats tiles and
   the XLSX export, so identical filters always select identical orders. */

const ORDER_AGE_BASES = Object.freeze({
    created_at:    Object.freeze({ column: 'o.created_at' }),
    submitted_at:  Object.freeze({ column: 'o.submitted_at' }),
    sent_at:       Object.freeze({ column: 'o.sent_at' }),
    confirmed_at:  Object.freeze({ column: 'o.confirmed_at' }),
    dispatched_at: Object.freeze({ column: 'o.dispatched_at' }),
    completed_at:  Object.freeze({ column: 'o.completed_at' }),
    /* Receipt bases carry their receipt state: an order matches when it has a
       receipt in that state whose age falls in the range. */
    received_at:   Object.freeze({ column: 'r.received_at', receiptState: 'recorded' }),
    verified_at:   Object.freeze({ column: 'r.verified_at', receiptState: 'verified' }),
});
export const ORDER_LIST_AGE_BASES = Object.freeze(Object.keys(ORDER_AGE_BASES));

const listInputFailure = (code, message, details = {}) => capacityFailure(code, message, details, 422);
const optionalPositiveId = (value, label) => {
    if (value == null || String(value).trim() === '') return null;
    const raw = String(value).trim();
    if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 2147483647) {
        throw listInputFailure('INVALID_ID', `${label} must be a positive whole number.`);
    }
    return Number(raw);
};
const optionalDayCount = (value, label) => {
    if (value == null || String(value).trim() === '') return null;
    const raw = String(value).trim();
    if (!/^\d+$/.test(raw) || Number(raw) > 36500) throw listInputFailure('AGE_DAYS_INVALID', `${label} must be a whole number of days.`);
    return Number(raw);
};
const optionalCalendarDate = (value, label) => {
    const raw = String(value ?? '').trim();
    if (!raw) return null;
    const parsed = new Date(`${raw}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw) {
        throw listInputFailure('INVALID_DATE', `${label} must be a calendar date (YYYY-MM-DD).`);
    }
    return raw;
};
const csvValues = (value) => [...new Set(String(value ?? '').split(',').map((part) => part.trim()).filter(Boolean))];

/** Query string → validated list filters. Status stays lenient (an unknown
 *  status selects nothing); the receipt and ageing filters are strict 422s. */
export const normalizeOrderListFilters = (query = {}) => {
    const receiptStates = csvValues(query.receipt_state);
    for (const state of receiptStates) {
        if (!ORDER_RECEIPT_STATES.includes(state)) {
            throw listInputFailure('RECEIPT_STATE_INVALID', `Unknown receipt state "${state}".`, { allowed: [...ORDER_RECEIPT_STATES] });
        }
    }
    const ageBasis = String(query.age_basis ?? '').trim() || null;
    if (ageBasis && !ORDER_AGE_BASES[ageBasis]) {
        throw listInputFailure('AGE_BASIS_INVALID', `Unknown age basis "${ageBasis}".`, { allowed: [...ORDER_LIST_AGE_BASES] });
    }
    const ageMin = optionalDayCount(query.age_min, 'Minimum age');
    const ageMax = optionalDayCount(query.age_max, 'Maximum age');
    if ((ageMin != null || ageMax != null) && !ageBasis) {
        throw listInputFailure('AGE_BASIS_REQUIRED', 'Choose the date an age is measured from (age_basis).');
    }
    if (ageMin != null && ageMax != null && ageMin > ageMax) {
        throw listInputFailure('AGE_RANGE_INVALID', 'The minimum age must not exceed the maximum age.');
    }
    /* age_undated=true selects the ageing grid's 'undated' column: orders whose
       basis time was never recorded. It has no day range by definition. */
    const undated = String(query.age_undated ?? '').trim().toLowerCase();
    if (undated && !['true', 'false'].includes(undated)) {
        throw listInputFailure('AGE_UNDATED_INVALID', 'age_undated must be true or false.');
    }
    const ageUndated = undated === 'true';
    if (ageUndated && !ageBasis) {
        throw listInputFailure('AGE_BASIS_REQUIRED', 'Choose the date an age is measured from (age_basis).');
    }
    if (ageUndated && (ageMin != null || ageMax != null)) {
        throw listInputFailure('AGE_UNDATED_WITH_RANGE', 'An undated age filter cannot also have a minimum or maximum age.');
    }
    const outstanding = String(query.outstanding ?? '').trim().toLowerCase();
    if (outstanding && !['true', 'false'].includes(outstanding)) {
        throw listInputFailure('OUTSTANDING_FILTER_INVALID', 'outstanding must be true or false.');
    }
    const dateFrom = optionalCalendarDate(query.date_from, 'From date');
    const dateTo = optionalCalendarDate(query.date_to, 'To date');
    if (dateFrom && dateTo && dateFrom > dateTo) throw listInputFailure('INVALID_DATE_RANGE', 'The from date must not be after the to date.');
    return {
        vendorId: optionalPositiveId(query.vendor_id, 'Vendor'),
        branchId: optionalPositiveId(query.branch_id, 'Branch'),
        q: String(query.q ?? '').trim().slice(0, 200),
        statuses: csvValues(query.status),
        dateFrom,
        dateTo,
        receiptStates,
        ageBasis,
        ageMin,
        ageMax,
        ageUndated,
        outstanding: outstanding ? outstanding === 'true' : null,
    };
};

const filtersNeedReceipts = (filters) => Boolean(filters.receiptStates?.length || filters.outstanding != null
    || (filters.ageBasis && ORDER_AGE_BASES[filters.ageBasis]?.receiptState));

/* The WHERE shared by list, count, stats and export. Receipt filters apply to
   staff only; a statement using them must include receiptTotalsJoinSql(). */
const buildOrderListWhere = (filters, { actor = null, vendorSafe = false, now = new Date() } = {}) => {
    const params = [];
    const where = [];
    const bind = (value) => { params.push(value); return `$${params.length}`; };
    if (filters.vendorId) where.push(`o.vendor_id = ${bind(filters.vendorId)}`);
    /* Keyed on vendorSafe rather than vendorId: staff also pass vendorId as a
       plain filter and must keep seeing pre-send orders. */
    if (vendorSafe) where.push('o.sent_at IS NOT NULL');
    if (filters.q) {
        const pattern = bind(`%${filters.q}%`);
        where.push(`(o.order_no ILIKE ${pattern} OR v.vendor_name ILIKE ${pattern})`);
    }
    if (filters.statuses?.length) where.push(`o.status = ANY(${bind(filters.statuses)})`);
    if (filters.dateFrom) where.push(`o.created_at >= ${bind(filters.dateFrom)}::date`);
    if (filters.dateTo) where.push(`o.created_at <  ${bind(filters.dateTo)}::date + interval '1 day'`);
    /* Explicit showroom filter. appendBranchScope is ANDed on top, so a
       non-admin asking for a branch outside their own scope gets an empty
       page rather than a leak. */
    if (filters.branchId) where.push(`o.branch_id = ${bind(filters.branchId)}`);
    if (!vendorSafe) {
        if (filters.receiptStates?.length) where.push(`${RECEIPT_STATE_SQL} = ANY(${bind(filters.receiptStates)}::text[])`);
        if (filters.outstanding === true) where.push('k.outstanding_pcs > 0');
        if (filters.outstanding === false) where.push('(k.order_id IS NULL OR k.outstanding_pcs <= 0)');
        if (filters.ageBasis) {
            const basis = ORDER_AGE_BASES[filters.ageBasis];
            /* Undated is the complement of every day bucket, exactly as ordersAgeing
               buckets a NULL basis; for receipt bases it applies inside the EXISTS. */
            const bounds = [];
            if (filters.ageUndated) {
                bounds.push(`${basis.column} IS NULL`);
            } else {
                const age = istAgeSql(bind(now.toISOString()), basis.column);
                bounds.push(`${basis.column} IS NOT NULL`);
                if (filters.ageMin != null) bounds.push(`${age} >= ${bind(filters.ageMin)}`);
                if (filters.ageMax != null) bounds.push(`${age} <= ${bind(filters.ageMax)}`);
            }
            where.push(basis.receiptState
                ? `EXISTS (SELECT 1 FROM inventory.stock_receipts r WHERE r.order_id = o.id AND r.state = '${basis.receiptState}' AND ${bounds.join(' AND ')})`
                : bounds.join(' AND '));
        }
    }
    const branchScope = actor ? appendBranchScope({ actor, params }).replace(/^AND\s+/, '') : '';
    if (branchScope) where.push(branchScope);
    return { params, whereSql: where.length ? `WHERE ${where.join(' AND ')}` : '' };
};

export const listOrders = async ({
    vendorId = null, branchId = null, q = '', status = '', date_from = '', date_to = '',
    filters = null, actor = null, vendorSafe = false,
    limit = PAGINATION_PAGE_SIZE, offset = 0, now = new Date(),
}) => {
    const criteria = filters || normalizeOrderListFilters({
        vendor_id: vendorId ?? '', branch_id: branchId ?? '', q, status, date_from, date_to,
    });
    const staff = !vendorSafe;
    const run = async ({ withReceipts, withDispatch }) => {
        const { params, whereSql } = buildOrderListWhere(criteria, { actor, vendorSafe, now });
        const pictureColumns = withReceipts ? `${RECEIPT_PICTURE_COLUMNS},` : (staff ? `${RECEIPT_PICTURE_NULLS},` : '');
        const dataSql = `
        SELECT o.id, o.order_no, o.vendor_id, v.vendor_name, v.contact_person,
               o.order_type, o.source_batch_id,
               o.branch_id, b.code AS branch_code, b.name AS branch_name,
               o.status, o.manager_remarks, o.vendor_remarks,
               o.created_at, o.updated_at, o.submitted_at, o.sent_at, o.confirmed_at, o.rejected_at,
               o.cancelled_at, o.completed_at, ${dispatchSelectSql(withDispatch)},
               ${pictureColumns}
               o.created_by_type, o.created_by_id, o.approval_reason,
               /* Joined, not denormalised: no backfill of existing rows, names
                  stay right after a rename, and the role comes free. */
               COALESCE(ca.full_name, ce.full_name) AS created_by_name,
               COALESCE(ca.role,      ce.role)      AS created_by_role,
               COALESCE(aa.full_name, ae.full_name) AS approved_by_name,
               (SELECT COUNT(*)::int FROM vendors.order_items WHERE order_id = o.id) AS item_count,
               /* Cover thumb: pick the first current photo (any) of the order's first
                  item's product. We resolve via product_id → product_photos.id so
                  the URL is a signed photo-id link (orderPhotoUrl, OQ-17) and
                  survives the disk-→-DB migration. cover_photo_path is kept for
                  reference only; it never becomes a URL (an unsigned
                  /api/uploads link would 404). */
               (SELECT pp.id
                  FROM vendors.order_items oi
                  JOIN vendors.product_photos pp ON pp.product_id = oi.product_id
                 WHERE oi.order_id = o.id
                 ORDER BY oi.id, pp.sort_order, pp.id
                 LIMIT 1) AS cover_photo_id,
               /* The same photo's product status. Since U254(b) it no longer
                  picks the route — every viewer gets a signed link — but it is
                  still reported beside the cover, exactly as on the detail. */
               (SELECT cp.status
                  FROM vendors.order_items oi
                  JOIN vendors.product_photos pp ON pp.product_id = oi.product_id
                  JOIN vendors.products cp ON cp.id = oi.product_id
                 WHERE oi.order_id = o.id
                 ORDER BY oi.id, pp.sort_order, pp.id
                 LIMIT 1) AS cover_photo_status
          FROM vendors.orders o
          JOIN vendors.accounts v ON v.id = o.vendor_id
     LEFT JOIN core.branches b ON b.id = o.branch_id
     LEFT JOIN identity.admins ca ON o.created_by_type  = 'admin'    AND ca.id = o.created_by_id
     LEFT JOIN hr.employees    ce ON o.created_by_type  = 'employee' AND ce.id = o.created_by_id
     LEFT JOIN identity.admins aa ON o.approved_by_type = 'admin'    AND aa.id = o.approved_by_id
     LEFT JOIN hr.employees    ae ON o.approved_by_type = 'employee' AND ae.id = o.approved_by_id
          ${withReceipts ? receiptTotalsJoinSql() : ''}
          ${whereSql}
         ORDER BY o.created_at DESC, o.id DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
        /* HISTORICAL joins above (core.branches): they name the showroom recorded
           on each order, so a deactivated showroom still names its orders. */
        const countSql = `SELECT COUNT(*)::int AS total
                        FROM vendors.orders o
                        JOIN vendors.accounts v ON v.id = o.vendor_id
                   LEFT JOIN core.branches b ON b.id = o.branch_id
                        ${staff && filtersNeedReceipts(criteria) ? receiptTotalsJoinSql() : ''}
                        ${whereSql}`;
        const [c, r] = await Promise.all([
            pool.query(countSql, params),
            pool.query(dataSql, [...params, limit, offset]),
        ]);
        return { c, r, withReceipts };
    };

    const result = await queryWithOrderSchemaFallback(run, {
        staff,
        receiptsRequired: staff && filtersNeedReceipts(criteria),
    });

    const coverViewer = vendorSafe ? { viewer: 'vendor' } : { viewer: 'staff', actorRole: actor?.role ?? null };
    return {
        rows: result.r.rows.map(({ cover_photo_status: coverPhotoStatus, ...row }) => {
            const order = {
                ...row,
                status_display: STATUS_DISPLAY[row.status] || row.status,
                /* Cover thumb: the product's current DB-backed photo, as a
                   signed link on this viewer's route — for a cancelled or
                   otherwise removed product too, since U254(b). With no current
                   photo row there is no cover: since OQ-17 (U244) an unsigned
                   /api/uploads URL for cover_photo_path could only 404 (see the
                   order detail). */
                cover_photo_url: row.cover_photo_id
                    ? orderPhotoUrl(row.cover_photo_id, { productStatus: coverPhotoStatus ?? null, ...coverViewer })
                    : null,
            };
            if (vendorSafe) return withoutInternalOrderFields(order);
            return withReceiptLabel({
                ...order,
                committed_pcs: order.committed_pcs ?? null,
                cancelled_pcs: order.cancelled_pcs ?? null,
                reflected_pcs: order.reflected_pcs ?? null,
                outstanding_pcs: order.outstanding_pcs ?? null,
            });
        }),
        total: result.c.rows[0].total,
        receiptsAvailable: staff ? result.withReceipts : null,
    };
};

/* ─── SERVER EXPORTS (RCPT-23) ─────────────────────────────────────────
   Full filtered exports built on the server: the same filters and scope as
   the screen, the shared 'Report info' sheet first (title, IST generation
   time, access scope, date basis, filters, coverage), formula-safe text
   cells. Never paged through the browser. */

export const EXPORT_ROW_LIMIT = 50000;

const exportCell = (value) => {
    if (value === null || value === undefined) return '';
    if (typeof value === 'number') return Number.isFinite(value) ? value : '';
    return safeXlsxText(value);
};

/* Older callers describe their export as [field, value] pairs. They map onto
   the shared report-info sheet: 'Report' is the title, 'Scope' the access
   scope, 'Date basis' the date basis, 'Coverage…' rows the coverage, and
   'Generated (IST)' is dropped because the sheet stamps its own. Every other
   pair is kept as a detail row. */
const reportMetaFromInfo = (info, fallbackTitle) => {
    let title = null;
    let scopeLabel = null;
    let dateBasis = null;
    const coverage = [];
    const details = [];
    for (const [field, value] of Array.isArray(info) ? info : []) {
        const label = String(field ?? '').trim();
        if (!label || label === 'Generated (IST)') continue;
        if (label === 'Report') title = value;
        else if (label === 'Scope') scopeLabel = value;
        else if (label === 'Date basis') dateBasis = value;
        else if (/^Coverage\b/i.test(label)) coverage.push([label, value]);
        else details.push([label, value]);
    }
    return { title: title || fallbackTitle, scopeLabel, dateBasis, coverage: coverage.length ? coverage : null, details };
};

/** The shared 'Report info' sheet first (SEC-19, exportMeta.js), then one data
 *  sheet. Numbers stay numeric; every text cell is formula-escaped; blanks
 *  stay blank. `meta` is appendReportInfoSheet's { title, filters, dateBasis,
 *  asOf, coverage, scopeLabel, details }; `info` pairs are still accepted
 *  from callers not yet converted (reportMetaFromInfo). */
export const buildReportWorkbook = ({ sheetName, headers, rows, info = [], meta = null, filenameStem, generatedAt = new Date() }) => {
    const workbook = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([headers.map(exportCell), ...rows.map((row) => row.map(exportCell))]);
    sheet['!freeze'] = { xSplit: 0, ySplit: 1 };
    sheet['!cols'] = headers.map((header) => ({ wch: Math.min(40, Math.max(12, String(header).length + 2)) }));
    sheet['!autofilter'] = {
        ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(0, rows.length), c: Math.max(0, headers.length - 1) } }),
    };
    XLSX.utils.book_append_sheet(workbook, sheet, sheetName);
    appendReportInfoSheet(workbook, { ...(meta || reportMetaFromInfo(info, sheetName)), generatedAt });
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(generatedAt);
    return {
        buffer: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }),
        filename: `${filenameStem}-${day}.xlsx`,
        contentType: XLSX_CONTENT_TYPE,
    };
};

export const exportTooLarge = (limit, noun) => capacityFailure('EXPORT_TOO_LARGE',
    `The export is limited to ${Number(limit).toLocaleString('en-IN')} ${noun}. Narrow the filters and export again.`, { limit }, 422);

/** Plain-language statement of the order scope appendBranchScope applies. */
export const orderScopeLabel = (actor) => {
    if (isAdminActor(actor)) return 'All showrooms';
    if (isInventoryActor(actor)) return 'Replacement orders, orders sent for approval, and your assigned showrooms (same as the order list)';
    return 'Your assigned showrooms only';
};

const ORDER_EXPORT_HEADERS = Object.freeze([
    'Order No', 'Order Type', 'Vendor', 'Branch Code', 'Branch', 'Status',
    'Created (IST)', 'Submitted (IST)', 'Sent (IST)', 'Confirmed (IST)', 'Dispatched (IST)', 'Dispatch Reference',
    'Completed (IST)', 'Cancelled (IST)', 'Rejected (IST)',
    'Lines', 'Pieces Ordered', 'Committed PCS', 'Cancelled PCS', 'Reflected PCS', 'Outstanding PCS', 'Receipt State',
]);

const orderFilterInfo = (filters) => [
    ['Search', filters.q || 'All'],
    ['Status', filters.statuses?.length ? filters.statuses.map((status) => STATUS_DISPLAY[status] || status).join(', ') : 'All'],
    /* Surrogate IDs are text cells (exportId), never numbers a sheet reformats. */
    ['Vendor ID', filters.vendorId == null ? 'All' : exportId(filters.vendorId)],
    ['Showroom ID', filters.branchId == null ? 'All' : exportId(filters.branchId)],
    ['Created from', filters.dateFrom || 'Any'],
    ['Created to', filters.dateTo || 'Any'],
    ['Receipt state', filters.receiptStates?.length ? filters.receiptStates.map((state) => ORDER_RECEIPT_STATE_LABELS[state]).join(', ') : 'All'],
    ['Pieces outstanding', filters.outstanding == null ? 'Any' : (filters.outstanding ? 'Yes' : 'No')],
    ['Age', !filters.ageBasis ? 'Any'
        : (filters.ageUndated ? `${filters.ageBasis}: not recorded (undated)` : `${filters.ageBasis}: ${filters.ageMin ?? 0} to ${filters.ageMax ?? 'any'} IST days`)],
];

/** GET /api/vendors/orders/export.xlsx — the filtered list, unpaged. */
export const exportOrdersXlsx = async (filters, actor, { now = new Date(), limit = EXPORT_ROW_LIMIT } = {}) => {
    if (!actor) throw fail(403, 'Staff access is required.');
    const run = async ({ withReceipts, withDispatch }) => {
        const { params, whereSql } = buildOrderListWhere(filters, { actor, now });
        const sql = `SELECT o.order_no, o.order_type, v.vendor_name, b.code AS branch_code, b.name AS branch_name, o.status,
                   o.created_at, o.submitted_at, o.sent_at, o.confirmed_at, ${dispatchSelectSql(withDispatch)},
                   o.completed_at, o.cancelled_at, o.rejected_at,
                   li.lines, li.pieces,
                   ${withReceipts ? RECEIPT_PICTURE_COLUMNS : RECEIPT_PICTURE_NULLS}
              FROM vendors.orders o
              JOIN vendors.accounts v ON v.id = o.vendor_id
              -- HISTORICAL join: the showroom recorded on the order (no is_active filter).
         LEFT JOIN core.branches b ON b.id = o.branch_id
         LEFT JOIN (SELECT oi.order_id, COUNT(*)::int AS lines, SUM(oi.quantity)::int AS pieces
                      FROM vendors.order_items oi GROUP BY oi.order_id) li ON li.order_id = o.id
              ${withReceipts ? receiptTotalsJoinSql() : ''}
              ${whereSql}
             ORDER BY o.created_at DESC, o.id DESC
             LIMIT $${params.length + 1}`;
        return { rows: (await pool.query(sql, [...params, limit + 1])).rows, withReceipts };
    };
    const result = await queryWithOrderSchemaFallback(run, {
        staff: true,
        receiptsRequired: filtersNeedReceipts(filters),
    });
    if (result.rows.length > limit) throw exportTooLarge(limit, 'orders');
    const rows = result.rows.map((row) => [
        row.order_no, ORDER_TYPE_DISPLAY[row.order_type] || row.order_type, row.vendor_name, row.branch_code, row.branch_name,
        STATUS_DISPLAY[row.status] || row.status,
        formatIstDateTime(row.created_at), formatIstDateTime(row.submitted_at), formatIstDateTime(row.sent_at),
        formatIstDateTime(row.confirmed_at), formatIstDateTime(row.dispatched_at), row.dispatch_reference,
        formatIstDateTime(row.completed_at), formatIstDateTime(row.cancelled_at), formatIstDateTime(row.rejected_at),
        row.lines, row.pieces, row.committed_pcs, row.cancelled_pcs, row.reflected_pcs, row.outstanding_pcs,
        row.receipt_state ? ORDER_RECEIPT_STATE_LABELS[row.receipt_state] : '',
    ]);
    return buildReportWorkbook({
        sheetName: 'Orders',
        headers: ORDER_EXPORT_HEADERS,
        rows,
        filenameStem: 'vendor-orders',
        generatedAt: now,
        meta: {
            title: 'Vendor orders',
            scopeLabel: orderScopeLabel(actor),
            dateBasis: filters.dateFrom || filters.dateTo
                ? `Order created date (IST), ${filters.dateFrom || 'any'} to ${filters.dateTo || 'any'}`
                : 'Order created date (IST), all dates',
            asOf: now,
            filters: orderFilterInfo(filters),
            coverage: [
                ['Coverage', 'Committed, cancelled, reflected and outstanding pieces come from order commitments. Orders without commitments (drafts and legacy orders) show them blank, not zero.'],
                ...(result.withReceipts ? [] : [['Coverage warning', 'Receipt tracking is not configured on this database; piece and receipt columns are blank.']]),
            ],
            details: [['Rows', rows.length]],
        },
    });
};

/* The vendor's own list export (U253). The columns a vendor may read on its
   own orders: no receipt picture (committed, cancelled, reflected and
   outstanding pieces, receipt state), no submitted time (the approval step is
   internal) and no staff attribution. */
const VENDOR_ORDER_EXPORT_HEADERS = Object.freeze([
    'Order No', 'Order Type', 'Branch Code', 'Branch', 'Status',
    'Created (IST)', 'Sent (IST)', 'Confirmed (IST)', 'Dispatched (IST)', 'Dispatch Reference',
    'Completed (IST)', 'Cancelled (IST)', 'Rejected (IST)',
    'Lines', 'Pieces Ordered',
]);

/** GET /api/vendor/orders/export.xlsx — the vendor's own sent orders, unpaged.
 *  vendorId is the signed-in vendor (req.user.sub) and always wins over the
 *  query. Only the filters the vendor list offers (q, status, date_from,
 *  date_to) are read, exactly as listMine; staff filters (vendor_id,
 *  branch_id, receipt_state, outstanding, age_*) are ignored, never applied. */
export const exportVendorOrdersXlsx = async (query = {}, { vendorId, now = new Date(), limit = EXPORT_ROW_LIMIT } = {}) => {
    const ownVendorId = Number(vendorId);
    if (!Number.isInteger(ownVendorId) || ownVendorId < 1) throw fail(403, 'Vendors only.');
    const { q = '', status = '', date_from = '', date_to = '' } = query || {};
    const filters = normalizeOrderListFilters({ vendor_id: ownVendorId, q, status, date_from, date_to });
    const run = async ({ withDispatch }) => {
        const { params, whereSql } = buildOrderListWhere(filters, { vendorSafe: true, now });
        const sql = `SELECT o.order_no, o.order_type, b.code AS branch_code, b.name AS branch_name, o.status,
                   o.created_at, o.sent_at, o.confirmed_at, ${dispatchSelectSql(withDispatch)},
                   o.completed_at, o.cancelled_at, o.rejected_at,
                   li.lines, li.pieces
              FROM vendors.orders o
              JOIN vendors.accounts v ON v.id = o.vendor_id
              -- HISTORICAL join: the showroom recorded on the order (no is_active filter).
         LEFT JOIN core.branches b ON b.id = o.branch_id
         LEFT JOIN (SELECT oi.order_id, COUNT(*)::int AS lines, SUM(oi.quantity)::int AS pieces
                      FROM vendors.order_items oi GROUP BY oi.order_id) li ON li.order_id = o.id
              ${whereSql}
             ORDER BY o.created_at DESC, o.id DESC
             LIMIT $${params.length + 1}`;
        return { rows: (await pool.query(sql, [...params, limit + 1])).rows };
    };
    const result = await queryWithOrderSchemaFallback(run, { staff: false });
    if (result.rows.length > limit) throw exportTooLarge(limit, 'orders');
    const rows = result.rows.map((row) => [
        row.order_no, ORDER_TYPE_DISPLAY[row.order_type] || row.order_type, row.branch_code, row.branch_name,
        STATUS_DISPLAY[row.status] || row.status,
        formatIstDateTime(row.created_at), formatIstDateTime(row.sent_at), formatIstDateTime(row.confirmed_at),
        formatIstDateTime(row.dispatched_at), row.dispatch_reference,
        formatIstDateTime(row.completed_at), formatIstDateTime(row.cancelled_at), formatIstDateTime(row.rejected_at),
        row.lines, row.pieces,
    ]);
    return buildReportWorkbook({
        sheetName: 'Orders',
        headers: VENDOR_ORDER_EXPORT_HEADERS,
        rows,
        filenameStem: 'my-orders',
        generatedAt: now,
        meta: {
            title: 'Orders received',
            scopeLabel: 'Your own orders, as sent to you',
            dateBasis: filters.dateFrom || filters.dateTo
                ? `Order created date (IST), ${filters.dateFrom || 'any'} to ${filters.dateTo || 'any'}`
                : 'Order created date (IST), all dates',
            asOf: now,
            filters: [
                ['Search', filters.q || 'All'],
                ['Status', filters.statuses?.length ? filters.statuses.map((value) => STATUS_DISPLAY[value] || value).join(', ') : 'All'],
                ['Created from', filters.dateFrom || 'Any'],
                ['Created to', filters.dateTo || 'Any'],
            ],
            coverage: 'Every order sent to you that matches the filters. Pieces ordered is the quantity as ordered; per-line cancellations are on each order\'s own export.',
            details: [['Rows', rows.length]],
        },
    });
};

/**
 * Order analytics for the Vendor Orders dashboard.
 * Returns: status counts, top vendors, top categories, top branches,
 * daily trend (created/sent/confirmed/completed), top products.
 *
 * Date filtering:
 *   - If date_from / date_to provided → o.created_at filter is applied
 *     to ALL queries (including the daily series).
 *   - Else falls back to `days` rolling window.
 *
 * Scope: branch-bounded for non-admin actors. Optional `vendorId` filter
 * is honoured for both admin and branch-scoped views.
 */
export const ordersAnalytics = async ({
    actor = null, vendorId = null, vendorSafe = false,
    days = 30, dateFrom = '', dateTo = '',
} = {}) => {
    const params = [];
    const where = [];
    if (vendorId) {
        params.push(vendorId);
        where.push(`o.vendor_id = $${params.length}`);
    }
    const branchScope = actor ? appendBranchScope({ actor, params }).replace(/^AND\s+/, '') : '';
    if (branchScope) where.push(branchScope);

    /* Same floor the vendor list and stats use: analytics must never count
       orders the vendor was never sent. Explicit flag, not inferred from
       vendorId — staff pass vendorId as an ordinary filter. */
    if (vendorSafe) where.push('o.sent_at IS NOT NULL');

    /* Date window: explicit range wins, else last N days. */
    const explicitRange = (dateFrom && String(dateFrom).trim()) || (dateTo && String(dateTo).trim());
    if (explicitRange) {
        if (dateFrom) {
            params.push(dateFrom);
            where.push(`o.created_at >= $${params.length}::date`);
        }
        if (dateTo) {
            params.push(dateTo);
            where.push(`o.created_at < ($${params.length}::date + interval '1 day')`);
        }
    } else {
        const dayWindow = Math.min(365, Math.max(1, Number(days) || 30));
        params.push(dayWindow);
        where.push(`o.created_at >= NOW() - ($${params.length} || ' days')::interval`);
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const [byStatus, byVendor, byCategory, byBranch, daily, topProducts] = await Promise.all([
        pool.query(
            `SELECT o.status, COUNT(*)::int AS c
               FROM vendors.orders o ${w}
              GROUP BY o.status`, params),
        pool.query(
            `SELECT o.vendor_id, v.vendor_name,
                    COUNT(*)::int AS orders,
                    SUM((SELECT COUNT(*) FROM vendors.order_items oi WHERE oi.order_id = o.id))::int AS items
               FROM vendors.orders o
               JOIN vendors.accounts v ON v.id = o.vendor_id ${w}
              GROUP BY o.vendor_id, v.vendor_name
              ORDER BY orders DESC
              LIMIT 8`, params),
        pool.query(
            `SELECT oi.snapshot_master_category AS category,
                    COUNT(*)::int             AS line_items,
                    SUM(oi.quantity)::int     AS pieces
               FROM vendors.order_items oi
               JOIN vendors.orders o ON o.id = oi.order_id
               ${w}
              GROUP BY oi.snapshot_master_category
              ORDER BY pieces DESC NULLS LAST`, params),
        pool.query(
            `SELECT o.branch_id, b.code AS branch_code, b.name AS branch_name,
                    COUNT(*)::int AS orders
               FROM vendors.orders o
          LEFT JOIN core.branches b ON b.id = o.branch_id ${w}
              GROUP BY o.branch_id, b.code, b.name
              ORDER BY orders DESC
              LIMIT 8`, params),
        pool.query(
            `SELECT (o.created_at AT TIME ZONE 'UTC')::date AS day,
                    COUNT(*)::int AS orders,
                    COUNT(*) FILTER (WHERE o.status = 'sent_to_vendor')::int                                          AS sent,
                    COUNT(*) FILTER (WHERE o.status = 'confirmed_by_vendor')::int                                     AS confirmed,
                    COUNT(*) FILTER (WHERE o.status = 'dispatched')::int AS dispatched,
                    COUNT(*) FILTER (WHERE o.status = 'completed')::int                                               AS completed,
                    COUNT(*) FILTER (WHERE o.status IN ('rejected_by_vendor','cancelled_by_manager','rejected_by_approver'))::int AS dropped
               FROM vendors.orders o
               ${w}
              GROUP BY day
              ORDER BY day`, params),
        pool.query(
            `SELECT oi.product_id, oi.snapshot_name AS name, oi.snapshot_vendor_tag_id AS tag,
                    SUM(oi.quantity)::int AS pcs, COUNT(*)::int AS times
               FROM vendors.order_items oi
               JOIN vendors.orders o ON o.id = oi.order_id ${w}
              GROUP BY oi.product_id, oi.snapshot_name, oi.snapshot_vendor_tag_id
              ORDER BY pcs DESC NULLS LAST
              LIMIT 8`, params),
    ]);

    const counts = Object.fromEntries(ORDER_STATUSES.map((orderStatus) => [orderStatus, 0]));
    let total = 0;
    for (const row of byStatus.rows) {
        counts[row.status] = row.c;
        total += row.c;
    }

    return {
        counts,
        total,
        by_vendor:   byVendor.rows,
        by_category: byCategory.rows.map((r) => ({
            ...r,
            category_display:
                r.category === 'gold-plain'        ? 'Gold Plain'
                : r.category === 'diamond-jewellery' ? 'Diamond Jewellery'
                : r.category === 'pjws'              ? 'PJWS Jewellery'
                : r.category === 'others'            ? 'Others'
                /* Back-compat for any pre-migration aggregations: */
                : r.category === 'diamond'           ? 'Diamond Jewellery'
                : r.category === 'antique'           ? 'PJWS Jewellery'
                : r.category,
        })),
        by_branch:    byBranch.rows,
        daily:        daily.rows,
        top_products: topProducts.rows,
        range: {
            from: dateFrom || null,
            to:   dateTo   || null,
            days: explicitRange ? null : Math.min(365, Math.max(1, Number(days) || 30)),
        },
    };
};

/** Status tiles. Accepts the list filters (search, dates, showroom, vendor,
 *  receipt state, ageing) except status, which the tiles count. Staff also get
 *  counts per receipt_state and the completed-but-outstanding count; the
 *  receipt_state counts equal the list total for the same filters. */
export const statsOrders = async ({
    vendorId = null, branchId = null, actor = null, vendorSafe = false, filters = null, now = new Date(),
} = {}) => {
    const base = filters || normalizeOrderListFilters({ vendor_id: vendorId ?? '', branch_id: branchId ?? '' });
    const criteria = { ...base, statuses: [] };
    const staff = !vendorSafe;
    const run = async (withReceipts) => {
        const { params, whereSql } = buildOrderListWhere(criteria, { actor, vendorSafe, now });
        const sql = withReceipts
            ? `SELECT o.status, ${RECEIPT_STATE_SQL} AS receipt_state, COUNT(*)::int AS c,
                      COUNT(*) FILTER (WHERE o.status = 'completed' AND k.outstanding_pcs > 0)::int AS completed_awaiting_receipt
                 FROM vendors.orders o
                 JOIN vendors.accounts v ON v.id = o.vendor_id
                 ${receiptTotalsJoinSql()}
                 ${whereSql}
                GROUP BY 1, 2`
            : `SELECT o.status, COUNT(*)::int AS c
                 FROM vendors.orders o
                 JOIN vendors.accounts v ON v.id = o.vendor_id
                 ${whereSql}
                GROUP BY o.status`;
        return { rows: (await pool.query(sql, params)).rows, withReceipts };
    };
    let result;
    try {
        result = await run(staff);
    } catch (error) {
        if (missingDispatchColumn(error)) throw error;
        if (!staff || !RECEIPT_SCHEMA_ERRORS.has(error?.code)) throw error;
        if (filtersNeedReceipts(criteria)) throw receiptsNotConfigured();
        result = await run(false);
    }
    const counts = Object.fromEntries(ORDER_STATUSES.map((orderStatus) => [orderStatus, 0]));
    const receiptCounts = Object.fromEntries(ORDER_RECEIPT_STATES.map((state) => [state, 0]));
    let total = 0;
    let completedAwaitingReceipt = 0;
    for (const row of result.rows) {
        counts[row.status] = (counts[row.status] || 0) + row.c;
        total += row.c;
        if (result.withReceipts) {
            receiptCounts[row.receipt_state] = (receiptCounts[row.receipt_state] || 0) + row.c;
            completedAwaitingReceipt += row.completed_awaiting_receipt;
        }
    }
    if (!staff) return { counts, total };
    return {
        counts,
        total,
        receipts: result.withReceipts ? { counts: receiptCounts, completed_awaiting_receipt: completedAwaitingReceipt } : null,
    };
};

/* ─── TIMELINE (RCPT-18) ─────────────────────────────────────────────── */

/* Receipt and commitment events shown on the staff timeline. */
export const TIMELINE_AUDIT_EVENTS = Object.freeze({
    receipt_recorded: 'Receipt recorded',
    receipt_verified_obligation_retained: 'Receipt verified — obligation retained',
    receipt_exception_raised: 'Receipt exception raised',
    receipt_reversed_tags_reuse_approved: 'Reuse of reversed receipt tags approved',
    receipt_stock_reflected: 'Pieces reflected in stock',
    receipt_reversed_obligation_restored: 'Receipt reversed — obligation restored',
    receipt_rejected_obligation_retained: 'Receipt rejected',
    /* W10-01 receipt resolutions and cancelling reversals (cleanup U195). */
    receipt_resolved: 'Receipt exception resolved',
    receipt_reversed_obligation_cancelled: 'Receipt reversed — obligation cancelled',
    order_commitment_cancelled: 'Commitment released',
    order_line_commitment_cancelled: 'Line commitment released',
    order_completed_commitment_retained: 'Completed — commitment retained',
    order_dispatched_commitment_retained: 'Dispatched — commitment retained',
    /* W8-02: a post-confirmation cancellation request and its refusal. An
       accepted request is a "Pieces cancelled" status-history row. */
    order_cancellation_requested: 'Cancellation requested',
    order_cancellation_declined: 'Cancellation request declined',
});

/* A status-history row whose status did not move records pieces cancelled
   from a still-active order (W8-02). */
export const PIECES_CANCELLED_LABEL = 'Pieces cancelled';

const auditRemarks = (row) => {
    const after = row.after_state && typeof row.after_state === 'object' ? row.after_state : {};
    if (row.event_type === 'receipt_exception_raised') return RECEIPT_REASON_LABELS[row.remarks] || row.remarks || null;
    if (row.event_type === 'order_cancellation_requested') {
        const lines = Array.isArray(after.lines) ? after.lines : [];
        const pcs = lines.reduce((sum, line) => sum + (Number.isFinite(Number(line.quantity)) ? Number(line.quantity) : 0), 0);
        return [`${pcs} pcs on ${lines.length} line(s)`, row.remarks].filter(Boolean).join(' · ') || null;
    }
    if (row.event_type === 'receipt_stock_reflected') {
        const pieces = Number.isFinite(Number(after.pcs)) ? `${Number(after.pcs)} pcs` : null;
        return [pieces, after.source_reference ? `stock record ${after.source_reference}` : null].filter(Boolean).join(' · ') || null;
    }
    return row.remarks ?? null;
};

export const getOrderTimeline = async (id, { vendorId, actor } = {}) => {
    /* Scope check first — vendor sees only their orders. */
    if (vendorId) {
        const own = await pool.query(
            `SELECT 1 FROM vendors.orders WHERE id = $1 AND vendor_id = $2 AND sent_at IS NOT NULL`,
            [id, vendorId]);
        if (!own.rowCount) return null;
    }
    if (actor) {
        const params = [id];
        const branchScope = appendBranchScope({ actor, params });
        const own = await pool.query(`SELECT 1 FROM vendors.orders o WHERE o.id = $1 ${branchScope}`, params);
        if (!own.rowCount) return null;
    }
    const statusRow = ({ source_rank: _rank, after_state: _after, event_type: _event, ...row }) => {
        /* from_status = to_status: pieces were cancelled and the order stayed
           active (W8-02). Labelled as that event, not as a repeated status. */
        const unchanged = row.from_status != null && row.from_status === row.to_status;
        return {
            ...row,
            source: 'status',
            status_unchanged: unchanged,
            event_label: unchanged ? PIECES_CANCELLED_LABEL : null,
            from_status_display: row.from_status ? (STATUS_DISPLAY[row.from_status] || row.from_status) : null,
            to_status_display:   unchanged ? PIECES_CANCELLED_LABEL : (STATUS_DISPLAY[row.to_status] || row.to_status),
        };
    };
    /* Everything before the order was sent is an internal conversation: who
       raised it, who approved it, and the approver's remarks. The vendor sees
       their own order's life from sent_to_vendor onwards, and never the
       receipt and commitment audit. */
    const INTERNAL_STATUSES = ['draft_cart', 'pending_approval', 'rejected_by_approver'];
    const historyOnly = async () => {
        const r = await pool.query(
            `SELECT id, from_status, to_status, actor_type, actor_id, actor_name, remarks, created_at
               FROM vendors.order_status_history
              WHERE order_id = $1
                AND ($2::boolean IS NOT TRUE OR to_status <> ALL($3::text[]))
              ORDER BY created_at ASC, id ASC`,
            [id, !!vendorId, INTERNAL_STATUSES],
        );
        return r.rows.map(statusRow);
    };
    if (vendorId || !actor) return historyOnly();
    try {
        const { rows } = await pool.query(
            `SELECT 'status'::text AS source, 0 AS source_rank, h.id::bigint AS id,
                    h.from_status::text AS from_status, h.to_status::text AS to_status, NULL::text AS event_type,
                    h.actor_type::text AS actor_type, h.actor_id, h.actor_name::text AS actor_name,
                    h.remarks, h.created_at, NULL::jsonb AS after_state
               FROM vendors.order_status_history h
              WHERE h.order_id = $1
             UNION ALL
             SELECT 'audit'::text, 1, e.id, NULL::text, NULL::text, e.event_type,
                    e.actor_type, e.actor_id, COALESCE(a.full_name, emp.full_name, va.vendor_name)::text,
                    e.reason, e.created_at, e.after_state
               FROM audit.stock_order_events e
          LEFT JOIN identity.admins a ON e.actor_type = 'admin' AND a.id = e.actor_id
          LEFT JOIN hr.employees emp ON e.actor_type = 'employee' AND emp.id = e.actor_id
          LEFT JOIN vendors.accounts va ON e.actor_type = 'vendor' AND va.id = e.actor_id
              WHERE e.order_id = $1 AND e.event_type = ANY($2::text[])
              ORDER BY created_at ASC, source_rank ASC, id ASC`,
            [id, Object.keys(TIMELINE_AUDIT_EVENTS)],
        );
        return rows.map((row) => (row.source === 'status' ? statusRow(row) : {
            id: `audit-${row.id}`,
            source: 'audit',
            event_type: row.event_type,
            event_label: TIMELINE_AUDIT_EVENTS[row.event_type] || row.event_type,
            from_status: null,
            to_status: null,
            from_status_display: null,
            to_status_display: TIMELINE_AUDIT_EVENTS[row.event_type] || row.event_type,
            actor_type: row.actor_type,
            actor_id: row.actor_id,
            actor_name: row.actor_name,
            remarks: auditRemarks(row),
            created_at: row.created_at,
        }));
    } catch (error) {
        if (!RECEIPT_SCHEMA_ERRORS.has(error?.code)) throw error;
        return historyOnly();
    }
};

/* ─── AGEING (RCPT-06) ─────────────────────────────────────────────────
   GET /api/vendors/orders/ageing?group_by=vendor|branch. One grouped query:
   every stage row gets an IST day age from its own basis timestamp, a bucket
   and an overdue flag (owner SLAs in ORDER_AGEING_SLA_DAYS), then GROUPING
   SETS give exact distinct counts per cell, per group-stage, per stage-bucket
   and per stage. Same appendBranchScope as the list, so each cell's drill
   ({...stage.drill, ...bucket.drill, ...group.filter}) returns exactly its
   order count, including the 'undated' column (age_undated=true), and
   {...stage.overdue_drill, ...group.filter} returns exactly its overdue
   count. Receipt stages count orders with such a receipt; their pcs are
   received pieces, and `entries` counts the receipts. */

const AGEING_GROUPS = Object.freeze(['vendor', 'branch']);
/* view=open_pieces: the Order Exceptions card "Open pieces by vendor and age"
   (owner answer to D-Order-exceptions-VendorO-3, 19-Sep). Omitted = the
   per-stage grid above. */
export const AGEING_VIEWS = Object.freeze(['open_pieces']);
const istCalendarDay = (value) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(value);

export const normalizeAgeingFilters = (query = {}) => {
    const groupBy = String(query.group_by ?? '').trim() || 'vendor';
    if (!AGEING_GROUPS.includes(groupBy)) throw listInputFailure('AGEING_GROUP_INVALID', 'Group ageing by vendor or branch.', { allowed: [...AGEING_GROUPS] });
    const view = String(query.view ?? '').trim();
    if (view && !AGEING_VIEWS.includes(view)) throw listInputFailure('AGEING_VIEW_INVALID', 'Choose a known ageing view.', { allowed: [...AGEING_VIEWS] });
    if (view === 'open_pieces') {
        /* The exceptions page filters several showrooms at once (csv). */
        return {
            groupBy,
            view,
            vendorId: optionalPositiveId(query.vendor_id, 'Vendor'),
            branchIds: csvValues(query.branch_id).map((value) => optionalPositiveId(value, 'Branch')),
        };
    }
    return {
        groupBy,
        vendorId: optionalPositiveId(query.vendor_id, 'Vendor'),
        branchId: optionalPositiveId(query.branch_id, 'Branch'),
    };
};

/* ─── OPEN PIECES BY VENDOR AND AGE (owner answer, 19-Sep) ─────────────
   One age rule for every open state: whole IST days since the order was SENT
   to the vendor (o.sent_at). Open pieces are a committed line's outstanding
   pieces (committed − cancelled − reflected), so a piece stays open through
   every order and receipt state — sent, confirmed, dispatched, completed,
   received, verified and awaiting stock proof — until it is reflected in
   stock. Every order state that holds a commitment counts
   (INCOMING_COMMITMENT_ORDER_STATUSES, the same states capacity treats as
   incoming), including pending_approval: that order has never been sent, so
   it has no sent date and, like any line whose order has no sent date, goes
   to 'undated' (No date recorded), never into a day bucket. Lines
   without a commitment have no known open pieces and are not counted here:
   an old one is in the exception queue, and a What Is Sold or warehouse
   order holds none by design (owner rules 1-Oct and 4-Oct-2026; its order
   still shows in the stage grid and the overdue views). One grouped statement with GROUPING SETS
   gives each vendor-bucket cell, each vendor total, each bucket total and the
   grand total, so the client never adds ages or stages together. */
export const OPEN_PIECES_BUCKETS = Object.freeze([
    Object.freeze({ key: '0-7', min: 0, max: 7, label: '0–7 days' }),
    Object.freeze({ key: '8-15', min: 8, max: 15, label: '8–15 days' }),
    Object.freeze({ key: '16-30', min: 16, max: 30, label: '16–30 days' }),
    Object.freeze({ key: '31+', min: 31, max: null, label: 'Over 30 days' }),
]);
const OPEN_PIECES_BUCKET_KEYS = Object.freeze([...OPEN_PIECES_BUCKETS.map((bucket) => bucket.key), 'undated']);

const openPiecesAgeing = async ({ groupBy, vendorId, branchIds, actor, now }) => {
    const params = [];
    const bind = (value) => { params.push(value); return `$${params.length}`; };
    const where = [`o.status = ANY(${sqlTextList(INCOMING_COMMITMENT_ORDER_STATUSES)})`];
    if (vendorId) where.push(`o.vendor_id = ${bind(vendorId)}`);
    if (branchIds.length) where.push(`o.branch_id = ANY(${bind(branchIds)}::int[])`);
    const scope = appendBranchScope({ actor, params }).replace(/^AND\s+/, '');
    if (scope) where.push(scope);
    const age = istAgeSql(bind(now.toISOString()), 'ol.sent_at');
    const bucketCases = OPEN_PIECES_BUCKETS.map((bucket) => (bucket.max == null
        ? `ELSE '${bucket.key}'`
        : `WHEN ${age} <= ${Number(bucket.max)} THEN '${bucket.key}'`)).join(' ');
    const groupColumn = groupBy === 'branch' ? 'ol.branch_id' : 'ol.vendor_id';
    const sql = `WITH open_lines AS (
            SELECT o.id AS order_id, o.vendor_id, o.branch_id, o.sent_at,
                   (c.committed_pcs - c.cancelled_pcs - c.reflected_pcs)::int AS pcs
              FROM vendors.orders o
              JOIN inventory.order_commitments c ON c.order_id = o.id
             WHERE ${where.join(' AND ')}
               AND c.committed_pcs - c.cancelled_pcs - c.reflected_pcs > 0
        ), aged AS (
            SELECT ${groupColumn} AS group_id, ol.order_id, ol.pcs,
                   CASE WHEN ol.sent_at IS NULL THEN 'undated' ${bucketCases} END AS bucket
              FROM open_lines ol
        )
        SELECT a.group_id, a.bucket,
               GROUPING(a.group_id)::int AS all_groups, GROUPING(a.bucket)::int AS all_buckets,
               COALESCE(SUM(a.pcs), 0)::int AS pcs, COUNT(*)::int AS lines, COUNT(DISTINCT a.order_id)::int AS orders
          FROM aged a
         GROUP BY GROUPING SETS ((a.group_id, a.bucket), (a.group_id), (a.bucket), ())`;
    let rows;
    try {
        rows = (await pool.query(sql, params)).rows;
    } catch (error) {
        if (RECEIPT_SCHEMA_ERRORS.has(error?.code)) {
            throw capacityFailure('ORDER_AGEING_NOT_CONFIGURED', 'Open pieces by age need the approved capacity migration.');
        }
        throw error;
    }

    /* A cell with no open lines is a real zero: every committed line in scope
       was read, and none is open there. */
    const emptyCell = () => ({ pcs: 0, lines: 0, orders: 0 });
    const blank = () => ({ buckets: Object.fromEntries(OPEN_PIECES_BUCKET_KEYS.map((key) => [key, emptyCell()])), total: emptyCell() });
    const cellOf = (row) => ({ pcs: Number(row.pcs) || 0, lines: Number(row.lines) || 0, orders: Number(row.orders) || 0 });
    const groups = new Map();
    const groupFor = (groupId) => {
        const key = groupId == null ? 'none' : String(groupId);
        if (!groups.has(key)) groups.set(key, { id: groupId == null ? null : Number(groupId), ...blank() });
        return groups.get(key);
    };
    const totals = blank();
    for (const row of rows) {
        const target = row.all_groups ? totals : groupFor(row.group_id);
        if (row.all_buckets) target.total = cellOf(row);
        else if (OPEN_PIECES_BUCKET_KEYS.includes(row.bucket)) target.buckets[row.bucket] = cellOf(row);
    }

    const ids = [...groups.values()].map((group) => group.id).filter((groupId) => groupId != null);
    let labelled;
    if (groupBy === 'branch') {
        /* HISTORICAL lookup: names every showroom holding open pieces,
           including a deactivated one (no is_active filter). */
        const named = ids.length
            ? await pool.query('SELECT id, code, name, is_active FROM core.branches WHERE id = ANY($1::int[])', [ids])
            : { rows: [] };
        const byId = new Map(named.rows.map((branch) => [Number(branch.id), branch]));
        labelled = [...groups.values()].map((group) => {
            const branch = group.id == null ? null : byId.get(group.id);
            return {
                id: group.id,
                code: branch?.code ?? null,
                name: group.id == null ? 'No showroom recorded' : (branch?.name ?? null),
                active: group.id == null ? null : branch?.is_active === true,
                filter: group.id == null ? null : { branch_id: group.id },
                buckets: group.buckets,
                total: group.total,
            };
        });
    } else {
        const named = ids.length
            ? await pool.query('SELECT id, vendor_name FROM vendors.accounts WHERE id = ANY($1::int[])', [ids])
            : { rows: [] };
        const byId = new Map(named.rows.map((vendorRow) => [Number(vendorRow.id), vendorRow]));
        labelled = [...groups.values()].map((group) => ({
            id: group.id,
            name: group.id == null ? null : (byId.get(group.id)?.vendor_name ?? null),
            filter: group.id == null ? null : { vendor_id: group.id },
            buckets: group.buckets,
            total: group.total,
        }));
    }
    /* Most open pieces first; ties by name, then id. */
    labelled.sort((left, right) => (right.total.pcs - left.total.pcs)
        || String(left.name ?? '').localeCompare(String(right.name ?? ''))
        || ((left.id ?? Number.MAX_SAFE_INTEGER) - (right.id ?? Number.MAX_SAFE_INTEGER)));

    return {
        view: 'open_pieces',
        group_by: groupBy,
        as_of: now.toISOString(),
        as_of_date_ist: istCalendarDay(now),
        age_basis: 'sent_at',
        order_statuses: [...INCOMING_COMMITMENT_ORDER_STATUSES],
        pcs_basis: 'outstanding_committed',
        buckets: [
            ...OPEN_PIECES_BUCKETS.map((bucket) => ({ ...bucket })),
            { key: 'undated', min: null, max: null, label: 'No date recorded' },
        ],
        filters: { vendor_id: vendorId, branch_ids: [...branchIds] },
        scope: orderScopeLabel(actor),
        groups: labelled,
        totals,
    };
};

export const ordersAgeing = async ({ groupBy = 'vendor', vendorId = null, branchId = null, branchIds = null, view = null, actor = null, now = new Date() } = {}) => {
    if (!actor) throw fail(403, 'Staff access is required.');
    if (!AGEING_GROUPS.includes(groupBy)) throw listInputFailure('AGEING_GROUP_INVALID', 'Group ageing by vendor or branch.', { allowed: [...AGEING_GROUPS] });
    if (view != null && view !== '' && !AGEING_VIEWS.includes(view)) {
        throw listInputFailure('AGEING_VIEW_INVALID', 'Choose a known ageing view.', { allowed: [...AGEING_VIEWS] });
    }
    if (view === 'open_pieces') {
        const ids = Array.isArray(branchIds) ? branchIds : (branchId ? [branchId] : []);
        return openPiecesAgeing({ groupBy, vendorId, branchIds: ids, actor, now });
    }
    const params = [];
    const bind = (value) => { params.push(value); return `$${params.length}`; };
    const where = [];
    if (vendorId) where.push(`o.vendor_id = ${bind(vendorId)}`);
    if (branchId) where.push(`o.branch_id = ${bind(branchId)}`);
    const scope = appendBranchScope({ actor, params }).replace(/^AND\s+/, '');
    if (scope) where.push(scope);
    const age = istAgeSql(bind(now.toISOString()), 'sr.basis');
    const slaCases = ORDER_AGEING_STAGES.filter((stage) => stage.slaDays != null)
        .map((stage) => `WHEN '${stage.key}' THEN ${Number(stage.slaDays)}`).join(' ');
    const sla = `(CASE sr.stage ${slaCases} ELSE NULL END)`;
    const bucketCases = ORDER_AGEING_BUCKETS.map((bucket) => (bucket.max == null
        ? `ELSE '${bucket.key}'`
        : `WHEN ${age} <= ${Number(bucket.max)} THEN '${bucket.key}'`)).join(' ');
    const orderStage = (key, column) => `SELECT s.id AS order_id, s.vendor_id, s.branch_id, '${key}'::text AS stage, s.${column} AS basis,
                   k.outstanding_pcs AS pcs, (k.order_id IS NULL) AS without_commitment
              FROM scoped s LEFT JOIN k ON k.order_id = s.id
             WHERE s.status = '${key}'`;
    const ageingSql = (withDispatch) => `WITH scoped AS (
            SELECT o.id, o.vendor_id, o.branch_id, o.status, o.submitted_at, o.sent_at, o.confirmed_at,
                   ${withDispatch ? 'o.dispatched_at' : 'NULL::timestamptz AS dispatched_at'}, o.completed_at
              FROM vendors.orders o
              ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ), k AS (
            SELECT c.order_id, SUM(c.committed_pcs - c.cancelled_pcs - c.reflected_pcs)::int AS outstanding_pcs
              FROM inventory.order_commitments c
             WHERE c.order_id IN (SELECT id FROM scoped)
             GROUP BY c.order_id
        ), rl AS (
            -- Open pieces only: settled dispositions (returned, written off, retained) no longer wait here.
            SELECT l.receipt_id, SUM(${receiptLineOpenPcsSql('l')})::int AS pcs
              FROM inventory.stock_receipt_lines l
              JOIN inventory.stock_receipts r ON r.id = l.receipt_id
             WHERE r.state IN ('recorded', 'verified') AND r.order_id IN (SELECT id FROM scoped)
             GROUP BY l.receipt_id
        ), stage_rows AS (
            ${orderStage('pending_approval', 'submitted_at')}
            UNION ALL
            ${orderStage('sent_to_vendor', 'sent_at')}
            UNION ALL
            ${orderStage('confirmed_by_vendor', 'confirmed_at')}
            UNION ALL
            ${orderStage('dispatched', 'dispatched_at')}
            UNION ALL
            SELECT s.id, s.vendor_id, s.branch_id, 'completed_unreceived'::text, s.completed_at, k.outstanding_pcs, FALSE
              FROM scoped s JOIN k ON k.order_id = s.id
             WHERE s.status = 'completed' AND k.outstanding_pcs > 0
            UNION ALL
            SELECT s.id, s.vendor_id, s.branch_id, 'receipt_recorded'::text, r.received_at, rl.pcs, FALSE
              FROM scoped s JOIN inventory.stock_receipts r ON r.order_id = s.id
              LEFT JOIN rl ON rl.receipt_id = r.id
             WHERE r.state = 'recorded'
            UNION ALL
            SELECT s.id, s.vendor_id, s.branch_id, 'receipt_verified_awaiting_stock'::text, r.verified_at, rl.pcs, FALSE
              FROM scoped s JOIN inventory.stock_receipts r ON r.order_id = s.id
              LEFT JOIN rl ON rl.receipt_id = r.id
             WHERE r.state = 'verified'
        ), aged AS (
            SELECT ${groupBy === 'branch' ? 'sr.branch_id' : 'sr.vendor_id'} AS group_id, sr.stage, sr.order_id, sr.pcs, sr.without_commitment,
                   CASE WHEN sr.basis IS NULL THEN 'undated' ${bucketCases} END AS bucket,
                   COALESCE(sr.basis IS NOT NULL AND ${sla} IS NOT NULL AND ${age} > ${sla}, FALSE) AS overdue
              FROM stage_rows sr
        )
        SELECT a.group_id, a.stage, a.bucket,
               GROUPING(a.group_id)::int AS all_groups, GROUPING(a.bucket)::int AS all_buckets,
               COUNT(DISTINCT a.order_id)::int AS orders, COUNT(*)::int AS entries, SUM(a.pcs)::int AS pcs,
               COUNT(*) FILTER (WHERE a.without_commitment)::int AS without_commitments,
               COUNT(DISTINCT a.order_id) FILTER (WHERE a.overdue)::int AS overdue
          FROM aged a
         GROUP BY GROUPING SETS ((a.group_id, a.stage, a.bucket), (a.group_id, a.stage), (a.stage, a.bucket), (a.stage))`;
    let rows;
    try {
        rows = (await pool.query(ageingSql(true), params)).rows;
    } catch (error) {
        if (missingDispatchColumn(error)) {
            try {
                rows = (await pool.query(ageingSql(false), params)).rows;
            } catch (retryError) {
                if (RECEIPT_SCHEMA_ERRORS.has(retryError?.code)) {
                    throw capacityFailure('ORDER_AGEING_NOT_CONFIGURED', 'Order ageing needs the approved capacity, receipt and dispatch migrations.');
                }
                throw retryError;
            }
        } else if (RECEIPT_SCHEMA_ERRORS.has(error?.code)) {
            throw capacityFailure('ORDER_AGEING_NOT_CONFIGURED', 'Order ageing needs the approved capacity, receipt and dispatch migrations.');
        } else {
            throw error;
        }
    }

    const bucketKeys = [...ORDER_AGEING_BUCKETS.map((bucket) => bucket.key), 'undated'];
    const emptyCell = () => ({ orders: 0, entries: 0, pcs: 0, without_commitments: 0, overdue: 0 });
    const blankStages = () => Object.fromEntries(ORDER_AGEING_STAGES.map((stage) => [stage.key, {
        buckets: Object.fromEntries(bucketKeys.map((key) => [key, emptyCell()])),
        total: emptyCell(),
    }]));
    const cellOf = (row) => ({
        orders: row.orders, entries: row.entries, pcs: row.pcs ?? null,
        without_commitments: row.without_commitments, overdue: row.overdue,
    });
    const groups = new Map();
    const groupFor = (groupId) => {
        const key = groupId == null ? 'none' : String(groupId);
        if (!groups.has(key)) groups.set(key, { id: groupId == null ? null : Number(groupId), stages: blankStages() });
        return groups.get(key);
    };
    const totals = blankStages();
    for (const row of rows) {
        const stages = row.all_groups ? totals : groupFor(row.group_id).stages;
        const stage = stages[row.stage];
        if (!stage) continue;
        if (row.all_buckets) stage.total = cellOf(row);
        else stage.buckets[row.bucket] = cellOf(row);
    }

    let labelled;
    if (groupBy === 'branch') {
        /* ROSTER read: the ageing grid lists every active showroom in scope, even
           one with no orders. Production core.v_active_branches has no is_active
           filter, so it is applied here. */
        const rosterParams = [];
        const rosterWhere = ['is_active = TRUE'];
        if (!isAdminActor(actor) && !isInventoryActor(actor)) {
            rosterParams.push(branchIdsForActor(actor));
            rosterWhere.push(`id = ANY($${rosterParams.length}::int[])`);
        }
        if (branchId) {
            rosterParams.push(branchId);
            rosterWhere.push(`id = $${rosterParams.length}`);
        }
        const roster = await pool.query(`SELECT id FROM core.v_active_branches WHERE ${rosterWhere.join(' AND ')}`, rosterParams);
        for (const branch of roster.rows) groupFor(branch.id);
        const ids = [...groups.values()].map((group) => group.id).filter((groupId) => groupId != null);
        /* HISTORICAL lookup: names every showroom holding orders, including a
           deactivated one (no is_active filter). */
        const named = ids.length
            ? await pool.query('SELECT id, code, name, is_active FROM core.branches WHERE id = ANY($1::int[])', [ids])
            : { rows: [] };
        const byId = new Map(named.rows.map((branch) => [Number(branch.id), branch]));
        labelled = [...groups.values()].map((group) => {
            const branch = group.id == null ? null : byId.get(group.id);
            return {
                id: group.id,
                code: branch?.code ?? null,
                name: group.id == null ? 'No showroom recorded' : (branch?.name ?? null),
                active: group.id == null ? null : branch?.is_active === true,
                filter: group.id == null ? null : { branch_id: group.id },
                stages: group.stages,
            };
        }).sort((left, right) => (left.id == null) - (right.id == null) || String(left.code ?? '').localeCompare(String(right.code ?? '')));
    } else {
        const ids = [...groups.values()].map((group) => group.id).filter((groupId) => groupId != null);
        const named = ids.length
            ? await pool.query('SELECT id, vendor_name FROM vendors.accounts WHERE id = ANY($1::int[])', [ids])
            : { rows: [] };
        const byId = new Map(named.rows.map((vendor) => [Number(vendor.id), vendor]));
        labelled = [...groups.values()].map((group) => ({
            id: group.id,
            name: byId.get(group.id)?.vendor_name ?? null,
            filter: { vendor_id: group.id },
            stages: group.stages,
        })).sort((left, right) => String(left.name ?? '').localeCompare(String(right.name ?? '')) || left.id - right.id);
    }

    return {
        group_by: groupBy,
        as_of: now.toISOString(),
        as_of_date_ist: istCalendarDay(now),
        sla_days: { ...ORDER_AGEING_SLA_DAYS },
        buckets: [
            ...ORDER_AGEING_BUCKETS.map((bucket) => ({
                ...bucket,
                drill: bucket.max == null ? { age_min: bucket.min } : { age_min: bucket.min, age_max: bucket.max },
            })),
            { key: 'undated', min: null, max: null, drill: { age_undated: 'true' } },
        ],
        stages: ORDER_AGEING_STAGES.map((stage) => ({
            key: stage.key,
            label: stage.label,
            age_basis: stage.ageBasis,
            sla_days: stage.slaDays,
            counts: stage.key.startsWith('receipt_') ? 'orders_with_receipts' : 'orders',
            pcs_basis: stage.key.startsWith('receipt_') ? 'received' : 'outstanding',
            drill: { ...stage.drill, age_basis: stage.ageBasis },
            overdue_drill: stage.slaDays == null ? null : { ...stage.drill, age_basis: stage.ageBasis, age_min: Number(stage.slaDays) + 1 },
        })),
        filters: { vendor_id: vendorId, branch_id: branchId },
        scope: orderScopeLabel(actor),
        groups: labelled,
        totals: { stages: totals },
    };
};

/* ─── RECEIPT REGISTER EXPORT (RCPT-23) ────────────────────────────────── */

const RECEIPT_REGISTER_HEADERS = Object.freeze([
    'Receipt Reference', 'Order No', 'Order Branch', 'Receiving Branch', 'Vendor', 'Received (IST)', 'Recorded By',
    'State', 'Exception Code', 'Exception', 'Verified By', 'Verified (IST)',
    'Received PCS', 'Reflected PCS', 'Items Outside Reviewed Scopes', 'Stock Source Reference', 'Latest Stock Snapshot Date',
    /* U196: how a resolved exception settled its pieces, and the reversal choice. */
    'Accepted PCS', 'Returned PCS', 'Returned PCS (Replacement Expected)', 'Written Off PCS', 'Kept Unassigned PCS',
    'Reversal Obligation', 'Reversal Cancelled PCS',
]);

/* The reversal choice in the words the receipt panel uses (stockReceipt.service.js normalizeReversal). */
const RECEIPT_REVERSAL_OBLIGATION_LABELS = Object.freeze({
    restore: 'Owed again',
    cancel: 'Cancelled from the order',
});

/* Line dispositions (W10-01, owner decision OQ-10) and the reversal choice for
   the receipts listReceiptRegister returned (U196). One grouped read keyed by
   those receipt ids, never a per-row LATERAL. A resolution names a
   disposition for every line at once, so a receipt with no resolved line has
   NULL figures (its pieces follow the receipt state), never zeros. Kept
   unassigned is what resolveReceipt reports as retained_unassigned_pcs: the
   excess of an accepted line plus every piece kept as unassigned stock. */
/* CLEANUP-R3-G1-FU1 (U196): the disposition and reversal figures used to be
   read here, in a second query after listReceiptRegister had closed its
   snapshot, and any receipt whose updated_at had moved in between was blanked
   out. They now come from the register read itself, inside that snapshot, so
   there is nothing left to compare instants against — see
   RECEIPT_DISPOSITION_JOIN in stockReceipt.service.js. */
const dispositionCell = (value) => (value == null ? null : Number(value));

/** GET /api/vendors/orders/receipts/export.xlsx — approvers only. */
export const exportReceiptRegisterXlsx = async (query, actor, { now = new Date(), limit = EXPORT_ROW_LIMIT } = {}) => {
    if (!ORDER_APPROVER_ROLES.includes(actor?.role)) {
        throw capacityFailure('RECEIPT_REGISTER_PERMISSION_REQUIRED', 'Only inventory or admin users can export the receipt register.', {}, 403);
    }
    const filters = normalizeReceiptRegisterFilters(query);
    const found = await listReceiptRegister(filters, actor, { limit: limit + 1 });
    if (found.length > limit) throw exportTooLarge(limit, 'receipts');
    /* False only on a database without the U196 disposition columns; the rows
       then carry none of them and every cell below is null, never 0. */
    const dispositionsAvailable = found[RECEIPT_REGISTER_DISPOSITIONS_AVAILABLE] !== false;
    const rows = found.map((row) => [
        row.source_reference, row.order_no, row.order_branch_code, row.receiving_branch_code, row.vendor_name,
        formatIstDateTime(row.received_at), row.recorded_by_name,
        RECEIPT_STATE_LABELS[row.state] || row.state, row.exception_code, row.exception_code ? (RECEIPT_REASON_LABELS[row.exception_code] || '') : '',
        row.verified_by_name, formatIstDateTime(row.verified_at),
        row.received_pcs, row.reflected_pcs, row.unmapped_lines, row.stock_source_references,
        row.latest_snapshot_date ? calendarDay(row.latest_snapshot_date) : '',
        dispositionCell(row.accepted_pcs), dispositionCell(row.returned_pcs), dispositionCell(row.replacement_expected_pcs),
        dispositionCell(row.written_off_pcs), dispositionCell(row.kept_unassigned_pcs),
        row.reversal_obligation ? (RECEIPT_REVERSAL_OBLIGATION_LABELS[row.reversal_obligation] || row.reversal_obligation) : null,
        dispositionCell(row.reversal_cancelled_pcs),
    ]);
    return buildReportWorkbook({
        sheetName: 'Receipts',
        headers: RECEIPT_REGISTER_HEADERS,
        rows,
        filenameStem: 'receipt-register',
        generatedAt: now,
        meta: {
            title: 'Receipt register',
            scopeLabel: 'All showrooms (inventory and admin)',
            dateBasis: filters.dateFrom || filters.dateTo
                ? `Received date (IST), ${filters.dateFrom || 'any'} to ${filters.dateTo || 'any'}`
                : 'Received date (IST), all dates',
            asOf: now,
            filters: [
                ['State', filters.states.length ? filters.states.map((state) => RECEIPT_STATE_LABELS[state] || state).join(', ') : 'All'],
                ['Order showroom ID', filters.branchId == null ? 'All' : exportId(filters.branchId)],
                ['Vendor ID', filters.vendorId == null ? 'All' : exportId(filters.vendorId)],
                ['Received from (IST)', filters.dateFrom || 'Any'],
                ['Received to (IST)', filters.dateTo || 'Any'],
                ['Search', filters.q || 'All'],
            ],
            coverage: [
                'Reflected pieces and stock source references come from reflected reconciliations only; reversed reconciliations are not counted.',
                dispositionsAvailable
                    ? 'Accepted, returned, written-off and kept-unassigned pieces are filled only for a receipt whose exception was resolved line by line; blank means its pieces follow the receipt state. Returned PCS (Replacement Expected) is the part of the returned pieces the vendor is to replace. Kept unassigned includes the excess of a partly accepted line. They are read in the same snapshot as the rest of the row, so they always describe the same instant.'
                    : 'This database has no receipt disposition columns yet (apply the approved receipt migration), so the disposition and reversal columns are blank.',
                'Reversal obligation and reversal cancelled pieces are filled only for a reversed receipt that recorded its choice; blank means not reversed, or reversed before the choice was recorded.',
            ],
            details: [
                ['Rows', rows.length],
            ],
        },
    });
};

export { STATUS_DISPLAY };
