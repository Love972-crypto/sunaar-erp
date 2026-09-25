/* Design cleanup DESIGN-R3-G3 — Customer 360 loading, empty and short-list
 * states (D-Customer-360-profile-web-14).
 *
 * Every /api call is answered with synthetic data: no backend, database or
 * external service is reached, and any other origin is aborted. The shell's
 * realtime ticket POST (and its stream) is the one allowed non-GET; any other
 * write is recorded and fails the run.
 *
 * What it proves:
 *   1. While the first profile load runs, the Current card carries its plain
 *      "Current" title and NO as-of chip ("As-of time not recorded" would
 *      state a stamp nothing has read yet), and the Bills tab shows no Link
 *      coverage list of "—" values. Both appear as soon as the profile lands.
 *   2. A related list that loaded with no record shows no pager: the empty
 *      Timeline, the empty Possible related records and a bill's empty Return
 *      lines carry no "Total pages: 0 | Records: 0 · Page 0". A list with
 *      records keeps its fixed-50 footer (Records: 5, Page 1), and so do the
 *      bill's own item lines.
 *   3. Category Mix and Possible Related Records are short lists: every row
 *      shows, with no pager.
 *
 * Batch-18 anvatrix UI: the tables are RecordList cards (.ax-list-card), the
 * footer is the anvatrix Pager (nav.ax-pager) and a section title is its h2.
 * Retired: pre-batch-18 design (the compact AppDataTable frame reserving a
 * smaller min-height than the 7-row operational list; RecordList reserves none).
 *
 * Widths 390 and 1440, no horizontal overflow.
 *
 *   SUNAAR_QA_BASE=http://127.0.0.1:5466 SUNAAR_QA_NODE_MODULES=<dir> \
 *     node web/test/design-r3-g3-customer360.browser.mjs
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { sweepPhoneAll } from './helpers/phone-sweep-all.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.SUNAAR_QA_NODE_MODULES ? path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5466';
const output = evidenceDir();
clearStaleFailure(output, 'design-r3-g3-customer360-failure.png');

const WIDTHS = process.env.SUNAAR_QA_WIDTHS ? process.env.SUNAAR_QA_WIDTHS.split(',').map(Number) : [390, 1440];
const KEY = '999/00482';
const EMPTY_KEY = '999/00999';
const user = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'QA Fixture', role_display: 'Super Admin', branch_ids: [] };
const report = { fixtureOnly: true, checks: [], pageErrors: [], blockedExternal: [], unexpectedWrites: [], phoneLayout: [] };
const state = { holdProfile: null };

const modes = (values = {}) => Object.fromEntries(['cash', 'cc', 'cheque', 'cn', 'neft', 'upi', 'app', 'adv', 'bok', 'coa', 'gep', 'grn', 'ibt', 'sep', 'sls', 'credit'].map((key) => [key, values[key] ?? '0']));
const envelope = (rows, extra = {}) => ({ rows, total: rows.length, pages: rows.length ? 1 : 0, page: 1, perPage: 50, status: 'ok', ...extra });

const identity = (empty) => ({
    id: empty ? '42' : '41', unique_customer_id: empty ? EMPTY_KEY : KEY, customer_id: empty ? '00999' : '00482',
    customer_name: empty ? 'Synthetic New Customer' : 'Synthetic Sample Customer', branch_id: 999, branch_code: 'SA',
    branch_name: 'Sample showroom A', mobile: '0000000214', email: 'synthetic@example.invalid',
    rso_name: 'Synthetic Owner', rso_emp_code: 900112, created_date: empty ? '2026-09-10' : '2023-04-04',
    birthday: null, anniversary: null,
    birthday_source: null, birthday_effective: null, birthday_corrected: false,
    anniversary_source: null, anniversary_effective: null, anniversary_corrected: false,
    first_synced_at: '2024-01-02T03:00:00Z', last_synced_at: '2026-09-14T02:30:00Z', last_source: 'jeweldb_customer_master',
});

const CATEGORY_MIX = [
    { cat: 'gold', pieces: 5, gross_value: '254800.00', return_value: '18500.00' },
    { cat: 'diamond', pieces: 1, gross_value: '60000.00', return_value: '0.00' },
    { cat: 'pjws', pieces: 1, gross_value: '20000.00', return_value: '0.00' },
    { cat: 'others', pieces: 2, gross_value: '8000.00', return_value: '0.00' },
];

const profileBody = (id) => {
    const empty = id === EMPTY_KEY;
    return {
        identity: identity(empty), access_scope: 'full_business', contact_masked: false,
        contact_preference: { storage: 'configured', restriction: 'unknown', restricted: false },
        lifetime: empty
            ? { total_bills: 0, lifetime_gross: '0.00', lifetime_return: '0.00', lifetime_net: '0.00', first_purchase: null, last_purchase: null }
            : { total_bills: 5, lifetime_gross: '342800.00', lifetime_return: '18500.00', lifetime_net: '324300.00', first_purchase: '2023-10-18', last_purchase: '2026-06-02' },
        purchase_history: empty
            ? { eligible_bill_count: 0, first_qualifying_purchase: null, last_qualifying_purchase: null, eligible_gross: '0.00', eligible_returns: '0.00',
                eligible_net: '0.00', average_bill_value: null, last_qualifying_bill_id: null, last_qualifying_invoice_no: null, last_qualifying_net: null,
                excluded_bill_count: 0, ambiguous_bill_count: 0, payment_document_count: 0 }
            : { eligible_bill_count: 4, first_qualifying_purchase: '2023-10-18', last_qualifying_purchase: '2026-06-02',
                eligible_gross: '342800.00', eligible_returns: '18500.00', eligible_net: '324300.00', average_bill_value: '81075.00',
                last_qualifying_bill_id: '2026/999/0418', last_qualifying_invoice_no: '0418', last_qualifying_net: '112000.00',
                excluded_bill_count: 1, ambiguous_bill_count: 0, payment_document_count: 6 },
        category_mix: empty ? [] : CATEGORY_MIX,
        summary: {
            as_of: { date: '2026-09-14', at: '2026-09-14T06:00:00Z', timezone: 'Asia/Kolkata' },
            purchase: empty
                ? { status: 'ok', eligible_bill_count: 0, eligible_net: '0.00', average_bill_value: null, last_bill: null }
                : { status: 'ok', eligible_bill_count: 4, eligible_net: '324300.00', average_bill_value: '81075.00',
                    last_bill: { unique_bill_id: '2026/999/0418', invoice_no: '0418', purchase_date: '2026-06-02', net: '112000.00' } },
            kitty: { status: 'ok', accounts_total: empty ? 0 : 1, accounts_active: empty ? 0 : 1, accounts_closed: 0 },
            follow_up: { status: 'ok', tasks_status: 'ok', scheme_status: 'ok', next_task_due_at: null, overdue_tasks: 0, open_tasks: 0,
                current_assignee_name: null, next_scheme_follow_up_date: null },
            segments: { status: 'ok', inactivity_bucket: empty ? 'never_purchased' : 'months_3_6', inactivity_as_of: '2026-09-14',
                inactivity_reason: empty ? 'no_qualifying_purchase_in_complete_history' : 'last_qualifying_purchase',
                repeat_buyer: !empty, kitty_member: !empty, history_start: '2023-04-01' },
            identifiers: { canonical_key: empty ? EMPTY_KEY : KEY, source_customer_code: empty ? '00999' : '00482',
                source: 'jeweldb_customer_master', showroom_namespace: 'SA', showroom_id: 999 },
            occasions: { status: 'ok', next_occasion_date: null },
            dates: { birthday: { source: null, effective: null, corrected: false }, anniversary: { source: null, effective: null, corrected: false } },
            shared_mobile_records: empty ? 0 : 1,
            period: null,
        },
        field_ownership: { customer_name: 'source', customer_id: 'source', mobile: 'source', email: 'source', showroom: 'source', rso_name: 'source',
            created_date: 'source', birthday: 'crm', anniversary: 'crm', follow_up_assignee: 'crm', contact_preference: 'crm',
            bills: 'source', payments: 'source', kitty_accounts: 'source' },
        sections: { lifetime: 'ok', purchase_history: 'ok', category_mix: 'ok', kitty: 'ok', follow_up: 'ok', segments: 'ok', occasions: 'ok' },
        bills_as_of: '2026-09-14T00:30:00Z', stale: false, stale_reason: null,
        history_basis: 'all_available_linked_records',
        financial_coverage: { receivable: 'source_unavailable', unallocated_credit: 'source_unavailable', kitty_collection_ledger: 'source_unavailable', full_lifetime_history: 'not_verified' },
    };
};

const bills = [
    { unique_bill_id: '2026/999/0418', invoice_no: '0418', bill_first_date: '2026-06-02', branch_code: 'SA', rso_name: 'Synthetic Owner', gross_amt: '112000.00', return_amt: '0', net_amt: '112000.00', ...modes({ upi: '112000.00' }) },
    { unique_bill_id: '2025/999/0960', invoice_no: '0960', bill_first_date: '2026-01-11', branch_code: 'SA', rso_name: 'Synthetic Owner', gross_amt: '142800.00', return_amt: '18500.00', net_amt: '124300.00', ...modes({ cash: '124300.00' }) },
    { unique_bill_id: '2024/999/1105', invoice_no: '1105', bill_first_date: '2024-11-09', branch_code: 'SA', rso_name: 'Synthetic Owner', gross_amt: '28000.00', return_amt: '0', net_amt: '28000.00', ...modes({ cash: '28000.00' }) },
    { unique_bill_id: '2023/999/0712', invoice_no: '0712', bill_first_date: '2023-10-18', branch_code: 'SA', rso_name: 'Synthetic Owner', gross_amt: '60000.00', return_amt: '0', net_amt: '60000.00', ...modes({ neft: '60000.00' }) },
    { unique_bill_id: '2024/999/0333', invoice_no: '0333', bill_first_date: '2024-12-01', branch_code: 'SA', rso_name: 'Synthetic Owner', gross_amt: '0.00', return_amt: '0', net_amt: '0.00', ...modes({ adv: '10000.00' }) },
];

/* The empty customer has no record in any section; the sample customer has
   bills and one possible related record, and an empty timeline is not needed
   there (the empty pager is proved on the empty customer). */
