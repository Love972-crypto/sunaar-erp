import test from 'node:test';
import assert from 'node:assert/strict';
import {
    CALL_OUTCOMES, CALL_TARGETS_BY_OUTCOME, CALL_COMMAND_LIMITS,
    prepareCustomerCallDisposition,
} from '../src/services/customerCallDisposition.js';

const SERVER_NOW = '2026-09-11T18:30:00.000Z'; // 12 September, midnight IST.
const fixture = () => ({
    now: SERVER_NOW,
    input: {
        customerId: '4/CUST-123', taskId: 'task-thanks', expectedVersion: 7,
        idempotencyKey: 'call-2026:09:12.0001', outcome: 'connected', targetStatus: 'completed',
        coveredReasonIds: ['sale-thanks'], expectedReasonVersions: { 'sale-thanks': 7 },
        remark: ' Customer confirmed the design and service were satisfactory. ',
    },
    context: {
        authenticated: true, actor: { id: 19, role: 'rso', name: ' Server RSO ' },
        task: { id: 'task-thanks', reasonId: 'sale-thanks', customerId: '4/CUST-123', version: 7, status: 'open', authorized: true },
        reasons: [
            { id: 'sale-thanks', taskId: 'task-thanks', customerId: '4/CUST-123', version: 7, status: 'open', authorized: true },
            { id: 'collection', taskId: 'task-collection', customerId: '4/CUST-123', version: 3, status: 'follow_up_scheduled', authorized: true },
            { id: 'birthday', taskId: 'task-birthday', customerId: '4/CUST-123', version: 2, status: 'open', authorized: true },
        ],
    },
});
const command = (edit) => {
    const args = fixture();
    edit?.(args);
    return prepareCustomerCallDisposition(args);
};
const rejects = (edit, { field, code = 'INVALID_CALL_DISPOSITION', status = 400 } = {}) => {
    assert.throws(() => command(edit), (error) => {
        assert.equal(error.status, status);
        assert.equal(error.code, code);
        if (field) assert.equal(error.field, field);
        return true;
    });
};
const selectSibling = ({ input }) => {
    input.coveredReasonIds.push('collection');
    input.expectedReasonVersions.collection = 3;
};
const followUp = (args, when = '2026-09-12T09:15') => {
    args.input.targetStatus = 'follow_up_scheduled';
    args.input.callbackAt = when;
};

test('one conversation changes only explicitly selected same-customer reasons, with all row preconditions', () => {
    const result = command(selectSibling);
    assert.deepEqual(result.preconditions, [
        { taskId: 'task-thanks', reasonId: 'sale-thanks', expectedVersion: 7, expectedStatus: 'open' },
        { taskId: 'task-collection', reasonId: 'collection', expectedVersion: 3, expectedStatus: 'follow_up_scheduled' },
    ]);
    assert.deepEqual(result.taskUpdates, [
        { taskId: 'task-thanks', reasonId: 'sale-thanks', targetStatus: 'completed', callbackAt: null },
        { taskId: 'task-collection', reasonId: 'collection', targetStatus: 'completed', callbackAt: null },
    ]);
    assert.deepEqual(result.event.coveredReasonIds, ['sale-thanks', 'collection']);
    assert.equal(result.taskUpdates.some((row) => row.reasonId === 'birthday'), false);
    assert.equal(result.event.successfulContact, true);
    assert.equal(result.event.promise, null);
    assert.equal(result.contactPreferenceChange, null);
});

test('actor and timestamp come only from authenticated server context', () => {
    const result = command();
    assert.deepEqual(result.actor, { id: '19', role: 'rso', name: 'Server RSO' });
    assert.equal(result.occurredAt, SERVER_NOW);
    assert.equal(result.timeZone, 'Asia/Kolkata');
    for (const field of ['actor', 'actorId', 'occurredAt', 'authorized', 'successfulContact']) {
        rejects(({ input }) => { input[field] = 'client-controlled'; }, { field: 'input' });
    }
    rejects(({ context }) => { context.authenticated = false; }, { status: 401, code: 'UNAUTHENTICATED', field: 'context.actor' });
    rejects(({ context }) => { delete context.actor; }, { status: 401, code: 'UNAUTHENTICATED' });
    rejects(({ context }) => { context.task.authorized = false; }, { status: 403, code: 'TASK_ACCESS_DENIED' });
});

