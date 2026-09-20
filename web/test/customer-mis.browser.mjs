/* Customer Purchase MIS browser fixture (W6-01). Every /api call is answered
 * with synthetic data; every other origin is blocked. Covers the restored
 * Showroom Coverage page surviving a Customer 360 round trip (BUGF-07), the
 * segment filters and their chips (CRM-24), the lazily loaded breakdown,
 * Kitty and unlinked-bill sections (CRM-22, CRM-24), a full multi-page CSV
 * export with metadata rows (CRM-25) that reads BOUNDED export pages rather
 * than looping the screen's fixed 15 (GAP-07), the "Closed showroom" label (W2-04),
 * the "Never purchased" / "History unknown" history-age filters (U214) and
 * no page overflow from 360 to 1920 px.
 *
 *   SUNAAR_QA_BASE=http://127.0.0.1:5300 node web/test/customer-mis.browser.mjs
 * Optional SUNAAR_QA_EVIDENCE_DIR writes a JSON report and screenshots. */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5300';
const evidenceDir = process.env.SUNAAR_QA_EVIDENCE_DIR ? path.resolve(process.env.SUNAAR_QA_EVIDENCE_DIR) : null;
const report = { fixtureOnly: true, checks: [], pageErrors: [], requests: [], unexpectedWrites: [] };

const user = { id: 999997, role: 'super_admin', account_type: 'admin', full_name: 'MIS QA Fixture', role_display: 'Super Admin' };
const emptyEnvelope = { rows: [], total: 0, pages: 0, page: 1, perPage: 15 };

const TOTAL_CUSTOMERS = 40;
const SEGMENT_CUSTOMERS = 4;
/* SALES_HISTORY_START as the service reports it (U214). null = not configured,
   so "Never purchased" must stay disabled; step 7 configures it. */
let historyStart = null;
/* 20 showrooms, so Showroom Coverage has two pages of the canonical 15. */
const SHOWROOMS = Array.from({ length: 20 }, (_, index) => {
    const n = index + 1;
    return {
        branch_id: n, code: `S${String(n).padStart(2, '0')}`, name: `Synthetic showroom ${n}`,
        active_since: '2020-01-01', closed: n === 3,
        coverage_state: n === 19 ? 'registered_not_trading' : 'observed_source',
        coverage: n !== 19, bill_count: n === 19 ? null : 10,
        net_amount: n === 19 ? null : '1000.00', excluded_bills: 0,
    };
});
const customer = (n) => ({
    unique_customer_id: `7/${String(n).padStart(4, '0')}`, customer_code: String(n).padStart(4, '0'),
    customer_name: `MIS Customer ${n}`, branch_id: 7, branch_code: 'S01', branch_closed: n === 1,
    first_observed_purchase: '2023-06-02', last_observed_purchase: '2024-06-24', observed_bill_count: 3,
    period_bill_count: 2, period_gross: '200.00', period_returns: '0.00', period_net: '200.00',
    cohort: 'existing', recency: 'within_3',
});
const summary = {
    eligible_bills: 120, purchasing_customers: 40, unlinked_bills: 3, ambiguous_bills: 2,
    /* U205: bills a current manual link gave a customer, and source-linked bills a current unlink removed. */
    manually_linked_bills: 2, manually_unlinked_bills: 1,
    gross_amount: '9000.00', return_amount: '500.00', net_amount: '8500.00',
    existing_net: '6000.00', unknown_linked_net: '1500.00', unlinked_net: '1000.00',
    average_bill_value: '70.83', existing_customers: 30, unknown_customers: 10,
    repeat_customers: 12, verified_new_customers: null,
};
/* GAP-07: the fixture answers the way the service does. The screen list keeps
   the operational fixed 15; ?export=1 gets the bounded export page (clamped at
   MIS_EXPORT_PAGE_SIZE, matching backend EXPORT_PAGE_SIZE), and a later export
   page carries its ROWS ONLY — summary and showrooms are null, never an
   empty object that would read as zeros. */
