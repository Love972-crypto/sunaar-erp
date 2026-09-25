/* Customer Follow-ups: the two-step call log, step 3, the queue tabs and the
 * call-panel states (DESIGN-R2-G3, 20-Sep-2026; owner decisions, ninth batch,
 * 19-Sep-2026). Every /api call is intercepted with synthetic data; no
 * backend, database or external service is reached and any other origin is
 * aborted. The only writes answered are the realtime ticket and the call log
 * POSTs of tasks 3 and 4; any other write is recorded and fails the run.
 *
 * Covers the design items:
 *   D-Calling-workspace-deskto-4 / mobile-4  step 1 is Connected / No answer /
 *     Busy / Switched off / Wrong number with nothing chosen and Save call log
 *     disabled until a choice; step 2 opens only for Connected; "Called at ·
 *     IST · up to 24 h back" is one row showing now; the MIS shows
 *     "Connected (logged by staff)" beside "Connected calls".
 *   mobile-4 / deskto-11  the panel opens on the three steps; other actions
 *     sit in "More actions" in the panel header; step 3 is Complete task /
 *     Complete and schedule a callback / Hand over to someone else, and the
 *     assigned RSO's hand-over sends the team member and the reason.
 *   deskto-3  queue tabs "Due today · n / Overdue · n / Thank-you · n / All
 *     active · n" from the list's counts, the "Customer, phone or bill"
 *     search sent as q, and the scope line "Staff <name> (you) · <showroom>".
 *   deskto-12  a plain list failure asks to try again and tell a manager; the
 *     migration sentence appears only for code storage_not_configured.
 *   mobile-7  a failed or loading task detail shows a "Log a call" card with
 *     its own error (and Try again) or loading state, and the dial note waits.
 *   mobile-10 / deskto-13  exact rupees (₹86,400, ₹2,11,900), "· 24 h" on a
 *     thank-you due chip and the bill's RSO in the reason row.
 *   mobile-13  history labels ("Task started", "Call logged", "Task handed
 *     over") and a capitalised fallback for an unknown event.
 *   mobile-15  on a phone Previous remarks comes before Customer context.
 * Widths 390 and 1440 without horizontal overflow. */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents, liveEventsStats } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { DIALOG_CHECKS, sweepPhoneAll } from './helpers/phone-sweep-all.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.SUNAAR_QA_NODE_MODULES ? path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5466';
const output = evidenceDir();
clearStaleFailure(output, 'follow-ups-call-steps-failure.png');

/* An RSO: the tasks below are assigned to them, so step 3 offers the hand-over. */
const user = { id: 8, role: 'user', account_type: 'employee', full_name: 'Synthetic Agent', role_display: 'RSO', branch_ids: [999], emp_code: '0008' };
const report = { fixtureOnly: true, checks: [], pageErrors: [], blockedExternal: [], unexpectedWrites: [], writes: [], listQueries: [], handOverLookups: [], phoneLayout: [] };
const THANK_YOU = 'Synthetic Thank-you Customer';
const MANUAL = 'Synthetic Manual Customer';
const BROKEN = 'Synthetic Broken Detail Customer';
const SLOW = 'Synthetic Slow Detail Customer';
const DISPOSITIONS = [{ value: 'satisfied', label: 'Satisfied' }, { value: 'interested_in_more', label: 'Interested in more' }];
const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const inHours = (hours) => new Date(Date.now() + hours * 3_600_000).toISOString();
const istDay = (at) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
/* The anvatrix DateField shows dd-MMM-yyyy in a read-only input and is set
   from its calendar, never typed. */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shownDay = (ymd) => { const [y, m, d] = ymd.split('-'); return `${d}-${MONTHS[Number(m) - 1]}-${y}`; };
