import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { assertKnownStillMatched, checkAccessibility } from './helpers/axe.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

/* W6-03 fixture: the vendor orders list.
 *   - ?status=completed filters on load (UIB-26)
 *   - the Ageing grid drill (?age_basis, age_min/age_max or age_undated,
 *     branch_id) seeds the list and stats calls, shows removable chips, and
 *     a refused combination reads as the server's sentence (U253)
 *   - typing fires ONE list request after 300ms (UIB-40)
 *   - a failed stats call shows "—" tiles, a notice and a working Retry (UIB-41)
 *   - rows are a real <table> with no nested-interactive row buttons (UIB-39)
 *   - the mobile card carries Received and Sent at 360
 *   - bulk cancel: preview lists ineligible reasons, the result panel reports
 *     cancelled / skipped (STATUS_NOT_CANCELLABLE, STATUS_CHANGED) (RCPT-07)
 *   - the peek drawer acts on an order and both it and the list refresh (W3-03)
 *   - IST times whatever the browser timezone (UIB-42)
 *   - accessibility (OA-U105): axe-core (wcag2a + wcag2aa, helpers/axe.mjs)
 *     runs on the loaded list at 360 and 1440, the open peek drawer and the
 *     vendor's list; any serious or critical violation fails the run
 * Every /api call is answered here with synthetic data; any other origin is
 * aborted. */
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const evidence = evidenceDir();
clearStaleFailure(evidence, 'vendor-orders-list-failure.png');
const report = { fixtureOnly: true, viewports: [], checks: [], failures: [], accessibility: [] };
/* A serious axe finding in a shared component these pages do not own, recorded
   as a follow-up (OA-U105): the date filter's role=button wrapper around its
   own date input (components/ui/DateDisplayField.jsx) is nested-interactive.
   Any other node or rule still fails. Remove when the follow-up lands:
   assertKnownStillMatched fails the run once the entry matches nothing. */
const KNOWN_A11Y = [{ id: 'nested-interactive', selector: '.date-display-input-wrap', followUp: 'DateDisplayField nests its date input in a role=button wrapper' }];

const user = { id: 999993, sub: 999993, account_type: 'admin', role: 'super_admin', full_name: 'Orders QA', branch_ids: [4] };
const ORDERS = [
    { id: 1, order_no: 'ORD123-SENT', status: 'sent_to_vendor', status_display: 'Sent to Vendor', updated_at: '2026-09-15T06:00:00Z',
        item_count: 3, outstanding_pcs: 20, reflected_pcs: 0, receipt_state: 'awaiting_receipt', receipt_state_label: 'Awaiting receipt' },
    { id: 2, order_no: 'ORD124-CONFIRMED', status: 'confirmed_by_vendor', status_display: 'Confirmed', updated_at: '2026-09-15T06:05:00Z',
        item_count: 2, outstanding_pcs: 8, reflected_pcs: 0, receipt_state: 'awaiting_receipt', receipt_state_label: 'Awaiting receipt' },
    { id: 3, order_no: 'ORD125-STALE', status: 'sent_to_vendor', status_display: 'Sent to Vendor', updated_at: '2026-09-15T06:10:00Z',
        item_count: 1, outstanding_pcs: 4, reflected_pcs: 0, receipt_state: 'awaiting_receipt', receipt_state_label: 'Awaiting receipt' },
    { id: 4, order_no: 'ORD126-DONE', status: 'completed', status_display: 'Completed', updated_at: '2026-09-15T06:20:00Z',
        item_count: 5, outstanding_pcs: 12, reflected_pcs: 0, receipt_state: 'awaiting_receipt', receipt_state_label: 'Awaiting receipt' },
].map((order) => ({
    ...order,
    vendor_id: 2, vendor_name: 'Fixture Vendor', branch_id: 4, branch_code: 'TEST', branch_name: 'Fixture Showroom',
    order_type: 'catalog', created_by_name: 'Neha S.', created_by_role: 'manager',
    /* 20:00Z on 14 Sep is 15 Sep 01:30 IST — a browser in New York must still
       render the IST day and time. */
    created_at: '2026-09-14T20:00:00Z', sent_at: '2026-09-14T20:30:00Z', cover_photo_url: null,
}));

