/* ───────────────────────────────────────────────────────────────────────
   Generic CRM calling persistence.

   This is the ONLY module that writes crm.call_tasks / crm.call_events /
   crm.contact_preferences / crm.call_rules. It deliberately owns no policy:
   • which opportunities exist        → customerCallPolicy.js   (pure)
   • whether a save command is legal  → customerCallDisposition.js (pure)
   This layer authenticates, authorizes, locks, and applies.

   It never touches crm.scheme_call_tasks, crm.scheme_call_events or
   crm.celebrations — kitty lifecycle calls and occasion wishes keep their
   existing registers and editors. A reason that already has an exact source
   record is linked, not duplicated here.

   Money rule: promise_amount is an operator-reported intention. It is never a
   receipt, a collection, or proof of payment, and is never summed as revenue.
   ─────────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import { operationalPagination, paged } from '../utils/pagination.js';
import { prepareCustomerCallDisposition } from './customerCallDisposition.js';
import { customerCallOpportunityKey } from './customerCallPolicy.js';

const fail = (message, status = 400, code) => {
    const error = new Error(message);
    error.status = status;
    if (code) error.code = code;
    throw error;
};

/* ── Roles ──────────────────────────────────────────────────────────────
   Calling is operational work, so showroom staff reach it — but only their
   own showroom, and an RSO only their own assignments. Customer 360 and
   Customer MIS remain CEO-only; this queue never returns lifetime financials. */
export const CALL_QUEUE_ROLES = Object.freeze([
    'super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user',
]);
/* Creating a reason out of thin air and changing rules is a manager+ act. */
export const CALL_MANAGE_ROLES = Object.freeze([
    'super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager',
]);
const BRANCH_SCOPED_ROLES = ['admin', 'branch_manager', 'manager', 'floor_manager'];

export const GENERAL_REASON_CODES = Object.freeze([
    'purchase_thank_you', 'new_kitty_thank_you', 'draw_reminder', 'occasion',
    'shopping_inactivity', 'kitty_collection', 'maturity', 'callback',
    'customer_requested_callback', 'contact_stopped_followup', 'general',
]);
/* Reasons whose authoritative editor is an existing module. They may be
   surfaced and linked, but are never materialised into crm.call_tasks. */
export const SOURCE_OWNED_REASONS = Object.freeze(['occasion', 'kitty_collection', 'callback']);

const TZ = 'Asia/Kolkata';
export const istToday = (now = new Date()) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(now);

const cleanText = (value, max) => {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'string') fail('Text value expected.');
    if (value.includes('\0') || value.length > max) fail(`Value must be at most ${max} characters.`);
    return value.replace(/\r\n?/g, '\n').trim() || null;
};
const positiveInt = (value) => {
    const number = Number(value);
    return Number.isSafeInteger(number) && number > 0 && number <= 2147483647 ? number : null;
};
const bigintId = (value) => /^[1-9]\d{0,18}$/.test(String(value ?? '')) ? String(value) : null;
/** A real calendar date, not merely a ten-character string. "2026-13-40"
 *  matches the shape but is not a date; letting it through would push an
 *  invalid cast into Postgres and surface as a 500 instead of a clear 400. */
const ymd = (value) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const [year, month, day] = value.split('-').map(Number);
    if (year < 1900 || month < 1 || month > 12 || day < 1) return null;
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    return day <= days[month - 1] ? value : null;
};

/** Canonical identity. Never name, never phone, never account number. */
export const splitCustomerKey = (value) => {
    const key = typeof value === 'string' ? value.trim() : '';
    const split = key.indexOf('/');
    if (split < 1 || split === key.length - 1 || key.length > 256) return null;
    const branchId = positiveInt(key.slice(0, split));
    const customerId = key.slice(split + 1);
    if (!branchId || !customerId.trim() || /[\x00-\x1f\x7f]/.test(customerId)) return null;
    return { customerKey: key, branchId, customerId };
};

const actorFrom = (user) => {
    const id = positiveInt(user?.id ?? user?.sub);
    if (!id) fail('Authenticated server user is required.', 401, 'UNAUTHENTICATED');
    const role = typeof user?.role === 'string' ? user.role.trim() : '';
    if (!role) fail('Authenticated server user is required.', 401, 'UNAUTHENTICATED');
    return {
        id, role,
        name: user?.name || user?.full_name || user?.username || user?.email || null,
        empCode: positiveInt(user?.emp_code),
    };
};

const requireRole = (user, allowed) => {
    if (!user?.role || !allowed.includes(user.role)) {
        fail('You do not have permission to use the calling queue.', 403);
    }
};

/** Server-side branch / ownership scope. Never trust a client-sent branch. */
const scopeClause = (user, alias, startIndex) => {
    if (user?.role === 'super_admin') return { sql: '', params: [], nextIndex: startIndex };
    if (BRANCH_SCOPED_ROLES.includes(user?.role)) {
        const branchIds = Array.isArray(user.branch_ids)
            ? user.branch_ids.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0) : [];
        if (!branchIds.length) return { sql: 'AND 1=0', params: [], nextIndex: startIndex };
        return { sql: `AND ${alias}.branch_id=ANY($${startIndex}::int[])`, params: [branchIds], nextIndex: startIndex + 1 };
    }
    if (user?.role === 'user') {
        const empCode = positiveInt(user.emp_code);
        if (!empCode) return { sql: 'AND 1=0', params: [], nextIndex: startIndex };
        return { sql: `AND ${alias}.assigned_rso_emp_code=$${startIndex}`, params: [empCode], nextIndex: startIndex + 1 };
    }
    return { sql: 'AND 1=0', params: [], nextIndex: startIndex };
};

