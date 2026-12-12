/* Customer follow-up workspace (crm.customer_tasks, crm.customer_calls,
   crm.customer_activity_events; migration 2026_09_13_customer_workflows.sql).

   - Every read and write is scoped server-side: admins see all tasks,
     managers the tasks of customers in their showrooms, and an RSO ('user')
     the tasks assigned to them plus unassigned tasks of customers they own.
   - Writes are idempotent per request key and version-checked. History is
     append-only; corrections append new events.
   - W5-01: queue filters (assignee, showrooms, workflow, IST due range,
     due today, last outcome), task source references, overlap confirmation,
     30-minute work claims with audited manager take-over, a customer context
     for the call panel, reschedule/reassign names in history, and a read-only
     work queue across tasks, promised scheme callbacks and today's occasions.
   - W9-02 (owner decisions OQ-05, OQ-06): contacts are masked through
     contactPrivacy.service.js. Do-not-contact is recorded from a call answer
     or a follow-up action and audited on that follow-up. An outbound call to
     a restricted customer is refused with 409 and nothing is written; an
     inbound call is still logged. Today's work queue skips restricted
     customers and reports how many it skipped.
   - W11-02 (owner decision OQ-15, batch 6):
       · the disposition list is the owner's standard list plus codes an admin
         adds, kept as data in crm.system_flags (never an enum);
       · celebration calls live in these same tables under one
         workflow 'occasion' task per customer celebration day
         (celebrations.service.js writes them, always 'completed': the task is
         the day's history, the register holds the live status). The
         Celebrations register is their work queue, so the active, due-today
         and overdue follow-up queues, the work queue's task arm, the overlap
         check, the "other open" counts and the MIS task figures leave them
         out (their calls still count as attempts), and follow-up call and
         move actions refuse them;
       · a thank-you task whose source needs review (crmThankYou
         reconciler) carries needs_review and has its own queue state;
       · the MIS splits overdue work into contactable and do-not-contact.
   All dates and times are India time (Asia/Kolkata). */
import { createHash } from 'node:crypto';
import { pool } from '../config/db.js';
import { operationalPagination, PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import { ownsRsoCodeInShowroomSql, rsoEmpNumber } from '../utils/rso.js';
import { rosterFor } from './branchRoster.service.js';
/* celebrations.service.js and crmThankYou.service.js import from this file
   too. Their bindings are only used inside functions, never while the
   modules load, so the import cycle is safe. */
import { scopeFor as celebrationScopeFor, withManagerEvents } from './celebrations.service.js';
import { occasionOwnerJoin } from './celebrationEvents.service.js';
import {
    canClearContactRestriction, canSetContactRestriction, changeContactRestrictionTx, contactMasked, contactMaskedFor,
    contactNotConfiguredError, contactRestrictedError, contactRestrictedSql, contactRestrictionJsonSql, contactRestrictionOf,
    exactMobileSearch, exactMobileSql, isContactRestricted, maskMobile, withContactColumns,
} from './contactPrivacy.service.js';
import { CUSTOMER_PROFILE_ROLES, customerProfileAccess } from './crmCustomer.service.js';
import { callingContext } from './crmInsights.service.js';
import { needsReviewSql, REVIEW_EVENTS } from './crmThankYou.service.js';
import { callResultSql, customerOutcomeSql, schemeCallbackQueueArm } from './schemeCalling.service.js';
import { rankedCallPage, rankedReminderPage } from './customerCallPriority.service.js';

export const BUSINESS_TIME_ZONE = 'Asia/Kolkata';
/* A start or a logged call claims a task for this long (CRM-18). */
export const CLAIM_LEASE_MINUTES = 30;
/* Owner decision OQ-15: a manual attempt may be backdated by up to 24 hours. */
export const ATTEMPT_BACKDATE_HOURS = 24;
const CLOCK_TOLERANCE_MS = 2 * 60_000;
const LEASE_SQL = `INTERVAL '${CLAIM_LEASE_MINUTES} minutes'`;

const MANAGERS = new Set(['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager']);
const ROLES = new Set([...MANAGERS, 'user']);
const STATES = new Set(['open', 'assigned', 'in_progress', 'snoozed', 'completed', 'cancelled']);
/* 'needs_review': active thank-you tasks whose source bill or Kitty account
   was reversed, returned or went missing (crmThankYou reconciler, OQ-15). */
/* 'thank_you': active tasks of a thank-you workflow (thank_you_purchase,
   thank_you_kitty), the queue tab of the ninth batch (D-Calling-workspace-
   deskto-3). */
const LIST_STATES = new Set(['active', 'overdue', 'due_today', 'thank_you', 'needs_review', 'all', ...STATES]);
/* The call queues: occasion tasks are worked on the Celebrations register. */
const OPERATIONAL_STATES = new Set(['active', 'overdue', 'due_today', 'thank_you']);
/* The queue tabs whose live counts every list answer carries (owner
   decision, ninth batch: Due today / Overdue / Thank-you / All active). */
export const QUEUE_COUNT_STATES = Object.freeze(['due_today', 'overdue', 'thank_you', 'active']);
const FINAL = new Set(['completed', 'cancelled']);
const ACTIVE_SQL = "t.task_state NOT IN ('completed','cancelled')";

/* Call result of a manual attempt (U274, OQ-15): 'connected' is a reached
   call with no further result, 'switched_off' an unreached one. This literal
   list is pinned, in the same order, to the Customer directory's outcome
   filter (crmCustomer.service.js FOLLOW_UP_CALL_OUTCOMES, checked by
   crmCustomer.test.js), so a new code must change both together. A call that
   did not reach the customer (UNREACHED) carries no disposition; a reached
   one, 'connected' included, needs one only when one is sent. */
const OUTCOMES = new Set(['connected', 'interested', 'follow_up', 'no_answer', 'busy', 'switched_off', 'wrong_number', 'not_interested', 'issue_reported', 'resolved']);
export const CALL_OUTCOMES = Object.freeze([...OUTCOMES]);
const UNREACHED = new Set(['no_answer', 'busy', 'switched_off', 'wrong_number']);
export const UNREACHED_OUTCOMES = Object.freeze([...UNREACHED]);
/* Code literals only (never caller input), for SQL filters on the same set. */
const UNREACHED_SQL = UNREACHED_OUTCOMES.map((code) => `'${code}'`).join(',');
/* Owner decision, ninth batch (19-Sep-2026, D-Calling-workspace-deskto-4 and
   mobile-4): a call is logged in two steps. Step 1 records only whether the
   call got through (these five codes, stored in business_outcome); step 2
   records what the customer said as the disposition, and is open only for
   'connected'. Reachability and the customer's answer are therefore stored
   apart. The older business codes above (interested, follow_up, ...) stay
   valid for history, filters and an older screen; every one of them reached
   the customer, so they read as connected. */
export const CALL_REACH_RESULTS = Object.freeze(['connected', 'no_answer', 'busy', 'switched_off', 'wrong_number']);
/* Step 3 of a call (owner decision, ninth batch): 'completed' closes the task;
   'completed_callback' closes it AND creates a new callback task for the same
   customer, due at the chosen time, for the same assignee, linked through
   source_event_key 'callback:<task id>:v<version>'; 'handed_over' moves the
   task (never the customer) to another team member of the task's showroom,
   with a reason, audited. 'in_progress' keeps it open for another try, and
   'snoozed' (reschedule the same task) stays for older screens. */
export const CALL_NEXT_STATES = Object.freeze(['in_progress', 'completed', 'completed_callback', 'handed_over', 'snoozed']);
export const CALLBACK_WORKFLOW = 'callback';
export const callbackEventKey = (taskId, version) => `callback:${taskId}:v${version}`;

/* Owner decision OQ-15 (batch 6): the standard disposition list. Every
   workflow offers it, and its codes are always valid. An admin extends the
   list with data, never DDL: the additions live in crm.system_flags under
   DISPOSITIONS_FLAG (readCallDispositions / saveCallDispositions below), and
   each call stores the code (customer_calls_disposition_code only checks its
   shape). dispositionsFor is the per-workflow lookup. */
export const CALL_DISPOSITIONS = Object.freeze([
    { value: 'satisfied', label: 'Satisfied' },
    { value: 'interested_in_more', label: 'Interested in more' },
    { value: 'callback_requested', label: 'Callback requested' },
    { value: 'visiting_showroom', label: 'Visiting showroom' },
    { value: 'kitty_payment_promised', label: 'Kitty payment promised' },
    { value: 'issue_reported', label: 'Issue reported' },
    { value: 'not_interested', label: 'Not interested' },
    { value: 'do_not_contact', label: 'Do not contact' },
]);
const STANDARD_DISPOSITION_CODES = new Set(CALL_DISPOSITIONS.map((item) => item.value));
export const DISPOSITIONS_FLAG = 'crm_call_dispositions';
export const MAX_DISPOSITION_EXTENSIONS = 40;
const DISPOSITION_LABEL_MAX = 60;
const DISPOSITION_CODE_RE = /^[a-z][a-z0-9_]{1,63}$/;
const DISPOSITION_ADMINS = new Set(['super_admin', 'admin']);
/** The dispositions a call of `workflow` may record: the standard list,
 *  then the admin's active additions for every workflow or naming this one. */
export const dispositionsFor = (workflow, config = null) => [
    ...CALL_DISPOSITIONS,
    ...(config?.extensions || [])
        .filter((item) => item.active && (!item.workflows || item.workflows.includes(workflow)))
        .map(({ value, label }) => ({ value, label })),
];
/** Every code's label, retired additions included, for reading history. */
export const dispositionLabels = (config = null) => [
    ...CALL_DISPOSITIONS.map((item) => ({ ...item, active: true, standard: true })),
    ...(config?.extensions || []).map(({ value, label, active, workflows }) => ({ value, label, active, workflows, standard: false })),
];
export const NEXT_ACTIONS = Object.freeze(['callback', 'showroom_visit', 'share_catalogue', 'no_further_action']);
export const SOURCE_TYPES = Object.freeze(['manual', 'sale', 'kitty_account', 'occasion', 'inactivity']);
/* 'inactivity' tasks come from a generator with its own evidence; a person
   cannot label a task inactive by hand. The generator is
   crmInactivity.service.js (GAP-13, owner decision 20-Sep-2026 batch 14):
   workflow 'purchase_inactivity', one task per customer per India month at
   3, 6 and 12 months of no qualifying purchase, behind its own go-live flag.
   The queue's workflow filter is data-driven (filterOptions reads DISTINCT
   t.workflow), so it lists itself as soon as the first task exists. */
const PERSON_SOURCE_TYPES = new Set(['manual', 'sale', 'kitty_account', 'occasion']);
export const DEFAULT_WORKFLOW = 'manual_follow_up';
const WORKFLOW_RE = /^[a-z][a-z0-9_]{2,63}$/;
/* W11-02 (CRM-16, OQ-15): one task per customer celebration day holds that
   day's celebration calls. The Celebrations register works these tasks and
   keeps crm.celebrations in step with them. They are written 'completed'
   (history, not open work); OPERATIONAL_SQL also keeps them out of every
   active-task reader here (queues, overlap check, other open tasks, MIS task
   figures), so one written active by an older build is never counted. */
export const OCCASION_WORKFLOW = 'occasion';
export const occasionEventKey = (branchId, custId, day) => `occasion:${branchId}:${custId}:${day}`;
const OPERATIONAL_SQL = (alias = 't') => `${alias}.workflow <> '${OCCASION_WORKFLOW}'`;
export const WORK_QUEUE_VIEWS = Object.freeze(['today', 'overdue']);
/* Queue filter on the customer's do-not-contact state (W5-01 note, W9-02). */
export const CONTACT_ELIGIBILITY = Object.freeze(['all', 'contactable', 'restricted']);
/* Follow-up actions that change the customer's do-not-contact state rather
   than the task: any staff member may set it; branch_manager and above clear
   it (owner decision OQ-06). Both need a reason, like every other action. */
const CONTACT_ACTIONS = Object.freeze({ restrict_contact: 'do_not_contact', clear_contact_restriction: 'allowed' });

/** Throw a service error. `extra` may carry `field`, `errorCode` and
 *  `details`, which the controller returns for 4xx responses only. */
const fail = (message, status = 400, extra = {}) => { throw Object.assign(new Error(message), { status }, extra); };
const integer = (value, name) => {
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id <= 0) fail(`${name} must be a positive integer.`);
    return id;
};
const text = (value, limit, required = false) => {
    const result = String(value ?? '').trim();
    if (result.length > limit || (required && !result)) fail(`Enter ${required ? '1 to ' : 'up to '}${limit} characters.`);
    return result;
};
const present = (value) => value !== undefined && value !== null && String(value).trim() !== '';
/* HTTP sessions are always people. The 'system' actor exists only for
   server-side jobs through systemAudit(); a session can never claim it. */
const actor = (user) => {
    if (!ROLES.has(user?.role) || !['admin', 'employee'].includes(user?.account_type)) fail('Customer follow-up access is not permitted.', 403);
    return { id: integer(user.sub ?? user.id, 'Actor'), type: user.account_type, name: user.full_name || user.name || null };
};

/* Reassignment changes who owns a follow-up, not where it stands. A snoozed
   callback stays snoozed and keeps its due time. An in-progress task stays in
   progress when the owner is unchanged; a different owner has not started it
   (assigned), and removing the owner reopens it (open). */
const reassignedState = (current, previousAssignee, nextAssignee) => {
    if (current === 'snoozed') return 'snoozed';
    if (current === 'in_progress' && nextAssignee !== null && Number(previousAssignee) === nextAssignee) return 'in_progress';
    return nextAssignee ? 'assigned' : 'open';
};

const ZONED_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const zonedTimestamp = (value, { format, invalid, field }) => {
    const raw = String(value || '');
    const extra = { field };
    if (!ZONED_TIMESTAMP_RE.test(raw)) fail(format, 400, extra);
    const date = new Date(raw);
    const calendar = raw.slice(0, 10).split('-').map(Number);
    const days = new Date(Date.UTC(calendar[0], calendar[1], 0)).getUTCDate();
    if (!Number.isFinite(date.getTime()) || calendar[1] < 1 || calendar[1] > 12 || calendar[2] < 1 || calendar[2] > days) fail(invalid, 400, extra);
    return date;
};

export const parseDueAt = (value, now = Date.now()) => {
    const date = zonedTimestamp(value, { format: 'Choose a due date and time with a timezone.', invalid: 'Choose a valid due date and time.', field: 'dueAt' });
    if (date.getTime() <= now) fail('Choose a due time in the future.', 400, { field: 'dueAt' });
    return date.toISOString();
};

/** When a manual call happened. Blank means now (the database clock). A
 *  given time must be within the last 24 hours and not later than now; the
 *  entry time is stored separately as created_at. */
export const parseAttemptedAt = (value, now = Date.now()) => {
    if (!present(value)) return null;
    const date = zonedTimestamp(value, { format: 'Choose when the call happened, with a timezone.', invalid: 'Choose a valid call date and time.', field: 'attemptedAt' });
    if (date.getTime() > now + CLOCK_TOLERANCE_MS) fail('A call cannot be logged for a later time.', 400, { field: 'attemptedAt' });
    if (date.getTime() < now - ATTEMPT_BACKDATE_HOURS * 3_600_000) fail(`A call can be backdated by up to ${ATTEMPT_BACKDATE_HOURS} hours.`, 400, { field: 'attemptedAt' });
    return date.toISOString();
};

/** India business date (YYYY-MM-DD) of an instant. */
export const istDay = (at = Date.now()) => new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date(at));

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const calendarDay = (value, message, field) => {
    if (!present(value)) return null;
    const raw = String(value).trim();
    if (YMD_RE.test(raw)) {
        const [year, month, day] = raw.split('-').map(Number);
        const date = new Date(Date.UTC(year, month - 1, day));
        if (date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day) return raw;
    }
    return fail(message, 400, { field });
};
/* IST midnight at the start and after the end of a bound calendar day. */
const istStartOf = (ref) => `((${ref}::date)::timestamp AT TIME ZONE 'Asia/Kolkata')`;
const istEndOf = (ref) => `((${ref}::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')`;

const pad2 = (value) => String(value).padStart(2, '0');
const isLeapYear = (year) => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
/** Observed day of an occasion in a year: the same rule as crm.occurrence_on
 *  (owner decision OQ-14, 29 February is observed on 28 February in a
 *  non-leap year). Occasion and result are YYYY-MM-DD. */
export const occurrenceOn = (occasion, year) => {
    if (!occasion || !YMD_RE.test(String(occasion))) return null;
    const [, month, day] = String(occasion).split('-').map(Number);
    return `${year}-${pad2(month)}-${pad2(month === 2 && day === 29 && !isLeapYear(year) ? 28 : day)}`;
};
/** A customer's next observed birthday and anniversary on or after an India
 *  business date, soonest first. */
const nextOccasions = (customer, today = istDay()) => {
    const year = Number(today.slice(0, 4));
    return [['birthday', customer?.birthday], ['anniversary', customer?.anniversary]]
        .filter(([, occasion]) => occasion && YMD_RE.test(String(occasion)))
        .map(([type, occasion]) => {
            const thisYear = occurrenceOn(occasion, year);
            return { type, date: thisYear >= today ? thisYear : occurrenceOn(occasion, year + 1) };
        })
        .sort((a, b) => a.date.localeCompare(b.date));
};

