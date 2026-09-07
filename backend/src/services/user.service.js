/* ───────────────────────────────────────────────────────────────────────
   Unified user service — admins + employees behind one CRUD interface.

   Branches: every employee row carries `branch_ids INTEGER[]`.  Branch
   Manager can have many; manager / user typically one.  The first
   element of branch_ids is the "primary" branch (mirrored in
   `branch_id` for quick joins and back-compat).
   ─────────────────────────────────────────────────────────────────── */

import bcrypt from 'bcryptjs';
import { pool } from '../config/db.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';

const ADMIN_ROLES = new Set(['super_admin', 'admin']);
/* floor_manager joined this set in 2026-09, when floor managers moved out of
   the non-login hr.staff roster and became real login accounts with a
   manager's rights. Their incentive still pays under staff_class
   'floor_manager' — see computeStaffPayout's roster query. */
const EMP_ROLES   = new Set(['branch_manager', 'manager', 'floor_manager', 'user', 'inventory']);
const ROLE_DISPLAY = {
    super_admin:    'Super Admin',
    admin:          'Admin',
    branch_manager: 'Branch Manager',
    manager:        'Manager',
    floor_manager:  'Floor Manager',
    inventory:      'Inventory',
    user:           'User',
};

const validRole = (r) => ADMIN_ROLES.has(r) || EMP_ROLES.has(r);

// Normalise: accept legacy `branch_id` (single) or `branch_ids` (array).
const normaliseBranchIds = (input) => {
    if (Array.isArray(input.branch_ids)) {
        return input.branch_ids.map(Number).filter(Boolean);
    }
    if (input.branch_id) return [Number(input.branch_id)].filter(Boolean);
    return [];
};

const toArr = (v) => Array.isArray(v) ? v : (v ? [v] : []);

/**
 * Paginated list across both tables.
 * Filters (all optional, comma-separated or repeated query params):
 *   q          — free text on name / email / emp_code
 *   role       — one or many role values
 *   branch_id  — one or many branch IDs (employees only; admins excluded when set)
 */
/**
 * Paginated list across both tables.
 * By default `super_admin` + `admin` are hidden from the listing —
 * managed elsewhere.  Pass `include_admins=true` (super_admin only) to
 * include them.
 */
