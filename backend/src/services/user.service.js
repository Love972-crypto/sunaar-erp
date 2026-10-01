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
import { empCodeKey } from '../utils/rso.js';
import {
    changeAction, deactivateInsteadError, findEntityReferencesTx, isEntityAuditUnavailable,
    requireEntityActor, toEntityId, withEntityChangeTx, writeEntityChangeTx,
} from './entityChange.service.js';

const ADMIN_ROLES = new Set(['super_admin', 'admin']);
/* floor_manager joined this set in 2026-09, when floor managers moved out of
   the non-login hr.staff roster and became real login accounts with a
   manager's rights. Their incentive still pays under staff_class
   'floor_manager' — see computeStaffPayout's roster query. */
const EMP_ROLES   = new Set(['branch_manager', 'manager', 'floor_manager', 'user', 'greeter', 'inventory', 'other_staff']);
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
};
/* Owner 1-Oct-2026: Other Staff are Users too, paid the Other Staff incentive
   by that role. Only this role may be an account with no login (no email, no
   password), kept for the incentive alone; with an email it signs in. Every
   other role must sign in (hr.employees employees_login_check). */
const NO_LOGIN_ROLES = new Set(['other_staff']);
/* Roles with no incentive of their own (head-office stock, branch managers
   over several showrooms) that the "count in Other Staff incentive" toggle may
   put on ONE showroom's Other Staff payout. Never an RSO or a manager: they
   are paid already, and would be paid twice. */
const OTHER_STAFF_TOGGLE_ROLES = new Set(['inventory', 'branch_manager']);

const validRole = (r) => ADMIN_ROLES.has(r) || EMP_ROLES.has(r);

/* ── Who may CREATE a login account ───────────────────────────────────────
   Owner decision, sixteenth batch (22-Sep-2026): "who may create a user
   account", docs/implementation/OWNER_DECISIONS_2026-09-14.md.

   ONE rule, written once here and read in BOTH places that need it:
     - the route gate, routes/org.routes.js  → allowUserCreate
     - the controller, controllers/org.controller.js → assertAccountCreateAuthority
   The gate reads req.body.role, which is REQUEST INPUT, so the controller
   checks the same ladder again; the gate is never the only thing standing in
   the way.

   WHY THIS IS A LADDER, and must not be "simplified" into one flat list of
   roles that may create accounts: if a branch_manager could create another
   branch_manager, they could grant that new account ANY showroom — including
   showrooms they cannot see themselves — and the branch scoping in
   org.controller.assertAccountBranchScope becomes decorative. An account may
   therefore only ever be created at a rung BELOW its creator, and only inside
   the creator's own showrooms.

   admin and super_admin keep EXACTLY the authority they had before this
   decision: super_admin creates any role (its own included, as it always
   has); admin creates any role except admin and super_admin. 'vendor' is on
   both their rungs because the owner recorded it as "creatable by
   admin/super_admin only"; the service still answers 422 'Role is invalid.'
   for it exactly as before, because vendor logins are not created on this
   route. Listing it keeps that answer a validation answer, not a new refusal.

   Role strings are NEVER renamed — they feed staff incentive payout maths. */
/* 'other_staff' (owner, 1-Oct-2026): created by admins and, for their own
   showrooms, by branch managers and managers - not by floor managers. */
export const ACCOUNT_ROLES = Object.freeze([
    'super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user', 'greeter', 'other_staff', 'inventory', 'vendor',
]);
export const ACCOUNT_CREATE_LADDER = Object.freeze({
    super_admin:    Object.freeze(['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user', 'greeter', 'other_staff', 'inventory', 'vendor']),
    admin:          Object.freeze(['branch_manager', 'manager', 'floor_manager', 'user', 'greeter', 'other_staff', 'inventory', 'vendor']),
    branch_manager: Object.freeze(['manager', 'floor_manager', 'user', 'greeter', 'other_staff']),
    manager:        Object.freeze(['floor_manager', 'user', 'greeter', 'other_staff']),
    floor_manager:  Object.freeze(['user', 'greeter']),
});
/* The showroom rungs this decision added. DERIVED from the ladder, so the two
   can never drift apart. 'user', 'inventory' and 'vendor' create nobody. */
export const SHOWROOM_ACCOUNT_CREATOR_ROLES = Object.freeze(new Set(
    Object.keys(ACCOUNT_CREATE_LADDER).filter((role) => !ADMIN_ROLES.has(role))));
/* WHOSE ACCOUNTS A SHOWROOM RUNG MAY SEE — owner, 22-Sep-2026, answering the
   question this screen raised on its first day: they opened it as a showroom
   rung and found three `inventory` accounts in the list — "invantry wale show
   nhi hone chaiye". Those are head-office stock staff who happen to carry
   nearly every showroom (DLK, MMK, JMI, KHO, PRA, DRG, N18, CHK, GZA, MC3), so
   a showroom-overlap test alone lets them through. They are not showroom
   staff and do not belong in a showroom's people list.

   The rule is stated POSITIVELY, once: a showroom rung sees only accounts
   whose role is itself a SHOWROOM role. Every head-office role — admin,
   super_admin, inventory, vendor — is absent from a scoped listing: no row, no
   count, no total, and no query string reaches one. That subsumes the
   admin/super_admin exclusion rather than adding `inventory` beside it.

   DERIVED from the ladder, never hand-written, so it cannot drift from the
   three lists that already exist: the rungs that may create, plus everything
   those rungs may create. Today that is exactly branch_manager, manager,
   floor_manager, user and greeter; if the owner ever moves a rung, this moves with it. */
