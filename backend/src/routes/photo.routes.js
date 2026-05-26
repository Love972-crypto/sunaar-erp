/* ───────────────────────────────────────────────────────────────────────
   Vendor product photo serve endpoint.

   GET /api/photos/:id — streams a vendor product photo. Pulls bytes
   from vendors.product_photos.file_data (BYTEA) when present; falls
   back to the legacy on-disk file when file_data IS NULL (rows that
   predate the photos-to-DB migration and haven't been backfilled yet).

   Caching: photos are immutable per id — once a row exists its content
   never changes (vendors re-uploading creates a NEW row). So we send
   `Cache-Control: public, max-age=2592000, immutable` (30 days). Browsers
   + nginx (if proxying /api) will respect this, so subsequent loads are
   served from cache without hitting Node.

   No auth: photos are non-sensitive (vendor catalog images). If we ever
   need to gate them, plug requireAuth in here. The /api/uploads route
   was already public, so this preserves parity with how SafeProductImg
   already loaded photos.
   ─────────────────────────────────────────────────────────────────── */

import { Router } from 'express';
import { pool } from '../config/db.js';
import { uploadAbsPath, uploadFileExistsSync } from '../utils/imagePipeline.js';

const router = Router();

router.get('/:id', async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isFinite(id) || id <= 0) return res.status(400).end();

        const { rows } = await pool.query(
            `SELECT file_data, mime_type, file_path
               FROM vendors.product_photos
              WHERE id = $1`,
            [id],
        );
        const row = rows[0];
        if (!row) return res.status(404).end();

        /* Strong cache — photos are immutable per id. */
        res.setHeader('Cache-Control', 'public, max-age=2592000, immutable'); // 30 days
        res.setHeader('Content-Type', row.mime_type || 'image/webp');

        if (row.file_data) {
            res.setHeader('Content-Length', row.file_data.length);
            return res.end(row.file_data);
        }

        /* Legacy row: BYTEA is NULL because backfill hasn't run yet (or
           the file genuinely never made it to disk). Try the file. */
        if (row.file_path) {
            const abs = uploadAbsPath(row.file_path);
            if (abs && uploadFileExistsSync(row.file_path)) {
                return res.sendFile(abs);
            }
        }
        return res.status(404).end();
    } catch (err) {
        console.error('[photo.routes] serve error:', err.message);
        return res.status(500).end();
    }
});

export default router;
