/* ───────────────────────────────────────────────────────────────────────
   Image upload pipeline — multer (memory) + sharp (resize + webp).

   Storage model (2026-05-26 onwards): vendor photo BYTES live in the
   database (vendors.product_photos.file_data, BYTEA). saveVendorProductPhoto
   does the sharp pipeline and returns the buffer for the caller to INSERT.
   No disk write happens for new uploads. The `file_path` column still
   stores a STRING — but for new rows it's a *logical reference* like
     db/<vendor_id>/<product_id>/img-<index>.webp
   (used only for debugging / dedup; never touched as a real path).

   LEGACY rows: pre-migration photos still live on disk at
     <UPLOAD_ROOT>/vendor-products/<vendor_id>/<product_id>/img-<n>.webp
   and `file_path` for those rows IS the relative disk path. Every photo
   route reads file_data first; if NULL, it falls back to reading the file
   off disk using uploadAbsPath().

   The disk helpers (uploadAbsPath / uploadFileExistsSync / etc.) remain
   exported because that fallback and the legacy /api/uploads and /uploads
   mounts (photo.routes.js createLegacyUploadsRouter) still need them. Owner
   decision OQ-17 (U244): those mounts answer 404 unless the request carries
   a valid signed photo link, and send private, no-store. A web server must
   therefore NOT serve /uploads straight from disk: an nginx passthrough
   would bypass the check. Production nginx has to route /uploads to this
   app (or deny it); confirming that needs production server access.
   ─────────────────────────────────────────────────────────────────── */

import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import multer from 'multer';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/* Resolve once at module load. Default = <repo>/backend/../uploads so
   local dev works without any extra env. Production sets UPLOAD_ROOT to
   /opt/sunaar-erp/uploads via .env. */
export const UPLOAD_ROOT = (() => {
    const fromEnv = process.env.UPLOAD_ROOT;
    if (fromEnv && fromEnv.trim()) return path.resolve(fromEnv.trim());
    return path.resolve(__dirname, '..', '..', '..', 'uploads');
})();

export const normalizeUploadPath = (relPath) => {
    const raw = String(relPath || '')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
        .replace(/^api\/uploads\//i, '')
        .replace(/^uploads\//i, '');
    const normalized = path.posix.normalize(raw);
    if (!normalized || normalized === '.' || normalized.startsWith('../') || normalized.includes('/../')) {
        return null;
    }
    return normalized;
};

export const uploadAbsPath = (relPath) => {
    const normalized = normalizeUploadPath(relPath);
    if (!normalized) return null;
    const abs = path.resolve(UPLOAD_ROOT, ...normalized.split('/'));
    const root = path.resolve(UPLOAD_ROOT);
    const rootWithSep = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
    if (abs !== root && !abs.startsWith(rootWithSep)) return null;
    return abs;
};

export const uploadUrlFor = (relPath) => {
    const normalized = normalizeUploadPath(relPath);
    if (!normalized) return null;
    return `/api/uploads/${normalized.split('/').map(encodeURIComponent).join('/')}`;
};

export const uploadFileExistsSync = (relPath) => {
    const abs = uploadAbsPath(relPath);
    return !!abs && fs.existsSync(abs);
};

export const uploadFileExists = async (relPath) => {
    const abs = uploadAbsPath(relPath);
    if (!abs) return false;
    try {
        await fs.promises.access(abs);
        return true;
    } catch {
        return false;
    }
};

export const ACCEPTED_IMAGE_MIME_TYPES = new Set([
    'image/jpeg', 'image/jpg', 'image/png', 'image/webp',
]);
export const ACCEPTED_IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);

export const isAcceptedImageUpload = (file) => {
    const mimetype = String(file?.mimetype || file?.type || '').toLowerCase();
    if (ACCEPTED_IMAGE_MIME_TYPES.has(mimetype)) return true;

    /* Some browsers/mobile pickers send valid images with a blank or
       application/octet-stream MIME. Let the extension through; sharp
       still verifies the actual bytes before anything is stored. */
    const ext = path.extname(String(file?.originalname || file?.name || '')).toLowerCase();
    return ACCEPTED_IMAGE_EXTENSIONS.has(ext);
};

const sourceHashFor = (buffer) =>
    crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 24);

