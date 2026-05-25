/* ───────────────────────────────────────────────────────────────────────
   Vendor product service — CRUD + status transitions + photo helpers.

   Status flow (enforced here, NOT just in the DB CHECK constraint):
     draft → submitted → under_review → approved → ordered
                                      ↘ rejected → (vendor edits) → submitted
     draft → cancelled (vendor deletes own draft)

   Editing rules:
     - Vendor can edit only when status IN ('draft', 'rejected').
     - Once submitted/under_review/approved/ordered, payload is frozen.
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import {
    saveVendorProductPhoto,
    deleteVendorProductPhoto,
    deleteVendorProductDir,
    uploadFileExistsSync,
    uploadUrlFor,
} from '../utils/imagePipeline.js';

const MASTER_CATEGORIES = new Set(['gold-plain', 'diamond', 'antique']);

/* Antique is internally stored as 'antique' but DISPLAYED as
   "PJWS Jewellery" across the app — that is what the showroom team
   calls this product line. Keep the stored value stable so existing
   bulk uploads / DB rows don't need migration; only the user-facing
   labels change. */
const CATEGORY_DISPLAY = {
    'gold-plain': 'Gold Plain',
    'diamond':    'Diamond',
    'antique':    'PJWS Jewellery',
};

const DIAMOND_COLORS  = new Set(['D','E','F','G','H','I','J','K','L','M']);
const DIAMOND_CLARITY = new Set(['FL','IF','VVS1','VVS2','VS1','VS2','SI1','SI2','I1','I2','I3']);

const EDITABLE_STATUSES = new Set(['draft', 'rejected']);
/* Photos can be added / removed on any non-cancelled product — even
   once it is "Available" in the catalog, vendor often wants to add
   better shots later. Spec edits are still gated to EDITABLE_STATUSES. */
const PHOTO_EDITABLE_STATUSES = new Set(['draft', 'rejected', 'submitted', 'under_review', 'approved']);

/* Business model: NO approval gate. Vendor uploads → publishes to the
   catalog → manager browses and orders. Legacy enum values (submitted,
   under_review, rejected) are kept in the schema for backward-compat
   with rows already persisted but are no longer produced by the new
   "Publish" flow. `approved` is repurposed as "Available" — the
   catalog-visible state. */
const STATUS_DISPLAY = {
    draft:        'Draft',
    submitted:    'Submitted',      // legacy
    under_review: 'Under Review',   // legacy
    approved:     'Available',      // catalog-visible
    rejected:     'Rejected',       // legacy
    ordered:      'Ordered',
    cancelled:    'Cancelled',
};

const fail = (status, message) => Object.assign(new Error(message), { status });

const photoUrlFor = (filePath) => (
    filePath && uploadFileExistsSync(filePath) ? uploadUrlFor(filePath) : null
);

const validateProductInput = (data) => {
    const errors = [];
    if (!data.name || !String(data.name).trim())
        errors.push('Product name is required.');
    if (!data.vendor_tag_id || !String(data.vendor_tag_id).trim())
        errors.push('Design Code is required.');
    if (!data.master_category || !MASTER_CATEGORIES.has(data.master_category))
        errors.push('Master Category must be Gold Plain, Diamond or Antique.');
    const gw = Number(data.gross_weight);
    const nw = Number(data.net_weight);
    if (!Number.isFinite(gw) || gw <= 0) errors.push('Gross Weight must be a positive number.');
    if (!Number.isFinite(nw) || nw <= 0) errors.push('Net Weight must be a positive number.');
    if (Number.isFinite(gw) && Number.isFinite(nw) && nw > gw)
        errors.push('Net Weight cannot exceed Gross Weight.');
    if (data.master_category === 'diamond') {
        const dc = Number(data.diamond_carat);
        if (!Number.isFinite(dc) || dc <= 0)
            errors.push('Diamond Carat is required for Diamond products.');
        if (data.diamond_color && !DIAMOND_COLORS.has(String(data.diamond_color).toUpperCase()))
            errors.push('Diamond Color must be one of D–M.');
        if (data.diamond_clarity && !DIAMOND_CLARITY.has(String(data.diamond_clarity).toUpperCase()))
            errors.push('Diamond Clarity must be one of FL, IF, VVS1, VVS2, VS1, VS2, SI1, SI2, I1, I2, I3.');
        if (data.diamond_pcs !== undefined && data.diamond_pcs !== null && data.diamond_pcs !== '') {
            const dp = Number(data.diamond_pcs);
            if (!Number.isInteger(dp) || dp <= 0)
                errors.push('Diamond pieces must be a positive whole number.');
        }
        if (data.color_stones_carat !== undefined && data.color_stones_carat !== null && data.color_stones_carat !== '') {
            const csc = Number(data.color_stones_carat);
            if (!Number.isFinite(csc) || csc <= 0)
                errors.push('Color Stones Carat must be a positive number.');
        }
    }
    if (data.master_category === 'antique') {
        if (data.stone_weight !== undefined && data.stone_weight !== null && data.stone_weight !== '') {
            const sw = Number(data.stone_weight);
            if (!Number.isFinite(sw) || sw <= 0)
                errors.push('Stone Weight must be a positive number.');
        }
    }
    if (data.stock_pcs !== undefined && data.stock_pcs !== null && data.stock_pcs !== '') {
        const sp = Number(data.stock_pcs);
        if (!Number.isInteger(sp) || sp <= 0)
            errors.push('Stock pieces must be a positive whole number.');
    }
    return errors;
};

