/* Customer Directory browser fixture (W4-05). Every /api call is answered with
 * synthetic data; every other origin is blocked. Covers server filter chips
 * (apply three, clear one, reset all), browser Back restoring search,
 * showroom and page 2, a clean start after reload, match context and the
 * single exact-match "Open profile" action, unlinked bills, partial and failed
 * sections, lazy link coverage, and no page overflow from 360 to 1920 px.
 *
 *   SUNAAR_QA_BASE=http://127.0.0.1:5264 node web/test/customer-directory.browser.mjs
 * Optional SUNAAR_QA_EVIDENCE_DIR writes a JSON report and two screenshots. */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { DIALOG_CHECKS, sweepPhoneAll } from './helpers/phone-sweep-all.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5264';
const evidenceDir = process.env.SUNAAR_QA_EVIDENCE_DIR ? path.resolve(process.env.SUNAAR_QA_EVIDENCE_DIR) : null;
const report = { fixtureOnly: true, checks: [], pageErrors: [], requests: [], appFindings: [], phoneLayout: [] };
/* A control the batch-18 UI no longer offers is recorded here and fails the
   run at the end, after every other check has run (FIXTURE_BRIEF (c)). */
const finding = (text) => report.appFindings.push(text);

const user = { id: 999998, role: 'super_admin', account_type: 'admin', full_name: 'Directory QA Fixture', role_display: 'Super Admin' };
const emptyEnvelope = { rows: [], data: [], count: 0, total: 0, pages: 0, page: 1, perPage: 15, status: 'ok', resources: [], pagination: { total: 0, pages: 0, page: 1, perPage: 15 } };
const SECTIONS = { linked_bills: 'ok', purchase_history: 'ok', cohort_identity: 'ok', callbacks: 'ok', last_outcome: 'ok', unlinked_bill_matches: 'not_requested' };
/* OB-23 (owner batch 12, clause 5): the cohort covers the LINKED identity
   while the money beside it covers this showroom customer ID, so the payload
   carries the basis of each and the page prints it. */
const DIRECTORY_BASIS = {
    money: 'this_showroom_customer_id_only',
    inactivity: 'this_showroom_customer_id_only',
    cohort: 'linked_showroom_customer_ids_in_viewer_scope',
    note: 'Figures in this list are for this showroom\u2019s customer ID. '
        + 'The cohort follows the linked identity, and Customer 360 totals every linked ID you can open.',
};

const row = (n, extra = {}) => ({
    unique_customer_id: `7/${String(n).padStart(5, '0')}`, customer_id: String(n).padStart(5, '0'), customer_name: `Synthetic Customer ${n}`,
    branch_id: 7, branch_code: 'CHK', branch_name: 'Synthetic showroom seven', mobile: '0000000000', email: null,
    rso_name: 'Synthetic RSO', rso_emp_code: 77, created_date: '2024-04-02', last_synced_at: '2026-09-13T08:00:00Z', kitty: false,
    bill_count: 2, first_bill: '2025-05-10', last_bill: '2026-06-02', gross_value: '112000.00', return_value: '0', net_value: '112000.00',
    kitty_status: n % 3 === 0 ? 'active' : 'none', kitty_accounts: n % 3 === 0 ? 2 : 0, kitty_active_accounts: n % 3 === 0 ? 1 : 0,
    open_tasks: 1, overdue_tasks: n % 2, next_task_due_at: '2026-09-16T06:00:00.000Z', next_scheme_callback_date: null,
    next_callback_at: '2026-09-16T06:00:00.000Z', callback_state: n % 2 ? 'overdue' : 'scheduled', next_callback_source: 'follow_up',
    last_outcome: 'no_answer', last_outcome_source: 'scheme_calling', last_outcome_at: '2026-09-13T11:35:00.000Z',
    next_birthday: '2027-08-15', next_anniversary: null, next_occasion_date: '2027-08-15', next_occasion_type: 'birthday', days_until: 334,
    shared_mobile_records: n === 1 ? 1 : 0, matched_bills: null, matched_kitty_accounts: null,
    eligible_bill_count: 2, first_qualifying_purchase: '2023-10-18', last_qualifying_purchase: '2026-06-02', eligible_gross: '120000.00',
    eligible_returns: '8000.00', eligible_net: '112000.00', average_bill_value: '56000.00', last_qualifying_bill_id: '2026/7/0418',
    last_qualifying_invoice_no: '0418', last_qualifying_net: '112000.00', excluded_bill_count: 0, ambiguous_bill_count: 0, payment_document_count: 2,
    match_rank: null, match_type: null, cohort: 'existing', inactivity_bucket: 'months_3_6', inactivity_reason: 'last_qualifying_purchase',
    history_start: null, coverage_complete: true,
    cohort_covers: 'linked_showroom_customer_ids_in_viewer_scope', cohort_records: 1, cohort_records_outside_scope: 0,
    ...extra,
});
const envelope = (rows, { page = 1, total = rows.length, sections = {}, ...extra } = {}) => ({
    rows, total, page, perPage: 15, pages: Math.ceil(total / 15), access_scope: 'full_business', exact_match_count: null,
    unlinked_bill_matches: null, purchase_history_as_of: '2026-09-15',
    cohort_period: { from: '2026-04-01', to: '2026-09-15', covers: 'linked_showroom_customer_ids_in_viewer_scope' },
    directory_basis: DIRECTORY_BASIS,
    callback_source: 'ok', sections: { ...SECTIONS, ...sections }, bills_as_of: '2026-09-15T02:00:00.000Z', stale: false, stale_reason: null,
    ...extra,
});

