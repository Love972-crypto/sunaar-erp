import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { customerOverview, customerBillItems, customerBillPayments } from '../src/services/customer360.service.js';
import { billPayments } from '../src/controllers/customer360.controller.js';

const CEO = { role: 'super_admin' };
const CUSTOMER_KEY = '25/C-1';
const BILL_KEY = '2026/25/B-1';
test.after(async () => { await pool.end(); });

const mockProfileQueries = ({
    accounts = [], coverage = { state: 'covered' }, customer = true,
    bills = [{ unique_bill_id: BILL_KEY, net_amt: 700 }],
    lifetime = { total_bills: 1, lifetime_net: 700 },
    items = {
        line_count: 3, billed_count: 1, gross_pieces: 2, return_pieces: 1,
        gross_weight: 12.5, return_weight: 4, gross_net_weight: 11.2, return_net_weight: 3.6,
        gross_diamond_weight: null, return_diamond_weight: null,
        gross_weight_missing_lines: 0, net_weight_missing_lines: 0, diamond_weight_missing_lines: 3,
    },
} = {}) => {
    const calls = [];
    const query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (/FROM crm\.v_customers c/.test(sql)) return { rows: customer ? [{
            branch_id: 25, customer_id: 'C-1', unique_customer_id: CUSTOMER_KEY,
            birthday: '1900-01-01', last_synced_at: '2026-09-10T15:40:00Z',
        }] : [] };
        if (/AS total_bills/.test(sql)) return { rows: [lifetime] };
        if (/AS gross_amt/.test(sql)) return { rows: bills };
        if (/GROUP BY 1/.test(sql)) return { rows: [{ cat: 'gold-plain', gross_value: 1000, return_value: 300 }] };
        if (/corrected_birthday/.test(sql)) return { rows: [{ birthday: '1990-09-11', anniversary: null }] };
        if (/a\.source_record_key/.test(sql)) return { rows: accounts };
        if (/FROM core\.v_active_branches/.test(sql)) return { rows: coverage ? [coverage] : [] };
        if (/'scheme:'/.test(sql)) return { rows: [{
            id: 'scheme:1', kind: 'scheme_call', label: 'Kitty call',
            occurred_at: '2026-09-10T10:00:00Z', status: 'payment_promised',
            remark: 'Follow up tomorrow', follow_up_date: '2026-09-11', actor_name: 'Team',
        }] };
        if (/orders\.advance_order_detail/.test(sql)) return { rows: [{ id: '1', order_no: 'O-1', status: 'open' }] };
        if (/AS line_count/.test(sql)) return { rows: items ? [items] : [] };
        throw new Error(`Unexpected query: ${sql}`);
    };
    return { query, calls };
};

test('Customer 360 and bill items reject non-CEO access before all database reads', async () => {
    const original = pool.query;
    let reads = 0;
    pool.query = async () => { reads += 1; return { rows: [] }; };
    try {
        for (const role of [undefined, 'admin', 'branch_manager', 'user']) {
            await assert.rejects(customerOverview({ user: { role }, uniqueCustomerId: CUSTOMER_KEY }), { status: 403 });
            await assert.rejects(customerBillItems({ user: { role }, uniqueCustomerId: CUSTOMER_KEY, uniqueBillId: BILL_KEY }), { status: 403 });
            await assert.rejects(customerBillPayments({ user: { role }, uniqueCustomerId: CUSTOMER_KEY, uniqueBillId: BILL_KEY }), { status: 403 });
        }
        assert.equal(reads, 0);
    } finally { pool.query = original; }
});

