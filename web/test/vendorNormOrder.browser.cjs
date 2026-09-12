/* Synthetic ordering checks; no API request is allowed to reach a live server. */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || '../../tools/training-video/node_modules/playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const base = process.env.STOCK_BROWSER_URL || 'http://127.0.0.1:5173';
const output = path.join(os.tmpdir(), 'sunaar-vendor-order-check');
const product = { id: 501, vendor_id: 9, vendor_name: 'Preview Vendor', name: 'BABY BANGLE', master_category: 'gold-plain', status: 'approved', vendor_tag_id: 'PV-501', stock_pcs: 20, net_weight: 4, gross_weight: 4.2 };
const branch = { id: 25, code: 'CHK', name: 'Preview Showroom', is_active: true };

(async () => {
    await fs.mkdir(output, { recursive: true });
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    const evidence = [];
    try {
        for (const role of ['super_admin', 'manager', 'floor_manager']) {
            const context = await browser.newContext({ viewport: { width: 390, height: 900 }, reducedMotion: 'reduce' });
            const user = { id: 999991, role, account_type: 'admin', name: 'Order Preview', branch_ids: [25] };
            await context.addInitScript(({ user, product }) => {
                localStorage.setItem('sunaar.token', 'synthetic-order-test');
                localStorage.setItem('sunaar.user', JSON.stringify(user));
                localStorage.setItem('sunaar.vendor.cart.v1', JSON.stringify({ 501: { product, qty: 1 } }));
            }, { user, product });
            const page = await context.newPage();
            const errors = [];
            let creates = 0, sends = 0, blocked = true, sendFails = true;
            let order = { id: 701, order_no: 'PREVIEW-701', status: 'draft_cart' };
            page.on('pageerror', (error) => errors.push(error.message));
            await page.route('**/api/**', async (route) => {
                const url = new URL(route.request().url());
                if (!url.pathname.startsWith('/api/')) return route.continue();
                let data = { data: [], rows: [], items: [], counts: {}, count: 0, total: 0 };
                if (url.pathname === '/api/auth/me') data = { user };
                if (url.pathname === '/api/vendors/lookup') data = { data: [{ id: 9, vendor_name: product.vendor_name, main_categories: ['gold-plain'], is_active: true }] };
                if (url.pathname === '/api/vendors/products') data = { data: [product], pagination: { page: 1, pages: 1, total: 1, perPage: 15 } };
                if (url.pathname === '/api/org/branches/lookup') data = { branches: [branch] };
                if (url.pathname === '/api/vendors/orders/capacity') {
                    const body = route.request().postDataJSON();
                    assert.equal(String(body.branch_id), '25', 'branch context must be validated');
                    data = { data: { covered: true, allowed: !blocked, snapshotDate: '2026-09-11', items: [{ product_id: 501, requestedQuantity: 1, maxQuantity: blocked ? 0 : 3, normPcs: 12, actualPcs: 7, committedPcs: 2, availablePcs: 3, reason: blocked ? 'Norm capacity exhausted' : null }] } };
                }
                if (url.pathname === '/api/vendors/orders' && route.request().method() === 'POST') {
                    creates += 1;
                    assert.equal(String(route.request().postDataJSON().branch_id), '25');
                    data = { data: order };
                }
                if (url.pathname === '/api/vendors/orders/701') data = { data: order };
                if (url.pathname === '/api/vendors/orders/701/send') {
                    sends += 1;
                    if (sendFails) return route.fulfill({ status: 503, json: { message: 'Synthetic send failure; draft is retained.' } });
                    order = { ...order, status: role === 'super_admin' ? 'sent_to_vendor' : 'pending_approval' };
                    data = { data: order };
                }
                return route.fulfill({ status: 200, json: data });
            });
            await page.goto(`${base}/vendors/products?master_category=gold-plain&product_name=BABY+BANGLE&norm_source=product&norm_product_id=3&branch_id=999&norm_date=2026-09-11`);
            await page.getByRole('button', { name: /Review cart/ }).click();
            const drawer = page.getByRole('dialog', { name: 'Your cart', exact: true });
            const send = drawer.getByRole('button', { name: role === 'super_admin' ? /Send order \(/ : /Submit for approval \(/ });
            await drawer.getByText('Can order: 0 pcs', { exact: true }).waitFor();
            assert.equal(await send.isDisabled(), true);
            assert.equal(creates, 0);
            blocked = false;
            await drawer.getByRole('button', { name: 'Keep shopping', exact: true }).click();
            await page.getByRole('button', { name: /Review cart/ }).click();
            await drawer.getByText('Can order: 3 pcs', { exact: true }).waitFor();
            await send.click();
            await drawer.getByRole('button', { name: 'Open saved draft', exact: true }).waitFor();
            assert.equal(creates, 1);
            sendFails = false;
            await send.click();
            await drawer.getByText('No items yet.', { exact: true }).waitFor();
            assert.equal(creates, 1, 'retry must reuse the original draft');
            assert.equal(sends, 2);
            assert.deepEqual(errors, []);
            evidence.push({ role, creates, sends, result: order.status, errors });
            await context.close();
        }
        await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({ passed: true, evidence }, null, 2));
        console.log(JSON.stringify({ passed: true, output, roles: evidence.length }));
    } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
