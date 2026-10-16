/* ───────────────────────────────────────────────────────────────────────
   Entity change history: audit.entity_change_events (W8-05, SEC-07/SEC-M2).

   Owner decision OQ-04 (OWNER_DECISIONS_2026-09-14.md, third batch): every
   create, update, delete or deactivate of org master data keeps its actor,
   timestamp, reason, source reference and before/after state. W9-01 reuses
   this writer for target, incentive, scoring, Kitty cut-off and customer
   corrections.

   Callers write the event in the SAME transaction as the change, after
   locking the row FOR UPDATE: the event and the change commit or roll back
   together, and the before-state is exactly the one the change replaced.
   A missing audit table fails the change (409 ENTITY_AUDIT_NOT_CONFIGURED)
   rather than letting it through unrecorded (AGENTS rule 31).

   The same owner decision turned hard deletes of employees, branches and
   staff into deactivation: a delete that would drop history is refused with
   409 ORG_DEACTIVATE_INSTEAD, naming what holds the history.

   listEntityChanges (U166) reads one record's trail back, newest first, in
   fixed pages of 15. Its only route, GET /api/org/history, is admin-only:
   states can hold customer dates, which only admins may see unmasked.
   ─────────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import { operationalPagination, paged } from '../utils/pagination.js';

/* Keep these lists identical to the CHECKs in
   db/migrations/2026_09_20_entity_change_events.sql. */
export const ENTITY_TYPES = Object.freeze([
    'employee', 'admin', 'branch', 'staff', 'category', 'vendor',
    'target_scheme', 'incentive_config', 'scoring_config', 'kitty_cutoff',
    'customer_date_correction', 'google_review_assignment',
    'rso_alert_status',   // U165: hide/restore an RSO in the "no target set" alert, entity_id = emp code
    'customer_contact_restriction', // U203: customer-level do not contact (OQ-06), entity_id = crm.customers.id
    'customer_whatsapp_consent',    // OB-19: a customer's WhatsApp opt-out (consent is assumed yes), entity_id = crm.customers.id
]);
/* lock, unlock, copy and finalize (U167) are a month's target commands
   (W9-01): each is recorded under its own name, and always, because it is
   an explicit command, not a form save. Only an 'update' that changed no
   audited field is skipped. 'unfinalize' is a Super admin's undo of a
   finalize (owner 16-Oct-2026): the removed snapshot is its before-state. */
export const ENTITY_ACTIONS = Object.freeze([
    'create', 'update', 'delete', 'deactivate',
    'lock', 'unlock', 'copy', 'finalize', 'unfinalize',
]);
export const ACTOR_TYPES = Object.freeze(['admin', 'employee']);

export const ENTITY_REASON_MAX = 1000;
const SOURCE_REF_MAX = 300;

/* The business fields each org entity is audited by. Timestamps
   (created_at, updated_at, last_login_at) are left out: they move on every
   save or sign-in and are not edits. Secrets are never listed. Entity types
   without a list (W9-01's) store their state as given, minus secrets. */
export const ENTITY_STATE_FIELDS = Object.freeze({
    /* other_staff_branch_id: the "count in Other Staff incentive" toggle - it moves pay. */
    employee: Object.freeze(['id', 'emp_code', 'full_name', 'email', 'role', 'branch_id', 'branch_ids', 'is_active', 'other_staff_branch_id']),
    admin:    Object.freeze(['id', 'full_name', 'email', 'role', 'is_active']),
    /* sells is audited: marking a showroom a warehouse removes its vendor-order cap and
       takes it out of every target and sales total, so who did it and when must be on record. */
    branch:   Object.freeze(['id', 'code', 'name', 'location', 'city', 'address', 'state', 'gmap_link', 'is_active', 'opened_on', 'sells']),
    staff:    Object.freeze(['id', 'emp_code', 'full_name', 'staff_role', 'branch_id', 'is_active']),
    category: Object.freeze(['id', 'main_category', 'category_name', 'is_active']),
});

const failure = (status, code, message, extra = {}) => Object.assign(new Error(message), { status, code, ...extra });

/** A positive integer id from a route parameter or row, or null. */
export const toEntityId = (value) => {
    if (typeof value !== 'number' && typeof value !== 'string') return null;
    if (typeof value === 'string' && !/^\d+$/.test(value.trim())) return null;
    const id = Number(value);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
};

