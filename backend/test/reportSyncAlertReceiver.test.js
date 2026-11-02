import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { prepareReportSyncAlert, deliverReportSyncAlert } from '../src/services/reportSyncAlerts.service.js';

// Execute the deployed node's source, not a separately maintained validator.
const source = readFileSync(new URL('../integrations/n8n/report-sync-alert-validator.js', import.meta.url), 'utf8');
const validate = new Function('$json', '$getWorkflowStaticData', 'Date', source);
const now = new Date('2026-11-02T08:30:00.000Z');
class FixtureDate extends Date {
    constructor(value = +now) { super(value); }
    static now() { return +now; }
}
const eventId = 'c38d4de3-a384-4f34-b641-658339a264fa';
const payload = (extra = {}) => prepareReportSyncAlert({
    pipeline: 'kitty', branch_id: 1, branch_code: 'TEST', active_since: '2026-10-01',
    source_blocked: 1, recent_attempt_overdue: 3, oldest_pending_date: '2026-10-31',
    error_codes: ['OBSERVATION_BRANCH_UNAVAILABLE'], ...extra,
}, now, () => eventId).pending;
const receive = (body, memo = {}) => {
    let staticDataReads = 0;
    const result = validate({ body: structuredClone(body) }, (scope) => {
        assert.equal(scope, 'global'); staticDataReads++; return memo;
    }, FixtureDate);
    return { ...result.json, staticDataReads };
};
const rejected = (body) => {
    const memo = {}, result = receive(body, memo);
    assert.equal(result.statusCode, 400);
    assert.deepEqual(result.response, { accepted: false, code: 'INVALID_ALERT_PAYLOAD' });
    assert.equal(result.staticDataReads, 0, 'invalid payloads cannot update deduplication state');
    assert.deepEqual(memo, {});
};
const requiredCounts = ['pending', 'retry', 'source_blocked', 'expired_leases', 'observed_partial', 'verified', 'snapshot_verified', 'pending_overdue'];

test('exact receiver source accepts the current sender payload and satisfies the real sender acknowledgement contract', async () => {
    const current = payload();
    assert.equal(Object.keys(current.counts).length, 9);
    assert.equal(current.counts.recent_attempt_overdue, 3);
    assert.ok(current.error_codes.includes('RECENT_SYNC_ATTEMPT_OVERDUE'));
    const memo = {};
    const accepted = await deliverReportSyncAlert(current, {
        url: 'https://example.invalid/fixture-only',
        fetchImpl: async (_url, options) => {
            assert.equal(options.method, 'POST');
            assert.equal(options.headers['x-sunaar-event-id'], current.event_id);
            const receipt = receive(JSON.parse(options.body), memo);
            return new Response(JSON.stringify(receipt.response), { status: receipt.statusCode });
        },
    });
    assert.equal(accepted, true);
    assert.deepEqual(memo.events, [[eventId, +now]]);
});

test('legacy eight-count Sales and Kitty events remain accepted without rewriting their payloads', () => {
    for (const pipeline of ['sales', 'kitty']) {
        const legacy = payload({ pipeline }); delete legacy.counts.recent_attempt_overdue;
        assert.equal(Object.keys(legacy.counts).length, 8);
        const receipt = receive(legacy);
        assert.equal(receipt.statusCode, 200);
        assert.deepEqual(receipt.response, { accepted: true, event_id: eventId, duplicate: false });
        assert.deepEqual(receipt.event, legacy);
        assert.equal(Object.hasOwn(receipt.event.counts, 'recent_attempt_overdue'), false);
    }
});

test('optional cadence count accepts zero, positive values and the existing maximum bound', () => {
    for (const value of [0, 1, 1000000000]) {
        const current = payload({ recent_attempt_overdue: value });
        const receipt = receive(current);
        assert.equal(receipt.statusCode, 200);
        assert.equal(receipt.event.counts.recent_attempt_overdue, value);
    }
});

test('all original counts remain mandatory and unknown nested or top-level fields are rejected', () => {
    for (const name of requiredCounts) {
        const current = payload(); delete current.counts[name]; rejected(current);
    }
    const extraCount = payload(); extraCount.counts.unexpected = 0; rejected(extraCount);
    const extraField = payload(); extraField.unexpected = true; rejected(extraField);
    const missingField = payload(); delete missingField.schema; rejected(missingField);
});

test('both required and optional counts reject negative, string, fractional, null and out-of-bound values', () => {
    for (const name of ['pending', 'recent_attempt_overdue']) {
        for (const value of [-1, '1', 0.5, null, 1000000001, Number.MAX_SAFE_INTEGER]) {
            const current = payload(); current.counts[name] = value; rejected(current);
        }
    }
});

test('oversized, non-object and malformed scope/error payloads fail without storing a receipt', () => {
    const large = payload(); large.error_codes = ['A'.repeat(5000)];
    assert.ok(JSON.stringify(large).length > 4096); rejected(large);
    for (const invalid of [null, [], 'bad', {}]) rejected(invalid);
    for (const [key, value] of [['branch_id', '1'], ['branch_code', 'not a code'], ['state', 'recovered'],
        ['occurred_at', '2026-11-02T08:35:00.001Z'], ['event_id', 'not-a-uuid'], ['error_codes', ['raw source error']]]) {
        const current = payload(); current[key] = value; rejected(current);
    }
});

test('a retried UUID receives a matching duplicate acknowledgement and creates no second receipt', () => {
    const memo = {}, current = payload();
    const first = receive(current, memo), retry = receive(current, memo);
    assert.equal(first.response.duplicate, false);
    assert.deepEqual(retry.response, { accepted: true, event_id: eventId, duplicate: true });
    assert.deepEqual(memo.events, [[eventId, +now]]);
    const next = { ...current, event_id: 'a71913eb-5385-49ba-9db0-ceae4ba9f40e' };
    assert.equal(receive(next, memo).response.duplicate, false);
    assert.equal(memo.events.length, 2);
});

test('receiver deduplication remains bounded and discards expired or malformed receipt entries', () => {
    const memo = { events: [['expired', +now - 91 * 86400000], null, ['bad-time', 'bad'],
        ...Array.from({ length: 2100 }, (_, index) => [`fixture-${index}`, +now - 1000])] };
    assert.equal(receive(payload(), memo).statusCode, 200);
    assert.equal(memo.events.length, 2048);
    assert.deepEqual(memo.events.at(-1), [eventId, +now]);
    assert.ok(memo.events.every(entry => Array.isArray(entry) && typeof entry[0] === 'string' && Number.isFinite(entry[1])));
});
