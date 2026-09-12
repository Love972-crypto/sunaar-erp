/* General-calling preparation only: no imports, I/O, tables or route wiring.
 * These are accepted command defaults, not claims about existing Sunaar policy.
 * The future writer must authenticate/authorize snapshots independently, check
 * idempotency before applying a replay, and compare EVERY version/status inside
 * the same transaction as the event append and selected task/preference updates,
 * rechecking current contact suppression before accepting a new conversation.
 * This validator is neither a database lock nor an idempotency store.
 *
 * Context: { authenticated:true, actor:{id,role,name?},
 *   task:{id,reasonId,customerId,version,status,authorized:true},
 *   reasons:[{id,taskId,customerId,version,status,authorized:true}],
 *   contactStopped?:boolean }
 * One reason snapshot represents one task row/version. Only explicitly selected
 * reasons change status; contact preferences suppress all follow-ups belonging
 * to this exact customer. Suppressed/completed tasks need a separate reopen flow.
 *
 * callbackAt: strict YYYY-MM-DDTHH:mm[:ss[.SSS]], interpreted as Asia/Kolkata
 * when no offset is present; Z or an explicit +/-HH:mm offset is also accepted.
 * promise: {amount: positive decimal STRING, date: YYYY-MM-DD today or later in IST}.
 * A promise is operator-reported metadata, never a receipt or payment proof.
 */

export const CALL_OUTCOMES = Object.freeze([
    'connected', 'no_answer', 'busy', 'wrong_number', 'declined', 'contact_stopped',
]);
export const CALL_TASK_STATUSES = Object.freeze(['open', 'follow_up_scheduled', 'completed', 'suppressed']);
export const CALL_TARGETS_BY_OUTCOME = Object.freeze({
    connected: Object.freeze(['open', 'follow_up_scheduled', 'completed']),
    no_answer: Object.freeze(['open', 'follow_up_scheduled']),
    busy: Object.freeze(['open', 'follow_up_scheduled']),
    wrong_number: Object.freeze(['suppressed']),
    declined: Object.freeze(['open', 'follow_up_scheduled', 'completed']),
    contact_stopped: Object.freeze(['suppressed']),
});
export const CALL_COMMAND_LIMITS = Object.freeze({ remark: 2000, serviceNote: 2000, visitIntent: 500, coveredReasons: 100 });
const TIME_ZONE = 'Asia/Kolkata';
const INPUT_FIELDS = new Set(['customerId', 'taskId', 'expectedVersion', 'idempotencyKey', 'outcome', 'targetStatus',
    'coveredReasonIds', 'expectedReasonVersions', 'remark', 'callbackAt', 'promise', 'visitIntent', 'serviceNote']);
