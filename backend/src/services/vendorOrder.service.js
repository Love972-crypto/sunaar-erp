/* ───────────────────────────────────────────────────────────────────────
   Vendor order service — cart creation, send to vendor, vendor
   confirm/reject, manager cancel/complete.

   Status flow (single source of truth in DB CHECK constraint):
     draft_cart → sent_to_vendor → confirmed_by_vendor → completed
                                ↘ rejected_by_vendor
     draft_cart → cancelled_by_manager
     sent_to_vendor → cancelled_by_manager

   Every status transition writes a row to vendors.order_status_history
   for the timeline view (Phase 7).
   ─────────────────────────────────────────────────────────────────── */

import * as XLSX from 'xlsx';
import { pool } from '../config/db.js';
import { uploadUrlFor } from '../utils/imagePipeline.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import { broadcastEvent } from '../realtime/eventBus.js';
import { CATEGORY_DISPLAY, buildOrderSummary } from './vendorOrderSummary.service.js';
import { rosterFor } from './branchRoster.service.js';
import {
    assertNormOrderCapacity, evaluateNormOrderCapacity, lockNormOrderCapacity,
    RECEIPT_ENFORCED_FROM,
} from './normOrderCapacity.service.js';

/* Wrap broadcastEvent so SSE plumbing failures (rare) never bubble up
   and abort an API call that has already committed. The event is a
   best-effort signal — if it drops we still rely on the next refetch /
   refresh tick to heal client state. */
const safeBroadcast = (channels, event) => {
    try {
        broadcastEvent(channels, event);
        return true;
    } catch (err) {
        console.warn('[vendorOrder] broadcast failed:', err?.message || err);
        return false;
    }
};

/* Build a compact, stable payload for every order.* event. Lives at
   module scope so we keep one shape across all transitions and the
   frontend can read fields without optional chaining at every step. */
const buildOrderEventPayload = (row) => ({
    order_id:    row.id,
    vendor_id:   row.vendor_id,
    vendor_name: row.vendor_name || null,
    order_no:    row.order_no || null,
    status:      row.status || null,
    /* staff:orders is NOT branch-scoped — every showroom user on the channel
       receives every showroom's events. The client drops what is not its own
       branch, which it can only do if the branch travels with the event. */
    branch_id:   row.branch_id ?? null,
    branch_code: row.branch_code || null,
    created_by_name: row.created_by_name || null,
    ts:          new Date().toISOString(),
});

/* Cheap async existsSync alternative — checks if a relative upload path
   actually has a file behind it. Used to heal stale snapshot photos
   when the underlying file got deleted but the DB row still references
   it. */
const STATUS_DISPLAY = {
    draft_cart:           'Draft Cart',
    pending_approval:     'Pending Approval',
    sent_to_vendor:       'Sent to Vendor',
    confirmed_by_vendor:  'Confirmed',
    rejected_by_vendor:   'Rejected by Vendor',
    rejected_by_approver: 'Rejected',
    cancelled_by_manager: 'Cancelled',
    completed:            'Completed',
};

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

/* Showroom roles raise orders; approver roles sign them off. Deliberately
   disjoint — an approver never has an order of their own stuck in the queue,
   which is why self-approval cannot happen and needs no separate guard. */
const APPROVAL_ROLES  = new Set(['super_admin', 'admin', 'inventory']);
const SUBMITTER_ROLES = new Set(['manager', 'branch_manager', 'floor_manager']);
const ITEM_REMOVAL_STATUSES = new Set(['draft_cart', 'pending_approval', 'sent_to_vendor']);

const canRemoveOrderItems = (order, actor) => APPROVAL_ROLES.has(actor?.role)
    && order?.order_type === 'catalog' && ITEM_REMOVAL_STATUSES.has(order?.status);

/* Keyed on the actor who SENDS, not who created: an admin pushing a
   showroom's draft along is an implicit approval, and a showroom user can
   never reach another branch's draft (assertOrderBranchAccess). */
const requiresApproval = (actor) => SUBMITTER_ROLES.has(actor?.role);

const assertCanApprove = (actor) => {
    if (!APPROVAL_ROLES.has(actor?.role))
        throw fail(403, 'Only inventory or admin users can action order approvals.');
};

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

    if (isAdminActor(actor)) {
        if (!hasRequested || !Number.isInteger(requested)) throw fail(422, 'Select a branch for this order.');
        return requested;
    }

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

const normalizeCartLines = ({ items, productIds }) => {
    const input = Array.isArray(items) && items.length ? items
        : Array.isArray(productIds) ? productIds.map((product_id) => ({ product_id, quantity: 1 })) : [];
    if (!input.length) throw fail(422, 'At least one product is required.');
    if (input.length > 500) throw fail(422, 'A maximum of 500 products is allowed per cart.');
    const quantities = new Map();
    for (const item of input) {
        const id = Number(item?.product_id);
        const quantity = Number(item?.quantity ?? 1);
        if (!Number.isInteger(id) || id <= 0) throw fail(422, 'Every cart product must have a valid product_id.');
        if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 2_147_483_647) {
            throw fail(422, 'Every order quantity must be a positive whole number.');
        }
        const combined = (quantities.get(id) || 0) + quantity;
        if (combined > 2_147_483_647) throw fail(422, 'Order quantity is too large.');
        quantities.set(id, combined);
    }
    return [...quantities].map(([product_id, quantity]) => ({ product_id, quantity }));
};

const capacityLinesFor = (lines, productById) => lines.map((line) => ({
    ...productById.get(line.product_id),
    product_id: line.product_id,
    quantity: line.quantity,
}));

