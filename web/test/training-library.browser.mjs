import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'training-library-failure.png');
const report = { fixtureOnly: true, widths: [], checks: [], requests: [], errors: [], writes: [] };
const finalOnly = process.env.SUNAAR_QA_FINAL_ONLY === '1';
if (finalOnly) {
    const previous = JSON.parse(await fs.readFile(path.join(output, 'training-library-browser.json'), 'utf8'));
    assert.deepEqual(previous.widths, [360, 390, 430, 768, 1024, 1280, 1440, 1920]);
    report.widths = previous.widths;
    report.checks = previous.checks;
    report.requests = previous.requests;
    report.previousFixtureFailure = previous.failure || previous.previousFixtureFailure;
}
let role = 'super_admin', mode = 'success', releaseRead, readArrived;
const user = () => ({ id: 999999, role, account_type: role === 'user' ? 'employee' : 'admin', full_name: 'Synthetic Training Reader', branch_ids: [] });
await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
let page;
try {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    await context.addInitScript(() => {
        const fixtureRole = sessionStorage.getItem('training-fixture-role') || 'super_admin';
        localStorage.setItem('sunaar.token', 'isolated-training-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify({ id: 999999, role: fixtureRole, account_type: fixtureRole === 'user' ? 'employee' : 'admin', full_name: 'Synthetic Training Reader', branch_ids: [] }));
    });
    await context.route('**/*', async route => {
        const request = route.request(), url = new URL(request.url());
        if (!url.pathname.startsWith('/api/')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        /* The shell's stream-ticket POST (and its stream) is the only non-GET allowed; every other write is still recorded below. */
        const live = answerLiveEvents(route); if (live) return live;
        if (request.method() !== 'GET') { report.writes.push(url.pathname); return route.fulfill({ status: 403, json: { message: 'Fixture blocks all writes' } }); }
        if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user: user() } });
        if (url.pathname === '/api/training/resources') {
            const query = Object.fromEntries(url.searchParams); report.requests.push(query);
            if (mode === 'hold') { readArrived?.(); await new Promise(resolve => { releaseRead = resolve; }); }
            if (mode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic resource source unavailable' } });
            if (mode === 'malformed') return route.fulfill({ json: { pagination: { page: 1, total: 0, pages: 1, perPage: 15 } } });
            const pageNumber = Number(query.page || 1), total = mode === 'empty' ? 0 : 17;
            const all = Array.from({ length: total }, (_, index) => ({ id: index + 1, title: `Synthetic Resource ${index + 1} — ${query.q || 'All resources'} — a long readable title for the catalogue`,
                topic: query.topic || 'Gold', resourceType: query.type || 'pdf', durationSeconds: query.type === 'video' ? 91 : null,
                description: 'Synthetic training description. No source file or viewing session is contacted.', status: 'published' }));
            return route.fulfill({ json: { data: all.slice((pageNumber - 1) * 15, pageNumber * 15), pagination: { page: pageNumber, total, pages: Math.max(1, Math.ceil(total / 15)), perPage: 15 } } });
        }
        return route.fulfill({ status: 503, json: { message: 'Unrelated fixture endpoint unavailable' } });
    });
    page = await context.newPage(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', error => report.errors.push(error.message));
    const cards = () => page.locator('.training-resource-card');
    const openFilters = async () => {
        const trigger = page.getByRole('button', { name: /^Search & filters/ });
        if (await trigger.isVisible()) await trigger.click();
        return page.getByRole('dialog', { name: 'Search & filters', exact: true });
    };
    const closeFilters = async () => { const dialog = page.getByRole('dialog', { name: 'Search & filters', exact: true }); if (await dialog.isVisible()) await dialog.getByRole('button', { name: 'Close', exact: true }).click(); };
    const ready = async () => { await cards().first().waitFor(); await page.locator('.training-library-stage[aria-busy="true"]').waitFor({ state: 'hidden' }); };
    const startUrl = `${base}/training?q=Alpha&topic=Gold&type=pdf&page=2`;
    await page.goto(startUrl); await ready();
    if (!finalOnly) {
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await page.getByText('Page 2 of 2', { exact: true }).waitFor();
        assert.equal(await cards().count(), 2);
        await openFilters();
        const search = page.getByRole('textbox', { name: 'Search', exact: true }).filter({ visible: true });
        const topic = page.getByRole('textbox', { name: 'Topic', exact: true }).filter({ visible: true });
        const before = report.requests.length;
        await search.fill('Beta'); await topic.fill('Silver');
        assert.equal(report.requests.length, before, 'Draft changes must not fetch before Apply');
        assert.equal(new URL(page.url()).searchParams.get('q'), 'Alpha');
        await page.getByRole('button', { name: 'Apply filters', exact: true }).filter({ visible: true }).click();
        await page.waitForURL(url => url.searchParams.get('q') === 'Beta' && url.searchParams.get('topic') === 'Silver');
        await ready(); assert.equal(await cards().count(), 15);
        assert.equal(new URL(page.url()).searchParams.get('page'), null);
        assert.ok(report.requests.some(query => query.q === 'Beta' && query.topic === 'Silver' && query.type === 'pdf' && query.page === '1' && query.perPage === '15'));
        await page.goBack(); await ready(); await page.getByText('Page 2 of 2', { exact: true }).waitFor();
        await openFilters();
        assert.equal(await page.getByRole('textbox', { name: 'Search', exact: true }).filter({ visible: true }).inputValue(), 'Alpha');
        await closeFilters();
        await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0, 0); });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Overflow at ${width}`);
        if (width >= 768) {
            const controls = await page.locator('.training-library-toolbar .app-filter-bar__desktop').evaluate(node =>
                [...node.querySelectorAll('.app-searchbar > input, .app-input-shell, .ss-trigger, .app-filter-bar__actions > .app-button')]
                    .map(item => { const box = item.getBoundingClientRect(); return { y: box.y, width: box.width, height: box.height }; }));
            assert.equal(controls.length, 6);
            assert.ok(controls.every(control => Math.abs(control.y - controls[0].y) <= 1 && control.height === 44), `Filter row alignment at ${width}: ${JSON.stringify(controls)}`);
            assert.ok(controls.slice(0, 3).every(control => Math.abs(control.width - controls[0].width) <= 1), 'Filter fields have equal widths');
            report.checks.push({ name: 'equal-filter-row', width, controls });
        }
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `training-library-${width}.png`), fullPage: true, timeout: 45000 });
        if (width === 1440) await page.locator('.training-library-toolbar').screenshot({ path: path.join(output, 'training-filter-row-1440.png') });
        report.widths.push(width);
    }
    mode = 'error'; await page.getByRole('button', { name: 'Refresh', exact: true }).filter({ visible: true }).click();
    await page.getByText('Resources could not refresh. Previously loaded resources remain visible.', { exact: true }).waitFor();
    assert.equal(await cards().count(), 2);
    mode = 'success'; await page.getByRole('button', { name: 'Retry resources', exact: true }).click();
    await page.getByText('Resources could not refresh. Previously loaded resources remain visible.', { exact: true }).waitFor({ state: 'hidden' });
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        mode = 'hold'; const arrived = new Promise(resolve => { readArrived = resolve; });
        await page.goto(`${base}/training?q=state-${width}`); await arrived;
        const stage = page.locator('.training-library-stage');
        await stage.locator('.training-card-skeleton-grid').waitFor();
        const loadingHeight = await stage.evaluate(node => node.getBoundingClientRect().height);
        mode = 'error'; releaseRead(); await page.getByRole('heading', { name: 'Could not load resources' }).waitFor();
        const errorHeight = await stage.evaluate(node => node.getBoundingClientRect().height);
        mode = 'empty'; await page.getByRole('button', { name: 'Try again', exact: true }).click();
        await page.getByRole('heading', { name: 'No matching resources' }).waitFor();
        const emptyHeight = await stage.evaluate(node => node.getBoundingClientRect().height);
        assert.equal(errorHeight, loadingHeight); assert.equal(emptyHeight, loadingHeight);
        report.checks.push({ name: 'stable-loading-error-empty', width, height: loadingHeight });
    }
    mode = 'malformed'; await page.goto(`${base}/training?q=malformed`);
    await page.getByRole('heading', { name: 'Could not load resources' }).waitFor();
    assert.equal(await page.getByRole('heading', { name: 'No matching resources' }).count(), 0);
    mode = 'success'; await page.getByRole('button', { name: 'Try again', exact: true }).click(); await ready();
    await openFilters();
    await page.getByRole('button', { name: 'Clear search', exact: true }).filter({ visible: true }).click();
    await page.waitForURL(url => !url.searchParams.has('q')); await closeFilters(); await ready();
    }
    // An aborted older request cannot replace a newer filter's data.
    mode = 'hold'; const held = new Promise(resolve => { readArrived = resolve; });
    await openFilters(); await page.getByRole('textbox', { name: 'Search', exact: true }).filter({ visible: true }).fill('Held query');
    await page.getByRole('button', { name: 'Apply filters', exact: true }).filter({ visible: true }).click(); await held;
    mode = 'success';
    await openFilters(); await page.getByRole('textbox', { name: 'Search', exact: true }).filter({ visible: true }).fill('Latest query');
    await page.getByRole('button', { name: 'Apply filters', exact: true }).filter({ visible: true }).click(); await ready();
    releaseRead();
    assert.equal(await page.getByRole('textbox', { name: 'Search', exact: true }).filter({ visible: true }).inputValue(), 'Latest query');
    await page.setViewportSize({ width: 360, height: 900 });
    await page.getByRole('button', { name: 'Remove Search: Latest query filter', exact: true }).waitFor();
    assert.match(await cards().first().textContent(), /Latest query/);
    assert.doesNotMatch(await cards().first().textContent(), /Held query/);
    assert.equal(new URL(page.url()).searchParams.get('q'), 'Latest query');
    role = 'user'; await page.evaluate(() => sessionStorage.setItem('training-fixture-role', 'user')); await page.goto(`${base}/training`); await ready();
    assert.equal(await page.getByRole('button', { name: 'Manage resources', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'View reports', exact: true }).count(), 0);
    assert.equal(report.errors.length, 0); assert.equal(report.writes.length, 0);
    report.checks.push('same-query failed refresh retains data', 'malformed is error, not empty', 'canonical clear', 'stale response isolation', 'staff role actions hidden');
} catch (error) {
    report.failure = error.stack;
    if (page) await page.screenshot({ path: path.join(output, 'training-library-failure.png'), fullPage: true, timeout: 45000 }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'training-library-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ widths: report.widths, checks: report.checks, errors: report.errors, writes: report.writes }));
