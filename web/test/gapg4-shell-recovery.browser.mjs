/* GAP-08 / GAP-09 / GAP-11 browser fixture.
 *
 *   GAP-08  One screen's chunk is aborted mid-navigation — exactly what a
 *           showroom wifi drop does. The shell (sidebar, topbar, Sign out)
 *           must stay on screen with a plain-language recovery block that
 *           leads with "Reload the page", the real error must still reach the
 *           console, and the raw error must never reach the screen. Then:
 *           moving to another screen clears the boundary, but coming BACK to
 *           the same menu item fails again even with the network restored,
 *           because React caches a failed lazy import for the life of the tab
 *           — which is why the copy must not offer navigation as the cure.
 *
 *   GAP-09  At 390x844 the order ageing table must label every figure, lead
 *           with Total and Overdue, and show one row per server bucket, so a
 *           future seventh bucket cannot disappear silently.
 *
 *   GAP-11  A download refused for size carries its reason inside the blob
 *           body. The toast must read the server's own sentence ("Narrow the
 *           filters"), not a field-validation message.
 *
 * Every /api call is answered here with synthetic data; the realtime ticket
 * POST is the only write allowed and any other write fails the run.
 *
 *   SUNAAR_QA_BASE=http://127.0.0.1:5510 node web/test/gapg4-shell-recovery.browser.mjs
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { sweepPhoneTouch } from './helpers/phone-touch.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';

const require = createRequire(import.meta.url);
const moduleRoot = process.env.SUNAAR_QA_NODE_MODULES;
const { chromium } = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5510';
const output = evidenceDir();
clearStaleFailure(output, 'gapg4-shell-recovery-failure.png');
const report = { fixtureOnly: true, checks: [], errors: [], phoneLayout: [] };

/* The screen whose chunk we drop. Vite serves it as a module under this exact
   path in dev, so aborting the request is a dropped chunk, not a stub. */
const BROKEN_MODULE = '/src/pages/stock/StockDashboard.jsx';
const BROKEN_ROUTE = '/stock/dashboard';
const WORKING_ROUTE = '/vendors/dashboard';

const user = { id: 999964, role: 'super_admin', account_type: 'admin', full_name: 'Shell recovery QA', branch_ids: [] };

/* Ageing payload shaped exactly like the server's (see
   vendor-orders-dashboard-drill.browser.mjs). SIX buckets, and the fixture
   asserts six rows — a seventh bucket the phone layout dropped is the bug. */
