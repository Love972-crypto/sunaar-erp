import { operationalPagination } from '../utils/pagination.js';
import * as svc from '../services/vendorOrder.service.js';
import * as capacity from '../services/orderCapacity.service.js';
import * as receipts from '../services/stockReceipt.service.js';
import * as exceptionQueue from '../services/orderExceptions.service.js';
import { broadcastEvent } from '../realtime/eventBus.js';
import {
    buildOrderPdf, buildOrderItemPdf, streamOrderItemsZip, zipFilenameFor, ZIP_CONTENT_TYPE,
} from '../services/vendorOrderPdf.service.js';

const ok   = (res, body) => res.json(body);
const fail = (res, err) => {
    console.error('vendorOrder.controller error:', err);
    const status = err.status || 500;
    const isDev  = process.env.NODE_ENV === 'development';
    let message = err.message || 'Server error.';
    if (!isDev && ![422, 400, 404, 409, 403, 401].includes(status))
        message = 'An unexpected error occurred. Please contact support.';
    res.status(status).json({ message,
        ...(status < 500 && err.code ? { code: err.code, details: err.details || {} } : {}),
    });
};

const requireVendor = (req) => {
    if (req.user?.account_type !== 'vendor')
        throw Object.assign(new Error('Vendors only.'), { status: 403 });
};