/* ── Contact preferences ────────────────────────────────────────────── */

const PREFERENCE_COLUMNS = `customer_key, branch_id, customer_id, do_not_call, wrong_number,
    contact_stopped, to_char(suppress_until,'YYYY-MM-DD') AS suppress_until,
    to_char(cooldown_until,'YYYY-MM-DD') AS cooldown_until, disabled_reasons,
    note, updated_by_id, updated_by_name, updated_at`;

/** Absent row = no recorded preference. That is NOT consent; it is silence. */
export const readContactPreferences = async (customerKey, client = pool) => {
    const identity = splitCustomerKey(customerKey);
    if (!identity) return null;
    const { rows } = await client.query(
        `SELECT ${PREFERENCE_COLUMNS} FROM crm.contact_preferences WHERE customer_key=$1`, [identity.customerKey]);
    return rows[0] || null;
};

/** Shape the policy module expects. Empty object when nothing is recorded. */
export const preferencesForPolicy = (row) => {
    if (!row) return {};
    return {
        do_not_call: row.do_not_call === true,
        wrong_number: row.wrong_number === true,
        contact_stopped: row.contact_stopped === true,
        suppress_until: row.suppress_until || undefined,
        cooldown_until: row.cooldown_until || undefined,
        disabled_reasons: Array.isArray(row.disabled_reasons) ? row.disabled_reasons : [],
    };
};

export const getContactPreferences = async ({ user, customerKey } = {}) => {
    requireRole(user, CALL_QUEUE_ROLES);
    const identity = splitCustomerKey(customerKey);
    if (!identity) fail('A canonical showroom/customer key is required.', 400);
    await assertCustomerInScope(user, identity);
    return { customer_key: identity.customerKey, preferences: await readContactPreferences(identity.customerKey) };
};

export const saveContactPreferences = async ({ user, customerKey, input = {} } = {}) => {
    requireRole(user, CALL_MANAGE_ROLES);
    const actor = actorFrom(user);
    const identity = splitCustomerKey(customerKey);
    if (!identity) fail('A canonical showroom/customer key is required.', 400);
    await assertCustomerInScope(user, identity);
    const allowed = new Set(['doNotCall', 'wrongNumber', 'contactStopped', 'suppressUntil', 'cooldownUntil', 'disabledReasons', 'note']);
    for (const key of Object.keys(input)) if (!allowed.has(key)) fail('Unsupported contact preference field.', 400);
    const flag = (value, field) => {
        if (value === undefined || value === null) return false;
        if (typeof value !== 'boolean') fail(`${field} must be true or false.`, 400);
        return value;
    };
    const date = (value, field) => {
        if (value === undefined || value === null || value === '') return null;
        const parsed = ymd(value);
        if (!parsed) fail(`${field} must be a YYYY-MM-DD date.`, 400);
        return parsed;
    };
    const reasons = input.disabledReasons === undefined || input.disabledReasons === null ? []
        : Array.isArray(input.disabledReasons) ? input.disabledReasons : fail('disabledReasons must be a list.', 400);
    for (const reason of reasons) {
        if (!GENERAL_REASON_CODES.includes(reason)) fail('Unknown calling reason in disabledReasons.', 400);
    }
    const { rows } = await pool.query(`
        INSERT INTO crm.contact_preferences (customer_key, branch_id, customer_id, do_not_call,
            wrong_number, contact_stopped, suppress_until, cooldown_until, disabled_reasons,
            note, updated_by_id, updated_by_name)
        VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8::date,$9::text[],$10,$11,$12)
        ON CONFLICT (customer_key) DO UPDATE SET
            do_not_call=EXCLUDED.do_not_call, wrong_number=EXCLUDED.wrong_number,
            contact_stopped=EXCLUDED.contact_stopped, suppress_until=EXCLUDED.suppress_until,
            cooldown_until=EXCLUDED.cooldown_until, disabled_reasons=EXCLUDED.disabled_reasons,
            note=EXCLUDED.note, updated_by_id=EXCLUDED.updated_by_id,
            updated_by_name=EXCLUDED.updated_by_name, updated_at=NOW()
        RETURNING ${PREFERENCE_COLUMNS}`, [
        identity.customerKey, identity.branchId, identity.customerId,
        flag(input.doNotCall, 'doNotCall'), flag(input.wrongNumber, 'wrongNumber'),
        flag(input.contactStopped, 'contactStopped'),
        date(input.suppressUntil, 'suppressUntil'), date(input.cooldownUntil, 'cooldownUntil'),
        [...new Set(reasons)], cleanText(input.note ?? null, 2000), actor.id, actor.name,
    ]);
    return { customer_key: identity.customerKey, preferences: rows[0] };
};

/* ── Call rules ─────────────────────────────────────────────────────── */

const RULE_COLUMNS = `id, reason_code, branch_id, is_enabled,
    to_char(rollout_date,'YYYY-MM-DD') AS rollout_date, label, priority, config, updated_at`;

