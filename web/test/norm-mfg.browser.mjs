import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { PHONE_WIDTHS } from './helpers/mobile-probe.mjs';
import { assertPhoneTouch, sweepPhoneTouch } from './helpers/phone-touch.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'norm-mfg-failure.png');
const recoveryOnly = process.env.SUNAAR_MFG_RECOVERY_ONLY === '1';
const captureOnly = process.env.SUNAAR_MFG_CAPTURE_ONLY === '1';
const alignmentOnly = process.env.SUNAAR_NORM_ICON_ALIGNMENT_ONLY === '1';
const report = { fixtureOnly: true, widths: [], checks: [], errors: [], phoneLayout: [] };
const principal = { id: 999941, account_type: 'admin', role: 'super_admin', branch_ids: [4, 5], full_name: 'MFG QA' };
const MONITORING = 'These targets are for monitoring; ordering limits use Product PCS norms.';
const products = [{ id: 6, name: 'Fixture Ring', main_category: 'gold-plain', slab_count: 1 },
    { id: 9, name: 'Fixture Chain', main_category: 'gold-plain', slab_count: 1 }];
const branch = { id: 4, code: 'QA', name: 'Fixture Showroom', active_since: '2020-01-01' };
const slab = product => ({ id: product.id + 1, product_id: product.id, min_weight: 0, max_weight: 10, avg_weight: 5 });
const productGrid = product => ({ product, branches: [branch], slabs: [slab(product)], values: {}, actuals: {}, coverage: { 4: false }, actualsTotals: {}, avgWeight: {}, sales3m: {} });
const mfgGrid = (product, value = 12) => ({ ...productGrid(product), mfgTypes: [{ id: 20, name: `MFG ${product.name}` }],
    values: { 20: { [slab(product).id]: { 4: value } } }, revisions: { 20: { [slab(product).id]: { 4: '2026-09-14T00:00:00.000000Z' } } }, productVals: {}, actualsWeight: {}, sales: {}, salesTotals: {} });
await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page, context, mode = 'success', releaseSave, releaseRead, holdRead = false, badRead = false, currentUser = principal;
const writes = [], reads = [];
/* Batch 18: the Product / MFG Type tabs are the "Norm type" select of the page
   Tools (in the Filters sheet on a phone), and the grid actions read their
   visible labels ("Edit", "Reload"); the patterns accept the older labels too. */
