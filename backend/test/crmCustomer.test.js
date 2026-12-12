import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { getCustomer, getCustomerCoverage, getCustomerDirectory, getCustomerRecords } from '../src/controllers/crm.controller.js';
import {
    buildCustomerScope, buildDirectoryIdentityStatement, buildDirectoryPageStatement, contactMasked, CONTACT_FULL_VALUE_ROLES,
    COVERAGE_PART_NAMES, customerBill, customerCoverage,
    customerProfileAccess, customerScope, CUSTOMER_ANALYTICS_ROLES, CUSTOMER_PROFILE_ROLE_NAMES, CUSTOMER_PROFILE_ROLES, directory,
    directoryClock, directoryOptions, DIRECTORY_OUTCOMES, FOLLOW_UP_CALL_OUTCOMES, fyBounds, INACTIVE_SHOWROOM_MESSAGE, maskEmail,
    maskMobile, ONE_RECORD_BASIS, parseBillId, parseDirectoryFilters, relatedRecords, RELATED_SECTIONS, rollupSetOf, SCHEME_CALL_OUTCOMES,
    TIMELINE_ARMS, TIMELINE_ARM_KEYS_WITH_LINKS,
} from '../src/services/crmCustomer.service.js';
import { resetLinkOverrideCache } from '../src/services/crmLinkOverrides.service.js';
import {
    ACTION_TASK_BASIS, callingContext, customerProfile, CUSTOMER_FINANCIAL_SUMMARY_SCOPES, followUpTaskScope, profileFieldOwnership,
} from '../src/services/crmInsights.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';
import { monthsBefore, observedRecency } from '../src/services/crmCustomerMis.service.js';
import {
    calendarMonthsBefore, classifyInactivity, effectiveHistoryStart, INACTIVITY_BUCKETS, salesHistoryStartConfig, todayIST,
} from '../src/services/customerPurchaseHistory.service.js';
import { linkableMobileValueSql } from '../src/services/mobileIdentity.service.js';
import { CALL_STATUSES, list as schemeList, currentCycleMonth } from '../src/services/schemeCalling.service.js';
import { listTasks, taskDetail } from '../src/services/customerWorkflow.service.js';
import { refreshAnalyticsCache } from '../src/services/paymentsStorage.service.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';

const owner = { role: 'super_admin' };
const IDENTITY = { id: 501, branch_id: 7, customer_id: '0012', unique_customer_id: '7/0012' };
const withQueries = async (query, work) => {
    const original = pool.query;
    pool.query = query;
    try { return await work(); } finally { pool.query = original; }
};
const pickFields = (row, fields) => Object.fromEntries(fields.map((field) => [field, row?.[field]]));
const quietly = async (work) => {
    const { warn, error } = console;
    console.warn = () => {};
    console.error = () => {};
    try { return await work(); } finally { console.warn = warn; console.error = error; }
};
const missing = (relation) => Object.assign(new Error(`relation "crm.${relation}" does not exist`), { code: '42P01' });
const isIdentity = (sql) => /FROM crm\.v_customers c\s+WHERE c\.unique_customer_id=\$1/.test(sql);
const daysAfter = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/* ─── W8-04: role-scoped Customer 360 (owner decision OQ-05) ──────────── */

const ADMIN = { role: 'admin' };
const BRANCH_MANAGER = { role: 'branch_manager', branch_ids: [7] };
const RSO_09 = { role: 'user', emp_code: '09', branch_ids: [7], account_type: 'employee', sub: 31 };

test('Customer 360 policy (OQ-05): six staff roles with their scopes; vendor, inventory and unknown roles are refused before any query', async () => {
    assert.deepEqual({ ...CUSTOMER_PROFILE_ROLES }, {
        super_admin: 'full_business', admin: 'full_business',
        branch_manager: 'authorized_showrooms', manager: 'authorized_showrooms', floor_manager: 'authorized_showrooms',
        user: 'own_and_assigned_customers',
    });
    assert.ok(Object.isFrozen(CUSTOMER_PROFILE_ROLES));
    assert.deepEqual([...CUSTOMER_PROFILE_ROLE_NAMES], ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user']);
    assert.equal(CUSTOMER_FINANCIAL_SUMMARY_SCOPES, CUSTOMER_PROFILE_ROLES, 'calling context and Customer 360 are one policy');
    assert.deepEqual([...CUSTOMER_ANALYTICS_ROLES], ['super_admin'], 'MIS, dashboards and link coverage stay CEO-only');
    assert.deepEqual([...RELATED_SECTIONS], ['bills', 'payments', 'kitty', 'tasks', 'calls', 'timeline', 'shared_mobile']);
    await withQueries(() => { throw new Error('Unauthorized database read'); }, async () => {
        for (const user of [undefined, { role: 'vendor' }, { role: 'inventory', branch_ids: [7] }, { role: 'store_manager', branch_ids: [7] }, { role: '__proto__' }]) {
            const label = JSON.stringify(user);
            await assert.rejects(directory({ user }), { status: 403 }, label);
            await assert.rejects(directory({ user, cohort: 'not-a-cohort' }), { status: 403 }, `${label}: refused before input validation`);
            await assert.rejects(directoryOptions({ user }), { status: 403 }, label);
            await assert.rejects(customerCoverage({ user }), { status: 403 }, label);
            for (const section of RELATED_SECTIONS) {
                await assert.rejects(relatedRecords({ user, uniqueCustomerId: '7/0012', section }), { status: 403 }, `${label} ${section}`);
            }
            await assert.rejects(customerBill({ user, uniqueCustomerId: '7/0012', billId: '2025/7/1001' }), { status: 403 }, label);
            await assert.rejects(customerProfile({ user, uniqueCustomerId: '7/0012' }), { status: 403 }, label);
            assert.equal(await callingContext({ user, uniqueCustomerId: '7/0012' }), null, `${label}: no calling context`);
            assert.deepEqual(await customerProfileAccess(user, [501]), new Set(), `${label}: no profile link`);
        }
        /* Link coverage stays CEO-only for every widened role. */
        for (const user of [ADMIN, BRANCH_MANAGER, RSO_09]) await assert.rejects(customerCoverage({ user }), { status: 403 }, JSON.stringify(user));
    });
});

test('customerScope per role: admins TRUE, managers their positive showrooms, an RSO own, scheme and assigned-task arms; nothing to match is FALSE', () => {
    for (const user of [owner, ADMIN]) {
        assert.deepEqual(customerScope(user, { start: 2 }), { sql: 'TRUE', params: [], access_scope: 'full_business', usesTasks: false });
    }
    for (const role of ['branch_manager', 'manager', 'floor_manager']) {
        assert.deepEqual(customerScope({ role, branch_ids: [7, '7', 0, -2] }, { start: 2 }),
            { sql: 'c.branch_id = ANY($2::int[])', params: [[7]], access_scope: 'authorized_showrooms', usesTasks: false }, role);
        assert.deepEqual(customerScope({ role, branch_ids: [] }), { sql: 'FALSE', params: [], access_scope: 'authorized_showrooms', usesTasks: false },
            `${role} without showrooms matches nobody`);
    }
    const rso = customerScope(RSO_09, { start: 2 });
    assert.equal(rso.access_scope, 'own_and_assigned_customers');
    assert.deepEqual(rso.params, [[7], 9, 31], "emp_code '09' is RSO 9; the employee account id is the assignee");
    assert.match(rso.sql, /^c\.branch_id = ANY\(\$2::int\[\]\)[\s\S]*?\bc\.rso_emp_code = \$3::int/);
    assert.match(rso.sql, /st\.customer_id = c\.customer_id\s+AND st\.rso_emp_code = \$3::int/, 'scheme tasks match on c.customer_id, never cust_id');
    assert.match(rso.sql, /ct\.customer_id = c\.id\s+AND ct\.assigned_employee_id = \$4::int/);
    assert.deepEqual(customerScope({ role: 'user', emp_code: 'ABC', branch_ids: [7] }),
        { sql: 'FALSE', params: [], access_scope: 'own_and_assigned_customers', usesTasks: false }, 'no digits and no employee account: nobody');
    assert.throws(() => customerScope({ role: 'inventory', branch_ids: [7] }), { status: 403 });
    assert.throws(() => customerScope({ role: 'vendor' }), { status: 403 });
});

test('an out-of-branch customer is a 404 for a branch manager: one scoped identity query and no bills, Kitty, calls or summary query', async () => {
    const calls = [];
    await withQueries(async (sql, params) => { calls.push({ sql, params }); return { rows: [] }; }, async () => {
        for (const section of RELATED_SECTIONS) {
            calls.length = 0;
            await assert.rejects(relatedRecords({ user: BRANCH_MANAGER, uniqueCustomerId: '8/0012', section }),
                { status: 404, message: 'Customer not found or outside your access.' }, section);
            assert.equal(calls.length, 1, `${section}: the identity query only`);
            assert.ok(isIdentity(calls[0].sql));
            assert.match(calls[0].sql, /c\.unique_customer_id=\$1 AND c\.branch_id = ANY\(\$2::int\[\]\)/);
            assert.deepEqual(calls[0].params, ['8/0012', [7]]);
        }
        calls.length = 0;
        await assert.rejects(customerBill({ user: BRANCH_MANAGER, uniqueCustomerId: '8/0012', billId: '2025/8/1001' }), { status: 404 });
        assert.equal(calls.length, 1);
        calls.length = 0;
        assert.equal(await customerProfile({ user: BRANCH_MANAGER, uniqueCustomerId: '8/0012' }), null);
        assert.equal(calls.length, 1);
        assert.match(calls[0].sql, /c\.unique_customer_id = \$1\s+AND c\.branch_id = ANY\(\$2::int\[\]\)/);
        assert.deepEqual(calls[0].params, ['8/0012', [7]]);
        const res = fakeResponse();
        calls.length = 0;
        await getCustomer({ user: BRANCH_MANAGER, params: { uniqueCustomerId: '8/0012' }, query: {} }, res);
        assert.equal(res.statusCode, 404);
        assert.equal(res.body.message, 'Customer not found or outside your access.');
        assert.equal(calls.length, 1);
        for (const { sql } of calls) assert.doesNotMatch(sql, /v_bill_net|scheme_customer_accounts|scheme_call_events|customer_calls|sales\./);
    });
});

test("an RSO with emp_code '09' reaches customers through RSO 9 only; the same scope gates related records and bills", async () => {
    const calls = [];
    await withQueries(async (sql, params) => {
        calls.push({ sql, params });
        if (isIdentity(sql)) return { rows: params[2] === 9 && params[0] === '7/0012' ? [IDENTITY] : [] };
        if (/COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 0 }] };
        return { rows: [] };
    }, async () => {
        const kitty = await relatedRecords({ user: RSO_09, uniqueCustomerId: '7/0012', section: 'kitty' });
        assert.equal(kitty.access_scope, 'own_and_assigned_customers');
        assert.match(calls[0].sql, /c\.rso_emp_code = \$3::int/);
        assert.deepEqual(calls[0].params, ['7/0012', [7], 9, 31]);
        calls.length = 0;
        await assert.rejects(relatedRecords({ user: { ...RSO_09, emp_code: '10' }, uniqueCustomerId: '7/0012', section: 'bills' }), { status: 404 });
        assert.equal(calls.length, 1, 'another RSO: the identity query only');
        assert.deepEqual(calls[0].params, ['7/0012', [7], 10, 31]);
    });
});

test('masking (OQ-05): mobile shows at most its last 4 digits, email its first character and domain; missing stays null', () => {
    assert.equal(maskMobile('+91 98765 43214'), '******3214');
    assert.equal(maskMobile('9876543214'), '******3214');
    assert.equal(maskMobile('12345'), '******', 'a short number reveals nothing');
    assert.equal(maskMobile('not recorded'), '******');
    for (const value of [null, undefined, '', '   ']) assert.equal(maskMobile(value), null, JSON.stringify(value));
    assert.equal(maskEmail('asha.synthetic@example.invalid'), 'a***@example.invalid');
    assert.equal(maskEmail('broken-address'), '***');
    assert.equal(maskEmail('trailing@'), '***');
    assert.equal(maskEmail(null), null);
    for (const value of ['9876543214', '+91-98765-43214', '09876543214']) {
        assert.ok((maskMobile(value).match(/\d/g) || []).length <= 4, value);
    }
    assert.deepEqual([...CONTACT_FULL_VALUE_ROLES], ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager']);
    for (const role of CONTACT_FULL_VALUE_ROLES) assert.equal(contactMasked({ role }), false, role);
    for (const user of [RSO_09, { role: 'inventory' }, undefined]) assert.equal(contactMasked(user), true, JSON.stringify(user));
});

const MASK_PROFILE = {
    id: 501, unique_customer_id: '7/0012', customer_id: '0012', customer_name: 'Synthetic customer', branch_id: 7, branch_code: 'CHK',
    mobile: '9876543214', email: 'asha.synthetic@example.invalid', created_date: '2024-04-02',
};
const maskedProfileResponder = (calls) => async (sql, params) => {
    calls.push({ sql, params });
    if (/FROM crm\.v_customers c\s+JOIN crm\.customers cu ON cu\.id = c\.id/.test(sql)) return { rows: [MASK_PROFILE] };
    if (/AS total_bills/.test(sql)) return { rows: [{ total_bills: 1, lifetime_net: '10.00' }] };
    if (/key_bills AS/.test(sql)) return { rows: [] };
    if (/AS accounts_total/.test(sql)) return { rows: [{ accounts_total: 0 }] };
    if (/open_tasks AS/.test(sql)) return { rows: [{ open_tasks: 0 }] };
    return { rows: [] };
};

test('profile: an RSO gets masked contacts and never the raw values; managers and admins get full values', async () => {
    const calls = [];
    const rsoProfile = await quietly(() => withQueries(maskedProfileResponder(calls), () => customerProfile({ user: RSO_09, uniqueCustomerId: '7/0012' })));
    assert.equal(rsoProfile.contact_masked, true);
    assert.equal(rsoProfile.access_scope, 'own_and_assigned_customers');
    assert.equal(rsoProfile.identity.mobile, '******3214');
    assert.equal(rsoProfile.identity.email, 'a***@example.invalid');
    const body = JSON.stringify(rsoProfile);
    assert.equal(body.includes('9876543214'), false, 'the raw mobile never leaves the server');
    assert.equal(body.includes('asha.synthetic'), false, 'the raw email never leaves the server');
    assert.match(calls[0].sql, /c\.unique_customer_id = \$1\s+AND c\.branch_id = ANY\(\$2::int\[\]\)/);
    assert.deepEqual(calls[0].params, ['7/0012', [7], 9, 31]);
    for (const user of [BRANCH_MANAGER, ADMIN, owner]) {
        const profile = await quietly(() => withQueries(maskedProfileResponder([]), () => customerProfile({ user, uniqueCustomerId: '7/0012' })));
        assert.equal(profile.contact_masked, false, user.role);
        assert.equal(profile.identity.mobile, '9876543214', user.role);
    }
});

const RSO_DISPLAY_ROW = { mobile: '9876543214', email: 'asha.synthetic@example.invalid' };

test("directory for an RSO: own-and-assigned scope, masked contacts, exact-only contact search and no link coverage", async () => {
    const calls = [];
    const result = await withQueries(directoryResponder({ calls, total: 1, displayRow: RSO_DISPLAY_ROW }),
        () => directory({ user: RSO_09, q: '98765' }));
    assert.equal(result.access_scope, 'own_and_assigned_customers');
    assert.equal(result.contact_masked, true);
    assert.equal(result.contact_search, 'exact_only');
    assert.equal(result.coverage_available, false);
    assert.equal(result.rows[0].mobile, '******3214');
    assert.equal(result.rows[0].email, 'a***@example.invalid');
    assert.equal(JSON.stringify(result).includes('9876543214'), false);
    const page = calls.find(({ sql }) => isPageStatement(sql));
    assert.match(page.sql, /c\.branch_id = ANY\(\$1::int\[\]\)[\s\S]*?\bc\.rso_emp_code = \$2::int/);
    assert.deepEqual(page.params.slice(0, 3), [[7], 9, 31]);
    assert.doesNotMatch(page.sql, /c\.mobile ILIKE|c\.email ILIKE/, 'no substring search on contacts for a masked viewer');
    assert.match(page.sql, /c\.customer_name ILIKE \$\d+::text OR c\.customer_id ILIKE \$\d+::text/);
    assert.deepEqual(result.unlinked_bill_matches, { status: 'not_available_for_scope', count: null, bills: null });
    const display = calls.find(({ sql }) => isDisplayStatement(sql));
    assert.match(display.sql, /WHERE o\.branch_id = ANY\(\$1::int\[\]\)/, 'shared-mobile counts only count records the RSO may open');

    /* The full 10-digit mobile still finds the customer (rank 1). */
    calls.length = 0;
    await withQueries(directoryResponder({ calls, total: 1, displayRow: RSO_DISPLAY_ROW }), () => directory({ user: RSO_09, q: '98765 43214' }));
    const exact = calls.find(({ sql }) => isPageStatement(sql));
    assert.match(exact.sql, /right\(regexp_replace\(COALESCE\(c\.mobile, ''\), '\\D', '', 'g'\), 10\) = \$\d+::text/);
    assert.ok(exact.params.includes('9876543214'));

    /* A manager keeps full contacts and substring search within their showrooms. */
    calls.length = 0;
    const managed = await withQueries(directoryResponder({ calls, total: 1, displayRow: RSO_DISPLAY_ROW }), () => directory({ user: BRANCH_MANAGER, q: '98765' }));
    assert.equal(managed.access_scope, 'authorized_showrooms');
    assert.equal(managed.contact_masked, false);
    assert.equal(managed.rows[0].mobile, '9876543214');
    assert.match(calls.find(({ sql }) => isPageStatement(sql)).sql, /c\.mobile ILIKE \$\d+::text OR c\.email ILIKE/);
    const admin = await withQueries(directoryResponder({ calls: [], total: 1 }), () => directory({ user: ADMIN }));
    assert.equal(admin.access_scope, 'full_business');
    assert.equal(admin.coverage_available, false, 'admins see every customer but not the CEO-only link coverage');
    assert.equal((await withQueries(directoryResponder({ calls: [], total: 1 }), () => directory({ user: owner }))).coverage_available, true);
});

test('directory options for a manager list only their active roster showrooms; an RSO gets owners of their own scope', async () => {
    const seen = [];
    const respond = async (sql, params) => {
        seen.push({ sql, params });
        if (/FROM core\.v_active_branches/.test(sql)) {
            assert.match(sql, /WHERE is_active=TRUE AND id = ANY\(\$1::int\[\]\)/);
            return { rows: params[0].map((id) => ({ branch_id: id, code: `B${id}` })) };
        }
        if (/GROUP BY c\.rso_emp_code/.test(sql)) return { rows: [] };
        throw new Error(`Unexpected query: ${sql}`);
    };
    const managed = await withQueries(respond, () => directoryOptions({ user: { role: 'manager', branch_ids: [7, 0] } }));
    assert.deepEqual(managed.showrooms.map((row) => row.branch_id), [7]);
    assert.equal(managed.access_scope, 'authorized_showrooms');
    seen.length = 0;
    const own = await withQueries(respond, () => directoryOptions({ user: RSO_09 }));
    assert.equal(own.access_scope, 'own_and_assigned_customers');
    const owners = seen.find(({ sql }) => /GROUP BY c\.rso_emp_code/.test(sql));
    assert.match(owners.sql, /c\.rso_emp_code = \$2::int/);
    assert.deepEqual(owners.params.slice(0, 3), [[7], 9, 31]);
    const empty = await withQueries(() => { throw new Error('No showroom, no query'); }, () => directoryOptions({ user: { role: 'floor_manager', branch_ids: [] } }));
    assert.deepEqual(empty.showrooms, []);
    assert.deepEqual(empty.owners, [], 'a scope that matches nobody has no owners, read without a query');
    assert.deepEqual(empty.sections, { showrooms: 'ok', owners: 'ok' });
});

test('profile access for follow-up rows: admins every id with no query, others one scoped read, other roles nothing', async () => {
    await withQueries(() => { throw new Error('No query expected'); }, async () => {
        assert.deepEqual(await customerProfileAccess(ADMIN, [501, '502', 'x', -1, null]), new Set(['501', '502']));
        assert.deepEqual(await customerProfileAccess(RSO_09, []), new Set());
        assert.deepEqual(await customerProfileAccess({ role: 'user', emp_code: 'ABC', branch_ids: [7] }, [501]), new Set(), 'a FALSE scope reads nothing');
    });
    const calls = [];
    const allowed = await withQueries(async (sql, params) => { calls.push({ sql, params }); return { rows: [{ id: '501' }] }; },
        () => customerProfileAccess(RSO_09, [501, 502, 501]));
    assert.deepEqual(allowed, new Set(['501']));
    assert.equal(calls.length, 1);
    assert.match(calls[0].sql, /FROM crm\.v_customers c\s+WHERE c\.id = ANY\(\$1::bigint\[\]\) AND c\.branch_id = ANY\(\$2::int\[\]\)/);
    assert.deepEqual(calls[0].params, [['501', '502'], [7], 9, 31]);
    /* Before the workflow migration the assigned-task arm is dropped and the read retried once. */
    calls.length = 0;
    const retried = await withQueries(async (sql, params) => {
        calls.push({ sql, params });
        if (/customer_tasks/.test(sql)) throw missing('customer_tasks');
        return { rows: [] };
    }, () => customerProfileAccess(RSO_09, [501]));
    assert.deepEqual(retried, new Set());
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].params, [['501'], [7], 9]);
});