test('source-confirmed payment facts cannot be fabricated by a call operator', () => {
    for (const field of ['confirmedPaid', 'sourceReceipt', 'receiptId', 'paidAmount', 'paymentStatus']) {
        rejects(({ input }) => { input[field] = true; }, { field: 'input' });
    }
    for (const outcome of ['paid', 'paid_resolved', 'receipt_confirmed']) {
        rejects(({ input }) => { input.outcome = outcome; }, { field: 'outcome' });
    }
    rejects(({ input }) => {
        input.promise = { amount: '1000.00', date: '2026-09-13', confirmedPaid: true };
    }, { field: 'promise' });
});

test('exact customer and task identity cannot be widened through client input or sibling selection', () => {
    rejects(({ input }) => { input.customerId = '5/CUST-123'; }, { status: 403, code: 'TASK_CONTEXT_MISMATCH' });
    rejects(({ input }) => { input.customerId = '4/CUST-124'; }, { status: 403, code: 'TASK_CONTEXT_MISMATCH' });
    rejects(({ input }) => { input.taskId = 'task-collection'; }, { status: 403, code: 'TASK_CONTEXT_MISMATCH' });
    rejects((args) => {
        selectSibling(args);
        args.context.reasons[1].customerId = '5/CUST-123';
    }, { status: 403, code: 'REASON_CONTEXT_MISMATCH' });
    rejects((args) => {
        selectSibling(args);
        args.context.reasons[1].authorized = false;
    }, { status: 403, code: 'REASON_ACCESS_DENIED' });
    rejects(({ input }) => {
        input.coveredReasonIds.push('not-in-context');
        input.expectedReasonVersions['not-in-context'] = 0;
    }, { status: 403, code: 'REASON_ACCESS_DENIED' });
});

test('primary reason is mandatory and each selected reason must be explicit and unique', () => {
    rejects(({ input }) => {
        input.coveredReasonIds = ['collection'];
        input.expectedReasonVersions = { collection: 3 };
    }, { field: 'coveredReasonIds' });
    rejects(({ input }) => { input.coveredReasonIds = []; }, { field: 'coveredReasonIds' });
    rejects(({ input }) => { input.coveredReasonIds.push('sale-thanks'); }, { field: 'coveredReasonIds' });
    rejects(({ input }) => { input.coveredReasonIds = Array(101).fill('sale-thanks'); }, { field: 'coveredReasonIds' });
    rejects(({ input }) => { input.coveredReasonIds = 'sale-thanks'; }, { field: 'coveredReasonIds' });
});

test('every selected task version is required and stale sibling updates reject the entire command', () => {
    rejects(({ input }) => { input.expectedVersion = 6; }, { status: 409, code: 'STALE_CALL_TASK' });
    rejects((args) => {
        selectSibling(args);
        args.input.expectedReasonVersions.collection = 2;
    }, { status: 409, code: 'STALE_CALL_REASON' });
    rejects((args) => {
        selectSibling(args);
        delete args.input.expectedReasonVersions.collection;
    }, { field: 'expectedReasonVersions' });
    rejects(({ input }) => { input.expectedReasonVersions.birthday = 2; }, { field: 'expectedReasonVersions' });
    rejects(({ context }) => { context.reasons[0].status = 'follow_up_scheduled'; }, { status: 409, code: 'STALE_CALL_TASK' });
    rejects(({ context }) => { context.reasons[0].taskId = 'different-task'; }, { status: 409, code: 'STALE_CALL_TASK' });
    for (const invalid of [-1, 0.5, '7', Number.MAX_SAFE_INTEGER, NaN, Infinity]) {
        rejects(({ input }) => { input.expectedVersion = invalid; }, { field: 'expectedVersion' });
        rejects(({ input }) => { input.expectedReasonVersions['sale-thanks'] = invalid; }, { field: 'expectedReasonVersions' });
    }
});

