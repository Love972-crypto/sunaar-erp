/* Customer 360 design cleanup DESIGN-R2-G4 (20-Sep-2026). Every /api call is
 * intercepted with synthetic data; no backend, database or external service
 * is reached, and any other origin is aborted. The shell's realtime ticket
 * POST (and its stream) is the one allowed non-GET: any other write is
 * recorded and fails the run.
 *
 * Covers the design items:
 *   D-Customer-360-profile-web-3  'Log a call' is the primary header action
 *     with an open task; with none it is not rendered and 'Add follow-up' is
 *     primary; with follow-ups failed it is disabled and says why. The Next
 *     action card shows "Overdue N days", the task facts with the scheme
 *     callback, 'Log a call' and 'Reschedule'; "No open follow-up" with an Add
 *     follow-up button; "Could not load" with Try again.
 *   D-Customer-360-profile-web-4  four compact KPIs per strip on one line
 *     (--fs-2xl), the coverage chip in the History header, Last bill "date ·
 *     N days ago", Outstanding receivable "Unavailable" in the muted colour,
 *     Next callback "16-Sep 11:30" with "IST · assignee", Overdue tasks in the
 *     danger colour with the task reason, the scheme callback in the Kitty
 *     and Next action lines.
 *   D-Customer-360-profile-web-7  full rupees in KPIs and tables, DD-Mon-YYYY
 *     dates, no "Sept" and no compact K / L figure in a table amount.
 *   D-Customer-360-profile-web-8  sentence-case source values; category names
 *     with category-token swatches (PJWS beside "Antique / PJWS").
 *   D-Customer-360-profile-web-9  24px chips toned by meaning that wrap at
 *     390px, kind prefixes for screen readers only, an occasion icon.
 *   D-Customer-360-profile-web-10  ice provenance chips for as-of, coverage and
 *     sync; the Current title is plain "Current".
 *   D-Customer-360-profile-web-11  headings inside main: the customer name is
 *     the h1 and each section card title an h2.
 *   D-Customer-360-profile-web-12  the record actions are separate links, and
 *     every link in a note, a mobile card or the actions row is 44px tall at
 *     390px.
 *   D-Customer-360-profile-web-13  table status pills are 24px inline chips.
 *   D-Calling-workspace-mobile-9  a link inside a call panel
 *     (.customer360-detail) is 44px tall on phones.
 * Widths 390, 768 and 1440 without horizontal overflow. */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents, liveEventsStats } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.SUNAAR_QA_NODE_MODULES ? path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'design-r2-g4-customer360-failure.png');

const WIDTHS = process.env.SUNAAR_QA_WIDTHS ? process.env.SUNAAR_QA_WIDTHS.split(',').map(Number) : [390, 768, 1440];
const KEY = '999/00482';
const NAME = 'Synthetic Design Customer';
const user = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'QA Fixture', role_display: 'Super Admin', branch_ids: [] };
const report = { fixtureOnly: true, checks: [], pageErrors: [], blockedExternal: [], unexpectedWrites: [] };
/* tasks: 'open' (an overdue open task), 'none' (no open task), 'failed'. */
const state = { tasks: 'open' };
const modes = (values = {}) => Object.fromEntries(['cash', 'cc', 'cheque', 'cn', 'neft', 'upi', 'app', 'adv', 'bok', 'coa', 'gep', 'grn', 'ibt', 'sep', 'sls', 'credit'].map((key) => [key, values[key] ?? '0']));
const envelope = (rows, extra = {}) => ({ rows, total: rows.length, pages: rows.length ? 1 : 0, page: 1, perPage: 15, status: 'ok', ...extra });
const REASON = 'Synthetic Kitty installment follow-up';
/* next_task_* is the earliest task still due in the future, never the overdue one. */
const FUTURE_REASON = 'Synthetic future callback';
const ACTION_TASK = { id: '2291', due_at: '2026-09-12T12:30:00Z', reason: REASON, workflow: 'kitty_follow_up', task_state: 'assigned', assignee_name: 'Synthetic Agent', overdue: true };

