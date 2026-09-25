import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { DIALOG_CHECKS, sweepPhoneTouch } from './helpers/phone-touch.mjs';
import { clearStaleFailure } from './helpers/evidenceDir.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));

/* Norm coverage screen (design D-Norm-coverage-to-order-t-1, -2, -5, -6, -9).
   Every /api call is answered here with synthetic data; any other origin is
   aborted, and every write except the realtime ticket POST is recorded and
   must stay zero.
     - /stock/norm-coverage opens Gold plain; the page h1 is "Norm coverage ·
       Gold plain"; the Stock menu lists "Norm Coverage" (current on every
       category); the section title is a level-2 heading; a Category filter
       comes first and changes the route; RSOs ('user') are refused.
     - the desktop table has the canvas's six columns; slab text stays on one
       line; Unknown reads muted; at 1280 and 1440 nothing scrolls sideways
       and every status chip sits left of the sticky actions cell.
       (Batch 18: the table is now one card per slab; see the Retired notes.)
     - interim completeness is a warning chip beside "Stock fetched … IST"
       (never "verified"); other warnings stay banners; the slab rule and the
       formula are plain muted notes.
     - while loading and after a failed load there is no "Records: 0", the
       error text is the server's, and the Showroom filter keeps the viewer's
       showroom label.
     - the product norms page links to the screen instead of embedding it.
   The report is written only when SUNAAR_QA_EVIDENCE_DIR names a directory. */
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const evidence = process.env.SUNAAR_QA_EVIDENCE_DIR ? path.resolve(process.env.SUNAAR_QA_EVIDENCE_DIR) : null;
clearStaleFailure(evidence, 'norm-coverage-page-failure.png');
await assertFixtureServer(base);

const report = { fixtureOnly: true, checks: [], errors: [], phoneLayout: [] };
const inventory = { id: 999992, account_type: 'staff', role: 'inventory', branch_ids: [4], full_name: 'Coverage QA Inventory' };
const admin = { id: 999993, account_type: 'admin', role: 'super_admin', branch_ids: [], full_name: 'Coverage QA Admin' };
const rso = { id: 999994, account_type: 'staff', role: 'user', branch_ids: [4], full_name: 'Coverage QA RSO' };
const branch = { id: 4, code: 'N18', name: 'Showroom N18', active_since: '2026-08-15' };
const branch2 = { id: 5, code: 'QA2', name: 'Second Fixture Showroom', active_since: '2020-01-01' };
const startedAt = Date.now();
const iso = (minutes) => new Date(startedAt + minutes * 60000).toISOString();

const products = [
    { id: 6, name: 'Rings', main_category: 'gold-plain', norm_type: 'product', slab_count: 3, norm_total: 200, actual_total: 152, is_active: true },
    { id: 12, name: 'Bangles', main_category: 'gold-plain', norm_type: 'product', slab_count: 1, norm_total: 24, actual_total: 18, is_active: true },
];
const slab = { id: 7, product_id: 6, min_weight: 2, max_weight: 4, avg_weight: 3.1 };
const grid = { product: products[0], branches: [branch], slabs: [slab], values: { 7: { 4: 60 } }, actuals: { 7: { 4: 44 } }, coverage: { 4: true },
    actualMetrics: { 7: { 4: { pcs: 44, netWeight: 136.4 } } }, actualsTotals: { grand: { pcs: 44, netWeight: 136.4 }, byBranch: {}, bySlab: {} }, avgWeight: {}, sales3m: {} };