const STATS = {
    counts: { draft_cart: 1, pending_approval: 2, sent_to_vendor: 2, confirmed_by_vendor: 1, dispatched: 1, completed: 4,
        rejected_by_vendor: 0, rejected_by_approver: 0, cancelled_by_manager: 0 },
    total: 11,
    receipts: { counts: {}, completed_awaiting_receipt: 3 },
};

let statsMode = 'ok';
let cancelledIds = [];
const listCalls = [];
const statsCalls = [];
const bulkCalls = [];
const cancelCalls = [];

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
try {
    const context = await browser.newContext({ timezoneId: 'America/New_York' });
    await context.addInitScript((seed) => {
        localStorage.setItem('sunaar.token', 'isolated-orders-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(seed));
    }, user);
    await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        const pathname = url.pathname;
        if (!pathname.startsWith('/api')) {
            return url.origin === new URL(base).origin ? route.continue() : route.abort();
        }
        const method = request.method();
        let body = null;
        if (method !== 'GET') { try { body = request.postDataJSON(); } catch { body = null; } }

        if (pathname === '/api/auth/me') return route.fulfill({ json: { user } });
        if (pathname === '/api/vendors/lookup') return route.fulfill({ json: { data: [{ id: 2, vendor_name: 'Fixture Vendor' }] } });
        if (pathname === '/api/org/branches/lookup') {
            return route.fulfill({ json: { branches: [{ id: 4, code: 'TEST', name: 'Fixture Showroom' }] } });
        }
        if (pathname === '/api/vendors/orders/stats') {
            statsCalls.push(url.search);
            if (statsMode === 'error') return route.fulfill({ status: 500, json: { message: 'Status counts are temporarily unavailable.' } });
            return route.fulfill({ json: STATS });
        }
        if (pathname === '/api/vendors/orders/cancel-selection') {
            /* The confirmed order can never be cancelled; everything else can. */
            const ids = body?.order_ids || [];
            const chosen = ORDERS.filter((order) => ids.includes(order.id));
            const eligible = chosen.filter((order) => order.status !== 'confirmed_by_vendor' && order.status !== 'completed');
            const ineligible = chosen.filter((order) => !eligible.includes(order));
            return route.fulfill({
                json: {
                    selection_fingerprint: 'fixture-fingerprint', limit: 500, total: chosen.length, truncated: false,
                    eligible: eligible.map((order) => ({ id: order.id, order_no: order.order_no, status: order.status,
                        status_display: order.status_display, updated_at: order.updated_at, outstanding_pcs: order.outstanding_pcs, branch_id: 4 })),
                    ineligible: ineligible.map((order) => ({ id: order.id, order_no: order.order_no, status: order.status,
                        status_display: order.status_display, reason_code: 'STATUS_NOT_CANCELLABLE',
                        reason_label: 'Cannot be cancelled in its current state' })),
                },
            });
        }
        if (pathname === '/api/vendors/orders/cancel-bulk') {
            bulkCalls.push(body);
            /* Order 3 moved after the preview: it is skipped, never cancelled. */
            const cancelled = (body?.orders || []).filter((entry) => entry.id !== 3);
            cancelledIds = cancelled.map((entry) => entry.id);
            return route.fulfill({
                json: {
                    requested: (body?.orders || []).length,
                    cancelled: cancelled.map((entry) => ({ id: entry.id, order_no: ORDERS.find((order) => order.id === entry.id)?.order_no, status: 'cancelled_by_manager' })),
                    skipped: (body?.orders || []).filter((entry) => entry.id === 3).map((entry) => ({
                        id: entry.id, order_no: ORDERS.find((order) => order.id === entry.id)?.order_no,
                        reason_code: 'STATUS_CHANGED', reason_label: 'Changed after it was selected',
                        message: 'This order changed after it was selected — please refresh.',
                    })),
                    failed: [],
                },
            });
        }
        if (pathname === '/api/vendors/orders') {
            listCalls.push({ url: url.search, at: Date.now() });
            /* The server's own validation (normalizeOrderListFilters): an
               undated age cannot also carry a day range. */
            if (url.searchParams.get('age_undated') === 'true' && (url.searchParams.get('age_min') || url.searchParams.get('age_max'))) {
                return route.fulfill({ status: 422, json: { message: 'An undated age filter cannot also have a minimum or maximum age.',
                    code: 'AGE_UNDATED_WITH_RANGE', details: {} } });
            }
            const status = url.searchParams.get('status');
            const q = url.searchParams.get('q') || '';
            let rows = ORDERS.filter((order) => !cancelledIds.includes(order.id));
            if (status) rows = rows.filter((order) => status.split(',').includes(order.status));
            if (q) rows = rows.filter((order) => order.order_no.toLowerCase().includes(q.toLowerCase()));
            return route.fulfill({
                json: { data: rows, receipt_tracking: 'available',
                    pagination: { page: 1, perPage: 15, total: rows.length, pages: 1 } },
            });
        }
        const detail = pathname.match(/^\/api\/vendors\/orders\/(\d+)(?:\/(timeline|cancel|receipts))?$/);
        if (detail) {
            const order = ORDERS.find((entry) => entry.id === Number(detail[1]));
            const action = detail[2];
            if (!order) return route.fulfill({ status: 404, json: { message: 'Order not found.' } });
            if (action === 'timeline') return route.fulfill({ json: { data: [] } });
            if (action === 'receipts') return route.fulfill({ json: { data: [], commitments: [], receiving_branches: [], scope_options: [] } });
            if (action === 'cancel') {
                cancelCalls.push({ id: order.id, body });
                cancelledIds = [...new Set([...cancelledIds, order.id])];
                return route.fulfill({ json: { data: { ...order, status: 'cancelled_by_manager', status_display: 'Cancelled', allowed_actions: [] } } });
            }
            const cancelled = cancelledIds.includes(order.id);
            return route.fulfill({
                json: { data: { ...order,
                    status: cancelled ? 'cancelled_by_manager' : order.status,
                    status_display: cancelled ? 'Cancelled' : order.status_display,
                    allowed_actions: cancelled ? [] : ['cancel'],
                    items: [{ id: 21, quantity: 3, snapshot_name: 'Gold Ring', snapshot_vendor_tag_id: 'A', snapshot_net_weight: 5, snapshot_gross_weight: 5.5 }],
                    summary: { totals: null, categories: [] } } },
            });
        }
        return route.fulfill({ json: { data: [], rows: [], resources: [], pagination: { page: 1, perPage: 15, total: 0, pages: 0 } } });
    });

    page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.on('pageerror', (error) => report.failures.push(error.message));
    const table = () => page.getByRole('table', { name: 'Vendor orders' });

    /* ── UIB-26: the dashboard drill-through lands filtered ── */
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/vendors/orders?status=completed`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.getByText('ORD126-DONE').waitFor();
    assert.ok(listCalls.length >= 1, 'the list was requested');
    assert.ok(listCalls.every((call) => call.url.includes('status=completed')), 'every list call carried the URL status');
    assert.equal(await page.getByRole('button', { name: /^Completed: 4\./ }).getAttribute('aria-pressed'), 'true');
    assert.equal(await page.getByText('ORD123-SENT').count(), 0, 'other statuses are filtered out');
    report.checks.push('?status=completed filters the list on load and highlights the Completed tile');

    /* ── U253: the Ageing grid drill lands filtered by age and showroom ── */
    {
        const listStart = listCalls.length;
        const statsStart = statsCalls.length;
        await page.goto(`${base}/vendors/orders?status=sent_to_vendor&age_basis=sent_at&age_min=8&age_max=15&branch_id=4`,
            { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.getByText('ORD123-SENT').waitFor();
        const chips = page.locator('.app-filter-bar__chips');
        await chips.getByRole('button', { name: 'Remove Aged 8–15 days since sent filter' }).waitFor();
        await chips.getByRole('button', { name: 'Remove TEST · Fixture Showroom filter' }).waitFor();
        const listAll = listCalls.slice(listStart).map((call) => new URLSearchParams(call.url));
        const listKey = (params) => ['status', 'age_basis', 'age_min', 'age_max', 'branch_id'].map((key) => params.get(key)).join('|');
        const firstList = listAll.findIndex((params) => listKey(params) === 'sent_to_vendor|sent_at|8|15|4');
        assert.ok(firstList >= 0, `the list carries the drill: ${listAll.map(String).join(' ; ')}`);
        assert.ok(listAll.slice(firstList).every((params) => listKey(params) === 'sent_to_vendor|sent_at|8|15|4'), 'every later list call keeps it');
        /* The previous page's own stats read can land after the navigation
           starts, so the check begins at the first drilled stats call. */
        const statsAll = statsCalls.slice(statsStart).map((search) => new URLSearchParams(search));
        const drilledKey = (params) => ['age_basis', 'age_min', 'age_max', 'branch_id'].map((key) => params.get(key)).join('|');
        const firstDrilled = statsAll.findIndex((params) => drilledKey(params) === 'sent_at|8|15|4');
        assert.ok(firstDrilled >= 0, `the tiles count under the same age and showroom: ${statsAll.map(String).join(' ; ')}`);
        assert.ok(statsAll.slice(firstDrilled).every((params) => drilledKey(params) === 'sent_at|8|15|4'), 'every later stats call keeps them');
        assert.equal(statsAll.slice(firstDrilled).some((params) => params.has('status')), false, 'the tiles never carry the status they count');
        /* Removing the age chip drops every age parameter from the list and the URL. */
        const beforeRemove = listCalls.length;
        await chips.getByRole('button', { name: 'Remove Aged 8–15 days since sent filter' }).click();
        await page.waitForFunction(() => !new URL(location.href).searchParams.has('age_basis'));
        await page.waitForTimeout(400);
        const after = listCalls.slice(beforeRemove).map((call) => new URLSearchParams(call.url));
        assert.ok(after.length >= 1 && after.every((params) => !params.has('age_basis') && !params.has('age_min') && !params.has('age_max')),
            'no age parameter after the chip is removed');
        assert.ok(after.every((params) => params.get('branch_id') === '4'), 'the showroom filter stays');
        assert.equal(new URL(page.url()).searchParams.get('branch_id'), '4', 'the showroom stays in the address');
        report.checks.push('U253: ?age_basis=sent_at&age_min=8&age_max=15&branch_id=4 seeds list and stats calls, shows "Aged 8–15 days since sent" and showroom chips; removing the age chip drops it from calls and URL');

        /* The undated column. */
        const undatedStart = listCalls.length;
        await page.goto(`${base}/vendors/orders?status=dispatched&age_basis=dispatched_at&age_undated=true`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await chips.getByRole('button', { name: 'Remove No dispatch date recorded filter' }).waitFor();
        await page.waitForTimeout(400);
        const undated = listCalls.slice(undatedStart).map((call) => new URLSearchParams(call.url));
        assert.ok(undated.length >= 1 && undated.every((params) => params.get('age_undated') === 'true' && params.get('age_basis') === 'dispatched_at'),
            'the undated drill reaches the list');
        report.checks.push('U253: the undated column drill shows "No dispatch date recorded" and sends age_undated=true');

        /* A refused combination reads as the server's sentence, with a way out. */
        await page.goto(`${base}/vendors/orders?age_basis=sent_at&age_undated=true&age_min=3`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        const refusal = page.locator('.vnx-meta[role="alert"]').filter({ hasText: 'An undated age filter cannot also have a minimum or maximum age.' });
        await refusal.waitFor();
        await refusal.getByRole('button', { name: 'Clear age filter' }).click();
        await page.getByText('ORD123-SENT').waitFor();
        assert.equal(new URL(page.url()).searchParams.has('age_undated'), false);
        report.checks.push('U253: a 422 age combination shows the server message and "Clear age filter" recovers the list');
    }

    /* The staff tiles are honest about completion: "Completed" is commercial. */
    await page.getByText('Vendor marked complete — receipt may be pending').first().waitFor();
    await page.getByRole('button', { name: /^Awaiting receipt: 3\./ }).waitFor();
    report.checks.push('completed tile reads "receipt may be pending"; Awaiting receipt tile shows the stats figure');

    /* ── UIB-39: a real table, no nested-interactive rows ── */
    await table().waitFor();
    const structure = await page.evaluate(() => ({
        rowButtons: document.querySelectorAll('button[role="row"]').length,
        cellSpans: document.querySelectorAll('[role="cell"]').length,
        nested: document.querySelectorAll('button button, button a, a button').length,
        rows: document.querySelectorAll('table.app-data-table__table tbody tr').length,
    }));
    assert.deepEqual({ rowButtons: structure.rowButtons, cellSpans: structure.cellSpans, nested: structure.nested },
        { rowButtons: 0, cellSpans: 0, nested: 0 });
    assert.ok(structure.rows >= 1, 'the shared table rendered rows');
    report.checks.push('rows are <tr>/<td> in the shared AppDataTable; no button[role=row] and no nested interactive controls');

    /* AppDataTable falls back to the column KEY when a header is falsy, so an
       empty header would print a lowercase "photo" beside ORDER / SHOWROOM. */
    const headerCells = await page.evaluate(() => Array.from(
        document.querySelectorAll('table.app-data-table__table thead th'),
        (th) => ({ text: th.textContent.trim(), srOnly: th.querySelector('.sr-only')?.textContent.trim() || null })));
    assert.deepEqual(headerCells.filter((cell) => /^(photo|order|showroom|items|receipt|when|status|placedBy)$/.test(cell.text)), [],
        `a header rendered its raw column key: ${JSON.stringify(headerCells)}`);
    assert.ok(headerCells.some((cell) => cell.srOnly === 'Photo'), 'the photo column is named for screen readers');
    report.checks.push('no header renders its raw column key; the photo column carries a screen-reader-only "Photo" name');

    /* ── UIB-42: IST, in a New York browser ── */
    await page.goto(`${base}/vendors/orders`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.getByText('ORD123-SENT').waitFor();
    /* 2026-09-14T20:00Z is 15 Sep 01:30 IST — that date and time are the
       assertion. The month abbreviation itself is the browser's ICU data
       ("Sep" or "Sept"), not something this app decides. */
    const whenText = (await page.locator('.vnx-when').first().innerText()).trim();
    assert.match(whenText, /^15 Sept? · 01:30$/, `WHEN cell rendered "${whenText}"`);
    report.istRendering = whenText;
    report.checks.push(`created 2026-09-14T20:00Z renders as "${whenText}" (IST) with TZ=America/New_York`);

    /* ── UIB-40: one list request per pause, not per keystroke ── */
    const before = listCalls.length;
    await page.getByLabel('Search orders').fill('');
    await page.getByLabel('Search orders').pressSequentially('ORD123', { delay: 30 });
    await page.waitForTimeout(900);
    const typedCalls = listCalls.slice(before).filter((call) => call.url.includes('q=ORD123'));
    const partialCalls = listCalls.slice(before).filter((call) => /q=ORD(?!123)/.test(call.url));
    assert.equal(typedCalls.length, 1, `expected one debounced request, saw ${typedCalls.length}`);
    assert.equal(partialCalls.length, 0, 'no request for a partially typed search');
    await page.getByRole('button', { name: 'Clear search' }).click();
    await page.waitForTimeout(500);
    report.checks.push('typing ORD123 fires exactly one list request after the 300ms debounce');

    /* ── UIB-41: failed counts are "—", never 0 ── */
    statsMode = 'error';
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('status').filter({ hasText: 'Status counts unavailable' }).waitFor();
    await page.getByRole('button', { name: /^Sent · Pending: count unavailable\./ }).waitFor();
    const dashes = await page.locator('.kpi-select .kpi__value').allInnerTexts();
    assert.ok(dashes.every((value) => value.trim() === '—'), `tiles showed ${dashes.join('|')} instead of —`);
    statsMode = 'ok';
    await page.getByRole('button', { name: 'Retry' }).click();
    await page.getByRole('button', { name: /^Sent · Pending: 2\./ }).waitFor();
    report.checks.push('stats 500 → every tile "—" plus a notice; Retry reloads the counts');

    /* ── Responsive sweep, and the mobile card's Received / Sent ── */
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/vendors/orders`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.getByText('ORD123-SENT').first().waitFor();
        const geometry = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth }));
        assert.ok(geometry.scrollWidth <= width + 1, `page overflow at ${width}`);
        if (width < 768) {
            const card = page.locator('.mobile-data-card').first();
            await card.getByText('Received', { exact: true }).waitFor();
            await card.getByText('Sent', { exact: true }).waitFor();
            const cardText = (await card.innerText()).replace(/\s+/g, ' ');
            assert.match(cardText, /Received 15 Sept? · 01:30/, `card at ${width} showed "${cardText}"`);
            assert.match(cardText, /Sent 15 Sept?/, `card at ${width} showed "${cardText}"`);
            /* U106: the mobile card's checkbox names its order too. */
            assert.equal(await page.getByRole('checkbox', { name: 'Select order ORD123-SENT', exact: true }).count(), 1, `card checkbox name at ${width}`);
            assert.equal(await page.getByRole('checkbox', { name: 'Select record', exact: true }).count(), 0, `no "Select record" card at ${width}`);
        }
        if (width === 360 || width === 1440) await checkAccessibility(page, `vendor orders list ${width}`, report.accessibility, { known: KNOWN_A11Y });
        report.viewports.push(geometry);
    }
    report.checks.push('no horizontal overflow at 360–1920; the mobile card keeps Received and Sent');
    report.checks.push('axe (wcag2a, wcag2aa): no serious or critical violation on the loaded list at 360 and 1440');

    /* ── RCPT-07: bulk cancel with ineligible reasons and a result summary ── */
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/vendors/orders`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.getByText('ORD123-SENT').waitFor();
    /* The completed and confirmed rows are not selectable at all. */
    const confirmedCheckbox = page.locator('table.app-data-table__table tbody tr', { hasText: 'ORD124-CONFIRMED' }).locator('input[type=checkbox]');
    assert.equal(await confirmedCheckbox.isDisabled(), true, 'a confirmed order cannot be selected');
    /* U106: every row checkbox names its order; none reads "Select record". */
    const rowBoxes = await page.locator('table.app-data-table__table tbody tr input[type=checkbox]')
        .evaluateAll((boxes) => boxes.map((box) => ({ name: box.getAttribute('aria-label'), disabled: box.disabled })));
    assert.equal(rowBoxes.some(({ name }) => /^Select record$/.test(name || '')), false, 'no row checkbox reads "Select record"');
    assert.deepEqual(rowBoxes.filter(({ disabled }) => !disabled).map(({ name }) => name), ['Select order ORD123-SENT', 'Select order ORD125-STALE'],
        'each cancellable row checkbox is named "Select order <order no>"');
    for (const orderNo of ['ORD123-SENT', 'ORD125-STALE']) {
        assert.equal(await page.getByRole('checkbox', { name: `Select order ${orderNo}`, exact: true }).count(), 1, `${orderNo} checkbox by accessible name`);
    }
    report.checks.push('U106: every cancellable row checkbox is named "Select order <order no>", none "Select record"');
    await page.getByRole('checkbox', { name: 'Select all eligible records on this page' }).check();
    await page.getByRole('region', { name: /selected$/ }).waitFor();
    await page.getByRole('button', { name: /^Cancel 2 orders$/ }).click();
    const drawer = page.getByRole('dialog', { name: /Cancel 2 of 2 selected orders\?/ });
    await drawer.waitFor();
    await drawer.getByText('ORD123-SENT').waitFor();
    await drawer.getByText('ORD125-STALE').waitFor();
    await drawer.getByRole('button', { name: 'Cancel 2 eligible' }).click();
    const reasonDialog = page.getByRole('alertdialog', { name: 'Cancel 2 orders?' });
    await reasonDialog.getByText(/ORD123-SENT, ORD125-STALE/).waitFor();
    const confirmButton = reasonDialog.getByRole('button', { name: 'Cancel 2' });
    assert.equal(await confirmButton.isDisabled(), true, 'a cancellation reason is required');
    await reasonDialog.getByLabel('Reason for cancellation').fill('Stock already available at the showroom.');
    await confirmButton.click();
    await page.getByRole('dialog', { name: 'Cancellation result' }).waitFor();
    const resultDrawer = page.getByRole('dialog', { name: 'Cancellation result' });
    await resultDrawer.getByText('Changed after it was selected').waitFor();
    await resultDrawer.getByText('ORD125-STALE').waitFor();
    assert.equal(bulkCalls.length, 1);
    assert.deepEqual(bulkCalls[0].orders.map((entry) => entry.id), [1, 3]);
    assert.ok(bulkCalls[0].orders.every((entry) => entry.expected_updated_at), 'each order was pinned to the updated_at it was previewed at');
    assert.equal(bulkCalls[0].reason, 'Stock already available at the showroom.');
    /* The drawer offers both a header X and a footer action, both named Close. */
    await resultDrawer.getByRole('button', { name: 'Close' }).last().click();
    await table().getByText('ORD123-SENT').waitFor({ state: 'detached' });
    report.checks.push('bulk cancel previews ineligible reasons, pins expected_updated_at, and reports STATUS_CHANGED skips; the list refreshes');

    /* ── W3-03: the peek drawer acts, and both it and the list refresh ── */
    cancelledIds = [];
    await page.goto(`${base}/vendors/orders`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.getByText('ORD125-STALE').waitFor();
    await page.getByRole('button', { name: 'Open order ORD125-STALE' }).click();
    const peek = page.getByRole('dialog', { name: 'Order ORD125-STALE' });
    await peek.waitFor();
    await peek.getByRole('button', { name: 'Cancel', exact: true }).waitFor();
    await checkAccessibility(page, 'vendor orders peek drawer 1440', report.accessibility, { known: KNOWN_A11Y });
    const listBefore = listCalls.length;
    await peek.getByRole('button', { name: 'Cancel', exact: true }).click();
    const peekConfirm = page.getByRole('alertdialog', { name: 'Cancel this order?' });
    await peekConfirm.getByRole('button', { name: 'Cancel order', exact: true }).click();
    await peek.getByText('Cancelled').first().waitFor();
    assert.equal(cancelCalls.at(-1)?.id, 3);
    await page.waitForTimeout(800);
    assert.ok(listCalls.length > listBefore, 'the list refetched after the drawer mutation');
    await page.keyboard.press('Escape');
    await peek.waitFor({ state: 'hidden' });
    await table().getByText('ORD125-STALE').waitFor({ state: 'detached' });
    report.checks.push('peek drawer cancel refreshes the drawer and the list underneath');

    /* ── The same page as the VENDOR, on /vendor/orders ──
       Same component, different role: the vendor reads its own endpoints, sees
       the vendor tile set and a vendorSafe list with no internal columns, and
       can never select an order for cancellation. */
    const vendorUser = { id: 2, sub: 2, account_type: 'vendor', role: 'vendor', full_name: 'Fixture Vendor' };
    const VENDOR_ORDERS = ORDERS.map(({ branch_id, branch_code, branch_name, created_by_name, created_by_role,
        outstanding_pcs, reflected_pcs, receipt_state, receipt_state_label, ...safe }) => safe);
    const VENDOR_STATS = { counts: { sent_to_vendor: 2, confirmed_by_vendor: 1, dispatched: 1, completed: 4, rejected_by_vendor: 0 }, total: 8 };
    const vendorListCalls = [];
    const vendorContext = await browser.newContext({ timezoneId: 'America/New_York' });
    try {
        await vendorContext.addInitScript((seed) => {
            localStorage.setItem('sunaar.token', 'isolated-orders-fixture-vendor');
            localStorage.setItem('sunaar.user', JSON.stringify(seed));
        }, vendorUser);
        await vendorContext.route('**/*', async (route) => {
            const url = new URL(route.request().url());
            if (!url.pathname.startsWith('/api')) {
                return url.origin === new URL(base).origin ? route.continue() : route.abort();
            }
            if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user: vendorUser } });
            if (url.pathname === '/api/vendor/orders/stats') return route.fulfill({ json: VENDOR_STATS });
            if (url.pathname === '/api/vendor/orders') {
                vendorListCalls.push(url.search);
                const status = url.searchParams.get('status');
                const rows = status ? VENDOR_ORDERS.filter((order) => status.split(',').includes(order.status)) : VENDOR_ORDERS;
                return route.fulfill({ json: { data: rows, pagination: { page: 1, perPage: 15, total: rows.length, pages: 1 } } });
            }
            return route.fulfill({ json: { data: [], pagination: { page: 1, perPage: 15, total: 0, pages: 0 } } });
        });
        const vendorPage = await vendorContext.newPage();
        vendorPage.setDefaultTimeout(20000);
        vendorPage.on('pageerror', (error) => report.failures.push(`vendor: ${error.message}`));
        await vendorPage.setViewportSize({ width: 1440, height: 900 });
        await vendorPage.goto(`${base}/vendor/orders?status=completed`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await vendorPage.getByText('ORD126-DONE').waitFor();

        assert.ok(vendorListCalls.length >= 1, 'the vendor list was requested');
        assert.ok(vendorListCalls.every((search) => search.includes('status=completed')), 'the vendor URL seeded the status too');
        assert.equal(await vendorPage.getByRole('button', { name: /^Completed: 4\./ }).getAttribute('aria-pressed'), 'true');
        /* The vendor tile set, not the staff one. */
        await vendorPage.getByRole('button', { name: /^New \(Awaiting You\): 2\./ }).waitFor();
        assert.equal(await vendorPage.getByRole('button', { name: /^Awaiting receipt/ }).count(), 0, 'receipt tiles are staff-only');

        const vendorHeaders = await vendorPage.evaluate(() => Array.from(
            document.querySelectorAll('table.app-data-table__table thead th'), (th) => th.textContent.trim()));
        for (const internal of ['SHOWROOM', 'RECEIPT', 'PLACED BY']) {
            assert.ok(!vendorHeaders.includes(internal), `${internal} must not reach a vendor (headers: ${vendorHeaders.join('|')})`);
        }
        assert.equal(await vendorPage.locator('table.app-data-table__table input[type=checkbox]').count(), 0,
            'a vendor can never select an order for cancellation');
        const vendorWhen = (await vendorPage.locator('.vnx-when').first().innerText()).trim();
        assert.match(vendorWhen, /^15 Sept? · 01:30$/, `vendor WHEN cell rendered "${vendorWhen}"`);
        await checkAccessibility(vendorPage, 'vendor role orders list 1440', report.accessibility, { known: KNOWN_A11Y });
        report.checks.push('/vendor/orders as the vendor role: URL status seeds the filter, vendor tiles only, no internal columns, no selection');
    } finally {
        await vendorContext.close();
    }

    assertKnownStillMatched(report.accessibility, KNOWN_A11Y);
    report.checks.push('axe: the one known exemption (DateDisplayField nested-interactive) still matches; it fails the run once it goes stale');
    assert.deepEqual(report.failures, []);
} catch (error) {
    report.failures.push(error.message);
    if (page) await page.screenshot({ path: path.join(evidence, 'vendor-orders-list-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await fs.mkdir(evidence, { recursive: true });
    await fs.writeFile(path.join(evidence, 'vendor-orders-list-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify(report, null, 2));
