/* Customer directory, Customer 360 related records and bill detail. Reads
 * existing canonical keys; no phone/name joins, customer merges, or inferred
 * ledger balances.
 *
 * Linked-bill figures read payments.v_bill_net.linked_unique_customer_id: a
 * bill whose payment documents carry two customer IDs links to nobody, and a
 * bill with a blank customer ID links to nobody (W2-04). Eligible-bill figures
 * come from the shared observed-qualifying definition in
 * customerPurchaseHistory.service.js — the same SQL as the Customer MIS.
 *
 * Access (W3-05, W8-04): every customer read goes through customerScope, whose
 * role policy is CUSTOMER_PROFILE_ROLES (owner decision OQ-05, 14-Sep-2026).
 * The scope predicate sits in the identity query's WHERE clause, so an
 * out-of-scope or unknown customer is a 404 before any related query runs.
 * Contact fields are masked below manager (contactMasked).
 *
 * Manual link overrides (W10-02, C360-07): the linked-bill readers here (the
 * directory's linked bills, bill and Kitty search, Kitty status, the bills and
 * Kitty sections, the timeline's Kitty events and bill detail) apply the
 * current crm.customer_link_overrides event AFTER the direct source link. A
 * record with an override no longer uses its source link; a current 'link'
 * counts it for the chosen customer with link_method 'manual'; an 'unlink'
 * counts it for nobody. Source rows are never written and customers are never
 * merged. Before the migration is applied the same reads run on source links
 * only and answer link_overrides: 'storage_not_configured'. Eligible-bill
 * figures (customerPurchaseHistory.service.js with linkOverrides), the
 * directory's cohort and inactivity, the timeline purchase and return arms
 * and the profile summary (crmInsights.service.js) apply the same current
 * overrides (U202): link_state 'manual' counts as linked. */
import { pool } from '../config/db.js';
import { operationalPagination, PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import { rsoEmpNumber } from '../utils/rso.js';
import {
    calendarMonthsBefore, classifyInactivity, customerPurchaseSummaries, effectiveHistoryStart, INACTIVITY_BASIS,
    INACTIVITY_BUCKETS, inactivityBucketSql, isCustomerKey, purchaseHistoryCtesForRoster, PURCHASE_HISTORY_BASIS,
    LINKED_BILL_STATES_SQL, PURCHASE_SUMMARY_FIELDS, QUALIFYING_BILL_PREDICATE, qualifiedBillsSql, salesCoverageGapSql,
    salesHistoryStartConfig, SOURCE_BILL_AGGREGATES, todayIST,
} from './customerPurchaseHistory.service.js';
import { readBillNetFreshness } from './paymentsStorage.service.js';
import {
    changeContactRestrictionTx, contactMasked, contactNotConfiguredError, CONTACT_REASON_MAX, CONTACT_RESTRICTION_SOURCES,
    contactRestrictionJsonSql, contactRestrictionOf, isMissingContactColumns, maskContactFields, withContactColumns,
} from './contactPrivacy.service.js';
import { ENTITY_REASON_MAX, ENTITY_TYPES, withEntityChangeTx, writeEntityChangeTx } from './entityChange.service.js';
import {
    canManageLinks, isMissingLinkOverrides, linkOverrideStatus, manualLinkSql, sourceLinkAppliesSql, withLinkOverrides,
} from './crmLinkOverrides.service.js';

/* Contact masking lives in contactPrivacy.service.js (W9-02): one masking
   rule. These re-exports keep this module's public names for its callers. */
export {
    CONTACT_FULL_VALUE_ROLES, contactMasked, MASKED_MOBILE_PREFIX, maskContactFields, maskEmail, maskMobile,
} from './contactPrivacy.service.js';

const fail = (message, status = 400) => {
    const error = new Error(message);
    error.status = status;
    throw error;
};

/* Customer MIS, conversion, non-conversion, returns and link coverage stay
   CEO-only (2026-05-23 policy). OQ-05 opened customer RECORDS by role
   (below); it did not open these
   cross-showroom analytics, which have no per-showroom scope. The CRM Dashboard
   is NOT one of them any more: U254 opened it to super_admin and admin
   (allowDashboardRead in crm.routes.js). */
export const CUSTOMER_ANALYTICS_ROLES = Object.freeze(['super_admin']);
export const customerAnalyticsAllowed = (user) => CUSTOMER_ANALYTICS_ROLES.includes(String(user?.role ?? ''));
export const assertCustomerAnalyticsAccess = (user) => {
    if (!customerAnalyticsAllowed(user)) fail('Customer analytics requires super administrator access.', 403);
};

/* ─── Customer scope ──────────────────────────────────────────────────────
   One scope builder for every customer-level read:
     full_business              → every customer
     authorized_showrooms       → customers of the viewer's positive branch_ids
     own_and_assigned_customers → within those showrooms, customers the RSO owns
                                  (crm RSO), holds a scheme-calling task for, or
                                  has an open assigned crm.customer_tasks task for
   Emp codes use the canonical rsoEmpNumber rule ('09' → 9), compared as INTEGER.

   CUSTOMER_PROFILE_ROLES is the Directory / Customer 360 policy, set by the
   owner decision OQ-05 (14-Sep-2026, W8-04): super_admin and admin see every
   customer; branch_manager, manager and floor_manager the customers of their
   authorized showrooms; an RSO ('user') only customers they own or have an
   assigned task for. Every other role (vendor, inventory, …) is a 403. The
   routes, directory, filter options, related records, bill detail and
   profile all read this one map. OQ-05 chose full role-scoped Customer 360
   (not "identity, Kitty and calls without bill amounts"), and batch 7 made
   linked-bill totals follow the same scope, so bills, payments and category
   mix are visible inside the scope; the operational calling context
   (crmInsights CUSTOMER_FINANCIAL_SUMMARY_SCOPES) is this same map. */
export const CUSTOMER_ACCESS_SCOPES = Object.freeze(['full_business', 'authorized_showrooms', 'own_and_assigned_customers']);
export const CUSTOMER_PROFILE_ROLES = Object.freeze({
    super_admin: 'full_business',
    admin: 'full_business',
    branch_manager: 'authorized_showrooms',
    manager: 'authorized_showrooms',
    floor_manager: 'authorized_showrooms',
    user: 'own_and_assigned_customers',
});
export const CUSTOMER_PROFILE_ROLE_NAMES = Object.freeze(Object.keys(CUSTOMER_PROFILE_ROLES));

/* ─── Contact masking (OQ-05) ─────────────────────────────────────────────
   "Phone and email are masked below manager, except on the RSO's own
   assigned tasks." The policy and helpers live in contactPrivacy.service.js
   (re-exported above). An RSO ('user') sees a masked mobile ('******' + last
   4 digits) and email (first character + '***@' + domain) in the directory
   and Customer 360. A masked viewer also cannot search contacts by
   substring, only by the full 10-digit mobile or the exact email, so search
   cannot reveal digits. Missing values stay null, never a placeholder. */

export const positiveBranchIds = (user) => (Array.isArray(user?.branch_ids)
    ? [...new Set(user.branch_ids.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))]
    : []);

/* Employee accounts only: an admin account id is not an hr.employees id. */
const assignedEmployeeId = (user) => {
    if (user?.account_type !== 'employee') return null;
    const id = Number(user.sub);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
};

/* The 2026-09-13 workflow tables (crm.customer_tasks, customer_calls,
   customer_activity_events) are approved but not applied to every database. */
export const isMissingRelation = (error, relation) => error?.code === '42P01'
    && String(error?.message || '').includes(relation);
export const isMissingCustomerTasks = (error) => isMissingRelation(error, 'customer_tasks');

const SQL_ALIAS_RE = /^[a-z_][a-z0-9_]*$/;

/**
 * Scope predicate for an access scope on a crm.v_customers-shaped alias
 * (branch_id, customer_id, rso_emp_code, id), numbering its placeholders from
 * `start`. Returns { predicate, params, access_scope, usesTasks }, or null
 * when the viewer can match no customer at all (unknown scope, no showrooms,
 * or an RSO with neither an emp code nor an employee account).
 */
export const buildCustomerScope = (accessScope, user, { alias = 'c', start = 1, includeTasks = true } = {}) => {
    if (!SQL_ALIAS_RE.test(alias)) throw new Error('alias must be a SQL identifier.');
    if (!Number.isSafeInteger(start) || start < 1) throw new Error('start must be a positive placeholder index.');
    if (accessScope === 'full_business') return { predicate: 'TRUE', params: [], access_scope: accessScope, usesTasks: false };
    if (!CUSTOMER_ACCESS_SCOPES.includes(accessScope)) return null;
    const branchIds = positiveBranchIds(user);
    if (!branchIds.length) return null;
    const c = alias;
    if (accessScope === 'authorized_showrooms') {
        return { predicate: `${c}.branch_id = ANY($${start}::int[])`, params: [branchIds], access_scope: accessScope, usesTasks: false };
    }
    const rso = rsoEmpNumber(user);
    const employeeId = includeTasks ? assignedEmployeeId(user) : null;
    const params = [branchIds];
    const arms = [];
    if (rso !== null) {
        params.push(rso);
        const idx = start + params.length - 1;
        arms.push(`${c}.rso_emp_code = $${idx}::int`, `EXISTS (SELECT 1
                                 FROM crm.scheme_call_tasks st
                                WHERE st.branch_id = ${c}.branch_id
                                  AND st.customer_id = ${c}.customer_id
                                  AND st.rso_emp_code = $${idx}::int)`);
    }
    if (employeeId !== null) {
        params.push(employeeId);
        const idx = start + params.length - 1;
        arms.push(`EXISTS (SELECT 1
                                 FROM crm.customer_tasks ct
                                WHERE ct.customer_id = ${c}.id
                                  AND ct.assigned_employee_id = $${idx}::int
                                  AND ct.task_state NOT IN ('completed', 'cancelled'))`);
    }
    if (!arms.length) return null;
    return {
        predicate: `${c}.branch_id = ANY($${start}::int[])
               AND (${arms.join('\n                    OR ')})`,
        params,
        access_scope: accessScope,
        usesTasks: employeeId !== null,
    };
};

/**
 * Directory / Customer 360 scope for a viewer: { sql, params, access_scope,
 * usesTasks }. `sql` is a complete boolean predicate ('TRUE' for full
 * business, 'FALSE' when nothing can match). A role outside
 * CUSTOMER_PROFILE_ROLES is refused with 403 before any query.
 */
export const customerScope = (user, { alias = 'c', start = 1, includeTasks = true } = {}) => {
    const role = String(user?.role ?? '');
    if (!Object.hasOwn(CUSTOMER_PROFILE_ROLES, role)) fail('Customer records are not available for your role.', 403);
    const accessScope = CUSTOMER_PROFILE_ROLES[role];
    const scope = buildCustomerScope(accessScope, user, { alias, start, includeTasks });
    if (!scope) return { sql: 'FALSE', params: [], access_scope: accessScope, usesTasks: false };
    return { sql: scope.predicate, params: scope.params, access_scope: scope.access_scope, usesTasks: scope.usesTasks };
};

/** Run a scoped read; before the workflow migration exists the assigned-task arm is dropped and the read retried once. */
export const withCustomerScope = async (user, options, run) => {
    let scope = customerScope(user, options);
    try {
        return await run(scope);
    } catch (error) {
        if (!scope.usesTasks || !isMissingCustomerTasks(error)) throw error;
        scope = customerScope(user, { ...options, includeTasks: false });
        return run(scope);
    }
};

export const CUSTOMER_OUT_OF_SCOPE_MESSAGE = 'Customer not found or outside your access.';

/** Scope-first identity: { identity: { id, branch_id, customer_id, unique_customer_id }, access_scope }, else 404. */
export const customerIdentity = async (user, uniqueCustomerId) => {
    const key = typeof uniqueCustomerId === 'string' ? uniqueCustomerId.trim() : '';
    if (!isCustomerKey(key)) fail('A valid customer reference is required.');
    const { rows, scope } = await withCustomerScope(user, { alias: 'c', start: 2 }, async (current) => ({
        ...(await pool.query(`
        SELECT c.id, c.branch_id, c.customer_id, c.unique_customer_id
          FROM crm.v_customers c
         WHERE c.unique_customer_id=$1 AND ${current.sql}
         LIMIT 1`, [key, ...current.params])),
        scope: current,
    }));
    if (!rows[0]) fail(CUSTOMER_OUT_OF_SCOPE_MESSAGE, 404);
    return { identity: rows[0], access_scope: scope.access_scope };
};

const CUSTOMER_ROW_ID_RE = /^[1-9]\d{0,17}$/;
/**
 * Which of `customerIds` (crm.customers.id) the viewer may open in Customer
 * 360, as a Set of id strings. Screens that list customers from another
 * workspace (follow-ups) show a profile link, and bill ids, only for these.
 * A role outside the policy gets an empty set and full business every id,
 * with no query; otherwise ONE scoped read over at most a page of ids.
 */
export const customerProfileAccess = async (user, customerIds = []) => {
    const ids = [...new Set(customerIds.map((id) => String(id ?? '')).filter((id) => CUSTOMER_ROW_ID_RE.test(id)))];
    const role = String(user?.role ?? '');
    if (!ids.length || !Object.hasOwn(CUSTOMER_PROFILE_ROLES, role)) return new Set();
    if (CUSTOMER_PROFILE_ROLES[role] === 'full_business') return new Set(ids);
    const { rows } = await withCustomerScope(user, { alias: 'c', start: 2 }, (scope) => (scope.sql === 'FALSE'
        ? { rows: [] }
        : pool.query(`
        SELECT c.id::text AS id
          FROM crm.v_customers c
         WHERE c.id = ANY($1::bigint[]) AND ${scope.sql}`, [ids, ...scope.params])));
    return new Set(rows.map((row) => String(row.id)));
};

/* ─── Customer directory (W4-05) ──────────────────────────────────────────
   GET /api/crm/customers. Every filter and sort value is whitelisted here and
   a bad value is a 400 before any query. Two statements build a page:

   1. Page keys. `base` is the scoped customer list with its search rank.
      Segment figures come from grouped CTEs at customer grain (purchase,
      linked, kitty, tasks, scheme callbacks, last outcome, occasions), each
      added only when a filter or sort needs it and hash-joined to base — no
      per-row LATERAL and no line or payment fan-out. With no segment filter
      and a name sort the statement is base alone, sorted and limited.
   2. Display, for at most 15 page keys: the same CTEs restricted with
      = ANY(page keys), plus the eligible-purchase summary from the shared
      MIS definition (customerPurchaseSummaries) in its own statement.

   Search rank: 0 exact customer code, exact invoice of a linked bill (any FY,
   any showroom; ambiguous bills link to nobody), exact Kitty account; 1 the
   last 10 mobile digits (query with at least 10 digits) or exact email;
   2 substring on name, code, mobile or email. Results sort by rank first. */

const escapedSearch = (value) => `%${String(value || '').trim().slice(0, 100).replace(/[\\%_]/g, '\\$&')}%`;

export const DIRECTORY_COHORTS = Object.freeze(['all', 'existing', 'first_observed', 'unknown']);
export const DIRECTORY_INACTIVITY = Object.freeze(['all', ...INACTIVITY_BUCKETS]);
export const DIRECTORY_KITTY_STATUSES = Object.freeze(['all', 'active', 'closed_only', 'snapshot_only', 'none']);
export const DIRECTORY_CALLBACKS = Object.freeze(['all', 'overdue', 'due_today', 'scheduled', 'none']);
/* Follow-up call outcomes (customerWorkflow.service.js OUTCOMES) and scheme
   call statuses (schemeCalling.service.js CALL_STATUSES). 'none' = no call
   recorded in either source. Tests pin both lists to their sources. */
export const FOLLOW_UP_CALL_OUTCOMES = Object.freeze(['connected', 'interested', 'follow_up', 'no_answer', 'busy', 'switched_off', 'wrong_number', 'not_interested', 'issue_reported', 'resolved']);
export const SCHEME_CALL_OUTCOMES = Object.freeze(['pending', 'payment_promised', 'paid_resolved', 'follow_up', 'no_answer', 'busy', 'wrong_number', 'refused']);
export const DIRECTORY_OUTCOMES = Object.freeze(['all', 'none', ...new Set([...FOLLOW_UP_CALL_OUTCOMES, ...SCHEME_CALL_OUTCOMES])]);
export const DIRECTORY_OCCASIONS = Object.freeze(['all', 'next_7', 'next_30']);
const OCCASION_DAYS = Object.freeze({ next_7: 7, next_30: 30 });
/* Default direction per sort. last_bill, gross and bills are the linked-bill
   sorts of the pre-W4-05 contract and stay supported. */
export const DIRECTORY_SORT_DIRECTIONS = Object.freeze({
    name: 'asc', last_purchase: 'desc', eligible_net: 'desc', eligible_bills: 'desc',
    next_callback: 'asc', next_occasion: 'asc', last_bill: 'desc', gross: 'desc', bills: 'desc',
});
export const DIRECTORY_SORTS = Object.freeze(Object.keys(DIRECTORY_SORT_DIRECTIONS));
export const DIRECTORY_MAX_SHOWROOMS = 100;
const SEGMENT_SORT_COLUMNS = Object.freeze({
    name: 's.customer_name', last_purchase: 's.last_qualifying_purchase', eligible_net: 's.eligible_net',
    eligible_bills: 's.eligible_bill_count', next_callback: 's.next_callback_key', next_occasion: 's.next_occasion_date',
    last_bill: 's.last_bill', gross: 's.gross_value', bills: 's.bill_count',
});
const PURCHASE_SORTS = new Set(['last_purchase', 'eligible_net', 'eligible_bills']);
const LINKED_SORTS = new Set(['last_bill', 'gross', 'bills']);
/* Scheme statuses that carry a callback date (schemeCalling FOLLOW_UP_DATE_STATUSES). */
const SCHEME_CALLBACK_STATUSES_SQL = "('follow_up', 'payment_promised')";

