/*
 * What Is Sold — photos of a sold piece (owner request 4-Oct-2026).
 *
 * Staff add up to five photos to a sold piece on the What Is Sold screen, and
 * the vendor sees them on the replacement order line that piece becomes.
 *
 * Identity: a piece is keyed by the sourceLineKey buildReplacementLine
 * computes (WIS- + sha256 of sale date, showroom code, invoice and normalised
 * tag), the value a send stores in vendors.order_items.source_line_key. The
 * photos therefore follow the piece onto its order with no link table, and a
 * re-sent piece keeps them. This file never hashes on its own.
 *
 * Storage: sales.what_is_sold_photos (migrations/2026_10_04_what_is_sold_photos.sql),
 * WebP BYTEA made by optimizeImageToWebp, the normalisation the advance-order
 * fulfilment photos use. Only a piece the What Is Sold list itself returns
 * may get photos: the upload resolves it with the list's own query, so a
 * request cannot name an invented sale. Five per piece, counted under a
 * per-piece advisory lock, so two uploads at once cannot pass five.
 *
 * Links: every URL is a short-lived signed link (OQ-17, U244), issued only
 * inside an authorised response (productPhotoLinks.js whatIsSoldPhotoUrl):
 *   staff  GET /api/sales/what-is-sold/photos/:id/image?exp&sig
 *   vendor GET /api/sales/what-is-sold/vendor-photos/:id/image?v&exp&sig
 * Without a link both routes need sign-in: the staff route the What Is Sold
 * roles, the vendor route the signed-in vendor. A vendor is served a photo
 * only while its piece is a line of a sent order of that vendor; anything
 * else is 404, never 403. Every answer is private, no-store.
 *
 * The Express handlers live at the end of this file, beside the rules they
 * apply; sales.routes.js mounts them.
 */

import multer from 'multer';
import sharp from 'sharp';
import { pool } from '../config/db.js';
import { isAcceptedImageUpload, optimizeImageToWebp } from '../utils/imagePipeline.js';
import { logInternalError, sendError } from '../utils/httpError.js';
import { ensureSchema } from './salesStorage.service.js';
import {
    buildReplacementLine,
    buildWhatIsSoldRowsQuery,
    isRealYmd,
    mapWhatIsSoldRow,
    normalizeWhatIsSoldFilters,
} from './whatIsSold.service.js';
import { parsePhotoId, verifyWhatIsSoldPhotoSignature, whatIsSoldPhotoUrl } from './productPhotoLinks.js';

export const MAX_PHOTOS_PER_PIECE = 5;
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

/* The same header every private photo answer sends (vendorProduct.controller.js
   PRIVATE_PHOTO_CACHE_CONTROL): no browser or shared proxy keeps a copy. */
export const PHOTO_CACHE_CONTROL = 'private, no-store';

/* undefined_table: the migration has not been applied yet. */
const STORAGE_MISSING = '42P01';
const ACCEPTED_FORMATS = new Set(['jpeg', 'png', 'webp']);

const errorWith = (status, message, code, extra = {}) => {
    const err = new Error(message);
    err.status = status;
    if (code) err.code = code;
    Object.assign(err, extra);
    return err;
};

const storageError = (error) => (error?.code === STORAGE_MISSING
    ? errorWith(409, 'Photo storage is not set up yet. Ask the administrator to apply the database update.', 'STORAGE_NOT_CONFIGURED')
    : error);

/* ─── Piece key ─────────────────────────────────────────────────────── */

/** The piece a request names: { saleDate, branchCode, invoiceNo, tagId, normalizedTagId }. */
export const normalizePieceKey = (raw = {}) => {
    const saleDate = String(raw?.saleDate ?? '').trim();
    const branchCode = String(raw?.branchCode ?? '').trim().toUpperCase();
    const invoiceNo = String(raw?.invoiceNo ?? '').trim();
    const tagId = String(raw?.tagId ?? '').trim();
    if (!isRealYmd(saleDate) || !branchCode || !invoiceNo || !tagId
        || branchCode.length > 80 || invoiceNo.length > 120 || tagId.length > 120) {
        throw errorWith(400, 'Name the sold piece by its sale date, showroom, invoice and tag.', 'INVALID_PIECE');
    }
    return { saleDate, branchCode, invoiceNo, tagId, normalizedTagId: tagId.toUpperCase() };
};