export const listUsers = async ({
    q = '', role = '', branch_id = '', is_active = '',
    include_admins = false,
    limit = 20, offset = 0,
} = {}) => {
    const roles    = toArr(role).flatMap((r) => String(r).split(',')).map((s) => s.trim()).filter(Boolean);
    const branches = toArr(branch_id).flatMap((b) => String(b).split(',')).map((b) => Number(b)).filter(Boolean);
    const actives  = toArr(is_active).flatMap((v) => String(v).split(',')).map((s) => s.trim()).filter(Boolean);
    const wantActive   = actives.includes('true');
    const wantInactive = actives.includes('false');

    const params      = [];
    const adminWhere  = [];
    const empWhere    = [];

    if (q) {
        params.push(`%${q}%`);
        const p = `$${params.length}`;
        adminWhere.push(`(a.full_name ILIKE ${p} OR a.email ILIKE ${p})`);
        empWhere.push(  `(e.full_name ILIKE ${p} OR e.email ILIKE ${p} OR e.emp_code ILIKE ${p})`);
    }
    if (roles.length) {
        params.push(roles);
        const p = `$${params.length}`;
        adminWhere.push(`a.role = ANY(${p})`);
        empWhere.push(  `e.role = ANY(${p})`);
    }
    if (branches.length) {
        params.push(branches);
        const p = `$${params.length}`;
        empWhere.push(`e.branch_ids && ${p}::int[]`);
    }
    if ((wantActive || wantInactive) && !(wantActive && wantInactive)) {
        const v = wantActive;
        params.push(v);
        const p = `$${params.length}`;
        adminWhere.push(`a.is_active = ${p}`);
        empWhere.push(  `e.is_active = ${p}`);
    }

    // Admins (super_admin / admin) are hidden by default — only included
    // when the caller explicitly opts in.
    const includeAdmins =
        include_admins
        && (!roles.length || roles.some((r) => ADMIN_ROLES.has(r)))
        && !branches.length;
    const includeEmps =
        (!roles.length || roles.some((r) => EMP_ROLES.has(r)));

    const aw = adminWhere.length ? `WHERE ${adminWhere.join(' AND ')}` : '';
    const ew = empWhere.length   ? `WHERE ${empWhere.join(' AND ')}`   : '';

    const adminPart = includeAdmins ? `
        SELECT a.id, a.full_name, a.email, a.role, a.is_active,
               a.last_login_at, a.created_at,
               NULL::text     AS emp_code,
               NULL::int      AS branch_id,
               NULL::text     AS branch_code,
               NULL::text     AS branch_name,
               '[]'::json     AS branches,
               'admin'        AS account_type
          FROM admins a
          ${aw}
    ` : null;

    const empPart = includeEmps ? `
        SELECT e.id, e.full_name, e.email, e.role, e.is_active,
               e.last_login_at, e.created_at,
               e.emp_code,
               e.branch_id,
               b.code AS branch_code,
               b.name AS branch_name,
               COALESCE((
                   SELECT json_agg(json_build_object('id', b2.id, 'code', b2.code, 'name', b2.name)
                                   ORDER BY b2.code)
                     FROM unnest(e.branch_ids) AS bid
                     JOIN branches b2 ON b2.id = bid
               ), '[]'::json) AS branches,
               'employee'     AS account_type
          FROM employees e
     LEFT JOIN branches b ON b.id = e.branch_id
          ${ew}
    ` : null;

    const union = [adminPart, empPart].filter(Boolean).join(' UNION ALL ');
    if (!union) return { rows: [], total: 0 };

    const countSql = `SELECT COUNT(*) AS total FROM (${union}) u`;
    const dataSql  = `SELECT * FROM (${union}) u
                      ORDER BY created_at DESC, id DESC
                      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;

    const [c, r] = await Promise.all([
        pool.query(countSql, params),
        pool.query(dataSql,  [...params, limit, offset]),
    ]);

    return {
        rows: r.rows.map((u) => ({ ...u, role_display: ROLE_DISPLAY[u.role] || u.role })),
        total: c.rows[0].total,
    };
};

const validateUserInput = (data, { isUpdate = false } = {}) => {
    const errors = [];
    if (!data.full_name || !String(data.full_name).trim()) errors.push('Name is required.');
    if (!data.email   || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) errors.push('Valid email is required.');
    if (!validRole(data.role)) errors.push('Role is invalid.');
    if ((!isUpdate && !data.password) || (data.password && data.password.length < 8))     errors.push('Password must be at least 8 characters.');
    if (data.password && !/[A-Z]/.test(data.password))                 errors.push('Password must include an uppercase letter.');
    if (data.password && !/[a-z]/.test(data.password))                 errors.push('Password must include a lowercase letter.');
    if (data.password && !/[0-9]/.test(data.password))                 errors.push('Password must include a number.');

    if (EMP_ROLES.has(data.role)) {
        if (!data.emp_code || !String(data.emp_code).trim()) errors.push('Employee Code is required for this role.');
        const bs = normaliseBranchIds(data);
        if (!bs.length) errors.push('At least one branch is required for this role.');
    }
    return errors;
};

/** GUARD (mirror of staff.service.js's empCodeInUsers): an emp_code that
 *  already belongs to a Staff row (hr.staff — Other Staff) must NOT also
 *  become a Users account. Postgres cannot catch this: the two UNIQUE
 *  constraints are per-table, so the same person would end up in both
 *  rosters and be paid twice by computeStaffPayout. staff.service.js has
 *  guarded the Staff -> Users direction since day one; this is the
 *  return leg, which started mattering when floor managers moved across. */
const empCodeInStaff = async (empCode) => {
    if (!empCode) return false;
    const { rows } = await pool.query(
        `SELECT 1 FROM staff WHERE UPPER(TRIM(emp_code)) = UPPER(TRIM($1)) LIMIT 1`, [empCode]);
    return rows.length > 0;
};

export const createUser = async (data) => {
    const errs = validateUserInput(data);
    if (errs.length) throw Object.assign(new Error(errs.join(' ')), { status: 422, errors: errs });

    if (EMP_ROLES.has(data.role) && await empCodeInStaff(data.emp_code))
        throw Object.assign(new Error('This Employee Code already belongs to a Staff record. Remove it from Staff first.'), { status: 409 });

    const hash = await bcrypt.hash(data.password, 12);

    if (ADMIN_ROLES.has(data.role)) {
        const { rows } = await pool.query(
            `INSERT INTO admins (full_name, email, password_hash, role)
             VALUES ($1, LOWER($2), $3, $4)
             RETURNING id, full_name, email, role, is_active, last_login_at, created_at`,
            [data.full_name, data.email, hash, data.role],
        );
        return { ...rows[0], account_type: 'admin', role_display: ROLE_DISPLAY[rows[0].role] };
    }

    const branchIds = normaliseBranchIds(data);
    const primary   = branchIds[0] || null;
    const { rows } = await pool.query(
        `INSERT INTO employees (emp_code, full_name, email, password_hash, role, branch_id, branch_ids)
         VALUES (UPPER($1), $2, LOWER($3), $4, $5, $6, $7::int[])
         RETURNING id, emp_code, full_name, email, role, branch_id, branch_ids,
                   is_active, last_login_at, created_at`,
        [data.emp_code, data.full_name, data.email, hash, data.role, primary, branchIds],
    );
    return { ...rows[0], account_type: 'employee', role_display: ROLE_DISPLAY[rows[0].role] };
};

export const updateUser = async (accountType, id, data) => {
    const errs = validateUserInput(data, { isUpdate: true });
    if (errs.length) throw Object.assign(new Error(errs.join(' ')), { status: 422, errors: errs });

    /* Same guard as createUser. Without it the block is trivially bypassed:
       create with a free emp_code, then edit it to the one that belongs to a
       Staff row — and that person is now on both payout rosters. */
    if (EMP_ROLES.has(data.role) && await empCodeInStaff(data.emp_code))
        throw Object.assign(new Error('This Employee Code already belongs to a Staff record. Remove it from Staff first.'), { status: 409 });

    const passwordHash = data.password ? await bcrypt.hash(data.password, 12) : null;

    if (accountType === 'admin' && !ADMIN_ROLES.has(data.role))
        throw Object.assign(new Error('Cannot change an admin into an employee role from edit.'), { status: 400 });
    if (accountType === 'employee' && !EMP_ROLES.has(data.role))
        throw Object.assign(new Error('Cannot change an employee into admin/super_admin from edit.'), { status: 400 });

    if (accountType === 'admin') {
        const { rows } = await pool.query(
            `UPDATE admins SET
                 full_name     = $1,
                 email         = LOWER($2),
                 role          = $3,
                 is_active     = COALESCE($4, is_active),
                 password_hash = COALESCE($5, password_hash),
                 updated_at    = NOW()
             WHERE id = $6
         RETURNING id, full_name, email, role, is_active, last_login_at, created_at`,
            [data.full_name, data.email, data.role, data.is_active, passwordHash, id],
        );
        if (!rows.length) return null;
        return { ...rows[0], account_type: 'admin', role_display: ROLE_DISPLAY[rows[0].role] };
    }

    const branchIds = normaliseBranchIds(data);
    const primary   = branchIds[0] || null;
    const { rows } = await pool.query(
        `UPDATE employees SET
             emp_code      = UPPER($1),
             full_name     = $2,
             email         = LOWER($3),
             role          = $4,
             branch_id     = $5,
             branch_ids    = $6::int[],
             is_active     = COALESCE($7, is_active),
             password_hash = COALESCE($8, password_hash),
             updated_at    = NOW()
          WHERE id = $9
       RETURNING id, emp_code, full_name, email, role, branch_id, branch_ids,
                 is_active, last_login_at, created_at`,
        [data.emp_code, data.full_name, data.email, data.role, primary, branchIds,
         data.is_active, passwordHash, id],
    );
    if (!rows.length) return null;
    return { ...rows[0], account_type: 'employee', role_display: ROLE_DISPLAY[rows[0].role] };
};

export const deleteUser = async (accountType, id) => {
    const table = accountType === 'admin' ? 'admins' : 'employees';
    const { rowCount } = await pool.query(`DELETE FROM ${table} WHERE id = $1`, [id]);
    return rowCount > 0;
};

/* ───────────────────────────────────────────────────────────────────────
   Admins — the Super Admin's own console.

   listUsers() hides super_admin / admin rows unless the caller opts in, so
   before this existed there was no way to manage admin accounts from the
   UI at all. These wrappers reuse the same CRUD as Users and add the two
   guards that only matter here: an admin can't demote or disable itself,
   and the last active Super Admin can't be removed — either mistake locks
   the business out of its own ERP with no way back in.
   ─────────────────────────────────────────────────────────────────── */

const ADMIN_ROLE_VALUES = [...ADMIN_ROLES];

const conflict = (message) => Object.assign(new Error(message), { status: 409 });

const findAdmin = async (id) => {
    const { rows } = await pool.query(
        `SELECT id, full_name, email, role, is_active FROM admins WHERE id = $1`,
        [id],
    );
    return rows[0] || null;
};

/** Active Super Admins other than `excludeId`. */
const countOtherActiveSuperAdmins = async (excludeId) => {
    const { rows } = await pool.query(
        `SELECT COUNT(*)::int AS n
           FROM admins
          WHERE role = 'super_admin' AND is_active = TRUE AND id <> $1`,
        [excludeId],
    );
    return rows[0].n;
};

/* Refuse any change that would leave zero active Super Admins. `next`
   describes the state the row is heading for; pass is_active:false /
   role:null to model a delete. */
const assertSuperAdminSurvives = async (target, next) => {
    if (target.role !== 'super_admin' || !target.is_active) return;
    const staysSuper = next.role === 'super_admin' && next.is_active !== false;
    if (staysSuper) return;
    if (await countOtherActiveSuperAdmins(target.id) === 0) {
        throw conflict('This is the last active Super Admin. Promote another admin to Super Admin first.');
    }
};

/** Paged list of admin accounts only (super_admin + admin). */
export const listAdmins = async ({ q = '', role = '', is_active = '', limit = 20, offset = 0 } = {}) => {
    /* Narrow an incoming role filter to admin roles; an empty or employee-only
       filter falls back to both admin roles so the list is never accidentally
       widened into the employees table. */
    const requested = toArr(role)
        .flatMap((r) => String(r).split(','))
        .map((s) => s.trim())
        .filter((r) => ADMIN_ROLES.has(r));

    return listUsers({
        q,
        role: requested.length ? requested : ADMIN_ROLE_VALUES,
        is_active,
        include_admins: true,
        limit,
        offset,
    });
};

export const createAdmin = async (data) => {
    if (!ADMIN_ROLES.has(data.role)) {
        throw Object.assign(new Error('Role must be Admin or Super Admin.'), { status: 422 });
    }
    /* Admins are not branch-scoped and carry no employee code — strip both so
       a stray value from the client can't reach the employees branch of
       createUser(). */
    return createUser({ ...data, emp_code: null, branch_id: null, branch_ids: [] });
};

export const updateAdmin = async (actor, id, data) => {
    if (!ADMIN_ROLES.has(data.role)) {
        throw Object.assign(new Error('Role must be Admin or Super Admin.'), { status: 422 });
    }

    const target = await findAdmin(id);
    if (!target) return null;

    /* Editing your own name / email / password is fine; changing your own
       role or switching yourself off is not — that is the one mistake a
       Super Admin cannot undo from inside the app. */
    const isSelf = actor?.account_type === 'admin' && Number(actor.sub) === Number(target.id);
    if (isSelf && data.is_active === false) throw conflict('You cannot deactivate your own account.');
    if (isSelf && data.role !== target.role) throw conflict('You cannot change your own role.');

    await assertSuperAdminSurvives(target, data);

    return updateUser('admin', id, { ...data, emp_code: null, branch_id: null, branch_ids: [] });
};

export const deleteAdmin = async (actor, id) => {
    const target = await findAdmin(id);
    if (!target) return false;

    if (actor?.account_type === 'admin' && Number(actor.sub) === Number(target.id)) {
        throw conflict('You cannot delete your own account.');
    }
    await assertSuperAdminSurvives(target, { role: null, is_active: false });

    return deleteUser('admin', id);
};

/** Bulk validation — relaxed.  Role + branch assigned later by admin. */
const validateBulkUserInput = (data) => {
    const errors = [];
    if (!data.full_name || !String(data.full_name).trim()) errors.push('Name is required.');
    if (!data.email   || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) errors.push('Valid email is required.');
    if (!data.emp_code || !String(data.emp_code).trim()) errors.push('Employee Code is required.');
    if (!data.password || data.password.length < 8) errors.push('Password must be at least 8 characters.');
    return errors;
};

/**
 * Bulk insert from CSV/Excel.
 * Template — Employee Code, Branch Code, Name, Email, Password.
 * Imported users land as `role='user'`, ACTIVE, in the given branch (so they
 * show up immediately in RSO Targets, matched by emp code). Per-row savepoints
 * isolate failures; duplicate emp_code / unknown branch are reported per row.
 */
export const bulkInsertUsers = async (rows) => {
    const result = { inserted: 0, skipped: 0, errors: [] };
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        /* Branch Code → branches.id (employees.branch_id is NOT NULL + FK). */
        const br = await client.query(`SELECT id, code FROM branches`);
        const branchByCode = new Map();
        for (const b of br.rows) if (b.code) branchByCode.set(String(b.code).toUpperCase().trim(), b.id);

        for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            const data = {
                full_name:   String(r.name ?? r.full_name ?? '').trim(),
                email:       String(r.email ?? '').trim(),
                password:    String(r.password ?? '').trim(),
                emp_code:    String(r.employee_code ?? r.emp_code ?? '').trim(),
                branch_code: String(r.branch_code ?? r.branch ?? '').trim(),
            };

            const errs = validateBulkUserInput(data);
            if (errs.length) { result.errors.push({ row: i + 2, message: errs.join(' ') }); continue; }
            if (!data.branch_code) { result.errors.push({ row: i + 2, message: 'Branch Code is required.' }); continue; }
            const branchId = branchByCode.get(data.branch_code.toUpperCase());
            if (!branchId) { result.errors.push({ row: i + 2, message: `Branch code "${data.branch_code}" not found.` }); continue; }

            /* Per-row SAVEPOINT so one bad row (e.g. duplicate emp_code) does
             * NOT abort the whole transaction and cascade into every later row. */
            await client.query('SAVEPOINT sp');
            try {
                const hash = await bcrypt.hash(data.password, 12);
                const res = await client.query(
                    `INSERT INTO employees
                         (emp_code, full_name, email, password_hash, role, branch_id, branch_ids, is_active)
                     VALUES (UPPER($1), $2, LOWER($3), $4, 'user', $5, ARRAY[$5]::int[], TRUE)
                     ON CONFLICT (email) DO NOTHING`,
                    [data.emp_code, data.full_name, data.email, hash, branchId],
                );
                await client.query('RELEASE SAVEPOINT sp');
                if (res.rowCount === 0) {
                    result.skipped += 1;
                    result.errors.push({ row: i + 2, message: `Email "${data.email}" already exists — skipped.` });
                } else {
                    result.inserted += 1;
                }
            } catch (err) {
                await client.query('ROLLBACK TO SAVEPOINT sp');
                const dup = err.code === '23505' || /emp_code/i.test(err.message || '');
                result.errors.push({
                    row: i + 2,
                    message: dup ? `Employee code "${data.emp_code}" already exists.` : (err.message || 'Insert failed.'),
                });
            }
        }
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
    return result;
};

/**
 * Recent Activity — who has logged into the app and who hasn't, date-wise.
 * Accounts = employees + admins (UNION). Two tabs:
 *   status 'logged_in' → last_login_at NOT NULL, filtered by LOGIN date in range.
 *   status 'never'     → last_login_at IS NULL (created but never opened the app),
 *                        filtered by CREATED date in range.
 * Returns paged rows for the requested status + both tab counts (same range).
 */
export const accountActivity = async ({ status = 'logged_in', from, to, q = '', limit = PAGINATION_PAGE_SIZE, offset = 0 } = {}) => {
    const ACCTS = `
        SELECT 'employee'::text AS account_type, e.id, e.full_name, e.email, e.role, e.emp_code,
               e.branch_id, e.is_active, e.last_login_at, e.created_at FROM employees e
        UNION ALL
        SELECT 'admin'::text, a.id, a.full_name, a.email, a.role, NULL::text,
               NULL::int, a.is_active, a.last_login_at, a.created_at FROM admins a`;

    const counts = await pool.query(
        `WITH a AS (${ACCTS})
         SELECT COUNT(*) FILTER (WHERE a.last_login_at IS NOT NULL AND a.last_login_at::date BETWEEN $1 AND $2)::int AS logged_in,
                COUNT(*) FILTER (WHERE a.last_login_at IS NULL     AND a.created_at::date    BETWEEN $1 AND $2)::int AS never
           FROM a`, [from, to]);

    const statusClause = status === 'never'
        ? 'a.last_login_at IS NULL AND a.created_at::date BETWEEN $1 AND $2'
        : 'a.last_login_at IS NOT NULL AND a.last_login_at::date BETWEEN $1 AND $2';
    const orderCol = status === 'never' ? 'a.created_at' : 'a.last_login_at';

    const params = [from, to];
    let qClause = '';
    if (q) {
        params.push(`%${q}%`);
        qClause = `AND (a.full_name ILIKE $${params.length} OR a.email ILIKE $${params.length} OR COALESCE(a.emp_code,'') ILIKE $${params.length})`;
    }

    const totalSql = `WITH a AS (${ACCTS}) SELECT COUNT(*)::int AS t FROM a WHERE ${statusClause} ${qClause}`;
    const rowsSql = `
        WITH a AS (${ACCTS})
        SELECT a.account_type, a.id, a.full_name, a.email, a.role, a.emp_code,
               a.branch_id, a.is_active, a.last_login_at, a.created_at,
               b.code AS branch_code, b.name AS branch_name
          FROM a LEFT JOIN branches b ON b.id = a.branch_id
         WHERE ${statusClause} ${qClause}
         ORDER BY ${orderCol} DESC NULLS LAST, a.full_name
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;

    const [tot, rows] = await Promise.all([
        pool.query(totalSql, params),
        pool.query(rowsSql, [...params, limit, offset]),
    ]);
    return {
        rows: rows.rows.map((r) => ({ ...r, role_display: ROLE_DISPLAY[r.role] || r.role })),
        total: tot.rows[0].t,
        counts: counts.rows[0],
    };
};

export { ROLE_DISPLAY, ADMIN_ROLES, EMP_ROLES };