const oneOf = (value, allowed, fallback, message) => {
    if (value === undefined || value === null || value === '') return fallback;
    if (typeof value !== 'string' || !allowed.includes(value)) fail(message);
    return value;
};

/** Showroom ids from "7,8", [7, 8] or the legacy single branchId; 400 for anything else. */
export const parseShowroomIds = (...sources) => {
    const raw = [];
    for (const source of sources) {
        if (source === undefined || source === null || source === '') continue;
        raw.push(...(Array.isArray(source) ? source : String(source).split(',')));
    }
    const text = raw.map((value) => (typeof value === 'number' || typeof value === 'string' ? String(value).trim() : ''));
    if (text.some((value) => !/^[1-9]\d{0,9}$/.test(value))) fail('Choose valid showrooms.');
    const ids = [...new Set(text.map(Number))];
    if (ids.some((id) => id > 2147483647)) fail('Choose valid showrooms.');
    if (ids.length > DIRECTORY_MAX_SHOWROOMS) fail(`Choose at most ${DIRECTORY_MAX_SHOWROOMS} showrooms.`);
    return ids;
};

/* Relationship owner: a positive RSO emp code (crm.customers.rso_emp_code, the
   canonical rsoEmpNumber integer) or 'unassigned' for customers with none. */
const parseOwner = (value) => {
    if (value === undefined || value === null || value === '') return null;
    if (value === 'unassigned') return 'unassigned';
    if (typeof value !== 'string' && typeof value !== 'number') fail('Choose a valid relationship owner.');
    const text = String(value).trim();
    if (!/^\d{1,9}$/.test(text) || Number(text) <= 0) fail('Choose a valid relationship owner.');
    return Number(text);
};

/** Normalised, whitelisted directory filters. Throws 400 before any query. */
export const parseDirectoryFilters = (input = {}) => {
    const sort = oneOf(input.sort, DIRECTORY_SORTS, 'name', 'Choose a supported customer sort.');
    if (input.q !== undefined && input.q !== null && typeof input.q !== 'string') fail('Search for a customer with text.');
    return {
        q: String(input.q ?? '').trim().slice(0, 100),
        branchIds: parseShowroomIds(input.branchIds, input.branchId),
        owner: parseOwner(input.ownerEmpCode),
        cohort: oneOf(input.cohort, DIRECTORY_COHORTS, 'all', 'Choose a supported purchase cohort.'),
        inactivity: oneOf(input.inactivity, DIRECTORY_INACTIVITY, 'all', 'Choose a supported inactivity bucket.'),
        kittyStatus: oneOf(input.kittyStatus, DIRECTORY_KITTY_STATUSES, 'all', 'Choose a supported Kitty status.'),
        callback: oneOf(input.callback, DIRECTORY_CALLBACKS, 'all', 'Choose a supported callback filter.'),
        outcome: oneOf(input.outcome, DIRECTORY_OUTCOMES, 'all', 'Choose a supported call outcome.'),
        occasion: oneOf(input.occasion, DIRECTORY_OCCASIONS, 'all', 'Choose a supported occasion window.'),
        sort,
        dir: oneOf(input.dir, ['asc', 'desc'], DIRECTORY_SORT_DIRECTIONS[sort], 'Choose ascending or descending order.'),
    };
};

/** Which grouped CTEs a filter set needs. */
export const directoryNeeds = (filters) => ({
    purchase: filters.cohort !== 'all' || filters.inactivity !== 'all' || PURCHASE_SORTS.has(filters.sort),
    linked: LINKED_SORTS.has(filters.sort),
    kitty: filters.kittyStatus !== 'all',
    callbacks: filters.callback !== 'all' || filters.sort === 'next_callback',
    outcome: filters.outcome !== 'all',
    occasion: filters.occasion !== 'all' || filters.sort === 'next_occasion',
});

/* Calendar inputs as of the IST business date. The purchase cohort period is
   the current financial year to date: 'first_observed' = first observed
   qualifying purchase on or after 1 April (new within available history, never
   verified new), 'existing' = before it, 'unknown' = none observed. */
export const directoryClock = (asOf = todayIST(), env = process.env) => {
    const [year, month] = asOf.split('-').map(Number);
    const history = salesHistoryStartConfig(env);
    return {
        asOf,
        cycleStart: `${asOf.slice(0, 7)}-01`,
        fyStart: `${month >= 4 ? year : year - 1}-04-01`,
        months3: calendarMonthsBefore(asOf, 3),
        months6: calendarMonthsBefore(asOf, 6),
        months12: calendarMonthsBefore(asOf, 12),
        historyStart: history.configured,
        historyStartState: history.state,
    };
};

export const directorySearchTerms = (q) => {
    const text = String(q || '').trim();
    if (!text) return null;
    const digits = text.replace(/\D/g, '');
    return { exact: text, like: escapedSearch(text), mobile: digits.length >= 10 ? digits.slice(-10) : null };
};

const digitsSql = (column) => `regexp_replace(COALESCE(${column}, ''), '\\D', '', 'g')`;
/** Last 10 mobile digits, the only phone comparison the directory makes (never a merge). */
export const mobileLast10Sql = (column) => `right(${digitsSql(column)}, 10)`;
/** True when a mobile has enough digits to compare at all: the one definition,
 *  shared with crmInsights so the two never drift. */
export const comparableMobileSql = (column) => `length(${digitsSql(column)}) >= 10`;

/* ── Grouped CTEs. `display` restricts to the page keys; otherwise the CTE is
      grouped once and hash-joined to base. `overrides` (W10-02) applies the
      current manual links after the direct source links: an overridden
      record leaves its source customer (anti-join on the small override
      table) and a current manual link adds it to the chosen customer. With
      overrides false the SQL is the source-link-only text. ── */

const BILL_SOURCE_LINK = sourceLinkAppliesSql('bill', 'b.unique_bill_id');
const KITTY_SOURCE_LINK = sourceLinkAppliesSql('kitty_account', 'k.source_record_key');
const MANUAL_BILL = manualLinkSql('bill', 'lo');
const MANUAL_KITTY = manualLinkSql('kitty_account', 'lo');

const billMatchCte = (display, overrides = false) => {
    if (!overrides) {
        return display ? `bill_match AS (
        SELECT b.linked_unique_customer_id AS unique_customer_id,
               to_jsonb((array_agg(jsonb_build_object('unique_bill_id', b.unique_bill_id, 'fy', b.fy_year,
                   'branch_code', b.branch_code, 'invoice_no', b.invoice_no, 'bill_date', b.bill_first_date::text)
                   ORDER BY b.fy_year DESC, b.unique_bill_id))[1:5]) AS matched_bills
          FROM payments.v_bill_net b
         WHERE b.invoice_no = {{q_exact}}::text AND b.linked_unique_customer_id = ANY({{page_keys}}::text[])
         GROUP BY b.linked_unique_customer_id
    )` : `bill_match AS (
        SELECT DISTINCT b.linked_unique_customer_id AS unique_customer_id
          FROM payments.v_bill_net b
         WHERE b.invoice_no = {{q_exact}}::text AND b.linked_unique_customer_id IS NOT NULL
    )`;
    }
    return display ? `bill_match AS (
        SELECT m.unique_customer_id,
               to_jsonb((array_agg(jsonb_build_object('unique_bill_id', m.unique_bill_id, 'fy', m.fy_year,
                   'branch_code', m.branch_code, 'invoice_no', m.invoice_no, 'bill_date', m.bill_first_date::text,
                   'link_method', m.link_method)
                   ORDER BY m.fy_year DESC, m.unique_bill_id))[1:5]) AS matched_bills
          FROM (
            SELECT b.linked_unique_customer_id AS unique_customer_id, b.unique_bill_id, b.fy_year, b.branch_code, b.invoice_no,
                   b.bill_first_date, 'direct'::text AS link_method
              FROM payments.v_bill_net b
             WHERE b.invoice_no = {{q_exact}}::text AND b.linked_unique_customer_id = ANY({{page_keys}}::text[])
               AND ${BILL_SOURCE_LINK}
            UNION ALL
            SELECT lo.unique_customer_id, b.unique_bill_id, b.fy_year, b.branch_code, b.invoice_no, b.bill_first_date, 'manual'::text
              FROM crm.v_customer_link_current lo
              JOIN payments.v_bill_net b ON b.unique_bill_id = lo.entity_key
             WHERE ${MANUAL_BILL} AND b.invoice_no = {{q_exact}}::text AND lo.unique_customer_id = ANY({{page_keys}}::text[])
          ) m
         GROUP BY m.unique_customer_id
    )` : `bill_match AS (
        SELECT b.linked_unique_customer_id AS unique_customer_id
          FROM payments.v_bill_net b
         WHERE b.invoice_no = {{q_exact}}::text AND b.linked_unique_customer_id IS NOT NULL
           AND ${BILL_SOURCE_LINK}
        UNION
        SELECT lo.unique_customer_id
          FROM crm.v_customer_link_current lo
          JOIN payments.v_bill_net b ON b.unique_bill_id = lo.entity_key
         WHERE ${MANUAL_BILL} AND b.invoice_no = {{q_exact}}::text
    )`;
};

const kittyMatchCte = (display, overrides = false) => {
    if (!overrides) {
        return display ? `kitty_match AS (
        SELECT k._branch_id AS branch_id, k.customer_id,
               to_jsonb((array_agg(jsonb_build_object('scheme_account_no', k.scheme_account_no,
                   'scheme_group_id', k.scheme_group_id, 'seen_now', k.seen_now)
                   ORDER BY k.seen_now DESC, k.enrollment_date DESC NULLS LAST, k.source_record_key))[1:5]) AS matched_kitty_accounts
          FROM kitty.scheme_customer_accounts k
         WHERE k.scheme_account_no = {{q_exact}}::text
           AND k._branch_id = ANY({{page_branches}}::int[]) AND k.customer_id = ANY({{page_codes}}::text[])
         GROUP BY k._branch_id, k.customer_id
    )` : `kitty_match AS (
        SELECT DISTINCT k._branch_id AS branch_id, k.customer_id
          FROM kitty.scheme_customer_accounts k
         WHERE k.scheme_account_no = {{q_exact}}::text AND k._branch_id IS NOT NULL
    )`;
    }
    return display ? `kitty_match AS (
        SELECT m.branch_id, m.customer_id,
               to_jsonb((array_agg(jsonb_build_object('scheme_account_no', m.scheme_account_no,
                   'scheme_group_id', m.scheme_group_id, 'seen_now', m.seen_now, 'link_method', m.link_method)
                   ORDER BY m.seen_now DESC, m.enrollment_date DESC NULLS LAST, m.source_record_key))[1:5]) AS matched_kitty_accounts
          FROM (
            SELECT k._branch_id AS branch_id, k.customer_id, k.scheme_account_no, k.scheme_group_id, k.seen_now, k.enrollment_date,
                   k.source_record_key, 'direct'::text AS link_method
              FROM kitty.scheme_customer_accounts k
             WHERE k.scheme_account_no = {{q_exact}}::text
               AND k._branch_id = ANY({{page_branches}}::int[]) AND k.customer_id = ANY({{page_codes}}::text[])
               AND ${KITTY_SOURCE_LINK}
            UNION ALL
            SELECT lo.customer_branch_id, lo.customer_code, k.scheme_account_no, k.scheme_group_id, k.seen_now, k.enrollment_date,
                   k.source_record_key, 'manual'::text
              FROM crm.v_customer_link_current lo
              JOIN kitty.scheme_customer_accounts k ON k.source_record_key = lo.entity_key
             WHERE ${MANUAL_KITTY} AND k.scheme_account_no = {{q_exact}}::text
               AND lo.customer_branch_id = ANY({{page_branches}}::int[]) AND lo.customer_code = ANY({{page_codes}}::text[])
          ) m
         GROUP BY m.branch_id, m.customer_id
    )` : `kitty_match AS (
        SELECT k._branch_id AS branch_id, k.customer_id
          FROM kitty.scheme_customer_accounts k
         WHERE k.scheme_account_no = {{q_exact}}::text AND k._branch_id IS NOT NULL
           AND ${KITTY_SOURCE_LINK}
        UNION
        SELECT lo.customer_branch_id, lo.customer_code
          FROM crm.v_customer_link_current lo
          JOIN kitty.scheme_customer_accounts k ON k.source_record_key = lo.entity_key
         WHERE ${MANUAL_KITTY} AND k.scheme_account_no = {{q_exact}}::text
    )`;
};

/* Linked bills per customer. The COUNT is sale bills only (owner decision
   OQ-14, U209: SALE_BILL_PREDICATE, as in the Customer 360 Bills tab), so the
   directory's bill count equals that tab's. The dates and amounts keep every
   linked record, advance and booking documents included, the same basis as
   Customer 360's "Linked records net" (crmInsights LIFETIME_SQL). A function
   because SALE_BILL_PREDICATE is declared further down this module. */
const directorySaleBillCount = () => `COUNT(*) FILTER (WHERE ${SALE_BILL_PREDICATE})::int`;
const linkedCte = (display, overrides = false) => (overrides ? `linked_bills AS (
        SELECT b.linked_unique_customer_id, b.bill_first_date, b.gross_invoice_amt, b.sales_return_value, b.sale_net_qty, 'direct'::text AS link_method
          FROM payments.v_bill_net b
         WHERE ${display ? 'b.linked_unique_customer_id = ANY({{page_keys}}::text[])' : 'b.linked_unique_customer_id IS NOT NULL'}
           AND ${BILL_SOURCE_LINK}
        UNION ALL
        SELECT lo.unique_customer_id, b.bill_first_date, b.gross_invoice_amt, b.sales_return_value, b.sale_net_qty, 'manual'::text
          FROM crm.v_customer_link_current lo
          JOIN payments.v_bill_net b ON b.unique_bill_id = lo.entity_key
         WHERE ${MANUAL_BILL}${display ? ' AND lo.unique_customer_id = ANY({{page_keys}}::text[])' : ''}
    ), linked AS (
        SELECT b.linked_unique_customer_id AS unique_customer_id, ${directorySaleBillCount()} AS bill_count,
               COUNT(*) FILTER (WHERE b.link_method = 'manual' AND ${SALE_BILL_PREDICATE})::int AS manual_bill_count,
               MIN(b.bill_first_date) AS first_bill, MAX(b.bill_first_date) AS last_bill,
               SUM(b.gross_invoice_amt) AS gross_value, SUM(b.sales_return_value) AS return_value,
               SUM(b.gross_invoice_amt - b.sales_return_value) AS net_value
          FROM linked_bills b
         GROUP BY b.linked_unique_customer_id
    )` : `linked AS (
        SELECT b.linked_unique_customer_id AS unique_customer_id, ${directorySaleBillCount()} AS bill_count,
               MIN(b.bill_first_date) AS first_bill, MAX(b.bill_first_date) AS last_bill,
               SUM(b.gross_invoice_amt) AS gross_value, SUM(b.sales_return_value) AS return_value,
               SUM(b.gross_invoice_amt - b.sales_return_value) AS net_value
          FROM payments.v_bill_net b
         WHERE ${display ? 'b.linked_unique_customer_id = ANY({{page_keys}}::text[])' : 'b.linked_unique_customer_id IS NOT NULL'}
         GROUP BY b.linked_unique_customer_id
    )`);

/* Kitty status per showroom customer: active when a current snapshot row is
   actionable, closed_only when every retained row has a close date,
   snapshot_only otherwise, none (in the select) when no row exists. */
const kittyCte = (display, overrides = false) => {
    const directWhere = display ? 'k._branch_id = ANY({{page_branches}}::int[]) AND k.customer_id = ANY({{page_codes}}::text[])' : 'k._branch_id IS NOT NULL';
    if (!overrides) {
        return `kitty AS (
        SELECT k._branch_id AS branch_id, k.customer_id, COUNT(*)::int AS kitty_accounts,
               COUNT(*) FILTER (WHERE k.seen_now AND k.is_actionable)::int AS kitty_active_accounts,
               CASE WHEN bool_or(k.seen_now AND k.is_actionable) THEN 'active'
                    WHEN bool_and(k.account_close_date IS NOT NULL) THEN 'closed_only'
                    ELSE 'snapshot_only' END AS kitty_status
          FROM kitty.scheme_customer_accounts k
         WHERE ${directWhere}
         GROUP BY k._branch_id, k.customer_id
    )`;
    }
    return `kitty_effective AS (
        SELECT k._branch_id AS branch_id, k.customer_id, k.seen_now, k.is_actionable, k.account_close_date, 'direct'::text AS link_method
          FROM kitty.scheme_customer_accounts k
         WHERE ${directWhere}
           AND ${KITTY_SOURCE_LINK}
        UNION ALL
        SELECT lo.customer_branch_id, lo.customer_code, k.seen_now, k.is_actionable, k.account_close_date, 'manual'::text
          FROM crm.v_customer_link_current lo
          JOIN kitty.scheme_customer_accounts k ON k.source_record_key = lo.entity_key
         WHERE ${MANUAL_KITTY}${display ? ' AND lo.customer_branch_id = ANY({{page_branches}}::int[]) AND lo.customer_code = ANY({{page_codes}}::text[])' : ''}
    ), kitty AS (
        SELECT k.branch_id, k.customer_id, COUNT(*)::int AS kitty_accounts,
               COUNT(*) FILTER (WHERE k.seen_now AND k.is_actionable)::int AS kitty_active_accounts,
               COUNT(*) FILTER (WHERE k.link_method = 'manual')::int AS manual_kitty_accounts,
               CASE WHEN bool_or(k.seen_now AND k.is_actionable) THEN 'active'
                    WHEN bool_and(k.account_close_date IS NOT NULL) THEN 'closed_only'
                    ELSE 'snapshot_only' END AS kitty_status
          FROM kitty_effective k
         GROUP BY k.branch_id, k.customer_id
    )`;
};

