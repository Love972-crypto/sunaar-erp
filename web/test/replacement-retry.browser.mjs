import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { assertPhoneLayout, sweepPhoneLayout } from './helpers/mobile-probe.mjs';
// Evidence goes to SUNAAR_QA_EVIDENCE_DIR (default: the canonical evidence folder).
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir('replacement-retry-browser.json');
clearStaleFailure(evidenceDir(), 'replacement-retry-failure.png');
const user = { id: 999999, role: 'super_admin', account_type: 'admin', branch_ids: [4], full_name: 'Replacement QA' };
/* A row is one design (owner, 18-Oct-2026); this one has a single piece, named in pieceKeys. */
const row = { id: 'QA-TAG', saleDate: '2026-09-12', branchCode: 'QA', invoiceNo: 'QA-INVOICE', tagId: 'QA-TAG', showroomName: 'Fixture Showroom', category: 'pjws', productName: 'Fixture Ring', vendorName: 'Fixture Vendor', portalVendorId: 2, portalVendorName: 'Fixture Vendor', vendorProductCode: 'PRODUCT-QA', netWeight: 5, grossWeight: 5, age: 10, ageInHo: 10, queueStatus: 'ready', readyToSend: true, currentEligible: true,
    pieceKeys: [{ saleDate: '2026-09-12', branchCode: 'QA', invoiceNo: 'QA-INVOICE', tagId: 'QA-TAG' }], pieceCount: 1 };
