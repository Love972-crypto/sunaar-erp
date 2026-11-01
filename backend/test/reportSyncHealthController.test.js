import test, { mock, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';

let requested, deliveryFailure = false;
mock.module('../src/services/reportSyncHealth.service.js', { namedExports: {
    getReportSyncHealth: async range => { requested = range; return { branches: [], summary: {} }; },
} });
mock.module('../src/services/reportSyncJobs.service.js', { namedExports: {
    getSyncControlStatus: async () => ({ rows: [] }),
} });
mock.module('../src/services/reportSyncAlerts.service.js', { namedExports: {
    getReportSyncAlertConfiguration: () => ({ enabled: true, configured: true, channel: 'webhook' }),
    getReportSyncAlertDeliveryStatus: async () => {
        if (deliveryFailure) throw new Error('private connection details');
        return { state: 'ready', pending: 1, delivered: 2, failed: 0, lastDeliveredAt: null, oldestPendingAt: null };
    },
} });
const { reportSyncHealth } = await import('../src/controllers/reportSyncHealth.controller.js');
const keys = ['REPORT_VERIFIED_SYNC_ENABLED','REPORT_SOURCE_URL','REPORT_SOURCE_TOKEN','REPORT_SOURCE_ID','REPORT_SOURCE_EPOCH','DISABLE_CRONS','DISABLE_OBSERVED_REPORT_RECOVERY'];
const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
beforeEach(() => { keys.forEach(k => delete process.env[k]); deliveryFailure = false; });
after(() => { for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });
const run = async (query = {}) => {
    let result; await reportSyncHealth({ query }, { json: body => { result = body; } }); return result;
};

test('admin health defaults include today and disclose partial recovery plus webhook delivery', async () => {
    const result = await run();
    assert.equal(requested.to, new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()));
    assert.equal((Date.parse(requested.to) - Date.parse(requested.from)) / 86400000, 29);
    assert.equal(result.sourceAdapter.state, 'legacy_observed_only'); assert.equal(result.verificationState, 'unverified');
    assert.equal(result.alerts.deliveryStatus.pending, 1); assert.equal(result.sourceAdapter.verifiedPublicationEnabled, false);
});
test('authority flag with missing configuration never reports live verification or legacy fallback', async () => {
    process.env.REPORT_VERIFIED_SYNC_ENABLED = '1'; const result = await run();
    assert.equal(result.sourceAdapter.state, 'authoritative_configuration_missing');
    assert.equal(result.sourceAdapter.livePublicationEnabled, false); assert.equal(result.sourceAdapter.observedRecoveryEnabled, false);
});
test('valid source config remains disabled with crons stopped and no secret values escape', async () => {
    Object.assign(process.env, { REPORT_VERIFIED_SYNC_ENABLED: '1', REPORT_SOURCE_URL: 'https://private-source.example.test',
        REPORT_SOURCE_TOKEN: 'private-token-do-not-print', REPORT_SOURCE_ID: 'fixture', REPORT_SOURCE_EPOCH: 'e1', DISABLE_CRONS: '1' });
    const result = await run({ from: '2026-10-01', to: '2026-10-31' });
    assert.deepEqual(requested, { from: '2026-10-01', to: '2026-10-31' }); assert.equal(result.sourceAdapter.authoritativeConfigured, true);
    assert.equal(result.sourceAdapter.livePublicationEnabled, false); assert.equal(result.alerts.schedulerEnabled, false);
    assert.ok(!JSON.stringify(result).includes('private-'));
});
test('delivery status failure stays unknown while financial health remains readable', async () => {
    deliveryFailure = true; const result = await run();
    assert.equal(result.alerts.deliveryStatus.state, 'unavailable'); assert.equal(result.alerts.deliveryStatus.delivered, null);
    assert.ok(!JSON.stringify(result).includes('private'));
});
