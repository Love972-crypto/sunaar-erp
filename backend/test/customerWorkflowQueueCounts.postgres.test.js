/* Queue-tab counts beside every list state, on real PostgreSQL (DESIGN-R2-G3
   review fix, 20-Sep-2026).

   The queue screen always asks GET /crm/follow-ups for counts=1. The counts
   apply each tab's own state rule, so they must never carry the list's own
   task-state parameter (the IST day of due_today, or a task_state such as
   snoozed): an unused parameter leaves a gap in the numbering, PostgreSQL
   refuses the statement (42P18 "could not determine data type of parameter
   $n") and the whole list answered 500 for every role. This suite checks
   due_today, snoozed and open (plus the other queue states), each with
   counts=1, as super_admin, branch_manager and RSO, with and without the
   queue search, against SQL oracles written here, and the HTTP list answers
   200. It also checks the mobile search never binds digits it does not read
   (a display-masked viewer that is not an employee account).

   Run only against a newly created EMPTY loopback database, e.g.
   QUEUE_COUNTS_TEST_URL=postgres://sunaar_test:...@127.0.0.1:55432/sunaar_queue_counts_test_design_r2_g3
   (the shared guard refuses anything else), and drop it afterwards. */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { invalidateRoster } from '../src/services/branchRoster.service.js';
import { contactMaskedFor } from '../src/services/contactPrivacy.service.js';
import { listTasks, QUEUE_COUNT_STATES } from '../src/services/customerWorkflow.service.js';
import { list as listController } from '../src/controllers/customerWorkflow.controller.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const migrationUrl = new URL('../db/migrations/2026_09_13_customer_workflows.sql', import.meta.url);
const disposable = await requireDisposableUrl('QUEUE_COUNTS_TEST_URL', /^sunaar_queue_counts_test_[a-z0-9_]+$/);
after(() => disposable.close());

/* The production shapes the services read (core.v_active_branches exposes
   is_active but does NOT filter on it), trimmed to what these checks touch. */
