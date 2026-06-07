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

/* ─── role / scope helpers ─────────────────────────────────────────── */
const ADMIN_ROLES = ['super_admin', 'admin'];
const SET_ROLES   = ['super_admin', 'admin', 'branch_manager', 'manager'];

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

/** Split "<name><sep><emp_code>" (sep ∈ -,/,_,space,comma); reverse order
 *  and plain text supported. Mirrors crmStorage.parseRso. */
const parseRso = (raw) => {
    if (raw == null) return { name: null, emp_code: null };
    const s = String(raw).trim();
    if (!s) return { name: null, emp_code: null };
    let m = s.match(/^(.+?)[\s,/_\-]+(\d+)\s*$/);
    if (m) return { name: m[1].trim() || null, emp_code: Number(m[2]) };
    m = s.match(/^(\d+)[\s,/_\-]+(.+)$/);
    if (m) return { name: m[2].trim() || null, emp_code: Number(m[1]) };
    return { name: s, emp_code: null };
};

/** Stable per-RSO identity = EMP CODE only (owner rule: track by emp code,
 *  RSO may move showroom mid-month). Returns 'E:<code>' or NULL when the
 *  rsoname carries no emp code (those are surfaced as a data-quality alert). */
const rsoKeyOf = (raw) => {
    const { emp_code } = parseRso(raw);
    return emp_code != null ? `E:${emp_code}` : null;
};

/** Build an rso_key from an employee's emp_code column (extract digits). */
const keyFromEmpCode = (code) => {
    const m = String(code ?? '').match(/\d+/);
    return m ? `E:${Number(m[0])}` : null;
};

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

