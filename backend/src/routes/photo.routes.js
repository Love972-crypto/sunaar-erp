/* ───────────────────────────────────────────────────────────────────────
   Vendor product photos outside the signed-in photo routes.

   Owner decision OQ-17 (sixth batch, 14-Sep-2026): approved catalog photos
   REQUIRE SIGN-IN, like every other catalog photo (U244; U254 b keeps a
   removed product's photo on old orders, with sign-in still required). The
   owner confirmed with it (W2-05) that a photo URL is a short-lived signed
   link: one photo, one route, 4-5 hours, issued only inside an already
   authorised response, key derived from JWT_SECRET like the training media
   tickets (productPhotoLinks.js); a link keeps working until it expires even
   if the account is deactivated in the meantime.

   The API hands out only the two signed routes now:
     GET /api/vendors/products/photos/:id?exp&sig   staff
     GET /api/vendor/products/photos/:id?exp&sig    the owning vendor
   (vendorProduct.service.js photoUrlForRow / orderPhotoUrl; the norm order
   drawer's candidates in orderCapacity.service.js use the same builder).

   This file keeps the two older ways in, closed to anyone without a link:
   - GET /api/photos/:id answers 404 unless the request carries a valid
     signed link for that photo (?exp=…&sig=…), verified by the same
     verifyPrivatePhotoSignature the signed staff and vendor routes use
     (staff or vendor scope). Even then it serves only an approved or ordered
     product's photo; any other status is 404, exactly like a missing id.
   - createLegacyUploadsRouter() serves the pre-BYTEA files on disk
     (<UPLOAD_ROOT>/vendor-products/<vendor_id>/<product_id>/img-<n>.webp) at
     /api/uploads and /uploads. The vendor and product ids come from the
     path; a request needs a valid signed link for the photo row whose
     file_path is that path, of an approved or ordered product. Anything
     else, including every other path under UPLOAD_ROOT, is 404. Without a
     link the answer comes before any database read.

   Bytes come from vendors.product_photos.file_data (BYTEA), falling back to
   the legacy on-disk file when file_data IS NULL.

   Caching: every answer is `Cache-Control: private, no-store`
   (PRIVATE_PHOTO_CACHE_CONTROL), so no browser or shared proxy keeps a
   copy past its link. Production nginx must not serve /uploads straight
   from disk either, or it bypasses this router (imagePipeline.js).
   ─────────────────────────────────────────────────────────────────── */

import fs from 'node:fs';
import path from 'node:path';
import express, { Router } from 'express';
import { UPLOAD_ROOT } from '../utils/imagePipeline.js';
import { logInternalError } from '../utils/httpError.js';
import {
    PHOTO_URL_SCOPES,
    findPublicProductPhoto,
    findPublicUploadPhotoId,
    parsePhotoId,
    verifyPrivatePhotoSignature,
} from '../services/vendorProduct.service.js';
import {
    PRIVATE_PHOTO_CACHE_CONTROL,
    sendProductPhoto,
} from '../controllers/vendorProduct.controller.js';

/** True only for an unexpired signed link issued for this photo, staff or vendor scope. */
export const hasValidPhotoLink = ({ photoId, exp, sig }) => PHOTO_URL_SCOPES
    .some((scope) => verifyPrivatePhotoSignature({ scope, photoId, exp, sig }));

const router = Router();

router.get('/:id', async (req, res) => {
    res.setHeader('Cache-Control', PRIVATE_PHOTO_CACHE_CONTROL);
    try {
        const id = parsePhotoId(req.params.id);
        if (id === null) return res.status(400).end();
        const { exp, sig } = req.query ?? {};
        // No valid signed link: 404 before any database read (OQ-17).
        if (!hasValidPhotoLink({ photoId: id, exp, sig })) return res.status(404).end();
        const row = await findPublicProductPhoto(id);
        return sendProductPhoto(res, row, { cacheControl: PRIVATE_PHOTO_CACHE_CONTROL });
    } catch (err) {
        logInternalError('[photo.routes] serve error:', err);
        if (res.headersSent) return res.destroy();
        return res.status(500).end();
    }
});

