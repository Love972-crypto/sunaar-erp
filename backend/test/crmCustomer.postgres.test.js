import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import {
    buildCustomerScope, customerBill, customerCoverage, directory, directoryClock, directoryOptions, INACTIVE_SHOWROOM_MESSAGE, relatedRecords,
} from '../src/services/crmCustomer.service.js';
import {
    callingContext, customerProfile, CUSTOMER_FINANCIAL_SUMMARY_ROLES, CUSTOMER_FINANCIAL_SUMMARY_SCOPES,
} from '../src/services/crmInsights.service.js';
import { customerMis, customerMisBills } from '../src/services/crmCustomerMis.service.js';
import {
    calendarMonthsBefore, classifyInactivity, INACTIVITY_BUCKETS, inactivityBucketSql, PURCHASE_SUMMARY_FIELDS, todayIST,
} from '../src/services/customerPurchaseHistory.service.js';
import {
    BILL_NET_REFRESH_FLAG, BILL_NET_STALE_AFTER_MS, billNetFreshnessFromNote, refreshAnalyticsCache,
} from '../src/services/paymentsStorage.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';
import { resetLinkOverrideCache } from '../src/services/crmLinkOverrides.service.js';

const owner = { role: 'super_admin' };
const pick = (row, fields) => Object.fromEntries(fields.map((field) => [field, row[field]]));
const LIFETIME_FIELDS = ['total_bills', 'lifetime_gross', 'lifetime_return', 'lifetime_net', 'first_purchase', 'last_purchase'];
const cents = (value) => Math.round(Number(value) * 100);
const withQueries = async (query, work) => {
    const original = pool.query;
    pool.query = query;
    try { return await work(); } finally { pool.query = original; }
};

/* Independent next-occurrence rule for expectations (29-Feb → 28-Feb in non-leap years). */
const occurrenceOn = (date, year) => {
    const [, month, day] = date.split('-').map(Number);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const observed = month === 2 && day === 29 && !leap ? 28 : day;
    return `${year}-${String(month).padStart(2, '0')}-${String(observed).padStart(2, '0')}`;
};
const nextOccurrence = (date, asOf) => {
    const year = Number(asOf.slice(0, 4));
    const same = occurrenceOn(date, year);
    return same >= asOf ? same : occurrenceOn(date, year + 1);
};
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/* ─── Offline contracts (stubbed pool; no database) ─────────────────── */

test('customer profile validates the key before any query; a viewer outside the policy is refused', async () => {
    await withQueries(() => { throw new Error('Invalid input reached the database'); }, async () => {
        for (const uniqueCustomerId of [undefined, '', '../x', '7/', '0/0012', '07/0012', 'x/0012', 70012, `7/${'1'.repeat(249)}`]) {
            await assert.rejects(customerProfile({ user: owner, uniqueCustomerId }), { status: 400 }, String(uniqueCustomerId));
        }
        await assert.rejects(customerProfile({ uniqueCustomerId: '7/0012' }), { status: 403 }, 'no viewer, no query');
    });
});

test('a profile outside the Customer 360 policy runs no query; an unknown customer runs exactly one identity query with an explicit projection', async () => {
    const calls = [];
    await withQueries(async (sql, params) => { calls.push({ sql, params }); return { rows: [] }; }, async () => {
        // OQ-05 (W8-04): the six staff roles are inside the policy; inventory is not.
        await assert.rejects(customerProfile({ user: { role: 'inventory', branch_ids: [8, 8, 0] }, uniqueCustomerId: '7/0012' }), { status: 403 });
        assert.equal(calls.length, 0);
        assert.equal(await customerProfile({ user: owner, uniqueCustomerId: '7/0012' }), null);
    });
    assert.equal(calls.length, 1);
    assert.match(calls[0].sql, /FROM crm\.v_customers c/);
    assert.doesNotMatch(calls[0].sql, /c\.\*/);
    for (const hidden of ['address', 'gst_no', 'marital_status', 'raw_row']) assert.doesNotMatch(calls[0].sql, new RegExp(hidden));
    assert.match(calls[0].sql, /c\.unique_customer_id = \$1\s+AND TRUE/);
    assert.deepEqual(calls[0].params, ['7/0012']);
});

test('a failing category query leaves the profile loaded with sections.category_mix failed and NUMERIC strings intact', async () => {
    const calls = [];
    const originalWarn = console.warn;
    console.warn = () => {};
    let profile;
    try {
        profile = await withQueries(async (sql, params) => {
            calls.push({ sql, params });
            if (/FROM crm\.v_customers c/.test(sql)) return { rows: [{ id: 1, unique_customer_id: '7/0012', customer_id: '0012', branch_id: 7, created_date: '2024-04-02' }] };
            if (/AS total_bills/.test(sql)) return { rows: [{ total_bills: 2, lifetime_gross: '100.10', lifetime_return: '0.00', lifetime_net: '100.10' }] };
            if (/AS cat\b/.test(sql)) throw new Error('Synthetic slow category mix');
            if (/customer_keys AS/.test(sql)) return { rows: [{ unique_customer_id: '7/0012', eligible_bill_count: 1, eligible_net: '100.10', last_qualifying_purchase: '2025-05-10' }] };
            if (/payments\.system_flags/.test(sql)) return { rows: [] };
            if (/AS accounts_total/.test(sql)) return { rows: [{ accounts_total: 0, accounts_active: 0, accounts_closed: 0, accounts_in_latest_snapshot: 0, latest_snapshot_at: null }] };
            if (/open_tasks AS/.test(sql)) return { rows: [{ open_tasks: 0, overdue_tasks: 0, next_task_due_at: null }] };
            if (/next_scheme_follow_up_date/.test(sql)) return { rows: [{ next_scheme_follow_up_date: null }] };
            if (/branch_heal_queue/.test(sql)) return { rows: [{ active_since: '2022-04-01', coverage_gap: false }] };
            if (/crm\.next_occurrence/.test(sql)) return { rows: [{ next_birthday: null, next_anniversary: null, next_occasion_date: null, next_occasion_type: null, days_until: null }] };
            if (/AS sale_bills_total/.test(sql)) return { rows: [{ sale_bills_total: 1 }] };
            if (/AS documents_total/.test(sql)) return { rows: [{ documents_total: 2 }] };
            if (/AS shared_mobile_records/.test(sql)) return { rows: [{ shared_mobile_records: 0 }] };
            throw new Error(`Unexpected query: ${sql}`);
        }, () => customerProfile({ user: owner, uniqueCustomerId: '7/0012' }));
    } finally {
        console.warn = originalWarn;
    }
    assert.deepEqual(profile.sections, {
        lifetime: 'ok', purchase_history: 'ok', category_mix: 'failed', kitty: 'ok', follow_up: 'ok', segments: 'ok', occasions: 'ok',
        bills: 'ok', payments: 'ok', shared_mobile: 'ok',
    });
    assert.equal(profile.category_mix, null, 'a failed section is null, never an empty list or zero');
    assert.equal(profile.lifetime.lifetime_net, '100.10');
    assert.equal(profile.purchase_history.eligible_net, '100.10');
    assert.equal(profile.purchase_history.basis, 'observed_qualifying_mis_definition');
    assert.equal(profile.stale, true);
    assert.equal(profile.stale_reason, 'never_recorded');
    assert.equal(Object.hasOwn(profile, 'bills'), false, 'the profile summary never returns every bill');
    /* U202: with link storage the totals, the category mix and the eligible
       summary read the Bills section's effective set: source links without an
       override, plus current manual links. */
    const effective = /FROM payments\.v_bill_net v\s+WHERE v\.linked_unique_customer_id = \$1\s+AND NOT EXISTS \(SELECT 1 FROM crm\.customer_link_overrides ov[\s\S]+UNION ALL[\s\S]+FROM crm\.v_customer_link_current lo\s+JOIN payments\.v_bill_net v ON v\.unique_bill_id = lo\.entity_key\s+WHERE lo\.entity_type = 'bill' AND lo\.action = 'link' AND lo\.unique_customer_id = \$1/;
    const lifetimeSql = calls.find(({ sql }) => /AS total_bills/.test(sql)).sql;
    assert.match(lifetimeSql, effective);
    assert.doesNotMatch(calls.map(({ sql }) => sql).join('\n'), /::float/);
    assert.match(calls.find(({ sql }) => /AS cat\b/.test(sql)).sql, effective);
    assert.match(calls.find(({ sql }) => /customer_keys AS/.test(sql)).sql, /manual_bills AS/, 'the eligible summary applies the manual links too');
});

test('linked-bill totals follow the Customer 360 role scope, including open assigned CRM tasks', async () => {
    assert.deepEqual({ ...CUSTOMER_FINANCIAL_SUMMARY_SCOPES }, {
        super_admin: 'full_business', admin: 'full_business',
        branch_manager: 'authorized_showrooms', manager: 'authorized_showrooms', floor_manager: 'authorized_showrooms',
        user: 'own_and_assigned_customers',
    });
    assert.ok(Object.isFrozen(CUSTOMER_FINANCIAL_SUMMARY_SCOPES));
    assert.deepEqual([...CUSTOMER_FINANCIAL_SUMMARY_ROLES], Object.keys(CUSTOMER_FINANCIAL_SUMMARY_SCOPES));

    const identityRow = { customer_name: 'Synthetic customer', customer_id: '0012', branch_code: 'CHK', rso_name: 'Synthetic RSO' };
    const totalsRow = { total_bills: 1, lifetime_gross: '10.10', lifetime_return: '0.00', lifetime_net: '10.10', first_purchase: '2025-05-10', last_purchase: '2025-05-10' };
    const run = async (user, { tasksMissing = false } = {}) => {
        const calls = [];
        const result = await withQueries(async (sql, params) => {
            calls.push({ sql, params });
            if (/FROM crm\.v_customers c/.test(sql)) {
                if (tasksMissing && /crm\.customer_tasks/.test(sql)) {
                    throw Object.assign(new Error('relation "crm.customer_tasks" does not exist'), { code: '42P01' });
                }
                return { rows: [identityRow] };
            }
            if (/AS total_bills/.test(sql)) return { rows: [totalsRow] };
            /* U275: the eligible sale-bill summary and the freshness note. */
            if (/key_bill_states/.test(sql)) return { rows: [{ unique_customer_id: '7/0012', eligible_bill_count: 1, eligible_net: '10.10', last_qualifying_bill_id: null }] };
            if (/FROM payments\.system_flags/.test(sql)) return { rows: [] };
            throw new Error(`Unexpected query: ${sql}`);
        }, () => callingContext({ user, uniqueCustomerId: '7/0012' }));
        return { calls, result };
    };

    // An RSO employee without emp-code digits still reaches a customer through an open assigned task.
    const assignee = { role: 'user', account_type: 'employee', sub: 31, emp_code: 'RSO', branch_ids: [7] };
    const assigned = await run(assignee);
    assert.equal(assigned.result.access_scope, 'own_and_assigned_customers');
    assert.deepEqual(assigned.result.lifetime, totalsRow);
    assert.deepEqual(pick(assigned.result.purchase_history, ['status', 'eligible_bill_count', 'eligible_net', 'last_bill']),
        { status: 'ok', eligible_bill_count: 1, eligible_net: '10.10', last_bill: null });
    assert.deepEqual([assigned.result.stale, assigned.result.stale_reason], [true, 'never_recorded']);
    assert.deepEqual(assigned.calls[0].params, ['7/0012', [7], 31]);
    assert.match(assigned.calls[0].sql, /ct\.customer_id = c\.id\s+AND ct\.assigned_employee_id = \$3::int\s+AND ct\.task_state NOT IN \('completed', 'cancelled'\)/);
    assert.doesNotMatch(assigned.calls[0].sql, /rso_emp_code/);

    // With digits: ownership, scheme task and assigned task arms.
    const rso = await run({ ...assignee, emp_code: 'E42' });
    assert.deepEqual(rso.calls[0].params, ['7/0012', [7], 42, 31]);
    assert.match(rso.calls[0].sql, /c\.rso_emp_code = \$3::int/);
    assert.match(rso.calls[0].sql, /st\.rso_emp_code = \$3::int/);
    assert.match(rso.calls[0].sql, /ct\.assigned_employee_id = \$4::int/);

    // Before the workflow migration is applied, the assignment arm falls back instead of failing.
    const fallback = await run({ ...assignee, emp_code: 'E42' }, { tasksMissing: true });
    assert.equal(fallback.result.lifetime.lifetime_net, '10.10');
    assert.equal(fallback.calls.filter(({ sql }) => /FROM crm\.v_customers c/.test(sql)).length, 2);
    assert.deepEqual(fallback.calls[1].params, ['7/0012', [7], 42]);
    const tasksOnly = await run(assignee, { tasksMissing: true });
    assert.equal(tasksOnly.result, null);
    assert.equal(tasksOnly.calls.length, 1);

    // An admin account id is not an employee id; managers stay showroom-scoped; other roles see nothing.
    const adminAccount = await run({ role: 'user', account_type: 'admin', sub: 31, emp_code: 'E42', branch_ids: [7] });
    assert.deepEqual(adminAccount.calls[0].params, ['7/0012', [7], 42]);
    const floor = await run({ role: 'floor_manager', branch_ids: [7] });
    assert.equal(floor.result.access_scope, 'authorized_showrooms');
    assert.deepEqual(floor.result.lifetime, totalsRow);
    const vendor = await run({ role: 'vendor', branch_ids: [7] });
    assert.equal(vendor.result, null);
    assert.equal(vendor.calls.length, 0);
});

test('directory search, linked totals and the bills section read the deterministic bill link', async () => {
    const recent = new Date().toISOString();
    const calls = [];
    const keys = [
        { id: 1, unique_customer_id: '7/0012', branch_id: 7, customer_id: '0012', match_rank: 0, match_type: 'bill' },
        { id: 2, unique_customer_id: '7/', branch_id: 7, customer_id: '', match_rank: 2, match_type: 'text' },
    ];
    const respond = (failPurchaseHistory) => async (sql, params) => {
        calls.push({ sql, params });
        if (/segments AS/.test(sql)) return { rows: keys.map((row) => ({ ...row, total_count: 2, exact_count: 1 })) };
        if (/page_customers AS/.test(sql)) {
            return { rows: keys.map(({ match_rank: _rank, match_type: _type, ...row }) => ({ ...row, bill_count: row.id === 1 ? 2 : 0,
                created_date: '2024-04-02', history_active_since: '2022-04-01', coverage_gap: false,
                matched_bills: row.id === 1 ? [{ unique_bill_id: '2025/7/1949', fy: 2025, branch_code: 'CHK', invoice_no: '1949' }] : null })) };
        }
        if (/customer_keys AS/.test(sql)) {
            if (failPurchaseHistory) throw new Error('Synthetic purchase history failure');
            return { rows: [{ unique_customer_id: '7/0012', eligible_bill_count: 1, eligible_net: '99.50', excluded_bill_count: 1, ambiguous_bill_count: 1, payment_document_count: 3 }] };
        }
        if (/sales_bills AS/.test(sql)) return { rows: [] };
        if (/payments\.system_flags/.test(sql)) return { rows: [{ note: JSON.stringify({ at: recent, ok: true, last_success_at: recent }) }] };
        if (/FROM crm\.v_customers c\s+WHERE c\.unique_customer_id=\$1/.test(sql)) return { rows: [{ id: 1, branch_id: 7, customer_id: '0012', unique_customer_id: '7/0012' }] };
        return { rows: [] };
    };
    await withQueries(respond(false), async () => {
        const result = await directory({ user: owner, q: '1949' });
        const page = calls.find(({ sql }) => /segments AS/.test(sql));
        const display = calls.find(({ sql }) => /page_customers AS/.test(sql));
        assert.match(page.sql, /b\.invoice_no = \$\d+::text AND b\.linked_unique_customer_id IS NOT NULL/);
        assert.match(display.sql, /FROM payments\.v_bill_net b\s+WHERE b\.linked_unique_customer_id = ANY\(\$\d+::text\[\]\)/);
        assert.deepEqual(calls.find(({ sql }) => /customer_keys AS/.test(sql)).params, [['7/0012'], todayIST()], 'only valid page keys reach the purchase summary');
        assert.equal(result.rows[0].eligible_net, '99.50');
        assert.equal(result.rows[0].ambiguous_bill_count, 1);
        assert.equal(result.rows[0].first_qualifying_purchase, null);
        assert.equal(result.rows[0].matched_bills[0].fy, 2025);
        assert.deepEqual(pick(result.rows[1], PURCHASE_SUMMARY_FIELDS), Object.fromEntries(PURCHASE_SUMMARY_FIELDS.map((field) => [field, null])));
        assert.equal(result.rows[1].inactivity_bucket, null, 'no purchase summary: inactivity is unavailable, never guessed');
        assert.deepEqual(result.sections, { linked_bills: 'ok', purchase_history: 'ok', callbacks: 'ok', last_outcome: 'ok', unlinked_bill_matches: 'ok' });
        assert.equal(result.purchase_history_basis, 'observed_qualifying_mis_definition');
        assert.equal(result.stale, false);

        calls.length = 0;
        const bills = await relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'bills' });
        assert.match(calls[1].sql, /WHERE b\.linked_unique_customer_id=\$1/);
        assert.match(calls[2].sql, /WHERE b\.linked_unique_customer_id=\$1/);
        assert.equal(bills.stale, false);
        calls.length = 0;
        const kitty = await relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'kitty' });
        assert.equal(Object.hasOwn(kitty, 'stale'), false, 'Kitty snapshots do not come from the bill matview');
        assert.equal(calls.some(({ sql }) => /system_flags/.test(sql)), false);
    });
    assert.doesNotMatch(calls.map(({ sql }) => sql).join('\n'), /\bb\.unique_customer_id\b/);

    calls.length = 0;
    const originalWarn = console.warn;
    console.warn = () => {};
    try {
        await withQueries(respond(true), async () => {
            const degraded = await directory({ user: owner, q: 'Asha' });
            assert.deepEqual(degraded.sections, { linked_bills: 'ok', purchase_history: 'failed', callbacks: 'ok', last_outcome: 'ok', unlinked_bill_matches: 'ok' });
            assert.equal(degraded.rows[0].inactivity_bucket, null, 'a failed purchase summary leaves inactivity unavailable');
            assert.equal(degraded.rows[0].bill_count, 2);
            assert.equal(degraded.rows[0].eligible_net, null);
        });
    } finally {
        console.warn = originalWarn;
    }
});

