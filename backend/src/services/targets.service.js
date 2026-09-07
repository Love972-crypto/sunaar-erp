/* ───────────────────────────────────────────────────────────────────────
   Target vs Achievement — service (Phase 1)

   Design + locked decisions: /docs/target-vs-achievement.md

   Three layers, kept separate:
     · TARGETS      — targets.store_targets / rso_salary / rso_targets
     · ACHIEVEMENT  — computed live from sales.transactions
     · INCENTIVE    — Phase 2 (not here)

   A "Monthly Scheme" (targets.schemes) is the per-month container. Admin
   copies last month → tweaks → Locks. Everything reads the scheme for the
   chosen month.

   Heads = Sale / Diamond / Antique / Kitty. Diamond+Antique+Sale come from
   sales.transactions; Kitty achievement is pending its data source (owner
   to provide) — its TARGETS can still be entered now.

   Currency = FINALSALEPRICEWITHTAX. Returns already carry a NEGATIVE
   finalsalepricewithtax, so a plain SUM(finalsalepricewithtax) nets them out
   — exactly how salesInsights computes value (do NOT multiply by qty, that
   would flip returns back to positive and overstate the total).
   Branch scope: super_admin/admin → all; others → user.branch_ids.
   ─────────────────────────────────────────────────────────────────── */

import * as XLSX from 'xlsx';
import { pool } from '../config/db.js';
import { parseRso, rsoKeyOf, empCodeKey as keyFromEmpCode } from '../utils/rso.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import * as crmDataFill from './crmDataFill.service.js';   // Phase-3 scoring: Data Fill Rate source

/* ─── role / scope helpers ─────────────────────────────────────────── */
const ADMIN_ROLES = ['super_admin', 'admin'];
const SET_ROLES   = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager'];

export const canSet     = (u) => SET_ROLES.includes(u?.role);
const seesAllBranches   = (u) => ADMIN_ROLES.includes(u?.role);

/** null → all branches; [] → none; [ids] → those branches. */
const allowedBranchIds = (user) => {
    if (seesAllBranches(user)) return null;
    return Array.isArray(user?.branch_ids) ? user.branch_ids.map(Number).filter(Boolean) : [];
};

/* ─── month / rso helpers ──────────────────────────────────────────── */
/** Accept 'YYYY-MM' or 'YYYY-MM-DD' → first-of-month 'YYYY-MM-01'. */
export const normMonth = (m) => {
    const mm = String(m || '').trim().match(/^(\d{4})-(\d{2})/);
    if (!mm) throw Object.assign(new Error('Invalid month (expected YYYY-MM).'), { status: 400 });
    return `${mm[1]}-${mm[2]}-01`;
};

/* RSO identity helpers (parseRso / rsoKeyOf / keyFromEmpCode) are the shared
   canonical parser — see ../utils/rso.js. ONE rule across every page. */

/** Non-RSO/system names to drop from RSO data-quality alerts (e.g. 'ADMIN'). */
const EXCLUDED_RSO_NAMES = new Set(['ADMIN']);
const isExcludedRso = (name) => EXCLUDED_RSO_NAMES.has(String(name || '').trim().toUpperCase());

/** Chunked multi-row INSERT … ON CONFLICT — one round-trip per ~500 rows
 *  instead of one per row (imports of many RSOs were slow over the remote DB).
 *  `rows` is an array of value-arrays matching `cols`. */
const bulkUpsert = async (client, { table, cols, rows, conflict, update }) => {
    const CHUNK = 500;
    for (let i = 0; i < rows.length; i += CHUNK) {
        const slice = rows.slice(i, i + CHUNK);
        const params = [];
        const places = slice.map((row) => {
            const base = params.length;
            params.push(...row);
            return `(${cols.map((_, c) => `$${base + c + 1}`).join(',')})`;
        });
        await client.query(
            `INSERT INTO ${table} (${cols.join(', ')}) VALUES ${places.join(', ')}
             ON CONFLICT (${conflict}) DO UPDATE SET ${update}`,
            params,
        );
    }
};

/* ═══════════════════════════════════════════════════════════════════════
   SCHEMES
   ═══════════════════════════════════════════════════════════════════════ */

export const listSchemes = async () => {
    const { rows } = await pool.query(
        `SELECT id, period_month, title, status, copied_from, locked_at, locked_by, created_at
           FROM targets.schemes ORDER BY period_month DESC`,
    );
    return rows;
};

export const getScheme = async (month) => {
    const { rows } = await pool.query(
        `SELECT * FROM targets.schemes WHERE period_month = $1`, [normMonth(month)],
    );
    return rows[0] || null;
};

/** Create the scheme for a month if absent; returns the (existing or new) row. */
export const ensureScheme = async (month, user) => {
    const pm = normMonth(month);
    const existing = await getScheme(pm);
    if (existing) return existing;
    const { rows } = await pool.query(
        `INSERT INTO targets.schemes (period_month, created_by)
              VALUES ($1, $2)
         ON CONFLICT (period_month) DO UPDATE SET updated_at = NOW()
           RETURNING *`,
        [pm, user?.full_name || user?.email || 'system'],
    );
    return rows[0];
};

/* Self-seed the head config so the feature works even if the migration that
   adds a new head (e.g. 'collection') hasn't been re-run. Idempotent. */
const ensureHeads = async () => {
    await pool.query(
        `INSERT INTO targets.heads (slug, label, source, category_filter, value_basis, sort_order) VALUES
            ('sale',       'Sale',           'sales_transactions', NULL,                                            'net_sale',   1),
            ('diamond',    'Diamond',        'sales_transactions', '{"_main_category":"diamond-jewellery"}'::jsonb, 'net_sale',   2),
            ('antique',    'Antique / PJWS', 'sales_transactions', '{"_main_category":"pjws"}'::jsonb,              'net_sale',   3),
            ('kitty',      'Kitty',          'external',           NULL,                                            'collection', 4),
            ('collection', 'Collection',     'external',           NULL,                                            'collection', 5)
         ON CONFLICT (slug) DO UPDATE
            SET label = EXCLUDED.label, source = EXCLUDED.source,
                category_filter = EXCLUDED.category_filter, value_basis = EXCLUDED.value_basis,
                sort_order = EXCLUDED.sort_order`,
    );
};

/* Locked months are read-only for everyone EXCEPT super_admin/admin, who
   may amend submitted targets directly (owner request). */
const assertEditable = (scheme, user) => {
    if (scheme?.status === 'locked' && !ADMIN_ROLES.includes(user?.role))
        throw Object.assign(new Error('This month is locked. An admin can amend it, or unlock it first.'), { status: 409 });
};

export const setLock = async (month, locked, user) => {
    const pm = normMonth(month);
    const { rows } = await pool.query(
        `UPDATE targets.schemes
            SET status = $2,
                locked_at = CASE WHEN $2 = 'locked' THEN NOW() ELSE NULL END,
                locked_by = CASE WHEN $2 = 'locked' THEN $3 ELSE NULL END,
                updated_at = NOW()
          WHERE period_month = $1
        RETURNING *`,
        [pm, locked ? 'locked' : 'draft', user?.full_name || user?.email || 'admin'],
    );
    if (!rows[0]) throw Object.assign(new Error('Scheme not found for that month.'), { status: 404 });
    return rows[0];
};

/* ═══════════════════════════════════════════════════════════════════════
   STORE TARGETS
   ═══════════════════════════════════════════════════════════════════════ */

export const getStoreTargets = async ({ month, user, scheme: schemeArg }) => {
    const scheme = schemeArg !== undefined ? schemeArg : await getScheme(month);
    if (!scheme) return { scheme: null, rows: [] };
    const allow = allowedBranchIds(user);
    const params = [scheme.id];
    let scopeSql = '';
    if (allow !== null) {
        if (!allow.length) return { scheme, rows: [] };
        params.push(allow);
        scopeSql = `AND st.branch_id = ANY($2::int[])`;
    }
    const { rows } = await pool.query(
        `SELECT st.id, st.branch_id, b.code AS branch_code, b.name AS branch_name,
                st.head_slug, st.tier, st.method, st.param, st.resolved_value, st.note
           FROM targets.store_targets st
           JOIN core.branches b ON b.id = st.branch_id
          WHERE st.scheme_id = $1 ${scopeSql}
          ORDER BY b.code, st.head_slug, st.tier`,
        params,
    );
    return { scheme, rows };
};

/** Recompute resolved_value for every store row of a branch within a scheme.
 *  absolute → param; ratio_of_total_sale → param% × that branch's sale target. */
const recomputeStoreResolved = async (client, schemeId, branchId) => {
    const saleRow = await client.query(
        `SELECT resolved_value FROM targets.store_targets
          WHERE scheme_id = $1 AND branch_id = $2 AND head_slug = 'sale'`,
        [schemeId, branchId],
    );
    const saleTarget = Number(saleRow.rows[0]?.resolved_value || 0);
    await client.query(
        `UPDATE targets.store_targets
            SET resolved_value = CASE
                    WHEN method = 'ratio_of_total_sale' THEN ROUND($3 * param / 100.0, 2)
                    ELSE param
                END,
                updated_at = NOW()
          WHERE scheme_id = $1 AND branch_id = $2`,
        [schemeId, branchId, saleTarget],
    );
};

/** Replace store targets. rows: [{branch_id, head_slug, method, param, note}]
 *  A head may appear MULTIPLE times (tiers, e.g. diamond 9/10/12.5%).
 *  Strategy: full-replace every branch present in the payload, so adds,
 *  edits AND removals all take effect. Sale is forced to ₹ (absolute). */
export const saveStoreTargets = async ({ month, rows, user }) => {
    if (!Array.isArray(rows)) throw Object.assign(new Error('rows[] required.'), { status: 400 });
    const scheme = await ensureScheme(month, user);
    assertEditable(scheme, user);
    await ensureHeads();

    const allow = allowedBranchIds(user);
    const isAllowed = (bid) => allow === null || allow.includes(Number(bid));

    const touched = [...new Set(rows.map((r) => Number(r.branch_id)).filter((b) => b && isAllowed(b)))];

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        // wipe the touched branches, then re-insert their rows with tier numbers
        for (const bid of touched) {
            await client.query(
                `DELETE FROM targets.store_targets WHERE scheme_id = $1 AND branch_id = $2`,
                [scheme.id, bid],
            );
        }
        const tierCounter = new Map();   // "branch|head" → next tier
        for (const r of rows) {
            const branchId = Number(r.branch_id);
            if (!branchId || !isAllowed(branchId)) continue;
            const head = String(r.head_slug || '').trim();
            if (!head) continue;
            const param = Number(r.param) || 0;
            // sale is always ₹ (it's the base for the % heads)
            const method = head === 'sale' ? 'absolute'
                         : (r.method === 'ratio_of_total_sale' ? 'ratio_of_total_sale' : 'absolute');
            const tkey = `${branchId}|${head}`;
            const tier = (tierCounter.get(tkey) || 0) + 1;
            tierCounter.set(tkey, tier);
            await client.query(
                `INSERT INTO targets.store_targets
                       (scheme_id, branch_id, head_slug, tier, method, param, resolved_value, note)
                 VALUES ($1, $2, $3, $4, $5, $6, $6, $7)`,
                [scheme.id, branchId, head, tier, method, param, r.note || null],
            );
        }
        for (const bid of touched) await recomputeStoreResolved(client, scheme.id, bid);
        await client.query('COMMIT');
    } catch (e) {
        await client.query('ROLLBACK');
        throw e;
    } finally {
        client.release();
    }
    return getStoreTargets({ month, user });
};

/* ═══════════════════════════════════════════════════════════════════════
   RSO SALARY + TARGETS
   ═══════════════════════════════════════════════════════════════════════ */

/* Live maps for emp-code → RSO employee (role 'user') and branch id → branch.
   Branch is resolved LIVE from hr.employees so that importing a target by emp
   code first, then creating the user later, auto-fills the branch. */
let _branchMapsCache = null;
let _branchMapsAt = 0;
const BRANCH_MAPS_TTL_MS = 60 * 1000;   // employees/branches change rarely; 60s still feels live
const liveBranchMaps = async () => {
    if (_branchMapsCache && Date.now() - _branchMapsAt < BRANCH_MAPS_TTL_MS) return _branchMapsCache;
    const [emps, br] = await Promise.all([
        pool.query(`SELECT emp_code, full_name, branch_id FROM hr.employees WHERE is_active AND role = 'user'`),
        pool.query(`SELECT id, code, name FROM core.branches`),
    ]);
    const empByKey = new Map();
    for (const e of emps.rows) { const k = keyFromEmpCode(e.emp_code); if (k) empByKey.set(k, e); }
    const branchById = new Map(br.rows.map((b) => [b.id, b]));
    _branchMapsCache = { empByKey, branchById }; _branchMapsAt = Date.now();
    return _branchMapsCache;
};

/** Saved RSO salaries + targets for the month (for the dashboard). Branch is
 *  resolved LIVE from the employee record (emp code); non-admins are scoped
 *  by that resolved branch. */
export const getRsoSaved = async ({ month, user, scheme: schemeArg }) => {
    const scheme = schemeArg !== undefined ? schemeArg : await getScheme(month);
    if (!scheme) return { scheme: null, salaries: [], targets: [] };
    const allow = allowedBranchIds(user);
    if (allow !== null && !allow.length) return { scheme, salaries: [], targets: [] };

    const [{ empByKey, branchById }, sal, tgt] = await Promise.all([
        liveBranchMaps(),
        pool.query(`SELECT rso_key, rso_name, emp_code, salary, branch_id FROM targets.rso_salary WHERE scheme_id = $1`, [scheme.id]),
        pool.query(`SELECT rso_key, head_slug, method, multiple, param, resolved_value FROM targets.rso_targets WHERE scheme_id = $1`, [scheme.id]),
    ]);

    const salaries = [];
    for (const r of sal.rows) {
        const emp = empByKey.get(r.rso_key);
        const branchId = emp?.branch_id ?? r.branch_id ?? null;          // scoping branch (assigned ?? import)
        if (allow !== null && (branchId == null || !allow.includes(Number(branchId)))) continue;
        // DISPLAY showroom = only the created user's assigned branch (Org→Users); "—" otherwise
        const dispBr = emp?.branch_id != null ? branchById.get(Number(emp.branch_id)) : null;
        salaries.push({ branch_id: branchId, branch_code: dispBr?.code ?? null, branch_name: dispBr?.name ?? null,
            user_exists: !!emp,
            rso_key: r.rso_key, rso_name: emp?.full_name ?? r.rso_name, emp_code: r.emp_code, salary: r.salary });
    }
    const kept = new Set(salaries.map((s) => s.rso_key));
    return { scheme, salaries, targets: tgt.rows.filter((t) => kept.has(t.rso_key)) };
};

/** RSO grid for the Set-RSO page — driven by hr.employees (the created
 *  users), branch taken from the employee record, paginated. Saved salary +
 *  multiples (if any) are merged in. Employees without an emp code are
 *  flagged (no_emp_code) so the page can alert. */
export const getRsoGrid = async ({ month, user, page = 1, perPage = PAGINATION_PAGE_SIZE, q = '' }) => {
    const scheme = await getScheme(month);
    const allow = allowedBranchIds(user);
    if (allow !== null && !allow.length) return { scheme, rows: [], page: 1, perPage, total: 0 };

    const { empByKey, branchById } = await liveBranchMaps();

    /* saved salary + targets (imported by emp code; may have no user yet) */
    const salByKey = new Map();
    const tgtMap = new Map();
    if (scheme) {
        const sal = await pool.query(
            `SELECT rso_key, rso_name, emp_code, salary, branch_id FROM targets.rso_salary WHERE scheme_id = $1`, [scheme.id]);
        for (const r of sal.rows) salByKey.set(r.rso_key, r);
        const tgt = await pool.query(
            `SELECT rso_key, head_slug, method, multiple, param FROM targets.rso_targets WHERE scheme_id = $1`, [scheme.id]);
        for (const r of tgt.rows) tgtMap.set(`${r.rso_key}|${r.head_slug}`, r);
    }

    /* grid = union of RSO employees (role user) + imported-target emp codes */
    const keys = new Set([...empByKey.keys(), ...salByKey.keys()]);
    const all = [];
    for (const key of keys) {
        const emp = empByKey.get(key);
        const sal = salByKey.get(key);
        const branchId = emp?.branch_id ?? sal?.branch_id ?? null;        // used for branch scoping
        if (allow !== null && (branchId == null || !allow.includes(Number(branchId)))) continue;
        // DISPLAY showroom ONLY when a user account exists with a branch (Org→Users);
        // imported-only rows (user not added) show "—" until the user is created.
        const br = emp?.branch_id != null ? branchById.get(Number(emp.branch_id)) : null;
        const heads = {};
        for (const slug of ['sale', 'diamond', 'antique', 'kitty', 'collection']) {
            const t = tgtMap.get(`${key}|${slug}`);
            heads[slug] = t ? { method: t.method, multiple: t.multiple, param: t.param } : {};
        }
        all.push({
            emp_code: emp?.emp_code ?? sal?.emp_code ?? key.replace(/^E:/, ''),
            rso_key: key, no_emp_code: false, user_exists: !!emp,
            rso_name: emp?.full_name ?? sal?.rso_name ?? '',
            branch_id: branchId, branch_code: br?.code ?? null, branch_name: br?.name ?? null,
            salary: sal?.salary ?? '',
            heads,
        });
    }
    all.sort((a, b) => String(a.rso_name || a.emp_code).localeCompare(String(b.rso_name || b.emp_code)));

    const needle = String(q || '').trim().toLowerCase();
    const filtered = needle
        ? all.filter((r) => `${r.rso_name || ''} ${r.emp_code || ''} ${r.branch_code || ''}`.toLowerCase().includes(needle))
        : all;

    const p  = Math.max(1, Number(page) || 1);
    const pp = Math.max(1, Math.min(200, Number(perPage) || PAGINATION_PAGE_SIZE));
    return { scheme, total: filtered.length, page: p, perPage: pp,
             rows: filtered.slice((p - 1) * pp, (p - 1) * pp + pp) };
};

/** Save RSO salary + per-head multiples. IDENTITY = emp_code.
 *  rows: [{emp_code, rso_name, branch_id, salary, heads:[{head_slug,method,multiple,param}]}] */
