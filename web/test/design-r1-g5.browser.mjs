import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { clearStaleFailure } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { sweepPhoneLayout } from './helpers/mobile-probe.mjs';
import { DIALOG_CHECKS, settleAnimations } from './helpers/phone-touch.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));

/* DESIGN-R1-G5 rendered checks (approved design canvas deviations). Every /api
   call is answered here with synthetic data; any other origin is aborted, and
   the only write allowed is the shell's realtime ticket (answerLiveEvents).
     - t-3: text-variant buttons are box-less (no fill); Refresh allowance does
       not stretch across the drawer
     - t-4: each vendor item is one card named 'vendor · item' with its measure,
       tag and vendor pieces; the drawer never scrolls sideways at 1440 or 390;
       Pieces sits beside Add to cart (44px on a phone)
     - t-7: 6 + 4 pcs against an allowance cut to 8 shows the owner's notice in
       the cart and disables both vendors' Send until 2 pcs are removed; the
       drawer's Review cart stays enabled
       (review R1): a vendor group whose order slot holds an order that was
       already submitted (lost send response) is left out of that sum and its
       Send stays enabled; a draft_cart order is still counted
     - t-8: cart stepper controls name their item and are 44 x 44 at 390; on
       the staff catalog (/vendors/products) the in-cart stepper stays inside
       its card at 398 (narrowest two-column card), 480, 540, 600, 700 and 767,
       and the product drawer's footer stepper fits at 360
     - touch targets: on a phone (coarse pointer) the coverage pager, the
       drawer's Pieces / Add to cart and every stepper control are 44px
     - mobile-39-10: a list card's title outranks its meta
   Batch-18 anvatrix UI: the coverage table and the drawer table are RecordList
   cards (.ax-list-card) whose actions sit in the opened card body; phone
   checks run in a touch context, as a real phone reports a coarse pointer.
   The report is written only when SUNAAR_QA_EVIDENCE_DIR names a directory. */
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5472';
const evidence = process.env.SUNAAR_QA_EVIDENCE_DIR ? path.resolve(process.env.SUNAAR_QA_EVIDENCE_DIR) : null;
clearStaleFailure(evidence, 'design-r1-g5-failure.png');
const report = { fixtureOnly: true, checks: [], metrics: {}, errors: [], phoneLayout: [] };
const user = { id: 999993, account_type: 'staff', role: 'inventory', branch_ids: [4], full_name: 'Design QA Inventory' };
const branch = { id: 4, code: 'QA', name: 'Fixture Showroom', active_since: '2020-01-01' };
const startedAt = Date.now();
const iso = (minutes) => new Date(startedAt + minutes * 60000).toISOString();

const products = [{ id: 6, name: 'Rings', main_category: 'gold-plain', norm_type: 'product', slab_count: 1, norm_total: 100, actual_total: 70, is_active: true }];
const slabs = [{ id: 8, product_id: 6, min_weight: 4, max_weight: 6, avg_weight: 5 }];
const grid = { product: products[0], branches: [branch], slabs, values: { 8: { 4: 100 } }, actuals: { 8: { 4: 70 } }, coverage: { 4: true },
    actualMetrics: { 8: { 4: { pcs: 70, netWeight: 350 } } }, actualsTotals: { grand: { pcs: 70, netWeight: 350 }, byBranch: {}, bySlab: {} }, avgWeight: {}, sales3m: {} };
/* One coverage row, shaped as normCoverage.service buildRow() returns it. */
const coverageRow = { _key: '4:8', branch_id: 4, branch_code: 'QA', branch_name: 'Fixture Showroom', product_id: 6, product_name: 'Rings', slab_id: 8,
    slab: { min: 4, max: 6, upper_inclusive: false, basis: 'net_weight_g' }, norm_pcs: 100, norm_state: 'configured', stock_pcs: 70, stock_state: 'complete',
    stock_as_of: iso(-90), stock_valid_until: iso(600), active_commitment_pcs: 20, completed_unverified_pcs: 0, commitments_complete: true, physical_gap_pcs: 30,
    orderable_allowance_pcs: 10, blocking_code: null, blocking_message: null, over_norm_pcs: 0, matching_vendor_items: 2, data_health: 'ready', decision_state: 'ready',
    scope_id: 88, source_health: 'ready', source_coverage_state: 'complete', last_successful_sync: iso(-120) };
