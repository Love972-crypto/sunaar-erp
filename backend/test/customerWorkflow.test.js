import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { invalidateRoster } from '../src/services/branchRoster.service.js';
import {
    createTask, recordCall, updateTask, listTasks, customerLookup, parseDueAt, parseAttemptedAt, systemAudit,
    taskDetail, workQueue, filterOptions, occurrenceOn, billReferencesAllowed, followUpMis, saveCallDispositions,
    readCallDispositions, dispositionsFor, occasionEventKey, istDay, DISPOSITIONS_FLAG,
} from '../src/services/customerWorkflow.service.js';
import { list as celebrationList, report as celebrationReport, resetHistoryCache, update as updateCelebration } from '../src/services/celebrations.service.js';
import { resetContactColumnCache } from '../src/services/contactPrivacy.service.js';
import { customerProfile } from '../src/services/crmInsights.service.js';
import {
    create as createController, call as callController, list as listController,
    callDispositions as dispositionsController, saveCallDispositions as saveDispositionsController,
} from '../src/controllers/customerWorkflow.controller.js';
import crmRouter from '../src/routes/crm.routes.js';
import { empCodeKey, rsoEmpNumber } from '../src/utils/rso.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const admin = { role: 'super_admin', account_type: 'admin', sub: 1, full_name: 'Test administrator' };
const employee = { role: 'user', account_type: 'employee', sub: 8, emp_code: '123', branch_ids: [7], full_name: 'Synthetic agent' };
const manager = { role: 'branch_manager', account_type: 'employee', sub: 20, branch_ids: [7], full_name: 'Synthetic manager' };
const freshTask = () => ({ id: '1', customer_id: '50', unique_customer_id: '7/0012', customer_code: '0012',
    customer_name: 'Synthetic customer', branch_id: 7, assigned_employee_id: 8, workflow: 'manual_follow_up',
    task_state: 'assigned', version: 1, due_at: '2099-01-01T04:30:00.000Z',
    claimed_by_type: null, claimed_by_id: null, claimed_by_name: null, claimed_at: null });
const LEASE_MS = 30 * 60_000;
const ROSTER = [{ id: 7, code: 'TEST', name: 'Synthetic showroom', city: 'Synthetic', active_since: '2026-01-01' }];
const responseRecorder = () => {
    const state = { status: 200, body: null };
    const res = { status(code) { state.status = code; return res; }, json(body) { state.body = body; return body; } };
    return { state, res };
};

async function withDatabase(work) {
    invalidateRoster();
    const connect = pool.connect;
    const query = pool.query;
    const state = { task: freshTask(), events: [], calls: [], statements: [], writes: 0, releases: 0,
        openTasks: [], bills: { '2026/7/000001': '7/0012', '2026/9/000003': '9/0012' }, kitty: { '7/0012/G1/A1': '7/0012' } };
    let holder = null;
    const waiters = [];
    const release = (db) => {
        if (holder === db) { holder = null; waiters.shift()?.(); }
    };
    const handle = async (db, sql, params = []) => {
        state.statements.push({ sql, params });
        if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)) { if (sql !== 'BEGIN') release(db); return { rows: [] }; }
        if (/SELECT.*pg_advisory_xact_lock/.test(sql)) return { rows: [] };
        if (/FROM core\.v_active_branches/.test(sql)) {
            assert.match(sql, /is_active = TRUE/, 'every roster read filters is_active itself');
            return { rows: ROSTER.filter((branch) => params[0] === null || params[0].includes(branch.id)) };
        }
        if (/SELECT request_fingerprint, result/.test(sql)) return { rows: state.events.filter((event) => event.key === params[0]).map((event) => ({ request_fingerprint: event.hash, result: event.result })) };
        if (/FROM crm\.customers c WHERE c\.unique_customer_id/.test(sql)) {
            // Honour the scope the service built: FALSE matches nothing, and an
            // RSO number must equal the customer's integer rso_emp_code.
            if (/AND FALSE/.test(sql)) return { rows: [] };
            if (/c\.rso_emp_code=\$2::int/.test(sql) && params[1] !== 123) return { rows: [] };
            return { rows: [{ id: '50', branch_id: 7, cust_id: '0012', unique_customer_id: '7/0012', rso_emp_code: 123, birthday: '1992-02-29', anniversary: '2015-11-20' }] };
        }
        if (/SELECT id FROM hr\.employees/.test(sql)) return { rows: [{ id: 8 }] };
        /* The admin's disposition additions (W11-02). */
        if (/FROM crm\.system_flags WHERE flag=\$1/.test(sql)) {
            assert.equal(params[0], DISPOSITIONS_FLAG);
            return { rows: state.dispositionsNote ? [{ note: state.dispositionsNote }] : [] };
        }
        if (/INSERT INTO crm\.system_flags/.test(sql)) { state.dispositionsNote = params[1]; return { rows: [] }; }
        if (/FROM payments\.v_bill_net b\s+WHERE b\.unique_bill_id=\$1 AND b\.linked_unique_customer_id=\$2/.test(sql)) {
            return { rows: state.bills[params[0]] === params[1] ? [{ unique_bill_id: params[0] }] : [] };
        }
        if (/FROM kitty\.scheme_customer_accounts k\s+WHERE k\.source_record_key=\$1/.test(sql)) {
            return { rows: state.kitty[params[0]] === `${params[1]}/${params[2]}` ? [{ source_record_key: params[0] }] : [] };
        }
        if (/FROM crm\.customer_tasks t LEFT JOIN hr\.employees e ON e\.id=t\.assigned_employee_id\s+WHERE t\.customer_id=\$1 AND t\.task_state NOT IN/.test(sql)) {
            return { rows: state.openTasks };
        }
        if (/SELECT t\.\*/.test(sql)) {
            if (/FOR UPDATE OF t/.test(sql)) {
                if (holder && holder !== db) await new Promise((resolve) => waiters.push(resolve));
                holder = db;
            }
            const claimAt = state.task.claimed_at ? new Date(state.task.claimed_at).getTime() : null;
            const open = !['completed', 'cancelled'].includes(state.task.task_state);
            return { rows: [{ ...state.task,
                claim_active: Boolean(claimAt && Date.now() - claimAt < LEASE_MS && open),
                claim_expires_at: claimAt ? new Date(claimAt + LEASE_MS).toISOString() : null }] };
        }
        if (/INSERT INTO crm\.customer_tasks/.test(sql)) {
            state.writes++; state.task = { ...state.task, reason: params[1], assigned_employee_id: params[2], task_state: params[3], due_at: params[4], source_type: params[5], source_ref: params[6] };
            return { rows: [{ ...state.task }] };
        }
        if (/UPDATE crm\.customer_tasks/.test(sql)) {
            state.writes++;
            state.task = { ...state.task, task_state: params[1], due_at: params[2], assigned_employee_id: params[3],
                claimed_by_type: params[4], claimed_by_id: params[5], claimed_by_name: params[6],
                claimed_at: params[4] === null ? null : params[7] ? new Date().toISOString() : state.task.claimed_at,
                version: state.task.version + 1 };
            return { rows: [{ ...state.task }] };
        }
        if (/INSERT INTO crm\.customer_calls/.test(sql)) {
            if (state.callInsertError) throw state.callInsertError;
            state.calls.push(params); return { rows: [{ id: String(state.calls.length) }] };
        }
        if (/INSERT INTO crm\.customer_activity_events/.test(sql)) {
            state.events.push({ key: params[10], hash: params[11], result: JSON.parse(params[12]), type: params[3], before: params[8], reason: params[7], after: params[9] });
            return { rows: [] };
        }
        throw new Error(`Unexpected test query: ${sql}`);
    };
    pool.connect = async () => {
        const db = { query: (sql, params) => handle(db, sql, params), release: () => { release(db); state.releases++; } };
        return db;
    };
    pool.query = (sql, params) => handle(null, sql, params);
    try { await work(state); } finally { pool.connect = connect; pool.query = query; invalidateRoster(); }
}

/* Records every pool.query and answers with the given responder. */
async function withQueries(responder, work) {
    invalidateRoster();
    const original = pool.query;
    const calls = [];
    pool.query = async (sql, params = []) => { calls.push({ sql, params }); return responder(sql, params); };
    try { await work(calls); } finally { pool.query = original; invalidateRoster(); }
}
const countOnly = (sql) => ({ rows: /COUNT\(\*\)/.test(sql) ? [{ total: 0 }] : [] });

test('due time rejects past dates, nonexistent calendar days and timezone-free values', () => {
    const reference = Date.parse('2026-09-13T10:00:00Z');
    assert.equal(parseDueAt('2026-09-14T10:00:00+05:30', reference), '2026-09-14T04:30:00.000Z');
    for (const value of ['2026-09-12T10:00:00+05:30', '2027-02-29T10:00:00+05:30', '2026-13-01T10:00:00+05:30', '2026-09-14T10:00', '2026-09-14T24:00:00Z']) {
        assert.throws(() => parseDueAt(value, reference), { status: 400 });
    }
});

test('a manual attempt can be backdated by up to 24 hours and never dated later than entry (OQ-15)', () => {
    const now = Date.parse('2026-09-15T08:00:00Z');
    assert.equal(parseAttemptedAt(undefined, now), null, 'blank means the database clock');
    assert.equal(parseAttemptedAt('', now), null);
    assert.equal(parseAttemptedAt('2026-09-15T11:30:00+05:30', now), '2026-09-15T06:00:00.000Z');
    assert.equal(parseAttemptedAt('2026-09-14T13:31:00+05:30', now), '2026-09-14T08:01:00.000Z', 'just inside 24 hours');
    for (const late of ['2026-09-14T13:29:00+05:30', '2026-09-15T13:40:00+05:30', '2026-09-15T13:30', '2026-02-30T10:00:00+05:30']) {
        assert.throws(() => parseAttemptedAt(late, now), (error) => error.status === 400 && error.field === 'attemptedAt', late);
    }
});

test('occasion occurrence matches crm.occurrence_on: 29 February is observed on 28 February in a non-leap year', () => {
    assert.equal(occurrenceOn('1992-02-29', 2027), '2027-02-28');
    assert.equal(occurrenceOn('1992-02-29', 2028), '2028-02-29');
    assert.equal(occurrenceOn('2015-11-20', 2026), '2026-11-20');
    assert.equal(occurrenceOn(null, 2026), null);
});

test('creating a follow-up is idempotent and records a durable actor audit', async () => {
    await withDatabase(async (db) => {
        const input = { user: admin, customerId: '7/0012', reason: 'Synthetic reminder', dueAt: '2099-01-01T10:00:00+05:30', assigneeId: 8, requestKey: 'create-request-0001' };
        const first = await createTask(input);
        const second = await createTask(input);
        assert.deepEqual(first, second);
        assert.equal(db.writes, 1);
        assert.equal(db.events.length, 1);
        assert.equal(db.events[0].type, 'task_created');
        assert.equal(db.events[0].before, null);
        assert.equal(db.releases, 2);
        assert.equal(db.task.source_type, 'manual');
        assert.equal(db.task.source_ref, null);
        await assert.rejects(createTask({ ...input, reason: 'Different payload' }), { status: 409 });
        assert.equal(db.writes, 1);
    });
});

test('two agents saving the same version cannot both overwrite a follow-up', async () => {
    await withDatabase(async (db) => {
        const results = await Promise.allSettled([
            updateTask({ user: admin, taskId: 1, version: 1, action: 'note', reason: 'First note', requestKey: 'update-request-0001' }),
            updateTask({ user: admin, taskId: 1, version: 1, action: 'note', reason: 'Second note', requestKey: 'update-request-0002' }),
        ]);
        assert.equal(results.filter((row) => row.status === 'fulfilled').length, 1);
        const rejected = results.find((row) => row.status === 'rejected').reason;
        assert.equal(rejected.status, 409);
        assert.equal(rejected.errorCode, 'stale_version');
        assert.equal(db.task.version, 2);
        assert.equal(db.events.length, 1);
        assert.ok(db.statements.some(({ sql }) => /FOR UPDATE OF t/.test(sql)));
        assert.ok(db.statements.some(({ sql }) => sql === 'ROLLBACK'));
    });
});

test('manual call outcome is separate from task state and never fabricates provider evidence', async () => {
    await withDatabase(async (db) => {
        const input = { user: employee, taskId: 1, version: 1, outcome: 'no_answer', remark: 'Synthetic attempt', nextState: 'completed', requestKey: 'manual-call-000001' };
        await recordCall(input);
        await recordCall(input);
        assert.equal(db.calls.length, 1);
        assert.equal(db.calls[0][3], 'no_answer');
        assert.equal(db.task.task_state, 'completed');
        assert.equal(db.task.claimed_by_type, null, 'a call that completes the task leaves no claim');
        assert.equal(db.events[0].type, 'manual_call_logged');
        const insert = db.statements.find(({ sql }) => /INSERT INTO crm\.customer_calls/.test(sql)).sql;
        assert.doesNotMatch(insert, /technical_state|provider_call_id|duration_seconds/);
        assert.match(insert, /COALESCE\(\$9::timestamptz,NOW\(\)\)/, 'a blank attempt time is the database clock');
        await assert.rejects(recordCall({ ...input, version: 2, requestKey: 'manual-call-000002' }), { status: 409 });
    });
});

test('callback changes require a future timezone-aware timestamp; manual evidence cannot be injected', async () => {
    await withDatabase(async (db) => {
        await assert.rejects(recordCall({ user: admin, taskId: 1, version: 1, outcome: 'follow_up', nextState: 'snoozed', dueAt: '2000-01-01T10:00:00+05:30', requestKey: 'manual-call-000003' }), { status: 400 });
        await assert.rejects(recordCall({ user: admin, taskId: 1, version: 1, outcome: 'resolved', durationSeconds: 30, requestKey: 'manual-call-000004' }), { status: 400 });
        assert.equal(db.calls.length, 0);
        assert.equal(db.writes, 0);
    });
});

/* U274 (OQ-15): 'connected' reached the customer (a disposition is optional);
   'switched_off' did not, so it carries none. */
test('recordCall: connected is a reached call with an optional disposition; switched off is unreached and carries none', async () => {
    await withDatabase(async (db) => {
        await assert.rejects(recordCall({ user: employee, taskId: 1, version: 1, requestKey: 'switched-off-call-01', outcome: 'switched_off', disposition: 'satisfied' }),
            (error) => error.status === 400 && error.field === 'disposition');
        assert.equal(db.calls.length, 0);
        await recordCall({ user: employee, taskId: 1, version: 1, requestKey: 'switched-off-call-02', outcome: 'switched_off', nextState: 'in_progress' });
        assert.equal(db.calls.length, 1);
        assert.ok(db.calls[0].includes('switched_off'));
        await recordCall({ user: employee, taskId: 1, version: db.task.version, requestKey: 'connected-call-0001', outcome: 'connected', nextState: 'in_progress' });
        await recordCall({ user: employee, taskId: 1, version: db.task.version, requestKey: 'connected-call-0002', outcome: 'connected', disposition: 'satisfied', nextState: 'in_progress' });
        assert.equal(db.calls.length, 3);
        assert.ok(db.calls[1].includes('connected') && !db.calls[1].includes('satisfied'), 'no disposition was sent');
        assert.ok(db.calls[2].includes('connected') && db.calls[2].includes('satisfied'));
    });
});

