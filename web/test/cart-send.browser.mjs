import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { clearStaleFailure } from './helpers/evidenceDir.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { DIALOG_CHECKS, sweepPhoneTouch } from './helpers/phone-touch.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));

/* W3-03 fixture: cart send retries never orphan a draft order (BUGF-01), an
   admin's order branch survives /me revalidation (BUGF-05), and order
   mutations refresh the cached norm allowance (RCPT-19). Every /api call is
   answered here with synthetic data; any other origin is aborted. The report
   is written only when SUNAAR_QA_EVIDENCE_DIR names a directory. */
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const evidence = process.env.SUNAAR_QA_EVIDENCE_DIR ? path.resolve(process.env.SUNAAR_QA_EVIDENCE_DIR) : null;
clearStaleFailure(evidence, 'cart-send-failure.png');
const report = { fixtureOnly: true, viewports: [], checks: [], errors: [], unexpectedWrites: [], phoneLayout: [] };

const user = { id: 999992, account_type: 'admin', role: 'super_admin', branch_ids: [4], full_name: 'Cart QA' };
const branchA = { id: 4, code: 'QA', name: 'Fixture Showroom', active_since: '2020-01-01' };
const branchB = { id: 5, code: 'QB', name: 'Second Showroom', active_since: '2020-01-01' };
const product = { id: 6, name: 'Fixture Ring', main_category: 'gold-plain', norm_type: 'product', slab_count: 1, norm_total: 100, actual_total: 70 };
const slab = { id: 7, product_id: 6, min_weight: 0, max_weight: 10, avg_weight: 5 };
const mapped = { id: 3, vendor_id: 2, vendor_name: 'Fixture Vendor', name: 'Catalog Ring', vendor_tag_id: 'QA-RING', master_category: 'gold-plain', net_weight: 5, stock_pcs: 20 };
// A catalog-only cart line: no order_branch_id, so the admin branch selector stays editable.
const cartLine = { ...mapped, contact_person: null, diamond_carat: null, primary_photo_url: null, order_branch_id: null, norm_scope_id: null };
const cartKey = `sunaar.vendor.cart.v2.${user.account_type}.${user.id}.${user.role}.4`;
const SLOT_PREFIX = 'sunaar.order-request:';

