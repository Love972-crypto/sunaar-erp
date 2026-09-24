/* GAP-13 â€” the purchase-inactivity call queue (owner decision 20-Sep-2026,
 * batch 14: "YES â€” raise a call task automatically at 3, 6 and 12 months of
 * no purchase, as the brief asks").
 *
 * What this proves against a real PostgreSQL planner, with real worked
 * figures rather than "it returned something":
 *   1. Nothing is written, and the run says so, until the queue's OWN go-live
 *      flag is set. A go-live in the future writes nothing either, so
 *      switching it on cannot dump thousands of historic tasks.
 *   2. The customers it calls are exactly the shared 3/6/12-month buckets the
 *      Customer Directory and the Customer MIS show â€” one task each for
 *      months_3_6, months_6_12 and months_12_plus, and none for a customer who
 *      bought this quarter or whose history is unknown.
 *   3. A do-not-contact customer is SKIPPED and counted, never called.
 *   4. A customer of a showroom that is no longer active gets no new work.
 *   5. Each task is assigned to the customer's own RSO when exactly one active
 *      employee of that showroom carries that emp number, and stays open for
 *      the showroom when two do â€” never a guessed person.
 *   6. It is IDEMPOTENT: re-running it the same day, and again later in the
 *      same month, adds nothing â€” INCLUDING for a customer whose last purchase
 *      is exactly six calendar months before a mid-month run, who therefore
 *      changes bucket within the month. A new month raises the month's cohort
 *      again, which is the fixed monthly calling work the owner accepted.
 *   8. It reads the MANUAL bill links (U202/U205) the Customer Directory and
 *      the Customer MIS read: a customer whose recent bill was linked by hand
 *      is not called, and the same statement without the overrides would have
 *      called them.
 *   7. Every task carries its evidence (the last qualifying purchase), a
 *      reason a caller can read, a due date at the end of its month, and an
 *      append-only 'task_generated' activity event.
 *
 * Runs only with CRM_INACTIVITY_TEST_URL naming a newly created EMPTY loopback
 * database (sunaar_gapg3_crm_inactivity_*). It creates synthetic stand-ins for
 * the sources the queue reads, applies the approved customer-workflow
 * migration (NO new table), and drops them afterwards.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { pool } from '../src/config/db.js';
import {
    INACTIVITY_BUCKETS, INACTIVITY_GO_LIVE_FLAG, INACTIVITY_WORKFLOW, candidateSql, generateInactivityTasks,
    inactivityEventKey,
} from '../src/services/crmInactivity.service.js';
import { calendarMonthsBefore, salesHistoryStartConfig } from '../src/services/customerPurchaseHistory.service.js';
import { SOURCE_TYPES } from '../src/services/customerWorkflow.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const migrationUrl = new URL('../db/migrations/2026_09_13_customer_workflows.sql', import.meta.url);
/* The manual link storage (U202/U205): applied here so the generator runs on
   the SAME link basis the Customer Directory and the Customer MIS run on. */
const linkMigrationUrl = new URL('../db/migrations/2026_09_21_customer_link_overrides.sql', import.meta.url);
const disposable = await requireDisposableUrl('CRM_INACTIVITY_TEST_URL', /^sunaar_gapg3_crm_inactivity_[a-z0-9_]+$/);
after(() => disposable.close());

/* India noon, so the India day is unambiguous whatever the host timezone. */
const at = (day) => Date.parse(`${day}T06:30:00Z`);
const SEPTEMBER = '2026-09-20';
const OCTOBER = '2026-10-20';

