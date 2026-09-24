import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { pool } from '../src/config/db.js';
import {
    appendCall,
    CALL_RESULTS,
    CALL_STATUSES,
    callbackPredicate,
    coverageCutoffFor,
    currentCycleMonth,
    CUSTOMER_OUTCOMES,
    detail,
    filterOptions,
    list,
    parseCallSplit,
    registerStatusOf,
    schemeCallbackQueueArm,
    STATUS_INPUTS,
} from '../src/services/schemeCalling.service.js';
import { callingContext } from '../src/services/crmInsights.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';
import { resetContactColumnCache } from '../src/services/contactPrivacy.service.js';
import { invalidateRoster } from '../src/services/branchRoster.service.js';
import {
    appendCall as appendCallController,
    list as listController,
} from '../src/controllers/schemeCalling.controller.js';

const MIGRATION_PATH = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '..', 'db', 'migrations', '2026_09_15_scheme_call_idempotency.sql',
);
/* W11-02: the call status split lives in the approved workflow migration. */
const WORKFLOW_MIGRATION_PATH = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '..', 'db', 'migrations', '2026_09_13_customer_workflows.sql',
);

/** Business day in the service's zone, shifted by whole days. */
const businessDay = (offsetDays = 0) => {
    const zone = process.env.CRM_CRON_TZ || process.env.SALES_CRON_TZ || 'Asia/Kolkata';
    const today = new Intl.DateTimeFormat('en-CA', {
        timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date());
    const date = new Date(`${today}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + offsetDays);
    return date.toISOString().slice(0, 10);
};

const requestKey = (n = 1) => `w2-08-request-${String(n).padStart(6, '0')}`;

const responseRecorder = () => {
    const state = { status: 200, body: null };
    const res = {
        status(code) { state.status = code; return res; },
        json(body) { state.body = body; return body; },
    };
    return { state, res };
};

test('scheme calling list is fixed at 50 and applies manager branch scope to KPIs and rows', async () => {
    const originalQuery = pool.query;
    const calls = [];
    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/FROM core\.v_active_branches/i.test(sql)) {
                return { rows: [{ id: 7, code: 'CHK', name: 'Chowk', city: 'Delhi', active_since: '2026-01-01' }] };
            }
            if (/COUNT\(\*\)::int AS total/i.test(sql)) {
                return { rows: [{
                    total: 31, accounts_with_pending: 20, pending_installments: 24,
                    overdue: 3, due_soon: 5, contacted: 9, untouched: 22,
                }] };
            }
            if (/SELECT\s+t\.id AS task_id/i.test(sql) && /ORDER BY \(t\.pending_installments > 0\)/i.test(sql)) {
                return { rows: [{ task_id: 1, branch_id: 7, pending_installments: 1, latest_event_id: '44' }] };
            }
            if (/FROM kitty\.scheme_calling_sync_log/i.test(sql)) {
                return { rows: [{ status: 'partial', missing_branch_ids: [8] }] };
            }
            if (/FROM kitty\.scheme_calling_branch_sync/i.test(sql)) {
                return { rows: [{ branch_id: 7 }] };
            }
            throw new Error(`Unexpected query: ${sql}`);
        };

        const result = await list({
            user: { role: 'manager', branch_ids: [7] },
            cycleMonth: currentCycleMonth(),
            dueStatus: 'pending',
            page: 3,
        });
        assert.equal(result.page, 3);
        assert.equal(result.perPage, 50);
        assert.equal(result.pages, 1);
        assert.equal(result.total, 31);
        assert.deepEqual(result.kpis, {
            total: 31,
            accounts_with_pending: 20,
            pending_installments: 24,
            overdue: 3,
            due_soon: 5,
            contacted: 9,
            untouched: 22,
            /* W5-01 note: the callback counts are KPIs of the same queue. */
            callbacks_due_today: 0,
            callbacks_overdue: 0,
        });
        /* The form's stale-agent basis is the task's own latest event id. */
        assert.equal(result.rows[0].latest_event_id, 44);

        const summary = calls.find(({ sql }) => /COUNT\(\*\)::int AS total/i.test(sql));
        const data = calls.find(({ sql }) => /ORDER BY \(t\.pending_installments > 0\)/i.test(sql));
        assert.ok(summary);
        assert.ok(data);
        assert.match(summary.sql, /t\.branch_id=ANY\(\$3::int\[\]\)/);
        assert.match(summary.sql, /t\.pending_installments > 0/);
        assert.match(data.sql, /t\.draw_date < \$2::date\) DESC NULLS LAST/);
        assert.match(data.sql, /ev\.id AS latest_event_id/);
        assert.deepEqual(summary.params.slice(2), [[7]]);
        assert.deepEqual(data.params.slice(-2), [50, 100]);
    } finally {
        pool.query = originalQuery;
    }
});

/* â”€â”€â”€ Call appends: in-memory transactional store â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
   Stands in for crm.scheme_call_tasks and crm.scheme_call_events with the two
   locks appendCall relies on â€” the advisory lock per request key and the row
   lock per task â€” both held until COMMIT or ROLLBACK, like PostgreSQL. An
   uncommitted insert is invisible to other transactions. `rowLocks: false`
   turns the row lock off to show the race the lock prevents. */

const schemeTask = () => ({
    task_id: 99,
    cycle_month: currentCycleMonth(),
    branch_id: 7,
    showroom_code: 'CHK',
    customer_id: '0012',
    customer_name: 'Synthetic customer',
    rso_emp_code: 42,
    source_active: true,
});

const storedEvent = (overrides = {}) => ({
    id: 7,
    task_id: 99,
    call_status: 'paid_resolved',
    remark: 'Synthetic payment confirmed',
    follow_up_date: null,
    actor_id: 31,
    actor_name: 'Other Agent',
    actor_role: 'branch_manager',
    actor_emp_code: null,
    request_key: null,
    request_fingerprint: null,
    created_at: '2026-09-14T04:00:00.000Z',
    ...overrides,
});

const eventRow = (event) => ({
    event_id: String(event.id),
    task_id: String(event.task_id),
    call_status: event.call_status,
    call_result: event.call_result ?? null,
    customer_outcome: event.customer_outcome ?? null,
    remark: event.remark,
    follow_up_date: event.follow_up_date,
    actor_id: event.actor_id,
    actor_name: event.actor_name,
    actor_role: event.actor_role,
    actor_emp_code: event.actor_emp_code,
    created_at: event.created_at,
});

const createCallStore = ({ tasks = [schemeTask()], events = [], rowLocks = true, customer = null } = {}) => {
    const store = {
        tasks,
        events: events.map((event) => ({ ...event })),
        statements: [],
        inserts: 0,
        connections: 0,
        released: 0,
        customer: customer ? { ...customer } : null,
        customerUpdates: [],
    };
    let nextId = 1 + Math.max(0, ...store.events.map((event) => event.id));
    const locks = new Map();
    const acquire = async (name, held) => {
        while (locks.has(name)) await locks.get(name).promise;
        let release;
        const promise = new Promise((resolve) => { release = resolve; });
        locks.set(name, { promise, release });
        held.push(name);
    };
    const releaseAll = (held) => {
        for (const name of held.splice(0)) {
            const lock = locks.get(name);
            locks.delete(name);
            lock?.release();
        }
    };
    const inScope = (sql, params, task) => {
        if (/AND 1=0/.test(sql)) return false;
        if (/t\.rso_emp_code=\$2/.test(sql)) return task.rso_emp_code === params[1];
        if (/t\.branch_id=ANY\(\$2::int\[\]\)/.test(sql)) return params[1].includes(task.branch_id);
        return true;
    };

    store.connect = async () => {
        store.connections += 1;
        const held = [];
        let pending = [];
        return {
            query: async (sql, params = []) => {
                const text = String(sql).trim();
                store.statements.push({ sql: text, params });
                /* Yield like a network round trip so concurrent callers interleave. */
                await new Promise((resolve) => setImmediate(resolve));
                if (text === 'BEGIN') return { rows: [] };
                if (text === 'COMMIT') {
                    store.events.push(...pending);
                    pending = [];
                    releaseAll(held);
                    return { rows: [] };
                }
                if (text === 'ROLLBACK') {
                    pending = [];
                    releaseAll(held);
                    return { rows: [] };
                }
                if (/pg_advisory_xact_lock/.test(text)) {
                    await acquire(`advisory:${params[0]}`, held);
                    return { rows: [{}] };
                }
                if (/FROM crm\.scheme_call_tasks t/.test(text) && /WHERE t\.id=\$1/.test(text)) {
                    assert.match(text, /FOR NO KEY UPDATE/);
                    assert.match(text, /t\.source_active=TRUE/);
                    const task = store.tasks.find((row) => row.task_id === Number(params[0]));
                    if (!task || !task.source_active || !inScope(text, params, task)) return { rows: [] };
                    if (rowLocks) await acquire(`task:${task.task_id}`, held);
                    return { rows: [{ task_id: String(task.task_id), cycle_month: task.cycle_month,
                        contact_restriction: store.customer?.contact_restriction ?? null, customer_row_id: store.customer?.id ?? null }] };
                }
                /* The CRM customer, for a 'do not contact' answer (OQ-06). */
                if (/FROM crm\.customers WHERE id=\$1 FOR UPDATE/.test(text)) {
                    return { rows: store.customer && String(store.customer.id) === String(params[0]) ? [{ ...store.customer }] : [] };
                }
                if (/UPDATE crm\.customers/.test(text)) {
                    store.customerUpdates.push(params);
                    store.customer = { ...store.customer, contact_restriction: params[1], contact_restriction_reason: params[2], contact_restriction_source: params[3] };
                    return { rows: [{ ...store.customer, contact_restriction_updated_at: new Date('2026-09-19T05:00:00Z'), contact_restriction_updated_by_name: params[6] }] };
                }
                if (/FROM crm\.scheme_call_events e/.test(text) && /WHERE e\.request_key=\$1/.test(text)) {
                    const row = store.events.find((event) => event.request_key === params[0]);
                    return { rows: row ? [{ ...eventRow(row), request_fingerprint: row.request_fingerprint }] : [] };
                }
                if (/FROM crm\.scheme_call_events e/.test(text) && /WHERE e\.task_id=\$1/.test(text)) {
                    assert.match(text, /ORDER BY e\.created_at DESC, e\.id DESC/);
                    const latest = store.events
                        .filter((event) => event.task_id === Number(params[0]))
                        .sort((a, b) => b.id - a.id)[0];
                    return { rows: latest ? [eventRow(latest)] : [] };
                }
                if (/INSERT INTO crm\.scheme_call_events/.test(text)) {
                    store.inserts += 1;
                    const [taskId, callStatus, remark, followUpDate, actorId, actorName, actorRole, actorEmpCode, key, fingerprint, callResult, customerOutcome] = params;
                    assert.match(text, /'recorded'\)/, 'the service writes the split as recorded');
                    const row = {
                        id: nextId,
                        task_id: Number(taskId),
                        call_status: callStatus,
                        call_result: callResult,
                        customer_outcome: customerOutcome,
                        remark,
                        follow_up_date: followUpDate,
                        actor_id: actorId,
                        actor_name: actorName,
                        actor_role: actorRole,
                        actor_emp_code: actorEmpCode,
                        request_key: key,
                        request_fingerprint: fingerprint,
                        created_at: new Date(Date.UTC(2026, 8, 14, 5, 0, nextId)).toISOString(),
                    };
                    nextId += 1;
                    pending.push(row);
                    return { rows: [eventRow(row)] };
                }
                throw new Error(`Unexpected query: ${text}`);
            },
            release: () => {
                store.released += 1;
                releaseAll(held);
            },
        };
    };
    return store;
};

const withCallStore = async (options, work) => {
    const store = createCallStore(options);
    const originalConnect = pool.connect;
    const originalQuery = pool.query;
    try {
        pool.connect = store.connect;
        pool.query = async (sql) => { throw new Error(`appendCall must use its transaction client: ${sql}`); };
        await work(store);
    } finally {
        pool.connect = originalConnect;
        pool.query = originalQuery;
    }
};

/* No database access at all: neither the pool nor a transaction client. */
const withoutDatabase = async (work) => {
    const originalConnect = pool.connect;
    const originalQuery = pool.query;
    const touched = { count: 0 };
    try {
        pool.connect = async () => { touched.count += 1; throw new Error('must not connect'); };
        pool.query = async () => { touched.count += 1; throw new Error('must not query'); };
        await work(touched);
    } finally {
        pool.connect = originalConnect;
        pool.query = originalQuery;
    }
};

const rsoOne = { sub: 12, role: 'user', emp_code: 42, name: 'RSO One', account_type: 'employee' };

test('call update appends one actor-attributed event in a transaction and never updates an old event', async () => {
    await withCallStore({ tasks: [{ ...schemeTask(), rso_emp_code: 158 }] }, async (store) => {
        const result = await appendCall({
            user: { sub: 12, role: 'user', emp_code: 158, name: 'RSO One' },
            taskId: 99,
            status: 'payment_promised',
            remark: ' Will pay tomorrow ',
            requestKey: requestKey(1),
            expectedLatestEventId: null,
        });
        assert.equal(result.replayed, false);
        assert.equal(result.event.event_id, 1);
        assert.equal(result.event.task_id, 99);
        assert.equal(result.task.call_status, 'payment_promised');
        assert.equal(result.task.latest_event_id, 1);

        const insert = store.statements.find(({ sql }) => /INSERT INTO crm\.scheme_call_events/.test(sql));
        assert.ok(insert);
        assert.deepEqual(insert.params.slice(0, 9), [
            99, 'payment_promised', 'Will pay tomorrow', null,
            12, 'RSO One', 'user', 158, requestKey(1),
        ]);
        assert.match(insert.params[9], /^[0-9a-f]{64}$/);
        assert.match(insert.sql, /clock_timestamp\(\)/);

        const order = store.statements.map(({ sql }) => (
            sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' ? sql
                : /pg_advisory_xact_lock/.test(sql) ? 'advisory'
                    : /FOR NO KEY UPDATE/.test(sql) ? 'task-lock'
                        : /e\.request_key=\$1/.test(sql) ? 'replay'
                            : /e\.task_id=\$1/.test(sql) ? 'latest'
                                : /INSERT/.test(sql) ? 'insert' : sql
        ));
        assert.deepEqual(order, ['BEGIN', 'advisory', 'task-lock', 'replay', 'latest', 'insert', 'COMMIT']);
        const advisory = store.statements.find(({ sql }) => /pg_advisory_xact_lock/.test(sql));
        assert.match(advisory.sql, /hashtextextended\(\$1, 0\)/);
        assert.deepEqual(advisory.params, [`scheme-request:${requestKey(1)}`]);
        assert.equal(store.statements.some(({ sql }) => /UPDATE crm\.scheme_call_events/i.test(sql)), false);
        assert.equal(store.released, 1);
    });
});

test("yesterday's follow-up date gives 400 before any database work; today is accepted", async () => {
    await withoutDatabase(async (touched) => {
        await assert.rejects(
            appendCall({
                user: rsoOne, taskId: 99, status: 'follow_up', followUpDate: businessDay(-1),
                requestKey: requestKey(2), expectedLatestEventId: null,
            }),
            (error) => error.status === 400 && error.field === 'followUpDate'
                && error.message === 'Choose today or a later follow-up date.',
        );
        const { state, res } = responseRecorder();
        await appendCallController({
            user: rsoOne,
            params: { taskId: '99' },
            body: { status: 'payment_promised', followUpDate: businessDay(-1), requestKey: requestKey(2), expectedLatestEventId: null },
        }, res);
        assert.equal(state.status, 400);
        assert.deepEqual(state.body, {
            message: 'Scheme calling request failed.',
            detail: 'Choose today or a later follow-up date.',
            field: 'followUpDate',
        });
        assert.equal(touched.count, 0);
    });

    await withCallStore({}, async (store) => {
        const result = await appendCall({
            user: rsoOne, taskId: 99, status: 'follow_up', followUpDate: businessDay(0),
            requestKey: requestKey(3), expectedLatestEventId: null,
        });
        assert.equal(result.task.follow_up_date, businessDay(0));
        assert.equal(store.inserts, 1);
    });
});

test('follow-up date rules are enforced before the database', async () => {
    await withoutDatabase(async (touched) => {
        for (const [input, message] of [
            [{ status: 'no_answer', followUpDate: businessDay(2) }, /applies only to Follow-up or Payment Promised/],
            [{ status: 'paid_resolved', followUpDate: businessDay(0) }, /applies only to Follow-up or Payment Promised/],
            [{ status: 'follow_up' }, /Choose a follow-up date for Follow-up status/],
            [{ status: 'follow_up', followUpDate: '2026-02-31' }, /valid YYYY-MM-DD/],
        ]) {
            await assert.rejects(
                appendCall({ user: rsoOne, taskId: 99, requestKey: requestKey(4), expectedLatestEventId: null, ...input }),
                (error) => error.status === 400 && error.field === 'followUpDate' && message.test(error.message),
                JSON.stringify(input),
            );
        }
        assert.equal(touched.count, 0);
    });
});

test('requestKey and expectedLatestEventId are required and validated before the database', async () => {
    await withoutDatabase(async (touched) => {
        const base = { user: rsoOne, taskId: 99, status: 'no_answer', requestKey: requestKey(5), expectedLatestEventId: null };
        for (const key of [undefined, null, '', 'too-short', 'has space 0123456789', 'x'.repeat(101), 1234567890123456789, 'bad/chars/0123456789']) {
            await assert.rejects(
                appendCall({ ...base, requestKey: key }),
                (error) => error.status === 400 && error.field === 'requestKey',
                `requestKey ${JSON.stringify(key)}`,
            );
        }
        for (const expected of [undefined, 'abc', 0, -1, 1.5, true, {}, '12345678901234567890']) {
            const input = { ...base };
            if (expected === undefined) delete input.expectedLatestEventId;
            else input.expectedLatestEventId = expected;
            await assert.rejects(
                appendCall(input),
                (error) => error.status === 400 && error.field === 'expectedLatestEventId',
                `expectedLatestEventId ${JSON.stringify(expected)}`,
            );
        }
        /* The controller keeps "absent" distinct from null. */
        const { state, res } = responseRecorder();
        await appendCallController({
            user: rsoOne, params: { taskId: '99' }, body: { status: 'no_answer', requestKey: requestKey(5) },
        }, res);
        assert.equal(state.status, 400);
        assert.equal(state.body.field, 'expectedLatestEventId');
        assert.equal(touched.count, 0);
    });
});

test('the same requestKey twice gives one INSERT and returns the stored event', async () => {
    await withCallStore({}, async (store) => {
        const payload = {
            user: rsoOne, taskId: 99, status: 'no_answer', remark: 'Rang twice',
            requestKey: requestKey(6), expectedLatestEventId: null,
        };
        const first = await appendCall(payload);
        const second = await appendCall({ ...payload, taskId: '99', remark: ' Rang twice ' });
        assert.equal(store.inserts, 1);
        assert.equal(store.events.length, 1);
        assert.equal(first.replayed, false);
        assert.equal(second.replayed, true);
        assert.deepEqual(second.event, first.event);
        assert.deepEqual(second.task, first.task);

        /* Two in-flight duplicates (a double click) still write one row. */
        const next = { ...payload, requestKey: requestKey(7), expectedLatestEventId: first.event.event_id };
        const both = await Promise.all([appendCall(next), appendCall(next)]);
        assert.equal(store.inserts, 2);
        assert.equal(store.events.length, 2);
        assert.deepEqual(both.map((result) => result.replayed).sort(), [false, true]);
        assert.equal(both[0].event.event_id, both[1].event.event_id);
        assert.equal(store.released, store.connections);
    });

    await withCallStore({}, async (store) => {
        const body = { status: 'busy', requestKey: requestKey(8), expectedLatestEventId: null };
        const created = responseRecorder();
        await appendCallController({ user: rsoOne, params: { taskId: '99' }, body }, created.res);
        const replayed = responseRecorder();
        await appendCallController({ user: rsoOne, params: { taskId: '99' }, body }, replayed.res);
        assert.equal(created.state.status, 201);
        assert.equal(replayed.state.status, 200);
        assert.equal(replayed.state.body.replayed, true);
        assert.equal(store.inserts, 1);
    });
});

test('the same requestKey with different call details or a different agent is 409 and inserts nothing', async () => {
    await withCallStore({}, async (store) => {
        const payload = { user: rsoOne, taskId: 99, status: 'no_answer', requestKey: requestKey(9), expectedLatestEventId: null };
        const first = await appendCall(payload);
        for (const changed of [
            { status: 'busy' },
            { remark: 'Different note' },
            { expectedLatestEventId: first.event.event_id },
            { user: { ...rsoOne, sub: 13, name: 'RSO Two' } },
        ]) {
            await assert.rejects(
                appendCall({ ...payload, ...changed }),
                (error) => error.status === 409 && error.errorCode === 'request_key_reused',
                JSON.stringify(changed),
            );
        }
        assert.equal(store.inserts, 1);
        assert.equal(store.statements.filter(({ sql }) => sql === 'ROLLBACK').length, 4);
        assert.equal(store.released, store.connections);
    });
});

test('a stale expectedLatestEventId gives 409 with the latest event and inserts nothing', async () => {
    await withCallStore({ events: [storedEvent({ id: 6, call_status: 'no_answer' }), storedEvent()] }, async (store) => {
        for (const expected of [6, null, '6']) {
            await assert.rejects(
                appendCall({ user: rsoOne, taskId: 99, status: 'payment_promised', requestKey: requestKey(10), expectedLatestEventId: expected }),
                (error) => error.status === 409
                    && error.errorCode === 'stale_call_state'
                    && error.latestEvent?.event_id === 7
                    && error.latestEvent.actor_name === 'Other Agent'
                    && /Another agent updated this account/.test(error.message),
                `expected ${JSON.stringify(expected)}`,
            );
        }
        assert.equal(store.inserts, 0);
        assert.equal(store.released, store.connections);

        const { state, res } = responseRecorder();
        await appendCallController({
            user: rsoOne,
            params: { taskId: '99' },
            body: { status: 'payment_promised', requestKey: requestKey(11), expectedLatestEventId: 6 },
        }, res);
        assert.equal(state.status, 409);
        assert.equal(state.body.message, 'Scheme calling request failed.');
        assert.equal(state.body.code, 'stale_call_state');
        assert.equal(state.body.latest_event.event_id, 7);
        assert.equal(state.body.latest_event.call_status, 'paid_resolved');
        assert.match(state.body.detail, /Another agent updated this account/);

        /* Based on the real latest event, the same save goes through. */
        const saved = await appendCall({ user: rsoOne, taskId: 99, status: 'payment_promised', requestKey: requestKey(12), expectedLatestEventId: 7 });
        assert.equal(saved.task.latest_event_id, 8);
        assert.equal(store.inserts, 1);
    });
});

test('concurrent appends with the same expectedLatestEventId: exactly one succeeds (mocked locks)', async () => {
    const race = (store) => Promise.allSettled([
        appendCall({ user: rsoOne, taskId: 99, status: 'payment_promised', remark: 'Agent A', requestKey: requestKey(13), expectedLatestEventId: 7 }),
        appendCall({ user: { role: 'branch_manager', branch_ids: [7], id: 31, name: 'Agent B' }, taskId: 99, status: 'refused', remark: 'Agent B', requestKey: requestKey(14), expectedLatestEventId: 7 }),
    ]).then((results) => ({ results, store }));

    await withCallStore({ events: [storedEvent()] }, async (store) => {
        const { results } = await race(store);
        const fulfilled = results.filter((result) => result.status === 'fulfilled');
        const rejected = results.filter((result) => result.status === 'rejected');
        assert.equal(fulfilled.length, 1);
        assert.equal(rejected.length, 1);
        assert.equal(rejected[0].reason.status, 409);
        assert.equal(rejected[0].reason.errorCode, 'stale_call_state');
        assert.equal(rejected[0].reason.latestEvent.event_id, fulfilled[0].value.event.event_id);
        assert.equal(store.inserts, 1);
        assert.equal(store.events.length, 2);
        assert.equal(store.released, 2);
    });

    /* Control: without the task row lock both writers read event 7 and both
       append â€” the race this test would miss if the lock were not exercised. */
    await withCallStore({ events: [storedEvent()], rowLocks: false }, async (store) => {
        const { results } = await race(store);
        assert.equal(results.filter((result) => result.status === 'fulfilled').length, 2);
        assert.equal(store.inserts, 2);
    });
});

test('previous-month task is read-only', async () => {
    await withCallStore({ tasks: [{ ...schemeTask(), task_id: 100, cycle_month: '2020-01' }] }, async (store) => {
        await assert.rejects(
            appendCall({
                user: { role: 'super_admin', id: 1 },
                taskId: 100,
                status: 'no_answer',
                requestKey: requestKey(15),
                expectedLatestEventId: null,
            }),
            (error) => error.status === 403 && /read-only/i.test(error.message),
        );
        assert.equal(store.inserts, 0);
        assert.ok(store.statements.some(({ sql }) => sql === 'ROLLBACK'));
        assert.equal(store.released, 1);
    });
});

test('a task outside the caller scope or no longer active is 404 and releases the transaction', async () => {
    await withCallStore({ tasks: [schemeTask(), { ...schemeTask(), task_id: 101, source_active: false }] }, async (store) => {
        for (const [user, taskId] of [
            [{ ...rsoOne, emp_code: 'E77' }, 99],
            [{ role: 'branch_manager', branch_ids: [9] }, 99],
            [{ role: 'user', emp_code: 'ABC' }, 99],
            [{ role: 'super_admin', id: 1 }, 101],
        ]) {
            await assert.rejects(
                appendCall({ user, taskId, status: 'busy', requestKey: requestKey(16), expectedLatestEventId: null }),
                (error) => error.status === 404,
            );
        }
        assert.equal(store.inserts, 0);
        assert.equal(store.released, store.connections);
        assert.equal(store.statements.filter(({ sql }) => sql === 'ROLLBACK').length, 4);
    });
});

test('invalid calendar follow-up date is rejected before any database call', async () => {
    await withoutDatabase(async (touched) => {
        await assert.rejects(
            appendCall({
                user: { role: 'super_admin', id: 1 },
                taskId: 1,
                status: 'follow_up',
                followUpDate: '2026-02-31',
                requestKey: requestKey(17),
                expectedLatestEventId: null,
            }),
            (error) => error.status === 400 && /valid YYYY-MM-DD/i.test(error.message),
        );
        assert.equal(touched.count, 0);
    });
});

test('historical coverage cutoff is the cycle end, not today', () => {
    assert.equal(coverageCutoffFor('2026-02'), '2026-02-28');
    assert.equal(coverageCutoffFor('2024-02'), '2024-02-29');
});

test('historical coverage excludes a showroom that had not opened in that cycle', async () => {
    const originalQuery = pool.query;
    const calls = [];
    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/FROM core\.v_active_branches/i.test(sql)) {
                return { rows: [
                    { id: 20, code: 'OLD', name: 'Open branch', active_since: '2026-07-01' },
                    { id: 21, code: 'NEW', name: 'Future branch', active_since: '2026-08-15' },
                ] };
            }
            if (/COUNT\(\*\)::int AS total/i.test(sql)) {
                return { rows: [{ total: 1, accounts_with_pending: 1, pending_installments: 1 }] };
            }
            if (/SELECT\s+t\.id AS task_id/i.test(sql) && /ORDER BY \(t\.pending_installments > 0\)/i.test(sql)) {
                return { rows: [{ task_id: 10, branch_id: 20 }] };
            }
            if (/FROM kitty\.scheme_calling_sync_log/i.test(sql)) return { rows: [] };
            if (/SELECT DISTINCT t\.branch_id[\s\S]*FROM crm\.scheme_call_tasks t/i.test(sql)) {
                return { rows: [{ branch_id: 20 }] };
            }
            throw new Error(`Unexpected query: ${sql}`);
        };
        const result = await list({
            user: { role: 'super_admin' },
            cycleMonth: '2026-07',
        });
        assert.deepEqual(result.coverage, {
            eligibleShowrooms: 1,
            coveredShowrooms: 1,
            missingShowrooms: [],
            complete: true,
        });
        const data = calls.find(({ sql }) => /ORDER BY \(t\.pending_installments > 0\)/i.test(sql));
        assert.doesNotMatch(data.sql, /t\.source_active=TRUE/i);
    } finally {
        pool.query = originalQuery;
    }
});

test('controller does not return database detail for a server error', async () => {
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const originalError = console.error;
    try {
        pool.query = async () => { throw new Error('relation secret_table does not exist'); };
        pool.connect = async () => { throw Object.assign(new Error('relation secret_table does not exist'), { code: '42P01' }); };
        console.error = () => {};
        const listed = responseRecorder();
        await listController({
            user: { role: 'super_admin' },
            query: { cycleMonth: '2026-08' },
        }, listed.res);
        assert.equal(listed.state.status, 500);
        assert.deepEqual(listed.state.body, { message: 'Scheme calling request failed.' });

        const appended = responseRecorder();
        await appendCallController({
            user: { role: 'super_admin', id: 1 },
            params: { taskId: '99' },
            body: { status: 'busy', requestKey: requestKey(18), expectedLatestEventId: null },
        }, appended.res);
        assert.equal(appended.state.status, 500);
        assert.deepEqual(appended.state.body, { message: 'Scheme calling request failed.' });
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
        console.error = originalError;
    }
});

/* â”€â”€â”€ Customer context in the scheme detail â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
   The detail endpoint is open to every staff role, so it must never carry
   the CEO-only Customer 360 payload: no bills, category mix, address, GST,
   marital status or contact fields, and scope is checked before totals. */

/* The stubbed database deliberately returns more columns than the service
   asks for; the response must still carry only the four identity fields. */
const leakyIdentityRow = () => ({
    customer_name: 'Synthetic customer',
    customer_id: '0012',
    branch_id: 7,
    branch_code: 'CHK',
    rso_name: 'Synthetic RSO',
    address: 'Synthetic street',
    gst_no: 'GSTSYNTHETIC',
    email: 'synthetic@example.invalid',
    marital_status: 'married',
    mobile: '9000000000',
});
const lifetimeRow = () => ({
    total_bills: 2, lifetime_gross: 150, lifetime_return: 25, lifetime_net: 125,
    bills_with_return: 1, bills_fully_returned: 0,
    first_purchase: '2026-01-02', last_purchase: '2026-08-09',
});
const expectedLifetime = () => ({
    total_bills: 2, lifetime_gross: 150, lifetime_return: 25, lifetime_net: 125,
    first_purchase: '2026-01-02', last_purchase: '2026-08-09',
});
/* U275 (owner decision OQ-14): the calling context also carries the eligible
   sale-bill summary (customerPurchaseSummaries) and the bill freshness note,
   run with the linked totals after the scoped identity query. */
const todayIst = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const BILLS_REFRESHED_AT = new Date(Date.now() - 60 * 60_000).toISOString();
const purchaseSummaryRow = () => ({
    unique_customer_id: '7/0012', eligible_bill_count: 1, first_qualifying_purchase: '2026-08-09', last_qualifying_purchase: '2026-08-09',
    eligible_gross: '120.00', eligible_returns: '20.00', eligible_net: '100.00', average_bill_value: '100.00',
    last_qualifying_bill_id: '2026/7/000002', last_qualifying_invoice_no: '000002', last_qualifying_net: '100.00',
    excluded_bill_count: 1, ambiguous_bill_count: 0, payment_document_count: 2,
});
const expectedPurchaseHistory = () => ({
    status: 'ok', basis: 'observed_qualifying_mis_definition', as_of: todayIst(),
    eligible_bill_count: 1, eligible_net: '100.00', average_bill_value: '100.00',
    last_bill: { unique_bill_id: '2026/7/000002', invoice_no: '000002', purchase_date: '2026-08-09', net: '100.00' },
});
const failedPurchaseHistory = () => ({
    status: 'failed', basis: 'observed_qualifying_mis_definition', as_of: todayIst(),
    eligible_bill_count: null, eligible_net: null, average_bill_value: null, last_bill: null,
});
/* OB-30 (owner decision 20-Sep-2026, batch 13): the calling context also
   carries "Customer since" â€” the creation date of that showroom's customer ID,
   with the OLDEST linked showroom's date leading (crmCustomer.linkedIdentity,
   in the viewer's own customer scope). The Calling workspace's meta line reads
   it; an absent one shows "Not available", never a zero. */
const identityLinkRow = () => ({
    id: 501, unique_customer_id: '7/0012', customer_id: '0012', customer_name: 'Synthetic customer',
    branch_id: 7, branch_code: 'CHK', branch_name: 'Synthetic showroom seven', created_date: '2024-04-02',
    rso_name: 'Synthetic RSO', rso_emp_code: 77, link_method: 'self',
    my_override_action: null, my_override_reason: null, my_override_actor_name: null, my_override_at: null,
});
const expectedCustomerSince = () => ({
    date: '2024-04-02', unique_customer_id: '7/0012', branch_code: 'CHK', branch_name: 'Synthetic showroom seven',
    basis: 'oldest_showroom_customer_id_creation_date_across_linked_ids',
});
const expectedContext = (accessScope) => ({
    identity: { customer_name: 'Synthetic customer', customer_id: '0012', branch_code: 'CHK', rso_name: 'Synthetic RSO' },
    customer_since: expectedCustomerSince(),
    customer_since_status: 'ok',
    /* OB-23 (owner decision 20-Sep-2026, batch 12): the Calling workspace and
       Customer 360 total the SAME linked identity, so this screen states which
       identity its figures cover and how many linked IDs the viewer cannot
       open - an RSO on a call and a manager on the profile must never be
       handed two different lifetime values for one person. This fixture has
       one record, so the set is that one. */
    rollup: { basis: 'linked_showroom_customer_ids_in_viewer_scope', records: 1, records_outside_scope: 0 },
    lifetime: expectedLifetime(),
    lifetime_status: 'ok',
    link_basis: 'source_links_then_current_manual_overrides',
    history_basis: 'all_available_linked_records',
    access_scope: accessScope,
    purchase_history: expectedPurchaseHistory(),
    bills_as_of: BILLS_REFRESHED_AT,
    stale: false,
    stale_reason: null,
});

const isTaskQuery = (sql) => /FROM crm\.scheme_call_tasks t/i.test(sql) && /WHERE t\.id=\$1/i.test(sql);
const isIdentityQuery = (sql) => /FROM crm\.v_customers c/i.test(sql);
/* U202: with link storage the totals read the effective set (FROM payments.v_bill_net v ... UNION ALL ... manual links). */
const isLifetimeQuery = (sql) => /AS total_bills/i.test(sql) && /payments\.v_bill_net/i.test(sql);
/* customerPurchaseSummarySql (aggregates only) and readBillNetFreshness. */
const isPurchaseSummaryQuery = (sql) => /key_bill_states/i.test(sql) && /AS eligible_bill_count/i.test(sql);
const isFreshnessQuery = (sql) => /FROM payments\.system_flags WHERE flag = \$1/i.test(sql);
/* OB-30: the linked-identity read behind "Customer since" (its link_mobile CTE). */
const isLinkedIdentityQuery = (sql) => /AS link_mobile/i.test(sql);
/* The Customer 360 category mix (CATEGORY_MIX_SQL) is the one sales read
   that must never run here; the eligible summary aggregates sales too. */
const isCategoryMixQuery = (sql) => /_main_category/i.test(sql);
const summaryParts = (sql, params, { purchaseFails = false } = {}) => {
    if (isLifetimeQuery(sql)) return { rows: [lifetimeRow()] };
    if (isPurchaseSummaryQuery(sql)) {
        if (purchaseFails) throw new Error('synthetic purchase summary failure');
        assert.deepEqual(params, [['7/0012'], todayIst()], 'the eligible summary reads this customer as of today (IST)');
        return { rows: [purchaseSummaryRow()] };
    }
    if (isFreshnessQuery(sql)) return { rows: [{ note: JSON.stringify({ ok: true, last_success_at: BILLS_REFRESHED_AT }) }] };
    /* OB-30: this customer's mobile is the 9000000000 placeholder, so no other
       showroom ID is linked to it and only its own record comes back. */
    if (isLinkedIdentityQuery(sql)) return { rows: [identityLinkRow()] };
    return null;
};

const withDetailQueries = async ({ identityVisible = () => true, purchaseFails = false } = {}, work) => {
    const originalQuery = pool.query;
    const originalWarn = console.warn;
    const calls = [];
    const warnings = [];
    try {
        console.warn = (...args) => { warnings.push(args.join(' ')); };
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (isCategoryMixQuery(sql)) throw new Error('Category mix must never run for scheme calling.');
            if (/SELECT\s+c\.\*/i.test(sql)) throw new Error('The full customer projection must never run for scheme calling.');
            if (isTaskQuery(sql)) return { rows: /AND 1=0/.test(sql) ? [] : [schemeTask()] };
            if (/FROM kitty\.scheme_customer_accounts/i.test(sql)) return { rows: [] };
            if (/FROM crm\.scheme_call_events e/i.test(sql)) return { rows: [] };
            if (isIdentityQuery(sql)) return { rows: identityVisible(params) ? [leakyIdentityRow()] : [] };
            const part = summaryParts(sql, params, { purchaseFails });
            if (part) return part;
            throw new Error(`Unexpected query: ${sql}`);
        };
        await work({ calls, warnings });
    } finally {
        pool.query = originalQuery;
        console.warn = originalWarn;
    }
};

const assertNoProfileLeak = (result, calls) => {
    const body = JSON.stringify(result);
    for (const forbidden of [
        '"bills"', 'category_mix', 'address', 'gst_no', 'email', 'marital_status',
        'Synthetic street', 'GSTSYNTHETIC', 'example.invalid', 'married', '9000000000',
    ]) {
        assert.equal(body.includes(forbidden), false, `scheme detail must not contain ${forbidden}`);
    }
    assert.equal(calls.some(({ sql }) => isCategoryMixQuery(sql)), false);
    assert.equal(calls.some(({ sql }) => /FROM payments\.v_bill_net b[\s\S]*ORDER BY/i.test(sql)), false,
        'no per-bill SELECT from payments.v_bill_net');
    const identityIndex = calls.findIndex(({ sql }) => isIdentityQuery(sql));
    for (const [label, isPart] of [['lifetime', isLifetimeQuery], ['eligible purchase summary', isPurchaseSummaryQuery], ['bill freshness', isFreshnessQuery]]) {
        const index = calls.findIndex(({ sql }) => isPart(sql));
        assert.ok(identityIndex >= 0 && index > identityIndex, `the scoped identity query runs before the ${label} query`);
    }
    assert.doesNotMatch(calls[identityIndex].sql, /c\.\*/);
};

test('scheme detail carries only scoped identity and linked-bill totals for RSOs, managers and the owner', async () => {
    for (const { user, taskParams, identityParams, accessScope } of [
        {
            user: { role: 'user', emp_code: 'E42', branch_ids: [7], sub: 5 },
            taskParams: [99, 42], identityParams: ['7/0012', [7], 42], accessScope: 'own_and_assigned_customers',
        },
        {
            user: { role: 'user', emp_code: '09', branch_ids: [7], sub: 6 },
            taskParams: [99, 9], identityParams: ['7/0012', [7], 9], accessScope: 'own_and_assigned_customers',
        },
        {
            user: { role: 'branch_manager', branch_ids: [7] },
            taskParams: [99, [7]], identityParams: ['7/0012', [7]], accessScope: 'authorized_showrooms',
        },
        {
            user: { role: 'super_admin' },
            taskParams: [99], identityParams: ['7/0012'], accessScope: 'full_business',
        },
    ]) {
        await withDetailQueries({}, async ({ calls, warnings }) => {
            const result = await detail({ user, taskId: 99 });
            assert.deepEqual(result.customer_profile, expectedContext(accessScope));
            assertNoProfileLeak(result, calls);

            const taskCall = calls.find(({ sql }) => isTaskQuery(sql));
            assert.deepEqual(taskCall.params, taskParams);
            const identityCall = calls.find(({ sql }) => isIdentityQuery(sql));
            /* Leading scope parameters only: the Customer 360 role scope may
               add an assignment arm with further parameters (W2-04). */
            assert.deepEqual(identityCall.params.slice(0, identityParams.length), identityParams);
            const lifetimeCalls = calls.filter(({ sql }) => isLifetimeQuery(sql));
            assert.equal(lifetimeCalls.length, 1);
            /* PREMISE UPDATED 21-Sep-2026 (OWNER_DECISIONS batch 12, OB-23):
               the linked-bill total takes a KEY SET, so the linked identity can
               be totalled on Customer 360. The Calling workspace answers for
               THIS showroom record, so it passes a one-key set. */
            assert.deepEqual(lifetimeCalls[0].params, [['7/0012']]);
            if (user.role === 'user') {
                assert.match(taskCall.sql, /t\.rso_emp_code=\$2/);
                assert.match(identityCall.sql, /c\.branch_id = ANY\(\$2::int\[\]\)/);
                assert.match(identityCall.sql, /c\.rso_emp_code = \$3::int/);
                assert.match(identityCall.sql, /st\.rso_emp_code = \$3::int/);
            }
            assert.deepEqual(warnings, []);
        });
    }
});

test('a failed eligible purchase part gives null figures and status failed, never zero; the linked totals still load', async () => {
    await withDetailQueries({ purchaseFails: true }, async ({ calls, warnings }) => {
        const result = await detail({ user: { role: 'super_admin' }, taskId: 99 });
        assert.deepEqual(result.customer_profile, { ...expectedContext('full_business'), purchase_history: failedPurchaseHistory() });
        assertNoProfileLeak(result, calls);
        assert.equal(warnings.length, 1, 'the failed part is logged once');
        assert.match(warnings[0], /calling_purchase_history section failed/);
    });
});

test('a scheme task customer outside the viewer scope: only the scope query runs and customer_profile is null', async () => {
    await withDetailQueries({
        identityVisible: (params) => Array.isArray(params[1]) && params[1].includes(7),
    }, async ({ calls, warnings }) => {
        const result = await detail({ user: { role: 'user', emp_code: 'E42', branch_ids: [9], sub: 5 }, taskId: 99 });
        assert.equal(result.customer_profile, null);
        assert.equal(result.task.task_id, 99);
        const customerCalls = calls.filter(({ sql }) => /crm\.v_customers|payments\.|sales\./i.test(sql));
        assert.equal(customerCalls.length, 1);
        assert.ok(isIdentityQuery(customerCalls[0].sql));
        assert.deepEqual(customerCalls[0].params.slice(0, 3), ['7/0012', [9], 42]);
        assert.deepEqual(warnings, [], 'out of scope is an expected state, not a warning');
    });
});

test('an RSO whose emp code has no digits sees no scheme task and binds no RSO parameter', async () => {
    await withDetailQueries({}, async ({ calls }) => {
        await assert.rejects(
            detail({ user: { role: 'user', emp_code: 'ABC', branch_ids: [7], sub: 5 }, taskId: 99 }),
            (error) => error.status === 404,
        );
        assert.equal(calls.length, 1);
        assert.match(calls[0].sql, /AND 1=0/);
        assert.deepEqual(calls[0].params, [99]);
    });
});

test('call events store the canonical RSO number for a prefixed emp code', async () => {
    await withCallStore({}, async (store) => {
        await appendCall({
            user: { sub: 12, role: 'user', emp_code: 'E42', name: 'RSO One' },
            taskId: 99,
            status: 'no_answer',
            requestKey: requestKey(19),
            expectedLatestEventId: null,
        });
        const taskLock = store.statements.find(({ sql }) => isTaskQuery(sql));
        assert.deepEqual(taskLock.params, [99, 42]);
        assert.match(taskLock.sql, /t\.rso_emp_code=\$2/);
        const insert = store.statements.find(({ sql }) => /INSERT INTO crm\.scheme_call_events/i.test(sql));
        assert.equal(insert.params[7], 42);
    });
});

test('calling context validates the customer key and refuses roles without customer scope before any query', async () => {
    const originalQuery = pool.query;
    let queries = 0;
    try {
        pool.query = async () => { queries += 1; throw new Error('Invalid input reached the database.'); };
        for (const uniqueCustomerId of [
            undefined, '', '0012', '0/0012', '07/0012', '7/', 'x/0012', 70012, `7/${'1'.repeat(249)}`,
        ]) {
            await assert.rejects(
                callingContext({ user: { role: 'super_admin' }, uniqueCustomerId }),
                (error) => error.status === 400,
                `key ${JSON.stringify(uniqueCustomerId)} must be rejected`,
            );
        }
        for (const user of [
            undefined,
            { role: 'vendor' },
            { role: 'manager', branch_ids: [] },
            { role: 'user', emp_code: 'ABC', branch_ids: [7] },
            { role: 'user', emp_code: '42', branch_ids: [] },
        ]) {
            assert.equal(await callingContext({ user, uniqueCustomerId: '7/0012' }), null);
        }
        assert.equal(queries, 0);

        const longest = `7/${'1'.repeat(248)}`;
        assert.equal(longest.length, 250);
        pool.query = async (sql, params) => {
            queries += 1;
            assert.ok(isIdentityQuery(sql));
            assert.deepEqual(params, [longest]);
            return { rows: [] };
        };
        assert.equal(await callingContext({ user: { role: 'admin' }, uniqueCustomerId: longest }), null);
        assert.equal(queries, 1);
    } finally {
        pool.query = originalQuery;
    }
});

/* Owner decision (BATCH 7b): linked-bill totals follow the Customer 360 role
   scope, not a flat role list. Asserted through behaviour so the test holds
   whatever list or helper crmInsights uses internally. */
test('linked-bill totals follow the calling scope: admins all customers, managers their showrooms, RSOs own or assigned customers', async () => {
    const originalQuery = pool.query;
    try {
        for (const { user, accessScope, inScope } of [
            { user: { role: 'super_admin' }, accessScope: 'full_business', inScope: true },
            { user: { role: 'admin' }, accessScope: 'full_business', inScope: true },
            { user: { role: 'branch_manager', branch_ids: [7] }, accessScope: 'authorized_showrooms', inScope: true },
            { user: { role: 'manager', branch_ids: [7] }, accessScope: 'authorized_showrooms', inScope: true },
            { user: { role: 'floor_manager', branch_ids: [7] }, accessScope: 'authorized_showrooms', inScope: true },
            { user: { role: 'user', emp_code: 'E42', branch_ids: [7], sub: 5 }, accessScope: 'own_and_assigned_customers', inScope: true },
            { user: { role: 'branch_manager', branch_ids: [9] }, inScope: false },
            { user: { role: 'user', emp_code: 'E42', branch_ids: [9], sub: 5 }, inScope: false },
        ]) {
            const calls = [];
            pool.query = async (sql, params = []) => {
                calls.push({ sql, params });
                if (isIdentityQuery(sql)) {
                    /* The synthetic customer lives in showroom 7. An unscoped
                       query (admins) sees it; a scoped one only with 7 bound. */
                    const scoped = params.length > 1;
                    const visible = !scoped || (Array.isArray(params[1]) && params[1].includes(7));
                    return { rows: visible ? [leakyIdentityRow()] : [] };
                }
                const part = summaryParts(sql, params);
                if (part) return part;
                throw new Error(`Unexpected query: ${sql}`);
            };
            const context = await callingContext({ user, uniqueCustomerId: '7/0012' });
            const label = JSON.stringify(user);
            if (!inScope) {
                assert.equal(context, null, label);
                assert.equal(calls.some(({ sql }) => isLifetimeQuery(sql) || isPurchaseSummaryQuery(sql) || isFreshnessQuery(sql)), false,
                    `${label}: no totals, eligible or freshness query out of scope`);
                continue;
            }
            assert.equal(context.access_scope, accessScope, label);
            assert.deepEqual(context.lifetime, expectedLifetime(), label);
            assert.deepEqual(context.purchase_history, expectedPurchaseHistory(), label);
            assert.deepEqual([context.bills_as_of, context.stale, context.stale_reason], [BILLS_REFRESHED_AT, false, null], label);
            const identityCall = calls.find(({ sql }) => isIdentityQuery(sql));
            if (accessScope === 'full_business') assert.deepEqual(identityCall.params, ['7/0012'], label);
            else assert.deepEqual(identityCall.params.slice(0, 2), ['7/0012', [7]], label);
        }
    } finally {
        pool.query = originalQuery;
    }
});

/* â”€â”€â”€ Disposable PostgreSQL â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

/* CLEANUP-R2-G6-FU5: the shared guard, not a hand-written copy of it. It
   checks the loopback host, the anchored database-name pattern and that the
   database is still empty, and it hands back the reason when it refuses so the
   runner still prints why the suite did not run. These tests open their own
   pool (they do not drive the application pool), so the guard's connection is
   closed again once it has vouched for the URL. */
const schemeTestUrl = process.env.SCHEME_CALLING_TEST_URL;
const schemeDisposable = await requireDisposableUrl('SCHEME_CALLING_TEST_URL', /^sunaar_scheme_calling_test_[a-z0-9_]+$/);
await schemeDisposable.close();
const schemeTestSkip = schemeDisposable.skip;

const openSchemeTestDatabase = async () => {
    const { default: pg } = await import('pg');
    return new pg.Pool({ connectionString: schemeTestUrl, max: 6 });
};

const isEmptyDatabase = async (db) => {
    const existing = await db.query("SELECT COUNT(*)::int AS count FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema')");
    return existing.rows[0].count === 0;
};

/** Synthetic schema and rows for both PostgreSQL tests; returns task ids. */
const createSchemeFixture = async (db, { migrate = true } = {}) => {
    await db.query(`
        CREATE SCHEMA core; CREATE SCHEMA crm; CREATE SCHEMA kitty; CREATE SCHEMA payments;
        CREATE TABLE core.branches (id INTEGER PRIMARY KEY, code TEXT NOT NULL, name TEXT);
        CREATE TABLE crm.customers (
            id BIGSERIAL PRIMARY KEY, branch_id INTEGER NOT NULL REFERENCES core.branches(id),
            cust_id TEXT NOT NULL, unique_customer_id TEXT NOT NULL, name TEXT, address TEXT,
            mobile TEXT, email TEXT, gst_no TEXT, marital_status TEXT,
            rso_name TEXT, rso_emp_code INTEGER, last_synced_at TIMESTAMPTZ,
            /* created_date: production has it (crm-schema.sql:48) and crm.v_customers
               exposes it (:247); the calling path reads it for "customer since". */
            created_date DATE
        );
        CREATE VIEW crm.v_customers AS
            SELECT c.id, c.branch_id, b.code AS branch_code, b.name AS branch_name,
                   c.cust_id AS customer_id, c.name AS customer_name, c.unique_customer_id,
                   c.address, c.mobile, c.email, c.gst_no, c.marital_status,
                   c.rso_name, c.rso_emp_code, c.last_synced_at, c.created_date
              FROM crm.customers c LEFT JOIN core.branches b ON b.id = c.branch_id;
        CREATE TABLE crm.scheme_call_tasks (
            id BIGSERIAL PRIMARY KEY,
            cycle_month DATE NOT NULL CHECK (cycle_month = date_trunc('month', cycle_month)::date),
            scheme_account_key TEXT NOT NULL,
            branch_id INTEGER NOT NULL REFERENCES core.branches(id) ON DELETE RESTRICT,
            customer_id TEXT NOT NULL, customer_name TEXT, mobile_number TEXT,
            scheme_group_id TEXT NOT NULL, scheme_account_no TEXT NOT NULL, scheme_type TEXT,
            scheme_amount NUMERIC(18,2), enrollment_date DATE, maturity_date DATE,
            rso_name TEXT, rso_emp_code INTEGER, installment_amount NUMERIC(18,2),
            total_installments INTEGER, paid_installments INTEGER, maturity_amount NUMERIC(18,2),
            last_payment_date DATE, draw_no INTEGER, draw_date DATE,
            pending_installments INTEGER CHECK (pending_installments >= 0),
            source_active BOOLEAN NOT NULL DEFAULT TRUE, source_synced_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (cycle_month, scheme_account_key)
        );
        CREATE TABLE crm.scheme_call_events (
            id BIGSERIAL PRIMARY KEY,
            task_id BIGINT NOT NULL REFERENCES crm.scheme_call_tasks(id) ON DELETE RESTRICT,
            call_status TEXT NOT NULL
                CHECK (call_status IN ('pending','payment_promised','paid_resolved','follow_up','no_answer','busy','wrong_number','refused')),
            remark TEXT, follow_up_date DATE,
            actor_id INTEGER, actor_name TEXT, actor_role TEXT, actor_emp_code INTEGER,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX idx_crm_scheme_events_latest ON crm.scheme_call_events (task_id, created_at DESC, id DESC);
        CREATE TABLE kitty.scheme_customer_accounts (
            source_record_key TEXT PRIMARY KEY,
            _branch_id INTEGER REFERENCES core.branches(id) ON DELETE RESTRICT,
            branch_code TEXT NOT NULL, customer_id TEXT NOT NULL, customer_name TEXT, mobile_number TEXT,
            scheme_group_id TEXT NOT NULL, scheme_account_no TEXT NOT NULL, scheme_type TEXT,
            scheme_amount NUMERIC(18,2), enrollment_date DATE, maturity_date DATE, account_close_date DATE,
            maturity_type TEXT, rso_name TEXT, rso_emp_code INTEGER, installment_amount NUMERIC(18,2),
            total_installments INTEGER, paid_installments INTEGER, maturity_amount NUMERIC(18,2),
            draw_no INTEGER, draw_date DATE, draw_status TEXT, group_status TEXT, last_payment_date DATE,
            pending_installments INTEGER CHECK (pending_installments >= 0),
            is_actionable BOOLEAN NOT NULL DEFAULT FALSE, seen_now BOOLEAN NOT NULL DEFAULT TRUE,
            last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        /* W2-04 view contract (payments-views.sql): customer_identity_count and
           linked_unique_customer_id follow the existing columns. CRM readers
           link a bill only through linked_unique_customer_id, which is set when
           the bill's documents carry exactly one customer key. */
        CREATE TABLE payments.bill_facts (
            unique_bill_id TEXT PRIMARY KEY, unique_customer_id TEXT, _branch_id INTEGER,
            bill_first_date DATE, gross_invoice_amt NUMERIC(18,2), sales_return_value NUMERIC(18,2),
            has_return BOOLEAN NOT NULL DEFAULT FALSE, total_paid NUMERIC(18,2), net_cash NUMERIC(18,2),
            customer_identity_count INTEGER NOT NULL, linked_unique_customer_id TEXT
        );
        CREATE VIEW payments.v_bill_net AS SELECT * FROM payments.bill_facts;

        INSERT INTO core.branches VALUES (7, 'CHK', 'Synthetic showroom'), (9, 'MMK', 'Other synthetic showroom');
        INSERT INTO crm.customers (branch_id, cust_id, unique_customer_id, name, address, mobile, email, gst_no, marital_status, rso_name, rso_emp_code, last_synced_at) VALUES
            (7, '0012', '7/0012', 'Synthetic scheme customer', 'Synthetic street 1', '9000000001', 'synthetic@example.invalid', 'GSTSYNTHETIC1', 'married', 'CRM RSO', 77, NOW()),
            (9, '0012', '9/0012', 'Synthetic other-showroom customer', 'Synthetic street 2', '9000000002', 'other@example.invalid', 'GSTSYNTHETIC2', 'single', 'CRM RSO', 42, NOW()),
            (7, '0055', '7/0055', 'Synthetic own customer', NULL, NULL, NULL, NULL, NULL, 'Scheme RSO', 42, NOW()),
            (7, '0066', '7/0066', 'Synthetic unrelated customer', NULL, NULL, NULL, NULL, NULL, 'CRM RSO', 77, NOW());
        /* Creation dates, oldest first, so "customer since" reads a real date. The
           two 0012 records are the SAME person at two showrooms: the older leads. */
        UPDATE crm.customers SET created_date = DATE '2021-06-14' WHERE unique_customer_id = '7/0012';
        UPDATE crm.customers SET created_date = DATE '2023-02-09' WHERE unique_customer_id = '9/0012';
        UPDATE crm.customers SET created_date = DATE '2022-08-30' WHERE unique_customer_id = '7/0055';
        UPDATE crm.customers SET created_date = DATE '2025-01-17' WHERE unique_customer_id = '7/0066';
        INSERT INTO kitty.scheme_customer_accounts (source_record_key, _branch_id, branch_code, customer_id, scheme_group_id, scheme_account_no, is_actionable)
            VALUES ('7/0012/G1/A1', 7, 'CHK', '0012', 'G1', 'A1', TRUE);
        INSERT INTO payments.bill_facts VALUES
            ('2026/7/000001', '7/0012', 7, '2026-01-02', 100, 0, FALSE, 100, 100, 1, '7/0012'),
            ('2026/7/000002', '7/0012', 7, '2026-08-09', 50, 25, TRUE, 50, 50, 1, '7/0012'),
            ('2026/9/000003', '9/0012', 9, '2026-03-03', 999, 0, FALSE, 999, 999, 1, '9/0012'),
            /* Two customer IDs on one bill: the MAX() column still names 7/0012,
               but the bill links to nobody and must stay out of the totals. */
            ('2026/7/000004', '7/0012', 7, '2026-08-20', 777, 0, FALSE, 777, 777, 2, NULL);`);
    const { rows: tasks } = await db.query(`
        INSERT INTO crm.scheme_call_tasks
            (cycle_month, scheme_account_key, branch_id, customer_id, customer_name, scheme_group_id, scheme_account_no, rso_name, rso_emp_code, pending_installments)
        VALUES ($1::date, '7/0012/G1/A1', 7, '0012', 'Synthetic scheme customer', 'G1', 'A1', 'Scheme RSO', 42, 1),
               ($1::date, '9/0012/G2/A2', 9, '0012', 'Synthetic other-showroom customer', 'G2', 'A2', 'Scheme RSO', 42, 1)
        RETURNING id, branch_id`, [`${currentCycleMonth()}-01`]);
    /* The migrations migrate.js applies after crm-schema.sql: request keys
       (W2-08), then the workflow migration with the call status split
       (W11-02), which also needs hr.employees. `migrate: false` leaves them to
       the test, to prove a backfill over rows stored before them. */
    if (migrate) await applySchemeMigrations(db);
    return {
        homeTaskId: Number(tasks.find((row) => row.branch_id === 7).id),
        awayTaskId: Number(tasks.find((row) => row.branch_id === 9).id),
    };
};

const applySchemeMigrations = async (db) => {
    await db.query('CREATE SCHEMA IF NOT EXISTS hr; CREATE TABLE IF NOT EXISTS hr.employees (id INTEGER PRIMARY KEY);');
    await db.query(fs.readFileSync(MIGRATION_PATH, 'utf8'));
    await db.query(fs.readFileSync(WORKFLOW_MIGRATION_PATH, 'utf8'));
};

const dropSchemeFixture = (db) => db.query('DROP SCHEMA IF EXISTS payments, kitty, crm, core, hr CASCADE');

test('disposable PostgreSQL: scheme detail sends only scoped identity and linked-bill totals from real rows', {
    skip: schemeTestSkip,
    timeout: 30000,
}, async (t) => {
    const db = await openSchemeTestDatabase();
    const originalQuery = pool.query;
    const statements = [];
    let owned = false;
    try {
        if (!(await isEmptyDatabase(db))) { t.skip('Requested test database is not empty; no changes made.'); return; }
        owned = true;
        const { homeTaskId, awayTaskId } = await createSchemeFixture(db);

        pool.query = (sql, params) => { statements.push(sql); return db.query(sql, params); };
        /* W2-04 keeps linked-bill money NUMERIC(18,2), so pg returns strings.
           This fixture has no sales source or payments.system_flags, so the
           eligible summary fails (null figures, status failed, never zero)
           and the bill figures read as stale 'unavailable' (U275). */
        const expected = (accessScope) => ({
            identity: { customer_name: 'Synthetic scheme customer', customer_id: '0012', branch_code: 'CHK', rso_name: 'CRM RSO' },
            lifetime: { ...expectedLifetime(), lifetime_gross: '150.00', lifetime_return: '25.00', lifetime_net: '125.00' },
            lifetime_status: 'ok',
            /* No link storage in this fixture: source links only (U202). */
            link_basis: 'source_links_only',
            history_basis: 'all_available_linked_records',
            access_scope: accessScope,
            /* OB-30 (OWNER_DECISIONS batch 13): the Calling workspace meta line
               carries "Customer since" - the date that showroom's customer ID was
               created, and with linked IDs the OLDEST date leads (batch 10). This
               fixture now seeds crm.customers.created_date (production has the
               column: crm-schema.sql:48, exposed by crm.v_customers at :247), so
               the field reads a real date instead of the query failing. 7/0012 and
               9/0012 carry DIFFERENT mobiles, so they are not one person: the
               rollup is this single record and nothing sits outside the scope. */
            customer_since: {
                basis: 'oldest_showroom_customer_id_creation_date_across_linked_ids',
                branch_code: 'CHK',
                branch_name: 'Synthetic showroom',
                date: '2021-06-14',
                unique_customer_id: '7/0012',
            },
            customer_since_status: 'ok',
            rollup: { basis: 'linked_showroom_customer_ids_in_viewer_scope', records: 1, records_outside_scope: 0 },
            purchase_history: failedPurchaseHistory(),
            bills_as_of: null,
            stale: true,
            stale_reason: 'unavailable',
        });

        for (const [user, accessScope] of [
            [{ role: 'user', emp_code: 'E42', branch_ids: [7], sub: 5 }, 'own_and_assigned_customers'],
            [{ role: 'branch_manager', branch_ids: [7] }, 'authorized_showrooms'],
            [{ role: 'super_admin' }, 'full_business'],
        ]) {
            statements.length = 0;
            const result = await detail({ user, taskId: homeTaskId });
            assert.deepEqual(result.customer_profile, expected(accessScope));
            assert.equal(result.accounts.length, 1);
            assert.equal(result.task.latest_event_id, null);
            const body = JSON.stringify(result);
            for (const forbidden of ['"bills"', 'category_mix', 'address', 'gst_no', 'email', 'marital_status', 'Synthetic street', 'GSTSYNTHETIC', 'example.invalid', 'married', '9000000001']) {
                assert.equal(body.includes(forbidden), false, `scheme detail must not contain ${forbidden}`);
            }
            assert.equal(statements.some((sql) => isCategoryMixQuery(sql)), false);
            assert.equal(statements.some((sql) => /FROM payments\.v_bill_net b[\s\S]*ORDER BY/i.test(sql)), false);
            const identityIndex = statements.findIndex((sql) => isIdentityQuery(sql));
            const lifetimeIndex = statements.findIndex((sql) => isLifetimeQuery(sql));
            assert.ok(identityIndex >= 0 && lifetimeIndex > identityIndex);
        }

        /* The RSO owns a historical scheme in a showroom outside their access:
           the scheme detail still opens, the customer context does not. */
        statements.length = 0;
        const away = await detail({ user: { role: 'user', emp_code: 'E42', branch_ids: [7], sub: 5 }, taskId: awayTaskId });
        assert.equal(away.customer_profile, null);
        assert.equal(statements.filter((sql) => isIdentityQuery(sql)).length, 1);
        assert.equal(statements.some((sql) => isLifetimeQuery(sql)), false);
        assert.equal(JSON.stringify(away).includes('999'), false);

        await assert.rejects(detail({ user: { role: 'user', emp_code: '09', branch_ids: [7], sub: 6 }, taskId: homeTaskId }), (error) => error.status === 404);
        await assert.rejects(detail({ user: { role: 'branch_manager', branch_ids: [9] }, taskId: homeTaskId }), (error) => error.status === 404);

        const rso42 = { role: 'user', emp_code: 'E42', branch_ids: [7], sub: 5 };
        assert.equal((await callingContext({ user: rso42, uniqueCustomerId: '7/0055' })).identity.customer_name, 'Synthetic own customer');
        assert.equal(await callingContext({ user: rso42, uniqueCustomerId: '7/0066' }), null);
        assert.equal(await callingContext({ user: { role: 'user', emp_code: 'ABC', branch_ids: [7] }, uniqueCustomerId: '7/0055' }), null);
    } finally {
        pool.query = originalQuery;
        if (owned) await dropSchemeFixture(db).catch(() => {});
        await db.end();
    }
});

test('disposable PostgreSQL: call appends replay by request key, refuse stale writers and past follow-up dates', {
    skip: schemeTestSkip,
    timeout: 60000,
}, async (t) => {
    const db = await openSchemeTestDatabase();
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    let owned = false;
    try {
        if (!(await isEmptyDatabase(db))) { t.skip('Requested test database is not empty; no changes made.'); return; }
        owned = true;
        const { homeTaskId } = await createSchemeFixture(db);

        /* The fixture applied the real migrations in migrate.js order
           (applySchemeMigrations); running the request-key migration twice
           more is a no-op. */
        const migration = fs.readFileSync(MIGRATION_PATH, 'utf8');
        await db.query(migration);
        await db.query(migration);
        const { rows: columns } = await db.query(`
            SELECT column_name FROM information_schema.columns
             WHERE table_schema='crm' AND table_name='scheme_call_events'
               AND column_name IN ('request_key','request_fingerprint') ORDER BY column_name`);
        assert.deepEqual(columns.map((row) => row.column_name), ['request_fingerprint', 'request_key']);
        const { rows: indexes } = await db.query(`
            SELECT indexdef FROM pg_indexes
             WHERE schemaname='crm' AND indexname='uq_crm_scheme_events_request_key'`);
        assert.equal(indexes.length, 1);
        assert.match(indexes[0].indexdef, /UNIQUE INDEX[\s\S]*WHERE \(request_key IS NOT NULL\)/);

        pool.query = (sql, params) => db.query(sql, params);
        pool.connect = () => db.connect();
        const rso = { role: 'user', emp_code: 'E42', branch_ids: [7], sub: 5, name: 'Synthetic RSO', account_type: 'employee' };
        const manager = { role: 'branch_manager', branch_ids: [7], id: 31, name: 'Synthetic Manager', account_type: 'employee' };
        const pgKey = (n) => `w2-08-pg-request-${String(n).padStart(4, '0')}`;
        const countEvents = async (where = 'TRUE', params = []) => (
            await db.query(`SELECT COUNT(*)::int AS count FROM crm.scheme_call_events WHERE ${where}`, params)
        ).rows[0].count;

        await assert.rejects(
            appendCall({ user: rso, taskId: homeTaskId, status: 'follow_up', followUpDate: businessDay(-1), requestKey: pgKey(1), expectedLatestEventId: null }),
            (error) => error.status === 400 && error.field === 'followUpDate',
        );
        assert.equal(await countEvents(), 0);

        const payload = {
            user: rso, taskId: homeTaskId, status: 'follow_up', followUpDate: businessDay(0),
            remark: 'Synthetic callback', requestKey: pgKey(2), expectedLatestEventId: null,
        };
        const first = await appendCall(payload);
        assert.equal(first.replayed, false);
        assert.equal(typeof first.event.event_id, 'number');
        assert.equal(first.event.follow_up_date, businessDay(0));
        const replays = await Promise.all([appendCall(payload), appendCall(payload)]);
        assert.deepEqual(replays.map((result) => result.replayed), [true, true]);
        assert.ok(replays.every((result) => result.event.event_id === first.event.event_id));
        assert.equal(await countEvents('request_key=$1', [pgKey(2)]), 1);
        assert.equal(await countEvents(), 1);

        const view = await detail({ user: rso, taskId: homeTaskId });
        assert.equal(view.task.latest_event_id, first.event.event_id);
        assert.equal(view.task.call_status, 'follow_up');

        await assert.rejects(
            appendCall({ ...payload, remark: 'Different synthetic note' }),
            (error) => error.status === 409 && error.errorCode === 'request_key_reused',
        );
        await assert.rejects(
            appendCall({ user: manager, taskId: homeTaskId, status: 'busy', requestKey: pgKey(3), expectedLatestEventId: null }),
            (error) => error.status === 409 && error.errorCode === 'stale_call_state' && error.latestEvent.event_id === first.event.event_id,
        );
        assert.equal(await countEvents(), 1);

        const race = await Promise.allSettled([
            appendCall({ user: rso, taskId: homeTaskId, status: 'payment_promised', remark: 'Agent A', requestKey: pgKey(4), expectedLatestEventId: first.event.event_id }),
            appendCall({ user: manager, taskId: homeTaskId, status: 'refused', remark: 'Agent B', requestKey: pgKey(5), expectedLatestEventId: first.event.event_id }),
        ]);
        const winners = race.filter((result) => result.status === 'fulfilled');
        const losers = race.filter((result) => result.status === 'rejected');
        assert.equal(winners.length, 1, JSON.stringify(race.map((result) => result.reason?.message || result.status)));
        assert.equal(losers.length, 1);
        assert.equal(losers[0].reason.status, 409);
        assert.equal(losers[0].reason.errorCode, 'stale_call_state');
        assert.equal(losers[0].reason.latestEvent.event_id, winners[0].value.event.event_id);
        assert.equal(await countEvents(), 2);
        const latest = await detail({ user: manager, taskId: homeTaskId });
        assert.equal(latest.task.latest_event_id, winners[0].value.event.event_id);

        /* Database-level guards behind the service. */
        await assert.rejects(
            db.query(`INSERT INTO crm.scheme_call_events (task_id, call_status, request_key, request_fingerprint) VALUES ($1,'busy','short','x')`, [homeTaskId]),
            (error) => error.code === '23514',
        );
        await assert.rejects(
            db.query(`INSERT INTO crm.scheme_call_events (task_id, call_status, request_key, request_fingerprint) VALUES ($1,'busy',$2,NULL)`, [homeTaskId, pgKey(6)]),
            (error) => error.code === '23514',
        );
        await assert.rejects(
            db.query(`INSERT INTO crm.scheme_call_events (task_id, call_status, request_key, request_fingerprint) VALUES ($1,'busy',$2,'x')`, [homeTaskId, pgKey(2)]),
            (error) => error.code === '23505',
        );
        await db.query(`INSERT INTO crm.scheme_call_events (task_id, call_status) VALUES ($1,'busy'), ($1,'busy')`, [homeTaskId]);
        assert.equal(await countEvents('request_key IS NULL'), 2);
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
        if (owned) await dropSchemeFixture(db).catch(() => {});
        await db.end();
    }
});

/* â•â•â• W11-02: call result and customer outcome (owner decision OQ-15) â•â•â• */

test('the call status splits into a call result and a customer outcome; one code per pair; impossible pairs are 400 on their field', () => {
    assert.deepEqual([...CALL_RESULTS], ['connected', 'no_answer', 'busy', 'switched_off', 'wrong_number']);
    assert.deepEqual([...CUSTOMER_OUTCOMES], ['payment_promised', 'follow_up', 'paid_resolved', 'refused', 'do_not_contact']);
    assert.deepEqual([...STATUS_INPUTS].sort(), [...CALL_STATUSES, 'do_not_contact', 'switched_off'].sort(),
        'every register status stays a valid input, plus the two new codes');
    for (const [input, expected] of [
        [{ status: 'pending' }, [null, null, 'pending']],
        [{ status: 'paid_resolved' }, [null, 'paid_resolved', 'paid_resolved']],
        [{ status: 'payment_promised' }, ['connected', 'payment_promised', 'payment_promised']],
        [{ status: 'follow_up' }, ['connected', 'follow_up', 'follow_up']],
        [{ status: 'refused' }, ['connected', 'refused', 'refused']],
        [{ status: 'no_answer' }, ['no_answer', null, 'no_answer']],
        [{ status: 'busy' }, ['busy', null, 'busy']],
        [{ status: 'wrong_number' }, ['wrong_number', null, 'wrong_number']],
        [{ status: 'switched_off' }, ['switched_off', null, 'no_answer']],
        [{ status: 'do_not_contact' }, ['connected', 'do_not_contact', 'refused']],
        [{ callResult: 'connected', customerOutcome: 'paid_resolved' }, ['connected', 'paid_resolved', 'paid_resolved']],
        [{ status: 'paid_resolved', callResult: 'connected', customerOutcome: 'paid_resolved' }, ['connected', 'paid_resolved', 'paid_resolved']],
        [{ status: 'switched_off', callResult: 'switched_off', customerOutcome: null }, ['switched_off', null, 'no_answer']],
        [{ callResult: null, customerOutcome: null }, [null, null, 'pending']],
    ]) {
        const split = parseCallSplit(input);
        assert.deepEqual([split.callResult, split.customerOutcome, split.registerStatus], expected, JSON.stringify(input));
    }
    for (const [input, field] of [
        [{}, 'status'],
        [{ status: 'teleported' }, 'status'],
        [{ callResult: 'connected' }, 'customerOutcome'],
        [{ callResult: 'busy', customerOutcome: 'refused' }, 'customerOutcome'],
        [{ customerOutcome: 'payment_promised' }, 'callResult'],
        [{ callResult: 'ringing' }, 'callResult'],
        [{ callResult: 'connected', customerOutcome: 'maybe' }, 'customerOutcome'],
        [{ status: 'busy', callResult: 'no_answer' }, 'status'],
    ]) {
        assert.throws(() => parseCallSplit(input), (error) => error.status === 400 && error.field === field, JSON.stringify(input));
    }
    assert.equal(registerStatusOf('switched_off', null), 'no_answer', 'a switched-off phone reads as not answered in every older report');
});

test('a switched-off call and a Do-not-contact answer are stored with the split; the answer needs a reason and marks the customer in the same transaction', async () => {
    const customer = { id: '50', branch_id: 7, contact_restriction: 'unknown', contact_restriction_reason: null, contact_restriction_source: null,
        contact_restriction_updated_at: null, contact_restriction_updated_by_name: null };
    /* A PostgreSQL test above may have seen a database without the contact
       columns; this store has them. */
    resetContactColumnCache();
    await withCallStore({ customer }, async (store) => {
        const off = await appendCall({ user: rsoOne, taskId: 99, status: 'switched_off', requestKey: requestKey(40), expectedLatestEventId: null });
        const insert = store.statements.find(({ sql }) => /INSERT INTO crm\.scheme_call_events/.test(sql));
        assert.deepEqual([insert.params[1], insert.params[10], insert.params[11]], ['no_answer', 'switched_off', null]);
        assert.deepEqual([off.task.call_status, off.task.call_result, off.task.customer_outcome], ['no_answer', 'switched_off', null]);

        await assert.rejects(appendCall({ user: rsoOne, taskId: 99, status: 'do_not_contact', requestKey: requestKey(41), expectedLatestEventId: off.event.event_id }),
            (error) => error.status === 400 && error.field === 'remark', 'the reason is required before anything is written');
        assert.equal(store.inserts, 1);

        const optOut = await appendCall({ user: rsoOne, taskId: 99, callResult: 'connected', customerOutcome: 'do_not_contact', status: 'do_not_contact',
            remark: 'Please stop calling me', requestKey: requestKey(42), expectedLatestEventId: off.event.event_id });
        assert.deepEqual([optOut.event.call_status, optOut.event.call_result, optOut.event.customer_outcome], ['refused', 'connected', 'do_not_contact']);
        assert.equal(optOut.contact_restriction_changed, true);
        assert.deepEqual(store.customerUpdates.map((params) => [params[0], params[1], params[2], params[3]]),
            [['50', 'do_not_contact', 'Please stop calling me', 'call_disposition']]);
        const order = store.statements.map(({ sql }) => (/INSERT INTO crm\.scheme_call_events/.test(sql) ? 'insert'
            : /UPDATE crm\.customers/.test(sql) ? 'restrict' : sql === 'COMMIT' ? 'COMMIT' : null)).filter(Boolean);
        assert.deepEqual(order.slice(-3), ['insert', 'restrict', 'COMMIT'], 'the call and the restriction commit together');

        /* Now restricted: a call result is refused, a counter payment still saves. */
        await assert.rejects(appendCall({ user: rsoOne, taskId: 99, status: 'busy', requestKey: requestKey(43), expectedLatestEventId: optOut.event.event_id }),
            (error) => error.status === 409 && error.errorCode === 'contact_restricted');
        await assert.rejects(appendCall({ user: rsoOne, taskId: 99, callResult: 'connected', customerOutcome: 'paid_resolved', requestKey: requestKey(44),
            expectedLatestEventId: optOut.event.event_id }), (error) => error.status === 409 && error.errorCode === 'contact_restricted',
        'a connected call is a call, whatever the outcome');
        const paid = await appendCall({ user: rsoOne, taskId: 99, status: 'paid_resolved', remark: 'Paid at the counter', requestKey: requestKey(45),
            expectedLatestEventId: optOut.event.event_id });
        assert.deepEqual([paid.event.call_result, paid.event.customer_outcome], [null, 'paid_resolved']);
    });
    /* A scheme customer the CRM has not ingested cannot be marked. */
    await withCallStore({}, async (store) => {
        await assert.rejects(appendCall({ user: rsoOne, taskId: 99, status: 'do_not_contact', remark: 'Stop', requestKey: requestKey(46), expectedLatestEventId: null }),
            (error) => error.status === 409 && error.errorCode === 'contact_customer_missing');
        assert.equal(store.inserts, 0);
    });
});

/* Moved here from customerWorkflow.test.js (W5-01 note 4): the callback
   counts are KPIs of this register. */
test('scheme calling callback filter: due today and overdue predicates, KPI counts, current month only, promises carried from last month', async () => {
    const ROSTER_ROWS = [{ id: 7, code: 'TEST', name: 'Synthetic showroom', city: 'Synthetic', active_since: '2026-01-01' }];
    const manager = { role: 'branch_manager', account_type: 'employee', sub: 20, branch_ids: [7], full_name: 'Synthetic manager' };
    const originalQuery = pool.query;
    const calls = [];
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (/FROM core\.v_active_branches/.test(sql)) return { rows: ROSTER_ROWS };
        if (/COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 4, callbacks_due_today: 2, callbacks_overdue: 3 }] };
        if (/SELECT\s+t\.id AS task_id/.test(sql)) return { rows: [{ task_id: 5, branch_id: 7, carried_follow_up_date: '2026-09-02', carried_from_cycle: '2026-08' }] };
        if (/scheme_calling_sync_log/.test(sql)) return { rows: [] };
        if (/scheme_calling_branch_sync/.test(sql)) return { rows: [{ branch_id: 7 }] };
        if (/SELECT DISTINCT t\.branch_id/.test(sql)) return { rows: [{ branch_id: 7 }] };
        if (/MAX\(t\.rso_name\) AS rso_name/.test(sql) || /SELECT DISTINCT to_char\(t\.cycle_month/.test(sql)) return { rows: [] };
        throw new Error(`Unexpected query: ${sql}`);
    };
    try {
        const result = await list({ user: manager, cycleMonth: currentCycleMonth(), callbackStatus: 'overdue' });
        const summary = calls.find(({ sql }) => /COUNT\(\*\)::int AS total/.test(sql));
        const data = calls.find(({ sql }) => /SELECT\s+t\.id AS task_id/.test(sql));
        for (const { sql } of [summary, data]) {
            assert.match(sql, /COALESCE\(ev\.call_status, CASE WHEN \(lv\.call_status IN \('follow_up','payment_promised'\) AND lv\.follow_up_date >= \$1::date\) THEN lv\.call_status END\) IN \('follow_up','payment_promised'\)/);
            assert.match(sql, /THEN lv\.follow_up_date END\) < \$2::date/);
            assert.match(sql, /LEFT JOIN LATERAL \([\s\S]+WHERE ev\.id IS NULL[\s\S]+pt\.cycle_month = \(\$1::date - INTERVAL '1 month'\)::date[\s\S]+pt\.scheme_account_key = t\.scheme_account_key/);
        }
        assert.match(summary.sql, /FILTER \(WHERE COALESCE\(ev\.call_status[\s\S]+THEN lv\.follow_up_date END\) = \$2::date\)::int AS callbacks_due_today/);
        assert.match(data.sql, /THEN lv\.cycle_month END AS carried_from_cycle/);
        assert.deepEqual(summary.params.slice(2), [[7]], 'the callback filter binds no new parameter');
        assert.deepEqual(result.callbacks, { callbacks_due_today: 2, callbacks_overdue: 3 });
        assert.deepEqual([result.kpis.callbacks_due_today, result.kpis.callbacks_overdue], [2, 3]);
        assert.equal(result.rows[0].carried_follow_up_date, '2026-09-02');

        calls.length = 0;
        const due = await list({ user: manager, cycleMonth: currentCycleMonth(), callbackStatus: 'due_today' });
        assert.match(calls.find(({ sql }) => /SELECT\s+t\.id AS task_id/.test(sql)).sql, /THEN lv\.follow_up_date END\) = \$2::date/);
        assert.ok(due.callbacks);

        calls.length = 0;
        await assert.rejects(list({ user: manager, cycleMonth: '2020-01', callbackStatus: 'overdue' }), (error) => error.status === 400 && error.field === 'callbackStatus');
        await assert.rejects(list({ user: manager, cycleMonth: currentCycleMonth(), callbackStatus: 'someday' }), { status: 400 });
        assert.equal(calls.length, 0, 'refused before any query');
        const past = await list({ user: manager, cycleMonth: '2020-01' });
        assert.equal(past.callbacks, null, 'a read-only register has no callbacks to work: null, not zero');
        assert.deepEqual([past.kpis.callbacks_due_today, past.kpis.callbacks_overdue], [null, null]);
        const pastData = calls.find(({ sql }) => /SELECT\s+t\.id AS task_id/.test(sql));
        assert.doesNotMatch(pastData.sql, /LATERAL/, 'a past register reads no carried promise');
        assert.match(pastData.sql, /NULL::text AS carried_follow_up_date/);

        calls.length = 0;
        const options = await filterOptions({ user: manager, cycleMonth: currentCycleMonth() });
        assert.deepEqual(options.callResults, [...CALL_RESULTS]);
        assert.deepEqual(options.customerOutcomes, [...CUSTOMER_OUTCOMES]);
    } finally {
        pool.query = originalQuery;
    }
    const arm = schemeCallbackQueueArm({ user: { role: 'user', emp_code: 'E42' }, view: 'overdue', dayRef: '$1', cycleRef: '$2', startIndex: 3 });
    assert.deepEqual(arm.params, [42]);
    assert.match(arm.sql, /AND t\.rso_emp_code=\$3/);
    assert.match(arm.sql, /LEFT JOIN \(SELECT DISTINCT ON \(e\.task_id\) e\.task_id, e\.id,/);
    assert.match(arm.sql, /'promised in the ' \|\| lv\.cycle_month \|\| ' register'/);
    assert.throws(() => schemeCallbackQueueArm({ user: { role: 'admin' }, view: 'later', dayRef: '$1', cycleRef: '$2', startIndex: 3 }));
});

/* U273: the register route serves the callback filter and the call route
   accepts the split pair, so the controller must forward both. */
test('controller: a call sent as the split pair alone is stored with it, and a replay of the same call matches', async () => {
    resetContactColumnCache();
    await withCallStore({}, async (store) => {
        const body = { callResult: 'switched_off', customerOutcome: null, requestKey: requestKey(60), expectedLatestEventId: null };
        const created = responseRecorder();
        await appendCallController({ user: rsoOne, params: { taskId: '99' }, body }, created.res);
        assert.equal(created.state.status, 201, JSON.stringify(created.state.body));
        const insert = store.statements.find(({ sql }) => /INSERT INTO crm\.scheme_call_events/.test(sql));
        assert.deepEqual([insert.params[1], insert.params[10], insert.params[11]], ['no_answer', 'switched_off', null],
            'call_status is derived from the pair; the pair is stored as sent');
        assert.deepEqual([store.events[0].call_status, store.events[0].call_result, store.events[0].customer_outcome], ['no_answer', 'switched_off', null]);
        assert.deepEqual([created.state.body.task.call_status, created.state.body.task.call_result], ['no_answer', 'switched_off']);

        /* The fingerprint uses the parsed split: the pair again, or the same
           call as its one status code, replays the stored event. */
        const again = responseRecorder();
        await appendCallController({ user: rsoOne, params: { taskId: '99' }, body }, again.res);
        const asStatus = responseRecorder();
        await appendCallController({ user: rsoOne, params: { taskId: '99' },
            body: { status: 'switched_off', requestKey: requestKey(60), expectedLatestEventId: null } }, asStatus.res);
        assert.deepEqual([again.state.status, asStatus.state.status], [200, 200]);
        assert.deepEqual([again.state.body.replayed, asStatus.state.body.replayed], [true, true]);
        assert.equal(store.inserts, 1);
    });
});

test('controller: a status that disagrees with the split pair, or an impossible pair, is 400 on its field before the database', async () => {
    await withoutDatabase(async (touched) => {
        for (const [body, field, detail] of [
            [{ status: 'busy', callResult: 'switched_off', customerOutcome: null }, 'status', 'The status does not match the call result and customer outcome.'],
            [{ status: 'refused', callResult: 'connected', customerOutcome: 'payment_promised' }, 'status', 'The status does not match the call result and customer outcome.'],
            [{ callResult: 'connected', customerOutcome: null }, 'customerOutcome', 'Choose what the customer decided on the connected call.'],
            [{ callResult: 'no_answer', customerOutcome: 'refused' }, 'customerOutcome', 'A call that did not reach the customer has no customer outcome.'],
            [{ callResult: 'shouted', customerOutcome: null }, 'callResult', 'Choose a supported call result.'],
        ]) {
            const { state, res } = responseRecorder();
            await appendCallController({ user: rsoOne, params: { taskId: '99' },
                body: { ...body, requestKey: requestKey(61), expectedLatestEventId: null } }, res);
            assert.equal(state.status, 400, JSON.stringify(body));
            assert.deepEqual(state.body, { message: 'Scheme calling request failed.', detail, field }, JSON.stringify(body));
        }
        assert.equal(touched.count, 0);
    });
});

test('controller: the register list forwards callbackStatus to the service', async () => {
    const manager = { role: 'branch_manager', account_type: 'employee', sub: 20, branch_ids: [7], full_name: 'Synthetic manager' };
    const originalQuery = pool.query;
    const calls = [];
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (/FROM core\.v_active_branches/.test(sql)) return { rows: [{ id: 7, code: 'TEST', name: 'Synthetic showroom', city: 'Synthetic', active_since: '2026-01-01' }] };
        if (/COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 1, callbacks_due_today: 0, callbacks_overdue: 1 }] };
        if (/SELECT\s+t\.id AS task_id/.test(sql)) return { rows: [{ task_id: 5, branch_id: 7 }] };
        if (/scheme_calling_sync_log/.test(sql)) return { rows: [] };
        if (/scheme_calling_branch_sync/.test(sql)) return { rows: [{ branch_id: 7 }] };
        throw new Error(`Unexpected query: ${sql}`);
    };
    const dataSql = () => calls.find(({ sql }) => /SELECT\s+t\.id AS task_id/.test(sql))?.sql || '';
    const overdue = callbackPredicate('overdue', 'ev', '$2', '$1');
    try {
        const filtered = responseRecorder();
        await listController({ user: manager, query: { callbackStatus: 'overdue', cycleMonth: currentCycleMonth() } }, filtered.res);
        assert.equal(filtered.state.status, 200, JSON.stringify(filtered.state.body));
        assert.ok(dataSql().includes(overdue), 'the overdue callback predicate narrows the register rows');
        assert.deepEqual(filtered.state.body.callbacks, { callbacks_due_today: 0, callbacks_overdue: 1 });

        calls.length = 0;
        const unfiltered = responseRecorder();
        await listController({ user: manager, query: { cycleMonth: currentCycleMonth() } }, unfiltered.res);
        assert.equal(unfiltered.state.status, 200);
        assert.equal(dataSql().includes(overdue), false, 'no callback filter unless the URL asks for one');

        /* A forwarded value is validated, never silently dropped. */
        calls.length = 0;
        const invalid = responseRecorder();
        await listController({ user: manager, query: { callbackStatus: 'someday', cycleMonth: currentCycleMonth() } }, invalid.res);
        assert.equal(invalid.state.status, 400);
        assert.deepEqual(invalid.state.body, { message: 'Scheme calling request failed.', detail: 'Invalid callbackStatus.', field: 'callbackStatus' });
        assert.equal(calls.length, 0, 'refused before any query');
    } finally {
        pool.query = originalQuery;
    }
});

test('disposable PostgreSQL: the migration splits every stored status once, keeps call_status, and new calls, answers and carried callbacks follow the split', {
    skip: schemeTestSkip,
    timeout: 60000,
}, async (t) => {
    const db = await openSchemeTestDatabase();
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    let owned = false;
    try {
        if (!(await isEmptyDatabase(db))) { t.skip('Requested test database is not empty; no changes made.'); return; }
        owned = true;
        const { homeTaskId } = await createSchemeFixture(db, { migrate: false });
        /* The restriction columns let a 'do not contact' answer be recorded;
           list() reads the roster view and the scheme sync log. */
        await db.query(`CREATE VIEW core.v_active_branches AS
                SELECT b.id, b.code, b.name, NULL::text AS city, TRUE AS is_active, DATE '2020-01-01' AS active_since, TRUE AS sells FROM core.branches b;
            CREATE TABLE kitty.scheme_calling_sync_log (status TEXT, started_at TIMESTAMPTZ, finished_at TIMESTAMPTZ, raw_rows INTEGER,
                normalized_rows INTEGER, actionable_rows INTEGER, missing_branch_ids INTEGER[], error TEXT);
            CREATE TABLE kitty.scheme_calling_branch_sync (branch_id INTEGER, coverage_state TEXT);
            ALTER TABLE crm.customers ADD COLUMN contact_restriction TEXT NOT NULL DEFAULT 'unknown',
                ADD COLUMN contact_restriction_reason TEXT, ADD COLUMN contact_restriction_source TEXT,
                ADD COLUMN contact_restriction_updated_at TIMESTAMPTZ, ADD COLUMN contact_restriction_updated_by_type TEXT,
                ADD COLUMN contact_restriction_updated_by_id INTEGER, ADD COLUMN contact_restriction_updated_by_name TEXT;`);
        resetContactColumnCache();
        /* Events stored before the split: one of every register status. */
        const legacy = ['pending', 'payment_promised', 'paid_resolved', 'follow_up', 'no_answer', 'busy', 'wrong_number', 'refused'];
        for (const [index, status] of legacy.entries()) {
            await db.query(`INSERT INTO crm.scheme_call_events (task_id, call_status, remark, created_at)
                VALUES ($1, $2, $3, NOW() - INTERVAL '10 days' + ($4 || ' minutes')::interval)`, [homeTaskId, status, `Legacy ${status}`, index]);
        }
        await applySchemeMigrations(db);
        const workflowMigration = fs.readFileSync(WORKFLOW_MIGRATION_PATH, 'utf8');
        invalidateRoster();
        const splitRows = async () => (await db.query(`SELECT call_status, call_result, customer_outcome, status_split_source
            FROM crm.scheme_call_events WHERE remark LIKE 'Legacy %' ORDER BY id`)).rows;
        const backfilled = await splitRows();
        assert.deepEqual(backfilled.map((row) => [row.call_status, row.call_result, row.customer_outcome, row.status_split_source]), [
            ['pending', null, null, 'legacy_status'],
            ['payment_promised', 'connected', 'payment_promised', 'legacy_status'],
            ['paid_resolved', null, 'paid_resolved', 'legacy_status'],
            ['follow_up', 'connected', 'follow_up', 'legacy_status'],
            ['no_answer', 'no_answer', null, 'legacy_status'],
            ['busy', 'busy', null, 'legacy_status'],
            ['wrong_number', 'wrong_number', null, 'legacy_status'],
            ['refused', 'connected', 'refused', 'legacy_status'],
        ], 'every old value is kept in call_status and split once');
        await db.query(workflowMigration);
        assert.deepEqual(await splitRows(), backfilled, 're-running the migration changes nothing');
        for (const bad of [
            ['busy', 'no_answer', null, 'recorded'],
            ['refused', 'busy', 'refused', 'recorded'],
            ['paid_resolved', 'teleported', null, 'recorded'],
            ['no_answer', 'switched_off', null, 'guessed'],
        ]) {
            await assert.rejects(db.query(`INSERT INTO crm.scheme_call_events (task_id, call_status, call_result, customer_outcome, status_split_source)
                VALUES ($1, $2, $3, $4, $5)`, [homeTaskId, ...bad]), (error) => error.code === '23514', JSON.stringify(bad));
        }

        pool.query = (sql, params) => db.query(sql, params);
        pool.connect = () => db.connect();
        const rso = { role: 'user', emp_code: 'E42', branch_ids: [7], sub: 5, name: 'Synthetic RSO', account_type: 'employee' };
        const latestId = async () => Number((await db.query(`SELECT id FROM crm.scheme_call_events WHERE task_id=$1 ORDER BY created_at DESC, id DESC LIMIT 1`,
            [homeTaskId])).rows[0].id);

        const off = await appendCall({ user: rso, taskId: homeTaskId, status: 'switched_off', requestKey: 'w11-02-pg-request-0001', expectedLatestEventId: await latestId() });
        assert.deepEqual([off.event.call_status, off.event.call_result, off.event.customer_outcome], ['no_answer', 'switched_off', null]);
        const view = await detail({ user: rso, taskId: homeTaskId });
        assert.deepEqual([view.task.call_status, view.task.call_result], ['no_answer', 'switched_off']);
        assert.equal(view.call_history.find((event) => event.remark === 'Legacy refused').customer_outcome, 'refused', 'older events read through the split');

        /* An event an older service wrote after the migration (no split) is read through the same mapping. */
        await db.query(`INSERT INTO crm.scheme_call_events (task_id, call_status, remark) VALUES ($1, 'payment_promised', 'Written by an older service')`, [homeTaskId]);
        const olderWriter = (await detail({ user: rso, taskId: homeTaskId })).call_history.find((event) => event.remark === 'Written by an older service');
        assert.deepEqual([olderWriter.call_result, olderWriter.customer_outcome], ['connected', 'payment_promised']);

        const optOut = await appendCall({ user: rso, taskId: homeTaskId, callResult: 'connected', customerOutcome: 'do_not_contact',
            remark: 'Asked us to stop calling', requestKey: 'w11-02-pg-request-0002', expectedLatestEventId: await latestId() });
        assert.deepEqual([optOut.event.call_status, optOut.event.call_result, optOut.event.customer_outcome], ['refused', 'connected', 'do_not_contact']);
        const { rows: [customer] } = await db.query(`SELECT contact_restriction, contact_restriction_source, contact_restriction_reason
            FROM crm.customers WHERE branch_id=7 AND cust_id='0012'`);
        assert.deepEqual(customer, { contact_restriction: 'do_not_contact', contact_restriction_source: 'call_disposition', contact_restriction_reason: 'Asked us to stop calling' });
        await assert.rejects(appendCall({ user: rso, taskId: homeTaskId, status: 'busy', requestKey: 'w11-02-pg-request-0003', expectedLatestEventId: await latestId() }),
            (error) => error.status === 409 && error.errorCode === 'contact_restricted');
        const paid = await appendCall({ user: rso, taskId: homeTaskId, status: 'paid_resolved', requestKey: 'w11-02-pg-request-0004', expectedLatestEventId: await latestId() });
        assert.deepEqual([paid.event.call_result, paid.event.customer_outcome, paid.event.call_status], [null, 'paid_resolved', 'paid_resolved']);

        /* W5-01 note: a callback promised last month for a day of this month is
           this month's callback until this month's task has a call of its own. */
        const cycle = currentCycleMonth();
        const today = businessDay(0);
        const { rows: [previous] } = await db.query(`INSERT INTO crm.scheme_call_tasks
                (cycle_month, scheme_account_key, branch_id, customer_id, customer_name, scheme_group_id, scheme_account_no, rso_name, rso_emp_code, pending_installments)
            VALUES (($1::date - INTERVAL '1 month')::date, '7/0055/G5/A5', 7, '0055', 'Carried customer', 'G5', 'A5', 'Scheme RSO', 42, 1) RETURNING id`, [`${cycle}-01`]);
        const { rows: [current] } = await db.query(`INSERT INTO crm.scheme_call_tasks
                (cycle_month, scheme_account_key, branch_id, customer_id, customer_name, scheme_group_id, scheme_account_no, rso_name, rso_emp_code, pending_installments)
            VALUES ($1::date, '7/0055/G5/A5', 7, '0055', 'Carried customer', 'G5', 'A5', 'Scheme RSO', 42, 1) RETURNING id`, [`${cycle}-01`]);
        await db.query(`INSERT INTO crm.scheme_call_events (task_id, call_status, remark, follow_up_date, created_at)
            VALUES ($1, 'payment_promised', 'Will pay on the promised day', $2::date, ($3::date - INTERVAL '1 day'))`, [previous.id, today, `${cycle}-01`]);
        const dueToday = await list({ user: rso, cycleMonth: cycle, callbackStatus: 'due_today' });
        const carried = dueToday.rows.find((row) => Number(row.task_id) === Number(current.id));
        assert.ok(carried, 'the carried promise is a callback due today');
        assert.deepEqual([carried.call_status, carried.carried_follow_up_date, carried.carried_from_cycle], ['pending', today, previousMonth(cycle)]);
        assert.ok(dueToday.kpis.callbacks_due_today >= 1);
        const arm = schemeCallbackQueueArm({ user: rso, view: 'today', dayRef: '$1', cycleRef: '$2', startIndex: 3 });
        const queued = (await db.query(`SELECT * FROM (${arm.sql}) q`, [today, `${cycle}-01`, ...arm.params])).rows;
        const queuedRow = queued.find((row) => Number(row.source_id) === Number(current.id));
        assert.ok(queuedRow, 'the work queue lists it too');
        assert.match(queuedRow.detail, /promised in the \d{4}-\d{2} register/);
        await appendCall({ user: rso, taskId: current.id, status: 'no_answer', requestKey: 'w11-02-pg-request-0005', expectedLatestEventId: null });
        const afterCall = await list({ user: rso, cycleMonth: cycle, callbackStatus: 'due_today' });
        assert.equal(afterCall.rows.some((row) => Number(row.task_id) === Number(current.id)), false, 'a call this month ends the carried promise');
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
        if (owned) await db.query('DROP SCHEMA IF EXISTS payments, kitty, crm, core, hr CASCADE').catch(() => {});
        await db.end();
    }
});

const previousMonth = (cycle) => {
    const [year, month] = cycle.split('-').map(Number);
    return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
};