// Synthetic order service state.
let nextOrderId = 11;
let allowance = 10;
const orders = new Map();
const requests = new Map();
const plan = { send: [], cancel: [], loseCreateResponse: false };
const calls = [];
orders.set(90, { id: 90, order_no: 'QA-90', status: 'sent_to_vendor', status_display: 'Sent to Vendor', vendor_id: 2, vendor_name: 'Fixture Vendor', branch_id: 4, branch_code: 'QA', branch_name: 'Fixture Showroom', order_type: 'catalog', allowed_actions: ['cancel'], created_at: '2026-09-14T04:00:00Z', summary: { totals: null, categories: [] },
    items: [{ id: 901, product_id: 3, quantity: 5, snapshot_name: 'Catalog Ring', snapshot_vendor_tag_id: 'QA-RING', snapshot_master_category: 'gold-plain', snapshot_net_weight: 5, snapshot_gross_weight: 5.5 }] });

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
try {
    const context = await browser.newContext();
    await context.addInitScript(({ user, cartKey, cartLine }) => {
        localStorage.setItem('sunaar.token', 'isolated-cart-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(user));
        const seed = sessionStorage.getItem('qa.cart-seed');
        if (seed) {
            sessionStorage.removeItem('qa.cart-seed');
            localStorage.setItem(cartKey, JSON.stringify({ [cartLine.id]: { product: cartLine, qty: Number(seed) } }));
        }
    }, { user, cartKey, cartLine });
    await context.route('**/*', async (route) => {
        const req = route.request(); const url = new URL(req.url()); const p = url.pathname; const method = req.method();
        if (!p.startsWith('/api/')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        /* The realtime stream ticket is the one write a read-only page may make;
           every other write this fixture does not answer by name below is
           recorded and refused, so a new write cannot pass unnoticed. */
        const live = answerLiveEvents(route); if (live) return live;
        let body = null;
        if (method !== 'GET') { try { body = req.postDataJSON(); } catch { body = null; } }
        calls.push({ method, path: p, body, key: req.headers()['idempotency-key'] || null });
        if (p === '/api/auth/me') return route.fulfill({ json: { user: { ...user, branch_ids: [...user.branch_ids] } } });
        if (p === '/api/org/branches/lookup') return route.fulfill({ json: { branches: [branchA, branchB] } });
        if (p === '/api/org/norms/products') return route.fulfill({ json: { products: [product] } });
        if (p === '/api/org/norms/products/6/grid') return route.fulfill({ json: { product, branches: [branchA], slabs: [slab], values: { 7: { 4: 100 } }, actuals: { 7: { 4: 70 } }, coverage: { 4: false }, actualMetrics: { 7: { 4: { pcs: 70, netWeight: 350 } } }, actualsTotals: { grand: { pcs: 70, netWeight: 350 }, byBranch: {}, bySlab: {} }, avgWeight: {}, sales3m: {} } });
        if (p === '/api/org/norms/product-suggestions') return route.fulfill({ json: { suggestions: [] } });
        if (p === '/api/vendors/orders/capacity/norms/7/vendors') {
            return route.fulfill({ json: { ready: true, blocked: null, capacity: { scope_id: 8, norm: 100, stock: 70, commitments: 40 - allowance, allowance, over_norm: 0, stock_as_of: new Date().toISOString() },
                products: [mapped], branch: branchA, norm: { slab_id: 7, product_id: 6 }, pagination: { page: 1, perPage: 15, pages: 1, total: 1 } } });
        }
        if (p === '/api/vendors/orders' && method === 'POST') {
            const key = req.headers()['idempotency-key'];
            const known = requests.get(key);
            if (known) {
                if (known.body !== JSON.stringify(body)) return route.fulfill({ status: 409, json: { code: 'IDEMPOTENCY_CONFLICT', message: 'This request key was already used for a different order.' } });
                return route.fulfill({ json: { data: orders.get(known.orderId) } });
            }
            const id = nextOrderId++;
            const order = { id, order_no: `QA-${id}`, status: 'draft_cart', status_display: 'Draft Cart', vendor_id: body.vendor_id, branch_id: Number(body.branch_id), items: body.items, allowed_actions: ['send', 'cancel'] };
            orders.set(id, order); requests.set(key, { body: JSON.stringify(body), orderId: id });
            if (plan.loseCreateResponse) { plan.loseCreateResponse = false; return route.abort('timedout'); }
            return route.fulfill({ json: { data: order } });
        }
        /* U177: a create whose response was lost is asked about (read-only, the
           actor's own request keys), never replayed. Same shape as
           orderCapacity.service lookupOrderRequest. */
        const lookup = p.match(/^\/api\/vendors\/orders\/requests\/([^/]+)$/);
        if (lookup && method === 'GET') {
            const requestKey = decodeURIComponent(lookup[1]);
            const order = orders.get(requests.get(requestKey)?.orderId);
            return route.fulfill({ json: order
                ? { found: true, request_key: requestKey, created_at: null, order: { id: order.id, order_no: order.order_no, status: order.status }, response: null }
                : { found: false, request_key: requestKey, created_at: null, order: null, response: null } });
        }
        const match = p.match(/^\/api\/vendors\/orders\/(\d+)(?:\/(send|cancel|timeline|receipts))?$/);
        if (match) {
            const order = orders.get(Number(match[1])); const action = match[2];
            if (!order) return route.fulfill({ status: 404, json: { message: 'Order not found.' } });
            if (!action && method === 'GET') return route.fulfill({ json: { data: order } });
            if (action === 'timeline') return route.fulfill({ json: { data: [] } });
            if (action === 'receipts') return route.fulfill({ json: { data: [], commitments: [], receiving_branches: [], scope_options: [] } });
            if (action === 'send') {
                if (order.status !== 'draft_cart') return route.fulfill({ json: { data: order } });
                const mode = plan.send.shift() || 'ok';
                if (mode === 'capacity') return route.fulfill({ status: 409, json: { code: 'NORM_CAPACITY_EXCEEDED', message: 'This order exceeds the current norm allowance.', details: { norm: 10, stock: 8, commitments: 2, allowance: 0 } } });
                if (mode === 'timeout') return route.abort('timedout');
                Object.assign(order, { status: 'sent_to_vendor', status_display: 'Sent to Vendor' });
                return route.fulfill({ json: { data: order } });
            }
            if (action === 'cancel') {
                if ((plan.cancel.shift() || 'ok') === 'conflict') return route.fulfill({ status: 409, json: { message: 'Order status changed — please refresh.' } });
                if (order.status === 'cancelled_by_manager') return route.fulfill({ json: { data: order } });
                if (order.id === 90) allowance += order.items[0].quantity;
                Object.assign(order, { status: 'cancelled_by_manager', status_display: 'Cancelled', allowed_actions: [] });
                return route.fulfill({ json: { data: order } });
            }
        }
        if (method !== 'GET') {
            report.unexpectedWrites.push(`${method} ${p}`);
            return route.fulfill({ status: 405, json: { message: 'This fixture answers no other write.' } });
        }
        return route.fulfill({ json: { rows: [], data: [], resources: [], pagination: { page: 1, pages: 0, total: 0, perPage: 15 } } });
    });

    page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.on('pageerror', (error) => report.errors.push(error.message));
    const drawer = () => page.getByRole('dialog', { name: 'Your cart', exact: true });
    const branchBox = () => drawer().getByRole('combobox', { name: 'Order branch', exact: false });
    const sendButton = (pcs) => drawer().getByRole('button', { name: new RegExp(`Send order \\(${pcs} pcs\\)`) });
    // Order writes plus the read-only lost-request lookup (U177), in call order.
    const ORDER_CALL = /^\/api\/vendors\/orders(\/\d+(\/(send|cancel))?|\/requests\/[^/]+)?$/;
    const orderCalls = (from) => calls.slice(from).filter((call) => ORDER_CALL.test(call.path))
        .map((call) => `${call.method} ${call.path}`);
    const slots = () => page.evaluate((prefix) => Object.keys(sessionStorage).filter((key) => key.startsWith(prefix))
        .map((key) => ({ key, value: JSON.parse(sessionStorage.getItem(key)) })), SLOT_PREFIX);
    const count = (pathname) => calls.filter((call) => call.path === pathname).length;
    const overflow = async (label) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), label);
    const openNormDrawer = async () => {
        await page.getByRole('button', { name: 'Add Slab', exact: true }).waitFor();
        /* The header (Add Slab) renders before the grid, and StockNorms hides
           'View mapped vendors' while the grid loads. Wait for the grid itself:
           the desktop action, or the collapsed mobile branch at phone widths. */
        const choices = page.getByRole('button', { name: 'View mapped vendors', exact: true });
        const toggle = page.locator('.mobile-branch-toggle:visible');
        await choices.or(toggle).first().waitFor();
        if (!(await choices.count()) && (await toggle.count())) await toggle.first().click();
        await choices.first().click();
    };
    // Seed a catalog-only cart, open Stock Norms, and open the cart through the norm drawer (initialBranchId 4).
    const openCart = async (qty) => {
        if (page.url().startsWith(base)) await page.evaluate((value) => sessionStorage.setItem('qa.cart-seed', String(value)), qty);
        await page.goto(`${base}/stock/norms/gold-plain`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await openNormDrawer();
        await page.getByRole('button', { name: new RegExp(`^Review cart · ${qty} pcs$`) }).click();
        await drawer().waitFor();
        await branchBox().getByText('QA - Fixture Showroom', { exact: true }).waitFor();
    };
    const failSendWithCapacity = async (pcs) => {
        plan.send.push('capacity');
        await sendButton(pcs).click();
        await page.getByText(/Norm 10 pcs · Stock 8 pcs · Incoming 2 pcs · Allowance 0 pcs\./).first().waitFor();
        await sendButton(pcs).and(page.locator(':not([disabled])')).waitFor();
    };
    const lowerQty = async (to) => {
        await drawer().getByRole('button', { name: 'Fewer pieces of Catalog Ring', exact: true }).click();
        await sendButton(to).waitFor();
    };
    // A request with no response: axios reports it as a network error or an aborted request.
    const waitForLostResponse = async (pcs) => {
        const notice = page.getByText(/No connection to the server|That took too long to respond/).first();
        await notice.waitFor();
        report.lostResponseToast = await notice.innerText();
        await sendButton(pcs).and(page.locator(':not([disabled])')).waitFor();
    };

    await page.goto(`${base}/stock/norms/gold-plain`, { waitUntil: 'domcontentloaded', timeout: 60000 });

    // Layout at every supported width: the cart opens seeded with the norm's branch, with no body overflow.
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await openCart(1);
        await overflow(`Cart drawer overflow ${width}`);
        report.viewports.push(width);
    }
    /* Phone layout (owner request 24-Sep-2026): the cart drawer at 360 / 390 /
       430 on a touch screen keeps every control inside the sheet, one height
       per control line and 44px targets. */
    await sweepPhoneTouch(page, 'cart drawer', { results: report.phoneLayout, checks: DIALOG_CHECKS, open: () => openCart(1) });
    report.checks.push('phone layout probe on the cart drawer at 360, 390 and 430');
    await page.setViewportSize({ width: 1280, height: 900 });

    // BUGF-05: a branch picked in the drawer survives /me revalidation and quantity edits.
    await openCart(3);
    const lookupsAtOpen = count('/api/org/branches/lookup');
    await branchBox().click();
    await page.getByRole('option', { name: 'QB - Second Showroom', exact: true }).click();
    await branchBox().getByText('QB - Second Showroom', { exact: true }).waitFor();
    const meBefore = count('/api/auth/me');
    const revalidated = page.waitForResponse((response) => response.url().endsWith('/api/auth/me'));
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await revalidated;
    await page.waitForTimeout(400);
    assert.ok(count('/api/auth/me') > meBefore, 'the fixture really revalidated /me');
    assert.equal(await branchBox().getByText('QB - Second Showroom', { exact: true }).count(), 1, 'the chosen branch is kept after /me revalidation');
    assert.equal(count('/api/org/branches/lookup'), lookupsAtOpen, 'revalidation does not refetch the branch lookup');
    await drawer().getByRole('button', { name: 'More pieces of Catalog Ring', exact: true }).click();
    await sendButton(4).waitFor();
    await drawer().getByRole('button', { name: 'Fewer pieces of Catalog Ring', exact: true }).click();
    await sendButton(3).waitFor();
    assert.equal(count('/api/org/branches/lookup'), lookupsAtOpen, 'quantity edits do not refetch the branch lookup');
    assert.equal(await branchBox().getByText('QB - Second Showroom', { exact: true }).count(), 1);
    report.checks.push('chosen branch survives /me revalidation', 'no branch lookup refetch on revalidation or quantity change');

    // BUGF-01 case 1: send 409 → edit → resend cancels the first draft before creating another.
    let mark = calls.length;
    await failSendWithCapacity(3);
    assert.deepEqual(orderCalls(mark), ['POST /api/vendors/orders', 'POST /api/vendors/orders/11/send']);
    const firstKey = calls.find((call) => call.path === '/api/vendors/orders' && call.method === 'POST' && calls.indexOf(call) >= mark).key;
    let stored = await slots();
    assert.equal(stored.length, 1);
    assert.equal(stored[0].key, `${SLOT_PREFIX}admin:${user.id}:2`, 'the slot is keyed by actor and vendor, not branch');
    assert.equal(stored[0].value.orderId, 11); assert.equal(stored[0].value.orderNo, 'QA-11');
    await lowerQty(2);
    mark = calls.length;
    await sendButton(2).click();
    await page.getByText('No items yet.', { exact: true }).waitFor();
    assert.deepEqual(orderCalls(mark), ['GET /api/vendors/orders/11', 'POST /api/vendors/orders/11/cancel', 'POST /api/vendors/orders', 'POST /api/vendors/orders/12/send'],
        'the stale draft is cancelled before the edited cart is created');
    const resent = calls.slice(mark);
    assert.equal(resent.find((call) => call.path.endsWith('/11/cancel')).body.remarks, 'Superseded by edited cart before sending');
    const secondCreate = resent.find((call) => call.path === '/api/vendors/orders');
    assert.deepEqual(secondCreate.body, { vendor_id: 2, items: [{ product_id: 3, quantity: 2 }], branch_id: '5' }, 'the send posts the branch chosen before revalidation');
    assert.notEqual(secondCreate.key, firstKey, 'the edited cart uses a new request identity');
    assert.deepEqual([orders.get(11).status, orders.get(12).status], ['cancelled_by_manager', 'sent_to_vendor'], 'only one order stays open');
    assert.deepEqual(await slots(), [], 'a confirmed send removes the slot');
    report.checks.push('409 → edit → resend cancels draft 11 before creating 12', 'one non-cancelled order remains');

    // BUGF-01 case 2: send times out, an unedited retry sends the same draft without creating another.
    await openCart(2);
    plan.send.push('timeout');
    mark = calls.length;
    await sendButton(2).click();
    await waitForLostResponse(2);
    assert.deepEqual(orderCalls(mark), ['POST /api/vendors/orders', 'POST /api/vendors/orders/13/send']);
    assert.equal((await slots())[0]?.value.orderId, 13);
    mark = calls.length;
    await sendButton(2).click();
    await page.getByText('No items yet.', { exact: true }).waitFor();
    assert.deepEqual(orderCalls(mark), ['POST /api/vendors/orders/13/send'], 'no second create; send retried with order 13');
    assert.equal(orders.get(13).status, 'sent_to_vendor');
    report.checks.push('timed-out send retries order 13 without a second create');

    // BUGF-01 case 3: the stale draft's cancel returns 409 → no new create, and the toast names the existing order.
    await openCart(3);
    mark = calls.length;
    await failSendWithCapacity(3);
    assert.deepEqual(orderCalls(mark), ['POST /api/vendors/orders', 'POST /api/vendors/orders/14/send']);
    await lowerQty(2);
    plan.cancel.push('conflict');
    mark = calls.length;
    await sendButton(2).click();
    await page.getByText('Order QA-14 was already submitted.', { exact: false }).first().waitFor();
    await sendButton(2).and(page.locator(':not([disabled])')).waitFor();
    assert.deepEqual(orderCalls(mark), ['GET /api/vendors/orders/14', 'POST /api/vendors/orders/14/cancel'], 'no create after a 409 cancel');
    assert.equal(await drawer().getByText('Catalog Ring', { exact: true }).count(), 1, 'the edited cart is kept for review');
    report.checks.push('cancel 409 creates nothing and names order QA-14');

    // BUGF-01: Clear all cancels the stored draft.
    await openCart(3);
    mark = calls.length;
    await failSendWithCapacity(3);
    assert.deepEqual(orderCalls(mark), ['POST /api/vendors/orders', 'POST /api/vendors/orders/15/send']);
    mark = calls.length;
    await drawer().getByRole('button', { name: 'Clear all', exact: true }).click();
    await page.getByText('No items yet.', { exact: true }).waitFor();
    assert.deepEqual(orderCalls(mark), ['GET /api/vendors/orders/15', 'POST /api/vendors/orders/15/cancel']);
    assert.equal(calls.slice(mark).find((call) => call.path.endsWith('/15/cancel')).body.remarks, 'Cart cleared before sending');
    assert.equal(orders.get(15).status, 'cancelled_by_manager');
    assert.deepEqual(await slots(), []);
    report.checks.push('Clear all cancels draft 15');

    // BUGF-01: removing the vendor's last line cancels the stored draft.
    await openCart(3);
    mark = calls.length;
    await failSendWithCapacity(3);
    assert.deepEqual(orderCalls(mark), ['POST /api/vendors/orders', 'POST /api/vendors/orders/16/send']);
    mark = calls.length;
    await drawer().getByRole('button', { name: 'Remove Catalog Ring', exact: true }).click();
    await page.getByText('No items yet.', { exact: true }).waitFor();
    assert.deepEqual(orderCalls(mark), ['GET /api/vendors/orders/16', 'POST /api/vendors/orders/16/cancel']);
    assert.equal(calls.slice(mark).find((call) => call.path.endsWith('/16/cancel')).body.remarks, 'Removed from cart before sending');
    assert.deepEqual(await slots(), []);
    report.checks.push('removing the last line cancels draft 16');

    /* BUGF-01 + U177: a create whose response was lost is settled by asking
       GET /vendors/orders/requests/:key, never by replaying the create, and its
       draft is cancelled before the edited cart is created. */
    await openCart(3);
    plan.loseCreateResponse = true;
    mark = calls.length;
    await sendButton(3).click();
    await waitForLostResponse(3);
    const lostKey = calls.slice(mark).find((call) => call.path === '/api/vendors/orders').key;
    stored = await slots();
    assert.equal(stored[0]?.value.uncertain, true); assert.equal(stored[0]?.value.orderId, undefined);
    assert.equal(orders.get(17).status, 'draft_cart', 'the fixture committed order 17 before losing the response');
    await lowerQty(2);
    mark = calls.length;
    await sendButton(2).click();
    await page.getByText('No items yet.', { exact: true }).waitFor();
    assert.deepEqual(orderCalls(mark), [`GET /api/vendors/orders/requests/${encodeURIComponent(lostKey)}`, 'GET /api/vendors/orders/17',
        'POST /api/vendors/orders/17/cancel', 'POST /api/vendors/orders', 'POST /api/vendors/orders/18/send']);
    const settled = calls.slice(mark).filter((call) => ORDER_CALL.test(call.path));
    assert.equal(settled.filter((call) => call.method === 'POST' && call.key === lostKey).length, 0, 'the lost create is never replayed');
    const fresh = settled[3];
    assert.notEqual(fresh.key, lostKey); assert.deepEqual(fresh.body.items, [{ product_id: 3, quantity: 2 }]);
    assert.deepEqual([orders.get(17).status, orders.get(18).status], ['cancelled_by_manager', 'sent_to_vendor']);
    report.checks.push('lost create response is looked up by its key (never replayed), its draft 17 cancelled, then order 18 sent');

    // RCPT-19: cancelling an order elsewhere refreshes the cached norm allowance on reopen.
    allowance = 10;
    await page.goto(`${base}/stock/norms/gold-plain`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await openNormDrawer();
    await page.getByRole('definition').filter({ hasText: /^10 pcs$/ }).waitFor();
    // The drawer's X is also labelled Close; use the footer action.
    // U084: the norm drawer's title is 'Order from norm · <product> <slab>'.
    await page.getByRole('dialog', { name: /^Order from norm · / }).getByRole('button', { name: 'Close', exact: true }).last().click();
    await page.evaluate(() => { history.pushState({}, '', '/vendors/orders/90'); dispatchEvent(new PopStateEvent('popstate')); });
    await page.getByRole('button', { name: 'Cancel order', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel order', exact: true }).click();
    await page.getByText('Order updated.', { exact: true }).first().waitFor();
    assert.equal(allowance, 15);
    const capacityBefore = count('/api/vendors/orders/capacity/norms/7/vendors');
    await page.evaluate(() => history.back());
    await openNormDrawer();
    await page.getByRole('definition').filter({ hasText: /^15 pcs$/ }).waitFor();
    assert.ok(count('/api/vendors/orders/capacity/norms/7/vendors') > capacityBefore, 'the reopened drawer refetched instead of serving the 60s cache');
    report.checks.push('order cancel invalidates norm-options; reopened drawer shows allowance 15 from a new request');

    assert.deepEqual(report.errors, []);
    assert.deepEqual(report.unexpectedWrites, [], 'only the order writes this fixture answers, plus the live-events ticket');
} catch (error) {
    report.errors.push(error.message);
    report.recentCalls = calls.slice(-25).map((call) => `${call.method} ${call.path}`);
    if (page && evidence) await page.screenshot({ path: path.join(evidence, 'cart-send-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    if (evidence) { await fs.mkdir(evidence, { recursive: true }); await fs.writeFile(path.join(evidence, 'cart-send-browser.json'), JSON.stringify(report, null, 2)); }
    await browser.close();
}
console.log(JSON.stringify(report, null, 2));
