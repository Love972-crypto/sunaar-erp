/* Customer 360 "possible related records" header link (U210). Every /api
 * call is answered here with synthetic data; no backend, database or external
 * service is reached, and any other origin is aborted. The shell's realtime
 * ticket POST (and its stream) is the one allowed non-GET: any other write is
 * recorded and fails the run.
 *
 * The profile's summary.shared_mobile_records is the number of OTHER
 * customer records the viewer may open whose mobile has the same last 10
 * digits (crmInsights.customerProfile, the Possible related records
 * section's own total). The fixture proves:
 *   - a positive count shows one header link, "2 possible related records ·
 *     same mobile, not merged"; the Possible Related Records section starts
 *     closed and its list is not requested before it opens
 *   - the section lives in the Bills tab (DESIGN-R1-G3); the link, from
 *     another tab too, selects Bills, opens that section, focuses its toggle
 *     and loads the list (not merged, each row a separate customer link)
 *   - 0 (a comparable mobile nobody else shares), null (fewer than 10 digits)
 *     and a failed count (sections.shared_mobile 'failed', null) show no
 *     header link and never a "0 related records" text; the section can
 *     still be opened by hand
 * Widths 360 and 1440; the page never overflows horizontally. */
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
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'customer360-related-link-failure.png');

const WIDTHS = [360, 1440];
const KEY = '999/00012';
const NAME = 'Synthetic Related Records Customer';
const LINK_TEXT = '2 possible related records · same mobile, not merged';
const user = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'QA Fixture', role_display: 'Super Admin', branch_ids: [] };
const report = { fixtureOnly: true, checks: [], pageErrors: [], blockedExternal: [], unexpectedWrites: [], requests: [], phoneLayout: [] };
/* The count the profile sends, and whether that part failed. */
const state = { sharedMobile: 2, sharedMobileFailed: false };
const envelope = (rows, extra = {}) => ({ rows, total: rows.length, pages: rows.length ? 1 : 0, page: 1, perPage: 15, status: 'ok', ...extra });

const identity = {
    id: '41', unique_customer_id: KEY, customer_id: '00012', customer_name: NAME, branch_id: 999, branch_code: 'QA',
    branch_name: 'Synthetic showroom for browser verification', mobile: '0000000000', email: 'synthetic-related@example.invalid',
    rso_name: 'Synthetic Owner', rso_emp_code: 9001, created_date: '2023-04-04',
    birthday: null, anniversary: null, birthday_source: null, birthday_effective: null, birthday_corrected: false,
    anniversary_source: null, anniversary_effective: null, anniversary_corrected: false,
    first_synced_at: '2024-01-02T03:00:00Z', last_synced_at: '2026-08-14T02:30:00Z', last_source: 'jeweldb_customer_master',
};