export const saveRsoTargets = async ({ month, rows, user }) => {
    if (!Array.isArray(rows)) throw Object.assign(new Error('rows[] required.'), { status: 400 });
    const scheme = await ensureScheme(month, user);
    assertEditable(scheme, user);
    await ensureHeads();
    const allow = allowedBranchIds(user);
    const { empByKey } = await liveBranchMaps();

    /* Build de-duped value sets in JS, then bulk-upsert (fast over remote DB). */
    const salByKey = new Map();              // rso_key → [scheme, branch, key, name, emp, salary]
    const tgtByKeyHead = new Map();          // "key|head" → [scheme, key, head, method, mult, param, resolved]
    for (const r of rows) {
        const key = keyFromEmpCode(r.emp_code);
        if (!key) continue;                                        // no emp code → cannot track, skip
        const branchId = (r.branch_id != null ? Number(r.branch_id) : null) ?? empByKey.get(key)?.branch_id ?? null;
        if (allow !== null && (branchId == null || !allow.includes(Number(branchId)))) continue;   // out-of-scope
        const salary = Number(r.salary) || 0;
        salByKey.set(key, [scheme.id, branchId, key, r.rso_name || key, r.emp_code ?? null, salary]);
        for (const h of (r.heads || [])) {
            const head = String(h.head_slug || '').trim();
            if (!head) continue;
            const method   = h.method === 'absolute' ? 'absolute' : 'salary_multiple';
            const multiple = h.multiple == null ? null : Number(h.multiple);
            const param    = h.param == null ? null : Number(h.param);
            const resolved = method === 'absolute' ? (param || 0) : Math.round((salary * (multiple || 0)) * 100) / 100;
            tgtByKeyHead.set(`${key}|${head}`, [scheme.id, key, head, method, multiple, param, resolved]);
        }
    }
    if (!salByKey.size) return { ok: true, saved: 0 };

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await bulkUpsert(client, {
            table: 'targets.rso_salary',
            cols: ['scheme_id', 'branch_id', 'rso_key', 'rso_name', 'emp_code', 'salary'],
            rows: [...salByKey.values()],
            conflict: 'scheme_id, rso_key',
            update: 'branch_id = EXCLUDED.branch_id, rso_name = EXCLUDED.rso_name, emp_code = EXCLUDED.emp_code, salary = EXCLUDED.salary, updated_at = NOW()',
        });
        if (tgtByKeyHead.size) {
            await bulkUpsert(client, {
                table: 'targets.rso_targets',
                cols: ['scheme_id', 'rso_key', 'head_slug', 'method', 'multiple', 'param', 'resolved_value'],
                rows: [...tgtByKeyHead.values()],
                conflict: 'scheme_id, rso_key, head_slug',
                update: 'method = EXCLUDED.method, multiple = EXCLUDED.multiple, param = EXCLUDED.param, resolved_value = EXCLUDED.resolved_value, updated_at = NOW()',
            });
        }
        await client.query('COMMIT');
    } catch (e) {
        await client.query('ROLLBACK');
        throw e;
    } finally {
        client.release();
    }
    return { ok: true, saved: salByKey.size };
};

/** Sales RSOs (this month, in scope) whose name carries NO emp code → these
 *  sales cannot be attributed to a tracked RSO. Surfaced as an alert so ops
 *  can fix the POS/sales rsoname. */
export const listRsosMissingEmpCode = async ({ month, user, page = 1, perPage = PAGINATION_PAGE_SIZE }) => {
    const pm = normMonth(month);
    const params = [pm];
    const scope = salesBranchScope(user, params);
    const { rows } = await pool.query(
        `SELECT _branch_id AS branch_id, rsoname,
                COALESCE(SUM(finalsalepricewithtax), 0)::float AS value
           FROM sales.transactions
          WHERE sale_date >= $1 AND sale_date < ($1::date + INTERVAL '1 month')
            AND rsoname IS NOT NULL AND TRIM(rsoname) <> ''
            ${scope}
          GROUP BY _branch_id, rsoname`,
        params,
    );
    const ordered = rows
        .filter((r) => rsoKeyOf(r.rsoname) == null && !isExcludedRso(r.rsoname))
        .map((r) => ({ branch_id: r.branch_id, rsoname: r.rsoname, value: Number(r.value || 0) }))
        .sort((a, b) => b.value - a.value);
    const p = Math.max(1, Number(page) || 1);
    const pp = Math.max(1, Number(perPage) || PAGINATION_PAGE_SIZE);
    const total = ordered.length;
    return {
        rows: ordered.slice((p - 1) * pp, p * pp),
        total,
        page: p,
        perPage: pp,
        pages: Math.max(1, Math.ceil(total / pp)),
    };
};

/* ── RSO active/inactive status (dismiss from the "no target" alert) ──
   Stored per emp-code rso_key in targets.rso_status; the table is created on
   demand so this works without a manual migrate. Inactive RSOs are hidden
   from the untargeted alert. */
let _rsoStatusReady = null;
const ensureRsoStatus = async () => {
    if (!_rsoStatusReady) {
        _rsoStatusReady = pool.query(`
            CREATE TABLE IF NOT EXISTS targets.rso_status (
                rso_key    TEXT PRIMARY KEY,
                is_active  BOOLEAN NOT NULL DEFAULT TRUE,
                rso_name   TEXT,
                updated_by TEXT,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )`).catch((e) => { _rsoStatusReady = null; throw e; });
    }
    return _rsoStatusReady;
};
const getRsoStatusMap = async () => {
    await ensureRsoStatus();
    const m = new Map();
    const { rows } = await pool.query(`SELECT rso_key, is_active FROM targets.rso_status`);
    for (const r of rows) m.set(r.rso_key, r.is_active);
    return m;
};
/** Mark an RSO active/inactive (admin dismiss/restore in the alert). */
export const setRsoStatus = async ({ rso_key, is_active, rso_name = null, user = null }) => {
    if (!/^E:\d+$/.test(String(rso_key || ''))) {
        throw Object.assign(new Error('Invalid rso_key (expected "E:<emp_code>").'), { status: 400 });
    }
    await ensureRsoStatus();
    await pool.query(
        `INSERT INTO targets.rso_status (rso_key, is_active, rso_name, updated_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (rso_key) DO UPDATE
            SET is_active = EXCLUDED.is_active,
                rso_name  = COALESCE(EXCLUDED.rso_name, targets.rso_status.rso_name),
                updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
        [rso_key, !!is_active, rso_name, user?.email || user?.id || null]);
    return { rso_key, is_active: !!is_active };
};

/** RSOs (with an emp code) who have ACTIVITY this month — SALES or KITTY — but
 *  NO target set yet, so the owner doesn't miss assigning them a target.
 *  Excludes admin/system names; RSOs marked inactive are split out so the UI
 *  can hide (and restore) them. Each status queue is independently paged. */
export const listRsosSalesNoTarget = async ({ month, user, status: requestedStatus = 'active', page = 1, perPage = PAGINATION_PAGE_SIZE }) => {
    const pm = normMonth(month);
    const scheme = await getScheme(month);
    const byKey = new Map();   // rso_key → { rso_key, name, value, kitty, branches:Set }
    const normCode = (c) => String(c || '').toUpperCase().trim().replace(/^\d+\s*-\s*/, '');
    const add = (key, name, field, amt, branchCode) => {
        if (!key || isExcludedRso(name)) return;
        const cur = byKey.get(key) || { rso_key: key, name: name || key, value: 0, kitty: 0, branches: new Set() };
        cur[field] += Number(amt || 0);
        if (!cur.name && name) cur.name = name;
        const bc = normCode(branchCode);
        if (bc) cur.branches.add(bc);
        byKey.set(key, cur);
    };

    // SALES candidates (branch-scoped for non-admins)
    {
        const params = [pm];
        const scope = salesBranchScope(user, params);
        const { rows } = await pool.query(
            `SELECT rsoname, code, COALESCE(SUM(finalsalepricewithtax), 0)::float AS value
               FROM sales.transactions
              WHERE sale_date >= $1 AND sale_date < ($1::date + INTERVAL '1 month')
                AND rsoname IS NOT NULL AND TRIM(rsoname) <> '' ${scope}
              GROUP BY rsoname, code`, params);
        for (const r of rows) add(rsoKeyOf(r.rsoname), parseRso(r.rsoname).name, 'value', r.value, r.code);
    }

    // KITTY candidates (branch-scoped on kitty._branch_id; rso_key already parsed)
    try {
        const params = [pm];
        const allow = allowedBranchIds(user);
        let scope = '';
        if (allow !== null) {
            if (!allow.length) scope = 'AND 1=0';
            else { params.push(allow); scope = `AND _branch_id = ANY($${params.length}::int[])`; }
        }
        const { rows } = await pool.query(
            `SELECT rso_key, MAX(rso_name) AS rso_name, code, COALESCE(SUM(new_value_total), 0)::float AS kitty
               FROM kitty.monthly_performance
              WHERE period_month = $1 AND rso_key IS NOT NULL ${scope}
              GROUP BY rso_key, code`, params);
        for (const r of rows) add(r.rso_key, r.rso_name, 'kitty', r.kitty, r.code);
    } catch (e) { if (e.code !== '42P01') console.warn('[targets] untargeted kitty:', e.message); }

    // exclude RSOs that already have a target row this month
    const saved = new Set();
    if (scheme) {
        const s = await pool.query(`SELECT rso_key FROM targets.rso_salary WHERE scheme_id = $1`, [scheme.id]);
        for (const row of s.rows) saved.add(row.rso_key);
    }
    const status = await getRsoStatusMap();
    const rows = [], inactive = [];
    for (const x of byKey.values()) {
        if (saved.has(x.rso_key)) continue;
        if (x.value <= 0 && x.kitty <= 0) continue;     // no real activity this month → don't nag
        x.branch_codes = [...x.branches].sort();        // showroom(s) the RSO appeared in
        delete x.branches;
        (status.get(x.rso_key) === false ? inactive : rows).push(x);
    }
    const bySize = (a, b) => (b.value + b.kitty) - (a.value + a.kitty);
    rows.sort(bySize); inactive.sort(bySize);

    const statusKey = requestedStatus === 'inactive' ? 'inactive' : 'active';
    const selected = statusKey === 'inactive' ? inactive : rows;
    const p = Math.max(1, Number(page) || 1);
    const pp = Math.max(1, Number(perPage) || PAGINATION_PAGE_SIZE);
    const total = selected.length;
    return {
        status: statusKey,
        rows: selected.slice((p - 1) * pp, p * pp),
        total,
        page: p,
        perPage: pp,
        pages: Math.max(1, Math.ceil(total / pp)),
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   INCENTIVE CONFIG (Phase 2 — RSO). Set/edit/lock/save per Monthly Scheme.
   Everything is data (slabs/bonuses/gates/settings change monthly). The
   per-RSO payout COMPUTATION is a separate later step.
   ═══════════════════════════════════════════════════════════════════════ */

const prevMonthKey = (month) => {
    const m = String(month || '').match(/^(\d{4})-(\d{2})/);
    if (!m) return null;
    let y = Number(m[1]), mo = Number(m[2]) - 1;
    if (mo < 1) { mo = 12; y -= 1; }
    return `${y}-${String(mo).padStart(2, '0')}`;
};

/* The owner's CURRENT spec (2026-06) — used ONLY as an editable starting
   template when a month has no saved config yet (and no previous month to
   copy). It is never silently written; the admin reviews + Saves it. */
const DEFAULT_INCENTIVE = {
    settings: { kitty_basis: 'net_after_refund', kitty_from_instalment: 6, premature_on_net: true, kitty_negative_deduct_pct: 10, kitty_periods_count: 1, kitty_negative_basis: 'fixed_pct' },
    slabs: {
        kitty:      [{ threshold_pct: 0, rate: 3, rate_type: 'pct' }, { threshold_pct: 100, rate: 5, rate_type: 'pct' }, { threshold_pct: 150, rate: 8, rate_type: 'pct' }, { threshold_pct: 350, rate: 9, rate_type: 'pct' }, { threshold_pct: 500, rate: 10, rate_type: 'pct' }],
        diamond:    [{ threshold_pct: 0, rate: 0.25, rate_type: 'pct' }, { threshold_pct: 50, rate: 0.5, rate_type: 'pct' }, { threshold_pct: 100, rate: 1, rate_type: 'pct' }],
        antique:    [{ threshold_pct: 0, rate: 0.10, rate_type: 'pct' }, { threshold_pct: 50, rate: 0.20, rate_type: 'pct' }, { threshold_pct: 100, rate: 0.35, rate_type: 'pct' }, { threshold_pct: 150, rate: 0.50, rate_type: 'pct' }],
        collection: [{ threshold_pct: 90, rate: 1000, rate_type: 'flat' }, { threshold_pct: 100, rate: 1500, rate_type: 'flat' }],
    },
    tagBonuses: [
        { head_slug: 'diamond', main_category: null, tag_threshold: 40000, bonus_pct: 0.50, min_tier: 2 },
        { head_slug: 'antique', main_category: null, tag_threshold: 40000, bonus_pct: 0.25, min_tier: 2 },
    ],
    /* direction: 'down' = metric < threshold → slabs down (penalty);
       'up' = metric ≥ threshold → slabs up (reward, owner 2026-07-05).
       slabs_down is the magnitude for BOTH directions. No up-rows are
       seeded — the owner adds them per month with his own thresholds. */
    gates: [
        { head_slug: 'diamond', gate_metric: 'store_total_sale',     gate_category: null, threshold_pct: 80, slabs_down: 1, direction: 'down' },
        { head_slug: 'antique', gate_metric: 'store_total_sale',     gate_category: null, threshold_pct: 80, slabs_down: 1, direction: 'down' },
        { head_slug: 'kitty',   gate_metric: 'kitty_vs_store_kitty', gate_category: null, threshold_pct: 80, slabs_down: 1, direction: 'down' },
        { head_slug: 'kitty',   gate_metric: 'collection',          gate_category: null, threshold_pct: 75, slabs_down: 1, direction: 'down' },
    ],
    specialTags: [],   // owner uploads these via CSV
};

/* Create the incentive tables on demand (so it works without a manual
   migrate); memoised so concurrent callers don't race. */
let _incentiveReady = null;
const ensureIncentive = async () => {
    if (!_incentiveReady) {
        _incentiveReady = pool.query(`
            CREATE TABLE IF NOT EXISTS targets.incentive_slabs (
                id SERIAL PRIMARY KEY,
                scheme_id INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
                head_slug TEXT NOT NULL, staff_class TEXT NOT NULL DEFAULT 'rso',
                tier SMALLINT NOT NULL, threshold_pct NUMERIC(14,8) NOT NULL,
                rate NUMERIC(18,8) NOT NULL, rate_type TEXT NOT NULL DEFAULT 'pct' CHECK (rate_type IN ('pct','flat')),
                note TEXT, UNIQUE (scheme_id, head_slug, staff_class, tier));
            CREATE TABLE IF NOT EXISTS targets.incentive_tag_bonuses (
                id SERIAL PRIMARY KEY,
                scheme_id INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
                head_slug TEXT NOT NULL, staff_class TEXT NOT NULL DEFAULT 'rso',
                main_category TEXT, tag_threshold NUMERIC(14,2) NOT NULL,
                bonus_pct NUMERIC(12,8) NOT NULL, min_tier SMALLINT NOT NULL DEFAULT 1, note TEXT);
            CREATE TABLE IF NOT EXISTS targets.incentive_gates (
                id SERIAL PRIMARY KEY,
                scheme_id INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
                head_slug TEXT NOT NULL, staff_class TEXT NOT NULL DEFAULT 'rso',
                gate_metric TEXT NOT NULL, gate_category TEXT,
                threshold_pct NUMERIC(14,8) NOT NULL, slabs_down SMALLINT NOT NULL DEFAULT 1, note TEXT);
            ALTER TABLE targets.incentive_gates ADD COLUMN IF NOT EXISTS direction TEXT NOT NULL DEFAULT 'down';
            CREATE TABLE IF NOT EXISTS targets.incentive_settings (
                scheme_id INTEGER PRIMARY KEY REFERENCES targets.schemes(id) ON DELETE CASCADE,
                kitty_basis TEXT NOT NULL DEFAULT 'net_after_refund' CHECK (kitty_basis IN ('net_after_refund','gross')),
                kitty_from_instalment SMALLINT NOT NULL DEFAULT 6,
                premature_on_net BOOLEAN NOT NULL DEFAULT TRUE,
                kitty_negative_deduct_pct NUMERIC(12,8) NOT NULL DEFAULT 0,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_by TEXT);
            ALTER TABLE targets.incentive_settings ADD COLUMN IF NOT EXISTS kitty_negative_deduct_pct NUMERIC(12,8) NOT NULL DEFAULT 0;
            ALTER TABLE targets.incentive_settings ADD COLUMN IF NOT EXISTS kitty_periods_count SMALLINT NOT NULL DEFAULT 1;
            ALTER TABLE targets.incentive_settings ADD COLUMN IF NOT EXISTS kitty_negative_basis TEXT NOT NULL DEFAULT 'fixed_pct';
            CREATE TABLE IF NOT EXISTS targets.incentive_special_tags (
                id SERIAL PRIMARY KEY,
                scheme_id INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
                staff_class TEXT NOT NULL DEFAULT 'rso', main_category TEXT, tag_id TEXT NOT NULL,
                rate NUMERIC(18,8) NOT NULL, rate_type TEXT NOT NULL DEFAULT 'pct' CHECK (rate_type IN ('pct','flat')), note TEXT);
            CREATE INDEX IF NOT EXISTS idx_inc_special_scheme ON targets.incentive_special_tags (scheme_id);
            CREATE TABLE IF NOT EXISTS targets.incentive_payouts (
                scheme_id INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
                rso_key TEXT NOT NULL, emp_code TEXT, rso_name TEXT,
                branch_id INTEGER, branch_code TEXT,
                total NUMERIC(14,2) NOT NULL DEFAULT 0, breakdown JSONB,
                PRIMARY KEY (scheme_id, rso_key));
            ALTER TABLE targets.incentive_settings ADD COLUMN IF NOT EXISTS finalized_at TIMESTAMPTZ;
            ALTER TABLE targets.incentive_settings ADD COLUMN IF NOT EXISTS finalized_by TEXT;
            ALTER TABLE targets.incentive_settings ADD COLUMN IF NOT EXISTS grand_total NUMERIC(16,2);
            /* Staff (SM/FM/Other) payout snapshot — kept SEPARATE from the RSO
               incentive_payouts table so RSO finalize stays untouched. */
            CREATE TABLE IF NOT EXISTS targets.staff_payouts (
                scheme_id INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
                staff_class TEXT NOT NULL, subject_key TEXT NOT NULL,
                emp_code TEXT, name TEXT, branch_id INTEGER, branch_code TEXT,
                total NUMERIC(14,2) NOT NULL DEFAULT 0, breakdown JSONB,
                PRIMARY KEY (scheme_id, staff_class, subject_key));
            CREATE TABLE IF NOT EXISTS targets.staff_payout_runs (
                scheme_id INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
                staff_class TEXT NOT NULL, finalized_at TIMESTAMPTZ, finalized_by TEXT,
                grand_total NUMERIC(16,2), PRIMARY KEY (scheme_id, staff_class));
            /* Pre-2026-09-06 databases still carry the old low-scale rate and
               threshold columns, and CREATE TABLE IF NOT EXISTS above does NOT
               change an existing one, so Postgres would keep rounding a 0.00025
               slab rate to 0.0003 at Save. Same guarded widen as
               db/targets-schema.sql (no-op once applied). */
            DO $inc_rate_scale$
            DECLARE c RECORD;
            BEGIN
                FOR c IN SELECT * FROM (VALUES
                    ('incentive_slabs',        'rate',                      'NUMERIC(18,8)'),
                    ('incentive_special_tags', 'rate',                      'NUMERIC(18,8)'),
                    ('incentive_tag_bonuses',  'bonus_pct',                 'NUMERIC(12,8)'),
                    ('incentive_settings',     'kitty_negative_deduct_pct', 'NUMERIC(12,8)'),
                    ('incentive_slabs',        'threshold_pct',             'NUMERIC(14,8)'),
                    ('incentive_gates',        'threshold_pct',             'NUMERIC(14,8)')
                ) AS v(tbl, col, newtype)
                LOOP
                    IF EXISTS (SELECT 1 FROM information_schema.columns
                                WHERE table_schema='targets' AND table_name=c.tbl
                                  AND column_name=c.col AND numeric_scale < 8) THEN
                        EXECUTE format('ALTER TABLE targets.%I ALTER COLUMN %I TYPE %s', c.tbl, c.col, c.newtype);
                    END IF;
                END LOOP;
            END
            $inc_rate_scale$;
        `).catch((e) => { _incentiveReady = null; throw e; });
    }
    return _incentiveReady;
};

/** Load raw incentive rows for a scheme id. */
const loadIncentiveFor = async (schemeId) => {
    const [slabs, bonuses, gates, settings, special] = await Promise.all([
        pool.query(`SELECT head_slug, tier, threshold_pct, rate, rate_type FROM targets.incentive_slabs WHERE scheme_id=$1 AND staff_class='rso' ORDER BY head_slug, tier`, [schemeId]),
        pool.query(`SELECT head_slug, main_category, tag_threshold, bonus_pct, min_tier FROM targets.incentive_tag_bonuses WHERE scheme_id=$1 ORDER BY head_slug`, [schemeId]),
        pool.query(`SELECT head_slug, gate_metric, gate_category, threshold_pct, slabs_down, direction FROM targets.incentive_gates WHERE scheme_id=$1 ORDER BY head_slug`, [schemeId]),
        pool.query(`SELECT kitty_basis, kitty_from_instalment, premature_on_net, kitty_negative_deduct_pct, kitty_periods_count, kitty_negative_basis FROM targets.incentive_settings WHERE scheme_id=$1`, [schemeId]),
        pool.query(`SELECT main_category, tag_id, rate, rate_type FROM targets.incentive_special_tags WHERE scheme_id=$1 ORDER BY main_category, tag_id`, [schemeId]),
    ]);
    const slabsByHead = {};
    for (const s of slabs.rows) {
        (slabsByHead[s.head_slug] ||= []).push({ threshold_pct: Number(s.threshold_pct), rate: Number(s.rate), rate_type: s.rate_type });
    }
    return {
        hasRows: slabs.rows.length > 0 || bonuses.rows.length > 0 || gates.rows.length > 0 || special.rows.length > 0,
        slabs: slabsByHead,
        tagBonuses: bonuses.rows.map((b) => ({ head_slug: b.head_slug, main_category: b.main_category, tag_threshold: Number(b.tag_threshold), bonus_pct: Number(b.bonus_pct), min_tier: b.min_tier })),
        gates: gates.rows.map((g) => ({ head_slug: g.head_slug, gate_metric: g.gate_metric, gate_category: g.gate_category, threshold_pct: Number(g.threshold_pct), slabs_down: g.slabs_down, direction: g.direction === 'up' ? 'up' : 'down' })),
        specialTags: special.rows.map((s) => ({ main_category: s.main_category, tag_id: s.tag_id, rate: Number(s.rate), rate_type: s.rate_type })),
        settings: settings.rows[0] || null,
    };
};

/** Incentive config for a month. Falls back: this month's saved → last
 *  month's (copy-forward) → DEFAULT template (owner's spec). `source` says
 *  which one. Only super_admin/admin reach this (route-guarded). */
export const getIncentiveConfig = async ({ month }) => {
    await ensureIncentive();
    const scheme = await getScheme(month);
    const wrap = (raw, source) => ({
        scheme: scheme || null,
        locked: scheme?.status === 'locked',
        source,
        settings: raw.settings || { ...DEFAULT_INCENTIVE.settings },
        slabs: raw.slabs && Object.keys(raw.slabs).length ? raw.slabs : { ...DEFAULT_INCENTIVE.slabs },
        tagBonuses: raw.tagBonuses?.length ? raw.tagBonuses : (source === 'default' ? DEFAULT_INCENTIVE.tagBonuses : raw.tagBonuses || []),
        gates: raw.gates?.length ? raw.gates : (source === 'default' ? DEFAULT_INCENTIVE.gates : raw.gates || []),
        specialTags: raw.specialTags || [],
    });

    if (scheme) {
        const raw = await loadIncentiveFor(scheme.id);
        if (raw.hasRows || raw.settings) return wrap(raw, 'saved');
    }
    const prev = await getScheme(prevMonthKey(month));
    if (prev) {
        const raw = await loadIncentiveFor(prev.id);
        if (raw.hasRows) return wrap(raw, 'last_month');
    }
    return {
        scheme: scheme || null,
        locked: scheme?.status === 'locked',
        source: 'default',
        settings: { ...DEFAULT_INCENTIVE.settings },
        slabs: JSON.parse(JSON.stringify(DEFAULT_INCENTIVE.slabs)),
        tagBonuses: JSON.parse(JSON.stringify(DEFAULT_INCENTIVE.tagBonuses)),
        gates: JSON.parse(JSON.stringify(DEFAULT_INCENTIVE.gates)),
        specialTags: [],
    };
};

/** Replace the whole incentive config for a month (admin). Creates the
 *  scheme if absent; admins may amend a locked scheme (assertEditable). */
export const saveIncentiveConfig = async ({ month, payload = {}, user }) => {
    await ensureIncentive();
    const scheme = await ensureScheme(month, user);
    assertEditable(scheme, user);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query(`DELETE FROM targets.incentive_slabs        WHERE scheme_id=$1 AND staff_class='rso'`, [scheme.id]);
        await client.query(`DELETE FROM targets.incentive_tag_bonuses  WHERE scheme_id=$1`, [scheme.id]);
        await client.query(`DELETE FROM targets.incentive_gates        WHERE scheme_id=$1`, [scheme.id]);
        await client.query(`DELETE FROM targets.incentive_special_tags WHERE scheme_id=$1`, [scheme.id]);

        for (const [head, rows] of Object.entries(payload.slabs || {})) {
            let tier = 1;
            for (const r of (rows || [])) {
                if (r == null || r.threshold_pct === '' || r.threshold_pct == null || r.rate === '' || r.rate == null) continue;
                await client.query(
                    `INSERT INTO targets.incentive_slabs (scheme_id, head_slug, staff_class, tier, threshold_pct, rate, rate_type)
                     VALUES ($1,$2,'rso',$3,$4,$5,$6)`,
                    [scheme.id, head, tier++, Number(r.threshold_pct), Number(r.rate), r.rate_type === 'flat' ? 'flat' : 'pct']);
            }
        }
        for (const b of (payload.tagBonuses || [])) {
            if (!b || b.tag_threshold === '' || b.tag_threshold == null || b.bonus_pct === '' || b.bonus_pct == null) continue;
            await client.query(
                `INSERT INTO targets.incentive_tag_bonuses (scheme_id, head_slug, main_category, tag_threshold, bonus_pct, min_tier)
                 VALUES ($1,$2,$3,$4,$5,$6)`,
                [scheme.id, b.head_slug, b.main_category || null, Number(b.tag_threshold), Number(b.bonus_pct), Number(b.min_tier) || 1]);
        }
        for (const g of (payload.gates || [])) {
            if (!g || !g.gate_metric || g.threshold_pct === '' || g.threshold_pct == null) continue;
            await client.query(
                `INSERT INTO targets.incentive_gates (scheme_id, head_slug, gate_metric, gate_category, threshold_pct, slabs_down, direction)
                 VALUES ($1,$2,$3,$4,$5,$6,$7)`,
                [scheme.id, g.head_slug, g.gate_metric, g.gate_category || null, Number(g.threshold_pct), Number(g.slabs_down) || 1, g.direction === 'up' ? 'up' : 'down']);
        }
        for (const t of (payload.specialTags || [])) {
            if (!t || t.tag_id == null || String(t.tag_id).trim() === '' || t.rate === '' || t.rate == null) continue;
            await client.query(
                `INSERT INTO targets.incentive_special_tags (scheme_id, main_category, tag_id, rate, rate_type)
                 VALUES ($1,$2,$3,$4,$5)`,
                [scheme.id, t.main_category || null, String(t.tag_id).trim(), Number(t.rate), t.rate_type === 'flat' ? 'flat' : 'pct']);
        }
        const s = payload.settings || {};
        /* K clamp 1..10: 1 = monthly (legacy); a fat-fingered 31/999 would
           multiply SP sync calls — 10 is already far beyond the owner's 1-4. */
        const kPeriods = Math.min(10, Math.max(1, Math.trunc(Number(s.kitty_periods_count) || 1)));
        const negBasis = s.kitty_negative_basis === 'prev_period_slab' ? 'prev_period_slab' : 'fixed_pct';
        await client.query(
            `INSERT INTO targets.incentive_settings (scheme_id, kitty_basis, kitty_from_instalment, premature_on_net, kitty_negative_deduct_pct, kitty_periods_count, kitty_negative_basis, updated_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
             ON CONFLICT (scheme_id) DO UPDATE
                SET kitty_basis=EXCLUDED.kitty_basis, kitty_from_instalment=EXCLUDED.kitty_from_instalment,
                    premature_on_net=EXCLUDED.premature_on_net, kitty_negative_deduct_pct=EXCLUDED.kitty_negative_deduct_pct,
                    kitty_periods_count=EXCLUDED.kitty_periods_count, kitty_negative_basis=EXCLUDED.kitty_negative_basis,
                    updated_by=EXCLUDED.updated_by, updated_at=NOW()`,
            [scheme.id, s.kitty_basis === 'gross' ? 'gross' : 'net_after_refund', Number(s.kitty_from_instalment) || 6, s.premature_on_net !== false, Number(s.kitty_negative_deduct_pct) || 0, kPeriods, negBasis, user?.email || user?.id || null]);

        await client.query('COMMIT');
    } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
    } finally {
        client.release();
    }
    return getIncentiveConfig({ month });
};

/* ═══════════════════════════════════════════════════════════════════════
   STAFF (Showroom Manager / Floor Manager / Other Staff) incentive config.
   Store-level heads — Sale / Diamond / Antique / Kitty — each a slab ladder
   editable PER MONTH (owner: "har mahine change hota hai"). Stored in
   targets.incentive_slabs with staff_class. Threshold meaning per head:
     · sale    → store sale achievement %  (rate = flat ₹)
     · diamond → diamond as % of total sale (rate = flat ₹ OR % of diamond value)
     · antique → antique as % of total sale (rate = flat ₹ OR % of antique value)
     · kitty   → kitty achievement %        (rate = flat ₹ OR % of collection)
   Defaults below = owner's spec (2026-06-13), pre-filled so a fresh month
   opens ready to review + Save. Gate (store sale < 80% → one slab down on
   diamond & antique) is applied at compute time. See /docs/scoring.md §5b.
   ─────────────────────────────────────────────────────────────────── */
export const STAFF_CLASSES = ['store_manager', 'floor_manager', 'other_staff'];
export const STAFF_HEADS   = ['sale', 'diamond', 'antique', 'kitty'];

const sl = (threshold_pct, rate, rate_type) => ({ threshold_pct, rate, rate_type });
const STAFF_INCENTIVE_DEFAULTS = {
    store_manager: {
        sale:    [sl(80, 2000, 'flat'), sl(100, 4000, 'flat'), sl(125, 6000, 'flat')],
        diamond: [sl(9, 0.025, 'pct'), sl(10, 0.05, 'pct'), sl(11, 0.10, 'pct'), sl(12.5, 0.20, 'pct')],
        antique: [sl(27, 0.015, 'pct'), sl(28.5, 0.025, 'pct'), sl(30, 0.05, 'pct'), sl(33, 0.10, 'pct')],
        kitty:   [sl(80, 0.25, 'pct'), sl(100, 0.50, 'pct'), sl(125, 0.75, 'pct'), sl(150, 1.00, 'pct')],
    },
    floor_manager: {   // diamond/antique = ½ of store manager; sale/kitty = 1.5× of other staff
        sale:    [sl(80, 1500, 'flat'), sl(100, 3000, 'flat'), sl(125, 4500, 'flat')],
        diamond: [sl(9, 0.0125, 'pct'), sl(10, 0.025, 'pct'), sl(11, 0.05, 'pct'), sl(12.5, 0.10, 'pct')],
        antique: [sl(27, 0.0075, 'pct'), sl(28.5, 0.0125, 'pct'), sl(30, 0.025, 'pct'), sl(33, 0.05, 'pct')],
        kitty:   [sl(80, 1500, 'flat'), sl(100, 3000, 'flat'), sl(125, 4500, 'flat'), sl(150, 5250, 'flat')],
    },
    other_staff: {     // "Other than Sale Staff" base flat amounts
        sale:    [sl(80, 1000, 'flat'), sl(100, 2000, 'flat'), sl(125, 3000, 'flat')],
        diamond: [sl(9, 1000, 'flat'), sl(10, 2000, 'flat'), sl(12.5, 3000, 'flat')],
        antique: [sl(27, 700, 'flat'), sl(28.5, 1000, 'flat'), sl(30, 2000, 'flat')],
        kitty:   [sl(80, 1000, 'flat'), sl(100, 2000, 'flat'), sl(125, 3000, 'flat'), sl(150, 3500, 'flat')],
    },
};

const loadStaffSlabs = async (schemeId, staffClass) => {
    const { rows } = await pool.query(
        `SELECT head_slug, threshold_pct, rate, rate_type FROM targets.incentive_slabs
          WHERE scheme_id=$1 AND staff_class=$2 ORDER BY head_slug, tier`, [schemeId, staffClass]);
    const byHead = {};
    for (const s of rows) (byHead[s.head_slug] ||= []).push({ threshold_pct: Number(s.threshold_pct), rate: Number(s.rate), rate_type: s.rate_type });
    return { hasRows: rows.length > 0, slabs: byHead };
};

/** Staff incentive config for a month + class. Fallback: saved → last month →
 *  default (owner spec). Only super_admin/admin reach this (route-guarded). */
export const getStaffIncentiveConfig = async ({ month, staffClass }) => {
    if (!STAFF_CLASSES.includes(staffClass)) throw Object.assign(new Error('Invalid staff class.'), { status: 400 });
    await ensureIncentive();
    const scheme = await getScheme(month);
    const shape = (slabs, source) => ({
        scheme: scheme || null, locked: scheme?.status === 'locked', staff_class: staffClass, source,
        slabs: STAFF_HEADS.reduce((a, h) => { a[h] = (slabs[h] || []).map((r) => ({ ...r })); return a; }, {}),
    });
    if (scheme) {
        const raw = await loadStaffSlabs(scheme.id, staffClass);
        if (raw.hasRows) return shape(raw.slabs, 'saved');
    }
    const prev = await getScheme(prevMonthKey(month));
    if (prev) {
        const raw = await loadStaffSlabs(prev.id, staffClass);
        if (raw.hasRows) return shape(raw.slabs, 'last_month');
    }
    return shape(JSON.parse(JSON.stringify(STAFF_INCENTIVE_DEFAULTS[staffClass])), 'default');
};

/** Replace one class's slab ladders for a month (admin). Creates the scheme if
 *  absent; admins may amend a locked scheme (assertEditable). */
export const saveStaffIncentiveConfig = async ({ month, staffClass, payload = {}, user }) => {
    if (!STAFF_CLASSES.includes(staffClass)) throw Object.assign(new Error('Invalid staff class.'), { status: 400 });
    await ensureIncentive();
    const scheme = await ensureScheme(month, user);
    assertEditable(scheme, user);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query(`DELETE FROM targets.incentive_slabs WHERE scheme_id=$1 AND staff_class=$2`, [scheme.id, staffClass]);
        for (const head of STAFF_HEADS) {
            let tier = 1;
            for (const r of (payload.slabs?.[head] || [])) {
                if (r == null || r.threshold_pct === '' || r.threshold_pct == null || r.rate === '' || r.rate == null) continue;
                await client.query(
                    `INSERT INTO targets.incentive_slabs (scheme_id, head_slug, staff_class, tier, threshold_pct, rate, rate_type)
                     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
                    [scheme.id, head, staffClass, tier++, Number(r.threshold_pct), Number(r.rate), r.rate_type === 'flat' ? 'flat' : 'pct']);
            }
        }
        await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
    finally { client.release(); }
    return getStaffIncentiveConfig({ month, staffClass });
};

