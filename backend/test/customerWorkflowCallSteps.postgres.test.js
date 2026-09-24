/* Call steps, queue search and queue counts on real PostgreSQL (DESIGN-R2-G3,
   20-Sep-2026; owner decisions, ninth batch, 19-Sep-2026):
     - D-Calling-workspace-deskto-4 / mobile-4: step 1 stores only whether
       the call got through (connected, no_answer, busy, switched_off,
       wrong_number) and step 2 the disposition, which only a connected call
       may carry; the MIS shows staff-logged connected calls on their own and
       keeps connected_calls for calling-system evidence.
     - mobile-4 / deskto-11: "Complete and schedule a callback" completes the
       task and creates a new linked callback task (same customer, same
       assignee, due at the chosen time); "Hand over to someone else" lets the
       assigned RSO move the task, never the customer, to a team member of the
       task's showroom, with a reason, audited.
     - deskto-3: the queue search (name, code, last mobile digits where the
       viewer sees the number, bill or invoice) and the queue-tab counts
       (due today, overdue, thank-you, all active) with each tab's own
       do-not-contact rule.
     - deskto-13: the source bill's RSO in the task detail.
     - deskto-12: a missing relation answers code 'storage_not_configured'.

   Run only against a newly created EMPTY loopback database, e.g.
   CALL_STEPS_TEST_URL=postgres://sunaar_test:...@127.0.0.1:55432/sunaar_call_steps_test_design_r2_g3
   (the shared guard refuses anything else), and drop it afterwards. */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { invalidateRoster } from '../src/services/branchRoster.service.js';
import {
    assignees, CALL_REACH_RESULTS, callbackEventKey, createTask, followUpMis, listTasks, recordCall, taskDetail,
} from '../src/services/customerWorkflow.service.js';
import { list as listController } from '../src/controllers/customerWorkflow.controller.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const migrationUrl = new URL('../db/migrations/2026_09_13_customer_workflows.sql', import.meta.url);
const disposable = await requireDisposableUrl('CALL_STEPS_TEST_URL', /^sunaar_call_steps_test_[a-z0-9_]+$/);
after(() => disposable.close());

/* The production shapes the services read (core.v_active_branches exposes
   is_active but does NOT filter on it), trimmed to what these checks touch. */
