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
    const seedSession = () => { localStorage.setItem('sunaar.token', 'synthetic-organization-token'); localStorage.setItem('sunaar.user', JSON.stringify({ id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'Synthetic Administrator' })); };
    await context.addInitScript(seedSession);
    const answer = async (route) => {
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
            /* 60 recorded logins: two pages at the fixed 50, so the export has a second page to fail. */
            const total = mode === 'empty' ? 0 : status === 'never' ? 3 : 60;
            const records = Array.from({ length: total }, (_, index) => account(index, status));
            return route.fulfill({ json: { data: records.slice((requestedPage - 1) * 50, requestedPage * 50), pagination: { page: requestedPage, perPage: 50, total, pages: Math.ceil(total / 50) }, counts: { logged_in: mode === 'empty' ? 0 : 60, never: mode === 'empty' ? 0 : 3 }, range: { from: args.from, to: args.to } } });
        }
        return route.fulfill({ status: 503, json: { message: 'Synthetic unrelated endpoint unavailable' } });
    };
    await context.route('**/*', answer);
    page = await context.newPage(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));
    /* Batch-18 (anvatrix) pages: KPI / status counts are Stats, rows are RecordList cards, the report filters sit in the
       Tools bar (a "Filters" sheet under 600px), dates are picked from the DateField calendar and the login status is a
       "Login status" select. A control the user cannot reach is an app finding: it is recorded, the run reaches the
       control another way so the business checks after it still run, and the findings are asserted at the end. */
    report.appFindings = []; const finding = (text) => { if (!report.appFindings.includes(text)) report.appFindings.push(text); };
    const noOverflow = async (label) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label);
    const activityUrl = `${base}/org/activity?from=2024-06-01&to=2024-06-01&status=logged_in`;
    const activity = () => page.locator('#org-report-activity');
    const main = () => page.locator('#main-content');
    const stat = (label) => page.locator('.ax-stat').filter({ has: page.locator('.ax-stat-eyebrow', { hasText: new RegExp(`^${label}$`, 'i') }) }).locator('.ax-stat-value');
    const visibleButton = (name) => page.getByRole('button', { name, exact: true }).filter({ visible: true });
    const filtersSheet = () => page.getByRole('dialog', { name: 'Filters', exact: true });
    const openFilters = async () => { const fab = page.getByRole('button', { name: /^Filters/ }).filter({ visible: true }); if (await fab.count() && !(await filtersSheet().isVisible())) await fab.first().click(); };
    const closeFilters = async () => { if (await filtersSheet().isVisible()) await filtersSheet().locator('.ax-modal-foot').getByRole('button', { name: 'Done', exact: true }).click(); await filtersSheet().waitFor({ state: 'hidden' }); };
    const clickOrRecord = async (locator, text) => { try { await locator.click({ timeout: 4000 }); } catch { finding(text); await locator.dispatchEvent('click'); } };
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const pickDate = async (label, ymd) => {
        await page.getByLabel(label, { exact: true }).filter({ visible: true }).click();
        const [year, month, day] = ymd.split('-').map(Number);
        for (let guard = 0; guard < 36; guard++) {
            const [name, shownYear] = (await page.locator('.ax-dp-switch').filter({ visible: true }).textContent()).trim().split(' ');
            const shown = Number(shownYear) * 12 + MONTHS.indexOf(name); const wanted = year * 12 + month - 1;
            if (shown === wanted) break;
            await visibleButton(shown > wanted ? 'Previous month' : 'Next month').click();
        }
        await page.locator('.ax-dp-day:not([data-outside])').filter({ visible: true }).filter({ hasText: new RegExp(`^${day}$`) }).click();
        await page.locator('.ax-dp-day').filter({ visible: true }).first().waitFor({ state: 'hidden' });
    };
    const chooseStatus = async (label) => {
        await page.getByRole('combobox', { name: 'Login status', exact: true }).filter({ visible: true }).click();
        await page.getByRole('option', { name: label, exact: true }).filter({ visible: true }).click();
    };
    const applyReport = (width) => clickOrRecord(visibleButton('Apply report'), `"Apply report" is covered by the search box at ${width}px`);
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        mode = 'success'; await page.setViewportSize({ width, height: 900 }); await page.goto(`${base}/org/dashboard`);
        await main().getByText('Floor Manager', { exact: true }).first().waitFor();
        /* Missing is never zero: the unknown category count reads "Not recorded" (it read "—" before batch 18); a real 0 stays 0. */
        assert.equal((await stat('Categories').textContent()).trim(), 'Not recorded');
        assert.equal((await stat('Active users').textContent()).trim(), '0');
        assert.equal(await page.locator('.org-report-stack .ax-list-card').evaluateAll((cards) => cards.length > 0 && cards.every((card) => card.scrollWidth <= card.clientWidth + 1)), true, `All dashboard breakdown cards fit at ${width}`);
        await noOverflow(`Organization dashboard overflow ${width}`);
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `org-dashboard-${width}.png`) });
        await page.goto(activityUrl); await activity().getByText('Records: 60', { exact: false }).waitFor();
        await activity().getByRole('button', { name: 'Next page', exact: true }).click(); await activity().getByText('Fixture User 60', { exact: true }).first().waitFor();
        assert.equal(new URL(page.url()).searchParams.get('page'), '2'); await noOverflow(`Organization activity page2 overflow ${width}`);
        await openFilters(); await pickDate('From date · IST', '2024-05-01'); await closeFilters();
        await page.getByRole('searchbox', { name: 'Account name, email or employee code', exact: true }).filter({ visible: true }).fill('Fixture');
        await applyReport(width);
        await page.waitForURL((url) => url.searchParams.get('q') === 'Fixture' && url.searchParams.get('from') === '2024-05-01');
        assert.equal(new URL(page.url()).searchParams.get('page'), '1');
        await openFilters(); await chooseStatus('No recorded login'); await closeFilters();
        await activity().getByText('Records: 3', { exact: false }).waitFor();
        assert.equal(new URL(page.url()).searchParams.get('status'), 'never');
        assert.equal((await stat('No recorded login').textContent()).trim(), '3');
        await noOverflow(`Organization activity filters/status overflow ${width}`);
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `org-activity-${width}.png`) });
        report.checks.push({ width, dashboardUnknownVsZero: 'pass', activityPagination: 'fixed50', appliedUrlFilters: 'pass', statusScope: 'pass', overflow: 'none' });
    }
    await page.setViewportSize({ width: 360, height: 900 }); await page.goto(activityUrl); await activity().getByText('Records: 60', { exact: false }).waitFor();
    /* Retired: pre-batch-18 design (blanking the From date field). The anvatrix DateField is picked from a calendar and
       cannot be blanked, so the invalid selection a user can still make — a start after the end — is used instead. */
    await openFilters(); await pickDate('From date · IST', '2024-06-02'); await closeFilters(); const countBeforeValidation = requests.length;
    await applyReport(360);
    await page.getByRole('alert').filter({ hasText: 'Start date must be on or before end date.' }).waitFor();
    assert.equal(requests.length, countBeforeValidation, 'an invalid selection sends no request');
    assert.equal(new URL(page.url()).searchParams.get('from'), '2024-06-01', 'and applies nothing');
    /* At 360 the dates live in the Filters sheet, so focus goes to the trigger that opens it (the field itself when inline). */
    const focused = await page.evaluate(() => ({ label: document.activeElement?.getAttribute('aria-label'), text: document.activeElement?.textContent || '' }));
    if (focused.label !== 'From date · IST' && !/^Filters/.test(focused.text)) finding('An invalid report date no longer takes focus to the From date field or the Filters trigger that holds it');
    await openFilters(); await pickDate('From date · IST', '2024-06-01'); await closeFilters(); await applyReport(360);
    await page.getByText('Start date must be on or before end date.', { exact: true }).waitFor({ state: 'hidden' });
    mode = 'error'; await visibleButton('Refresh').click();
    await main().getByText('Previously loaded records remain visible; use Refresh to retry.', { exact: true }).waitFor();
    assert.equal(await activity().getByText('Records: 60', { exact: false }).count(), 1);
    mode = 'success'; await visibleButton('Refresh').click();
    await main().getByText('Previously loaded records remain visible; use Refresh to retry.', { exact: true }).waitFor({ state: 'hidden' });
    if (!(await visibleButton('Download').count())) finding('360px: no visible "Download" on Recent Activity (PageHeader primary hidden at 904px and under)');
    await page.setViewportSize({ width: 1440, height: 900 }); await visibleButton('Download').waitFor();
    const exportStart = requests.length; holdExport = true; const pendingExport = new Promise((resolve) => { exportReady = resolve; });
    const downloaded = page.waitForEvent('download');
    await visibleButton('Download').evaluate((button) => { button.click(); button.click(); }); await pendingExport;
    assert.equal(requests.length, exportStart + 1); holdExport = false; exportRelease();
    const download = await downloaded; const csv = await fs.readFile(await download.path(), 'utf8');
    assert.equal(requests.length, exportStart + 2); assert.match(csv, /Fixture User 60/); assert.match(csv, /^﻿?# Report,/); assert.match(csv, /"Fixture User 1, ""quoted""\ncontinued"/);
    assert.ok(requests.slice(exportStart).every((args) => args.from === '2024-06-01' && args.to === '2024-06-01' && args.status === 'logged_in'));
    const beforeFailed = requests.length; failExportPage = true; let unexpectedDownload = false;
    const detect = () => { unexpectedDownload = true; }; page.on('download', detect);
    await visibleButton('Download').click();
    await page.getByText('Synthetic second export page failed', { exact: true }).waitFor(); page.off('download', detect);
    assert.equal(unexpectedDownload, false); assert.equal(requests.length, beforeFailed + 2);
    const retried = page.waitForEvent('download'); await visibleButton('Download').click(); await retried;
    report.checks.push({ invalidRangeNoRequest: 'pass', failedRefreshRetainsRows: 'pass', refreshRetry: 'pass', duplicateDownloadGuard: 'pass', fullFilteredCsv: '60 records', csvEscaping: 'pass', failedSecondPageNoPartialDownload: 'pass', exportRetry: 'pass' });
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 }); mode = 'slow'; waitRead = new Promise((resolve) => { release = resolve; }); await page.goto(activityUrl);
        /* Retired: pre-batch-18 design (the loading, error and empty table-state boxes kept one y/height). What each state
           tells the user is still checked: nothing reads as a count until one is known. */
        await activity().locator('.ax-skel-group').waitFor(); await activity().getByText('Loading matching accounts', { exact: true }).waitFor();
        assert.equal(await page.locator('.ax-stat').count(), 0, 'no status count while loading');
        mode = 'error'; release(); await activity().getByText('Could not load activity', { exact: true }).waitFor();
        await activity().getByText('Count unavailable', { exact: true }).waitFor(); assert.equal(await activity().locator('.ax-list-card').count(), 0, 'a failed load shows no rows');
        mode = 'empty'; await activity().getByRole('button', { name: 'Try again', exact: true }).click();
        await activity().getByRole('heading', { name: 'No recorded logins in this range', exact: true }).waitFor();
        assert.equal(await activity().getByRole('heading', { name: 'No recorded logins in this range', exact: true }).count(), 1);
        assert.equal((await stat('Recorded login').textContent()).trim(), '0', 'a real zero count is 0');
        await noOverflow(`Organization activity states overflow ${width}`);
        mode = 'slow'; waitRead = new Promise((resolve) => { release = resolve; }); await page.goto(`${base}/org/dashboard`);
        await main().locator('.ax-skel-group').first().waitFor(); assert.equal(await page.locator('.ax-stat').count(), 0, 'no dashboard figure while loading');
        mode = 'error'; release(); await main().getByText('Could not load organisation dashboard', { exact: true }).waitFor();
        assert.equal(await page.locator('.ax-stat').count(), 0, 'no dashboard figure after a failed load');
        if (!(await visibleButton('Refresh dashboard').count())) finding(`${width}px: no visible "Refresh dashboard" (PageHeader primary hidden at 904px and under)`);
        mode = 'empty'; await main().getByRole('button', { name: 'Try again', exact: true }).click();
        await main().getByRole('heading', { name: 'No account snapshots yet', exact: true }).waitFor();
        assert.equal(await main().getByRole('heading', { name: 'No account snapshots yet', exact: true }).count(), 1);
        report.checks.push({ width, activityStates: 'pass', dashboardStates: 'pass', emptyAndErrorRetry: 'pass' });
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
    /* Phone layout (owner 24-Sep-2026): a full page of 50 account records
       with its pager, on a touch phone at 360 / 390 / 430. */
    report.phoneLayout = []; mode = 'success';
    await phoneSweep(browser, {
        name: 'org-report', output, results: report.phoneLayout,
        prepare: async (phoneContext) => { await phoneContext.addInitScript(seedSession); await phoneContext.route('**/*', answer); },
        onPage: (phone) => phone.on('pageerror', (error) => report.pageErrors.push(error.message)),
        states: [{ label: '/org/activity 60 records', open: async (phone) => {
            await phone.goto(activityUrl);
            await phone.locator('#org-report-activity').getByText('Records: 60', { exact: false }).waitFor();
        } }],
    });
    report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });
    assert.deepEqual(report.pageErrors, []); assert.deepEqual(report.writes, []);
    assert.deepEqual(report.appFindings, [], 'App findings (see report.appFindings)');
} catch (error) {
    report.failure = error.message;
    if (page) { report.failureBody = await page.locator('body').innerText().catch(() => 'Unavailable'); report.overflow = await page.evaluate(() => [...document.querySelectorAll('#main-content *')].filter((element) => element.getBoundingClientRect().right > innerWidth + 1).slice(0, 20).map((element) => ({ tag: element.tagName, className: element.className, right: element.getBoundingClientRect().right }))); await page.screenshot({ path: path.join(output, 'org-report-failure.png') }).catch(() => {}); }
    throw error;
} finally { release?.(); exportRelease?.(); await fs.writeFile(path.join(output, 'org-report-browser.json'), JSON.stringify(report, null, 2)); await browser.close(); }
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors, writes: report.writes }, null, 2));