/* Pick the highest slab index whose threshold the value meets; -1 if the value
 * is null or below the lowest threshold (→ no incentive). Ladder ascending. */
const pickStaffIdx = (ladder, val) => {
    if (val == null) return -1;
    let i = -1;
    for (let k = 0; k < ladder.length; k++) if (val >= Number(ladder[k].threshold_pct)) i = k;
    return i;
};

/** Store-level incentive payout for a non-RSO staff class (store_manager /
 *  floor_manager / other_staff). Each staff member earns from their SHOWROOM's
 *  performance × the class slab ladders (set on Set Staff Incentive). Heads:
 *    · sale    → flat ₹ by store sale achievement %
 *    · diamond → by diamond-as-%-of-total-sale; flat ₹ OR % of diamond value
 *    · antique → by antique-as-%-of-total-sale; flat ₹ OR % of antique value
 *    · kitty   → by kitty achievement %; flat ₹ OR % of collection
 *  Gate: store total sale < 80% → one slab DOWN on diamond & antique.
 *  Roster: store_manager = hr.employees role 'manager'; floor_manager lives in
 *  hr.employees too since it became a login role (2026-09); other_staff is
 *  still hr.staff. See the roster query below for why it UNIONs both.
 *  Role-scoped: admin = all · branch_manager/manager = own branch(es) ·
 *  user (RSO) = none. Always live (no snapshot — RSO finalize is separate). */
