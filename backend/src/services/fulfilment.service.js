/* ───────────────────────────────────────────────────────────────────────
   Advance-order FULFILMENT state machine.
   Mirrors the vendors.orders idiom (backend/src/services/vendorOrder.service.js):
     pool.connect() → BEGIN → SELECT … FOR UPDATE → stage guard →
     UPDATE with a per-stage *_at column → in-transaction history insert →
     COMMIT → best-effort SSE broadcast (vendor channels get a customer-free
     projection; staff:orders is scoped to the order's showroom by the bus).

   A fulfilment row is keyed FY-safe by (fy_year, branch_code, order_id) and is
   created lazily by the first `sendToVendor`; an order with no row is implicitly
   "pending_send". The read-only orders.advance_orders snapshot is never mutated.

   Stages:
     sent_to_vendor → confirmed_by_vendor → dispatched → received_at_ho →
     sent_to_showroom → received_at_showroom → delivered
     (+ rejected_by_vendor / cancelled)
   Actors: inventory/admin (send, ho-receive, to-showroom, cancel, deliver),
           vendor (confirm, reject, dispatch), branch_manager (branch-receive).

   Late closure (owner decision OQ-11, sixth batch — W9-06):
     • A cancellation once the piece has left the vendor (dispatched,
       received_at_ho, sent_to_showroom) must say what happened to it —
       returned_to_vendor | retained_at_ho | moved_to_showroom_stock — with a
       3–200 character reference. The row keeps the latest disposition; the
       history row keeps it with the tags of that send cycle.
     • An admin may mark an order done outside the workflow only with a
       receipt reference and a note of at least 10 characters. It stays a
       'direct_done' history event, which the exception queue lists.

   Norm capacity (owner decision OQ-11): customer advance orders sit OUTSIDE
   incoming commitments C and never use showroom replenishment allowance.
   Nothing here takes the capacity gate or writes inventory.order_commitments;
   a delivered piece counts in stock S only once it is an on-hand tag.
   ─────────────────────────────────────────────────────────────────── */

import * as XLSX from 'xlsx';
import { pool } from '../config/db.js';
import { broadcastEvent } from '../realtime/eventBus.js';
import { ensureSchema } from './advanceOrdersStorage.service.js';
import { sendVendorOrderEmail } from './email.service.js';
import { optimizeImageToWebp } from '../utils/imagePipeline.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import { appendReportInfoSheet } from '../utils/exportMeta.js';
import { CURRENT_CYCLE_TAG_SQL, lockTagsTx } from './stockReceipt.service.js';
import { ORDER_AGEING_BUCKETS, ORDER_AGEING_SLA_DAYS } from './vendorOrder.rules.js';
import {
    assertBriefOptionsExist,
    briefSqlValues,
    normalizeAdvanceOrderBrief,
    specificationsFromRow,
} from './advanceOrderSpecs.service.js';

/* Fire-and-forget vendor email — never blocks/breaks the transaction. */

export const STAGE_DISPLAY = {
    pending_send:         'Pending send',
    sent_to_vendor:       'Sent to vendor',
    confirmed_by_vendor:  'Confirmed by vendor',
    rejected_by_vendor:   'Rejected by vendor',
    dispatched:           'Dispatched',
    received_at_ho:       'Received at HO',
    sent_to_showroom:     'Sent to showroom',
    received_at_showroom: 'Received at showroom',
    delivered:            'Delivered',
    cancelled:            'Cancelled',
};

/* Owner decision OQ-11 (sixth batch): what happened to a piece whose order was
   cancelled after it left the vendor. Keys are stored; labels are shown. */
export const ADVANCE_CANCEL_DISPOSITIONS = Object.freeze({
    returned_to_vendor:      'Returned to vendor',
    retained_at_ho:          'Kept at HO',
    moved_to_showroom_stock: 'Moved to showroom stock',
});
/* The piece is physically out of the vendor's hands at these stages. */
export const POST_DISPATCH_CANCEL_STAGES = Object.freeze(['dispatched', 'received_at_ho', 'sent_to_showroom']);
export const CANCELLABLE_STAGES = Object.freeze([
    'sent_to_vendor', 'confirmed_by_vendor', 'rejected_by_vendor', ...POST_DISPATCH_CANCEL_STAGES,
]);
export const MARK_DONE_NOTE_MIN_LENGTH = 10;
const REFERENCE_MIN_LENGTH = 3;
const REFERENCE_MAX_LENGTH = 200;

/* ─── error + broadcast helpers (mirror vendorOrder.service.js) ─── */
/* A refusal with a code carries it (and its details) to the client. */
export const fail = (status, message, code = null, details = null) => {
    const e = new Error(message);
    e.status = status;
    if (code) {
        e.code = code;
        e.details = details || {};
    }
    return e;
};

/* Trimmed text, or null when nothing was given. */
const optionalText = (value) => {
    const text = String(value ?? '').trim();
    return text || null;
};
const referenceLengthOk = (text) => text.length >= REFERENCE_MIN_LENGTH && text.length <= REFERENCE_MAX_LENGTH;
const safeBroadcast = (channels, event, options) => {
    try { broadcastEvent(channels, event, options); } catch (err) { console.warn('[fulfilment] broadcast failed:', err.message); }
};

const actorType = (a) => a?.account_type || 'system';
const isInventoryActor = (a) => ['super_admin', 'admin', 'inventory'].includes(a?.role);

