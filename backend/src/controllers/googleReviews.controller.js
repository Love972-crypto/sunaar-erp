/* ───────────────────────────────────────────────────────────────────────
   Google Reviews controller — showroom Google-review register.
   Mounted at /api/google-reviews. Branch-scoped server-side.
   ─────────────────────────────────────────────────────────────────── */

import * as svc from '../services/googleReviews.service.js';

const ok   = (res, body) => res.json(body);
const fail = (res, err, status = 500) => {
    console.error('google-reviews controller error:', err.message);
    res.status(err.status || status)
       .json({ message: 'Google reviews request failed.', detail: err.message });
};

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const safeYmd = (v) => {
    const s = String(v || '').trim();
    return s && YMD_RE.test(s) ? s : null;
};
const parseRange = (req) => ({ from: safeYmd(req.query.from), to: safeYmd(req.query.to) });

const isAdmin = (req) => ['super_admin', 'admin'].includes(req.user?.role);
const MAX_PER_PAGE_ADMIN = 100000;
const MAX_PER_PAGE_USER  = 1000;

const parsePaginated = (req) => {
    const cap = isAdmin(req) ? MAX_PER_PAGE_ADMIN : MAX_PER_PAGE_USER;
    return {
        page:    Math.max(1, Number(req.query.page) || 1),
        perPage: Math.min(Math.max(1, Number(req.query.perPage) || 50), cap),
        q:       String(req.query.q || '').trim().slice(0, 100),
    };
};

// ─── GET /api/google-reviews/overview?from&to ────────────────────────
export const getOverview = async (req, res) => {
    try {
        ok(res, await svc.overview({ user: req.user, ...parseRange(req) }));
    } catch (err) { fail(res, err); }
};

// ─── GET /api/google-reviews?from&to&page&perPage&q&branchId&rating ──
export const getList = async (req, res) => {
    try {
        ok(res, await svc.list({
            user: req.user,
            ...parseRange(req),
            ...parsePaginated(req),
            branchId: req.query.branchId ? Number(req.query.branchId) : null,
            rating:   req.query.rating ? String(req.query.rating).trim().slice(0, 4) : null,
            unassigned: req.query.unassigned === '1',
        }));
    } catch (err) { fail(res, err); }
};

// ─── GET /api/google-reviews/unassigned?from&to ─────────────────────
//     AI-named reviews not yet mapped to an employee, by showroom + AI name.
export const getUnassigned = async (req, res) => {
    try {
        ok(res, await svc.unassigned({ user: req.user, ...parseRange(req) }));
    } catch (err) { fail(res, err); }
};

// ─── GET /api/google-reviews/rso-options?branchId ───────────────────
//     Active RSOs for the assign picker (branch-scoped server-side).
export const getRsoOptions = async (req, res) => {
    try {
        ok(res, await svc.rsoOptions({
            user: req.user,
            branchId: req.query.branchId ? Number(req.query.branchId) : null,
        }));
    } catch (err) { fail(res, err); }
};

// ─── PATCH /api/google-reviews/:id/rso  { empCode } ─────────────────
//     Map a review to a real employee. Managers once, admins unlimited
//     (enforced in the service). Returns { ok, rso_emp_code, rso_name, ... }.
export const assignRso = async (req, res) => {
    try {
        const b = req.body || {};
        ok(res, await svc.assignRso({
            user: req.user,
            id: req.params.id,
            empCode: b.empCode ?? b.emp_code,
        }));
    } catch (err) { fail(res, err, err.status || 500); }
};