test('one customer scope builder: full business, authorized showrooms and RSO arms with canonical emp codes', () => {
    assert.deepEqual(buildCustomerScope('full_business', owner), { predicate: 'TRUE', params: [], access_scope: 'full_business', usesTasks: false });
    const showrooms = buildCustomerScope('authorized_showrooms', { branch_ids: [7, '7', 0, -1, 'x', 9] }, { start: 3 });
    assert.equal(showrooms.predicate, 'c.branch_id = ANY($3::int[])');
    assert.deepEqual(showrooms.params, [[7, 9]]);
    assert.equal(buildCustomerScope('authorized_showrooms', { branch_ids: [] }), null, 'no showroom, no customer');
    assert.equal(buildCustomerScope('unknown_scope', { branch_ids: [7] }), null);
    assert.equal(buildCustomerScope(null, { branch_ids: [7] }), null);

    const rso = { role: 'user', emp_code: '09', branch_ids: [7], account_type: 'employee', sub: 31 };
    const scoped = buildCustomerScope('own_and_assigned_customers', rso, { alias: 'cv', start: 2 });
    assert.deepEqual(scoped.params, [[7], 9, 31], "emp_code '09' is RSO 9");
    assert.equal(scoped.usesTasks, true);
    assert.match(scoped.predicate, /^cv\.branch_id = ANY\(\$2::int\[\]\)/);
    assert.match(scoped.predicate, /cv\.rso_emp_code = \$3::int/);
    assert.match(scoped.predicate, /st\.customer_id = cv\.customer_id\s+AND st\.rso_emp_code = \$3::int/);
    assert.match(scoped.predicate, /ct\.customer_id = cv\.id\s+AND ct\.assigned_employee_id = \$4::int\s+AND ct\.task_state NOT IN \('completed', 'cancelled'\)/);
    const withoutTasks = buildCustomerScope('own_and_assigned_customers', rso, { alias: 'cv', start: 2, includeTasks: false });
    assert.deepEqual(withoutTasks.params, [[7], 9]);
    assert.doesNotMatch(withoutTasks.predicate, /customer_tasks/);
    const noDigits = buildCustomerScope('own_and_assigned_customers', { ...rso, emp_code: 'ABC' });
    assert.deepEqual(noDigits.params, [[7], 31]);
    assert.doesNotMatch(noDigits.predicate, /rso_emp_code/);
    assert.equal(buildCustomerScope('own_and_assigned_customers', { role: 'user', emp_code: 'ABC', branch_ids: [7] }), null);
    assert.equal(buildCustomerScope('own_and_assigned_customers', { ...rso, account_type: 'admin', emp_code: 'ABC' }), null,
        'an admin account id is not an employee id');
    assert.throws(() => buildCustomerScope('full_business', owner, { alias: 'c; DROP' }));
    assert.throws(() => buildCustomerScope('full_business', owner, { start: 0 }));
    assert.deepEqual(customerScope(owner, { start: 4 }), { sql: 'TRUE', params: [], access_scope: 'full_business', usesTasks: false });
});

/* ─── Customer directory (W4-05) ─────────────────────────────────────── */

const fakeResponse = () => ({ statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });
const DIRECTORY_ROW = { id: 501, unique_customer_id: '7/0012', branch_id: 7, customer_id: '0012', match_rank: 0, match_type: 'customer_code' };
const isPageStatement = (sql) => /segments AS/.test(sql);
const isDisplayStatement = (sql) => /page_customers AS/.test(sql);
/* OB-23: the page's linked identity (statement 3 of one directory read),
   recognised by its seed_key CTE. `identityRows` lets a test give a page row
   linked members, or members it cannot open. */
