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
    ts:          new Date().toISOString(),
});

/* Cheap async existsSync alternative — checks if a relative upload path
   actually has a file behind it. Used to heal stale snapshot photos
   when the underlying file got deleted but the DB row still references
   it. */
const STATUS_DISPLAY = {
    draft_cart:           'Draft Cart',
    sent_to_vendor:       'Sent to Vendor',
    confirmed_by_vendor:  'Confirmed',
    rejected_by_vendor:   'Rejected by Vendor',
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
    if (isInventoryActor(actor)) {
        if (!allowed.length) return `AND ${alias}.order_type = 'replacement'`;
        params.push(allowed);
        return `AND (${alias}.order_type = 'replacement' OR ${alias}.branch_id = ANY($${params.length}::int[]))`;
    }
    if (!allowed.length) return 'AND 1=0';

    params.push(allowed);
    return `AND ${alias}.branch_id = ANY($${params.length}::int[])`;
};

const assertOrderBranchAccess = (order, actor) => {
    if (isAdminActor(actor)) return;
    if (isInventoryActor(actor) && order?.order_type === 'replacement') return;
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

    /* Normalise to a single list of { product_id, quantity }. */
    let lines = [];
    if (Array.isArray(items) && items.length) {
        lines = items
            .map((it) => ({ product_id: Number(it.product_id), quantity: Math.max(1, Number(it.quantity || 1)) }))
            .filter((it) => Number.isFinite(it.product_id) && it.product_id > 0);
    } else if (Array.isArray(productIds) && productIds.length) {
        lines = productIds.map(Number).filter(Boolean).map((id) => ({ product_id: id, quantity: 1 }));
    }
    if (!lines.length) throw fail(422, 'At least one product is required.');

    const ids = [...new Set(lines.map((l) => l.product_id))];
    const products = await pool.query(
        `SELECT p.*, (SELECT file_path FROM vendors.product_photos
                       WHERE product_id = p.id ORDER BY sort_order, id LIMIT 1) AS primary_photo
           FROM vendors.products p
          WHERE p.id = ANY($1::int[])`,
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

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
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
        const cur = await client.query(`SELECT * FROM vendors.orders WHERE id = $1 FOR UPDATE`, [id]);
        if (!cur.rowCount) throw fail(404, 'Order not found.');
        const row = cur.rows[0];
        assertOrderBranchAccess(row, actor);
        if (row.status !== 'draft_cart')
            throw fail(409, `Cannot send: order is "${STATUS_DISPLAY[row.status]}".`);

        const upd = await client.query(
            `UPDATE vendors.orders SET
                 status = 'sent_to_vendor',
                 sent_at = NOW(),
                 manager_remarks = COALESCE($1, manager_remarks),
                 updated_at = NOW()
              WHERE id = $2
          RETURNING *`,
            [remarks || null, id],
        );

        /* Products stay 'approved' even when in active orders — same
         * jewellery design can be ordered multiple times. Order tracking
         * happens at the order_items level, not on product status. */

        await insertHistory(client, {
            orderId: id, fromStatus: row.status, toStatus: 'sent_to_vendor', actor, remarks,
        });
        await client.query('COMMIT');
        const fresh = await getOrder(id, { actor });
        safeBroadcast(
            [`vendor:${fresh.vendor_id}`, 'staff:orders'],
            { type: 'order.sent_to_vendor', payload: buildOrderEventPayload(fresh) },
        );
        return fresh;
    } catch (err) {
        await client.query('ROLLBACK');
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
        if (!['draft_cart', 'sent_to_vendor'].includes(row.status))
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
        safeBroadcast(
            [`vendor:${fresh.vendor_id}`, 'staff:orders'],
            { type: 'order.cancelled_by_manager', payload: buildOrderEventPayload(fresh) },
        );
        return fresh;
    } catch (err) {
        await client.query('ROLLBACK');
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
        where += ' AND o.vendor_id = $2';
    }
    const branchScope = actor ? appendBranchScope({ actor, params }) : '';
    const o = await pool.query(`
        SELECT o.*, b.code AS branch_code, b.name AS branch_name,
               v.vendor_name, v.contact_person, v.email AS vendor_email, v.mobile AS vendor_mobile
          FROM vendors.orders o
          JOIN vendors.accounts v ON v.id = o.vendor_id
     LEFT JOIN core.branches b ON b.id = o.branch_id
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

    const order = decorate(o.rows[0], items.rows);
    return vendorId ? withoutInternalOrderFields(order) : order;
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
    vendorId = null, q = '', status = '', date_from = '', date_to = '',
    actor = null, vendorSafe = false,
    limit = PAGINATION_PAGE_SIZE, offset = 0,
}) => {
    const params = [];
    const where = [];
    if (vendorId) {
        params.push(vendorId);
        where.push(`o.vendor_id = $${params.length}`);
    }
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
    const branchScope = actor ? appendBranchScope({ actor, params }).replace(/^AND\s+/, '') : '';
    if (branchScope) where.push(branchScope);
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const dataSql = `
        SELECT o.id, o.order_no, o.vendor_id, v.vendor_name, v.contact_person,
               o.order_type, o.source_batch_id,
               o.branch_id, b.code AS branch_code, b.name AS branch_name,
               o.status, o.manager_remarks, o.vendor_remarks,
               o.created_at, o.sent_at, o.confirmed_at, o.rejected_at, o.cancelled_at, o.completed_at,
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
    actor = null, vendorId = null,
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
                    COUNT(*) FILTER (WHERE o.status IN ('rejected_by_vendor','cancelled_by_manager'))::int            AS dropped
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
        draft_cart: 0, sent_to_vendor: 0, confirmed_by_vendor: 0,
        rejected_by_vendor: 0, cancelled_by_manager: 0, completed: 0,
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

export const statsOrders = async ({ vendorId = null, actor = null } = {}) => {
    const params = [];
    const where = [];
    if (vendorId) {
        params.push(vendorId);
        where.push(`o.vendor_id = $${params.length}`);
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
        draft_cart: 0, sent_to_vendor: 0, confirmed_by_vendor: 0,
        rejected_by_vendor: 0, cancelled_by_manager: 0, completed: 0,
    };
    let total = 0;
    for (const row of r.rows) {
        counts[row.status] = row.c;
        total += row.c;
    }
    return { counts, total };
};

export const getOrderTimeline = async (id, { vendorId, actor } = {}) => {
    /* Scope check first — vendor sees only their orders. */
    if (vendorId) {
        const own = await pool.query(`SELECT 1 FROM vendors.orders WHERE id = $1 AND vendor_id = $2`,
            [id, vendorId]);
        if (!own.rowCount) return null;
    }
    if (actor) {
        const params = [id];
        const branchScope = appendBranchScope({ actor, params });
        const own = await pool.query(`SELECT 1 FROM vendors.orders o WHERE o.id = $1 ${branchScope}`, params);
        if (!own.rowCount) return null;
    }
    const r = await pool.query(
        `SELECT id, from_status, to_status, actor_type, actor_id, actor_name, remarks, created_at
           FROM vendors.order_status_history
          WHERE order_id = $1
          ORDER BY created_at ASC, id ASC`,
        [id],
    );
    return r.rows.map((row) => ({
        ...row,
        from_status_display: row.from_status ? (STATUS_DISPLAY[row.from_status] || row.from_status) : null,
        to_status_display:   STATUS_DISPLAY[row.to_status] || row.to_status,
    }));
};

export { STATUS_DISPLAY };