test('recordCall validates dispositions, next actions, direction, backdating and links; stores them with the attempt', async () => {
    await withDatabase(async (db) => {
        const base = { user: employee, taskId: 1, version: 1, requestKey: 'structured-call-0001' };
        for (const [input, field] of [
            [{ outcome: 'interested', disposition: 'very_happy' }, 'disposition'],
            [{ outcome: 'no_answer', disposition: 'satisfied' }, 'disposition'],
            [{ outcome: 'interested', disposition: 'do_not_contact' }, 'remark'],
            [{ outcome: 'interested', disposition: 'satisfied', nextAction: 'callback' }, 'nextAction'],
            [{ outcome: 'interested', disposition: 'satisfied', nextAction: 'teleport' }, 'nextAction'],
            [{ outcome: 'interested', disposition: 'satisfied', direction: 'sideways' }, 'direction'],
            [{ outcome: 'interested', disposition: 'satisfied', attemptedAt: new Date(Date.now() - 25 * 3_600_000).toISOString() }, 'attemptedAt'],
            [{ outcome: 'interested', disposition: 'satisfied', attemptedAt: new Date(Date.now() + 3_600_000).toISOString() }, 'attemptedAt'],
            [{ outcome: 'interested', disposition: 'satisfied', linkedBillId: '2026/9/000003' }, 'linkedBillId'],
            [{ outcome: 'interested', disposition: 'satisfied', linkedKittyAccountKey: '9/0012/G2/A2' }, 'linkedKittyAccountKey'],
            [{ outcome: 'teleported' }, 'outcome'],
        ]) {
            await assert.rejects(recordCall({ ...base, ...input }), (error) => error.status === 400 && error.field === field, JSON.stringify(input));
        }
        assert.equal(db.calls.length, 0);
        assert.equal(db.writes, 0);

        const attemptedAt = new Date(Date.now() - 2 * 3_600_000).toISOString();
        /* An RSO links a Kitty account; bill references follow Customer 360 access (tested below). */
        await recordCall({ ...base, requestKey: 'structured-call-0002', outcome: 'interested', disposition: 'interested_in_more', direction: 'inbound',
            remark: 'Wants matching earrings', nextState: 'snoozed', nextAction: 'callback', dueAt: '2099-01-02T12:00:00+05:30',
            attemptedAt, linkedKittyAccountKey: '7/0012/G1/A1' });
        const [call] = db.calls;
        assert.equal(call[2], 'inbound');
        assert.equal(call[3], 'interested');
        assert.equal(call[8], attemptedAt);
        assert.equal(call[9], 'interested_in_more');
        assert.equal(call[10], 'callback');
        assert.equal(call[11], null);
        assert.equal(call[12], '7/0012/G1/A1');
        assert.equal(db.task.task_state, 'snoozed');
        assert.equal(db.task.claimed_by_id, 8, 'the agent who logged the call holds the claim');
    });
});

test('employee cannot cancel or assign another agent and completed-task reopening is manager-only', async () => {
    await withDatabase(async (db) => {
        await assert.rejects(updateTask({ user: employee, taskId: 1, version: 1, action: 'cancel', reason: 'Test', requestKey: 'restricted-0000001' }), { status: 403 });
        await assert.rejects(updateTask({ user: employee, taskId: 1, version: 1, action: 'assign', assigneeId: 9, reason: 'Test', requestKey: 'restricted-0000002' }), { status: 403 });
        db.task.task_state = 'completed';
        await assert.rejects(updateTask({ user: employee, taskId: 1, version: 1, action: 'reopen', reason: 'Test', dueAt: '2099-01-01T10:00:00+05:30', requestKey: 'restricted-0000003' }), { status: 403 });
        assert.equal(db.writes, 0);
    });
});

test('active and overdue queues exclude completed/cancelled tasks and staff scope binds branch plus assignee', async () => {
    await withQueries(countOnly, async (calls) => {
        await listTasks({ user: employee, state: 'overdue', customerId: '7/0012' });
        assert.match(calls[0].sql, /c\.branch_id=ANY\(\$3::int\[\]\)/);
        assert.match(calls[0].sql, /t\.assigned_employee_id=\$1/);
        assert.match(calls[0].sql, /NOT IN \('completed','cancelled'\) AND t\.due_at<NOW\(\)/);
        assert.match(calls[0].sql, /t\.assigned_employee_id IS NULL AND c\.rso_emp_code=\$2::int/);
        assert.doesNotMatch(calls[0].sql, /::text/);
        assert.deepEqual(calls[0].params, [8, 123, [7], '7/0012']);
        assert.deepEqual(calls[1].params.slice(-2), [PAGINATION_PAGE_SIZE, 0]);
        const before = calls.length;
        await assert.rejects(listTasks({ user: { role: 'vendor', account_type: 'vendor', sub: 1 } }), { status: 403 });
        assert.equal(calls.length, before);
        await customerLookup({ user: employee, q: '0012' });
        assert.match(calls.at(-1).sql, /c\.rso_emp_code=\$2::int AND c\.branch_id=ANY\(\$3::int\[\]\)/);
        assert.doesNotMatch(calls.at(-1).sql, /::text/);
        assert.deepEqual(calls.at(-1).params.slice(1, 3), [123, [7]]);
    });
});

test('a user passing assigneeId still gets exactly the self-scope query', async () => {
    await withQueries(countOnly, async (calls) => {
        await listTasks({ user: employee, assigneeId: 9 });
        await listTasks({ user: employee });
        assert.equal(calls[0].sql, calls[2].sql);
        assert.deepEqual(calls[0].params, calls[2].params);
        assert.deepEqual(calls[0].params, [8, 123, [7]]);
        assert.doesNotMatch(calls[0].sql, /assigned_employee_id=\$4|assigned_employee_id IS NULL AND TRUE/);

        calls.length = 0;
        await listTasks({ user: manager, assigneeId: 9 });
        assert.match(calls[0].sql, /t\.assigned_employee_id=\$2/);
        assert.deepEqual(calls[0].params, [[7], 9]);
        calls.length = 0;
        await listTasks({ user: manager, assigneeId: 'unassigned' });
        assert.match(calls[0].sql, /t\.assigned_employee_id IS NULL/);
        await assert.rejects(listTasks({ user: manager, assigneeId: 'someone' }), { status: 400 });
    });
});

test("a manager's showroom filter is intersected with their own showrooms; admins filter any showroom", async () => {
    await withQueries(countOnly, async (calls) => {
        await listTasks({ user: manager, branchIds: '7,9' });
        assert.match(calls[0].sql, /c\.branch_id=ANY\(\$1::int\[\]\) AND t\.task_state NOT IN \('completed','cancelled'\) AND t\.workflow <> 'occasion' AND c\.branch_id=ANY\(\$2::int\[\]\)/);
        assert.deepEqual(calls[0].params, [[7], [7]]);
        calls.length = 0;
        await listTasks({ user: manager, branchIds: [9] });
        assert.deepEqual(calls[0].params, [[7], []], 'a showroom outside scope matches nothing, it never widens scope');
        calls.length = 0;
        await listTasks({ user: admin, branchIds: [9, 9], branchId: 7 });
        assert.match(calls[0].sql, /TRUE AND t\.task_state NOT IN \('completed','cancelled'\) AND t\.workflow <> 'occasion' AND c\.branch_id=ANY\(\$1::int\[\]\)/);
        assert.deepEqual(calls[0].params, [[9, 7]]);
        await assert.rejects(listTasks({ user: admin, branchIds: 'seven' }), { status: 400 });
    });
});

test('due today, due range, workflow and last outcome filters bind India-time bounds on the count and rows alike', async () => {
    await withQueries(countOnly, async (calls) => {
        /* 20:00 UTC on 15 Sep is 01:30 IST on 16 Sep: the business day is the 16th. */
        await listTasks({ user: admin, state: 'due_today' }, { now: Date.parse('2026-09-15T20:00:00Z') });
        const bounds = /t\.due_at >= \(\(\$1::date\)::timestamp AT TIME ZONE 'Asia\/Kolkata'\) AND t\.due_at < \(\(\$1::date \+ 1\)::timestamp AT TIME ZONE 'Asia\/Kolkata'\)/;
        assert.match(calls[0].sql, bounds);
        assert.match(calls[0].sql, /t\.task_state NOT IN \('completed','cancelled'\) AND t\.due_at >=/);
        assert.deepEqual(calls[0].params, ['2026-09-16']);
        assert.match(calls[1].sql, bounds, 'rows use the same predicate as the count');

        calls.length = 0;
        await listTasks({ user: admin, state: 'all', dueFrom: '2026-09-01', dueTo: '2026-09-30', workflow: 'thank_you_purchase', lastOutcome: 'no_answer' });
        const [count, rows] = calls;
        assert.match(count.sql, /t\.workflow=\$1/);
        assert.match(count.sql, /t\.due_at >= \(\(\$2::date\)::timestamp AT TIME ZONE 'Asia\/Kolkata'\)/);
        assert.match(count.sql, /t\.due_at < \(\(\$3::date \+ 1\)::timestamp AT TIME ZONE 'Asia\/Kolkata'\)/);
        assert.match(count.sql, /SELECT DISTINCT ON \(l\.task_id\) l\.task_id, l\.business_outcome AS last_outcome/);
        assert.match(count.sql, /lc\.last_outcome=\$4/);
        assert.doesNotMatch(count.sql, /LATERAL/);
        assert.deepEqual(count.params, ['thank_you_purchase', '2026-09-01', '2026-09-30', 'no_answer']);
        /* The rows carry needs_review (a subquery with its own WHERE), so the
           queue predicate is the last WHERE of each statement. */
        assert.equal(rows.sql.split('WHERE').at(-1).split('ORDER BY t.due_at')[0].trim(), count.sql.split('WHERE').at(-1).trim());

        calls.length = 0;
        await listTasks({ user: admin, state: 'all', lastOutcome: 'none' });
        assert.match(calls[0].sql, /lc\.task_id IS NULL/);
        for (const bad of [{ dueFrom: '2026-02-30' }, { dueFrom: '2026-09-10', dueTo: '2026-09-09' }, { workflow: 'Bad Workflow' }, { lastOutcome: 'teleported' }, { state: 'someday' }]) {
            await assert.rejects(listTasks({ user: admin, ...bad }), { status: 400 }, JSON.stringify(bad));
        }
    });
});

test('queue rows carry workflow, attempts, last outcome and other open tasks from grouped reads', async () => {
    const page = [
        { id: '1', customer_id: '50', task_state: 'assigned', workflow: 'manual_follow_up', source_type: 'manual' },
        { id: '2', customer_id: '50', task_state: 'in_progress', workflow: 'manual_follow_up', source_type: 'sale' },
        { id: '3', customer_id: '51', task_state: 'completed', workflow: 'manual_follow_up', source_type: 'manual' },
        /* An occasion task an older build left active: never counted as open work. */
        { id: '4', customer_id: '51', task_state: 'in_progress', workflow: 'occasion', source_type: 'occasion' },
    ];
    await withQueries((sql) => {
        if (/COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 4 }] };
        if (/FROM crm\.customer_calls l WHERE l\.task_id = ANY/.test(sql)) return { rows: [{ task_id: '2', last_outcome: 'busy', last_attempt_at: '2026-09-15T05:00:00.000Z', attempt_count: 3 }] };
        if (/COUNT\(\*\)::int AS open_count/.test(sql)) return { rows: [{ customer_id: '50', open_count: 2 }, { customer_id: '51', open_count: 1 }] };
        if (/SELECT t\.\*/.test(sql)) return { rows: page };
        throw new Error(`Unexpected query: ${sql}`);
    }, async (calls) => {
        const result = await listTasks({ user: admin, state: 'all' });
        assert.deepEqual(result.rows.map((row) => [row.id, row.attempt_count, row.last_outcome, row.other_active_tasks]), [
            ['1', 0, null, 1], ['2', 3, 'busy', 1], ['3', 0, null, 1], ['4', 0, null, 1],
        ]);
        const facts = calls.find(({ sql }) => /FROM crm\.customer_calls l WHERE l\.task_id = ANY/.test(sql));
        assert.match(facts.sql, /DISTINCT ON \(l\.task_id\)/);
        assert.deepEqual(facts.params, [['1', '2', '3', '4']]);
        const open = calls.find(({ sql }) => /open_count/.test(sql));
        assert.deepEqual(open.params, [['50', '51']]);
        assert.match(open.sql, /t\.task_state NOT IN \('completed','cancelled'\) AND t\.workflow <> 'occasion'/, '"n other open" never counts an occasion task');
    });
});

test('zero-padded and prefixed emp codes scope follow-ups by integer RSO; a code without digits owns nobody', async () => {
    await withQueries(countOnly, async (calls) => {
        for (const [code, expected] of [['09', 9], ['E42', 42]]) {
            calls.length = 0;
            const rso = { ...employee, emp_code: code };
            await listTasks({ user: rso });
            assert.match(calls[0].sql, /c\.rso_emp_code=\$2::int/);
            assert.deepEqual(calls[0].params, [8, expected, [7]]);
            await customerLookup({ user: rso, q: 'Synthetic' });
            assert.match(calls.at(-1).sql, /c\.rso_emp_code=\$2::int AND c\.branch_id=ANY\(\$3::int\[\]\)/);
            assert.deepEqual(calls.at(-1).params.slice(1, 3), [expected, [7]]);
        }

        calls.length = 0;
        const noDigits = { ...employee, emp_code: 'ABC' };
        await listTasks({ user: noDigits });
        assert.match(calls[0].sql, /c\.branch_id=ANY\(\$2::int\[\]\) AND \(t\.assigned_employee_id=\$1 OR FALSE\)/);
        assert.doesNotMatch(calls[0].sql, /rso_emp_code/);
        assert.deepEqual(calls[0].params, [8, [7]]);
        await customerLookup({ user: noDigits, q: 'Synthetic' });
        assert.match(calls.at(-1).sql, /AND FALSE/);
        assert.doesNotMatch(calls.at(-1).sql, /rso_emp_code/);
        assert.equal(calls.at(-1).params.length, 1, 'no RSO, branch or roster parameter is bound, so nothing can be cast');
    });
});

test('canonical RSO number is the first digit run as a positive safe integer', () => {
    for (const [code, expected] of [['09', 9], ['E42', 42], ['SJ0123', 123], [158, 158], ['007-NEHA', 7], [' 42 ', 42]]) {
        assert.equal(rsoEmpNumber({ emp_code: code }), expected, `emp_code ${JSON.stringify(code)}`);
        assert.equal(empCodeKey(code), `E:${expected}`, 'rsoEmpNumber and empCodeKey must agree');
    }
    for (const code of ['ABC', '', null, undefined, '0', '000', '99999999999999999999']) {
        assert.equal(rsoEmpNumber({ emp_code: code }), null, `emp_code ${JSON.stringify(code)}`);
    }
    assert.equal(rsoEmpNumber(null), null);
});

/* W2-10 roster contract: every read that lists showrooms or targets new work
   reads core.v_active_branches with is_active = TRUE. */
test('new work and the showroom filter read the active roster (core.v_active_branches, is_active = TRUE)', async () => {
    const roster = (sql, params) => {
        if (/FROM core\.v_active_branches/.test(sql)) {
            assert.match(sql, /WHERE is_active = TRUE/);
            return { rows: ROSTER.filter((branch) => params[0] === null || params[0].includes(branch.id)) };
        }
        if (/FROM hr\.employees/.test(sql)) return { rows: [{ id: 8, full_name: 'Synthetic agent', emp_code: '123' }] };
        if (/SELECT DISTINCT t\.workflow/.test(sql)) return { rows: [{ workflow: 'thank_you_purchase' }] };
        return { rows: [] };
    };
    await withQueries(roster, async (calls) => {
        await customerLookup({ user: manager, q: 'Synthetic' });
        const rosterRead = calls.find(({ sql }) => /core\.v_active_branches/.test(sql));
        assert.deepEqual(rosterRead.params, [[7]]);
        assert.match(calls.at(-1).sql, /c\.branch_id=ANY\(\$2::int\[\]\) AND c\.branch_id=ANY\(\$3::int\[\]\)/);
        assert.deepEqual(calls.at(-1).params.slice(1), [[7], [7]]);

        calls.length = 0;
        const options = await filterOptions({ user: manager });
        assert.deepEqual(options.showrooms, [{ branch_id: 7, code: 'TEST', name: 'Synthetic showroom', active_since: new Date('2026-01-01').toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) }]);
        assert.deepEqual(options.assignees.map((row) => row.id), [8]);
        assert.deepEqual(calls.find(({ sql }) => /FROM hr\.employees/.test(sql)).params, [[7]]);
        assert.deepEqual(options.workflows, ['manual_follow_up', 'thank_you_purchase']);
        assert.equal(options.assignee_filter, true);
        assert.equal(options.dispositions.length, 8);

        calls.length = 0;
        const own = await filterOptions({ user: employee });
        assert.deepEqual(own.assignees, []);
        assert.equal(own.assignee_filter, false);
        assert.equal(calls.some(({ sql }) => /^\s*SELECT (?:DISTINCT )?e\.id,\s*e\.full_name FROM hr\.employees/.test(sql)), false);
    });
    await withDatabase(async (db) => {
        await createTask({ user: manager, customerId: '7/0012', reason: 'Roster check', dueAt: '2099-01-01T10:00:00+05:30', requestKey: 'roster-contract-0001' });
        const lookup = db.statements.find(({ sql }) => /FROM crm\.customers c WHERE c\.unique_customer_id/.test(sql));
        assert.match(lookup.sql, /c\.branch_id=ANY\(\$2::int\[\]\) AND c\.branch_id=ANY\(\$3::int\[\]\)/);
        assert.deepEqual(lookup.params, ['7/0012', [7], [7]]);
        assert.ok(db.statements.some(({ sql }) => /FROM core\.v_active_branches[\s\S]*is_active = TRUE/.test(sql)));
    });
});

