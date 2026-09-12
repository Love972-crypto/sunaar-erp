import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { customerCallOpportunities, latestCallEvents } from '../src/services/customerCallOpportunities.service.js';

const CEO = { role: 'super_admin' };
const sourceCoverage = { state: 'covered', financial_to: '2026-09-11' };
const profile = { identity: { branch_id: 25, customer_id: 'C-1' }, bills: [], lifetime: { last_purchase: '2026-09-10' } };
const evidence = { active_since: '2026-01-01', last_purchase: '2026-05-11', expected_days: 124, payments_days: 124, sales_days: 124 };
const account = { source_record_key: 'life', _branch_id: 25, customer_id: 'C-1', scheme_account_no: 'A-1',
    enrollment_date: '2026-01-05', seen_now: true, is_actionable: true, maturity_type: 'OPEN', group_status: 'ACTIVE',
    current_call_task_id: '101', current_call_cycle_month: '2026-09', current_call_status: 'pending', call_editable: true,
    pending_installments: 2, installment_amount: 1000, draw_date: '2026-09-13', draw_no: 9, maturity_date: '2026-09-15' };
const readWith = async (options = {}, rows = [evidence]) => {
    const original = pool.query;
    const calls = [];
    pool.query = async (sql, params) => { calls.push({ sql, params }); return { rows }; };
    try { return { value: await customerCallOpportunities({ user: CEO, profile, sourceCoverage, ...options }), calls }; }
    finally { pool.query = original; }
};
test.after(async () => { await pool.end(); });

test('call opportunity adapter guards CEO and customer identity before reading', async () => {
    const original = pool.query;
    let reads = 0;
    pool.query = async () => { reads += 1; return { rows: [] }; };
    try {
        for (const role of [undefined, 'admin', 'branch_manager', 'user']) {
            await assert.rejects(customerCallOpportunities({ user: { role }, profile }), { status: 403 });
        }
        for (const identity of [{}, { branch_id: 2147483648, customer_id: 'C' }, { branch_id: 25, customer_id: '   ' }]) {
            await assert.rejects(customerCallOpportunities({ user: CEO, profile: { identity } }), { status: 400 });
        }
        assert.equal(reads, 0);
    } finally { pool.query = original; }
});

test('inactivity uses positive-purchase interval, not legacy return-only latest document or lifetime coverage', async () => {
    const { value, calls } = await readWith();
    assert.equal(value.coverage.inactivity_complete, true);
    const item = value.items.find((row) => row.reason === 'shopping_inactivity');
    assert.equal(item.context.last_purchase, '2026-05-11');
    assert.equal(item.context.band, '3_months');
    assert.equal(item.action, undefined);
    assert.equal(item.source_label, 'Recorded purchase history');
    assert.deepEqual(calls[0].params, [25, 'C-1', '25/C-1', '2026-09-11']);
    assert.match(calls[0].sql, /v\.gross_invoice_amt>0/);
    assert.doesNotMatch(calls[0].sql, /\b(INSERT|UPDATE|DELETE|CREATE|ALTER)\b/);
    assert.ok(value.omissions.some((row) => row.code === 'rollout_not_configured'));
    for (const row of [{ ...evidence, sales_days: 123 }, { ...evidence, last_purchase: null, expected_days: 0 }]) {
        const { value: partial } = await readWith({}, [row]);
        assert.equal(partial.coverage.inactivity_complete, false);
        assert.equal(partial.items.some((entry) => entry.reason === 'shopping_inactivity'), false);
    }
});

test('missing active showroom/customer source is unavailable, registered-not-trading is explicitly omitted', async () => {
    const { value: missing } = await readWith({}, []);
    assert.equal(missing.mode, 'unavailable');
    assert.equal(missing.source_warnings[0].code, 'customer_source_unavailable');
    const { value: registered } = await readWith({}, [{ active_since: null }]);
    assert.equal(registered.mode, 'suggestions');
    assert.deepEqual(registered.items, []);
    assert.ok(registered.omissions.some((row) => row.code === 'branch_not_trading'));
});