/** The piece's source_line_key, computed by buildReplacementLine exactly as a send computes it. */
export const pieceSourceLineKey = (piece) => buildReplacementLine({
    source_sale_date: piece.saleDate,
    branch_code: piece.branchCode,
    invoice_no: piece.invoiceNo,
    normalized_tag_id: piece.normalizedTagId,
}).sourceLineKey;

const isPiece = (key, piece) => key.saleDate === piece.saleDate
    && key.branchCode === piece.branchCode
    && key.invoiceNo === piece.invoiceNo
    && key.tagId.trim().toUpperCase() === piece.normalizedTagId;

/**
 * The What Is Sold row for this piece, read with the list's own query (one
 * sale date, one showroom, every status), or null when the list would not
 * show it. A date the list refuses (an open date) is simply not found.
 *
 * A row is one design (owner decision 18-Oct-2026, unique vendor tag id), so
 * the piece may be any of its pieceKeys, not only the row's own: a photo
 * panel opened on a row keeps working when another piece becomes the row's
 * representative (its last photo removed, a send). The row returned carries
 * the requested piece's own sale fields.
 */
export const findWhatIsSoldPiece = async (executor, piece) => {
    let filters;
    try {
        filters = normalizeWhatIsSoldFilters({ from: piece.saleDate, to: piece.saleDate, branch: piece.branchCode, status: 'all' });
    } catch (error) {
        if (Number(error?.status) === 400) return null;
        throw error;
    }
    const query = buildWhatIsSoldRowsQuery(filters, { paginate: false });
    const { rows } = await executor.query(query.text, query.params);
    for (const row of rows) {
        const key = mapWhatIsSoldRow(row).pieceKeys.find((candidate) => isPiece(candidate, piece));
        if (key) {
            return { ...row, source_sale_date: key.saleDate, branch_code: key.branchCode, invoice_no: key.invoiceNo, tag_id: key.tagId };
        }
    }
    return null;
};

/* ─── Reads ─────────────────────────────────────────────────────────── */

const LIST_SQL = `
    SELECT id, mime_type, file_size_bytes, sort_order, uploaded_by_name, created_at
      FROM sales.what_is_sold_photos
     WHERE source_line_key = $1
     ORDER BY sort_order, id`;

const publicPhoto = (row) => ({
    id: Number(row.id),
    url: whatIsSoldPhotoUrl(row.id, { audience: 'staff' }),
    mimeType: row.mime_type || null,
    sizeBytes: row.file_size_bytes == null ? null : Number(row.file_size_bytes),
    uploadedByName: row.uploaded_by_name || null,
    uploadedAt: row.created_at || null,
});

const photosResponse = (rows) => ({
    photos: rows.map(publicPhoto),
    limit: MAX_PHOTOS_PER_PIECE,
    remaining: Math.max(0, MAX_PHOTOS_PER_PIECE - rows.length),
});

/** One piece's photos in their order, each with a signed staff URL. */
export const listWhatIsSoldPhotos = async (rawPiece = {}) => {
    const piece = normalizePieceKey(rawPiece);
    try {
        const { rows } = await pool.query(LIST_SQL, [pieceSourceLineKey(piece)]);
        return photosResponse(rows);
    } catch (error) {
        throw storageError(error);
    }
};

/* ─── Upload ────────────────────────────────────────────────────────── */

const fileLabel = (file) => {
    const name = String(file?.originalname ?? file?.name ?? '').trim();
    return name ? `“${name.slice(0, 80)}”` : 'One of the photos';
};

/** Type, size and count checks before any image is decoded. */
export const checkPhotoFiles = (files) => {
    const list = Array.isArray(files) ? files : [];
    if (!list.length) throw errorWith(400, 'Choose at least one photo.', 'NO_PHOTOS');
    if (list.length > MAX_PHOTOS_PER_PIECE) {
        throw errorWith(400, `A piece can have at most ${MAX_PHOTOS_PER_PIECE} photos.`, 'PHOTO_LIMIT');
    }
    for (const file of list) {
        if (!isAcceptedImageUpload(file)) {
            throw errorWith(422, `${fileLabel(file)} is not a JPG, PNG or WEBP photo.`, 'PHOTO_TYPE');
        }
        const bytes = Buffer.isBuffer(file?.buffer) ? file.buffer.length : 0;
        if (!bytes) throw errorWith(422, `${fileLabel(file)} is empty.`, 'PHOTO_TYPE');
        if (bytes > MAX_PHOTO_BYTES || Number(file?.size) > MAX_PHOTO_BYTES) {
            throw errorWith(413, `${fileLabel(file)} is larger than 8 MB. Each photo must be 8 MB or smaller.`, 'PHOTO_TOO_LARGE');
        }
    }
    return list;
};

