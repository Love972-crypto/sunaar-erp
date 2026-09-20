/* Vendor advance orders layout fixture (U110, from W6-04 / W5-06).

   /vendor/advance-orders uses the staff queue's prioritised-stack table
   (.aox-queue-table + stickyActions). Every /api call is intercepted with
   synthetic data; nothing reaches a server. It proves, with long product
   names, specifications and showroom codes:
     - at 768, 1024, 1280 and 1440 the page has no horizontal scroll, the
       desktop table does not scroll sideways, and every row's Review order
       action sits inside the table and the viewport;
     - the columns are ORDER, PRODUCT / SPECIFICATIONS, SENT / DELIVERY,
       STAGE and ACTIONS: the specification summary is folded into the
       product stack (clamped to two lines, full text in its title);
     - the ACTIONS column is the sticky one;
     - at 360 the mobile cards render without page overflow and keep their
       own SPECIFICATIONS field;
     - read-only: the realtime ticket POST is the only write allowed.

   Run from the repository root against a fixture-mode Vite
   (SUNAAR_QA_FIXTURE=1):
     SUNAAR_QA_NODE_MODULES=<dir containing playwright> \
     SUNAAR_QA_BASE=http://127.0.0.1:<vite port> \
     SUNAAR_QA_EVIDENCE_DIR=<scratch folder> \
     node web/test/vendor-advance-orders-layout.browser.mjs
   Evidence goes through helpers/evidenceDir.mjs. */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
const report = { fixtureOnly: true, package: 'U110', viewports: [], flows: [], failures: [], unexpectedWrites: [] };

