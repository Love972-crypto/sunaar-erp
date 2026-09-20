/* ───────────────────────────────────────────────────────────────────────
   Vendor controller — admin/manager-side handlers for vendors.accounts.

   Mirrors the error-handling shape of org.controller.js: validation
   errors (422) and conflicts (409) bubble up with their message; all
   other 5xx errors are sanitised in production.
   ─────────────────────────────────────────────────────────────────── */

import { PAGINATION_PAGE_SIZE, pagination } from '../utils/pagination.js';
import * as vendorSvc from '../services/vendor.service.js';

const ok   = (res, body) => res.json(body);
const fail = (res, err) => {
    console.error('vendor.controller error:', err);
    const status = err.status || 500;
    const isDev  = process.env.NODE_ENV === 'development';

    let message = err.message || 'Server error.';
    let errors  = err.errors;
    const clientError = status >= 400 && status < 500;

    if (!isDev) {
        if (status === 422 || status === 400 || status === 404 || status === 409 || status === 403 || status === 401) {
            message = err.message || 'Request failed.';
        } else {
            message = 'An unexpected error occurred. Please contact support.';
        }
        errors = undefined;
    }

    /* Service errors carry a stable machine code (and for VENDOR_HAS_OPEN_ORDERS
       the open-order list) so the page can react without parsing text. Raw
       driver errors have no status and never reach this branch. */
    const code    = clientError && typeof err.code === 'string' && /^[A-Z][A-Z0-9_]+$/.test(err.code) ? err.code : undefined;
    const details = code && err.details && typeof err.details === 'object' ? err.details : undefined;

    res.status(status).json({
        message,
        ...(errors ? { errors } : {}),
        ...(code ? { code } : {}),
        ...(details ? { details } : {}),
    });
};

const parseVendorId = (raw) => {
    const id = Number(raw);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
};

// ═══════════════════════════════════════════════════════════════════════
//   List + detail
// ═══════════════════════════════════════════════════════════════════════
export const listVendors = async (req, res) => {
    try {
        const { page, perPage, limit, offset } = pagination(req.query, {
            fixedPerPage: PAGINATION_PAGE_SIZE,
        });
        const { q = '', is_active = '', main_categories = '' } = req.query;
        /* req.user decides whether email and mobile are selected at all. */
        const { rows, total } = await vendorSvc.listVendors({
            q,
            is_active,
            main_categories,
            limit,
            offset,
        }, req.user);
        ok(res, { data: rows, pagination: { page, perPage, total, pages: Math.max(1, Math.ceil(total / perPage)) } });
    } catch (err) {
        fail(res, err);
    }
};

export const exportVendors = async (req, res) => {
    try {
        const { q = '', is_active = '', main_categories = '' } = req.query;
        const { buffer, filename, contentType } = await vendorSvc.exportVendorsXlsx({
            q,
            is_active,
            main_categories,
        });
        res.setHeader('Content-Type', contentType);
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', buffer.length);
        res.end(buffer);
    } catch (err) {
        console.error('vendor.controller export error:', err);
        res.status(500).json({ message: 'Unable to export the vendor list. Please try again.' });
    }
};

export const lookupVendors = async (_req, res) => {
    try {
        ok(res, { data: await vendorSvc.listVendorOptions() });
    } catch (err) {
        fail(res, err);
    }
};

export const getVendor = async (req, res) => {
    try {
        const id = parseVendorId(req.params.id);
        if (!id) return res.status(400).json({ message: 'Invalid vendor id.' });
        const row = await vendorSvc.findVendorById(id, req.user);
        if (!row) return res.status(404).json({ message: 'Vendor not found.' });
        ok(res, { data: row });
    } catch (err) {
        fail(res, err);
    }
};

/** GET /vendors/:id/open-orders — preview for the deactivation dialog. */
export const getVendorOpenOrders = async (req, res) => {
    try {
        const id = parseVendorId(req.params.id);
        if (!id) return res.status(400).json({ message: 'Invalid vendor id.' });
        const work = await vendorSvc.listVendorOpenWork(id, req.user);
        if (!work) return res.status(404).json({ message: 'Vendor not found.' });
        ok(res, { data: work });
    } catch (err) {
        fail(res, err);
    }
};

// ═══════════════════════════════════════════════════════════════════════
//   Create / Update / Deactivate
// ═══════════════════════════════════════════════════════════════════════
export const createVendor = async (req, res) => {
    try {
        const row = await vendorSvc.createVendor(req.body || {}, req.user);
        ok(res, { data: row });
    } catch (err) {
        fail(res, err);
    }
};

/** PUT /vendors/:id — `sessions_revoked` tells the page the vendor must sign in again. */
export const updateVendor = async (req, res) => {
    try {
        const id = parseVendorId(req.params.id);
        if (!id) return res.status(400).json({ message: 'Invalid vendor id.' });
        const saved = await vendorSvc.updateVendor(id, req.body || {}, req.user);
        if (!saved) return res.status(404).json({ message: 'Vendor not found.' });
        const { sessions_revoked: sessionsRevoked = false, ...row } = saved;
        ok(res, { data: row, sessions_revoked: sessionsRevoked });
    } catch (err) {
        fail(res, err);
    }
};

/**
 * PATCH /vendors/:id/status
 * body: { is_active: boolean, reason?: string, acknowledge_open_orders?: boolean,
 *         acknowledged_order_ids?: id[], acknowledged_fulfilment_ids?: id[] }
 * `reason` is required (3-1000 chars) when is_active is false. With open
 * orders, 409 { code: 'VENDOR_HAS_OPEN_ORDERS', details } until
 * acknowledge_open_orders is true and the two id lists (the list the actor
 * reviewed) cover every order and fulfilment still open.
 */
export const setVendorActive = async (req, res) => {
    try {
        const id = parseVendorId(req.params.id);
        if (!id) return res.status(400).json({ message: 'Invalid vendor id.' });
        const body = req.body || {};
        if (typeof body.is_active !== 'boolean')
            return res.status(422).json({ message: '`is_active` must be a boolean.' });
        if (body.acknowledge_open_orders !== undefined && typeof body.acknowledge_open_orders !== 'boolean')
            return res.status(422).json({ message: '`acknowledge_open_orders` must be a boolean.' });
        if (body.reason !== undefined && body.reason !== null && typeof body.reason !== 'string')
            return res.status(422).json({ message: '`reason` must be text.' });

        /* The service validates the id lists after its permission check. */
        const saved = await vendorSvc.setVendorActive(id, body.is_active, req.user, {
            reason: body.reason,
            acknowledge_open_orders: body.acknowledge_open_orders,
            acknowledged_order_ids: body.acknowledged_order_ids,
            acknowledged_fulfilment_ids: body.acknowledged_fulfilment_ids,
        });
        if (!saved) return res.status(404).json({ message: 'Vendor not found.' });
        const { status_changed: statusChanged = false, ...row } = saved;
        ok(res, { data: row, status_changed: statusChanged });
    } catch (err) {
        fail(res, err);
    }
};