test('a follow-up for a customer outside the RSO number is refused, and ABC cannot create one', async () => {
    await withDatabase(async (db) => {
        const statements = () => db.statements.filter(({ sql }) => /FROM crm\.customers c WHERE c\.unique_customer_id/.test(sql));
        const input = { customerId: '7/0012', reason: 'Synthetic reminder', dueAt: '2099-01-01T10:00:00+05:30', requestKey: 'rso-scope-request-0001' };
        await createTask({ ...input, user: { ...employee, emp_code: '0123' } });
        assert.match(statements().at(-1).sql, /c\.rso_emp_code=\$2::int AND c\.branch_id=ANY\(\$3::int\[\]\)[\s\S]*?AND c\.branch_id=ANY\(\$4::int\[\]\)/);
        assert.deepEqual(statements().at(-1).params, ['7/0012', 123, [7], [7]]);

        await assert.rejects(createTask({ ...input, user: { ...employee, emp_code: 'ABC' }, requestKey: 'rso-scope-request-0002' }), { status: 404 });
        assert.match(statements().at(-1).sql, /WHERE c\.unique_customer_id=\$1 AND FALSE/);
        assert.deepEqual(statements().at(-1).params, ['7/0012']);
        assert.equal(db.writes, 1);
    });
});

/* CRM-04: a source reference must belong to the task's customer. */
test('createTask validates source references against the customer: foreign bill or Kitty account is 400', async () => {
    await withDatabase(async (db) => {
        const base = { user: admin, customerId: '7/0012', reason: 'Thank-you call', dueAt: '2099-01-01T10:00:00+05:30' };
        for (const [input, field] of [
            [{ sourceType: 'sale', sourceRef: '2026/9/000003' }, 'sourceRef'],
            [{ sourceType: 'kitty_account', sourceRef: '9/0012/G2/A2' }, 'sourceRef'],
            [{ sourceType: 'sale' }, 'sourceRef'],
            [{ sourceType: 'occasion', sourceRef: '2026-11-21' }, 'sourceRef'],
            [{ sourceType: 'manual', sourceRef: '2026/7/000001' }, 'sourceRef'],
            [{ sourceType: 'inactivity' }, 'sourceType'],
            [{ sourceType: 'rumour' }, 'sourceType'],
        ]) {
            await assert.rejects(createTask({ ...base, ...input, requestKey: `source-check-${field}-${db.statements.length}` }),
                (error) => error.status === 400 && error.field === field, JSON.stringify(input));
        }
        assert.equal(db.writes, 0);
        await createTask({ ...base, sourceType: 'sale', sourceRef: '2026/7/000001', requestKey: 'source-check-sale-ok' });
        assert.equal(db.task.source_type, 'sale');
        assert.equal(db.task.source_ref, '2026/7/000001');
        /* 29 Feb birthday is observed on 28 Feb in 2027. */
        db.openTasks = [{ id: '1' }];
        await createTask({ ...base, sourceType: 'occasion', sourceRef: '2027-02-28', confirmOverlap: true, requestKey: 'source-check-occasion' });
        assert.equal(db.task.source_ref, '2027-02-28');
        await createTask({ ...base, sourceType: 'kitty_account', sourceRef: '7/0012/G1/A1', confirmOverlap: true, requestKey: 'source-check-kitty-ok' });
        assert.equal(db.task.source_type, 'kitty_account');
    });
});

/* CRM-18: an open task for the customer needs an explicit confirmation. */
test('a second createTask for a customer with an open task is 409 overlapping and succeeds with confirmOverlap', async () => {
    await withDatabase(async (db) => {
        db.openTasks = [{ id: '1', workflow: 'manual_follow_up', task_state: 'assigned', due_at: '2099-01-01T04:30:00.000Z', assignee_name: 'Synthetic agent' }];
        const input = { user: admin, customerId: '7/0012', reason: 'Second reminder', dueAt: '2099-01-02T10:00:00+05:30', requestKey: 'overlap-request-0001' };
        await assert.rejects(createTask(input), (error) => error.status === 409 && error.errorCode === 'overlapping_tasks'
            && error.details.overlapping.length === 1 && error.details.overlapping[0].id === '1');
        assert.equal(db.writes, 0);
        const lock = db.statements.filter(({ sql }) => /pg_advisory_xact_lock/.test(sql)).map(({ params }) => params[0]);
        assert.ok(lock.includes('crm-customer-tasks:50'), 'concurrent creates for one customer serialise');
        const overlapSql = db.statements.find(({ sql }) => /WHERE t\.customer_id=\$1 AND t\.task_state/.test(sql)).sql;
        assert.doesNotMatch(overlapSql, /t\.reason/, 'another agent\'s reason is not disclosed');
        assert.match(overlapSql, /AND t\.workflow <> 'occasion'/, 'a celebration day is never an overlapping follow-up');

        const { state, res } = responseRecorder();
        await createController({ user: admin, body: { ...input, user: undefined, requestKey: 'overlap-request-0002' } }, res);
        assert.equal(state.status, 409);
        assert.equal(state.body.code, 'overlapping_tasks');
        assert.equal(state.body.overlapping.length, 1);
        assert.match(state.body.message, /already has an open follow-up/);

        await createTask({ ...input, confirmOverlap: true });
        assert.equal(db.writes, 1);
        assert.equal(db.events.at(-1).type, 'task_created');
    });
});

/* CRM-18: the claim lease and manager take-over. */
test('a different person inside the 30-minute claim gets 409; a manager take-over is audited; expired claims do not block', async () => {
    await withDatabase(async (db) => {
        db.task = { ...db.task, task_state: 'in_progress', claimed_by_type: 'employee', claimed_by_id: 9, claimed_by_name: 'Other agent', claimed_at: new Date(Date.now() - 5 * 60_000).toISOString() };
        const call = { taskId: 1, version: 1, outcome: 'no_answer', nextState: 'in_progress' };
        await assert.rejects(recordCall({ ...call, user: employee, requestKey: 'claim-request-000001' }), (error) => error.status === 409
            && error.errorCode === 'task_claimed' && error.details.claimed_by_name === 'Other agent' && error.details.lease_minutes === 30);
        await assert.rejects(recordCall({ ...call, user: employee, takeOver: true, requestKey: 'claim-request-000002' }), { status: 403 });
        await assert.rejects(updateTask({ user: manager, taskId: 1, version: 1, action: 'start', reason: 'Calling', requestKey: 'claim-request-000003' }), { status: 409 });
        const recorded = responseRecorder();
        await callController({ user: manager, params: { taskId: '1' }, body: { ...call, requestKey: 'claim-request-000004' } }, recorded.res);
        assert.equal(recorded.state.status, 409);
        assert.equal(recorded.state.body.code, 'task_claimed');
        assert.equal(recorded.state.body.claimed_by_name, 'Other agent');
        assert.ok(recorded.state.body.claimed_at);
        assert.equal(db.writes, 0);
        assert.equal(db.calls.length, 0);

        await recordCall({ ...call, user: manager, takeOver: true, requestKey: 'claim-request-000005' });
        assert.deepEqual(db.events.map((event) => event.type), ['task_claim_takeover', 'manual_call_logged']);
        assert.equal(db.events[0].key, 'claim-request-000005:takeover');
        assert.equal(JSON.parse(db.events[0].before).claimed_by_name, 'Other agent');
        assert.match(db.events[0].reason, /Took over from Other agent/);
        assert.equal(db.task.claimed_by_id, 20);
        assert.equal(db.task.claimed_by_name, 'Synthetic manager');

        /* The claimant refreshes their own claim without a take-over. */
        await updateTask({ user: manager, taskId: 1, version: 2, action: 'start', reason: 'Still calling', requestKey: 'claim-request-000006' });
        assert.equal(db.events.at(-1).type, 'task_start');
        assert.equal(db.events.filter((event) => event.type === 'task_claim_takeover').length, 1);

        /* An expired claim no longer blocks anyone. */
        db.task.claimed_at = new Date(Date.now() - 31 * 60_000).toISOString();
        await recordCall({ ...call, version: 3, user: admin, requestKey: 'claim-request-000007' });
        assert.equal(db.task.claimed_by_type, 'admin');

        /* W2-07 note: reassignment clears the claim. The admin's call above
           holds a live claim, so the manager's reassignment is a take-over. */
        await assert.rejects(updateTask({ user: manager, taskId: 1, version: 4, action: 'assign', assigneeId: 8, reason: 'Hand over', requestKey: 'claim-request-000008' }),
            (error) => error.status === 409 && error.errorCode === 'task_claimed');
        await updateTask({ user: manager, taskId: 1, version: 4, action: 'assign', assigneeId: 8, reason: 'Hand over', takeOver: true, requestKey: 'claim-request-000009' });
        assert.equal(db.task.claimed_by_type, null);
        assert.equal(db.task.claimed_at, null);
        const write = db.statements.filter(({ sql }) => /UPDATE crm\.customer_tasks/.test(sql)).at(-1);
        assert.deepEqual(write.params.slice(4), [null, null, null, false]);
        assert.deepEqual(db.events.slice(-2).map((event) => event.type), ['task_claim_takeover', 'task_assign']);
    });
});

/* Owner decision U078 (answer of 19-Sep): re-assigning a follow-up to the
   employee who holds its live claim moves no one's claim. It goes through
   quietly: no 409, no take-over audit, the claim and its time are kept and
   the task stays in progress. Any other assignee still needs the take-over. */
test('assigning a follow-up to the employee holding its live claim keeps the claim without a take-over; another assignee still gets 409', async () => {
    await withDatabase(async (db) => {
        const claimedAt = new Date(Date.now() - 5 * 60_000).toISOString();
        const claimedBy8 = { task_state: 'in_progress', assigned_employee_id: 9, claimed_by_type: 'employee', claimed_by_id: 8, claimed_by_name: 'Synthetic agent', claimed_at: claimedAt };
        db.task = { ...db.task, ...claimedBy8 };

        /* A different employee is a real change of owner: 409 without take-over. */
        await assert.rejects(updateTask({ user: manager, taskId: 1, version: 1, action: 'assign', assigneeId: 9, reason: 'Rebalance the queue', requestKey: 'same-claim-assign-0001' }),
            (error) => error.status === 409 && error.errorCode === 'task_claimed' && error.details.claimed_by_name === 'Synthetic agent');
        assert.equal(db.writes, 0);

        /* The claim holder: no takeOver, no 409, the claim and its time stay. */
        await updateTask({ user: manager, taskId: 1, version: 1, action: 'assign', assigneeId: 8, reason: 'Give it to the caller', requestKey: 'same-claim-assign-0002' });
        assert.equal(db.task.assigned_employee_id, 8);
        assert.equal(db.task.task_state, 'in_progress', 'the claim holder is working on it even though the previous assignee was someone else');
        assert.deepEqual([db.task.claimed_by_type, db.task.claimed_by_id, db.task.claimed_by_name], ['employee', 8, 'Synthetic agent']);
        assert.equal(db.task.claimed_at, claimedAt, 'the claim time is kept, not re-stamped');
        const write = db.statements.filter(({ sql }) => /UPDATE crm\.customer_tasks/.test(sql)).at(-1);
        assert.deepEqual(write.params.slice(4), ['employee', 8, 'Synthetic agent', false]);
        assert.deepEqual(db.events.map((event) => event.type), ['task_assign']);

        /* An admin doing the same is just as quiet. */
        await updateTask({ user: admin, taskId: 1, version: 2, action: 'assign', assigneeId: '8', reason: 'Confirm the owner', requestKey: 'same-claim-assign-0003' });
        assert.deepEqual([db.task.task_state, db.task.claimed_by_id, db.task.claimed_at], ['in_progress', 8, claimedAt]);
        assert.equal(db.events.filter((event) => event.type === 'task_claim_takeover').length, 0);
        assert.equal(db.events.filter((event) => event.type === 'task_assign').length, 2);

        /* The holder is compared by type and id: an admin account with the same
           number as employee 8 is someone else, so this is still a take-over. */
        db.task = { ...db.task, claimed_by_type: 'admin', claimed_by_id: 8, claimed_by_name: 'Admin eight', claimed_at: claimedAt };
        await assert.rejects(updateTask({ user: manager, taskId: 1, version: 3, action: 'assign', assigneeId: 8, reason: 'Hand back', requestKey: 'same-claim-assign-0004' }),
            (error) => error.status === 409 && error.errorCode === 'task_claimed');

        /* A different employee with an audited take-over keeps today's behaviour. */
        db.task = { ...db.task, ...claimedBy8, assigned_employee_id: 8 };
        await updateTask({ user: manager, taskId: 1, version: 3, action: 'assign', assigneeId: 9, reason: 'Cover leave', takeOver: true, requestKey: 'same-claim-assign-0005' });
        assert.deepEqual([db.task.task_state, db.task.claimed_by_type, db.task.claimed_at], ['assigned', null, null]);
        assert.deepEqual(db.events.slice(-2).map((event) => event.type), ['task_claim_takeover', 'task_assign']);
    });
});

/* CRM-18 claim rule: every write that moves or ends someone else's live claim
   needs an audited manager take-over; a note leaves the claim alone. */
test('reschedule, complete, cancel and assign inside another person\'s claim need a manager take-over; a note does not', async () => {
    await withDatabase(async (db) => {
        const claimedBy = (id, name, minutesAgo = 5) => ({ task_state: 'in_progress', claimed_by_type: 'employee', claimed_by_id: id, claimed_by_name: name, claimed_at: new Date(Date.now() - minutesAgo * 60_000).toISOString() });
        db.task = { ...db.task, ...claimedBy(9, 'Other agent') };
        const later = '2099-01-05T10:00:00+05:30';
        for (const [input, suffix] of [
            [{ user: employee, action: 'reschedule', dueAt: later }, '01'],
            [{ user: employee, action: 'complete' }, '02'],
            [{ user: manager, action: 'cancel' }, '03'],
            [{ user: manager, action: 'assign', assigneeId: 8 }, '04'],
        ]) {
            await assert.rejects(updateTask({ taskId: 1, version: 1, reason: 'Busy customer', requestKey: `claim-guard-request-${suffix}`, ...input }),
                (error) => error.status === 409 && error.errorCode === 'task_claimed' && error.details.claimed_by_name === 'Other agent', input.action);
        }
        await assert.rejects(updateTask({ user: employee, taskId: 1, version: 1, action: 'complete', reason: 'Done', takeOver: true, requestKey: 'claim-guard-request-05' }), { status: 403 });
        assert.equal(db.writes, 0);

        /* A note needs no take-over and keeps the other person's claim. */
        await updateTask({ user: employee, taskId: 1, version: 1, action: 'note', reason: 'Customer asked for designs', requestKey: 'claim-guard-request-06' });
        assert.deepEqual([db.task.claimed_by_id, db.task.claimed_by_name], [9, 'Other agent']);
        assert.equal(db.events.at(-1).type, 'task_note');

        /* A manager's take-over on complete is audited before the action and clears the claim. */
        await updateTask({ user: manager, taskId: 1, version: 2, action: 'complete', reason: 'Resolved at the counter', takeOver: true, requestKey: 'claim-guard-request-07' });
        assert.deepEqual(db.events.slice(-2).map((event) => event.type), ['task_claim_takeover', 'task_complete']);
        assert.equal(db.events.at(-2).key, 'claim-guard-request-07:takeover');
        assert.deepEqual([db.task.task_state, db.task.claimed_by_type, db.task.claimed_at], ['completed', null, null]);

        /* The holder reschedules their own claim, and an expired claim blocks nobody. */
        db.task = { ...db.task, ...claimedBy(8, 'Synthetic agent') };
        await updateTask({ user: employee, taskId: 1, version: 3, action: 'reschedule', dueAt: later, reason: 'Customer travelling', requestKey: 'claim-guard-request-08' });
        assert.equal(db.events.at(-1).type, 'task_reschedule');
        db.task = { ...db.task, ...claimedBy(9, 'Other agent', 31) };
        await updateTask({ user: employee, taskId: 1, version: 4, action: 'complete', reason: 'Spoke to customer', requestKey: 'claim-guard-request-09' });
        assert.equal(db.events.filter((event) => event.type === 'task_claim_takeover').length, 1);
    });
});

