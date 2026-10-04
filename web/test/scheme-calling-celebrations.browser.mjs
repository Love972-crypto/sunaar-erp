/* Scheme Calling and Celebrations workflows (W11-02, promoted by U277).
 *
 * CRM workflow policies against synthetic /api data:
 *   - Customer Follow-ups: the admin thank-you backfill shows the preview
 *     counts, then a confirmation with those counts, and writes only after
 *     the confirmation; a changed count (409) writes nothing; the Needs review
 *     flag; an occasion task points to Celebrations; the MIS overdue split.
 *   - Celebrations: call history and remarks, a new remark never replaces an
 *     earlier one (the status change sends no remark), do-not-contact rows
 *     have no tap-to-call and no call statuses, the drawer's dirty guard.
 *     Log another attempt (U269): each call shows "Called at · … IST"; an
 *     attempt with an unchanged status still sends attemptedAt (default now)
 *     and a request key of 16-100 [A-Za-z0-9_-]; a failed save is retried
 *     with the SAME key and time, and the next attempt gets a new key; a call
 *     time more than 24 hours back is refused in the form; a call that reached
 *     the customer offers the occasion answer list (standard plus the admin's
 *     active occasion additions, from the follow-ups filter options) and Do
 *     not contact needs a reason.
 *   - Scheme Calling (the screen of the owner's request of 2-Oct-2026): the
 *     call result and the customer's answer as one-tap choice buttons with
 *     nothing pre-selected, the Do not contact answer needs a reason,
 *     restricted rows cannot be called, a callback carried from last month,
 *     the in-app leave guard, and a callback link that opens Call status =
 *     Callbacks due on the one register route (U273). After a save the card
 *     closes and the row shows its new badge; a second save is based on the
 *     first; an unsaved note survives a tab switch, a failed save and a
 *     conflict, and every way of dropping it asks first, a date picked in
 *     the Draw date calendar (owner request 4-Oct-2026) included. Opening the
 *     page reads the list and the filter options only; the list request asks
 *     for the draw dates that calendar marks.
 *   - Pearl colours (U277): the Scheme Calling customer-focus banner uses the
 *     Banner's info tokens and the call form is a line-bordered surface
 *     panel (canvas '.step'), not the emerald tint.
 *
 * Writes: answerLiveEvents answers only POST /api/events/ticket. The only
 * other writes allowed are the three under test (POST
 * /crm/follow-ups/thank-you/backfill, PATCH /crm/celebrations, POST
 * /crm/scheme-calling/:id/calls); every other non-GET is recorded in
 * unexpectedWrites and fails the run. window.confirm is counted and must stay
 * at 0.
 *
 * Run from the repo root against a local Vite server (never port 5174):
 *   SUNAAR_QA_NODE_MODULES=<dir with playwright> SUNAAR_QA_BASE=http://127.0.0.1:5401 \
 *     node web/test/scheme-calling-celebrations.browser.mjs
 * Evidence goes to SUNAAR_QA_EVIDENCE_DIR, else the canonical evidence folder. */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents, liveEventsStats } from './helpers/liveEvents.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { assertOneLineLabels } from './helpers/label-lines.mjs';
import { DIALOG_CHECKS, sweepPhoneAll } from './helpers/phone-sweep-all.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { account, callSheetBody, istDay, listBody, summaryBody } from './scheme-calling-mock.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5401';
const output = evidenceDir();
clearStaleFailure(output, 'scheme-calling-celebrations-failure.png');

const report = { fixtureOnly: true, checks: [], pageErrors: [], writes: [], unexpectedWrites: [], blockedExternal: [], schemeListRequests: [], schemeOptionReads: 0, phoneLayout: [] };
const admin = { id: 1, sub: 1, role: 'super_admin', account_type: 'admin', full_name: 'QA Admin', branch_ids: [] };
const empty = { rows: [], total: 0, pages: 0, page: 1, perPage: 15 };
const envelope = (rows) => ({ rows, total: rows.length, pages: rows.length ? 1 : 0, page: 1, perPage: 15 });
/* istDay is the mock's: "today" is read once for the whole run, and a run
   that would cross midnight in India waits for the new day before it starts. */
const month = istDay().slice(0, 7);
const previousMonth = (() => { const [y, m] = month.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; })();
const noRestriction = { restriction: 'unknown', restricted: false, reason: null, source: null, updated_at: null, updated_by_name: null, storage: 'configured' };
const restricted = { restriction: 'do_not_contact', restricted: true, reason: 'Asked to stop calls', source: 'follow_up_action', updated_at: '2026-09-10T05:00:00Z', updated_by_name: 'QA Agent', storage: 'configured' };

/* ─── Follow-ups data ─── */
const followTask = (overrides = {}) => ({ id: '1', customer_id: '55', unique_customer_id: '999/00001', customer_code: '00001', customer_name: 'Synthetic Thank-you Customer',
    branch_id: 999, branch_code: 'QA', mobile: '0000000000', reason: 'Thank-you call: purchase', due_at: '2099-01-01T04:30:00Z', task_state: 'open',
    assigned_employee_id: null, assignee_name: null, version: 1, workflow: 'thank_you_purchase', source_type: 'sale', source_ref: '2026/999/000001',
    attempt_count: 0, last_outcome: null, other_active_tasks: 0, claim_active: false, overdue: false, needs_review: true, contact_restriction: noRestriction,
    contact_masked: false, customer_profile_access: true, ...overrides });
const occasionTask = followTask({ id: '2', workflow: 'occasion', source_type: 'occasion', source_ref: `${month}-01`, reason: 'Birthday call for 01', needs_review: false, task_state: 'completed' });
const preview = (candidates) => ({
    status: 'ready', reason: null, go_live: '2026-09-01', activated_on: '2026-09-05', automatic_from: '2026-09-05', generated_through: istDay(-1),
    recorded_gaps: [{ from: '2026-09-01', to: '2026-09-04', reason: 'before_activation', pending_events: 0, detected_on: '2026-09-05', recorded_at: '2026-09-05T00:00:00Z' }],
    range: { from: istDay(-1), to: istDay(-1), days: 1 },
    totals: { candidates, already_tasked: 1, excluded: { not_qualifying: 0, unlinked: 2, ambiguous: 0, before_go_live: 0, not_yet_authoritative: 0, restricted: 0 },
        unassigned: 1, overdue_on_creation: 0, by_source: { sale: candidates, kitty_account: 0 } },
    showrooms: [{ branch_id: 999, code: 'QA', name: 'Synthetic showroom', coverage: true, coverage_state: 'observed_source', observed_events: candidates + 3, candidates, already_tasked: 1,
        excluded: { not_qualifying: 0, unlinked: 2, ambiguous: 0, before_go_live: 0, not_yet_authoritative: 0, restricted: 0 } },
    { branch_id: 998, code: 'QB', name: 'Quiet showroom', coverage: false, coverage_state: 'no_observed_source', observed_events: null, candidates: null, already_tasked: null, excluded: null }],
    rows: Array.from({ length: candidates }, (_, index) => ({ workflow: 'thank_you_purchase', source_type: 'sale', source_ref: `2026/999/00000${index + 2}`,
        source_event_key: `sale:2026/999/00000${index + 2}`, source_label: `Invoice 00000${index + 2}`, branch_id: 999, branch_code: 'QA', event_date: istDay(-1),
        customer_code: `0000${index + 2}`, customer_name: `Backfill Customer ${index + 1}`, assignee_name: index ? 'QA Agent' : null, due_at: '2099-01-02T18:30:00Z', overdue_on_creation: false })),
    total: candidates, page: 1, perPage: 15, pages: 1, timezone: 'Asia/Kolkata', policy: {},
});
let previewCandidates = 3;
let backfillConflict = false;
/* A preview the server refuses (400) with its own reason. */
let previewRefusal = null;
let previewRequests = 0;

/* ─── Celebrations data ─── */
const celebrationRow = (overrides = {}) => ({ branch_id: 999, customer_id: '00001', customer_name: 'Synthetic Birthday Customer', mobile: '9000000001',
    rso_emp_code: 123, rso_name: 'QA RSO', rso_name_raw: 'QA RSO-123', showroom_code: 'QA', celebration_date: `${month}-01`, celebration_md: '01',
    occasions: [{ type: 'birthday', turning: 36, date: '01', year_known: true, corrected: false }], birthday: '1990-09-01', anniversary: null,
    birthday_year_known: true, anniversary_year_known: null, birthday_corrected: false, anniversary_corrected: false, birthday_sp: '1990-09-01', anniversary_sp: null,
    celebration_id: '11', call_status: 'no_answer', celebrated: false, has_photo: false, notes: 'Rang twice, no answer', wished_by_name: 'QA Agent', wished_at: null,
    contact_masked: false, contact_restriction: noRestriction, occasion_task_id: '2', call_history_total: 2, call_attempts: 2,
    call_history: [
        { id: '6', event_type: 'occasion_call_logged', created_at: '2026-09-01T06:00:00Z', actor_name: 'QA Agent', remark: 'Rang twice, no answer', call_status: 'no_answer', attempt_at: '2026-09-01T05:30:00Z', entered_at: '2026-09-01T06:00:00Z' },
        { id: '5', event_type: 'occasion_call_logged', created_at: '2026-09-01T04:00:00Z', actor_name: 'QA Agent', remark: 'First try, busy line', call_status: 'no_answer', attempt_at: '2026-09-01T04:00:00Z', entered_at: '2026-09-01T04:00:00Z' },
    ], ...overrides });
let celebrationRows = [];
/* PATCH /crm/celebrations answers 500 this many times first (retry check). */
let celebrationPatchFailures = 0;
/* The follow-ups filter options' call-answer list: standard answers, an
   admin addition for occasion calls, a retired addition and an addition for
   another workflow (the last two must not be offered on a celebration). */