/** Multer config — in-memory buffer, 20 MB per file. No file-count cap
   (vendor can upload as many as they want in one request; sanity ceiling
   at 10k just to keep multer's internal arrays from exploding). */
export const photoUploader = multer({
    storage: multer.memoryStorage(),
    limits:  { fileSize: 20 * 1024 * 1024, files: 10000 },
    fileFilter: (_req, file, cb) => {
        if (!isAcceptedImageUpload(file)) {
            return cb(Object.assign(new Error('Only JPG, PNG or WEBP images are allowed.'), { status: 422 }));
        }
        cb(null, true);
    },
});

/* (No more ensureDir — new photos go to BYTEA, not disk.) */

/* Logical reference string stored on new rows' file_path column.
   NOT a real disk path — the `db/` prefix is what marks a row as
   "lives in BYTEA, do not stat the filesystem". The backfill script
   uses the same prefix check to skip rows that are already DB-native. */
export const buildLogicalPath = (vendorId, productId, key) =>
    path.posix.join('db', String(vendorId), String(productId), `img-${key}.webp`);

/**
 * Sharp-transform one in-memory upload into a WebP buffer suitable for
 * INSERT into vendors.product_photos.file_data (BYTEA). Returns metadata
 * for the caller to write the row.
 *
 * NOTE: no disk write. Photo storage moved fully to PostgreSQL on
 * 2026-05-26 so backups + cross-environment sync work out of the box.
 *
 * Resizes longest edge to 1600px (no upscale) so vendor phone shots
 * (5–10 MP) become ~200–400 KB. Quality 82 is the sweet spot for
 * jewellery photography (chains/diamonds — detail-heavy).
 */
export const saveVendorProductPhoto = async ({ buffer, vendorId, productId, index }) => {
    const sourceHash = sourceHashFor(buffer);
    const out = await sharp(buffer)
        .rotate() // honour EXIF orientation
        .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 82 })
        .toBuffer({ resolveWithObject: true });

    return {
        relPath:    buildLogicalPath(vendorId, productId, sourceHash || index),
        sourceHash,
        buffer:     out.data,           // BYTEA payload
        mimeType:   'image/webp',
        sizeBytes:  out.data.length,
        width:      out.info.width,
        height:     out.info.height,
    };
};

/**
 * Generic image → WebP optimizer for non-vendor features (e.g. CRM
 * celebration photos). Honours EXIF orientation, caps the longest edge,
 * returns a compact WebP buffer ready to INSERT into a BYTEA column.
 */
export const optimizeImageToWebp = async (buffer, { maxEdge = 1280, quality = 82 } = {}) => {
    const out = await sharp(buffer)
        .rotate()
        .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true })
        .webp({ quality })
        .toBuffer({ resolveWithObject: true });
    return {
        buffer:    out.data,
        mime:      'image/webp',
        sizeBytes: out.data.length,
        width:     out.info.width,
        height:    out.info.height,
    };
};

/** Delete one photo from disk if it lives there. New-style `db/...` paths
 *  are no-ops (nothing to delete on disk — the DB row carries the bytes
 *  and the caller's DELETE FROM vendors.product_photos drops them). */
export const deleteVendorProductPhoto = async (relPath) => {
    if (!relPath) return;
    if (String(relPath).startsWith('db/')) return;  // DB-native — nothing on disk
    const abs = uploadAbsPath(relPath);
    if (!abs) return;
    try { await fs.promises.unlink(abs); }
    catch (err) { if (err?.code !== 'ENOENT') throw err; }
};

/** Bulk delete all on-disk photos for a product. Safe to call even when
 *  the product had only DB-native photos — the directory simply won't
 *  exist, which `rm -rf` ignores. */
export const deleteVendorProductDir = async (vendorId, productId) => {
    const abs = path.join(UPLOAD_ROOT, 'vendor-products', String(vendorId), String(productId));
    try { await fs.promises.rm(abs, { recursive: true, force: true }); }
    catch { /* ignore — best effort cleanup */ }
};