const directoryResponse = (params) => {
    const q = params.get('q') || '';
    const page = Number(params.get('page')) || 1;
    if (q === '1949') {
        return envelope([
            row(101, { match_rank: 0, match_type: 'bill', matched_bills: [{ unique_bill_id: '2024/7/1949', fy: 2024, branch_code: 'CHK', invoice_no: '1949' }] }),
            row(102, { branch_id: 8, branch_code: 'DLK', unique_customer_id: '8/00102', match_rank: 0, match_type: 'bill', matched_bills: [{ unique_bill_id: '2025/8/1949', fy: 2025, branch_code: 'DLK', invoice_no: '1949' }] }),
        ], { exact_match_count: 2, sections: { unlinked_bill_matches: 'ok' },
            unlinked_bill_matches: { status: 'ok', count: 1, bills: [{ fy_year: 2025, branch_id: 7, branch_code: 'CHK', invoice_no: '1949', reason: 'ambiguous' }] } });
    }
    if (q === '00051') {
        return envelope([row(103, { match_rank: 0, match_type: 'kitty_account', matched_kitty_accounts: [{ scheme_account_no: '00051', scheme_group_id: 'G1', seen_now: true }] })],
            { exact_match_count: 1, sections: { unlinked_bill_matches: 'ok' }, unlinked_bill_matches: { status: 'ok', count: 0, bills: [] } });
    }
    if (q === '5555') {
        return envelope([], { total: 0, exact_match_count: 0, sections: { unlinked_bill_matches: 'ok' },
            unlinked_bill_matches: { status: 'ok', count: 1, bills: [{ fy_year: 2025, branch_id: 9, branch_code: 'NRB', invoice_no: '5555', reason: 'sales_only' }] } });
    }
    if (q === 'partial') {
        return envelope([row(104, { open_tasks: null, overdue_tasks: null, callback_state: 'none', next_callback_at: null, next_callback_source: null, last_outcome: null })],
            { callback_source: 'storage_not_configured', sections: { callbacks: 'storage_not_configured', last_outcome: 'storage_not_configured', unlinked_bill_matches: 'ok' },
                exact_match_count: 0, unlinked_bill_matches: { status: 'ok', count: 0, bills: [] } });
    }
    /* A viewer who cannot open one of the person's linked showrooms: the
       cohort covers only what they CAN open, and the page says how many IDs
       it left out rather than passing a part off as the whole. */
    if (q === 'scopedcohort') {
        return envelope([row(106, { cohort: 'unknown', cohort_records: 1, cohort_records_outside_scope: 2 })],
            { sections: { unlinked_bill_matches: 'ok' }, exact_match_count: 0, unlinked_bill_matches: { status: 'ok', count: 0, bills: [] } });
    }
    /* The identity read itself failed: the rows fall back to their own
       showroom record and SAY so; they never guess a link. */
    if (q === 'failedidentity') {
        return envelope([row(107, { cohort_covers: 'this_showroom_customer_id_only', cohort_records: 1, cohort_records_outside_scope: null })],
            { sections: { cohort_identity: 'failed', unlinked_bill_matches: 'ok' }, exact_match_count: 0,
                unlinked_bill_matches: { status: 'ok', count: 0, bills: [] } });
    }
    if (q === 'failedpurchase') {
        return envelope([row(105, { eligible_bill_count: null, eligible_net: null, last_qualifying_purchase: null, inactivity_bucket: null, cohort: null })],
            { sections: { purchase_history: 'failed', unlinked_bill_matches: 'ok' }, exact_match_count: 0, unlinked_bill_matches: { status: 'ok', count: 0, bills: [] } });
    }
    const total = 20;
    const first = (page - 1) * 15 + 1;
    const rows = Array.from({ length: Math.max(0, Math.min(15, total - first + 1)) }, (_, index) => row(first + index,
        first + index === 1 ? { customer_name: 'Synthetic Customer With A Deliberately Long Display Name For Wrapping' } : {}));
    return envelope(rows, { page, total, ...(q ? { exact_match_count: 0, sections: { unlinked_bill_matches: 'ok' }, unlinked_bill_matches: { status: 'ok', count: 0, bills: [] } } : {}) });
};

