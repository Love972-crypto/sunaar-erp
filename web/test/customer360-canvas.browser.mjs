/* Customer 360 to the owner-approved canvas (DESIGN-R1-G3, 20-Sep-2026).
 * Every /api call is intercepted with synthetic data; no backend, database
 * or external service is reached, and any other origin is aborted. The
 * shell's realtime ticket POST (and its stream) is the one allowed non-GET:
 * any other write is recorded and fails the run.
 *
 * Covers the design items:
 *   D-Customer-360-profile-web-1  one records card with an underline tablist
 *     (ink underline, muted labels, "—" for an unknown count, open follow-ups
 *     for Calls & follow-ups), the Overview rail of the latest six events
 *     with category-token dots and status chips, the Kitty side card (two
 *     accounts), Recent bills that open their bill in the Bills tab, Category
 *     Mix and Possible Related Records inside Bills, and the Selected period
 *     as its own collapsed card under the summary strips.
 *   D-Customer-360-profile-web-2  back row (no underline, returning-to text on
 *     the same row), a non-collapsible identity header with a 60px
 *     inset-surface avatar, the name as h1 at --fs-2xl, the canvas IDs line,
 *     actions at the end (44 × 44 icon-only Refresh, Open follow-ups after
 *     them), ten facts in five columns (two on phones), "Year not recorded"
 *     with the explanation as a tooltip, and a provenance / ownership footer
 *     on the inset surface.
 *   D-Customer-360-profile-web-5  (owner answer 19-Sep) Kitty facts the source
 *     supports only: the Current strip counts accounts, and nothing reads
 *     "paid to date", "due on", "installment N overdue" or "redeemed".
 *   D-Customer-360-profile-web-6  a zero return reads ₹0, never -₹0.
 * Widths 390, 768, 1024 and 1440 without horizontal overflow. */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents, liveEventsStats } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { sweepPhoneAll } from './helpers/phone-sweep-all.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.SUNAAR_QA_NODE_MODULES ? path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'customer360-canvas-failure.png');

const WIDTHS = process.env.SUNAAR_QA_WIDTHS ? process.env.SUNAAR_QA_WIDTHS.split(',').map(Number) : [390, 768, 1024, 1440];
const KEY = '999/00012';
const NAME = 'Synthetic Canvas Customer';
const user = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'QA Fixture', role_display: 'Super Admin', branch_ids: [] };
const report = { fixtureOnly: true, checks: [], pageErrors: [], blockedExternal: [], unexpectedWrites: [], requests: [], appFindings: [], phoneLayout: [] };
/* A design rule the page's own stylesheet states but the page does not show
   is recorded here and fails the run at the end, after every other check. */
const finding = (text) => { if (!report.appFindings.includes(text)) report.appFindings.push(text); };
const state = { tasksStorage: false };
const modes = (values = {}) => Object.fromEntries(['cash', 'cc', 'cheque', 'cn', 'neft', 'upi', 'app', 'adv', 'bok', 'coa', 'gep', 'grn', 'ibt', 'sep', 'sls', 'credit'].map((key) => [key, values[key] ?? '0']));
const envelope = (rows, extra = {}) => ({ rows, total: rows.length, pages: rows.length ? 1 : 0, page: 1, perPage: 15, status: 'ok', ...extra });

const identity = {
    id: '41', unique_customer_id: KEY, customer_id: '00012', customer_name: NAME, branch_id: 999, branch_code: 'QA',
    branch_name: 'Synthetic showroom', mobile: '0000000000', email: 'synthetic-canvas@example.invalid',
    rso_name: 'Synthetic Owner', rso_emp_code: 9001, created_date: '2023-04-04',
    /* A placeholder year: day and month only (C360-25). */
    birthday: '1900-09-20', birthday_source: '1900-09-20', birthday_effective: '1900-09-20', birthday_corrected: false,
    anniversary: '1990-02-14', anniversary_source: '1990-02-14', anniversary_effective: '1990-02-14', anniversary_corrected: false,
    first_synced_at: '2024-01-02T03:00:00Z', last_synced_at: '2026-08-14T02:30:00Z', last_source: 'jeweldb_customer_master',
};
const ACTION_TASK = { id: '7', due_at: '2026-08-12T12:30:00Z', reason: 'Synthetic Kitty installment reminder', workflow: 'kitty_follow_up',
    task_state: 'assigned', assignee_name: 'Synthetic Agent', overdue: true };