const FIXTURE = `CREATE SCHEMA core; CREATE SCHEMA hr; CREATE SCHEMA crm; CREATE SCHEMA kitty; CREATE SCHEMA payments;
    CREATE TABLE core.branches(id INTEGER PRIMARY KEY, code TEXT, name TEXT, city TEXT, is_active BOOLEAN NOT NULL DEFAULT TRUE, opened_on DATE);
    CREATE VIEW core.v_active_branches AS SELECT b.id, b.code, b.name, b.city, b.is_active, b.opened_on AS active_since, TRUE AS sells FROM core.branches b;
    CREATE TABLE hr.employees(id INTEGER PRIMARY KEY,full_name TEXT,emp_code TEXT,is_active BOOLEAN,role TEXT,branch_id INTEGER,branch_ids INTEGER[]);
    CREATE TABLE crm.customers(id BIGINT PRIMARY KEY,branch_id INTEGER,cust_id TEXT,unique_customer_id TEXT,name TEXT,mobile TEXT,rso_emp_code INTEGER,
        /* created_date: the date this showroom's customer ID was created - production
           has it (crm-schema.sql:48) and crm.v_customers exposes it (:247). The calling
           path reads it for "customer since" (OWNER_DECISIONS batch 10). */
        created_date DATE,
        rso_name TEXT, birthday DATE, anniversary DATE, corrected_birthday DATE, corrected_anniversary DATE, last_synced_at TIMESTAMPTZ DEFAULT NOW(),
        contact_restriction TEXT NOT NULL DEFAULT 'unknown', contact_restriction_reason TEXT, contact_restriction_source TEXT,
        contact_restriction_updated_at TIMESTAMPTZ, contact_restriction_updated_by_type TEXT, contact_restriction_updated_by_id INTEGER,
        contact_restriction_updated_by_name TEXT,
        CONSTRAINT customers_contact_restriction_check CHECK (contact_restriction IN ('unknown','allowed','do_not_call','do_not_contact')));
    CREATE VIEW crm.v_customers AS
        SELECT c.id, c.branch_id, b.code AS branch_code, b.name AS branch_name, c.cust_id AS customer_id, c.name AS customer_name,
               c.unique_customer_id, c.mobile, c.rso_name, c.rso_emp_code, c.last_synced_at, c.created_date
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
        (10,'Other showroom agent','789',TRUE,'user',9,ARRAY[9]),
        (11,'Retired agent','321',FALSE,'user',7,ARRAY[7]);
    INSERT INTO crm.customers (id, branch_id, cust_id, unique_customer_id, name, mobile, rso_emp_code) VALUES
        (50,7,'0012','7/0012','Synthetic customer','9876543210',123),
        (60,7,'0060','7/0060','Legacy customer','9123400000',777);
    /* The two seeded customers were created before the 2026-09-13 bill below, so
       "customer since" has a real date to read rather than only the NULL path. */
    UPDATE crm.customers SET created_date = DATE '2024-04-02' WHERE id = 50;
    UPDATE crm.customers SET created_date = DATE '2019-11-21' WHERE id = 60;
    INSERT INTO crm.customers (id, branch_id, cust_id, unique_customer_id, name, mobile, rso_emp_code, contact_restriction, contact_restriction_reason,
        contact_restriction_source, contact_restriction_updated_at, contact_restriction_updated_by_type, contact_restriction_updated_by_id)
        VALUES (70,7,'0070','7/0070','Opted-out customer','9000000070',123,'do_not_contact','Asked not to be called','follow_up_action',NOW(),'employee',20);
    INSERT INTO payments.bill_facts VALUES
        ('2026/7/001182','7/0012',7,'SA/2026-27/1182','2026-09-13',86400,0,FALSE,'7/0012','AMIT KUMAR-12');`;

const responseRecorder = () => {
    const state = { status: null, body: null };
    const res = { status(code) { state.status = code; return this; }, json(body) { state.body = body; return this; } };
    return { state, res };
};

