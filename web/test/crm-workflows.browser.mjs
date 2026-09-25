import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { DIALOG_CHECKS, sweepPhoneAll } from './helpers/phone-sweep-all.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
/* Evidence goes to the canonical evidence folder unless a run points it elsewhere. */
const output = evidenceDir();
clearStaleFailure(output, 'crm-workflows-failure.png');
/* Refuse to launch unless Vite runs with SUNAAR_QA_FIXTURE=1 (dead proxy). */
await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const report = { fixtureOnly: true, checks: [], pageErrors: [], blockedExternal: [], writes: [], unexpectedWrites: [], listQueries: [], workQueries: [], phoneLayout: [] };
const customerName = 'Synthetic Customer With A Deliberately Long Display Name';
const user = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'QA Fixture', branch_ids: [] };
let sessionUser = user;
const customer = { unique_customer_id: '999/00001', customer_id: '00001', customer_code: '00001', customer_name: customerName,
    name: customerName, branch_id: 999, branch_code: 'QA', mobile: '0000000000', email: 'fixture@example.invalid' };
const seed = () => ({ ...customer, id: '1', customer_id: '55', reason: 'Synthetic purchase enquiry and appointment follow-up',
    due_at: '2099-01-01T04:30:00Z', task_state: 'assigned', assigned_employee_id: 8, assignee_name: 'Synthetic Agent', version: 1,
    workflow: 'manual_follow_up', source_type: 'manual', source_ref: null, attempt_count: 2, last_outcome: 'busy',
    last_attempt_at: '2098-12-31T06:00:00Z', other_active_tasks: 2, claim_active: false, claimed_by_name: null, claimed_at: null, overdue: false });
const empty = { rows: [], total: 0, pages: 0, page: 1, perPage: 15, resources: [], data: [], pagination: { total: 0, pages: 0, page: 1, perPage: 15 } };
const envelope = (rows) => ({ rows, total: rows.length, pages: rows.length ? 1 : 0, page: 1, perPage: 15 });
const DISPOSITIONS = [
    { value: 'satisfied', label: 'Satisfied' }, { value: 'interested_in_more', label: 'Interested in more' },
    { value: 'callback_requested', label: 'Callback requested' }, { value: 'visiting_showroom', label: 'Visiting showroom' },
    { value: 'kitty_payment_promised', label: 'Kitty payment promised' }, { value: 'issue_reported', label: 'Issue reported' },
    { value: 'not_interested', label: 'Not interested' }, { value: 'do_not_contact', label: 'Do not contact' },
];
/* partialContext: the scheme calling remarks part failed on the server. */
let partialContext = false;
/* U275 (OQ-14): billMode 'restricted' (the default), 'eligible' (eligible sale
   bills, stale figures) or 'failed' (the eligible part failed on the server). */
let billMode = 'restricted';
const billContext = () => (billMode === 'restricted' ? null : {
    purchase_status: billMode === 'eligible' ? 'ok' : 'failed', purchase_basis: 'observed_qualifying_mis_definition', purchase_as_of: '2098-12-31',
    eligible_bills: billMode === 'eligible' ? 2 : null, eligible_net: billMode === 'eligible' ? '110000.00' : null,
    last_bill_date: billMode === 'eligible' ? '2098-12-12' : null,
    last_bill: billMode === 'eligible' ? { unique_bill_id: '2098/999/000077', invoice_no: '000077', purchase_date: '2098-12-12', net: '60000.00' } : null,
    /* Linked records include an advance document, so they exceed the eligible bills. */
    linked_status: 'ok', linked_bills: 3, linked_net: '160000.00',
    bills_as_of: '2098-12-30T02:30:00Z', stale: billMode === 'eligible', stale_reason: billMode === 'eligible' ? 'refresh_failed' : null,
    access_scope: 'full_business', history_basis: 'all_available_linked_records',
});
const context = () => ({
    other_active_tasks: [{ id: '4', workflow: 'manual_follow_up', task_state: 'assigned', due_at: '2099-01-03T04:30:00Z', assignee_name: 'Second Agent' }],
    recent_customer_calls: [{ id: '9', task_id: '4', business_outcome: 'busy', disposition: null, remark: 'Synthetic earlier follow-up remark', actor_name: 'Second Agent', attempt_at: '2098-12-30T06:00:00Z' }],
    recent_scheme_calls: partialContext ? null : [{ event_id: '3', account_number: 'A1', call_status: 'payment_promised', remark: 'Synthetic scheme calling remark', actor_name: 'Scheme Agent', created_at: '2098-12-29T06:00:00Z' }],
    kitty_accounts: [{ source_record_key: '999/00001/G1/A1', scheme_account_no: 'A1', scheme_group_id: 'G1', pending_installments: 2, maturity_date: '2099-06-30' }],
    bill_context: billContext(), bill_context_reason: { restricted: 'restricted', eligible: null, failed: 'unavailable' }[billMode],
    recent_bills: billMode === 'restricted' ? null : [], recent_bills_reason: billMode === 'restricted' ? 'restricted' : null,
    occasions: [{ type: 'birthday', date: '2099-01-05' }],
    source: { type: 'manual', ref: null }, unavailable: partialContext ? ['recent_scheme_calls'] : [],
});
const workRows = () => [
    { source: 'task', source_id: '1', unique_customer_id: customer.unique_customer_id, customer_name: customerName, customer_code: '00001', branch_id: 999, branch_code: 'QA',
        due_date: '2099-01-01', due_at: '2099-01-01T04:30:00Z', state: 'assigned', detail: 'Synthetic purchase enquiry', kind: 'manual_follow_up', owner_name: 'Synthetic Agent',
        deep_link: { path: '/crm/follow-ups', state: { taskId: '1', customerId: customer.unique_customer_id } } },
    { source: 'scheme_callback', source_id: '5', unique_customer_id: customer.unique_customer_id, customer_name: customerName, customer_code: '00001', branch_id: 999, branch_code: 'QA',
        due_date: '2099-01-01', due_at: null, state: 'payment_promised', detail: 'A/C A1 · Will pay Friday', kind: 'scheme_calling', owner_name: 'Scheme Agent',
        deep_link: { path: '/crm/scheme-calling', state: { customerFocus: { customerId: '00001', branchId: 999 } } } },
    { source: 'occasion', source_id: '999/00001', unique_customer_id: customer.unique_customer_id, customer_name: customerName, customer_code: '00001', branch_id: 999, branch_code: 'QA',
        due_date: '2099-01-01', due_at: null, state: 'pending', detail: 'Birthday', kind: 'celebration', owner_name: 'Synthetic Agent',
        deep_link: { path: '/crm/celebrations', state: null } },
];
let task = seed();
let history = [];
/* U270: the admin's call answer list (GET/PUT /crm/follow-ups/dispositions). */
const dispositionSeed = () => ({ version: 1, extensions: [{ value: 'wants_home_visit', label: 'Wants a home visit', active: true, workflows: null }],
    updated_at: '2098-12-31T06:00:00Z', updated_by_name: 'QA Fixture', source: 'configured' });
let dispositionConfig = dispositionSeed();
let dispositionMode = 'success';
const dispositionWrites = [];
const dispositionPayload = () => ({ ...dispositionConfig, dispositions: [
    ...DISPOSITIONS.map((item) => ({ ...item, active: true, standard: true })),
    ...dispositionConfig.extensions.map((item) => ({ ...item, standard: false })),
] });
/* The writes this fixture answers; anything else is recorded and fails the run. */
const ALLOWED_WRITES = [
    ['POST', /^\/events\/ticket$/], ['POST', /^\/crm\/follow-ups$/], ['PATCH', /^\/crm\/follow-ups\/1$/], ['POST', /^\/crm\/follow-ups\/1\/calls$/],
    ['PUT', /^\/crm\/follow-ups\/dispositions$/],
];
let mode = 'success';
let failCreate = false;
let overlapCreate = false;
let staleUpdate = false;
let claimCall = false;
let waiting;
let release;

