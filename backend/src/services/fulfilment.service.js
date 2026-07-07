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

import { pool } from '../config/db.js';
import { broadcastEvent } from '../realtime/eventBus.js';
import { ensureSchema } from './advanceOrdersStorage.service.js';
import { sendVendorOrderEmail } from './email.service.js';

/* Fire-and-forget vendor email — never blocks/breaks the transaction. */
const emailVendor = (args) => { sendVendorOrderEmail(args).catch((e) => console.warn('[fulfilment] vendor email failed:', e.message)); };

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
const loadOrder = async (client, { branch_code, order_id }) => {
    const r = await client.query(
        `SELECT branch_code, order_no, fy_year, order_date, delivery_date, product_name AS product,
                total_order_wt, goldrate, rate_freeze, size, making_per, weight_range, qty, tag_id_no,
                src_vendor_name, src_vendor_tag, rso_name, emp_code, rso_key, _branch_id, status, image_status,
                (CASE WHEN photo_data IS NOT NULL THEN id ELSE NULL END) AS photo_id,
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
    if (['branch_manager', 'manager'].includes(user.role) && order?._branch_id && ids.includes(Number(order._branch_id))) return;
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

/* ═══════════════════════ INVENTORY / HO transitions ═══════════════════════ */

/** Create (or re-send) a fulfilment: assign vendor + ≤5 photos + remark. */
export const sendToVendor = async ({ actor, key, vendorId, remark, photos = [] }) => {
    await ensureSchema();
    if (!isInventoryActor(actor)) throw fail(403, 'Only the inventory team can send orders to a vendor.');
    if (!vendorId) throw fail(400, 'Select a vendor.');
    if (photos.length < 1) throw fail(400, 'Upload at least 1 photo of the order.');
    if (photos.length > 5) throw fail(400, 'At most 5 photos.');
    if (!remark || !String(remark).trim()) throw fail(400, 'A remark is required.');

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const v = await client.query(`SELECT id, vendor_name, email, is_active FROM vendors.accounts WHERE id = $1 FOR SHARE`, [vendorId]);
        if (!v.rows[0]) throw fail(404, 'Vendor not found.');
        if (v.rows[0].is_active === false) throw fail(409, 'That vendor is inactive.');

        const order = await loadOrder(client, key);
        if (!order) throw fail(404, 'Advance order not found.');
        const destBranchId = order._branch_id ?? await resolveBranchId(client, key.branch_code);

        const existing = await lockFulfilment(client, key);
        let ful;
        if (!existing) {
            const ins = await client.query(
                `INSERT INTO orders.advance_fulfilment
                    (fy_year, branch_code, order_id, order_no, cnno, stage, vendor_id, dest_branch_id,
                     inventory_remark, sent_at, created_by_type, created_by_id, created_by_name)
                 VALUES ($1,$2,$3,$4,$5,'sent_to_vendor',$6,$7,$8,NOW(),$9,$10,$11) RETURNING *`,
                [key.fy_year, key.branch_code, key.order_id, order.order_no, order.cnno, vendorId, destBranchId,
                 remark || null, actorType(actor), actor?.sub ?? null, actor?.full_name ?? null]);
            ful = ins.rows[0];
        } else if (['rejected_by_vendor', 'cancelled'].includes(existing.stage)) {
            const upd = await client.query(
                `UPDATE orders.advance_fulfilment
                    SET stage='sent_to_vendor', vendor_id=$2, dest_branch_id=$3, inventory_remark=COALESCE($4, inventory_remark),
                        sent_at=NOW(), confirmed_at=NULL, rejected_at=NULL, dispatched_at=NULL, cancelled_at=NULL,
                        vendor_remark=NULL, updated_at=NOW()
                  WHERE id=$1 RETURNING *`,
                [existing.id, vendorId, destBranchId, remark || null]);
            ful = upd.rows[0];
        } else {
            throw fail(409, `Order already in progress ("${STAGE_DISPLAY[existing.stage]}").`);
        }

        if (photos.length) {
            for (let i = 0; i < photos.length; i++) {
                const p = photos[i];
                await client.query(
                    `INSERT INTO orders.fulfilment_photos (fulfilment_id, file_data, mime_type, file_size_bytes, sort_order)
                     VALUES ($1,$2,$3,$4,$5)`,
                    [ful.id, p.buffer, p.mimetype || null, p.size || (p.buffer?.length ?? null), i]);
            }
        }
        await insertHistory(client, { fulfilmentId: ful.id, fromStage: existing?.stage || 'pending_send', toStage: 'sent_to_vendor', actor, reason: remark || null, metadata: { vendor_id: vendorId, photos: photos.length } });
        await client.query('COMMIT');
        safeBroadcast([`vendor:${vendorId}`, 'staff:orders'], { type: 'fulfilment.sent_to_vendor', payload: eventPayload(order, ful) });
        emailVendor({ to: v.rows[0].email, kind: 'assigned', vendorName: v.rows[0].vendor_name,
            orderNo: order.order_no || order.order_id, product: order.product, weightG: order.total_order_wt, remark: remark || null });
        return getFulfilment({ user: actor, key });
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally { client.release(); }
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
    try {
        await client.query('BEGIN');
        const nv = await client.query(`SELECT id, vendor_name, email, is_active FROM vendors.accounts WHERE id = $1 FOR SHARE`, [newVendorId]);
        if (!nv.rows[0]) throw fail(404, 'New vendor not found.');
        if (nv.rows[0].is_active === false) throw fail(409, 'That vendor is inactive.');

        const ful = await lockFulfilment(client, key);
        if (!ful) throw fail(404, 'This order has not been sent to a vendor yet.');
        if (!['sent_to_vendor', 'confirmed_by_vendor'].includes(ful.stage))
            throw fail(409, `Cannot change vendor: order is "${STAGE_DISPLAY[ful.stage]}".`);
        if (Number(ful.vendor_id) === Number(newVendorId)) throw fail(409, 'That vendor is already assigned.');

        const ov = await client.query(`SELECT vendor_name FROM vendors.accounts WHERE id = $1`, [ful.vendor_id]);
        const oldVendorName = ov.rows[0]?.vendor_name || `#${ful.vendor_id}`;
        const order = await loadOrder(client, key);
        const trimmed = String(reason).trim();

        const upd = await client.query(
            `UPDATE orders.advance_fulfilment
                SET vendor_id=$2, stage='sent_to_vendor', sent_at=NOW(),
                    confirmed_at=NULL, rejected_at=NULL, dispatched_at=NULL, vendor_remark=NULL, updated_at=NOW()
              WHERE id=$1 RETURNING *`,
            [ful.id, newVendorId]);
        const fresh = upd.rows[0];

        await insertHistory(client, {
            fulfilmentId: ful.id, fromStage: ful.stage, toStage: 'sent_to_vendor', eventType: 'vendor_reassigned', actor,
            reason: `Vendor changed from ${oldVendorName} to ${nv.rows[0].vendor_name}: ${trimmed}`,
            metadata: { old_vendor_id: ful.vendor_id, new_vendor_id: newVendorId },
        });
        await client.query('COMMIT');
        // old vendor: it disappears from their list · new vendor: it appears
        safeBroadcast([`vendor:${ful.vendor_id}`, `vendor:${newVendorId}`, 'staff:orders'],
            { type: 'fulfilment.reassigned', payload: eventPayload(order, fresh) });
        emailVendor({ to: nv.rows[0].email, kind: 'reassigned', vendorName: nv.rows[0].vendor_name,
            orderNo: order.order_no || order.order_id, product: order.product, weightG: order.total_order_wt, remark: trimmed });
        return getFulfilment({ user: actor, key });
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally { client.release(); }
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
            if (['branch_manager', 'manager'].includes(user.role) && ful.dest_branch_id && ids.includes(Number(ful.dest_branch_id))) return;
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
    const ful = fRes.rows[0] || null;

    assertOrderAccess(user, ord, ful);

    let photos = [], tags = [], timeline = [];
    if (ful) {
        if (ful.dest_branch_id) await refreshTagArrival(ful.id, ful.dest_branch_id).catch(() => {});
        photos = (await pool.query(`SELECT id, mime_type, sort_order FROM orders.fulfilment_photos WHERE fulfilment_id=$1 ORDER BY sort_order`, [ful.id])).rows;
        tags   = (await pool.query(`SELECT id, tag_id, entered_at, entered_by_name, arrival_snapshot_date, arrival_age_ho, arrival_no_daydiff, bm_confirmed_at FROM orders.fulfilment_tags WHERE fulfilment_id=$1 ORDER BY entered_at`, [ful.id])).rows;
        timeline = (await pool.query(
            `SELECT id, event_type, from_stage, to_stage, actor_type, actor_name, actor_role, reason, metadata_json, created_at
               FROM orders.fulfilment_history WHERE fulfilment_id=$1 ORDER BY created_at ASC, id ASC`, [ful.id])).rows;
    }
    return { order: ord, fulfilment: ful, stage: ful?.stage || 'pending_send', photos, tags, timeline };
};

/** Active vendors for the send-to-vendor picker. */
export const listActiveVendors = async () => {
    await ensureSchema();
    const r = await pool.query(
        `SELECT id, vendor_name, main_categories FROM vendors.accounts WHERE is_active IS NOT FALSE ORDER BY vendor_name`);
    return r.rows;
};

/** One photo's bytes (for the /photo route). */
export const getPhoto = async (photoId) => {
    const r = await pool.query(`SELECT file_data, mime_type FROM orders.fulfilment_photos WHERE id=$1`, [photoId]);
    return r.rows[0] || null;
};

/** A vendor's own fulfilments (assigned to them). status: active|history|all. */
export const listVendorFulfilments = async ({ user, status = 'active' }) => {
    await ensureSchema();
    if (user?.role !== 'vendor') throw fail(403, 'Vendor only.');
    // A vendor's involvement ends when HO receives the goods — never surface
    // received_at_ho / showroom / delivered stages to them.
    const stageFilter =
        status === 'active'  ? `AND f.stage IN ('sent_to_vendor','confirmed_by_vendor')` :
        status === 'history' ? `AND f.stage IN ('rejected_by_vendor','dispatched')` :
                               `AND f.stage IN ('sent_to_vendor','confirmed_by_vendor','rejected_by_vendor','dispatched')`;
    const r = await pool.query(
        `SELECT f.id, f.fy_year, f.branch_code, f.order_id, f.stage, f.order_no, f.cnno,
                f.sent_at, f.confirmed_at, f.dispatched_at, f.inventory_remark,
                o.product_name AS product, o.order_date, o.total_order_wt, o.size, o.delivery_date,
                b.name AS dest_branch_name,
                (SELECT COUNT(*)::int FROM orders.fulfilment_photos p WHERE p.fulfilment_id = f.id) AS photo_count
           FROM orders.advance_fulfilment f
           LEFT JOIN orders.advance_order_detail o ON o.branch_code = f.branch_code AND o.order_no = f.order_no
           LEFT JOIN branches b ON b.id = f.dest_branch_id
          WHERE f.vendor_id = $1 ${stageFilter}
          ORDER BY (f.stage='sent_to_vendor') DESC, (f.stage='confirmed_by_vendor') DESC, f.sent_at DESC NULLS LAST`,
        [Number(user.sub)]);
    return r.rows;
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
