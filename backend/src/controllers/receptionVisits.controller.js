/* ───────────────────────────────────────────────────────────────────────
   Reception register (walk-in visit) controller — W11-01.
   Mounted at /api/crm/visits (routes/receptionVisits.routes.js).

   4xx bodies carry the service message plus `code` (storage_not_configured,
   request_key_reused, batch_already_published, showroom_out_of_scope, …) and
   `field`, so the page can say exactly what blocked the step. 5xx replies
   never carry internal text (utils/httpError.js); a failed publish answers
   500 with PUBLISH_FAILED_MESSAGE after marking the batch failed.
   ─────────────────────────────────────────────────────────────────── */

import multer from 'multer';
import * as svc from '../services/receptionVisits.service.js';
import { sendError } from '../utils/httpError.js';

/* In-memory upload: one register file up to 5 MB plus a few small fields
   (branchId, mapping JSON, requestKey). Nothing is written to disk. */
export const uploader = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: svc.MAX_FILE_BYTES, files: 1, fields: 6, fieldSize: 64 * 1024, parts: 8 },
});

/* multer's shared error copy talks about images; a register upload gets its
   own words. */
export const receiveRegisterFile = (req, res, next) => {
    uploader.single('file')(req, res, (err) => {
        if (!err) return next();
        if (err instanceof multer.MulterError) {
            const tooLarge = err.code === 'LIMIT_FILE_SIZE';
            return res.status(tooLarge ? 413 : 400).json({
                message: tooLarge
                    ? 'The register file is larger than 5 MB. Split it by month and upload each part.'
                    : 'Send one register file (.xlsx, .xls or .csv) with the showroom and column choices.',
                code: tooLarge ? 'file_too_large' : 'upload_rejected',
            });
        }
        return next(err);
    });
};

const clientBody = (err) => ({
    message: err.message,
    ...(err.errorCode ? { code: err.errorCode } : {}),
    ...(err.field ? { field: err.field } : {}),
});
const respond = (res, err, fallback) => {
    const status = Number(err?.status);
    if (Number.isInteger(status) && status >= 400 && status <= 499) return res.status(status).json(clientBody(err));
    return sendError(res, err, fallback, 'reception-visits controller error:');
};
const body = (req) => (req.body && typeof req.body === 'object' ? req.body : {});

// ─── GET /api/crm/visits/options ────────────────────────────────────────
//     Showrooms the viewer may import for, the provisional column list,
//     storage state and whether conversion is visible.
export const getOptions = async (req, res) => {
    try { res.json(await svc.visitOptions({ user: req.user })); } catch (err) { respond(res, err, 'Reception visit options could not load. Try again.'); }
};

// ─── GET /api/crm/visits/metrics?from&to&branchIds ─────────────────────
//     Visits, distinct visitors and import coverage per showroom; same-day
//     and 7-day conversion for admin and above.
export const getMetrics = async (req, res) => {
    try {
        res.json(await svc.visitMetrics({ user: req.user, from: req.query.from, to: req.query.to, branchIds: req.query.branchIds }));
    } catch (err) { respond(res, err, 'Walk-in visit figures could not load. Try again.'); }
};

// ─── GET /api/crm/visits/imports?branchId&status&page ──────────────────
//     Import history, newest first, fixed 15.
export const getImports = async (req, res) => {
    try {
        res.json(await svc.listImports({ user: req.user, branchId: req.query.branchId, status: req.query.status, page: req.query.page }));
    } catch (err) { respond(res, err, 'Import history could not load. Try again.'); }
};

// ─── GET /api/crm/visits/imports/:batchId?page ─────────────────────────
//     One import with its row issues (fixed 15).
export const getImport = async (req, res) => {
    try {
        res.json(await svc.importDetail({ user: req.user, batchId: req.params.batchId, page: req.query.page }));
    } catch (err) { respond(res, err, 'This import could not load. Try again.'); }
};

// ─── POST /api/crm/visits/imports/preview (multipart) ───────────────────
//     file, branchId, mapping (JSON, optional). Parses and validates;
//     writes nothing.
export const postPreview = async (req, res) => {
    try {
        const fields = body(req);
        res.json(await svc.previewImport({ user: req.user, file: req.file, branchId: fields.branchId, mapping: fields.mapping }));
    } catch (err) { respond(res, err, 'The register could not be checked. Try again.'); }
};

// ─── POST /api/crm/visits/imports (multipart) ───────────────────────────
//     file, branchId, mapping (JSON), requestKey. Stages one batch:
//     201 new, 200 replay or reuse of an identical open staging.
export const postImport = async (req, res) => {
    try {
        const fields = body(req);
        const result = await svc.stageImport({
            user: req.user, file: req.file, branchId: fields.branchId, mapping: fields.mapping, requestKey: fields.requestKey,
        });
        res.status(result.replayed || result.reused ? 200 : 201).json(result);
    } catch (err) { respond(res, err, 'The register could not be staged. Try again.'); }
};

// ─── POST /api/crm/visits/imports/:batchId/publish ──────────────────────
//     { requestKey }. One transaction; a replay with the same key answers
//     the stored result.
export const postPublish = async (req, res) => {
    try {
        res.json(await svc.publishImport({ user: req.user, batchId: req.params.batchId, requestKey: body(req).requestKey }));
    } catch (err) { respond(res, err, svc.PUBLISH_FAILED_MESSAGE); }
};

// ─── POST /api/crm/visits/imports/:batchId/discard ──────────────────────
//     Withdraws a staged or failed import.
export const postDiscard = async (req, res) => {
    try {
        res.json(await svc.discardImport({ user: req.user, batchId: req.params.batchId }));
    } catch (err) { respond(res, err, 'The import could not be discarded. Try again.'); }
};
