import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.SUNAAR_QA_NODE_MODULES ? path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'crm-failure.png');
await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const report = { fixtureOnly: true, checks: [], pageErrors: [], requests: [], misRequests: [], unexpectedWrites: [] };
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
    const identityReady = (target) => target.getByRole('region', { name: 'Customer Identity', exact: true }).getByText('Source record', { exact: true }).waitFor();
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/crm/customers`);
        await page.getByRole('link', { name: customer.customer_name, exact: true }).waitFor({ timeout: 10000 }).catch(async error => {
            report.failureBody = await page.locator('body').innerText();
            await page.screenshot({ path: path.join(output, 'crm-failure.png'), fullPage: true });
            throw error;
        });
        await page.evaluate(() => document.fonts.ready);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Directory overflow at ${width}`);
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `customer-directory-${width}.png`), fullPage: true });
        if (width < 768) {
            await page.getByRole('button', { name: 'Filters', exact: true }).click();
            const dialog = page.getByRole('dialog', { name: 'Filters', exact: true });
            await dialog.getByRole('combobox', { name: /^Showrooms?$/ }).first().click();
            await page.keyboard.press('Escape');
            assert.equal(await dialog.isVisible(), true, 'Dropdown Escape keeps filters open');
            await page.keyboard.press('Escape');
            await dialog.waitFor({ state: 'hidden' });
        }
        await page.getByRole('button', { name: 'Next page', exact: true }).click();
        await page.getByRole('link', { name: 'Synthetic Customer 16', exact: true }).waitFor();
        assert.match(await page.locator('.app-pagination__page-status').textContent(), /Page 2/);
        await page.getByRole('button', { name: 'First page', exact: true }).click();
        await page.getByRole('link', { name: customer.customer_name, exact: true }).click();
        await identityReady(page);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Profile overflow at ${width}`);
        assert.match(await page.getByRole('region', { name: 'Customer Identity', exact: true }).innerText(), /0000000000/);
        assert.equal(await page.getByRole('button', { name: 'Customer directory', exact: true }).count(), 1, 'Profile opened from the directory returns through history');
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `customer-profile-${width}.png`), fullPage: true });
        /* U202: the summary names the manual corrections it includes. */
        await page.getByText('The profile summary includes manual link corrections, like the Bills and Kitty sections. Included here: 1 bill added.', { exact: true }).waitFor();
        /* U069: the records are tabs of the rebuilt profile. */
        const records = page.getByRole('region', { name: 'Customer records', exact: true });
        await records.getByRole('tab', { name: /^Bills\b/ }).click();
        const bills = page.getByRole('tabpanel', { name: /^Bills\b/ });
        const billButton = bills.getByRole('button', { name: 'Show Bill detail for bill 000001 FY 2026-27', exact: true });
        await billButton.waitFor();
        /* U202: a manually linked bill carries a Manual link badge; the tooltip
           (desktop) or the card field (phone) says who linked it, when and why. */
        if (width < 768) {
            assert.match(await bills.innerText(), /Manual link · Manually linked by QA Link Reviewer on .+ · Reason: Synthetic ambiguous bill confirmed by the customer/i,
                `The phone card names the manual link at ${width}`);
        } else {
            const manualBadge = bills.locator('.customer360-status:visible').filter({ hasText: /^Manual link$/i }).first();
            await manualBadge.waitFor();
            assert.match(await manualBadge.getAttribute('title'), /^Manually linked by QA Link Reviewer on .+ · Reason: Synthetic ambiguous bill confirmed by the customer$/,
                `The Manual link badge names who, when and why at ${width}`);
        }
        await billButton.click();
        const detail = page.getByRole('region', { name: 'Bill detail for bill 000001 FY 2026-27 details', exact: true });
        await detail.getByText(/DOC-000001/).first().waitFor();
        const detailText = await detail.innerText();
        assert.match(detailText, /FY 2026-27 · 01-Apr-2026 – 31-Mar-2027/);
        assert.match(detailText, /Manual link[\s\S]*Manually linked by QA Link Reviewer/i, `The bill detail shows the manual link at ${width}`);
        await records.getByRole('tab', { name: /^Kitty\b/ }).click();
        const kitty = page.getByRole('tabpanel', { name: /^Kitty\b/ });
        await kitty.locator('.app-data-table__empty:visible').getByText('No Linked Kitty Accounts', { exact: true }).waitFor();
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
        await fresh.getByRole('link', { name: customer.customer_name, exact: true }).click();
        await identityReady(fresh);
        const entriesOnProfile = await fresh.evaluate(() => history.length);
        await fresh.getByRole('button', { name: 'Customer directory', exact: true }).click();
        await fresh.waitForURL((url) => url.pathname === '/crm/customers');
        await fresh.getByRole('link', { name: customer.customer_name, exact: true }).waitFor();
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
        if (width < 768) {
            await mis.getByRole('button', { name: /^Filters/ }).first().click();
            const dialog = mis.getByRole('dialog', { name: 'Filters', exact: true });
            await dialog.locator('input[type="date"]').first().fill('2026-01-01');
            await dialog.getByRole('button', { name: 'Apply report', exact: true }).click();
            await dialog.waitFor({ state: 'hidden' });
        } else {
            await mis.locator('.app-filter-bar__desktop input[type="date"]').first().fill('2026-01-01');
            await mis.getByRole('button', { name: 'Apply report', exact: true }).first().click();
        }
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
        assert.equal(await mis.locator('.app-filter-bar__desktop input[type="date"]').first().inputValue(), '2026-01-01',
            `The MIS reopens with the applied from date at ${width}`);
        assert.match(await mis.locator('.app-pagination__page-status').first().textContent(), /Page 2/, `The MIS reopens on the applied page at ${width}`);
        assert.equal(await mis.evaluate(() => history.length), entriesOnProfile, 'The MIS return walks back instead of pushing an entry');
        await mis.goBack();
        await mis.waitForTimeout(500);
        assert.doesNotMatch(mis.url(), /\/crm\/customer\//, 'Browser Back after the MIS return does not reach the profile');
        assert.equal(await mis.getByRole('region', { name: 'Customer Identity', exact: true }).count(), 0);
        await mis.close();
        report.checks.push({ width, misBackNavigation: 'pass' });
    }
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        mode = 'slow';
        waitingList = new Promise(resolve => { releaseList = resolve; });
        await page.goto(`${base}/crm/customers`);
        await page.locator('.app-data-table').waitFor();
        const region = page.locator('.app-data-table');
        const loadingHeight = (await region.boundingBox()).height;
        mode = 'empty'; releaseList();
        /* Each state is told apart by its copy and its structure: the empty
           directory has no alert and no retry; the error is an alert with one. */
        await page.locator('.app-data-table__empty:visible').filter({ hasText: 'No Customer Records Yet' }).first().waitFor();
        assert.equal(await page.locator('.app-data-table [role="alert"]').count(), 0, `Empty directory is not rendered as an error at ${width}`);
        assert.equal(await region.getByRole('button', { name: 'Try again', exact: true }).count(), 0, `Empty directory offers no retry at ${width}`);
        const emptyHeight = (await region.boundingBox()).height;
        mode = 'error';
        await page.reload();
        const errorState = page.locator('.app-data-table [role="alert"]').filter({ hasText: 'Customer records could not load. Try again.' });
        await errorState.first().waitFor({ timeout: 15000 });
        assert.equal(await errorState.getByRole('button', { name: 'Try again', exact: true }).count(), 1, `Directory error offers its retry at ${width}`);
        assert.equal(await page.locator('.app-data-table__empty:visible').count(), 0, `Failed directory is not rendered as empty at ${width}`);
        const errorHeight = (await page.locator('.app-data-table').boundingBox()).height;
        assert.ok(Math.abs(emptyHeight - errorHeight) <= 2, `Empty/error region shifts at ${width}`);
        assert.ok(Math.abs(loadingHeight - emptyHeight) <= 2, `Loading/empty region shifts at ${width}`);
        report.checks.push({ width, loadingHeight, emptyHeight, errorHeight });
    }
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.unexpectedWrites, [], 'no write other than the events ticket');
} finally {
    releaseList?.();
    await fs.writeFile(path.join(output, 'crm-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors }, null, 2));
