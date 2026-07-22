/* ───────────────────────────────────────────────────────────────────────
   Target vs Achievement — controller (Phase 1)
   Thin wrappers over targets.service.js. Branch/role scoping is enforced
   in the service from req.user. See /docs/target-vs-achievement.md
   ─────────────────────────────────────────────────────────────────── */

import * as svc from '../services/targets.service.js';
import { syncRecentWindowIfStale } from '../services/sales.service.js';
import { withCache, scopeKey, ANALYTICS_TTL_MS, bustNamespace } from '../lib/responseCache.js';
import { operationalPagination } from '../utils/pagination.js';

const ok   = (res, body) => res.json(body);
const fail = (res, err) => {
    const status = err.status || 500;
    if (status >= 500) console.error('targets controller error:', err);   // full stack to server log
    res.status(status).json({
        message: err.message || 'Targets operation failed.',              // surface the real reason
        detail: err.message,
    });
};

/** Current month 'YYYY-MM' in IST, used when the client omits ?month. */
const currentMonth = () => {
    const ist = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    return ist.slice(0, 7);
};
const monthOf = (req) => req.query.month || req.body?.month || currentMonth();

/* After any write that changes targets/scheme, drop the cached achievement
   dashboard so the edit reflects immediately (not after the 60s TTL). */
const bustDashboard = () => bustNamespace('targets:dashboard');

/* ─── meta ─────────────────────────────────────────────────────────── */
export const getHeads    = async (_req, res) => { try { ok(res, await svc.listHeads()); } catch (e) { fail(res, e); } };
export const getBranches = async (req, res)  => { try { ok(res, await svc.listBranches(req.user)); } catch (e) { fail(res, e); } };
export const getSchemes  = async (_req, res) => { try { ok(res, await svc.listSchemes()); } catch (e) { fail(res, e); } };

