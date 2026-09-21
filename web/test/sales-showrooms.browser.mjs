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
await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const report = { fixtureOnly: true, checks: [], pageErrors: [], requests: [] };
const slugs = ['gold-plain', 'diamond-jewellery', 'pjws', 'others'];
const row = (id, state = 'data_present') => ({ _branch_id: id, branch_code: `QA${id}`,
    branch_name: id === 7 ? 'Synthetic showroom with a deliberately long name for layout verification' : `Synthetic showroom ${id}`,
    active_since: state === 'registered' ? null : state === 'not_open' ? '2027-01-01' : '2025-01-01',
    coverage: state === 'data_present', coverage_state: state,
    value: state === 'data_present' ? (id === 11 ? 0 : 340) : null,
    bills: state === 'data_present' ? 2 : null, pieces: state === 'data_present' ? 4 : null,
    avg_ticket: state === 'data_present' ? (id === 11 ? 0 : 170) : null,
    ratio_pct: state === 'data_present' ? (id === 11 ? 0 : 7.1) : null,
    by_category: slugs.map((slug, i) => ({ slug, value: state === 'data_present' ? (i ? 0 : id === 11 ? 0 : 340) : null,
        pieces: state === 'data_present' ? (i ? 0 : 4) : null, pct: state === 'data_present' && id !== 11 ? (i ? 0 : 100) : null })) });
const sourceRows = Array.from({ length: 16 }, (_, i) => row(i + 7,
    i === 1 ? 'missing' : i === 2 ? 'registered' : i === 3 ? 'not_open' : 'data_present'));
