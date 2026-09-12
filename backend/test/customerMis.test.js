import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { customerMis, coverageFromRows, parseMisFilters, misFilterParams, customerMisViewExport } from '../src/services/customerMis.service.js';
import { getCustomerMis } from '../src/controllers/customerMis.controller.js';

const CEO = { role: 'super_admin' };
const NOW = new Date('2026-09-11T08:00:00Z');
const PERIOD = { from: '2026-09-01', to: '2026-09-11', now: NOW };
const FACTS = {
    summary: { total: 31, gross_sales: 150, return_value: 20, net_sales: 130, bill_count: 2, buyer_count: 1 },
    registration_segments: [], buyer_segments: [], customers: [],
    pagination: { total: 31, pages: 3, page: 2 }, history_from: '2022-01-01', rso_options: [],
};
const COVERED = {
    id: 7, code: 'CHK', name: 'Chowk', active_since: '2026-01-01', expected_days: 11,
    crm_days: 11, payments_days: 11, sales_days: 11, kitty_state: 'covered',
};

test.after(async () => { await pool.end(); });

test('MIS denies every role except CEO before querying, including absent users', async () => {
    const original = pool.query;
    let queries = 0;
    try {
        pool.query = async () => { queries += 1; throw new Error('must not query'); };
        for (const role of [undefined, 'admin', 'manager', 'branch_manager', 'floor_manager', 'user', 'inventory', 'vendor']) {
            await assert.rejects(customerMis({ user: role ? { role } : undefined, ...PERIOD }),
                (error) => error.status === 403);
        }
        assert.equal(queries, 0);
    } finally { pool.query = original; }
});

test('MIS validates real dates, future/reversed ranges, integer filters and allowlisted segments', () => {
    assert.deepEqual(parseMisFilters({ now: NOW }), {
        from: '2026-04-01', to: '2026-09-11', today: '2026-09-11',
        branchId: null, branchIds: null, rso: null, search: null, segment: '', page: 1,
        customerId: null, customerName: null, mobile: null, billNo: null, kittyAccountNo: null,
        coverage: null,
    });
    assert.equal(parseMisFilters({ now: new Date('2026-03-31T17:00:00Z') }).from, '2025-04-01');
    assert.equal(parseMisFilters({ now: new Date('2026-03-31T20:00:00Z') }).from, '2026-04-01');
    assert.equal(parseMisFilters({ from: '2024-02-29', ...{ to: '2024-03-01', now: NOW } }).from, '2024-02-29');
    for (const bad of [
        { from: '2026-02-29' }, { from: '2026-04-31' }, { from: '2026-9-01' },
        { from: '2026-09-12' }, { to: '2026-09-12' }, { page: 1.5 },
        { branchId: 0 }, { branchId: '1 OR TRUE' }, { page: '2147483648' },
        { rso: 'RSO One' }, { segment: 'made_up' },
        { branchIds: '7,,8' }, { branchIds: '7,0' }, { branchIds: '7,1 OR TRUE' },
    ]) {
        assert.throws(() => parseMisFilters({ ...PERIOD, ...bad }), (error) => error.status === 400);
    }
    assert.deepEqual(parseMisFilters({ ...PERIOD, branchIds: '7,8,7' }).branchIds, [7, 8]);
    assert.deepEqual(parseMisFilters({ ...PERIOD, branchId: 7 }).branchIds, [7]);
    assert.deepEqual(parseMisFilters({ ...PERIOD, branchId: 7, branchIds: '8,9' }).branchIds, [8, 9]);
    assert.equal(parseMisFilters({ ...PERIOD, branchId: 7, branchIds: '' }).branchIds, null);
});