export const SHOWROOM_ACCOUNT_ROLES = Object.freeze(new Set([
    ...SHOWROOM_ACCOUNT_CREATOR_ROLES,
    ...[...SHOWROOM_ACCOUNT_CREATOR_ROLES].flatMap((role) => ACCOUNT_CREATE_LADDER[role]),
]));
/** A role string this application knows. An unknown one is a validation
 *  question (422 'Role is invalid.'), never a permission question. */
export const isAccountRole = (role) => ACCOUNT_ROLES.includes(role);
/** The set of roles `creatorRole` may create. Unknown creator → empty set. */
export const rolesCreatableBy = (creatorRole) => new Set(ACCOUNT_CREATE_LADDER[creatorRole] || []);

// Normalise: accept legacy `branch_id` (single) or `branch_ids` (array).
const normaliseBranchIds = (input) => {
    const values = input.branch_ids != null ? input.branch_ids
        : input.branch_id != null && input.branch_id !== '' ? [input.branch_id] : [];
    if (!Array.isArray(values) || values.some((value) => !['string', 'number'].includes(typeof value)
        || !Number.isSafeInteger(Number(value)) || Number(value) <= 0)) {
        throw Object.assign(new Error('Showroom assignments must contain valid showroom IDs.'), { status: 422 });
    }
    return [...new Set(values.map(Number))];
};

/* ROSTER read: new assignments come from the active roster only. Unchanged
   (possibly historical) assignments are never re-validated. */
const validateNewAssignments = async (branchIds, currentIds = [], client = pool) => {
    const existing = new Set(currentIds.map(Number));
    const added = branchIds.filter((id) => !existing.has(id));
    if (!added.length) return;
    const { rows } = await client.query('SELECT id FROM core.v_active_branches WHERE id = ANY($1::int[]) AND is_active = TRUE', [added]);
    const active = new Set(rows.map((row) => Number(row.id)));
    if (added.some((id) => !active.has(id))) {
        throw Object.assign(new Error('Choose new showroom assignments from the active roster.'), { status: 422 });
    }
};

/* A greeter's one branch is the floor they open. A warehouse, or a showroom
   that has not started trading, leaves that screen with no showroom. */
