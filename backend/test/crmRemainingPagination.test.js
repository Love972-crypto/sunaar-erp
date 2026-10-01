import test, { after } from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import { getDataFill, getReturns } from '../src/controllers/crm.controller.js';
import { scoringActuals } from '../src/services/crmDataFill.service.js';
import { conversionFunnel, dashboardOverview, nonConversionList, REGISTRATION_BASIS } from '../src/services/crmInsights.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const RANGE = { from: '2026-07-01', to: '2026-07-22' };
const ADMIN = { role: 'super_admin', branch_ids: [] };

const responseHarness = () => {
    const state = { status: 200, body: null };
    const res = {
        status(code) {
            state.status = code;
            return res;
        },
        json(body) {
            state.body = body;
            return body;
        },
    };
    return { res, state };
};

const withQueries = async (query, work) => {
    const original = pool.query;
    pool.query = query;
    try { return await work(); } finally { pool.query = original; }
};

/** Highest $n placeholder a statement names (0 when it names none). */
const placeholderCount = (sql) => Math.max(0, ...[...sql.matchAll(/\$(\d+)/g)].map((match) => Number(match[1])));

const pick = (row, fields) => Object.fromEntries(fields.map((field) => [field, row[field]]));

test('CRM full-bill returns fixes omitted, 10, 50, and 200 requests at the fixed PAGINATION_PAGE_SIZE without changing top-returner analytics', async () => {
    const originalQuery = pool.query;
    const calls = [];

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });

            if (/AS bills_with_return/i.test(sql)) {
                return {
                    rows: [{
                        bills_with_return: 140,
                        bills_fully_returned: 123,
                        bills_partial_return: 17,
                        return_value: '5000.00',
                        gross_value: '10000.00',
                        net_value: '5000.00',
                        returners: 90,
                        full_returners: 80,
                    }],
                };
            }
            if (/HAVING COUNT\(\*\) FILTER \(WHERE b\.has_return\) > 0/i.test(sql)) {
                assert.match(sql, /LIMIT 50/i);
                return { rows: [{ unique_customer_id: '25/2215' }] };
            }
            if (/MAX\(b\.sales_return_value\)/i.test(sql)) {
                return { rows: [{ total: 123, largest_return: 999 }] };
            }
            if (/AS net_amt/i.test(sql) && /LIMIT \$\d+ OFFSET \$\d+/i.test(sql)) {
                return { rows: [{ unique_bill_id: '25/INV-1', return_amt: 999 }] };
            }

            throw new Error(`Unexpected SQL in CRM returns pagination test: ${sql}`);
        };

        for (const expected of [
            { page: 1, perPage: undefined, offset: 0 },
            { page: 2, perPage: 10, offset: 1 * PAGINATION_PAGE_SIZE },
            { page: 3, perPage: 50, offset: 2 * PAGINATION_PAGE_SIZE },
            { page: 4, perPage: 200, offset: 3 * PAGINATION_PAGE_SIZE },
        ]) {
            calls.length = 0;
            const query = { ...RANGE, page: String(expected.page) };
            if (expected.perPage !== undefined) query.perPage = String(expected.perPage);
            const { res, state } = responseHarness();

            await getReturns({ user: ADMIN, query }, res);

            assert.equal(state.status, 200);
            assert.deepEqual(state.body.full_bill_pagination, {
                page: expected.page,
                perPage: PAGINATION_PAGE_SIZE,
                total: 123,
                pages: Math.ceil(123 / PAGINATION_PAGE_SIZE),
                largest_return: 999,
            });
            assert.equal(state.body.full_bill_returns[0]?.unique_bill_id, '25/INV-1');
            assert.equal(state.body.top_returners[0]?.unique_customer_id, '25/2215');

            const countCall = calls.find(({ sql }) => /MAX\(b\.sales_return_value\)/i.test(sql));
            const dataCall = calls.find(({ sql }) => /AS net_amt/i.test(sql) && /LIMIT \$\d+ OFFSET \$\d+/i.test(sql));
            assert.deepEqual(countCall.params, [RANGE.from, RANGE.to]);
            assert.deepEqual(dataCall.params, [RANGE.from, RANGE.to, PAGINATION_PAGE_SIZE, expected.offset]);
        }

        /* W2-04: returners come from the linked customer key; money stays NUMERIC text. */
        const { res, state } = responseHarness();
        await getReturns({ user: ADMIN, query: { ...RANGE } }, res);
        assert.deepEqual(pick(state.body.kpis, ['return_value', 'gross_value', 'net_value', 'return_pct', 'returners']), {
            return_value: '5000.00', gross_value: '10000.00', net_value: '5000.00', return_pct: 50, returners: 90,
        });
        const kpiCall = calls.find(({ sql }) => /AS bills_with_return/i.test(sql));
        const topCall = calls.find(({ sql }) => /HAVING COUNT\(\*\) FILTER/i.test(sql));
        assert.match(kpiCall.sql, /COUNT\(DISTINCT b\.linked_unique_customer_id\) FILTER \(WHERE b\.has_return\)::int\s+AS returners/);
        assert.match(topCall.sql, /b\.linked_unique_customer_id\s+AS unique_customer_id/);
        assert.match(topCall.sql, /AND b\.linked_unique_customer_id IS NOT NULL/);
        assert.match(topCall.sql, /GROUP BY b\.linked_unique_customer_id/);
        for (const { sql } of calls) {
            assert.doesNotMatch(sql, /::float/, 'money never leaves PostgreSQL as float');
            assert.doesNotMatch(sql, /\bb\.unique_customer_id\b/, 'bills attach to customers only through the linked key');
        }
    } finally {
        pool.query = originalQuery;
    }
});