export const computeStaffPayout = async ({ month, staffClass, user }) => {
    if (!STAFF_CLASSES.includes(staffClass)) throw Object.assign(new Error('Invalid staff class.'), { status: 400 });
    const cfg = await getStaffIncentiveConfig({ month, staffClass });
    const empty = () => ({ month: normMonth(month).slice(0, 7), scheme: cfg.scheme || null, locked: cfg.locked, staff_class: staffClass, grandTotal: 0, rows: [], finalized: false });
    if (user?.role === 'user') return empty();                 // RSOs have no staff payout

    const [storeAct, storeTargets, kitty, kittyNetBranch, maps] = await Promise.all([
        storeAchievement({ month, user }),
        getStoreTargets({ month, user }),
        kittyAchievement({ month }).then((k) => k.byBranch),   // GROSS new → slab basis (= dashboard ach%)
        kittyNetByBranch({ month }),                           // NET (new − pre-matured) → SM payout base
        liveBranchMaps(),
    ]);

    const stTarget = new Map();
    for (const t of storeTargets.rows) { const m = stTarget.get(t.branch_id) || {}; m[t.head_slug] = Number(t.resolved_value || 0); stTarget.set(t.branch_id, m); }

    const ladders = {};
    for (const h of STAFF_HEADS) ladders[h] = [...(cfg.slabs[h] || [])].sort((a, b) => Number(a.threshold_pct) - Number(b.threshold_pct));

    /* roster (branch-scoped for non-admins) */
    const allow = allowedBranchIds(user);                      // null = all branches
    if (allow !== null && !allow.length) return empty();
    const params = [];
    let inner;
    if (staffClass === 'store_manager') {
        inner = `SELECT emp_code, full_name, branch_id FROM employees
                  WHERE role='manager' AND is_active=TRUE AND branch_id IS NOT NULL`;
    } else {
        /* floor_manager became a LOGIN role in 2026-09 and its people moved to
           hr.employees; other_staff never logs in and stays in hr.staff. Read
           BOTH so the roster never depends on which side a person currently
           sits on — a payout that silently returns an empty roster looks
           exactly like "nobody earned anything" and raises no error. UNION,
           not UNION ALL: a row present in both tables must be paid once. */
        params.push(staffClass);
        inner = `SELECT emp_code, full_name, branch_id FROM employees
                  WHERE role=$1 AND is_active=TRUE AND branch_id IS NOT NULL
                 UNION
                 SELECT emp_code, full_name, branch_id FROM staff
                  WHERE staff_role=$1 AND is_active=TRUE`;
    }
    /* The branch filter wraps the UNION — appended with AND it would bind to
       the last SELECT only, quietly leaking other branches into the roster. */
    let sql = `SELECT emp_code, full_name, branch_id FROM (${inner}) roster`;
    if (allow !== null) { params.push(allow); sql += ` WHERE branch_id = ANY($${params.length}::int[])`; }
    const { rows: roster } = await pool.query(sql + ' ORDER BY full_name', params);

    const headPay = (head, thresholdVal, baseValue, gate) => {
        const ladder = ladders[head]; if (!ladder?.length) return null;
        const idx = pickStaffIdx(ladder, thresholdVal);
        if (idx < 0) return { achievement_pct: round1(thresholdVal), slab_pay: 0, slab_down: 0, total: 0 };
        const eff = gate ? Math.max(0, idx - 1) : idx;
        const slab = ladder[eff];
        const rate = Number(slab.rate || 0);
        const pay = slab.rate_type === 'pct' ? (Number(baseValue) || 0) * rate / 100 : rate;
        const down = idx - eff;
        return { achievement_pct: round1(thresholdVal), slab_rate: slab.rate_type === 'pct' ? rate : null, slab_pay: r2(pay), slab_down: down, gates: down ? ['store sale < 80%'] : [], total: r2(pay) };
    };

    const rows = roster.map((p) => {
        const bid = Number(p.branch_id);
        const sa = storeAct.get(bid) || { sale: 0, diamond: 0, antique: 0 };
        const tg = stTarget.get(bid) || {};
        const sale = Number(sa.sale || 0), diamond = Number(sa.diamond || 0), antique = Number(sa.antique || 0);
        const saleTarget = Number(tg.sale || 0), kittyTarget = Number(tg.kitty || 0);
        const kittyVal = Number(kitty.get(bid) || 0);            // GROSS new (dashboard achievement)
        const kittyNetVal = Number(kittyNetBranch.get(bid) || 0); // NET (new − pre-matured) = SM payout base
        const saleAch  = saleTarget > 0 ? (sale / saleTarget) * 100 : null;
        const diaPct   = sale > 0 ? (diamond / sale) * 100 : 0;
        const antPct   = sale > 0 ? (antique / sale) * 100 : 0;
        const kittyAch = kittyTarget > 0 ? (kittyVal / kittyTarget) * 100 : null;  // slab on GROSS
        const gate = saleAch != null && saleAch < 80;

        const heads = {};
        let total = 0;
        const add = (key, h, extra) => { if (h) { heads[key] = { ...h, ...extra }; total += h.total; } };
        add('sale',    headPay('sale',    saleAch, sale,    false), { target: saleTarget, actual: sale });
        add('diamond', headPay('diamond', diaPct,  diamond, gate),  { actual: diamond });
        add('antique', headPay('antique', antPct,  antique, gate),  { actual: antique });
        // slab on GROSS ach% (matches dashboard); payout base = NET value (pct heads only — flat ₹ ignores base)
        add('kitty',   headPay('kitty',   kittyAch, kittyNetVal, false), { target: kittyTarget, actual: kittyVal, net_value: r2(kittyNetVal) });

        return {
            rso_key: `${staffClass}:${p.emp_code || p.full_name}`,
            emp_code: p.emp_code, name: p.full_name,
            branch_code: maps.branchById.get(bid)?.code || null, branch_id: bid,
            total: r2(total), heads,
        };
    });

    /* Phase-3 SCORING (store-level) — attach each showroom's scorecard + apply
       payout% to the staff incentive (scored final = base incentive × payout%). */
    let scoreByBranch = new Map();
    try { scoreByBranch = await computeStaffScoring({ month, staffClass, user }); }
    catch (e) { console.warn('[staff-scoring] skipped:', e.message); }
    for (const r of rows) {
        r.base_incentive = r.total;
        const sc = scoreByBranch.get(Number(r.branch_id));
        if (sc && !sc.skipped) {
            r.scoring = { total_score_pct: sc.total_score_pct, payout_pct: sc.payout_pct, params: sc.params };
            r.payout_pct = sc.payout_pct;
            r.total = r2(r.base_incentive * sc.payout_pct / 100);
        } else if (sc && sc.skipped) {
            r.scoring = { skipped: true };
        }
    }

    rows.sort((a, b) => b.total - a.total);
    return { month: normMonth(month).slice(0, 7), scheme: cfg.scheme || null, locked: cfg.locked, staff_class: staffClass, grandTotal: r2(rows.reduce((a, r) => a + r.total, 0)), rows, finalized: false };
};

/* Finalize snapshot envelope (v2) — the FULL row detail (heads + scoring
   layer) so a saved month's UI + CSV round-trip identically to the live
   view. Legacy rows (bare heads object, pre-Jul-2026) unpack as heads-only;
   Re-finalize upgrades them. ONE pack + ONE unpack — used by both the RSO
   and the staff snapshot so the two can never drift. */
const packPayoutBreakdown = (r) => JSON.stringify(
    { v: 2, heads: r.heads || {}, base_incentive: r.base_incentive ?? null, payout_pct: r.payout_pct ?? null, scoring: r.scoring ?? null });
const unpackPayoutBreakdown = (breakdown) => {
    const bd = breakdown || {};
    const isV2 = bd && bd.v === 2;
    const out = { heads: isV2 ? (bd.heads || {}) : bd };
    if (isV2) {
        if (bd.base_incentive != null) out.base_incentive = Number(bd.base_incentive);
        if (bd.payout_pct != null) out.payout_pct = Number(bd.payout_pct);
        if (bd.scoring != null) out.scoring = bd.scoring;
    }
    return out;
};

/** Finalize a staff class's payout: compute (all, unscoped) → snapshot into
 *  targets.staff_payouts + stamp staff_payout_runs. Admin-only (route-guarded).
 *  Mirrors finalizeIncentive but for SM/FM/Other, in its own tables. */
export const finalizeStaffPayout = async ({ month, staffClass, user }) => {
    if (!STAFF_CLASSES.includes(staffClass)) throw Object.assign(new Error('Invalid staff class.'), { status: 400 });
    await ensureIncentive();
    const scheme = await ensureScheme(month, user);
    const computed = await computeStaffPayout({ month, staffClass, user: { role: 'super_admin' } });
    const cols = 9;
    const ph = [], vals = [];
    computed.rows.forEach((r, i) => {
        const b = i * cols;
        ph.push(`($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9})`);
        vals.push(scheme.id, staffClass, r.rso_key, r.emp_code ?? null, r.name ?? null, r.branch_id ?? null, r.branch_code ?? null, r.total, packPayoutBreakdown(r));
    });
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('DELETE FROM targets.staff_payouts WHERE scheme_id=$1 AND staff_class=$2', [scheme.id, staffClass]);
        if (ph.length) {
            await client.query(
                `INSERT INTO targets.staff_payouts (scheme_id, staff_class, subject_key, emp_code, name, branch_id, branch_code, total, breakdown) VALUES ${ph.join(',')}`, vals);
        }
        await client.query(
            `INSERT INTO targets.staff_payout_runs (scheme_id, staff_class, finalized_at, finalized_by, grand_total)
             VALUES ($1,$2,NOW(),$3,$4)
             ON CONFLICT (scheme_id, staff_class) DO UPDATE
                SET finalized_at=NOW(), finalized_by=EXCLUDED.finalized_by, grand_total=EXCLUDED.grand_total`,
            [scheme.id, staffClass, user?.email || user?.name || 'admin', computed.grandTotal]);
        await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK'); throw e; }
    finally { client.release(); }
    return { finalized: true, count: computed.rows.length, grandTotal: computed.grandTotal };
};

/** Staff payout for the page: saved (finalized) snapshot if it exists and the
 *  caller didn't ask for live — else a live compute. Both role-scoped. */
export const loadStaffPayout = async ({ month, staffClass, user, live = false }) => {
    if (!STAFF_CLASSES.includes(staffClass)) throw Object.assign(new Error('Invalid staff class.'), { status: 400 });
    await ensureIncentive();
    const scheme = await getScheme(month);
    let finalizedAt = null;
    if (scheme) {
        const s = await pool.query('SELECT finalized_at FROM targets.staff_payout_runs WHERE scheme_id=$1 AND staff_class=$2', [scheme.id, staffClass]);
        finalizedAt = s.rows[0]?.finalized_at || null;
    }
    if (scheme && finalizedAt && !live) {
        const { rows } = await pool.query(
            'SELECT subject_key, emp_code, name, branch_id, branch_code, total, breakdown FROM targets.staff_payouts WHERE scheme_id=$1 AND staff_class=$2', [scheme.id, staffClass]);
        let mapped = rows.map((r) => ({
            rso_key: r.subject_key, emp_code: r.emp_code, name: r.name, branch_code: r.branch_code, branch_id: r.branch_id,
            total: Number(r.total), ...unpackPayoutBreakdown(r.breakdown),
        }));
        if (user?.role === 'user') mapped = [];                       // RSOs have no staff payout
        else if (!seesAllBranches(user)) {                            // BM/manager → own branch(es)
            const allow = allowedBranchIds(user);
            if (allow !== null) { const set = new Set(allow.map(Number)); mapped = mapped.filter((r) => set.has(Number(r.branch_id))); }
        }
        mapped.sort((a, b) => b.total - a.total);
        return { month: normMonth(month).slice(0, 7), scheme, locked: scheme.status === 'locked', staff_class: staffClass, finalized: true, finalized_at: finalizedAt, grandTotal: r2(mapped.reduce((a, r) => a + r.total, 0)), rows: mapped };
    }
    const liveData = await computeStaffPayout({ month, staffClass, user });
    return { ...liveData, finalized: false, finalized_at: finalizedAt };
};

/* ═══════════════════════════════════════════════════════════════════════
   SCORING (Phase 3) — monthly scorecard PARAMETER config per staff_class
   (rso / store_manager / floor_manager). Section 1 = %-based params, Section 2
   = value-based; each param: target, weightage, source (auto|manual), active.
   Plus a payout-slab ladder (TotalScore% → payout%). Params + weightages change
   monthly. CALCULATION is added later (owner will specify). Stored in
   targets.score_cards + targets.score_payout_slabs (score_applicability created
   for the per-param per-showroom step). See /docs/scoring.md. Tables on demand.
   ─────────────────────────────────────────────────────────────────── */
export const SCORE_CLASSES = ['rso', 'store_manager', 'floor_manager'];

let _scoringReady = null;
const ensureScoring = async () => {
    if (!_scoringReady) {
        _scoringReady = pool.query(`
            CREATE TABLE IF NOT EXISTS targets.score_cards (
                id SERIAL PRIMARY KEY,
                scheme_id INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
                staff_class TEXT NOT NULL, param_key TEXT NOT NULL, label TEXT NOT NULL,
                section SMALLINT NOT NULL DEFAULT 1, measure TEXT NOT NULL DEFAULT 'percent',
                source TEXT NOT NULL DEFAULT 'manual', source_key TEXT,
                target_value NUMERIC(20,8) DEFAULT 0, target_method TEXT NOT NULL DEFAULT 'pct',
                weightage NUMERIC(14,8) NOT NULL DEFAULT 0, is_active BOOLEAN NOT NULL DEFAULT TRUE,
                sort_order INTEGER NOT NULL DEFAULT 0,
                UNIQUE (scheme_id, staff_class, param_key));
            CREATE TABLE IF NOT EXISTS targets.score_payout_slabs (
                id SERIAL PRIMARY KEY,
                scheme_id INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
                staff_class TEXT NOT NULL, tier SMALLINT NOT NULL,
                up_to_pct NUMERIC(14,8), payout_pct NUMERIC(14,8) NOT NULL,
                UNIQUE (scheme_id, staff_class, tier));
            CREATE TABLE IF NOT EXISTS targets.score_applicability (
                scheme_id INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
                staff_class TEXT NOT NULL, param_key TEXT NOT NULL, branch_id INTEGER NOT NULL,
                is_applicable BOOLEAN NOT NULL DEFAULT TRUE,
                PRIMARY KEY (scheme_id, staff_class, param_key, branch_id));
            CREATE TABLE IF NOT EXISTS targets.score_manual (
                scheme_id INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
                staff_class TEXT NOT NULL, param_key TEXT NOT NULL, branch_id INTEGER NOT NULL,
                value NUMERIC(20,8),
                PRIMARY KEY (scheme_id, staff_class, param_key, branch_id));
            /* Same silent-rounding fix as the incentive tables (see
               ensureIncentive above): these are all admin-typed monthly config,
               and at NUMERIC(_,2)/(_,4) Postgres quietly rounded anything finer
               at Save — a 0.005 weightage came back 0.01. CREATE TABLE IF NOT
               EXISTS does not retype an existing column, so widen explicitly;
               guarded on numeric_scale, so it is a no-op once applied. */
            DO $score_scale$
            DECLARE c RECORD;
            BEGIN
                FOR c IN SELECT * FROM (VALUES
                    ('score_cards',        'weightage',    'NUMERIC(14,8)'),
                    ('score_cards',        'target_value', 'NUMERIC(20,8)'),
                    ('score_payout_slabs', 'up_to_pct',    'NUMERIC(14,8)'),
                    ('score_payout_slabs', 'payout_pct',   'NUMERIC(14,8)'),
                    ('score_manual',       'value',        'NUMERIC(20,8)')
                ) AS v(tbl, col, newtype)
                LOOP
                    IF EXISTS (SELECT 1 FROM information_schema.columns
                                WHERE table_schema='targets' AND table_name=c.tbl
                                  AND column_name=c.col AND numeric_scale < 8) THEN
                        EXECUTE format('ALTER TABLE targets.%I ALTER COLUMN %I TYPE %s', c.tbl, c.col, c.newtype);
                    END IF;
                END LOOP;
            END
            $score_scale$;
        `).catch((e) => { _scoringReady = null; throw e; });
    }
    return _scoringReady;
};

/* Owner spec (2026-06-13) from the SM/FM + RSO SCORING sheets. */
const scoreParam = (param_key, label, section, opts = {}) => ({
    param_key, label, section,
    measure: opts.measure || (section === 1 ? 'percent' : 'count'),
    source: opts.source || 'manual', source_key: opts.source_key || null,
    target_value: opts.target ?? 0, target_method: opts.method || (section === 1 ? 'pct' : 'flat'),
    weightage: opts.w ?? 0, is_active: (opts.w ?? 0) > 0,
});

const defaultScoring = (staffClass) => {
    const rso = staffClass === 'rso';
    const method = rso ? 'flat' : 'per_rso_multiple';   // Sec-2: RSO flat target; SM/FM = × Total RSO
    const params = [
        scoreParam('application_payment_share', 'Application Payment Share',          1, { source: 'auto', source_key: 'app_payment', target: rso ? 50 : 45, w: 7.5 }),
        scoreParam('store_target',              'Store Target',                       1, { source: 'auto', source_key: 'store_sale',  target: 90, w: 40 }),
        scoreParam('kitty_value',               'Kitty Achievement In Value',         1, { source: 'auto', source_key: 'kitty_value', target: 90, w: 10 }),
        scoreParam('bill_vs_bandhan',           'Bill Vs Bandhan Achievement In %',   1, { target: 30, w: 0 }),
        scoreParam('gap_ratio',                 'Gap Ratio %',                        1, { target: rso ? 19 : 18, w: 0 }),
        scoreParam('kitty_upsell',              'Kitty Upsell',                       1, { target: 60, w: 0 }),
        scoreParam('mystery_audit',             'Mystery Audit',                      1, { target: 75, w: 15 }),
        scoreParam('data_fill_rate',            'Data Fill Rate',                     1, { source: 'auto', source_key: 'data_fill', target: rso ? 75 : 70, w: 7.5 }),
        scoreParam('reference',                 'Reference',                          2, { source: 'auto', source_key: 'reference',     target: rso ? 25 : 22, method, w: 3 }),
        scoreParam('google_review',             'Google Review In Value',             2, { source: 'auto', source_key: 'google_review', target: rso ? 25 : 22, method, w: 10 }),
        scoreParam('celebration',               'Celebration (Birthday & Anniversary)', 2, { source: 'auto', source_key: 'celebration', target: rso ? 5 : 3,  method, w: 7 }),
    ];
    const slabs = [
        { up_to_pct: 90,     payout_pct: 90 },
        { up_to_pct: 100.99, payout_pct: 100 },
        { up_to_pct: 124.99, payout_pct: 110 },
        { up_to_pct: null,   payout_pct: 120 },
    ];
    return { params, slabs };
};

const loadScoringFor = async (schemeId, staffClass) => {
    const [pr, sl, ap, mn] = await Promise.all([
        pool.query(`SELECT param_key, label, section, measure, source, source_key, target_value, target_method, weightage, is_active
                      FROM targets.score_cards WHERE scheme_id=$1 AND staff_class=$2 ORDER BY section, sort_order, id`, [schemeId, staffClass]),
        pool.query(`SELECT up_to_pct, payout_pct FROM targets.score_payout_slabs WHERE scheme_id=$1 AND staff_class=$2 ORDER BY tier`, [schemeId, staffClass]),
        /* param_key '*' = whole-scorecard applicability per showroom; we store only the OFF branches. */
        pool.query(`SELECT branch_id FROM targets.score_applicability WHERE scheme_id=$1 AND staff_class=$2 AND param_key='*' AND is_applicable=false`, [schemeId, staffClass]),
        pool.query(`SELECT param_key, branch_id, value FROM targets.score_manual WHERE scheme_id=$1 AND staff_class=$2`, [schemeId, staffClass]),
    ]);
    const manual = {};
    for (const m of mn.rows) { (manual[m.param_key] ||= {})[m.branch_id] = m.value == null ? null : Number(m.value); }
    return {
        hasRows: pr.rows.length > 0,
        params: pr.rows.map((r) => ({
            param_key: r.param_key, label: r.label, section: r.section, measure: r.measure,
            source: r.source, source_key: r.source_key, target_value: Number(r.target_value),
            target_method: r.target_method, weightage: Number(r.weightage), is_active: r.is_active,
        })),
        slabs: sl.rows.map((s) => ({ up_to_pct: s.up_to_pct == null ? null : Number(s.up_to_pct), payout_pct: Number(s.payout_pct) })),
        showroom_off: ap.rows.map((r) => Number(r.branch_id)),
        manual,
    };
};

/** Scoring config for a month + class. Fallback: saved → last month → default
 *  (owner spec). Only super_admin/admin reach this (route-guarded). */
export const getScoringConfig = async ({ month, staffClass }) => {
    if (!SCORE_CLASSES.includes(staffClass)) throw Object.assign(new Error('Invalid staff class.'), { status: 400 });
    await ensureScoring();
    const scheme = await getScheme(month);
    const branches = (await pool.query(`SELECT id, code, name FROM branches ORDER BY code`)).rows;
    const shape = (d, source) => ({
        scheme: scheme || null, locked: scheme?.status === 'locked', staff_class: staffClass, source,
        params: d.params, slabs: d.slabs,
        branches, showroom_off: d.showroom_off || [],   // branch_ids where THIS class's scorecard is OFF
        manual: d.manual || {},                          // { param_key: { branch_id: value } } for manual params
    });
    if (scheme) { const raw = await loadScoringFor(scheme.id, staffClass); if (raw.hasRows) return shape(raw, 'saved'); }
    const prev = await getScheme(prevMonthKey(month));
    if (prev) { const raw = await loadScoringFor(prev.id, staffClass); if (raw.hasRows) return shape(raw, 'last_month'); }
    return shape(defaultScoring(staffClass), 'default');
};