/** The audited principal. An event needs a real signed-in account: an
 *  account type the table accepts and a positive account id. A role string
 *  alone is not an actor. Checked before any database work. */
export const requireEntityActor = (actor) => {
    const id = toEntityId(actor?.sub);
    if (!ACTOR_TYPES.includes(actor?.account_type) || id === null) {
        throw failure(401, 'ENTITY_ACTOR_REQUIRED', 'Sign in again to change master data.');
    }
    const text = (value) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 200) : null);
    return { actor_type: actor.account_type, actor_id: id, actor_name: text(actor.full_name), actor_role: text(actor.role) };
};

/** Optional change reason: trimmed text up to ENTITY_REASON_MAX, or null. */
export const normaliseChangeReason = (value) => {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') throw failure(422, 'ENTITY_REASON_INVALID', 'The reason must be text.');
    const reason = value.trim();
    if (reason.length > ENTITY_REASON_MAX) {
        throw failure(422, 'ENTITY_REASON_INVALID', `Keep the reason within ${ENTITY_REASON_MAX} characters.`);
    }
    return reason || null;
};

/* Key names that never enter a stored state, at any depth: password,
   secret, token and OTP fields, and anything named *hash. */
const SECRET_KEY = /(^|_)(password|passwd|secret|token|otp)(_|$)/i;
const HASH_KEY = /(^|_)hash$/i;
const isSecretKey = (key) => SECRET_KEY.test(key) || HASH_KEY.test(key);

const scrub = (value) => {
    if (Array.isArray(value)) return value.map(scrub);
    if (value instanceof Date) return value.toISOString();
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value)
            .filter(([key, entry]) => !isSecretKey(key) && entry !== undefined)
            .map(([key, entry]) => [key, scrub(entry)]));
    }
    return typeof value === 'bigint' ? value.toString() : value;
};

/** The stored form of one state: the entity's audited fields (or the whole
 *  object for other entity types), without secrets, or null. */
export const entityState = (entityType, row) => {
    if (row === null || row === undefined) return null;
    if (typeof row !== 'object' || Array.isArray(row)) throw new Error('An entity state must be an object.');
    const fields = ENTITY_STATE_FIELDS[entityType];
    const picked = fields
        ? Object.fromEntries(fields.filter((field) => Object.hasOwn(row, field)).map((field) => [field, row[field]]))
        : row;
    return scrub(picked);
};

const stable = (value) => {
    if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value ?? null);
};

/** 'deactivate' when the change turns an active (or unrecorded) record
 *  inactive, otherwise 'update'. Reactivation is an update. */
export const changeAction = (before, after) => (
    after?.is_active === false && before?.is_active !== false ? 'deactivate' : 'update'
);

/* Missing table or column, or a missing audit schema: the approved
   migration has not been applied to this database. */
const AUDIT_SCHEMA_ERRORS = new Set(['42P01', '42703', '3F000']);
/* The writer checks the entity type and action against the lists above
   before it inserts, so a violation of these two CHECKs means the database
   holds an older copy of the migration (for example one without U167's
   actions). Re-running the migration widens them. */
const OUTDATED_LIST_CHECKS = new Set(['entity_change_events_entity_type_check', 'entity_change_events_action_check']);
const isAuditSchemaOutdated = (error) => AUDIT_SCHEMA_ERRORS.has(error?.code)
    || (error?.code === '23514' && OUTDATED_LIST_CHECKS.has(error?.constraint));
const auditNotConfigured = (message) => failure(409, 'ENTITY_AUDIT_NOT_CONFIGURED', message);
export const isEntityAuditUnavailable = (error) => error?.code === 'ENTITY_AUDIT_NOT_CONFIGURED';

/**
 * Append one change event inside the caller's transaction.
 *
 * @param {import('pg').PoolClient} client  The transaction that made the change.
 * @param {object} event
 * @param {string} event.entityType   One of ENTITY_TYPES.
 * @param {number|string} event.entityId
 * @param {string} event.action       One of ENTITY_ACTIONS.
 * @param {object} event.actor        The signed-in account (req.user shape).
 * @param {object|null} [event.before] The locked row before the change (null for create).
 * @param {object|null} [event.after]  The row after the change (null for delete).
 * @param {boolean} [event.passwordChanged] Records password_changed:true; the hash never is.
 * @param {string|null} [event.reason]
 * @param {string|null} [event.sourceRef] Route or import row that made the change.
 * @returns {Promise<{id: string}|null>} null when an update changed no audited field.
 */
