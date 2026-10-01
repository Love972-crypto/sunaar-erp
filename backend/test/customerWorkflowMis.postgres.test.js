/* CRM operations MIS on real PostgreSQL (W6-01, CRM-10).
 *
 * Proves the figures that are easy to get quietly wrong: attempts are calls
 * while unique customers are people, a task completed after its due time is
 * not "on time", an empty denominator stays null instead of becoming a zero
 * or a 0%, and a manager sees only their own showrooms. The scheme-calling
 * arm is read through a savepoint, so a database without those tables reports
 * the figure as unavailable instead of failing the whole report.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { invalidateRoster } from '../src/services/branchRoster.service.js';
import { followUpMis, istDay } from '../src/services/customerWorkflow.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const migrationUrl = new URL('../db/migrations/2026_09_13_customer_workflows.sql', import.meta.url);

/* The shared guard refuses non-loopback URLs, ?host= redirects and any
   database that already holds schemas or relations. It never creates, reuses
   or drops a database; the suite routes the service through its own pool. */
const disposable = await requireDisposableUrl('CUSTOMER_WORKFLOW_MIS_TEST_URL', /^sunaar_crm_mis_test_[a-z0-9_]+$/);
after(() => disposable.close());

/* Synthetic source contracts. core.v_active_branches keeps the production
   shape: it exposes is_active but does NOT filter on it, so every roster read
   must add the filter itself. */
const FIXTURE = `CREATE SCHEMA core; CREATE SCHEMA hr; CREATE SCHEMA crm;
    CREATE TABLE core.branches(id INTEGER PRIMARY KEY, code TEXT, name TEXT, city TEXT,
        is_active BOOLEAN NOT NULL DEFAULT TRUE, opened_on DATE, sells BOOLEAN NOT NULL DEFAULT TRUE);
    CREATE VIEW core.v_active_branches AS
        SELECT b.id, b.code, b.name, b.city, b.is_active, b.opened_on AS active_since, TRUE AS sells FROM core.branches b;
    CREATE TABLE hr.employees(id INTEGER PRIMARY KEY, full_name TEXT, emp_code TEXT, is_active BOOLEAN,
        role TEXT, branch_id INTEGER, branch_ids INTEGER[]);
    CREATE TABLE crm.customers(id BIGINT PRIMARY KEY, branch_id INTEGER, cust_id TEXT, unique_customer_id TEXT,
        name TEXT, mobile TEXT, rso_emp_code INTEGER, rso_name TEXT,
        -- The approved opt-out columns (OQ-04) and all three CHECKs, as
        -- backend/db/crm-schema.sql defines them (the shape CHECK included, so
        -- an incomplete restriction record fails here as it would in production).
        contact_restriction                 TEXT NOT NULL DEFAULT 'unknown',
        contact_restriction_reason          TEXT,
        contact_restriction_source          TEXT,
        contact_restriction_updated_at      TIMESTAMPTZ,
        contact_restriction_updated_by_type TEXT,
        contact_restriction_updated_by_id   INTEGER,
        contact_restriction_updated_by_name TEXT,
        CONSTRAINT customers_contact_restriction_check
            CHECK (contact_restriction IN ('unknown','allowed','do_not_call','do_not_contact')),
        CONSTRAINT customers_contact_restriction_source_check
            CHECK (contact_restriction_source IS NULL
                OR contact_restriction_source IN ('call_disposition','follow_up_action')),
        CONSTRAINT customers_contact_restriction_shape
            CHECK (COALESCE(
                (contact_restriction = 'unknown'
                    AND contact_restriction_reason IS NULL AND contact_restriction_source IS NULL
                    AND contact_restriction_updated_at IS NULL AND contact_restriction_updated_by_type IS NULL
                    AND contact_restriction_updated_by_id IS NULL AND contact_restriction_updated_by_name IS NULL)
                OR (contact_restriction <> 'unknown'
                    AND contact_restriction_reason IS NOT NULL
                    AND length(contact_restriction_reason) BETWEEN 1 AND 2000
                    AND btrim(contact_restriction_reason) <> ''
                    AND contact_restriction_source IS NOT NULL
                    AND contact_restriction_updated_at IS NOT NULL
                    AND contact_restriction_updated_by_type IS NOT NULL
                    AND contact_restriction_updated_by_type IN ('admin','employee')
                    AND contact_restriction_updated_by_id IS NOT NULL),
                FALSE)));
    CREATE TABLE crm.scheme_call_tasks(id BIGSERIAL PRIMARY KEY, cycle_month DATE NOT NULL,
        scheme_account_key TEXT NOT NULL, branch_id INTEGER NOT NULL REFERENCES core.branches(id),
        customer_id TEXT NOT NULL, scheme_group_id TEXT, scheme_account_no TEXT, rso_name TEXT, rso_emp_code INTEGER);
    CREATE TABLE crm.scheme_call_events(id BIGSERIAL PRIMARY KEY,
        task_id BIGINT NOT NULL REFERENCES crm.scheme_call_tasks(id), call_status TEXT NOT NULL,
        remark TEXT, follow_up_date DATE, actor_id INTEGER, actor_name TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
    INSERT INTO core.branches VALUES(7,'TEST','Test showroom',NULL,TRUE,'2020-01-01'),
        (9,'OTHER','Other showroom',NULL,TRUE,'2020-01-01');
    INSERT INTO hr.employees VALUES(8,'Synthetic agent','123',TRUE,'user',7,ARRAY[7]),
        (9,'Other agent','456',TRUE,'user',7,ARRAY[7]);
    INSERT INTO crm.customers VALUES(50,7,'0012','7/0012','Synthetic customer',NULL,123,'ASHA'),
        (51,7,'0013','7/0013','Second customer',NULL,123,'ASHA');`;

