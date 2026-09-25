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
const sourceRows = Array.from({ length: 55 }, (_, i) => row(i + 7,
    i === 1 ? 'missing' : i === 2 ? 'registered' : i === 3 ? 'not_open' : 'data_present'));
const empty = { rows: [], data: [], resources: [], total: 0, pages: 0, page: 1, perPage: 50, count: 0 };
let mode = 'success', releaseSlow;
let slowPromise;
try {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const user = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'QA Fixture' };
    await context.addInitScript(value => {
        localStorage.setItem('sunaar.token', 'isolated-test-fixture'); localStorage.setItem('sunaar.user', JSON.stringify(value));
    }, user);
    const handler = async route => {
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
            data = { range: { from: '2025-03-01', to: '2026-09-13' }, rows: rows.slice((page - 1) * 50, page * 50),
                page, total: rows.length, pages: Math.ceil(rows.length / 50), perPage: 50,
                rangeTotal: { value: 17340, bills: 104, pieces: 208 },
                filteredTotal: { value: rows.some(r => r.coverage) ? rows.reduce((sum, r) => sum + (r.value ?? 0), 0) : null,
                    bills: rows.some(r => r.coverage) ? rows.reduce((sum, r) => sum + (r.bills ?? 0), 0) : null,
                    pieces: rows.some(r => r.coverage) ? rows.reduce((sum, r) => sum + (r.pieces ?? 0), 0) : null },
                coverage: { basis: 'observed_records', completeness: 'unverified', showrooms: 55,
                    eligibleShowrooms: 53, observedShowrooms: 52, missingShowrooms: 1, registeredShowrooms: 1, notOpenShowrooms: 1 } };
        }
        return route.fulfill({ status: 200, json: data });
    };
    await context.route('**/*', handler);
    const page = await context.newPage();
    page.on('pageerror', error => report.pageErrors.push(error.message));
    const url = `${base}/sales/dashboard?from=2025-03-01&to=2026-09-13`;
    const section = page.locator('#sov-showrooms');
    /* Batch-18 Sales Dashboard: the showroom register is the "Showrooms in range" RecordList
       (#sov-showrooms); each card head is a disclosure and its body holds the facts, including the
       category mix. */
    const card = code => section.locator('.ax-list-card').filter({ has: page.locator('.ax-list-title', { hasText: new RegExp(`^${code}$`) }) });
    /* The page's own Tools (the Showroom targets section has a second, with its own Sort). */
    const pageTools = page.getByRole('group', { name: 'Sales overview filters' });
    const stat = label => page.locator('.ax-stat').filter({ has: page.locator('.ax-stat-eyebrow', { hasText: new RegExp(`^${label}$`) }) }).locator('.ax-stat-value');
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(url);
        await card('QA7').waitFor();
        await page.evaluate(() => document.fonts.ready);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Body overflow ${width}`);
        /* A showroom with no observed sales reads No data, never a zero. */
        const missing = await card('QA8').locator('.ax-list-figure').innerText();
        assert.equal(missing, 'No data');
        assert.doesNotMatch(await card('QA8').innerText(), /₹0(?![.\d])/);
        if (width >= 600) {
            await section.scrollIntoViewIfNeeded();
            await pageTools.getByRole('combobox', { name: 'Sort', exact: true }).click();
            await Promise.all([
                page.waitForResponse(response => response.url().includes('showrooms-range') && response.url().includes('sortBy=value_asc')),
                page.getByRole('option', { name: 'Sale low to high', exact: true }).click(),
            ]);
        }
        await section.getByRole('button', { name: 'Next page', exact: true }).click();
        await card('QA57').waitFor();
        await section.getByRole('button', { name: 'First page', exact: true }).click();
        await card('QA7').waitFor();
        if (width < 768) {
            /* Anvatrix sizes touch targets for a touch pointer, so the phone check runs on a touch device. */
            const touch = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
            await touch.addInitScript(value => {
                localStorage.setItem('sunaar.token', 'isolated-test-fixture'); localStorage.setItem('sunaar.user', JSON.stringify(value));
            }, user);
            await touch.route('**/*', handler);
            const phone = await touch.newPage();
            phone.on('pageerror', error => report.pageErrors.push(error.message));
            await phone.goto(url);
            const next = phone.locator('#sov-showrooms').getByRole('button', { name: 'Next page', exact: true });
            await next.waitFor();
            const bounds = await next.boundingBox();
            assert.ok(bounds.width >= 44 && bounds.height >= 44, `Pagination touch target ${width}: ${JSON.stringify(bounds)}`);
            await touch.close();
        }
        report.checks.push({ width, noFakeZero: 'pass', paging: 'pass', sorting: width >= 600 ? 'pass' : 'no sort control under 600px' });
    }
    await page.goto(`${url}&branches=QA7,QA8`);
    await card('QA8').waitFor();
    assert.equal(await card('QA7').count(), 1);
    assert.equal(await section.locator('.ax-list-card').count(), 2, 'the register holds exactly the selected showrooms');
    for (const endpoint of ['/sales/pulse', '/sales/day', '/sales/vendors', '/sales/rsos', '/targets/dashboard'])
        assert.equal(report.requests.findLast(r => r.endpoint === endpoint).query.branchCodes, 'QA7,QA8', `${endpoint} shares multi-showroom scope`);
    assert.equal(report.requests.findLast(r => r.endpoint === '/targets/dashboard').query.month, '2026-09', 'Targets use the month of the applied end date');
    {
        const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
        assert.equal(report.requests.findLast(r => r.endpoint === '/sales/day').query.date, today);
        assert.ok(report.requests.some(r => r.endpoint === '/sales/pulse' && r.query.from === `${today.slice(0, 7)}-01` && r.query.to === today && r.query.branchCodes === 'QA7,QA8'));
        await stat('Today').filter({ hasText: '₹42' }).waitFor();
    }
    mode = 'invalid-selection'; await page.goto(`${url}&branches=OUTSIDE`);
    await page.getByText('Showroom selection unavailable', { exact: true }).waitFor();
    assert.equal(await page.locator('.ax-stat').count(), 0, 'Invalid selection cannot appear as missing sales');
    mode = 'success';
    report.checks.push({ width: 1440, multiShowroomDependencies: 'core, target, RSO/vendor scopes match', fixedTodayAndMtd: 'business dates with same selection', invalidSelection: 'report suppressed' });
    /* The rest of the register at the full width ladder. Behaviour the pre-batch-18 register had and
       the approved dashboard does not is recorded by gap() and reported together at the end (owner
       decisions); an app defect is recorded by finding() the same way, so every other check still runs. */
    const gaps = new Map();
    const findings = new Map();
    const record = (bucket) => async (name, fn) => {
        if (bucket.has(name)) return;
        try { await fn(); } catch (error) { bucket.set(name, String(error.message).split('\n')[0]); }
    };
    const gap = record(gaps);
    const finding = record(findings);
    const quick = { timeout: 3000 };
    const head = code => card(code).locator('button.ax-list-head');
    const openCard = async code => {
        if (await head(code).getAttribute('aria-expanded') !== 'true') await head(code).click();
        assert.equal(await head(code).getAttribute('aria-expanded'), 'true');
        return card(code).locator('.ax-list-body');
    };
    const closeCard = async code => { if (await head(code).getAttribute('aria-expanded') === 'true') await head(code).click(); };
    const fact = (code, key) => card(code).locator('.ax-list-facts > div')
        .filter({ has: page.locator('.ax-list-fact-k', { hasText: new RegExp(`^${key}$`) }) }).locator('.ax-list-fact-v');
    /* The Sort control sits in the Tools bar; where the bar hands its tools to the Filters sheet, it is there. */
    const sortLowToHigh = async () => {
        const inline = pageTools.getByRole('combobox', { name: 'Sort', exact: true }).filter({ visible: true });
        const sheet = page.getByRole('dialog', { name: 'Filters', exact: true });
        const inSheet = !(await inline.count());
        if (inSheet) {
            /* The page bar's own Filters button, or on a phone its Filters FAB. */
            const barTrigger = pageTools.locator('.ax-appbar-filters').filter({ visible: true });
            await ((await barTrigger.count()) ? barTrigger.first() : page.locator('.ax-fab').filter({ visible: true }).first()).click();
            await sheet.waitFor();
        }
        const picker = inSheet ? sheet.getByRole('combobox', { name: 'Sort', exact: true }) : inline;
        await picker.click();
        await Promise.all([
            page.waitForResponse(response => response.url().includes('showrooms-range') && response.url().includes('sortBy=value_asc')),
            page.getByRole('option', { name: 'Sale low to high', exact: true }).click(),
        ]);
        if (inSheet) { await sheet.locator('.ax-modal-foot').getByRole('button', { name: 'Done', exact: true }).click(); await sheet.waitFor({ state: 'hidden' }); }
    };
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(url);
        await card('QA7').waitFor();
        await page.evaluate(() => document.fonts.ready);
        await section.scrollIntoViewIfNeeded();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Body overflow ${width}`);
        /* No observed records (QA8), registered (QA9) and not yet open (QA10): each reads No data, never ₹0. */
        for (const code of ['QA8', 'QA9', 'QA10']) {
            assert.equal(await card(code).locator('.ax-list-figure').innerText(), 'No data', `${code} figure ${width}`);
            assert.doesNotMatch(await card(code).innerText(), /₹0(?![.\d])/, `${code} ${width}`);
        }
        /* SD-06, SD-07 (restored 25-Sep-2026): each showroom that is not trading
           says why on its card, and the register states its coverage. */
        for (const state of ['Registered · not yet trading', 'Not open in this range', 'No sales data available']) {
            await section.getByText(state, { exact: true }).filter({ visible: true }).first().waitFor();
        }
        assert.equal(await card('QA7').locator('[data-roster-state]').count(), 0, 'a trading showroom with records carries no state note');
        assert.match(await section.innerText(), /52 of 53 trading showrooms have observed records\. Complete synchronization is unverified\./);
        /* The category breakdown is in the showroom card: the keyboard opens it. */
        await head('QA7').focus(); await page.keyboard.press('Enter');
        assert.equal(await head('QA7').getAttribute('aria-expanded'), 'true');
        assert.equal(await card('QA7').locator('.ax-list-figure').innerText(), '₹340');
        assert.equal(await fact('QA7', 'Source lines').innerText(), '4');
        assert.equal(await fact('QA7', 'Gold plain').innerText(), '₹340 · 100.0%');
        assert.equal(await fact('QA7', 'Antique / PJWS').count(), 1, 'Antique and PJWS are one category label');
        const geometry = await section.evaluate(element => {
            const rect = element.getBoundingClientRect();
            return { left: rect.left, right: rect.right, width: rect.width, viewport: innerWidth };
        });
        assert.ok(geometry.left >= 0 && geometry.right <= width, `Section clipped after focus ${width}: ${JSON.stringify(geometry)}`);
        // Retired: pre-batch-18 design (the expanded category grid owned its own .sales-cat-grid display:grid style).
        if ([360, 1440].includes(width)) await section.screenshot({ path: path.join(output, `sales-showrooms-${width}.png`) });
        await closeCard('QA7');
        await sortLowToHigh();
        await section.getByRole('button', { name: 'Next page', exact: true }).click();
        await card('QA57').waitFor();
        await section.getByRole('button', { name: 'First page', exact: true }).click();
        await card('QA7').waitFor();
        report.checks.push({ width, noFakeZero: 'pass', expansion: 'pass', paging: 'pass', sorting: 'pass' });
    }
    /* SD-24: the selected period says how many open showrooms sent sales; a
       showroom without records is never counted as zero. */
    await page.goto(url);
    await card('QA7').waitFor();
    const coverageBanner = page.locator('.ax-banner', { has: page.locator('.ax-banner-title', { hasText: /^52 of 53 open showrooms sent sales$/ }) });
    await coverageBanner.waitFor();
    assert.match(await coverageBanner.innerText(), /1 showroom has no records in this period and is not counted as zero/);
    assert.match(await page.locator('.ax-stat', { has: page.locator('.ax-stat-eyebrow', { hasText: /^Average ticket$/ }) }).locator('.ax-stat-foot').innerText(),
        /52 of 55 selected showrooms have records/);
    assert.match(await page.locator('[data-sales-completeness]').innerText(), /52 of 53 trading showrooms have observed records\. Complete synchronization is unverified\./);
    report.checks.push({ width: 1920, coverage: '52 of 53 open showrooms sent sales, the missing one not counted as zero; Average ticket 52 of 55 selected showrooms' });
    /* One showroom with no observed records. */
    await page.goto(`${url}&branch=QA8`);
    await card('QA8').waitFor();
    assert.equal(await section.locator('.ax-list-card').count(), 1);
    await stat('Selected period · Net sale').filter({ hasText: /No observed sales|No data/ }).waitFor();
    assert.doesNotMatch(await stat('Selected period · Net sale').innerText(), /₹/);
    /* An empty baseline never shows a false 0% growth. */
    await page.locator('#sov-compare [data-comparison="mom"] .ax-stat-value').waitFor();
    for (const kind of ['mom', 'yoy'])
        assert.doesNotMatch(await page.locator(`#sov-compare [data-comparison="${kind}"] .ax-stat-value`).innerText(), /%/, `${kind} with an empty baseline`);
    /* SD-08: Export XLSX of the register, scoped to the applied dates and showrooms. */
    const downloading = page.waitForEvent('download');
    await section.getByRole('button', { name: 'Export XLSX', exact: true }).click();
    const download = await downloading;
    assert.equal(download.suggestedFilename(), 'showrooms_2025-03-01_to_2026-09-13.xlsx');
    const exported = report.requests.findLast((request) => request.export);
    assert.equal(exported.query.from, '2025-03-01');
    assert.equal(exported.query.to, '2026-09-13');
    assert.equal(exported.query.branchCodes || exported.query.branchCode, 'QA8', 'the export carries the applied showroom');
    assert.equal(exported.query.sortBy, 'value_desc', 'and the applied sort');
    await page.goto(`${url}&branches=QA7,QA8`);
    await card('QA8').waitFor();
    assert.equal(await card('QA9').count(), 0, 'a registered showroom outside the selection is not listed');
    /* SD-09: the register's whole-filter total (every page), labelled with its coverage. */
    const registerTotal = section.getByRole('status').filter({ hasText: 'Filtered observed total' });
    await registerTotal.waitFor();
    assert.match((await registerTotal.innerText()).replace(/\s+/g, ' '),
        /^Filtered observed total · ₹340 · 2 bills · 4 source lines · 52 of 53 trading showrooms have records$/);
    assert.equal(await registerTotal.locator('[title]').first().getAttribute('title'), '₹340');
    report.checks.push({ width: 1920, singleShowroom: 'No data, not ₹0; no false 0% growth', multiShowroom: 'only the selected showrooms' });
    /* An unavailable selection suppresses the report; Reset returns to every showroom. */
    mode = 'invalid-selection'; await page.goto(`${url}&branches=OUTSIDE`);
    await page.getByText('Showroom selection unavailable', { exact: true }).waitFor();
    assert.equal(await page.locator('.ax-stat').count(), 0, 'Invalid selection cannot appear as missing sales');
    mode = 'success'; await page.getByRole('button', { name: 'Reset', exact: true }).click();
    await card('QA7').waitFor();
    assert.equal(await page.getByText('Showroom selection unavailable', { exact: true }).count(), 0);
    assert.equal(new URL(page.url()).searchParams.has('branches'), false);
    report.checks.push({ width: 1920, invalidSelection: 'report suppressed; Reset recovers' });
    /* A showroom whose observed total is ₹0: its category shares are not comparable, never 100.0%. */
    await page.goto(url);
    const zeroDetails = await openCard('QA11');
    assert.match(await zeroDetails.innerText(), /Not comparable/);
    assert.doesNotMatch(await zeroDetails.innerText(), /100\.0%/);
    await closeCard('QA11');
    /* The search is the server's; no match lists nothing. */
    await page.getByRole('searchbox', { name: 'Search showrooms' }).fill('unmatched');
    await page.waitForResponse(response => response.url().includes('showrooms-range') && response.url().includes('q=unmatched'));
    await section.locator('.ax-empty').waitFor();
    assert.equal(await section.locator('.ax-list-card').count(), 0);
    await section.getByText('No matching showrooms', { exact: true }).waitFor();
    await section.getByText('Clear the showroom search or change the showroom filter.', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Clear search', exact: true }).click();
    await card('QA7').waitFor();
    /* An unknown category amount reads No data, never a zero-filled ₹0. */
    mode = 'partial'; await page.reload();
    await openCard('QA7');
    assert.equal(await fact('QA7', 'Others').innerText(), 'No data');
    assert.equal(await fact('QA7', 'Gold plain').innerText(), '₹340 · 100.0%');
    report.checks.push({ width: 1920, zeroTotal: 'Not comparable, never 100%', search: 'server search', incompleteCategory: 'No data; no zero filling' });
    mode = 'success';
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        mode = 'slow'; slowPromise = new Promise(resolve => { releaseSlow = resolve; });
        await page.goto(url);
        await section.locator('.ax-skel-group').waitFor();
        assert.doesNotMatch(await section.innerText(), /Records:\s*0\b|\b0 showrooms\b/i, 'No zero showroom count while loading');
        // Retired: pre-batch-18 design (loading, empty and error frames of one height).
        mode = 'empty'; releaseSlow();
        await section.getByText('No showroom sales', { exact: true }).waitFor();
        assert.equal(await section.locator('.ax-list-card').count(), 0);
        /* The read fails (and its one retry too); only then is the section's answer final. */
        mode = 'error';
        const failed = page.waitForResponse(response => response.url().includes('showrooms-range') && response.status() === 503);
        await page.reload();
        await failed;
        await section.locator('.ax-skel-group').waitFor({ state: 'detached', timeout: 20000 });
        await finding('A failed showroom read says so; it is not shown as an empty register ("Records: 0")', async () => {
            assert.doesNotMatch(await section.innerText(), /Records:\s*0\b/, 'the failed read is shown as zero records');
            await section.getByText(/could not load/i).first().waitFor(quick);
        });
        mode = 'success'; await page.getByRole('button', { name: 'Refresh', exact: true }).click();
        await card('QA7').waitFor({ timeout: 20000 });
        report.checks.push({ width, loading: 'no zero count', empty: 'empty state', error: 'see findings', retry: 'Refresh recovers' });
    }
    /* Sections load independently (OQ-18): a failed sales report leaves the showroom register usable. */
    mode = 'core-error'; await page.reload();
    await card('QA7').waitFor({ timeout: 25000 });
    await stat('Selected period · Net sale').waitFor();
    await page.waitForFunction(() => !document.querySelector('#sov-compare .ax-skel-group'), null, { timeout: 25000 });
    assert.doesNotMatch(await stat('Selected period · Net sale').innerText(), /₹/, 'a failed sales report is never a figure');
    /* SD-25: a failed sales report says so, offers its own retry, and its figures read "Not available · could not load". */
    const retrySales = page.getByRole('button', { name: 'Retry sales figures', exact: true });
    await retrySales.waitFor();
    assert.match(await page.locator('.ax-banner', { has: retrySales }).innerText(), /Some sales figures could not load[\s\S]*nothing is shown as ₹0/);
    assert.equal(await stat('Selected period · Net sale').innerText(), 'Not available · could not load');
    /* SD-13: the daily trend has its own failure and retry; the rest of the page stays. */
    await page.locator('#sov-daily').getByText('Daily trend could not load', { exact: true }).waitFor();
    assert.equal(await page.locator('#sov-daily').getByRole('button', { name: 'Retry daily trend', exact: true }).count(), 1);
    mode = 'success'; await retrySales.click();
    await stat('Selected period · Net sale').filter({ hasText: '₹' }).waitFor({ timeout: 20000 });
    assert.equal(await page.getByRole('button', { name: 'Retry sales figures', exact: true }).count(), 0, 'the notice goes once the figures load');
    report.checks.push({ width: 1440, salesFailure: 'register stays visible; a failed report reads Not available · could not load; Retry sales figures recovers' });
    assert.deepEqual(report.pageErrors, []);
    report.gaps = Object.fromEntries(gaps);
    report.findings = Object.fromEntries(findings);
    assert.deepEqual([...findings.keys(), ...gaps.keys()], [],
        [findings.size ? `App findings:\n - ${[...findings.entries()].map(([k, v]) => `${k} [${v}]`).join('\n - ')}` : '',
            gaps.size ? `Showroom register behaviour the pre-batch-18 dashboard had and the approved one does not (owner decision needed):\n - ${[...gaps.entries()].map(([k, v]) => `${k} [${v}]`).join('\n - ')}` : '']
            .filter(Boolean).join('\n'));
} finally {
    releaseSlow?.();
    await fs.writeFile(path.join(output, 'sales-showrooms-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors }, null, 2));
