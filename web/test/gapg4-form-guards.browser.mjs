/* GAP-10 / GAP-09 browser fixture.
 *
 *   GAP-10  The vendor drawers were the only create/edit drawers in the app
 *           that never passed FormDrawer's isDirty guard, so one Escape or one
 *           tap on the background threw away a filled form — and, on Add
 *           product, every photo already picked. Exactly what is driven here:
 *             • vendor drawer (VendorsList) — Escape, background tap AND
 *               footer Cancel each open the drawer's own dialog;
 *             • Add product — Escape and footer Cancel each open it;
 *             • saved product — Escape opens it on a typed edit, while the
 *               footer Cancel only leaves edit mode (a deliberate press, no
 *               dialog, drawer stays open) — asserted below so that
 *               difference is proven, not assumed.
 *           In every case "Keep editing" must return with the fields intact
 *           and an untouched drawer must still close without asking.
 *           window.confirm is forbidden, so the fixture also fails if a
 *           native dialog is opened.
 *
 *   GAP-09  At 390x844 the three one-row totals tables on the sales category
 *           page must name their section and label all four metrics, so the
 *           bill count can never be read as pieces or customers.
 *
 * Every /api call is answered here with synthetic data; the realtime ticket
 * POST is the only write allowed and any other write fails the run.
 *
 *   SUNAAR_QA_BASE=http://127.0.0.1:5510 node web/test/gapg4-form-guards.browser.mjs
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { DIALOG_CHECKS, sweepPhoneTouch } from './helpers/phone-touch.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';

const require = createRequire(import.meta.url);
const moduleRoot = process.env.SUNAAR_QA_NODE_MODULES;
const { chromium } = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5510';
const output = evidenceDir();
clearStaleFailure(output, 'gapg4-form-guards-failure.png');
const report = { fixtureOnly: true, checks: [], errors: [], phoneLayout: [] };

const admin = { id: 999963, role: 'super_admin', account_type: 'admin', full_name: 'Form guard QA', branch_ids: [] };
const vendorUser = { id: 999962, role: 'vendor', account_type: 'vendor', full_name: 'Fixture Vendor', vendor_id: 10, main_categories: ['gold-plain'] };
const VENDOR_ROW = { id: 10, vendor_name: 'Fixture Gold Works', contact_person: 'Fixture Contact', email: 'vendor10@example.test', mobile: '9000000010', is_active: true, main_categories: ['gold-plain'], last_login_at: null };
/* One saved product, with a photo already stored on the server: closing its
   drawer loses nothing, so only TYPED edits may raise the guard. */
const PRODUCT_ROW = {
    id: 501, name: 'Fixture Ring', vendor_tag_id: 'AG-9001', master_category: 'gold-plain',
    gross_weight: 6.5, net_weight: 5.25, stock_pcs: 4, status: 'draft', primary_photo_url: null,
};
const PRODUCT_DETAIL = { ...PRODUCT_ROW, is_editable: true, diamond_carat: null, photos: [] };
const CATEGORIES = [
    { slug: 'gold-plain', label: 'Gold Plain' }, { slug: 'diamond-jewellery', label: 'Diamond Jewellery' },
    { slug: 'pjws', label: 'PJWS Jewellery' }, { slug: 'others', label: 'Others' },
];

/* ── Sales category (GAP-09) synthetic report ─────────────────────────── */
const FROM = '2026-09-01';
const TO = '2026-09-18';
const salesTotals = { value: 123.456, bills: 3, sourceLines: 6, pieces: 6, avgTicket: 41.152, discount: 0, netWeight: 10.125, dmdCarat: 0 };
const salesShowrooms = [{ code: 'AA', name: 'Fixture showroom', activeSince: '2024-01-01' }];
const salesMonths = ['2026-08', '2026-09'].map((month) => ({
    month, ...salesTotals, coverage: true, byCategory: [],
}));
const salesSelection = { branchCodes: ['AA'], valid: true };
const salesCoverage = { basis: 'observed_records', completeness: 'unverified', showrooms: 1, observedShowrooms: 1, eligibleShowrooms: 1, missingShowrooms: 0, registeredShowrooms: 0, notOpenShowrooms: 0 };
const salesMeta = { source: 'sales.v_transactions', completeness: 'unverified', category: 'gold-plain' };
const trendRange = { from: '2026-08-01', to: TO };
const emptyPage = { rows: [], data: [], total: 0, pages: 0, page: 1, perPage: 15 };
/* The four labels the desktop table shows, in order. */
const METRIC_LABELS = ['Sales value', 'Distinct bills', 'Source lines', 'Average per bill'];