/* ─── dashboard (view) ─────────────────────────────────────────────── */
export const getDashboard = async (req, res) => {
    try {
        const month = monthOf(req);
        /* Match the Sales dashboard EXACTLY: when viewing the live (current)
         * month, refresh the same recent 3-day window from MSSQL — now
         * fire-and-forget so the response doesn't wait on the SP round-trip
         * (coalesced + only-if-stale; the 60s cache + next request heal it). */
        if (month === currentMonth()) {
            syncRecentWindowIfStale({ source: 'targets-refresh' })
                .catch((e) => console.warn('[targets-live-refresh] skipped:', e.message));
        }
        const data = await withCache(
            'targets:dashboard',
            [scopeKey(req.user), month],
            ANALYTICS_TTL_MS,
            () => svc.getDashboard({ month, user: req.user }),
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
    try { const r = await svc.saveStoreTargets({ month: monthOf(req), rows: req.body?.rows, user: req.user }); bustDashboard(); ok(res, r); }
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
    try { const r = await svc.saveRsoTargets({ month: monthOf(req), rows: req.body?.rows, user: req.user }); bustDashboard(); ok(res, r); }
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
        const r = await svc.setRsoStatus({
            rso_key:  req.body?.rso_key,
            is_active: req.body?.is_active,
            rso_name: req.body?.rso_name,
            user:     req.user,
        });
        bustDashboard(); ok(res, r);
    } catch (e) { fail(res, e); }
};

/* ─── incentive config (Phase 2) ───────────────────────────────────── */
export const getIncentive = async (req, res) => {
    try { ok(res, await svc.getIncentiveConfig({ month: monthOf(req), user: req.user })); }
    catch (e) { fail(res, e); }
};
export const saveIncentive = async (req, res) => {
    try { ok(res, await svc.saveIncentiveConfig({ month: monthOf(req), payload: req.body?.config || req.body, user: req.user })); }
    catch (e) { fail(res, e); }
};

/* ─── staff incentive config (SM / FM / Other Staff) ───────────────────── */
export const getStaffIncentive = async (req, res) => {
    try { ok(res, await svc.getStaffIncentiveConfig({ month: monthOf(req), staffClass: req.query.staff_class })); }
    catch (e) { fail(res, e); }
};
export const saveStaffIncentive = async (req, res) => {
    try {
        ok(res, await svc.saveStaffIncentiveConfig({
            month: monthOf(req),
            staffClass: req.body?.staff_class || req.query.staff_class,
            payload: req.body?.config || req.body,
            user: req.user,
        }));
    } catch (e) { fail(res, e); }
};

/* ─── scoring config (Phase 3) — RSO / SM / FM scorecard params + slabs ─── */
export const getScoring = async (req, res) => {
    try { ok(res, await svc.getScoringConfig({ month: monthOf(req), staffClass: req.query.staff_class })); }
    catch (e) { fail(res, e); }
};
export const saveScoring = async (req, res) => {
    try {
        ok(res, await svc.saveScoringConfig({
            month: monthOf(req),
            staffClass: req.body?.staff_class || req.query.staff_class,
            payload: req.body?.config || req.body,
            user: req.user,
        }));
    } catch (e) { fail(res, e); }
};
export const getIncentivePayout = async (req, res) => {
    try {
        const month = monthOf(req);
        const live = req.query.live === '1';
        const staffClass = req.query.staff_class;
        /* Live freshness (current month): pull the recent sales window from
           MSSQL first (coalesced + only-if-stale). Skipped for a finalized
           month being shown from its saved snapshot. */
        if (month === currentMonth()) {
            syncRecentWindowIfStale({ source: 'incentive-refresh' })
                .catch((e) => console.warn('[incentive-live-refresh] skipped:', e.message));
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
        if (staffClass && staffClass !== 'rso') {
            return ok(res, await svc.finalizeStaffPayout({ month: monthOf(req), staffClass, user: req.user }));
        }
        ok(res, await svc.finalizeIncentive({ month: monthOf(req), user: req.user }));
    } catch (e) { fail(res, e); }
};
export const incentiveSpecialTemplate = (_req, res) => {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="special-tags-template.csv"');
    res.send('﻿' + svc.specialTagsTemplateCsv());     // BOM so Excel reads ₹ correctly
};
export const incentiveSpecialImport = async (req, res) => {
    try {
        if (!req.file) throw Object.assign(new Error('No file uploaded.'), { status: 400 });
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
        if (!req.file) throw Object.assign(new Error('Excel file required.'), { status: 400 });
        const r = await svc.importStoreTemplate({ month: monthOf(req), buffer: req.file.buffer, user: req.user });
        bustDashboard(); ok(res, r);
    } catch (e) { fail(res, e); }
};
export const rsoImport = async (req, res) => {
    try {
        if (!req.file) throw Object.assign(new Error('Excel file required.'), { status: 400 });
        const r = await svc.importRsoTemplate({ month: monthOf(req), buffer: req.file.buffer, user: req.user });
        bustDashboard(); ok(res, r);
    } catch (e) { fail(res, e); }
};

/* ─── scheme actions ───────────────────────────────────────────────── */
export const copy = async (req, res) => {
    try {
        const { from_month, to_month } = req.body || {};
        if (!from_month || !to_month) throw Object.assign(new Error('from_month and to_month required.'), { status: 400 });
        const r = await svc.copyScheme({ fromMonth: from_month, toMonth: to_month, user: req.user });
        bustDashboard(); ok(res, r);
    } catch (e) { fail(res, e); }
};
export const lock   = async (req, res) => { try { const r = await svc.setLock(monthOf(req), true,  req.user); bustDashboard(); ok(res, r); } catch (e) { fail(res, e); } };
export const unlock = async (req, res) => { try { const r = await svc.setLock(monthOf(req), false, req.user); bustDashboard(); ok(res, r); } catch (e) { fail(res, e); } };
export const clearStore = async (req, res) => { try { const r = await svc.clearTargets({ month: monthOf(req), scope: 'store', user: req.user }); bustDashboard(); ok(res, r); } catch (e) { fail(res, e); } };
export const clearRso   = async (req, res) => { try { const r = await svc.clearTargets({ month: monthOf(req), scope: 'rso',   user: req.user }); bustDashboard(); ok(res, r); } catch (e) { fail(res, e); } };
