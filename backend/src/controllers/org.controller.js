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

const reLinkStock = () => relinkStockHelpers().catch((e) =>
    console.warn('[stock relink] failed:', e.message));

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

const ADMIN_BRANCH_SCOPE_ROLES = new Set(['super_admin', 'admin']);

const branchScopeSet = (user) => {
    if (ADMIN_BRANCH_SCOPE_ROLES.has(user?.role)) return null;
    return new Set([
        ...(Array.isArray(user?.branch_ids) ? user.branch_ids : []),
        ...(user?.branch_id ? [user.branch_id] : []),
    ].map(Number).filter(Boolean));
};

const forbidden = (message) => Object.assign(new Error(message), { status: 403 });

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

const sumNestedNumbers = (map = {}) => {
    const byOuter = {};
    const byBranch = {};
    let grand = 0;
    for (const [outerId, branchMap] of Object.entries(map || {})) {
        for (const [branchId, value] of Object.entries(branchMap || {})) {
            const n = Number(value) || 0;
            byOuter[outerId] = (byOuter[outerId] || 0) + n;
            byBranch[branchId] = (byBranch[branchId] || 0) + n;
            grand += n;
        }
    }
    return { byBranch, bySlab: byOuter, grand };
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
    if (grid.productVals) out.productVals = pruneNestedBranchMap(grid.productVals, allowed);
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

    if (out.actualsTotals && out.actuals) out.actualsTotals = sumNestedNumbers(out.actuals);
    if (out.actualMetricTotals && out.actualMetrics) out.actualMetricTotals = sumNestedMetrics(out.actualMetrics, ['pcs', 'netWeight', 'carat']);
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
            pool.query(`SELECT COUNT(*)::int AS c FROM branches`),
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
    return e;
};

export const createBranch = async (req, res) => {
    try {
        const errors = validateBranch(req.body);
        if (errors.length) return res.status(422).json({ message: errors.join(' '), errors });
        const r = await branchSvc.createBranch(req.body);
        /* AWAITED, and across every pipeline — not the old unawaited
           stock-only reLinkStock(). A showroom is often registered AFTER
           its first data has already arrived; those rows sat with
           _branch_id NULL and nothing ever re-resolved them. Awaiting also
           lets the response tell the user what was picked up. */
        const relink = await relinkBranch(r?.code || req.body?.code)
            .catch((e) => { console.warn('[org] relink after create failed:', e.message); return null; });
        invalidateRoster();
        ok(res, { ...r, relink });
    } catch (err) {
        if (err.code === '23505') return res.status(409).json({ message: 'A branch with this Showroom Code already exists.' });
        fail(res, err);
    }
};

export const updateBranch = async (req, res) => {
    try {
        const errors = validateBranch(req.body);
        if (errors.length) return res.status(422).json({ message: errors.join(' '), errors });
        const row = await branchSvc.updateBranch(req.params.id, req.body);
        if (!row) return res.status(404).json({ message: 'Branch not found.' });
        const relink = await relinkBranch(row?.code || req.body?.code)
            .catch((e) => { console.warn('[org] relink after update failed:', e.message); return null; });
        invalidateRoster();
        ok(res, { ...row, relink });
    } catch (err) {
        if (err.code === '23505') return res.status(409).json({ message: 'A branch with this Showroom Code already exists.' });
        fail(res, err);
    }
};

export const deleteBranch = async (req, res) => {
    try {
        const okDel = await branchSvc.deleteBranch(req.params.id);
        if (!okDel) return res.status(404).json({ message: 'Branch not found.' });
        reLinkStock();
        invalidateRoster();
        ok(res, { ok: true });
    } catch (err) {
        /* A branch that still owns real records is a REFUSAL, not a server
           fault -- but fail() sanitises every 500 down to "unexpected error"
           in production, so the admin was told nothing about what was holding
           it. Name the table instead; this route is admin-guarded. */
        if (err.code === '23503') {
            return res.status(409).json({
                message: `This branch still has linked records${err.table ? ` in "${err.table}"` : ''}, so it cannot be deleted. Remove or reassign those first, or set the branch inactive instead.`,
            });
        }
        fail(res, err);
    }
};

export const bulkBranches = async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ message: 'File required.' });
        const rows = parseSheet(req.file.buffer, req.file.originalname);
        const result = await branchSvc.bulkUpsertBranches(rows);
        /* Bulk upload is the other way branches get created, so it needs
           the same full relink — not stock alone. */
        const relink = await relinkAllBranches()
            .catch((e) => { console.warn('[org] relink after bulk failed:', e.message); return null; });
        invalidateRoster();
        ok(res, { ...result, total: rows.length, relink });
    } catch (err) { fail(res, err); }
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
        const r = await categorySvc.createCategory(req.body);
        reLinkStock();           // relink stock rows whose CATEGORY matches the new category_name
        ok(res, r);
    } catch (err) {
        if (err.code === '23505') return res.status(409).json({ message: 'This category already exists in the selected main category.' });
        fail(res, err);
    }
};