test('MIS search is literal and filters are parameterized once for every result section', async () => {
    const original = pool.query;
    const calls = [];
    try {
        pool.query = async (sql, params) => {
            calls.push({ sql, params });
            return { rows: sql.includes('shared filtered facts') ? [FACTS] : [COVERED] };
        };
        const result = await customerMis({
            user: CEO, ...PERIOD, branchId: '7', rso: 'unassigned',
            q: "A_%' OR TRUE --", segment: 'no_purchase', page: '2', perPage: 1000,
        });
        assert.equal(calls.length, 2);
        const facts = calls.find(({ sql }) => sql.includes('shared filtered facts'));
        assert.deepEqual(facts.params, ['2026-09-01', '2026-09-11', '2026-09-11', [7],
            ['unassigned'], "%A\\_\\%' OR TRUE --%", 'no_purchase',
            null, null, null, null, null, null, 2]);
        assert.doesNotMatch(facts.sql, /A_%' OR TRUE/);
        assert.match(facts.sql, /COUNT\(DISTINCT unique_bill_id\)/);
        assert.match(facts.sql, /LEFT JOIN accounts a ON a\.branch_id=i\.branch_id AND a\.customer_id=i\.customer_id/);
        assert.match(facts.sql, /sa\._branch_id=f\.branch_id AND sa\.customer_id=f\.customer_id/);
        assert.match(facts.sql, /LIMIT 15 OFFSET/);
        assert.match(facts.sql, /SELECT f\.\* FROM filtered f/);
        assert.match(facts.sql, /FROM filtered\s*\)/);
        assert.match(facts.sql, /LEFT JOIN filtered f ON f\.registration_segment=l\.key/);
        assert.match(facts.sql, /LEFT JOIN filtered f ON f\.buyer_segment=l\.key/);
        assert.deepEqual(result.pagination, { total: 31, pages: 3, page: 2, perPage: 15 });
        assert.deepEqual(result.summary, FACTS.summary);
        assert.equal(result.definitions.history_from, '2022-01-01');
        assert.match(result.definitions.collection_limitation, /not customer receipt totals/);
    } finally { pool.query = original; }
});

test('coverage preserves absent and pre-opening branches independently of matching customers', () => {
    const result = coverageFromRows([
        COVERED,
        { id: 8, code: 'NEW', active_since: '2026-09-08', expected_days: 4,
            crm_days: 4, payments_days: 3, sales_days: 4, kitty_state: 'covered' },
        { id: 9, code: 'MISSING', active_since: '2026-01-01', expected_days: 11 },
        { id: 10, code: 'LATER', active_since: '2026-10-01', expected_days: 0 },
        { id: 11, code: 'REGISTERED', active_since: null, expected_days: 0 },
    ], { ...PERIOD, branchId: null });
    assert.equal(result.branches.length, 5);
    assert.deepEqual(result.branches.map((branch) => branch.coverage_state), [
        'covered', 'partial', 'missing', 'not_yet_open', 'not_trading',
    ]);
    assert.equal(result.coverage.eligibleShowrooms, 3);
    assert.equal(result.coverage.coveredShowrooms, 1);
    assert.equal(result.coverage.complete, false);
    assert.equal(result.branches[2].coverage, false);
    assert.equal(result.branches[2].sources.kitty.last_sync_at, null);
    const scoped = coverageFromRows([COVERED, { id: 9, code: 'X', active_since: '2026-01-01' }],
        { ...PERIOD, branchId: 7 });
    assert.equal(scoped.branches.length, 2, 'branch options remain the full active roster');
    assert.equal(scoped.coverage.complete, true);
    const multi = coverageFromRows([COVERED, { id: 9, code: 'X', active_since: '2026-01-01' }],
        { ...PERIOD, branchIds: [7, 9] });
    assert.equal(multi.coverage.eligibleShowrooms, 2);
    assert.equal(multi.coverage.complete, false);
    assert.equal(multi.coverage.selectedBranchAvailable, true);
    assert.equal(coverageFromRows([COVERED], { ...PERIOD, branchIds: [7, 9] }).coverage.selectedBranchAvailable, false);
});

test('MIS rejects a selected branch absent from the active roster', async () => {
    const original = pool.query;
    try {
        pool.query = async (sql) => ({ rows: sql.includes('shared filtered facts') ? [FACTS] : [COVERED] });
        await assert.rejects(customerMis({ user: CEO, ...PERIOD, branchId: 99 }),
            (error) => error.status === 400 && /active branch roster/.test(error.message));
    } finally { pool.query = original; }
});

