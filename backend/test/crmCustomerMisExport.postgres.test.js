/* GAP-07 — Customer MIS "Export CSV" must be able to finish.
 *
 * The screen list is the operational fixed PAGINATION_PAGE_SIZE. The export is not: this report's
 * page read rebuilds every customer's history over ALL available history plus
 * the reconciliation summary, the no-purchase split, the history dates and the
 * whole showroom roster (8.7 s for all showrooms on 50,000 customers,
 * docs/implementation/customer-mis-contract.md). Looping it one screen page at a
 * time repeated that aggregate once per page of customers, so the customer
 * purchase report could never leave the app as a file.
 *
 * What this proves against a real PostgreSQL planner, on 2 x PAGINATION_PAGE_SIZE
 * + 10 synthetic customers (40 at a page of 15), so every count below follows
 * the one shared page-size constant:
 *   1. The SCREEN read still returns EXACTLY one fixed page and pages at it — the
 *      operational contract is untouched.
 *   2. An EXPORT read returns every customer in ONE request, and reports perPage /
 *      pages consistent with what it returned, so fetchAllPages stops after
 *      one round trip instead of three (or thousands on a real base).
 *   3. An export request larger than the bound is CLAMPED, never unbounded.
 *   4. A later export page carries its ROWS ONLY: the report-wide figures are
 *      null, not an empty object that would read as zeros, and the statement
 *      it runs no longer contains the summary, no-purchase, history or
 *      showroom-roster subqueries — so the all-history aggregate is built once
 *      per export, not six ways per page.
 *   5. Every export page returns the same rows the screen would, in the same
 *      order, with no row lost or repeated across the page boundary.
 *
 * Runs only with CRM_MIS_EXPORT_TEST_URL naming a newly created EMPTY loopback
 * database (sunaar_gapg3_crm_mis_export_*). It creates minimal synthetic
 * stand-ins for the sources the report reads, with core.v_active_branches
 * shaped like production (NO is_active filter), and drops them afterwards.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { customerMis } from '../src/services/crmCustomerMis.service.js';
import { resetLinkOverrideCache } from '../src/services/crmLinkOverrides.service.js';
import { EXPORT_PAGE_SIZE, PAGINATION_PAGE_SIZE, exportPagination, exportRequested } from '../src/utils/pagination.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('CRM_MIS_EXPORT_TEST_URL', /^sunaar_gapg3_crm_mis_export_[a-z0-9_]+$/);
after(() => disposable.close());

const SCOPE = { user: { role: 'super_admin' }, from: '2024-06-01', to: '2024-06-30' };
/* Three screen pages (the last one partial), whatever the shared page size is. */
const CUSTOMERS = 2 * PAGINATION_PAGE_SIZE + 10;
/* A caller-chosen export page that splits the customers into exactly two pages. */
const SMALL_EXPORT_PAGE = Math.ceil(CUSTOMERS / 2) + 5;

/* CUSTOMERS customers of one showroom, each with exactly one qualifying bill in the
   period, so the report's own row order (last purchase newest first, then the
   customer key) is fully determined by the bill dates below. */