const isIdentityStatement = (sql) => /seed_key AS \(/.test(sql);
const IDENTITY_ROW = { row_key: '7/0012', person_key: 'M:9000000001', members_total: 1, members_in_scope: 1, member_keys: ['7/0012'] };
const PURCHASE_ROWS = [{ unique_customer_id: '7/0012', eligible_bill_count: 1, first_qualifying_purchase: '2025-05-10',
    last_qualifying_purchase: '2025-05-10', eligible_net: '10.00' }];
const directoryResponder = ({
    calls, total = 31, roster = [7], failTasks = false, displayRow = {}, identityRows = [IDENTITY_ROW], failIdentity = false,
    purchaseRows = PURCHASE_ROWS,
} = {}) => async (sql, params) => {
    calls.push({ sql, params });
    if (failTasks && /crm\.customer_tasks/.test(sql)) throw missing('customer_tasks');
    if (isIdentityStatement(sql)) {
        if (failIdentity) throw new Error('Synthetic linked-identity failure');
        return { rows: identityRows };
    }
    if (/FROM core\.v_active_branches\s+WHERE is_active = TRUE AND id = ANY/.test(sql)) {
        return { rows: params[0].filter((id) => roster.includes(id)).map((id) => ({ id })) };
    }
    if (isPageStatement(sql)) {
        return { rows: params.at(-1) >= total ? [] : [{ ...DIRECTORY_ROW, total_count: total, exact_count: 1 }] };
    }
    if (isDisplayStatement(sql)) {
        return { rows: [{ id: 501, unique_customer_id: '7/0012', customer_id: '0012', customer_name: 'Synthetic customer', branch_id: 7,
            created_date: '2024-04-02', bill_count: 2, kitty_status: 'none', callback_state: 'none', history_active_since: '2022-04-01', coverage_gap: false,
            ...displayRow }] };
    }
    if (/customer_keys AS/.test(sql)) return { rows: purchaseRows };
    if (/payments\.system_flags/.test(sql)) return { rows: [] };
    if (/sales_bills AS/.test(sql)) return { rows: [] };
    throw new Error(`Unexpected query: ${sql}`);
};

test('directory: ranked exact search, whitelisted showrooms and a clamped fixed PAGINATION_PAGE_SIZE page; keys first, then grouped display figures', async () => {
    const calls = [];
    /* Two full pages and one row, so page 99 clamps onto a real third page at any fixed page size. */
    const total = 2 * PAGINATION_PAGE_SIZE + 1;
    const result = await withQueries(directoryResponder({ calls, total }),
        () => directory({ user: owner, q: '00%_12', branchIds: '7', page: 99, perPage: 100, sort: 'last_bill' }));
    assert.equal(result.page, 3);
    assert.equal(result.perPage, PAGINATION_PAGE_SIZE);
    assert.equal(result.total, total);
    assert.equal(result.pages, 3);
    assert.equal(result.access_scope, 'full_business');
    assert.equal(result.exact_match_count, 1);
    assert.match(calls[0].sql, /FROM core\.v_active_branches\s+WHERE is_active = TRUE AND id = ANY\(\$1::int\[\]\)/);
    assert.deepEqual(calls[0].params, [[7]]);

    const pages = calls.filter(({ sql }) => isPageStatement(sql));
    assert.deepEqual(pages.map(({ params }) => params.slice(-2)),
        [[PAGINATION_PAGE_SIZE, 98 * PAGINATION_PAGE_SIZE], [PAGINATION_PAGE_SIZE, 0], [PAGINATION_PAGE_SIZE, 2 * PAGINATION_PAGE_SIZE]],
        'page 99, the page-1 probe, then the last page');
    const [{ sql, params }] = pages.slice(-1);
    assert.ok(params.includes('00%_12'), 'exact search value');
    assert.ok(params.includes('%00\\%\\_12%'), 'LIKE metacharacters escaped');
    assert.ok(params.some((value) => Array.isArray(value) && value.length === 1 && value[0] === 7));
    // W2-04: a bill links only through linked_unique_customer_id; C360-19: bill and Kitty numbers match exactly.
    assert.match(sql, /b\.invoice_no = \$\d+::text AND b\.linked_unique_customer_id IS NOT NULL/);
    assert.match(sql, /k\.scheme_account_no = \$\d+::text AND k\._branch_id IS NOT NULL/);
    assert.doesNotMatch(sql, /invoice_no ILIKE|scheme_account_no ILIKE|scheme_group_id ILIKE/);
    assert.match(sql, /CASE WHEN c\.customer_id = \$\d+::text OR bm\.unique_customer_id IS NOT NULL OR km\.customer_id IS NOT NULL THEN 0/);
    // C360-20: the linked-bill sort is one grouped CTE, never a per-customer LATERAL or EXISTS.
    assert.match(sql, /linked AS \(\s+SELECT b\.linked_unique_customer_id AS unique_customer_id[\s\S]*GROUP BY b\.linked_unique_customer_id/);
    assert.doesNotMatch(sql, /LATERAL|EXISTS \(SELECT 1 FROM payments/);
    assert.match(sql, /ORDER BY s\.match_rank, s\.last_bill DESC NULLS LAST, s\.unique_customer_id\s+LIMIT \$\d+ OFFSET \$\d+/);
    assert.match(sql, /c\.branch_id = ANY\(\$\d+::int\[\]\)/);
    assert.doesNotMatch(sql, /JOIN[^\n]*(mobile|phone)/i);

    const display = calls.find((call) => isDisplayStatement(call.sql));
    assert.match(display.sql, /b\.linked_unique_customer_id = ANY\(\$\d+::text\[\]\)/);
    assert.match(display.sql, /k\._branch_id = ANY\(\$\d+::int\[\]\) AND k\.customer_id = ANY\(\$\d+::text\[\]\)/);
    assert.match(display.sql, /t\.customer_id = ANY\(\$\d+::bigint\[\]\)/);
    assert.match(display.sql, /EXISTS \(SELECT 1 FROM sales\.branch_heal_queue hq/, 'the shared coverage-gap fragment, for one fixed page of rows at most');
    for (const field of ['created_date', 'first_bill', 'last_bill']) assert.match(display.sql, new RegExp(`\\.${field}::text AS ${field}`));
    assert.doesNotMatch(display.sql, /last_synced_at::text/);
    assert.ok(display.params.some((value) => Array.isArray(value) && value.length === 1 && value[0] === '7/0012'));
    assert.deepEqual(calls.find((call) => /customer_keys AS/.test(call.sql)).params, [['7/0012'], todayIST()]);

    const [row] = result.rows;
    assert.equal(Object.hasOwn(row, 'id'), false, 'the internal id stays server-side');
    assert.equal(Object.hasOwn(row, 'coverage_gap'), false);
    assert.equal(row.eligible_net, '10.00');
    assert.equal(row.match_type, 'customer_code');
    assert.equal(row.cohort, '2025-05-10' < directoryClock().fyStart ? 'existing' : 'first_observed');
    assert.equal(row.inactivity_bucket, classifyInactivity({ lastQualifyingPurchase: '2025-05-10', asOf: todayIST() }).inactivity_bucket);
    /* PREMISE UPDATED 21-Sep-2026, owner-approved (OWNER_DECISIONS batch 12,
       OB-23 clause 5: "the Customer directory ... uses the linked identity"):
       the cohort column now covers the person, so the read has a third
       statement - the page's linked identity - and its own section. The money
       and the inactivity bucket stay per record, and `directory_basis` says
       which is which on the payload. Nothing was relaxed. */
    assert.equal(row.cohort_covers, 'linked_showroom_customer_ids_in_viewer_scope');
    assert.equal(row.cohort_records, 1);
    assert.equal(row.cohort_records_outside_scope, 0);
    assert.deepEqual(result.directory_basis, {
        money: 'this_showroom_customer_id_only',
        inactivity: 'this_showroom_customer_id_only',
        cohort: 'linked_showroom_customer_ids_in_viewer_scope',
        note: 'Figures in this list are for this showroom\u2019s customer ID. '
            + 'The cohort follows the linked identity, and Customer 360 totals every linked ID you can open.',
    });
    assert.equal(result.cohort_period.covers, 'linked_showroom_customer_ids_in_viewer_scope');
    assert.deepEqual(result.sections, { linked_bills: 'ok', purchase_history: 'ok', cohort_identity: 'ok',
        callbacks: 'ok', last_outcome: 'ok', unlinked_bill_matches: 'ok' });
    assert.deepEqual(result.unlinked_bill_matches, { status: 'ok', count: 0, bills: [], limit: 10 });
});

/* ─── OB-23 review fix, 21-Sep-2026: ONE identity resolution ──────────────
   The adversarial review of 21-Sep found that the Directory's cohort FILTER
   and the cohort a row DISPLAYS were two different identity computations, and
   could disagree for a scope-limited viewer:

     - buildDirectoryPageStatement (the filter) passed the viewer's scope as
       identityGroupCtes' `where`, so the self-join that resolves an admin's
       'link' override could not SEE an anchor at a showroom outside that
       scope. The record fell to the "stands alone" arm.
     - buildDirectoryIdentityStatement (the display) resolved the same anchor
       over the whole customer table and filtered afterwards.

   Concretely: a branch manager of showroom 7 opens a record an admin linked to
   an anchor at showroom 8. The filter gave it a person of its own and called
   it "first observed"; the row displayed the person's real cohort, "existing",
   because the person also holds a second showroom-7 record that bought years
   ago. The row was listed under one cohort and printed another.

   The unscoped-then-filter resolution is the authoritative one: identity is a
   fact about the person, not about who is looking; it is what the other caller
   of the shared helper already does (crmCustomerMis "New to Sunaar" passes no
   `where` at all and scopes its bills through the roster); and it is the only
   one that can produce cohort_records_outside_scope, which the owner requires
   the row to carry. Scoping the RULE instead drops an admin's explicit
   correction in silence and then makes a positive claim the data cannot
   support.

   These two tests need no database. The first pins the STRUCTURE that makes
   the disagreement impossible; the second proves the MIN-across-linked-records
   rule and the out-of-scope disclosure through the real assembly code. */

/* The person_key CASE of a generated statement: the text from the last
   `CASE WHEN` before `END AS person_key`, so the nested mobile CASE inside
   link_mobile cannot be mistaken for it. */
const personKeyCase = (sql) => {
    const end = sql.indexOf('END AS person_key');
    if (end === -1) return null;
    const head = sql.slice(0, end);
    return `${head.slice(head.lastIndexOf('CASE WHEN '))}END AS person_key`;
};
const occurrences = (text, needle) => text.split(needle).length - 1;

test('OB-23 review fix: the cohort FILTER and the cohort DISPLAYED are one identity resolution, and the anchor is never hidden by the viewer\'s scope', async () => {
    const manager = { role: 'branch_manager', account_type: 'employee', sub: 31, branch_ids: [7] };
    const clock = directoryClock();
    const filters = parseDirectoryFilters({ cohort: 'existing' });
    const source = await fs.readFile(new URL('../src/services/crmCustomer.service.js', import.meta.url), 'utf8');

    /* 1. ONE HELPER. crmLinkOverrides.identityGroupCtes is reached from
       exactly one place in this file - directoryIdentityCtes - and both
       directory statements go through it. A second call, or a second
       hand-written resolution, turns this red. */
    assert.equal(occurrences(source, 'identityGroupCtes({'), 1,
        'identityGroupCtes is called from exactly one place in crmCustomer.service.js');
    assert.equal(occurrences(source, 'const directoryIdentityCtes = ('), 1, 'its one wrapper');
    assert.equal(occurrences(source, 'directoryIdentityCtes({'), 2,
        'called by exactly the two directory statements - the filter and the display');
    /* `my_override_action` is the profile's badge for an override recorded on
       THIS record; it resolves nobody's identity. Any OTHER override_action in
       this file would be a second hand-written resolution. */
    assert.deepEqual([...source.matchAll(/\w*override_action/g)].map(([name]) => name)
        .filter((name) => name !== 'my_override_action'), [],
    'no second resolution of an override into a person lives in this file');

    for (const scoped of [true, false]) {
        const user = scoped ? manager : owner;
        const pageScope = customerScope(user, { alias: 'c', start: 1 });
        const page = buildDirectoryPageStatement({ filters, scope: pageScope, clock, linkOverrides: true });
        const identityScope = customerScope(user, { alias: 'c', start: 2 });
        const identity = buildDirectoryIdentityStatement({
            rows: [{ unique_customer_id: '7/0012' }], scope: identityScope, linkOverrides: true,
        });
        const label = scoped ? 'branch manager' : 'full business';

        /* 2. THE SAME RULE, CHARACTER FOR CHARACTER. Both statements carry
           exactly one person_key CASE and the two are the same text. This is
           the assertion the old code failed: the filter said
           `b.override_action`, the display said `s.override_action`, and they
           resolved the anchor differently. */
        assert.equal(occurrences(page.sql, 'END AS person_key'), 1, `${label}: the filter has one person_key CASE`);
        assert.equal(occurrences(identity.sql, 'END AS person_key'), 1, `${label}: the display has one person_key CASE`);
        assert.equal(personKeyCase(page.sql), personKeyCase(identity.sql),
            `${label}: the filter and the display resolve a person with the SAME rule`);
        /* And it is still OB-23's one hop - one self-join of the base CTE on
           the anchor, in each statement, never a transitive closure. */
        for (const [name, sql] of [['filter', page.sql], ['display', identity.sql]]) {
            assert.equal(occurrences(sql, 'a.id = b.anchor_id'), 1, `${label}: ${name} resolves the anchor one hop`);
            assert.doesNotMatch(sql, /RECURSIVE/, `${label}: ${name} never resolves identity recursively`);
        }

        /* 3. THE ANCHOR IS OUTSIDE THE SCOPE. Each statement's population is
           `its own rows OR the anchors those rows name`, so an anchor at a
           showroom this viewer cannot open still resolves. */
        assert.match(page.sql, /scoped_anchor AS \(/, `${label}: the filter names its anchors`);
        assert.match(page.sql, /OR c\.id IN \(SELECT anchor_id FROM scoped_anchor\)/,
            `${label}: the filter's population admits an anchor outside the viewer's scope`);
        assert.match(identity.sql, /seed_anchor AS \(/, `${label}: the display names its anchors`);
        assert.match(identity.sql, /OR c\.id IN \(SELECT anchor_id FROM seed_anchor\)/,
            `${label}: the display's population admits an anchor outside the viewer's scope`);
        /* The anchor CTE is the record's OWN 'link' override, one hop, never a
           search for anybody who happens to share a number. */
        for (const sql of [page.sql, identity.sql]) {
            assert.match(sql, /lo\.entity_type = 'customer_identity' AND lo\.action = 'link'/);
        }

        /* 4. THE SCOPE STILL GATES THE DATA. The anchor rows gave the rule the
           anchor's mobile and stop there: no figure is read over a record
           outside the viewer's scope. */
        assert.match(page.sql, /identity_member AS \(([\s\S]*?)\n    \)/, `${label}: identity_member is one CTE`);
        const member = /identity_member AS \(([\s\S]*?)\n    \)/.exec(page.sql)[1];
        assert.match(member, /JOIN crm\.v_customers c ON c\.id = g\.id\s+WHERE /,
            `${label}: the filter scopes the records a figure may be read over`);
        if (scoped) {
            assert.ok(member.includes(pageScope.sql), `${label}: and it is this viewer's own scope`);
            assert.ok(identity.sql.includes(`COUNT(*) FILTER (WHERE ${identityScope.sql})::int AS members_in_scope`),
                `${label}: the display counts the members it may not name`);
            assert.ok(identity.sql.includes(`array_agg(c.unique_customer_id) FILTER (WHERE ${identityScope.sql})`),
                `${label}: and names only the ones it may`);
        }
    }

    /* 5. THE INVERSE ARM IS PINNED TO THE RULE. The display's manual arm asks
       "which records link INTO this person?", which the shared CASE cannot
       answer backwards, so it names the anchor's person itself. It must be the
       SAME expression as the shared rule's anchor arm, with the base CTE's
       link_mobile expanded - not a third opinion about what a person is. */
    const identityScope = customerScope(owner, { alias: 'c', start: 2 });
    const { sql: identitySql } = buildDirectoryIdentityStatement({
        rows: [{ unique_customer_id: '7/0012' }], scope: identityScope, linkOverrides: true,
    });
    const anchorArm = "COALESCE('M:'||a.link_mobile, 'C:'||a.id::text)";
    assert.ok(identitySql.includes(anchorArm), 'the shared rule\'s anchor arm');
    // Replaced through a function: the mobile rule's SQL contains $', which a
    // string replacement would read as a substitution pattern.
    assert.ok(identitySql.includes(anchorArm.replace('a.link_mobile', () => linkableMobileValueSql('a.mobile'))),
        'and the manual arm names the anchor\'s person with that same expression, expanded');
    /* The automatic side is the bare indexed expression against the key's own
       suffix, guarded by the key being a mobile key. */
    assert.match(identitySql,
        /SELECT DISTINCT person_key FROM page_key WHERE person_key LIKE 'M:%'\) k\s+JOIN crm\.customers c ON right\(/);
    /* Without the override storage there is nothing to anchor, so no anchor
       CTE is emitted at all and the read still works on mobile alone. */
    const noStorage = buildDirectoryIdentityStatement({
        rows: [{ unique_customer_id: '7/0012' }], scope: identityScope, linkOverrides: false,
    });
    assert.doesNotMatch(noStorage.sql, /seed_anchor|v_customer_link_current/);
    assert.equal(occurrences(noStorage.sql, 'END AS person_key'), 1);
    assert.doesNotMatch(buildDirectoryPageStatement({ filters, scope: customerScope(owner, { alias: 'c', start: 1 }), clock, linkOverrides: false }).sql,
        /scoped_anchor/);
});

test('OB-23 review fix: a scope-limited viewer\'s cohort is the MIN across the linked IDs they can open, and the row says how many they cannot', async () => {
    const manager = { role: 'branch_manager', account_type: 'employee', sub: 31, branch_ids: [7] };
    const clock = directoryClock();
    /* This showroom's record bought only in the current financial year. Read
       alone it is "first observed"; the person also holds 7/0099, which bought
       years ago, and a third ID at a showroom this manager cannot open. */
    const purchaseRows = [
        { unique_customer_id: '7/0012', eligible_bill_count: 1, first_qualifying_purchase: clock.asOf,
            last_qualifying_purchase: clock.asOf, eligible_net: '10.00' },
        { unique_customer_id: '7/0099', eligible_bill_count: 1, first_qualifying_purchase: '2019-05-01',
            last_qualifying_purchase: '2019-05-01', eligible_net: '40.00' },
    ];
    const linked = await withQueries(directoryResponder({
        calls: [], total: 1, purchaseRows,
        identityRows: [{ row_key: '7/0012', person_key: 'M:9000000001', members_total: 3, members_in_scope: 2,
            member_keys: ['7/0012', '7/0099'] }],
    }), () => directory({ user: manager, q: '0012' }));
    const [row] = linked.rows;
    assert.equal(row.cohort, 'existing', 'one linked record\'s earlier purchase decides for the person');
    assert.equal(row.cohort_covers, 'linked_showroom_customer_ids_in_viewer_scope');
    assert.equal(row.cohort_records, 2, 'over the two linked IDs this manager can open');
    assert.equal(row.cohort_records_outside_scope, 1,
        'and the row SAYS one linked ID is outside their access, rather than dropping it in silence');
    /* The MONEY on the row stays this showroom record's - the person's other
       record is never added into it. */
    assert.equal(row.eligible_net, '10.00');
    assert.equal(row.eligible_bill_count, 1);

    /* The same data with no linked member is "first observed": the cohort
       really is being read over the identity, not over this record. */
    const alone = await withQueries(directoryResponder({
        calls: [], total: 1, purchaseRows,
        identityRows: [{ row_key: '7/0012', person_key: 'C:501', members_total: 1, members_in_scope: 1, member_keys: ['7/0012'] }],
    }), () => directory({ user: manager, q: '0012' }));
    assert.equal(alone.rows[0].cohort, 'first_observed');
    assert.equal(alone.rows[0].cohort_records_outside_scope, 0);

    /* A failed identity read falls back to this showroom record and SAYS so -
       it never guesses a link and never reports a partial set as the whole. */
    const failed = await quietly(() => withQueries(directoryResponder({ calls: [], total: 1, purchaseRows, failIdentity: true }),
        () => directory({ user: manager, q: '0012' })));
    assert.equal(failed.sections.cohort_identity, 'failed');
    assert.equal(failed.rows[0].cohort_covers, 'this_showroom_customer_id_only');
    assert.equal(failed.rows[0].cohort_records, 1);
    assert.equal(failed.rows[0].cohort_records_outside_scope, null, 'never a zero it cannot support');
    assert.equal(failed.rows[0].cohort, 'first_observed', 'and the fallback is this record alone, stated as such');
});

test('directory: every unsupported filter, sort, direction, owner or showroom value is a 400 before any query', async () => {
    const inputs = [{ sort: 'name;DROP TABLE' }, { sort: 'toString' }, { dir: 'sideways' }, { cohort: 'new' }, { inactivity: 'dormant' },
        { kittyStatus: 'lapsed' }, { callback: 'tomorrow' }, { outcome: 'hung_up' }, { outcome: '__proto__' }, { occasion: 'next_90' },
        { branchIds: '7,x' }, { branchIds: '7,' }, { branchIds: '0' }, { branchIds: ['7', '-8'] }, { branchId: '-3' }, { branchIds: '99999999999' },
        { branchIds: Array.from({ length: 101 }, (_, index) => index + 1).join(',') }, { ownerEmpCode: 'E42' }, { ownerEmpCode: '0' },
        { cohort: ['all'] }, { kittyStatus: { active: true } }, { q: ['a', 'b'] }];
    await withQueries(() => { throw new Error('Invalid directory input reached the database'); }, async () => {
        for (const input of inputs) await assert.rejects(directory({ user: owner, ...input }), { status: 400 }, JSON.stringify(input).slice(0, 80));
        const res = fakeResponse();
        await getCustomerDirectory({ user: owner, query: { cohort: 'new' } }, res);
        assert.equal(res.statusCode, 400);
        assert.equal(res.body.message, 'Choose a supported purchase cohort.');
    });
    assert.deepEqual(parseDirectoryFilters({ sort: 'next_callback' }).dir, 'asc');
    assert.deepEqual(parseDirectoryFilters({ sort: 'eligible_net' }).dir, 'desc');
    assert.deepEqual(parseDirectoryFilters({ branchId: 7, branchIds: '8,7' }).branchIds, [8, 7]);
    assert.equal(parseDirectoryFilters({ ownerEmpCode: 'unassigned' }).owner, 'unassigned');
    assert.equal(parseDirectoryFilters({ ownerEmpCode: '077' }).owner, 77);
});

test('directory: branchIds "7,8" binds one int[] parameter; a closed or unknown showroom is refused after one roster query', async () => {
    const calls = [];
    await withQueries(directoryResponder({ calls, total: 1, roster: [7, 8] }), () => directory({ user: owner, branchIds: '7,8,7' }));
    assert.deepEqual(calls[0].params, [[7, 8]]);
    const page = calls.find(({ sql }) => isPageStatement(sql));
    const placeholder = /c\.branch_id = ANY\(\$(\d+)::int\[\]\)/.exec(page.sql)[1];
    assert.deepEqual(page.params[Number(placeholder) - 1], [7, 8]);

    calls.length = 0;
    await withQueries(directoryResponder({ calls, roster: [7] }),
        () => assert.rejects(directory({ user: owner, branchIds: '7,12' }), { status: 400, message: INACTIVE_SHOWROOM_MESSAGE }));
    assert.equal(calls.length, 1, 'refused after the roster check, before any customer read');
});

test('directory: a name sort without segment filters reads customer keys only; each filter adds just its grouped CTE', () => {
    const clock = directoryClock('2026-09-15', {});
    const scope = customerScope(owner);
    const plain = buildDirectoryPageStatement({ filters: parseDirectoryFilters({}), scope, clock });
    assert.doesNotMatch(plain.sql, /v_bill_net|scheme_customer_accounts|customer_tasks|scheme_call_events|customer_calls|next_occurrence|qualified_bills/);
    assert.match(plain.sql, /ORDER BY s\.customer_name ASC NULLS LAST, s\.unique_customer_id\s+LIMIT \$1 OFFSET \$2/);
    assert.deepEqual(plain.params, [PAGINATION_PAGE_SIZE, 0]);

    const segmented = buildDirectoryPageStatement({
        filters: parseDirectoryFilters({ kittyStatus: 'none', callback: 'overdue', outcome: 'no_answer', occasion: 'next_7', inactivity: 'months_3_6', cohort: 'existing', sort: 'next_callback' }),
        scope, clock,
    });
    for (const cte of ['roster AS', 'purchase AS', 'heal_gaps AS', 'kitty AS', 'tasks AS', 'scheme_latest AS', 'scheme_callback AS', 'scheme_outcome AS', 'call_latest AS', 'occasions AS']) {
        assert.ok(segmented.sql.includes(cte), cte);
    }
    assert.doesNotMatch(segmented.sql, /LATERAL|linked AS/);
    assert.match(segmented.sql, /FROM crm\.customer_tasks t\s+WHERE t\.task_state NOT IN \('completed', 'cancelled'\)\s+GROUP BY t\.customer_id/);
    assert.match(segmented.sql, /cycle_month = \$\d+::date AND call_status IN \('follow_up', 'payment_promised'\)/);
    assert.match(segmented.sql, /bool_or\(k\.seen_now AND k\.is_actionable\) THEN 'active'/);
    assert.match(segmented.sql, /s\.days_until BETWEEN 0 AND \$\d+::int/);
    assert.match(segmented.sql, /ORDER BY s\.next_callback_key ASC NULLS LAST, s\.unique_customer_id/);
    assert.match(segmented.sql, /crm\.next_occurrence\(COALESCE\(cu\.corrected_birthday, cu\.birthday\), \$\d+::date\)/);
    assert.match(segmented.sql, /sales\.branch_heal_queue hq\s+WHERE hq\.status IN \('pending', 'stuck'\)/);
    assert.deepEqual(segmented.params.slice(0, 4), ['2026-09-15', '2026-06-15', '2026-03-15', '2025-09-15'], 'as-of and calendar thresholds');
    for (const value of ['none', 'overdue', 'no_answer', 7, 'months_3_6', 'existing', '2026-04-01', '2026-09-01']) {
        assert.ok(segmented.params.includes(value), String(value));
    }
    assert.match(buildDirectoryPageStatement({ filters: parseDirectoryFilters({ outcome: 'none' }), scope, clock }).sql, /s\.last_outcome IS NULL/);
    const withoutTables = buildDirectoryPageStatement({
        filters: parseDirectoryFilters({ callback: 'overdue', outcome: 'busy' }), scope, clock, available: { tasks: false, calls: false },
    });
    assert.doesNotMatch(withoutTables.sql, /customer_tasks|customer_calls/);
    assert.match(withoutTables.sql, /scheme_callback AS[\s\S]*scheme_outcome AS/);
});

test('directory: missing follow-up task storage answers 200 with callback_source storage_not_configured', async () => {
    const calls = [];
    const result = await withQueries(directoryResponder({ calls, total: 1, failTasks: true }), () => directory({ user: owner, callback: 'overdue' }));
    assert.equal(result.callback_source, 'storage_not_configured');
    assert.equal(result.sections.callbacks, 'storage_not_configured');
    assert.equal(result.sections.last_outcome, 'ok');
    const pages = calls.filter(({ sql }) => isPageStatement(sql));
    assert.equal(pages.length, 2);
    assert.match(pages[0].sql, /crm\.customer_tasks/);
    assert.doesNotMatch(pages[1].sql, /crm\.customer_tasks/);
    const displays = calls.filter(({ sql }) => isDisplayStatement(sql));
    assert.equal(displays.length, 1);
    assert.doesNotMatch(displays[0].sql, /customer_tasks/);
    assert.match(displays[0].sql, /NULL::int AS open_tasks/, 'missing task storage is null, never zero');
    const res = fakeResponse();
    await withQueries(directoryResponder({ calls: [], total: 1, failTasks: true }), () => getCustomerDirectory({ user: owner, query: { callback: 'overdue' } }, res));
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.callback_source, 'storage_not_configured');
});

test('directory: purchase-based segments read in one READ ONLY transaction with hash joins; a failure rolls back and releases', async () => {
    const run = async (input, { failPage = false } = {}) => {
        const steps = [];
        const client = {
            query: async (sql) => {
                steps.push(/segments AS/.test(sql) ? 'page statement' : sql);
                if (failPage && /segments AS/.test(sql)) throw new Error('Synthetic page failure');
                return { rows: [] };
            },
            release: () => steps.push('release'),
        };
        const originalConnect = pool.connect;
        pool.connect = async () => client;
        const calls = [];
        try {
            const result = await withQueries(directoryResponder({ calls, total: 0 }), () => directory({ user: owner, ...input }));
            return { steps, calls, result };
        } catch (error) {
            return { steps, calls, error };
        } finally {
            pool.connect = originalConnect;
        }
    };
    const inactivity = await run({ inactivity: 'months_3_6' });
    assert.deepEqual(inactivity.steps, ['BEGIN READ ONLY', 'SET LOCAL enable_nestloop = off', 'SET LOCAL enable_mergejoin = off', 'page statement', 'COMMIT', 'release']);
    assert.equal(inactivity.calls.some(({ sql }) => /segments AS/.test(sql)), false, 'the purchase page statement never uses the shared pool');
    assert.equal(inactivity.result.total, 0);
    for (const input of [{ sort: 'last_purchase' }, { cohort: 'existing' }, { sort: 'eligible_bills' }]) {
        assert.equal((await run(input)).steps[0], 'BEGIN READ ONLY', JSON.stringify(input));
    }
    const plain = await run({ kittyStatus: 'none', sort: 'last_bill' });
    assert.deepEqual(plain.steps, [], 'no transaction without a purchase segment');
    assert.equal(plain.calls.filter(({ sql }) => /segments AS/.test(sql)).length, 1);
    const failed = await run({ inactivity: 'within_3' }, { failPage: true });
    assert.equal(failed.error?.message, 'Synthetic page failure');
    assert.deepEqual(failed.steps.slice(-2), ['ROLLBACK', 'release']);
});

test('directory outcome filter whitelist is exactly the follow-up and scheme-calling outcome lists', async () => {
    assert.deepEqual([...SCHEME_CALL_OUTCOMES], [...CALL_STATUSES]);
    const source = await fs.readFile(new URL('../src/services/customerWorkflow.service.js', import.meta.url), 'utf8');
    const declared = /const OUTCOMES = new Set\(\[([^\]]+)\]\)/.exec(source);
    assert.ok(declared, 'customerWorkflow.service.js declares OUTCOMES');
    assert.deepEqual([...FOLLOW_UP_CALL_OUTCOMES], declared[1].split(',').map((value) => value.trim().replace(/^'|'$/g, '')));
    assert.deepEqual(new Set(DIRECTORY_OUTCOMES), new Set(['all', 'none', ...CALL_STATUSES, ...FOLLOW_UP_CALL_OUTCOMES]));
    /* U274 (OQ-15): connected and switched off are follow-up call results. */
    assert.ok(FOLLOW_UP_CALL_OUTCOMES.includes('connected') && FOLLOW_UP_CALL_OUTCOMES.includes('switched_off'));
    assert.equal(parseDirectoryFilters({ outcome: 'switched_off' }).outcome, 'switched_off');
    assert.equal(parseDirectoryFilters({ outcome: 'connected' }).outcome, 'connected');
    assert.throws(() => parseDirectoryFilters({ outcome: 'hung_up' }), { status: 400 });
});

test('directory filter options: showrooms from the complete active roster, owners from scoped customers; an owner failure keeps showrooms', async () => {
    const respond = (failOwners) => async (sql) => {
        if (/FROM core\.v_active_branches/.test(sql)) {
            // The production view has no WHERE clause; the options must drop deactivated showrooms themselves.
            assert.match(sql, /FROM core\.v_active_branches\s+WHERE is_active\s*=\s*TRUE\b/i);
            assert.doesNotMatch(sql, /crm\.|DISTINCT|JOIN/);
            return { rows: [{ branch_id: 88, code: 'NEW', active_since: null }] };
        }
        if (/GROUP BY c\.rso_emp_code/.test(sql)) {
            if (failOwners) throw new Error('Synthetic owner failure');
            assert.match(sql, /FROM crm\.v_customers c\s+WHERE TRUE AND c\.rso_emp_code IS NOT NULL/);
            return { rows: [{ rso_emp_code: 77, rso_name: 'Synthetic RSO', customers: 3 }] };
        }
        throw new Error(`Unexpected query: ${sql}`);
    };
    const options = await withQueries(respond(false), () => directoryOptions({ user: owner }));
    assert.equal(options.showrooms[0].branch_id, 88);
    assert.equal(options.access_scope, 'full_business');
    assert.deepEqual(options.owners, [{ rso_emp_code: 77, rso_name: 'Synthetic RSO', customers: 3 }]);
    assert.deepEqual(options.sections, { showrooms: 'ok', owners: 'ok' });
    assert.equal(options.cohort_period.from, directoryClock().fyStart);
    const degraded = await quietly(() => withQueries(respond(true), () => directoryOptions({ user: owner })));
    assert.equal(degraded.owners, null, 'a failed owner list is null, never empty');
    assert.equal(degraded.sections.owners, 'failed');
    assert.equal(degraded.showrooms[0].branch_id, 88);
});

test('coverage: observed counts per active roster showroom; a failed part is null, never zero; bad or closed showrooms are refused', async () => {
    await withQueries(() => { throw new Error('Invalid coverage input reached the database'); }, async () => {
        await assert.rejects(customerCoverage({ user: owner, branchIds: '7,x' }), { status: 400 });
        for (const user of [undefined, { role: 'admin' }, { role: 'branch_manager', branch_ids: [7] }]) {
            await assert.rejects(customerCoverage({ user }), { status: 403 });
        }
        const res = fakeResponse();
        await getCustomerCoverage({ user: { role: 'admin' }, query: {} }, res);
        assert.equal(res.statusCode, 403);
    });
    const calls = [];
    const respond = ({ failBills = false, linksMissing = false } = {}) => async (sql, params) => {
        calls.push({ sql, params });
        if (/FROM core\.v_active_branches/.test(sql)) {
            assert.match(sql, /WHERE is_active = TRUE AND \(cardinality\(\$1::int\[\]\) = 0 OR id = ANY\(\$1::int\[\]\)\)/);
            return { rows: [{ branch_id: 7, code: 'CHK', name: 'Seven', active_since: '2022-04-01' }, { branch_id: 9, code: 'NEW', name: 'Nine', active_since: null }]
                .filter((row) => !params[0].length || params[0].includes(row.branch_id)) };
        }
        if (/FROM crm\.customers c WHERE c\.branch_id = ANY/.test(sql)) return { rows: [{ branch_id: 7, customers: 12 }] };
        if (/bills_direct/.test(sql)) {
            if (failBills) throw new Error('Synthetic bill coverage failure');
            return { rows: [{ branch_id: 7, bills_direct: 5, bills_ambiguous: 1, bills_blank_customer: 2, bills_unknown_customer: 1 }] };
        }
        if (/sales_only_bills/.test(sql)) return { rows: [{ branch_id: 7, sales_only_bills: 3 }] };
        if (/kitty_accounts_unmatched/.test(sql)) return { rows: [] };
        if (/scheme_tasks_unmatched/.test(sql)) return { rows: [{ branch_id: 9, scheme_tasks: 1, scheme_tasks_unmatched: 1 }] };
        if (/bills_manually_linked/.test(sql)) {
            if (linksMissing) throw Object.assign(new Error('relation "crm.v_customer_link_current" does not exist'), { code: '42P01' });
            assert.match(sql, /FROM crm\.v_customer_link_current lo/);
            return { rows: [{ branch_id: 7, bills_manually_linked: 2, bills_manually_unlinked: 1, kitty_manually_linked: 1, kitty_manually_unlinked: 0 }] };
        }
        if (/k\._branch_id IS NULL/.test(sql)) return { rows: [{ branch_code: 'ZZX', accounts: 2 }] };
        if (/FROM crm\.sync_log/.test(sql)) return { rows: [{ id: 3, status: 'ok', skipped: 4 }] };
        if (/payments\.system_flags/.test(sql)) return { rows: [] };
        throw new Error(`Unexpected query: ${sql}`);
    };
    const coverage = await withQueries(respond(), () => customerCoverage({ user: owner }));
    assert.deepEqual(coverage.showrooms.map((row) => row.code), ['CHK', 'NEW'], 'a showroom with no records is still a row');
    const [seven, nine] = coverage.showrooms;
    assert.deepEqual([seven.customers, seven.bills_direct, seven.bills_ambiguous, seven.sales_only_bills, seven.kitty_accounts_unmatched], [12, 5, 1, 3, 0]);
    assert.deepEqual([nine.customers, nine.bills_direct, nine.scheme_tasks_unmatched], [0, 0, 1], 'zero is an observed count once the part loaded');
    assert.equal(coverage.totals.customers, 12);
    assert.equal(coverage.totals.scheme_tasks_unmatched, 1);
    assert.deepEqual(coverage.unbranched_kitty_accounts, [{ branch_code: 'ZZX', accounts: 2 }]);
    assert.equal(coverage.crm_sync.skipped, 4);
    assert.ok(Object.values(coverage.sections).every((state) => state === 'ok'));
    /* U205: manual link corrections per showroom; a showroom with none reads 0 once the part loaded. */
    assert.deepEqual(COVERAGE_PART_NAMES, ['customers', 'bills', 'sales_only_bills', 'kitty_accounts', 'scheme_tasks', 'manual_links']);
    assert.deepEqual(pickFields(seven, ['bills_manually_linked', 'bills_manually_unlinked', 'kitty_manually_linked', 'kitty_manually_unlinked']),
        { bills_manually_linked: 2, bills_manually_unlinked: 1, kitty_manually_linked: 1, kitty_manually_unlinked: 0 });
    assert.equal(nine.bills_manually_linked, 0);
    assert.deepEqual(pickFields(coverage.totals, ['bills_manually_linked', 'bills_manually_unlinked', 'kitty_manually_linked', 'kitty_manually_unlinked']),
        { bills_manually_linked: 2, bills_manually_unlinked: 1, kitty_manually_linked: 1, kitty_manually_unlinked: 0 });
    const partCalls = calls.filter((entry) => Array.isArray(entry.params) && entry.params.length === 1 && !/v_active_branches|system_flags/.test(entry.sql));
    assert.equal(partCalls.length, 6, 'one statement per coverage part');
    for (const entry of partCalls) assert.deepEqual(entry.params, [[7, 9]]);

    /* Without the link storage the manual counts are unknown, never 0; the other parts still load. */
    resetLinkOverrideCache();
    const noLinks = await quietly(() => withQueries(respond({ linksMissing: true }), () => customerCoverage({ user: owner, branchIds: '7' })));
    resetLinkOverrideCache();
    assert.equal(noLinks.sections.manual_links, 'storage_not_configured');
    assert.equal(noLinks.showrooms[0].bills_manually_linked, null);
    assert.equal(noLinks.totals.kitty_manually_unlinked, null);
    assert.equal(noLinks.showrooms[0].bills_direct, 5);

    const failed = await quietly(() => withQueries(respond({ failBills: true }), () => customerCoverage({ user: owner, branchIds: '7' })));
    assert.equal(failed.showrooms.length, 1);
    assert.equal(failed.showrooms[0].bills_direct, null, 'a failed part is null, never zero');
    assert.equal(failed.totals.bills_direct, null);
    assert.equal(failed.sections.bills, 'failed');
    assert.equal(failed.showrooms[0].customers, 12);
    await withQueries(respond(), () => assert.rejects(customerCoverage({ user: owner, branchIds: '7,12' }), { status: 400, message: INACTIVE_SHOWROOM_MESSAGE }));
});

test('shared mobile section lists other in-scope records with the same last 10 digits and never merges them', async () => {
    const calls = [];
    const result = await withQueries(async (sql, params) => {
        calls.push({ sql, params });
        if (isIdentity(sql)) return { rows: [IDENTITY] };
        if (/COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 1 }] };
        return { rows: [{ unique_customer_id: '7/12', customer_id: '12' }] };
    }, () => relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'shared_mobile' }));
    assert.match(calls[1].sql, /right\(regexp_replace\(COALESCE\(o\.mobile, ''\), '\\D', '', 'g'\), 10\) = right\(regexp_replace\(COALESCE\(me\.mobile, ''\), '\\D', '', 'g'\), 10\)/);
    assert.match(calls[1].sql, /length\(regexp_replace\(COALESCE\(me\.mobile, ''\), '\\D', '', 'g'\)\) >= 10/);
    assert.match(calls[1].sql, /o\.id <> me\.id/);
    assert.match(calls[1].sql, /WHERE me\.id = \$1 AND TRUE/);
    assert.deepEqual(calls[1].params, [501]);
    assert.deepEqual(calls[2].params, [501, PAGINATION_PAGE_SIZE, 0]);
    assert.doesNotMatch(calls[2].sql, /o\.mobile AS|o\.email/, 'related records never repeat contact details');
    assert.equal(result.label, 'Possible related records — not merged');
    assert.equal(result.rows[0].unique_customer_id, '7/12');
});