test('controller hides SQL/connection details on a server error and forwards no actor override', async () => {
    const original = pool.query;
    const state = {};
    const res = { status(code) { state.status = code; return res; }, json(body) { state.body = body; } };
    try {
        pool.query = async () => { throw new Error('secret connection string and private_customer_table'); };
        await getCustomerMis({ user: CEO, query: { from: PERIOD.from, to: PERIOD.to } }, res);
        assert.equal(state.status, 500);
        assert.deepEqual(state.body, { message: 'Customer report could not be loaded. Try again.' });
        await getCustomerMis({ user: { role: 'user' }, query: { role: 'super_admin' } }, res);
        assert.equal(state.status, 403);
    } finally { pool.query = original; }
});

/* Optional PostgreSQL proof executes production aggregation against inline CTE
   fixtures. No tables, fixtures, transactions or customer records are written. */
const INLINE_FIXTURES = `
fixture_roster(id,code,name,active_since,is_active) AS (VALUES
    (7,'A','Showroom A',DATE '2026-01-01',TRUE),(8,'B','Showroom B',DATE '2026-01-01',TRUE),
    (9,'NO_DATA','Showroom without source coverage',DATE '2026-01-01',TRUE),
    (10,'REGISTERED','Registered only',NULL::date,TRUE),
    (11,'FUTURE','Future opening',DATE '2026-10-01',TRUE),
    (12,'RECENT','Opened during period',DATE '2026-09-08',TRUE)),
fixture_kitty_coverage(branch_id,coverage_state) AS (VALUES (7,'covered'),(8,'missing'),(9,'missing')),
fixture_payments_sync(branch_code,invoice_date) AS (
    SELECT r.code,d::date FROM fixture_roster r CROSS JOIN
      generate_series(DATE '2026-09-01',DATE '2026-09-11',INTERVAL '1 day') d
     WHERE r.id IN (7,8,12) AND d::date>=r.active_since),
fixture_sales_sync(branch_code,sale_date) AS (
    SELECT r.code,d::date FROM fixture_roster r CROSS JOIN
      generate_series(DATE '2026-09-01',DATE '2026-09-11',INTERVAL '1 day') d
     WHERE r.id IN (7,8,12) AND d::date>=r.active_since),
fixture_customers(unique_customer_id,customer_id,branch_id,customer_name,mobile,created_date,rso_name,rso_emp_code) AS (VALUES
    ('7/A','A',7,'Repeat','111',DATE '2026-01-01','RSO',10),
    ('7/B','B',7,'First','222',DATE '2026-09-01','RSO',10),
    ('7/C','C',7,'Kitty only','333',DATE '2026-01-01',NULL::text,NULL::integer),
    ('7/D','D',7,'Inconsistent','444',DATE '2026-09-10','RSO',10),
    ('8/A','A',8,'Same local ID','555',DATE '2026-01-01','Other',20),
    ('9/Z','Z',9,'Unknown purchases','999',DATE '2026-01-01',NULL::text,NULL::integer)),
fixture_bills(unique_bill_id,_branch_id,customer_id,customer_name,unique_customer_id,rso_name,rso_emp_code,
              bill_first_date,gross_invoice_amt,sales_return_value,invoice_no) AS (VALUES
    ('2026/7/1',7,'A','Repeat','7/A','RSO',10,DATE '2026-08-01',100::numeric,0::numeric,'1'),
    ('2026/7/2',7,'A','Repeat','7/A','RSO',10,DATE '2026-09-02',200,40,'2'),
    ('2026/7/3',7,'A','Repeat','7/A','RSO',10,DATE '2026-09-03',300,0,'3'),
    ('2026/7/4',7,'B','First','7/B','RSO',10,DATE '2026-09-04',150,0,'4'),
    ('2026/7/5',7,'C','Kitty only','7/C',NULL::text,NULL::integer,DATE '2026-09-05',0,20,'5'),
    ('2026/7/6',7,'D','Inconsistent','7/D','RSO',10,DATE '2026-09-06',80,0,'6'),
    ('2026/7/7',7,'E','Missing master','7/E','RSO',10,DATE '2026-09-07',70,0,'7'),
    ('2026/8/1',8,'A','Same local ID','8/A','Other',20,DATE '2026-09-01',300,0,'1')),
fixture_accounts(_branch_id,customer_id,customer_name,mobile_number,rso_name,rso_emp_code,
                 enrollment_date,seen_now,is_actionable,scheme_account_no,scheme_group_id) AS (VALUES
    (7,'A','Repeat','111','RSO',10,DATE '2026-09-01',TRUE,TRUE,'K1','G'),
    (7,'A','Repeat','111','RSO',10,DATE '2026-09-02',TRUE,TRUE,'K2','G'),
    (7,'A','Repeat','111','RSO',10,DATE '2026-08-01',TRUE,TRUE,'K3','G'),
    (7,'C','Kitty only','333',NULL::text,NULL::integer,DATE '2026-08-01',TRUE,TRUE,'K4','G'),
    (8,'A','Same local ID','555','Other',20,DATE '2026-09-02',TRUE,TRUE,'UNKNOWN','G'))`;