test('existing links are source-specific; draw and maturity cannot masquerade as collection saves', async () => {
    const { value } = await readWith({ accounts: [account], occasions: { birthday: '1990-09-13', anniversary: '2010-09-13' } });
    const collection = value.items.find((row) => row.reason === 'kitty_collection');
    assert.deepEqual(collection.action, { kind: 'scheme_call', label: 'Open scheme call', href: '/crm/scheme-calling?taskId=101' });
    for (const reason of ['draw_reminder', 'maturity', 'shopping_inactivity']) {
        assert.equal(value.items.find((row) => row.reason === reason)?.action, undefined);
    }
    const occasions = value.items.filter((row) => row.reason === 'occasion');
    assert.equal(occasions.length, 1);
    assert.equal(occasions[0].action.href, '/crm/celebrations?branchId=25&custId=C-1&from=2026-09-13&to=2026-09-13');
    const { value: wished } = await readWith({ occasions: { birthday: '1990-09-13' }, activity: [
        { id: 'celebration:2', kind: 'celebration', celebration_date: '2026-09-13', status: 'wished' },
    ] });
    assert.equal(wished.items.some((row) => row.reason === 'occasion'), false);
});

test('latest event tie uses numeric IDs; historical callback remains read-only and resolved events supersede it', async () => {
    const event = { kind: 'scheme_call', task_id: '90', cycle_month: '2026-08', source_key: 'life', source_active: true,
        occurred_at: '2026-09-10T10:00:00Z', follow_up_date: '2026-09-11' };
    const old = { ...event, id: 'scheme:9', status: 'payment_promised' };
    const resolved = { ...event, id: 'scheme:10', status: 'paid_resolved' };
    assert.deepEqual(latestCallEvents([resolved, old]), [resolved]);
    const { value } = await readWith({ accounts: [account], activity: [old] });
    const callback = value.items.find((row) => row.reason === 'callback');
    assert.equal(callback.context.editable, false);
    assert.deepEqual(callback.action, { kind: 'scheme_call', label: 'View call record', href: '/crm/scheme-calling?taskId=90' });
    const { value: settled } = await readWith({ accounts: [account], activity: [old, resolved] });
    assert.equal(settled.items.some((row) => row.reason === 'callback'), false);
});

test('business date fallback uses IST at the UTC day boundary', async () => {
    const { value, calls } = await readWith({ sourceCoverage: { state: 'covered' }, now: new Date('2026-09-10T20:00:00Z') });
    assert.equal(value.as_of, '2026-09-11');
    assert.equal(calls[0].params[3], '2026-09-11');
});

test('same-task resolution survives later no-answer without reviving a prior-cycle callback', async () => {
    const base = { kind: 'scheme_call', source_key: 'life', source_active: true };
    const history = [
        { ...base, id: 'scheme:1', task_id: '90', cycle_month: '2026-08', occurred_at: '2026-08-31T10:00:00Z', status: 'payment_promised', follow_up_date: '2026-09-11' },
        { ...base, id: 'scheme:2', task_id: '101', cycle_month: '2026-09', occurred_at: '2026-09-10T10:00:00Z', status: 'paid_resolved' },
        { ...base, id: 'scheme:3', task_id: '101', cycle_month: '2026-09', occurred_at: '2026-09-11T10:00:00Z', status: 'no_answer' },
    ];
    const { value } = await readWith({ accounts: [{ ...account, current_call_status: 'no_answer' }], activity: history });
    assert.equal(value.items.some((row) => row.reason === 'callback'), false);
    const { value: freshPromise } = await readWith({ accounts: [{ ...account, current_call_status: 'payment_promised', current_follow_up_date: '2026-09-12' }],
        activity: [...history, { ...base, id: 'scheme:4', task_id: '101', cycle_month: '2026-09', occurred_at: '2026-09-11T11:00:00Z', status: 'payment_promised', follow_up_date: '2026-09-12' }] });
    const callbacks = freshPromise.items.filter((row) => row.reason === 'callback');
    assert.equal(callbacks.length, 1);
    assert.equal(callbacks[0].source.task_id, '101');
});

test('PostgreSQL Date timestamps retain milliseconds before numeric event tie-breaks', () => {
    const base = { kind: 'scheme_call', task_id: '101' };
    const earlier = { ...base, id: 'scheme:999', occurred_at: new Date('2026-09-11T10:00:00.100Z'), status: 'payment_promised' };
    const later = { ...base, id: 'scheme:1', occurred_at: new Date('2026-09-11T10:00:00.900Z'), status: 'paid_resolved' };
    assert.deepEqual(latestCallEvents([later, earlier]), [later]);
});

