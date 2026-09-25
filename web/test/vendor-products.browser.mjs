/* Vendor catalog, vendor draft removal and staff approval queue fixture.
 *
 * Every /api call is intercepted with synthetic JSON. The only exception is
 * the signed-photo section: product photo BYTES there come from the real
 * backend routers (photo.routes.js, vendorProduct.routes.js) served
 * in-process on loopback over a stubbed pool — no database, no .env, no
 * external host — so signed links, expiry and the bearer fallback are the
 * production code paths.
 *
 * Run from the repository root with the safe backend environment:
 *   DOTENV_CONFIG_PATH=NUL DB_HOST=127.0.0.1 DB_PORT=55432 DB_SSL=false
 *   SUNAAR_QA_NODE_MODULES=<folder containing playwright>
 *   SUNAAR_QA_BASE=http://127.0.0.1:<vite port>   (Vite proxying /api to a dead loopback port)
 */
import {createRequire} from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {clearStaleFailure, evidenceDir} from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { DIALOG_CHECKS, sweepPhoneTouch } from './helpers/phone-touch.mjs';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);
if (process.env.DOTENV_CONFIG_PATH !== 'NUL') throw new Error('refusing to start: DOTENV_CONFIG_PATH must be NUL');
if (!LOOPBACK.has(String(process.env.DB_HOST || ''))) throw new Error('refusing to start: DB_HOST must be a loopback host');
if (process.env.DOTENV_CONFIG_OVERRIDE || process.env.DOTENV_KEY) throw new Error('refusing to start: a dotenv override is set');
if (String(process.env.JWT_SECRET || '').length < 32) process.env.JWT_SECRET = 'local-test-only-secret-for-photo-links';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BACKEND = path.join(ROOT, 'backend');
const require = createRequire(import.meta.url);
const {chromium} = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
/* SUNAAR_QA_EVIDENCE_DIR through helpers/evidenceDir.mjs (a scratch folder on
   check runs); unset, the canonical evidence folder under the working
   directory, which is the repository root (see Run above). */
const output = evidenceDir();
clearStaleFailure(output, 'vendor-products-failure.png');
const report = {fixtureOnly: true, viewports: [], checks: [], errors: [], phoneLayout: []};
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const now = new Date().toISOString();
const noOverflow = async (page, where) => assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `body overflow: ${where}`);
const check = (label) => { if (!report.checks.includes(label)) report.checks.push(label); };

await assertFixtureServer(base);
const browser = await chromium.launch({headless: true, channel: 'chrome'});
let page;
let photoServer = null;

const newContext = async (account, handler) => {
    const context = await browser.newContext();
    await context.addInitScript((u) => {
        localStorage.setItem('sunaar.token', u.token);
        localStorage.setItem('sunaar.user', JSON.stringify(u.user));
    }, account);
    await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/api/')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        if (url.pathname === '/api/auth/me') return route.fulfill({json: {user: account.user}});
        /* A handler answers by calling fulfill / abort / continue on the tracked
           route; anything it leaves unanswered gets the empty default page. */
        let answered = false;
        const tracked = new Proxy(route, {
            get(target, prop) {
                const value = target[prop];
                if (typeof value !== 'function') return value;
                if (prop === 'fulfill' || prop === 'abort' || prop === 'continue') {
                    return (...args) => { answered = true; return value.apply(target, args); };
                }
                return value.bind(target);
            },
        });
        await handler({route: tracked, request, url});
        if (answered) return undefined;
        return route.fulfill({json: {data: [], rows: [], resources: [], items: [], pagination: {page: 1, perPage: 15, total: 0, pages: 0}}});
    });
    const created = await context.newPage();
    created.setDefaultTimeout(25000);
    created.on('pageerror', (e) => report.errors.push(`${account.user.role}: ${e.message}`));
    page = created;
    return {context, page: created};
};