const assertStoredOrderCapacity = async (client, order) => {
    if (!Number.isInteger(Number(order.branch_id)) || Number(order.branch_id) <= 0) {
        throw fail(409, 'This order has no showroom. Create a new cart with a selected showroom.');
    }
    const { rows } = await client.query(
        `SELECT product_id, quantity,
                snapshot_name AS name, snapshot_master_category AS master_category,
                snapshot_net_weight AS net_weight, snapshot_diamond_carat AS diamond_carat
           FROM vendors.order_items WHERE order_id = $1 ORDER BY id`,
        [order.id],
    );
    if (!rows.length) throw fail(409, 'An empty order cannot be sent.');
    return assertNormOrderCapacity(client, {
        branchId: Number(order.branch_id), lines: rows, excludeOrderId: order.id,
    });
};

/** Read-only preview of the same full-basket limits enforced at admission. */
export const previewCartCapacity = async ({ items, productIds, branchId, actor }) => {
    const orderBranchId = resolveOrderBranchId({ requestedBranchId: branchId, actor });
    const lines = normalizeCartLines({ items, productIds });
    const { rows: products } = await pool.query(
        `SELECT id, name, master_category, net_weight, diamond_carat, stock_pcs, status
           FROM vendors.products WHERE id = ANY($1::int[]) ORDER BY id`,
        [lines.map((line) => line.product_id)],
    );
    if (products.length !== lines.length) throw fail(404, 'One or more products were not found.');
    const productById = new Map(products.map((product) => [Number(product.id), product]));
    const capacity = await evaluateNormOrderCapacity(pool, {
        branchId: orderBranchId, lines: capacityLinesFor(lines, productById),
    });
    const itemsWithStock = capacity.items.map((item) => {
        const product = productById.get(Number(item.product_id));
        const available = product.status === 'approved' ? Number(product.stock_pcs) || 0 : 0;
        const maxQuantity = Math.min(item.maxQuantity, available);
        const allowed = item.allowed && item.requestedQuantity <= maxQuantity;
        return {
            ...item, maxQuantity, vendorStockPcs: available, allowed,
            reasonCode: item.reasonCode || (product.status !== 'approved' ? 'PRODUCT_UNAVAILABLE'
                : item.requestedQuantity > available ? 'VENDOR_STOCK_EXCEEDED' : null),
            reason: item.reason || (product.status !== 'approved' ? 'This product is no longer available.'
                : item.requestedQuantity > available ? `The vendor has only ${available} pcs available.` : null),
        };
    });
    return {
        ...capacity,
        allowed: capacity.allowed && itemsWithStock.every((item) => item.requestedQuantity <= item.maxQuantity),
        items: itemsWithStock,
    };
};

/* ─── MANAGER SIDE ──────────────────────────────────────────────────── */

/**
 * Create a draft cart for a vendor. Accepts either:
 *   { productIds: [1,2,3] }                        — legacy, qty defaults to 1
 *   { items: [{ product_id, quantity }, ...] }     — explicit quantities
 *
 * Same product CAN be ordered repeatedly (no status lock). Each line
 * item's `quantity` is validated against the product's `stock_pcs`.
 */
export const createCartForVendor = async ({ vendorId, productIds, items, branchId, actor, remarks }) => {
    if (!vendorId) throw fail(422, 'vendor_id is required.');
    const orderBranchId = resolveOrderBranchId({ requestedBranchId: branchId, actor });

    const lines = normalizeCartLines({ items, productIds });

    const ids = [...new Set(lines.map((l) => l.product_id))];
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockNormOrderCapacity(client, [orderBranchId]);
        // Serialize against catalogue deletion/withdrawal before reading snapshots.
        const products = await client.query(
            `SELECT p.*, (SELECT file_path FROM vendors.product_photos
                           WHERE product_id = p.id ORDER BY sort_order, id LIMIT 1) AS primary_photo
               FROM vendors.products p
              WHERE p.id = ANY($1::int[]) ORDER BY p.id FOR UPDATE OF p`,
            [ids],
        );
        if (products.rows.length !== ids.length)
            throw fail(404, 'One or more products were not found.');
        const productById = new Map(products.rows.map((p) => [p.id, p]));

        for (const line of lines) {
            const p = productById.get(line.product_id);
            if (p.vendor_id !== Number(vendorId))
                throw fail(422, `Product "${p.name}" does not belong to this vendor.`);
            if (p.status !== 'approved')
                throw fail(409, `Product "${p.name}" is "${p.status}" — only available products can be ordered.`);
            const stock = Number(p.stock_pcs || 0);
            if (line.quantity > stock)
                throw fail(409, `Product "${p.name}" has only ${stock} pcs in stock — you asked for ${line.quantity}.`);
        }
        await assertNormOrderCapacity(client, {
            branchId: orderBranchId, lines: capacityLinesFor(lines, productById),
        });
        const orderNo = await nextOrderNo(client);
        const orderInsert = await client.query(
            `INSERT INTO vendors.orders
                 (order_no, vendor_id, branch_id, status, manager_remarks,
                  created_by_type, created_by_id)
             VALUES ($1, $2, $3, 'draft_cart', $4, $5, $6)
          RETURNING *`,
            [
                orderNo, vendorId, orderBranchId,
                remarks || null, actor?.account_type || null, actor?.sub || null,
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
        stock_receipt_evidence: _stockReceiptEvidence,
        ...safeOrder
    } = order;
    return safeOrder;
};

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

/**
 * Insert and mark a What Is Sold replacement order as sent inside an
 * existing transaction. The caller owns BEGIN / COMMIT / ROLLBACK and must
 * call notifyReplacementOrderSent only after COMMIT succeeds.
 *
 * Replacement lines deliberately have product_id = NULL: they snapshot the
 * sold piece's product/specification and vendor product code without
 * pretending an approved portal-catalog product exists.
 */
export const createAndSendReplacementOrderTx = async (client, {
    vendorId,
    branchId,
    lines,
    actor,
    vendorInstructions,
    sourceBatchId,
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
    await lockNormOrderCapacity(client, [resolvedBranchId]);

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

    await assertNormOrderCapacity(client, {
        branchId: resolvedBranchId,
        lines: normalizedLines.map((line) => ({
            name: line.productName, master_category: line.category,
            net_weight: line.netWeight, diamond_carat: line.diamondCarat,
            quantity: line.quantity,
        })),
    });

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
    );
};

export const sendOrderToVendor = async (id, { actor, remarks }) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockNormOrderCapacity(client, []);
        const cur = await client.query(`SELECT * FROM vendors.orders WHERE id = $1 FOR UPDATE`, [id]);
        if (!cur.rowCount) throw fail(404, 'Order not found.');
        const row = cur.rows[0];
        assertOrderBranchAccess(row, actor);
        if (row.status !== 'draft_cart')
            throw fail(409, `Cannot send: order is "${STATUS_DISPLAY[row.status]}".`);

        /* Showroom staff submit for approval; approvers go straight out —
           they ARE the approval, so routing their own order into the queue
           would just make them approve themselves. */
        await assertStoredOrderCapacity(client, row);
        const needsApproval = requiresApproval(actor);
        const nextStatus = needsApproval ? 'pending_approval' : 'sent_to_vendor';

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
            [remarks || null, id, nextStatus],
        );

        /* Products stay 'approved' even when in active orders — same
         * jewellery design can be ordered multiple times. Order tracking
         * happens at the order_items level, not on product status. */

        await insertHistory(client, {
            orderId: id, fromStatus: row.status, toStatus: nextStatus, actor,
            remarks: remarks || (needsApproval ? 'Submitted for approval.' : null),
        });
        await client.query('COMMIT');
        const fresh = await getOrder(id, { actor });

        if (needsApproval) {
            /* staff:orders ONLY. Telling the vendor about an order nobody has
               approved is precisely what this feature exists to prevent. */
            safeBroadcast(['staff:orders'],
                { type: 'order.pending_approval', payload: buildOrderEventPayload(fresh) });
        } else {
            safeBroadcast(
                [`vendor:${fresh.vendor_id}`, 'staff:orders'],
                { type: 'order.sent_to_vendor', payload: buildOrderEventPayload(fresh) },
            );
        }
        return fresh;
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally { client.release(); }
};

