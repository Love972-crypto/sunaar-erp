/* ───────────────────────────────────────────────────────────────────────
   Advance-order FULFILMENT state machine.
   Mirrors the vendors.orders idiom (backend/src/services/vendorOrder.service.js):
     pool.connect() → BEGIN → SELECT … FOR UPDATE → stage guard →
     UPDATE with a per-stage *_at column → in-transaction history insert →
     COMMIT → best-effort SSE broadcast.

   A fulfilment row is keyed FY-safe by (fy_year, branch_code, order_id) and is
   created lazily by the first `sendToVendor`; an order with no row is implicitly
   "pending_send". The read-only orders.advance_orders snapshot is never mutated.

   Stages:
     sent_to_vendor → confirmed_by_vendor → dispatched → received_at_ho →
     sent_to_showroom → received_at_showroom → delivered
     (+ rejected_by_vendor / cancelled)
   Actors: inventory/admin (send, ho-receive, to-showroom, cancel, deliver),
           vendor (confirm, reject, dispatch), branch_manager (branch-receive).
   ─────────────────────────────────────────────────────────────────── */

import * as XLSX from 'xlsx';
import { pool } from '../config/db.js';
import { broadcastEvent } from '../realtime/eventBus.js';
import { ensureSchema } from './advanceOrdersStorage.service.js';
import { sendVendorOrderEmail } from './email.service.js';
import { optimizeImageToWebp } from '../utils/imagePipeline.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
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

/* ─── error + broadcast helpers (mirror vendorOrder.service.js) ─── */
export const fail = (status, message) => { const e = new Error(message); e.status = status; return e; };
const safeBroadcast = (channels, event) => {
    try { broadcastEvent(channels, event); } catch (err) { console.warn('[fulfilment] broadcast failed:', err.message); }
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
    const r = await client.query(`SELECT id FROM branches WHERE UPPER(code) = $1 LIMIT 1`, [norm]);
    return r.rows[0]?.id ?? null;
};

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

const eventPayload = (order, ful) => ({
    fy_year: ful.fy_year, branch_code: ful.branch_code, order_id: ful.order_id,
    order_no: order?.order_no ?? ful.order_no, stage: ful.stage,
    vendor_id: ful.vendor_id, customer_name: order?.customer_name ?? null,
});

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
        safeBroadcast(['staff:orders'], {
            type: 'fulfilment.vendor_email_sent',
            payload: eventPayload(order, { ...fulfilment, notification_status: 'sent' }),
        });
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
        safeBroadcast(['staff:orders'], {
            type: 'fulfilment.vendor_email_failed',
            payload: eventPayload(order, { ...fulfilment, notification_status: 'failed' }),
        });
        return { status: 'failed', error: safeError };
    }
};

/* ═══════════════════════ INVENTORY / HO transitions ═══════════════════════ */

/** Create (or re-send) a fulfilment: assign vendor + ≤5 photos + remark. */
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

    safeBroadcast([`vendor:${vendorId}`, 'staff:orders'], {
        type: 'fulfilment.sent_to_vendor',
        payload: eventPayload(order, ful),
    });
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

    // Old vendor loses the order; the new vendor receives the saved brief.
    safeBroadcast([`vendor:${previousVendorId}`, `vendor:${newVendorId}`, 'staff:orders'],
        { type: 'fulfilment.reassigned', payload: eventPayload(reassignedOrder, reassignedFulfilment) });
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

