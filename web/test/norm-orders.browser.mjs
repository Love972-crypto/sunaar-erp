import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { clearStaleFailure } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { DIALOG_CHECKS, sweepPhoneTouch } from './helpers/phone-touch.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));

/* Norm → vendor order fixture. Every /api call is answered here with synthetic
   data; any other origin is aborted.
     - norm product and slab forms validate at eight widths, and an unknown
       allowance never becomes zero or enables Add
     - W5-03: each block state (no norm, zero norm, exhausted allowance, stock
       unavailable, mapping incomplete, unreconciled orders, no permission, no
       matching vendor upload) renders its own title at 360 and 1440
     - the stock health line shows as-of, valid-until and last successful sync in IST
     - readiness ordering_enabled=false disables Add in the drawer and Send in
       the cart, with the exact code and corrective action
     - a ready allowance adds pieces and the cart sends one order
   The report is written only when SUNAAR_QA_EVIDENCE_DIR names a directory. */
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const evidence = process.env.SUNAAR_QA_EVIDENCE_DIR ? path.resolve(process.env.SUNAAR_QA_EVIDENCE_DIR) : null;
clearStaleFailure(evidence, 'norm-orders-failure.png');
const report = { fixtureOnly: true, viewports: [], blockStates: {}, checks: [], errors: [], phoneLayout: [] };
const user = { id: 999991, account_type: 'admin', role: 'super_admin', branch_ids: [4], full_name: 'Norm QA' };
const product = { id: 6, name: 'Fixture Ring', main_category: 'gold-plain', norm_type: 'product', slab_count: 1, norm_total: 100, actual_total: 70 };
const branch = { id: 4, code: 'QA', name: 'Fixture Showroom', active_since: '2020-01-01' };
const slab = { id: 7, product_id: 6, min_weight: 0, max_weight: 10, avg_weight: 5 };
const catalog = { id: 3, vendor_id: 2, vendor_name: 'Reviewed Fixture Vendor', name: 'Mapped Ring', vendor_tag_id: 'QA-RING', master_category: 'gold-plain', net_weight: 5, stock_pcs: 20 };
// upper_inclusive: slab 7 is the product's only (top) slab, as the server reports it.
const norm = { slab_id: 7, product_id: 6, product_name: 'Fixture Ring', min_weight: 0, max_weight: 10, upper_inclusive: true, measurement_basis: 'net_weight_g' };

const startedAt = Date.now();
const iso = minutes => new Date(startedAt + minutes * 60000).toISOString();
const health = (state, coverage = 'missing') => ({ state, as_of: iso(-90), valid_until: iso(600), snapshot_date: iso(0).slice(0, 10),
    source_reference: 'QA-SOURCE-1', last_successful_sync: iso(-1500), coverage_state: coverage });
const excluded = { unmapped: 2, mapping_retired: 0, vendor_inactive: 1, not_approved: 3, zero_vendor_stock: 1, measurement_invalid: 0, slab_ambiguous: 0 };
const pageOf = total => ({ page: 1, perPage: 15, pages: total ? 1 : 0, total });
let allowance = 10;
const capacity = extra => ({ scope_id: 8, norm: 100, stock: 70, commitments: 20, allowance, over_norm: 0,
    stock_as_of: iso(-90), stock_valid_until: iso(600), stock_source_reference: 'QA-SOURCE-1', ...extra });
const blockedWith = (code, message, details, healthState) => ({ ready: false, state: 'blocked', blocked: { code, message, details },
    capacity: null, health: health(healthState), excluded, products: [catalog], branch, norm, pagination: pageOf(1) });