/**
 * Catalog drift between submit and approve: a product can be un-approved,
 * deleted or drop below the requested stock while the order waits.
 *
 * Read-only on purpose. sendOrderToVendor does no re-validation either, so
 * hard-blocking here would make the approver STRICTER than an admin doing a
 * direct send — and because rejection is terminal, a block would strand the
 * order with no way back. Show the approver the facts and let them decide.
 * Replacement lines carry product_id = NULL and are skipped.
 */
export const orderItemWarnings = async (orderId) => {
    const { rows } = await pool.query(
        `SELECT oi.product_id, oi.quantity AS requested, oi.snapshot_name AS name,
                p.status AS current_status, p.stock_pcs
           FROM vendors.order_items oi
           JOIN vendors.products p ON p.id = oi.product_id
          WHERE oi.order_id = $1
            AND (p.status <> 'approved' OR p.stock_pcs < oi.quantity)
          ORDER BY oi.id`,
        [orderId],
    );
    return rows.map((r) => ({
        ...r,
        issue: r.current_status !== 'approved' ? 'not_approved' : 'insufficient_stock',
    }));
};

/**
 * Approver signs off a showroom order — it goes to the vendor exactly as a
 * direct send would, and the vendor's existing order.sent_to_vendor listener
 * needs no change.
 */
export const approveOrder = async (id, { actor, remarks } = {}) => {
    assertCanApprove(actor);
    const note = remarks == null || String(remarks).trim() === ''
        ? null : validateReason(remarks, 'Approval note');

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockNormOrderCapacity(client, []);
        const cur = await client.query(`SELECT * FROM vendors.orders WHERE id = $1 FOR UPDATE`, [id]);
        if (!cur.rowCount) throw fail(404, 'Order not found.');
        const row = cur.rows[0];
        assertOrderBranchAccess(row, actor);
        if (row.status !== 'pending_approval')
            throw fail(409, `Cannot approve: order is "${STATUS_DISPLAY[row.status]}".`);

        /* FOR UPDATE already serialises two approvers; repeating the status
           predicate here keeps that guarantee if anyone later refactors the
           lock away. The rowCount check is what turns it into an error. */
        await assertStoredOrderCapacity(client, row);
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
        );
        safeBroadcast(['staff:orders'],
            { type: 'order.approved', payload: buildOrderEventPayload(fresh) });
        return fresh;
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally { client.release(); }
};

/** Approver refuses the order. TERMINAL — the showroom raises a fresh one. */
export const rejectOrder = async (id, { reason, actor } = {}) => {
    assertCanApprove(actor);
    const cleanReason = validateReason(reason, 'Rejection reason');

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const cur = await client.query(`SELECT * FROM vendors.orders WHERE id = $1 FOR UPDATE`, [id]);
        if (!cur.rowCount) throw fail(404, 'Order not found.');
        const row = cur.rows[0];
        assertOrderBranchAccess(row, actor);
        if (row.status !== 'pending_approval')
            throw fail(409, `Cannot reject: order is "${STATUS_DISPLAY[row.status]}".`);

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
        });
        return fresh;
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally { client.release(); }
};

