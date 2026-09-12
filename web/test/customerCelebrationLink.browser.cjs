/* Isolated browser fixtures only. Every API request is intercepted; simulated
   status/remark saves never reach the ERP or its database. */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');

const base = process.env.CUSTOMER_BROWSER_URL || 'http://127.0.0.1:5173';
const output = path.join(process.env.CUSTOMER_BROWSER_OUTPUT || os.tmpdir(), 'celebration-links');
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const year = today.slice(0, 4);
const user = { id: 999991, role: 'super_admin', account_type: 'admin', name: 'Fixture operator', branch_ids: [25] };
const customer = { branch_id: 25, customer_id: 'preview', customer_name: 'Occasion Preview Customer', branch_code: 'PREVIEW', mobile: '9000000001', birthday: `1990${today.slice(4)}`, anniversary: `2010${today.slice(4)}` };
const row = { ...customer, showroom_code: 'PREVIEW', celebration_date: today, celebration_md: 'Fixture day', occasions: [{ type: 'birthday', date: 'Fixture day', turning: 36 }, { type: 'anniversary', date: 'Fixture day', turning: 16 }], call_status: 'pending', celebrated: false, has_photo: false, notes: '', rso_name: 'Fixture RSO', rso_emp_code: 100 };

(async () => {
    await fs.mkdir(output, { recursive: true });
    const browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' });
    const context = await browser.newContext({ viewport: { width: 360, height: 900 }, reducedMotion: 'reduce' });
    await context.addInitScript((value) => {
        localStorage.setItem('sunaar.token', 'synthetic-browser-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(value));
    }, user);
    const page = await context.newPage();
    const errors = [];
    const loadFailures = [];
    const saves = [];
    const evidence = [];
    let failSave = false;
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('requestfailed', (request) => loadFailures.push({ url: request.url(), error: request.failure()?.errorText }));
    await page.route('**/api/**', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/api/')) return route.continue();
        if (request.method() !== 'GET') {
            assert.equal(request.method(), 'PATCH');
            assert.equal(url.pathname, '/api/crm/celebrations');
            const body = request.postDataJSON();
            assert.equal(body.branchId, 25);
            assert.equal(body.custId, 'preview');
            assert.equal(body.celebrationDate, today);
            saves.push(body);
            if (failSave) return route.fulfill({ status: 503, json: { message: 'Fixture save unavailable' } });
            Object.assign(row, { call_status: body.call_status, notes: body.notes, celebrated: body.celebrated });
            return route.fulfill({ status: 200, json: { ok: true } });
        }
        let data = { rows: [], items: [], total: 0, count: 0, kpis: {}, byShowroom: [], byRso: [] };
        if (url.pathname === '/api/auth/me') data = { user };
        if (url.pathname.startsWith('/api/crm/customer-overview/')) data = {
            identity: customer, lifetime: { total_bills: 0, bills_with_return: 0, bills_fully_returned: 0, lifetime_gross: 0, lifetime_return: 0, lifetime_net: 0 },
            occasions: { birthday: customer.birthday, anniversary: customer.anniversary },
            bills: [], category_mix: [], kitty: { accounts: [], summary: {}, coverage: {} },
            related_records: { orders: [] }, source_quality: { warnings: [] },
            activity: row.notes ? [{ id: 'celebration:fixture', label: 'Celebration call', occurred_at: `${today}T05:00:00Z`, status: row.call_status, remark: row.notes, actor_name: 'Fixture operator' }] : [],
        };
        if (url.pathname === '/api/crm/celebrations' || url.pathname === '/api/crm/celebrations/report') {
            assert.equal(url.searchParams.get('branchId'), '25');
            assert.equal(url.searchParams.get('custId'), 'preview', 'Every customer-context list/report request keeps exact identity');
        }
        if (url.pathname === '/api/crm/celebrations') data = { rows: [row], total: 1, page: 1, perPage: 15, year: Number(year), kpis: { total: 1, wished: row.call_status === 'wished' ? 1 : 0, pending: row.call_status === 'pending' ? 1 : 0, celebrated: 0 } };
        if (url.pathname === '/api/crm/celebrations/filter-options') data = { showrooms: [{ branch_id: 25, showroom_code: 'PREVIEW' }], rsos: [{ branch_id: 25, rso_emp_code: 100, rso_name: 'Fixture RSO' }], hasUnassigned: false };
        if (url.pathname === '/api/crm/celebrations/issues') data = { ...data, totals: { affected: 0, flagged: 0, corrected: 0 } };
        await route.fulfill({ status: 200, json: data });
    });
    const check = async (name, width) => {
        await page.evaluate(() => document.fonts.ready);
        const measure = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth, font: getComputedStyle(document.body).fontFamily }));
        assert.ok(measure.scroll <= width + 1, `${name}: page overflow ${measure.scroll}/${width}`);
        assert.match(measure.font, /Oswald/);
        if (name === 'register') {
            assert.equal(await page.getByText('Celebrations Done — showroom-wise', { exact: true }).count(), 0,
                'A customer call opens the focused register without general management reports');
            if (width <= 760) {
                const customerCell = await page.locator('.celeb-customer-cell').boundingBox();
                const rowBox = await page.locator('.sov-table--celebs .sov-tr').filter({ has: page.locator('.celeb-customer-cell') }).boundingBox();
                const control = await page.getByRole('combobox', { name: 'Call status', exact: true }).boundingBox();
                assert.ok(customerCell.width >= rowBox.width * 0.8, 'Customer identity has a full mobile row');
                assert.ok(control.width >= 120 && control.height >= 44, 'Call status stays readable and touchable');
                const phone = await page.locator('.celeb-customer-cell .celeb-tel').boundingBox();
                assert.ok(phone.height >= 44, 'Customer phone has a touch target');
            }
        }
        const screenshot = path.join(output, `${name}-${width}.png`);
        await page.screenshot({ path: screenshot, fullPage: true });
        evidence.push({ name, ...measure, screenshot });
    };
    try {
        for (const width of [360, 390, 430, 768, 1024, 1280, 1440]) {
            await page.setViewportSize({ width, height: 900 });
            await page.goto(`${base}/crm/customer/25/preview`);
            await page.getByRole('link', { name: 'Birthday / Anniversary Calls', exact: true }).click();
            await page.getByRole('table', { name: 'Celebrations', exact: true }).waitFor();
            const url = new URL(page.url());
            assert.equal(url.searchParams.get('custId'), 'preview');
            assert.equal(url.searchParams.get('from'), `${year}-01-01`);
            assert.equal(url.searchParams.get('to'), `${year}-12-31`);
            await check('register', width);
            await page.getByRole('button', { name: 'Celebrate', exact: true }).click();
            const drawer = page.getByRole('dialog', { name: 'Celebrate', exact: true });
            await drawer.waitFor();
            const notes = drawer.getByRole('textbox', { name: 'Notes (optional)', exact: true });
            await check('notes', width);
            if (width === 360) {
                await notes.fill('Fixture birthday and anniversary follow-up');
                failSave = true;
                await drawer.getByRole('button', { name: 'Save', exact: true }).click();
                await page.getByText('Fixture save unavailable', { exact: true }).waitFor();
                assert.equal(await notes.inputValue(), 'Fixture birthday and anniversary follow-up');
                failSave = false;
                await drawer.getByRole('button', { name: 'Save', exact: true }).click();
                await drawer.waitFor({ state: 'hidden' });
                const status = page.getByRole('combobox', { name: 'Call status', exact: true });
                await status.click();
                await page.getByRole('option', { name: 'No answer', exact: true }).click();
                await page.waitForFunction(() => document.querySelector('[data-status="no_answer"]'));
            } else {
                await drawer.getByRole('button', { name: 'Cancel', exact: true }).click();
                await drawer.waitFor({ state: 'hidden' });
            }
            await page.getByRole('button', { name: 'Back to Customer 360', exact: true }).click();
            await page.getByRole('button', { name: 'Call History', exact: true }).click();
            await page.getByText('Fixture birthday and anniversary follow-up', { exact: true }).filter({ visible: true }).waitFor();
        }
        assert.equal(saves.length, 3, 'One failed save, one notes save and one outcome update are mocked');
        assert.deepEqual(errors, []);
        await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({ passed: true, evidence, simulatedSaves: saves.length, errors }, null, 2));
        console.log(JSON.stringify({ passed: true, screenshots: evidence.length, widths: 7, simulatedSaves: saves.length, output }));
    } catch (error) {
        await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: true });
        console.error(JSON.stringify({ error: error.stack, url: page.url(), errors, loadFailures, body: (await page.locator('body').innerText()).slice(0, 2500) }));
        throw error;
    } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
