/* ───────────────────────────────────────────────────────────────────────
   Target vs Achievement — controller (Phase 1)
   Thin wrappers over targets.service.js. Branch/role scoping is enforced
   in the service from req.user. See /docs/target-vs-achievement.md
   ─────────────────────────────────────────────────────────────────── */

import * as svc from '../services/targets.service.js';
import { syncRecentWindowIfStale, REQUEST_REFRESH_MAX_AGE_SEC } from '../services/sales.service.js';
import { normalizeReportingBranches } from '../services/reportingScope.service.js';
import { withCache, scopeKey, ANALYTICS_TTL_MS, bustNamespace } from '../lib/responseCache.js';
import { operationalPagination } from '../utils/pagination.js';
import { sendError, clientErrorStatus } from '../utils/httpError.js';

const SAFE_INTERNAL_MESSAGE = 'Targets operation failed. Try again.';

const ok   = (res, body) => res.json(body);
/* Errors follow the shared contract in utils/httpError.js: a 4xx keeps its
   message and code, a transient database error is a 503, anything else is a
   500 with a fixed message while the log keeps only tag + code + origin frame
   (never 'relation … does not exist' or any other SQL text). A 4xx that also
   carries details (row, field, head, latest config) passes them through so
   the page can show and focus the problem. */
const fail = (res, err) => {
    const status = clientErrorStatus(err);
    const details = err?.details;
    if (status !== null && details !== null && typeof details === 'object' && !Array.isArray(details)) {
        return res.status(status).json({
            ...details,
            message: (typeof err.message === 'string' && err.message.trim()) ? err.message : 'Targets request was rejected.',
            ...(err.code ? { code: String(err.code) } : {}),
        });
    }
    return sendError(res, err, SAFE_INTERNAL_MESSAGE, '[targets-controller]');
};
const httpError = (status, message, code) => Object.assign(new Error(message), { status, code });

/** Current month 'YYYY-MM' in IST, used when the client omits ?month. */
const currentMonth = () => {
    const ist = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    return ist.slice(0, 7);
};
/* A month is exactly YYYY-MM with a real month (01-12) and a non-zero year.
   Anything else (2026-13, 0000-01, trailing text, a repeated query key) is a
   client error — it never reaches the service or SQL. */
const MONTH_PARAM = /^\d{4}-(0[1-9]|1[0-2])$/;
const monthOf = (req) => {
    const raw = req.query?.month || req.body?.month;
    if (raw === undefined || raw === null || raw === '') return currentMonth();
    if (typeof raw !== 'string' || !MONTH_PARAM.test(raw) || raw.startsWith('0000'))
        throw httpError(400, 'Choose a valid month.', 'INVALID_MONTH');
    return raw;
};

/* Staff-incentive, scoring and RSO-incentive saves REPLACE the saved rows, so a
   save must carry the configuration the page actually loaded. A missing config
   used to fall back to req.body and delete every row (UIA-M1/M2). */
const configOf = (req) => {
    const config = req.body?.config;
    if (config === null || typeof config !== 'object' || Array.isArray(config))
        throw httpError(422, 'Load the saved configuration before saving.', 'CONFIG_NOT_LOADED');
    return config;
};
/** Optional optimistic-concurrency token: the config_version GET returned.
 *  Accepted at body level or inside config; expected_updated_at is the same
 *  token under the name the plan used. */
const expectedVersionOf = (req, config) => {
    const value = req.body?.expected_version ?? req.body?.expected_updated_at
        ?? config.expected_version ?? config.expected_updated_at;
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string')
        throw httpError(400, 'expected_version must be the config_version returned when the configuration was loaded.', 'INVALID_CONFIG_VERSION');
    return value;
};

/* After any write that changes targets/scheme, drop the cached achievement
   dashboard so the edit reflects immediately (not after the 60s TTL). */
const bustDashboard = () => bustNamespace('targets:dashboard');