test('Customer overview preserves base financial contract, effective dates and exact customer/account links', async () => {
    const original = pool.query;
    const mock = mockProfileQueries({ accounts: [
        { source_record_key: 'open', is_actionable: true, seen_now: true, pending_installments: '2', installment_amount: '1000', current_call_task_id: '101', current_call_cycle_month: '2026-09', current_call_status: 'payment_promised', current_follow_up_date: '2026-09-15', call_editable: true },
        { source_record_key: 'closed', is_actionable: false, seen_now: true, pending_installments: '9', installment_amount: '3000' },
        { source_record_key: 'retained', is_actionable: true, seen_now: false, pending_installments: '5', installment_amount: '2000' },
    ] });
    pool.query = mock.query;
    try {
        const result = await customerOverview({ user: CEO, uniqueCustomerId: CUSTOMER_KEY });
        assert.deepEqual(result.lifetime, { total_bills: 1, lifetime_net: 700 });
        assert.equal(result.bills[0].net_amt, 700);
        assert.equal(result.identity.birthday, '1900-01-01');
        assert.deepEqual(result.occasions, { birthday: '1990-09-11', anniversary: null });
        assert.deepEqual(result.kitty.summary, {
            total_accounts: 3, active_accounts: 1, pending_installments: 2, estimated_due_amount: 2000,
        });
        assert.equal(result.kitty.accounts[0].paid_installments, null);
        assert.equal(result.kitty.accounts[0].current_call_task_id, '101');
        assert.equal(result.kitty.accounts[0].current_call_status, 'payment_promised');
        assert.equal(result.kitty.accounts[0].current_follow_up_date, '2026-09-15');
        assert.equal(result.kitty.accounts[0].call_editable, true);
        assert.equal(result.source_quality.receipt_ledger_available, false);
        assert.equal(result.source_quality.kitty_amount_basis, 'scheduled_installments');
        assert.equal(result.activity[0].status, 'payment_promised');
        assert.equal(result.related_records.orders[0].order_no, 'O-1');
        const accountsQuery = mock.calls.find(({ sql }) => /a\.source_record_key/.test(sql));
        assert.deepEqual(accountsQuery.params, [25, 'C-1']);
        assert.match(accountsQuery.sql, /a\._branch_id=\$1 AND a\.customer_id=\$2/);
        assert.match(accountsQuery.sql, /t\.scheme_account_key=a\.source_record_key/);
        assert.match(accountsQuery.sql, /t\.branch_id=a\._branch_id AND t\.customer_id=a\.customer_id/);
        assert.match(accountsQuery.sql, /t\.cycle_month=date_trunc\('month',NOW\(\) AT TIME ZONE 'Asia\/Kolkata'\)::date/);
        assert.match(accountsQuery.sql, /e\.task_id=ct\.id ORDER BY e\.created_at DESC,e\.id DESC LIMIT 1/);
        assert.match(accountsQuery.sql, /ct\.source_active IS TRUE\) AS call_editable/);
        assert.doesNotMatch(accountsQuery.sql, /mobile/i);
        const activityQuery = mock.calls.find(({ sql }) => /'scheme:'/.test(sql));
        assert.match(activityQuery.sql, /t\.branch_id=\$1 AND t\.customer_id=\$2/);
        assert.match(activityQuery.sql, /ce\.branch_id=\$1 AND ce\.cust_id=\$2/);
        assert.ok(mock.calls.every(({ sql }) => !/\b(INSERT|UPDATE|DELETE|CREATE|ALTER)\b/.test(sql)));
    } finally { pool.query = original; }
});