const FIXTURE = `
    CREATE SCHEMA core; CREATE SCHEMA hr; CREATE SCHEMA crm; CREATE SCHEMA sales; CREATE SCHEMA payments;
    CREATE TABLE core.branches (id INTEGER PRIMARY KEY, code TEXT, name TEXT, is_active BOOLEAN NOT NULL DEFAULT TRUE, active_since DATE);
    -- Production shape: no WHERE, is_active exposed (2026_08_19_branch_roster.sql).
    CREATE VIEW core.v_active_branches AS SELECT b.id, b.code, b.name, b.is_active, b.active_since, TRUE AS sells FROM core.branches b;
    CREATE TABLE hr.employees (id INTEGER PRIMARY KEY, full_name TEXT, emp_code TEXT, is_active BOOLEAN,
        role TEXT, branch_id INTEGER, branch_ids INTEGER[]);
    CREATE TABLE crm.customers (id BIGINT PRIMARY KEY, branch_id INTEGER NOT NULL, cust_id TEXT NOT NULL,
        unique_customer_id TEXT UNIQUE, name TEXT, created_date DATE, mobile TEXT, rso_emp_code INTEGER,
        contact_restriction TEXT NOT NULL DEFAULT 'unknown', contact_restriction_reason TEXT, contact_restriction_source TEXT,
        contact_restriction_updated_at TIMESTAMPTZ, contact_restriction_updated_by_type TEXT,
        contact_restriction_updated_by_id INTEGER, contact_restriction_updated_by_name TEXT,
        UNIQUE (branch_id, cust_id));
    CREATE TABLE crm.system_flags (flag TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), note TEXT);
    CREATE TABLE sales.transactions (unique_bill_id TEXT, _branch_id INTEGER, invno TEXT, sale_date DATE, qty INTEGER,
        finalsalepricewithtax NUMERIC, _main_category TEXT, rso_name TEXT);
    CREATE VIEW sales.v_transactions AS SELECT t.*, split_part(t.unique_bill_id,'/',1)::int AS bill_fy_year FROM sales.transactions t;
    CREATE TABLE payments.collections (unique_bill_id TEXT, unique_customer_id TEXT, customer_id TEXT, invoice_date DATE);
    CREATE VIEW payments.v_collections AS SELECT c.*, split_part(c.unique_bill_id,'/',2)::int AS _branch_id,
        substr(c.unique_bill_id, length(split_part(c.unique_bill_id,'/',1)) + length(split_part(c.unique_bill_id,'/',2)) + 3) AS invoice_no,
        split_part(c.unique_bill_id,'/',1)::int AS bill_fy_year FROM payments.collections c;
    CREATE TABLE sales.branch_heal_queue (sale_date DATE NOT NULL, branch_code TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending');

    INSERT INTO core.branches VALUES
        (7, 'TST', 'Trading showroom', TRUE,  '2020-01-01'),
        (9, 'OLD', 'Closed showroom',  FALSE, '2019-01-01');
    -- 123 has ONE active CALLING match; 789 has TWO, so a task of theirs stays
    -- open. 26 carries emp number 123 too but is an 'admin' row: a role that
    -- cannot open the CRM follow-ups queue must neither take the call nor make
    -- Asha look ambiguous (crmThankYou.service.js assignees).
    INSERT INTO hr.employees VALUES
        (21, 'Asha',    '0123', TRUE,  'user',  7, ARRAY[7]),
        (22, 'Ravi',    'E456', TRUE,  'user',  7, ARRAY[7]),
        (23, 'Dup A',   '789',  TRUE,  'user',  7, ARRAY[7]),
        (24, 'Dup B',   '0789', TRUE,  'user',  7, ARRAY[7]),
        (25, 'Left',    '0123', FALSE, 'user',  7, ARRAY[7]),
        (26, 'Counter', '123',  TRUE,  'admin', 7, ARRAY[7]);
    INSERT INTO crm.customers (id, branch_id, cust_id, unique_customer_id, name, created_date, rso_emp_code, contact_restriction) VALUES
        (101, 7, 'C1', '7/C1', 'Four months quiet',   '2020-02-01', 123, 'allowed'),
        (102, 7, 'C2', '7/C2', 'Nine months quiet',   '2020-02-01', 456, 'unknown'),
        (103, 7, 'C3', '7/C3', 'Two years quiet',     '2020-02-01', 789, 'unknown'),
        (104, 7, 'C4', '7/C4', 'Bought this month',   '2020-02-01', 123, 'unknown'),
        (105, 7, 'C5', '7/C5', 'Quiet but opted out', '2020-02-01', 123, 'do_not_contact'),
        (106, 7, 'C6', '7/C6', 'Never seen buying',   '2026-08-01', 123, 'unknown'),
        (901, 9, 'C9', '9/C9', 'Closed showroom',     '2020-02-01', 123, 'unknown');
    INSERT INTO sales.transactions (unique_bill_id, _branch_id, invno, sale_date, qty, finalsalepricewithtax) VALUES
        ('2026/7/A1', 7, 'A1', '2026-05-05', 1, 1000),
        ('2025/7/A2', 7, 'A2', '2025-12-20', 1, 1000),
        ('2024/7/A3', 7, 'A3', '2024-09-15', 1, 1000),
        ('2026/7/A4', 7, 'A4', '2026-09-01', 1, 1000),
        ('2026/7/A5', 7, 'A5', '2026-05-06', 1, 1000),
        ('2024/9/A9', 9, 'A9', '2024-09-15', 1, 1000);
    INSERT INTO payments.collections (unique_bill_id, unique_customer_id, customer_id, invoice_date) VALUES
        ('2026/7/A1', '7/C1', 'C1', '2026-05-05'),
        ('2025/7/A2', '7/C2', 'C2', '2025-12-20'),
        ('2024/7/A3', '7/C3', 'C3', '2024-09-15'),
        ('2026/7/A4', '7/C4', 'C4', '2026-09-01'),
        ('2026/7/A5', '7/C5', 'C5', '2026-05-06'),
        ('2024/9/A9', '9/C9', 'C9', '2024-09-15');
`;

