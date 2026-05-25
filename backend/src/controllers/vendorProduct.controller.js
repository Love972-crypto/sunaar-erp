/* ───────────────────────────────────────────────────────────────────────
   Vendor product controller — handles both vendor-side (scoped to
   req.user.sub) and manager-side (cross-vendor) endpoints.

   Vendor self-service routes pull vendorId from req.user.sub when
   req.user.account_type === 'vendor'.
   Manager routes pass vendor_id via query for filtering.
   ─────────────────────────────────────────────────────────────────── */

import multer from 'multer';
import { pagination } from '../utils/pagination.js';
import { photoUploader } from '../utils/imagePipeline.js';
import { parseSheet } from '../services/bulkImport.service.js';
import * as svc from '../services/vendorProduct.service.js';

export const uploader = photoUploader;

/* Separate multer instance for the bulk Excel/CSV upload — different
   mime types, larger single file, only 1 file per request. */
export const bulkUploader = multer({
    storage: multer.memoryStorage(),
    limits:  { fileSize: 16 * 1024 * 1024, files: 1 },
});

/* Multer for bulk PHOTOS — many image files in one request. Per-file
   cap stays at 20 MB. No batch-count cap (sanity ceiling at 10k just to
   protect multer's internal arrays). File-type filter unchanged. */
const ACCEPTED_PHOTO_MIME = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
export const bulkPhotosUploader = multer({
    storage: multer.memoryStorage(),
    limits:  { fileSize: 20 * 1024 * 1024, files: 10000 },
    fileFilter: (_req, file, cb) => {
        if (!ACCEPTED_PHOTO_MIME.has(String(file.mimetype || '').toLowerCase())) {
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
        const { page, perPage, limit, offset } = pagination(req.query);
        const { q = '', status = '', master_category = '' } = req.query;
        const { rows, total } = await svc.listVendorProducts({
            vendorId, q, status, master_category, limit, offset,
        });
        ok(res, {
            data: rows,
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
        const row = await svc.createVendorProduct(req.body, { vendorId });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

export const updateMine = async (req, res) => {
    try {
        const vendorId = vendorIdFromReq(req);
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0)
            return res.status(400).json({ message: 'Invalid product id.' });
        const row = await svc.updateVendorProduct(id, req.body, { vendorId });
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

export const publishMine = async (req, res) => {
    try {
        const vendorId = vendorIdFromReq(req);
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0)
            return res.status(400).json({ message: 'Invalid product id.' });
        const row = await svc.publishVendorProduct(id, { vendorId });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

export const unpublishMine = async (req, res) => {
    try {
        const vendorId = vendorIdFromReq(req);
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0)
            return res.status(400).json({ message: 'Invalid product id.' });
        const row = await svc.unpublishVendorProduct(id, { vendorId });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

/* Legacy alias for back-compat with older clients. */
export const submitMine = publishMine;

export const cancelMine = async (req, res) => {
    try {
        const vendorId = vendorIdFromReq(req);
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0)
            return res.status(400).json({ message: 'Invalid product id.' });
        const out = await svc.cancelVendorProduct(id, { vendorId });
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

export const downloadBulkTemplate = async (_req, res) => {
    try {
        const buf = svc.buildBulkTemplate();
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="vendor-products-template.csv"');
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
        const { page, perPage, limit, offset } = pagination(req.query);
        const { q = '', vendor_id = '', status = '', master_category = '' } = req.query;
        const { rows, total } = await svc.listAllVendorProducts({
            q, vendor_id, status, master_category, limit, offset,
        });
        ok(res, {
            data: rows,
            pagination: { page, perPage, total, pages: Math.max(1, Math.ceil(total / perPage)) },
        });
    } catch (err) { fail(res, err); }
};

export const getOne = async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0)
            return res.status(400).json({ message: 'Invalid product id.' });
        const row = await svc.getVendorProduct(id);
        if (!row) return res.status(404).json({ message: 'Product not found.' });
        ok(res, { data: row });
    } catch (err) { fail(res, err); }
};

