/* ───────────────────────────────────────────────────────────────────────
   Purchase-inactivity call queue (GAP-13; owner decision 20-Sep-2026,
   batch 14: "YES — raise a call task automatically at 3, 6 and 12 months of
   no purchase, as the brief asks", accepting that this creates a fixed
   amount of new calling work each month).

   'Customer 360.md' line 494 lists this among the required call queues. Until
   now only the placeholder existed: customerWorkflow.service.js declared the
   'inactivity' source type and refused a manual one, and the follow-ups
   screen carried a label no task ever wore. This is the generator.

   WHAT IT DOES
   One crm.customer_tasks row per inactive customer per calendar month, with
   workflow 'purchase_inactivity'. NO NEW TABLE: the approved
   crm.customer_tasks and its UNIQUE (workflow, source_event_key) are what
   make it idempotent.

   WHICH CUSTOMERS
   The bucket is the SHARED one — inactivityBucketSql over the shared
   qualifying-purchase definition (customerPurchaseHistory.service.js), the
   very expression the Customer Directory and the Customer MIS use. So a
   customer this job calls is exactly a customer those two screens show in
   that bucket; there is no second definition of "inactive" to drift.
   That includes the MANUAL LINKS (U202/U205): the candidate read runs inside
   withLinkOverrides and passes the same linkOverrides flag into
   purchaseHistoryCtesForRoster, exactly as crmCustomerMis.service.js and the
   Customer Directory do. So a bill someone linked by hand moves the
   customer's last qualifying purchase HERE too, and a customer the directory
   shows as "within 3 months" because of that link is never called.
     months_3_6     last qualifying purchase 3 to 6 months ago
     months_6_12    6 to 12 months ago
     months_12_plus more than 12 months ago
   'within_3' is not inactive. 'never_purchased' and 'history_unknown' are
   NOT called: they are claims about coverage, not about a customer who
   stopped buying (U214), and a customer with no observed purchase has no
   inactivity to act on. Missing is not zero, so an unknown history never
   becomes a call.

   ONE TASK PER CUSTOMER PER MONTH
   source_event_key is 'inactivity:<branch_id>:<cust_id>:<YYYY-MM>'. The
   BUCKET IS DELIBERATELY NOT PART OF THE KEY. The bucket boundary is
   recomputed from the run date on every run (calendarMonthsBefore), so a
   customer whose last purchase falls exactly three, six or twelve calendar
   months before a mid-month run crosses into the next bucket WITHIN the
   month; a key carrying the bucket would then be a different key and raise a
   SECOND call for the same customer in the same month. The bucket still
   travels with the task — in `reason`, and in the audit event — it just does
   not decide identity. Re-running the job on the same day, later the same
   month, after a bucket crossing, or twice at once inserts nothing new: ON
   CONFLICT DO NOTHING against the table's own unique key, under an advisory
   lock, is the whole idempotency story.

   GO-LIVE (its own flag, separate from the thank-you one)
   crm.system_flags row 'crm_purchase_inactivity_go_live' with the go-live
   India date in `note`. Until it exists (or while its note is not a real
   date) every run answers 'not_configured' and writes nothing. Setting it is
   an operator action on production; agents never insert it. The job only
   ever writes the CURRENT month's key, so switching it on cannot backfill
   thousands of historic tasks: the first run raises one month's cohort.

   Operator statement:
     INSERT INTO crm.system_flags (flag, note)
     VALUES ('crm_purchase_inactivity_go_live','YYYY-MM-DD');

   DO NOT CONTACT
   A contact-restricted customer (W9-02, owner decisions OQ-05 / OQ-06) is
   skipped and counted, exactly as the thank-you generator skips one — the
   same restrictionPredicate, so there is one rule.

   SCOPE
   Active showrooms only (a call task is new work), which is the roster rule
   every queue follows: core.v_active_branches has no is_active filter in
   production, so this read adds it. Each task is assigned to the customer's
   own RSO when exactly one active employee of that showroom carries that emp
   number, and otherwise left open for the showroom — the same assignment
   rule as the thank-you generator, role filter included ('user', 'manager',
   'branch_manager', 'floor_manager': the roles that can open the follow-ups
   queue at all), so the Customer 360 role scope that the queue applies puts
   the task in front of a person who can actually make the call.

   DUE DATE
   The end of the India month the task belongs to. The owner's own framing is
   monthly ("a fixed amount of new calling work each month"), so a month's
   cohort is due by the end of that month rather than arriving already
   overdue; no other due rule was given.
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import { systemAudit } from './customerWorkflow.service.js';
import { linkOverrideStatus, withLinkOverrides } from './crmLinkOverrides.service.js';
import { auditKeyFor, istDay, restrictionPredicate } from './crmThankYou.service.js';
import {
    calendarMonthsBefore, configuredHistoryStartSql, effectiveHistoryStartSql, inactivityBucketSql,
    purchaseHistoryCtesForRoster, SALES_HEAL_GAPS_CTE, salesHistoryStartConfig,
} from './customerPurchaseHistory.service.js';

export const BUSINESS_TIME_ZONE = 'Asia/Kolkata';
export const INACTIVITY_WORKFLOW = 'purchase_inactivity';
export const INACTIVITY_GO_LIVE_FLAG = 'crm_purchase_inactivity_go_live';
export const INACTIVITY_SOURCE_TYPE = 'inactivity';
/* The three the brief asks for, in the shared bucket vocabulary. */
export const INACTIVITY_BUCKETS = Object.freeze(['months_3_6', 'months_6_12', 'months_12_plus']);
export const INACTIVITY_BUCKET_LABELS = Object.freeze({
    months_3_6: '3 to 6 months',
    months_6_12: '6 to 12 months',
    months_12_plus: 'more than 12 months',
});
const GENERATION_LOCK = 'crm-purchase-inactivity-generate';
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const fail = (message, status = 400, extra = {}) => { throw Object.assign(new Error(message), { status }, extra); };
const labelDay = (ymd) => { const [y, m, d] = String(ymd).split('-').map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; };
const ymdOf = (value) => (value instanceof Date
    ? new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC' }).format(value)
    : String(value ?? '').slice(0, 10));
