import multer from 'multer';
import { pool } from '../config/db.js';
import { operationalPagination, paged } from '../utils/pagination.js';
import { parseSheet, rowsToCsv } from '../services/bulkImport.service.js';
import * as branchSvc   from '../services/branch.service.js';
import { relinkBranch, relinkAllBranches, invalidateRoster } from '../services/branchRoster.service.js';
import * as categorySvc from '../services/category.service.js';
import * as userSvc     from '../services/user.service.js';
import * as staffSvc    from '../services/staff.service.js';
import { relinkStockHelpers } from '../services/stockStorage.service.js';
import * as normSvc from '../services/norm.service.js';
import { bustPrefix, bustNamespace } from '../lib/responseCache.js';
import { listEntityChanges, normaliseChangeReason } from '../services/entityChange.service.js';

const reLinkStock = () => relinkStockHelpers().catch((e) =>
    console.warn('[stock relink] failed:', e.message));

/* Roster, category and account writes change cached dashboard figures: the
   showroom list, the per-showroom target rows and staff/RSO achievement all
   read this roster, and the analytics cache holds those payloads for
   ANALYTICS_TTL_MS keyed by scope. Without this an admin who registered a
   showroom or corrected an employee kept seeing the pre-write answer for up to
   a minute, with nothing on screen to say so (SEC-22). invalidateRoster()
   below clears a DIFFERENT cache (branchRoster) and does not cover these
   payloads.

   Covered here: every branch, category, user, admin and staff write, bulk
   paths included.
     - Categories because 'sales:insights-cat' and 'sales:branches' key on the
       `cat` filter and label their rows from this master, so a renamed or
       deactivated category changes both the labels and the mix denominator
       those payloads return.
     - The dedicated /admins routes because createUser/updateUser reach the
       same userSvc.createAdmin/updateAdmin for role admin|super_admin and bust
       there; without it the SAME account mutation would invalidate or not
       purely by which route the client used. No cached payload actually holds
       admin rows (scopeKey() collapses every admin to the bare role and admin
       accounts are on no sales roster), so this is consistency, not a fix. */
const bustAnalyticsCaches = () => {
    bustPrefix('sales:');
    bustNamespace('targets:dashboard');
};

export const uploader = multer({
    storage: multer.memoryStorage(),
    limits:  { fileSize: 8 * 1024 * 1024 },          // 8 MB
});

const ok   = (res, body) => res.json(body);
const fail = (res, err) => {
    console.error('org.controller error:', err);
    const status = err.status || 500;
    const isDev = process.env.NODE_ENV === 'development';
    
    // Sanitize message for production
    let message = err.message || 'Server error.';
    let errors = err.errors;
    
    if (!isDev) {
        // Map known error types to safe messages, keep all others generic
        if (status === 422 || status === 400) {
            // Validation errors: safe to send (user input validation feedback)
            message = err.message || 'Invalid input provided.';
        } else if (status === 404) {
            // Not found: safe to send
            message = err.message || 'Resource not found.';
        } else if (status === 409) {
            // Conflict: safe to send (e.g., duplicate entry)
            message = err.message || 'This resource already exists.';
        } else if (status === 403 || status === 401) {
            // Auth errors: safe to send
            message = err.message || 'Access denied.';
        } else {
            // 5xx and other errors: generic message to avoid info leak
            message = 'An unexpected error occurred. Please contact support.';
        }
        // Omit errors array in production
        errors = undefined;
    }
    
    res.status(status).json({ message, ...(errors ? { errors } : {}) });
};

/* ═══════════════════════════════════════════════════════════════════════
   Master data change history (W8-05, SEC-07 / SEC-M2; owner decision OQ-04)

   Every branch, category, user, admin and staff write below passes the
   signed-in account, an optional reason and its route to the service, which
   records audit.entity_change_events in the same transaction as the change.
   ═══════════════════════════════════════════════════════════════════════ */

/* resolveSession always sets account_type. A request that carries only a
   role still maps to exactly one account table, because the two role sets
   never overlap (user.service validRole): admin roles live in
   identity.admins, every other login role in hr.employees. */
const requestActor = (req) => {
    const user = req.user;
    if (!user || user.account_type) return user;
    const accountType = userSvc.ADMIN_ROLES.has(user.role) ? 'admin'
        : userSvc.EMP_ROLES.has(user.role) ? 'employee' : undefined;
    return accountType ? { ...user, account_type: accountType } : user;
};

/** Optional reason (422 when it is not text or too long) and the route that
 *  made the change, recorded as the event's source reference. */
const changeContext = (req, sourceRef) => ({ reason: normaliseChangeReason(req.body?.reason), sourceRef });

/* The service's own 409s carry a code the page can act on: the audit table
   is missing (ENTITY_AUDIT_NOT_CONFIGURED), or a delete would drop history
   (ORG_DEACTIVATE_INSTEAD, with the kinds of history that hold the record).
   fail() would keep the message but drop both. */
const ORG_CONFLICT_CODES = new Set(['ENTITY_AUDIT_NOT_CONFIGURED', 'ORG_DEACTIVATE_INSTEAD']);
const failOrg = (res, err) => {
    if (err?.status === 409 && ORG_CONFLICT_CODES.has(err.code)) {
        return res.status(409).json({ code: err.code, message: err.message,
            ...(Array.isArray(err.references) ? { references: err.references } : {}) });
    }
    return fail(res, err);
};

/* A delete that a foreign key refuses is a refusal, not a server fault. The
   services check the known history first; this covers every other table
   that still points at the record. ON DELETE RESTRICT raises 23001, NO
   ACTION raises 23503. */
const failDelete = (res, err, noun) => {
    if (err?.code === '23503' || err?.code === '23001') {
        return res.status(409).json({
            code: 'ORG_DEACTIVATE_INSTEAD',
            message: `This ${noun} still has linked records${err.table ? ` in "${err.table}"` : ''}, so it cannot be deleted. Deactivate it instead to keep that history.`,
        });
    }
    return failOrg(res, err);
};

/* GET /api/org/history?entity_type=&entity_id=&page= (U166): one record's
   change trail, newest first, fixed 15 per page. The route is admin-only
   (super_admin, admin) because states can hold customer dates. Admin
   accounts' own history follows the Admins policy: super_admin only, as
   /admins and /users?include_admins=1 are. */
export const getEntityHistory = async (req, res) => {
    try {
        const entityType = req.query.entity_type;
        if (entityType === 'admin' && req.user?.role !== 'super_admin') {
            return res.status(403).json({ code: 'ENTITY_HISTORY_FORBIDDEN',
                message: 'Only a super admin can see the history of admin accounts.' });
        }
        ok(res, await listEntityChanges({ entityType, entityId: req.query.entity_id, page: req.query.page }));
    } catch (err) {
        if (err?.status === 400 && err.code === 'ENTITY_HISTORY_INVALID') {
            return res.status(400).json({ code: err.code, message: err.message });
        }
        failOrg(res, err);
    }
};

const ADMIN_BRANCH_SCOPE_ROLES = new Set(['super_admin', 'admin']);

/* The showrooms recorded on one row or session, in both shapes the database
   keeps: `branch_ids INTEGER[]` and the legacy single `branch_id`. */