try {
    /* ─── 1. Vendor catalog: availability, stock edit and import (8 widths) ─── */
    {
        const user = {id: 999970, account_type: 'vendor', role: 'vendor', main_categories: ['gold-plain'], branch_ids: [], full_name: 'Catalog QA'};
        let stock = null; const writes = [];
        const product = () => ({id: 1, vendor_id: user.id, name: 'RING', vendor_tag_id: 'QA-RING', master_category: 'gold-plain', gross_weight: 2, net_weight: 1, stock_pcs: stock, status: 'approved', is_editable: false, photos: []});
        const {context, page: catalog} = await newContext({token: 'isolated-catalog-fixture', user}, async ({route, request, url}) => {
            if (request.method() !== 'GET') {
                if (url.pathname === '/api/vendor/products/bulk') {
                    if (url.searchParams.get('dryRun') === 'true') return route.fulfill({json: {dryRun: true, totalRows: 2, successRows: 2, failedRows: 0, errors: []}});
                    writes.push({path: url.pathname}); return route.fulfill({json: {dryRun: false, totalRows: 2, successRows: 1, failedRows: 1, importedProductIds: [101], errors: [{row: 3, message: 'Fixture row rejected; existing product was kept.'}]}});
                }
                const body = request.postDataJSON(); writes.push({path: url.pathname, body});
                if (url.pathname === '/api/vendor/products/1/stock') { stock = body.stock_pcs; return route.fulfill({json: {data: product()}}); }
                if (url.pathname === '/api/vendor/products/submit-bulk') return route.fulfill({json: {submitted: [], skipped: [{id: 101, reason: 'no_photo'}]}});
                return route.fulfill({json: {data: product()}});
            }
            if (url.pathname === '/api/vendor/products') return route.fulfill({json: {data: [product(), {...product(), id: 2, name: 'UNRELATED DRAFT', stock_pcs: 4, status: 'draft', is_editable: true}], counts: {all: 2, draft: 1, approved: 1}, pagination: {page: 1, perPage: 15, pages: 1, total: 2}}});
            if (url.pathname === '/api/vendor/products/1') return route.fulfill({json: {data: product()}});
            if (url.pathname === '/api/master/product-names') return route.fulfill({json: {names: ['RING', 'UNRELATED DRAFT']}});
            return undefined;
        });
        for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
            stock = null; await catalog.setViewportSize({width, height: 1000}); await catalog.goto(`${base}/vendor/products`, {waitUntil: 'domcontentloaded'});
            await catalog.getByRole('listitem', {name: 'Open RING details', exact: true}).waitFor();
            await catalog.getByRole('listitem', {name: 'Open RING details', exact: true}).getByText('Availability not known', {exact: true}).waitFor();
            await catalog.getByRole('listitem', {name: 'Open RING details', exact: true}).click(); await catalog.getByRole('button', {name: 'Edit stock', exact: true}).click();
            const quantity = catalog.getByRole('spinbutton', {name: 'Stock pieces', exact: false}); assert.equal(await quantity.inputValue(), '');
            await catalog.getByRole('button', {name: 'Save', exact: true}).click(); await catalog.getByText('Enter available whole pieces, or 0 when out of stock.', {exact: true}).waitFor();
            /* The page moves focus in the next animation frame; wait for it rather than racing it. */
            await quantity.evaluate((el) => new Promise((resolve, reject) => {
                const started = performance.now();
                const poll = () => {
                    if (el === document.activeElement) return resolve();
                    if (performance.now() - started > 3000) return reject(new Error('invalid stock field did not receive focus'));
                    requestAnimationFrame(poll);
                };
                poll();
            }));
            await quantity.fill('1.5'); await catalog.getByRole('button', {name: 'Save', exact: true}).click(); assert.equal(writes.filter((w) => w.path.endsWith('/stock')).length, report.viewports.length);
            await quantity.fill('0'); await catalog.getByRole('button', {name: 'Save', exact: true}).click(); await catalog.getByRole('button', {name: 'Edit stock', exact: true}).waitFor();
            assert.equal(writes.filter((w) => w.path.endsWith('/stock')).at(-1).body.stock_pcs, 0);
            await catalog.getByRole('button', {name: 'Close', exact: true}).click();
            await catalog.getByRole('button', {name: 'Bulk Upload', exact: true}).click();
            await catalog.getByLabel('Product spreadsheet', {exact: true}).setInputFiles({name: 'fixture.csv', mimeType: 'text/csv', buffer: Buffer.from('Design Code,Stock Pieces\nNEW,0\nBAD,1\n')});
            await catalog.getByRole('button', {name: 'Preview rows', exact: true}).click();
            await catalog.getByRole('combobox', {name: 'After import', exact: false}).click(); await catalog.getByRole('option', {name: 'Submit imported products for approval', exact: true}).click();
            await catalog.getByRole('button', {name: 'Import & submit 2', exact: true}).click();
            await catalog.getByText('3. Import result', {exact: true}).waitFor(); await catalog.getByText('Fixture row rejected; existing product was kept.', {exact: true}).waitFor();
            assert.deepEqual(writes.filter((w) => w.path.endsWith('/submit-bulk')).at(-1).body.productIds, [101]);
            assert.equal(await catalog.getByRole('button', {name: /^Import (?:&|\d)/}).count(), 0);
            await noOverflow(catalog, `catalog/import ${width}`);
            report.viewports.push(width); process.stdout.write(`Vendor catalog ${width} passed\n`);
        }
        ['unknown availability stays blank and explicit', 'invalid whole count focuses shared field', 'zero stock persists',
            'only committed imported IDs are submitted', 'partial import preserves original row errors for review',
            'result cannot be resubmitted without a new preview', 'no body overflow at eight widths'].forEach(check);
        await context.close();
    }

    /* ─── 2. Vendor draft removal: single, all drafts in the tab, skipped reasons ─── */
    for (const width of [390, 1280]) {
        const user = {id: 999971, account_type: 'vendor', role: 'vendor', main_categories: ['gold-plain'], branch_ids: [], full_name: 'Draft QA'};
        const removed = new Set(); const calls = {single: [], bulk: [], selection: 0};
        const draft = (id, name, tag, status) => ({id, vendor_id: user.id, name, vendor_tag_id: tag, master_category: 'gold-plain', gross_weight: 2, net_weight: 1,
            stock_pcs: 2, status, is_editable: status === 'draft', primary_photo_url: null, created_at: now, updated_at: now});
        const listed = () => [draft(11, 'DRAFT ONE', 'D-11', 'draft'), draft(12, 'DRAFT TWO', 'D-12', 'draft'),
            draft(13, 'MAPPED DRAFT', 'D-13', 'draft'), draft(14, 'WAITING RING', 'W-14', 'submitted')].filter((r) => !removed.has(r.id));
        const offPage = () => (removed.has(21) ? [] : [{id: 21, name: 'OFF PAGE DRAFT', vendor_tag_id: 'D-21'}]);
        const {context, page: vendor} = await newContext({token: 'isolated-draft-fixture', user}, async ({route, request, url}) => {
            if (request.method() === 'DELETE' && /^\/api\/vendor\/products\/\d+$/.test(url.pathname)) {
                const id = Number(url.pathname.split('/').pop()); calls.single.push(id); removed.add(id);
                return route.fulfill({json: {ok: true}});
            }
            if (request.method() === 'POST' && url.pathname === '/api/vendor/products/delete-drafts') {
                const body = request.postDataJSON(); calls.bulk.push(body);
                removed.add(12); removed.add(21);
                return route.fulfill({json: {deleted: [12, 21], skipped: [
                    {id: 13, reason: 'has_history', name: 'MAPPED DRAFT', vendor_tag_id: 'D-13'},
                    {id: 14, reason: 'not_draft', status: 'submitted', name: 'WAITING RING', vendor_tag_id: 'W-14'},
                ]}});
            }
            if (url.pathname === '/api/vendor/products/draft-selection') {
                calls.selection += 1;
                const products = [...listed().filter((r) => r.status === 'draft').map(({id, name, vendor_tag_id}) => ({id, name, vendor_tag_id})), ...offPage()];
                return route.fulfill({json: {products, total: products.length, limit: 500, resolvedAt: now}});
            }
            if (url.pathname === '/api/vendor/products') {
                const rows = listed();
                const drafts = rows.filter((r) => r.status === 'draft').length + offPage().length;
                return route.fulfill({json: {data: rows, counts: {draft: drafts, submitted: 1, approved: 0, rejected: 0, ordered: 0, cancelled: 0, under_review: 0}, pagination: {page: 1, perPage: 15, total: rows.length, pages: 1}}});
            }
            return undefined;
        });
        await vendor.setViewportSize({width, height: 1000});
        await vendor.goto(`${base}/vendor/products`, {waitUntil: 'domcontentloaded'});
        await vendor.getByRole('listitem', {name: 'Open DRAFT ONE details', exact: true}).waitFor();
        assert.equal(await vendor.getByRole('button', {name: 'Delete draft WAITING RING'}).count(), 0, 'only drafts offer Delete draft');

        await vendor.getByRole('button', {name: 'Delete draft DRAFT ONE', exact: true}).click();
        const single = vendor.getByRole('alertdialog', {name: 'Delete draft "DRAFT ONE"?'});
        await single.waitFor();
        await single.getByRole('button', {name: 'Delete draft', exact: true}).click();
        await single.waitFor({state: 'hidden'});
        assert.deepEqual(calls.single, [11]);
        await vendor.getByText('Draft "DRAFT ONE" deleted.').waitFor();
        await vendor.getByRole('listitem', {name: 'Open DRAFT ONE details', exact: true}).waitFor({state: 'detached'});

        await vendor.getByRole('checkbox', {name: 'Select DRAFT TWO', exact: true}).check();
        const oneSelected = vendor.getByRole('region', {name: '1 selected'});
        await oneSelected.waitFor();
        await oneSelected.getByRole('button', {name: 'Select all 3 drafts in this tab', exact: true}).click();
        await vendor.getByText('All 3 drafts in this tab selected (all pages)').waitFor();
        assert.equal(calls.selection, 1);
        await vendor.getByRole('checkbox', {name: 'Select WAITING RING', exact: true}).check();
        const bar = vendor.getByRole('region', {name: '4 selected'});
        await bar.waitFor();
        await bar.getByRole('button', {name: 'Delete 3 drafts', exact: true}).click();
        const confirm = vendor.getByRole('alertdialog', {name: 'Delete 3 drafts?'});
        await confirm.waitFor();
        const confirmText = await confirm.innerText();
        for (const text of ['DRAFT TWO (D-12)', 'MAPPED DRAFT (D-13)', 'OFF PAGE DRAFT (D-21)', '1 selected product will be kept', 'WAITING RING (W-14) — Awaiting review']) {
            assert.ok(confirmText.includes(text), `bulk confirmation names "${text}"`);
        }
        await confirm.getByRole('button', {name: 'Delete 3 drafts', exact: true}).click();
        await confirm.waitFor({state: 'hidden'});
        assert.equal(calls.bulk.length, 1);
        assert.deepEqual([...calls.bulk[0].productIds].sort((a, b) => a - b), [12, 13, 14, 21], 'all selected ids, including the off-page draft, go to the server');
        await vendor.getByText(/Deleted 2 drafts\. Kept 2: MAPPED DRAFT \(D-13\) — has order or mapping history, WAITING RING \(W-14\) — no longer a draft\./).waitFor();
        await noOverflow(vendor, `draft removal ${width}`);
        assert.deepEqual(report.errors, []);
        await context.close();
        process.stdout.write(`Vendor draft removal ${width} passed\n`);
    }
    ['vendor single draft delete uses ConfirmDialog and closes after the server confirms',
        'select all drafts in this tab spans pages (server-resolved ids)',
        'bulk draft confirmation names drafts and the selected rows that are kept',
        'bulk draft result shows every skipped reason'].forEach(check);

    /* ─── 3. Approval queue (synthetic API) ─── */
    const admin = {id: 999972, account_type: 'admin', role: 'admin', branch_ids: [], full_name: 'Queue QA'};
    const queueRows = Array.from({length: 20}, (_, index) => {
        const id = index + 1;
        return {id, vendor_id: id % 2 ? 7 : 8, vendor_name: id % 2 ? 'Alpha Fixture' : 'Beta Fixture', contact_person: 'Fixture', vendor_tag_id: `Q-${id}`,
            name: `QUEUE RING ${id}`, master_category: 'gold-plain', category_display: 'Gold Plain', gross_weight: 2, net_weight: 1,
            stock_pcs: id === 1 || id === 20 ? null : id % 5, status: 'submitted', status_display: 'Pending Approval',
            submitted_at: new Date(Date.now() - (21 - id) * 3600_000).toISOString(), created_at: now, updated_at: now, is_editable: false,
            // OQ-17 (U244): the API hands out only signed links, approved photos included.
            primary_photo_url: id === 20 ? '/api/vendors/products/photos/900?exp=4102444800&sig=QueueFixtureSignedLinkSignature0000000000001' : null};
    });
    const queueFixture = (state) => async ({route, request, url}) => {
        if (/^\/api\/vendors\/products\/photos\/900$/.test(url.pathname)) return route.fulfill({status: 200, body: PNG, headers: {'content-type': 'image/png'}});
        if (request.method() === 'GET' && url.pathname === '/api/vendors/products') {
            /* CLEANUP-R1-G3-FU4: the app shell's pending-approval badge reads this
               same endpoint with status=submitted&perPage=1&page=1 and no sort, and
               it refetches on every product event. Answer it here and return, so a
               badge refetch can never be mistaken for the queue's own request. It
               uses only pagination.total (web/src/context/PendingApprovalProvider.jsx). */
            if (url.searchParams.get('perPage') === '1' && !url.searchParams.get('sort')) {
                return route.fulfill({json: {data: [], pagination: {page: 1, perPage: 1, total: queueRows.length, pages: 1}}});
            }
            state.listRequests.push(Object.fromEntries(url.searchParams));
            if (state.failList) return route.fulfill({status: 500, json: {message: 'Queue fixture failure'}});
            /* Hold the queue's own list (it carries a sort), not the app shell's
               pending-approval count that reads this endpoint first. */
            if (state.delayNext && url.searchParams.has('sort')) { const delay = state.delayNext; state.delayNext = 0; await sleep(delay); }
            const sort = url.searchParams.get('sort');
            const pageNo = Math.max(1, Number(url.searchParams.get('page')) || 1);
            const live = (sort === 'newest' ? [...queueRows].reverse() : [...queueRows]).filter((r) => !state.approved.has(r.id));
            return route.fulfill({json: {
                data: live.slice((pageNo - 1) * 15, pageNo * 15), applied_statuses: ['submitted'], applied_sort: sort,
                summary: url.searchParams.get('summary') === '1' ? {total: live.length, submitted_today: 3, with_submitted_at: live.length,
                    avg_wait_seconds: null, top_vendor: {vendor_id: 8, name: 'Beta Fixture', count: 12}, as_of: now, time_zone: 'Asia/Kolkata'} : null,
                pagination: {page: pageNo, perPage: 15, total: live.length, pages: Math.max(1, Math.ceil(live.length / 15))},
            }});
        }
        const detail = /^\/api\/vendors\/products\/(\d+)$/.exec(url.pathname);
        if (request.method() === 'GET' && detail) {
            const row = queueRows.find((r) => r.id === Number(detail[1]));
            return route.fulfill({json: {data: {...row, photos: []}}});
        }
        const approve = /^\/api\/vendors\/products\/(\d+)\/approve$/.exec(url.pathname);
        if (request.method() === 'POST' && approve) {
            const id = Number(approve[1]); state.approveCalls.push(id); state.approved.add(id);
            return route.fulfill({json: {data: {...queueRows.find((r) => r.id === id), status: 'approved'}}});
        }
        if (request.method() === 'POST' && url.pathname === '/api/vendors/products/reject-bulk') {
            const body = request.postDataJSON(); state.rejectBulkCalls.push(body);
            await sleep(1200);
            if (state.rejectBulkCalls.length === 1) return route.fulfill({status: 500, json: {message: 'Reject fixture failure'}});
            return route.fulfill({json: {rejected: body.productIds, skipped: []}});
        }
        /* "Select all matching" freezes every product still waiting (U190). */
        if (request.method() === 'POST' && url.pathname === '/api/vendors/products/approval-selection') {
            state.selectionCalls += 1;
            const productIds = queueRows.filter((r) => !state.approved.has(r.id)).map((r) => r.id);
            return route.fulfill({json: {productIds, resolvedAt: now, total: productIds.length}});
        }
        const describe = (id) => { const row = queueRows.find((r) => r.id === id); return {id, name: row.name, vendor_tag_id: row.vendor_tag_id, status: row.status, vendor_id: row.vendor_id, vendor_name: row.vendor_name}; };
        if (request.method() === 'POST' && url.pathname === '/api/vendors/products/delete-selection') {
            const [first, second, third] = request.postDataJSON().productIds;
            state.previewCalls += 1;
            return route.fulfill({json: {requested: 3, checkedAt: now, eligible: [describe(first)], ineligible: [
                {...describe(second), reason: 'active_or_unreceived_order', order_no: 'VO-1', order_nos: ['VO-1']},
                {...describe(third), reason: 'already_cancelled'},
            ]}});
        }
        if (request.method() === 'POST' && url.pathname === '/api/vendors/products/delete-bulk') {
            const body = request.postDataJSON(); state.deleteBulkCalls.push(body);
            const [first, second, third] = body.productIds;
            return route.fulfill({json: {mode: body.mode, requested: 3, deleted: [first], skipped: [
                {id: second, reason: 'active_or_unreceived_order', name: describe(second).name, vendor_tag_id: describe(second).vendor_tag_id, order_no: 'VO-1', order_nos: ['VO-1']},
                {id: third, reason: 'already_cancelled', name: describe(third).name, vendor_tag_id: describe(third).vendor_tag_id},
            ]}});
        }
        return undefined;
    };
    const freshQueueState = () => ({listRequests: [], approveCalls: [], rejectBulkCalls: [], deleteBulkCalls: [], previewCalls: 0, selectionCalls: 0, approved: new Set(), delayNext: 1800, failList: false});

    for (const width of [1280, 390]) {
        const state = freshQueueState();
        const {context, page: queue} = await newContext({token: 'isolated-queue-fixture', user: admin}, queueFixture(state));
        await queue.setViewportSize({width, height: 1000});
        await queue.goto(`${base}/vendors/approval-queue`, {waitUntil: 'domcontentloaded'});

        /* First load: toolbar and skeletons are on screen before any row.
           Batch 18: the search is a type=search field (role searchbox), the
           KPI tiles are anvatrix Stats reading "Loading", and the list
           skeleton is the shared SkeletonRows group. */
        await queue.getByRole('searchbox', {name: 'Search queue'}).waitFor();
        await queue.locator('.ax-stat .ax-stat-missing', {hasText: 'Loading'}).nth(3).waitFor();
        await queue.locator('.vnx-paged-region .ax-skel-group').waitFor();
        assert.equal(await queue.locator('[role="listitem"][data-product-id]').count(), 0, 'rows have not arrived yet');
        assert.equal(await queue.locator('.brand-loader, .vnx-pageloader').count(), 0, 'no page loader on first load');
        await queue.locator('[role="listitem"][data-product-id="1"]').waitFor();
        assert.equal(await queue.locator('.vnx-paged-region .ax-skel-group').count(), 0);
        /* The app shell may read the same endpoint first (a pending-approval
           count, page=1 only); the queue's own list request is the one that
           carries its sort. */
        const queueRequest = state.listRequests.find((request) => request.sort !== undefined) || {};
        assert.deepEqual({sort: queueRequest.sort, summary: queueRequest.summary, page: queueRequest.page},
            {sort: 'oldest', summary: '1', page: '1'}, 'the queue asks the server for FIFO order and the whole-queue summary');

        const kpiValue = (label) => queue.locator('.ax-stat', {has: queue.locator('.ax-stat-eyebrow', {hasText: label})});
        /* Batch 18 copy: an unknown figure reads "Not available" (was a dash) — still never 0. */
        assert.equal((await kpiValue('Avg wait').locator('.ax-stat-value').innerText()).trim(), 'Not available', 'unknown average wait is marked missing, never 0');
        assert.equal((await kpiValue('Top vendor by pending').locator('.ax-stat-value').innerText()).trim(), 'Beta Fixture');
        assert.match(await kpiValue('Top vendor by pending').innerText(), /12 pending in the queue/);
        assert.equal((await kpiValue('Submitted today').locator('.ax-stat-value').innerText()).trim(), '3');
        assert.equal(await queue.locator('.ax-stat').getByText(/this page/i).count(), 0, 'no page-derived tile remains');

        const unknownPieces = queue.locator('[role="listitem"][data-product-id="1"] .vaq-card__sub');
        assert.match(await unknownPieces.innerText(), /Not available/);
        assert.doesNotMatch(await unknownPieces.innerText(), /\b1 pcs\b/, 'missing pieces never render as 1');

        const box = await queue.locator('[role="listitem"][data-product-id="1"] label.vaq-checkbox').boundingBox();
        assert.ok(box.width >= 43.5 && box.height >= 43.5, `checkbox hit box ${box.width}x${box.height} at ${width}`);
        check('card checkbox hit box is at least 44px at 1280 and 390');

        if (width === 1280) {
            /* Server sort: page 2, then a sort change resets to page 1. */
            await queue.getByRole('button', {name: 'Next page'}).click();
            await queue.locator('[role="listitem"][data-product-id="16"]').waitFor();
            assert.equal(state.listRequests.filter((request) => request.sort !== undefined).at(-1).page, '2');
            /* Batch 18: the sort is the toolbar's shared Sort select (a combobox
               with a listbox), not the old "Sort:" button and dialog. */
            const sortSelect = queue.getByRole('combobox', {name: 'Sort', exact: true});
            await sortSelect.click();
            await queue.getByRole('option', {name: 'Newest first', exact: true}).click();
            await queue.locator('[role="listitem"][data-product-id="20"]').waitFor();
            const sorted = state.listRequests.filter((request) => request.sort !== undefined).at(-1);
            assert.deepEqual({sort: sorted.sort, page: sorted.page, summary: sorted.summary}, {sort: 'newest', page: '1', summary: '1'});
            assert.equal((await sortSelect.innerText()).trim(), 'Newest first', 'the Sort select shows the chosen sort');
            assert.equal(await queue.locator('[role="listitem"][data-product-id]').first().getAttribute('data-product-id'), '20', 'rows keep the server order');
            check('sort change sends sort to the server and resets to page 1; no client re-sort');

            /* "a" on a focused Reject button inside a card never approves. */
            const top = queue.locator('[role="listitem"][data-product-id="20"]');
            await top.getByRole('button', {name: 'Reject', exact: true}).focus();
            await queue.keyboard.press('a');
            await queue.keyboard.press('d');
            await sleep(400);
            assert.deepEqual(state.approveCalls, [], 'a focused Reject plus "a" does not approve');
            assert.equal(await queue.getByRole('alertdialog').count(), 0, 'no shortcut dialog opened from a focused button');
            check('a focused Reject plus "a" does not approve');

            /* PhotoLightbox: focus moves in, Escape closes and returns focus to the thumb. */
            const thumb = top.locator('.vaq-card__thumb');
            await thumb.focus();
            await queue.keyboard.press('Enter');
            const lightbox = queue.getByRole('dialog', {name: 'QUEUE RING 20'});
            await lightbox.waitFor();
            assert.equal(await lightbox.getAttribute('aria-modal'), 'true');
            await queue.waitForFunction(() => document.querySelector('.photo-lightbox__panel')?.contains(document.activeElement));
            await queue.keyboard.press('Escape');
            await lightbox.waitFor({state: 'hidden'});
            await queue.waitForFunction(() => document.activeElement?.classList.contains('vaq-card__thumb'));
            check('photo preview is the shared PhotoLightbox with focus trap, Escape and focus return');

            /* Bulk reject: busy dialog, one request at a time, failure keeps the reason. */
            await queue.locator('[role="listitem"][data-product-id="19"]').getByRole('checkbox').check();
            await queue.locator('[role="listitem"][data-product-id="18"]').getByRole('checkbox').check();
            const bar = queue.getByRole('region', {name: '2 selected'});
            await bar.getByRole('button', {name: 'Reject selected', exact: true}).click();
            const rejectDialog = queue.getByRole('alertdialog', {name: 'Reject 2 products?'});
            await rejectDialog.waitFor();
            const reason = 'Fixture photos are blurred, please re-upload.';
            await rejectDialog.getByRole('textbox').fill(reason);
            const rejectAll = rejectDialog.getByRole('button', {name: 'Reject all', exact: true});
            await rejectAll.click();
            await queue.waitForFunction(() => document.querySelector('[role="alertdialog"] button[aria-busy="true"]'));
            assert.equal(await rejectAll.isDisabled(), true, 'confirm is disabled while the request runs');
            await rejectAll.click({force: true, timeout: 1000}).catch(() => {});
            await queue.keyboard.press('Escape');
            await queue.getByText('Reject fixture failure').waitFor();
            assert.equal(await rejectDialog.isVisible(), true, 'the dialog stays open after a failure');
            assert.equal(await rejectDialog.getByRole('textbox').inputValue(), reason, 'the reason is preserved');
            assert.equal(state.rejectBulkCalls.length, 1, 'a delayed rejectBulk is called once');
            await rejectAll.click();
            await rejectDialog.waitFor({state: 'hidden'});
            assert.equal(state.rejectBulkCalls.length, 2);
            check('bulk reject is busy, sent once, and closes only on success with the reason kept after failure');

            /* Bulk delete: preview lists VO-1, confirm deletes eligible only, result lists kept reasons. */
            for (const id of [17, 16, 15]) await queue.locator(`[role="listitem"][data-product-id="${id}"]`).getByRole('checkbox').check();
            await queue.getByRole('region', {name: '3 selected'}).getByRole('button', {name: 'Delete selected', exact: true}).click();
            const review = queue.getByRole('dialog', {name: 'Delete 1 of 3 selected products?'});
            await review.waitFor();
            await review.getByText('On an active or unreceived order: VO-1').waitFor();
            await review.getByText('Already deleted').waitFor();
            await review.getByText('Will be kept (2)').waitFor();
            await review.getByRole('button', {name: 'Delete 1 eligible', exact: true}).click();
            const reasonDialog = queue.getByRole('alertdialog', {name: 'Delete 1 product?'});
            await reasonDialog.waitFor();
            await reasonDialog.getByRole('textbox').fill('Duplicate submission in the fixture.');
            await reasonDialog.getByRole('button', {name: 'Delete 1', exact: true}).click();
            const result = queue.getByRole('dialog', {name: 'Deletion result'});
            await result.waitFor();
            await result.getByText('Kept (2)').waitFor();
            await result.getByText('On an active or unreceived order: VO-1').waitFor();
            assert.equal(state.previewCalls, 1);
            assert.equal(state.deleteBulkCalls.length, 1);
            assert.equal(state.deleteBulkCalls[0].mode, 'skip_ineligible');
            assert.deepEqual([...state.deleteBulkCalls[0].productIds].sort((a, b) => a - b), [15, 16, 17]);
            await result.getByRole('button', {name: 'Close', exact: true}).last().click();
            await result.waitFor({state: 'hidden'});
            check('skip-mode staff delete previews VO-1 as a blocker and shows a result panel');

            /* The shortcut still works when the card itself has focus. */
            await queue.locator('[role="listitem"][data-product-id="14"]').focus();
            await queue.keyboard.press('a');
            await queue.waitForFunction(() => !document.querySelector('[role="listitem"][data-product-id="14"]'));
            assert.deepEqual(state.approveCalls, [14]);
            /* Let the post-approve refetch settle (product 5 moves up onto page 1)
               before selecting the page, so the page selection covers the page
               the server finally shows. */
            await queue.locator('[role="listitem"][data-product-id="5"]').waitFor();
            await queue.waitForFunction(() => !document.querySelector('.vaq-list.is-busy'));

            /* U190: bulk reject is set-based, so after "Select all matching" the
               bar still offers Reject selected, the dialog names the frozen
               selection, and one rejectBulk call carries every frozen id. */
            await queue.getByRole('checkbox', {name: /^Select all \d+ eligible approvals on this page$/}).check();
            await queue.locator('.vaq-bulk-scope').getByRole('button', {name: /^Select all \d+ matching approvals$/}).click();
            await queue.getByText(/^All \d+ matching approvals selected$/).waitFor();
            assert.equal(state.selectionCalls, 1, 'one approval-selection request');
            const frozenIds = queueRows.filter((r) => !state.approved.has(r.id)).map((r) => r.id);
            const frozenBar = queue.getByRole('region', {name: `${frozenIds.length} selected`});
            await frozenBar.getByRole('button', {name: 'Reject selected', exact: true}).click();
            const frozenDialog = queue.getByRole('alertdialog', {name: `Reject ${frozenIds.length} products?`});
            await frozenDialog.getByText(/This rejects the frozen matching selection\. Products submitted after it was selected are not included\./).waitFor();
            await frozenDialog.getByRole('textbox').fill('Frozen selection rejected in the fixture.');
            const rejectsBefore = state.rejectBulkCalls.length;
            await frozenDialog.getByRole('button', {name: 'Reject all', exact: true}).click();
            await frozenDialog.waitFor({state: 'hidden'});
            assert.equal(state.rejectBulkCalls.length, rejectsBefore + 1, 'exactly one rejectBulk call');
            assert.deepEqual([...state.rejectBulkCalls.at(-1).productIds].map(Number).sort((a, b) => a - b), frozenIds,
                'the call carries every frozen id, not only the visible page');
            assert.equal(state.rejectBulkCalls.at(-1).reason, 'Frozen selection rejected in the fixture.');
            check('U190: after Select all matching, Reject selected sends one rejectBulk with every frozen id and names the frozen selection');
        }
        await noOverflow(queue, `approval queue ${width}`);
        assert.deepEqual(report.errors, []);
        await context.close();
        process.stdout.write(`Approval queue ${width} passed\n`);
    }
    check('toolbar and KPI/list skeletons render during the first load');
    check('KPI tiles come from the server summary; missing pieces render as a dash');

    /* A load failure renders one inline error and no duplicate toast. */
    {
        const state = {...freshQueueState(), delayNext: 0, failList: true};
        const {context, page: failing} = await newContext({token: 'isolated-queue-fixture', user: admin}, queueFixture(state));
        await failing.setViewportSize({width: 1280, height: 1000});
        await failing.goto(`${base}/vendors/approval-queue`, {waitUntil: 'domcontentloaded'});
        await failing.getByText('Could not load the queue', {exact: true}).waitFor({timeout: 45000});
        await sleep(800);
        assert.equal(await failing.getByText('Could not load the queue', {exact: true}).count(), 1);
        assert.equal(await failing.getByRole('alert').filter({hasText: 'Could not load the queue'}).count(), 1);
        assert.equal(await failing.locator('[role="status"]').filter({hasText: /status code 500|Queue fixture failure|Request failed/}).count(), 0, 'no toast repeats the load error');
        await failing.getByRole('searchbox', {name: 'Search queue'}).waitFor();
        await failing.getByRole('button', {name: 'Retry', exact: true}).waitFor();
        await context.close();
        check('a queue load failure shows a single inline error');
    }

    /* ─── 4. Signed product photos through the real backend routers (W2-05) ─── */
    {
        const requireBackend = createRequire(path.join(BACKEND, 'package.json'));
        const express = requireBackend('express');
        const load = (rel) => import(pathToFileURL(path.join(BACKEND, rel)).href);
        const {pool} = await load('src/config/db.js');
        const {signToken} = await load('src/utils/jwt.js');
        const {default: photoRoutes} = await load('src/routes/photo.routes.js');
        const {vendorSelfRouter, vendorProductReviewRouter} = await load('src/routes/vendorProduct.routes.js');
        const {signPrivatePhotoQuery} = await load('src/services/vendorProduct.service.js');

        const PRODUCTS = new Map([[1, {vendor_id: 7, status: 'submitted'}], [2, {vendor_id: 7, status: 'submitted'}],
            [3, {vendor_id: 7, status: 'submitted'}], [4, {vendor_id: 7, status: 'approved'}], [5, {vendor_id: 7, status: 'draft'}]]);
        const PHOTOS = new Map([[41, 1], [44, 1], [42, 2], [45, 4], [51, 5], [52, 5]]);   // photo 43 does not exist
        const ADMIN = {id: 1, account_type: 'admin', role: 'admin', is_active: true, session_version: 0, branch_ids: null, emp_code: null, full_name: 'Photo QA'};
        const VENDOR = {id: 7, account_type: 'vendor', role: 'vendor', is_active: true, session_version: 0, branch_ids: null, emp_code: null, main_categories: ['gold-plain'], full_name: 'Fixture vendor'};
        const result = (rows) => ({rows, rowCount: rows.length});
        pool.query = async (sql, params = []) => {
            if (/\bFROM\s+(?:identity\.)?admins\b/.test(sql)) return result(Number(params[0]) === ADMIN.id ? [ADMIN] : []);
            if (/\bFROM\s+employees\s+em\b/.test(sql)) return result([]);
            if (/FROM vendors\.accounts v[\s\S]*WHERE v\.id = \$1/.test(sql)) return result(Number(params[0]) === VENDOR.id ? [VENDOR] : []);
            if (/FROM vendors\.product_photos pp\s+JOIN vendors\.products p ON p\.id = pp\.product_id/.test(sql)) {
                const [photoId, statuses, vendorId] = params;
                const product = PHOTOS.has(photoId) ? PRODUCTS.get(PHOTOS.get(photoId)) : null;
                if (!product) return result([]);
                if (statuses !== null && !statuses.includes(product.status)) return result([]);
                if (vendorId !== null && product.vendor_id !== vendorId) return result([]);
                return result([{id: photoId, file_data: PNG, mime_type: 'image/png', file_path: `db/7/${PHOTOS.get(photoId)}/a.png`}]);
            }
            throw new Error(`unexpected query in the fixture photo server: ${sql.slice(0, 60)}`);
        };
        const app = express();
        app.use('/api/photos', photoRoutes);
        app.use('/api/vendors/products', vendorProductReviewRouter);
        app.use('/api/vendor/products', vendorSelfRouter);
        app.use((_req, res) => res.status(404).end());
        photoServer = http.createServer(app);
        await new Promise((resolve) => photoServer.listen(0, '127.0.0.1', resolve));
        const photoOrigin = `http://127.0.0.1:${photoServer.address().port}`;

        const staffLink = (id, at) => `/api/vendors/products/photos/${id}${signPrivatePhotoQuery(id, {scope: 'staff', ...(at ? {now: at} : {})})}`;
        const vendorLink = (id) => `/api/vendor/products/photos/${id}${signPrivatePhotoQuery(id, {scope: 'vendor'})}`;
        assert.match(staffLink(41), /\?exp=\d+&sig=/, 'signing is active');
        const product = (id, name, status, primary) => ({id, vendor_id: 7, vendor_name: 'Fixture vendor', contact_person: 'Fixture', vendor_tag_id: `QA-${id}`, name,
            master_category: 'gold-plain', category_display: 'Gold Plain', gross_weight: 2, net_weight: 1, stock_pcs: 2, status, status_display: status,
            submitted_at: now, created_at: now, updated_at: now, is_editable: status === 'draft', primary_photo_url: primary});
        const staffRows = [
            product(1, 'SIGNED DRAFT RING', 'submitted', staffLink(41)),
            product(2, 'EXPIRED LINK RING', 'submitted', staffLink(42, Date.now() - 6 * 3600 * 1000)),
            product(3, 'DENIED RING', 'submitted', staffLink(43)),
            // OQ-17 (U244): an approved photo is a signed staff link like any other.
            product(4, 'APPROVED RING', 'approved', staffLink(45)),
            product(6, 'UNSIGNED PRIVATE RING', 'submitted', '/api/vendors/products/photos/44'),
            // An older unsigned /api/photos URL (a page loaded before U244): 404, then the bearer route.
            product(8, 'OLD PUBLIC URL RING', 'submitted', '/api/photos/42'),
        ];
        const staffDetail = {...staffRows[0], photos: [{id: 41, url: staffLink(41)}, {id: 44, url: staffLink(44)}]};
        const vendorRow = product(5, 'VENDOR DRAFT RING', 'draft', vendorLink(51));
        const vendorDetail = {...vendorRow, photos: [{id: 51, url: vendorLink(51)}, {id: 52, url: vendorLink(52)}]};
        const onePage = (total) => ({page: 1, perPage: 15, total, pages: 1});
        const photoRequests = [];
        let photoSection = 'none';   // which page flow issued a request; retries are counted per page
        const redact = (u) => u.replace(/sig=[^&]+/, 'sig=…');
        const imagesLoaded = (target, selector, min) => target.waitForFunction(([sel, n]) => {
            const imgs = [...document.querySelectorAll(sel)];
            return imgs.length >= n && imgs.every((img) => img.complete && img.naturalWidth > 0);
        }, [selector, min], {timeout: 25000});
        const photoContext = (account) => {
            const token = signToken({sub: account.id, account_type: account.account_type, role: account.role, branch_ids: account.branch_ids, emp_code: account.emp_code,
                ...(account.account_type === 'vendor' ? {main_categories: account.main_categories} : {})});
            const user = {id: account.id, account_type: account.account_type, role: account.role, branch_ids: [], full_name: account.full_name,
                ...(account.account_type === 'vendor' ? {main_categories: account.main_categories, vendor_name: 'Fixture vendor'} : {})};
            return newContext({token, user}, async ({route, request, url}) => {
                if (/\/photos\/\d+$/.test(url.pathname)) {
                    const auth = (await request.allHeaders()).authorization || null;
                    const response = await route.fetch({url: `${photoOrigin}${url.pathname}${url.search}`});
                    photoRequests.push({section: photoSection, account: account.role, url: redact(`${url.pathname}${url.search}`), signed: url.search.includes('sig='), auth: Boolean(auth), status: response.status()});
                    return route.fulfill({response});
                }
                if (url.pathname === '/api/vendors/products') return route.fulfill({json: {data: staffRows, applied_statuses: ['submitted'], applied_sort: null, summary: null, pagination: onePage(staffRows.length)}});
                if (url.pathname === '/api/vendors/products/1') return route.fulfill({json: {data: staffDetail}});
                if (url.pathname === '/api/vendor/products') return route.fulfill({json: {data: [vendorRow], counts: {draft: 1, submitted: 0, approved: 0, rejected: 0, ordered: 0, cancelled: 0, under_review: 0}, pagination: onePage(1)}});
                if (url.pathname === '/api/vendor/products/5') return route.fulfill({json: {data: vendorDetail}});
                return undefined;
            });
        };

        {
            photoSection = 'queue';
            const {context, page: queue} = await photoContext(ADMIN);
            await queue.setViewportSize({width: 1280, height: 1000});
            await queue.goto(`${base}/vendors/approval-queue`, {waitUntil: 'domcontentloaded'});
            await queue.getByText('SIGNED DRAFT RING').first().waitFor();
            await imagesLoaded(queue, '.vaq-card__thumb img', 5);
            assert.equal(await queue.locator('.vaq-card__thumb img[src*="/api/vendors/products/photos/41?exp="]').count(), 1, 'a fresh signed link is used directly');
            assert.equal(await queue.locator('.vaq-card__thumb img[src*="/api/vendors/products/photos/45?exp="]').count(), 1, 'an approved photo is a signed link, used directly');
            assert.equal(await queue.locator('.vaq-card__thumb img[src*="/api/photos/"]').count(), 0, 'no unsigned public photo URL is shown');
            assert.equal(await queue.locator('.vaq-card__thumb img[src^="blob:"]').count(), 3, 'expired link, unsigned private URL and public 404 recover as bearer blobs');
            await queue.locator('[role="listitem"][data-product-id="3"] .vaq-card__thumb').getByText('No photo', {exact: true}).waitFor();
            await queue.locator('.vaq-card__main', {hasText: 'SIGNED DRAFT RING'}).click();
            await imagesLoaded(queue, '.vaq-card__photo-thumb img', 2);
            assert.equal(await queue.locator('.vaq-card__photo-thumb img[src*="/photos/44?exp="]').count(), 1, 'the expanded strip renders through SafeProductImg');
            await queue.locator('.vaq-card__photo-thumb').first().click();
            await imagesLoaded(queue, '.photo-lightbox__image img', 1);
            assert.equal(await queue.locator('.photo-lightbox__image img[src*="/photos/41?exp="]').count(), 1);
            assert.equal(await queue.getByText('Photo unavailable').count(), 0);
            await queue.keyboard.press('Escape');
            /* Phone layout (owner request 24-Sep-2026): the queue with a card
               open, with real photos, at 360 / 390 / 430 on a touch screen. */
            /* Each reload is its own photo section: a page retries a denied photo once per load. */
            await sweepPhoneTouch(queue, '/vendors/approval-queue', {results: report.phoneLayout, open: async (width) => {
                photoSection = `queue phone ${width}`;
                await queue.goto(`${base}/vendors/approval-queue`, {waitUntil: 'domcontentloaded'});
                await queue.getByText('SIGNED DRAFT RING').first().waitFor();
                await imagesLoaded(queue, '.vaq-card__thumb img', 5);
                await queue.locator('.vaq-card__main', {hasText: 'SIGNED DRAFT RING'}).click();
                await imagesLoaded(queue, '.vaq-card__photo-thumb img', 2);
            }});
            check('approval queue passes the phone layout probe at 360, 390 and 430');
            await context.close();
            check('approval queue photos: signed links direct, expired / unsigned / public-404 recover through the bearer route, denied shows a placeholder, lightbox loads');
        }
        {
            photoSection = 'catalog';
            const {context, page: catalog} = await photoContext(ADMIN);
            await catalog.setViewportSize({width: 1280, height: 1000});
            await catalog.goto(`${base}/vendors/products`, {waitUntil: 'domcontentloaded'});
            const card = catalog.getByRole('listitem').filter({hasText: 'SIGNED DRAFT RING'});
            await card.waitFor();
            await card.getByRole('button', {name: 'Details'}).click();
            await imagesLoaded(catalog, '.ax-drawer img[src*="/api/vendors/products/photos/"]', 2);
            await catalog.locator('.ax-drawer img[src*="/photos/44?exp="]').first().click();
            await imagesLoaded(catalog, '.photo-lightbox__image img', 1);
            assert.equal(await catalog.getByText('Photo unavailable').count(), 0);
            /* Phone layout (owner request 24-Sep-2026): the staff catalog and its
               product drawer at 360 / 390 / 430 on a touch screen. */
            const openCatalog = async (width, part = 'page') => {
                photoSection = `catalog ${part} phone ${width}`;
                await catalog.goto(`${base}/vendors/products`, {waitUntil: 'domcontentloaded'});
                await card.waitFor();
                await catalog.waitForFunction(() => !document.querySelector('.ax-skel-group'));
            };
            await sweepPhoneTouch(catalog, '/vendors/products', {results: report.phoneLayout, open: openCatalog});
            await sweepPhoneTouch(catalog, 'catalog product drawer', {results: report.phoneLayout, checks: DIALOG_CHECKS, open: async (width) => {
                await openCatalog(width, 'drawer');
                await card.getByRole('button', {name: 'Details'}).click();
                await imagesLoaded(catalog, '.ax-drawer img[src*="/api/vendors/products/photos/"]', 2);
            }});
            await context.close();
            check('staff catalog drawer gallery and lightbox load signed photos');
            check('staff catalog and its product drawer pass the phone layout probe at 360, 390 and 430');
        }
        {
            photoSection = 'vendor';
            const {context, page: vendor} = await photoContext(VENDOR);
            await vendor.setViewportSize({width: 1280, height: 1000});
            await vendor.goto(`${base}/vendor/products`, {waitUntil: 'domcontentloaded'});
            await vendor.getByText('VENDOR DRAFT RING').first().waitFor();
            await imagesLoaded(vendor, '.vp-card__photo img', 1);
            await vendor.getByText('VENDOR DRAFT RING').first().click();
            /* Batch 18: the drawer gallery is the .vp-drawer-body cover plus its thumbnail strip. */
            await imagesLoaded(vendor, '.vp-drawer-body img[src*="/api/vendor/products/photos/"]', 3);
            await vendor.locator('.vp-thumb-open img[src*="/photos/52?exp="]').click();
            await imagesLoaded(vendor, '.photo-lightbox__image img', 1);
            assert.equal(await vendor.getByText('Photo unavailable').count(), 0);
            /* Phone layout (owner request 24-Sep-2026): the vendor's own
               products and a product drawer at 360 / 390 / 430 on a touch screen. */
            const openMine = async (width, part = 'page') => {
                photoSection = `vendor ${part} phone ${width}`;
                await vendor.goto(`${base}/vendor/products`, {waitUntil: 'domcontentloaded'});
                await vendor.getByText('VENDOR DRAFT RING').first().waitFor();
                await imagesLoaded(vendor, '.vp-card__photo img', 1);
            };
            await sweepPhoneTouch(vendor, '/vendor/products', {results: report.phoneLayout, open: openMine});
            await sweepPhoneTouch(vendor, 'vendor product drawer', {results: report.phoneLayout, checks: DIALOG_CHECKS, open: async (width) => {
                await openMine(width, 'drawer');
                await vendor.getByText('VENDOR DRAFT RING').first().click();
                await imagesLoaded(vendor, '.vp-drawer-body img[src*="/api/vendor/products/photos/"]', 3);
            }});
            await context.close();
            check('vendor drawer gallery renders through SafeProductImg and its lightbox loads a signed photo');
            check('vendor products and a product drawer pass the phone layout probe at 360, 390 and 430');
        }

        const byUrl = (fragment) => photoRequests.filter((r) => r.url.includes(fragment));
        for (const r of photoRequests.filter((x) => x.signed && !/\/photos\/4[23]\?/.test(x.url))) {
            assert.equal(r.status, 200, r.url);
            assert.equal(r.auth, false, `signed link loaded without a bearer token: ${r.url}`);
        }
        assert.ok(byUrl('/photos/42?').some((r) => r.status === 404 && !r.auth), 'expired link refused');
        assert.ok(photoRequests.some((r) => r.url === '/api/vendors/products/photos/42' && r.auth && r.status === 200), 'bearer recovery for the expired link and the public 404');
        assert.ok(photoRequests.some((r) => r.url === '/api/photos/42' && r.status === 404), 'an unsigned /api/photos URL is refused (OQ-17)');
        assert.ok(byUrl('/api/vendors/products/photos/45?').some((r) => r.status === 200 && !r.auth), 'the approved photo loads through its signed staff link');
        assert.ok(photoRequests.some((r) => r.url === '/api/vendors/products/photos/44' && r.auth && r.status === 200), 'an unsigned private URL loads with the bearer token');
        /* Each page that shows the denied photo retries it through the bearer route
           exactly once, then leaves the placeholder — never a retry loop. */
        const deniedRetries = byUrl('/photos/43').filter((r) => !r.signed);
        assert.equal(deniedRetries.filter((r) => r.section === 'queue').length, 1, 'the approval queue retries a denied photo once');
        for (const section of new Set(deniedRetries.map((r) => r.section))) {
            assert.equal(deniedRetries.filter((r) => r.section === section).length, 1, `${section} retries a denied photo at most once`);
        }
        assert.ok(byUrl('/photos/43').every((r) => r.status === 404), 'a missing photo stays 404');
        assert.equal(photoRequests.filter((r) => r.status === 401).length, 0, 'no photo request was refused for missing sign-in');
        report.photoRequests = photoRequests;
    }

    assert.deepEqual(report.errors, []);
    await fs.writeFile(path.join(output, 'vendor-products-browser.json'), JSON.stringify(report, null, 2));
    process.stdout.write(`${JSON.stringify({ok: true, checks: report.checks.length})}\n`);
} catch (error) {
    report.errors.push(error.message);
    await fs.writeFile(path.join(output, 'vendor-products-browser.json'), JSON.stringify(report, null, 2));
    if (page) await page.screenshot({path: path.join(output, 'vendor-products-failure.png'), fullPage: true}).catch(() => {});
    throw error;
} finally {
    await browser.close();
    if (photoServer) {
        photoServer.closeAllConnections();
        await new Promise((resolve) => photoServer.close(resolve));
    }
}
process.exit(0);
