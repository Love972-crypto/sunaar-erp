/* W6-04 browser fixture — vendor order detail, the peek drawer, the vendor
 * dashboard and vendor advance orders.
 *
 * What it proves:
 *   1. Vendor Reject uses the shared reason dialog: the field has an
 *      accessible name and Confirm stays disabled until 3 characters.
 *   2. A failed timeline read with a 200 order renders an error plus Retry,
 *      never "No events yet." (failed ≠ empty).
 *   3. Optional-remark actions (Mark completed) confirm on an empty field and
 *      say what completion does NOT do: receive stock.
 *   4. The item photo and the per-item PDF are real, named, keyboard-reachable
 *      controls, ≥44px on mobile.
 *   5. Dates are IST even when the browser runs in another timezone.
 *   6. Back lands on the orders list when the page was opened directly.
 *   7. The dashboard keeps failed reads as "—" / "Reasons unavailable" / a
 *      section error with Retry — never 0 and never a silent empty feed.
 *   8. Advance-order weights keep 3 decimals, the search (q) and the month
 *      sent (month) run on the server over the whole register and reach both
 *      the list and the export (U252), and paging keeps the previous rows on
 *      screen.
 *   9. (merged from the W1-02 coverage gap) Action buttons on the detail page
 *      and the peek drawer equal the server's allowed_actions exactly, for
 *      every role × status, including decoys that contradict every local
 *      rule the screens used to hold.
 *  11. Approve over norm (OQ-10b, U199): a 409 APPROVAL_OVER_NORM with
 *      details.reason_required reopens the approve dialog with a required,
 *      audited note (visible to the vendor) and retries once with it; without
 *      the flag the message is shown and nothing reopens. Item warnings name
 *      pieces held by other open orders and "stock not recorded", never
 *      "only null left". Photos are signed links (OQ-17, U244): the fixture
 *      answers only the signed staff and vendor routes, never /api/photos.
 *  10. Mark dispatched (owner decision, seventh batch; U019 / U152): a vendor
 *      and an inventory user each record a dispatch at 360 and 1440. An empty
 *      reference is blocked in the form, a time before the confirmation is
 *      refused before any request, each submit is exactly one POST to its own
 *      endpoint (/api/vendor/... for the vendor, /api/vendors/... for staff)
 *      carrying dispatch_reference, the IST time converts to the right
 *      instant, a server 422 shows against its field, and the refreshed order
 *      shows Dispatched with the reference and no dispatch button.
 *
 * Accessibility (OA-U105): axe-core (wcag2a + wcag2aa, helpers/axe.mjs) runs
 * on the order detail at 360 and 1440, on the open Mark dispatched drawer for
 * the vendor and for inventory at 1440, and on vendor advance orders at 360
 * and 1440; any serious or critical violation fails the run.
 *
 * Every write other than the action POSTs under test and the realtime
 * handshake (POST /api/events/ticket, via helpers/liveEvents.mjs) fails the
 * run.
 *
 * Every /api call is intercepted with synthetic data. The only backend file
 * loaded is vendorOrder.rules.js, which has no imports at all (no database,
 * no .env) — so the fixture and the real transition matrix cannot drift.
 *
 * Run from the repository root:
 *   SUNAAR_QA_NODE_MODULES=<folder containing playwright>
 *   SUNAAR_QA_BASE=http://127.0.0.1:<vite port>   (Vite proxying /api to a dead port)
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { checkAccessibility } from './helpers/axe.mjs';
import { assertPhoneLayout, PHONE_WIDTHS } from './helpers/mobile-probe.mjs';
import { DIALOG_CHECKS, settleAnimations, sweepPhoneTouch } from './helpers/phone-touch.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(
    process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules',
    'playwright',
));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const rules = await import(pathToFileURL(path.join(ROOT, 'backend/src/services/vendorOrder.rules.js')).href);
/* SUNAAR_QA_EVIDENCE_DIR through helpers/evidenceDir.mjs (a scratch folder on
   check runs); unset, the canonical evidence folder under the working
   directory, which is the repository root (see Run above). */
const output = evidenceDir();
clearStaleFailure(output, 'w6-04-failure.png');

const report = { fixtureOnly: true, checks: [], flows: [], scenarios: [], viewports: [], skipped: [], failures: [], accessibility: [], appFindings: [], phoneLayout: [] };
const check = (label) => { if (!report.checks.includes(label)) report.checks.push(label); };

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const VIEWPORTS = [360, 390, 430, 768, 1024, 1280, 1440, 1920];

const showroom = { id: 501, sub: 501, account_type: 'employee', role: 'branch_manager', full_name: 'Showroom QA', branch_ids: [4] };
const approver = { id: 502, sub: 502, account_type: 'employee', role: 'inventory', full_name: 'Inventory QA', branch_ids: [4] };
const admin    = { id: 503, sub: 503, account_type: 'admin', role: 'super_admin', full_name: 'Admin QA', branch_ids: [4] };
const vendorUser = { id: 2, sub: 2, account_type: 'vendor', role: 'vendor', full_name: 'Vendor QA', vendor_id: 2 };

const SENT = ['sent_to_vendor', 'confirmed_by_vendor', 'dispatched', 'completed', 'rejected_by_vendor'];

const ITEMS = [
    {
        id: 21, product_id: 3, quantity: 2, snapshot_name: 'Gold Ring',
        snapshot_master_category: 'gold-plain', snapshot_vendor_tag_id: 'PRODUCT-A',
        snapshot_net_weight: 5, snapshot_gross_weight: 5.2,
        // OQ-17 (U244): catalog photos are signed staff / vendor links, never /api/photos.
        primary_photo_url: '/api/vendors/products/photos/1?exp=4102444800&sig=OrderDetailFixtureSignedPhotoLinkSignature01',
    },
    {
        id: 22, product_id: 4, quantity: 1, snapshot_name: 'Plain Chain',
        snapshot_master_category: 'gold-plain', snapshot_vendor_tag_id: 'PRODUCT-B',
        snapshot_net_weight: 9, snapshot_gross_weight: 9.4, primary_photo_url: null,
    },
];

const CONFIRMED = ['confirmed_by_vendor', 'dispatched', 'completed'];
/* U136: the peek drawer's status tones mirror VendorOrderDetail.jsx. */
const DRAWER_TONE = {
    draft_cart: 'neutral', pending_approval: 'waiting', rejected_by_approver: 'danger', sent_to_vendor: 'warning',
    confirmed_by_vendor: 'info', dispatched: 'transit', rejected_by_vendor: 'danger', cancelled_by_manager: 'neutral', completed: 'success',
};
/* 09:30 UTC is 15:00 IST on 12-Sep. */
const CONFIRMED_AT = '2026-09-12T09:30:00Z';
/* The tone → label colour map both screens share (batch 18). */
const TONE_COLOR = { danger: 'var(--danger)', success: 'var(--success)', warning: 'var(--warning)', info: 'var(--info)', waiting: 'var(--warning)' };

const orderFor = (user, status, allowedOverride, extra = {}) => {
    const order = {
        id: 99, order_no: 'QA-ORDER-99', branch_id: 4, branch_code: 'TEST', branch_name: 'Fixture Showroom',
        vendor_id: 2, vendor_name: 'Fixture Vendor', status, status_display: rules.STATUS_DISPLAY[status],
        order_type: 'catalog', created_at: '2026-09-12T06:00:00Z',
        submitted_at: status === 'draft_cart' ? null : '2026-09-12T07:00:00Z',
        sent_at: SENT.includes(status) ? '2026-09-12T08:00:00Z' : null,
        confirmed_at: CONFIRMED.includes(status) ? CONFIRMED_AT : null,
        created_by_name: user.role === 'vendor' ? undefined : 'Showroom QA',
        items: ITEMS,
        summary: { totals: null, categories: [] },
    };
    /* The receipt picture is staff-only, exactly as the service projects it. */
    if (user.role !== 'vendor') {
        order.committed_pcs = 20;
        order.cancelled_pcs = 0;
        order.reflected_pcs = 0;
        order.outstanding_pcs = 20;
        order.receipt_state = 'awaiting_receipt';
    }
    Object.assign(order, extra);
    order.allowed_actions = allowedOverride ?? rules.allowedActions(order, user);
    return order;
};

