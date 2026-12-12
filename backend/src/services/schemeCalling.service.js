/* CRM monthly scheme-calling register.
   - task owner = scheme-origin RSO employee code
   - admin: all; manager: assigned branches; user: own scheme RSO code
   - operational lists are fixed at PAGINATION_PAGE_SIZE rows
   - events are append-only and prior months are read-only
   - a call append is idempotent per request key and refuses a stale writer
     (409) when another agent saved first
   - W9-02 (owner decisions OQ-05, OQ-06): every scheme call is an outbound
     call, so a call status (CONTACT_CALL_STATUSES) for a customer marked do
     not contact in crm.customers (matched by showroom and customer code) is
     refused with 409 before anything is written. 'paid_resolved' and
     'pending' record no contact, so the register can still be closed as
     paid for a customer who pays at the counter. Rows carry that state as
     contact_restriction. An RSO sees only
     tasks carrying their own RSO code, which are their own assigned calls, so
     their mobile stays in full (contactPrivacy purpose 'assigned_call').
   - W11-02 (owner decision OQ-15, batch 6): a call is recorded as a call
     result (connected / no answer / busy / switched off / wrong number) and,
     for a connected call, a customer outcome. call_status stays as the
     register status every filter, report and callback rule reads
     (registerStatusOf; the table is in 2026_09_13_customer_workflows.sql).
     The outcome 'do_not_contact' needs a remark and marks the customer do
     not contact in the same transaction (OQ-06).
   - Draw date (owner request 4-Oct-2026): the list can be narrowed to the
     accounts whose draw is on one date, in any calling month, and on request
     it also returns the draw dates the same list holds, for the calendar of
     that filter. */

import { createHash } from 'node:crypto';

import { pool } from '../config/db.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import { ownsRsoCodeInShowroomSql, rsoEmpNumber } from '../utils/rso.js';
import { coverageFor, rosterFor } from './branchRoster.service.js';
import {
    changeContactRestrictionTx, contactMaskedFor, contactNotConfiguredError, contactRestrictedError, contactRestrictedSql,
    contactRestrictionJsonSql, contactRestrictionOf, maskContact, withContactColumns,
} from './contactPrivacy.service.js';
import { callingContext } from './crmInsights.service.js';

export const CALL_STATUSES = [
    'pending',
    'payment_promised',
    'paid_resolved',
    'follow_up',
    'no_answer',
    'busy',
    'wrong_number',
    'refused',
];
/* The statuses that record a call to the customer: an attempt or its answer.
   They are refused for a do-not-contact customer (OQ-06). The other two,
   'pending' and 'paid_resolved', record no contact and stay recordable; the
   owner is asked to confirm that reading of OQ-06 (recorded follow-up). */
export const CONTACT_CALL_STATUSES = Object.freeze(['payment_promised', 'follow_up', 'no_answer', 'busy', 'wrong_number', 'refused']);
const CONTACT_CALL_STATUS_SET = new Set(CONTACT_CALL_STATUSES);
export const DUE_STATUSES = ['all', 'pending', 'clear', 'overdue', 'due_soon'];
/* Statuses that carry a callback date (the outcomes Callback requested and
   Payment promised). */
export const FOLLOW_UP_DATE_STATUSES = Object.freeze(['follow_up', 'payment_promised']);

/* ─── Call result and customer outcome (W11-02, OQ-15) ──────────────────
   A call result says what happened on the line; a customer outcome what a
   connected customer decided. 'paid_resolved' is the one outcome that can be
   recorded without a call (a payment at the counter). The register status
   (call_status, CALL_STATUSES) is derived from the pair. */
export const CALL_RESULTS = Object.freeze(['connected', 'no_answer', 'busy', 'switched_off', 'wrong_number']);
export const CUSTOMER_OUTCOMES = Object.freeze(['payment_promised', 'follow_up', 'paid_resolved', 'refused', 'do_not_contact']);
const CALL_RESULT_SET = new Set(CALL_RESULTS);
const CUSTOMER_OUTCOME_SET = new Set(CUSTOMER_OUTCOMES);
/* The single codes a request may send as `status`: each register status,
   plus 'switched_off' and 'do_not_contact', stands for exactly one pair. */
export const STATUS_SPLIT = Object.freeze({
    pending: Object.freeze([null, null]),
    paid_resolved: Object.freeze([null, 'paid_resolved']),
    payment_promised: Object.freeze(['connected', 'payment_promised']),
    follow_up: Object.freeze(['connected', 'follow_up']),
    refused: Object.freeze(['connected', 'refused']),
    do_not_contact: Object.freeze(['connected', 'do_not_contact']),
    no_answer: Object.freeze(['no_answer', null]),
    busy: Object.freeze(['busy', null]),
    switched_off: Object.freeze(['switched_off', null]),
    wrong_number: Object.freeze(['wrong_number', null]),
});
export const STATUS_INPUTS = Object.freeze(Object.keys(STATUS_SPLIT));

/** The register status of a call result and customer outcome; a pair that
 *  cannot happen is a 400 on the field at fault. */
export const registerStatusOf = (callResult, customerOutcome) => {
    if (callResult === null) {
        if (customerOutcome === null) return 'pending';
        if (customerOutcome === 'paid_resolved') return 'paid_resolved';
        return fail('Only Paid / resolved can be recorded without a call. Choose the call result first.', 400, { field: 'callResult' });
    }
    if (callResult === 'connected') {
        if (customerOutcome === null) return fail('Choose what the customer decided on the connected call.', 400, { field: 'customerOutcome' });
        return customerOutcome === 'do_not_contact' ? 'refused' : customerOutcome;
    }
    if (customerOutcome !== null) return fail('A call that did not reach the customer has no customer outcome.', 400, { field: 'customerOutcome' });
    return callResult === 'switched_off' ? 'no_answer' : callResult;
};

const splitValue = (value, allowed, field, label) => {
    if (value === undefined || value === null || value === '') return null;
    const code = String(value).trim();
    if (!allowed.has(code)) fail(`Choose a supported ${label}.`, 400, { field });
    return code;
};

/** The call a request describes: callResult and customerOutcome, or one
 *  `status` code (STATUS_INPUTS). When both are sent they must agree. */
export const parseCallSplit = ({ status, callResult, customerOutcome } = {}) => {
    const code = status === undefined || status === null ? '' : String(status).trim();
    if (code && !Object.hasOwn(STATUS_SPLIT, code)) fail('Invalid callStatus.', 400, { field: 'status' });
    if (callResult !== undefined || customerOutcome !== undefined) {
        const result = splitValue(callResult, CALL_RESULT_SET, 'callResult', 'call result');
        const outcome = splitValue(customerOutcome, CUSTOMER_OUTCOME_SET, 'customerOutcome', 'customer outcome');
        const registerStatus = registerStatusOf(result, outcome);
        if (code) {
            const [codeResult, codeOutcome] = STATUS_SPLIT[code];
            const agrees = (codeResult === result && codeOutcome === outcome)
                || (code === 'paid_resolved' && outcome === 'paid_resolved');
            if (!agrees) fail('The status does not match the call result and customer outcome.', 400, { field: 'status' });
        }
        return { callResult: result, customerOutcome: outcome, registerStatus };
    }
    if (!code) fail('status is required.', 400, { field: 'status' });
    const [result, outcome] = STATUS_SPLIT[code];
    return { callResult: result, customerOutcome: outcome, registerStatus: registerStatusOf(result, outcome) };
};

/* Reads: a row the service wrote with the split (or the migration
   backfilled) carries it; a row an older service wrote after the migration
   (status_split_source NULL) is read through the same mapping. */
const LEGACY_SPLIT_SQL = (alias, position) => `CASE ${alias}.call_status ${CALL_STATUSES
    .map((status) => `WHEN '${status}' THEN ${STATUS_SPLIT[status][position] ? `'${STATUS_SPLIT[status][position]}'` : 'NULL'}`).join(' ')} END`;
export const callResultSql = (alias) => `CASE WHEN ${alias}.status_split_source IS NULL THEN ${LEGACY_SPLIT_SQL(alias, 0)} ELSE ${alias}.call_result END`;
export const customerOutcomeSql = (alias) => `CASE WHEN ${alias}.status_split_source IS NULL THEN ${LEGACY_SPLIT_SQL(alias, 1)} ELSE ${alias}.customer_outcome END`;

/* Promised callbacks (W5-01, CRM-07): the latest event of a task is a
   Follow-up or Payment Promised with a follow_up_date of today (due_today) or
   earlier (overdue). Only the current register is actionable. */
export const CALLBACK_STATUSES = Object.freeze(['due_today', 'overdue']);

const CALL_STATUS_SET = new Set(CALL_STATUSES);
const DUE_STATUS_SET = new Set(DUE_STATUSES);
const FOLLOW_UP_DATE_STATUS_SET = new Set(FOLLOW_UP_DATE_STATUSES);
const CALLBACK_STATUS_SET = new Set(CALLBACK_STATUSES);
const FOLLOW_UP_DATE_STATUS_SQL = `(${FOLLOW_UP_DATE_STATUSES.map((status) => `'${status}'`).join(',')})`;

/* Callbacks across a month change (W5-01 note): a callback promised in last
   month's register for a day of this month stays this month's callback until
   this month's task of the same scheme account has a call of its own. lv is
   last month's latest event of that account, read only while the current
   task (`eventAlias`) has none. `cycleRef` holds the first day of the
   register month. */
export const carriedEventJoin = (taskAlias, eventAlias, cycleRef) => `LEFT JOIN LATERAL (
            SELECT pe.id, pe.call_status, pe.follow_up_date, pe.remark, to_char(pt.cycle_month,'YYYY-MM') AS cycle_month
              FROM crm.scheme_call_tasks pt
              JOIN crm.scheme_call_events pe ON pe.task_id = pt.id
             WHERE ${eventAlias}.id IS NULL
               AND pt.cycle_month = (${cycleRef}::date - INTERVAL '1 month')::date
               AND pt.scheme_account_key = ${taskAlias}.scheme_account_key
             ORDER BY pe.created_at DESC, pe.id DESC
             LIMIT 1) lv ON TRUE`;
/* The carried promise counts only when it names a day of this month. */
const carriedActiveSql = (cycleRef) => `(lv.call_status IN ${FOLLOW_UP_DATE_STATUS_SQL} AND lv.follow_up_date >= ${cycleRef}::date)`;

/** SQL predicate for a callback state on a latest-event alias. `dayRef` is a
 *  bound placeholder holding the IST business date. With `carriedCycleRef`
 *  (the current register's first day), a promise carried from last month
 *  (carriedEventJoin, alias lv) counts too. One definition serves the
 *  register filter, its KPI counts and the CRM work queue. */
export const callbackPredicate = (callbackStatus, eventAlias, dayRef, carriedCycleRef = null) => {
    if (!CALLBACK_STATUS_SET.has(callbackStatus)) throw new Error('Unknown callback status.');
    const comparison = callbackStatus === 'due_today' ? '=' : '<';
    if (!carriedCycleRef) {
        return `${eventAlias}.call_status IN ${FOLLOW_UP_DATE_STATUS_SQL} AND ${eventAlias}.follow_up_date ${comparison} ${dayRef}::date`;
    }
    const carried = carriedActiveSql(carriedCycleRef);
    return `COALESCE(${eventAlias}.call_status, CASE WHEN ${carried} THEN lv.call_status END) IN ${FOLLOW_UP_DATE_STATUS_SQL}
        AND COALESCE(${eventAlias}.follow_up_date, CASE WHEN ${carried} THEN lv.follow_up_date END) ${comparison} ${dayRef}::date`;
};

/* ─── Calling order (owner request 2-Oct-2026) ──────────────────────────
   Every account of the current register is in exactly one group, in the
   order staff work them: a promised callback that is due, an account nobody
   has called this month, an attempt to repeat, a callback for a later day,
   and an account that needs no call. One definition serves the order, the
   Call status filter, the counts and the row. */