const branchIdSet = (source) => new Set([
    ...(Array.isArray(source?.branch_ids) ? source.branch_ids : []),
    ...(source?.branch_id ? [source.branch_id] : []),
].map(Number).filter(Boolean));

const branchScopeSet = (user) => {
    if (ADMIN_BRANCH_SCOPE_ROLES.has(user?.role)) return null;
    return branchIdSet(user);
};

/** True when every showroom on an account row is one the viewer holds — and
 *  the row holds at least one. Reading is wider than this (a showroom rung
 *  SEES any account that OVERLAPS their showrooms, which the service does in
 *  SQL); changing one is deliberately narrower. See assertAccountEditAuthority. */
const withinScope = (row, allowed) => {
    const ids = [...branchIdSet(row)];
    return ids.length > 0 && ids.every((id) => allowed.has(id));
};

const forbidden = (message) => Object.assign(new Error(message), { status: 403 });
/* 404 carries the SAME message this controller already answers for a missing
   account, so "you may not see this one" and "there is no such one" are
   indistinguishable. */
const notFound = (message) => Object.assign(new Error(message), { status: 404 });

const assertNormBranchScope = (user, items = []) => {
    const allowed = branchScopeSet(user);
    if (allowed === null) return;
    if (!allowed.size && items.length) {
        throw forbidden('No branch access is assigned to this user.');
    }
    const invalid = items.find((it) => !allowed.has(Number(it?.branch_id)));
    if (invalid) {
        throw forbidden('You can edit norms only for assigned branches.');
    }
};

/* Norm governance refusals carry a code and counts the page acts on (reason
   required, dependencies, value-count confirmation, a commitment remap
   preview); fail() would drop both. The whole-layout save also surfaces the
   capacity engine's own remap refusals (REMAP_*, CAPACITY_*), which carry the
   blocked lines. A restricting foreign key on a norm delete is a refusal,
   never a 500: ON DELETE RESTRICT raises 23001, NO ACTION raises 23503. */
const NORM_PASSTHROUGH_STATUSES = new Set([403, 404, 409, 422]);
const NORM_PASSTHROUGH_CODE = /^(NORM_|REMAP_|CAPACITY_)[A-Z0-9_]+$/;
const failNorm = (res, err) => {
    if (err?.code === '23001' || err?.code === '23503') {
        return res.status(409).json({ code: 'NORM_HAS_DEPENDENCIES',
            message: 'This norm is used by a reviewed stock order scope or vendor mapping. Deactivate it instead.' });
    }
    const code = String(err?.code || '');
    if (NORM_PASSTHROUGH_STATUSES.has(err?.status) && (NORM_PASSTHROUGH_CODE.test(code) || code === 'ORDER_CAPACITY_NOT_CONFIGURED')) {
        return res.status(err.status).json({ message: err.message, code,
            ...(err.details && Object.keys(err.details).length ? { details: err.details } : {}) });
    }
    return fail(res, err);
};
const normItems = (body) => (Array.isArray(body) ? body : body?.values);
const normReason = (body) => (Array.isArray(body) ? undefined : body?.reason);
const normDeleteOptions = (req) => ({ reason: req.body?.reason, confirm_value_count: req.body?.confirm_value_count });

const pruneBranchMap = (map, allowed) => {
    if (!map || allowed === null) return map;
    const out = {};
    for (const [branchId, value] of Object.entries(map)) {
        if (allowed.has(Number(branchId))) out[branchId] = value;
    }
    return out;
};

const pruneNestedBranchMap = (map, allowed) => {
    if (!map || allowed === null) return map;
    const out = {};
    for (const [outerId, byBranch] of Object.entries(map)) {
        out[outerId] = pruneBranchMap(byBranch, allowed);
    }
    return out;
};

const pruneTripleBranchMap = (map, allowed) => {
    if (!map || allowed === null) return map;
    const out = {};
    for (const [outerId, midMap] of Object.entries(map)) {
        out[outerId] = {};
        for (const [midId, byBranch] of Object.entries(midMap || {})) {
            out[outerId][midId] = pruneBranchMap(byBranch, allowed);
        }
    }
    return out;
};

const addTotals = (target, source = {}, keys) => {
    for (const key of keys) target[key] = (target[key] || 0) + (Number(source?.[key]) || 0);
};

const sumNestedMetrics = (map = {}, keys) => {
    const byOuter = {};
    const byBranch = {};
    const grand = Object.fromEntries(keys.map((key) => [key, 0]));
    for (const [outerId, branchMap] of Object.entries(map || {})) {
        for (const [branchId, metric] of Object.entries(branchMap || {})) {
            byOuter[outerId] ??= Object.fromEntries(keys.map((key) => [key, 0]));
            byBranch[branchId] ??= Object.fromEntries(keys.map((key) => [key, 0]));
            addTotals(byOuter[outerId], metric, keys);
            addTotals(byBranch[branchId], metric, keys);
            addTotals(grand, metric, keys);
        }
    }
    return { byBranch, bySlab: byOuter, grand };
};

const sumMfgSales = (map = {}) => {
    const keys = ['count', 'qty', 'netWeight', 'carat'];
    const byMfg = {};
    const byMfgSlab = {};
    const byMfgBranch = {};
    const grand = Object.fromEntries(keys.map((key) => [key, 0]));
    for (const [mfgId, slabMap] of Object.entries(map || {})) {
        for (const [slabId, branchMap] of Object.entries(slabMap || {})) {
            for (const [branchId, metric] of Object.entries(branchMap || {})) {
                byMfg[mfgId] ??= Object.fromEntries(keys.map((key) => [key, 0]));
                (byMfgSlab[mfgId] ??= {})[slabId] ??= Object.fromEntries(keys.map((key) => [key, 0]));
                (byMfgBranch[mfgId] ??= {})[branchId] ??= Object.fromEntries(keys.map((key) => [key, 0]));
                addTotals(byMfg[mfgId], metric, keys);
                addTotals(byMfgSlab[mfgId][slabId], metric, keys);
                addTotals(byMfgBranch[mfgId][branchId], metric, keys);
                addTotals(grand, metric, keys);
            }
        }
    }
    return { byMfg, byMfgSlab, byMfgBranch, grand };
};

