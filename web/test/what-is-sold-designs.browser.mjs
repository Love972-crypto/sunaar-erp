/* What Is Sold: one row per vendor tag id (owner decisions of 18-Oct-2026).
 *
 * A row is one design: the pieces of one showroom and recipient with the same
 * vendor tag id. The list names them in pieceKeys, the row's own piece first.
 *
 * What it proves:
 *   1. Counts and labels say designs; a design's other pieces are not shown
 *      anywhere (no tag, no invoice, no count).
 *   2. A design with three pieces is checked and sent with all three piece
 *      keys in one request, each with the row's portal vendor, and the drawer
 *      shows it as ONE line of quantity 1.
 *   3. A preview that refuses the design's pieces counts one design, and its
 *      reason names only the design's own piece.
 *   4. "Select all ready (N)" selects ready designs on both pages; the
 *      selection stays across pages, the drawer makes one order per vendor and
 *      showroom, and a filter change clears it. A cut list says how many of
 *      the ready designs were selected.
 *   5. A row's "Send order" asks for that portal vendor's ready designs
 *      (portalVendorId) and brings them all in (one order per showroom), and
 *      nothing opens or is sent when that list cannot be read.
 *   6. The vendor-facing preview has no gross or net weight; Category reads
 *      on one line beside a carat.
 *   7. A slow vendor list gives way to a Skip opened meanwhile (its button
 *      says Loading… in the same box); Skip sends every piece of the design,
 *      reports one design and keeps the rest of the selection.
 *   8. The two select controls share one top and height, and at 390 (with a
 *      4-digit count) they keep one height and never overlap.
 *   9. Refresh re-reads selected designs on other pages and drops one that
 *      was sent elsewhere.
 *  10. A send refused for a changed design keeps the drawer; "Leave these out"
 *      drops it and the rest is checked and sent.
 *  11. A send over the server's request limit is refused in designs, with no call.
 *
 * Every /api call is answered with synthetic data; any other write fails the
 * run. Run through web/test/run-fixtures.mjs (fixture-mode Vite, one browser).
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir('what-is-sold-designs-browser.json');
clearStaleFailure(evidenceDir(), 'what-is-sold-designs-failure.png');
await assertFixtureServer(base);

const user = { id: 999999, role: 'super_admin', account_type: 'admin', branch_ids: [4], full_name: 'Designs QA' };
const piece = (saleDate, branchCode, invoiceNo, tagId) => ({ saleDate, branchCode, invoiceNo, tagId });
const SHOWROOMS = { S1: 'Showroom One', S2: 'Showroom Two' };
const VENDORS = { 21: 'ALPHA JEWELS', 22: 'BETA GEMS' };
const design = ({ pieces, vendorId, code, productName, category = 'pjws', diamondCarat = null, ...fields }) => ({
    id: `${pieces[0].branchCode}-${pieces[0].tagId}`,
    sourceKey: pieces[0], ...pieces[0],
    showroomName: SHOWROOMS[pieces[0].branchCode],
    category, categoryLabel: category === 'pjws' ? 'PJWS Jewellery' : 'Diamond Jewellery',
    productName, vendorName: VENDORS[vendorId] || 'GAMMA WORKS',
    portalVendorId: vendorId ?? null, portalVendorName: VENDORS[vendorId] || '',
    vendorProductCode: code, vendorTagId: code,
    netWeight: 2.345, grossWeight: 2.678, diamondCarat, age: 12, ageInHo: 20,
    status: 'pending', workflowStatus: 'pending', queueStatus: 'ready', readyToSend: true, currentEligible: true,
    pieceKeys: pieces, pieceCount: pieces.length,
    ...fields,
});

/* Page 1: a three-piece design, two single designs and a blocked one. Page 2: two more. */
const RING = design({
    pieces: [piece('2026-10-16', 'S1', 'INV-101', 'T-1001'), piece('2026-10-16', 'S1', 'INV-102', 'T-1002'), piece('2026-10-17', 'S1', 'INV-103', 'T-1003')],
    vendorId: 21, code: 'A-RING-01', productName: 'SOLITAIRE RING', category: 'diamond-jewellery', diamondCarat: 0.14,
});
const PENDANT = design({ pieces: [piece('2026-10-16', 'S1', 'INV-104', 'T-2001')], vendorId: 22, code: 'B-PEND-07', productName: 'PENDANT' });
const CHAIN = design({ pieces: [piece('2026-10-16', 'S2', 'INV-201', 'T-3001')], vendorId: 21, code: 'A-CHAIN-02', productName: 'CHAIN' });
const TOPS = design({
    pieces: [piece('2026-10-16', 'S1', 'INV-105', 'T-4001')], vendorId: null, code: 'G-TOP-04', productName: 'TOPS',
    queueStatus: 'blocked', readyToSend: false, blockReasonCode: 'VENDOR_NOT_MAPPED', blockReason: 'The sales vendor is not mapped to a portal account.',
});
const EARRINGS = design({
    pieces: [piece('2026-10-17', 'S1', 'INV-106', 'T-5001'), piece('2026-10-17', 'S1', 'INV-107', 'T-5002')],
    vendorId: 21, code: 'A-EAR-03', productName: 'EARRINGS', category: 'diamond-jewellery', diamondCarat: 0.3,
});
const BANGLE = design({ pieces: [piece('2026-10-17', 'S2', 'INV-202', 'T-6001')], vendorId: 22, code: 'B-BAN-09', productName: 'BANGLE' });
/* EARRINGS (page 2) can be sent from another screen: it then leaves the ready
   list, shows as sent on page 2, and the check and the send refuse its pieces. */
