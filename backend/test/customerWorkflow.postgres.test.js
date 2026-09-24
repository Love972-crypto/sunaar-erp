import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { invalidateRoster } from '../src/services/branchRoster.service.js';
import {
    createTask, updateTask, recordCall, taskDetail, customerLookup, listTasks, systemAudit,
    workQueue, filterOptions, sourceOptions, istDay,
} from '../src/services/customerWorkflow.service.js';
import { currentCycleMonth, list as schemeList } from '../src/services/schemeCalling.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const migrationUrl = new URL('../db/migrations/2026_09_13_customer_workflows.sql', import.meta.url);

/* The shared guard refuses non-loopback URLs, ?host= style redirects and any
   database that already holds schemas or relations. It never creates, reuses
   or drops a database. The suite routes the service through its own pool. */
const disposable = await requireDisposableUrl('CUSTOMER_WORKFLOW_TEST_URL', /^sunaar_crm_test_[a-z0-9_]+$/);
after(() => disposable.close());

test('approved customer workflow migration is additive, schema-qualified and enforces append-only evidence', async () => {
    const sql = await readFile(migrationUrl, 'utf8');
    const tables = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS ([\w.]+)/g)].map((match) => match[1]);
    assert.deepEqual(tables, ['crm.customer_tasks', 'crm.customer_calls', 'crm.customer_activity_events']);
    assert.doesNotMatch(sql, /CREATE TABLE(?: IF NOT EXISTS)? public\./i);
    assert.match(sql, /BEFORE UPDATE OR DELETE ON crm\.customer_calls/);
    assert.match(sql, /BEFORE UPDATE OR DELETE ON crm\.customer_activity_events/);
    assert.match(sql, /request_key TEXT NOT NULL UNIQUE/);
    assert.match(sql, /technical_state IS NULL AND provider_call_id IS NULL AND duration_seconds IS NULL/);
    assert.doesNotMatch(sql, /INSERT INTO crm\.customer_tasks/i, 'Existing sales must not automatically become a thank-you backlog.');
    for (const table of ['customer_calls', 'customer_activity_events']) {
        assert.match(sql, new RegExp(`DROP CONSTRAINT IF EXISTS ${table}_actor_type_check;\\s+ALTER TABLE crm\\.${table} ADD CONSTRAINT ${table}_actor_type_check\\s+CHECK \\(actor_type IN \\('admin','employee','system'\\)\\)`));
        assert.match(sql, new RegExp(`ALTER TABLE crm\\.${table} ALTER COLUMN actor_id DROP NOT NULL`));
        assert.match(sql, new RegExp(`${table}_actor_id_required\\s+CHECK \\(actor_type = 'system' OR actor_id IS NOT NULL\\)`));
    }
    assert.doesNotMatch(sql, /actor_id INTEGER NOT NULL/);
    /* W5-01: every added column is idempotent and every CHECK is re-applied. */
    for (const [table, column] of [
        ['customer_tasks', 'source_type'], ['customer_tasks', 'source_ref'], ['customer_tasks', 'claimed_by_type'],
        ['customer_tasks', 'claimed_by_id'], ['customer_tasks', 'claimed_by_name'], ['customer_tasks', 'claimed_at'],
        ['customer_calls', 'linked_bill_id'], ['customer_calls', 'linked_kitty_account_key'],
        ['customer_calls', 'disposition'], ['customer_calls', 'next_action'],
    ]) {
        assert.match(sql, new RegExp(`ALTER TABLE crm\\.${table} ADD COLUMN IF NOT EXISTS ${column} `), `${table}.${column}`);
    }
    for (const constraint of ['customer_tasks_source_type_check', 'customer_tasks_source_ref_shape', 'customer_tasks_claim_shape',
        'customer_calls_next_action_check', 'customer_calls_disposition_code', 'customer_calls_manual_attempt_window']) {
        assert.match(sql, new RegExp(`DROP CONSTRAINT IF EXISTS ${constraint};\\s+ALTER TABLE crm\\.\\w+ ADD CONSTRAINT ${constraint}`), constraint);
    }
    assert.match(sql, /source_type TEXT NOT NULL DEFAULT 'manual'/);
    assert.doesNotMatch(sql, /REFERENCES (kitty|payments)\./, 'kitty and payments are created later in migrate.js');
});

/* The first draft of the migration allowed only people and required actor_id.
   Recreating that shape proves a database that ran the draft converges. */
const FIRST_DRAFT_ACTORS = ['customer_calls', 'customer_activity_events'].map((table) => `
    ALTER TABLE crm.${table} DROP CONSTRAINT ${table}_actor_id_required;
    ALTER TABLE crm.${table} DROP CONSTRAINT ${table}_system_actor_named;
    ALTER TABLE crm.${table} DROP CONSTRAINT ${table}_actor_type_check;
    ALTER TABLE crm.${table} ADD CONSTRAINT ${table}_actor_type_check CHECK (actor_type IN ('admin','employee'));
    ALTER TABLE crm.${table} ALTER COLUMN actor_id SET NOT NULL;`).join('\n');

/* A database that applied the approved migration before W5-01 has none of the
   source, claim or call-detail columns. Dropping them recreates that shape. */
const BEFORE_W5_01 = `
    ALTER TABLE crm.customer_tasks DROP COLUMN source_type, DROP COLUMN source_ref, DROP COLUMN claimed_by_type,
        DROP COLUMN claimed_by_id, DROP COLUMN claimed_by_name, DROP COLUMN claimed_at;
    DROP INDEX crm.idx_customer_tasks_open_customer;
    ALTER TABLE crm.customer_calls DROP CONSTRAINT customer_calls_manual_attempt_window;
    ALTER TABLE crm.customer_calls DROP COLUMN linked_bill_id, DROP COLUMN linked_kitty_account_key,
        DROP COLUMN disposition, DROP COLUMN next_action;`;

const actorShape = async (db) => ({
    constraints: (await db.query(`SELECT conrelid::regclass::text AS table_name, conname, pg_get_constraintdef(oid) AS definition
        FROM pg_constraint WHERE connamespace = 'crm'::regnamespace AND contype = 'c' AND conname LIKE '%actor%'
        ORDER BY conrelid::regclass::text COLLATE "C", conname COLLATE "C"`)).rows,
    nullable: (await db.query(`SELECT table_name, is_nullable FROM information_schema.columns
        WHERE table_schema = 'crm' AND column_name = 'actor_id'
          AND table_name IN ('customer_calls','customer_activity_events') ORDER BY table_name COLLATE "C"`)).rows,
});
const w5Shape = async (db) => (await db.query(`SELECT table_name, column_name, is_nullable, column_default
    FROM information_schema.columns WHERE table_schema = 'crm'
      AND table_name IN ('customer_tasks','customer_calls')
      AND column_name IN ('source_type','source_ref','claimed_by_type','claimed_by_id','claimed_by_name','claimed_at',
                          'linked_bill_id','linked_kitty_account_key','disposition','next_action')
    ORDER BY table_name COLLATE "C", column_name COLLATE "C"`)).rows;

/* Synthetic source contracts. core.v_active_branches keeps the production
   shape: it exposes is_active but does NOT filter on it
   (2026_08_19_branch_roster.sql), so every roster read must add it. */
