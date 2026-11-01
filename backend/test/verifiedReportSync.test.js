import test from 'node:test';
import assert from 'node:assert/strict';
import { createVerifiedReportWorker } from '../src/services/verifiedReportSync.service.js';

const fixture = ({ count = 8, offline = new Set(), current = false } = {}) => {
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const jobs = Array.from({ length: count }, (_, index) => ({ id: index + 1, branch_id: index + 1,
        pipeline: index % 2 ? 'kitty' : 'sales', window_start: current ? day : '2026-01-01',
        window_end: current ? day : '2026-01-01', lease_token: `lease-${index}`, lease_generation: 2,
        last_verified_proof: { fixture: index } }));
    const events = [], published = [], failures = [], claims = [], sourceStates = [];
    let active = 0, maxActive = 0, caches = 0;
    const deps = {
        enabled: () => true,
        loadConfig: () => ({ sourceId: 'fixture-source', concurrency: 4 }),
        createAdapter: () => adapter,
        recordSourceState: async code => { sourceStates.push(code); events.push('source-state'); },
        discover: async input => { assert.equal(input.limit, 500); assert.equal(input.source.capabilitiesVerified, true); events.push('discover'); return { fixture: true }; },
        prepare: async job => { events.push(`prepare:${job.id}`); },
        loadContext: async job => ({ request: { branchId: job.branch_id }, configuration: { fixture: job.id }, baseConfigRevision: 'base' }),
        queue: {
            recoverExpiredLeases: async () => { events.push('recover'); },
            claimJob: async options => { claims.push(options); return jobs.shift() || null; },
            renewLease: async () => ({ renewed: true }),
            finishAttempt: async input => {
                if (input.outcome !== 'verified') { failures.push(input); return { outcome: input.outcome }; }
                await input.persist({ transaction: 'owned-by-queue' });
                return { outcome: current ? 'snapshot_verified' : 'verified' };
            },
        },
        publishers: Object.fromEntries(['sales', 'kitty'].map(pipeline => [pipeline, async (client, proof, options) => {
            assert.equal(client.transaction, 'owned-by-queue'); assert.equal(options.baseConfigRevision, 'base');
            assert.equal(options.expectedScope.branchId, proof.branchId); assert.ok(Number.isFinite(Date.parse(options.sourceStartedAt)));
            published.push({ pipeline, proof }); return { rowCount: 1 };
        }])),
        bustCaches: () => { caches++; },
    };
    const adapter = {
        capabilities: async () => { events.push('capabilities'); return { capabilitiesVerified: true }; },
        snapshot: async input => {
            assert.equal(input.request.branchId, input.configuration.fixture);
            assert.equal(input.previousProof.fixture, input.request.branchId - 1);
            active++; maxActive = Math.max(maxActive, active);
            try {
                await new Promise(resolve => setTimeout(resolve, 1));
                if (offline.has(input.request.branchId)) throw Object.assign(new Error('private source address'), { code: 'REPORT_SOURCE_UNAVAILABLE' });
                return { branchId: input.request.branchId };
            } finally { active--; }
        },
    };
    return { deps, adapter, jobs, events, published, failures, claims, sourceStates,
        run: options => createVerifiedReportWorker(deps)(options),
        get maxActive() { return maxActive; }, get caches() { return caches; }, get active() { return active; } };
};

test('500 showroom jobs run with four bounded source reads and isolated offline retries', async () => {
    const f = fixture({ count: 500, offline: new Set(Array.from({ length: 50 }, (_, i) => i * 10 + 1)) });
    const result = await f.run();
    assert.equal(result.claimed, 500); assert.equal(result.verified, 450); assert.equal(result.failed, 50);
    assert.equal(f.published.length, 450); assert.equal(f.maxActive, 4); assert.equal(f.active, 0); assert.equal(f.caches, 1);
    assert.deepEqual(f.events.slice(0, 4), ['capabilities', 'source-state', 'recover', 'discover']);
    assert.ok(f.claims.every(c => c.mode === 'live' && c.sourceId === 'fixture-source' && c.maxConcurrent === 4));
    assert.ok(f.failures.every(c => c.outcome === 'source_blocked' && c.retryAfterSeconds === 3600));
    assert.ok(!JSON.stringify(result).includes('private'));
});