const branchIdsOf = (user) => (user.branch_ids || []).map(Number).filter((id) => Number.isSafeInteger(id) && id > 0);

/* RSO ownership: crm.customers.rso_emp_code is INTEGER, parsed from the source
   RSO name ('VIPIN KUMAR-09' → 9), while hr.employees.emp_code is text. The
   canonical rsoEmpNumber ('09' → 9, 'E42' → 42) is compared as an integer; an
   emp_code without digits owns nobody (FALSE), never a text match. */
const scope = (user, start = 1, taskAlias = 't') => {
    actor(user);
    if (['super_admin', 'admin'].includes(user.role)) return { sql: 'TRUE', params: [] };
    if (user.role === 'user') {
        const rso = rsoEmpNumber(user);
        const self = Number(user.sub ?? user.id);
        if (rso === null) {
            return { sql: `c.branch_id=ANY($${start + 1}::int[]) AND (${taskAlias}.assigned_employee_id=$${start} OR FALSE)`, params: [self, branchIdsOf(user)] };
        }
        return { sql: `c.branch_id=ANY($${start + 2}::int[]) AND (${taskAlias}.assigned_employee_id=$${start} OR
            (${taskAlias}.assigned_employee_id IS NULL AND c.rso_emp_code=$${start + 1}::int AND ${ownsRsoCodeInShowroomSql(user,'c.branch_id')}))`, params: [self, rso, branchIdsOf(user)] };
    }
    return { sql: `c.branch_id=ANY($${start}::int[])`, params: [branchIdsOf(user)] };
};

/* ROSTER (W2-10; owner decision: deactivated showrooms are excluded from
   selectors and new work). The showrooms a new follow-up may target and the
   showroom filter list: rosterFor reads core.v_active_branches WHERE
   is_active = TRUE within the viewer's own showrooms. */
const activeBranchIds = async (user) => (await rosterFor(user)).map((branch) => Number(branch.id));

/* contact_restriction is the customer's do-not-contact state as one JSONB
   value (contactPrivacy.contactRestrictionJsonSql); NULL when the approved
   columns are not applied to this database yet (`contactColumns` false). */
const taskFieldsSql = (contactColumns = true) => `t.*, c.unique_customer_id, c.cust_id AS customer_code, c.name AS customer_name,
    c.branch_id, c.mobile, b.code AS branch_code, e.full_name AS assignee_name,
    (t.due_at < NOW() AND ${ACTIVE_SQL}) AS overdue,
    (t.claimed_at IS NOT NULL AND t.claimed_at > NOW() - ${LEASE_SQL} AND ${ACTIVE_SQL}) AS claim_active,
    (t.claimed_at + ${LEASE_SQL}) AS claim_expires_at,
    ${contactRestrictionJsonSql('c', contactColumns)} AS contact_restriction`;
/* HISTORICAL (W2-10): the branch join only resolves the code of the showroom a
   task's customer belongs to. A task of a showroom that has since closed must
   still open and close, so core.branches is read without the active flag. */
const taskJoins = `FROM crm.customer_tasks t JOIN crm.customers c ON c.id=t.customer_id
    JOIN core.branches b ON b.id=c.branch_id LEFT JOIN hr.employees e ON e.id=t.assigned_employee_id`;
const snapshot = (task) => ({ id: task.id, customer_id: task.customer_id, task_state: task.task_state,
    assigned_employee_id: task.assigned_employee_id, due_at: task.due_at, version: task.version,
    claimed_by_type: task.claimed_by_type ?? null, claimed_by_id: task.claimed_by_id ?? null,
    claimed_by_name: task.claimed_by_name ?? null, claimed_at: task.claimed_at ?? null });
const taskInScope = async (db, user, id, lock = false, contactColumns = true, lockCustomer = false) => {
    const filter = scope(user, 2);
    const locking = lockCustomer ? ' FOR UPDATE OF t,c' : lock ? ' FOR UPDATE OF t' : '';
    const { rows } = await db.query(`SELECT ${taskFieldsSql(contactColumns)} ${taskJoins} WHERE t.id=$1 AND ${filter.sql}${locking}`, [integer(id, 'Task'), ...filter.params]);
    if (!rows[0]) fail('Follow-up not found or outside your access.', 404);
    return rows[0];
};
/* The customer identity a reference is validated against. */
const customerKeyOf = (task) => ({ id: task.customer_id, branch_id: task.branch_id, cust_id: task.customer_code, unique_customer_id: task.unique_customer_id });

const CUSTOMER_FIELDS = 'c.id, c.branch_id, c.cust_id, c.name, c.unique_customer_id, c.rso_emp_code';
const OCCASION_FIELDS = `to_char(COALESCE(c.corrected_birthday, c.birthday), 'YYYY-MM-DD') AS birthday,
        to_char(COALESCE(c.corrected_anniversary, c.anniversary), 'YYYY-MM-DD') AS anniversary`;
const customerInScope = async (db, user, key, { newWork = false } = {}) => {
    actor(user);
    const params = [text(key, 250, true)];
    let clause = 'TRUE';
    if (user.role === 'user') {
        const rso = rsoEmpNumber(user);
        if (rso === null) clause = 'FALSE';
        else { clause = `c.rso_emp_code=$2::int AND c.branch_id=ANY($3::int[]) AND ${ownsRsoCodeInShowroomSql(user,'c.branch_id')}`; params.push(rso, branchIdsOf(user)); }
    } else if (!['super_admin', 'admin'].includes(user.role)) { clause = 'c.branch_id=ANY($2::int[])'; params.push(branchIdsOf(user)); }
    if (newWork && clause !== 'FALSE') {
        params.push(await activeBranchIds(user));
        clause = `${clause} AND c.branch_id=ANY($${params.length}::int[])`;
    }
    const { rows } = await db.query(`SELECT ${CUSTOMER_FIELDS}${newWork ? `, ${OCCASION_FIELDS}` : ''}
        FROM crm.customers c WHERE c.unique_customer_id=$1 AND ${clause}`, params);
    if (!rows[0]) fail('Customer not found or outside your access.', 404);
    return rows[0];
};
const validateAssignee = async (db, user, value, branchId) => {
    if (value === '' || value === null || value === undefined) return null;
    const id = integer(value, 'Assignee');
    if (user.role === 'user' && id !== Number(user.sub ?? user.id)) fail('You can only assign a follow-up to yourself.', 403);
    const { rows } = await db.query(`SELECT id FROM hr.employees WHERE id=$1 AND is_active=TRUE
        AND role IN ('user','manager','branch_manager','floor_manager')
        AND ($2=branch_id OR $2=ANY(branch_ids))`, [id, branchId]);
    if (!rows[0]) fail('Choose an active team member assigned to this showroom.');
    return id;
};

/* Hand-over (owner decision, ninth batch): the RSO the task is assigned to,
   or a manager, may hand it to another team member of the task's showroom.
   The customer's showroom is inside the RSO's own showrooms (the task scope
   already requires it), so the new owner is always within the RSO's scope. */
const canHandOver = (user, task) => MANAGERS.has(user.role) || ownAssignedTask(user, task);
const HAND_OVER_REFUSED = 'Only the team member this follow-up is assigned to, or a manager, can hand it over. Choose Start task first to take it.';
const validateHandOver = async (db, user, task, value) => {
    if (!canHandOver(user, task)) fail(HAND_OVER_REFUSED, 403);
    if (!present(value)) fail('Choose who takes this follow-up over.', 400, { field: 'handOverTo' });
    const id = integer(value, 'Hand-over team member');
    if (task.assigned_employee_id !== null && task.assigned_employee_id !== undefined && Number(task.assigned_employee_id) === id) {
        fail('This follow-up is already assigned to that team member. Choose someone else.', 400, { field: 'handOverTo' });
    }
    const { rows } = await db.query(`SELECT id, full_name FROM hr.employees WHERE id=$1 AND is_active=TRUE
        AND role IN ('user','manager','branch_manager','floor_manager')
        AND ($2=branch_id OR $2=ANY(branch_ids))`, [id, task.branch_id]);
    if (!rows[0]) fail("Choose an active team member of this customer's showroom.", 400, { field: 'handOverTo' });
    return { id, name: rows[0].full_name ?? null };
};

/* ─── Source references (CRM-04) ───────────────────────────────────────── */

/* Bill identifiers follow the Customer 360 policy (CUSTOMER_PROFILE_ROLES,
   owner decision OQ-05, W8-04: every staff role, each within its customer
   scope). A role outside it can neither submit a bill reference nor read one
   back: the refusal is one message sent before any bill lookup, so a 400 or
   201 never reveals whether a bill is linked to a customer. On reads a bill
   id is shown only when the task's customer is inside the viewer's Customer
   360 scope (customerProfileAccess, or the calling context in a detail), so
   an RSO's closed task for a customer they no longer reach drops it; the row
   keeps a *_restricted flag saying one exists. Writes need no extra check:
   a write reaches only an open task or a customer in the viewer's follow-up
   scope, which is inside their Customer 360 scope. */
export const billReferencesAllowed = (user) => Object.hasOwn(CUSTOMER_PROFILE_ROLES, String(user?.role));
const billIdsVisible = (user, inScope) => billReferencesAllowed(user) && inScope === true;
const BILL_REFERENCE_RESTRICTED = 'Bill references follow Customer 360 access. Choose a Kitty account, an occasion or a manual follow-up instead.';
const maskTaskBill = (user, task, inScope) => (task && task.source_type === 'sale' && task.source_ref != null && !billIdsVisible(user, inScope)
    ? { ...task, source_ref: null, source_ref_restricted: true } : task);
const maskHistoryBill = (user, row, inScope) => (row.linked_bill_id != null && !billIdsVisible(user, inScope)
    ? { ...row, linked_bill_id: null, linked_bill_restricted: true } : row);

/* Contact masking (owner decision OQ-05, contactPrivacy policy table): phone
   and email are masked below manager, except on the RSO's own assigned tasks.
   An RSO therefore sees the full number on a task assigned to their employee
   account (purpose 'assigned_call'), and a masked one ('******' + last 4
   digits) on an unassigned task of a customer they own; Start task assigns it
   to them and shows the full number. The customer's do-not-contact state
   (OQ-06) travels with every task row as contact_restriction. */
const ownAssignedTask = (user, task) => user?.account_type === 'employee' && task?.assigned_employee_id != null
    && Number(task.assigned_employee_id) === Number(user.sub ?? user.id);
const maskTaskContact = (user, task, contactColumns = true) => {
    if (!task) return task;
    const masked = contactMaskedFor(user, { purpose: ownAssignedTask(user, task) ? 'assigned_call' : 'display' });
    return {
        ...task,
        ...(masked && Object.hasOwn(task, 'mobile') ? { mobile: maskMobile(task.mobile) } : {}),
        contact_masked: masked,
        contact_restriction: contactRestrictionOf(task.contact_restriction, { configured: contactColumns }),
    };
};
const contactStorage = (contactColumns) => (contactColumns ? 'configured' : 'not_configured');

/* Customer 360 access for one page of task rows (at most 15 customers, one
   read). A failed read shows no profile link and no bill id: fail closed. */
const profileAccessFor = async (user, rows) => {
    if (!rows.length) return new Set();
    try {
        return await customerProfileAccess(user, rows.map((row) => row.customer_id));
    } catch (error) {
        console.warn('Customer follow-up profile access could not load.', { code: error?.code || 'internal' });
        return new Set();
    }
};

/* W2-04: a bill belongs to a customer only through
   linked_unique_customer_id, which is set when the bill's documents carry
   exactly one customer key. */
const assertBillOf = async (db, user, customer, value, field) => {
    if (!billReferencesAllowed(user)) fail(BILL_REFERENCE_RESTRICTED, 400, { field });
    const billId = String(value ?? '').trim();
    if (!billId || billId.length > 100) fail('Enter a bill reference of up to 100 characters.', 400, { field });
    const { rows } = await db.query(`SELECT b.unique_bill_id FROM payments.v_bill_net b
        WHERE b.unique_bill_id=$1 AND b.linked_unique_customer_id=$2 LIMIT 1`, [billId, customer.unique_customer_id]);
    if (!rows[0]) fail('That bill is not linked to this customer.', 400, { field });
    return billId;
};
const assertKittyOf = async (db, customer, value, field) => {
    const key = String(value ?? '').trim();
    if (!key || key.length > 250) fail('Choose a Kitty account of this customer.', 400, { field });
    const { rows } = await db.query(`SELECT k.source_record_key FROM kitty.scheme_customer_accounts k
        WHERE k.source_record_key=$1 AND k._branch_id=$2 AND k.customer_id=$3 LIMIT 1`, [key, customer.branch_id, customer.cust_id]);
    if (!rows[0]) fail('That Kitty account does not belong to this customer.', 400, { field });
    return key;
};
const assertOccasionOf = (customer, value) => {
    const day = calendarDay(value, 'Choose the occasion date as YYYY-MM-DD.', 'sourceRef');
    const year = Number(day.slice(0, 4));
    if (![customer.birthday, customer.anniversary].some((occasion) => occurrenceOn(occasion, year) === day)) {
        fail('That date is not an observed birthday or anniversary of this customer.', 400, { field: 'sourceRef' });
    }
    return day;
};
const taskSource = async (db, user, customer, payload) => {
    const type = present(payload.sourceType) ? String(payload.sourceType) : 'manual';
    if (!SOURCE_TYPES.includes(type)) fail('Choose a supported follow-up source.', 400, { field: 'sourceType' });
    if (!PERSON_SOURCE_TYPES.has(type)) fail('Inactivity follow-ups come from the inactivity generator, not a manual entry.', 400, { field: 'sourceType' });
    if (type === 'manual') {
        if (present(payload.sourceRef)) fail('A manual follow-up has no source reference.', 400, { field: 'sourceRef' });
        return { type, ref: null };
    }
    if (!present(payload.sourceRef)) fail('Choose the bill, Kitty account or occasion this follow-up is about.', 400, { field: 'sourceRef' });
    if (type === 'sale') return { type, ref: await assertBillOf(db, user, customer, payload.sourceRef, 'sourceRef') };
    if (type === 'kitty_account') return { type, ref: await assertKittyOf(db, customer, payload.sourceRef, 'sourceRef') };
    return { type, ref: assertOccasionOf(customer, payload.sourceRef) };
};

/* Linked-bill figures follow the Customer 360 role scope (owner decisions
   OQ-05 and 7b: admins all customers, managers their showrooms, RSOs
   customers they own or have a task for). The calling context runs the
   scoped identity read first: out of scope it is null, and then neither the
   totals nor the individual bills are read. Outside the scope a value is
   null with reason 'restricted', never zero. `inScope` also tells the detail
   whether the customer's Customer 360 profile may be opened. */
const RECENT_BILLS_SQL = `SELECT b.unique_bill_id, b.invoice_no, b.bill_first_date::text AS bill_first_date,
        b.gross_invoice_amt AS gross_amt, (b.gross_invoice_amt - b.sales_return_value) AS net_amt
    FROM payments.v_bill_net b WHERE b.linked_unique_customer_id=$1
    ORDER BY b.bill_first_date DESC NULLS LAST, b.unique_bill_id LIMIT $2`;
/* Owner decision OQ-14: only real sale bills are bills. The summary's bill
   figures (eligible_bills, eligible_net, last_bill_date) come from the
   calling context's purchase_history; linked_bills and linked_net stay as
   clearly labelled linked-record figures (payments.v_bill_net, which also
   holds advance and booking documents). A failed purchase part keeps the
   summary with null eligible figures and reason 'unavailable', never zero
   and never 'restricted'. */
const billPolicy = async (user, customer, limit) => {
    const context = await callingContext({ user, uniqueCustomerId: customer.unique_customer_id });
    const inScope = context !== null;
    const billsAllowed = billIdsVisible(user, inScope);
    const bills = billsAllowed ? (await pool.query(RECENT_BILLS_SQL, [customer.unique_customer_id, limit])).rows : null;
    const purchase = context?.purchase_history || null;
    const eligibleOk = purchase?.status === 'ok';
    let reason = null;
    if (!inScope) reason = 'restricted';
    else if (!eligibleOk) reason = 'unavailable';
    return {
        summary: inScope ? {
            purchase_status: purchase?.status ?? 'failed',
            purchase_basis: purchase?.basis ?? null,
            purchase_as_of: purchase?.as_of ?? null,
            eligible_bills: eligibleOk ? purchase.eligible_bill_count : null,
            eligible_net: eligibleOk ? purchase.eligible_net : null,
            last_bill_date: eligibleOk ? (purchase.last_bill?.purchase_date ?? null) : null,
            last_bill: eligibleOk ? purchase.last_bill : null,
            /* Linked records (advance and booking documents included). */
            linked_status: context.lifetime_status ?? (context.lifetime ? 'ok' : 'failed'),
            linked_bills: context.lifetime?.total_bills ?? null,
            linked_net: context.lifetime?.lifetime_net ?? null,
            bills_as_of: context.bills_as_of ?? null,
            stale: context.stale ?? null,
            stale_reason: context.stale_reason ?? null,
            access_scope: context.access_scope,
            history_basis: context.history_basis,
        } : null,
        reason,
        bills,
        bills_reason: billsAllowed ? null : 'restricted',
        billsAllowed,
        inScope,
    };
};