test('PostgreSQL fixture reconciles returns, account multiplicity, orphan masters and all segment filters', {
    skip: process.env.CUSTOMER_MIS_PG_TEST !== '1',
}, async () => {
    const original = pool.query;
    const readQuery = original.bind(pool);
    let partialPeriod = false;
    try {
        pool.query = async (sql, params) => {
            if (!sql.includes('shared filtered facts')) {
                return { rows: [
                    { ...COVERED, payments_days: partialPeriod ? 10 : 11, sales_days: partialPeriod ? 10 : 11 },
                    { ...COVERED, id: 8, code: 'B', kitty_state: 'missing',
                        payments_days: partialPeriod ? 10 : 11, sales_days: partialPeriod ? 10 : 11 },
                    { id: 9, code: 'NO_DATA', active_since: '2026-01-01', expected_days: 11 },
                    { id: 10, code: 'REGISTERED', active_since: null, expected_days: 0 },
                    { id: 11, code: 'FUTURE', active_since: '2026-10-01', expected_days: 0 },
                    { ...COVERED, id: 12, code: 'RECENT', active_since: '2026-09-08', expected_days: 4,
                        crm_days: 4, payments_days: 4, sales_days: 4, kitty_state: 'missing' },
                ] };
            }
            const fixtureText = partialPeriod ? INLINE_FIXTURES.replaceAll('WHERE r.id IN (7,8,12)',
                "WHERE r.id IN (7,8,12) AND d::date <> DATE '2026-09-11'") : INLINE_FIXTURES;
            const fixtureSql = sql.replace('WITH roster AS', `WITH ${fixtureText}, roster AS`)
                .replaceAll('core.v_active_branches', 'fixture_roster')
                .replaceAll('crm.v_customers', 'fixture_customers')
                .replaceAll('payments.v_bill_net', 'fixture_bills')
                .replaceAll('kitty.scheme_customer_accounts', 'fixture_accounts')
                .replaceAll('kitty.scheme_calling_branch_sync', 'fixture_kitty_coverage')
                .replaceAll('payments.branch_day_sync', 'fixture_payments_sync')
                .replaceAll('sales.branch_day_sync', 'fixture_sales_sync');
            return readQuery(fixtureSql, params);
        };
        const all = await customerMis({ user: CEO, ...PERIOD });
        assert.equal(all.summary.total, 7);
        assert.equal(all.summary.gross_sales, 1100);
        assert.equal(all.summary.return_value, 60);
        assert.equal(all.summary.net_sales, 1040);
        assert.equal(all.summary.bill_count, 6);
        assert.equal(all.summary.buyer_count, 5);
        assert.equal(all.summary.kitty_active_accounts, 4);
        assert.equal(all.summary.kitty_new_accounts, 2);
        assert.equal(all.summary.kitty_coverage_complete, false);
        assert.equal(all.summary.kitty_customers_with_missing_coverage, 2);
        assert.equal(all.summary.financial_coverage_complete, false);
        assert.equal(all.summary.financial_customers_with_missing_coverage, 1);
        assert.equal(all.showroom_contribution.length, 6, 'the full roster includes missing, not-trading and future branches');
        assert.equal(all.showroom_contribution.find((row) => row.branch_id === 7).net, 740);
        assert.equal(all.showroom_contribution.find((row) => row.branch_id === 8).net, 300);
        assert.equal(all.showroom_contribution.find((row) => row.branch_id === 9).net, null);
        assert.equal(all.showroom_contribution.find((row) => row.branch_id === 10).coverage_state, 'not_trading');
        assert.equal(all.showroom_contribution.find((row) => row.branch_id === 10).net, null);
        assert.equal(all.showroom_contribution.find((row) => row.branch_id === 11).coverage_state, 'not_yet_open');
        assert.equal(all.showroom_contribution.find((row) => row.branch_id === 11).net, null);
        assert.equal(all.showroom_contribution.find((row) => row.branch_id === 12).financial_coverage_complete, true,
            'only the four trading days are required, not pre-opening dates');
        assert.equal(all.showroom_contribution.find((row) => row.branch_id === 12).net, 0);
        assert.equal(all.showroom_contribution.reduce((sum, row) => sum + row.net, 0), 1040);
        assert.equal(all.rso_contribution.reduce((sum, row) => sum + row.net, 0), 1040);
        assert.equal(all.rso_contribution.find((row) => row.rso_emp_code === 10).net, 760);
        assert.equal(all.rso_contribution.find((row) => row.rso_emp_code === 10).unknown_registrations, 2);
        assert.equal(all.rso_contribution.find((row) => row.rso_emp_code === null).rso_name, 'Unassigned');
        assert.equal(all.monthly_trend.length, 1);
        assert.equal(all.monthly_trend[0].net, 1040);
        assert.equal(all.monthly_trend[0].new_kitty_accounts, 2, 'account grain remains separate from invoice grain');
        assert.equal(all.monthly_trend[0].financial_coverage_complete, false);
        const multi = await customerMis({ user: CEO, ...PERIOD, branchIds: '7,8' });
        assert.equal(multi.summary.total, 6);
        assert.equal(multi.summary.net_sales, 1040);
        assert.equal(multi.summary.financial_coverage_complete, true);
        assert.equal(multi.showroom_contribution.length, 2);
        assert.equal(multi.showroom_contribution.reduce((sum, row) => sum + row.net, 0), 1040);
        assert.equal(multi.monthly_trend[0].financial_coverage_complete, true);
        assert.equal(multi.monthly_trend[0].net, 1040);
        const registeredOnly = await customerMis({ user: CEO, ...PERIOD, branchIds: '10,11' });
        assert.equal(registeredOnly.summary.total, 0);
        assert.equal(registeredOnly.summary.net_sales, null);
        assert.equal(registeredOnly.showroom_contribution.length, 2);
        assert.equal(registeredOnly.monthly_trend[0].net, null);
        const recentOnly = await customerMis({ user: CEO, ...PERIOD, branchId: 12 });
        assert.equal(recentOnly.monthly_trend[0].financial_coverage_complete, true);
        assert.equal(recentOnly.monthly_trend[0].net, 0);
        const missingKitty = all.customers.find((row) => row.unique_customer_id === '8/A');
        assert.equal(missingKitty.kitty_coverage, false);
        assert.equal(missingKitty.active_kitty_accounts, null, 'retained source rows do not prove the current account count');
        assert.equal(missingKitty.new_kitty_accounts, null);
        assert.equal(all.summary.missing_customer_masters, 1);
        assert.equal(all.registration_segments.reduce((sum, row) => sum + row.net, 0), 1040);
        assert.equal(all.buyer_segments.reduce((sum, row) => sum + row.net, 0), 1040);
        const repeat = all.customers.find((row) => row.unique_customer_id === '7/A');
        assert.equal(repeat.period_net, 460, 'three accounts do not triple bill revenue');
        assert.equal(repeat.buyer_segment, 'existing_buyer');
        assert.equal(all.customers.find((row) => row.unique_customer_id === '7/B').buyer_segment, 'first_time_buyer');
        assert.equal(all.customers.find((row) => row.unique_customer_id === '7/D').registration_segment, 'registration_unknown');
        const noFinancialEvidence = all.customers.find((row) => row.unique_customer_id === '9/Z');
        assert.equal(noFinancialEvidence.buyer_segment, 'unknown_purchase');
        assert.equal(noFinancialEvidence.financial_coverage, false);
        assert.equal(noFinancialEvidence.financial_values_available, false);
        for (const field of ['period_bills', 'period_gross', 'period_return', 'period_net']) {
            assert.equal(noFinancialEvidence[field], null, field);
        }
        const unknownOnly = await customerMis({ user: CEO, ...PERIOD, branchId: 9 });
        assert.equal(unknownOnly.summary.total, 1, 'master identity remains visible without finance data');
        for (const field of ['gross_sales', 'return_value', 'net_sales', 'bill_count', 'buyer_count']) {
            assert.equal(unknownOnly.summary[field], null, field);
        }
        assert.equal(unknownOnly.summary.financial_coverage_complete, false);
        assert.equal(unknownOnly.buyer_segments.find((row) => row.key === 'no_purchase').customers, 0);
        assert.equal(unknownOnly.buyer_segments.find((row) => row.key === 'unknown_purchase').customers, 1);
        assert.equal(unknownOnly.registration_segments.find((row) => row.key === 'existing_registration').net, null);
        assert.equal(unknownOnly.buyer_segments.find((row) => row.key === 'unknown_purchase').bills, null);
        const kitty = await customerMis({ user: CEO, ...PERIOD, segment: 'kitty_only' });
        assert.equal(kitty.summary.total, 1);
        assert.equal(kitty.customers[0].unique_customer_id, '7/C');
        assert.equal(kitty.customers[0].buyer_segment, 'no_purchase');
        assert.equal(kitty.summary.net_sales, -20, 'return-only activity remains visible');
        assert.equal(kitty.summary.kitty_coverage_complete, false, 'kitty filtering cannot hide source gaps');
        const missingOnly = await customerMis({ user: CEO, ...PERIOD, branchId: 8 });
        assert.equal(missingOnly.summary.kitty_active_accounts, null);
        assert.equal(missingOnly.summary.kitty_new_accounts, null);
        assert.equal(missingOnly.summary.kitty_customers, null);
        assert.equal(missingOnly.summary.kitty_coverage_complete, false);
        const knownOnly = await customerMis({ user: CEO, ...PERIOD, branchId: 7 });
        assert.equal(knownOnly.summary.kitty_coverage_complete, true);
        const noKnownRows = await customerMis({ user: CEO, ...PERIOD, branchId: 8, q: 'no matching customer' });
        assert.equal(noKnownRows.summary.total, 0);
        assert.equal(noKnownRows.summary.kitty_active_accounts, null, 'no customer result cannot prove zero accounts in an uncovered branch');
        assert.equal(noKnownRows.summary.kitty_new_accounts, null);
        assert.equal(noKnownRows.summary.kitty_customers, null);
        const coveredEmpty = await customerMis({ user: CEO, ...PERIOD, branchId: 7, q: 'no matching customer' });
        assert.equal(coveredEmpty.summary.kitty_active_accounts, 0, 'covered empty filter results retain a real zero');
        assert.equal(coveredEmpty.summary.net_sales, 0);
        assert.equal(coveredEmpty.summary.bill_count, 0);
        assert.equal(coveredEmpty.summary.financial_coverage_complete, true);
        assert.equal(coveredEmpty.showroom_contribution.length, 1);
        assert.equal(coveredEmpty.showroom_contribution[0].net, 0);
        assert.equal(coveredEmpty.monthly_trend[0].net, 0);
        assert.equal(coveredEmpty.monthly_trend[0].new_kitty_accounts, null,
            'a current snapshot cannot establish an empty historical enrollment month');
        const clippedMonths = await customerMis({ user: CEO, ...PERIOD,
            from: '2026-08-15', to: '2026-09-05', branchId: 7 });
        assert.deepEqual(clippedMonths.monthly_trend.map(({ month, from, to }) => ({ month, from, to })), [
            { month: '2026-08', from: '2026-08-15', to: '2026-08-31' },
            { month: '2026-09', from: '2026-09-01', to: '2026-09-05' },
        ]);
        assert.equal(clippedMonths.monthly_trend[0].net, null, 'a missing month is unknown');
        assert.equal(clippedMonths.monthly_trend[1].net, 590);
        assert.equal(clippedMonths.monthly_trend[1].financial_coverage_complete, true);
        assert.equal(clippedMonths.monthly_trend[1].new_kitty_accounts, 2);
        for (const [filters, expectedTotal, expectedNet] of [
            [{ branchId: 7 }, 5, 740], [{ rso: 20 }, 1, 300],
            [{ q: 'K2' }, 1, 460], [{ q: '7' }, 1, 70],
            [{ segment: 'new_registration' }, 1, 150],
            [{ segment: 'existing_buyer' }, 1, 460],
            [{ segment: 'no_purchase' }, 1, -20],
            [{ q: 'no match' }, 0, null],
        ]) {
            const result = await customerMis({ user: CEO, ...PERIOD, ...filters, page: 99 });
            assert.equal(result.summary.total, expectedTotal, JSON.stringify(filters));
            assert.equal(result.summary.net_sales, expectedNet, JSON.stringify(filters));
            assert.equal(result.customers.length, expectedTotal);
            assert.equal(result.pagination.page, 1);
            assert.equal(result.showroom_contribution.reduce((sum, row) => sum + row.customers, 0), expectedTotal);
            assert.equal(result.rso_contribution.reduce((sum, row) => sum + row.customers, 0), expectedTotal);
            if (expectedNet !== null) {
                assert.equal(result.showroom_contribution.reduce((sum, row) => sum + row.net, 0), expectedNet);
                assert.equal(result.rso_contribution.reduce((sum, row) => sum + row.net, 0), expectedNet);
                assert.equal(result.monthly_trend.reduce((sum, row) => sum + row.net, 0), expectedNet);
            }
        }
        partialPeriod = true;
        const partial = await customerMis({ user: CEO, ...PERIOD, branchId: 7 });
        assert.equal(partial.summary.net_sales, 740, 'observed positive and return facts remain an explicit subtotal');
        assert.equal(partial.summary.financial_coverage_complete, false);
        assert.equal(partial.customers.find((row) => row.unique_customer_id === '7/A').buyer_segment, 'existing_buyer');
        assert.equal(partial.customers.find((row) => row.unique_customer_id === '7/B').buyer_segment, 'first_time_buyer');
        assert.equal(partial.customers.find((row) => row.unique_customer_id === '7/C').buyer_segment, 'unknown_purchase',
            'a return record cannot prove there was no positive purchase on an uncovered date');
        assert.equal(partial.customers.find((row) => row.unique_customer_id === '7/C').period_net, -20);
        const unprovenNoPurchase = await customerMis({ user: CEO, ...PERIOD, branchId: 7, segment: 'no_purchase' });
        assert.equal(unprovenNoPurchase.summary.total, 0);
        assert.equal(unprovenNoPurchase.summary.net_sales, null, 'filtering cannot turn absent evidence into zero');
        const unknownFiltered = await customerMis({ user: CEO, ...PERIOD, branchId: 7, segment: 'unknown_purchase' });
        assert.equal(unknownFiltered.summary.total, 1);
        assert.equal(unknownFiltered.customers[0].unique_customer_id, '7/C');
    } finally { pool.query = original; }
});