/* Coverage rows mirror normCoverage.service buildRow(). */
const row = (o) => ({
    _key: `${o.branch?.id || 4}:${o.slab_id}`, branch_id: o.branch?.id || 4, branch_code: o.branch?.code || 'N18', branch_name: o.branch?.name || 'Showroom N18',
    product_id: o.product_id, product_name: o.product_name,
    slab_id: o.slab_id, slab: { min: o.min, max: o.max, upper_inclusive: !!o.top, basis: o.basis || 'net_weight_g' },
    norm_pcs: o.norm, norm_state: o.norm == null ? 'missing' : o.norm === 0 ? 'zero' : 'configured',
    stock_pcs: o.stock, stock_state: o.stock == null ? (o.stock_state || 'stale') : 'complete', stock_as_of: o.stock == null ? null : iso(-190),
    stock_valid_until: o.stock == null ? null : iso(600), active_commitment_pcs: o.incoming, completed_unverified_pcs: o.unverified ?? 0,
    commitments_complete: o.incoming == null ? null : true,
    physical_gap_pcs: o.norm != null && o.stock != null ? Math.max(0, o.norm - o.stock) : null,
    orderable_allowance_pcs: o.allowance, blocking_code: o.code || null, blocking_message: o.message || null,
    over_norm_pcs: o.over ?? (o.norm != null && o.stock != null && o.incoming != null ? Math.max(0, o.stock + o.incoming - o.norm) : null),
    matching_vendor_items: o.vendors ?? 0, data_health: o.health || 'ready', decision_state: o.code ? 'blocked' : o.allowance === 0 ? 'exhausted' : 'ready',
    scope_id: 80 + o.slab_id, source_health: o.source || 'interim', source_coverage_state: o.source || 'interim', last_successful_sync: iso(-1500),
});
const goldRows = [
    row({ product_id: 6, product_name: 'Rings', slab_id: 7, min: 2, max: 4, norm: 60, stock: 44, incoming: 8, allowance: 8, vendors: 2 }),
    row({ product_id: 6, product_name: 'Rings', slab_id: 8, min: 4, max: 6, norm: 100, stock: 70, incoming: 20, unverified: 3, allowance: 10, vendors: 3 }),
    row({ product_id: 6, product_name: 'Rings', slab_id: 9, min: 6, max: 8, norm: 40, stock: 38, incoming: 6, allowance: 0, vendors: 1 }),
    row({ product_id: 11, product_name: 'Chains', slab_id: 21, min: 8, max: 12, norm: 0, stock: 3, incoming: 0, allowance: null, code: 'NORM_ZERO', message: 'Norm is configured as zero.', health: 'norm_zero' }),
    row({ product_id: 11, product_name: 'Chains', slab_id: 22, min: 12, max: 16, norm: null, stock: 5, incoming: 0, allowance: null, code: 'NORM_MISSING', message: 'Norm is not configured.', health: 'norm_missing', vendors: 2 }),
    row({ product_id: 12, product_name: 'Bangles', slab_id: 31, min: 16, max: 24, top: true, norm: 24, stock: 18, incoming: 2, allowance: 4, vendors: 0 }),
    row({ product_id: 13, product_name: 'Earrings', slab_id: 42, min: 3, max: 5, top: true, norm: 30, stock: null, stock_state: 'stale', incoming: 4, allowance: null,
        code: 'CAPACITY_SCOPE_REVIEW_REQUIRED', message: 'The slab changed after its stock scope was reviewed.', health: 'unreviewed', vendors: 1 }),
];
/* A second showroom for the admin view (Showroom column shown). */
const adminRows = [...goldRows, row({ branch: branch2, product_id: 6, product_name: 'Rings', slab_id: 7, min: 2, max: 4, norm: 50, stock: 20, incoming: 5, allowance: 25, vendors: 2, source: 'complete' })];
const diamondRows = [row({ product_id: 51, product_name: 'Solitaire Rings', slab_id: 61, min: 0.1, max: 0.3, basis: 'diamond_carat', norm: 12, stock: 9, incoming: 1, allowance: 2, vendors: 1 })];
const knownSum = (rows, key) => rows.reduce((t, r) => (r[key] == null ? { ...t, unknown_rows: t.unknown_rows + 1 } : { ...t, sum: t.sum + Number(r[key]) }), { sum: 0, unknown_rows: 0 });
const totalsOf = (rows) => {
    const byHealth = { ready: 0, blocked: 0, stale: 0, unreviewed: 0, norm_missing: 0, norm_zero: 0 };
    let open = 0, overNorm = 0;
    for (const r of rows) {
        byHealth[r.data_health] += 1;
        if (r.data_health === 'ready' && r.orderable_allowance_pcs > 0 && r.matching_vendor_items > 0) open += 1;
        if (r.over_norm_pcs > 0) overNorm += 1;
    }
    return { rows: rows.length, open_for_ordering: open, over_norm_rows: overNorm, blocked_rows: rows.length - byHealth.ready, by_health: byHealth,
        completed_unverified_pcs: knownSum(rows, 'completed_unverified_pcs') };
};
const INTERIM_MESSAGE = 'N18 · Showroom N18 orders on interim completeness: today\'s stock fetch returned its rows, but no source manifest verifies them.';
const NOT_TRADING_MESSAGE = 'QA3 · Opening Showroom has not started trading. Norm coverage starts on the opening date.';
let coverageDelay = 0;
let coverageFail = false;
let viewer = inventory;
const coverageCalls = [];
const coverageBody = (main) => {
    const rows = main === 'diamond-jewellery' ? diamondRows : viewer.role === 'super_admin' ? adminRows : goldRows;
    const interim = rows.some((r) => r.source_coverage_state === 'interim');
    const warnings = [
        ...(interim ? [{ code: 'STOCK_SOURCE_INTERIM', branch_ids: [4], message: INTERIM_MESSAGE }] : []),
        { code: 'BRANCH_NOT_TRADING', branch_ids: [9], message: NOT_TRADING_MESSAGE },
    ];
    const stockAsOf = rows.reduce((l, r) => (r.stock_as_of && (!l || r.stock_as_of > l) ? r.stock_as_of : l), null);
    const branches = viewer.role === 'super_admin' ? [branch, branch2] : [branch];
    return { generated_at: iso(0), business_date: iso(0).slice(0, 10), main_category: main, unit: main === 'diamond-jewellery' ? 'ct' : 'g',
        measurement_basis: main === 'diamond-jewellery' ? 'diamond_carat' : 'net_weight_g', filters: { branch_ids: [] },
        branches: branches.map((b) => ({ ...b, trading: true })), products: products.map((p) => ({ id: p.id, name: p.name })),
        stock_as_of: stockAsOf, coverage_warnings: warnings, totals: totalsOf(rows), page: 1, perPage: 15, total: rows.length, pages: rows.length ? 1 : 0, rows };
};
const normVendors = (slabId) => ({ ready: true, state: 'ready', blocked: null,
    capacity: { scope_id: 88, norm: 60, stock: 44, commitments: 8, allowance: 8, over_norm: 0, stock_as_of: iso(-190), stock_valid_until: iso(600), stock_source_reference: 'QA-INTERIM-1' },
    health: { state: 'interim', as_of: iso(-190), valid_until: iso(600), snapshot_date: iso(0).slice(0, 10), source_reference: 'QA-INTERIM-1', last_successful_sync: iso(-1500), coverage_state: 'interim' },
    excluded: { unmapped: 0, mapping_retired: 0, vendor_inactive: 0, not_approved: 0, zero_vendor_stock: 0, measurement_invalid: 0, slab_ambiguous: 0 },
    norm: { slab_id: slabId, product_id: 6, product_name: 'Rings', min_weight: '2.000', max_weight: '4.000', upper_inclusive: false, measurement_basis: 'net_weight_g' },
    branch: { id: 4, code: 'N18' }, products: [], pagination: { page: 1, perPage: 15, total: 0, pages: 0 } });