const FIXTURE_SQL = `
    CREATE SCHEMA core; CREATE SCHEMA crm; CREATE SCHEMA sales; CREATE SCHEMA payments;
    CREATE TABLE core.branches(id INTEGER PRIMARY KEY, code TEXT, name TEXT, is_active BOOLEAN, active_since DATE, sells BOOLEAN NOT NULL DEFAULT TRUE);
    -- Production shape: no WHERE, is_active exposed.
    CREATE VIEW core.v_active_branches AS SELECT b.id, b.code, b.name, b.is_active, b.active_since, TRUE AS sells FROM core.branches b;
    CREATE TABLE crm.customers(id BIGINT PRIMARY KEY, branch_id INTEGER, cust_id TEXT, unique_customer_id TEXT, name TEXT,
        created_date DATE, mobile TEXT, rso_emp_code INTEGER, rso_name TEXT, rso_name_raw TEXT,
        birthday DATE, anniversary DATE, corrected_birthday DATE, corrected_anniversary DATE,
        contact_restriction TEXT NOT NULL DEFAULT 'unknown', contact_restriction_reason TEXT, contact_restriction_source TEXT,
        contact_restriction_updated_at TIMESTAMPTZ, contact_restriction_updated_by_type TEXT,
        contact_restriction_updated_by_id INTEGER, contact_restriction_updated_by_name TEXT);
    CREATE TABLE sales.transactions(unique_bill_id TEXT, _branch_id INTEGER, invno TEXT, sale_date DATE, qty INTEGER,
        finalsalepricewithtax NUMERIC, _main_category TEXT, rso_name TEXT);
    CREATE VIEW sales.v_transactions AS SELECT t.*, split_part(t.unique_bill_id,'/',1)::int AS bill_fy_year FROM sales.transactions t;
    CREATE TABLE payments.collections(unique_bill_id TEXT, unique_customer_id TEXT, customer_id TEXT, invoice_date DATE);
    CREATE VIEW payments.v_collections AS SELECT c.*, split_part(c.unique_bill_id,'/',2)::int AS _branch_id,
        substr(c.unique_bill_id, length(split_part(c.unique_bill_id,'/',1)) + length(split_part(c.unique_bill_id,'/',2)) + 3) AS invoice_no,
        split_part(c.unique_bill_id,'/',1)::int AS bill_fy_year FROM payments.collections c;
    CREATE TABLE sales.branch_heal_queue(sale_date DATE NOT NULL, branch_code TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending');

    INSERT INTO core.branches VALUES (7, 'TEST', 'Export showroom', TRUE, '2020-01-01');
    INSERT INTO crm.customers (id, branch_id, cust_id, unique_customer_id, name)
    SELECT 1000 + n, 7, LPAD(n::text, 4, '0'), '7/' || LPAD(n::text, 4, '0'), 'Synthetic customer ' || n
      FROM generate_series(1, ${CUSTOMERS}) AS n;
    INSERT INTO sales.transactions (unique_bill_id, _branch_id, invno, sale_date, qty, finalsalepricewithtax)
    SELECT '2024/7/B' || LPAD(n::text, 4, '0'), 7, 'B' || LPAD(n::text, 4, '0'),
           DATE '2024-06-01' + ((n - 1) % 30), 1, 100 + n
      FROM generate_series(1, ${CUSTOMERS}) AS n;
    INSERT INTO payments.collections (unique_bill_id, unique_customer_id, customer_id, invoice_date)
    SELECT '2024/7/B' || LPAD(n::text, 4, '0'), '7/' || LPAD(n::text, 4, '0'), LPAD(n::text, 4, '0'),
           DATE '2024-06-01' + ((n - 1) % 30)
      FROM generate_series(1, ${CUSTOMERS}) AS n;
`;