test('each identifier filter narrows one field, escapes wildcards, and ANDs with the others', () => {
    const filters = parseMisFilters({
        ...PERIOD, customerId: '2215', customerName: 'Ram%', mobile: '98765',
        billNo: 'INV/1', kittyAccountNo: 'ACC_9',
    });
    assert.equal(filters.customerId, '2215', 'customer ID is an exact identifier, not a contains match');
    assert.equal(filters.customerName, String.raw`%Ram\%%`, 'a typed % is a character, not a wildcard');
    assert.equal(filters.mobile, '%98765%');
    assert.equal(filters.billNo, '%INV/1%');
    assert.equal(filters.kittyAccountNo, String.raw`%ACC\_9%`, 'a typed _ is a character, not a single-char wildcard');
    // Absent filters stay null so the SQL short-circuits instead of matching '%%'.
    const empty = parseMisFilters({ ...PERIOD, customerId: '   ', billNo: '' });
    assert.equal(empty.customerId, null);
    assert.equal(empty.billNo, null);
});

test('RSO is a multi-selection and keeps "unassigned" as a real choice', () => {
    assert.deepEqual(parseMisFilters({ ...PERIOD, rso: '77' }).rso, ['77']);
    assert.deepEqual(parseMisFilters({ ...PERIOD, rso: '77,88,77' }).rso, ['77', '88']);
    assert.deepEqual(parseMisFilters({ ...PERIOD, rso: 'unassigned,77' }).rso, ['unassigned', '77']);
    assert.equal(parseMisFilters({ ...PERIOD, rso: '' }).rso, null);
    for (const bad of [{ rso: '77,,88' }, { rso: '77,0' }, { rso: 'RSO One' }, { rso: '77,1 OR TRUE' }]) {
        assert.throws(() => parseMisFilters({ ...PERIOD, ...bad }), (error) => error.status === 400);
    }
});

