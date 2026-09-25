/* Norm coverage BEHAVIOUR fixture (U179 part 2; promoted from the 15-Sep W5-04
 * scratch fixture and re-pointed at the current screens).
 *
 * Synthetic data only: every /api call is answered here and every off-origin
 * request is aborted. The ONLY write allowed is the realtime ticket POST
 * (answerLiveEvents); any other write is recorded and must stay zero.
 *
 * web/test/norm-coverage-page.browser.mjs owns the DESIGN of the coverage
 * screen (route, headings, columns, chips, widths, loading and failed states).
 * This fixture deliberately covers only what that one does not:
 *   - the coverage + grid-capacity READ PAIR: the coverage screen reads
 *     /stock/norm-coverage with its filters and page, the product norms grid
 *     reads /stock/norm-coverage/products/:id/capacity, and both sit under the
 *     ['stock', 'norm-coverage'] order-capacity prefix.
 *   - invalidateOrderCapacityViews refetches BOTH of them, and the above-norm
 *     report with the below-norm report.
 *   - the coverage list renders its rows and states.
 *   - the Show filter sends over_norm_only=true and offers Reset filters.
 *   - Export sends the same filters WITHOUT a page.
 *   - a failed capacity read reads "Unknown — could not load", never 0.
 *   - Below Product Norm labels its metric "Physical gap PCS (norm − stock)"
 *     with the not-orderable helper; Above Product Norm carries Incoming and
 *     Exposure.
 *   - an earlier stock date shows the current-orders notice and
 *     "Unknown — earlier stock date" for incoming, never a zero.
 *   - SKC-05: each report's totals line, labelled "partial: stock for N of M
 *     showrooms" when stock coverage is incomplete and "Total for this
 *     search" once a search is applied.
 *   - the 'user' (RSO) role is denied and makes no coverage or capacity read.
 *
 * Run from the repository root against a fixture-mode Vite:
 *   node web/test/run-fixtures.mjs norm-coverage --port 5480 --evidence <dir>
 * (SUNAAR_QA_NODE_MODULES must name a node_modules that holds playwright.) */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { sweepPhoneTouch } from './helpers/phone-touch.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';

const require = createRequire(import.meta.url);
const moduleRoot = process.env.SUNAAR_QA_NODE_MODULES;
const { chromium } = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'norm-coverage-failure.png');
await assertFixtureServer(base);

const report = { fixtureOnly: true, base, checks: [], errors: [], consoleErrors: [], phoneLayout: [] };
const admin = { id: 999504, account_type: 'admin', role: 'admin', branch_ids: [], full_name: 'Coverage QA' };
const rso = { id: 999505, account_type: 'employee', role: 'user', branch_ids: [4], full_name: 'User QA' };
const product = { id: 6, name: 'RING', main_category: 'gold-plain', norm_type: 'product', slab_count: 2, norm_total: 110, actual_total: 73, actual_state: 'complete', configured: true };
const branch = { id: 4, code: 'QA', name: 'Fixture Showroom', active_since: '2020-01-01' };
const slabs = [
    { id: 7, product_id: 6, min_weight: 4, max_weight: 6, avg_weight: 5 },
    { id: 8, product_id: 6, min_weight: 6, max_weight: 8, avg_weight: 7 },
];
const ago = (ms) => new Date(Date.now() - ms).toISOString();