const responses = {
    blocked: () => blockedWith('STOCK_COVERAGE_UNVERIFIED', 'Complete authoritative stock coverage has not been verified for this scope.', { scope_id: 8, allowance: null }, 'unavailable'),
    norm_missing: () => blockedWith('NORM_MISSING', 'Norm is not configured.', { slab_id: 7, scope_id: null, norm: null }, 'not_reviewed'),
    norm_zero: () => blockedWith('NORM_ZERO', 'Norm is configured as zero.', { slab_id: 7, scope_id: 8, norm: 0 }, 'ready'),
    mapping: () => blockedWith('CAPACITY_SCOPE_NOT_REVIEWED', 'This branch and norm slab need a reviewed stock-source scope.', { slab_id: 7 }, 'not_reviewed'),
    unreconciled: () => blockedWith('LEGACY_COMMITMENTS_UNRECONCILED', 'Existing incoming or completed orders have unreconciled commitments for this norm scope. Reconcile the listed orders before ordering.',
        { scope_id: 8, order_ids: [77], unattributed_order_ids: [] }, 'unreconciled'),
    exhausted: () => ({ ready: true, state: 'exhausted', blocked: null, capacity: capacity({ stock: 90, commitments: 10, allowance: 0 }),
        health: health('ready', 'complete'), excluded, products: [catalog], branch, norm, pagination: pageOf(1) }),
    empty: () => ({ ready: true, state: 'ready', blocked: null, capacity: capacity(), health: health('ready', 'complete'), excluded, products: [], branch, norm, pagination: pageOf(0) }),
    ready: () => ({ ready: true, state: allowance === 0 ? 'exhausted' : 'ready', blocked: null, capacity: capacity(), health: health('ready', 'complete'), excluded, products: [catalog], branch, norm, pagination: pageOf(1) }),
};
let mode = 'blocked';
let readinessMode = 'disabled';
const readinessBody = () => {
    const enabled = readinessMode === 'enabled';
    return {
        read_only: true, generated_at: iso(0), snapshot_date: iso(0).slice(0, 10), certification: 'sunaar.stock.v1',
        ordering_enabled: enabled, active_mappings: 1, unattributed_legacy_orders: 0,
        branches: [{ branch_id: 4, code: 'QA', name: 'Fixture Showroom', active_since: '2020-01-01',
            proof: { state: enabled ? 'complete' : 'missing', complete: enabled, pieces: enabled ? 70 : null, as_of: enabled ? iso(-90) : null, valid_until: enabled ? iso(600) : null },
            reviewed_scopes: 1, active_scopes: 1, review_required_scopes: 0, fresh_complete_scopes: enabled ? 1 : 0, missing_norm_scopes: 0, unreviewed_norm_slabs: 0,
            legacy_unreconciled_orders: 0, outstanding_commitment_pcs: 20, commitments_complete: true, ordering_enabled: enabled, warnings: [],
            blocking: enabled ? [] : [
                { code: 'STOCK_COVERAGE_UNVERIFIED', message: 'Stock source completeness is not certified by the source owner for today.',
                    action: 'The stock source owner must publish a complete sunaar.stock.v1 manifest for this showroom. This app cannot certify stock itself.', details: { proof_state: 'missing' } },
                { code: 'CAPACITY_SCOPE_STOCK_UNPUBLISHED', message: 'No reviewed scope holds a fresh certified stock figure.',
                    action: 'Re-review a scope, or fetch certified stock again, so today’s proof reaches the reviewed scopes.', details: { active_scopes: 1 } },
            ] }],
        not_trading_branches: [],
    };
};
const writes = [];
const calls = { readiness: 0, normOptions: 0 };
await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let currentPage;
try {
    const context = await browser.newContext();
    await context.addInitScript(user => { localStorage.setItem('sunaar.token', 'isolated-norm-fixture'); localStorage.setItem('sunaar.user', JSON.stringify(user)); }, user);
    await context.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url());
        if (!url.pathname.startsWith('/api/')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        /* The shell's stream-ticket POST (and its stream) is the only non-GET allowed; every other write is still recorded below. */
        const live = answerLiveEvents(route); if (live) return live;
        if (req.method() !== 'GET') {
            writes.push({ path: url.pathname, body: req.postDataJSON(), key: req.headers()['idempotency-key'] });
            if (url.pathname === '/api/vendors/orders') return route.fulfill({ json: { data: { id: 99, order_no: 'QA-ORDER' } } });
            if (url.pathname === '/api/vendors/orders/99/send') return route.fulfill({ json: { data: { id: 99, status: 'sent_to_vendor' } } });
            return route.fulfill({ json: { added: 1, items: [product] } });
        }
        if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user } });
        if (url.pathname === '/api/org/branches/lookup') return route.fulfill({ json: { branches: [branch] } });
        if (url.pathname === '/api/org/norms/products') return route.fulfill({ json: { products: [product] } });
        if (url.pathname === '/api/org/norms/products/6/grid') return route.fulfill({ json: { product, branches: [branch], slabs: [slab], values: { 7: { 4: 100 } }, actuals: { 7: { 4: 70 } }, coverage: { 4: false }, actualMetrics: { 7: { 4: { pcs: 70, netWeight: 350 } } }, actualsTotals: { grand: { pcs: 70, netWeight: 350 }, byBranch: {}, bySlab: {} }, avgWeight: {}, sales3m: {} } });
        if (url.pathname === '/api/org/norms/product-suggestions') return route.fulfill({ json: { suggestions: [] } });
        /* Capacity Review reads /capacity/readiness; the norm drawer and the cart read /capacity/readiness/mine (W5-03).
           Both share one readiness snapshot shape (orderCapacity.service readinessSnapshot). */
        if (['/api/vendors/orders/capacity/readiness', '/api/vendors/orders/capacity/readiness/mine'].includes(url.pathname)) {
            calls.readiness += 1; return route.fulfill({ json: readinessBody() });
        }
        if (url.pathname === '/api/vendors/orders/capacity/review-queue') {
            return route.fulfill({ json: { type: url.searchParams.get('type') || 'products', branch_id: null, reason_counts: {}, unattributed_orders: 0, data: [], pagination: pageOf(0) } });
        }
        if (url.pathname === '/api/vendors/orders/capacity/norms/7/vendors') {
            calls.normOptions += 1;
            if (mode === 'forbidden') return route.fulfill({ status: 403, json: { message: 'You do not have access to this branch.', code: 'BRANCH_PERMISSION_REQUIRED', details: {} } });
            return route.fulfill({ json: responses[mode]() });
        }
        return route.fulfill({ json: { rows: [], data: [], resources: [], pagination: { page: 1, pages: 0, total: 0, perPage: 15 } } });
    });
    const page = currentPage = await context.newPage();
    page.setDefaultTimeout(20000);
    page.on('pageerror', error => report.errors.push(error.message));
    const navigate = () => page.goto(`${base}/stock/norms/gold-plain`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const noOverflow = async label => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label);
    /* StockNorms focusInvalid() moves focus inside requestAnimationFrame after the
       error renders, so one read of document.activeElement can land a frame early.
       Wait (bounded) for the field to hold focus, and aria-invalid when asked. */
    const focusSettles = async (locator, invalid = false) => {
        const element = await locator.elementHandle();
        try {
            return await page.waitForFunction(({ element, invalid }) => element === document.activeElement && (!invalid || element.getAttribute('aria-invalid') === 'true'),
                { element, invalid }, { timeout: 2000 }).then(() => true, error => { if (error.name === 'TimeoutError') return false; throw error; });
        } finally { await element.dispose(); }
    };
    /* U084: the title carries the product and slab ('Order from norm · Fixture Ring
       0.000 to 10.000 g'); a refused load has no slab flag and reads '0–10 g'. */
    const drawer = () => page.getByRole('dialog', { name: /^Order from norm · / });
    const cartDrawer = () => page.getByRole('dialog', { name: 'Your cart', exact: true });
    const addButton = () => drawer().getByRole('button', { name: 'Add to cart', exact: true });
    /* Batch 18: a block is an Anvatrix Banner; its title is .ax-banner-title (the readiness notice is a Banner too). */
    const bannerTitle = (scope, name) => scope.locator('.ax-banner-title').filter({ hasText: name instanceof RegExp ? name : new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) });
    const blockTitles = async () => (await drawer().locator('.ax-banner-title').allInnerTexts()).map(text => text.trim());
    /* The product add button reads "Add" beside the Products heading, the slab add button "Add Slab". */
    const addProductButton = () => page.locator('.norms-sidebar').getByRole('button', { name: /^Add( product)?$/i });
    const addSlabButton = () => page.getByRole('button', { name: /^Add slab$/i });
    /* Vendor items are RecordList cards: Add to cart and Pieces sit in the collapsed body. */
    const openItem = async () => {
        const head = drawer().locator('.ax-list-card button.ax-list-head').first();
        if (await head.getAttribute('aria-expanded') !== 'true') await head.click();
    };
    /* The header renders before the grid, and the grid hides 'View mapped
       vendors' while it loads. Wait for the grid action, or the collapsed
       mobile branch toggle at phone widths, before counting. */
    const openDrawer = async () => {
        const choices = page.getByRole('button', { name: 'View mapped vendors', exact: true });
        const toggle = page.locator('.mobile-branch-toggle:visible');
        await choices.or(toggle).first().waitFor();
        if (!(await choices.count()) && (await toggle.count())) await toggle.first().click();
        await choices.first().click();
        await drawer().waitFor();
    };
    const closeDrawer = async () => {
        // The drawer's X is also labelled Close; use the footer action.
        await drawer().getByRole('button', { name: 'Close', exact: true }).last().click();
        await drawer().waitFor({ state: 'detached' });
    };
    const refreshAs = async next => {
        mode = next;
        const before = calls.normOptions;
        await drawer().getByRole('button', { name: 'Refresh allowance', exact: true }).click();
        while (calls.normOptions === before) await page.waitForTimeout(25);
    };

    // 1. Norm forms at every width; the drawer opens blocked with readiness disabled.
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        mode = 'blocked'; readinessMode = 'disabled';
        await page.setViewportSize({ width, height: 900 }); await navigate();
        await addSlabButton().waitFor();
        await noOverflow(`Norm page overflow ${width}`);
        await addProductButton().click();
        await page.getByRole('button', { name: 'Add products', exact: true }).click();
        await page.getByLabel('Product names', { exact: true }).waitFor();
        assert.equal(await focusSettles(page.getByLabel('Product names', { exact: true }), true), true, `Product names focused and invalid at ${width}`);
        await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
        await addSlabButton().click();
        await page.getByRole('button', { name: 'Save 1 slab', exact: true }).click();
        assert.equal(await focusSettles(page.getByLabel('Min (g)', { exact: false }), true), true, `Min (g) focused and invalid at ${width}`);
        await page.getByLabel('Min (g)', { exact: false }).fill('5');
        await page.getByLabel('Max (g)', { exact: false }).fill('10');
        await page.getByLabel('Avg (g)', { exact: false }).fill('11');
        await page.getByRole('button', { name: 'Save 1 slab', exact: true }).click();
        await page.getByText('Avg must be between Min and Max.', { exact: true }).waitFor();
        assert.equal(await focusSettles(page.getByLabel('Avg (g)', { exact: false })), true, `Avg (g) focused after its range error at ${width}`);
        await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
        await page.getByRole('button', { name: 'Discard changes', exact: true }).click();
        await openDrawer();
        await bannerTitle(drawer(), 'Stock unavailable').waitFor();
        await bannerTitle(drawer(), 'Ordering disabled for QA').waitFor();
        assert.equal(await addButton().isDisabled(), true);
        assert.equal(await drawer().getByRole('definition').filter({ hasText: /^Not known$/ }).count(), 4, 'unknown norm, stock, incoming and orderable never read as zero');
        await noOverflow(`Norm drawer overflow ${width}`);
        report.viewports.push(width);
    }
    assert.equal(writes.length, 0, 'Invalid norm forms and blocked allowance make no mutation');
    report.checks.push('shared product/slab validation focuses first invalid field without native validation', 'average outside range blocks saving', 'dirty slab close confirms',
        'unknown allowance never becomes zero or enables Add', 'all eight widths have no body overflow');

    // 2. Each block state has its own title at 360 and 1440.
    const states = [
        ['norm_missing', 'Norm is not configured'],
        ['norm_zero', 'Norm is configured as zero'],
        ['exhausted', 'Allowance exhausted'],
        ['blocked', 'Stock unavailable'],
        ['mapping', 'Mapping incomplete'],
        ['unreconciled', 'Incoming orders not reconciled'],
        ['forbidden', 'Not permitted for this showroom'],
    ];
    for (const width of [360, 1440]) {
        mode = 'blocked'; readinessMode = 'enabled';
        await page.setViewportSize({ width, height: 900 }); await navigate();
        await openDrawer();
        await bannerTitle(drawer(), 'Stock unavailable').waitFor();
        assert.equal(await bannerTitle(drawer(), /^Ordering disabled/).count(), 0, 'enabled readiness shows no readiness block');
        const titles = [];
        for (const [state, title] of states) {
            await refreshAs(state);
            await bannerTitle(drawer(), title).waitFor();
            await drawer().getByRole('button', { name: 'Refresh allowance', exact: true }).and(page.locator(':not([disabled])')).waitFor();
            assert.deepEqual(await blockTitles(), [title], `${state} renders exactly one block title at ${width}`);
            if (await addButton().count()) assert.equal(await addButton().isDisabled(), true, `${state} keeps Add disabled at ${width}`);
            const resolveCount = await drawer().getByRole('button', { name: 'Resolve in Capacity Review', exact: true }).count();
            if (['mapping', 'unreconciled'].includes(state)) assert.equal(resolveCount, 1, `${state} links approvers to Capacity Review`);
            if (['norm_missing', 'norm_zero', 'exhausted', 'blocked', 'forbidden'].includes(state)) assert.equal(resolveCount, 0, `${state} has no Capacity Review link`);
            if (state === 'norm_missing') assert.equal(await drawer().getByRole('definition').filter({ hasText: /^Not set$/ }).count(), 1);
            if (state === 'norm_zero') assert.equal(await drawer().getByRole('definition').filter({ hasText: /^0 pcs$/ }).count(), 1, 'a zero norm shows 0 pcs, other figures stay unknown');
            if (state === 'exhausted') {
                await drawer().getByText('Norm 100 pcs · Stock 90 pcs · Incoming 10 pcs leaves nothing to order.', { exact: true }).waitFor();
                await drawer().getByText('Ordering reopens when stock sells or incoming orders are cancelled.', { exact: true }).waitFor();
            }
            if (state === 'forbidden') {
                assert.equal(await addButton().count(), 0, 'no vendor list is shown without permission');
                await drawer().getByText('You do not have access to this branch.', { exact: true }).waitFor();
            }
            if (state === 'blocked') await drawer().getByText('STOCK_COVERAGE_UNVERIFIED', { exact: true }).waitFor();
            await noOverflow(`${state} overflow ${width}`);
            titles.push(title);
        }
        await refreshAs('empty');
        const empty = drawer().locator('.ax-empty-title').filter({ visible: true });
        await empty.filter({ hasText: /^No matching vendor upload$/ }).waitFor();
        const breakdown = drawer().getByRole('list').or(drawer().locator('dl[aria-label="Excluded vendor items"]')).filter({ visible: true });
        const excludedText = await drawer().locator('dl[aria-label="Excluded vendor items"]').filter({ visible: true }).innerText();
        for (const label of ['Not mapped to this norm product', 'Vendor inactive', 'Not approved', 'Vendor has no pieces']) assert.ok(excludedText.includes(label), `excluded breakdown names ${label}`);
        assert.ok(!excludedText.includes('Mapping retired'), 'zero reasons are not listed');
        assert.ok(await breakdown.count() >= 1);
        assert.deepEqual(await blockTitles(), [], 'no matching upload is not a capacity block');
        await noOverflow(`empty overflow ${width}`);
        titles.push('No matching vendor upload');
        assert.equal(new Set(titles).size, titles.length, `every block state title is distinct at ${width}`);
        report.blockStates[width] = titles;
    }
    // The Capacity Review link carries the scopes tab and the showroom.
    await refreshAs('mapping');
    await bannerTitle(drawer(), 'Mapping incomplete').waitFor();
    await drawer().getByRole('button', { name: 'Resolve in Capacity Review', exact: true }).click();
    await page.waitForURL(url => url.pathname === '/vendors/capacity-review' && url.searchParams.get('tab') === 'scopes' && url.searchParams.get('branch_id') === '4');
    report.checks.push('eight distinct block titles at 360 and 1440', 'exhausted allowance shows norm, stock and incoming', 'excluded breakdown lists only non-zero reasons',
        'Resolve in Capacity Review opens tab=scopes for the showroom');

    // 3. Readiness disables Add in the drawer even when the allowance is known.
    await page.setViewportSize({ width: 1280, height: 900 });
    mode = 'ready'; readinessMode = 'disabled'; allowance = 10;
    await navigate(); await openDrawer();
    await drawer().getByRole('definition').filter({ hasText: /^10 pcs$/ }).waitFor();
    // U084: approved canvas header. The category shows once the page passes selection.categoryLabel.
    assert.equal(await page.getByRole('dialog', { name: 'Order from norm · Fixture Ring 0.000 to 10.000 g', exact: true }).count(), 1, 'drawer title is the canvas copy');
    const drawerSub = (await drawer().locator('.ax-drawer-sub').textContent()).trim();
    assert.match(drawerSub, /^QA · Gold Plain · net weight · pieces$/, 'subtitle is showroom, category, basis and pieces');
    assert.ok(!drawerSub.includes('Fixture Ring'), 'product and slab moved out of the subtitle');
    report.header = { title: 'Order from norm · Fixture Ring 0.000 to 10.000 g', sub: drawerSub };
    await bannerTitle(drawer(), 'Ordering disabled for QA').waitFor();
    await drawer().getByText('STOCK_COVERAGE_UNVERIFIED', { exact: true }).waitFor();
    await drawer().getByText('The stock source owner must publish a complete sunaar.stock.v1 manifest for this showroom. This app cannot certify stock itself.', { exact: true }).waitFor();
    assert.equal(await addButton().isDisabled(), true, 'readiness ordering_enabled=false disables Add');
    const healthText = await drawer().getByLabel('Stock health', { exact: true }).innerText();
    assert.match(healthText, /^Stock verified · As of .+ IST · valid until .+ IST · last successful sync .+ IST · Source proof certified today$/);
    await drawer().getByText('Customer advance orders are not counted in incoming commitments', { exact: false }).waitFor();
    report.checks.push('drawer header uses the approved canvas title and subtitle',
        'readiness ordering_enabled=false disables Add with code and corrective action', 'IST health line with as-of, valid until and last successful sync', 'advance-order notice');

    // 4. Readiness is read again when the drawer reopens; a ready allowance adds pieces.
    readinessMode = 'enabled';
    let readinessCalls = calls.readiness;
    await closeDrawer(); await openDrawer();
    await drawer().getByRole('definition').filter({ hasText: /^10 pcs$/ }).waitFor();
    await addButton().and(page.locator(':not([disabled])')).waitFor();
    assert.ok(calls.readiness > readinessCalls, 'reopening the drawer reads readiness again');
    assert.equal(await bannerTitle(drawer(), /^Ordering disabled/).count(), 0);
    await openItem();
    await drawer().getByRole('textbox', { name: 'Pieces for Mapped Ring', exact: true }).fill('11');
    await addButton().click();
    /* Retired: pre-batch-18 design (the row error as role="alert"). The Anvatrix field shows the error under the
       input and marks it aria-invalid. */
    await drawer().locator('.ax-field-error').filter({ hasText: 'Current allowance is 10 pcs;' }).waitFor();
    assert.equal(await drawer().getByRole('textbox', { name: 'Pieces for Mapped Ring', exact: true }).getAttribute('aria-invalid'), 'true');
    assert.equal(await drawer().getByRole('textbox', { name: 'Pieces for Mapped Ring', exact: true }).evaluate(element => element === document.activeElement), true);
    await drawer().getByRole('textbox', { name: 'Pieces for Mapped Ring', exact: true }).fill('2');
    await addButton().click();
    /* D-Norm-coverage-to-order-t-11: the footer counts the vendors the selection spans (canvas 'Selected 12 pcs · 2 vendors'). */
    await drawer().getByText('Selected 2 pcs for this slab · 1 vendor', { exact: true }).waitFor();
    report.checks.push('footer names the selected pieces and the vendors they span');
    // An allowance that shrinks below the selection is called out, as in the approved design.
    allowance = 1; await refreshAs('ready');
    await drawer().getByText('2 pcs selected, but only 1 pcs can be ordered for this slab.', { exact: true }).waitFor();
    allowance = 10; await refreshAs('ready');
    await drawer().getByRole('definition').filter({ hasText: /^10 pcs$/ }).waitFor();
    report.checks.push('allowance rejects oversized selection', 'reopened drawer reads readiness again', 'selection above a shrunken allowance is called out');

    // 5. The cart disables Send while readiness says ordering is disabled.
    readinessMode = 'disabled';
    readinessCalls = calls.readiness;
    await drawer().getByRole('button', { name: 'Review cart · 2 pcs', exact: true }).click();
    await cartDrawer().waitFor();
    await bannerTitle(cartDrawer(), 'Ordering disabled for QA').waitFor();
    assert.ok(calls.readiness > readinessCalls, 'opening the cart reads readiness');
    const send = () => cartDrawer().getByRole('button', { name: /^Send order \(2 pcs\)$/ });
    assert.equal(await send().isDisabled(), true, 'Send is disabled when ordering_enabled=false');
    await cartDrawer().getByText('CAPACITY_SCOPE_STOCK_UNPUBLISHED', { exact: true }).waitFor();
    await cartDrawer().getByText('Send stays disabled until each reason below is resolved.', { exact: true }).waitFor();
    assert.equal(await cartDrawer().getByRole('button', { name: 'Resolve in Capacity Review', exact: true }).count(), 1);
    await noOverflow('Cart readiness overflow 1280');
    await page.setViewportSize({ width: 360, height: 900 });
    await noOverflow('Cart readiness overflow 360');
    assert.equal(await send().isDisabled(), true);
    await page.setViewportSize({ width: 1280, height: 900 });
    assert.equal(writes.length, 0, 'a disabled readiness sends nothing');
    await cartDrawer().getByRole('button', { name: 'Keep shopping', exact: true }).click();
    await cartDrawer().waitFor({ state: 'detached' });
    report.checks.push('cart Send disabled with readiness notice when ordering_enabled=false', 'cart readiness notice has no overflow at 360 and 1280');

    // 6. With readiness enabled, the mapped choice keeps its branch and sends one order.
    readinessMode = 'enabled';
    await openDrawer();
    await drawer().getByRole('button', { name: 'Review cart · 2 pcs', exact: true }).click();
    await cartDrawer().waitFor();
    await cartDrawer().getByRole('combobox', { name: 'Order branch', exact: false }).waitFor();
    assert.equal(await cartDrawer().getByRole('combobox', { name: 'Order branch', exact: false }).isDisabled(), true);
    await send().and(page.locator(':not([disabled])')).waitFor();
    assert.equal(await bannerTitle(cartDrawer(), /^Ordering disabled/).count(), 0);
    await send().click();
    await page.getByText('No items yet.', { exact: true }).waitFor();
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[0].body, { vendor_id: 2, items: [{ product_id: 3, quantity: 2 }], branch_id: '4' });
    assert.ok(writes[0].key?.length >= 8);
    report.checks.push('mapped choice preserves branch into shared cart', 'confirmed create/send clears the selected vendor cart');

    // 7. Phone layout (owner request 24-Sep-2026): the norms page with its showroom
    //    open, the slab form and the order drawer at 360 / 390 / 430 on a touch screen.
    const openNormsPage = async () => {
        await navigate(); await addSlabButton().waitFor();
        await page.locator('.norms-main-actions').getByRole('button', { name: 'Reload', exact: true }).waitFor();
        const toggle = page.locator('.mobile-branch-toggle:visible').first();
        await toggle.waitFor();
        if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
        await page.locator('.norms-mobile-view .mobile-norm-card').first().waitFor();
    };
    await sweepPhoneTouch(page, '/stock/norms/gold-plain', { results: report.phoneLayout, open: openNormsPage });
    await sweepPhoneTouch(page, 'slab form', { results: report.phoneLayout, checks: DIALOG_CHECKS, open: async () => {
        await navigate(); await addSlabButton().click();
        await page.getByLabel('Min (g)', { exact: false }).waitFor();
    } });
    await sweepPhoneTouch(page, 'norm order drawer', { results: report.phoneLayout, checks: DIALOG_CHECKS, open: async () => {
        await navigate(); await openDrawer();
        await drawer().getByRole('definition').filter({ hasText: /^10 pcs$/ }).waitFor();
        await openItem();
    } });
    assert.equal(writes.length, 2, 'the phone probe writes nothing');
    report.checks.push('phone layout probe on the norms page, the slab form and the order drawer at 360, 390 and 430');
    assert.deepEqual(report.errors, []);
} catch (error) {
    report.errors.push(error.message);
    if (currentPage && evidence) {
        await fs.mkdir(evidence, { recursive: true });
        await currentPage.screenshot({ path: path.join(evidence, 'norm-orders-failure.png'), fullPage: true }).catch(() => {});
    }
    throw error;
} finally {
    if (evidence) { await fs.mkdir(evidence, { recursive: true }); await fs.writeFile(path.join(evidence, 'norm-orders-browser.json'), JSON.stringify(report, null, 2)); }
    await browser.close();
}
console.log(JSON.stringify(report, null, 2));