test('the export cursor receives exactly the same filter bindings as the on-screen report', async () => {
    const filters = parseMisFilters({
        ...PERIOD, branchIds: '7', rso: 'unassigned', q: 'x', segment: 'no_purchase',
        customerId: '2215', customerName: 'Ram', mobile: '98765', billNo: 'INV1',
        kittyAccountNo: 'ACC9', coverage: 'incomplete', page: '4',
    });
    const shared = misFilterParams(filters);
    assert.equal(shared.length, 13, 'thirteen shared filter bindings');
    // The reader adds page as a fourteenth binding; the export must not have it.
    assert.deepEqual(shared.slice(7), ['2215', '%Ram%', '%98765%', '%INV1%', '%ACC9%', 'incomplete']);
    assert.deepEqual(shared[4], ['unassigned']);
});

test('coverage is selectable, validated, and null when not chosen', () => {
    for (const value of ['complete', 'incomplete', 'financial_incomplete', 'kitty_incomplete']) {
        assert.equal(parseMisFilters({ ...PERIOD, coverage: value }).coverage, value);
    }
    // "all" and empty both mean no coverage predicate at all.
    assert.equal(parseMisFilters({ ...PERIOD, coverage: 'all' }).coverage, null);
    assert.equal(parseMisFilters({ ...PERIOD, coverage: '' }).coverage, null);
    assert.throws(() => parseMisFilters({ ...PERIOD, coverage: 'partial' }), (error) => error.status === 400);
    assert.throws(() => parseMisFilters({ ...PERIOD, coverage: "x' OR TRUE" }), (error) => error.status === 400);
});

