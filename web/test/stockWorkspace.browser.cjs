/* Synthetic end-to-end stock checks. Every API call is intercepted; no live
   stock, norm, order, or customer record is changed. Requires local Vite. */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || '../../tools/training-video/node_modules/playwright-core');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const base = process.env.STOCK_BROWSER_URL || 'http://127.0.0.1:5173';
const output = process.env.STOCK_BROWSER_OUTPUT || path.join(os.tmpdir(), 'sunaar-stock-workspace-check');
const user = { id: 999991, role: 'super_admin', account_type: 'admin', name: 'Stock Preview', branch_ids: [25] };
const branch = { id: 25, branchId: 25, code: 'CHK', name: 'Preview Showroom', active_since: '2022-01-01', coverage: true };
const missing = { id: 26, branchId: 26, code: 'NEW', name: 'Registered Showroom', active_since: null, coverage: false, status: 'not_trading' };
const product = { id: 3, name: 'BABY BANGLE', main_category: 'gold-plain', is_active: true, norm_type: 'product', stock_turn_divisor: 5, slab_count: 2, norm_total: 20, actual_total: 17 };
const metric = { pcs: 7, netWeight: 28, carat: 0 };
const grid = { product, snapshotDate: '2026-09-11', branches: [branch, missing], coverage: { 25: true, 26: false },
    slabs: [{ id: 11, product_id: 3, min_weight: 0, max_weight: 5, avg_weight: 4 }, { id: 12, product_id: 3, min_weight: 5, max_weight: 10, avg_weight: 8 }],
    values: { 11: { 25: 12, 26: 8 }, 12: { 25: 8, 26: 4 } }, actuals: { 11: { 25: 7 }, 12: { 25: 10 } },
    actualMetrics: { 11: { 25: metric }, 12: { 25: { pcs: 10, netWeight: 80, carat: 0 } } },
    avgWeight: { 11: { 25: { value: 4 } }, 12: { 25: { value: 8 } } },
    sales3m: { 11: { 25: { qty: 50, netWeight: 200 } } }, meta: { unit: 'g', salesRange: { from: '2025-04-01', to: '2026-03-31' } },
};
const bucket = { normal: { value: 700000, pct: 70 }, monitor: { value: 100000, pct: 10 }, push: { value: 100000, pct: 10 }, clearance: { value: 50000, pct: 5 }, dead: { value: 50000, pct: 5 } };
const stockRow = { ...branch, pieces: 100, value: 1000000, avgAge: 80, avgAgeHo: 100,
    gold: { weight: 600, dead: 40, pct: 6.7 }, diamond: { weight: 10, dead: 1, pct: 10 }, pjws: { weight: 200, dead: 10, pct: 5 } };
const pagination = { page: 1, pages: 1, total: 2, perPage: 15 };
const overview = { totals: { pieces: 100, value: 1000000, branches: 2, vendors: 2, categories: 3, avgAge: 80 }, alerts: [],
    categories: [{ key: 'gold-plain', label: 'Gold Plain', pieces: 100, value: 1000000, weight: 600, unit: 'g', deadPct: 5, deadValue: 50000, avgAge: 80, buckets: bucket }] };
const catalogItem = { id: 501, vendor_id: 9, vendor_name: 'Preview Vendor', name: product.name, master_category: 'gold-plain', status: 'approved', stock_pcs: 20, net_weight: 4, gross_weight: 4.2, diamond_carat: null, vendor_tag_id: 'PREVIEW-501', active_order_count: 0 };
const orderCounts = { pending_approval: { orders: 1, pcs: 3 }, sent_to_vendor: { orders: 2, pcs: 5 }, confirmed_by_vendor: { orders: 1, pcs: 2 }, completed_unverified: { orders: 1, pcs: 1 } };