/* ─── Work claims (CRM-18) ─────────────────────────────────────────────── */

const holdsClaim = (task, who) => task.claimed_by_type === who.type && Number(task.claimed_by_id) === who.id;
/* True when this save takes over someone else's live claim. A different
   person inside the lease gets 409 with who holds it and since when; only a
   manager may take over, and the take-over is audited by the caller. Called
   by start, reschedule, complete, cancel, assign and a logged call; a note is
   the one write that leaves a claim alone and is not checked. */
const claimTakeover = (user, who, task, takeOver) => {
    if (!task.claim_active || holdsClaim(task, who)) return false;
    if (takeOver !== true) {
        fail(`${task.claimed_by_name || 'Another team member'} is working on this follow-up. Wait for the ${CLAIM_LEASE_MINUTES}-minute claim to end, or ask a manager to take it over.`, 409, {
            errorCode: 'task_claimed',
            details: {
                claimed_by_name: task.claimed_by_name ?? null,
                claimed_by_type: task.claimed_by_type ?? null,
                claimed_at: task.claimed_at ?? null,
                claim_expires_at: task.claim_expires_at ?? null,
                lease_minutes: CLAIM_LEASE_MINUTES,
            },
        });
    }
    if (!MANAGERS.has(user.role)) fail('Only a manager can take over a follow-up another team member is working on.', 403);
    return true;
};
const CLAIM = {
    set: (who) => ({ type: who.type, id: who.id, name: who.name, stamp: true }),
    clear: () => ({ type: null, id: null, name: null, stamp: false }),
    keep: (task) => ({ type: task.claimed_by_type ?? null, id: task.claimed_by_id ?? null, name: task.claimed_by_name ?? null, stamp: false }),
};
/* One task write for every action: $4 assignee, $5-$7 claim holder, $8 TRUE
   stamps a new claim time, FALSE keeps the current one. */
const TASK_UPDATE = `UPDATE crm.customer_tasks SET task_state=$2, due_at=$3, assigned_employee_id=$4,
        claimed_by_type=$5, claimed_by_id=$6, claimed_by_name=$7,
        claimed_at=CASE WHEN $5::text IS NULL THEN NULL WHEN $8::boolean THEN NOW() ELSE claimed_at END,
        version=version+1, updated_at=NOW(), completed_at=CASE WHEN $2='completed' THEN COALESCE(completed_at, NOW()) ELSE NULL END
    WHERE id=$1 RETURNING *`;
const updateParams = (task, state, due, assigned, claim) => [task.id, state, due, assigned, claim.type, claim.id, claim.name, claim.stamp];

/* ─── Queue ────────────────────────────────────────────────────────────── */

const branchFilter = (branchIds, branchId) => {
    const raw = [branchIds, branchId].flatMap((value) => (!present(value) && !Array.isArray(value) ? []
        : Array.isArray(value) ? value : String(value).split(',')))
        .map((value) => String(value).trim()).filter(Boolean);
    if (!raw.length) return null;
    return [...new Set(raw.map((value) => integer(value, 'Showroom')))];
};
/* Latest attempt per task, one DISTINCT ON pass over idx_customer_calls_task;
   joined only when the last-outcome filter needs it in WHERE. */
const LAST_CALL_JOIN = `LEFT JOIN (SELECT DISTINCT ON (l.task_id) l.task_id, l.business_outcome AS last_outcome
        FROM crm.customer_calls l ORDER BY l.task_id, l.attempt_at DESC, l.id DESC) lc ON lc.task_id=t.id`;

/* Attempts and open-task overlap for one page of tasks: one grouped read per
   fact over ANY(page ids), never a per-row subquery. */
const withQueueFacts = async (rows) => {
    if (!rows.length) return rows;
    const taskIds = rows.map((row) => String(row.id));
    const customerIds = [...new Set(rows.map((row) => String(row.customer_id)))];
    const [calls, open] = await Promise.all([
        pool.query(`SELECT DISTINCT ON (l.task_id) l.task_id, l.business_outcome AS last_outcome, l.attempt_at AS last_attempt_at,
                COUNT(*) OVER (PARTITION BY l.task_id)::int AS attempt_count
            FROM crm.customer_calls l WHERE l.task_id = ANY($1::bigint[])
            ORDER BY l.task_id, l.attempt_at DESC, l.id DESC`, [taskIds]),
        pool.query(`SELECT t.customer_id, COUNT(*)::int AS open_count FROM crm.customer_tasks t
            WHERE t.customer_id = ANY($1::bigint[]) AND ${ACTIVE_SQL} AND ${OPERATIONAL_SQL('t')} GROUP BY t.customer_id`, [customerIds]),
    ]);
    const callsByTask = new Map(calls.rows.map((row) => [String(row.task_id), row]));
    const openByCustomer = new Map(open.rows.map((row) => [String(row.customer_id), Number(row.open_count)]));
    return rows.map((row) => {
        const facts = callsByTask.get(String(row.id));
        const openCount = openByCustomer.get(String(row.customer_id)) ?? 0;
        return {
            ...row,
            attempt_count: facts ? Number(facts.attempt_count) : 0,
            last_outcome: facts?.last_outcome ?? null,
            last_attempt_at: facts?.last_attempt_at ?? null,
            other_active_tasks: Math.max(0, openCount - (FINAL.has(row.task_state) || row.workflow === OCCASION_WORKFLOW ? 0 : 1)),
        };
    });
};

/**
 * Follow-up queue, fixed 15 per page. Filters:
 *   state       active | due_today | overdue | needs_review | all | a task
 *               state. The three call queues (active, due_today, overdue)
 *               leave out occasion tasks unless `workflow` names a workflow;
 *               needs_review is active tasks whose latest source review
 *               event asks for review (crmThankYou, OQ-15). Every row carries
 *               needs_review.
 *   assigneeId  'unassigned' or an employee id; managers only (an RSO is
 *               already limited to their own tasks, so it is ignored)
 *   branchIds   showroom ids, intersected with the viewer's showrooms
 *   workflow, dueFrom / dueTo (YYYY-MM-DD, India time, end day inclusive),
 *   lastOutcome (a call result, or 'none' for no attempt yet),
 *   contactEligibility 'all' | 'contactable' | 'restricted': the customer's
 *               do-not-contact state (OQ-06). Left out, it defaults to
 *               'contactable' for the due_today and overdue call queues
 *               (queues skip opted-out customers and say why) and to 'all'
 *               for every other view. Every row carries contact_restriction
 *               either way, so a restricted customer is labelled, and its
 *               call actions are disabled, in any view.
 * The response echoes what was applied: contact_eligibility, whether it was
 * the default (contact_eligibility_default), how many do-not-contact tasks
 * matching every other filter were left out (contact_restricted_skipped;
 * null unless 'contactable' applied), and contact_filter_supported: true when
 * the caller's input names contactEligibility at all (the HTTP controller
 * lists its query fields explicitly), so the screen offers the Contact filter
 * only when a request can actually reach it.
 * `now` (tests only; never read from a URL) fixes the India date of due_today.
 */
export const listTasks = async (input = {}, options = {}) => {
    scope(input.user);
    return withContactColumns((contactColumns) => listTasksWith(input, options, contactColumns));
};

/* The call queues among the list views: a do-not-contact customer is skipped
   there unless the viewer asks for them (OQ-06). Thank-you calls skip them
   too: the thank-you generator never calls a customer who opted out. */
const CONTACTABLE_BY_DEFAULT_STATES = new Set(['due_today', 'overdue', 'thank_you']);

/* The task-state part of the queue filter; `bind` adds a parameter. */
const statePredicate = (listState, bind, now) => {
    if (listState === 'active') return ACTIVE_SQL;
    if (listState === 'overdue') return `${ACTIVE_SQL} AND t.due_at<NOW()`;
    if (listState === 'due_today') {
        const day = bind(istDay(now));
        return `${ACTIVE_SQL} AND t.due_at >= ${istStartOf(day)} AND t.due_at < ${istEndOf(day)}`;
    }
    if (listState === 'thank_you') return `${ACTIVE_SQL} AND t.workflow LIKE '${THANK_YOU_PREFIX}%'`;
    if (listState === 'needs_review') return `${ACTIVE_SQL} AND ${needsReviewSql('t')}`;
    if (listState === 'all') return 'TRUE';
    return `t.task_state=${bind(listState)}`;
};

/* The queue search (D-Calling-workspace-deskto-3, "Customer, phone or bill"):
   the customer's name or code; the last digits of the mobile, but only where
   the viewer sees the full number (a masked viewer: only on tasks assigned to
   them, OQ-05); and a bill, by its key or its invoice number, only within the
   Customer 360 bill policy (an RSO: on active tasks only, whose customers are
   in their Customer 360 scope). The invoice is resolved once, with one
   indexed read of payments.v_bill_net; if that read fails, the other parts
   still search and the answer says so (search_bills 'unavailable'). */
export const QUEUE_SEARCH_MAX = 100;
const MOBILE_SEARCH_MIN_DIGITS = 4;
const searchBillKeys = async (value) => {
    try {
        const { rows } = await pool.query(`SELECT b.unique_bill_id FROM payments.v_bill_net b
            WHERE b.invoice_no = ANY($1::text[]) OR b.unique_bill_id = $2 LIMIT 50`, [[...new Set([value, value.toUpperCase()])], value]);
        return { status: 'ok', keys: rows.map((row) => String(row.unique_bill_id)) };
    } catch (error) {
        console.warn('Follow-up bill search could not load.', { code: error?.code || 'internal' });
        return { status: 'unavailable', keys: [] };
    }
};
const searchPredicate = async (user, value, bind) => {
    const arms = [];
    const like = bind(`%${value.replace(/[\\%_]/g, '\\$&')}%`);
    arms.push(`c.name ILIKE ${like}`, `c.cust_id ILIKE ${like}`);
    const digits = value.replace(/\D/g, '');
    if (digits.length >= MOBILE_SEARCH_MIN_DIGITS && /^[\d\s+()-]+$/.test(value)) {
        const tail = digits.slice(-10);
        /* Built (and its digits bound) only for an arm that is added: a bound
           value no arm reads leaves a gap in the parameter numbers, which
           PostgreSQL refuses (42P18). */
        const mobile = () => `right(regexp_replace(COALESCE(c.mobile, ''), '\\D', '', 'g'), ${tail.length}) = ${bind(tail)}`;
        if (!contactMaskedFor(user, { purpose: 'display' })) arms.push(mobile());
        else if (user.account_type === 'employee' && !contactMaskedFor(user, { purpose: 'assigned_call' })) {
            const own = bind(Number(user.sub ?? user.id));
            arms.push(`(t.assigned_employee_id = ${own} AND ${mobile()})`);
        }
    }
    let bills = 'not_allowed';
    if (billReferencesAllowed(user)) {
        const found = await searchBillKeys(value);
        bills = found.status;
        const keys = found.keys.length ? found.keys : [value];
        arms.push(`(t.source_type='sale'${user.role === 'user' ? ` AND ${ACTIVE_SQL}` : ''} AND t.source_ref = ANY(${bind(keys)}::text[]))`);
    }
    return { sql: `(${arms.join(' OR ')})`, bills };
};

