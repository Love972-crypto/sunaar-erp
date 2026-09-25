/* In-shell route loading (U235, W10-05 follow-up 8).

   Every page below AppShell is a lazy chunk. AppShell wraps its <Outlet /> in
   its own Suspense, so a route switch keeps the sidebar, the topbar and the
   <main> landmark on screen and shows a content skeleton in <main> until the
   page chunk arrives. The fullscreen BrandLoader in App.jsx is for app boot
   and the shell-less pages only.

   The fixture holds one page chunk (RecentActivity.jsx) on the wire, switches
   to it from another lazy page (/training) in the same document, and records
   every DOM mutation in between: the shell must never leave the DOM, the
   skeleton must appear inside <main> with aria-busy and a "Loading page"
   status, and no BrandLoader may appear. Every API is stubbed; the only
   allowed write is the realtime ticket POST (helpers/liveEvents.mjs).

   Run from the repository root against a local Vite (never a backend):
     SUNAAR_QA_BASE=http://127.0.0.1:5432 node web/test/route-suspense.browser.mjs
   SUNAAR_QA_NODE_MODULES may name a node_modules holding playwright; the
   default is web/node_modules. */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { phoneSweep } from './helpers/phone-sweep.mjs';

const require = createRequire(import.meta.url);
const moduleRoot = process.env.SUNAAR_QA_NODE_MODULES;
const { chromium } = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5432';
const output = evidenceDir();

/* Source contract: the shell owns the in-shell boundary; App keeps the
   fullscreen BrandLoader for boot and the shell-less pages.

   Premise updated 20-Sep-2026 (GAP-08): <main> now holds a RouteErrorBoundary
   around that Suspense, so a chunk that never arrives or a screen that throws
   while drawing replaces the page body only and the shell stays standing.
   This contract used to forbid anything between <main> and <Suspense>; it now
   REQUIRES the boundary in that one position. Nothing here was relaxed — the
   Suspense must still wrap the Outlet directly, inside <main>. */
const read = (relative) => fs.readFile(new URL(relative, import.meta.url), 'utf8');
const appShellSource = await read('../src/components/AppShell.jsx');
const appSource = await read('../src/App.jsx');
/* Batch 18 (anvatrix shell): <main> may also hold the floor notice strip
   before the boundary; the Outlet must still sit in Suspense, inside the
   RouteErrorBoundary, inside <main>. */
assert.match(appShellSource, /<main id="main-content"[^>]*>\s*(?:<FloorStrip \/>\s*)?<RouteErrorBoundary>\s*<Suspense fallback=\{<RouteContentSkeleton \/>\}>\s*<Outlet \/>\s*<\/Suspense>\s*<\/RouteErrorBoundary>\s*<\/main>/,
    'AppShell wraps its Outlet in its own Suspense inside <main>, behind the route error boundary');
assert.doesNotMatch(appShellSource, /import\s*\{[^}]*\bBrandLoader\b|<BrandLoader\b/, 'the in-shell fallback is not a BrandLoader');
/* Batch 18: cold boot is the ColdBoot Splash (once); App's own Suspense falls back to null so it never returns. */
assert.match(appSource, /<ColdBoot>\s*<Suspense fallback=\{null\}>/, 'App boots through ColdBoot Splash; its Suspense never shows a loader again');
assert.doesNotMatch(appSource, /BrandLoader/, 'BrandLoader ring is gone from App boot');

const HELD_CHUNK = '/src/pages/org/RecentActivity.jsx';
const report = { fixtureOnly: true, base, heldChunk: HELD_CHUNK, checks: [], writes: [], errors: [] };
const syntheticUser = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'QA Fixture', role_display: 'Super Admin' };
const emptyList = { data: [], rows: [], resources: [], items: [], pagination: { page: 1, perPage: 15, total: 0, pages: 0 }, count: 0, total: 0 };

let release = () => {};
let holding = false;
let heldRequests = 0;