const profileBody = () => {
    const tasksStatus = state.tasksStorage ? 'storage_not_configured' : 'ok';
    const tasksOk = !state.tasksStorage;
    return {
        identity, access_scope: 'full_business', contact_masked: false,
        lifetime: { total_bills: 3, lifetime_gross: '350.00', lifetime_return: '0', lifetime_net: '350.00', first_purchase: '2024-11-09', last_purchase: '2026-01-11' },
        purchase_history: {
            eligible_bill_count: 2, first_qualifying_purchase: '2024-11-09', last_qualifying_purchase: '2026-01-11',
            eligible_gross: '320.00', eligible_returns: '0', eligible_net: '320.00', average_bill_value: '160.00',
            last_qualifying_bill_id: '2025/999/1949', last_qualifying_invoice_no: '1949', last_qualifying_net: '220.00',
            excluded_bill_count: 1, ambiguous_bill_count: 0, payment_document_count: 4,
        },
        /* A zero return must read ₹0, never -₹0 (D-Customer-360-profile-web-6). */
        category_mix: [{ cat: 'gold', pieces: 2, gross_value: '320.00', return_value: '0' }],
        summary: {
            as_of: { date: '2026-09-14', at: '2026-09-14T06:00:00Z', timezone: 'Asia/Kolkata' },
            purchase: { status: 'ok', eligible_bill_count: 2, eligible_net: '320.00', average_bill_value: '160.00',
                last_bill: { unique_bill_id: '2025/999/1949', invoice_no: '1949', purchase_date: '2026-01-11', net: '220.00' } },
            /* OB-18 (1), owner 20-Sep-2026: "Kitty paid to date" is CALCULATED
               (installment amount x paid installments) over the accounts that
               carry both fields — here all 3 — and never a source figure. */
            kitty: { status: 'ok', basis: 'source_account_snapshots', accounts_total: 3, accounts_active: 1, accounts_closed: 2, accounts_in_latest_snapshot: 1,
                paid_to_date: '84000.00', paid_to_date_accounts: 3, paid_to_date_basis: 'installment_amount_times_paid_installments' },
            bills: { status: 'ok', sale_bills_total: 3 },
            payments: { status: 'ok', documents_total: 3 },
            follow_up: {
                status: tasksStatus, tasks_status: tasksStatus, scheme_status: 'ok', timezone: 'Asia/Kolkata',
                next_task_due_at: tasksOk ? '2099-08-16T06:00:00Z' : null, next_task_reason: tasksOk ? 'Synthetic callback' : null,
                overdue_tasks: tasksOk ? 1 : null, open_tasks: tasksOk ? 2 : null, current_assignee_name: tasksOk ? 'Synthetic Agent' : null,
                next_task_assignee_name: tasksOk ? 'Synthetic Agent' : null, open_tasks_outside_scope: tasksOk ? 0 : null,
                next_scheme_follow_up_date: null, action_task: tasksOk ? ACTION_TASK : null,
            },
            segments: { status: 'ok', inactivity_bucket: 'months_6_12', inactivity_as_of: '2026-09-14', inactivity_reason: 'last_qualifying_purchase',
                history_start: '2023-04-01', repeat_buyer: true, kitty_member: true },
            identifiers: { canonical_key: KEY, source_customer_code: '00012', source: 'jeweldb_customer_master', showroom_namespace: 'QA', showroom_id: 999 },
            occasions: { status: 'ok', next_birthday: '2026-09-20', next_occasion_date: '2026-09-20', next_occasion_type: 'birthday', days_until: 6 },
            dates: { birthday: { source: '1900-09-20', effective: '1900-09-20', corrected: false }, birthday_year_known: false,
                anniversary: { source: '1990-02-14', effective: '1990-02-14', corrected: false }, anniversary_year_known: true },
            shared_mobile_records: 1,
        },
        field_ownership: { customer_name: 'source', mobile: 'source', birthday: 'crm_override', anniversary: 'source', follow_up_assignee: 'crm', contact_preference: 'crm', bills: 'source' },
        sections: { lifetime: 'ok', purchase_history: 'ok', category_mix: 'ok', kitty: 'ok', follow_up: tasksStatus, segments: 'ok', occasions: 'ok' },
        bills_as_of: '2026-08-13T20:00:00Z', stale: true, stale_reason: 'older_than_26h',
    };
};