/* Coverage rows mirror normCoverage.service buildRow(). */
const coverageRow = (slabId, slab, fields) => ({
    _key: `4:${slabId}`, branch_id: 4, branch_code: 'QA', branch_name: 'Fixture Showroom', product_id: 6, product_name: 'RING', slab_id: slabId,
    slab: { basis: 'net_weight_g', upper_inclusive: false, ...slab }, norm_state: 'configured', stock_state: 'complete', stock_as_of: ago(3600000),
    stock_valid_until: new Date(Date.now() + 3600000).toISOString(),
    commitments_complete: true, blocking_code: null, blocking_message: null, matching_vendor_items: 0, scope_id: slabId + 100,
    source_health: 'complete', source_coverage_state: 'complete', last_successful_sync: ago(9000000), ...fields,
});
const coverageRows = [
    coverageRow(7, { min: 4, max: 6 }, { norm_pcs: 100, stock_pcs: 70, active_commitment_pcs: 20, completed_unverified_pcs: 5, physical_gap_pcs: 30,
        orderable_allowance_pcs: 10, over_norm_pcs: 0, matching_vendor_items: 1, data_health: 'ready', decision_state: 'ready' }),
    coverageRow(8, { min: 6, max: 8 }, { norm_pcs: null, norm_state: 'missing', stock_pcs: 5, active_commitment_pcs: 0, completed_unverified_pcs: 0, physical_gap_pcs: null,
        orderable_allowance_pcs: null, over_norm_pcs: null, blocking_code: 'NORM_MISSING', blocking_message: 'Norm is not configured.', data_health: 'norm_missing', decision_state: 'blocked' }),
    coverageRow(9, { min: 8, max: 12 }, { norm_pcs: 40, stock_pcs: null, stock_state: 'stale', stock_as_of: null, stock_valid_until: null, active_commitment_pcs: 0, completed_unverified_pcs: 0,
        physical_gap_pcs: null, orderable_allowance_pcs: null, over_norm_pcs: null, blocking_code: 'STOCK_STALE',
        blocking_message: 'The verified stock snapshot has expired.', data_health: 'stale', decision_state: 'blocked' }),
    coverageRow(10, { min: 12, max: 16 }, { norm_pcs: 20, stock_pcs: 18, active_commitment_pcs: 6, completed_unverified_pcs: 0, physical_gap_pcs: 2,
        orderable_allowance_pcs: 0, over_norm_pcs: 4, matching_vendor_items: 1, data_health: 'ready', decision_state: 'exhausted' }),
];
const knownSum = (rows, key) => rows.reduce((total, row) => (row[key] == null
    ? { ...total, unknown_rows: total.unknown_rows + 1 } : { ...total, sum: total.sum + Number(row[key]) }), { sum: 0, unknown_rows: 0 });
const coverageReport = (rows) => ({
    generated_at: new Date().toISOString(), business_date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()),
    main_category: 'gold-plain', unit: 'g', measurement_basis: 'net_weight_g', filters: { branch_ids: [] },
    branches: [{ ...branch, trading: true }, { id: 5, code: 'N18', name: 'Opens later', active_since: null, trading: false }],
    products: [{ id: 6, name: 'RING' }], stock_as_of: ago(3600000),
    coverage_warnings: [{ code: 'BRANCH_NOT_TRADING', branch_ids: [5], message: 'N18 · Opens later has not started trading. Norm coverage starts on the opening date.' }],
    totals: {
        rows: rows.length,
        open_for_ordering: rows.filter((row) => row.data_health === 'ready' && row.orderable_allowance_pcs > 0 && row.matching_vendor_items > 0).length,
        no_vendor_items: 0, exhausted: rows.filter((row) => row.decision_state === 'exhausted').length,
        over_norm_rows: rows.filter((row) => row.over_norm_pcs > 0).length,
        blocked_rows: rows.filter((row) => row.data_health !== 'ready').length,
        by_health: Object.fromEntries(['ready', 'blocked', 'stale', 'unreviewed', 'norm_missing', 'norm_zero']
            .map((health) => [health, rows.filter((row) => row.data_health === health).length])),
        by_blocking_code: {}, norm_pcs: knownSum(rows, 'norm_pcs'), stock_pcs: knownSum(rows, 'stock_pcs'),
        active_commitment_pcs: knownSum(rows, 'active_commitment_pcs'), completed_unverified_pcs: knownSum(rows, 'completed_unverified_pcs'),
        physical_gap_pcs: knownSum(rows, 'physical_gap_pcs'), orderable_allowance_pcs: knownSum(rows, 'orderable_allowance_pcs'),
        over_norm_pcs: knownSum(rows, 'over_norm_pcs'),
    },
    page: 1, perPage: 15, total: rows.length, pages: rows.length ? 1 : 0, rows,
});
const capacity = {
    product_id: 6, generated_at: new Date().toISOString(), capacity_relevant: true, available: true, branch_ids: [4],
    capacity: {
        7: { 4: { scope_id: 107, state: 'ready', norm: 100, stock: 70, commitments: 20, commitments_complete: true, allowance: 10, over_norm: 0, blocked_code: null, blocked_message: null, matching_vendor_items: 1 } },
        8: { 4: { scope_id: null, state: 'blocked', norm: 10, stock: null, commitments: null, commitments_complete: null, allowance: null, over_norm: null,
            blocked_code: 'CAPACITY_SCOPE_NOT_REVIEWED', blocked_message: 'This branch and norm slab need a reviewed stock-source scope.', matching_vendor_items: 0 } },
    },
    lastModified: { 7: { 4: { at: ago(86400000), actor_name: 'Admin QA' } } },
};
/* No `capacity` key: the grid does not seed the query, so the capacity READ happens. */
const grid = {
    product, branches: [branch], slabs, values: { 7: { 4: 100 }, 8: { 4: 10 } }, actuals: { 7: { 4: 70 }, 8: { 4: 3 } },
    coverage: { 4: true }, coverageStates: { 4: 'complete' }, coverageComplete: true,
    actualMetrics: { 7: { 4: { pcs: 70, netWeight: 350, carat: null } }, 8: { 4: { pcs: 3, netWeight: 21, carat: null } } },
    avgWeight: {}, sales3m: {}, meta: { unit: 'g', warnings: [], capacityRelevant: true, sourceCoverage: { complete: true, completeBranches: 1, expectedBranches: 1 } },
};
const varianceBase = { category: 'gold-plain', unit: 'g', page: 1, perPage: 15, pages: 1,
    coverage: { eligibleShowrooms: 1, coveredShowrooms: 1, missingShowrooms: [], unknownMeasurementCells: 0, complete: true } };
