import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { sweepPhoneAll } from './helpers/phone-sweep-all.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.SUNAAR_QA_NODE_MODULES ? path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'crm-failure.png');
await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const report = { fixtureOnly: true, checks: [], pageErrors: [], requests: [], misRequests: [], unexpectedWrites: [], appFindings: [], phoneLayout: [] };
const customer = { unique_customer_id: '999/00001', customer_id: '00001', branch_id: 999, branch_code: 'QA',
    branch_name: 'Synthetic showroom for browser verification', customer_name: 'Synthetic Customer With A Deliberately Long Display Name',
    mobile: '0000000000', email: 'synthetic-customer@example.invalid', rso_name: null, birthday: null, anniversary: null,
    created_date: '2026-09-01', last_bill: '2026-09-12', bill_count: 3, net_value: 1234567.89, last_synced_at: '2026-09-13T08:00:00Z' };
const emptyEnvelope = { rows: [], data: [], count: 0, total: 0, pages: 0, page: 1, perPage: 15, resources: [], pagination: { total: 0, pages: 0, page: 1, perPage: 15 } };
const BILL_ID = '2026/999/000001';
/* U202: the bill reached this customer through a current manual link. */
const MANUAL_LINK = { linked_by_name: 'QA Link Reviewer', link_reason: 'Synthetic ambiguous bill confirmed by the customer', linked_at: '2026-09-13T05:30:00Z' };
/* Customer 360 summary in the W3-05 response shape (NUMERIC strings, per-part status). */
const profile = {
    identity: { ...customer, id: '1', rso_emp_code: null, birthday_source: null, birthday_effective: null, birthday_corrected: false,
        anniversary_source: null, anniversary_effective: null, anniversary_corrected: false, dates_corrected_by_name: null, dates_corrected_at: null,
        first_synced_at: '2026-09-01T08:00:00Z', last_source: 'jeweldb_customer_master' },
    access_scope: 'full_business',
    lifetime: { total_bills: 1, lifetime_gross: '1244567.89', lifetime_return: '10000.00', lifetime_net: '1234567.89', first_purchase: '2026-09-12', last_purchase: '2026-09-12' },
    purchase_history: { eligible_bill_count: 1, first_qualifying_purchase: '2026-09-12', last_qualifying_purchase: '2026-09-12', eligible_gross: '1244567.89',
        eligible_returns: '10000.00', eligible_net: '1234567.89', average_bill_value: '1234567.89', last_qualifying_bill_id: BILL_ID, last_qualifying_invoice_no: '000001',
        last_qualifying_net: '1234567.89', excluded_bill_count: 0, ambiguous_bill_count: 0, payment_document_count: 1 },
    category_mix: [],
    summary: {
        as_of: { date: '2026-09-14', at: '2026-09-14T06:00:00Z', timezone: 'Asia/Kolkata' },
        purchase: { status: 'ok', eligible_bill_count: 1, eligible_net: '1234567.89', average_bill_value: '1234567.89',
            last_bill: { unique_bill_id: BILL_ID, invoice_no: '000001', purchase_date: '2026-09-12', net: '1234567.89' } },
        kitty: { status: 'ok', accounts_total: 0, accounts_active: 0, accounts_closed: 0 },
        follow_up: { status: 'ok', tasks_status: 'ok', scheme_status: 'ok', next_task_due_at: null, overdue_tasks: 0, open_tasks: 0, current_assignee_name: null, next_scheme_follow_up_date: null },
        segments: { status: 'ok', inactivity_bucket: 'within_3', inactivity_as_of: '2026-09-14', inactivity_thresholds: { months_3: '2026-06-14', months_6: '2026-03-14', months_12: '2025-09-14' },
            inactivity_reason: 'last_qualifying_purchase', repeat_buyer: false, kitty_member: false },
        identifiers: { canonical_key: customer.unique_customer_id, source_customer_code: customer.customer_id, source: 'jeweldb_customer_master', showroom_namespace: 'QA', showroom_id: 999 },
        occasions: { status: 'ok', next_birthday: null, next_anniversary: null, next_occasion_date: null, next_occasion_type: null, days_until: null },
        dates: { birthday: { source: null, effective: null, corrected: false }, anniversary: { source: null, effective: null, corrected: false }, corrected_by_name: null, corrected_at: null },
        period: null,
    },
    field_ownership: { customer_name: 'source', mobile: 'source', birthday: 'source', anniversary: 'source', follow_up_assignee: 'crm', bills: 'source' },
    sections: { lifetime: 'ok', purchase_history: 'ok', category_mix: 'ok', kitty: 'ok', follow_up: 'ok', segments: 'ok', occasions: 'ok' },
    bills_as_of: '2026-09-13T08:00:00Z', stale: false, stale_reason: null,
    /* U202: the summary applies current manual links and names the corrections it includes. */
    summary_link_basis: { basis: 'source_links_then_current_manual_overrides', link_overrides: 'ok',
        corrections: { bills_added: 1, bills_removed: 0, kitty_accounts_added: 0, kitty_accounts_removed: 0 },
        note: 'The profile summary includes manual link corrections, like the Bills and Kitty sections.' },
};
const billDetail = {
    customer: { unique_customer_id: customer.unique_customer_id },
    bill: { unique_bill_id: BILL_ID, fy_year: 2026, branch_id: 999, branch_code: 'QA', branch_name: 'Synthetic showroom', invoice_no: '000001', bill_first_date: '2026-09-12',
        rso_name: 'Synthetic Agent', doc_count: 1, gross_amt: '1244567.89', return_amt: '10000.00', net_amt: '1234567.89' },
    fy_bounds: { from: '2026-04-01', to: '2027-03-31' },
    status: { status: 'partially_returned', status_label: 'Partially returned', purchase_date: '2026-09-12', line_gross: '1244567.89', line_returns: '10000.00', line_net: '1234567.89' },
    reconciliation: { difference_flagged: false, gross_difference: '0.00', returns_difference: '0.00' },
    items: [{ sale_date: '2026-09-12', source_code: 'QA', tagid: '0001', main_category: 'gold', productcat: 'Necklace', design: 'Synthetic set', qty: 1, nw: '40.100', gw: '41.000', dmdwt: null,
        finalsalepricewithtax: '1244567.89', taxamount: '36249.55', totaldiscount: '0', rso_name: 'Synthetic Agent' }],
    return_lines: [], zero_quantity_lines: [],
    documents: [{ invoice_date: '2026-09-12', doc_id: 'DOC-000001', source_code: 'QA', invoice_amt: '1234567.89', cash: '1234567.89', rso_name: 'Synthetic Agent' }],
    sections: { lines: 'ok', documents: 'ok', status: 'ok' },
    bills_as_of: '2026-09-13T08:00:00Z', stale: false, stale_reason: null,
    link: { method: 'manual', override_id: '41', reason: MANUAL_LINK.link_reason, linked_by_name: MANUAL_LINK.linked_by_name, linked_at: MANUAL_LINK.linked_at },
};
let mode = 'success';
let releaseList;
let waitingList;
try {
    const context = await browser.newContext();
    const syntheticUser = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'QA Fixture', role_display: 'Super Admin' };
    await context.addInitScript(({ user, origin }) => {
        /* New tabs start on about:blank, which has no storage access. */
        if (window.location.origin !== origin) return;
        localStorage.setItem('sunaar.token', 'isolated-test-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(user));
    }, { user: syntheticUser, origin: new URL(base).origin });
    await context.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (!url.pathname.startsWith('/api')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        /* Read-only pages: the realtime ticket POST (and its stream) is the one
           write allowed; any other write fails the run. */
        const live = answerLiveEvents(route); if (live) return live;
        const endpoint = url.pathname.slice(4);
        const method = route.request().method();
        if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
            report.unexpectedWrites.push(`${method} ${endpoint}`);
            return route.fulfill({ status: 500, json: { message: 'Unexpected write in the CRM fixture.' } });
        }
        if (endpoint.startsWith('/crm')) report.requests.push({ endpoint, page: url.searchParams.get('page'), section: url.searchParams.get('section') });
        let data = emptyEnvelope;
        if (endpoint === '/auth/me') data = { user: syntheticUser };
        if (endpoint === '/crm/customers/filter-options') data = { showrooms: [{ branch_id: 999, code: 'QA', name: 'Synthetic showroom' }] };
        if (endpoint === '/crm/customers') {
            if (mode === 'slow') await waitingList;
            if (mode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic unavailable service' } });
            const page = Number(url.searchParams.get('page')) || 1;
            data = mode === 'empty' ? emptyEnvelope : { page, pages: 2, total: 16, perPage: 15,
                rows: Array.from({ length: page === 1 ? 15 : 1 }, (_, i) => ({ ...customer,
                    unique_customer_id: `999/${String(i + (page === 1 ? 1 : 16)).padStart(5, '0')}`,
                    customer_id: String(i + (page === 1 ? 1 : 16)).padStart(5, '0'),
                    customer_name: i === 0 && page === 1 ? customer.customer_name : `Synthetic Customer ${i + (page === 1 ? 1 : 16)}` })) };
        }
        if (endpoint === '/crm/customer-mis') {
            const misPage = Number(url.searchParams.get('page')) || 1;
            report.misRequests.push({ from: url.searchParams.get('from'), to: url.searchParams.get('to'), page: misPage });
            data = { page: misPage, pages: 2, total: 16, perPage: 15, thresholds: [], showrooms: [],
                summary: { net_amount: '1600.00', eligible_bills: 16, purchasing_customers: 16, repeat_customers: 0 },
                rows: Array.from({ length: misPage === 1 ? 15 : 1 }, (_, i) => {
                    const n = i + (misPage === 1 ? 1 : 16);
                    return { unique_customer_id: `999/${String(n).padStart(5, '0')}`, customer_code: String(n).padStart(5, '0'), customer_name: `Synthetic MIS Customer ${n}`,
                        branch_code: 'QA', cohort: 'existing', recency: 'within_3', first_observed_purchase: '2026-01-11', last_observed_purchase: '2026-09-12',
                        period_bill_count: 1, period_net: '100.00' };
                }) };
        }
        if (endpoint.startsWith('/crm/customer/')) data = profile;
        if (endpoint === '/crm/customers/records') {
            const section = url.searchParams.get('section');
            data = section === 'bills' ? { page: 1, pages: 1, total: 1, perPage: 15, status: 'ok', bills_as_of: '2026-09-13T08:00:00Z', stale: false, stale_reason: null,
                link_overrides: 'ok',
                rows: [{ unique_bill_id: BILL_ID, invoice_no: '000001', branch_code: 'QA', bill_first_date: '2026-09-12', rso_name: 'Synthetic Agent', gross_amt: '1244567.89', return_amt: '10000.00', net_amt: '1234567.89', cash: '1234567.89',
                    link_method: 'manual', link_override_id: '41', ...MANUAL_LINK }] }
                : { ...emptyEnvelope, status: 'ok' };
        }
        if (endpoint === '/crm/customers/bill') {
            if (url.searchParams.get('billId') !== BILL_ID || url.searchParams.get('customerId') !== customer.unique_customer_id) return route.fulfill({ status: 404, json: { message: 'Bill not found for this customer.' } });
            data = billDetail;
        }
        return route.fulfill({ status: 200, json: data });
    });
    const page = await context.newPage();
    page.on('pageerror', e => report.pageErrors.push(e.message));
    /* The directory card shows the customer link in its head and again in its
       facts: both are the same link to the same profile. */
    const customerLink = (target, name) => target.getByRole('link', { name, exact: true }).first();
    /* Dates are the anvatrix DateField: a read-only input that opens a month
       picker; step the months to the target and pick the day. */
    const pickDate = async (target, input, ymd) => {
        const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const [year, month, day] = ymd.split('-').map(Number);
        await input.click();
        const pop = target.locator('.ax-dp-head').last().locator('..');
        for (let step = 0; step < 60; step++) {
            const [shownMonth, shownYear] = (await pop.locator('.ax-dp-switch').innerText()).trim().split(/\s+/);
            const delta = (year - Number(shownYear)) * 12 + (month - 1 - MONTHS.indexOf(shownMonth));
            if (delta === 0) break;
            await pop.getByRole('button', { name: delta < 0 ? 'Previous month' : 'Next month', exact: true }).click();
        }
        await pop.locator('.ax-dp-day:not([data-outside])').getByText(String(day), { exact: true }).click();
    };
    const identityReady = (target) => target.getByRole('region', { name: 'Customer Identity', exact: true }).getByText('Source record', { exact: true }).waitFor();
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/crm/customers`);
        await customerLink(page, customer.customer_name).waitFor({ timeout: 10000 }).catch(async error => {
            report.failureBody = await page.locator('body').innerText();
            await page.screenshot({ path: path.join(output, 'crm-failure.png'), fullPage: true });
            throw error;
        });
        await page.evaluate(() => document.fonts.ready);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Directory overflow at ${width}`);
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `customer-directory-${width}.png`), fullPage: true });
        /* The phone Filters sheet replaces the inline filters below 600px (Tools). */
        if (width < 600) {
            await page.getByRole('button', { name: 'Filters', exact: true }).click();
            const dialog = page.getByRole('dialog', { name: 'Filters', exact: true });
            await dialog.getByRole('button', { name: /^Showrooms?$/ }).first().click();
            await page.keyboard.press('Escape');
            assert.equal(await dialog.isVisible(), true, 'Dropdown Escape keeps filters open');
            await page.keyboard.press('Escape');
            /* A dialog closes on Escape. Recorded and asserted at the end (it
               fails the run), then closed with Done so the rest still runs. */
            if (!await dialog.waitFor({ state: 'hidden', timeout: 3000 }).then(() => true, () => false)) {
                report.appFindings.push(`Escape does not close the phone Filters dialog at ${width}`);
                await dialog.getByRole('button', { name: 'Done', exact: true }).click();
                await dialog.waitFor({ state: 'hidden' });
            }
        }
        await page.getByRole('button', { name: 'Next page', exact: true }).click();
        await customerLink(page, 'Synthetic Customer 16').waitFor();
        assert.match(await page.locator('.ax-pager-page').textContent(), /Page\s*2/);
        await page.getByRole('button', { name: 'First page', exact: true }).click();
        await customerLink(page, customer.customer_name).click();
        await identityReady(page);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Profile overflow at ${width}`);
        assert.match(await page.getByRole('region', { name: 'Customer Identity', exact: true }).innerText(), /0000000000/);
        assert.equal(await page.getByRole('button', { name: 'Customer directory', exact: true }).count(), 1, 'Profile opened from the directory returns through history');
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `customer-profile-${width}.png`), fullPage: true });
        /* U202: the summary names the manual corrections it includes. */
        await page.getByText('The profile summary includes manual link corrections, like the Bills and Kitty sections. Included here: 1 bill added.', { exact: true }).waitFor();
        /* U069: the records are tabs of the rebuilt profile. */
        const records = page.getByRole('region', { name: 'Customer records', exact: true });
        /* The tab counts settle as each list loads ("No data" -> "0"), which
           reflows the tab strip under a pointer; the tab is chosen with the
           keyboard (focus + Enter), the way the tablist is operated anyway. */
        const selectTab = async (name) => {
            const tab = records.getByRole('tab', { name });
            await tab.focus();
            await page.keyboard.press('Enter');
            await page.waitForFunction((id) => document.getElementById(id)?.getAttribute('aria-selected') === 'true', await tab.getAttribute('id'));
        };
        await selectTab(/^Bills\b/);
        const bills = page.getByRole('tabpanel', { name: /^Bills\b/ });
        /* Each bill is a card; opening it shows that bill's detail in the card. */
        /* The opened bill holds lists of its own (lines, documents), so only
           the top-level cards and their own heads are used. */
        const billCard = bills.locator('.ax-list-card').filter({ has: page.locator(':scope > .ax-list-head', { hasText: '000001' }) }).first();
        const billButton = billCard.locator(':scope > button.ax-list-head');
        await billButton.waitFor();
        /* U202: a manually linked bill carries a Manual link badge whose tooltip
           says who linked it, when and why; the opened bill states it as text
           (checked below), which is what a phone user reads. */
        const manualBadge = billButton.locator('.ax-list-meta').filter({ hasText: /^Manual link$/i }).first();
        await manualBadge.waitFor();
        assert.match(await manualBadge.getAttribute('title'), /^Manually linked by QA Link Reviewer on .+ · Reason: Synthetic ambiguous bill confirmed by the customer$/,
            `The Manual link badge names who, when and why at ${width}`);
        await billButton.click();
        assert.equal(await billButton.getAttribute('aria-expanded'), 'true', `The bill opens at ${width}`);
        const detail = billCard.locator('.ax-list-body .customer360-detail').first();
        await detail.getByText(/DOC-000001/).first().waitFor();
        assert.ok(await detail.getByText(/DOC-000001/).first().isVisible(), `The opened bill shows its documents at ${width}`);
        const detailText = await detail.innerText();
        assert.match(detailText, /FY 2026-27 · 01-Apr-2026 – 31-Mar-2027/);
        assert.match(detailText, /Manual link[\s\S]*Manually linked by QA Link Reviewer/i, `The bill detail shows the manual link at ${width}`);
        await selectTab(/^Kitty\b/);
        const kitty = page.getByRole('tabpanel', { name: /^Kitty\b/ });
        await kitty.locator('.ax-empty:visible').getByText('No linked Kitty accounts', { exact: true }).waitFor();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Profile sections overflow at ${width}`);
        report.checks.push({ width, directory: 'pass', profile: 'pass', paging: 'pass', missingKitty: 'pass', billDetail: 'pass', manualLinkBadge: 'pass', summaryLinkBasis: 'pass' });
    }
    /* C360-18: the in-page back control walks history, so browser Back from
       the restored directory never returns to the profile. A deep link with no
       list state falls back to a plain directory link. */
    for (const width of [360, 1440]) {
        const fresh = await context.newPage();
        fresh.on('pageerror', e => report.pageErrors.push(e.message));
        await fresh.setViewportSize({ width, height: 900 });
        await fresh.goto(`${base}/crm/customers`);
        await customerLink(fresh, customer.customer_name).click();
        await identityReady(fresh);
        const entriesOnProfile = await fresh.evaluate(() => history.length);
        await fresh.getByRole('button', { name: 'Customer directory', exact: true }).click();
        await fresh.waitForURL((url) => url.pathname === '/crm/customers');
        await customerLink(fresh, customer.customer_name).waitFor();
        assert.equal(await fresh.evaluate(() => history.length), entriesOnProfile, 'In-page back does not push a new directory entry');
        await fresh.goBack();
        assert.doesNotMatch(fresh.url(), /\/crm\/customer\//, 'Browser Back after in-page back does not loop to the profile');
        await fresh.close();

        const deep = await context.newPage();
        deep.on('pageerror', e => report.pageErrors.push(e.message));
        await deep.setViewportSize({ width, height: 900 });
        await deep.goto(`${base}/crm/customer/${customer.unique_customer_id}`);
        await identityReady(deep);
        assert.equal(await deep.getByRole('button', { name: 'Customer directory', exact: true }).count(), 0);
        await deep.getByRole('link', { name: 'Customer directory', exact: true }).click();
        await deep.waitForURL((url) => url.pathname === '/crm/customers');
        await deep.close();
        report.checks.push({ width, backNavigation: 'pass', deepLinkBack: 'pass' });
    }
    /* C360-18 (Customer MIS), U215: the MIS keeps its applied filters in its
       own history entry, so with that entry in history the profile's back
       control walks back one entry, as from the directory. The applied dates
       and page come back, no entry is pushed, and browser Back never returns
       to the profile. */
    for (const width of [360, 1440]) {
        const mis = await context.newPage();
        mis.on('pageerror', e => report.pageErrors.push(e.message));
        await mis.setViewportSize({ width, height: 900 });
        report.misRequests = [];
        const misRequested = async (predicate, label) => {
            for (let attempt = 0; attempt < 100 && !report.misRequests.some(predicate); attempt++) await mis.waitForTimeout(100);
            assert.ok(report.misRequests.some(predicate), label);
        };
        await mis.goto(`${base}/crm/customer-mis`);
        await mis.getByRole('link', { name: 'Synthetic MIS Customer 1', exact: true }).first().waitFor({ timeout: 15000 });
        const misFrom = mis.getByRole('textbox', { name: 'Purchase from · IST', exact: true });
        if (width < 600) {
            await mis.getByRole('button', { name: /^Filters/ }).first().click();
            const dialog = mis.getByRole('dialog', { name: 'Filters', exact: true });
            await pickDate(mis, dialog.getByRole('textbox', { name: 'Purchase from · IST', exact: true }), '2026-01-01');
            await dialog.getByRole('button', { name: 'Done', exact: true }).click();
            await dialog.waitFor({ state: 'hidden' });
        } else {
            await pickDate(mis, misFrom.first(), '2026-01-01');
        }
        await mis.getByRole('button', { name: 'Apply report', exact: true }).first().click();
        await misRequested((request) => request.from === '2026-01-01' && request.page === 1, `MIS applies the report dates at ${width}`);
        await mis.getByRole('button', { name: 'Next page', exact: true }).first().click();
        const pageTwoCustomer = mis.getByRole('link', { name: 'Synthetic MIS Customer 16', exact: true }).first();
        await pageTwoCustomer.waitFor();
        await misRequested((request) => request.from === '2026-01-01' && request.page === 2, `MIS pages within the applied dates at ${width}`);
        await pageTwoCustomer.click();
        await identityReady(mis);
        const toolbar = mis.locator('.customer360-toolbar').first();
        assert.equal(await toolbar.getByRole('link', { name: 'Customer purchase MIS', exact: true }).count(), 0, 'no replace-link while the MIS is in history');
        await mis.getByText(/^Returning to the Customer purchase MIS: purchases 01-Jan-2026 – \d{2}-[A-Z][a-z]{2}-\d{4} · no other filters · page 2$/).waitFor();
        const entriesOnProfile = await mis.evaluate(() => history.length);
        report.misRequests = [];
        await toolbar.getByRole('button', { name: 'Customer purchase MIS', exact: true }).click();
        await mis.waitForURL((url) => url.pathname === '/crm/customer-mis');
        await mis.getByRole('link', { name: 'Synthetic MIS Customer 16', exact: true }).first().waitFor();
        /* The MIS report query may answer from its 60s cache, so the restored
           state is read from the page; any request it does make must match. */
        assert.ok(report.misRequests.every((request) => request.from === '2026-01-01' && request.page === 2),
            `Any MIS reload after the return uses the applied dates and page at ${width}`);
        /* The from field is inside the phone Filters sheet below 600px, so its
           value is read from the DOM; the applied-dates note is the visible proof. */
        assert.equal(await mis.locator('input[aria-label="Purchase from · IST"]').first().inputValue(), '01-Jan-2026',
            `The MIS reopens with the applied from date at ${width}`);
        await mis.getByText(/^Applied purchase dates: 01-Jan-2026 – /).first().waitFor();
        assert.match(await mis.locator('.ax-pager-page').first().textContent(), /Page\s*2/, `The MIS reopens on the applied page at ${width}`);
        assert.equal(await mis.evaluate(() => history.length), entriesOnProfile, 'The MIS return walks back instead of pushing an entry');
        await mis.goBack();
        await mis.waitForTimeout(500);
        assert.doesNotMatch(mis.url(), /\/crm\/customer\//, 'Browser Back after the MIS return does not reach the profile');
        assert.equal(await mis.getByRole('region', { name: 'Customer Identity', exact: true }).count(), 0);
        await mis.close();
        report.checks.push({ width, misBackNavigation: 'pass' });
    }
    /* Phone layout (owner, 24-Sep-2026): the directory, a profile and the
       Customer MIS at 360 / 390 / 430 on a touch screen - one top edge and
       height per control line, nothing past the edge, 44px targets
       (helpers/mobile-probe.mjs). */
    for (const [route, ready] of [
        ['/crm/customers', () => customerLink(page, customer.customer_name).waitFor({ timeout: 15000 })],
        [`/crm/customer/${customer.unique_customer_id}`, () => identityReady(page)],
        ['/crm/customer-mis', () => page.getByRole('link', { name: 'Synthetic MIS Customer 1', exact: true }).first().waitFor({ timeout: 15000 })],
    ]) {
        await sweepPhoneAll(page, `crm ${route}`, {
            results: report.phoneLayout,
            shots: output,
            open: async () => { await page.goto(`${base}${route}`); await ready(); },
        });
    }
    report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        mode = 'slow';
        waitingList = new Promise(resolve => { releaseList = resolve; });
        await page.goto(`${base}/crm/customers`);
        const region = page.locator('#customer-directory-panel-customers');
        await region.locator('.ax-skel-group').first().waitFor();
        mode = 'empty'; releaseList();
        /* Each state is told apart by its copy and its structure: the empty
           directory has no alert and no retry; the error is an alert with one. */
        await region.locator('.ax-empty:visible').filter({ hasText: 'No customer records yet' }).first().waitFor();
        assert.equal(await region.locator('[role="alert"]').count(), 0, `Empty directory is not rendered as an error at ${width}`);
        assert.equal(await region.getByRole('button', { name: /^(Try again|Retry)$/ }).count(), 0, `Empty directory offers no retry at ${width}`);
        mode = 'error';
        await page.reload();
        const errorState = region.locator('[role="alert"]').filter({ hasText: 'Customer records could not load' }).filter({ hasText: 'Try again.' });
        await errorState.first().waitFor({ timeout: 15000 });
        assert.equal(await errorState.getByRole('button', { name: 'Retry', exact: true }).count(), 1, `Directory error offers its retry at ${width}`);
        assert.equal(await region.locator('.ax-empty:visible').count(), 0, `Failed directory is not rendered as empty at ${width}`);
        // Retired: pre-batch-18 design (loading/empty/error kept one fixed-height .app-data-table region, no height shift).
        report.checks.push({ width, loading: 'pass', empty: 'pass', error: 'pass' });
    }
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.unexpectedWrites, [], 'no write other than the events ticket');
    assert.deepEqual(report.appFindings, [], 'accessibility: Escape closes the phone Filters dialog');
} finally {
    releaseList?.();
    await fs.writeFile(path.join(output, 'crm-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors }, null, 2));
