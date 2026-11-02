/* Super Admin RSO target-list removal and Kitty sync-health acceptance.
 * Every API request is synthetic. The fixture guard rejects any Vite server
 * whose proxy can reach a real backend; unexpected writes fail this test.
 * Run with SUNAAR_QA_BASE and SUNAAR_QA_NODE_MODULES against fixture-mode Vite. */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { evidenceDir, clearStaleFailure } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.SUNAAR_QA_NODE_MODULES ? path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE;
await assertFixtureServer(base);
const output = evidenceDir();
await fs.mkdir(output, { recursive: true });
clearStaleFailure(output, 'rso-target-removal-failure.png');
const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
const relativeMonth = (offset) => { const [year, number] = month.split('-').map(Number); const date = new Date(Date.UTC(year, number - 1 + offset, 1)); return date.toISOString().slice(0, 7); };
const prior = relativeMonth(-1), future = relativeMonth(1);
const actor = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'Synthetic Administrator', branch_ids: [] };
const rowsOf = (count = 3) => Array.from({ length: count }, (_, i) => ({
    emp_code: String(900101 + i), rso_key: `E:${900101 + i}`, rso_name: `Synthetic RSO ${String(i + 1).padStart(2, '0')}`,
    user_exists: true, branch_code: 'QA1', salary: '20000.00', heads: { sale: { multiple: '10.0000' }, kitty: { multiple: '6.0000' } },
}));
let db, removed, versions, nextError, releaseWrite, holdWrite, removedMode, releaseRemoved, omitVersion;
const reset = (count = 3) => { db = rowsOf(count); removed = new Map(); versions = new Map(); nextError = null; holdWrite = false; removedMode = 'loaded'; omitVersion = false; };
reset();
const version = (key) => `removal-${versions.get(key) || 0}`;
const hidden = (row, selected) => removed.has(row.rso_key) && removed.get(row.rso_key) <= selected;
const evidence = { fixtureOnly: true, checks: [], views: [], writes: [], pageErrors: [], nativeDialogs: [], externalRequests: [], unexpectedWrites: [], routeErrors: [] };
let kittyMode = 'exact';
const installRoutes = async (context, user = actor) => {
    await context.addInitScript((session) => { localStorage.setItem('sunaar.token', 'synthetic-target-removal-token'); localStorage.setItem('sunaar.user', JSON.stringify(session)); }, user);
    await context.route('**/*', async (route) => {
        const request = route.request(), url = new URL(request.url());
        if (url.origin !== new URL(base).origin) { evidence.externalRequests.push(url.origin); return route.abort(); }
        if (!url.pathname.startsWith('/api/')) return route.continue();
        const live = answerLiveEvents(route); if (live) return live;
        const endpoint = url.pathname.slice(4), method = request.method(), selected = url.searchParams.get('month') || month;
        const respond = (json, status = 200) => route.fulfill({ json, status });
        try {
            if (endpoint === '/auth/me') return respond({ user });
            if (endpoint === '/targets/rso' && method === 'GET') {
                const query = (url.searchParams.get('q') || '').toLowerCase();
                const all = db.filter((row) => !hidden(row, selected) && `${row.rso_name} ${row.emp_code}`.toLowerCase().includes(query));
                const page = Math.max(1, Number(url.searchParams.get('page') || 1));
                return respond({ scheme: { id: 777, month: selected, status: 'draft' }, total: all.length, page, perPage: 50, pages: Math.ceil(all.length / 50), rows: all.slice((page - 1) * 50, page * 50).map((row) => ({ ...structuredClone(row), ...(omitVersion ? {} : { removal_version: version(row.rso_key) }) })) });
            }
            if (endpoint === '/targets/rso-removed' && method === 'GET') {
                evidence.views.push({ endpoint, selected, role: user.role });
                if (user.role !== 'super_admin') return respond({ message: 'Only Super Admin may view removed RSOs.' }, 403);
                if (removedMode === 'loading') await new Promise((resolve) => { releaseRemoved = resolve; });
                if (removedMode === 'error') return respond({ message: 'Synthetic removed list unavailable.' }, 503);
                const query = (url.searchParams.get('q') || '').toLowerCase();
                const all = db.filter((row) => hidden(row, selected) && `${row.rso_name} ${row.emp_code}`.toLowerCase().includes(query)).map((row) => ({ rso_key: row.rso_key, rso_name: row.rso_name, emp_code: row.emp_code, removed_from_month: removed.get(row.rso_key), removal_version: version(row.rso_key) }));
                const page = Math.max(1, Number(url.searchParams.get('page') || 1));
                return respond({ rows: all.slice((page - 1) * 50, page * 50), total: all.length, page, pages: Math.ceil(all.length / 50), perPage: 50 });
            }
            if (endpoint === '/targets/rso-removal' && method === 'POST') {
                const body = request.postDataJSON(), write = { body, role: user.role, status: 200 }; evidence.writes.push(write);
                const refuse = (status, code, message) => { write.status = status; return respond({ code, message }, status); };
                if (holdWrite) { holdWrite = false; await new Promise((resolve) => { releaseWrite = resolve; }); }
                if (user.role !== 'super_admin') return refuse(403, 'FORBIDDEN', 'Only Super Admin may remove or restore RSOs.');
                if (nextError) { const error = nextError; nextError = null; return refuse(error.status, error.code, error.message); }
                if (!body.removal_version) return refuse(422, 'CONFIG_NOT_LOADED', 'Load the RSO before changing removal.');
                if (body.removal_version !== version(body.rso_key)) return refuse(409, 'CONFIG_CHANGED', 'The RSO removal status changed. Reload and review the latest row.');
                assert.ok(/^\d{4}-\d{2}$/.test(body.month)); assert.equal(typeof body.removed, 'boolean');
                assert.match(body.rso_key, /^E:\d+$/, 'removal identity must use the canonical numeric employee code');
                assert.ok(typeof body.reason === 'string' && body.reason.trim().length >= 3 && body.reason.trim().length <= 500);
                assert.ok(db.some((row) => row.rso_key === body.rso_key));
                if (body.removed) removed.set(body.rso_key, body.month); else removed.delete(body.rso_key);
                versions.set(body.rso_key, (versions.get(body.rso_key) || 0) + 1);
                return respond({ ok: true, changed: true, rso_key: body.rso_key, removed_from_month: removed.get(body.rso_key) || null, removal_version: version(body.rso_key) });
            }
            if (method === 'GET' && ['/targets/rso-missing', '/targets/rso-untargeted'].includes(endpoint)) return respond({ rows: [], total: 0, page: 1, pages: 0, perPage: 50 });
            if (endpoint === '/targets/incentive' && method === 'GET') return respond({ scheme: { id: 777, status: 'draft' }, source: 'saved', settings: { kitty_periods_count: 1 }, slabs: {}, gates: [], tagBonuses: [], specialTags: [] });
            if (endpoint === '/targets/dashboard' && method === 'GET') return respond({ scheme: { month: selected }, stores: [], rsos: [], rows: [], branches: [], actualWindow: { available: false } });
            if (endpoint === '/kitty/config' && method === 'GET') return respond({ month: selected, default: 6, perScheme: {}, schemes: ['BDN', 'YGS'], registry: [], fingerprint: 'synthetic-cutoffs' });
            if (endpoint === '/kitty/status' && method === 'GET') {
                const syncLog = [{ id: 52, month_key: `${selected}-02`, source: 'intraday-cron', status: 'failed', started_at: `${selected}-02T05:10:00Z`, inserted: null, error: 'SOURCE_REPORT_INCOMPLETE: Login failure. Password=DO_NOT_SHOW_SYNTHETIC_SECRET; linked server internal.example.test unavailable' },
                    { id: 51, month_key: `${selected}-02`, source: 'observed-recovery', status: 'partial', started_at: `${selected}-02T05:00:00Z`, inserted: 2, error: '{"code":"KITTY_OBSERVED_DAY_RECOVERY","source_completeness":"unverified"}' }];
                const result = { syncLog, healQueue: [] };
                if (kittyMode !== 'legacy') result.monthStatus = { month: selected, lastSuccessfulSync: kittyMode === 'none' ? null : { id: 1, month_key: selected, source: 'cron', started_at: `${selected}-01T04:30:00Z`, finished_at: `${selected}-01T04:31:00Z`, inserted: 40, status: 'success' } };
                evidence.views.push({ endpoint, selected, kittyMode }); return respond(result);
            }
            if (method !== 'GET') evidence.unexpectedWrites.push({ endpoint, method });
            return respond({ rows: [], data: [], events: [], branches: [], total: 0, count: 0, unread: 0, pages: 0 });
        } catch (error) { evidence.routeErrors.push(`${method} ${endpoint}: ${error.message}`); return respond({ message: 'Synthetic fixture contract failed.' }, 500).catch(() => {}); }
    });
};

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const deadline = setTimeout(() => browser.close().catch(() => {}), 360000);
let page;
try {
    const context = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 1240, height: 1000 } });
    await installRoutes(context); page = await context.newPage(); page.setDefaultTimeout(12000);
    page.on('pageerror', (error) => evidence.pageErrors.push(error.message));
    page.on('dialog', (dialog) => { evidence.nativeDialogs.push(dialog.type()); dialog.dismiss().catch(() => {}); });
    const button = (label) => page.getByRole('button', { name: label, exact: true }).filter({ visible: true }).first();
    const grid = () => page.locator('#tgx-rso-targets');
    const card = (code = '900101') => grid().locator('.tgs-card').filter({ has: page.getByRole('heading', { name: new RegExp(` · ${code}$`) }) });
    const removalButton = (code = '900101') => card(code).getByRole('button', { name: /^Remove .+ from targets$/ });
    const dialog = () => page.getByRole('alertdialog');
    const reason = () => dialog().getByLabel(/^Reason \(required\)/);
    const dialogButton = (label) => dialog().getByRole('button', { name: label, exact: true });
    const ready = async () => { await grid().waitFor(); await page.waitForFunction(() => [...document.querySelectorAll('button')].some((node) => node.textContent.trim() === 'Edit' && !node.disabled)); };
    const visit = async (selected = month) => { await page.goto(`${base}/targets/set/rso?month=${selected}`, { waitUntil: 'domcontentloaded' }); await ready(); };
    const noOverflow = async (label) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), label);
    const closeDialog = async (label = 'Cancel') => { await dialogButton(label).click(); await dialog().waitFor({ state: 'detached' }); };
    const remove = async (code = '900101', text = 'Synthetic departure') => { await removalButton(code).click(); await reason().fill(text); await dialogButton('Remove from targets').click(); await dialog().waitFor({ state: 'detached' }); await removalButton(code).waitFor({ state: 'detached' }); };
    const removedSection = () => page.locator('#tgx-rso-removed');
    const restoreButton = async (code = '900101') => {
        const section = removedSection(); await section.waitFor();
        const show = section.getByRole('button', { name: /^Show/ }); if (await show.count()) await show.first().click();
        const row = section.locator('.ax-list-card').filter({ hasText: code });
        await row.waitFor(); if (await row.getAttribute('data-open') !== 'true') await row.locator('.ax-list-head').click();
        return row.getByRole('button', { name: 'Restore to targets', exact: true });
    };

    await visit(); await removalButton().click();
    assert.match(await dialog().innerText(), /Synthetic RSO 01/);
    assert.match(await dialog().innerText(), /history|saved|payout/i);
    assert.ok(await dialogButton('Remove from targets').isDisabled());
    await reason().fill('no'); assert.ok(await dialogButton('Remove from targets').isDisabled());
    assert.equal(await reason().getAttribute('maxlength'), '500');
    await closeDialog(); assert.equal(evidence.writes.length, 0, 'Cancel sends no removal');
    await removalButton().click(); await reason().waitFor(); await page.keyboard.press('Escape');
    await dialog().waitFor({ state: 'detached' }); assert.equal(evidence.writes.length, 0, 'Escape sends no removal');
    evidence.checks.push('Named removal confirmation, required bounded reason, cancellation without a write');

    await removalButton().click(); await reason().fill('Synthetic employee left');
    nextError = { status: 422, code: 'REASON_REQUIRED', message: 'Synthetic reason refusal.' };
    await dialogButton('Remove from targets').click(); await dialog().getByText('Synthetic reason refusal.', { exact: true }).waitFor();
    assert.equal(await reason().inputValue(), 'Synthetic employee left'); assert.equal(removed.size, 0);
    holdWrite = true; await dialogButton('Remove from targets').click();
    await page.waitForFunction(() => document.querySelector('[role="alertdialog"] button:disabled') !== null);
    assert.ok(await dialogButton('Cancel').isDisabled(), 'Cancellation is disabled during mutation');
    const countBefore = evidence.writes.length; await dialogButton('Remove from targets').click({ force: true, timeout: 500 }).catch(() => {});
    assert.equal(evidence.writes.length, countBefore, 'Busy control prevents duplicate write');
    releaseWrite(); await dialog().waitFor({ state: 'detached' }); await removalButton().waitFor({ state: 'detached' });
    assert.equal(removed.get('E:900101'), month); assert.equal(db[0].salary, '20000.00'); assert.equal(db[0].heads.sale.multiple, '10.0000');
    await page.waitForFunction(() => document.activeElement?.textContent.trim() === 'Edit');
    assert.deepEqual(Object.keys(evidence.writes.at(-1).body).sort(), ['month', 'reason', 'removal_version', 'removed', 'rso_key']);
    evidence.checks.push('Reason refusal stays open; retry, busy/duplicate protection and immutable saved targets');

    await visit(); assert.equal(await removalButton().count(), 0, 'Removal survives reload');
    await visit(prior); await removalButton().waitFor();
    await visit(future); assert.equal(await removalButton().count(), 0, 'Removal applies to following months');
    await visit(); await (await restoreButton()).click();
    assert.ok(await dialogButton('Restore to targets').isDisabled());
    const beforeRestoreCancel = evidence.writes.length; await closeDialog(); assert.equal(evidence.writes.length, beforeRestoreCancel);
    await (await restoreButton()).click(); await reason().fill('Synthetic restore mistake');
    nextError = { status: 422, code: 'REASON_REQUIRED', message: 'Synthetic restore reason refusal.' };
    await dialogButton('Restore to targets').click(); await dialog().getByText('Synthetic restore reason refusal.', { exact: true }).waitFor();
    assert.equal(await reason().inputValue(), 'Synthetic restore mistake'); assert.equal(removed.size, 1);
    await dialogButton('Restore to targets').click(); await dialog().waitFor({ state: 'detached' }); await removalButton().waitFor();
    assert.equal(removed.size, 0); evidence.checks.push('Removed queue, prior history, future exclusion, reload and restoration');

    await removalButton().click(); await reason().fill('Synthetic stale action'); versions.set('E:900101', 99);
    await dialogButton('Remove from targets').click(); await dialog().getByText(/This RSO changed/i).waitFor();
    assert.equal(await reason().inputValue(), 'Synthetic stale action'); assert.equal(removed.size, 0);
    await closeDialog(); evidence.checks.push('Stale removal rejected; reason kept and no roster change');

    reset(); await visit(); await button('Edit').click();
    const salary = card().getByLabel('Salary (₹)', { exact: true }); await salary.fill('23000');
    await removalButton().click(); await dialog().waitFor();
    assert.match(await dialog().innerText(), /discarded only after this action succeeds/);
    await reason().fill('Synthetic departure with unsaved target');
    nextError = { status: 503, code: 'TEMPORARILY_UNAVAILABLE', message: 'Synthetic removal temporarily unavailable.' };
    await dialogButton('Remove from targets').click(); await dialog().getByText('Synthetic removal temporarily unavailable.', { exact: true }).waitFor();
    assert.equal(await reason().inputValue(), 'Synthetic departure with unsaved target'); assert.equal(await salary.inputValue(), '23000');
    await dialogButton('Cancel').click(); await dialog().waitFor({ state: 'detached' });
    assert.equal(await salary.inputValue(), '23000'); evidence.checks.push('Dirty target changes and reason survive network failure and cancellation');
    await button('Cancel').click(); await dialogButton('Discard changes').click(); await dialog().waitFor({ state: 'detached' });

    reset(); omitVersion = true; await visit(); assert.ok(await removalButton().isDisabled());
    evidence.checks.push('Old backend without a removal version cannot perform removal');

    reset(); removedMode = 'loading'; await visit(); await button('Show removed RSOs').click();
    await removedSection().getByRole('status', { name: 'Loading removed RSOs', exact: true }).waitFor();
    removedMode = 'loaded'; releaseRemoved(); await removedSection().getByText('No RSOs removed for this month', { exact: true }).waitFor();
    removedMode = 'error'; await visit(); await button('Show removed RSOs').click();
    await removedSection().getByRole('heading', { name: 'Could not load removed RSOs', exact: true }).waitFor();
    removedMode = 'loaded'; await removedSection().getByRole('button', { name: 'Try again', exact: true }).click();
    await removedSection().getByText('No RSOs removed for this month', { exact: true }).waitFor();
    evidence.checks.push('Removed roster loading, empty, failure and retry states stay in its section');

    reset(51); await visit(); await grid().getByRole('button', { name: /Next page/i }).click(); await removalButton('900151').waitFor();
    await remove('900151'); await removalButton('900101').waitFor();
    assert.equal(await grid().locator('.tgs-card').count(), 50); evidence.checks.push('Last row removal returns to the remaining page');

    for (const role of ['admin', 'branch_manager']) {
        const roleContext = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 1240, height: 900 } });
        await installRoutes(roleContext, { ...actor, role, account_type: role === 'admin' ? 'admin' : 'employee', branch_ids: [1] });
        const rolePage = await roleContext.newPage(); rolePage.on('pageerror', (error) => evidence.pageErrors.push(error.message));
        const viewStart = evidence.views.length; await rolePage.goto(`${base}/targets/set/rso?month=${month}`);
        if (role === 'admin') await rolePage.locator('#tgx-rso-targets .tgs-card').first().waitFor();
        else await rolePage.waitForURL('**/unauthorized');
        assert.equal(await rolePage.getByRole('button', { name: /^Remove .+ from targets$/ }).count(), 0);
        assert.equal(await rolePage.getByRole('button', { name: 'Restore to targets', exact: true }).count(), 0);
        assert.equal(evidence.views.slice(viewStart).filter((row) => row.endpoint === '/targets/rso-removed').length, 0, `${role} should not query restricted removed roster`);
        await roleContext.close();
    }
    evidence.checks.push('Admin and Branch Manager have no removal or restoration controls or restricted-list calls');

    reset(); removed.set('E:900103', month);
    for (const width of [360, 905, 1240, 390, 430, 768, 1024, 1280, 1440]) for (const theme of ['light', 'dark', 'ai']) {
        await page.setViewportSize({ width, height: 1000 }); await page.evaluate((value) => localStorage.setItem('sunaar-theme', value), theme); await visit();
        assert.equal(await page.locator('.ax-root').getAttribute('data-theme'), theme); await noOverflow(`RSO ${width} ${theme}`);
        const action = removalButton(); await action.scrollIntoViewIfNeeded();
        if (width < 600) { const size = await action.boundingBox(); assert.ok(size.width >= 44 && size.height >= 44, `Remove touch target ${width} ${theme}`); }
        await action.click(); await reason().waitFor(); await noOverflow(`Dialog ${width} ${theme}`);
        if (width === 1240) {
            await page.addScriptTag({ content: await fs.readFile(new URL('../node_modules/axe-core/axe.min.js', import.meta.url), 'utf8') });
            const violations = await page.evaluate(async () => (await window.axe.run(document.querySelector('[role="alertdialog"]'), { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } })).violations.map((item) => ({ id: item.id, impact: item.impact, nodes: item.nodes.length })));
            assert.deepEqual(violations, [], `removal dialog accessibility ${theme}`);
        }
        await page.screenshot({ path: path.join(output, `rso-removal-${width}-${theme}.png`) });
        await closeDialog(); await (await restoreButton('900103')).scrollIntoViewIfNeeded(); await noOverflow(`Removed queue ${width} ${theme}`);
        evidence.views.push({ kind: 'layout', width, theme });
    }
    evidence.checks.push('RSO read/removal dialog/removed list: 9 widths × light/dark/AI, mobile touch targets and no page overflow');
    evidence.checks.push('Keyboard Escape cancels without writes; removal dialog axe checks pass in light/dark/AI');

    for (const mode of ['exact', 'none', 'legacy']) {
        kittyMode = mode; await page.goto(`${base}/targets/kitty?month=${month}`); await page.getByText('Last full-month sync', { exact: true }).waitFor();
        const text = await page.locator('body').innerText();
        assert.ok(!text.includes('DO_NOT_SHOW_SYNTHETIC_SECRET') && !text.includes('internal.example.test'));
        await page.getByText('Source login or network failed. Saved data kept; retry pending.', { exact: true }).waitFor();
        await button('Report Sync Health').waitFor();
        if (mode === 'exact') assert.ok(!text.includes('No full-month sync recorded') && !text.includes('Not recorded in recent history'));
        if (mode === 'none') await page.getByText('No full-month sync recorded', { exact: true }).waitFor();
        if (mode === 'legacy') await page.getByText('Not recorded in recent history', { exact: true }).waitFor();
    }
    evidence.checks.push('Kitty selected-month exact success outside recent log, genuine no-success and legacy fallback; safe failure explanation');
    kittyMode = 'exact';
    for (const width of [360, 905, 1240]) for (const theme of ['light', 'dark', 'ai']) {
        await page.setViewportSize({ width, height: 1000 }); await page.evaluate((value) => localStorage.setItem('sunaar-theme', value), theme);
        await page.goto(`${base}/targets/kitty?month=${month}`); await button('Report Sync Health').waitFor(); await noOverflow(`Kitty ${width} ${theme}`);
        await button('Report Sync Health').scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(output, `kitty-sync-health-${width}-${theme}.png`) });
    }
    evidence.checks.push('Kitty sync-health explanation: 360/905/1240 × light/dark/AI');
    assert.deepEqual(evidence.pageErrors, []); assert.deepEqual(evidence.nativeDialogs, []); assert.deepEqual(evidence.externalRequests, []); assert.deepEqual(evidence.unexpectedWrites, []); assert.deepEqual(evidence.routeErrors, []);
} catch (error) {
    evidence.failure = error.message;
    if (page) { evidence.failureBody = await page.locator('body').innerText().catch(() => 'Unavailable'); await page.screenshot({ path: path.join(output, 'rso-target-removal-failure.png') }).catch(() => {}); }
    throw error;
} finally {
    clearTimeout(deadline); await fs.writeFile(path.join(output, 'rso-target-removal-browser.json'), JSON.stringify(evidence, null, 2)); await browser.close();
}
console.log(JSON.stringify({ checks: evidence.checks.length, views: evidence.views.length, writes: evidence.writes.length, pageErrors: evidence.pageErrors, evidence: output }, null, 2));