const insertHistory = async (client, { fulfilmentId, fromStage, toStage, eventType = 'stage_change', actor, reason = null, metadata = null }) => {
    await client.query(
        `INSERT INTO orders.fulfilment_history
            (fulfilment_id, event_type, from_stage, to_stage, actor_type, actor_id, actor_name, actor_role, reason, metadata_json)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [fulfilmentId, eventType, fromStage, toStage, actorType(actor), actor?.sub ?? null,
         actor?.full_name ?? null, actor?.role ?? null, reason, metadata ? JSON.stringify(metadata) : null]);
};

/* Resolve a branch_code → core.branches.id (for dest_branch_id). */
const resolveBranchId = async (client, branchCode) => {
    const norm = String(branchCode || '').toUpperCase().trim().replace(/^\d+\s*-\s*/, '');
    // HISTORICAL lookup: the showroom that booked this order, even if it has since closed (no is_active filter).
    const r = await client.query(`SELECT id FROM core.branches WHERE UPPER(code) = $1 LIMIT 1`, [norm]);
    return r.rows[0]?.id ?? null;
};

/* Tag IDs attached in the order's current send cycle (tags kept from an
   earlier, cancelled cycle are history, not pieces of this one). */
const currentCycleTagsTx = async (client, fulfilmentId) => (await client.query(
    `SELECT ft.tag_id FROM orders.fulfilment_tags ft
       JOIN orders.advance_fulfilment f ON f.id = ft.fulfilment_id
      WHERE ft.fulfilment_id=$1 AND ${CURRENT_CYCLE_TAG_SQL}
      ORDER BY ft.entered_at, ft.id`,
    [fulfilmentId])).rows.map((row) => row.tag_id);

/* The board row backing a key. 2026-07-07: board is orders.advance_order_detail
   (new SP), keyed (branch_code, order_no). The fulfilment layer keeps its
   integer order_id key = numeric(order_no), so here we look up by order_no =
   order_id::text. No customer/CN/balance (the SP doesn't return them). */
const loadOrder = async (client, { branch_code, order_id }, { includePhoto = false } = {}) => {
    const r = await client.query(
        `SELECT id AS detail_id, branch_code, order_no, fy_year, order_date, delivery_date, product_name AS product,
                total_order_wt, goldrate, rate_freeze, size, making_per, weight_range, qty, tag_id_no,
                src_vendor_name, src_vendor_tag, rso_name, emp_code, rso_key, _branch_id, status, image_status,
                (CASE WHEN photo_data IS NOT NULL THEN id ELSE NULL END) AS photo_id,
                ${includePhoto ? 'photo_data, photo_mime, photo_size' : 'NULL::bytea AS photo_data, NULL::text AS photo_mime, NULL::int AS photo_size'},
                first_seen_at,
                NULL::text AS customer_name, NULL::text AS mobile, NULL::text AS cnno, NULL::numeric AS balance_amount
           FROM orders.advance_order_detail
          WHERE branch_code = $1 AND order_no = $2::text
          LIMIT 1`,
        [branch_code, String(order_id)]);
    return r.rows[0] || null;
};

/* Lock the fulfilment row for a key (or null if none yet). */
const lockFulfilment = async (client, { fy_year, branch_code, order_id }) => {
    const r = await client.query(
        `SELECT * FROM orders.advance_fulfilment
          WHERE fy_year = $1 AND branch_code = $2 AND order_id = $3 FOR UPDATE`,
        [fy_year, branch_code, order_id]);
    return r.rows[0] || null;
};

/* RBAC: can this user act on / view this order? admin+inventory=all,
   branch_manager/manager=own branch, vendor=assigned vendor, user(RSO)=own. */
const assertOrderAccess = (user, order, ful) => {
    if (!user) throw fail(401, 'Unauthenticated.');
    if (isInventoryActor(user)) return;
    if (user.role === 'vendor') {
        if (ful && Number(ful.vendor_id) === Number(user.sub)) return;
        throw fail(403, 'Not your order.');
    }
    const ids = Array.isArray(user.branch_ids) ? user.branch_ids.map(Number) : [];
    if (['branch_manager', 'manager', 'floor_manager'].includes(user.role) && order?._branch_id && ids.includes(Number(order._branch_id))) return;
    if (user.role === 'user') {
        const emp = String(user.emp_code ?? '').match(/\d+/)?.[0];
        if (emp && order?.rso_key === `E:${Number(emp)}`) return;
    }
    throw fail(403, 'You do not have access to this order.');
};

/* Staff payload. It goes only to staff:orders, scoped by the event bus to
   the order's showroom (see broadcastFulfilment). */
const eventPayload = (order, ful) => ({
    fy_year: ful.fy_year, branch_code: ful.branch_code, order_id: ful.order_id,
    order_no: order?.order_no ?? ful.order_no, stage: ful.stage,
    vendor_id: ful.vendor_id, customer_name: order?.customer_name ?? null,
});

/* Vendor payload: the vendor already sees these fields on its own register;
   customer data never travels on a vendor channel. */
const vendorEventPayload = (order, ful) => ({
    fy_year: ful.fy_year, branch_code: ful.branch_code, order_id: ful.order_id,
    order_no: order?.order_no ?? ful.order_no, stage: ful.stage,
    vendor_id: ful.vendor_id,
});

const isVendorChannel = (channel) => /^vendor:[1-9]\d*$/.test(String(channel));

/* One fulfilment transition → a vendor-projected event on vendor channels
   and the full staff event on staff channels. The staff delivery carries the
   order's showroom (source row first, fulfilment destination second); when
   neither is known the bus delivers it to head-office roles only. */
const broadcastFulfilment = (channels, type, order, ful) => {
    const list = (Array.isArray(channels) ? channels : [channels]).filter(Boolean);
    const vendorChannels = list.filter(isVendorChannel);
    const staffChannels = list.filter((channel) => String(channel).startsWith('staff:'));
    if (vendorChannels.length) {
        safeBroadcast(vendorChannels, { type, payload: vendorEventPayload(order, ful) });
    }
    if (staffChannels.length) {
        safeBroadcast(staffChannels, { type, payload: eventPayload(order, ful) },
            { branchId: order?._branch_id ?? ful?.dest_branch_id ?? null });
    }
};

const notificationError = (err) => String(err?.message || 'Email delivery failed.')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email redacted]')
    .replace(/\b(pass(word)?|token|secret)\s*[=:]\s*\S+/gi, '$1=[redacted]')
    .slice(0, 300);

const effectiveProduct = (order, ful) => ful?.requested_product_name || order?.product || null;

const decorateFulfilment = (ful, order) => {
    if (!ful) return null;
    return {
        ...ful,
        product_name: effectiveProduct(order, ful),
        category: ful.requested_category || null,
        specifications: specificationsFromRow(ful),
    };
};

const VENDOR_TIMELINE_STAGES = new Set([
    'sent_to_vendor',
    'confirmed_by_vendor',
    'rejected_by_vendor',
    'dispatched',
]);

/** Prevent vendor-readable detail responses from leaking staff/source/audit data. */
export const projectFulfilmentDetail = (detail, user) => {
    if (user?.role !== 'vendor') return detail;

    const order = detail?.order;
    const fulfilment = detail?.fulfilment;
    return {
        order: order ? {
            branch_code: order.branch_code,
            order_no: order.order_no,
            fy_year: order.fy_year,
            order_date: order.order_date,
            delivery_date: order.delivery_date,
            product: order.product,
            total_order_wt: order.total_order_wt,
            weight_range: order.weight_range,
            size: order.size,
            qty: order.qty,
        } : null,
        fulfilment: fulfilment ? {
            id: fulfilment.id,
            fy_year: fulfilment.fy_year,
            branch_code: fulfilment.branch_code,
            order_id: fulfilment.order_id,
            order_no: fulfilment.order_no,
            stage: fulfilment.stage,
            product_name: fulfilment.product_name,
            category: fulfilment.category,
            specifications: fulfilment.specifications,
            vendor_name: fulfilment.vendor_name,
            dest_branch_name: fulfilment.dest_branch_name,
            inventory_remark: fulfilment.inventory_remark,
            sent_at: fulfilment.sent_at,
            confirmed_at: fulfilment.confirmed_at,
            rejected_at: fulfilment.rejected_at,
            dispatched_at: fulfilment.dispatched_at,
        } : null,
        stage: detail?.stage,
        product_name: detail?.product_name,
        category: detail?.category,
        specifications: detail?.specifications || {},
        photos: (detail?.photos || []).map((photo) => ({
            id: photo.id,
            mime_type: photo.mime_type,
            sort_order: photo.sort_order,
            photo_kind: photo.photo_kind,
        })),
        reference_photo_id: detail?.reference_photo_id || null,
        photo_count: detail?.photo_count || 0,
        tags: [],
        timeline: (detail?.timeline || [])
            .filter((item) => item.event_type === 'stage_change' && VENDOR_TIMELINE_STAGES.has(item.to_stage))
            .map((item) => ({
                id: item.id,
                event_type: item.event_type,
                from_stage: item.from_stage,
                to_stage: item.to_stage,
                reason: item.reason,
                created_at: item.created_at,
            })),
    };
};

const optimizeUploads = async (photos) => {
    const out = [];
    for (const photo of photos) {
        try {
            const optimized = await optimizeImageToWebp(photo.buffer, { maxEdge: 1600, quality: 82 });
            out.push(optimized);
        } catch {
            throw fail(422, 'One of the uploaded files is not a valid JPG, PNG or WEBP image.');
        }
    }
    return out;
};

/** Email is attempted after commit; a failure is persisted without undoing assignment. */
const deliverVendorNotification = async ({ fulfilment, order, vendor, kind, actor, remark }) => {
    try {
        if (!vendor?.email) throw new Error('The assigned vendor has no email address.');
        const photoRows = await pool.query(
            `SELECT id, file_data, mime_type, photo_kind
               FROM orders.fulfilment_photos
              WHERE fulfilment_id=$1
              ORDER BY (photo_kind='reference') DESC, sort_order, id`,
            [fulfilment.id]);
        await sendVendorOrderEmail({
            to: vendor.email,
            kind,
            vendorName: vendor.vendor_name,
            orderNo: order?.order_no || fulfilment.order_no || fulfilment.order_id,
            product: effectiveProduct(order, fulfilment),
            category: fulfilment.requested_category,
            specifications: specificationsFromRow(fulfilment),
            weightG: order?.total_order_wt,
            remark: remark || fulfilment.inventory_remark || null,
            photos: photoRows.rows.map((photo) => ({
                id: photo.id,
                buffer: photo.file_data,
                mimeType: photo.mime_type,
                kind: photo.photo_kind,
            })),
        });
        await pool.query(
            `UPDATE orders.advance_fulfilment
                SET notification_status='sent', notification_attempted_at=NOW(),
                    notification_sent_at=NOW(), notification_error=NULL, updated_at=NOW()
              WHERE id=$1`,
            [fulfilment.id]).catch((dbErr) => console.warn('[fulfilment] sent email state could not be saved:', dbErr.message));
        await insertHistory(pool, {
            fulfilmentId: fulfilment.id,
            fromStage: fulfilment.stage,
            toStage: fulfilment.stage,
            eventType: 'vendor_email_sent',
            actor,
            metadata: { kind, photo_count: photoRows.rows.length },
        }).catch((dbErr) => console.warn('[fulfilment] sent email history could not be saved:', dbErr.message));
        broadcastFulfilment(['staff:orders'], 'fulfilment.vendor_email_sent', order,
            { ...fulfilment, notification_status: 'sent' });
        return { status: 'sent', error: null };
    } catch (err) {
        const safeError = notificationError(err);
        console.warn('[fulfilment] vendor email failed:', safeError);
        await pool.query(
            `UPDATE orders.advance_fulfilment
                SET notification_status='failed', notification_attempted_at=NOW(),
                    notification_error=$2, updated_at=NOW()
              WHERE id=$1`,
            [fulfilment.id, safeError]).catch((dbErr) => console.warn('[fulfilment] email failure state could not be saved:', dbErr.message));
        await insertHistory(pool, {
            fulfilmentId: fulfilment.id,
            fromStage: fulfilment.stage,
            toStage: fulfilment.stage,
            eventType: 'vendor_email_failed',
            actor,
            reason: safeError,
            metadata: { kind },
        }).catch(() => {});
        broadcastFulfilment(['staff:orders'], 'fulfilment.vendor_email_failed', order,
            { ...fulfilment, notification_status: 'failed' });
        return { status: 'failed', error: safeError };
    }
};

/* ═══════════════════════ INVENTORY / HO transitions ═══════════════════════ */

/**
 * Create (or re-send) a fulfilment: assign vendor + ≤5 photos + remark.
 *
 * CONTRACT — norm capacity (owner decision OQ-11): a customer advance order
 * is a customer reservation, OUTSIDE incoming commitments C. Sending it to a
 * vendor never takes the capacity gate (lockCapacityTx), never calls
 * enforceOrderCapacityTx and never writes inventory.order_commitments, so it
 * never uses a showroom's replenishment allowance. The piece counts in stock
 * S only after it arrives, like any on-hand tag, and is listed separately.
 * reassignVendor and markDoneDirect follow the same rule.
 * fulfilmentDisposition.test.js pins this.
 */
export const sendToVendor = async ({ actor, key, vendorId, remark, photos = [], brief: rawBrief = {} }) => {
    await ensureSchema();
    if (!isInventoryActor(actor)) throw fail(403, 'Only the inventory team can send orders to a vendor.');
    if (!vendorId) throw fail(400, 'Select a vendor.');
    if (photos.length > 5) throw fail(400, 'At most 5 additional photos can be uploaded.');
    if (!remark || !String(remark).trim()) throw fail(400, 'A remark is required.');
    const brief = normalizeAdvanceOrderBrief(rawBrief);
    const optimizedPhotos = await optimizeUploads(photos);

    const client = await pool.connect();
    let order;
    let vendor;
    let ful;
    try {
        await client.query('BEGIN');
        const v = await client.query(`SELECT id, vendor_name, email, is_active FROM vendors.accounts WHERE id = $1 FOR SHARE`, [vendorId]);
        vendor = v.rows[0];
        if (!vendor) throw fail(404, 'Vendor not found.');
        if (vendor.is_active === false) throw fail(409, 'That vendor is inactive.');

        order = await loadOrder(client, key, { includePhoto: true });
        if (!order) throw fail(404, 'Advance order not found.');
        await assertBriefOptionsExist(client, brief);
        const destBranchId = order._branch_id ?? await resolveBranchId(client, key.branch_code);
        const existing = await lockFulfilment(client, key);
        const briefValues = briefSqlValues(brief);

        if (!existing) {
            const ins = await client.query(
                `INSERT INTO orders.advance_fulfilment
                    (fy_year, branch_code, order_id, order_no, cnno, stage, vendor_id, dest_branch_id,
                     inventory_remark, sent_at, created_by_type, created_by_id, created_by_name,
                     requested_category, requested_product_name, gross_weight_min, gross_weight_max,
                     net_weight_min, net_weight_max, gold_carat, diamond_color, diamond_clarity,
                     gold_color, diamond_carat_min, diamond_carat_max, notification_status)
                 VALUES ($1,$2,$3,$4,$5,'sent_to_vendor',$6,$7,$8,NOW(),$9,$10,$11,
                         $12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,'pending')
                 RETURNING *`,
                [key.fy_year, key.branch_code, key.order_id, order.order_no, order.cnno, vendorId, destBranchId,
                 remark, actorType(actor), actor?.sub ?? null, actor?.full_name ?? null, ...briefValues]);
            ful = ins.rows[0];
        } else if (['rejected_by_vendor', 'cancelled'].includes(existing.stage)) {
            const upd = await client.query(
                `UPDATE orders.advance_fulfilment
                    SET stage='sent_to_vendor', vendor_id=$2, dest_branch_id=$3, inventory_remark=$4,
                        requested_category=$5, requested_product_name=$6,
                        gross_weight_min=$7, gross_weight_max=$8, net_weight_min=$9, net_weight_max=$10,
                        gold_carat=$11, diamond_color=$12, diamond_clarity=$13, gold_color=$14,
                        diamond_carat_min=$15, diamond_carat_max=$16,
                        sent_at=NOW(), confirmed_at=NULL, rejected_at=NULL, dispatched_at=NULL, cancelled_at=NULL,
                        cancel_disposition=NULL, cancel_disposition_reference=NULL,
                        vendor_remark=NULL, notification_status='pending', notification_attempted_at=NULL,
                        notification_sent_at=NULL, notification_error=NULL, updated_at=NOW()
                  WHERE id=$1 RETURNING *`,
                [existing.id, vendorId, destBranchId, remark, ...briefValues]);
            ful = upd.rows[0];
        } else {
            throw fail(409, `Order already in progress ("${STAGE_DISPLAY[existing.stage]}").`);
        }

        const priorUploads = await client.query(
            `SELECT COUNT(*)::int AS count,
                    COALESCE(MAX(sort_order) FILTER (WHERE photo_kind='upload'), -1)::int AS max_sort
               FROM orders.fulfilment_photos WHERE fulfilment_id=$1 AND photo_kind='upload'`,
            [ful.id]);
        const existingUploadCount = priorUploads.rows[0]?.count || 0;
        if (existingUploadCount + optimizedPhotos.length > 5) {
            throw fail(400, 'An order can have at most 5 additional photos in total.');
        }

        // The partial unique index makes concurrent/replayed sends keep exactly
        // one immutable source snapshot. User uploads remain separate.
        if (order.photo_data) {
            await client.query(
                `INSERT INTO orders.fulfilment_photos
                    (fulfilment_id, file_data, mime_type, file_size_bytes, sort_order, photo_kind)
                 VALUES ($1,$2,$3,$4,-1,'reference')
                 ON CONFLICT DO NOTHING`,
                [ful.id, order.photo_data, order.photo_mime || 'image/webp', order.photo_size || order.photo_data.length]);
        }
        let sortOrder = Number(priorUploads.rows[0]?.max_sort ?? -1) + 1;
        for (const photo of optimizedPhotos) {
            await client.query(
                `INSERT INTO orders.fulfilment_photos
                    (fulfilment_id, file_data, mime_type, file_size_bytes, sort_order, photo_kind)
                 VALUES ($1,$2,$3,$4,$5,'upload')`,
                [ful.id, photo.buffer, photo.mime, photo.sizeBytes, sortOrder++]);
        }
        const totalPhotos = await client.query(
            `SELECT COUNT(*)::int AS count FROM orders.fulfilment_photos WHERE fulfilment_id=$1`,
            [ful.id]);
        if (!totalPhotos.rows[0]?.count) {
            throw fail(400, 'At least one server or uploaded order photo is required.');
        }

        await insertHistory(client, {
            fulfilmentId: ful.id,
            fromStage: existing?.stage || 'pending_send',
            toStage: 'sent_to_vendor',
            actor,
            reason: remark,
            metadata: { vendor_id: vendorId, uploaded_photos: optimizedPhotos.length, total_photos: totalPhotos.rows[0].count },
        });
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally { client.release(); }

    broadcastFulfilment([`vendor:${vendorId}`, 'staff:orders'], 'fulfilment.sent_to_vendor', order, ful);
    await deliverVendorNotification({ fulfilment: ful, order, vendor, kind: 'assigned', actor, remark });
    return getFulfilment({ user: actor, key });
};

/**
 * Change the vendor on an in-flight order (vendor is delaying). Removes it from
 * the old vendor (it disappears from their list) with a recorded reason, and
 * re-sends to the new vendor at 'sent_to_vendor'. Existing order photos are kept.
 */
export const reassignVendor = async ({ actor, key, newVendorId, reason }) => {
    await ensureSchema();
    if (!isInventoryActor(actor)) throw fail(403, 'Only the inventory team can change the vendor.');
    if (!newVendorId) throw fail(400, 'Select a new vendor.');
    if (!reason || String(reason).trim().length < 3) throw fail(400, 'A reason for changing the vendor is required.');

    const client = await pool.connect();
    let previousVendorId;
    let newVendor;
    let reassignedOrder;
    let reassignedFulfilment;
    try {
        await client.query('BEGIN');
        const nv = await client.query(`SELECT id, vendor_name, email, is_active FROM vendors.accounts WHERE id = $1 FOR SHARE`, [newVendorId]);
        newVendor = nv.rows[0];
        if (!newVendor) throw fail(404, 'New vendor not found.');
        if (newVendor.is_active === false) throw fail(409, 'That vendor is inactive.');

        const ful = await lockFulfilment(client, key);
        if (!ful) throw fail(404, 'This order has not been sent to a vendor yet.');
        if (!['sent_to_vendor', 'confirmed_by_vendor'].includes(ful.stage))
            throw fail(409, `Cannot change vendor: order is "${STAGE_DISPLAY[ful.stage]}".`);
        if (Number(ful.vendor_id) === Number(newVendorId)) throw fail(409, 'That vendor is already assigned.');

        previousVendorId = ful.vendor_id;
        const ov = await client.query(`SELECT vendor_name FROM vendors.accounts WHERE id = $1`, [previousVendorId]);
        const oldVendorName = ov.rows[0]?.vendor_name || `#${ful.vendor_id}`;
        const order = await loadOrder(client, key);
        if (!order) throw fail(404, 'Advance order not found.');
        reassignedOrder = order;
        const trimmed = String(reason).trim();

        const upd = await client.query(
            `UPDATE orders.advance_fulfilment
                SET vendor_id=$2, stage='sent_to_vendor', sent_at=NOW(),
                    confirmed_at=NULL, rejected_at=NULL, dispatched_at=NULL, vendor_remark=NULL,
                    notification_status='pending', notification_attempted_at=NULL,
                    notification_sent_at=NULL, notification_error=NULL, updated_at=NOW()
              WHERE id=$1 RETURNING *`,
            [ful.id, newVendorId]);
        const fresh = upd.rows[0];
        reassignedFulfilment = fresh;

        await insertHistory(client, {
            fulfilmentId: ful.id, fromStage: ful.stage, toStage: 'sent_to_vendor', eventType: 'vendor_reassigned', actor,
            reason: `Vendor changed from ${oldVendorName} to ${newVendor.vendor_name}: ${trimmed}`,
            metadata: { old_vendor_id: ful.vendor_id, new_vendor_id: newVendorId },
        });
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally { client.release(); }

    // Old vendor loses the order: it hears only which order left its queue —
    // no new vendor id, stage or customer data about an order it no longer owns.
    safeBroadcast([`vendor:${previousVendorId}`], {
        type: 'fulfilment.reassigned_away',
        payload: {
            fy_year: reassignedFulfilment.fy_year,
            branch_code: reassignedFulfilment.branch_code,
            order_id: reassignedFulfilment.order_id,
            order_no: reassignedOrder?.order_no ?? reassignedFulfilment.order_no,
        },
    });
    // The new vendor receives its projection; staff get the full, branch-scoped event.
    broadcastFulfilment([`vendor:${newVendorId}`, 'staff:orders'], 'fulfilment.reassigned',
        reassignedOrder, reassignedFulfilment);
    await deliverVendorNotification({
        fulfilment: reassignedFulfilment,
        order: reassignedOrder,
        vendor: newVendor,
        kind: 'reassigned',
        actor,
        remark: reassignedFulfilment.inventory_remark,
    });
    return getFulfilment({ user: actor, key });
};

/** Retry a failed/pending assignment email without changing lifecycle stage. */
export const resendVendorEmail = async ({ actor, key }) => {
    await ensureSchema();
    if (!isInventoryActor(actor)) throw fail(403, 'Only the inventory team can retry vendor email.');
    const client = await pool.connect();
    let ful;
    let order;
    let vendor;
    try {
        await client.query('BEGIN');
        ful = await lockFulfilment(client, key);
        if (!ful) throw fail(404, 'This order has not been sent to a vendor yet.');
        if (!ful.vendor_id) throw fail(409, 'This order has no assigned vendor.');
        if (!['sent_to_vendor', 'confirmed_by_vendor', 'rejected_by_vendor', 'dispatched'].includes(ful.stage)) {
            throw fail(409, `Email cannot be retried while the order is "${STAGE_DISPLAY[ful.stage]}".`);
        }
        order = await loadOrder(client, key);
        if (!order) throw fail(404, 'Advance order not found.');
        const v = await client.query(
            `SELECT id, vendor_name, email, is_active FROM vendors.accounts WHERE id=$1 FOR SHARE`,
            [ful.vendor_id]);
        vendor = v.rows[0];
        if (!vendor) throw fail(404, 'Assigned vendor not found.');
        if (vendor.is_active === false) throw fail(409, 'The assigned vendor is inactive.');
        const updated = await client.query(
            `UPDATE orders.advance_fulfilment
                SET notification_status='pending', notification_attempted_at=NULL,
                    notification_sent_at=NULL, notification_error=NULL, updated_at=NOW()
              WHERE id=$1 RETURNING *`,
            [ful.id]);
        ful = updated.rows[0];
        await insertHistory(client, {
            fulfilmentId: ful.id,
            fromStage: ful.stage,
            toStage: ful.stage,
            eventType: 'vendor_email_retry_queued',
            actor,
        });
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally { client.release(); }

    await deliverVendorNotification({
        fulfilment: ful,
        order,
        vendor,
        kind: 'assigned',
        actor,
        remark: ful.inventory_remark,
    });
    return getFulfilment({ user: actor, key });
};

/* A physical tag belongs to one live customer order or to one reflected
   vendor receipt, never to several, and an order never holds more tags than
   its pieces. Runs under the fulfilment row lock, before the stage moves. */
const assertTagsReceivableTx = async (client, ful, order, tags) => {
    // The same per-tag locks the vendor receipt reconciliation takes.
    await lockTagsTx(client, tags);
    const receipts = (await client.query(
        `SELECT to_regclass('inventory.stock_receipt_reconciliations') IS NOT NULL AS present`)).rows[0]?.present === true;
    const claimed = await client.query(
        `SELECT input.tag, 'advance_order' AS claim
           FROM unnest($2::text[]) AS input(tag)
          WHERE EXISTS (SELECT 1 FROM orders.fulfilment_tags ft
                          JOIN orders.advance_fulfilment f ON f.id = ft.fulfilment_id
                         WHERE ft.fulfilment_id<>$1 AND f.stage<>'cancelled' AND ${CURRENT_CYCLE_TAG_SQL}
                           AND UPPER(BTRIM(ft.tag_id))=UPPER(BTRIM(input.tag)))
         ${receipts ? `UNION ALL
         SELECT input.tag, 'stock_receipt' AS claim
           FROM unnest($2::text[]) AS input(tag)
          WHERE EXISTS (SELECT 1 FROM inventory.stock_receipt_reconciliations x
                         WHERE x.state='reflected' AND UPPER(BTRIM(x.stock_tag_id))=UPPER(BTRIM(input.tag)))` : ''}
          ORDER BY 2, 1`,
        [ful.id, tags]);
    const held = (claim) => claimed.rows.filter((row) => row.claim === claim).map((row) => row.tag);
    const onOrders = held('advance_order');
    if (onOrders.length) throw fail(409, `Tag ID already on another active advance order: ${onOrders.join(', ')}.`);
    const inStock = held('stock_receipt');
    if (inStock.length) throw fail(409, `Tag ID already received into stock against a vendor order: ${inStock.join(', ')}.`);

    const qty = Number(order?.qty);
    if (order?.qty != null && Number.isSafeInteger(qty) && qty > 0) {
        // Tags kept from an earlier, cancelled send cycle are history, not pieces of this cycle.
        const existing = await client.query(
            `SELECT ft.tag_id FROM orders.fulfilment_tags ft
               JOIN orders.advance_fulfilment f ON f.id = ft.fulfilment_id
              WHERE ft.fulfilment_id=$1 AND ${CURRENT_CYCLE_TAG_SQL}`,
            [ful.id]);
        const attached = new Set([
            ...existing.rows.map((row) => String(row.tag_id).trim().toUpperCase()),
            ...tags.map((tag) => tag.toUpperCase()),
        ]);
        if (attached.size > qty) {
            throw fail(409, `This order is for ${qty} pcs, but ${attached.size} Tag IDs would be attached: ${tags.join(', ')}.`);
        }
    }
};

/** HO receiving — record Tag ID(s), stage → received_at_ho. */
export const hoReceive = async ({ actor, key, tagIds = [], remark }) => {
    await ensureSchema();
    if (!isInventoryActor(actor)) throw fail(403, 'Only the inventory team can confirm HO receiving.');
    // Case and surrounding spaces do not make a different physical tag.
    const byIdentity = new Map();
    for (const raw of tagIds || []) {
        const tag = String(raw).trim();
        if (tag && !byIdentity.has(tag.toUpperCase())) byIdentity.set(tag.toUpperCase(), tag);
    }
    const tags = [...byIdentity.values()];
    if (!tags.length) throw fail(400, 'Enter at least one Tag ID.');

    return transition(key, actor, {
        allow: ['confirmed_by_vendor', 'dispatched'],
        toStage: 'received_at_ho', stampCol: 'ho_received_at',
        guard: (client, ful, order) => assertTagsReceivableTx(client, ful, order, tags),
        extra: async (client, ful) => {
            // One statement. A tag already on this order in another spelling is not
            // attached twice. A tag kept from an earlier send cycle is entered again
            // for this cycle, so its arrival and branch confirmation start afresh.
            await client.query(
                `WITH incoming AS (
                      SELECT input.tag, UPPER(BTRIM(input.tag)) AS identity FROM unnest($2::text[]) AS input(tag)),
                 renewed AS (
                      UPDATE orders.fulfilment_tags ft
                         SET entered_at=NOW(), entered_by_type=$3::text, entered_by_id=$4::integer, entered_by_name=$5::text,
                             arrival_snapshot_date=NULL, arrival_age_ho=NULL, arrival_no_daydiff=NULL, bm_confirmed_at=NULL
                        FROM orders.advance_fulfilment f, incoming
                       WHERE ft.fulfilment_id=$1::bigint AND f.id=ft.fulfilment_id AND NOT ${CURRENT_CYCLE_TAG_SQL}
                         AND UPPER(BTRIM(ft.tag_id))=incoming.identity
                      RETURNING ft.id)
                 INSERT INTO orders.fulfilment_tags (fulfilment_id, tag_id, entered_by_type, entered_by_id, entered_by_name)
                 SELECT $1::bigint, incoming.tag, $3::text, $4::integer, $5::text FROM incoming
                  WHERE NOT EXISTS (SELECT 1 FROM orders.fulfilment_tags e
                                     WHERE e.fulfilment_id=$1::bigint AND UPPER(BTRIM(e.tag_id))=incoming.identity)
                 ON CONFLICT (fulfilment_id, tag_id) DO NOTHING`,
                [ful.id, tags, actorType(actor), actor?.sub ?? null, actor?.full_name ?? null]);
        },
        eventType: 'tag_added', reason: remark || null, metadata: { tag_ids: tags },
        channels: (ful) => [`vendor:${ful.vendor_id}`, 'staff:orders'],
    });
};

/** Ship to showroom — stage → sent_to_showroom. */
export const sendToShowroom = async ({ actor, key, remark }) => {
    if (!isInventoryActor(actor)) throw fail(403, 'Only the inventory team can send to the showroom.');
    return transition(key, actor, {
        allow: ['received_at_ho'], toStage: 'sent_to_showroom', stampCol: 'showroom_sent_at',
        reason: remark || null, channels: (ful) => ['staff:orders'],
    });
};

/** Branch Manager confirms showroom receiving — stage → received_at_showroom. */
export const branchReceive = async ({ actor, key }) => {
    return transition(key, actor, {
        allow: ['sent_to_showroom'], toStage: 'received_at_showroom', stampCol: 'showroom_received_at',
        access: (user, order, ful) => {
            if (isInventoryActor(user)) return;
            const ids = Array.isArray(user.branch_ids) ? user.branch_ids.map(Number) : [];
            if (['branch_manager', 'manager', 'floor_manager'].includes(user.role) && ful.dest_branch_id && ids.includes(Number(ful.dest_branch_id))) return;
            throw fail(403, 'Only the destination branch manager can confirm receiving.');
        },
        /* Only this send cycle's tags arrive now; a tag kept from an earlier,
           cancelled cycle keeps its own (or no) confirmation. */
        extra: async (client, ful) => {
            await client.query(
                `UPDATE orders.fulfilment_tags ft SET bm_confirmed_at=NOW()
                   FROM orders.advance_fulfilment f
                  WHERE ft.fulfilment_id=$1 AND f.id=ft.fulfilment_id AND ${CURRENT_CYCLE_TAG_SQL}`,
                [ful.id]);
        },
        channels: (ful) => ['staff:orders'],
    });
};

export const markDelivered = async ({ actor, key }) => {
    if (!isInventoryActor(actor)) throw fail(403, 'Only the inventory team can mark delivered.');
    return transition(key, actor, { allow: ['received_at_showroom'], toStage: 'delivered', stampCol: 'delivered_at', channels: () => ['staff:orders'] });
};

/**
 * Cancel an advance order (inventory/admin).
 *
 * Before dispatch a reason is enough. Once the piece has left the vendor
 * (POST_DISPATCH_CANCEL_STAGES) the owner's OQ-11 rule applies: the caller
 * must say what happened to the piece (ADVANCE_CANCEL_DISPOSITIONS) and give
 * a 3–200 character reference — 400 CANCEL_DISPOSITION_REQUIRED /
 * CANCEL_DISPOSITION_REFERENCE_REQUIRED otherwise. The decision is taken on
 * the row read FOR UPDATE, so a stage that moved since the caller looked is
 * judged as it is now. A disposition sent for an order that is no longer past
 * dispatch is 409 CANCEL_DISPOSITION_NOT_APPLICABLE. The history row keeps
 * the disposition, its reference and the current send cycle's Tag IDs; the
 * tags stay attached as history and no longer hold the physical tag.
 */
export const cancel = async ({ actor, key, reason, disposition = null, dispositionReference = null }) => {
    if (!isInventoryActor(actor)) throw fail(403, 'Only the inventory team can cancel.');
    if (!reason || String(reason).trim().length < 3) throw fail(400, 'A cancellation reason is required.');
    const chosen = optionalText(disposition);
    if (chosen && !Object.hasOwn(ADVANCE_CANCEL_DISPOSITIONS, chosen)) {
        throw fail(400, 'Choose what happened to the piece: returned to vendor, kept at HO or moved to showroom stock.',
            'CANCEL_DISPOSITION_INVALID', { allowed: Object.keys(ADVANCE_CANCEL_DISPOSITIONS) });
    }
    const reference = optionalText(dispositionReference);
    if (reference && !referenceLengthOk(reference)) {
        throw fail(400, `Enter the disposition reference in ${REFERENCE_MIN_LENGTH} to ${REFERENCE_MAX_LENGTH} characters.`,
            'CANCEL_DISPOSITION_REFERENCE_INVALID', { min_length: REFERENCE_MIN_LENGTH, max_length: REFERENCE_MAX_LENGTH });
    }
    let closure = { disposition: null, reference: null, tags: [] };
    return transition(key, actor, {
        allow: CANCELLABLE_STAGES,
        toStage: 'cancelled', stampCol: 'cancelled_at', reason: String(reason).trim(),
        guard: async (client, ful) => {
            if (!POST_DISPATCH_CANCEL_STAGES.includes(ful.stage)) {
                if (chosen || reference) {
                    throw fail(409, `This order is "${STAGE_DISPLAY[ful.stage]}", so the piece has not left the vendor and no disposition is recorded. Refresh the order.`,
                        'CANCEL_DISPOSITION_NOT_APPLICABLE', { stage: ful.stage });
                }
                return;
            }
            if (!chosen) {
                throw fail(400, `This order is "${STAGE_DISPLAY[ful.stage]}". Say what happened to the piece: returned to vendor, kept at HO or moved to showroom stock.`,
                    'CANCEL_DISPOSITION_REQUIRED', { stage: ful.stage, allowed: Object.keys(ADVANCE_CANCEL_DISPOSITIONS) });
            }
            if (!reference) {
                throw fail(400, 'Enter the reference for this disposition, such as the return challan, HO stock entry or transfer number.',
                    'CANCEL_DISPOSITION_REFERENCE_REQUIRED', { stage: ful.stage, min_length: REFERENCE_MIN_LENGTH, max_length: REFERENCE_MAX_LENGTH });
            }
            closure = { disposition: chosen, reference, tags: await currentCycleTagsTx(client, ful.id) };
        },
        extra: async (client, fresh) => {
            await client.query(
                `UPDATE orders.advance_fulfilment SET cancel_disposition=$2, cancel_disposition_reference=$3 WHERE id=$1`,
                [fresh.id, closure.disposition, closure.reference]);
        },
        metadata: (ful) => (closure.disposition ? {
            disposition: closure.disposition,
            disposition_label: ADVANCE_CANCEL_DISPOSITIONS[closure.disposition],
            disposition_reference: closure.reference,
            cancelled_from: ful.stage,
            tag_ids: closure.tags,
        } : null),
        channels: (ful) => [`vendor:${ful.vendor_id}`, 'staff:orders'],
    });
};

/**
 * Admin-only: close an order outside the workflow, from any stage but
 * 'delivered' (a legacy / pre-system order has no fulfilment row and is
 * implicitly 'pending_send').
 *
 * Owner decision OQ-11 (sixth batch): allowed only with a receipt reference.
 * A note of at least 10 characters says why (422 MARK_DONE_NOTE_REQUIRED,
 * checked before any connection); a missing receipt reference is 409
 * MARK_DONE_RECEIPT_REFERENCE_REQUIRED, naming the stage the order is at.
 * It stays a 'direct_done' history event (with the reference, the stage it
 * left and that cycle's Tag IDs), which the exception queue lists.
 */
export const markDoneDirect = async ({ actor, key, note, receiptReference = null }) => {
    if (!['super_admin', 'admin'].includes(actor?.role)) throw fail(403, 'Only an admin can directly mark an order done.');
    const reason = String(note ?? '').trim();
    if (reason.length < MARK_DONE_NOTE_MIN_LENGTH) {
        throw fail(422, 'Explain why this order is being closed outside the workflow.',
            'MARK_DONE_NOTE_REQUIRED', { min_length: MARK_DONE_NOTE_MIN_LENGTH });
    }
    if (reason.length > 1000) throw fail(422, 'The note cannot exceed 1000 characters.', 'MARK_DONE_NOTE_TOO_LONG', { max_length: 1000 });
    const reference = optionalText(receiptReference);
    if (reference && !referenceLengthOk(reference)) {
        throw fail(422, `Enter the receipt reference in ${REFERENCE_MIN_LENGTH} to ${REFERENCE_MAX_LENGTH} characters.`,
            'RECEIPT_REFERENCE_INVALID', { min_length: REFERENCE_MIN_LENGTH, max_length: REFERENCE_MAX_LENGTH });
    }
    await ensureSchema();
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const order = await loadOrder(client, key);
        if (!order) throw fail(404, 'Advance order not found.');
        const existing = await lockFulfilment(client, key);
        const fromStage = existing?.stage || 'pending_send';
        if (fromStage === 'delivered') throw fail(409, 'Order is already marked delivered.');
        if (!reference) {
            throw fail(409, `This order is "${STAGE_DISPLAY[fromStage]}". An admin can mark it done outside the workflow only with a receipt reference, such as the delivery receipt or bill number.`,
                'MARK_DONE_RECEIPT_REFERENCE_REQUIRED', { stage: fromStage, min_length: REFERENCE_MIN_LENGTH, max_length: REFERENCE_MAX_LENGTH });
        }
        let ful;
        let tags = [];
        if (!existing) {
            const destBranchId = order._branch_id ?? await resolveBranchId(client, key.branch_code);
            const ins = await client.query(
                `INSERT INTO orders.advance_fulfilment
                    (fy_year, branch_code, order_id, order_no, cnno, stage, dest_branch_id, delivered_at,
                     inventory_remark, done_receipt_reference, created_by_type, created_by_id, created_by_name)
                 VALUES ($1,$2,$3,$4,$5,'delivered',$6,NOW(),$7,$8,$9,$10,$11) RETURNING *`,
                [key.fy_year, key.branch_code, key.order_id, order.order_no, order.cnno, destBranchId,
                 reason, reference, actorType(actor), actor?.sub ?? null, actor?.full_name ?? null]);
            ful = ins.rows[0];
        } else {
            tags = await currentCycleTagsTx(client, existing.id);
            const upd = await client.query(
                `UPDATE orders.advance_fulfilment
                    SET stage='delivered', delivered_at=NOW(), done_receipt_reference=$2, updated_at=NOW()
                  WHERE id=$1 AND stage=$3 RETURNING *`,
                [existing.id, reference, existing.stage]);
            if (!upd.rowCount) throw fail(409, 'This order changed while it was being closed. Refresh and try again.');
            ful = upd.rows[0];
        }
        await insertHistory(client, {
            fulfilmentId: ful.id, fromStage, toStage: 'delivered', eventType: 'direct_done', actor, reason,
            metadata: { receipt_reference: reference, from_stage: fromStage, tag_ids: tags },
        });
        await client.query('COMMIT');
        broadcastFulfilment(['staff:orders'], 'fulfilment.delivered', order, ful);
        return getFulfilment({ user: actor, key });
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally { client.release(); }
};

/* ═══════════════════════ VENDOR transitions ═══════════════════════ */

export const vendorConfirm = async ({ actor, key }) =>
    transition(key, actor, {
        allow: ['sent_to_vendor'], toStage: 'confirmed_by_vendor', stampCol: 'confirmed_at',
        access: assertVendorOwns, channels: (ful) => [`vendor:${ful.vendor_id}`, 'staff:orders'],
    });

export const vendorReject = async ({ actor, key, reason }) => {
    if (!reason || String(reason).trim().length < 3) throw fail(400, 'A rejection reason is required.');
    return transition(key, actor, {
        allow: ['sent_to_vendor'], toStage: 'rejected_by_vendor', stampCol: 'rejected_at',
        reason: String(reason).trim(), access: assertVendorOwns,
        extra: async (client, ful) => { await client.query(`UPDATE orders.advance_fulfilment SET vendor_remark=$2 WHERE id=$1`, [ful.id, String(reason).trim()]); },
        channels: (ful) => [`vendor:${ful.vendor_id}`, 'staff:orders'],
    });
};

export const vendorDispatch = async ({ actor, key, remark }) =>
    transition(key, actor, {
        allow: ['confirmed_by_vendor'], toStage: 'dispatched', stampCol: 'dispatched_at', reason: remark || null,
        access: assertVendorOwns,
        extra: async (client, ful) => { if (remark) await client.query(`UPDATE orders.advance_fulfilment SET vendor_remark=$2 WHERE id=$1`, [ful.id, String(remark).trim()]); },
        channels: (ful) => [`vendor:${ful.vendor_id}`, 'staff:orders'],
    });

function assertVendorOwns(user, order, ful) {
    if (user?.role !== 'vendor' || Number(ful?.vendor_id) !== Number(user?.sub)) throw fail(403, 'Not your order.');
}

/* ═══════════════════════ generic transition core ═══════════════════════
   `metadata` is an object, or a function of the locked row evaluated after
   the guard and the extra write (so a guard can supply what it read). */
async function transition(key, actor, { allow, toStage, stampCol, reason = null, eventType = 'stage_change', metadata = null, access, guard, extra, channels }) {
    await ensureSchema();
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const ful = await lockFulfilment(client, key);
        if (!ful) throw fail(404, 'This order has not been sent to a vendor yet.');
        const order = await loadOrder(client, key);
        (access || assertOrderAccess)(actor, order, ful);
        if (!allow.includes(ful.stage)) throw fail(409, `Cannot do that: order is "${STAGE_DISPLAY[ful.stage]}".`);
        // A guard refuses the move before the stage changes.
        if (guard) await guard(client, ful, order);

        const upd = await client.query(
            `UPDATE orders.advance_fulfilment SET stage=$2, ${stampCol}=NOW(), updated_at=NOW() WHERE id=$1 RETURNING *`,
            [ful.id, toStage]);
        const fresh = upd.rows[0];
        if (extra) await extra(client, fresh);
        const historyMetadata = typeof metadata === 'function' ? metadata(ful, order) : metadata;
        await insertHistory(client, { fulfilmentId: ful.id, fromStage: ful.stage, toStage, eventType, actor, reason, metadata: historyMetadata });
        await client.query('COMMIT');
        broadcastFulfilment((channels ? channels(fresh) : ['staff:orders']), `fulfilment.${toStage}`, order, fresh);
        return getFulfilment({ user: actor, key });
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally { client.release(); }
}

/* ═══════════════════════ reads ═══════════════════════ */

/** Fill tag arrival from inventory.stock_snapshots for every open fulfilment
 *  (a destination branch set, stage neither cancelled nor delivered): each
 *  pending tag's first appearance at its order's destination branch, dated
 *  snapshot_date - AGE_HO (no-day-difference = AGE_HO 0). Rows whose AGE_HO is
 *  not a plain non-negative integer are ignored.
 *
 *  One set-based UPDATE for all open orders, run by the advance-orders cron
 *  after each successful sync (cron/advanceOrdersDaily.js), so the detail read
 *  (getFulfilment) performs no writes for staff or vendors.
 *  @returns {Promise<number>} tags whose arrival was filled */
export const refreshOpenTagArrivals = async () => {
    await ensureSchema();
    const { rowCount } = await pool.query(
        `UPDATE orders.fulfilment_tags t
            SET arrival_snapshot_date = (first_seen.snapshot_date - first_seen.age_ho)::date,
                arrival_age_ho = first_seen.age_ho,
                arrival_no_daydiff = (first_seen.age_ho = 0)
           FROM (SELECT DISTINCT ON (p.id) p.id AS tag_row_id, ss.snapshot_date, ss."AGE_HO"::int AS age_ho
                   FROM orders.fulfilment_tags p
                   JOIN orders.advance_fulfilment f ON f.id = p.fulfilment_id
                   JOIN inventory.stock_snapshots ss ON ss._branch_id = f.dest_branch_id AND ss._tag_id = p.tag_id
                  WHERE p.arrival_snapshot_date IS NULL
                    AND f.dest_branch_id IS NOT NULL
                    AND f.stage NOT IN ('cancelled', 'delivered')
                    AND ss."AGE_HO" ~ '^[0-9]{1,9}$'
                  ORDER BY p.id, ss.snapshot_date) first_seen
          WHERE t.id = first_seen.tag_row_id AND t.arrival_snapshot_date IS NULL`);
    return rowCount ?? 0;
};

/* A tag entered before the order's latest send belongs to an earlier,
   cancelled send cycle (CURRENT_CYCLE_TAG_SQL, evaluated on the row just
   read). The detail lists it as history, labelled, never as a piece of the
   current cycle. */
const labelTagCycles = (tags, sentAt) => {
    const sent = sentAt ? new Date(sentAt).getTime() : null;
    return tags.map((tag) => {
        const entered = tag.entered_at ? new Date(tag.entered_at).getTime() : null;
        const current = sent == null || !Number.isFinite(sent) || entered == null || !Number.isFinite(entered) || entered >= sent;
        return { ...tag, current_cycle: current };
    });
};

/* What the viewer may do to close this order late, and what each needs. The
   drawer draws its cancel and mark-done forms from this; the mutations
   re-check the same rules on the row read FOR UPDATE. */
const closurePolicy = (stage, user) => {
    const cancellable = isInventoryActor(user) && CANCELLABLE_STAGES.includes(stage);
    const postDispatch = POST_DISPATCH_CANCEL_STAGES.includes(stage);
    return {
        can_cancel: cancellable,
        cancel_requires_disposition: cancellable && postDispatch,
        dispositions: Object.entries(ADVANCE_CANCEL_DISPOSITIONS).map(([value, label]) => ({ value, label })),
        /* Offered in the drawer. The service still accepts a cancelled order
           (pre-W9-06 behaviour); the drawer re-sends a cancelled order instead. */
        can_mark_done: ['super_admin', 'admin'].includes(user?.role) && !['delivered', 'cancelled'].includes(stage),
        mark_done_requires_receipt_reference: true,
        mark_done_note_min_length: MARK_DONE_NOTE_MIN_LENGTH,
        reference_min_length: REFERENCE_MIN_LENGTH,
        reference_max_length: REFERENCE_MAX_LENGTH,
    };
};

/** Full detail for one order: snapshot fields + fulfilment + photos + tags + timeline. */
export const getFulfilment = async ({ user, key }) => {
    await ensureSchema();
    const oRes = await pool.query(
        `SELECT branch_code, order_no, fy_year, order_date, delivery_date, product_name AS product,
                goldrate, rate_freeze, total_order_wt, size, making_per, weight_range, qty, tag_id_no,
                src_vendor_name, src_vendor_tag, rso_name, emp_code, rso_key, _branch_id, status, image_status,
                (CASE WHEN photo_data IS NOT NULL THEN id ELSE NULL END) AS photo_id,
                first_seen_at, (first_seen_at + INTERVAL '24 hours') AS send_due_at,
                NULL::text AS customer_name, NULL::text AS mobile, NULL::text AS cnno, NULL::numeric AS balance_amount
           FROM orders.advance_order_detail WHERE branch_code=$1 AND order_no=$2::text LIMIT 1`,
        [key.branch_code, String(key.order_id)]);
    const ord = oRes.rows[0] || null;

    const fRes = await pool.query(
        `SELECT f.*, v.vendor_name, b.name AS dest_branch_name
           FROM orders.advance_fulfilment f
           LEFT JOIN vendors.accounts v ON v.id = f.vendor_id
           -- HISTORICAL join: the destination showroom recorded on this order, even if it has since closed (no is_active filter).
           LEFT JOIN core.branches b ON b.id = f.dest_branch_id
          WHERE f.fy_year=$1 AND f.branch_code=$2 AND f.order_id=$3 LIMIT 1`,
        [key.fy_year, key.branch_code, key.order_id]);
    const fulRaw = fRes.rows[0] || null;

    assertOrderAccess(user, ord, fulRaw);
    const ful = decorateFulfilment(fulRaw, ord);
    if (ord) {
        ord.source_product_name = ord.product;
        ord.product = effectiveProduct(ord, fulRaw);
    }

    let photos = [], tags = [], timeline = [];
    if (ful) {
        /* A read never writes: tag arrival is filled by refreshOpenTagArrivals
           from the advance-orders cron, after each successful sync. */
        photos = (await pool.query(
            `SELECT id, mime_type, sort_order, photo_kind
               FROM orders.fulfilment_photos
              WHERE fulfilment_id=$1
              ORDER BY (photo_kind='reference') DESC, sort_order, id`,
            [ful.id])).rows;
        tags   = labelTagCycles(
            (await pool.query(`SELECT id, tag_id, entered_at, entered_by_name, arrival_snapshot_date, arrival_age_ho, arrival_no_daydiff, bm_confirmed_at FROM orders.fulfilment_tags WHERE fulfilment_id=$1 ORDER BY entered_at`, [ful.id])).rows,
            fulRaw.sent_at);
        timeline = (await pool.query(
            `SELECT id, event_type, from_stage, to_stage, actor_type, actor_name, actor_role, reason, metadata_json, created_at
               FROM orders.fulfilment_history WHERE fulfilment_id=$1 ORDER BY created_at ASC, id ASC`, [ful.id])).rows;
    }
    const referencePhoto = photos.find((photo) => photo.photo_kind === 'reference');
    const specifications = specificationsFromRow(fulRaw);
    const stage = ful?.stage || 'pending_send';
    return projectFulfilmentDetail({
        order: ord,
        fulfilment: ful,
        stage,
        closure_policy: closurePolicy(stage, user),
        cancel_disposition: fulRaw?.cancel_disposition || null,
        cancel_disposition_label: fulRaw?.cancel_disposition ? (ADVANCE_CANCEL_DISPOSITIONS[fulRaw.cancel_disposition] || fulRaw.cancel_disposition) : null,
        cancel_disposition_reference: fulRaw?.cancel_disposition_reference || null,
        done_receipt_reference: fulRaw?.done_receipt_reference || null,
        earlier_cycle_tag_count: tags.filter((tag) => tag.current_cycle === false).length,
        product_name: effectiveProduct(ord, fulRaw),
        source_product_name: ord?.source_product_name || null,
        category: fulRaw?.requested_category || null,
        specifications,
        photos,
        reference_photo_id: referencePhoto?.id || null,
        photo_count: photos.length,
        notification_status: fulRaw?.notification_status || null,
        notification_sent_at: fulRaw?.notification_sent_at || null,
        notification_error: fulRaw?.notification_error || null,
        tags,
        timeline,
    }, user);
};

/** Active vendors for the send-to-vendor picker. */
export const listActiveVendors = async () => {
    await ensureSchema();
    const r = await pool.query(
        `SELECT id, vendor_name, main_categories FROM vendors.accounts WHERE is_active IS NOT FALSE ORDER BY vendor_name`);
    return r.rows;
};

/** One immutable fulfilment photo, ownership-scoped before bytes are returned. */
export const getPhoto = async ({ photoId, user }) => {
    if (!Number.isFinite(photoId) || photoId <= 0) throw fail(400, 'Invalid photo id.');
    const r = await pool.query(
        `SELECT p.file_data, p.mime_type,
                f.vendor_id, f.dest_branch_id,
                o._branch_id, o.rso_key
           FROM orders.fulfilment_photos p
           JOIN orders.advance_fulfilment f ON f.id = p.fulfilment_id
           LEFT JOIN orders.advance_order_detail o
             ON o.branch_code = f.branch_code AND o.order_no = f.order_no
          WHERE p.id=$1
          LIMIT 1`,
        [photoId]);
    const row = r.rows[0];
    if (!row) return null;
    assertOrderAccess(user, { _branch_id: row._branch_id, rso_key: row.rso_key }, row);
    return { file_data: row.file_data, mime_type: row.mime_type };
};

/** Live pre-send source photo, also scoped by staff branch/RSO or assigned vendor. */
export const getOrderReferencePhoto = async ({ detailId, user }) => {
    if (!Number.isFinite(detailId) || detailId <= 0) throw fail(400, 'Invalid photo id.');
    const r = await pool.query(
        `SELECT o.photo_data, o.photo_mime, o._branch_id, o.rso_key,
                f.vendor_id, f.dest_branch_id
           FROM orders.advance_order_detail o
           LEFT JOIN LATERAL (
                SELECT af.vendor_id, af.dest_branch_id
                  FROM orders.advance_fulfilment af
                 WHERE af.branch_code=o.branch_code AND af.order_no=o.order_no
                 ORDER BY af.fy_year DESC, af.id DESC LIMIT 1
           ) f ON TRUE
          WHERE o.id=$1 AND o.photo_data IS NOT NULL
          LIMIT 1`,
        [detailId]);
    const row = r.rows[0];
    if (!row) return null;
    assertOrderAccess(user, { _branch_id: row._branch_id, rso_key: row.rso_key }, row);
    return { photo_data: row.photo_data, photo_mime: row.photo_mime };
};

// A vendor's involvement ends when HO receives the goods. This single mapping
// drives both the on-screen register and its export so their queues cannot drift.
const VENDOR_STAGES_BY_STATUS = Object.freeze({
    confirm:  Object.freeze(['sent_to_vendor']),
    dispatch: Object.freeze(['confirmed_by_vendor']),
    active:   Object.freeze(['sent_to_vendor', 'confirmed_by_vendor']),
    history:  Object.freeze(['rejected_by_vendor', 'dispatched']),
    all:      Object.freeze(['sent_to_vendor', 'confirmed_by_vendor', 'rejected_by_vendor', 'dispatched']),
});
const VENDOR_EXPORT_STATUSES = new Set(['confirm', 'dispatch', 'history', 'all']);

const VENDOR_FULFILMENT_COLUMNS = `
    SELECT f.id, f.fy_year, f.branch_code, f.order_id, f.stage, f.order_no,
           f.sent_at, f.confirmed_at, f.rejected_at, f.dispatched_at,
           f.inventory_remark,
           f.requested_category, f.gross_weight_min, f.gross_weight_max,
           f.net_weight_min, f.net_weight_max, f.gold_carat, f.diamond_color,
           f.diamond_clarity, f.gold_color, f.diamond_carat_min, f.diamond_carat_max,
           COALESCE(f.requested_product_name, o.product_name) AS product,
           o.order_date, o.delivery_date, o.total_order_wt, o.weight_range, o.size, o.qty,
           b.name AS dest_branch_name,
           (SELECT COUNT(*)::int FROM orders.fulfilment_photos p WHERE p.fulfilment_id = f.id) AS photo_count,
           (SELECT MIN(p.id) FROM orders.fulfilment_photos p
             WHERE p.fulfilment_id=f.id AND p.photo_kind='reference') AS reference_photo_id
      FROM orders.advance_fulfilment f`;
const VENDOR_FULFILMENT_JOINS = `
      LEFT JOIN orders.advance_order_detail o ON o.branch_code = f.branch_code AND o.order_no = f.order_no
      -- HISTORICAL join: the destination showroom recorded on each order, even if it has since closed (no is_active filter).
      LEFT JOIN core.branches b ON b.id = f.dest_branch_id`;
const VENDOR_FULFILMENT_ORDER = `
     ORDER BY (f.stage='sent_to_vendor') DESC,
              (f.stage='confirmed_by_vendor') DESC,
              f.sent_at DESC NULLS LAST`;

const escapeLike = (text) => text.replace(/[\\%_]/g, (character) => `\\${character}`);

/**
 * Vendor register filters, shared by the paged list and the export (W6-04):
 *   q     — order number, product or showroom (code or name), across every page
 *   month — YYYY-MM, the IST calendar month the order was sent to the vendor
 */
export const normalizeVendorRegisterFilters = ({ q = '', month = '' } = {}) => {
    const search = String(q ?? '').trim().slice(0, 100);
    const rawMonth = String(month ?? '').trim();
    if (rawMonth && !/^\d{4}-(0[1-9]|1[0-2])$/.test(rawMonth)) {
        throw fail(400, 'Choose the month as YYYY-MM.', 'VENDOR_REGISTER_MONTH_INVALID');
    }
    return { q: search || null, month: rawMonth || null };
};

/* WHERE for the vendor register: always the vendor and the tab's stages
   ($1, $2); search and month append their own parameters after them. */
const vendorRegisterWhere = ({ vendorId, stages, filters = {} }) => {
    const params = [vendorId, stages];
    const where = ['f.vendor_id = $1', 'f.stage = ANY($2::text[])'];
    let needsJoins = false;
    if (filters.q) {
        params.push(`%${escapeLike(filters.q)}%`);
        const pattern = `$${params.length}`;
        where.push(`(f.order_no ILIKE ${pattern} OR COALESCE(f.requested_product_name, o.product_name) ILIKE ${pattern}
                     OR f.branch_code ILIKE ${pattern} OR b.name ILIKE ${pattern})`);
        needsJoins = true;
    }
    if (filters.month) {
        params.push(`${filters.month}-01`);
        const start = `$${params.length}::date`;
        where.push(`f.sent_at >= (${start}::timestamp AT TIME ZONE 'Asia/Kolkata')
                AND f.sent_at < ((${start} + INTERVAL '1 month') AT TIME ZONE 'Asia/Kolkata')`);
    }
    return { params, whereSql: `\n     WHERE ${where.join(' AND ')}`, needsJoins };
};

const vendorIdFromUser = (user) => {
    if (user?.role !== 'vendor') throw fail(403, 'Vendor only.');
    const vendorId = Number(user.sub);
    if (!Number.isSafeInteger(vendorId) || vendorId <= 0) throw fail(403, 'Vendor account is invalid.');
    return vendorId;
};

const vendorStages = (status, { exportOnly = false } = {}) => {
    const normalized = String(status || 'confirm').trim().toLowerCase();
    if (exportOnly && !VENDOR_EXPORT_STATUSES.has(normalized)) {
        throw fail(400, 'Select a valid export status.');
    }
    return {
        status: VENDOR_STAGES_BY_STATUS[normalized] ? normalized : 'confirm',
        stages: VENDOR_STAGES_BY_STATUS[normalized] || VENDOR_STAGES_BY_STATUS.confirm,
    };
};

const decorateVendorFulfilment = (row) => ({
    ...row,
    category: row.requested_category || null,
    specifications: specificationsFromRow(row),
});

const queryVendorFulfilmentRows = async ({ vendorId, stages, filters = {}, limit = null, offset = null }) => {
    const paged = Number.isSafeInteger(limit) && limit > 0;
    const { params, whereSql } = vendorRegisterWhere({ vendorId, stages, filters });
    let sql = `${VENDOR_FULFILMENT_COLUMNS}${VENDOR_FULFILMENT_JOINS}${whereSql}${VENDOR_FULFILMENT_ORDER}`;
    if (paged) {
        params.push(limit, Math.max(0, Number(offset) || 0));
        sql += `\n     LIMIT $${params.length - 1} OFFSET $${params.length}`;
    }
    const result = await pool.query(sql, params);
    return result.rows.map(decorateVendorFulfilment);
};

/** A vendor's own fulfilments (assigned to them), paged at the controller
 *  boundary. `q` and `month` (normalizeVendorRegisterFilters) search every
 *  page; the total counts the same filtered set. */
export const listVendorFulfilments = async ({
    user,
    status = 'confirm',
    page = 1,
    perPage = PAGINATION_PAGE_SIZE,
    q = '',
    month = '',
}) => {
    const vendorId = vendorIdFromUser(user);
    const filters = normalizeVendorRegisterFilters({ q, month });
    await ensureSchema();
    const { stages } = vendorStages(status);
    const safePage = Math.max(1, Number(page) || 1);
    const safePerPage = Math.max(1, Number(perPage) || PAGINATION_PAGE_SIZE);
    const offset = (safePage - 1) * safePerPage;
    const count = vendorRegisterWhere({ vendorId, stages, filters });
    const [countResult, rows] = await Promise.all([
        pool.query(
            `SELECT COUNT(*)::int AS total
               FROM orders.advance_fulfilment f${count.needsJoins ? VENDOR_FULFILMENT_JOINS : ''}${count.whereSql}`,
            count.params,
        ),
        queryVendorFulfilmentRows({ vendorId, stages, filters, limit: safePerPage, offset }),
    ]);
    const total = Number(countResult.rows[0]?.total) || 0;
    return {
        rows,
        total,
        page: safePage,
        perPage: safePerPage,
        pages: Math.max(1, Math.ceil(total / safePerPage)),
        filters: { q: filters.q, month: filters.month },
    };
};

const safeExcelText = (value) => {
    const text = String(value ?? '').replace(/\u0000/g, '');
    return /^[\u0001-\u0020\u00a0]*[=+\-@]/u.test(text) ? `'${text}` : text;
};

const formatIstDate = (value) => {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
    }).format(date);
};