const sum = (value) => ({ sum: value, unknown_rows: 0 });
const coverageBody = () => ({ generated_at: iso(0), business_date: iso(0).slice(0, 10), main_category: 'gold-plain', unit: 'g', measurement_basis: 'net_weight_g',
    filters: { branch_ids: [4] }, branches: [{ ...branch, trading: true }], products: [{ id: 6, name: 'Rings' }], stock_as_of: iso(-90), coverage_warnings: [],
    totals: { rows: 1, open_for_ordering: 1, no_vendor_items: 0, exhausted: 0, over_norm_rows: 0, blocked_rows: 0,
        by_health: { ready: 1, blocked: 0, stale: 0, unreviewed: 0, norm_missing: 0, norm_zero: 0 }, by_blocking_code: {},
        norm_pcs: sum(100), stock_pcs: sum(70), active_commitment_pcs: sum(20), completed_unverified_pcs: sum(0), physical_gap_pcs: sum(30),
        orderable_allowance_pcs: sum(10), over_norm_pcs: sum(0) },
    page: 1, perPage: 15, total: 1, pages: 1, rows: [coverageRow] });

let allowance = 10;
/* DESIGN-R1-G5-FU5: while this is on, the capacity read answers without a
   scope_id, so NormOrderDrawer's rememberNormScope effect never fires and no
   scope→slab entry is written — neither to storage nor to the module's
   in-memory copy. It is turned off again before the CART reads the same
   endpoint, because the cart needs the real scope_id to match its allowance
   to the scope. The cart can then only learn the SLAB from the cart line. */
let hideScopeId = false;
const vendorItems = [
    { id: 301, vendor_id: 21, vendor_name: 'Sample Vendor One', name: 'Ring RG-4471', vendor_tag_id: 'RG-4471', master_category: 'gold-plain', net_weight: '4.620', diamond_carat: null, stock_pcs: 14, available_pcs: 14, primary_photo_url: null },
    { id: 302, vendor_id: 22, vendor_name: 'Sample Vendor Two', name: 'Ring SV-208', vendor_tag_id: 'SV-208', master_category: 'gold-plain', net_weight: '5.100', diamond_carat: null, stock_pcs: 9, available_pcs: 9, primary_photo_url: null },
];
const calls = { normOptions: 0, slotOrder: 0 };
const normVendors = () => ({ ready: true, state: allowance === 0 ? 'exhausted' : 'ready', blocked: null,
    capacity: { scope_id: hideScopeId ? null : 88, norm: 100, stock: 70, commitments: 100 - 70 - allowance, allowance, over_norm: 0, stock_as_of: iso(-90), stock_valid_until: iso(600), stock_source_reference: 'QA-1' },
    health: { state: 'ready', as_of: iso(-90), valid_until: iso(600), snapshot_date: iso(0).slice(0, 10), source_reference: 'QA-1', last_successful_sync: iso(-120), coverage_state: 'complete' },
    excluded: { unmapped: 0, mapping_retired: 0, vendor_inactive: 0, not_approved: 0, zero_vendor_stock: 0, vendor_pieces_on_open_orders: 0, measurement_invalid: 0, slab_ambiguous: 0 },
    stock_basis: { basis: 'on_hand_all_tags', reserved_pcs: 0, in_transit_pcs: 0 },
    norm: { slab_id: 8, product_id: 6, product_name: 'Rings', min_weight: '4.000', max_weight: '6.000', upper_inclusive: false, measurement_basis: 'net_weight_g' },
    branch: { id: 4, code: 'QA' }, products: vendorItems, pagination: { page: 1, perPage: 15, total: 2, pages: 1 } });
const readiness = () => ({ read_only: true, generated_at: iso(0), snapshot_date: iso(0).slice(0, 10), certification: 'sunaar.stock.v1', ordering_enabled: true,
    active_mappings: 2, unattributed_legacy_orders: 0,
    branches: [{ branch_id: 4, code: 'QA', name: 'Fixture Showroom', active_since: '2020-01-01', proof: { state: 'complete', complete: true, pieces: 70, as_of: iso(-90), valid_until: iso(600) },
        reviewed_scopes: 1, active_scopes: 1, review_required_scopes: 0, fresh_complete_scopes: 1, missing_norm_scopes: 0, unreviewed_norm_slabs: 0,
        legacy_unreconciled_orders: 0, outstanding_commitment_pcs: 20, commitments_complete: true, ordering_enabled: true, warnings: [], blocking: [] }],
    not_trading_branches: [] });

/* The order an earlier Send left in vendor 22's order slot (review R1). */
const slotOrder = { id: 9001, order_no: 'QA-9001', status: 'pending_approval' };
/* Staff catalog cards (/vendors/products) for the phone stepper checks. */
const catalogRow = (id, name) => ({ id, vendor_id: 21, vendor_name: 'Sample Vendor One', name, vendor_tag_id: `TAG-${id}`, master_category: 'gold-plain',
    status: 'approved', net_weight: '4.620', gross_weight: '4.900', diamond_carat: null, stock_pcs: 9, available_pcs: 9, open_order_pcs: 0,
    primary_photo_url: null, created_at: iso(-600), updated_at: iso(-600) });