const tasksCte = (display) => `tasks AS (
        SELECT t.customer_id, MIN(t.due_at) AS next_task_due_at, COUNT(*)::int AS open_tasks,
               COUNT(*) FILTER (WHERE t.due_at < NOW())::int AS overdue_tasks
          FROM crm.customer_tasks t
         WHERE t.task_state NOT IN ('completed', 'cancelled')${display ? '\n           AND t.customer_id = ANY({{page_ids}}::bigint[])' : ''}
         GROUP BY t.customer_id
    )`;

/* Latest event of every scheme task. Callbacks come only from the current
   monthly register: earlier registers are read-only history, so their old
   follow-up dates are never listed as open or overdue callbacks. The last
   outcome looks at every register. */
const schemeCtes = (display, { callbacks, outcome }) => [
    `scheme_latest AS (
        SELECT DISTINCT ON (e.task_id) t.branch_id, t.customer_id, t.cycle_month, e.call_status, e.follow_up_date, e.created_at
          FROM crm.scheme_call_events e
          JOIN crm.scheme_call_tasks t ON t.id = e.task_id${display ? '\n         WHERE t.branch_id = ANY({{page_branches}}::int[]) AND t.customer_id = ANY({{page_codes}}::text[])' : ''}
         ORDER BY e.task_id, e.created_at DESC, e.id DESC
    )`,
    callbacks && `scheme_callback AS (
        SELECT branch_id, customer_id, MIN(follow_up_date) AS next_scheme_callback_date
          FROM scheme_latest
         WHERE cycle_month = {{cycle_start}}::date AND call_status IN ${SCHEME_CALLBACK_STATUSES_SQL} AND follow_up_date IS NOT NULL
         GROUP BY branch_id, customer_id
    )`,
    outcome && `scheme_outcome AS (
        SELECT DISTINCT ON (branch_id, customer_id) branch_id, customer_id, call_status, created_at
          FROM scheme_latest
         ORDER BY branch_id, customer_id, created_at DESC
    )`,
].filter(Boolean);

const callLatestCte = (display) => `call_latest AS (
        SELECT DISTINCT ON (l.customer_id) l.customer_id, l.business_outcome, l.attempt_at
          FROM crm.customer_calls l${display ? '\n         WHERE l.customer_id = ANY({{page_ids}}::bigint[])' : ''}
         ORDER BY l.customer_id, l.attempt_at DESC, l.id DESC
    )`;

const occasionsCte = (display) => `occasions AS (
        SELECT cu.id,
               crm.next_occurrence(COALESCE(cu.corrected_birthday, cu.birthday), {{today}}::date) AS next_birthday,
               crm.next_occurrence(COALESCE(cu.corrected_anniversary, cu.anniversary), {{today}}::date) AS next_anniversary
          FROM crm.customers cu
         WHERE ${display ? 'cu.id = ANY({{page_ids}}::bigint[])' : 'cu.id IN (SELECT id FROM base)'}
    )`;

/* Next callback: the earliest open follow-up task (timestamp) or current-register
   scheme callback (a DATE, compared at 00:00 IST). Its state buckets the
   customer: overdue (an open task past due, or a scheme date before today),
   due_today, scheduled (later), none. */
const callbackSql = (x, available) => {
    const due = available.tasks ? 'tk.next_task_due_at' : 'NULL::timestamptz';
    const overdue = available.tasks ? 'tk.overdue_tasks' : 'NULL::int';
    const schemeDate = 'sc.next_scheme_callback_date';
    const schemeAt = `(${schemeDate}::timestamp AT TIME ZONE 'Asia/Kolkata')`;
    return {
        key: `LEAST(${due}, ${schemeAt})`,
        state: `CASE WHEN ${due} IS NULL AND ${schemeDate} IS NULL THEN 'none'
                WHEN COALESCE(${overdue}, 0) > 0 OR ${schemeDate} < {{today}}::date THEN 'overdue'
                WHEN ${due} < (({{today}}::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata') OR ${schemeDate} = {{today}}::date THEN 'due_today'
                ELSE 'scheduled' END`,
        source: `CASE WHEN ${due} IS NULL AND ${schemeDate} IS NULL THEN NULL
                WHEN ${schemeDate} IS NULL OR ${due} <= ${schemeAt} THEN 'follow_up' ELSE 'scheme_calling' END`,
        joins: [
            available.tasks && `LEFT JOIN tasks tk ON tk.customer_id = ${x}.id`,
            `LEFT JOIN scheme_callback sc ON sc.branch_id = ${x}.branch_id AND sc.customer_id = ${x}.customer_id`,
        ].filter(Boolean),
    };
};

/* Last outcome: the later of the latest follow-up call attempt and the latest
   scheme call event, labelled with its source. */
const outcomeSql = (x, available) => {
    const at = available.calls ? 'cl.attempt_at' : 'NULL::timestamptz';
    const value = available.calls ? 'cl.business_outcome' : 'NULL::text';
    const followUpWins = `so.created_at IS NULL OR ${at} >= so.created_at`;
    const none = `${at} IS NULL AND so.created_at IS NULL`;
    return {
        outcome: `CASE WHEN ${none} THEN NULL WHEN ${followUpWins} THEN ${value} ELSE so.call_status END`,
        source: `CASE WHEN ${none} THEN NULL WHEN ${followUpWins} THEN 'follow_up' ELSE 'scheme_calling' END`,
        at: `GREATEST(${at}, so.created_at)`,
        joins: [
            available.calls && `LEFT JOIN call_latest cl ON cl.customer_id = ${x}.id`,
            `LEFT JOIN scheme_outcome so ON so.branch_id = ${x}.branch_id AND so.customer_id = ${x}.customer_id`,
        ].filter(Boolean),
    };
};

const occasionSql = (o) => ({
    date: `LEAST(${o}.next_birthday, ${o}.next_anniversary)`,
    type: `CASE WHEN ${o}.next_birthday IS NULL AND ${o}.next_anniversary IS NULL THEN NULL
                WHEN ${o}.next_birthday = ${o}.next_anniversary THEN 'birthday_and_anniversary'
                WHEN ${o}.next_anniversary IS NULL OR ${o}.next_birthday < ${o}.next_anniversary THEN 'birthday'
                ELSE 'anniversary' END`,
    days: `(LEAST(${o}.next_birthday, ${o}.next_anniversary) - {{today}}::date)`,
});

/* `contactSubstring` false (a masked viewer): mobile and email match only as
   the full last 10 digits or the exact address, never by substring. */
const MATCH_RANK_ARMS = (search, { contactSubstring = true } = {}) => {
    const mobile = search.mobile ? `${mobileLast10Sql('c.mobile')} = {{q_mobile}}::text` : 'FALSE';
    return {
        exact: 'c.customer_id = {{q_exact}}::text OR bm.unique_customer_id IS NOT NULL OR km.customer_id IS NOT NULL',
        contact: `${mobile} OR lower(c.email) = lower({{q_exact}}::text)`,
        text: contactSubstring
            ? `c.customer_name ILIKE {{q_like}}::text OR c.customer_id ILIKE {{q_like}}::text
               OR c.mobile ILIKE {{q_like}}::text OR c.email ILIKE {{q_like}}::text`
            : 'c.customer_name ILIKE {{q_like}}::text OR c.customer_id ILIKE {{q_like}}::text',
        type: `CASE WHEN c.customer_id = {{q_exact}}::text THEN 'customer_code'
                    WHEN bm.unique_customer_id IS NOT NULL THEN 'bill'
                    WHEN km.customer_id IS NOT NULL THEN 'kitty_account'
                    WHEN ${mobile} THEN 'mobile'
                    WHEN lower(c.email) = lower({{q_exact}}::text) THEN 'email'
                    ELSE 'text' END`,
    };
};

/**
 * Statement 1: the page of customer keys with total and exact-match counts
 * (window counts over the filtered set). `scope` is a customerScope result on
 * alias c numbered from $1. `contactSubstring` false limits contact search to
 * exact values (masked viewers). `linkOverrides` false reads source links
 * only (the override migration is not applied). Returns { sql, params, needs }.
 */
export const buildDirectoryPageStatement = ({
    filters, scope, clock, available = { tasks: true, calls: true }, page = 1, contactSubstring = true, linkOverrides = true,
}) => {
    const search = directorySearchTerms(filters.q);
    const needs = directoryNeeds(filters);
    const fixed = [...scope.params];
    const ctes = [];
    const baseWhere = [scope.sql];
    if (filters.branchIds.length) baseWhere.push('c.branch_id = ANY({{branch_ids}}::int[])');
    if (filters.owner === 'unassigned') baseWhere.push('c.rso_emp_code IS NULL');
    else if (filters.owner !== null) baseWhere.push('c.rso_emp_code = {{owner}}::int');
    let rank = 'NULL::int';
    let type = 'NULL::text';
    let searchJoins = '';
    if (search) {
        const arms = MATCH_RANK_ARMS(search, { contactSubstring });
        ctes.push(billMatchCte(false, linkOverrides), kittyMatchCte(false, linkOverrides));
        searchJoins = `
          LEFT JOIN bill_match bm ON bm.unique_customer_id = c.unique_customer_id
          LEFT JOIN kitty_match km ON km.branch_id = c.branch_id AND km.customer_id = c.customer_id`;
        baseWhere.push(`(${arms.exact} OR ${arms.contact} OR ${arms.text})`);
        rank = `CASE WHEN ${arms.exact} THEN 0 WHEN ${arms.contact} THEN 1 ELSE 2 END`;
        type = arms.type;
    }
    ctes.push(`base AS (
        SELECT c.id, c.unique_customer_id, c.branch_id, c.customer_id, c.customer_name, c.created_date,
               ${rank} AS match_rank, ${type} AS match_type
          FROM crm.v_customers c${searchJoins}
         WHERE ${baseWhere.join('\n           AND ')}
    )`);

    const columns = ['b.id', 'b.unique_customer_id', 'b.branch_id', 'b.customer_id', 'b.customer_name', 'b.match_rank', 'b.match_type'];
    const joins = [];
    const where = [];
    if (needs.purchase) {
        fixed.push(clock.asOf, clock.months3, clock.months6, clock.months12);
        const n = scope.params.length;
        const [asOf, m3, m6, m12] = [1, 2, 3, 4].map((offset) => `$${n + offset}`);
        ctes.push(`roster AS (
        -- HISTORICAL join (no is_active filter): a closed showroom's past bills stay in purchase
        -- history, as in the Customer MIS roster and qualifiedBillsSql. Only listed showrooms are read.
        SELECT r.id, r.code, r.active_since FROM core.v_active_branches r
         WHERE r.id IN (SELECT DISTINCT branch_id FROM base)
    )`, purchaseHistoryCtesForRoster({ rosterCte: 'roster', asOfParam: asOf, linkOverrides }), `purchase AS (
        -- U202: a bill a current manual link gives this customer ('manual') counts like a direct one.
        SELECT q.unique_customer_id, COUNT(*)::int AS eligible_bill_count,
               MIN(q.purchase_date) AS first_qualifying_purchase, MAX(q.purchase_date) AS last_qualifying_purchase,
               SUM(q.net_amount) AS eligible_net
          FROM qualified_bills q
         WHERE ${linkOverrides ? `q.link_state IN ${LINKED_BILL_STATES_SQL}` : "q.link_state = 'direct'"}
         GROUP BY q.unique_customer_id
    )`, `heal_gaps AS (
        -- salesCoverageGapSql per showroom: coverage is incomplete for a customer when a pending or stuck
        -- sales heal cell falls on or after their creation date, i.e. last_gap >= created_date.
        SELECT hq.branch_code, MAX(hq.sale_date) AS last_gap
          FROM sales.branch_heal_queue hq
         WHERE hq.status IN ('pending', 'stuck')
         GROUP BY hq.branch_code
    )`);
        joins.push('LEFT JOIN purchase p ON p.unique_customer_id = b.unique_customer_id',
            'LEFT JOIN roster r ON r.id = b.branch_id', 'LEFT JOIN heal_gaps g ON g.branch_code = r.code');
        columns.push('p.last_qualifying_purchase', 'p.eligible_net', 'COALESCE(p.eligible_bill_count, 0) AS eligible_bill_count',
            `CASE WHEN p.first_qualifying_purchase IS NULL THEN 'unknown'
                  WHEN p.first_qualifying_purchase < {{cohort_from}}::date THEN 'existing'
                  ELSE 'first_observed' END AS cohort`,
            `${inactivityBucketSql({
                lastPurchase: 'p.last_qualifying_purchase',
                createdDate: 'b.created_date',
                historyStart: 'CASE WHEN r.active_since IS NULL OR {{history_start}}::date IS NULL THEN NULL ELSE GREATEST(r.active_since, {{history_start}}::date) END',
                coverageComplete: '(g.last_gap IS NULL OR g.last_gap < b.created_date)',
                asOfParam: asOf, months3Param: m3, months6Param: m6, months12Param: m12,
            })} AS inactivity_bucket`);
        if (filters.cohort !== 'all') where.push('s.cohort = {{cohort}}::text');
        if (filters.inactivity !== 'all') where.push('s.inactivity_bucket = {{inactivity}}::text');
    }
    if (needs.linked) {
        ctes.push(linkedCte(false, linkOverrides));
        joins.push('LEFT JOIN linked l ON l.unique_customer_id = b.unique_customer_id');
        // COALESCE as the pre-W4-05 LATERAL did, so the linked-bill sorts order customers identically.
        columns.push('l.last_bill', 'COALESCE(l.gross_value, 0) AS gross_value', 'COALESCE(l.bill_count, 0) AS bill_count');
    }
    if (needs.kitty) {
        ctes.push(kittyCte(false, linkOverrides));
        joins.push('LEFT JOIN kitty k ON k.branch_id = b.branch_id AND k.customer_id = b.customer_id');
        columns.push("COALESCE(k.kitty_status, 'none') AS kitty_status");
        where.push('s.kitty_status = {{kitty_status}}::text');
    }
    if (needs.callbacks || needs.outcome) {
        if (needs.callbacks && available.tasks) ctes.push(tasksCte(false));
        ctes.push(...schemeCtes(false, { callbacks: needs.callbacks, outcome: needs.outcome }));
    }
    if (needs.callbacks) {
        const callback = callbackSql('b', available);
        joins.push(...callback.joins);
        columns.push(`${callback.key} AS next_callback_key`, `${callback.state} AS callback_state`);
        if (filters.callback !== 'all') where.push('s.callback_state = {{callback}}::text');
    }
    if (needs.outcome) {
        if (available.calls) ctes.push(callLatestCte(false));
        const outcome = outcomeSql('b', available);
        joins.push(...outcome.joins);
        columns.push(`${outcome.outcome} AS last_outcome`);
        where.push(filters.outcome === 'none' ? 's.last_outcome IS NULL' : 's.last_outcome = {{outcome}}::text');
    }
    if (needs.occasion) {
        ctes.push(occasionsCte(false));
        const occasion = occasionSql('o');
        joins.push('LEFT JOIN occasions o ON o.id = b.id');
        columns.push(`${occasion.date} AS next_occasion_date`, `${occasion.days} AS days_until`);
        if (filters.occasion !== 'all') where.push('s.days_until BETWEEN 0 AND {{occasion_days}}::int');
    }
    const sort = SEGMENT_SORT_COLUMNS[filters.sort];
    const direction = filters.dir === 'desc' ? 'DESC' : 'ASC';
    const text = `WITH ${ctes.join(',\n    ')},
    segments AS (
        SELECT ${columns.join(',\n               ')}
          FROM base b${joins.length ? `\n          ${joins.join('\n          ')}` : ''}
    )
    SELECT s.id, s.unique_customer_id, s.branch_id, s.customer_id, s.match_rank, s.match_type,
           COUNT(*) OVER ()::int AS total_count,
           COUNT(*) FILTER (WHERE s.match_rank = 0) OVER ()::int AS exact_count
      FROM segments s
     WHERE ${where.length ? where.join('\n       AND ') : 'TRUE'}
     ORDER BY ${search ? 's.match_rank, ' : ''}${sort} ${direction} NULLS LAST, s.unique_customer_id
     LIMIT {{page_limit}} OFFSET {{page_offset}}`;
    const bound = bindNamed(text, {
        q_exact: search?.exact ?? null,
        q_like: search?.like ?? null,
        q_mobile: search?.mobile ?? null,
        branch_ids: filters.branchIds,
        owner: typeof filters.owner === 'number' ? filters.owner : null,
        today: clock.asOf,
        cycle_start: clock.cycleStart,
        cohort_from: clock.fyStart,
        history_start: clock.historyStart,
        cohort: filters.cohort,
        inactivity: filters.inactivity,
        kitty_status: filters.kittyStatus,
        callback: filters.callback,
        outcome: filters.outcome,
        occasion_days: OCCASION_DAYS[filters.occasion] ?? null,
        page_limit: PAGINATION_PAGE_SIZE,
        page_offset: (page - 1) * PAGINATION_PAGE_SIZE,
    }, fixed);
    return { ...bound, needs };
};

/**
 * Statement 2: display figures for the page keys (at most 15), in page order.
 * `otherScope` is a customerScope on alias o numbered from $1: shared-mobile
 * counts only count records the viewer may open. `linkOverrides` adds the
 * manual links (and their counts); `contactColumns` false leaves the
 * do-not-contact state out (crm-schema.sql not re-applied yet).
 */