const coverage = {
    as_of: '2026-09-15T05:00:00.000Z', basis: 'observed_counts', branch_ids: [],
    showrooms: [
        { branch_id: 7, code: 'CHK', name: 'Synthetic showroom seven', active_since: '2022-04-01', customers: 1200, bills_direct: 900, bills_ambiguous: 4, bills_blank_customer: 12, bills_unknown_customer: 3, sales_only_bills: 7, kitty_accounts: 300, kitty_accounts_unmatched: 2, scheme_tasks: 40, scheme_tasks_unmatched: 1 },
        { branch_id: 9, code: 'NRB', name: 'Synthetic new showroom', active_since: null, customers: 0, bills_direct: 0, bills_ambiguous: 0, bills_blank_customer: 0, bills_unknown_customer: 0, sales_only_bills: 0, kitty_accounts: 0, kitty_accounts_unmatched: 0, scheme_tasks: 0, scheme_tasks_unmatched: 0 },
    ],
    totals: { customers: 1200, bills_direct: 900, bills_ambiguous: 4, bills_blank_customer: 12, bills_unknown_customer: 3, sales_only_bills: 7, kitty_accounts: 300, kitty_accounts_unmatched: 2, scheme_tasks: 40, scheme_tasks_unmatched: 1 },
    unbranched_kitty_accounts: [{ branch_code: 'ZZX', accounts: 1 }],
    crm_sync: { status: 'recorded', id: 3, skipped: 4, started_at: '2026-09-15T03:00:00.000Z' },
    sections: { customers: 'ok', bills: 'ok', sales_only_bills: 'ok', kitty_accounts: 'ok', scheme_tasks: 'ok', kitty_unbranched: 'ok', crm_sync: 'ok' },
    bills_as_of: '2026-09-15T02:00:00.000Z', stale: false,
};
const profile = (id) => ({
    access_scope: 'full_business',
    identity: { unique_customer_id: id, customer_id: id.split('/')[1], customer_name: 'Synthetic profile', branch_id: 7, branch_code: 'CHK', branch_name: 'Synthetic showroom seven', mobile: '0000000000', created_date: '2024-04-02' },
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
    }, user);
    await context.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (!url.pathname.startsWith('/api')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        const endpoint = url.pathname.slice(4);
        let data = emptyEnvelope;
        if (endpoint === '/auth/me') data = { user };
        else if (endpoint === '/crm/customers/filter-options') {
            data = { showrooms: [{ branch_id: 7, code: 'CHK', name: 'Synthetic showroom seven' }, { branch_id: 8, code: 'DLK', name: 'Synthetic showroom eight' }],
                owners: [{ rso_emp_code: 77, rso_name: 'Synthetic RSO', customers: 20 }], access_scope: 'full_business',
                sections: { showrooms: 'ok', owners: 'ok' }, cohort_period: { from: '2026-04-01', to: '2026-09-15' } };
        } else if (endpoint === '/crm/customers') {
            report.requests.push(Object.fromEntries(url.searchParams));
            data = directoryResponse(url.searchParams);
        } else if (endpoint === '/crm/customers/coverage') {
            report.requests.push({ coverage: true, ...Object.fromEntries(url.searchParams) });
            data = coverage;
        } else if (endpoint.startsWith('/crm/customer/')) {
            data = profile(decodeURIComponent(endpoint.slice('/crm/customer/'.length)));
        }
        return route.fulfill({ status: 200, json: data });
    });
    page = await context.newPage();
    page.on('pageerror', (error) => report.pageErrors.push(error.message));

    const listRequest = (predicate = () => true) => page.waitForRequest((request) => {
        const url = new URL(request.url());
        return url.pathname === '/api/crm/customers' && predicate(url.searchParams);
    });
    /* Batch-18 Tools bar: the search is a searchbox, the showroom picker a
       multi-select button, and the phone filters sit behind a "Filters N" button. */
    const toolsBar = () => page.locator('#customer-directory-panel-customers .ax-appbar-tools');
    const showroomPicker = () => toolsBar().getByRole('button', { name: 'Showrooms', exact: true });
    const search = () => toolsBar().getByRole('searchbox', { name: 'Find customer', exact: true });
    const pageStatus = () => page.locator('.ax-pager-page').first().textContent();
    const lastList = () => [...report.requests].reverse().find((entry) => !entry.coverage);
    const noOverflow = async (label) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${label}: page overflow`);

    /* 1. Phone width, where the filters live in a drawer: three filters from
          the drawer, clear one remove chip, then reset all. (The shared filter
          bar shows its remove chips at every width, owner decision U071;
          step 2 checks the chip at 1440 px.) */
    await page.setViewportSize({ width: 390, height: 900 });
    let loaded = listRequest();
    await page.goto(`${base}/crm/customers`);
    await loaded;
    await page.getByRole('link', { name: 'Synthetic Customer 2', exact: true }).first().waitFor({ timeout: 15000 });
    await page.getByText('Mobile shared with 1 other record · not merged', { exact: true }).first().waitFor();
    await page.getByRole('button', { name: /^Filters/ }).click();
    const filterDrawer = page.getByRole('dialog', { name: 'Filters', exact: true });
    const chooseInDrawer = async (label, option) => {
        await filterDrawer.getByRole('combobox', { name: label, exact: true }).click();
        await page.getByRole('option', { name: option, exact: true }).click();
    };
    /* Nothing is applied yet, so the filter button counts none. */
    assert.equal((await page.getByRole('button', { name: /^Filters/ }).innerText()).trim(), 'Filters', 'no filter counted before one is chosen');
    let applied = listRequest((params) => params.get('kittyStatus') === 'active');
    await chooseInDrawer('Kitty status', 'Active Kitty');
    await applied;
    applied = listRequest((params) => params.get('callback') === 'overdue' && params.get('kittyStatus') === 'active');
    await chooseInDrawer('Callback', 'Callback overdue');
    await applied;
    applied = listRequest((params) => params.get('occasion') === 'next_30' && params.get('callback') === 'overdue' && params.get('kittyStatus') === 'active');
    await chooseInDrawer('Upcoming occasion', 'Occasion within 30 days');
    await applied;
    await filterDrawer.getByRole('button', { name: 'Done', exact: true }).click();
    await filterDrawer.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Filters 3', exact: true }).waitFor();
    /* U071 remove chips: the batch-18 Tools bar renders no chip row and no
       "Clear all" at any width, so the applied filters are named only inside
       the Filters sheet. One filter is cleared there instead. */
    if (await page.getByRole('button', { name: 'Remove Active Kitty filter', exact: true }).count() === 0) {
        finding('Customer Directory: no remove chips for applied filters (U071: "Remove Active Kitty filter" etc.) at any width');
    }
    await page.getByRole('button', { name: /^Filters/ }).click();
    applied = listRequest((params) => !params.has('kittyStatus') && params.get('callback') === 'overdue' && params.get('occasion') === 'next_30');
    await chooseInDrawer('Kitty status', 'Any Kitty status');
    await applied;
    await filterDrawer.getByRole('button', { name: 'Done', exact: true }).click();
    await filterDrawer.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Filters 2', exact: true }).waitFor();
    if (await page.getByRole('button', { name: 'Clear all', exact: true }).count() === 0) {
        finding('Customer Directory: no "Clear all" / reset-all control while filters are applied (only the empty-state "Clear filters")');
        await page.getByRole('button', { name: /^Filters/ }).click();
        applied = listRequest((params) => !params.has('callback') && params.get('occasion') === 'next_30');
        await chooseInDrawer('Callback', 'Any callback');
        await applied;
        applied = listRequest((params) => !params.has('callback') && !params.has('occasion') && !params.has('kittyStatus'));
        await chooseInDrawer('Upcoming occasion', 'Any occasion date');
        await applied;
        await filterDrawer.getByRole('button', { name: 'Done', exact: true }).click();
        await filterDrawer.waitFor({ state: 'hidden' });
    } else {
        applied = listRequest((params) => !params.has('callback') && !params.has('occasion') && !params.has('kittyStatus'));
        await page.getByRole('button', { name: 'Clear all', exact: true }).click();
        await applied;
    }
    assert.equal((await page.getByRole('button', { name: /^Filters/ }).innerText()).trim(), 'Filters', 'no filter counted once all are cleared');
    report.checks.push({ step: 'three filters, one cleared, then all cleared (390 px)', status: 'pass' });

    /* 2. Desktop: search, showroom and page 2 survive a profile visit and browser Back. */
    await page.setViewportSize({ width: 1440, height: 900 });
    applied = listRequest((params) => params.get('q') === 'Kumar');
    await search().fill('Kumar');
    await search().press('Enter');
    await applied;
    applied = listRequest((params) => params.get('q') === 'Kumar' && params.get('branchIds') === '7');
    await showroomPicker().click();
    await page.getByRole('option', { name: 'CHK · Synthetic showroom seven', exact: true }).click();
    await page.keyboard.press('Escape');
    await applied;
    /* U071: at 1440 px the applied showroom is named on the bar itself. */
    if (await page.getByRole('button', { name: 'Remove CHK filter', exact: true }).count() === 0) {
        finding('Customer Directory: no "Remove CHK filter" chip on a computer (U071)');
    }
    await noOverflow('desktop filters');
    assert.match(await showroomPicker().textContent(), /CHK · Synthetic showroom seven/);
    applied = listRequest((params) => params.get('page') === '2' && params.get('q') === 'Kumar' && params.get('branchIds') === '7');
    await page.getByRole('button', { name: 'Next page', exact: true }).click();
    await applied;
    await page.getByRole('link', { name: 'Synthetic Customer 16', exact: true }).first().waitFor();
    assert.match(await pageStatus(), /Page\s*2/);
    await page.getByRole('link', { name: 'Synthetic Customer 16', exact: true }).first().click();
    await page.waitForURL((url) => url.pathname.startsWith('/crm/customer/'));
    const requestsBeforeBack = report.requests.length;
    await page.goBack();
    await page.waitForURL((url) => url.pathname === '/crm/customers');
    await page.getByRole('link', { name: 'Synthetic Customer 16', exact: true }).first().waitFor();
    assert.equal(await search().inputValue(), 'Kumar', 'search restored');
    assert.match(await showroomPicker().textContent(), /CHK · Synthetic showroom seven/, 'showroom restored');
    assert.match(await pageStatus(), /Page\s*2/, 'page restored');
    // Back may be answered from the query cache for the restored key; any request it makes must carry the restored criteria.
    assert.ok(report.requests.slice(requestsBeforeBack).filter((entry) => !entry.coverage)
        .every((entry) => entry.q === 'Kumar' && entry.branchIds === '7' && entry.page === '2'), 'Back never requests other criteria');
    const refreshed = listRequest();
    await page.getByRole('button', { name: 'Refresh', exact: true }).first().click();
    const restoredParams = new URL((await refreshed).url()).searchParams;
    const restored = [Object.fromEntries(restoredParams)];
    assert.deepEqual([restoredParams.get('q'), restoredParams.get('branchIds'), restoredParams.get('page')], ['Kumar', '7', '2'], 'the restored criteria drive the API');
    assert.equal(new URL(page.url()).search, '', 'no search text in the URL');
    report.checks.push({ step: 'browser Back restores search, showroom and page 2', status: 'pass', restored: restored.at(-1) });

    /* 3. A reload of the directory starts clean. */
    loaded = listRequest();
    await page.reload();
    const afterReload = new URL((await loaded).url()).searchParams;
    await page.getByRole('link', { name: 'Synthetic Customer 2', exact: true }).first().waitFor();
    assert.equal(await search().inputValue(), '');
    assert.match(await showroomPicker().textContent(), /All active showrooms/, 'no showroom carried over a reload');
    assert.equal(afterReload.has('q') || afterReload.has('branchIds'), false);
    assert.match(await pageStatus(), /Page\s*1/);
    report.checks.push({ step: 'reload starts clean', status: 'pass' });

    /* 4. Match context, the single exact-match action and unlinked bills. */
    applied = listRequest((params) => params.get('q') === '1949');
    await search().fill('1949');
    await search().press('Enter');
    await applied;
    await page.getByText('Matched bill 1949 · FY 2024-25 · CHK', { exact: true }).first().waitFor();
    await page.getByText('Matched bill 1949 · FY 2025-26 · DLK', { exact: true }).first().waitFor();
    await page.getByText(/Bill 1949 found but not linked to a customer: FY 2025-26 · CHK \(payment documents name more than one customer\)/).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Open profile', exact: true }).count(), 0, 'two exact matches: no single-profile shortcut');
    applied = listRequest((params) => params.get('q') === '00051');
    await search().fill('00051');
    await search().press('Enter');
    await applied;
    await page.getByText('Matched Kitty account 00051', { exact: true }).first().waitFor();
    await page.getByRole('button', { name: 'Open profile', exact: true }).click();
    await page.waitForURL((url) => url.pathname === '/crm/customer/7/00103');
    await page.goBack();
    await page.waitForURL((url) => url.pathname === '/crm/customers');
    await page.getByRole('button', { name: 'Open profile', exact: true }).waitFor();
    assert.equal(await search().inputValue(), '00051');
    applied = listRequest((params) => params.get('q') === '5555');
    await search().fill('5555');
    await search().press('Enter');
    await applied;
    await page.getByText(/Bill 5555 found but not linked to a customer: FY 2025-26 · NRB \(sale lines without a payment document\)/).waitFor();
    await page.getByText('No matching customers', { exact: true }).first().waitFor();
    report.checks.push({ step: 'match context, open profile, unlinked bill notice', status: 'pass' });

    /* 5. Partial storage and a failed purchase summary are labelled, never zero. */
    applied = listRequest((params) => params.get('q') === 'partial');
    await search().fill('partial');
    await search().press('Enter');
    await applied;
    await page.getByText('Follow-up task storage is not configured. Callbacks show scheme calling only.', { exact: true }).waitFor();
    await page.getByText('No scheme callback · follow-ups unavailable', { exact: true }).first().waitFor();
    applied = listRequest((params) => params.get('q') === 'failedpurchase');
    await search().fill('failedpurchase');
    await search().press('Enter');
    await applied;
    await page.getByText(/Eligible purchase figures could not load/).waitFor();
    const failedCard = page.locator('#customer-directory-panel-customers .ax-list-card').filter({ hasText: 'Synthetic Customer 105' });
    await failedCard.locator('.ax-list-caret').click();
    await failedCard.locator('.ax-list-facts').getByText('Unavailable', { exact: true }).first().waitFor();
    assert.ok(await failedCard.locator('.ax-list-facts').getByText('Unavailable', { exact: true }).count() >= 2, 'eligible figures and inactivity show as unavailable');
    report.checks.push({ step: 'storage_not_configured and failed purchase states', status: 'pass' });

    /* 5b. OB-23 (clause 5): the two bases in one list, said out loud. The
       cohort follows the linked identity while the money beside it stays this
       showroom customer ID's, and the page NAMES both rather than leaving a
       reader to assume - the Customer 360 profile and this list must never
       read as a contradiction. A linked ID the viewer cannot open is counted
       and stated, never silently included and never silently dropped. */
    await toolsBar().getByRole('button', { name: 'Clear search', exact: true }).click();
    await page.getByRole('link', { name: 'Synthetic Customer 2', exact: true }).first().waitFor();
    const basisNote = page.locator('[data-directory-basis="linked_showroom_customer_ids_in_viewer_scope"]');
    await basisNote.waitFor();
    const basisText = (await basisNote.innerText()).replace(/\s+/g, ' ');
    assert.match(basisText, /Figures in this list are for this showroom\u2019s customer ID\./, basisText);
    assert.match(basisText, /The cohort follows the linked identity, and Customer 360 totals every linked ID you can open\./, basisText);
    assert.doesNotMatch(basisText, /outside your access/, 'nothing is hidden from this viewer, so nothing is claimed to be');

    applied = listRequest((params) => params.get('q') === 'scopedcohort');
    await search().fill('scopedcohort');
    await search().press('Enter');
    await applied;
    await page.getByRole('link', { name: 'Synthetic Customer 106', exact: true }).first().waitFor();
    const scopedText = (await basisNote.innerText()).replace(/\s+/g, ' ');
    assert.match(scopedText, /1 customer on this page has linked showroom IDs outside your access; those IDs are NOT included in the cohort\./, scopedText);

    applied = listRequest((params) => params.get('q') === 'failedidentity');
    await search().fill('failedidentity');
    await search().press('Enter');
    await applied;
    await page.getByRole('link', { name: 'Synthetic Customer 107', exact: true }).first().waitFor();
    const failedText = (await basisNote.innerText()).replace(/\s+/g, ' ');
    assert.match(failedText, /The linked identity could not be read for this page, so the cohort covers this showroom customer ID only\./, failedText);
    assert.doesNotMatch(failedText, /outside your access/, 'a failed identity read is never reported as a hidden showroom');
    report.checks.push({ step: 'OB-23 directory basis: cohort covers the linked identity, money stays per record, hidden IDs stated', status: 'pass' });

    /* 6. Link coverage loads only when its section is opened. */
    await toolsBar().getByRole('button', { name: 'Clear search', exact: true }).click();
    await page.getByRole('link', { name: 'Synthetic Customer 2', exact: true }).first().waitFor();
    assert.equal(report.requests.some((entry) => entry.coverage), false, 'collapsed coverage does not fetch');
    const coverageRequest = page.waitForRequest((request) => new URL(request.url()).pathname === '/api/crm/customers/coverage');
    await page.getByRole('button', { name: /^Data coverage/ }).click();
    await coverageRequest;
    await page.getByRole('region', { name: 'Data coverage', exact: true }).getByText('NRB', { exact: true }).first().waitFor();
    await page.getByText(/Kitty accounts without a showroom: ZZX/).waitFor();
    if (evidenceDir) {
        await fs.mkdir(evidenceDir, { recursive: true });
        await page.screenshot({ path: path.join(evidenceDir, 'customer-directory-1440.png'), fullPage: true });
    }
    report.checks.push({ step: 'lazy link coverage', status: 'pass' });

    /* 7. Every width: no overflow; phones use the filter drawer and cards with inactivity and next callback. */
    for (const width of [360, 390, 430, 768, 1024, 1280, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        loaded = listRequest();
        await page.goto(`${base}/crm/customers`);
        await loaded;
        await page.getByRole('link', { name: 'Synthetic Customer 2', exact: true }).first().waitFor();
        await page.evaluate(() => document.fonts.ready);
        await noOverflow(`directory ${width}`);
        if (width < 768) {
            const card = page.locator('.ax-list-card').filter({ has: page.getByRole('link', { name: 'Synthetic Customer 2', exact: true }) }).first();
            await card.locator('.ax-list-caret').click();
            await card.getByText('Inactivity', { exact: true }).waitFor();
            await card.getByText('Next Callback · IST', { exact: true }).waitFor();
            await card.getByText('No purchase in 3–6 months', { exact: true }).waitFor();
            await page.getByRole('button', { name: /^Filters/ }).click();
            const drawer = page.getByRole('dialog', { name: 'Filters', exact: true });
            await drawer.getByRole('combobox', { name: 'Kitty status', exact: true }).waitFor();
            await noOverflow(`filter drawer ${width}`);
            await drawer.getByRole('button', { name: 'Done', exact: true }).click();
            await drawer.waitFor({ state: 'hidden' });
            if (width === 360 && evidenceDir) await page.screenshot({ path: path.join(evidenceDir, 'customer-directory-360.png'), fullPage: true });
        }
        report.checks.push({ width, overflow: 'pass' });
    }

    /* 8. Phone layout (owner, 24-Sep-2026): the directory with a card opened,
          its Filters sheet, a bill-number search with match context and the
          unlinked-bill notice, and the opened data coverage, at 360 / 390 /
          430 on a touch screen (helpers/mobile-probe.mjs). The sheet covers
          the page on purpose, so that state skips the floating check. */
    /* The directory keeps its search in its own history entry, so the bill
       search runs last: a reload after it comes back with that search. */
    const openDirectory = async () => {
        await page.goto(`${base}/crm/customers`);
        await page.getByRole('link', { name: 'Synthetic Customer 2', exact: true }).first().waitFor();
    };
    for (const [label, ready, checks] of [
        ['card', async () => {
            await openDirectory();
            const card = page.locator('.ax-list-card').filter({ has: page.getByRole('link', { name: 'Synthetic Customer 2', exact: true }) }).first();
            await card.locator('.ax-list-caret').click();
            await card.getByText('Next Callback · IST', { exact: true }).waitFor();
        }],
        ['filters sheet', async () => {
            await openDirectory();
            await page.getByRole('button', { name: /^Filters/ }).click();
            await page.getByRole('dialog', { name: 'Filters', exact: true }).getByRole('combobox', { name: 'Kitty status', exact: true }).waitFor();
        }, DIALOG_CHECKS],
        ['data coverage', async () => {
            await openDirectory();
            await page.getByRole('button', { name: /^Data coverage/ }).click();
            await page.getByRole('region', { name: 'Data coverage', exact: true }).getByText('NRB', { exact: true }).first().waitFor();
        }],
        ['bill search', async () => {
            await page.goto(`${base}/crm/customers`);
            await search().fill('1949');
            await search().press('Enter');
            await page.getByText(/Bill 1949 found but not linked to a customer/).waitFor();
        }],
    ]) {
        await sweepPhoneAll(page, `customer-directory ${label}`, {
            results: report.phoneLayout,
            shots: evidenceDir,
            ...(checks ? { checks } : {}),
            open: ready,
        });
    }
    report.checks.push({ step: 'phone layout probe at 360 / 390 / 430', status: 'pass' });
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.appFindings, [], 'controls the batch-18 UI dropped (see report.appFindings)');
} finally {
    if (evidenceDir) {
        await fs.mkdir(evidenceDir, { recursive: true });
        await fs.writeFile(path.join(evidenceDir, 'customer-directory-browser.json'), JSON.stringify(report, null, 2));
    }
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors, requests: report.requests.length }, null, 2));