test('PostgreSQL current-call link matches lifecycle, showroom, customer and IST month with latest event', {
    skip: process.env.CUSTOMER_SCHEME_PG_TEST !== '1',
}, async () => {
    const original = pool.query;
    const mock = mockProfileQueries();
    let client;
    try {
        pool.query = mock.query;
        await customerOverview({ user: CEO, uniqueCustomerId: CUSTOMER_KEY });
        pool.query = original;
        const { sql, params } = mock.calls.find(({ sql }) => /a\.source_record_key/.test(sql));
        const fixtures = `WITH
            fixture_accounts AS (
                SELECT (jsonb_populate_record(NULL::kitty.scheme_customer_accounts,
                    jsonb_build_object('source_record_key',k,'_branch_id',25,'customer_id','C-1'))).*
                FROM (VALUES ('life'),('no-task'),('inactive')) a(k)
            ),
            fixture_branches(id,code) AS (VALUES (25,'TEST')),
            fixture_tasks AS (
                SELECT (jsonb_populate_record(NULL::crm.scheme_call_tasks,
                    jsonb_build_object('id',id,'scheme_account_key',k,'branch_id',b,'customer_id',c,
                        'cycle_month',date_trunc('month',NOW() AT TIME ZONE 'Asia/Kolkata')::date + m * INTERVAL '1 month',
                        'source_active',active))).*
                FROM (VALUES (101,'life',25,'C-1',0,true),
                    (102,'life',25,'OTHER',0,true), (103,'life',26,'C-1',0,true),
                    (104,'life',25,'C-1',-1,true), (105,'other-lifecycle',25,'C-1',0,true),
                    (106,'inactive',25,'C-1',0,false)) t(id,k,b,c,m,active)
            ),
            fixture_events AS (
                SELECT (jsonb_populate_record(NULL::crm.scheme_call_events,
                    jsonb_build_object('id',id,'task_id',task,'call_status',status,
                        'created_at','2026-09-01T10:00:00Z','follow_up_date','2026-09-15'))).*
                FROM (VALUES (1,101,'no_answer'),(2,101,'payment_promised'),
                    (3,102,'wrong_number'),(4,104,'refused')) e(id,task,status)
            )`;
        const fixtureSql = fixtures + sql
            .replaceAll('kitty.scheme_customer_accounts', 'fixture_accounts')
            .replaceAll('core.branches', 'fixture_branches')
            .replaceAll('crm.scheme_call_tasks', 'fixture_tasks')
            .replaceAll('crm.scheme_call_events', 'fixture_events');
        client = await pool.connect();
        await client.query('BEGIN READ ONLY');
        const { rows } = await client.query(fixtureSql, params);
        assert.equal(rows.length, 3, 'Unmatched and inactive account lifecycles remain visible');
        const exact = rows.find((row) => row.source_record_key === 'life');
        assert.equal(String(exact.current_call_task_id), '101');
        assert.equal(exact.current_call_status, 'payment_promised', 'Latest event wins by timestamp and event ID');
        assert.equal(exact.current_follow_up_date, '2026-09-15');
        assert.equal(exact.call_editable, true);
        const missing = rows.find((row) => row.source_record_key === 'no-task');
        assert.equal(missing.current_call_task_id, null);
        assert.equal(missing.current_call_status, null);
        assert.equal(missing.call_editable, false);
        const inactive = rows.find((row) => row.source_record_key === 'inactive');
        assert.equal(String(inactive.current_call_task_id), '106');
        assert.equal(inactive.current_call_status, 'pending');
        assert.equal(inactive.call_editable, false);
    } finally {
        pool.query = original;
        if (client) { await client.query('ROLLBACK'); client.release(); }
    }
});

test('Kitty unknown pending or missing coverage stays unknown instead of a zero collection claim', async () => {
    const original = pool.query;
    try {
        for (const example of [
            { coverage: { state: 'covered' }, accounts: [{ is_actionable: true, seen_now: true, pending_installments: null, installment_amount: '1000' }], active: 1 },
            { coverage: { state: 'missing' }, accounts: [], active: null },
            { coverage: null, accounts: [], active: null },
        ]) {
            pool.query = mockProfileQueries(example).query;
            const result = await customerOverview({ user: CEO, uniqueCustomerId: CUSTOMER_KEY });
            assert.equal(result.kitty.summary.active_accounts, example.active);
            assert.equal(result.kitty.summary.pending_installments, null);
            assert.equal(result.kitty.summary.estimated_due_amount, null);
            if (!example.accounts.length) assert.equal(result.kitty.summary.total_accounts, null);
        }
        pool.query = mockProfileQueries({ accounts: [] }).query;
        const emptyCovered = await customerOverview({ user: CEO, uniqueCustomerId: CUSTOMER_KEY });
        assert.deepEqual(emptyCovered.kitty.summary, {
            total_accounts: 0, active_accounts: 0, pending_installments: 0, estimated_due_amount: 0,
        });
    } finally { pool.query = original; }
});

test('Missing customer returns the legacy null result without reading account or activity data', async () => {
    const original = pool.query;
    const mock = mockProfileQueries({ customer: false });
    pool.query = mock.query;
    try {
        assert.equal(await customerOverview({ user: CEO, uniqueCustomerId: CUSTOMER_KEY }), null);
        assert.equal(mock.calls.length, 4);
        assert.ok(mock.calls.every(({ sql }) => !/scheme_customer_accounts|scheme_call_events|advance_order_detail/.test(sql)));
    } finally { pool.query = original; }
});

