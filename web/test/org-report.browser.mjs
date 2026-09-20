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
clearStaleFailure(output, 'org-report-failure.png');
const report = { fixtureOnly: true, checks: [], pageErrors: [], writes: [], blockedExternal: [] };
let mode = 'success'; let release; let waitRead; let holdExport = false; let exportReady; let exportRelease; let failExportPage = false;
let requests = []; let dashboardReads = 0;
const account = (index, status = 'logged_in') => ({ account_type: index === 15 ? 'admin' : 'employee', id: index + 1,
    full_name: index === 0 ? 'Fixture User 1, "quoted"\ncontinued' : `Fixture User ${index + 1}`, email: `fixture${index + 1}@example.invalid`, emp_code: String(index + 1).padStart(5, '0'),
    role: 'user', role_display: 'User', branch_code: index === 15 ? null : 'TEST', created_at: '2024-05-31T18:30:00Z',
    last_login_at: status === 'never' ? null : '2024-06-01T18:29:59Z' });
const dashboard = () => ({ kpis: { branches: 3, users: 16, active_users: 0, categories: null },
    users_by_role: [{ role: 'user', c: 14 }, { role: 'floor_manager', c: 2 }], categories_by_main: [{ main_category: 'pjws', c: 3 }],
    recent_activities: [account(0), account(1)] });