export const listCallRules = async ({ user } = {}) => {
    requireRole(user, CALL_QUEUE_ROLES);
    const { rows } = await pool.query(
        `SELECT ${RULE_COLUMNS} FROM crm.call_rules ORDER BY reason_code, branch_id NULLS FIRST`);
    return { rows };
};

/** Rule lookup for one showroom: branch-specific row wins over the global row. */
export const rulesForBranch = async (branchId, client = pool) => {
    const { rows } = await client.query(`
        SELECT DISTINCT ON (reason_code) ${RULE_COLUMNS}
          FROM crm.call_rules
         WHERE branch_id IS NULL OR branch_id=$1
         ORDER BY reason_code, (branch_id IS NOT NULL) DESC`, [positiveInt(branchId)]);
    const byReason = new Map(rows.map((row) => [row.reason_code, row]));
    return {
        byReason,
        rolloutDate: (reason) => byReason.get(reason)?.rollout_date || null,
        disabledReasons: rows.filter((row) => row.is_enabled === false).map((row) => row.reason_code),
    };
};

export const saveCallRule = async ({ user, input = {} } = {}) => {
    requireRole(user, CALL_MANAGE_ROLES);
    const actor = actorFrom(user);
    const reasonCode = cleanText(input.reasonCode ?? null, 64);
    if (!reasonCode || !GENERAL_REASON_CODES.includes(reasonCode)) fail('Choose a supported calling reason.', 400);
    const branchId = input.branchId === null || input.branchId === undefined || input.branchId === ''
        ? null : positiveInt(input.branchId);
    if (input.branchId && !branchId) fail('branchId must be a valid showroom.', 400);
    if (branchId) await assertBranchInScope(user, branchId);
    else if (user.role !== 'super_admin') fail('Only the owner can set an all-showroom rule.', 403);
    const rollout = input.rolloutDate === null || input.rolloutDate === undefined || input.rolloutDate === ''
        ? null : ymd(input.rolloutDate) || fail('rolloutDate must be a YYYY-MM-DD date.', 400);
    const priority = input.priority === null || input.priority === undefined || input.priority === ''
        ? null : positiveInt(input.priority);
    if (priority !== null && (priority < 1 || priority > 9)) fail('priority must be between 1 and 9.', 400);
    const { rows } = await pool.query(`
        INSERT INTO crm.call_rules (reason_code, branch_id, is_enabled, rollout_date, label,
            priority, created_by_id, created_by_name, updated_by_id, updated_by_name)
        VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8,$7,$8)
        ON CONFLICT (reason_code, branch_id) DO UPDATE SET
            is_enabled=EXCLUDED.is_enabled, rollout_date=EXCLUDED.rollout_date,
            label=EXCLUDED.label, priority=EXCLUDED.priority,
            updated_by_id=EXCLUDED.updated_by_id, updated_by_name=EXCLUDED.updated_by_name,
            updated_at=NOW()
        RETURNING ${RULE_COLUMNS}`, [
        reasonCode, branchId, input.isEnabled === false ? false : true, rollout,
        cleanText(input.label ?? null, 256), priority, actor.id, actor.name,
    ]);
    return { rule: rows[0] };
};

/* ── Scope guards ───────────────────────────────────────────────────── */

async function assertBranchInScope(user, branchId) {
    if (user?.role === 'super_admin') return;
    if (BRANCH_SCOPED_ROLES.includes(user?.role)) {
        const ids = Array.isArray(user.branch_ids) ? user.branch_ids.map(Number) : [];
        if (!ids.includes(Number(branchId))) fail('This showroom is outside your access.', 403);
        return;
    }
    fail('This showroom is outside your access.', 403);
}

/** An RSO reaches a customer only through a task already assigned to them. */
async function assertCustomerInScope(user, identity) {
    if (user?.role === 'super_admin') return;
    if (BRANCH_SCOPED_ROLES.includes(user?.role)) return assertBranchInScope(user, identity.branchId);
    if (user?.role === 'user') {
        const empCode = positiveInt(user.emp_code);
        if (!empCode) fail('This customer is outside your access.', 403);
        const { rows } = await pool.query(`
            SELECT 1 FROM crm.call_tasks
             WHERE customer_key=$1 AND assigned_rso_emp_code=$2 LIMIT 1`, [identity.customerKey, empCode]);
        if (!rows[0]) fail('This customer is outside your access.', 403);
        return;
    }
    fail('This customer is outside your access.', 403);
}

/* ── Task reads ─────────────────────────────────────────────────────── */

const TASK_COLUMNS = `t.id, t.id::text AS reason_id, t.opportunity_key, t.customer_key,
    t.branch_id, t.customer_id, t.reason_code, t.reason_label, t.source_kind, t.source_key,
    to_char(t.event_date,'YYYY-MM-DD') AS event_date,
    to_char(t.due_date,'YYYY-MM-DD') AS due_date,
    to_char(t.window_end,'YYYY-MM-DD') AS window_end,
    t.priority, t.context, t.status, t.version, t.callback_at,
    t.assigned_rso_name, t.assigned_rso_emp_code, t.created_at, t.updated_at`;

const withState = (row, today) => ({
    ...row,
    state: ['completed', 'suppressed'].includes(row.status) ? 'closed'
        : row.due_date < today ? 'overdue' : row.due_date === today ? 'due' : 'upcoming',
});