const identity = {
    id: '41', unique_customer_id: KEY, customer_id: '00482', customer_name: NAME, branch_id: 999, branch_code: 'QA', branch_name: 'Synthetic showroom',
    mobile: '0000000000', email: 'synthetic-design@example.invalid', rso_name: 'Synthetic Owner', rso_emp_code: 9001, created_date: '2023-04-04',
    birthday: '1990-09-20', birthday_effective: '1990-09-20', birthday_source: '1990-09-20', birthday_corrected: false,
    anniversary: null, first_synced_at: '2024-01-02T03:00:00Z', last_synced_at: '2026-08-14T02:30:00Z', last_source: 'jeweldb_customer_master',
};

const followUpFor = () => {
    if (state.tasks === 'failed') return { status: 'failed', tasks_status: 'failed', scheme_status: 'ok', next_scheme_follow_up_date: '2026-09-20' };
    const open = state.tasks === 'open';
    return {
        status: 'ok', tasks_status: 'ok', scheme_status: 'ok', timezone: 'Asia/Kolkata',
        next_task_due_at: open ? '2026-09-16T06:00:00Z' : null, next_task_reason: open ? FUTURE_REASON : null, next_task_assignee_name: open ? 'Synthetic Agent' : null,
        overdue_tasks: open ? 1 : 0, open_tasks: open ? 2 : 0, current_assignee_name: open ? 'Synthetic Agent' : null, open_tasks_outside_scope: 0,
        next_scheme_follow_up_date: '2026-09-20', action_task: open ? ACTION_TASK : null,
    };
};
const profileBody = () => {
    const followUp = followUpFor();
    return {
        identity, access_scope: 'full_business', contact_masked: false,
        contact_preference: { storage: 'configured', restriction: 'do_not_call', restricted: true, reason: 'Synthetic request', source: 'call_disposition',
            updated_by_name: 'Synthetic Agent', updated_at: '2026-09-01T06:00:00Z' },
        lifetime: { total_bills: 5, lifetime_gross: '342800.00', lifetime_return: '18500.00', lifetime_net: '324300.00', first_purchase: '2023-10-18', last_purchase: '2026-06-02' },
        purchase_history: {
            eligible_bill_count: 4, first_qualifying_purchase: '2023-10-18', last_qualifying_purchase: '2026-06-02',
            eligible_gross: '342800.00', eligible_returns: '18500.00', eligible_net: '324300.00', average_bill_value: '81075.00',
            last_qualifying_bill_id: '2026/999/0418', last_qualifying_invoice_no: '0418', last_qualifying_net: '112000.00',
            excluded_bill_count: 1, ambiguous_bill_count: 0, payment_document_count: 6,
        },
        category_mix: [
            { cat: 'gold-plain', pieces: 2, gross_value: '320000.00', return_value: '0' },
            { cat: 'pjws', pieces: 1, gross_value: '22800.00', return_value: '18500.00' },
        ],
        summary: {
            as_of: { date: '2026-09-14', at: '2026-09-14T06:00:00Z', timezone: 'Asia/Kolkata' },
            purchase: { status: 'ok', eligible_bill_count: 4, eligible_net: '324300.00', average_bill_value: '81075.00',
                last_bill: { unique_bill_id: '2026/999/0418', invoice_no: '0418', purchase_date: '2026-06-02', net: '112000.00' } },
            kitty: { status: 'ok', basis: 'source_account_snapshots', accounts_total: 2, accounts_active: 1, accounts_closed: 1 },
            bills: { status: 'ok', sale_bills_total: 2 },
            payments: { status: 'ok', documents_total: 0 },
            follow_up: followUp,
            segments: { status: 'ok', inactivity_bucket: 'months_3_6', inactivity_as_of: '2026-09-14', inactivity_reason: 'last_qualifying_purchase',
                history_start: '2023-04-01', repeat_buyer: true, kitty_member: true },
            identifiers: { canonical_key: KEY, source_customer_code: '00482', source: 'jeweldb_customer_master' },
            occasions: { status: 'ok', next_birthday: '2026-09-20', next_occasion_date: '2026-09-20', next_occasion_type: 'birthday', days_until: 6 },
            dates: { birthday: { source: '1990-09-20', effective: '1990-09-20', corrected: false }, birthday_year_known: true },
            shared_mobile_records: 0,
        },
        field_ownership: { customer_name: 'source', mobile: 'source', birthday: 'crm_override', follow_up_assignee: 'crm', contact_preference: 'crm', bills: 'source' },
        sections: { lifetime: 'ok', purchase_history: 'ok', category_mix: 'ok', kitty: 'ok', follow_up: followUp.status, segments: 'ok', occasions: 'ok' },
        bills_as_of: '2026-09-14T00:30:00Z', stale: false,
    };
};
const billDetail = {
    customer: { unique_customer_id: KEY }, access_scope: 'full_business',
    bill: { unique_bill_id: '2026/999/0418', fy_year: 2026, branch_id: 999, branch_code: 'QA', branch_name: 'Synthetic showroom', invoice_no: '0418',
        bill_first_date: '2026-06-02', rso_name: 'Synthetic Agent', doc_count: 1, gross_amt: '112000.00', return_amt: '0', net_amt: '112000.00' },
    fy_bounds: { from: '2026-04-01', to: '2027-03-31' },
    status: { status: 'qualifying', status_label: 'Qualifying', purchase_date: '2026-06-02', line_gross: '112000.00', line_returns: '0', line_net: '112000.00' },
    reconciliation: { difference_flagged: false },
    items: [{ sale_date: '2026-06-02', source_code: 'QA', tagid: '0007', main_category: 'gold-plain', productcat: 'Chain', qty: 1, nw: '9.600', finalsalepricewithtax: '112000.00', taxamount: '3262.14', totaldiscount: '0' }],
    return_lines: [], documents: [{ invoice_date: '2026-06-02', doc_id: 'DOC-G4-1', source_code: 'QA', invoice_amt: '112000.00', ...modes({ upi: '46000.00', cash: '66000.00' }) }],
    sections: { lines: 'ok', documents: 'ok', status: 'ok' }, bills_as_of: '2026-09-14T00:30:00Z', stale: false,
};
const recordsBody = (section) => {
    if (section === 'bills') return envelope([
        { unique_bill_id: '2026/999/0418', invoice_no: '0418', bill_first_date: '2026-06-02', branch_code: 'QA', rso_name: 'Synthetic Agent', gross_amt: '112000.00', return_amt: '0', net_amt: '112000.00', ...modes(), link_method: 'direct' },
        { unique_bill_id: '2025/999/0960', invoice_no: '0960', bill_first_date: '2026-01-11', branch_code: 'QA', rso_name: 'Synthetic Agent', gross_amt: '142800.00', return_amt: '18500.00', net_amt: '124300.00', ...modes(), link_method: 'direct' },
    ], { bills_as_of: '2026-09-14T00:30:00Z', stale: false });
    if (section === 'kitty') return envelope([
        { source_record_key: 'k1', scheme_account_no: 'KT-G4-1187', scheme_type: 'Synthetic 11-month plan', group_status: 'running', maturity_type: 'gold', scheme_amount: '66000.00', maturity_amount: '72000.00',
            enrollment_date: '2026-02-12', maturity_date: '2027-01-12', account_close_date: null, installment_amount: '6000.00', total_installments: 11, paid_installments: 7, pending_installments: 4,
            last_payment_date: '2026-08-12', is_actionable: true, seen_now: true, last_seen_at: '2026-09-14T00:30:00Z' },
        { source_record_key: 'k2', scheme_account_no: 'KT-G4-0921', scheme_type: 'Synthetic closed plan', group_status: 'closed', maturity_type: 'gold', scheme_amount: '66000.00', maturity_amount: null,
            enrollment_date: '2025-02-12', maturity_date: '2026-01-12', account_close_date: '2026-06-02', installment_amount: '6000.00', total_installments: 11, paid_installments: 11, pending_installments: 0,
            last_payment_date: '2026-01-10', is_actionable: false, seen_now: false, last_seen_at: '2026-06-03T01:00:00Z' },
    ]);
    if (section === 'tasks') return envelope(state.tasks === 'open'
        ? [{ id: '2291', workflow: 'kitty_follow_up', reason: REASON, task_state: 'assigned', due_at: '2026-09-12T12:30:00Z', overdue: true, assignee_name: 'Synthetic Agent' }]
        : []);
    if (section === 'calls') return envelope([
        { event_id: 'call:1', source: 'follow_up', event_at: '2026-09-13T11:35:00Z', actor: 'Synthetic Agent', outcome: 'no_answer', direction: 'outbound',
            callback: '2026-09-16', task_id: '2291', reference: 'Task 2291', remark: 'Synthetic remark' },
    ]);
    if (section === 'timeline') return envelope([
        { event_id: 'event:1', arm: 'x', source: 'follow_up', precision: 'timestamp', event_at: '2026-09-13T11:35:00Z', event_date: '2026-09-13', event_type: 'manual_call',
            status: 'no_answer', reference: 'Task 2291', actor: 'Synthetic Agent', amount: null, detail: 'Synthetic call attempt', link: { type: 'task', task_id: '2291' } },
        { event_id: 'event:2', arm: 'x', source: 'sales', precision: 'date', event_at: null, event_date: '2026-06-02', event_type: 'purchase', status: 'qualifying',
            reference: null, actor: 'Synthetic Agent', amount: '112000.00', detail: 'Qualifying purchase · invoice 0418', link: null },
        { event_id: 'event:3', arm: 'x', source: 'sales', precision: 'date', event_at: null, event_date: '2026-03-21', event_type: 'return', status: 'return_only',
            reference: null, actor: null, amount: '-18500.00', detail: 'Return against 0960', link: null },
    ]);
    return envelope([]);
};

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
try {
    const context = await browser.newContext({ timezoneId: 'Asia/Kolkata' });
    await context.addInitScript(({ value, origin }) => {
        if (window.location.origin !== origin) return;
        localStorage.setItem('sunaar.token', 'isolated-design-r2-g4-fixture');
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
        else if (endpoint === '/crm/customers/records') data = recordsBody(url.searchParams.get('section'));
        else if (endpoint === '/crm/customers/bill') data = billDetail;
        return route.fulfill({ status: 200, json: data });
    });
    page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));

    const header = () => page.getByRole('region', { name: 'Customer Identity', exact: true });
    const region = (name) => page.getByRole('region', { name, exact: true });
    const records = () => region('Customer records');
    const tab = (label) => records().getByRole('tab', { name: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\&]/g, '\\$&')}(\\s(\\d+|—))?$`) });
    const panel = (key) => page.locator(`#customer360-panel-${key}`);
    const computed = (property, value) => page.evaluate(([prop, css]) => {
        const probe = document.createElement('span');
        probe.style.setProperty(prop, css);
        document.body.append(probe);
        const result = getComputedStyle(probe).getPropertyValue(prop);
        probe.remove();
        return result;
    }, [property, value]);
    const style = (locator, property) => locator.evaluate((node, prop) => getComputedStyle(node).getPropertyValue(prop), property);
    const height = async (locator) => (await locator.boundingBox()).height;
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
    const actionNames = () => header().locator('.customer360-actions').getByRole('button')
        .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label') || button.textContent.trim()));

    for (const width of WIDTHS) {
        state.tasks = 'open';
        await load(width);
        const phone = width < 768;

        /* web-11: headings inside main — the name is the h1, section titles h2. */
        const headings = await page.locator('main').evaluate((main) => [...main.querySelectorAll('h1, h2')].map((node) => `${node.tagName}:${node.textContent.replace(/\s+/g, ' ').trim()}`));
        assert.ok(headings.includes(`H1:${NAME}`), `the customer name is the page h1 (${headings.join(' | ')})`);
        for (const title of ['All available history', 'Current', 'Selected period']) {
            assert.ok(headings.some((item) => item.startsWith(`H2:${title}`)), `${title} is an h2`);
        }

        /* web-3: 'Log a call' is primary; 'Add follow-up' secondary. */
        assert.deepEqual(await actionNames(), ['Log a call', 'Add follow-up', 'Refresh profile']);
        const logCall = header().locator('.customer360-actions').getByRole('button', { name: 'Log a call', exact: true });
        assert.equal(await logCall.isEnabled(), true);
        assert.match(await logCall.getAttribute('class'), /app-button--primary/);
        assert.match(await header().locator('.customer360-actions').getByRole('button', { name: 'Add follow-up', exact: true }).getAttribute('class'), /app-button--secondary/);

        /* web-9: chips — 24px, toned by meaning, wrapping inside the viewport,
           kinds read to screen readers only, no uppercase. */
        const chipRow = header().locator('.customer360-id__chips');
        const chips = chipRow.locator('.customer360-chip');
        const chipTexts = await chips.evaluateAll((nodes) => nodes.map((node) => node.innerText.replace(/\s+/g, ' ').trim()));
        const expectedChips = ['Repeat buyer · 4 eligible bills', 'No purchase in 3–6 months', '2 Kitty accounts · 1 active', 'Birthday 20-Sep · in 6 days', 'Do not call', 'All customers'];
        for (const text of expectedChips) assert.ok(chipTexts.some((chip) => chip.includes(text)), `chip "${text}" in ${JSON.stringify(chipTexts)}`);
        const chipBoxes = await chips.evaluateAll((nodes) => nodes.map((node) => {
            const box = node.getBoundingClientRect();
            const kind = node.querySelector('.sr-only');
            return { text: node.textContent, h: box.height, right: box.right, left: box.left, transform: getComputedStyle(node).textTransform,
                kindWidth: kind ? kind.getBoundingClientRect().width : 0, bg: getComputedStyle(node).backgroundColor, color: getComputedStyle(node).color };
        }));
        const viewport = await page.evaluate(() => innerWidth);
        for (const box of chipBoxes) {
            assert.ok(box.h >= 23.5 && box.h <= 25, `chip "${box.text}" is 24px high (${box.h})`);
            assert.ok(box.left >= 0 && box.right <= viewport, `chip "${box.text}" is inside the viewport at ${width}`);
            assert.equal(box.transform, 'none');
            assert.ok(box.kindWidth <= 1, `the kind of "${box.text}" is screen-reader text only`);
        }
        assert.equal(await style(chipRow, 'flex-wrap'), 'wrap');
        const chipTone = (text) => chipBoxes.find((box) => box.text.includes(text));
        assert.equal(chipTone('No purchase in 3–6 months').bg, await computed('background-color', 'var(--color-warning-soft)'), 'inactivity risk is a warning');
        assert.equal(chipTone('Kitty accounts').bg, await computed('background-color', 'var(--color-provenance-soft)'), 'Kitty is ice');
        assert.equal(chipTone('Repeat buyer').bg, await computed('background-color', 'var(--color-surface-inset)'), 'repeat buyer is neutral');
        assert.equal(chipTone('Repeat buyer').color, await computed('color', 'var(--color-text-soft)'));
        assert.equal(chipTone('Birthday').bg, await computed('background-color', 'var(--color-surface-inset)'), 'the occasion is neutral, not gold');
        assert.equal(chipTone('Do not call').bg, await computed('background-color', 'var(--color-danger-soft)'), 'do not contact is danger');
        assert.equal(await chips.filter({ hasText: 'Birthday' }).locator('svg').count(), 1, 'the occasion carries its icon');
        assert.match(await chips.filter({ hasText: 'Repeat buyer' }).textContent(), /^Segment: Repeat buyer/, 'the kind stays for screen readers');

        /* web-10: provenance chips in the identity footer; record actions as separate links. */
        const footer = header().locator('.customer360-ownership');
        const synced = footer.locator('.customer360-chip--provenance', { hasText: 'Synced' });
        assert.match(await synced.innerText(), /Synced 14-Aug-2026 · 08:00 IST from JewelDB customer master/);
        assert.equal(await style(synced, 'background-color'), await computed('background-color', 'var(--color-provenance-soft)'));
        assert.match(await footer.locator('.customer360-chip--provenance', { hasText: 'Linked bills as of' }).innerText(), /Linked bills as of 14-Sep-2026 · 06:00 IST/);
        const actions = footer.getByRole('group', { name: 'Customer record actions', exact: true });
        assert.deepEqual(await actions.getByRole('link').evaluateAll((links) => links.map((link) => link.textContent.trim())), ['Correct date', 'Add follow-up', 'Open follow-ups']);
        if (phone) {
            for (const name of ['Correct date', 'Add follow-up', 'Open follow-ups']) {
                const h = await height(actions.getByRole('link', { name, exact: true }));
                assert.ok(h >= 43.5, `${name} is a 44px target on phones (${h})`);
            }
        }

        /* web-4 + web-10: the History strip. */
        const historyCard = region('All available history');
        const coverage = historyCard.locator('.sov-card__right .customer360-chip--provenance');
        assert.match(await coverage.innerText(), /^Since 01-Apr-2023 · older history may be missing$/);
        const historyText = (await historyCard.innerText()).replace(/\s+/g, ' ');
        assert.match(historyText, /Eligible bills 4 Returns are not bills/i);
        assert.match(historyText, /Net purchase ₹3,24,300 Gross ₹3,42,800 · returns −₹18,500/i);
        assert.match(historyText, /Average bill ₹81,075 Net ÷ eligible bills/i);
        assert.match(historyText, /Last bill ₹1,12,000 02-Jun-2026 · 104 days ago/i);
        const fs2xl = await computed('font-size', 'var(--fs-2xl)');
        const values = historyCard.locator('.kpi__value');
        for (let index = 0; index < 4; index += 1) {
            const value = values.nth(index);
            assert.equal(await style(value, 'font-size'), fs2xl, 'compact KPI value');
            const lineHeight = parseFloat(await style(value, 'line-height'));
            assert.ok(await height(value) <= lineHeight * 1.5, `KPI value ${index} stays on one line at ${width}`);
        }

        /* web-4 + web-10: the Current strip. */
        const current = region('Current');
        assert.equal((await current.locator('.sov-card__title').textContent()).trim(), 'Current', 'the title is plain');
        assert.match(await current.locator('.sov-card__right .customer360-chip--provenance').innerText(), /^As of 14-Sep-2026 · 11:30 IST$/);
        const kpi = (label) => current.locator('.kpi').filter({ has: page.locator('.kpi__label', { hasText: new RegExp(`^${label}$`, 'i') }) });
        assert.equal((await kpi('Outstanding receivable').locator('.kpi__value').innerText()).trim(), 'Unavailable');
        assert.equal(await style(kpi('Outstanding receivable').locator('.kpi__value'), 'color'), await computed('color', 'var(--color-text-muted)'));
        assert.match(await kpi('Kitty accounts').innerText(), /2\s+1 active · not sales · scheme callback 20-Sep-2026/i);
        assert.equal((await kpi('Next callback').locator('.kpi__value').innerText()).trim(), '16-Sep 11:30');
        assert.equal((await kpi('Next callback').locator('.kpi__sub').innerText()).trim(), 'IST · Synthetic Agent');
        assert.equal((await kpi('Overdue tasks').locator('.kpi__value').innerText()).trim(), '1');
        assert.equal(await style(kpi('Overdue tasks').locator('.kpi__value'), 'color'), await computed('color', 'var(--color-danger)'), 'overdue work in the danger colour');
        assert.equal((await kpi('Overdue tasks').locator('.kpi__sub').innerText()).trim(), REASON, 'the overdue task reason, not the next future task');
        assert.match(await kpi('Next callback').locator('.kpi__value').getAttribute('title'), /16-Sep-2026 · 11:30 IST · Synthetic future callback/);
        assert.doesNotMatch(await current.innerText(), /₹0\b|receivable ledger footnote/i, 'the receivable is never ₹0');

        /* web-3: the Next action card. */
        const nextAction = panel('overview').getByRole('region', { name: 'Next action', exact: true });
        await nextAction.getByText(REASON, { exact: true }).waitFor();
        const overdueChip = nextAction.locator('.customer360-status--danger');
        assert.equal((await overdueChip.innerText()).trim(), 'Overdue 2 days');
        const nextText = (await nextAction.innerText()).replace(/\s+/g, ' ');
        assert.match(nextText, /Due 12-Sep-2026 · 18:00 IST/);
        assert.match(nextText, /Assigned to Synthetic Agent/);
        assert.match(nextText, /Task 2291 · Kitty follow up/, 'the workflow reads in sentence case');
        assert.match(nextText, /Scheme callback 20-Sep-2026/);
        for (const name of ['Log a call', 'Reschedule']) assert.equal(await nextAction.getByRole('button', { name, exact: true }).count(), 1, name);
        assert.ok(await height(overdueChip) <= 25, 'the overdue chip is 24px');

        /* web-7 + web-8: the rail and the Kitty card use full rupees and DD-Mon-YYYY. */
        const activity = panel('overview').getByRole('region', { name: 'Recent activity', exact: true });
        await activity.locator('.customer360-activity__item').first().waitFor();
        const activityText = (await activity.innerText()).replace(/\s+/g, ' ');
        assert.match(activityText, /Purchase · ₹1,12,000/);
        assert.match(activityText, /Return · −₹18,500/);
        assert.match(activityText, /No answer/, 'status chip in sentence case');
        assert.match(activityText, /02-Jun-2026/);

        /* Bills: full rupees, category names with swatches, pills and as-of chip. */
        await tab('Bills').click();
        const bills = panel('bills');
        await bills.getByText(/0960/).first().waitFor();
        const billsText = (await bills.innerText()).replace(/\s+/g, ' ');
        assert.match(billsText, /₹1,42,800/);
        assert.match(billsText, /−₹18,500/);
        assert.match(billsText, /₹1,24,300/);
        assert.match(billsText, /11-Jan-2026/);
        assert.match(await bills.locator('.customer360-chip--provenance', { hasText: 'Linked bills as of' }).first().innerText(), /14-Sep-2026 · 06:00 IST/);
        const mix = bills.getByRole('region', { name: 'Category Mix', exact: true });
        await mix.locator('.sov-card__toggle').click();
        await mix.getByText('Gold plain', { exact: true }).first().waitFor();
        const mixText = (await mix.innerText()).replace(/\s+/g, ' ');
        assert.match(mixText, /Gold plain/);
        assert.match(mixText, /PJWS Antique \/ PJWS/);
        assert.match(mixText, /₹3,20,000/);
        assert.doesNotMatch(mixText, /gold-plain|\bpjws\b/, 'no raw category slug');
        const swatch = (tone) => mix.locator(`.customer360-category--${tone} .customer360-category__swatch`).first();
        assert.equal(await style(swatch('gold'), 'background-color'), await computed('background-color', 'var(--color-category-gold)'));
        assert.equal(await style(swatch('pjws'), 'background-color'), await computed('background-color', 'var(--color-category-pjws)'));

        /* Kitty: sentence-case source state; table pills are 24px inline chips. */
        await tab('Kitty').click();
        const kitty = panel('kitty');
        await kitty.getByText(/KT-G4-1187/).first().waitFor();
        assert.match(await kitty.innerText(), phone ? /Running/ : /Running · Gold/);
        assert.match(await kitty.innerText(), /₹66,000/);
        if (!phone) {
            const pill = kitty.locator('td .customer360-status').first();
            const box = await pill.boundingBox();
            const cellBox = await pill.evaluate((node) => node.closest('td').getBoundingClientRect().width);
            assert.ok(box.height <= 25, `a table pill is 24px high (${box.height})`);
            assert.ok(box.width < cellBox - 1, 'a table pill does not stretch to its cell');
            assert.equal(await style(pill, 'text-transform'), 'none');
        }

        /* Calls & follow-ups: sentence-case task state, workflow and outcome. */
        await tab('Calls & follow-ups').click();
        const calls = panel('calls');
        await calls.getByText(/No answer/).first().waitFor();
        const callsText = (await calls.innerText()).replace(/\s+/g, ' ');
        assert.match(callsText, /Assigned/);
        if (!phone) {
            assert.match(callsText, /Kitty follow up/);
            assert.match(callsText, /Outbound/);
        }
        assert.doesNotMatch(callsText, /\bno answer\b|\boutbound\b|kitty_follow_up/, 'no raw lowercase source value');
        if (phone) {
            /* web-12: a reference link inside a mobile card is 44px tall. */
            const cardLink = calls.locator('.mobile-data-card .customer360-link').first();
            assert.ok(await height(cardLink) >= 43.5, `a mobile card link is 44px (${await height(cardLink)})`);
        }

        /* Timeline: the task reference link in a mobile card, and no "Sept". */
        await tab('Timeline').click();
        const timeline = panel('timeline');
        await timeline.getByText('Synthetic call attempt · No answer').first().waitFor();
        if (phone) {
            const ref = timeline.locator('.mobile-data-card .customer360-link', { hasText: 'Task 2291' }).first();
            assert.ok(await height(ref) >= 43.5, `the timeline task link is 44px (${await height(ref)})`);
        }

        /* D-Calling-workspace-mobile-9: a link inside a call panel is 44px on
           phones (the same .customer360-detail rule the follow-up panel uses). */
        const probeHeight = await page.evaluate(() => {
            const panelNode = document.createElement('div');
            panelNode.className = 'customer360-detail customer360-task customer360-task--panel';
            const link = document.createElement('a');
            link.className = 'customer360-link';
            link.href = '#probe';
            link.textContent = 'Open Customer 360';
            panelNode.append(link);
            document.querySelector('main').append(panelNode);
            const h = link.getBoundingClientRect().height;
            panelNode.remove();
            return h;
        });
        if (phone) assert.ok(probeHeight >= 43.5, `Open Customer 360 in a call panel is 44px on phones (${probeHeight})`);

        assert.doesNotMatch(await page.locator('main').innerText(), /Sept\b/, 'no four-letter month');
        await noOverflow(`Customer 360 at ${width}`);
        await tab('Overview').click();
        if ([390, 1440].includes(width)) await page.screenshot({ path: path.join(output, `design-r2-g4-customer360-${width}.png`), fullPage: true });
        report.checks.push({ width, headings: 'pass', actions: 'pass', chips: 'pass', provenance: 'pass', history: 'pass', current: 'pass', nextAction: 'pass',
            money: 'pass', categories: 'pass', pills: 'pass', sentenceCase: 'pass', touchTargets: phone ? 'pass' : 'n/a', overflow: 'pass' });
    }

    /* web-3: no open task — 'Log a call' is not rendered, 'Add follow-up' is
       primary, and the Next action card offers Add follow-up. */
    for (const width of [390, 1440]) {
        state.tasks = 'none';
        await load(width);
        assert.deepEqual(await actionNames(), ['Add follow-up', 'Refresh profile']);
        assert.match(await header().locator('.customer360-actions').getByRole('button', { name: 'Add follow-up', exact: true }).getAttribute('class'), /app-button--primary/);
        const nextAction = panel('overview').getByRole('region', { name: 'Next action', exact: true });
        await nextAction.getByText('No open follow-up', { exact: true }).waitFor();
        assert.match(await nextAction.innerText(), /Scheme callback 20-Sep-2026/);
        assert.equal(await nextAction.getByRole('button', { name: 'Add follow-up', exact: true }).count(), 1);
        assert.equal(await nextAction.locator('.customer360-status--danger').count(), 0, 'no overdue chip without a task');
        const overdue = region('Current').locator('.kpi').filter({ has: page.locator('.kpi__label', { hasText: /^Overdue tasks$/i }) }).locator('.kpi__value');
        assert.equal((await overdue.innerText()).trim(), '0');
        assert.notEqual(await style(overdue, 'color'), await computed('color', 'var(--color-danger)'), 'no danger colour at zero');
        if (width === 390) {
            const refresh = await header().locator('.customer360-actions').getByRole('button', { name: 'Refresh profile', exact: true }).boundingBox();
            assert.ok(refresh.width <= 46, `Refresh stays a 44px square beside Add follow-up (${refresh.width})`);
        }
        await noOverflow(`No open task at ${width}`);
        report.checks.push({ width, noOpenTask: 'pass' });
    }

    /* web-3: follow-ups failed — 'Log a call' is disabled and says why; the
       Next action card says "Could not load" and offers Try again. */
    state.tasks = 'failed';
    await load(1440);
    const failedCall = header().locator('.customer360-actions').getByRole('button', { name: 'Log a call', exact: true });
    assert.equal(await failedCall.isDisabled(), true);
    const reasonId = await failedCall.getAttribute('aria-describedby');
    assert.ok(reasonId, 'the disabled button is described by its reason');
    assert.match(await page.locator(`[id="${reasonId}"]`).innerText(), /Follow-ups could not load/);
    const failedCard = panel('overview').getByRole('region', { name: 'Next action', exact: true });
    await failedCard.getByText('Could not load', { exact: true }).waitFor();
    assert.equal(await failedCard.getByRole('button', { name: 'Try again', exact: true }).count(), 1);
    report.checks.push({ followUpsFailed: 'pass' });
    state.tasks = 'open';

    report.confirmCalls = await page.evaluate(() => window.__confirmCalls || 0);
    report.liveEvents = { ...liveEventsStats };
    assert.deepEqual(report.unexpectedWrites, [], 'The page only reads; the realtime ticket is the one allowed POST');
    assert.equal(report.confirmCalls, 0, 'window.confirm is never used');
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.blockedExternal, []);
} catch (error) {
    report.failure = error.message;
    if (page) await page.screenshot({ path: path.join(output, 'design-r2-g4-customer360-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'design-r2-g4-customer360-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, unexpectedWrites: report.unexpectedWrites, liveEvents: report.liveEvents, pageErrors: report.pageErrors }, null, 2));