const shortages = { ...varianceBase, total: 1,
    summary: { affectedCells: 1, affectedShowrooms: 1, affectedProducts: 1, shortagePcs: 30, normPcs: 100, actualPcs: 70, normWeight: 500, actualWeight: 350 },
    rows: [{ _key: '4:6:7', branchId: 4, branchCode: 'QA', branchName: 'Fixture Showroom', productId: 6, product: 'RING', slabId: 7, minWeight: 4, maxWeight: 6,
        normPcs: 100, actualPcs: 70, shortagePcs: 30, differencePcs: -30, actualWeight: 350, avgWeight: 5, normWeight: 500, unit: 'g' }] };
const overages = { ...varianceBase, total: 2, commitmentsAvailable: true, commitmentsIncluded: true,
    summary: { affectedCells: 2, affectedShowrooms: 1, affectedProducts: 2, excessPcs: 2, normPcs: 90, actualPcs: 72, normWeight: 1340, actualWeight: 1056,
        commitmentsPcs: 30, commitmentsUnknownCells: 1, exposurePcs: 12 },
    rows: [
        { _key: '4:9:61', branchId: 4, branchCode: 'QA', branchName: 'Fixture Showroom', productId: 9, product: 'BANGLE', slabId: 61, minWeight: 10, maxWeight: 20,
            normPcs: 80, actualPcs: 60, excessPcs: 0, differencePcs: -20, actualWeight: 900, avgWeight: 15, normWeight: 1200, unit: 'g', commitmentsPcs: 30, commitmentsUnknown: false, exposurePcs: 10 },
        { _key: '4:6:15', branchId: 4, branchCode: 'QA', branchName: 'Fixture Showroom', productId: 6, product: 'RING', slabId: 15, minWeight: 12, maxWeight: 16,
            normPcs: 10, actualPcs: 12, excessPcs: 2, differencePcs: 2, actualWeight: 156, avgWeight: 14, normWeight: 140, unit: 'g', commitmentsPcs: null, commitmentsUnknown: true, exposurePcs: 2 },
    ] };
/* An earlier stock date: the server adds no current orders, so every incoming value is unknown. */
const earlierOverages = { ...overages, total: 1, commitmentsIncluded: false,
    summary: { ...overages.summary, affectedCells: 1, affectedProducts: 1, commitmentsPcs: null, commitmentsUnknownCells: 1, exposurePcs: 2 },
    rows: [overages.rows[1]] };
