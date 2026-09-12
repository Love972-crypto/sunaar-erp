/* Synthetic UI verification only. All API requests are intercepted. */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || '../../tools/training-video/node_modules/playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const base = process.env.STOCK_BROWSER_URL || 'http://127.0.0.1:5173';
const output = path.join(os.tmpdir(), 'sunaar-vendor-receipt-check');
const user = { id: 999991, role: 'super_admin', account_type: 'admin', name: 'Receipt Preview', branch_ids: [25] };
const branch = { id: 25, code: 'CHK', name: 'Preview Showroom', is_active: true };
const initial = { id: 701, order_no: 'PREVIEW-701', vendor_id: 9, vendor_name: 'Preview Vendor', branch_id: 25,
    branch_code: 'CHK', branch_name: branch.name, status: 'completed', status_display: 'Completed',
    completed_at: '2026-09-11T08:00:00Z', items: [{ id: 801, product_id: 501, name: 'BABY BANGLE', vendor_tag_id: 'PV-501', quantity: 2, net_weight: 4, gross_weight: 4.2, master_category: 'gold-plain' }] };

(async () => {
    await fs.mkdir(output, { recursive: true });
    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    const context = await browser.newContext({ viewport: { width: 360, height: 900 }, reducedMotion: 'reduce' });
    await context.addInitScript((u) => { localStorage.setItem('sunaar.token', 'synthetic-receipt-test'); localStorage.setItem('sunaar.user', JSON.stringify(u)); }, user);
    const page = await context.newPage();
    const errors = [], requests = [], viewports = [];
    let order = structuredClone(initial), rejectReceipt = true;
    page.on('pageerror', (err) => errors.push(err.message));
    await page.route('**/api/**', async (route) => {
        const pathname = new URL(route.request().url()).pathname;
        if (!pathname.startsWith('/api/')) return route.continue();
        const method = route.request().method();
        requests.push({ pathname, method });
        let data = { data: [], rows: [], items: [], counts: {}, count: 0, total: 0 };
        if (pathname === '/api/auth/me') data = { user };
        if (pathname === '/api/vendors/orders/701') data = { data: order };
        if (pathname === '/api/vendors/orders/701/timeline') data = { data: [] };
        if (pathname === '/api/org/branches/lookup') data = { branches: [branch] };
        if (pathname === '/api/vendors/orders/701/verify-stock-receipt') {
            const body = route.request().postDataJSON();
            assert.deepEqual(body.items, [{ order_item_id: 801, tag_ids: ['RECEIVED-01', 'RECEIVED-02'] }]);
            if (rejectReceipt) return route.fulfill({ status: 409, json: { message: 'One tag is not present in the current showroom snapshot.' } });
            order = { ...order, stock_receipt_verified_at: '2026-09-11T10:00:00Z', stock_receipt_evidence: { items: [{ orderItemId: 801, tagIds: body.items[0].tag_ids }] } };
            data = { data: order };
        }
        if (pathname === '/api/vendors/orders/701/assign-branch') {
            const body = route.request().postDataJSON();
            assert.equal(String(body.branch_id), '25');
            assert.ok(body.reason.trim());
            order = { ...order, branch_id: 25, branch_code: 'CHK', branch_name: branch.name };
            data = { data: order };
        }
        return route.fulfill({ status: 200, json: data });
    });
    try {
        await page.goto(`${base}/vendors/orders/701`);
        await page.getByRole('button', { name: 'Verify stock receipt', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: 'Verify Stock Receipt · PREVIEW-701', exact: true });
        const tags = dialog.getByRole('textbox', { name: 'Stock tags for BABY BANGLE' });
        const verify = dialog.getByRole('button', { name: 'Verify 2 received pieces', exact: true });
        assert.equal(await verify.isDisabled(), true);
        await tags.fill('RECEIVED-01\nRECEIVED-01');
        assert.equal(await verify.isDisabled(), true);
        await dialog.getByText('Each stock tag can appear only once', { exact: false }).waitFor();
        await tags.fill('RECEIVED-01\nRECEIVED-02');
        for (const width of [360, 390, 430, 768, 1024, 1280, 1440]) {
            await page.setViewportSize({ width, height: 900 });
            await page.evaluate(() => document.fonts.ready);
            const measured = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth,
                drawerScroll: document.querySelector('.drawer.is-open .drawer-body').scrollWidth,
                drawerWidth: document.querySelector('.drawer.is-open .drawer-body').clientWidth }));
            assert.ok(measured.scrollWidth <= width + 1, `Page overflow ${width}`);
            assert.ok(measured.drawerScroll <= measured.drawerWidth + 1, `Drawer overflow ${width}`);
            viewports.push(measured);
            if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `receipt-${width}.png`), fullPage: true });
        }
        await verify.click();
        await dialog.getByText('One tag is not present', { exact: false }).waitFor();
        assert.equal(await tags.inputValue(), 'RECEIVED-01\nRECEIVED-02');
        rejectReceipt = false;
        await verify.click();
        await page.getByText('Stock Receipt Verified', { exact: true }).waitFor();
        order = { ...initial, branch_id: null, branch_code: null, branch_name: null };
        await page.reload();
        await page.getByRole('button', { name: 'Assign order showroom', exact: true }).click();
        const assignment = page.getByRole('dialog', { name: 'Assign Order Showroom · PREVIEW-701', exact: true });
        await assignment.getByRole('combobox', { name: 'Receiving showroom', exact: false }).click();
        await page.getByRole('option', { name: /CHK.*Preview Showroom/ }).click();
        await assignment.getByRole('textbox', { name: 'Assignment reason', exact: false }).fill('Original request belongs to CHK showroom.');
        await assignment.getByRole('button', { name: 'Assign showroom', exact: true }).click();
        await page.getByRole('button', { name: 'Verify stock receipt', exact: true }).waitFor();
        assert.deepEqual(errors, []);
        await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({ passed: true, viewports, requests, errors }, null, 2));
        console.log(JSON.stringify({ passed: true, output, viewports: viewports.length }));
    } catch (error) {
        await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: true });
        await fs.writeFile(path.join(output, 'failure.json'), JSON.stringify({ error: error.stack, errors, requests }, null, 2));
        throw error;
    } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