export const cancelOrder = async (id, { actor, remarks }) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const cur = await client.query(`SELECT * FROM vendors.orders WHERE id = $1 FOR UPDATE`, [id]);
        if (!cur.rowCount) throw fail(404, 'Order not found.');
        const row = cur.rows[0];
        assertOrderBranchAccess(row, actor);
        /* pending_approval included so a showroom user can withdraw their own
           request instead of leaving a zombie in the approver's queue. This is
           a withdrawal, not a rejection — the two stay separate statuses. */
        if (!['draft_cart', 'pending_approval', 'sent_to_vendor'].includes(row.status))
            throw fail(409, `Cannot cancel: order is "${STATUS_DISPLAY[row.status]}".`);

        await client.query(
            `UPDATE vendors.orders SET
                 status = 'cancelled_by_manager',
                 cancelled_at = NOW(),
                 manager_remarks = COALESCE($1, manager_remarks),
                 updated_at = NOW()
              WHERE id = $2`,
            [remarks || null, id],
        );
        /* No product status flip needed — products stay 'approved'. */

        await insertHistory(client, {
            orderId: id, fromStatus: row.status, toStatus: 'cancelled_by_manager', actor, remarks,
        });
        await client.query('COMMIT');
        const fresh = await getOrder(id, { actor });
        /* Only tell the vendor if they were ever told about it in the first
           place. A withdrawn draft_cart / pending_approval order was never
           sent, so a cancellation toast would name an order the vendor cannot
           open — the same floor listOrders applies. */
        safeBroadcast(
            fresh.sent_at ? [`vendor:${fresh.vendor_id}`, 'staff:orders'] : ['staff:orders'],
            { type: 'order.cancelled_by_manager', payload: buildOrderEventPayload(fresh) },
        );
        return fresh;
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally { client.release(); }
};

const REMOVAL_AUDIT_MARKER = '\n\n[order-items-removed:v1]\n';

/* The existing remarks column retains the lossless archive. Only validated
 * events written by this feature receive a readable timeline projection. */
const removalHistoryForDisplay = (remarks) => {
    if (typeof remarks !== 'string' || !/^Removed \d+ item\(s\), \d+ pcs\./.test(remarks)) return null;
    const markerAt = remarks.lastIndexOf(REMOVAL_AUDIT_MARKER);
    if (markerAt < 0) return null;
    try {
        const archive = JSON.parse(remarks.slice(markerAt + REMOVAL_AUDIT_MARKER.length));
        if (archive?.version !== 1 || !Array.isArray(archive.items) || !archive.items.length
            || archive.items.some((item) => !Number.isInteger(item?.id) || item.id <= 0
                || typeof item.snapshot_name !== 'string' || !Number.isInteger(item.quantity) || item.quantity <= 0)) return null;
        return { remarks: remarks.slice(0, markerAt), event_type: 'items_removed', event_display: 'Items removed' };
    } catch { return null; }
};

/** Remove whole catalogue lines before the vendor confirms. Parent locking
 * serialises this edit with send/approve/confirm/cancel and another removal.
 * A retry containing an already removed id is a conflict, never another edit.
 * Full snapshots are archived before deletion using the existing audit trail. */
export const removeOrderItems = async (id, { actor, itemIds, reason } = {}) => {
    if (!APPROVAL_ROLES.has(actor?.role))
        throw fail(403, 'Only inventory or admin users can remove order items.');
    if (!Number.isInteger(id) || id <= 0 || id > 2147483647)
        throw fail(400, 'Invalid order id.');
    if (!Array.isArray(itemIds) || !itemIds.length
        || itemIds.some((itemId) => !Number.isInteger(itemId) || itemId <= 0 || itemId > 2147483647)
        || new Set(itemIds).size !== itemIds.length)
        throw fail(400, 'item_ids must contain unique positive order item ids.');
    if (typeof reason !== 'string') throw fail(400, 'Removal reason must be text.');
    const note = validateReason(reason, 'Removal reason');
    const client = await pool.connect();
    let committed = false;
    try {
        await client.query('BEGIN');
        const current = await client.query('SELECT * FROM vendors.orders WHERE id = $1 FOR UPDATE', [id]);
        if (!current.rowCount) throw fail(404, 'Order not found.');
        const row = current.rows[0];
        assertOrderBranchAccess(row, actor);
        if (row.order_type !== 'catalog')
            throw fail(409, 'Items can only be removed from catalogue orders.');
        if (!ITEM_REMOVAL_STATUSES.has(row.status))
            throw fail(409, `Cannot remove items: order is "${STATUS_DISPLAY[row.status] || row.status}".`);

        const currentItems = await client.query(
            'SELECT * FROM vendors.order_items WHERE order_id = $1 ORDER BY id FOR UPDATE', [id],
        );
        const selected = new Set(itemIds);
        const removed = currentItems.rows.filter((item) => selected.has(item.id));
        if (removed.length !== itemIds.length)
            throw fail(409, 'One or more items are no longer on this order. Refresh and select them again.');
        const cancel = removed.length === currentItems.rows.length;
        const nextStatus = cancel ? 'cancelled_by_manager' : row.status;
        const pieces = removed.reduce((total, item) => total + itemQuantity(item.quantity), 0);
        const readableItems = removed.map((item) => (
            `${item.snapshot_name} · ${item.snapshot_vendor_tag_id} · ${item.quantity} pcs`
            + ` · Net ${item.snapshot_net_weight ?? '—'} g/pc · Gross ${item.snapshot_gross_weight ?? '—'} g/pc`
            + ` · Diamond ${item.snapshot_diamond_carat ?? '—'} ct/pc`
        )).join('\n\n');
        await insertHistory(client, {
            orderId: id, fromStatus: row.status, toStatus: nextStatus, actor,
            remarks: `Removed ${removed.length} item(s), ${pieces} pcs.${cancel ? ' All items removed; order cancelled.' : ''}`
                + `\nReason: ${note}\n\n${readableItems}`
                + REMOVAL_AUDIT_MARKER + JSON.stringify({ version: 1, items: removed }),
        });
        const deleted = await client.query(
            'DELETE FROM vendors.order_items WHERE order_id = $1 AND id = ANY($2::int[]) RETURNING id',
            [id, itemIds],
        );
        if (deleted.rowCount !== itemIds.length)
            throw fail(409, 'Order items changed. Refresh and try again.');
        await client.query(
            `UPDATE vendors.orders SET status = $2::text,
                 cancelled_at = CASE WHEN $3::boolean THEN NOW() ELSE cancelled_at END,
                 updated_at = NOW()
              WHERE id = $1`,
            [id, nextStatus, cancel],
        );
        // Catalogue availability is unchanged: orders never reserve product stock.
        await client.query('COMMIT');
        committed = true;
        const fresh = await getOrder(id, { actor });
        const channels = row.sent_at ? [`vendor:${row.vendor_id}`, 'staff:orders'] : ['staff:orders'];
        safeBroadcast(channels, {
            type: 'order.items_removed',
            payload: { ...buildOrderEventPayload(fresh || { ...row, status: nextStatus }), removed_item_ids: itemIds, cancelled: cancel },
        });
        if (cancel) safeBroadcast(channels, {
            type: 'order.cancelled_by_manager', payload: buildOrderEventPayload(fresh || { ...row, status: nextStatus }),
        });
        return fresh;
    } catch (err) {
        if (!committed) await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally { client.release(); }
};

export const completeOrder = async (id, { actor, remarks }) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const cur = await client.query(`SELECT * FROM vendors.orders WHERE id = $1 FOR UPDATE`, [id]);
        if (!cur.rowCount) throw fail(404, 'Order not found.');
        const row = cur.rows[0];
        assertOrderBranchAccess(row, actor);
        if (row.status !== 'confirmed_by_vendor')
            throw fail(409, `Cannot complete: order is "${STATUS_DISPLAY[row.status]}".`);

        await client.query(
            `UPDATE vendors.orders SET
                 status = 'completed', completed_at = NOW(), updated_at = NOW()
              WHERE id = $1`,
            [id],
        );
        await insertHistory(client, {
            orderId: id, fromStatus: row.status, toStatus: 'completed', actor, remarks,
        });
        await client.query('COMMIT');
        const fresh = await getOrder(id, { actor });
        safeBroadcast(
            [`vendor:${fresh.vendor_id}`, 'staff:orders'],
            { type: 'order.completed', payload: buildOrderEventPayload(fresh) },
        );
        return fresh;
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally { client.release(); }
};