export const QUEUE_GROUPS = Object.freeze(['callback_due', 'not_called', 'retry', 'waiting', 'closed']);
const QUEUE_GROUP_SET = new Set(QUEUE_GROUPS);

/* The promise an account stands on: this month's latest call, or the one
   carried from last month while this month has none (alias lv). */
const promisedStatusSql = (cycleRef) => `COALESCE(ev.call_status, CASE WHEN ${carriedActiveSql(cycleRef)} THEN lv.call_status END)`;
const promisedDateSql = (cycleRef) => `COALESCE(ev.follow_up_date, CASE WHEN ${carriedActiveSql(cycleRef)} THEN lv.follow_up_date END)`;

/* SQL CASE giving the group of a current-register task. It reads ev (latest
   event), lv (carriedEventJoin) and cu (contactJoinSql), so it is valid only
   where all three are joined; `$1` is the first day of the register month and
   `$2` the IST business date. A do-not-contact customer is never called, so
   the account is 'closed'. A promise with no date has nothing to wait for and
   is tried again. For any other customer 'callback_due' is the two callback
   states of callbackPredicate together (due today or overdue). */
const queueGroupSql = (contactColumns) => `CASE
        WHEN ${contactRestrictedSql('cu', contactColumns)} THEN 'closed'
        WHEN ${promisedStatusSql('$1')} IN ${FOLLOW_UP_DATE_STATUS_SQL} THEN
             CASE WHEN ${promisedDateSql('$1')} IS NULL THEN 'retry'
                  WHEN ${promisedDateSql('$1')} <= $2::date THEN 'callback_due'
                  ELSE 'waiting' END
        WHEN COALESCE(ev.call_status, 'pending') = 'pending' THEN 'not_called'
        WHEN ev.call_status IN ('no_answer', 'busy') THEN 'retry'
        ELSE 'closed'
    END`;

/* The register's own order: pending first, then draw date passed, then draw
   date. A saved call never moves a row in it, so a page walk stays complete. */
const REGISTER_ORDER_SQL = `ORDER BY (t.pending_installments > 0) DESC,
                     (t.pending_installments > 0 AND t.draw_date < $2::date) DESC NULLS LAST,
                     t.draw_date ASC NULLS LAST, t.customer_name ASC NULLS LAST, t.id`;

/* Calling order: the groups in QUEUE_GROUPS order; callbacks due by promised
   date, attempts to repeat by the oldest attempt first, then the register's
   own order. A saved call moves a row to another group, so this order is not
   stable across pages. */
const queueOrderSql = (queueGroup) => `ORDER BY (t.pending_installments > 0) DESC NULLS LAST,
                     CASE (${queueGroup}) ${QUEUE_GROUPS.map((group, rank) => `WHEN '${group}' THEN ${rank}`).join(' ')} END,
                     CASE WHEN (${queueGroup}) = 'callback_due' THEN ${promisedDateSql('$1')} END ASC NULLS LAST,
                     CASE WHEN (${queueGroup}) = 'retry' THEN ev.created_at END ASC NULLS LAST,
                     (t.pending_installments > 0 AND t.draw_date < $2::date) DESC NULLS LAST,
                     t.draw_date ASC NULLS LAST, t.customer_name ASC NULLS LAST, t.id`;
const CYCLE_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const YMD_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const REQUEST_KEY_RE = /^[A-Za-z0-9_-]{16,100}$/;
const EVENT_ID_RE = /^[1-9]\d{0,15}$/;
const TZ = process.env.CRM_CRON_TZ || process.env.SALES_CRON_TZ || 'Asia/Kolkata';

/** Throw a service error. `extra` may carry `field`, `errorCode` and
 *  `latestEvent`, which the controller returns for 4xx responses only. */
const fail = (message, status = 400, extra = {}) => {
    const error = new Error(message);
    error.status = status;
    Object.assign(error, extra);
    throw error;
};

const todayInZone = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
export const currentCycleMonth = () => todayInZone().slice(0, 7);

export const coverageCutoffFor = (cycle) => {
    if (cycle === currentCycleMonth()) return todayInZone();
    const [year, month] = cycle.split('-').map(Number);
    const day = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return `${cycle}-${String(day).padStart(2, '0')}`;
};

const parseCycle = (value) => {
    const cycle = String(value || currentCycleMonth()).trim();
    if (!CYCLE_RE.test(cycle)) fail('cycleMonth must be YYYY-MM.');
    return cycle;
};

const positiveId = (value, label) => {
    if (value === null || value === undefined || value === '') return null;
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id <= 0) fail(`${label} must be a positive integer.`);
    return id;
};

const isRealYmd = (value) => {
    const text = String(value || '');
    if (!YMD_RE.test(text)) return false;
    const [year, month, day] = text.split('-').map(Number);
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return day <= daysInMonth;
};

const parseRso = (value) => {
    const raw = String(value ?? '').trim();
    if (!raw) return null;
    if (raw === 'unassigned') return raw;
    return positiveId(raw, 'rso');
};

const parseCallStatus = (value) => {
    const status = String(value ?? '').trim();
    if (!status) return null;
    if (!CALL_STATUS_SET.has(status)) fail('Invalid callStatus.');
    return status;
};

const parseDueStatus = (value) => {
    const status = String(value || 'all').trim();
    if (!DUE_STATUS_SET.has(status)) fail('Invalid dueStatus.');
    return status;
};

/* A callback filter compares follow-up dates with today, so it applies to the
   current (editable) register only; a past register is read-only history. */
const parseCallbackStatus = (value, cycle) => {
    const status = String(value ?? '').trim();
    if (!status) return null;
    if (!CALLBACK_STATUS_SET.has(status)) fail('Invalid callbackStatus.', 400, { field: 'callbackStatus' });
    if (cycle !== currentCycleMonth()) {
        fail('Callback filters apply to the current calling month only.', 400, { field: 'callbackStatus' });
    }
    return status;
};

/* The calling order and the Call status filter read today's callbacks and a
   promise carried from last month, so both apply to the current register
   only. Absent or empty: the register's own order, no filter. */
const parseOrder = (value, cycle) => {
    const order = String(value ?? '').trim();
    if (!order) return null;
    if (order !== 'queue') fail('Invalid order.', 400, { field: 'order' });
    if (cycle !== currentCycleMonth()) {
        fail('The calling order applies to the current calling month only.', 400, { field: 'order' });
    }
    return order;
};

const parseQueue = (value, cycle) => {
    const queue = String(value ?? '').trim();
    if (!queue) return null;
    if (!QUEUE_GROUP_SET.has(queue)) fail('Invalid queue.', 400, { field: 'queue' });
    if (cycle !== currentCycleMonth()) {
        fail('Call status filters apply to the current calling month only.', 400, { field: 'queue' });
    }
    return queue;
};

/* ─── Draw date (owner request 4-Oct-2026) ──────────────────────────────
   Staff call the accounts of one draw at a time, so the list can be narrowed
   to one draw date and can report the draw dates it holds, which the
   filter's calendar marks. draw_date is a calendar date as JewelDB stores
   it: it is compared and printed as a date, never moved through a time
   zone. */

/* A plain column filter, so it is accepted for any calling month. Absent or
   empty: no filter. PostgreSQL has no year 0000, so that year is refused
   here and never reaches the database. */
const parseDrawDate = (value) => {
    const date = String(value ?? '').trim();
    if (!date) return null;
    if (!isRealYmd(date) || date.startsWith('0000')) {
        fail('drawDate must be a valid YYYY-MM-DD date.', 400, { field: 'drawDate' });
    }
    return date;
};

/* The draw dates of the list are read only when the caller asks (the screen
   sends withDrawDates=1; a walk over every page for the CSV export does
   not). */
const wantsDrawDates = (value) => value === true || ['1', 'true'].includes(String(value ?? '').trim().toLowerCase());

const ALL_SHOWROOM_ROLES = ['super_admin', 'admin'];
const SHOWROOM_MANAGER_ROLES = ['branch_manager', 'manager', 'floor_manager'];

/** Scope predicate for an arbitrary task alias. */
const scopeFor = (user, alias, startIndex) => {
    if (user && ['super_admin', 'admin'].includes(user.role)) {
        return { sql: '', params: [], nextIndex: startIndex };
    }
    if (user && ['branch_manager', 'manager', 'floor_manager'].includes(user.role)) {
        const branchIds = Array.isArray(user.branch_ids)
            ? user.branch_ids.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0)
            : [];
        if (!branchIds.length) return { sql: 'AND 1=0', params: [], nextIndex: startIndex };
        return {
            sql: `AND ${alias}.branch_id=ANY($${startIndex}::int[])`,
            params: [branchIds],
            nextIndex: startIndex + 1,
        };
    }
    if (user?.role === 'user') {
        /* Canonical first-digit-run rule shared with follow-ups and
           celebrations: '09' → 9, 'E42' → 42; no digits → no RSO match. */
        const empCode = rsoEmpNumber(user);
        if (empCode === null) {
            return { sql: 'AND 1=0', params: [], nextIndex: startIndex };
        }
        return {
            sql: `AND ${alias}.rso_emp_code=$${startIndex} AND ${ownsRsoCodeInShowroomSql(user, `${alias}.branch_id`)}`,
            params: [empCode],
            nextIndex: startIndex + 1,
        };
    }
    return { sql: 'AND 1=0', params: [], nextIndex: startIndex };
};

/* What the viewer's figures cover, for the page: every showroom, their own
   showrooms, or their own RSO code. `resolved` is false when the scope
   matches nothing (an RSO login with no employee number, a manager with no
   showroom): such a viewer has no figures, which is not the same as zero. */
const scopeInfoFor = (user) => {
    const role = user?.role;
    let kind = 'own';
    if (ALL_SHOWROOM_ROLES.includes(role)) kind = 'all';
    else if (SHOWROOM_MANAGER_ROLES.includes(role)) kind = 'showrooms';
    return {
        kind,
        rso_emp_code: role === 'user' ? rsoEmpNumber(user) : null,
        resolved: scopeFor(user, 't', 1).sql !== 'AND 1=0',
    };
};

const taskProjection = (taskAlias = 't', eventAlias = 'ev') => `
    ${taskAlias}.id AS task_id,
    to_char(${taskAlias}.cycle_month,'YYYY-MM') AS cycle_month,
    ${taskAlias}.branch_id, b.code AS showroom_code,
    ${taskAlias}.customer_id, ${taskAlias}.customer_name,
    ${taskAlias}.mobile_number AS mobile,
    ${taskAlias}.scheme_group_id,
    ${taskAlias}.scheme_account_no AS account_number,
    ${taskAlias}.scheme_type, ${taskAlias}.scheme_amount,
    to_char(${taskAlias}.enrollment_date,'YYYY-MM-DD') AS enrollment_date,
    to_char(${taskAlias}.maturity_date,'YYYY-MM-DD') AS maturity_date,
    ${taskAlias}.rso_name, ${taskAlias}.rso_emp_code,
    ${taskAlias}.installment_amount, ${taskAlias}.total_installments,
    ${taskAlias}.paid_installments, ${taskAlias}.maturity_amount,
    to_char(${taskAlias}.last_payment_date,'YYYY-MM-DD') AS last_payment_date,
    ${taskAlias}.draw_no,
    to_char(${taskAlias}.draw_date,'YYYY-MM-DD') AS draw_date,
    ${taskAlias}.pending_installments,
    CASE WHEN ${taskAlias}.pending_installments IS NULL THEN NULL
         ELSE ${taskAlias}.pending_installments > 0 END AS has_pending,
    COALESCE(${eventAlias}.call_status,'pending') AS call_status,
    ${eventAlias}.call_result, ${eventAlias}.customer_outcome,
    ${eventAlias}.id AS latest_event_id,
    ${eventAlias}.remark,
    to_char(${eventAlias}.follow_up_date,'YYYY-MM-DD') AS follow_up_date,
    ${eventAlias}.actor_name AS last_called_by,
    ${eventAlias}.actor_role AS last_called_by_role,
    ${eventAlias}.created_at AS last_called_at,
    ${taskAlias}.source_synced_at,
    ${taskAlias}.source_active`;

