/* ───────────────────────────────────────────────────────────────────────
   CRM Celebrations controller — birthday / anniversary wishing (v2).
   Mounted under /api/crm/celebrations. Scope enforced in the service.
   ─────────────────────────────────────────────────────────────────── */

import * as celeb from '../services/celebrations.service.js';
import { operationalPagination } from '../utils/pagination.js';
import { sendError } from '../utils/httpError.js';

/* 4xx keeps the service's message; anything internal gets fixed copy. */
const fail = (res, err) =>
    sendError(res, err, 'Celebrations request failed.', 'celebrations controller error:');

// ─── GET /api/crm/celebrations?from&to&branchId&q&page&perPage ──────────
export const list = async (req, res) => {
    try {
        const { page, perPage } = operationalPagination(req.query);
        res.json(await celeb.list({
            user:     req.user,
            from:     req.query.from,
            to:       req.query.to,
            branchId: req.query.branchId ? Number(req.query.branchId) : null,
            customerId: req.query.customerId,
            q:        req.query.q,
            rso:      req.query.rso,
            callStatus: req.query.callStatus,
            photoSubmitted: req.query.photoSubmitted,
            page,
            perPage,
        }));
    } catch (err) { fail(res, err); }
};

// ─── GET /api/crm/celebrations/filter-options — complete role-scoped filters ──
export const filterOptions = async (req, res) => {
    try {
        res.json(await celeb.filterOptions({ user: req.user }));
    } catch (err) { fail(res, err); }
};

// ─── GET /api/crm/celebrations/issues  — wrong/corrected DOB-DOA analysis ──
export const issues = async (req, res) => {
    try {
        const { page, perPage } = operationalPagination(req.query);
        res.json(await celeb.issues({ user: req.user, page, perPage }));
    } catch (err) { fail(res, err); }
};

// ─── GET /api/crm/celebrations/report?from&to&branchId  — celebrations done ──
export const report = async (req, res) => {
    try {
        res.json(await celeb.report({
            user:     req.user,
            from:     req.query.from,
            to:       req.query.to,
            branchId: req.query.branchId ? Number(req.query.branchId) : null,
        }));
    } catch (err) { fail(res, err); }
};

/* Writes take the named body fields only. The session is always req.user:
   spreading the body after it let a request body carry its own `user` and
   stand in for the signed-in account (scope and audit actor alike). */

// ─── PATCH /api/crm/celebrations  { branchId, custId, celebrationDate, call_status, celebrated, notes,
//                                    attemptedAt?, disposition?, requestKey? }
//     attemptedAt (when the call happened, up to 24 hours back, with a
//     timezone), disposition (the customer's answer on a call that reached
//     them) and requestKey (a client retry key, 16-100 of [A-Za-z0-9_-]) are
//     validated by the service (W11-02, OQ-15). "Log another attempt" sends
//     attemptedAt, so a repeat call with an unchanged status is still logged.
export const update = async (req, res) => {
    try {
        const b = req.body || {};
        res.json(await celeb.update({
            user: req.user,
            branchId: b.branchId,
            custId: b.custId,
            celebrationDate: b.celebrationDate,
            call_status: b.call_status,
            celebrated: b.celebrated,
            notes: b.notes,
            attemptedAt: b.attemptedAt,
            disposition: b.disposition,
            requestKey: b.requestKey,
        }));
    } catch (err) { fail(res, err); }
};

// ─── PATCH /api/crm/celebrations/correct-date  { branchId, custId, field, value, reason }
//     Corrects a wrong birthday/anniversary (override; survives sync). The
//     reason is required (422 without one) and the change is audited with
//     its before/after value (W9-01, SEC-09); both happen in the service.
export const correctDate = async (req, res) => {
    try {
        const b = req.body || {};
        res.json(await celeb.correctDate({
            user: req.user,
            branchId: b.branchId,
            custId: b.custId,
            field: b.field,
            value: b.value,
            reason: b.reason,
            sourceRef: 'PATCH /api/crm/celebrations/correct-date',
        }));
    } catch (err) { fail(res, err); }
};

// ─── POST /api/crm/celebrations/photo  (multipart: photo + branchId/custId/celebrationDate) ──
export const uploadPhoto = async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ message: 'No image uploaded.' });
        res.json(await celeb.savePhoto({
            user:            req.user,
            branchId:        req.body.branchId,
            custId:          req.body.custId,
            celebrationDate: req.body.celebrationDate,
            buffer:          req.file.buffer,
        }));
    } catch (err) { fail(res, err); }
};

// ─── GET /api/crm/celebrations/photo/:id  (scope-checked image bytes) ──
export const getPhoto = async (req, res) => {
    try {
        const out = await celeb.getPhoto({ user: req.user, id: req.params.id });
        if (!out) return res.status(404).end();
        res.setHeader('Content-Type', out.mime);
        res.setHeader('Cache-Control', 'private, max-age=3600');
        res.setHeader('Content-Length', out.data.length);
        return res.end(out.data);
    } catch (err) { fail(res, err); }
};