test('Optional call-opportunity read failure stays local and preserves verified profile data', async () => {
    const original = pool.query;
    const mock = mockProfileQueries();
    pool.query = async (sql, params) => {
        if (sql.includes('customer-call-opportunities:')) throw new Error('private connection diagnostic');
        return mock.query(sql, params);
    };
    try {
        const value = await customerOverview({ user: CEO, uniqueCustomerId: CUSTOMER_KEY });
        assert.equal(value.lifetime.lifetime_net, 700);
        assert.equal(value.bills[0].unique_bill_id, BILL_KEY);
        assert.equal(value.call_opportunities.mode, 'unavailable');
        assert.deepEqual(value.call_opportunities.items, []);
        assert.equal(value.call_opportunities.source_warnings[0].code, 'call_opportunities_unavailable');
        assert.doesNotMatch(JSON.stringify(value), /private connection diagnostic/);
    } finally { pool.query = original; }
});

test('Overview masks no-bill financial zeros whenever payment or sales history is incomplete', async () => {
    const original = pool.query;
    const lifetime = {
        total_bills: 0, lifetime_gross: 0, lifetime_return: 0, lifetime_net: 0,
        bills_with_return: 0, bills_fully_returned: 0, first_purchase: null, last_purchase: null,
    };
    try {
        for (const coverage of [
            { state: 'covered', active_since: '2026-09-01', financial_to: '2026-09-10',
                financial_expected_days: 10, financial_payments_days: 0, financial_sales_days: 0 },
            { state: 'covered', active_since: '2026-09-01', financial_to: '2026-09-10',
                financial_expected_days: 10, financial_payments_days: 10, financial_sales_days: 9 },
            { state: 'not_trading', active_since: null, financial_to: '2026-09-10',
                financial_expected_days: 0, financial_payments_days: 0, financial_sales_days: 0 },
            null,
        ]) {
            const mock = mockProfileQueries({ coverage, lifetime, bills: [] });
            pool.query = mock.query;
            const result = await customerOverview({ user: CEO, uniqueCustomerId: CUSTOMER_KEY });
            assert.equal(result.source_quality.financial_coverage.complete, false);
            assert.equal(result.source_quality.financial_coverage.has_observed_bills, false);
            assert.equal(result.source_quality.financial_amount_basis, 'unknown');
            for (const key of ['total_bills', 'lifetime_gross', 'lifetime_return', 'lifetime_net', 'bills_with_return', 'bills_fully_returned']) {
                assert.equal(result.lifetime[key], null, key);
            }
            assert.deepEqual(result.bills, []);
            assert.equal(lifetime.lifetime_net, 0, 'base service result must not be mutated');
            assert.ok(result.source_quality.warnings.some(({ code }) => code === 'financial_coverage_incomplete'));
            const coverageSql = mock.calls.find(({ sql }) => /FROM core\.v_active_branches/.test(sql)).sql;
            assert.match(coverageSql, /invoice_date BETWEEN b\.active_since/);
            assert.match(coverageSql, /sale_date BETWEEN b\.active_since/);
            assert.match(coverageSql, /Asia\/Kolkata/);
        }
    } finally { pool.query = original; }
});

test('Overview preserves verified empty history and positive observed totals with explicit coverage basis', async () => {
    const original = pool.query;
    try {
        pool.query = mockProfileQueries({ coverage: {
            state: 'covered', active_since: '2026-09-01', financial_to: '2026-09-10',
            financial_expected_days: 10, financial_payments_days: 10, financial_sales_days: 10,
        }, bills: [], lifetime: { total_bills: 0, lifetime_net: 0 } }).query;
        const covered = await customerOverview({ user: CEO, uniqueCustomerId: CUSTOMER_KEY });
        assert.deepEqual(covered.lifetime, { total_bills: 0, lifetime_net: 0 });
        assert.equal(covered.source_quality.financial_coverage.complete, true);
        assert.equal(covered.source_quality.financial_coverage.state, 'covered');
        assert.equal(covered.source_quality.financial_amount_basis, 'verified_empty');
        assert.ok(!covered.source_quality.warnings.some(({ code }) => code === 'financial_coverage_incomplete'));

        pool.query = mockProfileQueries({ coverage: {
            state: 'covered', active_since: '2026-09-01', financial_to: '2026-09-10',
            financial_expected_days: 10, financial_payments_days: 0, financial_sales_days: 0,
        } }).query;
        const observed = await customerOverview({ user: CEO, uniqueCustomerId: CUSTOMER_KEY });
        assert.deepEqual(observed.lifetime, { total_bills: 1, lifetime_net: 700 });
        assert.equal(observed.source_quality.financial_coverage.complete, false);
        assert.equal(observed.source_quality.financial_coverage.state, 'partial');
        assert.equal(observed.source_quality.financial_amount_basis, 'observed_bills');
    } finally { pool.query = original; }
});