test('an unknown or out-of-scope customer is a 404 after one scoped identity query, before any section, bill or summary query', async () => {
    const calls = [];
    await withQueries(async (sql, params) => { calls.push({ sql, params }); return { rows: [] }; }, async () => {
        for (const section of RELATED_SECTIONS) {
            calls.length = 0;
            await assert.rejects(relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section }),
                { status: 404, message: 'Customer not found or outside your access.' }, section);
            assert.equal(calls.length, 1, section);
            assert.ok(isIdentity(calls[0].sql));
            assert.match(calls[0].sql, /SELECT c\.id, c\.branch_id, c\.customer_id, c\.unique_customer_id/, 'identity selects the internal id');
            assert.match(calls[0].sql, /c\.unique_customer_id=\$1 AND TRUE/);
            assert.deepEqual(calls[0].params, ['7/0012']);
        }
        calls.length = 0;
        await assert.rejects(customerBill({ user: owner, uniqueCustomerId: '7/0012', billId: '2025/7/1001' }), { status: 404 });
        assert.equal(calls.length, 1);
        calls.length = 0;
        assert.equal(await customerProfile({ user: owner, uniqueCustomerId: '7/0012' }), null);
        assert.equal(calls.length, 1);
        assert.doesNotMatch(calls[0].sql, /c\.\*/);
    });
});

test('Kitty history matches branch plus exact customer code, preserves leading zeros and labels source amounts', async () => {
    const calls = [];
    await withQueries(async (sql, params) => {
        calls.push({ sql, params });
        if (isIdentity(sql)) return { rows: [IDENTITY] };
        if (/COUNT\(\*\)/.test(sql)) return { rows: [{ total: 2 }] };
        return { rows: [{ source_record_key: '7/0012/A', scheme_account_no: '00051' }] };
    }, async () => {
        const result = await relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'kitty', page: 1 });
        /* PREMISE UPDATED 21-Sep-2026, owner-approved (OWNER_DECISIONS batch
           12, OB-23): the Kitty list covers the LINKED IDENTITY, because the
           profile's Kitty counts do. It therefore binds (showroom, code)
           PAIRS, positionally, never branch = ANY() AND code = ANY() - which
           would pick up a different person who carries one record's code at
           another record's showroom. The stub answers the identity read with
           rows that carry no key, so the rollup falls back to this record
           alone and the set here is one pair. */
        const page = calls.find(({ sql }) => /LIMIT \$\d+ OFFSET \$\d+/.test(sql));
        assert.deepEqual(page.params, [[7], ['0012'], PAGINATION_PAGE_SIZE, 0]);
        assert.match(page.sql, /\(k\._branch_id, k\.customer_id\) IN \(SELECT p\.b, p\.c FROM unnest\(\$1::int\[\], \$2::text\[\]\) AS p\(b, c\)\)/);
        const calls2 = { 2: page };
        for (const field of ['enrollment_date', 'maturity_date', 'account_close_date', 'last_payment_date', 'draw_date']) assert.match(calls2[2].sql, new RegExp(`k\\.${field}::text AS ${field}`));
        for (const field of ['scheme_amount', 'maturity_amount', 'rso_name', 'is_actionable', 'seen_now']) assert.match(calls2[2].sql, new RegExp(`k\\.${field}\\b`));
        assert.match(calls2[2].sql, /s\.maturity_amount/, 'the effective (link-aware) Kitty set carries maturity_amount too');
        assert.doesNotMatch(calls2[2].sql, /last_seen_at::text/);
        assert.equal(result.rows[0].scheme_account_no, '00051');
        assert.equal(result.status, 'ok');
        assert.equal(result.source_field_labels.scheme_amount, 'Scheme amount (source)');
        assert.equal(result.source_field_labels.maturity_amount, 'Maturity amount (as recorded in JewelDB)',
            'owner decision: shown under its JewelDB source name until its meaning is confirmed');
    });
});

test('bill records expose all payment modes and calculate net at bill grain', async () => {
    const calls = [];
    await withQueries(async (sql, params) => {
        calls.push({ sql, params });
        if (isIdentity(sql)) return { rows: [IDENTITY] };
        /* One row more than a fixed page, so page 2 is a real second page. */
        if (/COUNT\(\*\)/.test(sql)) return { rows: [{ total: PAGINATION_PAGE_SIZE + 1 }] };
        return { rows: [] };
    }, async () => {
        const result = await relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'bills', page: 2 });
        assert.equal(result.pages, 2);
        /* PREMISE UPDATED 21-Sep-2026, owner-approved (OWNER_DECISIONS batch
           12, OB-23): the Bills list covers the LINKED IDENTITY, because the
           profile's Bills tab count does - a count that did not match its own
           list would be worse than either. It binds a KEY SET; the stub's
           identity rows carry no key, so the set here is this record alone. */
        const page = calls.find(({ sql }) => /LIMIT \$\d+ OFFSET \$\d+/.test(sql));
        const total = calls.find(({ sql }) => /COUNT\(\*\)::int AS total/.test(sql));
        assert.deepEqual(page.params, [['7/0012'], PAGINATION_PAGE_SIZE, PAGINATION_PAGE_SIZE]);
        for (const mode of ['coa', 'grn', 'ibt', 'sep']) assert.match(page.sql, new RegExp(`b\\.net_${mode} AS ${mode}`));
        assert.match(page.sql, /b\.gross_invoice_amt-b\.sales_return_value/);
        assert.match(page.sql, /b\.bill_first_date::text AS bill_first_date/);
        assert.doesNotMatch(page.sql, /JOIN sales|JOIN payments\.collections|v_transactions/, 'no per-row sale-line lookup');
        /* OQ-14 (U209): only real sale bills; the count and the page share the predicate. */
        for (const statement of [total.sql, page.sql]) {
            assert.match(statement, /WHERE b\.linked_unique_customer_id=ANY\(\$1::text\[\]\) AND b\.sale_net_qty IS NOT NULL/);
            assert.match(statement, /v\.sale_net_qty/, 'the effective bill set carries sale_net_qty');
        }
        assert.equal(result.bill_basis, 'sale_bills_only_payment_documents_under_payments');
    });

    /* Without link storage the source-only list keeps the same predicate. */
    const plain = [];
    resetLinkOverrideCache();
    await quietly(() => withQueries(async (sql, params) => {
        plain.push({ sql, params });
        if (isIdentity(sql)) return { rows: [IDENTITY] };
        if (/customer_link_overrides|v_customer_link_current/.test(sql)) throw missing('customer_link_overrides');
        if (/COUNT\(\*\)/.test(sql)) return { rows: [{ total: 1 }] };
        return { rows: [] };
    }, () => relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'bills' })));
    resetLinkOverrideCache();
    const sourceOnly = plain.filter(({ sql }) => /FROM payments\.v_bill_net b WHERE/.test(sql));
    assert.equal(sourceOnly.length, 2, 'count and page on the source-only basis');
    for (const { sql } of sourceOnly) assert.match(sql, /b\.linked_unique_customer_id=ANY\(\$1::text\[\]\) AND b\.sale_net_qty IS NOT NULL/);
});

test('payments section lists every recorded document by raw showroom and customer code with signed amounts and an ambiguity flag', async () => {
    const calls = [];
    const result = await withQueries(async (sql, params) => {
        calls.push({ sql, params });
        if (isIdentity(sql)) return { rows: [IDENTITY] };
        if (/SELECT COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 3 }] };
        if (/payments\.system_flags/.test(sql)) return { rows: [] };
        return { rows: [{ doc_id: 'D-P3', invoice_amt: '-50.00' }] };
    }, () => relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'payments' }));
    assert.equal(calls[1].sql, 'SELECT COUNT(*)::int AS total FROM payments.collections p WHERE p._branch_id=$1 AND p.customer_id=$2');
    assert.deepEqual(calls[1].params, [7, '0012'], "leading-zero code stays text: '0012' never matches '12'");
    assert.deepEqual(calls[2].params, [7, '0012', PAGINATION_PAGE_SIZE, 0]);
    const rowsSql = calls[2].sql;
    assert.match(rowsSql, /LEFT JOIN payments\.v_bill_origin o\s+ON o\._branch_id=p\._branch_id AND o\.invoice_no=p\.invoice_no AND o\.bill_fy_year=\(CASE WHEN EXTRACT\(MONTH FROM p\.invoice_date\)>=4/);
    assert.match(rowsSql, /LEFT JOIN payments\.v_bill_net nb/);
    assert.match(rowsSql, /COALESCE\(nb\.customer_identity_count>1, FALSE\) AS ambiguous/);
    assert.match(rowsSql, /p\.invoice_date::text AS invoice_date/);
    for (const mode of ['app', 'cash', 'upi', 'cn', 'sls']) assert.match(rowsSql, new RegExp(`p\\.${mode}\\b`));
    assert.match(rowsSql, /WHERE p\._branch_id=\$1 AND p\.customer_id=\$2\s+ORDER BY p\.invoice_date DESC, p\.doc_id, p\.code LIMIT \$3 OFFSET \$4/);
    assert.equal(result.rows[0].invoice_amt, '-50.00');
    assert.equal(result.basis, 'recorded_payment_documents_not_an_allocation_ledger');
    assert.equal(result.stale, true, 'payment documents join the bill matview, so its freshness is reported');
    /* U204: bill_linked follows the current manual link. An override removes
       the source link; a current manual link gives the bill to this customer. */
    assert.match(rowsSql, /\(COALESCE\(nb\.linked_unique_customer_id=\(p\._branch_id::text\|\|'\/'\|\|p\.customer_id\) AND NOT EXISTS \(SELECT 1 FROM crm\.customer_link_overrides ov\s+WHERE ov\.entity_type = 'bill' AND ov\.entity_key = nb\.unique_bill_id\), FALSE\)/);
    assert.match(rowsSql, /OR EXISTS \(SELECT 1 FROM crm\.v_customer_link_current lo\s+WHERE lo\.entity_type = 'bill' AND lo\.action = 'link' AND lo\.entity_key=nb\.unique_bill_id\s+AND lo\.unique_customer_id=\(p\._branch_id::text\|\|'\/'\|\|p\.customer_id\)\)\) AS bill_linked/);
    assert.equal(result.link_overrides, 'ok');

    /* Link storage not configured: source links only, same count and params. */
    const plain = [];
    resetLinkOverrideCache();
    const sourceOnly = await quietly(() => withQueries(async (sql, params) => {
        plain.push({ sql, params });
        if (isIdentity(sql)) return { rows: [IDENTITY] };
        if (/customer_link_overrides|v_customer_link_current/.test(sql)) throw missing('customer_link_overrides');
        if (/SELECT COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 3 }] };
        if (/payments\.system_flags/.test(sql)) return { rows: [] };
        return { rows: [{ doc_id: 'D-P3', invoice_amt: '-50.00' }] };
    }, () => relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'payments' })));
    resetLinkOverrideCache();
    const plainRows = plain.filter(({ sql }) => /AS bill_linked/.test(sql)).at(-1);
    assert.match(plainRows.sql, /COALESCE\(nb\.linked_unique_customer_id=\(p\._branch_id::text\|\|'\/'\|\|p\.customer_id\), FALSE\) AS bill_linked/);
    assert.doesNotMatch(plainRows.sql, /customer_link_overrides|v_customer_link_current/);
    assert.deepEqual(plainRows.params, [7, '0012', PAGINATION_PAGE_SIZE, 0]);
    assert.equal(sourceOnly.link_overrides, 'storage_not_configured');
    assert.equal(sourceOnly.total, 3);
});

test('tasks section reads crm.customer_tasks by the numeric customer id, open first; missing storage is a 200 envelope', async () => {
    const calls = [];
    const listed = await withQueries(async (sql, params) => {
        calls.push({ sql, params });
        if (isIdentity(sql)) return { rows: [IDENTITY] };
        if (/SELECT COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 2 }] };
        return { rows: [{ id: 9, overdue: true }] };
    }, () => relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'tasks' }));
    assert.equal(calls[1].sql, 'SELECT COUNT(*)::int AS total FROM crm.customer_tasks t WHERE t.customer_id=$1');
    assert.deepEqual(calls[1].params, [501]);
    assert.match(calls[2].sql, /FROM crm\.customer_tasks t LEFT JOIN hr\.employees e ON e\.id=t\.assigned_employee_id WHERE t\.customer_id=\$1/);
    assert.match(calls[2].sql, /e\.full_name AS assignee_name/);
    assert.match(calls[2].sql, /\(t\.due_at<NOW\(\) AND t\.task_state NOT IN \('completed','cancelled'\)\) AS overdue/);
    assert.match(calls[2].sql, /ORDER BY \(t\.task_state IN \('completed','cancelled'\)\), t\.due_at, t\.id LIMIT \$2 OFFSET \$3/);
    assert.equal(listed.status, 'ok');
    assert.equal(listed.rows[0].overdue, true);

    const respond = async (sql) => {
        if (isIdentity(sql)) return { rows: [IDENTITY] };
        throw missing('customer_tasks');
    };
    const unavailable = await withQueries(respond, () => relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'tasks' }));
    assert.deepEqual(
        { rows: unavailable.rows, total: unavailable.total, page: unavailable.page, pages: unavailable.pages, status: unavailable.status },
        { rows: [], total: 0, page: 1, pages: 0, status: 'storage_not_configured' },
    );
    const res = { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
    await withQueries(respond, () => getCustomerRecords({ user: owner, query: { customerId: '7/0012', section: 'tasks' } }, res));
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.status, 'storage_not_configured');

    // Any other missing relation is a real failure, not an empty section.
    await quietly(() => withQueries(async (sql) => {
        if (isIdentity(sql)) return { rows: [IDENTITY] };
        throw Object.assign(new Error('relation "hr.employees" does not exist'), { code: '42P01' });
    }, () => assert.rejects(relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'tasks' }), { code: '42P01' })));
});

test('calls section merges scheme calls, manual follow-up calls and celebration calls, counting each source; missing call storage keeps the others', async () => {
    const statements = [];
    const run = (failCalls) => withQueries(async (sql, params) => {
        statements.push({ sql, params });
        if (isIdentity(sql)) return { rows: [IDENTITY] };
        if (failCalls && /crm\.customer_calls/.test(sql)) throw missing('customer_calls');
        if (/SELECT e\.arm, COUNT\(\*\)::int AS total FROM/.test(sql)) {
            return { rows: [{ arm: 'scheme_calling', total: 1 }, ...(failCalls ? [] : [{ arm: 'follow_up', total: 2 }]), { arm: 'celebration', total: 1 }] };
        }
        return { rows: [{ event_id: 'scheme_calling:1', source: 'scheme_calling' }] };
    }, () => relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'calls' }));

    const merged = await run(false);
    const [identity, count, page] = statements;
    assert.ok(isIdentity(identity.sql));
    for (const table of ['crm.scheme_call_events e', 'crm.customer_calls l', 'crm.celebrations ce']) assert.ok(count.sql.includes(table), table);
    assert.match(count.sql, /UNION ALL[\s\S]*UNION ALL/);
    assert.match(count.sql, /t\.branch_id=\$1::int AND t\.customer_id=\$2::text/);
    assert.match(count.sql, /l\.customer_id=\$3::bigint/);
    assert.match(count.sql, /ce\.branch_id=\$1::int AND ce\.cust_id=\$2::text AND ce\.call_status<>'pending'/);
    assert.deepEqual(count.params, [7, '0012', 501]);
    assert.deepEqual(page.params, [7, '0012', 501, PAGINATION_PAGE_SIZE, 0]);
    assert.match(page.sql, /ORDER BY e\.event_at DESC, e\.source, e\.event_id DESC LIMIT \$4 OFFSET \$5/);
    for (const column of ['e.event_at', 'e.source', 'e.actor', 'e.outcome', 'e.remark', 'e.callback', 'e.reference', 'e.direction']) {
        assert.ok(page.sql.includes(column), column);
    }
    assert.equal(merged.total, 4, 'the count is the sum of the three sources');
    assert.equal(merged.status, 'ok');
    assert.deepEqual(merged.sources, {
        scheme_calling: { status: 'ok', total: 1 }, follow_up: { status: 'ok', total: 2 }, celebration: { status: 'ok', total: 1 },
    });
    assert.equal(merged.callback_precision, 'date');

    statements.length = 0;
    const degraded = await run(true);
    const counts = statements.filter(({ sql }) => /SELECT e\.arm, COUNT/.test(sql));
    assert.equal(counts.length, 2);
    assert.doesNotMatch(counts[1].sql, /customer_calls/);
    assert.deepEqual(counts[1].params, [7, '0012'], 'the dropped arm leaves no unreferenced parameter');
    assert.equal(degraded.status, 'storage_not_configured');
    assert.equal(degraded.total, 2);
    assert.deepEqual(degraded.sources.follow_up, { status: 'storage_not_configured', total: null });
    assert.deepEqual(degraded.sources.scheme_calling, { status: 'ok', total: 1 });
    assert.equal(degraded.rows.length, 1, 'scheme and celebration calls still return');
});