test('aggregate exports carry their own rows, the same filters, and the monthly no-summing rule', async () => {
    const original = pool.query;
    const AGGREGATES = {
        ...FACTS,
        showroom_contribution: [{ branch_code: 'CHK', coverage_state: 'covered', customers: 3, net: 100 },
            { branch_code: 'KHO', coverage_state: 'missing', customers: 0, net: null }],
        rso_contribution: [{ rso_emp_code: 77, rso_name: 'RSO One', customers: 3, net: 100 }],
        monthly_trend: [{ month: '2026-09', from: '2026-09-01', to: '2026-09-11', buyers: 2, net: 100 }],
    };
    try {
        pool.query = async (sql) => ({ rows: sql.includes('shared filtered facts') ? [AGGREGATES] : [COVERED] });
        const showrooms = await customerMisViewExport({ user: CEO, ...PERIOD, view: 'showrooms', branchId: '7' });
        assert.equal(showrooms.rows.length, 2);
        // A showroom with no data still exports, carrying its coverage state —
        // "no data" must stay distinguishable from "zero business".
        assert.equal(showrooms.rows[1].branch_code, 'KHO');
        assert.equal(showrooms.rows[1].coverage_state, 'missing');
        assert.equal(showrooms.rows[1].net, null);
        assert.match(showrooms.filename, /showroom-contribution-2026-09-01-to-2026-09-11\.csv$/);
        // Every row carries the filters that produced it.
        assert.equal(showrooms.rows[0].period_from, '2026-09-01');
        assert.equal(showrooms.rows[0].filter_branch_id, '7');

        const monthly = await customerMisViewExport({ user: CEO, ...PERIOD, view: 'monthly' });
        assert.match(monthly.rows[0].history_basis, /must not be summed into a period total/);
        assert.equal((await customerMisViewExport({ user: CEO, ...PERIOD, view: 'rsos' })).rows.length, 1);
        await assert.rejects(customerMisViewExport({ user: CEO, ...PERIOD, view: 'made_up' }),
            (error) => error.status === 400);
        await assert.rejects(customerMisViewExport({ user: { role: 'admin' }, ...PERIOD, view: 'showrooms' }),
            (error) => error.status === 403);
    } finally { pool.query = original; }
});
