/* Browser fixture — a What Is Sold (replacement) order never shows its vendor
 * a gross or net weight (owner decision 18-Oct-2026), and a line without a
 * piece photo shows the vendor's own catalog photo of the design.
 *
 * What it proves:
 *   1. The VENDOR detail of a replacement order (/vendor/orders/99), at 1440
 *      and 390: no Net or Gross anywhere in the order body, no "Not
 *      available" placeholder, no weight column in the Category Summary and
 *      no empty grid track (each row has exactly as many tracks as cells). A
 *      category without a weight leads with its pieces, said once; diamond
 *      carat stays. No horizontal overflow at 390.
 *   2. The vendor's peek drawer of the same order lists no Net or Gross.
 *   3. A staff (inventory) view of the same order still shows every weight:
 *      the item cards, the four-column summary (the stylesheet's own grid)
 *      and the drawer.
 *   4. A catalog order still shows its vendor every weight.
 *   5. The line without a piece photo shows the design's catalog photo on the
 *      viewer's own signed route; the line with a piece photo keeps it.
 *
 * The vendor payload is the backend's own projection
 * (vendorOrderSummary.service.js withoutHiddenWeights, a file with no
 * imports), so the fixture cannot drift from what the server sends.
 * vendorOrder.rules.js (no imports either) gives the allowed actions.
 *
 * Every /api call is intercepted with synthetic data; any write other than the
 * realtime ticket fails the run. No database, no .env.
 *
 * Run from the repository root:
 *   SUNAAR_QA_NODE_MODULES=<folder containing playwright>
 *   SUNAAR_QA_BASE=http://127.0.0.1:<vite port>   (Vite proxying /api to a dead port)
 * or through web/test/run-fixtures.mjs vendor-replacement-weights.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(
    process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules',
    'playwright',
));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const rules = await import(pathToFileURL(path.join(ROOT, 'backend/src/services/vendorOrder.rules.js')).href);
const summaries = await import(pathToFileURL(path.join(ROOT, 'backend/src/services/vendorOrderSummary.service.js')).href);
const output = evidenceDir();
clearStaleFailure(output, 'vendor-replacement-weights-failure.png');

const report = { fixtureOnly: true, checks: [], retries: [], failures: [] };
const check = (label) => { if (!report.checks.includes(label)) report.checks.push(label); };

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const SIGNED = 'exp=4102444800&sig=ReplacementWeightsFixtureSignedPhotoLink01';

const vendorUser = { id: 2, sub: 2, account_type: 'vendor', role: 'vendor', full_name: 'Vendor QA', vendor_id: 2 };
const inventory = { id: 502, sub: 502, account_type: 'employee', role: 'inventory', full_name: 'Inventory QA', branch_ids: [4] };

/* Two sold pieces. The bangle has no piece photo, so its card shows the
   vendor's own catalog photo of design VPC-991 (photo 77); the solitaire has
   a piece photo (41). Every weight is a figure no other text on the page has. */
const LINES = [
    {
        id: 31, quantity: 1, cancelled_qty: 0, snapshot_name: 'Sold Bangle', snapshot_vendor_tag_id: 'VPC-991',
        snapshot_master_category: 'pjws', snapshot_net_weight: 20.5, snapshot_gross_weight: 22.75, snapshot_diamond_carat: null,
        snapshot_primary_photo: null,
    },
    {
        id: 32, quantity: 2, cancelled_qty: 0, snapshot_name: 'Sold Solitaire', snapshot_vendor_tag_id: 'VPC-77',
        snapshot_master_category: 'diamond-jewellery', snapshot_net_weight: 3.1, snapshot_gross_weight: 3.4, snapshot_diamond_carat: 0.5,
        snapshot_primary_photo: null,
    },
];
const WEIGHT_TEXT = /\b(?:Net|Gross)\b|Not available|20\.50|22\.75|3\.10|3\.40|6\.20/;