/* The promise carried from last month (current register only, lv). */
const carriedProjection = (carried) => (carried ? `
    CASE WHEN ${carriedActiveSql('$1')} THEN lv.call_status END AS carried_call_status,
    CASE WHEN ${carriedActiveSql('$1')} THEN to_char(lv.follow_up_date,'YYYY-MM-DD') END AS carried_follow_up_date,
    CASE WHEN ${carriedActiveSql('$1')} THEN lv.remark END AS carried_remark,
    CASE WHEN ${carriedActiveSql('$1')} THEN lv.cycle_month END AS carried_from_cycle` : `
    NULL::text AS carried_call_status, NULL::text AS carried_follow_up_date,
    NULL::text AS carried_remark, NULL::text AS carried_from_cycle`);

const latestEventCte = `
    WITH latest_event AS (
        SELECT DISTINCT ON (le.task_id)
               le.id, le.task_id, le.call_status, ${callResultSql('le')} AS call_result,
               ${customerOutcomeSql('le')} AS customer_outcome, le.remark, le.follow_up_date,
               le.actor_id, le.actor_name, le.actor_role, le.actor_emp_code, le.created_at
          FROM crm.scheme_call_events le
         ORDER BY le.task_id, le.created_at DESC, le.id DESC
    )`;

/* The scheme customer's do-not-contact state lives in crm.customers, keyed by
   the stored showroom id and customer code (UNIQUE (branch_id, cust_id)). A
   customer the CRM sync has not ingested yet has nothing recorded. HISTORICAL
   join: no showroom-active filter, a past register row still resolves. When
   the approved columns are not applied, nothing is joined (`present` false). */
const contactJoinSql = (present) => (present
    ? 'LEFT JOIN crm.customers cu ON cu.branch_id=t.branch_id AND cu.cust_id=t.customer_id' : '');
const contactColumnSql = (present) => `${contactRestrictionJsonSql('cu', present)} AS contact_restriction`;

/* An RSO reaches only tasks carrying their own RSO code: their own assigned
   calls, so the number stays in full (OQ-05). The policy table decides. */
const withContactState = (user, row, contactColumns) => (row ? {
    ...row,
    ...(Object.hasOwn(row, 'mobile') ? { mobile: maskContact(row.mobile, user, { purpose: 'assigned_call' }) } : {}),
    contact_masked: contactMaskedFor(user, { purpose: 'assigned_call' }),
    contact_restriction: contactRestrictionOf(row.contact_restriction, { configured: contactColumns }),
} : row);

const numberOrNull = (value) => value === null || value === undefined ? null : Number(value);
const normalizeTask = (row) => {
    if (!row) return null;
    const out = { ...row };
    for (const field of [
        'task_id', 'branch_id', 'rso_emp_code', 'total_installments',
        'paid_installments', 'draw_no', 'pending_installments', 'latest_event_id',
    ]) out[field] = numberOrNull(out[field]);
    for (const field of [
        'scheme_amount', 'installment_amount', 'maturity_amount',
    ]) out[field] = numberOrNull(out[field]);
    return out;
};

/* Pending amount is a calculation, not a JewelDB figure: pending installments
   times the installment amount, over the accounts that have one. It travels
   with `amount_accounts`, the number of accounts it covers. */
export const PENDING_AMOUNT_BASIS = 'pending_installments_times_installment_amount';

/* The pending figures of one count row. No pending account is a real zero,
   so installments and amount are 0 with it. The amount is null only when
   there are accounts and none has an installment amount. A row without the
   columns has no figures at all (null), never zeros. `installmentsKey` names
   the installments column, which differs between the list and the summary. */
const pendingFiguresOf = (row, installmentsKey) => {
    const accounts = numberOrNull(row?.pending_accounts);
    if (accounts === null) return { accounts: null, customers: null, installments: null, amount: null, amount_accounts: null };
    if (accounts === 0) return { accounts: 0, customers: 0, installments: 0, amount: 0, amount_accounts: 0 };
    return {
        accounts,
        customers: numberOrNull(row.pending_customers),
        installments: numberOrNull(row[installmentsKey]),
        amount: numberOrNull(row.pending_amount),
        amount_accounts: numberOrNull(row.pending_amount_accounts),
    };
};

/* The draw dates of a list as its statement returns them: one row per date
   in date order, then one for the accounts with no draw date. A list where
   every account has a date has no such row, which is a real zero. */
const drawDatesOf = (rows) => {
    const undated = rows.find((row) => row.draw_date == null);
    return {
        dates: rows.filter((row) => row.draw_date != null)
            .map((row) => ({ draw_date: row.draw_date, accounts: numberOrNull(row.accounts) })),
        undated: undated ? numberOrNull(undated.accounts) : 0,
    };
};

/* The latest sync run, with the finish time of the last run that brought
   data (a running or failed run has none to show as "updated"). That run is
   found through the started_at index, newest first: the log only grows and
   this statement runs with every list, so it must not read the whole log.
   Runs do not overlap, so the latest good run by start is also the latest by
   finish. */
const SYNC_LOG_SQL = `
            SELECT status, started_at, finished_at, raw_rows, normalized_rows,
                   actionable_rows, missing_branch_ids, error,
                   (SELECT finished_at FROM kitty.scheme_calling_sync_log
                     WHERE status IN ('success','partial') AND finished_at IS NOT NULL
                     ORDER BY started_at DESC LIMIT 1) AS last_good_at
              FROM kitty.scheme_calling_sync_log
             ORDER BY started_at DESC LIMIT 1`;
const syncOf = (row) => (row ? { ...row, last_good_at: row.last_good_at ?? null } : null);

const buildListQuery = ({ user, cycle, branchId, rso, callStatus, dueStatus, callbackStatus, q, customerId, drawDate }) => {
    const params = [`${cycle}-01`, coverageCutoffFor(cycle)];
    let index = 3;
    const scope = scopeFor(user, 't', index);
    params.push(...scope.params);
    index = scope.nextIndex;
    const predicates = ['t.cycle_month=$1::date'];
    /* Current register follows live source state; a past register is an audit
       of every task that existed during that cycle, including accounts that
       subsequently closed before month-end. */
    if (cycle === currentCycleMonth()) predicates.push('t.source_active=TRUE');

    if (branchId !== null) {
        predicates.push(`t.branch_id=$${index}`);
        params.push(branchId);
        index += 1;
    }
    if (customerId) {
        predicates.push(`t.customer_id=$${index}`);
        params.push(customerId);
        index += 1;
    }
    if (rso === 'unassigned') predicates.push('t.rso_emp_code IS NULL');
    else if (rso !== null) {
        predicates.push(`t.rso_emp_code=$${index}`);
        params.push(rso);
        index += 1;
    }
    if (callStatus) {
        predicates.push(`COALESCE(ev.call_status,'pending')=$${index}`);
        params.push(callStatus);
        index += 1;
    }
    if (dueStatus === 'pending') predicates.push('t.pending_installments > 0');
    if (dueStatus === 'clear') predicates.push('t.pending_installments = 0');
    if (dueStatus === 'overdue') predicates.push('t.pending_installments > 0 AND t.draw_date < $2::date');
    if (dueStatus === 'due_soon') {
        predicates.push("t.pending_installments > 0 AND t.draw_date BETWEEN $2::date AND ($2::date + INTERVAL '7 days')::date");
    }
    /* $2 is today (IST) for the current register, the only one a callback
       filter is accepted for (parseCallbackStatus); $1 is its first day, and
       a promise carried from last month counts (carriedEventJoin). */
    if (callbackStatus) predicates.push(callbackPredicate(callbackStatus, 'ev', '$2', '$1'));
    if (q) {
        predicates.push(`(
            t.customer_name ILIKE $${index} OR t.mobile_number ILIKE $${index}
            OR t.customer_id ILIKE $${index} OR t.scheme_group_id ILIKE $${index}
            OR t.scheme_account_no ILIKE $${index}
        )`);
        params.push(`%${q}%`);
        index += 1;
    }
    /* The list over every draw date: what the calendar of the Draw date
       filter counts. The draw date is the last list filter to bind, so its
       value is the only one this form leaves out and every placeholder
       above keeps its number whether or not a date is chosen. */
    const allDrawDates = { params: [...params], where: `${predicates.join(' AND ')} ${scope.sql}` };
    if (drawDate) {
        predicates.push(`t.draw_date=$${index}::date`);
        params.push(drawDate);
        index += 1;
    }
    return {
        params,
        nextIndex: index,
        where: `${predicates.join(' AND ')} ${scope.sql}`,
        allDrawDates,
    };
};

export const list = async (input = {}) => withContactColumns((contactColumns) => listWith(input, contactColumns));