test('call steps, linked callback, hand-over, queue search and counts on PostgreSQL', { skip: disposable.skip, timeout: 180000 }, async () => {
    const db = disposable.pool;
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    try {
        await db.query(FIXTURE);
        await db.query(await readFile(migrationUrl, 'utf8'));
        pool.query = db.query.bind(db);
        pool.connect = db.connect.bind(db);
        invalidateRoster();
        const admin = { account_type: 'admin', role: 'super_admin', sub: 1, full_name: 'Synthetic owner' };
        const agent = { account_type: 'employee', role: 'user', sub: 8, emp_code: '123', branch_ids: [7], full_name: 'Synthetic agent' };
        const second = { account_type: 'employee', role: 'user', sub: 9, emp_code: '456', branch_ids: [7], full_name: 'Second agent' };
        const inHours = (hours) => new Date(Date.now() + hours * 3_600_000).toISOString();
        const stateOf = async (id) => (await db.query('SELECT * FROM crm.customer_tasks WHERE id=$1', [id])).rows[0];
        const eventsOf = async (id) => (await db.query('SELECT event_type, reason, before_state, after_state FROM crm.customer_activity_events WHERE task_id=$1 ORDER BY id', [id])).rows;
        const ownerOf = async () => (await db.query('SELECT rso_emp_code FROM crm.customers WHERE id=50')).rows[0].rso_emp_code;

        assert.deepEqual([...CALL_REACH_RESULTS], ['connected', 'no_answer', 'busy', 'switched_off', 'wrong_number']);

        /* â”€â”€ Step 3 "Complete and schedule a callback" â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
        const created = await createTask({ user: admin, customerId: '7/0012', reason: 'Thank the customer for the ring', dueAt: inHours(2),
            assigneeId: 8, sourceType: 'sale', sourceRef: '2026/7/001182', requestKey: 'r2g3-create-task-a-01' });
        const taskA = Number(created.task.id);
        const callbackDue = inHours(72);
        const completeWithCallback = { user: agent, taskId: taskA, version: 1, outcome: 'connected', disposition: 'interested_in_more',
            remark: 'Wants matching earrings', nextState: 'completed_callback', nextAction: 'callback', dueAt: callbackDue, requestKey: 'r2g3-call-callback-001' };
        const first = await recordCall(completeWithCallback);
        const replayed = await recordCall(completeWithCallback);
        assert.ok(first.callbackTaskId, 'the answer names the new callback task');
        assert.equal(String(replayed.callbackTaskId), String(first.callbackTaskId), 'a replay returns the same callback task');
        const taskB = Number(first.callbackTaskId);
        const completed = await stateOf(taskA);
        assert.equal(completed.task_state, 'completed', 'this task is completed');
        assert.deepEqual([completed.claimed_by_type, completed.claimed_at], [null, null]);
        const callback = await stateOf(taskB);
        assert.deepEqual([callback.workflow, callback.task_state, Number(callback.assigned_employee_id), Number(callback.customer_id)],
            ['callback', 'assigned', 8, 50], 'a new callback task for the same customer and the same assignee');
        assert.equal(callback.source_event_key, callbackEventKey(taskA, completed.version), 'linked to the completed task and its version');
        assert.deepEqual([callback.source_type, callback.source_ref], ['sale', '2026/7/001182'], 'it keeps the source reference');
        assert.equal(callback.due_at.toISOString(), callbackDue);
        assert.match(callback.reason, new RegExp(`^Callback from follow-up ${taskA}: Wants matching earrings$`));
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM crm.customer_tasks WHERE workflow='callback'")).rows[0].n, 1, 'no second callback task');
        const [call] = (await db.query('SELECT business_outcome, disposition, next_action FROM crm.customer_calls WHERE task_id=$1', [taskA])).rows;
        assert.deepEqual(call, { business_outcome: 'connected', disposition: 'interested_in_more', next_action: 'callback' },
            'reachability and the customer\'s answer are stored apart');
        const eventsA = await eventsOf(taskA);
        assert.deepEqual(eventsA.map((row) => row.event_type), ['task_created', 'manual_call_logged', 'callback_task_created']);
        assert.equal(Number(eventsA[2].after_state.id), taskB, 'the completed task\'s history names the callback task');
        assert.deepEqual((await eventsOf(taskB)).map((row) => row.event_type), ['task_created']);
        await assert.rejects(recordCall({ ...completeWithCallback, version: 1, dueAt: inHours(-1), requestKey: 'r2g3-call-callback-002' }), { status: 409 },
            'a closed task takes no further call');

        /* Step 2 needs a connected call; a callback needs a future time. */
        const created2 = await createTask({ user: admin, customerId: '7/0012', reason: 'Second follow-up', dueAt: inHours(3), assigneeId: 8,
            confirmOverlap: true, requestKey: 'r2g3-create-task-c-01' });
        const taskC = Number(created2.task.id);
        await assert.rejects(recordCall({ user: agent, taskId: taskC, version: 1, outcome: 'switched_off', disposition: 'satisfied', requestKey: 'r2g3-refuse-00000001' }),
            (error) => error.status === 400 && error.field === 'disposition');
        await assert.rejects(recordCall({ user: agent, taskId: taskC, version: 1, outcome: 'connected', nextState: 'completed_callback', requestKey: 'r2g3-refuse-00000002' }),
            (error) => error.status === 400 && error.field === 'dueAt');
        await assert.rejects(recordCall({ user: agent, taskId: taskC, version: 1, outcome: 'connected', disposition: 'do_not_contact', remark: 'Stop calling',
            nextState: 'completed_callback', dueAt: inHours(5), requestKey: 'r2g3-refuse-00000003' }), (error) => error.status === 400 && error.field === 'nextState');
        await assert.rejects(recordCall({ user: agent, taskId: taskC, version: 1, outcome: 'connected', nextState: 'teleport', requestKey: 'r2g3-refuse-00000004' }),
            (error) => error.status === 400 && error.field === 'nextState');

        /* â”€â”€ Step 3 "Hand over to someone else" â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
        const candidates = await assignees({ user: agent, taskId: taskB });
        assert.deepEqual(candidates.rows.map((row) => Number(row.id)), [9],
            'active team members of the task\'s showroom, without the current assignee, the other showroom or an inactive one');
        await assert.rejects(assignees({ user: second, taskId: taskB }), { status: 404 }, 'outside the viewer\'s scope');
        const handOver = { user: agent, taskId: taskB, version: 1, outcome: 'no_answer', remark: 'Rang twice', nextState: 'handed_over' };
        await assert.rejects(recordCall({ ...handOver, handOverTo: 9, requestKey: 'r2g3-handover-000001' }),
            (error) => error.status === 400 && error.field === 'handOverReason', 'a reason is required');
        await assert.rejects(recordCall({ ...handOver, handOverTo: 10, handOverReason: 'Leave', requestKey: 'r2g3-handover-000002' }),
            (error) => error.status === 400 && error.field === 'handOverTo', 'never to another showroom');
        await assert.rejects(recordCall({ ...handOver, handOverTo: 11, handOverReason: 'Leave', requestKey: 'r2g3-handover-000003' }),
            (error) => error.status === 400 && error.field === 'handOverTo', 'never to an inactive team member');
        await assert.rejects(recordCall({ ...handOver, handOverTo: 8, handOverReason: 'Leave', requestKey: 'r2g3-handover-000004' }),
            (error) => error.status === 400 && error.field === 'handOverTo', 'never to the current assignee');
        assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM crm.customer_calls WHERE task_id=$1', [taskB])).rows[0].n, 0, 'a refusal writes nothing');
        const handed = await recordCall({ ...handOver, handOverTo: '9', handOverReason: 'On leave tomorrow', requestKey: 'r2g3-handover-000005' });
        assert.deepEqual(handed.handedOverTo, { id: 9, name: 'Second agent' });
        const moved = await stateOf(taskB);
        assert.deepEqual([Number(moved.assigned_employee_id), moved.task_state, moved.claimed_by_type], [9, 'assigned', null]);
        assert.equal(await ownerOf(), 123, 'the customer stays with their RSO: only the task moves');
        const eventsB = await eventsOf(taskB);
        assert.deepEqual(eventsB.map((row) => row.event_type), ['task_created', 'manual_call_logged', 'task_hand_over']);
        assert.equal(eventsB[2].reason, 'On leave tomorrow');
        assert.deepEqual([Number(eventsB[2].before_state.assigned_employee_id), Number(eventsB[2].after_state.assigned_employee_id)], [8, 9]);
        await assert.rejects(taskDetail({ user: agent, taskId: taskB }), { status: 404 }, 'the handed-over task leaves the RSO\'s queue');
        assert.equal((await taskDetail({ user: second, taskId: taskB })).task.assignee_name, 'Second agent');

        /* Only the assigned RSO (or a manager) may hand over. */
        const { rows: [unassigned] } = await db.query(`INSERT INTO crm.customer_tasks (customer_id, reason, task_state, due_at)
            VALUES (50, 'Unassigned follow-up of my customer', 'open', NOW() + INTERVAL '1 day') RETURNING id`);
        await assert.rejects(recordCall({ user: agent, taskId: unassigned.id, version: 1, outcome: 'busy', nextState: 'handed_over', handOverTo: 9,
            handOverReason: 'Busy week', requestKey: 'r2g3-handover-000006' }), { status: 403 });
        await assert.rejects(assignees({ user: agent, taskId: unassigned.id }), { status: 403 });
        const managerHandOver = await recordCall({ user: { account_type: 'employee', role: 'branch_manager', sub: 20, branch_ids: [7], full_name: 'Synthetic manager' },
            taskId: unassigned.id, version: 1, outcome: 'wrong_number', nextState: 'handed_over', handOverTo: 8, handOverReason: 'Agent knows the family',
            requestKey: 'r2g3-handover-000007' });
        assert.equal(managerHandOver.handedOverTo.id, 8, 'a manager keeps the right to move a task');

        /* An older screen's business code is still accepted and reads as reached. */
        await recordCall({ user: agent, taskId: taskC, version: 1, outcome: 'interested', disposition: 'satisfied', requestKey: 'r2g3-legacy-code-0001' });

        /* â”€â”€ Queue search and counts â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
        const ids = (result) => result.rows.map((row) => Number(row.id)).sort((a, b) => a - b);
        assert.ok(ids(await listTasks({ user: admin, state: 'all', q: 'synthetic CUST' })).includes(taskA), 'name, any case');
        assert.ok(ids(await listTasks({ user: admin, state: 'all', q: '0012' })).includes(taskA), 'customer code');
        assert.ok(ids(await listTasks({ user: admin, state: 'all', q: '3210' })).includes(taskA), 'last mobile digits for a viewer who sees numbers');
        const byInvoice = await listTasks({ user: admin, state: 'all', q: 'sa/2026-27/1182' });
        assert.deepEqual(ids(byInvoice), [taskA, taskB].sort((a, b) => a - b), 'the invoice finds the bill-sourced tasks, any case');
        assert.equal(byInvoice.search_bills, 'ok');
        assert.deepEqual(ids(await listTasks({ user: admin, state: 'all', q: '2026/7/001182' })), [taskA, taskB].sort((a, b) => a - b), 'the bill key');
        assert.deepEqual(ids(await listTasks({ user: admin, state: 'all', q: 'nobody-matches-this' })), []);
        await assert.rejects(listTasks({ user: admin, q: 'x'.repeat(101) }), { status: 400 });
        /* A masked viewer (an RSO) finds a number only on tasks assigned to
           them: taskC is assigned to the agent, the unassigned task was
           handed to the agent too; taskB now belongs to someone else. */
        const agentPhone = ids(await listTasks({ user: agent, state: 'all', q: '3210' }));
        assert.ok(agentPhone.includes(taskC) && !agentPhone.includes(taskB));
        const { rows: [ownUnassigned] } = await db.query(`INSERT INTO crm.customer_tasks (customer_id, reason, task_state, due_at)
            VALUES (50, 'Another unassigned follow-up', 'open', NOW() + INTERVAL '1 day') RETURNING id`);
        assert.equal(ids(await listTasks({ user: agent, state: 'all', q: '3210' })).includes(Number(ownUnassigned.id)), false,
            'the masked number of an unassigned task is not searchable');
        assert.ok(ids(await listTasks({ user: agent, state: 'all', q: 'Synthetic' })).includes(Number(ownUnassigned.id)), 'its name is');

        await db.query(`INSERT INTO crm.customer_tasks (customer_id, workflow, source_event_key, reason, assigned_employee_id, task_state, due_at) VALUES
            (60, 'thank_you_purchase', 'r2g3-ty-1', 'Thank-you, overdue', 8, 'assigned', NOW() - INTERVAL '2 hours'),
            (70, 'thank_you_purchase', 'r2g3-ty-2', 'Thank-you, opted out', 8, 'assigned', NOW() - INTERVAL '3 hours'),
            (60, 'occasion', 'r2g3-occasion', 'Occasion history', 8, 'completed', NOW() - INTERVAL '1 hour')`);
        const counted = await listTasks({ user: admin, state: 'active', counts: '1' });
        const expected = (await db.query(`SELECT
                COUNT(*) FILTER (WHERE t.task_state NOT IN ('completed','cancelled') AND t.workflow <> 'occasion')::int AS active,
                COUNT(*) FILTER (WHERE t.task_state NOT IN ('completed','cancelled') AND t.workflow <> 'occasion' AND t.due_at < NOW() AND c.contact_restriction NOT IN ('do_not_call','do_not_contact'))::int AS overdue,
                COUNT(*) FILTER (WHERE t.task_state NOT IN ('completed','cancelled') AND t.workflow LIKE 'thank_you%' AND c.contact_restriction NOT IN ('do_not_call','do_not_contact'))::int AS thank_you,
                COUNT(*) FILTER (WHERE t.task_state NOT IN ('completed','cancelled') AND t.workflow <> 'occasion'
                    AND (t.due_at AT TIME ZONE 'Asia/Kolkata')::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                    AND c.contact_restriction NOT IN ('do_not_call','do_not_contact'))::int AS due_today
            FROM crm.customer_tasks t JOIN crm.customers c ON c.id=t.customer_id`)).rows[0];
        assert.deepEqual(counted.counts, expected, 'each tab counts its own queue');
        assert.equal(counted.counts.thank_you, 1, 'the opted-out customer\'s thank-you call is not in the Thank-you queue');
        assert.equal(counted.total, counted.counts.active, 'All active counts what the active list lists');
        const thankYou = await listTasks({ user: admin, state: 'thank_you' });
        assert.equal(thankYou.total, 1);
        assert.equal(thankYou.contact_restricted_skipped, 1, 'the list says how many opted-out customers it skipped');
        assert.equal((await listTasks({ user: admin, state: 'active' })).counts, undefined, 'counts only when asked');
        const narrowed = await listTasks({ user: admin, state: 'active', counts: 1, q: 'Legacy' });
        assert.deepEqual([narrowed.counts.thank_you, narrowed.counts.active], [1, 1], 'the counts read the same search as the list');

        /* The HTTP list passes q and counts through. */
        const http = responseRecorder();
        await listController({ user: admin, query: { state: 'thank_you', q: 'Legacy', counts: '1' } }, http.res);
        assert.equal(http.state.status, 200);
        assert.equal(http.state.body.search, 'Legacy');
        assert.equal(http.state.body.counts.thank_you, 1);

        /* â”€â”€ MIS and bill RSO â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
        const mis = await followUpMis({ user: admin });
        assert.equal(mis.connected_calls, null, 'no calling system: connected_calls stays unavailable');
        assert.equal(mis.connected_logged_calls, 2, 'staff-logged connected calls: the connected call and the older reached code');
        assert.equal(mis.attempts, 4, 'refused saves wrote no attempt and the replay added none');
        assert.ok(mis.callbacks_scheduled >= 1, 'a created callback task counts as a scheduled callback');
        const detail = await taskDetail({ user: admin, taskId: taskA });
        assert.deepEqual([detail.context.source.bill.invoice_no, detail.context.source.bill.rso_name, detail.context.source.bill.rso_status],
            ['SA/2026-27/1182', 'AMIT KUMAR-12', 'ok']);
        assert.deepEqual(detail.history.map((row) => row.event_type).slice(0, 2), ['callback_task_created', 'manual_call_logged']);

        /* deskto-12: a missing relation says so with a code. */
        pool.query = async () => { throw Object.assign(new Error('relation missing'), { code: '42P01' }); };
        const missing = responseRecorder();
        await listController({ user: admin, query: {} }, missing.res);
        assert.equal(missing.state.status, 503);
        assert.equal(missing.state.body.code, 'storage_not_configured');
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
        invalidateRoster();
        await db.query('DROP SCHEMA IF EXISTS payments,kitty,crm,hr,core CASCADE').catch(() => {});
    }
});
