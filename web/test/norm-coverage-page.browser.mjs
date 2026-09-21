import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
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

const report = { fixtureOnly: true, checks: [], errors: [] };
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
    const section = () => page.locator('#norm-coverage').locator('xpath=ancestor::section[contains(@class,"sov-card")][1]');
    const go = async (pathname) => page.goto(`${base}${pathname}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    const noOverflow = async (label) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label);

    /* 1. Route, heading, menu entry and category filter (inventory, one showroom). */
    await go('/stock/norm-coverage');
    await page.waitForURL(/\/stock\/norm-coverage\/gold-plain$/);
    await page.locator('h1.topbar-page-title', { hasText: 'Norm coverage · Gold plain' }).waitFor();
    await section().getByText('Can order').first().waitFor({ timeout: 90000 });
    await page.getByRole('heading', { level: 2, name: 'Norm Coverage', exact: true }).waitFor();
    const navLink = page.locator('.sb-nav a', { hasText: 'Norm Coverage' });
    assert.equal(await navLink.count(), 1, 'Inventory menu lists Norm Coverage once');
    assert.equal(await navLink.getAttribute('aria-current'), 'page', 'Norm Coverage is the current menu item');
    const firstField = await section().locator('.app-field__label').first().innerText();
    assert.equal(firstField.trim(), 'Category', 'Category is the first filter');
    report.checks.push({ route: 'redirects to gold-plain', h1: 'Norm coverage · Gold plain', heading: 'h2 Norm Coverage', nav: 'current', firstFilter: firstField.trim() });

    /* 2. Columns, slab line, muted Unknown. */
    const headers = (await section().locator('thead th').allTextContents()).map((h) => h.trim());
    assert.deepEqual(headers, ['Product · net slab', 'Norm', 'Stock', 'Incoming', 'Orderable', 'Status', 'ACTIONS'], 'six canvas columns plus actions');
    const slabLines = await section().locator('tbody .norm-coverage__slab').evaluateAll((nodes) => nodes.map((node) => ({
        text: node.textContent, lines: node.getClientRects().length, height: node.getBoundingClientRect().height,
        lineHeight: parseFloat(getComputedStyle(node).lineHeight) || parseFloat(getComputedStyle(node).fontSize) * 1.5, wrap: getComputedStyle(node).whiteSpace })));
    assert.ok(slabLines.length >= 7, 'every row has a slab line');
    for (const line of slabLines) {
        assert.equal(line.wrap, 'nowrap', `${line.text} does not wrap`);
        assert.ok(line.height <= line.lineHeight * 1.5, `${line.text} stays on one line (${line.height}px)`);
    }
    const muted = await page.evaluate(() => {
        const probe = document.createElement('span'); probe.style.color = 'var(--color-text-muted)'; document.body.appendChild(probe);
        const want = getComputedStyle(probe).color; probe.remove();
        const unknown = document.querySelector('#norm-coverage tbody .norm-coverage__unknown');
        const cell = unknown?.closest('td');
        return { want, got: unknown && getComputedStyle(unknown).color, text: unknown?.textContent, ink: cell && getComputedStyle(cell).color };
    });
    assert.equal(muted.got, muted.want, `Unknown reads muted (${muted.text})`);
    assert.notEqual(muted.got, muted.ink, 'Unknown is not in full ink');
    report.checks.push({ headers, slabLines: slabLines.length, unknownColor: muted.got });

    /* 3. Chips: provenance and interim; other warnings stay banners; plain notes. */
    /* Visible chip text: the screen-reader-only tail (the checked time, the
       full interim message) is dropped. */
    const visibleText = (locator) => locator.evaluate((node) => {
        const copy = node.cloneNode(true); copy.querySelectorAll('.sr-only').forEach((hidden) => hidden.remove());
        return copy.textContent.replace(/\s+/g, ' ').trim();
    });
    const asof = section().locator('.norm-coverage__asof');
    assert.match(await visibleText(asof), /^Stock fetched \d{2} [A-Za-z]{3,4} \d{4}, \d{2}:\d{2} IST$/, 'interim provenance says fetched, not verified');
    assert.match(await asof.getAttribute('title'), /^checked .+ IST$/);
    assert.match(await asof.locator('.sr-only').textContent(), /checked .+ IST/, 'the checked time reaches screen readers');
    const interimChip = section().locator('.norm-coverage__interim');
    assert.equal(await visibleText(interimChip), 'Interim completeness · today\'s stock fetch for N18 received');
    assert.equal(await interimChip.getAttribute('title'), INTERIM_MESSAGE);
    assert.match(await interimChip.locator('.sr-only').textContent(), /no source manifest verifies them/, 'the full interim message reaches screen readers');
    assert.equal(await section().getByText(/Latest verified stock/).count(), 0, 'no "verified" claim for interim stock');
    const banners = await section().locator('.stx-alert').allInnerTexts();
    assert.deepEqual(banners, [NOT_TRADING_MESSAGE], 'only non-interim warnings are banners');
    const chipStyle = await page.evaluate(() => {
        const probe = (value) => { const el = document.createElement('span'); el.style.color = value; document.body.appendChild(el); const c = getComputedStyle(el).color; el.remove(); return c; };
        const chip = getComputedStyle(document.querySelector('#norm-coverage .norm-coverage__asof'));
        const warn = getComputedStyle(document.querySelector('#norm-coverage .norm-coverage__interim'));
        const notes = [...document.querySelectorAll('#norm-coverage .norm-coverage__note')].map((n) => ({ bg: getComputedStyle(n).backgroundColor, border: getComputedStyle(n).borderTopWidth, role: n.getAttribute('role'), text: n.textContent }));
        return { bg: chip.backgroundColor, color: chip.color, wantBg: probe('var(--color-provenance-soft)'), wantColor: probe('var(--color-provenance)'),
            warnBg: warn.backgroundColor, wantWarnBg: probe('var(--color-warning-soft)'), notes };
    });
    assert.equal(chipStyle.bg, chipStyle.wantBg, 'provenance chip uses the ice soft token');
    assert.equal(chipStyle.color, chipStyle.wantColor, 'provenance chip uses the ice ink token');
    assert.equal(chipStyle.warnBg, chipStyle.wantWarnBg, 'interim chip uses the warning-soft token');
    assert.equal(chipStyle.notes.length, 2, 'slab rule and formula are the two notes');
    for (const note of chipStyle.notes) {
        assert.equal(note.role, 'note');
        assert.equal(note.bg, 'rgba(0, 0, 0, 0)', `${note.text.slice(0, 20)}… has no tint`);
        assert.equal(note.border, '0px');
    }
    assert.match(chipStyle.notes[1].text, /Orderable = norm − stock − incoming, never below zero/);
    const foot = await section().locator('.norm-coverage__foot').evaluate((node) => {
        const table = node.parentElement.querySelector('.app-data-table');
        return Boolean(table && (table.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING));
    });
    assert.ok(foot, 'the formula sits below the table');
    report.checks.push({ chips: { asof: await visibleText(asof), interim: await visibleText(interimChip) }, banners });

    /* 4. Width: the table fits and status chips clear the sticky actions (inventory and admin views). */
    const measure = async () => page.evaluate(() => {
        const table = document.querySelector('#norm-coverage table');
        const wrap = table.parentElement;
        const rows = [...table.querySelectorAll('tbody tr')].map((tr) => {
            const chip = tr.querySelector('.stx-risk'); const actions = tr.querySelector('td.app-data-table__actions');
            return { chipRight: chip.getBoundingClientRect().right, actionsLeft: actions.getBoundingClientRect().left };
        });
        return { scrollWidth: wrap.scrollWidth, clientWidth: wrap.clientWidth, rows };
    });
    for (const [label, user] of [['inventory', inventory], ['admin', admin]]) {
        if (label === 'admin') { page = await openAs(admin); await go('/stock/norm-coverage/gold-plain'); await section().getByText('Second Fixture Showroom').first().waitFor(); }
        for (const width of [1280, 1440]) {
            await page.setViewportSize({ width, height: 1000 });
            await page.waitForTimeout(300);
            const size = await measure();
            assert.ok(size.scrollWidth <= size.clientWidth, `${label} ${width}: table fits (${size.scrollWidth} <= ${size.clientWidth})`);
            for (const r of size.rows) assert.ok(r.chipRight <= r.actionsLeft + 0.5, `${label} ${width}: status chip clears the actions (${r.chipRight} <= ${r.actionsLeft})`);
            await noOverflow(`${label} ${width}: no page overflow`);
            report.checks.push({ view: label, width, scrollWidth: size.scrollWidth, clientWidth: size.clientWidth, user: user.role });
        }
    }
    const adminLink = page.locator('.sb-nav a', { hasText: 'Norm Coverage' });
    assert.equal(await adminLink.count(), 1, 'the main menu lists Norm Coverage for super_admin');

    /* 5. Category filter changes the route; the menu item stays current. */
    page = await openAs(inventory);
    await go('/stock/norm-coverage/gold-plain');
    await section().getByText('Can order').first().waitFor();
    await section().getByRole('combobox', { name: 'Category' }).click();
    await page.getByRole('option', { name: /^Diamond/ }).click();
    await page.waitForURL(/\/stock\/norm-coverage\/diamond-jewellery$/);
    await page.locator('h1.topbar-page-title', { hasText: 'Norm coverage · Diamond' }).waitFor();
    await section().getByText('Solitaire Rings').first().waitFor();
    assert.equal((await section().locator('thead th').first().textContent()).trim(), 'Product · carat slab');
    assert.equal(await page.locator('.sb-nav a', { hasText: 'Norm Coverage' }).getAttribute('aria-current'), 'page', 'still current on Diamond');
    assert.equal(coverageCalls.at(-1).main_category, 'diamond-jewellery', 'the Diamond request asks for diamond-jewellery');
    report.checks.push({ category: 'Diamond via filter', request: coverageCalls.at(-1).main_category });

    /* 6. Loading: no zero count, and the viewer's showroom keeps its label. */
    coverageDelay = 2500;
    await go('/stock/norm-coverage/gold-plain');
    await section().locator('.app-data-table.is-loading').waitFor();
    const loadingText = await section().innerText();
    assert.doesNotMatch(loadingText, /Records: ?0|Total pages: ?0|Page 0/, 'no zero count while loading');
    await page.waitForFunction(() => /N18 · Showroom N18/.test(document.querySelector('#norm-coverage')?.textContent || ''));
    const showroomLoading = (await section().getByRole('combobox', { name: 'Showroom' }).innerText()).trim();
    assert.match(showroomLoading, /N18 · Showroom N18/, `Showroom keeps its label while loading (${showroomLoading})`);
    coverageDelay = 0;
    await section().getByText('Can order').first().waitFor();

    /* 7. Error: the server's sentence, no zero count, showroom still labelled. */
    coverageFail = true;
    await go('/stock/norm-coverage/gold-plain');
    await section().getByText('Could not load records', { exact: true }).waitFor({ timeout: 60000 });
    const errorText = await section().innerText();
    assert.match(errorText, /Synthetic coverage outage\. Try again shortly\./, 'the server message replaces the axios text');
    assert.doesNotMatch(errorText, /status code 500/);
    assert.doesNotMatch(errorText, /Records: ?0|Total pages: ?0|Page 0/, 'no zero count after a failed load');
    assert.match((await section().getByRole('combobox', { name: 'Showroom' }).innerText()).trim(), /N18 · Showroom N18/, 'Showroom keeps its label on error');
    coverageFail = false;
    report.checks.push({ loading: 'no zero, showroom labelled', error: 'server message, no zero, showroom labelled' });

    /* 8. Order button opens the norm order drawer on this screen. */
    await go('/stock/norm-coverage/gold-plain');
    await section().getByText('Can order').first().waitFor();
    await section().getByRole('button', { name: /^Order from norm: Rings 2\.000 to under 4\.000 g for N18$/ }).click();
    await page.getByRole('dialog', { name: /^Order from norm · / }).waitFor();
    await page.getByRole('dialog', { name: /^Order from norm · / }).getByRole('button', { name: 'Close', exact: true }).last().click();
    await page.getByRole('dialog', { name: /^Order from norm · / }).waitFor({ state: 'detached' });

    /* 9. Mobile cards keep physical gap, over norm and vendor items. */
    await page.setViewportSize({ width: 390, height: 844 });
    await go('/stock/norm-coverage/gold-plain');
    const card = section().locator('.mobile-data-card').first();
    await card.waitFor();
    const cardText = await card.innerText();
    for (const label of ['Physical gap', 'Orderable', 'Over norm', 'Vendor items', 'Status']) assert.match(cardText, new RegExp(label, 'i'), `mobile card lists ${label}`);
    await noOverflow('390: no page overflow');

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
    assert.equal(await page.locator('.sb-nav a', { hasText: 'Norm Coverage' }).count(), 0, 'no menu entry for an RSO');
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