const BUCKET_KEYS = ['0-7', '8-15', '16-30', '31-60', '61+', 'undated'];
const BUCKET_LABELS = ['0–7 days', '8–15 days', '16–30 days', '31–60 days', 'Over 60 days', 'No date recorded'];
const emptyCell = () => ({ orders: 0, entries: 0, pcs: 0, without_commitments: 0, overdue: 0 });
const stageBlock = (overrides, total) => ({
    buckets: Object.fromEntries(BUCKET_KEYS.map((key) => [key, { ...emptyCell(), ...(overrides[key] || {}) }])),
    total: { ...emptyCell(), ...total },
});
const groupStages = () => ({
    sent_to_vendor: stageBlock(
        { '8-15': { orders: 3, entries: 3, pcs: 31 }, undated: { orders: 1, entries: 1, pcs: 0 } },
        { orders: 4, entries: 4, pcs: 31, overdue: 3 },
    ),
});
const ageingPayload = {
    group_by: 'vendor',
    as_of: '2026-09-20T04:30:00.000Z',
    as_of_date_ist: '2026-09-20',
    sla_days: { confirm_after_send: 2, deliver_after_confirm: 15, verify_after_arrival: 2 },
    buckets: BUCKET_KEYS.map((key, index) => ({
        key,
        min: index === 5 ? null : [0, 8, 16, 31, 61][index],
        max: index >= 4 ? null : [7, 15, 30, 60][index],
        drill: key === 'undated' ? { age_undated: 'true' } : { age_min: [0, 8, 16, 31, 61][index] },
    })),
    stages: [{
        key: 'sent_to_vendor', label: 'Sent, not confirmed', age_basis: 'sent_at', sla_days: 2,
        counts: 'orders', pcs_basis: 'outstanding',
        drill: { status: 'sent_to_vendor', age_basis: 'sent_at' },
        overdue_drill: { status: 'sent_to_vendor', age_basis: 'sent_at', age_min: 3 },
    }],
    filters: { vendor_id: null, branch_id: null },
    scope: 'All showrooms',
    groups: [{ id: 2, name: 'Sample Vendor One', filter: { vendor_id: 2 }, stages: groupStages() }],
    totals: { stages: groupStages() },
};
const analyticsPayload = {
    total: 13,
    counts: {
        pending_approval: 3, rejected_by_approver: 1, draft_cart: 2, sent_to_vendor: 4,
        confirmed_by_vendor: 1, dispatched: 1, completed: 5, rejected_by_vendor: 2, cancelled_by_manager: 1,
    },
    by_vendor: [{ vendor_name: 'Sample Vendor One', orders: 7, items: 22 }],
    by_category: [{ category_display: 'Gold Plain', line_items: 9, pieces: 41 }],
    by_branch: [{ branch_code: '0042', branch_name: 'Showroom C', orders: 7 }],
    daily: [{ day: '2026-09-19', orders: 3, sent: 2, confirmed: 1, completed: 1, dropped: 0 }],
    top_products: [{ name: 'Bangles', tag: 'BG-1', pcs: 12, times: 4 }],
};

/* The server's own refusal for an export that asked for too much. It travels
   as the BODY of a blob response, which is the whole point of GAP-11. */
const EXPORT_REFUSAL = 'The export is limited to 5,000 orders. Narrow the filters and export again.';