const vendorUser = { id: 2, sub: 2, account_type: 'vendor', role: 'vendor', full_name: 'Vendor Layout QA', vendor_id: 2 };
const LONG_PRODUCT = 'Handcrafted Temple Collection Necklace Set With Matching Earrings And Maang Tikka';
const row = (n) => ({
    id: n, fy_year: 2026, branch_code: n % 2 ? 'N18' : 'TEST', order_id: 5000 + n, order_no: `AO-${5000 + n}`,
    product: `${LONG_PRODUCT} ${n}`, category: ['pjws', 'gold_plain', 'diamond'][(n - 1) % 3],
    stage: 'sent_to_vendor', sent_at: '2026-09-12T08:00:00Z', delivery_date: '2026-10-15',
    photo_count: 2, reference_photo_id: null,
    specifications: [
        { grossWeightMin: 12.345, grossWeightMax: 15.5 },
        { netWeightMin: 8.25, netWeightMax: 9 },
        { goldCarat: '18KT', diamondColor: 'EF', clarity: 'VVS1', goldColor: 'Rose and yellow two-tone' },
    ][(n - 1) % 3],
});
const ROWS = Array.from({ length: 15 }, (_, index) => row(index + 1));

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
try {
    const context = await browser.newContext();
    await context.addInitScript((user) => {
        localStorage.setItem('sunaar.token', 'isolated-vendor-advance-layout-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(user));
    }, vendorUser);
    await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/api')) {
            return url.origin === new URL(base).origin ? route.continue() : route.abort();
        }
        const live = answerLiveEvents(route); if (live) return live;
        if (!['GET', 'HEAD'].includes(request.method())) {
            report.unexpectedWrites.push(`${request.method()} ${url.pathname}`);
            return route.fulfill({ status: 405, json: { message: 'Synthetic fixture refuses unexpected writes' } });
        }
        if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user: vendorUser } });
        if (url.pathname === '/api/advance-orders/fulfilment/vendor/counts') return route.fulfill({ json: { to_confirm: 15, to_dispatch: 0 } });
        if (url.pathname === '/api/advance-orders/fulfilment/vendor/list') {
            return route.fulfill({ json: { rows: ROWS, total: ROWS.length, page: 1, perPage: 15, pages: 1 } });
        }
        return route.fulfill({ json: { data: [], rows: [], resources: [], pagination: { page: 1, perPage: 15, total: 0, pages: 0 } } });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    page.on('pageerror', (error) => report.failures.push(error.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/vendor/advance-orders`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    await page.getByRole('button', { name: 'Open order AO-5001' }).first().waitFor({ timeout: 90_000 });

    for (const width of [768, 1024, 1280, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.locator('.aox-vendor-table .app-data-table__desktop tbody tr').first().waitFor();
        const geometry = await page.evaluate(() => {
            const wrap = document.querySelector('.aox-vendor-table .app-data-table__desktop');
            const box = wrap.getBoundingClientRect();
            const buttons = [...wrap.querySelectorAll('tbody button[aria-label^="Open order"]')];
            const outside = buttons.filter((button) => {
                const rect = button.getBoundingClientRect();
                return rect.width === 0 || rect.left < box.left - 1 || rect.right > box.right + 1 || rect.right > window.innerWidth;
            }).map((button) => button.getAttribute('aria-label'));
            const firstProduct = wrap.querySelector('tbody .aox-product-cell');
            const clamp = (element) => {
                const style = getComputedStyle(element);
                const lines = Math.round(element.getBoundingClientRect().height / Number.parseFloat(style.lineHeight || '0'));
                return { clamp: style.webkitLineClamp, lines, title: element.getAttribute('title') };
            };
            const actionsHeader = [...wrap.querySelectorAll('thead th')].at(-1);
            return {
                pageFits: document.documentElement.scrollWidth <= window.innerWidth,
                tableScrollWidth: wrap.scrollWidth,
                tableClientWidth: wrap.clientWidth,
                headers: [...wrap.querySelectorAll('thead th')].map((th) => th.textContent.trim()),
                buttons: buttons.length,
                outside,
                productName: clamp(firstProduct.querySelector('strong')),
                specification: firstProduct.querySelector('small') ? clamp(firstProduct.querySelector('small')) : null,
                actionsSticky: getComputedStyle(actionsHeader).position,
            };
        });
        assert.ok(geometry.pageFits, `the page scrolls sideways at ${width}`);
        assert.ok(geometry.tableScrollWidth <= geometry.tableClientWidth + 1, `the table scrolls sideways at ${width}: ${geometry.tableScrollWidth} > ${geometry.tableClientWidth}`);
        assert.deepEqual(geometry.headers, ['ORDER', 'PRODUCT / SPECIFICATIONS', 'SENT / DELIVERY', 'STAGE', 'ACTIONS'], `columns at ${width}`);
        assert.equal(geometry.buttons, 15, `15 Review order actions at ${width}`);
        assert.deepEqual(geometry.outside, [], `every Review order action is inside the table and the viewport at ${width}`);
        assert.equal(geometry.actionsSticky, 'sticky', `the ACTIONS column is sticky at ${width}`);
        assert.ok(geometry.specification, `the specification summary is folded into the product stack at ${width}`);
        assert.equal(geometry.specification.title, 'Gross 12.345–15.5 g', 'the folded summary keeps 3 decimals and its full text in the title');
        for (const [label, cell] of Object.entries({ product: geometry.productName, specification: geometry.specification })) {
            assert.equal(String(cell.clamp), '2', `${label} clamps to two lines at ${width}`);
            assert.ok(cell.lines <= 2, `${label} wraps to at most two lines at ${width} (${cell.lines})`);
        }
        await page.screenshot({ path: path.join(output, `vendor-advance-orders-layout-${width}.png`), fullPage: true });
        report.viewports.push({ width, ...geometry });
    }
    report.flows.push('At 768, 1024, 1280 and 1440 the vendor queue has no page or table sideways scroll; all 15 Review order actions sit inside the table; PRODUCT / SPECIFICATIONS clamps both lines; ACTIONS is sticky.');

    await page.setViewportSize({ width: 360, height: 800 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator('.aox-vendor-table .mobile-data-card').first().waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'the page overflows at 360');
    assert.match(await page.locator('.aox-vendor-table .mobile-data-card').first().innerText(), /SPECIFICATIONS[\s\S]*Gross 12\.345–15\.5 g/i, 'the mobile card keeps its SPECIFICATIONS field');
    await page.screenshot({ path: path.join(output, 'vendor-advance-orders-layout-360.png'), fullPage: true });
    report.viewports.push({ width: 360, mobileCards: 'pass' });
    report.flows.push('At 360 the mobile cards render without page overflow and keep their SPECIFICATIONS field.');

    assert.deepEqual(report.failures, []);
    assert.deepEqual(report.unexpectedWrites, [], 'only the realtime ticket may write');
} finally {
    await browser.close();
    await fs.writeFile(path.join(output, 'vendor-advance-orders-layout-browser.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report, null, 2));