const photoOf = (line, vendor, orderType) => {
    if (orderType === 'catalog') return `/api/${vendor ? 'vendor' : 'vendors'}/products/photos/${line.id - 28}?${SIGNED}`;
    if (line.id === 31) return `/api/${vendor ? 'vendor' : 'vendors'}/products/photos/77?${SIGNED}`;
    return vendor
        ? `/api/sales/what-is-sold/vendor-photos/41/image?v=2&${SIGNED}`
        : `/api/sales/what-is-sold/photos/41/image?${SIGNED}`;
};

/* The order as the server answers this viewer: staff keep every weight, the
   vendor gets the backend's own projection. */
const orderFor = (user, orderType = 'replacement') => {
    const vendor = user.role === 'vendor';
    const items = LINES.map((line) => {
        const url = photoOf(line, vendor, orderType);
        return {
            ...line,
            product_id: orderType === 'catalog' ? line.id - 28 : null,
            primary_photo_url: url,
            ...(orderType === 'catalog' ? {} : { photo_urls: [url] }),
        };
    });
    const order = {
        id: 99, order_no: 'QA-WIS-99', branch_id: 4, branch_code: 'TEST', branch_name: 'Fixture Showroom',
        vendor_id: 2, vendor_name: 'Fixture Vendor', status: 'sent_to_vendor', status_display: rules.STATUS_DISPLAY.sent_to_vendor,
        order_type: orderType, created_at: '2026-10-18T06:00:00Z', submitted_at: '2026-10-18T07:00:00Z', sent_at: '2026-10-18T08:00:00Z',
        vendor_instructions: orderType === 'replacement' ? 'Make the same design as the sold piece.' : null,
        items,
        summary: summaries.buildOrderSummary(items),
    };
    if (!vendor) {
        Object.assign(order, {
            created_by_name: 'Inventory QA', committed_pcs: 3, cancelled_pcs: 0, reflected_pcs: 0, outstanding_pcs: 3,
            receipt_state: 'awaiting_receipt',
        });
    }
    order.allowed_actions = rules.allowedActions(order, user);
    return vendor ? summaries.withoutHiddenWeights(order) : order;
};

const listRow = (order) => ({
    id: order.id, order_no: order.order_no, vendor_id: order.vendor_id, vendor_name: order.vendor_name,
    order_type: order.order_type, branch_id: order.branch_id, branch_code: order.branch_code, branch_name: order.branch_name,
    status: order.status, status_display: order.status_display, created_at: order.created_at, sent_at: order.sent_at,
    created_by_name: order.created_by_name, item_count: order.items.length, cover_photo_url: null,
});

const waitForServer = async () => {
    const deadline = Date.now() + 120_000;
    for (;;) {
        try { const response = await fetch(base); if (response.ok) return; } catch { /* not up yet */ }
        if (Date.now() > deadline) throw new Error(`Vite did not answer at ${base}`);
        await new Promise((resolve) => setTimeout(resolve, 1000));
    }
};
await waitForServer();
await assertFixtureServer(base);

const browser = await chromium.launch({ headless: true, channel: 'chrome' });