test('Bill ownership mismatch returns 404 before item reads even for an authorized CEO', async () => {
    const original = pool.query;
    const calls = [];
    pool.query = async (sql, params) => { calls.push({ sql, params }); return { rows: [] }; };
    try {
        await assert.rejects(customerBillItems({ user: CEO, uniqueCustomerId: CUSTOMER_KEY, uniqueBillId: '2026/25/OTHER' }), { status: 404 });
        assert.equal(calls.length, 1);
        assert.deepEqual(calls[0].params, [CUSTOMER_KEY, '2026/25/OTHER']);
        assert.match(calls[0].sql, /b\.unique_customer_id=\$1 AND b\.unique_bill_id=\$2/);
    } finally { pool.query = original; }
});

test('Bill item pages remain fixed at 15, retain signed returns and enforce customer ownership in every query', async () => {
    const original = pool.query;
    const calls = [];
    pool.query = async (sql, params) => {
        calls.push({ sql, params });
        if (/SELECT b\.unique_bill_id/.test(sql)) return { rows: [{ unique_bill_id: BILL_KEY }] };
        if (/COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 31 }] };
        return { rows: [{ tagid: 'T-1', qty: -1, finalsalepricewithtax: -300, nw: null }] };
    };
    try {
        const result = await customerBillItems({ user: CEO, uniqueCustomerId: CUSTOMER_KEY, uniqueBillId: BILL_KEY, page: 2, perPage: 200 });
        assert.deepEqual(result.pagination, { page: 2, perPage: 15, total: 31, pages: 3 });
        assert.deepEqual(result.rows[0], { tagid: 'T-1', qty: -1, finalsalepricewithtax: -300, nw: null });
        assert.ok(calls.every(({ sql }) => /b\.unique_customer_id=\$1 AND b\.unique_bill_id=\$2/.test(sql)));
        const dataQuery = calls.find(({ sql }) => /LIMIT \$3 OFFSET \$4/.test(sql));
        assert.deepEqual(dataQuery.params, [CUSTOMER_KEY, BILL_KEY, 15, 15]);
        assert.match(dataQuery.sql, /ORDER BY s\.sale_date DESC, s\.tagid, s\.qty DESC/);
        assert.doesNotMatch(dataQuery.sql, /qty\s*\*/);
        assert.match(dataQuery.sql, /s\.gw::float AS gw, s\.nw::float AS nw, s\.dmdwt::float AS dmdwt/);
    } finally { pool.query = original; }
});

test('Invalid customer keys and overflowing page numbers are rejected before database reads', async () => {
    const original = pool.query;
    let reads = 0;
    pool.query = async () => { reads += 1; return { rows: [] }; };
    try {
        await assert.rejects(customerOverview({ user: CEO, uniqueCustomerId: '' }), { status: 400 });
        await assert.rejects(customerBillItems({ user: CEO, uniqueCustomerId: CUSTOMER_KEY, uniqueBillId: BILL_KEY, page: Number.MAX_SAFE_INTEGER }), { status: 400 });
        await assert.rejects(customerBillPayments({ user: CEO, uniqueCustomerId: CUSTOMER_KEY, uniqueBillId: BILL_KEY, page: Number.MAX_SAFE_INTEGER }), { status: 400 });
        await assert.rejects(customerBillPayments({ user: CEO, uniqueCustomerId: CUSTOMER_KEY, uniqueBillId: [] }), { status: 400 });
        assert.equal(reads, 0);
    } finally { pool.query = original; }
});

