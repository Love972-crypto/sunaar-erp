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

    if (!isDev) {
        if (status === 422 || status === 400 || status === 404 || status === 409 || status === 403 || status === 401) {
            message = err.message || 'Request failed.';
        } else {
            message = 'An unexpected error occurred. Please contact support.';
        }
        errors = undefined;
    }

    res.status(status).json({ message, ...(errors ? { errors } : {}) });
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
        const { rows, total } = await vendorSvc.listVendors({
            q,
            is_active,
            main_categories,
            limit,
            offset,
        });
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
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0)
            return res.status(400).json({ message: 'Invalid vendor id.' });
        const row = await vendorSvc.findVendorById(id);
        if (!row) return res.status(404).json({ message: 'Vendor not found.' });
        ok(res, { data: row });
    } catch (err) {
        fail(res, err);
    }
};

// ═══════════════════════════════════════════════════════════════════════
//   Create / Update / Deactivate
// ═══════════════════════════════════════════════════════════════════════
export const createVendor = async (req, res) => {
    try {
        const row = await vendorSvc.createVendor(req.body, req.user);
        ok(res, { data: row });
    } catch (err) {
        fail(res, err);
    }
};

export const updateVendor = async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0)
            return res.status(400).json({ message: 'Invalid vendor id.' });
        const row = await vendorSvc.updateVendor(id, req.body, req.user);
        if (!row) return res.status(404).json({ message: 'Vendor not found.' });
        ok(res, { data: row });
    } catch (err) {
        fail(res, err);
    }
};

/** PATCH /vendors/:id/status  body: { is_active: boolean } */
export const setVendorActive = async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0)
            return res.status(400).json({ message: 'Invalid vendor id.' });
        if (typeof req.body?.is_active !== 'boolean')
            return res.status(422).json({ message: '`is_active` must be a boolean.' });

        const row = await vendorSvc.setVendorActive(id, req.body.is_active, req.user);
        if (!row) return res.status(404).json({ message: 'Vendor not found.' });
        ok(res, { data: row });
    } catch (err) {
        fail(res, err);
    }
};