export const writeEntityChangeTx = async (client, {
    entityType, entityId, action, actor, before = null, after = null,
    passwordChanged = false, reason = null, sourceRef = null,
} = {}) => {
    if (!ENTITY_TYPES.includes(entityType)) throw new Error(`Unknown audited entity type: ${entityType}`);
    if (!ENTITY_ACTIONS.includes(action)) throw new Error(`Unknown audited action: ${action}`);
    const id = toEntityId(entityId);
    if (id === null) throw new Error('An audited change needs a positive entity id.');
    const principal = requireEntityActor(actor);
    const beforeState = entityState(entityType, before);
    let afterState = entityState(entityType, after);
    if (passwordChanged) afterState = { ...(afterState || {}), password_changed: true };
    if (!beforeState && !afterState) throw new Error('An audited change needs a before or after state.');
    // Saving a form without changing anything is not an edit.
    if (action === 'update' && beforeState && afterState && stable(beforeState) === stable(afterState)) return null;
    const ref = typeof sourceRef === 'string' && sourceRef.trim() ? sourceRef.trim().slice(0, SOURCE_REF_MAX) : null;
    try {
        const { rows } = await client.query(
            `INSERT INTO audit.entity_change_events
                    (entity_type, entity_id, action, actor_type, actor_id, actor_name, actor_role,
                     reason, source_ref, before_state, after_state)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb)
             RETURNING id`,
            [entityType, id, action, principal.actor_type, principal.actor_id, principal.actor_name,
             principal.actor_role, normaliseChangeReason(reason), ref,
             beforeState ? JSON.stringify(beforeState) : null, afterState ? JSON.stringify(afterState) : null],
        );
        return rows[0] ?? null;
    } catch (error) {
        if (isAuditSchemaOutdated(error)) {
            throw auditNotConfigured(
                'Change history is not configured. Ask an administrator to apply the approved audit migration before changing master data.');
        }
        throw error;
    }
};

/* Read-back ids: BIGINT arrives as text; a safe integer becomes a number. */
const idValue = (value) => {
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : value;
};

/**
 * One record's change trail, newest first, in fixed pages of 15 (U166).
 *
 * The single statement reads the page and the total in one snapshot. The
 * filter and order match idx_entity_change_events_entity
 * (entity_type, entity_id, id DESC). States come back as stored: secrets
 * never entered them, but customer dates can be in them, so the caller must
 * be an admin (GET /api/org/history is behind the super_admin/admin guard).
 *
 * @param {{entityType: string, entityId: number|string, page?: number|string}} query
 * @returns {Promise<{data: object[], pagination: {page: number, perPage: number, total: number, pages: number}}>}
 *   400 ENTITY_HISTORY_INVALID for an unknown entity type, an id that is not
 *   a positive whole number, or a page number too large to read; a page
 *   past the last event is an empty page with the real total. 409
 *   ENTITY_AUDIT_NOT_CONFIGURED when the audit migration is missing.
 */
