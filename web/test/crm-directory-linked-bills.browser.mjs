/* Customer Directory "Linked Bills" cell (OB-02, owner decision 20-Sep-2026).
 *
 * The owner reads the linked-bill COUNT first, so the cell leads with the count
 * and its unit ("2 bills") and puts the AMOUNT beneath it as a muted caption
 * ("₹1.12L"). A customer with no linked bill has no count at all: the cell
 * reads "No linked bill", never "0 bills" and never "₹0" — a missing figure is
 * not a zero. Both figures already travel in the same directory read
 * (bill_count and net_value), so nothing here needs a second query per row.
 * The directory SELECT COALESCEs both to 0, so the no-linked-bill row is
 * asserted in the ZEROS shape the API really sends as well as the null shape.
 *
 * Also checked: the C360 role scope and contact masking are untouched — an RSO
 * ('user', own_and_assigned_customers) still sees the same count-led cell with
 * a masked mobile — the phone card carries the same pair at 390 px with no
 * horizontal page scroll, and the page writes nothing but the one realtime
 * ticket POST.
 *
 * Run against a Vite started with SUNAAR_QA_FIXTURE=1 (helpers/qaGuard.mjs):
 *   SUNAAR_QA_NODE_MODULES=<dir with playwright> SUNAAR_QA_BASE=http://127.0.0.1:<port> \
 *     SUNAAR_QA_EVIDENCE_DIR=<dir> node web/test/crm-directory-linked-bills.browser.mjs
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { sweepPhoneAll } from './helpers/phone-sweep-all.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.SUNAAR_QA_NODE_MODULES ? path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
const report = { fixtureOnly: true, checks: [], pageErrors: [], unexpectedWrites: [], phoneLayout: [] };

const VIEWERS = {
    super_admin: { id: 999401, role: 'super_admin', account_type: 'admin', full_name: 'Directory QA Fixture', role_display: 'Super Admin' },
    /* An RSO: own_and_assigned_customers, contact masked. */
    user: { id: 999402, role: 'user', account_type: 'employee', sub: 999402, branch_ids: [7], full_name: 'Synthetic RSO', role_display: 'RSO' },
};
const emptyEnvelope = { rows: [], data: [], count: 0, total: 0, pages: 0, page: 1, perPage: 15, status: 'ok', resources: [], pagination: { total: 0, pages: 0, page: 1, perPage: 15 } };
const SECTIONS = { linked_bills: 'ok', purchase_history: 'ok', callbacks: 'ok', last_outcome: 'ok', unlinked_bill_matches: 'not_requested' };

const row = (n, extra = {}) => ({
    unique_customer_id: `7/${String(n).padStart(5, '0')}`, customer_id: String(n).padStart(5, '0'), customer_name: `Linked Customer ${n}`,
    branch_id: 7, branch_code: 'CHK', branch_name: 'Synthetic showroom seven', mobile: '9812345678', email: null,
    rso_name: 'Synthetic RSO', rso_emp_code: 77, created_date: '2024-04-02', last_synced_at: '2026-09-13T08:00:00Z', kitty: false,
    bill_count: 2, first_bill: '2025-05-10', last_bill: '2026-06-02', gross_value: '112000.00', return_value: '0', net_value: '112000.00',
    manual_bill_count: 0, kitty_status: 'none', kitty_accounts: 0, kitty_active_accounts: 0, manual_kitty_accounts: 0,
    open_tasks: 0, overdue_tasks: 0, next_task_due_at: null, next_scheme_callback_date: null,
    next_callback_at: null, callback_state: 'none', next_callback_source: null,
    last_outcome: null, last_outcome_source: null, last_outcome_at: null,
    next_birthday: null, next_anniversary: null, next_occasion_date: null, next_occasion_type: null, days_until: null,
    shared_mobile_records: 0, matched_bills: null, matched_kitty_accounts: null,
    eligible_bill_count: 2, first_qualifying_purchase: '2023-10-18', last_qualifying_purchase: '2026-06-02', eligible_gross: '120000.00',
    eligible_returns: '8000.00', eligible_net: '112000.00', average_bill_value: '56000.00', last_qualifying_bill_id: '2026/7/0418',
    last_qualifying_invoice_no: '0418', last_qualifying_net: '112000.00', excluded_bill_count: 0, ambiguous_bill_count: 0, payment_document_count: 2,
    match_rank: null, match_type: null, cohort: 'existing', inactivity_bucket: 'months_3_6', inactivity_reason: 'last_qualifying_purchase',
    history_start: null, coverage_complete: true, contact_restriction: null,
    ...extra,
});

