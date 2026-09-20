/* ───────────────────────────────────────────────────────────────────────
   Vendor product controller — handles both vendor-side (scoped to
   req.user.sub) and manager-side (cross-vendor) endpoints.

   Vendor self-service routes pull vendorId from req.user.sub when
   req.user.account_type === 'vendor'.
   Staff routes pass actor=req.user into the service so audit rows
   carry the real reviewer.
   ─────────────────────────────────────────────────────────────────── */

import multer from 'multer';
import { operationalPagination } from '../utils/pagination.js';
import {
    isAcceptedImageUpload, photoUploader, uploadAbsPath, uploadFileExistsSync,
} from '../utils/imagePipeline.js';
import { sendError } from '../utils/httpError.js';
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
const FALLBACK_MESSAGE = 'Vendor product request could not be completed.';
/* Every handler replies through the shared sendError: 4xx keeps the
   service's user-facing message, 5xx never exposes internal text and logs
   only tag + code. Two structured 4xx payloads survive on top of it:
     errors   per-field validation messages (422)
     details  e.g. { ineligible: [...] } when an all-or-nothing delete is
              blocked (409), so the page can list every blocker. */
const fail = (res, err, fallback = FALLBACK_MESSAGE) => {
    const status = Number(err?.status);
    const structured = Number.isInteger(status) && status >= 400 && status <= 499
        && (Array.isArray(err?.errors) || (err?.details && typeof err.details === 'object'));
    if (!structured || res.headersSent) {
        return sendError(res, err, fallback, '[vendorProduct.controller]');
    }
    const message = typeof err.message === 'string' && err.message.trim() ? err.message : fallback;
    const code = typeof err.code === 'string' && err.code ? err.code : null;
    const body = { message };
    if (code) body.code = code;
    if (Array.isArray(err.errors)) body.errors = err.errors;
    if (err.details && typeof err.details === 'object') body.details = err.details;
    return res.status(status).json(body);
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
        const { page, perPage, limit, offset } = operationalPagination(req.query);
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
        const out = await svc.cancelVendorProduct(id, { vendorId });
        ok(res, out);
    } catch (err) { fail(res, err); }
};

/* GET /api/vendor/products/draft-selection?q=&master_category=
   Every own draft matching the tab's filters (all pages), capped. */
export const draftSelectionMine = async (req, res) => {
    try {
        const vendorId = vendorIdFromReq(req);
        const { q = '', master_category = '' } = req.query ?? {};
        const out = await svc.resolveVendorDraftSelection({ vendorId, q, master_category });
        ok(res, out);
    } catch (err) { fail(res, err); }
};

/* POST /api/vendor/products/delete-drafts { productIds } — own drafts only;
   everything else comes back in `skipped` with a reason. */
