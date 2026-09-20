/* ───────────────────────────────────────────────────────────────────────
   Google Reviews controller — showroom Google-review register.
   Mounted at /api/google-reviews. Branch-scoped server-side.
   ─────────────────────────────────────────────────────────────────── */

import * as svc from '../services/googleReviews.service.js';
import { operationalPagination } from '../utils/pagination.js';
import { sendError } from '../utils/httpError.js';

const ok   = (res, body) => res.json(body);
/* 4xx keeps the service's message; anything internal gets fixed copy. */
const fail = (res, err) =>
    sendError(res, err, 'Google reviews request failed.', 'google-reviews controller error:');

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const safeYmd = (v) => {
    const s = String(v || '').trim();
    return s && YMD_RE.test(s) ? s : null;
};
const parseRange = (req) => ({ from: safeYmd(req.query.from), to: safeYmd(req.query.to) });

const parsePaginated = (req) => {
    const { page, perPage } = operationalPagination(req.query);
    return {
        page,
        perPage,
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

// ─── GET /api/google-reviews/showroom-options ───────────────────────
//     Roster showrooms for the register's showroom filter (W5-07): every
//     active showroom in the viewer's scope, from core.v_active_branches with
//     is_active = TRUE — not the window's review aggregate. → { showrooms }.
export const getShowroomOptions = async (req, res) => {
    try {
        ok(res, await svc.showroomOptions({ user: req.user }));
    } catch (err) { fail(res, err); }
};

// ─── PATCH /api/google-reviews/:id/rso  { empCode, reason } ─────────
//     Map a review to a real employee. Managers once, admins unlimited
//     (enforced in the service). Changing or clearing an existing mapping
//     needs a reason (422 without one); every change is audited with the
//     mapping before and after (W9-01, SEC-09).
//     Returns { ok, rso_emp_code, rso_name, ... }.
export const assignRso = async (req, res) => {
    try {
        const b = req.body || {};
        ok(res, await svc.assignRso({
            user: req.user,
            id: req.params.id,
            empCode: b.empCode ?? b.emp_code,
            reason: b.reason,
            sourceRef: 'PATCH /api/google-reviews/:id/rso',
        }));
    } catch (err) { fail(res, err); }
};