/* ─── VENDOR SIDE ───────────────────────────────────────────────────── */

export const vendorConfirmOrder = async (id, { actor, remarks }) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const cur = await client.query(`SELECT * FROM vendors.orders WHERE id = $1 FOR UPDATE`, [id]);
        if (!cur.rowCount) throw fail(404, 'Order not found.');
        const row = cur.rows[0];
        if (row.vendor_id !== Number(actor?.sub))
            throw fail(403, 'You can only confirm your own orders.');
        if (row.status !== 'sent_to_vendor')
            throw fail(409, `Cannot confirm: order is "${STATUS_DISPLAY[row.status]}".`);

        await client.query(
            `UPDATE vendors.orders SET
                 status = 'confirmed_by_vendor',
                 confirmed_at = NOW(),
                 vendor_remarks = COALESCE($1, vendor_remarks),
                 updated_at = NOW()
              WHERE id = $2`,
            [remarks || null, id],
        );
        await insertHistory(client, {
            orderId: id, fromStatus: row.status, toStatus: 'confirmed_by_vendor', actor, remarks,
        });
        await client.query('COMMIT');
        const fresh = await getOrder(id, { vendorId: actor?.sub });
        safeBroadcast(
            [`vendor:${fresh.vendor_id}`, 'staff:orders'],
            { type: 'order.confirmed_by_vendor', payload: buildOrderEventPayload(fresh) },
        );
        return fresh;
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally { client.release(); }
};

export const vendorRejectOrder = async (id, { actor, remarks }) => {
    if (!remarks || !String(remarks).trim())
        throw fail(422, 'A reject reason is required.');

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const cur = await client.query(`SELECT * FROM vendors.orders WHERE id = $1 FOR UPDATE`, [id]);
        if (!cur.rowCount) throw fail(404, 'Order not found.');
        const row = cur.rows[0];
        if (row.vendor_id !== Number(actor?.sub))
            throw fail(403, 'You can only reject your own orders.');
        if (row.status !== 'sent_to_vendor')
            throw fail(409, `Cannot reject: order is "${STATUS_DISPLAY[row.status]}".`);

        await client.query(
            `UPDATE vendors.orders SET
                 status = 'rejected_by_vendor',
                 rejected_at = NOW(),
                 vendor_remarks = $1,
                 updated_at = NOW()
              WHERE id = $2`,
            [String(remarks).trim(), id],
        );
        /* No product status flip — products stay 'approved' for re-order. */
        await insertHistory(client, {
            orderId: id, fromStatus: row.status, toStatus: 'rejected_by_vendor', actor, remarks,
        });
        await client.query('COMMIT');
        const fresh = await getOrder(id, { vendorId: actor?.sub });
        safeBroadcast(
            [`vendor:${fresh.vendor_id}`, 'staff:orders'],
            { type: 'order.rejected_by_vendor', payload: buildOrderEventPayload(fresh) },
        );
        return fresh;
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally { client.release(); }
};