/* Four deliberate shapes: many bills, exactly one bill (singular unit), and the
   no-linked-bill customer in BOTH shapes the row can arrive in.
   crmCustomer.service.js's directory SELECT sends COALESCE(l.bill_count, 0) and
   COALESCE(l.net_value, 0), so the shape the API ACTUALLY emits for a customer
   the source links to no bill is zeros (row 203), not nulls. Row 204 keeps the
   all-null shape as well, so the cell is proved on both. Only first_bill and
   last_bill are genuinely null in the real payload — they are not COALESCEd. */
const ROWS = [
    row(201),
    row(202, { customer_name: 'Single Bill Customer', bill_count: 1, net_value: '48000.00', last_bill: '2026-05-01', first_bill: '2026-05-01' }),
    row(203, {
        customer_name: 'No Linked Bill Customer',
        bill_count: 0, net_value: '0', gross_value: '0', return_value: '0', first_bill: null, last_bill: null,
    }),
    row(204, { customer_name: 'Null Linked Bill Customer', bill_count: null, net_value: null, gross_value: null, return_value: null, first_bill: null, last_bill: null }),
];
/* The service masks contacts below manager (contactPrivacy maskMobile: six
   asterisks and the last four digits), so the RSO's envelope carries the
   masked value exactly as the API would send it. The cell change must leave
   that rendering untouched. */
const maskedRows = ROWS.map((entry) => ({ ...entry, mobile: `******${String(entry.mobile).slice(-4)}` }));
const envelope = (viewerRole) => ({
    rows: viewerRole === 'user' ? maskedRows : ROWS, total: ROWS.length, page: 1, perPage: 15, pages: 1,
    access_scope: viewerRole === 'user' ? 'own_and_assigned_customers' : 'full_business',
    exact_match_count: null, unlinked_bill_matches: null, purchase_history_as_of: '2026-09-15',
    cohort_period: { from: '2026-04-01', to: '2026-09-15' }, callback_source: 'ok', sections: { ...SECTIONS },
    bills_as_of: '2026-09-15T02:00:00.000Z', stale: false, stale_reason: null,
    contact_masked: viewerRole === 'user', link_overrides: 'ok',
});

await assertFixtureServer(base);