/* CRM-04 with the Customer 360 bill-list policy (owner decision OQ-05 and
   batch 7, W8-04): every staff role may reference a bill of a customer in its
   own Customer 360 scope, so a foreign bill is the ordinary "not linked" 400.
   A role outside CUSTOMER_PROFILE_ROLES is refused before any bill lookup,
   and bill ids are hidden on read when the customer is outside the scope. */
test('bill references follow Customer 360 access: staff roles link their customers\' bills, a foreign bill is a 400; ids are hidden on read outside the scope', async () => {
    for (const role of ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user']) {
        assert.equal(billReferencesAllowed({ role }), true, role);
    }
    for (const role of ['inventory', 'vendor', '__proto__', undefined]) assert.equal(billReferencesAllowed({ role }), false, String(role));
    await withDatabase(async (db) => {
        const notLinked = (field) => (error) => error.status === 400 && error.field === field && /not linked to this customer/.test(error.message);
        for (const [user, suffix] of [[employee, '1'], [manager, '2']]) {
            await assert.rejects(createTask({ user, customerId: '7/0012', reason: 'Thank-you call', dueAt: '2099-01-01T10:00:00+05:30',
                sourceType: 'sale', sourceRef: '2026/9/000003', requestKey: `bill-policy-create-${suffix}` }), notLinked('sourceRef'));
            await assert.rejects(recordCall({ user, taskId: 1, version: 1, outcome: 'interested', linkedBillId: '2026/9/000003', requestKey: `bill-policy-call-000${suffix}` }), notLinked('linkedBillId'));
        }
        assert.ok(db.statements.some(({ sql }) => /payments\.v_bill_net/.test(sql)), 'inside the policy the bill is looked up');
        assert.equal(db.writes, 0);
        const lookups = db.statements.length;
        await assert.rejects(createTask({ user: { role: 'inventory', account_type: 'employee', sub: 30, branch_ids: [7] }, customerId: '7/0012',
            reason: 'Thank-you call', dueAt: '2099-01-01T10:00:00+05:30', sourceType: 'sale', sourceRef: '2026/7/000001', requestKey: 'bill-policy-create-3' }), { status: 403 });
        assert.equal(db.statements.length, lookups, 'a role outside the policy is refused before any query');
        await recordCall({ user: employee, taskId: 1, version: 1, outcome: 'interested', linkedBillId: '2026/7/000001', requestKey: 'bill-policy-call-0004' });
        assert.equal(db.calls[0][11], '2026/7/000001');
        await createTask({ user: manager, customerId: '7/0012', reason: 'Thank-you call', dueAt: '2099-01-01T10:00:00+05:30',
            sourceType: 'sale', sourceRef: '2026/7/000001', requestKey: 'bill-policy-create-4' });
        assert.deepEqual([db.task.source_type, db.task.source_ref], ['sale', '2026/7/000001']);
    });
    const sale = { ...freshTask(), id: '3', source_type: 'sale', source_ref: '2026/7/000001', claim_active: false };
    const responder = (inScope) => (sql) => {
        if (/COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 1 }] };
        if (/SELECT t\.\*/.test(sql)) return { rows: [{ ...sale }] };
        if (/FROM crm\.v_customers c\s+WHERE c\.id = ANY\(\$1::bigint\[\]\)/.test(sql)) return { rows: inScope ? [{ id: sale.customer_id }] : [] };
        return { rows: [] };
    };
    await withQueries(responder(false), async () => {
        const [hidden] = (await listTasks({ user: employee, state: 'all' })).rows;
        assert.deepEqual([hidden.source_type, hidden.source_ref, hidden.source_ref_restricted], ['sale', null, true]);
        const [shown] = (await listTasks({ user: admin, state: 'all' })).rows;
        assert.deepEqual([shown.source_ref, shown.source_ref_restricted], ['2026/7/000001', undefined]);
    });
    await withQueries(responder(true), async () => {
        for (const user of [employee, manager]) {
            const [shown] = (await listTasks({ user, state: 'all' })).rows;
            assert.deepEqual([shown.source_ref, shown.source_ref_restricted], ['2026/7/000001', undefined], user.role);
        }
    });
    await withQueries((sql) => (/FROM core\.v_active_branches/.test(sql) ? { rows: ROSTER } : { rows: [] }), async () => {
        assert.equal((await filterOptions({ user: employee })).bill_references, true);
        assert.equal((await filterOptions({ user: manager })).bill_references, true);
        assert.equal((await filterOptions({ user: admin })).bill_references, true);
    });
});

/* The attempt-window CHECK compares with the database clock. */
test('an attempt time the database clock refuses is a 400 on attemptedAt, not a 500', async () => {
    const originalError = console.error;
    console.error = () => {};
    try {
        await withDatabase(async (db) => {
            db.callInsertError = Object.assign(new Error('new row violates check constraint'), { code: '23514', constraint: 'customer_calls_manual_attempt_window' });
            const attemptedAt = new Date(Date.now() - 60_000).toISOString();
            await assert.rejects(recordCall({ user: employee, taskId: 1, version: 1, outcome: 'busy', attemptedAt, requestKey: 'attempt-window-db-0001' }),
                (error) => error.status === 400 && error.field === 'attemptedAt' && /server clock/.test(error.message));
            assert.ok(db.statements.some(({ sql }) => sql === 'ROLLBACK'));
            const { state, res } = responseRecorder();
            await callController({ user: employee, params: { taskId: '1' }, body: { version: 1, outcome: 'busy', attemptedAt, requestKey: 'attempt-window-db-0002' } }, res);
            assert.deepEqual([state.status, state.body.field], [400, 'attemptedAt']);
            /* Any other constraint stays a server error. */
            db.callInsertError = Object.assign(new Error('other check'), { code: '23514', constraint: 'customer_calls_actor_id_required' });
            const other = responseRecorder();
            await callController({ user: employee, params: { taskId: '1' }, body: { version: 1, outcome: 'busy', requestKey: 'attempt-window-db-0003' } }, other.res);
            assert.equal(other.state.status, 500);
            assert.equal(db.calls.length, 0);
        });
    } finally { console.error = originalError; }
});

/* CRM-20: reassignment changes the owner, not the task's progress. */
test('reassigning a snoozed follow-up keeps it snoozed with its due time and changes only the assignee', async () => {
    await withDatabase(async (db) => {
        const due = '2099-02-01T05:30:00.000Z';
        db.task = { ...db.task, task_state: 'snoozed', due_at: due };
        await updateTask({ user: admin, taskId: 1, version: 1, action: 'assign', assigneeId: 9, reason: 'Cover leave', requestKey: 'reassign-snoozed-0001' });
        assert.equal(db.task.task_state, 'snoozed');
        assert.equal(db.task.due_at, due);
        assert.equal(db.task.assigned_employee_id, 9);
        const write = db.statements.find(({ sql }) => /UPDATE crm\.customer_tasks/.test(sql));
        assert.deepEqual(write.params.slice(0, 4), ['1', 'snoozed', due, 9]);
        assert.equal(db.events[0].type, 'task_assign');
        assert.equal(JSON.parse(db.events[0].before).task_state, 'snoozed');

        await updateTask({ user: admin, taskId: 1, version: 2, action: 'assign', assigneeId: '', reason: 'Back to the pool', requestKey: 'reassign-snoozed-0002' });
        assert.equal(db.task.task_state, 'snoozed', 'removing the owner of a snoozed callback does not wake it');
        assert.equal(db.task.assigned_employee_id, null);
        assert.equal(db.task.due_at, due);
    });
});

test('an in-progress follow-up stays in progress for the same owner, is assigned for a new owner and reopens when unassigned', async () => {
    await withDatabase(async (db) => {
        const due = db.task.due_at;
        const assign = (version, assigneeId, suffix) => updateTask({ user: admin, taskId: 1, version, action: 'assign', assigneeId, reason: 'Rebalance the queue', requestKey: `reassign-progress-${suffix}` });
        db.task.task_state = 'in_progress';
        await assign(1, 8, '0001');
        assert.equal(db.task.task_state, 'in_progress');
        assert.equal(db.task.assigned_employee_id, 8);
        await assign(2, 9, '0002');
        assert.equal(db.task.task_state, 'assigned');
        assert.equal(db.task.assigned_employee_id, 9);
        db.task.task_state = 'in_progress';
        await assign(3, '', '0003');
        assert.equal(db.task.task_state, 'open');
        assert.equal(db.task.assigned_employee_id, null);
        await assign(4, 8, '0004');
        assert.equal(db.task.task_state, 'assigned');
        assert.equal(db.task.due_at, due);
        assert.equal(db.events.length, 4);
    });
});

/* CRM-08 and CRM-19: the call panel context and named change history. */
const detailResponder = ({ identity = true, kittyFails = false, purchaseFails = false, role, review = null, dispositionsNote = null } = {}) => (sql, params) => {
    if (/SELECT t\.\*/.test(sql)) return { rows: [{ ...freshTask(), mobile: '0000000000', branch_code: 'TEST', source_type: 'sale', source_ref: '2026/7/000001', claim_active: false }] };
    if (/FROM crm\.system_flags WHERE flag=\$1/.test(sql)) return { rows: dispositionsNote ? [{ note: dispositionsNote }] : [] };
    if (/a\.event_type IN \(\$2, \$3\)/.test(sql)) {
        assert.deepEqual(params, ['1', 'source_review_required', 'source_review_cleared']);
        return { rows: review ? [review] : [] };
    }
    if (/COUNT\(\*\)::int AS total FROM crm\.customer_activity_events/.test(sql)) return { rows: [{ total: 2 }] };
    if (/FROM crm\.customer_activity_events a LEFT JOIN crm\.customer_calls l/.test(sql)) {
        assert.match(sql, /LEFT JOIN hr\.employees eb ON eb\.id = CASE/);
        assert.match(sql, /LEFT JOIN hr\.employees ea ON ea\.id = CASE/);
        return { rows: [{ id: '2', event_type: 'task_assign', before_state: { assigned_employee_id: 8 }, after_state: { assigned_employee_id: 9 }, before_assignee_name: 'Synthetic agent', after_assignee_name: 'Other agent', linked_bill_id: '2026/7/000001' }] };
    }
    if (/FROM crm\.customers c WHERE c\.id=\$1/.test(sql)) {
        assert.deepEqual(params, ['50'], 'occasions are read by the task customer id');
        return { rows: [{ birthday: '1992-02-29', anniversary: null }] };
    }
    if (/WHERE t\.customer_id=\$1 AND t\.id<>\$2/.test(sql)) return { rows: [{ id: '4', workflow: 'manual_follow_up', task_state: 'open', due_at: '2099-01-03T04:30:00.000Z' }] };
    if (/FROM crm\.customer_calls l JOIN crm\.customer_tasks t/.test(sql)) return { rows: [{ id: '9', task_id: '4', business_outcome: 'busy', remark: 'Try after lunch', actor_name: 'Other agent', attempt_at: '2026-09-14T06:00:00.000Z' }] };
    if (/FROM crm\.scheme_call_events e JOIN crm\.scheme_call_tasks st/.test(sql)) {
        assert.deepEqual(params, [7, '0012'], 'scheme history is read by exact showroom and customer key');
        return { rows: [{ event_id: '3', call_status: 'payment_promised', remark: 'Will pay Friday', actor_name: 'Scheme RSO', created_at: '2026-09-13T06:00:00.000Z' }] };
    }
    if (/FROM kitty\.scheme_customer_accounts k/.test(sql)) {
        if (kittyFails) throw Object.assign(new Error('relation kitty.scheme_customer_accounts does not exist'), { code: '42P01' });
        assert.deepEqual(params, [7, '0012']);
        assert.match(sql, /k\.seen_now=TRUE/);
        return { rows: [{ source_record_key: '7/0012/G1/A1', scheme_account_no: 'A1', scheme_group_id: 'G1', pending_installments: 2 }] };
    }
    if (/FROM crm\.v_customers c/.test(sql)) return { rows: identity ? [{ customer_name: 'Synthetic customer', customer_id: '0012', branch_code: 'TEST', rso_name: 'RSO' }] : [] };
    if (/AS total_bills/.test(sql)) return { rows: [{ total_bills: 2, lifetime_gross: '150.00', lifetime_return: '25.00', lifetime_net: '125.00', first_purchase: '2026-01-02', last_purchase: '2026-08-09' }] };
    /* U275: the eligible sale-bill summary and the bill freshness note. */
    if (/key_bill_states/.test(sql)) {
        if (purchaseFails) throw new Error('synthetic purchase summary failure');
        return { rows: [{ unique_customer_id: '7/0012', eligible_bill_count: 1, eligible_net: '100.00', average_bill_value: '100.00',
            last_qualifying_bill_id: '2026/7/000001', last_qualifying_invoice_no: '000001', last_qualifying_purchase: '2026-08-09', last_qualifying_net: '100.00' }] };
    }
    if (/FROM payments\.system_flags WHERE flag = \$1/.test(sql)) return { rows: [{ note: JSON.stringify({ ok: false, last_success_at: '2026-09-01T00:00:00.000Z' }) }] };
    if (/FROM payments\.v_bill_net b WHERE b\.linked_unique_customer_id=\$1/.test(sql)) {
        assert.equal(role, 'super_admin', 'individual bills follow the Customer 360 profile roles');
        return { rows: [{ unique_bill_id: '2026/7/000001', invoice_no: '000001', bill_first_date: '2026-08-09', net_amt: '125.00' }] };
    }
    throw new Error(`Unexpected detail query: ${sql}`);
};

test("taskDetail for a 'user' returns Kitty accounts and recent remarks but no bill context when the policy is restricted", async () => {
    await withQueries(detailResponder({ identity: false, role: 'user' }), async (calls) => {
        const detail = await taskDetail({ user: employee, taskId: 1 });
        const { context } = detail;
        assert.equal(context.kitty_accounts.length, 1);
        assert.equal(context.recent_customer_calls[0].remark, 'Try after lunch');
        assert.equal(context.recent_scheme_calls[0].remark, 'Will pay Friday');
        assert.equal(context.other_active_tasks[0].id, '4');
        assert.match(calls.find(({ sql }) => /WHERE t\.customer_id=\$1 AND t\.id<>\$2/.test(sql)).sql, /AND t\.workflow <> 'occasion'/,
            'other open follow-ups leave out occasion tasks');
        assert.equal(context.bill_context, null);
        assert.equal(context.bill_context_reason, 'restricted');
        assert.equal(context.recent_bills, null);
        assert.equal(context.recent_bills_reason, 'restricted');
        assert.deepEqual(context.source, { type: 'sale', ref: null, bill: null, reason: 'restricted' }, 'the bill id is not disclosed outside the policy');
        assert.deepEqual([detail.task.source_type, detail.task.source_ref, detail.task.source_ref_restricted], ['sale', null, true]);
        assert.deepEqual([detail.history[0].linked_bill_id, detail.history[0].linked_bill_restricted], [null, true]);
        assert.equal(context.occasions.length, 1);
        assert.equal(context.occasions[0].type, 'birthday');
        assert.match(context.occasions[0].date, /^\d{4}-02-2[89]$/, '29 February is observed on the day crm.occurrence_on gives');
        assert.deepEqual(context.unavailable, []);
        assert.equal(calls.some(({ sql }) => /AS total_bills|key_bill_states|payments\.system_flags/.test(sql)), false, 'no totals, eligible or freshness query outside the policy');
        assert.equal(detail.history[0].before_assignee_name, 'Synthetic agent');
        assert.equal(detail.history[0].after_assignee_name, 'Other agent');
        assert.equal(detail.dispositions.length, 8);
        assert.equal(detail.dispositions_source, 'standard');
        assert.equal(detail.task.needs_review, false);
        assert.equal(detail.source_review, null);
        assert.equal(detail.managed_by, 'follow_ups');
        assert.equal(detail.claim_lease_minutes, 30);
    });
});

