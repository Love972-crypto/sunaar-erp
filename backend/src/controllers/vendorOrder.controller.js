import { operationalPagination } from '../utils/pagination.js';
import * as svc from '../services/vendorOrder.service.js';
import { assignLegacyOrderBranch, verifyOrderStockReceipt } from '../services/vendorStockReceipt.service.js';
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
        ...(status < 500 && err.code ? { code: err.code } : {}),
        ...(status < 500 && err.capacity ? { capacity: err.capacity } : {}),
    });
};

const requireVendor = (req) => {
    if (req.user?.account_type !== 'vendor')
        throw Object.assign(new Error('Vendors only.'), { status: 403 });
};

// ─── MANAGER ──────────────────────────────────────────────────────────
export const capacity = async (req, res) => {
    try {
        const { items, product_ids, branch_id } = req.body || {};
        const data = await svc.previewCartCapacity({
            items, productIds: product_ids, branchId: branch_id, actor: req.user,
        });
        ok(res, { data });
    } catch (err) { fail(res, err); }
};

export const currentCommitments = async (req, res) => {
    try { ok(res, await svc.currentOrderCommitments({ actor: req.user })); }
    catch (err) { fail(res, err); }
};

export const verifyStockReceipt = async (req, res) => {
    try {
        const id = Number(req.params.id);
        await verifyOrderStockReceipt(id, { actor: req.user, items: req.body?.items, remarks: req.body?.remarks });
        ok(res, { data: await svc.getOrder(id, { actor: req.user }) });
    } catch (err) { fail(res, err); }
};

export const assignBranch = async (req, res) => {
    try {
        const id = Number(req.params.id);
        await assignLegacyOrderBranch(id, { actor: req.user, branchId: req.body?.branch_id, reason: req.body?.reason });
        ok(res, { data: await svc.getOrder(id, { actor: req.user }) });
    } catch (err) { fail(res, err); }
};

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
        });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

export const list = async (req, res) => {
    try {
        const { page, perPage, limit, offset } = operationalPagination(req.query);
        const { q = '', status = '', vendor_id = '', branch_id = '', date_from = '', date_to = '' } = req.query;
        const { rows, total } = await svc.listOrders({
            vendorId: vendor_id ? Number(vendor_id) : null,
            branchId: branch_id ? Number(branch_id) : null,
            q, status, date_from, date_to, actor: req.user, limit, offset,
        });
        ok(res, {
            data: rows,
            pagination: { page, perPage, total, pages: Math.max(1, Math.ceil(total / perPage)) },
        });
    } catch (err) { fail(res, err); }
};

export const stats = async (req, res) => {
    try {
        const { vendor_id = '', branch_id = '' } = req.query;
        const result = await svc.statsOrders({
            vendorId: vendor_id ? Number(vendor_id) : null,
            branchId: branch_id ? Number(branch_id) : null,
            actor: req.user,
        });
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

export const cancel = async (req, res) => {
    try {
        const row = await svc.cancelOrder(Number(req.params.id), { actor: req.user, remarks: req.body?.remarks });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

export const removeItems = async (req, res) => {
    try {
        const row = await svc.removeOrderItems(Number(req.params.id), {
            actor: req.user, itemIds: req.body?.item_ids, reason: req.body?.reason,
        });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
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
        const { q = '', status = '', date_from = '', date_to = '' } = req.query;
        const { rows, total } = await svc.listOrders({
            vendorId: req.user.sub,
            q, status, date_from, date_to, limit, offset, vendorSafe: true,
        });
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

        const rawItemId = req.query?.item_id;
        const expectedItemId = rawItemId === undefined ? null : Number(rawItemId);
        if (rawItemId !== undefined && (typeof rawItemId !== 'string' || !/^[1-9]\d*$/.test(rawItemId)
            || !Number.isInteger(expectedItemId) || expectedItemId > 2147483647))
            return res.status(400).json({ message: 'Invalid item_id.' });

        const order = await svc.getOrder(id, scopeFor(req));
        if (!order) return res.status(404).json({ message: 'Order not found.' });

        /* Keep line-number URLs compatible with existing sheets/archives.
           New callers also send the stable id so a concurrent removal cannot
           silently turn their old Item N link into a different product. */
        const line = Number(req.params.line);
        const items = order.items || [];
        if (!Number.isInteger(line) || line < 1)
            return res.status(404).json({ message: 'Item not found on this order.' });
        if (expectedItemId !== null && Number(items[line - 1]?.id) !== expectedItemId)
            return res.status(409).json({ message: 'Order items changed. Refresh the order and download this item again.' });
        if (line > items.length)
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
