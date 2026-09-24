/* W9-02: contact opt-outs, restrictions and role-based masking
   (findings C360-13, CRM-17, SEC-20; owner decisions OQ-04, OQ-05, OQ-06 and
   OQ-17 in docs/implementation/OWNER_DECISIONS_2026-09-14.md).

   The first part needs no database: the masking policy table, the
   do-not-contact rules on both call paths (pool stubs), masking in every list
   the package owns, the sync's protected columns, the schema contract and the
   roster SQL contracts.

   The second part runs against a newly created EMPTY loopback database named
   sunaar_contact_privacy_test_* (CONTACT_PRIVACY_TEST_URL). It applies the
   real crm-schema.sql (twice) and the approved workflow migrations, then
   proves the acceptance end to end: an opted-out customer gets 409 on
   recordCall and on scheme appendCall with no row inserted, clearing needs a
   branch manager of that showroom, every change is audited, the CRM sync
   leaves the restriction unchanged, and an RSO sees a masked mobile when the
   policy says so. The shared guard never creates, reuses or drops a database. */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { invalidateRoster } from '../src/services/branchRoster.service.js';
import * as privacy from '../src/services/contactPrivacy.service.js';
import * as crmCustomer from '../src/services/crmCustomer.service.js';
import {
    createTask, listTasks, recordCall, taskDetail, updateTask, workQueue,
} from '../src/services/customerWorkflow.service.js';
import {
    appendCall, CALL_STATUSES, CONTACT_CALL_STATUSES, currentCycleMonth, list as schemeList,
} from '../src/services/schemeCalling.service.js';
import { customerProfile, nonConversionList } from '../src/services/crmInsights.service.js';
import { createReferral, list as referenceList, overview as referenceOverview } from '../src/services/customerReference.service.js';
import { SYNC_PROTECTED_COLUMNS, storeReportRows } from '../src/services/crmStorage.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const schemaUrl = new URL('../db/crm-schema.sql', import.meta.url);
const workflowMigrationUrl = new URL('../db/migrations/2026_09_13_customer_workflows.sql', import.meta.url);
const schemeMigrationUrl = new URL('../db/migrations/2026_09_15_scheme_call_idempotency.sql', import.meta.url);
const storageUrl = new URL('../src/services/crmStorage.service.js', import.meta.url);

const disposable = await requireDisposableUrl('CONTACT_PRIVACY_TEST_URL', /^sunaar_contact_privacy_test_[a-z0-9_]+$/);
after(() => disposable.close());

const ADMIN = { role: 'super_admin', account_type: 'admin', sub: 1, full_name: 'Synthetic owner' };
const AGENT = { role: 'user', account_type: 'employee', sub: 8, emp_code: '123', branch_ids: [7], full_name: 'Synthetic agent' };
const MANAGER_7 = { role: 'branch_manager', account_type: 'employee', sub: 20, branch_ids: [7], full_name: 'Showroom 7 manager' };
const MANAGER_8 = { role: 'branch_manager', account_type: 'employee', sub: 21, branch_ids: [8], full_name: 'Showroom 8 manager' };
const FLOOR_7 = { role: 'floor_manager', account_type: 'employee', sub: 22, branch_ids: [7], full_name: 'Floor manager' };
const requestKey = (label, n = 1) => `${label}-${String(n).padStart(12, '0')}`.replace(/[^A-Za-z0-9_-]/g, '-');
const quietly = async (work) => {
    const original = { warn: console.warn, error: console.error, log: console.log };
    console.warn = () => {}; console.error = () => {}; console.log = () => {};
    try { return await work(); } finally { Object.assign(console, original); }
};
const withQueries = async (responder, work) => {
    invalidateRoster();
    const original = pool.query;
    const calls = [];
    pool.query = async (sql, params = []) => { calls.push({ sql, params }); return responder(sql, params); };
    try { return await work(calls); } finally { pool.query = original; invalidateRoster(); }
};

/* â•â•â• Part 1: no database â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â• */

test('masking policy table: managers see full values, an RSO only on their own assigned calls, any other role never', () => {
    const cases = [
        [ADMIN, 'display', false], [{ role: 'admin' }, 'export', false], [MANAGER_7, 'display', false],
        [{ role: 'manager' }, 'export', false], [FLOOR_7, 'display', false],
        [AGENT, 'display', true], [AGENT, 'export', true], [AGENT, 'assigned_call', false],
        [{ role: 'inventory' }, 'assigned_call', true], [{ role: 'vendor' }, 'display', true], [undefined, 'display', true],
        [{ role: 'constructor' }, 'display', true],
    ];
    for (const [user, purpose, masked] of cases) {
        assert.equal(privacy.contactMaskedFor(user, { purpose }), masked, `${user?.role} ${purpose}`);
        assert.equal(privacy.maskContact('9876543210', user, { purpose }), masked ? '******3210' : '9876543210', `${user?.role} ${purpose}`);
        assert.equal(privacy.maskContact('asha@example.invalid', user, { purpose, kind: 'email' }), masked ? 'a***@example.invalid' : 'asha@example.invalid');
    }
    assert.equal(privacy.maskContact(null, AGENT), null, 'missing stays missing, never a placeholder');
    assert.equal(privacy.maskContact(undefined, ADMIN), null);
    assert.throws(() => privacy.contactMaskedFor(AGENT, { purpose: 'gossip' }), /Unknown contact purpose/);
    assert.throws(() => privacy.maskContact('1', AGENT, { kind: 'fax' }), /Unknown contact kind/);
    assert.equal(privacy.exactMobileSearch('98765 43210'), '9876543210');
    assert.equal(privacy.exactMobileSearch('+91 98765 43210'), '9876543210');
    assert.equal(privacy.exactMobileSearch('98765'), null, 'a fragment never searches a masked contact');
});

test('the helpers moved from crmCustomer (W8-04) behave identically until crmCustomer re-exports them', () => {
    assert.deepEqual([...privacy.CONTACT_FULL_VALUE_ROLES], [...crmCustomer.CONTACT_FULL_VALUE_ROLES]);
    assert.equal(privacy.MASKED_MOBILE_PREFIX, crmCustomer.MASKED_MOBILE_PREFIX);
    for (const value of ['9876543214', '+91-98765-43214', '12345', 'not recorded', '', '  ', null, undefined, 42]) {
        assert.equal(privacy.maskMobile(value), crmCustomer.maskMobile(value), JSON.stringify(value));
    }
    for (const value of ['asha.synthetic@example.invalid', 'broken', 'trailing@', '@lead', null, '']) {
        assert.equal(privacy.maskEmail(value), crmCustomer.maskEmail(value), JSON.stringify(value));
    }
    for (const role of ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user', 'inventory', 'vendor', '']) {
        assert.equal(privacy.contactMasked({ role }), crmCustomer.contactMasked({ role }), role);
    }
    const row = { mobile: '9876543214', email: 'a@b.c', name: 'x' };
    assert.deepEqual(privacy.maskContactFields(row, true), crmCustomer.maskContactFields(row, true));
    assert.equal(privacy.maskContactFields(row, false), row, 'unmasked rows are returned as read');
});

test('do-not-contact state normalises to one API shape; missing columns read as not configured', () => {
    assert.deepEqual(privacy.contactRestrictionOf(null), {
        restriction: 'unknown', restricted: false, reason: null, source: null, updated_at: null, updated_by_name: null, storage: 'configured',
    });
    assert.deepEqual(privacy.contactRestrictionOf({ restriction: 'do_not_contact', reason: 'Asked to stop', source: 'call_disposition',
        updated_at: '2026-09-19T10:00:00+05:30', updated_by_name: 'Synthetic agent' }), {
        restriction: 'do_not_contact', restricted: true, reason: 'Asked to stop', source: 'call_disposition',
        updated_at: '2026-09-19T10:00:00+05:30', updated_by_name: 'Synthetic agent', storage: 'configured',
    });
    assert.equal(privacy.contactRestrictionOf({ restriction: 'do_not_call', reason: 'x' }).restricted, true);
    assert.equal(privacy.contactRestrictionOf({ restriction: 'allowed', reason: 'Cleared' }).restricted, false);
    assert.equal(privacy.contactRestrictionOf({ restriction: 'nonsense' }).restriction, 'unknown');
    assert.equal(privacy.contactRestrictionOf({ restriction: 'do_not_contact' }, { configured: false }).storage, 'not_configured');
    assert.equal(privacy.contactRestrictionOf({ restriction: 'do_not_contact' }, { configured: false }).restricted, false);
    assert.equal(privacy.contactRestrictedSql('c'), "COALESCE(c.contact_restriction IN ('do_not_call','do_not_contact'), FALSE)");
    assert.equal(privacy.contactRestrictedSql('c', false), 'FALSE');
    assert.equal(privacy.contactRestrictionJsonSql('cu', false), 'NULL::jsonb');
    assert.throws(() => privacy.contactRestrictedSql('c; DROP'), /identifier/);
    assert.deepEqual([...privacy.CONTACT_RESTRICTION_CLEAR_ROLES], ['super_admin', 'admin', 'branch_manager']);
    for (const role of ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user']) {
        assert.equal(privacy.canSetContactRestriction({ role }), true, `${role} may set (OQ-06: any staff member)`);
    }
    for (const role of ['manager', 'floor_manager', 'user', 'inventory']) assert.equal(privacy.canClearContactRestriction({ role }), false, role);
});