test('taskDetail for the owner carries linked-bill totals and the source bill; a failed part is unavailable, never empty', async () => {
    const originalError = console.error;
    console.error = () => {};
    try {
        await withQueries(detailResponder({ identity: true, kittyFails: true, role: 'super_admin' }), async () => {
            const { context, task, history } = await taskDetail({ user: admin, taskId: 1 });
            assert.equal(task.source_ref, '2026/7/000001');
            assert.equal(history[0].linked_bill_id, '2026/7/000001');
            assert.equal(context.source.ref, '2026/7/000001');
            /* OQ-14 (U275): Last purchase and Net purchase are the eligible sale
               bills; linked_bills and linked_net stay labelled as linked records
               (advance and booking documents included). */
            assert.deepEqual(context.bill_context, {
                purchase_status: 'ok', purchase_basis: 'observed_qualifying_mis_definition', purchase_as_of: context.bill_context.purchase_as_of,
                eligible_bills: 1, eligible_net: '100.00', last_bill_date: '2026-08-09',
                last_bill: { unique_bill_id: '2026/7/000001', invoice_no: '000001', purchase_date: '2026-08-09', net: '100.00' },
                linked_status: 'ok', linked_bills: 2, linked_net: '125.00',
                bills_as_of: '2026-09-01T00:00:00.000Z', stale: true, stale_reason: 'refresh_failed',
                access_scope: 'full_business', history_basis: 'all_available_linked_records',
            });
            assert.match(context.bill_context.purchase_as_of, /^\d{4}-\d{2}-\d{2}$/);
            assert.equal(context.bill_context_reason, null);
            assert.equal(context.recent_bills.length, 1);
            assert.equal(context.source.bill.invoice_no, '000001');
            assert.equal(context.kitty_accounts, null);
            assert.deepEqual(context.unavailable, ['kitty_accounts']);
        });
    } finally { console.error = originalError; }
});

test('taskDetail: a failed eligible purchase part reads unavailable with null figures, never restricted or zero', async () => {
    const originalWarn = console.warn;
    const warnings = [];
    console.warn = (...args) => { warnings.push(args.join(' ')); };
    try {
        await withQueries(detailResponder({ identity: true, purchaseFails: true, role: 'super_admin' }), async () => {
            const { context } = await taskDetail({ user: admin, taskId: 1 });
            assert.equal(context.bill_context_reason, 'unavailable');
            assert.deepEqual([context.bill_context.purchase_status, context.bill_context.eligible_bills, context.bill_context.eligible_net,
                context.bill_context.last_bill_date, context.bill_context.last_bill], ['failed', null, null, null, null]);
            assert.deepEqual([context.bill_context.linked_bills, context.bill_context.linked_net], [2, '125.00'], 'the linked records still load');
            assert.deepEqual(context.unavailable, [], 'the billing part itself answered');
        });
        assert.ok(warnings.some((line) => /calling_purchase_history section failed/.test(line)));
    } finally { console.warn = originalWarn; }
});

