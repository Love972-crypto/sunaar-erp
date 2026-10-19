/* What Is Sold: photos of a sold piece, the vendor mapping by name and the
 * Vendor Tag ID (owner requests of 4-Oct-2026, OWNER_DECISIONS batch 24).
 *
 * What it proves:
 *   1. An opened piece shows VENDOR TAG ID (the vendor's product code) and a
 *      recipient resolved by name reads "matched by name".
 *   2. "Change vendor" is offered on a piece that is ready to send, not only
 *      on a blocked one.
 *   3. The opened piece loads its photos once (a closed piece reads none),
 *      adds photos (one POST with every file), stops at 5 with the reason,
 *      and removes one only after the page's own dialog (never
 *      window.confirm).
 *   4. The vendor's order shows every photo of a replacement line as a strip
 *      that opens the lightbox on the photo chosen.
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
const output = evidenceDir('what-is-sold-photos-browser.json');
clearStaleFailure(evidenceDir(), 'what-is-sold-photos-failure.png');
await assertFixtureServer(base);

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const admin = { id: 999999, sub: 999999, role: 'super_admin', account_type: 'admin', branch_ids: [4], full_name: 'Photo QA' };
const vendorUser = { id: 72, sub: 72, account_type: 'vendor', role: 'vendor', full_name: 'Vendor QA', vendor_id: 72 };
const row = {
    id: 'PRA-123135', saleDate: '2026-10-03', branchCode: 'PRA', invoiceNo: '3938', tagId: '123135', normalizedTagId: '123135',
    showroomName: 'Pitam Pura', category: 'diamond-jewellery', productName: 'NOSE PIN', vendorName: 'AMIT DIAMONDS',
    portalVendorId: 72, portalVendorName: 'AMIT DIAMONDS', mappingSource: 'exact_name', vendorProductCode: 'NOSE PIN AMIT',
    vendorTagId: 'NOSE PIN AMIT', netWeight: 0.172, grossWeight: 0.2, diamondCarat: 0.14, age: 67, ageInHo: 84,
    workflowStatus: 'pending', queueStatus: 'ready', readyToSend: true, currentEligible: true,
    /* A row is one design (owner, 18-Oct-2026): its pieces, its own first. The
       second piece is never shown, and its photos are never read. */
    sourceKey: { saleDate: '2026-10-03', branchCode: 'PRA', invoiceNo: '3938', tagId: '123135' },
    pieceKeys: [
        { saleDate: '2026-10-03', branchCode: 'PRA', invoiceNo: '3938', tagId: '123135' },
        { saleDate: '2026-10-03', branchCode: 'PRA', invoiceNo: '3941', tagId: '123188' },
    ],
    pieceCount: 2,
};
const report = { fixtureOnly: true, checks: [], photoReads: [], uploads: [], deletes: [], unexpectedWrites: [], errors: [] };
const photoUrl = (id, route = 'photos') => `/api/sales/what-is-sold/${route}/${id}/image?exp=4102444800&sig=WhatIsSoldPhotoFixtureSignedLinkSignature0001`;
let nextPhotoId = 3;
let photos = [{ id: 1, sortOrder: 0 }, { id: 2, sortOrder: 1 }];
const photoReply = () => ({
    photos: photos.map((photo) => ({ ...photo, url: photoUrl(photo.id) })), limit: 5, remaining: 5 - photos.length,
});