test('a read that finds the contact columns missing is repeated without them, then rechecked after a minute', async () => {
    privacy.resetContactColumnCache();
    const missing = Object.assign(new Error('column c.contact_restriction does not exist'), { code: '42703' });
    const seen = [];
    try {
        await quietly(async () => {
            assert.equal(await privacy.withContactColumns(async (present) => { seen.push(present); if (present) throw missing; return 'ok'; }, { now: () => 1_000 }), 'ok');
            await privacy.withContactColumns(async (present) => { seen.push(present); }, { now: () => 30_000 });
            await privacy.withContactColumns(async (present) => { seen.push(present); }, { now: () => 62_000 });
        });
        assert.deepEqual(seen, [true, false, false, true]);
        privacy.resetContactColumnCache();
        const other = Object.assign(new Error('column c.other does not exist'), { code: '42703' });
        await assert.rejects(privacy.withContactColumns(async () => { throw other; }), /c\.other/);
        privacy.resetContactColumnCache();

        /* The follow-up queue on such a database: rows load, labelled not configured. */
        const page = [{ id: '1', customer_id: '50', task_state: 'assigned', assigned_employee_id: 8, mobile: '9876543210' }];
        await quietly(() => withQueries((sql) => {
            if (/\bc\.contact_restriction\b/.test(sql)) throw missing;
            if (/COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 1 }] };
            if (/SELECT t\.\*/.test(sql)) return { rows: page };
            return { rows: [] };
        }, async (calls) => {
            const result = await listTasks({ user: ADMIN, state: 'all' });
            assert.equal(result.contact_restriction_storage, 'not_configured');
            assert.equal(result.rows[0].contact_restriction.storage, 'not_configured');
            assert.equal(result.rows[0].contact_restriction.restricted, false);
            assert.match(calls.filter(({ sql }) => /SELECT t\.\*/.test(sql)).at(-1).sql, /NULL::jsonb AS contact_restriction/,
                'the retry reads no restriction column');
        }));
    } finally {
        privacy.resetContactColumnCache();
    }
});

/* A follow-up database stub: one task (id 1) of customer 50 in showroom 7,
   whose do-not-contact state lives in `state.restriction`. */
const workflowStub = ({ restriction = 'unknown', assigned = 8 } = {}) => {
    const state = { statements: [], calls: [], events: [], customerUpdates: [], restriction, version: 1, releases: 0 };
    const contactJson = () => ({ restriction: state.restriction, reason: state.restriction === 'unknown' ? null : 'Synthetic reason',
        source: state.restriction === 'unknown' ? null : 'call_disposition', updated_at: null, updated_by_name: null });
    const task = () => ({ id: '1', customer_id: '50', unique_customer_id: '7/0012', customer_code: '0012', customer_name: 'Synthetic customer',
        branch_id: 7, assigned_employee_id: assigned, workflow: 'manual_follow_up', task_state: 'assigned', version: state.version,
        due_at: '2099-01-01T04:30:00.000Z', claimed_by_type: null, claimed_by_id: null, claimed_by_name: null, claimed_at: null,
        claim_active: false, mobile: '9876543210', contact_restriction: contactJson() });
    const handle = async (sql, params = []) => {
        state.statements.push({ sql, params });
        if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)) return { rows: [] };
        if (/pg_advisory_xact_lock/.test(sql)) return { rows: [] };
        if (/SELECT request_fingerprint, result/.test(sql)) {
            return { rows: state.events.filter((event) => event.key === params[0]).map((event) => ({ request_fingerprint: event.hash, result: event.result })) };
        }
        if (/SELECT t\.\*/.test(sql)) return { rows: [task()] };
        if (/FROM crm\.customers WHERE id=\$1 FOR UPDATE/.test(sql)) {
            return { rows: [{ id: '50', branch_id: 7, contact_restriction: state.restriction, contact_restriction_reason: contactJson().reason,
                contact_restriction_source: contactJson().source, contact_restriction_updated_at: null, contact_restriction_updated_by_name: null }] };
        }
        if (/UPDATE crm\.customers/.test(sql)) {
            state.customerUpdates.push(params);
            state.restriction = params[1];
            return { rows: [{ id: '50', branch_id: 7, contact_restriction: params[1], contact_restriction_reason: params[2],
                contact_restriction_source: params[3], contact_restriction_updated_at: new Date('2026-09-19T05:00:00Z'),
                contact_restriction_updated_by_name: params[6] }] };
        }
        if (/INSERT INTO crm\.customer_calls/.test(sql)) { state.calls.push(params); return { rows: [{ id: String(state.calls.length) }] }; }
        if (/UPDATE crm\.customer_tasks/.test(sql)) { state.version += 1; return { rows: [{ ...task(), task_state: params[1] }] }; }
        if (/INSERT INTO crm\.customer_activity_events/.test(sql)) {
            state.events.push({ key: params[10], hash: params[11], result: JSON.parse(params[12]), type: params[3],
                reason: params[7], before: params[8] ? JSON.parse(params[8]) : null, after: JSON.parse(params[9]), callId: params[2] });
            return { rows: [] };
        }
        throw new Error(`Unexpected follow-up query: ${sql}`);
    };
    return { state, handle };
};
const withWorkflowStub = async (options, work) => {
    const { state, handle } = workflowStub(options);
    const original = { query: pool.query, connect: pool.connect };
    pool.connect = async () => ({ query: handle, release: () => { state.releases += 1; } });
    pool.query = (sql, params) => handle(sql, params);
    try { return await work(state); } finally { Object.assign(pool, original); }
};
const writes = (state) => state.statements.filter(({ sql }) => /^\s*(INSERT|UPDATE)\b/.test(sql));

test('recordCall: an outbound call to a do-not-contact customer is 409 with nothing written; an inbound call is logged', async () => {
    for (const restriction of ['do_not_contact', 'do_not_call']) {
        await withWorkflowStub({ restriction }, async (state) => {
            await assert.rejects(recordCall({ user: AGENT, taskId: 1, version: 1, outcome: 'interested', requestKey: requestKey(`outbound-${restriction}`) }),
                (error) => error.status === 409 && error.errorCode === 'contact_restricted' && error.details.contact_restriction === restriction);
            assert.deepEqual(writes(state), [], 'no call, task or audit row');
            assert.ok(state.statements.some(({ sql }) => sql === 'ROLLBACK'));
            await recordCall({ user: AGENT, taskId: 1, version: 1, outcome: 'interested', direction: 'inbound', remark: 'Customer rang in',
                requestKey: requestKey(`inbound-${restriction}`) });
            assert.equal(state.calls.length, 1);
            assert.equal(state.calls[0][2], 'inbound');
            assert.deepEqual(state.events.map((event) => event.type), ['manual_call_logged']);
        });
    }
    /* Allowed (cleared) and unknown customers are called as before, and a
       call that records no opt-out never locks the customer row. */
    for (const restriction of ['unknown', 'allowed']) {
        await withWorkflowStub({ restriction }, async (state) => {
            await recordCall({ user: AGENT, taskId: 1, version: 1, outcome: 'no_answer', requestKey: requestKey(`call-${restriction}`) });
            assert.equal(state.calls.length, 1);
            assert.equal(state.statements.some(({ sql }) => /FROM crm\.customers WHERE id=\$1 FOR UPDATE/.test(sql)), false);
        });
    }
});