test('CRM Data Fill paginates showroom and RSO groups independently at the fixed PAGINATION_PAGE_SIZE and removes the old RSO cap', async () => {
    const originalQuery = pool.query;
    const calls = [];

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });

            if (/COUNT\(DISTINCT b\.id\)::int AS total/i.test(sql)) {
                return { rows: [{ total: 123 }] };
            }
            if (/SELECT b\.id AS branch_id/i.test(sql)) {
                assert.doesNotMatch(sql, /LIMIT 500/i);
                return { rows: [{ branch_id: 1, showroom_code: 'BR1', showroom_name: 'Branch One', total: 80 }] };
            }
            if (/FROM \(\s*SELECT c\.rso_emp_code, b\.code/i.test(sql)) {
                return { rows: [{ total: 234 }] };
            }
            if (/SELECT c\.rso_emp_code, MAX\(c\.rso_name\)/i.test(sql)) {
                assert.doesNotMatch(sql, /LIMIT 500/i);
                return { rows: [{ rso_emp_code: 101, rso_name: 'RSO One', showroom_code: 'BR1', total: 40 }] };
            }
            if (/COUNT\(\*\)::int AS n/i.test(sql)) {
                return { rows: [{ n: 0 }] };
            }
            if (/SELECT COUNT\(\*\)::int AS total,/i.test(sql)) {
                return { rows: [{ total: 500 }] };
            }

            throw new Error(`Unexpected SQL in CRM Data Fill pagination test: ${sql}`);
        };

        for (const expected of [
            { showroomPage: 1, rsoPage: 4, perPage: undefined, showroomOffset: 0, rsoOffset: 3 * PAGINATION_PAGE_SIZE },
            { showroomPage: 2, rsoPage: 3, perPage: 10, showroomOffset: 1 * PAGINATION_PAGE_SIZE, rsoOffset: 2 * PAGINATION_PAGE_SIZE },
            { showroomPage: 3, rsoPage: 2, perPage: 50, showroomOffset: 2 * PAGINATION_PAGE_SIZE, rsoOffset: 1 * PAGINATION_PAGE_SIZE },
            { showroomPage: 4, rsoPage: 1, perPage: 200, showroomOffset: 3 * PAGINATION_PAGE_SIZE, rsoOffset: 0 },
        ]) {
            calls.length = 0;
            const query = {
                ...RANGE,
                showroomPage: String(expected.showroomPage),
                rsoPage: String(expected.rsoPage),
            };
            if (expected.perPage !== undefined) {
                query.showroomPerPage = String(expected.perPage);
                query.rsoPerPage = String(expected.perPage);
            }
            const { res, state } = responseHarness();

            await getDataFill({ user: ADMIN, query }, res);

            assert.equal(state.status, 200);
            assert.deepEqual(state.body.byShowroomPagination, {
                page: expected.showroomPage,
                perPage: PAGINATION_PAGE_SIZE,
                total: 123,
                pages: Math.ceil(123 / PAGINATION_PAGE_SIZE),
            });
            assert.deepEqual(state.body.byRsoPagination, {
                page: expected.rsoPage,
                perPage: PAGINATION_PAGE_SIZE,
                total: 234,
                pages: Math.ceil(234 / PAGINATION_PAGE_SIZE),
            });

            const showroomCall = calls.find(({ sql }) => /SELECT b\.id AS branch_id/i.test(sql));
            const rsoCall = calls.find(({ sql }) => /SELECT c\.rso_emp_code, MAX\(c\.rso_name\)/i.test(sql));
            assert.match(showroomCall.sql, /LIMIT \$\d+ OFFSET \$\d+/i);
            assert.match(rsoCall.sql, /LIMIT \$\d+ OFFSET \$\d+/i);
            assert.deepEqual(showroomCall.params, [RANGE.from, RANGE.to, PAGINATION_PAGE_SIZE, expected.showroomOffset]);
            assert.deepEqual(rsoCall.params, [RANGE.from, RANGE.to, PAGINATION_PAGE_SIZE, expected.rsoOffset]);
        }
    } finally {
        pool.query = originalQuery;
    }
});

