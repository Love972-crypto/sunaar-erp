/* Bill payment-document regression. Every API request is intercepted and
 * mutations are rejected; no live financial data is read or changed. */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const base = process.env.CUSTOMER_BROWSER_URL || 'http://127.0.0.1:5173';
const output = path.join(process.env.CUSTOMER_BROWSER_OUTPUT || os.tmpdir(), 'customer-payment-documents');
const user = { id: 999991, role: 'super_admin', account_type: 'admin', name: 'Fixture operator', branch_ids: [25] };
const customerId = '25/preview', billId = '2026/25/PREVIEW';
const modes = ['cash','cc','cheque','cn','neft','upi','app','adv','bok','gep','sls','credit','coa','grn','ibt','sep'];
const unknownModes = Object.fromEntries(modes.map((key) => [key, null]));
const bill = { unique_bill_id: billId, invoice_no: 'PREVIEW', bill_first_date: '2026-09-10', branch_code: 'PREVIEW', gross_amt: 240000, return_amt: 0, net_amt: 240000, cash: 240000 };
const documents = Array.from({ length: 16 }, (_, index) => ({
    ...unknownModes, row_key: `row-${index + 1}`, doc_id: `DOC-${index + 1}`, rownumber: index + 1,
    invoice_date: '2026-09-10', unique_bill_id: billId, invoice_no: 'PREVIEW', branch_code: 'PREVIEW',
    invoice_amt: index === 15 ? '-250.50' : '123456.78', cash: '120000.00', upi: '4000.25', cn: '-99.50', neft: '0.00',
    rso_name: 'Fixture RSO', rso_emp_code: 100, synced_at: '2026-09-11T05:00:00Z',
}));
documents[1] = { ...documents[1], ...unknownModes, rownumber: null, invoice_amt: null, synced_at: null };
documents[2] = { ...documents[2], ...Object.fromEntries(modes.map((key) => [key, '0.00'])), invoice_amt: '0.00' };
const profile = { identity: { unique_customer_id: customerId, branch_id: 25, customer_id: 'preview', customer_name: 'Payment Document Preview', branch_code: 'PREVIEW' }, lifetime: { total_bills: 1, lifetime_gross: 240000, lifetime_return: 0, lifetime_net: 240000 }, occasions: {}, bills: [bill], category_mix: [], kitty: { accounts: [], summary: {}, coverage: {} }, activity: [], related_records: { orders: [] }, source_quality: { warnings: [] } };

