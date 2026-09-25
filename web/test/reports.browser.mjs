import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { phoneSweep } from './helpers/phone-sweep.mjs';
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
/* 51 rows = one full PAGINATION_PAGE_SIZE (50) page plus one row on page 2; rowCount matches rows. */
const PAGE_SIZE = 50;
/* RPT-01: sixteen source columns, wider than the twelve the Cursor card used to cut at; RPT-02: 'sale.value' is a
   number the card compacts (123.46K), so its exact source value must stay reachable. */
const EXTRA_COLUMNS = Array.from({ length: 9 }, (_, index) => `extra_${String(index + 8).padStart(2, '0')}`);
const sourceRows = Array.from({ length: 51 }, (_, index) => ({ ID: `0000${index + 1}`, 'source.amount': index === 0 ? '9007199254740993.17' : 1234.5678,
    unknown: null, observed_zero: 0, note: index === 0 ? '=SYNTHETIC()' : 'Long synthetic record description to verify wrapping and row identity', PHOTO: index === 0 ? photo : null,
    'sale.value': 123456.78, ...Object.fromEntries(EXTRA_COLUMNS.map((key, column) => [key, `Synthetic column ${column + 8}`])) }));
const report = { fixtureOnly: true, matrix: [], checks: [], requests: [], errors: [] };
let mode = 'success', catalogMode = 'success', role = 'super_admin', page;
const held = [];
await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const user = () => ({ id: 999999, account_type: 'admin', role, full_name: 'Synthetic Reports Administrator', branch_ids: [] });
try {
    const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'America/Los_Angeles' });
    const seedSession = () => {
        if (!localStorage.getItem('sunaar.user')) {
            localStorage.setItem('sunaar.token', 'synthetic-reports');
            localStorage.setItem('sunaar.user', JSON.stringify({ id: 999999, account_type: 'admin', role: 'super_admin', full_name: 'Synthetic Reports Administrator', branch_ids: [] }));
        }
    };
    await context.addInitScript(seedSession);
    const answer = async route => {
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
            const response = { rows: mode === 'empty' ? [] : sourceRows, rowCount: mode === 'empty' ? 0 : sourceRows.length,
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
    };
    await context.route('**/*', answer);
    page = await context.newPage(); page.setDefaultNavigationTimeout(60000); page.setDefaultTimeout(15000);
    page.on('pageerror', error => report.errors.push(error.message));
    page.on('console', message => { if (/same key|unique.*key|validateDOMNesting/.test(message.text())) report.errors.push(message.text()); });
    await page.clock.setFixedTime(new Date('2026-09-13T00:30:00Z'));
    /* Batch 18 (anvatrix): Run report appears twice at desktop widths — the PageHeader call to action and
       the parameter toolbar's own action (the header copy is hidden on phones) — so actions are scoped to
       the "Report parameters" toolbar, which every width shows. Under 600px the parameters move into the
       Filters sheet (floating Filters button). */
    const tools = page.getByRole('group', { name: 'Report parameters', exact: true });
    const runButton = () => tools.getByRole('button', { name: 'Run report', exact: true });
    const ready = () => runButton().waitFor({ state: 'visible' });
    const choose = async name => {
        const fab = page.locator('.ax-fab-extended').filter({ hasText: 'Filters' });
        const sheet = await fab.isVisible();
        const scope = sheet ? page.getByRole('dialog', { name: 'Filters', exact: true }) : tools;
        if (sheet) await fab.click();
        await scope.getByRole('combobox', { name: 'Report', exact: true }).click();
        await page.getByRole('option', { name, exact: true }).click();
        if (sheet) {
            await scope.getByRole('button', { name: 'Done', exact: true }).click();
            await scope.waitFor({ state: 'hidden' });
        }
    };
    const run = async () => {
        await runButton().click();
        await page.locator('#reports-console-results .ax-pager-stats').filter({ hasText: `Records: ${sourceRows.length}` }).waitFor();
    };
    /* Phone layout (owner 24-Sep-2026): the catalog and a run report on a
       touch phone at 360 / 390 / 430. */
    if (!metadataOnly) {
        report.phoneLayout = [];
        const phoneOpen = async phone => {
            mode = 'success'; catalogMode = 'success';
            await phone.clock.setFixedTime(new Date('2026-09-13T00:30:00Z'));
            await phone.goto(`${base}/reports`);
            const phoneTools = phone.getByRole('group', { name: 'Report parameters', exact: true });
            await phoneTools.getByRole('button', { name: 'Run report', exact: true }).waitFor();
            return phoneTools;
        };
        await phoneSweep(browser, {
            name: 'reports', output, results: report.phoneLayout, contextOptions: { timezoneId: 'America/Los_Angeles' },
            prepare: async phoneContext => { await phoneContext.addInitScript(seedSession); await phoneContext.route('**/*', answer); },
            onPage: phone => phone.on('pageerror', error => report.errors.push(error.message)),
            states: [
                { label: '/reports', open: phoneOpen },
                { label: 'report run', open: async phone => {
                    const phoneTools = await phoneOpen(phone);
                    await phone.locator('.ax-fab-extended').filter({ hasText: 'Filters' }).click();
                    const sheet = phone.getByRole('dialog', { name: 'Filters', exact: true });
                    await sheet.getByRole('combobox', { name: 'Report', exact: true }).click();
                    await phone.getByRole('option', { name: fixtureReports[0].name, exact: true }).click();
                    await sheet.getByRole('button', { name: 'Done', exact: true }).click();
                    await sheet.waitFor({ state: 'hidden' });
                    await phoneTools.getByRole('button', { name: 'Run report', exact: true }).click();
                    await phone.locator('#reports-console-results .ax-pager-stats').filter({ hasText: `Records: ${sourceRows.length}` }).waitFor();
                    /* RPT-02 on a phone (no hover): the opened record shows the exact value under the compact one. */
                    const card = phone.locator('#reports-console-results .ax-list-card').first();
                    await card.locator('.ax-list-head').click();
                    const exactLine = card.locator('.ax-list-fact-v [data-exact]').first();
                    await exactLine.waitFor();
                    assert.equal((await exactLine.innerText()).trim(), '1,23,456.78', 'the exact source value is on screen in the opened record');
                } },
            ],
        });
        report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });
    }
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
            assert.equal(await page.locator('#reports-console-results .ax-list-card').count(), Math.min(PAGE_SIZE, sourceRows.length));
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${item.key} overflow at ${width}`);
            report.matrix.push({ width, key: item.key });
        }
        if ([360, 1440].includes(width)) {
            await page.evaluate(async () => { scrollTo(0, 0); await document.fonts.ready; });
            await page.screenshot({ animations: 'disabled', timeout: 45000, path: path.join(output, `reports-${width}.png`) });
        }
        console.log(`Reports matrix width ${width} passed`);
    }
    /* RPT-01 (restored 25-Sep-2026): the opened record lists EVERY source column, not the first twelve, and the
       results line says how many there are. RPT-02: a compacted number keeps its exact source value, as the hover
       title and as a visible line under it; a value shown as it is gets no second line. */
    const results = page.locator('#reports-console-results');
    const allColumns = Object.keys(sourceRows[0]);
    assert.equal(allColumns.length, 16);
    assert.match(await results.locator(':scope > .ax-section-sub').first().innerText(), / · 16 columns · /, 'the results line counts the source columns');
    const firstRecord = results.locator('.ax-list-card').first();
    await firstRecord.locator('.ax-list-head').click();
    await page.waitForFunction((node) => node.getAttribute('data-open') === 'true', await firstRecord.elementHandle());
    assert.deepEqual(await firstRecord.locator('.ax-list-fact-k').allInnerTexts(), allColumns, 'every source column opens in the record, in source order');
    const exactly = (text) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
    const fact = (key) => firstRecord.locator('.ax-list-facts > div').filter({ has: page.locator('.ax-list-fact-k', { hasText: exactly(key) }) }).locator('.ax-list-fact-v');
    assert.equal((await fact('extra_16').innerText()).trim(), 'Synthetic column 16', 'the sixteenth column is on screen');
    assert.equal(await fact('sale.value').locator('[title]').getAttribute('title'), '1,23,456.78', 'the compact figure carries its exact value on hover');
    assert.deepEqual((await fact('sale.value').innerText()).split(/\n+/).map((line) => line.trim()), ['123.46K', '1,23,456.78'], 'and shows it under the compact figure');
    for (const key of ['ID', 'source.amount', 'observed_zero', 'unknown', 'extra_08']) {
        assert.equal(await fact(key).locator('[data-exact]').count(), 0, `${key} is shown as it is, once`);
    }
    assert.equal((await fact('observed_zero').innerText()).trim(), '0', 'a real zero stays 0');
    assert.equal((await fact('unknown').innerText()).trim(), 'No data', 'a missing value is never 0');
    await firstRecord.locator('.ax-list-head').click();
    report.checks.push('every source column in the opened record (16 of 16), column count stated, exact value behind a compact number on hover and on screen');
    await page.locator('#reports-console-results .ax-list-title', { hasText: /^000017$/ }).waitFor();
    await page.locator('#reports-console-results').getByRole('button', { name: 'Next page', exact: true }).click();
    await page.locator('#reports-console-results .ax-list-title', { hasText: /^000051$/ }).waitFor();
    assert.equal(await page.locator('#reports-console-results .ax-list-card').count(), 1, 'page 2 holds the 51st record only');
    const downloaded = page.waitForEvent('download'); await page.getByRole('button', { name: 'Export CSV', exact: true }).click();
    const csv = await fs.readFile(await (await downloaded).path(), 'utf8');
    /* SEC-19 (U141): the preamble first, then IDs as text literals that keep their leading zeros. */
    assert.match(csv, /^\uFEFF?# Report,/); assert.match(csv, /\n# Rows,51\n/);
    assert.match(csv, /"=""00001""",9007199254740993\.17/); assert.match(csv, /'=SYNTHETIC\(\)/); assert.match(csv, /"=""000017""",1234\.5678/); assert.match(csv, /"=""000051""",1234\.5678/);
    report.checks.push('complete 51-row exact CSV with the SEC-19 preamble, dotted columns, text-literal source identifiers and formula escaping');

    await choose('Payment collection');
    /* India calendar default: 00:30 UTC on 13-Sep is still 12-Sep in the browser's Los Angeles zone. */
    const startDate = tools.getByLabel('Start date', { exact: true });
    await startDate.waitFor();
    assert.match(await startDate.evaluate(node => node.value || node.textContent), /13-Sep-2026/, 'start date defaults to the India business day');
    assert.match(await tools.getByLabel('End date', { exact: true }).evaluate(node => node.value || node.textContent), /13-Sep-2026/, 'end date defaults to the India business day');
    /* An inverted range (bookmarked parameters reach the same controlled state) is refused before any request. */
    await page.goto(`${base}/reports?report=payment-wise-collection&fromDate=2026-09-14&toDate=2026-09-13`); await ready();
    const count = report.requests.length;
    await runButton().click();
    await page.getByText('Start date must be on or before end date.', { exact: true }).waitFor();
    assert.equal(report.requests.length, count);
    await choose('Kitty enrolment');
    await tools.getByRole('textbox', { name: 'Pre-matured instalment cutoff', exact: true }).fill('1.5');
    await runButton().click();
    await tools.getByText('Enter a positive whole instalment count.', { exact: true }).waitFor();
    /* Announced: both the field's own error line and the page banner are alerts now. */
    await page.getByRole('alert').filter({ hasText: 'Enter a positive whole instalment count.' }).first().waitFor();
    assert.equal(await tools.getByRole('textbox', { name: 'Pre-matured instalment cutoff', exact: true }).evaluate(node => node === document.activeElement), true);
    report.checks.push('India calendar defaults and invalid range/fractional input guards with focused error');

    await choose('Active schemes');
    await tools.getByRole('combobox', { name: 'Showroom', exact: true }).click();
    const missing = page.getByRole('option', { name: /QA2.*No source mapping/ });
    assert.equal(await missing.getAttribute('aria-disabled'), 'true');
    await missing.dispatchEvent('click');
    assert.ok((await tools.getByRole('combobox', { name: 'Showroom', exact: true }).textContent()).includes('Source default'));
    await page.getByRole('option', { name: /QA1.*Mapped showroom/ }).click(); await run();
    assert.equal(report.requests.at(-1).body.boid, '2');
    await page.locator('#reports-console-results .ax-list-card').first().locator('.ax-list-head').click();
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
        await runButton().click(); await pending;
        const frame = page.locator('#reports-console-results');
        await frame.locator('.ax-skel').first().waitFor();
        await tools.getByRole('button', { name: 'Stop waiting', exact: true }).click();
        await page.getByText('Stopped waiting. The source job may still finish; no result from that request will appear here.', { exact: true }).waitFor();
        await held.shift()();
        assert.equal(await page.getByText('STALE-RESPONSE', { exact: true }).count(), 0);
        mode = 'error'; await runButton().click();
        await page.getByText('Synthetic report source unavailable', { exact: true }).waitFor();
        mode = 'empty'; await runButton().click();
        await frame.getByText('No records returned', { exact: true }).waitFor();
        report.checks.push({ width, listStates: 'loading stop error empty' });
    }
    mode = 'hold'; await runButton().click(); await tools.getByRole('button', { name: 'Stop waiting', exact: true }).waitFor();
    await choose('Previous FY'); mode = 'success'; await run(); await held.shift()();
    assert.equal(await page.getByText('STALE-RESPONSE', { exact: true }).count(), 0);
    assert.equal(report.requests.at(-1).body.fromDate, null);
    assert.equal(report.requests.at(-1).body.toDate, null);
    report.checks.push('report switch and stop discard old responses; optional dates retain true source defaults');
    catalogMode = 'error'; await page.goto(`${base}/reports`); await page.getByRole('button', { name: 'Retry catalog', exact: true }).waitFor();
    catalogMode = 'success'; await page.getByRole('button', { name: 'Retry catalog', exact: true }).click(); await ready();
    role = 'admin'; await page.evaluate(value => localStorage.setItem('sunaar.user', JSON.stringify(value)), user());
    await page.goto(`${base}/reports`); await page.getByText('Only a super administrator can run these source reports. You can browse the catalog.', { exact: true }).waitFor();
    assert.equal(await runButton().isDisabled(), true);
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