const recordsBody = (id, section) => {
    if (id === EMPTY_KEY) {
        if (section === 'bills' || section === 'payments') return envelope([], { bills_as_of: '2026-09-14T00:30:00Z', stale: false, stale_reason: null });
        if (section === 'calls') return envelope([], { sources: { scheme_calling: { status: 'ok', total: 0 }, follow_up: { status: 'ok', total: 0 }, celebration: { status: 'ok', total: 0 } } });
        if (section === 'timeline') return envelope([], { sources: {} });
        return envelope([]);
    }
    if (section === 'bills') return envelope(bills, { bills_as_of: '2026-09-14T00:30:00Z', stale: false, stale_reason: null });
    if (section === 'shared_mobile') {
        return envelope([{ unique_customer_id: '998/01120', customer_id: '01120', customer_name: 'Synthetic Other Showroom Record', branch_code: 'SB', rso_name: 'Synthetic Owner', created_date: '2024-02-10' }],
            { basis: 'same_last_10_mobile_digits_not_merged' });
    }
    if (section === 'timeline') {
        return envelope([{ event_id: 'qp:0418', event_type: 'purchase', source: 'sales', precision: 'date', event_at: null, event_date: '2026-06-02',
            sort_key: '2026-06-01T18:30:00Z', reference: '2026/999/0418', actor: 'Synthetic Owner', amount: '112000.00', status: 'qualifying',
            detail: 'Qualifying purchase · invoice 0418', link: { type: 'bill', unique_bill_id: '2026/999/0418', invoice_no: '0418' } }], { sources: {} });
    }
    return envelope([]);
};

