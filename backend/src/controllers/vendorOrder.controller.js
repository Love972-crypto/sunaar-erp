import { operationalPagination } from '../utils/pagination.js';
import * as svc from '../services/vendorOrder.service.js';

const ok   = (res, body) => res.json(body);
const fail = (res, err) => {
    console.error('vendorOrder.controller error:', err);
    const status = err.status || 500;
    const isDev  = process.env.NODE_ENV === 'development';
    let message = err.message || 'Server error.';
    if (!isDev && ![422, 400, 404, 409, 403, 401].includes(status))
        message = 'An unexpected error occurred. Please contact support.';
    res.status(status).json({ message });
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
        });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

export const list = async (req, res) => {
    try {
        const { page, perPage, limit, offset } = operationalPagination(req.query);
        const { q = '', status = '', vendor_id = '', date_from = '', date_to = '' } = req.query;
        const { rows, total } = await svc.listOrders({
            vendorId: vendor_id ? Number(vendor_id) : null,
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
        const { vendor_id = '' } = req.query;
        const result = await svc.statsOrders({
            vendorId: vendor_id ? Number(vendor_id) : null,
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

export const cancel = async (req, res) => {
    try {
        const row = await svc.cancelOrder(Number(req.params.id), { actor: req.user, remarks: req.body?.remarks });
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
        const result = await svc.statsOrders({ vendorId: req.user.sub });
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
