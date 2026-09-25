/* Advance Orders queue fixture (W5-06). Every /api call is intercepted with
   synthetic data; nothing reaches a server. It proves:
     - honest counts: '(Loading)' while the summary loads, '(Not recorded)'
       plus "Counts unavailable" when it fails, a real 0 when the API says 0,
       and month options without a count when the count is unknown
     - freshness: "Updated HH:MM IST" and the source sync time; a failed
       background refresh keeps the rows and shows a status notice whose
       "Try again" recovers
     - every order card keeps its Open action with no page overflow at 1280
       and 1440; Enter opens a card, Tab reaches its Open, then the next
       order; the photo placeholder reads 'No reference photo'
     - queue tablist: roving tabindex, ArrowRight / ArrowLeft / Home / End
     - sort is not a filter (no Clear filters button, no mobile count)
     - Export on Pending Send sends the queue, then the attention view, and
       after a sort is chosen every export carries that sortBy (U138)
     - the month counts follow the list's source status and search: every
       /api/advance-orders/by-month request carries sourceStatus and q and
       never the month filter (U138)
     - the mobile card still renders at 360 without page overflow
     - the Send to vendor form (restored 25-Sep-2026, owner "sab wapas lao"):
       AO-01 'Choose photos' opens a multi-image picker whose photos reach
       the multipart brief, so an order with no server photo can be sent;
       AO-02 'Add Gold Carat' / Diamond Color / Clarity / Gold Color save a
       new value (POST /api/advance-orders/spec-options) and select it;
       AO-03 an invalid submit focuses the first invalid field, a select
       included; and the form passes the phone probe at 360 / 390 / 430
     - ageing with vendors (U252): a showroom manager sees the ageing card
       (GET /api/advance-orders/fulfilment/ageing?group_by=vendor) with the
       age buckets, the owner SLAs and the counts past them, 'No data' for a
       stage the server did not send; a plain 'user' never sees the card and
       never requests the ageing
     - read-only apart from the Send form: the realtime ticket POST, the new
       spec value and the brief are the only writes allowed
     - CLEANUP-R1-G1-FU8: at 360 the vendor's once-a-day "Advance Orders"
       reminder toast never covers a drawer header. There is still exactly ONE
       <Toaster> (MASTER_COMPONENTS #20); what changed is its placement below
       768px (main.jsx), not its stacking order
   Evidence is written through helpers/evidenceDir.mjs (SUNAAR_QA_EVIDENCE_DIR,
   legacy SUNAAR_QA_OUTPUT; default: the canonical evidence folder). */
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
const report = { fixtureOnly: true, package: 'W5-06', columns: [], sticky: [], flows: [], failures: [], unexpectedWrites: [], phoneLayout: [] };

const inventoryUser = { id: 999996, sub: 999996, account_type: 'employee', role: 'inventory', full_name: 'Advance Orders QA Fixture', branch_ids: [] };
const HOUR = 3_600_000;

const pendingRow = (index) => {
    const rejected = index % 5 === 0;
    const firstSeen = new Date(Date.now() - (index % 2 ? 30 : 3) * HOUR);
    return {
        fy_year: 2026,
        branch_code: index % 2 ? 'N18' : 'TEST',
        order_no: String(5000 + index),
        order_id: 5000 + index,
        order_date: `2026-09-${String((index % 9) + 1).padStart(2, '0')}`,
        delivery_date: '2026-10-15',
        product_name: `Handcrafted Temple Collection Necklace Set With Matching Earrings ${index}`,
        category: index % 3 === 0 ? 'diamond' : 'pjws',
        total_order_wt: '42.125',
        size: '18 inch',
        making_per: '14.500',
        rso_name: 'Priyanka Venkataraman Subramaniam',
        emp_code: String(1640 + index),
        assigned_vendor: rejected ? 'Shree Balaji Ornaments Manufacturing Private Limited' : null,
        notification_status: rejected ? 'failed' : null,
        src_vendor_name: 'Kundan Heritage Jewels Wholesale Division',
        src_vendor_tag: `KHJ-${9000 + index}`,
        stage: rejected ? 'rejected_by_vendor' : 'pending_send',
        queue: 'needs_send',
        status: 'open',
        first_seen_at: firstSeen.toISOString(),
        send_due_at: new Date(firstSeen.getTime() + 24 * HOUR).toISOString(),
        is_delayed: !rejected && index % 2 === 1,
        photo_id: null,
        reference_photo_id: null,
    };
};
const PENDING_ROWS = Array.from({ length: 50 }, (_, index) => pendingRow(index));
const SENT_ROWS = Array.from({ length: 3 }, (_, index) => ({
    ...pendingRow(index + 20), stage: 'sent_to_vendor', queue: 'awaiting_vendor', notification_status: 'sent',
    assigned_vendor: 'Sample Vendor One', is_delayed: false, sent_at: new Date(Date.now() - 5 * HOUR).toISOString(),
}));

const summaryPayload = () => ({
    open_count: 18, open_weight: '758.250', closed_count: 2, oldest_open_date: '2026-09-01',
    next_delivery_date: '2026-10-15', open_branches: 2, action_count: 7,
    source_synced_at: new Date(Date.now() - 4 * 60_000).toISOString(),
    queue_counts: { needs_send: 15, awaiting_vendor: 0, confirmed: 1, in_transit: 2, completed: 5, all: 23 },
    attention_counts: { delayed: 6, rejected: 3, vendor_rejected: 3, email_failed: 3 },
    branches: [{ branch_code: 'N18', open_count: 8, open_weight: '337.000' }, { branch_code: 'TEST', open_count: 10, open_weight: '421.250' }],
});

const state = {
    summaryMode: 'ok',
    summaryGate: null,
    releaseSummary: null,
    listFail: false,
    listCalls: [],
    exportCalls: [],
    byMonthCalls: [],
    ageingCalls: [],
    /* Send form (AO-01 / AO-02): the shared Diamond spec masters, the new
       values the form adds, and the briefs it sends. */
    specOptions: {
        goldCarat: [{ id: 1, value: '18K' }],
        diamondColor: [{ id: 2, value: 'EF' }],
        clarity: [{ id: 3, value: 'VVS1' }],
        goldColor: [{ id: 4, value: 'Yellow' }],
    },
    specCreates: [],
    specCreateFail: false,
    sendCalls: [],
};

