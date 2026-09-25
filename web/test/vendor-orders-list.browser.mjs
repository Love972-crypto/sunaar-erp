import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { assertKnownStillMatched, checkAccessibility } from './helpers/axe.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { assertPhoneLayout, PHONE_WIDTHS } from './helpers/mobile-probe.mjs';
import { sweepPhoneTouch } from './helpers/phone-touch.mjs';

/* W6-03 fixture: the vendor orders list.
 *   - ?status=completed filters on load (UIB-26)
 *   - the Ageing grid drill (?age_basis, age_min/age_max or age_undated,
 *     branch_id) seeds the list and stats calls, shows removable chips, and
 *     a refused combination reads as the server's sentence (U253)
 *   - typing fires ONE list request after 300ms (UIB-40)
 *   - a failed stats call shows "—" tiles, a notice and a working Retry (UIB-41)
 *   - rows are anvatrix RecordList cards with no nested-interactive controls (UIB-39)
 *   - the card carries Received and Sent at every width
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
const report = { fixtureOnly: true, viewports: [], checks: [], failures: [], accessibility: [], appFindings: [], phoneLayout: [] };
/* The DateDisplayField nested-interactive exemption (OA-U105) went stale in
   batch 18: the anvatrix Tools date filter replaced that component, so no
   known exemption remains and any serious or critical finding fails. */
