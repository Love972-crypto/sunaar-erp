/* Synthetic stock category state/responsive checks. Every API call is intercepted. */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || '../../tools/training-video/node_modules/playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const base = process.env.STOCK_BROWSER_URL || 'http://127.0.0.1:5173';
const output = path.join(os.tmpdir(), 'sunaar-stock-category-check');
const widths = [360, 390, 430, 768, 1024, 1280, 1440];
const user = { id: 999991, role: 'super_admin', account_type: 'admin', name: 'Category Preview', branch_ids: [25] };
const metric = { value: 1000000, pieces: 100, weight: 600, avgAge: 80, avgAgeHo: 100, pct: 100,
    deadPct: 5, deadValue: 50000, freshPct: 70, freshValue: 700000, agingPct: 25, agingValue: 250000 };
const bucket = Object.fromEntries(['normal', 'monitor', 'push', 'clearance', 'dead'].map((key) => [key, { pieces: 20, weight: 120, value: 200000, pct: 20 }]));
const nullMetrics = Object.fromEntries(Object.keys(metric).map((key) => [key, null]));
const showrooms = [
    { ...metric, branchId: 25, code: 'CHK', name: 'Preview Showroom', coverage: true, coverage_state: 'covered' },
    { ...nullMetrics, branchId: 26, code: 'GAP', name: 'Missing Snapshot', coverage: false, coverage_state: 'missing' },
    { ...nullMetrics, branchId: 27, code: 'NEW', name: 'Registered Showroom', coverage: false, coverage_state: 'not_trading' },
    { ...nullMetrics, branchId: 28, code: 'FUT', name: 'Opening Later', coverage: false, coverage_state: 'pre_opening' },
    { ...Object.fromEntries(Object.keys(metric).map((key) => [key, 0])), branchId: 29, code: 'ZERO', name: 'Measured Empty', coverage: true, coverage_state: 'covered' },
];
const pagination = (rows) => ({ page: 1, pages: rows.length ? 1 : 0, total: rows.length, perPage: 15, rows });