/* Ageing of advance orders with vendors (fulfilment.service.js
   advanceOrderAgeing). 'sent_to_showroom' is left out of the totals on
   purpose: an unknown figure must read 'No data', never 0. */
const AGEING_BUCKETS = [
    { key: '0-7', min: 0, max: 7 }, { key: '8-15', min: 8, max: 15 }, { key: '16-30', min: 16, max: 30 },
    { key: '31-60', min: 31, max: 60 }, { key: '61+', min: 61, max: null }, { key: 'undated', min: null, max: null },
];
const AGEING_STAGES = [
    { key: 'sent_to_vendor', label: 'Sent, not confirmed', age_basis: 'sent_at', sla_days: 2 },
    { key: 'confirmed_by_vendor', label: 'Confirmed, not dispatched', age_basis: 'confirmed_at', sla_days: 15 },
    { key: 'dispatched', label: 'Dispatched, not received at HO', age_basis: 'dispatched_at', sla_days: null },
    { key: 'received_at_ho', label: 'At HO, not sent to showroom', age_basis: 'ho_received_at', sla_days: null },
    { key: 'sent_to_showroom', label: 'Sent, not received at showroom', age_basis: 'showroom_sent_at', sla_days: null },
    { key: 'received_at_showroom', label: 'At showroom, not delivered', age_basis: 'showroom_received_at', sla_days: null },
];
const ageingStage = (counts, overdue = 0) => {
    const buckets = Object.fromEntries(AGEING_BUCKETS.map((bucket, index) => [bucket.key, { orders: counts[index] || 0, overdue: 0 }]));
    return { buckets, total: { orders: counts.reduce((sum, value) => sum + value, 0), overdue } };
};
const ageingPayload = () => ({
    group_by: 'vendor', as_of: new Date().toISOString(), as_of_date_ist: '2026-09-19',
    sla_days: { confirm_after_send: 2, deliver_after_confirm: 15 },
    buckets: AGEING_BUCKETS, stages: AGEING_STAGES, filters: { vendor_id: null, branch_id: null },
    scope: 'Your assigned showrooms only',
    coverage: 'Advance orders already sent to a vendor and not yet delivered, rejected or cancelled.',
    groups: [],
    totals: { stages: {
        sent_to_vendor: ageingStage([4, 1, 0, 0, 0, 0], 3),
        confirmed_by_vendor: ageingStage([2, 3, 2, 0, 1, 0], 3),
        dispatched: ageingStage([1, 0, 0, 0, 0, 0]),
        received_at_ho: ageingStage([0, 0, 0, 0, 0, 1]),
        received_at_showroom: ageingStage([0, 0, 0, 0, 0, 0]),
    } },
});

/* CLEANUP-R1-G1-FU8: the vendor's own queue. One dispatchable row is enough
   to open the drawer whose header the toast must not cover. */
const vendorUser = { id: 999_970, sub: 999_970, account_type: 'vendor', role: 'vendor', full_name: 'Reminder QA Vendor', branch_ids: [] };
const VENDOR_ROWS = [{
    id: 77_001, order_id: 77_001, order_no: 4471, fy_year: '2026-27', branch_code: 'TEST',
    product: 'Gold Ring', product_name: 'Gold Ring', source_product_name: 'Gold Ring', category: 'gold-plain',
    stage: 'confirmed_by_vendor', total_order_wt: '12.500', delivery_date: '2026-09-30',
    sent_at: new Date(Date.now() - 4 * HOUR).toISOString(), confirmed_at: new Date(Date.now() - 2 * HOUR).toISOString(),
    dispatched_at: null, rejected_at: null, specifications: 'Fixture specification', photo_count: 0, reference_photo_id: null,
}];

const apiRoute = async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/api')) {
        if (url.origin !== new URL(base).origin) return route.abort();
        return route.continue();
    }
    /* The realtime ticket POST (and its stream) is the one write this page
       makes; every other write is recorded, refused and fails the run. The
       Send form (AO-01 / AO-02) adds two writes of its own, each recorded:
       a new Diamond spec value and the vendor brief with its photos. */
    const live = answerLiveEvents(route); if (live) return live;
    if (request.method() === 'POST' && url.pathname === '/api/advance-orders/spec-options') {
        const body = request.postDataJSON();
        state.specCreates.push(body);
        if (state.specCreateFail) return route.fulfill({ status: 403, json: { message: 'Only the inventory team can add specification options.' } });
        const group = { gold_carat: 'goldCarat', diamond_color: 'diamondColor', clarity: 'clarity', gold_color: 'goldColor' }[body.optionType];
        const option = { id: 900 + state.specCreates.length, value: String(body.value) };
        state.specOptions[group].push(option);
        return route.fulfill({ status: 201, json: { optionType: group, option, created: true } });
    }
    if (request.method() === 'POST' && url.pathname === '/api/advance-orders/fulfilment/send') {
        state.sendCalls.push({ contentType: request.headers()['content-type'] || '', body: request.postDataBuffer()?.toString('latin1') || '' });
        return route.fulfill({ json: { notification_status: 'sent', fulfilment: { notification_status: 'sent' } } });
    }
    if (!['GET', 'HEAD'].includes(request.method())) {
        report.unexpectedWrites.push(`${request.method()} ${url.pathname}`);
        return route.fulfill({ status: 405, json: { message: 'Synthetic fixture refuses unexpected writes' } });
    }
    const query = Object.fromEntries(url.searchParams);
    if (url.pathname.endsWith('/auth/me')) return route.fulfill({ json: { user: inventoryUser } });
    if (url.pathname === '/api/advance-orders/summary') {
        if (state.summaryMode === 'hold') await state.summaryGate;
        if (state.summaryMode === 'fail') return route.fulfill({ status: 500, json: { message: 'Failed to load summary.' } });
        return route.fulfill({ json: summaryPayload() });
    }
    if (url.pathname === '/api/advance-orders/by-month') {
        state.byMonthCalls.push(query);
        return route.fulfill({ json: [{ month: '2026-08', orders: 12, weight: '500.000' }, { month: '2026-09', orders: null, weight: null }] });
    }
    if (url.pathname === '/api/advance-orders/export') {
        state.exportCalls.push(query);
        return route.fulfill({
            status: 200,
            headers: {
                'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                'content-disposition': 'attachment; filename="advance-orders-fixture.xlsx"',
            },
            body: Buffer.from('synthetic-xlsx-fixture'),
        });
    }
    if (url.pathname === '/api/advance-orders/fulfilment/vendor/counts') {
        return route.fulfill({ json: { to_confirm: 3, to_dispatch: 0 } });
    }
    if (url.pathname === '/api/advance-orders/fulfilment/vendor/list') {
        return route.fulfill({ json: { total: VENDOR_ROWS.length, page: 1, perPage: 50, pages: 1, rows: VENDOR_ROWS } });
    }
    if (url.pathname === '/api/advance-orders/fulfilment/ageing') {
        state.ageingCalls.push({ ...query, role: state.role });
        return route.fulfill({ json: ageingPayload() });
    }
    if (url.pathname === '/api/advance-orders/fulfilment/vendors') {
        return route.fulfill({ json: [{ id: 7, vendor_name: 'Sample Vendor One', main_categories: ['diamond'] }, { id: 8, vendor_name: 'Sample Vendor Two', main_categories: ['pjws'] }] });
    }
    if (url.pathname === '/api/advance-orders/spec-options') {
        return route.fulfill({ json: state.specOptions });
    }
    if (url.pathname === '/api/advance-orders') {
        state.listCalls.push(query);
        if (state.listFail) return route.fulfill({ status: 500, json: { message: 'Failed to load advance orders.' } });
        const rows = query.queue === 'awaiting_vendor' ? SENT_ROWS : query.queue === 'needs_send' ? PENDING_ROWS : [];
        return route.fulfill({ json: { total: rows.length, page: 1, perPage: 50, pages: 1, rows } });
    }
    return route.fulfill({ json: { data: [], rows: [], resources: [], pagination: { page: 1, perPage: 50, total: 0, pages: 0 } } });
};