test('CRM scoring data-fill returns every showroom and cross-showroom RSO aggregate without pagination', async () => {
    const originalQuery = pool.query;
    const calls = [];
    const completeCounts = {
        total: 5,
        f_mobile: 5,      a_mobile: 5,
        f_email: 5,       a_email: 5,
        f_address: 5,     a_address: 5,
        f_birthday: 5,    a_birthday: 5,
        f_anniversary: 2, a_anniversary: 2,
    };
    const showroomRows = Array.from({ length: 20 }, (_, index) => ({
        branch_id: index + 1,
        showroom_code: `BR${index + 1}`,
        showroom_name: `Branch ${index + 1}`,
        ...completeCounts,
    }));
    const rsoRows = Array.from({ length: 20 }, (_, index) => ({
        rso_emp_code: index + 101,
        rso_name: `RSO ${index + 1}`,
        ...completeCounts,
    }));

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/SELECT b\.id AS branch_id/i.test(sql)) return { rows: showroomRows };
            if (/SELECT c\.rso_emp_code, MAX\(c\.rso_name\)/i.test(sql)) return { rows: rsoRows };
            throw new Error(`Unexpected SQL in CRM scoring data-fill test: ${sql}`);
        };

        const data = await scoringActuals({ user: ADMIN, ...RANGE });

        assert.equal(data.byShowroom.length, 20);
        assert.equal(data.byRso.length, 20);
        assert.equal(data.byShowroom[19].fill_pct, 100);
        assert.equal(data.byRso[19].fill_pct, 100);

        const showroomCall = calls.find(({ sql }) => /SELECT b\.id AS branch_id/i.test(sql));
        const rsoCall = calls.find(({ sql }) => /SELECT c\.rso_emp_code, MAX\(c\.rso_name\)/i.test(sql));
        assert.doesNotMatch(showroomCall.sql, /\bLIMIT\b|\bOFFSET\b/i);
        assert.doesNotMatch(rsoCall.sql, /\bLIMIT\b|\bOFFSET\b/i);
        assert.match(rsoCall.sql, /GROUP BY c\.rso_emp_code\s+ORDER BY c\.rso_emp_code/i);
        assert.doesNotMatch(rsoCall.sql, /GROUP BY c\.rso_emp_code,\s*b\.code/i);
        assert.deepEqual(showroomCall.params, [RANGE.from, RANGE.to]);
        assert.deepEqual(rsoCall.params, [RANGE.from, RANGE.to]);
    } finally {
        pool.query = originalQuery;
    }
});

