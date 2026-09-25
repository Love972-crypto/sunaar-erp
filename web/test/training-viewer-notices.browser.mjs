/* Training viewer notices (W10-05 follow-up 3, U230).
 *
 * Both notices are anvatrix info Banners (batch 18). The Viewing activity
 * notice states how video time is recorded; the one-line Captions note
 * 'Captions are not available for this video.' hugs its text instead of
 * carrying reserved empty lines. Checked on /training/<id> for a video at
 * 360 and 1440. (The pre-batch-18 2/4-line min-height reserve on the old
 * .training-tracking-notice copy is retired with that design.)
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
import { phoneSweep } from './helpers/phone-sweep.mjs';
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
    const seedSession = (user) => {
        localStorage.setItem('sunaar.token', 'synthetic-viewer-notices-token');
        localStorage.setItem('sunaar.user', JSON.stringify(user));
    };
    await context.addInitScript(seedSession, actor);
    const answer = async (route) => {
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
    };
    await context.route('**/*', answer);

    page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));

    /* Each notice's body: its text, any reserved min-height, its box and its rendered text height. */
    const measure = () => page.evaluate(() => {
        const banner = (title) => [...document.querySelectorAll('.ax-training-viewer .ax-banner')]
            .find((node) => node.querySelector('.ax-banner-title')?.textContent.trim() === title);
        const read = (title) => {
            const body = banner(title).querySelector('.ax-banner-body');
            const style = getComputedStyle(body);
            const box = body.getBoundingClientRect();
            /* Rendered text lines, independent of any min-height. */
            const range = document.createRange();
            range.selectNodeContents(body);
            const textHeight = range.getBoundingClientRect().height;
            return { text: body.textContent.trim(), minHeight: style.minHeight, height: box.height, textHeight, lineHeight: parseFloat(style.lineHeight) };
        };
        return { activity: read('Viewing activity'), captions: read('Captions') };
    });

    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/training/1?qa=${width}`);
        await page.getByText('Captions are not available for this video.', { exact: true }).waitFor();
        await page.locator('.ax-training-viewer .ax-banner-title', { hasText: /^Viewing activity$/ }).waitFor();
        await page.evaluate(async () => { await document.fonts.ready; });
        const result = await measure();
        // Retired: pre-batch-18 design (the activity copy's 4-line phone / 2-line 48rem min-height reserve).
        assert.equal(result.activity.text, 'Active watch time is recorded only while this video is playing and this window is active.',
            `${width}: the Viewing activity notice states how video time is recorded`);
        assert.equal(result.captions.text, 'Captions are not available for this video.');
        assert.ok(['0px', 'auto'].includes(result.captions.minHeight),
            `${width}: the Captions note must carry no reserve, got ${result.captions.minHeight}`);
        /* The box is exactly its rendered text lines (glyph height is below the line box, so compare whole lines). */
        const captionLines = Math.max(1, Math.round(result.captions.height / result.captions.lineHeight));
        assert.ok(Math.abs(result.captions.height - captionLines * result.captions.lineHeight) <= 1 && result.captions.textHeight > (captionLines - 1) * result.captions.lineHeight,
            `${width}: the Captions note hugs its text (${result.captions.height}px box, ${result.captions.textHeight}px text, ${result.captions.lineHeight}px lines)`);
        assert.ok(result.captions.height <= result.captions.lineHeight * 2 + 1,
            `${width}: the one-line captions note carries no empty lines (${result.captions.height}px, line ${result.captions.lineHeight}px)`);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${width}: page overflow`);
        report.checks.push({ width, ...result });
        if (evidenceDir) {
            await fs.mkdir(evidenceDir, { recursive: true });
            await page.screenshot({ path: path.join(evidenceDir, `training-viewer-notices-${width}.png`), fullPage: true, timeout: 45000 });
        }
    }

    /* Phone layout (owner 24-Sep-2026): the video viewer with both notices on
       a touch phone at 360 / 390 / 430. */
    report.phoneLayout = [];
    await phoneSweep(browser, {
        name: 'training-viewer-notices', output: evidenceDir || undefined, results: report.phoneLayout,
        prepare: async (phoneContext) => { await phoneContext.addInitScript(seedSession, actor); await phoneContext.route('**/*', answer); },
        onPage: (phone) => phone.on('pageerror', (error) => report.pageErrors.push(error.message)),
        states: [{ label: 'video notices', open: async (phone, width) => {
            await phone.goto(`${base}/training/1?phone=${width}`);
            await phone.getByText('Captions are not available for this video.', { exact: true }).waitFor();
        } }],
    });
    report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });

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
