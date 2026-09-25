/* Vendors list browser fixture (W2-06): the deactivation dialog's open-work
 * list, its required reason and acknowledgement, the server 409 refresh, the
 * stale-acknowledgement 409, activation, the edit payload without a status, and
 * masked contacts. Every /api call is answered here with synthetic data; every
 * other origin is blocked. POST /api/events/ticket is the only allowed write
 * besides the vendor mutations this fixture asserts on - any other write is
 * recorded and fails the run.
 *
 *   SUNAAR_QA_BASE=http://127.0.0.1:5174 node web/test/vendors.browser.mjs
 * Evidence goes to SUNAAR_QA_EVIDENCE_DIR, or to the canonical evidence folder
 * when it is unset. */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { DIALOG_CHECKS, sweepPhoneTouch } from './helpers/phone-touch.mjs';

const require = createRequire(import.meta.url);
const moduleRoot = process.env.SUNAAR_QA_NODE_MODULES;
const { chromium } = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const out = evidenceDir();
clearStaleFailure(out, 'vendors-failure.png');
const widths = [360, 1440];

const admin = { id: 999971, role: 'super_admin', account_type: 'admin', full_name: 'Vendor governance QA', branch_ids: [] };
const ACTIVE = { id: 10, vendor_name: 'Fixture Gold Works', contact_person: 'Fixture Contact', email: 'vendor10@example.test', mobile: '9000000010', is_active: true, main_categories: ['gold-plain'], last_login_at: null };
const INACTIVE = { id: 11, vendor_name: 'Idle Vendor', contact_person: 'Idle Contact', email: 'vendor11@example.test', mobile: '9000000011', is_active: false, main_categories: ['pjws'], last_login_at: null };
const MASKED = { id: 12, vendor_name: 'Masked Vendor', contact_person: 'Masked Contact', is_active: true, main_categories: ['others'], last_login_at: null };
/* Seven open orders: the dialog previews six (OPEN_WORK_PREVIEW_LIMIT), so the
   seventh is what makes the "and 1 more - View vendor orders" line appear. One
   of the six is `dispatched`, which the server counts as open work in transit. */
const OPEN_WORK = {
    vendor_id: 10,
    orders: [
        { id: 71, order_no: 'VO-71', status: 'sent_to_vendor', order_type: 'catalog', branch_code: 'N18', outstanding_pcs: 4 },
        { id: 76, order_no: 'VO-76', status: 'confirmed_by_vendor', order_type: 'catalog', branch_code: null, outstanding_pcs: null },
        { id: 72, order_no: 'VO-72', status: 'dispatched', order_type: 'catalog', branch_code: 'N18', outstanding_pcs: 6 },
        { id: 73, order_no: 'VO-73', status: 'pending_approval', order_type: 'catalog', branch_code: 'N18', outstanding_pcs: 2 },
        { id: 74, order_no: 'VO-74', status: 'completed', order_type: 'catalog', branch_code: 'N18', outstanding_pcs: 1 },
        { id: 75, order_no: 'VO-75', status: 'sent_to_vendor', order_type: 'norm', branch_code: 'N18', outstanding_pcs: 3 },
        { id: 77, order_no: 'VO-77', status: 'confirmed_by_vendor', order_type: 'catalog', branch_code: 'N18', outstanding_pcs: 5 },
    ],
    fulfilments: [{ id: '9', order_no: 'ADV-9', stage: 'dispatched', branch_code: 'N18' }],
    order_count: 7,
    fulfilment_count: 1,
};
const RACE_WORK = {
    orders: [{ id: 90, order_no: 'VO-90', status: 'pending_approval', order_type: 'catalog', branch_code: 'N18', outstanding_pcs: 2 }],
    fulfilments: [], order_count: 1, fulfilment_count: 0,
};
const STALE = { id: 13, vendor_name: 'Stale Vendor', contact_person: 'Stale Contact', email: 'vendor13@example.test', mobile: '9000000013', is_active: true, main_categories: ['gold-plain'], last_login_at: null };
const STALE_PREVIEW = {
    vendor_id: 13,
    orders: [{ id: 131, order_no: 'VO-131', status: 'sent_to_vendor', order_type: 'catalog', branch_code: 'N18', outstanding_pcs: 3 }],
    fulfilments: [], order_count: 1, fulfilment_count: 0,
};
/* An order opened between the preview and the confirm. */
const STALE_SERVER = {
    orders: [...STALE_PREVIEW.orders, { id: 132, order_no: 'VO-132', status: 'pending_approval', order_type: 'catalog', branch_code: 'N18', outstanding_pcs: 1 }],
    fulfilments: [], order_count: 2, fulfilment_count: 0,
};
/* Mirrors the server rule: acknowledged ids must cover every open id. */
const covers = (body, work) => body?.acknowledge_open_orders === true
    && work.orders.every((order) => (body.acknowledged_order_ids || []).map(String).includes(String(order.id)))
    && work.fulfilments.every((fulfilment) => (body.acknowledged_fulfilment_ids || []).map(String).includes(String(fulfilment.id)));