const TIMELINE = [
    { id: 1, to_status_display: 'Sent to Vendor', created_at: '2026-09-12T08:00:00Z', actor_name: 'Inventory QA', remarks: 'Please make in 22kt.' },
    { id: 2, to_status_display: 'Confirmed', created_at: '2026-09-12T09:30:00Z', actor_name: 'Vendor QA', remarks: null },
];

const listRow = (order) => ({
    id: order.id, order_no: order.order_no, vendor_id: order.vendor_id, vendor_name: order.vendor_name,
    order_type: order.order_type, branch_id: order.branch_id, branch_code: order.branch_code, branch_name: order.branch_name,
    status: order.status, status_display: order.status_display, created_at: order.created_at, sent_at: order.sent_at,
    created_by_name: order.created_by_name, item_count: ITEMS.length, cover_photo_url: null,
});

const productRow = (id, name, status, reason, iso) => ({
    id, name, vendor_tag_id: `TAG-${id}`, status, review_reason: reason,
    created_at: iso, updated_at: iso,
});

const advanceRow = (n, extra = {}) => ({
    id: n, fy_year: 2026, branch_code: 'TEST', order_id: 1000 + n, order_no: `AO-${1000 + n}`,
    product: n === 1 ? 'Antique Necklace' : 'Gold Bangle', category: n === 1 ? 'pjws' : 'gold_plain',
    stage: 'sent_to_vendor', sent_at: '2026-09-12T08:00:00Z', delivery_date: '2026-09-30',
    photo_count: 2, reference_photo_id: null,
    specifications: n === 1
        ? { grossWeightMin: 12.345, grossWeightMax: 15.5 }
        : { netWeightMin: 8.25, netWeightMax: 9 },
    ...extra,
});

const freshServer = () => ({
    order: orderFor(vendorUser, 'sent_to_vendor'),
    timeline: TIMELINE,
    timelineStatus: 200,
    statsStatus: 200,
    countsStatus: 200,
    rejectedStatus: 200,
    activityStatus: 200,
    orderStats: { counts: { sent_to_vendor: 3, confirmed_by_vendor: 2, completed: 7 }, total: 12 },
    productCounts: { total: 40, draft: 4, submitted: 0, approved: 30, rejected: 6, ordered: 0 },
    rejectedRows: [
        productRow(11, 'Rejected Ring', 'rejected', 'Photo is blurred', '2026-09-15T05:00:00Z'),
        productRow(12, 'Rejected Chain', 'rejected', 'Photo is blurred', '2026-09-15T05:00:00Z'),
    ],
    activityRows: Array.from({ length: 12 }, (_, i) => productRow(100 + i, `Recent Product ${i + 1}`, 'approved', null, new Date().toISOString())),
    advancePages: { 1: [advanceRow(1), advanceRow(2)], 2: [advanceRow(3, { order_no: 'AO-1003', product: 'Second Page Ring' })] },
    advanceTotal: 3,
    advanceDelayMs: 0,
    advanceListCalls: [],
    advanceExportCalls: [],
    posts: [],
    requests: [],
    onPost: null,
});

const waitForServer = async () => {
    const deadline = Date.now() + 120_000;
    for (;;) {
        try { const response = await fetch(base); if (response.ok) return; } catch { /* not up yet */ }
        if (Date.now() > deadline) throw new Error(`Vite did not answer at ${base}`);
        await new Promise((resolve) => setTimeout(resolve, 1000));
    }
};
await waitForServer();
await assertFixtureServer(base);

const browser = await chromium.launch({ headless: true, channel: 'chrome' });

const openAs = async (user, server, contextOptions = {}) => {
    const context = await browser.newContext(contextOptions);
    await context.addInitScript((u) => {
        localStorage.setItem('sunaar.token', 'isolated-w6-04-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(u));
    }, user);
    await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/api')) {
            return url.origin === new URL(base).origin ? route.continue() : route.abort();
        }
        const live = answerLiveEvents(route); if (live) return live;
        const p = url.pathname;
        const method = request.method();
        server.requests.push(`${method} ${p}`);

        if (p === '/api/auth/me') return route.fulfill({ json: { user } });
        if (/^\/api\/vendors?\/products\/photos\/\d+$/.test(p)) return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
        if (/^\/api\/photos\//.test(p)) {
            report.failures.push(`${user.role}: requested an unsigned public photo URL ${p}`);
            return route.fulfill({ status: 404, body: '' });
        }

        const action = /^\/api\/vendors?\/orders\/99\/(send|approve|cancel|complete|confirm|reject|reject-approval|dispatch)$/.exec(p);
        if (action && method === 'POST') {
            server.posts.push({ path: p, action: action[1], body: request.postDataJSON() });
            if (server.onPost) return server.onPost(route, p);
            return route.fulfill({ json: { data: { ok: true } } });
        }
        if (/^\/api\/vendors?\/orders\/99$/.test(p)) {
            return route.fulfill({ json: { data: server.order } });
        }
        if (/^\/api\/vendors?\/orders\/99\/timeline$/.test(p)) {
            return server.timelineStatus === 500
                ? route.fulfill({ status: 500, json: { message: 'Timeline is temporarily unavailable.' } })
                : route.fulfill({ json: { data: server.timeline } });
        }
        if (p === '/api/vendors/orders/99/receipts') {
            return route.fulfill({ json: { data: [], commitments: [], receiving_branches: [], scope_options: [] } });
        }
        if (/^\/api\/vendors?\/orders\/stats$/.test(p)) {
            return server.statsStatus === 500
                ? route.fulfill({ status: 500, json: { message: 'Order stats are temporarily unavailable.' } })
                : route.fulfill({ json: server.orderStats });
        }
        if (/^\/api\/vendors?\/orders$/.test(p)) {
            return route.fulfill({ json: { data: [listRow(server.order)], pagination: { page: 1, perPage: 15, total: 1, pages: 1 } } });
        }

        if (p === '/api/vendor/products') {
            const status = url.searchParams.get('status');
            const perPage = url.searchParams.get('perPage');
            if (status === 'rejected') {
                return server.rejectedStatus === 500
                    ? route.fulfill({ status: 500, json: { message: 'Rejected products could not be read.' } })
                    : route.fulfill({ json: { data: server.rejectedRows, pagination: { page: 1, perPage: 8, total: server.rejectedRows.length, pages: 1 } } });
            }
            if (perPage === '1') {
                return server.countsStatus === 500
                    ? route.fulfill({ status: 500, json: { message: 'Catalog counts could not be read.' } })
                    : route.fulfill({ json: { data: [], counts: server.productCounts, pagination: { page: 1, perPage: 1, total: server.productCounts.total, pages: 1 } } });
            }
            return server.activityStatus === 500
                ? route.fulfill({ status: 500, json: { message: 'Recent activity could not be read.' } })
                : route.fulfill({ json: { data: server.activityRows, pagination: { page: 1, perPage: 12, total: server.activityRows.length, pages: 1 } } });
        }

        if (p === '/api/advance-orders/fulfilment/vendor/counts') {
            return route.fulfill({ json: { to_confirm: 2, to_dispatch: 0 } });
        }
        /* U252: q (order number, product or showroom) and month (YYYY-MM, IST
           month sent) search the vendor's whole register on the server. */
        const registerFilters = () => ({
            status: url.searchParams.get('status'), q: url.searchParams.get('q'), month: url.searchParams.get('month'),
        });
        if (p === '/api/advance-orders/fulfilment/vendor/export.xlsx') {
            server.advanceExportCalls.push(registerFilters());
            return route.fulfill({
                status: 200,
                headers: {
                    'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                    'content-disposition': 'attachment; filename="vendor-advance-orders-fixture.xlsx"',
                },
                body: Buffer.from('synthetic-xlsx-fixture'),
            });
        }
        if (p === '/api/advance-orders/fulfilment/vendor/list') {
            const pageNo = Number(url.searchParams.get('page') || 1);
            const filters = registerFilters();
            server.advanceListCalls.push({ ...filters, page: pageNo });
            if (server.advanceDelayMs) await new Promise((resolve) => setTimeout(resolve, server.advanceDelayMs));
            if (filters.q || filters.month) {
                const needle = String(filters.q || '').toLowerCase();
                const matched = Object.values(server.advancePages).flat().filter((row) => (
                    (!needle || [row.order_no, row.product, row.branch_code].join(' ').toLowerCase().includes(needle))
                    && (!filters.month || String(row.sent_at).slice(0, 7) === filters.month)));
                return route.fulfill({
                    json: {
                        rows: matched.slice((pageNo - 1) * 15, pageNo * 15), total: matched.length, page: pageNo, perPage: 15,
                        pages: Math.max(1, Math.ceil(matched.length / 15)),
                    },
                });
            }
            const rows = server.advancePages[pageNo] || [];
            return route.fulfill({
                json: {
                    rows, total: server.advanceTotal, page: pageNo, perPage: 15,
                    pages: Object.keys(server.advancePages).length,
                },
            });
        }

        /* Any other write is a failure: the screens under test may only POST
           the action being exercised (and the realtime ticket, above). */
        if (method !== 'GET') {
            report.failures.push(`${user.role}: unexpected write ${method} ${p}`);
            return route.fulfill({ status: 405, json: { message: 'Unexpected write in a read-only fixture.' } });
        }
        return route.fulfill({ json: { data: [], rows: [], resources: [], pagination: { page: 1, perPage: 15, total: 0, pages: 0 } } });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(25_000);
    page.on('pageerror', (error) => report.failures.push(`${user.role}: ${error.message}`));
    return { context, page };
};