const filterNormGridToBranchScope = (user, grid) => {
    const allowed = branchScopeSet(user);
    if (!grid || allowed === null) return grid;

    const out = {
        ...grid,
        branches: Array.isArray(grid.branches)
            ? grid.branches.filter((branch) => allowed.has(Number(branch.id)))
            : grid.branches,
    };
    const isMfgGrid = Array.isArray(grid.mfgTypes);

    if (grid.values) out.values = isMfgGrid
        ? pruneTripleBranchMap(grid.values, allowed)
        : pruneNestedBranchMap(grid.values, allowed);
    /* Product and MFG grids key coverage by showroom; the category grid's
       coverage is the source-proof summary and is left whole. */
    if (grid.coverageStates) {
        out.coverage = pruneBranchMap(grid.coverage, allowed);
        out.coverageStates = pruneBranchMap(grid.coverageStates, allowed);
    }
    /* Current ordering position, last change and pending increases per cell (product grid). */
    if (grid.capacity) out.capacity = pruneNestedBranchMap(grid.capacity, allowed);
    if (grid.lastModified) out.lastModified = pruneNestedBranchMap(grid.lastModified, allowed);
    if (grid.pendingProposals) out.pendingProposals = pruneNestedBranchMap(grid.pendingProposals, allowed);
    if (grid.productVals) out.productVals = pruneNestedBranchMap(grid.productVals, allowed);
    if (grid.revisions && isMfgGrid) out.revisions = pruneTripleBranchMap(grid.revisions, allowed);
    if (grid.norms) out.norms = pruneNestedBranchMap(grid.norms, allowed);
    if (grid.autoNorms) out.autoNorms = pruneNestedBranchMap(grid.autoNorms, allowed);
    if (grid.actuals) out.actuals = isMfgGrid
        ? pruneTripleBranchMap(grid.actuals, allowed)
        : pruneNestedBranchMap(grid.actuals, allowed);
    if (grid.actualsWeight) out.actualsWeight = pruneTripleBranchMap(grid.actualsWeight, allowed);
    if (grid.actualMetrics) out.actualMetrics = pruneNestedBranchMap(grid.actualMetrics, allowed);
    if (grid.sales3m) out.sales3m = pruneNestedBranchMap(grid.sales3m, allowed);
    if (grid.sales) out.sales = isMfgGrid
        ? pruneTripleBranchMap(grid.sales, allowed)
        : pruneNestedBranchMap(grid.sales, allowed);
    if (grid.avgWeight) out.avgWeight = isMfgGrid
        ? pruneTripleBranchMap(grid.avgWeight, allowed)
        : pruneNestedBranchMap(grid.avgWeight, allowed);

    /* Actual totals stay the service's null-strict ones: a total is null when
       any member showroom is unknown, and the service already read the grid for
       this viewer's showrooms, so pruning above removes nothing it summed.
       Re-adding them here would count an unknown showroom as 0 (W3-02).
       Previous-FY sales are measured values, so their totals are re-summed. */
    if (out.sales3mTotals && out.sales3m) out.sales3mTotals = sumNestedMetrics(out.sales3m, ['count', 'qty', 'netWeight', 'carat']);
    if (out.salesTotals && out.sales && isMfgGrid) out.salesTotals = sumMfgSales(out.sales);

    return out;
};

// ═══════════════════════════════════════════════════════════════════════
//   Dashboard
// ═══════════════════════════════════════════════════════════════════════
export const dashboard = async (req, res) => {
    try {
        const [b, u, a, c, rec, byRole] = await Promise.all([
            pool.query(`SELECT COUNT(*)::int AS c FROM core.v_active_branches WHERE is_active = TRUE`),
            // Total / Active users count ONLY employees (admins & super_admins are hidden everywhere).
            pool.query(`SELECT COUNT(*)::int AS c FROM employees`),
            pool.query(`SELECT COUNT(*)::int AS c FROM employees WHERE is_active = true`),
            pool.query(`SELECT COUNT(*)::int AS c FROM categories`),
            pool.query(`
                SELECT 'employee'::text AS account_type,
                       id, full_name, email, role, created_at, last_login_at
                  FROM employees
                 ORDER BY COALESCE(last_login_at, created_at) DESC NULLS LAST
                 LIMIT 8
            `),
            pool.query(`
                SELECT role, COUNT(*)::int AS c FROM employees
                 GROUP BY role
            `),
        ]);

        const categoriesByMain = await pool.query(
            `SELECT main_category, COUNT(*)::int AS c FROM categories
              GROUP BY main_category ORDER BY c DESC`,
        );

        ok(res, {
            kpis: {
                branches:        b.rows[0].c,
                users:           u.rows[0].c,
                active_users:    a.rows[0].c,
                categories:      c.rows[0].c,
            },
            recent_activities: rec.rows,
            users_by_role:     byRole.rows,
            categories_by_main: categoriesByMain.rows,
        });
    } catch (err) { fail(res, err); }
};

// ═══════════════════════════════════════════════════════════════════════
//   Branches
// ═══════════════════════════════════════════════════════════════════════
export const listBranches = async (req, res) => {
    try {
        const { page, perPage, limit, offset } = operationalPagination(req.query);
        const { rows, total } = await branchSvc.listBranches({
            q:        req.query.q        || '',
            code:     req.query.code     || '',
            location: req.query.location || '',
            state:    req.query.state    || '',
            limit, offset,
        });
        ok(res, paged(rows, total, { page, perPage }));
    } catch (err) { fail(res, err); }
};

export const lookupBranches = async (req, res) => {
    try {
        const branchIds = ['super_admin', 'admin'].includes(req.user?.role)
            ? null
            : (Array.isArray(req.user?.branch_ids) ? req.user.branch_ids : []);
        ok(res, { branches: await branchSvc.listAllBranches({ ids: branchIds }) });
    }
    catch (err) { fail(res, err); }
};

export const branchFacets = async (_req, res) => {
    try { ok(res, await branchSvc.branchFacets()); }
    catch (err) { fail(res, err); }
};

const validateBranch = (b) => {
    const e = [];
    if (!b.code     || !String(b.code).trim())     e.push('Showroom Code is required.');
    if (!b.location || !String(b.location).trim()) e.push('Location is required.');
    if (!b.city     || !String(b.city).trim())     e.push('City is required.');
    if (!b.address  || !String(b.address).trim())  e.push('Address is required.');
    if (!b.state    || !String(b.state).trim())    e.push('State is required.');
    if (!b.gmap_link|| !String(b.gmap_link).trim())e.push('Google Map Link is required.');
    // Optional; the service applies the same rule again before any write.
    try { branchSvc.parseOpenedOn(b); } catch (err) { e.push(err.message); }
    return e;
};

export const createBranch = async (req, res) => {
    try {
        const errors = validateBranch(req.body);
        if (errors.length) return res.status(422).json({ message: errors.join(' '), errors });
        const r = await branchSvc.createBranch(req.body, requestActor(req), changeContext(req, 'POST /api/org/branches'));
        /* AWAITED, and across every pipeline — not the old unawaited
           stock-only reLinkStock(). A showroom is often registered AFTER
           its first data has already arrived; those rows sat with
           _branch_id NULL and nothing ever re-resolved them. Awaiting also
           lets the response tell the user what was picked up. */
        const relink = await relinkBranch(r?.code || req.body?.code)
            .catch((e) => { console.warn('[org] relink after create failed:', e.message); return null; });
        invalidateRoster();
        bustAnalyticsCaches();
        ok(res, { ...r, relink });
    } catch (err) {
        if (err.code === '23505') return res.status(409).json({ message: 'A branch with this Showroom Code already exists.' });
        failOrg(res, err);
    }
};

export const updateBranch = async (req, res) => {
    try {
        const errors = validateBranch(req.body);
        if (errors.length) return res.status(422).json({ message: errors.join(' '), errors });
        const row = await branchSvc.updateBranch(req.params.id, req.body, requestActor(req),
            changeContext(req, 'PUT /api/org/branches/:id'));
        if (!row) return res.status(404).json({ message: 'Branch not found.' });
        const relink = await relinkBranch(row?.code || req.body?.code)
            .catch((e) => { console.warn('[org] relink after update failed:', e.message); return null; });
        invalidateRoster();
        bustAnalyticsCaches();
        ok(res, { ...row, relink });
    } catch (err) {
        if (err.code === '23505') return res.status(409).json({ message: 'A branch with this Showroom Code already exists.' });
        failOrg(res, err);
    }
};