/* Bill 0418: two sale lines, NO return line and one payment document. */
const billDetail = {
    customer: { unique_customer_id: KEY }, access_scope: 'full_business',
    bill: { unique_bill_id: '2026/999/0418', fy_year: 2026, branch_id: 999, branch_code: 'SA', branch_name: 'Sample showroom A', invoice_no: '0418',
        bill_first_date: '2026-06-02', rso_name: 'Synthetic Owner', doc_count: 1, gross_amt: '112000.00', return_amt: '0', net_amt: '112000.00' },
    fy_bounds: { from: '2026-04-01', to: '2027-03-31' },
    status: { status: 'qualifying', status_label: 'Qualifying', qualifying: true, purchase_date: '2026-06-02', line_gross: '112000.00', line_returns: '0.00', line_net: '112000.00' },
    reconciliation: { difference_flagged: false, gross_difference: '0.00', returns_difference: '0.00' },
    items: [
        { sale_date: '2026-06-02', source_code: 'SA', tagid: '00711', tagno: 'T711', main_category: 'gold', productcat: 'Chain', design: 'Rope chain', qty: 1, nw: '6.200', gw: '6.400', dmdwt: null, taxamount: '2100.00', totaldiscount: '0', finalsalepricewithtax: '72000.00' },
        { sale_date: '2026-06-02', source_code: 'SA', tagid: '00712', tagno: 'T712', main_category: 'gold', productcat: 'Earring', design: 'Stud', qty: 1, nw: '3.400', gw: '3.500', dmdwt: null, taxamount: '1165.00', totaldiscount: '0', finalsalepricewithtax: '40000.00' },
    ],
    return_lines: [], zero_quantity_lines: [],
    documents: [{ invoice_date: '2026-06-02', doc_id: 'PAY-0418-1', source_code: 'SA', invoice_amt: '112000.00', ...modes({ upi: '112000.00' }), rso_name: 'Synthetic Owner' }],
    sections: { lines: 'ok', documents: 'ok', status: 'ok' }, bills_as_of: '2026-09-14T00:30:00Z', stale: false, stale_reason: null,
};

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
try {
    const context = await browser.newContext({ timezoneId: 'Asia/Kolkata' });
    await context.addInitScript(({ value, origin }) => {
        if (window.location.origin !== origin) return;
        localStorage.setItem('sunaar.token', 'isolated-design-r3-g3-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(value));
        /* window.confirm is forbidden in this app; count any use. */
        window.confirm = () => { window.__confirmCalls = (window.__confirmCalls || 0) + 1; return false; };
    }, { value: user, origin: new URL(base).origin });
    await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/api/')) {
            if (url.origin === new URL(base).origin) return route.continue();
            report.blockedExternal.push(url.origin);
            return route.abort();
        }
        const live = answerLiveEvents(route); if (live) return live;
        const endpoint = url.pathname.slice(4);
        if (request.method() !== 'GET') {
            report.unexpectedWrites.push({ method: request.method(), endpoint });
            return route.fulfill({ status: 405, json: { message: 'This fixture is read-only.' } });
        }
        let data = envelope([]);
        if (endpoint === '/auth/me') data = { user };
        else if (endpoint.startsWith('/crm/customer/')) {
            const id = decodeURIComponent(endpoint.slice('/crm/customer/'.length));
            if (state.holdProfile) await state.holdProfile;
            if (id !== KEY && id !== EMPTY_KEY) return route.fulfill({ status: 404, json: { message: 'Customer not found or outside your access.' } });
            data = profileBody(id);
        } else if (endpoint === '/crm/customers/records') {
            data = recordsBody(decodeURIComponent(url.searchParams.get('customerId') || ''), url.searchParams.get('section'));
        } else if (endpoint === '/crm/customers/bill') {
            data = billDetail;
        }
        return route.fulfill({ status: 200, json: data });
    });
    page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));

    const records = () => page.getByRole('region', { name: 'Customer records', exact: true });
    const currentCard = () => page.getByRole('region', { name: 'Current', exact: true });
    const linkCoverage = () => page.locator('dl[aria-label="Link coverage"]');
    const tab = (name) => records().getByRole('tab', { name });
    const panel = (name) => page.getByRole('tabpanel', { name });
    const openTab = async (name) => { await tab(name).click(); await panel(name).waitFor(); return panel(name); };
    const clean = (value) => value.replace(/\s+/g, ' ').trim();
    const noOverflow = async (label) => {
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.ok(overflow <= 0, `${label}: page overflows by ${overflow}px`);
    };

    for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });

        /* ── 1. The first load: no as-of chip, no link-coverage list ─────── */
        let release;
        state.holdProfile = new Promise((resolve) => { release = resolve; });
        await page.goto(`${base}/crm/customer/${KEY}`);
        await currentCard().waitFor();
        assert.equal(clean(await currentCard().getByRole('heading', { level: 2 }).first().innerText()), 'Current', `${width}: the loading title is plain "Current"`);
        assert.equal(await currentCard().locator('.ax-pagehead-actions').count(), 0, `${width}: no header tools while the profile loads`);
        assert.doesNotMatch(clean(await currentCard().innerText()), /As.of/i, `${width}: no as-of stamp while the profile loads`);
        const loadingBills = await openTab(/^Bills/);
        assert.equal(await linkCoverage().count(), 0, `${width}: no link-coverage list while the profile loads`);
        assert.doesNotMatch(clean(await loadingBills.innerText()), /Showroom customer ID/, `${width}: no "—" link-coverage facts while the profile loads`);
        await noOverflow(`loading ${width}`);
        if (width === 1440) await page.screenshot({ path: path.join(output, 'design-r3-g3-c360-loading.png'), fullPage: false });
        report.checks.push({ width, state: 'loading', currentTitle: 'Current', asOfChip: 'absent', linkCoverage: 'absent' });

        /* Released: both appear, with the real as-of stamp. */
        state.holdProfile = null;
        release();
        await linkCoverage().waitFor();
        assert.match(clean(await currentCard().locator('.ax-pagehead-actions').innerText()), /As of 14-Sep-2026/, `${width}: the as-of chip arrives with the profile`);

        /* ── 2. Lists with records keep the fixed-50 footer ──────────────── */
        const billsPanel = panel(/^Bills/);
        /* The bills list's own pager follows the bill cards (each bill body
           carries its own item / document pagers, so it is the last one). */
        const billsPager = billsPanel.locator('nav.ax-pager').last();
        await billsPager.waitFor();
        const billsFooter = clean(await billsPager.innerText());
        assert.match(billsFooter, /Total pages: 1\s*\|\s*Records: 5/, `${width}: the bills list keeps its real count`);
        assert.match(billsFooter, /Page\s*1/, `${width}: the bills list keeps its page`);

        /* ── 3. Short lists: every row, no pager ─────────────────────────── */
        const categoryCard = page.getByRole('region', { name: 'Category Mix', exact: true });
        await categoryCard.locator('.ax-section-toggle').first().click();
        const categoryRows = categoryCard.locator('.ax-list > .ax-list-card');
        await categoryRows.first().waitFor();
        assert.equal(await categoryRows.count(), 4, `${width}: Category Mix lists all four categories`);
        assert.equal(await categoryCard.locator('nav.ax-pager').count(), 0, `${width}: a four-row Category Mix needs no pager`);
        const relatedCard = page.getByRole('region', { name: 'Possible Related Records', exact: true });
        await relatedCard.locator('.ax-section-toggle').first().click();
        const relatedRows = relatedCard.locator('.ax-list > .ax-list-card');
        await relatedRows.first().waitFor();
        report.checks.push({ width, state: 'loaded', billsFooter, categoryRows: await categoryRows.count(), relatedRows: await relatedRows.count() });

        /* ── 4. A bill's empty Return lines show no pager ────────────────── */
        /* A bill card is told apart by its Salesperson fact: its detail
           (.customer360-facts) now mounts only once the card is opened, so a
           page of bills no longer reads every bill's detail up front. */
        const firstBill = billsPanel.locator('.ax-list-card').filter({ has: page.locator('.ax-list-fact-k', { hasText: /^Salesperson$/ }) }).first();
        await firstBill.locator('.ax-list-head').first().click();
        await firstBill.getByText('No return lines', { exact: true }).waitFor();
        const detailText = clean(await firstBill.locator('.ax-list-body').first().innerText());
        assert.match(detailText, /Total pages: 1\s*\|\s*Records: 2/, `${width}: the item lines keep their count`);
        assert.doesNotMatch(detailText, /Records: 0|Total pages: 0|Page 0/, `${width}: empty Return lines state no zero count`);
        /* Items (2) and payment documents (1) each keep a pager; the empty
           Return lines add none. */
        assert.equal(await firstBill.locator('.ax-list-body').first().locator('nav.ax-pager').count(), 2, `${width}: empty Return lines show no pager`);
        await noOverflow(`bill detail ${width}`);
        if (width === 1440) await page.screenshot({ path: path.join(output, 'design-r3-g3-c360-bill-detail.png'), fullPage: false });
        report.checks.push({ width, state: 'bill detail', returnLinesPager: 'absent' });

        /* ── 5. The empty customer: no pager anywhere it has no record ───── */
        await page.goto(`${base}/crm/customer/${EMPTY_KEY}`);
        await currentCard().waitFor();
        const timelinePanel = await openTab(/^Timeline/);
        await timelinePanel.getByText('No recorded activity').waitFor();
        assert.equal(await timelinePanel.locator('nav.ax-pager').count(), 0, `${width}: the empty Timeline shows no pager`);
        assert.doesNotMatch(clean(await timelinePanel.innerText()), /Records: 0|Total pages: 0|Page 0/, `${width}: the empty Timeline states no zero count`);
        const emptyBills = await openTab(/^Bills/);
        await emptyBills.getByText('No sale bills', { exact: true }).waitFor();
        const emptyRelated = page.getByRole('region', { name: 'Possible Related Records', exact: true });
        await emptyRelated.locator('.ax-section-toggle').first().click();
        await emptyRelated.getByText('No other record shares this mobile').first().waitFor();
        assert.equal(await emptyBills.locator('nav.ax-pager').count(), 0, `${width}: the empty bills list and the empty short list show no pager`);
        assert.doesNotMatch(clean(await emptyBills.innerText()), /Records: 0|Total pages: 0|Page 0/, `${width}: no zero count anywhere in the empty Bills tab`);
        await noOverflow(`empty ${width}`);
        if (width === 1440) await page.screenshot({ path: path.join(output, 'design-r3-g3-c360-empty.png'), fullPage: false });
        if (width === 390) await page.screenshot({ path: path.join(output, 'design-r3-g3-c360-empty-390.png'), fullPage: false });
        report.checks.push({ width, state: 'empty', timelinePager: 'absent', billsPager: 'absent', relatedPager: 'absent' });
    }

    /* ── 6. Phone layout (owner, 24-Sep-2026) ─────────────────────────── */
    /* The Bills tab with Category Mix, related records and a bill's detail
       (items, documents, empty return lines) open, and the empty customer's
       Bills tab, at 360 / 390 / 430 on a touch screen (helpers/mobile-probe.mjs). */
    await sweepPhoneAll(page, 'design-r3-g3-customer360 bill detail', {
        results: report.phoneLayout,
        shots: output,
        open: async () => {
            state.holdProfile = null;
            await page.goto(`${base}/crm/customer/${KEY}`);
            const bills = await openTab(/^Bills/);
            await linkCoverage().waitFor();
            await page.getByRole('region', { name: 'Category Mix', exact: true }).locator('.ax-section-toggle').first().click();
            await page.getByRole('region', { name: 'Possible Related Records', exact: true }).locator('.ax-section-toggle').first().click();
            const firstBill = bills.locator('.ax-list-card').filter({ has: page.locator('.ax-list-fact-k', { hasText: /^Salesperson$/ }) }).first();
            await firstBill.locator('.ax-list-head').first().click();
            await firstBill.getByText('No return lines', { exact: true }).waitFor();
        },
    });
    await sweepPhoneAll(page, 'design-r3-g3-customer360 empty', {
        results: report.phoneLayout,
        shots: output,
        open: async () => {
            await page.goto(`${base}/crm/customer/${EMPTY_KEY}`);
            const emptyBills = await openTab(/^Bills/);
            await emptyBills.getByText('No sale bills', { exact: true }).waitFor();
        },
    });
    report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });

    report.confirmCalls = await page.evaluate(() => window.__confirmCalls || 0);
    assert.equal(report.confirmCalls, 0, 'window.confirm is never used');
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.unexpectedWrites, [], 'only the realtime ticket may write');
    assert.deepEqual(report.blockedExternal, []);
} catch (error) {
    report.failure = error.message;
    if (page) {
        report.failureBody = await page.locator('body').innerText().catch(() => 'Unavailable');
        await page.screenshot({ path: path.join(output, 'design-r3-g3-customer360-failure.png'), fullPage: true }).catch(() => {});
    }
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'design-r3-g3-customer360-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors, unexpectedWrites: report.unexpectedWrites }, null, 2));