/* CRM-07: the work queue applies each source's own scope. */
test('work queue: an RSO sees own tasks, own scheme RSO callbacks and own celebrations; managers their showrooms', async () => {
    const now = Date.parse('2026-09-15T06:30:00Z');
    const rows = [
        { source: 'task', source_id: '1', unique_customer_id: '7/0012', customer_code: '0012', branch_id: 7, due_date: '2026-09-15' },
        { source: 'scheme_callback', source_id: '5', unique_customer_id: '7/0012', customer_code: '0012', branch_id: 7, due_date: '2026-09-15' },
        { source: 'occasion', source_id: '7/0012', unique_customer_id: '7/0012', customer_code: '0012', branch_id: 7, due_date: '2026-09-15' },
    ];
    await withQueries((sql) => (/COUNT\(\*\)::int AS total/.test(sql) ? { rows: [{ total: 3, tasks: 1, scheme_callbacks: 1, occasions: 1 }] } : { rows }), async (calls) => {
        const result = await workQueue({ user: employee, view: 'today' }, { now });
        const [today] = calls;
        assert.deepEqual(today.params, ['2026-09-15', '2026-09-01', 8, 123, [7], 123, 123]);
        assert.match(today.sql, /c\.branch_id=ANY\(\$5::int\[\]\) AND \(t\.assigned_employee_id=\$3 OR\s+\(t\.assigned_employee_id IS NULL AND c\.rso_emp_code=\$4::int AND c\.branch_id IN/);
        assert.match(today.sql, /AND t\.rso_emp_code=\$6/, 'scheme callbacks follow the scheme RSO code');
        assert.match(today.sql, /AND c\.rso_emp_code = \$7::int/, 'occasions follow the celebrations RSO rule');
        assert.match(today.sql, /t\.cycle_month=\$2::date AND t\.source_active=TRUE/);
        assert.match(today.sql, /COALESCE\(ev\.call_status, CASE WHEN \(lv\.call_status IN \('follow_up','payment_promised'\) AND lv\.follow_up_date >= \$2::date\) THEN lv\.call_status END\) IN \('follow_up','payment_promised'\)/);
        assert.match(today.sql, /COALESCE\(ev\.follow_up_date, CASE WHEN [\s\S]+? THEN lv\.follow_up_date END\) = \$1::date/);
        assert.match(today.sql, /pt\.cycle_month = \(\$2::date - INTERVAL '1 month'\)::date/, 'a promise carried from last month is read from its own register');
        assert.match(today.sql, /NOT IN \('completed','cancelled'\) AND t\.workflow <> 'occasion' AND t\.due_at >=/, 'occasion tasks are worked on the Celebrations register');
        assert.match(today.sql, /crm\.occurrence_on\(COALESCE\(c\.corrected_birthday, c\.birthday\)/);
        assert.match(today.sql, /COALESCE\(ce\.call_status, 'pending'\) IN \('pending','no_answer'\)/);
        const [, overdue] = calls;
        assert.deepEqual(overdue.params, ['2026-09-15', '2026-09-01', 8, 123, [7], 123]);
        assert.match(overdue.sql, /THEN lv\.follow_up_date END\) < \$1::date/);
        assert.match(overdue.sql, /t\.due_at < \(\(\$1::date\)::timestamp AT TIME ZONE 'Asia\/Kolkata'\)/);
        assert.doesNotMatch(overdue.sql, /'occasion'::text/, 'occasions are a today-only queue');
        assert.equal(result.business_date, '2026-09-15');
        assert.deepEqual(result.counts, { today: 3, overdue: 3 });
        assert.deepEqual(result.rows.map((row) => row.deep_link), [
            { path: '/crm/follow-ups', state: { taskId: '1', customerId: '7/0012' } },
            { path: '/crm/scheme-calling', state: { customerFocus: { customerId: '0012', branchId: 7 } } },
            { path: '/crm/celebrations', state: { celebrationFocus: { branchId: 7, customerId: '0012', date: '2026-09-15' } } },
        ]);

        calls.length = 0;
        await workQueue({ user: manager, view: 'overdue' }, { now });
        assert.deepEqual(calls[0].params, ['2026-09-15', '2026-09-01', [7], [7]]);
        assert.match(calls[0].sql, /AND t\.branch_id=ANY\(\$4::int\[\]\)/);
        const todayForManager = calls[1];
        assert.deepEqual(todayForManager.params, ['2026-09-15', '2026-09-01', [7], [7], [7]]);
        assert.match(todayForManager.sql, /AND c\.branch_id = ANY\(\$5::int\[\]\)/);

        calls.length = 0;
        await workQueue({ user: { ...employee, emp_code: 'ABC' }, view: 'today' }, { now });
        assert.match(calls[0].sql, /AND 1=0[\s\S]*AND 1=0/, 'no RSO number: no scheme callbacks and no occasions');
        await assert.rejects(workQueue({ user: employee, view: 'tomorrow' }), { status: 400 });
    });
});

/* CRM-03: scheduled jobs audit as a named system actor; sessions never can. */
test('a session cannot claim the system actor on any follow-up write', async () => {
    await withDatabase(async (db) => {
        const forged = { role: 'super_admin', account_type: 'system', sub: 1 };
        await assert.rejects(createTask({ user: forged, customerId: '7/0012', reason: 'Forged', dueAt: '2099-01-01T10:00:00+05:30', requestKey: 'forged-system-00001' }), { status: 403 });
        await assert.rejects(updateTask({ user: forged, taskId: 1, version: 1, action: 'note', reason: 'Forged', requestKey: 'forged-system-00002' }), { status: 403 });
        await assert.rejects(recordCall({ user: forged, taskId: 1, version: 1, outcome: 'no_answer', requestKey: 'forged-system-00003' }), { status: 403 });
        assert.equal(db.statements.length, 0);
    });
});

const systemDatabase = () => {
    const state = { events: [], statements: [] };
    const query = async (sql, params = []) => {
        state.statements.push({ sql, params });
        if (/INSERT INTO crm\.customer_activity_events/.test(sql)) {
            if (!/ON CONFLICT \(request_key\) DO NOTHING RETURNING id/.test(sql)) throw new Error('A system audit must be replay-safe.');
            if (state.events.some((event) => event.request_key === params[10])) return { rows: [] };
            state.events.push({ customer_id: params[0], task_id: params[1], call_id: params[2], event_type: params[3], actor_type: params[4],
                actor_id: params[5], actor_name: params[6], reason: params[7], before_state: params[8], after_state: params[9],
                request_key: params[10], request_fingerprint: params[11], result: JSON.parse(params[12]) });
            return { rows: [{ id: String(state.events.length) }] };
        }
        if (/SELECT request_fingerprint, result FROM crm\.customer_activity_events WHERE request_key=\$1/.test(sql)) {
            return { rows: state.events.filter((event) => event.request_key === params[0]) };
        }
        throw new Error(`Unexpected system audit query: ${sql}`);
    };
    return { state, query };
};

test('system audit records a named job with no account id under a deterministic, replay-safe request key', async () => {
    const db = systemDatabase();
    const task = freshTask();
    const input = { key: 'bill:7:SYN-0042', type: 'task_generated', task, reason: 'Thank-you call after a new purchase', source: 'crm_thank_you_generator' };
    const first = await systemAudit(db, input);
    assert.equal(first.replayed, false);
    assert.equal(first.requestKey, 'system:crm_thank_you_generator:task_generated:bill:7:SYN-0042');
    assert.equal(db.state.events.length, 1);
    const [event] = db.state.events;
    assert.equal(event.actor_type, 'system');
    assert.equal(event.actor_id, null);
    assert.equal(event.actor_name, 'crm_thank_you_generator');
    assert.equal(event.event_type, 'task_generated');
    assert.equal(event.call_id, null);
    assert.equal(event.before_state, null);
    assert.equal(event.request_key, first.requestKey);
    assert.equal(JSON.parse(event.after_state).task_state, 'assigned');

    const rerun = await systemAudit(db, { ...input, task: { ...task } });
    assert.equal(rerun.replayed, true);
    assert.deepEqual(rerun.task, first.task);
    assert.equal(db.state.events.length, 1, 'a rerun of the same job event appends nothing');

    await assert.rejects(systemAudit(db, { ...input, task: { ...task, id: '2' } }), { status: 409 });
    await assert.rejects(systemAudit(db, { ...input, reason: 'A different reason' }), { status: 409 });
    assert.equal(db.state.events.length, 1);

    await systemAudit(db, { ...input, type: 'task_cancelled', before: { ...task, task_state: 'open' } });
    assert.equal(db.state.events.length, 2, 'another event type is another request key');
    assert.equal(JSON.parse(db.state.events[1].before_state).task_state, 'open');
});

test('system audit refuses a missing job name, event type, source key or task before writing', async () => {
    const db = systemDatabase();
    const input = { key: 'bill:7:SYN-0042', type: 'task_generated', task: freshTask(), source: 'crm_thank_you_generator' };
    for (const broken of [
        { ...input, source: undefined }, { ...input, source: 'Admin User' }, { ...input, source: 'ab' },
        { ...input, type: undefined }, { ...input, type: 'Task Generated' },
        { ...input, key: '' }, { ...input, key: 'has space' }, { ...input, key: 'k'.repeat(201) },
        { ...input, task: null }, { ...input, task: { id: '1' } }, { ...input, task: { customer_id: '50' } },
    ]) {
        await assert.rejects(systemAudit(db, broken), (error) => error.status >= 400);
    }
    assert.equal(db.state.statements.length, 0);
});

/* ═══ W11-02: dispositions, occasion tasks, queues, MIS, celebration history ═══ */

const businessMonth = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
const extensionsNote = (version, extensions) => JSON.stringify({ version, extensions });

test('dispositions: the standard list plus an admin addition kept as data; unknown, retired and other-workflow codes are rejected', async () => {
    const note = extensionsNote(2, [
        { value: 'wants_home_visit', label: 'Wants a home visit', active: true, workflows: null },
        { value: 'old_offer', label: 'Old offer', active: false, workflows: null },
        { value: 'thank_you_only', label: 'Thank-you only', active: true, workflows: ['thank_you_purchase'] },
    ]);
    const config = { extensions: JSON.parse(note).extensions };
    assert.deepEqual(dispositionsFor('manual_follow_up', config).map((item) => item.value).slice(-1), ['wants_home_visit']);
    assert.ok(dispositionsFor('thank_you_purchase', config).some((item) => item.value === 'thank_you_only'));
    assert.equal(dispositionsFor('manual_follow_up', config).length, 9, 'standard eight plus one active addition for every workflow');
    await withDatabase(async (db) => {
        db.dispositionsNote = note;
        const base = { user: employee, taskId: 1, version: 1, outcome: 'interested' };
        for (const code of ['very_happy', 'old_offer', 'thank_you_only']) {
            await assert.rejects(recordCall({ ...base, disposition: code, requestKey: `disposition-reject-${code}` }),
                (error) => error.status === 400 && error.field === 'disposition', code);
        }
        assert.equal(db.calls.length, 0);
        await recordCall({ ...base, disposition: 'wants_home_visit', remark: 'Visit on Sunday', requestKey: 'disposition-extension-0001' });
        assert.equal(db.calls.at(-1)[9], 'wants_home_visit');
        const reads = db.statements.filter(({ sql }) => /crm\.system_flags/.test(sql)).length;
        await recordCall({ ...base, version: 2, disposition: 'satisfied', requestKey: 'disposition-standard-0001' });
        assert.equal(db.calls.at(-1)[9], 'satisfied');
        assert.equal(db.statements.filter(({ sql }) => /crm\.system_flags/.test(sql)).length, reads, 'a standard code needs no read of the stored list');
    });
    await withQueries((sql) => (/FROM crm\.system_flags/.test(sql) ? { rows: [{ note }] } : { rows: [] }), async () => {
        const stored = await readCallDispositions();
        assert.equal(stored.source, 'configured');
        assert.equal(stored.version, 2);
        const options = await filterOptions({ user: admin });
        assert.equal(options.dispositions.length, 11, 'every label, retired ones included, for reading history');
        assert.deepEqual(options.dispositions.find((item) => item.value === 'old_offer'), {
            value: 'old_offer', label: 'Old offer', active: false, workflows: null, standard: false,
        });
        assert.equal(options.dispositions_source, 'configured');
    });
    /* A broken stored row offers the standard list and says so; a missing
       crm.system_flags is simply the standard list. */
    const originalError = console.error;
    console.error = () => {};
    try {
        await withQueries((sql) => (/FROM crm\.system_flags/.test(sql) ? { rows: [{ note: '{not json' }] } : { rows: [] }), async () => {
            assert.equal((await readCallDispositions()).source, 'invalid');
        });
        await withQueries((sql) => {
            if (/FROM crm\.system_flags/.test(sql)) throw Object.assign(new Error('relation "crm.system_flags" does not exist'), { code: '42P01' });
            return { rows: [] };
        }, async () => {
            assert.equal((await readCallDispositions()).source, 'standard');
        });
    } finally { console.error = originalError; }
});

test('an admin extends the disposition list with a reason: codes are never dropped, standard codes are not redefined, a stale save is 409', async () => {
    await withDatabase(async (db) => {
        const input = {
            user: admin, extensions: [{ value: 'wants_home_visit', label: 'Wants a home visit' }], reason: 'Owner asked for home visits',
            requestKey: 'dispositions-save-0001', expectedVersion: 0,
        };
        await assert.rejects(saveCallDispositions({ ...input, user: manager }), { status: 403 });
        await assert.rejects(saveCallDispositions({ ...input, extensions: [{ value: 'satisfied', label: 'Happy' }] }), (error) => error.status === 400 && error.field === 'extensions');
        await assert.rejects(saveCallDispositions({ ...input, extensions: [{ value: 'Has Spaces', label: 'Bad' }] }), (error) => error.status === 400 && error.field === 'extensions');
        await assert.rejects(saveCallDispositions({ ...input, reason: '   ' }), { status: 400 });
        await assert.rejects(saveCallDispositions({ ...input, expectedVersion: undefined }), (error) => error.field === 'expectedVersion');
        assert.equal(db.dispositionsNote, undefined, 'nothing is written before validation passes');

        const first = await saveCallDispositions(input);
        assert.deepEqual([first.version, first.replayed, first.source], [1, false, 'configured']);
        assert.deepEqual(first.dispositions.filter((item) => !item.standard).map((item) => [item.value, item.active]), [['wants_home_visit', true]]);
        assert.equal((await saveCallDispositions(input)).replayed, true, 'a retry replays the stored list');
        await assert.rejects(saveCallDispositions({ ...input, reason: 'Different' }), (error) => error.status === 409 && error.errorCode === 'request_key_reused');
        await assert.rejects(saveCallDispositions({ ...input, requestKey: 'dispositions-save-0002' }), (error) => error.status === 409 && error.errorCode === 'stale_version');
        await assert.rejects(saveCallDispositions({ ...input, requestKey: 'dispositions-save-0003', expectedVersion: 1, extensions: [] }),
            (error) => error.status === 400 && error.details?.missing?.[0] === 'wants_home_visit');

        const retired = await saveCallDispositions({ ...input, requestKey: 'dispositions-save-0004', expectedVersion: 1, reason: 'Home visits stopped',
            extensions: [{ value: 'wants_home_visit', label: 'Wants a home visit', active: false }] });
        assert.equal(retired.version, 2);
        const stored = JSON.parse(db.dispositionsNote);
        assert.deepEqual(stored.history.map((entry) => [entry.version, entry.reason, entry.by.name]),
            [[1, 'Owner asked for home visits', 'Test administrator'], [2, 'Home visits stopped', 'Test administrator']]);
        await assert.rejects(recordCall({ user: employee, taskId: 1, version: 1, outcome: 'interested', disposition: 'wants_home_visit', requestKey: 'disposition-retired-0001' }),
            (error) => error.status === 400 && error.field === 'disposition', 'a retired addition is no longer offered');
    });
});

/* U270 (OQ-15 "Admin can extend"): the admin screen reads and saves the list
   through GET and PUT /api/crm/follow-ups/dispositions. Only super_admin and
   admin pass the route guard; the PUT passes exactly its body fields to the
   service, and the service's refusals reach the screen with their codes. */
test('call disposition admin routes: super_admin and admin only, fixed paths before /:taskId, PUT passes its fields through', async () => {
    const routeLayer = (method, path) => crmRouter.stack.find((layer) => layer.route?.path === path && layer.route.methods[method]);
    const callGuard = (guard, role) => {
        const result = { status: 200, nextCalled: false };
        const response = { status(code) { result.status = code; return this; }, json() { return this; } };
        guard({ user: { role } }, response, () => { result.nextCalled = true; });
        return result;
    };
    const paths = crmRouter.stack.filter((layer) => layer.route).map((layer) => `${Object.keys(layer.route.methods)[0]} ${layer.route.path}`);
    for (const method of ['get', 'put']) {
        const layer = routeLayer(method, '/follow-ups/dispositions');
        assert.ok(layer, `${method.toUpperCase()} /follow-ups/dispositions is registered`);
        assert.ok(paths.indexOf(`${method} /follow-ups/dispositions`) < paths.indexOf('get /follow-ups/:taskId'), `${method} is declared before /follow-ups/:taskId`);
        const guard = layer.route.stack[0].handle;
        for (const role of ['branch_manager', 'manager', 'floor_manager', 'user', 'inventory', 'vendor']) {
            const reply = callGuard(guard, role);
            assert.deepEqual([reply.status, reply.nextCalled], [403, false], `${method} refuses ${role}`);
        }
        for (const role of ['super_admin', 'admin']) assert.equal(callGuard(guard, role).nextCalled, true, `${method} admits ${role}`);
    }

    await withDatabase(async (db) => {
        const empty = responseRecorder();
        await dispositionsController({ user: admin, query: {}, body: {} }, empty.res);
        assert.equal(empty.state.status, 200);
        assert.deepEqual([empty.state.body.version, empty.state.body.source, empty.state.body.extensions], [0, 'standard', []]);
        assert.deepEqual(empty.state.body.dispositions.map((item) => item.value).slice(0, 2), ['satisfied', 'interested_in_more']);
        assert.equal(empty.state.body.dispositions.length, 8, 'the standard eight, each marked standard');
        assert.ok(empty.state.body.dispositions.every((item) => item.standard === true));

        const body = {
            extensions: [{ value: 'wants_home_visit', label: 'Wants a home visit', workflows: ['manual_follow_up'] }],
            reason: 'Owner asked for home visits', requestKey: 'dispositions-route-0001', expectedVersion: 0,
            /* Not a service input: never reaches it. */
            user: { role: 'super_admin', sub: 999 }, version: 7,
        };
        const saved = responseRecorder();
        await saveDispositionsController({ user: { ...admin, role: 'admin' }, params: {}, body }, saved.res);
        assert.equal(saved.state.status, 200);
        assert.deepEqual([saved.state.body.version, saved.state.body.replayed], [1, false]);
        const stored = JSON.parse(db.dispositionsNote);
        assert.deepEqual(stored.extensions, [{ value: 'wants_home_visit', label: 'Wants a home visit', active: true, workflows: ['manual_follow_up'] }]);
        assert.equal(stored.reason, 'Owner asked for home visits');
        assert.equal(stored.last_request.key, 'dispositions-route-0001');
        assert.equal(stored.updated_by.name, 'Test administrator', 'the session, never a body user, is the actor');

        const read = responseRecorder();
        await dispositionsController({ user: admin, query: {}, body: {} }, read.res);
        assert.deepEqual([read.state.body.version, read.state.body.source, read.state.body.extensions.length, read.state.body.dispositions.length], [1, 'configured', 1, 9]);

        const replay = responseRecorder();
        await saveDispositionsController({ user: admin, params: {}, body }, replay.res);
        assert.deepEqual([replay.state.status, replay.state.body.replayed], [200, true], 'a retry with the same key replays');

        const stale = responseRecorder();
        await saveDispositionsController({ user: admin, params: {}, body: { ...body, requestKey: 'dispositions-route-0002' } }, stale.res);
        assert.equal(stale.state.status, 409);
        assert.equal(stale.state.body.code, 'stale_version');

        const reused = responseRecorder();
        await saveDispositionsController({ user: admin, params: {}, body: { ...body, reason: 'Different reason' } }, reused.res);
        assert.deepEqual([reused.state.status, reused.state.body.code], [409, 'request_key_reused']);

        const dropped = responseRecorder();
        await saveDispositionsController({ user: admin, params: {}, body: { ...body, requestKey: 'dispositions-route-0003', expectedVersion: 1, extensions: [] } }, dropped.res);
        assert.equal(dropped.state.status, 400);
        assert.equal(dropped.state.body.field, 'extensions');
        assert.deepEqual(dropped.state.body.missing, ['wants_home_visit'], 'a saved addition is retired, never removed');

        for (const role of ['branch_manager', 'manager']) {
            const refused = responseRecorder();
            await saveDispositionsController({ user: { ...manager, role }, params: {}, body: { ...body, requestKey: `dispositions-route-${role}`, expectedVersion: 1 } }, refused.res);
            assert.equal(refused.state.status, 403, `the service refuses ${role} too`);
        }
        assert.equal(JSON.parse(db.dispositionsNote).version, 1, 'no refused save wrote anything');

        db.dispositionsNote = '{not json';
        const unreadable = responseRecorder();
        const originalError = console.error;
        console.error = () => {};
        try {
            await saveDispositionsController({ user: admin, params: {}, body: { ...body, requestKey: 'dispositions-route-0004', expectedVersion: 1 } }, unreadable.res);
        } finally { console.error = originalError; }
        assert.deepEqual([unreadable.state.status, unreadable.state.body.code], [409, 'dispositions_unreadable']);
    });
});

test('an occasion task is worked on the Celebrations register: follow-up calls, task moves and reopening are refused, a note is allowed', async () => {
    await withDatabase(async (db) => {
        /* Written completed on every celebration write: the day's history. */
        db.task = { ...db.task, workflow: 'occasion', source_type: 'occasion', source_ref: '2026-09-15', task_state: 'completed', assigned_employee_id: null };
        await assert.rejects(recordCall({ user: employee, taskId: 1, version: 1, outcome: 'interested', requestKey: 'occasion-call-000001' }),
            (error) => error.status === 409 && error.errorCode === 'occasion_task');
        for (const action of ['start', 'complete', 'reschedule']) {
            await assert.rejects(updateTask({ user: employee, taskId: 1, version: 1, action, reason: 'Try', dueAt: '2099-01-01T10:00:00+05:30', requestKey: `occasion-move-${action}-01` }),
                (error) => error.status === 409 && error.errorCode === 'occasion_task', action);
        }
        await assert.rejects(updateTask({ user: manager, taskId: 1, version: 1, action: 'reopen', reason: 'Reopen', dueAt: '2099-01-01T10:00:00+05:30', requestKey: 'occasion-reopen-0001' }),
            (error) => error.status === 409 && error.errorCode === 'occasion_task', 'a manager cannot reopen a celebration day into the queues');
        assert.equal(db.calls.length, 0);
        assert.equal(db.writes, 0);
        await updateTask({ user: employee, taskId: 1, version: 1, action: 'note', reason: 'Customer is travelling', requestKey: 'occasion-note-000001' });
        assert.equal(db.events.at(-1).type, 'task_note');
        assert.equal(db.task.task_state, 'completed', 'a note leaves the history task completed');
        const update = db.statements.find(({ sql }) => /UPDATE crm\.customer_tasks/.test(sql));
        assert.match(update.sql, /completed_at=CASE WHEN \$2='completed' THEN COALESCE\(completed_at, NOW\(\)\) ELSE NULL END/, 'and keeps its first completion time');
    });
    assert.equal(occasionEventKey(7, '0012', '2026-09-15'), 'occasion:7:0012:2026-09-15');
});

test('the call queues leave out occasion tasks unless their workflow is asked for; needs_review lists flagged active tasks and every row carries the flag', async () => {
    await withQueries(countOnly, async (calls) => {
        for (const state of ['active', 'overdue', 'due_today']) {
            calls.length = 0;
            await listTasks({ user: admin, state });
            assert.match(calls[0].sql, /t\.workflow <> 'occasion'/, state);
            assert.match(calls[1].sql, /AS needs_review/, state);
        }
        calls.length = 0;
        await listTasks({ user: admin, state: 'active', workflow: 'occasion' });
        assert.doesNotMatch(calls[0].sql, /t\.workflow <> 'occasion'/);
        assert.deepEqual(calls[0].params, ['occasion']);
        calls.length = 0;
        await listTasks({ user: admin, state: 'all' });
        assert.doesNotMatch(calls[0].sql, /t\.workflow <> 'occasion'/, 'every state other than the call queues lists them');
        calls.length = 0;
        await listTasks({ user: admin, state: 'needs_review' });
        assert.match(calls[0].sql, /t\.task_state NOT IN \('completed','cancelled'\) AND COALESCE\(\(SELECT a\.event_type = 'source_review_required' FROM crm\.customer_activity_events a/);
        assert.match(calls[0].sql, /a\.event_type IN \('source_review_required', 'source_review_cleared'\)/);
    });
    await withQueries((sql) => {
        if (/COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 1 }] };
        if (/SELECT t\.\*/.test(sql)) return { rows: [{ id: '5', customer_id: '50', task_state: 'open', workflow: 'thank_you_purchase', needs_review: true }] };
        return { rows: [] };
    }, async () => {
        const result = await listTasks({ user: admin, state: 'needs_review' });
        assert.equal(result.rows[0].needs_review, true);
    });
    await withQueries(detailResponder({ role: 'super_admin', review: { event_type: 'source_review_required', reason: 'Needs review: the source bill was fully returned.', created_at: '2026-09-16T00:30:00.000Z' } }), async () => {
        const detail = await taskDetail({ user: admin, taskId: 1 });
        assert.equal(detail.task.needs_review, true);
        assert.equal(detail.source_review.reason, 'Needs review: the source bill was fully returned.');
        assert.equal(detail.review_status, 'loaded');
    });
});

/* W11-02 / W9-02: the list route always hands contactEligibility to the
   service, even when the URL leaves it out. listTasks reports
   contact_filter_supported from the key itself, and the Contact filter on
   Customer Follow-ups is shown only when it is TRUE. */
test('the list route always passes contactEligibility: the Contact filter is supported, overdue defaults to contactable and an explicit value is echoed', async () => {
    resetContactColumnCache();
    await withQueries((sql) => {
        if (/COUNT\(\*\) FILTER/.test(sql)) return { rows: [{ total: 1, contact_restricted: 1 }] };
        if (/COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 1 }] };
        return { rows: [] };
    }, async (calls) => {
        const defaulted = responseRecorder();
        await listController({ user: admin, query: { state: 'overdue' } }, defaulted.res);
        assert.equal(defaulted.state.status, 200);
        assert.equal(defaulted.state.body.contact_filter_supported, true, 'the key reaches the service even when the URL leaves it out');
        assert.equal(defaulted.state.body.contact_eligibility, 'contactable');
        assert.equal(defaulted.state.body.contact_eligibility_default, true);
        assert.equal(defaulted.state.body.contact_restricted_skipped, 1);
        assert.match(calls[0].sql, /COUNT\(\*\) FILTER \(WHERE NOT COALESCE\(c\.contact_restriction IN/);

        calls.length = 0;
        const restricted = responseRecorder();
        await listController({ user: admin, query: { state: 'overdue', contactEligibility: 'restricted' } }, restricted.res);
        assert.equal(restricted.state.status, 200);
        assert.equal(restricted.state.body.contact_filter_supported, true);
        assert.equal(restricted.state.body.contact_eligibility, 'restricted');
        assert.equal(restricted.state.body.contact_eligibility_default, false);
        assert.equal(restricted.state.body.contact_restricted_skipped, null);
        assert.match(calls[0].sql, /WHERE .*AND COALESCE\(c\.contact_restriction IN/s);

        const invalid = responseRecorder();
        await listController({ user: admin, query: { state: 'overdue', contactEligibility: 'nobody' } }, invalid.res);
        assert.equal(invalid.state.status, 400);
        assert.equal(invalid.state.body.field, 'contactEligibility');
    });
    /* The service alone still reports an unsupported filter when a caller
       leaves the key out entirely. */
    await withQueries(countOnly, async () => {
        assert.equal((await listTasks({ user: admin, state: 'overdue' })).contact_filter_supported, false);
    });
});

test('the MIS splits overdue work into contactable and do-not-contact and leaves occasion tasks out of open and overdue', async () => {
    const run = async ({ missingColumns = false } = {}) => {
        const statements = [];
        const original = { connect: pool.connect, query: pool.query };
        let refusedOnce = false;
        pool.connect = async () => ({
            query: async (sql) => {
                statements.push(sql);
                if (/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|ROLLBACK TO)/.test(sql)) return { rows: [] };
                if (/WITH scoped_tasks AS/.test(sql)) {
                    if (missingColumns && /c\.contact_restriction/.test(sql) && !refusedOnce) {
                        refusedOnce = true;
                        throw Object.assign(new Error('column c.contact_restriction does not exist'), { code: '42703' });
                    }
                    return { rows: [{ tasks: { tasks_created: 4, open_active: 6, active_overdue_now: 5, active_overdue_restricted: missingColumns ? 0 : 2 },
                        calls: { attempts: 3 }, events: {}, outcomes: [], agent_tasks: [], agent_calls: [],
                        workflow_tasks: [{ workflow: 'manual_follow_up', tasks_created: 4, tasks_completed: 1, open_active: 6, overdue: 5 }],
                        workflow_calls: [{ workflow: 'occasion', attempts: 2, unique_customers: 1 }, { workflow: 'manual_follow_up', attempts: 1, unique_customers: 1 }] }] };
                }
                if (/FROM crm\.scheme_call_events e JOIN crm\.scheme_call_tasks st/.test(sql)) return { rows: [{ events: 0, distinct_tasks: 0 }] };
                throw new Error(`Unexpected MIS query: ${sql}`);
            },
            release: () => {},
        });
        const originalWarn = console.warn;
        console.warn = () => {};
        try {
            resetContactColumnCache();
            return { mis: await followUpMis({ user: admin }, { now: Date.parse('2026-09-15T06:30:00Z') }), statements };
        } finally {
            console.warn = originalWarn;
            resetContactColumnCache();
            Object.assign(pool, original);
        }
    };
    const { mis, statements } = await run();
    assert.deepEqual([mis.active_overdue_now, mis.active_overdue_contactable, mis.active_overdue_restricted], [5, 3, 2]);
    assert.equal(mis.contact_restriction_storage, 'configured');
    const main = statements.find((sql) => /WITH scoped_tasks AS/.test(sql));
    assert.match(main, /AS contact_restricted/);
    assert.match(main, /COUNT\(\*\) FILTER \(WHERE task_state NOT IN \('completed','cancelled'\) AND workflow <> 'occasion'\)::int AS open_active/);
    assert.match(main, /AND due_at<NOW\(\) AND contact_restricted\)::int AS active_overdue_restricted/);
    assert.match(main, /s\.task_state NOT IN \('completed','cancelled'\) AND s\.workflow <> 'occasion'/);
    /* Every task figure (panel, agents, queues) reads work_tasks, which leaves
       occasion tasks out; attempts still read every scoped task's calls. */
    assert.match(main, /work_tasks AS \(\s+SELECT \* FROM scoped_tasks s WHERE s\.workflow <> 'occasion'\s+\)/);
    for (const cte of ['task_counts', 'agent_task_rows', 'workflow_task_rows']) {
        const body = main.slice(main.indexOf(`${cte} AS (`), main.indexOf('), ', main.indexOf(`${cte} AS (`)));
        assert.match(body, /FROM work_tasks/, cte);
    }
    assert.match(main, /FROM crm\.customer_calls l JOIN scoped_tasks s ON s\.id=l\.task_id/, 'celebration calls still count as attempts');
    assert.deepEqual(mis.workflows.map((row) => [row.workflow, row.tasks_counted, row.tasks_created, row.attempts]),
        [['manual_follow_up', true, 4, 1], ['occasion', false, 0, 2]]);
    assert.match(mis.basis.task_counts, /leave out occasion tasks/);
    const legacy = await run({ missingColumns: true });
    assert.deepEqual([legacy.mis.active_overdue_now, legacy.mis.active_overdue_contactable, legacy.mis.active_overdue_restricted], [5, null, null],
        'without the contact columns the split is unknown, never zero');
    assert.equal(legacy.mis.contact_restriction_storage, 'not_configured');
});

/* The Do-not-contact path's customer-row lock (the plain path locks the row
   inside its statement's cust CTE). */
const CUSTOMER_LOCK_RE = /^SELECT c\.id FROM crm\.customers c WHERE c\.branch_id = \$1 AND c\.cust_id = \$2 FOR UPDATE$/;

/* Stubs pool.query and pool.connect for the celebrations service: every
   statement (pool or transaction client) is recorded in order, with the
   client it ran on; `answer` answers the celebration statement. */
async function withCelebrationDb(answer, work, { transferred = false } = {}) {
    const original = { query: pool.query, connect: pool.connect };
    const calls = [];
    let clients = 0;
    const handle = async (client, sql, params = []) => {
        calls.push({ client, sql, params });
        if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)) return { rows: [] };
        if (/pg_advisory_xact_lock/.test(sql)) return { rows: [] };
        if (CUSTOMER_LOCK_RE.test(sql) || sql === 'SELECT id FROM crm.customers WHERE branch_id=$1 AND cust_id=$2 FOR UPDATE') {
            return { rows: [{ id: '50' }], rowCount: 1 };
        }
        if (sql.startsWith("SELECT id FROM crm.customer_tasks WHERE workflow='callback'") && sql.includes("'missed-occasion:'")) {
            return { rows: transferred ? [{ id: '51' }] : [], rowCount: transferred ? 1 : 0 };
        }
        if (/SELECT 1 FROM crm\.customers c/.test(sql)) return { rows: [{ '?column?': 1 }], rowCount: 1 };
        if (/FROM crm\.system_flags/.test(sql)) return { rows: [] };
        if (/INSERT INTO crm\.celebrations/.test(sql)) return { rows: [await answer(sql, params, calls)] };
        throw new Error(`Unexpected celebration query: ${sql}`);
    };
    pool.query = (sql, params) => handle(null, sql, params);
    pool.connect = async () => {
        clients += 1;
        const client = clients;
        return { query: (sql, params) => handle(client, sql, params), release: () => {} };
    };
    try { await work(calls); } finally { Object.assign(pool, original); }
}