const REASON = 'Supplier contract ended';

const report = { fixtureOnly: true, widths: [], checks: [], errors: [], phoneLayout: [] };
let lastPage = null;                              // the page a failure screenshot comes from
await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
try {
    for (const width of widths) {
        const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
        await context.addInitScript((user) => {
            localStorage.setItem('sunaar.token', 'isolated-vendors-fixture');
            localStorage.setItem('sunaar.user', JSON.stringify(user));
        }, admin);
        const mutations = [];
        const unexpectedWrites = [];
        await context.route('**/*', async (route) => {
            const request = route.request();
            const url = new URL(request.url());
            if (!url.pathname.startsWith('/api/')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
            const live = answerLiveEvents(route);
            if (live) return live;                       // POST /api/events/ticket only
            const method = request.method();
            if (method !== 'GET') {
                const body = request.postData() ? JSON.parse(request.postData()) : null;
                mutations.push({ method, path: url.pathname, body });
                if (url.pathname === '/api/vendors/10/status') {
                    if (!covers(body, OPEN_WORK)) return route.fulfill({ status: 409, json: { message: 'uncovered', code: 'VENDOR_HAS_OPEN_ORDERS', details: OPEN_WORK } });
                    return route.fulfill({ json: { data: { ...ACTIVE, is_active: false }, status_changed: true } });
                }
                if (url.pathname === '/api/vendors/13/status') {
                    if (!covers(body, STALE_SERVER)) {
                        return route.fulfill({ status: 409, json: { message: 'Stale Vendor now has 2 open orders, including work that was not in the list you reviewed.', code: 'VENDOR_HAS_OPEN_ORDERS', details: STALE_SERVER } });
                    }
                    return route.fulfill({ json: { data: { ...STALE, is_active: false }, status_changed: true } });
                }
                if (url.pathname === '/api/vendors/12/status') {
                    if (!covers(body, RACE_WORK)) {
                        return route.fulfill({ status: 409, json: { message: 'Masked Vendor still has 1 open order.', code: 'VENDOR_HAS_OPEN_ORDERS', details: RACE_WORK } });
                    }
                    return route.fulfill({ json: { data: { ...MASKED, is_active: false }, status_changed: true } });
                }
                if (url.pathname === '/api/vendors/11/status') return route.fulfill({ json: { data: { ...INACTIVE, is_active: true }, status_changed: true } });
                if (url.pathname === '/api/vendors/10') return route.fulfill({ json: { data: ACTIVE, sessions_revoked: true } });
                unexpectedWrites.push(`${method} ${url.pathname}`);
                return route.fulfill({ status: 500, json: { message: 'unexpected mutation' } });
            }
            if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user: admin } });
            if (url.pathname === '/api/vendors') return route.fulfill({ json: { data: [ACTIVE, INACTIVE, MASKED, STALE], pagination: { page: 1, perPage: 15, pages: 1, total: 4 } } });
            if (url.pathname === '/api/vendors/13/open-orders') return route.fulfill({ json: { data: STALE_PREVIEW } });
            if (url.pathname === '/api/master/main-categories') return route.fulfill({ json: [
                { slug: 'gold-plain', label: 'Gold Plain' }, { slug: 'diamond-jewellery', label: 'Diamond Jewellery' },
                { slug: 'pjws', label: 'PJWS Jewellery' }, { slug: 'others', label: 'Others' },
            ] });
            if (url.pathname === '/api/vendors/10/open-orders') return route.fulfill({ json: { data: OPEN_WORK } });
            if (url.pathname === '/api/vendors/12/open-orders') return route.fulfill({ json: { data: { vendor_id: 12, orders: [], fulfilments: [], order_count: 0, fulfilment_count: 0 } } });
            return route.fulfill({ json: { data: [], rows: [], pagination: { page: 1, perPage: 15, pages: 0, total: 0 } } });
        });

        const page = await context.newPage();
        lastPage = page;
        page.setDefaultTimeout(20000);
        page.on('pageerror', (error) => report.errors.push(`${width} pageerror: ${error.message}`));
        page.on('console', (message) => {
            if (message.type() === 'error' && /validateDOMNesting|cannot be a descendant|cannot contain a nested|Warning:/i.test(message.text())) {
                report.errors.push(`${width} console: ${message.text().slice(0, 300)}`);
            }
        });

        await page.goto(`${base}/vendors/list`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.getByText('Fixture Gold Works', { exact: true }).first().waitFor();

        /* Batch 18 (anvatrix): each vendor is a RecordList card. Its contacts sit in
           the card's facts and its Edit / Deactivate / Activate actions in the
           card body, so a row action is scoped to the card and opens it first. */
        const card = (name) => page.locator('.ax-list-card').filter({
            has: page.locator('.ax-list-title').getByText(name, { exact: true }),
        });
        const openCard = async (name) => {
            const head = card(name).locator('button.ax-list-head');
            if (await head.getAttribute('aria-expanded') !== 'true') await head.click();
            assert.equal(await head.getAttribute('aria-expanded'), 'true', `${name} card opens`);
        };
        const cardAction = async (name, label) => {
            await openCard(name);
            await card(name).locator('.ax-list-actions').getByRole('button', { name: label, exact: true }).click();
        };

        /* The expanded card masks hidden contacts the same way at every width
           (the pre-batch-18 desktop table cells are gone; the facts are the cells). */
        const maskedRow = card('Masked Vendor');
        await openCard('Masked Vendor');
        const maskedPanel = maskedRow.locator('.ax-list-facts');
        await maskedPanel.waitFor();
        assert.equal(await maskedPanel.getByText('Hidden', { exact: true }).count(), 2, 'expanded card reads "Hidden" for email and mobile');
        assert.equal(await maskedPanel.getByText('—', { exact: true }).count(), 0, 'expanded card shows no dash for hidden contacts');
        await openCard('Fixture Gold Works');
        await card('Fixture Gold Works').locator('.ax-list-facts').getByText('vendor10@example.test', { exact: true }).waitFor();
        assert.equal(await maskedRow.locator('button.ax-list-head').getAttribute('aria-expanded'), 'false', 'opening another card closes the masked one');
        report.checks.push(`${width}: expanded card shows Hidden for masked contacts and real contacts otherwise`);
        /* Phone layout (owner request 24-Sep-2026): at the phone run the list,
           the deactivate dialog, the edit drawer and the add drawer are each
           resized through 360 / 390 / 430 on a touch screen. */
        const phone = (label, options = {}) => (width < 768 ? sweepPhoneTouch(page, label, { results: report.phoneLayout, ...options }) : null);
        await phone('/vendors/list');

        /* 1. Deactivate with open orders: reason + acknowledgement required. */
        await cardAction('Fixture Gold Works', 'Deactivate');
        const dialog = page.getByRole('alertdialog', { name: 'Deactivate Fixture Gold Works?' });
        await dialog.waitFor();
        await dialog.getByRole('link', { name: 'VO-71', exact: true }).waitFor();
        assert.equal(await dialog.getByRole('link', { name: 'VO-71', exact: true }).getAttribute('href'), '/vendors/orders/71');
        assert.equal(await dialog.getByRole('link', { name: 'ADV-9', exact: true }).getAttribute('href'), '/advance-orders');
        await dialog.getByText('4 pcs outstanding').waitFor();
        await dialog.getByText('Outstanding not tracked').waitFor();
        await dialog.getByText('No showroom recorded').waitFor();
        /* Current behaviour: a dispatched order is open work in transit, and the
           dialog links out to this vendor's orders and order exceptions. */
        await dialog.getByText('Dispatched (in transit)', { exact: false }).first().waitFor();
        assert.equal(await dialog.getByRole('link', { name: 'VO-77', exact: true }).count(), 0,
            'only the first six open orders are previewed');
        const ordersLink = dialog.getByRole('link', { name: 'View vendor orders', exact: true });
        assert.equal(await ordersLink.getAttribute('href'), '/vendors/orders?vendor_id=10');
        await dialog.getByText('and 1 more', { exact: false }).first().waitFor();
        const exceptionsLink = dialog.getByRole('link', { name: 'Order exceptions', exact: true });
        assert.equal(await exceptionsLink.getAttribute('href'), '/vendors/order-exceptions?vendor_id=10');
        report.checks.push(`${width}: dispatched reads "Dispatched (in transit)"; orders and exceptions links carry vendor_id`);
        const confirm = dialog.getByRole('button', { name: 'Deactivate and keep orders open', exact: true });
        assert.equal(await confirm.isDisabled(), true, 'reason is required first');
        await dialog.getByRole('textbox').fill(REASON);
        await confirm.click();
        await dialog.getByRole('alert').filter({ hasText: 'Tick the box' }).waitFor();
        assert.equal(mutations.length, 0, 'no request without acknowledgement');
        const box = await dialog.boundingBox();
        assert.ok(box.x >= -1 && box.x + box.width <= width + 1, `dialog fits ${width}`);
        await page.screenshot({ path: path.join(out, `vendors-deactivate-${width}.png`) });
        await phone('deactivate dialog', { checks: DIALOG_CHECKS });
        await dialog.getByRole('checkbox').check();
        await confirm.click();
        await dialog.waitFor({ state: 'hidden' });
        const deactivate = mutations.at(-1);
        assert.equal(deactivate.method, 'PATCH');
        assert.equal(deactivate.path, '/api/vendors/10/status');
        assert.equal(deactivate.body.is_active, false);
        assert.equal(deactivate.body.reason, REASON);
        assert.equal(deactivate.body.acknowledge_open_orders, true);
        /* Every open order is acknowledged, including the seventh the preview
           never listed, so the server's cover check passes in one request. */
        assert.deepEqual([...deactivate.body.acknowledged_order_ids].map(Number).sort((a, b) => a - b), [71, 72, 73, 74, 75, 76, 77]);
        assert.deepEqual(deactivate.body.acknowledged_fulfilment_ids, ['9']);
        assert.equal(mutations.length, 1, 'one request: the reviewed ids covered the server list');
        await page.getByText('Vendor deactivated. Their open orders stay open for receipt.').first().waitFor();
        report.checks.push(`${width}: open-order list, required reason, acknowledgement gate, PATCH payload`);

        /* 2. Preview empty, server finds new open work: 409 refresh keeps the reason. */
        await cardAction('Masked Vendor', 'Deactivate');
        const race = page.getByRole('alertdialog', { name: 'Deactivate Masked Vendor?' });
        await race.getByText('No open orders or advance-order fulfilments.').waitFor();
        await race.getByRole('textbox').fill('Duplicate vendor account');
        await race.getByRole('button', { name: 'Deactivate vendor', exact: true }).click();
        await race.getByRole('link', { name: 'VO-90', exact: true }).waitFor();
        await race.getByText('New open work was found when saving').waitFor();
        assert.deepEqual(mutations.at(-1).body, { is_active: false, reason: 'Duplicate vendor account' });
        assert.equal(await race.getByRole('textbox').inputValue(), 'Duplicate vendor account', 'the typed reason survives the refresh');
        const raceConfirm = race.getByRole('button', { name: 'Deactivate and keep orders open', exact: true });
        await raceConfirm.click();
        await race.getByRole('alert').filter({ hasText: 'Tick the box' }).waitFor();
        await race.getByRole('checkbox').check();
        await raceConfirm.click();
        await race.waitFor({ state: 'hidden' });
        assert.deepEqual(mutations.at(-1).body, { is_active: false, reason: 'Duplicate vendor account', acknowledge_open_orders: true,
            acknowledged_order_ids: [90], acknowledged_fulfilment_ids: [] });
        report.checks.push(`${width}: server 409 replaces preview and re-asks acknowledgement`);

        /* 2b. Preview showed one order; another opened before confirm. The
               acknowledged ids do not cover it, so the server lists it back. */
        const staleStart = mutations.length;
        await cardAction('Stale Vendor', 'Deactivate');
        const stale = page.getByRole('alertdialog', { name: 'Deactivate Stale Vendor?' });
        await stale.getByRole('link', { name: 'VO-131', exact: true }).waitFor();
        assert.equal(await stale.getByRole('link', { name: 'VO-132', exact: true }).count(), 0, 'the preview does not show the later order');
        await stale.getByRole('textbox').fill('Vendor relationship ended');
        await stale.getByRole('checkbox').check();
        const staleConfirm = stale.getByRole('button', { name: 'Deactivate and keep orders open', exact: true });
        await staleConfirm.click();
        await stale.getByRole('link', { name: 'VO-132', exact: true }).waitFor();
        await stale.getByText('New open work was found when saving').waitFor();
        assert.deepEqual(mutations.at(-1).body, { is_active: false, reason: 'Vendor relationship ended', acknowledge_open_orders: true,
            acknowledged_order_ids: [131], acknowledged_fulfilment_ids: [] });
        assert.equal(await stale.getByRole('checkbox').isChecked(), false, 'the acknowledgement is asked for again');
        assert.equal(await stale.getByRole('textbox').inputValue(), 'Vendor relationship ended');
        await staleConfirm.click();
        await stale.getByRole('alert').filter({ hasText: 'Tick the box' }).waitFor();
        assert.equal(mutations.length, staleStart + 1, 'no request until the refreshed list is acknowledged');
        await stale.getByRole('checkbox').check();
        await staleConfirm.click();
        await stale.waitFor({ state: 'hidden' });
        assert.deepEqual(mutations.at(-1).body, { is_active: false, reason: 'Vendor relationship ended', acknowledge_open_orders: true,
            acknowledged_order_ids: [131, 132], acknowledged_fulfilment_ids: [] });
        assert.equal(mutations.length, staleStart + 2);
        report.checks.push(`${width}: stale acknowledgement gets 409, shows the new order, and re-acknowledges with its id`);

        /* 3. Activation stays a plain confirm with no reason. */
        await cardAction('Idle Vendor', 'Activate');
        const activate = page.getByRole('alertdialog', { name: 'Activate vendor?' });
        await activate.getByRole('button', { name: 'Activate', exact: true }).click();
        await activate.waitFor({ state: 'hidden' });
        assert.deepEqual(mutations.at(-1), { method: 'PATCH', path: '/api/vendors/11/status', body: { is_active: true } });
        report.checks.push(`${width}: activation payload`);

        /* 4. Edit: no status field, payload has no is_active, sign-out toast. */
        await cardAction('Fixture Gold Works', 'Edit');
        const drawer = page.getByRole('dialog').filter({ hasText: 'Edit vendor' });
        await drawer.waitFor();
        assert.equal(await drawer.getByText('Status', { exact: true }).count(), 0, 'edit drawer has no status field');
        await drawer.getByText('A new password or email signs the vendor out.').waitFor();
        await phone('edit vendor drawer', { checks: DIALOG_CHECKS });
        await drawer.locator('input[type="password"]').nth(0).fill('Rotated123');
        await drawer.locator('input[type="password"]').nth(1).fill('Rotated123');
        await drawer.getByRole('button', { name: 'Save changes', exact: true }).click();
        await page.getByText('Vendor updated. The vendor must sign in again.').first().waitFor();
        const put = mutations.at(-1);
        assert.equal(put.method, 'PUT');
        assert.equal(Object.hasOwn(put.body, 'is_active'), false, 'edit payload carries no status');
        assert.equal(put.body.password, 'Rotated123');
        report.checks.push(`${width}: edit drawer has no status, payload omits is_active, sign-out toast`);

        /* 5. Create keeps its status field. The create action is reachable at
              every width: in the page header on desktop, and docked into the
              Shell's phone action bar below 905px. */
        const addHost = width < 905 ? page.locator('.ax-actionbar') : page.locator('.ax-pagehead-primary');
        const addVendor = addHost.getByRole('button', { name: 'Add vendor', exact: true });
        assert.equal(await addVendor.isVisible(), true, `"Add vendor" is reachable at ${width}`);
        await addVendor.click();
        const addDrawer = page.getByRole('dialog').filter({ hasText: 'Add vendor' });
        await addDrawer.waitFor();
        assert.ok(await addDrawer.getByText('Status', { exact: true }).count() >= 1, 'create drawer keeps status');
        await phone('add vendor drawer', { checks: DIALOG_CHECKS });
        report.checks.push(`${width}: create drawer keeps status; Add vendor reachable`);

        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
        assert.equal(overflow, false, `no horizontal overflow at ${width}`);
        assert.deepEqual(unexpectedWrites, [], 'only the ticket POST and the vendor mutations under test are allowed');
        report.widths.push(width);
        lastPage = null;
        await context.close();
        process.stdout.write(`vendors ${width} passed\n`);
    }
    assert.deepEqual(report.errors, []);
} catch (error) {
    report.errors.push(error.message);
    if (lastPage) {
        report.failureUrl = lastPage.url();
        await lastPage.screenshot({ path: path.join(out, 'vendors-failure.png'), fullPage: true }).catch(() => {});
    }
    throw error;
} finally {
    await fs.writeFile(path.join(out, 'vendors-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