export const buildDirectoryDisplayStatement = ({
    rows, filters, otherScope, clock, available = { tasks: true, calls: true }, linkOverrides = true, contactColumns = true,
}) => {
    const search = directorySearchTerms(filters.q);
    const callback = callbackSql('x', available);
    const outcome = outcomeSql('x', available);
    const occasion = occasionSql('o');
    const ctes = [
        `page AS (
        SELECT p.unique_customer_id, p.ord
          FROM unnest({{page_keys}}::text[]) WITH ORDINALITY AS p(unique_customer_id, ord)
    )`,
        `page_customers AS (
        SELECT c.id, c.unique_customer_id, c.customer_id, c.customer_name, c.branch_id, c.branch_code, c.branch_name,
               c.mobile, c.email, c.rso_name, c.rso_emp_code, c.created_date, c.last_synced_at, c.kitty, p.ord
          FROM page p
          JOIN crm.v_customers c ON c.unique_customer_id = p.unique_customer_id
    )`,
        linkedCte(true, linkOverrides), kittyCte(true, linkOverrides),
        available.tasks && tasksCte(true),
        ...schemeCtes(true, { callbacks: true, outcome: true }),
        available.calls && callLatestCte(true),
        occasionsCte(true),
        search && billMatchCte(true, linkOverrides),
        search && kittyMatchCte(true, linkOverrides),
        `shared_mobile AS (
        SELECT x.id, COUNT(o.id)::int AS shared_mobile_records
          FROM page_customers x
          JOIN crm.v_customers o
            ON ${comparableMobileSql('x.mobile')}
           AND ${mobileLast10Sql('o.mobile')} = ${mobileLast10Sql('x.mobile')}
           AND o.id <> x.id
         WHERE ${otherScope.sql}
         GROUP BY x.id
    )`,
    ].filter(Boolean);
    const joins = [
        'LEFT JOIN linked l ON l.unique_customer_id = x.unique_customer_id',
        'LEFT JOIN kitty k ON k.branch_id = x.branch_id AND k.customer_id = x.customer_id',
        ...callback.joins, ...outcome.joins,
        'LEFT JOIN occasions o ON o.id = x.id',
        'LEFT JOIN shared_mobile sm ON sm.id = x.id',
        search && 'LEFT JOIN bill_match bm ON bm.unique_customer_id = x.unique_customer_id',
        search && 'LEFT JOIN kitty_match km ON km.branch_id = x.branch_id AND km.customer_id = x.customer_id',
        contactColumns && 'LEFT JOIN crm.customers cu ON cu.id = x.id',
        '-- HISTORICAL lookup (no is_active filter): a closed showroom keeps its history start and heal cells.',
        'LEFT JOIN core.v_active_branches r ON r.id = x.branch_id',
    ].filter(Boolean);
    const text = `WITH ${ctes.join(',\n    ')}
    SELECT x.id, x.unique_customer_id, x.customer_id, x.customer_name, x.branch_id, x.branch_code, x.branch_name,
           x.mobile, x.email, x.rso_name, x.rso_emp_code, x.created_date::text AS created_date, x.last_synced_at, x.kitty,
           COALESCE(l.bill_count, 0) AS bill_count, l.first_bill::text AS first_bill, l.last_bill::text AS last_bill,
           COALESCE(l.gross_value, 0) AS gross_value, COALESCE(l.return_value, 0) AS return_value, COALESCE(l.net_value, 0) AS net_value,
           ${linkOverrides ? 'COALESCE(l.manual_bill_count, 0)' : 'NULL::int'} AS manual_bill_count,
           COALESCE(k.kitty_status, 'none') AS kitty_status, COALESCE(k.kitty_accounts, 0) AS kitty_accounts,
           COALESCE(k.kitty_active_accounts, 0) AS kitty_active_accounts,
           ${linkOverrides ? 'COALESCE(k.manual_kitty_accounts, 0)' : 'NULL::int'} AS manual_kitty_accounts,
           ${contactRestrictionJsonSql('cu', contactColumns)} AS contact_restriction,
           ${available.tasks ? 'COALESCE(tk.open_tasks, 0)' : 'NULL::int'} AS open_tasks,
           ${available.tasks ? 'COALESCE(tk.overdue_tasks, 0)' : 'NULL::int'} AS overdue_tasks,
           ${available.tasks ? 'tk.next_task_due_at' : 'NULL::timestamptz'} AS next_task_due_at,
           sc.next_scheme_callback_date::text AS next_scheme_callback_date,
           ${callback.key} AS next_callback_at, ${callback.state} AS callback_state, ${callback.source} AS next_callback_source,
           ${outcome.outcome} AS last_outcome, ${outcome.source} AS last_outcome_source, ${outcome.at} AS last_outcome_at,
           o.next_birthday::text AS next_birthday, o.next_anniversary::text AS next_anniversary,
           ${occasion.date}::text AS next_occasion_date, ${occasion.type} AS next_occasion_type, ${occasion.days} AS days_until,
           r.active_since::text AS history_active_since,
           ${salesCoverageGapSql({ branchCodeExpr: 'r.code', fromDateExpr: 'x.created_date' })} AS coverage_gap,
           CASE WHEN ${comparableMobileSql('x.mobile')} THEN COALESCE(sm.shared_mobile_records, 0) END AS shared_mobile_records,
           ${search ? 'bm.matched_bills, km.matched_kitty_accounts' : 'NULL::jsonb AS matched_bills, NULL::jsonb AS matched_kitty_accounts'}
      FROM page_customers x
      ${joins.join('\n      ')}
     ORDER BY x.ord`;
    return bindNamed(text, {
        page_keys: rows.map((row) => row.unique_customer_id),
        page_ids: rows.map((row) => Number(row.id)),
        page_branches: [...new Set(rows.map((row) => Number(row.branch_id)))],
        page_codes: [...new Set(rows.map((row) => row.customer_id))],
        q_exact: search?.exact ?? null,
        today: clock.asOf,
        cycle_start: clock.cycleStart,
    }, otherScope.params);
};

const pageEnvelope = (rows, total, page) => ({
    rows,
    total: Number(total),
    page,
    perPage: PAGINATION_PAGE_SIZE,
    pages: Math.ceil(Number(total) / PAGINATION_PAGE_SIZE),
});

/* A clamped page: out-of-range requests land on the last page (page 1 when empty). */
const clampedPage = (total, requestedPage) => {
    const requested = operationalPagination({ page: requestedPage });
    return Math.min(requested.page, Math.max(1, Math.ceil(total / requested.perPage)));
};

/* Purchase-based filters and sorts (cohort, inactivity, last_purchase,
   eligible_net, eligible_bills) group the shared MIS purchase definition over
   every scoped customer. PostgreSQL estimates that grouped CTE at about one
   row (its computed bill key defeats the statistics) and nested-loops it
   against base: 254 s on the 50k-customer / 200k-bill loopback fixture.
   Hash joins, set only inside this one READ ONLY transaction, return the same
   page in about 6-8 s there (customer-360-audit.md). Every other directory
   statement keeps the default planner and the shared pool. */