export const deleteBranch = async (req, res) => {
    try {
        const okDel = await branchSvc.deleteBranch(req.params.id, requestActor(req),
            changeContext(req, 'DELETE /api/org/branches/:id'));
        if (!okDel) return res.status(404).json({ message: 'Branch not found.' });
        reLinkStock();
        invalidateRoster();
        bustAnalyticsCaches();
        ok(res, { ok: true });
    } catch (err) {
        /* A branch that still owns real records is a REFUSAL, not a server
           fault -- but fail() sanitises every 500 down to "unexpected error"
           in production, so the admin was told nothing about what was holding
           it. The service names the history it checks (sales, stock, norm
           values...); failDelete names the table for any other foreign key.
           This route is admin-guarded. */
        failDelete(res, err, 'showroom');
    }
};

export const bulkBranches = async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ message: 'File required.' });
        const rows = parseSheet(req.file.buffer, req.file.originalname);
        const result = await branchSvc.bulkUpsertBranches(rows, requestActor(req),
            changeContext(req, 'POST /api/org/branches/bulk'));
        /* Bulk upload is the other way branches get created, so it needs
           the same full relink — not stock alone. */
        const relink = await relinkAllBranches()
            .catch((e) => { console.warn('[org] relink after bulk failed:', e.message); return null; });
        invalidateRoster();
        bustAnalyticsCaches();
        ok(res, { ...result, total: rows.length, relink });
    } catch (err) { failOrg(res, err); }
};

const sendCsv = (res, filename, body) => {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(body);
};

export const branchTemplate = (_req, res) => {
    const csv =
        `Showroom Code,Location,City,Address,State,Google Map Link\r\n` +
        `CHK,Sector 22,Chandigarh,"Jewellery Market, Scf 22, Sector 22D",Chandigarh,https://maps.app.goo.gl/example\r\n`;
    sendCsv(res, 'branches-template.csv', csv);
};

export const exportBranches = async (_req, res) => {
    try {
        const { rows } = await branchSvc.listBranches({ q: '', limit: Number.MAX_SAFE_INTEGER, offset: 0 });
        const csv = rowsToCsv(rows, [
            { key: 'code',       header: 'Showroom Code' },
            { key: 'location',   header: 'Location' },
            { key: 'city',       header: 'City' },
            { key: 'address',    header: 'Address' },
            { key: 'state',      header: 'State' },
            { key: 'gmap_link',  header: 'Google Map Link' },
            { key: 'is_active',  header: 'Active' },
            { key: 'created_at', header: 'Created' },
        ]);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="branches-${new Date().toISOString().slice(0,10)}.csv"`);
        res.send(csv);
    } catch (err) { fail(res, err); }
};

// ═══════════════════════════════════════════════════════════════════════
//   Categories
// ═══════════════════════════════════════════════════════════════════════
export const listCategories = async (req, res) => {
    try {
        const { page, perPage, limit, offset } = operationalPagination(req.query);
        const { rows, total } = await categorySvc.listCategories({
            q: req.query.q || '',  main: req.query.main || '',  limit, offset,
        });
        ok(res, paged(rows, total, { page, perPage }));
    } catch (err) { fail(res, err); }
};

export const createCategory = async (req, res) => {
    try {
        const r = await categorySvc.createCategory(req.body, requestActor(req), changeContext(req, 'POST /api/org/categories'));
        reLinkStock();           // relink stock rows whose CATEGORY matches the new category_name
        bustAnalyticsCaches();
        ok(res, r);
    } catch (err) {
        if (err.code === '23505') return res.status(409).json({ message: 'This category already exists in the selected main category.' });
        failOrg(res, err);
    }
};

export const updateCategory = async (req, res) => {
    try {
        const row = await categorySvc.updateCategory(req.params.id, req.body, requestActor(req),
            changeContext(req, 'PUT /api/org/categories/:id'));
        if (!row) return res.status(404).json({ message: 'Category not found.' });
        reLinkStock();
        bustAnalyticsCaches();
        ok(res, row);
    } catch (err) {
        if (err.code === '23505') return res.status(409).json({ message: 'This category already exists.' });
        failOrg(res, err);
    }
};

export const deleteCategory = async (req, res) => {
    try {
        const okDel = await categorySvc.deleteCategory(req.params.id, requestActor(req),
            changeContext(req, 'DELETE /api/org/categories/:id'));
        if (!okDel) return res.status(404).json({ message: 'Category not found.' });
        reLinkStock();
        bustAnalyticsCaches();
        ok(res, { ok: true });
    } catch (err) { failDelete(res, err, 'category'); }
};

export const bulkCategories = async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ message: 'File required.' });
        const rows = parseSheet(req.file.buffer, req.file.originalname);
        const result = await categorySvc.bulkUpsertCategories(rows, requestActor(req),
            changeContext(req, 'POST /api/org/categories/bulk'));
        reLinkStock();
        bustAnalyticsCaches();
        ok(res, { ...result, total: rows.length });
    } catch (err) { failOrg(res, err); }
};

export const categoryTemplate = (_req, res) => {
    const csv =
        `Main Category,Category Name\r\n` +
        `gold-plain,22K Bangle\r\n` +
        `diamond-jewellery,Solitaire Ring\r\n` +
        `pjws,Emerald Necklace\r\n` +
        `others,Coin\r\n`;
    sendCsv(res, 'categories-template.csv', csv);
};

export const exportCategories = async (_req, res) => {
    try {
        const { rows } = await categorySvc.listCategories({ limit: Number.MAX_SAFE_INTEGER, offset: 0 });
        const csv = rowsToCsv(rows, [
            { key: 'main_category', header: 'Main Category' },
            { key: 'category_name', header: 'Category Name' },
            { key: 'is_active',     header: 'Active' },
            { key: 'created_at',    header: 'Created' },
        ]);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="categories-${new Date().toISOString().slice(0,10)}.csv"`);
        res.send(csv);
    } catch (err) { fail(res, err); }
};

// ═══════════════════════════════════════════════════════════════════════
//   Users
// ═══════════════════════════════════════════════════════════════════════
/* ── Who may READ the account directory ──────────────────────────────────
   Owner decision, sixteenth batch (22-Sep-2026) and its follow-on: the three
   showroom rungs see the accounts of THEIR OWN showrooms, and nothing else.
   The owner hit the gap themselves — a manager opened Organisation → Users
   and saw only the Add form ("yaha uske showroom ke Employee show nahi ho
   rahe hain"), so they could not tell whether a person already had an
   account and would create duplicates.

   The set of rungs is SHOWROOM_ACCOUNT_CREATOR_ROLES, not a second list:
   the whole rule is "you see, and may change, only an account you could have
   created". The route gate (allowUserDirectory) says the same thing off
   req.user.role; this check is here as well, so the gate is never the only
   thing in the way.

   Their scope comes from branchScopeSet(req.user) — the signed-in account,
   re-read from the account row by auth.middleware.resolveClaims on every
   request — and NEVER from the query string. Every filter the request may
   send is passed through underneath that scope, which is ANDed in the
   service, so a branch_id, role, page or limit can only narrow the result.
   admin and super_admin pass no scope at all and are untouched.

   WHOSE accounts, as opposed to which showrooms, is decided in the service by
   SHOWROOM_ACCOUNT_ROLES (owner, 22-Sep-2026: "invantry wale show nhi hone
   chaiye"). A showroom rung sees only showroom roles; every head-office role,
   inventory included, is absent from the rows, the count and the total. The
   two rules are separate and both apply: the wrong showroom and the wrong kind
   of account are refused independently. */