test('bad independently supplied snapshots fail instead of inferring authorization', () => {
    rejects(({ context }) => { context.reasons.push({ ...context.reasons[0] }); }, { status: 500, field: 'context.reasons' });
    rejects((args) => {
        selectSibling(args);
        args.context.reasons[1].taskId = 'task-thanks';
    }, { status: 500, field: 'context.reasons' });
    rejects(({ context }) => { context.task.status = 'paid'; }, { status: 500, field: 'context.task.status' });
    rejects(({ context }) => { context.reasons = null; }, { status: 500, field: 'context.reasons' });
    rejects(({ context }) => { context.actor.id = 'operator@example.test'; }, { status: 500, field: 'context.actor.id' });
});

test('completed and suppressed tasks cannot be reopened through disposition capture', () => {
    for (const terminal of ['completed', 'suppressed']) {
        rejects(({ context, input }) => {
            context.task.status = terminal;
            input.targetStatus = 'open';
        }, { status: 409, code: 'TERMINAL_CALL_TASK' });
        rejects((args) => {
            selectSibling(args);
            args.context.reasons[1].status = terminal;
        }, { status: 409, code: 'TERMINAL_CALL_TASK' });
    }
});

test('no-answer and busy are attempts, never successful contact or completion', () => {
    for (const outcome of ['no_answer', 'busy']) {
        const result = command(({ input }) => { input.outcome = outcome; input.targetStatus = 'open'; });
        assert.equal(result.event.successfulContact, false);
        assert.equal(result.taskUpdates[0].targetStatus, 'open');
        const scheduled = command((args) => { args.input.outcome = outcome; followUp(args); });
        assert.equal(scheduled.event.successfulContact, false);
        assert.equal(scheduled.event.callbackAt, '2026-09-12T03:45:00.000Z');
        rejects(({ input }) => { input.outcome = outcome; }, { field: 'targetStatus' });
        rejects(({ input }) => { input.outcome = outcome; input.targetStatus = 'suppressed'; }, { field: 'targetStatus' });
    }
});

test('wrong-number and contact-stop suppress the exact customer and clear selected callbacks', () => {
    for (const outcome of ['wrong_number', 'contact_stopped']) {
        const result = command((args) => {
            selectSibling(args);
            args.input.outcome = outcome;
            args.input.targetStatus = 'suppressed';
        });
        assert.deepEqual(result.contactPreferenceChange, { customerId: '4/CUST-123', kind: outcome, suppressFollowUps: true });
        assert.equal(result.event.successfulContact, false);
        assert.ok(result.taskUpdates.every((row) => row.targetStatus === 'suppressed' && row.callbackAt === null));
        rejects(({ input }) => { input.outcome = outcome; input.targetStatus = 'open'; }, { field: 'targetStatus' });
        rejects(({ input }) => {
            input.outcome = outcome;
            input.targetStatus = 'suppressed';
            input.callbackAt = '2026-09-12T09:15';
        }, { field: 'callbackAt' });
    }
    rejects(({ context }) => { context.contactStopped = true; }, { status: 409, code: 'CONTACT_STOPPED' });
});

test('follow-up requires a future callback; other statuses cannot retain a hidden callback', () => {
    rejects(({ input }) => { input.targetStatus = 'follow_up_scheduled'; }, { field: 'callbackAt' });
    rejects(({ input }) => { input.callbackAt = '2026-09-12T09:15'; }, { field: 'callbackAt' });
    rejects((args) => followUp(args, SERVER_NOW), { field: 'callbackAt' });
    rejects((args) => followUp(args, '2026-09-11T18:29:59.999Z'), { field: 'callbackAt' });
    const result = command((args) => followUp(args, '2026-09-11T18:30:00.001Z'));
    assert.equal(result.event.callbackAt, '2026-09-11T18:30:00.001Z');
});