const assertGreeterShowroom = async (branchIds, client = pool) => {
    if (branchIds.length !== 1) return;
    const { rows } = await client.query(
        `SELECT id
           FROM core.v_active_branches
          WHERE id = $1
            AND is_active = TRUE
            AND sells = TRUE
            AND active_since IS NOT NULL
            AND active_since <= (NOW() AT TIME ZONE 'Asia/Kolkata')::date`,
        [branchIds[0]]);
    if (!rows.length) {
        throw Object.assign(new Error('A greeter belongs to one showroom that is open for customers.'), { status: 422 });
    }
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
/* SHOWROOM SCOPE — owner decision, sixteenth batch (22-Sep-2026), follow-on:
   the three showroom rungs SEE the accounts of their own showrooms, and may
   change one they could have created. `scope_branch_ids` is the VIEWER's own
   showrooms, taken from the signed-in account by org.controller.branchScopeSet
   and never from request input. When it is given:
     - only SHOWROOM_ACCOUNT_ROLES are listed at all. Every head-office role —
       admin, super_admin, inventory, vendor — is absent from the rows, the
       count and the total. The admins half of the UNION is dropped outright,
       and the employees half carries a positive role filter, so a request
       asking for `role=inventory` gets nothing rather than something.
     - every employee row must OVERLAP the scope (`&&`). That condition is
       ANDed with any branch_id filter the request asked for, so a filter can
       only ever narrow the result; no query string can widen it.
     - a viewer whose scope is empty sees nothing at all, before any statement
       reaches the database.
   Left null — every existing caller, admin and super_admin alike — the
   statements below are exactly what they were, in the same parameter order,
   so admin results do not move. */
export const listUsers = async ({
    q = '', role = '', branch_id = '', is_active = '',
    include_admins = false,
    scope_branch_ids = null,
    limit = 20, offset = 0,
} = {}) => {
    const scoped = scope_branch_ids != null;
    const scope  = scoped ? [...new Set(toArr(scope_branch_ids)
        .map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))] : null;
    if (scoped && !scope.length) return { rows: [], total: 0 };

    const roles    = toArr(role).flatMap((r) => String(r).split(',')).map((s) => s.trim()).filter(Boolean);
    const branches = toArr(branch_id).flatMap((b) => String(b).split(',')).map((b) => Number(b)).filter(Boolean);
    const actives  = toArr(is_active).flatMap((v) => String(v).split(',')).map((s) => s.trim()).filter(Boolean);
    /* A scoped read is ALWAYS role-filtered, whether or not the request asked
       for a role: with no role filter it is the whole showroom set, and with
       one it is that filter narrowed to the showroom set. A request for a
       head-office role therefore intersects to nothing and answers nothing,
       before any statement. Unscoped, this is the request's own list,
       untouched, so admin and super_admin reads do not move at all. */
    const visibleRoles = scoped
        ? (roles.length ? roles.filter((r) => SHOWROOM_ACCOUNT_ROLES.has(r)) : [...SHOWROOM_ACCOUNT_ROLES])
        : roles;
    if (scoped && !visibleRoles.length) return { rows: [], total: 0 };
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
    if (visibleRoles.length) {
        params.push(visibleRoles);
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
    /* The viewer's own showrooms, ANDed with everything above. An account is
       visible when its recorded showrooms overlap theirs — [7,8] overlaps [7]
       and is visible; [8] alone is not. Appended last, so a call that passes
       no scope keeps the exact parameter list it had before. */
    if (scoped) {
        params.push(scope);
        empWhere.push(`e.branch_ids && $${params.length}::int[]`);
    }

    // Admins (super_admin / admin) are hidden by default — only included
    // when the caller explicitly opts in. A showroom-scoped read can never
    // opt in: those accounts hold no showroom and are not theirs to see.
    const includeAdmins =
        include_admins
        && !scoped
        && (!visibleRoles.length || visibleRoles.some((r) => ADMIN_ROLES.has(r)))
        && !branches.length;
    const includeEmps =
        (!visibleRoles.length || visibleRoles.some((r) => EMP_ROLES.has(r)));

    const aw = adminWhere.length ? `WHERE ${adminWhere.join(' AND ')}` : '';
    const ew = empWhere.length   ? `WHERE ${empWhere.join(' AND ')}`   : '';

    const adminPart = includeAdmins ? `
        SELECT a.id, a.full_name, a.email, a.role, a.is_active,
               a.last_login_at, a.created_at, a.updated_at,
               NULL::text     AS emp_code,
               NULL::int      AS branch_id,
               NULL::int[]    AS branch_ids,
               NULL::text     AS branch_code,
               NULL::text     AS branch_name,
               '[]'::json     AS branches,
               NULL::int      AS other_staff_branch_id,
               'admin'        AS account_type
          FROM admins a
          ${aw}
    ` : null;

    const empPart = includeEmps ? `
        SELECT e.id, e.full_name, e.email, e.role, e.is_active,
               e.last_login_at, e.created_at, e.updated_at,
               e.emp_code,
               e.branch_id, e.branch_ids,
               b.code AS branch_code,
               b.name AS branch_name,
               COALESCE((
                   -- HISTORICAL: labels each recorded assignment, closed showrooms included.
                   SELECT json_agg(json_build_object('id', assignment.branch_id, 'code', b2.code, 'name', b2.name)
                                   ORDER BY assignment.position)
                     FROM unnest(e.branch_ids) WITH ORDINALITY AS assignment(branch_id, position)
                     LEFT JOIN core.branches b2 ON b2.id = assignment.branch_id
               ), '[]'::json) AS branches,
               e.other_staff_branch_id,
               'employee'     AS account_type
          FROM employees e
     -- HISTORICAL: labels the recorded primary assignment, even a closed showroom.
     LEFT JOIN core.branches b ON b.id = e.branch_id
          ${ew}
    ` : null;

    const union = [adminPart, empPart].filter(Boolean).join(' UNION ALL ');
    if (!union) return { rows: [], total: 0 };

    const countSql = `SELECT COUNT(*) AS total FROM (${union}) u`;
    const dataSql  = `SELECT * FROM (${union}) u
                      ORDER BY created_at DESC, id DESC, account_type ASC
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

/** The CURRENT role and showrooms of one employee account — the single read
 *  the showroom-scoped view/edit guard needs (org.controller.
 *  assertAccountEditAuthority). It answers "what IS this account"; the caller
 *  compares that with the signed-in account's own rung and own showrooms.
 *  Nothing here comes from request input but the id, and an id that is not a
 *  positive whole number is simply "no such account". */
export const employeeScopeRow = async (id, client = pool) => {
    const employeeId = toEntityId(id);
    if (employeeId === null) return null;
    const { rows } = await client.query(
        'SELECT id, role, branch_id, branch_ids FROM hr.employees WHERE id = $1', [employeeId]);
    return rows[0] || null;
};

/** Request fields as stored: a blank email is NO email (NULL), never '' -
 *  two blank strings would collide on the unique index, NULLs do not. */
const accountInput = (data) => ({
    ...data,
    email: typeof data?.email === 'string' && data.email.trim() ? data.email.trim() : null,
});

/** The "count in Other Staff incentive" toggle as given: undefined when the
 *  request did not send it, null when it is off, else the showroom id. */
const toggleInput = (data) => {
    const value = data.other_staff_branch_id;
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    return Number(value);
};

const validateUserInput = (data, { isUpdate = false } = {}) => {
    const errors = [];
    /* Only Other Staff may have no email; one given must be valid. On create a
       password is required whenever the account signs in (has an email). */
    const noLogin = NO_LOGIN_ROLES.has(data.role);
    if (!data.full_name || !String(data.full_name).trim()) errors.push('Name is required.');
    if (data.email ? !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email) : !noLogin) errors.push('Valid email is required.');
    if (!validRole(data.role)) errors.push('Role is invalid.');
    const needsPassword = !isUpdate && !(noLogin && !data.email);
    if ((needsPassword && !data.password) || (data.password && data.password.length < 8)) errors.push('Password must be at least 8 characters.');
    if (data.password && !/[A-Z]/.test(data.password))                 errors.push('Password must include an uppercase letter.');
    if (data.password && !/[a-z]/.test(data.password))                 errors.push('Password must include a lowercase letter.');
    if (data.password && !/[0-9]/.test(data.password))                 errors.push('Password must include a number.');

    if (EMP_ROLES.has(data.role)) {
        if (!data.emp_code || !String(data.emp_code).trim()) errors.push('Employee Code is required for this role.');
        const bs = normaliseBranchIds(data);
        if (!bs.length) errors.push('At least one branch is required for this role.');
        if (data.role === 'greeter' && bs.length !== 1) errors.push('A greeter belongs to one showroom.');
        if (data.role === 'other_staff' && bs.length !== 1) errors.push('Other Staff belong to one showroom.');
        const toggle = toggleInput(data);
        if (toggle && OTHER_STAFF_TOGGLE_ROLES.has(data.role) && !bs.includes(toggle)) {
            errors.push('To count this account in Other Staff incentive, choose one of its own showrooms.');
        }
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
const empCodeInStaff = async (empCode, client = pool) => {
    if (!empCode) return false;
    const { rows } = await client.query(
        `SELECT 1 FROM hr.staff WHERE UPPER(TRIM(emp_code)) = UPPER(TRIM($1)) LIMIT 1`, [empCode]);
    return rows.length > 0;
};

/* W8-05: every account change is written to audit.entity_change_events in
   the same transaction, with the signed-in actor (SEC-07). Role and emp-code
   changes move incentive payout attribution, so each one keeps its before
   and after state. Password hashes never enter a state; a set password is
   recorded as password_changed:true (SEC-M2). */
const EMPLOYEE_STATE_SQL = 'id, emp_code, full_name, email, role, branch_id, branch_ids, is_active, other_staff_branch_id';

export const createUser = async (input, actor, audit = {}) => {
    requireEntityActor(actor);
    const data = accountInput(input);
    const errs = validateUserInput(data);
    if (errs.length) throw Object.assign(new Error(errs.join(' ')), { status: 422, errors: errs });

    if (EMP_ROLES.has(data.role) && await empCodeInStaff(data.emp_code))
        throw Object.assign(new Error('This Employee Code already belongs to a Staff record. Remove it from Staff first.'), { status: 409 });

    if (EMP_ROLES.has(data.role)) await validateNewAssignments(normaliseBranchIds(data));
    if (data.role === 'greeter') await assertGreeterShowroom(normaliseBranchIds(data));

    /* Other Staff with no email have no login, so no password either. */
    const hash = data.password ? await bcrypt.hash(data.password, 12) : null;

    if (ADMIN_ROLES.has(data.role)) {
        return withEntityChangeTx(async (client) => {
            const { rows } = await client.query(
                `INSERT INTO admins (full_name, email, password_hash, role)
                 VALUES ($1, LOWER($2), $3, $4)
                 RETURNING id, full_name, email, role, is_active, last_login_at, created_at`,
                [data.full_name, data.email, hash, data.role],
            );
            await writeEntityChangeTx(client, { entityType: 'admin', entityId: rows[0].id, action: 'create',
                actor, after: rows[0], passwordChanged: true, reason: audit.reason, sourceRef: audit.sourceRef });
            return { ...rows[0], account_type: 'admin', role_display: ROLE_DISPLAY[rows[0].role] };
        });
    }

    const branchIds = normaliseBranchIds(data);
    const primary   = branchIds[0] || null;
    const toggle    = OTHER_STAFF_TOGGLE_ROLES.has(data.role) ? (toggleInput(data) ?? null) : null;
    return withEntityChangeTx(async (client) => {
        const { rows } = await client.query(
            `INSERT INTO employees (emp_code, full_name, email, password_hash, role, branch_id, branch_ids, other_staff_branch_id)
             VALUES (UPPER($1), $2, LOWER($3), $4, $5, $6, $7::int[], $8)
             RETURNING id, emp_code, full_name, email, role, branch_id, branch_ids,
                       is_active, other_staff_branch_id, last_login_at, created_at`,
            [data.emp_code, data.full_name, data.email, hash, data.role, primary, branchIds, toggle],
        );
        await writeEntityChangeTx(client, { entityType: 'employee', entityId: rows[0].id, action: 'create',
            actor, after: rows[0], passwordChanged: Boolean(hash), reason: audit.reason, sourceRef: audit.sourceRef });
        return { ...rows[0], account_type: 'employee', role_display: ROLE_DISPLAY[rows[0].role] };
    });
};

/* An administrator setting a password ends every session that account holds,
   exactly as a self-service reset does: the session_version bump rides in the
   same UPDATE as the new hash, so no earlier token outlives the change.
   Deactivation bumps it too. resolveSession already refuses an inactive
   account, but without the bump, reactivating it within the token lifetime
   would make every token issued before the deactivation valid again.
   Other edits leave session_version untouched: role, showroom and emp-code
   changes already force a new sign-in through resolveSession's stale-claims
   check. */
const REVOKE_SESSIONS = 'session_version = session_version + 1,';
const revokesSessions = (data, passwordHash) => Boolean(passwordHash) || data.is_active === false;

const writeAdminUpdate = async (client, id, data, passwordHash) => {
    const { rows } = await client.query(
        `UPDATE admins SET
             full_name     = $1,
             email         = LOWER($2),
             role          = $3,
             is_active     = COALESCE($4, is_active),
             password_hash = COALESCE($5, password_hash),
             ${revokesSessions(data, passwordHash) ? REVOKE_SESSIONS : ''}
             updated_at    = NOW()
         WHERE id = $6
     RETURNING id, full_name, email, role, is_active, last_login_at, created_at`,
        [data.full_name, data.email, data.role, data.is_active, passwordHash, id],
    );
    if (!rows.length) return null;
    return { ...rows[0], account_type: 'admin', role_display: ROLE_DISPLAY[rows[0].role] };
};

/* `assertTarget` (optional) is the caller's own authority check, re-run
   against the LOCKED before-row inside this transaction. org.controller's
   showroom-scoped edit guard passes it so its decision cannot be overtaken
   between the row it read and the row this writes: if the account were
   promoted or reassigned in between, the write is refused and rolled back.
   It is the SAME function the controller already ran, never a second copy of
   the rule. No caller that omits it is affected in any way. */
export const updateUser = async (accountType, id, input, actor, audit = {}, { assertTarget } = {}) => {
    /* Admin accounts always go through the Super Admin console's guards
       (current authority, own-account and last-Super-Admin checks). */
    if (accountType === 'admin') return updateAdmin(actor, id, input, audit);
    requireEntityActor(actor);
    const data = accountInput(input);
    const errs = validateUserInput(data, { isUpdate: true });
    if (errs.length) throw Object.assign(new Error(errs.join(' ')), { status: 422, errors: errs });

    /* Same guard as createUser. Without it the block is trivially bypassed:
       create with a free emp_code, then edit it to the one that belongs to a
       Staff row — and that person is now on both payout rosters. */
    if (EMP_ROLES.has(data.role) && await empCodeInStaff(data.emp_code))
        throw Object.assign(new Error('This Employee Code already belongs to a Staff record. Remove it from Staff first.'), { status: 409 });

    const passwordHash = data.password ? await bcrypt.hash(data.password, 12) : null;

    if (accountType === 'employee' && !EMP_ROLES.has(data.role))
        throw Object.assign(new Error('Cannot change an employee into admin/super_admin from edit.'), { status: 400 });

    const employeeId = toEntityId(id);
    if (employeeId === null) return null;
    const branchIds = normaliseBranchIds(data);
    return withEntityChangeTx(async (client) => {
        // Lock first: the before-state is exactly the row this change replaces.
        const current = await client.query(
            `SELECT ${EMPLOYEE_STATE_SQL}, password_hash IS NOT NULL AS has_password FROM hr.employees WHERE id = $1 FOR UPDATE`, [employeeId]);
        if (!current.rows[0]) return null;
        const { has_password: hasPassword, ...before } = current.rows[0];
        // Authority, re-checked on the locked row (see assertTarget above).
        if (assertTarget) assertTarget(before);
        /* Every role but Other Staff signs in: an account that never had a
           password (Other Staff with no login) needs one before it can take
           such a role. Only an administrator can set it. */
        if (!NO_LOGIN_ROLES.has(data.role) && !passwordHash && hasPassword === false) {
            throw Object.assign(new Error(`Set a password first: a ${ROLE_DISPLAY[data.role] || data.role} account signs in.`), { status: 422 });
        }
        // An email is a login: Other Staff given one need a password with it.
        if (NO_LOGIN_ROLES.has(data.role) && data.email && !passwordHash && hasPassword === false) {
            throw Object.assign(new Error('An email lets this person sign in: set a password too, or leave the email blank.'), { status: 422 });
        }
        const currentIds = before.branch_ids?.length ? before.branch_ids
            : before.branch_id ? [before.branch_id] : [];
        await validateNewAssignments(branchIds, currentIds, client);
        if (data.role === 'greeter') await assertGreeterShowroom(branchIds, client);
        const primary   = branchIds[0] || null;
        /* The Other Staff toggle: kept as it was when the request does not
           send it, dropped for a role that may not carry it, and dropped when
           its showroom is no longer one of the account's own. */
        const given = toggleInput(data);
        let toggle = !OTHER_STAFF_TOGGLE_ROLES.has(data.role) ? null
            : given === undefined ? before.other_staff_branch_id ?? null : given;
        if (toggle && !branchIds.includes(Number(toggle))) toggle = null;
        const { rows } = await client.query(
            `UPDATE employees SET
                 emp_code      = UPPER($1),
                 full_name     = $2,
                 email         = LOWER($3),
                 role          = $4,
                 branch_id     = $5,
                 branch_ids    = $6::int[],
                 is_active     = COALESCE($7, is_active),
                 password_hash = COALESCE($8, password_hash),
                 other_staff_branch_id = $10,
                 ${revokesSessions(data, passwordHash) ? REVOKE_SESSIONS : ''}
                 updated_at    = NOW()
              WHERE id = $9
           RETURNING id, emp_code, full_name, email, role, branch_id, branch_ids,
                     is_active, other_staff_branch_id, last_login_at, created_at`,
            [data.emp_code, data.full_name, data.email, data.role, primary, branchIds,
             data.is_active, passwordHash, employeeId, toggle],
        );
        if (!rows.length) return null;
        await rememberFloorPointer(client, employeeId, rows[0].full_name, rows[0].emp_code);
        await writeEntityChangeTx(client, { entityType: 'employee', entityId: employeeId,
            action: changeAction(before, rows[0]), actor, before, after: rows[0],
            passwordChanged: Boolean(passwordHash), reason: audit.reason, sourceRef: audit.sourceRef });
        return { ...rows[0], account_type: 'employee', role_display: ROLE_DISPLAY[rows[0].role] };
    });
};

/* OQ-04: an account that holds history is deactivated, never deleted. A
   delete is refused (409 ORG_DEACTIVATE_INSTEAD) when the employee has
   signed in, or is referenced by customer tasks, calls or activity, stock
   orders or norm changes, RSO targets or salary, or finalised payouts. An
   unused account (for example one created by mistake) may still be deleted;
   its full before-state stays in the change history. A check for a table
   this database does not have yet is skipped. */
const EMPLOYEE_REFERENCES = Object.freeze([
    { relation: 'crm.customer_tasks', columns: ['assigned_employee_id'], match: 't.assigned_employee_id = p.id', label: 'customer follow-up tasks' },
    { relation: 'crm.customer_calls', columns: ['actor_type', 'actor_id'], match: "t.actor_type = 'employee' AND t.actor_id = p.id", label: 'customer call history' },
    { relation: 'crm.customer_activity_events', columns: ['actor_type', 'actor_id'], match: "t.actor_type = 'employee' AND t.actor_id = p.id", label: 'customer activity history' },
    { relation: 'vendors.orders', columns: ['created_by_type', 'created_by_id'], match: "t.created_by_type = 'employee' AND t.created_by_id = p.id", label: 'stock orders' },
    { relation: 'audit.stock_order_events', columns: ['actor_type', 'actor_id'], match: "t.actor_type = 'employee' AND t.actor_id = p.id", label: 'stock order and norm history' },
    { relation: 'targets.rso_targets', columns: ['rso_key'], match: 't.rso_key = p.rso_key', label: 'RSO targets' },
    { relation: 'targets.rso_salary', columns: ['rso_key'], match: 't.rso_key = p.rso_key', label: 'RSO salary entries' },
    { relation: 'targets.incentive_payouts', columns: ['rso_key'], match: 't.rso_key = p.rso_key', label: 'finalised RSO incentive payouts' },
    { relation: 'targets.staff_payouts', columns: ['emp_code'], match: 'UPPER(TRIM(t.emp_code)) = UPPER(TRIM(p.emp_code))', label: 'finalised staff payouts' },
]);

export const deleteUser = async (accountType, id, actor, audit = {}) => {
    if (accountType === 'admin') return deleteAdmin(actor, id, audit);
    requireEntityActor(actor);
    const employeeId = toEntityId(id);
    if (employeeId === null) return false;
    return withEntityChangeTx(async (client) => {
        const current = await client.query(
            `SELECT ${EMPLOYEE_STATE_SQL}, last_login_at FROM hr.employees WHERE id = $1 FOR UPDATE`, [employeeId]);
        const before = current.rows[0] ?? null;
        if (before) {
            const references = await findEntityReferencesTx(client, {
                checks: EMPLOYEE_REFERENCES,
                bind: '$1::int AS id, $2::text AS rso_key, $3::text AS emp_code',
                values: [employeeId, empCodeKey(before.emp_code), before.emp_code ?? null],
            });
            if (before.last_login_at) references.unshift('sign-in history');
            if (references.length) throw deactivateInsteadError('user account', references, before.is_active === false);
        }
        const deleted = await client.query(`DELETE FROM employees WHERE id = $1 RETURNING ${EMPLOYEE_STATE_SQL}`, [employeeId]);
        if (!deleted.rowCount) return false;
        await writeEntityChangeTx(client, { entityType: 'employee', entityId: employeeId, action: 'delete', actor,
            before: deleted.rows[0] ?? before ?? { id: employeeId }, reason: audit.reason, sourceRef: audit.sourceRef });
        return true;
    });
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

const findAdmin = async (id, client) => {
    const { rows } = await client.query(
        `SELECT id, full_name, email, role, is_active FROM admins WHERE id = $1`,
        [id],
    );
    return rows[0] || null;
};

/** Active Super Admins other than `excludeId`. */
const countOtherActiveSuperAdmins = async (excludeId, client) => {
    const { rows } = await client.query(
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
const assertSuperAdminSurvives = async (target, next, client) => {
    if (target.role !== 'super_admin' || !target.is_active) return;
    const staysSuper = next.role === 'super_admin' && next.is_active !== false;
    if (staysSuper) return;
    if (await countOtherActiveSuperAdmins(target.id, client) === 0) {
        throw conflict('This is the last active Super Admin. Promote another admin to Super Admin first.');
    }
};

const withAdminMutation = async (actor, operation) => {
    const client = await pool.connect();
    let discardError;
    try {
        await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
        // Lock before any actor/target/count read. Opposite targets must not
        // each retain a stale view of the other remaining owner.
        await client.query('LOCK TABLE identity.admins IN SHARE ROW EXCLUSIVE MODE');
        if (actor?.account_type !== 'admin' || !Number.isSafeInteger(Number(actor.sub)) || Number(actor.sub) <= 0) {
            throw Object.assign(new Error('Unauthenticated.'), { status: 401 });
        }
        const currentActor = await findAdmin(actor.sub, client);
        if (!currentActor || currentActor.is_active !== true) {
            throw Object.assign(new Error('Session is no longer active. Please sign in again.'), { status: 401 });
        }
        if (currentActor.role !== 'super_admin') {
            throw Object.assign(new Error('You do not have permission to access this resource.'), { status: 403 });
        }
        const result = await operation(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch (rollbackError) { discardError = rollbackError; }
        throw error;
    } finally { client.release(discardError); }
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

export const createAdmin = async (data, actor, audit = {}) => {
    if (!ADMIN_ROLES.has(data.role)) {
        throw Object.assign(new Error('Role must be Admin or Super Admin.'), { status: 422 });
    }
    /* Admins are not branch-scoped and carry no employee code — strip both so
       a stray value from the client can't reach the employees branch of
       createUser(). */
    return createUser({ ...data, emp_code: null, branch_id: null, branch_ids: [] }, actor, audit);
};

export const updateAdmin = async (actor, id, data, audit = {}) => {
    requireEntityActor(actor);
    if (!ADMIN_ROLES.has(data.role)) {
        throw Object.assign(new Error('Role must be Admin or Super Admin.'), { status: 422 });
    }

    if (data.is_active != null && typeof data.is_active !== 'boolean') {
        throw Object.assign(new Error('Active status must be true or false.'), { status: 422 });
    }
    const errs = validateUserInput(data, { isUpdate: true });
    if (errs.length) throw Object.assign(new Error(errs.join(' ')), { status: 422, errors: errs });
    // Hash before the table lock; account writes should not queue behind CPU work.
    const passwordHash = data.password ? await bcrypt.hash(data.password, 12) : null;

    return withAdminMutation(actor, async client => {
        const target = await findAdmin(id, client);
        if (!target) return null;

        /* Own profile edits remain available; role/status changes do not. */
        const isSelf = Number(actor.sub) === Number(target.id);
        if (isSelf && data.is_active === false) throw conflict('You cannot deactivate your own account.');
        if (isSelf && data.role !== target.role) throw conflict('You cannot change your own role.');

        await assertSuperAdminSurvives(target, data, client);

        const row = await writeAdminUpdate(client, id, data, passwordHash);
        if (row) {
            await writeEntityChangeTx(client, { entityType: 'admin', entityId: row.id,
                action: changeAction(target, row), actor, before: target, after: row,
                passwordChanged: Boolean(passwordHash), reason: audit.reason, sourceRef: audit.sourceRef });
        }
        return row;
    });
};

/* Admin accounts keep a hard delete (OQ-04 moved employees, branches and
   staff to deactivation), guarded as before and now recorded with the full
   before-state. A foreign key that still points at the account refuses the
   delete, and the controller answers 409. */
export const deleteAdmin = async (actor, id, audit = {}) => {
    requireEntityActor(actor);
    return withAdminMutation(actor, async client => {
        const target = await findAdmin(id, client);
        if (!target) return false;

        if (Number(actor.sub) === Number(target.id)) {
            throw conflict('You cannot delete your own account.');
        }
        await assertSuperAdminSurvives(target, { role: null, is_active: false }, client);

        const { rowCount } = await client.query('DELETE FROM admins WHERE id = $1', [id]);
        if (!rowCount) return false;
        await writeEntityChangeTx(client, { entityType: 'admin', entityId: target.id, action: 'delete', actor,
            before: target, reason: audit.reason, sourceRef: audit.sourceRef });
        return true;
    });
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
 * Every inserted account writes its own 'create' change event inside the same
 * savepoint, with the import row as its source reference. A missing audit
 * table stops the whole import instead of creating unrecorded accounts.
 */
export const bulkInsertUsers = async (rows, actor, audit = {}) => {
    requireEntityActor(actor);
    const result = { inserted: 0, skipped: 0, errors: [] };
    const client = await pool.connect();
    let discardError;
    try {
        await client.query('BEGIN');

        /* ROSTER read: Branch Code → branches.id (employees.branch_id is NOT
           NULL + FK). Only active showrooms take new accounts. */
        const br = await client.query(`SELECT id, code FROM core.v_active_branches WHERE is_active = TRUE`);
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
            if (!branchId) { result.errors.push({ row: i + 2, message: `Branch code "${data.branch_code}" is not in the active showroom roster.` }); continue; }

            /* Per-row SAVEPOINT so one bad row (e.g. duplicate emp_code) does
             * NOT abort the whole transaction and cascade into every later row. */
            await client.query('SAVEPOINT sp');
            try {
                if (await empCodeInStaff(data.emp_code, client)) {
                    result.skipped += 1;
                    result.errors.push({ row: i + 2, message: 'This Employee Code already belongs to a Staff record and was skipped.' });
                    await client.query('RELEASE SAVEPOINT sp');
                    continue;
                }
                const hash = await bcrypt.hash(data.password, 12);
                const res = await client.query(
                    `INSERT INTO employees
                         (emp_code, full_name, email, password_hash, role, branch_id, branch_ids, is_active)
                     VALUES (UPPER($1), $2, LOWER($3), $4, 'user', $5, ARRAY[$5]::int[], TRUE)
                     ON CONFLICT (email) DO NOTHING
                     RETURNING ${EMPLOYEE_STATE_SQL}`,
                    [data.emp_code, data.full_name, data.email, hash, branchId],
                );
                if (res.rowCount > 0) {
                    await writeEntityChangeTx(client, { entityType: 'employee', entityId: res.rows[0].id, action: 'create',
                        actor, after: res.rows[0], passwordChanged: true, reason: audit.reason,
                        sourceRef: audit.sourceRef ? `${audit.sourceRef} row ${i + 2}` : `bulk import row ${i + 2}` });
                }
                await client.query('RELEASE SAVEPOINT sp');
                if (res.rowCount === 0) {
                    result.skipped += 1;
                    result.errors.push({ row: i + 2, message: `Email "${data.email}" already exists — skipped.` });
                } else {
                    result.inserted += 1;
                }
            } catch (err) {
                await client.query('ROLLBACK TO SAVEPOINT sp');
                if (isEntityAuditUnavailable(err)) throw err;
                const dup = err.code === '23505' || /emp_code/i.test(err.message || '');
                result.errors.push({
                    row: i + 2,
                    message: dup ? `Employee code "${data.emp_code}" already exists.` : (err.message || 'Insert failed.'),
                });
            }
        }
        await client.query('COMMIT');
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (rollbackError) { discardError = rollbackError; }
        throw err;
    } finally {
        client.release(discardError);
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
         SELECT COUNT(*) FILTER (WHERE a.last_login_at IS NOT NULL AND (a.last_login_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2)::int AS logged_in,
                COUNT(*) FILTER (WHERE a.last_login_at IS NULL     AND (a.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2)::int AS never
           FROM a`, [from, to]);

    const statusClause = status === 'never'
        ? "a.last_login_at IS NULL AND (a.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2"
        : "a.last_login_at IS NOT NULL AND (a.last_login_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2";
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
          -- HISTORICAL: labels each account's recorded showroom, even a closed one.
          FROM a LEFT JOIN core.branches b ON b.id = a.branch_id
         WHERE ${statusClause} ${qClause}
         ORDER BY ${orderCol} DESC NULLS LAST, a.full_name, a.account_type, a.id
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

/* normaliseBranchIds is exported so org.controller's branch-subset check reads
   a creation's requested showrooms through the SAME parser the write uses —
   legacy `branch_id` and `branch_ids` alike (owner decision, sixteenth batch). */
/* The floor pointer stores the name from the last walking. A rename while
   that person is still an active RSO at the showroom keeps the stored name
   current, so a later departure does not jump the wheel back to the old
   spelling. A showroom they have already left keeps the name it had. Skipped
   when the floor tables are not there yet, so an account edit still saves. */
export const rememberFloorPointer = async (client, employeeId, name, empCode) => {
    const found = await client.query(`SELECT to_regclass('crm.floor_rotation') AS rel`);
    if (!found.rows[0]?.rel) return;
    await client.query(
        `UPDATE crm.floor_rotation AS r
            SET last_full_name = $2, last_emp_code = $3, updated_at = NOW()
           FROM hr.employees AS e
          WHERE r.last_employee_id = $1
            AND e.id = r.last_employee_id
            AND e.is_active = TRUE
            AND e.role = 'user'
            AND r.branch_id = ANY(e.branch_ids)
            AND (r.last_full_name IS DISTINCT FROM $2 OR r.last_emp_code IS DISTINCT FROM $3)`,
        [employeeId, name, empCode]);
};

export { ROLE_DISPLAY, ADMIN_ROLES, EMP_ROLES, normaliseBranchIds };