/* ─── CRM dashboard (W5-09): roster grid, missing ≠ zero, parameter binding ─── */

const GRID_SQL = /FROM core\.v_active_branches r\b/;

const dashboardStub = ({ kpiRows, gridRows, rsoRows = [] }) => {
    const calls = [];
    const query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (GRID_SQL.test(sql)) return { rows: gridRows };
        if (/AS bills_fully_returned/.test(sql)) return { rows: kpiRows };
        /* PREMISE CHANGED (owner decision 20-Sep-2026, batch 14): the RSO board
           lists EVERY salesperson with a true roll-up underneath, so the
           statement that used to end in LIMIT 10 is now one GROUPING SETS read
           over the rso_bills CTE. It is routed on that CTE instead. */
        if (/FROM rso_bills/.test(sql)) return { rows: rsoRows };
        throw new Error(`Unexpected SQL in CRM dashboard test: ${sql}`);
    };
    return { calls, query };
};

const NULL_GRID_FIELDS = ['walked_in', 'converted', 'kitty_count', 'non_conversion', 'conversion_pct', 'bills',
    'gross_value', 'net_value', 'return_value', 'return_pct', 'bills_with_return'];

test('CRM dashboard: a manager-scoped statement binds exactly 3 params and an empty roster showroom keeps null metrics', async () => {
    const manager = { role: 'manager', branch_ids: [1, 18] };
    const stub = dashboardStub({
        kpiRows: [{
            walked_in: 0, converted: 0, bill_and_kitty: 0, bill_only: 0, kitty_only: 0, bills: 0,
            gross_purchase_value: null, return_value: null, net_purchase_value: null,
            bills_with_return: 0, bills_fully_returned: 0,
        }],
        gridRows: [
            { branch_id: 1, code: 'BR1', name: 'Observed showroom', active_since: '2020-04-01', on_roster: true,
                walked_in: 4, converted: 3, kitty_count: 1, bills: 2, gross_value: '1000.00', net_value: '900.00',
                return_value: '100.00', bills_with_return: 1, coverage_state: 'observed_source' },
            { branch_id: 18, code: 'NEW', name: 'Newly opened showroom', active_since: '2026-06-15', on_roster: true,
                walked_in: null, converted: null, kitty_count: null, bills: null, gross_value: null, net_value: null,
                return_value: null, bills_with_return: null, coverage_state: 'no_observed_source' },
        ],
        /* roll_level 0 is one salesperson; roll_level 1 is the roll-up of
           every non-ADMIN row, which is where the board's own total comes
           from (never the sum of the listed rows: customers is DISTINCT). */
        rsoRows: [
            { roll_level: 0, is_admin: false, rso_name: 'Synthetic RSO', rso_emp_code: '90001', rso_count: 1,
                bills: 2, customers: 1, net_value: '900.00', return_value: '100.00', bills_with_return: 1 },
            { roll_level: 1, is_admin: false, rso_name: null, rso_emp_code: null, rso_count: 1,
                bills: 2, customers: 1, net_value: '900.00', return_value: '100.00', bills_with_return: 1 },
        ],
    });

    const data = await withQueries(stub.query, () => dashboardOverview({ user: manager, ...RANGE }));

    assert.equal(stub.calls.length, 3);
    for (const { sql, params } of stub.calls) {
        assert.equal(params.length, 3, 'one copy of the scope ids, shared as $3');
        assert.deepEqual(params, [RANGE.from, RANGE.to, [1, 18]]);
        assert.equal(placeholderCount(sql), params.length, 'every bound value has a placeholder and vice versa');
        assert.doesNotMatch(sql, /::float/, 'money never leaves PostgreSQL as float');
        assert.doesNotMatch(sql, /\bb\.unique_customer_id\b/, 'bills attach to customers only through the linked key');
    }

    const grid = stub.calls.find(({ sql }) => GRID_SQL.test(sql));
    /* SQL contract — ROSTER read: the active roster in scope, stated in the query itself. */
    assert.match(grid.sql, /FROM core\.v_active_branches r\s+WHERE r\.is_active = TRUE\s+AND r\.id = ANY\(\$3::int\[\]\)/);
    assert.match(grid.sql, /FROM grid g\s+LEFT JOIN cust_per_branch c\s+ON c\.branch_id IS NOT DISTINCT FROM g\.branch_id\s+LEFT JOIN bills_per_branch p ON p\.branch_id IS NOT DISTINCT FROM g\.branch_id/);
    assert.doesNotMatch(grid.sql, /FULL OUTER JOIN/);
    assert.doesNotMatch(grid.sql, /COALESCE\([^()]*,\s*0\)/, 'no zero-filling of missing figures');
    assert.doesNotMatch(grid.sql, /(?:FROM|JOIN)\s+branches\b/, 'no unqualified branch table');
    /* HISTORICAL label join for off-roster facts: schema-qualified, deliberately unfiltered. */
    assert.match(grid.sql, /HISTORICAL[^\n]*\n(?:[^\n]*\n){0,4}\s*LEFT JOIN core\.branches h ON h\.id = o\.branch_id/);
    assert.match(grid.sql, /AS coverage_state/);
    assert.match(grid.sql, /SELECT DISTINCT b\.linked_unique_customer_id AS unique_customer_id/);
    assert.match(grid.sql, /c\.branch_id = ANY\(\$3::int\[\]\)/);
    assert.match(grid.sql, /b\._branch_id = ANY\(\$3::int\[\]\)/);

    const kpi = stub.calls.find(({ sql }) => /AS bills_fully_returned/.test(sql));
    assert.match(kpi.sql, /b\._branch_id = ANY\(\$3::int\[\]\)/, 'KPI bills follow the same showroom scope');
    const rso = stub.calls.find(({ sql }) => /FROM rso_bills/.test(sql));
    /* The CTE projects the linked key; the aggregate counts it DISTINCT, so a
       shopper billed by several salespeople counts once in the roll-up. */
    assert.match(rso.sql, /b\.linked_unique_customer_id,/);
    assert.match(rso.sql, /COUNT\(DISTINCT linked_unique_customer_id\)::int\s+AS customers/);
    assert.doesNotMatch(rso.sql, /\bLIMIT\b/, 'every salesperson who billed in the window is listed');

    assert.deepEqual(data.branches.map((row) => row.branch_id), [1, 18]);
    const [observed, empty] = data.branches;
    assert.deepEqual(pick(observed, ['walked_in', 'converted', 'non_conversion', 'conversion_pct', 'bills', 'gross_value', 'net_value', 'return_value', 'return_pct', 'coverage_state']), {
        walked_in: 4, converted: 3, non_conversion: 1, conversion_pct: 75, bills: 2,
        gross_value: '1000.00', net_value: '900.00', return_value: '100.00', return_pct: 10, coverage_state: 'observed_source',
    });
    assert.equal(empty.code, 'NEW');
    assert.equal(empty.coverage_state, 'no_observed_source');
    for (const field of NULL_GRID_FIELDS) assert.equal(empty[field], null, `${field} stays null for a roster showroom without data`);

    /* A zero base gives no percentage; unknown money stays null. */
    assert.equal(data.kpis.walked_in, 0);
    assert.equal(data.kpis.conversion_pct, null);
    assert.equal(data.kpis.non_conversion, 0);
    assert.equal(data.kpis.gross_purchase_value, null);
    assert.equal(data.kpis.net_purchase_value, null);
    assert.equal(data.kpis.return_value, null);
    assert.equal(data.kpis.return_pct, null);
    assert.deepEqual(data.rsos[0], { rso_name: 'Synthetic RSO', rso_emp_code: '90001', bills: 2, customers: 1,
        net_value: '900.00', return_value: '100.00', bills_with_return: 1 });
    assert.equal(data.rsos.length, 1, 'the roll-up row is never listed as a salesperson');
    assert.deepEqual(data.rso_totals, { rsos: 1, bills: 2, customers: 1,
        net_value: '900.00', return_value: '100.00', bills_with_return: 1 });
    /* Missing is not zero: ADMIN billed nothing in this window, so the counter
       line is null rather than a row of zeros. */
    assert.equal(data.rso_admin_counter, null);
    /* U261 (OQ-03): the response names what its registration figures rest on. */
    assert.equal(REGISTRATION_BASIS, 'crm_customer_created_date');
    assert.equal(data.basis, 'crm_customer_created_date');
});

