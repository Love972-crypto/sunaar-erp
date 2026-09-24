/* Advance Orders queue fixture (W5-06). Every /api call is intercepted with
   synthetic data; nothing reaches a server. It proves:
     - honest counts: '—' with aria-busy while the summary loads, '—' plus
       "Counts unavailable" when it fails, a real 0 when the API says 0, and
       month options without a count when the count is unknown
     - freshness: "Updated HH:MM IST" and the source sync time; a failed
       background refresh keeps the rows and shows a status notice whose
       "Try again" recovers
     - 8 prioritised desktop columns: no horizontal scroll and every Open
       action inside the table at 1280 and 1440; Tab from the first row
       reaches its Open button; neutral image placeholder
     - the sticky filter bar sits exactly under the topbar (and beneath it)
       after scrolling 600px at 1440 and 1024
     - queue tablist: roving tabindex, ArrowRight / ArrowLeft / Home / End
     - sort is not a filter (no reset button, no mobile count)
     - Export on Pending Send sends the queue, then the attention view, and
       after a sort is chosen every export carries that sortBy (U138)
     - the month counts follow the list's source status and search: every
       /api/advance-orders/by-month request carries sourceStatus and q and
       never the month filter (U138)
     - the mobile card still renders at 360 without page overflow
     - ageing with vendors (U252): a showroom manager sees the ageing card
       (GET /api/advance-orders/fulfilment/ageing?group_by=vendor) with the
       age buckets, the owner SLAs and the counts past them, 'No data' for a
       stage the server did not send; a plain 'user' never sees the card and
       never requests the ageing
     - read-only: the realtime ticket POST is the only write allowed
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

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
const report = { fixtureOnly: true, package: 'W5-06', columns: [], sticky: [], flows: [], failures: [], unexpectedWrites: [] };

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
       makes; every other write is recorded, refused and fails the run. */
    const live = answerLiveEvents(route); if (live) return live;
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

    /* 1. Honest counts: pending, then failed. */
    state.summaryMode = 'hold';
    state.summaryGate = new Promise((resolve) => { state.releaseSummary = resolve; });
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.goto(`${base}/advance-orders`);
    const tablist = page.getByRole('tablist', { name: 'Advance order queues' });
    const tab = (label) => tablist.getByRole('tab', { name: new RegExp(`^${label}`) });
    const pendingTab = tab('Pending Send');
    await pendingTab.waitFor();
    await page.getByRole('button', { name: 'Open order 5000' }).waitFor();
    const pendingCount = pendingTab.locator('.aox-queue-count');
    const attention = page.getByRole('group', { name: 'Attention filters' });
    assert.equal(await pendingCount.textContent(), '—', 'pending summary shows a dash');
    assert.equal(await pendingCount.getAttribute('aria-busy'), 'true', 'pending summary is busy');
    assert.deepEqual(await attention.locator('.aox-attention-count').allTextContents(), ['—', '—', '—']);

    state.summaryMode = 'fail';
    state.releaseSummary();
    await attention.getByText('Counts unavailable').waitFor({ timeout: 30_000 });
    assert.deepEqual(await tablist.locator('.aox-queue-count').allTextContents(), ['—', '—', '—', '—', '—', '—'], 'a failed summary never reads 0');
    assert.equal(await pendingCount.getAttribute('title'), 'Count unavailable');
    assert.equal(await pendingCount.getAttribute('aria-busy'), null);
    assert.deepEqual(await attention.locator('.aox-attention-count').allTextContents(), ['—', '—', '—']);
    report.flows.push("Summary pending: every count reads '—' with aria-busy. Summary failed: '—' with title 'Count unavailable' and 'Counts unavailable', never 0.");

    // Month options carry a count only when the count is known.
    await page.getByRole('combobox', { name: 'Order Month' }).click();
    await page.getByRole('option', { name: 'Aug 2026 · 12', exact: true }).waitFor();
    await page.getByRole('option', { name: 'Sep 2026', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    report.flows.push("Month options: 'Aug 2026 · 12' with a known count; 'Sep 2026' without an invented 0.");

    state.summaryMode = 'ok';
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('#aox-queue-tab-needs_send .aox-queue-count')?.textContent === '15', null, { timeout: 30_000 });
    assert.equal(await tab('Sent to Vendor').locator('.aox-queue-count').textContent(), '0', 'a real zero renders 0');
    assert.equal(await attention.getByText('Counts unavailable').count(), 0);
    await page.getByText(/^Updated \d{2}:\d{2} IST$/).waitFor();
    await page.getByText(/^Source synced \d{2}:\d{2} IST$/).waitFor();
    report.flows.push("Summary loaded: Pending Send '15', Sent to Vendor '0'. 'Updated HH:MM IST' and 'Source synced HH:MM IST' render.");

    /* 2. Eight prioritised columns keep Open visible at 1280 and 1440. */
    for (const width of [1280, 1440]) {
        await page.setViewportSize({ width, height: 800 });
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.getByRole('button', { name: 'Open order 5014' }).waitFor();
        const geometry = await page.evaluate(() => {
            const wrap = document.querySelector('.aox-command-table .app-data-table__desktop');
            const box = wrap.getBoundingClientRect();
            const buttons = [...wrap.querySelectorAll('tbody button[aria-label^="Open order"]')];
            const outside = buttons.filter((button) => {
                const rect = button.getBoundingClientRect();
                return rect.left < box.left - 1 || rect.right > box.right + 1 || rect.right > window.innerWidth;
            }).map((button) => button.getAttribute('aria-label'));
            return {
                scrollWidth: wrap.scrollWidth,
                clientWidth: wrap.clientWidth,
                headers: [...wrap.querySelectorAll('thead th')].map((th) => th.textContent.trim()),
                buttons: buttons.length,
                outside,
            };
        });
        assert.ok(geometry.scrollWidth <= geometry.clientWidth + 1, `table scrolls horizontally at ${width}: ${geometry.scrollWidth} > ${geometry.clientWidth}`);
        assert.equal(geometry.buttons, 50, `50 Open actions at ${width}`);
        assert.deepEqual(geometry.outside, [], `every Open action is inside the table at ${width}`);
        assert.deepEqual(geometry.headers, ['ORDER', 'PRODUCT', 'SHOWROOM / RSO', 'VENDOR', 'STAGE', 'SLA / DELIVERY', 'NEXT ACTION', 'ACTIONS']);
        assert.ok(await noPageOverflow(page), `page overflows at ${width}`);

        // Keyboard order: from the toolbar's last action, Tab lands on the first
        // row's Open action (nothing in the row traps focus), then the next row's.
        const focusedLabel = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent?.trim() ?? null);
        await page.getByRole('button', { name: 'Refresh', exact: true }).focus();
        await page.keyboard.press('Tab');
        assert.equal(await focusedLabel(), 'Open order 5000', `Tab reaches the first row's Open at ${width}`);
        await page.keyboard.press('Tab');
        assert.equal(await focusedLabel(), 'Open order 5001', `Tab moves to the next row's Open at ${width}`);

        // Neutral image placeholder, not a gem.
        const placeholder = page.locator('.aox-command-table tbody tr').first().getByRole('img', { name: 'No reference photo' });
        assert.equal(await placeholder.locator('svg rect').count(), 1, 'image placeholder icon');
        await page.screenshot({ path: path.join(output, `advance-orders-${width}.png`), fullPage: true });
        report.columns.push({ width, ...geometry });
    }
    report.flows.push('At 1280 and 1440 the 8-column table has no horizontal scroll, all 15 Open actions sit inside it, and Tab from the first row focuses its Open action.');

    /* 3. The sticky filter bar sits under the topbar after scrolling 600px. */
    for (const width of [1440, 1024]) {
        await page.setViewportSize({ width, height: 800 });
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.getByRole('button', { name: 'Open order 5014' }).waitFor();
        await page.evaluate(() => window.scrollTo(0, 600));
        await page.waitForFunction(() => window.scrollY >= 600);
        await page.waitForTimeout(150);
        const sticky = await page.evaluate(() => {
            const bar = document.querySelector('.aox-filter-bar');
            const topbar = document.querySelector('.shell-topbar');
            const barBox = bar.getBoundingClientRect();
            return {
                scrollY: window.scrollY,
                position: getComputedStyle(bar).position,
                barTop: barBox.top,
                barBottom: barBox.bottom,
                topbarBottom: topbar.getBoundingClientRect().bottom,
                innerHeight: window.innerHeight,
                barZ: Number(getComputedStyle(bar).zIndex),
                topbarZ: Number(getComputedStyle(topbar).zIndex),
            };
        });
        assert.equal(sticky.position, 'sticky');
        assert.ok(Math.abs(sticky.barTop - sticky.topbarBottom) <= 1, `filter bar top ${sticky.barTop} equals topbar bottom ${sticky.topbarBottom} at ${width}`);
        assert.ok(sticky.barBottom <= sticky.innerHeight, `filter bar fully visible at ${width}`);
        assert.ok(sticky.barZ < sticky.topbarZ, `filter bar stacks beneath the topbar at ${width}`);
        await page.screenshot({ path: path.join(output, `advance-orders-sticky-${width}.png`) });
        report.sticky.push({ width, ...sticky });
    }
    report.flows.push('After scrolling 600px at 1440 and 1024 the filter bar top equals the topbar bottom, stays fully visible and stacks beneath the topbar.');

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
    assert.equal(await page.locator('#aox-results').getAttribute('role'), 'tabpanel');
    await page.waitForFunction(() => document.querySelector('#aox-results')?.getAttribute('aria-labelledby') === 'aox-queue-tab-awaiting_vendor');
    await until(() => state.listCalls.some((call) => call.queue === 'awaiting_vendor'), 'list requested for Sent to Vendor');
    await page.getByRole('button', { name: 'Open order 5020' }).waitFor();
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
    await page.getByRole('button', { name: 'Open order 5000' }).waitFor();
    report.flows.push('Queue tablist: ArrowRight moves selection and focus to Sent to Vendor and loads it; End, ArrowRight (wrap), ArrowLeft (wrap) and Home follow.');

    /* 5. Sort is not a filter; Export honours the queue and attention. */
    await page.getByRole('combobox', { name: 'Sort By' }).click();
    await page.getByRole('option', { name: 'Oldest order first', exact: true }).click();
    await until(() => state.listCalls.at(-1)?.sortBy === 'date_asc', 'list re-sorted');
    assert.equal(await page.getByRole('button', { name: 'Reset filters', exact: true }).count(), 0, 'a sort alone shows no reset');
    assert.equal(await page.getByRole('button', { name: /^Remove .* filter$/ }).count(), 0, 'a sort alone shows no filter chip');
    report.flows.push('Changing only the sort sends sortBy=date_asc and shows no Reset filters button or filter chip.');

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
    await page.getByRole('button', { name: 'Reset filters', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    await page.getByText('Pending Send · Delayed report downloaded').waitFor();
    assert.equal(state.exportCalls.length, 2);
    assert.deepEqual(
        { queue: state.exportCalls[1].queue, attention: state.exportCalls[1].attention, sourceStatus: state.exportCalls[1].sourceStatus, sortBy: state.exportCalls[1].sortBy },
        { queue: 'needs_send', attention: 'delayed', sourceStatus: 'all', sortBy: 'date_asc' },
    );
    await page.getByRole('button', { name: 'Reset filters', exact: true }).click();
    await until(() => !state.listCalls.at(-1)?.attention, 'attention cleared');
    assert.equal(state.listCalls.at(-1).sortBy, 'date_asc', 'Reset filters keeps the chosen sort');
    report.flows.push('Export on Pending Send sends queue=needs_send and the chosen sortBy=date_asc; with Delayed it also sends attention=delayed. Reset filters clears the attention and keeps the sort.');

    /* 5b. Month counts follow the list's source status and search (U138). */
    const lastMonths = () => state.byMonthCalls.at(-1) || {};
    assert.ok(state.byMonthCalls.length > 0, 'the month counts were requested');
    assert.ok(state.byMonthCalls.every((call) => call.sourceStatus === 'all' && call.q === undefined && call.month === undefined),
        `before any filter the month counts use the list's All source status: ${JSON.stringify(state.byMonthCalls)}`);
    await page.getByRole('group', { name: 'Source Status' }).getByRole('button', { name: 'Open', exact: true }).click();
    await until(() => lastMonths().sourceStatus === 'open', 'month counts requested for open source records');
    await until(() => state.listCalls.at(-1)?.sourceStatus === 'open', 'list filtered to open source records');
    await page.locator('.aox-filter-search input').fill('Temple');
    await until(() => lastMonths().q === 'Temple' && lastMonths().sourceStatus === 'open', 'month counts requested for the search');
    assert.equal(lastMonths().month, undefined, 'the month filter never narrows the month list');
    assert.equal(state.listCalls.at(-1).q, 'Temple', 'the list and the month counts share the search');
    const monthRequests = state.byMonthCalls.length;
    await page.getByRole('button', { name: 'Reset filters', exact: true }).click();
    await until(() => state.listCalls.at(-1)?.sourceStatus === 'all' && state.listCalls.at(-1)?.q === undefined, 'list back to every source record');
    /* The unfiltered counts are still cached (staleTime 60 s), so Reset may
       reuse them; while the search box debounces, a request can pass through
       All + the old search. None of them ever carries the month filter. */
    assert.ok(state.byMonthCalls.every((call) => call.month === undefined && ['all', 'open'].includes(call.sourceStatus)),
        `month counts always carry the list's source status and never the month: ${JSON.stringify(state.byMonthCalls.slice(monthRequests))}`);
    report.flows.push('Month counts: /by-month carries sourceStatus=open after Source Status Open and q=Temple after a search (never month); after Reset filters the unfiltered counts apply again.');

    /* 6. A failed background refresh keeps the rows and says so. */
    state.listFail = true;
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    const notice = page.getByRole('status').filter({ hasText: 'Latest refresh failed' });
    await notice.waitFor({ timeout: 45_000 });
    assert.match(await notice.textContent(), /Latest refresh failed\. Showing the last loaded queue from \d{2}:\d{2} IST\./);
    assert.equal(await page.locator('.aox-command-table tbody tr').count(), 50, 'rows stay visible');
    await page.screenshot({ path: path.join(output, 'advance-orders-refresh-failed-1440.png') });
    state.listFail = false;
    await notice.getByRole('button', { name: 'Try again' }).click();
    await notice.waitFor({ state: 'hidden', timeout: 45_000 });
    report.flows.push("A failed refetch keeps 50 rows and shows 'Latest refresh failed. Showing the last loaded queue from HH:MM IST.'; Try again clears it.");

    /* 7. The mobile card is unchanged and sort is not counted on the trigger. */
    await page.setViewportSize({ width: 360, height: 800 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator('.aox-command-table .mobile-data-card').first().waitFor();
    assert.ok(await noPageOverflow(page), 'page overflows at 360');
    assert.equal((await page.getByRole('button', { name: /^Search & filters/ }).textContent()).trim(), 'Search & filters', 'mobile trigger counts no sort');
    assert.equal(await page.getByRole('tab').count(), 6);
    await page.screenshot({ path: path.join(output, 'advance-orders-360.png'), fullPage: true });
    report.flows.push('At 360 the mobile cards render without page overflow; the Search & filters trigger shows no count for a sort.');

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
    await vendorPage.getByRole('button', { name: 'Open order 4471' }).first().click();
    const drawerHead = vendorPage.locator('.drawer-head');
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
    const ageingCard = (target) => target.getByRole('region', { name: 'Ageing With Vendors' });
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
            await rolePage.locator('.aox-command-table tbody tr, .aox-command-table .mobile-data-card').first().waitFor();
            if (role === 'user') {
                await rolePage.waitForTimeout(500);
                assert.equal(await ageingCard(rolePage).count(), 0, `a plain user never sees the ageing at ${width}`);
                continue;
            }
            const card = ageingCard(rolePage);
            await card.getByTestId('aox-ageing-sla').waitFor();
            assert.match(await card.getByTestId('aox-ageing-sla').textContent(),
                /confirm within 2 days of sending, supply within 15 days of confirmation/, `owner SLAs at ${width}`);
            assert.match(await card.locator('.sov-card__sub').textContent(), /past SLA 6/i, `past-SLA total at ${width}`);
            if (width === 1440) {
                const headers = (await card.locator('.app-data-table__desktop thead th').allTextContents()).map((text) => text.trim());
                assert.deepEqual(headers, ['STAGE', '0–7 DAYS', '8–15 DAYS', '16–30 DAYS', '31–60 DAYS', '61+ DAYS', 'NO DATE', 'TOTAL', 'PAST SLA']);
                const rowText = async (label) => (await card.locator('.app-data-table__desktop tbody tr').filter({ hasText: label }).allTextContents()).join(' ');
                assert.match(await rowText('Sent, not confirmed'), /5\s*3$/, 'sent: total 5, 3 past the 2-day SLA');
                assert.match(await rowText('Confirmed, not dispatched'), /8\s*3$/, 'confirmed: total 8, 3 past the 15-day SLA');
                assert.match(await rowText('Dispatched, not received at HO'), /No SLA$/, 'no owner SLA after dispatch');
                assert.match(await rowText('Sent, not received at showroom'), /^Sent, not received at showroom(\s*No data){7}\s*No SLA$/, 'an unknown stage reads No data, never 0');
            } else {
                await card.locator('.mobile-data-card').first().waitFor();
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