test("recordCall with the answer 'do not contact' marks the customer in the same transaction and audits it on the follow-up", async () => {
    await withWorkflowStub({}, async (state) => {
        await assert.rejects(recordCall({ user: AGENT, taskId: 1, version: 1, outcome: 'interested', disposition: 'do_not_contact',
            requestKey: requestKey('dnc-no-reason') }), (error) => error.status === 400 && error.field === 'remark', 'the reason is mandatory');
        await assert.rejects(recordCall({ user: AGENT, taskId: 1, version: 1, outcome: 'interested', disposition: 'do_not_contact', remark: 'Stop calling',
            nextState: 'snoozed', dueAt: '2099-01-02T10:00:00+05:30', requestKey: requestKey('dnc-callback') }),
        (error) => error.status === 400 && error.field === 'nextState', 'no callback for a customer who opted out');
        assert.deepEqual(writes(state), []);

        const input = { user: AGENT, taskId: 1, version: 1, outcome: 'interested', disposition: 'do_not_contact',
            remark: 'Customer asked us to stop calling', nextState: 'completed', requestKey: requestKey('dnc-call') };
        await recordCall(input);
        assert.equal(state.calls.length, 1);
        /* Lock order: the customer row is locked FOR UPDATE before the call
           insert takes FOR KEY SHARE on it, so two concurrent opt-outs queue
           instead of deadlocking on the upgrade. */
        const lockAt = state.statements.findIndex(({ sql }) => /^SELECT id FROM crm\.customers WHERE id=\$1 FOR UPDATE$/.test(sql));
        const insertAt = state.statements.findIndex(({ sql }) => /INSERT INTO crm\.customer_calls/.test(sql));
        assert.ok(lockAt >= 0 && lockAt < insertAt, 'the customer is locked before the call is inserted');
        assert.deepEqual(state.statements[lockAt].params, ['50']);
        assert.deepEqual(state.customerUpdates.map((params) => params.slice(1, 5)),
            [['do_not_contact', 'Customer asked us to stop calling', 'call_disposition', 'employee']]);
        assert.equal(state.customerUpdates[0][5], 8, 'the actor id is recorded');
        assert.deepEqual(state.events.map((event) => event.type), ['manual_call_logged', 'contact_restriction_set']);
        const contact = state.events[1];
        assert.equal(contact.key, `${input.requestKey}:contact`, 'its own key; a replay of the call still finds the call row');
        assert.equal(contact.callId, '1');
        assert.equal(contact.before.restriction, 'unknown');
        assert.equal(contact.after.restriction, 'do_not_contact');
        assert.equal(contact.after.source, 'call_disposition');
        assert.equal(Object.hasOwn(contact.after, 'task_state'), false, 'the MIS never reads a contact change as a task change');

        const replayed = await recordCall(input);
        assert.equal(state.calls.length, 1, 'an identical retry replays');
        assert.equal(replayed.callId, '1');
    });
});

test('updateTask: any staff member sets do not contact with a reason; only a branch manager or above of that showroom clears it', async () => {
    await withWorkflowStub({}, async (state) => {
        await updateTask({ user: AGENT, taskId: 1, version: 1, action: 'restrict_contact', reason: 'Asked at the counter', requestKey: requestKey('set-dnc') });
        assert.equal(state.restriction, 'do_not_contact');
        assert.equal(state.customerUpdates[0][3], 'follow_up_action');
        assert.equal(state.version, 1, 'the task itself does not move');
        assert.deepEqual(state.events.map((event) => event.type), ['contact_restriction_set']);
        await assert.rejects(updateTask({ user: AGENT, taskId: 1, version: 1, action: 'restrict_contact', reason: 'Again', requestKey: requestKey('set-dnc', 2) }),
            (error) => error.status === 409 && error.errorCode === 'contact_restriction_unchanged');

        for (const user of [AGENT, FLOOR_7, { ...MANAGER_7, role: 'manager' }]) {
            await assert.rejects(updateTask({ user, taskId: 1, version: 1, action: 'clear_contact_restriction', reason: 'Wants calls',
                requestKey: requestKey(`clear-${user.role}`) }), (error) => error.status === 403 && error.errorCode === 'contact_restriction_forbidden', user.role);
        }
        await assert.rejects(updateTask({ user: MANAGER_8, taskId: 1, version: 1, action: 'clear_contact_restriction', reason: 'Wants calls',
            requestKey: requestKey('clear-other-showroom') }), { status: 403 }, 'a branch manager clears only for their own showrooms');
        await assert.rejects(updateTask({ user: MANAGER_7, taskId: 1, version: 1, action: 'clear_contact_restriction', reason: '   ',
            requestKey: requestKey('clear-no-reason') }), { status: 400 });
        assert.equal(state.customerUpdates.length, 1, 'no refused attempt changed the customer');

        await updateTask({ user: MANAGER_7, taskId: 1, version: 1, action: 'clear_contact_restriction', reason: 'Customer asked to hear about the new collection',
            requestKey: requestKey('clear-dnc') });
        assert.equal(state.restriction, 'allowed');
        assert.deepEqual(state.events.map((event) => event.type), ['contact_restriction_set', 'contact_restriction_cleared']);
        assert.equal(state.events[1].before.restriction, 'do_not_contact');
        assert.equal(state.events[1].after.restriction, 'allowed');
        await assert.rejects(updateTask({ user: ADMIN, taskId: 1, version: 1, action: 'clear_contact_restriction', reason: 'Again',
            requestKey: requestKey('clear-dnc', 2) }), (error) => error.status === 409 && error.errorCode === 'contact_restriction_unchanged');
    });
});

/* A scheme calling transaction stub: task 99 of customer 7/0012. */
const schemeStub = (restriction) => {
    const statements = [];
    const client = {
        query: async (sql, params = []) => {
            const text = String(sql).trim();
            statements.push({ sql: text, params });
            if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(text)) return { rows: [] };
            if (/pg_advisory_xact_lock/.test(text)) return { rows: [] };
            if (/FOR NO KEY UPDATE OF t/.test(text)) return { rows: [{ task_id: '99', cycle_month: currentCycleMonth(), contact_restriction: restriction }] };
            if (/e\.request_key=\$1/.test(text)) return { rows: [] };
            if (/e\.task_id=\$1/.test(text)) return { rows: [] };
            if (/INSERT INTO crm\.scheme_call_events/.test(text)) {
                return { rows: [{ event_id: '1', task_id: '99', call_status: params[1], remark: params[2], follow_up_date: null, created_at: new Date().toISOString() }] };
            }
            throw new Error(`Unexpected scheme query: ${text}`);
        },
        release: () => {},
    };
    return { statements, client };
};

test('scheme appendCall: a do-not-contact customer is 409 before the stale check, with no event inserted', async () => {
    const original = { query: pool.query, connect: pool.connect };
    try {
        pool.query = async (sql) => { throw new Error(`appendCall must use its transaction client: ${sql}`); };
        for (const restriction of ['do_not_contact', 'do_not_call']) {
            const stub = schemeStub(restriction);
            pool.connect = async () => stub.client;
            await assert.rejects(appendCall({ user: { ...AGENT, emp_code: '42' }, taskId: 99, status: 'busy', requestKey: requestKey(`scheme-${restriction}`),
                expectedLatestEventId: null }), (error) => error.status === 409 && error.errorCode === 'contact_restricted');
            const lock = stub.statements.find(({ sql }) => /FOR NO KEY UPDATE OF t/.test(sql));
            assert.match(lock.sql, /LEFT JOIN crm\.customers cu ON cu\.branch_id=t\.branch_id AND cu\.cust_id=t\.customer_id/);
            assert.match(lock.sql, /cu\.contact_restriction AS contact_restriction/);
            assert.equal(stub.statements.some(({ sql }) => /INSERT/.test(sql)), false);
            assert.equal(stub.statements.some(({ sql }) => /e\.task_id=\$1/.test(sql)), false, 'refused before the stale-call read');
            assert.equal(stub.statements.at(-1).sql, 'ROLLBACK');
        }
        for (const restriction of [null, 'unknown', 'allowed']) {
            const stub = schemeStub(restriction);
            pool.connect = async () => stub.client;
            const result = await appendCall({ user: { ...AGENT, emp_code: '42' }, taskId: 99, status: 'busy', requestKey: requestKey(`scheme-ok-${restriction}`),
                expectedLatestEventId: null });
            assert.equal(result.replayed, false);
            assert.equal(stub.statements.filter(({ sql }) => /INSERT INTO crm\.scheme_call_events/.test(sql)).length, 1);
        }
        /* Every status that records a call is refused; a payment or a reset
           records no contact, so the register can still be closed as paid for
           a customer who pays at the counter. */
        assert.deepEqual(CALL_STATUSES.filter((status) => !CONTACT_CALL_STATUSES.includes(status)).sort(), ['paid_resolved', 'pending']);
        for (const status of CONTACT_CALL_STATUSES) {
            const stub = schemeStub('do_not_contact');
            pool.connect = async () => stub.client;
            await assert.rejects(appendCall({ user: ADMIN, taskId: 99, status, followUpDate: status === 'follow_up' ? '2099-01-01' : undefined,
                requestKey: requestKey(`scheme-refused-${status}`), expectedLatestEventId: null }),
            (error) => error.status === 409 && error.errorCode === 'contact_restricted', status);
            assert.equal(stub.statements.some(({ sql }) => /INSERT/.test(sql)), false, status);
        }
        for (const status of ['paid_resolved', 'pending']) {
            const stub = schemeStub('do_not_contact');
            pool.connect = async () => stub.client;
            const result = await appendCall({ user: { ...AGENT, emp_code: '42' }, taskId: 99, status, remark: 'Paid at the counter',
                requestKey: requestKey(`scheme-no-contact-${status}`), expectedLatestEventId: null });
            assert.equal(result.event.call_status, status);
            assert.equal(stub.statements.filter(({ sql }) => /INSERT INTO crm\.scheme_call_events/.test(sql)).length, 1, status);
        }
    } finally {
        Object.assign(pool, original);
    }
});