const listTasksWith = async (input = {}, { now = Date.now() } = {}, contactColumns = true) => {
    const {
        user, state, customerId, page: rawPage, branchId, branchIds, assigneeId, workflow, dueFrom, dueTo, lastOutcome, contactEligibility, q,
    } = input;
    const filter = scope(user);
    const params = [...filter.params];
    const bind = (value) => { params.push(value); return `$${params.length}`; };
    const listState = present(state) ? String(state) : 'active';
    if (!LIST_STATES.has(listState)) fail('Choose a valid follow-up state.');
    /* Occasion tasks leave the call queues unless their workflow is asked for. */
    const operational = (value) => (OPERATIONAL_STATES.has(value) && !present(workflow) ? ` AND ${OPERATIONAL_SQL('t')}` : '');
    const where = [filter.sql];
    /* `others` is every filter except the task state, so the queue-tab
       counts read the same scope, filters and search as the list. The task
       state is bound after them (below). */
    const others = [];
    const narrow = (sql) => { where.push(sql); others.push(sql); };
    if (customerId) narrow(`c.unique_customer_id=${bind(text(customerId, 250, true))}`);
    const requestedBranches = branchFilter(branchIds, branchId);
    if (requestedBranches) {
        const allowed = ['super_admin', 'admin'].includes(user.role)
            ? requestedBranches : requestedBranches.filter((id) => branchIdsOf(user).includes(id));
        narrow(`c.branch_id=ANY(${bind(allowed)}::int[])`);
    }
    if (user.role !== 'user' && present(assigneeId)) {
        if (String(assigneeId) === 'unassigned') narrow('t.assigned_employee_id IS NULL');
        else narrow(`t.assigned_employee_id=${bind(integer(assigneeId, 'Assignee'))}`);
    }
    if (present(workflow)) {
        const value = String(workflow).trim();
        if (!WORKFLOW_RE.test(value)) fail('Choose a valid workflow.', 400, { field: 'workflow' });
        narrow(`t.workflow=${bind(value)}`);
    }
    const from = calendarDay(dueFrom, 'Due from must be a real YYYY-MM-DD date.', 'dueFrom');
    const to = calendarDay(dueTo, 'Due to must be a real YYYY-MM-DD date.', 'dueTo');
    if (from && to && from > to) fail('Due from must be on or before due to.', 400, { field: 'dueTo' });
    if (from) narrow(`t.due_at >= ${istStartOf(bind(from))}`);
    if (to) narrow(`t.due_at < ${istEndOf(bind(to))}`);
    let joins = taskJoins;
    if (present(lastOutcome)) {
        const value = String(lastOutcome).trim();
        if (value !== 'none' && !OUTCOMES.has(value)) fail('Choose a valid last call outcome.', 400, { field: 'lastOutcome' });
        joins = `${taskJoins} ${LAST_CALL_JOIN}`;
        narrow(value === 'none' ? 'lc.task_id IS NULL' : `lc.last_outcome=${bind(value)}`);
    }
    const search = present(q) ? text(q, QUEUE_SEARCH_MAX) : '';
    let searchBills = null;
    if (search) {
        const found = await searchPredicate(user, search, bind);
        searchBills = found.bills;
        narrow(found.sql);
    }
    /* The list's own task state binds last, so the parameters before it
       (scope, filters, search) are exactly the ones the queue-tab counts
       read. The counts apply each tab's own state rule; handing them this
       state's value (the IST day of due_today, or a task_state such as
       snoozed) too would leave a parameter no clause reads, which
       PostgreSQL refuses (42P18), failing the whole list. The predicate
       still reads right after the scope. */
    const sharedParamCount = params.length;
    if (listState !== 'all') where.splice(1, 0, `${statePredicate(listState, bind, now)}${operational(listState)}`);
    const eligibilityDefault = !present(contactEligibility);
    const eligibility = eligibilityDefault
        ? (CONTACTABLE_BY_DEFAULT_STATES.has(listState) ? 'contactable' : 'all')
        : String(contactEligibility).trim();
    if (!CONTACT_ELIGIBILITY.includes(eligibility)) fail('Choose a valid contact filter.', 400, { field: 'contactEligibility' });
    const restrictedSql = contactRestrictedSql('c', contactColumns);
    const basePredicate = where.join(' AND ');
    if (eligibility === 'restricted') where.push(restrictedSql);
    else if (eligibility === 'contactable') where.push(`NOT ${restrictedSql}`);
    const predicate = where.join(' AND ');
    /* 'contactable' counts what it leaves out in the same pass, so the screen
       and the export can say how many do-not-contact tasks were skipped. */
    const { rows: count } = await pool.query(eligibility === 'contactable'
        ? `SELECT COUNT(*) FILTER (WHERE NOT ${restrictedSql})::int AS total,
                COUNT(*) FILTER (WHERE ${restrictedSql})::int AS contact_restricted ${joins} WHERE ${basePredicate}`
        : `SELECT COUNT(*)::int AS total ${joins} WHERE ${predicate}`, params);
    const total = Number(count[0]?.total || 0);
    const requested = operationalPagination({ page: rawPage });
    const page = Math.min(requested.page, Math.max(1, Math.ceil(total / PAGINATION_PAGE_SIZE)));
    const { rows } = await pool.query(`SELECT ${taskFieldsSql(contactColumns)}, ${needsReviewSql('t')} AS needs_review ${joins} WHERE ${predicate}
        ORDER BY t.due_at ASC, t.id LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, PAGINATION_PAGE_SIZE, (page - 1) * PAGINATION_PAGE_SIZE]);
    const [facts, access, counts] = await Promise.all([
        withQueueFacts(rows), profileAccessFor(user, rows),
        wantsCounts(input.counts) ? queueCounts({ filter, others, params: params.slice(0, sharedParamCount), joins, workflow, contactEligibility: eligibilityDefault ? null : eligibility, restrictedSql, now }) : null,
    ]);
    return {
        rows: facts.map((row) => {
            const inScope = access.has(String(row.customer_id));
            return maskTaskContact(user, maskTaskBill(user, { ...row, customer_profile_access: inScope }, inScope), contactColumns);
        }),
        total, page, perPage: PAGINATION_PAGE_SIZE, pages: Math.ceil(total / PAGINATION_PAGE_SIZE), timezone: BUSINESS_TIME_ZONE,
        contact_eligibility: eligibility,
        contact_eligibility_default: eligibilityDefault,
        contact_restricted_skipped: eligibility === 'contactable' ? Number(count[0]?.contact_restricted || 0) : null,
        contact_filter_supported: Object.hasOwn(input, 'contactEligibility'),
        contact_restriction_storage: contactStorage(contactColumns),
        /* The applied search, and whether its bill part could run:
           'ok', 'unavailable' (the invoice lookup failed; name, code and
           phone still searched) or 'not_allowed' (Customer 360 bill policy).
           Null when there was no search. */
        search: search || null,
        search_bills: searchBills,
        ...(counts ? { counts } : {}),
    };
};

/* Queue-tab counts are read only when the caller asks (the queue screen
   sends counts=1; an export's pages do not). */
const wantsCounts = (value) => value === true || ['1', 'true'].includes(String(value ?? '').trim().toLowerCase());

/* Live counts for the queue tabs (owner decision, ninth batch): each tab's
   own state rule, its own do-not-contact default (the call queues skip
   customers who opted out, All active lists them) unless the viewer chose a
   contact filter, and every other filter, the search included, exactly as
   the list reads them. One grouped read. `params` holds only the scope's,
   the filters' and the search's values (never the list's own task state),
   so every parameter is read by this statement. */
const queueCounts = async ({ filter, others, params, joins, workflow, contactEligibility, restrictedSql, now }) => {
    const values = [...params];
    const bind = (value) => { values.push(value); return `$${values.length}`; };
    const contactRule = (state) => {
        const eligibility = contactEligibility || (CONTACTABLE_BY_DEFAULT_STATES.has(state) ? 'contactable' : 'all');
        if (eligibility === 'restricted') return ` AND ${restrictedSql}`;
        if (eligibility === 'contactable') return ` AND NOT ${restrictedSql}`;
        return '';
    };
    const operational = present(workflow) ? '' : ` AND ${OPERATIONAL_SQL('t')}`;
    const columns = QUEUE_COUNT_STATES.map((state) => `COUNT(*) FILTER (WHERE ${statePredicate(state, bind, now)}${operational}${contactRule(state)})::int AS ${state}`);
    const { rows } = await pool.query(`SELECT ${columns.join(', ')} ${joins} WHERE ${[filter.sql, ...others].join(' AND ')}`, values);
    return Object.fromEntries(QUEUE_COUNT_STATES.map((state) => [state, Number(rows[0]?.[state] || 0)]));
};

/** Filter lists for the queue: active showrooms and team members in the
 *  viewer's scope, workflows present in scoped tasks, and the call codes. */
export const filterOptions = async ({ user } = {}) => {
    actor(user);
    const roster = await rosterFor(user);
    const ids = roster.map((branch) => Number(branch.id));
    const taskScope = scope(user);
    const [assigneeRows, workflowRows, dispositionConfig] = await Promise.all([
        user.role === 'user' || !ids.length ? Promise.resolve({ rows: [] }) : pool.query(`SELECT id, full_name, emp_code FROM hr.employees
            WHERE is_active=TRUE AND role IN ('user','manager','branch_manager','floor_manager')
              AND (branch_id=ANY($1::int[]) OR branch_ids && $1::int[])
            ORDER BY full_name, id`, [ids]),
        pool.query(`SELECT DISTINCT t.workflow ${taskJoins} WHERE ${taskScope.sql} ORDER BY t.workflow`, taskScope.params),
        dispositionsForScreen(),
    ]);
    return {
        showrooms: roster.map((branch) => ({ branch_id: branch.id, code: branch.code, name: branch.name, active_since: branch.activeSince })),
        assignees: assigneeRows.rows,
        assignee_filter: user.role !== 'user',
        bill_references: billReferencesAllowed(user),
        workflows: [...new Set([DEFAULT_WORKFLOW, ...workflowRows.rows.map((row) => row.workflow)])],
        outcomes: CALL_OUTCOMES,
        /* Step 1 of a new call (did it get through) and the step-3 choices. */
        call_results: CALL_REACH_RESULTS,
        next_states: CALL_NEXT_STATES,
        queue_counts: QUEUE_COUNT_STATES,
        /* Every code with its label (retired additions included, for
           history); a call offers dispositionsFor its workflow. */
        dispositions: dispositionLabels(dispositionConfig),
        dispositions_source: dispositionConfig.source,
        dispositions_version: dispositionConfig.version,
        next_actions: NEXT_ACTIONS,
        source_types: SOURCE_TYPES,
        claim_lease_minutes: CLAIM_LEASE_MINUTES,
        attempt_backdate_hours: ATTEMPT_BACKDATE_HOURS,
        contact_eligibility: CONTACT_ELIGIBILITY,
        contact_actions: contactActions(user),
        timezone: BUSINESS_TIME_ZONE,
    };
};

/* What this viewer may do to a customer's do-not-contact state (OQ-06). */
const contactActions = (user) => ({ can_set: canSetContactRestriction(user), can_clear: canClearContactRestriction(user) });

/* ─── Task detail and call-panel context (CRM-08, CRM-19) ─────────────── */

/* Each part settles on its own: a part that cannot load (for example a
   database without the Kitty tables) is null and named in `unavailable`,
   never an empty list or a zero, and never blanks the rest of the detail. */
const settleParts = async (parts) => {
    const names = Object.keys(parts);
    const results = await Promise.allSettled(names.map((name) => parts[name]()));
    const values = {};
    const unavailable = [];
    results.forEach((result, index) => {
        if (result.status === 'fulfilled') { values[names[index]] = result.value; return; }
        values[names[index]] = null;
        unavailable.push(names[index]);
        console.error('Customer follow-up context part failed.', { part: names[index], code: result.reason?.code || 'internal' });
    });
    return { values, unavailable };
};

const billRsoOf = async (billId, uniqueCustomerId) => {
    try {
        const { rows } = await pool.query(`SELECT b.rso_name FROM payments.v_bill_net b
            WHERE b.unique_bill_id=$1 AND b.linked_unique_customer_id=$2 LIMIT 1`, [billId, uniqueCustomerId]);
        const name = typeof rows[0]?.rso_name === 'string' && rows[0].rso_name.trim() ? rows[0].rso_name.trim() : null;
        return { name, status: name ? 'ok' : 'not_recorded' };
    } catch (error) {
        console.warn('Follow-up bill RSO could not load.', { code: error?.code || 'internal' });
        return { name: null, status: 'unavailable' };
    }
};

const taskContext = async (user, task) => {
    const customer = customerKeyOf(task);
    const { values, unavailable } = await settleParts({
        other_active_tasks: async () => (await pool.query(`SELECT t.id, t.workflow, t.task_state, t.due_at, t.source_type,
                t.assigned_employee_id, e.full_name AS assignee_name, t.claimed_by_name,
                (t.claimed_at IS NOT NULL AND t.claimed_at > NOW() - ${LEASE_SQL}) AS claim_active
            FROM crm.customer_tasks t LEFT JOIN hr.employees e ON e.id=t.assigned_employee_id
            WHERE t.customer_id=$1 AND t.id<>$2 AND ${ACTIVE_SQL} AND ${OPERATIONAL_SQL('t')}
            ORDER BY t.due_at, t.id LIMIT 10`, [customer.id, task.id])).rows,
        recent_customer_calls: async () => (await pool.query(`SELECT l.id, l.task_id, t.workflow, l.attempt_at, l.created_at AS entered_at,
                l.direction, l.business_outcome, l.disposition, l.next_action, l.remark, l.actor_name
            FROM crm.customer_calls l JOIN crm.customer_tasks t ON t.id=l.task_id
            WHERE l.customer_id=$1 ORDER BY l.attempt_at DESC, l.id DESC LIMIT 5`, [customer.id])).rows,
        recent_scheme_calls: async () => (await pool.query(`SELECT e.id AS event_id, e.task_id, to_char(st.cycle_month,'YYYY-MM') AS cycle_month,
                st.scheme_account_no AS account_number, e.call_status, ${callResultSql('e')} AS call_result,
                ${customerOutcomeSql('e')} AS customer_outcome, e.remark,
                to_char(e.follow_up_date,'YYYY-MM-DD') AS follow_up_date, e.actor_name, e.created_at
            FROM crm.scheme_call_events e JOIN crm.scheme_call_tasks st ON st.id=e.task_id
            WHERE st.branch_id=$1 AND st.customer_id=$2
            ORDER BY e.created_at DESC, e.id DESC LIMIT 5`, [customer.branch_id, customer.cust_id])).rows,
        kitty_accounts: async () => (await pool.query(`SELECT k.source_record_key, k.scheme_group_id, k.scheme_account_no, k.scheme_type,
                k.pending_installments, to_char(k.maturity_date,'YYYY-MM-DD') AS maturity_date, k.group_status, k.is_actionable
            FROM kitty.scheme_customer_accounts k
            WHERE k._branch_id=$1 AND k.customer_id=$2 AND k.seen_now=TRUE
            ORDER BY k.is_actionable DESC, k.enrollment_date DESC NULLS LAST, k.source_record_key LIMIT 15`, [customer.branch_id, customer.cust_id])).rows,
        billing: () => billPolicy(user, customer, 5),
        /* The customer's next birthday and anniversary: the same customer
           scope as the task, as on the Celebrations page. */
        occasions: async () => nextOccasions((await pool.query(`SELECT ${OCCASION_FIELDS}
            FROM crm.customers c WHERE c.id=$1`, [customer.id])).rows[0]),
    });
    const billing = values.billing;
    const inScope = billing?.inScope === true;
    let source = { type: task.source_type || 'manual', ref: task.source_ref ?? null };
    if (source.type === 'sale') {
        if (!billing?.billsAllowed) {
            source = { ...source, ref: billIdsVisible(user, inScope) ? source.ref : null, bill: null, reason: billing ? 'restricted' : 'unavailable' };
        }
        else {
            const found = (billing.bills || []).find((bill) => bill.unique_bill_id === source.ref)
                || (await pool.query(`SELECT b.unique_bill_id, b.invoice_no, b.bill_first_date::text AS bill_first_date,
                        b.gross_invoice_amt AS gross_amt, (b.gross_invoice_amt - b.sales_return_value) AS net_amt
                    FROM payments.v_bill_net b WHERE b.unique_bill_id=$1 AND b.linked_unique_customer_id=$2 LIMIT 1`,
                [source.ref, customer.unique_customer_id]).catch(() => ({ rows: [] }))).rows[0];
            /* The bill's RSO for the reason row (owner decision OQ-02: a
               thank-you call belongs to the RSO on the bill), read inside the
               same Customer 360 bill policy. Its own read, so a source
               without the column only loses the name: rso_name null with
               rso_status 'unavailable', never a blank bill. */
            const rso = found ? await billRsoOf(found.unique_bill_id, customer.unique_customer_id) : null;
            source = { ...source, bill: found ? { ...found, rso_name: rso?.name ?? null, rso_status: rso?.status ?? 'unavailable' } : null, reason: found ? null : 'not_linked' };
        }
    } else if (source.type === 'kitty_account') {
        source = { ...source, kitty_account: (values.kitty_accounts || []).find((row) => row.source_record_key === source.ref) || null };
    }
    return {
        other_active_tasks: values.other_active_tasks,
        recent_customer_calls: values.recent_customer_calls,
        recent_scheme_calls: values.recent_scheme_calls,
        kitty_accounts: values.kitty_accounts,
        bill_context: billing?.summary ?? null,
        bill_context_reason: billing ? billing.reason : 'unavailable',
        recent_bills: billing?.bills ?? null,
        recent_bills_reason: billing ? billing.bills_reason : 'unavailable',
        occasions: values.occasions,
        source,
        unavailable,
        /* Kept off the response body: taskDetail moves it onto the task. */
        inScope,
    };
};

/* History rows resolve the assignee before and after each change, so a
   reassignment reads as names rather than ids. */
const historyAssignee = (alias, state) => `LEFT JOIN hr.employees ${alias} ON ${alias}.id = CASE
        WHEN a.${state}->>'assigned_employee_id' ~ '^[0-9]{1,9}$' THEN (a.${state}->>'assigned_employee_id')::int END`;

export const taskDetail = async (input = {}) => withContactColumns((contactColumns) => taskDetailWith(input, contactColumns));

const taskDetailWith = async ({ user, taskId, page: rawPage } = {}, contactColumns = true) => {
    const task = await taskInScope(pool, user, taskId, false, contactColumns);
    const count = await pool.query('SELECT COUNT(*)::int AS total FROM crm.customer_activity_events WHERE task_id=$1', [task.id]);
    const total = Number(count.rows[0]?.total || 0);
    const requested = operationalPagination({ page: rawPage });
    const perPage = PAGINATION_PAGE_SIZE;
    const page = Math.min(requested.page, Math.max(1, Math.ceil(total / perPage)));
    const history = await pool.query(`SELECT a.id, a.event_type, a.actor_name, a.reason, a.before_state, a.after_state, a.created_at,
            eb.full_name AS before_assignee_name, ea.full_name AS after_assignee_name,
            l.business_outcome, l.remark, l.attempt_at, l.created_at AS entered_at, l.direction, l.evidence_source,
            l.technical_state, l.duration_seconds, l.disposition, l.next_action, l.linked_bill_id, l.linked_kitty_account_key
            FROM crm.customer_activity_events a LEFT JOIN crm.customer_calls l ON l.id=a.call_id
            ${historyAssignee('eb', 'before_state')}
            ${historyAssignee('ea', 'after_state')}
            WHERE a.task_id=$1 ORDER BY a.created_at DESC, a.id DESC LIMIT $2 OFFSET $3`, [task.id, perPage, (page - 1) * perPage]);
    const [{ inScope, ...context }, dispositionConfig, review] = await Promise.all([
        taskContext(user, task),
        dispositionsForScreen(),
        sourceReviewOf(task.id),
    ]);
    /* customer_profile_access: the task's customer is inside the viewer's
       Customer 360 scope (its calling context loaded), so the page may link
       the profile. task.contact_restriction is the customer's do-not-contact
       state; contact_preference keeps its one-word form for older readers. */
    const shown = maskTaskContact(user, maskTaskBill(user, {
        ...task, customer_profile_access: inScope,
        needs_review: review.status === 'loaded' ? review.needs_review : null,
    }, inScope), contactColumns);
    return {
        task: shown,
        history: history.rows.map((row) => maskHistoryBill(user, row, inScope)),
        total, page, perPage, pages: Math.ceil(total / perPage),
        telephony: 'manual_logging_only',
        contact_preference: shown.contact_restriction.restriction,
        contact_actions: contactActions(user),
        context,
        /* The codes a call on this task may record, and every label (retired
           additions included) for reading its history. */
        dispositions: dispositionsFor(task.workflow, dispositionConfig),
        disposition_labels: dispositionLabels(dispositionConfig),
        dispositions_source: dispositionConfig.source,
        next_actions: NEXT_ACTIONS,
        /* The latest source review event (OQ-15): reason and time; null when
           none, and review_status 'unavailable' when it could not load. */
        source_review: review.event,
        review_status: review.status,
        /* An occasion task is worked on the Celebrations register. */
        managed_by: task.workflow === OCCASION_WORKFLOW ? 'celebrations' : 'follow_ups',
        claim_lease_minutes: CLAIM_LEASE_MINUTES, attempt_backdate_hours: ATTEMPT_BACKDATE_HOURS,
    };
};

/* The latest review event of one task (crmThankYou REVIEW_EVENTS). */
const sourceReviewOf = async (taskId) => {
    try {
        const { rows } = await pool.query(`SELECT a.event_type, a.reason, a.created_at FROM crm.customer_activity_events a
            WHERE a.task_id=$1 AND a.event_type IN ($2, $3) ORDER BY a.created_at DESC, a.id DESC LIMIT 1`,
        [taskId, REVIEW_EVENTS.required, REVIEW_EVENTS.cleared]);
        const event = rows[0] || null;
        return { status: 'loaded', needs_review: event?.event_type === REVIEW_EVENTS.required, event };
    } catch (error) {
        console.error('Follow-up source review could not load.', { code: error?.code || 'internal' });
        return { status: 'unavailable', needs_review: null, event: null };
    }
};

export const assignees = async ({ user, customerId, taskId } = {}) => {
    if (present(taskId)) return handOverCandidates({ user, taskId });
    const customer = await customerInScope(pool, user, customerId);
    const params = [customer.branch_id];
    let own = '';
    if (user.role === 'user') { params.push(Number(user.sub ?? user.id)); own = 'AND id=$2'; }
    const { rows } = await pool.query(`SELECT id, full_name, emp_code FROM hr.employees
        WHERE is_active=TRUE AND role IN ('user','manager','branch_manager','floor_manager')
        AND (branch_id=$1 OR $1=ANY(branch_ids)) ${own} ORDER BY full_name, id`, params);
    return { customer, rows };
};

/** Who a follow-up can be handed over to (step 3 "Hand over to someone
 *  else"): active team members of the task's showroom, the current assignee
 *  left out. Only the assigned RSO or a manager may ask (403 otherwise). */
const handOverCandidates = async ({ user, taskId }) => {
    const task = await withContactColumns((contactColumns) => taskInScope(pool, user, taskId, false, contactColumns));
    if (!canHandOver(user, task)) fail(HAND_OVER_REFUSED, 403);
    const { rows } = await pool.query(`SELECT id, full_name, emp_code FROM hr.employees
        WHERE is_active=TRUE AND role IN ('user','manager','branch_manager','floor_manager')
          AND (branch_id=$1 OR $1=ANY(branch_ids)) AND ($2::int IS NULL OR id<>$2::int)
        ORDER BY full_name, id`, [task.branch_id, task.assigned_employee_id ?? null]);
    return { task: { id: task.id, branch_id: task.branch_id, branch_code: task.branch_code, assigned_employee_id: task.assigned_employee_id ?? null }, rows, purpose: 'hand_over' };
};

/** What a new follow-up for this customer can reference: current Kitty
 *  accounts, linked bills within the bill-list policy, and the next observed
 *  birthday and anniversary (India date). */
export const sourceOptions = async ({ user, customerId } = {}) => {
    const customer = await customerInScope(pool, user, customerId, { newWork: true });
    const { values, unavailable } = await settleParts({
        kitty_accounts: async () => (await pool.query(`SELECT k.source_record_key, k.scheme_group_id, k.scheme_account_no, k.scheme_type,
                to_char(k.enrollment_date,'YYYY-MM-DD') AS enrollment_date, k.pending_installments
            FROM kitty.scheme_customer_accounts k
            WHERE k._branch_id=$1 AND k.customer_id=$2 AND k.seen_now=TRUE
            ORDER BY k.enrollment_date DESC NULLS LAST, k.source_record_key LIMIT 15`, [customer.branch_id, customer.cust_id])).rows,
        billing: () => billPolicy(user, customer, PAGINATION_PAGE_SIZE),
    });
    const occasions = nextOccasions(customer);
    return {
        customer: { unique_customer_id: customer.unique_customer_id, name: customer.name },
        kitty_accounts: values.kitty_accounts,
        bills: values.billing?.bills ?? null,
        bills_reason: values.billing ? values.billing.bills_reason : 'unavailable',
        occasions,
        unavailable,
        timezone: BUSINESS_TIME_ZONE,
    };
};

export const customerLookup = async (input = {}) => {
    actor(input.user);
    return withContactColumns((contactColumns) => customerLookupWith(input, contactColumns));
};

/* A do-not-contact customer can still be chosen: an internal follow-up is
   allowed (C360-13), and the picker labels them so nobody plans a call. */
const customerLookupWith = async ({ user, q = '' } = {}, contactColumns = true) => {
    actor(user);
    const value = text(q, 100);
    const params = [`%${value.replace(/[\\%_]/g, '\\$&')}%`];
    const where = [];
    if (user.role === 'user') {
        const rso = rsoEmpNumber(user);
        if (rso === null) where.push('FALSE');
        else { params.push(rso, branchIdsOf(user)); where.push(`c.rso_emp_code=$2::int AND c.branch_id=ANY($3::int[]) AND ${ownsRsoCodeInShowroomSql(user,'c.branch_id')}`); }
    } else if (!['super_admin', 'admin'].includes(user.role)) {
        params.push(branchIdsOf(user)); where.push('c.branch_id=ANY($2::int[])');
    }
    /* OQ-05 masking: a viewer below manager finds a customer by the full
       10-digit mobile, never by a fragment that would reveal its digits. */
    let contact = 'c.mobile ILIKE $1';
    if (contactMasked(user)) {
        const digits = exactMobileSearch(value);
        if (digits) {
            params.push(digits);
            contact = exactMobileSql('c.mobile', `$${params.length}`);
        } else contact = 'FALSE';
    }
    where.unshift(`(c.name ILIKE $1 OR c.cust_id ILIKE $1 OR ${contact})`);
    /* The picker chooses a customer for new work: active showrooms only. */
    if (!where.includes('FALSE')) {
        params.push(await activeBranchIds(user));
        where.push(`c.branch_id=ANY($${params.length}::int[])`);
    }
    /* HISTORICAL (W2-10): b resolves the customer's showroom code label only. */
    const { rows } = await pool.query(`SELECT c.unique_customer_id, c.cust_id AS customer_code,
        c.name AS customer_name, b.code AS branch_code,
        ${contactRestrictionJsonSql('c', contactColumns)} AS contact_restriction FROM crm.customers c
        JOIN core.branches b ON b.id=c.branch_id WHERE ${where.join(' AND ')}
        ORDER BY c.name ASC NULLS LAST, c.unique_customer_id LIMIT 15`, params);
    return {
        rows: rows.map((row) => ({ ...row, contact_restriction: contactRestrictionOf(row.contact_restriction, { configured: contactColumns }) })),
    };
};

const requestMeta = (user, operation, payload) => {
    const who = actor(user);
    const key = text(payload.requestKey, 100, true);
    if (!/^[a-zA-Z0-9_-]{16,100}$/.test(key)) fail('A valid request identifier is required.');
    const stable = (value) => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object'
        ? Object.fromEntries(Object.keys(value).sort().filter((k) => k !== 'requestKey').map((k) => [k, stable(value[k])])) : value;
    const hash = createHash('sha256').update(JSON.stringify([who.type, who.id, operation, stable(payload)])).digest('hex');
    return { ...who, key, hash };
};
const transaction = async (work) => {
    const db = await pool.connect();
    try { await db.query('BEGIN'); const result = await work(db); await db.query('COMMIT'); return result; }
    catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
};
const replay = async (db, meta) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`crm-request:${meta.key}`]);
    const { rows } = await db.query('SELECT request_fingerprint, result FROM crm.customer_activity_events WHERE request_key=$1', [meta.key]);
    if (!rows[0]) return null;
    if (rows[0].request_fingerprint !== meta.hash) fail('This request identifier was already used for different data.', 409, { errorCode: 'request_key_reused' });
    return rows[0].result;
};
const EVENT_INSERT = `INSERT INTO crm.customer_activity_events
        (customer_id,task_id,call_id,event_type,actor_type,actor_id,actor_name,reason,before_state,after_state,request_key,request_fingerprint,result)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`;
const eventParams = (meta, type, task, before, reason, callId, result) => [task.customer_id, task.id, callId, type, meta.type, meta.id, meta.name,
    reason || null, before ? JSON.stringify(before) : null, JSON.stringify(snapshot(task)), meta.key, meta.hash, JSON.stringify(result)];
const audit = async (db, meta, type, task, before, reason, callId = null, extra = null) => {
    const result = { task: snapshot(task), callId, ...(extra || {}) };
    await db.query(EVENT_INSERT, eventParams(meta, type, task, before, reason, callId, result));
    return result;
};
/* The take-over is its own audit row in the same transaction, before the
   action it enabled. Its key extends the request key with ':takeover'; human
   keys never contain ':' and system keys start with 'system:', so it collides
   with neither, and a replay still finds the action's own row. */
const auditTakeover = (db, meta, task, before) => audit(db, { ...meta, key: `${meta.key}:takeover` }, 'task_claim_takeover', task, before,
    `Took over from ${before.claimed_by_name || 'another team member'}, claimed at ${before.claimed_at instanceof Date ? before.claimed_at.toISOString() : before.claimed_at}.`);

/* A do-not-contact change (OQ-06) is audited on the follow-up where it was
   made, in the same transaction as the change. before_state and after_state
   hold the customer's contact restriction, not a task snapshot, so the MIS
   never reads this row as a task change. A change recorded with a call uses
   the call's request key plus ':contact' (human keys never contain ':'), so a
   replay of the call still finds the call's own row. */
const auditContact = async (db, meta, task, change, { callId = null, key = meta.key } = {}) => {
    const type = isContactRestricted(change.after.restriction) ? 'contact_restriction_set' : 'contact_restriction_cleared';
    const result = { task: snapshot(task), callId, contact: change.after };
    await db.query(EVENT_INSERT, [task.customer_id, task.id, callId, type, meta.type, meta.id, meta.name, change.after.reason,
        JSON.stringify(change.before), JSON.stringify(change.after), key, meta.hash, JSON.stringify(result)]);
    return result;
};

const SYSTEM_JOB = /^[a-z][a-z0-9_.-]{2,63}$/;
const SYSTEM_EVENT = /^[a-z][a-z0-9_]{2,63}$/;
const SYSTEM_KEY = /^[A-Za-z0-9_.:/-]{1,200}$/;

/* Audit an event written by a scheduled generator or reconciler (no session).
   The row is actor_type 'system' with no account id, and actor_name is the job
   (`source`). request_key is deterministic: system:<job>:<type>:<key>, where
   `key` is the job's own identity for the source event (for example a bill
   key). A rerun of the same job for the same event therefore replays instead
   of appending a duplicate; reusing the key for a different task or reason is
   refused with 409. Human request keys never contain ':' (requestMeta), so the
   two namespaces cannot collide. Pass the caller's transaction client as `db`
   so the audit commits or rolls back with the task change it describes. */
export const systemAudit = async (db, { key, type, task, before = null, reason = null, source } = {}) => {
    const job = String(source ?? '').trim();
    if (!SYSTEM_JOB.test(job)) fail('A system audit needs the lowercase name of the job that wrote it.', 500);
    if (!SYSTEM_EVENT.test(String(type ?? ''))) fail('A system audit needs a lowercase event type.', 500);
    const eventKey = String(key ?? '').trim();
    if (!SYSTEM_KEY.test(eventKey)) fail('A system audit needs a deterministic source key of up to 200 safe characters.', 500);
    if (!task || typeof task !== 'object') fail('A system audit needs the follow-up it describes.', 500);
    const taskId = integer(task.id, 'Task');
    integer(task.customer_id, 'Customer');
    const note = reason == null ? null : (text(reason, 2000) || null);
    const meta = {
        type: 'system', id: null, name: job,
        key: `system:${job}:${type}:${eventKey}`,
        hash: createHash('sha256').update(JSON.stringify(['system', job, type, eventKey, taskId, note])).digest('hex'),
    };
    const result = { task: snapshot(task), callId: null };
    const inserted = await db.query(`${EVENT_INSERT} ON CONFLICT (request_key) DO NOTHING RETURNING id`,
        eventParams(meta, type, task, before ? snapshot(before) : null, note, null, result));
    if (inserted.rows.length) return { ...result, requestKey: meta.key, replayed: false };
    const { rows } = await db.query('SELECT request_fingerprint, result FROM crm.customer_activity_events WHERE request_key=$1', [meta.key]);
    if (!rows[0] || rows[0].request_fingerprint !== meta.hash) fail('This system event key was already used for a different follow-up event.', 409);
    return { ...rows[0].result, requestKey: meta.key, replayed: true };
};

/* ─── Call dispositions (OQ-15, batch 6) ───────────────────────────────── */

/* The admin additions are one crm.system_flags row (DISPOSITIONS_FLAG) whose
   note is JSON: { version, extensions: [{ value, label, active, workflows }],
   updated_at, updated_by, reason, last_request, history }. An addition is
   never removed once saved, because calls may carry its code: it is retired
   (active false) and keeps its label for history. `workflows` null means
   every workflow. The standard codes cannot be redefined. */
const cleanExtension = (item) => {
    if (!item || typeof item !== 'object') return null;
    const value = String(item.value ?? '').trim();
    const label = String(item.label ?? '').trim();
    if (!DISPOSITION_CODE_RE.test(value) || STANDARD_DISPOSITION_CODES.has(value)) return null;
    if (!label || label.length > DISPOSITION_LABEL_MAX) return null;
    const workflows = Array.isArray(item.workflows) && item.workflows.length
        ? [...new Set(item.workflows.map((flow) => String(flow).trim()))] : null;
    if (workflows && (workflows.length > 20 || workflows.some((flow) => !WORKFLOW_RE.test(flow)))) return null;
    return { value, label, active: item.active !== false, workflows };
};

const parseDispositionConfig = (note) => {
    let stored;
    try { stored = JSON.parse(String(note ?? '')); } catch { return null; }
    if (!stored || typeof stored !== 'object' || !Number.isSafeInteger(stored.version) || stored.version < 1
        || !Array.isArray(stored.extensions)) return null;
    const extensions = stored.extensions.map(cleanExtension);
    if (extensions.some((item) => item === null) || new Set(extensions.map((item) => item.value)).size !== extensions.length) return null;
    return {
        version: stored.version,
        extensions,
        updated_at: stored.updated_at ?? null,
        updated_by_name: stored.updated_by?.name ?? null,
        last_request: stored.last_request ?? null,
        history: Array.isArray(stored.history) ? stored.history : [],
    };
};

const MISSING_RELATION = '42P01';
const configSummary = (config, source) => ({
    version: config?.version ?? 0,
    extensions: config?.extensions ?? [],
    updated_at: config?.updated_at ?? null,
    updated_by_name: config?.updated_by_name ?? null,
    source,
});

/**
 * The disposition configuration. source: 'standard' (no additions saved, or
 * crm.system_flags absent), 'configured', or 'invalid' (the stored row cannot
 * be read: only the standard list applies, and the failure is logged).
 */
export const readCallDispositions = async (db = pool) => {
    let rows;
    try {
        ({ rows } = await db.query('SELECT note FROM crm.system_flags WHERE flag=$1', [DISPOSITIONS_FLAG]));
    } catch (error) {
        if (error?.code === MISSING_RELATION) return configSummary(null, 'standard');
        throw error;
    }
    if (!rows[0]) return configSummary(null, 'standard');
    const config = parseDispositionConfig(rows[0].note);
    if (!config) {
        console.error('Call disposition list could not be read; only the standard list applies.', { flag: DISPOSITIONS_FLAG });
        return configSummary(null, 'invalid');
    }
    return configSummary(config, 'configured');
};

/* Screens read the list without failing the page: a read failure offers the
   standard list and says so (dispositions_source 'unavailable'). A save
   still validates against the stored list. */
const dispositionsForScreen = async () => {
    try {
        return await readCallDispositions();
    } catch (error) {
        console.error('Call disposition list could not load.', { code: error?.code || 'internal' });
        return configSummary(null, 'unavailable');
    }
};

/* A code outside the standard list is checked against the stored additions,
   read before the call's transaction opens. */
const dispositionConfigFor = async (value) => {
    const code = present(value) ? String(value).trim() : '';
    return code && !STANDARD_DISPOSITION_CODES.has(code) ? readCallDispositions() : null;
};

/** Validate a disposition for a call of `workflow` with call result
 *  `reached` (false: the call did not reach the customer). */
export const parseDisposition = (workflow, value, { reached, config = null } = {}) => {
    if (!present(value)) return null;
    const code = String(value).trim();
    if (!dispositionsFor(workflow, config).some((item) => item.value === code)) fail('Choose a disposition from the list.', 400, { field: 'disposition' });
    if (!reached) fail('A disposition needs a call that reached the customer.', 400, { field: 'disposition' });
    return code;
};

/**
 * Admin: replace the list of added dispositions (super_admin and admin
 * only). `extensions` is the whole list of additions; every code saved
 * before must still be in it (retire one with active: false). The standard
 * codes cannot be redefined. `expectedVersion` is the version the admin
 * edited (0 before the first save): another admin's save in between is a 409.
 * `requestKey` makes a retry replay the stored result. `reason` is required
 * and kept, with who and when, in the row's change history.
 */
export const saveCallDispositions = async ({ user, extensions, reason, requestKey, expectedVersion } = {}) => {
    const who = actor(user);
    if (!DISPOSITION_ADMINS.has(user.role)) fail('Only an admin can change the call disposition list.', 403);
    const key = text(requestKey, 100, true);
    if (!/^[a-zA-Z0-9_-]{16,100}$/.test(key)) fail('A valid request identifier is required.', 400, { field: 'requestKey' });
    const note = text(reason, 500, true);
    if (!Array.isArray(extensions)) fail('Send the full list of added dispositions.', 400, { field: 'extensions' });
    if (extensions.length > MAX_DISPOSITION_EXTENSIONS) fail(`Add up to ${MAX_DISPOSITION_EXTENSIONS} dispositions.`, 400, { field: 'extensions' });
    const next = extensions.map((item, index) => {
        const clean = cleanExtension(item);
        if (!clean) {
            fail(`Disposition ${index + 1} needs a new lowercase code (letters, digits, _), a label of 1 to ${DISPOSITION_LABEL_MAX} characters and valid workflows.`,
                400, { field: 'extensions', details: { index } });
        }
        return clean;
    });
    if (new Set(next.map((item) => item.value)).size !== next.length) fail('Each disposition code can appear once.', 400, { field: 'extensions' });
    const expected = Number(expectedVersion);
    if (!present(expectedVersion) || !Number.isSafeInteger(expected) || expected < 0) {
        fail('Send the version of the list you edited.', 400, { field: 'expectedVersion' });
    }
    const hash = createHash('sha256').update(JSON.stringify([who.type, who.id, 'dispositions', next, note, expected])).digest('hex');
    return transaction(async (db) => {
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`crm-dispositions:${DISPOSITIONS_FLAG}`]);
        const { rows } = await db.query('SELECT note FROM crm.system_flags WHERE flag=$1 FOR UPDATE', [DISPOSITIONS_FLAG]);
        const current = rows[0] ? parseDispositionConfig(rows[0].note) : null;
        if (rows[0] && !current) fail('The stored disposition list cannot be read. Ask a developer to repair it before saving.', 409, { errorCode: 'dispositions_unreadable' });
        if (current?.last_request?.key === key) {
            if (current.last_request.fingerprint !== hash) fail('This request identifier was already used for a different list.', 409, { errorCode: 'request_key_reused' });
            return { ...configSummary(current, 'configured'), dispositions: dispositionLabels(current), replayed: true };
        }
        if ((current?.version ?? 0) !== expected) {
            fail('Another admin changed the disposition list. Reload it before saving again.', 409, { errorCode: 'stale_version' });
        }
        const dropped = (current?.extensions || []).filter((saved) => !next.some((item) => item.value === saved.value));
        if (dropped.length) {
            fail('A saved disposition cannot be removed because calls may carry it. Retire it instead.', 400,
                { field: 'extensions', details: { missing: dropped.map((item) => item.value) } });
        }
        const at = new Date().toISOString();
        const version = expected + 1;
        const stored = {
            version, extensions: next, updated_at: at, updated_by: { type: who.type, id: who.id, name: who.name }, reason: note,
            last_request: { key, fingerprint: hash },
            history: [...(current?.history || []), {
                version, at, by: { type: who.type, id: who.id, name: who.name }, reason: note,
                codes: next.map(({ value, active }) => ({ value, active })),
            }].slice(-100),
        };
        await db.query(`INSERT INTO crm.system_flags (flag, note) VALUES ($1, $2)
            ON CONFLICT (flag) DO UPDATE SET note = EXCLUDED.note, applied_at = NOW()`, [DISPOSITIONS_FLAG, JSON.stringify(stored)]);
        const saved = parseDispositionConfig(JSON.stringify(stored));
        return { ...configSummary(saved, 'configured'), dispositions: dispositionLabels(saved), replayed: false };
    });
};

/* The contact audit (auditContact) for a do-not-contact answer recorded on
   the Celebrations register, which writes the occasion task's call in its
   own statement (celebrations.service.js). `meta` is { type, id, name, key,
   hash } of the person; `task` the occasion task row. */
export const auditOccasionContact = (db, meta, task, change, { callId = null } = {}) => auditContact(db, meta, task, change,
    { callId, key: `${meta.key}:contact` });

/* A customer may already have open follow-ups: a second one needs an explicit
   confirmOverlap (part of the request fingerprint), otherwise 409 lists the
   open tasks. A per-customer advisory lock makes two concurrent creates see
   each other. The overlap list carries no reasons: another agent's notes stay
   in that agent's task. */
export const createTask = async ({ user, ...payload } = {}) => {
    const meta = requestMeta(user, 'create', payload);
    return transaction(async (db) => {
        const customer = await customerInScope(db, user, payload.customerId, { newWork: true });
        const duplicate = await replay(db, meta);
        if (duplicate) return duplicate;
        const due = parseDueAt(payload.dueAt);
        const reason = text(payload.reason, 500, true);
        const source = await taskSource(db, user, customer, payload);
        const assigned = await validateAssignee(db, user, user.role === 'user' ? meta.id : payload.assigneeId, customer.branch_id);
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`crm-customer-tasks:${customer.id}`]);
        const { rows: overlapping } = await db.query(`SELECT t.id, t.workflow, t.task_state, t.due_at, t.source_type,
                t.assigned_employee_id, e.full_name AS assignee_name
            FROM crm.customer_tasks t LEFT JOIN hr.employees e ON e.id=t.assigned_employee_id
            WHERE t.customer_id=$1 AND ${ACTIVE_SQL} AND ${OPERATIONAL_SQL('t')} ORDER BY t.due_at, t.id`, [customer.id]);
        if (overlapping.length && payload.confirmOverlap !== true) {
            fail(`This customer already has ${overlapping.length === 1 ? 'an open follow-up' : `${overlapping.length} open follow-ups`}. Review ${overlapping.length === 1 ? 'it' : 'them'}, or confirm to create another.`,
                409, { errorCode: 'overlapping_tasks', details: { overlapping } });
        }
        const { rows } = await db.query(`INSERT INTO crm.customer_tasks
            (customer_id,reason,assigned_employee_id,task_state,due_at,source_type,source_ref)
            VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [customer.id, reason, assigned, assigned ? 'assigned' : 'open', due, source.type, source.ref]);
        return audit(db, meta, 'task_created', rows[0], null, reason);
    });
};