export const PURCHASE_SEGMENT_PLANNER_SETTINGS = Object.freeze(['SET LOCAL enable_nestloop = off', 'SET LOCAL enable_mergejoin = off']);
const readPageStatement = async (statement) => {
    if (!statement.needs.purchase) return (await pool.query(statement.sql, statement.params)).rows;
    const client = await pool.connect();
    try {
        await client.query('BEGIN READ ONLY');
        for (const setting of PURCHASE_SEGMENT_PLANNER_SETTINGS) await client.query(setting);
        const { rows } = await client.query(statement.sql, statement.params);
        await client.query('COMMIT');
        return rows;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
};

/* A missing optional workflow table (42P01) drops its CTEs and the read is
   retried; the response then says storage_not_configured for that part. */
const withoutMissingWorkflowTables = async (available, uses, run) => {
    for (;;) {
        try {
            return await run();
        } catch (error) {
            if (available.tasks && uses.tasks && isMissingCustomerTasks(error)) { available.tasks = false; continue; }
            if (available.calls && uses.calls && isMissingRelation(error, 'customer_calls')) { available.calls = false; continue; }
            throw error;
        }
    }
};

/* W1-05 decision (recorded in customer-360-audit.md): a deactivated or unknown
   showroom is not a directory filter. The selector offers is_active = TRUE
   showrooms only, and a stale or typed id is a 400 instead of a silent
   historical list. A closed showroom's customers stay under All showrooms. */
export const INACTIVE_SHOWROOM_MESSAGE = 'Choose active showrooms only. Customers of a closed showroom stay listed under All showrooms.';
const assertActiveShowrooms = async (branchIds) => {
    if (!branchIds.length) return;
    const { rows } = await pool.query(`
        SELECT id FROM core.v_active_branches
         WHERE is_active = TRUE AND id = ANY($1::int[])`, [branchIds]);
    if (rows.length !== branchIds.length) fail(INACTIVE_SHOWROOM_MESSAGE);
};

/* Bills whose invoice number equals the search yet link to no directory
   customer: sale lines without a payment document, ambiguous or blank customer
   IDs, or a customer ID missing from the customer master. Read by branch +
   invoice (idx_sales_invno, ix_pay_bill_net_invoice). Showroom-scoped viewers
   see their showrooms only; an own-customers scope gets none. */
export const UNLINKED_BILL_LIMIT = 10;
/* With link overrides (W10-02): a bill with a current manual link is found
   through its customer instead, and a bill an administrator unlinked is
   listed as manually_unlinked. */
export const unlinkedBillMatchesSql = (overrides) => (overrides ? `
        WITH sales_bills AS (
            SELECT DISTINCT (CASE WHEN EXTRACT(MONTH FROM s.sale_date) >= 4 THEN EXTRACT(YEAR FROM s.sale_date)::int
                                  ELSE EXTRACT(YEAR FROM s.sale_date)::int - 1 END) AS fy_year,
                   s._branch_id AS branch_id, s.invno AS invoice_no
              FROM sales.transactions s
             WHERE s.invno = $1 AND s._branch_id IS NOT NULL
               AND (cardinality($2::int[]) = 0 OR s._branch_id = ANY($2::int[]))
        ), payment_bills AS (
            SELECT b.unique_bill_id, b.fy_year, b._branch_id AS branch_id, b.invoice_no, b.customer_identity_count, b.linked_unique_customer_id
              FROM payments.v_bill_net b
             WHERE b.invoice_no = $1 AND b._branch_id IS NOT NULL
               AND (cardinality($2::int[]) = 0 OR b._branch_id = ANY($2::int[]))
        ), bills AS (
            SELECT COALESCE(p.fy_year, s.fy_year) AS fy_year, COALESCE(p.branch_id, s.branch_id) AS branch_id,
                   COALESCE(p.invoice_no, s.invoice_no) AS invoice_no,
                   CASE WHEN lo.action = 'link' THEN NULL
                        WHEN lo.action = 'unlink' THEN 'manually_unlinked'
                        WHEN p.branch_id IS NULL THEN 'sales_only'
                        WHEN p.customer_identity_count > 1 THEN 'ambiguous'
                        WHEN p.customer_identity_count = 0 THEN 'blank_customer'
                        WHEN cu.id IS NULL THEN 'customer_not_in_master' END AS reason
              FROM sales_bills s
              FULL JOIN payment_bills p ON p.fy_year = s.fy_year AND p.branch_id = s.branch_id AND p.invoice_no = s.invoice_no
              LEFT JOIN crm.customers cu ON cu.unique_customer_id = p.linked_unique_customer_id
              LEFT JOIN crm.v_customer_link_current lo ON lo.entity_type = 'bill' AND lo.entity_key = p.unique_bill_id
        )
        SELECT bl.fy_year, bl.branch_id, r.code AS branch_code, bl.invoice_no, bl.reason, COUNT(*) OVER ()::int AS total
          FROM bills bl
          -- HISTORICAL lookup (no is_active filter): a closed showroom's bill still names its showroom.
          LEFT JOIN core.v_active_branches r ON r.id = bl.branch_id
         WHERE bl.reason IS NOT NULL
         ORDER BY bl.fy_year DESC, r.code NULLS LAST, bl.branch_id
         LIMIT ${UNLINKED_BILL_LIMIT}` : UNLINKED_BILL_MATCHES_SQL);
export const UNLINKED_BILL_MATCHES_SQL = `
        WITH sales_bills AS (
            SELECT DISTINCT (CASE WHEN EXTRACT(MONTH FROM s.sale_date) >= 4 THEN EXTRACT(YEAR FROM s.sale_date)::int
                                  ELSE EXTRACT(YEAR FROM s.sale_date)::int - 1 END) AS fy_year,
                   s._branch_id AS branch_id, s.invno AS invoice_no
              FROM sales.transactions s
             WHERE s.invno = $1 AND s._branch_id IS NOT NULL
               AND (cardinality($2::int[]) = 0 OR s._branch_id = ANY($2::int[]))
        ), payment_bills AS (
            SELECT b.fy_year, b._branch_id AS branch_id, b.invoice_no, b.customer_identity_count, b.linked_unique_customer_id
              FROM payments.v_bill_net b
             WHERE b.invoice_no = $1 AND b._branch_id IS NOT NULL
               AND (cardinality($2::int[]) = 0 OR b._branch_id = ANY($2::int[]))
        ), bills AS (
            SELECT COALESCE(p.fy_year, s.fy_year) AS fy_year, COALESCE(p.branch_id, s.branch_id) AS branch_id,
                   COALESCE(p.invoice_no, s.invoice_no) AS invoice_no,
                   CASE WHEN p.branch_id IS NULL THEN 'sales_only'
                        WHEN p.customer_identity_count > 1 THEN 'ambiguous'
                        WHEN p.customer_identity_count = 0 THEN 'blank_customer'
                        WHEN cu.id IS NULL THEN 'customer_not_in_master' END AS reason
              FROM sales_bills s
              FULL JOIN payment_bills p ON p.fy_year = s.fy_year AND p.branch_id = s.branch_id AND p.invoice_no = s.invoice_no
              LEFT JOIN crm.customers cu ON cu.unique_customer_id = p.linked_unique_customer_id
        )
        SELECT bl.fy_year, bl.branch_id, r.code AS branch_code, bl.invoice_no, bl.reason, COUNT(*) OVER ()::int AS total
          FROM bills bl
          -- HISTORICAL lookup (no is_active filter): a closed showroom's bill still names its showroom.
          LEFT JOIN core.v_active_branches r ON r.id = bl.branch_id
         WHERE bl.reason IS NOT NULL
         ORDER BY bl.fy_year DESC, r.code NULLS LAST, bl.branch_id
         LIMIT ${UNLINKED_BILL_LIMIT}`;

const unlinkedBillMatches = async ({ q, filters, accessScope, user, linkOverrides = false }) => {
    let branchIds = filters.branchIds;
    if (accessScope === 'authorized_showrooms') {
        const own = positiveBranchIds(user);
        branchIds = branchIds.length ? branchIds.filter((id) => own.includes(id)) : own;
        if (!branchIds.length) return { status: 'ok', count: 0, bills: [] };
    } else if (accessScope !== 'full_business') {
        return { status: 'not_available_for_scope', count: null, bills: null };
    }
    try {
        const { rows } = await pool.query(unlinkedBillMatchesSql(linkOverrides), [q, branchIds]);
        return {
            status: 'ok',
            count: rows.length ? Number(rows[0].total) : 0,
            bills: rows.map(({ total, ...bill }) => bill),
            limit: UNLINKED_BILL_LIMIT,
        };
    } catch (error) {
        // Missing override storage is not a failed lookup: withLinkOverrides reruns on source links.
        if (linkOverrides && isMissingLinkOverrides(error)) throw error;
        console.warn(`[crm-directory] unlinked bill lookup failed: ${error.message}`);
        return { status: 'failed', count: null, bills: null };
    }
};

const cohortOf = (firstPurchase, fyStart) => {
    if (!firstPurchase) return 'unknown';
    return firstPurchase < fyStart ? 'existing' : 'first_observed';
};

export const directory = async ({ user, page: requestedPage, ...input } = {}) => {
    customerScope(user);
    const filters = parseDirectoryFilters(input);
    const clock = directoryClock();
    const needs = directoryNeeds(filters);
    const masked = contactMasked(user);
    await assertActiveShowrooms(filters.branchIds);
    const available = { tasks: true, calls: true };
    const firstPage = operationalPagination({ page: requestedPage }).page;
    const search = directorySearchTerms(filters.q);
    let contactConfigured = true;

    /* Every statement of one read uses the same link basis: a missing
       override table reruns the whole read on source links only. */
    const read = async (linkOverrides) => {
        const listed = await withCustomerScope(user, { alias: 'c', start: 1 }, (scope) => withoutMissingWorkflowTables(
            available, { tasks: needs.callbacks, calls: needs.outcome }, async () => {
                const readPage = (page) => readPageStatement(buildDirectoryPageStatement({
                    filters, scope, clock, available, page, contactSubstring: !masked, linkOverrides,
                }));
                let page = firstPage;
                let rows = await readPage(page);
                let head = rows[0];
                if (!rows.length && page > 1) {
                    // Out of range: learn the total from page 1, then land on the last page.
                    const probe = await readPage(1);
                    head = probe[0];
                    page = clampedPage(Number(head?.total_count || 0), page);
                    rows = page === 1 ? probe : await readPage(page);
                }
                return {
                    rows,
                    page,
                    total: Number(head?.total_count || 0),
                    exact: Number(head?.exact_count || 0),
                    access_scope: scope.access_scope,
                };
            }));

        const keys = listed.rows.map((row) => row.unique_customer_id);
        const [display, purchase, freshness, unlinked] = await Promise.all([
            listed.rows.length
                ? withContactColumns((contactColumns) => withCustomerScope(user, { alias: 'o', start: 1 }, (otherScope) => withoutMissingWorkflowTables(
                    available, { tasks: true, calls: true }, async () => {
                        const statement = buildDirectoryDisplayStatement({
                            rows: listed.rows, filters, otherScope, clock, available, linkOverrides, contactColumns,
                        });
                        const { rows } = await pool.query(statement.sql, statement.params);
                        contactConfigured = contactColumns;
                        return rows;
                    })))
                : [],
            /* Eligible-bill figures for the visible page only (at most 15 keys, one
               statement). A failure leaves them null and is reported in sections. */
            customerPurchaseSummaries({ keys: keys.filter(isCustomerKey), asOf: clock.asOf, linkOverrides }).then(
                (summaries) => ({ state: 'ok', summaries }),
                (error) => {
                    console.warn(`[crm-directory] purchase history unavailable: ${error.message}`);
                    return { state: 'failed', summaries: new Map() };
                }),
            readBillNetFreshness(),
            search ? unlinkedBillMatches({ q: search.exact, filters, accessScope: listed.access_scope, user, linkOverrides }) : null,
        ]);
        return { listed, display, purchase, freshness, unlinked };
    };
    const { value: { listed, display, purchase, freshness, unlinked }, linkOverrides } = await withLinkOverrides(read);

    const byKey = new Map(display.map((row) => [row.unique_customer_id, row]));
    const merged = listed.rows.map((listedRow) => {
        const row = byKey.get(listedRow.unique_customer_id);
        if (!row) return null; // removed by a sync between the two statements
        const {
            id: _internalId, coverage_gap: coverageGap, history_active_since: activeSince, ...visible
        } = row;
        const summary = purchase.state === 'ok' ? purchase.summaries.get(row.unique_customer_id) : undefined;
        const historyStart = effectiveHistoryStart({ activeSince, configured: clock.historyStart });
        const coverageComplete = typeof coverageGap === 'boolean' ? !coverageGap : null;
        const inactivity = summary ? classifyInactivity({
            lastQualifyingPurchase: summary.last_qualifying_purchase,
            customerCreatedDate: row.created_date,
            historyStart,
            coverageComplete,
            asOf: clock.asOf,
        }) : null;
        return {
            ...maskContactFields(visible, masked),
            // Do not contact (W9-02, OQ-06): the directory shows the badge; null storage reads as not_configured.
            contact_restriction: contactRestrictionOf(row.contact_restriction, { configured: contactConfigured }),
            ...Object.fromEntries(PURCHASE_SUMMARY_FIELDS.map((field) => [field, summary?.[field] ?? null])),
            match_rank: listedRow.match_rank,
            match_type: listedRow.match_type,
            cohort: summary ? cohortOf(summary.first_qualifying_purchase, clock.fyStart) : null,
            inactivity_bucket: inactivity?.inactivity_bucket ?? null,
            inactivity_reason: inactivity?.inactivity_reason ?? null,
            history_start: historyStart,
            coverage_complete: coverageComplete,
        };
    }).filter(Boolean);

    return {
        ...pageEnvelope(merged, listed.total, listed.page),
        access_scope: listed.access_scope,
        contact_masked: masked,
        contact_search: masked ? 'exact_only' : 'full',
        /* Link coverage stays CEO-only analytics; the page shows its card only when this is true. */
        coverage_available: customerAnalyticsAllowed(user),
        /* W10-02: linked bills and Kitty include current manual links after the
           source links; the Link review queue is for LINK_OVERRIDE_ROLES only. */
        link_overrides: linkOverrideStatus(linkOverrides),
        link_review_available: canManageLinks(user),
        filters: {
            q: filters.q, branchIds: filters.branchIds,
            ownerEmpCode: filters.owner === null ? null : String(filters.owner),
            cohort: filters.cohort, inactivity: filters.inactivity, kittyStatus: filters.kittyStatus,
            callback: filters.callback, outcome: filters.outcome, occasion: filters.occasion,
            sort: filters.sort, dir: filters.dir,
        },
        exact_match_count: search ? listed.exact : null,
        search_basis: search ? {
            rank_0: ['customer_code', 'bill', 'kitty_account'], rank_1: ['mobile', 'email'], rank_2: ['text'],
            mobile_last_10_digits_compared: Boolean(search.mobile),
        } : null,
        unlinked_bill_matches: unlinked,
        history_basis: 'all_available_linked_records',
        purchase_history_basis: PURCHASE_HISTORY_BASIS,
        purchase_history_as_of: clock.asOf,
        cohort_period: { from: clock.fyStart, to: clock.asOf, basis: 'first_observed_qualifying_purchase_in_financial_year_to_date' },
        inactivity: {
            basis: INACTIVITY_BASIS, as_of: clock.asOf,
            thresholds: { months_3: clock.months3, months_6: clock.months6, months_12: clock.months12 },
            history_start_config: clock.historyStartState,
        },
        callback_source: available.tasks ? 'ok' : STORAGE_NOT_CONFIGURED,
        callback_basis: { timezone: 'Asia/Kolkata', scheme_register_month: clock.cycleStart.slice(0, 7) },
        sections: {
            linked_bills: 'ok',
            purchase_history: purchase.state,
            callbacks: available.tasks ? 'ok' : STORAGE_NOT_CONFIGURED,
            last_outcome: available.calls ? 'ok' : STORAGE_NOT_CONFIGURED,
            unlinked_bill_matches: unlinked ? unlinked.status : 'not_requested',
        },
        ...freshness,
    };
};

/* Filter options. Showrooms: the active roster (is_active = TRUE, never a fact
   table), limited to the viewer's showrooms below full business access.
   Owners: relationship-owner RSO emp codes on the customers the viewer may
   open. An owner failure leaves owners null and the showrooms still load. */
export const directoryOptions = async ({ user } = {}) => {
    const scope = customerScope(user);
    const clock = directoryClock();
    const branchIds = positiveBranchIds(user);
    let showrooms;
    if (scope.access_scope === 'full_business') {
        showrooms = pool.query(`
        SELECT id AS branch_id, code, name, active_since::text AS active_since
          FROM core.v_active_branches WHERE is_active=TRUE ORDER BY code, id`);
    } else if (branchIds.length) {
        showrooms = pool.query(`
        SELECT id AS branch_id, code, name, active_since::text AS active_since
          FROM core.v_active_branches WHERE is_active=TRUE AND id = ANY($1::int[]) ORDER BY code, id`, [branchIds]);
    } else {
        showrooms = Promise.resolve({ rows: [] });
    }
    /* A scope that can match nobody (no showrooms, an RSO without an emp
       code or employee account) has no owners to list: no query runs. */
    const owners = withCustomerScope(user, { alias: 'c', start: 1 }, (current) => (current.sql === 'FALSE' ? { rows: [] } : pool.query(`
        SELECT c.rso_emp_code, MIN(c.rso_name) AS rso_name, COUNT(*)::int AS customers
          FROM crm.v_customers c
         WHERE ${current.sql} AND c.rso_emp_code IS NOT NULL
         GROUP BY c.rso_emp_code
         ORDER BY MIN(c.rso_name) NULLS LAST, c.rso_emp_code`, current.params))).then(
        ({ rows }) => ({ state: 'ok', rows }),
        (error) => {
            console.warn(`[crm-directory] owner options unavailable: ${error.message}`);
            return { state: 'failed', rows: null };
        });
    const [showroomResult, ownerResult] = await Promise.all([showrooms, owners]);
    return {
        showrooms: showroomResult.rows,
        owners: ownerResult.rows,
        access_scope: scope.access_scope,
        sections: { showrooms: 'ok', owners: ownerResult.state },
        cohort_period: { from: clock.fyStart, to: clock.asOf },
        outcomes: { follow_up: FOLLOW_UP_CALL_OUTCOMES, scheme_calling: SCHEME_CALL_OUTCOMES },
    };
};

/* ─── Link coverage (C360-06) ─────────────────────────────────────────────
   GET /api/crm/customers/coverage (super_admin, read-only, no new tables).
   Observed counts per active roster showroom; every requested showroom is a
   row even with no data (zero is an observed count there). Each part is its
   own statement: a failed part is null, never zero, and the others load. */
const COVERAGE_PARTS = Object.freeze({
    customers: {
        fields: ['customers'],
        sql: `SELECT c.branch_id, COUNT(*)::int AS customers
          FROM crm.customers c WHERE c.branch_id = ANY($1::int[]) GROUP BY c.branch_id`,
    },
    bills: {
        fields: ['bills_direct', 'bills_ambiguous', 'bills_blank_customer', 'bills_unknown_customer'],
        sql: `SELECT b._branch_id AS branch_id,
               COUNT(*) FILTER (WHERE b.customer_identity_count = 1 AND cu.id IS NOT NULL)::int AS bills_direct,
               COUNT(*) FILTER (WHERE b.customer_identity_count > 1)::int AS bills_ambiguous,
               COUNT(*) FILTER (WHERE b.customer_identity_count = 0)::int AS bills_blank_customer,
               COUNT(*) FILTER (WHERE b.customer_identity_count = 1 AND cu.id IS NULL)::int AS bills_unknown_customer
          FROM payments.v_bill_net b
          LEFT JOIN crm.customers cu ON cu.unique_customer_id = b.linked_unique_customer_id
         WHERE b._branch_id = ANY($1::int[])
         GROUP BY b._branch_id`,
    },
    sales_only_bills: {
        fields: ['sales_only_bills'],
        sql: `SELECT s._branch_id AS branch_id, COUNT(*)::int AS sales_only_bills
          FROM sales.v_bill_net s
         WHERE s._branch_id = ANY($1::int[])
           AND NOT EXISTS (SELECT 1 FROM payments.v_bill_net p WHERE p.unique_bill_id = s.unique_bill_id)
         GROUP BY s._branch_id`,
    },
    kitty_accounts: {
        fields: ['kitty_accounts', 'kitty_accounts_unmatched'],
        sql: `SELECT k._branch_id AS branch_id, COUNT(*)::int AS kitty_accounts,
               COUNT(*) FILTER (WHERE cu.id IS NULL)::int AS kitty_accounts_unmatched
          FROM kitty.scheme_customer_accounts k
          LEFT JOIN crm.customers cu ON cu.branch_id = k._branch_id AND cu.cust_id = k.customer_id
         WHERE k._branch_id = ANY($1::int[])
         GROUP BY k._branch_id`,
    },
    scheme_tasks: {
        fields: ['scheme_tasks', 'scheme_tasks_unmatched'],
        sql: `SELECT t.branch_id, COUNT(*)::int AS scheme_tasks,
               COUNT(*) FILTER (WHERE cu.id IS NULL)::int AS scheme_tasks_unmatched
          FROM crm.scheme_call_tasks t
          LEFT JOIN crm.customers cu ON cu.branch_id = t.branch_id AND cu.cust_id = t.customer_id
         WHERE t.branch_id = ANY($1::int[])
         GROUP BY t.branch_id`,
    },
    /* U205 (C360-06): current manual link corrections per showroom, from
       crm.v_customer_link_current. A bill's showroom is the one in its key
       ("<FY>/<showroom>/<invoice>"); a Kitty account's is its source row's.
       'link' is a record a current manual link gives a customer, 'unlink'
       one a current override counts for nobody. linkStorage: without the
       override storage the part is 'storage_not_configured' and its figures
       null, never 0. */
    manual_links: {
        fields: ['bills_manually_linked', 'bills_manually_unlinked', 'kitty_manually_linked', 'kitty_manually_unlinked'],
        linkStorage: true,
        sql: `SELECT x.branch_id,
               COUNT(*) FILTER (WHERE x.entity_type = 'bill' AND x.action = 'link')::int AS bills_manually_linked,
               COUNT(*) FILTER (WHERE x.entity_type = 'bill' AND x.action = 'unlink')::int AS bills_manually_unlinked,
               COUNT(*) FILTER (WHERE x.entity_type = 'kitty_account' AND x.action = 'link')::int AS kitty_manually_linked,
               COUNT(*) FILTER (WHERE x.entity_type = 'kitty_account' AND x.action = 'unlink')::int AS kitty_manually_unlinked
          FROM (SELECT lo.entity_type, lo.action,
                       CASE WHEN lo.entity_type = 'bill' THEN split_part(lo.entity_key, '/', 2)::int ELSE k._branch_id END AS branch_id
                  FROM crm.v_customer_link_current lo
                  LEFT JOIN kitty.scheme_customer_accounts k ON lo.entity_type = 'kitty_account' AND k.source_record_key = lo.entity_key
                 WHERE lo.entity_type = 'kitty_account' OR lo.entity_key ~ '^[0-9]{4}/[1-9][0-9]*/') x
         WHERE x.branch_id = ANY($1::int[])
         GROUP BY x.branch_id`,
    },
});
export const COVERAGE_PART_NAMES = Object.freeze(Object.keys(COVERAGE_PARTS));
const KITTY_UNBRANCHED_SQL = `
        SELECT k.branch_code, COUNT(*)::int AS accounts
          FROM kitty.scheme_customer_accounts k
         WHERE k._branch_id IS NULL
         GROUP BY k.branch_code
         ORDER BY k.branch_code`;
const LATEST_CRM_SYNC_SQL = `
        SELECT s.id, s.sync_kind, s.source, s.status, s.sp_rows, s.inserted, s.updated, s.skipped, s.started_at, s.finished_at
          FROM crm.sync_log s
         ORDER BY s.started_at DESC, s.id DESC
         LIMIT 1`;

const settledPart = (result, name) => {
    if (result.status === 'fulfilled') return 'ok';
    console.warn(`[crm-coverage] ${name} failed: ${result.reason?.message}`);
    return 'failed';
};

export const customerCoverage = async ({ user, branchIds } = {}) => {
    assertCustomerAnalyticsAccess(user);
    const ids = parseShowroomIds(branchIds);
    const { rows: roster } = await pool.query(`
        SELECT id AS branch_id, code, name, active_since::text AS active_since
          FROM core.v_active_branches
         WHERE is_active = TRUE AND (cardinality($1::int[]) = 0 OR id = ANY($1::int[]))
         ORDER BY code, id`, [ids]);
    if (ids.length && roster.length !== ids.length) fail(INACTIVE_SHOWROOM_MESSAGE);
    const rosterIds = roster.map((row) => Number(row.branch_id));
    const results = await Promise.allSettled([
        ...COVERAGE_PART_NAMES.map((name) => (COVERAGE_PARTS[name].linkStorage
            ? withLinkOverrides(async (present) => (present ? pool.query(COVERAGE_PARTS[name].sql, [rosterIds]) : null))
            : pool.query(COVERAGE_PARTS[name].sql, [rosterIds]))),
        pool.query(KITTY_UNBRANCHED_SQL),
        pool.query(LATEST_CRM_SYNC_SQL),
        readBillNetFreshness(),
    ]);
    const sections = {};
    const partRows = {};
    COVERAGE_PART_NAMES.forEach((name, index) => {
        sections[name] = settledPart(results[index], name);
        let rows = sections[name] === 'ok' ? results[index].value.rows : null;
        if (sections[name] === 'ok' && COVERAGE_PARTS[name].linkStorage) {
            const { value, linkOverrides } = results[index].value;
            if (!linkOverrides) sections[name] = STORAGE_NOT_CONFIGURED;
            rows = linkOverrides ? value.rows : null;
        }
        partRows[name] = rows ? new Map(rows.map((row) => [Number(row.branch_id), row])) : null;
    });
    const [unbranched, sync, freshness] = results.slice(COVERAGE_PART_NAMES.length);
    sections.kitty_unbranched = settledPart(unbranched, 'kitty_unbranched');
    sections.crm_sync = settledPart(sync, 'crm_sync');

    const showrooms = roster.map((branch) => {
        const row = { ...branch };
        for (const name of COVERAGE_PART_NAMES) {
            for (const field of COVERAGE_PARTS[name].fields) {
                row[field] = partRows[name] ? Number(partRows[name].get(Number(branch.branch_id))?.[field] ?? 0) : null;
            }
        }
        return row;
    });
    const totals = {};
    for (const name of COVERAGE_PART_NAMES) {
        for (const field of COVERAGE_PARTS[name].fields) {
            totals[field] = partRows[name] ? showrooms.reduce((sum, row) => sum + row[field], 0) : null;
        }
    }
    const latestSync = sections.crm_sync === 'ok' ? (sync.value.rows[0] ?? null) : null;
    return {
        as_of: new Date().toISOString(),
        basis: 'observed_counts',
        branch_ids: ids,
        showrooms,
        totals,
        unbranched_kitty_accounts: sections.kitty_unbranched === 'ok' ? unbranched.value.rows : null,
        unbranched_kitty_basis: 'not_attributable_to_a_roster_showroom',
        crm_sync: sections.crm_sync !== 'ok'
            ? null
            : latestSync
                ? {
                    ...latestSync,
                    sync_status: latestSync.status,
                    status: 'recorded',
                    skipped_basis: 'whole_sync_total_rows_unresolved_branches_and_missing_ids',
                }
                : { status: 'never_recorded' },
        sections,
        ...(freshness.status === 'fulfilled' ? freshness.value : { bills_as_of: null, stale: true, stale_reason: 'unavailable' }),
    };
};

/* ─── Related records ─────────────────────────────────────────────────── */

const PAYMENT_MODES = ['app', 'cash', 'cc', 'cheque', 'cn', 'credit', 'neft', 'upi', 'adv', 'bok', 'coa', 'gep', 'grn', 'ibt', 'sep', 'sls'];
/* Financial year (April–March) of a DATE expression — the same CASE the payments views use. */
const fyOf = (expr) => `(CASE WHEN EXTRACT(MONTH FROM ${expr})>=4 THEN EXTRACT(YEAR FROM ${expr})::int ELSE EXTRACT(YEAR FROM ${expr})::int-1 END)`;
const OPTIONAL_RELATIONS = ['customer_tasks', 'customer_calls', 'customer_activity_events'];
const STORAGE_NOT_CONFIGURED = 'storage_not_configured';

/* Positional sections: one COUNT, then one fixed-15 page. */
const listSection = (definition) => async (identity, requestedPage) => {
    const params = definition.params(identity);
    const run = async () => {
        const { rows: counts } = await pool.query(`SELECT COUNT(*)::int AS total FROM ${definition.countFrom || definition.from} WHERE ${definition.where}`, params);
        const total = Number(counts[0]?.total || 0);
        const page = clampedPage(total, requestedPage);
        const { rows } = await pool.query(`SELECT ${definition.fields} FROM ${definition.from} WHERE ${definition.where}
        ORDER BY ${definition.order} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, PAGINATION_PAGE_SIZE, (page - 1) * PAGINATION_PAGE_SIZE]);
        return { ...pageEnvelope(rows, total, page), status: 'ok' };
    };
    if (!definition.optionalRelation) return run();
    try {
        return await run();
    } catch (error) {
        if (!isMissingRelation(error, definition.optionalRelation)) throw error;
        return { ...pageEnvelope([], 0, 1), status: STORAGE_NOT_CONFIGURED };
    }
};

/* Named placeholders ({{name}}) numbered after any fixed $1..$n the SQL
   already uses, in order of first use. Dropping an optional arm therefore
   never leaves an unreferenced (untyped) parameter behind. */
const bindNamed = (text, values, fixed = []) => {
    const params = [...fixed];
    const index = new Map();
    const sql = text.replace(/\{\{([a-z_]+)\}\}/g, (_, name) => {
        if (!Object.hasOwn(values, name)) throw new Error(`Unbound SQL value ${name}.`);
        if (!index.has(name)) {
            params.push(values[name]);
            index.set(name, params.length);
        }
        return `$${index.get(name)}`;
    });
    return { sql, params };
};

/* UNION ALL sections. Every arm is filtered by the customer's keys BEFORE the
   union and carries its arm key. The total is the sum of per-arm counts. An
   arm whose optional workflow table is missing (42P01) is dropped, reported
   as storage_not_configured, and the other arms still return. */
const unionSection = (definition) => async (identity, requestedPage) => {
    const values = definition.values(identity);
    const fixed = definition.fixed ? definition.fixed(identity) : [];
    const unavailable = new Set();
    for (;;) {
        /* An arm whose relation is missing is dropped, or replaced by its
           fallback (same key) when it names one. */
        const arms = definition.arms.flatMap((arm) => {
            if (!(arm.relations || []).some((relation) => unavailable.has(relation))) return [arm];
            return arm.fallback ? [arm.fallback] : [];
        });
        const union = arms.map((arm) => arm.sql).join('\n        UNION ALL\n');
        const prefix = definition.with ? `WITH ${definition.with}\n` : '';
        try {
            const counted = bindNamed(`${prefix}SELECT e.arm, COUNT(*)::int AS total FROM (${union}) e GROUP BY e.arm`, values, fixed);
            const { rows: countRows } = await pool.query(counted.sql, counted.params);
            const byArm = new Map(countRows.map((row) => [row.arm, Number(row.total)]));
            const total = [...byArm.values()].reduce((sum, value) => sum + value, 0);
            const page = clampedPage(total, requestedPage);
            const paged = bindNamed(`${prefix}SELECT ${definition.fields} FROM (${union}) e
        ORDER BY ${definition.order} LIMIT {{page_limit}} OFFSET {{page_offset}}`,
            { ...values, page_limit: PAGINATION_PAGE_SIZE, page_offset: (page - 1) * PAGINATION_PAGE_SIZE }, fixed);
            const { rows } = await pool.query(paged.sql, paged.params);
            const sources = Object.fromEntries(definition.arms.map((arm) => [arm.key, arms.some((used) => used.key === arm.key)
                ? { status: 'ok', total: byArm.get(arm.key) || 0 }
                : { status: STORAGE_NOT_CONFIGURED, total: null }]));
            return {
                ...pageEnvelope(rows, total, page),
                status: unavailable.size ? STORAGE_NOT_CONFIGURED : 'ok',
                sources,
            };
        } catch (error) {
            const missing = OPTIONAL_RELATIONS.find((relation) => !unavailable.has(relation)
                && isMissingRelation(error, relation)
                && definition.arms.some((arm) => (arm.relations || []).includes(relation)));
            if (!missing) throw error;
            unavailable.add(missing);
        }
    }
};

/* Timeline event columns. A DATE event keeps its calendar day as text and
   sorts at 00:00 Asia/Kolkata; a timestamp event keeps its instant. */
const dateEvent = (expr) => `'date'::text AS precision, NULL::timestamptz AS event_at, (${expr})::text AS event_date,
            ((${expr})::timestamp AT TIME ZONE 'Asia/Kolkata') AS sort_key`;
const stampEvent = (expr) => `'timestamp'::text AS precision, (${expr})::timestamptz AS event_at,
            ((${expr}) AT TIME ZONE 'Asia/Kolkata')::date::text AS event_date, (${expr})::timestamptz AS sort_key`;
const timelineArm = ({ key, relations, eventId, eventType, source, sourceSql = null, when, reference, actor, amount = 'NULL', status = 'NULL', detail, link = 'NULL', from, fallback = null }) => ({
    key,
    relations,
    ...(fallback ? { fallback: timelineArm({ key, eventId, eventType, source, when, reference, actor, amount, status, detail, link, ...fallback }) } : {}),
    sql: `        SELECT (${eventId})::text AS event_id, '${key}'::text AS arm, (${eventType})::text AS event_type, ${sourceSql ? `(${sourceSql})::text` : `'${source}'::text`} AS source,
            ${when},
            (${reference})::text AS reference, (${actor})::text AS actor, (${amount})::numeric AS amount,
            (${status})::text AS status, (${detail})::text AS detail, (${link})::jsonb AS link
          ${from}`,
});
/* W11-02 (CRM-16, OQ-15): a celebration call is a crm.customer_calls row
   under a workflow 'occasion' task, one task per celebration day
   (source_event_key 'occasion:<branch>:<cust>:<YYYY-MM-DD>', source_ref the
   day), and each celebration change an activity event under it. Those rows
   are labelled celebration; the crm.celebrations row of a day that has such
   a task is not listed again. A database without customer_tasks keeps the
   plain crm.celebrations arm (its fallback). */
const OCCASION = (alias) => `${alias}.workflow='occasion'`;
const occasionSource = (alias, otherwise) => `CASE WHEN ${OCCASION(alias)} THEN 'celebration' ELSE '${otherwise}' END`;
const occasionReference = (alias, taskExpr) => `CASE WHEN ${OCCASION(alias)} THEN ${alias}.source_ref ELSE 'Task '||${taskExpr}::text END`;
const occasionLink = (alias, taskExpr) => `CASE WHEN ${OCCASION(alias)} THEN jsonb_build_object('type','celebration','celebration_date',${alias}.source_ref)
            ELSE jsonb_build_object('type','task','task_id',${taskExpr}) END`;
const CELEBRATION_WITH_HISTORY = `EXISTS (SELECT 1 FROM crm.customer_tasks ot
            WHERE ot.workflow='occasion'
              AND ot.source_event_key='occasion:'||ce.branch_id::text||':'||ce.cust_id||':'||to_char(ce.celebration_date,'YYYY-MM-DD'))`;
const billLink = (billExpr, invoiceExpr) => `jsonb_build_object('type','bill','unique_bill_id',${billExpr},'invoice_no',${invoiceExpr})`;

/* Kitty columns the Kitty section and timeline read. Owner decision
   (OWNER_DECISIONS_2026-09-14, still open point): Kitty amount fields whose
   meaning is not confirmed (scheme_amount, maturity_amount) are shown under
   their JewelDB source names until confirmed; nothing is derived from them. */
const KITTY_SECTION_COLUMNS = Object.freeze([
    'source_record_key', 'scheme_account_no', 'scheme_group_id', 'scheme_type', 'scheme_amount', 'maturity_amount', 'enrollment_date', 'maturity_date',
    'account_close_date', 'group_status', 'maturity_type', 'installment_amount', 'total_installments', 'paid_installments',
    'pending_installments', 'last_payment_date', 'draw_date', 'rso_name', 'seen_now', 'last_seen_at', 'is_actionable',
]);
const KITTY_SECTION_FIELDS = `k.source_record_key, k.scheme_account_no, k.scheme_group_id, k.scheme_type, k.scheme_amount, k.maturity_amount,
            k.enrollment_date::text AS enrollment_date, k.maturity_date::text AS maturity_date,
            k.account_close_date::text AS account_close_date, k.group_status, k.maturity_type,
            k.installment_amount, k.total_installments, k.paid_installments, k.pending_installments,
            k.last_payment_date::text AS last_payment_date, k.draw_date::text AS draw_date,
            k.rso_name, k.seen_now, k.last_seen_at, k.is_actionable`;
/* W10-02: the Kitty accounts of one customer (placeholders `branch` and
   `code`, a SQL text each) as a subquery aliased k with the columns above,
   _branch_id and customer_id of the customer the account now counts for,
   the source customer code, and the link method. Source links apply unless
   an override exists; current manual links add accounts. The profile's
   Kitty counts (crmInsights KITTY_SUMMARY) read the same set (U220). */
export const effectiveKittyFrom = (branch, code) => `(
            SELECT ${KITTY_SECTION_COLUMNS.map((column) => `s.${column}`).join(', ')},
                   s._branch_id, s.customer_id, s.customer_id AS source_customer_id, 'direct'::text AS link_method,
                   NULL::bigint AS link_override_id, NULL::text AS link_reason, NULL::text AS linked_by_name, NULL::timestamptz AS linked_at
              FROM kitty.scheme_customer_accounts s
             WHERE s._branch_id = ${branch} AND s.customer_id = ${code}
               AND ${sourceLinkAppliesSql('kitty_account', 's.source_record_key')}
            UNION ALL
            SELECT ${KITTY_SECTION_COLUMNS.map((column) => `s.${column}`).join(', ')},
                   lo.customer_branch_id, lo.customer_code, s.customer_id, 'manual'::text,
                   lo.id, lo.reason, lo.actor_name, lo.created_at
              FROM crm.v_customer_link_current lo
              JOIN kitty.scheme_customer_accounts s ON s.source_record_key = lo.entity_key
             WHERE ${manualLinkSql('kitty_account', 'lo')} AND lo.customer_branch_id = ${branch} AND lo.customer_code = ${code}
          ) k`;

const kittyTimelineArm = (overrides) => timelineArm({
    key: 'kitty_accounts', eventId: "'kitty:'||k.source_record_key||':'||v.kind", eventType: 'v.kind', source: 'kitty',
    when: dateEvent('v.day'), reference: 'k.scheme_account_no', actor: 'k.rso_name', status: 'k.group_status',
    detail: overrides ? "v.label||CASE WHEN k.link_method='manual' THEN ' · manually linked' ELSE '' END" : 'v.label',
    link: "jsonb_build_object('type','kitty_account','source_record_key',k.source_record_key)",
    from: `FROM ${overrides ? effectiveKittyFrom('{{branch}}::int', '{{code}}::text') : 'kitty.scheme_customer_accounts k'}
         CROSS JOIN LATERAL (VALUES ('kitty_opened', k.enrollment_date, 'Kitty opened'),
                                   ('kitty_closed', k.account_close_date, 'Kitty closed'),
                                   ('kitty_last_payment_source_reported', k.last_payment_date, 'Last Kitty payment (source-reported)')) AS v(kind, day, label)
         WHERE k._branch_id={{branch}}::int AND k.customer_id={{code}}::text AND v.day IS NOT NULL`,
});

/* The purchase and return arms (U202). With link storage they read the
   override-aware qualifiedBillsSql: a bill a current manual link gives this
   customer is listed (" · manually linked"), and a bill an override moved
   away or unlinked is not. Without it, source links only. */
const qualifyingPurchaseArm = (overrides) => timelineArm({
    key: 'qualifying_purchases', eventId: "'qualifying_purchase:'||q.unique_bill_id", eventType: "'purchase'", source: 'sales',
    when: dateEvent('q.purchase_date'), reference: 'q.unique_bill_id', actor: 'nb.rso_name', amount: 'q.net_amount',
    status: "CASE WHEN q.return_amount>0 THEN 'partially_returned' ELSE 'qualifying' END",
    detail: overrides ? "'Qualifying purchase · invoice '||q.invoice_no||CASE WHEN q.link_state='manual' THEN ' · manually linked' ELSE '' END"
        : "'Qualifying purchase · invoice '||q.invoice_no",
    link: billLink('q.unique_bill_id', 'q.invoice_no'),
    from: `FROM qualified_bills q
          LEFT JOIN payments.v_bill_net nb ON nb.unique_bill_id=q.unique_bill_id
         WHERE ${overrides ? `q.link_state IN ${LINKED_BILL_STATES_SQL}` : "q.link_state='direct'"} AND q.unique_customer_id={{key}}::text`,
});
const returnMovementsArm = (overrides) => timelineArm({
    key: 'return_movements', eventId: "'return:'||cb.unique_bill_id||':'||s.sale_date::text", eventType: "'return'", source: 'sales',
    when: dateEvent('s.sale_date'), reference: 'cb.unique_bill_id', actor: 'MIN(s.rsoname)', amount: 'SUM(ABS(s.finalsalepricewithtax))',
    status: "'returned'", detail: "'Return · invoice '||cb.invoice_no||' · '||COUNT(*)::text||' line(s)'",
    link: billLink('cb.unique_bill_id', 'cb.invoice_no'),
    from: `FROM candidate_bills cb
          ${overrides
        ? `JOIN observed_bills ob ON ob.unique_bill_id=cb.unique_bill_id AND ob.link_state IN ${LINKED_BILL_STATES_SQL} AND ob.unique_customer_id={{key}}::text`
        : 'JOIN customer_links l ON l.unique_bill_id=cb.unique_bill_id AND l.identity_count=1 AND l.candidate_key={{key}}::text'}
          JOIN sales.transactions s ON s._branch_id=cb.branch_id AND s.invno=cb.invoice_no
           AND s.sale_date>=make_date(cb.bill_fy_year,4,1) AND s.sale_date<make_date(cb.bill_fy_year+1,4,1)
         WHERE s.qty<0 AND s.sale_date<=$2::date
         GROUP BY cb.unique_bill_id, cb.invoice_no, s.sale_date`,
});

export const TIMELINE_ARMS = Object.freeze([
    qualifyingPurchaseArm(false),
    returnMovementsArm(false),
    timelineArm({
        key: 'payment_documents', eventId: "'payment_document:'||p.invoice_date::text||':'||p.code||':'||p.doc_id",
        eventType: "CASE WHEN p.invoice_amt<0 THEN 'payment_reversal' ELSE 'payment_document' END", source: 'payments',
        when: dateEvent('p.invoice_date'), reference: 'p.doc_id', actor: 'p.rso_name', amount: 'p.invoice_amt',
        status: "CASE WHEN nb.customer_identity_count>1 THEN 'ambiguous_bill' END",
        detail: "CASE WHEN NULLIF(TRIM(p.invoice_no),'') IS NULL THEN 'Payment document without an invoice' ELSE 'Payment document · invoice '||p.invoice_no END",
        link: `CASE WHEN nb.linked_unique_customer_id={{key}}::text THEN ${billLink('nb.unique_bill_id', 'nb.invoice_no')} END`,
        from: `FROM payments.collections p
          LEFT JOIN payments.v_bill_net nb
            ON NULLIF(TRIM(p.invoice_no),'') IS NOT NULL
           AND nb.unique_bill_id=(${fyOf('p.invoice_date')}::text||'/'||p._branch_id::text||'/'||p.invoice_no)
         WHERE p._branch_id={{branch}}::int AND p.customer_id={{code}}::text`,
    }),
    kittyTimelineArm(false),
    timelineArm({
        key: 'scheme_calls', eventId: "'scheme_call:'||e.id", eventType: "'scheme_call'", source: 'scheme_calling',
        when: stampEvent('e.created_at'), reference: 't.scheme_account_no', actor: 'e.actor_name', status: 'e.call_status', detail: 'e.remark',
        link: "jsonb_build_object('type','scheme_task','task_id',t.id)",
        from: `FROM crm.scheme_call_events e
          JOIN crm.scheme_call_tasks t ON t.id=e.task_id
         WHERE t.branch_id={{branch}}::int AND t.customer_id={{code}}::text`,
    }),
    timelineArm({
        key: 'follow_up_activity', relations: ['customer_activity_events', 'customer_tasks'], eventId: "'follow_up_activity:'||a.id", eventType: 'a.event_type',
        source: 'follow_up', sourceSql: occasionSource('t', 'follow_up'), when: stampEvent('a.created_at'), reference: occasionReference('t', 'a.task_id'),
        actor: 'a.actor_name', status: `CASE WHEN ${OCCASION('t')} THEN a.after_state->'celebration'->>'call_status' ELSE a.after_state->>'task_state' END`,
        detail: 'a.reason', link: occasionLink('t', 'a.task_id'),
        // Call attempts are listed from crm.customer_calls (attempt time), so their audit rows are not repeated.
        from: `FROM crm.customer_activity_events a
          JOIN crm.customer_tasks t ON t.id=a.task_id
         WHERE a.customer_id={{customer}}::bigint AND a.call_id IS NULL`,
    }),
    timelineArm({
        key: 'follow_up_calls', relations: ['customer_calls', 'customer_tasks'], eventId: "'follow_up_call:'||l.id",
        eventType: `CASE WHEN ${OCCASION('t')} THEN 'celebration_call' ELSE 'manual_call' END`, source: 'follow_up', sourceSql: occasionSource('t', 'follow_up'),
        when: stampEvent('l.attempt_at'), reference: occasionReference('t', 'l.task_id'), actor: 'l.actor_name', status: 'l.business_outcome',
        detail: 'l.remark', link: occasionLink('t', 'l.task_id'),
        from: `FROM crm.customer_calls l
          JOIN crm.customer_tasks t ON t.id=l.task_id
         WHERE l.customer_id={{customer}}::bigint`,
    }),
    timelineArm({
        /* The day's current status, listed only for a day without call history. */
        key: 'celebration_calls', relations: ['customer_tasks'], eventId: "'celebration_call:'||ce.id", eventType: "'celebration_call'", source: 'celebration',
        when: stampEvent('COALESCE(ce.wished_at, ce.updated_at)'), reference: 'ce.celebration_date::text', actor: 'ce.wished_by_name',
        status: 'ce.call_status', detail: 'ce.notes', link: "jsonb_build_object('type','celebration','celebration_date',ce.celebration_date::text)",
        from: `FROM crm.celebrations ce
         WHERE ce.branch_id={{branch}}::int AND ce.cust_id={{code}}::text AND ce.call_status<>'pending'
           AND NOT ${CELEBRATION_WITH_HISTORY}`,
        fallback: { from: `FROM crm.celebrations ce
         WHERE ce.branch_id={{branch}}::int AND ce.cust_id={{code}}::text AND ce.call_status<>'pending'` },
    }),
    timelineArm({
        key: 'rso_changes', eventId: "'rso_change:'||r.id", eventType: "'rso_change_detected_at_sync'", source: 'crm_sync',
        when: stampEvent('r.detected_at'), reference: "COALESCE(r.old_rso,'Not set')||' to '||COALESCE(r.new_rso,'Not set')", actor: 'NULL',
        detail: "'RSO change detected at sync; the time is when the sync noticed it, not when it happened'",
        from: `FROM crm.rso_changes r
         WHERE r.branch_id={{branch}}::int AND r.cust_id={{code}}::text`,
    }),
    timelineArm({
        key: 'customer_created', eventId: "'customer_created:'||cu.id", eventType: "'customer_created_source'", source: 'customer_master',
        when: dateEvent('cu.created_date'), reference: 'cu.cust_id', actor: 'cu.rso_name', detail: "'Customer created (source)'",
        from: `FROM crm.customers cu
         WHERE cu.id={{customer}}::bigint AND cu.created_date IS NOT NULL`,
    }),
    timelineArm({
        key: 'erp_import', eventId: "'erp_import:'||cu.id", eventType: "'imported_into_erp'", source: 'crm_sync',
        when: stampEvent('cu.first_synced_at'), reference: 'cu.cust_id', actor: 'NULL',
        detail: "'Imported into ERP; this is the import time, not a customer event'",
        from: `FROM crm.customers cu
         WHERE cu.id={{customer}}::bigint`,
    }),
]);

/* U204: every manual link or unlink that gave this customer a bill or Kitty
   account, or took one away (crm.customer_link_overrides, append-only). Read
   only with link storage, so a database without the table keeps the plain
   arms. The time is when the correction was recorded. */
const LINK_OVERRIDE_ARM = timelineArm({
    key: 'link_overrides', eventId: "'link_override:'||o.id", eventType: 'o.action', source: 'customer_links',
    when: stampEvent('o.created_at'), reference: 'o.entity_key', actor: 'o.actor_name', status: 'o.action',
    detail: `CASE o.entity_type WHEN 'bill' THEN 'Bill ' ELSE 'Kitty account ' END||o.entity_key
            ||CASE WHEN o.customer_id={{customer}}::bigint THEN ' linked to this customer'
                   WHEN o.action='unlink' THEN ' unlinked from this customer'
                   ELSE ' moved to another customer' END
            ||' · '||o.reason`,
    from: `FROM crm.customer_link_overrides o
         WHERE o.customer_id={{customer}}::bigint OR o.previous_customer_id={{customer}}::bigint`,
});

/* The same arms with the Kitty events following manual links (W10-02) and
   the link corrections themselves (U204). The purchase and return arms read
   the override-aware purchase-history definition (U202), so a manually
   linked bill is listed and a bill an override moved away or unlinked is
   not. The payment-document arm stays on the documents' own customer ID. */
const LINK_AWARE_TIMELINE_ARMS = Object.freeze({
    qualifying_purchases: () => qualifyingPurchaseArm(true),
    return_movements: () => returnMovementsArm(true),
    kitty_accounts: () => kittyTimelineArm(true),
});
const TIMELINE_ARMS_WITH_LINKS = Object.freeze([
    ...TIMELINE_ARMS.map((arm) => (LINK_AWARE_TIMELINE_ARMS[arm.key] ? LINK_AWARE_TIMELINE_ARMS[arm.key]() : arm)),
    LINK_OVERRIDE_ARM,
]);
export const TIMELINE_ARM_KEYS_WITH_LINKS = Object.freeze(TIMELINE_ARMS_WITH_LINKS.map((arm) => arm.key));

const CALL_ARMS = Object.freeze([
    {
        key: 'scheme_calling',
        sql: `        SELECT ('scheme_calling:'||e.id)::text AS event_id, 'scheme_calling'::text AS arm, 'scheme_calling'::text AS source,
            e.created_at::timestamptz AS event_at, e.created_at::timestamptz AS recorded_at, e.actor_name::text AS actor,
            e.call_status::text AS outcome, e.remark::text AS remark, e.follow_up_date::text AS callback,
            NULL::text AS direction, 'manual'::text AS evidence_source, t.scheme_account_no::text AS reference, t.id::bigint AS task_id
          FROM crm.scheme_call_events e
          JOIN crm.scheme_call_tasks t ON t.id=e.task_id
         WHERE t.branch_id={{branch}}::int AND t.customer_id={{code}}::text`,
    },
    {
        /* Follow-up and celebration call attempts (W11-02: a celebration call
           is an attempt under its day's occasion task). */
        key: 'follow_up',
        relations: ['customer_calls', 'customer_tasks'],
        sql: `        SELECT ('follow_up:'||l.id)::text, 'follow_up'::text, (${occasionSource('t', 'follow_up')})::text,
            l.attempt_at::timestamptz, l.created_at::timestamptz, l.actor_name::text,
            l.business_outcome::text, l.remark::text, NULL::text,
            l.direction::text, l.evidence_source::text, (${occasionReference('t', 'l.task_id')})::text, l.task_id::bigint
          FROM crm.customer_calls l
          JOIN crm.customer_tasks t ON t.id=l.task_id
         WHERE l.customer_id={{customer}}::bigint`,
    },
    {
        /* A celebration day without call history (before W11-02, or a
           database without the workflow tables): its current status. */
        key: 'celebration',
        relations: ['customer_tasks'],
        sql: `        SELECT ('celebration:'||ce.id)::text, 'celebration'::text, 'celebration'::text,
            COALESCE(ce.wished_at, ce.updated_at)::timestamptz, ce.updated_at::timestamptz, ce.wished_by_name::text,
            ce.call_status::text, ce.notes::text, NULL::text,
            NULL::text, 'manual'::text, ce.celebration_date::text, NULL::bigint
          FROM crm.celebrations ce
         WHERE ce.branch_id={{branch}}::int AND ce.cust_id={{code}}::text AND ce.call_status<>'pending'
           AND NOT ${CELEBRATION_WITH_HISTORY}`,
        fallback: {
            key: 'celebration',
            sql: `        SELECT ('celebration:'||ce.id)::text, 'celebration'::text, 'celebration'::text,
            COALESCE(ce.wished_at, ce.updated_at)::timestamptz, ce.updated_at::timestamptz, ce.wished_by_name::text,
            ce.call_status::text, ce.notes::text, NULL::text,
            NULL::text, 'manual'::text, ce.celebration_date::text, NULL::bigint
          FROM crm.celebrations ce
         WHERE ce.branch_id={{branch}}::int AND ce.cust_id={{code}}::text AND ce.call_status<>'pending'`,
        },
    },
]);

const customerValues = (identity) => ({
    key: identity.unique_customer_id,
    branch: identity.branch_id,
    code: identity.customer_id,
    customer: identity.id,
});

/* Bill columns the bills section reads from payments.v_bill_net.
   sale_net_qty is NULL exactly when no sales.transactions line matched the
   bill key: a payment-only document (an advance or booking payment). */
const BILL_SECTION_COLUMNS = Object.freeze([
    'unique_bill_id', 'invoice_no', 'bill_first_date', 'branch_code', 'rso_name', 'gross_invoice_amt', 'sales_return_value', 'has_return',
    'sale_net_qty', ...PAYMENT_MODES.map((mode) => `net_${mode}`),
]);
/* Owner decision OQ-14 (sixth batch): only real sale bills count as bills;
   advance and booking payments appear under Payments only. The Bills list
   and the profile's Bills count (crmInsights) share this predicate. */
export const SALE_BILL_PREDICATE = 'b.sale_net_qty IS NOT NULL';
const BILL_SECTION_FIELDS = `b.unique_bill_id, b.invoice_no, b.bill_first_date::text AS bill_first_date, b.branch_code,
            b.rso_name, b.gross_invoice_amt AS gross_amt, b.sales_return_value AS return_amt,
            (b.gross_invoice_amt-b.sales_return_value) AS net_amt, b.has_return,
            ${PAYMENT_MODES.map((mode) => `b.net_${mode} AS ${mode}`).join(', ')}`;
/* W10-02: one customer's bills ($1 = unique_customer_id) as a subquery
   aliased b: source-linked bills without an override, plus the bills a
   current manual link gives this customer. */
export const EFFECTIVE_BILLS_FROM = `(
            SELECT ${BILL_SECTION_COLUMNS.map((column) => `v.${column}`).join(', ')},
                   v.linked_unique_customer_id, 'direct'::text AS link_method, NULL::bigint AS link_override_id,
                   NULL::text AS link_reason, NULL::text AS linked_by_name, NULL::timestamptz AS linked_at
              FROM payments.v_bill_net v
             WHERE v.linked_unique_customer_id = $1
               AND ${sourceLinkAppliesSql('bill', 'v.unique_bill_id')}
            UNION ALL
            SELECT ${BILL_SECTION_COLUMNS.map((column) => `v.${column}`).join(', ')},
                   lo.unique_customer_id, 'manual'::text, lo.id, lo.reason, lo.actor_name, lo.created_at
              FROM crm.v_customer_link_current lo
              JOIN payments.v_bill_net v ON v.unique_bill_id = lo.entity_key
             WHERE ${manualLinkSql('bill', 'lo')} AND lo.unique_customer_id = $1
          ) b`;
/* U202: the same effective set with every payments.v_bill_net column, for
   the Customer 360 profile summary (crmInsights lifetime totals and
   category mix) and the Scheme Calling context. $1 = unique_customer_id. */
export const EFFECTIVE_BILL_NET_FROM = `(
            SELECT v.*, 'direct'::text AS link_method
              FROM payments.v_bill_net v
             WHERE v.linked_unique_customer_id = $1
               AND ${sourceLinkAppliesSql('bill', 'v.unique_bill_id')}
            UNION ALL
            SELECT v.*, 'manual'::text
              FROM crm.v_customer_link_current lo
              JOIN payments.v_bill_net v ON v.unique_bill_id = lo.entity_key
             WHERE ${manualLinkSql('bill', 'lo')} AND lo.unique_customer_id = $1
          ) b`;
const LINK_FIELDS = (alias) => `${alias}.link_method, ${alias}.link_override_id::text AS link_override_id, ${alias}.link_reason,
            ${alias}.linked_by_name, ${alias}.linked_at`;

/* Every recorded payment document carrying this customer's code at this
   showroom ($1 branch, $2 code). bill_linked says whether the document's bill
   counts for this customer. With link storage (U204) it follows the current
   manual link: a source link that an override removed is false, and a bill a
   current manual link gives this customer is true. Without it, source links
   only. */
const PAYMENT_CUSTOMER_KEY = "(p._branch_id::text||'/'||p.customer_id)";
const paymentsSection = (withLinks) => listSection({
    from: `payments.collections p
          LEFT JOIN payments.v_bill_origin o
            ON o._branch_id=p._branch_id AND o.invoice_no=p.invoice_no AND o.bill_fy_year=${fyOf('p.invoice_date')}
          LEFT JOIN payments.v_bill_net nb
            ON NULLIF(TRIM(p.invoice_no),'') IS NOT NULL
           AND nb.unique_bill_id=(${fyOf('p.invoice_date')}::text||'/'||p._branch_id::text||'/'||p.invoice_no)`,
    countFrom: 'payments.collections p',
    where: 'p._branch_id=$1 AND p.customer_id=$2',
    fields: `p.invoice_date::text AS invoice_date, p.doc_id, p.code AS source_branch_code,
            NULLIF(TRIM(p.invoice_no),'') AS invoice_no,
            CASE WHEN NULLIF(TRIM(p.invoice_no),'') IS NOT NULL THEN COALESCE(o.bill_fy_year, ${fyOf('p.invoice_date')}) END AS bill_fy_year,
            CASE WHEN NULLIF(TRIM(p.invoice_no),'') IS NOT NULL
                 THEN ${fyOf('p.invoice_date')}::text||'/'||p._branch_id::text||'/'||p.invoice_no END AS unique_bill_id,
            o.first_bill_date::text AS bill_first_date,
            p.invoice_amt, ${PAYMENT_MODES.map((mode) => `p.${mode}`).join(', ')}, p.rso_name,
            COALESCE(nb.customer_identity_count>1, FALSE) AS ambiguous,
            ${withLinks
        ? `(COALESCE(nb.linked_unique_customer_id=${PAYMENT_CUSTOMER_KEY} AND ${sourceLinkAppliesSql('bill', 'nb.unique_bill_id')}, FALSE)
             OR EXISTS (SELECT 1 FROM crm.v_customer_link_current lo
                         WHERE ${manualLinkSql('bill', 'lo')} AND lo.entity_key=nb.unique_bill_id
                           AND lo.unique_customer_id=${PAYMENT_CUSTOMER_KEY})) AS bill_linked`
        : `COALESCE(nb.linked_unique_customer_id=${PAYMENT_CUSTOMER_KEY}, FALSE) AS bill_linked`}`,
    order: 'p.invoice_date DESC, p.doc_id, p.code',
    params: (id) => [id.branch_id, id.customer_id],
});

/* A section read with (true) and without (false) manual link overrides. */
const byLinkBasis = (withLinks, sourceOnly) => (identity, requestedPage, context) => (context?.linkOverrides
    ? withLinks(identity, requestedPage, context)
    : sourceOnly(identity, requestedPage, context));

const relatedSections = {
    bills: {
        run: byLinkBasis(listSection({
            from: EFFECTIVE_BILLS_FROM,
            where: `b.linked_unique_customer_id=$1 AND ${SALE_BILL_PREDICATE}`,
            fields: `${BILL_SECTION_FIELDS},
            ${LINK_FIELDS('b')}`,
            order: 'b.bill_first_date DESC NULLS LAST, b.unique_bill_id',
            params: (id) => [id.unique_customer_id],
        }), listSection({
            from: 'payments.v_bill_net b',
            where: `b.linked_unique_customer_id=$1 AND ${SALE_BILL_PREDICATE}`,
            fields: `${BILL_SECTION_FIELDS},
            'direct'::text AS link_method`,
            order: 'b.bill_first_date DESC NULLS LAST, b.unique_bill_id',
            params: (id) => [id.unique_customer_id],
        })),
        freshness: true,
        linkAware: true,
        meta: { link_basis: 'source_links_then_current_manual_overrides', bill_basis: 'sale_bills_only_payment_documents_under_payments' },
    },
    /* Every recorded payment document carrying this customer's code at this
       showroom, matched on the raw (_branch_id, customer_id) columns. Not an
       allocation ledger: negative amounts are reversals or returns. */
    payments: {
        run: byLinkBasis(paymentsSection(true), paymentsSection(false)),
        freshness: true,
        linkAware: true,
        meta: { basis: 'recorded_payment_documents_not_an_allocation_ledger' },
    },
    kitty: {
        run: byLinkBasis(listSection({
            from: effectiveKittyFrom('$1', '$2'),
            where: 'k._branch_id=$1 AND k.customer_id=$2',
            fields: `${KITTY_SECTION_FIELDS},
            k.source_customer_id, ${LINK_FIELDS('k')}`,
            order: 'k.seen_now DESC, k.enrollment_date DESC NULLS LAST, k.source_record_key',
            params: (id) => [id.branch_id, id.customer_id],
        }), listSection({
            from: 'kitty.scheme_customer_accounts k',
            where: 'k._branch_id=$1 AND k.customer_id=$2',
            fields: `${KITTY_SECTION_FIELDS},
            k.customer_id AS source_customer_id, 'direct'::text AS link_method`,
            order: 'k.seen_now DESC, k.enrollment_date DESC NULLS LAST, k.source_record_key',
            params: (id) => [id.branch_id, id.customer_id],
        })),
        linkAware: true,
        // Kitty amount meanings are unconfirmed: label them by their source field.
        meta: {
            source_field_labels: {
                scheme_amount: 'Scheme amount (source)',
                maturity_amount: 'Maturity amount (as recorded in JewelDB)',
                last_payment_date: 'Last payment (source)',
            },
            link_basis: 'source_links_then_current_manual_overrides',
        },
    },
    tasks: {
        run: listSection({
            from: 'crm.customer_tasks t LEFT JOIN hr.employees e ON e.id=t.assigned_employee_id',
            countFrom: 'crm.customer_tasks t',
            where: 't.customer_id=$1',
            fields: `t.id, t.workflow, t.reason, t.task_state, t.due_at, t.completed_at, t.created_at, t.updated_at,
            t.assigned_employee_id, e.full_name AS assignee_name,
            (t.due_at<NOW() AND t.task_state NOT IN ('completed','cancelled')) AS overdue,
            (t.task_state IN ('completed','cancelled')) AS closed`,
            order: "(t.task_state IN ('completed','cancelled')), t.due_at, t.id",
            params: (id) => [id.id],
            optionalRelation: 'customer_tasks',
        }),
        meta: { timezone: 'Asia/Kolkata' },
    },
    calls: {
        run: unionSection({
            arms: CALL_ARMS,
            values: customerValues,
            fields: `e.event_id, e.source, e.event_at, e.recorded_at, e.actor, e.outcome, e.remark, e.callback,
            e.direction, e.evidence_source, e.reference, e.task_id`,
            order: 'e.event_at DESC, e.source, e.event_id DESC',
        }),
        meta: { callback_precision: 'date', timezone: 'Asia/Kolkata' },
    },
    timeline: {
        run: byLinkBasis(...[[TIMELINE_ARMS_WITH_LINKS, true], [TIMELINE_ARMS, false]].map(([arms, linkOverrides]) => unionSection({
            with: qualifiedBillsSql({ keysParam: '$1', asOfParam: '$2', linkOverrides }),
            fixed: (identity) => [[identity.unique_customer_id], todayIST()],
            arms,
            values: customerValues,
            fields: `e.event_id, e.arm, e.event_type, e.source, e.precision, e.event_at, e.event_date, e.sort_key,
            e.reference, e.actor, e.amount, e.status, e.detail, e.link`,
            order: 'e.sort_key DESC, e.source, e.reference, e.event_id',
        }))),
        linkAware: true,
        meta: {
            timezone: 'Asia/Kolkata',
            date_sort_basis: 'date_only_events_sort_at_00_00_ist',
        },
    },
    /* Possible related records (C360-06): other customer records the viewer may
       open whose mobile has the same last 10 digits. Listed only, never merged;
       a mobile with fewer than 10 digits matches nothing. */
    shared_mobile: {
        run: (identity, requestedPage, { user }) => withCustomerScope(user, { alias: 'o', start: 2 }, async (scope) => {
            const from = `crm.customers me
          JOIN crm.v_customers o
            ON ${comparableMobileSql('me.mobile')}
           AND ${mobileLast10Sql('o.mobile')} = ${mobileLast10Sql('me.mobile')}
           AND o.id <> me.id`;
            const where = `me.id = $1 AND ${scope.sql}`;
            const params = [identity.id, ...scope.params];
            const { rows: counts } = await pool.query(`SELECT COUNT(*)::int AS total FROM ${from} WHERE ${where}`, params);
            const total = Number(counts[0]?.total || 0);
            const page = clampedPage(total, requestedPage);
            const { rows } = await pool.query(`SELECT o.unique_customer_id, o.customer_id, o.customer_name, o.branch_id, o.branch_code,
            o.rso_name, o.created_date::text AS created_date
          FROM ${from} WHERE ${where}
         ORDER BY o.branch_code NULLS LAST, o.customer_name NULLS LAST, o.unique_customer_id
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
            [...params, PAGINATION_PAGE_SIZE, (page - 1) * PAGINATION_PAGE_SIZE]);
            return { ...pageEnvelope(rows, total, page), status: 'ok' };
        }),
        meta: { basis: 'same_last_10_mobile_digits_not_merged', label: 'Possible related records — not merged' },
    },
};