/** A real calendar day, or null: '2025-02-29' is not one. */
const realDay = (value) => {
    const day = String(value ?? '').trim();
    if (!YMD_RE.test(day)) return null;
    const parsed = new Date(`${day}T00:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day ? day : null;
};
/** Last India day of the month `ymd` falls in. */
const lastDayOfMonth = (ymd) => {
    const [year, month] = ymd.split('-').map(Number);
    const last = new Date(Date.UTC(year, month, 0));
    return last.toISOString().slice(0, 10);
};
/** 'YYYY-MM' of an India day. */
const monthKey = (ymd) => ymd.slice(0, 7);

const branchList = (value) => {
    const ids = (Array.isArray(value) ? value : String(value ?? '').split(','))
        .map((id) => Number(String(id).trim()))
        .filter((id) => Number.isSafeInteger(id) && id > 0);
    return [...new Set(ids)];
};

/** The go-live date, or why there is none. Mirrors the thank-you flag read. */
export const readInactivityGoLive = async (db = pool) => {
    const { rows } = await db.query('SELECT note, applied_at FROM crm.system_flags WHERE flag=$1', [INACTIVITY_GO_LIVE_FLAG]);
    if (!rows[0]) return { goLive: null, activatedOn: null, reason: 'not_configured' };
    const day = realDay(rows[0].note);
    return day
        ? { goLive: day, activatedOn: rows[0].applied_at ? istDay(rows[0].applied_at) : null, reason: null }
        : { goLive: null, activatedOn: null, reason: 'go_live_invalid' };
};

/** The one key that makes a task unrepeatable: one per customer per month.
 *  No bucket: a customer who crosses the 6- or 12-month boundary mid-month is
 *  the same customer in the same month, and must not be called twice. */
export const inactivityEventKey = ({ branchId, custId, month }) =>
    `inactivity:${branchId}:${String(custId).trim()}:${month}`;

/* hr.employees.emp_code is text; the canonical number is its first digit run
   with leading zeros dropped (utils/rso.js empCodeNumber, and the identical
   expression in crmThankYou.service.js). A code without digits, or one too
   long for an INTEGER, matches nobody — never a wrong RSO. */
const EMPLOYEE_NUMBER_SQL = (column) => `(CASE WHEN length(ltrim(substring(${column} from '[0-9]+'), '0')) BETWEEN 1 AND 9
        THEN ltrim(substring(${column} from '[0-9]+'), '0')::int END)`;

/* Parameters: $1 as-of India date, $2 int[] showrooms or NULL for every
   active showroom, $3/$4/$5 the 3/6/12-month thresholds, $6 the buckets to
   call. The history start is a validated DATE literal (never a placeholder),
   exactly as the Customer MIS inlines it. `linkOverrides` is the flag
   withLinkOverrides hands the read: true applies the current manual bill
   links (U202/U205), false reads source links only because the override
   storage is not applied yet — the same two shapes the directory and the MIS
   run. */
export const candidateSql = ({ restrictionSql, historyConfig, linkOverrides = false }) => {
    const inactivity = inactivityBucketSql({
        lastPurchase: 'h.last_observed_purchase',
        createdDate: 'c.created_date',
        historyStart: effectiveHistoryStartSql({ activeSinceExpr: 'r.active_since', configuredExpr: configuredHistoryStartSql(historyConfig) }),
        coverageComplete: '(g.last_gap IS NULL OR g.last_gap<c.created_date)',
        asOfParam: '$1', months3Param: '$3', months6Param: '$4', months12Param: '$5',
    });
    return `WITH roster AS (
        -- ROSTER read: a call task is new work, so active showrooms only. The
        -- production view does not filter on is_active (2026_08_19_branch_roster.sql).
        SELECT id, code, name, active_since FROM core.v_active_branches
         WHERE is_active = TRUE AND ($2::int[] IS NULL OR id = ANY($2::int[]))
    ), ${purchaseHistoryCtesForRoster({ rosterCte: 'roster', asOfParam: '$1', linkOverrides })}, customer_history AS (
        SELECT unique_customer_id, MAX(purchase_date) AS last_observed_purchase
          FROM qualified_bills WHERE unique_customer_id IS NOT NULL GROUP BY unique_customer_id
    ), ${SALES_HEAL_GAPS_CTE}, customer_rows AS (
        SELECT c.id AS customer_id, c.branch_id, c.cust_id, c.name AS customer_name, c.rso_emp_code,
               r.code AS branch_code, r.name AS branch_name,
               h.last_observed_purchase,
               ${inactivity} AS inactivity_bucket,
               ${restrictionSql} AS contact_restricted
          FROM crm.customers c
          JOIN roster r ON r.id = c.branch_id
          LEFT JOIN customer_history h ON h.unique_customer_id = c.unique_customer_id
          LEFT JOIN heal_gaps g ON g.branch_code = r.code
    )
    SELECT cr.customer_id, cr.branch_id, cr.cust_id, cr.customer_name, cr.branch_code, cr.branch_name,
           cr.last_observed_purchase::text AS last_observed_purchase, cr.inactivity_bucket, cr.contact_restricted,
           /* Exactly one active employee of this showroom with that emp
              number, or nobody: an ambiguous match leaves the task open for
              the showroom rather than guessing a person. The role list is the
              thank-you generator's own (crmThankYou.service.js assignees):
              only a role that can open the CRM follow-ups queue may hold a
              task, so an 'admin', 'vendor' or 'inventory' row of that
              showroom neither takes the call nor makes a genuine RSO look
              ambiguous. */
           (SELECT CASE WHEN COUNT(*) = 1 THEN MIN(e.id) END
              FROM hr.employees e
             WHERE e.is_active = TRUE
               AND e.role IN ('user', 'manager', 'branch_manager', 'floor_manager')
               AND (e.branch_id = cr.branch_id OR cr.branch_id = ANY(COALESCE(e.branch_ids, ARRAY[]::int[])))
               AND ${EMPLOYEE_NUMBER_SQL('e.emp_code')} = cr.rso_emp_code) AS assigned_employee_id
      FROM customer_rows cr
     WHERE cr.inactivity_bucket = ANY($6::text[])
     ORDER BY cr.branch_code, cr.cust_id, cr.customer_id`;
};

const INSERT_TASKS = `INSERT INTO crm.customer_tasks
        (customer_id, workflow, source_event_key, source_type, source_ref, reason, assigned_employee_id, task_state, due_at)
    SELECT * FROM unnest($1::bigint[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::int[], $8::text[], $9::timestamptz[])
    ON CONFLICT (workflow, source_event_key) DO NOTHING
    RETURNING *`;

/** The reason a caller reads on the task. */
export const taskReason = (row) => `Purchase inactivity call: no purchase since ${labelDay(ymdOf(row.last_observed_purchase))} `
    + `(${INACTIVITY_BUCKET_LABELS[row.inactivity_bucket]}).`;

const emptyCounts = () => Object.fromEntries(INACTIVITY_BUCKETS.map((bucket) => [bucket, 0]));

const transaction = async (work) => {
    const connection = await pool.connect();
    try {
        await connection.query('BEGIN');
        const result = await work(connection);
        await connection.query('COMMIT');
        return result;
    } catch (error) { await connection.query('ROLLBACK'); throw error; }
    finally { connection.release(); }
};

/**
 * Raise the purchase-inactivity call tasks for the India month `asOf` falls
 * in (today by default).
 *
 * Idempotent: running it twice, or twice at once, leaves one task per
 * customer per month. Writes nothing and answers status 'not_configured'
 * until the go-live flag is set, and never writes a month before go-live.
 *
 * @param {object}   options
 * @param {string}  [options.asOf]      India date YYYY-MM-DD; defaults to today.
 * @param {number[]|string|null} [options.branchIds] Showrooms, or null for every active one.
 * @param {string}  [options.job]       Job name recorded on each audit event.
 * @returns {Promise<object>} status, the month, the counts and what was skipped.
 */
export const generateInactivityTasks = async ({ asOf, branchIds = null, job = 'crm-purchase-inactivity' } = {}, { now = Date.now() } = {}) => {
    const today = istDay(now);
    const day = asOf === undefined || asOf === null || asOf === '' ? today : realDay(asOf);
    if (!day) fail('Choose the as-of date as YYYY-MM-DD.', 400);
    if (day > today) fail('The inactivity queue cannot be raised for a future date.', 400);
    const branches = branchIds === null ? null : branchList(branchIds);
    const month = monthKey(day);
    const dueAt = `${lastDayOfMonth(day)}T23:59:59+05:30`;

    /* The manual bill links (U202/U205) are read the way every other customer
       reader reads them — and withLinkOverrides sits OUTSIDE the transaction
       on purpose: when the override storage turns out to be missing, the
       statement fails mid-transaction, so the source-links-only retry has to
       begin a FRESH transaction. The failed attempt's ROLLBACK has already
       undone anything it wrote, so the retry cannot double a task. */
    const { value, linkOverrides } = await withLinkOverrides((overrides) => transaction(async (db) => {
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [GENERATION_LOCK]);
        const { goLive, reason } = await readInactivityGoLive(db);
        const base = { month, as_of: day, workflow: INACTIVITY_WORKFLOW, candidates: 0, inserted: 0, by_bucket: emptyCounts(), restricted: 0 };
        if (!goLive) return { ...base, status: 'not_configured', reason };
        if (day < goLive) return { ...base, status: 'nothing_due', reason: 'before_go_live', go_live: goLive };

        const restriction = await restrictionPredicate(db);
        const historyConfig = salesHistoryStartConfig();
        const thresholds = [3, 6, 12].map((months) => calendarMonthsBefore(day, months));
        const { rows } = await db.query(
            candidateSql({ restrictionSql: restriction.sql, historyConfig, linkOverrides: overrides }),
            [day, branches && branches.length ? branches : null, ...thresholds, INACTIVITY_BUCKETS],
        );
        /* Do not contact (W9-02): skipped and counted, never called. */
        const restricted = rows.filter((row) => row.contact_restricted === true);
        const candidates = rows.filter((row) => row.contact_restricted !== true);

        const keyed = candidates.map((row) => ({
            ...row,
            source_event_key: inactivityEventKey({ branchId: row.branch_id, custId: row.cust_id, month }),
        }));
        const inserted = keyed.length ? (await db.query(INSERT_TASKS, [
            keyed.map((row) => String(row.customer_id)),
            keyed.map(() => INACTIVITY_WORKFLOW),
            keyed.map((row) => row.source_event_key),
            keyed.map(() => INACTIVITY_SOURCE_TYPE),
            /* The evidence a caller needs: the last qualifying purchase day. */
            keyed.map((row) => ymdOf(row.last_observed_purchase)),
            keyed.map(taskReason),
            keyed.map((row) => row.assigned_employee_id ?? null),
            keyed.map((row) => (row.assigned_employee_id ? 'assigned' : 'open')),
            keyed.map(() => dueAt),
        ])).rows : [];

        const byKey = new Map(keyed.map((row) => [row.source_event_key, row]));
        const byBucket = emptyCounts();
        for (const task of inserted) {
            const candidate = byKey.get(task.source_event_key);
            byBucket[candidate.inactivity_bucket] += 1;
            const assignment = task.assigned_employee_id
                ? 'assigned to the customer\'s RSO'
                : 'open for the showroom (no single active RSO match)';
            await systemAudit(db, {
                key: auditKeyFor(task.source_event_key),
                type: 'task_generated',
                task,
                source: job,
                reason: `Generated for no purchase since ${ymdOf(candidate.last_observed_purchase)}`
                    + ` (${INACTIVITY_BUCKET_LABELS[candidate.inactivity_bucket]}); ${assignment}.`,
            });
        }
        return {
            ...base,
            status: 'generated',
            reason: null,
            go_live: goLive,
            due_at: dueAt,
            candidates: candidates.length,
            inserted: inserted.length,
            by_bucket: byBucket,
            /* Already raised earlier this month: the unique key absorbed them. */
            already_raised: candidates.length - inserted.length,
            restricted: restricted.length,
            restriction_basis: restriction.basis,
            unassigned: inserted.filter((task) => !task.assigned_employee_id).length,
        };
    }));
    /* Which link basis the run actually used, exactly as the directory and the
       MIS report it, so a run on source links only says so. */
    return { ...value, link_overrides: linkOverrideStatus(linkOverrides) };
};