const formatIstDateTime = (value) => {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
    }).format(date);
};

const categoryDisplay = (category) => ({
    pjws: 'PJWS Jewellery',
    antique: 'PJWS Jewellery',
    gold_plain: 'Gold Plain',
    diamond: 'Diamond',
}[category] || category || '');

const rangeText = (label, min, max, unit) => (
    min != null && max != null ? `${label} ${Number(min)}-${Number(max)} ${unit}` : ''
);

const specificationText = (row) => {
    const specs = row.specifications || {};
    if (row.category === 'pjws' || row.category === 'antique') {
        return [
            rangeText('Gross', specs.grossWeightMin, specs.grossWeightMax, 'g'),
            rangeText('Net', specs.netWeightMin, specs.netWeightMax, 'g'),
        ].filter(Boolean).join('; ');
    }
    if (row.category === 'gold_plain') {
        return rangeText('Net', specs.netWeightMin, specs.netWeightMax, 'g');
    }
    if (row.category === 'diamond') {
        return [
            specs.goldCarat ? `Gold ${specs.goldCarat}` : '',
            [specs.diamondColor, specs.clarity].filter(Boolean).length
                ? `Diamond ${[specs.diamondColor, specs.clarity].filter(Boolean).join('/')}`
                : '',
            specs.goldColor ? `Gold colour ${specs.goldColor}` : '',
            rangeText('Diamond', specs.diamondCaratMin, specs.diamondCaratMax, 'ct'),
        ].filter(Boolean).join('; ');
    }
    return '';
};