/** Replace one class's scorecard params + payout slabs for a month (admin). */
export const saveScoringConfig = async ({ month, staffClass, payload = {}, user }) => {
    if (!SCORE_CLASSES.includes(staffClass)) throw Object.assign(new Error('Invalid staff class.'), { status: 400 });
    await ensureScoring();
    const scheme = await ensureScheme(month, user);
    assertEditable(scheme, user);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('DELETE FROM targets.score_cards        WHERE scheme_id=$1 AND staff_class=$2', [scheme.id, staffClass]);
        await client.query('DELETE FROM targets.score_payout_slabs WHERE scheme_id=$1 AND staff_class=$2', [scheme.id, staffClass]);
        await client.query(`DELETE FROM targets.score_applicability WHERE scheme_id=$1 AND staff_class=$2 AND param_key='*'`, [scheme.id, staffClass]);
        await client.query(`DELETE FROM targets.score_manual WHERE scheme_id=$1 AND staff_class=$2`, [scheme.id, staffClass]);
        let i = 0;
        for (const r of (payload.params || [])) {
            if (!r || !r.label || String(r.label).trim() === '') continue;
            const key = (r.param_key && String(r.param_key).trim()) || `custom_${i + 1}`;
            const w = Number(r.weightage) || 0;
            const active = r.is_active === undefined ? w > 0 : !!r.is_active;
            await client.query(
                `INSERT INTO targets.score_cards (scheme_id, staff_class, param_key, label, section, measure, source, source_key, target_value, target_method, weightage, is_active, sort_order)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
                 ON CONFLICT (scheme_id, staff_class, param_key) DO UPDATE SET
                    label=EXCLUDED.label, section=EXCLUDED.section, measure=EXCLUDED.measure, source=EXCLUDED.source, source_key=EXCLUDED.source_key,
                    target_value=EXCLUDED.target_value, target_method=EXCLUDED.target_method, weightage=EXCLUDED.weightage, is_active=EXCLUDED.is_active, sort_order=EXCLUDED.sort_order`,
                [scheme.id, staffClass, key, String(r.label).trim(), Number(r.section) === 2 ? 2 : 1, r.measure || 'percent',
                 r.source === 'auto' ? 'auto' : 'manual', r.source_key || null, Number(r.target_value) || 0, r.target_method || 'pct', w, active, i]);
            i++;
        }
        let tier = 1;
        for (const s of (payload.slabs || [])) {
            if (!s || s.payout_pct === '' || s.payout_pct == null) continue;
            await client.query(`INSERT INTO targets.score_payout_slabs (scheme_id, staff_class, tier, up_to_pct, payout_pct) VALUES ($1,$2,$3,$4,$5)`,
                [scheme.id, staffClass, tier++, (s.up_to_pct === '' || s.up_to_pct == null) ? null : Number(s.up_to_pct), Number(s.payout_pct)]);
        }
        /* Showroom on/off — store only the OFF branches (param_key '*'). */
        const off = [...new Set((payload.showroom_off || []).map(Number).filter((n) => Number.isFinite(n)))];
        for (const branchId of off) {
            await client.query(
                `INSERT INTO targets.score_applicability (scheme_id, staff_class, param_key, branch_id, is_applicable)
                 VALUES ($1,$2,'*',$3,false)
                 ON CONFLICT (scheme_id, staff_class, param_key, branch_id) DO UPDATE SET is_applicable=false`,
                [scheme.id, staffClass, branchId]);
        }
        /* Manual achievements (e.g. Mystery Audit) — { param_key: { branch_id: value } }. */
        for (const [pk, byBranch] of Object.entries(payload.manual || {})) {
            for (const [bid, val] of Object.entries(byBranch || {})) {
                if (val === '' || val == null) continue;
                await client.query(
                    `INSERT INTO targets.score_manual (scheme_id, staff_class, param_key, branch_id, value)
                     VALUES ($1,$2,$3,$4,$5)
                     ON CONFLICT (scheme_id, staff_class, param_key, branch_id) DO UPDATE SET value=EXCLUDED.value`,
                    [scheme.id, staffClass, pk, Number(bid), Number(val)]);
            }
        }
        await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
    finally { client.release(); }
    return getScoringConfig({ month, staffClass });
};

/* Last calendar day of the month that `pm` (YYYY-MM-01) falls in → 'YYYY-MM-DD'. */
const monthEndStr = (pm) => {
    const [y, m] = String(pm).slice(0, 7).split('-').map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();          // day 0 of next month = last of this
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
};

/** Phase-3 RSO SCORING — per-RSO scorecard for the month (owner spec
 *  2026-06-13). Reads the locked Scoring config (rso) + live actuals from each
 *  parameter's source, applies Score = (Actual ÷ (Base×Target%)) [Sec-1] or
 *  (Actual ÷ Target) [Sec-2] × Weightage; TotalScore% = Σ Score → payout slab.
 *  Showroom OFF (score_applicability '*') → that RSO is skipped. Store-level
 *  params (store sale / kitty / mystery audit) use the RSO's assigned showroom.
 *  Returns Map(rso_key → { params[], total_score_pct, payout_pct } | {skipped}). */
export const computeRsoScoring = async ({ month, user }) => {
    await ensureScoring();
    const cfg = await getScoringConfig({ month, staffClass: 'rso' });
    const params = (cfg.params || []).filter((p) => p.is_active);
    const slabs = [...(cfg.slabs || [])].sort((a, b) => (a.up_to_pct == null ? Infinity : Number(a.up_to_pct)) - (b.up_to_pct == null ? Infinity : Number(b.up_to_pct)));
    const payoutFor = (scorePct) => {
        for (const s of slabs) if (s.up_to_pct == null || scorePct <= Number(s.up_to_pct)) return Number(s.payout_pct);
        return slabs.length ? Number(slabs[slabs.length - 1].payout_pct) : 100;
    };
    const offSet = new Set((cfg.showroom_off || []).map(Number));
    const manual = cfg.manual || {};

    const pm = normMonth(month);
    const su = user?.role === 'user' ? { role: 'super_admin' } : user;
    const { salaries, targets } = await getRsoSaved({ month, user: su });
    /* per-RSO targets (rso_targets) — Kitty scores on the RSO's OWN kitty target,
       not the store's (owner 2026-06-14). */
    const rsoTgtMap = new Map();
    for (const t of targets) { const m = rsoTgtMap.get(t.rso_key) || {}; m[t.head_slug] = Number(t.resolved_value || 0); rsoTgtMap.set(t.rso_key, m); }

    const [collAct, appRows, storeActMap, storeTargets, kittyByRso, fillRows, refRows, gRows, celRows] = await Promise.all([
        /* App Payment BASE = the RSO's actual collection — computed the SAME way
           as the Collection achievement (SUM collection_value over the month),
           so a collection with NO collection-target still scores (owner rule). */
        collectionAchievement({ month }),
        pool.query(`SELECT rso_key, COALESCE(SUM(COALESCE((raw_row->>'APPCOLLECTION')::numeric,0)),0)::float app
                      FROM collections.daily_performance
                     WHERE collection_date >= $1 AND collection_date < ($1::date + INTERVAL '1 month') AND rso_key IS NOT NULL
                     GROUP BY rso_key`, [pm]).then((r) => r.rows).catch(() => []),
        storeAchievement({ month, user: su }),
        getStoreTargets({ month, user: su }),
        kittyAchievement({ month }).then((k) => k.byRso),
        crmDataFill.scoringActuals({ user: su, from: pm, to: monthEndStr(pm) }).then((d) => d.byRso || []).catch(() => []),
        pool.query(`SELECT rso_emp_code AS emp, COUNT(*)::int n FROM customer_reference.referrals WHERE ref_date>=$1 AND ref_date<($1::date + INTERVAL '1 month') GROUP BY rso_emp_code`, [pm]).then((r) => r.rows).catch(() => []),
        pool.query(`SELECT rso_emp_code AS emp, COUNT(*)::int n FROM google_reviews.reviews WHERE review_ts>=$1 AND review_ts<($1::date + INTERVAL '1 month') AND rso_emp_code IS NOT NULL GROUP BY rso_emp_code`, [pm]).then((r) => r.rows).catch(() => []),
        pool.query(`SELECT c.rso_emp_code AS emp, COUNT(*)::int n FROM crm.celebrations ce JOIN crm.customers c ON c.branch_id=ce.branch_id AND c.cust_id=ce.cust_id WHERE ce.celebrated=TRUE AND ce.photo_data IS NOT NULL AND ce.celebration_date>=$1 AND ce.celebration_date<($1::date + INTERVAL '1 month') GROUP BY c.rso_emp_code`, [pm]).then((r) => r.rows).catch(() => []),
    ]);

    const appByKey = new Map(appRows.map((r) => [r.rso_key, Number(r.app) || 0]));
    const stTarget = new Map();
    for (const t of storeTargets.rows) { const m = stTarget.get(t.branch_id) || {}; m[t.head_slug] = Number(t.resolved_value || 0); stTarget.set(t.branch_id, m); }
    const fillByEmp = new Map((fillRows || []).map((r) => [String(r.rso_emp_code), Number(r.fill_pct) || 0]));
    const refByEmp = new Map(refRows.map((r) => [String(r.emp), Number(r.n) || 0]));
    const gByEmp = new Map(gRows.map((r) => [String(r.emp), Number(r.n) || 0]));
    const celByEmp = new Map(celRows.map((r) => [String(r.emp), Number(r.n) || 0]));

    const out = new Map();
    for (const s of salaries) {
        const rk = s.rso_key;
        const emp = String(s.emp_code || '').trim();
        const bid = Number(s.branch_id);
        if (offSet.has(bid)) { out.set(rk, { skipped: true, reason: 'showroom_off' }); continue; }
        const sa = storeActMap.get(bid) || {};
        const tg = stTarget.get(bid) || {};
        const rsoTgt = rsoTgtMap.get(rk) || {};             // this RSO's own targets (Kitty uses own, not store)
        const collValue = Number(collAct.get(rk)) || 0;     // actual collection (identical to Collection achievement)
        const appColl   = appByKey.get(rk) || 0;            // APPCOLLECTION over the month

        const rows = [];
        let totalScore = 0;
        for (const p of params) {
            const w = Number(p.weightage) || 0;
            let actual = 0, base = null, ach = null;
            if (Number(p.section) === 2) {
                const target = Number(p.target_value) || 0;
                if (p.source_key === 'reference')        actual = refByEmp.get(emp) || 0;
                else if (p.source_key === 'google_review') actual = gByEmp.get(emp) || 0;
                else if (p.source_key === 'celebration')   actual = celByEmp.get(emp) || 0;
                else                                       actual = manual[p.param_key]?.[bid] ?? 0;
                ach = target > 0 ? (actual / target) * 100 : null;
                rows.push({ param_key: p.param_key, label: p.label, section: 2, weightage: w, target, actual: r2(actual), ach_pct: ach == null ? null : round1(ach), score: round1(((ach || 0) / 100) * w), source: p.source });
            } else {
                const tpct = Number(p.target_value) || 0;
                if (p.source_key === 'app_payment')      { base = collValue;                   actual = appColl; }
                else if (p.source_key === 'store_sale')  { base = Number(tg.sale) || 0;        actual = Number(sa.sale) || 0; }
                else if (p.source_key === 'kitty_value') { base = Number(rsoTgt.kitty) || 0;   actual = Number(kittyByRso.get(rk)) || 0; }
                else if (p.source_key === 'data_fill')   { base = 100;                         actual = fillByEmp.get(emp) || 0; }
                else                                     { base = 100;                         actual = manual[p.param_key]?.[bid] ?? 0; }   // manual (e.g. Mystery Audit)
                const targetVal = base * tpct / 100;
                ach = targetVal > 0 ? (actual / targetVal) * 100 : null;
                rows.push({ param_key: p.param_key, label: p.label, section: 1, weightage: w, target_pct: tpct, base: r2(base), actual: r2(actual), ach_pct: ach == null ? null : round1(ach), score: round1(((ach || 0) / 100) * w), source: p.source });
            }
            totalScore += ((ach || 0) / 100) * w;
        }
        const total_score_pct = round1(totalScore);
        out.set(rk, { skipped: false, params: rows, total_score_pct, payout_pct: payoutFor(total_score_pct) });
    }
    return out;
};

/** Phase-3 STAFF SCORING (store_manager / floor_manager) — store-level scorecard
 *  per showroom (the whole showroom's performance). Section-2 targets that use
 *  `per_rso_multiple` = (active RSO count in the showroom) × N ("Total RSO × 22").
 *  Returns Map(branch_id → { params[], total_score_pct, payout_pct } | {skipped}). */
export const computeStaffScoring = async ({ month, staffClass, user }) => {
    if (staffClass !== 'store_manager' && staffClass !== 'floor_manager') return new Map();
    await ensureScoring();
    const cfg = await getScoringConfig({ month, staffClass });
    const params = (cfg.params || []).filter((p) => p.is_active);
    const slabs = [...(cfg.slabs || [])].sort((a, b) => (a.up_to_pct == null ? Infinity : Number(a.up_to_pct)) - (b.up_to_pct == null ? Infinity : Number(b.up_to_pct)));
    const payoutFor = (s) => { for (const x of slabs) if (x.up_to_pct == null || s <= Number(x.up_to_pct)) return Number(x.payout_pct); return slabs.length ? Number(slabs[slabs.length - 1].payout_pct) : 100; };
    const offSet = new Set((cfg.showroom_off || []).map(Number));
    const manual = cfg.manual || {};
    const pm = normMonth(month);
    const su = user?.role === 'user' ? { role: 'super_admin' } : user;

    const [collRows, storeActMap, storeTargets, kittyBranch, fillShow, refRows, gRows, celRows, rsoCntRows] = await Promise.all([
        pool.query(`SELECT _branch_id bid, COALESCE(SUM(collection_value),0)::float total, COALESCE(SUM(COALESCE((raw_row->>'APPCOLLECTION')::numeric,0)),0)::float app
                      FROM collections.daily_performance WHERE collection_date>=$1 AND collection_date<($1::date + INTERVAL '1 month') AND _branch_id IS NOT NULL GROUP BY _branch_id`, [pm]).then((r) => r.rows).catch(() => []),
        storeAchievement({ month, user: su }),
        getStoreTargets({ month, user: su }),
        kittyAchievement({ month }).then((k) => k.byBranch),
        crmDataFill.scoringActuals({ user: su, from: pm, to: monthEndStr(pm) }).then((d) => d.byShowroom || []).catch(() => []),
        pool.query(`SELECT branch_id bid, COUNT(*)::int n FROM customer_reference.referrals WHERE ref_date>=$1 AND ref_date<($1::date + INTERVAL '1 month') GROUP BY branch_id`, [pm]).then((r) => r.rows).catch(() => []),
        pool.query(`SELECT branch_id bid, COUNT(*)::int n FROM google_reviews.reviews WHERE review_ts>=$1 AND review_ts<($1::date + INTERVAL '1 month') GROUP BY branch_id`, [pm]).then((r) => r.rows).catch(() => []),
        pool.query(`SELECT c.branch_id bid, COUNT(*)::int n FROM crm.celebrations ce JOIN crm.customers c ON c.branch_id=ce.branch_id AND c.cust_id=ce.cust_id WHERE ce.celebrated=TRUE AND ce.photo_data IS NOT NULL AND ce.celebration_date>=$1 AND ce.celebration_date<($1::date + INTERVAL '1 month') GROUP BY c.branch_id`, [pm]).then((r) => r.rows).catch(() => []),
        pool.query(`SELECT branch_id bid, COUNT(*)::int n FROM employees WHERE role='user' AND is_active=TRUE AND branch_id IS NOT NULL GROUP BY branch_id`).then((r) => r.rows).catch(() => []),
    ]);
    const collByBranch = new Map(collRows.map((r) => [Number(r.bid), r]));
    const stTarget = new Map();
    for (const t of storeTargets.rows) { const m = stTarget.get(t.branch_id) || {}; m[t.head_slug] = Number(t.resolved_value || 0); stTarget.set(t.branch_id, m); }
    const fillByBranch = new Map((fillShow || []).map((r) => [Number(r.branch_id), Number(r.fill_pct) || 0]));
    const refByBranch = new Map(refRows.map((r) => [Number(r.bid), Number(r.n) || 0]));
    const gByBranch = new Map(gRows.map((r) => [Number(r.bid), Number(r.n) || 0]));
    const celByBranch = new Map(celRows.map((r) => [Number(r.bid), Number(r.n) || 0]));
    const rsoCntByBranch = new Map(rsoCntRows.map((r) => [Number(r.bid), Number(r.n) || 0]));

    const branchIds = new Set([...stTarget.keys(), ...collByBranch.keys(), ...storeActMap.keys(), ...rsoCntByBranch.keys()].map(Number));
    const out = new Map();
    for (const bid of branchIds) {
        if (!bid) continue;
        if (offSet.has(bid)) { out.set(bid, { skipped: true, reason: 'showroom_off' }); continue; }
        const sa = storeActMap.get(bid) || {};
        const tg = stTarget.get(bid) || {};
        const coll = collByBranch.get(bid) || { total: 0, app: 0 };
        const rsoCount = rsoCntByBranch.get(bid) || 0;
        const rows = [];
        let totalScore = 0;
        for (const p of params) {
            const w = Number(p.weightage) || 0;
            let actual = 0, base = null, ach = null;
            if (Number(p.section) === 2) {
                const target = p.target_method === 'per_rso_multiple' ? rsoCount * (Number(p.target_value) || 0) : (Number(p.target_value) || 0);
                if (p.source_key === 'reference')        actual = refByBranch.get(bid) || 0;
                else if (p.source_key === 'google_review') actual = gByBranch.get(bid) || 0;
                else if (p.source_key === 'celebration')   actual = celByBranch.get(bid) || 0;
                else                                       actual = manual[p.param_key]?.[bid] ?? 0;
                ach = target > 0 ? (actual / target) * 100 : null;
                rows.push({ param_key: p.param_key, label: p.label, section: 2, weightage: w, target, actual: r2(actual), ach_pct: ach == null ? null : round1(ach), score: round1(((ach || 0) / 100) * w), source: p.source });
            } else {
                const tpct = Number(p.target_value) || 0;
                if (p.source_key === 'app_payment')      { base = Number(coll.total) || 0;       actual = Number(coll.app) || 0; }
                else if (p.source_key === 'store_sale')  { base = Number(tg.sale) || 0;          actual = Number(sa.sale) || 0; }
                else if (p.source_key === 'kitty_value') { base = Number(tg.kitty) || 0;         actual = Number(kittyBranch.get(bid)) || 0; }
                else if (p.source_key === 'data_fill')   { base = 100;                           actual = fillByBranch.get(bid) || 0; }
                else                                     { base = 100;                           actual = manual[p.param_key]?.[bid] ?? 0; }
                const tv = base * tpct / 100;
                ach = tv > 0 ? (actual / tv) * 100 : null;
                rows.push({ param_key: p.param_key, label: p.label, section: 1, weightage: w, target_pct: tpct, base: r2(base), actual: r2(actual), ach_pct: ach == null ? null : round1(ach), score: round1(((ach || 0) / 100) * w), source: p.source });
            }
            totalScore += ((ach || 0) / 100) * w;
        }
        const total_score_pct = round1(totalScore);
        out.set(bid, { skipped: false, params: rows, total_score_pct, payout_pct: payoutFor(total_score_pct) });
    }
    return out;
};

/* CSV template for special-tag upload (Main Category, Tag ID, Rate, Type). */
export const specialTagsTemplateCsv = () =>
    'Main Category,Tag ID,Rate,Type\n'
    + 'gold-plain,EXAMPLE-TAG-1,1,%\n'
    + 'diamond-jewellery,EXAMPLE-TAG-2,5000,₹\n'
    + 'pjws,EXAMPLE-TAG-3,2,%\n'
    + 'others,EXAMPLE-TAG-4,1.5,%\n';

