import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
const metadataOnly = process.env.SUNAAR_QA_REPORTS_PHASE === 'metadata';
const fixtureReports = [
    ['stock-all-branches', 'Stock source', { cached: true }],
    ['product-order-status-ho', 'Product orders', { cached: true }],
    ['payment-wise-collection', 'Payment collection', { needsDates: true }],
    ['rso-daily-performance', 'RSO performance', { needsDates: true }],
    ['tag-wise-sale-details-ho', 'Tag sales', { needsDates: true }],
    ['sale-summary-prev-fy', 'Previous FY', { needsDates: true, datesOptional: true }],
    ['new-customer-create-datewise', 'Created customers', { needsDates: true }],
    ['rso-wise-new-prematured', 'Kitty enrolment', { needsDates: true, needsPrematuredInstNo: true }],
    ['scheme-customer-active-group', 'Active schemes', { needsBoid: true }],
].map(([key, name, flags]) => ({ key, name, desc: 'Synthetic source report for isolated verification.', ...flags }));
const photo = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="320" height="240" fill="white"/><text x="45" y="125" fill="black">Synthetic product photo</text></svg>').toString('base64')}`;
const sourceRows = Array.from({ length: 17 }, (_, index) => ({ ID: `0000${index + 1}`, 'source.amount': index === 0 ? '9007199254740993.17' : 1234.5678,
    unknown: null, observed_zero: 0, note: index === 0 ? '=SYNTHETIC()' : 'Long synthetic record description to verify wrapping and row identity', PHOTO: index === 0 ? photo : null }));