export const updateTask = async ({ user, taskId, ...payload } = {}, { missedRsoAssignment = false } = {}) => {
    const meta = requestMeta(user, 'update', { taskId, ...payload });
    return withContactColumns((contactColumns) => transaction(async (db) => {
        const task = await taskInScope(db, user, taskId, true, contactColumns);
        const duplicate = await replay(db, meta);
        if (duplicate) return duplicate;
        if (Number(payload.version) !== task.version) fail('This follow-up changed. Refresh it before saving again.', 409, { errorCode: 'stale_version' });
        const action = payload.action;
        const reason = text(payload.reason, 2000, true);
        if (missedRsoAssignment) {
            // This manager shortcut may move only overdue, contactable work to an RSO
            // in the same operating showroom. Check after locking and version/replay.
            if (action !== 'assign' || istDay(task.due_at) >= istDay() || FINAL.has(task.task_state)) {
                fail('This call is no longer overdue. Refresh the manager view.', 409);
            }
            const target = integer(payload.assigneeId, 'Assignee');
            const { rowCount } = await db.query(`SELECT e.id FROM hr.employees e
                JOIN core.v_active_branches b ON b.id=$2 AND b.is_active
                JOIN crm.customers c ON c.id=$3 AND c.branch_id=b.id
                WHERE e.id=$1 AND e.is_active AND e.role='user'
                  AND (e.branch_id=b.id OR b.id=ANY(e.branch_ids))
                  AND b.active_since <= ($4::timestamptz AT TIME ZONE 'Asia/Kolkata')::date
                  AND NOT ${contactRestrictedSql('c')} FOR SHARE OF e,c`,
            [target, task.branch_id, task.customer_id, task.due_at]);
            if (!rowCount || target === Number(task.assigned_employee_id)) fail('Choose a different active RSO for this showroom.', 409);
        }
        /* Do not contact is the customer's state, not the task's: it is
           recorded on any follow-up of the customer, open or closed, without
           moving the task, its version or its claim (OQ-06). */
        if (Object.hasOwn(CONTACT_ACTIONS, action)) {
            if (!contactColumns) throw contactNotConfiguredError();
            const change = await changeContactRestrictionTx(db, {
                customerId: task.customer_id, next: CONTACT_ACTIONS[action], reason, source: 'follow_up_action', user,
                audit: (applied) => auditContact(db, meta, task, applied),
            });
            return change.audit;
        }
        /* An occasion task follows its celebration (W11-02): only a note, or
           the contact action above, may be added from here. It is always
           'completed' (the day's history, not open work), so its note skips
           the closed-task refusal below; reopening it is refused here. */
        const occasion = task.workflow === OCCASION_WORKFLOW;
        if (occasion && action !== 'note') throw occasionTaskError();
        const before = snapshot(task);
        let state = task.task_state;
        let due = task.due_at;
        let assigned = task.assigned_employee_id;
        let claim = CLAIM.keep(task);
        let tookOver = false;
        if (action === 'reopen') {
            if (!MANAGERS.has(user.role) || !FINAL.has(state)) fail('Only a manager can reopen a completed or cancelled follow-up.', 403);
            state = assigned ? 'assigned' : 'open'; due = parseDueAt(payload.dueAt); claim = CLAIM.clear();
        } else {
            if (FINAL.has(state) && !occasion) fail('This follow-up is closed. A manager must reopen it before further changes.', 409, { errorCode: 'task_closed' });
            /* Claim rule (CRM-18): a live claim ends only with its holder, by
               expiry, or by an audited manager take-over. Every action that
               moves or ends someone else's claim (start, reschedule, complete,
               cancel, assign; a call in recordCall) checks it. A note changes
               neither the task state nor the claim, so it is not guarded.
               One exception (owner decision U078): assigning the task to the
               employee who holds its live claim moves no one's claim, so it
               goes through quietly: no 409, no take-over audit, the claim and
               its time are kept, and an in-progress task stays in progress. */
            if (action === 'complete') {
                tookOver = claimTakeover(user, meta, task, payload.takeOver);
                state = 'completed'; claim = CLAIM.clear();
            } else if (action === 'cancel') {
                if (!MANAGERS.has(user.role)) fail('Only a manager can cancel follow-ups.', 403);
                tookOver = claimTakeover(user, meta, task, payload.takeOver);
                state = 'cancelled'; claim = CLAIM.clear();
            } else if (action === 'start') {
                tookOver = claimTakeover(user, meta, task, payload.takeOver);
                if (!assigned && meta.type === 'employee') assigned = await validateAssignee(db, user, meta.id, task.branch_id);
                state = 'in_progress'; claim = CLAIM.set(meta);
            } else if (action === 'reschedule') {
                due = parseDueAt(payload.dueAt);
                tookOver = claimTakeover(user, meta, task, payload.takeOver);
                state = 'snoozed'; claim = CLAIM.clear();
            } else if (action === 'assign') {
                if (!MANAGERS.has(user.role)) fail('Only a manager can reassign follow-ups.', 403);
                assigned = await validateAssignee(db, user, payload.assigneeId, task.branch_id);
                /* The claim holder is compared exactly as it is stored:
                   account type 'employee' and the numeric employee id. */
                const keepsClaim = Boolean(task.claim_active) && task.claimed_by_type === 'employee'
                    && assigned !== null && Number(task.claimed_by_id) === Number(assigned);
                if (keepsClaim) {
                    /* U078: the claim holder is already working on it, even
                       when the previous assignee was someone else. */
                    state = task.task_state === 'in_progress' ? 'in_progress'
                        : reassignedState(task.task_state, task.assigned_employee_id, assigned);
                    claim = CLAIM.keep(task);
                } else {
                    tookOver = claimTakeover(user, meta, task, payload.takeOver);
                    state = reassignedState(task.task_state, task.assigned_employee_id, assigned);
                    /* A new owner starts unclaimed (W2-07 note on CRM-18). */
                    claim = CLAIM.clear();
                }
            } else if (action !== 'note') fail('Choose a supported follow-up action.');
        }
        const { rows } = await db.query(TASK_UPDATE, updateParams(task, state, due, assigned, claim));
        if (tookOver) await auditTakeover(db, meta, rows[0], before);
        return audit(db, meta, `task_${action}`, rows[0], before, reason);
    }));
};