/* ─── READ ──────────────────────────────────────────────────────────── */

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
    const o = await pool.query(`
        SELECT o.*, b.code AS branch_code, b.name AS branch_name,
               v.vendor_name, v.contact_person, v.email AS vendor_email, v.mobile AS vendor_mobile,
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
         WHERE ${where} ${branchScope}
         LIMIT 1`, params);
    if (!o.rowCount) return null;
    const items = await pool.query(
        `SELECT id, product_id, quantity,
                snapshot_name, snapshot_vendor_tag_id, snapshot_master_category,
                snapshot_gross_weight, snapshot_net_weight, snapshot_diamond_carat,
                snapshot_primary_photo, added_at,
                NULL::text AS primary_photo_url
           FROM vendors.order_items
          WHERE order_id = $1
          ORDER BY id`,
        [id],
    );

    /* Always prefer the product's current photo via /api/photos/:id (which
       serves bytes from BYTEA). Snapshot file_path strings (captured at
       order time) used to be served from disk, but since the photo
       migration moved everything into the DB and the on-disk files were
       removed, snapshot URLs would 404. We keep snapshot_primary_photo
       in the response for backward compat / debugging, but the URL the
       UI consumes always points at /api/photos/:id when a photo exists. */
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
        const cur = await pool.query(
            `SELECT DISTINCT ON (product_id) product_id, id
               FROM vendors.product_photos
              WHERE product_id = ANY($1::int[])
              ORDER BY product_id, sort_order, id`,
            [photoProductIds],
        );
        for (const row of cur.rows) photoByProduct.set(row.product_id, row.id);
    }

    for (const it of items.rows) {
        const photoId = it.product_id ? photoByProduct.get(it.product_id) : undefined;
        if (photoId) {
            it.primary_photo_url = `/api/photos/${photoId}`;
        } else if (it.snapshot_primary_photo) {
            /* No current photo (product photo got hard-deleted, or this is a
               replacement line) — last resort: the legacy file URL. The
               /api/uploads route still works for legacy rows backfilled into
               BYTEA via file_path. */
            it.primary_photo_url = uploadUrlFor(it.snapshot_primary_photo);
        } else {
            it.primary_photo_url = null;
        }
    }

    const order = {
        ...decorate(o.rows[0], items.rows),
        can_remove_items: items.rows.length > 0 && canRemoveOrderItems(o.rows[0], actor),
    };
    if (vendorId) return withoutInternalOrderFields(order);

    /* Catalog drift, for the approver only and only while the decision is
       still open. Not a blocker (owner's call): the direct-send path does no
       re-validation either, so blocking here would make an approver stricter
       than an admin — and since rejection is terminal, a block would strand
       the order with no way back. Give them the facts instead. */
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
export const buildVendorOrderXlsx = (order) => {
    const items = Array.isArray(order?.items) ? order.items : [];
    const quantities = items.map((item) => itemQuantity(item?.quantity));
    const totalPieces = quantities.reduce((sum, quantity) => sum + quantity, 0);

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
        ['Email', safeXlsxText(order?.vendor_email)],
        ['Mobile', safeXlsxText(order?.vendor_mobile)],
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
    ];

    const itemHeaders = [
        'Line',
        'Product',
        'Vendor Product Code',
        'Category',
        'Quantity (PCS)',
        'Net Weight / Piece (g)',
        'Total Net Weight (g)',
        'Gross Weight / Piece (g)',
        'Total Gross Weight (g)',
        'Diamond / Piece (ct)',
        'Total Diamond (ct)',
    ];
    const itemRows = items.map((item, index) => {
        const quantity = quantities[index];
        const netWeight = numberOrBlank(item?.snapshot_net_weight);
        const grossWeight = numberOrBlank(item?.snapshot_gross_weight);
        const diamondCarat = numberOrBlank(item?.snapshot_diamond_carat);
        const categoryKey = String(item?.snapshot_master_category ?? '').trim().toLowerCase();
        const category = CATEGORY_DISPLAY[categoryKey] || item?.snapshot_master_category;
        return [
            index + 1,
            safeXlsxText(item?.snapshot_name),
            safeXlsxText(item?.snapshot_vendor_tag_id),
            safeXlsxText(category),
            quantity,
            netWeight,
            netWeight === '' ? '' : netWeight * quantity,
            grossWeight,
            grossWeight === '' ? '' : grossWeight * quantity,
            diamondCarat,
            diamondCarat === '' ? '' : diamondCarat * quantity,
        ];
    });

    const workbook = XLSX.utils.book_new();
    const summarySheet = XLSX.utils.aoa_to_sheet(summaryRows);
    summarySheet['!cols'] = [{ wch: 24 }, { wch: 48 }];
    XLSX.utils.book_append_sheet(workbook, summarySheet, 'Order Summary');

    /* Category rollup sheet — the "how much gold / how many carats / how
       many rings" question the flat Items sheet can't answer at 250 lines.
       Same numbers the detail screen and the PDF show. */
    const summary = order?.summary || buildOrderSummary(items);
    const categoryRows = [
        ['Category', 'Product', 'Item Lines', 'Pieces', 'Net Weight (g)', 'Gross Weight (g)', 'Diamond (ct)'],
    ];
    for (const category of summary.categories) {
        categoryRows.push([
            safeXlsxText(category.label),
            'All products',
            category.lines,
            category.pieces,
            category.netWeight,
            category.grossWeight,
            category.diamondCarat,
        ]);
        for (const product of category.products) {
            categoryRows.push([
                safeXlsxText(category.label),
                safeXlsxText(product.name),
                product.lines,
                product.pieces,
                product.netWeight,
                product.grossWeight,
                product.diamondCarat,
            ]);
        }
    }
    categoryRows.push([
        'Total', '', summary.totals.lines, summary.totals.pieces,
        summary.totals.netWeight, summary.totals.grossWeight, summary.totals.diamondCarat,
    ]);

    const categorySheet = XLSX.utils.aoa_to_sheet(categoryRows);
    categorySheet['!freeze'] = { xSplit: 0, ySplit: 1 };
    categorySheet['!cols'] = [
        { wch: 22 }, { wch: 28 }, { wch: 12 }, { wch: 10 },
        { wch: 16 }, { wch: 18 }, { wch: 14 },
    ];
    XLSX.utils.book_append_sheet(workbook, categorySheet, 'Category Summary');

    const itemsSheet = XLSX.utils.aoa_to_sheet([itemHeaders, ...itemRows]);
    itemsSheet['!freeze'] = { xSplit: 0, ySplit: 1 };
    itemsSheet['!cols'] = [
        { wch: 8 },
        { wch: 28 },
        { wch: 24 },
        { wch: 22 },
        { wch: 16 },
        { wch: 24 },
        { wch: 24 },
        { wch: 26 },
        { wch: 25 },
        { wch: 22 },
        { wch: 21 },
    ];
    itemsSheet['!autofilter'] = {
        ref: XLSX.utils.encode_range({
            s: { r: 0, c: 0 },
            e: { r: Math.max(0, itemRows.length), c: itemHeaders.length - 1 },
        }),
    };
    XLSX.utils.book_append_sheet(workbook, itemsSheet, 'Items');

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

