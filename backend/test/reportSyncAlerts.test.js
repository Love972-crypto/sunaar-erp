import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareReportSyncAlert, acknowledgeReportSyncAlert, deliverReportSyncAlert, getReportSyncAlertConfiguration, getReportSyncAlertDeliveryStatus, runReportSyncAlerts } from '../src/services/reportSyncAlerts.service.js';

const now = new Date('2026-11-01T06:00:00.000Z');
const uuid = () => 'c38d4de3-a384-4f34-b641-658339a264fa';
const row = extra => ({ pipeline: 'kitty', branch_id: 1, branch_code: 'TST', source_blocked: 2, oldest_pending_date: '2026-10-01', error_codes: ['SOURCE_CONTRACT_UNAVAILABLE'], ...extra });

test('failure outbox is bounded, aggregate-only, restart-safe and keeps one event id across retries', () => {
    const state = prepareReportSyncAlert(row(), now, uuid);
    assert.equal(state.pending.event_id, uuid()); assert.equal(state.pending.event_type, 'problem');
    assert.ok(Buffer.byteLength(JSON.stringify(state)) < 8192);
    const failed = acknowledgeReportSyncAlert(state, { accepted: false, now });
    assert.equal(failed.next_attempt_at, '2026-11-01T06:01:00.000Z');
    assert.equal(failed.last_delivery_code, 'ALERT_DELIVERY_FAILED');
    const resumed = prepareReportSyncAlert(row({ alert_state: JSON.parse(JSON.stringify(failed)), source_blocked: 0 }), new Date(+now+120000), () => { throw new Error('must retain existing event'); });
    assert.deepEqual(resumed.pending, state.pending);
    assert.equal(resumed.attempts, 1);
});

test('unchanged problems remain quiet; material changes cooldown; genuine recovery bypasses cooldown', () => {
    const original = prepareReportSyncAlert(row(), now, uuid), delivered = acknowledgeReportSyncAlert(original, { accepted: true, now });
    assert.equal(prepareReportSyncAlert(row({ alert_state: delivered }), new Date(+now+3600000), uuid).pending, undefined);
    assert.equal(prepareReportSyncAlert(row({ alert_state: delivered, source_blocked: 500 }), new Date(+now+60000), uuid).pending, undefined);
    assert.equal(prepareReportSyncAlert(row({ alert_state: delivered, source_blocked: 500 }), new Date(+now+3600000), uuid).pending.event_type, 'problem');
    const recovery = prepareReportSyncAlert(row({ alert_state: delivered, source_blocked: 0, verified: 2, error_codes: [], oldest_pending_date: null }), new Date(+now+60000), uuid);
    assert.equal(recovery.pending.event_type, 'recovery');
    const recovered = acknowledgeReportSyncAlert(recovery, { accepted: true, now: new Date(+now+60000) });
    assert.equal(prepareReportSyncAlert(row({ alert_state: recovered }), new Date(+now+120000), uuid).pending.event_type, 'problem', 'a new incident is not suppressed by the change cooldown');
    const waiting = prepareReportSyncAlert(row({ alert_state: delivered, source_blocked: 0, pending: 2, error_codes: [] }), new Date(+now+60000), uuid);
    assert.equal(waiting.pending, undefined); assert.equal(waiting.observed_state, 'degraded', 'freshly queued work cannot claim recovery');
});

test('no event for healthy initial state; unverified observations and discovery failures remain explicit', () => {
    assert.equal(prepareReportSyncAlert(row({ source_blocked: 0, error_codes: [], oldest_pending_date: null }), now, uuid).pending, undefined);
    const unverified = prepareReportSyncAlert(row({ source_blocked: 0, observed_partial: 2, error_codes: [] }), now, uuid);
    assert.deepEqual(unverified.pending.error_codes, ['SOURCE_REPORT_UNVERIFIED']);
    const discovery = prepareReportSyncAlert(row({ source_blocked: 0, last_discovery_error: 'CONFIG_READ_FAILED', error_codes: ['raw error http://private'] }), now, uuid);
    assert.deepEqual(discovery.pending.error_codes, ['CONFIG_READ_FAILED']);
});