(async () => {
    await fs.mkdir(output, { recursive: true });
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    const context = await browser.newContext({ viewport: { width: 360, height: 900 }, reducedMotion: 'reduce' });
    await context.addInitScript((u) => { localStorage.setItem('sunaar.token', 'synthetic-stock-test'); localStorage.setItem('sunaar.user', JSON.stringify(u)); }, user);
    const page = await context.newPage();
    const errors = [], evidence = [], requests = [];
    let overviewMode = 'normal', capacityMode = 'normal', movementMode = 'partial';
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/api/**', async (route) => {
        const url = new URL(route.request().url());
        if (!url.pathname.startsWith('/api/')) return route.continue();
        requests.push({ path: url.pathname, search: url.search, method: route.request().method() });
        let data = { data: [], rows: [], items: [], counts: {}, count: 0, total: 0 };
        if (url.pathname === '/api/auth/me') data = { user };
        if (url.pathname === '/api/stock/overview-insights') {
            if (overviewMode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic unavailable' } });
            if (overviewMode === 'slow') await new Promise((resolve) => setTimeout(resolve, 800));
            data = overviewMode === 'empty' ? { ...overview, categories: [], totals: { pieces: 0 } } : overview;
            if (overviewMode === 'missing') data = { ...overview, totals: { pieces: null, value: null, branches: 2, vendors: null, categories: null, avgAge: null },
                categories: [{ key: 'gold-plain', label: 'Gold Plain', pieces: null, value: null, weight: null, unit: 'g', deadPct: null, avgAge: null,
                    buckets: Object.fromEntries(Object.keys(bucket).map((key) => [key, { value: null, pct: null }])) }] };
        }
        if (url.pathname === '/api/stock/summary') data = { date: '2026-09-11', byBranch: [
            { ...branch, branch_code: 'CHK' }, { ...missing, branch_code: 'NEW' }], recentDays: [{ snapshot_date: '2026-09-11', count: 100 }] };
        if (url.pathname === '/api/stock/overview/branches') data = { ...pagination, rows: url.searchParams.get('q') === 'missing-name' ? [] : [stockRow, missing] };
        if (url.pathname === '/api/stock/overview/vendors') data = { ...pagination, rows: [{ ...stockRow, code: undefined, name: 'Preview Vendor' }] };
        if (url.pathname === '/api/stock/operations-summary') {
            const branchTotals = { open_pcs: 120, new_arrival_pcs: 4, customer_return_pcs: 1, transfer_in_pcs: 5, sale_pcs: 20, transfer_out_pcs: 8, unknown_out_pcs: 2, close_pcs: 100, same_day_churn_pcs: 3, orphan_sale_pcs: 0, unmatched_return_pcs: 2, recon_pcs_delta: 0 };
            const complete = movementMode === 'complete';
            const covered = movementMode !== 'missing';
            const totals = covered ? { ...branchTotals } : null;
            data = { ledgerDate: '2026-09-10', snapshotDate: '2026-09-11', totals, branches: [{ ...branch, coverage: covered, status: covered ? 'covered' : 'missing', totals: covered ? branchTotals : null, reconciliation: covered ? 'OK' : null }, { ...missing, totals: null }], reconciliation: covered ? 'OK' : null, coverage: { coveredShowrooms: covered ? 1 : 0, eligibleShowrooms: complete ? 1 : 2, complete, missingShowrooms: complete ? [] : [{ code: 'GAP' }] } };
        }
        if (url.pathname === '/api/vendors/orders/current-commitments') data = { asOf: '2026-09-11T08:00:00.000Z', period: 'current', counts: orderCounts, branches: [{ ...branch, counts: orderCounts }], totalOrders: 5, totalPcs: 11 };
        if (url.pathname === '/api/org/norms/products') data = { products: [product] };
        if (/\/api\/org\/norms\/products\/3\/grid$/.test(url.pathname)) data = grid;
        if (/\/api\/org\/norms\/products\/3\/mfg-types$/.test(url.pathname)) data = { ...grid, mfgTypes: [], mfgSlabs: [] };
        if (url.pathname.startsWith('/api/org/cat-norms/')) data = { products: [product], branches: [branch, missing], coverage: grid.coverage, snapshotDate: grid.snapshotDate, actuals: { 3: { 25: 108 } }, actualPcs: { 3: { 25: 17 } }, autoNorms: { 3: { 25: 112 } }, norms: {}, sales: {}, meta: grid.meta };
        if (url.pathname === '/api/vendors/lookup') data = { data: [{ id: 9, vendor_name: 'Preview Vendor', main_categories: ['gold-plain'], is_active: true }] };
        if (url.pathname === '/api/vendors/products') data = { data: [catalogItem], pagination: { ...pagination, total: 1 } };
        if (url.pathname === '/api/vendors/products/501') data = { data: { ...catalogItem, photos: [] } };
        if (url.pathname === '/api/org/branches/lookup') data = { branches: [branch, missing], data: [branch, missing] };
        if (url.pathname === '/api/vendors/orders/capacity') data = { data: { covered: true, allowed: capacityMode !== 'blocked', snapshotDate: '2026-09-11', branchId: 25, items: [{ product_id: 501, requestedQuantity: 1, maxQuantity: capacityMode === 'blocked' ? 0 : 3, normPcs: 12, actualPcs: 7, committedPcs: 2, availablePcs: 3, reason: capacityMode === 'blocked' ? 'Norm capacity exhausted' : null }] } };
        await route.fulfill({ status: 200, json: data });
    });
    const geometry = async (name, width) => {
        await page.evaluate(() => document.fonts.ready);
        const measured = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth, font: getComputedStyle(document.body).fontFamily,
            shortButtons: [...document.querySelectorAll('.page .app-button')].filter((e) => e.getClientRects().length && e.getBoundingClientRect().height < 43.5).map((e) => ({ text: e.textContent, height: e.getBoundingClientRect().height })) }));
        assert.ok(measured.scrollWidth <= width + 1, `${name} overflow at ${width}: ${measured.scrollWidth}`);
        assert.match(measured.font, /Oswald/);
        if (width < 768) assert.deepEqual(measured.shortButtons, [], `${name}: mobile targets`);
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: path.join(output, `${name}-${width}.png`), fullPage: true });
        evidence.push({ name, ...measured });
    };
    try {
        for (const width of [360, 390, 430, 768, 1024, 1280, 1440]) {
            await page.setViewportSize({ width, height: 900 });
            await page.goto(`${base}/stock/dashboard?date=2026-09-11`);
            await page.getByRole('button', { name: 'Download summary', exact: true }).waitFor();
            await page.getByText('Same-day arrivals sold:', { exact: false }).waitFor();
            await page.getByText('11 pcs in 5 open or unverified orders', { exact: true }).waitFor();
            assert.equal(await page.getByRole('link', { name: 'Review Gold Plain stock', exact: true }).filter({ visible: true }).getAttribute('href'),
                '/stock/gold-plain?date=2026-09-11', `Gold API category maps to Gold stock at ${width}px`);
            assert.equal(await page.getByRole('link', { name: 'Review stock age', exact: true }).getAttribute('href'),
                '/stock/gold-plain?date=2026-09-11', `Age action preserves Gold category and date at ${width}px`);
            await page.getByRole('button', { name: 'View showroom movements', exact: true }).click();
            await page.locator('.stock-movement-table').getByText('Returns added to stock', { exact: true }).filter({ visible: true }).first().waitFor();
            assert.equal(await page.locator('.stock-movement-table').getByText('Unmatched returns', { exact: true }).count(), 0, 'Return review is outside physical movement rows');
            assert.match(await page.getByText('Unmatched returns:', { exact: false }).innerText(), /2 pcs/, 'Partial house return count includes covered branches');
            await page.locator('#stock-movement-showrooms').getByText('Unmatched Returns', { exact: true }).filter({ visible: true }).first().waitFor();
            const missingCards = page.locator('#stock-movement-showrooms .mobile-data-card').filter({ hasText: 'NEW' }).filter({ visible: true });
            if (await missingCards.count()) assert.match(await missingCards.locator('.mobile-data-card__row').filter({ hasText: 'Unmatched Returns' }).innerText(), /No data/);
            else {
                const cells = await page.locator('#stock-movement-showrooms tr').filter({ hasText: 'NEW' }).locator('td').allTextContents();
                assert.equal(cells.at(-2), 'No data', 'Missing showroom returns are not zero');
            }
            await geometry('overview', width);
            await page.goto(`${base}/stock/norms/gold-plain?product=3&date=2026-09-11`);
            if (width < 768) await page.locator('.norms-mobile-view .mobile-branch-toggle').first().click();
            await page.locator('.norm-procurement-link').filter({ visible: true }).first().waitFor();
            await geometry('product-norms', width);
            await page.goto(`${base}/stock/cat-norms/gold-plain?date=2026-09-11`);
            if (width < 768) await page.locator('.mobile-branch-group-head').first().click();
            await page.locator('.norm-procurement-link').filter({ visible: true }).first().waitFor();
            await geometry('category-norms', width);
        }
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(`${base}/stock/norms/gold-plain?product=3&date=2026-09-11`);
        const link = page.locator('.norm-procurement-link').filter({ visible: true }).first();
        const href = await link.getAttribute('href');
        assert.match(href, /product_name=BABY\+BANGLE/);
        await link.click();
        await page.getByRole('region', { name: 'Norm procurement context' }).waitFor();
        await page.getByRole('button', { name: 'Add to cart', exact: true }).first().click();
        await page.getByRole('button', { name: /Review cart/ }).click();
        await page.locator('.norm-cart-allowance').first().waitFor();
        await geometry('catalogue-cart', 1440);
        assert.ok(requests.some((r) => r.path === '/api/vendors/products' && r.search.includes('product_name=BABY')));
        overviewMode = 'error';
        await page.goto(`${base}/stock/dashboard`);
        await page.getByRole('button', { name: 'Retry overview', exact: true }).waitFor({ timeout: 20000 });
        await page.getByText('Same-day arrivals sold:', { exact: false }).waitFor();
        overviewMode = 'normal';
        await page.getByRole('button', { name: 'Retry overview', exact: true }).click();
        await page.getByText('Total Pieces', { exact: true }).waitFor();
        await page.getByRole('textbox', { name: 'Search showroom', exact: true }).fill('missing-name');
        await page.getByText('No showrooms match', { exact: true }).filter({ visible: true }).first().waitFor();
        overviewMode = 'empty';
        await page.goto(`${base}/stock/dashboard`);
        await page.getByText('No stock in this snapshot', { exact: true }).waitFor();
        await page.getByText('Same-day arrivals sold:', { exact: false }).waitFor();
        await geometry('overview-empty', 1440);
        overviewMode = 'missing';
        await page.goto(`${base}/stock/dashboard`);
        await page.getByText('Stock snapshot is unavailable', { exact: true }).waitFor();
        assert.equal(await page.locator('#stx-cats').getByText('0% dead', { exact: true }).count(), 0);
        await geometry('overview-missing-snapshot', 1440);
        overviewMode = 'slow';
        await page.goto(`${base}/stock/dashboard`);
        await page.getByText('Total Pieces', { exact: true }).waitFor();
        await geometry('overview-after-slow', 1440);
        movementMode = 'missing';
        await page.goto(`${base}/stock/dashboard?date=2026-09-11`);
        await page.locator('#stock-movement-summary').getByText('Movement report is not ready', { exact: true }).filter({ visible: true }).first().waitFor();
        assert.equal(await page.getByText('Unmatched returns:', { exact: false }).count(), 0, 'Unavailable report does not manufacture a return count');
        await geometry('movements-missing', 1440);
        movementMode = 'complete';
        await page.goto(`${base}/stock/dashboard?date=2026-09-11`);
        await page.getByText('Unmatched returns:', { exact: false }).waitFor();
        assert.match(await page.getByText('Unmatched returns:', { exact: false }).innerText(), /2 pcs/, 'Covered house return review count');
        const downloaded = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Download summary', exact: true }).click();
        const csv = await downloaded;
        const csvPath = path.join(output, csv.suggestedFilename());
        await csv.saveAs(csvPath);
        assert.match(await fs.readFile(csvPath, 'utf8'), /NEW,Coverage,,Not trading yet,Incomplete/);
        const exported = await fs.readFile(csvPath, 'utf8');
        assert.match(exported, /,Returns added to stock,1,Returned pieces matched to a stock addition/);
        assert.match(exported, /,CHK,Unmatched returns,2,Returned tags not matched to a stock addition; review return and stock entries\./);
        assert.match(exported, /,NEW,Unmatched returns,,Returned tags not matched to a stock addition; review return and stock entries\./);
        assert.deepEqual(errors, [], 'No runtime page exceptions');
        await fs.writeFile(path.join(output, 'browser-report.json'), JSON.stringify({ passed: true, evidence, requests, errors }, null, 2));
        console.log(JSON.stringify({ passed: true, checks: evidence.length, output }));
    } catch (error) {
        await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: true });
        await fs.writeFile(path.join(output, 'failure.json'), JSON.stringify({ error: error.stack, errors, evidence, requests }, null, 2));
        throw error;
    } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