const profileBody = () => ({
    identity,
    access_scope: 'full_business',
    contact_masked: false,
    contact_preference: { restriction: 'unknown', restricted: false, storage: 'configured' },
    lifetime: { total_bills: 1, lifetime_gross: '100.00', lifetime_return: '0.00', lifetime_net: '100.00', first_purchase: '2025-11-09', last_purchase: '2025-11-09' },
    purchase_history: {
        eligible_bill_count: 1, first_qualifying_purchase: '2025-11-09', last_qualifying_purchase: '2025-11-09',
        eligible_gross: '100.00', eligible_returns: '0.00', eligible_net: '100.00', average_bill_value: '100.00',
        last_qualifying_bill_id: '2025/999/1001', last_qualifying_invoice_no: '1001', last_qualifying_net: '100.00',
        excluded_bill_count: 0, ambiguous_bill_count: 0, payment_document_count: 1,
    },
    category_mix: [],
    summary: {
        as_of: { date: '2026-09-19', at: '2026-09-19T06:00:00Z', timezone: 'Asia/Kolkata' },
        purchase: { status: 'ok', basis: 'observed_qualifying_mis_definition', as_of: '2026-09-19', eligible_bill_count: 1, eligible_net: '100.00', average_bill_value: '100.00',
            last_bill: { unique_bill_id: '2025/999/1001', invoice_no: '1001', purchase_date: '2025-11-09', net: '100.00' } },
        kitty: { status: 'ok', basis: 'source_account_snapshots', link_basis: 'source_links_then_current_manual_overrides', accounts_total: 0, accounts_active: 0,
            accounts_closed: 0, accounts_in_latest_snapshot: 0, latest_snapshot_at: null },
        bills: { status: 'ok', basis: 'sale_bills_only_payment_documents_under_payments', link_basis: 'source_links_then_current_manual_overrides', sale_bills_total: 1 },
        payments: { status: 'ok', basis: 'recorded_payment_documents_not_an_allocation_ledger', documents_total: 1 },
        follow_up: {
            status: 'ok', tasks_status: 'ok', scheme_status: 'ok', timezone: 'Asia/Kolkata', next_task_due_at: null, next_task_id: null, next_task_reason: null,
            overdue_tasks: 0, open_tasks: 0, current_assignee_name: null, next_task_assignee_name: null, open_tasks_outside_scope: 0,
            current_assignee_employee_id: null, next_scheme_follow_up_date: null,
            action_task_basis: 'earliest_due_open_task_in_viewer_follow_up_scope_excluding_celebration_calls', action_task: null,
        },
        segments: {
            status: 'ok', inactivity_bucket: 'months_6_12', inactivity_as_of: '2026-09-19',
            inactivity_thresholds: { months_3: '2026-06-19', months_6: '2026-03-19', months_12: '2025-09-19' },
            inactivity_basis: 'calendar_months_since_last_observed_qualifying_purchase', inactivity_reason: 'last_qualifying_purchase',
            history_start: '2023-04-01', history_start_config: 'configured', coverage_complete: true, repeat_buyer: false, kitty_member: false,
        },
        shared_mobile_records: state.sharedMobileFailed ? null : state.sharedMobile,
        identifiers: { canonical_key: KEY, source_customer_code: '00012', source: 'jeweldb_customer_master', showroom_namespace: 'QA', showroom_id: 999 },
        occasions: { status: 'ok', as_of: '2026-09-19', basis: 'effective_dates_crm_correction_over_source', next_birthday: null, next_anniversary: null,
            next_occasion_date: null, next_occasion_type: null, days_until: null },
        dates: { birthday: { source: null, effective: null, corrected: false }, anniversary: { source: null, effective: null, corrected: false },
            corrected_by_name: null, corrected_at: null, birthday_year_known: null, anniversary_year_known: null, year_rule: 'year_1900_or_earlier_is_not_recorded' },
        period: null,
    },
    field_ownership: { customer_name: 'source', customer_id: 'source', mobile: 'source', email: 'source', showroom: 'source', rso_name: 'source',
        created_date: 'source', birthday: 'source', anniversary: 'source', follow_up_assignee: 'crm', contact_preference: 'crm',
        bills: 'source', payments: 'source', kitty_accounts: 'source' },
    sections: { lifetime: 'ok', purchase_history: 'ok', category_mix: 'ok', kitty: 'ok', follow_up: 'ok', segments: 'ok', occasions: 'ok',
        bills: 'ok', payments: 'ok', shared_mobile: state.sharedMobileFailed ? 'failed' : 'ok' },
    bills_as_of: '2026-09-19T00:30:00Z', stale: false, stale_reason: null,
    history_basis: 'all_available_linked_records',
    financial_coverage: { receivable: 'source_unavailable', unallocated_credit: 'source_unavailable', kitty_collection_ledger: 'source_unavailable', full_lifetime_history: 'not_verified' },
});