export const listOrders = async ({
    vendorId = null, branchId = null, q = '', status = '', date_from = '', date_to = '',
    actor = null, vendorSafe = false,
    limit = PAGINATION_PAGE_SIZE, offset = 0,
}) => {
    const params = [];
    const where = [];
    if (vendorId) {
        params.push(vendorId);
        where.push(`o.vendor_id = $${params.length}`);
    }
    /* Keyed on vendorSafe rather than vendorId: staff also pass vendorId as a
       plain filter and must keep seeing pre-send orders. */
    if (vendorSafe) where.push('o.sent_at IS NOT NULL');
    if (q) {
        params.push(`%${q}%`);
        const i = params.length;
        where.push(`(o.order_no ILIKE $${i} OR v.vendor_name ILIKE $${i})`);
    }
    const statuses = String(status || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (statuses.length) {
        params.push(statuses);
        where.push(`o.status = ANY($${params.length})`);
    }
    if (date_from) {
        params.push(date_from);
        where.push(`o.created_at >= $${params.length}::date`);
    }
    if (date_to) {
        params.push(date_to);
        where.push(`o.created_at <  $${params.length}::date + interval '1 day'`);
    }
    /* Explicit showroom filter. appendBranchScope is ANDed on top, so a
       non-admin asking for a branch outside their own scope gets an empty
       page rather than a leak. */
    if (branchId) {
        params.push(branchId);
        where.push(`o.branch_id = $${params.length}`);
    }
    const branchScope = actor ? appendBranchScope({ actor, params }).replace(/^AND\s+/, '') : '';
    if (branchScope) where.push(branchScope);
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const dataSql = `
        SELECT o.id, o.order_no, o.vendor_id, v.vendor_name, v.contact_person,
               o.order_type, o.source_batch_id,
               o.branch_id, b.code AS branch_code, b.name AS branch_name,
               o.status, o.manager_remarks, o.vendor_remarks,
               o.created_at, o.submitted_at, o.sent_at, o.confirmed_at, o.rejected_at,
               o.cancelled_at, o.completed_at,
               o.created_by_type, o.created_by_id, o.approval_reason,
               /* Joined, not denormalised: no backfill of existing rows, names
                  stay right after a rename, and the role comes free. */
               COALESCE(ca.full_name, ce.full_name) AS created_by_name,
               COALESCE(ca.role,      ce.role)      AS created_by_role,
               COALESCE(aa.full_name, ae.full_name) AS approved_by_name,
               (SELECT COUNT(*)::int FROM vendors.order_items WHERE order_id = o.id) AS item_count,
               /* Cover thumb: pick the first current photo (any) of the order's first
                  item's product. We resolve via product_id → product_photos.id so
                  the URL hits /api/photos/:id (BYTEA stream) and survives the
                  disk-→-DB migration. Falls back to the snapshot file_path only
                  when no current photo exists. */
               (SELECT pp.id
                  FROM vendors.order_items oi
                  JOIN vendors.product_photos pp ON pp.product_id = oi.product_id
                 WHERE oi.order_id = o.id
                 ORDER BY oi.id, pp.sort_order, pp.id
                 LIMIT 1) AS cover_photo_id,
               (SELECT oi.snapshot_primary_photo
                  FROM vendors.order_items oi
                 WHERE oi.order_id = o.id
                   AND oi.snapshot_primary_photo IS NOT NULL
                 ORDER BY oi.id
                 LIMIT 1) AS cover_photo_path
          FROM vendors.orders o
          JOIN vendors.accounts v ON v.id = o.vendor_id
     LEFT JOIN core.branches b ON b.id = o.branch_id
     LEFT JOIN identity.admins ca ON o.created_by_type  = 'admin'    AND ca.id = o.created_by_id
     LEFT JOIN hr.employees    ce ON o.created_by_type  = 'employee' AND ce.id = o.created_by_id
     LEFT JOIN identity.admins aa ON o.approved_by_type = 'admin'    AND aa.id = o.approved_by_id
     LEFT JOIN hr.employees    ae ON o.approved_by_type = 'employee' AND ae.id = o.approved_by_id
          ${w}
         ORDER BY o.created_at DESC, o.id DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
    const countSql = `SELECT COUNT(*)::int AS total
                        FROM vendors.orders o
                        JOIN vendors.accounts v ON v.id = o.vendor_id
                   LEFT JOIN core.branches b ON b.id = o.branch_id
                        ${w}`;

    const [c, r] = await Promise.all([
        pool.query(countSql, params),
        pool.query(dataSql, [...params, limit, offset]),
    ]);

    return {
        rows: r.rows.map((row) => {
            const order = {
                ...row,
                status_display: STATUS_DISPLAY[row.status] || row.status,
                /* Cover thumb: prefer the DB-backed /api/photos/:id URL (works
                   post-migration). Only fall back to the legacy file_path URL
                   when no current photo row exists for the order's items. */
                cover_photo_url: row.cover_photo_id
                    ? `/api/photos/${row.cover_photo_id}`
                    : (row.cover_photo_path ? uploadUrlFor(row.cover_photo_path) : null),
            };
            return vendorSafe ? withoutInternalOrderFields(order) : order;
        }),
        total: c.rows[0].total,
    };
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

    const counts = {
        draft_cart: 0, pending_approval: 0, sent_to_vendor: 0, confirmed_by_vendor: 0,
        rejected_by_vendor: 0, rejected_by_approver: 0, cancelled_by_manager: 0, completed: 0,
    };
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

export const statsOrders = async ({ vendorId = null, branchId = null, actor = null, vendorSafe = false } = {}) => {
    const params = [];
    const where = [];
    if (vendorId) {
        params.push(vendorId);
        where.push(`o.vendor_id = $${params.length}`);
    }
    if (vendorSafe) where.push('o.sent_at IS NOT NULL');
    if (branchId) {
        params.push(branchId);
        where.push(`o.branch_id = $${params.length}`);
    }
    const branchScope = actor ? appendBranchScope({ actor, params }).replace(/^AND\s+/, '') : '';
    if (branchScope) where.push(branchScope);
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const sql = `
        SELECT o.status, COUNT(*)::int AS c
          FROM vendors.orders o
          ${w}
         GROUP BY o.status`;
    const r = await pool.query(sql, params);
    const counts = {
        draft_cart: 0, pending_approval: 0, sent_to_vendor: 0, confirmed_by_vendor: 0,
        rejected_by_vendor: 0, rejected_by_approver: 0, cancelled_by_manager: 0, completed: 0,
    };
    let total = 0;
    for (const row of r.rows) {
        counts[row.status] = row.c;
        total += row.c;
    }
    return { counts, total };
};

/** Current commitments are deliberately separate from historical stock
 * movement. Completed orders stay here until physical receipt is verified. */
export const currentOrderCommitments = async ({ actor }) => {
    const roster = await rosterFor(actor);
    const ids = roster.map((branch) => Number(branch.id));
    const showUnassigned = isAdminActor(actor);
    const result = ids.length || showUnassigned ? await pool.query(
        `SELECT o.branch_id,
                CASE WHEN o.status = 'completed' THEN 'completed_unverified' ELSE o.status END AS status,
                COUNT(DISTINCT o.id)::int AS orders, COALESCE(SUM(oi.quantity), 0)::bigint AS pcs
           FROM vendors.orders o LEFT JOIN vendors.order_items oi ON oi.order_id = o.id
          WHERE (o.branch_id = ANY($1::int[]) OR ($2::boolean AND o.branch_id IS NULL))
            AND (o.status IN ('pending_approval', 'sent_to_vendor', 'confirmed_by_vendor')
                 OR (o.status = 'completed'
                     AND (to_jsonb(o)->>'stock_receipt_verified_at') IS NULL
                     AND ($3::date IS NULL
                          OR COALESCE(o.completed_at, o.created_at) >= $3::date)))
          GROUP BY o.branch_id, o.status`,
        /* Same cutover as evaluateNormOrderCapacity, so what this report
           calls a commitment is exactly what capacity actually reserves. */
        [ids, showUnassigned, RECEIPT_ENFORCED_FROM],
    ) : { rows: [] };
    const empty = () => ({ pending_approval: { orders: 0, pcs: 0 }, sent_to_vendor: { orders: 0, pcs: 0 },
        confirmed_by_vendor: { orders: 0, pcs: 0 }, completed_unverified: { orders: 0, pcs: 0 } });
    const counts = empty();
    const unassigned = empty();
    const branches = roster.map((branch) => ({ id: branch.id, code: branch.code, name: branch.name, counts: empty() }));
    const byId = new Map(branches.map((branch) => [Number(branch.id), branch]));
    for (const row of result.rows) {
        if (!counts[row.status]) continue;
        const destination = row.branch_id == null ? (showUnassigned ? unassigned : null) : byId.get(Number(row.branch_id))?.counts;
        if (!destination) continue;
        const value = { orders: Number(row.orders) || 0, pcs: Number(row.pcs) || 0 };
        destination[row.status] = value;
        counts[row.status].orders += value.orders;
        counts[row.status].pcs += value.pcs;
    }
    return { asOf: new Date().toISOString(), period: 'current', counts, branches,
        totalOrders: Object.values(counts).reduce((sum, count) => sum + count.orders, 0),
        totalPcs: Object.values(counts).reduce((sum, count) => sum + count.pcs, 0),
        ...(showUnassigned ? { unassigned } : {}),
    };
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
    /* Everything before the order was sent is an internal conversation: who
       raised it, who approved it, and the approver's remarks. The vendor sees
       their own order's life from sent_to_vendor onwards. */
    const INTERNAL_STATUSES = ['draft_cart', 'pending_approval', 'rejected_by_approver'];
    const r = await pool.query(
        `SELECT id, from_status, to_status, actor_type, actor_id, actor_name, remarks, created_at
           FROM vendors.order_status_history
          WHERE order_id = $1
            AND ($2::boolean IS NOT TRUE OR to_status <> ALL($3::text[]))
            AND ($2::boolean IS NOT TRUE OR (
                COALESCE(remarks, '') NOT LIKE 'Stock receipt verified%'
                AND COALESCE(remarks, '') NOT LIKE 'Legacy order assigned%'
            ))
          ORDER BY created_at ASC, id ASC`,
        [id, !!vendorId, INTERNAL_STATUSES],
    );
    return r.rows.map((row) => {
        const removal = removalHistoryForDisplay(row.remarks);
        return {
            ...row,
            ...removal,
            from_status_display: row.from_status ? (STATUS_DISPLAY[row.from_status] || row.from_status) : null,
            to_status_display: removal && row.from_status === row.to_status
                ? removal.event_display : STATUS_DISPLAY[row.to_status] || row.to_status,
        };
    });
};

export { STATUS_DISPLAY };