const listWith = async ({
    user,
    cycleMonth,
    branchId: rawBranchId,
    rso: rawRso,
    callStatus: rawCallStatus,
    dueStatus: rawDueStatus,
    callbackStatus: rawCallbackStatus,
    q: rawQ,
    customerId: rawCustomerId,
    queue: rawQueue,
    order: rawOrder,
    drawDate: rawDrawDate,
    withDrawDates: rawWithDrawDates,
    page = 1,
} = {}, contactColumns = true) => {
    const cycle = parseCycle(cycleMonth);
    const branchId = positiveId(rawBranchId, 'branchId');
    const rso = parseRso(rawRso);
    const callStatus = parseCallStatus(rawCallStatus);
    const dueStatus = parseDueStatus(rawDueStatus);
    const callbackStatus = parseCallbackStatus(rawCallbackStatus, cycle);
    const queue = parseQueue(rawQueue, cycle);
    const order = parseOrder(rawOrder, cycle);
    const drawDate = parseDrawDate(rawDrawDate);
    const withDrawDates = wantsDrawDates(rawWithDrawDates);
    const q = String(rawQ || '').trim().slice(0, 100);
    const customerId = String(rawCustomerId || '').trim().slice(0, 200);
    if (customerId && branchId === null) fail('A showroom is required for an exact customer filter.');
    const safePage = Math.max(1, Math.trunc(Number(page) || 1));
    const offset = (safePage - 1) * PAGINATION_PAGE_SIZE;
    const built = buildListQuery({ user, cycle, branchId, rso, callStatus, dueStatus, callbackStatus, q, customerId, drawDate });
    /* The Call status filter is the one bound value after the list filters.
       It narrows the rows and their total only: the counts describe the list
       without it, so the page's tiles do not move when a status is chosen. */
    const queueIndex = built.nextIndex;
    const filterParams = queue ? [...built.params, queue] : built.params;
    const limitIndex = queue ? queueIndex + 1 : queueIndex;
    const offsetIndex = limitIndex + 1;
    /* Only the current register has callbacks to work, so only it reads a
       promise carried from last month and has a calling order. */
    const carried = cycle === currentCycleMonth();
    const carriedJoin = carried ? carriedEventJoin('t', 'ev', '$1') : '';
    const queueGroup = carried ? queueGroupSql(contactColumns) : null;
    const fromSql = `FROM crm.scheme_call_tasks t
        JOIN core.branches b ON b.id=t.branch_id
        LEFT JOIN latest_event ev ON ev.task_id=t.id
        ${carriedJoin}
        ${contactJoinSql(contactColumns)}
        WHERE ${built.where}${queue ? ` AND (${queueGroup}) = $${queueIndex}` : ''}`;
    /* Counts of the current register by calling group, pending accounts only. */
    const queueCountsSql = queueGroup ? `,
                   ${QUEUE_GROUPS.map((group) => `COUNT(*) FILTER (WHERE t.pending_installments > 0 AND (${queueGroup}) = '${group}')::int AS queue_${group}`).join(`,
                   `)}` : '';
    const queueTotalSql = queue ? `,
                   COUNT(*) FILTER (WHERE (${queueGroup}) = $${queueIndex})::int AS queue_total` : '';
    /* The draw dates of the same list, for the calendar of the Draw date
       filter: one row per date and one for the accounts with none. Every
       list filter and the scope apply except the draw date itself and the
       Call status, so the calendar marks the dates there are to choose from.
       The latest call and the carried promise are joined, as in the counts,
       only when a filter reads a call (callStatus or callbackStatus). $2,
       the cutoff date, is bound with the list filters whether or not one of
       them reads it, and PostgreSQL refuses a bound value no clause reads
       (42P18): the counts and the rows read it in their own text, this
       statement in a predicate that is always true. */
    const readsCalls = Boolean(callStatus || callbackStatus);
    const drawDatesSql = withDrawDates ? `
            ${readsCalls ? latestEventCte : ''}
            SELECT to_char(t.draw_date,'YYYY-MM-DD') AS draw_date, COUNT(*)::int AS accounts
              FROM crm.scheme_call_tasks t
              ${readsCalls ? 'LEFT JOIN latest_event ev ON ev.task_id=t.id' : ''}
              ${readsCalls ? carriedJoin : ''}
             WHERE ${built.allDrawDates.where}
               AND $2::date IS NOT NULL
             GROUP BY t.draw_date
             ORDER BY t.draw_date ASC NULLS LAST` : null;

    const [summaryResult, rowsResult, roster, syncResult, drawDatesResult] = await Promise.all([
        pool.query(`
            ${latestEventCte}
            SELECT COUNT(*)::int AS total,
                   COUNT(*) FILTER (WHERE t.pending_installments > 0)::int AS accounts_with_pending,
                   COALESCE(SUM(t.pending_installments) FILTER (WHERE t.pending_installments IS NOT NULL),0)::int AS pending_installments,
                   COUNT(*) FILTER (WHERE t.pending_installments > 0 AND t.draw_date < $2::date)::int AS overdue,
                   COUNT(*) FILTER (WHERE t.pending_installments > 0 AND t.draw_date BETWEEN $2::date AND ($2::date + INTERVAL '7 days')::date)::int AS due_soon,
                   COUNT(*) FILTER (WHERE ev.id IS NOT NULL)::int AS contacted,
                   COUNT(*) FILTER (WHERE ev.id IS NULL)::int AS untouched,
                   COUNT(*) FILTER (WHERE ${carried ? callbackPredicate('due_today', 'ev', '$2', '$1') : 'FALSE'})::int AS callbacks_due_today,
                   COUNT(*) FILTER (WHERE ${carried ? callbackPredicate('overdue', 'ev', '$2', '$1') : 'FALSE'})::int AS callbacks_overdue,
                   COUNT(*) FILTER (WHERE t.pending_installments > 0)::int AS pending_accounts,
                   COUNT(DISTINCT (t.branch_id, t.customer_id)) FILTER (WHERE t.pending_installments > 0)::int AS pending_customers,
                   SUM(t.pending_installments) FILTER (WHERE t.pending_installments > 0)::int AS pending_installments_sum,
                   SUM(t.pending_installments * t.installment_amount)
                       FILTER (WHERE t.pending_installments > 0 AND t.installment_amount IS NOT NULL) AS pending_amount,
                   COUNT(*) FILTER (WHERE t.pending_installments > 0 AND t.installment_amount IS NOT NULL)::int AS pending_amount_accounts${queueCountsSql}${queueTotalSql},
                   (SELECT EXISTS (SELECT 1 FROM crm.scheme_call_tasks rb WHERE rb.cycle_month=$1::date)) AS register_built
              FROM crm.scheme_call_tasks t
              LEFT JOIN latest_event ev ON ev.task_id=t.id
              ${carriedJoin}
              ${queueGroup ? contactJoinSql(contactColumns) : ''}
             WHERE ${built.where}`, filterParams),
        pool.query(`
            ${latestEventCte}
            SELECT ${taskProjection('t', 'ev')}, ${carriedProjection(carried)}, ${contactColumnSql(contactColumns)},
                   t.pending_installments * t.installment_amount AS pending_amount,
                   ${queueGroup ? `${queueGroup} AS queue_group` : 'NULL::text AS queue_group'}
            ${fromSql}
            ${order === 'queue' ? queueOrderSql(queueGroup) : REGISTER_ORDER_SQL}
            LIMIT $${limitIndex} OFFSET $${offsetIndex}`,
        [...filterParams, PAGINATION_PAGE_SIZE, offset]),
        rosterFor(user),
        pool.query(SYNC_LOG_SQL),
        drawDatesSql ? pool.query(drawDatesSql, built.allDrawDates.params) : null,
    ]);

    const presentIds = new Set();
    if (roster.length) {
        if (cycle === currentCycleMonth()) {
            const { rows: coverageRows } = await pool.query(`
                SELECT branch_id FROM kitty.scheme_calling_branch_sync
                 WHERE branch_id=ANY($1::int[]) AND coverage_state='covered'`,
            [roster.map((branch) => branch.id)]);
            coverageRows.forEach((row) => presentIds.add(Number(row.branch_id)));
        } else {
            const coverageScope = scopeFor(user, 't', 2);
            const { rows: historicalRows } = await pool.query(`
                SELECT DISTINCT t.branch_id
                  FROM crm.scheme_call_tasks t
                 WHERE t.cycle_month=$1::date ${coverageScope.sql}`,
            [`${cycle}-01`, ...coverageScope.params]);
            historicalRows.forEach((row) => presentIds.add(Number(row.branch_id)));
        }
    }
    const counts = summaryResult.rows[0] || {};
    /* With a Call status filter the rows and their total are the chosen
       group; every other count is the list without that filter. */
    const total = Number(queue ? counts.queue_total : counts.total) || 0;
    /* Promised callbacks in the filtered queue. A past register is read-only,
       so it has no due or overdue callbacks to work: null ("not
       applicable"), never 0. */
    const callbacks = cycle === currentCycleMonth() ? {
        callbacks_due_today: Number(counts.callbacks_due_today) || 0,
        callbacks_overdue: Number(counts.callbacks_overdue) || 0,
    } : null;
    /* A warehouse (sells = FALSE) holds no scheme accounts, so it is never a
       missing showroom here (owner request 2-Oct-2026). */
    const coverage = coverageFor(roster.filter((branch) => branch.sells !== false), presentIds, coverageCutoffFor(cycle));
    const scope = scopeInfoFor(user);
    const registerBuilt = counts.register_built ?? null;
    /* Figures the page cannot stand behind are null, never zeros: the month's
       register is not built yet, the viewer's scope matches nothing, or the
       list holds no pending account while the scheme data it would come from
       has not arrived (for none of the viewer's showrooms, or for the selling
       showroom the list is filtered to). Pending accounts that are in the
       list are always counted: they are the rows under the tiles (a
       showroom's last-known accounts, an RSO's own accounts elsewhere).
       The rule is asked of two lists: the tiles' list, which a chosen draw
       date narrows, and the calendar's, the same list over every draw date. */
    const filteredShowroom = branchId === null ? null : roster.find((branch) => Number(branch.id) === branchId);
    const sourceMissing = (coverage.eligibleShowrooms > 0 && coverage.coveredShowrooms === 0)
        || (Boolean(filteredShowroom) && filteredShowroom.sells !== false && !presentIds.has(branchId));
    const known = (holdsAccounts) => registerBuilt !== false && scope.resolved && !(sourceMissing && !holdsAccounts);
    const figuresKnown = known(Number(counts.pending_accounts) > 0);
    const drawDateRows = drawDatesResult ? drawDatesResult.rows : null;
    return {
        rows: rowsResult.rows.map((row) => ({
            ...withContactState(user, normalizeTask(row), contactColumns),
            pending_amount: numberOrNull(row.pending_amount),
            queue_group: row.queue_group ?? null,
        })),
        total,
        page: safePage,
        perPage: PAGINATION_PAGE_SIZE,
        pages: Math.max(1, Math.ceil(total / PAGINATION_PAGE_SIZE)),
        cycleMonth: cycle,
        editable: cycle === currentCycleMonth(),
        kpis: {
            total,
            accounts_with_pending: Number(counts.accounts_with_pending) || 0,
            pending_installments: Number(counts.pending_installments) || 0,
            overdue: Number(counts.overdue) || 0,
            due_soon: Number(counts.due_soon) || 0,
            contacted: Number(counts.contacted) || 0,
            untouched: Number(counts.untouched) || 0,
            /* W5-01 note: the callback counts are KPIs of the same queue. */
            callbacks_due_today: callbacks ? callbacks.callbacks_due_today : null,
            callbacks_overdue: callbacks ? callbacks.callbacks_overdue : null,
        },
        /* The same counts under their original key, kept while existing
           readers (customerWorkflow.postgres.test.js) move to kpis. */
        callbacks,
        /* Accounts with a pending installment in the filtered list, and the
           calculated amount they stand for (PENDING_AMOUNT_BASIS). */
        pending: figuresKnown ? pendingFiguresOf(counts, 'pending_installments_sum') : null,
        /* The same pending accounts by calling group; a past register has no
           calls to work, so it has no groups: null, never 0. */
        queue: figuresKnown && carried
            ? Object.fromEntries(QUEUE_GROUPS.map((group) => [group, numberOrNull(counts[`queue_${group}`])])) : null,
        /* The draw date the list is narrowed to, and the draw dates the same
           list holds without that filter and without the Call status. The
           draw dates are null when they were not asked for and when they are
           not known: never an empty calendar that reads as "no draws". That
           is judged on their own list, not on the tiles' count, so a chosen
           date with no account leaves the calendar of a showroom's
           last-known accounts as it was. */
        drawDate,
        drawDates: drawDateRows && known(drawDateRows.length > 0) ? drawDatesOf(drawDateRows) : null,
        register: { built: registerBuilt },
        scope,
        coverage,
        sync: syncOf(syncResult.rows[0]),
        contact_restriction_storage: contactColumns ? 'configured' : 'not_configured',
    };
};

export const filterOptions = async ({ user, cycleMonth } = {}) => {
    const cycle = parseCycle(cycleMonth);
    const roster = await rosterFor(user);
    const ids = roster.map((branch) => Number(branch.id));
    const isCurrentCycle = cycle === currentCycleMonth();
    let stateByBranch = new Map();
    if (ids.length && isCurrentCycle) {
        const coverageRows = (await pool.query(`
            SELECT branch_id, coverage_state
              FROM kitty.scheme_calling_branch_sync
             WHERE branch_id=ANY($1::int[])`, [ids])).rows;
        stateByBranch = new Map(coverageRows.map((row) => [Number(row.branch_id), row.coverage_state]));
    } else if (ids.length) {
        const historicalScope = scopeFor(user, 't', 2);
        const historicalRows = (await pool.query(`
            SELECT DISTINCT t.branch_id
              FROM crm.scheme_call_tasks t
             WHERE t.cycle_month=$1::date ${historicalScope.sql}`,
        [`${cycle}-01`, ...historicalScope.params])).rows;
        stateByBranch = new Map(historicalRows.map((row) => [Number(row.branch_id), 'covered']));
    }

    const params = [`${cycle}-01`];
    const scope = scopeFor(user, 't', 2);
    params.push(...scope.params);
    const cycleScope = scopeFor(user, 't', 1);
    const [rsoResult, cyclesResult] = await Promise.all([
        pool.query(`
            SELECT t.branch_id, b.code AS showroom_code, t.rso_emp_code,
                   MAX(t.rso_name) AS rso_name
              FROM crm.scheme_call_tasks t
              JOIN core.branches b ON b.id=t.branch_id
             WHERE t.cycle_month=$1::date
               ${isCurrentCycle ? 'AND t.source_active=TRUE' : ''}
               AND t.rso_emp_code IS NOT NULL ${scope.sql}
             GROUP BY t.branch_id, b.code, t.rso_emp_code
             ORDER BY MAX(t.rso_name) NULLS LAST, t.rso_emp_code, b.code`, params),
        pool.query(`
            SELECT DISTINCT to_char(t.cycle_month,'YYYY-MM') AS cycle_month
              FROM crm.scheme_call_tasks t
             WHERE TRUE ${cycleScope.sql}
             ORDER BY cycle_month DESC`, cycleScope.params),
    ]);
    const cutoff = coverageCutoffFor(cycle);
    const coverageStateOf = (branch) => {
        if (!branch.activeSince) return 'not_trading';
        if (branch.activeSince > cutoff) return 'not_yet_open';
        return stateByBranch.get(Number(branch.id)) || 'missing';
    };
    return {
        cycleMonth: cycle,
        /* A warehouse (sells = FALSE) is offered only when it really has
           scheme data for the cycle; it is never listed as a showroom with
           no data (owner request 2-Oct-2026). */
        showrooms: roster
            .map((branch) => ({ branch, coverageState: coverageStateOf(branch) }))
            .filter(({ branch, coverageState }) => branch.sells !== false || coverageState === 'covered')
            .map(({ branch, coverageState }) => ({
                branch_id: branch.id,
                showroom_code: branch.code,
                name: branch.name,
                active_since: branch.activeSince,
                coverage_state: coverageState,
            })),
        rsos: rsoResult.rows,
        cycles: cyclesResult.rows.map((row) => row.cycle_month),
        callStatuses: CALL_STATUSES,
        /* W11-02: what a call form records (OQ-15). */
        callResults: CALL_RESULTS,
        customerOutcomes: CUSTOMER_OUTCOMES,
        statusInputs: STATUS_INPUTS,
        dueStatuses: DUE_STATUSES,
        callbackStatuses: isCurrentCycle ? CALLBACK_STATUSES : [],
    };
};