const openAs = async (user, order) => {
    const context = await browser.newContext();
    const requests = [];
    await context.addInitScript((u) => {
        localStorage.setItem('sunaar.token', 'isolated-replacement-weights-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(u));
    }, user);
    await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/api')) {
            return url.origin === new URL(base).origin ? route.continue() : route.abort();
        }
        const live = answerLiveEvents(route); if (live) return live;
        const p = url.pathname;
        const method = request.method();
        requests.push(`${method} ${p}`);
        if (method !== 'GET') {
            report.failures.push(`${user.role}: unexpected write ${method} ${p}`);
            return route.fulfill({ status: 405, json: { message: 'Unexpected write in a read-only fixture.' } });
        }
        if (p === '/api/auth/me') return route.fulfill({ json: { user } });
        if (/^\/api\/vendors?\/products\/photos\/\d+$/.test(p)
            || /^\/api\/sales\/what-is-sold\/(?:vendor-)?photos\/\d+\/image$/.test(p)) {
            return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
        }
        if (/^\/api\/photos\//.test(p)) {
            report.failures.push(`${user.role}: requested an unsigned public photo URL ${p}`);
            return route.fulfill({ status: 404, body: '' });
        }
        if (/^\/api\/vendors?\/orders\/99$/.test(p)) return route.fulfill({ json: { data: order } });
        if (/^\/api\/vendors?\/orders\/99\/timeline$/.test(p)) return route.fulfill({ json: { data: [] } });
        if (p === '/api/vendors/orders/99/receipts') {
            return route.fulfill({ json: { data: [], commitments: [], receiving_branches: [], scope_options: [] } });
        }
        if (/^\/api\/vendors?\/orders\/stats$/.test(p)) return route.fulfill({ json: { counts: { sent_to_vendor: 1 }, total: 1 } });
        if (/^\/api\/vendors?\/orders$/.test(p)) {
            return route.fulfill({ json: { data: [listRow(order)], pagination: { page: 1, perPage: 15, total: 1, pages: 1 } } });
        }
        return route.fulfill({ json: { data: [], rows: [], resources: [], pagination: { page: 1, perPage: 15, total: 0, pages: 0 } } });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(25_000);
    page.on('pageerror', (error) => report.failures.push(`${user.role}: ${error.message}`));
    return { context, page, requests };
};

const prefixFor = (user) => (user.role === 'vendor' ? '/vendor' : '/vendors');

