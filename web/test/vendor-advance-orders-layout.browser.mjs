/* Vendor advance orders layout fixture (U110, from W6-04 / W5-06).

   /vendor/advance-orders is an anvatrix RecordList: one disclosure card per
   order, its facts and the Review order action in the card body. Every /api
   call is intercepted with synthetic data; nothing reaches a server. It
   proves, with long product names, specifications and showroom codes:
     - at 768, 1024, 1280 and 1440 the page has no horizontal scroll and
       every card's Review order action sits inside its card and the
       viewport; the full product name and the 3-decimal specification
       summary are shown;
     - at 360 the cards render without page overflow and keep their own
       SPECIFICATIONS field;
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
import { DIALOG_CHECKS, sweepPhoneTouch } from './helpers/phone-touch.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
const report = { fixtureOnly: true, package: 'U110', viewports: [], flows: [], failures: [], unexpectedWrites: [], phoneLayout: [] };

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
            return route.fulfill({ json: { rows: ROWS, total: ROWS.length, page: 1, perPage: 50, pages: 1 } });
        }
        return route.fulfill({ json: { data: [], rows: [], resources: [], pagination: { page: 1, perPage: 50, total: 0, pages: 0 } } });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    page.on('pageerror', (error) => report.failures.push(error.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/vendor/advance-orders`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    const cards = page.locator('#vendor-advance-panel .ax-list .ax-list-card');
    const cardFor = (orderNo) => cards.filter({ has: page.locator('.ax-list-title', { hasText: new RegExp(`^#${orderNo}$`) }) });
    await cardFor('AO-5001').waitFor({ timeout: 90_000 });

    /* Opens one card and waits out the 180ms disclosure transition so the
       geometry below measures the settled body. */
    const openCard = async (orderNo) => {
        const card = cardFor(orderNo);
        const head = card.locator('button.ax-list-head');
        if (await head.getAttribute('aria-expanded') !== 'true') await head.click();
        assert.equal(await head.getAttribute('aria-expanded'), 'true', `${orderNo} opens`);
        await card.getByRole('button', { name: 'Review order', exact: true }).waitFor();
        await page.waitForTimeout(250);
        return card;
    };

    // Retired: pre-batch-18 design (desktop table columns ORDER / PRODUCT / SPECIFICATIONS / SENT / DELIVERY / STAGE / ACTIONS, sticky ACTIONS column, two-line clamp with title).
    for (const width of [768, 1024, 1280, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(() => window.scrollTo(0, 0));
        assert.equal(await cards.count(), 15, `15 order cards at ${width}`);
        const outside = [];
        let firstFacts = null;
        for (let n = 1; n <= 15; n += 1) {
            const card = await openCard(`AO-${5000 + n}`);
            await card.scrollIntoViewIfNeeded();
            const geometry = await card.evaluate((element) => {
                const box = element.getBoundingClientRect();
                const button = [...element.querySelectorAll('.ax-list-actions button')].find((item) => item.textContent.trim() === 'Review order');
                const rect = button.getBoundingClientRect();
                const facts = Object.fromEntries([...element.querySelectorAll('.ax-list-facts > div')].map((fact) => [
                    fact.querySelector('.ax-list-fact-k').textContent.trim(),
                    fact.querySelector('.ax-list-fact-v').textContent.trim(),
                ]));
                return {
                    inside: rect.width > 0 && rect.height > 0 && rect.left >= box.left - 1 && rect.right <= box.right + 1 && rect.right <= window.innerWidth,
                    facts,
                };
            });
            if (!geometry.inside) outside.push(`AO-${5000 + n}`);
            if (n === 1) firstFacts = geometry.facts;
        }
        const pageFits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
        assert.ok(pageFits, `the page scrolls sideways at ${width}`);
        assert.deepEqual(outside, [], `every Review order action is inside its card and the viewport at ${width}`);
        assert.equal(firstFacts.Product, `${LONG_PRODUCT} 1`, `the long product name is shown in full at ${width}`);
        assert.equal(firstFacts.Specifications, 'Gross 12.345–15.5 g', 'the specification summary keeps 3 decimals');
        await page.screenshot({ path: path.join(output, `vendor-advance-orders-layout-${width}.png`), fullPage: true });
        report.viewports.push({ width, pageFits, cards: 15, outside, facts: firstFacts });
    }
    report.flows.push('At 768, 1024, 1280 and 1440 the vendor queue has no page sideways scroll; all 15 Review order actions sit inside their card and the viewport; the full product name and the 3-decimal specification summary are shown.');

    await page.setViewportSize({ width: 360, height: 800 });
    await page.evaluate(() => window.scrollTo(0, 0));
    const mobileCard = await openCard('AO-5001');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'the page overflows at 360');
    assert.match(await mobileCard.locator('.ax-list-facts').innerText(), /SPECIFICATIONS\s*Gross 12\.345–15\.5 g/i, 'the mobile card keeps its SPECIFICATIONS field');
    await page.screenshot({ path: path.join(output, 'vendor-advance-orders-layout-360.png'), fullPage: true });
    report.viewports.push({ width: 360, mobileCards: 'pass' });
    report.flows.push('At 360 the cards render without page overflow and keep their SPECIFICATIONS field.');

    /* Phone layout (owner request 24-Sep-2026): the queue with an order open,
       and the order review drawer, at 360 / 390 / 430 on a touch screen. */
    const openQueue = async () => {
        await page.goto(`${base}/vendor/advance-orders`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
        await cardFor('AO-5001').waitFor({ timeout: 90_000 });
        return openCard('AO-5001');
    };
    await sweepPhoneTouch(page, '/vendor/advance-orders', { results: report.phoneLayout, open: openQueue });
    await sweepPhoneTouch(page, 'advance order review drawer', { results: report.phoneLayout, checks: DIALOG_CHECKS, open: async () => {
        await (await openQueue()).getByRole('button', { name: 'Review order', exact: true }).click();
        await page.locator('.ax-drawer-head').waitFor();
    } });
    report.flows.push('At 360, 390 and 430 the queue and the review drawer pass the phone layout probe.');

    assert.deepEqual(report.failures, []);
    assert.deepEqual(report.unexpectedWrites, [], 'only the realtime ticket may write');
} finally {
    await browser.close();
    await fs.writeFile(path.join(output, 'vendor-advance-orders-layout-browser.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report, null, 2));