/* One transaction's statements in words: BEGIN, advisory, customer, write, COMMIT. */
const statementKinds = (calls, client) => calls.filter((call) => call.client === client).map(({ sql }) => {
    if (/pg_advisory_xact_lock/.test(sql)) return 'advisory';
    if (CUSTOMER_LOCK_RE.test(sql)) return 'customer_for_update';
    if (/INSERT INTO crm\.celebrations/.test(sql)) return 'write';
    return sql;
});

test('celebration updates refuse a future or too-old call time and an unknown answer before writing, and write the register row, the call and its history in one statement', async () => {
    const day = istDay();
    const rso = { role: 'user', account_type: 'employee', sub: 8, emp_code: '123', branch_ids: [7], full_name: 'Synthetic agent' };
    const statementRow = (overrides = {}) => ({ id: '3', call_status: 'wished', celebrated: false, notes: 'Wished', has_photo: false, wished_by_name: 'Synthetic agent',
        wished_at: null, blocked: false, records: true, attributable: true, fresh: true, restriction: null,
        occasion_task: { id: 12, customer_id: 50, task_state: 'completed' }, call_id: '30', event_id: '40', event_type: 'occasion_call_logged',
        seen_fingerprint: null, seen_result: null, ...overrides });
    resetHistoryCache();
    await withCelebrationDb(() => statementRow(), async (calls) => {
        const base = { user: rso, branchId: 7, custId: '0012', celebrationDate: day, call_status: 'wished' };
        await assert.rejects(updateCelebration({ ...base, attemptedAt: new Date(Date.now() + 3_600_000).toISOString() }),
            (error) => error.status === 400 && error.field === 'attemptedAt', 'a future call time is a 400');
        await assert.rejects(updateCelebration({ ...base, attemptedAt: new Date(Date.now() - 25 * 3_600_000).toISOString() }),
            (error) => error.status === 400 && error.field === 'attemptedAt', 'older than 24 hours is a 400');
        await assert.rejects(updateCelebration({ ...base, call_status: 'skip', attemptedAt: new Date().toISOString() }),
            (error) => error.status === 400 && error.field === 'attemptedAt', 'a call time needs a call result');
        await assert.rejects(updateCelebration({ ...base, requestKey: 'short' }), (error) => error.status === 400 && error.field === 'requestKey');
        assert.equal(calls.length, 0, 'refused before any query');
        await assert.rejects(updateCelebration({ ...base, disposition: 'very_happy' }), (error) => error.status === 400 && error.field === 'disposition');
        await assert.rejects(updateCelebration({ ...base, call_status: 'no_answer', disposition: 'satisfied' }), (error) => error.status === 400 && error.field === 'disposition');
        await assert.rejects(updateCelebration({ ...base, disposition: 'do_not_contact' }), (error) => error.status === 400 && error.field === 'notes');
        assert.equal(calls.some(({ sql }) => /INSERT|BEGIN/.test(sql)), false);

        calls.length = 0;
        const attemptedAt = new Date(Date.now() - 2 * 3_600_000).toISOString();
        const saved = await updateCelebration({ ...base, notes: ' Wished happy birthday ', disposition: 'satisfied', attemptedAt, requestKey: 'celebration-call-0001' });
        assert.deepEqual(saved.history, { recorded: true, replayed: false, reason: null, event_type: 'occasion_call_logged', call_id: '30', task_id: '12' });
        const write = calls.find(({ sql }) => /INSERT INTO crm\.celebrations/.test(sql));
        for (const table of ['crm.customer_tasks', 'crm.customer_calls', 'crm.customer_activity_events']) assert.ok(write.sql.includes(`INSERT INTO ${table}`), table);
        assert.match(write.sql, /ON CONFLICT \(workflow, source_event_key\) DO UPDATE/);
        assert.match(write.sql, /notes\s+= COALESCE\(EXCLUDED\.notes, crm\.celebrations\.notes\)/, 'an empty remark keeps the latest one');
        /* The occasion task is the day's history, never open work: it is
           written completed whatever the call status (W11-02 review). */
        assert.match(write.sql, /'completed', \(\(\$3::date \+ 1\)::timestamp AT TIME ZONE 'Asia\/Kolkata'\), NOW\(\)/);
        assert.match(write.sql, /completed_at = COALESCE\(crm\.customer_tasks\.completed_at, NOW\(\)\)/);
        assert.deepEqual(write.params.slice(0, 8), [7, '0012', day, 'wished', false, ' Wished happy birthday ', 8, 'Synthetic agent'], '$1-$8 keep the original upsert order');
        assert.deepEqual(write.params.slice(8, 12), ['employee', new Date(attemptedAt).toISOString(), 'satisfied', 'celebration-call-0001']);
        assert.match(write.params[12], /^[0-9a-f]{64}$/);
        assert.deepEqual(write.params.slice(13), [`occasion:7:0012:${day}`, true]);
        /* Lock order: the client key's advisory lock, then the statement, in
           one transaction on one client. Inside the statement the customer
           row is locked (FOR KEY SHARE in cust) before any row is written:
           every write reads decision, which reads cust. */
        assert.deepEqual(statementKinds(calls, write.client), ['BEGIN', 'advisory', 'write', 'COMMIT']);
        assert.deepEqual(calls.find(({ sql }) => /pg_advisory_xact_lock/.test(sql)).params, ['celebration-request:celebration-call-0001']);
        assert.match(write.sql, /cust AS \([\s\S]*FROM crm\.customers c WHERE c\.branch_id = \$1::int AND c\.cust_id = \$2::text\s+FOR KEY SHARE OF c\s+\), prev_task AS/);
        assert.match(write.sql, /cel AS \([\s\S]*FROM decision WHERE decision\.fresh AND NOT decision\.blocked/);

        calls.length = 0;
        await updateCelebration({ ...base, call_status: 'no_answer', notes: 'No answer' });
        const plain = calls.find(({ sql }) => /INSERT INTO crm\.celebrations/.test(sql));
        assert.equal(plain.client, null, 'no client key: one statement on the pool, no transaction and no advisory lock');
        assert.equal(calls.some(({ sql }) => /^BEGIN$|pg_advisory_xact_lock/.test(sql)), false);
    });
    await withCelebrationDb(() => statementRow({ blocked: true, restriction: 'do_not_contact', event_id: null }), async () => {
        await assert.rejects(updateCelebration({ user: rso, branchId: 7, custId: '0012', celebrationDate: day, call_status: 'wished' }),
            (error) => error.status === 409 && error.errorCode === 'contact_restricted', 'a call to a do-not-contact customer is refused');
    });
    await withCelebrationDb(() => statementRow({ seen_fingerprint: 'another', event_id: null }), async () => {
        await assert.rejects(updateCelebration({ user: rso, branchId: 7, custId: '0012', celebrationDate: day, call_status: 'wished', requestKey: 'celebration-call-0002' }),
            (error) => error.status === 409 && error.errorCode === 'request_key_reused');
    });
    await withCelebrationDb(() => statementRow({ records: false, event_id: null, call_id: null, occasion_task: null, event_type: null }), async () => {
        const unchanged = await updateCelebration({ user: rso, branchId: 7, custId: '0012', celebrationDate: day, call_status: 'wished' });
        assert.deepEqual([unchanged.history.recorded, unchanged.history.reason], [false, 'unchanged']);
    });
    /* A deadlock victim is rolled back and run once more; a second deadlock
       reaches the caller. */
    let attempts = 0;
    await withCelebrationDb(() => {
        attempts += 1;
        if (attempts === 1) throw Object.assign(new Error('deadlock detected'), { code: '40P01' });
        return statementRow();
    }, async (calls) => {
        const saved = await updateCelebration({ user: rso, branchId: 7, custId: '0012', celebrationDate: day, call_status: 'wished', requestKey: 'celebration-deadlock-01' });
        assert.equal(saved.history.recorded, true);
        assert.equal(attempts, 2);
        assert.deepEqual(calls.filter(({ sql }) => /^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)).map(({ sql }) => sql), ['BEGIN', 'ROLLBACK', 'BEGIN', 'COMMIT']);
    });
    attempts = 0;
    await withCelebrationDb(() => { attempts += 1; throw Object.assign(new Error('deadlock detected'), { code: '40P01' }); }, async () => {
        await assert.rejects(updateCelebration({ user: rso, branchId: 7, custId: '0012', celebrationDate: day, call_status: 'wished' }), { code: '40P01' });
        assert.equal(attempts, 2, 'retried once only');
    });
    /* A Do not contact answer takes the key's advisory lock, then the
       customer row FOR UPDATE, then writes: the same order as the plain path. */
    await withCelebrationDb(() => statementRow({ event_id: null, occasion_task: null, call_id: null }), async (calls) => {
        await assert.rejects(updateCelebration({ user: rso, branchId: 7, custId: '0012', celebrationDate: day, call_status: 'wished',
            disposition: 'do_not_contact', notes: 'Please stop calling', requestKey: 'celebration-optout-01' }), { status: 403 });
        const write = calls.find(({ sql }) => /INSERT INTO crm\.celebrations/.test(sql));
        assert.deepEqual(statementKinds(calls, write.client), ['BEGIN', 'advisory', 'customer_for_update', 'write', 'ROLLBACK']);
    });
});

test('an old celebration screen cannot complete a missed occasion after a showroom handoff', async () => {
    const day = istDay(Date.now()-86400000);
    const user = { role:'user',account_type:'employee',sub:8,emp_code:'123',branch_ids:[7] };
    await withCelebrationDb(() => assert.fail('a transferred wish must never be written'), async calls => {
        await assert.rejects(updateCelebration({user,branchId:7,custId:'0012',celebrationDate:day,call_status:'wished'}),{status:409});
        assert.ok(calls.some(({sql,params})=>sql.includes("'missed-occasion:'") && params[1]===day));
        assert.ok(calls.some(({sql})=>sql==='ROLLBACK'));
    }, {transferred:true});
});

/* ─── Disposable PostgreSQL: celebration call history (acceptance) ──────────
   Runs only against a newly created empty loopback database named
   sunaar_occasion_test_* (OCCASION_HISTORY_TEST_URL; DB_NAME must name it
   too). It builds the real crm-schema.sql and the approved workflow
   migration, and drops them afterwards. */
const occasionDb = await requireDisposableUrl('OCCASION_HISTORY_TEST_URL', /^sunaar_occasion_test_[a-z0-9_]+$/);
after(() => occasionDb.close());