/* Parse an uploaded CSV/XLSX of special tags → [{main_category,tag_id,rate,rate_type}]. */
export const parseSpecialTags = (buffer) => {
    const wb = XLSX.read(buffer, { type: 'buffer' });
    const data = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
    const pick = (row, names) => {
        for (const k of Object.keys(row)) if (names.includes(k.trim().toLowerCase())) return row[k];
        return '';
    };
    const out = [];
    for (const row of data) {
        const tag_id = String(pick(row, ['tag id', 'tag_id', 'tagid', 'tag'])).trim();
        if (!tag_id) continue;
        const rateRaw = pick(row, ['rate', 'value', 'incentive', 'amount', 'percent', '%']);
        const rate = Number(String(rateRaw).replace(/[,₹%\s]/g, ''));
        if (!Number.isFinite(rate)) continue;
        const typeRaw = String(pick(row, ['type', 'rate_type'])).trim().toLowerCase();
        let rate_type;
        if (typeRaw) rate_type = (typeRaw.includes('flat') || typeRaw.includes('₹') || typeRaw.includes('rs') || typeRaw === 'value' || typeRaw === 'amount') ? 'flat' : 'pct';
        else rate_type = String(rateRaw).includes('₹') ? 'flat' : 'pct';
        const main_category = String(pick(row, ['main category', 'main_category', 'category', 'maincat'])).trim() || null;
        out.push({ main_category, tag_id, rate, rate_type });
    }
    return out;
};

/* ═══════════════════════════════════════════════════════════════════════
   ACHIEVEMENT + DASHBOARD
   ═══════════════════════════════════════════════════════════════════════ */

/* Category slugs for the achievement filters, read from heads config.
   diamond → _main_category='diamond-jewellery'; antique(=PJWS) → 'pjws'. */
let _headFiltersCache = null;
let _headFiltersAt = 0;
const HEAD_FILTERS_TTL_MS = 5 * 60 * 1000;   // heads config is near-static
const headFilters = async () => {
    if (_headFiltersCache && Date.now() - _headFiltersAt < HEAD_FILTERS_TTL_MS) return _headFiltersCache;
    const { rows } = await pool.query(`SELECT slug, category_filter FROM targets.heads`);
    const out = { diamondSlug: 'diamond-jewellery', antiqueSlug: 'pjws' };
    for (const h of rows) {
        const f = h.category_filter || {};
        if (h.slug === 'diamond' && f._main_category) out.diamondSlug = f._main_category;
        if (h.slug === 'antique' && f._main_category) out.antiqueSlug = f._main_category;
    }
    _headFiltersCache = out; _headFiltersAt = Date.now();
    return out;
};

/** branch-scope clause for a `sales.transactions` query (bare, no alias). */
const salesBranchScope = (user, params) => {
    const allow = allowedBranchIds(user);
    if (allow === null) return '';
    if (!allow.length) return 'AND 1=0';
    params.push(allow);
    return `AND _branch_id = ANY($${params.length}::int[])`;
};

/** Per-branch actuals for the month (sale / diamond / antique). */
const storeAchievement = async ({ month, user }) => {
    const pm = normMonth(month);
    const { diamondSlug, antiqueSlug } = await headFilters();
    const params = [pm, diamondSlug, antiqueSlug];
    const scope = salesBranchScope(user, params);
    const { rows } = await pool.query(
        `SELECT _branch_id AS branch_id,
                COALESCE(SUM(finalsalepricewithtax), 0)::float AS sale,
                COALESCE(SUM(finalsalepricewithtax) FILTER (WHERE _main_category = $2), 0)::float AS diamond,
                COALESCE(SUM(finalsalepricewithtax) FILTER (WHERE _main_category = $3), 0)::float AS antique
           FROM sales.transactions
          WHERE sale_date >= $1 AND sale_date < ($1::date + INTERVAL '1 month')
            ${scope}
          GROUP BY _branch_id`,
        params,
    );
    const map = new Map();
    for (const r of rows) map.set(Number(r.branch_id), r);
    return map; // branch_id → {sale, diamond, antique}
};

/** Per-RSO actuals for the month, keyed by emp-code rso_key ('E:<code>'),
 *  summed across ALL branches (owner rule: track by emp code, RSO may move
 *  showroom mid-month). NOT branch-scoped — row visibility is enforced later
 *  via the RSO's assigned branch. rsonames without an emp code are ignored
 *  here (surfaced separately via listRsosMissingEmpCode). */
const rsoAchievement = async ({ month }) => {
    const pm = normMonth(month);
    const { diamondSlug, antiqueSlug } = await headFilters();
    const { rows } = await pool.query(
        `SELECT rsoname,
                COALESCE(SUM(finalsalepricewithtax), 0)::float AS sale,
                COALESCE(SUM(finalsalepricewithtax) FILTER (WHERE _main_category = $2), 0)::float AS diamond,
                COALESCE(SUM(finalsalepricewithtax) FILTER (WHERE _main_category = $3), 0)::float AS antique
           FROM sales.transactions
          WHERE sale_date >= $1 AND sale_date < ($1::date + INTERVAL '1 month')
            AND rsoname IS NOT NULL AND TRIM(rsoname) <> ''
          GROUP BY rsoname`,
        [pm, diamondSlug, antiqueSlug],
    );
    const map = new Map();
    for (const r of rows) {
        const key = rsoKeyOf(r.rsoname);
        if (!key) continue;                       // no emp code → skip (see alert)
        const cur = map.get(key) || { sale: 0, diamond: 0, antique: 0 };
        cur.sale += Number(r.sale || 0);
        cur.diamond += Number(r.diamond || 0);
        cur.antique += Number(r.antique || 0);
        map.set(key, cur);
    }
    return map;
};

/** Collection actuals for the month by emp-code rso_key, summed across all
 *  branches (RSO may move). Source = collections.daily_performance (COLLECTION).
 *  Guarded: returns empty if the collections schema isn't migrated yet. */
const collectionAchievement = async ({ month }) => {
    const pm = normMonth(month);
    const map = new Map();
    try {
        const { rows } = await pool.query(
            `SELECT rso_key, COALESCE(SUM(collection_value), 0)::float AS v
               FROM collections.daily_performance
              WHERE collection_date >= $1 AND collection_date < ($1::date + INTERVAL '1 month')
                AND rso_key IS NOT NULL
              GROUP BY rso_key`,
            [pm],
        );
        for (const r of rows) map.set(r.rso_key, Number(r.v || 0));
    } catch (e) {
        if (e.code !== '42P01') console.warn('[targets] collectionAchievement:', e.message);  // 42P01 = table not yet created
    }
    return map;
};

/** Kitty actuals for the month = GROSS NEW value total (owner rule 2026-06-09).
 *  Source = kitty.monthly_performance (SP_RSO-Wise-New-AND-PreMatured-Reports_HO,
 *  scheme-wise New+Pre, per-scheme pre-matured cutoffs). Achievement uses
 *  new_value_total (gross NEW, cutoff-independent); pre-matured is stored for
 *  the incentive layer but does NOT reduce the achievement number.
 *  Returns byRso (emp-code key, across branches) and byBranch (showroom kitty).
 *  Falls back to the legacy collections.new_enrollment ONLY if the kitty
 *  schema isn't migrated yet (42P01), so nothing regresses pre-migration. */
const kittyAchievement = async ({ month }) => {
    const pm = normMonth(month);
    const byRso = new Map(), byBranch = new Map();
    const accumulate = (rows) => {
        for (const r of rows) {
            const v = Number(r.v || 0);
            if (r.rso_key) byRso.set(r.rso_key, (byRso.get(r.rso_key) || 0) + v);
            if (r._branch_id != null) byBranch.set(Number(r._branch_id), (byBranch.get(Number(r._branch_id)) || 0) + v);
        }
    };
    try {
        const { rows } = await pool.query(
            `SELECT rso_key, _branch_id, COALESCE(SUM(new_value_total), 0)::float AS v
               FROM kitty.monthly_performance
              WHERE period_month = $1
              GROUP BY rso_key, _branch_id`,
            [pm],
        );
        accumulate(rows);
    } catch (e) {
        if (e.code === '42P01') {
            // kitty schema not migrated yet → legacy source so we don't regress.
            try {
                const { rows } = await pool.query(
                    `SELECT rso_key, _branch_id, COALESCE(SUM(new_enrollment), 0)::float AS v
                       FROM collections.daily_performance
                      WHERE collection_date >= $1 AND collection_date < ($1::date + INTERVAL '1 month')
                      GROUP BY rso_key, _branch_id`,
                    [pm],
                );
                accumulate(rows);
            } catch (e2) {
                if (e2.code !== '42P01') console.warn('[targets] kittyAchievement (legacy):', e2.message);
            }
        } else {
            console.warn('[targets] kittyAchievement:', e.message);
        }
    }
    return { byRso, byBranch };
};

const pct = (actual, target) => (target > 0 ? Math.round((actual / target) * 1000) / 10 : null);

/** Target vs Achievement for a month, role-scoped. */
export const getDashboard = async ({ month, user }) => {
    const scheme = await getScheme(month);
    const useAch = !!scheme;

    /* All dashboard reads run CONCURRENTLY. The DB is remote, so the old
       ~10 sequential round-trips (each ~50-150ms of network latency)
       dominated load time — the queries themselves are sub-millisecond.
       `scheme` is passed down so the store/RSO loaders don't re-fetch it. */
    const [storeT, storeAct, kittyAct, rsoSaved, rsoAct, collAct] = await Promise.all([
        getStoreTargets({ month, user, scheme }),
        useAch ? storeAchievement({ month, user })   : new Map(),
        useAch ? kittyAchievement({ month })         : { byRso: new Map(), byBranch: new Map() },
        getRsoSaved({ month, user, scheme }),
        useAch ? rsoAchievement({ month })           : new Map(),
        useAch ? collectionAchievement({ month })    : new Map(),
    ]);

    /* ── stores (a head may have multiple tiers) ── */
    const storeRows = storeT.rows;
    const storeByBranch = new Map();
    for (const t of storeRows) {
        const b = storeByBranch.get(t.branch_id) || {
            branch_id: t.branch_id, branch_code: t.branch_code, branch_name: t.branch_name, heads: {},
        };
        const act = storeAct.get(Number(t.branch_id)) || {};
        const pending = false;                                       // kitty now live (new_enrollment)
        const actual = t.head_slug === 'kitty'
            ? Number(kittyAct.byBranch.get(Number(t.branch_id)) ?? 0)
            : Number(act[t.head_slug] ?? 0);
        const totalSale = Number(act.sale || 0);
        const isRatio = t.method === 'ratio_of_total_sale';
        /* % target → measure against ACTUAL total sale (owner: "% me total
           sales ka ratio"); ₹ target → measure against the entered ₹. */
        const target = isRatio
            ? Math.round((Number(t.param) / 100) * totalSale)   // effective ₹ at actual total sale
            : Number(t.resolved_value ?? 0);
        const actualRatio = (isRatio && !pending && totalSale > 0)
            ? Math.round((actual / totalSale) * 1000) / 10 : null;   // diamond's % of actual sale
        const achievement_pct = (pending || actual == null) ? null : pct(actual, target);
        const tier = {
            tier: t.tier, method: t.method, param: Number(t.param), is_ratio: isRatio,
            target, actual, actual_ratio: actualRatio, achievement_pct,
        };
        const head = b.heads[t.head_slug];
        if (head) {
            head.tiers.push(tier);
        } else {
            // first (primary) tier carries the flat fields the dashboard/footer read
            b.heads[t.head_slug] = {
                method: t.method, param: Number(t.param), is_ratio: isRatio,
                target, actual, actual_ratio: actualRatio, achievement_pct, pending, tiers: [tier],
            };
        }
        storeByBranch.set(t.branch_id, b);
    }

    /* ── Showrooms that traded but have NO target row ──────────────────
       storeByBranch is built purely from targets.store_targets, so a
       showroom nobody has set a target for simply does not exist here —
       and its actuals, which THIS function already computed a few lines
       up, are silently discarded. Live example 2026-08: N18 booked
       Rs 51,78,084 and the Aug scheme has rows for 6 branches, so that
       revenue counted towards nothing and never appeared in the roll-up.

       They are added back with target 0 and state 'not-set', so the
       screen shows the real money alongside an explicit "no target set"
       rather than pretending the showroom does not exist. Deliberately
       NOT auto-seeded with a copied target — a copied number silently
       becomes the baseline every variance report is measured against.
       Roster-driven and floored at active_since, so a showroom that had
       not opened during the scheme month is not listed either. */
    try {
        const allowIds = allowedBranchIds(user);
        /* Month end computed in SQL so a 30-day month never yields an
           invalid date. $1 is the 1st of the scheme month. */
        const { rows: rosterRows } = await pool.query(
            `SELECT v.id, v.code, v.name
               FROM core.v_active_branches v
              WHERE v.is_active = TRUE
                AND v.active_since IS NOT NULL
                AND v.active_since < (date_trunc('month', $1::date) + INTERVAL '1 month')
                ${allowIds !== null ? 'AND v.id = ANY($2::int[])' : ''}`,
            /* normMonth already returns the 1st of the month as YYYY-MM-DD. */
            allowIds !== null
                ? [normMonth(month), allowIds]
                : [normMonth(month)],
        );
        if (allowIds !== null && !allowIds.length) rosterRows.length = 0;
        for (const r of rosterRows) {
            if (storeByBranch.has(r.id)) continue;
            const act = storeAct.get(Number(r.id)) || {};
            const kitty = Number(kittyAct.byBranch.get(Number(r.id)) ?? 0);
            const anyActual = Number(act.sale || 0) > 0 || kitty > 0;
            const heads = {};
            for (const slug of ['sale', 'diamond', 'antique', 'kitty']) {
                const actual = slug === 'kitty' ? kitty : Number(act[slug] ?? 0);
                if (!actual) continue;
                heads[slug] = {
                    method: null, param: 0, is_ratio: false,
                    target: 0, actual, actual_ratio: null,
                    achievement_pct: null,       // null, never 0% — there is no target to be 0% of
                    pending: false, state: 'not-set', tiers: [],
                };
            }
            storeByBranch.set(r.id, {
                branch_id: r.id, branch_code: r.code, branch_name: r.name,
                state: 'not-set', has_actuals: anyActual, heads,
            });
        }
    } catch (err) {
        /* Never fail the whole dashboard over the extra rows. */
        console.warn('[targets] could not add target-less showrooms:', err.message);
    }

    /* ── Multi-tier heads → show the ACTIVE tier ──
       Diamond (9/10/11/12.5%), Antique (27/28.5/30/33%), and any future
       multi-tier head (e.g. Sale): the tile should chase the LOWEST target
       not yet achieved; once every tier is met, the HIGHEST. We point the
       flat head fields (which the tile, KPI and footer all read) at that
       active tier and keep the full sorted ladder for the UI. */
    for (const b of storeByBranch.values()) {
        for (const head of Object.values(b.heads)) {
            const tiers = head.tiers || [];
            const actual = Number(head.actual || 0);
            head.tier_count = tiers.length || 1;
            head.tiers_met  = tiers.filter((t) => t.target > 0 && actual >= t.target).length;
            if (tiers.length < 2) { head.active_tier = tiers[0]?.tier ?? 1; continue; }

            const sorted = [...tiers].sort((x, y) => x.target - y.target);
            const active = sorted.find((t) => !(t.target > 0 && actual >= t.target)) || sorted[sorted.length - 1];
            head.tiers          = sorted;            // ascending for the ladder
            head.active_tier    = active.tier;
            head.method         = active.method;
            head.param          = active.param;
            head.is_ratio       = active.is_ratio;
            head.target         = active.target;
            head.actual_ratio   = active.actual_ratio;
            head.achievement_pct = active.achievement_pct;
        }
    }

    /* ── RSOs (identity = emp code; achievement summed across branches) ──
       salaries/targets + rsoAct + collAct were fetched above in parallel. */
    const { salaries, targets } = rsoSaved;
    const tgtByRso = new Map();           // rso_key → { head: {…} }
    for (const t of targets) {
        const m = tgtByRso.get(t.rso_key) || {};
        m[t.head_slug] = t;
        tgtByRso.set(t.rso_key, m);
    }
    let rsoRows = salaries.map((s) => {
        const act = rsoAct.get(s.rso_key) || {};
        const heads = {};
        const headTargets = tgtByRso.get(s.rso_key) || {};
        for (const slug of ['sale', 'diamond', 'antique', 'kitty', 'collection']) {
            const t = headTargets[slug];
            if (!t) continue;
            const pending = false;                                       // kitty + collection both live now
            const actual =
                slug === 'collection' ? Number(collAct.get(s.rso_key) ?? 0)
                : slug === 'kitty' ? Number(kittyAct.byRso.get(s.rso_key) ?? 0)
                : Number(act[slug] ?? 0);
            const target = Number(t.resolved_value ?? 0);
            heads[slug] = {
                method: t.method, multiple: t.multiple == null ? null : Number(t.multiple),
                target, actual, achievement_pct: actual == null ? null : pct(actual, target),
                pending,
            };
        }
        return {
            branch_id: s.branch_id, branch_code: s.branch_code, branch_name: s.branch_name,
            user_exists: s.user_exists,
            rso_key: s.rso_key, rso_name: s.rso_name, emp_code: s.emp_code,
            salary: Number(s.salary), heads,
        };
    });

    /* Manager / branch_manager → only salespeople ADDED as users (with a
       showroom assigned). Admin sees everyone (they do the adding). */
    if (!seesAllBranches(user)) {
        rsoRows = rsoRows.filter((r) => r.user_exists);
    }
    /* 'user' role → only their own RSO line (match by emp code). */
    if (user?.role === 'user') {
        const myKey = keyFromEmpCode(user.emp_code);
        rsoRows = myKey ? rsoRows.filter((r) => r.rso_key === myKey) : [];
    }

    /* 'user' role sees their OWN showroom (full branch data, branch-scoped) +
     * only their own RSO line (rsoRows already filtered above). */
    return {
        scheme,
        stores: [...storeByBranch.values()].sort((a, b) => (a.branch_code || '').localeCompare(b.branch_code || '')),
        rsos: rsoRows.sort((a, b) =>
            (a.branch_code || '').localeCompare(b.branch_code || '') || (a.rso_name || '').localeCompare(b.rso_name || '')),
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   COPY LAST MONTH  (targets + salaries + multiples → new month, recomputed)
   ═══════════════════════════════════════════════════════════════════════ */
export const copyScheme = async ({ fromMonth, toMonth, user }) => {
    const src = await getScheme(fromMonth);
    if (!src) throw Object.assign(new Error('Source month has no scheme to copy.'), { status: 404 });
    const dest = await ensureScheme(toMonth, user);
    assertEditable(dest, user);
    const allow = allowedBranchIds(user);
    const scopeVals = allow === null ? null : (allow.length ? allow : [-1]);

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query(`UPDATE targets.schemes SET copied_from = $2, updated_at = NOW() WHERE id = $1`,
            [dest.id, src.id]);

        const branchClause = scopeVals ? `AND branch_id = ANY($3::int[])` : '';
        const p = scopeVals ? [dest.id, src.id, scopeVals] : [dest.id, src.id];

        await client.query(
            `INSERT INTO targets.store_targets (scheme_id, branch_id, head_slug, tier, method, param, resolved_value, note)
             SELECT $1, branch_id, head_slug, tier, method, param, resolved_value, note
               FROM targets.store_targets WHERE scheme_id = $2 ${branchClause}
             ON CONFLICT (scheme_id, branch_id, head_slug, tier) DO NOTHING`, p);
        await client.query(
            `INSERT INTO targets.rso_salary (scheme_id, branch_id, rso_key, rso_name, emp_code, salary)
             SELECT $1, branch_id, rso_key, rso_name, emp_code, salary
               FROM targets.rso_salary WHERE scheme_id = $2 ${branchClause}
             ON CONFLICT (scheme_id, branch_id, rso_key) DO NOTHING`, p);
        await client.query(
            `INSERT INTO targets.rso_targets (scheme_id, branch_id, rso_key, head_slug, method, multiple, param, resolved_value, note)
             SELECT $1, branch_id, rso_key, head_slug, method, multiple, param, resolved_value, note
               FROM targets.rso_targets WHERE scheme_id = $2 ${branchClause}
             ON CONFLICT (scheme_id, branch_id, rso_key, head_slug) DO NOTHING`, p);

        await client.query('COMMIT');
    } catch (e) {
        await client.query('ROLLBACK');
        throw e;
    } finally {
        client.release();
    }
    return getScheme(toMonth);
};

/** Admin: wipe a month's targets to start fresh. scope = 'rso' | 'store'. */
export const clearTargets = async ({ month, scope, user }) => {
    if (!ADMIN_ROLES.includes(user?.role))
        throw Object.assign(new Error('Only an admin can clear targets.'), { status: 403 });
    const scheme = await getScheme(month);
    if (!scheme) return { cleared: 0 };
    if (scope === 'rso') {
        await pool.query(`DELETE FROM targets.rso_targets WHERE scheme_id = $1`, [scheme.id]);
        const r = await pool.query(`DELETE FROM targets.rso_salary WHERE scheme_id = $1`, [scheme.id]);
        return { cleared: r.rowCount };
    }
    if (scope === 'store') {
        const r = await pool.query(`DELETE FROM targets.store_targets WHERE scheme_id = $1`, [scheme.id]);
        return { cleared: r.rowCount };
    }
    throw Object.assign(new Error('Invalid scope (rso | store).'), { status: 400 });
};

export const listHeads = async () => {
    const { rows } = await pool.query(
        `SELECT slug, label, source, category_filter, value_basis, sort_order
           FROM targets.heads WHERE is_active ORDER BY sort_order`);
    return rows;
};

/** Branches the user may set/view targets for. */
export const listBranches = async (user) => {
    const allow = allowedBranchIds(user);
    const params = [];
    let where = 'WHERE is_active';
    if (allow !== null) {
        if (!allow.length) return [];
        params.push(allow);
        where += ` AND id = ANY($1::int[])`;
    }
    const { rows } = await pool.query(
        `SELECT id, code, name FROM core.branches ${where} ORDER BY code`, params);
    return rows;
};

/* ═══════════════════════════════════════════════════════════════════════
   EXCEL — template download + import (both Showroom & RSO).
   Backend uses the `xlsx` dep (no new frontend dep). Imports route through
   the same saveStoreTargets / saveRsoTargets validators (scope, lock, etc.).
   ═══════════════════════════════════════════════════════════════════════ */

const HEAD_LABEL_TO_SLUG = {
    'sale': 'sale', 'diamond': 'diamond',
    'antique': 'antique', 'antique/pjws': 'antique', 'pjws': 'antique', 'kitty': 'kitty',
};
const slugFromLabel  = (s) => HEAD_LABEL_TO_SLUG[String(s || '').trim().toLowerCase()] || null;
const methodFromUnit = (u) => (String(u || '').includes('%') ? 'ratio_of_total_sale' : 'absolute');
const xlsxBuffer = (aoa, sheetName) => {
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, sheetName);
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
};

