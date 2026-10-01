/* GAP-04 — the CRM Overview RSO board (owner decision 20-Sep-2026, batch 14).
 *
 * What it proves, against a real PostgreSQL planner rather than a stub:
 *   1. EVERY salesperson who billed in the window is listed. The old Top-10
 *      cap is gone, so a thirteen-salesperson window returns thirteen rows.
 *   2. The total under the list is the database's own aggregate over the same
 *      window and scope, so it is a true company total and not a sum of ten
 *      visible rows.
 *   3. A shopper billed by SEVERAL salespeople counts ONCE in that total. The
 *      per-RSO customer column deliberately counts them in each row, which is
 *      exactly why the total can never be produced by adding that column up.
 *   4. ADMIN — the shared counter login, which is not an RSO (utils/rso.js,
 *      owner-locked) — never reaches the listed rows, and is reported on its
 *      own line, WITH its emp-code suffix form ("ADMIN-7"). The RSO total plus
 *      the ADMIN line reconcile exactly with the page's Net Purchase KPI, so
 *      the two cards on the screen agree.
 *   5. The showroom scope applies to the rows AND to the total together.
 *   6. A window with no bill at all lists nobody and reports no total: missing
 *      is not zero.
 *
 * Runs only with CRM_RSO_BOARD_TEST_URL naming a newly created EMPTY loopback
 * database (sunaar_gapg3_crm_rso_board_*). It creates minimal synthetic
 * stand-ins for the sources the dashboard reads, with core.v_active_branches
 * shaped like production (NO is_active filter), and drops them afterwards.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { dashboardOverview } from '../src/services/crmInsights.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const RANGE = { from: '2026-07-01', to: '2026-07-22' };
const ADMIN_USER = { role: 'super_admin', branch_ids: [] };
const SCOPED = { role: 'manager', branch_ids: [1] };

const withQueries = async (query, work) => {
    const original = pool.query;
    pool.query = query;
    try { return await work(); } finally { pool.query = original; }
};

const pick = (row, fields) => Object.fromEntries(fields.map((field) => [field, row[field]]));

const board = await requireDisposableUrl('CRM_RSO_BOARD_TEST_URL', /^sunaar_gapg3_crm_rso_board_[a-z0-9_]+$/);
after(() => board.close());

/* Thirteen billing salespeople in showroom 1 (twelve named plus the
   unassigned bucket), one shopper billed by two of them, one returned bill,
   the shared ADMIN counter login in both its spellings, and one showroom
   outside a manager's scope. */
const FIXTURE_SQL = `
    CREATE SCHEMA core;
    CREATE SCHEMA crm;
    CREATE SCHEMA payments;
    CREATE TABLE core.branches (
        id int PRIMARY KEY, code varchar(20) NOT NULL, name varchar(120) NOT NULL,
        is_active boolean NOT NULL DEFAULT TRUE, opened_on date, sells BOOLEAN NOT NULL DEFAULT TRUE
    );
    -- Production shape (db/migrations/2026_08_19_branch_roster.sql): no is_active filter.
    CREATE VIEW core.v_active_branches AS
        SELECT b.id, b.code, b.name, b.is_active, b.opened_on, b.opened_on AS active_since, TRUE AS sells FROM core.branches b;
    CREATE TABLE crm.v_customers (
        unique_customer_id text PRIMARY KEY, branch_id int, kitty boolean, created_date date NOT NULL
    );
    CREATE TABLE payments.v_bill_net (
        unique_bill_id text PRIMARY KEY, _branch_id int NOT NULL, bill_first_date date NOT NULL,
        unique_customer_id text, linked_unique_customer_id text,
        gross_invoice_amt numeric(18,2) NOT NULL, sales_return_value numeric(18,2) NOT NULL DEFAULT 0,
        has_return boolean NOT NULL DEFAULT FALSE, rso_name text, rso_emp_code text
    );
    INSERT INTO core.branches (id, code, name, is_active, opened_on) VALUES
        (1, 'BR1', 'In scope',     TRUE, '2020-04-01'),
        (5, 'OUT', 'Out of scope', TRUE, '2020-04-01');

    -- Twelve salespeople, one bill of 1000 each, one distinct shopper each.
    INSERT INTO payments.v_bill_net
        (unique_bill_id, _branch_id, bill_first_date, unique_customer_id, linked_unique_customer_id,
         gross_invoice_amt, sales_return_value, has_return, rso_name, rso_emp_code)
    SELECT
        '2026/1/' || n, 1, DATE '2026-07-05', '1/C' || LPAD(n::text, 2, '0'), '1/C' || LPAD(n::text, 2, '0'),
        1000.00,
        CASE WHEN n = 3 THEN 200.00 ELSE 0.00 END,
        n = 3,
        'R' || LPAD(n::text, 2, '0') || '-' || (100 + n)::text, (100 + n)::text
    FROM generate_series(1, 12) AS n;

    INSERT INTO payments.v_bill_net
        (unique_bill_id, _branch_id, bill_first_date, unique_customer_id, linked_unique_customer_id,
         gross_invoice_amt, sales_return_value, has_return, rso_name, rso_emp_code) VALUES
        -- ONE shopper, billed by two different salespeople.
        ('2026/1/S1', 1, '2026-07-06', '1/SHARED', '1/SHARED',  500.00, 0.00, FALSE, 'R01-101', '101'),
        ('2026/1/S2', 1, '2026-07-07', '1/SHARED', '1/SHARED',  500.00, 0.00, FALSE, 'R02-102', '102'),
        -- No salesperson on the bill.
        ('2026/1/U1', 1, '2026-07-08', '1/C13',    '1/C13',     400.00, 0.00, FALSE, NULL,      NULL),
        -- The shared counter login, in both spellings.
        ('2026/1/A1', 1, '2026-07-09', '1/C90',    '1/C90',    2000.00, 0.00, FALSE, 'ADMIN',   NULL),
        ('2026/1/A2', 1, '2026-07-10', '1/C91',    '1/C91',     300.00, 0.00, FALSE, 'ADMIN-7', '7'),
        -- A showroom a manager of BR1 may not see.
        ('2026/5/1',  5, '2026-07-11', '5/C01',    '5/C01',    9999.00, 0.00, FALSE, 'R99-199', '199');
`;