test('bill freshness: a failed refresh, an old success or no record is stale; failure keeps the last success time', async () => {
    const now = Date.parse('2026-09-14T12:00:00Z');
    const note = (value) => JSON.stringify(value);
    assert.deepEqual(billNetFreshnessFromNote(null, now), { bills_as_of: null, stale: true, stale_reason: 'never_recorded' });
    assert.deepEqual(billNetFreshnessFromNote('not json', now), { bills_as_of: null, stale: true, stale_reason: 'never_recorded' });
    const within = new Date(now - BILL_NET_STALE_AFTER_MS + 60_000).toISOString();
    assert.deepEqual(billNetFreshnessFromNote(note({ at: within, ok: true, last_success_at: within }), now),
        { bills_as_of: within, stale: false, stale_reason: null });
    const older = new Date(now - 27 * 3600_000).toISOString();
    assert.deepEqual(billNetFreshnessFromNote(note({ at: older, ok: true, last_success_at: older }), now),
        { bills_as_of: older, stale: true, stale_reason: 'older_than_26h' });
    const hourAgo = new Date(now - 3600_000).toISOString();
    assert.deepEqual(billNetFreshnessFromNote(note({ at: new Date(now).toISOString(), ok: false, last_success_at: hourAgo }), now),
        { bills_as_of: hourAgo, stale: true, stale_reason: 'refresh_failed' });
    assert.equal(billNetFreshnessFromNote(note({ at: '2026-09-14T17:29:59.123456+05:30', ok: true, last_success_at: '2026-09-14T17:29:59.123456+05:30' }), now).bills_as_of,
        '2026-09-14T11:59:59.123Z', 'PostgreSQL timestamptz JSON with microseconds parses');

    const calls = [];
    const originalError = console.error;
    const originalWarn = console.warn;
    console.error = () => {};
    console.warn = () => {};
    try {
        await withQueries(async (sql, params) => {
            calls.push({ sql, params });
            if (/REFRESH MATERIALIZED VIEW/.test(sql)) throw new Error('Synthetic refresh failure');
            return { rows: [] };
        }, () => refreshAnalyticsCache({ force: true }));
    } finally {
        console.error = originalError;
        console.warn = originalWarn;
    }
    const records = calls.filter(({ sql }) => /INSERT INTO payments\.system_flags/.test(sql));
    assert.equal(records.length, 1);
    assert.deepEqual(records[0].params, [BILL_NET_REFRESH_FLAG, false]);
    assert.match(records[0].sql, /ELSE \(f\.note::jsonb ->> 'last_success_at'\)::timestamptz/);
});

/* ─── Real SQL on a disposable loopback database ─────────────────────── */

// Guard: an empty loopback sunaar_c360_test_* database named by CUSTOMER_360_TEST_URL.
const disposable = await requireDisposableUrl('CUSTOMER_360_TEST_URL', /^sunaar_c360_test_[a-z0-9_]+$/);
const sqlFile = async (relative) => fs.readFile(new URL(relative, import.meta.url), 'utf8');

const SEED_SQL = `
    INSERT INTO core.branches (id, code, name, is_active) VALUES
        (7, 'CHK', 'Synthetic showroom seven', TRUE),
        (8, 'DLK', 'Synthetic showroom eight', TRUE),
        (12, 'CLS', 'Synthetic closed showroom', FALSE);
    UPDATE core.branches SET opened_on = '2022-04-01';
    INSERT INTO hr.employees (id, emp_code, full_name) VALUES (31, 'RSO', 'Synthetic assigned employee');
    -- Duplicate names, a shared mobile and leading zeros ('0012' vs '12') stay separate customers.
    INSERT INTO crm.customers (branch_id, cust_id, name, address, mobile, email, gst_no, marital_status, rso_name, rso_emp_code, created_date, birthday, anniversary) VALUES
        (7, '0012', 'Asha Synthetic', 'Synthetic street 1', '9000000001', 'asha@example.invalid', 'GSTSYNTHETIC12', 'married', 'Synthetic RSO', 77, '2024-04-02', '1985-03-10', NULL),
        (7, '12', 'Asha Synthetic', NULL, '9000000001', NULL, NULL, NULL, 'Synthetic RSO', 77, '2024-04-02', NULL, NULL),
        (7, '99', 'Ravi Synthetic', NULL, '9000000099', NULL, NULL, NULL, 'Other RSO', 88, '2024-04-03', NULL, NULL),
        (8, '0012', 'Delhi Synthetic', NULL, '9000000081', NULL, NULL, NULL, 'Delhi RSO', 66, '2024-04-04', NULL, NULL),
        -- W3-05: one customer with an event of every kind, a corrected birthday and a 29-Feb anniversary.
        (7, '0077', 'Meera Fixture', NULL, '9000000077', NULL, NULL, NULL, 'Synthetic RSO', 77, '2025-01-15', '1990-08-16', '2016-02-29');
    UPDATE crm.customers SET corrected_birthday = '1990-08-15', dates_corrected_by = 31, dates_corrected_by_name = 'Synthetic manager',
        dates_corrected_at = '2026-09-01 10:30:00+05:30' WHERE unique_customer_id = '7/0077';
    INSERT INTO sales.transactions (sale_date, code, invno, tagid, qty, finalsalepricewithtax, _branch_id, _main_category, rsoname) VALUES
        ('2024-11-11', 'CHK', '1949', 'T-FY24', 1, 4500, 7, 'gold-plain', 'Synthetic RSO-77'),       -- invoice 1949 in FY 2024 for 7/12
        ('2025-05-10', 'CHK', '1001', 'T-A', 1, 10000, 7, 'diamond-jewellery', 'Synthetic RSO-77'),  -- (a) normal bill
        ('2025-06-01', 'CHK', '1002', 'T-B', 1, 5000, 7, 'gold-plain', 'Synthetic RSO-77'),          -- (b) fully returned
        ('2025-06-05', 'CHK', '1002', 'T-B', -1, -5000, 7, 'gold-plain', 'Synthetic RSO-77'),
        ('2025-08-01', 'CHK', '1004', 'T-D1', 1, 3000, 7, 'gold-plain', 'Synthetic RSO-77'),         -- (d) return line with a positive price
        ('2025-08-01', 'CHK', '1004', 'T-D2', 1, 1000, 7, 'pjws', 'Synthetic RSO-77'),
        ('2025-08-03', 'CHK', '1004', 'T-D2', -1, 1000, 7, 'pjws', 'Synthetic RSO-77'),
        ('2025-09-01', 'CHK', '1005', 'T-E', 1, 700, 7, 'others', 'Synthetic RSO-77'),               -- (e) sales only, no document
        ('2025-10-01', 'CHK', '1949', 'T-X', 1, 1500, 7, 'gold-plain', 'Synthetic RSO-77'),          -- ambiguous: 0012 and 99
        ('2025-11-01', 'CHK', '1006', 'T-F', 1, 800, 7, 'gold-plain', 'Synthetic RSO-77'),           -- blank customer id
        ('2025-10-02', 'DLK', '1949', 'T-Y', 1, 2500, 8, 'gold-plain', 'Delhi RSO-66'),              -- invoice 1949 at another showroom
        ('2026-04-15', 'CHK', '1949', '0007', 1, 100, 7, 'gold-plain', 'Synthetic RSO-77'),          -- Meera: invoice 1949 again in FY 2026, leading-zero tag
        ('2025-06-10', 'CHK', '2002', 'T-P1', 1, 200, 7, 'diamond-jewellery', 'Synthetic RSO-77'),   -- Meera: 2 sale lines + 1 return line
        ('2025-06-10', 'CHK', '2002', 'T-P2', 1, 50, 7, 'pjws', 'Synthetic RSO-77'),
        ('2025-06-20', 'CHK', '2002', 'T-P2', -1, -50, 7, 'pjws', 'Synthetic RSO-77'),
        ('2025-07-01', 'CHK', '2003', 'T-R', 1, 80, 7, 'gold-plain', 'Synthetic RSO-77'),            -- Meera: fully returned
        ('2025-07-03', 'CHK', '2003', 'T-R', -1, -80, 7, 'gold-plain', 'Synthetic RSO-77');
    INSERT INTO payments.collections (invoice_date, code, invoice_no, doc_id, customer_id, cut_name, rso_name, invoice_amt, cash, cn, adv, upi, _branch_id) VALUES
        ('2024-11-11', 'CHK', '1949', 'D-FY24', '12', 'Asha Synthetic', 'Synthetic RSO-77', 4500, 4500, NULL, NULL, NULL, 7),
        ('2025-05-10', 'CHK', '1001', 'D-A', '0012', 'Asha Synthetic', 'Synthetic RSO-77', 10000, 10000, NULL, NULL, NULL, 7),
        ('2025-06-01', 'CHK', '1002', 'D-B1', '0012', 'Asha Synthetic', 'Synthetic RSO-77', 5000, 5000, NULL, NULL, NULL, 7),
        ('2025-06-05', 'CHK', '1002', 'D-B2', '0012', 'Asha Synthetic', 'Synthetic RSO-77', -5000, NULL, -5000, NULL, NULL, 7),
        ('2025-07-01', 'CHK', '1003', 'D-C', '0012', 'Asha Synthetic', 'Synthetic RSO-77', 2000, NULL, NULL, 2000, NULL, 7),  -- (c) payment only
        ('2025-08-01', 'CHK', '1004', 'D-D', '0012', 'Asha Synthetic', 'Synthetic RSO-77', 4000, NULL, NULL, NULL, 4000, 7),
        ('2025-10-01', 'CHK', '1949', 'D-X1', '0012', 'Asha Synthetic', 'Synthetic RSO-77', 1000, 1000, NULL, NULL, NULL, 7),
        ('2025-10-01', 'CHK', '1949', 'D-X2', '99', 'Ravi Synthetic', 'Synthetic RSO-77', 500, 500, NULL, NULL, NULL, 7),
        ('2025-11-01', 'CHK', '1006', 'D-F', '', 'Walk-in synthetic', 'Synthetic RSO-77', 800, 800, NULL, NULL, NULL, 7),
        ('2025-12-01', 'CHK', NULL, 'D-ADV', '0012', 'Asha Synthetic', 'Synthetic RSO-77', NULL, NULL, NULL, 3000, NULL, 7),  -- advance, no invoice
        ('2025-10-02', 'DLK', '1949', 'D-Y', '0012', 'Delhi Synthetic', 'Delhi RSO-66', 2500, 2500, NULL, NULL, NULL, 8),
        ('2026-04-15', 'CHK', '1949', 'D-M1', '0077', 'Meera Fixture', 'Synthetic RSO-77', 100, 100, NULL, NULL, NULL, 7),
        ('2025-06-10', 'CHK', '2002', 'D-P1', '0077', 'Meera Fixture', 'Synthetic RSO-77', 150, 150, NULL, NULL, NULL, 7),   -- two documents on different dates
        ('2025-06-15', 'CHK', '2002', 'D-P2', '0077', 'Meera Fixture', 'Synthetic RSO-77', 100, NULL, NULL, NULL, 100, 7),
        ('2025-06-20', 'CHK', '2002', 'D-P3', '0077', 'Meera Fixture', 'Synthetic RSO-77', -50, NULL, -50, NULL, NULL, 7),   -- and a return document
        ('2025-07-01', 'CHK', '2003', 'D-R1', '0077', 'Meera Fixture', 'Synthetic RSO-77', 80, 80, NULL, NULL, NULL, 7),
        ('2025-07-03', 'CHK', '2003', 'D-R2', '0077', 'Meera Fixture', 'Synthetic RSO-77', -80, NULL, -80, NULL, NULL, 7);
    INSERT INTO kitty.scheme_customer_accounts (source_record_key, _branch_id, branch_code, customer_id, scheme_group_id, scheme_account_no, enrollment_date, seen_now) VALUES
        ('7/0012/G1/00051/2024-05-01', 7, 'CHK', '0012', 'G1', '00051', '2024-05-01', TRUE),
        ('7/0012/G2/00052/2024-09-01', 7, 'CHK', '0012', 'G2', '00052', '2024-09-01', TRUE),
        ('7/0012/G1/00051/2021-05-01', 7, 'CHK', '0012', 'G1', '00051', '2021-05-01', FALSE),
        ('7/12/G3/00053/2025-01-01', 7, 'CHK', '12', 'G3', '00053', '2025-01-01', TRUE);
    INSERT INTO kitty.scheme_customer_accounts (source_record_key, _branch_id, branch_code, customer_id, scheme_group_id, scheme_account_no, scheme_amount,
            enrollment_date, account_close_date, last_payment_date, group_status, rso_name, seen_now, is_actionable) VALUES
        ('7/0077/G5/00071/2025-04-01', 7, 'CHK', '0077', 'G5', '00071', 60000, '2025-04-01', NULL, '2026-08-05', 'Active', 'Synthetic RSO', TRUE, TRUE),
        ('7/0077/G6/00072/2024-02-01', 7, 'CHK', '0077', 'G6', '00072', 30000, '2024-02-01', '2025-02-01', NULL, 'Closed', 'Synthetic RSO', TRUE, FALSE);
    INSERT INTO crm.customer_tasks (customer_id, reason, assigned_employee_id, task_state, due_at)
        SELECT id, 'Synthetic follow-up', 31, 'assigned', NOW() + INTERVAL '1 day' FROM crm.customers WHERE unique_customer_id = '7/99';
    INSERT INTO crm.customer_tasks (customer_id, reason, assigned_employee_id, task_state, due_at, completed_at)
        SELECT id, 'Synthetic closed follow-up', 31, 'completed', NOW() - INTERVAL '1 day', NOW() FROM crm.customers WHERE unique_customer_id = '7/12';
    -- Meera: an overdue open task, a future assigned task, a completed task, two manual calls and their audit rows.
    INSERT INTO crm.customer_tasks (customer_id, reason, assigned_employee_id, task_state, due_at, created_at)
        SELECT id, 'Synthetic overdue Kitty follow-up', NULL, 'open', NOW() - INTERVAL '1 day', NOW() - INTERVAL '3 days' FROM crm.customers WHERE unique_customer_id = '7/0077';
    INSERT INTO crm.customer_tasks (customer_id, reason, assigned_employee_id, task_state, due_at, created_at)
        SELECT id, 'Synthetic callback', 31, 'assigned', NOW() + INTERVAL '2 days', NOW() - INTERVAL '2 days' FROM crm.customers WHERE unique_customer_id = '7/0077';
    INSERT INTO crm.customer_tasks (customer_id, reason, assigned_employee_id, task_state, due_at, completed_at, created_at)
        SELECT id, 'Synthetic completed Kitty follow-up', 31, 'completed', NOW() - INTERVAL '5 days', NOW() - INTERVAL '4 days', NOW() - INTERVAL '6 days'
          FROM crm.customers WHERE unique_customer_id = '7/0077';
    -- Each attempt was entered when it happened (created_at = attempt_at): owner
    -- decision OQ-15 allows a manual attempt to be backdated by at most 24 hours.
    INSERT INTO crm.customer_calls (task_id, customer_id, attempt_at, created_at, direction, business_outcome, remark, actor_type, actor_id, actor_name)
        SELECT t.id, t.customer_id, NOW() - INTERVAL '2 days', NOW() - INTERVAL '2 days', 'outbound', 'no_answer', 'Synthetic first attempt', 'employee', 31, 'Synthetic assigned employee'
          FROM crm.customer_tasks t WHERE t.reason = 'Synthetic overdue Kitty follow-up';
    INSERT INTO crm.customer_calls (task_id, customer_id, attempt_at, created_at, direction, business_outcome, remark, actor_type, actor_id, actor_name)
        SELECT t.id, t.customer_id, NOW() - INTERVAL '1 day', NOW() - INTERVAL '1 day', 'outbound', 'busy', 'Synthetic second attempt', 'employee', 31, 'Synthetic assigned employee'
          FROM crm.customer_tasks t WHERE t.reason = 'Synthetic overdue Kitty follow-up';
    INSERT INTO crm.customer_activity_events (customer_id, task_id, event_type, actor_type, actor_id, actor_name, reason, after_state, request_key, request_fingerprint, result, created_at)
        SELECT t.customer_id, t.id, 'task_created', 'employee', 31, 'Synthetic assigned employee', t.reason, jsonb_build_object('task_state', t.task_state),
               'fixture-create-' || t.id, 'fixture', '{}'::jsonb, t.created_at
          FROM crm.customer_tasks t JOIN crm.customers c ON c.id = t.customer_id WHERE c.unique_customer_id = '7/0077';
    INSERT INTO crm.customer_activity_events (customer_id, task_id, call_id, event_type, actor_type, actor_id, actor_name, reason, after_state, request_key, request_fingerprint, result, created_at)
        SELECT l.customer_id, l.task_id, l.id, 'manual_call_logged', 'employee', 31, 'Synthetic assigned employee', l.remark, '{"task_state":"in_progress"}'::jsonb,
               'fixture-call-' || l.id, 'fixture', '{}'::jsonb, l.created_at
          FROM crm.customer_calls l;
    INSERT INTO crm.scheme_call_tasks (cycle_month, scheme_account_key, branch_id, customer_id, customer_name, scheme_group_id, scheme_account_no, rso_name, rso_emp_code)
        VALUES ('2026-09-01', '7/0077/G5/00071/2025-04-01', 7, '0077', 'Meera Fixture', 'G5', '00071', 'Synthetic RSO', 77);
    INSERT INTO crm.scheme_call_events (task_id, call_status, remark, follow_up_date, actor_id, actor_name, actor_role, created_at)
        SELECT id, 'follow_up', 'Synthetic callback promised', (NOW() AT TIME ZONE 'Asia/Kolkata')::date + 3, 31, 'Synthetic agent', 'user', NOW() - INTERVAL '3 hours'
          FROM crm.scheme_call_tasks WHERE scheme_account_key = '7/0077/G5/00071/2025-04-01';
    INSERT INTO crm.celebrations (branch_id, cust_id, celebration_date, call_status, wished_by, wished_by_name, wished_at) VALUES
        (7, '0077', '2026-08-15', 'wished', 31, 'Synthetic agent', '2026-08-15 10:00:00+05:30'),
        (7, '0077', '2025-08-15', 'pending', NULL, NULL, NULL);
    INSERT INTO crm.rso_changes (branch_id, cust_id, old_rso, new_rso, old_emp_code, new_emp_code, detected_at)
        VALUES (7, '0077', 'Earlier RSO', 'Synthetic RSO', 55, 77, NOW() - INTERVAL '10 days');`;