(async () => {
    await fs.mkdir(output, { recursive: true });
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    const context = await browser.newContext({ viewport: { width: 360, height: 900 }, reducedMotion: 'reduce', acceptDownloads: true });
    await context.addInitScript((u) => { localStorage.setItem('sunaar.token', 'synthetic-category-test'); localStorage.setItem('sunaar.user', JSON.stringify(u)); }, user);
    const page = await context.newPage();
    const errors = [], requests = [], evidence = [];
    let mode = 'normal', failProducts = false, releaseInsights;
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/api/**', async (route) => {
        const url = new URL(route.request().url());
        if (!url.pathname.startsWith('/api/')) return route.continue();
        requests.push({ pathname: url.pathname, search: url.search, method: route.request().method() });
        let data = { data: [], rows: [], items: [], counts: {}, count: 0, total: 0 };
        if (url.pathname === '/api/auth/me') data = { user };
        if (url.pathname === '/api/stock/insights/gold-plain') {
            if (mode === 'slow') await new Promise((resolve) => { releaseInsights = resolve; });
            if (mode === 'error' || mode === 'insight-error') return route.fulfill({ status: 503, json: { message: 'Synthetic insights unavailable' } });
            const emptyValue = mode === 'missing' ? null : 0;
            data = { unit: 'g', totals: ['empty', 'missing'].includes(mode)
                ? { pieces: emptyValue, value: emptyValue, weight: emptyValue, avgAge: emptyValue, avgTransit: emptyValue, branches: 5, vendors: emptyValue }
                : { ...metric, branches: 5, vendors: 1 },
                age: ['empty', 'missing'].includes(mode) ? Object.fromEntries(Object.keys(bucket).map((key) => [key, { pieces: emptyValue, value: emptyValue, weight: emptyValue, pct: emptyValue }])) : bucket,
                coverage: { eligibleShowrooms: 3, coveredShowrooms: mode === 'missing' ? 0 : 2, complete: false }, alerts: [] };
        }
        if (/^\/api\/stock\/(karats|products|vendors|showrooms|dead-stock)\/gold-plain$/.test(url.pathname)) {
            if (mode === 'error' || (failProducts && url.pathname.includes('/products/'))) return route.fulfill({ status: 503, json: { message: 'Synthetic section unavailable' } });
            let rows = [];
            if (!['empty', 'missing'].includes(mode)) {
                if (url.pathname.includes('/karats/')) rows = [{ ...metric, karat: '22 KT' }];
                if (url.pathname.includes('/products/')) rows = [{ ...metric, product: 'BABY BANGLE' }];
                if (url.pathname.includes('/vendors/')) rows = [{ ...metric, name: 'Preview Vendor' }];
                if (url.pathname.includes('/showrooms/')) rows = showrooms;
                if (url.pathname.includes('/dead-stock/')) rows = [{ ...metric, tagId: 'PREVIEW-OLD', branch: 'CHK', vendor: 'Preview Vendor', product: 'BABY BANGLE', ageDays: 450, ageHoDays: 470 }];
            }
            data = pagination(rows);
        }
        if (/^\/api\/stock\/norm-(shortages|overages)\//.test(url.pathname)) data = { ...pagination([]), unit: 'g', coverage: { eligibleShowrooms: 1, coveredShowrooms: 1 } };
        if (url.pathname === '/api/stock/by-category/gold-plain') data = { ...pagination(mode === 'empty' ? [] : [{ _tag_id: 'PREVIEW-TAG', _branch_code: 'CHK', product: 'BABY BANGLE', net_weight: 4 }]), columns: ['product', 'net_weight'], branches: 1 };
        return route.fulfill({ status: 200, json: data });
    });
    const geometry = async (state, width) => {
        await page.evaluate(() => document.fonts.ready);
        const measured = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth,
            font: getComputedStyle(document.body).fontFamily,
            shortTargets: [...document.querySelectorAll('.stock-category-page .app-button, .stock-category-page [role="combobox"]')]
                .filter((e) => e.getClientRects().length && e.getBoundingClientRect().height < 43.5)
                .map((e) => ({ text: e.getAttribute('aria-label') || e.textContent, height: e.getBoundingClientRect().height })) }));
        assert.ok(measured.scrollWidth <= width + 1, `${state} overflow at ${width}: ${measured.scrollWidth}`);
        assert.match(measured.font, /Oswald/);
        if (width < 768) assert.deepEqual(measured.shortTargets, [], `${state}: mobile targets`);
        if (width < 768) await page.getByRole('button', { name: 'Product filters', exact: true }).click();
        const sort = page.getByRole('combobox', { name: 'Sort records', exact: true }).filter({ visible: true }).first();
        await sort.focus();
        await page.keyboard.press('Tab');
        await page.keyboard.press('Shift+Tab');
        const focus = await sort.evaluate((e) => ({ focused: document.activeElement === e, outline: getComputedStyle(e).outlineStyle, shadow: getComputedStyle(e).boxShadow }));
        assert.equal(focus.focused, true);
        assert.ok(focus.outline !== 'none' || focus.shadow !== 'none', 'Visible keyboard focus');
        if (width < 768) {
            const dialog = page.getByRole('dialog', { name: 'Product filters', exact: true });
            assert.ok(await dialog.isVisible());
            const drawer = await dialog.evaluate((e) => ({ width: e.clientWidth, scrollWidth: e.scrollWidth }));
            assert.ok(drawer.scrollWidth <= drawer.width + 1, 'Filter drawer has no overflow');
            await page.keyboard.press('Escape');
        }
        await page.evaluate(() => window.scrollTo(0, 0));
        if ([360, 1440].includes(width)) {
            await page.screenshot({ path: path.join(output, `${state}-${width}.png`), fullPage: true });
            if (state === 'normal') await page.getByRole('region', { name: 'Showroom Scorecard', exact: true }).screenshot({ path: path.join(output, `scorecard-${width}.png`) });
        }
        evidence.push({ state, ...measured, focus });
    };
    try {
        for (const state of ['normal', 'error', 'empty']) {
            mode = state;
            for (const width of widths) {
                await page.setViewportSize({ width, height: 900 });
                await page.goto(`${base}/stock/gold-plain?date=2026-09-10`);
                const products = page.locator('#stx-products');
                if (state === 'normal') {
                    await products.getByText('BABY BANGLE', { exact: true }).waitFor();
                    const scorecard = page.locator('#stx-showrooms');
                    await scorecard.getByText('Not trading yet', { exact: true }).waitFor();
                    assert.match(await scorecard.getByRole('row').filter({ hasText: 'GAP' }).innerText(), /No data/);
                    assert.doesNotMatch(await scorecard.getByRole('row').filter({ hasText: 'GAP' }).innerText(), /₹0|0% dead/);
                    assert.match(await scorecard.getByRole('row').filter({ hasText: 'ZERO' }).innerText(), /₹0/);
                    await scorecard.getByText('Before opening', { exact: true }).waitFor();
                } else if (state === 'error') {
                    await page.getByText('Could not load Gold Plain dashboard', { exact: true }).waitFor({ timeout: 20000 });
                    await products.getByText('Request failed with status code 503', { exact: false }).waitFor({ timeout: 20000 });
                } else await products.getByText('No product data', { exact: false }).waitFor();
                await geometry(state, width);
            }
        }
        /* Showroom Scorecard CSV. This export is the only place category
           showroom stock leaves the app, and a showroom the snapshot never
           delivered must NEVER leave as 0 — in Excel that is
           indistinguishable from a showroom genuinely holding nothing, and
           the owner reads it as "N18 holds no gold". */
        mode = 'normal';
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(`${base}/stock/gold-plain?date=2026-09-10`);
        await page.getByRole('region', { name: 'Showroom Scorecard', exact: true }).waitFor();
        const scorecardCsv = await (async () => {
            const region = page.getByRole('region', { name: 'Showroom Scorecard', exact: true });
            const [download] = await Promise.all([
                page.waitForEvent('download'),
                region.getByRole('button', { name: /download|export|csv/i }).first().click(),
            ]);
            const file = await download.path();
            return await fs.readFile(file, 'utf8');
        })();
        const csvLines = scorecardCsv.split('\n').map((line) => line.replace(/\s+$/, ''));
        const csvRow = (code) => csvLines.find((line) => line.startsWith(code + ','));
        assert.match(csvLines[0], /Snapshot coverage/, 'CSV must carry an explicit coverage column');
        for (const [code, label] of [['GAP', 'No data'], ['NEW', 'Not trading yet'], ['FUT', 'Before opening']]) {
            const line = csvRow(code);
            assert.ok(line, `${code} must be retained in the CSV, never dropped`);
            assert.match(line, new RegExp(label), `${code} must export as "${label}"`);
            assert.doesNotMatch(line.replace(/^[^,]*,[^,]*,/, ''), /(^|,)0(\.0+)?(,|$)/, `${code} must not export any metric as a zero`);
        }
        const zeroLine = csvRow('ZERO');
        assert.ok(zeroLine && /(^|,)0(\.0+)?(,|$)/.test(zeroLine), 'a genuinely empty covered showroom must still export real zeros');
        assert.match(zeroLine, /Covered/);

        mode = 'missing';
        await page.goto(`${base}/stock/gold-plain?date=2026-09-10`);
        await page.getByRole('table', { name: 'Age buckets', exact: true }).waitFor();
        assert.doesNotMatch(await page.locator('.sov-kpis').innerText(), /₹0|0 g|0%/);
        assert.match(await page.locator('.sov-kpis').innerText(), /No data/);
        assert.doesNotMatch(await page.locator('#stx-age').innerText(), /₹0|100%/);
        await geometry('missing', 1440);
        mode = 'slow';
        await page.locator('input[type="date"][aria-label="Snapshot date"]').fill('2026-09-09');
        try {
            await page.locator('#stx-products').getByText('BABY BANGLE', { exact: true }).waitFor();
            assert.equal(await page.getByRole('table', { name: 'Age buckets', exact: true }).count(), 0, 'Date changes render independent products while insights load');
        } finally { releaseInsights?.(); }
        await page.getByRole('table', { name: 'Age buckets', exact: true }).waitFor();
        mode = 'insight-error';
        await page.goto(`${base}/stock/gold-plain?date=2026-09-10`);
        await page.getByText('Could not load Gold Plain dashboard', { exact: true }).waitFor({ timeout: 20000 });
        await page.locator('#stx-products').getByText('BABY BANGLE', { exact: true }).waitFor();
        mode = 'normal';
        await page.getByRole('button', { name: 'Retry', exact: true }).click();
        await page.getByRole('table', { name: 'Age buckets', exact: true }).waitFor();
        failProducts = true;
        await page.getByRole('region', { name: 'Product Analysis', exact: true }).getByRole('button', { name: 'Reload', exact: true }).click();
        await page.locator('#stx-products').getByText('Refresh failed. Showing the last loaded products.', { exact: false }).waitFor({ timeout: 20000 });
        await page.locator('#stx-products').getByText('BABY BANGLE', { exact: true }).waitFor();
        assert.deepEqual(errors, []);
        assert.ok(requests.filter((r) => /^\/api\/stock\//.test(r.pathname)).every((r) => /date=2026-09-(09|10)/.test(r.search)), 'Snapshot date forwarded');
        assert.ok(requests.every((r) => r.method === 'GET'), 'No mutation requests');
        await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({ passed: true, evidence, requests, errors }, null, 2));
        console.log(JSON.stringify({ passed: true, output, checks: evidence.length }));
    } catch (error) {
        await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: true });
        await fs.writeFile(path.join(output, 'failure.json'), JSON.stringify({ error: error.stack, errors, requests, evidence }, null, 2));
        throw error;
    } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