test('timeline unions every event source filtered by the customer keys, sorts by sort_key and keeps date-only events as calendar days', async () => {
    assert.deepEqual(TIMELINE_ARMS.map((arm) => arm.key), [
        'qualifying_purchases', 'return_movements', 'payment_documents', 'kitty_accounts', 'scheme_calls',
        'follow_up_activity', 'follow_up_calls', 'celebration_calls', 'rso_changes', 'customer_created', 'erp_import',
    ]);
    const statements = [];
    const run = (missingRelations = []) => withQueries(async (sql, params) => {
        statements.push({ sql, params });
        if (isIdentity(sql)) return { rows: [IDENTITY] };
        const gone = missingRelations.find((relation) => sql.includes(`crm.${relation}`));
        if (gone) throw missing(gone);
        if (/SELECT e\.arm, COUNT\(\*\)::int AS total FROM/.test(sql)) {
            return { rows: TIMELINE_ARMS.map((arm, index) => ({ arm: arm.key, total: index + 1 })).filter(({ arm }) => sql.includes(`'${arm}'::text AS arm`)) };
        }
        return { rows: [] };
    }, () => relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'timeline' }));

    /* U204: the link corrections arm is read only with link storage. */
    assert.deepEqual(TIMELINE_ARM_KEYS_WITH_LINKS, [...TIMELINE_ARMS.map((arm) => arm.key), 'link_overrides']);
    assert.equal(TIMELINE_ARMS.some((arm) => arm.key === 'link_overrides'), false);

    const timeline = await run();
    const [, count, page] = statements;
    const today = todayIST();
    assert.match(count.sql, /FROM crm\.customer_link_overrides o\s+WHERE o\.customer_id=\$6::bigint OR o\.previous_customer_id=\$6::bigint/);
    assert.match(count.sql, /'link_overrides'::text AS arm, \(o\.action\)::text AS event_type, 'customer_links'::text AS source/);
    assert.match(count.sql, /' linked to this customer'/);
    assert.match(count.sql, /' moved to another customer'/);
    assert.deepEqual(timeline.sources.link_overrides, { status: 'ok', total: 0 });
    assert.equal(timeline.link_overrides, 'ok');
    assert.match(count.sql, /^WITH customer_keys AS/);
    assert.match(count.sql, /unnest\(\$1::text\[\]\)/);
    assert.deepEqual(count.params, [['7/0012'], today, '7/0012', 7, '0012', 501]);
    assert.deepEqual(page.params, [['7/0012'], today, '7/0012', 7, '0012', 501, PAGINATION_PAGE_SIZE, 0]);
    assert.match(page.sql, /ORDER BY e\.sort_key DESC, e\.source, e\.reference, e\.event_id LIMIT \$7 OFFSET \$8/);
    // Each source is filtered by the customer's keys inside its own arm.
    /* U202: with link storage the purchase and return arms read the override-aware
       qualified bills: a manual link counts as linked. */
    assert.match(count.sql, /q\.link_state IN \('direct','manual'\) AND q\.unique_customer_id=\$3::text/);
    assert.match(count.sql, /JOIN observed_bills ob ON ob\.unique_bill_id=cb\.unique_bill_id AND ob\.link_state IN \('direct','manual'\) AND ob\.unique_customer_id=\$3::text/);
    assert.match(count.sql, /manual_bills AS \([\s\S]+crm\.v_customer_link_current lo ON lo\.entity_type='bill' AND lo\.action='link'/);
    assert.match(count.sql, /LEFT JOIN crm\.v_customer_link_current o ON o\.entity_type='bill' AND o\.entity_key=s\.unique_bill_id/);
    assert.match(count.sql, /' · manually linked'/);
    assert.match(count.sql, /p\._branch_id=\$4::int AND p\.customer_id=\$5::text/);
    assert.match(count.sql, /k\._branch_id=\$4::int AND k\.customer_id=\$5::text AND v\.day IS NOT NULL/);
    assert.match(count.sql, /a\.customer_id=\$6::bigint AND a\.call_id IS NULL/);
    assert.match(count.sql, /r\.branch_id=\$4::int AND r\.cust_id=\$5::text/);
    assert.match(count.sql, /cu\.id=\$6::bigint AND cu\.created_date IS NOT NULL/);
    // Dates sort at 00:00 IST and keep their calendar day; timestamps keep their instant.
    assert.match(count.sql, /'date'::text AS precision, NULL::timestamptz AS event_at, \(q\.purchase_date\)::text AS event_date,\s+\(\(q\.purchase_date\)::timestamp AT TIME ZONE 'Asia\/Kolkata'\) AS sort_key/);
    assert.match(count.sql, /'imported_into_erp'\)::text AS event_type, 'crm_sync'::text AS source,\s+'timestamp'::text AS precision, \(cu\.first_synced_at\)::timestamptz AS event_at/);
    assert.match(count.sql, /'rso_change_detected_at_sync'/);
    assert.match(count.sql, /'kitty_last_payment_source_reported'/);
    assert.equal(timeline.total, 66, 'the count is the sum of the per-source counts');
    assert.equal(timeline.status, 'ok');
    assert.ok(Object.values(timeline.sources).every((source) => source.status === 'ok'));
    assert.equal(timeline.date_sort_basis, 'date_only_events_sort_at_00_00_ist');

    statements.length = 0;
    const degraded = await run(['customer_activity_events', 'customer_calls']);
    const counts = statements.filter(({ sql }) => /SELECT e\.arm, COUNT/.test(sql));
    assert.equal(counts.length, 3, 'one retry per missing workflow table');
    assert.deepEqual(counts[2].params, [['7/0012'], today, '7/0012', 7, '0012', 501]);
    assert.equal(degraded.status, 'storage_not_configured');
    assert.equal(degraded.total, 66 - 6 - 7);
    assert.deepEqual(degraded.sources.follow_up_activity, { status: 'storage_not_configured', total: null });
    assert.deepEqual(degraded.sources.follow_up_calls, { status: 'storage_not_configured', total: null });
    assert.deepEqual(degraded.sources.payment_documents, { status: 'ok', total: 3 });
});

test('bill detail: a valid reference, a bill linked to this customer, then FY-bounded lines and documents by branch and invoice', async () => {
    assert.deepEqual(parseBillId('2025/7/1949'), { fy: 2025, branchId: 7, invoiceNo: '1949' });
    assert.deepEqual(parseBillId('2025/7/A/12'), { fy: 2025, branchId: 7, invoiceNo: 'A/12' }, 'the invoice keeps any slash');
    for (const value of [undefined, 20257, '', '25/7/1949', '2025/0/1949', '2025/07/1949', '2025/7/', `2025/7/${'9'.repeat(300)}`]) {
        assert.equal(parseBillId(value), null, String(value));
    }
    assert.deepEqual(fyBounds(2025), { from: '2025-04-01', to: '2026-03-31' });
    await withQueries(() => { throw new Error('Invalid bill reached the database'); }, async () => {
        for (const billId of ['', '1949', '2025/x/1949', ['2025/7/1949']]) {
            await assert.rejects(customerBill({ user: owner, uniqueCustomerId: '7/0012', billId }), { status: 400 }, String(billId));
        }
        await assert.rejects(customerBill({ user: owner, uniqueCustomerId: '../x', billId: '2025/7/1949' }), { status: 400 });
    });

    const calls = [];
    const header = { unique_bill_id: '2025/7/A/12', fy_year: 2025, branch_id: 7, invoice_no: 'A/12', gross_amt: '250.00', return_amt: '50.00' };
    const respond = ({ linked = true, failDocuments = false } = {}) => async (sql, params) => {
        calls.push({ sql, params });
        if (isIdentity(sql)) return { rows: [IDENTITY] };
        if (/FROM payments\.v_bill_net b/.test(sql)) return { rows: linked ? [header] : [] };
        if (/AS difference_flagged/.test(sql)) {
            return { rows: [{ status: 'partially_returned', qualifying: true, line_count: 3, sale_line_count: 2, return_line_count: 1, invalid_line_count: 0,
                line_gross: '250.00', line_returns: '50.00', line_net: '200.00', bill_gross: '250.00', bill_returns: '50.00',
                gross_difference: '0.00', returns_difference: '0.00', difference_flagged: false }] };
        }
        if (/FROM sales\.transactions s/.test(sql)) return { rows: [{ tagid: '0007', qty: 1 }, { tagid: 'T-2', qty: 1 }, { tagid: 'T-2', qty: -1 }] };
        if (/FROM payments\.collections p/.test(sql)) {
            if (failDocuments) throw new Error('Synthetic document failure');
            return { rows: [{ doc_id: 'D-1', invoice_amt: '150.00' }] };
        }
        if (/payments\.system_flags/.test(sql)) return { rows: [] };
        throw new Error(`Unexpected query: ${sql}`);
    };

    await withQueries(respond({ linked: false }), () => assert.rejects(
        customerBill({ user: owner, uniqueCustomerId: '7/0012', billId: '2024/7/1949' }), { status: 404, message: 'Bill not found for this customer.' }));
    assert.equal(calls.length, 2, 'identity and bill verification only');
    assert.match(calls[1].sql, /WHERE b\.unique_bill_id=\$1 AND b\.linked_unique_customer_id=\$2/);
    assert.deepEqual(calls[1].params, ['2024/7/1949', '7/0012']);
    assert.equal(calls.some(({ sql }) => /sales\.transactions|payments\.collections/.test(sql)), false, "another customer's lines are never read");

    calls.length = 0;
    const detail = await withQueries(respond(), () => customerBill({ user: owner, uniqueCustomerId: '7/0012', billId: '2025/7/A/12' }));
    const lines = calls.find(({ sql }) => /FROM sales\.transactions s/.test(sql) && !/difference_flagged/.test(sql));
    const documents = calls.find(({ sql }) => /FROM payments\.collections p/.test(sql));
    const status = calls.find(({ sql }) => /difference_flagged/.test(sql));
    for (const { sql, params } of [lines, documents]) {
        assert.deepEqual(params, [7, 'A/12', '2025-04-01', '2026-03-31']);
        assert.doesNotMatch(sql, /unique_bill_id/, 'never the computed bill key');
    }
    assert.match(lines.sql, /WHERE s\._branch_id=\$1 AND s\.invno=\$2 AND s\.sale_date BETWEEN \$3::date AND \$4::date/);
    for (const field of ['tagid', 'productcat', 'design', 'qty', 'nw', 'gw', 'dmdwt', 'finalsalepricewithtax', 'taxamount', 'totaldiscount']) {
        assert.match(lines.sql, new RegExp(`s\\.${field}\\b`), field);
    }
    assert.match(documents.sql, /WHERE p\._branch_id=\$1 AND p\.invoice_no=\$2 AND p\.invoice_date BETWEEN \$3::date AND \$4::date/);
    assert.deepEqual(status.params, [7, 'A/12', '2025-04-01', '2026-03-31', '250.00', '50.00']);
    assert.match(status.sql, /purchase_date IS NOT NULL AND invalid_lines=0 AND net_amount>0/, 'the shared qualifying predicate');
    assert.equal(detail.status.status, 'partially_returned');
    assert.equal(detail.status.status_label, 'Partially returned');
    assert.deepEqual(detail.items.map((line) => line.tagid), ['0007', 'T-2']);
    assert.deepEqual(detail.return_lines.map((line) => line.tagid), ['T-2']);
    assert.deepEqual(detail.zero_quantity_lines, []);
    assert.equal(detail.documents.length, 1);
    assert.deepEqual(detail.sections, { lines: 'ok', documents: 'ok', status: 'ok' });
    assert.equal(detail.reconciliation.difference_flagged, false);
    assert.equal(detail.reconciliation.tolerance, '1.00');
    assert.deepEqual(detail.units, { nw: 'g', gw: 'g', dmdwt: 'ct', amounts: 'INR' });
    assert.equal(detail.description_basis, 'invoice_line_snapshot');
    assert.equal(detail.linked_order, 'not_linked_in_source');
    assert.equal(detail.linked_exchange, 'not_linked_in_source');
    assert.equal(detail.access_scope, 'full_business');

    const degraded = await quietly(() => withQueries(respond({ failDocuments: true }), () => customerBill({ user: owner, uniqueCustomerId: '7/0012', billId: '2025/7/A/12' })));
    assert.equal(degraded.documents, null, 'a failed part is null, never an empty list');
    assert.deepEqual(degraded.sections, { lines: 'ok', documents: 'failed', status: 'ok' });
    assert.equal(degraded.items.length, 2);
});

const PROFILE_IDENTITY = {
    id: 501, unique_customer_id: '7/0012', customer_id: '0012', customer_name: 'Synthetic customer', branch_id: 7, branch_code: 'CHK',
    created_date: '2024-04-02', birthday: '1990-08-15', birthday_source: '1990-08-16', birthday_effective: '1990-08-15', birthday_corrected: true,
    anniversary: null, anniversary_source: null, anniversary_effective: null, anniversary_corrected: false,
    dates_corrected_by_name: 'Synthetic manager', dates_corrected_at: '2026-09-01T05:00:00.000Z', last_source: 'synthetic-source',
};
const NO_BILLS = { unique_customer_id: '7/0012', eligible_bill_count: 0, eligible_net: null, average_bill_value: null,
    last_qualifying_purchase: null, last_qualifying_bill_id: null, last_qualifying_invoice_no: null, last_qualifying_net: null };
const PROFILE_TASK_ROW = { open_tasks: 2, overdue_tasks: 1, next_task_due_at: '2026-09-16T06:00:00.000Z', next_task_id: 12,
    next_task_reason: 'Synthetic callback', next_task_assignee_name: 'Synthetic next assignee', current_assignee_name: 'Synthetic agent',
    current_assignee_employee_id: 31, open_tasks_outside_scope: 0,
    action_task_id: 11, action_task_due_at: '2026-09-12T12:30:00.000Z', action_task_reason: 'Synthetic overdue callback',
    action_task_workflow: 'manual_follow_up', action_task_state: 'assigned', action_task_assignee_name: 'Synthetic agent', action_task_overdue: true };
/* OB-23 (owner 20-Sep-2026): the profile's linked identity — the showroom
   customer IDs the mobile number linked automatically, plus any admin
   override. One synthetic group: this record and one other showroom's ID. */
const LINKED_IDENTITY_ROWS = [
    { id: 501, unique_customer_id: '7/0012', customer_id: '0012', customer_name: 'Synthetic customer', branch_id: 7, branch_code: 'CHK',
        branch_name: 'Synthetic showroom seven', created_date: '2024-04-02', rso_name: 'Synthetic RSO', rso_emp_code: 77,
        link_method: 'self', my_override_action: null, my_override_reason: null, my_override_actor_name: null, my_override_at: null },
    { id: 902, unique_customer_id: '8/0044', customer_id: '0044', customer_name: 'Synthetic customer', branch_id: 8, branch_code: 'DLK',
        branch_name: 'Synthetic showroom eight', created_date: '2023-01-09', rso_name: 'Other RSO', rso_emp_code: 88,
        link_method: 'mobile', my_override_action: null, my_override_reason: null, my_override_actor_name: null, my_override_at: null },
];
/* OB-23 review follow-up, 21-Sep-2026: the history-coverage part reads ONE
   ROW PER LINKED RECORD - (showroom, that record's creation date) pairs - and
   the weakest record decides, so the completeness test covers exactly the
   records the purchase figure was read over. `coverageFor` lets a test make
   one record of the set weak. */
const COVERAGE_ROW = { active_since: '2022-04-01', coverage_gap: false };
const profileResponder = ({
    calls, purchase = NO_BILLS, failKitty = false, tasksMissing = false, linksMissing = false, taskRow = PROFILE_TASK_ROW,
    sharedMobile = 2, failSharedMobile = false, linkedIdentityRows = LINKED_IDENTITY_ROWS, failLinkedIdentity = false,
    coverageFor = () => COVERAGE_ROW,
}) => async (sql, params) => {
    calls.push({ sql, params });
    /* OB-23: the linked-identity part, recognised by its link_mobile CTE. */
    if (/AS link_mobile/.test(sql)) {
        if (failLinkedIdentity) throw new Error('Synthetic linked-identity failure');
        if (linksMissing) throw missing('v_customer_link_current');
        return { rows: linkedIdentityRows };
    }
    /* Without the override storage the automatic mobile link still applies on
       its own; this is that fallback read (crmCustomer autoIdentitySql). */
    if (/CASE WHEN c\.id = \$1 THEN 'self'/.test(sql)) return { rows: linkedIdentityRows };
    if (/FROM crm\.v_customers c\s+JOIN crm\.customers cu ON cu\.id = c\.id/.test(sql)) return { rows: [PROFILE_IDENTITY] };
    /* U210: the shared-mobile count (NULL when the mobile is not comparable). */
    if (/AS shared_mobile_records/.test(sql)) {
        if (failSharedMobile) throw new Error('Synthetic shared-mobile failure');
        if (tasksMissing && /crm\.customer_tasks/.test(sql)) throw missing('customer_tasks');
        return { rows: [{ shared_mobile_records: sharedMobile }] };
    }
    if (/AS total_bills/.test(sql)) return { rows: [{ total_bills: 0, lifetime_net: '0.00' }] };
    if (/key_bills AS/.test(sql)) return { rows: [purchase] };
    if (/q\.purchase_date BETWEEN/.test(sql)) return { rows: [{ eligible_bill_count: 1, eligible_gross: '100.00', eligible_returns: '0.00', eligible_net: '100.00' }] };
    if (/AS cat\b/.test(sql)) return { rows: [] };
    if (/payments\.system_flags/.test(sql)) return { rows: [] };
    if (/AS accounts_total/.test(sql)) {
        if (failKitty) throw new Error('Synthetic Kitty failure');
        if (linksMissing && /v_customer_link_current/.test(sql)) throw missing('v_customer_link_current');
        /* OB-18 (1): two accounts, one of which carries both installment
           fields, so the calculated paid-to-date covers 1 of 2 accounts. */
        return { rows: [{ accounts_total: 2, accounts_active: 1, accounts_closed: 1, accounts_in_latest_snapshot: 2, latest_snapshot_at: null,
            paid_to_date: '15000.00', paid_to_date_accounts: 1 }] };
    }
    if (/open_tasks AS/.test(sql)) {
        if (tasksMissing) throw missing('customer_tasks');
        return { rows: [taskRow] };
    }
    if (/next_scheme_follow_up_date/.test(sql)) return { rows: [{ next_scheme_follow_up_date: '2026-09-17' }] };
    if (/branch_heal_queue/.test(sql)) {
        const [branchIds, createdDates] = params;
        return { rows: (branchIds ?? []).map((branchId, index) => ({
            branch_id: branchId, created_date: createdDates[index] ?? null, ...coverageFor(branchId, createdDates[index] ?? null) })) };
    }
    if (/crm\.next_occurrence/.test(sql)) {
        return { rows: [{ next_birthday: '2027-08-15', next_anniversary: null, next_occasion_date: '2027-08-15', next_occasion_type: 'birthday', days_until: 335 }] };
    }
    if (/AS sale_bills_total/.test(sql)) {
        if (linksMissing && /v_customer_link_current/.test(sql)) throw missing('v_customer_link_current');
        return { rows: [{ sale_bills_total: 3 }] };
    }
    if (/AS documents_total/.test(sql)) return { rows: [{ documents_total: 6 }] };
    /* OB-18 (3): the RSO of the most recent sale bill or Kitty enrolment. */
    if (/WITH events AS/.test(sql)) return { rows: [{ rso_name: 'Latest RSO', rso_emp_code: 88, since: '2026-08-20', source: 'sale_bill' }] };
    throw new Error(`Unexpected query: ${sql}`);
};
const withHistoryStart = async (value, work) => {
    const original = process.env.SALES_HISTORY_START;
    if (value === undefined) delete process.env.SALES_HISTORY_START;
    else process.env.SALES_HISTORY_START = value;
    try { return await work(); } finally {
        if (original === undefined) delete process.env.SALES_HISTORY_START;
        else process.env.SALES_HISTORY_START = original;
    }
};