const isPresent = (value) => value !== null && value !== undefined && value !== '';
const fail = (message, field, status = 400, code = 'INVALID_CALL_DISPOSITION') => {
    const error = new Error(message);
    Object.assign(error, { status, code, field });
    throw error;
};
const record = (value, field, status = 400) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
        fail(`${field} must be an object.`, field, status);
    }
    return value;
};
const onlyFields = (value, allowed, field) => {
    for (const key of Reflect.ownKeys(value)) {
        if (typeof key !== 'string' || !allowed.has(key)) fail(`${field} contains an unsupported field.`, field);
    }
};
const text = (value, field, maximum, status = 400) => {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'string' || value.length > maximum || value.includes('\0')) {
        fail(`${field} must be text of at most ${maximum} characters.`, field, status);
    }
    return value.replace(/\r\n?/g, '\n').trim() || null;
};
const opaqueId = (value, field, status = 400) => {
    const id = Number.isSafeInteger(value) && value > 0 ? String(value) : value;
    if (typeof id !== 'string' || !id || id.length > 256 || id.trim() !== id || /[\x00-\x1f\x7f]/.test(id)) {
        fail(`${field} must be a non-empty identifier of at most 256 characters.`, field, status);
    }
    return id;
};
const customerKey = (value, field, status = 400) => {
    const id = opaqueId(value, field, status);
    const split = id.indexOf('/');
    const branch = id.slice(0, split);
    if (split < 1 || split === id.length - 1 || !/^[1-9]\d*$/.test(branch)
        || !Number.isSafeInteger(Number(branch)) || Number(branch) > 2147483647) {
        fail(`${field} must be the canonical showroom/customer key.`, field, status);
    }
    return id;
};
const version = (value, field, status = 400) => {
    if (!Number.isSafeInteger(value) || value < 0 || value >= Number.MAX_SAFE_INTEGER) {
        fail(`${field} must be a non-negative safe integer version.`, field, status);
    }
    return value;
};
const realDate = (value, field, status = 400) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        fail(`${field} must be a real YYYY-MM-DD date.`, field, status);
    }
    const [year, month, day] = value.split('-').map(Number);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (year < 1 || month < 1 || month > 12 || day < 1 || day > days[month - 1]) {
        fail(`${field} must be a real YYYY-MM-DD date.`, field, status);
    }
    return value;
};
const instant = (value, field, { allowIstLocal = true, status = 400 } = {}) => {
    const match = typeof value === 'string' && /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})?$/.exec(value);
    if (!match || (!match[6] && !allowIstLocal)) fail(`${field} must be an explicit ISO date/time.`, field, status);
    realDate(match[1], field, status);
    const hour = Number(match[2]), minute = Number(match[3]), second = Number(match[4] || 0);
    const offset = match[6] || '+05:30';
    if (hour > 23 || minute > 59 || second > 59 || offset === '-00:00'
        || (offset !== 'Z' && (Number(offset.slice(1, 3)) > 23 || Number(offset.slice(4)) > 59))) {
        fail(`${field} must contain a valid time and known offset.`, field, status);
    }
    const parsed = Date.parse(`${match[1]}T${match[2]}:${match[3]}:${match[4] || '00'}.${(match[5] || '').padEnd(3, '0')}${offset}`);
    if (!Number.isFinite(parsed)) fail(`${field} must be a valid instant.`, field, status);
    return parsed;
};
const promiseAmount = (value) => {
    // The text bound is a request-size limit, not a business monetary ceiling.
    if (typeof value !== 'string' || value.length > 64 || !/^\d+(?:\.\d{1,2})?$/.test(value)) {
        fail('promise.amount must be a positive decimal string with at most two decimal places.', 'promise.amount');
    }
    const [whole, fraction = ''] = value.split('.');
    const amountMinor = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
    if (amountMinor <= 0n) fail('promise.amount must be greater than zero.', 'promise.amount');
    return `${amountMinor / 100n}.${String(amountMinor % 100n).padStart(2, '0')}`;
};
const freeze = (value) => {
    if (value && typeof value === 'object') {
        Object.values(value).forEach(freeze);
        Object.freeze(value);
    }
    return value;
};