const report = { fixtureOnly: true, matrix: [], checks: [], requests: [], errors: [] };
let mode = 'success', catalogMode = 'success', role = 'super_admin', page;
const held = [];
await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const user = () => ({ id: 999999, account_type: 'admin', role, full_name: 'Synthetic Reports Administrator', branch_ids: [] });
try {
    const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'America/Los_Angeles' });
    await context.addInitScript(() => {
        if (!localStorage.getItem('sunaar.user')) {
            localStorage.setItem('sunaar.token', 'synthetic-reports');
            localStorage.setItem('sunaar.user', JSON.stringify({ id: 999999, account_type: 'admin', role: 'super_admin', full_name: 'Synthetic Reports Administrator', branch_ids: [] }));
        }
    });
    await context.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (!url.pathname.startsWith('/api/')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user: user() } });
        if (url.pathname === '/api/reports/catalog') {
            if (catalogMode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic catalog unavailable' } });
            return route.fulfill({ json: { canRun: role === 'super_admin', reports: fixtureReports,
                branchOptions: [{ id: 900001, code: 'QA1', name: 'Mapped showroom', boid: 2, status: 'mapped' },
                    { id: 900002, code: 'QA2', name: 'Registered showroom', boid: null, status: 'mapping_missing' },
                    { id: 900003, code: 'QA3', name: 'Ambiguous showroom', boid: null, status: 'mapping_ambiguous' }],
                branchOptionsError: catalogMode === 'routing-error' ? 'Synthetic showroom routing unavailable' : null } });
        }
        if (url.pathname.startsWith('/api/reports/')) {
            report.requests.push({ path: url.pathname, fresh: url.searchParams.get('fresh'), body: route.request().postDataJSON() });
            const response = { rows: mode === 'empty' ? [] : sourceRows, rowCount: mode === 'empty' ? 0 : 17,
                columns: Object.keys(sourceRows[0]), source: 'postgres-crm-cache', cached: true, cacheAgeMs: null,
                warning: 'Synthetic stored source. Freshness unavailable.', executionMs: 12, readComplete: true };
            if (mode === 'hold') return new Promise(resolve => held.push(async () => {
                try { await route.fulfill({ json: { ...response, rows: [{ ID: 'STALE-RESPONSE' }], columns: ['ID'], rowCount: 1 } }); }
                catch { /* The request may already have been aborted. */ } finally { resolve(); }
            }));
            if (mode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic report source unavailable' } });
            return route.fulfill({ json: response });
        }
        return route.fulfill({ json: { rows: [], data: [], resources: [], count: 0, pagination: { page: 1, pages: 0, total: 0 } } });
    });
    page = await context.newPage(); page.setDefaultNavigationTimeout(60000); page.setDefaultTimeout(15000);
    page.on('pageerror', error => report.errors.push(error.message));
    page.on('console', message => { if (/same key|unique.*key|validateDOMNesting/.test(message.text())) report.errors.push(message.text()); });
    await page.clock.setFixedTime(new Date('2026-09-13T00:30:00Z'));
    const ready = () => page.getByRole('button', { name: 'Run report', exact: true }).waitFor({ state: 'visible' });
    const choose = async name => {
        await page.getByRole('combobox', { name: 'Report', exact: true }).click();
        await page.getByRole('option', { name, exact: true }).click();
    };
    const run = async () => {
        await page.getByRole('button', { name: 'Run report', exact: true }).click();
        await page.getByText('Records: 17', { exact: false }).waitFor();
    };
    if (metadataOnly) {
        for (const width of [360, 1440]) {
            await page.setViewportSize({ width, height: 900 });
            await page.goto(`${base}/reports?report=stock-all-branches&fromDate=2026-01-01&toDate=2026-02-01&boid=2&prematuredInstNo=7`);
            await ready(); await run();
            await page.getByText('Requested: Source default period', { exact: true }).waitFor();
            assert.equal(await page.getByText('Requested showroom source ID: 2', { exact: true }).count(), 0);
            assert.equal(new URL(page.url()).searchParams.has('fromDate'), false);
            assert.equal(new URL(page.url()).searchParams.has('boid'), false);
            report.checks.push({ width, unsupportedBookmarkedParameters: 'ignored' });
        }
    } else {
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/reports`); await ready();
        for (const item of fixtureReports) {
            await choose(item.name); await run();
            await page.getByText('Synthetic stored source. Freshness unavailable.', { exact: true }).waitFor();
            assert.ok(await page.getByText('No data', { exact: true }).count());
            if (width < 768) assert.ok(await page.locator('.reports-console .mobile-data-card').count());
            else assert.equal(await page.locator('.reports-console tbody tr').count(), 15);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${item.key} overflow at ${width}`);
            report.matrix.push({ width, key: item.key });
        }
        if ([360, 1440].includes(width)) {
            await page.evaluate(async () => { scrollTo(0, 0); await document.fonts.ready; });
            await page.screenshot({ animations: 'disabled', timeout: 45000, path: path.join(output, `reports-${width}.png`) });
        }
        console.log(`Reports matrix width ${width} passed`);
    }
    await page.getByRole('button', { name: 'Next page', exact: true }).click();
    await page.getByText('000017', { exact: true }).waitFor();
    const downloaded = page.waitForEvent('download'); await page.getByRole('button', { name: 'Export CSV', exact: true }).click();
    const csv = await fs.readFile(await (await downloaded).path(), 'utf8');
    /* SEC-19 (U141): the preamble first, then IDs as text literals that keep their leading zeros. */
    assert.match(csv, /^\uFEFF?# Report,/); assert.match(csv, /\n# Rows,17\n/);
    assert.match(csv, /"=""00001""",9007199254740993\.17/); assert.match(csv, /'=SYNTHETIC\(\)/); assert.match(csv, /"=""000017""",1234\.5678/);
    report.checks.push('complete17-row exact CSV with the SEC-19 preamble, dotted columns, text-literal source identifiers and formula escaping');

    await choose('Payment collection');
    assert.equal(await page.getByLabel('Start date', { exact: true }).getAttribute('type'), 'date');
    assert.equal(await page.locator('input[type="date"][aria-label="Start date"]').inputValue(), '2026-09-13');
    await page.locator('input[type="date"][aria-label="Start date"]').fill('2026-09-14');
    const count = report.requests.length;
    await page.getByRole('button', { name: 'Run report', exact: true }).click();
    await page.getByText('Start date must be on or before end date.', { exact: true }).waitFor();
    assert.equal(report.requests.length, count);
    await choose('Kitty enrolment');
    await page.getByRole('textbox', { name: 'Pre-matured instalment cutoff', exact: true }).fill('1.5');
    await page.getByRole('button', { name: 'Run report', exact: true }).click();
    await page.getByText('Enter a positive whole instalment count.', { exact: true }).waitFor();
    assert.equal(await page.getByRole('textbox', { name: 'Pre-matured instalment cutoff', exact: true }).evaluate(node => node === document.activeElement), true);
    report.checks.push('India calendar defaults and invalid range/fractional input guards with focused error');

    await choose('Active schemes');
    await page.getByRole('combobox', { name: 'Showroom', exact: true }).click();
    const missing = page.getByRole('option', { name: /QA2.*No source mapping/ });
    assert.equal(await missing.getAttribute('aria-disabled'), 'true');
    await missing.dispatchEvent('click');
    assert.ok((await page.getByRole('combobox', { name: 'Showroom', exact: true }).textContent()).includes('Source default'));
    await page.getByRole('option', { name: /QA1.*Mapped showroom/ }).click(); await run();
    assert.equal(report.requests.at(-1).body.boid, '2');
    await page.getByRole('button', { name: 'View PHOTO for record 1', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Report product photo', exact: true });
    await dialog.waitFor(); await dialog.getByRole('button', { name: 'Close', exact: true }).focus();
    await page.keyboard.press('Tab'); assert.equal(await dialog.evaluate(node => node.contains(document.activeElement)), true);
    await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
    assert.equal(await page.getByRole('button', { name: 'View PHOTO for record 1', exact: true }).evaluate(node => node === document.activeElement), true);
    report.checks.push('disabled mapping cannot select, valid source ID submission and photo focus restoration');

    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 }); await choose('Stock source');
        mode = 'hold'; const pending = page.waitForRequest(request => new URL(request.url()).pathname === '/api/reports/stock-all-branches');
        await page.getByRole('button', { name: 'Run report', exact: true }).click(); await pending;
        const frame = page.locator('.reports-console .app-data-table');
        await frame.locator('.table-skeleton,.app-data-table__mobile').first().waitFor();
        const loadingHeight = (await frame.boundingBox()).height;
        await page.getByRole('button', { name: 'Stop waiting', exact: true }).click();
        await page.getByText('Stopped waiting. The source job may still finish; no result from that request will appear here.', { exact: true }).waitFor();
        await held.shift()();
        assert.equal(await page.getByText('STALE-RESPONSE', { exact: true }).count(), 0);
        mode = 'error'; await page.getByRole('button', { name: 'Run report', exact: true }).click();
        await frame.getByText('Synthetic report source unavailable', { exact: true }).waitFor();
        const errorHeight = (await frame.boundingBox()).height;
        mode = 'empty'; await frame.getByRole('button', { name: 'Try again', exact: true }).click();
        await frame.getByText('No records returned', { exact: true }).waitFor();
        const emptyHeight = (await frame.boundingBox()).height;
        assert.ok(Math.abs(loadingHeight - errorHeight) <= 2 && Math.abs(errorHeight - emptyHeight) <= 2, JSON.stringify({ width, loadingHeight, errorHeight, emptyHeight }));
        report.checks.push({ width, stableFrames: { loadingHeight, errorHeight, emptyHeight } });
    }
    mode = 'hold'; await page.getByRole('button', { name: 'Run report', exact: true }).click(); await page.getByRole('button', { name: 'Stop waiting', exact: true }).waitFor();
    await choose('Previous FY'); mode = 'success'; await run(); await held.shift()();
    assert.equal(await page.getByText('STALE-RESPONSE', { exact: true }).count(), 0);
    assert.equal(report.requests.at(-1).body.fromDate, null);
    assert.equal(report.requests.at(-1).body.toDate, null);
    report.checks.push('report switch and stop discard old responses; optional dates retain true source defaults');
    catalogMode = 'error'; await page.goto(`${base}/reports`); await page.getByRole('button', { name: 'Retry catalog', exact: true }).waitFor();
    catalogMode = 'success'; await page.getByRole('button', { name: 'Retry catalog', exact: true }).click(); await ready();
    role = 'admin'; await page.evaluate(value => localStorage.setItem('sunaar.user', JSON.stringify(value)), user());
    await page.goto(`${base}/reports`); await page.getByText('Only a super administrator can run these source reports. You can browse the catalog.', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Run report', exact: true }).isDisabled(), true);
    report.checks.push('catalog failure retry and backend-equivalent administrator read-only policy');
    }
    assert.deepEqual(report.errors, []);
} catch (error) {
    report.failure = error.message;
    try { report.body = await page?.locator('body').innerText({ timeout: 5000 }); } catch { /* Keep the assertion failure. */ }
    throw error;
} finally {
    await Promise.allSettled(held.map(release => release()));
    await fs.writeFile(path.join(output, metadataOnly ? 'reports-metadata-browser.json' : 'reports-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ matrix: report.matrix.length, checks: report.checks, errors: report.errors }));