const EARRINGS_SENT = { ...EARRINGS, status: 'ordered', workflowStatus: 'ordered', queueStatus: 'sent', readyToSend: false, portalOrderId: 77, portalOrderNo: 'QA-ELSEWHERE-77' };
let earringsSent = false;
const pages = () => [[RING, PENDANT, CHAIN, TOPS], [earringsSent ? EARRINGS_SENT : EARRINGS, BANGLE]];
const readyRows = () => [RING, PENDANT, CHAIN, ...(earringsSent ? [] : [EARRINGS]), BANGLE];
const READY = [RING, PENDANT, CHAIN, EARRINGS, BANGLE];
const isEarringsPiece = (item) => EARRINGS.pieceKeys.some((key) => key.tagId === item.tagId);
/* One design of more pieces than one request may carry (the server's 2000). */
const HUGE = design({
    pieces: Array.from({ length: 2001 }, (_, i) => piece('2026-10-17', 'S1', `INV-H${i}`, `T-H${String(i).padStart(4, '0')}`)),
    vendorId: 21, code: 'A-SET-99', productName: 'BRIDAL SET',
});
/* The pieces that are not their design's own: never on screen. */
const HIDDEN = ['T-1002', 'T-1003', 'INV-102', 'INV-103', 'T-5002', 'INV-107', 'T-H0001', 'INV-H1'];
const sendKeys = (rows) => rows.flatMap((row) => row.pieceKeys.map((key) => ({ ...key, expectedPortalVendorId: row.portalVendorId })));

const report = { fixtureOnly: true, checks: [], listReads: [], readyReads: [], previews: [], sends: [], actions: [], unexpectedWrites: [], errors: [] };
let previewMode = 'ready';
let readyMode = 'ok';
let readyDelay = 0;
let summaryReady = 5;
let nextOrderId = 500;