const billDetail = {
    customer: { unique_customer_id: KEY }, access_scope: 'full_business',
    bill: { unique_bill_id: '2025/999/1949', fy_year: 2025, branch_id: 999, branch_code: 'QA', branch_name: 'Synthetic showroom', invoice_no: '1949',
        bill_first_date: '2026-01-11', rso_name: 'Synthetic Agent', doc_count: 1, gross_amt: '220.00', return_amt: '0', net_amt: '220.00', has_return: false },
    fy_bounds: { from: '2025-04-01', to: '2026-03-31' },
    status: { status: 'qualifying', status_label: 'Qualifying', purchase_date: '2026-01-11', line_gross: '220.00', line_returns: '0', line_net: '220.00' },
    reconciliation: { difference_flagged: false },
    items: [{ sale_date: '2026-01-11', source_code: 'QA', tagid: '0007', main_category: 'gold', productcat: 'Chain', qty: 1, nw: '9.600', finalsalepricewithtax: '220.00', taxamount: '0', totaldiscount: '0' }],
    return_lines: [], documents: [{ invoice_date: '2026-01-11', doc_id: 'DOC-CANVAS-1', source_code: 'QA', invoice_amt: '220.00', ...modes({ cash: '220.00' }) }],
    sections: { lines: 'ok', documents: 'ok', status: 'ok' }, bills_as_of: '2026-08-13T20:00:00Z', stale: false,
};

const timelineRow = (index, values) => ({ event_id: `event:${index}`, arm: 'x', source: 'follow_up', precision: 'timestamp', event_at: `2026-08-${String(20 - index).padStart(2, '0')}T06:00:00Z`,
    event_date: `2026-08-${String(20 - index).padStart(2, '0')}`, reference: null, actor: 'Synthetic Agent', amount: null, detail: `Synthetic event ${index}`, link: null, ...values });