test('disposable PostgreSQL: one bill identity and one purchase-history definition across directory, profile, calling context and MIS', {
    skip: disposable.skip,
    timeout: 300000,
}, async (t) => {
    const db = disposable.pool;
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const originalError = console.error;
    const originalTimezone = process.env.TZ;
    const originalHistoryStart = process.env.SALES_HISTORY_START;
    try {
        // A host timezone ahead of India: calendar dates must never shift.
        process.env.TZ = 'Pacific/Auckland';
        delete process.env.SALES_HISTORY_START;
        await db.query(`CREATE SCHEMA core; CREATE SCHEMA hr; CREATE SCHEMA inventory; CREATE SCHEMA collections;
            CREATE TABLE core.branches (id INTEGER PRIMARY KEY, code VARCHAR(20) UNIQUE NOT NULL, name VARCHAR(120) NOT NULL,
                city TEXT, state VARCHAR(80), is_active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
            CREATE TABLE hr.employees (id INTEGER PRIMARY KEY, emp_code VARCHAR(40) UNIQUE NOT NULL, full_name VARCHAR(120) NOT NULL,
                is_active BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE TABLE inventory.stock_snapshots (_branch_id INTEGER, snapshot_date DATE);
            CREATE TABLE collections.daily_performance (_branch_id INTEGER, collection_date DATE);`);
        // Production DDL, executed directly so any error fails the suite. The roster
        // migration defines core.v_active_branches WITHOUT an is_active filter.
        for (const file of ['../db/sales-schema.sql', '../db/payments-schema.sql', '../db/payments-views.sql',
            '../db/migrations/2026_08_19_branch_roster.sql', '../db/crm-schema.sql', '../db/kitty-schema.sql',
            '../db/migrations/2026_09_13_customer_workflows.sql']) {
            await db.query(await sqlFile(file));
        }
        await db.query(`CREATE TABLE sales.transactions_fixture PARTITION OF sales.transactions DEFAULT;
            CREATE TABLE payments.collections_fixture PARTITION OF payments.collections DEFAULT;`);
        await db.query(SEED_SQL);
        pool.query = db.query.bind(db);
        pool.connect = db.connect.bind(db);
        await refreshAnalyticsCache({ force: true });
        const today = todayIST();
        const expectedCallback = (await db.query("SELECT ((NOW() AT TIME ZONE 'Asia/Kolkata')::date + 3)::text AS day")).rows[0].day;

        await t.test('payments.v_bill_net appends identity columns; existing columns keep their values', async () => {
            const { rows } = await db.query(`SELECT unique_bill_id, unique_customer_id, customer_identity_count, linked_unique_customer_id
                FROM payments.v_bill_net ORDER BY unique_bill_id`);
            const bill = Object.fromEntries(rows.map((row) => [row.unique_bill_id, row]));
            // Text MAX still credits '7/99' on the old column; the new link credits nobody.
            assert.deepEqual(bill['2025/7/1949'], { unique_bill_id: '2025/7/1949', unique_customer_id: '7/99', customer_identity_count: 2, linked_unique_customer_id: null });
            assert.deepEqual(bill['2025/7/1006'], { unique_bill_id: '2025/7/1006', unique_customer_id: '7/', customer_identity_count: 0, linked_unique_customer_id: null });
            assert.equal(bill['2025/7/1001'].linked_unique_customer_id, '7/0012');
            assert.equal(bill['2024/7/1949'].linked_unique_customer_id, '7/12');
            assert.equal(bill['2025/8/1949'].linked_unique_customer_id, '8/0012');
            assert.equal(bill['2026/7/1949'].linked_unique_customer_id, '7/0077');
            assert.equal(bill['2025/7/1005'], undefined, 'a sales-only bill never enters the payment-driven view');
            const columns = (await db.query(`SELECT attname FROM pg_attribute
                WHERE attrelid = 'payments.v_bill_net'::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum`)).rows.map((row) => row.attname);
            assert.deepEqual(columns.slice(-3), ['net_corrected', 'customer_identity_count', 'linked_unique_customer_id']);
            const indexes = (await db.query(`SELECT indexname FROM pg_indexes WHERE schemaname = 'payments' AND tablename = 'v_bill_net'`)).rows.map((row) => row.indexname);
            assert.ok(indexes.includes('ix_pay_bill_net_linked_customer'));

            // An old matview without the new columns is rebuilt when the view file is applied again.
            await db.query(`DROP MATERIALIZED VIEW payments.v_bill_net CASCADE;
                CREATE MATERIALIZED VIEW payments.v_bill_net AS SELECT 'legacy'::text AS unique_bill_id;`);
            await db.query(await sqlFile('../db/payments-views.sql'));
            const rebuilt = await db.query(`SELECT linked_unique_customer_id FROM payments.v_bill_net WHERE unique_bill_id = '2025/7/1001'`);
            assert.deepEqual(rebuilt.rows, [{ linked_unique_customer_id: '7/0012' }]);
            assert.ok((await db.query(`SELECT 1 FROM pg_indexes WHERE indexname = 'ix_pay_bill_net_linked_customer'`)).rowCount === 1);
        });

        let asha;
        await t.test('directory: an ambiguous bill counts for neither customer; leading zeros, shared phones and repeated invoices stay exact', async () => {
            const everyone = await directory({ user: owner, q: 'Synthetic', sort: 'name' });
            assert.deepEqual(everyone.rows.map((row) => row.unique_customer_id), ['7/0012', '7/12', '8/0012', '7/99']);
            const row = Object.fromEntries(everyone.rows.map((entry) => [entry.unique_customer_id, entry]));
            asha = row['7/0012'];
            /* OQ-14 (U209 review): the directory counts sale bills only, like the
               Customer 360 Bills tab; the payment-only document c stays in the
               linked amounts, as in Customer 360's "Linked records net". */
            assert.equal(asha.bill_count, 3, 'sale bills a, b, d: not the payment-only c, not the ambiguous 1949');
            assert.equal(asha.bill_count, (await relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'bills' })).total,
                'the directory bill count equals the Bills tab list');
            assert.equal(row['7/99'].bill_count, 0);
            assert.equal(row['7/12'].bill_count, 1);
            assert.equal(row['8/0012'].bill_count, 1);
            assert.equal(asha.gross_value, '21000.00');
            assert.deepEqual(pick(asha, PURCHASE_SUMMARY_FIELDS), {
                eligible_bill_count: 2, first_qualifying_purchase: '2025-05-10', last_qualifying_purchase: '2025-08-01',
                eligible_gross: '14000.00', eligible_returns: '1000.00', eligible_net: '13000.00', average_bill_value: '6500.00',
                /* CLEANUP-R1-G6-FU5: the first eligible bill carries its own reference
                   (bill 1001 of 10-May-2025), not only the last one. */
                first_qualifying_bill_id: '2025/7/1001', first_qualifying_invoice_no: '1001',
                last_qualifying_bill_id: '2025/7/1004', last_qualifying_invoice_no: '1004', last_qualifying_net: '3000.00',
                excluded_bill_count: 2, ambiguous_bill_count: 1, payment_document_count: 7,
            });
            assert.deepEqual(pick(row['7/99'], PURCHASE_SUMMARY_FIELDS), {
                eligible_bill_count: 0, first_qualifying_purchase: null, last_qualifying_purchase: null,
                eligible_gross: null, eligible_returns: null, eligible_net: null, average_bill_value: null,
                first_qualifying_bill_id: null, first_qualifying_invoice_no: null,
                last_qualifying_bill_id: null, last_qualifying_invoice_no: null, last_qualifying_net: null,
                excluded_bill_count: 0, ambiguous_bill_count: 1, payment_document_count: 1,
            });
            assert.equal(row['7/12'].eligible_net, '4500.00');
            assert.equal(row['7/12'].ambiguous_bill_count, 0);
            assert.equal(row['8/0012'].eligible_net, '2500.00');
            assert.deepEqual(everyone.sections, { linked_bills: 'ok', purchase_history: 'ok', callbacks: 'ok', last_outcome: 'ok', unlinked_bill_matches: 'ok' });
            assert.equal(everyone.access_scope, 'full_business');
            assert.equal(everyone.stale, false);
            assert.ok(Date.parse(everyone.bills_as_of));

            assert.deepEqual((await directory({ user: owner, q: '1949', sort: 'name' })).rows.map((entry) => entry.unique_customer_id),
                ['7/12', '8/0012', '7/0077'], 'bill search finds only unambiguously linked customers');
            assert.deepEqual((await directory({ user: owner, q: '9000000001', sort: 'name' })).rows.map((entry) => entry.unique_customer_id),
                ['7/0012', '7/12'], 'a shared mobile is never merged');
            assert.deepEqual((await directory({ user: owner, branchId: 8 })).rows.map((entry) => entry.unique_customer_id), ['8/0012']);
            assert.equal((await directory({ user: owner, sort: 'bills' })).rows[0].unique_customer_id, '7/0012');
        });

        let profile;
        await t.test('profile: explicit identity, NUMERIC strings, totals equal to the bills section, calling context and the MIS', async () => {
            profile = await customerProfile({ user: owner, uniqueCustomerId: '7/0012' });
            assert.deepEqual(profile.sections, {
                lifetime: 'ok', purchase_history: 'ok', category_mix: 'ok', kitty: 'ok', follow_up: 'ok', segments: 'ok', occasions: 'ok',
                bills: 'ok', payments: 'ok', shared_mobile: 'ok',
            });
            assert.equal(profile.access_scope, 'full_business');
            assert.equal(profile.identity.customer_id, '0012');
            assert.equal(profile.identity.created_date, '2024-04-02');
            assert.equal(profile.identity.birthday, '1985-03-10');
            for (const hidden of ['address', 'gst_no', 'marital_status', 'raw_row']) assert.equal(Object.hasOwn(profile.identity, hidden), false, hidden);
            assert.deepEqual(profile.lifetime, {
                total_bills: 4, lifetime_gross: '21000.00', lifetime_return: '4000.00', lifetime_net: '17000.00',
                bills_with_return: 2, bills_fully_returned: 1, first_purchase: '2025-05-10', last_purchase: '2025-08-01',
            });
            assert.deepEqual(profile.purchase_history, { basis: 'observed_qualifying_mis_definition', as_of: today, ...pick(asha, PURCHASE_SUMMARY_FIELDS) });
            assert.equal(Object.hasOwn(profile, 'bills'), false);
            assert.deepEqual(profile.category_mix.find((line) => line.cat === 'gold-plain'), { cat: 'gold-plain', pieces: 2, gross_value: '8000.00', return_value: '5000.00' });
            assert.deepEqual(profile.category_mix.find((line) => line.cat === 'pjws'), { cat: 'pjws', pieces: 1, gross_value: '1000.00', return_value: '1000.00' });
            assert.equal(profile.stale, false);

            /* Owner decision OQ-14 (U209): the Bills list holds real sale bills
               only. Invoice 1003 is a payment-only document (an advance, no
               sale line): it is a linked invoice record, listed under Payments,
               never under Bills. The Bills tab count is the list's own total. */
            const bills = await relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'bills' });
            assert.deepEqual(bills.rows.map((row) => row.invoice_no).sort(), ['1001', '1002', '1004']);
            assert.equal(bills.total, 3);
            assert.equal(profile.summary.bills.sale_bills_total, bills.total, 'the Bills tab count matches the list');
            assert.equal(profile.summary.bills.status, 'ok');
            assert.equal(profile.lifetime.total_bills, 4, 'linked invoice records still include the payment-only document');
            const paymentOnly = (await db.query(`SELECT gross_invoice_amt, sales_return_value, sale_net_qty FROM payments.v_bill_net WHERE unique_bill_id = '2025/7/1003'`)).rows[0];
            assert.deepEqual(paymentOnly, { gross_invoice_amt: '2000.00', sales_return_value: '0.00', sale_net_qty: null });
            assert.equal(bills.rows.reduce((sum, row) => sum + cents(row.gross_amt), 0), cents(profile.lifetime.lifetime_gross) - cents(paymentOnly.gross_invoice_amt));
            assert.equal(bills.rows.reduce((sum, row) => sum + cents(row.return_amt), 0), cents(profile.lifetime.lifetime_return));
            assert.equal(bills.rows.reduce((sum, row) => sum + cents(row.net_amt), 0), cents(profile.lifetime.lifetime_net) - cents(paymentOnly.gross_invoice_amt));
            assert.equal(bills.stale, false);
            const payments = await relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'payments' });
            assert.deepEqual(pick(payments.rows.find((row) => row.doc_id === 'D-C'), ['invoice_no', 'unique_bill_id', 'adv', 'bill_linked']),
                { invoice_no: '1003', unique_bill_id: '2025/7/1003', adv: '2000.00', bill_linked: true }, 'the advance payment is under Payments');
            assert.equal(profile.summary.payments.documents_total, payments.total, 'the Payments tab count matches the list');

            const context = await callingContext({ user: owner, uniqueCustomerId: '7/0012' });
            assert.deepEqual(context.lifetime, pick(profile.lifetime, LIFETIME_FIELDS), 'Scheme Calling shows the identical linked figures');
            /* U275 (OQ-14): the eligible sale-bill figures and freshness equal Customer 360's. */
            assert.deepEqual(context.purchase_history, profile.summary.purchase, 'Scheme Calling shows the identical eligible figures');
            assert.deepEqual(pick(context, ['bills_as_of', 'stale', 'stale_reason']), pick(profile, ['bills_as_of', 'stale', 'stale_reason']));

            // Acceptance: profile eligible_net equals the MIS period_net for the same customer and window.
            const mis = await customerMis({ user: owner, from: '2024-04-01', to: today, q: '0012' });
            const misRow = mis.rows.find((row) => row.unique_customer_id === '7/0012');
            assert.equal(misRow.period_net, profile.purchase_history.eligible_net);
            assert.equal(misRow.period_gross, profile.purchase_history.eligible_gross);
            assert.equal(misRow.period_returns, profile.purchase_history.eligible_returns);
            assert.equal(misRow.period_bill_count, profile.purchase_history.eligible_bill_count);
            assert.equal(misRow.first_observed_purchase, profile.purchase_history.first_qualifying_purchase);
            assert.equal(misRow.last_observed_purchase, profile.purchase_history.last_qualifying_purchase);

            const all = await customerMis({ user: owner, from: '2024-04-01', to: today });
            assert.equal(all.summary.ambiguous_bills, 1);
            assert.equal(all.summary.unlinked_bills, 2, 'the sales-only and blank-id bills');
            assert.equal(all.summary.eligible_bills, 9);
            assert.equal(all.summary.net_amount, '23300.00');
            const drill = await customerMisBills({ user: owner, from: '2024-04-01', to: today, customerId: '7/0012' });
            assert.deepEqual(drill.rows.map((row) => [row.invoice_no, row.link_state]), [['1004', 'direct'], ['1001', 'direct']]);
            // Closed showroom: a labelled roster row in the MIS, absent from selectors.
            assert.equal(all.showrooms.find((row) => row.branch_id === 12).closed, true);
            assert.equal((await directoryOptions({ user: owner })).showrooms.some((row) => row.branch_id === 12), false);
            assert.deepEqual((await db.query('SELECT is_active FROM core.v_active_branches WHERE id = 12')).rows, [{ is_active: false }]);

            const ravi = await customerProfile({ user: owner, uniqueCustomerId: '7/99' });
            assert.equal(ravi.lifetime.total_bills, 0);
            assert.equal(ravi.lifetime.lifetime_net, '0.00');
            assert.equal(ravi.lifetime.first_purchase, null);
            assert.equal(ravi.purchase_history.ambiguous_bill_count, 1);
            assert.equal(ravi.purchase_history.eligible_net, null);
            assert.equal(ravi.summary.purchase.average_bill_value, null, 'no eligible bill: the average is null, never 0');
            assert.deepEqual(ravi.category_mix, []);
        });

        await t.test('Kitty history matches the exact branch and customer code, including retained snapshots and source amounts', async () => {
            const kitty = await relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'kitty' });
            assert.equal(kitty.total, 3);
            assert.equal(kitty.rows.filter((row) => row.seen_now === false).length, 1);
            const other = await relatedRecords({ user: owner, uniqueCustomerId: '7/12', section: 'kitty' });
            assert.deepEqual(other.rows.map((row) => row.scheme_account_no), ['00053']);
            const meera = await relatedRecords({ user: owner, uniqueCustomerId: '7/0077', section: 'kitty' });
            assert.deepEqual(meera.rows.map((row) => pick(row, ['scheme_account_no', 'scheme_amount', 'enrollment_date', 'account_close_date', 'last_payment_date', 'is_actionable'])), [
                { scheme_account_no: '00071', scheme_amount: '60000.00', enrollment_date: '2025-04-01', account_close_date: null, last_payment_date: '2026-08-05', is_actionable: true },
                { scheme_account_no: '00072', scheme_amount: '30000.00', enrollment_date: '2024-02-01', account_close_date: '2025-02-01', last_payment_date: null, is_actionable: false },
            ]);
            assert.equal(meera.source_field_labels.scheme_amount, 'Scheme amount (source)');
        });

        await t.test('payments section: every recorded document by showroom and exact customer code, signed, newest first, with bill FY and ambiguity', async () => {
            const meera = await relatedRecords({ user: owner, uniqueCustomerId: '7/0077', section: 'payments' });
            assert.equal(meera.total, 6);
            assert.deepEqual(meera.rows.map((row) => row.doc_id), ['D-M1', 'D-R2', 'D-R1', 'D-P3', 'D-P2', 'D-P1']);
            const doc = Object.fromEntries(meera.rows.map((row) => [row.doc_id, row]));
            assert.deepEqual(pick(doc['D-P3'], ['invoice_date', 'invoice_no', 'bill_fy_year', 'unique_bill_id', 'invoice_amt', 'cn', 'ambiguous', 'bill_linked']), {
                invoice_date: '2025-06-20', invoice_no: '2002', bill_fy_year: 2025, unique_bill_id: '2025/7/2002',
                invoice_amt: '-50.00', cn: '-50.00', ambiguous: false, bill_linked: true,
            });
            assert.equal(doc['D-M1'].unique_bill_id, '2026/7/1949');
            assert.equal(doc['D-M1'].bill_fy_year, 2026);
            assert.equal(doc['D-P2'].bill_first_date, '2025-06-10');
            assert.equal(meera.stale, false);
            assert.equal(meera.basis, 'recorded_payment_documents_not_an_allocation_ledger');
            // Per-bill document sums equal the bills section's recorded payment modes.
            const bills = await relatedRecords({ user: owner, uniqueCustomerId: '7/0077', section: 'bills' });
            const bill2002 = bills.rows.find((row) => row.invoice_no === '2002');
            for (const mode of ['cash', 'upi', 'cn']) {
                const documentSum = meera.rows.filter((row) => row.unique_bill_id === '2025/7/2002').reduce((sum, row) => sum + cents(row[mode] ?? 0), 0);
                assert.equal(documentSum, cents(bill2002[mode]), mode);
            }

            const ashaDocs = await relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'payments' });
            assert.deepEqual(ashaDocs.rows.map((row) => row.doc_id).sort(), ['D-A', 'D-ADV', 'D-B1', 'D-B2', 'D-C', 'D-D', 'D-X1'],
                "'12' and another showroom's '0012' documents are excluded");
            const ambiguous = ashaDocs.rows.find((row) => row.doc_id === 'D-X1');
            assert.deepEqual(pick(ambiguous, ['ambiguous', 'bill_linked']), { ambiguous: true, bill_linked: false });
            const advance = ashaDocs.rows.find((row) => row.doc_id === 'D-ADV');
            assert.deepEqual(pick(advance, ['invoice_no', 'unique_bill_id', 'bill_fy_year', 'adv']), { invoice_no: null, unique_bill_id: null, bill_fy_year: null, adv: '3000.00' });
            assert.deepEqual((await relatedRecords({ user: owner, uniqueCustomerId: '7/12', section: 'payments' })).rows.map((row) => row.doc_id), ['D-FY24']);
        });

        await t.test('bill detail: FY-scoped lines and documents of a bill linked to this customer, a shared status and a line reconciliation', async () => {
            const statements = [];
            pool.query = (sql, params) => { statements.push({ sql, params }); return db.query(sql, params); };
            let partial;
            try {
                partial = await customerBill({ user: owner, uniqueCustomerId: '7/0077', billId: '2025/7/2002' });
            } finally {
                pool.query = db.query.bind(db);
            }
            assert.equal(partial.status.status, 'partially_returned');
            assert.equal(partial.status.status_label, 'Partially returned');
            assert.equal(partial.status.qualifying, true);
            assert.deepEqual(partial.items.map((line) => [line.sale_date, line.tagid, line.qty, line.finalsalepricewithtax]),
                [['2025-06-10', 'T-P1', 1, '200.00'], ['2025-06-10', 'T-P2', 1, '50.00']]);
            assert.deepEqual(partial.return_lines.map((line) => [line.sale_date, line.tagid, line.qty]), [['2025-06-20', 'T-P2', -1]]);
            assert.deepEqual(partial.documents.map((document) => [document.invoice_date, document.doc_id, document.invoice_amt]),
                [['2025-06-10', 'D-P1', '150.00'], ['2025-06-15', 'D-P2', '100.00'], ['2025-06-20', 'D-P3', '-50.00']]);
            assert.deepEqual(pick(partial.reconciliation, ['line_gross', 'bill_gross', 'gross_difference', 'line_returns', 'bill_returns', 'returns_difference', 'difference_flagged']), {
                line_gross: '250.00', bill_gross: '250.00', gross_difference: '0.00',
                line_returns: '50.00', bill_returns: '50.00', returns_difference: '0.00', difference_flagged: false,
            }, 'line totals reconcile with the bill row');
            assert.deepEqual(pick(partial.bill, ['unique_bill_id', 'fy_year', 'branch_id', 'invoice_no', 'gross_amt', 'net_amt']),
                { unique_bill_id: '2025/7/2002', fy_year: 2025, branch_id: 7, invoice_no: '2002', gross_amt: '250.00', net_amt: '200.00' });
            assert.deepEqual(partial.sections, { lines: 'ok', documents: 'ok', status: 'ok' });

            // The line read uses an index on sales.transactions (partition pruning plus the invoice index).
            const linesStatement = statements.find(({ sql }) => /FROM sales\.transactions s/.test(sql) && !/difference_flagged/.test(sql));
            assert.deepEqual(linesStatement.params, [7, '2002', '2025-04-01', '2026-03-31']);
            const client = await db.connect();
            try {
                await client.query('SET enable_seqscan = off');
                const plan = (await client.query(`EXPLAIN ${linesStatement.sql}`, linesStatement.params)).rows.map((row) => row['QUERY PLAN']).join('\n');
                assert.match(plan, /Index Scan|Index Only Scan|Bitmap Index Scan/);
                assert.doesNotMatch(plan, /Seq Scan on transactions/);
            } finally {
                await client.query('RESET enable_seqscan').catch(() => {});
                client.release();
            }

            const fy2026 = await customerBill({ user: owner, uniqueCustomerId: '7/0077', billId: '2026/7/1949' });
            assert.deepEqual(fy2026.items.map((line) => line.tagid), ['0007'], 'leading-zero tag kept; FY 2024 and FY 2025 lines of invoice 1949 and branch 8 excluded');
            assert.deepEqual(fy2026.return_lines, []);
            assert.deepEqual(fy2026.documents.map((document) => document.doc_id), ['D-M1']);
            assert.equal(fy2026.status.status, 'qualifying');
            assert.deepEqual(fy2026.fy_bounds, { from: '2026-04-01', to: '2027-03-31' });
            const fy2024 = await customerBill({ user: owner, uniqueCustomerId: '7/12', billId: '2024/7/1949' });
            assert.deepEqual(fy2024.items.map((line) => line.tagid), ['T-FY24']);
            assert.deepEqual(fy2024.documents.map((document) => document.doc_id), ['D-FY24']);
            const full = await customerBill({ user: owner, uniqueCustomerId: '7/0077', billId: '2025/7/2003' });
            assert.deepEqual(pick(full.status, ['status', 'qualifying', 'line_net']), { status: 'fully_returned', qualifying: false, line_net: '0.00' });
            const documentOnly = await customerBill({ user: owner, uniqueCustomerId: '7/0012', billId: '2025/7/1003' });
            assert.equal(documentOnly.status.status, 'payment_document_only');
            assert.deepEqual(documentOnly.items, []);
            assert.deepEqual(documentOnly.documents.map((document) => document.doc_id), ['D-C']);
            assert.equal(documentOnly.reconciliation.difference_flagged, true, 'no sale lines against a 2,000 document');

            statements.length = 0;
            pool.query = (sql, params) => { statements.push({ sql, params }); return db.query(sql, params); };
            try {
                await assert.rejects(customerBill({ user: owner, uniqueCustomerId: '7/0012', billId: '2024/7/1949' }), { status: 404 }, "another customer's bill");
                await assert.rejects(customerBill({ user: owner, uniqueCustomerId: '7/0012', billId: '2025/7/1949' }), { status: 404 }, 'an ambiguous bill links to nobody');
                await assert.rejects(customerBill({ user: owner, uniqueCustomerId: '7/0012', billId: '2025/7/1005' }), { status: 404 }, 'a sales-only bill has no linked customer');
                await assert.rejects(customerBill({ user: owner, uniqueCustomerId: '7/0099', billId: '2025/7/1001' }), { status: 404 }, 'an unknown customer');
            } finally {
                pool.query = db.query.bind(db);
            }
            assert.equal(statements.length, 7, 'identity and verification only');
            assert.equal(statements.some(({ sql }) => /sales\.transactions|payments\.collections/.test(sql)), false);
        });

        await t.test('calls merge scheme, manual follow-up and celebration calls newest first; tasks list open work first with overdue flags', async () => {
            const calls = await relatedRecords({ user: owner, uniqueCustomerId: '7/0077', section: 'calls' });
            assert.equal(calls.status, 'ok');
            assert.equal(calls.total, 4);
            assert.deepEqual(calls.sources, {
                scheme_calling: { status: 'ok', total: 1 }, follow_up: { status: 'ok', total: 2 }, celebration: { status: 'ok', total: 1 },
            });
            assert.deepEqual(calls.rows.map((row) => row.source), ['scheme_calling', 'follow_up', 'follow_up', 'celebration']);
            const times = calls.rows.map((row) => row.event_at.getTime());
            assert.deepEqual([...times].sort((a, b) => b - a), times);
            const [scheme, secondAttempt, firstAttempt, celebration] = calls.rows;
            assert.deepEqual(pick(scheme, ['outcome', 'callback', 'reference', 'actor', 'remark']),
                { outcome: 'follow_up', callback: expectedCallback, reference: '00071', actor: 'Synthetic agent', remark: 'Synthetic callback promised' });
            /* U201: the pre-W4-04 alias names are gone; only the e.* fields above remain. */
            for (const legacy of ['created_at', 'actor_name', 'call_status', 'follow_up_date', 'scheme_account_no']) {
                assert.equal(Object.hasOwn(scheme, legacy), false, `no legacy ${legacy} alias`);
            }
            assert.deepEqual(pick(secondAttempt, ['outcome', 'remark', 'direction', 'evidence_source', 'actor', 'callback']),
                { outcome: 'busy', remark: 'Synthetic second attempt', direction: 'outbound', evidence_source: 'manual', actor: 'Synthetic assigned employee', callback: null });
            assert.equal(firstAttempt.outcome, 'no_answer');
            assert.deepEqual(pick(celebration, ['outcome', 'actor', 'reference']), { outcome: 'wished', actor: 'Synthetic agent', reference: '2026-08-15' });
            assert.equal(celebration.event_at.toISOString(), '2026-08-15T04:30:00.000Z');
            assert.equal((await relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'calls' })).total, 0);

            const tasks = await relatedRecords({ user: owner, uniqueCustomerId: '7/0077', section: 'tasks' });
            assert.equal(tasks.status, 'ok');
            assert.equal(tasks.total, 3);
            assert.deepEqual(tasks.rows.map((row) => [row.reason, row.task_state, row.overdue, row.closed]), [
                ['Synthetic overdue Kitty follow-up', 'open', true, false],
                ['Synthetic callback', 'assigned', false, false],
                ['Synthetic completed Kitty follow-up', 'completed', false, true],
            ]);
            assert.equal(tasks.rows[0].assignee_name, null);
            assert.equal(tasks.rows[1].assignee_name, 'Synthetic assigned employee');
        });

        await t.test('timeline: every source for one customer, sort_key order across pages, calendar dates unshifted under a Pacific/Auckland host', async () => {
            assert.equal(process.env.TZ, 'Pacific/Auckland');
            const first = await relatedRecords({ user: owner, uniqueCustomerId: '7/0077', section: 'timeline' });
            assert.equal(first.status, 'ok');
            const perSource = Object.fromEntries(Object.entries(first.sources).map(([key, value]) => [key, value.total]));
            assert.deepEqual(perSource, {
                qualifying_purchases: 2, return_movements: 2, payment_documents: 6, kitty_accounts: 4, scheme_calls: 1,
                follow_up_activity: 3, follow_up_calls: 2, celebration_calls: 1, rso_changes: 1, customer_created: 1, erp_import: 1,
            });
            assert.equal(first.total, Object.values(perSource).reduce((sum, value) => sum + value, 0));
            assert.equal(first.total, 24);
            assert.equal(first.pages, 2);
            const second = await relatedRecords({ user: owner, uniqueCustomerId: '7/0077', section: 'timeline', page: 2 });
            assert.equal(first.rows.length, 15);
            assert.equal(second.rows.length, 9);
            const events = [...first.rows, ...second.rows];
            assert.equal(new Set(events.map((event) => event.event_id)).size, 24);
            for (let index = 1; index < events.length; index += 1) {
                assert.ok(events[index - 1].sort_key.getTime() >= events[index].sort_key.getTime(),
                    `${events[index - 1].event_id} sorts before ${events[index].event_id}`);
            }
            const byId = Object.fromEntries(events.map((event) => [event.event_id, event]));
            const purchase = byId['qualifying_purchase:2025/7/2002'];
            assert.deepEqual(pick(purchase, ['event_type', 'source', 'precision', 'event_at', 'event_date', 'amount', 'status', 'reference', 'actor']), {
                event_type: 'purchase', source: 'sales', precision: 'date', event_at: null, event_date: '2025-06-10',
                amount: '200.00', status: 'partially_returned', reference: '2025/7/2002', actor: 'Synthetic RSO-77',
            });
            assert.equal(purchase.sort_key.toISOString(), '2025-06-09T18:30:00.000Z', 'a date-only event sorts at 00:00 IST');
            assert.deepEqual(purchase.link, { type: 'bill', unique_bill_id: '2025/7/2002', invoice_no: '2002' });
            assert.equal(JSON.parse(JSON.stringify(purchase)).event_date, '2025-06-10');
            assert.deepEqual(pick(byId['qualifying_purchase:2026/7/1949'], ['event_date', 'amount', 'status']), { event_date: '2026-04-15', amount: '100.00', status: 'qualifying' });
            assert.deepEqual(pick(byId['return:2025/7/2003:2025-07-03'], ['event_type', 'precision', 'event_date', 'amount']),
                { event_type: 'return', precision: 'date', event_date: '2025-07-03', amount: '80.00' });
            const reversal = events.find((event) => event.reference === 'D-P3');
            assert.deepEqual(pick(reversal, ['event_type', 'amount', 'event_date']), { event_type: 'payment_reversal', amount: '-50.00', event_date: '2025-06-20' });
            assert.equal(reversal.link.unique_bill_id, '2025/7/2002');
            const created = events.find((event) => event.event_type === 'customer_created_source');
            assert.deepEqual(pick(created, ['precision', 'event_date', 'source', 'detail']),
                { precision: 'date', event_date: '2025-01-15', source: 'customer_master', detail: 'Customer created (source)' });
            const imported = events.find((event) => event.event_type === 'imported_into_erp');
            assert.deepEqual(pick(imported, ['precision', 'source']), { precision: 'timestamp', source: 'crm_sync' });
            assert.ok(imported.event_at instanceof Date);
            assert.match(imported.detail, /import time, not a customer event/);
            const lastKitty = events.find((event) => event.event_type === 'kitty_last_payment_source_reported');
            assert.deepEqual(pick(lastKitty, ['event_date', 'detail', 'reference']), { event_date: '2026-08-05', detail: 'Last Kitty payment (source-reported)', reference: '00071' });
            assert.equal(events.find((event) => event.event_type === 'kitty_closed').event_date, '2025-02-01');
            const rso = events.find((event) => event.event_type === 'rso_change_detected_at_sync');
            assert.equal(rso.reference, 'Earlier RSO to Synthetic RSO');
            assert.equal(events.filter((event) => event.source === 'follow_up').length, 5);
            assert.equal(events.some((event) => event.event_type === 'manual_call_logged'), false, 'call audit rows are not listed twice');
            assert.equal(events.find((event) => event.source === 'celebration').status, 'wished');

            const ravi = await relatedRecords({ user: owner, uniqueCustomerId: '7/99', section: 'timeline' });
            assert.equal(ravi.total, 3, 'one ambiguous-bill document, customer created, imported');
            assert.equal(ravi.sources.qualifying_purchases.total, 0);
            const raviDocument = ravi.rows.find((event) => event.reference === 'D-X2');
            assert.deepEqual(pick(raviDocument, ['status', 'link']), { status: 'ambiguous_bill', link: null });
        });

        await t.test('profile summary: eligible bills, average, last bill, Kitty counts, follow-ups, segments, identifiers, corrected dates and a period', async () => {
            const meera = await customerProfile({ user: owner, uniqueCustomerId: '7/0077' });
            assert.deepEqual(meera.sections, {
                lifetime: 'ok', purchase_history: 'ok', category_mix: 'ok', kitty: 'ok', follow_up: 'ok', segments: 'ok', occasions: 'ok',
                bills: 'ok', payments: 'ok', shared_mobile: 'ok',
            });
            const { summary } = meera;
            assert.deepEqual(summary.purchase, {
                status: 'ok', basis: 'observed_qualifying_mis_definition', as_of: today,
                eligible_bill_count: 2, eligible_net: '300.00', average_bill_value: '150.00',
                last_bill: { unique_bill_id: '2026/7/1949', invoice_no: '1949', purchase_date: '2026-04-15', net: '100.00' },
            });
            assert.deepEqual(pick(summary.kitty, ['status', 'accounts_total', 'accounts_active', 'accounts_closed']),
                { status: 'ok', accounts_total: 2, accounts_active: 1, accounts_closed: 1 });
            const future = (await db.query("SELECT due_at FROM crm.customer_tasks WHERE reason = 'Synthetic callback'")).rows[0].due_at;
            assert.deepEqual(pick(summary.follow_up, ['status', 'overdue_tasks', 'open_tasks', 'next_task_reason', 'current_assignee_name', 'next_scheme_follow_up_date']), {
                status: 'ok', overdue_tasks: 1, open_tasks: 2, next_task_reason: 'Synthetic callback',
                current_assignee_name: 'Synthetic assigned employee', next_scheme_follow_up_date: expectedCallback,
            });
            assert.equal(summary.follow_up.next_task_due_at.getTime(), future.getTime(), 'the next callback is the future task, not the overdue one');
            assert.equal(summary.follow_up.next_task_assignee_name, 'Synthetic assigned employee', "the next callback's own assignee");
            assert.equal(summary.follow_up.open_tasks_outside_scope, 0, 'the owner opens every task');
            /* The next action (U069) is the earliest-due open task: the overdue one. */
            assert.deepEqual(pick(summary.follow_up.action_task, ['reason', 'overdue', 'assignee_name', 'task_state']),
                { reason: 'Synthetic overdue Kitty follow-up', overdue: true, assignee_name: null, task_state: 'open' });
            /* Tab counts equal their lists (U209, U220). */
            assert.equal(summary.bills.sale_bills_total, (await relatedRecords({ user: owner, uniqueCustomerId: '7/0077', section: 'bills' })).total);
            assert.equal(summary.payments.documents_total, 6);
            assert.equal(summary.kitty.accounts_total, (await relatedRecords({ user: owner, uniqueCustomerId: '7/0077', section: 'kitty' })).total);
            assert.equal(summary.segments.repeat_buyer, true);
            assert.equal(summary.segments.kitty_member, true);
            assert.equal(summary.segments.inactivity_bucket, classifyInactivity({ lastQualifyingPurchase: '2026-04-15', asOf: today }).inactivity_bucket);
            assert.deepEqual(summary.identifiers, {
                canonical_key: '7/0077', source_customer_code: '0077', source: null, showroom_namespace: 'CHK', showroom_id: 7,
            });
            assert.deepEqual(summary.dates.birthday, { source: '1990-08-16', effective: '1990-08-15', corrected: true });
            assert.deepEqual(summary.dates.anniversary, { source: '2016-02-29', effective: '2016-02-29', corrected: false });
            assert.equal(summary.dates.corrected_by_name, 'Synthetic manager');
            assert.equal(summary.dates.corrected_at.toISOString(), '2026-09-01T05:00:00.000Z');
            assert.equal(meera.identity.birthday, '1990-08-15');
            assert.equal(meera.identity.birthday_source, '1990-08-16');
            assert.equal(meera.field_ownership.birthday, 'crm_override');
            assert.equal(meera.field_ownership.anniversary, 'source');
            const nextBirthday = nextOccurrence('1990-08-15', today);
            const nextAnniversary = nextOccurrence('2016-02-29', today);
            const nextDate = nextBirthday < nextAnniversary ? nextBirthday : nextAnniversary;
            assert.deepEqual(pick(summary.occasions, ['status', 'next_birthday', 'next_anniversary', 'next_occasion_date', 'next_occasion_type', 'days_until']), {
                status: 'ok', next_birthday: nextBirthday, next_anniversary: nextAnniversary, next_occasion_date: nextDate,
                next_occasion_type: nextBirthday === nextAnniversary ? 'birthday_and_anniversary' : (nextBirthday < nextAnniversary ? 'birthday' : 'anniversary'),
                days_until: daysBetween(today, nextDate),
            });
            assert.equal(summary.period, null);

            const recent = await customerProfile({ user: owner, uniqueCustomerId: '7/0077', from: '2026-04-01', to: today });
            // NUMERIC scale follows the shared sale-line sums (the MIS returns the same '0' for a period without returns).
            assert.deepEqual(pick(recent.summary.period, ['status', 'from', 'to', 'eligible_bill_count', 'eligible_gross', 'eligible_returns', 'eligible_net']), {
                status: 'ok', from: '2026-04-01', to: today, eligible_bill_count: 1, eligible_gross: '100.00', eligible_returns: '0', eligible_net: '100.00',
            });
            const misRecent = await customerMis({ user: owner, from: '2026-04-01', to: today, q: '0077' });
            assert.equal(misRecent.rows.find((row) => row.unique_customer_id === '7/0077').period_returns, recent.summary.period.eligible_returns);
            const june = await customerProfile({ user: owner, uniqueCustomerId: '7/0077', from: '2025-06-01', to: '2025-06-30' });
            assert.deepEqual(pick(june.summary.period, ['eligible_bill_count', 'eligible_gross', 'eligible_returns', 'eligible_net']),
                { eligible_bill_count: 1, eligible_gross: '250.00', eligible_returns: '50.00', eligible_net: '200.00' });
            // A return after the period end does not reduce the period — the MIS as-of rule, so both agree.
            const beforeReturn = await customerProfile({ user: owner, uniqueCustomerId: '7/0077', from: '2025-06-01', to: '2025-06-15' });
            assert.deepEqual(pick(beforeReturn.summary.period, ['eligible_bill_count', 'eligible_gross', 'eligible_returns', 'eligible_net']),
                { eligible_bill_count: 1, eligible_gross: '250.00', eligible_returns: '0', eligible_net: '250.00' });
            const misBeforeReturn = await customerMis({ user: owner, from: '2025-06-01', to: '2025-06-15', q: '0077' });
            assert.equal(misBeforeReturn.rows.find((row) => row.unique_customer_id === '7/0077').period_net, beforeReturn.summary.period.eligible_net);

            const ashaProfile = await customerProfile({ user: owner, uniqueCustomerId: '7/0012' });
            assert.deepEqual(ashaProfile.summary.dates.birthday, { source: '1985-03-10', effective: '1985-03-10', corrected: false });
            assert.equal(ashaProfile.summary.dates.corrected_by_name, null, 'no correction, no corrector');
            assert.equal(ashaProfile.field_ownership.birthday, 'source');
            assert.deepEqual(pick(ashaProfile.summary.kitty, ['accounts_total', 'accounts_active', 'accounts_closed']), { accounts_total: 3, accounts_active: 0, accounts_closed: 0 });
            assert.equal(ashaProfile.summary.purchase.average_bill_value, '6500.00');
            assert.equal(ashaProfile.summary.purchase.last_bill.unique_bill_id, '2025/7/1004');
            assert.deepEqual(pick(ashaProfile.summary.follow_up, ['open_tasks', 'overdue_tasks', 'next_task_due_at', 'current_assignee_name']),
                { open_tasks: 0, overdue_tasks: 0, next_task_due_at: null, current_assignee_name: null });
        });

        await t.test('inactivity: never purchased needs a configured history start and complete sales coverage; otherwise history unknown', async () => {
            try {
                const segmentsOf = async (key) => (await customerProfile({ user: owner, uniqueCustomerId: key })).summary.segments;
                delete process.env.SALES_HISTORY_START;
                assert.deepEqual(pick(await segmentsOf('7/99'), ['inactivity_bucket', 'inactivity_reason', 'history_start_config']),
                    { inactivity_bucket: 'history_unknown', inactivity_reason: 'history_start_unknown', history_start_config: 'not_configured' });
                process.env.SALES_HISTORY_START = '2022-04-01';
                assert.deepEqual(pick(await segmentsOf('7/99'), ['inactivity_bucket', 'history_start', 'coverage_complete', 'repeat_buyer', 'kitty_member']),
                    { inactivity_bucket: 'never_purchased', history_start: '2022-04-01', coverage_complete: true, repeat_buyer: false, kitty_member: false });
                await db.query("INSERT INTO sales.branch_heal_queue (sale_date, branch_code, status) VALUES ('2025-01-01', 'CHK', 'pending')");
                assert.deepEqual(pick(await segmentsOf('7/99'), ['inactivity_bucket', 'inactivity_reason', 'coverage_complete']),
                    { inactivity_bucket: 'history_unknown', inactivity_reason: 'coverage_incomplete', coverage_complete: false });
                await db.query("UPDATE sales.branch_heal_queue SET status = 'healed' WHERE branch_code = 'CHK'");
                assert.equal((await segmentsOf('7/99')).inactivity_bucket, 'never_purchased');
                process.env.SALES_HISTORY_START = '2024-05-01';
                assert.deepEqual(pick(await segmentsOf('7/99'), ['inactivity_bucket', 'inactivity_reason']),
                    { inactivity_bucket: 'history_unknown', inactivity_reason: 'created_before_history_start' });
                // A qualifying purchase decides the bucket whatever the history start.
                assert.equal((await segmentsOf('7/0012')).inactivity_bucket, classifyInactivity({ lastQualifyingPurchase: '2025-08-01', asOf: today }).inactivity_bucket);
            } finally {
                delete process.env.SALES_HISTORY_START;
                await db.query('DELETE FROM sales.branch_heal_queue');
            }
        });

        await t.test('inactivityBucketSql classifies exactly like classifyInactivity on PostgreSQL dates', async () => {
            const asOf = '2026-05-31';
            const sql = `SELECT ${inactivityBucketSql({
                lastPurchase: '$1::date', createdDate: '$2::date', historyStart: '$3::date', coverageComplete: '$4::boolean',
                asOfParam: '$5', months3Param: '$6', months6Param: '$7', months12Param: '$8',
            })} AS bucket`;
            const thresholds = [3, 6, 12].map((months) => calendarMonthsBefore(asOf, months));
            const cases = [
                ['2026-02-28', null, null, null], ['2026-03-01', null, null, null], ['2025-05-31', null, null, null],
                ['2025-06-01', null, null, null], ['2025-11-30', null, null, null], ['2025-12-01', null, null, null],
                ['2026-06-01', null, null, null], ['2026-05-31', '2025-01-01', '2022-04-01', false],
                [null, '2025-01-01', '2022-04-01', true], [null, '2021-06-01', '2022-04-01', true], [null, '2025-01-01', '2022-04-01', false],
                [null, '2025-01-01', null, true], [null, null, '2022-04-01', true], [null, '2022-04-01', '2022-04-01', true],
                [null, '2025-01-01', '2022-04-01', null],
            ];
            for (const [last, created, start, coverage] of cases) {
                const expected = classifyInactivity({ lastQualifyingPurchase: last, customerCreatedDate: created, historyStart: start, coverageComplete: coverage, asOf }).inactivity_bucket;
                const { rows } = await db.query(sql, [last, created, start, coverage, asOf, ...thresholds]);
                assert.equal(rows[0].bucket, expected, JSON.stringify({ last, created, start, coverage }));
            }
        });

        await t.test('without the workflow tables, tasks and follow-up calls report storage_not_configured while every other source still returns', async () => {
            await db.query(`ALTER TABLE crm.customer_activity_events RENAME TO customer_activity_events_w3_05_hidden;
                ALTER TABLE crm.customer_calls RENAME TO customer_calls_w3_05_hidden;
                ALTER TABLE crm.customer_tasks RENAME TO customer_tasks_w3_05_hidden;`);
            try {
                const timeline = await relatedRecords({ user: owner, uniqueCustomerId: '7/0077', section: 'timeline' });
                assert.equal(timeline.status, 'storage_not_configured');
                assert.equal(timeline.total, 19);
                assert.deepEqual(timeline.sources.follow_up_activity, { status: 'storage_not_configured', total: null });
                assert.deepEqual(timeline.sources.follow_up_calls, { status: 'storage_not_configured', total: null });
                assert.deepEqual(timeline.sources.qualifying_purchases, { status: 'ok', total: 2 });
                assert.equal(timeline.rows.some((event) => event.source === 'follow_up'), false);

                const calls = await relatedRecords({ user: owner, uniqueCustomerId: '7/0077', section: 'calls' });
                assert.equal(calls.status, 'storage_not_configured');
                assert.deepEqual(calls.rows.map((row) => row.source), ['scheme_calling', 'celebration'], 'scheme events are still returned');

                const tasks = await relatedRecords({ user: owner, uniqueCustomerId: '7/0077', section: 'tasks' });
                assert.deepEqual(pick(tasks, ['rows', 'total', 'status']), { rows: [], total: 0, status: 'storage_not_configured' });

                const meera = await customerProfile({ user: owner, uniqueCustomerId: '7/0077' });
                assert.equal(meera.sections.follow_up, 'storage_not_configured');
                assert.equal(meera.summary.follow_up.open_tasks, null);
                assert.equal(meera.summary.follow_up.next_scheme_follow_up_date, expectedCallback);
                assert.equal(meera.sections.kitty, 'ok');
                assert.equal(meera.summary.purchase.eligible_bill_count, 2);
                assert.equal((await directory({ user: owner, q: 'Meera' })).total, 1);
            } finally {
                await db.query(`ALTER TABLE crm.customer_tasks_w3_05_hidden RENAME TO customer_tasks;
                    ALTER TABLE crm.customer_calls_w3_05_hidden RENAME TO customer_calls;
                    ALTER TABLE crm.customer_activity_events_w3_05_hidden RENAME TO customer_activity_events;`);
            }
            assert.equal((await relatedRecords({ user: owner, uniqueCustomerId: '7/0077', section: 'tasks' })).status, 'ok');
        });

        await t.test('scope: the profile policy refuses other roles before any query; scope SQL and RSO calling context select the right customers', async () => {
            const statements = [];
            pool.query = (sql, params) => { statements.push(sql); return db.query(sql, params); };
            try {
                // OQ-05 (W8-04): every role outside CUSTOMER_PROFILE_ROLES, known or unknown.
                for (const user of [{ role: 'inventory', branch_ids: [7] }, { role: 'vendor' }, { role: 'store_manager', emp_code: '77', branch_ids: [7] }]) {
                    await assert.rejects(customerProfile({ user, uniqueCustomerId: '7/0012' }), { status: 403 });
                    await assert.rejects(directory({ user }), { status: 403 });
                    await assert.rejects(relatedRecords({ user, uniqueCustomerId: '7/0012', section: 'timeline' }), { status: 403 });
                    await assert.rejects(customerBill({ user, uniqueCustomerId: '7/0012', billId: '2025/7/1001' }), { status: 403 });
                }
            } finally {
                pool.query = db.query.bind(db);
            }
            assert.equal(statements.length, 0, 'refused before any query');
            // Inside the policy a role reads only its own scope.
            assert.equal((await customerProfile({ user: { role: 'admin' }, uniqueCustomerId: '7/0012' })).lifetime.lifetime_net, profile.lifetime.lifetime_net);
            for (const user of [{ role: 'branch_manager', branch_ids: [8] }, { role: 'user', emp_code: '88', branch_ids: [7] }]) {
                assert.equal(await customerProfile({ user, uniqueCustomerId: '7/0012' }), null, `${user.role}: outside its scope`);
            }

            // The shared builder's SQL (enabled per role by W8-04) on real rows.
            const visible = async (accessScope, user) => {
                const scope = buildCustomerScope(accessScope, user, { alias: 'c', start: 1 });
                if (!scope) return null;
                const { rows } = await db.query(`SELECT c.unique_customer_id FROM crm.v_customers c WHERE ${scope.predicate}`, scope.params);
                return rows.map((row) => row.unique_customer_id).sort();
            };
            assert.deepEqual(await visible('full_business', owner), ['7/0012', '7/0077', '7/12', '7/99', '8/0012']);
            assert.deepEqual(await visible('authorized_showrooms', { branch_ids: [8] }), ['8/0012']);
            assert.deepEqual(await visible('own_and_assigned_customers', { emp_code: '88', branch_ids: [7] }), ['7/99']);
            assert.deepEqual(await visible('own_and_assigned_customers', { emp_code: 'RSO', account_type: 'employee', sub: 31, branch_ids: [7] }), ['7/0077', '7/99'],
                'open assigned tasks only; a completed task grants nothing');
            assert.deepEqual(await visible('own_and_assigned_customers', { emp_code: '66', branch_ids: [7] }), [], "another showroom's RSO sees nothing here");

            const assignee = { role: 'user', account_type: 'employee', sub: 31, emp_code: 'RSO', branch_ids: [7] };
            const assigned = await callingContext({ user: assignee, uniqueCustomerId: '7/99' });
            assert.equal(assigned.identity.customer_name, 'Ravi Synthetic');
            assert.equal(assigned.access_scope, 'own_and_assigned_customers');
            assert.deepEqual(pick(assigned.lifetime, ['total_bills', 'lifetime_net']), { total_bills: 0, lifetime_net: '0.00' });
            assert.equal(await callingContext({ user: assignee, uniqueCustomerId: '7/12' }), null, 'a completed task no longer grants access');
            assert.equal(await callingContext({ user: assignee, uniqueCustomerId: '7/0012' }), null);
            assert.equal(await callingContext({ user: { ...assignee, branch_ids: [8] }, uniqueCustomerId: '7/99' }), null);
            const ownerRso = await callingContext({ user: { role: 'user', emp_code: '77', branch_ids: [7] }, uniqueCustomerId: '7/0012' });
            assert.equal(ownerRso.lifetime.lifetime_net, profile.lifetime.lifetime_net);
        });

        await t.test('a failed matview refresh marks linked-bill responses stale and keeps the last success time', async () => {
            const before = await directory({ user: owner, q: 'Asha' });
            assert.equal(before.stale, false);
            assert.equal(before.stale_reason, null);
            const stored = JSON.parse((await db.query('SELECT note FROM payments.system_flags WHERE flag = $1', [BILL_NET_REFRESH_FLAG])).rows[0].note);
            assert.equal(stored.ok, true);
            assert.equal(new Date(stored.last_success_at).toISOString(), before.bills_as_of);

            console.error = () => {};
            pool.query = (sql, params) => (/REFRESH MATERIALIZED VIEW/.test(sql)
                ? Promise.reject(new Error('Synthetic refresh failure')) : db.query(sql, params));
            await refreshAnalyticsCache({ force: true });
            pool.query = db.query.bind(db);
            console.error = originalError;

            const after = await directory({ user: owner, q: 'Asha' });
            assert.equal(after.stale, true);
            assert.equal(after.stale_reason, 'refresh_failed');
            assert.equal(after.bills_as_of, before.bills_as_of);
            assert.equal((await customerProfile({ user: owner, uniqueCustomerId: '7/0012' })).stale, true);
            assert.equal((await relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'bills' })).stale, true);
            assert.equal((await relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'payments' })).stale, true);

            await refreshAnalyticsCache({ force: true });
            const recovered = await directory({ user: owner, q: 'Asha' });
            assert.equal(recovered.stale, false);
            assert.ok(Date.parse(recovered.bills_as_of) >= Date.parse(before.bills_as_of));
        });

        /* ─── W4-05: directory filters, ranked search, coverage, shared mobiles ─── */
        const plusDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
        const keysOf = (result) => result.rows.map((row) => row.unique_customer_id);
        const everyKey = async (input) => {
            const first = await directory({ user: owner, ...input });
            const keys = keysOf(first);
            for (let page = 2; page <= first.pages; page += 1) keys.push(...keysOf(await directory({ user: owner, ...input, page })));
            return { keys, total: first.total, first };
        };
        const cycleStart = `${today.slice(0, 7)}-01`;
        const [cycleYear, cycleMonth] = cycleStart.split('-').map(Number);
        const previousCycle = new Date(Date.UTC(cycleYear, cycleMonth - 2, 1)).toISOString().slice(0, 10);
        let soon = plusDays(today, 3);
        if (soon.slice(5) === '02-29') soon = plusDays(today, 4);

        await t.test('W4-05 seed: a coverage showroom with one record of every link category, an empty showroom and shared mobiles', async () => {
            await db.query(`INSERT INTO core.branches (id, code, name, is_active, opened_on) VALUES
                (9, 'NRB', 'Synthetic coverage showroom', TRUE, '2022-04-01'),
                (10, 'EMP', 'Synthetic empty showroom', TRUE, '2022-04-01')`);
            await db.query(`INSERT INTO crm.customers (branch_id, cust_id, name, mobile, email, rso_name, rso_emp_code, created_date, birthday) VALUES
                (9, '0012', 'Priya Coverage', '+91 98765 43210', 'priya.coverage@example.invalid', 'Coverage RSO', 91, '2024-05-01', $1::date),
                (9, '00120', 'Priya Leading Zero', '9876543210', NULL, 'Coverage RSO', 91, '2024-05-02', NULL),
                (9, '10012', 'Kiran Kitty', '9123456780', NULL, NULL, NULL, '2024-05-03', NULL)`, [`1990-${soon.slice(5)}`]);
            await db.query(`
                INSERT INTO sales.transactions (sale_date, code, invno, tagid, qty, finalsalepricewithtax, _branch_id, _main_category, rsoname) VALUES
                    ('2025-07-01', 'NRB', 'C-D1', 'N-D1', 1, 900, 9, 'gold-plain', 'Coverage RSO-91'),
                    ('2025-07-02', 'NRB', 'C-A1', 'N-A1', 1, 800, 9, 'gold-plain', 'Coverage RSO-91'),
                    ('2025-07-03', 'NRB', 'C-B1', 'N-B1', 1, 700, 9, 'gold-plain', 'Coverage RSO-91'),
                    ('2025-07-04', 'NRB', 'C-U1', 'N-U1', 1, 600, 9, 'gold-plain', 'Coverage RSO-91'),
                    ('2025-07-05', 'NRB', '5555', 'N-S1', 1, 500, 9, 'gold-plain', 'Coverage RSO-91');   -- sales only
                INSERT INTO payments.collections (invoice_date, code, invoice_no, doc_id, customer_id, cut_name, rso_name, invoice_amt, cash, _branch_id) VALUES
                    ('2025-07-01', 'NRB', 'C-D1', 'N-DOC-D1', '0012', 'Priya Coverage', 'Coverage RSO-91', 900, 900, 9),        -- direct
                    ('2025-07-02', 'NRB', 'C-A1', 'N-DOC-A1', '0012', 'Priya Coverage', 'Coverage RSO-91', 400, 400, 9),        -- ambiguous
                    ('2025-07-02', 'NRB', 'C-A1', 'N-DOC-A2', '00120', 'Priya Leading Zero', 'Coverage RSO-91', 400, 400, 9),
                    ('2025-07-03', 'NRB', 'C-B1', 'N-DOC-B1', '', 'Walk-in synthetic', 'Coverage RSO-91', 700, 700, 9),       -- blank customer
                    ('2025-07-04', 'NRB', 'C-U1', 'N-DOC-U1', '7777', 'Not in master', 'Coverage RSO-91', 600, 600, 9);      -- unknown customer
                INSERT INTO kitty.scheme_customer_accounts (source_record_key, _branch_id, branch_code, customer_id, scheme_group_id, scheme_account_no,
                        enrollment_date, account_close_date, seen_now, is_actionable) VALUES
                    ('9/10012/K1/00911/2025-01-01', 9, 'NRB', '10012', 'K1', '00911', '2025-01-01', NULL, TRUE, TRUE),
                    ('9/10012/K2/00912/2024-01-01', 9, 'NRB', '10012', 'K2', '00912', '2024-01-01', '2025-01-01', TRUE, FALSE),
                    ('9/10012/K1/00911/2023-01-01', 9, 'NRB', '10012', 'K1', '00911', '2023-01-01', NULL, FALSE, FALSE),
                    ('9/00120/K5/00915/2024-06-01', 9, 'NRB', '00120', 'K5', '00915', '2024-06-01', '2025-06-01', FALSE, FALSE),
                    ('9/8888/K3/00913/2025-02-01', 9, 'NRB', '8888', 'K3', '00913', '2025-02-01', NULL, TRUE, TRUE),       -- no customer record
                    ('ZZX/4444/K4/00914/2025-03-01', NULL, 'ZZX', '4444', 'K4', '00914', '2025-03-01', NULL, TRUE, FALSE);  -- no showroom
                INSERT INTO crm.customer_tasks (customer_id, reason, assigned_employee_id, task_state, due_at)
                    SELECT id, 'W405 first callback', 31, 'assigned', NOW() + INTERVAL '2 days' FROM crm.customers WHERE unique_customer_id = '9/10012';
                INSERT INTO crm.customer_tasks (customer_id, reason, assigned_employee_id, task_state, due_at)
                    SELECT id, 'W405 second callback', NULL, 'open', NOW() + INTERVAL '3 days' FROM crm.customers WHERE unique_customer_id = '9/10012';
                INSERT INTO crm.customer_calls (task_id, customer_id, attempt_at, direction, business_outcome, remark, actor_type, actor_id, actor_name)
                    SELECT t.id, t.customer_id, NOW() - INTERVAL '1 hour', 'outbound', 'no_answer', 'W405 attempt', 'employee', 31, 'Synthetic assigned employee'
                      FROM crm.customer_tasks t WHERE t.reason = 'W405 first callback';
                INSERT INTO crm.sync_log (sync_kind, source, sp_rows, inserted, updated, skipped, status, started_at, finished_at)
                    VALUES ('day', 'fixture', 10, 2, 3, 4, 'ok', NOW() - INTERVAL '1 hour', NOW() - INTERVAL '59 minutes');`);
            await db.query(`INSERT INTO crm.scheme_call_tasks (cycle_month, scheme_account_key, branch_id, customer_id, customer_name, scheme_group_id, scheme_account_no, rso_name, rso_emp_code) VALUES
                ($1::date, '9/00120/K5/00915/2024-06-01', 9, '00120', 'Priya Leading Zero', 'K5', '00915', 'Coverage RSO', 91),
                ($1::date, '9/0012/K6/00916/2024-06-01', 9, '0012', 'Priya Coverage', 'K6', '00916', 'Coverage RSO', 91),
                ($2::date, '9/0012/K6/00916/2024-06-01', 9, '0012', 'Priya Coverage', 'K6', '00916', 'Coverage RSO', 91),
                ($1::date, '9/8888/K3/00913/2025-02-01', 9, '8888', 'Unmatched synthetic', 'K3', '00913', 'Coverage RSO', 91)`, [cycleStart, previousCycle]);
            await db.query(`INSERT INTO crm.scheme_call_events (task_id, call_status, remark, follow_up_date, actor_id, actor_name, actor_role, created_at)
                SELECT id, 'no_answer', 'W405 scheme attempt', NULL, 31, 'Synthetic agent', 'user', NOW() - INTERVAL '30 minutes'
                  FROM crm.scheme_call_tasks WHERE scheme_account_key = '9/00120/K5/00915/2024-06-01' AND cycle_month = $1::date`, [cycleStart]);
            await db.query(`INSERT INTO crm.scheme_call_events (task_id, call_status, remark, follow_up_date, actor_id, actor_name, actor_role, created_at)
                SELECT id, 'payment_promised', 'W405 promise due today', $2::date, 31, 'Synthetic agent', 'user', NOW() - INTERVAL '20 minutes'
                  FROM crm.scheme_call_tasks WHERE scheme_account_key = '9/0012/K6/00916/2024-06-01' AND cycle_month = $1::date`, [cycleStart, today]);
            // A follow-up date on last month's read-only register is history, never an open or overdue callback.
            await db.query(`INSERT INTO crm.scheme_call_events (task_id, call_status, remark, follow_up_date, actor_id, actor_name, actor_role, created_at)
                SELECT id, 'follow_up', 'W405 old register', $2::date, 31, 'Synthetic agent', 'user', NOW() - INTERVAL '20 days'
                  FROM crm.scheme_call_tasks WHERE scheme_account_key = '9/0012/K6/00916/2024-06-01' AND cycle_month = $1::date`, [previousCycle, plusDays(cycleStart, -5)]);
            await refreshAnalyticsCache({ force: true });
        });

        await t.test('W4-05 ranked search: invoice 1949 across FYs and showrooms at rank 0 with context; 0012 before 00120; formatted phone; exact email and Kitty; unlinked bills', async () => {
            const bills = await directory({ user: owner, q: '1949' });
            assert.deepEqual(keysOf(bills), ['7/12', '8/0012', '7/0077']);
            assert.ok(bills.rows.every((row) => row.match_rank === 0 && row.match_type === 'bill'), 'every repeated-invoice customer is an exact match');
            assert.equal(bills.exact_match_count, 3);
            const context = Object.fromEntries(bills.rows.map((row) => [row.unique_customer_id, row.matched_bills.map((bill) => pick(bill, ['unique_bill_id', 'fy', 'branch_code', 'invoice_no']))]));
            assert.deepEqual(context, {
                '7/12': [{ unique_bill_id: '2024/7/1949', fy: 2024, branch_code: 'CHK', invoice_no: '1949' }],
                '8/0012': [{ unique_bill_id: '2025/8/1949', fy: 2025, branch_code: 'DLK', invoice_no: '1949' }],
                '7/0077': [{ unique_bill_id: '2026/7/1949', fy: 2026, branch_code: 'CHK', invoice_no: '1949' }],
            });
            assert.deepEqual(pick(bills.unlinked_bill_matches, ['status', 'count']), { status: 'ok', count: 1 });
            assert.deepEqual(bills.unlinked_bill_matches.bills, [{ fy_year: 2025, branch_id: 7, branch_code: 'CHK', invoice_no: '1949', reason: 'ambiguous' }]);

            const codes = await directory({ user: owner, q: '0012' });
            assert.deepEqual(keysOf(codes), ['7/0012', '8/0012', '9/0012', '9/10012', '9/00120']);
            assert.deepEqual(codes.rows.map((row) => row.match_type), ['customer_code', 'customer_code', 'customer_code', 'text', 'text']);
            assert.equal(codes.exact_match_count, 3);

            const phone = await directory({ user: owner, q: '+91 98765 43210' });
            assert.deepEqual(keysOf(phone), ['9/0012', '9/00120'], 'both records sharing the mobile are returned, never merged');
            assert.deepEqual(phone.rows.map((row) => [row.match_rank, row.match_type, row.shared_mobile_records]), [[1, 'mobile', 1], [1, 'mobile', 1]]);
            assert.deepEqual(keysOf(await directory({ user: owner, q: '98765-43210' })), ['9/0012', '9/00120']);

            const email = await directory({ user: owner, q: 'PRIYA.COVERAGE@example.invalid' });
            assert.deepEqual(email.rows.map((row) => [row.unique_customer_id, row.match_rank, row.match_type]), [['9/0012', 1, 'email']]);

            const kitty = await directory({ user: owner, q: '00911' });
            assert.deepEqual(keysOf(kitty), ['9/10012']);
            assert.equal(kitty.rows[0].match_type, 'kitty_account');
            assert.deepEqual(kitty.rows[0].matched_kitty_accounts.map((account) => [account.scheme_account_no, account.seen_now]), [['00911', true], ['00911', false]]);
            assert.equal(kitty.exact_match_count, 1);

            const salesOnly = await directory({ user: owner, q: '5555' });
            assert.deepEqual(pick(salesOnly, ['total', 'rows']), { total: 0, rows: [] });
            assert.equal(salesOnly.unlinked_bill_matches.count, 1);
            assert.deepEqual(salesOnly.unlinked_bill_matches.bills, [{ fy_year: 2025, branch_id: 9, branch_code: 'NRB', invoice_no: '5555', reason: 'sales_only' }]);
            for (const q of ['%', '_', '\\']) assert.equal((await directory({ user: owner, q })).total, 0, `LIKE metacharacter ${q} stays literal`);
        });

        await t.test('W4-05 showrooms and owners: branchIds is one int[] filter; a closed showroom is a 400; owner and unassigned filters', async () => {
            assert.deepEqual((await directory({ user: owner, branchIds: '9,10' })).rows.map((row) => row.unique_customer_id).sort(), ['9/0012', '9/00120', '9/10012']);
            await assert.rejects(directory({ user: owner, branchIds: '12' }), { status: 400, message: INACTIVE_SHOWROOM_MESSAGE });
            await assert.rejects(directory({ user: owner, branchIds: '8,404' }), { status: 400 });
            assert.deepEqual(keysOf(await directory({ user: owner, ownerEmpCode: '91' })), ['9/0012', '9/00120']);
            assert.deepEqual(keysOf(await directory({ user: owner, ownerEmpCode: 'unassigned' })), ['9/10012']);
            const options = await directoryOptions({ user: owner });
            assert.equal(options.showrooms.some((row) => row.branch_id === 12), false);
            assert.deepEqual(options.owners.find((row) => row.rso_emp_code === 91), { rso_emp_code: 91, rso_name: 'Coverage RSO', customers: 2 });
        });

        await t.test('W4-05 segments: Kitty status, callbacks, last outcome and occasions from grouped CTEs, counted once per customer', async () => {
            const kittyAndTasks = await directory({ user: owner, branchIds: '9', kittyStatus: 'active', callback: 'scheduled' });
            assert.equal(kittyAndTasks.total, 1, 'three Kitty accounts and two tasks are one customer');
            assert.deepEqual(pick(kittyAndTasks.rows[0], ['unique_customer_id', 'kitty_status', 'kitty_accounts', 'kitty_active_accounts', 'open_tasks', 'overdue_tasks', 'callback_state', 'next_callback_source']),
                { unique_customer_id: '9/10012', kitty_status: 'active', kitty_accounts: 3, kitty_active_accounts: 1, open_tasks: 2, overdue_tasks: 0, callback_state: 'scheduled', next_callback_source: 'follow_up' });
            assert.equal((await directory({ user: owner, branchIds: '9', sort: 'next_callback' })).total, 3);

            assert.deepEqual(keysOf(await directory({ user: owner, kittyStatus: 'none' })), ['8/0012', '9/0012', '7/99'], 'retained snapshots are not "none"');
            assert.deepEqual(keysOf(await directory({ user: owner, kittyStatus: 'snapshot_only' })), ['7/0012', '7/12']);
            assert.deepEqual(keysOf(await directory({ user: owner, kittyStatus: 'closed_only' })), ['9/00120']);
            assert.deepEqual(keysOf(await directory({ user: owner, kittyStatus: 'active' })), ['9/10012', '7/0077']);

            const overdue = await directory({ user: owner, callback: 'overdue' });
            assert.deepEqual(keysOf(overdue), ['7/0077'], 'a completed past-due task and an old register follow-up are not overdue');
            assert.equal(overdue.callback_source, 'ok');
            const dueToday = await directory({ user: owner, callback: 'due_today' });
            assert.deepEqual(dueToday.rows.map((row) => pick(row, ['unique_customer_id', 'next_callback_source', 'next_scheme_callback_date', 'callback_state'])),
                [{ unique_customer_id: '9/0012', next_callback_source: 'scheme_calling', next_scheme_callback_date: today, callback_state: 'due_today' }]);
            assert.deepEqual(keysOf(await directory({ user: owner, callback: 'none' })), ['7/0012', '7/12', '8/0012', '9/00120']);

            const byCallback = await directory({ user: owner, sort: 'next_callback' });
            assert.deepEqual(keysOf(byCallback), ['7/0077', '9/0012', '7/99', '9/10012', '7/0012', '7/12', '8/0012', '9/00120'], 'earliest first, customers without a callback last');
            const stamps = byCallback.rows.slice(0, 4).map((row) => new Date(row.next_callback_at).getTime());
            assert.deepEqual([...stamps].sort((a, b) => a - b), stamps);
            assert.ok(byCallback.rows.slice(4).every((row) => row.next_callback_at === null));
            assert.deepEqual(keysOf(await directory({ user: owner, sort: 'next_callback', dir: 'desc' })).slice(0, 4), ['9/10012', '7/99', '9/0012', '7/0077'], 'NULLs stay last in both directions');

            const noAnswer = await directory({ user: owner, outcome: 'no_answer' });
            assert.deepEqual(noAnswer.rows.map((row) => [row.unique_customer_id, row.last_outcome, row.last_outcome_source]),
                [['9/10012', 'no_answer', 'follow_up'], ['9/00120', 'no_answer', 'scheme_calling']], 'both call sources match');
            const meera = (await directory({ user: owner, outcome: 'follow_up' })).rows.find((row) => row.unique_customer_id === '7/0077');
            assert.deepEqual(pick(meera, ['last_outcome', 'last_outcome_source']), { last_outcome: 'follow_up', last_outcome_source: 'scheme_calling' }, 'a later scheme event beats an older manual call');
            assert.deepEqual(keysOf(await directory({ user: owner, outcome: 'none' })), ['7/0012', '7/12', '8/0012', '7/99']);

            // Occasions: next observed occurrence of the effective (corrected) dates, 29 Feb on 28 Feb in non-leap years.
            const occasionDates = { '7/0012': ['1985-03-10', null], '7/0077': ['1990-08-15', '2016-02-29'], '9/0012': [`1990-${soon.slice(5)}`, null] };
            const expectedNext = Object.fromEntries(Object.entries(occasionDates).map(([key, [birthday, anniversary]]) => {
                const dates = [birthday, anniversary].filter(Boolean).map((date) => nextOccurrence(date, today));
                const next = dates.sort()[0];
                return [key, { next, days: daysBetween(today, next) }];
            }));
            for (const [window, limit] of [['next_7', 7], ['next_30', 30]]) {
                const expected = Object.entries(expectedNext).filter(([, value]) => value.days <= limit).map(([key]) => key).sort();
                assert.deepEqual(keysOf(await directory({ user: owner, occasion: window })).sort(), expected, window);
            }
            const byOccasion = await directory({ user: owner, sort: 'next_occasion' });
            const expectedOrder = Object.entries(expectedNext).sort(([ka, a], [kb, b]) => (a.next === b.next ? ka.localeCompare(kb) : a.next.localeCompare(b.next))).map(([key]) => key);
            assert.deepEqual(keysOf(byOccasion).slice(0, 3), expectedOrder);
            assert.ok(byOccasion.rows.slice(3).every((row) => row.next_occasion_date === null));
            const meeraRow = byOccasion.rows.find((row) => row.unique_customer_id === '7/0077');
            const meeraProfile = await customerProfile({ user: owner, uniqueCustomerId: '7/0077' });
            assert.deepEqual(pick(meeraRow, ['next_birthday', 'next_anniversary', 'next_occasion_date', 'next_occasion_type', 'days_until']),
                pick(meeraProfile.summary.occasions, ['next_birthday', 'next_anniversary', 'next_occasion_date', 'next_occasion_type', 'days_until']));
        });

        await t.test('W4-05 inactivity and cohort filters classify exactly like the profile summary', async () => {
            const allKeys = ['7/0012', '7/12', '7/99', '7/0077', '8/0012', '9/0012', '9/00120', '9/10012'];
            const fyStart = directoryClock(today).fyStart;
            const compare = async (label) => {
                const profiles = Object.fromEntries(await Promise.all(allKeys.map(async (key) => [key, await customerProfile({ user: owner, uniqueCustomerId: key })])));
                for (const bucket of INACTIVITY_BUCKETS) {
                    const expected = allKeys.filter((key) => profiles[key].summary.segments.inactivity_bucket === bucket).sort();
                    const { keys, first } = await everyKey({ inactivity: bucket });
                    assert.deepEqual(keys.sort(), expected, `${label}: ${bucket}`);
                    for (const row of first.rows) assert.equal(row.inactivity_bucket, bucket, `${label}: display bucket of ${row.unique_customer_id}`);
                }
                for (const cohort of ['existing', 'first_observed', 'unknown']) {
                    const expected = allKeys.filter((key) => {
                        const first = profiles[key].purchase_history.first_qualifying_purchase;
                        const actual = !first ? 'unknown' : (first < fyStart ? 'existing' : 'first_observed');
                        return actual === cohort;
                    }).sort();
                    assert.deepEqual((await everyKey({ cohort })).keys.sort(), expected, `${label}: cohort ${cohort}`);
                }
                return profiles;
            };
            try {
                delete process.env.SALES_HISTORY_START;
                await compare('no history start');
                process.env.SALES_HISTORY_START = '2022-04-01';
                await db.query("INSERT INTO sales.branch_heal_queue (sale_date, branch_code, status) VALUES ('2024-06-01', 'NRB', 'pending')");
                const withGap = await compare('history start with a pending NRB heal cell');
                assert.equal(withGap['9/00120'].summary.segments.inactivity_bucket, 'history_unknown');
                assert.equal(withGap['7/99'].summary.segments.inactivity_bucket, 'never_purchased');
                await db.query("UPDATE sales.branch_heal_queue SET status = 'healed' WHERE branch_code = 'NRB'");
                const healed = await compare('history start, coverage complete');
                assert.equal(healed['9/00120'].summary.segments.inactivity_bucket, 'never_purchased');
                const byPurchase = await directory({ user: owner, sort: 'last_purchase' });
                const lastPurchases = byPurchase.rows.map((row) => row.last_qualifying_purchase);
                const known = lastPurchases.filter(Boolean);
                assert.deepEqual(lastPurchases.slice(0, known.length), [...known].sort().reverse(), 'latest qualifying purchase first');
                assert.ok(lastPurchases.slice(known.length).every((value) => value === null));
            } finally {
                delete process.env.SALES_HISTORY_START;
                await db.query('DELETE FROM sales.branch_heal_queue');
            }
        });

        await t.test('W4-05 coverage: exactly one record in each link category, a no-data showroom with observed zeros, shared-mobile records', async () => {
            const coverage = await customerCoverage({ user: owner, branchIds: '9,10' });
            assert.deepEqual(coverage.showrooms.map((row) => row.code), ['EMP', 'NRB']);
            const [empty, nrb] = coverage.showrooms;
            assert.deepEqual(pick(nrb, ['customers', 'bills_direct', 'bills_ambiguous', 'bills_blank_customer', 'bills_unknown_customer', 'sales_only_bills',
                'kitty_accounts', 'kitty_accounts_unmatched', 'scheme_tasks', 'scheme_tasks_unmatched']), {
                customers: 3, bills_direct: 1, bills_ambiguous: 1, bills_blank_customer: 1, bills_unknown_customer: 1, sales_only_bills: 1,
                kitty_accounts: 5, kitty_accounts_unmatched: 1, scheme_tasks: 4, scheme_tasks_unmatched: 1,
            });
            for (const field of ['customers', 'bills_direct', 'bills_ambiguous', 'sales_only_bills', 'kitty_accounts_unmatched', 'scheme_tasks_unmatched']) {
                assert.equal(empty[field], 0, `EMP ${field} is an observed zero`);
            }
            assert.equal(coverage.basis, 'observed_counts');
            assert.deepEqual(coverage.unbranched_kitty_accounts, [{ branch_code: 'ZZX', accounts: 1 }]);
            assert.deepEqual(pick(coverage.crm_sync, ['status', 'skipped', 'sync_kind']), { status: 'recorded', skipped: 4, sync_kind: 'day' });
            /* U205: the link storage is not applied yet in this subtest, so the manual link
               counts are unknown (null), never zero; every other part loads. */
            const { manual_links: manualLinks, ...otherSections } = coverage.sections;
            assert.ok(Object.values(otherSections).every((state) => state === 'ok'));
            assert.equal(manualLinks, 'storage_not_configured');
            assert.deepEqual(pick(nrb, ['bills_manually_linked', 'bills_manually_unlinked', 'kitty_manually_linked', 'kitty_manually_unlinked']),
                { bills_manually_linked: null, bills_manually_unlinked: null, kitty_manually_linked: null, kitty_manually_unlinked: null });
            assert.equal(coverage.totals.bills_manually_linked, null);
            assert.equal(coverage.stale, false);
            const everything = await customerCoverage({ user: owner });
            assert.deepEqual(everything.showrooms.map((row) => row.code), ['CHK', 'DLK', 'EMP', 'NRB'], 'the closed showroom is not a coverage row');
            const chk = everything.showrooms.find((row) => row.code === 'CHK');
            assert.deepEqual(pick(chk, ['bills_ambiguous', 'bills_blank_customer', 'sales_only_bills']), { bills_ambiguous: 1, bills_blank_customer: 1, sales_only_bills: 1 });
            await assert.rejects(customerCoverage({ user: owner, branchIds: '12' }), { status: 400 });
            await assert.rejects(customerCoverage({ user: { role: 'admin' } }), { status: 403 });

            const shared = await relatedRecords({ user: owner, uniqueCustomerId: '9/0012', section: 'shared_mobile' });
            assert.deepEqual(pick(shared, ['total', 'status', 'label']), { total: 1, status: 'ok', label: 'Possible related records — not merged' });
            assert.deepEqual(shared.rows.map((row) => row.unique_customer_id), ['9/00120']);
            assert.deepEqual((await relatedRecords({ user: owner, uniqueCustomerId: '9/00120', section: 'shared_mobile' })).rows.map((row) => row.unique_customer_id), ['9/0012']);
            assert.deepEqual((await relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'shared_mobile' })).rows.map((row) => row.unique_customer_id), ['7/12']);
            assert.equal((await relatedRecords({ user: owner, uniqueCustomerId: '9/10012', section: 'shared_mobile' })).total, 0);
            const rows = Object.fromEntries((await directory({ user: owner, branchIds: '9' })).rows.map((row) => [row.unique_customer_id, row.shared_mobile_records]));
            assert.deepEqual(rows, { '9/10012': 0, '9/0012': 1, '9/00120': 1 });
        });

        await t.test('W4-05 performance shape: linked-bill sorts match the pre-W4-05 LATERAL row for row, with no per-customer SubPlan', async () => {
            const LEGACY_SORTS = {
                name: 'c.customer_name ASC NULLS LAST, c.unique_customer_id', last_bill: 'p.last_bill DESC NULLS LAST, c.unique_customer_id',
                gross: 'p.gross_value DESC NULLS LAST, c.unique_customer_id', bills: 'p.bill_count DESC NULLS LAST, c.unique_customer_id',
            };
            // The pre-W4-05 directory statements (crmCustomer.service.js before this package), verbatim apart from formatting
            // and the U209 bill count, which counts sale bills only (OQ-14).
            const legacy = async (sort, q) => {
                const params = q ? [`%${q}%`] : [];
                const where = q ? `TRUE AND (c.customer_name ILIKE $1 OR c.customer_id ILIKE $1 OR c.mobile ILIKE $1 OR c.email ILIKE $1
                    OR EXISTS (SELECT 1 FROM payments.v_bill_net b WHERE b.linked_unique_customer_id=c.unique_customer_id AND b.invoice_no ILIKE $1)
                    OR EXISTS (SELECT 1 FROM kitty.scheme_customer_accounts k WHERE k._branch_id=c.branch_id AND k.customer_id=c.customer_id
                          AND (k.scheme_account_no ILIKE $1 OR k.scheme_group_id ILIKE $1)))` : 'TRUE';
                const total = (await db.query(`SELECT COUNT(*)::int AS total FROM crm.v_customers c WHERE ${where}`, params)).rows[0].total;
                const { rows } = await db.query(`SELECT c.unique_customer_id, p.bill_count, p.last_bill::text AS last_bill, p.gross_value, p.net_value
                      FROM crm.v_customers c
                      LEFT JOIN LATERAL (SELECT COUNT(*) FILTER (WHERE b.sale_net_qty IS NOT NULL)::int AS bill_count, MAX(b.bill_first_date) AS last_bill,
                             COALESCE(SUM(b.gross_invoice_amt),0) AS gross_value, COALESCE(SUM(b.gross_invoice_amt-b.sales_return_value),0) AS net_value
                        FROM payments.v_bill_net b WHERE b.linked_unique_customer_id=c.unique_customer_id) p ON TRUE
                     WHERE ${where} ORDER BY ${LEGACY_SORTS[sort]} LIMIT 15 OFFSET 0`, params);
                return { total, rows };
            };
            for (const q of [undefined, 'Synthetic']) {
                for (const sort of Object.keys(LEGACY_SORTS)) {
                    const before = await legacy(sort, q);
                    const after = await directory({ user: owner, sort, q });
                    assert.equal(after.total, before.total, `${sort} ${q} total`);
                    assert.deepEqual(after.rows.map((row) => pick(row, ['unique_customer_id', 'bill_count', 'last_bill', 'gross_value', 'net_value'])),
                        before.rows, `${sort} ${q} page 1`);
                }
            }

            const statements = [];
            pool.query = (sql, params) => { statements.push({ sql, params }); return db.query(sql, params); };
            try {
                await directory({ user: owner, sort: 'last_bill' });
                await directory({ user: owner, sort: 'name', q: 'Asha' });
            } finally {
                pool.query = db.query.bind(db);
            }
            const nodesOf = (node, out = []) => { out.push(node); for (const child of node.Plans || []) nodesOf(child, out); return out; };
            for (const { sql, params } of statements.filter((statement) => /segments AS|page_customers AS/.test(statement.sql))) {
                const [explained] = (await db.query(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`, params)).rows[0]['QUERY PLAN'];
                const nodes = nodesOf(explained.Plan);
                for (const node of nodes.filter((entry) => entry['Relation Name'] === 'v_bill_net')) {
                    assert.equal(node['Actual Loops'], 1, 'payments.v_bill_net is read once per statement, never per customer');
                }
                if (/segments AS/.test(sql)) {
                    assert.equal(nodes.some((node) => node['Parent Relationship'] === 'SubPlan'), false, 'no correlated SubPlan in the page statement');
                }
            }
        });

        await t.test('W4-05 without the workflow tables: callbacks and outcomes fall back to scheme calling with storage_not_configured', async () => {
            await db.query(`ALTER TABLE crm.customer_activity_events RENAME TO customer_activity_events_w4_05_hidden;
                ALTER TABLE crm.customer_calls RENAME TO customer_calls_w4_05_hidden;
                ALTER TABLE crm.customer_tasks RENAME TO customer_tasks_w4_05_hidden;`);
            try {
                const overdue = await directory({ user: owner, callback: 'overdue' });
                assert.equal(overdue.callback_source, 'storage_not_configured');
                assert.equal(overdue.sections.callbacks, 'storage_not_configured');
                assert.deepEqual(keysOf(overdue), [], 'only scheme callbacks remain, and none is overdue');
                const dueToday = await directory({ user: owner, callback: 'due_today' });
                assert.deepEqual(keysOf(dueToday), ['9/0012']);
                assert.equal(dueToday.rows[0].open_tasks, null, 'missing task storage is null, never zero');
                const noAnswer = await directory({ user: owner, outcome: 'no_answer' });
                assert.deepEqual(keysOf(noAnswer), ['9/00120']);
                assert.equal(noAnswer.sections.last_outcome, 'storage_not_configured');
                assert.equal((await directory({ user: owner, sort: 'next_callback' })).total, 8);
            } finally {
                await db.query(`ALTER TABLE crm.customer_tasks_w4_05_hidden RENAME TO customer_tasks;
                    ALTER TABLE crm.customer_calls_w4_05_hidden RENAME TO customer_calls;
                    ALTER TABLE crm.customer_activity_events_w4_05_hidden RENAME TO customer_activity_events;`);
            }
            assert.equal((await directory({ user: owner, callback: 'overdue' })).callback_source, 'ok');
        });

        /* W11-02 (CRM-16): a celebration call is a crm.customer_calls attempt
           under its day's occasion task; crm.celebrations keeps the current
           status. Customer 360 lists the call once, labelled celebration, and
           the day's remark once. Runs last: history rows are append-only. */
        await t.test('W11-02: one celebration call appears once in calls and timeline, labelled celebration; a day without history still shows its status', async () => {
            await db.query(`
                INSERT INTO crm.celebrations (branch_id, cust_id, celebration_date, call_status, notes, wished_by, wished_by_name, wished_at, updated_at) VALUES
                    (7, '99', '2026-09-10', 'wished', 'Wished on the day', 31, 'Synthetic agent', '2026-09-10 11:00:00+05:30', '2026-09-10 15:00:00+05:30'),
                    (7, '99', '2025-09-10', 'no_answer', 'Older day, before history', 31, 'Synthetic agent', NULL, '2025-09-10 12:00:00+05:30');
                INSERT INTO crm.customer_tasks (customer_id, workflow, source_event_key, source_type, source_ref, reason, task_state, due_at, completed_at)
                    SELECT id, 'occasion', 'occasion:7:99:2026-09-10', 'occasion', '2026-09-10', 'Birthday call for 10 Sep 2026', 'completed',
                           '2026-09-11 00:00:00+05:30', '2026-09-10 11:05:00+05:30'
                      FROM crm.customers WHERE unique_customer_id = '7/99';
                INSERT INTO crm.customer_calls (task_id, customer_id, attempt_at, created_at, direction, business_outcome, remark, actor_type, actor_id, actor_name)
                    SELECT t.id, t.customer_id, '2026-09-10 11:00:00+05:30', '2026-09-10 11:05:00+05:30', 'outbound', 'wished', 'Wished on the day', 'employee', 31, 'Synthetic agent'
                      FROM crm.customer_tasks t WHERE t.source_event_key = 'occasion:7:99:2026-09-10';
                INSERT INTO crm.customer_activity_events (customer_id, task_id, call_id, event_type, actor_type, actor_id, actor_name, reason, after_state, request_key, request_fingerprint, result, created_at)
                    SELECT l.customer_id, l.task_id, l.id, 'occasion_call_logged', 'employee', 31, 'Synthetic agent', l.remark,
                           '{"task_state":"completed","celebration":{"call_status":"wished","celebrated":false}}'::jsonb, 'w11-02-c360-call', 'fixture', '{}'::jsonb, l.created_at
                      FROM crm.customer_calls l JOIN crm.customer_tasks t ON t.id = l.task_id WHERE t.source_event_key = 'occasion:7:99:2026-09-10';
                INSERT INTO crm.customer_activity_events (customer_id, task_id, call_id, event_type, actor_type, actor_id, actor_name, reason, after_state, request_key, request_fingerprint, result, created_at)
                    SELECT t.customer_id, t.id, NULL, 'occasion_note', 'employee', 31, 'Synthetic agent', 'Gift delivered',
                           '{"task_state":"completed","celebration":{"call_status":"wished","celebrated":false}}'::jsonb, 'w11-02-c360-note', 'fixture', '{}'::jsonb, '2026-09-10 15:00:00+05:30'
                      FROM crm.customer_tasks t WHERE t.source_event_key = 'occasion:7:99:2026-09-10';`);
            const calls = await relatedRecords({ user: owner, uniqueCustomerId: '7/99', section: 'calls' });
            assert.equal(calls.status, 'ok');
            assert.deepEqual(calls.sources, {
                scheme_calling: { status: 'ok', total: 0 }, follow_up: { status: 'ok', total: 1 }, celebration: { status: 'ok', total: 1 },
            }, 'the attempt from the call history, and only the older day from crm.celebrations');
            assert.deepEqual(calls.rows.map((row) => pick(row, ['source', 'outcome', 'reference', 'remark'])), [
                { source: 'celebration', outcome: 'wished', reference: '2026-09-10', remark: 'Wished on the day' },
                { source: 'celebration', outcome: 'no_answer', reference: '2025-09-10', remark: 'Older day, before history' },
            ]);
            assert.equal(calls.rows[0].event_at.toISOString(), '2026-09-10T05:30:00.000Z', 'the attempt time');

            const timeline = await relatedRecords({ user: owner, uniqueCustomerId: '7/99', section: 'timeline' });
            assert.deepEqual([timeline.sources.follow_up_calls.total, timeline.sources.follow_up_activity.total, timeline.sources.celebration_calls.total], [1, 1, 1]);
            const celebrationEvents = timeline.rows.filter((event) => event.source === 'celebration');
            assert.deepEqual(celebrationEvents.map((event) => pick(event, ['event_type', 'status', 'reference', 'detail'])), [
                { event_type: 'occasion_note', status: 'wished', reference: '2026-09-10', detail: 'Gift delivered' },
                { event_type: 'celebration_call', status: 'wished', reference: '2026-09-10', detail: 'Wished on the day' },
                { event_type: 'celebration_call', status: 'no_answer', reference: '2025-09-10', detail: 'Older day, before history' },
            ]);
            assert.deepEqual(celebrationEvents[0].link, { type: 'celebration', celebration_date: '2026-09-10' });
            assert.equal(timeline.rows.some((event) => event.source === 'follow_up'), false, 'no celebration row is labelled a follow-up');
        });

        /* U204 / U220: with crm.customer_link_overrides applied, the timeline
           lists each correction for both customers, payment documents follow the
           current link, and the profile's Kitty and Bills counts equal their
           lists. Runs last: the override history is append-only. */
        await t.test('link overrides: timeline corrections for both customers, override-aware bill_linked, Kitty and Bills counts equal their lists', async () => {
            await db.query(await sqlFile('../db/migrations/2026_09_21_customer_link_overrides.sql'));
            resetLinkOverrideCache();
            const idOf = async (key) => (await db.query('SELECT id FROM crm.customers WHERE unique_customer_id = $1', [key])).rows[0].id;
            const [ashaId, twelveId] = [await idOf('7/0012'), await idOf('7/12')];
            const override = (index, entityType, entityKey, customerId, previousId, previousMethod, reason) => db.query(`
                INSERT INTO crm.customer_link_overrides (entity_type, entity_key, action, customer_id, previous_customer_id, previous_link_method,
                    reason, actor_type, actor_id, actor_name, actor_role, request_key, request_fingerprint, result, created_at)
                VALUES ($1, $2, 'link', $3, $4, $5, $6, 'admin', 1, 'Synthetic admin', 'super_admin', $7, repeat('a', 64), '{}'::jsonb,
                        '2026-09-18 10:00:00+05:30'::timestamptz + make_interval(mins => $8::int))`,
            [entityType, entityKey, customerId, previousId, previousMethod, reason, `cleanup-r1-g6-link-${index}`, index]);
            await override(1, 'kitty_account', '7/12/G3/00053/2025-01-01', ashaId, twelveId, 'direct', 'Synthetic: same person, Kitty opened under the other code');
            await override(2, 'bill', '2024/7/1949', ashaId, twelveId, 'direct', 'Synthetic: bill belongs to the 0012 record');
            await override(3, 'bill', '2025/7/1949', ashaId, null, 'none', 'Synthetic: ambiguous bill reviewed');

            /* U220: the profile counts run over each list's own effective set. */
            for (const [key, kittyTotal, billTotal] of [['7/0012', 4, 5], ['7/12', 0, 0]]) {
                const profile = await customerProfile({ user: owner, uniqueCustomerId: key });
                const kitty = await relatedRecords({ user: owner, uniqueCustomerId: key, section: 'kitty' });
                assert.equal(kitty.link_overrides, 'ok');
                assert.equal(kitty.total, kittyTotal, key);
                assert.equal(profile.summary.kitty.accounts_total, kitty.total, `${key}: Kitty KPI equals the Kitty list`);
                assert.equal(profile.summary.kitty.link_basis, 'source_links_then_current_manual_overrides');
                const bills = await relatedRecords({ user: owner, uniqueCustomerId: key, section: 'bills' });
                assert.equal(bills.total, billTotal, key);
                assert.equal(profile.summary.bills.sale_bills_total, bills.total, `${key}: Bills tab count equals the Bills list`);
            }

            /* U204 (2): bill_linked follows the current manual link. */
            const ashaDocs = await relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'payments' });
            assert.equal(ashaDocs.link_overrides, 'ok');
            assert.deepEqual(pick(ashaDocs.rows.find((row) => row.doc_id === 'D-X1'), ['ambiguous', 'bill_linked']), { ambiguous: true, bill_linked: true },
                'a current manual link gives the reviewed bill to this customer');
            assert.equal(ashaDocs.rows.find((row) => row.doc_id === 'D-A').bill_linked, true, 'an untouched source link still applies');
            const twelveDocs = await relatedRecords({ user: owner, uniqueCustomerId: '7/12', section: 'payments' });
            assert.deepEqual(twelveDocs.rows.map((row) => pick(row, ['doc_id', 'bill_linked'])), [{ doc_id: 'D-FY24', bill_linked: false }],
                'the override removed the source link, so the document no longer links its bill here');

            /* U204 (1): one correction event per override, on both customers. */
            const ashaTimeline = await relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'timeline' });
            assert.deepEqual(ashaTimeline.sources.link_overrides, { status: 'ok', total: 3 });
            const ashaEvents = [];
            for (let page = 1; page <= ashaTimeline.pages; page += 1) {
                ashaEvents.push(...(await relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'timeline', page })).rows);
            }
            assert.deepEqual(ashaEvents.filter((event) => event.arm === 'link_overrides').map((event) => pick(event, ['event_type', 'source', 'precision', 'reference', 'actor', 'status', 'detail'])), [
                { event_type: 'link', source: 'customer_links', precision: 'timestamp', reference: '2025/7/1949', actor: 'Synthetic admin', status: 'link',
                    detail: 'Bill 2025/7/1949 linked to this customer · Synthetic: ambiguous bill reviewed' },
                { event_type: 'link', source: 'customer_links', precision: 'timestamp', reference: '2024/7/1949', actor: 'Synthetic admin', status: 'link',
                    detail: 'Bill 2024/7/1949 linked to this customer · Synthetic: bill belongs to the 0012 record' },
                { event_type: 'link', source: 'customer_links', precision: 'timestamp', reference: '7/12/G3/00053/2025-01-01', actor: 'Synthetic admin', status: 'link',
                    detail: 'Kitty account 7/12/G3/00053/2025-01-01 linked to this customer · Synthetic: same person, Kitty opened under the other code' },
            ]);
            const twelveTimeline = await relatedRecords({ user: owner, uniqueCustomerId: '7/12', section: 'timeline' });
            assert.deepEqual(twelveTimeline.sources.link_overrides, { status: 'ok', total: 2 });
            assert.deepEqual(twelveTimeline.rows.filter((event) => event.arm === 'link_overrides').map((event) => event.detail), [
                'Bill 2024/7/1949 moved to another customer · Synthetic: bill belongs to the 0012 record',
                'Kitty account 7/12/G3/00053/2025-01-01 moved to another customer · Synthetic: same person, Kitty opened under the other code',
            ]);
            /* Meera has no correction: the arm is present and empty. */
            const meeraTimeline = await relatedRecords({ user: owner, uniqueCustomerId: '7/0077', section: 'timeline' });
            assert.deepEqual(meeraTimeline.sources.link_overrides, { status: 'ok', total: 0 });

            /* U205 (C360-06): link coverage counts the current manual corrections per showroom. */
            const linkCoverage = await customerCoverage({ user: owner, branchIds: '7,9' });
            assert.equal(linkCoverage.sections.manual_links, 'ok');
            const [seven, nine] = linkCoverage.showrooms;
            assert.deepEqual(pick(seven, ['code', 'bills_manually_linked', 'bills_manually_unlinked', 'kitty_manually_linked', 'kitty_manually_unlinked']),
                { code: 'CHK', bills_manually_linked: 2, bills_manually_unlinked: 0, kitty_manually_linked: 1, kitty_manually_unlinked: 0 });
            assert.deepEqual(pick(nine, ['bills_manually_linked', 'kitty_manually_linked']), { bills_manually_linked: 0, kitty_manually_linked: 0 },
                'a showroom without corrections reads observed zeros once the part loaded');
            assert.equal(linkCoverage.totals.bills_manually_linked, 2);
            resetLinkOverrideCache();
        });
    } finally {
        console.error = originalError;
        pool.query = originalQuery;
        pool.connect = originalConnect;
        if (originalTimezone === undefined) delete process.env.TZ;
        else process.env.TZ = originalTimezone;
        if (originalHistoryStart === undefined) delete process.env.SALES_HISTORY_START;
        else process.env.SALES_HISTORY_START = originalHistoryStart;
        await db.query('DROP SCHEMA IF EXISTS crm, kitty, payments, sales, core, hr, inventory, collections CASCADE').catch(() => {});
        await disposable.close();
    }
});
