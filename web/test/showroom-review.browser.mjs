import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';

const base = process.env.SUNAAR_QA_BASE;
await assertFixtureServer(base);
const { chromium } = createRequire(import.meta.url)(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const now = new Date().toISOString();
const user = { id: 79, account_type: 'employee', role: 'manager', role_display: 'Manager', full_name: 'QA Manager',
    email: 'test@example.test', branch_ids: [7], branch_id: 7, emp_code: 'QA79' };
const callback = { id: 77, source: 'task', customer_name: 'Meera QA', employee_name: 'RSO One', employee_id: 91,
    branch_id: 7, branch_code: 'DEV', due_date: day, kind: 'callback', state: 'open', version: 5, can_reassign: true };
const attendance = [{ id: 91, employee_name: 'RSO One', employee_code: 'AA1', branch_id: 7, branch_code: 'DEV', login_at: now, present: true },
    { id: 92, employee_name: 'RSO Two', employee_code: 'AA2', branch_id: 7, branch_code: 'DEV', login_at: null, present: false }];
const wish = { id: 18, customer_name: 'Riya QA', employee_name: 'RSO One', branch_id: 7, branch_code: 'DEV',
    has_link: true, has_attachment: true, wished_at: now };
try {
    for (const role of ['manager', 'user']) {
        user.role = role;
        const ctx = await browser.newContext({ viewport: { width: 360, height: 800 }, hasTouch: true });
        await ctx.addInitScript(() => {
            window.androidBridge = {};
            window.Capacitor = { PluginHeaders: [], async nativePromise() { return {}; } };
        });
        let managerReads = 0;
        let assigned = false;
        let saves = 0;
        const page = await ctx.newPage();
        page.setDefaultTimeout(8000);
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.route('**/api/**', async route => {
            const req = route.request();
            const url = new URL(req.url());
            const p = url.pathname;
            if (!p.startsWith('/api/')) return route.continue();
            const json = obj => route.fulfill({ json: obj });
            if (p === '/api/auth/login') {
                const iat = Math.floor(Date.now() / 1000);
                const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
                return json({ token: [part({ alg: 'HS256' }), part({ iat, exp: iat + 86400, sub: String(user.id), account_type: 'employee',
                    role, branch_ids: [7], sv: 0 }), 'test'].join('.'), user });
            }
            if (p === '/api/auth/me') return json({ user });
            if (p.startsWith('/api/crm/manager-calls')) {
                managerReads++;
                assert.equal(role, 'manager');
                assert.match(req.headers().authorization, /^Bearer /);
                if (p.endsWith('/assignees')) return json({ rows: [{ id: 91, full_name: 'RSO One' }, { id: 92, full_name: 'RSO Two', emp_code: 'AA2' }] });
                if (p.endsWith('/reassign')) {
                    const body = req.postDataJSON();
                    assert.equal(body.source, 'task'); assert.equal(body.id, 77); assert.equal(body.version, 5); assert.equal(body.employeeId, 92);
                    assert.match(body.requestKey, /^[a-f\d]{32}$/);
                    assigned = true; saves++; return json({ success: true });
                }
                if (p.endsWith('/attachment')) return route.fulfill({ contentType: 'image/png',
                    body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmjMAAAAASUVORK5CYII=', 'base64') });
                if (p.endsWith('/wishes/18')) return json({ id: 18, has_photo: false,
                    evidence: { fileName: 'wish.png', contentType: 'image/png', privateLink: 'https://example.test/private' } });
                const section = url.searchParams.get('section');
                const rows = { attendance, callbacks: [callback], wishes: [wish], overdue: [{ ...callback, employee_name: assigned ? 'RSO Two' : callback.employee_name }] }[section];
                return json({ rows, page: 1, total: rows.length, total_pages: 1, business_date: day, branches: [{ id: 7, code: 'DEV', name: 'Test showroom' }],
                    summary: { employees: 2, logged_in: 1, present: 1, wishes: 1, callbacks: 1, overdue: 1 } });
            }
            if (p.endsWith('/work-queue')) return json({ business_date: day, rows: [], summary: {}, total: 0, page: 1, pages: 0 });
            if (p.endsWith('/occasion-reminders')) return json({ business_date: day, rows: [], total: 0 });
            if (p.endsWith('/filter-options')) return json({});
            if (p.endsWith('/follow-ups')) return json({ rows: [], total: 0 });
            const live = answerLiveEvents(route);
            return live || route.fulfill({ status: 404, json: {} });
        });
        await page.goto(base + '/login');
        await page.locator('#email').waitFor().catch(error => { throw Error(error.message + ' ' + errors.join(' ') + ' ' + page.url()); });
        await page.locator('#email').fill(user.email);
        await page.locator('#password').fill('Fixture-password');
        await page.getByRole('button', { name: 'Sign in', exact: true }).click();
        await page.waitForURL('**/crm/follow-ups');
        if (role === 'user') {
            await page.getByRole('tab', { name: "Today's work" }).waitFor();
            assert.equal(await page.getByRole('tab', { name: 'Showroom review' }).count(), 0);
            assert.equal(managerReads, 0);
        } else {
            await page.getByRole('button', { name: /RSO Two.*No login/ }).waitFor();
            assert.equal(await page.getByRole('tab', { name: 'Showroom review', exact: true }).getAttribute('aria-selected'), 'true');
            for (const width of [360, 905, 1240]) {
                await page.setViewportSize({ width, height: 800 });
                for (const theme of ['light', 'dark', 'ai']) {
                    await page.evaluate(t => document.documentElement.setAttribute('data-theme', t), theme);
                    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
                }
            }
            await page.setViewportSize({ width: 360, height: 800 });
            await page.getByRole('tab', { name: 'Wishes', exact: true }).click();
            await page.getByRole('button', { name: /Riya QA/ }).click();
            await page.getByRole('button', { name: 'View evidence' }).click();
            const drawer = page.getByRole('dialog');
            assert.equal(await drawer.getByRole('link', { name: 'Open private link' }).getAttribute('href'), 'https://example.test/private');
            await drawer.getByRole('button', { name: 'View attachment' }).click();
            await drawer.locator('img[alt="wish.png"]').waitFor();
            await drawer.getByRole('button', { name: 'Done' }).click();
            await page.getByRole('tab', { name: 'Callbacks', exact: true }).click();
            await page.getByRole('button', { name: /Meera QA/ }).waitFor();
            await page.getByRole('tab', { name: 'Overdue calls', exact: true }).click();
            await page.getByRole('button', { name: /Meera QA/ }).click();
            await page.getByRole('button', { name: 'Reassign call' }).click();
            await page.getByRole('combobox', { name: 'Assign to RSO' }).click();
            await page.getByRole('option', { name: /RSO Two/ }).click();
            await drawer.getByRole('button', { name: 'Assign call', exact: true }).click();
            await page.getByText(/Call assigned to RSO Two/).waitFor();
            assert.equal(saves, 1);
        }
        assert.deepEqual(errors, []);
        await ctx.close();
    }
    console.log('Manager/RSO scope, attendance, saved proof, callbacks, reassignment and responsive review passed.');
} finally { await browser.close(); }