const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let currentPage;
const contextFor = async (user, options = {}) => {
    const context = await browser.newContext(options);
    await context.addInitScript((u) => {
        localStorage.setItem('sunaar.token', 'isolated-what-is-sold-photos-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(u));
        window.__confirmCalls = 0;
        window.confirm = () => { window.__confirmCalls += 1; return false; };
    }, user);
    await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/api/')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        const live = answerLiveEvents(route); if (live) return live;
        const p = url.pathname;
        const method = request.method();
        if (p === '/api/auth/me') return route.fulfill({ json: { user } });
        if (/^\/api\/sales\/what-is-sold\/(photos|vendor-photos)\/\d+\/image$/.test(p)) return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
        if (p === '/api/sales/what-is-sold/photos' && method === 'GET') {
            report.photoReads.push(Object.fromEntries(url.searchParams));
            return route.fulfill({ json: photoReply() });
        }
        if (p === '/api/sales/what-is-sold/photos' && method === 'POST') {
            const body = request.postDataBuffer()?.toString('latin1') || '';
            const files = (body.match(/name="photos"; filename=/g) || []).length;
            const fields = Object.fromEntries(['saleDate', 'branchCode', 'invoiceNo', 'tagId'].map((name) => [name, (new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)`).exec(body) || [])[1]]));
            report.uploads.push({ files, fields });
            for (let index = 0; index < files && photos.length < 5; index += 1) photos.push({ id: nextPhotoId++, sortOrder: photos.length });
            return route.fulfill({ status: 201, json: photoReply() });
        }
        const removal = /^\/api\/sales\/what-is-sold\/photos\/(\d+)$/.exec(p);
        if (removal && method === 'DELETE') {
            report.deletes.push(Number(removal[1]));
            photos = photos.filter((photo) => photo.id !== Number(removal[1]));
            return route.fulfill({ json: photoReply() });
        }
        if (p === '/api/sales/what-is-sold') {
            return route.fulfill({ json: { rows: [row], freshness: { ready: true }, summary: { eligible: 1, pending: 1, readyToSend: 1 },
                facets: { showrooms: [{ code: 'PRA', name: 'Pitam Pura' }], vendors: ['AMIT DIAMONDS'], portalVendors: [{ id: 72, name: 'AMIT DIAMONDS' }] },
                pagination: { page: 1, perPage: 15, pages: 1, total: 1 } } });
        }
        if (/^\/api\/vendors?\/orders\/99$/.test(p)) return route.fulfill({ json: { data: replacementOrder } });
        if (/^\/api\/vendors?\/orders\/99\/timeline$/.test(p)) return route.fulfill({ json: { data: [] } });
        if (method !== 'GET') {
            report.unexpectedWrites.push(`${method} ${p}`);
            return route.fulfill({ status: 405, json: { message: 'The fixture refuses unexpected writes.' } });
        }
        return route.fulfill({ json: { rows: [], data: [], resources: [], pagination: { page: 1, pages: 0, total: 0, perPage: 15 } } });
    });
    const page = currentPage = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', (error) => report.errors.push(error.message));
    return { context, page };
};

/* The vendor's view of the replacement order that piece became. */
const vendorPhotoUrls = [1, 2, 3].map((id) => `/api/sales/what-is-sold/vendor-photos/${id}/image?v=72&exp=4102444800&sig=WhatIsSoldPhotoFixtureSignedLinkSignature0001`);
const replacementOrder = {
    id: 99, order_no: 'QA-ORDER-99', branch_id: 4, branch_code: 'PRA', branch_name: 'Pitam Pura', vendor_id: 72, vendor_name: 'AMIT DIAMONDS',
    status: 'sent_to_vendor', status_display: 'Sent to Vendor', order_type: 'replacement', created_at: '2026-10-04T06:00:00Z',
    submitted_at: '2026-10-04T06:00:00Z', sent_at: '2026-10-04T06:00:00Z', allowed_actions: [],
    vendor_instructions: 'Please replenish the sold designs listed in this order.',
    items: [{
        id: 31, product_id: null, quantity: 1, snapshot_name: 'NOSE PIN', snapshot_vendor_tag_id: 'NOSE PIN AMIT',
        /* The vendor's copy of a What Is Sold order has no gross or net weight (owner, 18-Oct-2026). */
        snapshot_master_category: 'diamond-jewellery', snapshot_diamond_carat: 0.14,
        primary_photo_url: vendorPhotoUrls[0], photo_urls: vendorPhotoUrls,
    }],
    summary: { totals: null, categories: [] },
};

const text = (value) => String(value || '').replace(/\s+/g, ' ').trim();
const shot = async (page, name) => page.screenshot({ path: path.join(path.dirname(output), name), fullPage: false });

try {
    /* ═══ What Is Sold, 1440 ═══ */
    const { context, page } = await contextFor(admin);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/sales/what-is-sold`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const card = page.locator('.ax-list-card').filter({ has: page.locator('button.ax-list-head') }).first();
    await card.waitFor();
    await page.waitForTimeout(500);
    assert.equal(report.photoReads.length, 0, 'a closed piece reads no photos');
    await card.locator('button.ax-list-head').click();
    const facts = await card.locator('.ax-list-facts > div').evaluateAll((nodes) => Object.fromEntries(nodes.map((node) => [
        node.querySelector('.ax-list-fact-k')?.textContent.trim(), node.querySelector('.ax-list-fact-v')?.textContent.replace(/\s+/g, ' ').trim(),
    ])));
    assert.equal(facts['VENDOR TAG ID'], 'NOSE PIN AMIT', JSON.stringify(facts));
    assert.equal(facts['INTERNAL TAG'], '123135');
    /* The design's second piece is not shown anywhere (owner, 18-Oct-2026). */
    const pageText = await page.evaluate(() => document.body.textContent);
    assert.ok(!pageText.includes('123188') && !pageText.includes('3941'), 'the other piece of the design is not shown');
    /* No account number on screen (owner request 4-Oct-2026). */
    assert.equal(facts['PORTAL RECIPIENT'], 'AMIT DIAMONDS · matched by name');
    const order = await card.locator('.ax-list-facts > div .ax-list-fact-k').allTextContents();
    assert.equal(order.indexOf('VENDOR TAG ID') + 1, order.indexOf('INTERNAL TAG'), 'Vendor Tag ID sits beside the internal tag');
    /* Diamond is ordered by carat, so its carat leads its weights (owner, 4-Oct-2026). */
    assert.ok(order.indexOf('DIAMOND (CT)') >= 0 && order.indexOf('DIAMOND (CT)') < order.indexOf('NET WT (G)'), JSON.stringify(order));
    report.checks.push('vendor tag id and the matched-by-name recipient');
    assert.equal(await card.getByRole('button', { name: 'Change vendor', exact: true }).count(), 1, 'a ready piece can change its vendor');
    assert.equal(await card.getByRole('button', { name: 'Send order', exact: true }).count(), 1);
    report.checks.push('Change vendor on a ready piece');

    const section = card.getByRole('region', { name: 'Photos of NOSE PIN · tag 123135' });
    await section.locator('.wis-photos__thumb').first().waitFor();
    /* The fixture runs the development build, where React.StrictMode
       (main.jsx) runs every effect twice: one or two reads, all of this piece. */
    assert.ok(report.photoReads.length >= 1 && report.photoReads.length <= 2, `the opened piece reads its photos: ${report.photoReads.length}`);
    for (const read of report.photoReads) {
        assert.deepEqual(read, { saleDate: '2026-10-03', branchCode: 'PRA', invoiceNo: '3938', tagId: '123135' });
    }
    assert.equal(await section.locator('.wis-photos__thumb').count(), 2);
    const addPhotos = section.getByRole('button', { name: 'Add photos', exact: true });
    assert.equal(await addPhotos.isDisabled(), false);
    await shot(page, 'after-wis-photos-1440.png');

    /* Three more: one POST with every file, and the piece is full at 5. */
    await section.locator('input[type="file"]').setInputFiles(['a', 'b', 'c'].map((name) => ({ name: `${name}.png`, mimeType: 'image/png', buffer: PNG })));
    await page.waitForFunction(() => document.querySelectorAll('.wis-photos__thumb').length === 5);
    assert.deepEqual(report.uploads, [{ files: 3, fields: { saleDate: '2026-10-03', branchCode: 'PRA', invoiceNo: '3938', tagId: '123135' } }]);
    assert.equal(await addPhotos.isDisabled(), true, 'Add photos stops at 5');
    assert.match(text(await section.innerText()), /5/, 'the count is shown');
    await shot(page, 'after-wis-photos-full-1440.png');
    report.checks.push('upload of 3 in one POST, full at 5');

    /* Remove asks in the page dialog; Cancel removes nothing. */
    await section.getByRole('button', { name: 'Remove photo 1', exact: true }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Remove this photo?' });
    await dialog.waitFor();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(report.deletes, [], 'Cancel removes nothing');
    await section.getByRole('button', { name: 'Remove photo 1', exact: true }).click();
    await dialog.waitFor();
    await dialog.getByRole('button', { name: 'Remove photo', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.wis-photos__thumb').length === 4);
    assert.deepEqual(report.deletes, [1]);
    assert.equal(await addPhotos.isDisabled(), false, 'room for one more');
    assert.equal(await page.evaluate(() => window.__confirmCalls), 0, 'never window.confirm');
    report.checks.push('remove after the page dialog, never window.confirm');

    /* The lightbox opens on the photo chosen. */
    await section.getByRole('button', { name: 'Open photo 2 of 4', exact: true }).click();
    await page.getByText('photo 2 of 4', { exact: false }).first().waitFor();
    await page.keyboard.press('Escape');
    report.checks.push('lightbox opens on the photo chosen');

    /* Phone: the opened piece and its photos fit 390. */
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no sideways scroll at 390');
    await section.scrollIntoViewIfNeeded();
    await shot(page, 'after-wis-photos-390.png');
    report.checks.push('phone 390 without sideways scroll');

    await context.close();

    /* The tick sits in the middle of its box (owner, 4-Oct-2026: "check box center me nahi aata", on every page).
       Its own context draws 6 device pixels per CSS pixel for the evidence image. */
    const zoomed = await contextFor(admin, { deviceScaleFactor: 6 });
    await zoomed.page.setViewportSize({ width: 1440, height: 900 });
    await zoomed.page.goto(`${base}/sales/what-is-sold`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const zoomedCard = zoomed.page.locator('.ax-list-card').filter({ has: zoomed.page.locator('button.ax-list-head') }).first();
    await zoomedCard.locator('button.ax-list-head').click();
    const select = zoomedCard.locator('label.ax-check').filter({ has: zoomed.page.getByText('Select', { exact: true }) }).first();
    await select.evaluate((label) => label.scrollIntoView({ block: 'center' }));
    await select.click();
    const checkBox = select.locator('.ax-check-box');
    const geometry = await checkBox.evaluate((box) => {
        const mark = box.querySelector('.ax-check-mark');
        const outer = box.getBoundingClientRect();
        const inner = mark.getBoundingClientRect();
        const border = parseFloat(getComputedStyle(box).borderTopWidth);
        return {
            display: getComputedStyle(mark).display, glyph: getComputedStyle(mark).fontSize, tick: getComputedStyle(mark, '::after').content,
            border, inset: [inner.left - outer.left, inner.top - outer.top, outer.right - inner.right, outer.bottom - inner.bottom],
        };
    });
    assert.equal(geometry.display, 'block', JSON.stringify(geometry));
    assert.equal(geometry.glyph, '0px', 'the off-centre glyph is not drawn');
    assert.notEqual(geometry.tick, 'none', 'the tick is drawn');
    for (const side of geometry.inset) assert.ok(Math.abs(side - geometry.border) < 0.6, `the tick area fills the box evenly: ${JSON.stringify(geometry)}`);
    const clip = await checkBox.boundingBox();
    await zoomed.page.screenshot({ path: path.join(path.dirname(output), 'checkbox-tick-1440.png'), clip: { x: clip.x - 6, y: clip.y - 6, width: clip.width + 60, height: clip.height + 12 } });
    /* Where the tick is really drawn: its white pixels, read back from a screenshot of the box
       (inner 70%, clear of the border and the rounded corners), are centred in the box. */
    const boxShot = await zoomed.page.screenshot({ clip });
    const drawn = await zoomed.page.evaluate(async (base64) => {
        const image = new Image();
        image.src = `data:image/png;base64,${base64}`;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0);
        const { data } = context.getImageData(0, 0, image.width, image.height);
        const inset = Math.round(image.width * 0.15);
        let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;
        for (let y = inset; y < image.height - inset; y += 1) {
            for (let x = inset; x < image.width - inset; x += 1) {
                const at = (y * image.width + x) * 4;
                if (data[at] > 200 && data[at + 1] > 200 && data[at + 2] > 200) {
                    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
                }
            }
        }
        return { size: [image.width, image.height], found: maxX >= 0, x: (minX + maxX) / 2 / image.width, y: (minY + maxY) / 2 / image.height };
    }, boxShot.toString('base64'));
    report.checkboxTick = drawn;
    assert.ok(drawn.found, 'the tick is drawn in white inside the box');
    assert.ok(Math.abs(drawn.x - 0.5) < 0.08 && Math.abs(drawn.y - 0.5) < 0.08, `the tick is centred in its box: ${JSON.stringify(drawn)}`);
    report.checks.push('the checkbox tick is drawn in the middle of its box');
    await zoomed.context.close();

    /* ═══ The vendor's order ═══ */
    const vendor = await contextFor(vendorUser);
    await vendor.page.setViewportSize({ width: 1440, height: 900 });
    await vendor.page.goto(`${base}/vendor/orders/99`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await vendor.page.locator('h1.ax-pagehead-title', { hasText: 'QA-ORDER-99' }).waitFor();
    const strip = vendor.page.getByRole('group', { name: '3 photos of NOSE PIN' });
    await strip.waitFor();
    assert.equal(await strip.getByRole('button').count(), 3, 'every photo of the line');
    await strip.getByRole('button', { name: 'Open photo 2 of 3 of NOSE PIN', exact: true }).click();
    await vendor.page.getByText('photo 2 of 3', { exact: false }).first().waitFor();
    await shot(vendor.page, 'after-vendor-order-photos-1440.png');
    await vendor.page.keyboard.press('Escape');
    report.checks.push('vendor sees every photo of the line and opens the one chosen');
    await vendor.context.close();

    assert.deepEqual(report.unexpectedWrites, []);
    assert.deepEqual(report.errors, []);
    await fs.writeFile(output, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ passed: true, checks: report.checks }, null, 2));
} catch (error) {
    report.failure = error.stack || String(error);
    await fs.writeFile(output, JSON.stringify(report, null, 2)).catch(() => {});
    if (currentPage) await currentPage.screenshot({ path: path.join(path.dirname(output), 'what-is-sold-photos-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await browser.close();
}