const state = { dropChunk: true, refuseExport: true };
const writes = [];

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let lastPage = null;
try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', acceptDownloads: true });
    await context.addInitScript((who) => {
        localStorage.setItem('sunaar.token', 'gapg4-shell-recovery-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(who));
    }, user);

    await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/api')) {
            if (url.origin !== new URL(base).origin) return route.abort();
            /* The dropped chunk. */
            if (state.dropChunk && url.pathname.endsWith(BROKEN_MODULE)) return route.abort('failed');
            return route.continue();
        }
        const live = answerLiveEvents(route);
        if (live) return live;
        if (request.method() !== 'GET') {
            writes.push(`${request.method()} ${url.pathname}`);
            return route.fulfill({ status: 405, json: { message: 'This fixture is read-only.' } });
        }
        if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user } });
        if (url.pathname === '/api/vendors/lookup') return route.fulfill({ json: { data: [{ id: 2, vendor_name: 'Sample Vendor One' }] } });
        if (url.pathname === '/api/vendors/orders/analytics') return route.fulfill({ json: analyticsPayload });
        if (url.pathname === '/api/vendors/orders/ageing') return route.fulfill({ json: ageingPayload });
        if (url.pathname === '/api/vendors/orders/export.xlsx') {
            if (!state.refuseExport) {
                return route.fulfill({
                    status: 200,
                    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                    headers: { 'content-disposition': 'attachment; filename="vendor-orders.xlsx"' },
                    body: 'PK-fixture',
                });
            }
            /* A JSON body on a blob request: axios hands the page an undecoded
               Blob, so without readBlobError the 422 fallback wins. */
            return route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ code: 'EXPORT_TOO_LARGE', message: EXPORT_REFUSAL }) });
        }
        return route.fulfill({ json: { data: [], rows: [], pagination: { page: 1, perPage: 15, pages: 0, total: 0 } } });
    });

    const page = await context.newPage();
    lastPage = page;
    page.setDefaultTimeout(30000);
    const consoleErrors = [];
    page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });

    /* ── GAP-08 ──────────────────────────────────────────────────────── */
    /* The owner's scenario is a staff member TAPPING A MENU ITEM while the
       wifi hiccups, so every step below is a client-side route change inside
       one loaded tab — a page.goto would reload the document and hand React a
       fresh lazy cache, which is exactly the state this gap says staff cannot
       reach on their own. */
    /* Batch 18: the anvatrix shell's side navigation lists every allowed screen as a flat link (no collapsible groups). */
    const nav = page.locator('nav.ax-sidenav[aria-label="Main"]');
    const recovery = page.getByRole('alert').filter({ hasText: 'This screen could not open' });
    const stockLink = nav.locator('a[href="/stock/dashboard"]');
    const openStockGroup = async () => {
        await stockLink.first().waitFor();
    };

    await page.goto(`${base}${WORKING_ROUTE}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const ageing = page.getByRole('region', { name: 'Ageing', exact: true });
    await ageing.waitFor();

    await openStockGroup();
    await stockLink.first().click();                       // the chunk is dropped mid-tap
    await recovery.waitFor();

    /* The shell survives: the app is still usable, which is the whole point. */
    await nav.waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'Sign out', exact: true }).waitFor({ state: 'visible' });
    await page.getByRole('link', { name: 'Skip to content', exact: true }).waitFor({ state: 'attached' });
    assert.ok(await nav.getByRole('link').count() > 3, 'the menu is still there to tap');

    /* The way back leads with a reload, and the raw failure never shows. */
    await recovery.getByRole('button', { name: 'Reload the page', exact: true }).waitFor();
    const recoveryText = await recovery.innerText();
    assert.match(recoveryText, /Reload the page to try again/);
    assert.ok(!/dynamically imported|Failed to fetch|TypeError|at \w+/.test(recoveryText), `no raw error on screen: ${recoveryText}`);
    assert.equal(await page.getByText(/Failed to fetch dynamically imported module/).count(), 0, 'the browser error text never reaches a staff member');

    /* …but it is still reported, in full, to the console. */
    assert.ok(consoleErrors.some((line) => line.includes('[RouteErrorBoundary]')),
        `the boundary must log the real error, saw: ${consoleErrors.slice(0, 4).join(' | ')}`);
    await page.screenshot({ path: path.join(output, 'gapg4-route-error-1440.png') });
    report.checks.push('GAP-08: a menu tap whose chunk never arrives leaves the sidebar, topbar and Sign out standing, with a plain recovery block and a page reload');

    /* Another menu item gets a clean mount — the boundary resets on a route
       change, so one failed screen never poisons the next. */
    state.dropChunk = false;
    await nav.locator('a[href="/dashboard"]').first().click();
    await page.waitForURL('**/dashboard', { timeout: 30000 });
    await page.locator('#main-content h1').first().waitFor();
    assert.equal(await recovery.count(), 0, 'the boundary cleared itself for the next screen');
    report.checks.push('GAP-08: a route change clears the boundary, so one failed screen never poisons the next');

    /* Back to the SAME menu item with the network healthy: React kept the
       failed import for the life of the tab, so it fails again. Navigation is
       not the cure — only the reload the block leads with is. */
    await openStockGroup();
    await stockLink.first().click();
    await recovery.waitFor();
    assert.equal(await nav.count(), 1, 'the shell is still standing on the repeat failure');
    report.checks.push('GAP-08: tapping the same menu item again fails again even with the network back — the copy leads with a reload for a reason');

    /* ── GAP-11 ──────────────────────────────────────────────────────── */
    await page.goto(`${base}${WORKING_ROUTE}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await ageing.waitFor();
    await page.getByRole('button', { name: 'Orders XLSX', exact: true }).click();
    const refusal = page.locator('.t-toast').filter({ hasText: 'Narrow the filters' });
    await refusal.waitFor();
    const refusalText = (await refusal.innerText()).trim();
    assert.equal(refusalText, EXPORT_REFUSAL, 'the toast must be the server’s own reason');
    assert.ok(!/fields/i.test(refusalText), 'never a field-validation message for a size refusal');
    assert.ok(!/status code|EXPORT_TOO_LARGE/.test(refusalText), 'never a code');
    report.checks.push(`GAP-11: a refused download reads "${EXPORT_REFUSAL}"`);

    /* ── GAP-09: the phone layout ────────────────────────────────────── */
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${base}${WORKING_ROUTE}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await ageing.waitFor();
    /* Batch 18: each ageing row is an anvatrix RecordList card; its labelled figures are the card's facts. */
    const cards = ageing.locator('.ax-list-card');
    await cards.first().waitFor();
    const vendorCard = cards.filter({ has: page.locator('.ax-list-title', { hasText: 'Sample Vendor One' }) }).first();
    await vendorCard.waitFor();
    await vendorCard.locator('button.ax-list-head').click();
    assert.equal(await vendorCard.locator('button.ax-list-head').getAttribute('aria-expanded'), 'true');

    const labels = (await vendorCard.locator('.ax-list-fact-k').allInnerTexts()).map((text) => text.trim());
    assert.deepEqual(labels.slice(0, 2), ['Total', 'Overdue'],
        'the two figures that say which vendor to chase lead the card, and they are labelled');
    assert.deepEqual(labels.slice(2), BUCKET_LABELS,
        'every server bucket keeps a labelled row — a seventh bucket cannot disappear silently');
    assert.equal(labels.length, 2 + BUCKET_LABELS.length);

    const values = await vendorCard.locator('.ax-list-fact-v').allInnerTexts();
    const valueFor = (label) => values[labels.indexOf(label)]?.trim();
    assert.equal(valueFor('Total'), '4', 'the row total is the desktop figure');
    assert.equal(valueFor('Overdue'), '3', 'so is the overdue count');
    assert.equal(valueFor('No date recorded'), '1', 'the bucket the fallback used to drop');
    assert.equal(valueFor('0–7 days'), '0', 'an observed zero still reads 0, never blank');

    /* The unlabelled meta slot is what put a bare bucket figure under the
       vendor name with nothing saying what it was. */
    assert.equal(await vendorCard.locator('.ax-list-meta').count(), 0, 'no unlabelled figure under the title');
    assert.equal((await vendorCard.locator('.ax-list-figure').innerText()).trim(), valueFor('Total'), 'the one figure in the card head is the labelled Total, never a bare bucket');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'no horizontal page scroll at 390px');
    await page.screenshot({ path: path.join(output, 'gapg4-ageing-390.png'), fullPage: true });
    report.checks.push('GAP-09: at 390px the ageing card labels Total, Overdue and all six buckets, with no unlabelled meta figure');
    /* Phone layout (owner request 24-Sep-2026): the orders dashboard with the
       vendor's ageing card open, at 360 / 390 / 430 on a touch screen. */
    await sweepPhoneTouch(page, WORKING_ROUTE, { results: report.phoneLayout, open: async () => {
        await page.goto(`${base}${WORKING_ROUTE}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await vendorCard.waitFor();
        await vendorCard.locator('button.ax-list-head').click();
        await page.waitForFunction(() => !document.querySelector('.ax-skel-group'));
    } });
    report.checks.push('GAP-09: the orders dashboard passes the phone layout probe at 360, 390 and 430');

    assert.deepEqual(writes, [], 'only the realtime ticket POST is allowed');
    report.passed = true;
    lastPage = null;
    await context.close();
} catch (error) {
    report.errors.push(error.message);
    if (lastPage) {
        report.failureUrl = lastPage.url();
        await lastPage.screenshot({ path: path.join(output, 'gapg4-shell-recovery-failure.png'), fullPage: true }).catch(() => {});
    }
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'gapg4-shell-recovery.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ passed: true, checks: report.checks.length }));