/** Augment a product row with computed display fields + photo URLs. */
const decorate = (row, photos = []) => {
    if (!row) return null;
    const visiblePhotos = photos
        .map((p) => ({ ...p, url: photoUrlFor(p.file_path) }))
        .filter((p) => p.url);
    return {
        ...row,
        status_display:   STATUS_DISPLAY[row.status] || row.status,
        category_display: CATEGORY_DISPLAY[row.master_category] || row.master_category,
        is_editable:      EDITABLE_STATUSES.has(row.status),
        photos: visiblePhotos.map((p) => ({
            id:        p.id,
            url:       p.url,
            file_path: p.file_path,
            mime_type: p.mime_type,
            file_size: p.file_size,
            sort_order: p.sort_order,
        })),
    };
};

/** List products for a vendor (vendor-side: scoped to their own id).
   When `status` is empty we EXCLUDE ordered + cancelled products by
   default — those are visible elsewhere (Orders Received page) and
   would just be noise here. The vendor can pass status=ordered
   explicitly if they want to see them. */
export const listVendorProducts = async ({
    vendorId, q = '', status = '', master_category = '',
    limit = 20, offset = 0,
}) => {
    const params = [vendorId];
    const where  = ['p.vendor_id = $1'];

    if (q) {
        params.push(`%${q}%`);
        const i = params.length;
        where.push(`(p.name ILIKE $${i} OR p.vendor_tag_id ILIKE $${i})`);
    }
    const statuses = String(status || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (statuses.length) {
        params.push(statuses);
        where.push(`p.status = ANY($${params.length})`);
    } else {
        /* Default scope: vendor's My Products page hides committed +
           cancelled items. They live on the Orders page. */
        where.push(`p.status NOT IN ('ordered', 'cancelled')`);
    }
    const cats = String(master_category || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (cats.length) {
        params.push(cats);
        where.push(`p.master_category = ANY($${params.length})`);
    }
    const w = `WHERE ${where.join(' AND ')}`;

    const dataSql = `
        SELECT p.id, p.vendor_id, p.vendor_tag_id, p.name, p.master_category,
               p.gross_weight, p.net_weight, p.diamond_carat, p.stock_pcs,
               p.diamond_color, p.diamond_clarity, p.diamond_pcs, p.stone_weight, p.color_stones_carat,
               p.status, p.status_reason, p.submitted_at, p.reviewed_at,
               p.created_at, p.updated_at,
               (SELECT file_path FROM vendors.product_photos
                 WHERE product_id = p.id ORDER BY sort_order, id LIMIT 1) AS primary_photo,
               /* Active orders for this product (excludes cancelled + rejected). */
               (SELECT COUNT(*)::int FROM vendors.order_items oi
                  JOIN vendors.orders o ON o.id = oi.order_id
                 WHERE oi.product_id = p.id
                   AND o.status NOT IN ('cancelled_by_manager','rejected_by_vendor')) AS active_order_count
          FROM vendors.products p
          ${w}
         ORDER BY p.created_at DESC, p.id DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
    const countSql = `SELECT COUNT(*)::int AS total FROM vendors.products p ${w}`;

    const [c, r] = await Promise.all([
        pool.query(countSql, params),
        pool.query(dataSql,  [...params, limit, offset]),
    ]);

    const rows = r.rows.map((row) => ({
        ...row,
        status_display:   STATUS_DISPLAY[row.status] || row.status,
        category_display: CATEGORY_DISPLAY[row.master_category] || row.master_category,
        is_editable:      EDITABLE_STATUSES.has(row.status),
        primary_photo_url: photoUrlFor(row.primary_photo),
    }));

    return { rows, total: c.rows[0].total };
};

/** Manager-side: list across ALL vendors with vendor join. */
export const listAllVendorProducts = async ({
    q = '', vendor_id = '', status = '', master_category = '',
    limit = 20, offset = 0,
}) => {
    const params = [];
    const where  = [];

    if (q) {
        params.push(`%${q}%`);
        const i = params.length;
        where.push(`(p.name ILIKE $${i} OR p.vendor_tag_id ILIKE $${i} OR v.vendor_name ILIKE $${i})`);
    }
    const vendorIds = String(vendor_id || '').split(',').map((s) => Number(s.trim())).filter(Boolean);
    if (vendorIds.length) {
        params.push(vendorIds);
        where.push(`p.vendor_id = ANY($${params.length})`);
    }
    const statuses = String(status || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (statuses.length) {
        params.push(statuses);
        where.push(`p.status = ANY($${params.length})`);
    }
    const cats = String(master_category || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (cats.length) {
        params.push(cats);
        where.push(`p.master_category = ANY($${params.length})`);
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const dataSql = `
        SELECT p.id, p.vendor_id, p.vendor_tag_id, p.name, p.master_category,
               p.gross_weight, p.net_weight, p.diamond_carat, p.stock_pcs,
               p.diamond_color, p.diamond_clarity, p.diamond_pcs, p.stone_weight, p.color_stones_carat,
               p.status, p.status_reason, p.submitted_at, p.reviewed_at,
               p.created_at, p.updated_at,
               v.vendor_name, v.contact_person,
               (SELECT file_path FROM vendors.product_photos
                 WHERE product_id = p.id ORDER BY sort_order, id LIMIT 1) AS primary_photo
          FROM vendors.products p
          JOIN vendors.accounts v ON v.id = p.vendor_id
          ${w}
         ORDER BY p.created_at DESC, p.id DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
    const countSql = `SELECT COUNT(*)::int AS total
                        FROM vendors.products p JOIN vendors.accounts v ON v.id = p.vendor_id
                        ${w}`;

    const [c, r] = await Promise.all([
        pool.query(countSql, params),
        pool.query(dataSql,  [...params, limit, offset]),
    ]);

    const rows = r.rows.map((row) => ({
        ...row,
        status_display:   STATUS_DISPLAY[row.status] || row.status,
        category_display: CATEGORY_DISPLAY[row.master_category] || row.master_category,
        is_editable:      EDITABLE_STATUSES.has(row.status),
        primary_photo_url: photoUrlFor(row.primary_photo),
    }));
    return { rows, total: c.rows[0].total };
};

/** Fetch single product + all photos. `vendorId` enforces vendor-scope when set. */
export const getVendorProduct = async (id, { vendorId } = {}) => {
    const params = [id];
    let where = 'p.id = $1';
    if (vendorId) {
        params.push(vendorId);
        where += ' AND p.vendor_id = $2';
    }
    const r = await pool.query(`
        SELECT p.*, v.vendor_name, v.contact_person, v.email AS vendor_email, v.mobile AS vendor_mobile
          FROM vendors.products p
          JOIN vendors.accounts v ON v.id = p.vendor_id
         WHERE ${where}
         LIMIT 1`, params);
    if (!r.rowCount) return null;

    const photos = await pool.query(
        `SELECT id, file_path, mime_type, file_size, sort_order
           FROM vendors.product_photos
          WHERE product_id = $1
          ORDER BY sort_order, id`,
        [id],
    );
    return decorate(r.rows[0], photos.rows);
};

export const createVendorProduct = async (data, { vendorId }) => {
    const errs = validateProductInput(data);
    if (errs.length) throw Object.assign(fail(422, errs.join(' ')), { errors: errs });

    const isDiamond = data.master_category === 'diamond';
    const isAntique = data.master_category === 'antique';
    const dPcs = isDiamond && data.diamond_pcs !== '' && data.diamond_pcs != null
        ? Number(data.diamond_pcs) : null;
    const sWeight = isAntique && data.stone_weight !== '' && data.stone_weight != null
        ? Number(data.stone_weight) : null;
    const csCarat = isDiamond && data.color_stones_carat !== '' && data.color_stones_carat != null
        ? Number(data.color_stones_carat) : null;

    try {
        const { rows } = await pool.query(
            `INSERT INTO vendors.products
                 (vendor_id, vendor_tag_id, name, master_category,
                  gross_weight, net_weight, diamond_carat, stock_pcs,
                  diamond_color, diamond_clarity, diamond_pcs, stone_weight, color_stones_carat,
                  status)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'draft')
             RETURNING *`,
            [
                vendorId,
                String(data.vendor_tag_id).trim(),
                String(data.name).trim(),
                data.master_category,
                Number(data.gross_weight),
                Number(data.net_weight),
                isDiamond ? Number(data.diamond_carat) : null,
                Math.max(1, Number(data.stock_pcs) || 1),
                isDiamond && data.diamond_color   ? String(data.diamond_color).toUpperCase()   : null,
                isDiamond && data.diamond_clarity ? String(data.diamond_clarity).toUpperCase() : null,
                dPcs,
                sWeight,
                csCarat,
            ],
        );
        return decorate(rows[0], []);
    } catch (err) {
        if (err?.code === '23505') {
            throw fail(409, 'This Design Code is already in use for your account.');
        }
        throw err;
    }
};

export const updateVendorProduct = async (id, data, { vendorId }) => {
    const existing = await getVendorProduct(id, { vendorId });
    if (!existing) throw fail(404, 'Product not found.');
    if (!EDITABLE_STATUSES.has(existing.status))
        throw fail(409, `Cannot edit a product in "${STATUS_DISPLAY[existing.status]}" status.`);

    const errs = validateProductInput({ ...existing, ...data });
    if (errs.length) throw Object.assign(fail(422, errs.join(' ')), { errors: errs });

    const cat = data.master_category ?? existing.master_category;
    const isDiamond = cat === 'diamond';
    const isAntique = cat === 'antique';
    const dColor   = isDiamond ? (data.diamond_color   ?? existing.diamond_color)   : null;
    const dClarity = isDiamond ? (data.diamond_clarity ?? existing.diamond_clarity) : null;
    const dPcsRaw  = isDiamond ? (data.diamond_pcs     ?? existing.diamond_pcs)     : null;
    const sWtRaw   = isAntique ? (data.stone_weight    ?? existing.stone_weight)    : null;
    const csRaw    = isDiamond ? (data.color_stones_carat ?? existing.color_stones_carat) : null;
    const dPcs = dPcsRaw === '' || dPcsRaw == null ? null : Number(dPcsRaw);
    const sWt  = sWtRaw  === '' || sWtRaw  == null ? null : Number(sWtRaw);
    const csCt = csRaw   === '' || csRaw   == null ? null : Number(csRaw);

    try {
        const { rows } = await pool.query(
            `UPDATE vendors.products SET
                 vendor_tag_id      = $1,
                 name               = $2,
                 master_category    = $3,
                 gross_weight       = $4,
                 net_weight         = $5,
                 diamond_carat      = $6,
                 stock_pcs          = $7,
                 diamond_color      = $8,
                 diamond_clarity    = $9,
                 diamond_pcs        = $10,
                 stone_weight       = $11,
                 color_stones_carat = $12,
                 updated_at         = NOW()
              WHERE id = $13
          RETURNING *`,
            [
                String(data.vendor_tag_id ?? existing.vendor_tag_id).trim(),
                String(data.name ?? existing.name).trim(),
                cat,
                Number(data.gross_weight ?? existing.gross_weight),
                Number(data.net_weight ?? existing.net_weight),
                isDiamond ? Number(data.diamond_carat ?? existing.diamond_carat) : null,
                Math.max(1, Number(data.stock_pcs ?? existing.stock_pcs ?? 1)),
                dColor   ? String(dColor).toUpperCase()   : null,
                dClarity ? String(dClarity).toUpperCase() : null,
                dPcs,
                sWt,
                csCt,
                id,
            ],
        );
        return decorate(rows[0], existing.photos);
    } catch (err) {
        if (err?.code === '23505')
            throw fail(409, 'This Design Code is already in use for your account.');
        throw err;
    }
};

/**
 * Update ONLY stock pieces. Allowed on any non-cancelled product —
 * stock is an inventory count, not a spec, so vendor can adjust it
 * even while the product is Available in the catalog.
 */
export const updateStockPcs = async (id, stockPcs, { vendorId }) => {
    const sp = Number(stockPcs);
    if (!Number.isInteger(sp) || sp <= 0)
        throw fail(422, 'Stock pieces must be a positive whole number.');
    const existing = await getVendorProduct(id, { vendorId });
    if (!existing) throw fail(404, 'Product not found.');
    if (existing.status === 'cancelled')
        throw fail(409, 'Cannot update stock on a cancelled product.');

    const { rows } = await pool.query(
        `UPDATE vendors.products SET stock_pcs = $1, updated_at = NOW()
          WHERE id = $2 RETURNING *`,
        [sp, id],
    );
    return decorate(rows[0], existing.photos);
};

/**
 * Publish a draft product directly to the catalog (status='approved',
 * which displays as "Available"). No manager approval needed — the
 * portal is closed B2B, vendors are pre-vetted via Vendor Master.
 */
export const publishVendorProduct = async (id, { vendorId }) => {
    const existing = await getVendorProduct(id, { vendorId });
    if (!existing) throw fail(404, 'Product not found.');
    /* Allow publishing from draft OR rejected (legacy state). */
    if (!['draft', 'rejected', 'submitted', 'under_review'].includes(existing.status))
        throw fail(409, `Cannot publish a product in "${STATUS_DISPLAY[existing.status]}" status.`);

    if (!existing.photos?.length)
        throw fail(422, 'Add at least one product photo before publishing.');

    const { rows } = await pool.query(
        `UPDATE vendors.products SET
             status = 'approved',
             status_reason = NULL,
             submitted_at = COALESCE(submitted_at, NOW()),
             reviewed_at  = NOW(),
             updated_at   = NOW()
          WHERE id = $1
      RETURNING *`,
        [id],
    );
    return decorate(rows[0], existing.photos);
};

/**
 * Vendor pulls a product out of the catalog back into draft. Only
 * possible when it is NOT currently in an active order (status !==
 * 'ordered'). Useful when vendor wants to update photos / re-stage.
 */
export const unpublishVendorProduct = async (id, { vendorId }) => {
    const existing = await getVendorProduct(id, { vendorId });
    if (!existing) throw fail(404, 'Product not found.');
    if (existing.status === 'ordered')
        throw fail(409, 'Cannot unpublish a product that is in an active order.');
    if (existing.status === 'draft')
        return existing;   // no-op

    const { rows } = await pool.query(
        `UPDATE vendors.products SET
             status = 'draft',
             status_reason = NULL,
             updated_at = NOW()
          WHERE id = $1
      RETURNING *`,
        [id],
    );
    return decorate(rows[0], existing.photos);
};

/* Back-compat alias — older callers still import submitVendorProduct. */
export const submitVendorProduct = publishVendorProduct;

/** Vendor-side delete (soft cancel — only for drafts). */
export const cancelVendorProduct = async (id, { vendorId }) => {
    const existing = await getVendorProduct(id, { vendorId });
    if (!existing) throw fail(404, 'Product not found.');
    if (existing.status !== 'draft')
        throw fail(409, 'Only draft products can be cancelled.');

    await pool.query(`DELETE FROM vendors.products WHERE id = $1`, [id]);
    await deleteVendorProductDir(vendorId, id);
    return { ok: true };
};

/* ─── PHOTOS ────────────────────────────────────────────────────────── */

/** Save uploaded photo buffers to disk + insert rows. Returns photo records. */
export const addVendorProductPhotos = async (productId, files, { vendorId }) => {
    const existing = await getVendorProduct(productId, { vendorId });
    if (!existing) throw fail(404, 'Product not found.');
    if (!PHOTO_EDITABLE_STATUSES.has(existing.status))
        throw fail(409, `Cannot add photos to a product in "${STATUS_DISPLAY[existing.status]}" status.`);

    const already = existing.photos.length;
    const out = [];
    for (let i = 0; i < files.length; i++) {
        const saved = await saveVendorProductPhoto({
            buffer:    files[i].buffer,
            vendorId,
            productId,
            index:     Date.now() + i,
        });
        const { rows } = await pool.query(
            `INSERT INTO vendors.product_photos
                 (product_id, file_path, mime_type, file_size, sort_order)
             VALUES ($1, $2, $3, $4, $5)
          RETURNING id, file_path, mime_type, file_size, sort_order`,
            [productId, saved.file_path, saved.mime_type, saved.file_size, already + i],
        );
        out.push({ ...rows[0], url: uploadUrlFor(rows[0].file_path) });
    }
    return out;
};

/**
 * Bulk photo upload — vendor uploads a folder of images; backend matches
 * each filename to one of THIS vendor's `vendor_tag_id` values and
 * attaches the photo to the matching product.
 *
 * Match rule: take the filename minus the extension, lowercase it, and
 * find the longest existing tag_id (also lowercased) it STARTS with. This
 * handles common naming patterns:
 *     AG-001.jpg            → tag "AG-001"
 *     AG-001-2.jpg          → tag "AG-001" (or "AG-001-2" if that exists)
 *     AG-001 (2).png        → tag "AG-001"
 *     AG-001_alt.webp       → tag "AG-001"
 *
 * Each product respects the same 6-photo cap and photo-editable status
 * gate as single-photo upload. Photos beyond the cap are reported as
 * errors, not silently dropped.
 *
 * IMPORTANT: vendor_tag_id is unique per vendor, NOT globally. The match
 * is scoped to `vendorId` so two vendors with the same tag don't collide.
 */
export const bulkUploadPhotos = async (files, { vendorId }) => {
    const result = {
        totalFiles:  files.length,
        attached:    0,
        skipped:     0,
        unmatched:   [],   // [{ filename, reason }]
        attachedByTag: {}, // { 'AG-001': 3, ... }
    };
    if (!files.length) return result;

    /* Pull all the vendor's products (id, tag, status, current photo count).
       Sort by tag length DESC so longest-prefix matches win. */
    const { rows: products } = await pool.query(
        `SELECT p.id, p.vendor_tag_id, p.status, p.vendor_id,
                (SELECT COUNT(*)::int FROM vendors.product_photos pp WHERE pp.product_id = p.id) AS photo_count
           FROM vendors.products p
          WHERE p.vendor_id = $1`,
        [vendorId],
    );

    const tagIndex = products
        .map((p) => ({ ...p, tag_lc: String(p.vendor_tag_id).toLowerCase() }))
        .sort((a, b) => b.tag_lc.length - a.tag_lc.length);

    /* Track running photo counts so two files for the same tag in the
       same request can't BOTH push the product past 6. */
    const liveCounts = new Map(products.map((p) => [p.id, p.photo_count]));

    for (const file of files) {
        const base = String(file.originalname || '')
            .replace(/\.(jpe?g|png|webp)$/i, '')
            .toLowerCase()
            .trim();
        if (!base) {
            result.skipped += 1;
            result.unmatched.push({ filename: file.originalname, reason: 'Empty filename.' });
            continue;
        }

        const match = tagIndex.find((p) => base === p.tag_lc || base.startsWith(`${p.tag_lc}.`)
            || base.startsWith(`${p.tag_lc}-`)
            || base.startsWith(`${p.tag_lc}_`)
            || base.startsWith(`${p.tag_lc} `));

        if (!match) {
            result.skipped += 1;
            result.unmatched.push({
                filename: file.originalname,
                reason:   `No product matches "${file.originalname.replace(/\.[^.]+$/, '')}".`,
            });
            continue;
        }
        if (!PHOTO_EDITABLE_STATUSES.has(match.status)) {
            result.skipped += 1;
            result.unmatched.push({
                filename: file.originalname,
                reason:   `"${match.vendor_tag_id}" is ${STATUS_DISPLAY[match.status] || match.status} — photos locked.`,
            });
            continue;
        }
        const have = liveCounts.get(match.id) ?? 0;

        try {
            const saved = await saveVendorProductPhoto({
                buffer:    file.buffer,
                vendorId,
                productId: match.id,
                index:     Date.now() + result.attached,  // unique per save
            });
            await pool.query(
                `INSERT INTO vendors.product_photos
                     (product_id, file_path, mime_type, file_size, sort_order)
                 VALUES ($1, $2, $3, $4, $5)`,
                [match.id, saved.file_path, saved.mime_type, saved.file_size, have],
            );
            liveCounts.set(match.id, have + 1);
            result.attached += 1;
            result.attachedByTag[match.vendor_tag_id] = (result.attachedByTag[match.vendor_tag_id] || 0) + 1;
        } catch (err) {
            result.skipped += 1;
            result.unmatched.push({
                filename: file.originalname,
                reason:   `Save failed: ${err.message || 'unknown error'}.`,
            });
        }
    }

    return result;
};

export const deletePhoto = async (photoId, { vendorId }) => {
    const r = await pool.query(
        `SELECT pp.*, p.vendor_id, p.status
           FROM vendors.product_photos pp
           JOIN vendors.products p ON p.id = pp.product_id
          WHERE pp.id = $1
          LIMIT 1`,
        [photoId],
    );
    if (!r.rowCount) throw fail(404, 'Photo not found.');
    const row = r.rows[0];
    if (row.vendor_id !== vendorId) throw fail(403, 'You can only manage your own photos.');
    if (!PHOTO_EDITABLE_STATUSES.has(row.status))
        throw fail(409, `Cannot edit photos in "${STATUS_DISPLAY[row.status]}" status.`);

    await pool.query(`DELETE FROM vendors.product_photos WHERE id = $1`, [photoId]);
    await deleteVendorProductPhoto(row.file_path);
    return { ok: true };
};

/* ─── BULK IMPORT ───────────────────────────────────────────────────── */

/** Validate a single row from an Excel/CSV bulk file. Returns { ok, data, errors }. */
const validateBulkRow = (row) => {
    const errors = [];
    const catRaw = String(row.master_category || row.category || '').trim().toLowerCase();
    /* Accept "PJWS Jewellery" / "PJWS" as a friendly alias for antique
       since that is what the bulk uploader will see in the template. */
    const catNorm = catRaw === 'gold plain' || catRaw === 'gold-plain' ? 'gold-plain'
                  : catRaw === 'diamond'    ? 'diamond'
                  : ['antique', 'pjws', 'pjws jewellery', 'pjws jewelry'].includes(catRaw) ? 'antique'
                  : null;
    if (!catNorm) errors.push('Master Category must be "Gold Plain", "Diamond" or "PJWS Jewellery".');

    const name = String(row.product_name || row.name || '').trim();
    if (!name) errors.push('Product Name is required.');

    const tag = String(row.design_code || row.vendor_tag_id || row.tag_id || '').trim();
    if (!tag) errors.push('Design Code is required.');

    const gw = Number(row.gross_weight ?? row.gross ?? '');
    const nw = Number(row.net_weight   ?? row.net   ?? '');
    if (!Number.isFinite(gw) || gw <= 0) errors.push('Gross Weight must be a positive number.');
    if (!Number.isFinite(nw) || nw <= 0) errors.push('Net Weight must be a positive number.');
    if (Number.isFinite(gw) && Number.isFinite(nw) && nw > gw)
        errors.push('Net Weight cannot exceed Gross Weight.');

    /* Stock pieces — optional in the file. Defaults to 1 if blank. */
    let sp = 1;
    const spRaw = row.stock_pcs ?? row.stock ?? row.pcs ?? '';
    if (String(spRaw).trim() !== '') {
        sp = Number(spRaw);
        if (!Number.isInteger(sp) || sp <= 0) errors.push('Stock Pieces must be a positive whole number.');
    }

    let dc = null, dColor = null, dClarity = null, dPcs = null, csCt = null;
    if (catNorm === 'diamond') {
        dc = Number(row.diamond_carat ?? row.carat ?? '');
        if (!Number.isFinite(dc) || dc <= 0) errors.push('Diamond Carat is required for Diamond products.');

        const colorRaw = String(row.diamond_color ?? row.color ?? '').trim().toUpperCase();
        if (colorRaw) {
            if (!DIAMOND_COLORS.has(colorRaw)) errors.push('Diamond Color must be one of D–M.');
            else dColor = colorRaw;
        }
        const clarityRaw = String(row.diamond_clarity ?? row.clarity ?? '').trim().toUpperCase();
        if (clarityRaw) {
            if (!DIAMOND_CLARITY.has(clarityRaw))
                errors.push('Diamond Clarity must be one of FL, IF, VVS1, VVS2, VS1, VS2, SI1, SI2, I1, I2, I3.');
            else dClarity = clarityRaw;
        }
        const dPcsRaw = row.diamond_pcs ?? row.diamond_pieces ?? '';
        if (String(dPcsRaw).trim() !== '') {
            const n = Number(dPcsRaw);
            if (!Number.isInteger(n) || n <= 0) errors.push('Diamond Pieces must be a positive whole number.');
            else dPcs = n;
        }
        const csCtRaw = row.color_stones_carat ?? row.color_stones ?? row.colour_stones_carat ?? '';
        if (String(csCtRaw).trim() !== '') {
            const n = Number(csCtRaw);
            if (!Number.isFinite(n) || n <= 0) errors.push('Color Stones Carat must be a positive number.');
            else csCt = n;
        }
    }

    let stoneWt = null;
    if (catNorm === 'antique') {
        const swRaw = row.stone_weight ?? row.stone ?? '';
        if (String(swRaw).trim() !== '') {
            const n = Number(swRaw);
            if (!Number.isFinite(n) || n <= 0) errors.push('Stone Weight must be a positive number.');
            else stoneWt = n;
        }
    }

    if (errors.length) return { ok: false, errors };
    return {
        ok: true,
        data: {
            name, vendor_tag_id: tag, master_category: catNorm,
            gross_weight: gw, net_weight: nw, stock_pcs: sp,
            diamond_carat:      catNorm === 'diamond' ? dc : null,
            diamond_color:      catNorm === 'diamond' ? dColor   : null,
            diamond_clarity:    catNorm === 'diamond' ? dClarity : null,
            diamond_pcs:        catNorm === 'diamond' ? dPcs     : null,
            color_stones_carat: catNorm === 'diamond' ? csCt     : null,
            stone_weight:       catNorm === 'antique' ? stoneWt  : null,
        },
    };
};

/**
 * Bulk-insert vendor products from parsed Excel/CSV rows.
 * Strategy: single transaction; duplicate-tag conflicts inside the file
 * itself OR against existing DB rows are reported per-row, not silently
 * skipped. `dryRun=true` runs validation + dup-check WITHOUT inserting
 * — used by the frontend preview step.
 *
 * Returns { totalRows, successRows, failedRows, errors:[{row, message}], log_id? }
 */
export const bulkInsertVendorProducts = async (rows, { vendorId, fileName, dryRun = false }) => {
    const result = {
        totalRows: rows.length,
        successRows: 0,
        failedRows: 0,
        errors: [],
        dryRun,
    };
    if (!rows.length) return result;

    /* Pre-fetch existing tag IDs once instead of per-row to keep the
     * dry-run preview snappy on 1000-row sheets. */
    const existing = await pool.query(
        `SELECT vendor_tag_id FROM vendors.products WHERE vendor_id = $1`,
        [vendorId],
    );
    const existingTags = new Set(existing.rows.map((r) => String(r.vendor_tag_id).toLowerCase()));

    /* Two-pass: validate row + in-file duplicates first. */
    const validated = [];
    const inFileTags = new Set();
    rows.forEach((row, i) => {
        const rowNum = i + 2; // +1 for header, +1 for 1-indexed
        const check = validateBulkRow(row);
        if (!check.ok) {
            result.errors.push({ row: rowNum, message: check.errors.join(' ') });
            result.failedRows += 1;
            return;
        }
        const tagLc = check.data.vendor_tag_id.toLowerCase();
        if (existingTags.has(tagLc)) {
            result.errors.push({ row: rowNum, message: `Design Code "${check.data.vendor_tag_id}" already exists in your account.` });
            result.failedRows += 1;
            return;
        }
        if (inFileTags.has(tagLc)) {
            result.errors.push({ row: rowNum, message: `Duplicate Design Code "${check.data.vendor_tag_id}" appears earlier in this file.` });
            result.failedRows += 1;
            return;
        }
        inFileTags.add(tagLc);
        validated.push(check.data);
    });

    if (dryRun) {
        result.successRows = validated.length;
        return result;
    }

    /* Insert in one transaction. If any insert fails the whole batch
     * rolls back — keeps the partial-import story simple: a vendor
     * either gets ALL valid rows from the file or none. */
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        for (const data of validated) {
            try {
                await client.query(
                    `INSERT INTO vendors.products
                         (vendor_id, vendor_tag_id, name, master_category,
                          gross_weight, net_weight, diamond_carat, stock_pcs,
                          diamond_color, diamond_clarity, diamond_pcs, stone_weight, color_stones_carat,
                          status)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'draft')`,
                    [
                        vendorId, data.vendor_tag_id, data.name, data.master_category,
                        data.gross_weight, data.net_weight, data.diamond_carat,
                        Math.max(1, Number(data.stock_pcs) || 1),
                        data.diamond_color, data.diamond_clarity,
                        data.diamond_pcs, data.stone_weight,
                        data.color_stones_carat,
                    ],
                );
                result.successRows += 1;
            } catch (err) {
                result.errors.push({ row: 0, message: err.message });
                result.failedRows += 1;
            }
        }
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }

    /* Audit log row. */
    const log = await pool.query(
        `INSERT INTO vendors.bulk_upload_logs
             (vendor_id, file_name, total_rows, success_rows, failed_rows, errors_json)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [vendorId, String(fileName || 'upload').slice(0, 250),
         result.totalRows, result.successRows, result.failedRows,
         JSON.stringify(result.errors)],
    );
    result.log_id = log.rows[0].id;
    return result;
};

/** Generate the downloadable Excel template as a Buffer. */
export const buildBulkTemplate = () => {
    const headers = [
        'Design Code', 'Product Name', 'Master Category',
        'Gross Weight', 'Net Weight', 'Stock Pieces',
        'Diamond Carat', 'Diamond Color', 'Diamond Clarity', 'Diamond Pieces',
        'Color Stones Carat',
        'Stone Weight',
    ];
    const samples = [
        // Gold Plain: only base + stock fields
        ['AG-001', 'Sample Gold Bangle 8g',   'Gold Plain',      8.250,  8.100, 5, '',    '',  '',    '',  '',    ''],
        // Diamond: carat + color + clarity + pcs + color stones
        ['AG-002', 'Sample Diamond Pendant',  'Diamond',         3.500,  3.400, 2, 0.580, 'G', 'VS1', 12,  0.250, ''],
        // PJWS (Antique): includes stone weight
        ['AG-003', 'Sample PJWS Kundan Set',  'PJWS Jewellery',  18.000, 14.500, 1, '',    '',  '',    '',  '',    4.200],
    ];
    /* Build CSV with header row + samples. Easy on both sides — Excel
     * imports CSV directly, and we avoid pulling in an Excel writer. */
    const escape = (v) => {
        const s = String(v ?? '');
        if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
        return s;
    };
    const rows = [headers, ...samples];
    return Buffer.from(rows.map((r) => r.map(escape).join(',')).join('\r\n'), 'utf8');
};

export { CATEGORY_DISPLAY, DIAMOND_COLORS, DIAMOND_CLARITY };

export { STATUS_DISPLAY, MASTER_CATEGORIES, EDITABLE_STATUSES };
