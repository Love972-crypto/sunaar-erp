import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { PHONE_WIDTHS } from './helpers/mobile-probe.mjs';
import { assertPhoneTouch } from './helpers/phone-touch.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
const captureOnly = process.env.SUNAAR_CATEGORY_NORM_CAPTURE_ONLY === '1';
const alignmentOnly = process.env.SUNAAR_NORM_ICON_ALIGNMENT_ONLY === '1';
const principal = { id: 999944, account_type: 'admin', role: 'super_admin', branch_ids: [4, 5, 6], full_name: 'Category Norm QA' };
/* sells: the grid decoder requires a strict boolean per branch (24-Sep-2026, the
   warehouse flag); these three are selling showrooms, so none is excluded. */
const branches = [{ id: 4, code: 'QA', name: 'Trading Showroom', active_since: '2020-01-01', sells: true },
    { id: 5, code: 'QB', name: 'Missing Source Showroom', active_since: '2020-01-01', sells: true },
    { id: 6, code: 'QC', name: 'Registered Showroom', active_since: null, sells: true }];
let hidden = false, mode = 'success', readMode = 'success', releaseSave, releaseRead, currentUser = principal;
const writes = [], reads = [];
const fixture = (main, date, type) => {
    const diamond = main === 'diamond-jewellery';
    const products = [{ id: 1, name: 'Fixture Ring', configured: true, is_hidden: hidden, stock_turn_divisor: 2 },
        { id: 2, name: 'Explicit Zero', configured: true, is_hidden: false, stock_turn_divisor: null },
        { id: 'unconfigured:product:CHAIN', name: 'Source Chain', configured: false, is_hidden: false, stock_turn_divisor: null }];
    const actuals = {}, actualStates = {}, autoNorms = {}, autoNormSlabs = {}, sales = {};
    for (const p of products) {
        actuals[p.id] = { 4: p.id === 1 ? '70.1234567890123' : '0', 5: null, 6: null };
        autoNorms[p.id] = { 4: p.id === 1 ? '100' : p.configured ? '0' : null, 5: p.configured ? '40' : null, 6: p.configured ? '80' : null };
        /* The decoder requires the slab count for every cell and checks it agrees with the
           norm (none counted exactly when the norm is null). Every norm here is complete. */
        autoNormSlabs[p.id] = Object.fromEntries(Object.entries(autoNorms[p.id]).map(([b, v]) => [b, v === null ? null : { counted: 1, total: 1 }]));
        actualStates[p.id] = { 4: { state: diamond ? 'source_field_missing' : 'complete', complete: !diamond, observedRecords: 2 },
            5: { state: 'missing', complete: false, observedRecords: null }, 6: { state: 'not_trading', complete: false, observedRecords: null } };
        if (diamond) actuals[p.id][4] = null;
        sales[p.id] = { 4: p.id === 1 ? { qty: '-3', netWeight: '-6.1234567890123', carat: '-0.5', completeness: 'unverified' } : null, 5: null, 6: null };
    }
    return { products, branches, actuals, actualStates, autoNorms, autoNormSlabs, sales, sourceVersion: `fixture-${main}-${date}-${type}`,
        coverage: { expectedBranches: 2, totalBranches: 3, completeBranches: 1, coveredBranches: 1,
            branches: branches.map((b, i) => ({ branchId: b.id, state: ['complete', 'missing', 'not_trading'][i] })) },
        meta: { main_category: main, snapshotDate: date, norm_type: type, unit: diamond ? 'ct' : 'g',
            configuration: { available: true, canHide: true, unconfiguredRows: 1 }, salesRange: { from: '2025-04-01', to: '2026-03-31' },
            salesFyLabel: 'FY 25-26', salesSource: { state: 'observed', completeness: 'unverified' }, warnings: diamond ? ['The source carat field is unavailable. No other measurement is substituted.'] : [] } };
};
const report = { fixtureOnly: true, widths: [], checks: [], errors: [], phoneLayout: [] };
await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let context, page;
try {
    for (const width of alignmentOnly ? [360, 390, 430, 1024, 1440] : captureOnly ? [360, 1440] : [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        hidden = false; mode = 'success'; readMode = 'success'; currentUser = principal;
        context = await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion: 'reduce' });
        await context.addInitScript(user => { localStorage.setItem('sunaar.token', 'isolated-category-norm'); localStorage.setItem('sunaar.user', JSON.stringify(user)); }, principal);
        await context.route('**/*', async route => {
            const req = route.request(), url = new URL(req.url());
            if (!url.pathname.startsWith('/api/')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
            /* The shell's stream-ticket POST (and its stream) is the only extra non-GET allowed; any other write still fails below. */
            const live = answerLiveEvents(route); if (live) return live;
            if (req.method() !== 'GET') {
                assert.equal(url.pathname, '/api/org/norms/products/1', 'only configured product visibility may mutate');
                const payload = req.postDataJSON(); writes.push({ id: 1, ...payload }); assert.equal(payload.reason, 'W1-04 visibility reason', 'visibility change carries the drawer reason');
                if (mode === 'malformed') return route.fulfill({ json: { ok: true } });
                const send = async () => { hidden = payload.is_hidden; await route.fulfill({ json: { id: 1, main_category: 'gold-plain', is_hidden: hidden } }); };
                if (mode === 'hold') return new Promise(resolve => { releaseSave = async () => { await send(); resolve(); }; });
                return send();
            }
            if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user: currentUser } });
            if (url.pathname.startsWith('/api/org/cat-norms/')) {
                const main = url.pathname.split('/').at(-1), date = url.searchParams.get('date'), type = url.searchParams.get('norm_type');
                reads.push({ main, date, type });
                if (readMode === 'failure') return route.fulfill({ status: 503, json: { message: 'Fixture source temporarily unavailable.' } });
                if (readMode === 'malformed') return route.fulfill({ json: { products: [] } });
                const data = fixture(main, date, type);
                if (readMode === 'empty') data.products = [];
                if (readMode === 'scope_empty') { data.products = []; data.branches = []; data.coverage.branches = []; }
                if (readMode === 'hold') return new Promise(resolve => { releaseRead = async () => { await route.fulfill({ json: data }); resolve(); }; });
                return route.fulfill({ json: data });
            }
            return route.fulfill({ json: { rows: [], data: [], branches, products: [], resources: [], pagination: { page: 1, pages: 1, total: 0, perPage: 15 } } });
        });
        page = await context.newPage(); page.setDefaultTimeout(30000);
        page.on('pageerror', error => report.errors.push(error.message));
        const navigate = async pathname => page.evaluate(value => { history.pushState(null, '', value); dispatchEvent(new PopStateEvent('popstate')); }, pathname);
        await page.goto(base + '/stock/cat-norms/gold-plain', { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.locator('.stock-category-norms .norms-grid-wrap').waitFor();
        const expand = async code => {
            const button = page.locator('.stock-category-norms .mobile-branch-toggle:visible').filter({ hasText: code });
            if (await button.count() && await button.getAttribute('aria-expanded') !== 'true') await button.click();
        };
        await expand('QA -');
        const scope = page.locator('.stock-category-norms');
        assert.match(await scope.innerText(), /full-year completeness is unverified/);
        // STOCK-27: category targets never cap ordering, and the page says so at every width.
        assert.match(await scope.innerText(), /These targets are for monitoring; ordering limits use Product PCS norms\./);
        const exact = scope.locator('[title="70.1234567890123 g"]:visible');
        if (width <= 767) {
            const card = scope.locator('.mobile-norm-card:visible').filter({ hasText: 'Fixture Ring' });
            assert.match(await card.innerText(), /70\.123/); assert.match(await card.innerText(), /-29\.877/);
            const zero = scope.locator('.mobile-norm-card:visible').filter({ hasText: 'Explicit Zero' });
            assert.match(await zero.innerText(), /0\.000/);
            const unconfigured = scope.locator('.mobile-norm-card:visible').filter({ hasText: 'Source Chain' });
            assert.equal(await unconfigured.getByRole('button', { name: 'Hide Source Chain' }).count(), 0);
            await expand('QB -');
            const missing = scope.locator('.mobile-branch-group:visible').filter({ hasText: 'QB -' });
            assert.match(await missing.innerText(), /No data/);
            assert.equal(await missing.locator('.mobile-norm-act-btn:enabled').count(), 0);
        } else {
            const row = scope.locator('table.norms-grid:visible tbody tr').filter({ has: page.locator('.ng-slab-range', { hasText: 'Fixture Ring' }) });
            assert.match(await row.innerText(), /70\.123/); assert.match(await row.innerText(), /-29\.877/);
            assert.match(await row.innerText(), /-3 pcs/); assert.match(await row.innerText(), /Not yet trading/);
            assert.equal(await scope.getByRole('button', { name: 'Hide Source Chain' }).count(), 0);
            /* Owner decision 5-Oct-2026 (batch 26): a total counts only the cells that show a difference, so
               DIFFERENCE = ACTUAL − AUTO NORM. Here that is Ring and Explicit Zero at QA: 100 and 70.123, not the
               340 g of every norm shown (QB has no stock reading, QC is not trading, Source Chain has no norm). */
            const grand = (await scope.locator('table.norms-grid:visible td.ng-grand').innerText()).replace(/\s+/g, ' ');
            assert.match(grand, /AUTO NORM 100\.000 g ACTUAL WEIGHT 70\.123 g DIFFERENCE -29\.877 g/, grand);
            const missingTotal = (await scope.locator('table.norms-grid:visible tr.ng-totals-row td.ng-total').nth(1).innerText()).replace(/\s+/g, ' ');
            assert.match(missingTotal, /AUTO NORM 80\.000 g ACTUAL WEIGHT Not available DIFFERENCE Not available/, 'QB compares nothing: its own sums and no difference');
        }
        assert.ok(await scope.locator('[title*="70.1234567890123"]').count() > 0, 'exact source tooltip');
        assert.ok(await scope.locator('[title*="-6.1234567890123"]').count() > 0, 'signed exact FY source tooltip');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `no outer overflow ${width}`);
        /* Phone layout (owner request 24-Sep-2026): the matrix with two showrooms
           open, on a touch screen, holds the owner's alignment rules. */
        if (!alignmentOnly && !captureOnly && PHONE_WIDTHS.includes(width)) {
            await assertPhoneTouch(page, `/stock/cat-norms/gold-plain ${width}`, { results: report.phoneLayout });
        }
        if (alignmentOnly) {
            const geometry = await scope.locator('.norm-icon-action:visible').evaluateAll(elements => elements.map(el => {
                const button = el.getBoundingClientRect(), icon = el.querySelector('svg').getBoundingClientRect();
                return { width: button.width, height: button.height, centered: Math.abs(button.x + button.width / 2 - icon.x - icon.width / 2) < 1
                    && Math.abs(button.y + button.height / 2 - icon.y - icon.height / 2) < 1 };
            }));
            assert.ok(geometry.length > 0); assert.ok(geometry.every(item => item.width === (width < 768 ? 44 : 38) && item.height === (width < 768 ? 44 : 38) && item.centered), JSON.stringify(geometry));
            report.widths.push(width); report.checks.push({ route: 'category-norms', width, geometry });
            await context.close(); context = null; continue;
        }
        if (captureOnly) {
            await page.evaluate(async () => { document.activeElement?.blur(); window.scrollTo({ top: 0, behavior: 'instant' });
                await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))); });
            await page.screenshot({ path: path.join(output, `category-norm-${width}.png`), fullPage: true, timeout: 60000 });
            await scope.getByRole('button', { name: 'MFG Type Norms', exact: true }).click(); await scope.locator('.norms-grid-wrap').waitFor(); await expand('QA -');
            if (width === 360) assert.ok((await scope.locator('.mobile-norm-kicker:visible').allTextContents()).every(text => text === 'MFG type'));
            else assert.equal(await scope.locator('table.norms-grid:visible thead th').first().textContent(), 'MFG type');
            const neutral = await scope.locator('[data-unknown="true"]:visible, .mobile-norm-sales.is-unknown:visible').evaluateAll(elements => {
                const probe = document.createElement('span'); probe.style.color = 'var(--text-muted)'; document.body.append(probe);
                const expected = getComputedStyle(probe).color; probe.remove();
                return elements.filter(el => getComputedStyle(el).color !== expected).map(el => ({ className: el.className, actual: getComputedStyle(el).color, expected }));
            });
            assert.deepEqual(neutral, [], 'unavailable values use neutral token colors');
            assert.ok(await scope.locator('[data-unknown="true"]:visible, .mobile-norm-sales.is-unknown:visible').count() > 0);
            if (width === 360) {
                const undersized = await scope.locator('button:visible:enabled').evaluateAll(elements => elements
                    .filter(el => el.getBoundingClientRect().height < 44)
                    .map(el => ({ label: el.getAttribute('aria-label') || el.textContent.trim(), height: el.getBoundingClientRect().height, className: el.className })));
                assert.deepEqual(undersized, [], 'mobile controls remain 44px');
            }
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
            report.widths.push(width); report.checks.push(`clean product capture and MFG caption/unknown states ${width}`);
            await context.close(); context = null; continue;
        }
        const hide = () => scope.getByRole('button', { name: 'Hide Fixture Ring', exact: true }).filter({ visible: true }).first();
        const withReason = async (open, confirm) => {
            await open();
            const drawer = page.getByRole('dialog', { name: confirm === 'Hide with reason' ? 'Hide product' : 'Unhide product', exact: true });
            await drawer.getByLabel('Reason for this change').fill('W1-04 visibility reason');
            await drawer.getByRole('button', { name: confirm, exact: true }).click();
            await drawer.waitFor({ state: 'hidden' });
        };
        mode = 'malformed'; const beforeBad = writes.length;
        await withReason(() => hide().click(), 'Hide with reason'); await scope.getByRole('alert').filter({ hasText: 'visibility change was not confirmed' }).waitFor();
        assert.equal(writes.length, beforeBad + 1); assert.equal(await hide().count(), 1, 'malformed ack retains row');
        mode = 'hold'; const beforeHold = writes.length;
        await withReason(() => hide().click(), 'Hide with reason'); await scope.getByRole('status').filter({ hasText: 'Saving product visibility' }).waitFor();
        assert.equal(await hide().isDisabled(), true);
        await navigate('/stock/dashboard'); await page.locator('.stock-overview-page:not(.stock-category-norms)').waitFor();
        await navigate('/stock/cat-norms/gold-plain'); await scope.waitFor(); await expand('QA -');
        await scope.getByRole('status').filter({ hasText: 'Saving product visibility' }).waitFor();
        assert.equal(writes.length, beforeHold + 1); assert.equal(await hide().isDisabled(), true);
        await releaseSave(); await scope.getByRole('status').filter({ hasText: 'Saving product visibility' }).waitFor({ state: 'hidden' });
        await hide().waitFor({ state: 'hidden' });
        await scope.getByRole('button', { name: 'Show hidden products (1)', exact: true }).click();
        mode = 'success'; await withReason(() => scope.getByRole('button', { name: 'Unhide Fixture Ring', exact: true }).click(), 'Unhide with reason');
        await hide().waitFor();
        readMode = 'failure'; await scope.getByRole('button', { name: 'Reload norms', exact: true }).click();
        await scope.getByRole('alert').filter({ hasText: 'Refresh failed' }).waitFor();
        assert.equal(await hide().count(), 1, 'refresh error retains matrix');
        readMode = 'success'; await scope.getByRole('button', { name: 'Reload norms', exact: true }).click();
        await scope.getByRole('alert').filter({ hasText: 'Refresh failed' }).waitFor({ state: 'hidden' });
        await scope.getByRole('button', { name: 'MFG Type Norms', exact: true }).click();
        await page.waitForFunction(() => [...document.querySelectorAll('.norm-type-tab')].some(el => el.textContent.includes('MFG Type') && el.classList.contains('is-active')));
        await scope.locator('.norms-grid-wrap').waitFor(); assert.equal(reads.at(-1).type, 'mfg_type');
        await navigate('/stock/cat-norms/diamond-jewellery'); await scope.getByText('The source carat field is unavailable. No other measurement is substituted.', { exact: true }).waitFor();
        await expand('QA -');
        assert.equal(await scope.locator('.mobile-norm-act-btn:visible:enabled, .ng-cell .stock-metric-link:visible').count(), 0, 'missing carat cannot drill grams');
        if ([360, 1440].includes(width)) {
            await page.evaluate(async () => { document.activeElement?.blur(); await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))); });
            await page.screenshot({ path: path.join(output, `category-norm-${width}.png`), fullPage: true, timeout: 60000 });
            // New uncached source states: loading, error with Retry, then empty, each inside the matrix region.
            // Retired: pre-batch-18 design (.is-loading-shell and equal loading/error/empty frame heights).
            readMode = 'hold'; await navigate('/stock/cat-norms/pjws');
            await scope.locator('.cn-matrix-region .ax-skel-group').waitFor();
            readMode = 'success'; await releaseRead(); await scope.locator('.norms-grid-wrap').waitFor();
            readMode = 'failure'; await navigate('/stock/cat-norms/others');
            await scope.locator('.cn-matrix-region').getByText('Could not load the grid', { exact: true }).waitFor();
            readMode = 'empty'; await scope.getByRole('button', { name: 'Retry', exact: true }).click();
            await scope.locator('.cn-matrix-region').getByText('No configured or observed rows', { exact: true }).waitFor();
            readMode = 'malformed'; await scope.getByRole('button', { name: 'Reload norms', exact: true }).click();
            await scope.getByRole('alert').filter({ hasText: 'Refresh failed' }).waitFor();
            readMode = 'scope_empty'; await scope.getByRole('button', { name: 'Reload norms', exact: true }).click();
            await scope.getByText('No authorized showrooms', { exact: true }).waitFor();
            readMode = 'success'; await navigate('/stock/cat-norms/gold-plain'); await expand('QA -');
            mode = 'hold'; await withReason(() => hide().click(), 'Hide with reason'); await scope.getByRole('status').filter({ hasText: 'Saving product visibility' }).waitFor();
            await page.evaluate(async () => (await import('/src/api/queryClient.js')).queryClient.clear());
            await releaseSave();
            assert.equal(await page.evaluate(async () => (await import('/src/api/queryClient.js')).queryClient.getQueryCache().findAll({ queryKey: ['stock', 'norm-visibility'] }).some(q => q.state.data?.pending)), false);
            report.checks.push(`source-state/recovery/cache-owner ${width}`);
        }
        report.widths.push(width); console.log(`Category norms ${width} PASS`);
        await context.close(); context = null;
    }
    assert.deepEqual(report.errors, []);
    if (!captureOnly && !alignmentOnly) report.checks.push('signed/unknown/exact values, configured identity, malformed visibility acknowledgement, pending real remount, source refresh and strict carat');
} finally {
    await fs.writeFile(path.join(output, alignmentOnly ? 'category-norm-icon-alignment-browser.json' : captureOnly ? 'category-norm-capture-browser.json' : 'category-norm-browser.json'), JSON.stringify(report, null, 2));
    await context?.close(); await browser.close();
}