export const listUsers = async (req, res) => {
    try {
        const { page, perPage, limit, offset } = operationalPagination(req.query);
        // Only Super Admin may opt-in to see other admins / super_admins.
        const include_admins =
            req.query.include_admins === '1' && req.user.role === 'super_admin';
        const scope = branchScopeSet(req.user);
        if (scope !== null) {
            if (!userSvc.SHOWROOM_ACCOUNT_CREATOR_ROLES.has(req.user?.role)) {
                throw forbidden('You do not have permission to access this resource.');
            }
            /* Never an empty table, which would read as "no staff exist":
               a viewer with no showroom of their own is told why. */
            if (!scope.size) {
                throw forbidden('No showroom access is assigned to your account, so no accounts can be listed.');
            }
        }
        const { rows, total } = await userSvc.listUsers({
            q:         req.query.q || '',
            role:      req.query.role || '',
            branch_id: req.query.branch_id || '',
            is_active: req.query.is_active || '',
            include_admins,
            ...(scope === null ? {} : { scope_branch_ids: [...scope] }),
            limit, offset,
        });
        ok(res, paged(rows, total, { page, perPage }));
    } catch (err) { fail(res, err); }
};

/* ── Account creation authority (owner decision, sixteenth batch, 22-Sep-2026)
   ─────────────────────────────────────────────────────────────────────────
   The route gate (routes/org.routes.js allowUserCreate) already reads the same
   ladder, but it reads it off req.body.role — REQUEST INPUT — so the ladder is
   checked here too. ACCOUNT_CREATE_LADDER in services/user.service.js is the
   one definition; it is never restated.

   WHY THE LADDER MATTERS, recorded so nobody "simplifies" it later: if a
   branch_manager could create another branch_manager, they could grant that
   account any showroom — including showrooms they cannot see themselves — and
   the branch subset below becomes decorative. A creator may never create its
   own role or above, and never outside its own showrooms.

   CREATE only. updateUser and deleteUser are untouched by this decision: the
   three showroom rungs may add an account and nothing else. */
const assertAccountCreateAuthority = (req) => {
    const creatable = userSvc.rolesCreatableBy(req.user?.role);
    const requested = String(req.body?.role ?? '');
    /* An unrecognised or missing role string stays a VALIDATION answer for
       every creator — the service's 422 'Role is invalid.', exactly as before
       this decision. A role that exists and is not on this creator's rung is a
       permission answer, and is refused here. A role with no rung at all
       ('user', 'inventory', 'vendor', or an unknown account role) creates
       nobody. */
    if (!creatable.size || (userSvc.isAccountRole(requested) && !creatable.has(requested))) {
        throw forbidden('You do not have permission to create an account with this role.');
    }
};

/* The new account's showrooms must be a SUBSET of the creator's own, taken
   from the signed-in account and never from the request: auth.middleware's
   resolveClaims re-reads branch_ids off the account row on every request and
   refuses a token whose branch set has gone stale. branchScopeSet returns null
   for super_admin and admin, whose reach is unchanged by this decision.
   The requested showrooms are read with the service's OWN normaliser, so a
   legacy single `branch_id` is scoped exactly like a `branch_ids` array. A
   request that names a showroom the creator does not hold is refused WHOLE —
   never silently trimmed to the showrooms they do hold. */
const assertAccountBranchScope = (req) => {
    const allowed = branchScopeSet(req.user);
    if (allowed === null) return;
    if (!allowed.size) {
        throw forbidden('No showroom access is assigned to your account, so you cannot create an account.');
    }
    const requested = userSvc.normaliseBranchIds(req.body || {});
    if (requested.some((id) => !allowed.has(Number(id)))) {
        throw forbidden('You can create an account only for your own showrooms.');
    }
};

/* ── Who may CHANGE an existing account (owner, 22-Sep-2026: "dekh bhi paye,
   edit bhi kr paye, bs delete na kr paye" — they may see, they may edit,
   they just may not delete) ───────────────────────────────────────────────
   ONE sentence is the whole safety property:

       a showroom rung may edit only an account it could have CREATED.

   Concretely, all four, decided against the SESSION and never against request
   input, and every one of them necessary:
     1. the account's CURRENT role is on the editor's rung — so nobody edits a
        peer or anyone above them;
     2. the account's CURRENT showrooms are ALL showrooms the editor holds.
        The owner's rule says "overlaps"; this is deliberately narrower, and
        the narrower reading was chosen because the wider one has a hole: a
        branch manager of showroom 7 could open an account recorded as [7, 8]
        and save it as [7], quietly removing that person from a showroom they
        cannot see. Every new showroom list must be a subset of their own
        (rule 4), so the only way to change such an account at all would be to
        shrink it. They therefore may SEE an account that reaches outside
        their showrooms — the owner asked for that — and may not change it.
        An account with NO showroom at all is nobody's to change either;
     3. any NEW role in the request is on that same rung — otherwise a manager
        edits a floor manager, promotes them to branch manager, and the ladder
        is defeated in a single request;
     4. any NEW showrooms are a subset of the editor's own, refused WHOLE and
        never trimmed, read through the service's own normaliseBranchIds so a
        legacy `branch_id` is scoped exactly like a `branch_ids` array.
   The rung is rolesCreatableBy — the create ladder itself, never a second
   copy of it.

   Two further refusals, recorded here so they are not read as oversights:
     - an ADMIN account is never editable by these rungs, through either the
       :accountType path or an admin's id on the employee path;
     - a PASSWORD is not an account detail. Setting one on an existing account
       hands over that person's identity and signs them out everywhere, and the
       owner's decision reserved credential actions to an administrator. Their
       own new accounts still get their first password at creation.
   A target they may not touch answers 404 with the controller's existing
   'User not found.', so the answer never reveals whether the account exists.

   Returns the target check as a function, so the SAME check also runs inside
   updateUser's transaction against the locked row. Returns null for admin and
   super_admin, whose authority this decision does not touch at all. */
const assertAccountEditAuthority = (req) => {
    const allowed = branchScopeSet(req.user);
    if (allowed === null) return null;
    const editable = userSvc.rolesCreatableBy(req.user?.role);
    if (!userSvc.SHOWROOM_ACCOUNT_CREATOR_ROLES.has(req.user?.role) || !editable.size) {
        throw forbidden('You do not have permission to access this resource.');
    }
    if (req.params.accountType !== 'employee') {
        throw forbidden('Only an administrator can change an administrator account.');
    }
    if (!allowed.size) {
        throw forbidden('No showroom access is assigned to your account, so you cannot change an account.');
    }
    if (req.user.account_type === 'employee' && Number(req.user.sub) === Number(req.params.id)) {
        throw forbidden('You cannot change your own account.');
    }
    if (req.body?.password) {
        throw forbidden('Only an administrator can set the password of an existing account.');
    }
    if (!editable.has(String(req.body?.role ?? ''))) {
        throw forbidden('You do not have permission to give an account this role.');
    }
    const requested = userSvc.normaliseBranchIds(req.body || {});
    if (requested.some((id) => !allowed.has(Number(id)))) {
        throw forbidden('You can change an account only for your own showrooms.');
    }
    return (row) => {
        if (!row || !editable.has(row.role) || !withinScope(row, allowed)) {
            throw notFound('User not found.');
        }
    };
};