const STANDARD_DISPOSITIONS = [
    ['satisfied', 'Satisfied'], ['interested_in_more', 'Interested in more'], ['callback_requested', 'Callback requested'],
    ['visiting_showroom', 'Visiting showroom'], ['kitty_payment_promised', 'Kitty payment promised'], ['issue_reported', 'Issue reported'],
    ['not_interested', 'Not interested'], ['do_not_contact', 'Do not contact'],
].map(([value, label]) => ({ value, label, active: true, standard: true }));
const CELEBRATION_DISPOSITIONS = [
    ...STANDARD_DISPOSITIONS,
    { value: 'gift_delivered', label: 'Gift delivered', active: true, workflows: ['occasion'], standard: false },
    { value: 'old_answer', label: 'Old answer (retired)', active: false, workflows: null, standard: false },
    { value: 'scheme_only_answer', label: 'Scheme only answer', active: true, workflows: ['scheme_calling'], standard: false },
];
let followUpDispositions = [];
/* The IST wall clock at minute precision, as a datetime-local field holds it. */
const istInput = (ms) => new Date(ms + 330 * 60_000).toISOString().slice(0, 16);
const celebrationWrites = () => report.writes.filter((write) => write.endpoint === '/crm/celebrations');

/* ─── Scheme calling data ─── */
/* This month's register: four pending accounts at one showroom, the last of
   them already tried once (no answer). The mock keeps what the page saves
   (schemeSaved, by task id), so the list and the call sheet it serves
   afterwards carry the saved call, as the server's do. */
const SCHEME_ACCOUNTS = [
    account({ task_id: 41, customer_id: '00041', customer_name: 'Synthetic Scheme Customer', mobile: '9000000041', account_number: '1041' }),
    account({ task_id: 42, customer_id: '00042', customer_name: 'Restricted Scheme Customer', mobile: '9000000042', account_number: '1042', contact_restriction: restricted }),
    account({ task_id: 43, customer_id: '00043', customer_name: 'Carried Promise Customer', mobile: '9000000043', account_number: '1043', carried_call_status: 'payment_promised',
        carried_follow_up_date: istDay(), carried_remark: 'Will pay on the promised day', carried_from_cycle: previousMonth }),
    account({ task_id: 44, customer_id: '00044', customer_name: 'Retry Scheme Customer', mobile: '9000000044', account_number: '1044', call_status: 'no_answer',
        call_result: 'no_answer', latest_event_id: 90, last_called_by: 'QA Agent', last_called_at: `${istDay(-1)}T11:00:00+05:30` }),
];
/* How many accounts the list serves per page (the server's page is 50). */
let schemePerPage = 50;
const schemeSaved = new Map();
const schemeEvents = [];
const schemeRows = () => SCHEME_ACCOUNTS.map((row) => ({ ...row, ...(schemeSaved.get(row.task_id) || {}) }));
let schemeEventId = 100;
/* What the next POST …/calls answers: 'save' (201), 'fail' (500, once) or
   'conflict' (409: another agent saved first; that call is then the task's latest). */
let schemeSaveMode = 'save';
/* The server's own record of a call: Switched off is stored as no answer and
   Do not contact as refused, each with the call result and outcome beside it. */
