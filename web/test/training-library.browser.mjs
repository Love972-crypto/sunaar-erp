import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { phoneSweep } from './helpers/phone-sweep.mjs';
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
    const seedSession = () => {
        const fixtureRole = sessionStorage.getItem('training-fixture-role') || 'super_admin';
        localStorage.setItem('sunaar.token', 'isolated-training-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify({ id: 999999, role: fixtureRole, account_type: fixtureRole === 'user' ? 'employee' : 'admin', full_name: 'Synthetic Training Reader', branch_ids: [] }));
    };
    await context.addInitScript(seedSession);
    const answer = async route => {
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
            if (mode === 'malformed') return route.fulfill({ json: { pagination: { page: 1, total: 0, pages: 1, perPage: 50 } } });
            const pageNumber = Number(query.page || 1), total = mode === 'empty' ? 0 : 51;
            const all = Array.from({ length: total }, (_, index) => ({ id: index + 1, title: `Synthetic Resource ${index + 1} — ${query.q || 'All resources'} — a long readable title for the catalogue`,
                topic: query.topic || 'Gold', resourceType: query.type || 'pdf', durationSeconds: query.type === 'video' ? 91 : null,
                description: 'Synthetic training description. No source file or viewing session is contacted.', status: 'published' }));
            return route.fulfill({ json: { data: all.slice((pageNumber - 1) * 50, pageNumber * 50), pagination: { page: pageNumber, total, pages: Math.max(1, Math.ceil(total / 50)), perPage: 50 } } });
        }
        return route.fulfill({ status: 503, json: { message: 'Unrelated fixture endpoint unavailable' } });
    };
    await context.route('**/*', answer);
    page = await context.newPage(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', error => report.errors.push(error.message));
    const cards = () => page.locator('.training-library .ax-list-card');
    /* Search stays in the toolbar at every width; under 600px the Type/Topic filters move into the modal "Filters" sheet. */
    const sheet = () => page.getByRole('dialog', { name: 'Filters', exact: true });
    const openFilters = async () => {
        const trigger = page.getByRole('button', { name: /^Filters/ }).filter({ visible: true });
        if (page.viewportSize().width < 600) { await trigger.click(); await sheet().waitFor(); }
    };
    const closeFilters = async () => { if (await sheet().count()) { await sheet().getByRole('button', { name: 'Done', exact: true }).click(); await sheet().waitFor({ state: 'detached' }); } };
    const searchBox = () => page.getByRole('searchbox', { name: 'Search', exact: true }).filter({ visible: true });
    /* Refresh is disabled while the resource read is in flight. */
    const ready = async () => { await cards().first().waitFor(); await page.locator('.training-library button.ax-btn:not([disabled])', { hasText: /^Refresh$/ }).waitFor(); };
    const pagerAt = async (current, pages) => {
        await page.locator('.training-library .ax-pager-page b', { hasText: new RegExp(`^${current}$`) }).waitFor();
        await page.locator('.training-library .ax-pager-stats', { hasText: `Total pages: ${pages}` }).waitFor();
    };
    const startUrl = `${base}/training?q=Alpha&topic=Gold&type=pdf&page=2`;
    await page.goto(startUrl); await ready();
    if (!finalOnly) {
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await pagerAt(2, 2);
        assert.equal(await cards().count(), 1);
        const topic = page.getByRole('textbox', { name: 'Topic', exact: true }).filter({ visible: true });
        const before = report.requests.length;
        await searchBox().fill('Beta'); await openFilters(); await topic.fill('Silver'); await closeFilters();
        assert.equal(report.requests.length, before, 'Draft changes must not fetch before Apply');
        assert.equal(new URL(page.url()).searchParams.get('q'), 'Alpha');
        await page.getByRole('button', { name: 'Apply filters', exact: true }).filter({ visible: true }).click();
        await page.waitForURL(url => url.searchParams.get('q') === 'Beta' && url.searchParams.get('topic') === 'Silver');
        await ready(); await cards().nth(49).waitFor(); assert.equal(await cards().count(), 50);
        assert.equal(new URL(page.url()).searchParams.get('page'), null);
        assert.ok(report.requests.some(query => query.q === 'Beta' && query.topic === 'Silver' && query.type === 'pdf' && query.page === '1' && query.perPage === '50'));
        await page.goBack(); await ready(); await pagerAt(2, 2);
        assert.equal(await searchBox().inputValue(), 'Alpha');
        await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0, 0); });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Overflow at ${width}`);
        // Retired: pre-batch-18 design (one 44px equal-width filter row; the anvatrix Topic field carries its own label and help).
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `training-library-${width}.png`), fullPage: true, timeout: 45000 });
        if (width === 1440) await page.getByRole('group', { name: 'Training resource filters', exact: true }).screenshot({ path: path.join(output, 'training-filter-row-1440.png') });
        report.widths.push(width);
    }
    mode = 'error'; await page.getByRole('button', { name: 'Refresh', exact: true }).filter({ visible: true }).click();
    const staleNotice = () => page.getByRole('alert').filter({ hasText: 'Resources could not refresh' }).filter({ hasText: 'Previously loaded resources remain visible.' });
    await staleNotice().waitFor();
    assert.equal(await cards().count(), 1);
    mode = 'success'; await page.getByRole('button', { name: 'Retry resources', exact: true }).click();
    await staleNotice().waitFor({ state: 'hidden' });
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        mode = 'hold'; const arrived = new Promise(resolve => { readArrived = resolve; });
        await page.goto(`${base}/training?q=state-${width}`); await arrived;
        await page.locator('.training-library .ax-skel-group').waitFor();
        mode = 'error'; releaseRead(); await page.getByRole('alert').filter({ hasText: 'Could not load resources' }).waitFor();
        assert.equal(await cards().count(), 0, 'A failed read is an error, never an empty catalogue');
        mode = 'empty'; await page.getByRole('button', { name: 'Try again', exact: true }).click();
        await page.getByRole('heading', { name: 'No matching resources' }).waitFor();
        // Retired: pre-batch-18 design (loading/error/empty stage kept one fixed height).
        report.checks.push({ name: 'loading-error-empty-states', width });
    }
    mode = 'malformed'; await page.goto(`${base}/training?q=malformed`);
    await page.getByRole('alert').filter({ hasText: 'Could not load resources' }).waitFor();
    assert.equal(await page.getByRole('heading', { name: 'No matching resources' }).count(), 0);
    mode = 'success'; await page.getByRole('button', { name: 'Try again', exact: true }).click(); await ready();
    await page.getByRole('button', { name: 'Clear search', exact: true }).filter({ visible: true }).click();
    await page.waitForURL(url => !url.searchParams.has('q')); await ready();
    }
    // An aborted older request cannot replace a newer filter's data.
    mode = 'hold'; const held = new Promise(resolve => { readArrived = resolve; });
    await searchBox().fill('Held query');
    await page.getByRole('button', { name: 'Apply filters', exact: true }).filter({ visible: true }).click(); await held;
    mode = 'success';
    await searchBox().fill('Latest query');
    await page.getByRole('button', { name: 'Apply filters', exact: true }).filter({ visible: true }).click(); await ready();
    releaseRead();
    assert.equal(await searchBox().inputValue(), 'Latest query');
    await page.setViewportSize({ width: 360, height: 900 });
    /* The applied search stays visible on a phone (the anvatrix search box replaces the old removable filter chip). */
    assert.equal(await searchBox().inputValue(), 'Latest query');
    assert.match(await cards().first().textContent(), /Latest query/);
    assert.doesNotMatch(await cards().first().textContent(), /Held query/);
    assert.equal(new URL(page.url()).searchParams.get('q'), 'Latest query');
    role = 'user'; await page.evaluate(() => sessionStorage.setItem('training-fixture-role', 'user')); await page.goto(`${base}/training`); await ready();
    assert.equal(await page.getByRole('button', { name: 'Manage resources', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'View reports', exact: true }).count(), 0);
    /* Phone layout (owner 24-Sep-2026): the library for an admin (with its
       Manage / Reports actions) and for an RSO, on a touch phone at 360 / 390 / 430. */
    report.phoneLayout = [];
    const phoneLibrary = async (phone, asRole) => {
        role = asRole; mode = 'success';
        await phone.goto(`${base}/training`);
        await phone.evaluate(value => sessionStorage.setItem('training-fixture-role', value), asRole);
        await phone.goto(`${base}/training`);
        await phone.locator('.training-library .ax-list-card').nth(49).waitFor();
    };
    await phoneSweep(browser, {
        name: 'training-library', output, results: report.phoneLayout,
        prepare: async phoneContext => { await phoneContext.addInitScript(seedSession); await phoneContext.route('**/*', answer); },
        onPage: phone => phone.on('pageerror', error => report.errors.push(error.message)),
        states: [
            { label: '/training admin', open: phone => phoneLibrary(phone, 'super_admin') },
            { label: '/training rso', open: phone => phoneLibrary(phone, 'user') },
        ],
    });
    report.checks.push('phone layout probe 360/390/430');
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