/* Change history (W9-01, SEC-08). Every write hands the service the signed-in
   account (req.user), the reason from the body and the route, which the
   service stores with the before/after state in audit.entity_change_events.
   The service decides whether a reason is required (clear, unlock, copy,
   undo finalize, RSO alert hide/restore: 422 REASON_REQUIRED without one)
   and validates it before any database work. */
const auditOf = (req, sourceRef) => ({ reason: req.body?.reason ?? null, sourceRef });

/* ─── meta ─────────────────────────────────────────────────────────── */
export const getHeads    = async (_req, res) => { try { ok(res, await svc.listHeads()); } catch (e) { fail(res, e); } };
export const getBranches = async (req, res)  => { try { ok(res, await svc.listBranches(req.user)); } catch (e) { fail(res, e); } };
export const getSchemes  = async (_req, res) => { try { ok(res, await svc.listSchemes()); } catch (e) { fail(res, e); } };

/* ─── dashboard (view) ─────────────────────────────────────────────── */
export const getDashboard = async (req, res) => {
    try {
        const month = monthOf(req);
        /* Same showroom-filter dialect as /sales/*: branchCodes (CSV or
         * repeated) with branchCode / branch as aliases. A malformed filter is
         * a 400 here; an unknown or disallowed code is decided by the service
         * (selection.valid=false, no stores). The normalized set joins the
         * cache key, or one selection would be served another's rows. */
        const branchCodes = normalizeReportingBranches(req.query?.branchCodes ?? req.query?.branchCode ?? req.query?.branch);
        /* Match the Sales dashboard: when viewing the live (current) month,
         * refresh the recent 3-day window from MSSQL, fire-and-forget. One run
         * per date is shared with /sales/day, and a date whose last sync
         * finished within five minutes is not re-pulled. */
        if (month === currentMonth()) {
            syncRecentWindowIfStale({ source: 'targets-refresh', maxAgeSec: REQUEST_REFRESH_MAX_AGE_SEC })
                .catch((e) => console.warn('[targets-live-refresh] skipped:', e?.code || 'internal'));
        }
        const data = await withCache(
            'targets:dashboard',
            [scopeKey(req.user), month, branchCodes],
            ANALYTICS_TTL_MS,
            () => svc.getDashboard({ month, user: req.user, branchCodes }),
        );
        ok(res, data);
    } catch (e) { fail(res, e); }
};

/* ─── store targets ────────────────────────────────────────────────── */
export const getStore = async (req, res) => {
    try { ok(res, await svc.getStoreTargets({ month: monthOf(req), user: req.user })); }
    catch (e) { fail(res, e); }
};
export const saveStore = async (req, res) => {
    try {
        const r = await svc.saveStoreTargets({ month: monthOf(req), rows: req.body?.rows, user: req.user, ...auditOf(req, 'PUT /api/targets/store') });
        bustDashboard(); ok(res, r);
    }
    catch (e) { fail(res, e); }
};

/* ─── rso targets ──────────────────────────────────────────────────── */
export const getRso = async (req, res) => {
    try {
        const { page, perPage } = operationalPagination(req.query);
        ok(res, await svc.getRsoGrid({
            month: monthOf(req), user: req.user,
            page, perPage, q: req.query.q,
        }));
    } catch (e) { fail(res, e); }
};
export const saveRso = async (req, res) => {
    try {
        const r = await svc.saveRsoTargets({ month: monthOf(req), rows: req.body?.rows, user: req.user, ...auditOf(req, 'PUT /api/targets/rso') });
        bustDashboard(); ok(res, r);
    }
    catch (e) { fail(res, e); }
};
export const getMissingEmpCode = async (req, res) => {
    try {
        const { page, perPage } = operationalPagination(req.query);
        ok(res, await svc.listRsosMissingEmpCode({
            month: monthOf(req), user: req.user, page, perPage,
        }));
    }
    catch (e) { fail(res, e); }
};
export const getUntargeted = async (req, res) => {
    try {
        const { page, perPage } = operationalPagination(req.query);
        const status = req.query.status === 'inactive' ? 'inactive' : 'active';
        ok(res, await svc.listRsosSalesNoTarget({
            month: monthOf(req), user: req.user, status, page, perPage,
        }));
    }
    catch (e) { fail(res, e); }
};
export const setRsoActive = async (req, res) => {
    try {
        /* Hide/restore in the "no target set" alert needs a reason and is
           audited (owner decision U165). */
        const r = await svc.setRsoStatus({
            rso_key:  req.body?.rso_key,
            is_active: req.body?.is_active,
            rso_name: req.body?.rso_name,
            user:     req.user,
            ...auditOf(req, 'POST /api/targets/rso-status'),
        });
        bustDashboard(); ok(res, r);
    } catch (e) { fail(res, e); }
};

