/* ───────────────────────────────────────────────────────────────────────
   Staff service — non-login staff (Other Staff).

   RSO ('user'), Manager ('manager') and Floor Manager ('floor_manager') are
   LOGIN accounts and live in hr.employees (see user.service.js). Floor
   Managers moved there in 2026-09; only Other Staff still lives here — people
   who never log in but still need an incentive / scoring payout. Keyed by
   emp_code, the same identity the incentive engine matches on. The payout
   roster UNIONs employees + staff so it does not care which side a person is
   on — see computeStaffPayout in targets.service.js.

   `staff` is unqualified — the pool search_path resolves it to hr.staff
   (same as user.service.js uses `employees`). Showroom reads name their
   source: core.v_active_branches (is_active = TRUE) for the roster,
   core.branches for labels of recorded (historical) assignments.
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import {
    changeAction, deactivateInsteadError, findEntityReferencesTx, isEntityAuditUnavailable,
    requireEntityActor, toEntityId, withEntityChangeTx, writeEntityChangeTx,
} from './entityChange.service.js';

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

/** New assignments use the active roster. An existing historical assignment
 * may stay unchanged while its staff record is edited. */
const resolveBranchId = async (data, client = pool, currentBranchId = null) => {
    if (data.branch_id !== undefined && data.branch_id !== null && data.branch_id !== '') {
        if (!['number', 'string'].includes(typeof data.branch_id)) return null;
        const id = Number(data.branch_id);
        if (!Number.isSafeInteger(id) || id <= 0) return null;
        if (currentBranchId !== null && id === Number(currentBranchId)) return id;
        const { rows } = await client.query(`SELECT id FROM core.v_active_branches WHERE id = $1 AND is_active = TRUE`, [id]);
        return rows[0]?.id || null;
    }
    const code = String(data.branch_code || '').trim();
    if (!code) return null;
    const { rows } = await client.query(`SELECT id FROM core.v_active_branches WHERE UPPER(code) = UPPER($1) AND is_active = TRUE`, [code]);
    if (rows.length) return rows[0].id;
    if (currentBranchId !== null) {
        // HISTORICAL: an unchanged assignment may name a closed showroom by code.
        const historical = await client.query(`SELECT id FROM core.branches WHERE id = $1 AND UPPER(code) = UPPER($2)`, [currentBranchId, code]);
        return historical.rows[0]?.id || null;
    }
    return null;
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
   -- HISTORICAL: labels each staff member's recorded showroom, even a closed one.
   LEFT JOIN core.branches b ON b.id = s.branch_id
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

/* W8-05: every staff change is written to audit.entity_change_events in the
   same transaction, with the signed-in actor (SEC-07). emp_code and role
   decide who a staff payout goes to, so each change keeps its before and
   after state. */
const STAFF_STATE_SQL = 'id, emp_code, full_name, staff_role, branch_id, is_active';
const auditRef = (audit, suffix = '') => (audit.sourceRef ? `${audit.sourceRef}${suffix}` : null);

export const createStaff = async (data, actor, audit = {}) => {
    requireEntityActor(actor);
    const errs = validateStaffInput(data);
    if (errs.length) throw Object.assign(new Error(errs.join(' ')), { status: 422, errors: errs });
    const branchId = await resolveBranchId(data);
    if (!branchId) throw Object.assign(new Error('Choose a showroom from the active roster.'), { status: 422 });
    if (await empCodeInUsers(data.emp_code))
        throw Object.assign(new Error(`Employee code "${data.emp_code}" already belongs to a Users account (RSO / Manager) — it cannot be added as Staff.`), { status: 409 });

    return withEntityChangeTx(async (client) => {
        const { rows } = await client.query(
            `INSERT INTO staff (emp_code, full_name, staff_role, branch_id, is_active)
             VALUES (UPPER($1), $2, $3, $4, COALESCE($5, TRUE))
             RETURNING id, emp_code, full_name, staff_role, branch_id, is_active, created_at, updated_at`,
            [data.emp_code, data.full_name, data.staff_role, branchId,
             data.is_active === undefined ? null : !!data.is_active]);
        await writeEntityChangeTx(client, { entityType: 'staff', entityId: rows[0].id, action: 'create', actor,
            after: rows[0], reason: audit.reason, sourceRef: auditRef(audit) });
        return decorate(rows[0]);
    });
};

export const updateStaff = async (id, data, actor, audit = {}) => {
    requireEntityActor(actor);
    const errs = validateStaffInput(data);
    if (errs.length) throw Object.assign(new Error(errs.join(' ')), { status: 422, errors: errs });
    const staffId = toEntityId(id);
    if (staffId === null) return null;
    return withEntityChangeTx(async (client) => {
        // Lock first: the before-state is exactly the row this change replaces.
        const current = await client.query(`SELECT ${STAFF_STATE_SQL} FROM hr.staff WHERE id = $1 FOR UPDATE`, [staffId]);
        const before = current.rows[0];
        if (!before) return null;
        const branchId = await resolveBranchId(data, client, before.branch_id);
        if (!branchId) throw Object.assign(new Error('Choose a showroom from the active roster, or retain this staff member’s current showroom.'), { status: 422 });
        if (await empCodeInUsers(data.emp_code, client))
            throw Object.assign(new Error(`Employee code "${data.emp_code}" already belongs to a Users account (RSO / Manager) — it cannot be used for Staff.`), { status: 409 });

        const { rows } = await client.query(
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
             data.is_active === undefined ? null : !!data.is_active, staffId]);
        if (!rows.length) return null;
        await writeEntityChangeTx(client, { entityType: 'staff', entityId: staffId, action: changeAction(before, rows[0]),
            actor, before, after: rows[0], reason: audit.reason, sourceRef: auditRef(audit) });
        return decorate(rows[0]);
    });
};