/* Celebration calls are logged on the Celebrations register, which keeps the
   register status and the call history together (W11-02). */
const occasionTaskError = () => Object.assign(
    new Error('Celebration calls are logged on the Celebrations register, which keeps its status and this history together. Open Celebrations to log a call.'),
    { status: 409, errorCode: 'occasion_task' },
);
/* The step-3 choices that schedule a callback: the same task snoozed (older
   screens), or this task completed with a new linked callback task. */
const CALLBACK_STATES = new Set(['snoozed', 'completed_callback']);
const parseNextAction = (value, state) => {
    if (!present(value)) return null;
    const action = String(value).trim();
    if (!NEXT_ACTIONS.includes(action)) fail('Choose a supported next action.', 400, { field: 'nextAction' });
    if (action === 'callback' && !CALLBACK_STATES.has(state)) fail('A callback needs a callback date and time.', 400, { field: 'nextAction' });
    if (action === 'no_further_action' && CALLBACK_STATES.has(state)) fail('No further action cannot schedule a callback.', 400, { field: 'nextAction' });
    return action;
};

/* The linked callback task of "Complete and schedule a callback": same
   customer, same source reference, due at the chosen time, for the same
   assignee while they are still an active team member of the showroom
   (otherwise open for the showroom). Its source_event_key names the task
   and the version it completed, so a replay or a race cannot create two.
   Returns the new task row. */
const createCallbackTask = async (db, { branchId, completed, dueAt, remark }) => {
    const { rows: keep } = completed.assigned_employee_id === null || completed.assigned_employee_id === undefined
        ? { rows: [] }
        : await db.query(`SELECT id FROM hr.employees WHERE id=$1 AND is_active=TRUE
            AND role IN ('user','manager','branch_manager','floor_manager')
            AND ($2=branch_id OR $2=ANY(branch_ids))`, [completed.assigned_employee_id, branchId]);
    const assigned = keep[0] ? Number(keep[0].id) : null;
    const reason = `Callback from follow-up ${completed.id}${remark ? `: ${remark}` : ''}`.slice(0, 500);
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`crm-customer-tasks:${completed.customer_id}`]);
    const { rows } = await db.query(`INSERT INTO crm.customer_tasks
        (customer_id,workflow,source_event_key,reason,assigned_employee_id,task_state,due_at,source_type,source_ref)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (workflow, source_event_key) DO NOTHING RETURNING *`,
    [completed.customer_id, CALLBACK_WORKFLOW, callbackEventKey(completed.id, completed.version), reason, assigned,
        assigned ? 'assigned' : 'open', dueAt, completed.source_type || 'manual', completed.source_type === 'manual' ? null : (completed.source_ref ?? null)]);
    if (!rows[0]) fail('A callback task was already created for this follow-up. Refresh it before saving again.', 409, { errorCode: 'stale_version' });
    return rows[0];
};
/* The link from the completed task to its callback, as an event on the
   completed task: after_state is the new callback task's snapshot. */
const auditCallbackLink = (db, meta, completed, callbackTask) => {
    const key = `${meta.key}:callback_link`;
    const result = { task: snapshot(completed), callId: null, callbackTaskId: callbackTask.id };
    return db.query(EVENT_INSERT, [completed.customer_id, completed.id, null, 'callback_task_created', meta.type, meta.id, meta.name,
        callbackTask.reason, null, JSON.stringify(snapshot(callbackTask)), key, meta.hash, JSON.stringify(result)]);
};

/* Owner decision OQ-06 on a logged call:
   - An outbound call to a customer marked do_not_call or do_not_contact is
     refused with 409 before anything is written. An inbound call (the
     customer rang in) is still logged.
   - The answer 'do_not_contact' needs a remark (the mandatory reason), cannot
     schedule a callback, and marks the customer do not contact in the same
     transaction, audited on this follow-up. */