const recordsBody = (section) => {
    if (section === 'bills') return envelope([
        { unique_bill_id: '2025/999/1949', invoice_no: '1949', bill_first_date: '2026-01-11', branch_code: 'QA', rso_name: 'Synthetic Agent', gross_amt: '220.00', return_amt: '0', net_amt: '220.00', ...modes(), link_method: 'direct' },
        { unique_bill_id: '2024/999/0333', invoice_no: '0333', bill_first_date: '2024-12-01', branch_code: 'QA', rso_name: 'Synthetic Agent', gross_amt: '30.00', return_amt: '0', net_amt: '30.00', ...modes(), link_method: 'direct' },
        { unique_bill_id: '2024/999/1949', invoice_no: '1949', bill_first_date: '2024-11-09', branch_code: 'QA', rso_name: 'Synthetic Agent', gross_amt: '100.00', return_amt: '0', net_amt: '100.00', ...modes(), link_method: 'direct' },
    ], { bills_as_of: '2026-08-13T20:00:00Z', stale: false });
    if (section === 'kitty') return envelope([
        { source_record_key: 'k1', scheme_account_no: 'KT-QA-1187', scheme_type: 'Synthetic 11-month plan', scheme_amount: '66000.00', maturity_amount: '72000.00', enrollment_date: '2025-04-01',
            maturity_date: '2026-03-01', account_close_date: null, installment_amount: '6000.00', total_installments: 11, paid_installments: 7, pending_installments: 4,
            last_payment_date: '2026-08-05', is_actionable: true, seen_now: true, last_seen_at: '2026-08-14T01:00:00Z' },
        { source_record_key: 'k2', scheme_account_no: 'KT-QA-0921', scheme_type: 'Synthetic closed plan', scheme_amount: '33000.00', maturity_amount: null, enrollment_date: '2024-02-12',
            maturity_date: '2025-01-12', account_close_date: '2025-02-01', installment_amount: '3000.00', total_installments: 11, paid_installments: 11, pending_installments: 0,
            last_payment_date: '2025-01-10', is_actionable: false, seen_now: false, last_seen_at: '2025-02-02T01:00:00Z' },
        { source_record_key: 'k3', scheme_account_no: 'KT-QA-0500', scheme_type: 'Synthetic third plan', enrollment_date: '2023-02-12', maturity_date: '2024-01-12',
            account_close_date: '2024-02-01', total_installments: 11, paid_installments: 11, is_actionable: false },
    ]);
    if (section === 'timeline') return envelope([
        timelineRow(1, { event_type: 'manual_call', status: 'no_answer' }),
        timelineRow(2, { event_type: 'purchase', source: 'sales', precision: 'date', event_at: null, status: 'qualifying', amount: '220.00', detail: 'Qualifying purchase · invoice 1949' }),
        timelineRow(3, { event_type: 'return', source: 'sales', precision: 'date', event_at: null, status: 'return_only', amount: '-30.00', detail: 'Return against 0333' }),
        timelineRow(4, { event_type: 'kitty_opened', source: 'kitty', status: 'overdue', detail: 'Kitty installment missed' }),
        timelineRow(5, { event_type: 'celebration_call', source: 'celebration', status: 'wished' }),
        timelineRow(6, { event_type: 'scheme_call', source: 'scheme_calling', status: 'connected' }),
        timelineRow(7, { event_type: 'imported_into_erp', source: 'crm_sync', status: null, detail: 'Imported into ERP' }),
    ]);
    if (section === 'shared_mobile') return envelope([{ unique_customer_id: '999/00077', customer_id: '00077', customer_name: 'Synthetic Relative', branch_code: 'QA', rso_name: null, created_date: '2024-01-01' }]);
    if (section === 'tasks') return envelope([{ id: '7', workflow: 'kitty_follow_up', reason: 'Synthetic Kitty installment reminder', task_state: 'assigned', due_at: '2026-08-12T12:30:00Z', overdue: true }]);
    return envelope([]);
};

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
try {
    const context = await browser.newContext({ timezoneId: 'Asia/Kolkata' });
    await context.addInitScript(({ value, origin }) => {
        if (window.location.origin !== origin) return;
        localStorage.setItem('sunaar.token', 'isolated-customer360-canvas-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(value));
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
        else if (endpoint.startsWith('/crm/customer/')) data = profileBody();
        else if (endpoint === '/crm/customers/records') {
            const section = url.searchParams.get('section');
            report.requests.push({ section, page: url.searchParams.get('page') });
            data = recordsBody(section);
        } else if (endpoint === '/crm/customers/bill') data = billDetail;
        return route.fulfill({ status: 200, json: data });
    });
    page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));

    const header = () => page.getByRole('region', { name: 'Customer Identity', exact: true });
    const records = () => page.getByRole('region', { name: 'Customer records', exact: true });
    const tab = (label) => records().getByRole('tab', { name: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\&]/g, '\\$&')}(\\s(\\d+|—|No data))?$`) });
    const panel = (key) => page.locator(`#customer360-panel-${key}`);
    const token = (name) => page.evaluate((property) => {
        const probe = document.createElement('span');
        probe.style.color = `var(${property})`;
        (document.querySelector('.ax-root') || document.body).append(probe);
        const value = getComputedStyle(probe).color;
        probe.remove();
        return value;
    }, name);
    const noOverflow = async (label) => {
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.ok(overflow <= 0, `${label}: page overflows by ${overflow}px`);
    };
    const load = async (width) => {
        await page.goto('about:blank');
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/crm/customer/${KEY}`);
        await header().getByRole('heading', { level: 1, name: NAME }).waitFor({ timeout: 45000 });
        await page.evaluate(() => document.fonts.ready);
    };

    for (const width of WIDTHS) {
        state.tasksStorage = false;
        await load(width);

        /* web-2: the back control has no underline and body-small type. */
        const back = page.getByRole('link', { name: 'Customer directory', exact: true });
        assert.equal(await back.evaluate((node) => getComputedStyle(node).textDecorationLine), 'none', 'The back control is not underlined');

        /* web-2: the header card is not collapsible; the name is the page's own h1. */
        assert.equal(await header().locator('.ax-section-toggle').count(), 0, 'The identity header has no collapse toggle');
        const name = header().getByRole('heading', { level: 1, name: NAME });
        const nameSize = await name.evaluate((node) => getComputedStyle(node).fontSize);
        const expectedSize = await page.evaluate(() => {
            const probe = document.createElement('span'); probe.style.fontSize = 'var(--fs-2xl)'; (document.querySelector('.ax-root') || document.body).append(probe);
            const size = getComputedStyle(probe).fontSize; probe.remove(); return size;
        });
        assert.equal(nameSize, expectedSize, 'The customer name uses --fs-2xl');
        // Retired: pre-batch-18 design (a .topbar-page-title reading "Customer 360"; the anvatrix app bar carries the shell name only).
        assert.doesNotMatch(await page.locator('.ax-appbar').innerText(), new RegExp(NAME), 'The app bar never carries the customer');
        const headerText = await header().innerText();
        assert.match(headerText, /Customer key 999\/00012 · Source code 00012 · JewelDB customer master/);
        if (width >= 768) {
            const avatar = header().locator('.customer360-avatar');
            const avatarStyle = await avatar.evaluate((node) => ({ w: node.getBoundingClientRect().width, bg: getComputedStyle(node).backgroundColor, color: getComputedStyle(node).color }));
            assert.equal(Math.round(avatarStyle.w), 60, 'A 60px avatar');
            /* crm-bridge.css .customer360-avatar: sunken surface, muted ink. */
            assert.equal(avatarStyle.bg, await page.evaluate(() => { const p = document.createElement('span'); p.style.backgroundColor = 'var(--surface-sunken)'; (document.querySelector('.ax-root') || document.body).append(p); const v = getComputedStyle(p).backgroundColor; p.remove(); return v; }));
            assert.equal(avatarStyle.color, await token('--ink-muted'));
            assert.equal(await avatar.innerText(), 'SC');
        }
        const actions = header().locator('.customer360-actions');
        assert.deepEqual(await actions.getByRole('button').evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label') || button.textContent.trim())),
            ['Log a call', 'Add follow-up', 'Refresh profile']);
        const refresh = await actions.getByRole('button', { name: 'Refresh profile', exact: true }).boundingBox();
        assert.ok(refresh.width >= 43.5 && refresh.height >= 43.5, `Refresh is 44 × 44 (${refresh.width} × ${refresh.height})`);
        assert.equal(await header().getByRole('button', { name: 'Open follow-ups', exact: true }).count(), 1, 'Open follow-ups follows the actions');

        /* web-2: five columns on desktop, two on phones.
           PREMISE UPDATED 21-Sep-2026, owner-approved (OB-19): the identity
           facts gained an ELEVENTH, "WhatsApp consent" - consent is assumed
           for every customer and is stated as an assumption, never as a
           recorded consent. The grid shape is unchanged. */
        const facts = header().locator('.customer360-facts--identity');
        assert.equal(await facts.locator('dt').count(), 11);
        assert.equal(await facts.locator('dt', { hasText: /^WhatsApp consent$/i }).count(), 1);
        const columns = await facts.evaluate((node) => getComputedStyle(node).gridTemplateColumns.split(' ').length);
        if (width >= 1024) assert.equal(columns, 5, 'Five fact columns on desktop');
        if (width < 768) assert.equal(columns, 2, 'Two fact columns on phones');
        const birthday = facts.locator('div').filter({ has: page.locator('dt', { hasText: /^Birthday$/i }) });
        assert.match(await birthday.innerText(), /20-Sep\s+Year not recorded/);
        assert.doesNotMatch(await birthday.innerText(), /1900|no age is shown/);
        assert.match(await birthday.locator('small', { hasText: 'Year not recorded' }).getAttribute('title'), /day and month only/);
        assert.doesNotMatch(headerText, /Canonical key|(?<!Linked )Bills as of|Next callback|Overdue tasks/i, 'Moved facts are not repeated in the header');

        /* web-2: footer chips on the inset surface. */
        const footer = header().locator('.customer360-ownership');
        const footerText = await footer.innerText();
        assert.match(footerText, /Editable in CRM/);
        assert.match(footerText, /Source-owned/i);
        assert.match(footerText, /Source record/i);
        assert.match(footerText, /Linked bills as of/i);
        assert.match(footerText, /Stale/i);
        assert.equal(await footer.getByRole('link', { name: 'Correct date', exact: true }).count(), 1);
        /* crm-bridge.css .customer360-ownership: the sunken (inset) surface. */
        assert.equal(await footer.evaluate((node) => getComputedStyle(node).backgroundColor),
            await page.evaluate(() => { const p = document.createElement('span'); p.style.backgroundColor = 'var(--surface-sunken)'; (document.querySelector('.ax-root') || document.body).append(p); const v = getComputedStyle(p).backgroundColor; p.remove(); return v; }));

        /* web-5: the Current strip counts Kitty accounts; no paid-to-date figure. */
        const current = page.getByRole('region', { name: 'Current', exact: true });
        assert.match(await current.innerText(), /Kitty accounts\s+3\s+1 active · not sales/i);
        assert.doesNotMatch(await current.innerText(), /paid to date/i);

        /* web-1: the Selected period is its own collapsed card, outside the records card. */
        const period = page.getByRole('region', { name: 'Selected period', exact: true });
        assert.equal(await period.locator('.ax-section-toggle').getAttribute('aria-expanded'), 'false');
        assert.equal(await records().getByRole('region', { name: 'Selected period', exact: true }).count(), 0);

        /* web-1: tab counts ("—" never 0) and the underline style. */
        const labels = await records().getByRole('tab').evaluateAll((tabs) => tabs.map((node) => node.textContent.replace(/\s+/g, ' ').trim()));
        assert.deepEqual(labels.map((label) => label.replace(/\s\d+$/, ' n')), ['Overview', 'Bills n', 'Payments n', 'Kitty n', 'Calls & follow-ups n', 'Timeline']);
        assert.equal(labels[4], 'Calls & follow-ups 2', 'Calls & follow-ups counts the open follow-ups');
        /* C360-02 (owner decision 25-Sep-2026, restored in the new design's
           own selected style): the open tab is the anvatrix .ax-tab selected
           state - a brand-ink label on a 2px brand underline - and the others
           muted labels on a transparent line. (The old ink underline stays
           retired.) */
        assert.equal(await tab('Overview').getAttribute('aria-selected'), 'true');
        await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== 'running'));
        const selectedStyle = await tab('Overview').evaluate((node) => ({ color: getComputedStyle(node).borderBottomColor, width: getComputedStyle(node).borderBottomWidth, text: getComputedStyle(node).color }));
        const otherStyle = await tab('Timeline').evaluate((node) => ({ color: getComputedStyle(node).borderBottomColor, width: getComputedStyle(node).borderBottomWidth, text: getComputedStyle(node).color }));
        if (JSON.stringify(selectedStyle) === JSON.stringify(otherStyle)) {
            finding(`Customer 360 records tabs: the selected tab looks like the others (selected ${JSON.stringify(selectedStyle)}, other ${JSON.stringify(otherStyle)})`);
        }
        assert.equal(selectedStyle.color, await token('--brand'), 'C360-02: the open tab has the brand underline');
        assert.equal(selectedStyle.width, '2px', 'C360-02: a 2px underline');
        assert.equal(selectedStyle.text, await token('--brand-ink'), 'C360-02: the open tab label is brand ink');
        assert.equal(otherStyle.text, await token('--ink-muted'), 'C360-02: the other tabs are muted labels');
        assert.notEqual(otherStyle.color, selectedStyle.color, 'C360-02: the other tabs carry no underline colour');

        /* web-1: Recent activity shows the latest six events as a rail. */
        const activity = panel('overview').getByRole('region', { name: 'Recent activity', exact: true });
        const items = activity.locator('.customer360-activity__item');
        await items.first().waitFor();
        assert.equal(await items.count(), 6, 'Six events, not the whole page');
        assert.equal(await activity.locator('ol').count(), 1);
        /* The status chip is the anvatrix list meta beside the event title. */
        assert.equal(await activity.locator('.customer360-activity__title .ax-list-meta').count(), 6, 'Each event with a status shows a status chip');
        const dot = (kind) => activity.locator(`.customer360-activity__item--${kind} .customer360-activity__dot`).first()
            .evaluate((node) => getComputedStyle(node, '::after').borderTopColor);
        const colour = (property) => page.evaluate((name) => { const p = document.createElement('span'); p.style.borderTopColor = `var(${name})`; p.style.borderTopStyle = 'solid'; (document.querySelector('.ax-root') || document.body).append(p); const v = getComputedStyle(p).borderTopColor; p.remove(); return v; }, property);
        /* crm-bridge.css .customer360-activity__item--*: purchase chart-4, return chart-2, overdue danger. */
        assert.equal(await dot('purchase'), await colour('--chart-4'));
        assert.equal(await dot('return'), await colour('--chart-2'));
        assert.equal(await dot('overdue'), await colour('--danger'));
        assert.notEqual(await dot('purchase'), await dot('return'), 'purchase and return dots differ');
        assert.match(await activity.innerText(), /19[- ]Aug[- ]2026(?:,| ·) 11:30 IST/, 'A timed event shows its IST time');

        /* web-1 + web-5: the Kitty card lists two accounts with source facts only. */
        const kittyCard = panel('overview').getByRole('region', { name: 'Kitty accounts', exact: true });
        await kittyCard.getByText('KT-QA-1187', { exact: true }).waitFor();
        assert.equal(await kittyCard.locator('li').count(), 2);
        const kittyText = await kittyCard.innerText();
        assert.match(kittyText, /KT-QA-1187\s+Active/i);
        assert.match(kittyText, /7 of 11 installments paid \(source\) · maturity 01-Mar-2026/);
        assert.match(kittyText, /KT-QA-0921\s+Closed[\s\S]*Closed 01-Feb-2025/i);
        /* OB-18 (1), owner 20-Sep-2026: the 19-Sep hold on every Kitty amount
           (D-Customer-360-profile-web-5) is lifted for exactly ONE figure —
           "Kitty paid to date" = installment amount x paid installments — and
           it must say it is calculated, never a source figure. Amount due,
           overdue installments and redeemed-into-bill stay held back, and the
           per-account lines still carry no amount at all. */
        assert.match(kittyText, /Kitty paid to date\s+₹[\d,]+\s+Calculated from installments/i);
        assert.doesNotMatch(kittyText, /due on|overdue|redeem/i, 'No unconfirmed Kitty figure');
        const kittyAccountsText = (await kittyCard.locator('li').allInnerTexts()).join(' | ');
        assert.doesNotMatch(kittyAccountsText, /₹|paid to date/i, 'the per-account lines carry source facts only');

        /* web-6: no negative zero anywhere on the profile. */
        assert.doesNotMatch(await page.locator('main').innerText(), /-₹0\b|−₹0\b/);

        /* web-1: a recent bill opens its detail in the Bills tab. */
        const billsCard = panel('overview').getByRole('region', { name: 'Recent bills', exact: true });
        await billsCard.getByRole('button').filter({ hasText: 'Bill 1949' }).filter({ hasText: 'FY 2025-26' }).click();
        /* Batch-18: the bill is a record card in Bills; it opens (aria-expanded)
           with its detail in the card body. */
        const openBill = panel('bills').locator('.ax-list-card[data-open="true"]')
            .filter({ has: page.locator('.ax-list-title', { hasText: '1949' }) }).filter({ has: page.locator('.ax-list-title', { hasText: 'FY 2025-26' }) });
        await openBill.locator(':scope > .ax-list-body').getByText(/DOC-CANVAS-1/).first().waitFor();
        assert.equal(await tab('Bills').getAttribute('aria-selected'), 'true');
        assert.equal(await openBill.locator(':scope > .ax-list-head').getAttribute('aria-expanded'), 'true');
        /* The list focuses the opened bill's disclosure one frame after the
           row renders, so poll rather than read once. */
        let billFocus = false;
        for (let attempt = 0; attempt < 40 && !billFocus; attempt += 1) {
            billFocus = await openBill.locator(':scope > .ax-list-head').evaluate((node) => node === document.activeElement);
            if (!billFocus) await page.waitForTimeout(100);
        }
        assert.ok(billFocus, 'Focus moves to the opened bill');
        /* web-6: the bills list shows a zero return as ₹0. */
        assert.doesNotMatch(await panel('bills').innerText(), /-₹0\b/);

        /* web-1: Category Mix and Possible Related Records live in the Bills tab. */
        assert.equal(await panel('bills').getByRole('region', { name: 'Category Mix', exact: true }).count(), 1);
        assert.equal(await panel('bills').getByRole('region', { name: 'Possible Related Records', exact: true }).count(), 1);
        assert.equal(await panel('overview').getByRole('region', { name: 'Possible Related Records', exact: true }).count(), 0);
        await panel('bills').getByRole('region', { name: 'Category Mix', exact: true }).locator('.ax-section-toggle').click();
        const mixText = await panel('bills').getByRole('region', { name: 'Category Mix', exact: true }).innerText();
        assert.match(mixText, /₹320[\s\S]*₹0\b/, 'A zero category return reads ₹0');
        assert.doesNotMatch(mixText, /-₹0\b/);

        /* The header's related-records link opens that section in Bills. */
        await tab('Overview').click();
        await header().getByRole('button', { name: /1 possible related record/ }).click();
        await panel('bills').getByText('Synthetic Relative', { exact: true }).first().waitFor();
        assert.equal(await tab('Bills').getAttribute('aria-selected'), 'true');

        /* web-1: the full-timeline link selects the Timeline tab. */
        await tab('Overview').click();
        await panel('overview').getByRole('button', { name: 'Open full timeline · 7 events', exact: true }).click();
        assert.equal(await tab('Timeline').getAttribute('aria-selected'), 'true');
        await noOverflow(`Customer 360 at ${width}`);
        if ([390, 1440].includes(width)) {
            await tab('Overview').click();
            await page.screenshot({ path: path.join(output, `customer360-canvas-${width}.png`), fullPage: true });
        }
        report.checks.push({ width, backRow: 'pass', header: 'pass', facts: 'pass', footer: 'pass', kittyFacts: 'pass', tabs: 'pass', rail: 'pass', recentBillOpens: 'pass', noNegativeZero: 'pass', overflow: 'pass' });
    }

    /* web-2: opened from the directory, the back row keeps the returning-to
       text on the same row (desktop). */
    await page.goto('about:blank');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/crm/customers`);
    await page.evaluate((key) => {
        window.history.pushState({ usr: { customerDirectory: { q: 'canvas', page: 2 } }, key: 'fixture-state', idx: 1 }, '', `/crm/customer/${key}`);
        window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
    }, KEY);
    await header().getByRole('heading', { level: 1, name: NAME }).waitFor({ timeout: 45000 });
    const returning = page.locator('.customer360-returning');
    await returning.waitFor();
    const backBox = await page.locator('.customer360-back').first().boundingBox();
    const returningBox = await returning.boundingBox();
    assert.ok(Math.abs((backBox.y + backBox.height / 2) - (returningBox.y + returningBox.height / 2)) < 12, 'Back control and returning-to text share one row');
    assert.ok(returningBox.x > backBox.x + backBox.width, 'Returning-to text sits to the right');
    report.checks.push({ backRowReturning: 'pass' });

    /* web-1: an unknown count shows "—", never 0 (follow-up storage not set up). */
    state.tasksStorage = true;
    await load(1440);
    assert.equal((await tab('Calls & follow-ups').textContent()).replace(/\s+/g, ' ').trim(), 'Calls & follow-ups No data');
    state.tasksStorage = false;
    report.checks.push({ unknownCountDash: 'pass' });

    /* Phone layout (owner, 24-Sep-2026): the canvas header, facts and rail,
       the related records opened in Bills, and the back row returning to the
       directory, at 360 / 390 / 430 on a touch screen (helpers/mobile-probe.mjs). */
    const openProfile = async () => {
        await page.goto(`${base}/crm/customer/${KEY}`);
        await header().getByRole('heading', { level: 1, name: NAME }).waitFor({ timeout: 45000 });
    };
    for (const [label, ready] of [
        ['overview', openProfile],
        ['related records', async () => {
            await openProfile();
            await header().getByRole('button', { name: /1 possible related record/ }).click();
            await panel('bills').getByText('Synthetic Relative', { exact: true }).first().waitFor();
        }],
        ['returning to directory', async () => {
            await page.goto(`${base}/crm/customers`);
            await page.evaluate((key) => {
                window.history.pushState({ usr: { customerDirectory: { q: 'canvas', page: 2 } }, key: 'fixture-state', idx: 1 }, '', `/crm/customer/${key}`);
                window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
            }, KEY);
            await header().getByRole('heading', { level: 1, name: NAME }).waitFor({ timeout: 45000 });
            await page.locator('.customer360-returning').waitFor();
        }],
    ]) {
        await sweepPhoneAll(page, `customer360-canvas ${label}`, { results: report.phoneLayout, shots: output, open: ready });
    }
    report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });

    report.confirmCalls = await page.evaluate(() => window.__confirmCalls || 0);
    report.liveEvents = { ...liveEventsStats };
    assert.deepEqual(report.unexpectedWrites, [], 'The page only reads; the realtime ticket is the one allowed POST');
    assert.equal(report.confirmCalls, 0, 'window.confirm is never used');
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.blockedExternal, []);
    assert.deepEqual(report.appFindings, [], 'design rules the page does not show (see report.appFindings)');
} catch (error) {
    report.failure = error.message;
    if (page) await page.screenshot({ path: path.join(output, 'customer360-canvas-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'customer360-canvas-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, unexpectedWrites: report.unexpectedWrites, liveEvents: report.liveEvents, pageErrors: report.pageErrors }, null, 2));