/**
 * One arm of the CRM work queue (customerWorkflow.workQueue): current-register
 * scheme accounts whose latest call promised a callback due today
 * (view 'today') or before today (view 'overdue'), including a promise
 * carried from last month's register while this month has no call yet. It reuses this register's
 * own scope rule (admin all, manager branches, RSO scheme emp code) and the
 * same callbackPredicate as the register filter, so the queue and the
 * register can never disagree. Nothing is copied: the row deep-links back.
 * `dayRef` / `cycleRef` are placeholders the caller has bound to the IST
 * business date and the first day of its month; scope placeholders start at
 * `startIndex`. Columns match the other queue arms, ending with
 * contact_restricted (the customer's do-not-contact state; the queue skips
 * and counts those rows). `contactColumns` false: the approved columns are not
 * applied, nobody can be restricted.
 */
export const schemeCallbackQueueArm = ({ user, view, dayRef, cycleRef, startIndex, contactColumns = true, transferDetails = false }) => {
    const callbackStatus = view === 'today' ? 'due_today' : view;
    const allPromises = view === 'scheduled';
    if (!allPromises && !CALLBACK_STATUS_SET.has(callbackStatus)) throw new Error('Unknown work queue view.');
    const promised = allPromises
        ? `${promisedStatusSql(cycleRef)} IN ${FOLLOW_UP_DATE_STATUS_SQL} AND ${promisedDateSql(cycleRef)} IS NOT NULL`
        : callbackPredicate(callbackStatus, 'ev', dayRef, cycleRef);
    const scope = scopeFor(user, 't', startIndex);
    return {
        params: scope.params,
        sql: `SELECT 'scheme_callback'::text AS source, t.id::text AS source_id,
                 (t.branch_id::text || '/' || t.customer_id) AS unique_customer_id,
                 t.customer_name, t.customer_id AS customer_code, t.branch_id, b.code AS branch_code,
                 to_char(COALESCE(ev.follow_up_date, lv.follow_up_date), 'YYYY-MM-DD') AS due_date, NULL::timestamptz AS due_at,
                 COALESCE(ev.call_status, lv.call_status) AS state,
                 concat_ws(' · ', 'A/C ' || t.scheme_account_no, COALESCE(ev.remark, lv.remark),
                     CASE WHEN ev.id IS NULL THEN 'promised in the ' || lv.cycle_month || ' register' END) AS detail,
                 'scheme_calling'::text AS kind, t.rso_name AS owner_name,
                 ${contactRestrictedSql('cu', contactColumns)} AS contact_restricted
                 ${transferDetails ? ', COALESCE(ev.id,lv.id) AS promise_id,cu.id AS customer_row_id,t.rso_emp_code,t.scheme_account_key' : ''}
            FROM crm.scheme_call_tasks t
            JOIN core.branches b ON b.id=t.branch_id
            LEFT JOIN (SELECT DISTINCT ON (e.task_id) e.task_id, e.id, e.call_status, e.follow_up_date, e.remark
                    FROM crm.scheme_call_events e
                    JOIN crm.scheme_call_tasks ct ON ct.id=e.task_id AND ct.cycle_month=${cycleRef}::date
                   ORDER BY e.task_id, e.created_at DESC, e.id DESC) ev ON ev.task_id=t.id
            ${carriedEventJoin('t', 'ev', cycleRef)}
            ${contactJoinSql(contactColumns)}
           WHERE t.cycle_month=${cycleRef}::date AND t.source_active=TRUE
               AND ${promised} ${scope.sql}
               AND NOT EXISTS (SELECT 1 FROM crm.customer_tasks delegated
                                WHERE delegated.workflow='callback' AND delegated.source_event_key=
                                      'scheme-promise:' || COALESCE(ev.id,lv.id)::text)`,
    };
};

const taskByIdInScope = async (user, taskId, { activeOnly = false, contactColumns = true } = {}) => {
    const id = positiveId(taskId, 'taskId');
    const scope = scopeFor(user, 't', 2);
    const { rows } = await pool.query(`
        ${latestEventCte}
        SELECT ${taskProjection('t', 'ev')}, ${contactColumnSql(contactColumns)}
          FROM crm.scheme_call_tasks t
          JOIN core.branches b ON b.id=t.branch_id
          LEFT JOIN latest_event ev ON ev.task_id=t.id
          ${contactJoinSql(contactColumns)}
         WHERE t.id=$1 ${activeOnly ? 'AND t.source_active=TRUE' : ''} ${scope.sql}
         LIMIT 1`, [id, ...scope.params]);
    if (!rows[0]) fail('Scheme calling task not found or outside your access.', 404);
    return withContactState(user, normalizeTask(rows[0]), contactColumns);
};

export const detail = async (input = {}) => withContactColumns((contactColumns) => detailWith(input, contactColumns));

const detailWith = async ({ user, taskId } = {}, contactColumns = true) => {
    const task = await taskByIdInScope(user, taskId, { contactColumns });
    const historyScope = scopeFor(user, 'ht', 3);
    /* Operational customer context only: identity + linked-bill totals, scope
       checked first inside callingContext. The full Customer 360 (bills with
       payment modes, category mix, address, GST, contact fields) is never
       sent from this endpoint. Source SP customers can precede crm.customers
       ingestion, and an RSO can own a historical scheme outside their current
       branch — both resolve to null and the scheme detail still works. */
    const profilePromise = callingContext({
        user,
        uniqueCustomerId: `${task.branch_id}/${task.customer_id}`,
    }).catch((error) => {
        if (error?.status !== 400) {
            console.warn(`[scheme-calling] customer context unavailable for task ${task.task_id}: ${error.message}`);
        }
        return null;
    });
    const [accountsResult, callsResult, customerProfileResult] = await Promise.all([
        pool.query(`
            SELECT source_record_key, branch_code, customer_id, customer_name,
                   mobile_number AS mobile, scheme_group_id,
                   scheme_account_no AS account_number, scheme_type, scheme_amount,
                   to_char(enrollment_date,'YYYY-MM-DD') AS enrollment_date,
                   to_char(maturity_date,'YYYY-MM-DD') AS maturity_date,
                   to_char(account_close_date,'YYYY-MM-DD') AS account_close_date,
                   maturity_type, rso_name, rso_emp_code, installment_amount,
                   total_installments, paid_installments, maturity_amount,
                   draw_no, to_char(draw_date,'YYYY-MM-DD') AS draw_date,
                   draw_status, group_status,
                   to_char(last_payment_date,'YYYY-MM-DD') AS last_payment_date,
                   pending_installments, is_actionable, seen_now, last_seen_at
              FROM kitty.scheme_customer_accounts
             WHERE _branch_id=$1 AND customer_id=$2
             ORDER BY is_actionable DESC, seen_now DESC,
                      enrollment_date DESC NULLS LAST, source_record_key`,
        [task.branch_id, task.customer_id]),
        pool.query(`
            SELECT e.id AS event_id, e.task_id,
                   to_char(ht.cycle_month,'YYYY-MM') AS cycle_month,
                   ht.scheme_account_no AS account_number,
                   ht.scheme_group_id, e.call_status, ${callResultSql('e')} AS call_result,
                   ${customerOutcomeSql('e')} AS customer_outcome, e.remark,
                   to_char(e.follow_up_date,'YYYY-MM-DD') AS follow_up_date,
                   e.actor_id, e.actor_name, e.actor_role, e.actor_emp_code,
                   e.created_at
              FROM crm.scheme_call_events e
              JOIN crm.scheme_call_tasks ht ON ht.id=e.task_id
             WHERE ht.branch_id=$1 AND ht.customer_id=$2 ${historyScope.sql}
             ORDER BY e.created_at DESC, e.id DESC`,
        [task.branch_id, task.customer_id, ...historyScope.params]),
        profilePromise,
    ]);
    const masked = contactMaskedFor(user, { purpose: 'assigned_call' });
    return {
        task,
        /* The same customer's other Kitty accounts: the same assigned call. */
        accounts: accountsResult.rows.map((row) => {
            const account = normalizeTask({ ...row, task_id: null, branch_id: task.branch_id });
            return { ...account, mobile: maskContact(account.mobile, user, { purpose: 'assigned_call' }) };
        }),
        call_history: callsResult.rows,
        customer_profile: customerProfileResult,
        contact_masked: masked,
        /* A do-not-contact customer can be viewed, not called (appendCall 409). */
        editable: task.cycle_month === currentCycleMonth() && task.source_active === true,
        callable: task.cycle_month === currentCycleMonth() && task.source_active === true && task.contact_restriction.restricted !== true,
    };
};

/* ─── Call sheet of an opened account (owner request 2-Oct-2026) ─────────
   The lean read behind the call form: the account, the customer's earlier
   scheme calls and the same customer's other pending accounts. It reads no
   Kitty account history and no customer context (detail() keeps those), so
   an opened account costs three statements. */

/* The customer's scheme calls of every account and month, inside the
   viewer's scope: the statement detail() reads its call history with. */
const callHistorySql = (scopeSql) => `
            SELECT e.id AS event_id, e.task_id,
                   to_char(ht.cycle_month,'YYYY-MM') AS cycle_month,
                   ht.scheme_account_no AS account_number,
                   ht.scheme_group_id, e.call_status, ${callResultSql('e')} AS call_result,
                   ${customerOutcomeSql('e')} AS customer_outcome, e.remark,
                   to_char(e.follow_up_date,'YYYY-MM-DD') AS follow_up_date,
                   e.actor_id, e.actor_name, e.actor_role, e.actor_emp_code,
                   e.created_at
              FROM crm.scheme_call_events e
              JOIN crm.scheme_call_tasks ht ON ht.id=e.task_id
             WHERE ht.branch_id=$1 AND ht.customer_id=$2 ${scopeSql}
             ORDER BY e.created_at DESC, e.id DESC`;

/* Whether the viewer can open this customer in Customer 360, decided without
   a query: admins and managers can (the task is already inside their scope);
   an RSO only at a showroom they are assigned to, because their own scheme
   account can sit at another one. */
const customer360For = (user, task) => {
    if (ALL_SHOWROOM_ROLES.includes(user?.role) || SHOWROOM_MANAGER_ROLES.includes(user?.role)) return true;
    if (user?.role !== 'user' || !Array.isArray(user.branch_ids)) return false;
    return user.branch_ids.map(Number).includes(Number(task.branch_id));
};