test('profile summary: every part is its own query; zero eligible bills give a null average, never zero', async () => {
    const calls = [];
    const today = todayIST();
    resetLinkOverrideCache();
    const profile = await withHistoryStart(undefined, () => withQueries(profileResponder({ calls }), () => customerProfile({ user: owner, uniqueCustomerId: '7/0012' })));
    // identity, lifetime, purchase, category mix, freshness, kitty, tasks, scheme callbacks, coverage, occasions,
    // sale bills count (Bills tab), payment documents count (Payments tab), shared-mobile count (U210),
    // linked identity across showrooms (OB-23) and the relationship owner (OB-18 (3)),
    // both owner decisions of 20-Sep-2026.
    // PREMISE UPDATED 21-Sep-2026, owner-approved (OWNER_DECISIONS batch 12):
    // the linked identity is no longer one of the parallel parts. It is read
    // FIRST, because the money figures read its key set - a total must not
    // start before the set it totals is known - and it is TWO reads: the
    // members this viewer can open, and a COUNT of the members in total, so
    // the profile can say how many linked IDs fall outside the viewer's scope
    // instead of silently dropping them. 15 parts + that second read = 16.
    assert.equal(calls.length, 16);
    assert.ok(calls.every(({ sql }) => !/LIMIT \$\d+ OFFSET \$\d+/.test(sql)), 'no bill history page is read');
    assert.equal(Object.hasOwn(profile, 'bills'), false);
    const identitySql = calls[0].sql;
    assert.match(identitySql, /COALESCE\(cu\.corrected_birthday, c\.birthday\)::text AS birthday_effective/);
    assert.match(identitySql, /c\.birthday::text AS birthday_source/);
    assert.match(identitySql, /THEN cu\.dates_corrected_by_name END AS dates_corrected_by_name/);
    assert.match(identitySql, /c\.unique_customer_id = \$1\s+AND TRUE/);
    assert.doesNotMatch(identitySql, /c\.\*/);
    assert.deepEqual(calls[0].params, ['7/0012']);
    const paramsOf = (pattern) => calls.find(({ sql }) => pattern.test(sql)).params;
    /* PREMISE UPDATED 21-Sep-2026, owner-approved (OWNER_DECISIONS batch 12):
       the Kitty counts cover the LINKED IDENTITY, so they bind the linked
       records' (showroom, code) PAIRS - positionally, never branch = ANY()
       AND code = ANY(), which would pick up whoever carries 0044 at showroom
       7 or 0012 at showroom 8. The stub links 7/0012 to 8/0044. */
    const PAIRS = [[7, 8], ['0012', '0044']];
    const KEYS = ['7/0012', '8/0044'];
    assert.deepEqual(paramsOf(/AS accounts_total/), PAIRS);
    /* U220: the Kitty counts run over the Kitty list's effective set, so a
       manually linked account is counted and a moved-away one is not. */
    const kittySql = calls.find(({ sql }) => /AS accounts_total/.test(sql)).sql;
    const pairPredicate = (branch, code) => new RegExp(`\\(${branch}, ${code}\\) IN \\(SELECT p\\.b, p\\.c FROM unnest\\(\\$1::int\\[\\], \\$2::text\\[\\]\\) AS p\\(b, c\\)\\)`);
    assert.match(kittySql, /FROM kitty\.scheme_customer_accounts s\s+WHERE \(s\._branch_id, s\.customer_id\) IN/);
    assert.match(kittySql, pairPredicate('s\\._branch_id', 's\\.customer_id'));
    assert.match(kittySql, /FROM crm\.v_customer_link_current lo\s+JOIN kitty\.scheme_customer_accounts s ON s\.source_record_key = lo\.entity_key\s+WHERE lo\.entity_type = 'kitty_account' AND lo\.action = 'link'/);
    assert.match(kittySql, pairPredicate('lo\\.customer_branch_id', 'lo\\.customer_code'));
    assert.match(kittySql, pairPredicate('k\\._branch_id', 'k\\.customer_id'));
    /* U209/U220: tab counts on their lists' own bases - and, since batch 12,
       over the linked identity's key set. */
    assert.deepEqual(paramsOf(/AS sale_bills_total/), [KEYS]);
    assert.match(calls.find(({ sql }) => /AS sale_bills_total/.test(sql)).sql, /WHERE b\.linked_unique_customer_id = ANY\(\$1::text\[\]\) AND b\.sale_net_qty IS NOT NULL/);
    assert.deepEqual(paramsOf(/AS documents_total/), [7, '0012']);
    assert.match(calls.find(({ sql }) => /AS documents_total/.test(sql)).sql, /FROM payments\.collections p\s+WHERE p\._branch_id = \$1 AND p\.customer_id = \$2/);
    assert.deepEqual(paramsOf(/open_tasks AS/), [501]);
    assert.deepEqual(paramsOf(/next_scheme_follow_up_date/), [7, '0012', today]);
    /* PREMISE UPDATED 21-Sep-2026 (review follow-up on OWNER_DECISIONS batch
       12, OB-23): the inactivity segment reads a ROLLED-UP last purchase, so
       its completeness test now covers the SAME records - the linked set's
       (showroom, creation date) pairs, read positionally - instead of this one
       showroom's. Before this, a person could be labelled "Never purchased"
       from one showroom's completeness while the purchase total was read over
       several. Not a weakening: it is a wider, stricter test, and
       summary.rollup.covers.segments now states the basis. */
    assert.deepEqual(paramsOf(/branch_heal_queue/), [[7, 8], ['2024-04-02', '2023-01-09']]);
    assert.equal(profile.summary.rollup.covers.segments, 'linked_showroom_customer_ids_in_viewer_scope',
        'the payload SAYS which records the segment rests on');
    assert.equal(profile.summary.segments.covers, 'linked_showroom_customer_ids_in_viewer_scope');
    assert.equal(profile.summary.segments.coverage_records, 2, 'and how many records the completeness test covered');
    assert.deepEqual(paramsOf(/crm\.next_occurrence/), [501, today]);
    assert.match(calls.find(({ sql }) => /crm\.next_occurrence/.test(sql)).sql, /crm\.next_occurrence\(COALESCE\(cu\.corrected_birthday, cu\.birthday\), \$2::date\)/);
    /* U210: the directory's shared-mobile rule on this customer's record: the
       same last 10 digits, never this record itself, in the viewer's scope
       (full business: TRUE), and NULL when fewer than 10 digits. */
    assert.deepEqual(paramsOf(/AS shared_mobile_records/), [501]);
    const sharedSql = calls.find(({ sql }) => /AS shared_mobile_records/.test(sql)).sql;
    const digits = (column) => `regexp_replace\\(COALESCE\\(${column}, ''\\), '\\\\D', '', 'g'\\)`;
    const last10 = (column) => `right\\(${digits(column)}, 10\\)`;
    /* Comparability is the directory's own comparableMobileSql, imported by
       crmInsights rather than restated: at least 10 digits. */
    assert.match(sharedSql, new RegExp(`SELECT CASE WHEN length\\(${digits('me\\.mobile')}\\) >= 10\\s+THEN \\(SELECT COUNT\\(o\\.id\\)::int\\s+FROM crm\\.v_customers o`));
    assert.match(sharedSql, new RegExp(`WHERE ${last10('o\\.mobile')} = ${last10('me\\.mobile')}\\s+AND o\\.id <> me\\.id\\s+AND TRUE\\)\\s+END AS shared_mobile_records`));
    assert.match(sharedSql, /FROM crm\.customers me\s+WHERE me\.id = \$1/);
    assert.doesNotMatch(sharedSql, /\bELSE\b/, 'a mobile that is not comparable stays NULL, never 0');

    /* Owner decisions of 20-Sep-2026: the profile gained two parts — the
       identity linked across showrooms by the mobile number (OB-23) and the
       relationship owner taken from the most recent contact (OB-18 (3)). */
    assert.deepEqual(profile.sections, {
        lifetime: 'ok', purchase_history: 'ok', category_mix: 'ok', kitty: 'ok', follow_up: 'ok', segments: 'ok', occasions: 'ok',
        bills: 'ok', payments: 'ok', shared_mobile: 'ok', linked_identity: 'ok', relationship_owner: 'ok',
    });
    /* OB-18 (3): the relationship owner is the RSO of the most recent contact,
       with that date; it is never presented as permanent ownership. */
    assert.deepEqual(profile.summary.relationship_owner, {
        status: 'ok', basis: 'rso_of_most_recent_sale_bill_or_kitty_enrolment', permanent: false,
        rso_name: 'Latest RSO', rso_emp_code: 88, since: '2026-08-20', source: 'sale_bill',
    });
    assert.equal(profile.summary.shared_mobile_records, 2);
    const { summary } = profile;
    assert.deepEqual(summary.purchase, {
        status: 'ok', basis: 'observed_qualifying_mis_definition', as_of: today,
        eligible_bill_count: 0, eligible_net: null, average_bill_value: null, last_bill: null,
    });
    /* OB-18 (1), owner 20-Sep-2026: "Kitty paid to date" = installment amount
       x paid installments, carried with its basis and the accounts it covers,
       because it is a calculation and never a source figure. */
    assert.deepEqual({ ...summary.kitty }, {
        status: 'ok', basis: 'source_account_snapshots', link_basis: 'source_links_then_current_manual_overrides',
        accounts_total: 2, accounts_active: 1, accounts_closed: 1, accounts_in_latest_snapshot: 2, latest_snapshot_at: null,
        paid_to_date: '15000.00', paid_to_date_accounts: 1, paid_to_date_basis: 'installment_amount_times_paid_installments',
    });
    assert.deepEqual(summary.bills, {
        status: 'ok', basis: 'sale_bills_only_payment_documents_under_payments', link_basis: 'source_links_then_current_manual_overrides', sale_bills_total: 3,
    });
    assert.deepEqual(summary.payments, { status: 'ok', basis: 'recorded_payment_documents_not_an_allocation_ledger', documents_total: 6 });
    assert.deepEqual(summary.follow_up.action_task, {
        id: 11, due_at: '2026-09-12T12:30:00.000Z', reason: 'Synthetic overdue callback', workflow: 'manual_follow_up', task_state: 'assigned',
        assignee_name: 'Synthetic agent', overdue: true,
    }, 'the earliest-due open task, overdue first, is the next action');
    assert.equal(summary.follow_up.action_task_basis, ACTION_TASK_BASIS);
    /* A full-business viewer: every open task is in scope, still never a celebration call. */
    const taskSql = calls.find(({ sql }) => /open_tasks AS/.test(sql)).sql;
    assert.match(taskSql, /in_scope AS \(\s+SELECT o\.id, o\.due_at, o\.reason, o\.workflow, o\.task_state, o\.assigned_employee_id\s+FROM open_tasks o JOIN crm\.customers c ON c\.id = \$1\s+WHERE TRUE\s+\)/);
    assert.match(taskSql, /action_task AS \(\s+SELECT a\.id, a\.due_at, a\.reason, a\.workflow, a\.task_state, e\.full_name, \(a\.due_at < NOW\(\)\) AS overdue\s+FROM in_scope a LEFT JOIN hr\.employees e ON e\.id = a\.assigned_employee_id\s+WHERE a\.workflow IS DISTINCT FROM 'occasion'\s+ORDER BY a\.due_at NULLS LAST, a\.id LIMIT 1/);
    /* The counts and the next callback still cover every open task; the next callback carries its own assignee. */
    assert.match(taskSql, /\(SELECT COUNT\(\*\)::int FROM open_tasks\)\s+AS open_tasks,/);
    assert.match(taskSql, /next_task AS \(\s+SELECT n\.id, n\.due_at, n\.reason, e\.full_name\s+FROM open_tasks n LEFT JOIN hr\.employees e ON e\.id = n\.assigned_employee_id/);
    assert.equal(summary.follow_up.next_task_assignee_name, 'Synthetic next assignee');
    assert.equal(summary.follow_up.open_tasks_outside_scope, 0);
    assert.equal(summary.follow_up.status, 'ok');
    assert.equal(summary.follow_up.overdue_tasks, 1);
    assert.equal(summary.follow_up.next_task_due_at, '2026-09-16T06:00:00.000Z');
    assert.equal(summary.follow_up.next_scheme_follow_up_date, '2026-09-17');
    assert.equal(summary.follow_up.current_assignee_name, 'Synthetic agent');
    assert.equal(summary.segments.repeat_buyer, false);
    assert.equal(summary.segments.kitty_member, true);
    assert.equal(summary.segments.inactivity_bucket, 'history_unknown', 'no configured history start: never guessed as never purchased');
    assert.equal(summary.segments.inactivity_reason, 'history_start_unknown');
    assert.equal(summary.segments.history_start_config, 'not_configured');
    assert.deepEqual(summary.identifiers, {
        canonical_key: '7/0012', source_customer_code: '0012', source: 'synthetic-source', showroom_namespace: 'CHK', showroom_id: 7,
    });
    assert.equal(summary.occasions.next_occasion_type, 'birthday');
    assert.equal(summary.occasions.days_until, 335);
    assert.deepEqual(summary.dates.birthday, { source: '1990-08-16', effective: '1990-08-15', corrected: true });
    assert.equal(summary.dates.corrected_by_name, 'Synthetic manager');
    assert.equal(summary.period, null);
    assert.equal(summary.as_of.date, today);
    assert.equal(profile.field_ownership.birthday, 'crm_override');
    assert.equal(profile.field_ownership.anniversary, 'source');
    assert.equal(profile.identity.birthday, '1990-08-15', 'the identity shows the effective date');

    // A configured history start with complete coverage lets a customer with no qualifying bill be "never purchased".
    const configured = await withHistoryStart('2022-04-01', () => withQueries(profileResponder({ calls: [] }), () => customerProfile({ user: owner, uniqueCustomerId: '7/0012' })));
    assert.equal(configured.summary.segments.inactivity_bucket, 'never_purchased');
    assert.equal(configured.summary.segments.history_start, '2022-04-01');
    assert.equal(configured.summary.segments.coverage_complete, true);
});

/* OB-23 review follow-up, 21-Sep-2026. "Never purchased" is asserted as FACT,
   so the completeness behind it must cover every record the purchase figure
   was read over. The weakest record decides - the same rule
   crmCustomerMis.newVsExistingSummary applies, so the two screens cannot
   disagree about one person. This stub links 7/0012 (showroom 7, created
   2024-04-02) to 8/0044 (showroom 8, created 2023-01-09). */
test('OB-23 segments: the weakest linked record decides "never purchased"; one showroom cannot speak for the set', async () => {
    const profileWith = (coverageFor) => withHistoryStart('2022-04-01', () => withQueries(
        profileResponder({ calls: [], coverageFor }), () => customerProfile({ user: owner, uniqueCustomerId: '7/0012' })));

    /* Both records complete: the claim may be made, and the reported start is
       the LATEST across the set - the day the whole set became observable. */
    const whole = await profileWith((branchId) => ({ active_since: branchId === 8 ? '2023-01-01' : '2022-04-01', coverage_gap: false }));
    assert.equal(whole.summary.segments.inactivity_bucket, 'never_purchased');
    assert.equal(whole.summary.segments.history_start, '2023-01-01', 'the latest start across the set, not this showroom\'s');
    assert.equal(whole.summary.segments.coverage_complete, true);

    /* THE DEFECT: showroom 7 is complete, showroom 8 still has an unresolved
       sales gap. The old code read showroom 7 alone and called this person
       "Never purchased" - a fact the data cannot support, because their
       showroom 8 history is not trustworthy that far back. */
    const gapElsewhere = await profileWith((branchId) => ({ active_since: '2022-04-01', coverage_gap: branchId === 8 }));
    assert.equal(gapElsewhere.summary.segments.inactivity_bucket, 'history_unknown');
    assert.equal(gapElsewhere.summary.segments.inactivity_reason, 'coverage_incomplete');
    assert.equal(gapElsewhere.summary.segments.coverage_complete, false);

    /* A linked showroom with no known history start (an N18 that opened after
       the configured start and has no active_since) is the same answer. */
    const unknownStart = await profileWith((branchId) => ({ active_since: branchId === 8 ? null : '2022-04-01', coverage_gap: false }));
    assert.equal(unknownStart.summary.segments.inactivity_bucket, 'history_unknown');
    assert.equal(unknownStart.summary.segments.inactivity_reason, 'history_start_unknown');

    /* And a linked record created BEFORE its own showroom's start: nothing
       earlier can be trusted for that record, so not for the person. */
    const createdEarly = await profileWith((branchId) => ({ active_since: branchId === 8 ? '2024-01-01' : '2022-04-01', coverage_gap: false }));
    assert.equal(createdEarly.summary.segments.inactivity_bucket, 'history_unknown');
    assert.equal(createdEarly.summary.segments.inactivity_reason, 'created_before_history_start');

    /* A qualifying purchase still decides the bucket whatever the coverage
       says - the coverage half only guards the "never" claim. */
    const bought = { unique_customer_id: '7/0012', eligible_bill_count: 1, eligible_net: '100.00',
        last_qualifying_purchase: todayIST(), last_qualifying_bill_id: '2026/7/1', last_qualifying_invoice_no: '1', last_qualifying_net: '100.00' };
    const purchased = await withHistoryStart('2022-04-01', () => withQueries(
        profileResponder({ calls: [], purchase: bought, coverageFor: () => ({ active_since: '2022-04-01', coverage_gap: true }) }),
        () => customerProfile({ user: owner, uniqueCustomerId: '7/0012' })));
    assert.equal(purchased.summary.segments.inactivity_bucket, 'within_3');
    assert.equal(purchased.summary.segments.inactivity_reason, 'last_qualifying_purchase');
    assert.equal(purchased.summary.segments.covers, 'linked_showroom_customer_ids_in_viewer_scope');
});

test('profile summary: a failing Kitty part leaves purchase figures intact; missing task storage is storage_not_configured', async () => {
    const today = todayIST();
    const bills = { unique_customer_id: '7/0012', eligible_bill_count: 2, eligible_net: '300.00', average_bill_value: '150.00',
        last_qualifying_purchase: '2026-04-15', last_qualifying_bill_id: '2026/7/1949', last_qualifying_invoice_no: '1949', last_qualifying_net: '100.00' };
    const failedKitty = await quietly(() => withQueries(profileResponder({ calls: [], purchase: bills, failKitty: true }),
        () => customerProfile({ user: owner, uniqueCustomerId: '7/0012' })));
    assert.equal(failedKitty.sections.kitty, 'failed');
    assert.equal(failedKitty.summary.kitty.status, 'failed');
    assert.equal(failedKitty.summary.kitty.accounts_total, null, 'a failed part is null, never zero');
    assert.equal(failedKitty.summary.kitty.link_basis, null);
    assert.equal(failedKitty.summary.bills.sale_bills_total, 3, 'the Bills count is its own part');

    /* Link storage not applied: every count still loads on source links only. */
    resetLinkOverrideCache();
    const noLinks = await quietly(() => withQueries(profileResponder({ calls: [], purchase: bills, linksMissing: true }),
        () => customerProfile({ user: owner, uniqueCustomerId: '7/0012' })));
    resetLinkOverrideCache();
    assert.equal(noLinks.summary.kitty.link_basis, 'source_links_only');
    assert.equal(noLinks.summary.kitty.accounts_total, 2);
    assert.equal(noLinks.summary.bills.link_basis, 'source_links_only');
    assert.equal(noLinks.summary.bills.sale_bills_total, 3);
    /* OB-23: the identity part falls back to the automatic mobile link alone
       and says the corrections are not set up — it never guesses a link. */
    assert.equal(noLinks.sections.linked_identity, 'storage_not_configured');
    assert.equal(noLinks.linked_identity.auto_linked, true);
    assert.equal(noLinks.linked_identity.linked_records, 1);
    assert.equal(noLinks.linked_identity.customer_since.unique_customer_id, '8/0044', 'the oldest linked showroom ID still leads');
    assert.deepEqual(failedKitty.summary.purchase, {
        status: 'ok', basis: 'observed_qualifying_mis_definition', as_of: today, eligible_bill_count: 2, eligible_net: '300.00', average_bill_value: '150.00',
        last_bill: { unique_bill_id: '2026/7/1949', invoice_no: '1949', purchase_date: '2026-04-15', net: '100.00' },
    });
    assert.equal(failedKitty.sections.purchase_history, 'ok');
    assert.equal(failedKitty.summary.segments.status, 'failed');
    assert.equal(failedKitty.summary.segments.kitty_member, null);
    assert.equal(failedKitty.summary.segments.repeat_buyer, true);
    assert.equal(failedKitty.summary.segments.inactivity_bucket, classifyInactivity({ lastQualifyingPurchase: '2026-04-15', asOf: today }).inactivity_bucket);

    const tasksMissing = await withQueries(profileResponder({ calls: [], purchase: bills, tasksMissing: true }),
        () => customerProfile({ user: owner, uniqueCustomerId: '7/0012' }));
    assert.equal(tasksMissing.sections.follow_up, 'storage_not_configured');
    assert.equal(tasksMissing.summary.follow_up.tasks_status, 'storage_not_configured');
    assert.equal(tasksMissing.summary.follow_up.open_tasks, null);
    assert.equal(tasksMissing.summary.follow_up.next_task_due_at, null);
    assert.equal(tasksMissing.summary.follow_up.next_scheme_follow_up_date, '2026-09-17', 'scheme callbacks still load');
    assert.equal(tasksMissing.sections.kitty, 'ok');
});

/* U210: summary.shared_mobile_records is its own settled part. A failure is
   null with sections.shared_mobile 'failed' (never 0) while every other part
   loads; a mobile that is not comparable is null with 'ok'; a comparable
   mobile no other visible record shares is a real 0. The count runs in the
   viewer's customer scope, like the Possible related records list. */
test('profile shared-mobile count: its own part in the viewer scope; a failure or an incomparable mobile is null, never 0', async () => {
    resetLinkOverrideCache();
    const failed = await quietly(() => withQueries(profileResponder({ calls: [], failSharedMobile: true }),
        () => customerProfile({ user: owner, uniqueCustomerId: '7/0012' })));
    assert.equal(failed.sections.shared_mobile, 'failed');
    assert.equal(failed.summary.shared_mobile_records, null, 'a failed count is null, never 0');
    assert.deepEqual(Object.entries(failed.sections).filter(([name, state]) => name !== 'shared_mobile' && state !== 'ok'), [],
        'every other part still loads');
    assert.equal(failed.summary.bills.sale_bills_total, 3);

    const incomparable = await withQueries(profileResponder({ calls: [], sharedMobile: null }),
        () => customerProfile({ user: owner, uniqueCustomerId: '7/0012' }));
    assert.equal(incomparable.sections.shared_mobile, 'ok');
    assert.equal(incomparable.summary.shared_mobile_records, null, 'fewer than 10 digits: not comparable, not 0');

    const none = await withQueries(profileResponder({ calls: [], sharedMobile: 0 }),
        () => customerProfile({ user: owner, uniqueCustomerId: '7/0012' }));
    assert.equal(none.summary.shared_mobile_records, 0, 'a comparable mobile nobody else shares is a real 0');

    /* A branch manager counts records of their showrooms only; an RSO the
       records they own, hold a scheme task for or are assigned. */
    const sharedCall = async (user, options = {}) => {
        const calls = [];
        resetLinkOverrideCache();
        const profile = await quietly(() => withQueries(profileResponder({ calls, ...options }), () => customerProfile({ user, uniqueCustomerId: '7/0012' })));
        return { profile, shared: calls.filter(({ sql }) => /AS shared_mobile_records/.test(sql)) };
    };
    const manager = await sharedCall(BRANCH_MANAGER);
    assert.equal(manager.shared.length, 1);
    assert.deepEqual(manager.shared[0].params, [501, [7]]);
    assert.match(manager.shared[0].sql, /AND o\.id <> me\.id\s+AND o\.branch_id = ANY\(\$2::int\[\]\)\)/);
    const rso = await sharedCall(RSO_09);
    assert.deepEqual(rso.shared[0].params, [501, [7], 9, 31]);
    assert.match(rso.shared[0].sql, /AND o\.branch_id = ANY\(\$2::int\[\]\)[\s\S]*?\bo\.rso_emp_code = \$3::int/);
    assert.match(rso.shared[0].sql, /st\.branch_id = o\.branch_id\s+AND st\.customer_id = o\.customer_id\s+AND st\.rso_emp_code = \$3::int/);
    assert.match(rso.shared[0].sql, /ct\.customer_id = o\.id\s+AND ct\.assigned_employee_id = \$4::int/);
    assert.equal(rso.profile.summary.shared_mobile_records, 2);
    /* Before the workflow migration the assigned-task arm is dropped and the count retried once. */
    const noTasks = await sharedCall(RSO_09, { tasksMissing: true });
    assert.equal(noTasks.shared.length, 2, 'one retry without the assigned-task arm');
    assert.deepEqual(noTasks.shared[1].params, [501, [7], 9]);
    assert.doesNotMatch(noTasks.shared[1].sql, /crm\.customer_tasks/);
    assert.equal(noTasks.profile.sections.shared_mobile, 'ok');
    assert.equal(noTasks.profile.summary.shared_mobile_records, 2);
    resetLinkOverrideCache();
});

/* Review fix (U069, owner decision 14-Sep: Customer 360 is role-scoped):
   'Log a call' and 'Reschedule' open the action task in Customer Follow-ups,
   so it is chosen inside the viewer's follow-up scope (the rule of
   customerWorkflow.service.js scope()), never a celebration call. */
test('profile action task: chosen inside the viewer follow-up scope; counts stay whole-customer', async () => {
    assert.deepEqual(followUpTaskScope(owner), { sql: 'TRUE', params: [] });
    assert.deepEqual(followUpTaskScope(ADMIN), { sql: 'TRUE', params: [] });
    assert.deepEqual(followUpTaskScope(BRANCH_MANAGER), { sql: 'c.branch_id = ANY($2::int[])', params: [[7]] });
    assert.deepEqual(followUpTaskScope({ role: 'floor_manager', branch_ids: [8, 8, 0, 'x'] }), { sql: 'c.branch_id = ANY($2::int[])', params: [[8]] });
    assert.deepEqual(followUpTaskScope(RSO_09), {
        sql: 'c.branch_id = ANY($2::int[]) AND (o.assigned_employee_id = $3::int OR (o.assigned_employee_id IS NULL AND c.rso_emp_code = $4::int))',
        params: [[7], 31, 9],
    }, 'an RSO: tasks assigned to them, or unassigned on customers they own ("09" is RSO number 9)');
    assert.deepEqual(followUpTaskScope({ ...RSO_09, emp_code: 'RSO' }), {
        sql: 'c.branch_id = ANY($2::int[]) AND (o.assigned_employee_id = $3::int)', params: [[7], 31],
    }, 'an emp code without digits owns nobody: assigned tasks only');
    assert.deepEqual(followUpTaskScope({ role: 'user', emp_code: 'RSO', branch_ids: [7] }), { sql: 'FALSE', params: [] });

    const respondAs = async (user, taskRow) => {
        const calls = [];
        resetLinkOverrideCache();
        const profile = await withQueries(profileResponder({ calls, taskRow }), () => customerProfile({ user, uniqueCustomerId: '7/0012' }));
        return { profile, task: calls.find(({ sql }) => /open_tasks AS/.test(sql)) };
    };
    const rso = await respondAs(RSO_09);
    assert.deepEqual(rso.task.params, [501, [7], 31, 9]);
    assert.match(rso.task.sql, /FROM open_tasks o JOIN crm\.customers c ON c\.id = \$1\s+WHERE c\.branch_id = ANY\(\$2::int\[\]\) AND \(o\.assigned_employee_id = \$3::int OR \(o\.assigned_employee_id IS NULL AND c\.rso_emp_code = \$4::int\)\)/);
    assert.match(rso.task.sql, /\(\(SELECT COUNT\(\*\) FROM open_tasks\) - \(SELECT COUNT\(\*\) FROM in_scope\)\)::int\s+AS open_tasks_outside_scope/);
    const manager = await respondAs(BRANCH_MANAGER);
    assert.deepEqual(manager.task.params, [501, [7]]);

    /* The earliest open task belongs to another employee and the RSO has none
       of their own: no action task, and the page is told why. The counts
       still cover every open task of the customer. */
    const elsewhere = await respondAs(RSO_09, {
        ...PROFILE_TASK_ROW, open_tasks: 1, overdue_tasks: 1, next_task_due_at: null, next_task_id: null, next_task_reason: null,
        next_task_assignee_name: null, open_tasks_outside_scope: 1, action_task_id: null, action_task_due_at: null, action_task_reason: null,
        action_task_workflow: null, action_task_state: null, action_task_assignee_name: null, action_task_overdue: null,
    });
    assert.equal(elsewhere.profile.summary.follow_up.action_task, null);
    assert.equal(elsewhere.profile.summary.follow_up.open_tasks_outside_scope, 1);
    assert.equal(elsewhere.profile.summary.follow_up.open_tasks, 1);
    assert.equal(elsewhere.profile.summary.follow_up.overdue_tasks, 1);
    resetLinkOverrideCache();
});

test('profile selected period: both dates, calendar-valid, ordered and not in the future; validated before any query', async () => {
    const today = todayIST();
    await withQueries(() => { throw new Error('Invalid period reached the database'); }, async () => {
        for (const [from, to] of [['2026-04-01', undefined], [undefined, '2026-04-30'], ['2025-02-30', '2025-03-01'],
            ['2026-09-10', '2026-09-01'], [today, daysAfter(today, 1)], ['2026/04/01', '2026-04-30']]) {
            await assert.rejects(customerProfile({ user: owner, uniqueCustomerId: '7/0012', from, to }), { status: 400 }, `${from}..${to}`);
        }
    });
    const calls = [];
    const profile = await withQueries(profileResponder({ calls }), () => customerProfile({ user: owner, uniqueCustomerId: '7/0012', from: '2026-04-01', to: today }));
    assert.equal(calls.length, 17, 'the 15 profile parts, the identity member count and the selected period');
    const periodCall = calls.find(({ sql }) => /q\.purchase_date BETWEEN/.test(sql));
    /* Owner decision, batch 12: the selected period covers the linked
       identity too, so it binds the linked key set. */
    assert.deepEqual(periodCall.params, [['7/0012', '8/0044'], '2026-04-01', today]);
    assert.match(periodCall.sql, /p\.invoice_date<=\$3::date/, 'documents after the period end cannot link a bill yet (MIS as-of rule)');
    assert.match(periodCall.sql, /q\.purchase_date BETWEEN \$2::date AND \$3::date/);
    assert.deepEqual(profile.summary.period, {
        status: 'ok', from: '2026-04-01', to: today, basis: 'observed_qualifying_mis_definition', as_of: today,
        eligible_bill_count: 1, eligible_gross: '100.00', eligible_returns: '0.00', eligible_net: '100.00',
    });
    assert.equal(profile.sections.period, 'ok');
});

test('field ownership marks a date crm_override only while a correction is stored', () => {
    assert.equal(profileFieldOwnership({ birthday_corrected: true, anniversary_corrected: false }).birthday, 'crm_override');
    assert.equal(profileFieldOwnership({ birthday_corrected: false, anniversary_corrected: true }).birthday, 'source');
    assert.equal(profileFieldOwnership({ birthday_corrected: false, anniversary_corrected: true }).anniversary, 'crm_override');
    const ownership = profileFieldOwnership({});
    for (const field of ['customer_name', 'customer_id', 'mobile', 'email', 'showroom', 'rso_name', 'created_date', 'bills', 'payments', 'kitty_accounts']) {
        assert.equal(ownership[field], 'source', field);
    }
    assert.equal(ownership.follow_up_assignee, 'crm');
});

test('inactivity buckets: calendar months with boundaries to the older bucket; never purchased only with a known, complete history', () => {
    const asOf = '2026-05-31';
    const bucket = (input) => classifyInactivity({ asOf, ...input }).inactivity_bucket;
    assert.equal(bucket({ lastQualifyingPurchase: '2026-02-28' }), 'months_3_6');
    assert.equal(bucket({ lastQualifyingPurchase: '2026-03-01' }), 'within_3');
    assert.equal(bucket({ lastQualifyingPurchase: '2025-05-31' }), 'months_12_plus');
    assert.equal(bucket({ lastQualifyingPurchase: '2025-06-01' }), 'months_6_12');
    assert.equal(bucket({ customerCreatedDate: '2025-01-01', historyStart: '2022-04-01', coverageComplete: true }), 'never_purchased');
    assert.equal(bucket({ customerCreatedDate: '2021-06-01', historyStart: '2022-04-01', coverageComplete: true }), 'history_unknown');
    assert.equal(bucket({ customerCreatedDate: '2025-01-01', historyStart: '2022-04-01', coverageComplete: false }), 'history_unknown', 'a pending heal cell');
    assert.equal(bucket({ customerCreatedDate: '2025-01-01', historyStart: null, coverageComplete: true }), 'history_unknown');
    assert.equal(bucket({ customerCreatedDate: null, historyStart: '2022-04-01', coverageComplete: true }), 'history_unknown');
    assert.equal(bucket({ lastQualifyingPurchase: '2026-06-01' }), 'history_unknown', 'a purchase after the as-of date');
    // Kitty payments, calls and profile edits are not inputs: only the last qualifying purchase moves the bucket.
    assert.deepEqual(
        classifyInactivity({ asOf, lastQualifyingPurchase: '2026-02-28', lastKittyPayment: '2026-05-30', lastCallAt: '2026-05-30T10:00:00Z' }),
        classifyInactivity({ asOf, lastQualifyingPurchase: '2026-02-28' }),
    );
    const detail = classifyInactivity({ asOf, customerCreatedDate: '2025-01-01', historyStart: '2022-04-01', coverageComplete: false });
    assert.deepEqual(detail.inactivity_thresholds, { months_3: '2026-02-28', months_6: '2025-11-30', months_12: '2025-05-31' });
    assert.equal(detail.inactivity_reason, 'coverage_incomplete');
    assert.equal(detail.inactivity_as_of, asOf);
    assert.equal(detail.coverage_complete, false);
    assert.ok(INACTIVITY_BUCKETS.includes(detail.inactivity_bucket));
    assert.throws(() => classifyInactivity({ asOf: '2026-02-30' }), { status: 400 });
    assert.throws(() => classifyInactivity({ asOf, lastQualifyingPurchase: '31-05-2026' }));

    // The same calendar rules as the Customer MIS recency, over every day of two years.
    for (let day = 0; day < 731; day += 1) {
        const date = daysAfter('2024-06-01', day);
        for (const months of [3, 6, 12]) assert.equal(calendarMonthsBefore(date, months), monthsBefore(date, months), `${date} - ${months}`);
        assert.equal(bucket({ lastQualifyingPurchase: date > asOf ? asOf : date }), observedRecency(date > asOf ? asOf : date, asOf), date);
    }

    assert.deepEqual(salesHistoryStartConfig({}), { configured: null, state: 'not_configured' });
    assert.deepEqual(salesHistoryStartConfig({ SALES_HISTORY_START: ' 2022-04-01 ' }), { configured: '2022-04-01', state: 'configured' });
    assert.deepEqual(salesHistoryStartConfig({ SALES_HISTORY_START: '2022-02-30' }), { configured: null, state: 'invalid' });
    assert.equal(effectiveHistoryStart({ activeSince: '2023-01-10', configured: '2022-04-01' }), '2023-01-10');
    assert.equal(effectiveHistoryStart({ activeSince: '2021-01-10', configured: '2022-04-01' }), '2022-04-01');
    assert.equal(effectiveHistoryStart({ activeSince: null, configured: '2022-04-01' }), null, 'a showroom with no active_since has no known history start');
    assert.equal(effectiveHistoryStart({ activeSince: '2021-01-10', configured: null }), null);
});

/* OB-23 rollup fallback: the one-record set must be able to name the record's
   own (showroom, code) pair. The Calling workspace projects a NARROW customer
   row, and it left branch_id out - so when the linked-identity read failed the
   fallback built branch_ids: [NaN], a value PostgreSQL refuses inside an
   int[]. Nothing read it today, which is exactly why it had to be caught
   before something did. */
test('OB-23: the one-record rollup names its own showroom, and the calling workspace projects the branch id it needs', async () => {
    const one = rollupSetOf({ unique_customer_id: '7/0012', branch_id: 7, customer_id: '0012' }, null);
    assert.deepEqual(one, {
        keys: ['7/0012'], branch_ids: [7], codes: ['0012'], basis: ONE_RECORD_BASIS,
        records_in_scope: 1, records_outside_scope: null,
    });
    assert.ok(one.branch_ids.every(Number.isSafeInteger), 'the fallback pair set is a real showroom id');
    /* The trap itself, stated: a row WITHOUT branch_id can only produce NaN.
       That is why every caller projects it - the assertion below is the guard
       on the one caller whose projection is deliberately narrow. */
    assert.ok(Number.isNaN(rollupSetOf({ unique_customer_id: '7/0012', customer_id: '0012' }, null).branch_ids[0]));

    const statements = [];
    await withQueries(async (sql) => {
        statements.push(sql);
        return { rows: [] };
    }, async () => {
        assert.equal(await callingContext({ user: owner, uniqueCustomerId: '7/0012' }), null);
    });
    assert.equal(statements.length, 1, 'an unknown customer runs the identity query only');
    assert.match(statements[0], /FROM crm\.v_customers c/);
    assert.match(statements[0], /c\.branch_id/, 'the calling identity projects the showroom id its fallback rollup needs');
    assert.match(statements[0], /c\.customer_id/, 'and the customer code that completes the pair');
    assert.doesNotMatch(statements[0], /c\.\*/, 'still a narrow projection, not the whole customer row');
});

test('invalid record sections, showrooms and sort expressions are rejected without a database query', async () => {
    await withQueries(() => { throw new Error('Invalid input reached database'); }, async () => {
        await assert.rejects(directory({ user: owner, sort: 'name;DROP TABLE' }), { status: 400 });
        await assert.rejects(directory({ user: owner, branchId: '-3' }), { status: 400 });
        await assert.rejects(relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'raw_row' }), { status: 400 });
        await assert.rejects(relatedRecords({ user: owner, uniqueCustomerId: '7/0012', section: 'toString' }), { status: 400 });
        await assert.rejects(relatedRecords({ user: owner, uniqueCustomerId: ['7/0012'], section: 'kitty' }), { status: 400 });
        await assert.rejects(schemeList({ user: owner, cycleMonth: currentCycleMonth(), customerId: '0012' }), { status: 400 });
    });
});