test('follow-up queue: an RSO sees a masked mobile except on their own assigned task; a manager sees full values', async () => {
    const page = [
        { id: '1', customer_id: '50', task_state: 'assigned', assigned_employee_id: 8, mobile: '9876543210',
            contact_restriction: { restriction: 'do_not_contact', reason: 'Asked to stop', source: 'call_disposition' } },
        { id: '2', customer_id: '51', task_state: 'open', assigned_employee_id: null, mobile: '9123456789', contact_restriction: { restriction: 'unknown' } },
    ];
    const responder = (sql) => {
        if (/AS contact_restricted\b/.test(sql)) return { rows: [{ total: 1, contact_restricted: 3 }] };
        if (/COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 2 }] };
        if (/SELECT t\.\*/.test(sql)) return { rows: page };
        return { rows: [] };
    };
    await withQueries(responder, async (calls) => {
        const mine = await listTasks({ user: AGENT });
        assert.deepEqual(mine.rows.map((row) => [row.id, row.mobile, row.contact_masked]), [['1', '9876543210', false], ['2', '******6789', true]]);
        assert.equal(JSON.stringify(mine).includes('9123456789'), false, 'the raw mobile never leaves the server');
        assert.deepEqual(mine.rows.map((row) => row.contact_restriction.restricted), [true, false]);
        assert.equal(mine.rows[0].contact_restriction.reason, 'Asked to stop');
        assert.match(calls.find(({ sql }) => /SELECT t\.\*/.test(sql)).sql, /jsonb_build_object\('restriction', c\.contact_restriction/);
        const managed = await listTasks({ user: MANAGER_7 });
        assert.deepEqual(managed.rows.map((row) => row.mobile), ['9876543210', '9123456789']);
        assert.equal(managed.contact_eligibility, 'all');
        assert.equal(managed.contact_eligibility_default, true);
        assert.equal(managed.contact_restricted_skipped, null, 'nothing is skipped when every customer is listed');
        assert.equal(managed.contact_filter_supported, false, 'a caller that never names the filter cannot apply it');
        assert.equal((await listTasks({ user: MANAGER_7, contactEligibility: undefined })).contact_filter_supported, true,
            'a caller that forwards the field (even empty) can');

        /* OQ-06: the due-today and overdue call queues skip do-not-contact
           customers by default and count them in the same pass; asking for
           every customer lists them again. */
        for (const state of ['overdue', 'due_today']) {
            calls.length = 0;
            const queue = await listTasks({ user: MANAGER_7, state });
            assert.equal(queue.contact_eligibility, 'contactable', state);
            assert.equal(queue.contact_eligibility_default, true);
            assert.equal(queue.contact_restricted_skipped, 3);
            assert.equal(queue.total, 1);
            const [count, rowsQuery] = calls;
            assert.match(count.sql, /COUNT\(\*\) FILTER \(WHERE NOT COALESCE\(c\.contact_restriction IN \('do_not_call','do_not_contact'\), FALSE\)\)::int AS total/);
            assert.match(count.sql, /COUNT\(\*\) FILTER \(WHERE COALESCE\(c\.contact_restriction IN \('do_not_call','do_not_contact'\), FALSE\)\)::int AS contact_restricted/);
            assert.doesNotMatch(count.sql.slice(count.sql.indexOf('FROM crm.customer_tasks')), /contact_restriction IN/, 'the count scans every task once');
            assert.match(rowsQuery.sql, /AND NOT COALESCE\(c\.contact_restriction IN \('do_not_call','do_not_contact'\), FALSE\)/);
            calls.length = 0;
            const everyone = await listTasks({ user: MANAGER_7, state, contactEligibility: 'all' });
            assert.equal(everyone.contact_eligibility, 'all');
            assert.equal(everyone.contact_eligibility_default, false);
            assert.equal(everyone.contact_restricted_skipped, null);
            assert.equal(calls.some(({ sql }) => /contact_restriction IN/.test(sql)), false);
        }

        calls.length = 0;
        await listTasks({ user: MANAGER_7, contactEligibility: 'restricted' });
        assert.match(calls[0].sql, /COALESCE\(c\.contact_restriction IN \('do_not_call','do_not_contact'\), FALSE\)/);
        assert.deepEqual(calls[0].params, [[7]], 'the contact filter binds no parameter');
        calls.length = 0;
        await listTasks({ user: MANAGER_7, contactEligibility: 'contactable' });
        assert.match(calls[0].sql, /NOT COALESCE\(c\.contact_restriction IN/);
        await assert.rejects(listTasks({ user: MANAGER_7, contactEligibility: 'maybe' }), (error) => error.status === 400 && error.field === 'contactEligibility');
    });
});

test("today's work queue skips do-not-contact customers in every arm and says how many it skipped", async () => {
    await withQueries((sql) => {
        if (/COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 1, tasks: 1, scheme_callbacks: 0, occasions: 0, contact_restricted: 2 }] };
        return { rows: [{ source: 'task', source_id: '2', unique_customer_id: '7/0013', branch_id: 7, contact_restricted: false }] };
    }, async (calls) => {
        const result = await workQueue({ user: MANAGER_7, view: 'today' }, { now: Date.parse('2026-09-15T06:30:00Z') });
        assert.deepEqual(result.skipped, { contact_restricted: 2 });
        assert.equal(Object.hasOwn(result.rows[0], 'contact_restricted'), false);
        const [count] = calls;
        assert.match(count.sql, /FROM queue WHERE NOT queue\.contact_restricted/);
        assert.match(count.sql, /SELECT COUNT\(\*\)::int FROM queue skipped WHERE skipped\.contact_restricted/);
        assert.equal((count.sql.match(/AS contact_restricted\b/g) || []).length, 4, 'task, scheme callback and occasion arms, plus the skipped count');
        assert.match(count.sql, /LEFT JOIN crm\.customers cu ON cu\.branch_id=t\.branch_id AND cu\.cust_id=t\.customer_id/);
        const rowsQuery = calls.find(({ sql }) => /LIMIT \$\d+ OFFSET/.test(sql));
        assert.match(rowsQuery.sql, /SELECT \* FROM queue WHERE NOT queue\.contact_restricted/);
    });
});

test('scheme calling rows: an RSO keeps the full mobile on their own scheme tasks and each row carries do not contact', async () => {
    await withQueries((sql) => {
        if (/FROM core\.v_active_branches/.test(sql)) return { rows: [{ id: 7, code: 'CHK', name: 'Synthetic', active_since: '2026-01-01' }] };
        if (/COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 1 }] };
        if (/SELECT\s+t\.id AS task_id/.test(sql)) {
            return { rows: [{ task_id: 99, branch_id: 7, mobile: '9876543210', contact_restriction: { restriction: 'do_not_contact', reason: 'Asked to stop' } }] };
        }
        return { rows: [] };
    }, async (calls) => {
        const result = await schemeList({ user: { ...AGENT, emp_code: '42' }, cycleMonth: currentCycleMonth() });
        assert.equal(result.rows[0].mobile, '9876543210');
        assert.equal(result.rows[0].contact_masked, false);
        assert.equal(result.rows[0].contact_restriction.restricted, true);
        const data = calls.find(({ sql }) => /SELECT\s+t\.id AS task_id/.test(sql));
        assert.match(data.sql, /LEFT JOIN crm\.customers cu ON cu\.branch_id=t\.branch_id AND cu\.cust_id=t\.customer_id/);
    });
});