const FIXTURE = `CREATE SCHEMA core; CREATE SCHEMA hr; CREATE SCHEMA crm; CREATE SCHEMA kitty; CREATE SCHEMA payments;
    CREATE TABLE core.branches(id INTEGER PRIMARY KEY, code TEXT, name TEXT, city TEXT, is_active BOOLEAN NOT NULL DEFAULT TRUE, opened_on DATE, sells BOOLEAN NOT NULL DEFAULT TRUE);
    CREATE VIEW core.v_active_branches AS SELECT b.id, b.code, b.name, b.city, b.is_active, b.opened_on AS active_since, TRUE AS sells FROM core.branches b;
    CREATE TABLE hr.employees(id INTEGER PRIMARY KEY,full_name TEXT,emp_code TEXT,is_active BOOLEAN,role TEXT,branch_id INTEGER,branch_ids INTEGER[]);
    CREATE TABLE crm.customers(id BIGINT PRIMARY KEY,branch_id INTEGER,cust_id TEXT,unique_customer_id TEXT,name TEXT,mobile TEXT,rso_emp_code INTEGER,
        rso_name TEXT, birthday DATE, anniversary DATE, corrected_birthday DATE, corrected_anniversary DATE, last_synced_at TIMESTAMPTZ DEFAULT NOW(),
        contact_restriction TEXT NOT NULL DEFAULT 'unknown', contact_restriction_reason TEXT, contact_restriction_source TEXT,
        contact_restriction_updated_at TIMESTAMPTZ, contact_restriction_updated_by_type TEXT, contact_restriction_updated_by_id INTEGER,
        contact_restriction_updated_by_name TEXT,
        CONSTRAINT customers_contact_restriction_check CHECK (contact_restriction IN ('unknown','allowed','do_not_call','do_not_contact')));
    CREATE VIEW crm.v_customers AS
        SELECT c.id, c.branch_id, b.code AS branch_code, b.name AS branch_name, c.cust_id AS customer_id, c.name AS customer_name,
               c.unique_customer_id, c.mobile, c.rso_name, c.rso_emp_code, c.last_synced_at
          FROM crm.customers c LEFT JOIN core.branches b ON b.id = c.branch_id;
    CREATE OR REPLACE FUNCTION crm.occurrence_on(occasion_date DATE, occasion_year INTEGER)
    RETURNS DATE LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $occurrence_on$
        SELECT make_date(occasion_year, EXTRACT(MONTH FROM occasion_date)::int, EXTRACT(DAY FROM occasion_date)::int)
    $occurrence_on$;
    CREATE TABLE crm.celebrations (id BIGSERIAL PRIMARY KEY, branch_id INTEGER NOT NULL, cust_id TEXT NOT NULL, celebration_date DATE NOT NULL,
        call_status TEXT NOT NULL DEFAULT 'pending', wished_at TIMESTAMPTZ, UNIQUE (branch_id, cust_id, celebration_date));
    CREATE TABLE crm.scheme_call_tasks (id BIGSERIAL PRIMARY KEY, cycle_month DATE NOT NULL, scheme_account_key TEXT NOT NULL,
        branch_id INTEGER NOT NULL, customer_id TEXT NOT NULL, customer_name TEXT, mobile_number TEXT, scheme_group_id TEXT NOT NULL,
        scheme_account_no TEXT NOT NULL, scheme_type TEXT, rso_name TEXT, rso_emp_code INTEGER, source_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE (cycle_month, scheme_account_key));
    CREATE TABLE crm.scheme_call_events (id BIGSERIAL PRIMARY KEY, task_id BIGINT NOT NULL REFERENCES crm.scheme_call_tasks(id),
        call_status TEXT NOT NULL, remark TEXT, follow_up_date DATE, actor_id INTEGER, actor_name TEXT, actor_role TEXT, actor_emp_code INTEGER,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
    CREATE TABLE kitty.scheme_customer_accounts (source_record_key TEXT PRIMARY KEY, _branch_id INTEGER, branch_code TEXT, customer_id TEXT NOT NULL,
        scheme_group_id TEXT NOT NULL, scheme_account_no TEXT NOT NULL, scheme_type TEXT, enrollment_date DATE, maturity_date DATE,
        group_status TEXT, pending_installments INTEGER, is_actionable BOOLEAN NOT NULL DEFAULT FALSE, seen_now BOOLEAN NOT NULL DEFAULT TRUE);
    CREATE TABLE kitty.scheme_calling_sync_log (status TEXT, started_at TIMESTAMPTZ, finished_at TIMESTAMPTZ, raw_rows INTEGER,
        normalized_rows INTEGER, actionable_rows INTEGER, missing_branch_ids INTEGER[], error TEXT);
    CREATE TABLE kitty.scheme_calling_branch_sync (branch_id INTEGER, coverage_state TEXT);
    CREATE TABLE payments.bill_facts (unique_bill_id TEXT PRIMARY KEY, unique_customer_id TEXT, _branch_id INTEGER, invoice_no TEXT,
        bill_first_date DATE, gross_invoice_amt NUMERIC(18,2), sales_return_value NUMERIC(18,2), has_return BOOLEAN NOT NULL DEFAULT FALSE,
        linked_unique_customer_id TEXT, rso_name TEXT);
    CREATE VIEW payments.v_bill_net AS SELECT * FROM payments.bill_facts;
    INSERT INTO core.branches (id, code, name) VALUES (7, 'TEST', 'Synthetic showroom'), (9, 'OTHER', 'Other showroom');
    INSERT INTO hr.employees VALUES
        (8,'Synthetic agent','123',TRUE,'user',7,ARRAY[7]),
        (9,'Second agent','456',TRUE,'user',7,ARRAY[7]),
        (10,'Other showroom agent','789',TRUE,'user',9,ARRAY[9]);
    INSERT INTO crm.customers (id, branch_id, cust_id, unique_customer_id, name, mobile, rso_emp_code) VALUES
        (50,7,'0012','7/0012','Synthetic customer','9876543210',123),
        (60,7,'0060','7/0060','Legacy customer','9123400000',777),
        (80,9,'0080','9/0080','Other showroom customer','9000000080',789);
    INSERT INTO crm.customers (id, branch_id, cust_id, unique_customer_id, name, mobile, rso_emp_code, contact_restriction, contact_restriction_reason,
        contact_restriction_source, contact_restriction_updated_at, contact_restriction_updated_by_type, contact_restriction_updated_by_id)
        VALUES (70,7,'0070','7/0070','Opted-out customer','9000000070',123,'do_not_contact','Asked not to be called','follow_up_action',NOW(),'employee',20);
    INSERT INTO payments.bill_facts VALUES
        ('2026/7/001182','7/0012',7,'SA/2026-27/1182','2026-09-13',86400,0,FALSE,'7/0012','AMIT KUMAR-12');`;