const KNOWN_A11Y = [];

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
    /* Batch 18 (anvatrix): the orders are RecordList cards; facts and the
       Select / Open actions sit in each card's collapsible body. */
    const list = () => page.locator('.vnx-orders-results .ax-list');
    const card = (orderNo) => list().locator('.ax-list-card').filter({ has: page.locator('.ax-avatar-name', { hasText: new RegExp(`^${orderNo}$`) }) });
    const openCard = async (orderNo) => {
        const head = card(orderNo).locator('button.ax-list-head');
        if (await head.getAttribute('aria-expanded') !== 'true') await head.click();
        assert.equal(await head.getAttribute('aria-expanded'), 'true', `${orderNo} opens`);
    };
    const factOf = (orderNo, label) => card(orderNo).locator('.ax-list-facts > div')
        .filter({ has: page.locator('.ax-list-fact-k', { hasText: new RegExp(`^${label}$`) }) }).locator('.ax-list-fact-v');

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
        /* APP FINDING (batch 18): VendorOrdersList still builds its active-filter
           chips (activeFilters) but never renders them, so a drilled age or
           showroom filter is invisible and cannot be removed on its own. Recorded
           (the run fails at the end); the call checks below still run. */
        const chipFor = (label) => page.getByRole('button', { name: `Remove ${label} filter` });
        await page.waitForTimeout(600);
        for (const label of ['Aged 8–15 days since sent', 'TEST · Fixture Showroom']) {
            if (!(await chipFor(label).count())) report.appFindings.push(`/vendors/orders drill: no removable "${label}" filter chip is shown`);
        }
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
        if (await chipFor('Aged 8–15 days since sent').count()) {
            const beforeRemove = listCalls.length;
            await chipFor('Aged 8–15 days since sent').click();
            await page.waitForFunction(() => !new URL(location.href).searchParams.has('age_basis'));
            await page.waitForTimeout(400);
            const after = listCalls.slice(beforeRemove).map((call) => new URLSearchParams(call.url));
            assert.ok(after.length >= 1 && after.every((params) => !params.has('age_basis') && !params.has('age_min') && !params.has('age_max')),
                'no age parameter after the chip is removed');
            assert.ok(after.every((params) => params.get('branch_id') === '4'), 'the showroom filter stays');
            assert.equal(new URL(page.url()).searchParams.get('branch_id'), '4', 'the showroom stays in the address');
            report.checks.push('U253: removing the age chip drops it from calls and URL; the showroom stays');
        }
        report.checks.push('U253: ?age_basis=sent_at&age_min=8&age_max=15&branch_id=4 seeds list and stats calls');

        /* The undated column. */
        const undatedStart = listCalls.length;
        await page.goto(`${base}/vendors/orders?status=dispatched&age_basis=dispatched_at&age_undated=true`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForTimeout(800);
        if (!(await chipFor('No dispatch date recorded').count())) report.appFindings.push('/vendors/orders undated drill: no removable "No dispatch date recorded" filter chip is shown');
        const undated = listCalls.slice(undatedStart).map((call) => new URLSearchParams(call.url));
        assert.ok(undated.length >= 1 && undated.every((params) => params.get('age_undated') === 'true' && params.get('age_basis') === 'dispatched_at'),
            'the undated drill reaches the list');
        report.checks.push('U253: the undated column drill sends age_undated=true');

        /* A refused combination reads as the server's sentence, with a way out. */
        await page.goto(`${base}/vendors/orders?age_basis=sent_at&age_undated=true&age_min=3`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        const refusal = page.locator('[role="alert"]').filter({ hasText: 'An undated age filter cannot also have a minimum or maximum age.' })
            .filter({ has: page.getByRole('button', { name: 'Clear age filter' }) });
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

    /* ── UIB-39: no nested-interactive rows ── */
    await list().locator('.ax-list-card').first().waitFor();
    const structure = await page.evaluate(() => ({
        rowButtons: document.querySelectorAll('button[role="row"]').length,
        cellSpans: document.querySelectorAll('[role="cell"]').length,
        nested: document.querySelectorAll('button button, button a, a button, button input, button label').length,
        cards: document.querySelectorAll('.vnx-orders-results .ax-list-card').length,
    }));
    assert.deepEqual({ rowButtons: structure.rowButtons, cellSpans: structure.cellSpans, nested: structure.nested },
        { rowButtons: 0, cellSpans: 0, nested: 0 });
    assert.ok(structure.cards >= 1, 'the list rendered order cards');
    report.checks.push('rows are RecordList cards (a disclosure head plus a body); no button[role=row] and no nested interactive controls');
    // Retired: pre-batch-18 design (AppDataTable header cells never print a raw column key; the photo column's sr-only "Photo" header).

    /* ── UIB-42: IST, in a New York browser ── */
    await page.goto(`${base}/vendors/orders`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.getByText('ORD123-SENT').waitFor();
    /* 2026-09-14T20:00Z is 15 Sep 01:30 IST — that date and time are the
       assertion. The month abbreviation itself is the browser's ICU data
       ("Sep" or "Sept"), not something this app decides. */
    await openCard('ORD123-SENT');
    const whenText = (await factOf('ORD123-SENT', 'Received').innerText()).trim();
    assert.match(whenText, /^15 Sept? · 01:30$/, `Received rendered "${whenText}"`);
    report.istRendering = whenText;
    report.checks.push(`created 2026-09-14T20:00Z renders as "${whenText}" (IST) with TZ=America/New_York`);

    /* ── UIB-40: one list request per pause, not per keystroke ── */
    const before = listCalls.length;
    const search = page.getByRole('searchbox', { name: 'Search', exact: true });
    await search.fill('');
    await search.pressSequentially('ORD123', { delay: 30 });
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
    /* A failed count is unknown, never 0: every tile reads the missing copy. */
    const dashes = await page.locator('.ax-stat-pick .ax-stat-value').allInnerTexts();
    assert.ok(dashes.length > 0 && dashes.every((value) => value.trim() === 'No data'), `tiles showed ${dashes.join('|')} instead of No data`);
    statsMode = 'ok';
    await page.getByRole('button', { name: 'Retry' }).click();
    await page.getByRole('button', { name: /^Sent · Pending: 2\./ }).waitFor();
    report.checks.push('stats 500 → every tile "No data" plus a notice; Retry reloads the counts');

    /* ── Responsive sweep, and the mobile card's Received / Sent ── */
    const cdp = await context.newCDPSession(page);
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        /* Phones are touch screens: the anvatrix sheet sizes targets under (pointer: coarse). */
        await cdp.send('Emulation.setTouchEmulationEnabled', width < 768 ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/vendors/orders`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.getByText('ORD123-SENT').first().waitFor();
        const geometry = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth }));
        assert.ok(geometry.scrollWidth <= width + 1, `page overflow at ${width}`);
        {
            await openCard('ORD123-SENT');
            const received = (await factOf('ORD123-SENT', 'Received').innerText()).trim();
            const sent = (await factOf('ORD123-SENT', 'Sent').innerText()).trim();
            assert.match(received, /^15 Sept? · 01:30$/, `card Received at ${width}: "${received}"`);
            assert.match(sent, /^15 Sept?$/, `card Sent at ${width}: "${sent}"`);
            /* U106: the card's checkbox names its order too. */
            assert.equal(await page.getByRole('checkbox', { name: 'Select order ORD123-SENT', exact: true }).count(), 1, `card checkbox name at ${width}`);
            assert.equal(await page.getByRole('checkbox', { name: 'Select record', exact: true }).count(), 0, `no "Select record" card at ${width}`);
            if (width < 768) {
                await page.waitForTimeout(250);
                const heights = await card('ORD123-SENT').locator('button.ax-list-head, .ax-list-actions button, .ax-list-actions label.ax-check').evaluateAll((nodes) => nodes.map((node) => ({ name: node.textContent.trim().slice(0, 30), height: node.getBoundingClientRect().height })));
                assert.ok(heights.every((entry) => entry.height >= 44), `card targets under 44px at ${width}: ${JSON.stringify(heights)}`);
            }
            /* Phone layout (owner request 24-Sep-2026): the list with a card open, on this touch screen. */
            if (PHONE_WIDTHS.includes(width)) await assertPhoneLayout(page, `/vendors/orders ${width}`, { results: report.phoneLayout });
        }
        if (width === 360 || width === 1440) await checkAccessibility(page, `vendor orders list ${width}`, report.accessibility, { known: KNOWN_A11Y });
        report.viewports.push(geometry);
    }
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    report.checks.push('no horizontal overflow at 360–1920; the card keeps Received and Sent; phone card targets are at least 44px');
    report.checks.push('axe (wcag2a, wcag2aa): no serious or critical violation on the loaded list at 360 and 1440');

    /* ── RCPT-07: bulk cancel with ineligible reasons and a result summary ── */
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/vendors/orders`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.getByText('ORD123-SENT').waitFor();
    /* The completed and confirmed rows are not selectable at all: no checkbox. */
    assert.equal(await card('ORD124-CONFIRMED').locator('input[type=checkbox]').count(), 0, 'a confirmed order cannot be selected');
    assert.equal(await card('ORD126-DONE').locator('input[type=checkbox]').count(), 0, 'a completed order cannot be selected');
    /* U106: every row checkbox names its order; none reads "Select record". */
    const rowBoxes = await list().locator('.ax-list-card input[type=checkbox]')
        .evaluateAll((boxes) => boxes.map((box) => ({ name: box.getAttribute('aria-label'), disabled: box.disabled })));
    assert.equal(rowBoxes.some(({ name }) => /^Select record$/.test(name || '')), false, 'no row checkbox reads "Select record"');
    assert.deepEqual(rowBoxes.filter(({ disabled }) => !disabled).map(({ name }) => name), ['Select order ORD123-SENT', 'Select order ORD125-STALE'],
        'each cancellable row checkbox is named "Select order <order no>"');
    for (const orderNo of ['ORD123-SENT', 'ORD125-STALE']) {
        assert.equal(await page.getByRole('checkbox', { name: `Select order ${orderNo}`, exact: true }).count(), 1, `${orderNo} checkbox by accessible name`);
    }
    report.checks.push('U106: every cancellable row checkbox is named "Select order <order no>", none "Select record"');
    await page.getByRole('checkbox', { name: 'Select cancellable on this page' }).check();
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
    await list().getByText('ORD123-SENT').waitFor({ state: 'detached' });
    report.checks.push('bulk cancel previews ineligible reasons, pins expected_updated_at, and reports STATUS_CHANGED skips; the list refreshes');

    /* ── W3-03: the peek drawer acts, and both it and the list refresh ── */
    cancelledIds = [];
    await page.goto(`${base}/vendors/orders`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.getByText('ORD125-STALE').waitFor();
    await openCard('ORD125-STALE');
    await card('ORD125-STALE').locator('.ax-list-actions').getByRole('button', { name: 'Open', exact: true }).click();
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
    await list().getByText('ORD125-STALE').waitFor({ state: 'detached' });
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

        const vendorFacts = (await vendorPage.locator('.ax-list-card .ax-list-fact-k').allTextContents()).map((k) => k.trim());
        assert.ok(vendorFacts.includes('Received'), `the vendor card has its facts: ${[...new Set(vendorFacts)].join('|')}`);
        for (const internal of ['Showroom', 'Receipt', 'Placed by']) {
            assert.ok(!vendorFacts.includes(internal), `${internal} must not reach a vendor (facts: ${[...new Set(vendorFacts)].join('|')})`);
        }
        assert.equal(await vendorPage.locator('.ax-list-card input[type=checkbox]').count(), 0,
            'a vendor can never select an order for cancellation');
        const vendorCard = vendorPage.locator('.ax-list-card').filter({ has: vendorPage.locator('.ax-avatar-name', { hasText: /^ORD126-DONE$/ }) });
        await vendorCard.locator('button.ax-list-head').click();
        const vendorWhen = (await vendorCard.locator('.ax-list-facts > div').filter({ has: vendorPage.locator('.ax-list-fact-k', { hasText: /^Received$/ }) }).locator('.ax-list-fact-v').innerText()).trim();
        assert.match(vendorWhen, /^15 Sept? · 01:30$/, `vendor Received rendered "${vendorWhen}"`);
        await checkAccessibility(vendorPage, 'vendor role orders list 1440', report.accessibility, { known: KNOWN_A11Y });
        /* Phone layout (owner request 24-Sep-2026): the vendor's list with a card open at 360 / 390 / 430. */
        await sweepPhoneTouch(vendorPage, '/vendor/orders', { results: report.phoneLayout, open: async () => {
            await vendorPage.goto(`${base}/vendor/orders`, { waitUntil: 'domcontentloaded', timeout: 60000 });
            const first = vendorPage.locator('.ax-list-card').filter({ has: vendorPage.locator('.ax-avatar-name', { hasText: /^ORD126-DONE$/ }) });
            await first.locator('button.ax-list-head').click();
            await first.locator('.ax-list-facts').waitFor();
        } });
        report.checks.push('/vendor/orders as the vendor role: URL status seeds the filter, vendor tiles only, no internal facts, no selection');
        report.checks.push('both order lists pass the phone layout probe at 360, 390 and 430');
    } finally {
        await vendorContext.close();
    }

    assertKnownStillMatched(report.accessibility, KNOWN_A11Y);
    assert.deepEqual(report.failures, []);
    assert.deepEqual(report.appFindings, [], 'app findings (see report.appFindings)');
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