/** HO receiving — record Tag ID(s), stage → received_at_ho. */
export const hoReceive = async ({ actor, key, tagIds = [], remark }) => {
    await ensureSchema();
    if (!isInventoryActor(actor)) throw fail(403, 'Only the inventory team can confirm HO receiving.');
    const tags = [...new Set((tagIds || []).map((t) => String(t).trim()).filter(Boolean))];
    if (!tags.length) throw fail(400, 'Enter at least one Tag ID.');

    return transition(key, actor, {
        allow: ['confirmed_by_vendor', 'dispatched'],
        toStage: 'received_at_ho', stampCol: 'ho_received_at',
        extra: async (client, ful) => {
            for (const t of tags) {
                await client.query(
                    `INSERT INTO orders.fulfilment_tags (fulfilment_id, tag_id, entered_by_type, entered_by_id, entered_by_name)
                     VALUES ($1,$2,$3,$4,$5) ON CONFLICT (fulfilment_id, tag_id) DO NOTHING`,
                    [ful.id, t, actorType(actor), actor?.sub ?? null, actor?.full_name ?? null]);
            }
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
        extra: async (client, ful) => { await client.query(`UPDATE orders.fulfilment_tags SET bm_confirmed_at=NOW() WHERE fulfilment_id=$1`, [ful.id]); },
        channels: (ful) => ['staff:orders'],
    });
};

export const markDelivered = async ({ actor, key }) => {
    if (!isInventoryActor(actor)) throw fail(403, 'Only the inventory team can mark delivered.');
    return transition(key, actor, { allow: ['received_at_showroom'], toStage: 'delivered', stampCol: 'delivered_at', channels: () => ['staff:orders'] });
};

export const cancel = async ({ actor, key, reason }) => {
    if (!isInventoryActor(actor)) throw fail(403, 'Only the inventory team can cancel.');
    if (!reason || String(reason).trim().length < 3) throw fail(400, 'A cancellation reason is required.');
    return transition(key, actor, {
        allow: ['sent_to_vendor', 'confirmed_by_vendor', 'rejected_by_vendor', 'dispatched', 'received_at_ho', 'sent_to_showroom'],
        toStage: 'cancelled', stampCol: 'cancelled_at', reason: String(reason).trim(),
        channels: (ful) => [`vendor:${ful.vendor_id}`, 'staff:orders'],
    });
};

/**
 * Admin-only shortcut for legacy orders already delivered before this system
 * existed: jump straight to 'delivered' from ANY stage (incl. pending_send).
 */
export const markDoneDirect = async ({ actor, key, note }) => {
    await ensureSchema();
    if (!['super_admin', 'admin'].includes(actor?.role)) throw fail(403, 'Only an admin can directly mark an order done.');
    const reason = (note && String(note).trim()) || 'Marked done directly (legacy / pre-system order).';
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const order = await loadOrder(client, key);
        if (!order) throw fail(404, 'Advance order not found.');
        const existing = await lockFulfilment(client, key);
        let ful;
        if (!existing) {
            const destBranchId = order._branch_id ?? await resolveBranchId(client, key.branch_code);
            const ins = await client.query(
                `INSERT INTO orders.advance_fulfilment
                    (fy_year, branch_code, order_id, order_no, cnno, stage, dest_branch_id, delivered_at,
                     inventory_remark, created_by_type, created_by_id, created_by_name)
                 VALUES ($1,$2,$3,$4,$5,'delivered',$6,NOW(),$7,$8,$9,$10) RETURNING *`,
                [key.fy_year, key.branch_code, key.order_id, order.order_no, order.cnno, destBranchId,
                 reason, actorType(actor), actor?.sub ?? null, actor?.full_name ?? null]);
            ful = ins.rows[0];
        } else {
            if (existing.stage === 'delivered') throw fail(409, 'Order is already marked delivered.');
            const upd = await client.query(
                `UPDATE orders.advance_fulfilment SET stage='delivered', delivered_at=NOW(), updated_at=NOW() WHERE id=$1 RETURNING *`,
                [existing.id]);
            ful = upd.rows[0];
        }
        await insertHistory(client, { fulfilmentId: ful.id, fromStage: existing?.stage || 'pending_send', toStage: 'delivered', eventType: 'direct_done', actor, reason });
        await client.query('COMMIT');
        safeBroadcast(['staff:orders'], { type: 'fulfilment.delivered', payload: eventPayload(order, ful) });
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

/* ═══════════════════════ generic transition core ═══════════════════════ */
async function transition(key, actor, { allow, toStage, stampCol, reason = null, eventType = 'stage_change', metadata = null, access, extra, channels }) {
    await ensureSchema();
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const ful = await lockFulfilment(client, key);
        if (!ful) throw fail(404, 'This order has not been sent to a vendor yet.');
        const order = await loadOrder(client, key);
        (access || assertOrderAccess)(actor, order, ful);
        if (!allow.includes(ful.stage)) throw fail(409, `Cannot do that: order is "${STAGE_DISPLAY[ful.stage]}".`);

        const upd = await client.query(
            `UPDATE orders.advance_fulfilment SET stage=$2, ${stampCol}=NOW(), updated_at=NOW() WHERE id=$1 RETURNING *`,
            [ful.id, toStage]);
        const fresh = upd.rows[0];
        if (extra) await extra(client, fresh);
        await insertHistory(client, { fulfilmentId: ful.id, fromStage: ful.stage, toStage, eventType, actor, reason, metadata });
        await client.query('COMMIT');
        safeBroadcast((channels ? channels(fresh) : ['staff:orders']), { type: `fulfilment.${toStage}`, payload: eventPayload(order, fresh) });
        return getFulfilment({ user: actor, key });
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally { client.release(); }
}

/* ═══════════════════════ reads ═══════════════════════ */

/** Opportunistically fill tag arrival from inventory.stock_snapshots (first
 *  appearance at the destination branch; no-day-difference = AGE_HO 0). */
const refreshTagArrival = async (fulfilmentId, destBranchId) => {
    if (!destBranchId) return;
    const pend = await pool.query(
        `SELECT id, tag_id FROM orders.fulfilment_tags WHERE fulfilment_id=$1 AND arrival_snapshot_date IS NULL`, [fulfilmentId]);
    for (const t of pend.rows) {
        const s = await pool.query(
            `SELECT snapshot_date, NULLIF(TRIM("AGE_HO"),'')::int AS age_ho
               FROM inventory.stock_snapshots
              WHERE _tag_id = $1 AND _branch_id = $2 AND "AGE_HO" ~ '^[0-9]+$'
              ORDER BY snapshot_date ASC LIMIT 1`, [t.tag_id, destBranchId]);
        const row = s.rows[0];
        if (!row) continue;
        const ageHo = Number(row.age_ho) || 0;
        await pool.query(
            `UPDATE orders.fulfilment_tags
                SET arrival_snapshot_date = ($1::date - ($2 || ' days')::interval)::date,
                    arrival_age_ho = $2, arrival_no_daydiff = ($2 = 0)
              WHERE id = $3`,
            [row.snapshot_date, ageHo, t.id]);
    }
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
           LEFT JOIN branches b ON b.id = f.dest_branch_id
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
        if (ful.dest_branch_id) await refreshTagArrival(ful.id, ful.dest_branch_id).catch(() => {});
        photos = (await pool.query(
            `SELECT id, mime_type, sort_order, photo_kind
               FROM orders.fulfilment_photos
              WHERE fulfilment_id=$1
              ORDER BY (photo_kind='reference') DESC, sort_order, id`,
            [ful.id])).rows;
        tags   = (await pool.query(`SELECT id, tag_id, entered_at, entered_by_name, arrival_snapshot_date, arrival_age_ho, arrival_no_daydiff, bm_confirmed_at FROM orders.fulfilment_tags WHERE fulfilment_id=$1 ORDER BY entered_at`, [ful.id])).rows;
        timeline = (await pool.query(
            `SELECT id, event_type, from_stage, to_stage, actor_type, actor_name, actor_role, reason, metadata_json, created_at
               FROM orders.fulfilment_history WHERE fulfilment_id=$1 ORDER BY created_at ASC, id ASC`, [ful.id])).rows;
    }
    const referencePhoto = photos.find((photo) => photo.photo_kind === 'reference');
    const specifications = specificationsFromRow(fulRaw);
    return projectFulfilmentDetail({
        order: ord,
        fulfilment: ful,
        stage: ful?.stage || 'pending_send',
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

const VENDOR_FULFILMENT_SELECT = `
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
      FROM orders.advance_fulfilment f
      LEFT JOIN orders.advance_order_detail o ON o.branch_code = f.branch_code AND o.order_no = f.order_no
      LEFT JOIN branches b ON b.id = f.dest_branch_id
     WHERE f.vendor_id = $1 AND f.stage = ANY($2::text[])
     ORDER BY (f.stage='sent_to_vendor') DESC,
              (f.stage='confirmed_by_vendor') DESC,
              f.sent_at DESC NULLS LAST`;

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

const queryVendorFulfilmentRows = async ({ vendorId, stages, limit = null, offset = null }) => {
    const paged = Number.isSafeInteger(limit) && limit > 0;
    const sql = paged ? `${VENDOR_FULFILMENT_SELECT}\n     LIMIT $3 OFFSET $4` : VENDOR_FULFILMENT_SELECT;
    const params = paged ? [vendorId, stages, limit, Math.max(0, Number(offset) || 0)] : [vendorId, stages];
    const result = await pool.query(sql, params);
    return result.rows.map(decorateVendorFulfilment);
};

/** A vendor's own fulfilments (assigned to them), paged at the controller boundary. */
export const listVendorFulfilments = async ({
    user,
    status = 'confirm',
    page = 1,
    perPage = PAGINATION_PAGE_SIZE,
}) => {
    const vendorId = vendorIdFromUser(user);
    await ensureSchema();
    const { stages } = vendorStages(status);
    const safePage = Math.max(1, Number(page) || 1);
    const safePerPage = Math.max(1, Number(perPage) || PAGINATION_PAGE_SIZE);
    const offset = (safePage - 1) * safePerPage;
    const [countResult, rows] = await Promise.all([
        pool.query(
            `SELECT COUNT(*)::int AS total
               FROM orders.advance_fulfilment f
              WHERE f.vendor_id = $1 AND f.stage = ANY($2::text[])`,
            [vendorId, stages],
        ),
        queryVendorFulfilmentRows({ vendorId, stages, limit: safePerPage, offset }),
    ]);
    const total = Number(countResult.rows[0]?.total) || 0;
    return {
        rows,
        total,
        page: safePage,
        perPage: safePerPage,
        pages: Math.max(1, Math.ceil(total / safePerPage)),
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

/** Full, unpaged XLSX register containing only the signed-in vendor's safe fields. */
export const exportVendorFulfilmentsXlsx = async ({ user, status = 'confirm' } = {}) => {
    const vendorId = vendorIdFromUser(user);
    const filter = vendorStages(status, { exportOnly: true });
    await ensureSchema();
    const rows = await queryVendorFulfilmentRows({ vendorId, stages: filter.stages });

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

    const stamp = istDateStamp();
    return {
        buffer: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }),
        filename: `vendor-advance-orders-${filter.status}-${stamp}.xlsx`,
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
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