export const getRemovedRsos = async (req, res) => {
    try {
        const { page, perPage } = operationalPagination(req.query);
        ok(res, await svc.listRemovedRsos({ month: monthOf(req), user: req.user, page, perPage, q: req.query.q }));
    } catch (e) { fail(res, e); }
};
export const setRsoRemoval = async (req, res) => {
    try {
        const result = await svc.setRsoTargetRemoval({ month: monthOf(req), user: req.user,
            rso_key: req.body?.rso_key, removed: req.body?.removed,
            expectedVersion: req.body?.removal_version, ...auditOf(req, 'POST /api/targets/rso-removal') });
        bustDashboard(); ok(res, result);
    } catch (e) { fail(res, e); }
};

/* ─── incentive config (Phase 2) ───────────────────────────────────── */
export const getIncentive = async (req, res) => {
    try { ok(res, await svc.getIncentiveConfig({ month: monthOf(req), user: req.user })); }
    catch (e) { fail(res, e); }
};
export const saveIncentive = async (req, res) => {
    try {
        ok(res, await svc.saveIncentiveConfig({
            month: monthOf(req), payload: configOf(req), user: req.user, ...auditOf(req, 'PUT /api/targets/incentive'),
        }));
    }
    catch (e) { fail(res, e); }
};

/* ─── staff incentive config (SM / FM / Other Staff) ───────────────────── */
export const getStaffIncentive = async (req, res) => {
    try { ok(res, await svc.getStaffIncentiveConfig({ month: monthOf(req), staffClass: req.query.staff_class })); }
    catch (e) { fail(res, e); }
};
export const saveStaffIncentive = async (req, res) => {
    try {
        const month = monthOf(req);
        const config = configOf(req);
        ok(res, await svc.saveStaffIncentiveConfig({
            month,
            staffClass: req.body?.staff_class || req.query.staff_class,
            payload: config,
            expectedVersion: expectedVersionOf(req, config),
            user: req.user,
            ...auditOf(req, 'PUT /api/targets/staff-incentive'),
        }));
    } catch (e) { fail(res, e); }
};

/* ─── scoring config (Phase 3) — RSO / SM / FM scorecard params + slabs ─── */
export const getScoring = async (req, res) => {
    try { ok(res, await svc.getScoringConfig({ month: monthOf(req), staffClass: req.query.staff_class, user: req.user })); }
    catch (e) { fail(res, e); }
};
export const saveScoring = async (req, res) => {
    try {
        const month = monthOf(req);
        const config = configOf(req);
        ok(res, await svc.saveScoringConfig({
            month,
            staffClass: req.body?.staff_class || req.query.staff_class,
            payload: config,
            expectedVersion: expectedVersionOf(req, config),
            user: req.user,
            ...auditOf(req, 'PUT /api/targets/scoring'),
        }));
    } catch (e) { fail(res, e); }
};
/* Manual scoring numbers (owner 1-Oct-2026): one RSO / showroom, or everyone
   ('*'). Admin-only at the route AND in the service. */