test('CRM dashboard: admin and a role without showrooms bind only the date range; the roster read still filters is_active', async () => {
    for (const [user, fragment] of [[ADMIN, null], [{ role: 'manager', branch_ids: [] }, /AND 1=0/]]) {
        const stub = dashboardStub({ kpiRows: [], gridRows: [] });
        const data = await withQueries(stub.query, () => dashboardOverview({ user, ...RANGE }));
        assert.equal(stub.calls.length, 3);
        for (const { sql, params } of stub.calls) {
            assert.deepEqual(params, [RANGE.from, RANGE.to]);
            assert.equal(placeholderCount(sql), 2);
            if (fragment) assert.match(sql, fragment);
        }
        const grid = stub.calls.find(({ sql }) => GRID_SQL.test(sql));
        assert.match(grid.sql, /FROM core\.v_active_branches r\s+WHERE r\.is_active = TRUE\b/);

        /* No KPI row at all: every tile is unknown, none is 0. */
        for (const [field, value] of Object.entries(data.kpis)) assert.equal(value, null, `kpis.${field}`);
        assert.deepEqual(data.branches, []);
        assert.equal(data.basis, 'crm_customer_created_date', 'the basis is stated even when nothing was observed');
    }
});

test('non-conversion and the conversion funnel attribute bills only through the linked customer key and bind one scope copy', async () => {
    const manager = { role: 'manager', branch_ids: [1, 18] };
    const calls = [];
    const query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (/AS bucket/.test(sql)) return { rows: [{ bucket: 'never', n: 2 }] };
        if (/AS walkin_month/.test(sql)) {
            return { rows: [{ walkin_month: '2026-07', walked_in: 3, ever_converted: 1, bill_converted: 1, kitty_only: 0,
                conv_7d: 1, conv_30d: 1, conv_90d: 1, conv_365d: 1 }] };
        }
        if (/SELECT COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 0 }] };
        if (/LIMIT \$\d+ OFFSET \$\d+/.test(sql)) return { rows: [] };
        throw new Error(`Unexpected SQL in CRM linked-identity test: ${sql}`);
    };

    const funnel = await withQueries(query, () => conversionFunnel({ user: manager, ...RANGE }));
    const cold = await withQueries(query, () => nonConversionList({ user: manager, ...RANGE }));

    assert.equal(funnel.cohort[0].pct_ever, 33.3);
    assert.equal(cold.total, 0);
    /* U261 (OQ-03): both responses name the customer-ID creation-date basis. */
    assert.equal(funnel.basis, 'crm_customer_created_date');
    assert.equal(cold.basis, 'crm_customer_created_date');
    assert.equal(calls.length, 4);
    for (const { sql } of calls) {
        assert.match(sql, /b\.linked_unique_customer_id/);
        assert.doesNotMatch(sql, /\bb\.unique_customer_id\b/);
    }
    for (const { sql, params } of calls.filter((call) => !/LIMIT \$\d+ OFFSET/.test(call.sql))) {
        assert.deepEqual(params, [RANGE.from, RANGE.to, [1, 18]]);
        assert.equal(placeholderCount(sql), 3);
    }
});