test('strict IST-local and offset callbacks normalize to the same instant across midnight', () => {
    for (const value of ['2026-09-12T00:01', '2026-09-12T00:01:00+05:30', '2026-09-11T18:31Z', '2026-09-11T14:31:00-04:00']) {
        assert.equal(command((args) => followUp(args, value)).event.callbackAt, '2026-09-11T18:31:00.000Z');
    }
    const result = command((args) => followUp(args, '2026-09-12T00:01:00.1'));
    assert.equal(result.event.callbackAt, '2026-09-11T18:31:00.100Z');
});

test('invalid calendar dates, ambiguous clocks and invalid offsets are rejected without rollover', () => {
    for (const value of [
        '2027-02-29T10:00', '2028-02-30T10:00', '2026-04-31T10:00', '2026-13-01T10:00',
        '2026-00-01T10:00', '2026-09-00T10:00', '0000-09-12T10:00', '2026-09-12T24:00',
        '2026-09-12T10:60', '2026-09-12T10:00:60', '2026-09-12 10:00', '2026-09-12',
        '2026-09-12T10:00:00.0000', '2026-09-12T10:00+24:00', '2026-09-12T10:00+05:60',
        '2026-09-12T10:00-00:00', '12/09/2026 10:00', '2026-9-12T10:00',
    ]) rejects((args) => followUp(args, value), { field: 'callbackAt' });
    assert.equal(command((args) => followUp(args, '2028-02-29T10:00')).event.callbackAt, '2028-02-29T04:30:00.000Z');
});

test('server now is mandatory and must carry an offset or be a valid Date', () => {
    for (const value of [undefined, null, '2026-09-12T00:00', new Date(NaN)]) {
        rejects((args) => { args.now = value; }, { status: 500, field: 'now' });
    }
    assert.equal(command((args) => { args.now = new Date(SERVER_NOW); }).occurredAt, SERVER_NOW);
});

test('operator promises preserve exact decimal precision and clearly retain their evidence basis', () => {
    for (const [amount, expected] of [['0002500.5', '2500.50'], ['0.01', '0.01'], ['90071992547409930000000.99', '90071992547409930000000.99']]) {
        const result = command(({ input }) => { input.promise = { amount, date: '2026-09-13' }; });
        assert.deepEqual(result.event.promise, { amount: expected, date: '2026-09-13', basis: 'operator_promise' });
        assert.equal(Object.hasOwn(result.event, 'confirmedPaid'), false);
    }
    for (const amount of ['0', '0.00', '-1', '+1', '1.001', '1e3', ' 1', '1,000', '.5', '1.', 1, '', '1'.repeat(65)]) {
        rejects(({ input }) => { input.promise = { amount, date: '2026-09-13' }; }, { field: 'promise.amount' });
    }
});

test('promise date follows the server IST day, including the midnight boundary', () => {
    const sameDay = command(({ input }) => { input.promise = { amount: '100', date: '2026-09-12' }; });
    assert.equal(sameDay.event.promise.date, '2026-09-12');
    rejects(({ input }) => { input.promise = { amount: '100', date: '2026-09-11' }; }, { field: 'promise.date' });
    rejects(({ input }) => { input.promise = { amount: '100', date: '2027-02-29' }; }, { field: 'promise.date' });
    const beforeMidnight = command((args) => {
        args.now = '2026-09-11T18:29:59.999Z';
        args.input.promise = { amount: '100', date: '2026-09-12' };
    });
    assert.equal(beforeMidnight.event.promise.date, '2026-09-12');
    const previousIstDay = command((args) => {
        args.now = '2026-09-11T18:29:59.999Z';
        args.input.promise = { amount: '100', date: '2026-09-11' };
    });
    assert.equal(previousIstDay.event.promise.date, '2026-09-11');
});