test('follow-up MIS separates attempts from customers, keeps empty denominators null and scopes by showroom', {
    skip: disposable.skip,
    timeout: 180000,
}, async (t) => {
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
        const manager9 = { account_type: 'employee', role: 'branch_manager', sub: 20, branch_ids: [9], full_name: 'Other showroom manager' };
        /* The window starts a whole month back, so every NOW()-relative row
           below is inside it whatever time of day the suite runs. */
        const today = istDay();
        const [year, month] = today.split('-').map(Number);
        const period = { from: new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 10), to: today };

        /* Two tasks of ONE customer, three attempts across them. */
        const { rows: seeded } = await db.query(`INSERT INTO crm.customer_tasks
            (customer_id,workflow,reason,assigned_employee_id,task_state,due_at,created_at) VALUES
            (50,'manual_follow_up','First task of the customer',8,'in_progress',NOW()+INTERVAL '2 hours',NOW()),
            (50,'manual_follow_up','Second task of the same customer',8,'in_progress',NOW()+INTERVAL '3 hours',NOW())
            RETURNING id, reason`);
        const taskA = seeded.find((row) => row.reason.startsWith('First')).id;
        const taskB = seeded.find((row) => row.reason.startsWith('Second')).id;
        await db.query(`INSERT INTO crm.customer_calls
            (task_id,customer_id,attempt_at,direction,business_outcome,actor_type,actor_id,actor_name) VALUES
            ($1,50,NOW(),'outbound','no_answer','employee',8,'Synthetic agent'),
            ($1,50,NOW(),'outbound','busy','employee',8,'Synthetic agent'),
            ($2,50,NOW(),'outbound','interested','employee',8,'Synthetic agent')`, [taskA, taskB]);

        const mis = await followUpMis({ user: admin, ...period });
        assert.equal(mis.attempts, 3, 'three logged attempts');
        assert.equal(mis.unique_customers_contacted, 1, 'all three attempts reached for the same customer');
        assert.equal(mis.connected_calls, null, 'nothing proves a hand-logged call connected');
        assert.equal(mis.connected_calls_basis, 'manual_logging_only');
        assert.equal(mis.provider_calls, 0);
        assert.equal(mis.open_active, 2);
        assert.equal(mis.active_overdue_now, 0);
        assert.equal(mis.active_overdue_contactable, 0, 'the opt-out columns are present, so the split is a count, not null');
        assert.equal(mis.active_overdue_restricted, 0);
        assert.equal(mis.tasks_created, 2);
        assert.deepEqual(mis.outcomes, { no_answer: 1, busy: 1, interested: 1 });
        assert.equal(mis.thank_you_sla, null, 'no thank-you task was due: an empty denominator is not 0%');
        assert.deepEqual(mis.range, { from: period.from, to: period.to });
        assert.equal(mis.timezone, 'Asia/Kolkata');
        assert.deepEqual(mis.agents.map((row) => [row.name, row.open_active, row.attempts, row.unique_customers]),
            [['Synthetic agent', 2, 3, 1]]);
        assert.deepEqual(mis.workflows.map((row) => [row.workflow, row.open_active, row.attempts]),
            [['manual_follow_up', 2, 3]]);

        await t.test('a task completed after its due time is not counted on time', async () => {
            await db.query(`INSERT INTO crm.customer_tasks
                (customer_id,workflow,reason,assigned_employee_id,task_state,due_at,created_at,completed_at) VALUES
                (50,'manual_follow_up','Completed after the due time',8,'completed',NOW()-INTERVAL '2 hours',NOW(),NOW()),
                (50,'manual_follow_up','Completed before the due time',8,'completed',NOW()+INTERVAL '2 hours',NOW(),NOW())`);
            const counted = await followUpMis({ user: admin, ...period });
            assert.equal(counted.tasks_completed, 2);
            assert.equal(counted.completed_in_period, 2);
            assert.equal(counted.callbacks_completed_on_time, 1, 'only the one finished before its due time');
        });

        await t.test('a thank-you SLA reports its own denominator once thank-you work exists', async () => {
            await db.query(`INSERT INTO crm.customer_tasks
                (customer_id,workflow,reason,assigned_employee_id,task_state,due_at,created_at,completed_at) VALUES
                (51,'thank_you_purchase','Thanked before the due time',8,'completed',NOW(),NOW(),NOW()),
                (51,'thank_you_purchase','Thanked after the due time',8,'completed',NOW()-INTERVAL '5 minutes',NOW(),NOW())`);
            const sla = await followUpMis({ user: admin, ...period });
            assert.deepEqual(sla.thank_you_sla, { on_time: 1, due: 2, rate_pct: 50 });
            const queues = Object.fromEntries(sla.workflows.map((row) => [row.workflow, row.tasks_completed]));
            assert.equal(queues.thank_you_purchase, 2);
        });

        await t.test('assignment and callback events are read from the activity history', async () => {
            await db.query(`INSERT INTO crm.customer_activity_events
                (customer_id,task_id,event_type,actor_type,actor_id,actor_name,after_state,request_key,request_fingerprint,result) VALUES
                (50,$1,'task_created','employee',8,'Synthetic agent','{"assigned_employee_id":8,"task_state":"assigned"}'::jsonb,'mis-created-0001','fp-1','{}'::jsonb),
                (50,$2,'task_assign','employee',8,'Synthetic agent','{"assigned_employee_id":9,"task_state":"assigned"}'::jsonb,'mis-assign-0001','fp-2','{}'::jsonb),
                (50,$1,'manual_call_logged','employee',8,'Synthetic agent','{"task_state":"snoozed"}'::jsonb,'mis-snooze-0001','fp-3','{}'::jsonb),
                (50,$1,'task_created','employee',8,'Synthetic agent','{"assigned_employee_id":null,"task_state":"open"}'::jsonb,'mis-created-0002','fp-4','{}'::jsonb)`,
            [taskA, taskB]);
            const events = await followUpMis({ user: admin, ...period });
            assert.equal(events.tasks_assigned, 2, 'a created-with-owner and a later reassignment, counted once per task');
            assert.equal(events.callbacks_scheduled, 1);
        });

        await t.test('provider connection evidence replaces the manual-logging basis', async () => {
            const { rows: [taskC] } = await db.query(`INSERT INTO crm.customer_tasks
                (customer_id,workflow,reason,assigned_employee_id,task_state,due_at,created_at)
                VALUES (51,'manual_follow_up','Provider evidence task',9,'in_progress',NOW()+INTERVAL '4 hours',NOW()) RETURNING id`);
            await db.query(`INSERT INTO crm.customer_calls
                (task_id,customer_id,attempt_at,direction,business_outcome,evidence_source,technical_state,duration_seconds,actor_type,actor_id,actor_name)
                VALUES ($1,51,NOW(),'outbound','interested','provider','connected',42,'employee',9,'Other agent')`, [taskC.id]);
            const provider = await followUpMis({ user: admin, ...period });
            assert.equal(provider.attempts, 4);
            assert.equal(provider.unique_customers_contacted, 2);
            assert.equal(provider.connected_calls, 1);
            assert.equal(provider.connected_calls_basis, 'provider_connection_evidence');
            const other = provider.agents.find((row) => row.name === 'Other agent');
            assert.deepEqual([other.attempts, other.unique_customers, other.open_active], [1, 1, 1]);
        });

        await t.test('a manager sees only their own showrooms', async () => {
            const scoped = await followUpMis({ user: manager9, ...period });
            assert.equal(scoped.open_active, 0);
            assert.equal(scoped.attempts, 0);
            assert.equal(scoped.unique_customers_contacted, 0);
            assert.equal(scoped.tasks_completed, 0);
            assert.equal(scoped.thank_you_sla, null);
            assert.deepEqual(scoped.agents, []);
            assert.deepEqual(scoped.workflows, []);
        });

        await t.test('scheme calling is counted as events and distinct accounts, and stays null when its storage is absent', async () => {
            const { rows: [schemeTask] } = await db.query(`INSERT INTO crm.scheme_call_tasks
                (cycle_month,scheme_account_key,branch_id,customer_id,scheme_group_id,scheme_account_no,rso_emp_code)
                VALUES (date_trunc('month',NOW())::date,'7/0012/G1/A1',7,'0012','G1','A1',123) RETURNING id`);
            await db.query(`INSERT INTO crm.scheme_call_events (task_id,call_status,created_at)
                VALUES ($1,'follow_up',NOW()),($1,'paid_resolved',NOW())`, [schemeTask.id]);
            assert.deepEqual((await followUpMis({ user: admin, ...period })).scheme_calls, { events: 2, distinct_tasks: 1 });
            assert.deepEqual((await followUpMis({ user: manager9, ...period })).scheme_calls, { events: 0, distinct_tasks: 0 });

            /* The requested showroom narrows this register exactly as it
               narrows tasks, attempts and agents, so the panel never shows a
               role-wide scheme figure beside showroom-filtered ones. */
            const { rows: [otherTask] } = await db.query(`INSERT INTO crm.scheme_call_tasks
                (cycle_month,scheme_account_key,branch_id,customer_id,scheme_group_id,scheme_account_no,rso_emp_code)
                VALUES (date_trunc('month',NOW())::date,'9/0001/G9/A9',9,'0001','G9','A9',456) RETURNING id`);
            await db.query("INSERT INTO crm.scheme_call_events (task_id,call_status,created_at) VALUES ($1,'no_answer',NOW())", [otherTask.id]);
            assert.deepEqual((await followUpMis({ user: admin, ...period })).scheme_calls, { events: 3, distinct_tasks: 2 },
                'unfiltered, an admin still sees both showrooms');
            const onlySeven = await followUpMis({ user: admin, ...period, branchIds: [7] });
            assert.deepEqual(onlySeven.scheme_calls, { events: 2, distinct_tasks: 1 }, 'the showroom filter applies to scheme calling too');
            assert.equal(onlySeven.attempts, 4, 'the same filter leaves showroom 7 attempts in place');
            assert.match(onlySeven.basis.scheme_calls, /showroom filter/);
            const onlyNine = await followUpMis({ user: admin, ...period, branchIds: [9] });
            assert.deepEqual(onlyNine.scheme_calls, { events: 1, distinct_tasks: 1 });
            assert.equal(onlyNine.attempts, 0, 'showroom 9 has no follow-up work, and no wider scheme figure either');
            assert.deepEqual((await followUpMis({ user: manager9, ...period, branchIds: [7] })).scheme_calls,
                { events: 0, distinct_tasks: 0 }, 'a manager cannot widen their own scope through the filter');

            await db.query('DROP TABLE crm.scheme_call_events, crm.scheme_call_tasks');
            const without = await followUpMis({ user: admin, ...period });
            assert.equal(without.scheme_calls, null, 'a missing register is unavailable, never zero');
            assert.equal(without.scheme_calls_reason, 'scheme_calling_storage_unavailable');
            assert.equal(without.attempts, 4, 'the savepoint keeps the rest of the report readable');
            assert.equal(without.open_active, 3);
        });

        await t.test('report dates are validated before any read', async () => {
            for (const bad of [{ from: '2026-13-01' }, { from: '2026-02-30' }, { to: 'today' }]) {
                await assert.rejects(followUpMis({ user: admin, ...period, ...bad }), { status: 400 });
            }
            await assert.rejects(followUpMis({ user: admin, from: today, to: period.from }), { status: 400 });
            await assert.rejects(followUpMis({ user: admin, ...period, workflow: 'Bad Workflow' }), { status: 400 });
            await assert.rejects(followUpMis({ user: { role: 'vendor', account_type: 'vendor', sub: 1 }, ...period }), { status: 403 });
        });

        /* OQ-06: overdue work splits into what the overdue call list shows
           (contactable) and customers who asked not to be contacted. Runs
           last because it adds open work to the counts above. */
        await t.test('overdue work splits into contactable and do-not-contact customers', async () => {
            const before = await followUpMis({ user: admin, ...period });
            assert.equal(before.active_overdue_now, 0);
            await db.query(`INSERT INTO crm.customers (id, branch_id, cust_id, unique_customer_id, name, rso_emp_code, rso_name,
                    contact_restriction, contact_restriction_reason, contact_restriction_source, contact_restriction_updated_at,
                    contact_restriction_updated_by_type, contact_restriction_updated_by_id, contact_restriction_updated_by_name)
                VALUES (52, 7, '0014', '7/0014', 'Restricted customer', 123, 'ASHA', 'do_not_contact', 'Asked not to be called',
                    'follow_up_action', NOW(), 'employee', 8, 'Synthetic agent')`);
            /* The production shape CHECK: a restriction with a blank reason is refused. */
            await assert.rejects(db.query(`INSERT INTO crm.customers (id, branch_id, cust_id, unique_customer_id, name,
                    contact_restriction, contact_restriction_reason, contact_restriction_source, contact_restriction_updated_at,
                    contact_restriction_updated_by_type, contact_restriction_updated_by_id)
                VALUES (53, 7, '0015', '7/0015', 'Blank reason', 'do_not_call', '   ', 'follow_up_action', NOW(), 'employee', 8)`),
            (error) => error.code === '23514' && error.constraint === 'customers_contact_restriction_shape');
            await db.query(`INSERT INTO crm.customer_tasks
                (customer_id,workflow,reason,assigned_employee_id,task_state,due_at,created_at) VALUES
                (51,'manual_follow_up','Overdue for a contactable customer',8,'assigned',NOW()-INTERVAL '1 day',NOW()),
                (52,'manual_follow_up','Overdue for a do-not-contact customer',8,'assigned',NOW()-INTERVAL '1 day',NOW())`);
            const split = await followUpMis({ user: admin, ...period });
            assert.equal(split.active_overdue_now, 2);
            assert.equal(split.active_overdue_contactable, 1);
            assert.equal(split.active_overdue_restricted, 1);
            assert.equal(split.open_active, before.open_active + 2);
            const scoped = await followUpMis({ user: manager9, ...period });
            assert.deepEqual([scoped.active_overdue_now, scoped.active_overdue_contactable, scoped.active_overdue_restricted], [0, 0, 0],
                'a manager of another showroom sees none of it');
        });
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
        invalidateRoster();
        await db.query('DROP SCHEMA IF EXISTS crm,hr,core CASCADE').catch(() => {});
    }
});