const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let currentPage;
try {
    const context = await browser.newContext();
    await context.addInitScript((u) => {
        localStorage.setItem('sunaar.token', 'isolated-what-is-sold-designs-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(u));
        window.confirm = () => { throw new Error('window.confirm is not used'); };
    }, user);
    await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/api/')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        const live = answerLiveEvents(route); if (live) return live;
        const p = url.pathname;
        const method = request.method();
        if (p === '/api/auth/me') return route.fulfill({ json: { user } });
        if (p === '/api/sales/what-is-sold' && method === 'GET') {
            const pageNo = Math.min(2, Math.max(1, Number(url.searchParams.get('page')) || 1));
            report.listReads.push(Object.fromEntries(url.searchParams));
            return route.fulfill({ json: {
                rows: pages()[pageNo - 1], freshness: { ready: true },
                summary: { eligible: 6, pending: summaryReady, ready: summaryReady, blocked: 1, sent: earringsSent ? 1 : 0, attention: 0 },
                facets: { showrooms: Object.entries(SHOWROOMS).map(([code, name]) => ({ code, name })), vendors: ['ALPHA JEWELS', 'BETA GEMS', 'GAMMA WORKS'],
                    portalVendors: Object.entries(VENDORS).map(([id, name]) => ({ id: Number(id), name })) },
                pagination: { page: pageNo, perPage: 50, pages: 2, total: 6 },
            } });
        }
        if (p === '/api/sales/what-is-sold/ready-rows' && method === 'GET') {
            const params = Object.fromEntries(url.searchParams);
            report.readyReads.push(params);
            const delay = readyDelay;
            if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
            if (readyMode === 'fail') return route.fulfill({ status: 503, json: { message: 'Fixture ready list outage' } });
            if (readyMode === 'truncated') return route.fulfill({ json: { rows: READY.slice(0, 3), total: READY.length, truncated: true, limit: 3 } });
            if (readyMode === 'huge') return route.fulfill({ json: { rows: [HUGE], total: 1, truncated: false, limit: 1000 } });
            /* portalVendorId keeps one portal vendor's designs, as the server does before its limit. */
            const rows = readyRows().filter((row) => !params.portalVendorId || String(row.portalVendorId) === params.portalVendorId);
            return route.fulfill({ json: { rows, total: rows.length, truncated: false, limit: 1000 } });
        }
        if (p === '/api/sales/what-is-sold/capacity-preview' && method === 'POST') {
            const payload = request.postDataJSON();
            report.previews.push({ mode: previewMode, payload });
            const ringRefused = (item) => previewMode === 'blocked-ring' && RING.pieceKeys.some((key) => key.tagId === item.tagId);
            const sentElsewhere = (item) => earringsSent && isEarringsPiece(item);
            const items = payload.items.map((item) => ({
                saleDate: item.saleDate, branchCode: item.branchCode, invoiceNo: item.invoiceNo, tagId: item.tagId,
                portalVendorId: item.expectedPortalVendorId, ready: !ringRefused(item) && !sentElsewhere(item),
                code: ringRefused(item) ? 'STALE_ITEMS' : sentElsewhere(item) ? 'INVALID_TRANSITION' : null,
                message: ringRefused(item) ? 'Fixture design changed after the list loaded.' : sentElsewhere(item) ? 'Fixture design was sent from another screen.' : null,
                normCode: null, norm: 4, stock: 2, commitments: 0, requested: 1, allowance: 2,
            }));
            const blocked = items.filter((item) => !item.ready).length;
            return route.fulfill({ json: { ready: blocked === 0, normLimit: false, checkedAt: '2026-10-18T06:00:00Z', items } });
        }
        if (p === '/api/sales/what-is-sold/send-to-vendor' && method === 'POST') {
            const payload = request.postDataJSON();
            report.sends.push({ payload, key: request.headers()['idempotency-key'] });
            if (earringsSent && payload.items.some(isEarringsPiece)) {
                return route.fulfill({ status: 409, json: { code: 'INVALID_TRANSITION', message: 'One or more pieces were already actioned. Nothing was sent.' } });
            }
            const groups = [...new Set(payload.items.map((item) => `${item.expectedPortalVendorId}::${item.branchCode}`))];
            return route.fulfill({ json: {
                batchId: `QA-BATCH-${report.sends.length}`, updated: payload.items.length,
                orders: groups.map((key) => {
                    const [vendorId] = key.split('::');
                    const id = nextOrderId++;
                    return { id, orderNo: `QA-WIS-${id}`, vendorId: Number(vendorId), vendorName: VENDORS[vendorId], status: 'sent_to_vendor' };
                }),
                items: payload.items,
            } });
        }
        if (p === '/api/sales/what-is-sold/actions' && method === 'POST') {
            const payload = request.postDataJSON();
            report.actions.push(payload);
            return route.fulfill({ json: { batchId: 'QA-ACTION', updated: payload.items.length } });
        }
        if (method !== 'GET') {
            report.unexpectedWrites.push(`${method} ${p}`);
            return route.fulfill({ status: 405, json: { message: 'The fixture refuses unexpected writes.' } });
        }
        return route.fulfill({ json: { rows: [], data: [], resources: [], pagination: { page: 1, pages: 0, total: 0, perPage: 15 } } });
    });

    const page = currentPage = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', (error) => report.errors.push(error.message));
    await page.setViewportSize({ width: 1440, height: 900 });

    const openDrawer = '.ax-drawer-scrim[data-state="open"] .ax-drawer';
    const drawer = page.locator(openDrawer);
    const bulkBar = page.locator('.bulk-action-bar');
    const text = (value) => String(value || '').replace(/\s+/g, ' ').trim();
    const cardOf = (productName) => page.locator('.ax-list-card').filter({ has: page.locator('.ax-list-title', { hasText: productName }) }).first();
    const openCard = async (productName) => {
        const card = cardOf(productName);
        const head = card.locator('button.ax-list-head');
        if (await head.getAttribute('aria-expanded') !== 'true') await head.click();
        return card;
    };
    const assertNothingHidden = async (where) => {
        const shown = await page.evaluate(() => document.body.textContent);
        for (const hidden of HIDDEN) assert.ok(!shown.includes(hidden), `${where}: the other piece ${hidden} is not shown`);
        assert.doesNotMatch(shown, /\b\d+ (?:replacement )?pieces?\b/i, `${where}: no piece count is shown`);
    };
    const drawerGroups = async () => drawer.locator('.wis-order-group').evaluateAll((groups) => groups.map((group) => ({
        vendor: group.querySelector('legend')?.textContent.trim(),
        destination: group.querySelector('.wis-order-group__destination strong')?.textContent.trim(),
        designs: group.querySelector('.wis-order-group__destination small')?.textContent.trim(),
        lines: [...group.querySelectorAll('.wis-order-line__item > strong')].map((node) => node.textContent.trim()),
    })));
    const cancelDrawer = async () => {
        await drawer.getByRole('button', { name: 'Cancel', exact: true }).click();
        await drawer.waitFor({ state: 'detached' });
    };
    const waitReadyCheck = () => page.getByText('The norm limit does not apply to What Is Sold orders. Norm figures are shown for information.', { exact: true }).waitFor();

    await page.goto(`${base}/sales/what-is-sold`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await cardOf('SOLITAIRE RING').waitFor();

    /* ═══ 1. Designs, and nothing of the other pieces ═══ */
    assert.equal(text(await page.locator('#wis-replacement-queue').getByText(/in current filters$/).textContent()), '6 designs in current filters');
    assert.match(text(await page.locator('.ax-pager-stats').textContent()), /Designs: 6/);
    await page.getByText('Rule-matched designs', { exact: true }).waitFor();
    await openCard('SOLITAIRE RING');
    await assertNothingHidden('the list');
    report.checks.push('counts say designs; a design shows only its own piece');

    /* ═══ 8a. One row of select controls: same top and height ═══ */
    const selectPage = page.locator('label.ax-check').filter({ hasText: 'Select ready on this page' });
    const selectAll = page.locator('label.ax-check').filter({ hasText: /Select all ready \(/ });
    await selectAll.waitFor();
    assert.equal(text(await selectAll.locator('.ax-check-text').textContent()), 'Select all ready (5)');
    /* The control is used only once the list has settled (it is off while the list refetches). */
    const selectAllSettled = () => page.waitForFunction(() => {
        const box = [...document.querySelectorAll('label.ax-check')].find((label) => label.textContent.includes('Select all ready'))?.querySelector('input');
        return box && !box.disabled && !box.checked && !document.querySelector('.wis-refreshing');
    });
    const bulkText = (expected) => page.waitForFunction((value) => document.querySelector('.wis-bulk-vendor')?.textContent.replace(/\s+/g, ' ').trim() === value, expected);
    const [pageBox, allBox] = [await selectPage.boundingBox(), await selectAll.boundingBox()];
    assert.ok(Math.abs(pageBox.y - allBox.y) < 1 && Math.abs(pageBox.height - allBox.height) < 1, `select controls align: ${JSON.stringify({ pageBox, allBox })}`);
    report.checks.push('the two select controls share one top and height');

    /* ═══ 2 + 6. A three-piece design: one line, all pieces in one request, no weights for the vendor ═══ */
    const ringCard = await openCard('SOLITAIRE RING');
    await ringCard.locator('label.ax-check').filter({ has: page.getByText('Select', { exact: true }) }).click();
    assert.equal(text(await bulkBar.locator('.wis-bulk-vendor').textContent()), '1 design → 1 portal order');
    await bulkBar.getByRole('button', { name: 'Send portal order', exact: true }).click();
    await drawer.waitFor();
    await waitReadyCheck();
    assert.equal(report.previews.length, 1);
    assert.deepEqual(report.previews[0].payload.items, sendKeys([RING]), 'the preview checks every piece of the design');
    assert.deepEqual(await drawerGroups(), [{ vendor: 'ALPHA JEWELS', destination: 'Showroom One', designs: '1 design', lines: ['SOLITAIRE RING'] }]);
    const lineSpecs = (await drawer.locator('.wis-order-line__item .wis-order-line__specs > span').allTextContents()).map(text);
    assert.deepEqual(lineSpecs, ['Qty 1', 'Category Diamond Jewellery', 'Diamond 0.14 ct'], 'one line of quantity 1 with what the vendor reads');
    /* Qty and Diamond share a row; Category has its own and reads on one line. */
    const specBoxes = await drawer.locator('.wis-order-line__item .wis-order-line__specs > span').evaluateAll((spans) => spans.map((span) => {
        const box = span.getBoundingClientRect();
        return { top: box.top, height: box.height, clipped: span.scrollWidth > span.clientWidth + 1 };
    }));
    const [qtySpec, categorySpec, caratSpec] = specBoxes;
    assert.ok(Math.abs(categorySpec.height - qtySpec.height) < 1 && !categorySpec.clipped, `Category reads on one line: ${JSON.stringify(specBoxes)}`);
    assert.ok(Math.abs(caratSpec.top - qtySpec.top) < 1 && categorySpec.top > qtySpec.top, `Qty and Diamond share a row: ${JSON.stringify(specBoxes)}`);
    const vendorFacing = text(await drawer.locator('.wis-order-groups').textContent());
    assert.doesNotMatch(vendorFacing, /gross|net/i, 'no gross or net weight on the vendor-facing lines');
    assert.doesNotMatch(vendorFacing, /2\.345|2\.678/, 'no weight figure on the vendor-facing lines');
    const boundary = text(await drawer.locator('.wis-portal-boundary').textContent());
    assert.match(boundary, /Gross and net weight are not sent\./);
    assert.doesNotMatch(boundary, /specifications/);
    await assertNothingHidden('the send drawer');
    await page.screenshot({ path: path.join(path.dirname(output), 'what-is-sold-design-drawer-1440.png') });
    await drawer.getByRole('button', { name: 'Create & Send 1 Order', exact: true }).click();
    await drawer.getByRole('button', { name: 'Close confirmation', exact: true }).waitFor();
    assert.equal(report.sends.length, 1);
    assert.deepEqual(report.sends[0].payload.items, sendKeys([RING]), 'the send carries every piece of the design');
    assert.ok(report.sends[0].key?.length >= 8, 'the send has an idempotency key');
    assert.equal(await page.evaluate(() => Object.keys(sessionStorage).filter((key) => key.startsWith('sunaar.replacement-request:')).length), 0);
    await drawer.getByRole('button', { name: 'Close confirmation', exact: true }).click();
    await drawer.waitFor({ state: 'detached' });
    assert.equal(await bulkBar.count(), 0, 'a confirmed send clears the selection');
    report.checks.push('a three-piece design is one line of quantity 1; preview and send carry all three piece keys with its vendor', 'the vendor-facing preview has no gross or net weight');

    /* ═══ 3. A refused design counts once and names only its own piece ═══ */
    previewMode = 'blocked-ring';
    await (await openCard('SOLITAIRE RING')).locator('label.ax-check').filter({ has: page.getByText('Select', { exact: true }) }).click();
    await bulkBar.getByRole('button', { name: 'Send portal order', exact: true }).click();
    await page.getByText('1 of 1 design cannot be sent.', { exact: true }).waitFor();
    assert.equal(await drawer.getByRole('button', { name: 'Create & Send 1 Order', exact: true }).isDisabled(), true);
    await drawer.getByRole('button', { name: 'See why', exact: true }).click();
    const issues = page.getByRole('alertdialog');
    await issues.getByText('SOLITAIRE RING (A-RING-01) · Internal tag T-1001 · Invoice INV-101', { exact: true }).waitFor();
    assert.equal(await issues.locator('.wis-issue-list li').count(), 1, 'one entry for the design');
    await assertNothingHidden('the refusal dialog');
    await issues.locator('.ax-modal-foot').getByRole('button', { name: 'Close', exact: true }).click();
    await issues.waitFor({ state: 'detached' });
    await cancelDrawer();
    await bulkBar.getByRole('button', { name: 'Clear selection' }).click();
    await bulkBar.waitFor({ state: 'detached' });
    previewMode = 'ready';
    report.checks.push('a refused design is counted once and named by its own piece');

    /* ═══ 4. Select all ready: both pages, one order per vendor and showroom ═══ */
    const readsBefore = report.readyReads.length;
    await selectAll.click();
    await page.waitForFunction(() => document.querySelector('.wis-bulk-vendor')?.textContent.includes('5 designs'));
    assert.equal(report.readyReads.length, readsBefore + 1);
    const readyRead = report.readyReads.at(-1);
    assert.ok(!('status' in readyRead) && !('page' in readyRead) && !('perPage' in readyRead) && !('portalVendorId' in readyRead),
        `the ready list reads the filters only, for every vendor: ${JSON.stringify(readyRead)}`);
    assert.ok(readyRead.from && readyRead.to && readyRead.sortBy, JSON.stringify(readyRead));
    assert.equal(text(await bulkBar.locator('.wis-bulk-vendor').textContent()), '5 designs → 4 portal orders');
    assert.equal(await selectAll.locator('input').isChecked(), true);
    await page.getByRole('button', { name: 'Next page', exact: true }).click();
    await cardOf('EARRINGS').waitFor();
    for (const name of ['EARRINGS', 'BANGLE']) {
        assert.equal(await cardOf(name).locator('label.ax-check').filter({ has: page.getByText('Select', { exact: true }) }).locator('input').isChecked(), true, `${name} on page 2 is selected`);
    }
    assert.equal(text(await bulkBar.locator('.wis-bulk-vendor').textContent()), '5 designs → 4 portal orders', 'the selection stays across pages');
    await page.screenshot({ path: path.join(path.dirname(output), 'what-is-sold-all-ready-page2-1440.png') });
    await bulkBar.getByRole('button', { name: 'Send 4 orders', exact: true }).click();
    await drawer.waitFor();
    await waitReadyCheck();
    const allGroups = await drawerGroups();
    assert.deepEqual(allGroups, [
        { vendor: 'ALPHA JEWELS', destination: 'Showroom One', designs: '2 designs', lines: ['SOLITAIRE RING', 'EARRINGS'] },
        { vendor: 'BETA GEMS', destination: 'Showroom One', designs: '1 design', lines: ['PENDANT'] },
        { vendor: 'ALPHA JEWELS', destination: 'Showroom Two', designs: '1 design', lines: ['CHAIN'] },
        { vendor: 'BETA GEMS', destination: 'Showroom Two', designs: '1 design', lines: ['BANGLE'] },
    ], JSON.stringify(allGroups));
    assert.equal(text(await drawer.locator('.ax-drawer-title').textContent()), 'Send 4 Portal Orders');
    assert.deepEqual(report.previews.at(-1).payload.items, sendKeys(READY), 'every piece of every selected design, page 2 included');
    await drawer.getByRole('button', { name: 'Create & Send 4 Orders', exact: true }).click();
    await drawer.getByRole('button', { name: 'Close confirmation', exact: true }).waitFor();
    assert.equal(report.sends.length, 2);
    assert.deepEqual(report.sends[1].payload.items, sendKeys(READY));
    assert.equal(report.sends[1].payload.items.length, 8, 'five designs are eight pieces');
    await drawer.getByRole('button', { name: 'Close confirmation', exact: true }).click();
    await drawer.waitFor({ state: 'detached' });
    report.checks.push('Select all ready selects designs on both pages; the drawer makes one order per vendor and showroom and sends every piece');

    /* A filter change clears the selection. */
    await selectAll.click();
    await page.waitForFunction(() => document.querySelector('.wis-bulk-vendor')?.textContent.includes('5 designs'));
    await page.getByPlaceholder('Product, vendor code, portal order or invoice').fill('RING');
    await bulkBar.waitFor({ state: 'detached' });
    /* The search is debounced: wait for the list read without it, or the next
       Select all ready can still run on the old search and be cleared. */
    const searchCleared = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return url.pathname.endsWith('/api/sales/what-is-sold') && !url.searchParams.get('q');
    });
    await page.getByPlaceholder('Product, vendor code, portal order or invoice').fill('');
    await searchCleared;
    await page.waitForFunction(() => document.querySelector('.ax-pager-page b')?.textContent === '1');
    report.checks.push('a filter change clears the selection');

    /* A cut ready list says how many designs were selected. */
    readyMode = 'truncated';
    await selectAllSettled();
    await selectAll.click();
    await page.getByText('Selected the first 3 of 5 ready designs.', { exact: true }).waitFor();
    assert.equal(text(await bulkBar.locator('.wis-bulk-vendor').textContent()), '3 designs → 3 portal orders · first 3 of 5 ready');
    await bulkBar.getByRole('button', { name: 'Clear selection' }).click();
    await bulkBar.waitFor({ state: 'detached' });
    readyMode = 'ok';
    report.checks.push('a cut ready list says how many of the ready designs were selected');

    /* ═══ 5. A row's Send order brings the vendor's other ready designs ═══ */
    const chainCard = await openCard('CHAIN');
    const previewsBefore = report.previews.length;
    await chainCard.getByRole('button', { name: 'Send order', exact: true }).click();
    await drawer.waitFor();
    await waitReadyCheck();
    assert.deepEqual(await drawerGroups(), [
        { vendor: 'ALPHA JEWELS', destination: 'Showroom One', designs: '2 designs', lines: ['SOLITAIRE RING', 'EARRINGS'] },
        { vendor: 'ALPHA JEWELS', destination: 'Showroom Two', designs: '1 design', lines: ['CHAIN'] },
    ]);
    assert.equal(report.previews.length, previewsBefore + 1);
    /* The server is asked for that vendor's designs only (before its row limit), with the filters. */
    const vendorRead = report.readyReads.at(-1);
    assert.equal(vendorRead.portalVendorId, '21', JSON.stringify(vendorRead));
    assert.ok(vendorRead.from && vendorRead.to && vendorRead.sortBy && !('status' in vendorRead), JSON.stringify(vendorRead));
    assert.deepEqual(report.previews.at(-1).payload.items, sendKeys([RING, CHAIN, EARRINGS]), 'only that vendor, every piece');
    assert.ok(report.previews.at(-1).payload.items.every((item) => item.expectedPortalVendorId === 21));
    await drawer.getByRole('button', { name: 'Create & Send 2 Orders', exact: true }).waitFor();
    await cancelDrawer();
    report.checks.push("a row's Send order brings in the vendor's other ready designs, one order per showroom");

    /* The vendor's list cannot be read: the error shows, nothing opens, nothing is sent. */
    readyMode = 'fail';
    const sendsBefore = report.sends.length;
    const previewsAtFail = report.previews.length;
    await (await openCard('CHAIN')).getByRole('button', { name: 'Send order', exact: true }).click();
    await page.getByText('Fixture ready list outage', { exact: false }).first().waitFor();
    await page.waitForTimeout(400);
    assert.equal(await drawer.count(), 0, 'no drawer opens');
    assert.equal(report.previews.length, previewsAtFail, 'no check runs');
    assert.equal(report.sends.length, sendsBefore, 'nothing is sent');
    readyMode = 'ok';
    report.checks.push("when the vendor's list cannot be read, the error shows and nothing is sent");

    /* ═══ 7. A slow vendor list gives way to what is opened meanwhile; Skip
       sends every piece of the design and keeps the rest of the selection ═══ */
    await selectAllSettled();
    await selectAll.click();
    await bulkText('5 designs → 4 portal orders');
    readyDelay = 1500;
    const slowCard = await openCard('CHAIN');
    const idleBox = await slowCard.getByRole('button', { name: 'Send order', exact: true }).boundingBox();
    const previewsAtRace = report.previews.length;
    await slowCard.getByRole('button', { name: 'Send order', exact: true }).click();
    const loadingButton = slowCard.getByRole('button', { name: 'Loading…', exact: true });
    await loadingButton.waitFor();
    const loadingBox = await loadingButton.boundingBox();
    assert.ok(['x', 'y', 'width', 'height'].every((key) => Math.abs(loadingBox[key] - idleBox[key]) < 0.5),
        `"Loading…" keeps the button's box: ${JSON.stringify({ idleBox, loadingBox })}`);
    await (await openCard('SOLITAIRE RING')).getByRole('button', { name: 'Skip', exact: true }).click();
    await drawer.waitFor();
    await drawer.getByLabel('SKIP REASON', { exact: false }).fill('Design discontinued by the vendor.');
    await page.waitForTimeout(readyDelay + 800);
    assert.equal(await page.locator('.ax-drawer-scrim[data-state="open"]').count(), 1, 'one drawer is open');
    assert.equal(text(await drawer.locator('.ax-drawer-title').textContent()), 'Skip Replacement', 'the Skip drawer stays when the vendor list arrives');
    assert.equal(await drawer.getByLabel('SKIP REASON', { exact: false }).inputValue(), 'Design discontinued by the vendor.');
    assert.equal(report.previews.length, previewsAtRace, 'no send check starts');
    readyDelay = 0;
    await drawer.locator('.ax-drawer-foot').getByRole('button', { name: 'Skip Replacement', exact: true }).click();
    await page.getByText('1 design updated.', { exact: true }).waitFor();
    assert.equal(report.actions.length, 1);
    assert.deepEqual(report.actions[0].items, RING.pieceKeys, 'skip names every piece of the design');
    assert.equal(report.actions[0].action, 'skipped');
    await drawer.waitFor({ state: 'detached' });
    await bulkText('4 designs → 4 portal orders');
    report.checks.push("a row's Send order still loading gives way to a Skip opened meanwhile; its button says Loading… in the same box",
        'skip sends every piece of the design, reports one design and keeps the rest of the selection');

    /* ═══ 9. A selected design on another page, sent elsewhere, drops out on Refresh ═══ */
    earringsSent = true;
    summaryReady = 4;
    const readsAtRefresh = report.readyReads.length;
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await page.getByText('1 selected design is no longer ready and left out of the selection.', { exact: true }).waitFor();
    assert.equal(report.readyReads.length, readsAtRefresh + 1, 'Refresh reads the ready list again');
    await bulkText('3 designs → 3 portal orders');
    await bulkBar.getByRole('button', { name: 'Send 3 orders', exact: true }).click();
    await drawer.waitFor();
    await waitReadyCheck();
    assert.deepEqual(report.previews.at(-1).payload.items, sendKeys([PENDANT, CHAIN, BANGLE]), 'the dropped design is not checked or sent');
    await cancelDrawer();
    await bulkBar.getByRole('button', { name: 'Clear selection' }).click();
    await bulkBar.waitFor({ state: 'detached' });
    report.checks.push('Refresh re-reads selected designs on other pages and drops one that was sent elsewhere, with a toast');

    /* ═══ 10. The send refuses a design that changed: the drawer stays and leaves it out ═══ */
    earringsSent = false;
    summaryReady = 5;
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await selectAllSettled();
    await selectAll.click();
    await bulkText('5 designs → 4 portal orders');
    await bulkBar.getByRole('button', { name: 'Send 4 orders', exact: true }).click();
    await drawer.waitFor();
    await waitReadyCheck();
    earringsSent = true;
    const sendsAtStale = report.sends.length;
    await drawer.getByRole('button', { name: 'Create & Send 4 Orders', exact: true }).click();
    await drawer.getByText('Some designs changed after this list loaded. Nothing was sent. Leave out the designs that cannot be sent, then send again.', { exact: true }).waitFor();
    assert.equal(report.sends.length, sendsAtStale + 1);
    await drawer.getByText('1 of 5 designs cannot be sent.', { exact: true }).waitFor();
    assert.equal(await drawer.getByRole('button', { name: 'Create & Send 4 Orders', exact: true }).isDisabled(), true);
    await drawer.getByRole('button', { name: 'Leave these out', exact: true }).click();
    await waitReadyCheck();
    assert.deepEqual(await drawerGroups(), [
        { vendor: 'ALPHA JEWELS', destination: 'Showroom One', designs: '1 design', lines: ['SOLITAIRE RING'] },
        { vendor: 'BETA GEMS', destination: 'Showroom One', designs: '1 design', lines: ['PENDANT'] },
        { vendor: 'ALPHA JEWELS', destination: 'Showroom Two', designs: '1 design', lines: ['CHAIN'] },
        { vendor: 'BETA GEMS', destination: 'Showroom Two', designs: '1 design', lines: ['BANGLE'] },
    ]);
    assert.deepEqual(report.previews.at(-1).payload.items, sendKeys([RING, PENDANT, CHAIN, BANGLE]), 'the rest is checked again');
    await bulkText('4 designs → 4 portal orders');
    await drawer.getByRole('button', { name: 'Create & Send 4 Orders', exact: true }).click();
    await drawer.getByRole('button', { name: 'Close confirmation', exact: true }).waitFor();
    assert.deepEqual(report.sends.at(-1).payload.items, sendKeys([RING, PENDANT, CHAIN, BANGLE]), 'the rest is sent');
    await drawer.getByRole('button', { name: 'Close confirmation', exact: true }).click();
    await drawer.waitFor({ state: 'detached' });
    report.checks.push('a send refused for a design that changed keeps the drawer; Leave these out drops it from the send and the selection, and the rest is checked and sent');

    /* ═══ 11. Over the server's request limit: told in designs, before any call ═══ */
    earringsSent = false;
    readyMode = 'huge';
    await selectAllSettled();
    await selectAll.click();
    await bulkText('1 design → 1 portal order');
    const previewsAtHuge = report.previews.length;
    await bulkBar.getByRole('button', { name: 'Send portal order', exact: true }).click();
    await drawer.waitFor();
    await drawer.getByText('Too many designs in one send. Send fewer, for example one vendor at a time.', { exact: true }).waitFor();
    assert.equal(report.previews.length, previewsAtHuge, 'no check is sent');
    assert.equal(await drawer.getByRole('button', { name: 'Create & Send 1 Order', exact: true }).isDisabled(), true);
    await assertNothingHidden('a send over the limit');
    await cancelDrawer();
    await bulkBar.getByRole('button', { name: 'Clear selection' }).click();
    await bulkBar.waitFor({ state: 'detached' });
    readyMode = 'ok';
    report.checks.push('a send over the request limit says too many designs and calls nothing');

    /* ═══ 8b. Phone: the select row wraps inside 390, a 4-digit count included ═══ */
    summaryReady = 1234;
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await page.locator('label.ax-check').filter({ hasText: 'Select all ready (1,234)' }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no sideways scroll at 390');
    const rowBox = await page.locator('.wis-select-all').boundingBox();
    assert.ok(rowBox.x >= 0 && rowBox.x + rowBox.width <= 391, `the select row fits 390: ${JSON.stringify(rowBox)}`);
    const [phonePage, phoneAll] = [await selectPage.boundingBox(), await selectAll.boundingBox()];
    const apart = phonePage.x + phonePage.width <= phoneAll.x || phoneAll.x + phoneAll.width <= phonePage.x ||
        phonePage.y + phonePage.height <= phoneAll.y || phoneAll.y + phoneAll.height <= phonePage.y;
    assert.ok(apart && Math.abs(phonePage.height - phoneAll.height) < 1, `the select controls keep one height and never overlap: ${JSON.stringify({ phonePage, phoneAll })}`);
    assert.ok([phonePage, phoneAll].every((box) => box.x >= 0 && box.x + box.width <= 391), 'both select controls fit 390');
    await page.locator('.wis-select-all').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(path.dirname(output), 'what-is-sold-designs-390.png') });
    report.checks.push('phone 390 without sideways scroll; the select controls keep one height and never overlap with a 4-digit count');

    assert.deepEqual(report.unexpectedWrites, []);
    assert.deepEqual(report.errors, []);
    await fs.writeFile(output, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ passed: true, checks: report.checks }, null, 2));
} catch (error) {
    report.failure = error.stack || String(error);
    await fs.writeFile(output, JSON.stringify(report, null, 2)).catch(() => {});
    if (currentPage) await currentPage.screenshot({ path: path.join(path.dirname(output), 'what-is-sold-designs-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await browser.close();
}