const recordSchemeEvent = (taskId, fields) => {
    schemeEventId += 1;
    const row = SCHEME_ACCOUNTS.find((item) => item.task_id === taskId);
    const event = { event_id: schemeEventId, task_id: taskId, account_number: row.account_number, follow_up_date: null, remark: null, customer_outcome: null,
        created_at: new Date().toISOString(), ...fields };
    schemeEvents.push(event);
    /* Once this month has a call the server no longer sends the promise carried from last month. */
    schemeSaved.set(taskId, { ...(schemeSaved.get(taskId) || {}), call_status: event.call_status, call_result: event.call_result, customer_outcome: event.customer_outcome,
        remark: event.remark, follow_up_date: event.follow_up_date, latest_event_id: event.event_id, last_called_at: event.created_at, last_called_by: event.actor_name,
        carried_call_status: null, carried_follow_up_date: null, carried_remark: null, carried_from_cycle: null,
        ...(event.customer_outcome === 'do_not_contact' ? { contact_restriction: { ...restricted, reason: event.remark } } : {}) });
    return event;
};

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
try {
    const context = await browser.newContext();
    await context.addInitScript((sessionValue) => {
        localStorage.setItem('sunaar.token', 'isolated-scheme-calling-celebrations-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(sessionValue));
        window.__confirmCalls = 0;
        window.confirm = () => { window.__confirmCalls += 1; return false; };
    }, admin);
    await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/api')) {
            if (url.origin === new URL(base).origin) return route.continue();
            report.blockedExternal.push(url.origin); return route.abort();
        }
        const live = answerLiveEvents(route); if (live) return live;
        const endpoint = url.pathname.slice(4);
        const method = request.method();
        if (method !== 'GET' && method !== 'HEAD') {
            const body = request.postDataJSON?.() ?? null;
            if (endpoint === '/crm/follow-ups/thank-you/backfill' && method === 'POST') {
                report.writes.push({ endpoint, body });
                if (backfillConflict) {
                    return route.fulfill({ status: 409, json: { message: 'The candidates changed since the preview.', code: 'candidate_count_changed', candidate_count: 4, expected_candidate_count: body.expectedCandidateCount } });
                }
                return route.fulfill({ status: 201, json: { status: 'generated', candidates: body.expectedCandidateCount, inserted: body.expectedCandidateCount, unassigned: 1,
                    overdue_on_creation: 0, not_yet_authoritative: 0, by_source: { sale: body.expectedCandidateCount, kitty_account: 0 }, resolved_gaps: [{ from: '2026-09-01', to: '2026-09-04', reason: 'before_activation' }], replayed: false } });
            }
            if (endpoint === '/crm/celebrations' && method === 'PATCH') {
                report.writes.push({ endpoint, body });
                if (celebrationPatchFailures > 0) {
                    celebrationPatchFailures -= 1;
                    return route.fulfill({ status: 500, json: { message: 'Celebrations request failed.' } });
                }
                return route.fulfill({ status: 200, json: { id: '11', call_status: body.call_status, celebrated: body.celebrated, notes: body.notes,
                    history: { recorded: true, replayed: false }, ...(body.disposition === 'do_not_contact' ? { contact_restriction_changed: true } : {}) } });
            }
            const schemeCall = /^\/crm\/scheme-calling\/(\d+)\/calls$/.exec(endpoint);
            if (schemeCall && method === 'POST') {
                report.writes.push({ endpoint, body });
                const taskId = Number(schemeCall[1]);
                const mode = schemeSaveMode;
                schemeSaveMode = 'save';
                if (mode === 'fail') return route.fulfill({ status: 500, json: { message: 'Scheme calling request failed.' } });
                if (mode === 'conflict') {
                    const theirs = recordSchemeEvent(taskId, { call_status: 'busy', call_result: 'busy', actor_name: 'Other Agent' });
                    return route.fulfill({ status: 409, json: { message: 'This account has a newer call.', code: 'stale_call_state', latest_event: theirs } });
                }
                const saved = recordSchemeEvent(taskId, {
                    call_status: body.status === 'switched_off' ? 'no_answer' : body.status === 'do_not_contact' ? 'refused' : body.status,
                    call_result: body.callResult ?? null, customer_outcome: body.customerOutcome ?? null, remark: body.remark ?? null,
                    follow_up_date: body.followUpDate ?? null, actor_name: 'QA Admin',
                });
                return route.fulfill({ status: 201, json: { event: saved, task: { ...saved, latest_event_id: saved.event_id, last_called_at: saved.created_at, last_called_by: 'QA Admin' },
                    replayed: false, ...(body.status === 'do_not_contact' ? { contact_restriction_changed: true } : {}) } });
            }
            report.unexpectedWrites.push({ method, endpoint });
            return route.fulfill({ status: 405, json: { message: 'Synthetic fixture refuses unexpected writes' } });
        }
        /* Every read under the register route except the filter options and an
           opened account's call sheet, so the run can prove that the callback
           link is served by the register route (U273), that opening the page
           reads nothing else (the summary waits for its tab) and that the old
           account-profile route is never read. */
        if (endpoint.startsWith('/crm/scheme-calling') && endpoint !== '/crm/scheme-calling/filter-options'
            && !/^\/crm\/scheme-calling\/\d+\/calls$/.test(endpoint)) {
            report.schemeListRequests.push({ endpoint, ...Object.fromEntries(url.searchParams) });
        }
        let data = empty;
        if (endpoint === '/auth/me') data = { user: admin };
        if (endpoint === '/crm/follow-ups/filter-options') {
            data = { showrooms: [{ branch_id: 999, code: 'QA', name: 'Synthetic showroom' }, { branch_id: 998, code: 'QB', name: 'Quiet showroom' }], assignees: [], assignee_filter: true,
                bill_references: true, workflows: ['manual_follow_up', 'occasion', 'thank_you_purchase'], outcomes: ['interested', 'no_answer'], dispositions: followUpDispositions, next_actions: [],
                source_types: ['manual'], claim_lease_minutes: 30, attempt_backdate_hours: 24, contact_eligibility: ['all'], contact_actions: { can_set: true, can_clear: true }, timezone: 'Asia/Kolkata' };
        }
        if (endpoint === '/crm/follow-ups') data = { ...envelope([followTask(), occasionTask]), contact_eligibility: 'all', contact_eligibility_default: true, contact_restricted_skipped: null };
        if (endpoint === '/crm/follow-ups/2') {
            data = { task: occasionTask, history: [{ id: '9', event_type: 'occasion_call_logged', actor_name: 'QA Agent', created_at: '2026-09-01T06:00:00Z', business_outcome: 'no_answer',
                remark: 'Rang twice, no answer', attempt_at: '2026-09-01T05:30:00Z', before_state: null, after_state: { task_state: 'in_progress', celebration: { call_status: 'no_answer', celebrated: false } } }],
            total: 1, page: 1, perPage: 15, pages: 1, context: { other_active_tasks: [], recent_customer_calls: [], recent_scheme_calls: [], kitty_accounts: [], bill_context: null, bill_context_reason: 'restricted',
                recent_bills: null, recent_bills_reason: 'restricted', occasions: [], source: { type: 'occasion', ref: `${month}-01` }, unavailable: [] },
            dispositions: [], disposition_labels: [], next_actions: [], managed_by: 'celebrations', contact_actions: { can_set: true, can_clear: true }, claim_lease_minutes: 30 };
        }
        if (endpoint === '/crm/follow-ups/1') {
            data = { task: followTask(), history: [], total: 0, page: 1, perPage: 15, pages: 0, context: { other_active_tasks: [], recent_customer_calls: [], recent_scheme_calls: [], kitty_accounts: [],
                bill_context: null, bill_context_reason: 'restricted', recent_bills: null, recent_bills_reason: 'restricted', occasions: [], source: { type: 'sale', ref: null, reason: 'restricted' }, unavailable: [] },
            dispositions: [], disposition_labels: [], next_actions: [], managed_by: 'follow_ups', source_review: { event_type: 'source_review_required', reason: 'Needs review: the source bill was fully returned.', created_at: '2026-09-16T00:30:00Z' },
            contact_actions: { can_set: true, can_clear: true }, claim_lease_minutes: 30 };
        }
        if (endpoint === '/crm/follow-ups/thank-you/preview') {
            previewRequests += 1;
            if (previewRefusal) return route.fulfill({ status: 400, json: { message: previewRefusal, field: 'to' } });
            data = preview(previewCandidates);
        }
        if (endpoint === '/crm/follow-ups/mis') {
            data = { range: { from: `${month}-01`, to: istDay() }, tasks_created: 4, tasks_assigned: 1, tasks_completed: 1, open_active: 6, active_overdue_now: 5, active_overdue_contactable: 3,
                active_overdue_restricted: 2, attempts: 3, unique_customers_contacted: 2, connected_calls: null, connected_calls_basis: 'manual_logging_only', outcomes: {}, agents: [],
                workflows: [
                    { workflow: 'manual_follow_up', tasks_counted: true, tasks_created: 4, tasks_completed: 1, open_active: 6, overdue: 5, attempts: 1, unique_customers: 1 },
                    { workflow: 'occasion', tasks_counted: false, tasks_created: 0, tasks_completed: 0, open_active: 0, overdue: 0, attempts: 2, unique_customers: 1 },
                ],
                thank_you_sla: null, scheme_calls: null, callbacks_scheduled: 0, callbacks_completed_on_time: 0, completed_in_period: 1 };
        }
        if (endpoint === '/crm/celebrations') data = { rows: celebrationRows, total: celebrationRows.length, page: 1, perPage: 15, year: Number(month.slice(0, 4)),
            kpis: { total: celebrationRows.length, wished: 0, celebrated: 0, pending: 0 } };
        if (endpoint === '/crm/celebrations/filter-options') data = { showrooms: [{ branch_id: 999, showroom_code: 'QA' }], rsos: [], hasUnassigned: false };
        if (endpoint === '/crm/celebrations/issues') data = { ...empty, totals: { affected: 0, flagged: 0, corrected: 0 }, byShowroom: [], byRso: [] };
        if (endpoint === '/crm/celebrations/report') data = { total: 0, byShowroom: [], byRso: [] };
        if (endpoint === '/crm/scheme-calling/filter-options') {
            report.schemeOptionReads += 1;
            data = { cycleMonth: month, showrooms: [{ branch_id: 901, showroom_code: 'CHK', name: 'Chowk', coverage_state: 'covered' }],
                rsos: [{ branch_id: 901, showroom_code: 'CHK', rso_emp_code: 153, rso_name: 'Asha Verma' }], cycles: [month], callStatuses: [], dueStatuses: [], callbackStatuses: ['due_today', 'overdue'] };
        }
        if (endpoint === '/crm/scheme-calling') data = listBody(schemeRows(), url.searchParams, { perPage: schemePerPage });
        if (endpoint === '/crm/scheme-calling/summary') data = summaryBody('all');
        const schemeSheet = /^\/crm\/scheme-calling\/(\d+)\/calls$/.exec(endpoint);
        if (schemeSheet) {
            const task = schemeRows().find((item) => item.task_id === Number(schemeSheet[1]));
            data = callSheetBody(task, { call_history: schemeEvents.filter((event) => event.task_id === task.task_id) });
        }
        return route.fulfill({ status: 200, json: data });
    });
    const page = await context.newPage();
    /* A cold dev server transforms each lazy page on its first visit, and a
       dependency re-optimisation by another server on the shared web/ folder
       can stall it; under load that outlasts a 15 s wait. */
    page.setDefaultTimeout(30_000);
    page.setDefaultNavigationTimeout(60_000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));
    const main = () => page.locator('#main-content');
    const noOverflow = async (label) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label);
    /* Compares an element's computed colour with a theme token resolved in the
       same place (a probe beside it), and proves it is not the emerald tint. */
    const assertTokenColours = async (locator, label, pairs) => {
        for (const [property, token] of pairs) {
            const colours = await locator.evaluate((element, [prop, name]) => {
                const resolve = (value) => {
                    const probe = document.createElement('span');
                    if (prop.startsWith('border')) probe.style.setProperty('border-style', 'solid');
                    probe.style.setProperty(prop, value);
                    element.parentElement.appendChild(probe);
                    const resolved = getComputedStyle(probe).getPropertyValue(prop);
                    probe.remove();
                    return resolved;
                };
                return {
                    actual: getComputedStyle(element).getPropertyValue(prop),
                    expected: resolve(`var(${name})`),
                };
            }, [property, token]);
            assert.equal(colours.actual, colours.expected, `${label}: ${property} must be var(${token})`);
            // Retired: pre-batch-18 design (not the emerald --color-primary-* tint; those tokens no longer exist).
            report.checks.push({ [`${label} ${property}`]: colours.actual });
        }
    };
    /* The anvatrix DateField is a read-only input that opens a month picker;
       a user picks the day there (it cannot be typed). A day the calendar
       marks (a draw date of Scheme Calling) is named in full with what it
       holds, "12 Oct 2026, 4 accounts": with `mark` the day is found by that
       name. */
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const pickDate = async (field, ymd, mark = null) => {
        const [year, monthNo, day] = ymd.split('-').map(Number);
        await field.click();
        const pop = page.locator('.ax-dp-head').last().locator('..');
        await pop.waitFor();
        for (let step = 0; step < 60; step++) {
            const [shownMonth, shownYear] = (await pop.locator('.ax-dp-switch').innerText()).trim().split(/\s+/);
            const delta = (year - Number(shownYear)) * 12 + (monthNo - 1 - MONTHS.indexOf(shownMonth));
            if (delta === 0) break;
            await pop.getByRole('button', { name: delta < 0 ? 'Previous month' : 'Next month', exact: true }).click();
        }
        const days = pop.locator('.ax-dp-day:not([data-outside])');
        await (mark
            ? days.and(page.getByRole('button', { name: `${day} ${MONTHS[monthNo - 1]} ${year}, ${mark}`, exact: true }))
            : days.getByText(String(day), { exact: true })).click();
        await pop.waitFor({ state: 'detached' });
    };
    const choose = async (scope, label, option) => {
        await scope.getByRole('combobox', { name: label, exact: true }).click();
        await page.getByRole('option', { name: option, exact: true }).click();
    };

    /* ═══ Customer Follow-ups ═══ */
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/crm/follow-ups`);
        await main().getByText('Synthetic Thank-you Customer').first().waitFor();
        assert.ok(await main().getByText('Needs review', { exact: true }).first().isVisible(), 'the Needs review flag shows on the row');
        await noOverflow(`follow-ups overflow ${width}`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/crm/follow-ups`);
    await main().getByText('Synthetic Thank-you Customer').first().waitFor();
    /* The backfill: preview, counts, confirmation, then the write. */
    await page.getByRole('button', { name: 'Thank-you backfill', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: 'Thank-you Backfill', exact: true });
    await drawer.waitFor();
    const create = drawer.getByRole('button', { name: /^Create \d+ thank-you tasks?$/ });
    assert.equal(await create.isDisabled(), true, 'nothing can be created before a preview');
    const fromPicker = drawer.getByLabel('From · IST', { exact: true }).filter({ visible: true });
    await pickDate(fromPicker, istDay(-41));
    await drawer.getByRole('button', { name: 'Preview backfill', exact: true }).click();
    await drawer.getByText('Choose a range of up to 31 days.').waitFor();
    assert.equal(previewRequests, 0, 'a range over the server cap is refused before any request');
    await pickDate(fromPicker, istDay(-1));
    await drawer.getByRole('button', { name: 'Preview backfill', exact: true }).click();
    /* The preview is its own "Preview" section now, the would-be tasks listed as cards. */
    await drawer.getByRole('region', { name: 'Preview', exact: true }).waitFor();
    await drawer.getByText('Backfill Customer 3', { exact: true }).first().waitFor({ state: 'attached' });
    const drawerText = await drawer.innerText();
    assert.match(drawerText, /To create\s+3/i);
    assert.match(drawerText, /Already have a task\s+1/i);
    assert.match(drawerText, /Excluded\s+2/i);
    assert.match(drawerText, /Bill not linked to a customer: 2/);
    assert.match(drawerText, /No data/, 'a showroom with no observed source reads No data, not zero');
    assert.match(drawerText, /Before thank-you calls were switched on/, 'the recorded gap is listed');
    assert.match(drawerText, /A gap closes only through a backfill of all showrooms/);
    assert.equal(report.writes.length, 0, 'the preview writes nothing');
    await drawer.getByRole('button', { name: 'Create 3 thank-you tasks', exact: true }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Create Thank-you Tasks?', exact: true });
    await confirm.waitFor();
    const confirmText = await confirm.innerText();
    assert.match(confirmText, /Create 3 thank-you tasks for .+ across all active showrooms\?/);
    assert.match(confirmText, /1 already have a task and 2 are excluded/);
    assert.equal(report.writes.length, 0, 'the confirmation shows the preview counts before any write');
    await page.screenshot({ path: path.join(output, 'scheme-calling-celebrations-backfill-confirm-1440.png'), fullPage: false });
    await confirm.getByRole('button', { name: 'Create 3 tasks', exact: true }).click();
    await drawer.getByText('Backfill complete.').waitFor();
    assert.equal(report.writes.length, 1);
    const sent = report.writes[0].body;
    assert.equal(sent.expectedCandidateCount, 3);
    assert.match(sent.requestKey, /^[A-Za-z0-9_-]{16,100}$/);
    assert.deepEqual([sent.from, sent.to], [istDay(-1), istDay(-1)]);
    assert.match(await drawer.innerText(), /3 tasks created of 3 candidates/);
    assert.match(await drawer.innerText(), /Closed gap/);
    await drawer.getByRole('button', { name: 'Close', exact: true }).first().click();
    await drawer.waitFor({ state: 'hidden' });
    /* A count that moved since the preview is refused and nothing is created. */
    backfillConflict = true; previewCandidates = 2;
    await page.getByRole('button', { name: 'Thank-you backfill', exact: true }).click();
    await drawer.waitFor();
    await drawer.getByRole('button', { name: 'Preview backfill', exact: true }).click();
    await drawer.getByRole('button', { name: 'Create 2 thank-you tasks', exact: true }).click();
    await page.getByRole('alertdialog', { name: 'Create Thank-you Tasks?', exact: true }).getByRole('button', { name: 'Create 2 tasks', exact: true }).click();
    await drawer.getByText(/The candidates changed since the preview/).waitFor();
    assert.equal(report.writes.length, 2);
    report.checks.push({ backfillPreviewBeforeWrite: 'pass', backfillConfirmCounts: 'pass', backfillConflict: 'pass' });
    await page.keyboard.press('Escape');
    const discardBackfill = page.getByRole('alertdialog', { name: 'Close Without Running?', exact: true });
    await discardBackfill.waitFor();
    assert.match(await discardBackfill.innerText(), /The backfill has not been run\. Nothing has been created\./);
    await discardBackfill.getByRole('button', { name: 'Close without running', exact: true }).click();
    await drawer.waitFor({ state: 'hidden' });
    backfillConflict = false; previewCandidates = 3;
    /* A preview the server refuses shows the server's reason, not a generic load failure. */
    previewRefusal = 'Choose a range of up to 31 days.';
    await page.getByRole('button', { name: 'Thank-you backfill', exact: true }).click();
    await drawer.waitFor();
    /* A range not previewed before, so no cached preview stands in for the answer. */
    await pickDate(drawer.getByLabel('From · IST', { exact: true }).filter({ visible: true }), istDay(-3));
    await drawer.getByRole('button', { name: 'Preview backfill', exact: true }).click();
    await drawer.getByText('Choose a range of up to 31 days.').waitFor();
    assert.equal(await drawer.getByText('The preview could not load.').count(), 0);
    await page.keyboard.press('Escape');
    await page.getByRole('alertdialog', { name: 'Close Without Running?', exact: true }).getByRole('button', { name: 'Close without running', exact: true }).click();
    await drawer.waitFor({ state: 'hidden' });
    previewRefusal = null;
    report.checks.push({ backfillRangeCap: 'pass', backfillServerRefusal: 'pass', backfillDiscardCopy: 'pass' });

    /* An occasion task is worked on the Celebrations register. The queue is
       a listbox of tasks; the chosen one opens in the Call panel beside it. */
    const queueTask = () => main().getByRole('listbox', { name: 'Follow-up queue', exact: true }).getByRole('option').filter({ hasText: 'Synthetic Thank-you Customer' });
    await queueTask().nth(1).click();
    await main().getByText(/Calls are logged on the Celebrations register/).waitFor();
    await main().getByText(/is kept as history, so it reads Completed whatever the call status/).waitFor();
    assert.ok(await main().getByRole('link', { name: 'Open Celebrations', exact: true }).isVisible());
    await main().getByText('Celebration: Not recorded → No answer').first().waitFor();
    const actionBox = main().getByRole('combobox', { name: 'More actions', exact: true });
    await actionBox.click();
    assert.equal(await page.getByRole('option', { name: 'Log a call', exact: true }).count(), 0, 'no follow-up call on an occasion task');
    await page.keyboard.press('Escape');
    /* The thank-you task explains its review. */
    await queueTask().first().click();
    await main().getByText(/Needs review: the source bill was fully returned\./).waitFor();
    report.checks.push({ needsReviewFlag: 'pass', occasionTaskOnRegister: 'pass' });

    /* MIS: overdue split. */
    await page.getByRole('tab', { name: 'Follow-up MIS', exact: true }).click();
    await main().getByText('3 to call · 2 do not contact, not in the overdue list').waitFor();
    await main().getByText('Calls only · worked on Celebrations').first().waitFor();
    const occasionQueue = main().getByRole('row').filter({ hasText: 'Calls only · worked on Celebrations' });
    if (await occasionQueue.count()) {
        const cells = (await occasionQueue.first().innerText()).split(/\t|\n/).map((cell) => cell.trim()).filter(Boolean);
        assert.equal(cells.filter((cell) => cell === '—').length, 4, 'task figures read — on the occasion row');
        assert.equal(cells.at(-1), '2', 'its attempts still count');
    }
    await main().getByText(/Task figures leave out celebration days/).waitFor();
    report.checks.push({ misOverdueSplit: 'pass', misOccasionRowCallsOnly: 'pass' });

    /* ═══ Celebrations ═══ */
    /* Set before the register loads: its answer list is cached with the page. */
    followUpDispositions = CELEBRATION_DISPOSITIONS;
    celebrationRows = [
        celebrationRow(),
        celebrationRow({ customer_id: '00002', customer_name: 'Restricted Birthday Customer', mobile: '9000000002', call_status: 'pending', notes: null,
            contact_restriction: restricted, call_history: [], call_history_total: 0, call_attempts: 0, occasion_task_id: null, celebration_id: null }),
    ];
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/crm/celebrations`);
        await main().getByText('Synthetic Birthday Customer').first().waitFor();
        await noOverflow(`celebrations overflow ${width}`);
        if (width === 360) await page.screenshot({ path: path.join(output, 'scheme-calling-celebrations-celebrations-360.png'), fullPage: true });
    }
    /* Register rows are RecordList cards: the call status, history and log
       buttons sit in the card body, and one card is open at a time. */
    const celebCard = (name) => main().locator('.ax-list-card').filter({ has: page.locator('.ax-list-title', { hasText: name }) }).first();
    const openCelebCard = async (name) => {
        const card = celebCard(name);
        if ((await card.getAttribute('data-open')) !== 'true') await card.locator('button.ax-list-head').click();
        await card.locator('.ax-list-body').waitFor();
        return card;
    };
    const statusBox = (name) => celebCard(name).getByRole('combobox', { name: 'Call status', exact: true });
    const telLinks = await main().locator('a[href^="tel:"]').evaluateAll((links) => links.map((link) => link.getAttribute('href')));
    assert.ok(telLinks.includes('tel:9000000001'), 'a contactable customer keeps tap-to-call');
    assert.equal(telLinks.includes('tel:9000000002'), false, 'a do-not-contact customer has no tap-to-call');
    await openCelebCard('Restricted Birthday Customer');
    assert.ok(await celebCard('Restricted Birthday Customer').getByText('Do not contact', { exact: true }).first().isVisible());
    const bodyText = await main().innerText();
    assert.match(bodyText, /Call · No answer · .+ · QA Agent · Rang twice, no answer/, 'the latest history entry shows under the status');
    await statusBox('Restricted Birthday Customer').click();
    const restrictedOptions = await page.getByRole('option').allInnerTexts();
    assert.deepEqual(restrictedOptions.map((text) => text.trim()).sort(), ['Pending', 'Skip'], 'a do-not-contact customer can only be marked Pending or Skip');
    await page.keyboard.press('Escape');
    await openCelebCard('Synthetic Birthday Customer');
    await statusBox('Synthetic Birthday Customer').click();
    await page.getByRole('option', { name: 'Wished', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.celeb-status-control').length > 0);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const statusWrite = report.writes.filter((write) => write.endpoint === '/crm/celebrations').at(-1);
    assert.deepEqual([statusWrite.body.call_status, statusWrite.body.notes], ['wished', null], 'a status change does not resend the earlier remark');
    await (await openCelebCard('Synthetic Birthday Customer')).getByRole('button', { name: 'History · 2 entries', exact: true }).click();
    const celebrate = page.getByRole('dialog', { name: 'Celebrate', exact: true });
    await celebrate.waitFor();
    const history = await celebrate.innerText();
    assert.match(history, /Rang twice, no answer/);
    assert.match(history, /First try, busy line/, 'earlier remarks stay in the history');
    assert.match(history, /Called at · \d{2} \S+ \d{2}:\d{2} IST|Called at · \d{2} \S+, \d{2}:\d{2} IST/, 'each call shows its own call time in IST');
    const notes = celebrate.getByLabel('Notes (optional)', { exact: true });
    assert.equal(await notes.inputValue(), '', 'a new remark starts empty; it is added, never replacing');
    await notes.fill('Wished on the second call; will visit Sunday');
    await celebrate.getByRole('button', { name: 'Cancel', exact: true }).click();
    const discard = page.getByRole('alertdialog', { name: 'Discard unsaved changes?', exact: true });
    await discard.getByRole('button', { name: 'Keep editing', exact: true }).click();
    assert.equal(await notes.inputValue(), 'Wished on the second call; will visit Sunday');
    await celebrate.getByRole('button', { name: 'Save', exact: true }).click();
    await celebrate.waitFor({ state: 'hidden' });
    const remarkWrite = report.writes.filter((write) => write.endpoint === '/crm/celebrations').at(-1);
    assert.equal(remarkWrite.body.notes, 'Wished on the second call; will visit Sunday');
    report.checks.push({ celebrationHistory: 'pass', remarkAppends: 'pass', restrictedNoTel: 'pass', drawerDirtyGuard: 'pass' });

    /* ═══ Celebrations · Log another attempt (U269) ═══ */
    const rowText = await main().innerText();
    assert.match(rowText, /Call · No answer · Called at · [^·]*11:00 IST · QA Agent/, 'the latest call shows "Called at · <time> IST" from attempt_at');
    const logButtons = main().getByRole('button', { name: /^Log (another attempt|a call)$/ });
    assert.equal(await logButtons.count(), 1, 'only the contactable row can log a call; the do-not-contact row cannot');
    const attemptDrawer = page.getByRole('dialog', { name: 'Log another attempt', exact: true });
    const logCall = attemptDrawer.getByRole('button', { name: 'Log call', exact: true });

    /* The form at 360: no overflow; an untouched form closes without a prompt. */
    await page.setViewportSize({ width: 360, height: 900 });
    await (await openCelebCard('Synthetic Birthday Customer')).getByRole('button', { name: 'Log another attempt', exact: true }).click();
    await attemptDrawer.waitFor();
    /* Let the slide-in transition finish before measuring and capturing. */
    await attemptDrawer.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)));
    await noOverflow('log attempt drawer overflow 360');
    const drawerBox = await attemptDrawer.boundingBox();
    assert.ok(drawerBox && drawerBox.x >= 0 && drawerBox.x + drawerBox.width <= 361, `the log attempt drawer fits 360: ${JSON.stringify(drawerBox)}`);
    await page.screenshot({ path: path.join(output, 'scheme-calling-celebrations-log-attempt-360.png'), fullPage: false });
    await page.keyboard.press('Escape');
    await attemptDrawer.waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 1440, height: 900 });

    /* 1. Same status again, default time: a failed save retries with the same
          request key and call time; the call is its own entry. */
    celebrationPatchFailures = 1;
    let before = celebrationWrites().length;
    await (await openCelebCard('Synthetic Birthday Customer')).getByRole('button', { name: 'Log another attempt', exact: true }).click();
    await attemptDrawer.waitFor();
    assert.equal(await attemptDrawer.getByRole('combobox', { name: 'Customer’s answer', exact: true }).count(), 0,
        'no answer list for a call that did not reach the customer');
    await logCall.click();
    await attemptDrawer.getByRole('alert').filter({ hasText: 'will not log the call twice' }).waitFor();
    assert.equal(await attemptDrawer.isVisible(), true, 'a failed save keeps the form open');
    await logCall.click();
    await attemptDrawer.waitFor({ state: 'hidden' });
    const [failedWrite, retryWrite] = celebrationWrites().slice(before);
    assert.ok(failedWrite && retryWrite, 'the failed save and its retry both reached the server');
    assert.equal(retryWrite.body.requestKey, failedWrite.body.requestKey, 'the retry reuses the attempt\'s request key');
    assert.equal(retryWrite.body.attemptedAt, failedWrite.body.attemptedAt, 'the retry resends the same call time');
    assert.match(retryWrite.body.requestKey, /^[A-Za-z0-9_-]{16,100}$/, 'the request key matches the server pattern');
    assert.equal(retryWrite.body.call_status, 'no_answer', 'an unchanged status is still sent as a call');
    const attemptedMs = Date.parse(retryWrite.body.attemptedAt);
    assert.ok(Number.isFinite(attemptedMs) && attemptedMs <= Date.now() && attemptedMs > Date.now() - 10 * 60_000, 'the call time defaults to now');
    assert.equal(retryWrite.body.disposition, null);
    assert.equal(retryWrite.body.notes, null);
    assert.deepEqual(Object.keys(retryWrite.body).sort(),
        ['attemptedAt', 'branchId', 'call_status', 'celebrated', 'celebrationDate', 'custId', 'disposition', 'notes', 'requestKey']);
    await page.getByText('Call logged.', { exact: true }).first().waitFor();
    const firstKey = retryWrite.body.requestKey;

    /* 2. Backdated beyond 24 hours is refused in the form; a reached call
          offers the occasion answers; Do not contact needs a reason. */
    before = celebrationWrites().length;
    await (await openCelebCard('Synthetic Birthday Customer')).getByRole('button', { name: 'Log another attempt', exact: true }).click();
    await attemptDrawer.waitFor();
    const calledAtField = attemptDrawer.getByLabel('Called at (IST)');
    await calledAtField.fill(istInput(Date.now() - 30 * 3_600_000));
    await logCall.click();
    await attemptDrawer.getByText('A call can be backdated by up to 24 hours.').waitFor();
    assert.equal(celebrationWrites().length, before, 'a call time past the 24-hour limit never reaches the server');
    const backdated = istInput(Date.now() - 2 * 3_600_000);
    await calledAtField.fill(backdated);
    await choose(attemptDrawer, 'Call result', 'Wished');
    await attemptDrawer.getByRole('combobox', { name: 'Customer’s answer', exact: true }).click();
    const answers = (await page.getByRole('option').allInnerTexts()).map((text) => text.trim());
    for (const expected of ['Satisfied', 'Do not contact', 'Gift delivered']) assert.ok(answers.includes(expected), `answer offered: ${expected}`);
    for (const hidden of ['Old answer (retired)', 'Scheme only answer']) assert.equal(answers.includes(hidden), false, `answer not offered: ${hidden}`);
    await page.getByRole('option', { name: 'Do not contact', exact: true }).click();
    await logCall.click();
    await attemptDrawer.getByText('Enter why the customer asked not to be contacted.').waitFor();
    assert.equal(celebrationWrites().length, before, 'Do not contact without a reason never reaches the server');
    await attemptDrawer.getByLabel('Reason for do not contact').fill('Asked us not to call on occasions');
    await logCall.click();
    await attemptDrawer.waitFor({ state: 'hidden' });
    const dncWrite = celebrationWrites().at(-1);
    assert.equal(celebrationWrites().length, before + 1, 'one write for the attempt');
    assert.deepEqual([dncWrite.body.call_status, dncWrite.body.disposition, dncWrite.body.notes],
        ['wished', 'do_not_contact', 'Asked us not to call on occasions']);
    assert.equal(dncWrite.body.attemptedAt, new Date(`${backdated}:00+05:30`).toISOString(), 'the IST call time is sent as that instant');
    assert.notEqual(dncWrite.body.requestKey, firstKey, 'a new attempt gets a new request key');
    await page.getByText('Call logged · customer marked do not contact.').first().waitFor();
    report.checks.push({ logAttemptCalledAt: 'pass', logAttemptRetryKey: 'pass', logAttemptBackdate24h: 'pass', logAttemptAnswers: 'pass', logAttemptDoNotContactReason: 'pass' });

    /* ═══ Scheme Calling ═══
       The screen of the owner's request of 2-Oct-2026: only this month's
       pending accounts, in calling order, the call form as one-tap choices,
       and the summary on tabs of the same page. Each check below that
       replaces one about the screen before that date says so. */
    const schemeReads = (endpoint = '/crm/scheme-calling') => report.schemeListRequests.filter((item) => item.endpoint === endpoint);
    const schemeWrites = (taskId) => report.writes.filter((write) => write.endpoint === `/crm/scheme-calling/${taskId}/calls`);
    /* A list row is a RecordList card; its head opens (and closes) the account. */
    const schemeCard = (name) => main().locator('.ax-list-card').filter({ has: page.locator('.ax-list-title', { hasText: name }) }).first();
    const schemeHead = (name) => schemeCard(name).locator('button.ax-list-head');
    const schemeBadge = async (name) => (await schemeCard(name).locator('.ax-list-head .ax-badge').textContent()).trim();
    const expandScheme = async (name) => {
        if ((await schemeHead(name).getAttribute('aria-expanded')) !== 'true') await schemeHead(name).click();
        const opened = schemeCard(name).locator('.scheme-call-profile');
        await opened.locator('.scheme-call-form').waitFor();
        return opened;
    };
    /* The call form is two groups of one-tap choice buttons (radio groups). */
    const pick = (scope, group, option) => scope.getByRole('radiogroup', { name: group, exact: true }).getByRole('radio', { name: option, exact: true }).click();
    const picked = (scope, group) => scope.getByRole('radiogroup', { name: group, exact: true }).getByRole('radio')
        .evaluateAll((radios) => radios.filter((radio) => radio.getAttribute('aria-checked') === 'true').map((radio) => radio.textContent.trim()));
    const schemeTab = async (name) => {
        const tab = page.getByRole('tab', { name, exact: true });
        await tab.click();
        assert.equal(await tab.getAttribute('aria-selected'), 'true', `the ${name} tab is selected`);
    };
    const schemeListLoaded = () => schemeHead('Carried Promise Customer').waitFor();
    const waitForSchemeRead = async (count, label) => {
        const deadline = Date.now() + 15_000;
        while (schemeReads().length <= count && Date.now() < deadline) await page.waitForTimeout(100);
        assert.ok(schemeReads().length > count, label);
        return schemeReads().at(-1);
    };

    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/crm/scheme-calling`);
        await main().getByText('Synthetic Scheme Customer').first().waitFor();
        await noOverflow(`scheme calling overflow ${width}`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    /* Opening the page reads the list and the filter options only: the
       summary waits for its tab, and no account is read until its card opens
       (the recorder would hold any other register route). The request names
       no month, and asks for the pending list in calling order. It names no
       draw date and asks for the draw dates of its list (withDrawDates), which
       the Draw date calendar marks: they come with the list, not from a
       route of their own. */
    report.schemeListRequests.length = 0;
    await page.goto(`${base}/crm/scheme-calling`);
    await schemeListLoaded();
    await page.waitForTimeout(1000);
    assert.deepEqual([...new Set(report.schemeListRequests.map((item) => item.endpoint))], ['/crm/scheme-calling'], 'no other register route is read on open');
    const firstRead = schemeReads().at(-1);
    assert.deepEqual([firstRead.dueStatus, firstRead.order, firstRead.queue, firstRead.callbackStatus, firstRead.cycleMonth], ['pending', 'queue', undefined, undefined, undefined],
        `the default list request: ${JSON.stringify(firstRead)}`);
    assert.deepEqual([firstRead.withDrawDates, firstRead.drawDate], ['1', undefined], `the default list request asks for the draw dates and names none: ${JSON.stringify(firstRead)}`);
    assert.equal(await page.evaluate(() => window.location.search), '', 'opening the page adds no query string');
    report.checks.push({ schemeOpenReadsListOnly: 'pass' });

    /* U277 Pearl colours. The "source refresh in progress" notice left the
       page with the owner's request of 2-Oct-2026, so the info colours are
       checked on the page's own info Banner: the customer focus handed over
       in location.state (Customer 360, the work queue). It lists every open
       account of that customer and leaves history.state as it was. */
    const focusState = { usr: { customerFocus: { customerId: '00041', branchId: 901 } }, key: 'fixture' };
    await page.evaluate((state) => window.history.replaceState(state, '', window.location.href), focusState);
    report.schemeListRequests.length = 0;
    await page.reload();
    const focusBanner = main().locator('.ax-banner.ax-banner-info').filter({ hasText: 'Showing every open account of customer 00041 at CHK, including accounts with nothing pending.' });
    await focusBanner.waitFor();
    await assertTokenColours(focusBanner, 'scheme focus banner', [
        /* anvatrix bundle.css: the info Banner is the brand-soft fill on the brand border. */
        ['background-color', '--brand-soft'],
        ['border-left-color', '--brand'],
    ]);
    await page.screenshot({ path: path.join(output, 'scheme-calling-celebrations-info-notice-1440.png'), fullPage: false });
    const focusRead = schemeReads().at(-1);
    assert.deepEqual([focusRead.customerId, focusRead.branchId, focusRead.dueStatus, focusRead.order], ['00041', '901', 'all', 'queue'], `the customer focus request: ${JSON.stringify(focusRead)}`);
    assert.deepEqual(await page.evaluate(() => window.history.state?.usr), focusState.usr, 'history.state is left as it is');
    assert.ok(page.url().endsWith('/crm/scheme-calling'), 'the focus adds no query string');
    assert.equal(await main().getByRole('group', { name: 'Applied filters', exact: true }).getByRole('button', { name: 'Remove Customer 00041 · CHK filter', exact: true }).count(), 1,
        'the focus is one chip');
    let focusReadsBefore = schemeReads().length;
    await focusBanner.getByRole('button', { name: 'Show all pending accounts', exact: true }).click();
    const unfocused = await waitForSchemeRead(focusReadsBefore, 'leaving the focus reads the pending list');
    assert.deepEqual([unfocused.customerId, unfocused.branchId, unfocused.dueStatus], [undefined, undefined, 'pending']);
    await schemeListLoaded();
    report.checks.push({ schemeFocusBannerPearl: 'pass', schemeCustomerFocus: 'pass' });

    /* U273, as the owner's request of 2-Oct-2026 changed it: a callback link
       (?callbackStatus=due_today or overdue) opens Call status = Callbacks
       due, read from the register route itself as queue=callback_due; no
       other register route is read. */
    for (const link of ['overdue', 'due_today']) {
        report.schemeListRequests.length = 0;
        await page.goto(`${base}/crm/scheme-calling?callbackStatus=${link}`);
        await schemeListLoaded();
        assert.ok(schemeReads().length > 0 && schemeReads().every((item) => item.queue === 'callback_due' && item.callbackStatus === undefined),
            `the ${link} callback link reads GET /crm/scheme-calling?queue=callback_due: ${JSON.stringify(report.schemeListRequests)}`);
        assert.deepEqual(report.schemeListRequests.filter((item) => item.endpoint !== '/crm/scheme-calling'), [], 'no other register route is read');
        assert.equal((await page.getByRole('combobox', { name: 'Call status', exact: true }).innerText()).trim(), 'Callbacks due');
        assert.equal(await main().locator('.ax-list-card').count(), 1, 'only the account whose callback is due');
    }
    /* ?dueStatus=pending is the default list; any other query value is ignored without an error. */
    for (const query of ['?dueStatus=pending', '?dueStatus=everything&callStatus=busy&tab=rsos']) {
        report.schemeListRequests.length = 0;
        await page.goto(`${base}/crm/scheme-calling${query}`);
        await schemeListLoaded();
        assert.ok(schemeReads().every((item) => item.dueStatus === 'pending' && item.queue === undefined && item.callStatus === undefined),
            `${query} opens the default list: ${JSON.stringify(report.schemeListRequests)}`);
        assert.equal(await page.getByRole('tab', { name: 'Calling list', exact: true }).getAttribute('aria-selected'), 'true');
    }
    report.checks.push({ schemeCallbackFilterOnRegisterRoute: 'pass', schemeUnknownQueryIgnored: 'pass' });

    await page.goto(`${base}/crm/scheme-calling`);
    await schemeListLoaded();
    /* The promise carried from last month is a payment promise, so its line
       says so, as its badge does (a carried callback reads "Callback … ·
       promised in …"; scheme-calling-context covers that one). */
    assert.match((await schemeCard('Carried Promise Customer').locator('.ax-list-head').innerText()).replace(/\s+/g, ' '),
        /Promised to pay \d{2}-[A-Z][a-z]{2}-20\d\d · from [A-Z][a-z]{2} 20\d\d/, 'a payment promise carried from last month is labelled as one');
    assert.match(await schemeBadge('Carried Promise Customer'), /^Promised \d{2}-[A-Z][a-z]{2} · due$/, 'the carried promise is due today');
    /* Restricted: no call, only a payment or a reset. The Call result group
       holds exactly one choice and Call is a disabled button with its reason. */
    assert.equal(await schemeBadge('Restricted Scheme Customer'), 'Do not contact');
    const restrictedProfile = await expandScheme('Restricted Scheme Customer');
    await restrictedProfile.getByText('Calls are off for this customer: Asked to stop calls. A payment at the showroom can still be recorded.').waitFor();
    assert.equal(await restrictedProfile.getByRole('button', { name: 'Call', exact: true }).isDisabled(), true);
    assert.equal(await restrictedProfile.locator('a[href^="tel:"]').count(), 0, 'a do-not-contact customer has no tap-to-call');
    assert.deepEqual(await restrictedProfile.getByRole('radiogroup', { name: 'Call result', exact: true }).getByRole('radio').evaluateAll((radios) => radios.map((radio) => radio.textContent.trim())),
        ['No call (payment / reset)']);
    await schemeHead('Restricted Scheme Customer').click();
    assert.equal(await schemeHead('Restricted Scheme Customer').getAttribute('aria-expanded'), 'false');

    /* A caller works under Call status = Not called yet. One account here has
       not been called; it is opened, called and saved under that filter. */
    let readsBefore = schemeReads().length;
    await choose(page, 'Call status', 'Not called yet');
    const notCalled = await waitForSchemeRead(readsBefore, 'the Call status filter reads the list');
    assert.equal(notCalled.queue, 'not_called');
    await schemeHead('Synthetic Scheme Customer').waitFor();
    assert.equal(await main().locator('.ax-list-card').count(), 1, 'one account has not been called yet');

    /* The call form: choice buttons, nothing pre-selected. */
    let profile = await expandScheme('Synthetic Scheme Customer');
    /* U277 Pearl colours: the call form is a line-bordered surface panel. */
    const callForm = profile.locator('.scheme-call-form');
    await assertTokenColours(callForm, 'scheme call form', [
        /* anvatrix crm-bridge.css: a line-bordered surface panel. */
        ['background-color', '--surface'],
        ['border-top-color', '--border'],
    ]);
    await callForm.screenshot({ path: path.join(output, 'scheme-calling-celebrations-call-form-1440.png') });
    report.checks.push({ schemeCallFormPearl: 'pass' });
    assert.equal(await profile.locator('a[href^="tel:"]').getAttribute('href'), 'tel:9000000041', 'Call is a tel: link (never clicked here)');
    assert.deepEqual(await picked(profile, 'Call result'), [], 'no call result is pre-selected');
    assert.equal(await profile.getByRole('radiogroup').count(), 1, 'the second group waits for a call result');
    /* Coming back to the window (from the dialler) with a card open and
       nothing chosen yet reads no list: the account being called must not
       move. The same event reads the filter options again, which proves the
       page did act on it (it was not swallowed by the 1.5 s debounce). */
    await page.waitForTimeout(1600);
    readsBefore = schemeReads().length;
    let optionReadsBefore = report.schemeOptionReads;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    for (const deadline = Date.now() + 15_000; report.schemeOptionReads === optionReadsBefore && Date.now() < deadline;) await page.waitForTimeout(100);
    assert.equal(report.schemeOptionReads, optionReadsBefore + 1, 'the focus event was acted on: the filter options were read again');
    await page.waitForTimeout(1200);
    assert.equal(schemeReads().length, readsBefore, 'a focus event with a card open and nothing chosen sends no list request');
    assert.deepEqual(await picked(profile, 'Call result'), [], 'still nothing chosen: no unsaved note held the list, the open card did');
    /* A choice is a note in progress: it survives a tab switch (the card
       remounts with it), and the summary is read when its tab first opens. */
    await pick(profile, 'Call result', 'Connected');
    await profile.getByRole('radiogroup', { name: "Customer's answer", exact: true }).waitFor();
    assert.equal(schemeReads('/crm/scheme-calling/summary').length, 0, 'the summary is not read before a summary tab opens');
    await schemeTab('Showroom-wise');
    await page.locator('#scheme-calling-panel-showrooms .scheme-call-matrix').waitFor();
    assert.equal(schemeReads('/crm/scheme-calling/summary').length, 1, 'the summary is read when its tab opens');
    await schemeTab('Calling list');
    profile = schemeCard('Synthetic Scheme Customer').locator('.scheme-call-profile');
    await profile.locator('.scheme-call-form').waitFor();
    assert.equal(await schemeHead('Synthetic Scheme Customer').getAttribute('aria-expanded'), 'true', 'the card is still open after the tab switch');
    assert.deepEqual([await picked(profile, 'Call result'), await picked(profile, "Customer's answer")], [['Connected'], []], 'the choice is still there after a tab switch');
    /* Switched off: an unreached call has no second step. */
    await pick(profile, 'Call result', 'Switched off');
    assert.equal(await profile.getByRole('radiogroup').count(), 1, 'an unreached call has no customer answer');
    /* The same with a note in progress (a result chosen). */
    await page.waitForTimeout(1600);
    readsBefore = schemeReads().length;
    optionReadsBefore = report.schemeOptionReads;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    for (const deadline = Date.now() + 15_000; report.schemeOptionReads === optionReadsBefore && Date.now() < deadline;) await page.waitForTimeout(100);
    assert.equal(report.schemeOptionReads, optionReadsBefore + 1, 'the focus event was acted on');
    await page.waitForTimeout(1200);
    assert.equal(schemeReads().length, readsBefore, 'a focus event with a card open sends no list request');
    await profile.getByRole('button', { name: 'Save call', exact: true }).click();
    await page.getByText('Call result and remark saved.').first().waitFor();
    /* After a save the card is closed. Saved under Call status = Not called
       yet, the row leaves that list (it is now one to try again), so the
       next account to call is what the list shows: here, none. (The old
       screen kept the card open and showed the result inside it.) */
    await page.waitForFunction(() => document.querySelectorAll('#main-content .scheme-call-profile').length === 0);
    await main().getByText('No pending account matches these filters.').waitFor();
    assert.equal(await schemeCard('Synthetic Scheme Customer').count(), 0, 'the saved row left the Not called yet list');
    let schemeWrite = schemeWrites(41).at(-1);
    assert.deepEqual([schemeWrite.body.status, schemeWrite.body.callResult, schemeWrite.body.customerOutcome], ['switched_off', 'switched_off', null]);
    assert.equal(schemeWrite.body.expectedLatestEventId, null);
    assert.match(schemeWrite.body.requestKey, /^[A-Za-z0-9_-]{16,100}$/, 'the request key matches the server pattern');
    const firstEventId = schemeEvents.at(-1).event_id;
    /* With no card open the same focus event does refresh the list. */
    await page.waitForTimeout(1600);
    readsBefore = schemeReads().length;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await waitForSchemeRead(readsBefore, 'a focus event with no card open refreshes the list');
    /* Without the filter the saved row is in the list, closed, and its badge
       reads the saved result. */
    await main().getByRole('button', { name: 'Clear filters', exact: true }).click();
    await schemeListLoaded();
    assert.equal(await schemeHead('Synthetic Scheme Customer').getAttribute('aria-expanded'), 'false', 'the card closed after the save');
    assert.equal(await schemeBadge('Synthetic Scheme Customer'), 'Switched off', "the saved row's badge reads the saved result");
    report.checks.push({ schemeSaveClosesCard: 'pass', schemeSavedBadge: 'pass', schemeSavedRowLeavesNotCalled: 'pass', schemeFocusWithOpenCard: 'pass' });

    /* A save that empties the last page under a Call status filter: the list
       steps back to the last page that exists and never claims to be empty
       on the way. One account per page here; two accounts are to try again
       (the one tried yesterday and the one just saved). The server lists a
       try again by its oldest attempt first, so yesterday's is on the first
       page and the one just saved on the last. */
    schemePerPage = 1;
    readsBefore = schemeReads().length;
    await choose(page, 'Call status', 'Try again');
    assert.equal((await waitForSchemeRead(readsBefore, 'the Call status filter reads the list')).queue, 'retry');
    await schemeHead('Retry Scheme Customer').waitFor();
    const pagerStats = async () => (await main().locator('.ax-pager-stats').innerText()).replace(/\s+/g, ' ');
    assert.match(await pagerStats(), /Total pages: 2 ?\| ?Records: 2/, 'two accounts to try again, one per page');
    readsBefore = schemeReads().length;
    await main().getByRole('button', { name: 'Next page', exact: true }).click();
    assert.equal((await waitForSchemeRead(readsBefore, 'the pager reads the second page')).page, '2');
    profile = await expandScheme('Synthetic Scheme Customer');
    await page.evaluate(() => {
        window.__emptyStates = 0;
        window.__emptyWatch = new MutationObserver(() => { if (document.querySelector('#main-content .ax-empty')) window.__emptyStates += 1; });
        window.__emptyWatch.observe(document.querySelector('#main-content'), { childList: true, subtree: true });
    });
    await pick(profile, 'Call result', 'Connected');
    await pick(profile, "Customer's answer", 'Paid / resolved');
    readsBefore = schemeReads().length;
    await profile.getByRole('button', { name: 'Save call', exact: true }).click();
    for (const deadline = Date.now() + 15_000; !schemeReads().slice(readsBefore).some((item) => item.page === '1') && Date.now() < deadline;) await page.waitForTimeout(100);
    assert.deepEqual([...new Set(schemeReads().slice(readsBefore).map((item) => item.page))], ['2', '1'], 'the emptied second page is read, then the list steps back to the first');
    await schemeHead('Retry Scheme Customer').waitFor();
    assert.equal(await schemeCard('Synthetic Scheme Customer').count(), 0, 'the paid account left the Try again list');
    /* The first page shows at once from the earlier read; its own fresh read then says one page of one. */
    await page.waitForFunction(() => /Total pages:\s*1\b/.test(document.querySelector('#main-content .ax-pager-stats')?.textContent || ''));
    assert.match(await pagerStats(), /Total pages: 1 ?\| ?Records: 1/);
    assert.equal(await page.evaluate(() => { window.__emptyWatch.disconnect(); return window.__emptyStates; }), 0,
        'the list never said "No accounts to call" while an account was still to be tried again');
    const paidWrite = schemeWrites(41).at(-1);
    assert.deepEqual([paidWrite.body.status, paidWrite.body.callResult, paidWrite.body.customerOutcome, paidWrite.body.expectedLatestEventId], ['paid_resolved', 'connected', 'paid_resolved', firstEventId],
        'Paid / resolved after Connected, based on the call the row carried');
    const paidEventId = schemeEvents.at(-1).event_id;
    schemePerPage = 50;
    readsBefore = schemeReads().length;
    await choose(page, 'Call status', 'All call statuses');
    await waitForSchemeRead(readsBefore, 'clearing the Call status filter reads the list');
    await schemeListLoaded();
    assert.equal(await schemeBadge('Synthetic Scheme Customer'), 'Paid / resolved');
    report.checks.push({ schemeLastPageStepsBack: 'pass', schemeNoEmptyFlashOnStepBack: 'pass' });

    /* A later save of the same account: Connected, then Do not contact,
       which needs a reason. */
    profile = await expandScheme('Synthetic Scheme Customer');
    const earlier = profile.getByRole('region', { name: 'Earlier calls to this customer', exact: true });
    await earlier.locator('li').first().waitFor();
    assert.match((await earlier.locator('li').first().innerText()).replace(/\s+/g, ' '), /^A\/C 1041 · Connected · Paid \/ resolved · .+ IST · QA Admin/, 'the last saved call leads Earlier calls');
    assert.match((await profile.innerText()).replace(/\s+/g, ' '), /Last call: Connected · Paid \/ resolved · .+ IST · QA Admin/);
    assert.deepEqual(await picked(profile, 'Call result'), [], 'a reopened account starts with nothing chosen');
    await pick(profile, 'Call result', 'Connected');
    await pick(profile, "Customer's answer", 'Do not contact');
    const writesBefore = report.writes.length;
    const saveCall = () => profile.getByRole('button', { name: 'Save call', exact: true });
    await saveCall().click();
    await profile.getByText('Write why the customer asked not to be contacted.').waitFor();
    assert.equal(report.writes.length, writesBefore, 'the answer needs a reason before anything is sent');
    await profile.getByLabel('Reason').fill('Asked us to stop calling');
    /* The leave guard: a sidebar link asks before dropping the unsaved note. */
    const navLink = page.locator('a[href="/crm/celebrations"]').first();
    assert.equal(await navLink.count(), 1, 'the sidebar link to /crm/celebrations exists at 1440');
    await navLink.dispatchEvent('click');
    const leave = page.getByRole('alertdialog', { name: 'Discard unsaved call note?', exact: true });
    await leave.waitFor();
    assert.match(await leave.innerText(), /Leaving this page discards the note/);
    await leave.getByRole('button', { name: 'Cancel', exact: true }).click();
    assert.ok(page.url().endsWith('/crm/scheme-calling'), 'Cancel stays on the page');
    report.checks.push({ schemeLeaveGuard: 'pass' });
    /* A date picked in the Draw date calendar (owner request 4-Oct-2026)
       would change the list's filters, so with the note typed it asks first
       too, in the page's own dialog and never in window.confirm. Cancel
       leaves the filters, the list and the note as they were. Every account
       here has its draw on one date, which the calendar marks. */
    readsBefore = schemeReads().length;
    const drawDateField = page.getByRole('group', { name: 'Calling list filters', exact: true }).getByRole('textbox', { name: 'Draw date', exact: true });
    assert.deepEqual([await drawDateField.inputValue(), await drawDateField.getAttribute('placeholder')], ['', 'All draw dates']);
    await pickDate(drawDateField, istDay(8), '4 accounts');
    const drawDateDiscard = page.getByRole('alertdialog', { name: 'Discard unsaved call note?', exact: true });
    await drawDateDiscard.waitFor();
    assert.match((await drawDateDiscard.innerText()).replace(/\s+/g, ' '),
        /The call note for Synthetic Scheme Customer has not been saved\. Changing the filters closes the account and discards the note\./);
    assert.equal(await page.evaluate(() => window.__confirmCalls), 0, 'the question is the page dialog, not window.confirm');
    await drawDateDiscard.getByRole('button', { name: 'Cancel', exact: true }).click();
    await drawDateDiscard.waitFor({ state: 'hidden' });
    await page.waitForTimeout(600);
    assert.equal(schemeReads().length, readsBefore, 'Cancel reads no list');
    assert.equal(await drawDateField.inputValue(), '', 'Cancel leaves the Draw date as it was');
    assert.equal(await main().getByRole('group', { name: 'Applied filters', exact: true }).count(), 0, 'Cancel applied no filter');
    assert.deepEqual([await picked(profile, 'Call result'), await picked(profile, "Customer's answer"), await profile.getByLabel('Reason').inputValue()],
        [['Connected'], ['Do not contact'], 'Asked us to stop calling'], 'the whole note is still there after Cancel');
    report.checks.push({ schemeDrawDateAsksFirst: 'pass' });
    /* With a note typed, an RSO name on RSO-wise would change the list's
       filters: it asks first, and Cancel changes nothing. */
    /* Calls have been saved since the summary was read, so a summary tab
       opened now reads it again: "Called" must not stay at its first value. */
    const summaryReadsBefore = schemeReads('/crm/scheme-calling/summary').length;
    assert.equal(summaryReadsBefore, 1, 'one summary read so far');
    await schemeTab('RSO-wise');
    for (const deadline = Date.now() + 15_000; schemeReads('/crm/scheme-calling/summary').length === summaryReadsBefore && Date.now() < deadline;) await page.waitForTimeout(100);
    assert.equal(schemeReads('/crm/scheme-calling/summary').length, summaryReadsBefore + 1, 'a summary tab opened after a saved call reads the summary again');
    const rsoPanel = page.locator('#scheme-calling-panel-rsos');
    readsBefore = schemeReads().length;
    await rsoPanel.getByRole('button', { name: 'Asha Verma · EMP 153 · CHK', exact: true }).click();
    const schemeDiscard = page.getByRole('alertdialog', { name: 'Discard unsaved call note?', exact: true });
    await schemeDiscard.waitFor();
    assert.match((await schemeDiscard.innerText()).replace(/\s+/g, ' '),
        /The call note for Synthetic Scheme Customer has not been saved\. Changing the filters closes the account and discards the note\./);
    await schemeDiscard.getByRole('button', { name: 'Cancel', exact: true }).click();
    await schemeDiscard.waitFor({ state: 'hidden' });
    assert.equal(await page.getByRole('tab', { name: 'RSO-wise', exact: true }).getAttribute('aria-selected'), 'true', 'Cancel stays on RSO-wise');
    assert.equal(schemeReads().length, readsBefore, 'Cancel reads no list');
    await schemeTab('Calling list');
    assert.equal(await main().getByRole('group', { name: 'Applied filters', exact: true }).count(), 0, 'Cancel applied no filter');
    profile = schemeCard('Synthetic Scheme Customer').locator('.scheme-call-profile');
    await profile.locator('.scheme-call-form').waitFor();
    assert.deepEqual([await picked(profile, 'Call result'), await picked(profile, "Customer's answer"), await profile.getByLabel('Reason').inputValue()],
        [['Connected'], ['Do not contact'], 'Asked us to stop calling'], 'the whole note is still there');
    await saveCall().click();
    await page.getByText('Call saved · customer marked do not contact.').waitFor();
    schemeWrite = schemeWrites(41).at(-1);
    assert.deepEqual([schemeWrite.body.status, schemeWrite.body.callResult, schemeWrite.body.customerOutcome, schemeWrite.body.remark],
        ['do_not_contact', 'connected', 'do_not_contact', 'Asked us to stop calling']);
    assert.equal(schemeWrite.body.expectedLatestEventId, paidEventId, "the save is based on the account's latest event, the payment");
    await page.waitForFunction(() => document.querySelectorAll('#main-content .scheme-call-profile').length === 0);
    assert.equal(await schemeBadge('Synthetic Scheme Customer'), 'Do not contact');
    report.checks.push({ schemeTwoStep: 'pass', schemeDoNotContactReason: 'pass', schemeRestrictedNoCall: 'pass', schemeCarriedCallback: 'pass',
        schemeNoteSurvivesTabSwitch: 'pass', schemeDrillDownAsksFirst: 'pass', schemeSecondSaveBasis: 'pass' });

    /* A save that fails keeps its request key through a tab switch, so the
       retry is the same request. Then another agent saves first (409): the
       conflict notice and the note survive a tab switch too, Save stays off
       until the latest call is reviewed, and the save after that is based on
       the other agent's call. */
    profile = await expandScheme('Carried Promise Customer');
    await pick(profile, 'Call result', 'Busy');
    await profile.getByLabel('Remark').fill('Line busy twice');
    schemeSaveMode = 'fail';
    await saveCall().click();
    await profile.locator('.scheme-call-form__error').waitFor();
    const failedSave = schemeWrites(43).at(-1);
    assert.equal(schemeWrites(43).length, 1, 'one save attempt reached the server');
    assert.equal(await schemeHead('Carried Promise Customer').getAttribute('aria-expanded'), 'true', 'a failed save closes nothing');
    await schemeTab('Showroom-wise');
    await schemeTab('Calling list');
    await profile.locator('.scheme-call-form').waitFor();
    assert.deepEqual([await picked(profile, 'Call result'), await profile.getByLabel('Remark').inputValue()], [['Busy'], 'Line busy twice'], 'the note survives the tab switch');
    schemeSaveMode = 'conflict';
    await saveCall().click();
    const conflictNotice = profile.locator('.scheme-call-notice.is-warning');
    await conflictNotice.waitFor();
    const retried = schemeWrites(43).at(-1);
    assert.equal(retried.body.requestKey, failedSave.body.requestKey, 'the retry after a tab switch reuses the request key');
    assert.equal(retried.body.expectedLatestEventId, null);
    const theirEventId = schemeEvents.at(-1).event_id;
    const conflictText = (await conflictNotice.innerText()).replace(/\s+/g, ' ');
    assert.match(conflictText, /Someone else just saved a call for this account\. Latest call: Busy by Other Agent · .+ IST\. Your note is kept\./);
    assert.equal(await saveCall().isDisabled(), true, 'Save is off while the conflict is open');
    await schemeTab('RSO-wise');
    await schemeTab('Calling list');
    await conflictNotice.waitFor();
    assert.equal((await conflictNotice.innerText()).replace(/\s+/g, ' '), conflictText, 'the conflict notice survives the tab switch');
    assert.equal(await saveCall().isDisabled(), true, 'Save is still off after the tab switch');
    assert.deepEqual([await picked(profile, 'Call result'), await profile.getByLabel('Remark').inputValue()], [['Busy'], 'Line busy twice'], 'and so does the note');
    assert.equal(schemeWrites(43).length, 2, 'nothing was sent again');
    /* Review latest reads the call sheet, never the list. */
    readsBefore = schemeReads().length;
    await conflictNotice.getByRole('button', { name: 'Review latest', exact: true }).click();
    await profile.getByText('Latest call loaded. Your note is kept; save again when ready.').waitFor();
    assert.equal(schemeReads().length, readsBefore, 'Review latest does not refetch the list');
    /* U277 Pearl colours on the page's own info notice (crm-bridge.css): the
       approved canvas '.note', an ice fill between ice lines. */
    await assertTokenColours(profile.locator('.scheme-call-notice.is-info'), 'scheme info notice', [
        ['background-color', '--brand-soft'],
        ['border-left-color', '--border'],
    ]);
    await saveCall().click();
    await page.getByText('Call result and remark saved.').first().waitFor();
    const resolved = schemeWrites(43).at(-1);
    assert.equal(schemeWrites(43).length, 3);
    assert.deepEqual([resolved.body.status, resolved.body.callResult, resolved.body.remark, resolved.body.expectedLatestEventId], ['busy', 'busy', 'Line busy twice', theirEventId],
        "the save after Review latest is based on the other agent's call");
    assert.notEqual(resolved.body.requestKey, failedSave.body.requestKey, 'a save on a new basis is a new request');
    await page.waitForFunction(() => document.querySelectorAll('#main-content .scheme-call-profile').length === 0);
    assert.equal(await schemeBadge('Carried Promise Customer'), 'Busy');
    /* This month's call replaces the promise carried from last month: its line leaves the row. */
    assert.doesNotMatch((await schemeCard('Carried Promise Customer').locator('.ax-list-head').innerText()).replace(/\s+/g, ' '), /Promised to pay|promised in/);
    report.checks.push({ schemeRetryKeySurvivesTabSwitch: 'pass', schemeConflictSurvivesTabSwitch: 'pass', schemeReviewLatest: 'pass' });

    /* ═══ Phone layout (owner, 24-Sep-2026) ═══
       The celebrations register with a card opened, its Log another attempt
       drawer, and the scheme calling list with an account's call form open
       (its labels on one line each, helpers/label-lines.mjs), at 360 / 390 /
       430 on a touch screen (helpers/mobile-probe.mjs). The drawer covers the
       page on purpose, so it skips the floating check. Nothing is saved: each
       width reloads the page. */
    const writesBeforeProbe = report.writes.length;
    for (const [label, route, ready, checks] of [
        ['celebrations card', '/crm/celebrations', async () => {
            await main().getByText('Synthetic Birthday Customer').first().waitFor();
            await openCelebCard('Synthetic Birthday Customer');
        }],
        ['log attempt drawer', '/crm/celebrations', async () => {
            await main().getByText('Synthetic Birthday Customer').first().waitFor();
            await (await openCelebCard('Synthetic Birthday Customer')).getByRole('button', { name: 'Log another attempt', exact: true }).click();
            await attemptDrawer.waitFor();
            await attemptDrawer.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)));
        }, DIALOG_CHECKS],
        ['scheme profile', '/crm/scheme-calling', async () => {
            await schemeListLoaded();
            const opened = await expandScheme('Carried Promise Customer');
            await pick(opened, 'Call result', 'Connected');
            await opened.getByRole('radiogroup', { name: "Customer's answer", exact: true }).waitFor();
            await assertOneLineLabels(page, 'scheme profile');
        }],
    ]) {
        await sweepPhoneAll(page, `scheme-calling-celebrations ${label}`, {
            results: report.phoneLayout,
            shots: output,
            ...(checks ? { checks } : {}),
            open: async () => { await page.goto(`${base}${route}`); await ready(); },
        });
    }
    assert.equal(report.writes.length, writesBeforeProbe, 'the phone probe saved nothing');
    report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });

    /* Since the page last opened, the register route and (once its tab was
       opened) the summary are the only scheme routes read: never a month,
       never the old callback filter, never the old account-profile route. */
    assert.deepEqual([...new Set(report.schemeListRequests.map((item) => item.endpoint))].sort(), ['/crm/scheme-calling', '/crm/scheme-calling/summary'],
        'no other register route is read');
    assert.ok(report.schemeListRequests.every((item) => item.cycleMonth === undefined && item.callbackStatus === undefined), 'no request names a month or a callback status');
    assert.ok(schemeReads().length > 0 && schemeReads().every((item) => item.withDrawDates === '1' && item.drawDate === undefined),
        "every list read is the screen's: it asks for the draw dates of its list, and no draw date was applied");
    assert.deepEqual(report.unexpectedWrites, [], 'only the writes under test left the pages');
    assert.equal(await page.evaluate(() => window.__confirmCalls), 0, 'window.confirm is never used');
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.blockedExternal, []);
} catch (error) {
    report.failure = error.message;
    const lastPage = browser.contexts().at(-1)?.pages()[0];
    if (lastPage) {
        report.failureBody = (await lastPage.locator('body').innerText().catch(() => 'Unavailable')).slice(0, 4000);
        await lastPage.screenshot({ path: path.join(output, 'scheme-calling-celebrations-failure.png'), fullPage: true }).catch(() => {});
    }
    throw error;
} finally {
    report.liveEvents = { ...liveEventsStats };
    await fs.writeFile(path.join(output, 'scheme-calling-celebrations-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, writes: report.writes.length, unexpectedWrites: report.unexpectedWrites, pageErrors: report.pageErrors, liveEvents: report.liveEvents }, null, 2));
