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
clearStaleFailure(output, 'training-manage-failure.png');
const report = { fixtureOnly: true, widths: [], checks: [], requests: [], mutations: [], errors: [] };
let role = 'super_admin', actorId = 999998, scope = [1, 2], mode = 'success', mutationMode = 'success', releaseRead, readArrived, releaseWrite, writeArrived;
let revision = 100;
const token = () => `${++revision}:20260913120000.123456`;
const resources = Array.from({ length: 52 }, (_, index) => ({ id: index + 1, title: `Synthetic Resource ${index + 1}`,
    topic: 'General', resourceType: 'pdf', description: 'Synthetic staff training. No real Drive file.',
    status: index === 51 ? 'draft' : 'published', revision: token(), sourceName: 'Synthetic PDF', updatedAt: '2026-09-13T06:30:00Z' }));
const user = () => ({ id: actorId, role, account_type: role === 'user' ? 'employee' : 'admin', full_name: 'Synthetic Training Manager', branch_ids: scope });
await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
let page;
try {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const seedSession = () => {
        const fixtureRole = sessionStorage.getItem('training-management-role') || 'super_admin';
        localStorage.setItem('sunaar.token', 'isolated-management-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify({ id: 999998, role: fixtureRole, account_type: fixtureRole === 'user' ? 'employee' : 'admin', full_name: 'Synthetic Training Manager', branch_ids: [1, 2] }));
    };
    await context.addInitScript(seedSession);
    const answer = async route => {
        const request = route.request(), url = new URL(request.url());
        if (!url.pathname.startsWith('/api/')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        /* The shell's stream-ticket POST (and its stream) is the only extra non-GET allowed; any other unexpected write still throws below. */
        const live = answerLiveEvents(route); if (live) return live;
        if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user: user() } });
        if (url.pathname === '/api/training/resources' && request.method() === 'GET') {
            const query = Object.fromEntries(url.searchParams); report.requests.push(query);
            if (mode === 'hold') { readArrived?.(); await new Promise(resolve => { releaseRead = resolve; }); }
            if (mode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic source unavailable' } });
            if (mode === 'malformed') return route.fulfill({ json: { data: [{}] } });
            const pageNumber = Number(query.page || 1), total = mode === 'empty' ? 0 : resources.length;
            return route.fulfill({ json: { data: total ? resources.slice((pageNumber - 1) * 50, pageNumber * 50) : [],
                pagination: { page: pageNumber, total, pages: Math.max(1, Math.ceil(total / 50)), perPage: 50 } } });
        }
        const resourceMatch = url.pathname.match(/^\/api\/training\/resources\/(\d+)$/);
        if (resourceMatch && request.method() === 'GET') return route.fulfill({ json: { data: resources.find(row => row.id === Number(resourceMatch[1])) } });
        if (url.pathname === '/api/training/resources/validate-drive' && request.method() === 'POST') {
            report.mutations.push({ path: url.pathname, body: request.postDataJSON() });
            return route.fulfill({ json: { data: { sourceName: 'Verified synthetic PDF', resourceType: 'pdf', driveMimeType: 'application/pdf' } } });
        }
        if ((resourceMatch && request.method() === 'PATCH') || (url.pathname === '/api/training/resources' && request.method() === 'POST')) {
            const body = request.postDataJSON(); report.mutations.push({ path: url.pathname, body });
            if (mutationMode === 'hold') { writeArrived?.(); await new Promise(resolve => { releaseWrite = resolve; }); }
            if (mutationMode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic save failed. Your draft is retained.' } });
            if (mutationMode === 'malformed') return route.fulfill({ json: { data: {} } });
            if (mutationMode === 'partial') return route.fulfill({ json: { data: { id: resourceMatch ? Number(resourceMatch[1]) : resources.length + 1, revision: token(), title: body.title } } });
            if (mutationMode === 'duplicate' && !resourceMatch) return route.fulfill({ status: 409, json: { code: 'TRAINING_RESOURCE_EXISTS', message: 'This Drive file is already in Training & Resources.' } });
            const row = resourceMatch ? resources.find(item => item.id === Number(resourceMatch[1])) : null;
            if (row && body.expectedRevision !== row.revision) return route.fulfill({ status: 409, json: { code: 'TRAINING_RESOURCE_CHANGED', message: 'Resource changed. Review the latest details.' } });
            if (row) Object.assign(row, body, { revision: token() });
            else resources.push({ id: resources.length + 1, resourceType: 'pdf', sourceName: 'Synthetic PDF', ...body, revision: token() });
            return route.fulfill({ json: { data: row || resources.at(-1) } });
        }
        if (request.method() !== 'GET') throw new Error(`Unexpected fixture mutation: ${request.method()} ${url.pathname}`);
        return route.fulfill({ status: 503, json: { message: 'Unrelated fixture endpoint unavailable' } });
    };
    await context.route('**/*', answer);
    page = await context.newPage(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', error => report.errors.push(error.message));
    const table = () => page.locator('.training-manage');
    const drawer = () => page.getByRole('dialog', { name: /^(Add|Edit) Resource$/ });
    /* Row actions live in each record card's collapsed body; open the card before using them. */
    const actionCard = name => table().locator('.ax-list-card').filter({ has: page.getByRole('button', { name, exact: true }) }).first();
    const cardAction = async name => {
        const card = actionCard(name), head = card.locator('button.ax-list-head');
        if (await head.getAttribute('aria-expanded') !== 'true') await head.click();
        await card.getByRole('button', { name, exact: true }).click();
    };
    /* Refresh is disabled while the resource read is in flight. */
    const ready = async () => { await table().getByRole('button', { name: 'Edit', exact: true }).first().waitFor({ state: 'attached' }); await table().locator('button.ax-btn:not([disabled])', { hasText: /^Refresh$/ }).waitFor(); };
    const pagerAt = async (current, pages) => {
        await table().locator('.ax-pager-page b', { hasText: new RegExp(`^${current}$`) }).waitFor();
        await table().locator('.ax-pager-stats', { hasText: `Total pages: ${pages}` }).waitFor();
    };
    const search = () => page.getByRole('searchbox', { name: 'Search', exact: true }).filter({ visible: true });
    const visibleApply = () => page.getByRole('button', { name: 'Apply filters', exact: true }).filter({ visible: true });
    const field = name => drawer().getByRole('textbox', { name, exact: true });
    const editFirst = async () => { await cardAction('Edit'); await drawer().waitFor(); };
    const cancelDirty = async () => {
        await drawer().getByRole('button', { name: 'Cancel', exact: true }).click();
        const confirm = page.getByRole('alertdialog', { name: 'Discard Changes?' });
        await confirm.waitFor(); assert.ok(await drawer().isVisible(), 'Parent drawer remains present under discard confirmation');
        /* U059: every drawer's discard guard keeps editing under one label. */
        await confirm.getByRole('button', { name: 'Keep editing', exact: true }).click();
        await drawer().getByRole('button', { name: 'Cancel', exact: true }).click();
        await confirm.getByRole('button', { name: 'Discard changes', exact: true }).click(); await drawer().waitFor({ state: 'hidden' });
    };
    await page.goto(`${base}/training/manage?q=Alpha&type=pdf&page=2`); await ready();
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await pagerAt(2, 2);
        const before = report.requests.length; await search().fill('Beta');
        assert.equal(report.requests.length, before); assert.equal(new URL(page.url()).searchParams.get('q'), 'Alpha');
        await visibleApply().click(); await page.waitForURL(url => url.searchParams.get('q') === 'Beta'); await ready();
        await pagerAt(1, 2);
        await page.goBack(); await ready(); await pagerAt(2, 2);
        await editFirst(); assert.equal(await field('Topic').inputValue(), 'General');
        await field('Title').fill(''); await drawer().getByRole('button', { name: 'Save changes', exact: true }).click();
        await page.getByText('Resource title is required', { exact: true }).waitFor();
        assert.equal(await page.evaluate(() => document.activeElement.id), 'training-resource-title');
        await field('Title').fill(`Unsaved ${width}`); await cancelDirty();
        await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0, 0); });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Overflow at ${width}`);
        // Retired: pre-batch-18 design (one row of 44px desktop filter controls).
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `training-manage-${width}.png`), fullPage: true, timeout: 45000 });
        report.widths.push(width);
    }
    // Same-query refresh failures keep the data; missing data stays in the table frame.
    mode = 'error'; await page.getByRole('button', { name: 'Refresh', exact: true }).filter({ visible: true }).click();
    await page.getByRole('alert').filter({ hasText: 'Resources could not refresh' }).filter({ hasText: 'Previously loaded resources remain visible.' }).waitFor();
    assert.equal(await table().getByRole('button', { name: 'Edit', exact: true }).count(), 2);
    mode = 'success'; await page.getByRole('button', { name: 'Retry resources', exact: true }).click(); await ready();
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 }); mode = 'hold'; const arrived = new Promise(resolve => { readArrived = resolve; });
        await page.goto(`${base}/training/manage?q=state-${width}`); await arrived;
        await table().locator('.ax-skel-group').waitFor();
        mode = 'error'; releaseRead(); await table().getByRole('button', { name: 'Try again', exact: true }).waitFor();
        await table().getByText('Resource count unavailable', { exact: true }).waitFor();
        assert.equal(await table().locator('.ax-list-card').count(), 0, 'A failed read is never shown as an empty catalogue');
        mode = 'empty'; await table().getByRole('button', { name: 'Try again', exact: true }).click();
        await table().getByText('No matching resources', { exact: true }).waitFor();
        // Retired: pre-batch-18 design (loading/error/empty kept one fixed table-frame height).
        report.checks.push({ name: 'state-frame', width });
    }
    mode = 'malformed'; await page.goto(`${base}/training/manage?q=malformed`); await table().getByRole('button', { name: 'Try again', exact: true }).waitFor();
    mode = 'success'; await table().getByRole('button', { name: 'Try again', exact: true }).click(); await ready();
    // A draft survives real route unmount; a failed save stays visible inside it.
    await page.goto(`${base}/training`); await page.getByRole('button', { name: 'Manage resources', exact: true }).click(); await ready();
    await editFirst(); await field('Title').fill('Retained management draft');
    await page.goBack(); await page.getByRole('button', { name: 'Manage resources', exact: true }).click();
    await drawer().waitFor(); assert.equal(await field('Title').inputValue(), 'Retained management draft');
    mutationMode = 'error'; await drawer().getByRole('button', { name: 'Save changes', exact: true }).click();
    await drawer().getByText('Synthetic save failed. Your draft is retained.', { exact: true }).waitFor();
    assert.equal(await field('Title').inputValue(), 'Retained management draft');
    mutationMode = 'malformed'; await drawer().getByRole('button', { name: 'Save changes', exact: true }).click();
    await drawer().getByText('Could not save the resource. Your changes are retained.', { exact: true }).waitFor();
    assert.equal(await field('Title').inputValue(), 'Retained management draft');
    // Review explicitly incorporates a concurrent source version before any retry.
    mutationMode = 'success'; resources[0].title = 'Another administrator title'; resources[0].revision = token();
    await drawer().getByRole('button', { name: 'Save changes', exact: true }).click();
    await drawer().getByRole('button', { name: 'Load latest details', exact: true }).click();
    await drawer().getByText('Another administrator title', { exact: true }).waitFor();
    assert.equal(await field('Title').inputValue(), 'Retained management draft');
    await drawer().getByRole('button', { name: 'Keep my changes', exact: true }).click();
    mutationMode = 'hold'; const arrivedWrite = new Promise(resolve => { writeArrived = resolve; });
    const beforeWrites = report.mutations.length;
    await drawer().getByRole('button', { name: 'Save changes', exact: true }).click(); await arrivedWrite;
    actorId = '999998'; scope = ['2', '1'];
    const refreshedActor = page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/me');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await refreshedActor;
    assert.equal(await field('Title').inputValue(), 'Retained management draft');
    /* The save button reads "Saving…" while the write is pending. */
    assert.equal(await drawer().getByRole('button', { name: /^(Save changes|Saving…)$/ }).isDisabled(), true);
    await page.evaluate(() => { document.getElementById('training-resource-form').requestSubmit(); document.getElementById('training-resource-form').requestSubmit(); });
    assert.equal(report.mutations.length, beforeWrites + 1, 'Same-turn repeated submits cannot duplicate the write');
    await page.goBack(); await page.getByRole('button', { name: 'Manage resources', exact: true }).click(); await drawer().waitFor();
    assert.equal(await drawer().getByRole('button', { name: /^(Save changes|Saving…)$/ }).isDisabled(), true);
    mutationMode = 'success'; releaseWrite(); await drawer().waitFor({ state: 'hidden' }); await ready();
    assert.equal(resources[0].title, 'Retained management draft');
    await cardAction('Archive');
    resources[0].revision = token(); resources[0].title = 'Latest archive title';
    const archive = page.getByRole('alertdialog', { name: 'Archive Training Resource?' });
    await archive.getByRole('button', { name: 'Archive resource', exact: true }).click();
    await archive.getByRole('button', { name: 'Review latest resource', exact: true }).click();
    await archive.getByText(/Latest archive title/).waitFor();
    await archive.getByRole('button', { name: 'Archive resource', exact: true }).click(); await archive.waitFor({ state: 'hidden' });
    assert.equal(resources[0].status, 'archived');
    // Source metadata matches the actual service envelope; changing a link revokes verification.
    await page.getByRole('button', { name: 'Add resource', exact: true }).first().click();
    await field('Drive share link').fill('https://drive.google.com/file/d/synthetic-only/view');
    await drawer().getByRole('button', { name: 'Verify link', exact: true }).click();
    await field('Title').waitFor(); assert.equal(await field('Title').inputValue(), 'Verified synthetic PDF');
    await drawer().getByRole('button', { name: 'Change link', exact: true }).click();
    assert.equal(await drawer().getByRole('button', { name: 'Save draft', exact: true }).isDisabled(), true);
    await drawer().getByRole('button', { name: 'Verify link', exact: true }).click(); await field('Topic').fill('General');
    mutationMode = 'partial'; await drawer().getByRole('button', { name: 'Save draft', exact: true }).click();
    await drawer().getByText('Could not save the resource. Your changes are retained.', { exact: true }).waitFor();
    assert.equal(await field('Title').inputValue(), 'Verified synthetic PDF');
    assert.equal(await field('Topic').inputValue(), 'General');
    mutationMode = 'duplicate'; await drawer().getByRole('button', { name: 'Save draft', exact: true }).click();
    await drawer().getByText('This Drive file is already in the library. Your details are retained. Choose another source link or check the existing resource.', { exact: true }).waitFor();
    assert.equal(await drawer().getByRole('button', { name: 'Load latest details', exact: true }).count(), 0);
    assert.equal(await field('Topic').inputValue(), 'General');
    await field('Drive share link').fill('https://drive.google.com/file/d/another-synthetic-only/view');
    await drawer().getByRole('button', { name: 'Verify link', exact: true }).click();
    mutationMode = 'success'; await drawer().getByRole('button', { name: 'Save draft', exact: true }).click(); await drawer().waitFor({ state: 'hidden' });
    assert.equal(resources.at(-1).topic, 'General');
    // A cleared login cache must stay clear of an older actor's late mutation.
    await editFirst(); await field('Title').fill('Old actor pending changes');
    mutationMode = 'hold'; const oldWrite = new Promise(resolve => { writeArrived = resolve; });
    await drawer().getByRole('button', { name: 'Save changes', exact: true }).click(); await oldWrite;
    await page.evaluate(async () => { const { queryClient } = await import('/src/api/queryClient.js'); queryClient.clear(); });
    const completedOldWrite = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === '/api/training/resources/2');
    mutationMode = 'success'; releaseWrite(); await completedOldWrite;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const retainedOldDraft = await page.evaluate(async () => { const { queryClient } = await import('/src/api/queryClient.js');
        return queryClient.getQueryCache().getAll().some(query => query.queryKey[1] === 'management-draft' && query.state.data?.form?.title === 'Old actor pending changes'); });
    assert.equal(retainedOldDraft, false);
    assert.equal(await page.getByText('Training resource updated', { exact: true }).count(), 0);
    /* Phone layout (owner 24-Sep-2026): the manage list and its Add / Edit
       drawers on a touch phone at 360 / 390 / 430. */
    report.phoneLayout = [];
    const phoneManage = async phone => {
        mode = 'success'; mutationMode = 'success';
        await phone.goto(`${base}/training/manage`);
        await phone.locator('.training-manage').getByRole('button', { name: 'Edit', exact: true }).first().waitFor({ state: 'attached' });
        await phone.locator('.training-manage button.ax-btn:not([disabled])', { hasText: /^Refresh$/ }).waitFor();
    };
    const phoneDrawer = phone => phone.getByRole('dialog', { name: /^(Add|Edit) Resource$/ });
    const drawerChecks = ['overflow', 'edges', 'rows', 'touch'];
    await phoneSweep(browser, {
        name: 'training-manage', output, results: report.phoneLayout,
        prepare: async phoneContext => { await phoneContext.addInitScript(seedSession); await phoneContext.route('**/*', answer); },
        onPage: phone => phone.on('pageerror', error => report.errors.push(error.message)),
        states: [
            { label: '/training/manage', open: phoneManage },
            { label: 'add drawer', checks: drawerChecks, open: async phone => {
                await phoneManage(phone);
                await phone.getByRole('button', { name: 'Add resource', exact: true }).filter({ visible: true }).first().click();
                await phoneDrawer(phone).getByRole('textbox', { name: 'Drive share link', exact: true }).waitFor();
            } },
            { label: 'edit drawer', checks: drawerChecks, open: async phone => {
                await phoneManage(phone);
                const card = phone.locator('.training-manage .ax-list-card').filter({ has: phone.getByRole('button', { name: 'Edit', exact: true }) }).first();
                await card.locator('button.ax-list-head').click();
                await card.getByRole('button', { name: 'Edit', exact: true }).click();
                await phoneDrawer(phone).getByRole('textbox', { name: 'Title', exact: true }).waitFor();
            } },
        ],
    });
    report.checks.push('phone layout probe 360/390/430');
    role = 'user'; await page.evaluate(() => sessionStorage.setItem('training-management-role', 'user'));
    const beforeRole = report.requests.length; await page.goto(`${base}/training/manage`); await page.waitForURL(`${base}/unauthorized`);
    assert.equal(report.requests.slice(beforeRole).some(query => query.status === 'all'), false);
    assert.equal(await page.getByRole('button', { name: 'Add resource', exact: true }).count(), 0);
    assert.equal(report.errors.length, 0);
    report.checks.push('draft/apply/back', 'General topic preserved', 'first-invalid focus', 'nested discard', 'retained refresh failure',
        'malformed error', 'route-owned draft and pending request', 'visible503 failure', 'malformed save retains draft', 'partial create acknowledgement retains draft', 'metadata409 review and explicit keep', 'single pending write', 'equivalent actor refresh preserves pending draft', 'archive409 review', 'Drive re-verification', 'create duplicate recovery', 'late mutation cannot recreate cleared actor draft or toast', 'staff route guard');
} catch (error) {
    report.failure = error.stack;
    if (page) await page.screenshot({ path: path.join(output, 'training-manage-failure.png'), fullPage: true, timeout: 45000 }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'training-manage-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ widths: report.widths, checks: report.checks, errors: report.errors, mutations: report.mutations.length }));