export default router;

/* ─── Legacy on-disk uploads ─────────────────────────────────────────── */

/* The only files the static mounts may serve. The relative path is checked
   exactly as express.static will resolve it (decoded, normalised, no prefix
   stripping), so the product whose status is checked is the product whose
   file is sent. */
const LEGACY_VENDOR_UPLOAD = /^vendor-products\/([1-9]\d{0,9})\/([1-9]\d{0,9})\/[^/]+$/;

/** Map a request path under an uploads mount to { rel, vendorId, productId }, or null. */
export const resolveLegacyUploadProduct = (requestPath) => {
    let decoded;
    try {
        decoded = decodeURIComponent(String(requestPath ?? ''));
    } catch {
        return null;
    }
    if (decoded.includes('\0')) return null;
    const rel = path.posix.normalize(decoded.replace(/\\/g, '/').replace(/^\/+/, ''));
    if (rel.startsWith('../') || rel.includes('/../')) return null;
    const match = LEGACY_VENDOR_UPLOAD.exec(rel);
    if (!match) return null;
    const vendorId = parsePhotoId(match[1]);
    const productId = parsePhotoId(match[2]);
    if (vendorId === null || productId === null) return null;
    return { rel, vendorId, productId };
};

/** Lets a legacy upload through only with a valid signed link (OQ-17) for
 *  the photo row whose file_path is this path, of an approved or ordered
 *  product. Everything is private, no-store. */
export const publicUploadGate = async (req, res, next) => {
    res.setHeader('Cache-Control', PRIVATE_PHOTO_CACHE_CONTROL);
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(404).end();
    const target = resolveLegacyUploadProduct(req.path);
    const { exp, sig } = req.query ?? {};
    // No link at all: 404 before any database read.
    if (!target || exp === undefined || sig === undefined) return res.status(404).end();
    try {
        const photoId = await findPublicUploadPhotoId(target);
        if (photoId === null || !hasValidPhotoLink({ photoId, exp, sig })) return res.status(404).end();
        return next();
    } catch (err) {
        return next(err);
    }
};

/**
 * Router for /api/uploads and /uploads: signed-link and status gate →
 * express.static (no cache headers of its own; the gate sent private,
 * no-store) → fallback. When `fallbackUrl` is set (a developer machine
 * pointed at production) a signed photo missing on local disk is
 * 302-redirected to <fallbackUrl>/uploads/<path> with the same link query;
 * production leaves it unset.
 */
export const createLegacyUploadsRouter = ({ uploadRoot = UPLOAD_ROOT, fallbackUrl = '' } = {}) => {
    const root = path.resolve(uploadRoot);
    const fallbackBase = String(fallbackUrl || '').trim().replace(/\/+$/, '');
    const uploads = Router();

    uploads.use(publicUploadGate);
    uploads.use(express.static(root, {
        fallthrough: true,    // the fallback below sees requests for missing files
        cacheControl: false,  // publicUploadGate already sent private, no-store
        etag: true,
    }));
    uploads.use((req, res) => {
        /* Reaching here means express.static found no file. */
        const target = resolveLegacyUploadProduct(req.path);
        if (target) {
            const abs = path.resolve(root, ...target.rel.split('/'));
            try {
                if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return res.status(404).end();
            } catch { /* treat as missing */ }
            if (fallbackBase) {
                const encoded = target.rel.split('/').map(encodeURIComponent).join('/');
                const query = new URLSearchParams({ exp: String(req.query.exp), sig: String(req.query.sig) }).toString();
                return res.redirect(302, `${fallbackBase}/uploads/${encoded}?${query}`);
            }
        }
        return res.status(404).end();
    });
    return uploads;
};