const empty = { rows: [], data: [], resources: [], total: 0, pages: 0, page: 1, perPage: 15, count: 0 };
let mode = 'success', releaseSlow;
let slowPromise;
try {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const user = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'QA Fixture' };
    await context.addInitScript(value => {
        localStorage.setItem('sunaar.token', 'isolated-test-fixture'); localStorage.setItem('sunaar.user', JSON.stringify(value));
    }, user);
    await context.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (!url.pathname.startsWith('/api')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        const endpoint = url.pathname.slice(4);
        let data = empty;
        if (endpoint === '/auth/me') data = { user };
        const selectedCodes = (url.searchParams.get('branchCodes') || url.searchParams.get('branchCode') || '').split(',').filter(Boolean);
        const selectedRows = sourceRows.filter(r => !selectedCodes.length || selectedCodes.includes(r.branch_code));
        const observedRows = selectedRows.filter(r => r.coverage);
        const total = key => observedRows.length ? observedRows.reduce((sum, r) => sum + r[key], 0) : null;
        const totals = { value: total('value'), bills: total('bills'), pieces: total('pieces'),
            avgTicket: total('bills') ? total('value') / total('bills') : null, showrooms: selectedRows.length,
            showroomsTrading: observedRows.length, rsos: observedRows.length ? 2 : null };
        const coverage = { basis: 'observed_records', completeness: 'unverified', showrooms: selectedRows.length,
            eligibleShowrooms: selectedRows.filter(r => !['registered', 'not_open'].includes(r.coverage_state)).length,
            observedShowrooms: observedRows.length };
        const selection = { valid: mode !== 'invalid-selection', branchCodes: selectedCodes.length ? selectedCodes : null };
        if (['/sales/insights', '/sales/pulse', '/sales/day', '/sales/vendors', '/sales/rsos', '/targets/dashboard', '/sales/reporting-roster'].includes(endpoint))
            report.requests.push({ endpoint, query: Object.fromEntries(url.searchParams) });
        if (['/sales/insights', '/sales/pulse'].includes(endpoint) && mode === 'core-error') return route.fulfill({ status: 503, json: { message: 'Synthetic sales report unavailable' } });
        if (endpoint === '/sales/reporting-roster') data = { selection,
            roster: sourceRows.map(r => ({ id: r._branch_id, code: r.branch_code, name: r.branch_name, active_since: r.active_since, selected: selectedCodes.includes(r.branch_code) })) };
        if (endpoint === '/sales/insights') data = { totals, coverage, selection,
            categories: slugs.map((slug, i) => ({ slug, label: ['Gold Plain', 'Diamond', 'Antique / PJWS', 'Others'][i], value: observedRows.length ? i ? 0 : totals.value : null,
                pieces: observedRows.length ? i ? 0 : totals.pieces : null, pct: totals.value > 0 ? i ? 0 : 100 : null, netWeight: observedRows.length ? 10 : null, dmdCarat: observedRows.length ? 0 : null })),
            dailyTrend: [], branches: sourceRows.map(r => ({ code: r.branch_code, name: r.branch_name, activeSince: r.active_since, traded: r.coverage })) };
        if (endpoint === '/sales/day') data = { totals: { ...totals, value: observedRows.length ? 42 : null }, coverage, selection, date: url.searchParams.get('date') };
        if (endpoint === '/sales/pulse') data = { selection, thisMtd: { totals, coverage, window: { from: url.searchParams.get('from'), to: url.searchParams.get('to') } },
            lmMtd: { totals: { value: null, bills: null, pieces: null }, window: { from: '2025-02-01', to: '2026-08-13' } },
            lyMtd: { totals: { value: null, bills: null, pieces: null }, window: { from: '2024-03-01', to: '2025-09-13' } },
            growth: {}, comparable: { mom: { branchCount: 0, growth: { value: null } }, yoy: { branchCount: 0, growth: { value: null } } }, byCategory: [] };
        if (endpoint === '/targets/dashboard') {
            const month = url.searchParams.get('month');
            data = { selection, rsos: [], kittySummary: null, kittySyncedAt: null,
                actualWindow: { from: `${month}-01`, to: `${month}-13`, available: true },
                stores: selectedRows.map(r => ({ branch_id: r._branch_id, branch_code: r.branch_code, branch_name: r.branch_name,
                    active_since: r.active_since, coverage: r.coverage, coverage_state: r.coverage_state, scope: 'showroom_total',
                    heads: { sale: { actual: r.value, target: null, state: 'not-set', tiers: [] } } })) };
        }
        if (endpoint === '/sales/showrooms-range/export.xlsx') {
            report.requests.push({ export: true, query: Object.fromEntries(url.searchParams) });
            return route.fulfill({ status: 200, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: Buffer.from('synthetic-export-download') });
        }
        if (endpoint === '/sales/showrooms-range') {
            report.requests.push({ query: Object.fromEntries(url.searchParams) });
            if (mode === 'slow') await slowPromise;
            if (mode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic service unavailable' } });
            const q = (url.searchParams.get('q') || '').toLowerCase();
            const branches = (url.searchParams.get('branchCodes') || url.searchParams.get('branchCode') || '').split(',').filter(Boolean);
            const page = Number(url.searchParams.get('page')) || 1;
            let rows = sourceRows.filter(r => (!branches.length || branches.includes(r.branch_code)) && `${r.branch_code} ${r.branch_name}`.toLowerCase().includes(q));
            if (mode === 'empty') rows = [];
            if (mode === 'partial') rows = rows.map(r => r._branch_id === 7 ? { ...r,
                by_category: r.by_category.map((category, index) => index === 3 ? { ...category, value: null, pct: null } : category) } : r);
            data = { range: { from: '2025-03-01', to: '2026-09-13' }, rows: rows.slice((page - 1) * 15, page * 15),
                page, total: rows.length, pages: Math.ceil(rows.length / 15), perPage: 15,
                rangeTotal: { value: 4080, bills: 26, pieces: 52 },
                filteredTotal: { value: rows.some(r => r.coverage) ? rows.reduce((sum, r) => sum + (r.value ?? 0), 0) : null,
                    bills: rows.some(r => r.coverage) ? rows.reduce((sum, r) => sum + (r.bills ?? 0), 0) : null,
                    pieces: rows.some(r => r.coverage) ? rows.reduce((sum, r) => sum + (r.pieces ?? 0), 0) : null },
                coverage: { basis: 'observed_records', completeness: 'unverified', showrooms: 16,
                    eligibleShowrooms: 14, observedShowrooms: 13, missingShowrooms: 1, registeredShowrooms: 1, notOpenShowrooms: 1 } };
        }
        return route.fulfill({ status: 200, json: data });
    });
    const page = await context.newPage();
    page.on('pageerror', error => report.pageErrors.push(error.message));
    const url = `${base}/sales/dashboard?from=2025-03-01&to=2026-09-13`;
    const section = page.locator('.showroom-performance');
    const selectedPeriod = () => page.locator('.kpi').filter({ hasText: 'Selected period · Net sale' }).locator('.kpi__value');
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(url);
        await section.getByText('Registered · not yet trading', { exact: true }).filter({ visible: true }).waitFor();
        await page.evaluate(() => document.fonts.ready);
        await section.scrollIntoViewIfNeeded();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Body overflow ${width}`);
        const missing = width < 768
            ? section.locator('.mobile-data-card').filter({ hasText: 'QA8 · Synthetic showroom 8' })
            : section.getByRole('row').filter({ hasText: 'QA8 · Synthetic showroom 8' });
        assert.match(await missing.innerText(), /No data/);
        assert.doesNotMatch(await missing.innerText(), /₹0|₹0\.00/);
        assert.match(await section.innerText(), /Complete synchronization is unverified/);
        const details = section.getByRole('button', { name: 'Show QA7 category breakdown', exact: true }).filter({ visible: true });
        await details.focus(); await page.keyboard.press('Enter');
        await section.getByRole('region', { name: 'QA7 category breakdown details', exact: true }).waitFor();
        await section.locator('.sales-cat-grid__total-value').getByText('₹340', { exact: true }).waitFor();
        assert.match(await section.locator('.sales-cat-grid').innerText(), /4 source lines/);
        assert.match(await section.locator('.sales-cat-grid').innerText(), /Antique \/ PJWS/i, 'Antique and PJWS are one category label');
        const geometry = await section.evaluate(element => {
            const rect = element.getBoundingClientRect();
            const grid = element.querySelector('.sales-cat-grid');
            return { left: rect.left, right: rect.right, width: rect.width, viewport: innerWidth,
                gridDisplay: grid ? getComputedStyle(grid).display : null };
        });
        assert.ok(geometry.left >= 0 && geometry.right <= width, `Section clipped after focus ${width}: ${JSON.stringify(geometry)}`);
        assert.equal(geometry.gridDisplay, 'grid', 'Expanded category grid styles are component-owned');
        await page.evaluate(() => { document.querySelectorAll('.app-data-table__desktop').forEach(el => { el.scrollLeft = 0; }); });
        if ([360, 1440].includes(width)) await section.screenshot({ path: path.join(output, `sales-showrooms-${width}.png`) });
        await section.getByRole('button', { name: 'Hide QA7 category breakdown', exact: true }).filter({ visible: true }).click();
        const sort = section.getByRole('combobox', { name: 'Sort showroom performance' });
        await sort.click();
        await Promise.all([
            page.waitForResponse(response => response.url().includes('showrooms-range') && response.url().includes('sortBy=value_asc')),
            page.getByRole('option', { name: 'Lowest value', exact: true }).click(),
        ]);
        await section.getByRole('button', { name: 'Next page', exact: true }).click();
        await section.getByText('QA22 · Synthetic showroom 22', { exact: true }).filter({ visible: true }).waitFor();
        await section.getByRole('button', { name: 'First page', exact: true }).click();
        await section.getByText('Registered · not yet trading', { exact: true }).filter({ visible: true }).waitFor();
        if (width < 768) {
            const bounds = await section.getByRole('button', { name: 'Next page', exact: true }).boundingBox();
            assert.ok(bounds.width >= 44 && bounds.height >= 44, `Pagination touch target ${width}`);
        }
        report.checks.push({ width, rosterStates: 'pass', noFakeZero: 'pass', expansion: 'pass', paging: 'pass', sorting: 'pass' });
    }
    await page.goto(`${url}&branch=QA8`);
    await section.getByText('No sales data available', { exact: true }).filter({ visible: true }).waitFor();
    const download = page.waitForEvent('download');
    await section.getByRole('button', { name: 'Export XLSX', exact: true }).click();
    await download;
    assert.equal(report.requests.findLast(r => r.export).query.branchCodes, 'QA8');
    await selectedPeriod().filter({ hasText: 'No data' }).waitFor();
    assert.equal(await page.locator('.kpi-delta').count(), 0, 'Empty baseline never shows false 0% growth');
    await page.goto(`${url}&branches=QA7,QA8`);
    await section.getByText('No sales data available', { exact: true }).filter({ visible: true }).waitFor();
    assert.equal(await section.getByText('Registered · not yet trading', { exact: true }).count(), 0);
    await page.getByRole('group', { name: 'Selection total' }).waitFor();
    for (const endpoint of ['/sales/insights', '/sales/pulse', '/sales/day', '/sales/vendors', '/sales/rsos', '/targets/dashboard'])
        assert.equal(report.requests.findLast(r => r.endpoint === endpoint).query.branchCodes, 'QA7,QA8', `${endpoint} shares multi-showroom scope`);
    assert.equal(report.requests.findLast(r => r.endpoint === '/targets/dashboard').query.month, '2026-09', 'Targets use the month of the applied end date');
    const multipleDownload = page.waitForEvent('download');
    await section.getByRole('button', { name: 'Export XLSX', exact: true }).click(); await multipleDownload;
    assert.equal(report.requests.findLast(r => r.export).query.branchCodes, 'QA7,QA8');
    report.checks.push({ width: 1920, multiShowroomDependencies: 'all core, target, roster, RSO/vendor and export scopes match' });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    assert.equal(report.requests.findLast(r => r.endpoint === '/sales/day').query.date, today);
    assert.ok(report.requests.some(r => r.endpoint === '/sales/pulse' && r.query.from === `${today.slice(0, 7)}-01` && r.query.to === today && r.query.branchCodes === 'QA7,QA8'));
    await page.locator('.kpi').filter({ hasText: 'Today · IST' }).locator('.kpi__value').filter({ hasText: '₹42' }).waitFor();
    mode = 'invalid-selection'; await page.goto(`${url}&branches=OUTSIDE`);
    await page.getByRole('button', { name: 'Clear showroom selection', exact: true }).waitFor();
    assert.equal(await page.locator('.sov-kpis').count(), 0, 'Invalid selection cannot appear as missing sales');
    mode = 'success'; await page.getByRole('button', { name: 'Clear showroom selection', exact: true }).click();
    await section.getByText('Registered · not yet trading', { exact: true }).filter({ visible: true }).waitFor();
    report.checks.push({ width: 1920, fixedTodayAndMtd: 'business dates with same selection', invalidSelection: 'explicit reset; report suppressed' });
    await page.goto(url);
    await section.getByRole('button', { name: 'Show QA11 category breakdown', exact: true }).filter({ visible: true }).click();
    const zeroDetails = section.getByRole('region', { name: 'QA11 category breakdown details', exact: true });
    assert.match(await zeroDetails.innerText(), /Not available/);
    assert.doesNotMatch(await zeroDetails.innerText(), /100\.0%/);
    await section.getByRole('button', { name: 'Hide QA11 category breakdown', exact: true }).filter({ visible: true }).click();
    await section.getByRole('textbox', { name: 'Search showrooms' }).fill('unmatched');
    await section.getByText('No matching showrooms', { exact: true }).filter({ visible: true }).waitFor();
    await section.getByRole('button', { name: 'Clear search', exact: true }).click();
    await section.getByText('Registered · not yet trading', { exact: true }).filter({ visible: true }).waitFor();
    mode = 'partial'; await page.reload();
    await section.getByRole('button', { name: 'Show QA7 category breakdown', exact: true }).filter({ visible: true }).click();
    await section.getByText('Category figures are unavailable for these observed records.', { exact: true }).filter({ visible: true }).waitFor();
    report.checks.push({ width: 1920, incompleteCategory: 'explicit unavailable; no zero filling' });
    mode = 'success';
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        mode = 'slow'; slowPromise = new Promise(resolve => { releaseSlow = resolve; });
        await page.goto(url);
        await section.locator('.app-data-table.is-loading').waitFor();
        assert.match(await section.locator('.sov-card__sub').first().innerText(), /Loading showrooms/i, 'No zero showroom count while loading');
        const loading = (await section.locator('.app-data-table').boundingBox()).height;
        mode = 'empty'; releaseSlow();
        await section.getByText('No matching showrooms', { exact: true }).filter({ visible: true }).waitFor();
        const emptyHeight = (await section.locator('.app-data-table').boundingBox()).height;
        mode = 'error'; await page.reload();
        await section.getByRole('button', { name: 'Try again', exact: true }).waitFor({ timeout: 20000 });
        const errorHeight = (await section.locator('.app-data-table').boundingBox()).height;
        assert.ok(Math.abs(loading - emptyHeight) <= 2, `Loading / empty height ${width}`);
        assert.ok(Math.abs(errorHeight - emptyHeight) <= 2, `Error / empty height ${width}`);
        mode = 'success'; await section.getByRole('button', { name: 'Try again', exact: true }).click();
        await section.getByText('Registered · not yet trading', { exact: true }).filter({ visible: true }).waitFor();
        report.checks.push({ width, loading, emptyHeight, errorHeight, retry: 'pass' });
    }
    /* Sections load independently (OQ-18): a failed sales report leaves the
       showroom register usable and offers its own retry. */
    mode = 'core-error'; await page.reload();
    await page.getByRole('button', { name: 'Retry sales figures', exact: true }).waitFor({ timeout: 25000 });
    await section.getByText('Registered · not yet trading', { exact: true }).filter({ visible: true }).waitFor();
    assert.equal(await selectedPeriod().innerText(), 'Not available');
    assert.doesNotMatch(await selectedPeriod().innerText(), /₹0/);
    await page.getByText('Daily trend could not load', { exact: true }).waitFor({ timeout: 25000 });
    mode = 'success'; await page.getByRole('button', { name: 'Retry sales figures', exact: true }).click();
    await selectedPeriod().filter({ hasText: '₹' }).waitFor({ timeout: 20000 });
    report.checks.push({ width: 1440, salesFailure: 'explicit error and retry per section; showroom register stays visible' });
    assert.deepEqual(report.pageErrors, []);
} finally {
    releaseSlow?.();
    await fs.writeFile(path.join(output, 'sales-showrooms-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors }, null, 2));