/* The bundled Chromium when installed, else the system Chrome the other fixtures use. */
await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true }).catch(() => chromium.launch({ headless: true, channel: 'chrome' }));
try {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const seedSession = (user) => {
        localStorage.setItem('sunaar.token', 'isolated-test-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(user));
    };
    await context.addInitScript(seedSession, syntheticUser);
    const answer = async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== new URL(base).origin) return route.abort();
        if (url.pathname.startsWith('/api/')) {
            const live = answerLiveEvents(route); if (live) return live;
            if (request.method() !== 'GET') {
                report.writes.push(`${request.method()} ${url.pathname}`);
                return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ message: 'Read-only fixture' }) });
            }
            const body = url.pathname.endsWith('/auth/me') ? { user: syntheticUser } : emptyList;
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
        }
        if (holding && url.pathname === HELD_CHUNK) {
            heldRequests += 1;
            await new Promise((resolve) => { release = resolve; });
        }
        return route.continue();
    };
    await context.route('**/*', answer);

    const page = await context.newPage();
    page.setDefaultNavigationTimeout(90000);
    page.setDefaultTimeout(60000);
    page.on('pageerror', (error) => report.errors.push(error.message));

    for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/training`);
        await page.getByRole('heading', { level: 1, name: 'Training & Resources' }).waitFor();
        assert.equal(await page.locator('.brand-loader, .ax-splash').count(), 0, `${width}: boot loader gone once the page renders`);

        /* Watch the DOM through the switch: any commit that drops the shell is recorded. */
        await page.evaluate(() => {
            const watch = { missing: [], skeletonSeen: false, statusText: null, busy: null, brandLoaderSeen: false, mutations: 0 };
            const check = () => {
                watch.mutations += 1;
                for (const selector of ['.ax-app > .ax-sidenav', '.ax-appbar', 'main#main-content']) {
                    if (!document.querySelector(selector)) watch.missing.push(selector);
                }
                const skeleton = document.querySelector('#main-content > [aria-busy="true"]');
                if (skeleton?.querySelector('.ax-skel-group')) {
                    watch.skeletonSeen = true;
                    watch.busy = skeleton.getAttribute('aria-busy');
                    watch.statusText = skeleton.querySelector('[role="status"]')?.textContent ?? null;
                }
                if (document.querySelector('.brand-loader, .ax-splash')) watch.brandLoaderSeen = true;
            };
            window.__routeWatch = watch;
            window.__routeObserver = new MutationObserver(check);
            window.__routeObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'aria-busy'] });
        });

        holding = true;
        heldRequests = 0;
        /* An in-app navigation (same document), as a sidebar link click makes. */
        await page.evaluate(() => {
            window.history.pushState({}, '', '/org/activity');
            window.dispatchEvent(new PopStateEvent('popstate'));
        });

        /* While the chunk is held: shell visible, skeleton in <main>, no BrandLoader. */
        const skeleton = page.locator('#main-content > [aria-busy="true"]');
        await skeleton.locator('.ax-skel-group').waitFor();
        for (let tries = 0; heldRequests < 1 && tries < 200; tries += 1) await page.waitForTimeout(50);
        assert.ok(heldRequests >= 1, `${width}: the page chunk request is being held`);
        assert.equal(await page.locator('.ax-app > .ax-sidenav').count(), 1, `${width}: sidebar stays mounted`);
        if (width > 1024) assert.equal(await page.locator('.ax-app > .ax-sidenav').isVisible(), true, `${width}: sidebar stays visible`);
        assert.equal(await page.locator('.ax-appbar').isVisible(), true, `${width}: topbar stays visible`);
        assert.equal(await page.locator('main').count(), 1, `${width}: one main landmark`);
        assert.equal(await page.locator('.brand-loader, .ax-splash').count(), 0, `${width}: no BrandLoader on an in-shell switch`);
        assert.equal((await skeleton.locator('[role="status"]').textContent()).trim(), 'Loading page', `${width}: skeleton announces the load`);
        assert.equal(await skeleton.locator('.ax-skel-group').getAttribute('aria-hidden'), 'true', `${width}: skeleton shapes are hidden from assistive tech`);
        /* React keeps the previous page mounted but hidden while the boundary
           shows its fallback; only the skeleton may be visible in <main>. */
        assert.equal(await skeleton.locator('.ax-surface').count(), 0, `${width}: the skeleton is not a PageContainer`);
        assert.equal(await page.locator('#main-content .ax-surface:visible').count(), 0, `${width}: no page is visible behind the skeleton`);
        if (width === 1440) await page.screenshot({ path: path.join(output, 'route-suspense-skeleton-1440.png') });

        holding = false;
        release();
        await page.locator('#main-content .ax-surface').first().waitFor();
        await page.locator('#main-content').getByRole('heading', { level: 1, name: 'Recent Activity' }).waitFor();
        await page.waitForFunction(() => !document.querySelector('#main-content > [aria-busy="true"] .ax-skel-group'));

        const watch = await page.evaluate(() => { window.__routeObserver.disconnect(); return window.__routeWatch; });
        assert.deepEqual(watch.missing, [], `${width}: the sidebar, topbar and main never left the DOM`);
        assert.equal(watch.skeletonSeen, true, `${width}: the content skeleton was shown`);
        assert.equal(watch.statusText, 'Loading page');
        assert.equal(watch.busy, 'true');
        assert.equal(watch.brandLoaderSeen, false, `${width}: no BrandLoader during the switch`);
        assert.equal(await page.locator('h1').count(), 1, `${width}: exactly one h1 after the page renders`);
        report.checks.push({ width, heldRequests, mutationsObserved: watch.mutations, shellMissing: watch.missing.length,
            skeletonSeen: watch.skeletonSeen, statusText: watch.statusText, brandLoaderSeen: watch.brandLoaderSeen });
    }

    /* Phone layout (owner 24-Sep-2026): the in-shell loading skeleton while a
       page chunk is held, on a touch phone at 360 / 390 / 430. */
    report.phoneLayout = [];
    try {
        await phoneSweep(browser, {
            name: 'route-suspense', output, results: report.phoneLayout,
            prepare: async (phoneContext) => { await phoneContext.addInitScript(seedSession, syntheticUser); await phoneContext.route('**/*', answer); },
            onPage: (phone) => phone.on('pageerror', (error) => report.errors.push(error.message)),
            states: [{ label: 'route skeleton', open: async (phone) => {
                release();
                holding = false;
                await phone.goto(`${base}/training`);
                await phone.getByRole('heading', { level: 1, name: 'Training & Resources' }).waitFor();
                holding = true;
                await phone.evaluate(() => {
                    window.history.pushState({}, '', '/org/activity');
                    window.dispatchEvent(new PopStateEvent('popstate'));
                });
                await phone.locator('#main-content > [aria-busy="true"] .ax-skel-group').waitFor();
            } }],
        });
    } finally {
        holding = false;
        release();
    }
    report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });

    /* Read-only: the realtime ticket POST is the only write, and it is answered by the helper. */
    assert.deepEqual(report.writes, [], 'no write other than the realtime ticket');
    assert.deepEqual(report.errors, [], 'no page errors');
    report.status = 'pass';
} catch (error) {
    report.status = 'fail';
    report.failure = error.message;
    throw error;
} finally {
    release();
    await fs.writeFile(path.join(output, 'route-suspense-browser.json'), `${JSON.stringify(report, null, 2)}\n`);
    await browser.close();
}
console.log(JSON.stringify({ status: report.status, checks: report.checks.length }));