export const callSheet = async (input = {}) => withContactColumns((contactColumns) => callSheetWith(input, contactColumns));

const callSheetWith = async ({ user, taskId } = {}, contactColumns = true) => {
    const task = await taskByIdInScope(user, taskId, { contactColumns });
    const historyScope = scopeFor(user, 'ht', 3);
    const siblingScope = scopeFor(user, 's', 5);
    const [callsResult, siblingsResult] = await Promise.all([
        pool.query(callHistorySql(historyScope.sql), [task.branch_id, task.customer_id, ...historyScope.params]),
        /* The same customer's other open accounts of the task's own register
           that still have a pending installment. Each needs its own call
           entry, so the form names them. */
        pool.query(`
            SELECT s.id AS task_id, s.scheme_group_id, s.scheme_account_no AS account_number, s.scheme_type,
                   s.installment_amount, s.pending_installments,
                   s.pending_installments * s.installment_amount AS pending_amount,
                   to_char(s.draw_date,'YYYY-MM-DD') AS draw_date,
                   to_char(s.last_payment_date,'YYYY-MM-DD') AS last_payment_date
              FROM crm.scheme_call_tasks s
             WHERE s.branch_id=$1 AND s.customer_id=$2 AND s.cycle_month=$3::date AND s.id<>$4
               AND s.pending_installments > 0 AND s.source_active=TRUE ${siblingScope.sql}
             ORDER BY s.draw_date ASC NULLS LAST, s.id`,
        [task.branch_id, task.customer_id, `${task.cycle_month}-01`, task.task_id, ...siblingScope.params]),
    ]);
    return {
        task,
        call_history: callsResult.rows,
        siblings: siblingsResult.rows.map((row) => ({
            ...row,
            task_id: numberOrNull(row.task_id),
            installment_amount: numberOrNull(row.installment_amount),
            pending_installments: numberOrNull(row.pending_installments),
            pending_amount: numberOrNull(row.pending_amount),
        })),
        contact_masked: contactMaskedFor(user, { purpose: 'assigned_call' }),
        /* A do-not-contact customer can be viewed, not called (appendCall 409). */
        editable: task.cycle_month === currentCycleMonth() && task.source_active === true,
        callable: task.cycle_month === currentCycleMonth() && task.source_active === true && task.contact_restriction.restricted !== true,
        customer360: customer360For(user, task),
    };
};

/* ─── Showroom-wise and RSO-wise summary (owner request 2-Oct-2026) ──────
   Pending accounts and the calculated pending amount of the current register
   per showroom and per RSO, beside the month-wise collection JewelDB
   recorded (collection_value, the Sales dashboard's Collection figure).
   Current register only, read-only, not cached. A figure that does not exist
   is null, never 0; rows are told apart by their GROUPING() flags, never by
   a NULL key (a real "no RSO" pair and a showroom row both have a NULL RSO). */

export const COLLECTION_BASIS = 'collection_value_month_total';
const SUMMARY_MONTHS_DEFAULT = 6;
const SUMMARY_MONTHS_MAX = 12;
const SUMMARY_MONTHS_RE = /^\d{1,2}$/;
const NO_SHOWROOM_NAME = 'Rows without a showroom';
const UNASSIGNED_RSO_NAME = 'Unassigned';

const parseMonths = (value) => {
    if (value === undefined || value === null || value === '') return SUMMARY_MONTHS_DEFAULT;
    const text = String(value);
    const months = Number(text);
    if (!SUMMARY_MONTHS_RE.test(text) || months < 1 || months > SUMMARY_MONTHS_MAX) {
        fail(`months must be a whole number from 1 to ${SUMMARY_MONTHS_MAX}.`, 400, { field: 'months' });
    }
    return months;
};

/* 'YYYY-MM' moved by whole months with integer arithmetic: no Date, so no
   time zone can shift a month boundary. */
const shiftMonth = (month, by) => {
    const [year, number] = month.split('-').map(Number);
    const index = year * 12 + (number - 1) + by;
    return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
};

/* Collection-side twin of scopeFor: managers by showroom, an RSO by their own
   stable key 'E:<n>' at every showroom (as the Collection achievement keys
   them), built from the same employee number as the task scope. */
const collectionScopeFor = (user, alias, startIndex) => {
    if (user && ALL_SHOWROOM_ROLES.includes(user.role)) {
        return { sql: '', params: [], nextIndex: startIndex };
    }
    if (user && SHOWROOM_MANAGER_ROLES.includes(user.role)) {
        const branchIds = Array.isArray(user.branch_ids)
            ? user.branch_ids.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0)
            : [];
        if (!branchIds.length) return { sql: 'AND 1=0', params: [], nextIndex: startIndex };
        return {
            sql: `AND ${alias}._branch_id=ANY($${startIndex}::int[])`,
            params: [branchIds],
            nextIndex: startIndex + 1,
        };
    }
    if (user?.role === 'user') {
        const empCode = rsoEmpNumber(user);
        if (empCode === null) return { sql: 'AND 1=0', params: [], nextIndex: startIndex };
        return {
            sql: `AND ${alias}.rso_key=$${startIndex}`,
            params: [`E:${empCode}`],
            nextIndex: startIndex + 1,
        };
    }
    return { sql: 'AND 1=0', params: [], nextIndex: startIndex };
};

/* Month-wise collection for the months [$1, $2). The table holds daily rows,
   so the month is an expression and the WHERE keeps a plain date range (the
   monthly partitions prune). The sum is strict: one unknown amount makes the
   figure unknown. A failed read is reported as such and never blanks the
   pending figures; a database without the table is not configured. */
const readCollection = async (fromDate, beforeDate, scope) => {
    try {
        const { rows: [table] } = await pool.query("SELECT to_regclass('collections.daily_performance') IS NOT NULL AS present");
        if (!table?.present) return { status: 'not_configured', rows: [] };
        const { rows } = await pool.query(`
            SELECT m.month, m.branch_id, m.rso_key,
                   GROUPING(m.branch_id)::int AS all_showrooms,
                   GROUPING(m.rso_key)::int AS all_rsos,
                   MAX(m.rso_name) AS rso_name,
                   COUNT(*)::int AS source_rows,
                   (CASE WHEN COUNT(*) FILTER (WHERE m.collection_value IS NULL) > 0 THEN NULL
                         ELSE SUM(m.collection_value) END)::float AS collection_value,
                   MAX(m.synced_at) AS synced_at
              FROM (SELECT to_char(d.collection_date,'YYYY-MM') AS month,
                           d._branch_id AS branch_id, d.rso_key, d.rso_name,
                           d.collection_value, d.synced_at
                      FROM collections.daily_performance d
                     WHERE d.collection_date >= $1::date
                       AND d.collection_date < $2::date ${scope.sql}) m
             GROUP BY GROUPING SETS ((m.month, m.branch_id, m.rso_key), (m.month, m.branch_id), (m.month))`,
        [fromDate, beforeDate, ...scope.params]);
        return { status: 'ok', rows };
    } catch (error) {
        console.warn(`[scheme-calling] summary collection read failed: ${error.message}`);
        return { status: 'failed', rows: [] };
    }
};

/* The pending cell of a summary row. Without a count row the showroom is
   covered and has no pending account: real zeros. */
const summaryPendingOf = (row) => {
    const figures = pendingFiguresOf(row ?? { pending_accounts: 0 }, 'pending_installments');
    return { ...figures, called: figures.accounts === 0 ? 0 : numberOrNull(row?.called_accounts) };
};

const branchKeyOf = (value) => (value === null || value === undefined ? null : Number(value));
const pairKeyOf = (branchId, rsoKey) => `${branchId ?? ''}|${rsoKey ?? ''}`;
const isSet = (flag) => Number(flag) === 1;

/* Sort the two grouped results by what each row is. Only the GROUPING() flags
   decide: all_showrooms = 1 is a total, all_rsos = 1 a showroom row, neither
   a (showroom, RSO) pair. */
const groupSummaryRows = (pendingRows, collectionRows, requestedMonths) => {
    const pendingByShowroom = new Map();      // branch id -> row
    const pendingPairs = [];
    let pendingTotalRow = null;
    for (const row of pendingRows) {
        if (isSet(row.all_showrooms)) pendingTotalRow = row;
        else if (isSet(row.all_rsos)) pendingByShowroom.set(Number(row.branch_id), row);
        else pendingPairs.push(row);
    }
    const collectionByShowroom = new Map();   // branch id (null: no showroom) -> month -> row
    const collectionByPair = new Map();       // pair key -> { branchId, rsoKey, months }
    const collectionByMonth = new Map();      // month -> month total row
    for (const row of collectionRows) {
        if (!requestedMonths.includes(row.month)) continue;
        const branchId = branchKeyOf(row.branch_id);
        if (isSet(row.all_showrooms)) collectionByMonth.set(row.month, row);
        else if (isSet(row.all_rsos)) {
            if (!collectionByShowroom.has(branchId)) collectionByShowroom.set(branchId, new Map());
            collectionByShowroom.get(branchId).set(row.month, row);
        } else {
            const rsoKey = row.rso_key ?? null;
            const key = pairKeyOf(branchId, rsoKey);
            if (!collectionByPair.has(key)) collectionByPair.set(key, { branchId, rsoKey, months: new Map() });
            collectionByPair.get(key).months.set(row.month, row);
        }
    }
    return { pendingByShowroom, pendingPairs, pendingTotalRow, collectionByShowroom, collectionByPair, collectionByMonth };
};