export const recordCall = async ({ user, taskId, ...payload } = {}) => {
    const meta = requestMeta(user, 'call', { taskId, ...payload });
    const dispositionConfig = await dispositionConfigFor(payload.disposition);
    return withContactColumns((contactColumns) => transaction(async (db) => {
        // Lock the customer as well as the task before deciding contactability.
        // Another staff member can opt out on a different task for the same customer.
        const task = await taskInScope(db, user, taskId, true, contactColumns, true);
        const duplicate = await replay(db, meta);
        if (duplicate) return duplicate;
        if (Number(payload.version) !== task.version) fail('This follow-up changed. Refresh it before saving again.', 409, { errorCode: 'stale_version' });
        if (task.workflow === OCCASION_WORKFLOW) throw occasionTaskError();
        if (FINAL.has(task.task_state)) fail('This follow-up is closed. Reopen it before logging a new attempt.', 409, { errorCode: 'task_closed' });
        if (!OUTCOMES.has(payload.outcome)) fail('Choose a supported call outcome.', 400, { field: 'outcome' });
        if (payload.technicalState || payload.durationSeconds != null || payload.providerCallId) fail('Manual calls cannot include provider connection evidence.');
        const remark = text(payload.remark, 2000);
        const direction = payload.direction || 'outbound';
        if (!['outbound', 'inbound'].includes(direction)) fail('Choose inbound or outbound.', 400, { field: 'direction' });
        const choice = payload.nextState || 'in_progress';
        if (!CALL_NEXT_STATES.includes(choice)) fail('Choose a supported next task state.', 400, { field: 'nextState' });
        /* The task's own state after the call: a callback task closes this
           one; a hand-over first records the call as the caller's work. */
        const state = { completed_callback: 'completed', handed_over: 'in_progress' }[choice] || choice;
        const attemptedAt = parseAttemptedAt(payload.attemptedAt);
        const disposition = parseDisposition(task.workflow, payload.disposition, { reached: !UNREACHED.has(payload.outcome), config: dispositionConfig });
        /* Owner decision OQ-06: anyone may record do-not-contact on a call, with a reason. */
        if (disposition === 'do_not_contact' && !remark) fail('Enter why the customer asked not to be contacted.', 400, { field: 'remark' });
        if (disposition === 'do_not_contact' && CALLBACK_STATES.has(choice)) fail('A customer who asked not to be contacted cannot get a callback.', 400, { field: 'nextState' });
        const nextAction = parseNextAction(payload.nextAction, choice);
        const due = state === 'snoozed' ? parseDueAt(payload.dueAt) : task.due_at;
        const callbackDue = choice === 'completed_callback' ? parseDueAt(payload.dueAt) : null;
        const handOver = choice === 'handed_over' ? await validateHandOver(db, user, task, payload.handOverTo) : null;
        const handOverReason = handOver ? text(payload.handOverReason, 500) : '';
        if (handOver && !handOverReason) fail('Enter why you are handing this follow-up over.', 400, { field: 'handOverReason' });
        const customer = customerKeyOf(task);
        const linkedBillId = present(payload.linkedBillId) ? await assertBillOf(db, user, customer, payload.linkedBillId, 'linkedBillId') : null;
        const linkedKitty = present(payload.linkedKittyAccountKey)
            ? await assertKittyOf(db, customer, payload.linkedKittyAccountKey, 'linkedKittyAccountKey') : null;
        const contact = contactRestrictionOf(task.contact_restriction, { configured: contactColumns });
        if (direction === 'outbound' && contact.restricted) throw contactRestrictedError(contact.restriction);
        const recordsOptOut = disposition === 'do_not_contact' && contact.restriction !== 'do_not_contact';
        if (recordsOptOut && !contactColumns) throw contactNotConfiguredError();
        const tookOver = claimTakeover(user, meta, task, payload.takeOver);
        const before = snapshot(task);
        const { rows: calls } = await db.query(`INSERT INTO crm.customer_calls
            (task_id,customer_id,direction,business_outcome,remark,actor_type,actor_id,actor_name,
             attempt_at,disposition,next_action,linked_bill_id,linked_kitty_account_key)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,COALESCE($9::timestamptz,NOW()),$10,$11,$12,$13) RETURNING id`,
        [task.id, task.customer_id, direction, payload.outcome, remark || null, meta.type, meta.id, meta.name,
            attemptedAt, disposition, nextAction, linkedBillId, linkedKitty]).catch((error) => {
            /* The database CHECK uses its own clock. If the app server's clock
               runs ahead of it, a time that passed parseAttemptedAt can still
               fall outside the window: that is the caller's field, not a 500. */
            if (error?.code === '23514' && error?.constraint === 'customer_calls_manual_attempt_window') {
                fail(`The call time is outside the last ${ATTEMPT_BACKDATE_HOURS} hours on the server clock. Check the time, or leave it blank if you called just now.`, 400, { field: 'attemptedAt' });
            }
            throw error;
        });
        /* The caller now holds the claim, unless the call closed the task. */
        const { rows } = await db.query(TASK_UPDATE, updateParams(task, state, due, task.assigned_employee_id,
            state === 'completed' ? CLAIM.clear() : CLAIM.set(meta)));
        const afterCall = rows[0];
        const callback = callbackDue ? await createCallbackTask(db, { branchId: task.branch_id, completed: afterCall, dueAt: callbackDue, remark }) : null;
        if (tookOver) await auditTakeover(db, meta, afterCall, before);
        /* The call's own event keeps the request key, so a replay returns
           this result, the callback task or hand-over included. Keys of the
           events below extend it with ':' (human keys never contain one). */
        const logged = await audit(db, meta, 'manual_call_logged', afterCall, before, remark, calls[0].id, {
            ...(callback ? { callbackTaskId: callback.id } : {}),
            ...(handOver ? { handedOverTo: { id: handOver.id, name: handOver.name } } : {}),
        });
        let current = afterCall;
        if (callback) {
            await auditCallbackLink(db, meta, afterCall, callback);
            await audit(db, { ...meta, key: `${meta.key}:callback` }, 'task_created', callback, null, callback.reason);
        }
        if (handOver) {
            /* Only the task moves: crm.customers (and its RSO, which feeds
               incentives) is never written here. The new owner has not
               started it, so it is 'assigned' and unclaimed. */
            const { rows: moved } = await db.query(TASK_UPDATE, updateParams(afterCall,
                reassignedState(afterCall.task_state, afterCall.assigned_employee_id, handOver.id), afterCall.due_at, handOver.id, CLAIM.clear()));
            await audit(db, { ...meta, key: `${meta.key}:handover` }, 'task_hand_over', moved[0], snapshot(afterCall), handOverReason);
            current = moved[0];
        }
        if (recordsOptOut) {
            await changeContactRestrictionTx(db, {
                customerId: task.customer_id, next: 'do_not_contact', reason: remark, source: 'call_disposition', user, skipUnchanged: true,
                audit: (applied) => auditContact(db, meta, current, applied, { callId: calls[0].id, key: `${meta.key}:contact` }),
            });
        }
        return logged;
    }));
};

/* ─── Work queue (CRM-07) ──────────────────────────────────────────────── */

/* Occasions observed today (crm.occurrence_on) that nobody has wished yet:
   no crm.celebrations row, or one still pending or unanswered. Wrong number,
   wrong date and skip are settled outcomes and leave the queue. The scope is
   the Celebrations register's own (celebrations.service.js scopeFor): admins
   all customers, managers their showrooms, an RSO customers whose
   rso_emp_code is their canonical RSO number (no digits: nobody). */
const occasionArm = (user, dayRef, startIndex, contactColumns, events) => {
    const occ = celebrationScopeFor(user, startIndex, { ownerJoined: true });
    const titles = events ? "(SELECT string_agg(guest->>'title', ' and ' ORDER BY guest->>'title', guest->>'id') FROM jsonb_array_elements(ce.manager_events) AS guest)" : 'NULL::text';
    const observed = (column) => `COALESCE(crm.occurrence_on(COALESCE(c.corrected_${column}, c.${column}), EXTRACT(YEAR FROM ${dayRef}::date)::int) = ${dayRef}::date, FALSE)`;
    return {
        params: occ.params,
        sql: `SELECT 'occasion'::text AS source, (c.branch_id::text || '/' || c.cust_id) AS source_id,
                c.unique_customer_id, c.name AS customer_name, c.cust_id AS customer_code, c.branch_id, b.code AS branch_code,
                to_char(${dayRef}::date, 'YYYY-MM-DD') AS due_date, NULL::timestamptz AS due_at,
                COALESCE(ce.call_status, 'pending') AS state,
                concat_ws(' and ', CASE WHEN ${observed('birthday')} THEN 'Birthday' END,
                    CASE WHEN ${observed('anniversary')} THEN 'Anniversary' END, ${titles}) AS detail,
                'celebration'::text AS kind, occasion_owner.full_name AS owner_name,
                ${contactRestrictedSql('c', contactColumns)} AS contact_restricted
            FROM crm.customers c
            JOIN core.v_active_branches b ON b.id=c.branch_id AND b.is_active
            LEFT JOIN crm.celebrations ce ON ce.branch_id=c.branch_id AND ce.cust_id=c.cust_id AND ce.celebration_date=${dayRef}::date
            ${occasionOwnerJoin()}
           WHERE (${observed('birthday')} OR ${observed('anniversary')}${events ? ' OR jsonb_array_length(ce.manager_events) > 0' : ''})
             AND COALESCE(ce.call_status, 'pending') IN ('pending','no_answer') ${occ.sql}`,
    };
};

/* $1 is the India business date and $2 the first day of its month (the
   current scheme register). Each arm binds its own scope after them. Every
   arm carries contact_restricted, the customer's do-not-contact state: the
   queue skips those rows and counts them (OQ-06, "skip and show why"). */
const buildWorkQueue = (user, view, today, contactColumns, events) => {
    const values = [today, `${today.slice(0, 7)}-01`];
    const taskScope = scope(user, values.length + 1);
    values.push(...taskScope.params);
    const due = view === 'today'
        ? `t.due_at >= ${istStartOf('$1')} AND t.due_at < ${istEndOf('$1')}`
        : `t.due_at < ${istStartOf('$1')}`;
    const arms = [`SELECT 'task'::text AS source, t.id::text AS source_id, c.unique_customer_id, c.name AS customer_name,
            c.cust_id AS customer_code, c.branch_id, b.code AS branch_code,
            to_char(t.due_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS due_date, t.due_at,
            t.task_state AS state, t.reason AS detail, t.workflow AS kind, e.full_name AS owner_name,
            ${contactRestrictedSql('c', contactColumns)} AS contact_restricted,
            CASE WHEN t.workflow='callback' AND t.source_type='occasion' AND t.source_event_key LIKE 'missed-occasion:%'
                 THEN t.source_ref END AS reassigned_occasion_date
        ${taskJoins}
        WHERE ${ACTIVE_SQL} AND ${OPERATIONAL_SQL('t')} AND ${due} AND ${taskScope.sql}`];
    const scheme = schemeCallbackQueueArm({ user, view, dayRef: '$1', cycleRef: '$2', startIndex: values.length + 1, contactColumns });
    values.push(...scheme.params);
    arms.push(`SELECT s.*, NULL::text AS reassigned_occasion_date FROM (${scheme.sql}) s`);
    if (view === 'today') {
        const occasions = occasionArm(user, '$1', values.length + 1, contactColumns, events);
        values.push(...occasions.params);
        arms.push(`SELECT o.*, NULL::text AS reassigned_occasion_date FROM (${occasions.sql}) o`);
    }
    return { sql: arms.map((arm) => `(${arm})`).join('\n        UNION ALL\n        '), values };
};

const deepLink = (row) => {
    if (row.source === 'task') return { path: '/crm/follow-ups', state: { taskId: row.source_id, customerId: row.unique_customer_id } };
    if (row.source === 'scheme_callback') return { path: '/crm/scheme-calling', state: { customerFocus: { customerId: row.customer_code, branchId: row.branch_id } } };
    return { path: '/crm/celebrations', state: { celebrationFocus: { branchId: row.branch_id, customerId: row.customer_code, date: row.due_date } } };
};

/**
 * Read-only work queue, fixed 15 per page. view 'today': follow-ups due today,
 * scheme callbacks promised for today and today's unwished occasions. view
 * 'overdue': follow-ups due before today and callbacks promised for an earlier
 * day. Every arm applies its own source's scope; no state is copied between
 * systems, and each row deep-links to the page that works it. Items of a
 * customer marked do not contact are skipped and counted in
 * skipped.contact_restricted, so the page can say why they are missing.
 * `now` (tests only) fixes the India business date.
 */
export const workQueue = async (input = {}, options = {}) => {
    actor(input.user);
    return withManagerEvents((events) => withContactColumns((contactColumns) => workQueueWith(input, options, contactColumns, events)));
};

// Tomorrow is an IST calendar date. Purchases used to decide the showroom's
// top decile stop at today's date, even when future-dated bills already exist.
export const occasionReminders = async ({ user, page } = {}, { now = Date.now() } = {}) => {
    actor(user);
    if (user.role !== 'user' || user.account_type !== 'employee') {
        fail('Occasion reminders are for the assigned RSO.', 403);
    }
    const today = istDay(now);
    const next = new Date(today + 'T00:00:00Z');
    next.setUTCDate(next.getUTCDate() + 1);
    const tomorrow = next.toISOString().slice(0, 10);
    const paging = operationalPagination({ page });
    const result = await withManagerEvents((events) => withContactColumns(async (contactColumns) => {
        if (!contactColumns) throw contactNotConfiguredError();
        const arm = occasionArm(user, '$2', 3, contactColumns, events);
        const queue = { sql: arm.sql, values: [today, tomorrow, ...arm.params] };
        return rankedReminderPage(pool, { queue, user, page: paging.page, perPage: paging.perPage });
    }));
    return { ...result, business_date: today, occasion_date: tomorrow, timezone: BUSINESS_TIME_ZONE };
};

const workQueueWith = async ({ user, view, page: rawPage } = {}, { now = Date.now() } = {}, contactColumns, events) => {
    actor(user);
    const chosen = present(view) ? String(view) : 'today';
    if (!WORK_QUEUE_VIEWS.includes(chosen)) fail('Choose the today or overdue work queue.', 400, { field: 'view' });
    const other = chosen === 'today' ? 'overdue' : 'today';
    const today = istDay(now);
    const current = buildWorkQueue(user, chosen, today, contactColumns, events);
    const alternate = buildWorkQueue(user, other, today, contactColumns, events);
    const countSql = (queue) => `WITH queue AS (${queue.sql})
        SELECT COUNT(*)::int AS total,
               COUNT(*) FILTER (WHERE source='task')::int AS tasks,
               COUNT(*) FILTER (WHERE source='scheme_callback')::int AS scheme_callbacks,
               COUNT(*) FILTER (WHERE source='occasion')::int AS occasions,
               (SELECT COUNT(*)::int FROM queue skipped WHERE skipped.contact_restricted) AS contact_restricted
          FROM queue WHERE NOT queue.contact_restricted`;
    const [counted, otherCounted] = await Promise.all([
        pool.query(countSql(current), current.values),
        pool.query(countSql(alternate), alternate.values),
    ]);
    const summary = counted.rows[0] || {};
    const total = Number(summary.total || 0);
    const requested = operationalPagination({ page: rawPage });
    const page = Math.min(requested.page, Math.max(1, Math.ceil(total / PAGINATION_PAGE_SIZE)));
    const n = current.values.length;
    const dueOrder = 'due_date ASC, due_at ASC NULLS LAST, source, customer_name ASC NULLS LAST, source_id';
    const offset = (page - 1) * PAGINATION_PAGE_SIZE;
    const rows = chosen === 'today'
        ? await rankedCallPage(pool, { queue: current, user, limit: PAGINATION_PAGE_SIZE, offset, dueOrder })
        : (await pool.query(`WITH queue AS (${current.sql})
            SELECT * FROM queue WHERE NOT queue.contact_restricted ORDER BY ${dueOrder}
            LIMIT $${n + 1} OFFSET $${n + 2}`, [...current.values, PAGINATION_PAGE_SIZE, offset])).rows;
    return {
        view: chosen,
        business_date: today,
        rows: rows.map(({ contact_restricted: _skipped, ...row }) => ({ ...row, deep_link: deepLink(row) })),
        total,
        page,
        perPage: PAGINATION_PAGE_SIZE,
        pages: Math.ceil(total / PAGINATION_PAGE_SIZE),
        summary: { tasks: Number(summary.tasks || 0), scheme_callbacks: Number(summary.scheme_callbacks || 0), occasions: Number(summary.occasions || 0) },
        counts: { [chosen]: total, [other]: Number(otherCounted.rows[0]?.total || 0) },
        /* Not in rows or total: the customer asked not to be contacted. Null
           when the restriction columns are not applied (nothing can be
           skipped, and 0 would claim a check that did not run). */
        skipped: { contact_restricted: contactColumns ? countOf(summary.contact_restricted) : null },
        contact_restriction_storage: contactStorage(contactColumns),
        timezone: BUSINESS_TIME_ZONE,
    };
};

/* ─── CRM operations MIS (CRM-10) ──────────────────────────────────────── */

/* A thank-you queue is any workflow named 'thank_you…' (thank_you_purchase
   today). The thank-you SLA below is measured over those tasks only. The
   literal is code, never caller input. */
const THANK_YOU_PREFIX = 'thank_you';
/* Open work the desk must still do: active, and not an occasion task (the
   Celebrations register works those, W11-02). `alias` is '' or 's.'. */
const OPEN_WORK_SQL = (alias = '') => `${alias}task_state NOT IN ('completed','cancelled') AND ${alias}workflow <> '${OCCASION_WORKFLOW}'`;

/* One repeatable-read, read-only snapshot for the whole report: the task
   counts, the attempts and the agent rows are read from the same instant, so
   they cannot disagree with one another. */