const financialYearText = (value) => {
    const year = Number(value);
    return Number.isSafeInteger(year) && year > 0
        ? `${year}-${String(year + 1).slice(-2)}`
        : safeExcelText(value);
};

const istDateStamp = (value = new Date()) => {
    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).formatToParts(value);
    const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return `${byType.year}-${byType.month}-${byType.day}`;
};

/* Vendor-facing names of the register tabs, for the export's Report info sheet. */
const VENDOR_STATUS_LABELS = Object.freeze({
    confirm: 'To confirm (sent to you)',
    dispatch: 'To dispatch (confirmed by you)',
    history: 'History (rejected or dispatched)',
    all: 'All (to confirm, to dispatch, rejected and dispatched)',
});

/** Full, unpaged XLSX register containing only the signed-in vendor's safe fields.
 *  A 'Report info' sheet comes first (SEC-19). It names only what the vendor
 *  already sees: the register tab, their own-orders scope and the time of
 *  generation; no internal source or sync details. */
export const exportVendorFulfilmentsXlsx = async ({ user, status = 'confirm', q = '', month = '', generatedAt = new Date() } = {}) => {
    const vendorId = vendorIdFromUser(user);
    const filter = vendorStages(status, { exportOnly: true });
    const filters = normalizeVendorRegisterFilters({ q, month });
    await ensureSchema();
    const rows = await queryVendorFulfilmentRows({ vendorId, stages: filter.stages, filters });

    const headers = [
        'Order No', 'FY', 'Branch Code', 'Showroom', 'Product', 'Category', 'Specifications',
        'Order Date', 'Delivery Date', 'Order Weight (g)', 'Weight Range', 'Size', 'Quantity',
        'Stage', 'Sent (IST)', 'Confirmed (IST)', 'Rejected (IST)', 'Dispatched (IST)',
        'Instructions / Remark', 'Photos',
    ];
    const dataRows = rows.map((row) => [
        safeExcelText(row.order_no ?? row.order_id),
        financialYearText(row.fy_year),
        safeExcelText(row.branch_code),
        safeExcelText(row.dest_branch_name),
        safeExcelText(row.product),
        safeExcelText(categoryDisplay(row.category)),
        safeExcelText(specificationText(row)),
        formatIstDate(row.order_date),
        formatIstDate(row.delivery_date),
        row.total_order_wt == null ? '' : Number(row.total_order_wt),
        safeExcelText(row.weight_range),
        safeExcelText(row.size),
        row.qty == null ? '' : Number(row.qty),
        safeExcelText(STAGE_DISPLAY[row.stage] || row.stage),
        formatIstDateTime(row.sent_at),
        formatIstDateTime(row.confirmed_at),
        formatIstDateTime(row.rejected_at),
        formatIstDateTime(row.dispatched_at),
        safeExcelText(row.inventory_remark),
        Number(row.photo_count) || 0,
    ]);

    const workbook = XLSX.utils.book_new();
    const worksheet = XLSX.utils.aoa_to_sheet([headers, ...dataRows]);
    worksheet['!cols'] = [
        14, 12, 14, 24, 28, 18, 44, 16, 16, 18, 18, 12, 10, 24,
        22, 22, 22, 22, 40, 10,
    ].map((wch) => ({ wch }));
    worksheet['!autofilter'] = {
        ref: XLSX.utils.encode_range({
            s: { r: 0, c: 0 },
            e: { r: Math.max(0, dataRows.length), c: headers.length - 1 },
        }),
    };
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Advance Orders');

    appendReportInfoSheet(workbook, {
        title: 'Vendor Advance Orders',
        generatedAt,
        scopeLabel: 'Advance orders assigned to your vendor account only',
        dateBasis: (filters.month
            ? `Orders sent to you in ${filters.month} (IST calendar month of the sent time). `
            : 'No date filter: every assigned order in the selected status. ')
            + 'Order and delivery dates are the showroom booking dates; sent, confirmed, rejected and dispatched times are in IST.',
        asOf: [['Data as of', 'Live register at the time of generation']],
        filters: [
            ['Status', VENDOR_STATUS_LABELS[filter.status] || filter.status],
            ['Showroom', 'All showrooms on your assigned orders'],
            ['Search (order, product or showroom)', filters.q || 'None'],
            ['Month sent to you (IST)', filters.month || 'All months'],
        ],
        coverage: `Every assigned order in the selected status${filters.q || filters.month ? ' that matches the search and month' : ''}, unpaged. `
            + 'Orders leave this register once head office receives the goods.',
        details: [['Orders exported', dataRows.length]],
    });

    const stamp = istDateStamp(generatedAt);
    return {
        buffer: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }),
        filename: `vendor-advance-orders-${filter.status}-${stamp}.xlsx`,
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
};