const taskRows = async (db) => (await db.query(`SELECT t.id, t.customer_id, t.workflow, t.source_event_key, t.source_type, t.source_ref,
        t.reason, t.assigned_employee_id, t.task_state, t.due_at, c.cust_id
      FROM crm.customer_tasks t JOIN crm.customers c ON c.id = t.customer_id
     ORDER BY t.source_event_key`)).rows;

test('GAP-13: the purchase-inactivity queue raises one call task per inactive customer per month, idempotently',
    { skip: disposable.skip, timeout: 120000 }, async (t) => {
        const db = disposable.pool;
        const originalQuery = pool.query;
        const originalConnect = pool.connect;
        await db.query(FIXTURE);
        await db.query(await readFile(migrationUrl, 'utf8'));
        await db.query(await readFile(linkMigrationUrl, 'utf8'));
        try {
            pool.query = db.query.bind(db);
            pool.connect = () => db.connect();

            /* The source type the generator writes is the one the approved
               table already allows, and a person still cannot pick it. */
            assert.ok(SOURCE_TYPES.includes('inactivity'));
            assert.deepEqual(INACTIVITY_BUCKETS, ['months_3_6', 'months_6_12', 'months_12_plus']);

            await t.test('nothing is written until this queue\'s own go-live flag is set', async () => {
                const off = await generateInactivityTasks({}, { now: at(SEPTEMBER) });
                assert.equal(off.status, 'not_configured');
                assert.equal(off.reason, 'not_configured');
                assert.equal(off.inserted, 0);
                assert.equal((await taskRows(db)).length, 0);

                await db.query('INSERT INTO crm.system_flags (flag, note) VALUES ($1, $2)', [INACTIVITY_GO_LIVE_FLAG, '2026-12-01']);
                const early = await generateInactivityTasks({}, { now: at(SEPTEMBER) });
                assert.equal(early.status, 'nothing_due');
                assert.equal(early.reason, 'before_go_live');
                assert.equal(early.inserted, 0);
                assert.equal((await taskRows(db)).length, 0, 'a future go-live cannot backfill anything');
                await db.query('UPDATE crm.system_flags SET note=$2 WHERE flag=$1', [INACTIVITY_GO_LIVE_FLAG, '2026-09-01']);
            });

            await t.test('it calls exactly the shared 3/6/12-month buckets, and nobody else', async () => {
                const run = await generateInactivityTasks({}, { now: at(SEPTEMBER) });
                assert.equal(run.status, 'generated');
                assert.equal(run.month, '2026-09');
                assert.equal(run.candidates, 3, 'C1, C2 and C3 â€” not the recent buyer, not the unknown history, not the closed showroom');
                assert.equal(run.inserted, 3);
                assert.deepEqual(run.by_bucket, { months_3_6: 1, months_6_12: 1, months_12_plus: 1 });
                assert.equal(run.restricted, 1, 'the opted-out customer is skipped and counted, never called');
                assert.equal(run.restriction_basis, 'crm_customers_contact_restriction');
                assert.equal(run.unassigned, 1);
                assert.equal(run.due_at, '2026-09-30T23:59:59+05:30', 'a month\'s cohort is due by the end of that month');
                assert.equal(run.link_overrides, 'ok', 'the manual link storage is applied, so the run used it');

                const rows = await taskRows(db);
                assert.deepEqual(rows.map((row) => row.cust_id), ['C1', 'C2', 'C3']);
                /* The key is customer + India month, with NO bucket in it: a
                   customer who crosses a boundary mid-month must not become a
                   second task (the subtest below proves it). */
                assert.deepEqual(rows.map((row) => row.source_event_key), [
                    inactivityEventKey({ branchId: 7, custId: 'C1', month: '2026-09' }),
                    inactivityEventKey({ branchId: 7, custId: 'C2', month: '2026-09' }),
                    inactivityEventKey({ branchId: 7, custId: 'C3', month: '2026-09' }),
                ]);
                assert.deepEqual(rows.map((row) => row.source_event_key),
                    ['inactivity:7:C1:2026-09', 'inactivity:7:C2:2026-09', 'inactivity:7:C3:2026-09']);
                assert.ok(rows.every((row) => row.workflow === INACTIVITY_WORKFLOW && row.source_type === 'inactivity'));
                /* Evidence: the last qualifying purchase, the very date the
                   directory and the report show for that customer. */
                assert.deepEqual(rows.map((row) => row.source_ref), ['2026-05-05', '2025-12-20', '2024-09-15']);
                assert.equal(rows[0].reason, 'Purchase inactivity call: no purchase since 5 May 2026 (3 to 6 months).');
                assert.equal(rows[2].reason, 'Purchase inactivity call: no purchase since 15 Sep 2024 (more than 12 months).');
                /* Assignment: one active RSO match assigns, two leave it open.
                   C1 is assigned to Asha (21) although the 'admin' counter row
                   26 carries the same emp number: a role that cannot open the
                   follow-ups queue is not an assignee, and does not make a
                   genuine RSO look ambiguous. */
                assert.deepEqual(rows.map((row) => [row.assigned_employee_id, row.task_state]), [[21, 'assigned'], [22, 'assigned'], [null, 'open']]);
                for (const row of rows) assert.equal(new Date(row.due_at).toISOString(), '2026-09-30T18:29:59.000Z');

                /* Append-only evidence of WHY each task exists. */
                const events = (await db.query(`SELECT event_type, reason FROM crm.customer_activity_events
                    WHERE event_type='task_generated' ORDER BY id`)).rows;
                assert.equal(events.length, 3);
                assert.match(events[0].reason, /^Generated for no purchase since 2026-05-05 \(3 to 6 months\); assigned to the customer's RSO\.$/);
                assert.match(events[2].reason, /open for the showroom \(no single active RSO match\)\.$/);
            });

            await t.test('re-running it the same day, and later the same month, adds nothing', async () => {
                const again = await generateInactivityTasks({}, { now: at(SEPTEMBER) });
                assert.equal(again.candidates, 3);
                assert.equal(again.inserted, 0, 'the same day never duplicates a task');
                assert.equal(again.already_raised, 3);
                assert.equal((await taskRows(db)).length, 3);

                const later = await generateInactivityTasks({ asOf: '2026-09-28' }, { now: at('2026-09-28') });
                assert.equal(later.month, '2026-09');
                assert.equal(later.inserted, 0, 'the month\'s cohort is raised once');
                assert.equal((await taskRows(db)).length, 3);

                /* Two runs at once are serialised by the advisory lock and the
                   table's own unique key; neither can double a task. */
                const [a, b] = await Promise.all([
                    generateInactivityTasks({}, { now: at(SEPTEMBER) }),
                    generateInactivityTasks({}, { now: at(SEPTEMBER) }),
                ]);
                assert.deepEqual([a.inserted, b.inserted], [0, 0]);
                assert.equal((await taskRows(db)).length, 3);
            });

            await t.test('a new month raises the month\'s cohort again â€” the fixed monthly work the owner accepted', async () => {
                const next = await generateInactivityTasks({}, { now: at(OCTOBER) });
                assert.equal(next.month, '2026-10');
                assert.equal(next.inserted, 3);
                assert.deepEqual(next.by_bucket, { months_3_6: 1, months_6_12: 1, months_12_plus: 1 });
                assert.equal(next.due_at, '2026-10-31T23:59:59+05:30');
                const rows = await taskRows(db);
                assert.equal(rows.length, 6);
                assert.equal(rows.filter((row) => row.source_event_key.endsWith(':2026-10')).length, 3);
                assert.equal(new Set(rows.map((row) => row.source_event_key)).size, 6, 'every key is distinct');
            });

            await t.test('a showroom filter narrows it, and a future or unreal as-of date is refused', async () => {
                /* The call and activity history is append-only (the migration's
                   own trigger), so nothing here deletes a task or an event. */
                const none = await generateInactivityTasks({ branchIds: [9] }, { now: at(OCTOBER) });
                assert.equal(none.candidates, 0, 'showroom 9 is closed, so it is not on the roster at all');
                assert.equal(none.inserted, 0);
                const only = await generateInactivityTasks({ branchIds: [7] }, { now: at(OCTOBER) });
                assert.equal(only.candidates, 3);
                assert.equal(only.inserted, 0, 'October is already raised');
                assert.equal((await taskRows(db)).length, 6);
                await assert.rejects(() => generateInactivityTasks({ asOf: '2026-10-21' }, { now: at(OCTOBER) }),
                    (error) => error.status === 400 && /future date/.test(error.message));
                await assert.rejects(() => generateInactivityTasks({ asOf: '2026-02-30' }, { now: at(OCTOBER) }),
                    (error) => error.status === 400 && /YYYY-MM-DD/.test(error.message));
            });

            /* â”€â”€ The bucket boundary moves WITHIN a month â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
               C7's last qualifying purchase is 15 May 2026. On 5 November it
               is inside the 3-6 month window; on 15 November â€” exactly six
               calendar months later â€” it is inside 6-12. The key must not
               carry the bucket, or that one customer is called twice in the
               same November. */
            await t.test('a customer who crosses a bucket boundary mid-month is still called once that month', async () => {
                await db.query(`
                    INSERT INTO core.branches VALUES (8, 'BDY', 'Boundary showroom', TRUE, '2020-01-01');
                    INSERT INTO crm.customers (id, branch_id, cust_id, unique_customer_id, name, created_date, rso_emp_code, contact_restriction)
                        VALUES (108, 8, 'C7', '8/C7', 'Quiet since 15 May', '2020-02-01', NULL, 'unknown');
                    INSERT INTO sales.transactions (unique_bill_id, _branch_id, invno, sale_date, qty, finalsalepricewithtax)
                        VALUES ('2026/8/B1', 8, 'B1', '2026-05-15', 1, 1000);
                    INSERT INTO payments.collections (unique_bill_id, unique_customer_id, customer_id, invoice_date)
                        VALUES ('2026/8/B1', '8/C7', 'C7', '2026-05-15');
                `);
                const before = (await taskRows(db)).length;

                const early = await generateInactivityTasks({ asOf: '2026-11-05', branchIds: [8] }, { now: at('2026-11-05') });
                assert.equal(early.inserted, 1);
                assert.deepEqual(early.by_bucket, { months_3_6: 1, months_6_12: 0, months_12_plus: 0 },
                    'on 5 November, 15 May is between three and six months ago');

                /* 15 November: EXACTLY six calendar months after 15 May, so the
                   shared bucket expression now reads months_6_12. */
                assert.equal(calendarMonthsBefore('2026-11-15', 6), '2026-05-15');
                const crossed = await generateInactivityTasks({ asOf: '2026-11-15', branchIds: [8] }, { now: at('2026-11-15') });
                assert.equal(crossed.candidates, 1, 'the customer is still inactive, now in the next bucket');
                assert.equal(crossed.inserted, 0, 'a new bucket is not a new month: no second call in November');
                assert.equal(crossed.already_raised, 1);

                const november = (await taskRows(db)).filter((row) => row.cust_id === 'C7');
                assert.equal(november.length, 1, 'exactly one November task for this customer');
                assert.equal(november[0].source_event_key, 'inactivity:8:C7:2026-11');
                assert.equal(november[0].reason, 'Purchase inactivity call: no purchase since 15 May 2026 (3 to 6 months).');

                /* December raises the month's cohort again, and the bucket has
                   genuinely moved â€” which is what makes the November run above
                   a real crossing rather than a no-op. */
                const december = await generateInactivityTasks({ asOf: '2026-12-05', branchIds: [8] }, { now: at('2026-12-05') });
                assert.equal(december.inserted, 1);
                assert.deepEqual(december.by_bucket, { months_3_6: 0, months_6_12: 1, months_12_plus: 0 });
                const mine = (await taskRows(db)).filter((row) => row.cust_id === 'C7');
                assert.deepEqual(mine.map((row) => row.source_event_key), ['inactivity:8:C7:2026-11', 'inactivity:8:C7:2026-12']);
                assert.equal(mine[1].reason, 'Purchase inactivity call: no purchase since 15 May 2026 (6 to 12 months).');
                assert.equal((await taskRows(db)).length, before + 2);
            });

            /* â”€â”€ The manual bill links (U202/U205) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
               C8's recent counter bill names nobody in the payment document
               and was linked to them by hand. The Customer Directory and the
               Customer MIS both read that link, so this queue must read it
               too, or it calls a customer both screens show as a buyer this
               month. */
            await t.test('a bill linked by hand moves the bucket here exactly as it does on the directory', async () => {
                await db.query(`
                    INSERT INTO core.branches VALUES (10, 'LNK', 'Manual link showroom', TRUE, '2020-01-01');
                    INSERT INTO crm.customers (id, branch_id, cust_id, unique_customer_id, name, created_date, rso_emp_code, contact_restriction) VALUES
                        (110, 10, 'C8', '10/C8', 'Recent bill linked by hand', '2020-02-01', NULL, 'unknown'),
                        (111, 10, 'C9', '10/C9', 'Genuinely quiet',            '2020-02-01', NULL, 'unknown');
                    INSERT INTO sales.transactions (unique_bill_id, _branch_id, invno, sale_date, qty, finalsalepricewithtax) VALUES
                        ('2026/10/L1', 10, 'L1', '2026-01-10', 1, 1000),
                        ('2026/10/L2', 10, 'L2', '2026-11-01', 1, 1000),
                        ('2026/10/L3', 10, 'L3', '2026-01-12', 1, 1000);
                    INSERT INTO payments.collections (unique_bill_id, unique_customer_id, customer_id, invoice_date) VALUES
                        ('2026/10/L1', '10/C8', 'C8', '2026-01-10'),
                        ('2026/10/L2', NULL,    NULL, '2026-11-01'),
                        ('2026/10/L3', '10/C9', 'C9', '2026-01-12');
                    INSERT INTO crm.customer_link_overrides
                        (entity_type, entity_key, action, customer_id, previous_link_method, reason,
                         actor_type, actor_id, request_key, request_fingerprint, result)
                    VALUES ('bill', '2026/10/L2', 'link', 110, 'none', 'Counter bill belongs to this customer',
                         'admin', 1, 'gap13-manual-link-0001', repeat('a', 64), '{}'::jsonb);
                `);
                const before = (await taskRows(db)).length;

                const day = '2026-11-20';
                const buckets = async (linkOverrides) => (await db.query(
                    candidateSql({ restrictionSql: 'FALSE', historyConfig: salesHistoryStartConfig(), linkOverrides }),
                    [day, [10], ...[3, 6, 12].map((months) => calendarMonthsBefore(day, months)), INACTIVITY_BUCKETS],
                )).rows.map((row) => [row.cust_id, row.inactivity_bucket]);

                /* Source links only â€” what this generator shipped with: C8's
                   last observed purchase is the January bill. */
                assert.deepEqual(await buckets(false), [['C8', 'months_6_12'], ['C9', 'months_6_12']]);
                /* With the manual link the directory and the MIS apply, C8's
                   last qualifying purchase is 1 November: not inactive at all. */
                assert.deepEqual(await buckets(true), [['C9', 'months_6_12']]);

                const run = await generateInactivityTasks({ asOf: day, branchIds: [10] }, { now: at(day) });
                assert.equal(run.link_overrides, 'ok');
                assert.equal(run.candidates, 1, 'only the genuinely quiet customer');
                assert.equal(run.inserted, 1);
                const raised = (await taskRows(db)).filter((row) => row.source_event_key.startsWith('inactivity:10:'));
                assert.deepEqual(raised.map((row) => row.cust_id), ['C9']);
                assert.equal(raised[0].source_ref, '2026-01-12');
                assert.equal((await taskRows(db)).length, before + 1, 'the hand-linked customer is never called');
            });
        } finally {
            pool.query = originalQuery;
            pool.connect = originalConnect;
            await db.query('DROP SCHEMA IF EXISTS payments CASCADE; DROP SCHEMA IF EXISTS sales CASCADE;'
                + ' DROP SCHEMA IF EXISTS crm CASCADE; DROP SCHEMA IF EXISTS hr CASCADE; DROP SCHEMA IF EXISTS core CASCADE;');
        }
    });