/** The bytes must really be JPG, PNG or WEBP (a name or MIME type can lie); then WebP, longest edge 1600. */
export const prepareUploadPhotos = async (files) => {
    const prepared = [];
    for (const file of files) {
        let format = null;
        try {
            ({ format } = await sharp(file.buffer).metadata());
        } catch {
            format = null;
        }
        if (!ACCEPTED_FORMATS.has(format)) {
            throw errorWith(422, `${fileLabel(file)} is not a JPG, PNG or WEBP photo.`, 'PHOTO_TYPE');
        }
        try {
            prepared.push(await optimizeImageToWebp(file.buffer, { maxEdge: 1600, quality: 82 }));
        } catch {
            throw errorWith(422, `${fileLabel(file)} could not be read as a photo.`, 'PHOTO_TYPE');
        }
    }
    return prepared;
};

const COUNT_SQL = `
    SELECT COUNT(*)::int AS photo_count, MAX(sort_order) AS max_sort
      FROM sales.what_is_sold_photos
     WHERE source_line_key = $1`;

const INSERT_SQL = `
    INSERT INTO sales.what_is_sold_photos
        (source_line_key, sale_date, branch_code, invoice_no, normalized_tag_id,
         file_data, mime_type, file_size_bytes, sort_order,
         uploaded_by_type, uploaded_by_id, uploaded_by_name)
    VALUES ($1, $2::date, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`;

const defaultUploadDependencies = Object.freeze({
    ensureSchema,
    connect: () => pool.connect(),
    findPiece: findWhatIsSoldPiece,
    prepare: prepareUploadPhotos,
});

/**
 * Add photos to one piece. Files are checked and converted before the
 * transaction (sharp is the slow part); then, under the piece's advisory
 * lock, the piece is resolved from the list query, the existing photos are
 * counted and the new ones appended after them. Returns the piece's photos.
 */
export const addWhatIsSoldPhotos = async ({ piece: rawPiece, files, actor } = {}, overrides = {}) => {
    const dependencies = { ...defaultUploadDependencies, ...overrides };
    const piece = normalizePieceKey(rawPiece);
    const key = pieceSourceLineKey(piece);
    checkPhotoFiles(files);
    const prepared = await dependencies.prepare(files);
    await dependencies.ensureSchema();
    const client = await dependencies.connect();
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 2))', [`what-is-sold:photos:${key}`]);
        const row = await dependencies.findPiece(client, piece);
        if (!row) {
            throw errorWith(404, 'This sold piece is no longer in What Is Sold. Refresh the list.', 'PIECE_NOT_FOUND');
        }
        const { rows: [current] } = await client.query(COUNT_SQL, [key]);
        const existing = Number(current?.photo_count) || 0;
        if (existing + prepared.length > MAX_PHOTOS_PER_PIECE) {
            const room = Math.max(0, MAX_PHOTOS_PER_PIECE - existing);
            throw errorWith(409, room
                ? `This piece has ${existing} of ${MAX_PHOTOS_PER_PIECE} photos, so only ${room} more can be added.`
                : `This piece already has ${MAX_PHOTOS_PER_PIECE} photos. Remove one before adding another.`,
            'PHOTO_LIMIT');
        }
        let sortOrder = current?.max_sort == null ? 0 : Number(current.max_sort) + 1;
        const actorName = actor?.full_name || actor?.email || actor?.emp_code || actor?.role || null;
        const actorId = Number.isSafeInteger(Number(actor?.sub)) && Number(actor?.sub) > 0 ? Number(actor.sub) : null;
        for (const photo of prepared) {
            await client.query(INSERT_SQL, [
                key, row.source_sale_date, row.branch_code, row.invoice_no, piece.normalizedTagId,
                photo.buffer, photo.mime, photo.sizeBytes, sortOrder,
                actor?.account_type || null, actorId, actorName,
            ]);
            sortOrder += 1;
        }
        const { rows } = await client.query(LIST_SQL, [key]);
        await client.query('COMMIT');
        return photosResponse(rows);
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw storageError(error);
    } finally {
        client.release();
    }
};