/* ─── W8-04 on real rows: a disposable loopback PostgreSQL database ───────
   Guard: CUSTOMER_ACCESS_TEST_URL names a newly created EMPTY loopback
   database matching sunaar_c360access_test_*; without it this test skips.
   The production DDL is applied as is (core.v_active_branches has no
   is_active filter). Two showrooms, two RSOs (emp codes '09' and '10'), one
   open task assigned to RSO 9 for a customer RSO 10 owns, one completed task
   that grants nothing, and one scheme-calling task. Nothing here touches any
   other database; this block runs last so every declaration above exists. */
const accessDb = await requireDisposableUrl('CUSTOMER_ACCESS_TEST_URL', /^sunaar_c360access_test_[a-z0-9_]+$/);
const ACCESS_SEED_SQL = `
    INSERT INTO core.branches (id, code, name, is_active) VALUES
        (7, 'CHK', 'Synthetic showroom seven', TRUE),
        (8, 'DLK', 'Synthetic showroom eight', TRUE);
    INSERT INTO hr.employees (id, emp_code, full_name) VALUES (31, '09', 'Synthetic RSO nine'), (32, '10', 'Synthetic RSO ten');
    INSERT INTO crm.customers (branch_id, cust_id, name, mobile, email, rso_name, rso_emp_code, created_date) VALUES
        (7, '0012', 'Asha Access', '9000000012', 'asha.access@example.invalid', 'Synthetic RSO-09', 9, '2024-04-02'),
        (7, '0013', 'Bina Access', '9000000013', NULL, 'Synthetic RSO-10', 10, '2024-04-03'),
        (7, '0014', 'Charu Access', '+91 90000 00014', 'charu.access@example.invalid', 'Synthetic RSO-10', 10, '2024-04-04'),
        (7, '0015', 'Devi Access', '9000000015', NULL, 'Synthetic RSO-10', 10, '2024-04-05'),
        (8, '0012', 'Delhi Access', '9000000812', NULL, 'Synthetic RSO-09', 9, '2024-04-06');
    INSERT INTO sales.transactions (sale_date, code, invno, tagid, qty, finalsalepricewithtax, _branch_id, _main_category, rsoname) VALUES
        ('2025-05-10', 'CHK', '5001', 'T-1', 1, 10000, 7, 'gold-plain', 'Synthetic RSO-09'),
        ('2025-06-10', 'CHK', '5002', 'T-2', 1, 4000, 7, 'gold-plain', 'Synthetic RSO-10'),
        ('2025-07-10', 'DLK', '5003', 'T-3', 1, 2500, 8, 'gold-plain', 'Synthetic RSO-09');
    INSERT INTO payments.collections (invoice_date, code, invoice_no, doc_id, customer_id, cut_name, rso_name, invoice_amt, cash, _branch_id) VALUES
        ('2025-05-10', 'CHK', '5001', 'D-1', '0012', 'Asha Access', 'Synthetic RSO-09', 10000, 10000, 7),
        ('2025-06-10', 'CHK', '5002', 'D-2', '0014', 'Charu Access', 'Synthetic RSO-10', 4000, 4000, 7),
        ('2025-07-10', 'DLK', '5003', 'D-3', '0012', 'Delhi Access', 'Synthetic RSO-09', 2500, 2500, 8);
    INSERT INTO crm.customer_tasks (customer_id, reason, assigned_employee_id, task_state, due_at)
        SELECT id, 'Synthetic assigned follow-up', 31, 'assigned', NOW() + INTERVAL '1 day' FROM crm.customers WHERE unique_customer_id = '7/0014';
    INSERT INTO crm.customer_tasks (customer_id, reason, assigned_employee_id, task_state, due_at, completed_at)
        SELECT id, 'Synthetic completed follow-up', 31, 'completed', NOW() - INTERVAL '1 day', NOW() FROM crm.customers WHERE unique_customer_id = '7/0015';
    INSERT INTO crm.customer_tasks (customer_id, reason, assigned_employee_id, task_state, due_at)
        SELECT id, 'Synthetic unassigned follow-up', NULL, 'open', NOW() + INTERVAL '2 days' FROM crm.customers WHERE unique_customer_id = '7/0012';
    INSERT INTO crm.scheme_call_tasks (cycle_month, scheme_account_key, branch_id, customer_id, customer_name, scheme_group_id, scheme_account_no, rso_name, rso_emp_code)
        VALUES (date_trunc('month',now() AT TIME ZONE 'Asia/Kolkata')::date, '7/0013/G1/00013/2025-04-01', 7, '0013', 'Bina Access', 'G1', '00013', 'Synthetic RSO-09', 9);`;

