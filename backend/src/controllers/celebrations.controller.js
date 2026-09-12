/* ───────────────────────────────────────────────────────────────────────
   CRM Celebrations controller — birthday / anniversary wishing (v2).
   Mounted under /api/crm/celebrations. Scope enforced in the service.
   ─────────────────────────────────────────────────────────────────── */

import * as celeb from '../services/celebrations.service.js';
import { operationalPagination } from '../utils/pagination.js';

/* A 4xx message is one this module wrote and is safe to show. Anything else is
   a driver/database string — it can carry SQL, a relation name or a host — so
   it is logged server-side and answered generically. */
const fail = (res, err, status = 500) => {
    const code = err.status || status;
    if (code >= 500) console.error('celebrations controller error:', err.message);
    res.status(code).json(code < 500
        ? { message: err.message, detail: err.message }
        : { message: 'Celebrations request failed. Try again.' });
};

// ─── GET /api/crm/celebrations?from&to&branchId&q&page&perPage ──────────
export const list = async (req, res) => {
    try {
        const { page, perPage } = operationalPagination(req.query);
        res.json(await celeb.list({
            user:     req.user,
            from:     req.query.from,
            to:       req.query.to,
            branchId: req.query.branchId ? Number(req.query.branchId) : null,
            custId:   req.query.custId,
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
            custId:   req.query.custId,
        }));
    } catch (err) { fail(res, err); }
};

// ─── PATCH /api/crm/celebrations  { branchId, custId, celebrationDate, call_status, celebrated, notes }
export const update = async (req, res) => {
    try {
        res.json(await celeb.update({ user: req.user, ...req.body }));
    } catch (err) { fail(res, err); }
};

// ─── PATCH /api/crm/celebrations/correct-date  { branchId, custId, field, value }
//     Corrects a wrong birthday/anniversary (override; survives sync).
export const correctDate = async (req, res) => {
    try {
        res.json(await celeb.correctDate({ user: req.user, ...req.body }));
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
        /* A customer's own photograph on a shared showroom terminal must not
           outlive the session that was entitled to see it. The previous
           one-hour private cache survived sign-out and user switching. */
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Length', out.data.length);
        return res.end(out.data);
    } catch (err) { fail(res, err); }
};