const gotoDetail = async (page, user) => {
    await page.goto(`${base}${prefixFor(user)}/orders/99`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.locator('h1.ax-pagehead-title', { hasText: 'QA-WIS-99' }).waitFor();
    await page.locator('.order-item-grid .ax-card', { hasText: 'Sold Solitaire' }).waitFor();
};

/* Each summary table as headers, plus every row's visible cells against its
   grid tracks: an empty column shows up as more tracks than cells. */
const summaryTables = (page) => page.locator('.order-summary__rows').evaluateAll((tables) => tables.map((table) => ({
    label: table.getAttribute('aria-label'),
    headers: [...table.querySelector('.order-summary__row--head').children].map((cell) => cell.textContent.trim()),
    rows: [...table.querySelectorAll('.order-summary__row')].map((row) => ({
        cells: [...row.children].filter((cell) => getComputedStyle(cell).display !== 'none').length,
        tracks: getComputedStyle(row).gridTemplateColumns.trim().split(/\s+/).length,
        inline: row.getAttribute('style'),
    })),
})));

const categoryCards = (page) => page.locator('.order-summary__cats > .ax-card').evaluateAll((cards) => cards.map((card) => ({
    label: card.querySelector('.order-summary__cathead .ax-list-meta')?.textContent.trim(),
    headline: card.querySelector('.order-summary__headline')?.textContent.trim(),
    pcs: card.querySelector('.order-summary__pcs')?.textContent.trim() ?? null,
})));

const card = (page, name) => page.locator('.order-item-grid .ax-card', { hasText: name });
const cardPhoto = (page, name) => card(page, name).locator('.order-item-card__photo img').first().getAttribute('src');
/* True once the card's photo was requested: scrolled into view (a phone
   width puts it below the fold) and given up to 10 s, since the request
   can come after the src is set. */
const photoRequested = async (page, name, requests, entry) => {
    await card(page, name).locator('.order-item-card__photo img').first().scrollIntoViewIfNeeded();
    const deadline = Date.now() + 10_000;
    while (!requests.includes(entry)) {
        if (Date.now() > deadline) return false;
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return true;
};

/* Batch 18: each order is a RecordList card; Open sits in its body, which
   stays in the DOM (and "visible" to Playwright) while the card is collapsed,
   so the card's own aria-expanded says whether Open can take a click. The
   list can re-render while it settles, which swallowed a click once in six
   runs (card expanded, no drawer). So: expand, wait for the trigger, click,
   confirm the drawer is open (.opd-status), and on a miss do it all once
   more — as vendor-order-detail.browser.mjs does. */
const openDrawer = async (page, user) => {
    await page.goto(`${base}${prefixFor(user)}/orders`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    const orderCard = page.locator('.ax-list-card').filter({ hasText: 'QA-WIS-99' }).first();
    const head = orderCard.locator('button.ax-list-head');
    const trigger = orderCard.locator('.ax-list-actions').getByRole('button', { name: 'Open', exact: true });
    await head.waitFor({ timeout: 15_000 });
    for (let attempt = 1; ; attempt += 1) {
        try {
            if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click({ timeout: 10_000 });
            await orderCard.locator('button.ax-list-head[aria-expanded="true"]').waitFor({ timeout: 10_000 });
            await trigger.waitFor({ timeout: 10_000 });
            await trigger.click({ timeout: 10_000 });
            await page.locator('.opd-status').waitFor({ timeout: 10_000 });
            break;
        } catch (error) {
            if (attempt >= 2) throw error;
            report.retries.push(`${user.role}: the drawer did not open on the first try (${error.message.split('\n')[0]}); tried again`);
        }
    }
    await page.locator('.opd-items .opd-item', { hasText: 'Sold Solitaire' }).waitFor();
    return page.locator('.opd-items').innerText();
};

let currentPage = null;
try {
    /* ── 1. Vendor detail of a replacement order: no gross, no net ─────── */
    for (const width of [1440, 390]) {
        const { context, page, requests } = await openAs(vendorUser, orderFor(vendorUser));
        currentPage = page;
        await page.setViewportSize({ width, height: 900 });
        await gotoDetail(page, vendorUser);

        const body = await page.locator('.order-detail-body').innerText();
        assert.doesNotMatch(body, WEIGHT_TEXT, `vendor ${width}px: the order body shows a weight`);
        assert.equal(await page.locator('.order-detail-body').getByText(/\b(?:Net|Gross)\b/).count(), 0, `vendor ${width}px: a Net or Gross label`);

        assert.deepEqual(await categoryCards(page), [
            { label: 'Diamond Jewellery', headline: '1.000 ct', pcs: '2 pcs' },
            /* No weight: the headline is the piece count, said once. */
            { label: 'PJWS Jewellery', headline: '1 pcs', pcs: null },
        ], `vendor ${width}px: category headlines`);
        const tables = await summaryTables(page);
        assert.deepEqual(tables.map(({ label, headers }) => ({ label, headers })), [
            { label: 'Diamond Jewellery products', headers: ['Product', 'Pcs', 'Carat'] },
            { label: 'PJWS Jewellery products', headers: ['Product', 'Pcs'] },
        ], `vendor ${width}px: no weight column`);
        for (const table of tables) {
            for (const row of table.rows) assert.equal(row.tracks, row.cells, `vendor ${width}px ${table.label}: an empty grid track`);
        }

        assert.equal(await card(page, 'Sold Bangle').locator('.order-item-card__weights').count(), 0,
            'a line with neither weight nor carat has no figure row at all');
        assert.equal((await card(page, 'Sold Solitaire').locator('.order-item-card__weights').innerText()).trim(), 'Diamond 0.50 ct');

        /* B7: no piece photo, so the vendor's own catalog photo of the design. */
        assert.match(await cardPhoto(page, 'Sold Bangle'), /^\/api\/vendor\/products\/photos\/77\?/);
        assert.match(await cardPhoto(page, 'Sold Solitaire'), /^\/api\/sales\/what-is-sold\/vendor-photos\/41\/image\?v=2&/);
        assert.ok(await photoRequested(page, 'Sold Bangle', requests, 'GET /api/vendor/products/photos/77'),
            'the design photo was loaded on the vendor route');

        if (width === 390) {
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'vendor 390px: horizontal overflow');
        }
        await page.screenshot({ path: path.join(output, `vendor-replacement-weights-vendor-${width}.png`), fullPage: true });
        await context.close();
    }
    check('Vendor detail of a What Is Sold order: no Net, Gross or "Not available"; summary without weight columns or empty tracks; pieces headline; carat kept (1440 and 390)');
    check('B7: a line without a piece photo shows the design\'s catalog photo on the vendor route; a piece photo wins');

    /* ── 2. Vendor peek drawer ─────────────────────────────────────────── */
    {
        const { context, page } = await openAs(vendorUser, orderFor(vendorUser));
        currentPage = page;
        await page.setViewportSize({ width: 1440, height: 900 });
        const items = await openDrawer(page, vendorUser);
        assert.doesNotMatch(items, WEIGHT_TEXT, 'vendor drawer: a weight is listed');
        assert.match(items, /Vendor Product Code: VPC-991/);
        assert.match(items, /Diamond 0\.50 ct/);
        await context.close();
    }
    check('Vendor peek drawer of a What Is Sold order lists no Net or Gross; carat kept');

    /* ── 3. Staff view of the same order keeps every weight ────────────── */
    {
        const { context, page, requests } = await openAs(inventory, orderFor(inventory));
        currentPage = page;
        await page.setViewportSize({ width: 1440, height: 900 });
        await gotoDetail(page, inventory);
        const body = await page.locator('.order-detail-body').innerText();
        for (const text of ['Net 20.50 g', 'Gross 22.75 g', 'Net 3.10 g', 'Gross 3.40 g', 'net total 6.20 g', 'Diamond 0.50 ct']) {
            assert.ok(body.includes(text), `staff detail shows "${text}"`);
        }
        assert.deepEqual(await categoryCards(page), [
            { label: 'Diamond Jewellery', headline: '1.000 ct', pcs: '2 pcs' },
            { label: 'PJWS Jewellery', headline: '20.50 g', pcs: '1 pcs' },
        ], 'staff headlines lead with carat and net weight, as before');
        const tables = await summaryTables(page);
        assert.deepEqual(tables.map(({ headers }) => headers), [
            ['Product', 'Pcs', 'Net wt', 'Carat'],
            ['Product', 'Pcs', 'Net wt', 'Gross wt'],
        ]);
        for (const table of tables) {
            for (const row of table.rows) {
                assert.equal(row.inline, null, 'four columns keep the stylesheet grid');
                assert.equal(row.tracks, row.cells);
            }
        }
        assert.match(await cardPhoto(page, 'Sold Bangle'), /^\/api\/vendors\/products\/photos\/77\?/, 'staff get the staff route');
        assert.ok(await photoRequested(page, 'Sold Bangle', requests, 'GET /api/vendors/products/photos/77'),
            'the design photo was loaded on the staff route');

        const items = await openDrawer(page, inventory);
        assert.match(items, /Net 20\.50 g/);
        assert.match(items, /Gross 22\.75 g/);
        await context.close();
    }
    check('Staff view of a What Is Sold order keeps Net, Gross, net total and the four-column summary; the drawer too');

    /* ── 4. A catalog order still shows the vendor its weights ─────────── */
    {
        const { context, page } = await openAs(vendorUser, orderFor(vendorUser, 'catalog'));
        currentPage = page;
        await page.setViewportSize({ width: 1440, height: 900 });
        await gotoDetail(page, vendorUser);
        const body = await page.locator('.order-detail-body').innerText();
        for (const text of ['Net 20.50 g', 'Gross 22.75 g', 'net total 6.20 g']) assert.ok(body.includes(text), `catalog vendor detail shows "${text}"`);
        assert.deepEqual((await summaryTables(page)).map(({ headers }) => headers), [
            ['Product', 'Pcs', 'Net wt', 'Carat'],
            ['Product', 'Pcs', 'Net wt', 'Gross wt'],
        ]);
        const items = await openDrawer(page, vendorUser);
        assert.match(items, /Gross 22\.75 g/);
        await context.close();
    }
    check('A catalog order still shows its vendor Net, Gross and the weight columns');

    assert.deepEqual(report.failures, [], `page errors: ${report.failures.join(' | ')}`);
} catch (error) {
    report.failures.push(error.message);
    if (currentPage) await currentPage.screenshot({ path: path.join(output, 'vendor-replacement-weights-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await browser.close();
    await fs.writeFile(path.join(output, 'vendor-replacement-weights-browser.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify({ checks: report.checks, retries: report.retries, failures: report.failures }, null, 2));