test('Bill payments enforce customer ownership before voucher reads and retain scope in each query', async () => {
    const original = pool.query;
    const calls = [];
    let found = false;
    pool.query = async (sql, params) => {
        calls.push({ sql, params });
        if (/SELECT b\.unique_bill_id/.test(sql)) return { rows: found ? [{ unique_bill_id: BILL_KEY }] : [] };
        if (/COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 31 }] };
        return { rows: [{ row_key: 'synthetic-key', doc_id: 'V-1', invoice_amt: '-300.25', cash: null, cn: '-300.25' }] };
    };
    try {
        await assert.rejects(customerBillPayments({ user: CEO, uniqueCustomerId: CUSTOMER_KEY, uniqueBillId: BILL_KEY }), { status: 404 });
        assert.equal(calls.length, 1);
        found = true;
        calls.length = 0;
        const result = await customerBillPayments({ user: CEO, uniqueCustomerId: CUSTOMER_KEY, uniqueBillId: BILL_KEY, page: 2, perPage: 500 });
        assert.deepEqual(result.pagination, { page: 2, perPage: 15, total: 31, pages: 3 });
        assert.equal(result.rows[0].invoice_amt, '-300.25');
        assert.equal(result.rows[0].cash, null);
        assert.equal(result.rows[0].cn, '-300.25');
        assert.match(result.definitions.amount_basis, /does not represent cash received/);
        assert.match(result.definitions.ledger_basis, /Kitty receipt-level collections require a separate verified source/);
        assert.ok(calls.every(({ sql }) => /b\.unique_customer_id=\$1 AND b\.unique_bill_id=\$2/.test(sql)));
        const reads = calls.filter(({ sql }) => /FROM payments\.v_collections/.test(sql));
        assert.ok(reads.every(({ sql }) => /p\.unique_customer_id=\$1 AND p\.unique_bill_id=\$2/.test(sql)));
        assert.ok(reads.every(({ sql }) => !/JOIN payments\.v_bill_net/.test(sql)), 'duplicate bill metadata must not multiply vouchers');
        const dataQuery = reads.find(({ sql }) => /LIMIT \$3 OFFSET \$4/.test(sql));
        assert.deepEqual(dataQuery.params, [CUSTOMER_KEY, BILL_KEY, 15, 15]);
        assert.match(dataQuery.sql, /ORDER BY p\.invoice_date DESC,p\.doc_id,p\.rownumber NULLS LAST,p\.raw_row::text NULLS LAST/);
        assert.doesNotMatch(dataQuery.sql, /SUM\(|ABS\(|invoice_amt::float/);
    } finally { pool.query = original; }
});

test('Bill payment controller keeps authentication actor server-side and hides database details', async () => {
    const original = pool.query;
    let reads = 0;
    const result = {};
    const res = { status(value) { result.status = value; return this; }, json(value) { result.body = value; return this; } };
    pool.query = async () => { reads += 1; throw new Error('private SQL connection fields'); };
    try {
        await billPayments({ user: { role: 'user' }, query: { role: 'super_admin', customerId: CUSTOMER_KEY, billId: BILL_KEY } }, res);
        assert.equal(result.status, 403);
        assert.equal(reads, 0);
        await billPayments({ user: CEO, query: { customerId: CUSTOMER_KEY, billId: BILL_KEY } }, res);
        assert.equal(result.status, 500);
        assert.deepEqual(result.body, { message: 'Customer details could not be loaded. Try again.' });
    } finally { pool.query = original; }
});