export const updateCategory = async (req, res) => {
    try {
        const row = await categorySvc.updateCategory(req.params.id, req.body);
        if (!row) return res.status(404).json({ message: 'Category not found.' });
        reLinkStock();
        ok(res, row);
    } catch (err) {
        if (err.code === '23505') return res.status(409).json({ message: 'This category already exists.' });
        fail(res, err);
    }
};

export const deleteCategory = async (req, res) => {
    try {
        const okDel = await categorySvc.deleteCategory(req.params.id);
        if (!okDel) return res.status(404).json({ message: 'Category not found.' });
        reLinkStock();
        ok(res, { ok: true });
    } catch (err) { fail(res, err); }
};

export const bulkCategories = async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ message: 'File required.' });
        const rows = parseSheet(req.file.buffer, req.file.originalname);
        const result = await categorySvc.bulkUpsertCategories(rows);
        reLinkStock();
        ok(res, { ...result, total: rows.length });
    } catch (err) { fail(res, err); }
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
export const listUsers = async (req, res) => {
    try {
        const { page, perPage, limit, offset } = operationalPagination(req.query);
        // Only Super Admin may opt-in to see other admins / super_admins.
        const include_admins =
            req.query.include_admins === '1' && req.user.role === 'super_admin';
        const { rows, total } = await userSvc.listUsers({
            q:         req.query.q || '',
            role:      req.query.role || '',
            branch_id: req.query.branch_id || '',
            is_active: req.query.is_active || '',
            include_admins,
            limit, offset,
        });
        ok(res, paged(rows, total, { page, perPage }));
    } catch (err) { fail(res, err); }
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
        ok(res, await userSvc.createUser(req.body));
    } catch (err) {
        if (err.code === '23505') return res.status(409).json({ message: 'A user with this email or emp code already exists.' });
        fail(res, err);
    }
};

export const updateUser = async (req, res) => {
    try {
        const acct = req.params.accountType;
        if (acct !== 'admin' && acct !== 'employee')
            return res.status(400).json({ message: 'Invalid account type.' });
        if (!guardSuperAdminMutation(req, res, req.body)) return;
        const row = await userSvc.updateUser(acct, req.params.id, req.body);
        if (!row) return res.status(404).json({ message: 'User not found.' });
        ok(res, row);
    } catch (err) {
        if (err.code === '23505') return res.status(409).json({ message: 'A user with this email or emp code already exists.' });
        fail(res, err);
    }
};

export const deleteUser = async (req, res) => {
    try {
        const acct = req.params.accountType;
        if (acct !== 'admin' && acct !== 'employee')
            return res.status(400).json({ message: 'Invalid account type.' });
        const okDel = await userSvc.deleteUser(acct, req.params.id);
        if (!okDel) return res.status(404).json({ message: 'User not found.' });
        ok(res, { ok: true });
    } catch (err) { fail(res, err); }
};

export const bulkUsers = async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ message: 'File required.' });
        const rows = parseSheet(req.file.buffer, req.file.originalname);
        const result = await userSvc.bulkInsertUsers(rows);
        ok(res, { ...result, total: rows.length });
    } catch (err) { fail(res, err); }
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
        ok(res, await userSvc.createAdmin(req.body));
    } catch (err) {
        if (err.code === '23505') return res.status(409).json({ message: 'An account with this email already exists.' });
        fail(res, err);
    }
};

export const updateAdmin = async (req, res) => {
    try {
        const row = await userSvc.updateAdmin(req.user, req.params.id, req.body);
        if (!row) return res.status(404).json({ message: 'Admin not found.' });
        ok(res, row);
    } catch (err) {
        if (err.code === '23505') return res.status(409).json({ message: 'An account with this email already exists.' });
        fail(res, err);
    }
};

export const deleteAdmin = async (req, res) => {
    try {
        const done = await userSvc.deleteAdmin(req.user, req.params.id);
        if (!done) return res.status(404).json({ message: 'Admin not found.' });
        ok(res, { ok: true });
    } catch (err) { fail(res, err); }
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
        ok(res, await staffSvc.createStaff(req.body));
    } catch (err) {
        if (err.code === '23505') return res.status(409).json({ message: 'A staff member with this employee code already exists.' });
        fail(res, err);
    }
};

export const updateStaff = async (req, res) => {
    try {
        const row = await staffSvc.updateStaff(req.params.id, req.body);
        if (!row) return res.status(404).json({ message: 'Staff member not found.' });
        ok(res, row);
    } catch (err) {
        if (err.code === '23505') return res.status(409).json({ message: 'A staff member with this employee code already exists.' });
        fail(res, err);
    }
};