// Guard: only Super Admin can create / promote-to / demote-from super_admin.
const guardSuperAdminMutation = (req, res, body) => {
    if (body?.role === 'super_admin' && req.user.role !== 'super_admin') {
        res.status(403).json({ message: 'Only a Super Admin can create or assign the Super Admin role.' });
        return false;
    }
    return true;
};

export const createUser = async (req, res) => {
    try {
        if (!guardSuperAdminMutation(req, res, req.body)) return;
        /* Owner decision, sixteenth batch: the ladder and the branch subset,
           re-checked here so the route gate is not the only thing in the way.
           Both are no-ops for admin and super_admin. */
        assertAccountCreateAuthority(req);
        assertAccountBranchScope(req);
        const context = changeContext(req, 'POST /api/org/users');
        const row = ['admin', 'super_admin'].includes(req.body?.role)
            ? await userSvc.createAdmin(req.body, requestActor(req), context)
            : await userSvc.createUser(req.body, requestActor(req), context);
        bustAnalyticsCaches();
        ok(res, row);
    } catch (err) {
        if (err.code === '23505') return res.status(409).json({ message: 'A user with this email or emp code already exists.' });
        failOrg(res, err);
    }
};

export const updateUser = async (req, res) => {
    try {
        const acct = req.params.accountType;
        if (acct !== 'admin' && acct !== 'employee')
            return res.status(400).json({ message: 'Invalid account type.' });
        if (!guardSuperAdminMutation(req, res, req.body)) return;
        /* The showroom rungs' edit authority. Null for admin and super_admin,
           whose path below is byte-for-byte what it was. For a showroom rung
           the same check runs twice: here, before anything is written, and
           again inside updateUser against the row it locks. */
        const assertTarget = assertAccountEditAuthority(req);
        if (assertTarget) assertTarget(await userSvc.employeeScopeRow(req.params.id));
        const context = changeContext(req, 'PUT /api/org/users/:accountType/:id');
        const row = acct === 'admin'
            ? await userSvc.updateAdmin(requestActor(req), req.params.id, req.body, context)
            : await userSvc.updateUser(acct, req.params.id, req.body, requestActor(req), context, { assertTarget });
        if (!row) return res.status(404).json({ message: 'User not found.' });
        bustAnalyticsCaches();
        ok(res, row);
    } catch (err) {
        if (err.code === '23505') return res.status(409).json({ message: 'A user with this email or emp code already exists.' });
        failOrg(res, err);
    }
};

export const deleteUser = async (req, res) => {
    try {
        const acct = req.params.accountType;
        if (acct !== 'admin' && acct !== 'employee')
            return res.status(400).json({ message: 'Invalid account type.' });
        /* DELETE is the one thing the owner kept back from the showroom rungs
           ("bs delete na kr paye"). allowUserAccountMutation on the route is
           unchanged and already refuses them; this refuses them again, so
           removing an account stays with an administrator even if that gate is
           ever loosened by mistake. Nothing here can reach a delete. */
        if (branchScopeSet(req.user) !== null) {
            throw forbidden('Only an administrator can remove an account.');
        }
        const context = changeContext(req, 'DELETE /api/org/users/:accountType/:id');
        const okDel = acct === 'admin'
            ? await userSvc.deleteAdmin(requestActor(req), req.params.id, context)
            : await userSvc.deleteUser(acct, req.params.id, requestActor(req), context);
        if (!okDel) return res.status(404).json({ message: 'User not found.' });
        bustAnalyticsCaches();
        ok(res, { ok: true });
    } catch (err) { failDelete(res, err, 'user account'); }
};

export const bulkUsers = async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ message: 'File required.' });
        const rows = parseSheet(req.file.buffer, req.file.originalname);
        const result = await userSvc.bulkInsertUsers(rows, requestActor(req),
            changeContext(req, 'POST /api/org/users/bulk'));
        bustAnalyticsCaches();
        ok(res, { ...result, total: rows.length });
    } catch (err) { failOrg(res, err); }
};

export const userTemplate = (_req, res) => {
    // Branch Code maps to an existing showroom (e.g. CHK, MMK). Imported users
    // land as role 'user', ACTIVE, in that branch.
    const csv =
        `Employee Code,Branch Code,Name,Email,Password\r\n` +
        `250,CHK,Rohit Kumar,rohit@example.com,***REDACTED***\r\n` +
        `251,MMK,Priya Sharma,priya@example.com,***REDACTED***\r\n`;
    sendCsv(res, 'users-template.csv', csv);
};

export const exportUsers = async (_req, res) => {
    try {
        const { rows } = await userSvc.listUsers({ limit: Number.MAX_SAFE_INTEGER, offset: 0 });
        const csv = rowsToCsv(rows, [
            { key: 'emp_code',      header: 'Employee Code' },
            { key: 'full_name',     header: 'Name' },
            { key: 'email',         header: 'Email' },
            { key: 'role',          header: 'Role' },
            { key: 'branch_code',   header: 'Branch' },
            { key: 'is_active',     header: 'Active' },
            { key: 'last_login_at', header: 'Last Login' },
            { key: 'created_at',    header: 'Created' },
        ]);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="users-${new Date().toISOString().slice(0,10)}.csv"`);
        res.send(csv);
    } catch (err) { fail(res, err); }
};

// ═══════════════════════════════════════════════════════════════════════
//   Admins — Super Admin manages Admin / Super Admin accounts
//   Routed behind requireRole('super_admin'); an Admin cannot reach these.
// ═══════════════════════════════════════════════════════════════════════
export const listAdmins = async (req, res) => {
    try {
        const { page, perPage, limit, offset } = operationalPagination(req.query);
        const { rows, total } = await userSvc.listAdmins({
            q:         req.query.q || '',
            role:      req.query.role || '',
            is_active: req.query.is_active || '',
            limit, offset,
        });
        ok(res, paged(rows, total, { page, perPage }));
    } catch (err) { fail(res, err); }
};

export const createAdmin = async (req, res) => {
    try {
        const row = await userSvc.createAdmin(req.body, requestActor(req), changeContext(req, 'POST /api/org/admins'));
        bustAnalyticsCaches();
        ok(res, row);
    } catch (err) {
        if (err.code === '23505') return res.status(409).json({ message: 'An account with this email already exists.' });
        failOrg(res, err);
    }
};

export const updateAdmin = async (req, res) => {
    try {
        const row = await userSvc.updateAdmin(requestActor(req), req.params.id, req.body,
            changeContext(req, 'PUT /api/org/admins/:id'));
        if (!row) return res.status(404).json({ message: 'Admin not found.' });
        bustAnalyticsCaches();
        ok(res, row);
    } catch (err) {
        if (err.code === '23505') return res.status(409).json({ message: 'An account with this email already exists.' });
        failOrg(res, err);
    }
};

export const deleteAdmin = async (req, res) => {
    try {
        const done = await userSvc.deleteAdmin(requestActor(req), req.params.id,
            changeContext(req, 'DELETE /api/org/admins/:id'));
        if (!done) return res.status(404).json({ message: 'Admin not found.' });
        bustAnalyticsCaches();
        ok(res, { ok: true });
    } catch (err) { failDelete(res, err, 'admin account'); }
};

export const exportAdmins = async (_req, res) => {
    try {
        const { rows } = await userSvc.listAdmins({ limit: Number.MAX_SAFE_INTEGER, offset: 0 });
        const csv = rowsToCsv(rows, [
            { key: 'full_name',     header: 'Name' },
            { key: 'email',         header: 'Email' },
            { key: 'role_display',  header: 'Role' },
            { key: 'is_active',     header: 'Active' },
            { key: 'last_login_at', header: 'Last Login' },
            { key: 'created_at',    header: 'Created' },
        ]);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="admins-${new Date().toISOString().slice(0,10)}.csv"`);
        res.send(csv);
    } catch (err) { fail(res, err); }
};