await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true }); let page;
try {
    const context = await browser.newContext();
    await context.addInitScript(() => { localStorage.setItem('sunaar.token', 'synthetic-organization-token'); localStorage.setItem('sunaar.user', JSON.stringify({ id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'Synthetic Administrator' })); });
    await context.route('**/*', async (route) => {
        const request = route.request(); const address = new URL(request.url());
        if (!address.pathname.startsWith('/api/')) { if (address.origin === new URL(base).origin) return route.continue(); report.blockedExternal.push(address.origin); return route.abort(); }
        const endpoint = address.pathname.slice(4);
        /* The shell's stream-ticket POST (and its stream) is the only non-GET allowed; every other write is still recorded below. */
        const live = answerLiveEvents(route); if (live) return live;
        if (request.method() !== 'GET') { report.writes.push(endpoint); return route.fulfill({ status: 403, json: { message: 'Synthetic fixture blocks all writes' } }); }
        if (endpoint === '/auth/me') return route.fulfill({ json: { user: { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'Synthetic Administrator', branch_ids: [] } } });
        if (endpoint === '/targets/incentive') return route.fulfill(mode === 'error'
            ? { status: 503, json: { message: 'Synthetic incentive refresh unavailable' } }
            : { json: { source: 'saved', scheme: { status: 'draft' }, settings: { kitty_negative_deduct_pct: 10, kitty_periods_count: 1, kitty_negative_basis: 'fixed_pct' }, slabs: {}, tagBonuses: [], gates: [], specialTags: [] } });
        if (endpoint === '/org/dashboard' || endpoint === '/org/activity') {
            if (mode === 'slow') await waitRead;
            if (mode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic organization report unavailable' } });
            if (endpoint.endsWith('dashboard')) { dashboardReads++; return route.fulfill({ json: mode === 'empty' ? { kpis: { branches: 0, users: 0, active_users: 0, categories: 0 }, users_by_role: [], categories_by_main: [], recent_activities: [] } : dashboard() }); }
            const args = Object.fromEntries(address.searchParams); requests.push(args);
            const requestedPage = Number(args.page || 1); const status = args.status || 'logged_in';
            if (holdExport && requestedPage === 1) { exportReady?.(); await new Promise((resolve) => { exportRelease = resolve; }); }
            if (failExportPage && requestedPage === 2) { failExportPage = false; return route.fulfill({ status: 503, json: { message: 'Synthetic second export page failed' } }); }
            const total = mode === 'empty' ? 0 : status === 'never' ? 3 : 16;
            const records = Array.from({ length: total }, (_, index) => account(index, status));
            return route.fulfill({ json: { data: records.slice((requestedPage - 1) * 15, requestedPage * 15), pagination: { page: requestedPage, perPage: 15, total, pages: Math.ceil(total / 15) }, counts: { logged_in: mode === 'empty' ? 0 : 16, never: mode === 'empty' ? 0 : 3 }, range: { from: args.from, to: args.to } } });
        }
        return route.fulfill({ status: 503, json: { message: 'Synthetic unrelated endpoint unavailable' } });
    });
    page = await context.newPage(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));
    const noOverflow = async (label) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label);
    const activityUrl = `${base}/org/activity?from=2024-06-01&to=2024-06-01&status=logged_in`;
    const activity = () => page.locator('#org-report-activity');
    const tableState = () => activity().locator('.app-data-table__content');
    const field = (label) => page.getByLabel(label, { exact: true }).filter({ visible: true });
    const openFilters = async () => { if (await page.getByRole('button', { name: /^Filters/ }).isVisible()) await page.getByRole('button', { name: /^Filters/ }).click(); };
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        mode = 'success'; await page.setViewportSize({ width, height: 900 }); await page.goto(`${base}/org/dashboard`);
        await page.getByText('Floor Manager', { exact: true }).waitFor();
        assert.equal(await page.locator('.kpi').filter({ has: page.getByText('Categories', { exact: true }) }).locator('.kpi__value').innerText(), '—');
        assert.equal(await page.locator('.kpi').filter({ has: page.getByText('Active users', { exact: true }) }).locator('.kpi__value').innerText(), '0');
        if (width >= 768) assert.equal(await page.locator('.org-report-breakdown .app-data-table__desktop').evaluateAll((tables) => tables.every((table) => table.scrollWidth <= table.clientWidth + 1)), true, `All dashboard breakdown columns fit at ${width}`);
        await noOverflow(`Organization dashboard overflow ${width}`);
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `org-dashboard-${width}.png`) });
        await page.goto(activityUrl); await activity().getByText('Records: 16', { exact: false }).waitFor();
        await activity().getByRole('button', { name: 'Next page', exact: true }).click(); await page.getByText('Fixture User 16', { exact: true }).waitFor();
        assert.equal(new URL(page.url()).searchParams.get('page'), '2'); await noOverflow(`Organization activity page2 overflow ${width}`);
        await openFilters(); await field('From date · IST').fill('2024-05-01'); await field('Account name, email or employee code').fill('Fixture');
        await page.getByRole('button', { name: 'Apply report', exact: true }).filter({ visible: true }).click();
        await page.waitForURL((url) => url.searchParams.get('q') === 'Fixture' && url.searchParams.get('from') === '2024-05-01');
        assert.equal(new URL(page.url()).searchParams.get('page'), '1');
        await page.getByRole('button', { name: /^No recorded login/ }).click();
        await activity().getByText('Records: 3', { exact: false }).waitFor();
        assert.match(await page.getByRole('button', { name: /^No recorded login/ }).innerText(), /login · 3/);
        await noOverflow(`Organization activity filters/status overflow ${width}`);
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `org-activity-${width}.png`) });
        report.checks.push({ width, dashboardUnknownVsZero: 'pass', activeRosterLabel: 'pass', activityPagination: 'fixed15', appliedUrlFilters: 'pass', statusScope: 'pass', overflow: 'none' });
    }
    await page.setViewportSize({ width: 360, height: 900 }); await page.goto(activityUrl); await activity().getByText('Records: 16', { exact: false }).waitFor();
    await openFilters(); await field('From date · IST').fill(''); const countBeforeValidation = requests.length;
    await page.getByRole('button', { name: 'Apply report', exact: true }).filter({ visible: true }).click();
    await page.getByRole('dialog', { name: 'Filters', exact: true }).waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'From date · IST');
    assert.equal(requests.length, countBeforeValidation);
    await field('From date · IST').fill('2024-06-01'); await page.getByRole('button', { name: 'Apply report', exact: true }).filter({ visible: true }).click();
    mode = 'error'; await page.getByRole('button', { name: 'Refresh', exact: true }).filter({ visible: true }).click();
    await page.getByText('Refresh failed. Previously loaded records remain visible; use Refresh to retry.', { exact: true }).waitFor();
    assert.equal(await activity().getByText('Records: 16', { exact: false }).count(), 1);
    mode = 'success'; await page.getByRole('button', { name: 'Refresh', exact: true }).filter({ visible: true }).click();
    await page.getByText('Refresh failed. Previously loaded records remain visible; use Refresh to retry.', { exact: true }).waitFor({ state: 'hidden' });
    const exportStart = requests.length; holdExport = true; const pendingExport = new Promise((resolve) => { exportReady = resolve; });
    const downloaded = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download', exact: true }).filter({ visible: true }).evaluate((button) => { button.click(); button.click(); }); await pendingExport;
    assert.equal(requests.length, exportStart + 1); holdExport = false; exportRelease();
    const download = await downloaded; const csv = await fs.readFile(await download.path(), 'utf8');
    assert.equal(requests.length, exportStart + 2); assert.match(csv, /Fixture User 16/);assert.match(csv, /^\uFEFF?# Report,/); assert.match(csv, /"Fixture User 1, ""quoted""\ncontinued"/);
    assert.ok(requests.slice(exportStart).every((args) => args.from === '2024-06-01' && args.to === '2024-06-01' && args.status === 'logged_in'));
    const beforeFailed = requests.length; failExportPage = true; let unexpectedDownload = false;
    const detect = () => { unexpectedDownload = true; }; page.on('download', detect);
    await page.getByRole('button', { name: 'Download', exact: true }).filter({ visible: true }).click();
    await page.getByText('Synthetic second export page failed', { exact: true }).waitFor(); page.off('download', detect);
    assert.equal(unexpectedDownload, false); assert.equal(requests.length, beforeFailed + 2);
    const retried = page.waitForEvent('download'); await page.getByRole('button', { name: 'Download', exact: true }).filter({ visible: true }).click(); await retried;
    report.checks.push({ invalidDateFocus: 'pass', noRequestOnInvalidApply: 'pass', failedRefreshRetainsRows: 'pass', refreshRetry: 'pass', duplicateDownloadGuard: 'pass', fullFilteredCsv: '16 records', csvEscaping: 'pass', failedSecondPageNoPartialDownload: 'pass', exportRetry: 'pass' });
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 }); mode = 'slow'; waitRead = new Promise((resolve) => { release = resolve; }); await page.goto(activityUrl);
        await activity().locator('.is-loading').waitFor(); const loadingBox = await tableState().boundingBox();
        mode = 'error'; release(); await activity().getByText('Could Not Load Records', { exact: true }).waitFor(); const errorBox = await tableState().boundingBox();
        mode = 'empty'; await activity().getByRole('button', { name: 'Try again', exact: true }).click();
        await activity().getByText('No Recorded Logins In This Range', { exact: true }).waitFor(); const emptyBox = await tableState().boundingBox();
        assert.ok(Math.abs(loadingBox.height - errorBox.height) <= 2); assert.ok(Math.abs(errorBox.height - emptyBox.height) <= 2);
        assert.ok(Math.abs(loadingBox.y - errorBox.y) <= 2); assert.ok(Math.abs(errorBox.y - emptyBox.y) <= 2);
        await noOverflow(`Organization activity states overflow ${width}`);
        mode = 'slow'; waitRead = new Promise((resolve) => { release = resolve; }); await page.goto(`${base}/org/dashboard`);
        const snapshot = page.locator('#org-report-snapshot .app-data-table__content'); await page.locator('#org-report-snapshot .is-loading').waitFor(); const dashLoading = await snapshot.boundingBox();
        mode = 'error'; release(); await page.locator('#org-report-snapshot').getByText('Could Not Load Records', { exact: true }).waitFor(); const dashError = await snapshot.boundingBox();
        mode = 'empty'; await page.getByRole('button', { name: 'Refresh dashboard', exact: true }).click();
        await page.getByText('No Account Snapshots Yet', { exact: true }).waitFor(); const dashEmpty = await snapshot.boundingBox();
        assert.ok(Math.abs(dashLoading.height - dashError.height) <= 2); assert.ok(Math.abs(dashError.height - dashEmpty.height) <= 2);
        assert.ok(Math.abs(dashLoading.y - dashError.y) <= 2); assert.ok(Math.abs(dashError.y - dashEmpty.y) <= 2);
        report.checks.push({ width, stableActivity: { loadingBox, errorBox, emptyBox }, stableDashboard: { dashLoading, dashError, dashEmpty }, emptyAndErrorRetry: 'pass' });
    }
    mode = 'success'; await page.goto(`${base}/targets/incentive`); await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.locator('#inc-negative-cut').fill('7'); mode = 'error';
    await page.getByRole('button', { name: 'Refresh config', exact: true }).click();
    await page.getByText('Refresh failed. Your visible configuration and draft are retained.', { exact: true }).waitFor();
    assert.equal(await page.locator('#inc-negative-cut').inputValue(), '7'); mode = 'success';
    await page.getByRole('button', { name: 'Refresh config', exact: true }).click();
    await page.getByText('Refresh failed. Your visible configuration and draft are retained.', { exact: true }).waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#inc-negative-cut').inputValue(), '7');
    report.checks.push({ incentiveBackgroundErrorNotice: 'pass', incentiveDraftRetainedThroughRefreshRetry: 'pass' });
    assert.deepEqual(report.pageErrors, []); assert.deepEqual(report.writes, []);
} catch (error) {
    report.failure = error.message;
    if (page) { report.failureBody = await page.locator('body').innerText().catch(() => 'Unavailable'); report.overflow = await page.evaluate(() => [...document.querySelectorAll('#main-content *')].filter((element) => element.getBoundingClientRect().right > innerWidth + 1).slice(0, 20).map((element) => ({ tag: element.tagName, className: element.className, right: element.getBoundingClientRect().right }))); await page.screenshot({ path: path.join(output, 'org-report-failure.png') }).catch(() => {}); }
    throw error;
} finally { release?.(); exportRelease?.(); await fs.writeFile(path.join(output, 'org-report-browser.json'), JSON.stringify(report, null, 2)); await browser.close(); }
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors, writes: report.writes }, null, 2));