export const getStoreTargets = async ({ month, user }) => {
    const scheme = await getScheme(month);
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
const liveBranchMaps = async () => {
    const emps = await pool.query(
        `SELECT emp_code, full_name, branch_id FROM hr.employees WHERE is_active AND role = 'user'`);
    const empByKey = new Map();
    for (const e of emps.rows) { const k = keyFromEmpCode(e.emp_code); if (k) empByKey.set(k, e); }
    const br = await pool.query(`SELECT id, code, name FROM core.branches`);
    const branchById = new Map(br.rows.map((b) => [b.id, b]));
    return { empByKey, branchById };
};

/** Saved RSO salaries + targets for the month (for the dashboard). Branch is
 *  resolved LIVE from the employee record (emp code); non-admins are scoped
 *  by that resolved branch. */
export const getRsoSaved = async ({ month, user }) => {
    const scheme = await getScheme(month);
    if (!scheme) return { scheme: null, salaries: [], targets: [] };
    const allow = allowedBranchIds(user);
    if (allow !== null && !allow.length) return { scheme, salaries: [], targets: [] };

    const { empByKey, branchById } = await liveBranchMaps();
    const sal = await pool.query(
        `SELECT rso_key, rso_name, emp_code, salary, branch_id FROM targets.rso_salary WHERE scheme_id = $1`, [scheme.id]);
    const tgt = await pool.query(
        `SELECT rso_key, head_slug, method, multiple, param, resolved_value FROM targets.rso_targets WHERE scheme_id = $1`, [scheme.id]);

    const salaries = [];
    for (const r of sal.rows) {
        const branchId = empByKey.get(r.rso_key)?.branch_id ?? r.branch_id ?? null;
        if (allow !== null && (branchId == null || !allow.includes(Number(branchId)))) continue;
        const br = branchId != null ? branchById.get(Number(branchId)) : null;
        salaries.push({ branch_id: branchId, branch_code: br?.code ?? null, branch_name: br?.name ?? null,
            rso_key: r.rso_key, rso_name: empByKey.get(r.rso_key)?.full_name ?? r.rso_name, emp_code: r.emp_code, salary: r.salary });
    }
    const kept = new Set(salaries.map((s) => s.rso_key));
    return { scheme, salaries, targets: tgt.rows.filter((t) => kept.has(t.rso_key)) };
};

/** RSO grid for the Set-RSO page — driven by hr.employees (the created
 *  users), branch taken from the employee record, paginated. Saved salary +
 *  multiples (if any) are merged in. Employees without an emp code are
 *  flagged (no_emp_code) so the page can alert. */
export const getRsoGrid = async ({ month, user, page = 1, perPage = 50, q = '' }) => {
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
        const branchId = emp?.branch_id ?? sal?.branch_id ?? null;        // live employee branch wins
        if (allow !== null && (branchId == null || !allow.includes(Number(branchId)))) continue;
        const br = branchId != null ? branchById.get(Number(branchId)) : null;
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
    all.sort((a, b) => (a.branch_code || '~').localeCompare(b.branch_code || '~')
        || String(a.rso_name || a.emp_code).localeCompare(String(b.rso_name || b.emp_code)));

    const needle = String(q || '').trim().toLowerCase();
    const filtered = needle
        ? all.filter((r) => `${r.rso_name || ''} ${r.emp_code || ''} ${r.branch_code || ''}`.toLowerCase().includes(needle))
        : all;

    const p  = Math.max(1, Number(page) || 1);
    const pp = Math.max(1, Math.min(200, Number(perPage) || 50));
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
export const listRsosMissingEmpCode = async ({ month, user }) => {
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
    return rows
        .filter((r) => rsoKeyOf(r.rsoname) == null && !isExcludedRso(r.rsoname))
        .map((r) => ({ branch_id: r.branch_id, rsoname: r.rsoname, value: Number(r.value || 0) }))
        .sort((a, b) => b.value - a.value);
};

/** RSOs (with an emp code) who SOLD this month but have NO target set yet —
 *  so the owner doesn't miss assigning them a target. ADMIN/system excluded. */
export const listRsosSalesNoTarget = async ({ month, user }) => {
    const pm = normMonth(month);
    const params = [pm];
    const scope = salesBranchScope(user, params);
    const { rows } = await pool.query(
        `SELECT rsoname, COALESCE(SUM(finalsalepricewithtax), 0)::float AS value
           FROM sales.transactions
          WHERE sale_date >= $1 AND sale_date < ($1::date + INTERVAL '1 month')
            AND rsoname IS NOT NULL AND TRIM(rsoname) <> ''
            ${scope}
          GROUP BY rsoname`,
        params,
    );
    const byKey = new Map();
    for (const r of rows) {
        const key = rsoKeyOf(r.rsoname);
        if (!key) continue;                                        // no emp code → other alert
        const { name } = parseRso(r.rsoname);
        if (isExcludedRso(name)) continue;
        const cur = byKey.get(key) || { rso_key: key, name: name || r.rsoname, value: 0 };
        cur.value += Number(r.value || 0);
        byKey.set(key, cur);
    }
    const scheme = await getScheme(month);
    const saved = new Set();
    if (scheme) {
        const s = await pool.query(`SELECT rso_key FROM targets.rso_salary WHERE scheme_id = $1`, [scheme.id]);
        for (const row of s.rows) saved.add(row.rso_key);
    }
    return [...byKey.values()].filter((x) => !saved.has(x.rso_key)).sort((a, b) => b.value - a.value);
};

/* ═══════════════════════════════════════════════════════════════════════
   ACHIEVEMENT + DASHBOARD
   ═══════════════════════════════════════════════════════════════════════ */

/* Category slugs for the achievement filters, read from heads config.
   diamond → _main_category='diamond-jewellery'; antique(=PJWS) → 'pjws'. */
const headFilters = async () => {
    const { rows } = await pool.query(`SELECT slug, category_filter FROM targets.heads`);
    const out = { diamondSlug: 'diamond-jewellery', antiqueSlug: 'pjws' };
    for (const h of rows) {
        const f = h.category_filter || {};
        if (h.slug === 'diamond' && f._main_category) out.diamondSlug = f._main_category;
        if (h.slug === 'antique' && f._main_category) out.antiqueSlug = f._main_category;
    }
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

/** Kitty actuals for the month = NEW_ENROLLMENT (owner rule). Returns both
 *  byRso (emp-code key, across branches) and byBranch (for showroom kitty). */
const kittyAchievement = async ({ month }) => {
    const pm = normMonth(month);
    const byRso = new Map(), byBranch = new Map();
    try {
        const { rows } = await pool.query(
            `SELECT rso_key, _branch_id, COALESCE(SUM(new_enrollment), 0)::float AS v
               FROM collections.daily_performance
              WHERE collection_date >= $1 AND collection_date < ($1::date + INTERVAL '1 month')
              GROUP BY rso_key, _branch_id`,
            [pm],
        );
        for (const r of rows) {
            const v = Number(r.v || 0);
            if (r.rso_key) byRso.set(r.rso_key, (byRso.get(r.rso_key) || 0) + v);
            if (r._branch_id != null) byBranch.set(Number(r._branch_id), (byBranch.get(Number(r._branch_id)) || 0) + v);
        }
    } catch (e) {
        if (e.code !== '42P01') console.warn('[targets] kittyAchievement:', e.message);
    }
    return { byRso, byBranch };
};

const pct = (actual, target) => (target > 0 ? Math.round((actual / target) * 1000) / 10 : null);

/** Target vs Achievement for a month, role-scoped. */
export const getDashboard = async ({ month, user }) => {
    const scheme = await getScheme(month);

    /* ── stores (a head may have multiple tiers) ── */
    const { rows: storeRows } = await getStoreTargets({ month, user });
    const storeAct = scheme ? await storeAchievement({ month, user }) : new Map();
    const kittyAct = scheme ? await kittyAchievement({ month }) : { byRso: new Map(), byBranch: new Map() };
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

    /* ── RSOs (identity = emp code; achievement summed across branches) ── */
    const { salaries, targets } = await getRsoSaved({ month, user });
    const rsoAct = scheme ? await rsoAchievement({ month }) : new Map();
    const collAct = scheme ? await collectionAchievement({ month }) : new Map();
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
            rso_key: s.rso_key, rso_name: s.rso_name, emp_code: s.emp_code,
            salary: Number(s.salary), heads,
        };
    });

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
    const aoa = [['Emp Code', 'RSO Name', 'Branch Code', 'Salary', 'Sale x', 'Diamond x', 'Antique/PJWS x', 'Kitty x', 'Collection (Rs)']];
    for (const r of grid.rows) aoa.push([
        r.emp_code || '', r.rso_name || '', r.branch_code || '', r.salary || '',
        r.heads.sale?.multiple ?? '', r.heads.diamond?.multiple ?? '',
        r.heads.antique?.multiple ?? '', r.heads.kitty?.multiple ?? '', r.heads.collection?.param ?? '',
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
    for (const r of data) {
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
    return { imported: rows.length };
};