export const buildStoreTemplate = async (user) => {
    const branches = await listBranches(user);
    const heads = [['Sale', '₹'], ['Diamond', '%'], ['Antique/PJWS', '%'], ['Kitty', '₹']];
    const aoa = [['Showroom Code', 'Showroom', 'Head', 'Unit (₹ or %)', 'Value']];
    for (const b of branches) for (const [label, unit] of heads) aoa.push([b.code, b.name || b.code, label, unit, '']);
    return xlsxBuffer(aoa, 'Showroom Targets');
};

export const importStoreTemplate = async ({ month, buffer, user }) => {
    const wb = XLSX.read(buffer, { type: 'buffer' });
    const data = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
    const branches = await listBranches(user);
    const byCode = new Map(branches.map((b) => [String(b.code).toUpperCase(), b.id]));
    const rows = [];
    for (const r of data) {
        const branchId = byCode.get(String(r['Showroom Code'] || r['Showroom'] || '').trim().toUpperCase());
        const slug = slugFromLabel(r['Head']);
        const val = r['Value'];
        if (!branchId || !slug || val === '' || val == null) continue;
        rows.push({ branch_id: branchId, head_slug: slug,
            method: methodFromUnit(r['Unit (₹ or %)'] ?? r['Unit']), param: Number(val) });
    }
    if (!rows.length) throw Object.assign(new Error('No valid rows found in the file.'), { status: 400 });
    await saveStoreTargets({ month, rows, user });
    return { imported: rows.length };
};

export const buildRsoTemplate = async ({ month, user }) => {
    const grid = await getRsoGrid({ month, user, page: 1, perPage: 10000 });
    /* Kitty Periods = month-level setting (÷K), pre-filled on every row for
       visibility — the import reads the FIRST filled value. Same source the
       engine uses (saved → last month → default). */
    const cfg = await getIncentiveConfig({ month });
    const kPeriods = Math.max(1, Math.trunc(Number(cfg.settings?.kitty_periods_count) || 1));
    const aoa = [['Emp Code', 'RSO Name', 'Branch Code', 'Salary', 'Sale x', 'Diamond x', 'Antique/PJWS x', 'Kitty x', 'Collection (Rs)', 'Kitty Periods (1=month)']];
    for (const r of grid.rows) aoa.push([
        r.emp_code || '', r.rso_name || '', r.branch_code || '', r.salary || '',
        r.heads.sale?.multiple ?? '', r.heads.diamond?.multiple ?? '',
        r.heads.antique?.multiple ?? '', r.heads.kitty?.multiple ?? '', r.heads.collection?.param ?? '',
        kPeriods,
    ]);
    return xlsxBuffer(aoa, 'RSO Targets');
};