/* ─── AGEING (RCPT-06 for advance orders) ─────────────────────────────
   GET /api/advance-orders/fulfilment/ageing?group_by=vendor|branch. Every
   order already sent to a vendor and not yet closed is aged in whole IST
   calendar days from the time it reached its current stage, in the same
   buckets the vendor-order ageing uses, with the same owner SLAs where one
   applies (OQ-17: confirm within 2 days of sending, supply within 15 days of
   confirmation). One grouped statement; GROUPING SETS give each cell, each
   group-stage, each stage-bucket and each stage total exactly. Orders still
   waiting to be sent are aged on the Advance Orders queue (send due 24 hours
   after the order first appears) and are not repeated here.

   Scope: inventory and admin see every showroom; a showroom manager sees
   the orders whose destination is one of their showrooms. */
export const ADVANCE_AGEING_STAGES = Object.freeze([
    Object.freeze({ key: 'sent_to_vendor', label: 'Sent, not confirmed', basis: 'sent_at', slaDays: ORDER_AGEING_SLA_DAYS.confirm_after_send }),
    Object.freeze({ key: 'confirmed_by_vendor', label: 'Confirmed, not dispatched', basis: 'confirmed_at', slaDays: ORDER_AGEING_SLA_DAYS.deliver_after_confirm }),
    Object.freeze({ key: 'dispatched', label: 'Dispatched, not received at HO', basis: 'dispatched_at', slaDays: null }),
    Object.freeze({ key: 'received_at_ho', label: 'At HO, not sent to showroom', basis: 'ho_received_at', slaDays: null }),
    Object.freeze({ key: 'sent_to_showroom', label: 'Sent, not received at showroom', basis: 'showroom_sent_at', slaDays: null }),
    Object.freeze({ key: 'received_at_showroom', label: 'At showroom, not delivered', basis: 'showroom_received_at', slaDays: null }),
]);
const ADVANCE_AGEING_GROUPS = Object.freeze(['vendor', 'branch']);
const SHOWROOM_ROLES = ['branch_manager', 'manager', 'floor_manager'];