test('customer references: an RSO gets masked referred mobiles and an exact-only search; admins get rows as read', async () => {
    const referral = { id: 1, ref_date: '2026-09-01', referred_name: 'Synthetic lead', referred_mobile: '9012345678' };
    const responder = (sql) => {
        if (/SELECT COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 1 }] };
        if (/ORDER BY r\.ref_date DESC, r\.id DESC/.test(sql)) return { rows: [{ ...referral }] };
        throw new Error(`Unexpected reference query: ${sql}`);
    };
    const rso = { role: 'user', branch_ids: [7], emp_code: 'E42' };
    await withQueries(responder, async (calls) => {
        const masked = await referenceList({ user: rso });
        assert.deepEqual(masked.rows, [{ ...referral, referred_mobile: '******5678', contact_masked: true }]);
        const full = await referenceList({ user: { role: 'branch_manager', branch_ids: [7] } });
        assert.deepEqual(full.rows, [referral]);

        calls.length = 0;
        await referenceList({ user: rso, q: '12345' });
        assert.match(calls[0].sql, /r\.referrer_name\s+ILIKE \$4 OR\s+FALSE OR/);
        assert.deepEqual(calls[0].params.slice(2), [42, '%12345%'], 'a fragment binds no mobile search');
        calls.length = 0;
        await referenceList({ user: rso, q: '90123 45678' });
        assert.match(calls[0].sql, /right\(regexp_replace\(COALESCE\(r\.referred_mobile, ''\), '\\D', '', 'g'\), 10\) = \$5/);
        assert.deepEqual(calls[0].params.slice(2), [42, '%90123 45678%', '9012345678']);
        assert.deepEqual(calls[1].params.slice(-2), [50, 0], 'rows page after the search parameters');
        calls.length = 0;
        await referenceList({ user: ADMIN, q: '12345' });
        assert.match(calls[0].sql, /r\.referred_mobile ILIKE \$3/);
    });
});

test('customer references ROSTER contracts: showroom options read the active roster; a new reference needs an active showroom', async () => {
    await withQueries((sql, params) => {
        if (/FROM core\.v_active_branches/.test(sql)) {
            assert.match(sql, /WHERE is_active = TRUE/, 'the view exposes is_active without filtering it');
            return { rows: [{ id: 7, code: 'OWN', name: 'Own showroom', city: 'X', active_since: '2026-01-01' }].filter((row) => params[0] === null || params[0].includes(row.id)) };
        }
        if (/COUNT\(DISTINCT r\.referred_mobile\)/.test(sql)) return { rows: [{ total: 0 }] };
        return { rows: [] };
    }, async (calls) => {
        const result = await referenceOverview({ user: { role: 'branch_manager', branch_ids: [7] }, from: '2026-09-01', to: '2026-09-19' });
        assert.deepEqual(result.showroom_options, [{ branch_id: 7, showroom_code: 'OWN', showroom_name: 'Own showroom', active_since: result.showroom_options[0].active_since }]);
        assert.equal(result.showroom_options_status, 'ok');
        assert.deepEqual(result.byShowroom, [], 'no reference in the window, yet the showroom is still offered');
        assert.deepEqual(calls.find(({ sql }) => /v_active_branches/.test(sql)).params, [[7]]);
    });
    await quietly(() => withQueries((sql) => {
        if (/FROM core\.v_active_branches/.test(sql)) throw new Error('roster unavailable');
        return { rows: [] };
    }, async () => {
        const result = await referenceOverview({ user: ADMIN, from: '2026-09-01', to: '2026-09-19' });
        assert.equal(result.showroom_options, null, 'unavailable, never an empty list');
        assert.equal(result.showroom_options_status, 'unavailable');
    }));
    await withQueries((sql) => {
        if (/SELECT id FROM core\.branches/.test(sql)) return { rows: [] };
        throw new Error(`Unexpected: ${sql}`);
    }, async (calls) => {
        await assert.rejects(createReferral({ user: { role: 'user', branch_ids: [7], emp_code: '42' }, showroom: 'OLD', empCode: '42', mobile: '9012345678' }), { status: 403 });
        assert.match(calls[0].sql, /SELECT id FROM core\.branches WHERE UPPER\(code\) = UPPER\(\$1\) AND is_active = TRUE/);
    });
});

test('non-conversion rows and their CSV: contacts follow the viewer policy and each row carries do not contact', async () => {
    const lead = { unique_customer_id: '7/0012', customer_name: 'Synthetic lead', mobile: '9876543210', email: 'lead@example.invalid',
        contact_restriction: { restriction: 'do_not_contact', reason: 'Asked to stop', source: 'follow_up_action' } };
    await withQueries((sql) => {
        if (/SELECT COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 1 }] };
        return { rows: [{ ...lead }] };
    }, async (calls) => {
        const owner = await nonConversionList({ user: ADMIN, from: '2026-09-01', to: '2026-09-19' });
        assert.equal(owner.rows[0].mobile, '9876543210');
        assert.equal(owner.contact_masked, false);
        assert.equal(owner.rows[0].contact_restriction.restricted, true);
        assert.match(calls[1].sql, /FROM crm\.customers cu WHERE cu\.id = c\.id\) AS contact_restriction/);
        const rso = await nonConversionList({ user: { role: 'user', branch_ids: [7] }, from: '2026-09-01', to: '2026-09-19' });
        assert.deepEqual([rso.rows[0].mobile, rso.rows[0].email, rso.contact_masked], ['******3210', 'l***@example.invalid', true]);
        calls.length = 0;
        await nonConversionList({ user: { role: 'user', branch_ids: [7] }, from: '2026-09-01', to: '2026-09-19', q: '98765' });
        assert.match(calls[0].sql, /OR FALSE\s+OR c\.customer_id = \$5/);
        calls.length = 0;
        await nonConversionList({ user: { role: 'user', branch_ids: [7] }, from: '2026-09-01', to: '2026-09-19', q: '9876543210' });
        assert.deepEqual(calls[0].params.slice(-1), ['9876543210']);
        assert.deepEqual(calls[1].params.slice(-2), [50, 0]);
    });
});