const FIXTURE = `CREATE SCHEMA core; CREATE SCHEMA hr; CREATE SCHEMA crm; CREATE SCHEMA kitty; CREATE SCHEMA payments;
    CREATE TABLE core.branches(id INTEGER PRIMARY KEY, code TEXT, name TEXT, city TEXT, is_active BOOLEAN NOT NULL DEFAULT TRUE, opened_on DATE);
    CREATE VIEW core.v_active_branches AS SELECT b.id, b.code, b.name, b.city, b.is_active, b.opened_on AS active_since, TRUE AS sells FROM core.branches b;
    CREATE TABLE hr.employees(id INTEGER PRIMARY KEY,full_name TEXT,emp_code TEXT,is_active BOOLEAN,role TEXT,branch_id INTEGER,branch_ids INTEGER[]);
    CREATE TABLE crm.customers(id BIGINT PRIMARY KEY,branch_id INTEGER,cust_id TEXT,unique_customer_id TEXT,name TEXT,mobile TEXT,rso_emp_code INTEGER,
        rso_name TEXT, birthday DATE, anniversary DATE, corrected_birthday DATE, corrected_anniversary DATE, last_synced_at TIMESTAMPTZ DEFAULT NOW(),
        -- FIXTURE CORRECTED 21-Sep-2026: crm.customers.created_date (production
        -- crm-schema.sql) and its projection on crm.v_customers below were
        -- missing here. OB-30 gave the calling context a "Customer since"
        -- line, which reads created_date, so every Follow-ups billing context
        -- part failed with 42703 on this fixture and the detail silently lost
        -- its bill. The suite had not been re-run since. The fixture now
        -- matches production; no assertion is relaxed.
        created_date DATE,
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
    CREATE VIEW crm.v_customers AS
        SELECT c.id, c.branch_id, b.code AS branch_code, b.name AS branch_name, c.cust_id AS customer_id, c.name AS customer_name,
               c.unique_customer_id, c.mobile, c.rso_name, c.rso_emp_code, c.created_date, c.last_synced_at
          FROM crm.customers c LEFT JOIN core.branches b ON b.id = c.branch_id;
    CREATE OR REPLACE FUNCTION crm.occurrence_on(occasion_date DATE, occasion_year INTEGER)
    RETURNS DATE LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $occurrence_on$
        SELECT CASE
            WHEN EXTRACT(MONTH FROM occasion_date) = 2 AND EXTRACT(DAY FROM occasion_date) = 29
             AND NOT (occasion_year % 4 = 0 AND (occasion_year % 100 <> 0 OR occasion_year % 400 = 0))
            THEN make_date(occasion_year, 2, 28)
            ELSE make_date(occasion_year, EXTRACT(MONTH FROM occasion_date)::int, EXTRACT(DAY FROM occasion_date)::int)
        END
    $occurrence_on$;
    CREATE TABLE crm.celebrations (id BIGSERIAL PRIMARY KEY, branch_id INTEGER NOT NULL, cust_id TEXT NOT NULL, celebration_date DATE NOT NULL,
        call_status TEXT NOT NULL DEFAULT 'pending', wished_at TIMESTAMPTZ, UNIQUE (branch_id, cust_id, celebration_date));
    CREATE TABLE crm.scheme_call_tasks (
        id BIGSERIAL PRIMARY KEY,
        cycle_month DATE NOT NULL CHECK (cycle_month = date_trunc('month', cycle_month)::date),
        scheme_account_key TEXT NOT NULL, branch_id INTEGER NOT NULL REFERENCES core.branches(id),
        customer_id TEXT NOT NULL, customer_name TEXT, mobile_number TEXT,
        scheme_group_id TEXT NOT NULL, scheme_account_no TEXT NOT NULL, scheme_type TEXT,
        scheme_amount NUMERIC(18,2), enrollment_date DATE, maturity_date DATE,
        rso_name TEXT, rso_emp_code INTEGER, installment_amount NUMERIC(18,2),
        total_installments INTEGER, paid_installments INTEGER, maturity_amount NUMERIC(18,2),
        last_payment_date DATE, draw_no INTEGER, draw_date DATE, pending_installments INTEGER,
        source_active BOOLEAN NOT NULL DEFAULT TRUE, source_synced_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (cycle_month, scheme_account_key));
    CREATE TABLE crm.scheme_call_events (
        id BIGSERIAL PRIMARY KEY, task_id BIGINT NOT NULL REFERENCES crm.scheme_call_tasks(id),
        call_status TEXT NOT NULL, remark TEXT, follow_up_date DATE,
        actor_id INTEGER, actor_name TEXT, actor_role TEXT, actor_emp_code INTEGER,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
    CREATE TABLE kitty.scheme_customer_accounts (source_record_key TEXT PRIMARY KEY, _branch_id INTEGER, branch_code TEXT, customer_id TEXT NOT NULL,
        scheme_group_id TEXT NOT NULL, scheme_account_no TEXT NOT NULL, scheme_type TEXT, enrollment_date DATE, maturity_date DATE,
        group_status TEXT, pending_installments INTEGER, is_actionable BOOLEAN NOT NULL DEFAULT FALSE, seen_now BOOLEAN NOT NULL DEFAULT TRUE);
    CREATE TABLE kitty.scheme_calling_sync_log (status TEXT, started_at TIMESTAMPTZ, finished_at TIMESTAMPTZ, raw_rows INTEGER,
        normalized_rows INTEGER, actionable_rows INTEGER, missing_branch_ids INTEGER[], error TEXT);
    CREATE TABLE kitty.scheme_calling_branch_sync (branch_id INTEGER, coverage_state TEXT);
    CREATE TABLE payments.bill_facts (unique_bill_id TEXT PRIMARY KEY, unique_customer_id TEXT, _branch_id INTEGER, invoice_no TEXT,
        bill_first_date DATE, gross_invoice_amt NUMERIC(18,2), sales_return_value NUMERIC(18,2), has_return BOOLEAN NOT NULL DEFAULT FALSE,
        linked_unique_customer_id TEXT);
    CREATE VIEW payments.v_bill_net AS SELECT * FROM payments.bill_facts;
    INSERT INTO core.branches VALUES(7,'TEST'),(9,'OTHER');
    INSERT INTO hr.employees VALUES(8,'Synthetic agent','123',TRUE,'user',7,ARRAY[7]),(9,'Other agent','456',TRUE,'user',7,ARRAY[7]);
    INSERT INTO crm.customers VALUES(50,7,'0012','7/0012','Synthetic customer',NULL,123),(60,7,'0060','7/0060','Legacy customer',NULL,777);`;

