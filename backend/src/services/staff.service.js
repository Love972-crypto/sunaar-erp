/* ───────────────────────────────────────────────────────────────────────
   Staff service — non-login staff (Other Staff).

   RSO ('user'), Manager ('manager') and Floor Manager ('floor_manager') are
   LOGIN accounts and live in hr.employees (see user.service.js). Floor
   Managers moved there in 2026-09; only Other Staff still lives here — people
   who never log in but still need an incentive / scoring payout. Keyed by
   emp_code, the same identity the incentive engine matches on. The payout
   roster UNIONs employees + staff so it does not care which side a person is
   on — see computeStaffPayout in targets.service.js.

   `staff` / `branches` are unqualified — the pool search_path resolves them to
   hr.staff / core.branches (same as user.service.js uses `employees`).
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';

export const STAFF_ROLES = new Set(['floor_manager', 'other_staff']);
export const STAFF_ROLE_DISPLAY = {
    floor_manager: 'Floor Manager',
    other_staff:   'Other Staff',
};

const toArr = (v) => Array.isArray(v) ? v : (v ? [v] : []);

/** Flexible role parser for bulk upload — accepts "Floor Manager", "FM",
 *  "floor_manager", "Other Staff", "other", etc. Blank → other_staff. */
export const parseStaffRole = (v) => {
    const s = String(v ?? '').toLowerCase().replace(/[^a-z]/g, '');
    if (!s) return 'other_staff';
    if (s.includes('floor') || s === 'fm') return 'floor_manager';
    return 'other_staff';
};

const decorate = (row) => ({
    ...row,
    account_type:    'staff',
    role:            row.staff_role,                                  // so shared UI helpers work
    role_display:    STAFF_ROLE_DISPLAY[row.staff_role] || row.staff_role,
});

const validateStaffInput = (data) => {
    const errors = [];
    if (!data.full_name || !String(data.full_name).trim()) errors.push('Name is required.');
    if (!data.emp_code  || !String(data.emp_code).trim())  errors.push('Employee Code is required.');
    if (!STAFF_ROLES.has(data.staff_role)) errors.push('Role must be Floor Manager or Other Staff.');
    return errors;
};

/** branch_id (from the drawer) wins; else resolve branch_code (from bulk). */
const resolveBranchId = async (data, client = pool) => {
    if (data.branch_id) return Number(data.branch_id) || null;
    const code = String(data.branch_code || '').trim();
    if (!code) return null;
    const { rows } = await client.query(`SELECT id FROM branches WHERE UPPER(code) = UPPER($1)`, [code]);
    return rows[0]?.id || null;
};

/** GUARD (owner rule): an emp_code that already belongs to a Users account
 *  (hr.employees — RSO / Manager / etc.) must NOT be added as Staff. */
const empCodeInUsers = async (empCode, client = pool) => {
    if (!empCode) return false;
    const { rows } = await client.query(
        `SELECT 1 FROM employees WHERE UPPER(TRIM(emp_code)) = UPPER(TRIM($1)) LIMIT 1`, [empCode]);
    return rows.length > 0;
};

/**
 * Paginated list. Filters (all optional, comma-separated or repeated):
 *   q          — free text on name / emp_code
 *   role       — staff_role(s)
 *   branch_id  — branch id(s)
 *   is_active  — 'true' / 'false'
 */