/* OQ-04: a staff member who holds history is deactivated, never deleted. A
   finalised staff payout is keyed by emp_code, so deleting the person would
   leave paid history pointing at nobody: that delete is refused (409
   ORG_DEACTIVATE_INSTEAD). A record with no payout history (for example one
   added by mistake) may still be deleted; its full before-state stays in the
   change history. */
const STAFF_REFERENCES = Object.freeze([
    { relation: 'targets.staff_payouts', columns: ['emp_code'], match: 'UPPER(TRIM(t.emp_code)) = UPPER(TRIM(p.emp_code))', label: 'finalised staff payouts' },
]);

export const deleteStaff = async (id, actor, audit = {}) => {
    requireEntityActor(actor);
    const staffId = toEntityId(id);
    if (staffId === null) return false;
    return withEntityChangeTx(async (client) => {
        const current = await client.query(`SELECT ${STAFF_STATE_SQL} FROM hr.staff WHERE id = $1 FOR UPDATE`, [staffId]);
        const before = current.rows[0] ?? null;
        if (before) {
            const references = await findEntityReferencesTx(client, {
                checks: STAFF_REFERENCES, bind: '$1::text AS emp_code', values: [before.emp_code ?? null],
            });
            if (references.length) throw deactivateInsteadError('staff member', references, before.is_active === false);
        }
        const deleted = await client.query(`DELETE FROM staff WHERE id = $1 RETURNING ${STAFF_STATE_SQL}`, [staffId]);
        if (!deleted.rowCount) return false;
        await writeEntityChangeTx(client, { entityType: 'staff', entityId: staffId, action: 'delete', actor,
            before: deleted.rows[0] ?? before ?? { id: staffId }, reason: audit.reason, sourceRef: auditRef(audit) });
        return true;
    });
};

/**
 * Bulk insert from CSV/Excel.
 * Template — Employee Code, Branch Code, Name, Role.
 * Role accepts "Floor Manager" / "Other Staff" (flexible); blank → Other Staff.
 * Imported staff land ACTIVE. Per-row savepoints isolate failures; duplicate
 * emp_code / unknown branch are reported per row. Every inserted staff member
 * writes its own 'create' change event inside the same savepoint; a missing
 * audit table stops the whole import instead of adding unrecorded staff.
 */