const prefixFor = (user) => (user.role === 'vendor' ? '/vendor' : '/vendors');
const noOverflow = async (page, where) => assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `body overflow: ${where}`);

const gotoDetail = async (page, user) => {
    await page.goto(`${base}${prefixFor(user)}/orders/99`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.locator('h1.ax-pagehead-title', { hasText: 'QA-ORDER-99' }).waitFor();
};

/* Batch 18: Back and the downloads share the page header's action row. */
const DOWNLOADS = ['Back', 'Excel', 'Order PDF', 'All items (ZIP)', 'Downloading…', 'Building…'];
/* The page's own header (a Section header also uses .ax-pagehead); below
   905px PageHeader moves its primary actions to the Shell phone action bar. */
const HEADER_ACTIONS = ':is(.ax-surface > .ax-pagehead .ax-pagehead-actions, .ax-actionbar)';
/* The status line under the header (the old vnx-pill in the header). */
const STATUS_LINE = '.vnx-meta[aria-label="Order status"] .ax-list-meta';
/* The order's actions sit in PageHeader primary (the phone action bar below
   905px). An action that is present but not visible is an app finding (the
   run still fails at the end); it is clicked programmatically so the rest runs. */
const clickHeaderAction = async (page, label) => {
    const button = page.locator(`${HEADER_ACTIONS} button`, { hasText: label });
    await button.waitFor({ state: 'attached' });
    if (await button.isVisible()) return button.click();
    const width = page.viewportSize()?.width;
    const text = `order detail: the "${label}" action is not shown at ${width}px (present but not visible)`;
    if (!report.appFindings.includes(text)) report.appFindings.push(text);
    return button.dispatchEvent('click');
};
const isShowroom = (user) => rules.ORDER_SHOWROOM_ROLES.includes(user.role);
const DETAIL_LABEL = {
    send: (user) => (isShowroom(user) ? 'Submit for approval' : 'Send to vendor'),
    approve: () => 'Approve & send to vendor', reject_approval: () => 'Reject', cancel: () => 'Cancel order',
    complete: () => 'Mark completed', vendor_confirm: () => 'Confirm order', vendor_reject: () => 'Reject',
    vendor_dispatch: () => 'Mark dispatched',
};
const DRAWER_LABEL = {
    ...DETAIL_LABEL, cancel: () => 'Cancel', vendor_confirm: () => 'Confirm', vendor_dispatch: () => 'Mark dispatched',
};
/* Every server action has a button: an action missing from a label map is a
   test failure, never a silent skip. */
const labelsFor = (map, user, actions) => actions.map((action) => {
    assert.equal(typeof map[action], 'function', `no button label is expected for server action "${action}"`);
    return map[action](user);
}).sort();
const collect = async (locator, exclude) => (await locator.evaluateAll((nodes) => nodes
    .map((node) => node.innerText.replace(/\s+/g, ' ').trim())))
    .filter((label) => label && !exclude.includes(label)).sort();

/* Batch 18: the dashboard tiles are anvatrix Stat (.ax-stat). */
const kpiValue = (page, label) => page
    .locator('.ax-stat', { has: page.locator('.ax-stat-eyebrow', { hasText: label }) })
    .locator('.ax-stat-value').first().innerText();
const kpiSub = (page, label) => page
    .locator('.ax-stat', { has: page.locator('.ax-stat-eyebrow', { hasText: label }) })
    .locator('.ax-stat-foot').first().innerText();

let currentPage = null;
try {
    /* ── Source guarantees: no raw textarea survives in either screen. ───── */
    for (const file of [
        'web/src/pages/vendors/VendorOrderDetail.jsx',
        'web/src/components/vendor/OrderPeekDrawer.jsx',
        'web/src/components/vendor/DispatchOrderDrawer.jsx',
    ]) {
        const source = await fs.readFile(path.join(ROOT, file), 'utf8');
        assert.equal(source.includes('<textarea'), false, `${file} still renders a raw textarea`);
        assert.equal(source.includes('window.confirm'), false, `${file} uses a native confirm`);
    }
    check('No raw <textarea> or window.confirm in VendorOrderDetail, OrderPeekDrawer or DispatchOrderDrawer');

    /* ── 1. Vendor reject: named field, 3-character floor, trimmed reason ── */
    {
        const server = freshServer();
        const { context, page } = await openAs(vendorUser, server);
        currentPage = page;
        await page.setViewportSize({ width: 1440, height: 900 });
        await gotoDetail(page, vendorUser);
        await clickHeaderAction(page, 'Reject');

        const dialog = page.getByRole('alertdialog');
        await dialog.waitFor();
        const field = await dialog.evaluate((el) => {
            const areas = el.querySelectorAll('textarea');
            const ta = areas[0];
            const label = ta && ta.id ? el.querySelector(`label[for="${CSS.escape(ta.id)}"]`) : null;
            return { count: areas.length, name: label ? label.textContent.trim() : null };
        });
        assert.equal(field.count, 1, 'the reject dialog has exactly one field');
        assert.ok(field.name && field.name.startsWith('Reason for rejecting'), `reason field is named: ${field.name}`);

        const confirm = dialog.getByRole('button', { name: 'Reject', exact: true });
        assert.equal(await confirm.isDisabled(), true, 'Confirm is disabled on an empty reason');
        const textarea = dialog.locator('textarea');
        await textarea.fill('no');
        assert.equal(await confirm.isDisabled(), true, 'Confirm is still disabled at 2 characters');
        await textarea.fill('   ');
        assert.equal(await confirm.isDisabled(), true, 'whitespace does not satisfy the minimum');
        await textarea.fill('  cannot supply this weight  ');
        assert.equal(await confirm.isDisabled(), false, 'Confirm enables at 3+ characters');
        await confirm.click();
        await dialog.waitFor({ state: 'hidden' });
        assert.deepEqual(
            server.posts.map((post) => [post.path, post.body]),
            [['/api/vendor/orders/99/reject', { remarks: 'cannot supply this weight' }]],
            'rejectMine receives the trimmed reason',
        );
        check('Vendor Reject: named field, Confirm disabled until 3 characters, trimmed reason posted');
        report.flows.push('Vendor reject goes through ConfirmWithReasonDialog; the required reason is enforced by the disabled Confirm, not by a toast after the fact.');
        await context.close();
    }

    /* ── 2. Timeline 500 with a 200 order: error + Retry, not "No events" ── */
    {
        const server = freshServer();
        server.timelineStatus = 500;
        const { context, page } = await openAs(vendorUser, server);
        currentPage = page;
        await page.setViewportSize({ width: 1440, height: 900 });
        await gotoDetail(page, vendorUser);

        const side = page.locator('.order-detail-side');
        /* textContent, not innerText: the eyebrow is uppercased in CSS. */
        const timelineHeading = () => side.evaluate((el) => [...el.querySelectorAll('h3')]
            .map((node) => node.textContent.replace(/\s+/g, ' ').trim())
            .find((text) => /^Timeline/i.test(text)) || '');

        await side.getByRole('alert').getByText('Could not load the timeline.').waitFor();
        const retry = side.getByRole('button', { name: 'Retry' });
        await retry.waitFor();
        assert.equal(await side.getByText('No events yet.').count(), 0, 'a failed timeline never reads as empty');
        assert.equal(await timelineHeading(), 'Timeline (—)', 'the unknown count renders as —, not 0');
        /* The items still render: only the failed section is degraded. */
        await page.getByText('Gold Ring').first().waitFor();

        server.timelineStatus = 200;
        await retry.click();
        await side.getByText('Please make in 22kt.').waitFor();
        assert.equal(await timelineHeading(), 'Timeline (2)', 'the recovered count is exact');
        check('Timeline 500 + order 200 → section error with Retry; Retry recovers the events');
        report.flows.push('A failed timeline read is a failed section with a retry, never "No events yet." The order body stays usable.');
        await context.close();
    }

    /* ── 3. Optional remarks + honest completion copy (staff) ───────────── */
    {
        const server = freshServer();
        server.order = orderFor(admin, 'confirmed_by_vendor');
        const { context, page } = await openAs(admin, server);
        currentPage = page;
        await page.setViewportSize({ width: 1440, height: 900 });
        await gotoDetail(page, admin);
        await clickHeaderAction(page, 'Mark completed');

        const dialog = page.getByRole('alertdialog');
        await dialog.locator('.ax-confirm-message').waitFor();
        /* textContent, never innerText: an assertion must not depend on CSS casing. */
        const body = await dialog.locator('.ax-confirm-message').evaluate((el) => el.textContent.replace(/\s+/g, ' ').trim());
        assert.equal(
            body,
            'Marking completed does not receive stock. 20 pcs stay committed until receipts are verified and reflected in stock.',
            `the completion copy must state the outstanding pieces, got: ${body}`,
        );
        const label = await dialog.evaluate((el) => {
            const ta = el.querySelector('textarea');
            const lbl = ta && ta.id ? el.querySelector(`label[for="${CSS.escape(ta.id)}"]`) : null;
            return lbl ? lbl.textContent.trim() : null;
        });
        assert.ok(label && label.startsWith('Remarks (optional)'), `optional actions label the field as optional: ${label}`);
        const confirm = dialog.getByRole('button', { name: 'Mark completed', exact: true });
        assert.equal(await confirm.isDisabled(), false, 'an optional remark confirms on an empty field');
        await confirm.click();
        await dialog.waitFor({ state: 'hidden' });
        assert.deepEqual(
            server.posts.map((post) => [post.action, post.body]),
            [['complete', { remarks: null }]],
            'a blank optional remark is sent as null, not an empty string',
        );
        check('Complete dialog states the outstanding pieces and confirms with no remark');
        report.flows.push('Mark completed says what completion does not do — 20 pcs stay committed until receipts are verified and reflected in stock.');
        await context.close();
    }

    /* ── 4. Photo + per-item PDF are real controls; 5. IST; 6. Back ─────── */
    {
        const server = freshServer();
        const { context, page } = await openAs(vendorUser, server, { timezoneId: 'America/New_York' });
        currentPage = page;
        /* Phones are touch screens: the anvatrix sheet grows targets to 44px under (pointer: coarse). */
        await (await context.newCDPSession(page)).send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
        await page.setViewportSize({ width: 390, height: 900 });
        await gotoDetail(page, vendorUser);

        const photo = page.getByRole('button', { name: 'Open photo of Gold Ring' });
        await photo.waitFor();
        await photo.focus();
        assert.equal(await photo.evaluate((el) => el === document.activeElement), true, 'the photo control takes keyboard focus');
        await page.keyboard.press('Enter');
        const lightbox = page.getByRole('dialog', { name: 'Gold Ring' });
        await lightbox.waitFor();
        await page.keyboard.press('Escape');
        await lightbox.waitFor({ state: 'hidden' });

        /* An item with no photo offers no lightbox: disabled, not silent. */
        const emptyPhoto = page.getByRole('button', { name: 'Open photo of Plain Chain' });
        assert.equal(await emptyPhoto.isDisabled(), true, 'an item without a photo has a disabled control');

        const pdf = page.getByRole('button', { name: 'Download Gold Ring as PDF' });
        await pdf.waitFor();
        const box = await pdf.boundingBox();
        assert.ok(box.height >= 44, `per-item PDF is ${box.height}px tall at 390 — below the 44px target`);
        check('Item photo and per-item PDF are named, focusable controls; the PDF button is ≥44px at 390');

        /* IST: 2026-09-12T06:00:00Z is 11:30 IST and 02:00 in New York. */
        const dates = await page.locator('.order-side-dates').innerText();
        assert.ok(/11:30/.test(dates), `dates are not IST: ${dates}`);
        assert.ok(!/\b02:00\b/.test(dates), `dates followed the browser timezone: ${dates}`);
        const timelineText = await page.locator('.order-timeline').innerText();
        assert.ok(/1:30 pm|13:30/i.test(timelineText), `timeline is not IST: ${timelineText}`);
        check('Dates render in IST with the browser timezone set to America/New_York');

        /* Back with no in-app history lands on the vendor's orders list. */
        await page.getByRole('button', { name: 'Back' }).click();
        await page.waitForURL(`${base}/vendor/orders`);
        check('Back from a directly opened order lands on /vendor/orders');
        report.flows.push('Opened from a bookmark, Back returns to the orders list instead of leaving the app.');
        await context.close();
    }

    /* ── Viewport sweep on the detail page ──────────────────────────────── */
    {
        const server = freshServer();
        const { context, page } = await openAs(vendorUser, server);
        currentPage = page;
        const cdp = await context.newCDPSession(page);
        for (const width of VIEWPORTS) {
            await cdp.send('Emulation.setTouchEmulationEnabled', width < 768 ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
            await page.setViewportSize({ width, height: 900 });
            await gotoDetail(page, vendorUser);
            await noOverflow(page, `order detail at ${width}`);
            const pdf = await page.getByRole('button', { name: 'Download Gold Ring as PDF' }).boundingBox();
            if (width < 768) assert.ok(pdf.height >= 44, `per-item PDF ${pdf.height}px at ${width}`);
            /* Phone layout (owner request 24-Sep-2026) on this touch screen. */
            if (PHONE_WIDTHS.includes(width)) {
                await settleAnimations(page);
                await assertPhoneLayout(page, `/vendor/orders/99 ${width}`, { results: report.phoneLayout });
            }
            if ([360, 1440].includes(width)) {
                await checkAccessibility(page, `vendor order detail ${width}`, report.accessibility);
                await page.screenshot({ path: path.join(output, `w6-04-order-detail-${width}.png`), fullPage: true });
            }
            report.viewports.push({ screen: 'order-detail', width, pdfHeight: pdf.height });
        }
        await context.close();
    }

    /* ── 7. Dashboard: failed reads never render as zero ─────────────────── */
    {
        const server = freshServer();
        server.statsStatus = 500;
        server.rejectedStatus = 500;
        server.activityStatus = 500;
        const { context, page } = await openAs(vendorUser, server);
        currentPage = page;
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(`${base}/vendor/dashboard`, { waitUntil: 'domcontentloaded', timeout: 60_000 });

        await page.getByText('Dashboard could not refresh').waitFor();
        await page.locator('.ax-stat-eyebrow', { hasText: 'New orders' }).waitFor();
        /* The owner's missing copy is "Not available" (batch 18); the rule is unchanged: never 0. */
        assert.equal((await kpiValue(page, 'New orders')).trim(), 'Not available', 'a failed order-stats read shows Not available, never 0');
        assert.equal((await kpiSub(page, 'Rejected — needs fixing')).trim(), 'Reasons unavailable', 'a failed rejected sample says so');
        assert.equal((await kpiValue(page, 'Updated in last 7 days')).trim(), 'Not available', 'a failed activity read shows Not available');
        const activitySection = page.getByRole('region', { name: 'Recent Product Activity' });
        await activitySection.getByRole('alert').waitFor();
        await activitySection.getByRole('button', { name: 'Try again' }).waitFor();
        assert.equal(await page.getByText('No rejections recently').count(), 0, 'a failed read never claims there is nothing to fix');
        check('Dashboard: statsMine 500 → "Not available", rejected 500 → "Reasons unavailable", activity 500 → section error with Retry');
        report.flows.push('Three failed dashboard reads render as "Not available", an explicit "Reasons unavailable" and a retryable section error; the catalog counts that did load still show.');

        /* Recovery: everything loads, and the 12-row sample saturates. */
        server.statsStatus = 200;
        server.rejectedStatus = 200;
        server.activityStatus = 200;
        await page.getByRole('button', { name: 'Retry' }).first().click();
        await page.waitForFunction(() => {
            const card = [...document.querySelectorAll('.ax-stat')]
                .find((el) => el.querySelector('.ax-stat-eyebrow')?.textContent.includes('New orders'));
            return card && card.querySelector('.ax-stat-value')?.textContent.trim() === '3';
        }, null, { timeout: 25_000 });
        assert.equal((await kpiValue(page, 'Updated in last 7 days')).trim(), '12+', 'a saturated 12-row sample reads 12+, never a flat 12');
        assert.ok((await kpiSub(page, 'Rejected — needs fixing')).includes('Top reason (last 8 rejections)'), 'the reason line states its sample');
        check('Dashboard recovery: real numbers render and the capped activity sample reads "12+"');

        for (const width of [360, 1440]) {
            await page.setViewportSize({ width, height: 900 });
            await noOverflow(page, `vendor dashboard at ${width}`);
            await page.screenshot({ path: path.join(output, `w6-04-vendor-dashboard-${width}.png`), fullPage: true });
            report.viewports.push({ screen: 'vendor-dashboard', width });
        }
        /* Phone layout (owner request 24-Sep-2026): the loaded dashboard at 360 / 390 / 430 on a touch screen. */
        await sweepPhoneTouch(page, '/vendor/dashboard', { results: report.phoneLayout });
        await context.close();
    }

    /* ── 8. Advance orders: 3-decimal weights, register-wide search, paging ── */
    {
        const server = freshServer();
        const { context, page } = await openAs(vendorUser, server);
        currentPage = page;
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(`${base}/vendor/advance-orders`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
        /* Every assertion below reads textContent, so a CSS text-transform can
           never decide whether a check passes. */
        const pageText = () => page.evaluate(() => document.body.textContent.replace(/\s+/g, ' ').trim());
        const waitForText = (pattern, timeout = 15_000) => page.waitForFunction(
            (source) => new RegExp(source).test(document.body.textContent), pattern.source, { timeout });
        const waitForNoText = (pattern, timeout = 15_000) => page.waitForFunction(
            (source) => !new RegExp(source).test(document.body.textContent), pattern.source, { timeout });

        await waitForText(/AO-1001/);
        assert.ok((await pageText()).includes('Gross 12.345–15.5 g'), 'the brief keeps its 3 decimals');
        assert.equal((await pageText()).includes('Gross 12–16 g'), false, 'weights are never rounded to whole grams');
        check('Advance-order brief renders "Gross 12.345–15.5 g" exactly');

        /* U252: the search and the month sent run on the server over the whole
           register; both reach the list and the export, and page 1 again. */
        const search = page.getByRole('group', { name: 'Vendor advance order filters' }).getByRole('searchbox');
        const searchLabel = (await search.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
        assert.ok(/^Search every order in New Orders/i.test(searchLabel), `the search states its scope: ${searchLabel}`);
        const lastList = () => server.advanceListCalls.at(-1) || {};
        const waitForCall = async (calls, predicate, label) => {
            const started = Date.now();
            while (!calls.some(predicate)) {
                if (Date.now() - started > 15_000) throw new Error(`Timed out: ${label} ${JSON.stringify(calls)}`);
                await new Promise((resolve) => setTimeout(resolve, 50));
            }
        };

        await search.fill('Bangle');
        await waitForCall(server.advanceListCalls, (call) => call.q === 'Bangle', 'list searched for Bangle');
        await waitForNoText(/AO-1001/);
        assert.ok(/AO-1002/.test(await pageText()), 'the matching row stays on screen');
        assert.deepEqual({ q: lastList().q, month: lastList().month, page: lastList().page }, { q: 'Bangle', month: null, page: 1 });
        const monthPicker = page.getByRole('combobox', { name: 'Month sent · IST' });
        await monthPicker.click();
        await page.getByRole('option', { name: 'Aug 2026', exact: true }).click();
        await waitForCall(server.advanceListCalls, (call) => call.month === '2026-08', 'list filtered to Aug 2026');
        await waitForText(/No matching orders/i);
        assert.ok(/matches the search or month/i.test(await pageText()), 'the empty state names both filters');
        assert.equal(lastList().q, 'Bangle', 'the month keeps the search');
        await monthPicker.click();
        await page.getByRole('option', { name: 'Sep 2026', exact: true }).click();
        await waitForCall(server.advanceListCalls, (call) => call.month === '2026-09' && call.q === 'Bangle', 'list filtered to Sep 2026');
        await waitForText(/AO-1002/);
        assert.ok(/order in New Orders matching “Bangle” · sent in Sep 2026/.test(await pageText()), 'the count names the search and month');
        const exportButton = page.getByRole('button', { name: 'Export Excel' });
        /* APP FINDING (batch 18): the Export Excel button no longer says (title)
           that the file follows the search and month; recorded, the run goes on. */
        if (!/matches the search and month/.test(await exportButton.getAttribute('title') || '')) {
            report.appFindings.push('/vendor/advance-orders: Export Excel no longer states that the export matches the search and month (title hint dropped)');
        }
        await exportButton.click();
        await waitForCall(server.advanceExportCalls, () => true, 'export requested');
        assert.deepEqual(server.advanceExportCalls.at(-1), { status: 'confirm', q: 'Bangle', month: '2026-09' }, 'the export carries q and month');
        await page.getByRole('button', { name: 'Clear filters', exact: true }).first().click();
        await waitForText(/AO-1001/);
        assert.deepEqual({ q: lastList().q, month: lastList().month, page: lastList().page }, { q: null, month: null, page: 1 });
        check('Advance-order search and month run on the server; q and month reach the list and the export');

        /* Paging keeps the rows on screen instead of flashing a skeleton. */
        server.advanceDelayMs = 1200;
        await page.getByRole('button', { name: 'Next page' }).click();
        await page.waitForTimeout(400);
        assert.ok(/AO-1001/.test(await pageText()), 'page 1 rows stay visible while page 2 loads');
        await waitForText(/Second Page Ring/);
        server.advanceDelayMs = 0;
        check('Paging keeps the current rows visible until the next page arrives');

        /* A new search or month typed on page 2 asks for page 1 in the same
           update: no list request ever pairs the new filter with the old page. */
        const beforeSearch = server.advanceListCalls.length;
        await search.fill('Ring');
        await waitForCall(server.advanceListCalls, (call) => call.q === 'Ring', 'list searched for Ring from page 2');
        await waitForText(/Second Page Ring/);
        await page.waitForTimeout(400);
        const ringCalls = server.advanceListCalls.slice(beforeSearch).filter((call) => call.q === 'Ring');
        assert.deepEqual(ringCalls.map((call) => call.page), [1], `a new search from page 2 asks for page 1 only: ${JSON.stringify(ringCalls)}`);
        await page.getByRole('button', { name: 'Clear filters', exact: true }).first().click();
        await waitForText(/AO-1001/);
        await page.getByRole('button', { name: 'Next page' }).click();
        await waitForText(/Second Page Ring/);
        const beforeMonth = server.advanceListCalls.length;
        await monthPicker.click();
        await page.getByRole('option', { name: 'Sep 2026', exact: true }).click();
        await waitForCall(server.advanceListCalls, (call) => call.month === '2026-09' && !call.q, 'list filtered to Sep 2026 from page 2');
        await page.waitForTimeout(400);
        const monthCalls = server.advanceListCalls.slice(beforeMonth).filter((call) => call.month === '2026-09');
        assert.deepEqual(monthCalls.map((call) => call.page), [1], `a new month from page 2 asks for page 1 only: ${JSON.stringify(monthCalls)}`);
        await page.getByRole('button', { name: 'Clear filters', exact: true }).first().click();
        await waitForText(/AO-1001/);
        check('A new search or month on page 2 requests page 1 only, never the new filter on the old page');
        report.flows.push('Vendor advance orders: 3-decimal briefs, a register-wide search and month sent (q and month on the list and the export), and no skeleton flash between pages.');

        for (const width of [360, 1440]) {
            await page.setViewportSize({ width, height: 900 });
            await noOverflow(page, `vendor advance orders at ${width}`);
            /* The daily reminder toast fades out on its own; contrast is read once
               no entrance or exit animation is part-way (it measured a half-faded
               button as 3.97:1 in the 25-Sep sweep). */
            await settleAnimations(page);
            await checkAccessibility(page, `vendor advance orders ${width}`, report.accessibility);
            await page.screenshot({ path: path.join(output, `w6-04-vendor-advance-orders-${width}.png`), fullPage: true });
            report.viewports.push({ screen: 'vendor-advance-orders', width });
        }
        /* Phone layout (owner request 24-Sep-2026): the loaded queue at 360 / 390 / 430 on a touch screen. */
        await sweepPhoneTouch(page, '/vendor/advance-orders', { results: report.phoneLayout });
        await context.close();
    }

    /* ── 9. allowed_actions is the ONLY source of action buttons ────────── */
    {
        const plans = [
            { user: showroom, statuses: [...rules.ORDER_STATUSES] },
            { user: approver, statuses: [...rules.ORDER_STATUSES] },
            { user: admin, statuses: ['sent_to_vendor'] },
            { user: vendorUser, statuses: ['sent_to_vendor', 'confirmed_by_vendor', 'dispatched', 'completed', 'rejected_by_vendor'] },
        ];
        const decoys = [
            { user: approver, status: 'pending_approval', allowed: ['cancel'], note: 'approver on pending sees only what the server allows' },
            { user: showroom, status: 'confirmed_by_vendor', allowed: ['complete'], note: 'no local showroom gating remains' },
            { user: vendorUser, status: 'sent_to_vendor', allowed: [], note: 'vendor with nothing allowed sees nothing' },
        ];

        for (const plan of plans) {
            const server = freshServer();
            const { context, page } = await openAs(plan.user, server);
            currentPage = page;
            await page.setViewportSize({ width: 1440, height: 900 });
            for (const status of plan.statuses) {
                server.order = orderFor(plan.user, status);
                await gotoDetail(page, plan.user);
                const labels = await collect(page.locator(`${HEADER_ACTIONS} button`), DOWNLOADS);
                assert.deepEqual(labels, labelsFor(DETAIL_LABEL, plan.user, server.order.allowed_actions), `detail ${plan.user.role} ${status}`);
                report.scenarios.push({ role: plan.user.role, status, allowed_actions: server.order.allowed_actions, detail: labels });
            }
            await context.close();
        }

        for (const decoy of decoys) {
            const server = freshServer();
            server.order = orderFor(decoy.user, decoy.status, decoy.allowed);
            const { context, page } = await openAs(decoy.user, server);
            currentPage = page;
            await page.setViewportSize({ width: 1440, height: 900 });
            await gotoDetail(page, decoy.user);
            const labels = await collect(page.locator(`${HEADER_ACTIONS} button`), DOWNLOADS);
            assert.deepEqual(labels, labelsFor(DETAIL_LABEL, decoy.user, decoy.allowed), `decoy: ${decoy.note}`);
            report.scenarios.push({ role: decoy.user.role, status: decoy.status, allowed_actions: decoy.allowed, detail: labels, decoy: decoy.note });
            await context.close();
        }
        check(`${report.scenarios.length} role × status scenarios: detail header buttons equal allowed_actions exactly`);

        /* The peek drawer opens from a list this package does not own, so a
           markup change there is reported, never silently passed. */
        for (const probe of [
            { user: showroom, status: 'draft_cart' },
            { user: approver, status: 'pending_approval' },
            { user: vendorUser, status: 'sent_to_vendor' },
            { user: vendorUser, status: 'confirmed_by_vendor' },
            { user: approver, status: 'confirmed_by_vendor', dispatch: 'DRAWER-CHALLAN-77' },
        ]) {
            const server = freshServer();
            server.order = orderFor(probe.user, probe.status);
            if (probe.dispatch) {
                server.onPost = (route, p) => {
                    assert.equal(p, '/api/vendors/orders/99/dispatch', 'the drawer posts staff dispatch to /api/vendors');
                    const body = server.posts.at(-1).body;
                    server.order = orderFor(probe.user, 'dispatched', undefined, {
                        dispatched_at: '2026-09-13T04:45:00Z', dispatch_reference: body.dispatch_reference,
                    });
                    return route.fulfill({ json: { data: server.order } });
                };
            }
            const { context, page } = await openAs(probe.user, server);
            currentPage = page;
            await page.setViewportSize({ width: 1440, height: 900 });
            await page.goto(`${base}${prefixFor(probe.user)}/orders`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
            try {
                /* The list opens the drawer from a per-row action button
                   (VendorOrdersList: aria-label `Open order <no>`); the older
                   markup used a clickable row. Try the button, then the row,
                   so a change in that package is reported here rather than
                   silently passing. */
                /* Batch 18: each order is a RecordList card; Open sits in its body. */
                const orderCard = page.locator('.ax-list-card').filter({ hasText: 'QA-ORDER-99' }).first();
                await orderCard.locator('button.ax-list-head').click({ timeout: 10_000 });
                const trigger = orderCard.locator('.ax-list-actions').getByRole('button', { name: 'Open', exact: true });
                await trigger.waitFor({ timeout: 10_000 });
                await trigger.click();
                await page.locator('.opd-status').waitFor({ timeout: 10_000 });
            } catch {
                try {
                    const row = page.getByRole('row', { name: /QA-ORDER-99/ });
                    if (await row.count()) await row.first().click();
                    else await page.getByText('QA-ORDER-99').first().click();
                    await page.locator('.opd-status').waitFor({ timeout: 8_000 });
                } catch {
                    report.skipped.push(`peek drawer ${probe.user.role}/${probe.status}: the orders list (owned by another package) exposed neither an "Open order" action nor a clickable row`);
                    await context.close();
                    continue;
                }
            }
            const labels = await collect(page.locator('.opd-foot button'), ['Open full detail']);
            assert.deepEqual(labels, labelsFor(DRAWER_LABEL, probe.user, server.order.allowed_actions), `drawer ${probe.user.role} ${probe.status}`);
            // textContent: the vnx-pill tone system sets text-transform, which innerText would apply.
            const banner = await page.locator('.opd-status').textContent();
            assert.ok(banner.includes(rules.STATUS_DISPLAY[probe.status]), 'the drawer shows the server status label');
            /* U136: the drawer's status label carries the same semantic tone as the
               detail page (batch 18: a token colour on the label, none for neutral
               and in-transit). */
            const toneColor = await page.locator('.opd-status__labels .ax-list-meta').last().evaluate((el) => el.style.color);
            assert.equal(toneColor, TONE_COLOR[DRAWER_TONE[probe.status]] || '', `drawer tone for ${probe.status}: ${toneColor}`);
            // Retired: pre-batch-18 design (.opd-banner / .opd-section / .opd-item drew --color-border borders).
            if (probe.dispatch) {
                await page.locator('.opd-foot button', { hasText: 'Mark dispatched' }).click();
                const form = page.getByRole('dialog', { name: 'Mark order dispatched' });
                await form.waitFor();
                await form.getByLabel('Dispatch reference').fill(probe.dispatch);
                await form.getByRole('button', { name: 'Mark dispatched', exact: true }).click();
                await form.waitFor({ state: 'hidden' });
                assert.deepEqual(
                    server.posts.map((post) => [post.path, post.body.dispatch_reference]),
                    [['/api/vendors/orders/99/dispatch', probe.dispatch]],
                    'the peek drawer records exactly one dispatch',
                );
                await page.locator('.opd-status', { hasText: rules.STATUS_DISPLAY.dispatched }).waitFor();
                await page.getByRole('region', { name: 'Dispatch' }).filter({ hasText: probe.dispatch }).waitFor();
                assert.equal(await page.locator('.opd-foot button', { hasText: 'Mark dispatched' }).count(), 0,
                    'after the dispatch the drawer no longer offers it');
                check('Peek drawer: Mark dispatched opens the shared form, posts once and shows the dispatch reference');
            }
            await context.close();
        }
        if (!report.skipped.length) check('Peek drawer footer buttons equal allowed_actions for showroom, approver and vendor');
    }

    /* ── 10. Mark dispatched: vendor and inventory, at 360 and 1440 ─────── */
    {
        const DISPATCH_PATH = { vendor: '/api/vendor/orders/99/dispatch', inventory: '/api/vendors/orders/99/dispatch' };
        for (const width of [360, 1440]) {
            for (const actor of [vendorUser, approver]) {
                const isVendorActor = actor.role === 'vendor';
                const reference = isVendorActor ? 'LR-4411-BLUEDART' : 'CHALLAN-2026-0913';
                const server = freshServer();
                server.order = orderFor(actor, 'confirmed_by_vendor');
                server.onPost = (route, p) => {
                    assert.equal(p, DISPATCH_PATH[actor.role], `${actor.role} dispatch goes to its own endpoint`);
                    const body = server.posts.at(-1).body;
                    server.order = orderFor(actor, 'dispatched', undefined, {
                        dispatched_at: body.dispatched_at || '2026-09-13T04:45:00.000Z',
                        dispatch_reference: body.dispatch_reference,
                    });
                    server.timeline = [...TIMELINE, {
                        id: 3, to_status_display: rules.STATUS_DISPLAY.dispatched, created_at: server.order.dispatched_at,
                        actor_name: actor.full_name, remarks: `Dispatch reference ${body.dispatch_reference}.`,
                    }];
                    return route.fulfill({ json: { data: server.order } });
                };
                const { context, page } = await openAs(actor, server);
                currentPage = page;
                await page.setViewportSize({ width, height: 900 });
                await gotoDetail(page, actor);

                const openButton = page.locator(`${HEADER_ACTIONS} button`, { hasText: 'Mark dispatched' });
                await clickHeaderAction(page, 'Mark dispatched');
                const drawer = page.getByRole('dialog', { name: 'Mark order dispatched' });
                await drawer.waitFor();
                await noOverflow(page, `dispatch drawer ${actor.role} at ${width}`);
                /* Phone layout (owner request 24-Sep-2026): the dispatch form at 360 / 390 / 430 on a touch screen. */
                if (width < 768) await sweepPhoneTouch(page, `dispatch drawer ${actor.role}`, { results: report.phoneLayout, checks: DIALOG_CHECKS });
                const submit = drawer.getByRole('button', { name: 'Mark dispatched', exact: true });
                const referenceField = drawer.getByLabel('Dispatch reference');

                /* An empty reference never reaches the server. */
                await submit.click();
                await drawer.getByText('Enter the dispatch reference (3 to 200 characters)').waitFor();
                assert.equal(await referenceField.getAttribute('aria-invalid'), 'true', 'the reference field is marked invalid');
                assert.equal(server.posts.length, 0, 'an empty reference is blocked in the form');
                if (width === 1440) await checkAccessibility(page, `mark dispatched drawer ${actor.role} 1440`, report.accessibility);
                await page.screenshot({ path: path.join(output, `u019-dispatch-drawer-${actor.role}-${width}.png`), fullPage: false });

                if (isVendorActor) {
                    /* 14:00 IST on 12-Sep is before the 15:00 IST confirmation. */
                    const when = drawer.getByLabel('Dispatch date and time (IST)');
                    await referenceField.fill(`  ${reference}  `);
                    await when.fill('2026-09-12T14:00');
                    await submit.click();
                    await drawer.getByText('cannot be before the vendor confirmed the order').waitFor();
                    assert.equal(server.posts.length, 0, 'a time before the confirmation is refused before any request');
                    /* 10:15 IST on 13-Sep is 04:45 UTC. */
                    await when.fill('2026-09-13T10:15');
                } else {
                    await referenceField.fill(reference);
                    await drawer.getByLabel('Remarks').fill('Sent with the head office courier.');
                }
                await submit.click();
                await drawer.waitFor({ state: 'hidden' });

                assert.deepEqual(server.posts.map((post) => post.path), [DISPATCH_PATH[actor.role]],
                    `${actor.role}: exactly one dispatch POST`);
                const body = server.posts[0].body;
                assert.equal(body.dispatch_reference, reference, 'the reference is posted trimmed');
                if (isVendorActor) {
                    assert.equal(body.dispatched_at, '2026-09-13T04:45:00.000Z', '10:15 IST is posted as 04:45 UTC');
                    assert.equal(body.remarks, null, 'blank remarks are sent as null');
                } else {
                    assert.equal(body.dispatched_at, null, 'an untouched time is left for the server to stamp');
                    assert.equal(body.remarks, 'Sent with the head office courier.');
                }

                /* The refreshed order: Dispatched, the reference beside the
                   date, the new timeline step and no dispatch button. */
                await page.locator(STATUS_LINE, { hasText: rules.STATUS_DISPLAY.dispatched }).waitFor();
                await openButton.waitFor({ state: 'detached' });
                await page.locator('.order-side-dates', { hasText: `Ref. ${reference}` }).waitFor();
                const dates = await page.locator('.order-side-dates').evaluate((el) => el.textContent.replace(/\s+/g, ' '));
                assert.ok(dates.includes('Dispatched'), `the Dates card shows the dispatch: ${dates}`);
                if (isVendorActor) assert.ok(/10:15/.test(dates), `the dispatch time reads in IST: ${dates}`);
                await page.locator('.order-timeline').getByText(`Dispatch reference ${reference}.`).waitFor();
                await noOverflow(page, `dispatched order ${actor.role} at ${width}`);
                await page.screenshot({ path: path.join(output, `u019-dispatch-${actor.role}-${width}.png`), fullPage: true });
                report.viewports.push({ screen: 'order-dispatch', role: actor.role, width });
                await context.close();
            }
        }
        check('Mark dispatched (vendor and inventory, 360 and 1440): empty reference blocked, one POST to the right endpoint, refreshed Dispatched state with the reference');
        report.flows.push('A vendor records its dispatch through /api/vendor/orders/:id/dispatch and inventory records it on the vendor’s behalf through /api/vendors/orders/:id/dispatch; the IST time converts to the right instant and the order refreshes to Dispatched with the reference.');
    }

    /* ── 10b. A server 422 shows against its field; a 409 re-reads ───────── */
    {
        const server = freshServer();
        server.order = orderFor(approver, 'confirmed_by_vendor');
        server.onPost = (route) => route.fulfill({
            status: 422,
            json: { code: 'DISPATCH_BEFORE_CONFIRMATION', message: 'The dispatch time cannot precede the vendor confirmation.', details: {} },
        });
        const { context, page } = await openAs(approver, server);
        currentPage = page;
        await page.setViewportSize({ width: 1440, height: 900 });
        await gotoDetail(page, approver);
        await clickHeaderAction(page, 'Mark dispatched');
        const drawer = page.getByRole('dialog', { name: 'Mark order dispatched' });
        await drawer.waitFor();
        await drawer.getByLabel('Dispatch reference').fill('CHALLAN-422');
        await drawer.getByRole('button', { name: 'Mark dispatched', exact: true }).click();
        await drawer.getByText('The dispatch time cannot precede the vendor confirmation.').waitFor();
        assert.equal(await drawer.getByLabel('Dispatch date and time (IST)').getAttribute('aria-invalid'), 'true',
            'DISPATCH_BEFORE_CONFIRMATION is shown against the time field');
        assert.equal(server.posts.length, 1, 'one request was made');
        check('A server 422 (DISPATCH_BEFORE_CONFIRMATION) is shown inline against the time field; the drawer stays open');

        /* Closing with a typed reference goes through the isDirty guard. */
        await page.keyboard.press('Escape');
        const discard = page.getByRole('alertdialog', { name: 'Discard this dispatch?' });
        await discard.waitFor();
        await discard.getByRole('button', { name: 'Keep editing' }).click();
        await discard.waitFor({ state: 'hidden' });
        assert.equal(await drawer.getByLabel('Dispatch reference').inputValue(), 'CHALLAN-422', 'Keep editing keeps the typed reference');
        check('Closing the dispatch form with a typed reference asks to discard (FormDrawer isDirty), and Keep editing keeps it');

        /* Someone else dispatched it meanwhile: a 409 closes the form and
           re-reads the order so the buttons follow the server. */
        server.onPost = (route) => {
            server.order = orderFor(approver, 'dispatched', undefined, {
                dispatched_at: '2026-09-13T04:45:00.000Z', dispatch_reference: 'VENDOR-OWN-REF',
            });
            return route.fulfill({ status: 409, json: { message: 'Order status changed — please refresh.' } });
        };
        const readsBefore = server.requests.filter((r) => r === 'GET /api/vendors/orders/99').length;
        await drawer.getByRole('button', { name: 'Mark dispatched', exact: true }).click();
        await drawer.waitFor({ state: 'hidden' });
        await page.locator(STATUS_LINE, { hasText: rules.STATUS_DISPLAY.dispatched }).waitFor();
        await page.locator(`${HEADER_ACTIONS} button`, { hasText: 'Mark dispatched' }).waitFor({ state: 'detached' });
        await page.locator('.order-side-dates', { hasText: 'Ref. VENDOR-OWN-REF' }).waitFor();
        assert.ok(server.requests.filter((r) => r === 'GET /api/vendors/orders/99').length > readsBefore, 'a 409 re-reads the order');
        assert.equal(server.posts.length, 2, 'no retry storm: one request per submit');
        check('A dispatch 409 closes the form and re-reads the order; the stale action disappears');
        await context.close();
    }

    /* ── 11. Approve over norm asks for an audited note (OQ-10b, U199) ───── */
    {
        const overNormMessage = 'This norm scope is 11 pcs over norm after a norm or stock change. The order is already counted, so approving it adds no new pieces. Give an approval note of 3 to 1000 characters to approve it; the note is audited.';
        const note = 'Festival stock agreed with the owner.';
        const server = freshServer();
        server.order = orderFor(approver, 'pending_approval', undefined, {
            item_warnings: [
                { product_id: 3, name: 'Gold Ring', requested: 2, current_status: 'approved', stock_pcs: 5, open_pcs: 4, available_pcs: 1, issue: 'allocated_elsewhere' },
                { product_id: 4, name: 'Plain Chain', requested: 1, current_status: 'approved', stock_pcs: null, open_pcs: 0, available_pcs: null, issue: 'insufficient_stock' },
            ],
        });
        server.onPost = (route, p) => {
            assert.equal(p, '/api/vendors/orders/99/approve');
            const body = route.request().postDataJSON();
            if (!body?.remarks) {
                return route.fulfill({ status: 409, json: { code: 'APPROVAL_OVER_NORM', message: overNormMessage, details: { reason_required: true, over_norm: 11 } } });
            }
            server.order = orderFor(approver, 'sent_to_vendor', undefined, { approval_reason: body.remarks });
            return route.fulfill({ json: { data: server.order } });
        };
        const { context, page } = await openAs(approver, server);
        currentPage = page;
        for (const width of [360, 1440]) {
            if (width === 1440) {
                server.order = orderFor(approver, 'pending_approval', undefined, { item_warnings: server.order.item_warnings || [] });
                server.posts.length = 0;
            }
            await page.setViewportSize({ width, height: 900 });
            await gotoDetail(page, approver);
            /* Phone layout (owner request 24-Sep-2026): the staff detail with its phone action bar at 360 / 390 / 430. */
            if (width < 768) await sweepPhoneTouch(page, '/vendors/orders/99 pending approval', { results: report.phoneLayout });
            const warning = page.locator(`${HEADER_ACTIONS} .ax-list-meta`, { hasText: 'changed since raised' });
            if (width === 360) {
                const title = await warning.getAttribute('title');
                assert.match(title, /1 pcs free of 5 pcs — 4 pcs held by other open orders, 2 pcs requested/, `allocated elsewhere names the held pieces: ${title}`);
                assert.match(title, /Plain Chain: stock not recorded, 1 pcs requested/);
                assert.doesNotMatch(title, /null/, 'a missing stock count never reads "null"');
            }
            await clickHeaderAction(page, 'Approve & send to vendor');
            let dialog = page.getByRole('alertdialog');
            await dialog.waitFor();
            await dialog.getByRole('button', { name: 'Approve & send', exact: true }).click();
            dialog = page.getByRole('alertdialog');
            await dialog.getByText(overNormMessage, { exact: false }).waitFor();
            await dialog.getByText('Your note is audited and visible to the vendor.', { exact: false }).waitFor();
            const field = dialog.getByLabel('Approval note (audited, visible to the vendor)');
            await field.waitFor();
            const confirm = dialog.getByRole('button', { name: 'Approve & send', exact: true });
            assert.equal(await confirm.isDisabled(), true, 'the note is required now');
            await field.fill('ok');
            assert.equal(await confirm.isDisabled(), true, 'under 3 characters stays disabled');
            await field.fill(note);
            await confirm.click();
            await dialog.waitFor({ state: 'hidden' });
            await page.locator(STATUS_LINE, { hasText: rules.STATUS_DISPLAY.sent_to_vendor }).waitFor();
            assert.deepEqual(server.posts.map((post) => post.body?.remarks ?? null), [null, note], `one refused approve, then one retry with the typed note (${width})`);
            await noOverflow(page, `over-norm approve at ${width}`);
            report.viewports.push({ screen: 'approve-over-norm', role: approver.role, width });
        }
        /* Without reason_required the refusal is only a message: nothing reopens. */
        server.order = orderFor(approver, 'pending_approval');
        server.posts.length = 0;
        server.onPost = (route) => route.fulfill({ status: 409, json: { code: 'APPROVAL_OVER_NORM', message: 'Approval over norm needs an audited reason, and this action cannot record one yet, so the order is unchanged.', details: { reason_required: false } } });
        await gotoDetail(page, approver);
        await clickHeaderAction(page, 'Approve & send to vendor');
        await page.getByRole('alertdialog').getByRole('button', { name: 'Approve & send', exact: true }).click();
        await page.getByText('this action cannot record one yet', { exact: false }).first().waitFor();
        assert.equal(await page.getByLabel('Approval note (audited, visible to the vendor)').count(), 0, 'reason_required false never asks for a note');
        assert.equal(await page.getByRole('alertdialog').getByText('Your note is audited', { exact: false }).count(), 0);
        assert.equal(server.posts.length, 1);
        await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel', exact: true }).click();
        await page.getByRole('alertdialog').waitFor({ state: 'hidden' });
        /* 403 APPROVAL_OVER_NORM_PERMISSION_REQUIRED is shown as it comes. */
        server.posts.length = 0;
        server.onPost = (route) => route.fulfill({ status: 403, json: { code: 'APPROVAL_OVER_NORM_PERMISSION_REQUIRED', message: 'Only inventory or admin approvers can approve an order that is over norm.', details: { reason_required: true } } });
        await gotoDetail(page, approver);
        await clickHeaderAction(page, 'Approve & send to vendor');
        await page.getByRole('alertdialog').getByRole('button', { name: 'Approve & send', exact: true }).click();
        await page.getByText('Only inventory or admin approvers can approve an order that is over norm.').first().waitFor();
        assert.equal(await page.getByLabel('Approval note (audited, visible to the vendor)').count(), 0);
        assert.equal(server.posts.length, 1);
        if (await page.getByRole('alertdialog').count()) await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel', exact: true }).click();
        assert.equal(server.requests.some((r) => r.includes('/api/photos/')), false, 'no unsigned public photo URL was requested');
        await context.close();
        check('Approve over norm (U199): 409 reason_required reopens approve with a required audited note and retries once; reason_required false and 403 only show the message; item warnings name held pieces and "stock not recorded" (360 and 1440)');
    }

    /* ── A 409 re-reads the order so the buttons follow the server ───────── */
    {
        const server = freshServer();
        server.order = orderFor(showroom, 'pending_approval');
        server.onPost = (route, p) => {
            assert.equal(p, '/api/vendors/orders/99/cancel');
            server.order = orderFor(showroom, 'cancelled_by_manager');
            return route.fulfill({ status: 409, json: { message: 'Cannot cancel: order is "Cancelled".' } });
        };
        const { context, page } = await openAs(showroom, server);
        currentPage = page;
        await page.setViewportSize({ width: 1440, height: 900 });
        await gotoDetail(page, showroom);
        const readsBefore = server.requests.filter((r) => r === 'GET /api/vendors/orders/99').length;
        await clickHeaderAction(page, 'Cancel order');
        const dialog = page.getByRole('alertdialog');
        await dialog.getByRole('button', { name: 'Cancel order', exact: true }).click();
        await page.getByText('Cannot cancel: order is "Cancelled".').first().waitFor();
        await page.locator(`${HEADER_ACTIONS} button`, { hasText: 'Cancel order' }).waitFor({ state: 'detached' });
        await page.locator(STATUS_LINE, { hasText: 'Cancelled' }).waitFor();
        const readsAfter = server.requests.filter((r) => r === 'GET /api/vendors/orders/99').length;
        assert.ok(readsAfter > readsBefore, 'a 409 re-reads the order');
        check('A 409 re-reads the order; the stale action disappears and the new status shows');
        await context.close();
    }

    assert.deepEqual(report.failures, [], `page errors: ${report.failures.join(' | ')}`);
    assert.deepEqual(report.appFindings, [], `app findings: ${report.appFindings.join(' | ')}`);
} catch (error) {
    report.failures.push(error.message);
    if (currentPage) await currentPage.screenshot({ path: path.join(output, 'w6-04-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await browser.close();
    await fs.writeFile(path.join(output, 'vendor-order-detail-browser.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify({
    checks: report.checks,
    scenarios: report.scenarios.length,
    viewports: report.viewports.length,
    flows: report.flows,
    skipped: report.skipped,
    failures: report.failures,
}, null, 2));
