/* ───────────────────────────────────────────────────────────────────────
   Image upload pipeline — multer (memory) + sharp (resize + webp).

   Vendor uploads land on disk at:
     <UPLOAD_ROOT>/vendor-products/<vendor_id>/<product_id>/img-<n>.webp

   Returned file_path is RELATIVE (e.g. "vendor-products/12/45/img-1.webp")
   so the upload root can move (local dev → /opt/sunaar-erp/uploads on
   VPS) without rewriting DB rows. nginx serves <UPLOAD_ROOT> at
   /uploads/ in production; Express does the same in dev.
   ─────────────────────────────────────────────────────────────────── */

import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

const ACCEPTED_MIME = new Set([
    'image/jpeg', 'image/jpg', 'image/png', 'image/webp',
]);

/** Multer config — in-memory buffer, 20 MB per file. No file-count cap
   (vendor can upload as many as they want in one request; sanity ceiling
   at 10k just to keep multer's internal arrays from exploding). */
export const photoUploader = multer({
    storage: multer.memoryStorage(),
    limits:  { fileSize: 20 * 1024 * 1024, files: 10000 },
    fileFilter: (_req, file, cb) => {
        if (!ACCEPTED_MIME.has(String(file.mimetype || '').toLowerCase())) {
            return cb(Object.assign(new Error('Only JPG, PNG or WEBP images are allowed.'), { status: 422 }));
        }
        cb(null, true);
    },
});

const ensureDir = async (dir) => {
    await fs.promises.mkdir(dir, { recursive: true });
};

/**
 * Persist one in-memory upload as a WebP file under
 *   <UPLOAD_ROOT>/<relDir>/img-<index>.webp
 * Returns metadata for inserting into vendors.product_photos.
 *
 * Resizes longest edge to 1600px (no upscale) so vendor phone shots
 * (5–10 MP) become ~200–400 KB. Quality 82 is the sweet spot for
 * jewellery photography (chains/diamonds — detail-heavy).
 */
export const saveVendorProductPhoto = async ({ buffer, vendorId, productId, index }) => {
    const relDir   = path.posix.join('vendor-products', String(vendorId), String(productId));
    const absDir   = path.join(UPLOAD_ROOT, relDir);
    await ensureDir(absDir);

    const fileName = `img-${index}.webp`;
    const relPath  = path.posix.join(relDir, fileName);
    const absPath  = path.join(absDir, fileName);

    const out = await sharp(buffer)
        .rotate() // honour EXIF orientation
        .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 82 })
        .toFile(absPath);

    return {
        file_path:  relPath,
        mime_type:  'image/webp',
        file_size:  out.size,
        width:      out.width,
        height:     out.height,
    };
};

/** Delete one photo from disk. Tolerant — missing file is not an error. */
export const deleteVendorProductPhoto = async (relPath) => {
    if (!relPath) return;
    const abs = uploadAbsPath(relPath);
    if (!abs) return;
    try { await fs.promises.unlink(abs); }
    catch (err) { if (err?.code !== 'ENOENT') throw err; }
};

/** Bulk delete all photos for a product (when product itself is deleted). */
export const deleteVendorProductDir = async (vendorId, productId) => {
    const abs = path.join(UPLOAD_ROOT, 'vendor-products', String(vendorId), String(productId));
    try { await fs.promises.rm(abs, { recursive: true, force: true }); }
    catch { /* ignore — best effort cleanup */ }
};