const catalogRows = [catalogRow(401, 'Ring RG-4471'), catalogRow(402, 'Ring SV-208'), catalogRow(403, 'Chain CH-11'), catalogRow(404, 'Bangle BG-9')];

const writes = [];
const answerApi = async (route) => {
    const req = route.request(), url = new URL(req.url());
    if (!url.pathname.startsWith('/api/')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
    const live = answerLiveEvents(route); if (live) return live;
    if (req.method() !== 'GET') { writes.push({ method: req.method(), path: url.pathname }); return route.fulfill({ status: 409, json: { message: 'This fixture refuses writes.' } }); }
    const p = url.pathname;
    if (p === '/api/auth/me') return route.fulfill({ json: { user } });
    if (p === '/api/org/branches/lookup') return route.fulfill({ json: { branches: [branch] } });
    if (p === '/api/org/norms/products') return route.fulfill({ json: { products } });
    if (p === '/api/org/norms/products/6/grid') return route.fulfill({ json: grid });
    if (p === '/api/org/norms/product-suggestions') return route.fulfill({ json: { suggestions: [] } });
    if (p === '/api/stock/norm-coverage') return route.fulfill({ json: coverageBody() });
    if (['/api/vendors/orders/capacity/readiness', '/api/vendors/orders/capacity/readiness/mine'].includes(p)) return route.fulfill({ json: readiness() });
    if (p === '/api/vendors/orders/capacity/norms/8/vendors') { calls.normOptions += 1; return route.fulfill({ json: normVendors() }); }
    if (p === `/api/vendors/orders/${slotOrder.id}`) { calls.slotOrder += 1; return route.fulfill({ json: { data: { ...slotOrder } } }); }
    if (p === '/api/vendors/products') return route.fulfill({ json: { data: catalogRows, applied_statuses: ['approved'], applied_sort: null, summary: null,
        pagination: { page: 1, pages: 1, total: catalogRows.length, perPage: 24 } } });
    const productDetail = p.match(/^\/api\/vendors\/products\/(\d+)$/);
    if (productDetail) return route.fulfill({ json: { data: { ...catalogRows.find((row) => row.id === Number(productDetail[1])), photos: [] } } });
    return route.fulfill({ json: { rows: [], data: [], resources: [], pagination: { page: 1, pages: 0, total: 0, perPage: 15 } } });
};
const signIn = (u) => { localStorage.setItem('sunaar.token', 'isolated-design-r1-g5'); localStorage.setItem('sunaar.user', JSON.stringify(u)); };
await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let currentPage;
try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    await context.addInitScript(signIn, user);
    await context.route('**/*', answerApi);
    let page = currentPage = await context.newPage();
    page.setDefaultTimeout(30000);
    page.on('pageerror', (error) => report.errors.push(error.message));
    const coverage = () => page.locator('#norm-coverage');
    const drawer = () => page.getByRole('dialog', { name: /^Order from norm · / });
    const cart = () => page.getByRole('dialog', { name: 'Your cart', exact: true });
    /* The coverage row is a RecordList card; its Order action sits in the
       card body, so the card is opened first. */
    const coverageCard = () => coverage().locator('.ax-list-card').filter({ hasText: 'Rings' }).filter({ hasText: 'QA · 4.000 to under 6.000 g' });
    const openCard = async (card) => {
        const head = card.locator('.ax-list-head').first();
        if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
    };
    const orderButton = () => coverageCard().getByRole('button', { name: 'Order', exact: true });
    const open = async () => {
        await page.goto(`${base}/stock/norm-coverage/gold-plain`, { waitUntil: 'domcontentloaded', timeout: 90000 });
        await coverageCard().first().waitFor({ timeout: 90000 });
        await openCard(coverageCard().first());
        await orderButton().first().waitFor({ timeout: 90000 });
    };
    /* One vendor item card in the drawer, opened so its Pieces / Add to cart show. */
    const itemCard = (name) => drawer().locator('.ax-list-card').filter({ hasText: name });
    const openItem = async (name) => { await openCard(itemCard(name).first()); await itemCard(name).first().getByRole('button', { name: 'Add to cart', exact: true }).waitFor(); };
    const openDrawer = async () => {
        await orderButton().first().scrollIntoViewIfNeeded();
        await orderButton().first().click();
        await drawer().waitFor();
        await drawer().getByText('Sample Vendor One · Ring RG-4471', { exact: true }).first().waitFor();
    };
    const rect = (locator) => locator.evaluate((element) => { const r = element.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, width: r.width, height: r.height }; });
    /* Drawers slide in; wait until the dialog sits inside the viewport, then
       (with an evidence folder) keep a screenshot of it. */
    const settled = async (dialog, name) => {
        await page.waitForFunction((element) => { const r = element.getBoundingClientRect(); return r.left >= -1 && r.right <= innerWidth + 1; },
            await dialog.elementHandle(), { timeout: 5000 });
        await page.waitForTimeout(300);
        if (evidence) { await fs.mkdir(evidence, { recursive: true }); await page.screenshot({ path: path.join(evidence, name) }); }
    };
    const refreshAllowance = async () => {
        const before = calls.normOptions;
        await drawer().getByRole('button', { name: 'Refresh allowance', exact: true }).click();
        while (calls.normOptions === before) await page.waitForTimeout(25);
    };

    // ─── 1440 ────────────────────────────────────────────────────────────
    await open();
    // t-3: the coverage row action is a box-less (ghost) button.
    const rowAction = await orderButton().first().evaluate((element) => { const s = getComputedStyle(element); return { bg: s.backgroundColor, color: s.color, border: s.borderTopWidth }; });
    assert.equal(rowAction.bg, 'rgba(0, 0, 0, 0)', 'coverage Order action has no fill');
    // Retired: pre-batch-18 design (text actions in the gold --color-accent-hover).
    report.metrics.rowAction = rowAction;

    // Retired: pre-batch-18 design (44px section toggle, row expand and pager buttons at 1440 for a mouse; the phone targets are checked at 390 below).
    // Retired: pre-batch-18 design (the canvas-white EntityToolbar and the ice selected vendor card with an ink bar).

    // t-4 and t-3 in the drawer.
    await openDrawer();
    await settled(drawer(), 'design-r1-g5-drawer-1440.png');
    /* t-4: one card per vendor item, titled 'vendor · item', with the
       measure, tag and vendor pieces beside it. */
    assert.equal((await itemCard('Ring RG-4471').first().locator('.ax-list-title').innerText()).trim(), 'Sample Vendor One · Ring RG-4471');
    await drawer().getByText('4.620 g net · RG-4471 · vendor has 14 pcs', { exact: true }).first().waitFor();
    await drawer().getByText('5.100 g net · SV-208 · vendor has 9 pcs', { exact: true }).first().waitFor();
    const tableScroll = await drawer().locator('.ax-drawer-body').evaluate((element) => [element.scrollWidth, element.clientWidth]);
    assert.ok(tableScroll[0] <= tableScroll[1], `drawer body scrolls sideways at 1440: ${tableScroll}`);
    await openItem('Ring RG-4471');
    const piecesField = drawer().getByRole('textbox', { name: 'Pieces for Ring RG-4471', exact: true });
    const firstRow = itemCard('Ring RG-4471').first();
    const fieldShell = await rect(piecesField);
    const addRect = await rect(firstRow.getByRole('button', { name: 'Add to cart', exact: true }));
    assert.ok(Math.abs(fieldShell.bottom - addRect.bottom) <= 2, 'Pieces and Add to cart share one row');
    const rowHeight = (await rect(firstRow)).height;
    const refresh = drawer().getByRole('button', { name: 'Refresh allowance', exact: true });
    const refreshStyle = await refresh.evaluate((element) => { const s = getComputedStyle(element); return { bg: s.backgroundColor, color: s.color }; });
    const refreshWidth = (await rect(refresh)).width;
    const bodyWidth = (await rect(drawer().locator('.ax-drawer-body'))).width;
    assert.equal(refreshStyle.bg, 'rgba(0, 0, 0, 0)', 'Refresh allowance has no fill');
    assert.ok(refreshWidth < bodyWidth / 2, `Refresh allowance is ${refreshWidth}px of a ${bodyWidth}px drawer`);
    report.metrics.drawer1440 = { tableScroll, rowHeight, fieldShell, addRect, refreshWidth, bodyWidth };
    report.checks.push('text buttons are box-less', 'Refresh allowance does not stretch', 'one card per vendor item with measure, tag and vendor pieces',
        'drawer has no sideways scroll at 1440', 'Pieces and Add to cart side by side');

    // t-7: 6 + 4 pcs, then the allowance falls to 8.
    await piecesField.fill('6');
    await firstRow.getByRole('button', { name: 'Add to cart', exact: true }).click();
    /* D-Norm-coverage-to-order-t-11 added the vendor count to this footer line
       ("Selected 6 pcs for this slab · 1 vendor"), so it is matched by prefix
       now instead of exactly (CLEANUP-SWEEP). */
    await drawer().getByText(/^Selected 6 pcs for this slab · 1 vendor$/).waitFor();
    await openItem('Ring SV-208');
    await drawer().getByRole('textbox', { name: 'Pieces for Ring SV-208', exact: true }).fill('4');
    await itemCard('Ring SV-208').first().getByRole('button', { name: 'Add to cart', exact: true }).click();
    await drawer().getByText(/^Selected 10 pcs for this slab · \d+ vendors?$/).waitFor();
    allowance = 8;
    await refreshAllowance();
    await drawer().getByText('10 pcs selected, but only 8 pcs can be ordered for this slab.', { exact: true }).waitFor();
    const reviewCart = drawer().getByRole('button', { name: 'Review cart · 10 pcs', exact: true });
    assert.equal(await reviewCart.isDisabled(), false, 'Review cart stays enabled over the cap');
    await reviewCart.click();
    await cart().waitFor();
    const capNotice = cart().getByRole('alert').filter({ hasText: '10 pcs selected, but only 8 pcs can be ordered for Rings 4.000 to under 6.000 g.' });
    await capNotice.waitFor();
    assert.equal((await capNotice.innerText()).replace(/\s+/g, ' ').trim(),
        '10 pcs selected, but only 8 pcs can be ordered for Rings 4.000 to under 6.000 g. Remove 2 pcs. Nothing has been placed.');
    await settled(cart(), 'design-r1-g5-cart-over-cap-1440.png');
    const sendSix = cart().getByRole('button', { name: 'Send order (6 pcs)', exact: true });
    const sendFour = cart().getByRole('button', { name: 'Send order (4 pcs)', exact: true });
    assert.equal(await sendSix.isDisabled(), true, 'Send is disabled for the first vendor holding the scope');
    assert.equal(await sendFour.isDisabled(), true, 'Send is disabled for the second vendor holding the scope');

    /* DESIGN-R1-G5-FU5: the cap check reads the slab off the cart line, not
       out of normCartScopes.js browser storage. Clearing that key and reloading
       leaves the lines (they are in the cart key) with no stored scope→slab
       entry and no in-memory copy, and the over-cap block must survive it. */
    const clearedScopes = await page.evaluate(() => {
        const keys = Object.keys(localStorage).filter((key) => key.endsWith('.norm-scopes'));
        for (const key of keys) localStorage.removeItem(key);
        return keys.length;
    });
    assert.ok(clearedScopes >= 1, 'the norm-scope entries were there to clear');
    hideScopeId = true;
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 90000 });
    await coverageCard().first().waitFor({ timeout: 90000 });
    await openCard(coverageCard().first());
    await openDrawer();
    const scopeKeys = () => page.evaluate(() => Object.keys(localStorage).filter((key) => key.endsWith('.norm-scopes')).length);
    assert.equal(await scopeKeys(), 0, 'the drawer wrote no scope→slab entry, so nothing but the line knows the slab');
    hideScopeId = false;
    await drawer().getByRole('button', { name: 'Review cart · 10 pcs', exact: true }).click();
    await cart().waitFor();
    await cart().getByRole('alert').filter({ hasText: '10 pcs selected, but only 8 pcs can be ordered for Rings 4.000 to under 6.000 g.' }).waitFor();
    assert.equal(await cart().getByRole('button', { name: 'Send order (6 pcs)', exact: true }).isDisabled(), true,
        'still blocked with no stored slab: the line carries it');
    assert.equal(await cart().getByRole('button', { name: 'Send order (4 pcs)', exact: true }).isDisabled(), true,
        'and so is the second vendor group');
    assert.equal(await scopeKeys(), 0, 'and no scope→slab entry appeared while the cart was checking');
    const slabOnLines = await page.evaluate(() => {
        const key = Object.keys(localStorage).find((name) => name.startsWith('sunaar.vendor.cart.v2.') && !name.endsWith('.norm-scopes'));
        const saved = JSON.parse(localStorage.getItem(key) || '{}');
        return Object.values(saved).map((entry) => entry?.product?.norm_slab_id ?? null);
    });
    report.metrics.cartLineSlabIds = slabOnLines;
    assert.deepEqual(slabOnLines, [8, 8], 'both saved cart lines carry the norm slab');
    report.checks.push('the over-cap block needs no norm-scope store: the slab travels on the cart line');

    // t-7 (review R1): a lost send response. Vendor 22's order slot holds order
    // 9001. Once that order has left draft_cart, its 4 pcs are already inside the
    // refreshed allowance: the cart counts only the other 6 pcs and blocks
    // neither Send, so the safe replay stays possible. A draft_cart order is
    // still counted.
    const slotKey = `sunaar.order-request:${user.account_type}:${user.id}:22`;
    const reopenCart = async (pcs) => {
        await cart().getByRole('button', { name: 'Keep shopping', exact: true }).click();
        await cart().waitFor({ state: 'detached' });
        await openDrawer();
        await drawer().getByRole('button', { name: `Review cart · ${pcs} pcs`, exact: true }).click();
        await cart().waitFor();
    };
    const enabled = (locator) => locator.and(page.locator(':not([disabled])')).waitFor();
    await page.evaluate(([key, orderId, orderNo]) => sessionStorage.setItem(key, JSON.stringify({ fingerprint: 'fixture', key: 'fixture-request', orderId, orderNo })),
        [slotKey, slotOrder.id, slotOrder.order_no]);
    const slotReads = calls.slotOrder;
    await reopenCart(10);
    await enabled(sendSix);
    await enabled(sendFour);
    assert.ok(calls.slotOrder > slotReads, 'the cart read the slot order back');
    assert.equal(await cart().getByRole('alert').filter({ hasText: 'pcs can be ordered for Rings' }).count(), 0, 'a submitted order is not counted twice');
    slotOrder.status = 'draft_cart';
    await reopenCart(10);
    await capNotice.waitFor();
    assert.equal(await sendSix.isDisabled(), true, 'a draft_cart order is still counted: Send stays blocked');
    assert.equal(await sendFour.isDisabled(), true, 'a draft_cart order is still counted: Send stays blocked (slot vendor)');
    await page.evaluate((key) => sessionStorage.removeItem(key), slotKey);
    report.checks.push('a vendor whose order was already submitted is left out of the norm-cap sum; a draft_cart order still counts');

    // t-8: every stepper control names its item.
    for (const [role, name] of [['group', 'Pieces of Ring RG-4471'], ['button', 'Fewer pieces of Ring RG-4471'], ['spinbutton', 'Pieces of Ring RG-4471'],
        ['button', 'More pieces of Ring RG-4471'], ['button', 'Remove Ring RG-4471'], ['button', 'Remove Ring SV-208']]) {
        assert.equal(await cart().getByRole(role, { name, exact: true }).count(), 1, `${role} "${name}"`);
    }
    await cart().getByRole('button', { name: 'Fewer pieces of Ring RG-4471', exact: true }).click();
    await cart().getByRole('button', { name: 'Send order (5 pcs)', exact: true }).waitFor();
    assert.equal(await cart().getByRole('alert').filter({ hasText: '9 pcs selected, but only 8 pcs' }).count(), 1, 'the notice follows the selection');
    await cart().getByRole('button', { name: 'Fewer pieces of Ring RG-4471', exact: true }).click();
    await cart().getByRole('button', { name: 'Send order (4 pcs)', exact: true }).first().waitFor();
    await cart().getByRole('alert').filter({ hasText: 'pcs can be ordered for Rings' }).waitFor({ state: 'detached' });
    const sends = cart().getByRole('button', { name: /^Send order \(4 pcs\)$/ });
    assert.equal(await sends.count(), 2);
    await sends.nth(0).and(page.locator(':not([disabled])')).waitFor();
    await sends.nth(1).and(page.locator(':not([disabled])')).waitFor();
    report.checks.push('cart shows the owner norm-cap notice and disables Send for both vendors', 'removing the extra pieces clears the block',
        'drawer Review cart stays enabled over the cap', 'stepper controls name their item');
    await cart().getByRole('button', { name: 'Keep shopping', exact: true }).click();
    await cart().waitFor({ state: 'detached' });

    // ─── 390 phone: a touch context carrying the same saved cart ──────────
    const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, storageState: await context.storageState() });
    await phoneContext.addInitScript(signIn, user);
    await phoneContext.route('**/*', answerApi);
    page = currentPage = await phoneContext.newPage();
    page.setDefaultTimeout(30000);
    page.on('pageerror', (error) => report.errors.push(error.message));
    await open();
    const rowType = await coverageCard().first().evaluate((card) => {
        const size = (selector) => parseFloat(getComputedStyle(card.querySelector(selector)).fontSize);
        return { title: size('.ax-list-title'), meta: size('.ax-list-meta') };
    });
    assert.ok(rowType.title > rowType.meta, `list card title ${rowType.title}px outranks meta ${rowType.meta}px`);
    // Retired: pre-batch-18 design (13px MobileDataCard dt / dd field rows).
    const pagerSteps = await coverage().locator('.ax-pager-step').evaluateAll((elements) => elements.map((element) => { const r = element.getBoundingClientRect(); return [r.width, r.height]; }));
    assert.ok(pagerSteps.length >= 2, 'the coverage pager is rendered');
    for (const [w, h] of pagerSteps) assert.ok(w >= 44 && h >= 44, `coverage pager button is ${w} x ${h} at 390`);
    report.metrics.mobileCard390 = { ...rowType, pagerSteps };
    /* Phone layout (owner request 24-Sep-2026), on this touch screen: the
       coverage screen with a slab card open, then the norm order drawer with a
       vendor item open, at 360 / 390 / 430. */
    await sweepPhoneLayout(page, '/stock/norm-coverage/gold-plain', { results: report.phoneLayout, open });
    await sweepPhoneLayout(page, 'norm order drawer', { results: report.phoneLayout, checks: DIALOG_CHECKS, open: async () => {
        await open(); await openDrawer(); await openItem('Ring RG-4471');
        await settleAnimations(page);
    } });
    await page.setViewportSize({ width: 390, height: 844 });
    await open();
    await openDrawer();
    const drawerOverflow = await drawer().evaluate((dialog) => ({
        page: document.documentElement.scrollWidth - innerWidth,
        body: [...dialog.querySelectorAll('.ax-drawer-body, .ax-list')].map((element) => element.scrollWidth - element.clientWidth),
    }));
    assert.ok(drawerOverflow.page <= 0, `page overflow ${drawerOverflow.page}px at 390`);
    for (const extra of drawerOverflow.body) assert.ok(extra <= 0, `drawer content scrolls sideways by ${extra}px at 390`);
    await settled(drawer(), 'design-r1-g5-drawer-390.png');
    const card = itemCard('Ring RG-4471').first();
    assert.equal((await card.locator('.ax-list-title').innerText()).trim(), 'Sample Vendor One · Ring RG-4471');
    assert.equal((await card.locator('.ax-list-meta').innerText()).trim(), '4.620 g net · RG-4471 · vendor has 14 pcs');
    await openItem('Ring RG-4471');
    const mobileShell = await rect(card.getByRole('textbox', { name: 'Pieces for Ring RG-4471', exact: true }));
    const mobileAdd = await rect(card.getByRole('button', { name: 'Add to cart', exact: true }));
    assert.ok(mobileShell.height >= 44 && mobileAdd.height >= 44, `Pieces ${mobileShell.height}px and Add to cart ${mobileAdd.height}px are 44px at 390`);
    assert.ok(Math.abs(mobileShell.bottom - mobileAdd.bottom) <= 2 || mobileAdd.top >= mobileShell.bottom - 1, 'Pieces and Add to cart stay together at 390');
    report.metrics.drawer390 = { drawerOverflow, mobileShell, mobileAdd };

    await drawer().getByRole('button', { name: 'Review cart · 8 pcs', exact: true }).click();
    await cart().waitFor();
    await cart().getByRole('button', { name: 'Fewer pieces of Ring RG-4471', exact: true }).waitFor();
    await settled(cart(), 'design-r1-g5-cart-390.png');
    await sweepPhoneLayout(page, 'cart drawer', { results: report.phoneLayout, checks: DIALOG_CHECKS, open: () => settleAnimations(page) });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    const stepper = await cart().locator('.cart-line').first().evaluate((line) => [...line.querySelectorAll('.qty-stepper__btn, .qty-stepper__input, .qty-stepper__remove')]
        .map((element) => { const r = element.getBoundingClientRect(); return { label: element.getAttribute('aria-label'), w: Math.round(r.width), h: Math.round(r.height) }; }));
    for (const control of stepper) assert.ok(control.w >= 44 && control.h >= 44, `${control.label} is ${control.w} x ${control.h} at 390`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'cart has no page overflow at 390');
    report.metrics.stepper390 = stepper;
    report.checks.push('list card title outranks meta and the pager is 44px at 390', 'drawer has no sideways scroll at 390', 'cart stepper controls are 44 x 44 at 390');
    await phoneContext.close();

    // ─── Staff catalog on phones (t-8, review R1) and the vendor KPI tile (tokens-7) ───
    // A fresh context, so the catalog starts with an empty cart.
    const catalogContext = await browser.newContext({ viewport: { width: 398, height: 900 }, isMobile: true, hasTouch: true });
    await catalogContext.addInitScript(signIn, user);
    await catalogContext.route('**/*', answerApi);
    const catalog = currentPage = await catalogContext.newPage();
    catalog.setDefaultTimeout(30000);
    catalog.on('pageerror', (error) => report.errors.push(error.message));
    await catalog.goto(`${base}/vendors/products`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    const catalogCard = catalog.locator('article.ax-card', { hasText: 'Ring RG-4471' }).first();
    await catalogCard.waitFor({ timeout: 90000 });
    /* Phone layout (owner request 24-Sep-2026): the staff catalog at 360 / 390 / 430. */
    await sweepPhoneLayout(catalog, '/vendors/products', { results: report.phoneLayout, open: async () => {
        await catalog.goto(`${base}/vendors/products`, { waitUntil: 'domcontentloaded', timeout: 90000 });
        await catalogCard.waitFor({ timeout: 90000 });
    } });
    await catalog.setViewportSize({ width: 398, height: 900 });
    await catalogCard.getByRole('button', { name: 'Add to cart', exact: true }).click();
    await catalogCard.locator('.qty-stepper').waitFor();
    const catalogFit = {};
    /* 398 gives the narrowest two-column card (164px, 138px inside); 480-700
       are two- and three-column cards; 767 is the last phone width. */
    for (const width of [398, 480, 540, 600, 700, 767]) {
        await catalog.setViewportSize({ width, height: 900 });
        await catalog.waitForTimeout(150);
        const fit = await catalogCard.evaluate((card) => {
            const actions = card.querySelector('.vp-card__actions');
            const box = actions.getBoundingClientRect(), cardBox = card.getBoundingClientRect();
            const controls = [...actions.querySelectorAll('.qty-stepper__btn, .qty-stepper__input, .qty-stepper__remove')].map((element) => {
                const r = element.getBoundingClientRect();
                return { name: element.getAttribute('aria-label'), w: Math.round(r.width), h: Math.round(r.height),
                    inside: r.left >= box.left - 0.5 && r.right <= box.right + 0.5 && r.right <= cardBox.right + 0.5 };
            });
            return { scroll: [actions.scrollWidth, actions.clientWidth], card: Math.round(cardBox.width), controls, page: document.documentElement.scrollWidth - innerWidth };
        });
        assert.ok(fit.scroll[0] <= fit.scroll[1], `catalog card actions scroll sideways at ${width}: ${fit.scroll}`);
        assert.equal(fit.controls.length, 4, `four stepper controls at ${width}`);
        for (const control of fit.controls) {
            assert.ok(control.inside, `${control.name} is clipped out of the ${fit.card}px card at ${width}`);
            assert.ok(control.w >= 44 && control.h >= 44, `${control.name} is ${control.w} x ${control.h} at ${width}`);
        }
        assert.ok(fit.page <= 0, `page overflow ${fit.page}px at ${width}`);
        catalogFit[width] = { card: fit.card, scroll: fit.scroll };
        if (width === 398 && evidence) { await fs.mkdir(evidence, { recursive: true }); await catalog.screenshot({ path: path.join(evidence, 'design-r1-g5-catalog-398.png') }); }
    }
    assert.ok(Math.min(...Object.values(catalogFit).map((fit) => fit.card)) < 186 + 26, 'a card narrower than Details plus the stepper group was measured');

    // The product drawer's footer stepper fits a 360 phone.
    await catalog.setViewportSize({ width: 360, height: 800 });
    await catalogCard.getByRole('button', { name: 'Details', exact: true }).click();
    const productDrawer = catalog.getByRole('dialog').filter({ has: catalog.locator('.ax-drawer-foot .qty-stepper') });
    await productDrawer.waitFor();
    await catalog.waitForFunction((element) => { const r = element.getBoundingClientRect(); return r.left >= -1 && r.right <= innerWidth + 1; },
        await productDrawer.elementHandle(), { timeout: 5000 });
    const footFit = await productDrawer.locator('.ax-drawer-foot').evaluate((foot) => {
        const box = foot.getBoundingClientRect();
        return { scroll: [foot.scrollWidth, foot.clientWidth], page: document.documentElement.scrollWidth - innerWidth,
            controls: [...foot.querySelectorAll('.qty-stepper__btn, .qty-stepper__input, .qty-stepper__remove')].map((element) => {
                const r = element.getBoundingClientRect();
                return { w: Math.round(r.width), h: Math.round(r.height), inside: r.left >= box.left - 0.5 && r.right <= box.right + 0.5 };
            }) };
    });
    assert.ok(footFit.scroll[0] <= footFit.scroll[1], `product drawer footer scrolls sideways at 360: ${footFit.scroll}`);
    assert.equal(footFit.controls.length, 4);
    for (const control of footFit.controls) assert.ok(control.inside && control.w >= 44 && control.h >= 44, `drawer stepper control ${JSON.stringify(control)} at 360`);
    assert.ok(footFit.page <= 0, `page overflow ${footFit.page}px with the product drawer at 360`);
    await sweepPhoneLayout(catalog, 'catalog product drawer', { results: report.phoneLayout, checks: DIALOG_CHECKS, open: () => settleAnimations(catalog) });

    // Retired: pre-batch-18 design (the selected vendor SelectableKpi tile in ice with an ink bar).
    report.metrics.catalog = { fit: catalogFit, drawerFoot360: footFit };
    report.checks.push('catalog in-cart stepper stays inside its card at 398, 480, 540, 600, 700 and 767', 'product drawer footer stepper fits at 360');
    await catalogContext.close();
    currentPage = page;

    assert.deepEqual(writes, [], 'the fixture made no write besides the realtime ticket');
    assert.deepEqual(report.errors, []);
} catch (error) {
    report.errors.push(error.message);
    if (currentPage && evidence) {
        await fs.mkdir(evidence, { recursive: true });
        await currentPage.screenshot({ path: path.join(evidence, 'design-r1-g5-failure.png'), fullPage: true }).catch(() => {});
    }
    throw error;
} finally {
    if (evidence) { await fs.mkdir(evidence, { recursive: true }); await fs.writeFile(path.join(evidence, 'design-r1-g5-browser.json'), JSON.stringify(report, null, 2)); }
    await browser.close();
}
console.log(JSON.stringify(report, null, 2));