/* ─── Delete ────────────────────────────────────────────────────────── */

/** Remove one photo of one piece; a photo of another piece is not found. Returns the piece's photos. */
export const deleteWhatIsSoldPhoto = async ({ piece: rawPiece, photoId } = {}) => {
    const piece = normalizePieceKey(rawPiece);
    const id = parsePhotoId(photoId);
    if (id === null) throw errorWith(400, 'Invalid photo id.', 'INVALID_PHOTO');
    const key = pieceSourceLineKey(piece);
    try {
        const removed = await pool.query(
            'DELETE FROM sales.what_is_sold_photos WHERE id = $1 AND source_line_key = $2 RETURNING id',
            [id, key],
        );
        if (!removed.rowCount) {
            throw errorWith(404, 'This photo was already removed. Refresh the photos.', 'PHOTO_NOT_FOUND');
        }
        const { rows } = await pool.query(LIST_SQL, [key]);
        return photosResponse(rows);
    } catch (error) {
        throw storageError(error);
    }
};

/* ─── Photo bytes ───────────────────────────────────────────────────── */

/** Any What Is Sold photo, for the staff routes. */
export const findStaffWhatIsSoldPhoto = async (photoId) => {
    const id = parsePhotoId(photoId);
    if (id === null) return null;
    const { rows } = await pool.query(
        'SELECT id, file_data, mime_type FROM sales.what_is_sold_photos WHERE id = $1',
        [id],
    );
    return rows[0] || null;
};

/** A photo only while its piece is a replacement line of a sent order of this vendor. */
export const findVendorWhatIsSoldPhoto = async (photoId, vendorId) => {
    const id = parsePhotoId(photoId);
    const vendor = parsePhotoId(vendorId);
    if (id === null || vendor === null) return null;
    const { rows } = await pool.query(`
        SELECT photo.id, photo.file_data, photo.mime_type
          FROM sales.what_is_sold_photos photo
         WHERE photo.id = $1
           AND EXISTS (
               SELECT 1
                 FROM vendors.order_items oi
                 JOIN vendors.orders o ON o.id = oi.order_id
                WHERE oi.source_line_key = photo.source_line_key
                  AND oi.product_id IS NULL
                  AND o.vendor_id = $2
                  AND o.sent_at IS NOT NULL
           )`, [id, vendor]);
    return rows[0] || null;
};

/* ─── Express handlers ──────────────────────────────────────────────── */

const sendPhotoError = (res, err, operation) => sendError(
    res, err, 'What Is Sold photo operation failed. Try again.', `[what-is-sold photos] ${operation} error:`,
);

const servePhoto = async (res, find) => {
    try {
        const row = await find();
        if (!row?.file_data) return res.status(404).end();
        res.setHeader('Content-Type', row.mime_type || 'image/webp');
        res.setHeader('Content-Length', row.file_data.length);
        return res.end(row.file_data);
    } catch (error) {
        // Before the migration there is no photo to serve.
        if (error?.code === STORAGE_MISSING) return res.status(404).end();
        logInternalError('[what-is-sold photos] serve error:', error);
        if (res.headersSent) return res.destroy();
        return res.status(500).end();
    }
};

/*
 * Signed links, mounted BEFORE requireAuth so a plain <img src> loads them:
 *   - no exp / sig at all          → next(): the signed-in route decides
 *   - valid for this scope + photo → the photo, private, no-store
 *   - invalid or expired           → next() when a bearer token was sent,
 *                                    else 404
 * An invalid link never reaches the database.
 */
const signedLinkPhoto = (scope) => async (req, res, next) => {
    const { exp, sig, v } = req.query ?? {};
    if (exp === undefined && sig === undefined) return next();
    const vendorId = scope === 'vendor' ? v : null;
    const valid = verifyWhatIsSoldPhotoSignature({ scope, photoId: req.params.photoId, vendorId, exp, sig });
    if (!valid && req.headers.authorization) return next();
    res.setHeader('Cache-Control', PHOTO_CACHE_CONTROL);
    if (!valid) return res.status(404).end();
    return servePhoto(res, () => (scope === 'vendor'
        ? findVendorWhatIsSoldPhoto(req.params.photoId, vendorId)
        : findStaffWhatIsSoldPhoto(req.params.photoId)));
};

