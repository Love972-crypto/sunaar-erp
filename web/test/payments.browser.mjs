import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { sweepPhoneLayout } from './helpers/mobile-probe.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'payments-failure.png');
const stateOnly = process.env.SUNAAR_QA_PAYMENTS_PHASE === 'states';
const user = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'QA Fixture' };
const report = { fixtureOnly: true, viewports: [], viewMatrix: [], requests: [], checks: [], errors: [] };
const fixture = {
    headline: { label: 'Net invoice value', value: 0, basis: 'net', formulaVersion: 'payments-v1' },
    totals: { rows: 2, value: 1234.56, bills: 2, customers: 1, branches: 2, rsos: 1, avg_bill: 617.28 },
    returns: { gross_value: 1234.56, return_value: 1234.56, net_value: 0, avg_bill_net: 0, bills_total: 2, bills_with_return: 1, bills_fully_returned: 1, bills_partial_return: 0 },
    reconciliation: { sales_net: 0, pay_net: 1234.56, diff_net: -1234.56 },
    methodSummary: { total: 1234.56, activeMethodCount: 1, basis: 'gross' },
    byMode: [{ mode: 'cash', label: 'CASH', value: 1234.56, pct: 100 }],
    branches: [{ code: 'QA1', name: 'Synthetic Payment Showroom', value: 1234.56, bills: 2, customers: 1, coverage: true,
        method_mix: [{ mode: 'cash', label: 'CASH', value: 1234.56, pct: 100 }] }],
    rsos: [{ name: 'Synthetic RSO-900001', value: 1234.56, bills: 2, customers: 1, method_mix: [{ mode: 'cash', label: 'CASH', value: 1234.56, pct: 100 }] }],
    showroomHealth: [{ code: 'QA1', name: 'Synthetic Payment Showroom', bills_total: 2, bills_match: 1, bills_diff_other: 1, bills_diff_grn: 0, bills_missing: 0,
        sale_net_value: 0, pay_net_value: 1234.56, value_diff: -1234.56, value_diff_other: -1234.56, value_diff_grn: 0, sales_present: true, payments_present: true }],
    customers: [], dailyTrend: [], monthlyTrend: [], selection: { valid: true },
};
fixture.branches.push(
    { code: 'QA2', name: 'Synthetic Registered Showroom', value: null, bills: null, customers: null, coverage: false, coverageState: 'registered', method_mix: [] },
    { code: 'QA3', name: 'Synthetic Missing Showroom', value: null, bills: null, customers: null, coverage: false, coverageState: 'missing', method_mix: [] },
    { code: 'QA4', name: 'Synthetic Zero Showroom', value: 0, bills: 1, customers: 1, coverage: true, coverageState: 'data_present', method_mix: [] },
);
fixture.branches[0].coverageState = 'data_present';
fixture.showroomHealth.push(
    { code: 'QA2', coverage: false, coverageState: 'registered', bills_total: null, bills_match: null },
    { code: 'QA3', coverage: false, coverageState: 'missing', bills_total: null, bills_match: null },
    { code: 'QA4', coverage: true, coverageState: 'data_present', bills_total: 1, bills_match: 1, bills_diff_grn: 1, bills_return_differences: 0 },
);
fixture.rsos.push({ id: 'unassigned', name: 'Unassigned', value: 0, bills: 1, customers: 1, method_mix: [] });
let mode = 'success', transactionMode = 'success', issuedMode = 'success', releaseTransactions, page;
/* U237: while set, /payments/insights waits for releaseInsights() (the held first load). */
let insightsGate = null, releaseInsights;
await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
try {
    const context = await browser.newContext({ timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce' });
    await context.addInitScript(user => { localStorage.setItem('sunaar.token', 'isolated-fixture'); localStorage.setItem('sunaar.user', JSON.stringify(user)); }, user);
    const handleRoute = route => {
        const url = new URL(route.request().url());
        if (!url.pathname.startsWith('/api/')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        const endpoint = url.pathname.slice(4);
        let data = { rows: [], data: [] };
        if (endpoint === '/auth/me') data = { user };
        if (endpoint === '/payments/showrooms') data = { showrooms: [
            { id: 900001, code: 'QA1', name: 'Synthetic Payment Showroom', active_since: '2020-01-01' },
            { id: 900002, code: 'QA2', name: 'Synthetic Registered Showroom', active_since: null },
            { id: 900003, code: 'QA3', name: 'Synthetic Missing Showroom', active_since: '2020-01-01' },
            { id: 900004, code: 'QA4', name: 'Synthetic Zero Showroom', active_since: '2020-01-01' },
        ] };
        if (endpoint === '/payments/insights') {
            report.requests.push({ endpoint, from: url.searchParams.get('from'), to: url.searchParams.get('to'), branchCodes: url.searchParams.get('branchCodes') });
            if (mode === 'error') return route.fulfill({ status: 503, json: { message: 'Fixture payments unavailable' } });
            if (insightsGate) return insightsGate.then(() => route.fulfill({ json: structuredClone(fixture) }));
            data = structuredClone(fixture);
            if (url.searchParams.get('view') !== 'dashboard') {
                data.headline = { label: 'Recorded mode amount', value: 1234.56, basis: 'mode-gross' };
                if (url.searchParams.get('view') === 'gep') {
                    data.byMode = [{ mode: 'gep', label: 'GEP', value: 1234.56, pct: 100 }];
                    data.branches[0].method_mix = data.byMode;
                }
            }
            if (mode === 'empty') data = { ...data, totals: { rows: 0 }, headline: { label: 'Net invoice value', value: null }, returns: {}, reconciliation: null,
                byMode: [], methodSummary: { total: null, activeMethodCount: 0 }, branches: [], rsos: [], showroomHealth: [] };
        }
        /* PAYM-02: every bill-list read is recorded, so a read on page load (not on opening the showroom) fails. */
        if (endpoint === '/payments/bill-health') report.requests.push({ endpoint, branchCode: url.searchParams.get('branchCode'), status: url.searchParams.get('status') });
        if (endpoint === '/payments/bill-health') data = { page: 1, total: 2, rows: [2025, 2026].map(year => ({ unique_bill_id: `${year}/900001/00001`, invoice_no: '00001', sale_date: '2026-08-12',
            customer_name: 'Synthetic Customer', customer_id: '0000123', rso_name: 'Synthetic RSO-900001', sale_net_value: 100, pay_net_value: 90, net_value_diff: 10, sale_has_return: false })) };
        if (endpoint === '/payments/transactions') {
            if (transactionMode === 'hold') return new Promise(resolve => { releaseTransactions = async () => { await route.fulfill({ json: { page: 1, total: 0, rows: [] } }); resolve(); }; });
            if (transactionMode === 'error') return route.fulfill({ status: 503, json: { message: 'Fixture voucher source unavailable' } });
            const number = Number(url.searchParams.get('page') || 1);
            report.requests.push({ endpoint, page: number, branchCodes: url.searchParams.get('branchCodes') });
            data = { page: number, perPage: 50, total: 55, rows: Array.from({ length: number === 1 ? 50 : 5 }, (_, i) => ({
                source_row_id: `source-${(number - 1) * 50 + i}`, unique_bill_id: '2026/900001/00001', doc_id: 'QA-repeated-doc',
                date: '2026-08-12', branch_code: 'QA1', invoice_no: `000${(number - 1) * 50 + i}`, customer_id: '0000123', cut_name: 'Synthetic Customer',
                rso_name: 'Synthetic RSO-900001', invoice_amt: 12.34, view_amount: 12.34, gep: 12.34,
            })) };
            if (transactionMode === 'empty') data = { page: number, perPage: 50, total: 0, rows: [] };
        }
        if (endpoint === '/payments/gep-issued') {
            report.requests.push({ endpoint, branchCodes: url.searchParams.get('branchCodes') });
            if (issuedMode === 'error') return route.fulfill({ status: 503, json: { message: 'Fixture issued source unavailable' } });
            data = { byBranch: [
                { branch_code: 'QA1', name: 'Synthetic Payment Showroom', coverage: true, status: 'data_present', total_value: 10.25, receipt_count: 1, windows: [{ from: '2026-08-01', to: '2026-08-31', year: 2026, status: 'data_present' }] },
                { branch_code: 'QA2', name: 'Synthetic Registered Showroom', coverage: false, status: 'registered', total_value: null },
                { branch_code: 'QA3', name: 'Synthetic Missing Showroom', coverage: false, status: 'source_error', total_value: null },
                { branch_code: 'QA4', name: 'Synthetic Zero Showroom', coverage: true, status: 'data_present', total_value: 0, receipt_count: 1 },
            ], totals: { value: null, receipts: null, weight: null } };
        }
        return route.fulfill({ json: data });
    };
    await context.route('**/*', handleRoute);
    page = await context.newPage();
    page.setDefaultNavigationTimeout(60000);
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => report.errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error' && /same key|unique.*key|validateDOMNesting/.test(message.text())) report.errors.push(message.text()); });
    await page.clock.install({ time: new Date('2026-09-01T00:15:00Z') });
    /* Batch 18 (anvatrix): every list is a RecordList card (`.ax-list-card`,
       head `button.ax-list-head` with aria-expanded, body facts), figures are
       Stat tiles, and each report block is a Section with a stable id. */
    const methods = page.locator('#pmx-methods');
    const showrooms = page.locator('#pmx-showrooms');
    const cards = (scope) => scope.locator(':scope > .ax-list > .ax-list-card');
    const head = (card) => card.locator(':scope > .ax-list-head');
    const stat = (label) => page.locator('#main-content .ax-stat').filter({ has: page.locator('.ax-stat-eyebrow', { hasText: new RegExp(`^${label.replace(/[()]/g, '\\$&')}$`) }) });
    const cashCard = () => cards(methods).filter({ has: page.locator('.ax-list-title', { hasText: /^CASH$/ }) });
    const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    const toggle = async (card, open) => {
        await head(card).click();
        await page.waitForFunction(([el, want]) => el.getAttribute('data-open') === String(want), [await card.elementHandle(), open]);
        assert.equal(await head(card).getAttribute('aria-expanded'), String(open), `disclosure reports ${open ? 'open' : 'closed'}`);
    };
    if (!stateOnly) {
    const billReads = (since) => report.requests.slice(since).filter((request) => request.endpoint === '/payments/bill-health');
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        const loadMark = report.requests.length;
        await page.goto(`${base}/payments/dashboard?from=2026-08-01&to=2026-08-31`);
        await head(cashCard()).waitFor();
        assert.equal((await stat('Average bill (net)').locator('.ax-stat-value').textContent()).trim(), '₹0', 'Observed net-zero average must not fall back to gross');
        /* PAYM-03 (restored 25-Sep-2026): a compact tile keeps its exact ₹ - the value's hover title, and (no hover
           on a phone) the caption's lead. A figure the compact form already shows exactly (₹0) gets no lead. */
        const gross = stat('Invoice gross');
        assert.equal((await gross.locator('.ax-stat-value').textContent()).trim(), '₹1.2K', 'the tile keeps its compact figure');
        assert.equal(await gross.locator('.ax-stat-value').getAttribute('title'), '₹1,234.56', 'the tile carries its exact ₹ on hover');
        assert.match(await gross.locator('.ax-stat-foot').innerText(), /^Exact ₹1,234\.56 · Before GRN · 2 bills$/, 'and on screen');
        assert.match(await stat('Sales ↔ pay diff').locator('.ax-stat-foot').innerText(), /^Exact -₹1,234\.56 · Sales net ₹0 − vouchers ₹1\.23k$/);
        assert.doesNotMatch(await stat('Average bill (net)').locator('.ax-stat-foot').innerText(), /Exact/, '₹0 is already exact');
        /* The CASH method opens to its showroom breakdown and closes again. */
        assert.equal(await cashCard().locator('.ax-list-figure').getAttribute('title'), '₹1,234.56', 'the method figure carries its exact ₹ on hover');
        await toggle(cashCard(), true);
        const cashFacts = await cashCard().locator('.ax-list-facts').innerText();
        assert.match(cashFacts, /^Exact amount\s*₹1,234\.56/, 'the opened method shows its exact ₹ first');
        assert.match(cashFacts, /Showrooms with records\s*1/, 'CASH breakdown counts its showrooms');
        assert.match(cashFacts, /QA1\s*Synthetic Payment Showroom · ₹1,234\.56/, 'CASH breakdown lists the exact showroom amount');
        await toggle(cashCard(), false);
        /* PAYM-03: a section subtotal is running text - its exact ₹ on hover and, with no hover on a phone, written beside it. */
        for (const [id, before] of [['pmx-methods', 'methods with nonzero amounts · '], ['pmx-showrooms', 'observed subtotal '], ['pmx-rsos', 'displayed subtotal ']]) {
            const sub = page.locator(`#${id} > .ax-pagehead .ax-section-sub`);
            assert.ok((await sub.innerText()).includes(`${before}₹1.23k (exact ₹1,234.56)`), `${id}: the subtotal's exact ₹ is on screen at ${width}: ${await sub.innerText()}`);
            assert.equal(await sub.locator('span[title]').getAttribute('title'), '₹1,234.56', `${id}: and on hover`);
        }
        await showrooms.getByText('NOT TRADING', { exact: true }).waitFor();
        await showrooms.getByText('NO COMPARISON', { exact: true }).waitFor();
        await showrooms.getByText('OBSERVED MATCH', { exact: true }).waitFor();
        /* PAYM-02 (restored 25-Sep-2026): no showroom's bill lists are read until that showroom is opened. */
        assert.deepEqual(billReads(loadMark), [], `no bill list is read on page load at ${width}`);
        /* QA1 opens to its bill-level reconciliation; each bill opens to its source comparison. */
        const qa1 = cards(showrooms).filter({ has: page.locator('.ax-list-title', { hasText: /^Synthetic Payment Showroom$/ }) });
        assert.equal(await qa1.locator('.ax-list-figure').getAttribute('title'), '₹1,234.56');
        await toggle(qa1, true);
        const bills = qa1.locator('.ax-list-actions .ax-list > .ax-list-card');
        await bills.filter({ hasText: '2025/900001/00001' }).waitFor({ state: 'attached' });
        assert.deepEqual(billReads(loadMark).map((read) => `${read.branchCode}/${read.status}`), ['QA1/DIFF_OTHER'],
            `opening QA1 reads only QA1's one non-empty bill group at ${width}`);
        const qa1Facts = await qa1.locator(':scope > .ax-list-body .ax-list-facts').first().innerText();
        assert.match(qa1Facts, /Collection\s*₹1,234\.56/, 'the opened showroom shows its exact collection');
        assert.match(qa1Facts, /Payment vouchers\s*₹1,234\.56/);
        assert.match(qa1Facts, /Sales minus payments\s*-₹1,234\.56/);
        assert.doesNotMatch(qa1Facts, /Exact value/, 'the exact collection is not shown twice');
        const bill2026 = bills.filter({ hasText: '2026/900001/00001' });
        await toggle(bill2026, true);
        assert.match(await bill2026.locator('.ax-list-facts').innerText(), /Source amounts need reconciliation/);
        await toggle(qa1, false);
        assert.ok(await noOverflow(), `Payment overflow at ${width}`);
        if ([360, 1440].includes(width)) {
            await page.evaluate(async () => { window.scrollTo(0, 0); await document.fonts.ready; await new Promise(requestAnimationFrame); });
            await page.screenshot({ path: path.join(output, `payments-${width}.png`), fullPage: true });
        }
        report.viewports.push(width);
    }
    const downloaded = page.waitForEvent('download');
    await methods.getByRole('button', { name: 'Download CSV', exact: true }).click();
    const file = await downloaded;
    const csv = await fs.readFile(await file.path(), 'utf8');
    assert.match(csv, /1234\.56/);
    const showroomDownload = page.waitForEvent('download');
    await showrooms.getByRole('button', { name: 'Download CSV', exact: true }).click();
    const showroomFile = await showroomDownload;
    const showroomCsv = await fs.readFile(await showroomFile.path(), 'utf8');
    /* PAYM-01 (restored 25-Sep-2026, as 724b0c0^ exported it): the file carries why a showroom is blank (Collection
       coverage), the reconciliation half (Sales Net, Payments Net, Diff) and the bill count per comparison group, and its
       report block says how many selected showrooms have observed collection. Unknown figures stay blank, never 0; a
       reported 0 stays 0. */
    const showroomLines = showroomCsv.replace(/^﻿/, '').split(/\r?\n/);
    const csvRow = (...cells) => cells.map((cell) => (cell == null ? '' : String(cell))).join(',');
    assert.ok(showroomLines.includes('# Report,Payments — showroom collection and reconciliation'), 'the report names the reconciliation');
    assert.ok(showroomLines.includes('# Coverage,2 of 4 selected showrooms have observed collection records · source completeness unverified'),
        `the coverage line counts the observed showrooms: ${showroomLines.filter((line) => line.startsWith('#')).join(' | ')}`);
    assert.ok(showroomLines.includes(csvRow('Rank', 'Code', 'Showroom', 'Collection coverage', 'Comparison status', 'Collection (₹)', 'Bills', 'Customers',
        'Sales Net (₹)', 'Payments Net (₹)', 'Diff (₹)', 'Bills Match', 'Bills with returns', 'Return differences', 'Bills Other Diff', 'Bills Missing',
        'Voucher-only bills', 'Sales-only bills', 'CASH (₹)')), `the restored column set: ${showroomLines.find((line) => line.startsWith('Rank'))}`);
    const blanks = (count) => Array.from({ length: count }, () => null);
    for (const expected of [
        csvRow(1, 'QA1', 'Synthetic Payment Showroom', 'Observed records · completeness unverified', 'DIFFERENCE', 1234.56, 2, 1, 0, 1234.56, -1234.56, 1, 0, null, 1, 0, null, null, 1234.56),
        csvRow(2, 'QA2', 'Synthetic Registered Showroom', 'Trading date not set', 'NOT TRADING', ...blanks(14)),
        csvRow(3, 'QA3', 'Synthetic Missing Showroom', 'No data', 'NO COMPARISON', ...blanks(14)),
        csvRow(4, 'QA4', 'Synthetic Zero Showroom', 'Observed records · completeness unverified', 'OBSERVED MATCH', 0, 1, 1, null, null, null, 1, 1, 0, null, null, null, null, null),
    ]) {
        assert.ok(showroomLines.includes(expected), `showroom CSV row ${expected.split(',')[1]}: expected ${expected}; got ${showroomLines.find((line) => line.split(',')[1] === expected.split(',')[1])}`);
    }
    const vouchersSection = page.locator('#pmx-mode-bills');
    const pagerStats = () => vouchersSection.locator(':scope > .ax-pager .ax-pager-stats').innerText();
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        for (const view of ['gep', 'sls', 'advance', 'booking', 'customer-order', 'others']) {
            await page.goto(`${base}/payments/${view}?from=2026-08-01&to=2026-08-31&branches=QA1,QA3`);
            await cards(vouchersSection).first().waitFor();
            /* PAYM-03: ₹12 on the card, the exact ₹12.34 on hover. */
            assert.equal(await cards(vouchersSection).first().locator('.ax-list-figure').getAttribute('title'), '₹12.34', `${view}: the voucher figure carries its exact ₹`);
            assert.match(await pagerStats(), /Total pages:\s*2\s*\|\s*Vouchers:\s*55/, `${view}: 55 vouchers on two pages`);
            await vouchersSection.getByRole('button', { name: 'Next page', exact: true }).click();
            await vouchersSection.locator(':scope > .ax-pager .ax-pager-page b', { hasText: /^2$/ }).waitFor();
            await page.waitForFunction(() => document.querySelectorAll('#pmx-mode-bills > .ax-list > .ax-list-card').length === 5);
            await cards(vouchersSection).filter({ has: page.locator('.ax-list-title', { hasText: /^Invoice #00054$/ }) }).waitFor();
            assert.ok(await vouchersSection.getByRole('button', { name: 'Next page', exact: true }).isDisabled());
            if (view === 'gep') {
                const issued = page.locator('#pmx-gep-issued');
                await issued.getByText('Source unavailable', { exact: false }).first().waitFor();
                const paired = cards(issued).filter({ has: page.locator('.ax-list-title', { hasText: /^Synthetic Payment Showroom$/ }) });
                assert.equal((await paired.locator('.ax-list-figure').textContent()).trim(), '₹-1.22k', 'QA1 paired movement is issued minus applied (10.25 - 1234.56)');
                assert.equal(await paired.locator('.ax-list-figure').getAttribute('title'), '-₹1,224.31', 'the movement carries its exact ₹, paise kept');
                assert.doesNotMatch(await issued.innerText(), /Pending Liability|pending voucher liability/i);
            }
            assert.ok(await noOverflow(), `${view} overflow at ${width}`);
            report.viewMatrix.push({ view, width });
        }
    }
    const allVouchers = page.waitForEvent('download');
    await vouchersSection.getByRole('button', { name: 'Download CSV', exact: true }).click();
    const voucherFile = await allVouchers;
    const voucherCsv = await fs.readFile(await voucherFile.path(), 'utf8');
    /* The bill CSV opens with its '# key,value' metadata block (toReportCsv,
       SEC-19) and a blank line; the header and all 55 voucher rows follow. */
    const voucherLines = voucherCsv.replace(/^﻿/, '').split('\n');
    const voucherTableStart = voucherLines.indexOf('') + 1;
    assert.ok(voucherTableStart > 1, 'the bill CSV separates its metadata from the table with a blank line');
    assert.match(voucherLines[0], /^# Report,/);
    assert.ok(voucherLines.slice(0, voucherTableStart - 1).every(line => line.startsWith('# ')), 'only metadata precedes the blank line');
    assert.ok(voucherLines.includes('# Rows,55'), 'the metadata row count equals the exported rows');
    assert.equal(voucherLines.length - voucherTableStart, 56);
    assert.match(voucherCsv, /source-54/);
    assert.match(voucherCsv, /12\.34/);
    const scoped = report.requests.filter(request => request.branchCodes);
    assert.ok(scoped.some(request => request.endpoint === '/payments/gep-issued'));
    assert.ok(scoped.some(request => request.endpoint === '/payments/transactions' && request.page === 2));
    assert.ok(scoped.every(request => request.branchCodes === 'QA1,QA3'));
    mode = 'error';
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    const refreshBanner = page.locator('#main-content .ax-banner').filter({ hasText: 'The report could not refresh' });
    await refreshBanner.waitFor();
    assert.match(await refreshBanner.innerText(), /Previous values remain displayed\./);
    assert.ok(await showrooms.isVisible(), 'retained report stays on screen');
    mode = 'success';
    await refreshBanner.getByRole('button', { name: 'Retry', exact: true }).click();
    await refreshBanner.waitFor({ state: 'hidden' });

    /* Phone layout (owner, 24-Sep-2026: "Mobile me UI ache se align nahi
       hai"): the payments dashboard (with the CASH card open) and the GEP and
       other-mode voucher views at 360 / 390 / 430 on a touch screen
       (web/test/helpers/mobile-probe.mjs). */
    {
        const touch = await browser.newContext({ timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce', hasTouch: true });
        await touch.addInitScript(user => { localStorage.setItem('sunaar.token', 'isolated-fixture'); localStorage.setItem('sunaar.user', JSON.stringify(user)); }, user);
        await touch.route('**/*', handleRoute);
        const phone = await touch.newPage();
        phone.setDefaultTimeout(15000);
        phone.on('pageerror', error => report.errors.push(`phone: ${error.message}`));
        await phone.clock.install({ time: new Date('2026-09-01T00:15:00Z') });
        const phoneCash = () => phone.locator('#pmx-methods > .ax-list > .ax-list-card').filter({ has: phone.locator('.ax-list-title', { hasText: /^CASH$/ }) });
        const openDashboard = async () => {
            await phone.goto(`${base}/payments/dashboard?from=2026-08-01&to=2026-08-31`);
            await phoneCash().locator(':scope > .ax-list-head').waitFor();
        };
        report.phoneLayout = [];
        await sweepPhoneLayout(phone, '/payments/dashboard', { results: report.phoneLayout, open: openDashboard });
        await sweepPhoneLayout(phone, '/payments/dashboard CASH open', {
            results: report.phoneLayout,
            open: async () => {
                await openDashboard();
                await phoneCash().locator(':scope > .ax-list-head').click();
                await phoneCash().locator('.ax-list-facts').waitFor();
                /* PAYM-03 on a phone (no hover): the opened card shows the exact ₹ as its first fact. */
                assert.equal((await phoneCash().locator('[data-exact] .ax-list-fact-v').innerText()).trim(), '₹1,234.56', 'the exact ₹ is on screen in the opened card');
            },
        });
        /* PAYM-02 on a phone: QA1 opened, its bill list read then, and laid out inside the card. */
        await sweepPhoneLayout(phone, '/payments/dashboard QA1 open', {
            results: report.phoneLayout,
            open: async () => {
                await openDashboard();
                const qa1 = phone.locator('#pmx-showrooms > .ax-list > .ax-list-card').filter({ has: phone.locator('.ax-list-title', { hasText: /^Synthetic Payment Showroom$/ }) });
                await qa1.locator(':scope > .ax-list-head').click();
                await qa1.locator('.ax-list-actions .ax-list > .ax-list-card').first().waitFor();
            },
        });
        for (const view of ['gep', 'others']) {
            await sweepPhoneLayout(phone, `/payments/${view}`, {
                results: report.phoneLayout,
                open: async () => {
                    await phone.goto(`${base}/payments/${view}?from=2026-08-01&to=2026-08-31&branches=QA1,QA3`);
                    await phone.locator('#pmx-mode-bills > .ax-list > .ax-list-card').first().waitFor();
                    if (view === 'gep') await phone.locator('#pmx-gep-issued').getByText('Source unavailable', { exact: false }).first().waitFor();
                },
            });
        }
        await touch.close();
    }
    }
    mode = 'error';
    await page.goto(`${base}/payments/dashboard`);
    await page.getByRole('button', { name: 'Try again', exact: true }).waitFor();
    mode = 'success';
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await head(cashCard()).waitFor();
    /* U237 (OQ-18): a held first load renders skeletons in the page, never a
       page loader and never a figure such as ₹0.
       Retired: pre-batch-18 design (the skeleton's shape — seven KpiCard and three SectionCard skeletons;
       the anvatrix page shows one SkeletonRows block until the report arrives). */
    report.firstLoad = [];
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        insightsGate = new Promise(resolve => { releaseInsights = resolve; });
        await page.goto(`${base}/payments/dashboard?from=2026-08-01&to=2026-08-31`);
        await page.locator('#main-content .ax-skel-group').first().waitFor();
        const loadingSkeletons = await page.locator('#main-content .ax-skel-group').count();
        assert.equal(await page.locator('#main-content .ax-stat').count(), 0, `no figure tiles while loading at ${width}`);
        assert.equal(await page.locator('.brand-loader, .sov-pageloader, .ax-splash').count(), 0, `no page loader at ${width}`);
        assert.doesNotMatch(await page.locator('#main-content').innerText(), /₹\s*0\b|No data/, `no figure while loading at ${width}`);
        assert.ok(await noOverflow(), `first-load overflow at ${width}`);
        await page.screenshot({ path: path.join(output, `payments-first-load-${width}.png`), fullPage: true });
        releaseInsights(); insightsGate = null;
        await head(cashCard()).waitFor();
        assert.equal(await page.locator('#main-content .ax-stat').count(), 7, `seven dashboard figures once loaded at ${width}`);
        report.firstLoad.push({ width, loadingSkeletons, pageLoaders: 0 });
    }
    mode = 'empty';
    await page.goto(`${base}/payments/dashboard`);
    await methods.getByText('No observed method amounts', { exact: true }).waitFor();
    assert.match(await page.locator('#main-content .ax-stat').first().textContent(), /No data/);
    if (stateOnly) {
        report.stateGeometry = [];
        for (const width of [360, 1440]) {
            await page.setViewportSize({ width, height: 900 });
            const heights = [];
            mode = 'success';
            transactionMode = 'hold';
            releaseTransactions = null;
            await page.goto(`${base}/payments/others?from=2026-08-01&to=2026-08-31`);
            let vouchers = page.locator('#pmx-mode-bills');
            await vouchers.locator('.ax-skel-group').waitFor();
            heights.push((await vouchers.boundingBox()).height);
            assert.ok(releaseTransactions);
            transactionMode = 'empty';
            await releaseTransactions();
            await vouchers.getByText('No voucher records were observed for this mode and selection.', { exact: true }).waitFor();
            heights.push((await vouchers.boundingBox()).height);
            transactionMode = 'error';
            await page.goto(`${base}/payments/others?from=2026-08-01&to=2026-08-31`);
            vouchers = page.locator('#pmx-mode-bills');
            await vouchers.getByText('Could not load vouchers', { exact: true }).waitFor();
            heights.push((await vouchers.boundingBox()).height);
            /* Retired: pre-batch-18 design (AppDataTable kept one frame height across loading/empty/error;
               heights are still recorded in the report). */
            transactionMode = 'success';
            await vouchers.getByRole('button', { name: 'Try again', exact: true }).click();
            await page.waitForFunction(() => /Vouchers:\s*55/.test(document.querySelector('#pmx-mode-bills > .ax-pager')?.innerText || ''));
            report.stateGeometry.push({ width, heights });
            issuedMode = 'error';
            await page.goto(`${base}/payments/gep?from=2026-08-01&to=2026-08-31`);
            const issued = page.locator('#pmx-gep-issued');
            await issued.getByText('Could not load issued source', { exact: true }).waitFor();
            issuedMode = 'success';
            await issued.getByRole('button', { name: 'Try again', exact: true }).click();
            await issued.getByText('Source unavailable', { exact: false }).first().waitFor();
        }
        transactionMode = 'success';
        await page.goto(`${base}/payments/others?from=2026-08-01&to=2026-08-31`);
        const records = page.locator('#pmx-mode-bills');
        await page.waitForFunction(() => /Vouchers:\s*55/.test(document.querySelector('#pmx-mode-bills > .ax-pager')?.innerText || ''));
        let staleDownloads = 0;
        const staleDownload = () => { staleDownloads += 1; };
        page.on('download', staleDownload);
        transactionMode = 'hold';
        releaseTransactions = null;
        const exportRequest = page.waitForRequest(request => new URL(request.url()).pathname === '/api/payments/transactions');
        await records.getByRole('button', { name: 'Download CSV', exact: true }).click();
        await exportRequest;
        /* An in-app navigation (same document), as a sidebar link click makes. */
        await page.evaluate(() => { window.history.pushState({}, '', '/payments/dashboard'); window.dispatchEvent(new PopStateEvent('popstate')); });
        await head(cashCard()).waitFor();
        assert.ok(releaseTransactions);
        transactionMode = 'success';
        await releaseTransactions();
        await page.waitForTimeout(250);
        assert.equal(staleDownloads, 0, 'An export from the previous report must not download after navigation');
        page.off('download', staleDownload);
    }
    assert.deepEqual(report.errors, []);
    report.checks = stateOnly ? ['voucher loading/empty/error states at 360/1440 (heights recorded)', 'voucher retry', 'issued-source error retry', 'report-change aborts export', 'page error/empty states', 'held first load: in-page skeleton, no page loader or figure (360/1440)']
        : ['seven views across eight widths', 'canonical financial-year invoice expansion', 'roster registered/missing/observed zero', 'RecordList cards and attached fixed50 pagination', 'page2 voucher identity', 'complete55-row decimal CSV', 'showroom CSV blank unknowns', 'PAYM-01 showroom CSV coverage + reconciliation columns + observed coverage line', 'PAYM-02 no bill list read until its showroom opens', 'PAYM-03 exact ₹ on tiles (hover + caption), figures (hover) and opened cards (on screen)', 'multi-showroom API/export scope', 'GEP source availability and paired movement', 'retained-data refresh warning and retry', 'source error retry', 'held first load: in-page skeleton, no page loader or figure (360/1440)', 'empty amount stays unknown'];
} catch (error) {
    report.failure = error.message;
    report.body = await page?.locator('body').innerText();
    await page?.screenshot({ path: path.join(output, 'payments-failure.png'), fullPage: true });
    throw error;
} finally {
    await fs.writeFile(path.join(output, stateOnly ? 'payments-states-browser.json' : 'payments-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ viewports: report.viewports, checks: report.checks, errors: report.errors }));