test('GAP-07: the Customer MIS export reads bounded pages while the screen keeps the fixed page',
    { skip: disposable.skip, timeout: 120000 }, async () => {
        const db = disposable.pool;
        const originalQuery = pool.query;
        const originalConnect = pool.connect;
        const executed = [];
        await db.query(FIXTURE_SQL);
        try {
            resetLinkOverrideCache();
            pool.query = db.query.bind(db);
            pool.connect = async () => {
                const client = await db.connect();
                return {
                    query: (sql, params) => { executed.push(String(sql)); return client.query(sql, params); },
                    release: (error) => client.release(error),
                };
            };

            /* The helper contract the service and the browser both rely on. */
            assert.equal(EXPORT_PAGE_SIZE, 1000);
            assert.equal(exportPagination({ perPage: '9999' }).perPage, EXPORT_PAGE_SIZE, 'an export page is bounded, never unbounded');
            assert.equal(exportPagination({}).perPage, EXPORT_PAGE_SIZE);
            assert.deepEqual([exportRequested('1'), exportRequested('true'), exportRequested(true)], [true, true, true]);
            assert.deepEqual([exportRequested('0'), exportRequested('false'), exportRequested(undefined), exportRequested('')],
                [false, false, false, false], 'query text is read as text, never as truthiness');

            /* 1) The screen read is untouched: exactly one fixed page of rows. */
            const screen = await customerMis({ ...SCOPE });
            assert.equal(screen.total, CUSTOMERS);
            assert.equal(screen.rows.length, PAGINATION_PAGE_SIZE, 'the operational list contract stays the fixed PAGINATION_PAGE_SIZE');
            assert.equal(screen.perPage, PAGINATION_PAGE_SIZE);
            assert.equal(screen.pages, Math.ceil(CUSTOMERS / PAGINATION_PAGE_SIZE));           // 3
            assert.equal(screen.export, false);
            assert.equal(screen.page_scope, 'whole_report');
            assert.equal(screen.summary.eligible_bills, CUSTOMERS, 'the screen still gets the whole-report figures');
            assert.equal(screen.showrooms.length, 1);

            /* 2) One export request carries every customer. */
            executed.length = 0;
            const exported = await customerMis({ ...SCOPE, export: '1' });
            assert.equal(exported.rows.length, CUSTOMERS, 'the export page holds far more than one screen page');
            assert.ok(exported.rows.length > PAGINATION_PAGE_SIZE);
            assert.equal(exported.perPage, EXPORT_PAGE_SIZE);
            assert.equal(exported.pages, 1, 'fetchAllPages stops after ONE round trip, not 3 (or 3,334 on a real base)');
            assert.equal(exported.total, CUSTOMERS);
            assert.equal(exported.export, true);
            assert.equal(exported.page_scope, 'whole_report');
            assert.equal(executed.filter((sql) => sql.trim().startsWith('WITH')).length, 1,
                'still ONE data statement for the whole export page');
            assert.equal(exported.summary.eligible_bills, CUSTOMERS, 'the first export page carries the report-wide figures');
            assert.equal(exported.showrooms.length, 1);

            /* 3) A larger request is clamped by the server, not honoured. */
            const oversized = await customerMis({ ...SCOPE, export: '1', perPage: '250000' });
            assert.equal(oversized.perPage, EXPORT_PAGE_SIZE);
            assert.equal(oversized.rows.length, CUSTOMERS);

            /* 4) A later export page is rows only, and does not rebuild the
                  whole-report aggregates six ways. */
            const firstSmall = await customerMis({ ...SCOPE, export: '1', perPage: String(SMALL_EXPORT_PAGE) });
            assert.equal(firstSmall.perPage, SMALL_EXPORT_PAGE);
            assert.equal(firstSmall.rows.length, SMALL_EXPORT_PAGE);
            assert.equal(firstSmall.pages, 2);
            assert.equal(firstSmall.page_scope, 'whole_report');

            executed.length = 0;
            const secondSmall = await customerMis({ ...SCOPE, export: '1', perPage: String(SMALL_EXPORT_PAGE), page: '2' });
            assert.equal(secondSmall.page, 2);
            assert.equal(secondSmall.rows.length, CUSTOMERS - SMALL_EXPORT_PAGE);
            assert.equal(secondSmall.total, CUSTOMERS, 'the total still comes with every page, so the loop can check it');
            assert.equal(secondSmall.page_scope, 'rows_only');
            assert.equal(secondSmall.summary, null, 'a later page carries no summary — never an empty object reading as zeros');
            assert.equal(secondSmall.showrooms, null);
            const laterStatement = executed.find((sql) => sql.trim().startsWith('WITH'));
            assert.ok(laterStatement, 'the later page ran its data statement');
            for (const [what, fragment] of [
                ['the showroom roster', 'showroom_rows'],
                ['the reconciliation summary', 'summary_row'],
                ['the no-purchase split', "inactivity_bucket='never_purchased'"],
                ['the available-history dates', 'MIN(active_since)'],
            ]) {
                assert.equal(laterStatement.includes(fragment), false, `a later export page must not rebuild ${what}`);
            }
            /* The aliases stay, bound to NULL, so the response shape never changes. */
            for (const alias of ['AS summary', 'AS no_purchase', 'AS history', 'AS showrooms']) {
                assert.ok(laterStatement.includes(`NULL::jsonb ${alias}`), `${alias} is explicitly null, not omitted`);
            }

            /* 5) Nothing is lost or repeated across the page boundary, and the
                  export order is the screen order. */
            const keys = (report) => report.rows.map((row) => row.unique_customer_id);
            const looped = [...keys(firstSmall), ...keys(secondSmall)];
            assert.deepEqual(looped, keys(exported), 'a looped export rebuilds exactly the one-page export, in order');
            assert.equal(new Set(looped).size, CUSTOMERS, 'no customer is repeated across pages');
            assert.deepEqual(keys(exported).slice(0, PAGINATION_PAGE_SIZE), keys(screen),
                'the export starts with the very rows the screen shows');
        } finally {
            pool.query = originalQuery;
            pool.connect = originalConnect;
            resetLinkOverrideCache();
            await db.query('DROP SCHEMA IF EXISTS payments CASCADE; DROP SCHEMA IF EXISTS sales CASCADE;'
                + ' DROP SCHEMA IF EXISTS crm CASCADE; DROP SCHEMA IF EXISTS core CASCADE;');
        }
    });