// ─── MANAGER ──────────────────────────────────────────────────────────
export const create = async (req, res) => {
    try {
        const { vendor_id, product_ids, items, branch_id, remarks } = req.body || {};
        const row = await svc.createCartForVendor({
            vendorId: Number(vendor_id),
            productIds: product_ids || [],
            items: items || [],
            branchId: branch_id,
            actor: req.user,
            remarks,
            idempotencyKey: req.get?.('Idempotency-Key') || req.body?.idempotency_key,
        });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

/* Capacity and receipt routes answer a malformed :id with 422 INVALID_ID
   before any service call; Number('abc') would otherwise reach SQL as NaN. */
const MAX_ROUTE_ID = 2147483647;
const routeId = (value, label) => {
    const raw = typeof value === 'string' ? value.trim() : value;
    if (!/^\d+$/.test(String(raw ?? '')) || Number(raw) < 1 || Number(raw) > MAX_ROUTE_ID) {
        throw Object.assign(new Error(`${label} must be a positive whole number.`), { status: 422, code: 'INVALID_ID', details: {} });
    }
    return Number(raw);
};

export const orderCapacity = async (req,res) => {
    try { ok(res,await capacity.getOrderCapacity(routeId(req.params.id,'Order ID'),req.user)); }
    catch(err) { fail(res,err); }
};
export const normVendors = async (req,res) => {
    try { ok(res,await capacity.getNormVendorOptions({ slabId:routeId(req.params.slabId,'Norm slab'),branchId:req.query.branch_id,page:req.query.page || 1,actor:req.user })); }
    catch(err) { fail(res,err); }
};
export const reviewCapacityScope = async (req,res) => {
    try { ok(res,{data:await capacity.reviewCapacityScope(req.body || {},req.user)}); }
    catch(err) { fail(res,err); }
};
export const reviewVendorNormMapping = async (req,res) => {
    try { ok(res,{data:await capacity.reviewVendorNormMapping(req.body || {},req.user)}); }
    catch(err) { fail(res,err); }
};
export const reviewLegacyCommitments = async (req,res) => {
    try { ok(res,await capacity.reviewLegacyOrderCommitments(routeId(req.params.id,'Order ID'),req.body || {},req.user)); }
    catch(err) { fail(res,err); }
};
/* Capacity review (W4-03): read-only readiness and review queue, and the
   fingerprinted scope commitment remap. The service repeats the approver check,
   so a showroom role reaching this handler is still refused 403. */
export const capacityReadiness = async (req,res) => {
    try { ok(res,await capacity.getCapacityReadiness(req.user)); }
    catch(err) { fail(res,err); }
};
/* Ordering readiness for the drawer and cart (W5-03): every ordering role,
   scoped by the service to the caller's own showrooms unless a reviewer. */
export const orderingReadiness = async (req,res) => {
    try { ok(res,await capacity.getOrderingReadiness(req.user)); }
    catch(err) { fail(res,err); }
};
export const capacityReviewQueue = async (req,res) => {
    try { ok(res,await capacity.listCapacityReviewQueue({ type:req.query.type,branchId:req.query.branch_id,page:req.query.page || 1 },req.user)); }
    catch(err) { fail(res,err); }
};
export const remapScopeCommitments = async (req,res) => {
    try { ok(res,await capacity.remapScopeCommitments(routeId(req.params.scopeId,'Scope ID'),req.body || {},req.user)); }
    catch(err) { fail(res,err); }
};

export const listReceipts = async (req,res) => {
    try { ok(res,await receipts.listReceipts(routeId(req.params.id,'Order ID'),req.user)); } catch(err) { fail(res,err); }
};
export const recordReceipt = async (req,res) => {
    try { ok(res,{data:await receipts.recordReceipt(routeId(req.params.id,'Order ID'),req.body || {},req.user)}); } catch(err) { fail(res,err); }
};
export const verifyReceipt = async (req,res) => {
    try { ok(res,{data:await receipts.verifyReceipt(routeId(req.params.id,'Order ID'),routeId(req.params.receiptId,'Receipt ID'),req.body || {},req.user)}); } catch(err) { fail(res,err); }
};
export const reconcileReceipt = async (req,res) => {
    try { ok(res,{data:await receipts.reconcileReceipt(routeId(req.params.id,'Order ID'),routeId(req.params.receiptId,'Receipt ID'),req.user)}); } catch(err) { fail(res,err); }
};
export const rejectReceipt = async (req,res) => {
    try { ok(res,{data:await receipts.rejectReceipt(routeId(req.params.id,'Order ID'),routeId(req.params.receiptId,'Receipt ID'),req.body || {},req.user)}); } catch(err) { fail(res,err); }
};
/* A receipt disposition or reversal that cancels pieces from order lines
   changes the vendor's order quantities, and may close the order (OQ-10),
   exactly as a line cancellation does (vendorOrder.service.js
   cancelOrderLines): the same finalised event (finalisedEventType:
   order.completed, order.cancelled_by_manager or order.lines_cancelled), the
   same payload (buildOrderEventPayload), the same channels and showroom
   scope, and the order read back after the commit. `settlement` is the
   service's order_settlement ({ final_status, moved }). Best effort: the
   change is already committed, so a failed read or broadcast is logged and
   never fails the call; the next refetch heals the views. */
export const broadcastReceiptLinesCancelled = async (orderId, actor, {
    settlement = null, getOrder = svc.getOrder, broadcast = broadcastEvent,
} = {}) => {
    try {
        const order = await getOrder(orderId, { actor });
        if (!order) return false;
        const type = svc.finalisedEventType({
            moved: settlement?.moved === true,
            finalStatus: settlement?.final_status ?? order.status ?? null,
        });
        broadcast(order.sent_at ? [`vendor:${order.vendor_id}`, 'staff:orders'] : ['staff:orders'],
            { type, payload: svc.buildOrderEventPayload(order) },
            { branchId: order.branch_id ?? null });
        return true;
    } catch (err) {
        console.warn('[vendorOrder] receipt cancellation broadcast failed:', err?.message || err);
        return false;
    }
};
/* POST /:id/receipts/:receiptId/reverse — { reason, obligation?: 'restore'|'cancel',
   reference? } ('cancel' needs the vendor's reference). */
export const reverseReceipt = async (req,res) => {
    try {
        const orderId = routeId(req.params.id,'Order ID');
        const data = await receipts.reverseReceipt(orderId,routeId(req.params.receiptId,'Receipt ID'),req.body || {},req.user);
        ok(res,{data});
        if (!data?.replayed && data?.reversal_obligation === 'cancel' && Number(data.reversal_cancelled_pcs) > 0) {
            await broadcastReceiptLinesCancelled(orderId, req.user, { settlement: data.order_settlement });
        }
    } catch(err) { fail(res,err); }
};
/* POST /:id/receipts/:receiptId/resolve (W10-01) — { lines: [{ line_id, disposition,
   accepted_stock_tag_ids?, accepted_quantity?, replacement_expected?, reference? }],
   reason, acknowledge_reused_tags? }. Approvers only; write-off is admin only
   (the service repeats both checks). */
export const resolveReceipt = async (req,res) => {
    try {
        const orderId = routeId(req.params.id,'Order ID');
        const data = await receipts.resolveReceipt(orderId,routeId(req.params.receiptId,'Receipt ID'),req.body || {},req.user);
        ok(res,{data});
        if (!data?.replayed && Number(data?.obligation_cancelled_pcs) > 0) {
            await broadcastReceiptLinesCancelled(orderId, req.user, { settlement: data.order_settlement });
        }
    } catch(err) { fail(res,err); }
};

/* List, stats and the list export share one validated filter object:
   q, status, vendor_id, branch_id, date_from, date_to, receipt_state,
   outstanding, age_basis, age_min, age_max, age_undated. */
export const list = async (req, res) => {
    try {
        const { page, perPage, limit, offset } = operationalPagination(req.query);
        const filters = svc.normalizeOrderListFilters(req.query || {});
        const { rows, total, receiptsAvailable } = await svc.listOrders({ filters, actor: req.user, limit, offset });
        ok(res, {
            data: rows,
            pagination: { page, perPage, total, pages: Math.max(1, Math.ceil(total / perPage)) },
            receipt_tracking: receiptsAvailable ? 'available' : 'unavailable',
        });
    } catch (err) { fail(res, err); }
};

export const stats = async (req, res) => {
    try {
        const filters = svc.normalizeOrderListFilters(req.query || {});
        const result = await svc.statsOrders({ filters, actor: req.user });
        ok(res, result);
    } catch (err) { fail(res, err); }
};

export const analytics = async (req, res) => {
    try {
        const { vendor_id = '', days = 30, date_from = '', date_to = '' } = req.query;
        const result = await svc.ordersAnalytics({
            vendorId: vendor_id ? Number(vendor_id) : null,
            actor:    req.user,
            days:     Number(days) || 30,
            dateFrom: date_from,
            dateTo:   date_to,
        });
        ok(res, result);
    } catch (err) { fail(res, err); }
};

export const analyticsMine = async (req, res) => {
    try {
        requireVendor(req);
        const { days = 30, date_from = '', date_to = '' } = req.query;
        const result = await svc.ordersAnalytics({
            vendorId: req.user.sub,
            vendorSafe: true,
            days:     Number(days) || 30,
            dateFrom: date_from,
            dateTo:   date_to,
        });
        ok(res, result);
    } catch (err) { fail(res, err); }
};

export const detail = async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0)
            return res.status(400).json({ message: 'Invalid order id.' });
        const row = await svc.getOrder(id, { actor: req.user });
        if (!row) return res.status(404).json({ message: 'Order not found.' });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

export const send = async (req, res) => {
    try {
        const row = await svc.sendOrderToVendor(Number(req.params.id), { actor: req.user, remarks: req.body?.remarks });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

export const approve = async (req, res) => {
    try {
        const row = await svc.approveOrder(Number(req.params.id), {
            actor: req.user, remarks: req.body?.remarks,
        });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

export const rejectApproval = async (req, res) => {
    try {
        const row = await svc.rejectOrder(Number(req.params.id), {
            actor: req.user, reason: req.body?.reason ?? req.body?.remarks,
        });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

/* expected_status / expected_updated_at are optional preconditions (W3-03): the
   cart sends the status it read, the bulk cancel sends the updated_at it
   previewed, and a race is answered 409 STATUS_CHANGED instead of withdrawing
   an order that has moved on. */
export const cancel = async (req, res) => {
    try {
        const row = await svc.cancelOrder(routeId(req.params.id, 'Order ID'), {
            actor: req.user,
            remarks: req.body?.remarks,
            expectedStatus: req.body?.expected_status ?? null,
            expectedUpdatedAt: req.body?.expected_updated_at ?? null,
        });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

/* ─── LINE, REMAINDER AND BULK CANCELLATION (W6-03, W8-02) ────────────── */

/* POST /:id/lines/cancel — { lines:[{line_id, quantity?, expected_remaining?}] |
   all_eligible + expected_remaining?{line_id: pcs}, reason, expected_updated_at?,
   vendor_reference?, mode?: 'finalise'|'request' }. After vendor confirmation
   inventory/admin finalise with vendor_reference; anyone else records a
   request (owner decision OQ-10). */
export const cancelLines = async (req, res) => {
    try { ok(res, await svc.cancelOrderLines(routeId(req.params.id, 'Order ID'), req.body || {}, req.user)); }
    catch (err) { fail(res, err); }
};

/* POST /:id/cancellation-request/decide — { accept: true, reason,
   vendor_reference, expected_remaining?, expected_updated_at? } or
   { accept: false, reason }. Inventory or admin only (the service repeats it). */
export const decideCancellation = async (req, res) => {
    try { ok(res, await svc.decideCancellationRequest(routeId(req.params.id, 'Order ID'), req.body || {}, req.user)); }
    catch (err) { fail(res, err); }
};

/* POST /cancel-selection — preview: { order_ids?[], filters? } → eligible / ineligible. */
export const cancelSelection = async (req, res) => {
    try {
        const body = req.body || {};
        const filters = body.filters ? svc.normalizeOrderListFilters(body.filters) : null;
        ok(res, await svc.resolveOrderCancelSelection({ orderIds: body.order_ids ?? body.orderIds ?? [], filters }, req.user));
    } catch (err) { fail(res, err); }
};

/* POST /cancel-bulk — { orders:[{id, expected_updated_at?}], reason }. */
export const cancelBulk = async (req, res) => {
    try { ok(res, await svc.cancelOrdersBulk(req.body || {}, req.user)); }
    catch (err) { fail(res, err); }
};

/* GET /requests/:key — did my create commit? (W3-03) */
export const orderRequestLookup = async (req, res) => {
    try { ok(res, await capacity.lookupOrderRequest(req.params.key, req.user)); }
    catch (err) { fail(res, err); }
};

export const complete = async (req, res) => {
    try {
        const row = await svc.completeOrder(Number(req.params.id), { actor: req.user, remarks: req.body?.remarks });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

export const timeline = async (req, res) => {
    try {
        const rows = await svc.getOrderTimeline(Number(req.params.id), { actor: req.user });
        if (rows === null) return res.status(404).json({ message: 'Order not found.' });
        ok(res, { data: rows });
    } catch (err) { fail(res, err); }
};

// ─── VENDOR ───────────────────────────────────────────────────────────
export const listMine = async (req, res) => {
    try {
        requireVendor(req);
        const { page, perPage, limit, offset } = operationalPagination(req.query);
        const { q = '', status = '', date_from = '', date_to = '' } = req.query || {};
        /* Vendors get only search, status and dates; never staff receipt filters. */
        const filters = svc.normalizeOrderListFilters({ vendor_id: req.user.sub, q, status, date_from, date_to });
        const { rows, total } = await svc.listOrders({ filters, limit, offset, vendorSafe: true });
        ok(res, {
            data: rows,
            pagination: { page, perPage, total, pages: Math.max(1, Math.ceil(total / perPage)) },
        });
    } catch (err) { fail(res, err); }
};

export const statsMine = async (req, res) => {
    try {
        requireVendor(req);
        /* vendorSafe is explicit, never inferred from "actor is absent" —
           staff calls pass both vendorId and actor, and that coupling is
           exactly the kind of thing that silently rots. */
        const result = await svc.statsOrders({ vendorId: req.user.sub, vendorSafe: true });
        ok(res, result);
    } catch (err) { fail(res, err); }
};

export const detailMine = async (req, res) => {
    try {
        requireVendor(req);
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0)
            return res.status(400).json({ message: 'Invalid order id.' });
        const row = await svc.getOrder(id, { vendorId: req.user.sub });
        if (!row) return res.status(404).json({ message: 'Order not found.' });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

export const exportMineXlsx = async (req, res) => {
    try {
        requireVendor(req);
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0)
            return res.status(400).json({ message: 'Invalid order id.' });
        const exported = await svc.exportOrderXlsx(id, { vendorId: req.user.sub });
        if (!exported) return res.status(404).json({ message: 'Order not found.' });
        res.setHeader('Content-Type', exported.contentType);
        res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
        res.setHeader('Content-Length', exported.buffer.length);
        res.end(exported.buffer);
    } catch (err) { fail(res, err); }
};

/* GET /api/vendor/orders/export.xlsx — the vendor's own list, unpaged (U253).
   The service forces vendor_id to the signed-in vendor and reads only the
   list's own filters (q, status, date_from, date_to), like listMine. */
export const exportMineList = async (req, res) => {
    try {
        requireVendor(req);
        sendFile(res, await svc.exportVendorOrdersXlsx(req.query || {}, { vendorId: req.user.sub }));
    } catch (err) { fail(res, err); }
};

/* ─── PDF exports ───────────────────────────────────────────────────────
 *
 * Same three shapes on both sides of the app; `scopeFor` is the only
 * difference. A vendor may only ever reach its own orders (vendorId), while
 * staff go through the actor branch scope getOrder already applies.
 *
 * A 324-line order takes ~10s to render and its ZIP is ~9 MB, so these
 * deliberately stream/finish before responding rather than pretending to be
 * instant — the client shows a busy state for the duration.
 */
const orderIdFrom = (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ message: 'Invalid order id.' });
        return null;
    }
    return id;
};

const sendFile = (res, { buffer, filename, contentType }) => {
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', buffer.length);
    res.end(buffer);
};

const exportOrderPdfFor = (scopeFor) => async (req, res) => {
    try {
        const id = orderIdFrom(req, res);
        if (id === null) return undefined;

        const order = await svc.getOrder(id, scopeFor(req));
        if (!order) return res.status(404).json({ message: 'Order not found.' });

        return sendFile(res, await buildOrderPdf(order));
    } catch (err) { return fail(res, err); }
};

const exportOrderItemPdfFor = (scopeFor) => async (req, res) => {
    try {
        const id = orderIdFrom(req, res);
        if (id === null) return undefined;

        const order = await svc.getOrder(id, scopeFor(req));
        if (!order) return res.status(404).json({ message: 'Order not found.' });

        /* Addressed by line number, not item id — that is what the sheet,
           the archive entry and the UI's "Item N" label all agree on. */
        const line = Number(req.params.line);
        const items = order.items || [];
        if (!Number.isInteger(line) || line < 1 || line > items.length)
            return res.status(404).json({ message: 'Item not found on this order.' });

        return sendFile(res, await buildOrderItemPdf(order, items[line - 1], null, line));
    } catch (err) { return fail(res, err); }
};

const exportOrderItemsZipFor = (scopeFor) => async (req, res) => {
    try {
        const id = orderIdFrom(req, res);
        if (id === null) return undefined;

        const order = await svc.getOrder(id, scopeFor(req));
        if (!order) return res.status(404).json({ message: 'Order not found.' });

        res.setHeader('Content-Type', ZIP_CONTENT_TYPE);
        res.setHeader('Content-Disposition', `attachment; filename="${zipFilenameFor(order)}"`);
        /* Length is unknown until the last PDF is compressed — the archive is
           piped straight to the socket instead of being buffered first. */
        await streamOrderItemsZip(order, res);
        return undefined;
    } catch (err) {
        /* Once the archive has started writing, the status line is already
           sent — all we can do is abort so the client sees a broken download
           rather than a silently truncated ZIP. */
        if (res.headersSent) { res.destroy(); return undefined; }
        return fail(res, err);
    }
};

const managerScope  = (req) => ({ actor: req.user });
const vendorScope   = (req) => { requireVendor(req); return { vendorId: req.user.sub }; };

export const exportPdf          = exportOrderPdfFor(managerScope);
export const exportItemPdf      = exportOrderItemPdfFor(managerScope);
export const exportItemsZip     = exportOrderItemsZipFor(managerScope);

export const exportMinePdf      = exportOrderPdfFor(vendorScope);
export const exportMineItemPdf  = exportOrderItemPdfFor(vendorScope);
export const exportMineItemsZip = exportOrderItemsZipFor(vendorScope);

export const confirmMine = async (req, res) => {
    try {
        requireVendor(req);
        const row = await svc.vendorConfirmOrder(Number(req.params.id), { actor: req.user, remarks: req.body?.remarks });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

export const rejectMine = async (req, res) => {
    try {
        requireVendor(req);
        const row = await svc.vendorRejectOrder(Number(req.params.id), { actor: req.user, remarks: req.body?.remarks });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

export const timelineMine = async (req, res) => {
    try {
        requireVendor(req);
        const rows = await svc.getOrderTimeline(Number(req.params.id), { vendorId: req.user.sub });
        if (rows === null) return res.status(404).json({ message: 'Order not found.' });
        ok(res, { data: rows });
    } catch (err) { fail(res, err); }
};

// ─── DISPATCH (owner decision, seventh batch) ─────────────────────────
/* The owning vendor, or inventory/admin on its behalf. Body:
   { dispatch_reference, dispatched_at?, remarks? }. */
export const dispatch = async (req, res) => {
    try {
        ok(res, { data: await svc.dispatchOrder(routeId(req.params.id, 'Order ID'), { actor: req.user, input: req.body || {} }) });
    } catch (err) { fail(res, err); }
};

export const dispatchMine = async (req, res) => {
    try {
        requireVendor(req);
        ok(res, { data: await svc.dispatchOrder(routeId(req.params.id, 'Order ID'), { actor: req.user, input: req.body || {} }) });
    } catch (err) { fail(res, err); }
};

// ─── EXCEPTION QUEUE, AGEING AND SERVER EXPORTS (W5-02) ──────────────
/* Export rights equal view rights: each export uses exactly the scope and
   filters of its screen (owner decision OQ-17). */
export const exceptions = async (req, res) => {
    try { ok(res, await exceptionQueue.listOrderExceptions(exceptionQueue.normalizeExceptionFilters(req.query || {}), req.user)); }
    catch (err) { fail(res, err); }
};

export const exceptionsSummary = async (req, res) => {
    try { ok(res, await exceptionQueue.summarizeOrderExceptions(exceptionQueue.normalizeExceptionFilters(req.query || {}), req.user)); }
    catch (err) { fail(res, err); }
};

export const exceptionsExport = async (req, res) => {
    try { sendFile(res, await exceptionQueue.exportOrderExceptionsXlsx(exceptionQueue.normalizeExceptionFilters(req.query || {}), req.user)); }
    catch (err) { fail(res, err); }
};

export const ageing = async (req, res) => {
    try { ok(res, await svc.ordersAgeing({ ...svc.normalizeAgeingFilters(req.query || {}), actor: req.user })); }
    catch (err) { fail(res, err); }
};

export const exportList = async (req, res) => {
    try { sendFile(res, await svc.exportOrdersXlsx(svc.normalizeOrderListFilters(req.query || {}), req.user)); }
    catch (err) { fail(res, err); }
};

export const exportReceipts = async (req, res) => {
    try { sendFile(res, await svc.exportReceiptRegisterXlsx(req.query || {}, req.user)); }
    catch (err) { fail(res, err); }
};