const report = { fixtureOnly: true, checks: [], viewports: [], errors: [] };
const requests = [];
const previews = [];
const unexpectedWrites = [];
let previewMode = 'ready';
const previewItem = { saleDate: '2026-09-12', branchCode: 'QA', invoiceNo: 'QA-INVOICE', tagId: 'QA-TAG' };
await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let currentPage;
try {
    /* A phone is a touch screen: Anvatrix sizes 44px touch targets by pointer
       (bundle.css @media (pointer: coarse)), so the context reports touch. */
    const context = await browser.newContext({ hasTouch: true });
    await context.addInitScript(user => { localStorage.setItem('sunaar.token', 'isolated-replacement-fixture'); localStorage.setItem('sunaar.user', JSON.stringify(user)); }, user);
    await context.route('**/*', async route => {
        const request = route.request(), url = new URL(request.url());
        if (!url.pathname.startsWith('/api/')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        const live = answerLiveEvents(route); if (live) return live;
        if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user } });
        if (url.pathname === '/api/sales/what-is-sold/capacity-preview' && request.method() === 'POST') {
            previews.push({ sendsSoFar: requests.length, mode: previewMode, payload: request.postDataJSON() });
            if (previewMode === 'blocked') {
                /* The norm never blocks a What Is Sold piece (owner decision 4-Oct-2026); a queue change does. */
                return route.fulfill({ json: { ready: false, normLimit: false, checkedAt: '2026-09-12T06:00:00Z', items: [{ ...previewItem, ready: false, code: 'STALE_ITEMS', message: 'Fixture piece is no longer eligible.' }] } });
            }
            /* U075: the check cannot complete (an outage), or it answers without any piece decisions. */
            if (previewMode === 'unavailable') return route.fulfill({ status: 503, json: { message: 'Fixture capacity outage' } });
            /* Two shapes answer "ready" without deciding anything: an empty items array
               (CLEANUP-R1-G8-FU1, which used to read "All 0 pieces are within their norm
               allowance") and no items key at all. Both must fall to the warning. */
            if (previewMode === 'no-decisions') return route.fulfill({ json: { ready: true, checkedAt: '2026-09-12T06:00:00Z', items: [] } });
            if (previewMode === 'no-items') return route.fulfill({ json: { ready: true, checkedAt: '2026-09-12T06:00:00Z' } });
            return route.fulfill({ json: { ready: true, normLimit: false, checkedAt: '2026-09-12T06:00:00Z', items: [{ ...previewItem, ready: true, normCode: 'NORM_CAP_EXCEEDED', norm: 5, stock: 7, commitments: 0, requested: 1, allowance: 0 }] } });
        }
        if (url.pathname === '/api/sales/what-is-sold/send-to-vendor') {
            requests.push({ payload: request.postDataJSON(), key: request.headers()['idempotency-key'] });
            if (requests.length === 1) return route.fulfill({ status: 503, json: { message: 'Uncertain fixture result' } });
            return route.fulfill({ json: { batchId: 'QA-BATCH', updated: 1, orders: [{ id: 99, orderNo: 'QA-ORDER', vendorId: 2, vendorName: 'Fixture Vendor', branchId: 4, status: 'sent_to_vendor' }], replayed: true } });
        }
        if (url.pathname === '/api/sales/what-is-sold') return route.fulfill({ json: { rows: [row], freshness: { ready: true }, summary: { eligible: 1, pending: 1, readyToSend: 1 }, facets: { showrooms: [{ code: 'QA', name: 'Fixture Showroom' }], vendors: ['Fixture Vendor'], portalVendors: [{ id: 2, name: 'Fixture Vendor' }] }, pagination: { page: 1, perPage: 15, pages: 1, total: 1 } } });
        /* A row's Send order reads the vendor's ready designs first (owner, 18-Oct-2026). */
        if (url.pathname === '/api/sales/what-is-sold/ready-rows') return route.fulfill({ json: { rows: [row], total: 1, truncated: false, limit: 1000 } });
        if (request.method() !== 'GET') {
            unexpectedWrites.push(`${request.method()} ${url.pathname}`);
            return route.fulfill({ status: 405, json: { message: 'The fixture refuses unexpected writes.' } });
        }
        return route.fulfill({ json: { rows: [], data: [], resources: [], pagination: { page: 1, pages: 0, total: 0, perPage: 15 } } });
    });
    const page = currentPage = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => report.errors.push(error.message));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/sales/what-is-sold`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    /* Queue rows are RecordList cards (batch 18): Send order sits in the card body, so open the card first. */
    const sendOrder = async () => {
        const card = page.locator('.ax-list-card').filter({ has: page.locator('button.ax-list-head') }).first();
        const head = card.locator('button.ax-list-head');
        if (await head.getAttribute('aria-expanded') !== 'true') await head.click();
        /* Row actions are refused while the queue refetches (actionsReady), so a
           click that lands mid-refetch is retried until the drawer opens. */
        for (let attempt = 0; ; attempt += 1) {
            await card.getByRole('button', { name: 'Send order', exact: true }).click();
            try { await page.locator('.ax-drawer-scrim[data-state="open"] .ax-drawer').waitFor({ timeout: 3000 }); return; } catch (error) { if (attempt >= 3) throw error; }
        }
    };
    report.coarsePointer = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
    /* Phone layout (owner, 24-Sep-2026: "Mobile me UI ache se align nahi hai"):
       What Is Sold at 360 / 390 / 430 on this touch screen, the queue as opened
       and with the first card open on its Send order action
       (web/test/helpers/mobile-probe.mjs). Nothing is sent. */
    report.phoneLayout = [];
    /* The queue figures and a card's actions are held to the tile and row rules too. */
    const wisProbe = { tiles: ['.wis-summary'], rows: ['.wis-results .ax-list-actions'] };
    const openQueue = async () => {
        await page.goto(`${base}/sales/what-is-sold`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.locator('.ax-list-card').filter({ has: page.locator('button.ax-list-head') }).first().waitFor();
    };
    await sweepPhoneLayout(page, '/sales/what-is-sold', { ...wisProbe, results: report.phoneLayout, open: openQueue });
    await sweepPhoneLayout(page, '/sales/what-is-sold card open', {
        ...wisProbe,
        results: report.phoneLayout,
        open: async () => {
            await openQueue();
            const card = page.locator('.ax-list-card').filter({ has: page.locator('button.ax-list-head') }).first();
            await card.locator('button.ax-list-head').click();
            await card.getByRole('button', { name: 'Send order', exact: true }).waitFor();
        },
    });
    assert.equal(requests.length, 0, 'the phone probe sends nothing');
    await page.setViewportSize({ width: 1440, height: 900 });
    await openQueue();
    await sendOrder();
    /* Owner decision 4-Oct-2026: one line says the norm does not apply; the piece's
       norm figures sit beside it, and over the norm it is still ordered. */
    await page.getByText('The norm limit does not apply to What Is Sold orders. Norm figures are shown for information.', { exact: true }).waitFor();
    assert.equal(previews.length, 1, 'the first send review checks capacity once');
    assert.deepEqual(previews[0].payload.items.map((item) => item.tagId), ['QA-TAG']);
    assert.equal(await page.getByText(/You can still send/).count(), 0);
    const normFacts = page.locator(`${'.ax-drawer-scrim[data-state="open"] .ax-drawer'} .wis-order-line__norm`);
    assert.match((await normFacts.textContent()).replace(/\s+/g, ' '), /NORM\s*Norm 5 pcs\s*Stock 7 pcs\s*Incoming 0 pcs\s*Allowance 0 pcs\s*Above norm\. It is still ordered\./);
    assert.equal(await page.getByRole('button', { name: /Create & Send 1 Order/ }).isDisabled(), false, 'over the norm, the piece is still sent');
    assert.equal(await page.locator('.ax-drawer-scrim[data-state="open"] .wis-order-group legend').textContent(), 'Fixture Vendor', 'no account number');
    report.checks.push('first send review runs one capacity preview, says the norm does not apply and shows the norm figures beside the piece');
    await page.getByRole('button', { name: /Create & Send 1 Order/ }).click();
    await page.getByText('The send result could not be confirmed.', { exact: false }).waitFor();
    assert.equal(requests.length, 1);
    assert.ok(requests[0].key?.length >= 8);
    assert.equal(await page.getByLabel('VENDOR INSTRUCTIONS', { exact: false }).isDisabled(), true);
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.getByRole('button', { name: 'Check result of send', exact: true }).waitFor();
    report.checks.push('initial send includes a stable key', 'unknown result preserves exact payload and freezes editing', 'reload restores the unresolved send without submitting');
    assert.equal(requests.length, 1);
    const retry = page.getByRole('button', { name: 'Check result of send', exact: true });
    // A viewport change re-lays out the open drawer, and its CSS transition can
    // still be moving when the resize resolves. Measure only settled geometry:
    // wait for finite drawer animations, then for two identical frames.
    const openDrawer = '.ax-drawer-scrim[data-state="open"] .ax-drawer';
    const settledBox = async locator => {
        await page.locator(openDrawer).evaluate(drawer => Promise.all(drawer.getAnimations({ subtree: true })
            .filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime))
            .map(animation => animation.finished.catch(() => null))));
        let previous = null;
        for (let attempt = 0; attempt < 60; attempt++) {
            const box = await locator.boundingBox();
            if (box && previous && ['x', 'y', 'width', 'height'].every(key => Math.abs(box[key] - previous[key]) < 0.5)) return box;
            previous = box;
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        }
        throw new Error('Drawer geometry did not settle');
    };
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        const button = await settledBox(retry);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Body overflow at ${width}`);
        assert.ok(button.height >= 44 && button.x >= 0 && button.x + button.width <= width + 1, `Retry button at ${width}: ${JSON.stringify(button)}`);
        assert.equal((await retry.textContent()).trim(), 'Check result', `Short visible retry label at ${width}`);
        assert.ok(await retry.evaluate(node => node.scrollWidth <= node.clientWidth + 1), `Retry label fits its button at ${width}`);
        const footer = await page.locator(`${openDrawer} .ax-drawer-foot`).boundingBox();
        assert.ok(footer.x >= -1 && footer.x + footer.width <= width + 1, `Drawer footer inside viewport at ${width}`);
        report.viewports.push({ width, height: Math.round(button.height), left: Math.round(button.x), right: Math.round(button.x + button.width) });
        /* The open send review on a phone: only the drawer is measured (the
           page behind it was probed above). */
        if (width <= 430) {
            await assertPhoneLayout(page, `send review drawer ${width}`, {
                results: report.phoneLayout, checks: ['overflow', 'edges', 'rows', 'touch'], ignore: ['.ax-app > :not(.ax-drawer-scrim)'],
            });
        }
    }
    report.checks.push('retry button is at least 44px, fully inside the viewport and its label fits at all 8 widths');
    await page.getByRole('button', { name: 'Check result of send', exact: true }).click();
    await page.getByRole('button', { name: 'Close confirmation', exact: true }).waitFor();
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[0], requests[1]);
    assert.equal(await page.evaluate(() => Object.keys(sessionStorage).filter(key => key.startsWith('sunaar.replacement-request:')).length), 0);
    assert.equal(previews.length, 1, 'an unconfirmed send is checked with the same request, never re-previewed');
    report.checks.push('retry reuses identical key and payload', 'only confirmed result clears saved request', 'no capacity preview while the send result is unconfirmed');

    /* Blocked variant: a refused piece keeps Create & Send disabled. */
    previewMode = 'blocked';
    await page.getByRole('button', { name: 'Close confirmation', exact: true }).click();
    await page.setViewportSize({ width: 1440, height: 900 });
    await sendOrder();
    /* One line, and the reasons in a dialog (owner request 4-Oct-2026). */
    await page.getByText('1 of 1 design cannot be sent.', { exact: true }).waitFor();
    assert.equal(previews.length, 2);
    assert.equal(await page.getByRole('button', { name: /Create & Send 1 Order/ }).isDisabled(), true);
    assert.equal(await page.getByText('Fixture piece is no longer eligible.', { exact: true }).count(), 0, 'the reason waits in the dialog');
    await page.getByRole('button', { name: 'See why', exact: true }).click();
    const issues = page.getByRole('alertdialog');
    await issues.getByText('Fixture piece is no longer eligible.', { exact: true }).waitFor();
    await issues.getByText('Fixture Ring (PRODUCT-QA) · Internal tag QA-TAG · Invoice QA-INVOICE', { exact: true }).waitFor();
    await issues.locator('.ax-modal-foot').getByRole('button', { name: 'Close', exact: true }).click();
    await issues.waitFor({ state: 'detached' });
    await page.locator(openDrawer).waitFor();
    report.checks.push('a piece the send would refuse keeps Create & Send disabled; its reason opens in a dialog');

    /* Owner decision U075: if the pre-check cannot run, Send stays allowed with a
       warning (the send itself re-checks every piece and is all-or-nothing).
       Create & Send is asserted enabled but never clicked, so no extra send is made. */
    const reviewAgain = async (mode) => {
        await page.locator(openDrawer).getByRole('button', { name: 'Cancel', exact: true }).click();
        await page.locator(openDrawer).waitFor({ state: 'detached' });
        previewMode = mode;
        const before = previews.length;
        await sendOrder();
        await page.getByText(/You can still send/).waitFor();
        assert.equal(previews.length, before + 1, `the ${mode} review runs one capacity preview`);
    };
    await reviewAgain('unavailable');
    await page.getByText(/Fixture capacity outage You can still send/).waitFor();
    assert.equal(await page.getByRole('button', { name: /Create & Send 1 Order/ }).isDisabled(), false, 'an outage never blocks the send');
    report.checks.push('an unavailable capacity check keeps Create & Send enabled with a warning');
    for (const mode of ['no-decisions', 'no-items']) {
        await reviewAgain(mode);
        await page.getByText(/The capacity check returned no piece decisions\. You can still send/).waitFor();
        assert.equal(await page.getByRole('button', { name: /Create & Send 1 Order/ }).isDisabled(), false, `a ${mode} preview never blocks the send`);
        assert.equal(await page.getByText(/norm limit does not apply/).count(), 0,
            `a ${mode} preview never claims the pieces were checked`);
    }
    report.checks.push('a capacity preview with an empty items array, and one with no items key, both keep Create & Send enabled with a warning');
    assert.equal(requests.length, 2, 'the warning variants never send');
    assert.deepEqual(unexpectedWrites, [], 'only the ticket, preview and send POSTs are allowed');
    assert.deepEqual(report.errors, []);
} catch (error) {
    report.errors.push(error.message);
    if (currentPage) await currentPage.screenshot({ path: evidenceDir('replacement-retry-failure.png'), fullPage: true });
    throw error;
} finally {
    await fs.mkdir(path.dirname(output), { recursive: true });
    await fs.writeFile(output, JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify(report, null, 2));