export const deleteDraftsMine = async (req, res) => {
    try {
        const vendorId = vendorIdFromReq(req);
        const ids = Array.isArray(req.body?.productIds) ? req.body.productIds : [];
        const out = await svc.bulkDeleteVendorDrafts(ids, { vendorId });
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
        const { page, perPage, limit, offset } = operationalPagination(req.query);
        const {
            q = '', vendor_id = '', status = '', master_category = '',
            net_weight_min = '', net_weight_max = '', carat_min = '', carat_max = '',
            sort = null, summary: summaryFlag = null,
        } = req.query;
        /* sort (oldest | newest | vendor | pieces) orders the whole filtered
           set server-side; an unknown value is a 400, never a silent default.
           summary=1 (the approval queue) adds a summary covering every page of
           the filtered set; without it `summary` is null and only the count
           runs, so the sidebar badge poll stays cheap. */
        const includeSummary = svc.resolveSummaryFlag(summaryFlag);
        const { rows, total, applied_statuses, applied_sort, summary } = await svc.listAllVendorProducts({
            q, vendor_id, status, master_category,
            net_weight_min, net_weight_max, carat_min, carat_max,
            limit, offset,
            actorRole: req.user?.role,
            sort,
            includeSummary,
        });
        ok(res, {
            data: rows,
            applied_statuses,
            applied_sort,
            summary,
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
        /* Staff detail applies the role's status whitelist and hides vendor
           contact details below the approval roles. A product outside the
           whitelist is a 404, exactly like a missing id. */
        const row = await svc.getVendorProduct(id, { actorRole: req.user?.role ?? null });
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

/* POST /api/vendors/products/delete-selection { productIds } — read-only
   preview: eligible products and every ineligible one with its reason and
   blocking order numbers. */
export const deleteSelection = async (req, res) => {
    try {
        const ids = Array.isArray(req.body?.productIds) ? req.body.productIds : [];
        const out = await svc.resolveStaffDeleteSelection(ids, { actor: req.user });
        ok(res, out);
    } catch (err) { fail(res, err); }
};

/* POST /api/vendors/products/delete-bulk { productIds, reason, mode }
   mode: all_or_nothing (default; 409 + details.ineligible) | skip_ineligible. */
export const deleteBulk = async (req, res) => {
    try {
        const ids = Array.isArray(req.body?.productIds) ? req.body.productIds : [];
        const out = await svc.bulkDeleteVendorProductsByStaff(ids, {
            reason: req.body?.reason,
            actor:  req.user,
            mode:   req.body?.mode,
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

// ═══════════════════════════════════════════════════════════════════════
//   Product photo bytes
// ═══════════════════════════════════════════════════════════════════════

/* Owner decision OQ-17 (U244): no catalog photo is served without sign-in
   any more, approved ones included. Every photo answer — the signed-in and
   signed-link routes below, /api/photos/:id and the legacy /uploads mounts
   (photo.routes.js), which now need a valid signed link — sends
   PRIVATE_PHOTO_CACHE_CONTROL, so no browser or shared proxy keeps a copy.
   PUBLIC_PHOTO_CACHE_CONTROL is the header /api/photos/:id used to send
   while approved photos were public; no route sends it now. */
export const PUBLIC_PHOTO_CACHE_CONTROL  = 'public, max-age=2592000, immutable';
export const PRIVATE_PHOTO_CACHE_CONTROL = 'private, no-store';

/**
 * Stream one vendors.product_photos row: BYTEA first, then the legacy
 * on-disk file for rows whose bytes were never backfilled. No row or no
 * bytes → 404. `db/...` paths are logical references, never real files.
 */
export const sendProductPhoto = (res, row, { cacheControl }) => {
    if (!row) return res.status(404).end();
    if (row.file_data) {
        res.setHeader('Cache-Control', cacheControl);
        res.setHeader('Content-Type', row.mime_type || 'image/webp');
        res.setHeader('Content-Length', row.file_data.length);
        return res.end(row.file_data);
    }
    if (row.file_path && !String(row.file_path).startsWith('db/')) {
        const abs = uploadAbsPath(row.file_path);
        if (abs && uploadFileExistsSync(row.file_path)) {
            res.setHeader('Cache-Control', cacheControl);
            res.setHeader('Content-Type', row.mime_type || 'image/webp');
            return res.sendFile(abs);
        }
    }
    return res.status(404).end();
};

const PHOTO_ERROR_MESSAGE = 'Photo could not be loaded.';

/**
 * Signed photo links (?exp=…&sig=…, see signPrivatePhotoQuery) for a plain
 * <img src>, mounted BEFORE requireAuth on both photo routes:
 *   - no exp / sig at all          → next(): the signed-in route decides
 *   - valid for this scope + photo → the photo, private, no-store
 *   - invalid or expired           → next() when a bearer token was sent
 *                                    (SafeProductImg's fallback), else 404
 * An invalid link never reaches the database.
 */
const signedLinkPhoto = (scope) => async (req, res, next) => {
    const { exp, sig } = req.query ?? {};
    if (exp === undefined && sig === undefined) return next();
    const valid = svc.verifyPrivatePhotoSignature({ scope, photoId: req.params.photoId, exp, sig });
    if (!valid && req.headers.authorization) return next();
    res.setHeader('Cache-Control', PRIVATE_PHOTO_CACHE_CONTROL);
    if (!valid) return res.status(404).end();
    try {
        const row = await svc.findSignedLinkProductPhoto(req.params.photoId);
        return sendProductPhoto(res, row, { cacheControl: PRIVATE_PHOTO_CACHE_CONTROL });
    } catch (err) {
        return sendError(res, err, PHOTO_ERROR_MESSAGE, `[vendorProduct.controller] signed ${scope} photo error:`);
    }
};

/** GET /api/vendors/products/photos/:photoId?exp&sig — staff signed link. */
export const getSignedStaffPhoto = signedLinkPhoto('staff');
/** GET /api/vendor/products/photos/:photoId?exp&sig — vendor signed link. */
export const getSignedVendorPhoto = signedLinkPhoto('vendor');

/** GET /api/vendors/products/photos/:photoId — staff. Approval roles see any
 *  status; manager / floor_manager / branch_manager only approved / ordered. */
export const getStaffPhoto = async (req, res) => {
    res.setHeader('Cache-Control', PRIVATE_PHOTO_CACHE_CONTROL);
    try {
        const photoId = svc.parsePhotoId(req.params.photoId);
        if (photoId === null) return res.status(400).json({ message: 'Invalid photo id.' });
        const row = await svc.findStaffProductPhoto(photoId, { actorRole: req.user?.role ?? null });
        return sendProductPhoto(res, row, { cacheControl: PRIVATE_PHOTO_CACHE_CONTROL });
    } catch (err) {
        return sendError(res, err, PHOTO_ERROR_MESSAGE, '[vendorProduct.controller] staff photo error:');
    }
};

/** GET /api/vendor/products/photos/:photoId — a vendor's own products, any status.
 *  Another vendor's photo is 404, never 403. */
export const getMyPhoto = async (req, res) => {
    res.setHeader('Cache-Control', PRIVATE_PHOTO_CACHE_CONTROL);
    try {
        const vendorId = vendorIdFromReq(req);
        const photoId = svc.parsePhotoId(req.params.photoId);
        if (photoId === null) return res.status(400).json({ message: 'Invalid photo id.' });
        const row = await svc.findVendorProductPhoto(photoId, { vendorId });
        return sendProductPhoto(res, row, { cacheControl: PRIVATE_PHOTO_CACHE_CONTROL });
    } catch (err) {
        return sendError(res, err, PHOTO_ERROR_MESSAGE, '[vendorProduct.controller] vendor photo error:');
    }
};
