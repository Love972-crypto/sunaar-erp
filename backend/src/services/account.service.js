/* ───────────────────────────────────────────────────────────────────────
   Account service — the single source of truth for "who is this person?".
   It queries the admins table first, then employees.  No hardcoded
   fallbacks live anywhere in this file.
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';

const ROLE_DISPLAY = {
    super_admin:    'Super Admin',
    admin:          'Admin',
    branch_manager: 'Branch Manager',
    manager:        'Manager',
    user:           'User',
};

const ADMIN_SELECT = `
    SELECT id,
           full_name,
           email,
           password_hash,
           role,
           is_active,
           NULL::int       AS branch_id,
           NULL::int[]     AS branch_ids,
           NULL::text      AS branch_code,
           NULL::text      AS branch_name,
           NULL::text      AS emp_code,
           'admin'         AS account_type
      FROM admins`;

const EMPLOYEE_SELECT = `
    SELECT em.id,
           em.full_name,
           em.email,
           em.password_hash,
           em.role,
           em.is_active,
           em.branch_id,
           COALESCE(em.branch_ids, ARRAY[]::int[]) AS branch_ids,
           b.code AS branch_code,
           b.name AS branch_name,
           em.emp_code,
           'employee' AS account_type
      FROM employees em
 LEFT JOIN branches  b ON b.id = em.branch_id`;

/** Strip password_hash + decorate with role_display before sending to clients. */
export const serializeAccount = (acc) => {
    if (!acc) return null;
    const { password_hash: _pwd, ...rest } = acc;
    return { ...rest, role_display: ROLE_DISPLAY[acc.role] || acc.role };
};

/** Find by login identifier — email (admins or employees) OR emp_code (employees only). */
export const findAccountByIdentifier = async (identifier) => {
    const id = String(identifier || '').trim();
    if (!id) return null;

    const isEmail = id.includes('@');

    if (isEmail) {
        const lc = id.toLowerCase();
        const a = await pool.query(`${ADMIN_SELECT} WHERE LOWER(email) = $1 LIMIT 1`, [lc]);
        if (a.rowCount) return a.rows[0];

        const e = await pool.query(`${EMPLOYEE_SELECT} WHERE LOWER(em.email) = $1 LIMIT 1`, [lc]);
        if (e.rowCount) return e.rows[0];
        return null;
    }

    // emp_code path — employees only
    const uc = id.toUpperCase();
    const e = await pool.query(`${EMPLOYEE_SELECT} WHERE UPPER(em.emp_code) = $1 LIMIT 1`, [uc]);
    return e.rowCount ? e.rows[0] : null;
};

/** Find by email only (for forgot-password — admins or employees). */
export const findAccountByEmail = async (email) => {
    const lc = String(email || '').toLowerCase().trim();
    if (!lc) return null;

    const a = await pool.query(`${ADMIN_SELECT} WHERE LOWER(email) = $1 LIMIT 1`, [lc]);
    if (a.rowCount) return a.rows[0];

    const e = await pool.query(`${EMPLOYEE_SELECT} WHERE LOWER(em.email) = $1 LIMIT 1`, [lc]);
    return e.rowCount ? e.rows[0] : null;
};

/** Fetch a known account by (account_type, id) — used for /me + reset-password. */
export const findAccountById = async (accountType, id) => {
    if (accountType === 'admin') {
        const r = await pool.query(`${ADMIN_SELECT} WHERE id = $1 LIMIT 1`, [id]);
        return r.rowCount ? r.rows[0] : null;
    }
    if (accountType === 'employee') {
        const r = await pool.query(`${EMPLOYEE_SELECT} WHERE em.id = $1 LIMIT 1`, [id]);
        return r.rowCount ? r.rows[0] : null;
    }
    return null;
};

/** Update password_hash for the right table. */
export const updatePassword = async (accountType, id, passwordHash) => {
    const table = accountType === 'admin' ? 'admins' : 'employees';
    await pool.query(
        `UPDATE ${table} SET password_hash = $1, updated_at = NOW() WHERE id = $2`,
        [passwordHash, id],
    );
};

/** Record a successful login timestamp. */
export const markLastLogin = async (accountType, id) => {
    const table = accountType === 'admin' ? 'admins' : 'employees';
    await pool.query(`UPDATE ${table} SET last_login_at = NOW() WHERE id = $1`, [id]);
};

export { ROLE_DISPLAY };
