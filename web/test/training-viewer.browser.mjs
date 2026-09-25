import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { phoneSweep } from './helpers/phone-sweep.mjs';
// Run against a Vite started with SUNAAR_QA_FIXTURE=1 (dead proxy, see web/vite.config.js):
// the viewer's keepalive /end beacon is not interceptable by context.route, so
// the fixture refuses to launch a browser unless GET /__sunaar_qa_mode confirms it.
// Evidence goes to SUNAAR_QA_EVIDENCE_DIR (default: the canonical evidence folder).
// fixtures/training-viewer-synthetic.webm: synthetic 1 s, 160x90, 5 fps flat-colour VP8 WebM (619 bytes). Generated once, offline:
// ffmpeg -f lavfi -i "color=c=0x244735:s=160x90:r=5:d=1" -c:v libvpx -b:v 20k -g 5 -auto-alt-ref 0
//        -pix_fmt yuv420p -an -fflags +bitexact -flags:v +bitexact -map_metadata -1 synthetic.webm
// No provider media, no customer content, no runtime encoder dependency.
const SYNTHETIC_WEBM_SHA256 = 'be62e46c6e8167d52963131dd8e4b0974cd0af6605246c78b301cfccb84c3660';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'training-viewer-failure.png');
const pdfBytes = await fs.readFile(new URL('./fixtures/training-viewer-two-pages.pdf', import.meta.url));
const evidence = { syntheticOnly: true, realPdfBytes: pdfBytes.length, widths: [], checks: [], sourceReads: [],
    simulatedSessionWrites: [], pageErrors: [], blockedExternal: [], unexpectedWrites: [] };
const finalOnly = process.env.SUNAAR_QA_VIEWER_FINAL_ONLY === '1';
if (finalOnly) {
    const previous = JSON.parse(await fs.readFile(path.join(output, 'training-viewer-browser.json'), 'utf8'));
    assert.deepEqual(previous.widths, [360, 390, 430, 768, 1024, 1280, 1440, 1920]);
    evidence.widths = previous.widths; evidence.checks = previous.checks.filter(check => typeof check === 'object' && check.width);
    evidence.priorFixtureFailure = previous.failure;
}
const actor = { id: 999997, account_type: 'admin', role: 'super_admin', full_name: 'Synthetic Viewer', branch_ids: [7] };
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { resolve, promise }; };
let metadataMode = 'success', documentMode = 'success', ticketMode = 'success', resourceType = 'pdf';
let videoMode = 'success', videoBytes, captionsMode = 'none', captionReads = 0;
const SYNTHETIC_VTT = ['WEBVTT', '', '00:00:00.000 --> 00:00:01.000', 'Synthetic caption cue', ''].join('\n');
let metadataGate, metadataReached, documentGate, documentReached, ticketGate, ticketReached;
let videoGate, videoReached;
const sessions = new Map(), starts = new Map();
const resource = id => ({ id, title: `Synthetic resource ${id} with a longer training title`, topic: '', description: 'Synthetic training material for media verification.',
    resourceType, durationSeconds: null, status: 'published' });