test('PostgreSQL voucher fixture excludes other customers and fiscal bills, preserves alias rows and fixed pages', {
    skip: process.env.CUSTOMER_PAYMENTS_PG_TEST !== '1',
}, async () => {
    const original = pool.query;
    const readQuery = original.bind(pool);
    const fixtures = `WITH
        fixture_customers(unique_customer_id) AS (VALUES ('25/C-1'),('25/OTHER'),('26/C-1')),
        fixture_bill_net(unique_customer_id,unique_bill_id) AS (VALUES
            ('25/C-1','2026/25/B-1'),('25/C-1','2026/25/B-1'),
            ('25/OTHER','2026/25/OTHER'),('26/C-1','2026/26/B-1')),
        fixture_collections AS (
            SELECT (jsonb_populate_record(NULL::payments.v_collections,
                jsonb_build_object('unique_customer_id','25/C-1','unique_bill_id','2026/25/B-1',
                    'invoice_no','B-1','invoice_date','2026-09-01','branch_code','CURRENT',
                    'doc_id',CASE WHEN i<=2 THEN 'V-01' ELSE 'V-'||lpad(i::text,2,'0') END,
                    'rownumber',1,'invoice_amt',CASE WHEN i=1 THEN -300.25 ELSE 100 END,
                    'cash',NULL,'cn',CASE WHEN i=1 THEN -300.25 ELSE NULL END,
                    'raw_row',jsonb_build_object('Branch',CASE WHEN i=1 THEN 'ALIAS-A' ELSE 'ALIAS-B' END,
                        'Doc_Id',CASE WHEN i<=2 THEN 'V-01' ELSE 'V-'||lpad(i::text,2,'0') END)))).*
              FROM generate_series(1,31) i
            UNION ALL
            SELECT (jsonb_populate_record(NULL::payments.v_collections,
                jsonb_build_object('unique_customer_id',c,'unique_bill_id',b,
                    'invoice_no','B-1','invoice_date','2026-09-01','doc_id','DO-NOT-EXPOSE',
                    'invoice_amt',999999,'raw_row','{}'::jsonb))).*
              FROM (VALUES ('25/OTHER','2026/25/B-1'),('26/C-1','2026/26/B-1'),
                           ('25/C-1','2025/25/B-1')) other(c,b)
        )`;
    try {
        pool.query = async (sql, params) => readQuery(fixtures + sql
            .replaceAll('FROM payments.v_collections p', 'FROM fixture_collections p')
            .replaceAll('FROM payments.v_bill_net b', 'FROM fixture_bill_net b')
            .replaceAll('FROM crm.customers c', 'FROM fixture_customers c'), params);
        const first = await customerBillPayments({ user: CEO, uniqueCustomerId: CUSTOMER_KEY, uniqueBillId: BILL_KEY });
        const second = await customerBillPayments({ user: CEO, uniqueCustomerId: CUSTOMER_KEY, uniqueBillId: BILL_KEY, page: 2 });
        const third = await customerBillPayments({ user: CEO, uniqueCustomerId: CUSTOMER_KEY, uniqueBillId: BILL_KEY, page: 3 });
        assert.deepEqual(first.pagination, { page: 1, perPage: 15, total: 31, pages: 3 });
        assert.equal(first.rows.length, 15);
        assert.equal(second.rows.length, 15);
        assert.equal(third.rows.length, 1);
        const all = [...first.rows, ...second.rows, ...third.rows];
        assert.equal(new Set(all.map((row) => row.row_key)).size, 31, 'source branch aliases retain separate display identities');
        assert.equal(all.filter((row) => row.doc_id === 'V-01').length, 2, 'equal voucher numbers on separate source aliases stay distinct');
        assert.equal(first.rows[0].invoice_amt, '-300.25');
        assert.equal(first.rows[0].cash, null);
        assert.equal(first.rows[0].cn, '-300.25');
        assert.ok(all.every((row) => !('raw_row' in row)));
        assert.ok(all.every((row) => row.doc_id !== 'DO-NOT-EXPOSE'));
        await assert.rejects(customerBillPayments({ user: CEO, uniqueCustomerId: '25/OTHER', uniqueBillId: BILL_KEY }), { status: 404 });
    } finally { pool.query = original; }
});

/* ── Customer-level quantity, weight/carat and payment mix ─────────────── */

test('Customer 360 reports jewellery quantity, weight and carat with sold and returned kept apart', async () => {
    const original = pool.query;
    const mock = mockProfileQueries();
    pool.query = mock.query;
    try {
        const data = await customerOverview({ user: CEO, uniqueCustomerId: CUSTOMER_KEY });
        assert.equal(data.item_summary.gross_pieces, 2);
        assert.equal(data.item_summary.return_pieces, 1);
        // Netting sold against returned into one figure is exactly the error
        // this split exists to prevent.
        assert.equal(data.item_summary.gross_weight, 12.5);
        assert.equal(data.item_summary.return_weight, 4);
        // An unreported measure stays null, and the row says how many lines
        // were missing it, so "no data" is never rendered as zero carats.
        assert.equal(data.item_summary.gross_diamond_weight, null);
        assert.equal(data.item_summary.diamond_weight_missing_lines, 3);
        const itemQuery = mock.calls.find((call) => /AS line_count/.test(call.sql));
        assert.deepEqual(itemQuery.params, [CUSTOMER_KEY], 'item totals are scoped to this exact customer key');
    } finally { pool.query = original; }
});