/* One of two eligible showrooms has no stock for the date (SKC-05 partial totals). */
const partialVarianceCoverage = { eligibleShowrooms: 2, coveredShowrooms: 1, unknownMeasurementCells: 0, complete: false,
    missingShowrooms: [{ branchId: 5, branchCode: 'N18', branchName: 'Opens later' }] };
const withVarianceCoverage = (body) => (state.partialCoverage ? { ...body, coverage: partialVarianceCoverage } : body);
/* StockCategory's other sections, shaped as web/test/stock-reporting.browser.mjs serves them. */
const age = Object.fromEntries(['normal', 'monitor', 'push', 'clearance', 'dead']
    .map((key) => [key, { pieces: key === 'dead' ? 1 : 0, weight: key === 'dead' ? '1.2' : '0', value: null, pct: key === 'dead' ? 50 : 0 }]));
const metric = { pieces: 2, weight: '2.3', value: '10.5', pct: 100, deadWeight: '1.2', deadValue: null, deadPieces: 1, deadPct: 50,
    avgAge: 200, avgAgeHo: 220, avgTransit: 20, freshPct: 0, agingPct: 50, freshValue: 0, agingValue: null };
const stockRows = [{ branchId: 4, code: 'QA', name: 'Fixture Showroom', ...metric, state: 'complete', coverage: true,
    gold: { weight: '2.3', dead: '1.2', pct: 50 }, diamond: { weight: 0, dead: 0, pct: 0 }, pjws: { weight: 0, dead: 0, pct: 0 }, other: { weight: null, dead: null, pct: null } }];
const stockCoverage = { totalBranches: 1, expectedBranches: 1, coveredBranches: 1, completeBranches: 1, complete: true };
const readiness = () => ({ read_only: true, generated_at: new Date().toISOString(), snapshot_date: new Date().toISOString().slice(0, 10),
    certification: 'sunaar.stock.v1', ordering_enabled: true, active_mappings: 1, unattributed_legacy_orders: 0, branches: [], not_trading_branches: [] });

const state = { capacityMode: 'ready', overagesEarlier: false, partialCoverage: false };
const reads = [];
const writes = [];
let viewer = admin;

const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
let context = null;

