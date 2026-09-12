/* ───────────────────────────────────────────────────────────────────────
   Vendor product controller — handles both vendor-side (scoped to
   req.user.sub) and manager-side (cross-vendor) endpoints.

   Vendor self-service routes pull vendorId from req.user.sub when
   req.user.account_type === 'vendor'.
   Staff routes pass actor=req.user into the service so audit rows
   carry the real reviewer.
   ─────────────────────────────────────────────────────────────────── */

import multer from 'multer';
import { catalogueProductPagination } from '../utils/pagination.js';
import { isAcceptedImageUpload, photoUploader } from '../utils/imagePipeline.js';
import { parseSheet } from '../services/bulkImport.service.js';
import * as svc from '../services/vendorProduct.service.js';
import { pool } from '../config/db.js';

export const uploader = photoUploader;

/* Separate multer instance for the bulk Excel/CSV upload. */
export const bulkUploader = multer({
    storage: multer.memoryStorage(),
    limits:  { fileSize: 16 * 1024 * 1024, files: 1 },
});

/* Multer for bulk PHOTOS. */
export const bulkPhotosUploader = multer({
    storage: multer.memoryStorage(),
    limits:  { fileSize: 20 * 1024 * 1024, files: 10000 },
    fileFilter: (_req, file, cb) => {
        if (!isAcceptedImageUpload(file)) {
            return cb(Object.assign(
                new Error(`"${file.originalname}" is not a JPG, PNG or WEBP image.`),
                { status: 422 },
            ));
        }
        cb(null, true);
    },
});

const ok   = (res, body) => res.json(body);
const fail = (res, err) => {
    console.error('vendorProduct.controller error:', err);
    const status = err.status || 500;
    const isDev  = process.env.NODE_ENV === 'development';

    let message = err.message || 'Server error.';
    let errors  = err.errors;

    if (!isDev) {
        if (![422, 400, 404, 409, 403, 401].includes(status)) {
            message = 'An unexpected error occurred. Please contact support.';
            errors  = undefined;
        }
    }
    res.status(status).json({ message, ...(errors ? { errors } : {}) });
};

const vendorIdFromReq = (req) => {
    if (req.user?.account_type !== 'vendor') {
        const err = Object.assign(new Error('This endpoint is for vendors only.'), { status: 403 });
        throw err;
    }
    return req.user.sub;
};

// ═══════════════════════════════════════════════════════════════════════
//   Vendor self-service
// ═══════════════════════════════════════════════════════════════════════

export const listMine = async (req, res) => {
    try {
        const vendorId = vendorIdFromReq(req);
        const { page, perPage, limit, offset } = catalogueProductPagination(req.query);
        const { q = '', status = '', master_category = '' } = req.query;
        const { rows, total, counts } = await svc.listVendorProducts({
            vendorId, q, status, master_category, limit, offset,
        });
        ok(res, {
            data: rows,
            counts,
            pagination: { page, perPage, total, pages: Math.max(1, Math.ceil(total / perPage)) },
        });
    } catch (err) { fail(res, err); }
};