export const importRsoTemplate = async ({ month, buffer, user }) => {
    const wb = XLSX.read(buffer, { type: 'buffer' });
    const data = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
    const branches = await listBranches(user);
    const byCode = new Map(branches.map((b) => [String(b.code).toUpperCase(), b.id]));
    const m = (v) => (v === '' || v == null ? null : Number(v));
    const rows = [];
    let kPeriods = null;   // month-level: first filled "Kitty Periods" cell wins
    for (const r of data) {
        const kp = m(r['Kitty Periods (1=month)'] ?? r['Kitty Periods']);
        if (kPeriods == null && kp != null && Number.isFinite(kp) && kp >= 1) kPeriods = Math.min(10, Math.trunc(kp));
        const emp = r['Emp Code'];
        if (emp === '' || emp == null) continue;
        const heads = [];
        if (m(r['Sale x']) != null)         heads.push({ head_slug: 'sale',    method: 'salary_multiple', multiple: m(r['Sale x']) });
        if (m(r['Diamond x']) != null)      heads.push({ head_slug: 'diamond', method: 'salary_multiple', multiple: m(r['Diamond x']) });
        if (m(r['Antique/PJWS x']) != null) heads.push({ head_slug: 'antique',    method: 'salary_multiple', multiple: m(r['Antique/PJWS x']) });
        if (m(r['Kitty x']) != null)        heads.push({ head_slug: 'kitty',      method: 'salary_multiple', multiple: m(r['Kitty x']) });
        if (m(r['Collection (Rs)']) != null) heads.push({ head_slug: 'collection', method: 'absolute',        param: m(r['Collection (Rs)']) });
        rows.push({ emp_code: emp, rso_name: r['RSO Name'],
            branch_id: byCode.get(String(r['Branch Code'] || '').trim().toUpperCase()) ?? null,
            salary: m(r['Salary']) || 0, heads });
    }
    if (!rows.length) throw Object.assign(new Error('No valid rows found in the file.'), { status: 400 });
    await saveRsoTargets({ month, rows, user });
    /* Month-level kitty periods rides the same upload (owner 2026-07-05:
       "CSV me bhi setup") — only the ONE settings column is touched. */
    if (kPeriods != null) {
        await ensureIncentive();
        const scheme = await ensureScheme(month, user);
        await pool.query(
            `INSERT INTO targets.incentive_settings (scheme_id, kitty_periods_count, updated_by)
             VALUES ($1, $2, $3)
             ON CONFLICT (scheme_id) DO UPDATE
                SET kitty_periods_count = EXCLUDED.kitty_periods_count,
                    updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
            [scheme.id, kPeriods, user?.email || user?.id || null]);
    }
    return { imported: rows.length, kitty_periods: kPeriods };
};

/* ═══════════════════════════════════════════════════════════════════════
   INCENTIVE PAYOUT — compute each RSO's ₹ incentive from config + actuals.
   Per RSO per head: achievement → slab; store gates drop slabs; special tags
   REPLACE the slab on their value; tag<threshold bonus adds %; kitty negative
   net is deducted. See /docs/target-vs-achievement.md §5.
   ═══════════════════════════════════════════════════════════════════════ */
const HEAD_CAT = { diamond: 'diamond-jewellery', antique: 'pjws', 'gold-plain': 'gold-plain', others: 'others' };
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;

/** Kitty NET value (new − pre-matured) per emp-code rso_key — incentive base. */
const kittyNetByRso = async ({ month }) => {
    const pm = normMonth(month);
    const map = new Map();
    try {
        const { rows } = await pool.query(
            `SELECT rso_key, COALESCE(SUM(net_value_total), 0)::float AS v
               FROM kitty.monthly_performance WHERE period_month = $1 AND rso_key IS NOT NULL GROUP BY rso_key`, [pm]);
        for (const r of rows) map.set(r.rso_key, Number(r.v || 0));
    } catch (e) { if (e.code !== '42P01') console.warn('[targets] kittyNet:', e.message); }
    return map;
};

/** Kitty NET value (new − pre-matured) per SHOWROOM (_branch_id) — store-manager
 *  incentive base (owner 2026-06-28: SM kitty paid on net, showroom-wise, like RSO). */
const kittyNetByBranch = async ({ month }) => {
    const pm = normMonth(month);
    const map = new Map();
    try {
        const { rows } = await pool.query(
            `SELECT _branch_id, COALESCE(SUM(net_value_total), 0)::float AS v
               FROM kitty.monthly_performance WHERE period_month = $1 AND _branch_id IS NOT NULL GROUP BY _branch_id`, [pm]);
        for (const r of rows) map.set(Number(r._branch_id), Number(r.v || 0));
    } catch (e) { if (e.code !== '42P01') console.warn('[targets] kittyNetBranch:', e.message); }
    return map;
};

/* ─── RSO kitty PERIODS (kitty.period_performance; K ≥ 2 months only) ───
   kitty_periods_count K splits the month into K day-windows; the sync
   pipeline (kitty.service.js) fills the table. These readers stay pure
   Postgres, 42P01-guarded like every other kitty reader here. */

/** Pure twin of computePeriodWindows in kitty.service.js — keep identical.
 *  pm = 'YYYY-MM-01'. floor(days/K) per window, remainder days +1 on the
 *  LAST windows (July K=3 → 1-10, 11-20, 21-31). */
const kittyPeriodWindows = (pm, K) => {
    const ym = pm.slice(0, 7);
    const [y, m] = ym.split('-').map(Number);
    const totalDays = new Date(y, m, 0).getDate();
    const k = Math.max(1, Math.min(Math.trunc(Number(K) || 1), totalDays));
    const base = Math.floor(totalDays / k);
    const rem = totalDays - base * k;
    const windows = [];
    let day = 1;
    for (let i = 1; i <= k; i++) {
        const len = base + (i > k - rem ? 1 : 0);
        const from = day, to = Math.min(totalDays, day + len - 1);
        windows.push({ no: i, from, to, days: to - from + 1,
            start: `${ym}-${String(from).padStart(2, '0')}`, end: `${ym}-${String(to).padStart(2, '0')}` });
        day = to + 1;
    }
    return windows;
};

/** Stored windows for the month → Map(period_no → {start, end, rows}).
 *  Used to detect stale/mismatched period data (K changed mid-month, sync
 *  not caught up) so the engine can fall back to the monthly path. */
const kittyStoredWindows = async ({ month }) => {
    const pm = normMonth(month);
    const map = new Map();
    try {
        const { rows } = await pool.query(
            `SELECT period_no, MIN(period_start)::text AS s, MIN(period_end)::text AS e, COUNT(*)::int AS n
               FROM kitty.period_performance WHERE period_month = $1 GROUP BY period_no`, [pm]);
        for (const r of rows) map.set(Number(r.period_no), { start: r.s, end: r.e, rows: Number(r.n) });
    } catch (e) { if (e.code !== '42P01') console.warn('[targets] kittyStoredWindows:', e.message); }
    return map;
};

/** Per-RSO per-period gross/net → Map(rso_key → Map(period_no → {gross, net})). */
const kittyPeriodsByRso = async ({ month }) => {
    const pm = normMonth(month);
    const map = new Map();
    try {
        const { rows } = await pool.query(
            `SELECT rso_key, period_no,
                    COALESCE(SUM(new_value_total), 0)::float AS gross,
                    COALESCE(SUM(net_value_total), 0)::float AS net
               FROM kitty.period_performance
              WHERE period_month = $1 AND rso_key IS NOT NULL
              GROUP BY rso_key, period_no`, [pm]);
        for (const r of rows) {
            const inner = map.get(r.rso_key) || new Map();
            inner.set(Number(r.period_no), { gross: Number(r.gross) || 0, net: Number(r.net) || 0 });
            map.set(r.rso_key, inner);
        }
    } catch (e) { if (e.code !== '42P01') console.warn('[targets] kittyPeriodsByRso:', e.message); }
    return map;
};

/** Per (rso_key, main_category): total sale, special-tag sale + payout, and the
 *  non-special final-sale value of items whose TAG ID (numeric) <= the tag-bonus
 *  threshold (the tag-bonus pays bonus_pct of THIS value, per owner 2026-06-28). */
const categorySplit = async ({ month, schemeId, tagThresholds }) => {
    const pm = normMonth(month);
    const map = new Map();
    const { rows } = await pool.query(
        `WITH base AS (
            SELECT NULLIF(COALESCE((regexp_match(rsoname,'(\\d+)\\s*$'))[1],(regexp_match(rsoname,'^\\s*(\\d+)'))[1]),'')::int AS emp,
                   _main_category AS cat, finalsalepricewithtax AS amt, tagid
              FROM sales.transactions
             WHERE sale_date >= $1 AND sale_date < ($1::date + INTERVAL '1 month')
               AND rsoname IS NOT NULL AND TRIM(rsoname) <> ''
         )
         SELECT 'E:'||b.emp AS rso_key, b.cat AS main_category,
                COALESCE(SUM(b.amt),0)::float AS total_sale,
                COALESCE(SUM(b.amt) FILTER (WHERE st.tag_id IS NOT NULL),0)::float AS special_sale,
                COALESCE(SUM(b.amt * st.rate/100.0) FILTER (WHERE st.tag_id IS NOT NULL AND st.rate_type='pct'),0)::float AS special_pct_pay,
                COALESCE(SUM(st.rate) FILTER (WHERE st.tag_id IS NOT NULL AND st.rate_type='flat'),0)::float AS special_flat_pay,
                COALESCE(SUM(b.amt) FILTER (WHERE st.tag_id IS NULL AND b.amt > 0 AND b.tagid ~ '^[0-9]+$' AND b.tagid::numeric <= COALESCE(($3::jsonb ->> b.cat)::numeric, 0)),0)::float AS sub_tag
           FROM base b
           LEFT JOIN targets.incentive_special_tags st
             ON st.scheme_id = $2 AND st.tag_id = b.tagid::text AND (st.main_category IS NULL OR st.main_category = b.cat)
          WHERE b.emp IS NOT NULL
          GROUP BY b.emp, b.cat`,
        [pm, schemeId || 0, JSON.stringify(tagThresholds || {})]);
    for (const r of rows) {
        if (!map.has(r.rso_key)) map.set(r.rso_key, {});
        map.get(r.rso_key)[r.main_category] = {
            total: Number(r.total_sale) || 0, special: Number(r.special_sale) || 0,
            specialPct: Number(r.special_pct_pay) || 0, specialFlat: Number(r.special_flat_pay) || 0,
            subTag: Number(r.sub_tag) || 0,
        };
    }
    return map;
};

/** Each RSO's PRIMARY showroom this month = the branch where they sold the most
 *  (derived from sales, not a manual assignment), so store gates use the store
 *  they actually worked in. rso_key → { branch_id, code }. */
const rsoPrimaryBranch = async ({ month }) => {
    const pm = normMonth(month);
    const map = new Map();
    const { rows } = await pool.query(
        `SELECT DISTINCT ON (q.emp) 'E:'||q.emp AS rso_key, q._branch_id AS branch_id, COALESCE(b.code, q.code) AS code
           FROM (
             SELECT NULLIF(COALESCE((regexp_match(rsoname,'(\\d+)\\s*$'))[1],(regexp_match(rsoname,'^\\s*(\\d+)'))[1]),'')::int AS emp,
                    _branch_id, code, SUM(finalsalepricewithtax) AS v
               FROM sales.transactions
              WHERE sale_date >= $1 AND sale_date < ($1::date + INTERVAL '1 month') AND rsoname IS NOT NULL AND TRIM(rsoname) <> ''
              GROUP BY emp, _branch_id, code
           ) q
           LEFT JOIN branches b ON b.id = q._branch_id
          WHERE q.emp IS NOT NULL
          ORDER BY q.emp, q.v DESC NULLS LAST`, [pm]);
    for (const r of rows) map.set(r.rso_key, { branch_id: r.branch_id, code: r.code });
    return map;
};

export const computeIncentive = async ({ month, user }) => {
    const cfg = await getIncentiveConfig({ month });
    const schemeId = cfg.scheme?.id || null;
    /* Per-head tag-id threshold, keyed by the head's main_category — each rule
       carries its OWN cutoff (fully dynamic from the Set RSO Incentive config,
       never hardcoded). The SQL applies the right cutoff per category. */
    const tagThresholds = {};
    for (const b of (cfg.tagBonuses || [])) { const c = HEAD_CAT[b.head_slug]; if (c) tagThresholds[c] = Number(b.tag_threshold) || 0; }
    const tagThreshold = Number(cfg.tagBonuses?.[0]?.tag_threshold) || 40000;   // representative value (return payload only)

    /* A plain 'user' sees only their OWN row regardless of branch — so compute
       unscoped, then filter to their emp code at the end (their salary row may
       carry no branch, which branch-scoping would otherwise drop). */
    const su = user?.role === 'user' ? { role: 'super_admin' } : user;

    const [saved, rsoAct, collAct, kittyNet, storeActMap, storeTargets, kittyGross, split, primary, maps] = await Promise.all([
        getRsoSaved({ month, user: su }),
        rsoAchievement({ month }),
        collectionAchievement({ month }),
        kittyNetByRso({ month }),
        storeAchievement({ month, user: su }),
        getStoreTargets({ month, user: su }),
        kittyAchievement({ month }),
        categorySplit({ month, schemeId, tagThresholds }),
        rsoPrimaryBranch({ month }),
        liveBranchMaps(),
    ]);
    const { salaries, targets } = saved;
    /* Kitty has TWO numbers: GROSS new value (= the achievement % shown on the
       dashboard, owner rule 2026-06-09) drives the SLAB; NET value (new −
       pre-matured) is the payout base. Slab on gross, pay on net — spec §5
       "incentive on net value at current slab". */
    const kittyBranch = kittyGross.byBranch;

    /* RSO kitty periods (K ≥ 2 only — K = 1 stays on the legacy monthly path
       with ZERO extra queries). Stale = stored windows missing/mismatched vs
       the computed split (K just changed / first sync pending) → fall back to
       the monthly path for now and flag it; the 10-min sync self-heals. */
    const kPeriods = Math.max(1, Math.trunc(Number(cfg.settings?.kitty_periods_count) || 1));
    let periodWindows = null, periodData = new Map(), periodsStale = false;
    if (kPeriods > 1) {
        const [storedWin, byRso] = await Promise.all([kittyStoredWindows({ month }), kittyPeriodsByRso({ month })]);
        periodWindows = kittyPeriodWindows(normMonth(month), kPeriods);
        periodData = byRso;
        periodsStale = storedWin.size > periodWindows.length
            || !periodWindows.every((w) => {
                const s = storedWin.get(w.no);
                return s && s.rows > 0 && s.start === w.start && s.end === w.end;
            });
    }

    const stMap = new Map();
    for (const t of storeTargets.rows) { const m = stMap.get(t.branch_id) || {}; m[t.head_slug] = Number(t.resolved_value || 0); stMap.set(t.branch_id, m); }
    const tgtMap = new Map();
    for (const t of targets) { const m = tgtMap.get(t.rso_key) || {}; m[t.head_slug] = Number(t.resolved_value || 0); tgtMap.set(t.rso_key, m); }

    const slabsSorted = {};
    for (const [h, arr] of Object.entries(cfg.slabs || {})) slabsSorted[h] = [...arr].sort((a, b) => a.threshold_pct - b.threshold_pct);
    /* Highest slab whose threshold the achievement meets; -1 if below the
       LOWEST threshold (e.g. collection's lowest is 90% → <90% earns nothing).
       Heads with a ≥0% floor slab always return ≥0 (the floor always applies). */
    const pickIdx = (slabs, ach) => { let i = -1; for (let k = 0; k < slabs.length; k++) if (ach >= Number(slabs[k].threshold_pct)) i = k; return i; };
    const pctOf = (a, t) => (t > 0 ? (a / t) * 100 : 0);

    /* Returns the metric's achievement %, or NULL when its target isn't set —
       a gate with no measurable target simply does NOT apply (no penalty). */
    const storeMetric = (branchId, metric, head) => {
        const sa = storeActMap.get(Number(branchId)) || {};
        const st = stMap.get(Number(branchId)) || {};
        const ratio = (a, t) => (t > 0 ? (a / t) * 100 : null);
        if (metric === 'store_total_sale')     return ratio(Number(sa.sale || 0), Number(st.sale || 0));
        if (metric === 'kitty_vs_store_kitty') return ratio(Number(kittyBranch.get(Number(branchId)) || 0), Number(st.kitty || 0));
        if (metric === 'store_category_sale') {
            const k = head === 'diamond' ? 'diamond' : head === 'antique' ? 'antique' : null;
            if (!k) return null;
            return ratio(Number(sa[k] || 0), Number(st[k] || 0));
        }
        return null;
    };

    /* Direction-aware gates for a head (owner 2026-07-05 — "1 slab up"):
       direction 'down' → metric < threshold → slabs DOWN (penalty, as always);
       direction 'up'   → metric ≥ threshold → slabs UP (reward). Each side
       takes the strongest single rule (max, not additive), mirroring the
       original down-only behaviour. metricOf(g) returns the gate's ach% or
       null (null = gate doesn't apply, no effect). */
    const gateShift = (head, metricOf) => {
        let down = 0, up = 0; const gateNotes = [];
        for (const g of (cfg.gates || [])) {
            if (g.head_slug !== head) continue;
            const m = metricOf(g);
            if (m == null) continue;
            if (g.direction === 'up') {
                if (m >= Number(g.threshold_pct)) { up = Math.max(up, Number(g.slabs_down) || 1); gateNotes.push(`${g.gate_metric} ≥ ${g.threshold_pct}% ↑${Number(g.slabs_down) || 1}`); }
            } else if (m < Number(g.threshold_pct)) {
                down = Math.max(down, Number(g.slabs_down) || 1); gateNotes.push(`${g.gate_metric} < ${g.threshold_pct}%`);
            }
        }
        return { down, up, gateNotes };
    };

    const rows = salaries.map((s) => {
        const rk = s.rso_key;
        const tgt = tgtMap.get(rk) || {};
        const sp = split.get(rk) || {};
        const pb = primary.get(rk);                        // sales store → used only for the store gates
        const branchId = pb?.branch_id ?? s.branch_id;
        // DISPLAY showroom: only the created user's assigned branch (Org→Users); else "—"
        const emp = maps.empByKey.get(rk);
        const branchCode = emp?.branch_id != null ? (maps.branchById.get(Number(emp.branch_id))?.code ?? null) : null;
        const heads = {};
        let total = 0;

        for (const head of ['diamond', 'antique']) {
            const slabs = slabsSorted[head]; if (!slabs?.length) continue;
            const cat = HEAD_CAT[head];
            const target = Number(tgt[head] || 0);
            const cs = sp[cat] || { total: 0, special: 0, specialPct: 0, specialFlat: 0, subTag: 0 };
            const ach = pctOf(cs.total, target);
            const idx = pickIdx(slabs, ach);
            const { down, up, gateNotes } = idx >= 0
                ? gateShift(head, (g) => storeMetric(branchId, g.gate_metric, head))
                : { down: 0, up: 0, gateNotes: [] };
            const effIdx = idx < 0 ? -1 : Math.min(slabs.length - 1, Math.max(0, idx - down + up));
            const slab = effIdx >= 0 ? slabs[effIdx] : null;
            const rate = Number(slab?.rate || 0);
            const base = Math.max(0, cs.total - cs.special);
            const slabPay = !slab ? 0 : (slab.rate_type === 'flat' ? rate : base * rate / 100);
            const bonus = (cfg.tagBonuses || []).find((b) => b.head_slug === head && (!b.main_category || b.main_category === cat));
            const bonusPay = (slab && bonus && (effIdx + 1) >= Number(bonus.min_tier || 1)) ? Math.max(0, cs.subTag) * Number(bonus.bonus_pct || 0) / 100 : 0;
            const specialPay = cs.specialPct + cs.specialFlat;
            const headTotal = slabPay + bonusPay + specialPay;
            total += headTotal;
            heads[head] = { target, actual: cs.total, achievement_pct: round1(ach), slab_rate: rate, slab_down: down, ...(up ? { slab_up: up } : {}), gates: gateNotes, slab_pay: r2(slabPay), tag_bonus_pay: r2(bonusPay), special_sale: r2(cs.special), special_pay: r2(specialPay), total: r2(headTotal) };
        }

        let otherSpecial = 0;
        for (const [cat, cs] of Object.entries(sp)) {
            if (cat === 'diamond-jewellery' || cat === 'pjws') continue;
            otherSpecial += (cs.specialPct || 0) + (cs.specialFlat || 0);
        }
        if (otherSpecial > 0) { total += otherSpecial; heads.special_other = { special_pay: r2(otherSpecial), total: r2(otherSpecial) }; }

        if (slabsSorted.kitty?.length) {
            if (kPeriods > 1 && !periodsStale) {
                /* ── K ≥ 2: dynamic periods (owner 2026-07-05). Monthly target ÷ K
                   equal parts (last absorbs paise rounding so Σ = monthly); each
                   window's own GROSS ach% picks from the SAME ladder; the month-
                   level gates demote EVERY window by the same `down`; pay = window
                   NET × rate; a negative window pays 0 + the deduct% cut. */
                const target = Number(tgt.kitty || 0);
                // collection gate only applies if the RSO HAS a collection target
                const { down, up, gateNotes } = gateShift('kitty', (g) => g.gate_metric === 'collection'
                    ? (Number(tgt.collection) > 0 ? pctOf(Number(collAct.get(rk) || 0), Number(tgt.collection)) : null)
                    : storeMetric(branchId, g.gate_metric, 'kitty'));
                const perRso = periodData.get(rk);
                const baseTarget = r2(target / kPeriods);
                /* Negative-window cut basis (owner 2026-07-31, per month on Set RSO
                   Incentive). 'fixed_pct' = legacy flat %; 'prev_period_slab' = cut
                   at the rate of the nearest EARLIER window that actually PAID —
                   i.e. the slab he already earned gets taken back on the negative.
                   Rules he locked: the paid (gate-shifted) rate, not the raw ladder
                   one · a window that paid ₹0 (zero business / net 0) is NOT an
                   achieved slab, so keep walking back · nothing found (P1 negative,
                   or every earlier window zero/negative) → the admin-set fixed %
                   below · same month only, no carry from the previous month. */
                const fallbackCutPct = Number(cfg.settings?.kitty_negative_deduct_pct || 0);
                const cutOnPrevSlab = cfg.settings?.kitty_negative_basis === 'prev_period_slab';
                let lastPaid = null;   // { no, rate } — windows run in order, so one carry is enough
                let sumGross = 0, sumNet = 0, sumPay = 0, sumCut = 0;
                const periods = periodWindows.map((w, i) => {
                    const pTarget = i === periodWindows.length - 1 ? r2(target - baseTarget * (kPeriods - 1)) : baseTarget;
                    const d = perRso?.get(w.no) || { gross: 0, net: 0 };
                    const pAch = pctOf(d.gross, pTarget);
                    let pPay = 0, pCut = 0, pRate = null, cutRate = null, cutFrom = null;
                    if (d.net < 0) {
                        const usePrev = cutOnPrevSlab && lastPaid;
                        cutRate = usePrev ? lastPaid.rate : fallbackCutPct;
                        if (usePrev) cutFrom = lastPaid.no;
                        pCut = Math.abs(d.net) * cutRate / 100;
                    } else {
                        const idx = pickIdx(slabsSorted.kitty, pAch);
                        const slab = slabsSorted.kitty[Math.min(slabsSorted.kitty.length - 1, Math.max(0, idx - down + up))] || slabsSorted.kitty[0];
                        pRate = Math.max(0, Number(slab?.rate || 0));   // floored — a slab can never pay negative
                        pPay = d.net * pRate / 100;
                        if (pPay > 0) lastPaid = { no: w.no, rate: pRate };   // ₹0 window carries no slab forward
                    }
                    sumGross += d.gross; sumNet += d.net; sumPay += pPay; sumCut += pCut;
                    return { no: w.no, from: w.start, to: w.end, days: w.days, target: pTarget, actual: r2(d.gross),
                        net_value: r2(d.net), achievement_pct: round1(pAch), slab_rate: pRate, pay: r2(pPay),
                        negative_cut: r2(pCut), ...(d.net < 0 ? { cut_rate: cutRate, ...(cutFrom ? { cut_from_period: cutFrom } : {}) } : {}),
                        total: r2(pPay - pCut) };
                });
                total += sumPay - sumCut;
                heads.kitty = { target, actual: r2(sumGross), net_value: r2(sumNet), achievement_pct: round1(pctOf(sumGross, target)),
                    slab_down: down, ...(up ? { slab_up: up } : {}), gates: gateNotes, pay: r2(sumPay), negative_cut: r2(sumCut), total: r2(sumPay - sumCut),
                    periods_count: kPeriods, periods };
                /* Self-check: Σ window NET should equal the month table's NET (the
                   SP is date-range aggregated — if premature values don't split
                   cleanly by window, this surfaces it instead of hiding it). */
                const monthNet = Number(kittyNet.get(rk) || 0);
                if (Math.abs(sumNet - monthNet) > 1) heads.kitty.reconcile = { periods_net: r2(sumNet), month_net: r2(monthNet) };
            } else {
            const target = Number(tgt.kitty || 0);
            const net = Number(kittyNet.get(rk) || 0);            // payout base (net of pre-matured)
            const gross = Number(kittyGross.byRso.get(rk) || 0);  // slab basis = dashboard achievement
            const ach = pctOf(gross, target);                    // GROSS ach % → drives slab (matches dashboard)
            let kittyPay = 0, negCut = 0, down = 0, up = 0; let gateNotes = [];
            if (net < 0) {
                negCut = Math.abs(net) * Number(cfg.settings?.kitty_negative_deduct_pct || 0) / 100;
            } else {
                const idx = pickIdx(slabsSorted.kitty, ach);
                // collection gate only applies if the RSO HAS a collection target
                const shift = gateShift('kitty', (g) => g.gate_metric === 'collection'
                    ? (Number(tgt.collection) > 0 ? pctOf(Number(collAct.get(rk) || 0), Number(tgt.collection)) : null)
                    : storeMetric(branchId, g.gate_metric, 'kitty'));
                down = shift.down; up = shift.up; gateNotes = shift.gateNotes;
                const slab = slabsSorted.kitty[Math.min(slabsSorted.kitty.length - 1, Math.max(0, idx - down + up))] || slabsSorted.kitty[0];
                kittyPay = net * Math.max(0, Number(slab?.rate || 0)) / 100;   // floor = identity for valid (≥0) rates — negative-leak rule
            }
            total += kittyPay - negCut;
            heads.kitty = { target, actual: r2(gross), net_value: r2(net), achievement_pct: round1(ach), slab_down: down, ...(up ? { slab_up: up } : {}), gates: gateNotes, pay: r2(kittyPay), negative_cut: r2(negCut), total: r2(kittyPay - negCut) };
            if (kPeriods > 1 && periodsStale) heads.kitty.periods_stale = true;   // period data resyncing → monthly fallback shown
            }
        }

        if (slabsSorted.collection?.length && Number(tgt.collection) > 0) {   // only RSOs WITH a collection target
            const target = Number(tgt.collection);
            const actual = Number(collAct.get(rk) || 0);
            const ach = pctOf(actual, target);
            const idx = pickIdx(slabsSorted.collection, ach);
            const slab = idx >= 0 ? slabsSorted.collection[idx] : null;     // below lowest slab (e.g. <90%) → no incentive
            const pay = !slab ? 0 : (slab.rate_type === 'flat' ? Number(slab.rate || 0) : actual * Number(slab.rate || 0) / 100);
            total += pay;
            heads.collection = { target, actual, achievement_pct: round1(ach), pay: r2(pay), total: r2(pay) };
        }

        return { rso_key: rk, emp_code: s.emp_code, name: s.rso_name, branch_code: branchCode, branch_id: branchId, total: r2(total), heads };
    });

    /* Phase-3 SCORING: attach each RSO's scorecard + apply payout% to the
       incentive (owner: scored final = base incentive × payout%). base_incentive
       keeps the pre-scoring ₹; total becomes the scored payable. */
    let scoringMap = new Map();
    try { scoringMap = await computeRsoScoring({ month, user: su }); }
    catch (e) { console.warn('[scoring] skipped:', e.message); }
    for (const r of rows) {
        r.base_incentive = r.total;
        const sc = scoringMap.get(r.rso_key);
        if (sc && !sc.skipped) {
            r.scoring = { total_score_pct: sc.total_score_pct, payout_pct: sc.payout_pct, params: sc.params };
            r.payout_pct = sc.payout_pct;
            r.total = r2(r.base_incentive * sc.payout_pct / 100);
        } else if (sc && sc.skipped) {
            r.scoring = { skipped: true };               // showroom off → no scoring multiplier
        }
    }

    /* Role scope: a plain 'user' sees ONLY their own row (BM/manager already
       scoped to their branch via getRsoSaved; admins see all). */
    let scoped = rows;
    if (user?.role === 'user') {
        const own = keyFromEmpCode(user?.emp_code);
        scoped = own ? rows.filter((r) => r.rso_key === own) : [];
    }
    scoped.sort((a, b) => b.total - a.total);
    return { month: normMonth(month).slice(0, 7), scheme: cfg.scheme || null, locked: cfg.locked, tagThreshold, grandTotal: r2(scoped.reduce((a, r) => a + r.total, 0)), rows: scoped };
};

/** Finalize the month's incentive: compute (all RSOs) + snapshot to
 *  targets.incentive_payouts + stamp finalized_at. Admin-only (route-guarded).
 *  Works even when locked — finalizing a closed month is the whole point. */
export const finalizeIncentive = async ({ month, user }) => {
    await ensureIncentive();
    const scheme = await ensureScheme(month, user);
    const computed = await computeIncentive({ month, user: { role: 'super_admin' } });   // all RSOs, unscoped
    const cols = 8;
    const ph = [], vals = [];
    computed.rows.forEach((r, i) => {
        const b = i * cols;
        ph.push(`($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8})`);
        vals.push(scheme.id, r.rso_key, r.emp_code ?? null, r.name ?? null, r.branch_id ?? null, r.branch_code ?? null, r.total, packPayoutBreakdown(r));
    });
    /* Surface a loud signal when a re-finalize lands a different grand total
       than the stored run (e.g. data/config moved since) — admin sees it. */
    const prevRun = await pool.query('SELECT grand_total FROM targets.incentive_settings WHERE scheme_id=$1', [scheme.id]);
    const previousGrandTotal = prevRun.rows[0]?.grand_total == null ? null : Number(prevRun.rows[0].grand_total);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('DELETE FROM targets.incentive_payouts WHERE scheme_id=$1', [scheme.id]);
        if (ph.length) {
            await client.query(
                `INSERT INTO targets.incentive_payouts (scheme_id, rso_key, emp_code, rso_name, branch_id, branch_code, total, breakdown) VALUES ${ph.join(',')}`, vals);
        }
        await client.query('INSERT INTO targets.incentive_settings (scheme_id) VALUES ($1) ON CONFLICT (scheme_id) DO NOTHING', [scheme.id]);
        await client.query('UPDATE targets.incentive_settings SET finalized_at = NOW(), finalized_by = $2, grand_total = $3 WHERE scheme_id = $1',
            [scheme.id, user?.email || user?.name || 'admin', computed.grandTotal]);
        await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK'); throw e; }
    finally { client.release(); }
    const changed = previousGrandTotal != null && Math.abs(previousGrandTotal - computed.grandTotal) > 0.5;
    return { finalized: true, count: computed.rows.length, grandTotal: computed.grandTotal, previousGrandTotal, grandTotalChanged: changed };
};

/** Payout for the page: the saved (finalized) snapshot if it exists and the
 *  caller didn't ask for live — else a live computation. Both role-scoped. */
export const loadIncentivePayout = async ({ month, user, live = false }) => {
    await ensureIncentive();
    const scheme = await getScheme(month);
    let finalizedAt = null;
    if (scheme) {
        const s = await pool.query('SELECT finalized_at FROM targets.incentive_settings WHERE scheme_id=$1', [scheme.id]);
        finalizedAt = s.rows[0]?.finalized_at || null;
    }
    if (scheme && finalizedAt && !live) {
        const { rows } = await pool.query(
            'SELECT rso_key, emp_code, rso_name, branch_id, branch_code, total, breakdown FROM targets.incentive_payouts WHERE scheme_id=$1', [scheme.id]);
        let mapped = rows.map((r) => ({
            rso_key: r.rso_key, emp_code: r.emp_code, name: r.rso_name, branch_code: r.branch_code, branch_id: r.branch_id,
            total: Number(r.total), ...unpackPayoutBreakdown(r.breakdown),
        }));
        if (user?.role === 'user') {                                   // own row only (by emp code, any branch)
            const own = keyFromEmpCode(user?.emp_code);
            mapped = own ? mapped.filter((r) => r.rso_key === own) : [];
        } else if (!seesAllBranches(user)) {                           // BM/manager → their branch (same as live)
            const { salaries } = await getRsoSaved({ month, user });
            const allowed = new Set(salaries.map((s) => s.rso_key));
            mapped = mapped.filter((r) => allowed.has(r.rso_key));
        }
        mapped.sort((a, b) => b.total - a.total);
        return { month: normMonth(month).slice(0, 7), scheme, locked: scheme.status === 'locked', finalized: true, finalized_at: finalizedAt, grandTotal: r2(mapped.reduce((a, r) => a + r.total, 0)), rows: mapped };
    }
    const liveData = await computeIncentive({ month, user });
    return { ...liveData, finalized: false, finalized_at: finalizedAt };
};