test('retained-account callback and next-month occasion actions accurately describe record access', async () => {
    const { value } = await readWith({ accounts: [{ ...account, seen_now: false, is_actionable: false }], activity: [
        { kind: 'scheme_call', id: 'scheme:4', task_id: '101', source_key: 'life', source_active: true,
            cycle_month: '2026-09', status: 'payment_promised', occurred_at: '2026-09-10T10:00:00Z', follow_up_date: '2026-09-11' },
    ] });
    const callback = value.items.find((row) => row.reason === 'callback');
    assert.equal(callback.context.editable, false);
    assert.equal(callback.action.label, 'View call record');
    const { value: nextMonth } = await readWith({ sourceCoverage: { ...sourceCoverage, financial_to: '2026-09-30' }, occasions: { birthday: '1990-10-02' } });
    const occasion = nextMonth.items.find((row) => row.reason === 'occasion');
    assert.equal(occasion.action.label, 'View upcoming occasion');
    assert.match(occasion.action.href, /from=2026-10-02&to=2026-10-02/);
});

test('PostgreSQL inactivity fixture proves exact ownership, positive purchase and gap-aware coverage without writes', {
    skip: process.env.CUSTOMER_CALL_POLICY_PG_TEST !== '1',
}, async () => {
    const { calls } = await readWith();
    const fixtures = `WITH fixture_branches(id,code,active_since,is_active) AS (
        VALUES (25,'FULL',DATE '2026-01-01',TRUE),(26,'GAP',DATE '2026-01-01',TRUE),
        (27,'REGISTERED',NULL::date,TRUE),(28,'INACTIVE',DATE '2026-01-01',FALSE),
        (29,'FUTURE',DATE '2026-10-01',TRUE),(30,'NONE',DATE '2026-01-01',TRUE)
    ),fixture_customers(branch_id,cust_id) AS (SELECT id,'C-1'::text FROM fixture_branches),
    fixture_bills(_branch_id,unique_customer_id,bill_first_date,gross_invoice_amt) AS (
        VALUES (25,'25/C-1',DATE '2026-05-11',1000),(25,'25/C-1',DATE '2026-09-10',0),
        (25,'25/OTHER',DATE '2026-09-11',500),(26,'26/C-1',DATE '2026-05-11',1000),
        (25,'25/C-1',DATE '2025-12-20',500),(29,'29/C-1',DATE '2026-11-01',1000)
    ),fixture_payments(branch_code,invoice_date) AS (
        SELECT code,day::date FROM fixture_branches CROSS JOIN generate_series(DATE '2026-05-11',DATE '2026-09-11',INTERVAL '1 day') day
    ),fixture_sales(branch_code,sale_date) AS (
        SELECT branch_code,invoice_date FROM fixture_payments WHERE NOT (branch_code='GAP' AND invoice_date=DATE '2026-09-01')
    )`;
    const sql = fixtures + calls[0].sql.replaceAll('core.v_active_branches', 'fixture_branches')
        .replaceAll('payments.v_bill_net', 'fixture_bills').replaceAll('crm.customers', 'fixture_customers')
        .replaceAll('payments.branch_day_sync', 'fixture_payments').replaceAll('sales.branch_day_sync', 'fixture_sales');
    const client = await pool.connect();
    try {
        await client.query('BEGIN READ ONLY');
        const get = async (id, cust = 'C-1') => (await client.query(sql, [id, cust, `${id}/${cust}`, '2026-09-11'])).rows;
        const [full] = await get(25);
        assert.equal(full.last_purchase, '2026-05-11');
        assert.equal(full.expected_days, 124);
        assert.equal(full.payments_days, 124);
        assert.equal(full.sales_days, 124);
        const [gap] = await get(26);
        assert.equal(gap.sales_days, 123);
        for (const id of [27, 29, 30]) {
            const [row] = await get(id);
            assert.equal(row.last_purchase, null);
            assert.equal(row.expected_days, 0);
        }
        assert.deepEqual(await get(28), []);
        assert.deepEqual(await get(25, 'OTHER'), []);
    } finally { await client.query('ROLLBACK'); client.release(); }
});