const readiness = () => ({ read_only: true, generated_at: iso(0), snapshot_date: iso(0).slice(0, 10), certification: 'sunaar.stock.v1', ordering_enabled: true,
    active_mappings: 1, unattributed_legacy_orders: 0, branches: [], not_trading_branches: [] });

const writes = [];
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let currentPage;
let context = null;
/* One browser context per viewer, so a session never leaks between roles. */
const openAs = async (user, viewport = { width: 1440, height: 1000 }) => {
    if (context) await context.close();
    viewer = user;
    context = await browser.newContext({ viewport });
    await context.addInitScript((u) => { localStorage.setItem('sunaar.token', 'isolated-norm-coverage-fixture'); localStorage.setItem('sunaar.user', JSON.stringify(u)); }, user);
    await context.route('**/*', async (route) => {
        const req = route.request(), url = new URL(req.url());
        if (!url.pathname.startsWith('/api/')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        const live = answerLiveEvents(route); if (live) return live;
        if (req.method() !== 'GET') { writes.push({ path: url.pathname, method: req.method() }); return route.fulfill({ status: 409, json: { message: 'Fixture refuses writes.' } }); }
        const p = url.pathname;
        if (p === '/api/auth/me') return route.fulfill({ json: { user: viewer } });
        if (p === '/api/org/branches/lookup') return route.fulfill({ json: { branches: viewer.role === 'super_admin' ? [branch, branch2] : [branch] } });
        if (p === '/api/org/norms/products') return route.fulfill({ json: { products } });
        if (/^\/api\/org\/norms\/products\/\d+\/grid$/.test(p)) return route.fulfill({ json: grid });
        if (p === '/api/org/norms/product-suggestions') return route.fulfill({ json: { suggestions: [] } });
        if (p === '/api/stock/norm-coverage') {
            coverageCalls.push(Object.fromEntries(url.searchParams));
            if (coverageDelay) await new Promise((resolve) => setTimeout(resolve, coverageDelay));
            if (coverageFail) return route.fulfill({ status: 500, json: { message: 'Synthetic coverage outage. Try again shortly.' } });
            return route.fulfill({ json: coverageBody(url.searchParams.get('main_category') || 'gold-plain') });
        }
        if (['/api/vendors/orders/capacity/readiness', '/api/vendors/orders/capacity/readiness/mine'].includes(p)) return route.fulfill({ json: readiness() });
        const m = p.match(/^\/api\/vendors\/orders\/capacity\/norms\/(\d+)\/vendors$/);
        if (m) return route.fulfill({ json: normVendors(Number(m[1])) });
        return route.fulfill({ json: { rows: [], data: [], resources: [], pagination: { page: 1, pages: 0, total: 0, perPage: 15 } } });
    });
    const next = currentPage = await context.newPage();
    next.setDefaultTimeout(30000);
    next.on('pageerror', (error) => report.errors.push(error.message));
    return next;
};
try {
    let page = await openAs(inventory);
    /* Batch 18: the coverage section is section#norm-coverage built from Anvatrix
       parts; the page title is the PageHeader h1 and the menu is the Main nav. */
    const section = () => page.locator('#norm-coverage');
    const pageTitle = (text) => page.locator('h1.ax-pagehead-title', { hasText: text });
    const menuLink = () => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Norm Coverage', exact: true });
    /* A coverage row is a RecordList card: product title, "N18 · slab · status" meta, facts in the body. */
    const cardFor = (product, slabText) => section().locator('.ax-list-card')
        .filter({ has: page.locator('.ax-list-title', { hasText: new RegExp(`^${product}$`) }) })
        .filter({ has: page.locator('.ax-list-meta', { hasText: slabText }) });
    const factsOf = (card) => card.first().locator('.ax-list-facts > div').evaluateAll((nodes) => nodes.map((node) => [
        node.querySelector('.ax-list-fact-k')?.textContent.trim(), node.querySelector('.ax-list-fact-v')?.textContent.trim()]));
    const openCard = async (card) => {
        const head = card.first().locator('button.ax-list-head');
        if (await head.getAttribute('aria-expanded') !== 'true') await head.click();
        return card.first();
    };
    const go = async (pathname) => page.goto(`${base}${pathname}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    const noOverflow = async (label) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label);

    /* 1. Route, heading, menu entry and category filter (inventory, one showroom). */
    await go('/stock/norm-coverage');
    await page.waitForURL(/\/stock\/norm-coverage\/gold-plain$/);
    await pageTitle('Norm coverage · Gold plain').waitFor();
    await section().getByText('Can order').first().waitFor({ timeout: 90000 });
    await page.getByRole('heading', { level: 2, name: 'Norm coverage', exact: true }).waitFor();
    assert.equal(await menuLink().count(), 1, 'Inventory menu lists Norm Coverage once');
    assert.equal(await menuLink().getAttribute('aria-current'), 'page', 'Norm Coverage is the current menu item');
    const firstField = await section().getByRole('group', { name: 'Norm coverage filters' }).getByRole('combobox').first().getAttribute('aria-label');
    assert.equal(firstField, 'Category', 'Category is the first filter');
    report.checks.push({ route: 'redirects to gold-plain', h1: 'Norm coverage · Gold plain', heading: 'h2 Norm coverage', nav: 'current', firstFilter: firstField });

    /* 2. Each slab card carries the canvas's figures; an unknown figure says why.
       Retired: pre-batch-18 design (the six-column coverage table, its one-line
       slab cell and the muted --color-text-muted Unknown cell). */
    const ringCard = cardFor('Rings', '2.000 to under 4.000 g');
    assert.equal(await ringCard.count(), 1, 'one card per showroom slab');
    assert.match(await ringCard.locator('.ax-list-meta').innerText(), /^N18 · 2\.000 to under 4\.000 g · Can order$/);
    const ringFacts = await factsOf(ringCard);
    assert.deepEqual(ringFacts.map(([key]) => key), ['Showroom', 'Slab', 'Norm', 'Stock', 'Incoming', 'Physical gap', 'Over norm', 'Vendor items', 'Status'], 'the canvas figures, one fact each');
    assert.deepEqual(ringFacts.slice(2, 4), [['Norm', '60'], ['Stock', '44']]);
    assert.equal(await section().locator('.ax-list-card').count(), 7, 'every slab has a card');
    const earringFacts = Object.fromEntries(await factsOf(cardFor('Earrings', '3.000 to 5.000 g')));
    assert.equal(earringFacts.Stock, 'Unknown — stock expired', 'an unknown stock figure says why, never 0');
    assert.match(earringFacts['Physical gap'], /^Unknown — /);
    report.checks.push({ facts: ringFacts.map(([key]) => key), unknownStock: earringFacts.Stock });

    /* 3. Provenance and interim; other warnings stay coverage notices; plain notes.
       Retired: pre-batch-18 design (the ice provenance chip, the warning-soft interim
       chip and their token colours); the interim state is now a warning Banner. */
    const notes = section().locator('p[role="note"]');
    const asof = (await notes.first().innerText()).replace(/\s+/g, ' ').trim();
    assert.match(asof, /^Stock fetched \d{2} [A-Za-z]{3,4} \d{4}, \d{2}:\d{2} IST · checked .+ IST$/, 'interim provenance says fetched, not verified');
    assert.equal(await section().getByText(/Verified stock|Latest verified stock/).count(), 0, 'no "verified" claim for interim stock');
    const interimBanner = section().locator('.ax-banner').filter({ has: page.locator('.ax-banner-title', { hasText: /^Interim completeness$/ }) });
    assert.equal(await interimBanner.count(), 1);
    assert.equal((await interimBanner.locator('.ax-banner-body').innerText()).trim(), `Today's stock fetch for N18 received. ${INTERIM_MESSAGE}`);
    const banners = await section().locator('.ax-banner').filter({ has: page.locator('.ax-banner-title', { hasText: /^Coverage notice$/ }) }).locator('.ax-banner-body').allInnerTexts();
    assert.deepEqual(banners, [NOT_TRADING_MESSAGE], 'only non-interim warnings are coverage notices');
    assert.equal(await notes.count(), 3, 'the stock time, the slab rule and the formula are the three notes');
    assert.match(await notes.nth(2).innerText(), /Orderable = norm − stock − incoming, never below zero/);
    const foot = await section().evaluate((node) => {
        const list = node.querySelector('.ax-list');
        const formula = [...node.querySelectorAll('p[role="note"]')].at(-1);
        return Boolean(list && formula && (list.compareDocumentPosition(formula) & Node.DOCUMENT_POSITION_FOLLOWING));
    });
    assert.ok(foot, 'the formula sits below the list');
    report.checks.push({ asof, banners });

    /* 4. Width: no page overflow in the inventory and admin views.
       Retired: pre-batch-18 design (table scroll width and status chips clearing the sticky actions cell). */
    for (const [label, user] of [['inventory', inventory], ['admin', admin]]) {
        if (label === 'admin') { page = await openAs(admin); await go('/stock/norm-coverage/gold-plain'); await section().getByText('Second Fixture Showroom').first().waitFor(); }
        for (const width of [1280, 1440]) {
            await page.setViewportSize({ width, height: 1000 });
            await page.waitForTimeout(300);
            await noOverflow(`${label} ${width}: no page overflow`);
            report.checks.push({ view: label, width, user: user.role });
        }
    }
    assert.equal(await menuLink().count(), 1, 'the main menu lists Norm Coverage for super_admin');

    /* 5. Category filter changes the route; the menu item stays current. */
    page = await openAs(inventory);
    await go('/stock/norm-coverage/gold-plain');
    await section().getByText('Can order').first().waitFor();
    await section().getByRole('combobox', { name: 'Category' }).click();
    await page.getByRole('option', { name: /^Diamond/ }).click();
    await page.waitForURL(/\/stock\/norm-coverage\/diamond-jewellery$/);
    await pageTitle('Norm coverage · Diamond').waitFor();
    await section().getByText('Solitaire Rings').first().waitFor();
    await section().getByText('Diamond · carat slabs · pieces', { exact: true }).waitFor();
    assert.match(Object.fromEntries(await factsOf(cardFor('Solitaire Rings', 'ct'))).Slab, / ct$/, 'a diamond slab is in carats');
    assert.equal(await menuLink().getAttribute('aria-current'), 'page', 'still current on Diamond');
    assert.equal(coverageCalls.at(-1).main_category, 'diamond-jewellery', 'the Diamond request asks for diamond-jewellery');
    report.checks.push({ category: 'Diamond via filter', request: coverageCalls.at(-1).main_category });

    /* 6. Loading: no zero count, and the viewer's showroom keeps its label. */
    coverageDelay = 2500;
    await go('/stock/norm-coverage/gold-plain');
    await section().locator('.ax-skel-group').waitFor();
    const loadingText = await section().innerText();
    assert.doesNotMatch(loadingText, /Records: ?0|Slabs: ?0|Total pages: ?0|Page 0/, 'no zero count while loading');
    await page.waitForFunction(() => /N18 · Showroom N18/.test(document.querySelector('#norm-coverage')?.textContent || ''));
    const showroomLoading = (await section().getByRole('combobox', { name: 'Showroom' }).innerText()).trim();
    assert.match(showroomLoading, /N18 · Showroom N18/, `Showroom keeps its label while loading (${showroomLoading})`);
    coverageDelay = 0;
    await section().getByText('Can order').first().waitFor();

    /* 7. Error: the server's sentence, no zero count, showroom still labelled. */
    coverageFail = true;
    await go('/stock/norm-coverage/gold-plain');
    await section().getByText('Could not load norm coverage', { exact: true }).waitFor({ timeout: 60000 });
    const errorText = await section().innerText();
    assert.match(errorText, /Synthetic coverage outage\. Try again shortly\./, 'the server message replaces the axios text');
    assert.doesNotMatch(errorText, /status code 500/);
    assert.doesNotMatch(errorText, /Records: ?0|Slabs: ?0|Total pages: ?0|Page 0/, 'no zero count after a failed load');
    assert.match((await section().getByRole('combobox', { name: 'Showroom' }).innerText()).trim(), /N18 · Showroom N18/, 'Showroom keeps its label on error');
    coverageFail = false;
    report.checks.push({ loading: 'no zero, showroom labelled', error: 'server message, no zero, showroom labelled' });

    /* 8. The Order action opens the norm order drawer on this screen. */
    await go('/stock/norm-coverage/gold-plain');
    await section().getByText('Can order').first().waitFor();
    await (await openCard(cardFor('Rings', '2.000 to under 4.000 g'))).getByRole('button', { name: /^Order( from norm: Rings 2\.000 to under 4\.000 g for N18)?$/ }).click();
    await page.getByRole('dialog', { name: /^Order from norm · Rings/ }).waitFor();
    await page.getByRole('dialog', { name: /^Order from norm · / }).getByRole('button', { name: 'Close', exact: true }).last().click();
    await page.getByRole('dialog', { name: /^Order from norm · / }).waitFor({ state: 'detached' });

    /* 9. Phone cards keep physical gap, orderable, over norm and vendor items. */
    await page.setViewportSize({ width: 390, height: 844 });
    await go('/stock/norm-coverage/gold-plain');
    const card = await openCard(section().locator('.ax-list-card'));
    const cardText = await card.innerText();
    for (const label of ['Physical gap', 'Orderable', 'Over norm', 'Vendor items', 'Status']) assert.match(cardText, new RegExp(label, 'i'), `mobile card lists ${label}`);
    await noOverflow('390: no page overflow');
    /* Phone layout (owner request 24-Sep-2026): the screen with a slab card
       open, then the norm order drawer, at 360 / 390 / 430 on a touch screen. */
    const openRings = async () => {
        await go('/stock/norm-coverage/gold-plain');
        await section().getByText('Can order').first().waitFor();
        await page.waitForFunction(() => !document.querySelector('#norm-coverage .ax-skel-group'));
        return openCard(cardFor('Rings', '2.000 to under 4.000 g'));
    };
    await sweepPhoneTouch(page, '/stock/norm-coverage/gold-plain', { results: report.phoneLayout, open: openRings });
    await sweepPhoneTouch(page, 'norm order drawer', { results: report.phoneLayout, checks: DIALOG_CHECKS, open: async () => {
        await (await openRings()).getByRole('button', { name: /^Order( from norm: Rings 2\.000 to under 4\.000 g for N18)?$/ }).click();
        await page.getByRole('dialog', { name: /^Order from norm · Rings/ }).waitFor();
    } });
    report.checks.push({ phoneLayout: 'screen and order drawer at 360, 390 and 430' });

    /* 10. The product norms page links here instead of embedding the section. */
    await page.setViewportSize({ width: 1440, height: 1000 });
    await go('/stock/norms/gold-plain');
    const open = page.getByRole('button', { name: 'Open norm coverage', exact: true });
    await open.waitFor();
    assert.equal(await page.locator('#norm-coverage').count(), 0, 'the norms page no longer embeds the coverage section');
    await open.click();
    await page.waitForURL(/\/stock\/norm-coverage\/gold-plain$/);
    report.checks.push({ normsPage: 'links to the coverage screen' });

    /* 11. RSOs have no menu entry and are refused by the route guard. */
    page = await openAs(rso);
    await go('/stock/norm-coverage/gold-plain');
    await page.waitForURL((url) => !url.pathname.startsWith('/stock/norm-coverage'), { timeout: 30000 });
    assert.equal(await menuLink().count(), 0, 'no menu entry for an RSO');
    report.checks.push({ rso: `refused → ${new URL(page.url()).pathname}` });

    assert.deepEqual(writes, [], 'no writes besides the realtime ticket');
    assert.deepEqual(report.errors, [], 'no page errors');
    console.log('norm-coverage-page: pass');
} catch (error) {
    report.errors.push(String(error?.stack || error));
    if (evidence && currentPage) await currentPage.screenshot({ path: path.join(evidence, 'norm-coverage-page-failure.png'), fullPage: true }).catch(() => {});
    process.exitCode = 1;
    console.error(error);
} finally {
    report.writes = writes;
    if (evidence) await fs.writeFile(path.join(evidence, 'norm-coverage-page.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
