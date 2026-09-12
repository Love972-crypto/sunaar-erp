/* Partial-save regression. All API requests and writes are synthetic fixtures;
 * no real customer, photo or celebration record is read or changed. */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const base = process.env.CUSTOMER_BROWSER_URL || 'http://127.0.0.1:5173';
const output = path.join(process.env.CUSTOMER_BROWSER_OUTPUT || os.tmpdir(), 'celebration-partial-save');
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const user = { id: 999991, role: 'super_admin', account_type: 'admin', name: 'Fixture operator', branch_ids: [25] };
const customer = { branch_id: 25, customer_id: 'preview', customer_name: 'Partial Save Preview', branch_code: 'PREVIEW', mobile: '9000000001', birthday: '1990-09-11', anniversary: '2010-09-11' };
const row = { ...customer, showroom_code: 'PREVIEW', celebration_date: today, celebration_md: 'Fixture day', occasions: [{ type: 'birthday', date: 'Fixture day', turning: 36 }, { type: 'anniversary', date: 'Fixture day', turning: 16 }], call_status: 'pending', celebrated: false, has_photo: false, notes: '', rso_name: 'Fixture RSO', rso_emp_code: 100 };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/ZfoAAAAASUVORK5CYII=', 'base64');

(async () => {
    await fs.mkdir(output, { recursive: true });
    const browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
    await context.addInitScript((value) => {
        localStorage.setItem('sunaar.token', 'synthetic-browser-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(value));
    }, user);
    const page = await context.newPage();
    const errors = [], writes = [], interactions = [];
    let profileReads = 0;
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/api/**', async (route) => {
        const request = route.request(), url = new URL(request.url());
        if (!url.pathname.startsWith('/api/')) return route.continue();
        if (request.method() !== 'GET') {
            if (url.pathname === '/api/crm/celebrations/correct-date') {
                assert.equal(request.method(), 'PATCH');
                const body = request.postDataJSON();
                assert.equal(body.branchId, 25);
                assert.equal(body.custId, 'preview');
                writes.push(body);
                if (body.field === 'anniversary') return route.fulfill({ status: 503, json: { message: 'Fixture anniversary correction failed' } });
                assert.equal(body.field, 'birthday');
                customer.birthday = body.value;
                row.birthday = body.value;
                return route.fulfill({ status: 200, json: { ok: true, field: 'birthday', value: body.value } });
            }
            if (url.pathname === '/api/crm/celebrations/photo') {
                assert.equal(request.method(), 'POST');
                assert.match(request.headers()['content-type'], /^multipart\/form-data;/);
                const multipart = request.postDataBuffer().toString('utf8');
                assert.match(multipart, /name="branchId"\r\n\r\n25/);
                assert.match(multipart, /name="custId"\r\n\r\npreview/);
                assert.match(multipart, /filename="fixture.png"/);
                writes.push({ kind: 'photo', branchId: 25, custId: 'preview' });
                Object.assign(row, { has_photo: true, celebrated: true, celebration_id: 9001 });
                return route.fulfill({ status: 200, json: { id: 9001, has_photo: true } });
            }
            assert.equal(url.pathname, '/api/crm/celebrations', 'Unexpected writes are never forwarded');
            assert.equal(request.method(), 'PATCH');
            const body = request.postDataJSON();
            assert.equal(body.branchId, 25);
            assert.equal(body.custId, 'preview');
            assert.equal(body.celebrationDate, today);
            writes.push(body);
            return route.fulfill({ status: 503, json: { message: 'Fixture notes update failed after photo upload' } });
        }
        let data = { rows: [], items: [], total: 0, count: 0, kpis: {}, byShowroom: [], byRso: [], totals: { affected: 0, flagged: 0, corrected: 0 } };
        if (url.pathname === '/api/auth/me') data = { user };
        if (url.pathname.startsWith('/api/crm/customer-overview/')) {
            profileReads += 1;
            data = { identity: customer, lifetime: { total_bills: 0, lifetime_gross: 0, lifetime_return: 0, lifetime_net: 0 }, occasions: { birthday: customer.birthday, anniversary: customer.anniversary }, bills: [], category_mix: [], kitty: { accounts: [], summary: {}, coverage: {} }, related_records: { orders: [] }, source_quality: { warnings: [] }, activity: row.has_photo ? [{ id: 'celebration:9001', kind: 'celebration', label: 'Celebration call', occurred_at: `${today}T05:00:00Z`, status: 'pending', remark: null, actor_name: 'Fixture operator' }] : [] };
        }
        if (url.pathname === '/api/crm/celebrations') {
            assert.equal(url.searchParams.get('branchId'), '25');
            assert.equal(url.searchParams.get('custId'), 'preview');
            data = { rows: [row], total: 1, page: 1, perPage: 15, year: Number(today.slice(0, 4)), kpis: { total: 1, wished: 0, pending: 1, celebrated: row.celebrated ? 1 : 0 } };
        }
        if (url.pathname === '/api/crm/celebrations/filter-options') data = { showrooms: [{ branch_id: 25, showroom_code: 'PREVIEW' }], rsos: [{ branch_id: 25, rso_emp_code: 100, rso_name: 'Fixture RSO' }], hasUnassigned: false };
        if (url.pathname === '/api/crm/celebrations/photo/9001') return route.fulfill({ status: 200, contentType: 'image/png', body: png });
        return route.fulfill({ status: 200, json: data });
    });
    const openCalls = async () => {
        await page.getByRole('link', { name: 'Birthday / Anniversary Calls', exact: true }).click();
        await page.getByRole('table', { name: 'Celebrations', exact: true }).waitFor();
    };
    const returnAndReadProfile = async () => {
        const response = page.waitForResponse((item) => new URL(item.url()).pathname.startsWith('/api/crm/customer-overview/'));
        await page.getByRole('button', { name: 'Back to Customer 360', exact: true }).click();
        const data = await (await response).json();
        await page.getByRole('link', { name: 'Birthday / Anniversary Calls', exact: true }).waitFor();
        return data;
    };
    try {
        await page.goto(`${base}/crm/customer/25/preview`);
        await openCalls();
        await page.getByRole('button', { name: 'Correct date', exact: true }).click();
        const dateDrawer = page.getByRole('dialog', { name: 'Correct dates', exact: true });
        const birthday = dateDrawer.getByLabel('Birthday', { exact: true });
        const anniversary = dateDrawer.getByLabel('Anniversary', { exact: true });
        await birthday.fill('1989-09-12');
        await anniversary.fill('2009-09-12');
        const beforeCorrection = profileReads;
        await dateDrawer.getByRole('button', { name: 'Save', exact: true }).click();
        await page.getByText('Fixture anniversary correction failed', { exact: true }).waitFor();
        assert.equal(await dateDrawer.isVisible(), true, 'Partial failure must keep the date editor open');
        assert.equal(await birthday.inputValue(), '1989-09-12');
        assert.equal(await anniversary.inputValue(), '2009-09-12');
        await page.screenshot({ path: path.join(output, 'date-partial-failure.png'), fullPage: true });
        await dateDrawer.getByRole('button', { name: 'Cancel', exact: true }).click();
        const correctedProfile = await returnAndReadProfile();
        assert.ok(profileReads > beforeCorrection, 'A partial correction must invalidate the cached profile');
        assert.equal(correctedProfile.occasions.birthday, '1989-09-12');
        assert.equal(correctedProfile.occasions.anniversary, '2010-09-11', 'The failed correction stays unsaved');
        assert.match(await page.locator('#customer360-dates').innerText(), /1989/);
        interactions.push('Birthday success then anniversary failure retains both drafts and refreshes the profile with only the persisted correction');

        await openCalls();
        await page.getByRole('button', { name: 'Celebrate', exact: true }).click();
        const photoDrawer = page.getByRole('dialog', { name: 'Celebrate', exact: true });
        const notes = photoDrawer.getByRole('textbox', { name: 'Notes (optional)', exact: true });
        await notes.fill('Pending note must remain in the draft');
        await photoDrawer.locator('input[type="file"]').setInputFiles({ name: 'fixture.png', mimeType: 'image/png', buffer: png });
        const beforePhoto = profileReads;
        await photoDrawer.getByRole('button', { name: 'Save', exact: true }).click();
        await page.getByText('Fixture notes update failed after photo upload', { exact: true }).waitFor();
        assert.equal(await photoDrawer.isVisible(), true, 'Partial photo save must keep the note editor open');
        assert.equal(await notes.inputValue(), 'Pending note must remain in the draft');
        assert.equal(await photoDrawer.getByRole('img', { name: 'Preview', exact: true }).isVisible(), true);
        assert.equal(await photoDrawer.getByRole('checkbox', { name: 'Mark as celebrated', exact: true }).isChecked(), true);
        await page.screenshot({ path: path.join(output, 'photo-partial-failure.png'), fullPage: true });
        await photoDrawer.getByRole('button', { name: 'Cancel', exact: true }).click();
        const photoProfile = await returnAndReadProfile();
        assert.ok(profileReads > beforePhoto, 'A successful upload must invalidate the profile when the next update fails');
        assert.equal(photoProfile.activity.length, 1);
        assert.equal(photoProfile.activity[0].remark, null, 'The pending note was never saved');
        await page.getByRole('button', { name: 'Call History', exact: true }).click();
        await page.getByText('Celebration call', { exact: true }).filter({ visible: true }).waitFor();
        interactions.push('Photo success then notes failure retains note, preview and checkbox; returning refreshes the committed celebration activity');
        assert.equal(writes.length, 4);
        assert.deepEqual(errors, []);
        await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({ passed: true, interactions, writes, profileReads, errors }, null, 2));
        console.log(JSON.stringify({ passed: true, interactions, simulatedWrites: writes.length, profileReads, output }, null, 2));
    } catch (error) {
        await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: true });
        await fs.writeFile(path.join(output, 'failure.txt'), `${error.stack}\n${JSON.stringify(errors)}\n${await page.locator('body').innerText()}`);
        throw error;
    } finally { await context.close(); await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