test('Customer 360 returns the real contact preference with its source, outside the identity', async () => {
    const identityRow = {
        contact_restriction: { restriction: 'do_not_contact', reason: 'Asked on a call', source: 'call_disposition',
            updated_at: '2026-09-19T10:00:00+05:30', updated_by_name: 'Synthetic agent' },
        id: 501, unique_customer_id: '7/0012', customer_id: '0012', customer_name: 'Synthetic customer', branch_id: 7, branch_code: 'CHK',
        mobile: '9876543214', email: 'asha@example.invalid', created_date: '2024-04-02',
    };
    await quietly(() => withQueries((sql) => {
        if (/FROM crm\.v_customers c\s+JOIN crm\.customers cu ON cu\.id = c\.id/.test(sql)) return { rows: [{ ...identityRow }] };
        if (/AS total_bills/.test(sql)) return { rows: [{ total_bills: 0 }] };
        return { rows: [] };
    }, async (calls) => {
        const profile = await customerProfile({ user: ADMIN, uniqueCustomerId: '7/0012' });
        assert.deepEqual(profile.contact_preference, { ...identityRow.contact_restriction, restricted: true, storage: 'configured' });
        assert.equal(Object.hasOwn(profile.identity, 'contact_restriction'), false);
        assert.equal(profile.field_ownership.contact_preference, 'crm');
        assert.match(calls[0].sql, /jsonb_build_object\('restriction', cu\.contact_restriction/);
    }));
});

test('the CRM sync never writes the CRM-owned columns, and the schema adds them idempotently without a new table', async () => {
    const storage = await readFile(storageUrl, 'utf8');
    const upsert = storage.slice(storage.indexOf('INSERT INTO crm.customers'), storage.indexOf('RETURNING (xmax = 0)'));
    assert.ok(upsert.includes('ON CONFLICT (branch_id, cust_id) DO UPDATE SET'));
    for (const column of SYNC_PROTECTED_COLUMNS) assert.equal(upsert.includes(column), false, `${column} is never in the upsert`);
    assert.ok(SYNC_PROTECTED_COLUMNS.includes('contact_restriction'));

    const sql = await readFile(schemaUrl, 'utf8');
    const columns = ['contact_restriction', 'contact_restriction_reason', 'contact_restriction_source', 'contact_restriction_updated_at',
        'contact_restriction_updated_by_type', 'contact_restriction_updated_by_id', 'contact_restriction_updated_by_name'];
    for (const column of columns) {
        assert.match(sql, new RegExp(`ALTER TABLE crm\\.customers ADD COLUMN IF NOT EXISTS ${column}\\s`), column);
        assert.ok(SYNC_PROTECTED_COLUMNS.includes(column), `${column} is protected from the sync`);
    }
    assert.match(sql, /contact_restriction\s+TEXT NOT NULL DEFAULT 'unknown'/);
    for (const constraint of ['customers_contact_restriction_check', 'customers_contact_restriction_source_check', 'customers_contact_restriction_shape']) {
        assert.match(sql, new RegExp(`DROP CONSTRAINT IF EXISTS ${constraint};\\s+ALTER TABLE crm\\.customers ADD CONSTRAINT ${constraint}`), constraint);
    }
    assert.doesNotMatch(sql, /customer_contact_preferences/, 'OQ-04 approved columns, not a preferences table');
    assert.doesNotMatch(sql, /CREATE TABLE (?!IF NOT EXISTS )(?!crm\.)|CREATE TABLE IF NOT EXISTS (?!crm\.)/i, 'every table is schema-qualified');
});

/* â•â•â• Part 2: disposable PostgreSQL â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â• */

const FIXTURE = `CREATE SCHEMA core; CREATE SCHEMA hr; CREATE SCHEMA kitty; CREATE SCHEMA payments;
    CREATE TABLE core.branches (id INTEGER PRIMARY KEY, code VARCHAR(20) UNIQUE NOT NULL, name VARCHAR(120) NOT NULL,
        city TEXT, location TEXT, is_active BOOLEAN NOT NULL DEFAULT TRUE, opened_on DATE);
    /* Production shape: the view exposes is_active but does not filter on it. */
    CREATE VIEW core.v_active_branches AS
        SELECT b.id, b.code, b.name, b.city, b.is_active, b.opened_on AS active_since, TRUE AS sells FROM core.branches b;
    CREATE TABLE hr.employees(id INTEGER PRIMARY KEY, full_name TEXT, emp_code TEXT, is_active BOOLEAN, role TEXT,
        branch_id INTEGER, branch_ids INTEGER[]);
    CREATE TABLE kitty.scheme_customer_accounts (source_record_key TEXT PRIMARY KEY, _branch_id INTEGER, branch_code TEXT, customer_id TEXT NOT NULL,
        customer_name TEXT, mobile_number TEXT, scheme_group_id TEXT NOT NULL, scheme_account_no TEXT NOT NULL, scheme_type TEXT, scheme_amount NUMERIC(18,2),
        enrollment_date DATE, maturity_date DATE, account_close_date DATE, maturity_type TEXT, rso_name TEXT, rso_emp_code INTEGER,
        installment_amount NUMERIC(18,2), total_installments INTEGER, paid_installments INTEGER, maturity_amount NUMERIC(18,2),
        draw_no INTEGER, draw_date DATE, draw_status TEXT, group_status TEXT, last_payment_date DATE, pending_installments INTEGER,
        is_actionable BOOLEAN NOT NULL DEFAULT FALSE, seen_now BOOLEAN NOT NULL DEFAULT TRUE, last_seen_at TIMESTAMPTZ);
    CREATE TABLE kitty.scheme_calling_sync_log (status TEXT, started_at TIMESTAMPTZ, finished_at TIMESTAMPTZ, raw_rows INTEGER,
        normalized_rows INTEGER, actionable_rows INTEGER, missing_branch_ids INTEGER[], error TEXT);
    CREATE TABLE kitty.scheme_calling_branch_sync (branch_id INTEGER, coverage_state TEXT);
    CREATE TABLE payments.bill_facts (unique_bill_id TEXT PRIMARY KEY, unique_customer_id TEXT, _branch_id INTEGER, invoice_no TEXT,
        bill_first_date DATE, gross_invoice_amt NUMERIC(18,2), sales_return_value NUMERIC(18,2), has_return BOOLEAN NOT NULL DEFAULT FALSE,
        linked_unique_customer_id TEXT);
    CREATE VIEW payments.v_bill_net AS SELECT * FROM payments.bill_facts;`;

const SEED = `INSERT INTO core.branches (id, code, name, is_active, opened_on) VALUES (7, 'TEST', 'Test showroom', TRUE, '2020-01-01'),
        (8, 'OTHER', 'Other showroom', TRUE, '2020-01-01');
    INSERT INTO hr.employees VALUES (8, 'Synthetic agent', '123', TRUE, 'user', 7, ARRAY[7]),
        (20, 'Showroom 7 manager', '900', TRUE, 'branch_manager', 7, ARRAY[7]),
        (21, 'Showroom 8 manager', '901', TRUE, 'branch_manager', 8, ARRAY[8]);
    INSERT INTO crm.customers (id, branch_id, cust_id, name, mobile, rso_emp_code, rso_name) VALUES
        (50, 7, '0012', 'Synthetic customer', '9876543210', 123, 'SYNTHETIC AGENT'),
        (51, 7, '0013', 'Contactable customer', '9123456789', 123, 'SYNTHETIC AGENT'),
        (60, 8, '0060', 'Other showroom customer', '9000000060', 456, 'OTHER AGENT');`;

test('disposable PostgreSQL: opted-out customers get 409 on both call paths with no insert; changes are audited; the sync leaves them unchanged', {
    skip: disposable.skip,
    timeout: 240000,
}, async (t) => {
    const db = disposable.pool;
    const original = { query: pool.query, connect: pool.connect };
    privacy.resetContactColumnCache();
    const count = async (sql, params = []) => Number((await db.query(sql, params)).rows[0].count);
    try {
        await db.query(FIXTURE);
        const schema = await readFile(schemaUrl, 'utf8');
        await db.query(schema);
        await db.query(schema);
        await db.query(await readFile(schemeMigrationUrl, 'utf8'));
        await db.query(await readFile(workflowMigrationUrl, 'utf8'));
        await db.query(SEED);
        pool.query = db.query.bind(db);
        pool.connect = db.connect.bind(db);
        invalidateRoster();

        await t.test('crm-schema.sql adds the columns with a safe default and enforces the state shape', async () => {
            const { rows } = await db.query(`SELECT column_name, is_nullable, column_default FROM information_schema.columns
                WHERE table_schema = 'crm' AND table_name = 'customers' AND column_name LIKE 'contact_restriction%' ORDER BY column_name`);
            assert.equal(rows.length, 7);
            assert.deepEqual(rows.find((row) => row.column_name === 'contact_restriction'),
                { column_name: 'contact_restriction', is_nullable: 'NO', column_default: "'unknown'::text" });
            assert.equal(await count(`SELECT COUNT(*) FROM crm.customers WHERE contact_restriction <> 'unknown'`), 0, 'every customer starts unknown');
            await assert.rejects(db.query(`UPDATE crm.customers SET contact_restriction='maybe' WHERE id=51`), { code: '23514' });
            await assert.rejects(db.query(`UPDATE crm.customers SET contact_restriction='do_not_contact' WHERE id=51`), { code: '23514' },
                'a restriction without its reason, source and actor is refused');
            await assert.rejects(db.query(`UPDATE crm.customers SET contact_restriction='do_not_contact', contact_restriction_reason='  ',
                contact_restriction_source='follow_up_action', contact_restriction_updated_at=NOW(), contact_restriction_updated_by_type='employee',
                contact_restriction_updated_by_id=8 WHERE id=51`), { code: '23514' }, 'a blank reason is refused');
            await assert.rejects(db.query(`UPDATE crm.customers SET contact_restriction='do_not_contact', contact_restriction_reason='x',
                contact_restriction_source='rumour', contact_restriction_updated_at=NOW(), contact_restriction_updated_by_type='employee',
                contact_restriction_updated_by_id=8 WHERE id=51`), { code: '23514' });
            /* NULL-safety: length(NULL) and NULL IN (...) are NULL, which a
               CHECK would accept. Each required field alone must be refused. */
            const complete = { contact_restriction_reason: "'Asked to stop'", contact_restriction_source: "'follow_up_action'",
                contact_restriction_updated_at: 'NOW()', contact_restriction_updated_by_type: "'employee'", contact_restriction_updated_by_id: '8' };
            const set = (fields) => Object.entries(fields).map(([column, value]) => `${column}=${value}`).join(', ');
            for (const restriction of ['do_not_contact', 'do_not_call', 'allowed']) {
                for (const column of Object.keys(complete)) {
                    await assert.rejects(db.query(`UPDATE crm.customers SET contact_restriction='${restriction}', ${set({ ...complete, [column]: 'NULL' })} WHERE id=51`),
                        { code: '23514', constraint: 'customers_contact_restriction_shape' }, `${restriction} with a NULL ${column} is refused`);
                }
            }
            await assert.rejects(db.query(`UPDATE crm.customers SET contact_restriction_reason='Stray reason' WHERE id=51`),
                { code: '23514', constraint: 'customers_contact_restriction_shape' }, "'unknown' carries no change record");
            /* The complete shape is accepted (rolled back: every customer starts unknown). */
            const client = await db.connect();
            try {
                await client.query('BEGIN');
                await client.query(`UPDATE crm.customers SET contact_restriction='do_not_contact', ${set(complete)} WHERE id=51`);
            } finally {
                await client.query('ROLLBACK');
                client.release();
            }
            assert.equal(await count(`SELECT COUNT(*) FROM crm.customers WHERE contact_restriction <> 'unknown'`), 0);
        });

        const future = new Date(Date.now() + 86_400_000).toISOString();
        const created = await createTask({ user: ADMIN, customerId: '7/0012', reason: 'Synthetic follow-up', dueAt: future, assigneeId: 8,
            requestKey: requestKey('pg-create') });
        const taskId = created.task.id;
        const cycle = currentCycleMonth();
        const { rows: [schemeTask] } = await db.query(`INSERT INTO crm.scheme_call_tasks
            (cycle_month, scheme_account_key, branch_id, customer_id, customer_name, mobile_number, scheme_group_id, scheme_account_no, rso_name, rso_emp_code)
            VALUES ($1::date, '7/0012/G1/A1', 7, '0012', 'Synthetic customer', '9876543210', 'G1', 'A1', 'SYNTHETIC AGENT', 123) RETURNING id`, [`${cycle}-01`]);

        await t.test("a call answered 'do not contact' marks the customer and audits the change on the follow-up", async () => {
            await recordCall({ user: AGENT, taskId, version: 1, outcome: 'interested', disposition: 'do_not_contact',
                remark: 'Customer asked us to stop calling', nextState: 'in_progress', requestKey: requestKey('pg-dnc-call') });
            const { rows: [customer] } = await db.query(`SELECT contact_restriction, contact_restriction_reason, contact_restriction_source,
                contact_restriction_updated_by_type, contact_restriction_updated_by_id, contact_restriction_updated_by_name,
                contact_restriction_updated_at IS NOT NULL AS stamped FROM crm.customers WHERE id=50`);
            assert.deepEqual(customer, { contact_restriction: 'do_not_contact', contact_restriction_reason: 'Customer asked us to stop calling',
                contact_restriction_source: 'call_disposition', contact_restriction_updated_by_type: 'employee', contact_restriction_updated_by_id: 8,
                contact_restriction_updated_by_name: 'Synthetic agent', stamped: true });
            const { rows: events } = await db.query(`SELECT event_type, call_id IS NOT NULL AS with_call, before_state->>'restriction' AS before,
                after_state->>'restriction' AS after, request_key FROM crm.customer_activity_events WHERE task_id=$1 ORDER BY id`, [taskId]);
            assert.deepEqual(events.map(({ event_type, with_call, before, after }) => [event_type, with_call, before, after]), [
                ['task_created', false, null, null],
                ['manual_call_logged', true, null, null],
                ['contact_restriction_set', true, 'unknown', 'do_not_contact'],
            ]);
            assert.equal(events[2].request_key, `${requestKey('pg-dnc-call')}:contact`);
        });

        await t.test('acceptance: an opted-out phone gives 409 on recordCall and on scheme appendCall with no row inserted', async () => {
            const calls = await count('SELECT COUNT(*) FROM crm.customer_calls');
            const activity = await count('SELECT COUNT(*) FROM crm.customer_activity_events');
            await assert.rejects(recordCall({ user: AGENT, taskId, version: 2, outcome: 'interested', requestKey: requestKey('pg-outbound') }),
                (error) => error.status === 409 && error.errorCode === 'contact_restricted');
            await assert.rejects(appendCall({ user: AGENT, taskId: schemeTask.id, status: 'busy', requestKey: requestKey('pg-scheme'), expectedLatestEventId: null }),
                (error) => error.status === 409 && error.errorCode === 'contact_restricted');
            await assert.rejects(appendCall({ user: ADMIN, taskId: schemeTask.id, status: 'payment_promised', requestKey: requestKey('pg-scheme-admin'),
                expectedLatestEventId: null }), (error) => error.status === 409 && error.errorCode === 'contact_restricted', 'every role, every status');
            assert.equal(await count('SELECT COUNT(*) FROM crm.customer_calls'), calls);
            assert.equal(await count('SELECT COUNT(*) FROM crm.customer_activity_events'), activity);
            assert.equal(await count('SELECT COUNT(*) FROM crm.scheme_call_events'), 0);
            await recordCall({ user: AGENT, taskId, version: 2, outcome: 'resolved', direction: 'inbound', remark: 'Customer rang about an order',
                requestKey: requestKey('pg-inbound') });
            assert.equal(await count('SELECT COUNT(*) FROM crm.customer_calls'), calls + 1, 'an inbound call is still logged');
        });

        await t.test('reads label the customer everywhere and the queues skip them with a count', async () => {
            const detail = await quietly(() => taskDetail({ user: AGENT, taskId }));
            assert.equal(detail.contact_preference, 'do_not_contact');
            assert.equal(detail.task.contact_restriction.restricted, true);
            assert.equal(detail.task.contact_restriction.source, 'call_disposition');
            assert.deepEqual(detail.contact_actions, { can_set: true, can_clear: false });
            await db.query(`INSERT INTO crm.customer_tasks (customer_id, reason, task_state, due_at) VALUES
                (50, 'Overdue for the opted-out customer', 'open', NOW() - INTERVAL '2 days'),
                (51, 'Overdue for a contactable customer', 'open', NOW() - INTERVAL '2 days')`);
            const overdue = await workQueue({ user: MANAGER_7, view: 'overdue' });
            assert.deepEqual(overdue.rows.map((row) => row.unique_customer_id), ['7/0013']);
            assert.deepEqual(overdue.skipped, { contact_restricted: 1 });
            /* The follow-up list's call queues skip them by default too, and count them. */
            const overdueList = await listTasks({ user: MANAGER_7, state: 'overdue' });
            assert.deepEqual(overdueList.rows.map((row) => row.unique_customer_id), ['7/0013']);
            assert.equal(overdueList.contact_eligibility, 'contactable');
            assert.equal(overdueList.contact_eligibility_default, true);
            assert.equal(overdueList.contact_restricted_skipped, 1);
            assert.equal(overdueList.total, 1);
            const overdueAll = await listTasks({ user: MANAGER_7, state: 'overdue', contactEligibility: 'all' });
            assert.deepEqual(overdueAll.rows.map((row) => row.unique_customer_id).sort(), ['7/0012', '7/0013']);
            assert.equal(overdueAll.rows.find((row) => row.unique_customer_id === '7/0012').contact_restriction.restricted, true);
            const activeList = await listTasks({ user: MANAGER_7 });
            assert.ok(activeList.rows.some((row) => row.unique_customer_id === '7/0012'), 'the active register still lists them, labelled');
            assert.equal(activeList.contact_restricted_skipped, null);
            const restricted = await listTasks({ user: MANAGER_7, state: 'all', contactEligibility: 'restricted' });
            assert.ok(restricted.rows.length >= 2 && restricted.rows.every((row) => row.unique_customer_id === '7/0012'));
            const contactable = await listTasks({ user: MANAGER_7, state: 'all', contactEligibility: 'contactable' });
            assert.deepEqual(contactable.rows.map((row) => row.unique_customer_id), ['7/0013']);
            const scheme = await schemeList({ user: AGENT, cycleMonth: cycle });
            assert.equal(scheme.rows[0].contact_restriction.restricted, true);
            assert.equal(scheme.rows[0].mobile, '9876543210', 'an own scheme task is an assigned call: full number');
            const profile = await quietly(() => customerProfile({ user: MANAGER_7, uniqueCustomerId: '7/0012' }));
            assert.equal(profile.contact_preference.restriction, 'do_not_contact');
            assert.equal(profile.contact_preference.reason, 'Customer asked us to stop calling');
        });

        await t.test('an RSO sees a masked mobile when the policy says so (OQ-05)', async () => {
            const mine = await listTasks({ user: AGENT, state: 'all' });
            const byCustomer = Object.fromEntries(mine.rows.map((row) => [`${row.id}`, row]));
            assert.equal(byCustomer[String(taskId)].mobile, '9876543210', 'own assigned task: full number');
            const unassigned = mine.rows.find((row) => row.unique_customer_id === '7/0013');
            assert.equal(unassigned.mobile, '******6789', 'unassigned task of an owned customer: masked');
            assert.equal(unassigned.contact_masked, true);
            assert.equal(JSON.stringify(mine).includes('9123456789'), false);
            const managed = await listTasks({ user: MANAGER_7, state: 'all' });
            assert.ok(managed.rows.some((row) => row.mobile === '9123456789'));
            const profile = await quietly(() => customerProfile({ user: AGENT, uniqueCustomerId: '7/0013' }));
            assert.equal(profile.identity.mobile, '******6789');
        });

        await t.test('only a branch manager or above of that showroom clears it; the history keeps both changes', async () => {
            await assert.rejects(updateTask({ user: AGENT, taskId, version: 3, action: 'clear_contact_restriction', reason: 'Wants calls again',
                requestKey: requestKey('pg-clear-rso') }), (error) => error.status === 403);
            await assert.rejects(updateTask({ user: MANAGER_8, taskId, version: 3, action: 'clear_contact_restriction', reason: 'Wants calls again',
                requestKey: requestKey('pg-clear-other') }), (error) => error.status === 404, 'another showroom cannot even see the follow-up');
            assert.equal((await db.query('SELECT contact_restriction FROM crm.customers WHERE id=50')).rows[0].contact_restriction, 'do_not_contact');
            await updateTask({ user: MANAGER_7, taskId, version: 3, action: 'clear_contact_restriction',
                reason: 'Customer asked to hear about the new collection', requestKey: requestKey('pg-clear') });
            const { rows: [customer] } = await db.query(`SELECT contact_restriction, contact_restriction_source, contact_restriction_updated_by_id
                FROM crm.customers WHERE id=50`);
            assert.deepEqual(customer, { contact_restriction: 'allowed', contact_restriction_source: 'follow_up_action', contact_restriction_updated_by_id: 20 });
            const types = (await db.query(`SELECT event_type FROM crm.customer_activity_events WHERE task_id=$1 AND event_type LIKE 'contact_%' ORDER BY id`,
                [taskId])).rows.map((row) => row.event_type);
            assert.deepEqual(types, ['contact_restriction_set', 'contact_restriction_cleared']);
            await assert.rejects(db.query(`UPDATE crm.customer_activity_events SET reason='rewritten' WHERE event_type LIKE 'contact_%'`), { code: '55000' });
            await assert.rejects(db.query(`DELETE FROM crm.customer_activity_events WHERE event_type LIKE 'contact_%'`), { code: '55000' });

            await recordCall({ user: AGENT, taskId, version: 3, outcome: 'interested', remark: 'Shared the catalogue', requestKey: requestKey('pg-after-clear') });
            const saved = await appendCall({ user: AGENT, taskId: schemeTask.id, status: 'busy', requestKey: requestKey('pg-scheme-after-clear'), expectedLatestEventId: null });
            assert.equal(saved.replayed, false);
            assert.equal(await count('SELECT COUNT(*) FROM crm.scheme_call_events'), 1);
        });

        await t.test('any staff member can set it again from a follow-up; a repeat is refused, not recorded twice', async () => {
            await updateTask({ user: AGENT, taskId, version: 4, action: 'restrict_contact', reason: 'Asked again at the counter', requestKey: requestKey('pg-set') });
            await assert.rejects(updateTask({ user: AGENT, taskId, version: 4, action: 'restrict_contact', reason: 'Once more', requestKey: requestKey('pg-set', 2) }),
                (error) => error.status === 409 && error.errorCode === 'contact_restriction_unchanged');
            assert.equal(await count(`SELECT COUNT(*) FROM crm.customer_activity_events WHERE event_type='contact_restriction_set'`), 2);

            /* Scheme register: a call is refused again, a payment is still recorded. */
            const latest = Number((await db.query(`SELECT id FROM crm.scheme_call_events WHERE task_id=$1 ORDER BY created_at DESC, id DESC LIMIT 1`,
                [schemeTask.id])).rows[0].id);
            await assert.rejects(appendCall({ user: AGENT, taskId: schemeTask.id, status: 'no_answer', requestKey: requestKey('pg-scheme-refused-again'),
                expectedLatestEventId: latest }), (error) => error.status === 409 && error.errorCode === 'contact_restricted');
            const paid = await appendCall({ user: AGENT, taskId: schemeTask.id, status: 'paid_resolved', remark: 'Paid at the counter',
                requestKey: requestKey('pg-scheme-paid'), expectedLatestEventId: latest });
            assert.equal(paid.event.call_status, 'paid_resolved');
            assert.equal(await count('SELECT COUNT(*) FROM crm.scheme_call_events'), 2);
        });

        await t.test('acceptance: a CRM sync leaves the restriction unchanged while it refreshes source fields', async () => {
            const before = (await db.query(`SELECT contact_restriction, contact_restriction_reason, contact_restriction_source,
                contact_restriction_updated_at, contact_restriction_updated_by_id FROM crm.customers WHERE id=50`)).rows[0];
            const result = await quietly(() => storeReportRows([
                { BRANCH: 'TEST', CUSTID: '0012', NAME: 'Renamed at source', MOBILE: '9876500000', DATE: '01/Jan/2026', RSONAME: 'SYNTHETIC AGENT-123' },
                { BRANCH: 'TEST', CUSTID: '0099', NAME: 'Brand new customer', MOBILE: '9000000099', DATE: '02/Jan/2026', RSONAME: 'SYNTHETIC AGENT-123' },
            ], 'manual'));
            assert.equal(result.updated, 1);
            assert.equal(result.inserted, 1);
            const after = (await db.query(`SELECT name, mobile, contact_restriction, contact_restriction_reason, contact_restriction_source,
                contact_restriction_updated_at, contact_restriction_updated_by_id FROM crm.customers WHERE id=50`)).rows[0];
            assert.deepEqual([after.name, after.mobile], ['Renamed at source', '9876500000'], 'the sync still refreshes source fields');
            assert.deepEqual({ ...after, name: undefined, mobile: undefined }, { ...before, name: undefined, mobile: undefined });
            assert.equal((await db.query(`SELECT contact_restriction FROM crm.customers WHERE cust_id='0099'`)).rows[0].contact_restriction, 'unknown');
        });

        await t.test("two agents answering 'do not contact' on two follow-ups of one customer at once both save; no deadlock", async () => {
            await db.query(`INSERT INTO crm.customers (id, branch_id, cust_id, name, mobile, rso_emp_code, rso_name)
                VALUES (52, 7, '0014', 'Concurrent customer', '9000000052', 123, 'SYNTHETIC AGENT')`);
            const first = await createTask({ user: ADMIN, customerId: '7/0014', reason: 'First follow-up', dueAt: future, assigneeId: 8,
                requestKey: requestKey('pg-race-a') });
            const second = await createTask({ user: ADMIN, customerId: '7/0014', reason: 'Second follow-up', dueAt: future, assigneeId: 8,
                confirmOverlap: true, requestKey: requestKey('pg-race-b') });
            const answer = (task, label) => recordCall({ user: AGENT, taskId: task.task.id, version: 1, outcome: 'interested',
                disposition: 'do_not_contact', remark: `Asked to stop (${label})`, nextState: 'completed', requestKey: requestKey(`pg-race-call-${label}`) });
            /* Make the race certain: another transaction holds the customer row
               while both saves start, so both read 'unknown' and both are
               waiting when it lets go. Before the lock-order fix both then
               held FOR KEY SHARE from their call inserts and one was aborted
               with 40P01 on the upgrade to FOR UPDATE. */
            const blocker = await db.connect();
            let pending;
            try {
                await blocker.query('BEGIN');
                await blocker.query('SELECT id FROM crm.customers WHERE id=52 FOR UPDATE');
                pending = Promise.allSettled([answer(first, 'a'), answer(second, 'b')]);
                let waiting = 0;
                for (let attempt = 0; attempt < 200 && waiting < 2; attempt += 1) {
                    await new Promise((resolve) => { setTimeout(resolve, 25); });
                    waiting = await count(`SELECT COUNT(*) FROM pg_stat_activity
                        WHERE datname=current_database() AND wait_event_type='Lock' AND pid <> pg_backend_pid()`);
                }
                assert.equal(waiting, 2, 'both saves are waiting on the customer row');
            } finally {
                await blocker.query('ROLLBACK');
                blocker.release();
            }
            const results = await pending;
            assert.deepEqual(results.map((result) => (result.status === 'rejected' ? result.reason?.code || result.reason?.message : 'saved')), ['saved', 'saved'],
                'neither save is aborted (40P01)');
            assert.equal(await count(`SELECT COUNT(*) FROM crm.customer_calls WHERE customer_id=52`), 2, 'both calls are logged');
            const { rows: changes } = await db.query(`SELECT e.event_type FROM crm.customer_activity_events e
                JOIN crm.customer_tasks t ON t.id=e.task_id WHERE t.customer_id=52 AND e.event_type LIKE 'contact_%'`);
            assert.deepEqual(changes.map((row) => row.event_type), ['contact_restriction_set'], 'the second answer finds it set and records no empty change');
            assert.equal((await db.query('SELECT contact_restriction FROM crm.customers WHERE id=52')).rows[0].contact_restriction, 'do_not_contact');
        });
    } finally {
        Object.assign(pool, original);
        invalidateRoster();
        privacy.resetContactColumnCache();
    }
});