const waitUntil = async (predicate, message, timeout = 10000) => {
    const started = Date.now();
    while (!predicate()) {
        if (Date.now() - started > timeout) throw new Error(`Timed out: ${message}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
};

try {
    const context0 = await browser.newContext();
    const initSession = async (browserContext, value) => browserContext.addInitScript((sessionValue) => {
        localStorage.setItem('sunaar.token', 'isolated-crm-browser-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(sessionValue));
        /* window.confirm is forbidden in this app; count any use. */
        window.__confirmCalls = 0;
        window.confirm = () => { window.__confirmCalls += 1; return false; };
    }, value);
    await initSession(context0, user);
    const handleRoute = async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/api')) {
            if (url.origin === new URL(base).origin) return route.continue();
            report.blockedExternal.push(url.origin); return route.abort();
        }
        const endpoint = url.pathname.slice(4);
        const method = request.method();
        if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && !ALLOWED_WRITES.some(([verb, pattern]) => verb === method && pattern.test(endpoint))) {
            report.unexpectedWrites.push(`${method} ${endpoint}`);
            return route.fulfill({ status: 500, json: { message: 'Unexpected write in the CRM workflow fixture.' } });
        }
        if (endpoint === '/crm/follow-ups/dispositions') {
            if (method === 'GET') return route.fulfill({ status: 200, json: dispositionPayload() });
            const body = request.postDataJSON();
            dispositionWrites.push(body);
            if (dispositionMode === 'fail') return route.fulfill({ status: 503, json: { message: 'Synthetic disposition save failure. Entries remain available.' } });
            if (dispositionMode === 'stale') {
                /* Another admin saved first. */
                dispositionConfig = { ...dispositionConfig, version: dispositionConfig.version + 1, updated_by_name: 'Second Admin',
                    extensions: [...dispositionConfig.extensions, { value: 'prefers_whatsapp', label: 'Prefers WhatsApp', active: true, workflows: null }] };
                return route.fulfill({ status: 409, json: { message: 'Another admin changed the disposition list. Reload it before saving again.', code: 'stale_version' } });
            }
            assert.equal(body.expectedVersion, dispositionConfig.version, 'the save names the version it edited');
            dispositionConfig = { ...dispositionConfig, version: dispositionConfig.version + 1, extensions: body.extensions, updated_by_name: 'QA Fixture',
                updated_at: new Date().toISOString() };
            return route.fulfill({ status: 200, json: { ...dispositionPayload(), replayed: false } });
        }
        let data = empty;
        if (endpoint === '/auth/me') data = { user: sessionUser };
        if (endpoint === '/crm/customers/filter-options') data = { showrooms: [{ branch_id: 999, code: 'QA', name: 'Synthetic showroom' }] };
        if (endpoint.startsWith('/crm/customer/')) data = { identity: customer, lifetime: { total_bills: 1, lifetime_gross: 150, lifetime_return: 25, lifetime_net: 125 }, category_mix: [] };
        if (endpoint === '/crm/follow-ups/customers') data = envelope([customer]);
        if (endpoint === '/crm/follow-ups/assignees') data = { customer, rows: [{ id: 8, full_name: 'Synthetic Agent', emp_code: '0008' }] };
        if (endpoint === '/crm/follow-ups/filter-options') {
            data = { showrooms: [{ branch_id: 999, code: 'QA', name: 'Synthetic showroom' }, { branch_id: 998, code: 'QB', name: 'Second showroom' }],
                assignees: [{ id: 8, full_name: 'Synthetic Agent', emp_code: '0008' }], assignee_filter: sessionUser.role !== 'user', bill_references: sessionUser.role === 'super_admin',
                workflows: ['manual_follow_up', 'thank_you_purchase'], outcomes: ['interested', 'follow_up', 'no_answer', 'busy', 'wrong_number', 'not_interested', 'issue_reported', 'resolved'],
                dispositions: DISPOSITIONS, claim_lease_minutes: 30 };
        }
        if (endpoint === '/crm/follow-ups/source-options') {
            data = { customer: { unique_customer_id: customer.unique_customer_id, name: customerName },
                kitty_accounts: [{ source_record_key: '999/00001/G1/A1', scheme_account_no: 'A1', scheme_group_id: 'G1' }],
                bills: null, bills_reason: 'restricted', occasions: [{ type: 'birthday', date: '2099-01-05' }], unavailable: [] };
        }
        if (endpoint === '/crm/follow-ups' && method === 'POST') {
            const body = request.postDataJSON(); report.writes.push({ endpoint, method, body });
            if (failCreate) { failCreate = false; return route.fulfill({ status: 503, json: { message: 'Synthetic create failure. Entries remain available.' } }); }
            if (overlapCreate && body.confirmOverlap !== true) {
                return route.fulfill({ status: 409, json: { message: 'This customer already has an open follow-up. Review it, or confirm to create another.', code: 'overlapping_tasks',
                    overlapping: [{ id: '1', workflow: 'manual_follow_up', task_state: 'assigned', due_at: '2099-01-01T04:30:00Z', assignee_name: 'Synthetic Agent' }] } });
            }
            overlapCreate = false;
            return route.fulfill({ status: 201, json: { task: { id: '2', version: 1 }, callId: null } });
        }
        if (endpoint === '/crm/follow-ups/1' && method === 'PATCH') {
            const body = request.postDataJSON(); report.writes.push({ endpoint, method, body });
            if (staleUpdate) { staleUpdate = false; task.version++; return route.fulfill({ status: 409, json: { message: 'This follow-up changed. Refresh it before saving again.', code: 'stale_version' } }); }
            assert.equal(body.version, task.version, 'Browser must send the acknowledged task version');
            task.version++;
            history.unshift({ id: String(history.length + 1), event_type: `task_${body.action}`, reason: body.reason, actor_name: 'QA Fixture', created_at: new Date().toISOString(), after_state: { task_state: task.task_state } });
            return route.fulfill({ status: 200, json: { task, callId: null } });
        }
        if (endpoint === '/crm/follow-ups/1/calls') {
            const body = request.postDataJSON(); report.writes.push({ endpoint, method, body });
            if (claimCall && body.takeOver !== true) {
                const claimedAt = new Date(Date.now() - 4 * 60_000).toISOString();
                return route.fulfill({ status: 409, json: { message: 'Priya S is working on this follow-up.', code: 'task_claimed', claimed_by_name: 'Priya S',
                    claimed_at: claimedAt, claim_expires_at: new Date(Date.parse(claimedAt) + 30 * 60_000).toISOString(), lease_minutes: 30 } });
            }
            claimCall = false;
            assert.equal(body.version, task.version);
            task = { ...task, task_state: body.nextState, version: task.version + 1 };
            history.unshift({ id: String(history.length + 1), event_type: 'manual_call_logged', business_outcome: body.outcome, disposition: body.disposition, direction: body.direction,
                attempt_at: new Date().toISOString(), remark: body.remark, actor_name: 'QA Fixture', created_at: new Date().toISOString(), after_state: { task_state: body.nextState } });
            return route.fulfill({ status: 201, json: { task, callId: '1' } });
        }
        if (endpoint === '/crm/follow-ups/1') data = { task, history, total: history.length, page: 1, perPage: 15, pages: history.length ? 1 : 0, context: context(), dispositions: DISPOSITIONS, claim_lease_minutes: 30 };
        if (endpoint === '/crm/follow-ups' && method === 'GET') {
            report.listQueries.push(Object.fromEntries(url.searchParams));
            if (mode === 'slow') await waiting;
            if (mode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic report failure' } });
            data = mode === 'empty' || (url.searchParams.get('state') === 'active' && task.task_state === 'completed') ? empty : envelope([task]);
        }
        if (endpoint === '/crm/work-queue') {
            const view = url.searchParams.get('view') || 'today';
            report.workQueries.push(view);
            const rows = view === 'overdue' ? [workRows()[1]] : workRows();
            data = { view, business_date: '2099-01-01', rows, total: rows.length, page: 1, perPage: 15, pages: 1, counts: { today: 3, overdue: 1 },
                summary: { tasks: view === 'today' ? 1 : 0, scheme_callbacks: 1, occasions: view === 'today' ? 1 : 0 }, timezone: 'Asia/Kolkata' };
        }
        if (endpoint === '/crm/customer-mis/bills') data = envelope([{ unique_bill_id: '2026/999/000001', invoice_no: '000001', purchase_date: '2026-09-01', gross_amount: '150.00', return_amount: '25.00', net_amount: '125.00' }]);
        if (endpoint === '/crm/customer-mis') {
            if (mode === 'slow') await waiting;
            if (mode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic report failure' } });
            const rows = mode === 'empty' ? [] : [{ ...customer, first_observed_purchase: '2023-05-01', last_observed_purchase: '2026-09-01', cohort: 'existing', recency: 'within_3', period_bill_count: 1, period_net: '125.00' }];
            data = { ...envelope(rows), summary: { eligible_bills: rows.length, purchasing_customers: rows.length, repeat_customers: 0, net_amount: rows.length ? '125.00' : null,
                gross_amount: rows.length ? '150.00' : null, return_amount: rows.length ? '25.00' : null, existing_net: rows.length ? '125.00' : null,
                unknown_linked_net: null, unlinked_net: null, unlinked_bills: 0, ambiguous_bills: 0, average_bill_value: rows.length ? '125.00' : null, verified_new_customers: null },
                showrooms: [{ branch_id: 999, code: 'QA', name: 'Synthetic showroom', coverage_state: 'observed_source', coverage: true, bill_count: 1, net_amount: '125.00', excluded_bills: 0 },
                    { branch_id: 998, code: 'REGISTERED', coverage_state: 'registered_not_trading', coverage: false, bill_count: null, net_amount: null, excluded_bills: null }],
                thresholds: ['2026-06-13', '2026-03-13', '2025-09-13'], coverage: { unlinked_in_scope: !url.searchParams.get('q') } };
        }
        return route.fulfill({ status: 200, json: data });
    };
    await context0.route('**/*', handleRoute);
    const page = await context0.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));
    const choose = async (label, option, scope = page) => {
        await scope.getByRole('combobox', { name: label, exact: true }).click();
        await page.getByRole('option', { name: option, exact: true }).click();
    };
    /* The call panel's option chips are radio groups. */
    const pick = async (group, option, scope = page) => scope.getByRole('radiogroup', { name: group, exact: true }).getByRole('radio', { name: option, exact: true }).click();
    const main = () => page.locator('#main-content');
    /* Customer Follow-ups is a queue beside a call panel (DESIGN-R1-G3): the
       task is chosen from the "Follow-up queue" listbox and opens in the Call
       panel, or below 768px in a drawer titled with the customer's name. */
    const phoneWidth = (target = page) => target.viewportSize().width < 768;
    const queueOption = (target = page) => target.locator('#main-content').getByRole('listbox', { name: 'Follow-up queue', exact: true })
        .getByRole('option').filter({ hasText: customerName }).first();
    const taskScope = (target = page) => (phoneWidth(target) ? target.getByRole('dialog', { name: customerName, exact: true })
        : target.locator('#main-content').getByRole('region', { name: 'Call panel', exact: true }));
    const expand = async (target = page) => {
        await queueOption(target).click();
        await taskScope(target).getByText(/^ID \S+ · /).first().waitFor();
    };
    /* Close the chosen task (an unedited one: no discard guard). */
    const closeTask = async (target = page) => {
        const scope = taskScope(target);
        if (phoneWidth(target)) {
            await scope.getByRole('button', { name: 'Close', exact: true }).click();
            await scope.waitFor({ state: 'detached' });
        } else await scope.getByRole('button', { name: 'Close task', exact: true }).click();
    };
    /* More filters opens the queue's filter bar at 768px and wider. */
    const openMoreFilters = async () => {
        const more = main().getByRole('button', { name: 'More filters', exact: true });
        if (await more.count() && await more.getAttribute('aria-expanded') === 'false') await more.click();
    };
    const kpiValue = (label) => main().locator('.ax-stat').filter({ has: page.locator('.ax-stat-eyebrow', { hasText: new RegExp(`^${label}$`, 'i') }) }).locator('.ax-stat-value').innerText();
    /* Dates are the anvatrix DateField: a read-only input with a month
       picker; step to the month and pick the day. The dates used are in the
       next two months so the picker is a click or two away (2099 would be
       ~870 month steps); any future date serves these checks. */
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const pickDate = async (input, ymd) => {
        const [year, month, day] = ymd.split('-').map(Number);
        await input.click();
        const pop = page.locator('.ax-dp-head').last().locator('..');
        for (let step = 0; step < 60; step++) {
            const [shownMonth, shownYear] = (await pop.locator('.ax-dp-switch').innerText()).trim().split(/\s+/);
            const delta = (year - Number(shownYear)) * 12 + (month - 1 - MONTHS.indexOf(shownMonth));
            if (delta === 0) break;
            await pop.getByRole('button', { name: delta < 0 ? 'Previous month' : 'Next month', exact: true }).click();
        }
        await pop.locator('.ax-dp-day:not([data-outside])').getByText(String(day), { exact: true }).click();
    };
    const ymdAhead = (monthsAhead, day) => {
        const date = new Date();
        date.setDate(1);
        date.setMonth(date.getMonth() + monthsAhead);
        return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    };
    const DUE_DATE = ymdAhead(1, 15);
    const DUE_FROM = ymdAhead(1, 1);
    const DUE_TO = ymdAhead(1, 28);
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        task = seed(); history = []; mode = 'success';
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/crm/follow-ups`);
        await expand();
        await page.getByRole('radiogroup', { name: 'Call result', exact: true }).waitFor();
        /* Design copy and structure: three numbered steps, the manual-evidence facts and the save note. */
        for (const step of ['1 · Call attempt', '2 · What the customer said', '3 · What happens next']) await taskScope().getByRole('group', { name: step, exact: true }).waitFor();
        const panelText = await taskScope().innerText();
        assert.match(panelText, /Logged by hand · no calling system connected/);
        assert.match(panelText, /Not recorded for hand-logged calls/);
        /* Nothing is chosen in step 1, so the save note asks for the call result
           first (the "saves the call, the answer and the task change together"
           wording appears only once a result is picked — asserted below). */
        assert.match(panelText, /Choose the call result in step 1 to save the call log\./);
        assert.match(panelText, /Choose whether the call got through\. Nothing is chosen for you\./);
        await taskScope().getByRole('button', { name: 'Save call log', exact: true }).waitFor();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Follow-ups overflow ${width}`);
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `customer-follow-ups-${width}.png`), fullPage: true });
        /* On phones the call drawer covers the page; close it first. */
        if (phoneWidth()) await closeTask();
        await page.getByRole('button', { name: 'Add follow-up', exact: true }).click();
        const drawer = page.getByRole('dialog', { name: 'Add Customer Follow-up', exact: true });
        await drawer.waitFor();
        await choose('Customer', `${customerName} · 00001 · QA`, drawer);
        await drawer.getByLabel('Reason for follow-up', { exact: false }).fill(`Synthetic create draft at ${width}`);
        await pickDate(drawer.getByRole('textbox', { name: 'Due date · IST', exact: true }), DUE_DATE);
        await drawer.getByLabel('Due time · IST', { exact: true }).fill('1030');
        assert.equal(await drawer.getByLabel('Due time · IST', { exact: true }).inputValue(), '10:30');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Follow-up drawer overflow ${width}`);
        failCreate = true;
        await drawer.getByRole('button', { name: 'Create follow-up', exact: true }).click();
        await drawer.getByText('Synthetic create failure. Entries remain available.', { exact: true }).waitFor();
        assert.equal(await drawer.getByLabel('Reason for follow-up', { exact: false }).inputValue(), `Synthetic create draft at ${width}`);
        await drawer.getByRole('button', { name: 'Create follow-up', exact: true }).click();
        await drawer.waitFor({ state: 'hidden' });
        const creates = report.writes.filter((write) => write.method === 'POST' && write.endpoint === '/crm/follow-ups').slice(-2);
        assert.equal(creates[0].body.requestKey, creates[1].body.requestKey, 'Retry keeps request UUID');
        assert.match(creates[1].body.dueAt, /\+05:30$/);
        assert.equal(creates[1].body.sourceType, 'manual');
        await page.goto(`${base}/crm/customer-mis`);
        /* The MIS card shows the customer link in its head and again in its facts. */
        await page.getByRole('link', { name: customerName, exact: true }).first().waitFor();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `MIS overflow ${width}`);
        /* Opening the customer's card shows their eligible period bills. */
        const misCard = main().locator('.ax-list-card').filter({ has: page.locator(':scope > .ax-list-head').getByRole('link', { name: customerName, exact: true }) }).first();
        await misCard.locator(':scope > .ax-list-head .ax-list-caret').click();
        assert.equal(await misCard.locator(':scope > .ax-list-head').getAttribute('aria-expanded'), 'true');
        await misCard.locator(':text-is("000001"):visible').first().waitFor();
        assert.match(await main().innerText(), /does not confirm a new customer/);
        assert.match(await main().innerText(), /registered not trading/);
        /* Below 600px the report filters open from the Filters button (anvatrix Tools). */
        if (width < 600) {
            await page.getByRole('button', { name: /^Filters/ }).click();
            const filters = page.getByRole('dialog', { name: 'Filters', exact: true });
            await filters.getByRole('button', { name: 'Showrooms', exact: true }).click();
            await page.keyboard.press('Escape');
            assert.equal(await filters.isVisible(), true);
            await filters.getByRole('button', { name: 'Done', exact: true }).click();
            await filters.waitFor({ state: 'hidden' });
            await page.getByRole('button', { name: 'Apply report', exact: true }).click();
        }
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `customer-mis-${width}.png`), fullPage: true });
        report.checks.push({ width, followUps: 'pass', createFailureRetry: 'pass', stableRequestKey: 'pass', manualEvidenceHonesty: 'pass', mis: 'pass', billDrilldown: 'pass' });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    task = seed(); history = []; mode = 'success';
    await page.goto(`${base}/crm/follow-ups`); await expand();
    await choose('More actions', 'Add note');
    await page.getByLabel('Reason / note', { exact: false }).fill('Synthetic draft must survive app navigation');
    /* Leave for the customer's profile (queue rows carry no link; the panel's Open Customer 360 does). */
    await taskScope().getByRole('link', { name: 'Open Customer 360', exact: true }).click();
    await page.getByRole('button', { name: 'Add follow-up', exact: true }).click();
    await page.getByRole('dialog', { name: 'Add Customer Follow-up', exact: true }).getByRole('button', { name: 'Cancel', exact: true }).click();
    await expand();
    assert.equal(await page.getByLabel('Reason / note', { exact: false }).inputValue(), 'Synthetic draft must survive app navigation');
    staleUpdate = true;
    await page.getByRole('button', { name: 'Add note', exact: true }).click();
    await page.getByRole('button', { name: 'Review latest task', exact: true }).waitFor();
    assert.equal(await page.getByLabel('Reason / note', { exact: false }).inputValue(), 'Synthetic draft must survive app navigation');
    await page.getByRole('button', { name: 'Review latest task', exact: true }).click();
    await page.getByRole('button', { name: 'Add note', exact: true }).click();
    await page.getByText('Follow-up updated', { exact: true }).waitFor();
    assert.equal(await page.getByLabel('Reason / note', { exact: false }).inputValue(), '');
    /* 'Log a call' is not an option in More actions: the call log is the panel's
       default form, and another action returns to it with this text button. */
    await main().getByRole('button', { name: 'Back to the call log', exact: true }).click();
    await pick('Call result', 'No answer');
    /* With a result chosen the save note changes to the three-in-one wording. */
    await main().getByText("Saves the call, the customer's answer and the task change together.", { exact: true }).waitFor();
    await main().getByText('The call did not reach the customer, so there is no answer to record.', { exact: true }).waitFor();
    await pick('Next step', 'Complete task');
    await page.getByRole('button', { name: 'Save call log', exact: true }).click();
    await page.locator(':text-is("No follow-ups in this queue"):visible').waitFor();
    const call = report.writes.findLast((write) => write.endpoint.endsWith('/calls')).body;
    assert.equal(call.outcome, 'no_answer'); assert.equal(call.nextState, 'completed');
    assert.equal(Object.hasOwn(call, 'technicalState'), false); assert.equal(Object.hasOwn(call, 'durationSeconds'), false);
    assert.equal(Object.hasOwn(call, 'disposition'), false, 'an unreached call sends no disposition');
    report.checks.push({ draftNavigation: 'pass', staleVersionRecovery: 'pass', clearDraftAfterSave: 'pass', separateOutcomeAndTaskState: 'pass', completeLeavesActiveQueue: 'pass' });

    /* ─── W5-01: queue columns, filters apply and reset ───────────────── */
    task = seed(); history = []; mode = 'success';
    await page.goto(`${base}/crm/follow-ups`);
    await main().getByText('2 other open', { exact: true }).waitFor();
    const queueText = await queueOption().innerText();
    assert.match(queueText, /Manual follow up/);
    assert.match(queueText, /last busy · /i, 'the queue row names the last outcome');
    /* The queue filters are anvatrix Tools controls. At 1440 the queue column
       is narrower than the Tools container breakpoint (600px), so they sit
       behind the toolbar's own Filters button, which opens the Filters sheet. */
    const desktopFilters = page.getByRole('group', { name: 'Follow-up queue filters', exact: true });
    let filterScope = desktopFilters;
    if (!await desktopFilters.getByRole('combobox', { name: 'Task state', exact: true }).isVisible()) {
        await desktopFilters.getByRole('button', { name: /^Filters/ }).click();
        filterScope = page.getByRole('dialog', { name: 'Filters', exact: true });
    }
    await choose('Task state', 'Due today', filterScope);
    const showroomPicker = filterScope.getByRole('button', { name: 'Showrooms', exact: true });
    await showroomPicker.click();
    await page.getByRole('option', { name: 'QA · Synthetic showroom', exact: true }).click();
    await showroomPicker.click(); /* the picker's own button closes its list */
    await choose('Assignee', 'Synthetic Agent · 0008', filterScope);
    await choose('Workflow', 'Thank you purchase', filterScope);
    await choose('Last call outcome', 'No answer', filterScope);
    await pickDate(filterScope.getByRole('textbox', { name: 'Due from · IST', exact: true }), DUE_FROM);
    await pickDate(filterScope.getByRole('textbox', { name: 'Due to · IST', exact: true }), DUE_TO);
    if (filterScope !== desktopFilters) {
        await filterScope.getByRole('button', { name: 'Done', exact: true }).click();
        await filterScope.waitFor({ state: 'hidden' });
    }
    await page.getByText('Filters changed. Apply filters to update the queue.', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Apply filters', exact: true }).first().click();
    await waitUntil(() => report.listQueries.at(-1)?.state === 'due_today', 'applied filters request');
    const applied = report.listQueries.at(-1);
    assert.deepEqual({ state: applied.state, branchIds: applied.branchIds, assigneeId: applied.assigneeId, workflow: applied.workflow, lastOutcome: applied.lastOutcome, dueFrom: applied.dueFrom, dueTo: applied.dueTo },
        { state: 'due_today', branchIds: '999', assigneeId: '8', workflow: 'thank_you_purchase', lastOutcome: 'no_answer', dueFrom: DUE_FROM, dueTo: DUE_TO });
    /* Filter chips are a phone-width affordance (hidden on desktop by shared.css); the desktop reset button is the control here. */
    await page.getByRole('button', { name: 'Reset filters', exact: true }).first().click();
    await waitUntil(() => report.listQueries.at(-1)?.state === 'active' && !report.listQueries.at(-1)?.branchIds, 'reset filters request');
    /* The queue always asks for its tab counts (counts=1). */
    assert.deepEqual(Object.keys(report.listQueries.at(-1)).sort(), ['counts', 'page', 'state']);
    report.checks.push({ queueColumns: 'pass', filtersApply: 'pass', filtersReset: 'pass' });

    /* ─── W5-01: context card, dial intent, direction, claim take-over, change history ─ */
    task = seed(); mode = 'success';
    history = [{ id: '5', event_type: 'task_assign', actor_name: 'QA Fixture', reason: 'Cover leave', created_at: '2098-12-31T08:00:00Z',
        before_state: { task_state: 'assigned', assigned_employee_id: 8, due_at: '2099-01-01T04:30:00Z' },
        after_state: { task_state: 'assigned', assigned_employee_id: 9, due_at: '2099-01-02T04:30:00Z' },
        before_assignee_name: 'Synthetic Agent', after_assignee_name: 'Second Agent' }];
    await page.goto(`${base}/crm/follow-ups`);
    await expand();
    await main().getByText('Synthetic scheme calling remark', { exact: true }).waitFor();
    const detailText = await main().innerText();
    assert.match(detailText, /Synthetic earlier follow-up remark/);
    assert.match(detailText, /Opens your phone's dialer\. The app cannot see whether the call connected, so log it below\./);
    assert.match(detailText, /A\/C A1 · 2 pending/);
    assert.match(detailText, /Not available for your role/);
    assert.match(detailText, /Birthday \d/);
    assert.match(detailText, /Task now: Assigned · Synthetic Agent/);
    assert.match(detailText, /Assignee: Synthetic Agent → Second Agent/);
    assert.match(detailText, /Due: .+ → .+/);
    /* The panel opens on the call log, so no action has to be chosen. */
    /* Step 1 offers only the reach results (Connected, No answer, Busy,
       Switched off, Wrong number); the business outcome moved to step 2's
       "Customer's answer", which opens only for Connected. */
    await pick('Call result', 'Connected');
    /* Radio groups keep one tab stop; arrows move and select. */
    const results = main().getByRole('radiogroup', { name: 'Call result', exact: true });
    await results.getByRole('radio', { name: 'Connected', exact: true }).focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await results.getByRole('radio', { name: 'No answer', exact: true }).getAttribute('aria-checked'), 'true');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'No answer');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await results.getByRole('radio', { name: 'Connected', exact: true }).getAttribute('aria-checked'), 'true');
    assert.equal(await results.getByRole('radio', { name: 'Busy', exact: true }).getAttribute('tabindex'), '-1');
    await pick('Direction', 'Inbound');
    await pick("Customer's answer", 'Interested in more');
    await page.getByLabel('Remarks', { exact: true }).fill('Synthetic inbound call');
    await choose('Next action', 'Share catalogue');
    await choose('Linked Kitty account', 'A/C A1 · group G1');
    await page.getByRole('button', { name: 'Save call log', exact: true }).click();
    await page.getByText('Manual call recorded', { exact: true }).first().waitFor();
    const inbound = report.writes.findLast((write) => write.endpoint.endsWith('/calls')).body;
    assert.deepEqual([inbound.direction, inbound.outcome, inbound.disposition, inbound.nextAction, inbound.linkedKittyAccountKey], ['inbound', 'connected', 'interested_in_more', 'share_catalogue', '999/00001/G1/A1']);
    await main().getByText('Connected · Interested in more', { exact: false }).first().waitFor();
    assert.match(await main().innerText(), /Inbound · called/, 'direction inbound persists in history');

    claimCall = true;
    await pick('Call result', 'No answer');
    await page.getByRole('button', { name: 'Save call log', exact: true }).click();
    await main().getByText('Priya S is working on this follow-up', { exact: false }).waitFor();
    const claimedAttempt = report.writes.findLast((write) => write.endpoint.endsWith('/calls')).body;
    await page.getByRole('button', { name: 'Take over and save', exact: true }).click();
    await page.getByText('Manual call recorded', { exact: true }).first().waitFor();
    const takeover = report.writes.findLast((write) => write.endpoint.endsWith('/calls')).body;
    assert.equal(takeover.takeOver, true);
    assert.notEqual(takeover.requestKey, claimedAttempt.requestKey, 'a take-over is a new request');
    assert.equal(await main().getByText('Priya S is working on this follow-up', { exact: false }).count(), 0);
    /* One failed remarks source is named; the other source's remarks stay visible. */
    partialContext = true;
    await page.goto(`${base}/crm/follow-ups`);
    await expand();
    await main().getByText('Scheme calling remarks are unavailable right now. Other remarks are shown.', { exact: true }).waitFor();
    await main().getByText('Synthetic earlier follow-up remark', { exact: true }).waitFor();
    assert.equal(await main().getByText('Synthetic scheme calling remark', { exact: true }).count(), 0);
    assert.equal(await main().getByText('Earlier remarks could not load.', { exact: false }).count(), 0, 'a partial failure is not the full error state');
    partialContext = false;
    /* Dial intent in its own tab: headless Chrome's tel: hand-off leaves the
       tab unable to take further clicks, so it must not share the main page. */
    const dialPage = await context0.newPage();
    dialPage.setDefaultTimeout(10000);
    dialPage.on('pageerror', (error) => report.pageErrors.push(`dial: ${error.message}`));
    await dialPage.goto(`${base}/crm/follow-ups`);
    await expand(dialPage);
    const writesBeforeDial = report.writes.length;
    await dialPage.getByRole('button', { name: 'Dial on phone', exact: true }).click();
    await dialPage.waitForTimeout(600);
    assert.equal(report.writes.length, writesBeforeDial, 'opening the dialer writes no call record');
    assert.equal(new URL(dialPage.url()).pathname, '/crm/follow-ups');
    await dialPage.close();
    report.checks.push({ contextCard: 'pass', dialWritesNothing: 'pass', inboundDirectionPersists: 'pass', claimConflictTakeOver: 'pass', changeHistoryArrows: 'pass',
        designSteps: 'pass', radioKeyboard: 'pass', partialRemarksNamed: 'pass' });

    /* ─── U275 (OQ-14): Last purchase and Net purchase are eligible sale bills ─ */
    for (const variant of ['eligible', 'failed']) {
        task = seed(); history = []; billMode = variant;
        await page.goto(`${base}/crm/follow-ups`);
        await expand();
        await main().getByText('Synthetic scheme calling remark', { exact: true }).waitFor();
        const card = main().getByRole('region', { name: 'Customer context', exact: true }).first();
        const cardText = await (await card.count() ? card : main()).innerText();
        if (variant === 'eligible') {
            assert.match(cardText, /Last purchase\s+12-Dec-2098/i, 'Last purchase is the last eligible sale bill');
            assert.match(cardText, /Net purchase · eligible bills\s+.+ · 2 eligible bills/i, 'Net purchase is the eligible net and count');
            assert.doesNotMatch(cardText, /3 linked/, 'linked records are not shown as purchases');
            assert.match(cardText, /Bill figures last refreshed .+\. Bill figures may be out of date\./, 'a stale note names bills_as_of');
        } else {
            assert.match(cardText, /Last purchase\s+Unavailable right now/i, 'a failed eligible part is unavailable, never restricted');
            assert.match(cardText, /Net purchase · eligible bills\s+Unavailable right now/i);
            assert.doesNotMatch(cardText, /Not available for your role/);
            assert.doesNotMatch(cardText, /may be out of date/);
        }
    }
    billMode = 'restricted';
    report.checks.push({ eligibleBillContext: 'pass', failedBillPartUnavailable: 'pass' });

    /* ─── W5-01: overlap confirmation, source reference, FormDrawer dirty guard ─ */
    task = seed(); history = []; overlapCreate = true;
    await page.goto(`${base}/crm/follow-ups`);
    await page.getByRole('button', { name: 'Add follow-up', exact: true }).click();
    const createDrawer = page.getByRole('dialog', { name: 'Add Customer Follow-up', exact: true });
    await createDrawer.waitFor();
    await createDrawer.getByLabel('Reason for follow-up', { exact: false }).fill('Synthetic dirty draft');
    await createDrawer.getByRole('button', { name: 'Cancel', exact: true }).click();
    const discard = page.getByRole('alertdialog', { name: 'Discard Follow-up Draft?', exact: true });
    await discard.waitFor();
    await discard.getByRole('button', { name: 'Keep editing', exact: true }).click();
    assert.equal(await createDrawer.getByLabel('Reason for follow-up', { exact: false }).inputValue(), 'Synthetic dirty draft');
    await choose('Customer', `${customerName} · 00001 · QA`, createDrawer);
    await createDrawer.getByRole('combobox', { name: 'Follow-up source', exact: true }).click();
    await page.getByRole('option', { name: 'Bill', exact: true }).waitFor();
    await page.getByRole('option', { name: 'Kitty account', exact: true }).click();
    await choose('Kitty account', 'A/C A1 · group G1', createDrawer);
    await pickDate(createDrawer.getByRole('textbox', { name: 'Due date · IST', exact: true }), DUE_DATE);
    await createDrawer.getByRole('button', { name: 'Create follow-up', exact: true }).click();
    await createDrawer.getByText('This customer already has an open follow-up.', { exact: true }).waitFor();
    await createDrawer.getByRole('button', { name: 'Create another follow-up', exact: true }).click();
    await createDrawer.waitFor({ state: 'hidden' });
    const [overlapFirst, overlapConfirmed] = report.writes.filter((write) => write.method === 'POST' && write.endpoint === '/crm/follow-ups').slice(-2);
    assert.equal(Object.hasOwn(overlapFirst.body, 'confirmOverlap'), false);
    assert.equal(overlapConfirmed.body.confirmOverlap, true);
    assert.deepEqual([overlapConfirmed.body.sourceType, overlapConfirmed.body.sourceRef], ['kitty_account', '999/00001/G1/A1']);
    assert.notEqual(overlapFirst.body.requestKey, overlapConfirmed.body.requestKey);
    await page.getByRole('button', { name: 'Add follow-up', exact: true }).click();
    await createDrawer.getByLabel('Reason for follow-up', { exact: false }).fill('Synthetic discarded draft');
    await createDrawer.getByRole('button', { name: 'Cancel', exact: true }).click();
    await discard.getByRole('button', { name: 'Discard draft', exact: true }).click();
    await createDrawer.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => window.__confirmCalls), 0, 'window.confirm is never used');
    report.checks.push({ overlapConfirmation: 'pass', sourceReference: 'pass', formDrawerDirtyGuard: 'pass' });

    /* ─── W5-01: Today's work tab and deep links ──────────────────────── */
    task = seed(); history = [];
    await page.goto(`${base}/crm/follow-ups`);
    /* Tabs keep one tab stop; arrows move and select. */
    await page.getByRole('tab', { name: 'Follow-up tasks', exact: true }).focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.getByRole('tab', { name: "Today's work", exact: true }).getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('[id="follow-ups-panel-work"]').getAttribute('role'), 'tabpanel');
    /* Each work item is a card; its head and its facts both name the work type
       and carry its Open button (the same control), so the first is used. */
    await main().getByText('Kitty callback', { exact: true }).first().waitFor();
    assert.equal(await page.getByRole('tab', { name: 'Due today · 3', exact: true }).getAttribute('aria-selected'), 'true');
    assert.match(await main().innerText(), /Occasion/);
    await page.getByRole('button', { name: 'Open celebrations', exact: true }).first().waitFor();
    /* Counts by type for the selected queue, and the scheme month rule. */
    assert.deepEqual([await kpiValue('Follow-ups'), await kpiValue('Kitty callbacks'), await kpiValue('Occasions')], ['1', '1', '1']);
    assert.match(await main().innerText(), /Kitty callbacks come from this month's scheme calling register/);
    const workPanelId = await page.getByRole('tab', { name: 'Due today · 3', exact: true }).getAttribute('aria-controls');
    assert.equal(await page.locator(`[id="${workPanelId}"]`).getAttribute('role'), 'tabpanel');
    assert.equal(await page.locator(`[id="${workPanelId}"]`).getAttribute('aria-labelledby'), 'follow-ups-work-tab-today');
    await page.getByRole('tab', { name: 'Due today · 3', exact: true }).focus();
    await page.keyboard.press('ArrowRight');
    await waitUntil(() => report.workQueries.at(-1) === 'overdue', 'overdue queue request by arrow key');
    await page.getByRole('tab', { name: 'Overdue · 1', exact: true }).waitFor();
    assert.equal(await page.getByRole('tab', { name: 'Overdue · 1', exact: true }).getAttribute('aria-selected'), 'true');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'follow-ups-work-tab-overdue');
    await main().getByRole('button', { name: 'Open scheme calling', exact: true }).first().waitFor();
    /* Occasions are due on the day only, so the overdue queue gives no figure
       for them (the missing mark: "—" before batch 18, "Unavailable" now), never 0. */
    assert.match(await kpiValue('Occasions'), /^(—|Unavailable)$/);
    await main().getByText('Due on the day only', { exact: true }).waitFor();
    assert.equal(await kpiValue('Follow-ups'), '0');
    await page.getByRole('button', { name: 'Open scheme calling', exact: true }).first().click();
    await page.waitForURL(`${base}/crm/scheme-calling`);
    assert.deepEqual(await page.evaluate(() => window.history.state?.usr), { customerFocus: { customerId: '00001', branchId: 999 } });
    await page.goBack();
    await page.getByRole('tab', { name: "Today's work", exact: true }).click();
    /* The page keeps its chosen queue view across Back; return to today's queue. */
    await page.getByRole('tab', { name: 'Due today · 3', exact: true }).click();
    await page.getByRole('button', { name: 'Open follow-up', exact: true }).first().click();
    await page.getByRole('combobox', { name: 'More actions', exact: true }).waitFor();
    await waitUntil(() => report.listQueries.at(-1)?.state === 'all' && report.listQueries.at(-1)?.customerId === customer.unique_customer_id, 'focused task request');
    await waitUntil(() => true, 'settle');
    assert.deepEqual(await page.evaluate(() => window.history.state?.usr), { customerId: customer.unique_customer_id }, 'the one-time task intent is replaced away');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Work queue overflow 1440');
    /* The opened task would become the phone call drawer and cover the page. */
    await closeTask();
    await page.setViewportSize({ width: 390, height: 900 });
    await page.getByRole('tab', { name: "Today's work", exact: true }).click();
    /* Phone width renders cards: the head names the customer, the showroom and the work type. */
    const kittyCard = main().locator('[id="follow-ups-work-queue-panel"] .ax-list-card').filter({ has: page.locator('.ax-list-head', { hasText: 'Kitty callback' }) }).first();
    await kittyCard.waitFor();
    assert.match(await kittyCard.locator('.ax-list-head').innerText(), /QA · ID 00001[\s\S]*Kitty callback/);
    await main().getByRole('button', { name: 'Open follow-up', exact: true }).first().waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Work queue overflow 390');
    await page.screenshot({ path: path.join(output, 'customer-follow-ups-work-queue-390.png'), fullPage: true });
    report.checks.push({ todaysWorkTab: 'pass', deepLinks: 'pass', taskIntentCleared: 'pass', workCountsByType: 'pass', tabKeyboardAndPanels: 'pass', schemeMonthRuleLabelled: 'pass' });

    for (const width of [360, 1440]) for (const routePath of ['/crm/follow-ups', '/crm/customer-mis']) {
        await page.setViewportSize({ width, height: 900 });
        mode = 'slow'; waiting = new Promise((resolve) => { release = resolve; });
        await page.goto(`${base}${routePath}`);
        /* Follow-ups: the queue panel's own states (DESIGN-R1-G3); the MIS its report section. */
        const queuePage = routePath.endsWith('follow-ups');
        const table = queuePage ? page.locator('#follow-ups-queue-panel') : main();
        await table.locator('.ax-skel-group').first().waitFor();
        mode = 'empty'; release();
        await table.locator(queuePage ? ':text-is("No follow-ups in this queue"):visible' : '.ax-empty:visible').first().waitFor();
        assert.equal(await table.locator('.ax-banner-danger').count(), 0, `${routePath} empty is not an error ${width}`);
        mode = 'error'; await page.reload();
        const errorText = queuePage ? 'Follow-ups could not load' : 'Customer report could not load.';
        await table.locator(`:text-is("${errorText}"):visible`).first().waitFor();
        // Retired: pre-batch-18 design (loading/empty/error kept one fixed-height .app-data-table region).
        report.checks.push({ routePath, width, loading: 'pass', empty: 'pass', error: 'pass' });
    }
    /* ─── U270 (OQ-15 "Admin can extend"): the call answer admin tab ─────
       Only POST /api/events/ticket and PUT /crm/follow-ups/dispositions may
       write here; any other write fails the run (report.unexpectedWrites). */
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        dispositionConfig = dispositionSeed();
        dispositionWrites.length = 0;
        const writesBefore = report.writes.length;
        await page.goto(`${base}/crm/follow-ups`);
        await page.getByRole('tab', { name: 'Call answers', exact: true }).click();
        const answersPanel = page.locator('[id="follow-ups-panel-dispositions"]');
        assert.equal(await answersPanel.getAttribute('role'), 'tabpanel');
        await answersPanel.getByText('Wants a home visit', { exact: true }).first().waitFor();
        const answersText = await answersPanel.innerText();
        for (const label of DISPOSITIONS.map((item) => item.label)) assert.match(answersText, new RegExp(label), `standard answer ${label} listed at ${width}`);
        /* The card's sub line is styled uppercase, so innerText is matched case-insensitively. */
        assert.match(answersText, /Version 1 · changed .+ by QA Fixture/i);
        assert.match(answersText, /All workflows · fixed/);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Call answers overflow ${width}`);
        if (width === 1440) await page.screenshot({ path: path.join(output, `customer-follow-ups-call-answers-${width}.png`), fullPage: true });

        await answersPanel.getByRole('button', { name: 'Edit call answers', exact: true }).click();
        const editor = page.getByRole('dialog', { name: 'Edit Call Answers', exact: true });
        await editor.waitFor();
        /* A saved answer shows its code as a heading, never an editable code field. */
        const savedGroup = editor.getByRole('group', { name: 'Call answer 1', exact: true });
        await savedGroup.getByRole('heading', { name: 'Code wants_home_visit', exact: true }).waitFor();
        assert.equal(await savedGroup.getByLabel('Code', { exact: true }).count(), 0);
        await pick('Status', 'Retired', savedGroup);
        await editor.getByRole('button', { name: 'Add a call answer', exact: true }).click();
        const newGroup = editor.getByRole('group', { name: 'Call answer 2', exact: true });
        await newGroup.getByLabel('Code', { exact: true }).fill('Asked_For_Catalogue');
        assert.equal(await newGroup.getByLabel('Code', { exact: true }).inputValue(), 'asked_for_catalogue', 'codes are lowercase');
        await newGroup.getByLabel('Label', { exact: true }).fill('Asked for catalogue');
        /* Workflows is an anvatrix MultiSelect: a button that opens its list. */
        await newGroup.getByRole('button', { name: 'Workflows', exact: true }).click();
        await page.getByRole('option', { name: 'Thank you purchase', exact: true }).click();
        await page.keyboard.press('Escape');
        await editor.waitFor();
        assert.equal(await page.getByRole('alertdialog').count(), 0, 'closing the list does not close the drawer');
        /* The reason is required: the save stops before any request. */
        await editor.getByRole('button', { name: 'Save call answers', exact: true }).click();
        await editor.getByText('Enter why the call answers are changing.', { exact: true }).waitFor();
        assert.equal(dispositionWrites.length, 0);
        await editor.getByLabel('Reason for the change', { exact: false }).fill(`Owner asked at ${width}`);
        /* FormDrawer isDirty guard, never window.confirm. */
        await editor.getByRole('button', { name: 'Cancel', exact: true }).click();
        const discardAnswers = page.getByRole('alertdialog', { name: 'Discard Call Answer Changes?', exact: true });
        await discardAnswers.waitFor();
        await discardAnswers.getByRole('button', { name: 'Keep editing', exact: true }).click();
        assert.equal(await newGroup.getByLabel('Label', { exact: true }).inputValue(), 'Asked for catalogue');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Call answer editor overflow ${width}`);
        if (width === 360) await page.screenshot({ path: path.join(output, `customer-follow-ups-call-answers-editor-${width}.png`), fullPage: true });

        /* A failed save keeps the entries; the retry reuses the same requestKey. */
        dispositionMode = 'fail';
        await editor.getByRole('button', { name: 'Save call answers', exact: true }).click();
        await editor.getByText('Synthetic disposition save failure.', { exact: false }).waitFor();
        assert.equal(await newGroup.getByLabel('Code', { exact: true }).inputValue(), 'asked_for_catalogue');
        dispositionMode = 'stale';
        await editor.getByRole('button', { name: 'Save call answers', exact: true }).click();
        /* Another admin saved first: the latest list loads in place with a clear message. */
        await editor.getByText('Another admin changed the call answers while you were editing, so nothing was saved.', { exact: false }).waitFor();
        await editor.getByRole('heading', { name: 'Code prefers_whatsapp', exact: true }).waitFor();
        assert.equal(await editor.getByRole('group', { name: 'Call answer 3', exact: true }).count(), 0, 'the unsaved new answer is not carried over the reload');
        assert.equal(await editor.getByLabel('Reason for the change', { exact: false }).inputValue(), `Owner asked at ${width}`, 'the reason is kept');
        dispositionMode = 'success';
        await pick('Status', 'Retired', editor.getByRole('group', { name: 'Call answer 2', exact: true }));
        await editor.getByRole('button', { name: 'Save call answers', exact: true }).click();
        await editor.waitFor({ state: 'hidden' });
        await page.getByText('Call answers saved.', { exact: true }).first().waitFor();
        await answersPanel.getByText('Retired', { exact: true }).first().waitFor();

        assert.equal(dispositionWrites.length, 3, 'failed, stale and saved attempts');
        const [failed, stale, saved] = dispositionWrites;
        assert.equal(failed.requestKey, stale.requestKey, 'a retry of the same list reuses its requestKey');
        assert.deepEqual([failed.expectedVersion, stale.expectedVersion, saved.expectedVersion], [1, 1, 2], 'the save sends the version it edited');
        assert.notEqual(saved.requestKey, stale.requestKey, 'the save after a reload is a new request');
        assert.deepEqual(failed.extensions, [
            { value: 'wants_home_visit', label: 'Wants a home visit', active: false, workflows: null },
            { value: 'asked_for_catalogue', label: 'Asked for catalogue', active: true, workflows: ['thank_you_purchase'] },
        ]);
        assert.deepEqual(saved.extensions.map((item) => [item.value, item.active]), [['wants_home_visit', true], ['prefers_whatsapp', false]]);
        assert.equal(saved.reason, `Owner asked at ${width}`);
        assert.deepEqual(Object.keys(saved).sort(), ['expectedVersion', 'extensions', 'reason', 'requestKey']);
        assert.equal(report.writes.length, writesBefore, 'no follow-up write while editing call answers');
        assert.deepEqual(report.unexpectedWrites, [], 'only the events ticket and the dispositions PUT write');
        assert.equal(await page.evaluate(() => window.__confirmCalls), 0, 'window.confirm is never used');
        report.checks.push({ width, callAnswersTab: 'pass', standardReadOnly: 'pass', retireNotRemove: 'pass', reasonRequired: 'pass', dirtyGuard: 'pass',
            retryKeepsRequestKey: 'pass', staleVersionReload: 'pass', onlyAllowedWrites: 'pass' });
    }
    /* ─── Phone layout (owner, 24-Sep-2026) ─────────────────────────────
       The follow-up queue, its call drawer and Add drawer, Today's work, the
       call answer list and the Customer MIS with a card opened, at 360 / 390
       / 430 on a touch screen: nothing past the edge, one top edge and height
       per control line, 44px targets (helpers/mobile-probe.mjs). A drawer
       covers the page on purpose, so its states skip the floating check. */
    for (const [label, route, ready, checks] of [
        ['follow-ups queue', '/crm/follow-ups', () => queueOption().waitFor(), undefined],
        ['follow-ups call drawer', '/crm/follow-ups', async () => {
            await expand();
            await page.getByRole('radiogroup', { name: 'Call result', exact: true }).waitFor();
        }, DIALOG_CHECKS],
        ['follow-ups add drawer', '/crm/follow-ups', async () => {
            await queueOption().waitFor();
            await page.getByRole('button', { name: 'Add follow-up', exact: true }).click();
            await page.getByRole('dialog', { name: 'Add Customer Follow-up', exact: true }).getByRole('button', { name: 'Create follow-up', exact: true }).waitFor();
        }, DIALOG_CHECKS],
        ["follow-ups today's work", '/crm/follow-ups', async () => {
            await page.getByRole('tab', { name: "Today's work", exact: true }).click();
            await main().getByRole('button', { name: 'Open follow-up', exact: true }).first().waitFor();
        }, undefined],
        ['follow-ups call answers', '/crm/follow-ups', async () => {
            await page.getByRole('tab', { name: 'Call answers', exact: true }).click();
            await page.locator('[id="follow-ups-panel-dispositions"]').getByText('Wants a home visit', { exact: true }).first().waitFor();
        }, undefined],
        ['customer-mis card', '/crm/customer-mis', async () => {
            const misCard = main().locator('.ax-list-card').filter({ has: page.locator(':scope > .ax-list-head').getByRole('link', { name: customerName, exact: true }) }).first();
            await misCard.locator(':scope > .ax-list-head .ax-list-caret').click();
            await misCard.locator(':text-is("000001"):visible').first().waitFor();
        }, undefined],
    ]) {
        await sweepPhoneAll(page, `crm-workflows ${label}`, {
            results: report.phoneLayout,
            shots: output,
            ...(checks ? { checks } : {}),
            open: async () => {
                task = seed(); history = []; mode = 'success';
                await page.goto(`${base}${route}`);
                await ready();
            },
        });
    }
    report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });
    mode = 'success';
    sessionUser = { id: 8, role: 'user', account_type: 'employee', full_name: 'Synthetic Agent', emp_code: '0008', branch_ids: [999] };
    const staffContext = await browser.newContext({ viewport: { width: 390, height: 900 } });
    await initSession(staffContext, sessionUser);
    await staffContext.route('**/*', handleRoute);
    const staffPage = await staffContext.newPage();
    staffPage.on('pageerror', (error) => report.pageErrors.push(error.message));
    task = seed(); history = [];
    await staffPage.goto(`${base}/crm/follow-ups`);
    await expand(staffPage);
    assert.equal(await taskScope(staffPage).getByRole('button', { name: 'Open Customer 360', exact: true }).count(), 0, 'Staff task does not expose unauthorized full profile link');
    assert.equal(await staffPage.locator('#main-content').getByRole('link', { name: customerName, exact: true }).count(), 0, 'Staff task does not expose unauthorized full profile link');
    assert.equal(await staffPage.getByRole('tab', { name: 'Call answers', exact: true }).count(), 0, 'only super_admin and admin see the call answer list');
    await staffPage.getByRole('combobox', { name: 'More actions', exact: true }).click();
    assert.equal(await staffPage.getByRole('option', { name: 'Reassign task', exact: true }).count(), 0);
    assert.equal(await staffPage.getByRole('option', { name: 'Cancel task', exact: true }).count(), 0);
    await staffPage.keyboard.press('Escape');
    claimCall = true;
    await pick('Call result', 'No answer', staffPage);
    await staffPage.getByRole('button', { name: 'Save call log', exact: true }).click();
    await staffPage.getByText('Ask a manager to take it over if it cannot wait.', { exact: false }).waitFor();
    assert.equal(await staffPage.getByRole('button', { name: 'Take over and save', exact: true }).count(), 0, 'staff cannot take over a claim');
    claimCall = false;
    /* The phone call drawer holds the edited call: its guard discards it (never window.confirm). */
    await staffPage.keyboard.press('Escape');
    await staffPage.getByRole('alertdialog', { name: 'Discard Call Log Draft?', exact: true }).getByRole('button', { name: 'Discard draft', exact: true }).click();
    await taskScope(staffPage).waitFor({ state: 'detached' });
    await staffPage.getByRole('button', { name: /^Filters/ }).click();
    const staffFilters = staffPage.getByRole('dialog', { name: 'Filters', exact: true });
    await staffFilters.getByRole('button', { name: 'Showrooms', exact: true }).waitFor();
    assert.equal(await staffFilters.getByRole('combobox', { name: 'Assignee', exact: true }).count(), 0, 'staff have no assignee filter');
    await staffFilters.getByRole('button', { name: 'Done', exact: true }).click();
    await staffFilters.waitFor({ state: 'hidden' });
    await staffPage.getByRole('button', { name: 'Add follow-up', exact: true }).click();
    const staffDrawer = staffPage.getByRole('dialog', { name: 'Add Customer Follow-up', exact: true });
    assert.equal(await staffDrawer.getByRole('combobox', { name: 'Assign to', exact: true }).count(), 0);
    /* Bill references follow Customer 360 access: staff are not offered a bill source. */
    await staffDrawer.getByRole('combobox', { name: 'Customer', exact: true }).click();
    await staffPage.getByRole('option', { name: `${customerName} · 00001 · QA`, exact: true }).click();
    await staffDrawer.getByRole('combobox', { name: 'Follow-up source', exact: true }).click();
    await staffPage.getByRole('option', { name: 'Kitty account', exact: true }).waitFor();
    assert.equal(await staffPage.getByRole('option', { name: 'Bill', exact: true }).count(), 0, 'no bill source for staff');
    report.checks.push({ staffControlsScoped: 'pass', fullProfileLinkRestricted: 'pass', staffNoTakeOver: 'pass', staffNoBillSource: 'pass', staffNoCallAnswerTab: 'pass', serverScopeEvidence: 'See separate service and guarded PostgreSQL tests' });
    await staffContext.close();
    assert.deepEqual(report.unexpectedWrites, [], 'no write outside the fixture allow-list');
    assert.deepEqual(report.pageErrors, []);
} catch (error) {
    report.failure = error.message;
    const lastPage = browser.contexts().at(-1)?.pages()[0];
    if (lastPage) {
        report.failureBody = await lastPage.locator('body').innerText().catch(() => 'Unavailable');
        report.overflow = await lastPage.evaluate(() => [...document.querySelectorAll('main *')].filter((element) => element.getBoundingClientRect().right > innerWidth + 1).slice(0, 20).map((element) => ({ tag: element.tagName, className: element.className, right: element.getBoundingClientRect().right, width: element.getBoundingClientRect().width }))).catch(() => []);
        await lastPage.screenshot({ path: path.join(output, 'crm-workflows-failure.png'), fullPage: true }).catch(() => {});
    }
    throw error;
} finally {
    release?.();
    await fs.writeFile(path.join(output, 'crm-workflows-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors }, null, 2));