export const deleteStaff = async (req, res) => {
    try {
        const okDel = await staffSvc.deleteStaff(req.params.id);
        if (!okDel) return res.status(404).json({ message: 'Staff member not found.' });
        ok(res, { ok: true });
    } catch (err) { fail(res, err); }
};

export const bulkStaff = async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ message: 'File required.' });
        const rows = parseSheet(req.file.buffer, req.file.originalname);
        const result = await staffSvc.bulkInsertStaff(rows);
        ok(res, { ...result, total: rows.length });
    } catch (err) { fail(res, err); }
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
export const getActivity = async (req, res) => {
    try {
        const { page, perPage, limit, offset } = operationalPagination(req.query);
        const to = YMD.test(req.query.to || '') ? req.query.to : todayIST();
        let from = req.query.from;
        if (!YMD.test(from || '')) {
            const d = new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 30);
            from = d.toISOString().slice(0, 10);
        }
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
        ok(res, { products: await normSvc.listProducts({ main_category: main, norm_type }) });
    } catch (err) { fail(res, err); }
};

export const createNormProduct = async (req, res) => {
    try { ok(res, await normSvc.createProduct(req.body)); }
    catch (err) {
        if (err.code === '23505') return res.status(409).json({ message: 'A product with this name already exists in this category.' });
        fail(res, err);
    }
};

export const bulkCreateNormProducts = async (req, res) => {
    try { ok(res, await normSvc.bulkCreateProducts(req.body)); }
    catch (err) { fail(res, err); }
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
        const row = await normSvc.updateProduct(req.params.id, req.body);
        if (!row) return res.status(404).json({ message: 'Product not found.' });
        ok(res, row);
    } catch (err) { fail(res, err); }
};

export const deleteNormProduct = async (req, res) => {
    try {
        const okDel = await normSvc.deleteProduct(req.params.id);
        if (!okDel) return res.status(404).json({ message: 'Product not found.' });
        ok(res, { ok: true });
    } catch (err) { fail(res, err); }
};

export const getNormGrid = async (req, res) => {
    try {
        const grid = await normSvc.getProductGrid(req.params.id, req.query.date);
        if (!grid) return res.status(404).json({ message: 'Product not found.' });
        ok(res, filterNormGridToBranchScope(req.user, grid));
    } catch (err) { fail(res, err); }
};

export const createNormSlab = async (req, res) => {
    try {
        ok(res, await normSvc.createSlab({
            product_id: Number(req.params.productId),
            ...req.body,
        }));
    } catch (err) { fail(res, err); }
};

export const updateNormSlab = async (req, res) => {
    try {
        const row = await normSvc.updateSlab(req.params.id, req.body);
        if (!row) return res.status(404).json({ message: 'Slab not found.' });
        ok(res, row);
    } catch (err) { fail(res, err); }
};

export const deleteNormSlab = async (req, res) => {
    try {
        const okDel = await normSvc.deleteSlab(req.params.id);
        if (!okDel) return res.status(404).json({ message: 'Slab not found.' });
        ok(res, { ok: true });
    } catch (err) { fail(res, err); }
};

export const saveNormValues = async (req, res) => {
    try {
        const items = Array.isArray(req.body) ? req.body : req.body?.values;
        assertNormBranchScope(req.user, items || []);
        const r = await normSvc.upsertValues(items || []);
        ok(res, r);
    } catch (err) { fail(res, err); }
};

// ─── Category-level norms (weight/carat per product × branch) ─────────
export const getCategoryNormGrid = async (req, res) => {
    try {
        const grid = await normSvc.getCategoryGrid(req.params.main, req.query.date, req.query.norm_type);
        ok(res, filterNormGridToBranchScope(req.user, grid));
    } catch (err) { fail(res, err); }
};

// ─── MFG-Type norms nested under a product ───────────────────────────
export const getMfgTypeGrid = async (req, res) => {
    try {
        const grid = await normSvc.getMfgTypeGrid(req.params.productId, req.query.date);
        if (!grid) return res.status(404).json({ message: 'Product not found.' });
        ok(res, filterNormGridToBranchScope(req.user, grid));
    } catch (err) { fail(res, err); }
};

export const listMfgTypeSuggestions = async (req, res) => {
    try { ok(res, await normSvc.listMfgTypeSuggestions(req.params.productId)); }
    catch (err) { fail(res, err); }
};

export const saveMfgValues = async (req, res) => {
    try {
        const items = Array.isArray(req.body) ? req.body : req.body?.values;
        assertNormBranchScope(req.user, items || []);
        ok(res, await normSvc.saveMfgValues(items || []));
    } catch (err) { fail(res, err); }
};

export const saveCategoryNormValues = async (req, res) => {
    try {
        const items = Array.isArray(req.body) ? req.body : req.body?.values;
        assertNormBranchScope(req.user, items || []);
        const r = await normSvc.saveCategoryValues(items || []);
        ok(res, r);
    } catch (err) { fail(res, err); }
};