/* Two other showroom customer records with the same last 10 mobile digits. */
const sharedRows = [
    { unique_customer_id: '999/00077', customer_id: '00077', customer_name: 'Synthetic Family Member', branch_id: 999, branch_code: 'QA', rso_name: 'Synthetic Owner', created_date: '2024-02-01' },
    { unique_customer_id: '998/00012', customer_id: '00012', customer_name: 'Synthetic Other Showroom Record', branch_id: 998, branch_code: 'QB', rso_name: null, created_date: '2024-05-06' },
];
const recordsBody = (section) => {
    if (section === 'shared_mobile') {
        return envelope(state.sharedMobile > 0 ? sharedRows : [], { basis: 'same_last_10_mobile_digits_not_merged', label: 'Possible related records — not merged' });
    }
    if (section === 'bills') {
        return envelope([{ unique_bill_id: '2025/999/1001', invoice_no: '1001', bill_first_date: '2025-11-09', branch_code: 'QA', rso_name: 'Synthetic Owner',
            gross_amt: '100.00', return_amt: '0', net_amt: '100.00', has_return: false, sale_net_qty: 1, cash: '100.00', link_method: 'direct' }],
        { bills_as_of: '2026-09-19T00:30:00Z', stale: false, stale_reason: null, link_overrides: 'ok' });
    }
    if (section === 'timeline') return envelope([], { sources: {}, link_overrides: 'ok' });
    return envelope([]);
};

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
try {
    const context = await browser.newContext();
    await context.addInitScript(({ value, origin }) => {
        if (window.location.origin !== origin) return;
        localStorage.setItem('sunaar.token', 'isolated-customer360-related-fixture');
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
            report.requests.push({ kind: 'profile', id });
            if (id !== KEY) return route.fulfill({ status: 404, json: { message: 'Customer not found or outside your access.' } });
            data = profileBody();
        } else if (endpoint === '/crm/customers/records') {
            const section = url.searchParams.get('section');
            report.requests.push({ kind: 'records', section });
            data = recordsBody(section);
        }
        return route.fulfill({ status: 200, json: data });
    });
    page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));

    const identityCard = () => page.getByRole('region', { name: 'Customer Identity', exact: true });
    const relatedCard = () => page.getByRole('region', { name: 'Possible Related Records', exact: true });
    const relatedToggle = () => relatedCard().locator('.ax-section-toggle').first();
    const relatedLink = () => identityCard().getByRole('button', { name: /possible related record/ });
    const records = () => page.getByRole('region', { name: 'Customer records', exact: true });
    const sharedRequests = () => report.requests.filter((request) => request.kind === 'records' && request.section === 'shared_mobile').length;
    const noOverflow = async (label) => {
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.ok(overflow <= 0, `${label}: page overflows by ${overflow}px`);
    };
    const loadProfile = async (width) => {
        await page.goto('about:blank');
        report.requests = [];
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/crm/customer/${KEY}`);
        await identityCard().getByText('Source record', { exact: true }).waitFor({ timeout: 45000 });
        /* Possible Related Records sits in the Bills tab (DESIGN-R1-G3). */
        await records().getByRole('tab', { name: /^Bills(\s\d+)?$/ }).click();
        await relatedCard().waitFor();
    };

    for (const width of WIDTHS) {
        /* 1. A positive count: one header link; the section waits closed. */
        state.sharedMobile = 2; state.sharedMobileFailed = false;
        await loadProfile(width);
        assert.equal(await relatedLink().count(), 1, `one related-records link at ${width}`);
        assert.equal((await relatedLink().innerText()).replace(/\s+/g, ' ').trim(), LINK_TEXT);
        assert.equal(await relatedToggle().getAttribute('aria-expanded'), 'false', 'the section starts closed');
        assert.equal(sharedRequests(), 0, 'the related list is not read before the section opens');
        await noOverflow(`header link ${width}`);
        if (width === 360) await page.screenshot({ path: path.join(output, `customer360-related-link-${width}.png`), fullPage: false });

        /* 2. From another tab: the link selects Bills, opens the section and focuses its toggle. */
        await records().getByRole('tab', { name: /^Overview$/ }).click();
        await page.getByRole('tabpanel', { name: /^Overview$/ }).waitFor();
        await relatedLink().click();
        await page.waitForFunction(() => document.activeElement?.classList.contains('ax-section-toggle')
            && document.activeElement.textContent.trim() === 'Possible Related Records');
        assert.equal(await records().getByRole('tab', { name: /^Bills(\s\d+)?$/ }).getAttribute('aria-selected'), 'true', 'Bills is the selected tab');
        assert.equal(await relatedToggle().getAttribute('aria-expanded'), 'true', 'the section is open');
        const list = relatedCard();
        await list.getByRole('link', { name: 'Synthetic Family Member', exact: true }).first().waitFor();
        assert.equal(sharedRequests(), 1, 'the related list is read once, when the section opens');
        const listText = await list.innerText();
        assert.match(listText, /Family members and shops often share one number\. Each row is a separate showroom customer ID; no figure on this page includes it, and nothing is merged\./);
        assert.match(listText, /Synthetic Other Showroom Record/);
        const inView = await relatedToggle().evaluate((element) => {
            const box = element.getBoundingClientRect();
            return box.top >= 0 && box.bottom <= window.innerHeight;
        });
        assert.equal(inView, true, `the opened section is scrolled into view at ${width}`);
        await noOverflow(`opened section ${width}`);
        if (width === 1440) await page.screenshot({ path: path.join(output, `customer360-related-open-${width}.png`), fullPage: false });
        /* The toggle still closes it (controlled SectionCard). */
        await relatedToggle().click();
        assert.equal(await relatedToggle().getAttribute('aria-expanded'), 'false');
        report.checks.push({ width, headerLink: LINK_TEXT, opensSection: 'pass', focusesToggle: 'pass', fromOtherTab: 'pass', listLoadedOnOpenOnly: 'pass' });

        /* 3. 0, not comparable (null) and failed (null): no header link, never a zero. */
        for (const [label, count, failed] of [['zero', 0, false], ['not comparable', null, false], ['failed', 2, true]]) {
            state.sharedMobile = count; state.sharedMobileFailed = failed;
            await loadProfile(width);
            assert.equal(await relatedLink().count(), 0, `${label}: no related-records link at ${width}`);
            assert.doesNotMatch(await identityCard().innerText(), /\b0 possible related records?\b/i, `${label}: never a zero count`);
            await relatedToggle().click();
            await relatedCard().locator(`:text-is("${count > 0 ? 'Synthetic Family Member' : 'No other record shares this mobile'}"):visible`).first().waitFor();
            await noOverflow(`${label} ${width}`);
            report.checks.push({ width, state: label, headerLink: 'absent', sectionStillOpens: 'pass' });
        }
    }

    /* 4. Phone layout (owner, 24-Sep-2026): the Bills tab with Possible
       Related Records opened, at 360 / 390 / 430 on a touch screen
       (helpers/mobile-probe.mjs). */
    await sweepPhoneAll(page, 'customer360-related-link bills', {
        results: report.phoneLayout,
        shots: output,
        open: async () => {
            state.sharedMobile = 2; state.sharedMobileFailed = false;
            await page.goto(`${base}/crm/customer/${KEY}`);
            await identityCard().getByText('Source record', { exact: true }).waitFor({ timeout: 45000 });
            await relatedLink().click();
            await relatedCard().getByRole('link', { name: 'Synthetic Family Member', exact: true }).first().waitFor();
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
        await page.screenshot({ path: path.join(output, 'customer360-related-link-failure.png'), fullPage: true }).catch(() => {});
    }
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'customer360-related-link-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors, unexpectedWrites: report.unexpectedWrites }, null, 2));