test('disposable PostgreSQL: two celebration updates keep both remarks, scoring reads the same, a future call time is a 400, and the occasion task is history the follow-up readers never count', {
    skip: occasionDb.skip,
    timeout: 120000,
}, async () => {
    const db = occasionDb.pool;
    const original = { query: pool.query, connect: pool.connect };
    const month = businessMonth();
    const day = `${month}-01`;
    const rso = { role: 'user', account_type: 'employee', sub: 8, emp_code: '123', branch_ids: [7], full_name: 'Synthetic agent' };
    const count = async (sql, params = []) => Number((await db.query(sql, params)).rows[0].count);
    resetHistoryCache();
    resetContactColumnCache();
    invalidateRoster();
    try {
        await db.query(`CREATE SCHEMA core; CREATE SCHEMA hr;
            CREATE TABLE core.branches (id INTEGER PRIMARY KEY, code TEXT NOT NULL, name TEXT, city TEXT, is_active BOOLEAN NOT NULL DEFAULT TRUE, opened_on DATE, sells BOOLEAN NOT NULL DEFAULT TRUE);
            /* Production shape: the view exposes is_active but does not filter on it. */
            CREATE VIEW core.v_active_branches AS SELECT b.id, b.code, b.name, b.city, b.is_active, b.opened_on AS active_since, TRUE AS sells FROM core.branches b;
            CREATE TABLE hr.employees (id INTEGER PRIMARY KEY, full_name TEXT, emp_code TEXT, is_active BOOLEAN, role TEXT, branch_id INTEGER, branch_ids INTEGER[]);
            INSERT INTO core.branches (id, code, name, is_active, opened_on) VALUES (7, 'TST', 'Synthetic showroom', TRUE, '2020-01-01');
            INSERT INTO hr.employees VALUES (8, 'Synthetic agent', '123', TRUE, 'user', 7, ARRAY[7]);`);
        await db.query(await readFile(new URL('../db/crm-schema.sql', import.meta.url), 'utf8'));
        const migration = await readFile(new URL('../db/migrations/2026_09_13_customer_workflows.sql', import.meta.url), 'utf8');
        await db.query(migration);
        await db.query(migration);
        await db.query(`INSERT INTO crm.customers (branch_id, cust_id, name, mobile, birthday, rso_emp_code, rso_name) VALUES
            (7, '0012', 'Synthetic customer', '9876543210', $1::date, 123, 'SYNTHETIC RSO'),
            (7, '0013', 'Restricted customer', '9123456789', $1::date, 123, 'SYNTHETIC RSO'),
            (7, '0014', 'Opt-out customer', '9000000014', $1::date, 123, 'SYNTHETIC RSO'),
            (7, '0015', 'Race customer', '9000000015', $1::date, 123, 'SYNTHETIC RSO')`, [`1990-${month.slice(5)}-01`]);
        await db.query(`UPDATE crm.customers SET contact_restriction='do_not_contact', contact_restriction_reason='Asked to stop',
            contact_restriction_source='follow_up_action', contact_restriction_updated_at=NOW(), contact_restriction_updated_by_type='employee',
            contact_restriction_updated_by_id=8, contact_restriction_updated_by_name='Synthetic agent' WHERE cust_id='0013'`);
        /* A celebrated day with a photo: what RSO/SM/FM scoring counts. */
        await db.query(`INSERT INTO crm.celebrations (branch_id, cust_id, celebration_date, call_status, celebrated, photo_data, photo_mime)
            VALUES (7, '0012', $1::date, 'pending', TRUE, decode('00', 'hex'), 'image/webp')`, [day]);
        pool.query = db.query.bind(db);
        pool.connect = db.connect.bind(db);
        const scoringBefore = await celebrationReport({ user: admin, from: day, to: day });
        assert.equal(scoringBefore.total, 1);

        const base = { user: rso, branchId: 7, custId: '0012', celebrationDate: day, celebrated: true };
        const first = await updateCelebration({ ...base, call_status: 'no_answer', notes: 'Rang twice, no answer' });
        assert.equal(first.history.event_type, 'occasion_call_logged');
        const attemptedAt = new Date(Date.now() - 2 * 3_600_000).toISOString();
        const second = await updateCelebration({ ...base, call_status: 'wished', notes: 'Wished happy birthday', attemptedAt });
        assert.equal(second.history.event_type, 'occasion_call_logged');
        const note = await updateCelebration({ ...base, call_status: 'wished', notes: 'Gift delivered at home' });
        assert.equal(note.history.event_type, 'occasion_note', 'a remark alone is a note, not another call');
        const unchanged = await updateCelebration({ ...base, call_status: 'wished' });
        assert.deepEqual([unchanged.history.recorded, unchanged.history.reason], [false, 'unchanged']);

        /* Acceptance: both remarks are kept; the register row holds the latest. */
        const { rows: celebrations } = await db.query(`SELECT call_status, celebrated, notes, photo_data IS NOT NULL AS has_photo,
            wished_at FROM crm.celebrations WHERE branch_id=7 AND cust_id='0012'`);
        assert.equal(celebrations.length, 1, 'one register row per celebration day');
        assert.deepEqual(celebrations.map(({ call_status, celebrated, notes, has_photo }) => [call_status, celebrated, notes, has_photo]),
            [['wished', true, 'Gift delivered at home', true]]);
        assert.equal(celebrations[0].wished_at.toISOString(), attemptedAt, 'wished at the time the call happened');
        const { rows: tasks } = await db.query(`SELECT id, workflow, source_type, source_ref, source_event_key, task_state, version, reason
            FROM crm.customer_tasks WHERE customer_id=(SELECT id FROM crm.customers WHERE cust_id='0012')`);
        assert.equal(tasks.length, 1);
        assert.deepEqual([tasks[0].workflow, tasks[0].source_type, tasks[0].source_ref, tasks[0].source_event_key, tasks[0].task_state, tasks[0].version],
            ['occasion', 'occasion', day, occasionEventKey(7, '0012', day), 'completed', 3]);
        assert.match(tasks[0].reason, /^Birthday call for /);
        const { rows: calls } = await db.query(`SELECT business_outcome, remark, attempt_at, created_at, actor_type, actor_id
            FROM crm.customer_calls WHERE task_id=$1 ORDER BY id`, [tasks[0].id]);
        assert.deepEqual(calls.map((row) => [row.business_outcome, row.remark, row.actor_type, row.actor_id]),
            [['no_answer', 'Rang twice, no answer', 'employee', 8], ['wished', 'Wished happy birthday', 'employee', 8]]);
        assert.equal(calls[1].attempt_at.toISOString(), attemptedAt, 'the call time is stored as given');
        assert.ok(calls[1].created_at.getTime() > calls[1].attempt_at.getTime() + 3_600_000, 'the entry time stays the logging time');
        const { rows: events } = await db.query(`SELECT event_type, reason, call_id IS NOT NULL AS with_call, before_state->'celebration' AS before,
            after_state->'celebration' AS after FROM crm.customer_activity_events WHERE task_id=$1 ORDER BY id`, [tasks[0].id]);
        assert.deepEqual(events.map((row) => [row.event_type, row.reason, row.with_call]), [
            ['occasion_call_logged', 'Rang twice, no answer', true],
            ['occasion_call_logged', 'Wished happy birthday', true],
            ['occasion_note', 'Gift delivered at home', false],
        ]);
        assert.deepEqual([events[0].before, events[1].before, events[1].after], [null,
            { call_status: 'no_answer', celebrated: true }, { call_status: 'wished', celebrated: true }]);
        await assert.rejects(db.query('UPDATE crm.customer_calls SET remark=NULL WHERE task_id=$1', [tasks[0].id]), { code: '55000' }, 'history is append-only');

        /* Scoring (celebrated + photo on the stored day) reads exactly the same. */
        assert.deepEqual(await celebrationReport({ user: admin, from: day, to: day }), scoringBefore);

        /* The register shows the latest entries and both remarks. */
        const listed = await celebrationList({ user: rso, from: day, to: day });
        const row = listed.rows.find((item) => item.customer_id === '0012');
        assert.equal(row.call_history_total, 3);
        assert.equal(row.call_attempts, 2);
        assert.deepEqual(row.call_history.map((entry) => entry.remark), ['Gift delivered at home', 'Wished happy birthday', 'Rang twice, no answer']);
        assert.equal(row.contact_restriction.restricted, false);

        /* Acceptance: a future call time is a 400 and nothing is written. */
        const before = await count('SELECT COUNT(*) FROM crm.customer_activity_events');
        await assert.rejects(updateCelebration({ ...base, call_status: 'no_answer', attemptedAt: new Date(Date.now() + 3_600_000).toISOString() }),
            (error) => error.status === 400 && error.field === 'attemptedAt');
        await assert.rejects(updateCelebration({ ...base, call_status: 'no_answer', attemptedAt: new Date(Date.now() - 25 * 3_600_000).toISOString() }),
            (error) => error.status === 400 && error.field === 'attemptedAt');
        assert.equal(await count('SELECT COUNT(*) FROM crm.customer_activity_events'), before);

        /* A request key replays; a different payload under it is refused. */
        const keyed = { ...base, call_status: 'wished', notes: 'Called again to confirm the visit', attemptedAt: new Date().toISOString(), requestKey: 'celebration-replay-0001' };
        const once = await updateCelebration(keyed);
        const twice = await updateCelebration(keyed);
        assert.equal(twice.history.replayed, true);
        assert.equal(twice.history.call_id, once.history.call_id);
        await assert.rejects(updateCelebration({ ...keyed, notes: 'Something else' }), (error) => error.status === 409 && error.errorCode === 'request_key_reused');
        assert.equal(await count('SELECT COUNT(*) FROM crm.customer_calls WHERE remark=$1', ['Called again to confirm the visit']), 1);

        /* OQ-06: a call to a do-not-contact customer is refused with nothing
           written; skipping them with a remark is recorded. */
        await assert.rejects(updateCelebration({ ...base, custId: '0013', celebrated: false, call_status: 'wished' }),
            (error) => error.status === 409 && error.errorCode === 'contact_restricted');
        assert.equal(await count(`SELECT COUNT(*) FROM crm.celebrations WHERE cust_id='0013'`), 0);
        assert.equal(await count(`SELECT COUNT(*) FROM crm.customer_tasks t JOIN crm.customers c ON c.id=t.customer_id WHERE c.cust_id='0013'`), 0);
        const skipped = await updateCelebration({ ...base, custId: '0013', celebrated: false, call_status: 'skip', notes: 'Customer asked not to be called' });
        assert.equal(skipped.history.event_type, 'occasion_status_changed');

        /* A 'do not contact' answer marks the customer and audits it on the occasion task. */
        const optOut = await updateCelebration({ ...base, custId: '0014', celebrated: false, call_status: 'wished', disposition: 'do_not_contact',
            notes: 'Please stop calling me' });
        assert.equal(optOut.contact_restriction_changed, true);
        const { rows: [customer] } = await db.query(`SELECT contact_restriction, contact_restriction_source, contact_restriction_reason
            FROM crm.customers WHERE cust_id='0014'`);
        assert.deepEqual(customer, { contact_restriction: 'do_not_contact', contact_restriction_source: 'call_disposition', contact_restriction_reason: 'Please stop calling me' });
        assert.deepEqual((await db.query(`SELECT a.event_type, a.call_id IS NOT NULL AS with_call FROM crm.customer_activity_events a
            JOIN crm.customer_tasks t ON t.id=a.task_id JOIN crm.customers c ON c.id=t.customer_id WHERE c.cust_id='0014' ORDER BY a.id`)).rows,
        [{ event_type: 'occasion_call_logged', with_call: true }, { event_type: 'contact_restriction_set', with_call: true }]);
        assert.equal((await db.query(`SELECT disposition FROM crm.customer_calls l JOIN crm.customers c ON c.id=l.customer_id WHERE c.cust_id='0014'`)).rows[0].disposition,
            'do_not_contact');

        /* W11-02 review: an occasion task is the day's history, never open
           work. A 'No answer' leaves it completed, so the follow-up queues,
           the overlap check, "n other open" and Customer 360 never count it,
           and it never turns overdue the next day. */
        const nextDay = `${month}-02`;
        await updateCelebration({ ...base, celebrationDate: nextDay, celebrated: false, call_status: 'no_answer', notes: 'No answer on the second day' });
        const history = (await db.query('SELECT id, version, task_state, completed_at FROM crm.customer_tasks WHERE source_event_key=$1',
            [occasionEventKey(7, '0012', nextDay)])).rows[0];
        assert.equal(history.task_state, 'completed');
        assert.ok(history.completed_at instanceof Date);
        await updateCelebration({ ...base, celebrationDate: nextDay, celebrated: false, call_status: 'pending', notes: 'Reset to call again' });
        const reset = (await db.query('SELECT task_state, completed_at, version FROM crm.customer_tasks WHERE id=$1', [history.id])).rows[0];
        assert.deepEqual([reset.task_state, reset.completed_at.getTime(), reset.version], ['completed', history.completed_at.getTime(), history.version + 1],
            'a reset keeps the history task completed with its first completion time');
        assert.equal(await count(`SELECT COUNT(*) FROM crm.customer_tasks WHERE workflow='occasion' AND task_state NOT IN ('completed','cancelled')`), 0,
            'no celebration write leaves an active occasion task');
        const active = await listTasks({ user: admin, state: 'active' });
        assert.equal(active.rows.some((item) => Number(item.id) === Number(history.id)), false);
        assert.equal((await listTasks({ user: admin, state: 'active', workflow: 'occasion' })).total, 0);
        const occasions = await listTasks({ user: admin, state: 'all', workflow: 'occasion' });
        const listedHistory = occasions.rows.find((item) => Number(item.id) === Number(history.id));
        assert.ok(listedHistory, 'All states lists it as history');
        assert.deepEqual([listedHistory.needs_review, listedHistory.other_active_tasks], [false, 0]);
        await assert.rejects(recordCall({ user: admin, taskId: history.id, version: reset.version, outcome: 'interested', requestKey: 'occasion-pg-call-0001' }),
            (error) => error.status === 409 && error.errorCode === 'occasion_task');
        assert.equal(await count('SELECT COUNT(*) FROM crm.customer_calls WHERE task_id=$1', [history.id]), 1);

        /* Customer 360 reads open and overdue follow-ups as task_state NOT IN
           ('completed','cancelled'): the celebration days add none. */
        const quiet = console.error;
        console.error = () => {};
        let profile;
        try { profile = await customerProfile({ user: admin, uniqueCustomerId: '7/0012' }); } finally { console.error = quiet; }
        assert.equal(profile.summary.follow_up.tasks_status, 'ok');
        assert.deepEqual([profile.summary.follow_up.open_tasks, profile.summary.follow_up.overdue_tasks, profile.summary.follow_up.next_task_reason],
            [0, 0, null], 'Customer 360 shows no open or overdue task and no "Birthday call" next task');

        /* 'Add follow-up' after a No answer day: no overlap to confirm. */
        const created = await createTask({ user: admin, customerId: '7/0012', reason: 'Ask about the anniversary gift',
            dueAt: new Date(Date.now() + 48 * 3_600_000).toISOString(), requestKey: 'occasion-pg-create-0001' });
        assert.ok(created.task.id, "created without confirmOverlap");
        const detail = await taskDetail({ user: admin, taskId: created.task.id });
        assert.deepEqual(detail.context.other_active_tasks, [], 'the celebration days are not other open follow-ups');

        /* A double submit under one client key waits on the key's advisory
           lock and replays: one call, no 500 on the unique request key. */
        const doubled = { ...base, celebrationDate: nextDay, celebrated: false, call_status: 'no_answer', notes: 'Tried once more',
            attemptedAt: new Date().toISOString(), requestKey: 'celebration-double-0001' };
        const pair = await Promise.all([updateCelebration(doubled), updateCelebration(doubled)]);
        assert.deepEqual(pair.map((item) => item.history.replayed).sort(), [false, true]);
        assert.equal(pair[0].history.call_id, pair[1].history.call_id);
        assert.equal(await count('SELECT COUNT(*) FROM crm.customer_calls WHERE remark=$1', ['Tried once more']), 1);

        /* A Do not contact answer and a plain update of the same day at once
           take the customer row in one order: both save, neither deadlocks. */
        const race = await Promise.allSettled([
            updateCelebration({ ...base, custId: '0015', celebrated: false, call_status: 'wished', disposition: 'do_not_contact', notes: 'Stop calling me' }),
            updateCelebration({ ...base, custId: '0015', celebrated: false, call_status: 'skip', notes: 'Skipped for today' }),
        ]);
        assert.deepEqual(race.map((item) => item.status), ['fulfilled', 'fulfilled'], String(race.find((item) => item.reason)?.reason?.message || ''));
        assert.equal((await db.query(`SELECT contact_restriction FROM crm.customers WHERE cust_id='0015'`)).rows[0].contact_restriction, 'do_not_contact');

        /* An occasion task an earlier build left active is closed once by the
           migration, with a system event; a re-run changes nothing. */
        const legacyDay = `${month}-03`;
        const { rows: [legacyTask] } = await db.query(`INSERT INTO crm.customer_tasks
                (customer_id, workflow, source_event_key, source_type, source_ref, reason, task_state, due_at)
            SELECT id, 'occasion', $1, 'occasion', $2, 'Birthday call for a past day', 'in_progress', NOW() - INTERVAL '1 day'
              FROM crm.customers WHERE cust_id='0012' RETURNING id, version`, [occasionEventKey(7, '0012', legacyDay), legacyDay]);
        await db.query(migration);
        await db.query(migration);
        const healed = (await db.query('SELECT task_state, completed_at, version FROM crm.customer_tasks WHERE id=$1', [legacyTask.id])).rows[0];
        assert.deepEqual([healed.task_state, healed.completed_at instanceof Date, healed.version], ['completed', true, legacyTask.version + 1]);
        const closedEvents = (await db.query(`SELECT event_type, actor_type, actor_id, actor_name, before_state->>'task_state' AS before,
                after_state->>'task_state' AS after FROM crm.customer_activity_events WHERE task_id=$1`, [legacyTask.id])).rows;
        assert.deepEqual(closedEvents, [{ event_type: 'occasion_task_closed', actor_type: 'system', actor_id: null,
            actor_name: 'w11-02.occasion-close', before: 'in_progress', after: 'completed' }]);
    } finally {
        Object.assign(pool, original);
        resetHistoryCache();
        resetContactColumnCache();
        invalidateRoster();
        await db.query('DROP SCHEMA IF EXISTS crm, hr, core CASCADE').catch(() => {});
    }
});