/** GET /what-is-sold/photos/:photoId/image?exp&sig — staff signed link. */
export const signedStaffPhoto = signedLinkPhoto('staff');
/** GET /what-is-sold/vendor-photos/:photoId/image?v&exp&sig — vendor signed link. */
export const signedVendorPhoto = signedLinkPhoto('vendor');

/** GET /what-is-sold/photos/:photoId/image — signed in, What Is Sold roles. */
export const staffPhoto = async (req, res) => {
    res.setHeader('Cache-Control', PHOTO_CACHE_CONTROL);
    if (parsePhotoId(req.params.photoId) === null) return res.status(400).json({ message: 'Invalid photo id.' });
    return servePhoto(res, () => findStaffWhatIsSoldPhoto(req.params.photoId));
};

/** GET /what-is-sold/vendor-photos/:photoId/image — the signed-in vendor's own
 *  order lines only; another vendor's photo is 404, never 403. */
export const vendorPhoto = async (req, res) => {
    res.setHeader('Cache-Control', PHOTO_CACHE_CONTROL);
    if (parsePhotoId(req.params.photoId) === null) return res.status(400).json({ message: 'Invalid photo id.' });
    if (req.user?.account_type !== 'vendor') return res.status(404).end();
    return servePhoto(res, () => findVendorWhatIsSoldPhoto(req.params.photoId, req.user.sub));
};

/** GET /what-is-sold/photos?saleDate&branchCode&invoiceNo&tagId */
export const list = async (req, res) => {
    try {
        return res.json(await listWhatIsSoldPhotos(req.query));
    } catch (err) {
        return sendPhotoError(res, err, 'list');
    }
};

/** POST /what-is-sold/photos — multipart: the piece fields plus `photos` (1-5 files). */
export const upload = async (req, res) => {
    try {
        return res.json(await addWhatIsSoldPhotos({ piece: req.body, files: req.files, actor: req.user }));
    } catch (err) {
        return sendPhotoError(res, err, 'upload');
    }
};

/** DELETE /what-is-sold/photos/:photoId?saleDate&branchCode&invoiceNo&tagId */
export const remove = async (req, res) => {
    try {
        return res.json(await deleteWhatIsSoldPhoto({ piece: req.query, photoId: req.params.photoId }));
    } catch (err) {
        return sendPhotoError(res, err, 'delete');
    }
};

/* In memory, at most five files of 8 MB, JPG / PNG / WEBP by name or type
   (prepareUploadPhotos then checks the bytes). The limits answer in this
   feature's own words rather than the global 20 MB copy. */
const photoUploader = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_PHOTO_BYTES, files: MAX_PHOTOS_PER_PIECE, fields: 20 },
    fileFilter: (_req, file, cb) => (isAcceptedImageUpload(file)
        ? cb(null, true)
        : cb(errorWith(422, `${fileLabel(file)} is not a JPG, PNG or WEBP photo.`, 'PHOTO_TYPE'))),
}).array('photos', MAX_PHOTOS_PER_PIECE);

const UPLOAD_LIMIT_ERRORS = Object.freeze({
    LIMIT_FILE_SIZE: [413, 'Each photo must be 8 MB or smaller.', 'PHOTO_TOO_LARGE'],
    LIMIT_FILE_COUNT: [400, `A piece can have at most ${MAX_PHOTOS_PER_PIECE} photos.`, 'PHOTO_LIMIT'],
    LIMIT_UNEXPECTED_FILE: [400, `A piece can have at most ${MAX_PHOTOS_PER_PIECE} photos.`, 'PHOTO_LIMIT'],
});

/** Multipart parser for the upload route. */
export const receivePhotos = (req, res, next) => photoUploader(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
        const [status, message, code] = UPLOAD_LIMIT_ERRORS[err.code]
            || [400, 'The photos could not be read. Choose them again.', 'UPLOAD_INVALID'];
        return res.status(status).json({ message, code });
    }
    return sendPhotoError(res, err, 'upload');
});