test('a new ten-minute attempt-cadence failure alerts during the change cooldown and stays quiet once acknowledged', () => {
    const initial = acknowledgeReportSyncAlert(prepareReportSyncAlert(row(), now, uuid), { accepted: true, now });
    const overdue = prepareReportSyncAlert(row({ alert_state: initial, recent_attempt_overdue: 2 }), new Date(+now + 60000), uuid);
    assert.equal(overdue.pending.counts.recent_attempt_overdue, 2);
    assert.ok(overdue.pending.error_codes.includes('RECENT_SYNC_ATTEMPT_OVERDUE'));
    const delivered = acknowledgeReportSyncAlert(overdue, { accepted: true, now: new Date(+now + 60000) });
    assert.equal(prepareReportSyncAlert(row({ alert_state: delivered, recent_attempt_overdue: 2 }), new Date(+now + 120000), uuid).pending, undefined);
    const stillMissing = prepareReportSyncAlert(row({ source_blocked: 0, error_codes: [], recent_attempt_overdue: 1 }), now, uuid);
    assert.equal(stillMissing.pending.state, 'degraded');
    assert.deepEqual(stillMissing.pending.error_codes, ['RECENT_SYNC_ATTEMPT_OVERDUE']);
    const cadenceRecovered = prepareReportSyncAlert(row({ alert_state: delivered, recent_attempt_overdue: 0 }), new Date(+now + 3600000), uuid);
    assert.equal(cadenceRecovered.pending.state, 'degraded', 'recent attempt recovery must not claim source/data recovery');
    const manyErrors = prepareReportSyncAlert(row({ recent_attempt_overdue: 1, error_codes: Array.from({ length: 20 }, (_, index) => `A_ERROR_${index}`) }), now, uuid);
    assert.equal(manyErrors.pending.error_codes.length, 8);
    assert.ok(manyErrors.pending.error_codes.includes('RECENT_SYNC_ATTEMPT_OVERDUE'), 'bounded labels must retain the new cadence failure');
});

test('ack must be exactly 200 with matching event ID; redirects/errors/oversized bodies retry without raw error leaks', async () => {
    const payload = prepareReportSyncAlert(row(), now, uuid).pending;
    const request = async response => deliverReportSyncAlert(payload, { url: 'https://example.invalid/private', fetchImpl: async (_url, options) => {
        assert.equal(options.redirect, 'error'); assert.deepEqual(JSON.parse(options.body), payload); return response;
    } });
    assert.equal(await request(new Response(JSON.stringify({ accepted: true, event_id: uuid() }), { status: 200 })), true);
    for (const response of [new Response('{}'), new Response(JSON.stringify({ accepted: true, event_id: 'wrong' })), new Response('x'.repeat(5000)), new Response('{}', { status: 500 })]) assert.equal(await request(response), false);
    assert.equal(await deliverReportSyncAlert(payload, { url: 'https://example.invalid/private', fetchImpl: async () => { throw new Error('secret URL'); } }), false);
});

test('configuration reveals flags only and disabled service does not connect', async () => {
    const env = { REPORT_SYNC_ALERTS_ENABLED: '1', REPORT_SYNC_ALERT_WEBHOOK_URL: 'https://example.invalid/private-token' };
    const value = getReportSyncAlertConfiguration(env);
    assert.deepEqual(value, { configured: true, enabled: true, channel: 'webhook', deliverySemantics: 'at-least-once' });
    assert.doesNotMatch(JSON.stringify(value), /private-token/);
    assert.equal(getReportSyncAlertConfiguration({ REPORT_SYNC_ALERT_WEBHOOK_URL: 'http://localhost' }).configured, false);
    assert.equal((await runReportSyncAlerts({ env: {}, db: { connect: () => { throw new Error('must not connect'); } } })).state, 'not_configured');
});

test('delivery diagnostic uses a read-only bounded snapshot and missing storage stays unknown', async () => {
    const queries=[];let released=false;
    const db={connect:async()=>({query:async(sql)=>{queries.push(sql);return{rows:sql.includes('pg_attribute')?[{ready:false}]:[]};},release:()=>{released=true;}})};
    assert.deepEqual(await getReportSyncAlertDeliveryStatus({db}),{state:'storage_not_configured',pending:null,failed:null,delivered:null,lastDeliveredAt:null,oldestPendingAt:null});
    assert.equal(queries[0],'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    assert.ok(queries.some(sql=>sql.includes("statement_timeout='5s'")));
    assert.ok(queries.some(sql=>sql.includes("lock_timeout='2s'")));
    assert.equal(queries.at(-1),'ROLLBACK');assert.equal(released,true);
    assert.ok(queries.every(sql=>!/\b(INSERT|UPDATE|DELETE|CREATE|ALTER)\b/.test(sql)));
});