const MIS_EXPORT_PAGE_SIZE = 1000;
const exportAsked = (params) => ['1', 'true', 'yes'].includes(String(params.get('export') ?? '').trim().toLowerCase());
const misResponse = (params) => {
    const page = Number(params.get('page')) || 1;
    const exporting = exportAsked(params);
    const asked = Number(params.get('perPage'));
    const perPage = exporting
        ? Math.min(Number.isFinite(asked) && asked > 0 ? Math.trunc(asked) : MIS_EXPORT_PAGE_SIZE, MIS_EXPORT_PAGE_SIZE)
        : 15;
    const segmented = Boolean(params.get('minPeriodBills') || params.get('minPeriodNet'));
    const total = segmented ? SEGMENT_CUSTOMERS : TOTAL_CUSTOMERS;
    const first = (page - 1) * perPage + 1;
    const rows = Array.from({ length: Math.max(0, Math.min(perPage, total - first + 1)) }, (_, index) => customer(first + index));
    const wholeReport = !exporting || page === 1;
    return {
        rows, total, page, perPage, pages: Math.ceil(total / perPage),
        export: exporting, page_scope: wholeReport ? 'whole_report' : 'rows_only',
        summary: wholeReport ? summary : null, showrooms: wholeReport ? SHOWROOMS : null,
        range: { from: params.get('from') || '2024-06-01', to: params.get('to') || '2024-06-30' },
        filters: {
            branchIds: [], cohort: params.get('cohort') || 'all', recency: params.get('recency') || 'all', q: '',
            minPeriodBills: params.get('minPeriodBills') ? Number(params.get('minPeriodBills')) : null,
            minPeriodNet: params.get('minPeriodNet') || null,
        },
        thresholds: ['2024-03-30', '2023-12-30', '2023-06-30'], timezone: 'Asia/Kolkata',
        coverage: {
            unlinked_in_scope: !segmented, closed_showrooms: 'retained_in_results',
            sales_history_start: historyStart, sales_history_start_state: historyStart ? 'configured' : 'not_configured',
            never_purchased_filter: historyStart ? 'available' : 'history_start_not_set',
        },
    };
};
/* dimension=all (U215): all four breakdowns from one snapshot, each shaped
   like a single-dimension answer; the page switches between them itself. */