(async () => {
    await fs.mkdir(output, { recursive: true });
    const browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' });
    const context = await browser.newContext({ viewport: { width: 360, height: 900 }, reducedMotion: 'reduce' });
    await context.addInitScript((value) => {
        localStorage.setItem('sunaar.token', 'synthetic-browser-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(value));
    }, user);
    const page = await context.newPage();
    const requests = [], errors = [], evidence = [], interactions = [];
    let mode = 'normal', releaseLoading;
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/api/**', async (route) => {
        const request = route.request(), url = new URL(request.url());
        if (!url.pathname.startsWith('/api/')) return route.continue();
        assert.equal(request.method(), 'GET', 'Financial browser fixtures must never write');
        let data = { rows: [], items: [], total: 0, count: 0, counts: {} };
        if (url.pathname === '/api/auth/me') data = { user };
        if (url.pathname.startsWith('/api/crm/customer-overview/')) data = profile;
        if (url.pathname === '/api/crm/customer-bill-items') data = { rows: [], pagination: { page: 1, perPage: 15, total: 0, pages: 0 } };
        if (url.pathname === '/api/crm/customer-bill-payments') {
            assert.equal(url.searchParams.get('customerId'), customerId);
            assert.equal(url.searchParams.get('billId'), billId);
            assert.equal(url.searchParams.has('perPage'), false);
            const current = Number(url.searchParams.get('page'));
            requests.push({ customerId: url.searchParams.get('customerId'), billId: url.searchParams.get('billId'), page: current });
            if (mode === 'loading') await new Promise((resolve) => { releaseLoading = resolve; });
            if (mode === 'error') return route.fulfill({ status: 503, json: { message: 'Fixture payment source unavailable' } });
            data = { rows: mode === 'empty' ? [] : documents.slice((current - 1) * 15, current * 15), pagination: { page: current, perPage: 15, total: mode === 'empty' ? 0 : 16, pages: mode === 'empty' ? 0 : 2 }, definitions: { amount_basis: 'Signed source invoice value is not a receipt total.', ledger_basis: 'Verified customer and bill payment documents.' } };
        }
        return route.fulfill({ status: 200, json: data });
    });
    const visible = (locator) => locator.filter({ visible: true }).first();
    const paymentTable = page.locator('.customer360-payment-documents');
    const openBill = async () => {
        await page.goto(`${base}/crm/customer/${customerId}`);
        await page.getByRole('button', { name: 'Purchases', exact: true }).click();
        await page.getByRole('button', { name: 'Show bill PREVIEW items and payments', exact: true }).click();
        await page.getByRole('button', { name: 'Payment documents', exact: true }).waitFor();
    };
    const geometry = async (name, width) => {
        await page.evaluate(() => document.fonts.ready);
        const result = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth, font: getComputedStyle(document.body).fontFamily, buttons: [...document.querySelectorAll('.customer360-workspace .app-button')].filter((element) => element.getClientRects().length).map((element) => ({ label: element.getAttribute('aria-label') || element.textContent.trim(), height: element.getBoundingClientRect().height })) }));
        assert.ok(result.scroll <= width + 1, `${name} overflow at ${width}: ${result.scroll}`);
        assert.match(result.font, /Oswald/);
        if (width < 768) assert.ok(result.buttons.every((button) => button.height >= 43.5), `Short mobile targets: ${JSON.stringify(result.buttons.filter((button) => button.height < 43.5))}`);
        if (width < 768 && name === 'documents') {
            const mobileField = await paymentTable.locator('.mobile-data-card__row').first().evaluate((element) => ({
                labelBottom: element.querySelector('dt').getBoundingClientRect().bottom,
                valueTop: element.querySelector('dd').getBoundingClientRect().top,
            }));
            assert.ok(mobileField.valueTop >= mobileField.labelBottom, 'Mobile document labels and values stack without squeezing amounts');
        }
        await page.screenshot({ path: path.join(output, `${name}-${width}.png`), fullPage: false });
        evidence.push({ name, ...result });
    };
    try {
        for (const width of [360, 390, 430, 768, 1024, 1280, 1440]) {
            await page.setViewportSize({ width, height: 900 });
            const before = requests.length;
            await openBill();
            assert.equal(requests.length, before, 'Expanding a bill must not eagerly request payment documents');
            const disclosure = page.getByRole('button', { name: 'Payment documents', exact: true });
            assert.equal(await disclosure.getAttribute('aria-expanded'), 'false');
            if (width === 360) mode = 'loading';
            await disclosure.click();
            if (width === 360) {
                await paymentTable.locator('.table-skeleton, .app-data-table__mobile-skeleton').filter({ visible: true }).first().waitFor();
                assert.equal(await page.getByRole('button', { name: 'Purchases', exact: true }).isEnabled(), true, 'Lazy document loading must preserve profile controls');
                await geometry('loading', width);
                mode = 'normal';
                releaseLoading();
            }
            await visible(paymentTable.getByText('DOC-1', { exact: true }).or(paymentTable.getByText('Document DOC-1', { exact: true }))).waitFor();
            assert.equal(await paymentTable.getByRole('button', { name: /^Show document .* payment modes$/ }).count(), 15, 'Document pages contain the fixed 15 rows');
            await paymentTable.scrollIntoViewIfNeeded();
            await geometry('documents', width);
            await paymentTable.getByRole('button', { name: 'Show document DOC-1 payment modes', exact: true }).click();
            const details = paymentTable.locator('.customer360-detail').filter({ visible: true }).first();
            await details.getByRole('heading', { name: 'Payment mode amounts', exact: true }).waitFor();
            assert.equal(await details.locator('.customer360-fact').count(), 24, 'All document facts and 16 mode amounts remain available');
            assert.ok((await details.innerText()).includes('₹1,23,456.78'));
            assert.ok((await details.innerText()).includes('-₹99.50'));
            assert.ok((await details.innerText()).includes('₹0.00'));
            assert.ok((await details.innerText()).includes('Not available'));
            await geometry('mode-details', width);
            const pager = page.getByRole('navigation', { name: 'Payment documents pagination', exact: true });
            await pager.getByRole('button', { name: 'Next page', exact: true }).click();
            await paymentTable.getByRole('button', { name: 'Show document DOC-16 payment modes', exact: true }).waitFor();
            assert.match(await pager.innerText(), /Page 2/);
            assert.equal(requests.at(-1).page, 2);
            await paymentTable.getByRole('button', { name: 'Show document DOC-16 payment modes', exact: true }).click();
            await visible(paymentTable.getByText('-₹250.50', { exact: true })).waitFor();
            await geometry('second-page', width);
            await page.getByRole('button', { name: 'Hide payment documents', exact: true }).click();
            assert.equal(await paymentTable.count(), 0);
        }
        interactions.push('Lazy disclosure, exact bill/customer parameters, 15-row pagination, negative source values, all 16 full-precision mode details and responsive geometry at seven widths');
        mode = 'error';
        await openBill();
        await page.getByRole('button', { name: 'Payment documents', exact: true }).click();
        await paymentTable.getByRole('button', { name: 'Try again', exact: true }).waitFor();
        const errorHeight = await paymentTable.locator('.app-data-table__content').evaluate((element) => element.getBoundingClientRect().height);
        assert.equal(await paymentTable.getByRole('navigation', { name: 'Payment documents pagination' }).isVisible(), true);
        await geometry('error', 1440);
        mode = 'normal';
        await paymentTable.getByRole('button', { name: 'Try again', exact: true }).click();
        await paymentTable.getByRole('button', { name: 'Show document DOC-2 payment modes', exact: true }).click();
        const unknown = paymentTable.locator('.customer360-detail').filter({ visible: true }).first();
        assert.ok((await unknown.innerText()).includes('Not available'));
        assert.equal((await unknown.innerText()).includes('₹0.00'), false, 'Unknown amounts must not be rendered as zero');
        assert.ok((await paymentTable.innerText()).includes('No mode amounts reported'));
        assert.ok((await paymentTable.innerText()).includes('Reported modes are zero'), 'Known zero and unknown mode rows remain distinct');
        interactions.push('Source failure retains the local table/footer, retry recovers, null amounts remain unknown while explicit zero stays zero');
        mode = 'empty';
        await openBill();
        await page.getByRole('button', { name: 'Payment documents', exact: true }).click();
        await visible(paymentTable.getByText('No linked payment documents', { exact: true })).waitFor();
        assert.ok((await paymentTable.innerText()).includes('This does not confirm zero payment.'));
        const emptyHeight = await paymentTable.locator('.app-data-table__content').evaluate((element) => element.getBoundingClientRect().height);
        assert.ok(Math.abs(emptyHeight - errorHeight) <= 1, `Error/empty table frame changed ${errorHeight}/${emptyHeight}`);
        await geometry('empty', 1440);
        interactions.push('Empty evidence is described as unavailable, never zero payment; error/empty share the stable table frame');
        assert.deepEqual(errors, []);
        await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({ passed: true, interactions, evidence, requests, errors }, null, 2));
        console.log(JSON.stringify({ passed: true, widths: 7, interactions, requests: requests.length, output }, null, 2));
    } catch (error) {
        await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: true });
        await fs.writeFile(path.join(output, 'failure.txt'), `${error.stack}\n${JSON.stringify(errors)}\n${await page.locator('body').innerText()}`);
        throw error;
    } finally { await context.close(); await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