export const RELATED_SECTIONS = Object.freeze(Object.keys(relatedSections));

export const relatedRecords = async ({ user, uniqueCustomerId, section, page: requestedPage } = {}) => {
    if (!Object.hasOwn(relatedSections, String(section))) fail('Choose bills, payments, kitty, tasks, calls, timeline or shared_mobile.');
    const { identity, access_scope: accessScope } = await customerIdentity(user, uniqueCustomerId);
    const definition = relatedSections[section];
    let result;
    let linkBasis = {};
    if (definition.linkAware) {
        const read = await withLinkOverrides((linkOverrides) => definition.run(identity, requestedPage, { user, linkOverrides }));
        result = read.value;
        linkBasis = { link_overrides: linkOverrideStatus(read.linkOverrides) };
    } else {
        result = await definition.run(identity, requestedPage, { user });
    }
    // Bills and payment documents join the v_bill_net matview: say how old it is.
    const freshness = definition.freshness ? await readBillNetFreshness() : {};
    return {
        ...result,
        section,
        access_scope: accessScope,
        history_basis: 'all_available_linked_records',
        ...(definition.meta || {}),
        ...linkBasis,
        ...freshness,
    };
};

/* ─── Bill detail ─────────────────────────────────────────────────────── */

/* unique_bill_id is "<FY>/<branch_id>/<invoice>"; the invoice may contain '/'. */
const BILL_ID_RE = /^(\d{4})\/([1-9]\d*)\/(.+)$/;
export const BILL_ID_MAX_LENGTH = 300;