export const summary = async ({ user, months: rawMonths } = {}) => {
    const monthCount = parseMonths(rawMonths);
    const cycle = currentCycleMonth();
    const today = todayInZone();
    const scopeInfo = scopeInfoFor(user);
    const scope = scopeFor(user, 't', 2);
    const collectionScope = collectionScopeFor(user, 'd', 3);
    /* Newest first: the current month, then the months before it. */
    const requestedMonths = Array.from({ length: monthCount }, (_, back) => shiftMonth(cycle, -back));

    const [builtResult, pendingResult, collection, roster, syncResult] = await Promise.all([
        pool.query('SELECT EXISTS (SELECT 1 FROM crm.scheme_call_tasks WHERE cycle_month=$1::date) AS built', [`${cycle}-01`]),
        /* Pairs, showrooms and the grand total from the same rows, so the RSO
           rows add up to their showroom. ev is the latest event of this
           register's tasks only; "called" is an account whose latest entry
           this month has a call result (a payment or a reset recorded without
           a call is not a call). */
        pool.query(`
            SELECT t.branch_id, t.rso_emp_code,
                   GROUPING(t.branch_id)::int AS all_showrooms,
                   GROUPING(t.rso_emp_code)::int AS all_rsos,
                   MAX(t.rso_name) AS rso_name,
                   COUNT(*)::int AS pending_accounts,
                   COUNT(DISTINCT (t.branch_id, t.customer_id))::int AS pending_customers,
                   SUM(t.pending_installments)::int AS pending_installments,
                   SUM(t.pending_installments * t.installment_amount)
                       FILTER (WHERE t.installment_amount IS NOT NULL) AS pending_amount,
                   COUNT(*) FILTER (WHERE t.installment_amount IS NOT NULL)::int AS pending_amount_accounts,
                   COUNT(*) FILTER (WHERE ev.call_result IS NOT NULL)::int AS called_accounts
              FROM crm.scheme_call_tasks t
              LEFT JOIN (SELECT DISTINCT ON (e.task_id) e.task_id, ${callResultSql('e')} AS call_result
                      FROM crm.scheme_call_events e
                      JOIN crm.scheme_call_tasks ct ON ct.id=e.task_id AND ct.cycle_month=$1::date
                     ORDER BY e.task_id, e.created_at DESC, e.id DESC) ev ON ev.task_id=t.id
             WHERE t.cycle_month=$1::date AND t.source_active=TRUE
               AND t.pending_installments > 0 ${scope.sql}
             GROUP BY GROUPING SETS ((t.branch_id, t.rso_emp_code), (t.branch_id), ())`,
        [`${cycle}-01`, ...scope.params]),
        readCollection(`${requestedMonths.at(-1)}-01`, `${shiftMonth(cycle, 1)}-01`, collectionScope),
        rosterFor(user),
        pool.query(SYNC_LOG_SQL),
    ]);
    const built = builtResult.rows[0]?.built === true;
    const collectionOk = collection.status === 'ok';
    /* A viewer whose scope matches nothing has no figures at all. */
    const {
        pendingByShowroom, pendingPairs, pendingTotalRow, collectionByShowroom, collectionByPair, collectionByMonth,
    } = groupSummaryRows(
        scopeInfo.resolved ? pendingResult.rows : [], scopeInfo.resolved ? collection.rows : [], requestedMonths);
    /* Months shown: the current one always, then back to the oldest month
       that has a collection row in the viewer's scope. */
    const monthsWithRows = requestedMonths.filter((month) => collectionByMonth.has(month));
    const months = collectionOk && monthsWithRows.length
        ? requestedMonths.slice(0, requestedMonths.indexOf(monthsWithRows.at(-1)) + 1) : [cycle];

    const coveredIds = new Set();
    if (roster.length) {
        const { rows: coverageRows } = await pool.query(`
            SELECT branch_id, coverage_state
              FROM kitty.scheme_calling_branch_sync
             WHERE branch_id=ANY($1::int[])`,
        [roster.map((branch) => Number(branch.id))]);
        for (const row of coverageRows) if (row.coverage_state === 'covered') coveredIds.add(Number(row.branch_id));
    }
    const rosterIds = new Set(roster.map((branch) => Number(branch.id)));
    const offRosterIds = [...new Set([...pendingByShowroom.keys(), ...collectionByShowroom.keys()])]
        .filter((id) => id !== null && !rosterIds.has(id))
        .sort((a, b) => a - b);
    /* HISTORICAL lookup: figures can belong to a showroom that is not on the
       viewer's roster (a closed showroom's past months, or an RSO's own
       account at another showroom). The ids come from the viewer's already
       scoped figures and only resolve a label, so the lookup deliberately
       ignores the active flag. */
    const offRosterBranches = offRosterIds.length ? (await pool.query(
        'SELECT id, code, name, is_active, sells FROM core.branches WHERE id=ANY($1::int[])', [offRosterIds])).rows : [];

    /* A showroom is open in a month once it has started trading by the end of it. */
    const openIn = (activeSince, month) => Boolean(activeSince) && activeSince < `${shiftMonth(month, 1)}-01`;
    /* A month's rows are shown whatever the opening date says: a collection
       booked before it is in the month total, so it is in the row too. Only
       a month without rows reads "not open" or "no rows". */
    const collectionCellsOf = (monthRows, isOpen) => (collectionOk ? Object.fromEntries(months.map((month) => {
        const row = monthRows?.get(month);
        if (row) return [month, { state: 'ok', value: numberOrNull(row.collection_value) }];
        return [month, { state: isOpen(month) ? 'no_rows' : 'not_open', value: null }];
    })) : null);
    const stateOf = (branch) => {
        if (!branch.activeSince) return 'not_trading';
        if (branch.activeSince > today) return 'not_yet_open';
        if (!built) return 'register_not_built';
        return coveredIds.has(Number(branch.id)) ? 'covered' : 'missing';
    };

    /* One entry per showroom row; `isOpen` and `monthRows` serve its RSO rows
       and the month totals. */
    const entries = [];
    for (const branch of roster) {
        const id = Number(branch.id);
        const pendingRow = pendingByShowroom.get(id);
        const monthRows = collectionByShowroom.get(id);
        const sells = branch.sells !== false;
        /* A warehouse is a row only when it has figures of its own. */
        if (!sells && !pendingRow && !monthRows) continue;
        const coverageState = stateOf(branch);
        /* A warehouse is never a missing showroom on this page (owner request
           2-Oct-2026): without scheme data it has no state at all. */
        const state = !sells && coverageState === 'missing' ? null : coverageState;
        /* A covered showroom's figures are current (no task row: real zeros);
           one without today's data keeps its last-known figures, flagged as
           stale. Task rows are shown in every other state too (a showroom
           with no opening date yet, or one in the future): those accounts are
           on the Calling list and in the grand total, so the rows must hold
           them. */
        const stale = coverageState === 'missing' && Boolean(pendingRow);
        const isOpen = (month) => openIn(branch.activeSince, month);
        entries.push({
            id, monthRows, isOpen, sells,
            row: {
                branch_id: id, showroom_code: branch.code, name: branch.name ?? null, active_since: branch.activeSince,
                sells, on_roster: true, closed: false, state, stale,
                pending: state === 'covered' || pendingRow ? summaryPendingOf(pendingRow) : null,
                collection: collectionCellsOf(monthRows, isOpen),
            },
        });
    }
    /* An off-roster showroom's opening date is not read, so a month is never
       "not open" for it: it has rows or it has none. */
    const alwaysOpen = () => true;
    for (const id of offRosterIds) {
        const branch = offRosterBranches.find((row) => Number(row.id) === id);
        const pendingRow = pendingByShowroom.get(id);
        const monthRows = collectionByShowroom.get(id);
        const sells = branch ? branch.sells !== false : null;
        entries.push({
            id, monthRows, isOpen: alwaysOpen, sells,
            row: {
                branch_id: id, showroom_code: branch?.code ?? null, name: branch?.name ?? null, active_since: null,
                sells, on_roster: false, closed: branch?.is_active !== true, state: null, stale: false,
                pending: pendingRow ? summaryPendingOf(pendingRow) : null,
                collection: collectionCellsOf(monthRows, alwaysOpen),
            },
        });
    }
    /* Collection rows whose showroom was never resolved: shown, never dropped,
       so the rows add up to the month total. */
    if (collectionByShowroom.has(null)) {
        const monthRows = collectionByShowroom.get(null);
        entries.push({
            id: null, monthRows, isOpen: alwaysOpen, sells: null,
            row: {
                branch_id: null, showroom_code: null, name: NO_SHOWROOM_NAME, active_since: null,
                sells: null, on_roster: false, closed: false, state: null, stale: false,
                pending: null,
                collection: collectionCellsOf(monthRows, alwaysOpen),
            },
        });
    }
    const entryById = new Map(entries.map((entry) => [entry.id, entry]));

    /* RSO rows: every (showroom, RSO) pair either side knows. The task side
       holds an INTEGER code and the collection side the text key 'E:<code>',
       so the pairs are joined here on that key. Accounts with no RSO code
       and collection rows with no key share one "Unassigned" row. */
    const pairs = new Map();
    const pairOf = (branchId, rsoKey) => {
        const key = pairKeyOf(branchId, rsoKey);
        if (!pairs.has(key)) pairs.set(key, { branchId, rsoKey, pendingRow: null, months: null });
        return pairs.get(key);
    };
    for (const row of pendingPairs) {
        const empCode = numberOrNull(row.rso_emp_code);
        pairOf(Number(row.branch_id), empCode === null ? null : `E:${empCode}`).pendingRow = row;
    }
    for (const { branchId, rsoKey, months: monthRows } of collectionByPair.values()) pairOf(branchId, rsoKey).months = monthRows;
    const rsoRowOf = ({ branchId, rsoKey, pendingRow, months: monthRows }) => {
        const entry = entryById.get(branchId);
        const showroom = entry?.row;
        const keyCode = /^E:(\d+)$/.exec(rsoKey ?? '')?.[1];
        const empCode = pendingRow ? numberOrNull(pendingRow.rso_emp_code) : (keyCode ? Number(keyCode) : null);
        const collectionName = months.map((month) => monthRows?.get(month)?.rso_name).find(Boolean);
        /* The pair's figures stand or fall with its showroom's: no cell where
           the showroom has none; a covered showroom's pair with no task has
           no pending account. */
        let pending = null;
        if (showroom?.pending) {
            if (pendingRow) pending = summaryPendingOf(pendingRow);
            else if (showroom.state === 'covered') pending = summaryPendingOf(null);
        }
        return {
            branch_id: branchId,
            showroom_code: showroom?.showroom_code ?? null,
            showroom_name: showroom?.name ?? null,
            rso_emp_code: empCode,
            rso_name: rsoKey === null ? UNASSIGNED_RSO_NAME
                : (pendingRow?.rso_name || collectionName || (empCode === null ? rsoKey : `Emp ${empCode}`)),
            unassigned: rsoKey === null,
            on_roster: showroom?.on_roster === true,
            pending,
            collection: collectionCellsOf(monthRows, entry?.isOpen ?? alwaysOpen),
        };
    };
    /* In showroom order, then by employee code, "Unassigned" last. */
    const entryOrder = new Map(entries.map((entry, index) => [entry.id, index]));
    const rsos = [...pairs.values()].map(rsoRowOf).sort((a, b) => (
        (entryOrder.get(a.branch_id) ?? entries.length) - (entryOrder.get(b.branch_id) ?? entries.length)
        || Number(a.unassigned) - Number(b.unassigned)
        || (a.rso_emp_code ?? Infinity) - (b.rso_emp_code ?? Infinity)
        || String(a.rso_name).localeCompare(String(b.rso_name))
    ));

    /* Month totals are the month's own grouping row, so they hold every row
       shown. How many showrooms a total stands for is counted only where the
       rows are showrooms: an RSO's own lines are not. */
    const monthTotalOf = (month) => {
        const row = collectionByMonth.get(month);
        const counted = scopeInfo.kind !== 'own';
        let eligible = 0;
        let observed = 0;
        for (const entry of entries) {
            if (entry.id === null) continue;
            const hasRows = Boolean(entry.monthRows?.has(month));
            if (entry.row.on_roster) {
                /* Expected once it is open in the month; one with rows before
                   its opening date is in the total, so it is counted as well. */
                if (!entry.sells || !(entry.isOpen(month) || hasRows)) continue;
                eligible += 1;
                if (hasRows) observed += 1;
            } else if (hasRows) {
                eligible += 1;
                observed += 1;
            }
        }
        return {
            value: row ? numberOrNull(row.collection_value) : null,
            observed_showrooms: counted ? observed : null,
            eligible_showrooms: counted ? eligible : null,
        };
    };
    const showrooms = entries.map((entry) => entry.row);
    const syncedAt = [...collectionByMonth.values()].map((row) => row.synced_at)
        .reduce((latest, value) => (value && (!latest || new Date(value) > new Date(latest)) ? value : latest), null);

    return {
        cycleMonth: cycle,
        businessDate: today,
        timezone: TZ,
        months: months.map((month) => ({ month, so_far: month === cycle })),
        scope: scopeInfo,
        register: { built },
        sync: syncOf(syncResult.rows[0]),
        coverage: coverageFor(roster.filter((branch) => branch.sells !== false), coveredIds, today),
        collection: { status: collection.status, synced_at: syncedAt },
        showrooms: scopeInfo.resolved ? showrooms : [],
        rsos: scopeInfo.resolved ? rsos : [],
        totals: scopeInfo.resolved ? {
            pending: built && pendingTotalRow && showrooms.some((row) => row.pending) ? summaryPendingOf(pendingTotalRow) : null,
            collection: collectionOk ? Object.fromEntries(months.map((month) => [month, monthTotalOf(month)])) : null,
        } : null,
        basis: { pending_amount: PENDING_AMOUNT_BASIS, collection: COLLECTION_BASIS },
    };
};

const EVENT_PROJECTION = `
    e.id AS event_id, e.task_id, e.call_status, ${callResultSql('e')} AS call_result,
    ${customerOutcomeSql('e')} AS customer_outcome, e.remark,
    to_char(e.follow_up_date,'YYYY-MM-DD') AS follow_up_date,
    e.actor_id, e.actor_name, e.actor_role, e.actor_emp_code, e.created_at`;

/* A row read without the split columns (an older reader's projection) gets
   them from its register status, the same mapping as the SQL. */