export const getScoreOverrides = async (req, res) => {
    try { ok(res, await svc.getScoreOverrides({ month: monthOf(req), staffClass: req.query.staff_class, user: req.user })); }
    catch (e) { fail(res, e); }
};
export const saveScoreOverride = async (req, res) => {
    try {
        const body = req.body || {};
        ok(res, await svc.saveScoreOverride({
            month: monthOf(req), staffClass: body.staff_class, paramKey: body.param_key, subject: body.subject,
            score: body.score, note: body.note, user: req.user, ...auditOf(req, 'PUT /api/targets/score-overrides'),
        }));
    } catch (e) { fail(res, e); }
};
export const clearScoreOverride = async (req, res) => {
    try {
        const body = req.body || {};
        ok(res, await svc.clearScoreOverride({
            month: monthOf(req), staffClass: body.staff_class, paramKey: body.param_key, subject: body.subject,
            user: req.user, ...auditOf(req, 'POST /api/targets/score-overrides/clear'),
        }));
    } catch (e) { fail(res, e); }
};
export const getIncentivePayout = async (req, res) => {
    try {
        const month = monthOf(req);
        const live = req.query.live === '1';
        const staffClass = req.query.staff_class;
        /* An Other Staff login sees its own Other Staff row and nothing else:
           the RSO and manager payouts read "not an RSO" as a showroom manager. */
        if (req.user?.role === 'other_staff' && staffClass !== 'other_staff') {
            throw httpError(403, 'You can see only your own Other Staff incentive.', 'OTHER_STAFF_OWN_ONLY');
        }
        /* Live freshness (current month): pull the recent sales window from
           MSSQL first (coalesced + only-if-stale). Skipped for a finalized
           month being shown from its saved snapshot. */
        if (month === currentMonth()) {
            syncRecentWindowIfStale({ source: 'incentive-refresh', maxAgeSec: REQUEST_REFRESH_MAX_AGE_SEC })
                .catch((e) => console.warn('[incentive-live-refresh] skipped:', e?.code || 'internal'));
        }
        /* Non-RSO classes (SM / FM / Other Staff) → saved snapshot or store-level live compute. */
        if (staffClass && staffClass !== 'rso') {
            return ok(res, await svc.loadStaffPayout({ month, staffClass, user: req.user, live }));
        }
        ok(res, await svc.loadIncentivePayout({ month, user: req.user, live }));
    } catch (e) { fail(res, e); }
};
export const finalizeIncentive = async (req, res) => {
    try {
        const staffClass = req.body?.staff_class || req.query.staff_class;
        const audit = auditOf(req, 'POST /api/targets/incentive-finalize');
        if (staffClass && staffClass !== 'rso') {
            return ok(res, await svc.finalizeStaffPayout({ month: monthOf(req), staffClass, user: req.user, ...audit }));
        }
        ok(res, await svc.finalizeIncentive({ month: monthOf(req), user: req.user, ...audit }));
    } catch (e) { fail(res, e); }
};
/* Owner 16-Oct-2026: a Super admin undoes ONE class's finalize of ONE month
   (route-guarded; the service checks the role again and needs a reason).
   The month must be named, because an undo never falls back to the current
   month. No class, or 'rso', is the RSO payout; any other value must be a
   staff class, so a blank one is refused rather than read as RSO. */
export const unfinalizeIncentive = async (req, res) => {
    try {
        const named = req.query?.month || req.body?.month;
        if (named === undefined || named === null || named === '') throw httpError(400, 'Choose a valid month.', 'INVALID_MONTH');
        const month = monthOf(req);
        const staffClass = req.body?.staff_class ?? req.query?.staff_class;
        const audit = auditOf(req, 'POST /api/targets/incentive-unfinalize');
        if (staffClass === undefined || staffClass === null || staffClass === 'rso') {
            return ok(res, await svc.unfinalizeIncentive({ month, user: req.user, ...audit }));
        }
        ok(res, await svc.unfinalizeStaffPayout({ month, staffClass, user: req.user, ...audit }));
    } catch (e) { fail(res, e); }
};
export const incentiveSpecialTemplate = (_req, res) => {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="special-tags-template.csv"');
    res.send('﻿' + svc.specialTagsTemplateCsv());     // BOM so Excel reads ₹ correctly
};
export const incentiveSpecialImport = async (req, res) => {
    try {
        if (!req.file) throw httpError(400, 'No file uploaded.', 'FILE_REQUIRED');
        const rows = svc.parseSpecialTags(req.file.buffer);
        ok(res, { rows, count: rows.length });
    } catch (e) { fail(res, e); }
};