export const prepareCustomerCallDisposition = ({ input, context, now } = {}) => {
    if (context?.authenticated !== true || !context?.actor) {
        fail('Authenticated server context is required.', 'context.actor', 401, 'UNAUTHENTICATED');
    }
    record(context, 'context', 500);
    const actor = record(context.actor, 'context.actor', 500);
    const actorId = opaqueId(actor.id, 'context.actor.id', 500);
    if (!/^[1-9]\d*$/.test(actorId)) fail('Authenticated actor ID is invalid.', 'context.actor.id', 500);
    const actorRole = text(actor.role, 'context.actor.role', 64, 500);
    if (!actorRole) fail('Authenticated actor role is required.', 'context.actor.role', 500);
    const task = record(context.task, 'context.task', 500);
    if (task.authorized !== true) fail('Task access is required.', 'context.task', 403, 'TASK_ACCESS_DENIED');
    const taskId = opaqueId(task.id, 'context.task.id', 500);
    const taskReasonId = opaqueId(task.reasonId, 'context.task.reasonId', 500);
    const customerId = customerKey(task.customerId, 'context.task.customerId', 500);
    const taskVersion = version(task.version, 'context.task.version', 500);
    if (!CALL_TASK_STATUSES.includes(task.status)) fail('Task status snapshot is invalid.', 'context.task.status', 500);
    const nowMs = now instanceof Date ? now.getTime() : instant(now, 'now', { allowIstLocal: false, status: 500 });
    if (!Number.isFinite(nowMs)) fail('A valid server clock is required.', 'now', 500);

    record(input, 'input');
    onlyFields(input, INPUT_FIELDS, 'input'); // Reject actor/sourceReceipt/confirmedPaid and other client authority claims.
    if (opaqueId(input.taskId, 'taskId') !== taskId || customerKey(input.customerId, 'customerId') !== customerId) {
        fail('Customer and task do not match the authorized context.', 'taskId', 403, 'TASK_CONTEXT_MISMATCH');
    }
    const expectedVersion = version(input.expectedVersion, 'expectedVersion');
    if (expectedVersion !== taskVersion) fail('This task changed. Reload before saving.', 'expectedVersion', 409, 'STALE_CALL_TASK');
    if (['completed', 'suppressed'].includes(task.status)) fail('This task requires a separate reopen action.', 'targetStatus', 409, 'TERMINAL_CALL_TASK');
    if (context.contactStopped === true) fail('Contact is stopped for this customer.', 'customerId', 409, 'CONTACT_STOPPED');
    if (typeof input.idempotencyKey !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.idempotencyKey)) {
        fail('idempotencyKey must be a non-empty token of at most 128 characters.', 'idempotencyKey');
    }
    if (!CALL_OUTCOMES.includes(input.outcome)) fail('Choose a supported call outcome.', 'outcome');
    if (!CALL_TASK_STATUSES.includes(input.targetStatus)
        || !CALL_TARGETS_BY_OUTCOME[input.outcome].includes(input.targetStatus)) {
        fail('This task status is not allowed for the selected outcome.', 'targetStatus');
    }
    const stopped = ['wrong_number', 'contact_stopped'].includes(input.outcome);
    const remark = text(input.remark, 'remark', CALL_COMMAND_LIMITS.remark);
    const serviceNote = text(input.serviceNote, 'serviceNote', CALL_COMMAND_LIMITS.serviceNote);
    const visitIntent = text(input.visitIntent, 'visitIntent', CALL_COMMAND_LIMITS.visitIntent);
    if (visitIntent && input.outcome !== 'connected') fail('Visit intent requires a connected conversation.', 'visitIntent');

    let callbackAt = null;
    if (isPresent(input.callbackAt)) {
        if (stopped || input.targetStatus !== 'follow_up_scheduled') fail('A callback requires follow-up scheduled status and an eligible contact outcome.', 'callbackAt');
        const callbackMs = instant(input.callbackAt, 'callbackAt');
        if (callbackMs <= nowMs) fail('Choose a future callback time.', 'callbackAt');
        callbackAt = new Date(callbackMs).toISOString();
    } else if (input.targetStatus === 'follow_up_scheduled') {
        fail('A future callback date/time is required.', 'callbackAt');
    }
    let promise = null;
    if (isPresent(input.promise)) {
        if (input.outcome !== 'connected') fail('A payment promise requires a connected conversation.', 'promise');
        record(input.promise, 'promise');
        onlyFields(input.promise, new Set(['amount', 'date']), 'promise');
        const amount = promiseAmount(input.promise.amount);
        const date = realDate(input.promise.date, 'promise.date');
        const todayParts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
            timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
        }).formatToParts(new Date(nowMs)).map(({ type, value }) => [type, value]));
        const todayIst = `${todayParts.year.padStart(4, '0')}-${todayParts.month}-${todayParts.day}`;
        if (date < todayIst) fail('Choose today or a later promise date in Asia/Kolkata.', 'promise.date');
        promise = { amount, date, basis: 'operator_promise' };
    }
    if (!Array.isArray(input.coveredReasonIds) || !input.coveredReasonIds.length
        || input.coveredReasonIds.length > CALL_COMMAND_LIMITS.coveredReasons) {
        fail('Select between 1 and 100 reasons covered by this conversation.', 'coveredReasonIds');
    }
    const selected = input.coveredReasonIds.map((id) => opaqueId(id, 'coveredReasonIds'));
    if (new Set(selected).size !== selected.length) fail('Covered reasons must not be duplicated.', 'coveredReasonIds');
    if (!selected.includes(taskReasonId)) fail('Selected reasons must include the primary task reason.', 'coveredReasonIds');
    const expectedReasons = record(input.expectedReasonVersions, 'expectedReasonVersions');
    onlyFields(expectedReasons, new Set(selected), 'expectedReasonVersions');
    if (!Array.isArray(context.reasons)) fail('Authorized reason snapshots are required.', 'context.reasons', 500);
    const byId = new Map();
    for (const reason of context.reasons) {
        record(reason, 'context.reasons', 500);
        const id = opaqueId(reason.id, 'context.reasons.id', 500);
        if (byId.has(id)) fail('Reason snapshots contain duplicate identifiers.', 'context.reasons', 500);
        byId.set(id, reason);
    }
    const usedTasks = new Set();
    const preconditions = selected.map((reasonId) => {
        if (!Object.hasOwn(expectedReasons, reasonId)) fail('Every selected reason needs its expected version.', 'expectedReasonVersions');
        const expected = version(expectedReasons[reasonId], 'expectedReasonVersions');
        const reason = byId.get(reasonId);
        if (!reason || reason.authorized !== true) fail('Selected reason is outside authorized context.', 'coveredReasonIds', 403, 'REASON_ACCESS_DENIED');
        const reasonTask = opaqueId(reason.taskId, 'context.reasons.taskId', 500);
        if (customerKey(reason.customerId, 'context.reasons.customerId', 500) !== customerId) {
            fail('All selected reasons must belong to this exact customer.', 'coveredReasonIds', 403, 'REASON_CONTEXT_MISMATCH');
        }
        if (usedTasks.has(reasonTask)) fail('Each reason snapshot must identify a separate task row.', 'context.reasons', 500);
        usedTasks.add(reasonTask);
        if (version(reason.version, 'context.reasons.version', 500) !== expected) fail('A selected reason changed. Reload before saving.', 'expectedReasonVersions', 409, 'STALE_CALL_REASON');
        if (!CALL_TASK_STATUSES.includes(reason.status)) fail('Reason task status snapshot is invalid.', 'context.reasons.status', 500);
        if (['completed', 'suppressed'].includes(reason.status)) fail('A selected reason requires a separate reopen action.', 'coveredReasonIds', 409, 'TERMINAL_CALL_TASK');
        if (reasonId === taskReasonId && (reasonTask !== taskId || expected !== taskVersion || reason.status !== task.status)) {
            fail('Primary task and reason snapshots changed. Reload before saving.', 'expectedReasonVersions', 409, 'STALE_CALL_TASK');
        }
        return { taskId: reasonTask, reasonId, expectedVersion: expected, expectedStatus: reason.status };
    });

    return freeze({
        kind: 'customer_call_disposition', customerId, primaryTaskId: taskId,
        idempotencyKey: input.idempotencyKey, occurredAt: new Date(nowMs).toISOString(), timeZone: TIME_ZONE,
        actor: { id: actorId, role: actorRole, name: text(actor.name, 'context.actor.name', 256, 500) },
        event: { outcome: input.outcome, successfulContact: input.outcome === 'connected', remark,
            callbackAt, promise, visitIntent, serviceNote, coveredReasonIds: [...selected] },
        preconditions,
        taskUpdates: preconditions.map(({ taskId: id, reasonId }) => ({ taskId: id, reasonId, targetStatus: input.targetStatus, callbackAt })),
        contactPreferenceChange: stopped ? { customerId, kind: input.outcome, suppressFollowUps: true } : null,
    });
};