const splitOf = (row, position) => (Object.hasOwn(row, position ? 'customer_outcome' : 'call_result')
    ? row[position ? 'customer_outcome' : 'call_result'] : (STATUS_SPLIT[row.call_status]?.[position] ?? null));
const normalizeEvent = (row) => (row ? {
    ...row,
    event_id: numberOrNull(row.event_id),
    task_id: numberOrNull(row.task_id),
    call_result: splitOf(row, 0),
    customer_outcome: splitOf(row, 1),
} : null);

const appendResult = (event, replayed, extra = {}) => ({
    event,
    task: {
        task_id: event.task_id,
        call_status: event.call_status,
        call_result: event.call_result ?? null,
        customer_outcome: event.customer_outcome ?? null,
        remark: event.remark ?? null,
        follow_up_date: event.follow_up_date ?? null,
        latest_event_id: event.event_id,
        last_called_at: event.created_at,
        last_called_by: event.actor_name ?? null,
    },
    replayed,
    ...extra,
});

/* undefined (field absent) is refused so a client cannot skip stale-agent
   detection; null is the valid "no call recorded yet" basis. */
const parseExpectedLatestEventId = (value) => {
    if (value === undefined) {
        fail('expectedLatestEventId is required: send the latest call id you reviewed, or null when the account has none.',
            400, { field: 'expectedLatestEventId' });
    }
    if (value === null) return null;
    const text = typeof value === 'number' || typeof value === 'string' ? String(value).trim() : '';
    if (!EVENT_ID_RE.test(text) || !Number.isSafeInteger(Number(text))) {
        fail('expectedLatestEventId must be a positive integer or null.', 400, { field: 'expectedLatestEventId' });
    }
    return Number(text);
};

/**
 * Append one call to a current-month scheme task. The call is either
 * { callResult, customerOutcome } or one `status` code (STATUS_INPUTS:
 * the register statuses plus 'switched_off' and 'do_not_contact'); when both
 * are sent they must agree (parseCallSplit). The register status stored in
 * call_status is derived from the pair, so every existing reader keeps
 * working. The outcome 'do_not_contact' needs a remark (the reason) and marks
 * the customer do not contact in the same transaction (OQ-06); the scheme
 * event carrying it (actor, time, remark) is the record of that change.
 */
export const appendCall = async ({
    user,
    taskId: rawTaskId,
    status: rawStatus,
    callResult: rawCallResult,
    customerOutcome: rawCustomerOutcome,
    remark: rawRemark,
    followUpDate: rawFollowUpDate,
    requestKey: rawRequestKey,
    expectedLatestEventId: rawExpectedLatestEventId,
} = {}) => {
    /* Everything that can be refused without the database is refused first. */
    const taskId = positiveId(rawTaskId, 'taskId');
    if (taskId === null) fail('taskId is required.');
    const split = parseCallSplit({ status: rawStatus, callResult: rawCallResult, customerOutcome: rawCustomerOutcome });
    const status = split.registerStatus;
    const remarkText = rawRemark == null ? '' : String(rawRemark).trim();
    if (remarkText.length > 2000) fail('remark must be 2000 characters or fewer.', 400, { field: 'remark' });
    if (split.customerOutcome === 'do_not_contact' && !remarkText) {
        fail('Enter why the customer asked not to be contacted.', 400, { field: 'remark' });
    }
    const followUpDate = rawFollowUpDate == null || rawFollowUpDate === ''
        ? null : String(rawFollowUpDate).trim();
    if (followUpDate && !isRealYmd(followUpDate)) {
        fail('followUpDate must be a valid YYYY-MM-DD date.', 400, { field: 'followUpDate' });
    }
    if (followUpDate && !FOLLOW_UP_DATE_STATUS_SET.has(status)) {
        fail('A follow-up date applies only to Follow-up or Payment Promised.', 400, { field: 'followUpDate' });
    }
    if (status === 'follow_up' && !followUpDate) {
        fail('Choose a follow-up date for Follow-up status.', 400, { field: 'followUpDate' });
    }
    /* YYYY-MM-DD strings compare in calendar order; today is the business day. */
    if (followUpDate && followUpDate < todayInZone()) {
        fail('Choose today or a later follow-up date.', 400, { field: 'followUpDate' });
    }
    if (typeof rawRequestKey !== 'string' || !REQUEST_KEY_RE.test(rawRequestKey)) {
        fail('A valid request identifier is required.', 400, { field: 'requestKey' });
    }
    const requestKey = rawRequestKey;
    const expectedLatestEventId = parseExpectedLatestEventId(rawExpectedLatestEventId);

    const rawActorId = Number(user?.id ?? user?.sub);
    const actorId = Number.isSafeInteger(rawActorId) && rawActorId > 0 ? rawActorId : null;
    const rawActorEmpCode = rsoEmpNumber(user);
    const actorEmpCode = Number.isSafeInteger(rawActorEmpCode) && rawActorEmpCode > 0 ? rawActorEmpCode : null;
    const actorName = user?.name || user?.full_name || user?.username || user?.email || null;
    const actorRole = user?.role || null;
    /* Who, which task and exactly what was sent. The same key with any other
       combination is a different request and is refused. */
    const fingerprint = createHash('sha256').update(JSON.stringify([
        'scheme-call:v2', user?.account_type ?? null, actorId, actorRole,
        taskId, status, split.callResult, split.customerOutcome, remarkText || null, followUpDate, expectedLatestEventId,
    ])).digest('hex');

    /* A database without the approved contact columns rolls the transaction
       back at the task lock, before any write; it is then repeated without
       the restriction check (nothing can be restricted there). */
    return withContactColumns((contactColumns) => appendCallTx({
        user, taskId, status, split, remarkText, followUpDate, requestKey, expectedLatestEventId, fingerprint,
        actorId, actorName, actorRole, actorEmpCode,
    }, contactColumns));
};

const appendCallTx = async ({
    user, taskId, status, split, remarkText, followUpDate, requestKey, expectedLatestEventId, fingerprint,
    actorId, actorName, actorRole, actorEmpCode,
}, contactColumns) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        /* One writer per request key: a double click or a retried request
           waits here, then finds the row the first attempt committed. */
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`scheme-request:${requestKey}`]);

        /* Scope, active state and the task row lock in one statement. FOR NO
           KEY UPDATE serialises appenders on the same task (and waits for a
           running source refresh of that row) without blocking the
           foreign-key check of the insert below. The same statement reads
           the customer's do-not-contact state (OQ-06); only the task row is
           locked. */
        const scope = scopeFor(user, 't', 2);
        const { rows: taskRows } = await client.query(`
            SELECT t.id AS task_id, to_char(t.cycle_month,'YYYY-MM') AS cycle_month,
                   ${contactColumns ? 'cu.contact_restriction' : 'NULL::text'} AS contact_restriction,
                   ${contactColumns ? 'cu.id' : 'NULL::bigint'} AS customer_row_id
              FROM crm.scheme_call_tasks t
              ${contactJoinSql(contactColumns)}
             WHERE t.id=$1 AND t.source_active=TRUE ${scope.sql}
               FOR NO KEY UPDATE OF t`, [taskId, ...scope.params]);
        const task = taskRows[0];
        if (!task) fail('Scheme calling task not found or outside your access.', 404);

        /* An identical replay returns what the first attempt stored. This runs
           before the stale check: a retried request is stale by definition,
           because its own first attempt became the latest event. */
        const { rows: replayRows } = await client.query(`
            SELECT ${EVENT_PROJECTION}, e.request_fingerprint
              FROM crm.scheme_call_events e
             WHERE e.request_key=$1`, [requestKey]);
        if (replayRows[0]) {
            const { request_fingerprint: storedFingerprint, ...stored } = replayRows[0];
            if (storedFingerprint !== fingerprint) {
                fail('This request identifier was already used for different call details. Review the account and save again.',
                    409, { errorCode: 'request_key_reused' });
            }
            await client.query('COMMIT');
            return appendResult(normalizeEvent(stored), true);
        }

        if (task.cycle_month !== currentCycleMonth()) {
            fail('Previous-month scheme calling records are read-only.', 403);
        }

        /* Every scheme call is an outbound call: a call result for a customer
           marked do not call or do not contact is refused before anything is
           written. A payment or a reset records no call (no call result). For
           the register statuses this is exactly CONTACT_CALL_STATUSES. */
        if (contactColumns && task.customer_row_id != null && (split.callResult !== null || CONTACT_CALL_STATUS_SET.has(status))) {
            // The first read locked the scheme task. Serialize the outbound decision
            // with opt-outs recorded on another task or a celebration.
            const {rows:[customer]} = await client.query('SELECT contact_restriction FROM crm.customers WHERE id=$1 FOR UPDATE', [task.customer_row_id]);
            if (!customer) fail('The customer changed. Refresh the scheme call.', 409);
            task.contact_restriction = customer.contact_restriction;
        }
        const contact = contactRestrictionOf({ restriction: task.contact_restriction }, { configured: contactColumns });
        if (contact.restricted && (split.callResult !== null || CONTACT_CALL_STATUS_SET.has(status))) throw contactRestrictedError(contact.restriction);
        const optingOut = split.customerOutcome === 'do_not_contact';
        if (optingOut && !contactColumns) throw contactNotConfiguredError();
        if (optingOut && task.customer_row_id == null) {
            fail('This scheme customer is not in the CRM customer list yet, so do not contact cannot be recorded. Record the call as Not interested and ask a manager.',
                409, { errorCode: 'contact_customer_missing' });
        }

        /* Read after the row lock: a writer that got here first has committed,
           so its event is visible and a caller still based on the older event
           is refused with the event it missed. */
        const { rows: latestRows } = await client.query(`
            SELECT ${EVENT_PROJECTION}
              FROM crm.scheme_call_events e
             WHERE e.task_id=$1
             ORDER BY e.created_at DESC, e.id DESC
             LIMIT 1`, [taskId]);
        const latestEvent = normalizeEvent(latestRows[0]);
        if ((latestEvent?.event_id ?? null) !== expectedLatestEventId) {
            fail('Another agent updated this account. Review the latest call before saving yours.', 409, {
                errorCode: 'stale_call_state',
                latestEvent,
            });
        }

        /* clock_timestamp(), not the transaction start: a writer that waited
           on the row lock must still sort after the event it waited for. */
        const { rows } = await client.query(`
            INSERT INTO crm.scheme_call_events AS e (
                task_id, call_status, remark, follow_up_date,
                actor_id, actor_name, actor_role, actor_emp_code,
                request_key, request_fingerprint, created_at,
                call_result, customer_outcome, status_split_source
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,clock_timestamp(),$11,$12,'recorded')
            RETURNING ${EVENT_PROJECTION}`, [
            taskId, status, remarkText || null, followUpDate,
            actorId, actorName, actorRole, actorEmpCode,
            requestKey, fingerprint,
            split.callResult, split.customerOutcome,
        ]);
        const event = normalizeEvent(rows[0]);
        /* OQ-06: the customer asked on this call not to be contacted. Any
           staff member may record it with a reason; a customer already
           restricted is left as it is (skipUnchanged). The event above is the
           record of who, when and why. */
        let contactChanged = null;
        if (optingOut) {
            const change = await changeContactRestrictionTx(client, {
                customerId: task.customer_row_id, next: 'do_not_contact', reason: remarkText, source: 'call_disposition', user,
                skipUnchanged: true, audit: () => ({ scheme_event_id: event.event_id }),
            });
            contactChanged = Boolean(change);
        }
        await client.query('COMMIT');
        return appendResult(event, false, optingOut ? { contact_restriction_changed: contactChanged } : {});
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        /* The advisory lock keeps well-behaved writers off this path; the
           unique index still decides if two writers ever race past it. */
        if (error?.code === '23505' && error?.constraint === 'uq_crm_scheme_events_request_key') {
            fail('This request identifier was already used. Review the account and save again.',
                409, { errorCode: 'request_key_reused' });
        }
        throw error;
    } finally {
        client.release();
    }
};