export const parseBillId = (value) => {
    if (typeof value !== 'string' || value.length > BILL_ID_MAX_LENGTH) return null;
    const match = BILL_ID_RE.exec(value);
    if (!match) return null;
    const branchId = Number(match[2]);
    if (!Number.isSafeInteger(branchId)) return null;
    return { fy: Number(match[1]), branchId, invoiceNo: match[3] };
};

/* One financial year, inclusive calendar bounds. */
export const fyBounds = (fy) => ({ from: `${fy}-04-01`, to: `${fy + 1}-03-31` });

export const BILL_STATUS_LABELS = Object.freeze({
    qualifying: 'Qualifying',
    partially_returned: 'Partially returned',
    fully_returned: 'Fully returned',
    return_only: 'Return only',
    payment_document_only: 'Payment document only',
    invalid_lines: 'Invalid lines',
});

const BILL_HEADER_COLUMNS = `b.unique_bill_id, b.fy_year, b._branch_id AS branch_id, b.branch_code, b.branch_name, b.invoice_no,
               b.bill_first_date::text AS bill_first_date, b.first_date::text AS first_document_date,
               b.last_date::text AS last_document_date, b.rso_name, b.doc_count,
               b.gross_invoice_amt AS gross_amt, b.sales_return_value AS return_amt,
               (b.gross_invoice_amt-b.sales_return_value) AS net_amt, b.has_return, b.customer_identity_count`;