test('disposable PostgreSQL (W8-04): per-role directory totals, masked contacts, 404 before related reads and scoped follow-up links', {
    skip: accessDb.skip,
    timeout: 300000,
}, async (t) => {
    const db = accessDb.pool;
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const ddl = async (relative) => db.query(await fs.readFile(new URL(relative, import.meta.url), 'utf8'));
    try {
        await db.query(`CREATE SCHEMA core; CREATE SCHEMA hr; CREATE SCHEMA inventory; CREATE SCHEMA collections;
            CREATE TABLE core.branches (id INTEGER PRIMARY KEY, code VARCHAR(20) UNIQUE NOT NULL, name VARCHAR(120) NOT NULL,
                city TEXT, state VARCHAR(80), is_active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), sells BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE TABLE hr.employees (id INTEGER PRIMARY KEY, emp_code VARCHAR(40) UNIQUE NOT NULL, full_name VARCHAR(120) NOT NULL,
                is_active BOOLEAN NOT NULL DEFAULT TRUE, role TEXT NOT NULL DEFAULT 'user', branch_id INTEGER DEFAULT 7, branch_ids INTEGER[] DEFAULT ARRAY[7]);
            CREATE TABLE inventory.stock_snapshots (_branch_id INTEGER, snapshot_date DATE);
            CREATE TABLE collections.daily_performance (_branch_id INTEGER, collection_date DATE);`);
        for (const file of ['../db/sales-schema.sql', '../db/payments-schema.sql', '../db/payments-views.sql',
            '../db/migrations/2026_08_19_branch_roster.sql', '../db/crm-schema.sql', '../db/kitty-schema.sql',
            '../db/migrations/2026_09_13_customer_workflows.sql']) {
            await ddl(file);
        }
        await db.query(`CREATE TABLE sales.transactions_fixture PARTITION OF sales.transactions DEFAULT;
            CREATE TABLE payments.collections_fixture PARTITION OF payments.collections DEFAULT;`);
        await db.query(ACCESS_SEED_SQL);
        pool.query = db.query.bind(db);
        pool.connect = db.connect.bind(db);
        await quietly(() => refreshAnalyticsCache({ force: true }));
        const idOf = Object.fromEntries((await db.query('SELECT unique_customer_id, id::text AS id FROM crm.customers')).rows
            .map((row) => [row.unique_customer_id, row.id]));

        const rso9 = { role: 'user', emp_code: '09', branch_ids: [7], account_type: 'employee', sub: 31 };
        const rso10 = { role: 'user', emp_code: '10', branch_ids: [7], account_type: 'employee', sub: 32 };
        const manager7 = { role: 'branch_manager', branch_ids: [7] };
        const keys = async (user, input = {}) => {
            const first = await directory({ user, sort: 'name', ...input });
            return { keys: first.rows.map((row) => row.unique_customer_id).sort(), result: first };
        };

        await t.test('directory totals follow each role scope; an RSO sees own, scheme and open assigned-task customers only', async () => {
            const everyone = ['7/0012', '7/0013', '7/0014', '7/0015', '8/0012'];
            const expected = [
                [owner, everyone, 'full_business'],
                [{ role: 'admin' }, everyone, 'full_business'],
                [manager7, ['7/0012', '7/0013', '7/0014', '7/0015'], 'authorized_showrooms'],
                [{ role: 'floor_manager', branch_ids: [8] }, ['8/0012'], 'authorized_showrooms'],
                [rso9, ['7/0012', '7/0013', '7/0014'], 'own_and_assigned_customers'],
                [rso10, ['7/0013', '7/0014', '7/0015'], 'own_and_assigned_customers'],
                [{ role: 'manager', branch_ids: [] }, [], 'authorized_showrooms'],
            ];
            for (const [user, customers, scope] of expected) {
                const { keys: seen, result } = await keys(user);
                assert.deepEqual(seen, customers, JSON.stringify(user));
                assert.equal(result.total, customers.length, `${JSON.stringify(user)} total`);
                assert.equal(result.access_scope, scope);
            }
            /* The same linked-bill figure for one customer whoever may see it. */
            for (const user of [owner, manager7, rso9]) {
                const row = (await directory({ user, q: 'Asha Access' })).rows.find((entry) => entry.unique_customer_id === '7/0012');
                assert.equal(row.bill_count, 1, JSON.stringify(user));
                assert.equal(row.net_value, '10000.00', JSON.stringify(user));
            }
        });

        await t.test('inactive and previous-month scheme assignments cannot grant customer profile access', async () => {
            const currentMonth="date_trunc('month',now() AT TIME ZONE 'Asia/Kolkata')::date";
            const match="WHERE scheme_account_key='7/0013/G1/00013/2025-04-01'";
            const profile=()=>customerProfile({user:rso9,uniqueCustomerId:'7/0013'});
            try {
                await db.query(`UPDATE crm.scheme_call_tasks SET source_active=false ${match}`);
                assert.equal(await profile(),null);
                await db.query(`UPDATE crm.scheme_call_tasks SET source_active=true,cycle_month=(${currentMonth} - interval '1 month')::date ${match}`);
                assert.equal(await profile(),null);
            } finally {
                await db.query(`UPDATE crm.scheme_call_tasks SET source_active=true,cycle_month=${currentMonth} ${match}`);
            }
            assert.ok(await profile());
        });

        await t.test('masked mobiles expose at most 4 digits for an RSO; managers and admins see full values', async () => {
            const { result } = await keys(rso9);
            assert.equal(result.contact_masked, true);
            for (const row of result.rows) {
                assert.ok((String(row.mobile ?? '').match(/\d/g) || []).length <= 4, `${row.unique_customer_id} ${row.mobile}`);
                assert.ok(row.email === null || /^.\*\*\*@/.test(row.email), row.email);
            }
            assert.equal(JSON.stringify(result).includes('9000000012'), false);
            assert.equal(result.rows.find((row) => row.unique_customer_id === '7/0014').mobile, '******0014');
            const managed = (await keys(manager7)).result;
            assert.equal(managed.rows.find((row) => row.unique_customer_id === '7/0012').mobile, '9000000012');
            /* Contact search: a fragment finds nothing for the RSO, the full number finds the customer. */
            assert.equal((await directory({ user: rso9, q: '000000012' })).total, 0);
            assert.deepEqual((await directory({ user: rso9, q: '9000000012' })).rows.map((row) => row.unique_customer_id), ['7/0012']);
            assert.equal((await directory({ user: manager7, q: '000000012' })).total, 1);
            const profile = await customerProfile({ user: rso9, uniqueCustomerId: '7/0012' });
            assert.equal(profile.identity.mobile, '******0012');
            assert.equal(profile.identity.email, 'a***@example.invalid');
            assert.equal(profile.contact_masked, true);
        });

        await t.test('out of scope is a 404 before any related query; in scope the same reads succeed', async () => {
            const statements = [];
            pool.query = (sql, params) => { statements.push(sql); return db.query(sql, params); };
            try {
                assert.equal(await customerProfile({ user: manager7, uniqueCustomerId: '8/0012' }), null);
                assert.equal(statements.length, 1, 'the profile identity query only');
                for (const section of RELATED_SECTIONS) {
                    statements.length = 0;
                    await assert.rejects(relatedRecords({ user: manager7, uniqueCustomerId: '8/0012', section }), { status: 404 }, section);
                    assert.equal(statements.length, 1, section);
                }
                statements.length = 0;
                await assert.rejects(relatedRecords({ user: rso9, uniqueCustomerId: '7/0015', section: 'bills' }), { status: 404 },
                    'a completed task grants nothing');
                await assert.rejects(customerBill({ user: rso9, uniqueCustomerId: '8/0012', billId: '2025/8/5003' }), { status: 404 },
                    'the RSO own customer at another showroom is outside their showrooms');
                assert.equal(statements.length, 2);
            } finally {
                pool.query = db.query.bind(db);
            }
            const assignedBills = await relatedRecords({ user: rso9, uniqueCustomerId: '7/0014', section: 'bills' });
            assert.deepEqual(assignedBills.rows.map((row) => row.unique_bill_id), ['2025/7/5002'], 'an open assigned task opens the profile');
            assert.equal((await customerBill({ user: rso9, uniqueCustomerId: '7/0012', billId: '2025/7/5001' })).bill.invoice_no, '5001');
            assert.equal((await callingContext({ user: rso9, uniqueCustomerId: '7/0013' })).access_scope, 'own_and_assigned_customers',
                'a scheme-calling task opens the calling context');
            assert.equal(await callingContext({ user: rso9, uniqueCustomerId: '7/0015' }), null);
        });

        await t.test('follow-up rows carry Customer 360 access and mask the number on tasks not assigned to the RSO', async () => {
            assert.deepEqual(await customerProfileAccess(rso9, Object.values(idOf)), new Set([idOf['7/0012'], idOf['7/0013'], idOf['7/0014']]));
            const rows = (await listTasks({ user: rso9, state: 'all' })).rows;
            const byReason = Object.fromEntries(rows.map((row) => [row.reason, row]));
            assert.deepEqual(Object.keys(byReason).sort(), ['Synthetic assigned follow-up', 'Synthetic completed follow-up', 'Synthetic unassigned follow-up']);
            const assigned = byReason['Synthetic assigned follow-up'];
            assert.equal(assigned.customer_profile_access, true);
            assert.equal(assigned.contact_masked, false);
            assert.equal(assigned.mobile, '+91 90000 00014', 'full number on a task assigned to the RSO');
            const unassigned = byReason['Synthetic unassigned follow-up'];
            assert.equal(unassigned.customer_profile_access, true);
            assert.equal(unassigned.contact_masked, true);
            assert.equal(unassigned.mobile, '******0012');
            assert.equal(byReason['Synthetic completed follow-up'].customer_profile_access, false, 'a completed task opens no profile');
            const detail = await taskDetail({ user: rso9, taskId: assigned.id });
            assert.equal(detail.task.customer_profile_access, true);
            assert.equal(detail.task.contact_masked, false);
            assert.equal(detail.context.bill_context.linked_bills, 1);
            assert.equal(Object.hasOwn(detail.context, 'inScope'), false);
            const managerRows = (await listTasks({ user: { ...manager7, account_type: 'employee', sub: 99 }, state: 'all' })).rows;
            assert.equal(managerRows.length, 3);
            assert.ok(managerRows.every((row) => row.customer_profile_access === true && row.contact_masked === false));
        });

        /* Review fix (U069; owner decision 14-Sep, Customer 360 is role-scoped):
           'Log a call' and 'Reschedule' open the profile's action task in
           Follow-ups. Charu (7/0014, RSO 10's customer) gains three tasks due
           before RSO 9's own assigned task: a reopened celebration call
           assigned to RSO 9, a thank-you assigned to RSO 10 and an unassigned
           task. Runs last: it adds tasks the subtests above do not expect. */
        await t.test("the profile action task is the earliest task Follow-ups opens for the viewer, never a celebration call", async () => {
            await db.query(`
                INSERT INTO crm.customer_tasks (customer_id, workflow, source_event_key, source_type, source_ref, reason, assigned_employee_id, task_state, due_at)
                    SELECT id, 'occasion', 'occasion:7:0014:2026-09-10', 'occasion', '2026-09-10', 'Synthetic reopened birthday call', 31, 'open', NOW() - INTERVAL '2 days'
                      FROM crm.customers WHERE unique_customer_id = '7/0014';
                INSERT INTO crm.customer_tasks (customer_id, reason, assigned_employee_id, task_state, due_at)
                    SELECT id, 'Synthetic thank-you by RSO ten', 32, 'assigned', NOW() - INTERVAL '1 day' FROM crm.customers WHERE unique_customer_id = '7/0014';
                INSERT INTO crm.customer_tasks (customer_id, reason, assigned_employee_id, task_state, due_at)
                    SELECT id, 'Synthetic unassigned on RSO ten customer', NULL, 'open', NOW() - INTERVAL '3 hours' FROM crm.customers WHERE unique_customer_id = '7/0014';`);
            const taskIds = Object.fromEntries((await db.query(`SELECT t.reason, t.id::text AS id FROM crm.customer_tasks t
                JOIN crm.customers c ON c.id = t.customer_id WHERE c.unique_customer_id = '7/0014'`)).rows.map((row) => [row.reason, row.id]));
            const followUpOf = async (user) => (await customerProfile({ user, uniqueCustomerId: '7/0014' })).summary.follow_up;
            const manager = { ...manager7, account_type: 'employee', sub: 99 };

            /* RSO 9: their own task, not the three earlier ones. */
            const nine = await followUpOf(rso9);
            assert.equal(nine.action_task.id, taskIds['Synthetic assigned follow-up'], "RSO 9's own task is the action task");
            assert.equal(nine.action_task.overdue, false);
            assert.deepEqual([nine.open_tasks, nine.overdue_tasks, nine.open_tasks_outside_scope], [4, 3, 2],
                'the counts still cover every open task; two are not on their list');
            /* The hand-off target opens in Follow-ups; the earlier non-celebration tasks would be a 404. */
            assert.equal((await taskDetail({ user: rso9, taskId: nine.action_task.id })).task.reason, 'Synthetic assigned follow-up');
            for (const reason of ['Synthetic thank-you by RSO ten', 'Synthetic unassigned on RSO ten customer']) {
                await assert.rejects(taskDetail({ user: rso9, taskId: taskIds[reason] }), { status: 404 }, reason);
            }
            /* The next callback (earliest not yet due) carries its own assignee,
               not the latest-created open task's (the unassigned one). */
            assert.equal(nine.next_task_id, taskIds['Synthetic assigned follow-up']);
            assert.equal(nine.next_task_assignee_name, 'Synthetic RSO nine');
            assert.equal(nine.current_assignee_name, null);

            /* RSO 10: their thank-you (earlier than their unassigned task on their own customer). */
            const ten = await followUpOf(rso10);
            assert.equal(ten.action_task.id, taskIds['Synthetic thank-you by RSO ten']);
            assert.equal(ten.action_task.assignee_name, 'Synthetic RSO ten');
            assert.equal(ten.open_tasks_outside_scope, 2, "RSO 9's two tasks");

            /* A branch manager: every task is in scope, and the earlier
               celebration call is skipped (logged on the Celebrations register). */
            const managed = await followUpOf(manager);
            assert.equal(managed.action_task.id, taskIds['Synthetic thank-you by RSO ten']);
            assert.equal(managed.open_tasks_outside_scope, 0);
            assert.equal((await customerProfile({ user: owner, uniqueCustomerId: '7/0014' })).summary.follow_up.action_task.id,
                taskIds['Synthetic thank-you by RSO ten']);

            /* Each viewer's action task is in their own Follow-ups list (the
               real customerWorkflow scope). */
            for (const [user, followUp] of [[rso9, nine], [rso10, ten], [manager, managed]]) {
                const listed = (await listTasks({ user, state: 'all', customerId: '7/0014' })).rows.map((row) => String(row.id));
                assert.ok(listed.includes(String(followUp.action_task.id)), JSON.stringify(user));
                assert.equal(listed.length, 4 - followUp.open_tasks_outside_scope, `${JSON.stringify(user)}: outside-scope count matches Follow-ups`);
            }
        });

        /* U210 on real rows: summary.shared_mobile_records equals the total
           of the Possible related records section and the directory's
           shared_mobile_records for every viewer. Asha (7/0012) gains two
           records with the same last 10 digits written differently, one in
           each showroom, both owned by RSO 10; a short number is not
           comparable. Runs after every subtest above: it adds customers they
           do not expect. */
        await t.test('the profile shared-mobile count equals the related-records total and the directory figure in each viewer scope', async () => {
            await db.query(`INSERT INTO crm.customers (branch_id, cust_id, name, mobile, rso_name, rso_emp_code, created_date) VALUES
                (7, '0016', 'Esha Access', '09000000012', 'Synthetic RSO-10', 10, '2024-04-07'),
                (8, '0016', 'Farah Access', '+91-90000-00012', 'Synthetic RSO-10', 10, '2024-04-08'),
                (7, '0017', 'Gita Access', '12345', 'Synthetic RSO-09', 9, '2024-04-09')`);
            const NAMES = { '7/0012': 'Asha Access', '8/0016': 'Farah Access' };
            const sharedOf = async (user, key) => {
                const profile = await customerProfile({ user, uniqueCustomerId: key });
                const related = await relatedRecords({ user, uniqueCustomerId: key, section: 'shared_mobile' });
                const listed = (await directory({ user, q: NAMES[key] })).rows.find((row) => row.unique_customer_id === key);
                assert.equal(profile.sections.shared_mobile, 'ok', `${JSON.stringify(user)} ${key}`);
                return { count: profile.summary.shared_mobile_records, related: related.total, directory: listed?.shared_mobile_records };
            };
            for (const [user, expected] of [[owner, 2], [{ role: 'admin' }, 2], [manager7, 1], [{ role: 'floor_manager', branch_ids: [8] }, null], [rso9, 0]]) {
                if (expected === null) {
                    assert.equal(await customerProfile({ user, uniqueCustomerId: '7/0012' }), null, 'outside the viewer scope: no profile at all');
                    continue;
                }
                const shared = await sharedOf(user, '7/0012');
                assert.deepEqual(shared, { count: expected, related: expected, directory: expected },
                    `${JSON.stringify(user)}: the header count, the section total and the directory agree`);
            }
            /* From the other side: Farah's number matches Asha and Esha. */
            assert.deepEqual(await sharedOf(owner, '8/0016'), { count: 2, related: 2, directory: 2 });
            /* Fewer than 10 digits: not comparable, so null (never 0), while the list is simply empty. */
            const short = await customerProfile({ user: owner, uniqueCustomerId: '7/0017' });
            assert.equal(short.sections.shared_mobile, 'ok');
            assert.equal(short.summary.shared_mobile_records, null);
            assert.equal((await relatedRecords({ user: owner, uniqueCustomerId: '7/0017', section: 'shared_mobile' })).total, 0);
            /* A comparable mobile nobody else shares is a real 0. */
            assert.equal((await customerProfile({ user: owner, uniqueCustomerId: '7/0013' })).summary.shared_mobile_records, 0);
        });
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
        await accessDb.close();
    }
});