const optionalAgeingId = (value, label) => {
    if (value == null || String(value).trim() === '') return null;
    const raw = String(value).trim();
    if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 2147483647) {
        throw fail(422, `${label} must be a positive whole number.`, 'INVALID_ID');
    }
    return Number(raw);
};

export const normalizeAdvanceAgeingFilters = (query = {}) => {
    const groupBy = String(query.group_by ?? '').trim() || 'vendor';
    if (!ADVANCE_AGEING_GROUPS.includes(groupBy)) {
        throw fail(422, 'Group ageing by vendor or branch.', 'AGEING_GROUP_INVALID', { allowed: [...ADVANCE_AGEING_GROUPS] });
    }
    return {
        groupBy,
        vendorId: optionalAgeingId(query.vendor_id, 'Vendor'),
        branchId: optionalAgeingId(query.branch_id, 'Showroom'),
    };
};

export const advanceOrderAgeing = async ({ user, groupBy = 'vendor', vendorId = null, branchId = null, now = new Date() } = {}) => {
    const headOffice = isInventoryActor(user);
    if (!headOffice && !SHOWROOM_ROLES.includes(user?.role)) throw fail(403, 'Advance-order ageing is for inventory, admin and showroom managers.');
    if (!ADVANCE_AGEING_GROUPS.includes(groupBy)) {
        throw fail(422, 'Group ageing by vendor or branch.', 'AGEING_GROUP_INVALID', { allowed: [...ADVANCE_AGEING_GROUPS] });
    }
    const scopeBranchIds = headOffice ? null
        : (Array.isArray(user.branch_ids) ? user.branch_ids.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0) : []);
    await ensureSchema();

    const params = [];
    const bind = (value) => { params.push(value); return `$${params.length}`; };
    const where = [`f.stage = ANY(${bind(ADVANCE_AGEING_STAGES.map((stage) => stage.key))}::text[])`];
    if (scopeBranchIds) where.push(`f.dest_branch_id = ANY(${bind(scopeBranchIds)}::int[])`);
    if (vendorId) where.push(`f.vendor_id = ${bind(vendorId)}`);
    if (branchId) where.push(`f.dest_branch_id = ${bind(branchId)}`);
    const nowParam = bind(now.toISOString());
    const age = `GREATEST(0, ((${nowParam}::timestamptz AT TIME ZONE 'Asia/Kolkata')::date - (a.basis AT TIME ZONE 'Asia/Kolkata')::date))`;
    const basisCases = ADVANCE_AGEING_STAGES.map((stage) => `WHEN '${stage.key}' THEN f.${stage.basis}`).join(' ');
    const slaCases = ADVANCE_AGEING_STAGES.filter((stage) => stage.slaDays != null)
        .map((stage) => `WHEN '${stage.key}' THEN ${Number(stage.slaDays)}`).join(' ');
    const bucketCases = ORDER_AGEING_BUCKETS.map((bucket) => (bucket.max == null
        ? `ELSE '${bucket.key}'`
        : `WHEN ${age} <= ${Number(bucket.max)} THEN '${bucket.key}'`)).join(' ');
    const { rows } = await pool.query(
        `WITH aged AS (
            SELECT ${groupBy === 'branch' ? 'f.dest_branch_id' : 'f.vendor_id'} AS group_id, f.stage,
                   (CASE f.stage ${basisCases} END) AS basis
              FROM orders.advance_fulfilment f
             WHERE ${where.join(' AND ')}
        ), bucketed AS (
            SELECT a.group_id, a.stage,
                   CASE WHEN a.basis IS NULL THEN 'undated' ${bucketCases} END AS bucket,
                   COALESCE(a.basis IS NOT NULL AND (CASE a.stage ${slaCases} ELSE NULL END) IS NOT NULL
                            AND ${age} > (CASE a.stage ${slaCases} ELSE NULL END), FALSE) AS overdue
              FROM aged a
        )
        SELECT b.group_id, b.stage, b.bucket,
               GROUPING(b.group_id)::int AS all_groups, GROUPING(b.bucket)::int AS all_buckets,
               COUNT(*)::int AS orders, COUNT(*) FILTER (WHERE b.overdue)::int AS overdue
          FROM bucketed b
         GROUP BY GROUPING SETS ((b.group_id, b.stage, b.bucket), (b.group_id, b.stage), (b.stage, b.bucket), (b.stage))`,
        params);

    const bucketKeys = [...ORDER_AGEING_BUCKETS.map((bucket) => bucket.key), 'undated'];
    const emptyCell = () => ({ orders: 0, overdue: 0 });
    const blankStages = () => Object.fromEntries(ADVANCE_AGEING_STAGES.map((stage) => [stage.key, {
        buckets: Object.fromEntries(bucketKeys.map((key) => [key, emptyCell()])),
        total: emptyCell(),
    }]));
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
        const cell = { orders: Number(row.orders) || 0, overdue: Number(row.overdue) || 0 };
        if (row.all_buckets) stage.total = cell;
        else stage.buckets[row.bucket] = cell;
    }

    let labelled;
    if (groupBy === 'branch') {
        /* ROSTER read: every active showroom in scope is listed, even with no
           order in flight. Production core.v_active_branches has no is_active
           filter, so it is applied here. */
        const rosterParams = [];
        const rosterWhere = ['is_active = TRUE'];
        if (scopeBranchIds) {
            rosterParams.push(scopeBranchIds);
            rosterWhere.push(`id = ANY($${rosterParams.length}::int[])`);
        }
        if (branchId) {
            rosterParams.push(branchId);
            rosterWhere.push(`id = $${rosterParams.length}`);
        }
        const roster = await pool.query(`SELECT id FROM core.v_active_branches WHERE ${rosterWhere.join(' AND ')}`, rosterParams);
        for (const branch of roster.rows) groupFor(branch.id);
        const ids = [...groups.values()].map((group) => group.id).filter((id) => id != null);
        /* HISTORICAL lookup: names every showroom an order is bound for, including a closed one (no is_active filter). */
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
                stages: group.stages,
            };
        }).sort((left, right) => (left.id == null) - (right.id == null) || String(left.code ?? '').localeCompare(String(right.code ?? '')));
    } else {
        const ids = [...groups.values()].map((group) => group.id).filter((id) => id != null);
        const named = ids.length
            ? await pool.query('SELECT id, vendor_name FROM vendors.accounts WHERE id = ANY($1::int[])', [ids])
            : { rows: [] };
        const byId = new Map(named.rows.map((vendor) => [Number(vendor.id), vendor]));
        labelled = [...groups.values()].map((group) => ({
            id: group.id,
            name: group.id == null ? 'No vendor assigned' : (byId.get(group.id)?.vendor_name ?? null),
            stages: group.stages,
        })).sort((left, right) => String(left.name ?? '').localeCompare(String(right.name ?? '')) || (left.id ?? 0) - (right.id ?? 0));
    }

    return {
        group_by: groupBy,
        as_of: now.toISOString(),
        as_of_date_ist: istDateStamp(now),
        sla_days: { confirm_after_send: ORDER_AGEING_SLA_DAYS.confirm_after_send, deliver_after_confirm: ORDER_AGEING_SLA_DAYS.deliver_after_confirm },
        buckets: [
            ...ORDER_AGEING_BUCKETS.map((bucket) => ({ key: bucket.key, min: bucket.min, max: bucket.max })),
            { key: 'undated', min: null, max: null },
        ],
        stages: ADVANCE_AGEING_STAGES.map((stage) => ({
            key: stage.key, label: stage.label, age_basis: stage.basis, sla_days: stage.slaDays,
        })),
        filters: { vendor_id: vendorId, branch_id: branchId },
        scope: headOffice ? 'All showrooms' : 'Your assigned showrooms only',
        coverage: 'Advance orders already sent to a vendor and not yet delivered, rejected or cancelled. '
            + 'Orders waiting to be sent are aged on the Advance Orders queue. '
            + 'Customer advance orders are not counted in incoming norm commitments.',
        groups: labelled,
        totals: { stages: totals },
    };
};

/** Vendor badge/popup counts: orders awaiting confirm + awaiting dispatch. */
export const vendorPendingCounts = async ({ user }) => {
    await ensureSchema();
    if (user?.role !== 'vendor') throw fail(403, 'Vendor only.');
    const r = await pool.query(
        `SELECT COUNT(*) FILTER (WHERE stage='sent_to_vendor')::int      AS to_confirm,
                COUNT(*) FILTER (WHERE stage='confirmed_by_vendor')::int AS to_dispatch
           FROM orders.advance_fulfilment WHERE vendor_id = $1`, [Number(user.sub)]);
    return r.rows[0];
};
