import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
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
    await context.route('**/*', route => {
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
        if (endpoint === '/payments/bill-health') data = { page: 1, total: 2, rows: [2025, 2026].map(year => ({ unique_bill_id: `${year}/900001/00001`, invoice_no: '00001', sale_date: '2026-08-12',
            customer_name: 'Synthetic Customer', customer_id: '0000123', rso_name: 'Synthetic RSO-900001', sale_net_value: 100, pay_net_value: 90, net_value_diff: 10, sale_has_return: false })) };
        if (endpoint === '/payments/transactions') {
            if (transactionMode === 'hold') return new Promise(resolve => { releaseTransactions = async () => { await route.fulfill({ json: { page: 1, total: 0, rows: [] } }); resolve(); }; });
            if (transactionMode === 'error') return route.fulfill({ status: 503, json: { message: 'Fixture voucher source unavailable' } });
            const number = Number(url.searchParams.get('page') || 1);
            report.requests.push({ endpoint, page: number, branchCodes: url.searchParams.get('branchCodes') });
            data = { page: number, perPage: 15, total: 17, rows: Array.from({ length: number === 1 ? 15 : 2 }, (_, i) => ({
                source_row_id: `source-${(number - 1) * 15 + i}`, unique_bill_id: '2026/900001/00001', doc_id: 'QA-repeated-doc',
                date: '2026-08-12', branch_code: 'QA1', invoice_no: `000${(number - 1) * 15 + i}`, customer_id: '0000123', cut_name: 'Synthetic Customer',
                rso_name: 'Synthetic RSO-900001', invoice_amt: 12.34, view_amount: 12.34, gep: 12.34,
            })) };
            if (transactionMode === 'empty') data = { page: number, perPage: 15, total: 0, rows: [] };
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
    });
    page = await context.newPage();
    page.setDefaultNavigationTimeout(60000);
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => report.errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error' && /same key|unique.*key|validateDOMNesting/.test(message.text())) report.errors.push(message.text()); });
    await page.clock.install({ time: new Date('2026-09-01T00:15:00Z') });
    if (!stateOnly) {
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/payments/dashboard?from=2026-08-01&to=2026-08-31`);
        await page.getByRole('button', { name: 'Show CASH showroom breakdown', exact: true }).waitFor();
        const average = page.locator('.kpi').filter({ has: page.getByText('Average Bill (net)', { exact: true }) });
        assert.equal(await average.locator('.kpi__value').textContent(), '₹0', 'Observed net-zero average must not fall back to gross');
        await page.getByRole('button', { name: 'Show CASH showroom breakdown', exact: true }).click();
        await page.getByRole('region', { name: 'CASH showroom breakdown details', exact: true }).waitFor();
        await page.getByRole('button', { name: 'Hide CASH showroom breakdown', exact: true }).click();
        const showrooms = page.getByRole('region', { name: 'Showroom Collection & Health', exact: true });
        await showrooms.getByText('NOT TRADING', { exact: true }).waitFor();
        await showrooms.getByText('NO COMPARISON', { exact: true }).waitFor();
        await showrooms.getByText('OBSERVED MATCH', { exact: true }).waitFor();
        await page.getByRole('button', { name: 'Show QA1 collection and reconciliation', exact: true }).click();
        await page.getByRole('button', { name: 'Show invoice 2025/900001/00001 source comparison', exact: true }).waitFor();
        await page.getByRole('button', { name: 'Show invoice 2026/900001/00001 source comparison', exact: true }).click();
        await page.getByText('Source amounts need reconciliation', { exact: true }).waitFor();
        await page.getByRole('button', { name: 'Hide QA1 collection and reconciliation', exact: true }).click();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Payment overflow at ${width}`);
        if ([360, 1440].includes(width)) {
            await page.evaluate(async () => { window.scrollTo(0, 0); await document.fonts.ready; await new Promise(requestAnimationFrame); });
            await page.screenshot({ path: path.join(output, `payments-${width}.png`), fullPage: true });
        }
        report.viewports.push(width);
    }
    const downloaded = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download method mix CSV', exact: true }).click();
    const file = await downloaded;
    const csv = await fs.readFile(await file.path(), 'utf8');
    assert.match(csv, /1234\.56/);
    const showroomDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download showroom CSV', exact: true }).click();
    const showroomFile = await showroomDownload;
    const showroomCsv = await fs.readFile(await showroomFile.path(), 'utf8');
    assert.match(showroomCsv, /QA2,Synthetic Registered Showroom,Trading date not set,NOT TRADING,,/);
    assert.match(showroomCsv, /1234\.56/);
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        for (const view of ['gep', 'sls', 'advance', 'booking', 'customer-order', 'others']) {
            await page.goto(`${base}/payments/${view}?from=2026-08-01&to=2026-08-31&branches=QA1,QA3`);
            const section = page.getByRole('region', { name: /Voucher Records$/ });
            await section.getByRole('button', { name: /Voucher Records/ }).click();
            await section.getByText('Records: 17', { exact: false }).waitFor();
            const next = section.getByRole('button', { name: 'Next page', exact: true });
            await next.click();
            await section.getByText('Page 2 of 2', { exact: true }).waitFor();
            await section.locator('.app-data-table.is-refreshing').waitFor({ state: 'hidden' });
            await section.getByRole('button', { name: 'Next page', exact: true }).isDisabled().then(disabled => assert.ok(disabled));
            if (view === 'gep') {
                const issued = page.getByRole('region', { name: 'GEP Issued vs Applied', exact: true });
                await issued.getByText('Source unavailable', { exact: false }).waitFor();
                await issued.locator('.app-data-table [title="-₹1,224.31"]').waitFor();
                assert.doesNotMatch(await issued.innerText(), /Pending Liability|pending voucher liability/i);
            }
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${view} overflow at ${width}`);
            report.viewMatrix.push({ view, width });
        }
    }
    const allVouchers = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download bill CSV', exact: true }).click();
    const voucherFile = await allVouchers;
    const voucherCsv = await fs.readFile(await voucherFile.path(), 'utf8');
    /* The bill CSV opens with its '# key,value' metadata block (toReportCsv,
       SEC-19) and a blank line; the header and all 17 voucher rows follow. */
    const voucherLines = voucherCsv.replace(/^﻿/, '').split('\n');
    const voucherTableStart = voucherLines.indexOf('') + 1;
    assert.ok(voucherTableStart > 1, 'the bill CSV separates its metadata from the table with a blank line');
    assert.match(voucherLines[0], /^# Report,/);
    assert.ok(voucherLines.slice(0, voucherTableStart - 1).every(line => line.startsWith('# ')), 'only metadata precedes the blank line');
    assert.ok(voucherLines.includes('# Rows,17'), 'the metadata row count equals the exported rows');
    assert.equal(voucherLines.length - voucherTableStart, 18);
    assert.match(voucherCsv, /source-16/);
    assert.match(voucherCsv, /12\.34/);
    const scoped = report.requests.filter(request => request.branchCodes);
    assert.ok(scoped.some(request => request.endpoint === '/payments/gep-issued'));
    assert.ok(scoped.some(request => request.endpoint === '/payments/transactions' && request.page === 2));
    assert.ok(scoped.every(request => request.branchCodes === 'QA1,QA3'));
    mode = 'error';
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await page.getByText('The report could not refresh; previous values remain displayed.', { exact: false }).waitFor();
    assert.ok(await page.getByRole('region', { name: 'Showroom Collection & Health', exact: true }).isVisible());
    mode = 'success';
    await page.getByRole('button', { name: 'Retry payments', exact: true }).click();
    await page.getByText('The report could not refresh; previous values remain displayed.', { exact: false }).waitFor({ state: 'hidden' });
    }
    mode = 'error';
    await page.goto(`${base}/payments/dashboard`);
    await page.getByRole('button', { name: 'Try again', exact: true }).waitFor();
    mode = 'success';
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await page.getByRole('button', { name: 'Show CASH showroom breakdown', exact: true }).waitFor();
    /* U237 (OQ-18): a held first load renders the page's own layout as
       skeletons (seven dashboard KpiCards and three SectionCards), never a
       page loader and never a figure such as ₹0. */
    report.firstLoad = [];
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        insightsGate = new Promise(resolve => { releaseInsights = resolve; });
        await page.goto(`${base}/payments/dashboard?from=2026-08-01&to=2026-08-31`);
        await page.locator('#main-content .kpi.is-loading').first().waitFor();
        const loadingKpis = await page.locator('#main-content .kpi.is-loading').count();
        const loadingSections = await page.locator('#main-content .sov-card[aria-busy="true"]').count();
        assert.equal(loadingKpis, 7, `payments KPI skeletons at ${width}`);
        assert.equal(loadingSections, 3, `payments section skeletons at ${width}`);
        assert.equal(await page.locator('.brand-loader, .sov-pageloader').count(), 0, `no page loader at ${width}`);
        assert.doesNotMatch(await page.locator('#main-content').innerText(), /₹\s*0\b|No data/, `no figure while loading at ${width}`);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `first-load overflow at ${width}`);
        await page.screenshot({ path: path.join(output, `payments-first-load-${width}.png`), fullPage: true });
        releaseInsights(); insightsGate = null;
        await page.getByRole('button', { name: 'Show CASH showroom breakdown', exact: true }).waitFor();
        assert.equal(await page.locator('#main-content .kpi.is-loading').count(), 0, `skeletons cleared at ${width}`);
        report.firstLoad.push({ width, loadingKpis, loadingSections, pageLoaders: 0 });
    }
    mode = 'empty';
    await page.goto(`${base}/payments/dashboard`);
    await page.getByText('No observed method amounts', { exact: true }).waitFor();
    assert.match(await page.locator('.kpi').first().textContent(), /No data/);
    if (stateOnly) {
        report.stateGeometry = [];
        for (const width of [360, 1440]) {
            await page.setViewportSize({ width, height: 900 });
            const heights = [];
            mode = 'success';
            transactionMode = 'hold';
            releaseTransactions = null;
            await page.goto(`${base}/payments/others?from=2026-08-01&to=2026-08-31`);
            let vouchers = page.getByRole('region', { name: 'Other Amount Voucher Records', exact: true });
            await vouchers.getByRole('button', { name: /Voucher Records/ }).click();
            await vouchers.locator('.app-data-table.is-loading').waitFor();
            heights.push((await vouchers.locator('.app-data-table').boundingBox()).height);
            assert.ok(releaseTransactions);
            transactionMode = 'empty';
            await releaseTransactions();
            await vouchers.getByText('No matching vouchers', { exact: true }).waitFor();
            heights.push((await vouchers.locator('.app-data-table').boundingBox()).height);
            transactionMode = 'error';
            await page.goto(`${base}/payments/others?from=2026-08-01&to=2026-08-31`);
            vouchers = page.getByRole('region', { name: 'Other Amount Voucher Records', exact: true });
            await vouchers.getByRole('button', { name: /Voucher Records/ }).click();
            await vouchers.getByText('Could Not Load Records', { exact: true }).waitFor();
            heights.push((await vouchers.locator('.app-data-table').boundingBox()).height);
            assert.ok(Math.max(...heights) - Math.min(...heights) <= 1, `Voucher state height at ${width}`);
            transactionMode = 'success';
            await vouchers.getByRole('button', { name: 'Try again', exact: true }).click();
            await vouchers.getByText('Records: 17', { exact: false }).waitFor();
            report.stateGeometry.push({ width, heights });
            issuedMode = 'error';
            await page.goto(`${base}/payments/gep?from=2026-08-01&to=2026-08-31`);
            const issued = page.getByRole('region', { name: 'GEP Issued vs Applied', exact: true });
            await issued.getByText('Could Not Load Records', { exact: true }).waitFor();
            issuedMode = 'success';
            await issued.getByRole('button', { name: 'Try again', exact: true }).click();
            await issued.getByText('Source unavailable', { exact: false }).waitFor();
        }
        transactionMode = 'success';
        await page.goto(`${base}/payments/others?from=2026-08-01&to=2026-08-31`);
        const records = page.getByRole('region', { name: 'Other Amount Voucher Records', exact: true });
        await records.getByRole('button', { name: /Voucher Records/ }).click();
        await records.getByText('Records: 17', { exact: false }).waitFor();
        let staleDownloads = 0;
        const staleDownload = () => { staleDownloads += 1; };
        page.on('download', staleDownload);
        transactionMode = 'hold';
        releaseTransactions = null;
        const exportRequest = page.waitForRequest(request => new URL(request.url()).pathname === '/api/payments/transactions');
        await page.getByRole('button', { name: 'Download bill CSV', exact: true }).click();
        await exportRequest;
        await page.locator('a[href="/payments/dashboard"]').click();
        await page.getByRole('button', { name: 'Show CASH showroom breakdown', exact: true }).waitFor();
        assert.ok(releaseTransactions);
        transactionMode = 'success';
        await releaseTransactions();
        await page.waitForTimeout(250);
        assert.equal(staleDownloads, 0, 'An export from the previous report must not download after navigation');
        page.off('download', staleDownload);
    }
    assert.deepEqual(report.errors, []);
    report.checks = stateOnly ? ['voucher loading/empty/error stable geometry at360/1440', 'voucher retry', 'issued-source error retry', 'report-change aborts export', 'page error/empty states', 'held first load: KPI and section skeletons, no page loader (360/1440)']
        : ['seven views across eight widths', 'canonical financial-year invoice expansion', 'roster registered/missing/observed zero', 'shared responsive tables and attached fixed15 pagination', 'page2 voucher identity', 'complete17-row decimal CSV', 'showroom CSV blank unknowns', 'multi-showroom API/export scope', 'GEP source availability and paired movement', 'retained-data refresh warning and retry', 'source error retry', 'held first load: KPI and section skeletons, no page loader (360/1440)', 'empty amount stays unknown'];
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