const readOnlySnapshot = async (work) => {
    const db = await pool.connect();
    try {
        await db.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const result = await work(db);
        await db.query('COMMIT');
        return result;
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
};

/* Scheme calling keeps its own tables and its own scope rule (the same rule as
   schemeCalling.service.js scopeFor): admins everything, managers their
   showrooms, an RSO the accounts carrying their canonical RSO number. */
const schemeScope = (user, alias, start) => {
    if (['super_admin', 'admin'].includes(user.role)) return { sql: 'TRUE', params: [] };
    if (MANAGERS.has(user.role)) {
        const ids = branchIdsOf(user);
        return ids.length ? { sql: `${alias}.branch_id=ANY($${start}::int[])`, params: [ids] } : { sql: 'FALSE', params: [] };
    }
    const rso = rsoEmpNumber(user);
    return rso === null ? { sql: 'FALSE', params: [] } : {
        sql: `${alias}.rso_emp_code=$${start}::int AND ${ownsRsoCodeInShowroomSql(user,`${alias}.branch_id`)}`, params: [rso] };
};

const countOf = (value) => Number(value || 0);

/**
 * CRM operations MIS: what the follow-up desk did in a period, in the
 * caller's own scope (an RSO sees their work, a manager their showrooms).
 *
 * Every figure names its denominator rather than implying one:
 *   - attempts counts calls; unique_customers_contacted counts people. Three
 *     attempts on two tasks of one customer are 3 and 1, never 3 and 3.
 *   - connected_calls is null with basis 'manual_logging_only' until a
 *     provider writes real connection evidence; hand-logged calls never
 *     assert that a call connected, so it is never reported as 0.
 *   - thank_you_sla is null when no thank-you task was due — an empty
 *     denominator is not a 0% service level.
 *   - scheme_calls is null when scheme-calling storage is absent, not 0.
 *   - every task figure (created, completed, completed on time, open,
 *     overdue, the agent and queue rows) leaves out occasion tasks, which
 *     the Celebrations register works (W11-02): one per celebration day,
 *     kept as that day's call history, so counting them would grow "tasks
 *     created" and the Unassigned row with Celebrations activity. Their calls
 *     still count as attempts; the occasion queue row says tasks_counted
 *     false. Owner question (c) on this is still open (recorded follow-up).
 *   - active_overdue_now splits into active_overdue_contactable (what the
 *     overdue call list shows) and active_overdue_restricted (customers who
 *     asked not to be contacted, which that list skips and counts, OQ-06).
 *     Both are null when the contact columns are not applied.
 *
 * `now` (tests only, never from a URL) fixes the India business date.
 */
export const followUpMis = async (input = {}, options = {}) => {
    scope(input.user);
    return withContactColumns((contactColumns) => followUpMisWith(input, options, contactColumns));
};

const followUpMisWith = async ({
    user, from, to, branchIds, branchId, assigneeId, workflow,
} = {}, { now = Date.now() } = {}, contactColumns = true) => {
    const end = calendarDay(to, 'Report to must be a real YYYY-MM-DD date.', 'to') || istDay(now);
    const start = calendarDay(from, 'Report from must be a real YYYY-MM-DD date.', 'from') || `${end.slice(0, 7)}-01`;
    if (start > end) fail('Report from must be on or before report to.', 400, { field: 'to' });

    const params = [start, end];
    const taskScope = scope(user, params.length + 1);
    params.push(...taskScope.params);
    const bind = (value) => { params.push(value); return `$${params.length}`; };
    const where = [taskScope.sql];
    const requestedBranches = branchFilter(branchIds, branchId);
    /* Kept in a variable: the scheme-calling register below is narrowed by
       exactly this list, so every figure on the panel shares one showroom
       denominator and a filtered view never carries a wider number. */
    const allowedBranches = !requestedBranches ? null
        : (['super_admin', 'admin'].includes(user.role)
            ? requestedBranches : requestedBranches.filter((id) => branchIdsOf(user).includes(id)));
    if (allowedBranches) where.push(`c.branch_id=ANY(${bind(allowedBranches)}::int[])`);
    /* An RSO is already limited to their own tasks, so the filter is ignored. */
    if (user.role !== 'user' && present(assigneeId)) {
        if (String(assigneeId) === 'unassigned') where.push('t.assigned_employee_id IS NULL');
        else where.push(`t.assigned_employee_id=${bind(integer(assigneeId, 'Assignee'))}`);
    }
    let queue = null;
    if (present(workflow)) {
        queue = String(workflow).trim();
        if (!WORKFLOW_RE.test(queue)) fail('Choose a valid workflow.', 400, { field: 'workflow' });
        where.push(`t.workflow=${bind(queue)}`);
    }
    const opened = istStartOf('$1');
    const closed = istEndOf('$2');
    const inPeriod = (column) => `${column}>=${opened} AND ${column}<${closed}`;

    const statement = `WITH scoped_tasks AS (
        SELECT t.id,t.customer_id,t.workflow,t.task_state,t.assigned_employee_id,t.due_at,t.created_at,t.completed_at,
            ${contactRestrictedSql('c', contactColumns)} AS contact_restricted
        ${taskJoins} WHERE ${where.join(' AND ')}
    ), period_calls AS (
        SELECT l.id,l.customer_id,l.business_outcome,l.evidence_source,l.technical_state,
            l.actor_type,l.actor_id,l.actor_name,s.workflow
        FROM crm.customer_calls l JOIN scoped_tasks s ON s.id=l.task_id
        WHERE ${inPeriod('l.attempt_at')}
    ), period_events AS (
        SELECT a.task_id,a.event_type,a.after_state
        FROM crm.customer_activity_events a JOIN scoped_tasks s ON s.id=a.task_id
        WHERE ${inPeriod('a.created_at')}
    ), work_tasks AS (
        SELECT * FROM scoped_tasks s WHERE ${OPERATIONAL_SQL('s')}
    ), task_counts AS (
        SELECT COUNT(*) FILTER (WHERE ${inPeriod('created_at')})::int AS tasks_created,
            COUNT(*) FILTER (WHERE ${inPeriod('completed_at')})::int AS tasks_completed,
            COUNT(*) FILTER (WHERE ${inPeriod('completed_at')} AND completed_at<=due_at)::int AS completed_on_time,
            COUNT(*) FILTER (WHERE ${OPEN_WORK_SQL()})::int AS open_active,
            COUNT(*) FILTER (WHERE ${OPEN_WORK_SQL()} AND due_at<NOW())::int AS active_overdue_now,
            COUNT(*) FILTER (WHERE ${OPEN_WORK_SQL()} AND due_at<NOW() AND contact_restricted)::int AS active_overdue_restricted,
            COUNT(*) FILTER (WHERE workflow LIKE '${THANK_YOU_PREFIX}%' AND ${inPeriod('due_at')})::int AS thank_you_due,
            COUNT(*) FILTER (WHERE workflow LIKE '${THANK_YOU_PREFIX}%' AND ${inPeriod('due_at')}
                AND completed_at IS NOT NULL AND completed_at<=due_at)::int AS thank_you_on_time
        FROM work_tasks
    ), call_counts AS (
        SELECT COUNT(*)::int AS attempts,
            COUNT(DISTINCT customer_id)::int AS unique_customers_contacted,
            COUNT(*) FILTER (WHERE evidence_source='provider')::int AS provider_calls,
            COUNT(*) FILTER (WHERE evidence_source='provider' AND technical_state='connected')::int AS connected_calls,
            COUNT(*) FILTER (WHERE evidence_source='manual' AND business_outcome NOT IN (${UNREACHED_SQL}))::int AS logged_connected_calls
        FROM period_calls
    ), event_counts AS (
        SELECT COUNT(DISTINCT task_id) FILTER (WHERE event_type IN ('task_assign','task_hand_over')
                OR (event_type='task_created' AND NULLIF(after_state->>'assigned_employee_id','') IS NOT NULL))::int AS tasks_assigned,
            COUNT(*) FILTER (WHERE after_state->>'task_state'='snoozed' OR event_type='callback_task_created')::int AS callbacks_scheduled
        FROM period_events
    ), outcome_rows AS (
        SELECT business_outcome,COUNT(*)::int AS attempts FROM period_calls GROUP BY business_outcome
    ), agent_task_rows AS (
        SELECT s.assigned_employee_id AS employee_id,e.full_name AS employee_name,
            COUNT(*) FILTER (WHERE ${OPEN_WORK_SQL('s.')})::int AS open_active,
            COUNT(*) FILTER (WHERE ${OPEN_WORK_SQL('s.')} AND s.due_at<NOW())::int AS overdue,
            COUNT(*) FILTER (WHERE ${inPeriod('s.completed_at')})::int AS completed
        FROM work_tasks s LEFT JOIN hr.employees e ON e.id=s.assigned_employee_id
        GROUP BY s.assigned_employee_id,e.full_name
    ), agent_call_rows AS (
        SELECT actor_type,actor_id,MIN(actor_name) AS actor_name,COUNT(*)::int AS attempts,
            COUNT(DISTINCT customer_id)::int AS unique_customers
        FROM period_calls GROUP BY actor_type,actor_id
    ), workflow_task_rows AS (
        SELECT workflow,
            COUNT(*) FILTER (WHERE ${inPeriod('created_at')})::int AS tasks_created,
            COUNT(*) FILTER (WHERE ${inPeriod('completed_at')})::int AS tasks_completed,
            COUNT(*) FILTER (WHERE ${OPEN_WORK_SQL()})::int AS open_active,
            COUNT(*) FILTER (WHERE ${OPEN_WORK_SQL()} AND due_at<NOW())::int AS overdue
        FROM work_tasks GROUP BY workflow
    ), workflow_call_rows AS (
        SELECT workflow,COUNT(*)::int AS attempts,COUNT(DISTINCT customer_id)::int AS unique_customers
        FROM period_calls GROUP BY workflow
    )
    SELECT (SELECT to_jsonb(task_counts) FROM task_counts) AS tasks,
        (SELECT to_jsonb(call_counts) FROM call_counts) AS calls,
        (SELECT to_jsonb(event_counts) FROM event_counts) AS events,
        (SELECT COALESCE(jsonb_agg(to_jsonb(outcome_rows) ORDER BY outcome_rows.attempts DESC,outcome_rows.business_outcome),'[]'::jsonb) FROM outcome_rows) AS outcomes,
        (SELECT COALESCE(jsonb_agg(to_jsonb(agent_task_rows)),'[]'::jsonb) FROM agent_task_rows) AS agent_tasks,
        (SELECT COALESCE(jsonb_agg(to_jsonb(agent_call_rows)),'[]'::jsonb) FROM agent_call_rows) AS agent_calls,
        (SELECT COALESCE(jsonb_agg(to_jsonb(workflow_task_rows)),'[]'::jsonb) FROM workflow_task_rows) AS workflow_tasks,
        (SELECT COALESCE(jsonb_agg(to_jsonb(workflow_call_rows)),'[]'::jsonb) FROM workflow_call_rows) AS workflow_calls`;

    const schemeFilter = schemeScope(user, 'st', 3);
    const schemeParams = [start, end, ...schemeFilter.params];
    /* crm.scheme_call_tasks carries branch_id, so the requested showrooms
       narrow this register exactly as they narrow tasks, attempts and agents.
       Without it the panel would print a role-wide scheme figure beside
       showroom-filtered ones. */
    let schemeBranchSql = '';
    if (allowedBranches) {
        schemeParams.push(allowedBranches);
        schemeBranchSql = ` AND st.branch_id=ANY($${schemeParams.length}::int[])`;
    }
    const schemeStatement = `SELECT COUNT(*)::int AS events,COUNT(DISTINCT e.task_id)::int AS distinct_tasks
        FROM crm.scheme_call_events e JOIN crm.scheme_call_tasks st ON st.id=e.task_id
        WHERE ${inPeriod('e.created_at')} AND ${schemeFilter.sql}${schemeBranchSql}`;

    const { data, scheme } = await readOnlySnapshot(async (db) => {
        const main = (await db.query(statement, params)).rows[0] || {};
        /* Scheme calling is a separate system: if its tables are absent the
           figure is unavailable, and a savepoint keeps that from aborting the
           snapshot the rest of the report was read in. */
        let schemeRow = null;
        await db.query('SAVEPOINT scheme_calls');
        try {
            schemeRow = (await db.query(schemeStatement, schemeParams)).rows[0] || null;
            await db.query('RELEASE SAVEPOINT scheme_calls');
        } catch (error) {
            await db.query('ROLLBACK TO SAVEPOINT scheme_calls');
            if (!['42P01', '42703'].includes(error.code)) throw error;
        }
        return { data: main, scheme: schemeRow };
    });

    const tasks = data.tasks || {};
    const calls = data.calls || {};
    const events = data.events || {};
    const providerCalls = countOf(calls.provider_calls);
    const thankYouDue = countOf(tasks.thank_you_due);
    const thankYouOnTime = countOf(tasks.thank_you_on_time);

    /* Task figures follow the assignee; attempts follow whoever made the call
       (actor_type + actor_id), so an admin or a manager covering a queue shows
       their own attempts without owning the tasks. */
    const agents = new Map();
    const keyFor = (type, id) => `${type}:${id ?? 'none'}`;
    const blank = (key, name, actorType, employeeId) => ({
        key, name, actor_type: actorType, employee_id: employeeId,
        open_active: 0, overdue: 0, completed: 0, attempts: 0, unique_customers: 0,
    });
    for (const row of data.agent_tasks || []) {
        const unassigned = row.employee_id === null || row.employee_id === undefined;
        const key = unassigned ? 'unassigned' : keyFor('employee', row.employee_id);
        const name = unassigned ? 'Unassigned' : (row.employee_name || `Employee ${row.employee_id}`);
        const agent = agents.get(key) || blank(key, name, unassigned ? null : 'employee', unassigned ? null : Number(row.employee_id));
        agent.open_active = countOf(row.open_active);
        agent.overdue = countOf(row.overdue);
        agent.completed = countOf(row.completed);
        agents.set(key, agent);
    }
    for (const row of data.agent_calls || []) {
        const key = keyFor(row.actor_type, row.actor_id);
        const employeeId = row.actor_type === 'employee' && row.actor_id != null ? Number(row.actor_id) : null;
        const agent = agents.get(key)
            || blank(key, row.actor_name || (row.actor_type === 'system' ? 'System job' : `Account ${row.actor_id}`), row.actor_type, employeeId);
        agent.attempts = countOf(row.attempts);
        agent.unique_customers = countOf(row.unique_customers);
        agent.actor_type = row.actor_type;
        agents.set(key, agent);
    }

    const queues = new Map();
    for (const row of data.workflow_tasks || []) {
        queues.set(row.workflow, {
            workflow: row.workflow,
            tasks_counted: row.workflow !== OCCASION_WORKFLOW,
            tasks_created: countOf(row.tasks_created),
            tasks_completed: countOf(row.tasks_completed),
            open_active: countOf(row.open_active),
            overdue: countOf(row.overdue),
            attempts: 0,
            unique_customers: 0,
        });
    }
    for (const row of data.workflow_calls || []) {
        const existing = queues.get(row.workflow)
            || { workflow: row.workflow, tasks_counted: row.workflow !== OCCASION_WORKFLOW,
                tasks_created: 0, tasks_completed: 0, open_active: 0, overdue: 0, attempts: 0, unique_customers: 0 };
        existing.attempts = countOf(row.attempts);
        existing.unique_customers = countOf(row.unique_customers);
        queues.set(row.workflow, existing);
    }

    return {
        range: { from: start, to: end },
        timezone: BUSINESS_TIME_ZONE,
        filters: {
            branchIds: requestedBranches || [],
            assigneeId: user.role !== 'user' && present(assigneeId) ? String(assigneeId) : '',
            workflow: queue || '',
        },
        tasks_created: countOf(tasks.tasks_created),
        tasks_assigned: countOf(events.tasks_assigned),
        tasks_completed: countOf(tasks.tasks_completed),
        active_overdue_now: countOf(tasks.active_overdue_now),
        active_overdue_contactable: contactColumns ? countOf(tasks.active_overdue_now) - countOf(tasks.active_overdue_restricted) : null,
        active_overdue_restricted: contactColumns ? countOf(tasks.active_overdue_restricted) : null,
        contact_restriction_storage: contactStorage(contactColumns),
        open_active: countOf(tasks.open_active),
        attempts: countOf(calls.attempts),
        unique_customers_contacted: countOf(calls.unique_customers_contacted),
        connected_calls: providerCalls > 0 ? countOf(calls.connected_calls) : null,
        connected_calls_basis: providerCalls > 0 ? 'provider_connection_evidence' : 'manual_logging_only',
        /* Owner decision, ninth batch: calls a team member logged as having
           got through (step 1 'connected', or an older code that reached the
           customer) are their own figure, never folded into connected_calls,
           which stays for calling-system evidence. */
        connected_logged_calls: countOf(calls.logged_connected_calls),
        provider_calls: providerCalls,
        outcomes: Object.fromEntries((data.outcomes || []).map((row) => [row.business_outcome, countOf(row.attempts)])),
        callbacks_scheduled: countOf(events.callbacks_scheduled),
        callbacks_completed_on_time: countOf(tasks.completed_on_time),
        completed_in_period: countOf(tasks.tasks_completed),
        thank_you_sla: thankYouDue > 0
            ? { on_time: thankYouOnTime, due: thankYouDue, rate_pct: Math.round((thankYouOnTime / thankYouDue) * 1000) / 10 }
            : null,
        agents: [...agents.values()].sort((a, b) => b.attempts - a.attempts || b.open_active - a.open_active
            || String(a.name).localeCompare(String(b.name))),
        workflows: [...queues.values()].sort((a, b) => b.open_active - a.open_active || a.workflow.localeCompare(b.workflow)),
        scheme_calls: scheme ? { events: countOf(scheme.events), distinct_tasks: countOf(scheme.distinct_tasks) } : null,
        scheme_calls_reason: scheme ? null : 'scheme_calling_storage_unavailable',
        basis: {
            period: 'India calendar days, end day inclusive',
            attempts: 'one row per logged call attempt',
            unique_customers_contacted: 'distinct customers with at least one attempt',
            connected_calls: 'provider evidence only; hand-logged calls never assert connection',
            connected_logged_calls: 'hand-logged calls whose result says the call got through (Connected, or an older answer that reached the customer); not confirmed by a calling system',
            tasks_assigned: 'task_created with an assignee, a later task_assign, or a hand-over',
            callbacks_scheduled: 'callbacks set on the same task, plus callback tasks created when a call completed its task',
            open_and_overdue: 'active tasks, excluding occasion tasks worked on the Celebrations register',
            task_counts: 'tasks created, completed, open and overdue (panel, agents and queues) leave out occasion tasks: one per celebration day, kept as its call history; their calls still count as attempts',
            active_overdue_restricted: 'overdue now, customer asked not to be contacted: the overdue call list skips these',
            callbacks_completed_on_time: 'completed_at on or before due_at, of tasks completed in the period',
            thank_you_sla: `workflows named ${THANK_YOU_PREFIX}* due in the period`,
            scheme_calls: 'scheme-calling events in the same showroom filter and the caller role scope',
        },
    };
};