/**
 * The calling queue. Filters are applied server-side; branch/owner scope is
 * never client-supplied. Showrooms selected but holding no task are reported
 * by the caller from the active roster — an empty result is not "no showroom".
 */
export const listCallQueue = async ({ user, filters = {}, now = new Date() } = {}) => {
    requireRole(user, CALL_QUEUE_ROLES);
    const today = istToday(now);
    const paging = operationalPagination({ page: filters.page });
    if (!Number.isSafeInteger(paging.offset)) fail('Page is out of range.', 400);

    const where = ['1=1'];
    const params = [];
    const next = () => `$${params.length + 1}`;

    const scope = scopeClause(user, 't', params.length + 1);
    if (scope.sql) { where.push(scope.sql.replace(/^AND /, '')); params.push(...scope.params); }

    const branchIds = Array.isArray(filters.branchIds) ? filters.branchIds.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0)
        : typeof filters.branchIds === 'string' && filters.branchIds.trim()
            ? filters.branchIds.split(',').map(Number).filter((id) => Number.isSafeInteger(id) && id > 0) : [];
    if (branchIds.length) { where.push(`t.branch_id=ANY(${next()}::int[])`); params.push(branchIds); }

    const reasons = Array.isArray(filters.reasons) ? filters.reasons
        : typeof filters.reasons === 'string' && filters.reasons.trim() ? filters.reasons.split(',') : [];
    const validReasons = reasons.map((r) => String(r).trim()).filter((r) => GENERAL_REASON_CODES.includes(r));
    if (reasons.length && !validReasons.length) fail('Unknown calling reason filter.', 400);
    if (validReasons.length) { where.push(`t.reason_code=ANY(${next()}::text[])`); params.push(validReasons); }

    const statuses = Array.isArray(filters.statuses) ? filters.statuses
        : typeof filters.statuses === 'string' && filters.statuses.trim() ? filters.statuses.split(',') : [];
    const validStatuses = statuses.map((s) => String(s).trim())
        .filter((s) => ['open', 'follow_up_scheduled', 'completed', 'suppressed'].includes(s));
    if (statuses.length && !validStatuses.length) fail('Unknown status filter.', 400);
    if (validStatuses.length) { where.push(`t.status=ANY(${next()}::text[])`); params.push(validStatuses); }
    else where.push(`t.status IN ('open','follow_up_scheduled')`);

    if (filters.state === 'overdue') { where.push(`t.due_date < ${next()}::date`); params.push(today); }
    else if (filters.state === 'due') { where.push(`t.due_date = ${next()}::date`); params.push(today); }
    else if (filters.state === 'upcoming') { where.push(`t.due_date > ${next()}::date`); params.push(today); }
    else if (filters.state && filters.state !== 'all') fail('Unknown queue state filter.', 400);

    const from = ymd(filters.from);
    const to = ymd(filters.to);
    if (filters.from && !from) fail('from must be a YYYY-MM-DD date.', 400);
    if (filters.to && !to) fail('to must be a YYYY-MM-DD date.', 400);
    if (from) { where.push(`t.due_date >= ${next()}::date`); params.push(from); }
    if (to) { where.push(`t.due_date <= ${next()}::date`); params.push(to); }

    const rso = positiveInt(filters.rsoEmpCode);
    if (filters.rsoEmpCode && !rso) fail('rsoEmpCode must be a valid employee code.', 400);
    if (rso) { where.push(`t.assigned_rso_emp_code=${next()}`); params.push(rso); }

    const search = cleanText(filters.q ?? null, 120);
    if (search) {
        // Customer ID is matched exactly; name is a contains match. Never a
        // global phone-only match: identity stays showroom + customer ID.
        const idIndex = params.length + 1;
        const nameIndex = params.length + 2;
        where.push(`(t.customer_id = $${idIndex} OR c.name ILIKE $${nameIndex})`);
        params.push(search, `%${search.replace(/[%_\\]/g, '\\$&')}%`);
    }
    const customerKey = filters.customerKey ? splitCustomerKey(filters.customerKey) : null;
    if (filters.customerKey && !customerKey) fail('customerKey must be the canonical showroom/customer key.', 400);
    if (customerKey) { where.push(`t.customer_key=${next()}`); params.push(customerKey.customerKey); }

    const joinSql = `FROM crm.call_tasks t
        LEFT JOIN crm.customers c ON c.branch_id=t.branch_id AND c.cust_id=t.customer_id
        LEFT JOIN core.branches b ON b.id=t.branch_id
        LEFT JOIN crm.contact_preferences p ON p.customer_key=t.customer_key`;
    const fromSql = `${joinSql} WHERE ${where.join(' AND ')}`;

    const [countResult, rowsResult] = await Promise.all([
        pool.query(`SELECT COUNT(*)::int AS total ${fromSql}`, params),
        pool.query(`
            SELECT ${TASK_COLUMNS}, c.name AS customer_name, c.mobile AS customer_mobile,
                   c.rso_name AS customer_rso_name, b.code AS branch_code, b.name AS branch_name,
                   p.contact_stopped, p.do_not_call, p.wrong_number,
                   to_char(p.suppress_until,'YYYY-MM-DD') AS suppress_until,
                   to_char(p.cooldown_until,'YYYY-MM-DD') AS cooldown_until
              ${fromSql}
             ORDER BY t.due_date ASC, t.priority ASC, t.id ASC
             LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, paging.limit, paging.offset]),
    ]);
    const result = paged(rowsResult.rows.map((row) => withState(row, today)), countResult.rows[0]?.total, paging);
    return { rows: result.data, pagination: result.pagination, as_of: today };
};

/** Queue totals by state, for the dashboard header. Same scope, same filters. */
export const callQueueSummary = async ({ user, filters = {}, now = new Date() } = {}) => {
    requireRole(user, CALL_QUEUE_ROLES);
    const today = istToday(now);
    const params = [today];
    const scope = scopeClause(user, 't', 2);
    const branchIds = Array.isArray(filters.branchIds) ? filters.branchIds.map(Number).filter(Boolean)
        : typeof filters.branchIds === 'string' && filters.branchIds.trim()
            ? filters.branchIds.split(',').map(Number).filter(Boolean) : [];
    params.push(...scope.params);
    let branchSql = '';
    if (branchIds.length) { branchSql = `AND t.branch_id=ANY($${params.length + 1}::int[])`; params.push(branchIds); }
    const { rows } = await pool.query(`
        SELECT COUNT(*) FILTER (WHERE t.due_date < $1::date)::int AS overdue,
               COUNT(*) FILTER (WHERE t.due_date = $1::date)::int AS due_today,
               COUNT(*) FILTER (WHERE t.due_date > $1::date)::int AS upcoming,
               COUNT(*) FILTER (WHERE t.status='follow_up_scheduled')::int AS follow_ups,
               COUNT(*)::int AS open_total
          FROM crm.call_tasks t
         WHERE t.status IN ('open','follow_up_scheduled') ${scope.sql} ${branchSql}`, params);
    return { as_of: today, ...rows[0] };
};

/** Every persisted task + conversation for one customer (Customer 360). */
export const customerCallRecords = async ({ user, customerKey, now = new Date() } = {}) => {
    requireRole(user, CALL_QUEUE_ROLES);
    const identity = splitCustomerKey(customerKey);
    if (!identity) fail('A canonical showroom/customer key is required.', 400);
    await assertCustomerInScope(user, identity);
    const today = istToday(now);
    const [taskResult, eventResult, preferences] = await Promise.all([
        pool.query(`SELECT ${TASK_COLUMNS} FROM crm.call_tasks t
                     WHERE t.customer_key=$1
                     ORDER BY (t.status IN ('open','follow_up_scheduled')) DESC, t.due_date ASC, t.id ASC`,
        [identity.customerKey]),
        pool.query(`
            SELECT e.id, e.task_id, e.outcome, e.successful_contact, e.target_status, e.remark,
                   e.callback_at, e.promise_amount::text AS promise_amount,
                   to_char(e.promise_date,'YYYY-MM-DD') AS promise_date, e.promise_basis,
                   e.visit_intent, e.service_note, e.covered_task_ids, e.actor_id, e.actor_name,
                   e.actor_role, e.occurred_at, t.reason_code, t.reason_label
              FROM crm.call_events e
              JOIN crm.call_tasks t ON t.id=e.task_id
             WHERE e.customer_key=$1
             ORDER BY e.occurred_at DESC, e.id DESC
             LIMIT 200`, [identity.customerKey]),
        readContactPreferences(identity.customerKey),
    ]);
    return {
        customer_key: identity.customerKey,
        as_of: today,
        tasks: taskResult.rows.map((row) => withState(row, today)),
        events: eventResult.rows,
        preferences,
        definitions: {
            promise_basis: 'A payment promise is what the customer said on the call. It is never a receipt, a collection or proof of payment.',
        },
    };
};

/* ── Task creation ──────────────────────────────────────────────────── */

const insertTask = async (client, task) => {
    const { rows } = await client.query(`
        INSERT INTO crm.call_tasks (opportunity_key, customer_key, branch_id, customer_id,
            reason_code, reason_label, source_kind, source_key, event_date, due_date, window_end,
            priority, context, assigned_rso_name, assigned_rso_emp_code, created_by_id, created_by_name)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10::date,$11::date,$12,$13::jsonb,$14,$15,$16,$17)
        ON CONFLICT (opportunity_key) DO NOTHING
        RETURNING ${TASK_COLUMNS.replace(/\bt\./g, '')}`, [
        task.opportunityKey, task.customerKey, task.branchId, task.customerId,
        task.reasonCode, task.reasonLabel, task.sourceKind, task.sourceKey,
        task.eventDate, task.dueDate, task.windowEnd, task.priority,
        JSON.stringify(task.context || {}), task.assignedRsoName, task.assignedRsoEmpCode,
        task.actorId, task.actorName,
    ]);
    if (rows[0]) return { task: rows[0], created: true };
    const existing = await client.query(
        `SELECT ${TASK_COLUMNS} FROM crm.call_tasks t WHERE t.opportunity_key=$1`, [task.opportunityKey]);
    return { task: existing.rows[0], created: false };
};

/**
 * Materialise derived suggestions into real, editable tasks.
 *
 * Only reasons this module owns are written. occasion / kitty_collection /
 * callback keep their existing registers, so writing them here would create a
 * second source of truth for the same conversation.
 */
export const materialiseCallTasks = async ({ user, customerKey, suggestions = [], assignedRso = {}, now = new Date() } = {}) => {
    requireRole(user, CALL_QUEUE_ROLES);
    const actor = actorFrom(user);
    const identity = splitCustomerKey(customerKey);
    if (!identity) fail('A canonical showroom/customer key is required.', 400);
    await assertCustomerInScope(user, identity);
    if (!Array.isArray(suggestions)) fail('suggestions must be a list.', 400);
    const today = istToday(now);
    const rules = await rulesForBranch(identity.branchId);
    const created = [];
    const skipped = [];
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        /* Suppression is checked here as well as in the policy module. A
           derived suggestion must never become a queued task for a customer
           who has asked not to be called, whatever the caller passed in. */
        const preferences = await readContactPreferences(identity.customerKey, client);
        const stopped = preferences?.contact_stopped === true || preferences?.do_not_call === true
            || preferences?.wrong_number === true
            || (preferences?.suppress_until && preferences.suppress_until >= today)
            || (preferences?.cooldown_until && preferences.cooldown_until >= today);
        if (stopped) {
            await client.query('ROLLBACK');
            return { as_of: today, created: [],
                skipped: suggestions.map((s) => ({ reason: s?.reason ?? null, code: 'contact_suppressed' })) };
        }
        const preferenceDisabled = new Set(preferencesForPolicy(preferences).disabled_reasons || []);
        for (const suggestion of suggestions) {
            const reason = suggestion?.reason;
            if (!GENERAL_REASON_CODES.includes(reason)) { skipped.push({ reason, code: 'unknown_reason' }); continue; }
            if (SOURCE_OWNED_REASONS.includes(reason)) { skipped.push({ reason, code: 'owned_by_source_register' }); continue; }
            if (suggestion.customer_key !== identity.customerKey) { skipped.push({ reason, code: 'identity_mismatch' }); continue; }
            if (rules.byReason.get(reason)?.is_enabled === false) { skipped.push({ reason, code: 'reason_disabled' }); continue; }
            if (preferenceDisabled.has(reason)) { skipped.push({ reason, code: 'reason_disabled_for_customer' }); continue; }
            const dueDate = ymd(suggestion.due_date);
            if (!dueDate) { skipped.push({ reason, code: 'invalid_due_date' }); continue; }
            const opportunityKey = typeof suggestion.key === 'string' && suggestion.key
                ? suggestion.key
                : customerCallOpportunityKey({ reason, customer_key: identity.customerKey,
                    source_kind: suggestion.source?.kind, source_key: suggestion.source?.key,
                    event_date: suggestion.event_date, band: suggestion.band || '' });
            const result = await insertTask(client, {
                opportunityKey, customerKey: identity.customerKey, branchId: identity.branchId,
                customerId: identity.customerId, reasonCode: reason,
                reasonLabel: cleanText(suggestion.label ?? null, 256),
                sourceKind: cleanText(suggestion.source?.kind ?? null, 64),
                sourceKey: cleanText(suggestion.source?.key ?? null, 256),
                eventDate: ymd(suggestion.event_date), dueDate, windowEnd: ymd(suggestion.window_end),
                priority: positiveInt(suggestion.priority) && suggestion.priority <= 9 ? suggestion.priority : 5,
                context: suggestion.context || {},
                assignedRsoName: cleanText(assignedRso.name ?? null, 256),
                assignedRsoEmpCode: positiveInt(assignedRso.empCode),
                actorId: actor.id, actorName: actor.name,
            });
            if (result.created) created.push(result.task);
            else skipped.push({ reason, code: 'already_tracked', task_id: result.task?.id });
        }
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
    return { as_of: today, created: created.map((row) => withState(row, today)), skipped };
};

/** A manager-created reason. Always a real persisted task, never a suggestion. */
export const createGeneralCallTask = async ({ user, input = {}, now = new Date() } = {}) => {
    requireRole(user, CALL_MANAGE_ROLES);
    const actor = actorFrom(user);
    const identity = splitCustomerKey(input.customerId);
    if (!identity) fail('A canonical showroom/customer key is required.', 400);
    await assertCustomerInScope(user, identity);
    const reasonCode = GENERAL_REASON_CODES.includes(input.reasonCode) ? input.reasonCode : null;
    if (!reasonCode) fail('Choose a supported calling reason.', 400);
    if (SOURCE_OWNED_REASONS.includes(reasonCode)) {
        fail('This reason is managed by its own calling register. Open that record instead.', 400);
    }
    const today = istToday(now);
    const dueDate = ymd(input.dueDate) || today;
    if (input.dueDate && !ymd(input.dueDate)) fail('dueDate must be a YYYY-MM-DD date.', 400);
    const label = cleanText(input.label ?? null, 256);
    if (!label) fail('A short call reason title is required.', 400);
    const customer = await pool.query(
        `SELECT 1 FROM crm.customers WHERE branch_id=$1 AND cust_id=$2 LIMIT 1`,
        [identity.branchId, identity.customerId]);
    if (!customer.rows[0]) fail('Customer not found for this showroom.', 404);

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        // A manager task is its own occurrence: the creation instant keeps two
        // deliberate tasks for the same reason from colliding on one key.
        const opportunityKey = customerCallOpportunityKey({
            reason: reasonCode, customer_key: identity.customerKey, source_kind: 'manual',
            source_key: `${actor.id}:${new Date(now).toISOString()}`, event_date: dueDate, band: 'manual',
        });
        const result = await insertTask(client, {
            opportunityKey, customerKey: identity.customerKey, branchId: identity.branchId,
            customerId: identity.customerId, reasonCode, reasonLabel: label,
            sourceKind: 'manual', sourceKey: `user:${actor.id}`,
            eventDate: dueDate, dueDate, windowEnd: null,
            priority: positiveInt(input.priority) && input.priority <= 9 ? input.priority : 5,
            context: { created_reason: cleanText(input.note ?? null, 2000), basis: 'manager_created' },
            assignedRsoName: cleanText(input.assignedRsoName ?? null, 256),
            assignedRsoEmpCode: positiveInt(input.assignedRsoEmpCode),
            actorId: actor.id, actorName: actor.name,
        });
        await client.query('COMMIT');
        return { task: withState(result.task, today) };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
};

/* ── The save ───────────────────────────────────────────────────────── */

const eventRow = (row) => ({
    id: String(row.id), task_id: String(row.task_id), outcome: row.outcome,
    successful_contact: row.successful_contact, target_status: row.target_status,
    remark: row.remark, callback_at: row.callback_at,
    promise_amount: row.promise_amount === null ? null : String(row.promise_amount),
    promise_date: row.promise_date, promise_basis: row.promise_basis,
    visit_intent: row.visit_intent, service_note: row.service_note,
    covered_task_ids: (row.covered_task_ids || []).map(String),
    actor_id: row.actor_id, actor_name: row.actor_name, actor_role: row.actor_role,
    occurred_at: row.occurred_at,
});

/**
 * Record one conversation.
 *
 * Everything the pure validator demands happens inside ONE transaction:
 * the selected tasks are locked, their version AND status are re-read from the
 * locked rows, current contact suppression is re-checked, the event is appended
 * under a unique idempotency key, and only then are task versions bumped.
 * A replayed idempotency key returns the original event instead of writing again.
 */
export const saveCustomerCall = async ({ user, input = {}, now = new Date() } = {}) => {
    requireRole(user, CALL_QUEUE_ROLES);
    const actor = actorFrom(user);
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('A call disposition is required.', 400);
    const identity = splitCustomerKey(input.customerId);
    if (!identity) fail('A canonical showroom/customer key is required.', 400);
    const primaryTaskId = bigintId(input.taskId);
    if (!primaryTaskId) fail('A valid task is required.', 400);

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        /* 1. Replay guard first: a retry must never re-apply task updates. */
        if (typeof input.idempotencyKey === 'string' && input.idempotencyKey) {
            const replay = await client.query(`
                SELECT e.id, e.task_id, e.outcome, e.successful_contact, e.target_status, e.remark,
                       e.callback_at, e.promise_amount::text AS promise_amount,
                       to_char(e.promise_date,'YYYY-MM-DD') AS promise_date, e.promise_basis,
                       e.visit_intent, e.service_note, e.covered_task_ids, e.actor_id,
                       e.actor_name, e.actor_role, e.occurred_at
                  FROM crm.call_events e
                 WHERE e.customer_key=$1 AND e.idempotency_key=$2`,
            [identity.customerKey, input.idempotencyKey]);
            if (replay.rows[0]) {
                const tasks = await client.query(
                    `SELECT ${TASK_COLUMNS} FROM crm.call_tasks t WHERE t.id=ANY($1::bigint[]) ORDER BY t.id`,
                    [replay.rows[0].covered_task_ids]);
                await client.query('COMMIT');
                const today = istToday(now);
                return { replayed: true, event: eventRow(replay.rows[0]),
                    tasks: tasks.rows.map((row) => withState(row, today)) };
            }
        }

        /* 2. Lock every task this conversation claims. Ordered by id so two
              concurrent saves can never deadlock against each other. */
        const claimedIds = [primaryTaskId, ...(Array.isArray(input.coveredReasonIds) ? input.coveredReasonIds : [])]
            .map((value) => bigintId(value)).filter(Boolean);
        if (!claimedIds.length) fail('Select at least one reason covered by this call.', 400);
        const locked = await client.query(`
            SELECT ${TASK_COLUMNS} FROM crm.call_tasks t
             WHERE t.id=ANY($1::bigint[]) AND t.customer_key=$2
             ORDER BY t.id
             FOR UPDATE`, [[...new Set(claimedIds)], identity.customerKey]);
        const byId = new Map(locked.rows.map((row) => [String(row.id), row]));
        const primary = byId.get(primaryTaskId);
        if (!primary) fail('This calling task is not available for this customer.', 404, 'TASK_NOT_FOUND');
        await assertTaskOwnership(user, locked.rows);

        /* 3. Re-read suppression from the same snapshot. */
        const preferences = await readContactPreferences(identity.customerKey, client);
        const today = istToday(now);
        const contactStopped = preferences?.contact_stopped === true || preferences?.do_not_call === true
            || preferences?.wrong_number === true
            || (preferences?.suppress_until && preferences.suppress_until >= today)
            || (preferences?.cooldown_until && preferences.cooldown_until >= today);

        /* 4. Validate the command against the locked snapshot. */
        const command = prepareCustomerCallDisposition({
            input,
            context: {
                authenticated: true,
                actor: { id: actor.id, role: actor.role, name: actor.name },
                task: { id: primaryTaskId, reasonId: primaryTaskId, customerId: identity.customerKey,
                    version: primary.version, status: primary.status, authorized: true },
                reasons: locked.rows.map((row) => ({ id: String(row.id), taskId: String(row.id),
                    customerId: row.customer_key, version: row.version, status: row.status, authorized: true })),
                contactStopped: contactStopped === true,
            },
            now: new Date(now),
        });

        /* 5. Append the event. The unique index is the real duplicate guard —
              a concurrent identical submit loses here, not in a task update. */
        const coveredIds = command.preconditions.map((p) => p.taskId);
        let inserted;
        try {
            inserted = await client.query(`
                INSERT INTO crm.call_events (task_id, customer_key, branch_id, idempotency_key,
                    outcome, successful_contact, target_status, remark, callback_at,
                    promise_amount, promise_date, promise_basis, visit_intent, service_note,
                    covered_task_ids, actor_id, actor_name, actor_role, occurred_at)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::timestamptz,$10::numeric,$11::date,$12,$13,$14,
                        $15::bigint[],$16,$17,$18,$19::timestamptz)
                RETURNING id, task_id, outcome, successful_contact, target_status, remark, callback_at,
                          promise_amount::text AS promise_amount,
                          to_char(promise_date,'YYYY-MM-DD') AS promise_date, promise_basis,
                          visit_intent, service_note, covered_task_ids, actor_id, actor_name,
                          actor_role, occurred_at`, [
                command.primaryTaskId, identity.customerKey, identity.branchId, command.idempotencyKey,
                command.event.outcome, command.event.successfulContact,
                command.taskUpdates[0].targetStatus, command.event.remark, command.event.callbackAt,
                command.event.promise?.amount ?? null, command.event.promise?.date ?? null,
                command.event.promise?.basis ?? null, command.event.visitIntent, command.event.serviceNote,
                coveredIds, command.actor.id, command.actor.name, command.actor.role, command.occurredAt,
            ]);
        } catch (error) {
            if (error?.code === '23505') fail('This call was already saved.', 409, 'DUPLICATE_CALL_SAVE');
            throw error;
        }

        /* 6. Apply task updates under the exact expected version. */
        for (const update of command.taskUpdates) {
            const expected = command.preconditions.find((p) => p.taskId === update.taskId);
            const applied = await client.query(`
                UPDATE crm.call_tasks
                   SET status=$1, version=version+1, updated_at=NOW(),
                       callback_at=CASE WHEN $1='follow_up_scheduled' THEN $2::timestamptz ELSE NULL END
                 WHERE id=$3 AND version=$4 AND status=$5
                 RETURNING id`, [update.targetStatus, update.callbackAt, update.taskId,
                expected.expectedVersion, expected.expectedStatus]);
            if (!applied.rowCount) fail('This task changed while saving. Reload before saving.', 409, 'STALE_CALL_TASK');
        }

        /* 7. Contact stop suppresses this customer's remaining follow-ups. */
        let suppressed = [];
        if (command.contactPreferenceChange) {
            const stop = command.contactPreferenceChange.kind === 'contact_stopped';
            await client.query(`
                INSERT INTO crm.contact_preferences (customer_key, branch_id, customer_id,
                    wrong_number, contact_stopped, updated_by_id, updated_by_name)
                VALUES ($1,$2,$3,$4,$5,$6,$7)
                ON CONFLICT (customer_key) DO UPDATE SET
                    wrong_number = crm.contact_preferences.wrong_number OR EXCLUDED.wrong_number,
                    contact_stopped = crm.contact_preferences.contact_stopped OR EXCLUDED.contact_stopped,
                    updated_by_id=EXCLUDED.updated_by_id, updated_by_name=EXCLUDED.updated_by_name,
                    updated_at=NOW()`, [
                identity.customerKey, identity.branchId, identity.customerId,
                !stop, stop, actor.id, actor.name]);
            const rest = await client.query(`
                UPDATE crm.call_tasks
                   SET status='suppressed', version=version+1, callback_at=NULL, updated_at=NOW()
                 WHERE customer_key=$1 AND status IN ('open','follow_up_scheduled')
                 RETURNING id`, [identity.customerKey]);
            suppressed = rest.rows.map((row) => String(row.id));
        }

        const refreshed = await client.query(
            `SELECT ${TASK_COLUMNS} FROM crm.call_tasks t WHERE t.customer_key=$1 AND t.id=ANY($2::bigint[]) ORDER BY t.id`,
            [identity.customerKey, coveredIds]);
        await client.query('COMMIT');
        return {
            replayed: false,
            event: eventRow(inserted.rows[0]),
            tasks: refreshed.rows.map((row) => withState(row, today)),
            suppressed_task_ids: suppressed,
        };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
};

/** An RSO may only dispose tasks assigned to them; staff only their showroom. */
async function assertTaskOwnership(user, tasks) {
    if (user?.role === 'super_admin') return;
    if (BRANCH_SCOPED_ROLES.includes(user?.role)) {
        const ids = Array.isArray(user.branch_ids) ? user.branch_ids.map(Number) : [];
        for (const task of tasks) {
            if (!ids.includes(Number(task.branch_id))) fail('This calling task is outside your access.', 403);
        }
        return;
    }
    if (user?.role === 'user') {
        const empCode = positiveInt(user.emp_code);
        for (const task of tasks) {
            if (!empCode || Number(task.assigned_rso_emp_code) !== empCode) {
                fail('This calling task is outside your access.', 403);
            }
        }
        return;
    }
    fail('This calling task is outside your access.', 403);
}