test('disposable PostgreSQL proves migration replay, request deduplication, version races, scope, system actors and reassignment', {
    skip: disposable.skip,
    timeout: 180000,
}, async () => {
    const db = disposable.pool;
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    try {
        await db.query(FIXTURE);
        const migration = await readFile(migrationUrl, 'utf8');
        await db.query(migration);
        const amended = await actorShape(db);
        assert.deepEqual(amended.constraints.map(({ table_name, conname }) => [table_name, conname]), [
            ['crm.customer_activity_events', 'customer_activity_events_actor_id_required'],
            ['crm.customer_activity_events', 'customer_activity_events_actor_type_check'],
            ['crm.customer_activity_events', 'customer_activity_events_system_actor_named'],
            ['crm.customer_calls', 'customer_calls_actor_id_required'],
            ['crm.customer_calls', 'customer_calls_actor_type_check'],
            ['crm.customer_calls', 'customer_calls_system_actor_named'],
        ]);
        for (const { conname, definition } of amended.constraints) {
            if (!conname.endsWith('_named')) assert.match(definition, /'system'::text/, conname);
        }
        assert.deepEqual(amended.nullable, [
            { table_name: 'customer_activity_events', is_nullable: 'YES' },
            { table_name: 'customer_calls', is_nullable: 'YES' },
        ]);
        const columns = await w5Shape(db);
        assert.equal(columns.length, 10);
        await db.query(FIRST_DRAFT_ACTORS);
        assert.equal((await actorShape(db)).nullable.every((row) => row.is_nullable === 'NO'), true);

        /* CRM-04 test plan: replaying the amended migration over rows written
           before W5-01 keeps them, reading source_type 'manual' and no claim. */
        await db.query(BEFORE_W5_01);
        assert.deepEqual(await w5Shape(db), []);
        const { rows: [legacy] } = await db.query(`INSERT INTO crm.customer_tasks (customer_id, reason, task_state, due_at, completed_at)
            VALUES (60, 'Legacy task before W5-01', 'completed', NOW() - INTERVAL '3 days', NOW()) RETURNING id`);
        await db.query(`INSERT INTO crm.customer_calls (task_id, customer_id, attempt_at, direction, business_outcome, actor_type, actor_id, actor_name)
            VALUES ($1, 60, NOW(), 'outbound', 'no_answer', 'employee', 8, 'Synthetic agent')`, [legacy.id]);
        await db.query(migration);
        await db.query(migration);
        assert.deepEqual(await actorShape(db), amended, 'the draft shape converges and a re-run changes nothing');
        assert.deepEqual(await w5Shape(db), columns, 'the W5-01 columns converge');
        assert.deepEqual((await db.query(`SELECT source_type, source_ref, claimed_by_type, claimed_at FROM crm.customer_tasks WHERE id=$1`, [legacy.id])).rows,
            [{ source_type: 'manual', source_ref: null, claimed_by_type: null, claimed_at: null }]);
        assert.deepEqual((await db.query(`SELECT disposition, next_action, linked_bill_id FROM crm.customer_calls WHERE task_id=$1`, [legacy.id])).rows,
            [{ disposition: null, next_action: null, linked_bill_id: null }]);
        await assert.rejects(db.query(`INSERT INTO crm.customer_tasks (customer_id, reason, due_at, source_type) VALUES (60, 'Bad source', NOW(), 'rumour')`), { code: '23514' });
        await assert.rejects(db.query(`INSERT INTO crm.customer_tasks (customer_id, reason, due_at, source_type) VALUES (60, 'Sale without ref', NOW(), 'sale')`), { code: '23514' });
        await assert.rejects(db.query(`INSERT INTO crm.customer_tasks (customer_id, reason, due_at, claimed_by_type) VALUES (60, 'Half claim', NOW(), 'employee')`), { code: '23514' });
        await assert.rejects(db.query(`INSERT INTO crm.customer_calls (task_id, customer_id, attempt_at, direction, business_outcome, actor_type, actor_id)
            VALUES ($1, 60, NOW() - INTERVAL '26 hours', 'outbound', 'busy', 'employee', 8)`, [legacy.id]),
            (error) => error.code === '23514' && error.constraint === 'customer_calls_manual_attempt_window',
            'backdating beyond 24 hours is refused by the database too, under the constraint name the service maps to a 400');

        pool.query = db.query.bind(db);
        pool.connect = db.connect.bind(db);
        invalidateRoster();
        const admin = { account_type: 'admin', role: 'super_admin', sub: 1, full_name: 'Synthetic owner' };
        const agent = { account_type: 'employee', role: 'user', sub: 8, emp_code: '123', branch_ids: [7], full_name: 'Synthetic agent' };
        const otherAgent = { account_type: 'employee', role: 'user', sub: 9, emp_code: '456', branch_ids: [7], full_name: 'Other agent' };
        const manager = { account_type: 'employee', role: 'branch_manager', sub: 20, branch_ids: [7], full_name: 'Synthetic manager' };
        const future = new Date(Date.now() + 86400000).toISOString();
        const input = { user: admin, customerId: '7/0012', reason: 'Synthetic follow-up', dueAt: future, assigneeId: 8, requestKey: 'postgres-create-00001' };
        const creates = await Promise.all([createTask(input), createTask(input)]);
        // The first PostgreSQL TIMESTAMPTZ is a JS Date; the saved JSONB
        // replay contains its ISO string. Compare the actual HTTP JSON shape.
        assert.deepEqual(JSON.parse(JSON.stringify(creates[0])), JSON.parse(JSON.stringify(creates[1])));
        const taskId = creates[0].task.id;
        assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM crm.customer_tasks WHERE customer_id=50')).rows[0].count, 1);
        await assert.rejects(taskDetail({ user: { ...agent, sub: 9, emp_code: '456' }, taskId }), { status: 404 });
        await assert.rejects(taskDetail({ user: { ...agent, role: 'manager', branch_ids: [9] }, taskId }), { status: 404 });
        const races = await Promise.allSettled([
            updateTask({ user: agent, taskId, version: 1, action: 'note', reason: 'First', requestKey: 'postgres-update-00001' }),
            updateTask({ user: agent, taskId, version: 1, action: 'note', reason: 'Second', requestKey: 'postgres-update-00002' }),
        ]);
        assert.equal(races.filter((result) => result.status === 'fulfilled').length, 1);
        assert.equal(races.find((result) => result.status === 'rejected').reason.status, 409);
        const call = { user: agent, taskId, version: 2, outcome: 'no_answer', nextState: 'snoozed', dueAt: future, requestKey: 'postgres-call-000001' };
        await recordCall(call);
        await recordCall(call);
        const detail = await taskDetail({ user: agent, taskId, page: 999 });
        assert.equal(detail.page, 1);
        assert.equal(detail.task.task_state, 'snoozed');
        assert.equal(detail.task.version, 3);
        assert.equal(detail.total, 3);
        assert.equal(detail.contact_preference, 'unknown');
        const evidence = (await db.query('SELECT * FROM crm.customer_calls WHERE customer_id=50')).rows;
        assert.equal(evidence.length, 1);
        assert.equal(evidence[0].technical_state, null);
        assert.equal(evidence[0].duration_seconds, null);
        await assert.rejects(db.query("UPDATE crm.customer_calls SET remark='overwrite'"), { code: '55000' });
        await assert.rejects(db.query('DELETE FROM crm.customer_activity_events'), { code: '55000' });
        await db.query(migration);
        assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM crm.customer_activity_events')).rows[0].count, 3);

        /* Canonical integer RSO scope: crm.customers.rso_emp_code is INTEGER and
           hr.employees.emp_code is text, so '09' must match 9 and 'E42' must
           match 42; a code without digits owns nobody and never casts. */
        await db.query(`INSERT INTO hr.employees VALUES
                (10,'Padded agent','09',TRUE,'user',7,ARRAY[7]),
                (11,'Neighbour agent','10',TRUE,'user',7,ARRAY[7]),
                (12,'Prefixed agent','E42',TRUE,'user',7,ARRAY[7]),
                (13,'No digit agent','ABC',TRUE,'user',7,ARRAY[7]);
            INSERT INTO crm.customers VALUES
                (51,7,'0099','7/0099','Padded RSO customer',NULL,9),
                (52,7,'0042','7/0042','Prefixed RSO customer',NULL,42);`);
        const padded = { account_type: 'employee', role: 'user', sub: 10, emp_code: '09', branch_ids: [7] };
        const neighbour = { ...padded, sub: 11, emp_code: '10' };
        const prefixed = { ...padded, sub: 12, emp_code: 'E42' };
        const noDigits = { ...padded, sub: 13, emp_code: 'ABC' };
        const lookupKeys = async (user) => (await customerLookup({ user, q: 'RSO customer' })).rows.map((row) => row.unique_customer_id);
        assert.deepEqual(await lookupKeys(padded), ['7/0099']);
        assert.deepEqual(await lookupKeys(prefixed), ['7/0042']);
        assert.deepEqual(await lookupKeys(neighbour), []);
        assert.deepEqual(await lookupKeys(noDigits), []);

        const own = await createTask({ user: padded, customerId: '7/0099', reason: 'Padded RSO follow-up', dueAt: future, requestKey: 'postgres-rso-create-0001' });
        assert.equal(Number(own.task.assigned_employee_id), 10);
        await createTask({ user: prefixed, customerId: '7/0042', reason: 'Prefixed RSO follow-up', dueAt: future, requestKey: 'postgres-rso-create-0002' });
        await assert.rejects(createTask({ user: neighbour, customerId: '7/0099', reason: 'Not my customer', dueAt: future, requestKey: 'postgres-rso-create-0003' }), { status: 404 });
        await assert.rejects(createTask({ user: noDigits, customerId: '7/0099', reason: 'No digits', dueAt: future, requestKey: 'postgres-rso-create-0004' }), { status: 404 });

        const unassigned = await createTask({ user: admin, customerId: '7/0099', reason: 'Unassigned for the owning RSO', dueAt: future, confirmOverlap: true, requestKey: 'postgres-rso-create-0005' });
        const unassignedId = Number(unassigned.task.id);
        const listedIds = async (user) => (await listTasks({ user, state: 'all' })).rows.map((row) => Number(row.id));
        assert.ok((await listedIds(padded)).includes(unassignedId), 'the owning RSO sees the unassigned task for their customer');
        assert.equal((await listedIds(neighbour)).includes(unassignedId), false);
        assert.equal((await listedIds(noDigits)).includes(unassignedId), false);
        assert.equal((await taskDetail({ user: padded, taskId: unassignedId })).task.customer_code, '0099');
        await assert.rejects(taskDetail({ user: neighbour, taskId: unassignedId }), { status: 404 });
        await assert.rejects(taskDetail({ user: noDigits, taskId: unassignedId }), { status: 404 });

        /* CRM-03: a scheduled job audits as the 'system' actor with no account
           id and a deterministic request key; a person never can. History stays
           append-only for system rows too. */
        const [taskRow] = (await db.query('SELECT * FROM crm.customer_tasks WHERE id=$1', [taskId])).rows;
        const generated = { key: `bill:7:SYN-${taskId}`, type: 'task_generated', task: taskRow, reason: 'Synthetic generator run', source: 'crm_thank_you_generator' };
        const results = await Promise.all([systemAudit(db, generated), systemAudit(db, generated)]);
        assert.deepEqual(results.map((result) => result.replayed).sort(), [false, true], 'concurrent reruns write one row');
        assert.deepEqual((await db.query(`SELECT actor_type, actor_id, actor_name, request_key, before_state
            FROM crm.customer_activity_events WHERE actor_type='system'`)).rows, [{
            actor_type: 'system', actor_id: null, actor_name: 'crm_thank_you_generator',
            request_key: `system:crm_thank_you_generator:task_generated:bill:7:SYN-${taskId}`, before_state: null,
        }]);
        await assert.rejects(systemAudit(db, { ...generated, reason: 'A different run' }), { status: 409 });
        const rawEvent = (actorType, actorId, actorName, key) => db.query(`INSERT INTO crm.customer_activity_events
            (customer_id,task_id,event_type,actor_type,actor_id,actor_name,after_state,request_key,request_fingerprint,result)
            VALUES (50,$1,'raw_check',$2,$3,$4,'{}'::jsonb,$5,'raw','{}'::jsonb)`, [taskId, actorType, actorId, actorName, key]);
        await rawEvent('system', null, 'crm_reconciler', 'raw-system-null-actor');
        await assert.rejects(rawEvent('employee', null, 'Synthetic agent', 'raw-employee-null-actor'), { code: '23514' });
        await assert.rejects(rawEvent('admin', null, null, 'raw-admin-null-actor'), { code: '23514' });
        await assert.rejects(rawEvent('system', null, '  ', 'raw-system-unnamed'), { code: '23514' });
        await assert.rejects(rawEvent('vendor', 5, 'Vendor', 'raw-vendor-actor'), { code: '23514' });
        const rawCall = (actorType, actorId, actorName) => db.query(`INSERT INTO crm.customer_calls
            (task_id,customer_id,attempt_at,direction,business_outcome,actor_type,actor_id,actor_name)
            VALUES ($1,50,NOW(),'outbound','no_answer',$2,$3,$4)`, [taskId, actorType, actorId, actorName]);
        await rawCall('system', null, 'crm_call_reconciler');
        await assert.rejects(rawCall('employee', null, 'Synthetic agent'), { code: '23514' });
        await assert.rejects(db.query("UPDATE crm.customer_activity_events SET reason='overwrite' WHERE actor_type='system'"), { code: '55000' });
        await assert.rejects(db.query("UPDATE crm.customer_activity_events SET reason='overwrite' WHERE actor_type='employee'"), { code: '55000' });
        await assert.rejects(db.query("DELETE FROM crm.customer_calls WHERE actor_type='system'"), { code: '55000' });
        await db.query(migration);
        assert.equal((await db.query("SELECT COUNT(*)::int AS count FROM crm.customer_activity_events WHERE actor_type='system'")).rows[0].count, 2);

        /* CRM-20: reassigning the snoozed callback keeps it snoozed at the same
           due time; an in-progress task keeps its state only for the same owner. */
        const stateOf = async (id) => (await db.query(`SELECT task_state, assigned_employee_id, due_at, version,
            claimed_by_type, claimed_by_id, claimed_by_name, claimed_at, source_type, source_ref FROM crm.customer_tasks WHERE id=$1`, [id])).rows[0];
        const snoozed = await stateOf(taskId);
        assert.equal(snoozed.task_state, 'snoozed');
        /* The agent's call above still holds its claim, so the manager's reassignment is an audited take-over. */
        await assert.rejects(updateTask({ user: manager, taskId, version: snoozed.version, action: 'assign', assigneeId: 9, reason: 'Cover leave', requestKey: 'postgres-reassign-0000' }),
            (error) => error.status === 409 && error.errorCode === 'task_claimed');
        await updateTask({ user: manager, taskId, version: snoozed.version, action: 'assign', assigneeId: 9, reason: 'Cover leave', takeOver: true, requestKey: 'postgres-reassign-0001' });
        const reassigned = await stateOf(taskId);
        assert.equal(reassigned.task_state, 'snoozed');
        assert.equal(reassigned.due_at.toISOString(), snoozed.due_at.toISOString());
        assert.equal(reassigned.assigned_employee_id, 9);
        assert.equal(reassigned.version, snoozed.version + 1);

        await updateTask({ user: padded, taskId: unassignedId, version: (await stateOf(unassignedId)).version, action: 'start', reason: 'Calling now', requestKey: 'postgres-start-000001' });
        assert.equal((await stateOf(unassignedId)).task_state, 'in_progress');
        assert.equal((await stateOf(unassignedId)).assigned_employee_id, 10);
        /* Owner decision U078: re-assigning to the employee who holds the live
           claim goes through without takeOver, keeps the claim and its time,
           and writes no take-over audit row. */
        const claimedByPadded = await stateOf(unassignedId);
        assert.deepEqual([claimedByPadded.claimed_by_type, claimedByPadded.claimed_by_id], ['employee', 10]);
        await updateTask({ user: manager, taskId: unassignedId, version: claimedByPadded.version, action: 'assign', assigneeId: 10, reason: 'Same owner', requestKey: 'postgres-reassign-0002' });
        const sameOwner = await stateOf(unassignedId);
        assert.equal(sameOwner.task_state, 'in_progress');
        assert.deepEqual([sameOwner.claimed_by_type, sameOwner.claimed_by_id, sameOwner.claimed_by_name, sameOwner.claimed_at.toISOString()],
            [claimedByPadded.claimed_by_type, claimedByPadded.claimed_by_id, claimedByPadded.claimed_by_name, claimedByPadded.claimed_at.toISOString()]);
        assert.deepEqual((await db.query(`SELECT event_type FROM crm.customer_activity_events
            WHERE request_key LIKE 'postgres-reassign-0002%' ORDER BY id`)).rows.map((row) => row.event_type), ['task_assign'],
            'no task_claim_takeover row for the same claim holder');
        /* A real change of owner still moves the kept claim: 409 without
           takeOver, then an audited take-over that clears it. */
        await assert.rejects(updateTask({ user: manager, taskId: unassignedId, version: sameOwner.version, action: 'assign', assigneeId: 11, reason: 'New owner', requestKey: 'postgres-reassign-0003' }),
            (error) => error.status === 409 && error.errorCode === 'task_claimed');
        await updateTask({ user: manager, taskId: unassignedId, version: sameOwner.version, action: 'assign', assigneeId: 11, reason: 'New owner', takeOver: true, requestKey: 'postgres-reassign-0004' });
        const handedOver = await stateOf(unassignedId);
        assert.equal(handedOver.task_state, 'assigned');
        assert.equal(handedOver.assigned_employee_id, 11);
        assert.deepEqual([handedOver.claimed_by_type, handedOver.claimed_at], [null, null]);
        assert.deepEqual((await db.query(`SELECT event_type FROM crm.customer_activity_events
            WHERE request_key LIKE 'postgres-reassign-0004%' ORDER BY id`)).rows.map((row) => row.event_type), ['task_claim_takeover', 'task_assign']);

        /* â”€â”€â”€ W5-01 â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
        await db.query(`INSERT INTO payments.bill_facts VALUES
                ('2026/7/000001','7/0012',7,'000001','2026-08-09',150,25,FALSE,'7/0012'),
                ('2026/9/000003','9/0012',9,'000003','2026-03-03',999,0,FALSE,'9/0012');
            INSERT INTO kitty.scheme_customer_accounts (source_record_key,_branch_id,branch_code,customer_id,scheme_group_id,scheme_account_no,is_actionable,seen_now,pending_installments) VALUES
                ('7/0012/G1/A1',7,'TEST','0012','G1','A1',TRUE,TRUE,2),
                ('9/0012/G2/A2',9,'OTHER','0012','G2','A2',TRUE,TRUE,1);`);

        /* CRM-04: a source reference must belong to the task's customer. */
        const sourced = { user: admin, customerId: '7/0012', reason: 'Thank-you call', dueAt: future, confirmOverlap: true };
        await assert.rejects(createTask({ ...sourced, sourceType: 'sale', sourceRef: '2026/9/000003', requestKey: 'pg-source-foreign-001' }), (error) => error.status === 400 && error.field === 'sourceRef');
        await assert.rejects(createTask({ ...sourced, sourceType: 'kitty_account', sourceRef: '9/0012/G2/A2', requestKey: 'pg-source-foreign-002' }), (error) => error.status === 400 && error.field === 'sourceRef');
        const sale = await createTask({ ...sourced, sourceType: 'sale', sourceRef: '2026/7/000001', requestKey: 'pg-source-sale-00001' });
        const saleId = Number(sale.task.id);
        assert.deepEqual([(await stateOf(saleId)).source_type, (await stateOf(saleId)).source_ref], ['sale', '2026/7/000001']);
        const backdated = new Date(Date.now() - 3 * 3600000).toISOString();
        const linkedCall = { user: admin, taskId: saleId, version: 1, outcome: 'interested', disposition: 'satisfied', direction: 'inbound', remark: 'Happy with the ring', attemptedAt: backdated };
        await assert.rejects(recordCall({ ...linkedCall, linkedBillId: '2026/9/000003', requestKey: 'pg-linked-call-00001' }), (error) => error.status === 400 && error.field === 'linkedBillId');
        await recordCall({ ...linkedCall, linkedBillId: '2026/7/000001', linkedKittyAccountKey: '7/0012/G1/A1', requestKey: 'pg-linked-call-00002' });
        const [stored] = (await db.query(`SELECT direction, disposition, linked_bill_id, linked_kitty_account_key, attempt_at, created_at
            FROM crm.customer_calls WHERE task_id=$1`, [saleId])).rows;
        assert.deepEqual([stored.direction, stored.disposition, stored.linked_bill_id, stored.linked_kitty_account_key], ['inbound', 'satisfied', '2026/7/000001', '7/0012/G1/A1']);
        assert.equal(stored.attempt_at.toISOString(), backdated, 'the attempt time is stored separately from the entry time');
        assert.ok(stored.created_at.getTime() - stored.attempt_at.getTime() > 2.5 * 3600000);
        const saleDetail = await taskDetail({ user: admin, taskId: saleId });
        assert.equal(saleDetail.context.source.bill.invoice_no, '000001');
        assert.equal(saleDetail.context.bill_context.linked_bills, 1);
        assert.deepEqual(saleDetail.context.kitty_accounts.map((row) => row.source_record_key), ['7/0012/G1/A1']);
        assert.equal(saleDetail.context.recent_customer_calls.find((row) => Number(row.task_id) === saleId).disposition, 'satisfied');
        assert.ok(saleDetail.context.recent_customer_calls.length <= 5);
        assert.ok(saleDetail.context.other_active_tasks.length >= 1);
        /* OQ-05 and batch 7 (W8-04): bills follow the Customer 360 role scope,
           so the RSO sees the bills of a customer they own. */
        const agentSources = await sourceOptions({ user: agent, customerId: '7/0012' });
        assert.deepEqual(agentSources.bills.map((bill) => bill.unique_bill_id), ['2026/7/000001']);
        assert.equal(agentSources.bills_reason, null);
        assert.equal(agentSources.kitty_accounts.length, 1);
        assert.deepEqual((await sourceOptions({ user: admin, customerId: '7/0012' })).bills.map((bill) => bill.unique_bill_id), ['2026/7/000001']);
        assert.equal(saleDetail.context.unavailable.includes('occasions'), false);
        assert.ok(Array.isArray(saleDetail.context.occasions));
        assert.equal(saleDetail.history.find((row) => row.linked_bill_id)?.linked_bill_id, '2026/7/000001');
        /* Bill references follow Customer 360 access: inside the RSO's scope a
           foreign bill is the ordinary "not linked" refusal, and reads keep the
           bill ids of the RSO's own customer. */
        await assert.rejects(createTask({ ...sourced, user: agent, sourceType: 'sale', sourceRef: '2026/9/000003', requestKey: 'pg-agent-bill-000003' }),
            (error) => error.status === 400 && error.field === 'sourceRef' && /not linked to this customer/.test(error.message));
        const agentSale = (await listTasks({ user: agent, state: 'all', customerId: '7/0012' })).rows.find((row) => Number(row.id) === saleId);
        assert.deepEqual([agentSale.source_type, agentSale.source_ref, agentSale.source_ref_restricted], ['sale', '2026/7/000001', undefined]);
        const agentSaleDetail = await taskDetail({ user: agent, taskId: saleId });
        assert.equal(agentSaleDetail.task.source_ref, '2026/7/000001');
        assert.equal(agentSaleDetail.context.source.ref, '2026/7/000001');
        assert.equal(agentSaleDetail.context.source.bill.invoice_no, '000001');
        assert.equal(agentSaleDetail.history.find((row) => row.linked_bill_id)?.linked_bill_id, '2026/7/000001');
        assert.equal(agentSaleDetail.history.some((row) => row.linked_bill_restricted === true), false);

        /* CRM-18: overlapping open tasks need confirmation. */
        const overlapInput = { user: admin, customerId: '7/0012', reason: 'Yet another reminder', dueAt: future, requestKey: 'pg-overlap-request-001' };
        await assert.rejects(createTask(overlapInput), (error) => error.status === 409 && error.errorCode === 'overlapping_tasks'
            && error.details.overlapping.some((row) => Number(row.id) === saleId));
        const confirmed = await createTask({ ...overlapInput, confirmOverlap: true });
        assert.ok(Number(confirmed.task.id) > saleId);

        /* CRM-06: IST day boundaries and queue filters, on real SQL. */
        await db.query(`INSERT INTO core.branches VALUES (11,'CLOSED','Closed showroom',NULL,FALSE);
            INSERT INTO crm.customers VALUES (70,7,'0070','7/0070','Boundary customer',NULL,123), (80,11,'0080','11/0080','Closed showroom customer',NULL,123);`);
        invalidateRoster();
        const { rows: boundary } = await db.query(`INSERT INTO crm.customer_tasks (customer_id, reason, assigned_employee_id, task_state, due_at, workflow) VALUES
                (70,'Due 23:59 IST',8,'assigned','2099-03-10T23:59:00+05:30','manual_follow_up'),
                (70,'Due 00:01 IST next day',8,'assigned','2099-03-11T00:01:00+05:30','manual_follow_up'),
                (70,'Due 23:59:59 IST previous day',9,'assigned','2099-03-09T23:59:59+05:30','thank_you_purchase'),
                (70,'Due 00:00 IST',NULL,'open','2099-03-10T00:00:00+05:30','thank_you_purchase'),
                (80,'Closed showroom task',NULL,'open','2099-03-10T10:00:00+05:30','manual_follow_up')
            RETURNING id, reason`);
        const idOf = (reason) => Number(boundary.find((row) => row.reason === reason).id);
        const reasons = async (params, options) => (await listTasks(params, options)).rows.map((row) => row.reason).sort();
        const onTenth = { now: Date.parse('2099-03-10T12:00:00+05:30') };
        assert.deepEqual(await reasons({ user: admin, state: 'due_today', customerId: '7/0070' }, onTenth), ['Due 00:00 IST', 'Due 23:59 IST']);
        assert.deepEqual(await reasons({ user: admin, state: 'all', customerId: '7/0070', dueFrom: '2099-03-10', dueTo: '2099-03-10' }), ['Due 00:00 IST', 'Due 23:59 IST']);
        assert.deepEqual(await reasons({ user: admin, state: 'all', customerId: '7/0070', dueFrom: '2099-03-11' }), ['Due 00:01 IST next day']);
        assert.deepEqual(await reasons({ user: manager, state: 'all', customerId: '7/0070', assigneeId: 9 }), ['Due 23:59:59 IST previous day']);
        assert.deepEqual(await reasons({ user: manager, state: 'all', customerId: '7/0070', assigneeId: 'unassigned' }), ['Due 00:00 IST']);
        assert.deepEqual(await reasons({ user: admin, state: 'all', customerId: '7/0070', workflow: 'thank_you_purchase' }), ['Due 00:00 IST', 'Due 23:59:59 IST previous day']);
        /* A 'user' passing assigneeId keeps self scope: own tasks plus unassigned tasks of own customers. */
        assert.deepEqual(await reasons({ user: agent, state: 'all', customerId: '7/0070', assigneeId: 9 }), ['Due 00:00 IST', 'Due 00:01 IST next day', 'Due 23:59 IST']);
        assert.equal((await listTasks({ user: manager, state: 'all', branchIds: [9] })).total, 0, 'a showroom outside scope never widens it');
        assert.ok((await listTasks({ user: manager, state: 'all', branchIds: '7,9' })).rows.every((row) => row.branch_id === 7));
        assert.deepEqual(await reasons({ user: admin, state: 'all', customerId: '11/0080' }), ['Closed showroom task'], 'existing work of a closed showroom stays visible');
        assert.deepEqual((await customerLookup({ user: admin, q: 'Closed showroom' })).rows, [], 'a closed showroom offers no customer for new work');
        await assert.rejects(createTask({ user: admin, customerId: '11/0080', reason: 'New work', dueAt: future, requestKey: 'pg-closed-showroom-01' }), { status: 404 });
        const options = await filterOptions({ user: admin });
        assert.deepEqual(options.showrooms.map((row) => row.code), ['OTHER', 'TEST'], 'the roster read adds is_active = TRUE');
        assert.ok(options.workflows.includes('thank_you_purchase'));
        assert.deepEqual((await filterOptions({ user: manager })).showrooms.map((row) => row.code), ['TEST']);

        /* Last outcome and queue facts. */
        await recordCall({ user: agent, taskId: idOf('Due 23:59 IST'), version: 1, outcome: 'no_answer', requestKey: 'pg-last-outcome-0001' });
        assert.deepEqual(await reasons({ user: admin, state: 'all', customerId: '7/0070', lastOutcome: 'no_answer' }), ['Due 23:59 IST']);
        assert.deepEqual(await reasons({ user: admin, state: 'all', customerId: '7/0070', lastOutcome: 'none' }), ['Due 00:00 IST', 'Due 00:01 IST next day', 'Due 23:59:59 IST previous day']);
        const faceted = (await listTasks({ user: admin, state: 'all', customerId: '7/0070' })).rows.find((row) => row.reason === 'Due 23:59 IST');
        assert.deepEqual([faceted.attempt_count, faceted.last_outcome, faceted.other_active_tasks, faceted.claim_active], [1, 'no_answer', 3, true]);
        assert.equal(faceted.claimed_by_name, 'Synthetic agent');

        /* CRM-27: an overdue task completed leaves both the overdue and active queues. */
        const { rows: [overdueTask] } = await db.query(`INSERT INTO crm.customer_tasks (customer_id, reason, assigned_employee_id, task_state, due_at)
            VALUES (70, 'Overdue synthetic', 8, 'assigned', NOW() - INTERVAL '30 hours') RETURNING id`);
        const overdueId = Number(overdueTask.id);
        const idsIn = async (user, state) => (await listTasks({ user, state })).rows.map((row) => Number(row.id));
        assert.ok((await idsIn(agent, 'overdue')).includes(overdueId));
        assert.ok((await workQueue({ user: agent, view: 'overdue' })).rows.some((row) => row.source === 'task' && Number(row.source_id) === overdueId));
        await recordCall({ user: agent, taskId: overdueId, version: 1, outcome: 'interested', disposition: 'satisfied', nextState: 'completed', requestKey: 'pg-overdue-complete-01' });
        assert.equal((await idsIn(agent, 'overdue')).includes(overdueId), false);
        assert.equal((await idsIn(agent, 'active')).includes(overdueId), false);
        assert.equal((await workQueue({ user: agent, view: 'overdue' })).rows.some((row) => Number(row.source_id) === overdueId && row.source === 'task'), false);
        assert.equal((await stateOf(overdueId)).claimed_by_type, null, 'completing clears the claim');

        /* CRM-19 and CRM-27: reschedule then reassign; names in history; scope follows the owner; reopen is manager-only. */
        const handoff = await createTask({ user: admin, customerId: '7/0070', reason: 'Reassign synthetic', dueAt: future, assigneeId: 8, confirmOverlap: true, requestKey: 'pg-handoff-create-001' });
        const handoffId = Number(handoff.task.id);
        const later = new Date(Date.now() + 3 * 86400000).toISOString();
        await updateTask({ user: manager, taskId: handoffId, version: 1, action: 'reschedule', dueAt: later, reason: 'Customer travelling', requestKey: 'pg-handoff-resched-01' });
        await updateTask({ user: manager, taskId: handoffId, version: 2, action: 'assign', assigneeId: 9, reason: 'Cover leave', requestKey: 'pg-handoff-assign-001' });
        const history = (await taskDetail({ user: manager, taskId: handoffId })).history;
        const assignEvent = history.find((row) => row.event_type === 'task_assign');
        assert.equal(assignEvent.before_assignee_name, 'Synthetic agent');
        assert.equal(assignEvent.after_assignee_name, 'Other agent');
        const rescheduleEvent = history.find((row) => row.event_type === 'task_reschedule');
        assert.notEqual(new Date(rescheduleEvent.before_state.due_at).getTime(), new Date(rescheduleEvent.after_state.due_at).getTime());
        assert.equal(new Date(rescheduleEvent.after_state.due_at).toISOString(), later);
        await assert.rejects(taskDetail({ user: agent, taskId: handoffId }), { status: 404 });
        assert.equal((await taskDetail({ user: otherAgent, taskId: handoffId })).task.assigned_employee_id, 9);
        await updateTask({ user: otherAgent, taskId: handoffId, version: 3, action: 'complete', reason: 'Spoke to customer', requestKey: 'pg-handoff-complete-1' });
        await assert.rejects(updateTask({ user: otherAgent, taskId: handoffId, version: 4, action: 'reopen', dueAt: later, reason: 'Needs another call', requestKey: 'pg-handoff-reopen-001' }), { status: 403 });
        await updateTask({ user: manager, taskId: handoffId, version: 4, action: 'reopen', dueAt: later, reason: 'Needs another call', requestKey: 'pg-handoff-reopen-002' });
        assert.equal((await stateOf(handoffId)).task_state, 'assigned');

        /* CRM-18: claim lease, manager take-over, expiry and reassignment. */
        const claimed = await createTask({ user: admin, customerId: '7/0070', reason: 'Claim synthetic', dueAt: future, assigneeId: 8, confirmOverlap: true, requestKey: 'pg-claim-create-00001' });
        const claimedId = Number(claimed.task.id);
        await updateTask({ user: agent, taskId: claimedId, version: 1, action: 'start', reason: 'Dialling', requestKey: 'pg-claim-start-000001' });
        assert.deepEqual([(await stateOf(claimedId)).claimed_by_id, (await stateOf(claimedId)).claimed_by_name], [8, 'Synthetic agent']);
        const managerCall = { user: manager, taskId: claimedId, version: 2, outcome: 'busy' };
        await assert.rejects(recordCall({ ...managerCall, requestKey: 'pg-claim-manager-0001' }), (error) => error.status === 409
            && error.errorCode === 'task_claimed' && error.details.claimed_by_name === 'Synthetic agent' && Boolean(error.details.claimed_at));
        await recordCall({ ...managerCall, takeOver: true, requestKey: 'pg-claim-manager-0002' });
        const takeover = (await db.query(`SELECT event_type, request_key, before_state->>'claimed_by_name' AS previous, after_state->>'claimed_by_name' AS current
            FROM crm.customer_activity_events WHERE task_id=$1 ORDER BY id`, [claimedId])).rows;
        assert.deepEqual(takeover.slice(-2).map((row) => row.event_type), ['task_claim_takeover', 'manual_call_logged']);
        assert.equal(takeover.at(-2).request_key, 'pg-claim-manager-0002:takeover');
        assert.deepEqual([takeover.at(-2).previous, takeover.at(-2).current], ['Synthetic agent', 'Synthetic manager']);
        await db.query(`UPDATE crm.customer_tasks SET claimed_at = NOW() - INTERVAL '31 minutes' WHERE id=$1`, [claimedId]);
        await recordCall({ user: agent, taskId: claimedId, version: 3, outcome: 'no_answer', requestKey: 'pg-claim-expired-0001' });
        assert.equal((await stateOf(claimedId)).claimed_by_id, 8, 'an expired claim does not block and passes to the caller');
        /* Reassigning inside the agent's live claim moves it, so it needs an audited take-over. */
        await assert.rejects(updateTask({ user: manager, taskId: claimedId, version: 4, action: 'assign', assigneeId: 9, reason: 'Hand over', requestKey: 'pg-claim-assign-00001' }),
            (error) => error.status === 409 && error.errorCode === 'task_claimed' && error.details.claimed_by_name === 'Synthetic agent');
        /* A note leaves the claim alone and needs no take-over. */
        await updateTask({ user: agent, taskId: claimedId, version: 4, action: 'note', reason: 'Own claim note', requestKey: 'pg-claim-own-note-001' });
        assert.equal((await stateOf(claimedId)).claimed_by_id, 8);
        await updateTask({ user: manager, taskId: claimedId, version: 5, action: 'assign', assigneeId: 9, reason: 'Hand over', takeOver: true, requestKey: 'pg-claim-assign-00002' });
        const cleared = await stateOf(claimedId);
        assert.deepEqual([cleared.claimed_by_type, cleared.claimed_by_id, cleared.claimed_by_name, cleared.claimed_at], [null, null, null, null]);
        assert.deepEqual((await db.query(`SELECT event_type FROM crm.customer_activity_events WHERE task_id=$1 ORDER BY id DESC LIMIT 2`, [claimedId])).rows.map((row) => row.event_type),
            ['task_assign', 'task_claim_takeover']);

        /* CRM-07: the work queue and the scheme register agree on promised callbacks. */
        const today = istDay();
        const yesterday = istDay(Date.now() - 86400000);
        const cycle = currentCycleMonth();
        assert.equal(`${today.slice(0, 7)}`, cycle);
        const { rows: [schemeTask] } = await db.query(`INSERT INTO crm.scheme_call_tasks
                (cycle_month, scheme_account_key, branch_id, customer_id, customer_name, scheme_group_id, scheme_account_no, rso_name, rso_emp_code, pending_installments)
            VALUES ($1::date, '7/0012/G1/A1', 7, '0012', 'Synthetic customer', 'G1', 'A1', 'Scheme RSO', 123, 1) RETURNING id`, [`${cycle}-01`]);
        const schemeTaskId = Number(schemeTask.id);
        await db.query(`INSERT INTO crm.scheme_call_events (task_id, call_status, remark, follow_up_date, actor_name, created_at)
            VALUES ($1, 'follow_up', 'Call back about the installment', $2::date, 'Scheme RSO', NOW() - INTERVAL '1 day')`, [schemeTaskId, yesterday]);
        const schemeRows = async (user, view) => (await workQueue({ user, view })).rows.filter((row) => row.source === 'scheme_callback').map((row) => Number(row.source_id));
        assert.ok((await schemeRows(admin, 'overdue')).includes(schemeTaskId), 'a follow-up dated yesterday is an overdue callback');
        assert.ok((await schemeRows(agent, 'overdue')).includes(schemeTaskId), 'the scheme RSO sees their callback');
        assert.equal((await schemeRows(otherAgent, 'overdue')).includes(schemeTaskId), false, 'another RSO does not');
        assert.equal((await schemeRows(admin, 'today')).includes(schemeTaskId), false);
        const overdueRegister = await schemeList({ user: admin, cycleMonth: cycle, callbackStatus: 'overdue' });
        assert.deepEqual(overdueRegister.rows.map((row) => row.task_id), [schemeTaskId]);
        assert.deepEqual(overdueRegister.callbacks, { callbacks_due_today: 0, callbacks_overdue: 1 });
        /* The same counts are KPIs of the register (W5-01 note). */
        assert.equal(overdueRegister.kpis.callbacks_overdue, 1);
        assert.equal(overdueRegister.kpis.callbacks_due_today, 0);
        assert.equal((await schemeList({ user: admin, cycleMonth: cycle, callbackStatus: 'due_today' })).total, 0);
        const openQueue = await workQueue({ user: admin, view: 'overdue' });
        assert.equal(openQueue.rows.find((row) => Number(row.source_id) === schemeTaskId).deep_link.state.customerFocus.branchId, 7);
        await db.query(`INSERT INTO crm.scheme_call_events (task_id, call_status, remark, actor_name, created_at)
            VALUES ($1, 'paid_resolved', 'Paid at the counter', 'Scheme RSO', NOW())`, [schemeTaskId]);
        assert.equal((await schemeRows(admin, 'overdue')).includes(schemeTaskId), false, 'a later paid_resolved removes the callback');
        assert.equal((await schemeList({ user: admin, cycleMonth: cycle, callbackStatus: 'overdue' })).total, 0);

        const { rows: [todayScheme] } = await db.query(`INSERT INTO crm.scheme_call_tasks
                (cycle_month, scheme_account_key, branch_id, customer_id, customer_name, scheme_group_id, scheme_account_no, rso_emp_code)
            VALUES ($1::date, '7/0070/G3/A3', 7, '0070', 'Boundary customer', 'G3', 'A3', 123) RETURNING id`, [`${cycle}-01`]);
        await db.query(`INSERT INTO crm.scheme_call_events (task_id, call_status, follow_up_date) VALUES ($1, 'payment_promised', $2::date)`, [todayScheme.id, today]);
        assert.ok((await schemeRows(agent, 'today')).includes(Number(todayScheme.id)));

        /* Today's unwished occasions follow the celebrations scope. */
        const [, month, day] = today.split('-');
        await db.query(`INSERT INTO crm.customers (id, branch_id, cust_id, unique_customer_id, name, rso_emp_code, birthday)
            VALUES (90, 7, '0090', '7/0090', 'Birthday customer', 123, $1::date)`, [`1992-${month}-${day}`]);
        const occasionIds = async (user) => (await workQueue({ user, view: 'today' })).rows.filter((row) => row.source === 'occasion').map((row) => row.source_id);
        assert.deepEqual(await occasionIds(agent), ['7/0090']);
        assert.deepEqual(await occasionIds(otherAgent), []);
        await db.query(`INSERT INTO crm.celebrations (branch_id, cust_id, celebration_date, call_status) VALUES (7, '0090', $1::date, 'no_answer')`, [today]);
        assert.deepEqual(await occasionIds(manager), ['7/0090'], 'an unanswered wish is still work');
        await db.query(`UPDATE crm.celebrations SET call_status='wished', wished_at=NOW() WHERE branch_id=7 AND cust_id='0090'`);
        assert.deepEqual(await occasionIds(admin), []);

        /* Today's follow-up tasks deep-link back to the task. */
        const { rows: [dueToday] } = await db.query(`INSERT INTO crm.customer_tasks (customer_id, reason, assigned_employee_id, task_state, due_at)
            VALUES (70, 'Due later today', 8, 'assigned', ($1::date + TIME '23:59:59') AT TIME ZONE 'Asia/Kolkata') RETURNING id`, [today]);
        const todayQueue = await workQueue({ user: agent, view: 'today' });
        const todayRow = todayQueue.rows.find((row) => row.source === 'task' && Number(row.source_id) === Number(dueToday.id));
        assert.deepEqual(todayRow.deep_link, { path: '/crm/follow-ups', state: { taskId: String(dueToday.id), customerId: '7/0070' } });
        assert.equal(todayQueue.business_date, today);
        assert.ok(todayQueue.counts.today >= 2 && Number.isInteger(todayQueue.counts.overdue));

        /* OQ-06 on the overdue queue: a do-not-contact customer's overdue task
           is left out by default and counted as skipped; the Contact filter
           ('restricted' or 'all') brings it back. */
        await db.query(`INSERT INTO crm.customers (id, branch_id, cust_id, unique_customer_id, name, rso_emp_code,
                contact_restriction, contact_restriction_reason, contact_restriction_source, contact_restriction_updated_at,
                contact_restriction_updated_by_type, contact_restriction_updated_by_id, contact_restriction_updated_by_name)
            VALUES (81, 7, '0081', '7/0081', 'Contactable overdue customer', 123, 'unknown', NULL, NULL, NULL, NULL, NULL, NULL),
                   (82, 7, '0082', '7/0082', 'Restricted overdue customer', 123, 'do_not_contact', 'Asked not to be called',
                    'follow_up_action', NOW(), 'employee', 20, 'Synthetic manager')`);
        /* The fixture carries the production shape CHECK: a restriction with
           no reason or actor is refused, never stored as a silent opt-out. */
        await assert.rejects(db.query(`INSERT INTO crm.customers (id, branch_id, cust_id, unique_customer_id, name, contact_restriction)
            VALUES (83, 7, '0083', '7/0083', 'Incomplete restriction', 'do_not_contact')`),
        (error) => error.code === '23514' && error.constraint === 'customers_contact_restriction_shape');
        const { rows: overdueTasks } = await db.query(`INSERT INTO crm.customer_tasks (customer_id, reason, assigned_employee_id, task_state, due_at)
            VALUES (81, 'Overdue contactable', 8, 'assigned', NOW() - INTERVAL '2 days'),
                   (82, 'Overdue restricted', 8, 'assigned', NOW() - INTERVAL '2 days') RETURNING id, customer_id`);
        const overdueIdOf = (customerId) => Number(overdueTasks.find((row) => Number(row.customer_id) === customerId).id);
        const [contactableId, restrictedId] = [overdueIdOf(81), overdueIdOf(82)];
        const overdueList = async (contactEligibility) => {
            const input = { user: admin, state: 'overdue' };
            if (contactEligibility !== undefined) input.contactEligibility = contactEligibility;
            const result = await listTasks(input);
            return { ...result, ids: result.rows.map((row) => Number(row.id)) };
        };
        const byDefault = await overdueList();
        assert.equal(byDefault.contact_eligibility, 'contactable');
        assert.ok(byDefault.ids.includes(contactableId));
        assert.equal(byDefault.ids.includes(restrictedId), false, 'the do-not-contact customer is skipped by default');
        assert.equal(byDefault.contact_restricted_skipped, 1);
        const restrictedOnly = await overdueList('restricted');
        assert.deepEqual(restrictedOnly.ids, [restrictedId]);
        assert.equal(restrictedOnly.contact_restricted_skipped, null);
        assert.equal(restrictedOnly.contact_filter_supported, true);
        const everyone = await overdueList('all');
        assert.ok(everyone.ids.includes(restrictedId) && everyone.ids.includes(contactableId));
        assert.equal(everyone.total, byDefault.total + 1);
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
        invalidateRoster();
        await db.query('DROP SCHEMA IF EXISTS payments,kitty,crm,hr,core CASCADE').catch(() => {});
    }
});