export const listStaff = async ({
    q = '', role = '', branch_id = '', is_active = '',
    limit = 20, offset = 0,
} = {}) => {
    const roles    = toArr(role).flatMap((r) => String(r).split(',')).map((s) => s.trim()).filter(Boolean);
    const branches = toArr(branch_id).flatMap((b) => String(b).split(',')).map((b) => Number(b)).filter(Boolean);
    const actives  = toArr(is_active).flatMap((v) => String(v).split(',')).map((s) => s.trim()).filter(Boolean);
    const wantActive   = actives.includes('true');
    const wantInactive = actives.includes('false');

    const params = [];
    const where  = [];
    if (q) {
        params.push(`%${q}%`);
        const p = `$${params.length}`;
        where.push(`(s.full_name ILIKE ${p} OR s.emp_code ILIKE ${p})`);
    }
    if (roles.length)    { params.push(roles);    where.push(`s.staff_role = ANY($${params.length})`); }
    if (branches.length) { params.push(branches); where.push(`s.branch_id = ANY($${params.length})`); }
    if ((wantActive || wantInactive) && !(wantActive && wantInactive)) {
        params.push(wantActive);
        where.push(`s.is_active = $${params.length}`);
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const base = `
        FROM staff s
   LEFT JOIN branches b ON b.id = s.branch_id
        ${w}`;

    const [c, r] = await Promise.all([
        pool.query(`SELECT COUNT(*) AS total ${base}`, params),
        pool.query(
            `SELECT s.id, s.emp_code, s.full_name, s.staff_role, s.is_active,
                    s.branch_id, b.code AS branch_code, b.name AS branch_name,
                    s.created_at, s.updated_at
             ${base}
             ORDER BY s.created_at DESC, s.id DESC
             LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
            [...params, limit, offset]),
    ]);
    return { rows: r.rows.map(decorate), total: Number(c.rows[0].total) };
};

export const createStaff = async (data) => {
    const errs = validateStaffInput(data);
    if (errs.length) throw Object.assign(new Error(errs.join(' ')), { status: 422, errors: errs });
    const branchId = await resolveBranchId(data);
    if (!branchId) throw Object.assign(new Error('A valid showroom (branch) is required.'), { status: 422 });
    if (await empCodeInUsers(data.emp_code))
        throw Object.assign(new Error(`Employee code "${data.emp_code}" already belongs to a Users account (RSO / Manager) — it cannot be added as Staff.`), { status: 409 });

    const { rows } = await pool.query(
        `INSERT INTO staff (emp_code, full_name, staff_role, branch_id, is_active)
         VALUES (UPPER($1), $2, $3, $4, COALESCE($5, TRUE))
         RETURNING id, emp_code, full_name, staff_role, branch_id, is_active, created_at, updated_at`,
        [data.emp_code, data.full_name, data.staff_role, branchId,
         data.is_active === undefined ? null : !!data.is_active]);
    return decorate(rows[0]);
};

export const updateStaff = async (id, data) => {
    const errs = validateStaffInput(data);
    if (errs.length) throw Object.assign(new Error(errs.join(' ')), { status: 422, errors: errs });
    const branchId = await resolveBranchId(data);
    if (!branchId) throw Object.assign(new Error('A valid showroom (branch) is required.'), { status: 422 });
    if (await empCodeInUsers(data.emp_code))
        throw Object.assign(new Error(`Employee code "${data.emp_code}" already belongs to a Users account (RSO / Manager) — it cannot be used for Staff.`), { status: 409 });

    const { rows } = await pool.query(
        `UPDATE staff SET
             emp_code   = UPPER($1),
             full_name  = $2,
             staff_role = $3,
             branch_id  = $4,
             is_active  = COALESCE($5, is_active),
             updated_at = NOW()
          WHERE id = $6
       RETURNING id, emp_code, full_name, staff_role, branch_id, is_active, created_at, updated_at`,
        [data.emp_code, data.full_name, data.staff_role, branchId,
         data.is_active === undefined ? null : !!data.is_active, id]);
    return rows.length ? decorate(rows[0]) : null;
};

export const deleteStaff = async (id) => {
    const { rowCount } = await pool.query(`DELETE FROM staff WHERE id = $1`, [id]);
    return rowCount > 0;
};

/**
 * Bulk insert from CSV/Excel.
 * Template — Employee Code, Branch Code, Name, Role.
 * Role accepts "Floor Manager" / "Other Staff" (flexible); blank → Other Staff.
 * Imported staff land ACTIVE. Per-row savepoints isolate failures; duplicate
 * emp_code / unknown branch are reported per row.
 */
export const bulkInsertStaff = async (rows) => {
    const result = { inserted: 0, skipped: 0, errors: [] };
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const br = await client.query(`SELECT id, code FROM branches`);
        const branchByCode = new Map();
        for (const b of br.rows) if (b.code) branchByCode.set(String(b.code).toUpperCase().trim(), b.id);

        /* GUARD: emp_codes that already belong to Users (hr.employees) — these
           must never be added as Staff. */
        const emp = await client.query(`SELECT emp_code FROM employees`);
        const usersSet = new Set();
        for (const e of emp.rows) if (e.emp_code) usersSet.add(String(e.emp_code).toUpperCase().trim());

        for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            const data = {
                emp_code:    String(r.employee_code ?? r.emp_code ?? '').trim(),
                full_name:   String(r.name ?? r.full_name ?? '').trim(),
                branch_code: String(r.branch_code ?? r.branch ?? '').trim(),
                staff_role:  parseStaffRole(r.role ?? r.staff_role ?? ''),
            };

            if (!data.emp_code)  { result.errors.push({ row: i + 2, message: 'Employee Code is required.' }); continue; }
            if (!data.full_name) { result.errors.push({ row: i + 2, message: 'Name is required.' });           continue; }
            if (!data.branch_code) { result.errors.push({ row: i + 2, message: 'Branch Code is required.' });  continue; }
            const branchId = branchByCode.get(data.branch_code.toUpperCase());
            if (!branchId) { result.errors.push({ row: i + 2, message: `Branch code "${data.branch_code}" not found.` }); continue; }
            if (usersSet.has(data.emp_code.toUpperCase())) {
                result.skipped += 1;
                result.errors.push({ row: i + 2, message: `Employee code "${data.emp_code}" exists in Users (RSO/Manager) — cannot add as Staff; skipped.` });
                continue;
            }

            await client.query('SAVEPOINT sp');
            try {
                const res = await client.query(
                    `INSERT INTO staff (emp_code, full_name, staff_role, branch_id, is_active)
                     VALUES (UPPER($1), $2, $3, $4, TRUE)
                     ON CONFLICT (emp_code) DO NOTHING`,
                    [data.emp_code, data.full_name, data.staff_role, branchId]);
                await client.query('RELEASE SAVEPOINT sp');
                if (res.rowCount === 0) {
                    result.skipped += 1;
                    result.errors.push({ row: i + 2, message: `Employee code "${data.emp_code}" already exists — skipped.` });
                } else {
                    result.inserted += 1;
                }
            } catch (err) {
                await client.query('ROLLBACK TO SAVEPOINT sp');
                result.errors.push({ row: i + 2, message: err.message || 'Insert failed.' });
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