// ═══════════════════════════════════════════════════════════════════════
//   Staff — non-login Floor Managers + Other Staff (for incentive/scoring)
// ═══════════════════════════════════════════════════════════════════════
export const listStaff = async (req, res) => {
    try {
        const { page, perPage, limit, offset } = operationalPagination(req.query);
        const { rows, total } = await staffSvc.listStaff({
            q:         req.query.q || '',
            role:      req.query.role || '',
            branch_id: req.query.branch_id || '',
            is_active: req.query.is_active || '',
            limit, offset,
        });
        ok(res, paged(rows, total, { page, perPage }));
    } catch (err) { fail(res, err); }
};

export const createStaff = async (req, res) => {
    try {
        const row = await staffSvc.createStaff(req.body, requestActor(req), changeContext(req, 'POST /api/org/staff'));
        bustAnalyticsCaches();
        ok(res, row);
    } catch (err) {
        if (err.code === '23505') return res.status(409).json({ message: 'A staff member with this employee code already exists.' });
        failOrg(res, err);
    }
};

export const updateStaff = async (req, res) => {
    try {
        const row = await staffSvc.updateStaff(req.params.id, req.body, requestActor(req),
            changeContext(req, 'PUT /api/org/staff/:id'));
        if (!row) return res.status(404).json({ message: 'Staff member not found.' });
        bustAnalyticsCaches();
        ok(res, row);
    } catch (err) {
        if (err.code === '23505') return res.status(409).json({ message: 'A staff member with this employee code already exists.' });
        failOrg(res, err);
    }
};

export const deleteStaff = async (req, res) => {
    try {
        const okDel = await staffSvc.deleteStaff(req.params.id, requestActor(req),
            changeContext(req, 'DELETE /api/org/staff/:id'));
        if (!okDel) return res.status(404).json({ message: 'Staff member not found.' });
        bustAnalyticsCaches();
        ok(res, { ok: true });
    } catch (err) { failDelete(res, err, 'staff member'); }
};

export const bulkStaff = async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ message: 'File required.' });
        const rows = parseSheet(req.file.buffer, req.file.originalname);
        const result = await staffSvc.bulkInsertStaff(rows, requestActor(req),
            changeContext(req, 'POST /api/org/staff/bulk'));
        bustAnalyticsCaches();
        ok(res, { ...result, total: rows.length });
    } catch (err) { failOrg(res, err); }
};

// Owner 1-Oct-2026: every active Other Staff record becomes a Users account
// with the role Other Staff. See staffSvc.moveStaffToUsers.
export const moveStaffToUsers = async (req, res) => {
    try {
        const result = await staffSvc.moveStaffToUsers(requestActor(req),
            changeContext(req, 'POST /api/org/staff/move-to-users'));
        bustAnalyticsCaches();
        ok(res, result);
    } catch (err) { failOrg(res, err); }
};

export const staffTemplate = (_req, res) => {
    // Branch Code maps to an existing showroom (e.g. CHK, MMK). Role is
    // "Floor Manager" or "Other Staff" (blank → Other Staff). Imported ACTIVE.
    const csv =
        `Employee Code,Branch Code,Name,Role\r\n` +
        `FM01,CHK,Amit Verma,Floor Manager\r\n` +
        `OS01,MMK,Sunil Rana,Other Staff\r\n`;
    sendCsv(res, 'staff-template.csv', csv);
};