/* ─── Excel template + import ───────────────────────────────────────── */
const sendXlsx = (res, buf, filename) => {
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buf);
};
export const storeTemplate = async (req, res) => {
    try { sendXlsx(res, await svc.buildStoreTemplate(req.user), 'showroom-targets-template.xlsx'); }
    catch (e) { fail(res, e); }
};
export const rsoTemplate = async (req, res) => {
    try { sendXlsx(res, await svc.buildRsoTemplate({ month: monthOf(req), user: req.user }), 'rso-targets-template.xlsx'); }
    catch (e) { fail(res, e); }
};
export const storeImport = async (req, res) => {
    try {
        if (!req.file) throw httpError(400, 'Excel file required.', 'FILE_REQUIRED');
        const r = await svc.importStoreTemplate({
            month: monthOf(req), buffer: req.file.buffer, user: req.user, ...auditOf(req, 'POST /api/targets/store/import'),
        });
        bustDashboard(); ok(res, r);
    } catch (e) { fail(res, e); }
};
export const rsoImport = async (req, res) => {
    try {
        if (!req.file) throw httpError(400, 'Excel file required.', 'FILE_REQUIRED');
        const r = await svc.importRsoTemplate({
            month: monthOf(req), buffer: req.file.buffer, user: req.user, ...auditOf(req, 'POST /api/targets/rso/import'),
        });
        bustDashboard(); ok(res, r);
    } catch (e) { fail(res, e); }
};

/* ─── scheme actions ───────────────────────────────────────────────── */
export const copy = async (req, res) => {
    try {
        const { from_month, to_month } = req.body || {};
        if (!from_month || !to_month) throw httpError(400, 'from_month and to_month required.', 'INVALID_MONTH');
        const r = await svc.copyScheme({ fromMonth: from_month, toMonth: to_month, user: req.user, ...auditOf(req, 'POST /api/targets/copy') });
        bustDashboard(); ok(res, r);
    } catch (e) { fail(res, e); }
};
/* Unlock needs a reason (it reopens a month's payout targets); lock may carry one. */
/* ─── showroom sale scope (from Nov 2026) ─────────────────────────── */
export const getSaleScope = async (req, res) => {
    try { ok(res, await svc.getSaleScope({ month: monthOf(req) })); }
    catch (e) { fail(res, e); }
};
export const saveSaleScope = async (req, res) => {
    try {
        const r = await svc.saveSaleScope({ month: monthOf(req), others: req.body?.others, user: req.user,
            ...auditOf(req, 'PUT /api/targets/sale-scope') });
        bustDashboard(); ok(res, r);
    }
    catch (e) { fail(res, e); }
};

export const lock = async (req, res) => {
    try { const r = await svc.setLock(monthOf(req), true, req.user, auditOf(req, 'POST /api/targets/lock')); bustDashboard(); ok(res, r); }
    catch (e) { fail(res, e); }
};
export const unlock = async (req, res) => {
    try { const r = await svc.setLock(monthOf(req), false, req.user, auditOf(req, 'POST /api/targets/unlock')); bustDashboard(); ok(res, r); }
    catch (e) { fail(res, e); }
};
/* Clearing deletes a month's targets: it needs a reason, and the deleted rows
   are kept in the change history. */
export const clearStore = async (req, res) => {
    try {
        const r = await svc.clearTargets({ month: monthOf(req), scope: 'store', user: req.user, ...auditOf(req, 'POST /api/targets/store/clear') });
        bustDashboard(); ok(res, r);
    } catch (e) { fail(res, e); }
};
export const clearRso = async (req, res) => {
    try {
        const r = await svc.clearTargets({ month: monthOf(req), scope: 'rso', user: req.user, ...auditOf(req, 'POST /api/targets/rso/clear') });
        bustDashboard(); ok(res, r);
    } catch (e) { fail(res, e); }
};