export const listEntityChanges = async ({ entityType, entityId, page } = {}) => {
    if (typeof entityType !== 'string' || !ENTITY_TYPES.includes(entityType)) {
        throw failure(400, 'ENTITY_HISTORY_INVALID', `Choose a record type: ${ENTITY_TYPES.join(', ')}.`);
    }
    const id = toEntityId(entityId);
    if (id === null) throw failure(400, 'ENTITY_HISTORY_INVALID', 'Choose a record by its id, a whole number above 0.');
    const { page: current, perPage, limit, offset } = operationalPagination({ page });
    if (!Number.isSafeInteger(offset)) throw failure(400, 'ENTITY_HISTORY_INVALID', 'Choose a smaller page number.');
    let result;
    try {
        result = await pool.query(
            `SELECT counted.total, e.id, e.entity_type, e.entity_id, e.action, e.actor_type, e.actor_id, e.actor_name,
                    e.actor_role, e.reason, e.source_ref, e.before_state, e.after_state, e.created_at
               FROM (SELECT COUNT(*)::int AS total FROM audit.entity_change_events
                      WHERE entity_type = $1 AND entity_id = $2) counted
          LEFT JOIN LATERAL (
                    SELECT id, entity_type, entity_id, action, actor_type, actor_id, actor_name, actor_role,
                           reason, source_ref, before_state, after_state, created_at
                      FROM audit.entity_change_events
                     WHERE entity_type = $1 AND entity_id = $2
                  ORDER BY id DESC
                     LIMIT $3 OFFSET $4) e ON TRUE
           ORDER BY e.id DESC`,
            [entityType, id, limit, offset],
        );
    } catch (error) {
        if (isAuditSchemaOutdated(error)) {
            throw auditNotConfigured('Change history is not configured. Ask an administrator to apply the approved audit migration.');
        }
        throw error;
    }
    const total = Number(result.rows[0]?.total ?? 0);
    const data = result.rows.filter((row) => row.id !== null && row.id !== undefined).map(({ total: _total, ...row }) => ({
        ...row, id: idValue(row.id), entity_id: idValue(row.entity_id),
    }));
    return paged(data, total, { page: current, perPage });
};

/** One transaction for a change and its event. A failed ROLLBACK discards
 *  the connection instead of returning it to the pool. */
export const withEntityChangeTx = async (work) => {
    const client = await pool.connect();
    let discard;
    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch (rollbackError) { discard = rollbackError; }
        throw error;
    } finally {
        client.release(discard);
    }
};

/**
 * Which kinds of history still point at a record, as readable labels.
 *
 * Each check names a schema-qualified relation, the columns it needs and a
 * condition over alias `t` (the relation) and `p` (the bound values). A check
 * whose relation or columns do not exist in this database is skipped: with
 * no such table there is no such history.
 *
 * @param {import('pg').PoolClient} client
 * @param {{checks: {relation: string, columns: string[], match: string, label: string}[],
 *          bind: string, values: unknown[]}} spec
 *   `bind` is the typed select list for `p`, e.g. '$1::int AS id'.
 * @returns {Promise<string[]>} Labels in check order, without duplicates.
 */
export const findEntityReferencesTx = async (client, { checks, bind, values }) => {
    const wanted = new Map();
    for (const check of checks) {
        const [schema, table] = check.relation.split('.');
        for (const column of check.columns) wanted.set(`${check.relation}.${column}`, [schema, table, column]);
    }
    const parts = [...wanted.values()];
    const present = await client.query(
        `SELECT table_schema::text || '.' || table_name::text || '.' || column_name::text AS key
           FROM information_schema.columns
          WHERE (table_schema::text, table_name::text, column_name::text)
                IN (SELECT * FROM unnest($1::text[], $2::text[], $3::text[]))`,
        [parts.map((part) => part[0]), parts.map((part) => part[1]), parts.map((part) => part[2])],
    );
    const available = new Set(present.rows.map((row) => row.key));
    const runnable = checks.filter((check) => check.columns.every((column) => available.has(`${check.relation}.${column}`)));
    if (!runnable.length) return [];
    const { rows } = await client.query(
        `WITH p AS (SELECT ${bind})
         ${runnable.map((check, index) => `SELECT ${index} AS ord FROM p
             WHERE EXISTS (SELECT 1 FROM ${check.relation} t WHERE ${check.match})`).join('\n UNION ALL ')}`,
        values,
    );
    const hits = new Set(rows.map((row) => Number(row.ord)));
    return [...new Set(runnable.filter((_, index) => hits.has(index)).map((check) => check.label))];
};

const listText = (items) => (items.length <= 1 ? items.join('')
    : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

/** 409 for a delete that would drop history (OQ-04: deactivate instead). */
export const deactivateInsteadError = (noun, references, alreadyInactive = false) => failure(409, 'ORG_DEACTIVATE_INSTEAD',
    `This ${noun} has ${listText(references)}, so it cannot be deleted. `
    + (alreadyInactive ? 'It is already inactive, which keeps that history.' : 'Deactivate it instead to keep that history.'),
    { references: [...references] });
