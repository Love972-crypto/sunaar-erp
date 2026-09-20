/* Training viewer notices (W10-05 follow-up 3, U230).
 *
 * The Viewing activity notice reserves room for its copy (4 lines on phones,
 * 2 from 48rem) so the page does not jump when the copy changes. The Captions
 * note reuses the same .training-tracking-notice__copy markup, so the reserve
 * must be scoped to the activity notice: the one-line 'Captions are not
 * available for this video.' hugs its text instead of carrying 2-4 lines of
 * empty space. Checked on /training/<id> for a video at 360 and 1440.
 *
 * Fixture-only: every /api call is answered with synthetic data from this file
 * (a synthetic 1 s WebM, no caption file) and every other origin is aborted.
 * Writes: answerLiveEvents answers only POST /api/events/ticket; the viewer's
 * own media ticket and viewing-session writes are answered as simulated
 * writes; any other non-GET is recorded in unexpectedWrites and fails the run.
 *
 * Run against a Vite started with SUNAAR_QA_FIXTURE=1 (never port 5174). The
 * viewer's keepalive POST /api/training/sessions/:id/end fires while a page
 * unloads, where context.route cannot intercept it; fixture mode points the
 * Vite proxy at a dead port, and assertFixtureServer refuses to launch a
 * browser against any server that does not report it (U121).
 *   SUNAAR_QA_NODE_MODULES=<dir with playwright> SUNAAR_QA_BASE=http://127.0.0.1:5426 \
 *     node web/test/training-viewer-notices.browser.mjs
 * Evidence (JSON + 360/1440 screenshots) goes to SUNAAR_QA_EVIDENCE_DIR when set.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents, liveEventsStats } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { clearStaleFailure } from './helpers/evidenceDir.mjs';

// The same committed synthetic flat-colour VP8 WebM as training-viewer.browser.mjs
// (1 s, 160x90, 619 bytes): no provider media and no customer content.
const SYNTHETIC_WEBM_BASE64 = 'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAI7EU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHGTbuMU6uEElTDZ1OsggETTbuMU6uEHFO7a1OsggIl7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBNgIRMYXZmV0GETGF2ZkSJiECPQAAAAAAAFlSua8iuAQAAAAAAAD/XgQFzxYgAAAAAAAAAAZyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhAvrwgDgkLCBoLqBWpqBAlWwhFW5gQESVMNn0HNzzWPAi2PFiAAAAAAAAAABZ8iYRaOHRU5DT0RFUkSHi0xhdmMgbGlidnB4Z8ihRaOIRFVSQVRJT05Eh5MwMDowMDowMS4wMDAwMDAwMDAAH0O2dUC354EAo8qBAACAcAUAnQEqoABaAABHCIWFiIWEiAICAnTyQOgsaqk13EOqpNdxDqqTXcQ6qk13EOqpNdxDpgD+/pR/kYaNf/kGP9DX+Cu7AKOYgQDIABECAAEQEAAYABhYL/QACICBAAAAo5iBAZAAEQIAARAQABgAGFgv9AAIgIEAAACjmIECWAARAgABEBAAGAAYWC/0AAiAgQAAAKOYgQMgABECAAEQEAAYABhYL/QACICBAAAAHFO7a5G7j7OBALeK94EB8YIBaPCBAw==';
const videoBytes = Buffer.from(SYNTHETIC_WEBM_BASE64, 'base64');

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5426';
const evidenceDir = process.env.SUNAAR_QA_EVIDENCE_DIR || '';
clearStaleFailure(evidenceDir, 'training-viewer-notices-failure.png');

const actor = { id: 999996, account_type: 'admin', role: 'super_admin', full_name: 'Synthetic Viewer', branch_ids: [7] };
const resource = (id) => ({ id, title: `Synthetic video ${id}`, topic: '', description: 'Synthetic training video for layout verification.',
    resourceType: 'video', durationSeconds: 1, status: 'published' });
const report = { fixtureOnly: true, checks: [], pageErrors: [], blockedExternal: [], simulatedWrites: [], unexpectedWrites: [] };
const sessions = new Map();

await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
let page;
try {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    await context.addInitScript((user) => {
        localStorage.setItem('sunaar.token', 'synthetic-viewer-notices-token');
        localStorage.setItem('sunaar.user', JSON.stringify(user));
    }, actor);
    await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        const endpoint = url.pathname;
        if (url.origin !== new URL(base).origin) { report.blockedExternal.push(url.origin); return route.abort(); }
        if (!endpoint.startsWith('/api/')) return route.continue();
        const live = answerLiveEvents(route);
        if (live) return live;
        const method = request.method();
        if (endpoint === '/api/auth/me') return route.fulfill({ json: { user: actor } });
        const sourceMatch = endpoint.match(/^\/api\/training\/resources\/(\d+)$/);
        if (sourceMatch && method === 'GET') return route.fulfill({ json: { data: resource(Number(sourceMatch[1])) } });
        if (/^\/api\/training\/resources\/\d+\/media-ticket$/.test(endpoint) && method === 'POST') {
            report.simulatedWrites.push({ method, endpoint: endpoint.replace(/\d+/g, ':id') });
            return route.fulfill({ json: { data: { url: '/api/training/media/synthetic-token', expiresAt: new Date(Date.now() + 3_600_000).toISOString() } } });
        }
        if (endpoint === '/api/training/media/synthetic-token') {
            return route.fulfill({ contentType: 'video/webm', body: videoBytes }).catch(() => {});
        }
        const start = endpoint.match(/^\/api\/training\/resources\/(\d+)\/sessions$/);
        const pulse = endpoint.match(/^\/api\/training\/sessions\/(\d+)\/(heartbeat|end)$/);
        const sessionWrite = (start && method === 'POST')
            || (pulse && (pulse[2] === 'heartbeat' ? method === 'PATCH' : method === 'POST'));
        if (sessionWrite) {
            const body = request.postDataJSON() || {};
            report.simulatedWrites.push({ method, endpoint: endpoint.replace(/\d+/g, ':id') });
            if (start) {
                const id = 8000 + sessions.size;
                const row = { sessionId: id, resourceId: Number(start[1]), clientStartKey: body.client_start_key, startedAt: new Date().toISOString(),
                    acknowledgedSequence: null, lastSequence: 0, activeSeconds: 0, acceptedSeconds: 0, lastPositionSeconds: 0, status: 'open' };
                sessions.set(id, row);
                return route.fulfill({ json: { data: row } });
            }
            const previous = sessions.get(Number(pulse[1])) || { sessionId: Number(pulse[1]) };
            const data = { ...previous, acknowledgedSequence: body.sequence, lastSequence: body.sequence, acceptedSeconds: 0,
                ...(pulse[2] === 'end' ? { status: 'ended', endedAt: new Date().toISOString(), endReason: body.endReason || 'navigation' } : {}) };
            sessions.set(Number(pulse[1]), data);
            return route.fulfill({ json: { data } });
        }
        if (method !== 'GET' && method !== 'HEAD') {
            report.unexpectedWrites.push({ method, endpoint });
            return route.fulfill({ status: 405, json: { message: 'Unexpected write in a fixture run' } });
        }
        return route.fulfill({ status: 503, json: { message: 'Synthetic unrelated source unavailable' } });
    });

    page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));

    /* The reserve each notice's first paragraph carries, the reserve the
       design asks for at this width (resolved in the page), and one line. */
    const measure = () => page.evaluate(() => {
        const root = document.querySelector('.training-viewer-page');
        const lines = window.matchMedia('(min-width: 48rem)').matches ? 2 : 4;
        const probe = document.createElement('div');
        probe.style.minHeight = `calc(var(--fs-body-sm) * var(--lh-body) * ${lines})`;
        probe.style.lineHeight = 'var(--lh-body)';
        probe.style.fontSize = 'var(--fs-body-sm)';
        root.appendChild(probe);
        const reserve = parseFloat(getComputedStyle(probe).minHeight);
        probe.remove();
        const read = (selector) => {
            const paragraph = document.querySelector(selector);
            const style = getComputedStyle(paragraph);
            const lineHeight = parseFloat(style.lineHeight);
            const box = paragraph.getBoundingClientRect();
            /* Rendered text lines, independent of any min-height. */
            const range = document.createRange();
            range.selectNodeContents(paragraph);
            const textHeight = range.getBoundingClientRect().height;
            return { text: paragraph.textContent.trim(), minHeight: style.minHeight, height: box.height, textHeight, lineHeight };
        };
        return {
            lines,
            reserve,
            activity: read('.training-tracking-notice[aria-label="Viewing activity notice"] .training-tracking-notice__copy > p:first-of-type'),
            captions: read('.training-captions-note .training-tracking-notice__copy > p:first-of-type'),
        };
    });

    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/training/1?qa=${width}`);
        await page.getByText('Captions are not available for this video.', { exact: true }).waitFor();
        await page.locator('.training-tracking-notice[aria-label="Viewing activity notice"]').waitFor();
        await page.evaluate(async () => { await document.fonts.ready; });
        const result = await measure();
        assert.ok(result.reserve > 0, `${width}: the design reserve resolves to a height`);
        assert.equal(parseFloat(result.activity.minHeight), result.reserve,
            `${width}: the Viewing activity notice keeps its ${result.lines}-line reserve`);
        assert.ok(result.activity.height >= result.reserve - 0.5, `${width}: the activity copy box is at least its reserve`);
        assert.equal(result.captions.text, 'Captions are not available for this video.');
        assert.ok(['0px', 'auto'].includes(result.captions.minHeight),
            `${width}: the Captions note must carry no reserve, got ${result.captions.minHeight}`);
        assert.ok(Math.abs(result.captions.height - result.captions.textHeight) <= 1,
            `${width}: the Captions note hugs its text (${result.captions.height}px box, ${result.captions.textHeight}px text)`);
        assert.ok(result.captions.height < result.reserve - 0.5,
            `${width}: the captions note (${result.captions.height}px) is shorter than the activity reserve (${result.reserve}px)`);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${width}: page overflow`);
        report.checks.push({ width, ...result });
        if (evidenceDir) {
            await fs.mkdir(evidenceDir, { recursive: true });
            await page.screenshot({ path: path.join(evidenceDir, `training-viewer-notices-${width}.png`), fullPage: true, timeout: 45000 });
        }
    }

    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.blockedExternal, []);
    assert.deepEqual(report.unexpectedWrites, [], 'only the ticket POST and the viewer writes under test are allowed');
    report.liveEvents = { ...liveEventsStats };
} catch (error) {
    report.failure = error.message;
    if (page) {
        report.failureBody = (await page.locator('body').innerText().catch(() => 'Unavailable')).slice(0, 4000);
        if (evidenceDir) {
            await fs.mkdir(evidenceDir, { recursive: true });
            await page.screenshot({ path: path.join(evidenceDir, 'training-viewer-notices-failure.png'), fullPage: true }).catch(() => {});
        }
    }
    throw error;
} finally {
    if (evidenceDir) {
        await fs.mkdir(evidenceDir, { recursive: true });
        await fs.writeFile(path.join(evidenceDir, 'training-viewer-notices-browser.json'), JSON.stringify(report, null, 2));
    }
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors, unexpectedWrites: report.unexpectedWrites, liveEvents: report.liveEvents }, null, 2));
