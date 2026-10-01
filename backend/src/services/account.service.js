/* ───────────────────────────────────────────────────────────────────────
   Account service — the single source of truth for "who is this person?".
   It queries the admins table first, then employees, then vendors.
   Vendors are external suppliers — same JWT, but role='vendor' so the
   ProtectedRoute / Sidebar can route them to a vendor-only shell.
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';

const ROLE_DISPLAY = {
    super_admin:    'Super Admin',
    admin:          'Admin',
    branch_manager: 'Branch Manager',
    manager:        'Manager',
    floor_manager:  'Floor Manager',
    inventory:      'Inventory',
    user:           'User',
    greeter:        'Greeter',
    other_staff:    'Other Staff',
    vendor:         'Vendor',
};

/* Every SELECT carries session_version. Login signs it into new tokens as the
   `sv` claim and resolveSession compares the two on every request, so logout
   and password changes (which bump it) end all earlier sessions.
   serializeAccount strips it, with password_hash, before anything reaches a
   client. */
const ADMIN_SELECT = `
    SELECT id,
           full_name,
           email,
           password_hash,
           session_version,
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
           em.session_version,
           em.role,
           em.is_active,
           em.branch_id,
           COALESCE(em.branch_ids, ARRAY[]::int[]) AS branch_ids,
           b.code AS branch_code,
           b.name AS branch_name,
           em.emp_code,
           'employee' AS account_type
      FROM employees em
      /* HISTORICAL (W2-10): labels the signed-in employee's assigned
         showroom. Sign-in and /me must still name it after it closes. */
 LEFT JOIN core.branches b ON b.id = em.branch_id`;

/* Vendor table has its own shape. Map to the same shared shape so the
   rest of the auth pipeline (markLastLogin, audit, JWT signing, /me)
   works without if-vendor branching everywhere. */
const VENDOR_SELECT = `
    SELECT v.id,
           v.vendor_name      AS full_name,
           v.email,
           v.password_hash,
           v.session_version,
           'vendor'::text     AS role,
           v.is_active,
           NULL::int          AS branch_id,
           NULL::int[]        AS branch_ids,
           NULL::text         AS branch_code,
           NULL::text         AS branch_name,
           NULL::text         AS emp_code,
           v.contact_person,
           v.mobile,
           /* Phase B: surface main_categories on the vendor account so
              login can stuff it into the JWT and /me can return it
              without a second round-trip. NULL for non-vendor account
              types so the SELECT union stays shape-compatible. */
           COALESCE(v.main_categories, ARRAY[]::text[]) AS main_categories,
           'vendor'::text     AS account_type
      FROM vendors.accounts v`;

/* The table that owns an account type's credentials and session_version.
   An unknown type is a programming error; it must never fall through to
   another table's row with the same id. */
const ACCOUNT_TABLES = Object.freeze({
    admin:    'identity.admins',
    employee: 'hr.employees',
    vendor:   'vendors.accounts',
});

const accountTable = (accountType) => {
    const table = ACCOUNT_TABLES[accountType];
    if (!table) throw new Error(`Unknown account type "${accountType}".`);
    return table;
};

/** Strip password_hash + session_version, decorate with role_display, before sending to clients. */
export const serializeAccount = (acc) => {
    if (!acc) return null;
    const { password_hash: _pwd, session_version: _sessionVersion, ...rest } = acc;
    return { ...rest, role_display: ROLE_DISPLAY[acc.role] || acc.role };
};

/** Find by login identifier — email (admins/employees/vendors) OR emp_code (employees only). */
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

        const v = await pool.query(`${VENDOR_SELECT} WHERE LOWER(v.email) = $1 LIMIT 1`, [lc]);
        if (v.rowCount) return v.rows[0];
        return null;
    }

    // emp_code path — employees only
    const uc = id.toUpperCase();
    const e = await pool.query(`${EMPLOYEE_SELECT} WHERE UPPER(em.emp_code) = $1 LIMIT 1`, [uc]);
    return e.rowCount ? e.rows[0] : null;
};

/** Find by email only (for login + forgot-password — admins/employees/vendors). */
export const findAccountByEmail = async (email) => {
    const lc = String(email || '').toLowerCase().trim();
    if (!lc) return null;

    const a = await pool.query(`${ADMIN_SELECT} WHERE LOWER(email) = $1 LIMIT 1`, [lc]);
    if (a.rowCount) return a.rows[0];

    const e = await pool.query(`${EMPLOYEE_SELECT} WHERE LOWER(em.email) = $1 LIMIT 1`, [lc]);
    if (e.rowCount) return e.rows[0];

    const v = await pool.query(`${VENDOR_SELECT} WHERE LOWER(v.email) = $1 LIMIT 1`, [lc]);
    return v.rowCount ? v.rows[0] : null;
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
    if (accountType === 'vendor') {
        const r = await pool.query(`${VENDOR_SELECT} WHERE v.id = $1 LIMIT 1`, [id]);
        return r.rowCount ? r.rows[0] : null;
    }
    return null;
};

/**
 * Replace an account's password and end every session it holds.
 *
 * The new hash and the session_version bump are one statement, so there is
 * no moment where the new password is live and a token signed before the
 * change still works. Pass a transaction client when the change must commit
 * together with other writes (a password reset consumes its OTP and writes its
 * audit row in the same transaction).
 *
 * Resolves to { id, email, session_version }, or null when no account has
 * that id.
 */
export const updatePassword = async (accountType, id, passwordHash, client = pool) => {
    const { rows } = await client.query(
        `UPDATE ${accountTable(accountType)}
            SET password_hash   = $1,
                session_version = session_version + 1,
                updated_at      = NOW()
          WHERE id = $2
      RETURNING id, email, session_version`,
        [passwordHash, id],
    );
    return rows[0] || null;
};

/**
 * End every session an account holds, on every device. Tokens signed with the
 * previous session_version fail resolveSession on their next request; an open
 * event stream closes at its next periodic check.
 *
 * Resolves to the new session_version, or null when no account has that id.
 */
export const bumpSessionVersion = async (client, accountType, id) => {
    const { rows } = await (client || pool).query(
        `UPDATE ${accountTable(accountType)}
            SET session_version = session_version + 1
          WHERE id = $1
      RETURNING session_version`,
        [id],
    );
    return rows.length ? rows[0].session_version : null;
};

/** Record a successful login timestamp. */
export const markLastLogin = async (accountType, id) => {
    if (accountType === 'vendor') {
        await pool.query(`UPDATE vendors.accounts SET last_login_at = NOW() WHERE id = $1`, [id]);
        return;
    }
    const table = accountType === 'admin' ? 'admins' : 'employees';
    await pool.query(`UPDATE ${table} SET last_login_at = NOW() WHERE id = $1`, [id]);
};

export { ROLE_DISPLAY };