/* Noon IST today: always the same India day as NOW(), whatever the hour. */
const IST_NOON = "((date_trunc('day', NOW() AT TIME ZONE 'Asia/Kolkata') + INTERVAL '12 hours') AT TIME ZONE 'Asia/Kolkata')";
const TASKS = `INSERT INTO crm.customer_tasks (customer_id, workflow, source_event_key, reason, assigned_employee_id, task_state, due_at) VALUES
    (50, 'manual_follow_up', NULL, 'Due today, mine', 8, 'assigned', ${IST_NOON}),
    (50, 'manual_follow_up', NULL, 'Snoozed, mine', 8, 'snoozed', NOW() + INTERVAL '2 days'),
    (50, 'manual_follow_up', NULL, 'Open, unassigned, my customer', NULL, 'open', ${IST_NOON}),
    (60, 'manual_follow_up', NULL, 'Open, unassigned, another RSO''s customer', NULL, 'open', NOW() + INTERVAL '1 day'),
    (60, 'manual_follow_up', NULL, 'In progress, second agent', 9, 'in_progress', ${IST_NOON}),
    (60, 'thank_you_purchase', 'qc-ty-1', 'Thank-you, overdue', 8, 'assigned', NOW() - INTERVAL '2 hours'),
    (70, 'thank_you_purchase', 'qc-ty-2', 'Thank-you, opted out', 8, 'assigned', ${IST_NOON}),
    (70, 'manual_follow_up', NULL, 'Snoozed, opted out', 8, 'snoozed', ${IST_NOON}),
    (50, 'manual_follow_up', NULL, 'Completed today', 8, 'completed', ${IST_NOON}),
    (60, 'occasion', 'qc-occasion', 'Occasion history', 8, 'assigned', ${IST_NOON}),
    (80, 'manual_follow_up', NULL, 'Other showroom, open', 10, 'open', ${IST_NOON}),
    (50, 'manual_follow_up', NULL, 'Snoozed, second agent', 9, 'snoozed', NOW() + INTERVAL '1 day')`;

const admin = { account_type: 'admin', role: 'super_admin', sub: 1, full_name: 'Synthetic owner' };
const manager = { account_type: 'employee', role: 'branch_manager', sub: 20, branch_ids: [7], full_name: 'Synthetic manager' };
const agent = { account_type: 'employee', role: 'user', sub: 8, emp_code: '123', branch_ids: [7], full_name: 'Synthetic agent' };
const VIEWERS = [['super_admin', admin], ['branch_manager', manager], ['RSO', agent]];

/* Each viewer's scope, written independently of the service (RSO: their
   own assigned tasks, or unassigned ones of the customers they own). */
const SCOPE_SQL = {
    super_admin: 'TRUE',
    branch_manager: 'c.branch_id = 7',
    RSO: 'c.branch_id = 7 AND (t.assigned_employee_id = 8 OR (t.assigned_employee_id IS NULL AND c.rso_emp_code = 123))',
};
const ACTIVE = "t.task_state NOT IN ('completed','cancelled')";
const QUEUE = `${ACTIVE} AND t.workflow <> 'occasion'`;
const CONTACTABLE = "c.contact_restriction NOT IN ('do_not_call','do_not_contact')";
const TODAY = "(t.due_at AT TIME ZONE 'Asia/Kolkata')::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date";
/* Each list state as the list reads it by default: the call queues skip
   customers who opted out; All active and a named task state list them. */