const filterSheet = () => page.getByRole('dialog', { name: 'Filters', exact: true });
const normTypeControl = async () => {
    const inline = page.getByRole('combobox', { name: 'Norm type', exact: true }).filter({ visible: true });
    const fab = page.getByRole('button', { name: /^Filters/ });
    if (!(await filterSheet().count())) await inline.or(fab).first().waitFor();
    if (await inline.count()) return inline.first();
    if (!(await filterSheet().count())) await page.getByRole('button', { name: /^Filters/ }).click();
    await filterSheet().waitFor();
    return filterSheet().getByRole('combobox', { name: 'Norm type', exact: true });
};
const closeFilterSheet = async () => {
    if (await filterSheet().count()) { await filterSheet().getByRole('button', { name: 'Done', exact: true }).click(); await filterSheet().waitFor({ state: 'detached' }); }
};
const chooseNormType = async (label, { close = true } = {}) => {
    await (await normTypeControl()).click();
    await page.getByRole('option', { name: label, exact: true }).click();
    if (close) await closeFilterSheet();
};
const normTypeDisabled = async () => { const disabled = await (await normTypeControl()).isDisabled(); await closeFilterSheet(); return disabled; };
const editNorms = () => page.locator('.norms-main-actions').getByRole('button', { name: /^Edit( norms)?$/ });
const reloadNorms = () => page.locator('.norms-main-actions').getByRole('button', { name: /^Reload( norms)?$/ });
const saveWithReason = async () => {
    await page.getByRole('button', { name: /^Save norms/ }).click();
    const drawer = page.getByRole('dialog', { name: 'Save MFG norm changes', exact: true });
    await drawer.getByRole('button', { name: 'Save with reason', exact: true }).click();
    await drawer.getByText('Enter a reason of at least 3 characters.', { exact: true }).waitFor();
    await drawer.getByLabel('Reason for this change').fill('W1-04 fixture reason');
    await drawer.getByRole('button', { name: 'Save with reason', exact: true }).click();
    await drawer.waitFor({ state: 'hidden' });
};
try {
    for (const width of alignmentOnly ? [360, 390, 430, 1024, 1440] : recoveryOnly || captureOnly ? [360, 1440] : [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        mode = 'success'; currentUser = principal;
        context = await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion: 'reduce' });
        await context.addInitScript(user => { localStorage.setItem('sunaar.token', 'isolated-mfg'); localStorage.setItem('sunaar.user', JSON.stringify(user)); }, principal);
        await context.route('**/*', async route => {
            const req = route.request(), url = new URL(req.url());
            if (!url.pathname.startsWith('/api/')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
            /* The shell's stream-ticket POST (and its stream) is the only extra non-GET allowed; any other write still throws below. */
            const live = answerLiveEvents(route); if (live) return live;
            if (req.method() !== 'GET') {
                if (url.pathname !== '/api/org/norms/mfg-values') throw new Error(`Unexpected fixture mutation ${url.pathname}`);
                writes.push(req.postDataJSON()); assert.equal(req.postDataJSON().reason, 'W1-04 fixture reason', 'MFG save carries the drawer reason');
                const cells = req.postDataJSON().values.map(cell => ({ mfg_type_id: cell.mfg_type_id, slab_id: cell.slab_id, branch_id: cell.branch_id, norm_pcs: cell.norm_pcs,
                    revision: `2026-09-14T00:00:00.${String(writes.length).padStart(6, '0')}Z` }));
                if (mode === 'malformed') return route.fulfill({ json: { ok: true } });
                if (mode === 'hold') return new Promise(resolve => { releaseSave = async () => { await route.fulfill({ json: { saved: cells.length, cells } }); resolve(); }; });
                if (mode === 'conflict') return route.fulfill({ status: 409, json: { code: 'MFG_NORM_CONFLICT', message: 'Fixture conflict', current: cells.map(cell => ({ ...cell, norm_pcs: 8 })) } });
                return route.fulfill({ json: { saved: cells.length, cells } });
            }
            if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user: currentUser } });
            if (url.pathname === '/api/org/norms/products') return route.fulfill({ json: { products } });
            const match = url.pathname.match(/^\/api\/org\/norms\/products\/(6|9)\/(grid|mfg-types)$/);
            if (match) {
                const product = products.find(item => item.id === Number(match[1]));
                if (match[2] === 'grid') return route.fulfill({ json: productGrid(product) });
                reads.push({ id: product.id, date: url.searchParams.get('date') });
                if (badRead) { badRead = false; return route.fulfill({ json: { product } }); }
                if (holdRead && product.id === 6) { holdRead = false; return new Promise(resolve => { releaseRead = async () => { await route.fulfill({ json: mfgGrid(product, 999) }); resolve(); }; }); }
                return route.fulfill({ json: mfgGrid(product) });
            }
            return route.fulfill({ json: { rows: [], data: [], branches: [branch], products: [], resources: [], pagination: { page: 1, pages: 1, total: 0, perPage: 15 } } });
        });
        page = await context.newPage(); page.setDefaultTimeout(30000);
        page.on('pageerror', error => report.errors.push(error.message));
        await page.goto(base + '/stock/norms/gold-plain', { waitUntil: 'domcontentloaded', timeout: 60000 });
        await chooseNormType('MFG type norms');
        await page.getByText(MONITORING, { exact: true }).waitFor();
        const expand = async () => {
            const branches = page.locator('.mfg-tab .mobile-branch-toggle:visible');
            if (await branches.count() && await branches.first().getAttribute('aria-expanded') !== 'true') await branches.first().click();
            const types = page.locator('.mfg-tab .mobile-mfg-type-toggle:visible');
            if (await types.count() && await types.first().getAttribute('aria-expanded') !== 'true') await types.first().click();
        };
        const field = () => page.locator('input[data-mfg-cell="20-7-4"]:visible').first();
        await page.locator('.mfg-tab .norms-grid-wrap').waitFor();
        await editNorms().click(); await expand(); await field().waitFor();
        assert.equal(await field().inputValue(), '12');
        const layout = await page.evaluate(() => {
            /* The sidebar's Anvatrix pager: its summary and page controls are unclipped and never overlap. */
            const footer = document.querySelector('.norms-sidebar .ax-pager');
            const summary = footer.querySelector('.ax-pager-stats'), controls = footer.querySelector('.ax-pager-nav');
            const a = summary.getBoundingClientRect(), b = controls.getBoundingClientRect();
            const visible = selector => [...document.querySelectorAll(selector)].filter(element => element.getClientRects().length);
            return { footerUnclipped: summary.scrollWidth <= summary.clientWidth && (a.bottom <= b.top + 1 || a.right <= b.left + 1) && controls.scrollWidth <= controls.clientWidth,
                captionSeparated: visible('.mobile-mfg-type-toggle > div, .mobile-mfg-checks-toggle > div').every(element => {
                    const label = element.querySelector('span'), value = element.querySelector('strong');
                    return label.getBoundingClientRect().bottom < value.getBoundingClientRect().top;
                }),
                salesSeparated: visible('.mobile-norm-sales').every(element => {
                    const children = [...element.children].map(child => child.getBoundingClientRect());
                    return children.every((rect, index) => !index || rect.left >= children[index - 1].right + 1 || rect.top >= children[index - 1].bottom + 1);
                }) };
        });
        assert.deepEqual(layout, { footerUnclipped: true, captionSeparated: true, salesSeparated: true }, `MFG layout ${width}`);
        /* Phone layout (owner request 24-Sep-2026): the MFG grid being edited, on a touch screen. */
        if (!alignmentOnly && !captureOnly && !recoveryOnly && PHONE_WIDTHS.includes(width)) {
            await assertPhoneTouch(page, `MFG norms editing ${width}`, { results: report.phoneLayout });
        }
        if (alignmentOnly) {
            const geometry = await page.locator('.stock-norms-page .norm-icon-action:visible').evaluateAll(elements => elements.map(el => {
                const button = el.getBoundingClientRect(), icon = el.querySelector('svg').getBoundingClientRect();
                return { width: button.width, height: button.height, centered: Math.abs(button.x + button.width / 2 - icon.x - icon.width / 2) < 1
                    && Math.abs(button.y + button.height / 2 - icon.y - icon.height / 2) < 1 };
            }));
            assert.ok(geometry.length > 0); assert.ok(geometry.every(item => item.width === (width < 768 ? 44 : 38) && item.height === (width < 768 ? 44 : 38) && item.centered), JSON.stringify(geometry));
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
            report.widths.push(width); report.checks.push({ route: 'stock-norms', width, geometry });
            await context.close(); context = null; continue;
        }
        if (captureOnly) {
            await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo({ top: 0, behavior: 'instant' }); });
            await page.evaluate(async () => { await Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {}))); });
            assert.ok(await page.locator('.mfg-tab').evaluate(element => getComputedStyle(element).opacity !== '0' && element.getBoundingClientRect().width > 0));
            await page.screenshot({ path: path.join(output, `norm-mfg-${width}.png`), fullPage: true });
            report.widths.push(width); await context.close(); context = null; continue;
        }
        if (recoveryOnly) {
            const switchProduct = async name => {
                const desktop = page.locator('.np-item:visible').filter({ hasText: name });
                if (await desktop.count()) await desktop.click();
                else { await page.locator('.mobile-product-select [role="combobox"]:visible').click(); await page.getByRole('option', { name }).click(); }
            };
            const remount = async () => {
                await page.evaluate(() => { history.pushState(null, '', '/stock/dashboard'); dispatchEvent(new PopStateEvent('popstate')); });
                await page.waitForURL('**/stock/dashboard'); /* batch 18: the dashboard Surface has no .stock-dashboard-page class */
                await page.getByRole('combobox', { name: 'Norm type', exact: true }).waitFor({ state: 'hidden' });
                await page.evaluate(() => { history.pushState(null, '', '/stock/norms/gold-plain'); dispatchEvent(new PopStateEvent('popstate')); });
            };
            await field().fill('18');
            await page.locator('input[type="date"]').fill('2026-09-01');
            await page.getByRole('button', { name: 'Keep editing', exact: true }).click();
            assert.notEqual(await page.locator('input[type="date"]').inputValue(), '2026-09-01');
            await switchProduct('Fixture Chain');
            await page.getByRole('button', { name: 'Keep editing', exact: true }).click();
            assert.equal(await field().inputValue(), '18');
            await switchProduct('Fixture Chain');
            await page.getByRole('button', { name: 'Discard MFG changes', exact: true }).click();
            await page.locator('.mfg-tab .norms-grid-wrap').waitFor();
            await editNorms().click(); await expand();
            const chain = () => page.locator('input[data-mfg-cell="20-10-4"]:visible').first();
            await chain().waitFor();
            await page.locator('input[type="date"]').fill('2026-09-01');
            await page.locator('.mfg-tab .norms-grid-wrap').waitFor();
            await editNorms().click(); await expand();
            await chain().waitFor(); await chain().fill('23');
            mode = 'hold'; releaseSave = null; const count = writes.length;
            await saveWithReason();
            await page.waitForFunction(() => document.querySelector('[aria-label="Saving norms"]')?.disabled === true);
            await remount(); await chain().waitFor();
            assert.equal(await page.locator('input[type="date"]').inputValue(), '2026-09-01');
            assert.equal(await chain().inputValue(), '23'); assert.equal(await chain().isDisabled(), true); assert.equal(writes.length, count + 1);
            await releaseSave(); releaseSave = null; mode = 'success';
            await editNorms().waitFor();
            holdRead = true; releaseRead = null;
            await Promise.all([page.waitForRequest(request => request.url().includes('/products/6/mfg-types')), switchProduct('Fixture Ring')]);
            await switchProduct('Fixture Chain');
            await page.locator('.mfg-tab .norms-grid-wrap').waitFor();
            assert.ok(releaseRead); await releaseRead(); releaseRead = null;
            await editNorms().click(); await expand(); await chain().waitFor();
            assert.equal(await page.locator('input[data-mfg-cell="20-7-4"]:visible').count(), 0);
            badRead = true; await reloadNorms().click();
            await page.getByText('MFG norm details are incomplete. Reload this product and try again.', { exact: true }).waitFor();
            assert.equal(await editNorms().isDisabled(), true);
            await page.getByRole('button', { name: 'Retry MFG grid', exact: true }).click();
            await editNorms().click(); await expand(); await chain().fill('31');
            mode = 'hold'; releaseSave = null; await saveWithReason();
            await page.waitForFunction(() => document.querySelector('[aria-label="Saving norms"]')?.disabled === true);
            await page.evaluate(async () => { const { queryClient } = await import('/src/api/queryClient.js'); queryClient.clear(); history.pushState(null, '', '/stock/dashboard'); dispatchEvent(new PopStateEvent('popstate')); });
            await page.waitForURL('**/stock/dashboard'); /* batch 18: the dashboard Surface has no .stock-dashboard-page class */
            await page.getByRole('combobox', { name: 'Norm type', exact: true }).waitFor({ state: 'hidden' });
            await releaseSave(); releaseSave = null; mode = 'success';
            const retained = await page.evaluate(async () => { const { queryClient } = await import('/src/api/queryClient.js'); return queryClient.getQueryCache().findAll({ queryKey: ['stock', 'mfg-editor'] }).map(query => query.state.data).filter(data => data.saving || Object.keys(data.dirty || {}).length); });
            assert.deepEqual(retained, []); assert.equal(await page.getByText('Saved 1 MFG norm cell.', { exact: true }).count(), 0);
            report.widths.push(width); await context.close(); context = null; continue;
        }
        await field().fill(''); const beforeInvalid = writes.length;
        await page.getByRole('button', { name: /^Save norms/ }).click();
        await page.getByText('Enter whole pieces for every edited cell. Use 0 for an explicit zero norm.', { exact: true }).waitFor();
        assert.equal(await page.getByRole('dialog', { name: 'Save MFG norm changes', exact: true }).count(), 0,
            'an invalid cell is reported before any reason is asked for');
        assert.equal(writes.length, beforeInvalid);
        assert.equal(await field().inputValue(), '');
        assert.equal(await field().evaluate(element => element === document.activeElement && element.getAttribute('aria-invalid') === 'true'), true);
        await field().fill('0'); mode = 'malformed'; await saveWithReason();
        await page.getByText('The saved cell count was not confirmed. Your changes are retained.', { exact: true }).waitFor();
        assert.equal(await field().inputValue(), '0');
        mode = 'success'; await saveWithReason();
        await editNorms().waitFor();
        assert.equal(writes.at(-1).values[0].norm_pcs, 0);
        assert.match(writes.at(-1).values[0].expected_revision, /^\d{4}-.+\.\d{6}Z$/);
        await editNorms().click(); await field().fill('15');
        mode = 'conflict'; await saveWithReason();
        await page.getByRole('button', { name: 'Review saved values', exact: true }).click();
        const review = page.getByRole('dialog', { name: 'Review MFG norm changes', exact: true });
        await review.waitFor();
        await review.evaluate(async element => { await Promise.all(element.getAnimations({ subtree: true }).filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {}))); });
        /* Each compared cell is a card whose facts hold "Saved now" and "Your draft" (the draft is repeated as the card figure). */
        const reviewFacts = review.locator('.ax-list-facts');
        assert.equal(await reviewFacts.getByText('8 pcs', { exact: true }).count(), 1); assert.equal(await reviewFacts.getByText('15 pcs', { exact: true }).count(), 1);
        assert.ok(await review.evaluate(element => { const rect = element.getBoundingClientRect(); return rect.width <= innerWidth && rect.left >= -1 && rect.right <= innerWidth + 1; }));
        const beforeReview = writes.length;
        await review.getByRole('button', { name: 'Close', exact: true }).click();
        assert.equal(await field().isDisabled(), true); assert.equal(await page.getByRole('button', { name: /^Save norms/ }).isDisabled(), true);
        await page.getByRole('button', { name: 'Review saved values', exact: true }).click();
        await review.getByRole('button', { name: 'Keep my changes', exact: true }).click();
        assert.equal(writes.length, beforeReview); assert.equal(await field().inputValue(), '15'); assert.equal(await field().isDisabled(), false);
        mode = 'success'; await saveWithReason();
        await editNorms().waitFor();
        assert.equal(writes.at(-1).values[0].expected_revision, `2026-09-14T00:00:00.${String(beforeReview).padStart(6, '0')}Z`);
        await editNorms().click(); await field().fill('16');
        mode = 'conflict'; await saveWithReason();
        await page.getByRole('button', { name: 'Review saved values', exact: true }).click();
        const beforeDiscard = writes.length;
        await review.getByRole('button', { name: 'Use saved values', exact: true }).click();
        assert.equal(writes.length, beforeDiscard); await editNorms().waitFor();
        await editNorms().click(); assert.equal(await field().inputValue(), '8');
        mode = 'success';
        await field().fill('17');
        await chooseNormType('Product norms', { close: false });
        await page.getByRole('alertdialog', { name: 'Discard MFG norm changes?' }).waitFor();
        await page.getByRole('button', { name: 'Keep editing', exact: true }).click(); await closeFilterSheet(); assert.equal(await field().inputValue(), '17');
        await reloadNorms().click();
        await page.getByRole('button', { name: 'Keep editing', exact: true }).click(); assert.equal(await field().inputValue(), '17');
        mode = 'hold'; releaseSave = null; const beforeSave = writes.length;
        await saveWithReason();
        await page.waitForFunction(() => document.querySelector('[aria-label="Saving norms"]')?.disabled === true);
        assert.equal(await field().isDisabled(), true);
        assert.equal(await normTypeDisabled(), true, 'the norm type cannot change while a save is pending');
        currentUser = { ...principal, id: String(principal.id), branch_ids: ['5', '4', '4'] };
        await Promise.all([page.waitForResponse(response => response.url().endsWith('/api/auth/me')),
            page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))]);
        assert.equal(await field().isDisabled(), true); assert.equal(await field().inputValue(), '17');
        await page.evaluate(() => { history.pushState(null, '', '/stock/dashboard'); dispatchEvent(new PopStateEvent('popstate')); });
        await page.waitForURL('**/stock/dashboard');
        await page.waitForURL('**/stock/dashboard'); /* batch 18: the dashboard Surface has no .stock-dashboard-page class */
        await page.getByRole('combobox', { name: 'Norm type', exact: true }).waitFor({ state: 'hidden' });
        await page.evaluate(() => { history.pushState(null, '', '/stock/norms/gold-plain'); dispatchEvent(new PopStateEvent('popstate')); });
        await field().waitFor(); await expand();
        assert.equal(await field().isDisabled(), true); assert.equal(await field().inputValue(), '17'); assert.equal(writes.length, beforeSave + 1);
        assert.ok(releaseSave); await releaseSave(); releaseSave = null; mode = 'success';
        await editNorms().waitFor();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `MFG body overflow ${width}`);
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `norm-mfg-${width}.png`), fullPage: true });
        report.widths.push(width);
        await context.close(); context = null;
    }
    if (!recoveryOnly && !captureOnly && !alignmentOnly) {
        /* W3-02 coverage scenario (BUGF-02, STOCK-11, STOCK-22, STOCK-27): QA is
           covered, N18 has no verified stock, NS has no norm set, the slabs leave
           a 10-12 g gap, and one stock name is not configured. */
        const covBranches = [{ id: 4, code: 'QA', name: 'Covered Showroom', active_since: '2020-01-01' },
            { id: 8, code: 'N18', name: 'New Showroom', active_since: '2026-08-15' },
            { id: 9, code: 'NS', name: 'No Norm Showroom', active_since: '2020-01-01' }];
        const covUser = { ...principal, branch_ids: [4, 8, 9] };
        const covProduct = { id: 6, name: 'Fixture Ring', main_category: 'gold-plain', configured: true, slab_count: 2, norm_total: 16, actual_total: null, actual_state: 'incomplete' };
        const covUnconfigured = { id: 'unconfigured:product:TOE%20RING', name: 'TOE RING', main_category: 'gold-plain', configured: false,
            slab_count: 0, norm_total: null, actual_total: null, actual_state: 'not_configured', actual_date: '2026-09-13' };
        const covSlabs = [{ id: 7, product_id: 6, min_weight: 0, max_weight: 10, avg_weight: 5 }, { id: 17, product_id: 6, min_weight: 12, max_weight: 20, avg_weight: 15 }];
        const covMeta = { snapshotDate: '2026-09-13', unit: 'g', slabGaps: [{ from: 10, to: 12 }], slabOverlaps: [], zeroWidthSlabIds: [], topSlabId: 17, warnings: [],
            sourceCoverage: { date: '2026-09-13', expectedBranches: 3, coveredBranches: 3, completeBranches: 2, complete: false } };
        const covCoverage = { coverage: { 4: true, 8: false, 9: true }, coverageStates: { 4: 'complete', 8: 'unverified', 9: 'complete' } };
        const covGrid = { product: covProduct, branches: covBranches, slabs: covSlabs, ...covCoverage,
            values: { 7: { 4: 5, 8: 6 }, 17: { 4: 2, 8: 3 } }, actuals: { 7: { 4: 6, 8: null, 9: 1 }, 17: { 4: 2, 8: null, 9: 0 } },
            actualMetrics: {}, actualsTotals: {}, actualMetricTotals: {}, avgWeight: {}, sales3m: {}, sales3mTotals: {}, meta: { ...covMeta, capacityRelevant: true } };
        const revision = '2026-09-14T00:00:00.000000Z';
        const covMfg = { ...covGrid, mfgTypes: [{ id: 20, name: 'CAST' }],
            values: { 20: { 7: { 4: 5, 8: 4 }, 17: { 4: 2 } } }, revisions: { 20: { 7: { 4: revision, 8: revision }, 17: { 4: revision } } },
            productVals: { 7: { 4: 5, 8: 6 }, 17: { 4: 2, 8: 3 } },
            actuals: { 20: { 7: { 4: 6, 8: null, 9: 1 }, 17: { 4: 2, 8: null, 9: 0 } } },
            actualsWeight: { 20: { 7: { 4: 30, 8: null, 9: 5 }, 17: { 4: 30, 8: null, 9: 0 } } },
            sales: {}, salesTotals: {}, meta: { ...covMeta, capacityRelevant: false, unconfiguredMfgTypes: ['HANDMADE'] } };
        const covReads = [];
        for (const width of [360, 1440]) {
            context = await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion: 'reduce' });
            await context.addInitScript(user => { localStorage.setItem('sunaar.token', 'isolated-mfg-coverage'); localStorage.setItem('sunaar.user', JSON.stringify(user)); }, covUser);
            await context.route('**/*', async route => {
                const req = route.request(), url = new URL(req.url());
                if (!url.pathname.startsWith('/api/')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
                const live = answerLiveEvents(route); if (live) return live;
                if (req.method() !== 'GET') throw new Error(`Unexpected coverage fixture mutation ${url.pathname}`);
                covReads.push(url.pathname);
                if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user: covUser } });
                if (url.pathname === '/api/org/norms/products') return route.fulfill({ json: { products: [covProduct, covUnconfigured] } });
                if (url.pathname === '/api/org/norms/products/6/grid') return route.fulfill({ json: covGrid });
                if (url.pathname === '/api/org/norms/products/6/mfg-types') return route.fulfill({ json: covMfg });
                return route.fulfill({ json: { rows: [], data: [], branches: covBranches, products: [], resources: [], pagination: { page: 1, pages: 1, total: 0, perPage: 15 } } });
            });
            page = await context.newPage(); page.setDefaultTimeout(30000);
            page.on('pageerror', error => report.errors.push(error.message));
            await page.goto(base + '/stock/norms/gold-plain', { waitUntil: 'domcontentloaded', timeout: 60000 });
            await page.locator('.norms-grid-wrap').first().waitFor();
            await page.getByText('Gap: pieces from 10 up to 12 g match no slab and are not counted.', { exact: true }).filter({ visible: true }).first().waitFor();
            const mobile = width < 768;
            const groupOf = (root, code) => page.locator(`${root} .mobile-branch-group`).filter({ has: page.locator('.mobile-branch-toggle', { hasText: `${code} -` }) });
            if (mobile) {
                const noNorm = await groupOf('.norms-mobile-view:not(.mfg-mobile-view)', 'NS').locator('.mobile-showroom-decision').innerText();
                assert.match(noNorm, /Not set/); assert.match(noNorm, /Norm not set/);
                assert.doesNotMatch(noNorm, /\+\d/, 'a showroom without norms shows no positive difference');
                assert.match(await groupOf('.norms-mobile-view:not(.mfg-mobile-view)', 'N18').locator('.mobile-showroom-decision').innerText(), /No data/);
            } else {
                const totals = page.locator('table.norms-grid:visible tbody tr.ng-totals-row > td');
                assert.match(await totals.nth(2).innerText(), /No data/);
                const noNorm = await totals.nth(3).innerText();
                assert.match(noNorm, /Not set/); assert.match(noNorm, /Norm not set/); assert.doesNotMatch(noNorm, /\+\d/);
                assert.equal(await page.locator('table.norms-grid:visible tr.ng-slab-warning-row').count(), 1);
            }
            await chooseNormType('MFG type norms');
            await page.getByText(MONITORING, { exact: true }).waitFor();
            await page.getByText(/Found in this product's stock but not configured: HANDMADE\./).waitFor();
            await page.locator('.mfg-tab .norms-grid-wrap').waitFor();
            if (mobile) {
                const n18 = groupOf('.mfg-tab', 'N18');
                const branchTotals = await n18.locator(':scope > .mobile-norm-total').innerText();
                assert.match(branchTotals, /Actual\s*No data/i); assert.match(branchTotals, /Diff\s*No data/i);
                await n18.locator('.mobile-branch-toggle').click();
                await n18.locator('.mobile-mfg-type-toggle').first().click();
                const typeTotals = await n18.locator('.mobile-mfg-type > .mobile-norm-total').innerText();
                assert.match(typeTotals, /Actual\s*No data/i); assert.match(typeTotals, /Diff\s*No data/i);
                const cards = await n18.locator('.mobile-norm-card .mobile-norm-metrics').all();
                assert.equal(cards.length, 2);
                for (const card of cards) {
                    const text = await card.innerText();
                    assert.match(text, /Actual\s*No data/i); assert.match(text, /Diff\s*No data/i);
                }
                assert.equal(await n18.locator('.is-neg').count(), 0, 'N18 shows no red negative difference');
                assert.match(await groupOf('.mfg-tab', 'NS').locator(':scope > .mobile-norm-total').innerText(), /Norm\s*Not set/i);
                assert.match(await groupOf('.mfg-tab', 'QA').locator(':scope > .mobile-norm-total').innerText(), /Norm\s*7[\s\S]*Actual\s*8[\s\S]*Diff\s*\+1/i);
            } else {
                const mfgTable = page.locator('.mfg-tab table.norms-grid:visible');
                assert.equal(await mfgTable.locator('.ng-stack-diff.is-neg').count(), 0, 'no negative MFG difference is invented');
                const groupCells = mfgTable.locator('tr.mfg-group-row > td');
                assert.match(await groupCells.nth(2).innerText(), /No data/);
                const noNorm = await groupCells.nth(3).innerText();
                assert.match(noNorm, /Not set/); assert.match(noNorm, /Norm not set/);
                const check = await mfgTable.locator('tr.mfg-sum-row').first().locator('td').nth(3).innerText();
                assert.match(check, /Not set/, 'a showroom without product or MFG norms reads Not set in the check row');
                assert.doesNotMatch(check, /Match|\b0\b/);
                assert.match(await mfgTable.locator('tr.mfg-sum-row').first().locator('td').nth(1).innerText(), /Match/);
            }
            if (mobile) {
                await page.locator('.mobile-product-select [role="combobox"]:visible').click();
                await page.getByRole('option', { name: 'TOE RING' }).click();
            } else {
                await page.locator('.np-item:visible').filter({ hasText: 'TOE RING' }).click();
            }
            await page.getByText('but not configured as a Gold Plain norm product.', { exact: false }).waitFor();
            await page.getByRole('button', { name: 'Create product', exact: true }).click();
            assert.equal(await page.getByLabel('Product names', { exact: true }).inputValue(), 'TOE RING');
            await page.getByRole('button', { name: 'Cancel', exact: true }).click();
            await page.getByLabel('Product names', { exact: true }).waitFor({ state: 'hidden' });
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `coverage scenario overflow ${width}`);
            await page.screenshot({ path: path.join(output, `norm-mfg-coverage-${width}.png`), fullPage: true });
            /* Phone layout (owner request 24-Sep-2026): the MFG view with the
               uncovered N18 showroom and its first type open, at 360 / 390 / 430. */
            if (mobile) {
                await sweepPhoneTouch(page, 'MFG norms coverage', { results: report.phoneLayout, open: async () => {
                    await page.goto(base + '/stock/norms/gold-plain', { waitUntil: 'domcontentloaded', timeout: 60000 });
                    await page.locator('.norms-grid-wrap').first().waitFor();
                    await chooseNormType('MFG type norms');
                    await page.locator('.mfg-tab .norms-grid-wrap').waitFor();
                    const n18 = groupOf('.mfg-tab', 'N18');
                    await n18.locator('.mobile-branch-toggle').click();
                    await n18.locator('.mobile-mfg-type-toggle').first().click();
                    await n18.locator('.mobile-norm-card').first().waitFor();
                } });
            }
            report.widths.push(`coverage-${width}`);
            await context.close(); context = null;
        }
        assert.equal(covReads.some(pathname => pathname.includes('unconfigured')), false, 'an unconfigured name never requests a grid');
        report.checks.push('uncovered N18 reads No data at branch, MFG and slab level with no negative diff (360)',
            'a showroom with no norm set shows Not set / Norm not set, never 0 with a positive diff (360, 1440)',
            'slab gap warning, monitoring notice and unconfigured MFG names are shown (360, 1440)',
            'an unconfigured stock name opens a create prompt and never loads a grid (360, 1440)');
    }
    if (alignmentOnly) report.checks.push('five-width icon geometry/centering and unchanged footer/caption checks');
    else if (captureOnly) report.checks.push('clean screenshots after authored entrance animations finish');
    else if (recoveryOnly) report.checks.push('dirty date/product cancellation retains fields; explicit discard proceeds', 'previous product/date pending save restores on real route remount', 'late read cannot replace another product', 'malformed read disables editing and retry recovers', 'cache clear prevents late save draft resurrection/toast');
    else report.checks.push('blank cannot silently save zero; explicit0 succeeds', 'malformed acknowledgement preserves cells', 'dirty tab/reload cancellation preserves cells',
        'CAS conflict compares current and draft; close freezes fields; explicit keep does not auto-save; saved values can replace draft',
        'same-principal /me refresh preserves pending scope', 'pending save freezes inputs and tab changes', 'route remount retains pending payload and prevents duplicate write', 'eight widths without page overflow');
    assert.deepEqual(report.errors, []);
} catch (error) {
    report.errors.push(error.message);
    if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'norm-mfg-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(output, alignmentOnly ? 'norm-mfg-icon-alignment-browser.json' : captureOnly ? 'norm-mfg-capture-browser.json' : recoveryOnly ? 'norm-mfg-recovery-browser.json' : 'norm-mfg-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify(report, null, 2));