const BILL_HEADER_SQL = `
        SELECT ${BILL_HEADER_COLUMNS}
          FROM payments.v_bill_net b
         WHERE b.unique_bill_id=$1 AND b.linked_unique_customer_id=$2`;
/* W10-02: the bill belongs to this customer through its source link (no
   override) or through a current manual link. */
const BILL_HEADER_WITH_LINKS_SQL = `
        SELECT ${BILL_HEADER_COLUMNS},
               'direct'::text AS link_method, NULL::text AS link_override_id, NULL::text AS link_reason,
               NULL::text AS linked_by_name, NULL::timestamptz AS linked_at
          FROM payments.v_bill_net b
         WHERE b.unique_bill_id=$1 AND b.linked_unique_customer_id=$2
           AND ${BILL_SOURCE_LINK}
        UNION ALL
        SELECT ${BILL_HEADER_COLUMNS},
               'manual'::text, lo.id::text, lo.reason, lo.actor_name, lo.created_at
          FROM crm.v_customer_link_current lo
          JOIN payments.v_bill_net b ON b.unique_bill_id = lo.entity_key
         WHERE ${MANUAL_BILL} AND lo.entity_key=$1 AND lo.unique_customer_id=$2`;

/* Lines and documents read the base tables by branch + invoice inside the
   bill's FY: partition pruning on sale_date / invoice_date plus the invoice
   indexes. Never the computed unique_bill_id. $1 branch, $2 invoice, $3..$4 FY. */
const BILL_LINES_SQL = `
        SELECT s.sale_date::text AS sale_date, s.code AS source_code, s.tagid, s.tagno,
               s._main_category AS main_category, s.mastercat, s.productcat, s.cat, s.design,
               s.qty, s.nw, s.gw, s.dmdwt, s.finalsalepricewithtax, s.taxamount, s.totaldiscount,
               s.rsoname AS rso_name
          FROM sales.transactions s
         WHERE s._branch_id=$1 AND s.invno=$2 AND s.sale_date BETWEEN $3::date AND $4::date
         ORDER BY s.sale_date, s.tagid, s.qty DESC, s.code`;

const BILL_DOCUMENTS_SQL = `
        SELECT p.invoice_date::text AS invoice_date, p.doc_id, p.code AS source_code, p.invoice_amt,
               ${PAYMENT_MODES.map((mode) => `p.${mode}`).join(', ')}, p.rso_name
          FROM payments.collections p
         WHERE p._branch_id=$1 AND p.invoice_no=$2 AND p.invoice_date BETWEEN $3::date AND $4::date
         ORDER BY p.invoice_date, p.doc_id, p.code`;

/* Status from the shared sale-line aggregates and qualifying predicate, plus a
   line-vs-bill-row reconciliation ($5 bill gross, $6 bill returns). */
const BILL_STATUS_SQL = `
        SELECT a.line_count, a.sale_line_count, a.return_line_count, a.invalid_lines::int AS invalid_line_count,
               a.purchase_date::text AS purchase_date, a.last_movement::text AS last_movement,
               COALESCE(a.gross_amount,0)::numeric(18,2) AS line_gross,
               COALESCE(a.return_amount,0)::numeric(18,2) AS line_returns,
               (COALESCE(a.gross_amount,0)-COALESCE(a.return_amount,0))::numeric(18,2) AS line_net,
               COALESCE((${QUALIFYING_BILL_PREDICATE}), FALSE) AS qualifying,
               CASE WHEN a.line_count=0 THEN 'payment_document_only'
                    WHEN a.sale_line_count=0 AND a.return_line_count>0 THEN 'return_only'
                    WHEN a.invalid_lines>0 OR a.purchase_date IS NULL THEN 'invalid_lines'
                    WHEN a.net_amount<=0 THEN 'fully_returned'
                    WHEN a.return_amount>0 THEN 'partially_returned'
                    ELSE 'qualifying' END AS status,
               $5::numeric(18,2) AS bill_gross, ABS($6::numeric)::numeric(18,2) AS bill_returns,
               (COALESCE(a.gross_amount,0)-$5::numeric)::numeric(18,2) AS gross_difference,
               (COALESCE(a.return_amount,0)-ABS($6::numeric))::numeric(18,2) AS returns_difference,
               (ABS(COALESCE(a.gross_amount,0)-$5::numeric)>=1
                 OR ABS(COALESCE(a.return_amount,0)-ABS($6::numeric))>=1) AS difference_flagged
          FROM (
              SELECT b.*, b.gross_amount-b.return_amount AS net_amount
                FROM (
                    SELECT ${SOURCE_BILL_AGGREGATES},
                           COUNT(*)::int AS line_count,
                           COUNT(*) FILTER (WHERE s.qty>0)::int AS sale_line_count,
                           COUNT(*) FILTER (WHERE s.qty<0)::int AS return_line_count
                      FROM sales.transactions s
                     WHERE s._branch_id=$1 AND s.invno=$2 AND s.sale_date BETWEEN $3::date AND $4::date
                ) b
          ) a`;

const settled = (result, name) => {
    if (result.status === 'fulfilled') return 'ok';
    console.warn(`[crm-bill-detail] ${name} failed: ${result.reason?.message}`);
    return 'failed';
};

/**
 * One linked bill of one customer: its sale lines (items and return lines)
 * and payment documents inside the bill's financial year, a status from the
 * shared qualifying definition, and a reconciliation against the bill row.
 * The bill must be linked to this customer (v_bill_net.linked_unique_customer_id)
 * or the answer is 404, before any line or document is read. Each part
 * settles on its own: a failed part is null, never an empty list.
 */
export const customerBill = async ({ user, uniqueCustomerId, billId } = {}) => {
    const parsed = parseBillId(billId);
    if (!parsed) fail('A valid bill reference is required.');
    const { identity, access_scope: accessScope } = await customerIdentity(user, uniqueCustomerId);
    const header = await withLinkOverrides((linkOverrides) => pool.query(linkOverrides ? BILL_HEADER_WITH_LINKS_SQL : BILL_HEADER_SQL,
        [billId, identity.unique_customer_id]));
    const found = header.value.rows[0];
    if (!found || Number(found.branch_id) !== parsed.branchId || Number(found.fy_year) !== parsed.fy
        || found.invoice_no !== parsed.invoiceNo) {
        fail('Bill not found for this customer.', 404);
    }
    const {
        link_method: linkMethod = 'direct', link_override_id: overrideId = null, link_reason: linkReason = null,
        linked_by_name: linkedBy = null, linked_at: linkedAt = null, ...bill
    } = found;
    const link = linkMethod === 'manual'
        ? { method: 'manual', override_id: overrideId, reason: linkReason, linked_by_name: linkedBy, linked_at: linkedAt }
        : { method: 'direct' };
    const bounds = fyBounds(parsed.fy);
    const scopeParams = [parsed.branchId, parsed.invoiceNo, bounds.from, bounds.to];
    const [lines, documents, status, freshness] = await Promise.allSettled([
        pool.query(BILL_LINES_SQL, scopeParams),
        pool.query(BILL_DOCUMENTS_SQL, scopeParams),
        pool.query(BILL_STATUS_SQL, [...scopeParams, bill.gross_amt, bill.return_amt]),
        readBillNetFreshness(),
    ]);
    const sections = {
        lines: settled(lines, 'lines'),
        documents: settled(documents, 'documents'),
        status: settled(status, 'status'),
    };
    const lineRows = sections.lines === 'ok' ? lines.value.rows : null;
    const summary = sections.status === 'ok' ? status.value.rows[0] : null;
    return {
        customer: { unique_customer_id: identity.unique_customer_id },
        access_scope: accessScope,
        bill,
        /* How this bill belongs to the customer: its source link, or a manual link (W10-02). */
        link,
        link_overrides: linkOverrideStatus(header.linkOverrides),
        fy_bounds: bounds,
        status: summary ? {
            status: summary.status,
            status_label: BILL_STATUS_LABELS[summary.status] ?? summary.status,
            qualifying: summary.qualifying,
            purchase_date: summary.purchase_date,
            last_movement: summary.last_movement,
            line_count: summary.line_count,
            sale_line_count: summary.sale_line_count,
            return_line_count: summary.return_line_count,
            invalid_line_count: summary.invalid_line_count,
            line_gross: summary.line_gross,
            line_returns: summary.line_returns,
            line_net: summary.line_net,
        } : null,
        reconciliation: summary ? {
            basis: 'sale_lines_vs_bill_row',
            line_gross: summary.line_gross,
            bill_gross: summary.bill_gross,
            gross_difference: summary.gross_difference,
            line_returns: summary.line_returns,
            bill_returns: summary.bill_returns,
            returns_difference: summary.returns_difference,
            tolerance: '1.00',
            difference_flagged: summary.difference_flagged,
        } : null,
        items: lineRows ? lineRows.filter((line) => Number(line.qty) > 0) : null,
        return_lines: lineRows ? lineRows.filter((line) => Number(line.qty) < 0) : null,
        zero_quantity_lines: lineRows ? lineRows.filter((line) => Number(line.qty) === 0) : null,
        documents: sections.documents === 'ok' ? documents.value.rows : null,
        sections,
        units: { nw: 'g', gw: 'g', dmdwt: 'ct', amounts: 'INR' },
        description_basis: 'invoice_line_snapshot',
        linked_order: 'not_linked_in_source',
        linked_exchange: 'not_linked_in_source',
        ...(freshness.status === 'fulfilled' ? freshness.value : { bills_as_of: null, stale: true, stale_reason: 'unavailable' }),
    };
};

/* ─── Customer-level do not contact (W9-02 follow-through) ───────────────
   PATCH /api/crm/customers/contact-restriction. Do not contact could be set
   or cleared only from a follow-up task; this changes it on the customer,
   with no task. It goes through contactPrivacy.changeContactRestrictionTx
   (role rules of OQ-06, mandatory reason, row lock) and audits the change in
   the same transaction as an audit.entity_change_events row.

   Both whitelists name this source and entity type (U203):
   CONTACT_RESTRICTION_SOURCES in contactPrivacy.service.js with the
   customers_contact_restriction_source_check in crm-schema.sql, and
   ENTITY_TYPES in entityChange.service.js with the entity_type CHECK in
   2026_09_20_entity_change_events.sql. customerContactRestrictionReady()
   stays as a guard: if either list ever drops them, the change is refused
   with 409 contact_restriction_endpoint_not_configured and nothing is
   written. */
export const CUSTOMER_CONTACT_RESTRICTION_SOURCE = 'customer_profile';
export const CUSTOMER_CONTACT_RESTRICTION_ENTITY = 'customer_contact_restriction';
export const CUSTOMER_CONTACT_RESTRICTION_NEXT = Object.freeze(['do_not_contact', 'do_not_call', 'allowed']);
export const customerContactRestrictionReady = () => CONTACT_RESTRICTION_SOURCES.includes(CUSTOMER_CONTACT_RESTRICTION_SOURCE)
    && ENTITY_TYPES.includes(CUSTOMER_CONTACT_RESTRICTION_ENTITY);
/* The audit row's reason column holds at most ENTITY_REASON_MAX characters. */
const CUSTOMER_CONTACT_REASON_MAX = Math.min(CONTACT_REASON_MAX, ENTITY_REASON_MAX);

export const changeCustomerContactRestriction = async ({ user, customerId, next, reason } = {}) => {
    customerScope(user);
    if (typeof next !== 'string' || !CUSTOMER_CONTACT_RESTRICTION_NEXT.includes(next)) {
        throw Object.assign(new Error('Choose do not contact, do not call or allowed.'), { status: 400, field: 'next' });
    }
    const note = typeof reason === 'string' ? reason.trim() : '';
    if (!note || note.length > CUSTOMER_CONTACT_REASON_MAX) {
        throw Object.assign(new Error(`Enter why, in 1 to ${CUSTOMER_CONTACT_REASON_MAX} characters.`), { status: 400, field: 'reason' });
    }
    if (!customerContactRestrictionReady()) {
        throw Object.assign(new Error('Do not contact can be changed on the customer only after the audit list names this change. Use a follow-up task for now.'),
            { status: 409, errorCode: 'contact_restriction_endpoint_not_configured' });
    }
    const { identity } = await customerIdentity(user, customerId);
    try {
        const applied = await withEntityChangeTx((client) => changeContactRestrictionTx(client, {
            customerId: identity.id,
            next,
            reason: note,
            source: CUSTOMER_CONTACT_RESTRICTION_SOURCE,
            user,
            audit: (change) => writeEntityChangeTx(client, {
                entityType: CUSTOMER_CONTACT_RESTRICTION_ENTITY,
                entityId: identity.id,
                action: 'update',
                actor: user,
                before: change.before,
                after: change.after,
                reason: note,
                sourceRef: 'PATCH /api/crm/customers/contact-restriction',
            }),
        }));
        return {
            customer: { unique_customer_id: identity.unique_customer_id },
            contact_restriction: contactRestrictionOf(applied.after),
            previous: contactRestrictionOf(applied.before),
        };
    } catch (error) {
        if (isMissingContactColumns(error)) throw contactNotConfiguredError();
        throw error;
    }
};