const taskRow = (id, values) => ({
    id, workflow: 'manual_follow_up', task_state: 'assigned', version: 1, source_type: 'manual', source_ref: null, branch_id: 999, branch_code: 'QA',
    due_at: inHours(1), attempt_count: 0, last_outcome: null, last_attempt_at: null, other_active_tasks: 0, claim_active: false, claimed_by_name: null,
    claimed_at: null, overdue: false, assignee_name: 'Synthetic Agent', assigned_employee_id: 8, customer_id: `4${id}`, unique_customer_id: `999/0000${id}`,
    customer_code: `0000${id}`, customer_name: `Synthetic Customer ${id}`, reason: `Synthetic reason ${id}`, mobile: '0000000000', contact_masked: false,
    customer_profile_access: true, ...values,
});
const tasks = () => [
    taskRow('3', { customer_name: THANK_YOU, workflow: 'thank_you_purchase', source_type: 'sale', source_ref: '2026/999/001182', due_at: minutesAgo(30), overdue: true,
        reason: 'Synthetic thank-you call for a new purchase' }),
    taskRow('4', { customer_name: MANUAL }),
    taskRow('5', { customer_name: BROKEN }),
    taskRow('6', { customer_name: SLOW }),
];
const HISTORY = [
    { id: 'h4', event_type: 'some_new_event', actor_name: 'Synthetic Agent', created_at: minutesAgo(5), after_state: { task_state: 'assigned' } },
    { id: 'h3', event_type: 'task_hand_over', actor_name: 'Synthetic Agent', reason: 'Synthetic hand-over reason', created_at: minutesAgo(10),
        before_state: { task_state: 'in_progress', assigned_employee_id: 7 }, after_state: { task_state: 'assigned', assigned_employee_id: 8 },
        before_assignee_name: 'Synthetic Earlier Agent', after_assignee_name: 'Synthetic Agent' },
    { id: 'h2', event_type: 'manual_call_logged', actor_name: 'Synthetic Earlier Agent', created_at: minutesAgo(20), business_outcome: 'connected', disposition: 'satisfied',
        direction: 'outbound', attempt_at: minutesAgo(21), remark: 'Synthetic history remark', after_state: { task_state: 'in_progress' } },
    { id: 'h1', event_type: 'task_start', actor_name: 'Synthetic Earlier Agent', created_at: minutesAgo(30), after_state: { task_state: 'in_progress' } },
];
const detail = (id) => {
    const task = tasks().find((row) => row.id === String(id)) || taskRow(String(id));
    const sale = task.source_type === 'sale';
    return {
        task, history: sale ? HISTORY : [], total: sale ? HISTORY.length : 0, page: 1, perPage: 15, pages: sale ? 1 : 0, telephony: 'manual_logging_only',
        dispositions: DISPOSITIONS, claim_lease_minutes: 30, contact_actions: { can_set: true, can_clear: false },
        context: {
            other_active_tasks: [], kitty_accounts: [], occasions: [], unavailable: [],
            source: sale
                ? { type: 'sale', ref: task.source_ref, reason: null, bill: { unique_bill_id: task.source_ref, invoice_no: 'SA/2026-27/1182', bill_first_date: '2026-09-13',
                    gross_amt: 86400, net_amt: 86400, rso_name: 'AMIT KUMAR-12', rso_status: 'ok' } }
                : { type: 'manual', ref: null },
            recent_customer_calls: [{ id: '91', task_id: '8', business_outcome: 'connected', disposition: 'satisfied', remark: 'Synthetic reached remark', actor_name: 'Synthetic Agent', attempt_at: minutesAgo(3000) }],
            recent_scheme_calls: [],
            bill_context: { purchase_status: 'ok', eligible_bills: 3, eligible_net: 211900, last_bill_date: '2026-09-13', stale: false },
            bill_context_reason: null, recent_bills: null, recent_bills_reason: 'restricted',
        },
    };
};
const COUNTS = { due_today: 2, overdue: 1, thank_you: 1, active: 4 };
const options = {
    showrooms: [{ branch_id: 999, code: 'QA', name: 'Synthetic showroom' }], assignees: [], assignee_filter: false, bill_references: true,
    workflows: ['manual_follow_up', 'thank_you_purchase'], outcomes: ['connected', 'interested', 'no_answer', 'busy', 'switched_off', 'wrong_number'],
    call_results: ['connected', 'no_answer', 'busy', 'switched_off', 'wrong_number'], queue_counts: Object.keys(COUNTS),
    dispositions: DISPOSITIONS, next_actions: ['callback'], claim_lease_minutes: 30, attempt_backdate_hours: 24, timezone: 'Asia/Kolkata',
};
const MIS = {
    range: { from: '2026-09-01', to: '2026-09-20' }, tasks_created: 4, tasks_assigned: 3, tasks_completed: 1, active_overdue_now: 1, active_overdue_contactable: 1,
    active_overdue_restricted: 0, open_active: 3, attempts: 9, unique_customers_contacted: 4, connected_calls: null, connected_calls_basis: 'manual_logging_only',
    connected_logged_calls: 7, provider_calls: 0, outcomes: { connected: 7, no_answer: 2 }, callbacks_scheduled: 1, callbacks_completed_on_time: 1, completed_in_period: 1,
    thank_you_sla: null, agents: [], workflows: [], scheme_calls: null,
};
const ALLOWED_WRITES = [['POST', /^\/crm\/follow-ups\/[34]\/calls$/]];
/* 'normal', 'error' (a plain 500) or 'storage' (503 storage_not_configured). */
let listMode = 'normal';
let brokenDetail = true;
let releaseSlow = () => {};
const slowGate = new Promise((resolve) => { releaseSlow = resolve; });

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
try {
    const context = await browser.newContext({ timezoneId: 'Asia/Kolkata' });
    await context.addInitScript(({ value, origin }) => {
        if (window.location.origin !== origin) return;
        localStorage.setItem('sunaar.token', 'isolated-follow-ups-call-steps-fixture');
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
        const method = request.method();
        if (method !== 'GET') {
            if (!ALLOWED_WRITES.some(([verb, pattern]) => verb === method && pattern.test(endpoint))) {
                report.unexpectedWrites.push(`${method} ${endpoint}`);
                return route.fulfill({ status: 405, json: { message: 'Unexpected write in the call-steps fixture.' } });
            }
            const body = request.postDataJSON();
            report.writes.push({ method, endpoint, body });
            const taskId = endpoint.split('/')[3];
            return route.fulfill({ status: 201, json: { task: { ...detail(taskId).task, version: 2 }, callId: '1',
                ...(body.nextState === 'handed_over' ? { handedOverTo: { id: 9, name: 'Synthetic Second Agent' } } : {}),
                ...(body.nextState === 'completed_callback' ? { callbackTaskId: '77' } : {}) } });
        }
        let data = { rows: [], total: 0, pages: 0, page: 1, perPage: 15 };
        if (endpoint === '/auth/me') data = { user };
        else if (endpoint === '/crm/follow-ups/filter-options') data = options;
        else if (endpoint === '/crm/follow-ups/mis') data = MIS;
        else if (endpoint === '/crm/follow-ups/assignees') {
            report.handOverLookups.push(url.searchParams.get('taskId'));
            data = { task: { id: url.searchParams.get('taskId') }, rows: [{ id: 9, full_name: 'Synthetic Second Agent', emp_code: '0009' }], purpose: 'hand_over' };
        } else if (/^\/crm\/follow-ups\/\d+$/.test(endpoint)) {
            const id = endpoint.split('/').pop();
            if (id === '5' && brokenDetail) return route.fulfill({ status: 500, json: { message: 'Synthetic detail failure.' } });
            if (id === '6') await slowGate;
            data = detail(id);
        } else if (endpoint === '/crm/follow-ups') {
            const params = Object.fromEntries(url.searchParams);
            report.listQueries.push(params);
            if (listMode === 'error') return route.fulfill({ status: 500, json: { message: 'Synthetic list failure.' } });
            if (listMode === 'storage') return route.fulfill({ status: 503, json: { message: 'Customer follow-up storage is not configured yet.', code: 'storage_not_configured' } });
            const needle = String(params.q || '').toLowerCase();
            const rows = tasks().filter((row) => !needle || row.customer_name.toLowerCase().includes(needle));
            data = { rows, total: rows.length, pages: rows.length ? 1 : 0, page: 1, perPage: 15, timezone: 'Asia/Kolkata', contact_eligibility: 'all',
                contact_eligibility_default: true, contact_restricted_skipped: null, search: params.q || null, search_bills: params.q ? 'ok' : null,
                ...(params.counts === '1' ? { counts: COUNTS } : {}) };
        } else if (endpoint === '/crm/work-queue') {
            data = { view: url.searchParams.get('view') || 'today', business_date: istDay(Date.now()), rows: [], total: 0, pages: 0, page: 1, perPage: 15,
                counts: { today: 2, overdue: 1 }, summary: { tasks: 2, scheme_callbacks: 0, occasions: 0 } };
        }
        return route.fulfill({ status: 200, json: data });
    });
    page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));

    const main = () => page.locator('#main-content');
    const queue = () => main().getByRole('listbox', { name: 'Follow-up queue', exact: true });
    const option = (name) => queue().getByRole('option').filter({ hasText: name });
    const noOverflow = async (label) => {
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.ok(overflow <= 0, `${label}: page overflows by ${overflow}px`);
    };
    const waitFor = async (check, label) => {
        for (let attempt = 0; attempt < 100; attempt++) {
            if (await check()) return;
            await page.waitForTimeout(100);
        }
        assert.fail(label);
    };
    const load = async (width) => {
        await page.goto('about:blank');
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/crm/follow-ups`);
        await option(THANK_YOU).waitFor({ timeout: 45000 });
        await page.evaluate(() => document.fonts.ready);
    };
    const pickDate = async (input, ymd) => {
        const [year, month, day] = ymd.split('-').map(Number);
        await input.click();
        const pop = page.locator('.ax-dp-pop, .ax-modal-sheet .ax-dp').last();
        await pop.waitFor();
        for (let step = 0; step < 36; step++) {
            const [shownMonth, shownYear] = (await pop.locator('.ax-dp-switch').innerText()).trim().split(/\s+/);
            const diff = (year - Number(shownYear)) * 12 + (month - 1 - MONTHS.indexOf(shownMonth));
            if (diff === 0) break;
            await pop.getByRole('button', { name: diff > 0 ? 'Next month' : 'Previous month', exact: true }).click();
        }
        await pop.locator('.ax-dp-day:not([data-outside])').filter({ hasText: new RegExp(`^${day}$`) }).click();
        await waitFor(async () => (await input.inputValue()) === shownDay(ymd), `the date field shows ${ymd}`);
    };
    const radios = (group) => group.getByRole('radio').evaluateAll((nodes) => nodes.map((node) => node.textContent.trim()));

    /* ── Desktop 1440 ───────────────────────────────────────────────────── */
    await load(1440);
    const queueCard = main().getByRole('region', { name: 'My queue', exact: true });
    const callPanel = main().getByRole('region', { name: 'Call panel', exact: true });

    /* deskto-3: counted tabs, the scope line and the search. */
    const queueTabs = queueCard.getByRole('tablist', { name: 'Follow-up queue', exact: true });
    await queueTabs.getByRole('tab', { name: 'All active · 4', exact: true }).waitFor();
    assert.deepEqual(await queueTabs.getByRole('tab').evaluateAll((nodes) => nodes.map((node) => node.textContent.trim())),
        ['Due today · 2', 'Overdue · 1', 'Thank-you · 1', 'All active · 4']);
    assert.ok(report.listQueries.every((query) => query.counts === '1'), 'the queue asks for the tab counts');
    /* textContent: the card sub is set in capitals by CSS. */
    assert.match(await queueCard.evaluate((node) => node.textContent), /Staff Synthetic Agent \(you\) · QA/, 'the scope line names the RSO and their showroom');
    const search = queueCard.getByRole('searchbox', { name: 'Search follow-ups by customer, phone or bill', exact: true });
    assert.equal(await search.getAttribute('placeholder'), 'Customer, phone or bill');
    await search.fill('Manual');
    await waitFor(async () => report.listQueries.some((query) => query.q === 'Manual'), 'the search is sent to the server as q');
    await waitFor(async () => (await queue().getByRole('option').count()) === 1, 'the queue narrows to the match');
    await search.fill('');
    await waitFor(async () => (await queue().getByRole('option').count()) === 4, 'clearing the search restores the queue');
    await queueTabs.getByRole('tab', { name: /^Thank-you/ }).click();
    await waitFor(async () => report.listQueries.some((query) => query.state === 'thank_you'), 'the Thank-you tab asks for thank-you calls');
    await queueTabs.getByRole('tab', { name: /^All active/ }).click();
    report.checks.push({ width: 1440, countedTabs: 'pass', scopeLine: 'pass', search: 'pass' });

    /* deskto-11: the panel opens on the three steps; More actions is in the header. */
    await option(THANK_YOU).click();
    const form = callPanel.getByRole('form', { name: 'Log a call form', exact: true });
    await form.waitFor();
    assert.equal(await callPanel.getByRole('combobox', { name: 'Action', exact: true }).count(), 0, 'no Action selector above step 1');
    assert.equal(await form.getByRole('combobox', { name: 'More actions', exact: true }).count(), 0, 'More actions is not inside the call form');
    const more = callPanel.getByRole('combobox', { name: 'More actions', exact: true });
    assert.equal(await more.count(), 1, 'More actions sits in the panel header');
    const moreBox = await more.boundingBox();
    const step1Box = await form.getByRole('group', { name: '1 · Call attempt', exact: true }).boundingBox();
    assert.ok(moreBox.y + moreBox.height <= step1Box.y, 'More actions is above the call steps, in the header');

    /* mobile-10 / deskto-13: exact rupees, the 24 h SLA and the bill RSO. */
    const panelText = await callPanel.innerText();
    assert.match(panelText, /Bill SA\/2026-27\/1182 · 13-Sep-2026 · net ₹86,400 · RSO AMIT KUMAR-12/);
    assert.match(panelText, /₹2,11,900 · 3 eligible bills/);
    assert.doesNotMatch(panelText, /₹86\.4K|₹2\.12L/);
    /* The due chip is a `.customer360-chip` since D-Calling-workspace-deskto-6
       took the legacy `pill pill-*` family off this page. */
    assert.match(await callPanel.locator('.ax-list-meta', { hasText: /^Due / }).innerText(), /^Due .+ IST · 24 h · overdue$/);

    /* mobile-13: history labels. */
    for (const label of ['Task started', 'Call logged', 'Task handed over', 'Some new event']) assert.match(panelText, new RegExp(label), label);
    assert.doesNotMatch(panelText, /\btask start\b|manual call logged|some new event/);

    /* deskto-4 / mobile-4: step 1 with nothing chosen and Save disabled. */
    const results = form.getByRole('radiogroup', { name: 'Call result', exact: true });
    assert.deepEqual(await radios(results), ['Connected', 'No answer', 'Busy', 'Switched off', 'Wrong number']);
    assert.equal(await results.getByRole('radio', { checked: true }).count(), 0, 'nothing is pre-selected');
    const save = form.getByRole('button', { name: 'Save call log', exact: true });
    assert.equal(await save.isDisabled(), true, 'Save call log waits for a call result');
    assert.equal(await form.getByRole('radiogroup', { name: "Customer's answer", exact: true }).count(), 0, 'step 2 is closed before a result');
    assert.match(await form.innerText(), /Choose Connected in step 1 to record what the customer said/);
    const calledAt = form.getByRole('group', { name: 'Called at · IST · up to 24 h back', exact: true });
    assert.match(await calledAt.getByRole('textbox', { name: 'Call time · 24 hour', exact: true }).inputValue(), /^\d{2}:\d{2}$/, 'the call time shows now');
    assert.equal(await calledAt.getByRole('textbox', { name: 'Call date', exact: true }).inputValue(), shownDay(istDay(Date.now())), 'the call date shows today');
    await results.getByRole('radio', { name: 'No answer', exact: true }).click();
    assert.equal(await save.isDisabled(), false);
    assert.match(await form.innerText(), /did not reach the customer/);
    await results.getByRole('radio', { name: 'Connected', exact: true }).click();
    const answers = form.getByRole('radiogroup', { name: "Customer's answer", exact: true });
    await answers.getByRole('radio', { name: 'Satisfied', exact: true }).click();

    /* Step 3 and the hand-over. */
    const next = form.getByRole('radiogroup', { name: 'Next step', exact: true });
    assert.deepEqual(await radios(next), ['Complete task', 'Complete and schedule a callback', 'Hand over to someone else']);
    assert.equal(await next.getByRole('radio', { checked: true }).count(), 0);
    await next.getByRole('radio', { name: 'Hand over to someone else', exact: true }).click();
    const handTo = form.getByRole('combobox', { name: 'Hand over to', exact: true });
    await handTo.waitFor();
    await waitFor(async () => report.handOverLookups.includes('3'), 'hand-over candidates are read for this task');
    await handTo.click();
    await page.getByRole('option', { name: /Synthetic Second Agent/ }).click();
    await form.getByLabel('Reason for handing over · required').fill('Synthetic leave tomorrow');
    await form.getByLabel('Remarks', { exact: true }).fill('Synthetic handed remark');
    await save.click();
    await waitFor(async () => report.writes.length === 1, 'the call log was sent');
    const handed = report.writes[0].body;
    assert.deepEqual([handed.outcome, handed.disposition, handed.nextState, handed.handOverTo, handed.handOverReason, handed.remark],
        ['connected', 'satisfied', 'handed_over', 9, 'Synthetic leave tomorrow', 'Synthetic handed remark']);
    assert.equal(handed.attemptedAt, undefined, 'an untouched call time means now');
    await callPanel.getByText('Choose a follow-up from your queue', { exact: true }).waitFor();
    report.checks.push({ width: 1440, moreActionsInHeader: 'pass', exactRupees: 'pass', slaChip: 'pass', billRso: 'pass', historyLabels: 'pass',
        nothingPreselected: 'pass', step2OnlyConnected: 'pass', calledAtRow: 'pass', handOver: 'pass' });

    /* Complete and schedule a callback; More actions and back. */
    await option(MANUAL).click();
    const manualForm = callPanel.getByRole('form', { name: 'Log a call form', exact: true });
    await manualForm.waitFor();
    await callPanel.getByRole('combobox', { name: 'More actions', exact: true }).click();
    await page.getByRole('option', { name: 'Add note', exact: true }).click();
    const noteForm = callPanel.getByRole('form', { name: 'Add note form', exact: true });
    await noteForm.waitFor();
    await noteForm.getByRole('button', { name: 'Back to the call log', exact: true }).click();
    await manualForm.waitFor();
    await manualForm.getByRole('radiogroup', { name: 'Call result', exact: true }).getByRole('radio', { name: 'Busy', exact: true }).click();
    await manualForm.getByRole('radiogroup', { name: 'Next step', exact: true }).getByRole('radio', { name: 'Complete and schedule a callback', exact: true }).click();
    const tomorrow = istDay(Date.now() + 86_400_000);
    await pickDate(manualForm.getByRole('textbox', { name: 'Callback date · IST', exact: true }), tomorrow);
    await manualForm.getByRole('textbox', { name: 'Callback time · IST', exact: true }).fill('11:00');
    await manualForm.getByRole('button', { name: 'Save call log', exact: true }).click();
    await waitFor(async () => report.writes.length === 2, 'the callback call log was sent');
    const callback = report.writes[1].body;
    assert.deepEqual([callback.outcome, callback.disposition, callback.nextState, callback.dueAt, callback.nextAction],
        ['busy', undefined, 'completed_callback', `${tomorrow}T11:00:00+05:30`, 'callback']);
    await page.getByText(/callback task 77 created/).waitFor();
    report.checks.push({ width: 1440, completeAndCallback: 'pass', moreActionsRoundTrip: 'pass' });

    /* mobile-7: a failed detail, then Try again; a slow detail loads in place. */
    await option(BROKEN).click();
    const formCard = callPanel.getByRole('region', { name: 'Log a call', exact: true });
    await formCard.getByText('The call form could not load. Nothing has been saved.', { exact: true }).waitFor({ timeout: 30000 });
    assert.match(await callPanel.innerText(), /Log the call here once the form loads\./);
    assert.doesNotMatch(await callPanel.innerText(), /so log it below/);
    brokenDetail = false;
    await formCard.getByRole('button', { name: 'Try again', exact: true }).click();
    await callPanel.getByRole('form', { name: 'Log a call form', exact: true }).waitFor();
    await option(SLOW).click();
    await waitFor(async () => (await callPanel.getByRole('region', { name: 'Log a call', exact: true }).getAttribute('aria-busy')) === 'true',
        'the call form shows its loading state while the detail loads');
    releaseSlow();
    await callPanel.getByRole('form', { name: 'Log a call form', exact: true }).waitFor();
    report.checks.push({ width: 1440, detailErrorState: 'pass', detailLoadingState: 'pass' });

    /* Section order on the desktop panel: Customer context, then Previous remarks. */
    const order = (scope) => scope.evaluate((node) => {
        /* SectionCard is a <section> named by its title (an implicit region). */
        const titles = [...node.querySelectorAll('section[aria-label], [role="region"][aria-label]')].map((region) => region.getAttribute('aria-label'));
        return [titles.findIndex((title) => /Customer context/.test(title)), titles.findIndex((title) => /Previous remarks/.test(title))];
    });
    const [contextAt, remarksAt] = await order(callPanel);
    assert.ok(contextAt >= 0 && remarksAt > contextAt, `desktop keeps Customer context first (${contextAt}, ${remarksAt})`);
    await noOverflow('Call steps at 1440');
    await page.screenshot({ path: path.join(output, 'follow-ups-call-steps-1440.png'), fullPage: true });

    /* MIS: staff-logged connected calls on their own. */
    await page.getByRole('tab', { name: 'Follow-up MIS', exact: true }).click();
    /* A figure is an anvatrix Stat: its eyebrow names it; "Loading" shows until it arrives. */
    const kpiValue = (label) => main().locator('.ax-stat').filter({ has: page.locator('.ax-stat-eyebrow').getByText(label, { exact: true }) }).locator('.ax-stat-value');
    await kpiValue('Connected (logged by staff)').waitFor();
    await waitFor(async () => (await kpiValue('Connected (logged by staff)').innerText()).trim() !== 'Loading', 'the MIS figures load');
    assert.equal((await kpiValue('Connected (logged by staff)').innerText()).trim(), '7');
    assert.equal((await kpiValue('Connected calls').innerText()).trim(), 'Unavailable', 'Connected calls stays for calling-system evidence');
    await page.getByRole('tab', { name: 'Follow-up tasks', exact: true }).click();
    report.checks.push({ width: 1440, misLoggedConnected: 'pass' });

    /* ── Phone 390: Previous remarks right under the call steps. */
    await load(390);
    await option(MANUAL).click();
    const drawer = page.getByRole('dialog', { name: MANUAL, exact: true });
    await drawer.getByRole('form', { name: 'Log a call form', exact: true }).waitFor();
    await drawer.getByRole('region', { name: 'Previous remarks', exact: true }).waitFor();
    const [phoneContext, phoneRemarks] = await order(drawer);
    assert.ok(phoneRemarks >= 0 && phoneRemarks < phoneContext, `on a phone Previous remarks comes first (${phoneRemarks}, ${phoneContext})`);
    assert.equal(await drawer.locator('.ax-drawer-foot').getByRole('button', { name: 'Save call log', exact: true }).isDisabled(), true, 'the pinned Save waits for a result');
    await noOverflow('Call steps drawer at 390');
    await page.screenshot({ path: path.join(output, 'follow-ups-call-steps-390.png') });
    await drawer.getByRole('button', { name: 'Close', exact: true }).click();
    await drawer.waitFor({ state: 'detached' });
    report.checks.push({ width: 390, remarksFirst: 'pass', saveWaits: 'pass' });

    /* Phone layout (owner, 24-Sep-2026): the queue, the call drawer with a
       callback being scheduled (date and time side by side), and the MIS tab,
       at 360 / 390 / 430 on a touch screen (helpers/mobile-probe.mjs). The
       drawer covers the page on purpose, so it skips the floating check.
       Nothing is saved: each width reloads the page. */
    for (const [label, ready, checks] of [
        ['queue', async () => {}],
        ['call drawer', async () => {
            await option(MANUAL).click();
            const phoneForm = page.getByRole('dialog', { name: MANUAL, exact: true }).getByRole('form', { name: 'Log a call form', exact: true });
            await phoneForm.getByRole('radiogroup', { name: 'Call result', exact: true }).getByRole('radio', { name: 'Busy', exact: true }).click();
            await phoneForm.getByRole('radiogroup', { name: 'Next step', exact: true }).getByRole('radio', { name: 'Complete and schedule a callback', exact: true }).click();
            await phoneForm.getByRole('textbox', { name: 'Callback time · IST', exact: true }).waitFor();
        }, DIALOG_CHECKS],
        ['mis', async () => {
            await page.getByRole('tab', { name: 'Follow-up MIS', exact: true }).click();
            await main().locator('.ax-stat').first().waitFor();
        }],
    ]) {
        await sweepPhoneAll(page, `follow-ups-call-steps ${label}`, {
            results: report.phoneLayout,
            shots: output,
            ...(checks ? { checks } : {}),
            open: async () => {
                await page.goto(`${base}/crm/follow-ups`);
                await option(THANK_YOU).waitFor({ timeout: 45000 });
                await ready();
            },
        });
    }
    assert.equal(report.writes.length, 2, 'the phone probe saved nothing');
    report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });

    /* deskto-12: the list error copy. */
    for (const [mode, expected, absent] of [
        ['error', 'Try again; if it keeps failing, tell your manager.', /migration/],
        ['storage', 'The follow-up storage may need its approved migration. Try again.', /tell your manager/],
    ]) {
        listMode = mode;
        await page.goto('about:blank');
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(`${base}/crm/follow-ups`);
        const queuePanel = main().locator('#follow-ups-queue-panel');
        await queuePanel.getByText(expected, { exact: true }).waitFor({ timeout: 45000 });
        assert.doesNotMatch(await queuePanel.innerText(), absent);
        report.checks.push({ listError: mode, copy: 'pass' });
    }
    listMode = 'normal';

    report.confirmCalls = await page.evaluate(() => window.__confirmCalls || 0);
    report.liveEvents = { ...liveEventsStats };
    assert.deepEqual(report.unexpectedWrites, [], 'only the realtime ticket and the two call logs are written');
    assert.equal(report.confirmCalls, 0, 'window.confirm is never used');
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.blockedExternal, []);
} catch (error) {
    report.failure = error.message;
    if (page) await page.screenshot({ path: path.join(output, 'follow-ups-call-steps-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'follow-ups-call-steps-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, unexpectedWrites: report.unexpectedWrites, liveEvents: report.liveEvents, pageErrors: report.pageErrors }, null, 2));