/* ─── PostgreSQL: the grid SQL against a real planner ───────────────────────
   Runs only with CRM_DASHBOARD_TEST_URL naming a newly created EMPTY loopback
   database (sunaar_crm_dashboard_test_*). It creates minimal synthetic stand-ins
   for the three sources the dashboard reads, with core.v_active_branches shaped
   like production (NO is_active filter), and drops them afterwards. */

const dashboardDb = await requireDisposableUrl('CRM_DASHBOARD_TEST_URL', /^sunaar_crm_dashboard_test_[a-z0-9_]+$/);
after(() => dashboardDb.close());

const DASHBOARD_FIXTURE_SQL = `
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
        (1, 'BR1',  'Observed showroom',          TRUE,  '2020-04-01'),
        (2, 'NEW',  'No-data showroom',           TRUE,  '2026-06-15'),
        (3, 'OLD',  'Closed showroom with bills', FALSE, '2019-04-01'),
        (4, 'GONE', 'Closed showroom, no data',   FALSE, '2019-04-01'),
        (5, 'OUT',  'Showroom outside scope',     TRUE,  '2020-04-01'),
        (6, 'LATE', 'Opens after the window',     TRUE,  '2026-08-15'),
        (7, 'REG',  'Registered, not trading',    TRUE,  NULL);
    INSERT INTO crm.v_customers (unique_customer_id, branch_id, kitty, created_date) VALUES
        ('1/0001', 1,    FALSE, '2026-07-02'),
        ('1/0002', 1,    TRUE,  '2026-07-03'),
        ('1/0003', 1,    NULL,  '2026-07-04'),
        ('1/0009', 1,    FALSE, '2026-06-01'),
        ('5/0001', 5,    FALSE, '2026-07-05'),
        ('0/0001', NULL, FALSE, '2026-07-06');
    INSERT INTO payments.v_bill_net
        (unique_bill_id, _branch_id, bill_first_date, unique_customer_id, linked_unique_customer_id,
         gross_invoice_amt, sales_return_value, has_return, rso_name, rso_emp_code) VALUES
        ('2026/1/1', 1, '2026-07-05', '1/0001', '1/0001', 1000.00, 100.00, TRUE,  'Synthetic RSO', '90001'),
        ('2026/1/2', 1, '2026-07-06', '1/0003', NULL,      500.00,   0.00, FALSE, 'Synthetic RSO', '90001'),
        ('2026/3/1', 3, '2026-07-07', NULL,     NULL,      300.00,   0.00, FALSE, NULL,            NULL),
        ('2026/5/1', 5, '2026-07-08', '5/0001', NULL,      700.00,   0.00, FALSE, 'Other RSO',     '90002'),
        ('2026/1/0', 1, '2026-06-20', '1/0009', '1/0009',  200.00,   0.00, FALSE, 'Synthetic RSO', '90001');
`;