const until = async (predicate, message, timeout = 20_000) => {
    const started = Date.now();
    while (!predicate()) {
        if (Date.now() - started > timeout) throw new Error(`Timed out: ${message}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
};
const noPageOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
try {
    const context = await browser.newContext();
    await context.addInitScript((account) => {
        localStorage.setItem('sunaar.token', 'isolated-advance-orders-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(account));
    }, inventoryUser);
    await context.route('**/*', apiRoute);
    const page = await context.newPage();
    page.on('pageerror', (error) => report.failures.push(error.message));

    /* 1. Honest counts: pending, then failed. The anvatrix queue tabs carry
       the count in their name: '(Loading)' while pending, '(Not recorded)'
       when unknown, never a 0 that was not sent. */
    state.summaryMode = 'hold';
    state.summaryGate = new Promise((resolve) => { state.releaseSummary = resolve; });
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.goto(`${base}/advance-orders`);
    const tablist = page.getByRole('tablist', { name: 'Advance order queues' });
    const tab = (label) => tablist.getByRole('tab', { name: new RegExp(`^${label} \\(`) });
    const pendingTab = tab('Pending Send');
    const results = page.locator('#aox-results');
    const card = (orderNo, scope = results) => scope.locator('.ax-list-card')
        .filter({ has: page.locator('.ax-list-title', { hasText: new RegExp(`^#${orderNo}$`) }) });
    const openAction = (orderNo) => card(orderNo).locator('.ax-list-actions').getByRole('button', { name: 'Open', exact: true });
    await pendingTab.waitFor();
    await card(5000).waitFor();
    const attention = page.getByRole('group', { name: 'Attention filters' });
    const attentionButtons = attention.getByRole('button');
    assert.equal(await pendingTab.textContent(), 'Pending Send (Loading)', 'pending summary reads Loading, not a number');
    assert.deepEqual(await attentionButtons.allTextContents(), ['Delayed (Loading)', 'Vendor Rejected (Loading)', 'Email Failed (Loading)']);
    // Retired: pre-batch-18 design (the '—' count chip with aria-busy); the tab name itself now says 'Loading'.

    state.summaryMode = 'fail';
    state.releaseSummary();
    await attention.getByText('Counts unavailable').waitFor({ timeout: 30_000 });
    const tabNames = await tablist.getByRole('tab').allTextContents();
    assert.equal(tabNames.length, 6);
    assert.ok(tabNames.every((name) => /\(Not recorded\)$/.test(name)), `a failed summary never reads 0: ${JSON.stringify(tabNames)}`);
    assert.deepEqual(await attentionButtons.allTextContents(), ['Delayed (Not recorded)', 'Vendor Rejected (Not recorded)', 'Email Failed (Not recorded)']);
    report.flows.push("Summary pending: every count reads '(Loading)'. Summary failed: '(Not recorded)' and 'Counts unavailable', never 0.");

    // Month options carry a count only when the count is known.
    await page.getByRole('combobox', { name: 'Order month' }).click();
    await page.getByRole('option', { name: 'Aug 2026 · 12', exact: true }).waitFor();
    await page.getByRole('option', { name: 'Sep 2026', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    report.flows.push("Month options: 'Aug 2026 · 12' with a known count; 'Sep 2026' without an invented 0.");

    state.summaryMode = 'ok';
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('#aox-queue-tab-needs_send')?.textContent === 'Pending Send (15)', null, { timeout: 30_000 });
    assert.equal(await tab('Sent to Vendor').textContent(), 'Sent to Vendor (0)', 'a real zero renders 0');
    assert.equal(await attention.getByText('Counts unavailable').count(), 0);
    await results.getByText(/Updated \d{2}:\d{2} IST/).waitFor();
    await results.getByText(/Source synced \d{2}:\d{2} IST/).waitFor();
    report.flows.push("Summary loaded: Pending Send '(15)', Sent to Vendor '(0)'. 'Updated HH:MM IST' and 'Source synced HH:MM IST' render.");

    /* 2. Every order keeps its Open action at 1280 and 1440, with no page
       overflow, and the keyboard walks card -> Open -> next card.
       Retired: pre-batch-18 design (the 8-column desktop table, its header
       names and the in-table geometry of each Open button); orders are now
       anvatrix record cards. */
    for (const width of [1280, 1440]) {
        await page.setViewportSize({ width, height: 800 });
        await page.evaluate(() => window.scrollTo(0, 0));
        await card(5014).waitFor();
        const geometry = await page.evaluate(() => {
            const cards = [...document.querySelectorAll('#aox-results .ax-list-card')];
            return {
                cards: cards.length,
                openActions: cards.filter((node) => [...node.querySelectorAll('.ax-list-actions button')].some((button) => button.textContent.trim() === 'Open')).length,
                outside: cards.filter((node) => node.getBoundingClientRect().right > window.innerWidth + 1).length,
            };
        });
        assert.equal(geometry.cards, 50, `50 orders at ${width}`);
        assert.equal(geometry.openActions, 50, `every order has its Open action at ${width}`);
        assert.equal(geometry.outside, 0, `every order card fits the viewport at ${width}`);
        assert.ok(await noPageOverflow(page), `page overflows at ${width}`);

        // Keyboard order: a card opens from its head, Tab reaches its Open
        // action, and the next Tab reaches the next order (no trap).
        const head = (orderNo) => card(orderNo).locator('button.ax-list-head');
        await head(5000).focus();
        await page.keyboard.press('Enter');
        assert.equal(await head(5000).getAttribute('aria-expanded'), 'true', `Enter opens the first order at ${width}`);
        await page.keyboard.press('Tab');
        assert.equal(await openAction(5000).evaluate((node) => node === document.activeElement), true, `Tab reaches the first order's Open at ${width}`);
        await page.keyboard.press('Tab');
        assert.equal(await head(5001).evaluate((node) => node === document.activeElement), true, `Tab moves to the next order at ${width}`);
        // Not asserted (shared RecordList, reported to the lead): is a collapsed card's Open still in the Tab order?
        await page.keyboard.press('Tab');
        report.collapsedOpenFocusable = await page.evaluate(() => {
            const focused = document.activeElement;
            const collapsedCard = focused?.closest('.ax-list-card[data-open="false"]');
            return Boolean(collapsedCard && focused.closest('.ax-list-actions'));
        });

        // Neutral photo placeholder: no photo reads 'No reference photo', never an invented image.
        assert.match(await card(5000).locator('.ax-list-facts').textContent(), /PhotoNo reference photo/, 'photo placeholder text');
        await head(5000).click();
        await page.screenshot({ path: path.join(output, `advance-orders-${width}.png`), fullPage: true });
        report.columns.push({ width, ...geometry });
    }
    report.flows.push('At 1280 and 1440 all 50 orders carry their Open action with no page overflow; Enter opens a card, Tab reaches its Open, the next Tab the next order.');

    /* 3. Retired: pre-batch-18 design (the sticky .aox-filter-bar under the
       old .shell-topbar); the anvatrix Tools bar is not sticky. */

    /* 4. Queue tablist with roving tabindex and arrow keys. */
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.evaluate(() => window.scrollTo(0, 0));
    assert.equal(await tablist.getByRole('tab').count(), 6);
    assert.equal(await pendingTab.getAttribute('aria-selected'), 'true');
    assert.equal(await pendingTab.getAttribute('tabindex'), '0');
    assert.equal(await tab('Sent to Vendor').getAttribute('tabindex'), '-1');
    assert.equal(await pendingTab.getAttribute('aria-pressed'), null, 'tabs carry no aria-pressed');
    assert.equal(await pendingTab.getAttribute('aria-controls'), 'aox-results');
    await pendingTab.focus();
    const activeTabId = () => page.evaluate(() => document.activeElement?.id);
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.activeElement?.id === 'aox-queue-tab-awaiting_vendor');
    assert.equal(await tab('Sent to Vendor').getAttribute('aria-selected'), 'true', 'ArrowRight selects the next queue');
    assert.equal(await pendingTab.getAttribute('aria-selected'), 'false');
    assert.equal(await results.getAttribute('role'), 'tabpanel');
    await page.waitForFunction(() => document.querySelector('#aox-results')?.getAttribute('aria-labelledby') === 'aox-queue-tab-awaiting_vendor');
    await until(() => state.listCalls.some((call) => call.queue === 'awaiting_vendor'), 'list requested for Sent to Vendor');
    await card(5020).waitFor();
    await page.keyboard.press('End');
    await page.waitForFunction(() => document.activeElement?.id === 'aox-queue-tab-all');
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.activeElement?.id === 'aox-queue-tab-needs_send');
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction(() => document.activeElement?.id === 'aox-queue-tab-all');
    await page.keyboard.press('Home');
    await page.waitForFunction(() => document.activeElement?.id === 'aox-queue-tab-needs_send');
    assert.equal(await activeTabId(), 'aox-queue-tab-needs_send');
    assert.equal(await pendingTab.getAttribute('aria-selected'), 'true');
    await card(5000).waitFor();
    report.flows.push('Queue tablist: ArrowRight moves selection and focus to Sent to Vendor and loads it; End, ArrowRight (wrap), ArrowLeft (wrap) and Home follow.');

    /* 5. Sort is not a filter; Export honours the queue and attention. */
    const tools = page.getByRole('group', { name: 'Advance order filters' });
    const clearFilters = tools.getByRole('button', { name: 'Clear filters', exact: true });
    await page.getByRole('combobox', { name: 'Sort by' }).click();
    await page.getByRole('option', { name: 'Oldest order first', exact: true }).click();
    await until(() => state.listCalls.at(-1)?.sortBy === 'date_asc', 'list re-sorted');
    assert.equal(await page.getByRole('button', { name: 'Clear filters', exact: true }).count(), 0, 'a sort alone shows no reset');
    assert.equal(await page.getByRole('button', { name: /^Remove .* filter$/ }).count(), 0, 'a sort alone shows no filter chip');
    report.flows.push('Changing only the sort sends sortBy=date_asc and shows no Clear filters button or filter chip.');

    await page.getByRole('button', { name: 'Export', exact: true }).click();
    await page.getByText('Pending Send report downloaded').waitFor();
    assert.equal(state.exportCalls.length, 1);
    assert.equal(state.exportCalls[0].queue, 'needs_send', 'export sends the Pending Send queue');
    assert.equal(state.exportCalls[0].sourceStatus, 'all');
    assert.equal(state.exportCalls[0].attention, undefined);
    assert.equal(state.exportCalls[0].sortBy, 'date_asc', 'the export keeps the chosen sort (U138)');

    await attention.getByRole('button', { name: /^Delayed/ }).click();
    await until(() => state.listCalls.at(-1)?.attention === 'delayed', 'list filtered to Delayed');
    assert.equal(await attention.getByRole('button', { name: /^Delayed/ }).getAttribute('aria-pressed'), 'true');
    await clearFilters.waitFor();
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    await page.getByText('Pending Send · Delayed report downloaded').waitFor();
    assert.equal(state.exportCalls.length, 2);
    assert.deepEqual(
        { queue: state.exportCalls[1].queue, attention: state.exportCalls[1].attention, sourceStatus: state.exportCalls[1].sourceStatus, sortBy: state.exportCalls[1].sortBy },
        { queue: 'needs_send', attention: 'delayed', sourceStatus: 'all', sortBy: 'date_asc' },
    );
    await clearFilters.click();
    await until(() => !state.listCalls.at(-1)?.attention, 'attention cleared');
    assert.equal(state.listCalls.at(-1).sortBy, 'date_asc', 'Clear filters keeps the chosen sort');
    report.flows.push('Export on Pending Send sends queue=needs_send and the chosen sortBy=date_asc; with Delayed it also sends attention=delayed. Clear filters clears the attention and keeps the sort.');

    /* 5b. Month counts follow the list's source status and search (U138). */
    const lastMonths = () => state.byMonthCalls.at(-1) || {};
    assert.ok(state.byMonthCalls.length > 0, 'the month counts were requested');
    assert.ok(state.byMonthCalls.every((call) => call.sourceStatus === 'all' && call.q === undefined && call.month === undefined),
        `before any filter the month counts use the list's All source status: ${JSON.stringify(state.byMonthCalls)}`);
    await page.getByRole('combobox', { name: 'Source status' }).click();
    await page.getByRole('option', { name: 'Source open', exact: true }).click();
    await until(() => lastMonths().sourceStatus === 'open', 'month counts requested for open source records');
    await until(() => state.listCalls.at(-1)?.sourceStatus === 'open', 'list filtered to open source records');
    await tools.getByRole('searchbox', { name: 'Search' }).fill('Temple');
    await until(() => lastMonths().q === 'Temple' && lastMonths().sourceStatus === 'open', 'month counts requested for the search');
    assert.equal(lastMonths().month, undefined, 'the month filter never narrows the month list');
    assert.equal(state.listCalls.at(-1).q, 'Temple', 'the list and the month counts share the search');
    const monthRequests = state.byMonthCalls.length;
    await clearFilters.click();
    await until(() => state.listCalls.at(-1)?.sourceStatus === 'all' && state.listCalls.at(-1)?.q === undefined, 'list back to every source record');
    /* The unfiltered counts are still cached (staleTime 60 s), so Clear may
       reuse them; while the search box debounces, a request can pass through
       All + the old search. None of them ever carries the month filter. */
    assert.ok(state.byMonthCalls.every((call) => call.month === undefined && ['all', 'open'].includes(call.sourceStatus)),
        `month counts always carry the list's source status and never the month: ${JSON.stringify(state.byMonthCalls.slice(monthRequests))}`);
    report.flows.push('Month counts: /by-month carries sourceStatus=open after Source status Open and q=Temple after a search (never month); after Clear filters the unfiltered counts apply again.');

    /* 6. A failed background refresh keeps the rows and says so. */
    state.listFail = true;
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    const notice = page.getByRole('status').filter({ hasText: 'Latest refresh failed' });
    await notice.waitFor({ timeout: 45_000 });
    assert.match(await notice.textContent(), /Latest refresh failed\s*Showing the last loaded queue from \d{2}:\d{2} IST\./);
    assert.equal(await results.locator('.ax-list-card').count(), 50, 'rows stay visible');
    await page.screenshot({ path: path.join(output, 'advance-orders-refresh-failed-1440.png') });
    state.listFail = false;
    await notice.getByRole('button', { name: 'Try again' }).click();
    await notice.waitFor({ state: 'hidden', timeout: 45_000 });
    report.flows.push("A failed refetch keeps 50 rows and shows 'Latest refresh failed. Showing the last loaded queue from HH:MM IST.'; Try again clears it.");

    /* 7. The mobile card renders and sort is not counted on the trigger. */
    await page.setViewportSize({ width: 360, height: 800 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await results.locator('.ax-list-card').first().waitFor();
    assert.ok(await noPageOverflow(page), 'page overflows at 360');
    assert.equal(state.listCalls.at(-1).sortBy, 'date_asc', 'the chosen sort is still applied');
    assert.equal((await page.getByRole('button', { name: /^Filters/ }).textContent()).trim(), 'Filters', 'mobile trigger counts no sort');
    assert.equal(await page.getByRole('tab').count(), 6);
    await page.screenshot({ path: path.join(output, 'advance-orders-360.png'), fullPage: true });
    report.flows.push('At 360 the order cards render without page overflow; the Filters trigger shows no count for a sort.');

    /* Phone layout (owner request 24-Sep-2026): the queue with an order open,
       and that order's drawer, at 360 / 390 / 430 on a touch screen. */
    const openQueue = async () => {
        await page.goto(`${base}/advance-orders`);
        await card(5000).waitFor();
        await page.waitForFunction(() => !document.querySelector('#aox-results .ax-skel-group'));
        await card(5000).locator('button.ax-list-head').click();
        await openAction(5000).waitFor();
    };
    await sweepPhoneTouch(page, '/advance-orders', { results: report.phoneLayout, open: openQueue });
    await sweepPhoneTouch(page, 'advance order drawer', { results: report.phoneLayout, checks: DIALOG_CHECKS, open: async () => {
        await openQueue();
        await openAction(5000).click();
        await page.locator('.ax-drawer-head').waitFor();
        await page.waitForFunction(() => !document.querySelector('.ax-drawer .ax-skel-group'));
    } });
    report.flows.push('At 360, 390 and 430 the queue and an order drawer pass the phone layout probe.');

    /* 7a. The Send to vendor form (owner decision 25-Sep-2026: "sab wapas lao,
       naye design me"). AO-01: its photo picker had been an anvatrix
       TextField that passed no event, so no photo was ever added and an
       order with no server photo could not be sent at all. AO-02: "Add Gold
       Carat" (and Diamond Color, Clarity, Gold Color) saves a new value to
       the shared list and selects it. AO-03: an invalid submit focuses the
       first invalid field, a select included. Order 5000 is a Diamond order
       with no server reference photo. */
    await page.setViewportSize({ width: 1440, height: 900 });
    const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const photoFile = (name, mimeType = 'image/png') => ({ name, mimeType, buffer: mimeType.startsWith('image/') ? pngBytes : Buffer.from('%PDF-1.4 fixture') });
    const openSendForm = async () => {
        await openQueue();
        await openAction(5000).click();
        const dialog = page.getByRole('dialog', { name: /Order #5000/ });
        await dialog.locator('.ax-drawer-head').waitFor();
        await page.waitForFunction(() => !document.querySelector('.ax-drawer .ax-skel-group'));
        await dialog.getByRole('button', { name: 'Re-send to vendor', exact: true }).click();
        await dialog.locator('form.aosf').waitFor();
        return dialog;
    };
    const drawer = await openSendForm();
    const sendForm = drawer.locator('form.aosf');
    await sendForm.getByText('No server reference photo', { exact: true }).waitFor();
    await sendForm.getByText('5 additional photo slots remaining', { exact: true }).waitFor();
    /* AO-03: a first submit with nothing chosen focuses the Vendor select, and the photo rule is stated. */
    await sendForm.getByRole('button', { name: 'Re-send to vendor', exact: true }).click();
    await sendForm.getByText('Vendor is required', { exact: true }).waitFor();
    await sendForm.getByText('Add a photo because no server reference photo is available', { exact: true }).waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'combobox' && document.activeElement?.getAttribute('aria-label') === 'Vendor');
    await sendForm.getByRole('combobox', { name: 'Vendor' }).click();
    await page.getByRole('option', { name: 'Sample Vendor One', exact: true }).click();

    /* AO-02: each Diamond spec has its own Add. */
    for (const label of ['Gold Carat', 'Diamond Color', 'Clarity', 'Gold Color']) {
        await sendForm.getByRole('button', { name: `Add ${label}`, exact: true }).waitFor();
    }
    // A new value: trimmed like the server saves it, Enter adds it (never submits the brief), and it is selected.
    await sendForm.getByRole('button', { name: 'Add Gold Carat', exact: true }).click();
    const newCarat = sendForm.getByRole('textbox', { name: 'New Gold Carat', exact: true });
    await newCarat.waitFor();
    assert.equal(await newCarat.evaluate((node) => node === document.activeElement), true, 'the new-value field takes focus');
    await newCarat.fill('  22K   Rose ');
    await newCarat.press('Enter');
    await until(() => state.specCreates.length === 1, 'the new gold carat was saved');
    assert.deepEqual(state.specCreates[0], { optionType: 'gold_carat', value: '22K Rose' });
    await page.waitForFunction(() => [...document.querySelectorAll('form.aosf [role="combobox"]')]
        .some((node) => node.getAttribute('aria-label') === 'Gold Carat' && node.textContent.trim() === '22K Rose'));
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Gold Carat', null, { timeout: 5000 });
    assert.equal(await newCarat.count(), 0, 'the add row closes once the value is chosen');
    assert.equal(state.sendCalls.length, 0, 'Enter in the add field never sends the brief');
    await sendForm.getByRole('combobox', { name: 'Gold Carat' }).click();
    await page.getByRole('option', { name: '22K Rose', exact: true }).waitFor();
    await page.getByRole('option', { name: '18K', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    // A value the list already holds (any case) is selected with no request.
    await sendForm.getByRole('button', { name: 'Add Diamond Color', exact: true }).click();
    await sendForm.getByRole('textbox', { name: 'New Diamond Color', exact: true }).fill('ef');
    await sendForm.getByRole('button', { name: 'Add Diamond Color', exact: true }).click();
    await page.waitForFunction(() => [...document.querySelectorAll('form.aosf [role="combobox"]')]
        .some((node) => node.getAttribute('aria-label') === 'Diamond Color' && node.textContent.trim() === 'EF'));
    assert.equal(state.specCreates.length, 1, 'an existing value is picked, not saved again');
    // Empty and refused values say why; Escape closes the add row and leaves the drawer open.
    await sendForm.getByRole('button', { name: 'Add Clarity', exact: true }).click();
    const newClarity = sendForm.getByRole('textbox', { name: 'New Clarity', exact: true });
    await newClarity.waitFor();
    await sendForm.getByRole('button', { name: 'Add Clarity', exact: true }).click();
    await sendForm.getByText('Enter a clarity to add', { exact: true }).waitFor();
    state.specCreateFail = true;
    await newClarity.fill('SI2');
    await newClarity.press('Enter');
    await sendForm.getByText('Only the inventory team can add specification options.', { exact: true }).waitFor();
    assert.equal(await newClarity.inputValue(), 'SI2', 'a refused value stays in the field to correct');
    state.specCreateFail = false;
    await newClarity.press('Escape');
    await sendForm.getByRole('button', { name: 'Add Clarity', exact: true }).waitFor();
    assert.equal(await newClarity.count(), 0);
    assert.equal(await drawer.isVisible(), true, 'Escape in the add row never closes the drawer');
    await page.waitForFunction(() => document.activeElement?.textContent?.trim() === 'Add Clarity');
    await sendForm.getByRole('combobox', { name: 'Clarity' }).click();
    await page.getByRole('option', { name: 'VVS1', exact: true }).click();
    await sendForm.getByRole('combobox', { name: 'Gold Color' }).click();
    await page.getByRole('option', { name: 'Yellow', exact: true }).click();
    await sendForm.getByRole('spinbutton', { name: 'Diamond Carat Minimum' }).fill('0.5');
    await sendForm.getByRole('spinbutton', { name: 'Diamond Carat Maximum' }).fill('1.25');
    await sendForm.getByRole('textbox', { name: 'Remark' }).fill('Match the reference setting');
    await page.screenshot({ path: path.join(output, 'advance-orders-send-form-specs-1440.png'), fullPage: false });
    report.flows.push("AO-02: 'Add Gold Carat' saves '22K Rose' (trimmed) to the shared list and selects it, Enter never sends the brief; 'ef' picks the saved EF with no request; an empty value and a refused one say why, and Escape closes only the add row.");

    /* AO-01: only the photo is missing now; the submit focuses the picker. */
    await sendForm.getByRole('button', { name: 'Re-send to vendor', exact: true }).click();
    await sendForm.getByText('Add a photo because no server reference photo is available', { exact: true }).waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent?.trim() === 'Choose photos');
    assert.equal(state.sendCalls.length, 0, 'no brief without a photo');
    const choosePhotos = async (label, files) => {
        const chooserEvent = page.waitForEvent('filechooser');
        await sendForm.getByRole('button', { name: label, exact: true }).click();
        const chooser = await chooserEvent;
        assert.equal(chooser.isMultiple(), true, 'the picker takes several photos at once');
        await chooser.setFiles(files);
    };
    await choosePhotos('Choose photos', [photoFile('front.png'), photoFile('side.png'), photoFile('notes.pdf', 'application/pdf')]);
    const toUpload = sendForm.getByRole('list', { name: 'Photos to upload' });
    await toUpload.waitFor();
    assert.deepEqual((await toUpload.locator('li > span').allTextContents()).map((text) => text.trim()), ['front.png', 'side.png'], 'the two images are kept');
    await sendForm.getByText('Only image files can be added', { exact: true }).waitFor();
    assert.equal(await sendForm.getByText('Add a photo because no server reference photo is available', { exact: true }).count(), 0, 'a picked photo clears the photo rule');
    assert.equal(await sendForm.locator('input[type="file"]').getAttribute('accept'), 'image/*');
    await sendForm.getByRole('button', { name: 'Remove side.png', exact: true }).click();
    await sendForm.getByText('4 additional photo slots remaining', { exact: true }).waitFor();
    await choosePhotos('Add more photos', [photoFile('side.png')]);
    await sendForm.getByText('3 additional photo slots remaining', { exact: true }).waitFor();
    assert.equal(await toUpload.locator('li').count(), 2);
    await page.screenshot({ path: path.join(output, 'advance-orders-send-form-photos-1440.png'), fullPage: false });
    await sendForm.getByRole('button', { name: 'Re-send to vendor', exact: true }).click();
    await until(() => state.sendCalls.length === 1, 'the brief was sent');
    const sent = state.sendCalls[0];
    assert.match(sent.contentType, /^multipart\/form-data/);
    for (const [field, value] of [['vendorId', '7'], ['category', 'diamond'], ['goldCarat', '22K Rose'], ['diamondColor', 'EF'], ['clarity', 'VVS1'], ['goldColor', 'Yellow'], ['remark', 'Match the reference setting']]) {
        assert.ok(sent.body.includes(`name="${field}"\r\n\r\n${value}\r\n`), `the brief carries ${field}=${value}`);
    }
    assert.equal((sent.body.match(/name="photos"; filename="/g) || []).length, 2, 'both photos are uploaded');
    assert.ok(sent.body.includes('filename="front.png"') && sent.body.includes('filename="side.png"'));
    assert.ok(!sent.body.includes('notes.pdf'), 'the refused file is never uploaded');
    await page.getByText('Order sent to vendor').first().waitFor();
    await sendForm.waitFor({ state: 'detached' });
    report.flows.push("AO-01: an order with no server photo: 'Choose photos' opens a multi-image picker, a PDF is refused, Remove and 'Add more photos' work, and the brief goes out as multipart with both photos and the chosen specs.");

    /* The form at 360 / 390 / 430 on a touch screen, with an add row open and a photo picked. */
    await sweepPhoneTouch(page, 'advance order send form', { results: report.phoneLayout, checks: DIALOG_CHECKS, open: async () => {
        const phoneDrawer = await openSendForm();
        const form = phoneDrawer.locator('form.aosf');
        await form.getByRole('button', { name: 'Add Gold Carat', exact: true }).click();
        await form.getByRole('textbox', { name: 'New Gold Carat', exact: true }).waitFor();
        await form.locator('input[type="file"]').setInputFiles([photoFile('front.png')]);
        await form.getByRole('list', { name: 'Photos to upload' }).waitFor();
    } });
    report.flows.push('At 360, 390 and 430 the Send form, with an add row open and a photo picked, passes the phone layout probe.');

    /* 7b. CLEANUP-R1-G1-FU8: the vendor reminder toast never covers a drawer
       header at 360. The reminder is once a day per browser, so the run clears
       its localStorage key first; the toast is still the same single <Toaster>
       above the scrim — only its placement moved below 768px. */
    const vendorContext = await browser.newContext();
    await vendorContext.addInitScript((account) => {
        localStorage.setItem('sunaar.token', 'isolated-advance-orders-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(account));
        localStorage.removeItem('sunaar.vendor.advReminder');
    }, vendorUser);
    await vendorContext.route('**/*', async (route) => {
        if (new URL(route.request().url()).pathname.endsWith('/auth/me')) return route.fulfill({ json: { user: vendorUser } });
        return apiRoute(route);
    });
    const vendorPage = await vendorContext.newPage();
    vendorPage.on('pageerror', (error) => report.failures.push(`vendor: ${error.message}`));
    await vendorPage.setViewportSize({ width: 360, height: 800 });
    await vendorPage.goto(`${base}/vendor/advance-orders`);
    const reminder = vendorPage.locator('.aox-reminder');
    await reminder.waitFor();
    assert.match((await reminder.innerText()).replace(/\s+/g, ' '), /Advance Orders 3 new orders to confirm/,
        'the once-a-day reminder fires for a vendor with orders to confirm');
    assert.equal(await vendorPage.locator('.aox-reminder').count(), 1, 'one reminder, from one Toaster');
    const vendorCard = vendorPage.locator('.ax-list-card')
        .filter({ has: vendorPage.locator('.ax-list-title', { hasText: /^#4471$/ }) });
    await vendorCard.locator('button.ax-list-head').click();
    await vendorCard.getByRole('button', { name: 'Review order', exact: true }).click();
    const drawerHead = vendorPage.locator('.ax-drawer-head');
    await drawerHead.waitFor();
    const [toastBox, headBox] = await Promise.all([reminder.boundingBox(), drawerHead.boundingBox()]);
    report.toastVsDrawerHeader = { toast: toastBox, header: headBox };
    assert.ok(toastBox && headBox, 'both the toast and the drawer header are on screen');
    assert.ok(await reminder.isVisible(), 'the toast is still visible with the drawer open');
    const overlaps = toastBox.x < headBox.x + headBox.width && headBox.x < toastBox.x + toastBox.width
        && toastBox.y < headBox.y + headBox.height && headBox.y < toastBox.y + toastBox.height;
    assert.equal(overlaps, false,
        `the toast must not cover the drawer header at 360 (toast ${JSON.stringify(toastBox)}, header ${JSON.stringify(headBox)})`);
    await vendorPage.screenshot({ path: path.join(output, 'advance-orders-vendor-reminder-360.png'), fullPage: false });
    await vendorContext.close();
    report.flows.push('CLEANUP-R1-G1-FU8: at 360 the vendor reminder toast stays visible and clear of the dispatch drawer header; still one Toaster.');

    /* 8. Ageing with vendors (U252): managers and head office see it; 'user' never does. */
    const ageingCard = (target) => target.locator('#aox-ageing');
    const factsOf = (target) => target.evaluate((node) => [...node.querySelectorAll('.ax-list-facts > div')]
        .map((fact) => [fact.querySelector('.ax-list-fact-k').textContent.trim(), fact.querySelector('.ax-list-fact-v').textContent.trim()]));
    assert.ok(state.ageingCalls.length > 0 && state.ageingCalls.every((call) => call.group_by === 'vendor'),
        `inventory requests the vendor-grouped ageing: ${JSON.stringify(state.ageingCalls)}`);
    for (const role of ['branch_manager', 'user']) {
        const account = { ...inventoryUser, id: 999980, sub: 999980, role, full_name: `Ageing ${role} fixture`, branch_ids: [4] };
        const roleContext = await browser.newContext();
        await roleContext.addInitScript((user) => {
            localStorage.setItem('sunaar.token', 'isolated-advance-orders-fixture');
            localStorage.setItem('sunaar.user', JSON.stringify(user));
        }, account);
        await roleContext.route('**/*', async (route) => {
            if (new URL(route.request().url()).pathname.endsWith('/auth/me')) return route.fulfill({ json: { user: account } });
            return apiRoute(route);
        });
        const rolePage = await roleContext.newPage();
        rolePage.on('pageerror', (error) => report.failures.push(`${role}: ${error.message}`));
        state.role = role;
        const before = state.ageingCalls.length;
        for (const width of [1440, 360]) {
            await rolePage.setViewportSize({ width, height: 900 });
            await rolePage.goto(`${base}/advance-orders`);
            await rolePage.getByRole('tablist', { name: 'Advance order queues' }).waitFor();
            await rolePage.locator('#aox-results .ax-list-card').first().waitFor();
            if (role === 'user') {
                await rolePage.waitForTimeout(500);
                assert.equal(await ageingCard(rolePage).count(), 0, `a plain user never sees the ageing at ${width}`);
                assert.equal(await rolePage.getByRole('heading', { name: 'Ageing With Vendors' }).count(), 0);
                continue;
            }
            const cardRoot = ageingCard(rolePage);
            await cardRoot.getByRole('heading', { name: 'Ageing With Vendors' }).waitFor();
            await cardRoot.getByTestId('aox-ageing-sla').waitFor();
            assert.match(await cardRoot.getByTestId('aox-ageing-sla').textContent(),
                /confirm within 2 days of sending, supply within 15 days of confirmation/, `owner SLAs at ${width}`);
            await cardRoot.getByText(/past SLA 6/i).waitFor();
            const stage = (label) => cardRoot.locator('.ax-list-card').filter({ has: rolePage.locator('.ax-list-title', { hasText: new RegExp(`^${label}$`) }) });
            if (width === 1440) {
                const sent = await factsOf(stage('Sent, not confirmed'));
                // Retired: pre-batch-18 design (upper-case table headers); the same buckets are now each card's facts.
                assert.deepEqual(sent.map(([key]) => key), ['0–7 days', '8–15 days', '16–30 days', '31–60 days', '61+ days', 'No date', 'Total', 'Past SLA']);
                assert.deepEqual(sent.slice(-2), [['Total', '5'], ['Past SLA', '3']], 'sent: total 5, 3 past the 2-day SLA');
                assert.deepEqual((await factsOf(stage('Confirmed, not dispatched'))).slice(-2), [['Total', '8'], ['Past SLA', '3']], 'confirmed: total 8, 3 past the 15-day SLA');
                assert.deepEqual((await factsOf(stage('Dispatched, not received at HO'))).at(-1), ['Past SLA', 'No SLA'], 'no owner SLA after dispatch');
                const unknown = await factsOf(stage('Sent, not received at showroom'));
                assert.deepEqual(unknown.map(([, value]) => value), [...Array(7).fill('No data'), 'No SLA'], 'an unknown stage reads No data, never 0');
            } else {
                await cardRoot.locator('.ax-list-card').first().waitFor();
                assert.ok(await noPageOverflow(rolePage), 'ageing card overflows at 360');
            }
            await rolePage.screenshot({ path: path.join(output, `advance-orders-ageing-${width}.png`), fullPage: true });
        }
        if (role === 'user') assert.equal(state.ageingCalls.length, before, 'a plain user never requests the ageing');
        else assert.ok(state.ageingCalls.slice(before).every((call) => call.group_by === 'vendor' && call.role === role), 'the manager requests the vendor-grouped ageing');
        await roleContext.close();
    }
    report.flows.push("Ageing with vendors: a branch manager sees the stage × age-bucket counts, the owner SLAs (confirm 2 days, supply 15 days) and 6 past SLA, 'No data' for a stage the server did not send; a plain user sees no card and makes no ageing request.");

    assert.deepEqual(report.failures, []);
    assert.deepEqual(report.unexpectedWrites, [], 'only the realtime ticket may write');
} finally {
    await browser.close();
    await fs.writeFile(path.join(output, 'advance-orders-browser.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report, null, 2));