const STATE_SQL = {
    due_today: `${QUEUE} AND ${TODAY} AND ${CONTACTABLE}`,
    overdue: `${QUEUE} AND t.due_at < NOW() AND ${CONTACTABLE}`,
    thank_you: `${QUEUE} AND t.workflow LIKE 'thank_you%' AND ${CONTACTABLE}`,
    active: QUEUE,
    snoozed: "t.task_state = 'snoozed'",
    open: "t.task_state = 'open'",
    assigned: "t.task_state = 'assigned'",
    in_progress: "t.task_state = 'in_progress'",
    completed: "t.task_state = 'completed'",
    cancelled: "t.task_state = 'cancelled'",
};
/* The queue search, written independently: "Synthetic" matches customer
   50's name; the digits 3210 match customer 50's mobile, for a viewer who
   sees numbers on every task, or only on tasks assigned to them (an RSO).
   No task here is bill-sourced, so the bill arm never matches. */
const searchSql = (viewer, user, q) => {
    if (q === 'Synthetic') return "c.name ILIKE '%Synthetic%'";
    if (q === '3210') {
        const mobile = "right(regexp_replace(c.mobile, '\\D', '', 'g'), 4) = '3210'";
        if (!contactMaskedFor(user, { purpose: 'display' })) return mobile;
        return `t.assigned_employee_id = ${Number(user.sub)} AND ${mobile}`;
    }
    throw new Error(`No oracle for the search ${q}.`);
};

const responseRecorder = () => {
    const state = { status: null, body: null };
    const res = { status(code) { state.status = code; return this; }, json(body) { state.body = body; return this; } };
    return { state, res };
};