test('Payment-method mix sums only reported figures and leaves an unreported mode unknown', async () => {
    const original = pool.query;
    pool.query = mockProfileQueries({ bills: [
        { unique_bill_id: 'b1', cash: 100.5, upi: null, cc: 0 },
        { unique_bill_id: 'b2', cash: 50.25, upi: null, cc: null },
    ] }).query;
    try {
        const data = await customerOverview({ user: CEO, uniqueCustomerId: CUSTOMER_KEY });
        const mode = (key) => data.payment_mix.find((row) => row.key === key);
        assert.equal(mode('cash').amount, 150.75);
        assert.equal(mode('cash').reported_bills, 2);
        // No bill reported UPI: unknown, not zero.
        assert.equal(mode('upi').amount, null);
        assert.equal(mode('upi').reported_bills, 0);
        // A reported zero is a real zero and must stay distinct from unknown.
        assert.equal(mode('cc').amount, 0);
        assert.equal(mode('cc').reported_bills, 1);
    } finally { pool.query = original; }
});

test('Incomplete financial coverage withholds quantity, weight and payment mix instead of showing zeros', async () => {
    const original = pool.query;
    pool.query = mockProfileQueries({
        coverage: { state: 'covered', active_since: '2026-01-01', financial_to: '2026-09-11',
            financial_expected_days: 254, financial_payments_days: 3, financial_sales_days: 3 },
        bills: [], lifetime: { total_bills: 0 },
    }).query;
    try {
        const data = await customerOverview({ user: CEO, uniqueCustomerId: CUSTOMER_KEY });
        assert.equal(data.source_quality.financial_amount_basis, 'unknown');
        assert.equal(data.item_summary, null);
        assert.equal(data.payment_mix, null);
    } finally { pool.query = original; }
});

test('The profile response ships one canonical page of bills, not the whole history', async () => {
    const original = pool.query;
    const many = Array.from({ length: 40 }, (_, index) => ({ unique_bill_id: `b${index}`, net_amt: 100 }));
    pool.query = mockProfileQueries({ bills: many, lifetime: { total_bills: 40, lifetime_net: 4000 } }).query;
    try {
        const data = await customerOverview({ user: CEO, uniqueCustomerId: CUSTOMER_KEY });
        assert.equal(data.bills.length, 15);
        assert.deepEqual(data.bills_pagination, { page: 1, perPage: 15, total: 40, pages: 3 });
        // The summary still counts every bill — paging the payload must not
        // change what the customer is reported to have bought.
        assert.equal(data.lifetime.total_bills, 40);
    } finally { pool.query = original; }
});

test('Bill items flag returns explicitly while keeping the source signs', async () => {
    const original = pool.query;
    pool.query = async (sql) => {
        if (/FROM payments\.v_bill_net b\s+WHERE b\.unique_customer_id=\$1 AND b\.unique_bill_id=\$2/.test(sql)) {
            return { rows: [{ unique_bill_id: BILL_KEY }] };
        }
        if (/COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 2 }] };
        return { rows: [
            { tagid: 'T1', qty: 1, finalsalepricewithtax: 500, is_return: false },
            { tagid: 'T1', qty: -1, finalsalepricewithtax: -500, is_return: true },
        ] };
    };
    try {
        const result = await customerBillItems({ user: CEO, uniqueCustomerId: CUSTOMER_KEY, uniqueBillId: BILL_KEY });
        assert.equal(result.rows[1].is_return, true);
        assert.equal(result.rows[1].qty, -1, 'return quantity keeps its source sign');
        assert.equal(result.rows[1].finalsalepricewithtax, -500);
        assert.match(result.definitions.sign_basis, /never shown as a positive sale/);
    } finally { pool.query = original; }
});