test('GAP-04: the RSO board lists every salesperson, totals them once per shopper and reconciles with the KPI card',
    { skip: board.skip }, async () => {
        const db = board.pool;
        await db.query(FIXTURE_SQL);
        try {
            const run = (user) => withQueries((sql, params) => db.query(sql, params),
                () => dashboardOverview({ user, ...RANGE }));

            const data = await run(SCOPED);

            /* 1) No cap: twelve named salespeople plus the unassigned bucket. */
            assert.equal(data.rsos.length, 13, 'every salesperson in the window is listed, not the top ten');
            assert.deepEqual(data.rsos.map((row) => row.rso_name), [
                'R01-101', 'R02-102',                                     // 1500 each (their own bill + the shared shopper)
                'R04-104', 'R05-105', 'R06-106', 'R07-107', 'R08-108',    // 1000 each
                'R09-109', 'R10-110', 'R11-111', 'R12-112',
                'R03-103',                                                // 800 — the returned bill
                '(UNASSIGNED)',                                           // 400
            ]);

            /* 2) The rows themselves keep their own figures. */
            assert.deepEqual(pick(data.rsos[0], ['rso_name', 'bills', 'customers', 'net_value', 'return_value', 'bills_with_return']), {
                rso_name: 'R01-101', bills: 2, customers: 2, net_value: '1500.00', return_value: '0.00', bills_with_return: 0,
            });
            const returned = data.rsos.find((row) => row.rso_name === 'R03-103');
            assert.deepEqual(pick(returned, ['bills', 'customers', 'net_value', 'return_value', 'bills_with_return']), {
                bills: 1, customers: 1, net_value: '800.00', return_value: '200.00', bills_with_return: 1,
            });

            /* 3) The total is the database's own aggregate, and the shared
                  shopper is counted ONCE in it although two rows show them. */
            const listedCustomers = data.rsos.reduce((sum, row) => sum + row.customers, 0);
            assert.equal(listedCustomers, 15, 'the per-RSO column counts the shared shopper in both salespeople rows');
            assert.deepEqual(data.rso_totals, {
                rsos: 13,
                bills: 15,
                customers: 14,                 // C01..C13 and the one shared shopper — never 15
                net_value: '13200.00',
                return_value: '200.00',
                bills_with_return: 1,
            });
            assert.notEqual(data.rso_totals.customers, listedCustomers,
                'a distinct customer count is not additive, which is why it comes from the database');

            /* 4) ADMIN is not an RSO: never listed, reported on its own line,
                  both spellings, and the two cards on the page reconcile. */
            for (const row of data.rsos) assert.doesNotMatch(String(row.rso_name), /^ADMIN/i);
            assert.deepEqual(data.rso_admin_counter, {
                rsos: 2, bills: 2, customers: 2, net_value: '2300.00', return_value: '0.00', bills_with_return: 0,
            });
            assert.equal(data.kpis.net_purchase_value, '15500.00');
            assert.equal(
                Number(data.rso_totals.net_value) + Number(data.rso_admin_counter.net_value),
                Number(data.kpis.net_purchase_value),
                'RSO total + the ADMIN counter login = the Net Purchase card, so nothing on the page disagrees',
            );
            assert.equal(data.rso_totals.bills + data.rso_admin_counter.bills, data.kpis.bills);

            /* 5) The showroom outside the manager scope is in neither the rows
                  nor the total; an admin sees it in both. */
            assert.equal(data.rsos.some((row) => row.rso_name === 'R99-199'), false);
            const everywhere = await run(ADMIN_USER);
            assert.equal(everywhere.rsos.length, 14);
            assert.equal(everywhere.rsos.some((row) => row.rso_name === 'R99-199'), true);
            assert.equal(everywhere.rso_totals.rsos, 14);
            assert.equal(everywhere.rso_totals.bills, 16);
            assert.equal(everywhere.rso_totals.net_value, '23199.00');    // 13200.00 + 9999.00
            assert.equal(everywhere.rso_totals.customers, 15);            // one more distinct shopper

            /* 6) A window with no bills at all: nobody listed, no total, no zero. */
            const quiet = await withQueries((sql, params) => db.query(sql, params),
                () => dashboardOverview({ user: ADMIN_USER, from: '2025-01-01', to: '2025-01-02' }));
            assert.deepEqual(quiet.rsos, []);
            assert.equal(quiet.rso_totals, null, 'no RSO bill in the window means no total, never 0');
            assert.equal(quiet.rso_admin_counter, null);
        } finally {
            await db.query('DROP SCHEMA IF EXISTS payments CASCADE; DROP SCHEMA IF EXISTS crm CASCADE; DROP SCHEMA IF EXISTS core CASCADE;');
        }
    });