export const bulkInsertStaff = async (rows, actor, audit = {}) => {
    requireEntityActor(actor);
    const result = { inserted: 0, skipped: 0, errors: [] };
    const client = await pool.connect();
    let discardError;
    try {
        await client.query('BEGIN');
        // ROSTER read: only active showrooms take new staff.
        const br = await client.query(`SELECT id, code FROM core.v_active_branches WHERE is_active = TRUE`);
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
            if (!branchId) { result.errors.push({ row: i + 2, message: `Branch code "${data.branch_code}" is not in the active showroom roster.` }); continue; }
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
                     ON CONFLICT (emp_code) DO NOTHING
                     RETURNING ${STAFF_STATE_SQL}`,
                    [data.emp_code, data.full_name, data.staff_role, branchId]);
                if (res.rowCount > 0) {
                    await writeEntityChangeTx(client, { entityType: 'staff', entityId: res.rows[0].id, action: 'create',
                        actor, after: res.rows[0], reason: audit.reason,
                        sourceRef: auditRef(audit, ` row ${i + 2}`) ?? `bulk import row ${i + 2}` });
                }
                await client.query('RELEASE SAVEPOINT sp');
                if (res.rowCount === 0) {
                    result.skipped += 1;
                    result.errors.push({ row: i + 2, message: `Employee code "${data.emp_code}" already exists — skipped.` });
                } else {
                    result.inserted += 1;
                }
            } catch (err) {
                await client.query('ROLLBACK TO SAVEPOINT sp');
                if (isEntityAuditUnavailable(err)) throw err;
                result.errors.push({ row: i + 2, message: err.message || 'Insert failed.' });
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

/* Owner 1-Oct-2026: Other Staff are Users too. One admin action moves every
   active Other Staff record into Users with the role 'other_staff': same emp
   code, name and showroom, no email and no password - no login until someone
   gives the account an email and password on Users. Their pay does not move:
   the Other Staff payout pays that role wherever the person is recorded.
   An emp code that already has a login account is never duplicated. When that
   account's role may carry it (inventory, branch manager) and this showroom is
   one of its own, it gets the "count in Other Staff incentive" toggle for this
   showroom; anything else stays in Staff and is reported back. Every record is
   moved in its own savepoint and audited both ways (the account's 'create' or
   'update', and the staff record's 'delete'), all in one transaction; a
   missing audit table stops the whole move. */
const EMPLOYEE_STATE_SQL = 'id, emp_code, full_name, email, role, branch_id, branch_ids, is_active, other_staff_branch_id';
const TOGGLE_ROLES = new Set(['inventory', 'branch_manager']);   // user.service OTHER_STAFF_TOGGLE_ROLES

export const moveStaffToUsers = async (actor, audit = {}) => {
    requireEntityActor(actor);
    const result = { moved: 0, linked: 0, skipped: [] };
    const client = await pool.connect();
    let discardError;
    try {
        await client.query('BEGIN');
        const { rows: staff } = await client.query(
            `SELECT ${STAFF_STATE_SQL} FROM hr.staff WHERE staff_role = 'other_staff' AND is_active = TRUE ORDER BY id FOR UPDATE`);
        for (const s of staff) {
            const sourceRef = auditRef(audit, ` staff ${s.emp_code}`) ?? `move to Users, staff ${s.emp_code}`;
            const skip = (reason) => result.skipped.push({ emp_code: s.emp_code, full_name: s.full_name, reason });
            await client.query('SAVEPOINT move_one');
            try {
                const { rows: [login] } = await client.query(
                    `SELECT ${EMPLOYEE_STATE_SQL} FROM hr.employees WHERE UPPER(TRIM(emp_code)) = UPPER(TRIM($1)) FOR UPDATE`, [s.emp_code]);
                if (login && !(TOGGLE_ROLES.has(login.role) && (login.branch_ids || []).map(Number).includes(Number(s.branch_id)))) {
                    await client.query('ROLLBACK TO SAVEPOINT move_one');
                    skip(TOGGLE_ROLES.has(login.role)
                        ? `Already a ${login.role} login whose showrooms do not include this one - set its Other Staff toggle on Users.`
                        : `Already a ${login.role} login - change that account on Users instead.`);
                    continue;
                }
                if (login) {
                    const { rows: [after] } = await client.query(
                        `UPDATE hr.employees SET other_staff_branch_id = $2, updated_at = NOW() WHERE id = $1 RETURNING ${EMPLOYEE_STATE_SQL}`,
                        [login.id, s.branch_id]);
                    await writeEntityChangeTx(client, { entityType: 'employee', entityId: login.id, action: 'update', actor,
                        before: login, after, reason: audit.reason, sourceRef });
                    result.linked += 1;
                } else {
                    const { rows: [created] } = await client.query(
                        `INSERT INTO hr.employees (emp_code, full_name, email, password_hash, role, branch_id, branch_ids, is_active)
                         VALUES (UPPER(TRIM($1)), $2, NULL, NULL, 'other_staff', $3, ARRAY[$3]::int[], TRUE)
                         RETURNING ${EMPLOYEE_STATE_SQL}`,
                        [s.emp_code, s.full_name, s.branch_id]);
                    await writeEntityChangeTx(client, { entityType: 'employee', entityId: created.id, action: 'create', actor,
                        after: created, reason: audit.reason, sourceRef });
                    result.moved += 1;
                }
                const { rows: [removed] } = await client.query(`DELETE FROM hr.staff WHERE id = $1 RETURNING ${STAFF_STATE_SQL}`, [s.id]);
                await writeEntityChangeTx(client, { entityType: 'staff', entityId: s.id, action: 'delete', actor,
                    before: removed ?? s, reason: audit.reason, sourceRef });
                await client.query('RELEASE SAVEPOINT move_one');
            } catch (err) {
                await client.query('ROLLBACK TO SAVEPOINT move_one');
                if (isEntityAuditUnavailable(err)) throw err;
                console.warn(`[staff] move to Users failed for ${s.emp_code}:`, err.message);
                skip(err.code === '23505' ? 'This Employee Code already exists in Users.' : 'Could not be moved. Try again, or move it by hand on Users.');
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