export const exportStaff = async (_req, res) => {
    try {
        const { rows } = await staffSvc.listStaff({ limit: Number.MAX_SAFE_INTEGER, offset: 0 });
        const csv = rowsToCsv(rows, [
            { key: 'emp_code',    header: 'Employee Code' },
            { key: 'full_name',   header: 'Name' },
            { key: 'role_display',header: 'Role' },
            { key: 'branch_code', header: 'Branch' },
            { key: 'is_active',   header: 'Active' },
            { key: 'created_at',  header: 'Created' },
        ]);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="staff-${new Date().toISOString().slice(0,10)}.csv"`);
        res.send(csv);
    } catch (err) { fail(res, err); }
};

// ═══════════════════════════════════════════════════════════════════════
//   Recent Activity — account creates + logins; who logged in vs who didn't
// ═══════════════════════════════════════════════════════════════════════
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const todayIST = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const validActivityDate = (value) => YMD.test(value || '') && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
export const getActivity = async (req, res) => {
    try {
        const { page, perPage, limit, offset } = operationalPagination(req.query);
        const to = req.query.to || todayIST();
        if (!validActivityDate(to)) throw Object.assign(new Error('Choose a valid end date.'), { status: 400 });
        let from = req.query.from;
        if (!from) {
            const d = new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 30);
            from = d.toISOString().slice(0, 10);
        }
        if (!validActivityDate(from)) throw Object.assign(new Error('Choose a valid start date.'), { status: 400 });
        if (from > to || to > todayIST()) throw Object.assign(new Error('Choose dates in order ending today or earlier in India.'), { status: 400 });
        if (String(req.query.q || '').length > 100) throw Object.assign(new Error('Keep account search within 100 characters.'), { status: 400 });
        const status = req.query.status === 'never' ? 'never' : 'logged_in';
        const r = await userSvc.accountActivity({ status, from, to, q: req.query.q || '', limit, offset });
        ok(res, { ...paged(r.rows, r.total, { page, perPage }), counts: r.counts, range: { from, to } });
    } catch (err) { fail(res, err); }
};

// ═══════════════════════════════════════════════════════════════════════
//   Stock Norms — product × weight-slab × branch target piece counts
// ═══════════════════════════════════════════════════════════════════════
export const listNormProducts = async (req, res) => {
    try {
        const main = req.query.main_category || 'gold-plain';
        const norm_type = req.query.norm_type || 'product';
        /* The viewer bounds the roster: norm totals and today's actuals cover
           only the showrooms this account may see. */
        ok(res, { products: await normSvc.listProducts({ main_category: main, norm_type, user: req.user }) });
    } catch (err) { failNorm(res, err); }
};

export const createNormProduct = async (req, res) => {
    try { ok(res, await normSvc.createProduct(req.body || {}, req.user)); }
    catch (err) {
        if (err.code === '23505') return res.status(409).json({ message: 'A product with this name already exists in this category.' });
        failNorm(res, err);
    }
};

export const bulkCreateNormProducts = async (req, res) => {
    try { ok(res, await normSvc.bulkCreateProducts(req.body || {}, req.user)); }
    catch (err) { failNorm(res, err); }
};

export const listNormProductSuggestions = async (req, res) => {
    try {
        const main = req.query.main_category || 'gold-plain';
        const norm_type = req.query.norm_type || 'product';
        ok(res, await normSvc.listProductSuggestions(main, norm_type));
    } catch (err) { fail(res, err); }
};

export const updateNormProduct = async (req, res) => {
    try {
        const row = await normSvc.updateProduct(req.params.id, req.body || {}, req.user);
        if (!row) return res.status(404).json({ message: 'Product not found.' });
        ok(res, row);
    } catch (err) {
        if (err.code === '23505') return res.status(409).json({ code: 'NORM_PRODUCT_NAME_TAKEN', message: 'A product with this name already exists in this category.' });
        failNorm(res, err);
    }
};

export const deleteNormProduct = async (req, res) => {
    try {
        const okDel = await normSvc.deleteProduct(req.params.id, req.user, normDeleteOptions(req));
        if (!okDel) return res.status(404).json({ message: 'Product not found.' });
        ok(res, { ok: true });
    } catch (err) { failNorm(res, err); }
};

export const getNormGrid = async (req, res) => {
    try {
        /* With the viewer the grid also carries the ordering position per cell
           (capacity, lastModified) and increases awaiting approval, all pruned
           to the viewer's showrooms below (W5-04, OQ-12). */
        const grid = await normSvc.getProductGrid(req.params.id, req.query.date, req.user);
        if (!grid) return res.status(404).json({ message: 'Product not found.' });
        ok(res, filterNormGridToBranchScope(req.user, grid));
    } catch (err) { failNorm(res, err); }
};

export const createNormSlab = async (req, res) => {
    try {
        /* The route's product id wins over any product_id in the body. */
        ok(res, await normSvc.createSlab({
            ...(req.body || {}),
            product_id: Number(req.params.productId),
        }, req.user));
    } catch (err) { failNorm(res, err); }
};

export const updateNormSlab = async (req, res) => {
    try {
        const row = await normSvc.updateSlab(req.params.id, req.body || {}, req.user);
        if (!row) return res.status(404).json({ message: 'Slab not found.' });
        ok(res, row);
    } catch (err) { failNorm(res, err); }
};

export const deleteNormSlab = async (req, res) => {
    try {
        const okDel = await normSvc.deleteSlab(req.params.id, req.user, normDeleteOptions(req));
        if (!okDel) return res.status(404).json({ message: 'Slab not found.' });
        ok(res, { ok: true });
    } catch (err) { failNorm(res, err); }
};

/* GET /norms/slabs/:id/history — fixed-15 pages; branch filtering is in the service. */
export const getNormSlabHistory = async (req, res) => {
    try {
        const { page, perPage, limit, offset } = operationalPagination(req.query);
        const { rows, total } = await normSvc.listSlabHistory(req.params.id, req.user, { limit, offset });
        ok(res, paged(rows, total, { page, perPage }));
    } catch (err) { failNorm(res, err); }
};

/* A branch manager's increases come back as pending proposals (OQ-12);
   decreases in the same save apply at once. */
export const saveNormValues = async (req, res) => {
    try {
        const items = normItems(req.body);
        assertNormBranchScope(req.user, Array.isArray(items) ? items : []);
        ok(res, await normSvc.upsertValues(items ?? [], req.user, { reason: normReason(req.body) }));
    } catch (err) { failNorm(res, err); }
};

/* PUT /norms/products/:productId/slab-layout — the complete slab layout in one
   gated transaction; 409 NORM_SLAB_REMAP_REQUIRED carries the commitment
   remap preview, confirmed by sending remap.expected_fingerprint. */
export const saveNormSlabLayout = async (req, res) => {
    try {
        const body = req.body || {};
        ok(res, await normSvc.saveSlabLayout(req.params.productId, {
            slabs: body.slabs, reason: body.reason, confirm_value_count: body.confirm_value_count, remap: body.remap,
        }, req.user));
    } catch (err) { failNorm(res, err); }
};

/* ─── Norm increase proposals (owner decision OQ-12) ─────────────────
   GET is branch-filtered in the service with fixed-15 pages; approve needs an
   admin or inventory account; reject is the same, or the proposing account
   withdrawing its own proposal. Both need a reason. */
export const listNormProposals = async (req, res) => {
    try {
        const { page, perPage, limit, offset } = operationalPagination(req.query);
        const { rows, total, counts } = await normSvc.listNormProposals(req.user, {
            status: req.query.status || 'pending',
            branch_id: req.query.branch_id,
            product_id: req.query.product_id,
            main_category: req.query.main_category,
            limit, offset,
        });
        ok(res, { ...paged(rows, total, { page, perPage }), counts });
    } catch (err) { failNorm(res, err); }
};

export const approveNormProposal = async (req, res) => {
    try { ok(res, await normSvc.approveNormProposal(req.params.id, req.user, { reason: req.body?.reason })); }
    catch (err) { failNorm(res, err); }
};

export const rejectNormProposal = async (req, res) => {
    try { ok(res, await normSvc.rejectNormProposal(req.params.id, req.user, { reason: req.body?.reason })); }
    catch (err) { failNorm(res, err); }
};

// ─── Category-level norms (weight/carat per product × branch) ─────────
export const getCategoryNormGrid = async (req, res) => {
    try {
        const grid = await normSvc.getCategoryGrid(req.params.main, req.query.date, req.query.norm_type, req.user);
        ok(res, filterNormGridToBranchScope(req.user, grid));
    } catch (err) { fail(res, err); }
};

// ─── MFG-Type norms nested under a product ───────────────────────────
export const getMfgTypeGrid = async (req, res) => {
    try {
        const grid = await normSvc.getMfgTypeGrid(req.params.productId, req.query.date, req.user);
        if (!grid) return res.status(404).json({ message: 'Product not found.' });
        ok(res, filterNormGridToBranchScope(req.user, grid));
    } catch (err) { failNorm(res, err); }
};

export const listMfgTypeSuggestions = async (req, res) => {
    try { ok(res, await normSvc.listMfgTypeSuggestions(req.params.productId)); }
    catch (err) { fail(res, err); }
};

export const saveMfgValues = async (req, res) => {
    try {
        const items = Array.isArray(req.body) ? req.body : req.body?.values;
        if (!Array.isArray(items)) return res.status(422).json({ code: 'MFG_INVALID_CELLS', message: 'MFG values must be an array of edited cells.' });
        assertNormBranchScope(req.user, items || []);
        ok(res, await normSvc.saveMfgValues(items || [], req.user, { reason: normReason(req.body) }));
    } catch (err) {
        if (String(err.code || '').startsWith('MFG_') && [403,409,422,428].includes(err.status)) {
            return res.status(err.status).json({ message: err.message, code: err.code,
                ...(err.code === 'MFG_NORM_CONFLICT' ? { current: err.current } : {}) });
        }
        failNorm(res, err);
    }
};

export const saveCategoryNormValues = async (req, res) => {
    try {
        const items = normItems(req.body);
        assertNormBranchScope(req.user, Array.isArray(items) ? items : []);
        ok(res, await normSvc.saveCategoryValues(items ?? [], req.user, { reason: normReason(req.body) }));
    } catch (err) { failNorm(res, err); }
};