test('queue-tab counts beside every list state, for every role, on PostgreSQL', { skip: disposable.skip, timeout: 180000 }, async () => {
    const db = disposable.pool;
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    try {
        await db.query(FIXTURE);
        await db.query(await readFile(migrationUrl, 'utf8'));
        await db.query(TASKS);
        pool.query = db.query.bind(db);
        pool.connect = db.connect.bind(db);
        invalidateRoster();

        const base = 'FROM crm.customer_tasks t JOIN crm.customers c ON c.id = t.customer_id';
        const oracleIds = async (viewer, state, search = 'TRUE') => (await db.query(
            `SELECT t.id ${base} WHERE ${SCOPE_SQL[viewer]} AND ${search} AND ${STATE_SQL[state]} ORDER BY t.id`)).rows.map((row) => Number(row.id));
        const oracleCounts = async (viewer, search = 'TRUE') => (await db.query(`SELECT
                ${QUEUE_COUNT_STATES.map((state) => `COUNT(*) FILTER (WHERE ${STATE_SQL[state]})::int AS ${state}`).join(', ')}
            ${base} WHERE ${SCOPE_SQL[viewer]} AND ${search}`)).rows[0];
        const ids = (result) => result.rows.map((row) => Number(row.id)).sort((a, b) => a - b);
        assert.deepEqual([...QUEUE_COUNT_STATES], ['due_today', 'overdue', 'thank_you', 'active']);

        /* The states the review found failing (due_today, snoozed, open), the
           other task states a More filters choice or a Customer MIS deep
           link can open, and the queue states that already worked. */
        const STATES = ['due_today', 'snoozed', 'open', 'assigned', 'in_progress', 'completed', 'cancelled', 'overdue', 'thank_you', 'active'];
        const covered = { nonEmpty: new Set() };
        for (const [viewer, user] of VIEWERS) {
            const counts = await oracleCounts(viewer);
            for (const state of STATES) {
                const label = `${viewer}, state ${state}, counts=1`;
                const result = await listTasks({ user, state, counts: '1' });
                assert.deepEqual(ids(result), await oracleIds(viewer, state), `${label}: the rows`);
                assert.equal(result.total, result.rows.length, `${label}: the total`);
                assert.deepEqual(result.counts, counts, `${label}: the tab counts do not depend on the list's own state`);
                if (result.rows.length) covered.nonEmpty.add(`${viewer}:${state}`);
            }
            /* Each tab's count is what that tab lists. */
            for (const state of QUEUE_COUNT_STATES) {
                assert.equal((await listTasks({ user, state })).total, counts[state], `${viewer}: the ${state} tab counts what it lists`);
            }
            for (const q of ['Synthetic', '3210']) {
                const search = searchSql(viewer, user, q);
                const searched = await oracleCounts(viewer, search);
                for (const state of ['due_today', 'snoozed', 'open', 'active']) {
                    const label = `${viewer}, state ${state}, q ${q}, counts=1`;
                    const result = await listTasks({ user, state, q, counts: 1 });
                    assert.deepEqual(ids(result), await oracleIds(viewer, state, search), `${label}: the rows`);
                    assert.deepEqual(result.counts, searched, `${label}: the counts read the same search`);
                    assert.equal(result.search, q);
                }
            }
        }
        /* The fixture really exercises the failing states for every role. */
        for (const viewer of ['super_admin', 'branch_manager', 'RSO']) {
            for (const state of ['due_today', 'snoozed', 'open']) assert.ok(covered.nonEmpty.has(`${viewer}:${state}`), `${viewer} lists some ${state} task`);
        }
        /* The oracle itself, on the parts that do not move with the hour: the
           RSO's own tasks and the unassigned one of their customer are active;
           another RSO's customer, the second agent's tasks, the other
           showroom, the completed task and the occasion are not; the
           opted-out thank-you is active but not in the Thank-you queue. Both
           noon-IST tasks are due today; the thank-you task two hours ago is
           overdue. */
        const agentCounts = await oracleCounts('RSO');
        assert.deepEqual([agentCounts.active, agentCounts.thank_you], [6, 1]);
        assert.ok(agentCounts.due_today >= 2 && agentCounts.overdue >= 1, JSON.stringify(agentCounts));

        /* Filters bound beside the state (a workflow, a contact filter, a
           showroom, an assignee, a due window) keep the counts' parameters
           in line with the list's. */
        const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
        for (const [viewer, user] of VIEWERS) {
            const filtered = await listTasks({ user, state: 'due_today', counts: '1', workflow: 'manual_follow_up', contactEligibility: 'all',
                branchIds: '7', dueFrom: today, dueTo: today, q: 'customer' });
            assert.ok(filtered.counts && Number.isInteger(filtered.counts.due_today), `${viewer}: filtered counts load`);
            assert.equal(filtered.counts.due_today, filtered.total, `${viewer}: with every filter the Due today tab counts what the list lists`);
            if (viewer !== 'RSO') {
                const byAssignee = await listTasks({ user, state: 'snoozed', counts: '1', assigneeId: '9', lastOutcome: 'none' });
                assert.deepEqual(ids(byAssignee), await oracleIds(viewer, 'snoozed', 't.assigned_employee_id = 9'), `${viewer}: snoozed for one assignee`);
                assert.equal(byAssignee.counts.active, (await listTasks({ user, state: 'active', assigneeId: '9', lastOutcome: 'none' })).total);
            }
        }

        /* A display-masked viewer that is not an employee account gets no
           mobile arm, and no unread parameter is bound for it. */
        const maskedAdminAccount = { account_type: 'admin', role: 'user', sub: 8, emp_code: '123', branch_ids: [7], full_name: 'Synthetic masked account' };
        const maskedSearch = await listTasks({ user: maskedAdminAccount, state: 'due_today', q: '3210', counts: '1' });
        assert.deepEqual(ids(maskedSearch), [], 'the number is not searchable for this viewer');
        assert.deepEqual(maskedSearch.counts, { due_today: 0, overdue: 0, thank_you: 0, active: 0 });
        assert.ok(ids(await listTasks({ user: maskedAdminAccount, state: 'all', q: 'Synthetic' })).length > 0, 'the name still is');

        /* The HTTP list answers 200 for the states that failed with 500. */
        for (const [viewer, user] of VIEWERS) {
            for (const query of [{ state: 'due_today', counts: '1' }, { state: 'snoozed', counts: '1' }, { state: 'open', counts: '1', q: 'Synthetic' }]) {
                const http = responseRecorder();
                await listController({ user, query }, http.res);
                assert.equal(http.state.status, 200, `${viewer} GET /crm/follow-ups ${JSON.stringify(query)} answers 200`);
                assert.deepEqual(http.state.body.counts, await oracleCounts(viewer, query.q ? searchSql(viewer, user, query.q) : 'TRUE'));
            }
        }
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
        invalidateRoster();
        await db.query('DROP SCHEMA IF EXISTS payments,kitty,crm,hr,core CASCADE').catch(() => {});
    }
});