test('promise and visit intent require connected conversation; service notes do not claim payment', () => {
    for (const outcome of ['no_answer', 'busy', 'declined', 'wrong_number', 'contact_stopped']) {
        const targetStatus = ['wrong_number', 'contact_stopped'].includes(outcome) ? 'suppressed' : 'open';
        rejects(({ input }) => { Object.assign(input, { outcome, targetStatus, promise: { amount: '100', date: '2026-09-13' } }); }, { field: 'promise' });
        rejects(({ input }) => { Object.assign(input, { outcome, targetStatus, visitIntent: 'Saturday visit' }); }, { field: 'visitIntent' });
    }
    const result = command(({ input }) => { input.visitIntent = ' Saturday visit '; input.serviceNote = ' Repair query\r\nneeds showroom response '; });
    assert.equal(result.event.visitIntent, 'Saturday visit');
    assert.equal(result.event.serviceNote, 'Repair query\nneeds showroom response');
});

test('text is normalized with bounded length and cannot bypass limits using whitespace', () => {
    const result = command(({ input }) => { input.remark = '  Customer\r\nwill call\rback.  '; });
    assert.equal(result.event.remark, 'Customer\nwill call\nback.');
    for (const [field, limit] of [['remark', CALL_COMMAND_LIMITS.remark], ['serviceNote', CALL_COMMAND_LIMITS.serviceNote], ['visitIntent', CALL_COMMAND_LIMITS.visitIntent]]) {
        assert.equal(command(({ input }) => { input[field] = 'x'.repeat(limit); }).event[field].length, limit);
        rejects(({ input }) => { input[field] = ' '.repeat(limit + 1); }, { field });
        rejects(({ input }) => { input[field] = 'text\0hidden'; }, { field });
        rejects(({ input }) => { input[field] = { value: 'nested' }; }, { field });
    }
    assert.equal(command(({ input }) => { input.remark = '  \r\n '; }).event.remark, null);
});

test('idempotency key is a bounded opaque token, preserved but never used as invented dedup state', () => {
    const first = command();
    const replay = command();
    assert.deepEqual(replay, first);
    assert.equal(first.idempotencyKey, 'call-2026:09:12.0001');
    for (const value of ['', 'contains space', 'line\nbreak', 'x'.repeat(129), 123, null]) {
        rejects(({ input }) => { input.idempotencyKey = value; }, { field: 'idempotencyKey' });
    }
    assert.equal(command(({ input }) => { input.idempotencyKey = 'x'.repeat(128); }).idempotencyKey.length, 128);
});

test('command is deeply immutable and does not retain mutable input or context references', () => {
    const args = fixture();
    selectSibling(args);
    args.input.promise = { amount: '2500', date: '2026-09-13' };
    const originalInput = structuredClone(args.input);
    const originalContext = structuredClone(args.context);
    const result = prepareCustomerCallDisposition(args);
    assert.deepEqual(args.input, originalInput);
    assert.deepEqual(args.context, originalContext);
    const assertFrozen = (value) => {
        if (value && typeof value === 'object') {
            assert.equal(Object.isFrozen(value), true);
            Object.values(value).forEach(assertFrozen);
        }
    };
    assertFrozen(result);
    assert.throws(() => { result.taskUpdates[0].targetStatus = 'open'; }, TypeError);
    args.input.coveredReasonIds.push('birthday');
    args.input.promise.amount = '1';
    args.context.actor.name = 'changed';
    assert.deepEqual(result.event.coveredReasonIds, ['sale-thanks', 'collection']);
    assert.equal(result.event.promise.amount, '2500.00');
    assert.equal(result.actor.name, 'Server RSO');
});

test('unknown fields, unusual prototypes and malformed canonical keys fail closed', () => {
    rejects(({ input }) => { input[Symbol('actor')] = 123; }, { field: 'input' });
    rejects((args) => { args.input = Object.create({ ...args.input }); }, { field: 'input' });
    for (const value of ['04/CUST-123', '0/CUST-123', '2147483648/CUST-123', 'CUST-123', '4/', ' 4/CUST-123', '4/CUST-123\n']) {
        rejects(({ input }) => { input.customerId = value; }, { field: 'customerId' });
    }
    assert.equal(Object.isFrozen(CALL_OUTCOMES), true);
    assert.equal(Object.isFrozen(CALL_TARGETS_BY_OUTCOME.connected), true);
});