const runViewer = async (browser, viewerRole) => {
    const user = VIEWERS[viewerRole];
    const masked = viewerRole === 'user';
    const context = await browser.newContext();
    await context.addInitScript((fixtureUser) => {
        localStorage.setItem('sunaar.token', 'isolated-linked-bills-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(fixtureUser));
    }, user);
    await context.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (!url.pathname.startsWith('/api')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        const live = answerLiveEvents(route);
        if (live) return live;
        if (route.request().method() !== 'GET') {
            report.unexpectedWrites.push(`${route.request().method()} ${url.pathname}`);
            return route.fulfill({ status: 500, json: { message: 'Unexpected write in the linked-bills fixture.' } });
        }
        const endpoint = url.pathname.slice(4);
        let data = emptyEnvelope;
        if (endpoint === '/auth/me') data = { user };
        else if (endpoint === '/crm/customers/filter-options') {
            data = { showrooms: [{ branch_id: 7, code: 'CHK', name: 'Synthetic showroom seven' }], owners: [],
                access_scope: viewerRole === 'user' ? 'own_and_assigned_customers' : 'full_business',
                sections: { showrooms: 'ok', owners: 'ok' }, cohort_period: { from: '2026-04-01', to: '2026-09-15' } };
        } else if (endpoint === '/crm/customers') data = envelope(viewerRole);
        return route.fulfill({ status: 200, json: data });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));

    /* The directory is one card list at every width: each customer card
       carries the Linked Bills fact (the old desktop table cell and phone card
       field in one place). */
    const list = page.locator('#customer-directory-panel-customers .ax-list').first();
    const cardOf = (name) => list.locator('.ax-list-card').filter({ has: page.locator('.ax-list-head', { hasText: name }) }).first();
    const factOf = async (name, label) => {
        const fact = cardOf(name).locator('.ax-list-facts > div')
            .filter({ has: page.locator('.ax-list-fact-k', { hasText: new RegExp(`^${label}$`) }) }).first();
        return (await fact.locator('.ax-list-fact-v').innerText()).replace(/\s+/g, ' ').trim();
    };

    /* Desktop. */
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/crm/customers`);
    await cardOf('Linked Customer 201').waitFor();
    await cardOf('Linked Customer 201').locator('.ax-list-caret').click();
    assert.equal(await cardOf('Linked Customer 201').locator('.ax-list-head').getAttribute('aria-expanded'), 'true');
    assert.equal(await cardOf('Linked Customer 201').locator('.ax-list-fact-k', { hasText: /^Linked Bills$/ }).count(), 1, 'the Linked Bills fact is present');
    const cellOf = (name) => factOf(name, 'Linked Bills');

    const many = await cellOf('Linked Customer 201');
    assert.match(many, /^2 bills\b/, `the count leads the cell: ${many}`);
    assert.match(many, /^2 bills ₹1\.12L/, `the amount sits under the count: ${many}`);
    const one = await cellOf('Single Bill Customer');
    assert.match(one, /^1 bill ₹48K/, `one bill reads in the singular: ${one}`);

    /* The no-linked-bill case, in the shape the API really sends (zeros from
       the COALESCEs) and in the all-null shape: no count, no amount, never a
       zero, in both. */
    const none = await cellOf('No Linked Bill Customer');
    assert.match(none, /^No linked bill/, `a customer with no linked bill says so: ${none}`);
    assert.doesNotMatch(none, /0 bills/, `never "0 bills": ${none}`);
    assert.doesNotMatch(none, /₹0\b/, `never a zero amount: ${none}`);
    const noneNull = await cellOf('Null Linked Bill Customer');
    assert.match(noneNull, /^No linked bill/, `an all-null linked row says so too: ${noneNull}`);
    assert.doesNotMatch(noneNull, /0 bills/, `never "0 bills" for the null shape: ${noneNull}`);
    assert.doesNotMatch(noneNull, /₹0\b/, `never a zero amount for the null shape: ${noneNull}`);

    /* Masking is untouched: an RSO still sees the masked mobile beside the
       same count-led cell, a manager-and-above viewer the full number. */
    const contact = await factOf('Linked Customer 201', 'Contact');
    assert.equal(contact.startsWith('******'), masked, `contact masking unchanged for ${viewerRole}: ${contact}`);

    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no page overflow at 1440');
    await cardOf('Linked Customer 201').screenshot({ path: path.join(output, `crm-directory-linked-bills-1440-${viewerRole}.png`) });

    /* Phone: the same pair on the opened card, stacked, with no horizontal scroll. */
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(`${base}/crm/customers`);
    const card = cardOf('Linked Customer 201');
    await card.waitFor();
    await card.locator('.ax-list-caret').click();
    await card.locator('.ax-list-facts').waitFor();
    const cardText = `Linked bills ${await factOf('Linked Customer 201', 'Linked Bills')}`;
    assert.match(cardText, /Linked bills 2 bills ₹1\.12L/, `the phone card carries the pair: ${cardText}`);
    await cardOf('No Linked Bill Customer').locator('.ax-list-caret').click();
    const emptyCard = `Linked bills ${await factOf('No Linked Bill Customer', 'Linked Bills')}`;
    assert.match(emptyCard, /Linked bills No linked bill/, `the phone card says so too: ${emptyCard}`);
    assert.doesNotMatch(emptyCard, /Linked bills 0 bills/, `never "0 bills" on the card: ${emptyCard}`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no page overflow at 390');
    await card.screenshot({ path: path.join(output, `crm-directory-linked-bills-390-${viewerRole}.png`) });

    /* Phone layout (owner, 24-Sep-2026): the directory with the linked-bills
       card opened, at 360 / 390 / 430 on a touch screen (helpers/mobile-probe.mjs). */
    await sweepPhoneAll(page, `crm-directory-linked-bills ${viewerRole}`, {
        results: report.phoneLayout,
        shots: output,
        open: async () => {
            await page.goto(`${base}/crm/customers`);
            await cardOf('Linked Customer 201').locator('.ax-list-caret').click();
            await cardOf('Linked Customer 201').locator('.ax-list-facts').waitFor();
        },
    });

    report.checks.push({ viewer: viewerRole, countLeads: 'pass', amountBeneath: 'pass', singular: 'pass', noLinkedBill: 'pass', maskingUnchanged: 'pass', phoneCard: 'pass' });
    await context.close();
};

const browser = await chromium.launch({ headless: true, channel: 'chrome' });
try {
    for (const viewerRole of ['super_admin', 'user']) await runViewer(browser, viewerRole);
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.unexpectedWrites, [], 'the directory writes nothing but the realtime ticket');
} finally {
    await fs.writeFile(path.join(output, 'crm-directory-linked-bills-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors, unexpectedWrites: report.unexpectedWrites }, null, 2));