export const getMine = async (req, res) => {
    try {
        const vendorId = vendorIdFromReq(req);
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0)
            return res.status(400).json({ message: 'Invalid product id.' });
        const row = await svc.getVendorProduct(id, { vendorId });
        if (!row) return res.status(404).json({ message: 'Product not found.' });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

export const createMine = async (req, res) => {
    try {
        const vendorId = vendorIdFromReq(req);
        const row = await svc.createVendorProduct(req.body, { vendorId, actor: req.user });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

export const updateMine = async (req, res) => {
    try {
        const vendorId = vendorIdFromReq(req);
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0)
            return res.status(400).json({ message: 'Invalid product id.' });
        const row = await svc.updateVendorProduct(id, req.body, { vendorId, actor: req.user });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

export const updateStockMine = async (req, res) => {
    try {
        const vendorId = vendorIdFromReq(req);
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0)
            return res.status(400).json({ message: 'Invalid product id.' });
        const row = await svc.updateStockPcs(id, req.body?.stock_pcs, { vendorId });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

/* Submit a product for staff approval (formerly "Publish"). */
export const publishMine = async (req, res) => {
    try {
        const vendorId = vendorIdFromReq(req);
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0)
            return res.status(400).json({ message: 'Invalid product id.' });
        const row = await svc.publishVendorProduct(id, { vendorId, actor: req.user });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

/* Bulk submit (vendor). */
export const submitBulkMine = async (req, res) => {
    try {
        const vendorId = vendorIdFromReq(req);
        const ids = Array.isArray(req.body?.productIds) ? req.body.productIds : [];
        const out = await svc.bulkSubmitVendorProducts(ids, { vendorId, actor: req.user });
        ok(res, out);
    } catch (err) { fail(res, err); }
};

export const unpublishMine = async (req, res) => {
    try {
        const vendorId = vendorIdFromReq(req);
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0)
            return res.status(400).json({ message: 'Invalid product id.' });
        const row = await svc.unpublishVendorProduct(id, { vendorId, actor: req.user });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

/* Legacy alias — points to publish (now submit-for-approval). */
export const submitMine = publishMine;

export const cancelMine = async (req, res) => {
    try {
        const vendorId = vendorIdFromReq(req);
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0)
            return res.status(400).json({ message: 'Invalid product id.' });
        const out = await svc.cancelVendorProduct(id, { vendorId, reason: req.body?.reason, actor: req.user });
        ok(res, out);
    } catch (err) { fail(res, err); }
};

export const uploadMyPhotos = async (req, res) => {
    try {
        const vendorId = vendorIdFromReq(req);
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0)
            return res.status(400).json({ message: 'Invalid product id.' });
        if (!req.files?.length)
            return res.status(422).json({ message: 'At least one image file is required.' });
        const photos = await svc.addVendorProductPhotos(id, req.files, { vendorId });
        ok(res, { data: photos });
    } catch (err) { fail(res, err); }
};

export const deleteBulkMine = async (req, res) => {
    try {
        const vendorId = vendorIdFromReq(req);
        const out = await svc.bulkDeleteVendorProducts(req.body?.productIds, {
            vendorId, reason: req.body?.reason, actor: req.user,
        });
        ok(res, out);
    } catch (err) { fail(res, err); }
};

export const downloadBulkTemplate = async (req, res) => {
    try {
        /* Resolve which vendor the template should be tailored for.
           Vendor JWT → use req.user.sub. Staff browsing as a vendor
           → use ?vendor_id= or /:id param. Falls back to no-vendor
           (legacy unscoped template) if neither is present. */
        let vendor = null;
        let vendorId = null;
        if (req.user?.account_type === 'vendor') {
            vendorId = req.user.sub;
        } else if (req.params?.id && Number.isFinite(Number(req.params.id))) {
            vendorId = Number(req.params.id);
        } else if (req.query?.vendor_id && Number.isFinite(Number(req.query.vendor_id))) {
            vendorId = Number(req.query.vendor_id);
        }
        if (vendorId) {
            const r = await pool.query(
                `SELECT id, vendor_name, main_categories FROM vendors.accounts WHERE id = $1 LIMIT 1`,
                [vendorId],
            );
            if (r.rowCount) vendor = r.rows[0];
        }

        const buf = await svc.buildBulkTemplate(vendor);

        const safeName = vendor?.vendor_name
            ? `vendor-products-template-${String(vendor.vendor_name).replace(/[^\w]+/g, '_')}.xlsx`
            : 'vendor-products-template.xlsx';
        res.setHeader(
            'Content-Type',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
        res.end(buf);
    } catch (err) { fail(res, err); }
};

export const bulkUploadPhotos = async (req, res) => {
    try {
        const vendorId = vendorIdFromReq(req);
        if (!req.files?.length)
            return res.status(422).json({ message: 'At least one image is required.' });
        const out = await svc.bulkUploadPhotos(req.files, { vendorId });
        ok(res, out);
    } catch (err) { fail(res, err); }
};

export const bulkUpload = async (req, res) => {
    try {
        const vendorId = vendorIdFromReq(req);
        if (!req.file) return res.status(422).json({ message: 'Excel/CSV file is required.' });
        const rows = parseSheet(req.file.buffer, req.file.originalname);
        const dryRun = String(req.query.dryRun || '').toLowerCase() === 'true';
        const out = await svc.bulkInsertVendorProducts(rows, {
            vendorId,
            fileName: req.file.originalname,
            dryRun,
            actor: req.user,
        });
        ok(res, out);
    } catch (err) { fail(res, err); }
};

export const deleteMyPhoto = async (req, res) => {
    try {
        const vendorId = vendorIdFromReq(req);
        const photoId = Number(req.params.photoId);
        if (!Number.isFinite(photoId) || photoId <= 0)
            return res.status(400).json({ message: 'Invalid photo id.' });
        const out = await svc.deletePhoto(photoId, { vendorId });
        ok(res, out);
    } catch (err) { fail(res, err); }
};

// ═══════════════════════════════════════════════════════════════════════
//   Manager / admin — cross-vendor review
// ═══════════════════════════════════════════════════════════════════════

export const listAll = async (req, res) => {
    try {
        const { page, perPage, limit, offset } = catalogueProductPagination(req.query);
        const {
            q = '', vendor_id = '', status = '', master_category = '', sort = '',
            product_name = '', range_max_exclusive = false,
            net_weight_min = '', net_weight_max = '', carat_min = '', carat_max = '',
        } = req.query;
        const { rows, total, applied_statuses } = await svc.listAllVendorProducts({
            q, vendor_id, status, master_category, sort,
            product_name, range_max_exclusive,
            net_weight_min, net_weight_max, carat_min, carat_max,
            limit, offset,
            actorRole: req.user?.role,
        });
        ok(res, {
            data: rows,
            applied_statuses,
            pagination: { page, perPage, total, pages: Math.max(1, Math.ceil(total / perPage)) },
        });
    } catch (err) { fail(res, err); }
};

export const approvalSelection = async (req, res) => {
    try {
        const out = await svc.resolveApprovalSelection(req.body?.filters);
        ok(res, out);
    } catch (err) { fail(res, err); }
};

export const getOne = async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0)
            return res.status(400).json({ message: 'Invalid product id.' });
        const row = await svc.getVendorProduct(id, { actorRole: req.user?.role });
        if (!row) return res.status(404).json({ message: 'Product not found.' });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

/* ── Approval actions ─────────────────────────────────────────────── */

export const approveOne = async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0)
            return res.status(400).json({ message: 'Invalid product id.' });
        const row = await svc.approveVendorProduct(id, { actor: req.user });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

export const approveBulk = async (req, res) => {
    try {
        const ids = Array.isArray(req.body?.productIds) ? req.body.productIds : [];
        const out = await svc.bulkApproveVendorProducts(ids, {
            actor: req.user,
            operationId: req.body?.operationId,
        });
        ok(res, out);
    } catch (err) { fail(res, err); }
};

export const rejectOne = async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0)
            return res.status(400).json({ message: 'Invalid product id.' });
        const row = await svc.rejectVendorProduct(id, {
            reason: req.body?.reason,
            actor:  req.user,
        });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

export const rejectBulk = async (req, res) => {
    try {
        const ids = Array.isArray(req.body?.productIds) ? req.body.productIds : [];
        const out = await svc.bulkRejectVendorProducts(ids, {
            reason: req.body?.reason,
            actor:  req.user,
        });
        ok(res, out);
    } catch (err) { fail(res, err); }
};

export const deleteOne = async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0)
            return res.status(400).json({ message: 'Invalid product id.' });
        const row = await svc.deleteVendorProductByStaff(id, {
            reason: req.body?.reason,
            actor:  req.user,
        });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

export const deleteBulk = async (req, res) => {
    try {
        const ids = Array.isArray(req.body?.productIds) ? req.body.productIds : [];
        const out = await svc.bulkDeleteVendorProductsByStaff(ids, {
            reason: req.body?.reason,
            actor:  req.user,
        });
        ok(res, out);
    } catch (err) { fail(res, err); }
};

/* ── History (read; either vendor-self or staff-any) ──────────────── */

export const history = async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0)
            return res.status(400).json({ message: 'Invalid product id.' });
        const rows = await svc.getProductHistory(id, { user: req.user });
        ok(res, { data: rows });
    } catch (err) { fail(res, err); }
};