test('disabled mode performs no source, discovery or queue work', async () => {
    const f = fixture(); f.deps.enabled = () => false;
    assert.deepEqual(await f.run(), { state: 'disabled' }); assert.deepEqual(f.events, []); assert.deepEqual(f.claims, []);
});

test('capability failure persists a sanitized incident before any claim or publication', async () => {
    const f = fixture(); f.adapter.capabilities = async () => { throw new Error('secret connection details'); };
    const result = await f.run();
    assert.deepEqual(result, { state: 'source_blocked', errorCode: 'REPORT_SYNC_FAILED' });
    assert.deepEqual(f.sourceStates, ['REPORT_SYNC_FAILED']); assert.equal(f.claims.length, 0); assert.equal(f.published.length, 0);
});

test('changed roster/configuration refuses source request and preserves a healthy peer', async () => {
    const f = fixture({ count: 2 }); const load = f.deps.loadContext;
    f.deps.loadContext = async job => {
        if (job.id === 1) throw Object.assign(new Error('config changed'), { code: 'REPORT_SYNC_CONFIGURATION_CHANGED' });
        return load(job);
    };
    const result = await f.run(); assert.equal(result.failed, 1); assert.equal(result.verified, 1);
    assert.equal(f.published[0].proof.branchId, 2); assert.equal(f.failures[0].errorCode, 'REPORT_SYNC_CONFIGURATION_CHANGED');
});

test('open windows are snapshots and source failures retry in five minutes', async () => {
    const f = fixture({ count: 3, current: true, offline: new Set([1]) }); const result = await f.run();
    assert.equal(result.snapshots, 2); assert.equal(result.verified, 0); assert.equal(f.failures[0].retryAfterSeconds, 300);
});

test('lost heartbeat forbids publication even when the source eventually responds', async t => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const f = fixture({ count: 1 });
    f.deps.queue.renewLease = async () => ({ renewed: false });
    f.adapter.snapshot = async input => { t.mock.timers.tick(30000); await Promise.resolve(); await Promise.resolve(); return { branchId: input.request.branchId }; };
    const result = await f.run(); assert.equal(result.failed, 1); assert.equal(f.published.length, 0);
    assert.equal(f.failures[0].errorCode, 'REPORT_SYNC_LEASE_LOST');
});

test('transaction publisher failure stays pending and does not invalidate healthy commits', async () => {
    const f = fixture({ count: 2 });
    f.deps.publishers.sales = async () => { throw Object.assign(new Error('hash conflict'), { code: 'SOURCE_READBACK_MISMATCH' }); };
    const result = await f.run(); assert.equal(result.failed, 1); assert.equal(result.verified, 1); assert.equal(f.caches, 1);
    assert.equal(f.failures[0].errorCode, 'SOURCE_READBACK_MISMATCH');
});

test('claim failure waits for remaining consumers; maxJobs is respected and cache failure does not undo commits', async () => {
    const f = fixture({ count: 20 }); const claim = f.deps.queue.claimJob; let calls = 0;
    f.deps.queue.claimJob = async input => { if (++calls === 1) throw Object.assign(new Error('database offline'), { code: 'ECONNRESET' }); return claim(input); };
    f.deps.bustCaches = () => { throw new Error('cache unavailable'); };
    const result = await f.run({ maxJobs: 5 });
    assert.equal(result.state, 'worker_error'); assert.equal(result.claimed, 4); assert.equal(f.active, 0);
    assert.equal(result.verified, 4); assert.equal(result.cacheRefreshPending, true); assert.equal(f.jobs.length, 16);
});