const writes = [];
const nativeDialogs = [];

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let lastPage = null;
try {
    /* ── GAP-10 · the vendor onboarding drawer ───────────────────────── */
    {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
        await context.addInitScript((who) => {
            localStorage.setItem('sunaar.token', 'gapg4-form-guards-fixture');
            localStorage.setItem('sunaar.user', JSON.stringify(who));
        }, admin);
        await context.route('**/*', async (route) => {
            const request = route.request();
            const url = new URL(request.url());
            if (!url.pathname.startsWith('/api')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
            const live = answerLiveEvents(route);
            if (live) return live;
            if (request.method() !== 'GET') {
                writes.push(`${request.method()} ${url.pathname}`);
                return route.fulfill({ status: 405, json: { message: 'This fixture is read-only.' } });
            }
            if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user: admin } });
            if (url.pathname === '/api/vendors') return route.fulfill({ json: { data: [VENDOR_ROW], pagination: { page: 1, perPage: 15, pages: 1, total: 1 } } });
            if (url.pathname === '/api/master/main-categories') return route.fulfill({ json: CATEGORIES });
            return route.fulfill({ json: { data: [], rows: [], pagination: { page: 1, perPage: 15, pages: 0, total: 0 } } });
        });

        const page = await context.newPage();
        lastPage = page;
        page.setDefaultTimeout(30000);
        /* A native confirm would silently auto-dismiss in Playwright, so record
           it: the codebase forbids it and it has regressed in once before. */
        page.on('dialog', async (dialog) => { nativeDialogs.push(dialog.type()); await dialog.dismiss(); });

        await page.goto(`${base}/vendors/list`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.getByText('Fixture Gold Works', { exact: true }).first().waitFor();

        /* An untouched drawer still closes on Escape with no prompt. */
        await page.getByRole('button', { name: 'Add vendor', exact: true }).first().click();
        let drawer = page.getByRole('dialog').filter({ hasText: 'Add vendor' });
        await drawer.waitFor();
        await page.keyboard.press('Escape');
        await drawer.waitFor({ state: 'hidden' });
        report.checks.push('GAP-10: an untouched Add vendor drawer still closes on Escape without asking');

        /* A filled drawer asks first, and "Keep editing" keeps every value. */
        await page.getByRole('button', { name: 'Add vendor', exact: true }).first().click();
        drawer = page.getByRole('dialog').filter({ hasText: 'Add vendor' });
        await drawer.waitFor();
        await drawer.getByLabel(/^Vendor name/).fill('Half typed vendor');
        await drawer.getByLabel(/^Contact person/).fill('Someone');
        await drawer.locator('input[type="password"]').first().fill('Secret123');
        await page.keyboard.press('Escape');
        const discard = page.getByRole('alertdialog', { name: 'Discard vendor changes?' });
        await discard.waitFor();
        await discard.getByRole('button', { name: 'Keep editing', exact: true }).click();
        await discard.waitFor({ state: 'hidden' });
        await drawer.waitFor({ state: 'visible' });
        assert.equal(await drawer.getByLabel(/^Vendor name/).inputValue(), 'Half typed vendor', 'Keep editing returns with the form intact');
        assert.equal(await drawer.getByLabel(/^Contact person/).inputValue(), 'Someone');
        assert.equal(await drawer.locator('input[type="password"]').first().inputValue(), 'Secret123', 'password fields are kept too');
        report.checks.push('GAP-10: Escape on a filled Add vendor drawer asks first, and Keep editing returns every field intact');

        /* The scrim (a background tap — very easy to hit on a phone) asks too. */
        await page.locator('.ax-drawer-scrim[data-state="open"]').click({ position: { x: 5, y: 5 } });
        await discard.waitFor();
        await discard.getByRole('button', { name: 'Keep editing', exact: true }).click();
        await discard.waitFor({ state: 'hidden' });
        report.checks.push('GAP-10: a tap on the background asks before discarding');

        /* The footer Cancel goes through the same guard, not straight to close. */
        await drawer.getByRole('button', { name: 'Cancel', exact: true }).click();
        await discard.waitFor();
        await page.screenshot({ path: path.join(output, 'gapg4-vendor-discard-1440.png') });
        await discard.getByRole('button', { name: 'Discard changes', exact: true }).click();
        await drawer.waitFor({ state: 'hidden' });
        report.checks.push('GAP-10: the footer Cancel gets the same prompt, and Discard changes closes the drawer');

        /* Phone layout (owner request 24-Sep-2026): the vendor list and its Add
           vendor drawer at 360 / 390 / 430 on a touch screen. */
        const openVendors = async () => {
            await page.goto(`${base}/vendors/list`, { waitUntil: 'domcontentloaded', timeout: 60000 });
            await page.getByText('Fixture Gold Works', { exact: true }).first().waitFor();
        };
        await sweepPhoneTouch(page, '/vendors/list', { results: report.phoneLayout, open: openVendors });
        await sweepPhoneTouch(page, 'Add vendor drawer', { results: report.phoneLayout, checks: DIALOG_CHECKS, open: async () => {
            await openVendors();
            await page.getByRole('button', { name: 'Add vendor', exact: true }).filter({ visible: true }).first().click();
            await page.getByRole('dialog').filter({ hasText: 'Add vendor' }).getByLabel(/^Vendor name/).waitFor();
        } });
        report.checks.push('the vendor list and its Add vendor drawer pass the phone layout probe at 360, 390 and 430');

        assert.deepEqual(nativeDialogs, [], 'window.confirm is forbidden — the drawer’s own dialog is the only prompt');
        lastPage = null;
        await context.close();
    }

    /* ── GAP-10 · the vendor's own Add product drawer ────────────────── */
    {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
        await context.addInitScript((who) => {
            localStorage.setItem('sunaar.token', 'gapg4-form-guards-vendor');
            localStorage.setItem('sunaar.user', JSON.stringify(who));
        }, vendorUser);
        await context.route('**/*', async (route) => {
            const request = route.request();
            const url = new URL(request.url());
            if (!url.pathname.startsWith('/api')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
            const live = answerLiveEvents(route);
            if (live) return live;
            if (request.method() !== 'GET') {
                writes.push(`${request.method()} ${url.pathname}`);
                return route.fulfill({ status: 405, json: { message: 'This fixture is read-only.' } });
            }
            if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user: vendorUser } });
            if (url.pathname === '/api/master/main-categories') return route.fulfill({ json: CATEGORIES });
            if (url.pathname === '/api/vendor/products') {
                return route.fulfill({ json: { data: [PRODUCT_ROW], pagination: { page: 1, perPage: 15, pages: 1, total: 1 }, counts: { draft: 1 } } });
            }
            if (url.pathname === `/api/vendor/products/${PRODUCT_ROW.id}`) return route.fulfill({ json: { data: PRODUCT_DETAIL } });
            return route.fulfill({ json: { data: [], rows: [], pagination: { page: 1, perPage: 15, pages: 0, total: 0 } } });
        });

        const page = await context.newPage();
        lastPage = page;
        page.setDefaultTimeout(30000);
        page.on('dialog', async (dialog) => { nativeDialogs.push(dialog.type()); await dialog.dismiss(); });

        await page.goto(`${base}/vendor/products`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.getByRole('button', { name: 'Add Product', exact: true }).first().click();
        const drawer = page.getByRole('dialog').filter({ hasText: 'Add product' });
        await drawer.waitFor();

        /* Nothing typed: the seeded category alone is not unsaved work. */
        await page.keyboard.press('Escape');
        await drawer.waitFor({ state: 'hidden' });
        report.checks.push('GAP-10: an untouched Add product drawer still closes on Escape without asking');

        await page.getByRole('button', { name: 'Add Product', exact: true }).first().click();
        await drawer.waitFor();
        await drawer.getByLabel(/^Design Code/).fill('AG-1234');
        await drawer.getByLabel(/^Gross \(g\)/).fill('12.345');
        await page.keyboard.press('Escape');
        const discard = page.getByRole('alertdialog', { name: 'Discard this product?' });
        await discard.waitFor();
        assert.match(await discard.innerText(), /photos picked for this product/, 'the copy says the photos go too');
        await discard.getByRole('button', { name: 'Keep editing', exact: true }).click();
        await discard.waitFor({ state: 'hidden' });
        assert.equal(await drawer.getByLabel(/^Design Code/).inputValue(), 'AG-1234', 'Keep editing returns with the form intact');
        assert.equal(await drawer.getByLabel(/^Gross \(g\)/).inputValue(), '12.345');

        await drawer.getByRole('button', { name: 'Cancel', exact: true }).click();
        await discard.waitFor();
        await page.screenshot({ path: path.join(output, 'gapg4-product-discard-1440.png') });
        await discard.getByRole('button', { name: 'Discard changes', exact: true }).click();
        await drawer.waitFor({ state: 'hidden' });
        report.checks.push('GAP-10: the Add product drawer asks on Escape and on Cancel, and Keep editing keeps every typed value');

        /* The saved-product drawer. Its photos are already on the server, so
           merely looking at it and pressing Escape must not ask; a typed edit
           must. */
        await page.getByRole('button', { name: 'Open details', exact: true }).first().click();
        const detail = page.getByRole('dialog').filter({ hasText: 'Fixture Ring' });
        await detail.waitFor();
        await detail.getByRole('button', { name: 'Edit', exact: true }).waitFor();
        await page.keyboard.press('Escape');
        await detail.waitFor({ state: 'hidden' });
        report.checks.push('GAP-10: a saved product drawer with nothing typed still closes on Escape — stored photos are not unsaved work');

        await page.getByRole('button', { name: 'Open details', exact: true }).first().click();
        await detail.waitFor();
        await detail.getByRole('button', { name: 'Edit', exact: true }).click();
        const stock = detail.getByLabel(/^Stock pieces/);
        await stock.waitFor();
        assert.equal(await stock.inputValue(), '4', 'the drawer is seeded from the saved product');
        await stock.fill('9');
        await page.keyboard.press('Escape');
        const editDiscard = page.getByRole('alertdialog', { name: 'Discard product changes?' });
        await editDiscard.waitFor();
        assert.match(await editDiscard.innerText(), /Photos already uploaded are kept/);
        await editDiscard.getByRole('button', { name: 'Keep editing', exact: true }).click();
        await editDiscard.waitFor({ state: 'hidden' });
        assert.equal(await stock.inputValue(), '9', 'Keep editing returns with the typed edit intact');
        await page.screenshot({ path: path.join(output, 'gapg4-product-edit-discard-1440.png') });
        await editDiscard.waitFor({ state: 'hidden' });
        await page.keyboard.press('Escape');
        await editDiscard.waitFor();
        await editDiscard.getByRole('button', { name: 'Discard changes', exact: true }).click();
        await detail.waitFor({ state: 'hidden' });
        report.checks.push('GAP-10: a typed edit on a saved product asks before Escape discards it, and Keep editing keeps the value');

        /* The saved-product footer's own "Cancel" is NOT a close path: it is a
           deliberate press to leave edit mode, and it reloads the stored
           values without a prompt (VendorMyProducts.jsx, onClick={() =>
           { setEditing(false); reload(); }}). Recorded here so the difference
           from the two create drawers — where Cancel closes the drawer and so
           does ask — is proven rather than assumed. If the owner ever wants
           this one guarded too, the guard is the drawer's own ConfirmDialog,
           never a native confirm, and this check states the premise to change. */
        await page.getByRole('button', { name: 'Open details', exact: true }).first().click();
        await detail.waitFor();
        await detail.getByRole('button', { name: 'Edit', exact: true }).click();
        await stock.waitFor();
        await stock.fill('7');
        await detail.getByRole('button', { name: 'Cancel', exact: true }).click();
        await detail.getByRole('button', { name: 'Edit', exact: true }).waitFor();
        assert.equal(await editDiscard.count(), 0, 'leaving edit mode by Cancel is a deliberate press and does not prompt');
        assert.equal(await detail.isVisible(), true, 'Cancel leaves edit mode, it does not close the drawer');
        /* Batch 18: the stored view shows the specifications as read-only fields, so "closed back" means the
           Stock pieces field is read-only again and shows the stored 4, not the typed 7. */
        assert.equal(await stock.count(), 1);
        assert.equal(await stock.evaluate((node) => node.readOnly), true, 'the fields close back to the stored view');
        assert.equal(await stock.inputValue(), '4', 'the typed edit is dropped and the stored value shows');
        await page.keyboard.press('Escape');
        await detail.waitFor({ state: 'hidden' });
        report.checks.push('GAP-10: the saved-product footer Cancel only leaves edit mode (no dialog, drawer stays) — the two create drawers are the ones whose Cancel asks');

        /* Phone layout (owner request 24-Sep-2026): the vendor's products, the
           Add product drawer and a saved product being edited, at 360 / 390 /
           430 on a touch screen. */
        const openProducts = async () => {
            await page.goto(`${base}/vendor/products`, { waitUntil: 'domcontentloaded', timeout: 60000 });
            await page.getByRole('button', { name: 'Open details', exact: true }).first().waitFor();
        };
        await sweepPhoneTouch(page, '/vendor/products', { results: report.phoneLayout, open: openProducts });
        await sweepPhoneTouch(page, 'Add product drawer', { results: report.phoneLayout, checks: DIALOG_CHECKS, open: async () => {
            await openProducts();
            await page.getByRole('button', { name: 'Add Product', exact: true }).filter({ visible: true }).first().click();
            await drawer.getByLabel(/^Design Code/).waitFor();
        } });
        await sweepPhoneTouch(page, 'saved product drawer, editing', { results: report.phoneLayout, checks: DIALOG_CHECKS, open: async () => {
            await openProducts();
            await page.getByRole('button', { name: 'Open details', exact: true }).first().click();
            await detail.getByRole('button', { name: 'Edit', exact: true }).click();
            await stock.waitFor();
        } });
        report.checks.push('the vendor products page, Add product and the saved-product editor pass the phone layout probe at 360, 390 and 430');

        assert.deepEqual(nativeDialogs, [], 'window.confirm is forbidden — the drawer’s own dialog is the only prompt');
        lastPage = null;
        await context.close();
    }

    /* ── GAP-09 · the sales category totals on a phone ───────────────── */
    {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
        await context.addInitScript((who) => {
            localStorage.setItem('sunaar.token', 'gapg4-form-guards-sales');
            localStorage.setItem('sunaar.user', JSON.stringify(who));
        }, admin);
        await context.route('**/*', async (route) => {
            const request = route.request();
            const url = new URL(request.url());
            if (!url.pathname.startsWith('/api')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
            const live = answerLiveEvents(route);
            if (live) return live;
            if (request.method() !== 'GET') {
                writes.push(`${request.method()} ${url.pathname}`);
                return route.fulfill({ status: 405, json: { message: 'This fixture is read-only.' } });
            }
            if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user: admin } });
            if (url.pathname.startsWith('/api/sales/insights/')) {
                return route.fulfill({ json: {
                    cat: 'gold-plain', range: { from: FROM, to: TO }, selection: salesSelection,
                    showrooms: salesShowrooms, branches: [], totals: salesTotals, coverage: salesCoverage,
                    trendRange, trend: salesMonths, trendTotals: salesTotals, karats: [], customers: [], metadata: salesMeta,
                } });
            }
            if (url.pathname === '/api/sales/branches-trend') {
                return route.fulfill({ json: {
                    selection: salesSelection, showrooms: salesShowrooms, trendRange, range: { from: FROM, to: TO },
                    months: salesMonths.map((row) => row.month), monthlyTotals: salesMonths,
                    grandTotal: salesTotals, coverage: salesCoverage, metadata: salesMeta, rows: [],
                } });
            }
            if (url.pathname === '/api/sales/pulse') {
                return route.fulfill({ json: {
                    selection: salesSelection, rangeMode: true,
                    thisMtd: { window: { from: FROM, to: TO }, totals: salesTotals, byCategory: [] },
                    lmMtd: { window: { from: '2026-08-01', to: '2026-08-18' }, totals: salesTotals },
                    lyMtd: { window: { from: '2025-09-01', to: '2025-09-18' }, totals: salesTotals },
                    comparable: { mom: { branchCount: 1, growth: { value: 0 } }, yoy: { branchCount: 1, growth: { value: 0 } } },
                } });
            }
            if (url.pathname === '/api/sales/day') {
                return route.fulfill({ json: { selection: salesSelection, date: url.searchParams.get('date'), totals: salesTotals, coverage: salesCoverage } });
            }
            return route.fulfill({ json: { ...emptyPage, selection: salesSelection, metadata: salesMeta } });
        });

        const page = await context.newPage();
        lastPage = page;
        page.setDefaultTimeout(30000);
        await page.goto(`${base}/sales/gold-plain?from=${FROM}&to=${TO}&branches=AA`, { waitUntil: 'domcontentloaded', timeout: 60000 });

        const sections = [
            ['Selected category', 'Selected category totals'],
            ['Monthly cadence', 'Category context totals'],
            ['Showroom cadence', 'Showroom context totals'],
        ];
        for (const [regionName, cardTitle] of sections) {
            const region = page.getByRole('region', { name: regionName, exact: true });
            await region.waitFor();
            /* Batch 18: the totals are an anvatrix RecordList card (title, meta, figure; labelled facts in its body). */
            const card = region.locator('.ax-list-card').first();
            await card.waitFor();
            assert.equal((await card.locator('.ax-list-title').innerText()).trim(), cardTitle,
                `${regionName}: the card says which total this is`);
            const meta = (await card.locator('.ax-list-meta').allInnerTexts()).map((text) => text.trim());
            assert.ok(meta.every((text) => !/^[\d,.]+$/.test(text)),
                `${regionName}: no unlabelled count under the title — that slot is what made the bill count unreadable (${meta})`);
            await card.locator('button.ax-list-head').click();
            assert.equal(await card.locator('button.ax-list-head').getAttribute('aria-expanded'), 'true');
            const labels = (await card.locator('.ax-list-fact-k').allInnerTexts()).map((text) => text.trim());
            assert.deepEqual(labels, METRIC_LABELS, `${regionName}: all four metrics are labelled`);
            const values = (await card.locator('.ax-list-fact-v').allInnerTexts()).map((text) => text.trim());
            assert.equal((await card.locator('.ax-list-figure').innerText()).trim(), values[labels.indexOf('Sales value')],
                `${regionName}: the figure in the card head is the labelled sales value, never the bill count`);
            assert.equal(values[labels.indexOf('Distinct bills')], '3',
                `${regionName}: the labelled bill count matches the desktop figure`);
            assert.equal(values[labels.indexOf('Source lines')], '6', `${regionName}: source lines stay a separate, labelled figure`);
            report.checks.push(`GAP-09: "${cardTitle}" shows a labelled Distinct bills row of 3 at 390px`);
        }
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'no horizontal page scroll at 390px');
        await page.screenshot({ path: path.join(output, 'gapg4-sales-category-390.png'), fullPage: true });
        lastPage = null;
        await context.close();
    }

    assert.deepEqual(writes, [], 'only the realtime ticket POST is allowed');
    report.passed = true;
} catch (error) {
    report.errors.push(error.message);
    if (lastPage) {
        report.failureUrl = lastPage.url();
        await lastPage.screenshot({ path: path.join(output, 'gapg4-form-guards-failure.png'), fullPage: true }).catch(() => {});
    }
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'gapg4-form-guards.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ passed: true, checks: report.checks.length }));