const route = async (routeRequest) => {
    const req = routeRequest.request(), url = new URL(req.url());
    if (!url.pathname.startsWith('/api/')) return url.origin === new URL(base).origin ? routeRequest.continue() : routeRequest.abort();
    const live = answerLiveEvents(routeRequest); if (live) return live;
    if (req.method() !== 'GET') { writes.push({ path: url.pathname, method: req.method() }); return routeRequest.fulfill({ status: 409, json: { message: 'Fixture refuses writes.' } }); }
    reads.push(url.pathname + url.search);
    const p = url.pathname;
    if (p === '/api/auth/me') return routeRequest.fulfill({ json: { user: viewer } });
    if (p === '/api/org/branches/lookup') return routeRequest.fulfill({ json: { branches: [branch] } });
    if (p === '/api/org/norms/products') return routeRequest.fulfill({ json: { products: [product] } });
    if (/^\/api\/org\/norms\/products\/\d+\/grid$/.test(p)) return routeRequest.fulfill({ json: grid });
    if (p === '/api/org/norms/product-suggestions') return routeRequest.fulfill({ json: { suggestions: [] } });
    if (p === '/api/stock/norm-coverage/products/6/capacity') {
        return state.capacityMode === 'error'
            ? routeRequest.fulfill({ status: 503, json: { message: 'Fixture capacity unavailable' } })
            : routeRequest.fulfill({ json: capacity });
    }
    if (p === '/api/stock/norm-coverage/export.xlsx') {
        return routeRequest.fulfill({ status: 200, body: Buffer.from('fixture-xlsx'),
            headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' } });
    }
    if (p === '/api/stock/norm-coverage') {
        const rows = url.searchParams.get('over_norm_only') === 'true' ? coverageRows.filter((row) => row.over_norm_pcs > 0) : coverageRows;
        return routeRequest.fulfill({ json: coverageReport(rows) });
    }
    if (['/api/vendors/orders/capacity/readiness', '/api/vendors/orders/capacity/readiness/mine'].includes(p)) return routeRequest.fulfill({ json: readiness() });
    const envelope = { date: url.searchParams.get('date'), coverage: stockCoverage, page: 1, perPage: 15, pages: 1, total: 1 };
    if (p.startsWith('/api/stock/norm-shortages/')) return routeRequest.fulfill({ json: withVarianceCoverage({ ...shortages, date: envelope.date }) });
    if (p.startsWith('/api/stock/norm-overages/')) return routeRequest.fulfill({ json: withVarianceCoverage({ ...(state.overagesEarlier ? earlierOverages : overages), date: envelope.date }) });
    if (p.includes('/insights/')) {
        return routeRequest.fulfill({ json: { ...envelope, category: 'gold-plain', unit: 'g',
            totals: { ...metric, branches: 1, vendors: 1, unknownAgePieces: 0 }, age, alerts: [], branches: stockRows } });
    }
    if (p.includes('/showrooms/')) return routeRequest.fulfill({ json: { ...envelope, rows: stockRows } });
    if (p.includes('/by-category/')) return routeRequest.fulfill({ json: { ...envelope, columns: ['NW'], rows: [], total: 0, pagination: { page: 1, perPage: 15, total: 0, pages: 1 } } });
    if (p.includes('/dead-stock/')) return routeRequest.fulfill({ json: { ...envelope, rows: [{ ...metric, tagId: 'G1', branch: 'QA', vendor: 'Fixture maker', product: 'RING', ageDays: 365, ageHoDays: 400 }] } });
    if (p.startsWith('/api/stock/')) return routeRequest.fulfill({ json: { ...envelope, rows: [{ ...metric, name: 'Fixture maker', product: 'RING', karat: '22' }] } });
    return routeRequest.fulfill({ json: { data: [], rows: [], resources: [], pagination: { page: 1, pages: 0, total: 0, perPage: 15 } } });
};

const openAs = async (user, token) => {
    if (context) await context.close();
    viewer = user;
    context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true, reducedMotion: 'reduce' });
    await context.addInitScript((payload) => {
        localStorage.setItem('sunaar.token', payload.token);
        localStorage.setItem('sunaar.user', JSON.stringify(payload.user));
    }, { user, token });
    await context.route('**/*', route);
    page = await context.newPage();
    page.setDefaultTimeout(30000);
    page.on('pageerror', (error) => report.errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') report.consoleErrors.push(message.text().slice(0, 200)); });
    return page;
};

const visible = (text) => page.locator(`text=${JSON.stringify(text)} >> visible=true`).first();
const noOverflow = async (label) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${label}: body overflows`);
const go = (pathname) => page.goto(`${base}${pathname}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
const countReads = (test) => reads.filter(test).length;
const invalidateOrderCapacity = () => page.evaluate(async () => {
    const { invalidateOrderCapacityViews } = await import('/src/api/queryClient.js');
    await invalidateOrderCapacityViews();
});
const waitForMore = async (label, test, before) => {
    for (let i = 0; i < 100 && countReads(test) <= before; i += 1) await page.waitForTimeout(100);
    assert.ok(countReads(test) > before, `${label} refetches after an order, cancellation or receipt`);
};
const isCapacityRead = (read) => read === '/api/stock/norm-coverage/products/6/capacity';
const isCoverageRead = (read) => read.startsWith('/api/stock/norm-coverage?');

try {
    await fs.mkdir(output, { recursive: true });
    await openAs(admin, 'isolated-norm-coverage-behaviour');

    /* 1. The coverage screen reads /stock/norm-coverage with its category and
          fixed-50 page, and renders the list with its states. */
    await go('/stock/norm-coverage/gold-plain');
    await visible('Slabs open for ordering').waitFor({ timeout: 90000 });
    await page.locator('text=4.000 to under 6.000 g >> visible=true').first().waitFor();
    for (const text of ['Can order', 'No norm configured', 'Over norm by 4', '20 (5 unverified)']) await visible(text).waitFor();
    /* The formula stays a plain muted note under the table. */
    await visible('Physical gap = norm − stock. Orderable = norm − stock − incoming, never below zero. An unknown value blocks ordering and is never read as zero.').waitFor();
    /* Unknown values name their reason in visible text, never a bare "Unknown". */
    for (const text of ['Unknown — stock expired', 'Unknown — norm not set']) await visible(text).waitFor();
    assert.equal(await page.locator('#norm-coverage').locator('text="Unknown" >> visible=true').count(), 0, 'no bare Unknown without a reason');
    await visible('N18 · Opens later has not started trading. Norm coverage starts on the opening date.').waitFor();
    await noOverflow('norm coverage list');
    assert.ok(reads.some((read) => read.startsWith('/api/stock/norm-coverage?') && read.includes('main_category=gold-plain')),
        'the coverage screen reads /stock/norm-coverage for its category');
    report.checks.push('the coverage screen reads /stock/norm-coverage for its category and lists rows with Can order, blocked reasons and unverified pieces');

    /* 2. The Show filter sends over_norm_only and offers Reset filters. */
    await page.getByRole('combobox', { name: 'Show', exact: true }).click();
    await Promise.all([
        page.waitForRequest((request) => request.url().includes('/api/stock/norm-coverage?') && request.url().includes('over_norm_only=true')),
        page.getByRole('option', { name: 'Over norm', exact: true }).click(),
    ]);
    await page.getByRole('button', { name: 'Reset filters', exact: true }).waitFor();
    assert.match(await page.getByRole('combobox', { name: 'Show', exact: true }).innerText(), /Over norm/);
    await page.waitForFunction(() => !document.body.innerText.includes('4.000 to under 6.000 g'));
    await visible('Over norm by 4').waitFor();
    report.checks.push('the Show filter sends over_norm_only=true, keeps Over norm in the Show control and offers Reset filters');

    /* 3. Export sends the same filters, without a page. */
    const [exportRequest] = await Promise.all([
        page.waitForRequest((request) => request.url().includes('/api/stock/norm-coverage/export.xlsx')),
        page.getByRole('button', { name: 'Export', exact: true }).click(),
    ]);
    const exportUrl = new URL(exportRequest.url());
    assert.equal(exportUrl.searchParams.get('over_norm_only'), 'true', 'the export carries the screen filters');
    assert.equal(exportUrl.searchParams.get('main_category'), 'gold-plain');
    assert.equal(exportUrl.searchParams.has('page'), false, 'the export is the whole report, never one page');
    report.checks.push('Export sends the same filters as the list, without a page');

    /* 4. invalidateOrderCapacityViews refetches the coverage list. */
    {
        const before = countReads(isCoverageRead);
        await invalidateOrderCapacity();
        await waitForMore('norm coverage list', isCoverageRead, before);
    }
    report.checks.push('invalidateOrderCapacityViews refetches the coverage list');

    /* 5. The other half of the read pair: the product norms grid reads
          /stock/norm-coverage/products/:id/capacity and refetches with it. */
    await go('/stock/norms/gold-plain');
    await visible('ALLOWANCE').waitFor({ timeout: 90000 });
    for (const text of ['INCOMING', 'OVER NORM', 'LAST CHANGE', '10 pcs', 'Unknown — stock scope not reviewed']) await visible(text).waitFor();
    await noOverflow('grid capacity rows');
    assert.ok(reads.includes('/api/stock/norm-coverage/products/6/capacity'), 'the grid reads the capacity endpoint');
    {
        const before = countReads(isCapacityRead);
        await invalidateOrderCapacity();
        await waitForMore('grid capacity rows', isCapacityRead, before);
    }
    report.checks.push('the product norms grid reads /stock/norm-coverage/products/:id/capacity, shows INCOMING, ALLOWANCE, OVER NORM and LAST CHANGE, and refetches with the coverage list');

    /* 6. A failed capacity read reads "Unknown — could not load", never 0. */
    state.capacityMode = 'error';
    await go('/stock/norms/gold-plain');
    await visible('Unknown — could not load').waitFor({ timeout: 90000 });
    /* Each capacity figure is an .ng-row of label + value: read the three rows
       that carry a figure and prove none of them fell back to 0. */
    const capacityRows = await page.locator('.ng-row').filter({ hasText: /INCOMING|ALLOWANCE|OVER NORM/ })
        .evaluateAll((nodes) => nodes.map((node) => node.innerText.replace(/\s+/g, ' ').trim()));
    assert.ok(capacityRows.length >= 3, `the three capacity rows render (${JSON.stringify(capacityRows)})`);
    for (const row of capacityRows) {
        assert.match(row, /Unknown \u2014 could not load/, `a failed capacity read names its reason (${row})`);
        assert.doesNotMatch(row, /\b0\b/, `a failed capacity read never reads 0 pieces (${row})`);
    }
    state.capacityMode = 'ready';
    report.checks.push('a failed capacity read shows Unknown — could not load in the grid cells, never 0');

    /* 7. Below and above norm reports on the category page. */
    await go('/stock/gold-plain');
    await visible('Below Product Norm').waitFor({ timeout: 90000 });
    await visible('Physical gap PCS (norm − stock)').waitFor();
    await visible('Physical gap = norm − stock. Not an orderable quantity — see Orderable allowance in Norm Coverage.').waitFor();
    await visible('30 gap').waitFor();
    await visible('Above Product Norm').waitFor();
    await visible('Exposure PCS').waitFor();
    await visible('Incoming PCS').waitFor();
    await visible('10 over').waitFor();
    assert.equal(await page.locator('text="Shortage PCS" >> visible=true').count(), 0, 'the old Shortage PCS label is gone');
    /* SKC-05 (restored 25-Sep-2026): each report's totals line from the
       server summary, with the stock-only exposure qualifier. */
    const totalsLine = async (mode) => (await page.locator(`[data-norm-totals="${mode}"]`).innerText()).replace(/\s+/g, ' ').trim();
    await page.waitForFunction(() => /^Total: \d/.test(document.querySelector('[data-norm-totals="above"]')?.textContent || ''));
    assert.equal(await totalsLine('below'), 'Total: 1 slab · 30 PCS physical gap');
    assert.equal(await totalsLine('above'), 'Total: 2 slabs · 2 PCS over · 12 PCS exposure (1 slab counts stock only)');
    assert.equal(await page.locator('[data-norm-totals="above"] span[title="12 PCS exposure = stock + incoming − norm (1 slab counts stock only)"]').count(), 1,
        'the exposure total says what it is in its title');
    await noOverflow('category norm reports');
    report.checks.push('Below Product Norm labels the metric Physical gap PCS (norm − stock) with the not-orderable helper; Above Product Norm carries Incoming PCS and Exposure PCS');
    report.checks.push('SKC-05: Below / Above Product Norm show their totals line (slabs · gap or over PCS · exposure PCS, stock-only qualifier)');

    /* 8. The above-norm report carries Incoming and Exposure, so it refetches
          after order actions just like the below-norm report. */
    {
        const isOverages = (read) => read.startsWith('/api/stock/norm-overages/gold-plain?');
        const isShortages = (read) => read.startsWith('/api/stock/norm-shortages/gold-plain?');
        const [overagesBefore, shortagesBefore] = [countReads(isOverages), countReads(isShortages)];
        await invalidateOrderCapacity();
        await waitForMore('above-norm report', isOverages, overagesBefore);
        await waitForMore('below-norm report', isShortages, shortagesBefore);
    }
    report.checks.push('invalidateOrderCapacityViews refetches the above-norm report with the below-norm report');

    /* 9. An earlier stock date: current orders are not added, and the screen says so. */
    state.overagesEarlier = true;
    await go('/stock/gold-plain');
    await visible('Above Product Norm').waitFor({ timeout: 90000 });
    await visible('Incoming pieces are current open orders, so they are added only to today’s stock. For this earlier date, incoming reads Unknown and exposure counts stock only.').waitFor();
    await page.locator('#stx-above-product-norm').locator('text="Unknown — earlier stock date" >> visible=true').first().waitFor();
    const aboveText = await page.locator('#stx-above-product-norm').innerText();
    assert.doesNotMatch(aboveText, /Incoming PCS\s*0\b/, 'unknown incoming is never read as zero');
    await page.waitForFunction(() => /^Total: 1 slab/.test(document.querySelector('[data-norm-totals="above"]')?.textContent || ''));
    assert.equal(await totalsLine('above'), 'Total: 1 slab · 2 PCS over · 2 PCS exposure (1 slab counts stock only)', 'the earlier-date totals count stock only');
    await noOverflow('earlier-date above-norm report');
    state.overagesEarlier = false;
    report.checks.push('an earlier stock date shows the current-orders notice and Unknown — earlier stock date for incoming, never 0');

    /* 9b. SKC-05 wiring on the page: incomplete stock coverage names what the
           totals cover, and an applied search relabels only that report's total. */
    state.partialCoverage = true;
    await go('/stock/gold-plain');
    await visible('Above Product Norm').waitFor({ timeout: 90000 });
    await page.waitForFunction(() => ['below', 'above'].every((mode) => /^Total: \d/.test(document.querySelector(`[data-norm-totals="${mode}"]`)?.textContent || '')));
    assert.equal(await totalsLine('below'), 'Total: 1 slab · 30 PCS physical gap · partial: stock for 1 of 2 showrooms');
    assert.equal(await totalsLine('above'), 'Total: 2 slabs · 2 PCS over · 12 PCS exposure (1 slab counts stock only) · partial: stock for 1 of 2 showrooms');
    state.partialCoverage = false;
    const belowSection = page.locator('#stx-below-product-norm');
    await Promise.all([
        page.waitForRequest((request) => request.url().includes('/api/stock/norm-shortages/gold-plain?') && new URL(request.url()).searchParams.get('q') === 'RING'),
        belowSection.getByRole('searchbox', { name: 'Search', exact: true }).fill('RING'),
    ]);
    await page.waitForFunction(() => /^Total for this search: /.test(document.querySelector('[data-norm-totals="below"]')?.textContent || ''));
    assert.equal(await totalsLine('below'), 'Total for this search: 1 slab · 30 PCS physical gap');
    assert.match(await totalsLine('above'), /^Total: 2 slabs/, 'the unsearched report keeps its plain Total');
    await noOverflow('category norm totals with a search');
    report.checks.push('SKC-05: partial stock coverage adds "partial: stock for 1 of 2 showrooms" to both totals lines, and a search relabels that report "Total for this search"');

    /* Phone layout (owner request 24-Sep-2026): the coverage screen and the
       category page's below / above norm reports at 360 / 390 / 430 on a touch
       screen hold the owner's alignment rules. */
    for (const [pathname, ready] of [['/stock/norm-coverage/gold-plain', 'Slabs open for ordering'], ['/stock/gold-plain', 'Above Product Norm']]) {
        await sweepPhoneTouch(page, pathname, { results: report.phoneLayout, open: async () => {
            await go(pathname);
            await visible(ready).waitFor({ timeout: 90000 });
            await page.waitForFunction(() => !document.querySelector('.ax-skel-group'));
        } });
    }
    report.checks.push('phone layout probe on the coverage screen and the category norm reports at 360, 390 and 430');

    /* 10. The bottom-tier ('user') role never requests or sees norm coverage.
           STOCK_VIEW_ROLES and NORM_COVERAGE_ROLES both exclude it. */
    await openAs(rso, 'isolated-norm-coverage-behaviour-user');
    const before = reads.length;
    for (const pathname of ['/stock/norm-coverage/gold-plain', '/stock/norms/gold-plain']) {
        await go(pathname);
        await visible('No permission').waitFor({ timeout: 90000 });
        assert.equal(await page.locator('text="Norm Coverage" >> visible=true').count(), 0, `${pathname}: no coverage screen for the user role`);
        assert.equal(await page.locator('text="ALLOWANCE" >> visible=true').count(), 0, `${pathname}: no capacity cells for the user role`);
    }
    await page.waitForTimeout(1500);
    assert.ok(!reads.slice(before).some((read) => read.includes('/norm-coverage')), 'no coverage or capacity read for the user role');
    report.checks.push('the user role is denied both norm screens and makes no coverage or capacity request');

    assert.deepEqual(writes, [], 'the fixture flow makes no write other than the realtime ticket');
    assert.deepEqual(report.errors, []);
} catch (error) {
    report.errors.push(error.message);
    if (page) await page.screenshot({ path: path.join(output, 'norm-coverage-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'norm-coverage-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify(report, null, 2));