await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true }); let page;
try {
 const context = await browser.newContext({ reducedMotion: 'reduce' });
 const initScript = actor => {
    localStorage.setItem('sunaar.token', 'synthetic-viewer-token'); localStorage.setItem('sunaar.user', JSON.stringify(actor));
    const qa = { calls: [], gates: [], holdPage: null, failPage: null, mediaErrors: [] };
    document.addEventListener('error', event => {
        if (event.target instanceof HTMLVideoElement) qa.mediaErrors.push({ code: event.target.error?.code,
            message: event.target.error?.message, readyState: event.target.readyState, networkState: event.target.networkState });
    }, true);
    qa.release = () => { qa.holdPage = null; for (const release of qa.gates.splice(0)) release(); };
    // Only the local served test module is instrumented. PDF.js still parses and
    // renders the real fixture; this gate deterministically delays getPage.
    qa.load = (load, source) => {
        const task = load(source);
        return { set onProgress(handler) { task.onProgress = handler; }, destroy: () => task.destroy(),
            promise: task.promise.then(doc => {
                const getPage = doc.getPage.bind(doc);
                doc.getPage = async number => {
                    qa.calls.push({ url: source.url, page: number });
                    if (qa.failPage === number) throw new Error('Synthetic page render failed');
                    if (qa.holdPage === number) await new Promise(resolve => qa.gates.push(resolve));
                    return getPage(number);
                };
                return doc;
            }),
        };
    };
    window.__trainingPdfQA = qa;
 };
 await context.addInitScript(initScript, actor);
 const routeHandler = async route => {
    const request = route.request(), url = new URL(request.url()), endpoint = url.pathname;
    if (url.origin !== new URL(base).origin) { evidence.blockedExternal.push(url.origin); return route.abort(); }
    if (endpoint === '/src/pages/training/TrainingPdfViewer.jsx') {
        const response = await route.fetch(); const body = await response.text();
        assert.ok(body.includes('loadingTask = getDocument(source);'), 'instrument only the expected local PDF load call');
        return route.fulfill({ response, body: body.replace('loadingTask = getDocument(source);', 'loadingTask = window.__trainingPdfQA.load(getDocument, source);') });
    }
    if (!endpoint.startsWith('/api/')) return route.continue();
    /* The shell's stream-ticket POST (and its stream) is the only non-GET allowed; every other write is still recorded as unexpected. */
    const live = answerLiveEvents(route); if (live) return live;
    if (endpoint === '/api/auth/me') return route.fulfill({ json: { user: actor } });
    const sourceMatch = endpoint.match(/^\/api\/training\/resources\/(\d+)$/);
    if (sourceMatch && request.method() === 'GET') {
        const id = Number(sourceMatch[1]); const mode = metadataMode;
        const row = resource(id); evidence.sourceReads.push({ id, scope: [...actor.branch_ids] });
        if (mode === 'hold') { metadataReached?.resolve(); await metadataGate.promise; }
        if (mode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic resource unavailable' } });
        if (mode === 'malformed') return route.fulfill({ json: { data: {} } });
        if (mode === 'foreign') row.id += 10;
        return route.fulfill({ json: { data: row } }).catch(() => {});
    }
    if (/\/resources\/\d+\/document$/.test(endpoint)) {
        const mode = documentMode;
        if (mode === 'hold') { documentReached?.resolve(); await documentGate.promise; }
        if (mode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic document unavailable' } });
        if (mode === 'invalid') return route.fulfill({ contentType: 'application/pdf', body: 'This is not a PDF.' });
        return route.fulfill({ contentType: 'application/pdf', body: pdfBytes }).catch(() => {});
    }
    if (/\/resources\/\d+\/media-ticket$/.test(endpoint)) {
        const mode = ticketMode; if (mode === 'hold') { ticketReached?.resolve(); await ticketGate.promise; }
        if (mode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic video source unavailable' } });
        const expiry = new Date(Date.now() + (mode === 'expired' ? -60000 : 3600000)).toISOString();
        /* U228: with captionsMode 'on' the ticket also carries a caption file on the ticketed media endpoint. */
        const captions = captionsMode === 'on' ? { captions: { url: '/api/training/media/synthetic-caption-token', srclang: 'en', label: 'English' } } : {};
        return route.fulfill({ json: { data: { url: mode === 'foreign' ? 'https://foreign.invalid/video' : '/api/training/media/synthetic-token', expiresAt: expiry, ...captions } } }).catch(() => {});
    }
    if (endpoint === '/api/training/media/synthetic-caption-token') {
        captionReads += 1;
        return route.fulfill({ contentType: 'text/vtt', body: SYNTHETIC_VTT }).catch(() => {});
    }
    if (endpoint === '/api/training/media/synthetic-token') {
        if (videoMode === 'hold') { videoReached?.resolve(); await videoGate.promise; }
        return route.fulfill({ contentType: 'video/webm', body: videoBytes || Buffer.alloc(0) }).catch(() => {});
    }
    const start = endpoint.match(/\/resources\/(\d+)\/sessions$/);
    const pulse = endpoint.match(/\/sessions\/(\d+)\/(heartbeat|end)$/);
    if (start || pulse) {
        const body = request.postDataJSON() || {}; evidence.simulatedSessionWrites.push({ endpoint, sequence: body.sequence });
        if (start) {
            const key = body.client_start_key;
            if (!starts.has(key)) { const id = 7000 + starts.size; starts.set(key, id); sessions.set(id, {
                sessionId: id, resourceId: Number(start[1]), clientStartKey: key, startedAt: new Date().toISOString(),
                acknowledgedSequence: null, lastSequence: 0, activeSeconds: 0, acceptedSeconds: 0, lastPositionSeconds: 0, status: 'open' }); }
            return route.fulfill({ json: { data: sessions.get(starts.get(key)) } });
        }
        const previous = sessions.get(Number(pulse[1]));
        const closed = pulse[2] === 'end';
        const data = { ...previous, acknowledgedSequence: body.sequence, lastSequence: body.sequence, acceptedSeconds: 0,
            ...(closed ? { status: 'ended', endedAt: new Date().toISOString(), endReason: body.endReason || 'navigation' } : {}) };
        sessions.set(Number(pulse[1]), data); return route.fulfill({ json: { data } });
    }
    /* PAGINATION_PAGE_SIZE is 50; the library rejects a page that echoes another size. */
    if (endpoint === '/api/training/resources') return route.fulfill({ json: { data: [resource(1)], pagination: { page: 1, perPage: 50, total: 1, pages: 1 } } });
    if (request.method() !== 'GET') evidence.unexpectedWrites.push(endpoint);
    return route.fulfill({ status: 503, json: { message: 'Synthetic unrelated source unavailable' } });
 };
 await context.route('**/*', routeHandler);
 page = await context.newPage(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(60000);
 // The viewer defers destroying a PDF load until its bytes settle, so a
 // cancelled load never terminates the pdf.js worker mid-fetch. Every page
 // error, 'Worker was terminated' included, fails the fixture.
 page.on('pageerror', error => { evidence.pageErrors.push(error.message); });
 const button = name => page.getByRole('button', { name, exact: true }).filter({ visible: true });
 const ready = (number = 1) => page.getByRole('img', { name: `Page ${number} of 2: Synthetic resource 1 with a longer training title`, exact: true }).waitFor();
 const stageHeight = () => page.locator('.ax-training-viewer__stage').evaluate(node => node.getBoundingClientRect().height);
 const loadFailure = () => page.locator('.ax-training-viewer__error .ax-banner-title', { hasText: /^Could not load resource$/ });
 const title = () => page.locator('.ax-training-viewer').getByRole('heading', { level: 1 });
 const captionsNote = () => page.locator('.ax-training-viewer .ax-banner').filter({ has: page.locator('.ax-banner-title', { hasText: /^Captions$/ }) });
 const turn = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
 const navigate = route => page.evaluate(route => { history.pushState({}, '', route); dispatchEvent(new PopStateEvent('popstate')); }, route);
 for (const width of (finalOnly ? [] : [360, 390, 430, 768, 1024, 1280, 1440, 1920])) {
    console.log(`Viewer/PDF ${width}`); await page.setViewportSize({ width, height: 900 });
    metadataMode = 'hold'; metadataGate = deferred(); metadataReached = deferred();
    await page.goto(`${base}/training/1?qa=${width}`); await metadataReached.promise;
    await page.locator('.ax-training-viewer__skeleton').waitFor(); const loading = await stageHeight();
    metadataMode = 'success'; metadataGate.resolve(); await ready();
    assert.equal(await stageHeight(), loading);
    await button('Next page').click(); await ready(2);
    const pixel = await page.locator('canvas').evaluate(canvas => Array.from(canvas.getContext('2d').getImageData(Math.floor(canvas.width/2), Math.floor(canvas.height/2), 1, 1).data));
    assert.ok(pixel[2] > pixel[0], 'Real second PDF page is blue, not old red page');
    await button('Zoom in').click(); await page.getByLabel('Zoom level', { exact: true }).filter({ hasText: '125%' }).waitFor(); await ready(2);
    await button('Zoom out').click(); await page.getByLabel('Zoom level', { exact: true }).filter({ hasText: 'Fit page' }).waitFor(); await ready(2);
    await button('Previous page').click(); await ready();
    assert.equal(await button('Previous page').isDisabled(), true);
    assert.ok(await page.locator('.training-pdf-viewer__viewport').evaluate(node => node.scrollWidth <= node.clientWidth + 1 && node.scrollHeight <= node.clientHeight + 1), `fit page ${width}`);
    documentMode = 'error'; await button('Reload resource').click(); await page.getByText('Could not display this document. Try loading it again.', { exact: true }).waitFor();
    const failed = await stageHeight(); assert.equal(failed, loading); assert.equal(await button('Next page').isDisabled(), true);
    assert.equal(await page.locator('.training-pdf-viewer__canvas').evaluate(node => getComputedStyle(node).display), 'none');
    documentMode = 'success'; await button('Try again').evaluate(node => { node.click(); node.click(); }); await ready();
    const targets = await page.locator('.ax-training-viewer .ax-btn').filter({ visible: true }).evaluateAll(nodes => nodes.map(node => ({ label: node.getAttribute('aria-label') || node.textContent.trim(), height: node.getBoundingClientRect().height })));
    // The >=44px touch-target rule is asserted below on a touch-emulating phone (anvatrix controls grow on a coarse pointer).
    await page.evaluate(async () => { await document.fonts.ready; scrollTo(0, 0); });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `page overflow ${width}`);
    if ([360, 1440].includes(width)) {
        await ready(); await turn(); await ready();
        await page.screenshot({ path: path.join(output, `training-viewer-${width}.png`), fullPage: true, timeout: 45000 });
    }
    evidence.widths.push(width); evidence.checks.push({ width, loading, failed, loaded: await stageHeight(), realTwoPagePdf: true, targets });
 }
 console.log('Viewer source/render ownership'); await page.setViewportSize({ width: 360, height: 900 });
 await page.goto(`${base}/training/1`); await ready();
 await page.evaluate(() => { window.__trainingPdfQA.holdPage = 2; }); await button('Next page').click();
 await page.getByText('Loading page 2 of 2', { exact: true }).waitFor();
 assert.equal(await page.locator('canvas').evaluate(node => getComputedStyle(node).display), 'none');
 assert.equal(await page.getByRole('img', { name: /Page 2/ }).count(), 0);
 await page.setViewportSize({ width: 430, height: 900 });
 await page.evaluate(() => window.__trainingPdfQA.release()); await ready(2);
 await button('Previous page').click(); await ready();
 await page.evaluate(() => { window.__trainingPdfQA.failPage = 2; }); await button('Next page').click();
 await page.getByText('Could not render this page. Try loading the document again.', { exact: true }).waitFor();
 assert.equal(await button('Zoom in').isDisabled(), true); await page.evaluate(() => { window.__trainingPdfQA.failPage = null; });
 await button('Try again').click(); await ready();
 documentMode = 'invalid'; await button('Reload resource').click(); await page.getByText('Could not display this document. Try loading it again.', { exact: true }).waitFor();
 documentMode = 'success'; await button('Try again').click(); await ready();
 // Committed synthetic WebM (fixtures/training-viewer-synthetic.webm). Headless
 // Chrome's MediaRecorder emitted a ~110-byte header-only file that could not be
 // demuxed, so the media route intercept now serves these fixed bytes.
 videoBytes = await fs.readFile(new URL('./fixtures/training-viewer-synthetic.webm', import.meta.url));
 assert.equal(createHash('sha256').update(videoBytes).digest('hex'), SYNTHETIC_WEBM_SHA256, 'Committed synthetic WebM is intact');
 evidence.videoBytes = videoBytes.length;
 await fs.writeFile(path.join(output, 'training-viewer-synthetic.webm'), videoBytes);
 evidence.videoBlobDecode = await page.evaluate(async bytes => {
    const video = document.createElement('video'); video.muted = true; video.preload = 'auto';
    const source = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'video/webm' }));
    video.src = source;
    const result = await new Promise(resolve => {
        const timer = setTimeout(() => resolve({ timeout: true, readyState: video.readyState }), 4000);
        video.oncanplay = () => { clearTimeout(timer); resolve({ valid: true, readyState: video.readyState }); };
        video.onerror = () => { clearTimeout(timer); resolve({ code: video.error?.code, message: video.error?.message }); };
        video.load();
    });
    video.removeAttribute('src'); video.load(); URL.revokeObjectURL(source); return result;
 }, [...videoBytes]);
 assert.equal(evidence.videoBlobDecode.valid, true, `Generated video decode: ${JSON.stringify(evidence.videoBlobDecode)}`);
 assert.ok(videoBytes.length > 0); resourceType = 'video'; videoMode = 'hold'; videoGate = deferred(); videoReached = deferred();
 await button('Reload resource').click(); await videoReached.promise; await page.getByText('Loading video', { exact: true }).waitFor();
 const videoHeight = await stageHeight(); videoMode = 'success'; videoGate.resolve();
 await page.waitForFunction(() => document.querySelector('video')?.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA);
 await page.getByText('Loading video', { exact: true }).waitFor({ state: 'hidden' });
 await page.locator('video').evaluate(video => video.dispatchEvent(new Event('waiting')));
 await page.getByText('Buffering video', { exact: true }).waitFor();
 await page.locator('video').evaluate(video => video.dispatchEvent(new Event('canplay')));
 await page.getByText('Buffering video', { exact: true }).waitFor({ state: 'hidden' });
 await page.locator('video').evaluate(video => video.dispatchEvent(new Event('error')));
 await loadFailure().waitFor(); assert.equal(await stageHeight(), videoHeight);
 resourceType = 'pdf'; await button('Try again').click(); await ready();
 for (const invalid of ['malformed', 'foreign']) {
    metadataMode = invalid; const previous = evidence.simulatedSessionWrites.length;
    await page.goto(`${base}/training/1?invalid=${invalid}`); await loadFailure().waitFor();
    assert.equal(await page.locator('canvas').count(), 0); assert.equal(evidence.simulatedSessionWrites.length, previous);
 }
 metadataMode = 'success'; await page.goto(`${base}/training/1`); await ready();
 // Account scope refresh remounts the source and removes the old document at once.
 metadataMode = 'hold'; metadataGate = deferred(); metadataReached = deferred(); actor.branch_ids = [8];
 await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await metadataReached.promise;
 await page.locator('.ax-training-viewer__skeleton').waitFor(); assert.equal(await page.locator('canvas').count(), 0);
 metadataMode = 'success'; metadataGate.resolve(); await ready();
 documentMode = 'hold'; documentGate = deferred(); documentReached = deferred(); await button('Reload resource').click(); await documentReached.promise;
 const heldDocument = documentGate; documentMode = 'success'; await navigate('/training/5');
 await page.getByRole('img', { name: /Page 1 of 2: Synthetic resource 5/ }).waitFor();
 // Release the held bytes so the cancelled load settles and its deferred destroy runs.
 heldDocument.resolve(); await turn(); await turn();
 assert.deepEqual(evidence.pageErrors.filter(message => /Worker was terminated/.test(message)), [], 'a cancelled PDF load never terminates the worker mid-fetch');
 assert.equal(await title().textContent(), resource(5).title);
 await navigate('/training/1'); await ready();
 // Late metadata and late ticket cannot resurrect an old route.
 metadataMode = 'hold'; metadataGate = deferred(); metadataReached = deferred(); await button('Reload resource').click(); await metadataReached.promise;
 const heldMetadata = metadataGate; metadataMode = 'success'; await navigate('/training/2');
 await page.getByRole('img', { name: /Page 1 of 2: Synthetic resource 2/ }).waitFor(); heldMetadata.resolve(); await turn();
 assert.equal(await title().textContent(), resource(2).title);
 resourceType = 'video'; ticketMode = 'hold'; ticketGate = deferred(); ticketReached = deferred(); await navigate('/training/3'); await ticketReached.promise;
 const heldTicket = ticketGate; resourceType = 'pdf'; ticketMode = 'success'; await navigate('/training/4');
 await page.getByRole('img', { name: /Page 1 of 2: Synthetic resource 4/ }).waitFor(); heldTicket.resolve(); await turn(); assert.equal(await page.locator('video').count(), 0);
 for (const invalid of ['foreign', 'expired']) {
    resourceType = 'video'; ticketMode = invalid; await page.goto(`${base}/training/1?ticket=${invalid}`);
    await loadFailure().waitFor(); assert.equal(await page.locator('video').count(), 0);
 }
 /* Captions (W10-05, U228). The owner decided no subtitles for now (U229), so this only guards the
    existing frontend wiring: a ticket caption URL becomes a default English track whose WebVTT cue
    shows, read through the ticketed media endpoint; without one the viewer says captions are not available. */
 console.log('Viewer captions'); resourceType = 'video'; ticketMode = 'success'; captionsMode = 'on';
 await page.goto(`${base}/training/6`); const captionTrack = page.locator('video track');
 await captionTrack.waitFor({ state: 'attached' });
 assert.deepEqual(await captionTrack.evaluate(node => ({ kind: node.kind, src: new URL(node.src).pathname, srclang: node.srclang, label: node.label, default: node.default })),
    { kind: 'captions', src: '/api/training/media/synthetic-caption-token', srclang: 'en', label: 'English', default: true });
 await page.waitForFunction(() => { const node = document.querySelector('video track'); return node?.readyState === 2 && node.track.cues?.length === 1; }, null, { timeout: 15000 });
 assert.deepEqual(await captionTrack.evaluate(node => ({ mode: node.track.mode, text: node.track.cues[0].text })), { mode: 'showing', text: 'Synthetic caption cue' });
 await captionsNote().getByText('English captions are available and shown by default. Use the CC control in the player to turn them off.', { exact: true }).waitFor();
 assert.ok(captionReads >= 1, 'the caption file is read through the ticketed media endpoint');
 captionsMode = 'none'; await page.goto(`${base}/training/7`); await page.locator('video').waitFor();
 assert.equal(await page.locator('video track').count(), 0, 'no track without a caption URL');
 await captionsNote().getByText('Captions are not available for this video.', { exact: true }).waitFor();
 evidence.checks.push('a ticket caption URL renders a default English track with a showing cue; without one the not-available note shows');
 ticketMode = 'success'; resourceType = 'pdf'; metadataMode = 'success';
 /* Library rows are record cards; Open sits in the card's disclosed body. */
 await page.goto(`${base}/training?q=gold&type=pdf#resources`);
 const libraryCard = page.locator('.training-library .ax-list-card').filter({ hasText: resource(1).title });
 await libraryCard.locator('button.ax-list-head').click(); await libraryCard.getByRole('button', { name: 'Open', exact: true }).click(); await ready();
 await button('Back to resources').click(); await page.waitForURL(url => url.pathname === '/training' && url.searchParams.get('q') === 'gold' && url.searchParams.get('type') === 'pdf' && url.hash === '#resources');
 evidence.checks.push('requested page/resize hides previous canvas until completed', 'page render failure/retry', 'invalid PDF failure/retry', 'foreign/missing metadata starts no session',
    'same-account changed branch scope reloads media', 'late metadata, PDF bytes and media ticket cannot revive prior resource', 'foreign/expired video tickets rejected', 'Library return filters/hash preserved',
    { realSyntheticVideoBytes: videoBytes.length, loadingBufferingErrorRetry: true, stableVideoHeight: videoHeight });
 // >=44px touch targets on a phone (coarse pointer): every visible viewer action.
 { const touch = await browser.newContext({ viewport: { width: 360, height: 900 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
   await touch.addInitScript(initScript, actor); await touch.route('**/*', routeHandler);
   try {
     const phone = await touch.newPage(); phone.setDefaultTimeout(15000); phone.setDefaultNavigationTimeout(60000); phone.on('pageerror', error => { evidence.pageErrors.push(error.message); });
     await phone.goto(`${base}/training/1?touch=360`);
     await phone.getByRole('img', { name: `Page 1 of 2: ${resource(1).title}`, exact: true }).waitFor();
     const touchTargets = await phone.locator('.ax-training-viewer .ax-btn').filter({ visible: true }).evaluateAll(nodes => nodes.map(node => ({ label: node.getAttribute('aria-label') || node.textContent.trim(), height: node.getBoundingClientRect().height })));
     assert.ok(touchTargets.length >= 5, `touch controls found ${JSON.stringify(touchTargets)}`);
     assert.ok(touchTargets.every(node => node.height >= 44), `44px controls 360 touch: ${JSON.stringify(touchTargets)}`);
     evidence.checks.push({ touchTargets360: touchTargets });
   } finally { await touch.close(); } }
 // Phone layout (owner 24-Sep-2026): a PDF and a video in the viewer on a touch phone at 360 / 390 / 430.
 evidence.phoneLayout = [];
 await phoneSweep(browser, { name: 'training-viewer', output, results: evidence.phoneLayout,
   prepare: async phoneContext => { await phoneContext.addInitScript(initScript, actor); await phoneContext.route('**/*', routeHandler); },
   onPage: phone => phone.on('pageerror', error => { evidence.pageErrors.push(error.message); }),
   states: [
     { label: 'pdf', open: async (phone, width) => {
       resourceType = 'pdf'; metadataMode = 'success'; documentMode = 'success';
       await phone.goto(`${base}/training/1?phone=${width}`);
       await phone.getByRole('img', { name: `Page 1 of 2: ${resource(1).title}`, exact: true }).waitFor();
     } },
     { label: 'video', open: async (phone, width) => {
       resourceType = 'video'; ticketMode = 'success'; videoMode = 'success'; captionsMode = 'none';
       await phone.goto(`${base}/training/2?phone=${width}`);
       await phone.locator('.ax-training-viewer video').waitFor();
     } },
   ] });
 resourceType = 'pdf';
 evidence.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });
 assert.deepEqual(evidence.pageErrors, []); assert.deepEqual(evidence.unexpectedWrites, []);
} catch (error) {
 evidence.failure = error.message;
 evidence.mediaErrors = await page?.evaluate(() => window.__trainingPdfQA?.mediaErrors).catch(() => []);
 if (page) { evidence.failureBody = await page.locator('body').innerText().catch(() => ''); await page.screenshot({ path: path.join(output, 'training-viewer-failure.png'), timeout: 45000 }).catch(() => {}); }
 throw error;
} finally {
 metadataGate?.resolve(); documentGate?.resolve(); ticketGate?.resolve(); videoGate?.resolve(); await browser.close();
 await fs.writeFile(path.join(output, 'training-viewer-browser.json'), JSON.stringify(evidence, null, 2));
}
console.log(JSON.stringify({ widths: evidence.widths, checks: evidence.checks.length, pageErrors: evidence.pageErrors, unexpectedWrites: evidence.unexpectedWrites }));
