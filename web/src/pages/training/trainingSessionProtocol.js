const fail = () => { throw new Error('The training session response was not confirmed. Keep this page open and retry.'); };
const id = value => Number.isSafeInteger(value) && value > 0;
const whole = value => Number.isSafeInteger(value) && value >= 0;
const timestamp = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,19) === value.slice(0,19);
export const createTrainingStartKey = () => crypto.randomUUID();

/** Decode application receipts, never infer success from an HTTP status. */
export function decodeTrainingSession(response, { resourceId, sessionId, startKey, sequence, activeSeconds, submittedSeconds = activeSeconds, ending = false } = {}) {
    const row = response?.data;
    if (!row || typeof row !== 'object' || Array.isArray(row) || !id(row.sessionId) || !id(row.resourceId)
        || row.resourceId !== Number(resourceId) || (sessionId != null && row.sessionId !== sessionId)
        || !whole(row.activeSeconds) || !whole(row.acceptedSeconds) || row.acceptedSeconds > 20 || row.acceptedSeconds > row.activeSeconds
        || !whole(row.lastSequence) || row.lastSequence > 2147483647 || !Number.isFinite(row.lastPositionSeconds) || row.lastPositionSeconds < 0
        || !['open','ended','timeout'].includes(row.status) || !timestamp(row.startedAt)) return fail();
    if (startKey != null && row.clientStartKey !== startKey) return fail();
    if (sequence == null ? row.acknowledgedSequence !== null : row.acknowledgedSequence !== sequence) return fail();
    if (sequence == null && row.acceptedSeconds !== 0) return fail();
    if (sequence != null && row.status === 'open' && row.lastSequence < sequence) return fail();
    if (row.acceptedSeconds && row.lastSequence !== sequence) return fail();
    // A terminal replay can include an in-flight keepalive's larger delta for
    // this same sequence, but never activity this lifecycle did not submit.
    if (sequence != null && (!whole(submittedSeconds) || row.acceptedSeconds > submittedSeconds)) return fail();
    if (row.status !== 'open') {
        if (!timestamp(row.endedAt) || Date.parse(row.endedAt) < Date.parse(row.startedAt)
            || typeof row.endReason !== 'string' || !row.endReason) return fail();
    } else if (ending || row.endedAt != null || row.endReason) return fail();
    return row;
}

/** Server acceptedSeconds is cumulative within one sequence, including an
 * in-flight heartbeat extended by a terminal receipt. Consume its increment. */
export function applyTrainingReceipt(previous, receipt, pendingMilliseconds) {
    const sameSession = previous?.sessionId === receipt.sessionId;
    const sequence = receipt.acknowledgedSequence;
    if (sameSession && sequence < previous.sequence) return { receipt: previous, pendingMilliseconds };
    const consumed = sameSession && sequence === previous.sequence ? previous.acceptedSeconds : 0;
    const accepted = Math.max(consumed, receipt.acceptedSeconds);
    return { receipt: { sessionId: receipt.sessionId, sequence, acceptedSeconds: accepted },
        pendingMilliseconds: Math.max(0, pendingMilliseconds - (accepted - consumed) * 1000) };
}