const breakdownAllResponse = () => {
    const each = (dimension) => breakdownResponse(new URLSearchParams({ dimension }));
    const { bill_types: billTypes, returns_trend: returnsTrend, eligible_bills: eligibleBills } = each('category');
    return {
        dimension: 'all',
        breakdowns: Object.fromEntries(['category', 'payment_mode', 'salesperson', 'showroom'].map((dimension) => {
            const { rows, bills_matched: billsMatched } = each(dimension);
            return [dimension, { dimension, rows, bills_matched: billsMatched }];
        })),
        bill_types: billTypes, returns_trend: returnsTrend, eligible_bills: eligibleBills,
        basis: { payment_mode: 'recorded payment-mode movements, not receipts' }, timezone: 'Asia/Kolkata',
    };
};
const breakdownResponse = (params) => {
    const dimension = params.get('dimension') || 'category';
    const rows = dimension === 'payment_mode'
        /* Cheque carries no recorded movement at all: the service reports it as
           coverage false, and the screen must read "No data", never a zero. */
        ? [{ key: 'cash', label: 'Cash', bill_count: 90, net_amount: '5000.00', coverage: true },
            { key: 'upi', label: 'UPI', bill_count: 30, net_amount: '2000.00', coverage: true },
            { key: 'cheque', label: 'Cheque', bill_count: null, net_amount: null, coverage: false }]
        : dimension === 'showroom'
            ? [{ key: 'S01', closed: false, coverage: true, bill_count: 100, customer_count: 38, gross_amount: '8000.00', return_amount: '400.00', net_amount: '7600.00', pieces: null },
                { key: 'S03', closed: true, coverage: true, bill_count: 20, customer_count: 2, gross_amount: '1000.00', return_amount: '100.00', net_amount: '900.00', pieces: null }]
            : dimension === 'salesperson'
                ? [{ key: 'ASHA-11', closed: false, coverage: true, bill_count: 80, customer_count: 30, gross_amount: '6000.00', return_amount: '300.00', net_amount: '5700.00', pieces: 90 }]
                : [{ key: 'gold-plain', closed: false, coverage: true, bill_count: 90, customer_count: 35, gross_amount: '6000.00', return_amount: '300.00', net_amount: '5700.00', pieces: 100 },
                    { key: 'pjws', closed: false, coverage: true, bill_count: 30, customer_count: 12, gross_amount: '3000.00', return_amount: '200.00', net_amount: '2800.00', pieces: 40 }];
    return {
        dimension, rows,
        bill_types: [
            { bill_type: 'first_observed_bill', bill_count: 40, gross_amount: '4000.00', return_amount: '200.00', net_amount: '3800.00' },
            { bill_type: 'repeat_bill', bill_count: 80, gross_amount: '5000.00', return_amount: '300.00', net_amount: '4700.00' },
        ],
        returns_trend: [
            { month: '2024-05', bill_count: 50, bills_with_return: 4, gross_amount: '4000.00', return_amount: '200.00', net_amount: '3800.00' },
            { month: '2024-06', bill_count: 70, bills_with_return: 6, gross_amount: '5000.00', return_amount: '300.00', net_amount: '4700.00' },
        ],
        bills_matched: dimension === 'payment_mode' ? 96 : null,
        eligible_bills: 120,
        basis: { payment_mode: 'recorded payment-mode movements, not receipts' },
        timezone: 'Asia/Kolkata',
    };
};
const kittyResponse = () => ({
    summary: {
        accounts_seen: 50, accounts_opened: 6, active_now: 30, with_pending_installments: 12,
        maturing_next_30_days: 4, closed_in_period: 2, collections: null, redemption: null, linked_sales: null,
        /* Present-tense counts keep the accounts of showrooms that no longer
           trade, so each card has to say how many of its own sit in one. */
        accounts_in_closed_showrooms: 10, active_now_closed_showrooms: 5,
        with_pending_installments_closed_showrooms: 2, maturing_next_30_days_closed_showrooms: 1,
    },
    showrooms: [
        { branch_id: 1, code: 'S01', name: 'Synthetic showroom 1', active_since: '2020-01-01', closed: false, coverage: true, accounts_seen: 40, accounts_opened: 5, active_now: 25, with_pending_installments: 10, maturing_next_30_days: 3, closed_in_period: 1 },
        { branch_id: 3, code: 'S03', name: 'Synthetic showroom 3', active_since: '2020-01-01', closed: true, coverage: true, accounts_seen: 10, accounts_opened: 1, active_now: 5, with_pending_installments: 2, maturing_next_30_days: 1, closed_in_period: 1 },
        { branch_id: 19, code: 'S19', name: 'Synthetic showroom 19', active_since: null, closed: false, coverage: false, accounts_seen: 0, accounts_opened: 0, active_now: 0, with_pending_installments: 0, maturing_next_30_days: 0, closed_in_period: 0 },
    ],
    rsos: [{ rso_name: 'ASHA', rso_emp_code: 11, branch_code: 'S01', accounts_seen: 40, accounts_opened: 5, active_now: 25, with_pending_installments: 10, maturing_next_30_days: 3, closed_in_period: 1 }],
    range: { from: '2024-06-01', to: '2024-06-30' }, filters: { branchIds: [] }, timezone: 'Asia/Kolkata',
    coverage: { collections: 'ledger_unavailable', redemption: 'ledger_unavailable', linked_sales: 'ledger_unavailable' },
});
const unlinkedResponse = () => ({
    rows: [
        { unique_bill_id: '2024/7/U1', branch_id: 7, invoice_no: 'U1', purchase_date: '2024-06-21', last_movement: '2024-06-21', gross_amount: '500.00', return_amount: '0.00', net_amount: '500.00', link_state: 'unlinked' },
        { unique_bill_id: '2024/7/A2', branch_id: 7, invoice_no: 'A2', purchase_date: '2024-06-22', last_movement: '2024-06-22', gross_amount: '500.00', return_amount: '0.00', net_amount: '500.00', link_state: 'ambiguous' },
    ],
    total: 5, page: 1, perPage: 15, pages: 1,
    summary: { unlinked_bills: 3, ambiguous_bills: 2, manually_linked_bills: 2, manually_unlinked_bills: 1,
        gross_amount: '1000.00', return_amount: '0.00', net_amount: '1000.00' },
    range: { from: '2024-06-01', to: '2024-06-30' }, filters: {}, timezone: 'Asia/Kolkata',
    basis: { link_state: 'payment_document_customer_keys', in_scope: true },
});
const profile = (id) => ({
    access_scope: 'full_business',
    identity: { unique_customer_id: id, customer_id: id.split('/')[1], customer_name: 'Synthetic profile', branch_id: 7, branch_code: 'S01', branch_name: 'Synthetic showroom 1', mobile: '0000000000', created_date: '2024-04-02' },
    lifetime: { total_bills: 0, lifetime_gross: '0.00', lifetime_return: '0.00', lifetime_net: '0.00', first_purchase: null, last_purchase: null },
    purchase_history: { basis: 'observed_qualifying_mis_definition', as_of: '2026-09-15', eligible_bill_count: 0 },
    summary: { purchase: { status: 'ok', eligible_bill_count: 0 }, kitty: { status: 'ok', accounts_total: 0 }, follow_up: { status: 'ok', open_tasks: 0 }, segments: { status: 'ok' }, occasions: { status: 'ok' }, dates: {}, identifiers: {}, as_of: { date: '2026-09-15' }, period: null },
    sections: { lifetime: 'ok', purchase_history: 'ok', category_mix: 'ok', kitty: 'ok', follow_up: 'ok', segments: 'ok', occasions: 'ok' },
    field_ownership: {}, category_mix: [], bills_as_of: '2026-09-15T02:00:00.000Z', stale: false,
});

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
try {
    const context = await browser.newContext();
    await context.addInitScript((fixtureUser) => {
        localStorage.setItem('sunaar.token', 'isolated-test-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(fixtureUser));
        /* Capture what a CSV download would contain, without leaving the page. */
        window.__downloads = [];
        const createObjectURL = URL.createObjectURL.bind(URL);
        URL.createObjectURL = (blob) => {
            try { blob.text().then((text) => window.__downloads.push(text)); } catch { /* not a Blob */ }
            return createObjectURL(blob);
        };
    }, user);
    await context.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (!url.pathname.startsWith('/api')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        /* Customer MIS is read-only: the one write it may make is the realtime
           stream ticket. Any other non-GET is recorded and refused, so a write
           that creeps into this page fails the fixture. */
        const live = answerLiveEvents(route); if (live) return live;
        const endpoint = url.pathname.slice(4);
        if (route.request().method() !== 'GET') {
            report.unexpectedWrites.push(`${route.request().method()} ${endpoint}`);
            return route.fulfill({ status: 405, json: { message: 'This fixture allows no write but the live-events ticket.' } });
        }
        let data = emptyEnvelope;
        if (endpoint === '/auth/me') data = { user };
        else if (endpoint === '/crm/customers/filter-options') {
            data = { showrooms: SHOWROOMS.map((row) => ({ branch_id: row.branch_id, code: row.code, name: row.name })), owners: [], access_scope: 'full_business', sections: { showrooms: 'ok', owners: 'ok' } };
        } else if (endpoint === '/crm/customer-mis') {
            report.requests.push({ endpoint: 'mis', ...Object.fromEntries(url.searchParams) });
            /* The service refuses "Never purchased" until the history start is configured. */
            if (url.searchParams.get('recency') === 'never_purchased' && !historyStart) {
                report.refusedNeverPurchased = (report.refusedNeverPurchased || 0) + 1;
                return route.fulfill({ status: 400, json: { message: 'Never purchased needs the sales history start date, which is not configured yet.' } });
            }
            data = misResponse(url.searchParams);
        } else if (endpoint === '/crm/customer-mis/breakdown') {
            report.requests.push({ endpoint: 'breakdown', ...Object.fromEntries(url.searchParams) });
            data = url.searchParams.get('dimension') === 'all' ? breakdownAllResponse() : breakdownResponse(url.searchParams);
        } else if (endpoint === '/crm/customer-mis/kitty') {
            report.requests.push({ endpoint: 'kitty', ...Object.fromEntries(url.searchParams) });
            data = kittyResponse();
        } else if (endpoint === '/crm/customer-mis/unlinked-bills') {
            report.requests.push({ endpoint: 'unlinked', ...Object.fromEntries(url.searchParams) });
            data = unlinkedResponse();
        } else if (endpoint === '/crm/customer-mis/bills') {
            data = { rows: [], total: 0, page: 1, perPage: 15, pages: 0 };
        } else if (endpoint.startsWith('/crm/customer/')) {
            data = profile(decodeURIComponent(endpoint.slice('/crm/customer/'.length)));
        }
        return route.fulfill({ status: 200, json: data });
    });
    page = await context.newPage();
    page.on('pageerror', (error) => report.pageErrors.push(error.message));

    const misRequest = (predicate = () => true) => page.waitForRequest((request) => {
        const url = new URL(request.url());
        return url.pathname === '/api/crm/customer-mis' && predicate(url.searchParams);
    });
    const coverage = () => page.getByRole('region', { name: 'Showroom Coverage', exact: true });
    const coveragePage = async () => (await coverage().locator('.app-pagination__page-status').first().textContent());
    const noOverflow = async (label) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${label}: page overflow`);
    /* The customer table's own footer is the first pagination on the page while
       the heavy sections below it are still collapsed. */
    const records = async (count, message) => {
        await page.waitForFunction((expected) => {
            const summary = document.querySelector('.app-pagination__summary');
            return Boolean(summary) && new RegExp(`Records:\\s*${expected}(?!\\d)`).test(summary.textContent || '');
        }, count, { timeout: 15000 }).catch(() => { throw new Error(message); });
    };
    const endpointsSeen = (name) => report.requests.filter((entry) => entry.endpoint === name).length;

    /* 1. First load: the report renders and the heavy sections have not been
          requested, because each is a collapsed SectionCard. */
    await page.setViewportSize({ width: 1440, height: 900 });
    let loaded = misRequest();
    await page.goto(`${base}/crm/customer-mis`);
    await loaded;
    await page.getByRole('link', { name: 'MIS Customer 2', exact: true }).first().waitFor({ timeout: 15000 });
    assert.equal(endpointsSeen('breakdown'), 0, 'a collapsed breakdown does not fetch');
    assert.equal(endpointsSeen('kitty'), 0, 'a collapsed Kitty MIS does not fetch');
    assert.equal(endpointsSeen('unlinked'), 0, 'the unlinked drill does not fetch until it is opened');
    /* W2-04: a closed showroom is labelled in words, not by colour alone. */
    await coverage().getByText('Closed showroom', { exact: true }).first().waitFor();
    report.checks.push({ step: 'first load, collapsed sections stay unfetched, closed showroom labelled', status: 'pass' });

    /* 2. BUGF-07: coverage page 2 survives opening a customer and coming back. */
    await coverage().getByRole('button', { name: 'Next page', exact: true }).click();
    await coverage().getByText('S16', { exact: true }).first().waitFor();
    assert.match(await coveragePage(), /Page 2/);
    await page.getByRole('link', { name: 'MIS Customer 2', exact: true }).first().click();
    await page.waitForURL((url) => url.pathname.startsWith('/crm/customer/'));
    /* Arriving from the MIS, Customer 360 states what it will return to. With
       the MIS entry in history (U215) its back control walks back one entry,
       as from the directory, so browser history never gains an entry. */
    await page.getByText(/Returning to the Customer purchase MIS/).waitFor();
    const entriesOnProfile = await page.evaluate(() => history.length);
    assert.equal(await page.getByRole('link', { name: /Customer purchase MIS/ }).count(), 0, 'no replace-link while the MIS is in history');
    await page.getByRole('button', { name: 'Customer purchase MIS', exact: true }).click();
    await page.waitForURL((url) => url.pathname === '/crm/customer-mis');
    assert.equal(await page.evaluate(() => history.length), entriesOnProfile, 'going back adds no history entry');
    await coverage().getByText('S16', { exact: true }).first().waitFor();
    assert.match(await coveragePage(), /Page 2/, 'the restored Showroom Coverage page is not reset to 1 on mount');
    report.checks.push({ step: 'returning from Customer 360 keeps coverage page 2', status: 'pass' });

    /* 3. A segment applies a real filter and states its threshold in words.
          The shared filter bar renders removable chips at every width but only
          shows them below 768 px, so the chip is asserted as rendered here and
          removed at phone width, where a person can actually reach it. */
    /* U071: the chips row is visible at every width, so the chip can be reached
       by role at desktop as well as at phone width. The CSS locator stays only
       to prove the chip is detached once it is removed. */
    const chipNode = page.locator('.app-filter-chip[aria-label="Remove Period bills ≥ 2 filter"]');
    const chipRole = page.getByRole('button', { name: 'Remove Period bills ≥ 2 filter', exact: true });
    let applied = misRequest((params) => params.get('minPeriodBills') === '2');
    await page.getByRole('button', { name: 'Repeat buyers · 2+ period bills', exact: true }).click();
    await applied;
    await chipRole.waitFor();
    assert.equal((await chipRole.textContent()).trim(), 'Period bills ≥ 2', 'the chip states the threshold, not just "filtered"');
    assert.match(await coveragePage(), /Page 1/, 'a new filter resets the coverage page');
    await records(4, 'the segment narrows the customer list to its own records');
    await page.setViewportSize({ width: 390, height: 900 });
    await chipRole.waitFor();
    await chipRole.click();
    await chipNode.waitFor({ state: 'detached' });
    /* Removing the chip restores the previous scope. That key is still fresh
       in the client cache, so the restored list is asserted on what is
       rendered rather than on a new request that correctly never happens. */
    await records(TOTAL_CUSTOMERS, 'removing the chip restores the unsegmented scope');
    await page.setViewportSize({ width: 1440, height: 900 });
    report.checks.push({ step: 'segment applies minPeriodBills=2, states the threshold in a chip and removes it', status: 'pass' });

    /* 4. The reconciliation row opens the records behind it. */
    await page.getByRole('button', { name: /^Sales Reconciliation/ }).click();
    /* Money renders compactly, with the exact figure in the title attribute.
       The control is named for what it opens and carries that exact figure, so
       it is never announced as a bare "₹1K, button". */
    const unlinkedButton = page.getByRole('button', { name: /^Show the unlinked and ambiguous bills · ₹1,000/ });
    await unlinkedButton.waitFor();
    assert.equal((await unlinkedButton.textContent()).trim(), '₹1K', 'the visible text stays compact');
    assert.equal(endpointsSeen('unlinked'), 0);
    /* Register the waiter before the click: this fixture answers instantly, so
       the response can land before a listener registered afterwards exists. */
    const unlinkedFetched = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/crm/customer-mis/unlinked-bills');
    await unlinkedButton.click();
    await unlinkedFetched;
    await page.getByRole('button', { name: /^Hide the unlinked and ambiguous bills · ₹1,000/ }).waitFor();
    await page.getByText('No customer on the payment documents', { exact: true }).first().waitFor();
    await page.getByText('Several customers on the payment documents', { exact: true }).first().waitFor();
    /* U205: the reconciliation and its drill name the manual link corrections. */
    const reconciliationText = await page.locator('#main-content').innerText();
    assert.match(reconciliationText, /Manual link corrections\s+2 manually linked · 1 manually unlinked/i, 'the reconciliation counts the manual corrections');
    await page.getByText(/^Manual link corrections: 2 manually linked · 1 manually unlinked\. A manually linked bill counts for its customer/).first().waitFor();
    report.checks.push({ step: 'unlinked / ambiguous reconciliation row drills into its records', status: 'pass', manualLinkCounts: 'pass' });

    /* 5. Breakdowns and Kitty load when opened; the Kitty ledger stays unavailable. */
    /* U215: one request (dimension=all) for every breakdown of the applied scope. */
    const breakdownFetched = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return url.pathname === '/api/crm/customer-mis/breakdown' && url.searchParams.get('dimension') === 'all';
    });
    await page.getByRole('button', { name: /^Breakdowns/ }).click();
    await breakdownFetched;
    await page.getByText('Antique / PJWS', { exact: true }).first().waitFor();
    await page.getByText('Gold Plain', { exact: true }).first().waitFor();
    const breakdownRequests = endpointsSeen('breakdown');
    await page.getByRole('combobox', { name: 'Break down by', exact: true }).click();
    await page.getByRole('option', { name: 'Payment modes', exact: true }).click();
    await page.getByText(/recorded payment-mode movements|not receipts/i).first().waitFor();
    /* The mode table states how much of the scope the matview actually covered,
       and a mode with nothing recorded reads "No data" instead of a zero. */
    await page.getByText(/Movements are recorded on 96 of 120 eligible bills/).first().waitFor();
    const chequeRow = page.locator('tr', { hasText: 'Cheque' }).first();
    assert.match((await chequeRow.textContent()) || '', /No data/, 'an uncovered payment mode reads "No data", never a zero');
    await page.getByRole('combobox', { name: 'Break down by', exact: true }).click();
    await page.getByRole('option', { name: 'Salesperson (RSO)', exact: true }).click();
    await page.getByText('ASHA-11', { exact: true }).first().waitFor();
    assert.equal(endpointsSeen('breakdown'), breakdownRequests, 'switching the breakdown reads the loaded answer, never a new request');
    assert.ok(report.requests.filter((entry) => entry.endpoint === 'breakdown').every((entry) => entry.dimension === 'all'));
    const kittyFetched = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/crm/customer-mis/kitty');
    await page.getByRole('button', { name: /^Kitty MIS/ }).click();
    await kittyFetched;
    await page.getByText('Unavailable · no Kitty collection ledger', { exact: true }).first().waitFor();
    /* A present-tense Kitty figure names how many of its accounts belong to a
       showroom that no longer trades. */
    await page.getByText(/5 in closed showrooms/).first().waitFor();
    report.checks.push({ step: 'breakdown dimensions and Kitty MIS load lazily, ledger stays unavailable', status: 'pass' });

    /* 6. The export fetches every page and prepends the metadata block.
          GAP-07: it must NOT loop the screen's fixed-15 page. This report's
          page read rebuilds every customer's history over all available
          history, so one request per fifteen customers repeated that aggregate
          thousands of times and the file could never be produced. */
    const misRequestsBeforeExport = report.requests.filter((entry) => entry.endpoint === 'mis').length;
    await page.getByRole('button', { name: 'Export CSV', exact: true }).click();
    await page.waitForFunction(() => window.__downloads.length > 0, null, { timeout: 30000 });
    const csv = await page.evaluate(() => window.__downloads[0]);
    const lines = csv.split('\n');
    const customerHeader = lines.findIndex((line) => line.startsWith('Customer ID,'));
    const showroomHeading = lines.findIndex((line) => line === 'Showroom coverage');
    assert.ok(customerHeader > 0, 'the customer header follows the metadata block');
    assert.ok(showroomHeading > customerHeader, 'the showroom coverage section follows the customers');
    const customerRows = lines.slice(customerHeader + 1, showroomHeading - 1).filter((line) => line.trim() !== '');
    assert.equal(customerRows.length, TOTAL_CUSTOMERS, 'every page of customers is exported, not just the visible one');
    assert.ok(csv.includes('Report,Customer Purchase MIS'), 'metadata names the report');
    assert.ok(csv.includes('Timezone,Asia/Kolkata'), 'metadata names the timezone');
    assert.ok(/Generated at,/.test(csv), 'metadata carries the generated time');
    assert.ok(csv.includes('Reconciliation summary'), 'the reconciliation summary rides along');
    /* U215: codes are text columns. A digit-only code is written as a text
       cell (="0001"), so a spreadsheet keeps its leading zeros; a code with
       letters (S01) cannot be read as a number and stays plain (csv.js textCell). */
    assert.ok(customerRows[0].startsWith('"=""0001""",MIS Customer 1,S01,Closed showroom,'),
        `customer codes are text cells and a closed showroom is labelled in the export: ${customerRows[0]}`);

    /* GAP-07: the export's own requests — how many, and at what page size. */
    const misRequests = report.requests.filter((entry) => entry.endpoint === 'mis');
    const exportRequests = misRequests.slice(misRequestsBeforeExport);
    assert.ok(exportRequests.length > 0, 'the export issued its own reads');
    assert.ok(exportRequests.every((entry) => entry.export === '1'),
        'every export read is marked as one, so the server gives it the bounded page');
    assert.ok(misRequests.slice(0, misRequestsBeforeExport).every((entry) => entry.export === undefined),
        'no screen read is ever marked as an export');
    const exportPageSize = Number(exportRequests[0].perPage);
    assert.equal(exportPageSize, MIS_EXPORT_PAGE_SIZE, 'the export asks for the bounded export page, not 15');
    assert.ok(exportRequests.every((entry) => Number(entry.perPage) === exportPageSize));
    assert.ok(exportRequests.length < Math.ceil(TOTAL_CUSTOMERS / 15),
        `the export made ${exportRequests.length} reads, fewer than the ${Math.ceil(TOTAL_CUSTOMERS / 15)} a fixed-15 loop needs`);
    assert.equal(exportRequests.length, Math.ceil(TOTAL_CUSTOMERS / exportPageSize));
    /* The figure that decides whether the file can ever be produced: at this
       page size a 50,000-customer base costs 50 reads, against 3,334 at fifteen. */
    assert.ok(Math.ceil(50000 / exportPageSize) <= 50,
        'the requested page size keeps a real customer base within tens of reads, not thousands');
    report.checks.push({ step: 'export reads bounded pages and writes all rows with metadata', status: 'pass',
        rows: TOTAL_CUSTOMERS, exportRequests: exportRequests.length, exportPageSize,
        fixedFifteenWouldNeed: Math.ceil(TOTAL_CUSTOMERS / 15) });

    if (evidenceDir) {
        await fs.mkdir(evidenceDir, { recursive: true });
        await page.screenshot({ path: path.join(evidenceDir, 'customer-mis-1440.png'), fullPage: true });
    }

    /* 7. U214 (owner decision, 19-Sep-2026): the history-age dropdown offers
          both no-purchase reasons. While the sales history start is not
          configured, "Never purchased" is listed but disabled with a hint and
          is never requested; "History unknown" applies as a real filter. */
    await page.setViewportSize({ width: 1440, height: 900 });
    const filterBar = page.locator('.customer360-mis-filters');
    const barButton = (name) => filterBar.getByRole('button', { name, exact: true }).filter({ visible: true }).first();
    const ageBox = page.getByRole('combobox', { name: 'Age of latest observed purchase', exact: true });
    const neverOption = page.getByRole('option', { name: /^Never purchased · complete history/ });
    const unknownOption = page.getByRole('option', { name: /^No purchase seen · history unknown/ });
    await ageBox.click();
    await neverOption.waitFor();
    const ageLabels = await page.getByRole('option').evaluateAll((nodes) => nodes.map((node) => node.querySelector('.ss-opt-label')?.childNodes[0]?.textContent?.trim()));
    assert.deepEqual(ageLabels, [
        'All purchase-history ages', 'Within 3 calendar months', '3 to under 6 months', '6 to under 12 months',
        '12 months or more', 'No qualifying purchase', 'Never purchased · complete history', 'No purchase seen · history unknown',
    ], 'the history-age dropdown keeps its purchase ages and adds both no-purchase reasons');
    assert.equal(await neverOption.getAttribute('aria-disabled'), 'true', 'Never purchased is disabled until the history start is set');
    assert.match((await neverOption.textContent()) || '', /Available once the sales history start date is set/, 'the disabled option says why');
    assert.equal(await unknownOption.getAttribute('aria-disabled'), null, 'History unknown is always available');
    let ageApplied = misRequest((params) => params.get('recency') === 'history_unknown');
    await unknownOption.click();
    await barButton('Apply report').click();
    await ageApplied;
    await page.locator('.app-filter-chip[aria-label="Remove No purchase seen · history unknown filter"]').waitFor({ state: 'attached' });
    report.checks.push({ step: 'history-age dropdown lists Never purchased (disabled with a hint) and History unknown (applied as a filter)', status: 'pass' });

    /* Once the report says the start is configured, Never purchased is offered and applies. */
    historyStart = '2022-04-01';
    const refreshed = misRequest((params) => params.get('recency') === 'history_unknown');
    await barButton('Refresh').click();
    await refreshed;
    await ageBox.click();
    await neverOption.waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll('[role="option"]')]
        .some((node) => /^Never purchased/.test(node.textContent || '') && !node.hasAttribute('aria-disabled')));
    assert.doesNotMatch((await neverOption.textContent()) || '', /Available once/, 'no hint once the start is set');
    ageApplied = misRequest((params) => params.get('recency') === 'never_purchased');
    await neverOption.click();
    await barButton('Apply report').click();
    await ageApplied;
    await page.locator('.app-filter-chip[aria-label="Remove Never purchased · complete history filter"]').waitFor({ state: 'attached' });
    await page.getByRole('link', { name: 'MIS Customer 2', exact: true }).first().waitFor();
    assert.equal(report.refusedNeverPurchased || 0, 0, 'the page never asked for Never purchased while the start was not set');
    report.checks.push({ step: 'with a configured history start, Never purchased is enabled and applies as a filter', status: 'pass' });

    /* A report state saved while the start was set, restored after it is unset
       (a reload keeps this page's own history entry): the service refuses it,
       and the table says why instead of a bare load error. */
    historyStart = null;
    await page.reload();
    await page.getByText('Never purchased needs the sales history start date, which is not set yet. Choose another history age.').first().waitFor({ timeout: 20000 });
    assert.ok((report.refusedNeverPurchased || 0) >= 1, 'the restored never-purchased state reached the service and was refused');
    await barButton('Reset filters').click();
    await page.getByRole('link', { name: 'MIS Customer 2', exact: true }).first().waitFor();
    report.checks.push({ step: 'a restored never-purchased state without a history start explains the refusal and resets cleanly', status: 'pass' });

    /* 8. Every width: no horizontal overflow. */
    for (const width of [360, 390, 430, 768, 1024, 1280, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        loaded = misRequest();
        await page.goto(`${base}/crm/customer-mis`);
        await loaded;
        await page.getByRole('link', { name: 'MIS Customer 2', exact: true }).first().waitFor();
        await page.evaluate(() => document.fonts.ready);
        await noOverflow(`customer MIS ${width}`);
        if (width === 360 && evidenceDir) await page.screenshot({ path: path.join(evidenceDir, 'customer-mis-360.png'), fullPage: true });
        report.checks.push({ width, overflow: 'pass' });
    }
    assert.deepEqual(report.pageErrors, []);
    /* The read-only page made no write but the live-events ticket. */
    assert.deepEqual(report.unexpectedWrites, []);
} finally {
    if (evidenceDir) {
        await fs.mkdir(evidenceDir, { recursive: true });
        await fs.writeFile(path.join(evidenceDir, 'customer-mis-browser.json'), JSON.stringify(report, null, 2));
    }
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors, unexpectedWrites: report.unexpectedWrites, requests: report.requests.length }, null, 2));