const GRID_FIELDS = ['branch_id', 'code', 'on_roster', 'coverage_state', 'walked_in', 'converted', 'kitty_count',
    'conversion_pct', 'bills', 'gross_value', 'net_value', 'return_value', 'return_pct'];
const noData = (branch_id, code, coverage_state) => ({
    branch_id, code, on_roster: true, coverage_state, walked_in: null, converted: null, kitty_count: null,
    conversion_pct: null, bills: null, gross_value: null, net_value: null, return_value: null, return_pct: null,
});

test('PostgreSQL: every active roster showroom appears with null metrics where nothing was observed; a manager statement binds 3 values', { skip: dashboardDb.skip }, async () => {
    const db = dashboardDb.pool;
    await db.query(DASHBOARD_FIXTURE_SQL);
    try {
        const run = async (user) => {
            const calls = [];
            const data = await withQueries(async (sql, params) => {
                calls.push({ sql, params });
                return db.query(sql, params);
            }, () => dashboardOverview({ user, ...RANGE }));
            return { data, calls };
        };

        /* Manager of 1, 2, 3 (closed), 4 (closed, no data), 6 and 7 — not 5. */
        const manager = await run({ role: 'manager', branch_ids: [1, 2, 3, 4, 6, 7] });
        for (const { sql, params } of manager.calls) {
            assert.equal(params.length, 3);
            assert.equal(placeholderCount(sql), 3);
        }
        assert.deepEqual(manager.data.branches.map((row) => pick(row, GRID_FIELDS)), [
            { branch_id: 1, code: 'BR1', on_roster: true, coverage_state: 'observed_source', walked_in: 3, converted: 2, kitty_count: 1,
                conversion_pct: 66.7, bills: 2, gross_value: '1500.00', net_value: '1400.00', return_value: '100.00', return_pct: 6.7 },
            { branch_id: 3, code: 'OLD', on_roster: false, coverage_state: 'inactive_showroom', walked_in: null, converted: null, kitty_count: null,
                conversion_pct: null, bills: 1, gross_value: '300.00', net_value: '300.00', return_value: '0.00', return_pct: 0 },
            noData(6, 'LATE', 'not_yet_trading'),
            noData(2, 'NEW', 'no_observed_source'),
            noData(7, 'REG', 'registered_not_trading'),
        ]);
        assert.deepEqual(pick(manager.data.kpis, ['walked_in', 'converted', 'bill_only', 'kitty_only', 'bill_and_kitty', 'non_conversion',
            'conversion_pct', 'bills', 'gross_purchase_value', 'return_value', 'net_purchase_value', 'return_pct']), {
            walked_in: 3, converted: 2, bill_only: 1, kitty_only: 1, bill_and_kitty: 0, non_conversion: 1,
            conversion_pct: 66.7, bills: 3, gross_purchase_value: '1800.00', return_value: '100.00', net_purchase_value: '1700.00', return_pct: 5.6,
        });
        assert.deepEqual(manager.data.rsos.map((row) => pick(row, ['rso_name', 'bills', 'customers', 'net_value'])), [
            { rso_name: 'Synthetic RSO', bills: 2, customers: 1, net_value: '1400.00' },
            { rso_name: '(UNASSIGNED)', bills: 1, customers: 0, net_value: '300.00' },
        ]);

        /* Admin: the whole roster, plus the unassigned-customer row, and only 2 values bound. */
        const admin = await run(ADMIN);
        for (const { sql, params } of admin.calls) {
            assert.equal(params.length, 2);
            assert.equal(placeholderCount(sql), 2);
        }
        assert.deepEqual(admin.data.branches.map((row) => [row.branch_id, row.coverage_state]), [
            [1, 'observed_source'], [5, 'observed_source'], [3, 'inactive_showroom'],
            [6, 'not_yet_trading'], [2, 'no_observed_source'], [7, 'registered_not_trading'], [null, 'unassigned_showroom'],
        ]);
        const unassigned = admin.data.branches.at(-1);
        assert.deepEqual(pick(unassigned, ['code', 'walked_in', 'bills', 'net_value']), { code: null, walked_in: 1, bills: null, net_value: null });
        assert.equal(admin.data.kpis.walked_in, 5);
        assert.equal(admin.data.kpis.bills, 4);

        /* A window with no customers and no bills: counts are observed zeros, money and percentages unknown. */
        const quiet = await withQueries((sql, params) => db.query(sql, params),
            () => dashboardOverview({ user: ADMIN, from: '2025-01-01', to: '2025-01-02' }));
        assert.deepEqual(pick(quiet.kpis, ['walked_in', 'conversion_pct', 'bills', 'gross_purchase_value', 'net_purchase_value', 'return_pct']), {
            walked_in: 0, conversion_pct: null, bills: 0, gross_purchase_value: null, net_purchase_value: null, return_pct: null,
        });
        assert.equal(quiet.branches.length, 5, 'every active showroom is listed even when nothing was observed');
        assert.ok(quiet.branches.every((row) => row.walked_in === null && row.net_value === null));
    } finally {
        await db.query('DROP SCHEMA IF EXISTS payments CASCADE; DROP SCHEMA IF EXISTS crm CASCADE; DROP SCHEMA IF EXISTS core CASCADE;');
    }
});
