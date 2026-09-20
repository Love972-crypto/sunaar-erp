import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
const require = createRequire(import.meta.url);
const root = process.env.SUNAAR_QA_NODE_MODULES;
const { chromium } = require(root ? path.join(root, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const report = { syntheticOnly: true, checks: [], failures: [], pageErrors: [] };
await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const turn = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const pulse = id => ({ sessionId: id, activeSeconds: 0, acceptedSeconds: 0, lastPositionSeconds: 0, status: 'open' });
try {
    for (const scenario of ['stale-heartbeat-error', 'stale-end-chain', 'stale-end-response', 'delayed-start-navigation', 'same-resource-retry-end']) {
        const context = await browser.newContext();
        await context.route('**/*', route => {
            const url = new URL(route.request().url());
            return url.origin !== new URL(base).origin || url.pathname.startsWith('/api/') ? route.abort() : route.continue();
        });
        const page = await context.newPage();
        page.on('pageerror', error => report.pageErrors.push(error.message));
        const calls = () => page.evaluate(() => window.trainingLifecycleFixture.calls());
        const awaitCall = async (kind, id, after = -1) => {
            await page.waitForFunction(({ kind, id, after }) => window.trainingLifecycleFixture?.calls().some(c => c.index > after && c.kind === kind && Number(c.id) === id), { kind, id, after });
            return (await calls()).find(c => c.index > after && c.kind === kind && Number(c.id) === id);
        };
        try {
            await page.goto(`${base}/test/fixtures/training-engagement.html`);
            const startA = await awaitCall('start', 1);
            if (scenario === 'delayed-start-navigation') {
                await page.evaluate(() => window.trainingLifecycleFixture.move(2));
                const startB = await awaitCall('start', 2);
                await page.evaluate(index => window.trainingLifecycleFixture.resolve(index, { sessionId: 202, startedAt: '2026-09-14T00:00:00Z' }), startB.index);
                await page.getByTestId('status').filter({ hasText: /^tracking$/ }).waitFor();
                await page.evaluate(index => {
                    window.trainingLifecycleFixture.failKeepalive();
                    window.trainingLifecycleFixture.resolve(index, { sessionId: 101, startedAt: '2026-09-14T00:00:00Z' });
                }, startA.index);
                await awaitCall('keepalive', 101); await turn(page);
                assert.equal(await page.getByTestId('status').textContent(), 'tracking');
                assert.ok((await calls()).every(c => !(Number(c.id) === 202 && ['heartbeat', 'end', 'keepalive'].includes(c.kind))));
                report.checks.push(scenario); continue;
            }
            await page.evaluate(index => window.trainingLifecycleFixture.resolve(index, { sessionId: 101, startedAt: '2026-09-14T00:00:00Z' }), startA.index);
            await page.getByTestId('status').filter({ hasText: /^tracking$/ }).waitFor();
            await page.evaluate(ending => ending ? window.trainingLifecycleFixture.end('completed') : window.trainingLifecycleFixture.flush(), scenario === 'stale-end-response');
            const oldHeartbeat = await awaitCall(scenario === 'stale-end-response' ? 'end' : 'heartbeat', 101);
            if (scenario === 'same-resource-retry-end') {
                await page.evaluate(index => window.trainingLifecycleFixture.reject(index), oldHeartbeat.index);
                await page.getByTestId('status').filter({ hasText: /^error$/ }).waitFor();
                await page.evaluate(() => window.trainingLifecycleFixture.flush());
                const retry = await awaitCall('heartbeat', 101, oldHeartbeat.index);
                assert.deepEqual(retry.payload, oldHeartbeat.payload, 'Retry preserves sequence and recorded delta');
                await page.evaluate(({ index, data }) => window.trainingLifecycleFixture.resolve(index, data), { index: retry.index, data: pulse(101) });
                await page.getByTestId('status').filter({ hasText: /^tracking$/ }).waitFor();
                await page.evaluate(() => window.trainingLifecycleFixture.end('completed'));
                const ending = await awaitCall('end', 101);
                assert.equal(ending.payload.sequence, 2); assert.equal(ending.payload.endReason, 'completed');
                await page.evaluate(({ index, data }) => window.trainingLifecycleFixture.resolve(index, data), { index: ending.index, data: { ...pulse(101), status: 'ended', endReason: 'completed', endedAt: '2026-09-14T00:00:30Z' } });
                await page.getByTestId('status').filter({ hasText: /^ended$/ }).waitFor();
                report.checks.push(scenario); continue;
            }
            if (scenario === 'stale-end-chain') {
                await page.evaluate(() => window.trainingLifecycleFixture.end('completed'));
                await turn(page);
            }
            await page.evaluate(() => window.trainingLifecycleFixture.move(2));
            const startB = await awaitCall('start', 2);
            await page.evaluate(index => window.trainingLifecycleFixture.resolve(index, { sessionId: 202, startedAt: '2026-09-14T00:00:00Z' }), startB.index);
            await page.getByTestId('status').filter({ hasText: /^tracking$/ }).waitFor();
            if (scenario === 'stale-heartbeat-error') await page.evaluate(index => window.trainingLifecycleFixture.reject(index), oldHeartbeat.index);
            else await page.evaluate(({ index, data }) => window.trainingLifecycleFixture.resolve(index, data), { index: oldHeartbeat.index,
                data: scenario === 'stale-end-response' ? { ...pulse(101), status: 'timeout', endReason: 'timeout', endedAt: '2026-09-14T00:00:30Z' } : pulse(101) });
            await turn(page);
            assert.equal(await page.getByTestId('status').textContent(), 'tracking', 'Old resource failure must not change new resource status');
            assert.equal(await page.getByTestId('error').textContent(), '', 'Old resource failure must not appear in the new resource');
            assert.ok((await calls()).every(c => !(Number(c.id) === 202 && ['heartbeat', 'end'].includes(c.kind))), 'An old end chain must not issue work for the new session');
            report.checks.push(scenario);
        } catch (error) { report.failures.push({ scenario, message: error.message, calls: await calls().catch(() => []) }); }
        finally { await context.close(); }
    }
} finally {
    await browser.close();
    await fs.writeFile(evidenceDir('training-engagement-browser.json'), JSON.stringify(report, null, 2));
}
if (report.failures.length || report.pageErrors.length) throw new Error(JSON.stringify(report));
console.log(JSON.stringify(report));
