/* Customer 360 role access fixture (W8-04, owner decision OQ-05). Every /api
 * call is answered here with synthetic data; no backend, database or external
 * service is reached, and any other origin is aborted.
 *
 * The server owns the policy (scope, 404 before related reads, masking); this
 * fixture proves the screens follow what the server says:
 *   - an RSO ('user') opens a customer profile from Customer Follow-ups and
 *     sees "Within your access", a masked mobile and email, and no manager
 *     "Correct date" link; the rebuilt profile (U069) keeps these rules: the
 *     linked-record figures sit in the Bills tab under the viewer's access,
 *     and 'Log a call' opens the RSO's assigned task with the call form
 *     ready and the full number (OQ-05); a task whose customer is outside their Customer 360
 *     scope has no profile link, and an unassigned task masks the number and
 *     offers no dial action
 *   - the RSO's directory is labelled "Within your access", explains the
 *     masking and never shows or requests the CEO-only link coverage
 *   - a branch manager sees full contacts and the "Correct date" link; an
 *     admin sees every customer without the "Within your access" label and
 *     without link coverage; inventory is sent to /unauthorized
 *   - an out-of-scope profile (404) shows one error with retry
 *   - the customer's earliest open task is another employee's (a thank-you
 *     by the RSO who made the sale): the RSO's 'Log a call' opens their own
 *     task, never that one (Follow-ups would answer 404); with no task of
 *     their own it is disabled and says why; a manager is offered the
 *     earliest task. The profile route applies the server's rule
 *     (crmInsights followUpTaskScope, the Follow-ups scope)
 *   - pages only read: the realtime ticket POST is the one allowed write
 * Widths 360 to 1920; the page never overflows horizontally. */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents, liveEventsStats } from './helpers/liveEvents.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { DIALOG_CHECKS, sweepPhoneAll } from './helpers/phone-sweep-all.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.SUNAAR_QA_NODE_MODULES ? path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'customer360-access-failure.png');

const WIDTHS = [360, 390, 430, 768, 1024, 1280, 1440, 1920];
const KEY = '7/0014';
const OUT_OF_SCOPE_KEY = '8/0012';
const ASSIGNED_NAME = 'Synthetic Assigned Customer With A Long Display Name';
const UNASSIGNED_NAME = 'Synthetic Own Customer';
const CLOSED_NAME = 'Synthetic Closed Task Customer';
const SHARED_KEY = '7/0016';
const SHARED_NAME = 'Synthetic Shared Task Customer';
const USERS = {
    rso: { id: 31, role: 'user', account_type: 'employee', full_name: 'Synthetic RSO', emp_code: '09', role_display: 'RSO', branch_ids: [7] },
    manager: { id: 41, role: 'branch_manager', account_type: 'employee', full_name: 'Synthetic Manager', emp_code: '41', role_display: 'Branch Manager', branch_ids: [7] },
    admin: { id: 51, role: 'admin', account_type: 'admin', full_name: 'Synthetic Admin', role_display: 'Admin', branch_ids: [] },
    inventory: { id: 61, role: 'inventory', account_type: 'employee', full_name: 'Synthetic Inventory', role_display: 'Inventory', branch_ids: [7] },
};
const SCOPES = { user: 'own_and_assigned_customers', branch_manager: 'authorized_showrooms', admin: 'full_business' };
const report = { fixtureOnly: true, checks: [], pageErrors: [], blockedExternal: [], writes: [], requests: [], confirmCalls: 0, phoneLayout: [] };
let sessionUser = USERS.rso;
const masked = () => sessionUser.role === 'user';
/* Whether the RSO has a task of their own on the shared customer. */
let sharedOwnTask = true;

const envelope = (rows, extra = {}) => ({ rows, total: rows.length, pages: rows.length ? 1 : 0, page: 1, perPage: 15, ...extra });
const task = (values) => ({
    workflow: 'manual_follow_up', task_state: 'assigned', version: 1, source_type: 'manual', source_ref: null, branch_id: 7, branch_code: 'CHK',
    due_at: '2099-01-01T04:30:00Z', attempt_count: 0, last_outcome: null, last_attempt_at: null, other_active_tasks: 0, claim_active: false,
    claimed_by_name: null, claimed_at: null, overdue: false, assignee_name: null, assigned_employee_id: null, ...values,
});
/* What the server sends an RSO: the assigned task in full, the unassigned
   task of their own customer masked, the closed task's customer outside their
   Customer 360 scope. A manager's rows are all in scope and unmasked. */
const followUpRows = () => [
    task({ id: '101', customer_id: '501', unique_customer_id: KEY, customer_code: '0014', customer_name: ASSIGNED_NAME,
        reason: 'Synthetic assigned follow-up', assigned_employee_id: 31, assignee_name: 'Synthetic RSO',
        mobile: '+91 90000 00014', contact_masked: false, customer_profile_access: true }),
    task({ id: '102', customer_id: '502', unique_customer_id: '7/0012', customer_code: '0012', customer_name: UNASSIGNED_NAME,
        reason: 'Synthetic unassigned follow-up', task_state: 'open', mobile: masked() ? '******0012' : '9000000012',
        contact_masked: masked(), customer_profile_access: true }),
    task({ id: '103', customer_id: '503', unique_customer_id: '7/0015', customer_code: '0015', customer_name: CLOSED_NAME,
        reason: 'Synthetic completed follow-up', task_state: 'completed', assigned_employee_id: 31, assignee_name: 'Synthetic RSO',
        mobile: '9000000015', contact_masked: false, customer_profile_access: !masked() }),
];
/* The RSO's own customer (RSO 09) with a thank-you assigned to another RSO,
   overdue, and optionally the RSO's own later callback. */
const sharedTasks = () => [
    task({ id: '104', customer_id: '504', unique_customer_id: SHARED_KEY, customer_code: '0016', customer_name: SHARED_NAME,
        reason: 'Synthetic thank-you by another RSO', assigned_employee_id: 77, assignee_name: 'Synthetic Other RSO',
        due_at: '2026-09-10T04:30:00Z', overdue: true, mobile: masked() ? '******0016' : '+91 90000 00016', contact_masked: masked(),
        customer_profile_access: true }),
    ...(sharedOwnTask ? [task({ id: '105', customer_id: '504', unique_customer_id: SHARED_KEY, customer_code: '0016', customer_name: SHARED_NAME,
        reason: 'Synthetic own callback', assigned_employee_id: 31, assignee_name: 'Synthetic RSO', due_at: '2099-02-01T04:30:00Z',
        mobile: '+91 90000 00016', contact_masked: false, customer_profile_access: true })] : []),
];
/* The server's Follow-ups scope (customerWorkflow scope(), repeated as
   crmInsights followUpTaskScope): an RSO opens tasks assigned to them and
   unassigned tasks of customers they own; managers every task here. */
const SHARED_OWNER_RSO = 9;
const inFollowUpScope = (row) => sessionUser.role !== 'user' || Number(row.assigned_employee_id) === sessionUser.id
    || (row.assigned_employee_id == null && Number(sessionUser.emp_code) === SHARED_OWNER_RSO);
const followUpDetail = (id) => {
    const row = [...followUpRows(), ...sharedTasks()].find((item) => item.id === id);
    return {
        task: row, history: [], total: 0, page: 1, perPage: 15, pages: 0, telephony: 'manual_logging_only', contact_preference: 'unknown',
        context: {
            other_active_tasks: [], recent_customer_calls: [], recent_scheme_calls: [], kitty_accounts: [],
            /* U275 (OQ-14): purchase_status 'ok' is what makes the call panel show
               the eligible-bill figures instead of "Unavailable right now". */
            bill_context: row.customer_profile_access ? { purchase_status: 'ok', purchase_basis: 'observed_qualifying_mis_definition',
                purchase_as_of: '2026-09-14', eligible_bills: 1, eligible_net: '4000.00', last_bill_date: '2025-06-10',
                last_bill: { unique_bill_id: '2025/999/000610', invoice_no: '000610', purchase_date: '2025-06-10', net: '4000.00' },
                linked_status: 'ok', linked_bills: 1, linked_net: '4000.00', bills_as_of: '2026-08-14T01:30:00Z', stale: false, stale_reason: null,
                access_scope: SCOPES[sessionUser.role], history_basis: 'all_available_linked_records' } : null,
            bill_context_reason: row.customer_profile_access ? null : 'restricted',
            recent_bills: row.customer_profile_access ? [] : null, recent_bills_reason: row.customer_profile_access ? null : 'restricted',
            occasions: [], source: { type: 'manual', ref: null }, unavailable: [],
        },
        dispositions: [{ value: 'satisfied', label: 'Satisfied' }], next_actions: ['callback'], claim_lease_minutes: 30, attempt_backdate_hours: 24,
    };
};
const identity = () => ({
    id: '501', unique_customer_id: KEY, customer_id: '0014', customer_name: ASSIGNED_NAME, branch_id: 7, branch_code: 'CHK',
    branch_name: 'Synthetic showroom seven', mobile: masked() ? '******0014' : '+91 90000 00014',
    email: masked() ? 'c***@example.invalid' : 'charu.access@example.invalid',
    rso_name: 'Synthetic RSO-10', rso_emp_code: 10, created_date: '2024-04-04', birthday: null, anniversary: null,
    birthday_source: null, birthday_effective: null, birthday_corrected: false, anniversary_source: null, anniversary_effective: null, anniversary_corrected: false,
    dates_corrected_by_name: null, dates_corrected_at: null, first_synced_at: '2024-04-05T03:00:00Z', last_synced_at: '2026-09-14T02:30:00Z', last_source: 'synthetic_customer_master',
});
const profileBody = () => ({
    identity: identity(),
    access_scope: SCOPES[sessionUser.role],
    contact_masked: masked(),
    lifetime: { total_bills: 1, lifetime_gross: '4000.00', lifetime_return: '0.00', lifetime_net: '4000.00', first_purchase: '2025-06-10', last_purchase: '2025-06-10' },
    purchase_history: { eligible_bill_count: 1, first_qualifying_purchase: '2025-06-10', last_qualifying_purchase: '2025-06-10', eligible_gross: '4000.00',
        eligible_returns: '0.00', eligible_net: '4000.00', average_bill_value: '4000.00', last_qualifying_bill_id: '2025/7/5002', last_qualifying_invoice_no: '5002',
        last_qualifying_net: '4000.00', excluded_bill_count: 0, ambiguous_bill_count: 0, payment_document_count: 1 },
    category_mix: [{ cat: 'gold-plain', pieces: 1, gross_value: '4000.00', return_value: '0.00' }],
    summary: {
        as_of: { date: '2026-09-18', at: '2026-09-18T06:00:00Z', timezone: 'Asia/Kolkata' },
        purchase: { status: 'ok', basis: 'observed_qualifying_mis_definition', as_of: '2026-09-18', eligible_bill_count: 1, eligible_net: '4000.00', average_bill_value: '4000.00',
            last_bill: { unique_bill_id: '2025/7/5002', invoice_no: '5002', purchase_date: '2025-06-10', net: '4000.00' } },
        kitty: { status: 'ok', basis: 'source_account_snapshots', accounts_total: 0, accounts_active: 0, accounts_closed: 0, accounts_in_latest_snapshot: 0, latest_snapshot_at: null },
        follow_up: { status: 'ok', tasks_status: 'ok', scheme_status: 'ok', timezone: 'Asia/Kolkata', next_task_due_at: '2099-01-01T04:30:00Z', next_task_id: '101',
            next_task_reason: 'Synthetic assigned follow-up', next_task_assignee_name: 'Synthetic RSO', overdue_tasks: 0, open_tasks: 1,
            current_assignee_name: 'Synthetic RSO', current_assignee_employee_id: 31, open_tasks_outside_scope: 0,
            next_scheme_follow_up_date: null,
            action_task_basis: 'earliest_due_open_task_in_viewer_follow_up_scope_excluding_celebration_calls',
            action_task: { id: '101', due_at: '2099-01-01T04:30:00Z', reason: 'Synthetic assigned follow-up', workflow: 'manual_follow_up', task_state: 'assigned',
                assignee_name: 'Synthetic RSO', overdue: false } },
        bills: { status: 'ok', basis: 'sale_bills_only_payment_documents_under_payments', link_basis: 'source_links_then_current_manual_overrides', sale_bills_total: 1 },
        payments: { status: 'ok', basis: 'recorded_payment_documents_not_an_allocation_ledger', documents_total: 1 },
        segments: { status: 'ok', inactivity_bucket: 'months_12_plus', inactivity_as_of: '2026-09-18', inactivity_thresholds: { months_3: '2026-06-18', months_6: '2026-03-18', months_12: '2025-09-18' },
            inactivity_basis: 'calendar_months_since_last_observed_qualifying_purchase', inactivity_reason: 'last_qualifying_purchase', history_start: null,
            history_start_config: 'not_configured', coverage_complete: null, repeat_buyer: false, kitty_member: false },
        identifiers: { canonical_key: KEY, source_customer_code: '0014', source: 'synthetic_customer_master', showroom_namespace: 'CHK', showroom_id: 7 },
        occasions: { status: 'ok', as_of: '2026-09-18', basis: 'effective_dates_crm_correction_over_source', next_birthday: null, next_anniversary: null,
            next_occasion_date: null, next_occasion_type: null, days_until: null },
        dates: { birthday: { source: null, effective: null, corrected: false }, anniversary: { source: null, effective: null, corrected: false }, corrected_by_name: null, corrected_at: null },
        period: null,
    },
    field_ownership: { customer_name: 'source', customer_id: 'source', mobile: 'source', email: 'source', showroom: 'source', rso_name: 'source', created_date: 'source',
        birthday: 'source', anniversary: 'source', follow_up_assignee: 'crm', bills: 'source', payments: 'source', kitty_accounts: 'source' },
    sections: { lifetime: 'ok', purchase_history: 'ok', category_mix: 'ok', kitty: 'ok', follow_up: 'ok', segments: 'ok', occasions: 'ok', bills: 'ok', payments: 'ok' },
    bills_as_of: '2026-09-18T00:30:00Z', stale: false, stale_reason: null, history_basis: 'all_available_linked_records',
    financial_coverage: { receivable: 'source_unavailable', unallocated_credit: 'source_unavailable', kitty_collection_ledger: 'source_unavailable', full_lifetime_history: 'not_verified' },
});
/* The shared customer's profile: the action task is the earliest open task
   in the viewer's follow-up scope, and the counts cover every open task. */
const sharedProfileBody = () => {
    const body = profileBody();
    const open = sharedTasks();
    const inScope = open.filter(inFollowUpScope);
    const byDue = (a, b) => a.due_at.localeCompare(b.due_at) || Number(a.id) - Number(b.id);
    const action = inScope.filter((row) => row.workflow !== 'occasion').sort(byDue)[0] || null;
    const next = open.filter((row) => !row.overdue).sort(byDue)[0] || null;
    body.identity = { ...body.identity, id: '504', unique_customer_id: SHARED_KEY, customer_id: '0016', customer_name: SHARED_NAME,
        mobile: masked() ? '******0016' : '+91 90000 00016', email: null, rso_name: 'Synthetic RSO-09', rso_emp_code: 9 };
    body.summary.identifiers = { ...body.summary.identifiers, canonical_key: SHARED_KEY, source_customer_code: '0016' };
    body.summary.follow_up = {
        ...body.summary.follow_up, open_tasks: open.length, overdue_tasks: open.filter((row) => row.overdue).length,
        open_tasks_outside_scope: open.length - inScope.length,
        next_task_due_at: next?.due_at ?? null, next_task_id: next?.id ?? null, next_task_reason: next?.reason ?? null,
        next_task_assignee_name: next?.assignee_name ?? null,
        current_assignee_name: open[open.length - 1].assignee_name, current_assignee_employee_id: open[open.length - 1].assigned_employee_id,
        action_task: action ? { id: action.id, due_at: action.due_at, reason: action.reason, workflow: action.workflow, task_state: action.task_state,
            assignee_name: action.assignee_name, overdue: action.overdue } : null,
    };
    return body;
};
const directoryRow = (key, name, mobile, email) => ({
    unique_customer_id: key, customer_id: key.split('/')[1], customer_name: name, branch_id: 7, branch_code: 'CHK', branch_name: 'Synthetic showroom seven',
    mobile, email, rso_name: 'Synthetic RSO-10', rso_emp_code: 10, created_date: '2024-04-04', last_synced_at: '2026-09-14T02:30:00Z', kitty: null,
    bill_count: 1, first_bill: '2025-06-10', last_bill: '2025-06-10', gross_value: '4000.00', return_value: '0.00', net_value: '4000.00',
    kitty_status: 'none', kitty_accounts: 0, kitty_active_accounts: 0, open_tasks: 1, overdue_tasks: 0, next_task_due_at: '2099-01-01T04:30:00Z',
    next_scheme_callback_date: null, next_callback_at: '2099-01-01T04:30:00Z', callback_state: 'scheduled', next_callback_source: 'follow_up',
    last_outcome: null, last_outcome_source: null, last_outcome_at: null, next_birthday: null, next_anniversary: null, next_occasion_date: null,
    next_occasion_type: null, days_until: null, shared_mobile_records: 0, matched_bills: null, matched_kitty_accounts: null,
    eligible_bill_count: 1, first_qualifying_purchase: '2025-06-10', last_qualifying_purchase: '2025-06-10', eligible_gross: '4000.00', eligible_returns: '0.00',
    eligible_net: '4000.00', average_bill_value: '4000.00', last_qualifying_bill_id: '2025/7/5002', last_qualifying_invoice_no: '5002', last_qualifying_net: '4000.00',
    excluded_bill_count: 0, ambiguous_bill_count: 0, payment_document_count: 1, match_rank: null, match_type: null, cohort: 'existing',
    inactivity_bucket: 'months_12_plus', inactivity_reason: 'last_qualifying_purchase', history_start: null, coverage_complete: true,
});
const directoryBody = () => ({
    ...envelope([
        directoryRow(KEY, ASSIGNED_NAME, masked() ? '******0014' : '+91 90000 00014', masked() ? 'c***@example.invalid' : 'charu.access@example.invalid'),
        directoryRow('7/0012', UNASSIGNED_NAME, masked() ? '******0012' : '9000000012', null),
    ]),
    access_scope: SCOPES[sessionUser.role],
    contact_masked: masked(),
    contact_search: masked() ? 'exact_only' : 'full',
    coverage_available: false,
    filters: {}, exact_match_count: null, search_basis: null, unlinked_bill_matches: null,
    history_basis: 'all_available_linked_records', purchase_history_basis: 'observed_qualifying_mis_definition', purchase_history_as_of: '2026-09-18',
    cohort_period: { from: '2026-04-01', to: '2026-09-18', basis: 'first_observed_qualifying_purchase_in_financial_year_to_date' },
    inactivity: { basis: 'calendar_months_since_last_observed_qualifying_purchase', as_of: '2026-09-18', thresholds: {}, history_start_config: 'not_configured' },
    callback_source: 'ok', callback_basis: { timezone: 'Asia/Kolkata', scheme_register_month: '2026-09' },
    sections: { linked_bills: 'ok', purchase_history: 'ok', callbacks: 'ok', last_outcome: 'ok', unlinked_bill_matches: 'not_requested' },
    bills_as_of: '2026-09-18T00:30:00Z', stale: false, stale_reason: null,
});

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let context;
let page;
try {
    const handleRoute = async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/api/')) {
            if (url.origin === new URL(base).origin) return route.continue();
            report.blockedExternal.push(url.origin);
            return route.abort();
        }
        /* The shell's realtime ticket POST (and its stream) is the only non-GET allowed. */
        const live = answerLiveEvents(route); if (live) return live;
        if (request.method() !== 'GET') {
            report.writes.push({ method: request.method(), path: url.pathname });
            return route.fulfill({ status: 405, json: { message: 'This fixture is read-only.' } });
        }
        const endpoint = url.pathname.slice(4);
        report.requests.push({ role: sessionUser.role, endpoint, section: url.searchParams.get('section') });
        let data = envelope([]);
        if (endpoint === '/auth/me') data = { user: sessionUser };
        else if (endpoint === '/crm/follow-ups/filter-options') {
            data = { showrooms: [{ branch_id: 7, code: 'CHK', name: 'Synthetic showroom seven' }], assignees: [], assignee_filter: sessionUser.role !== 'user',
                bill_references: true, workflows: ['manual_follow_up'], outcomes: ['interested', 'follow_up', 'no_answer', 'busy', 'wrong_number', 'not_interested', 'issue_reported', 'resolved'],
                dispositions: [{ value: 'satisfied', label: 'Satisfied' }], next_actions: ['callback'], source_types: ['manual'], claim_lease_minutes: 30, attempt_backdate_hours: 24,
                timezone: 'Asia/Kolkata' };
        } else if (endpoint === '/crm/follow-ups') {
            /* The shared customer's list is the viewer's own scope, as the server sends it. */
            const rows = url.searchParams.get('customerId') === SHARED_KEY ? sharedTasks().filter(inFollowUpScope) : followUpRows();
            data = { ...envelope(rows), timezone: 'Asia/Kolkata' };
        } else if (/^\/crm\/follow-ups\/\d+$/.test(endpoint)) {
            const id = endpoint.split('/').pop();
            const shared = sharedTasks().find((row) => row.id === id);
            if (shared && !inFollowUpScope(shared)) return route.fulfill({ status: 404, json: { message: 'Follow-up not found or outside your access.' } });
            data = followUpDetail(id);
        }
        else if (endpoint === '/crm/work-queue') data = { view: 'today', business_date: '2026-09-18', ...envelope([]), counts: { today: 0, overdue: 0 }, summary: { tasks: 0, scheme_callbacks: 0, occasions: 0 } };
        else if (endpoint.startsWith('/crm/customer/')) {
            const id = decodeURIComponent(endpoint.slice('/crm/customer/'.length));
            if (id === SHARED_KEY) data = sharedProfileBody();
            else if (id !== KEY) return route.fulfill({ status: 404, json: { message: 'Customer not found or outside your access.' } });
            else data = profileBody();
        } else if (endpoint === '/crm/customers') data = directoryBody();
        else if (endpoint === '/crm/customers/filter-options') {
            data = { showrooms: [{ branch_id: 7, code: 'CHK', name: 'Synthetic showroom seven', active_since: null }],
                owners: [{ rso_emp_code: 10, rso_name: 'Synthetic RSO-10', customers: 2 }], access_scope: SCOPES[sessionUser.role],
                sections: { showrooms: 'ok', owners: 'ok' }, cohort_period: { from: '2026-04-01', to: '2026-09-18' },
                outcomes: { follow_up: [], scheme_calling: [] } };
        } else if (endpoint === '/crm/customers/coverage') {
            return route.fulfill({ status: 403, json: { message: 'Customer analytics requires super administrator access.' } });
        }
        return route.fulfill({ status: 200, json: data });
    };

    /* One browser, one context per signed-in role: the session is seeded
       before the app loads, as a real sign-in leaves it. */
    const signIn = async (user, width = 1440) => {
        if (context) {
            report.confirmCalls += await page.evaluate(() => window.__confirmCalls || 0).catch(() => 0);
            await context.close();
        }
        sessionUser = user;
        context = await browser.newContext({ reducedMotion: 'reduce', viewport: { width, height: 900 } });
        await context.addInitScript(({ value, origin }) => {
            if (window.location.origin !== origin) return;
            localStorage.setItem('sunaar.token', 'isolated-customer360-access-fixture');
            localStorage.setItem('sunaar.user', JSON.stringify(value));
            /* window.confirm is forbidden in this app; count any use. */
            window.confirm = () => { window.__confirmCalls = (window.__confirmCalls || 0) + 1; return false; };
        }, { value: user, origin: new URL(base).origin });
        await context.route('**/*', handleRoute);
        page = await context.newPage();
        page.setDefaultTimeout(15000);
        page.setDefaultNavigationTimeout(60000);
        page.on('pageerror', (error) => report.pageErrors.push(error.message));
    };
    const main = () => page.locator('#main-content');
    const region = (name) => page.getByRole('region', { name, exact: true });
    const nextActionCard = () => region('Next action');
    const logCallButton = () => region('Customer Identity').locator('.customer360-actions').getByRole('button', { name: 'Log a call', exact: true });
    /* The linked-record figures live in the Bills tab of the rebuilt profile (U069). */
    const billsTabText = async () => {
        await page.getByRole('tab', { name: /^Bills\b/ }).click();
        const panel = page.getByRole('tabpanel', { name: /^Bills\b/ });
        await panel.getByText(/Linked invoice records/i).first().waitFor();
        return panel.innerText();
    };
    const noOverflow = async (label) => {
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.ok(overflow <= 0, `${label}: page overflows by ${overflow}px`);
    };
    /* Customer Follow-ups is a queue beside a call panel (DESIGN-R1-G3): a
       task is chosen from the "Follow-up queue" listbox and opens in the Call
       panel, or below 768px in a drawer titled with the customer's name. */
    const phoneWidth = () => page.viewportSize().width < 768;
    const queueOption = (name) => main().getByRole('listbox', { name: 'Follow-up queue', exact: true }).getByRole('option').filter({ hasText: name }).first();
    const taskView = (name) => (phoneWidth() ? page.getByRole('dialog', { name, exact: true }) : main().getByRole('region', { name: 'Call panel', exact: true }));
    /* Open Customer 360: a link in the panel; an icon button in the drawer header. */
    const openProfile = (name) => taskView(name).getByRole(phoneWidth() ? 'button' : 'link', { name: 'Open Customer 360', exact: true });
    const expandTask = async (name) => {
        await queueOption(name).click();
        await taskView(name).getByText(/^ID \S+ · /).first().waitFor();
    };
    const collapseTask = async (name) => {
        if (phoneWidth()) {
            await taskView(name).getByRole('button', { name: 'Close', exact: true }).click();
            await taskView(name).waitFor({ state: 'detached' });
        } else {
            await taskView(name).getByRole('button', { name: 'Close task', exact: true }).click();
            await taskView(name).getByText('Choose a follow-up from your queue', { exact: true }).waitFor();
        }
    };
    /* The CRM group may render collapsed: open it before looking for a link. */
    const navLinks = async (href) => {
        const links = page.locator(`nav a[href="${href}"], aside a[href="${href}"]`);
        if (await links.count()) return links.count();
        const group = page.getByRole('button', { name: /^CRM\b/ }).first();
        if (await group.count()) await group.click();
        return links.count();
    };

    for (const width of WIDTHS) {
        await signIn(USERS.rso, width);
        report.requests = [];

        /* 1. Follow-ups: the closed task's customer is outside the RSO's scope,
           so its call panel (or drawer) offers no Open Customer 360. */
        await page.goto(`${base}/crm/follow-ups`);
        await queueOption(CLOSED_NAME).waitFor();
        await expandTask(CLOSED_NAME);
        assert.equal(await openProfile(CLOSED_NAME).count(), 0, `Out-of-scope customer has no profile control at ${width}`);
        await collapseTask(CLOSED_NAME);

        /* 2. An unassigned task masks the number and offers no dial action. */
        await expandTask(UNASSIGNED_NAME);
        const unassignedView = taskView(UNASSIGNED_NAME);
        const maskedNumber = unassignedView.getByText('******0012', { exact: true }).first();
        await maskedNumber.waitFor();
        await unassignedView.getByText(/The number is masked because this follow-up is not assigned to you/).first().waitFor();
        assert.equal(await unassignedView.getByRole('button', { name: 'Dial on phone', exact: true }).first().isDisabled(), true, 'No dial action on a masked number');
        await collapseTask(UNASSIGNED_NAME);

        /* 3. Open the assigned customer's profile from the task. */
        await expandTask(ASSIGNED_NAME);
        await taskView(ASSIGNED_NAME).getByText('+91 90000 00014', { exact: true }).first().waitFor();
        assert.equal(await openProfile(ASSIGNED_NAME).count(), 1, `In-scope customer offers Open Customer 360 at ${width}`);
        await openProfile(ASSIGNED_NAME).click();
        await page.waitForURL((url) => url.pathname === `/crm/customer/${KEY}`);
        const identityCard = region('Customer Identity');
        await identityCard.getByText('Source record', { exact: true }).waitFor();
        const history = region('All available history');
        await history.getByText(/^Within your access · History start not confirmed · older history may be missing$/).waitFor();
        const identityText = await identityCard.innerText();
        assert.match(identityText, /Your customers and assigned follow-ups/, 'The access chip names the RSO scope');
        assert.match(identityText, /\*{6}0014/);
        assert.match(identityText, /c\*\*\*@example\.invalid/);
        assert.match(identityText, /Masked for your role · full value on your assigned calls/);
        assert.doesNotMatch(identityText, /90000 00014|charu\.access/, 'The full contact never renders for the RSO');
        assert.equal(await identityCard.getByRole('link', { name: 'Correct date', exact: true }).count(), 0, 'Correct date is a manager tool');
        await noOverflow(`RSO profile at ${width}`);
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `customer360-access-rso-${width}.png`), fullPage: true });
        const rsoBills = await billsTabText();
        assert.match(rsoBills, /Within your access · latest 10-Jun-2025/i, 'The linked-bill KPI is labelled as the viewer access');
        assert.doesNotMatch(rsoBills, /All available bill records/i);
        await noOverflow(`RSO Bills tab at ${width}`);
        /* 'Log a call' opens the RSO's own assigned task with the call form
           ready; on their assigned task the number is shown in full (OQ-05). */
        if ([360, 1440].includes(width)) {
            await identityCard.locator('.customer360-actions').getByRole('button', { name: 'Log a call', exact: true }).click();
            await page.waitForURL((url) => url.pathname === '/crm/follow-ups');
            await page.getByRole('form', { name: 'Log a call form', exact: true }).waitFor({ timeout: 45000 });
            await page.getByText('+91 90000 00014', { exact: true }).first().waitFor();
            await noOverflow(`RSO Log a call hand-off at ${width}`);
        }

        /* 4. The RSO's directory: labelled, masked, no link coverage. */
        await page.goto(`${base}/crm/customers`);
        await main().getByText(/Counts, linked bills and eligible purchases cover these customers only/).waitFor();
        const directoryText = await main().innerText();
        assert.match(directoryText, /Within your access · customers you own or have a follow-up assigned for/);
        assert.match(directoryText, /Phone and email are masked for your role/);
        assert.doesNotMatch(directoryText, /9000000012|90000 00014/);
        assert.equal(await page.getByRole('button', { name: /^Data coverage/ }).count(), 0, 'No CEO-only link coverage card');
        assert.equal(report.requests.some((entry) => entry.endpoint === '/crm/customers/coverage'), false, 'Link coverage is never requested');
        if (width >= 768) {
            const search = page.locator('#customer-directory-panel-customers .ax-appbar-tools').getByRole('searchbox', { name: 'Find customer', exact: true });
            assert.match(await search.getAttribute('placeholder'), /full mobile, exact email/);
        }
        await noOverflow(`RSO directory at ${width}`);

        /* 5. A customer outside the scope: one error with retry, no sections
           and no related read (the in-scope profile's Overview reads are
           cleared from the log first). */
        report.requests = [];
        await page.goto(`${base}/crm/customer/${OUT_OF_SCOPE_KEY}`);
        await region('Customer Identity').getByText('Customer profile could not load', { exact: true }).waitFor();
        assert.equal(await page.getByRole('region', { name: 'Bills', exact: true }).count(), 0);
        assert.equal(report.requests.some((entry) => entry.endpoint === '/crm/customers/records'), false, 'No related records are requested for an out-of-scope profile');
        report.checks.push({ width, rsoFollowUpLinks: 'pass', rsoMaskedDial: 'pass', rsoProfileWithinAccess: 'pass', rsoMaskedContacts: 'pass', rsoDirectory: 'pass', outOfScope: 'pass', overflow: 'pass' });
    }

    /* 6. Sidebar: the RSO reaches the directory from the CRM group. */
    await signIn(USERS.rso, 1440);
    await page.goto(`${base}/crm/follow-ups`);
    await main().getByText(CLOSED_NAME, { exact: true }).first().waitFor();
    assert.ok(await navLinks('/crm/customers') >= 1, 'Customer Directory is in the RSO navigation');
    assert.equal(await page.locator('a[href="/crm/customer-mis"]').count(), 0, 'The Customer MIS stays CEO-only');
    report.checks.push({ rsoNavigation: 'pass' });

    /* 6a. Phone layout (owner, 24-Sep-2026): what an RSO sees - the masked
       profile, the scoped directory, the masked task drawer and the
       out-of-scope error - at 360 / 390 / 430 on a touch screen
       (helpers/mobile-probe.mjs). The drawer covers the page on purpose, so
       that state skips the floating check. */
    for (const [label, route, ready, checks] of [
        ['rso profile', `/crm/customer/${KEY}`, () => region('Customer Identity').getByText('Source record', { exact: true }).waitFor()],
        ['rso directory', '/crm/customers', () => main().getByText(/Counts, linked bills and eligible purchases cover these customers only/).waitFor()],
        ['rso masked task', '/crm/follow-ups', async () => {
            await expandTask(UNASSIGNED_NAME);
            await taskView(UNASSIGNED_NAME).getByText(/The number is masked because this follow-up is not assigned to you/).first().waitFor();
        }, DIALOG_CHECKS],
        ['rso out of scope', `/crm/customer/${OUT_OF_SCOPE_KEY}`, () => region('Customer Identity').getByText('Customer profile could not load', { exact: true }).waitFor()],
    ]) {
        await sweepPhoneAll(page, `customer360-access ${label}`, {
            results: report.phoneLayout,
            shots: output,
            ...(checks ? { checks } : {}),
            open: async () => { await page.goto(`${base}${route}`); await ready(); },
        });
    }
    report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });

    /* 6b. The earliest open task is another employee's (review fix, U069;
       owner decision 14-Sep: Customer 360 is role-scoped). */
    for (const width of [360, 1440]) {
        sharedOwnTask = true;
        await signIn(USERS.rso, width);
        report.requests = [];
        await page.goto(`${base}/crm/customer/${SHARED_KEY}`);
        await region('Customer Identity').getByText('Source record', { exact: true }).waitFor();
        await nextActionCard().getByText('Synthetic own callback', { exact: true }).waitFor();
        const card = await nextActionCard().innerText();
        assert.doesNotMatch(card, /another RSO|Synthetic Other RSO/, 'The other employee task is not offered to the RSO');
        assert.match(card, /Synthetic RSO/);
        assert.equal(await logCallButton().isDisabled(), false);
        await noOverflow(`RSO shared-task profile at ${width}`);
        await logCallButton().click();
        await page.waitForURL((url) => url.pathname === '/crm/follow-ups');
        await page.getByRole('form', { name: 'Log a call form', exact: true }).waitFor({ timeout: 45000 });
        assert.equal(await page.getByText(/Follow-up not found or outside your access/).count(), 0);
        await page.getByText('+91 90000 00016', { exact: true }).first().waitFor();
        assert.equal(report.requests.some((entry) => entry.endpoint === '/crm/follow-ups/104'), false, 'The other employee task is never opened');
        assert.ok(report.requests.some((entry) => entry.endpoint === '/crm/follow-ups/105'), 'The hand-off opens the RSO own task');
        await noOverflow(`RSO shared-task hand-off at ${width}`);

        /* No task of their own (D-Customer-360-profile-web-3): with follow-ups
           loaded and no task this viewer can call, 'Log a call' is not rendered
           at all and 'Add follow-up' becomes the primary action; the Next action
           card says why. The counts still show the other employee's open task. */
        sharedOwnTask = false;
        await page.goto(`${base}/crm/customer/${SHARED_KEY}`);
        await region('Customer Identity').getByText('Source record', { exact: true }).waitFor();
        await nextActionCard().getByText(/not on your follow-up list/).waitFor();
        const noOwnActions = region('Customer Identity').locator('.customer360-actions');
        assert.deepEqual(await noOwnActions.getByRole('button').evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label') || button.textContent.trim())),
            ['Add follow-up', 'Refresh profile'], 'No Log a call when the viewer has no callable task');
        assert.equal(await logCallButton().count(), 0);
        assert.match(await nextActionCard().innerText(),
            /No open follow-up for you · 1 open follow-up for this customer is not on your follow-up list\./);
        assert.equal(await nextActionCard().getByRole('button', { name: 'Add follow-up', exact: true }).count(), 1,
            'The Next action card offers Add follow-up instead');
        assert.match(await region('Current').innerText(), /Overdue tasks\s+1/i, 'The overdue count still covers every open task');
        await noOverflow(`RSO no-own-task profile at ${width}`);
        if (width === 1440) await page.screenshot({ path: path.join(output, 'customer360-access-rso-no-own-task-1440.png'), fullPage: true });
        report.checks.push({ width, rsoOwnActionTask: 'pass', rsoNoOwnTaskReason: 'pass' });
    }
    sharedOwnTask = true;

    /* 7. A branch manager: full contacts and the manager-only Correct date link. */
    for (const width of [360, 1440]) {
        await signIn(USERS.manager, width);
        await page.goto(`${base}/crm/customer/${KEY}`);
        const identityCard = region('Customer Identity');
        await identityCard.getByText('Source record', { exact: true }).waitFor();
        const text = await identityCard.innerText();
        assert.match(text, /\+91 90000 00014/);
        assert.match(text, /charu\.access@example\.invalid/);
        assert.doesNotMatch(text, /Masked for your role/);
        assert.match(text, /Customers of your showrooms/);
        assert.equal(await identityCard.getByRole('link', { name: 'Correct date', exact: true }).count(), 1, 'Managers correct dates');
        /* The shared customer: a manager opens every task, so the earliest (another RSO's) is the next action. */
        await page.goto(`${base}/crm/customer/${SHARED_KEY}`);
        await nextActionCard().getByText('Synthetic thank-you by another RSO', { exact: true }).waitFor();
        assert.match(await nextActionCard().innerText(), /Synthetic Other RSO/);
        assert.equal(await logCallButton().isDisabled(), false);
        await page.goto(`${base}/crm/customer/${KEY}`);
        await identityCard.getByText('Source record', { exact: true }).waitFor();
        await region('All available history').getByText(/^Within your access · /).waitFor();
        assert.match(await billsTabText(), /Within your access · latest 10-Jun-2025/i);
        await page.goto(`${base}/crm/follow-ups`);
        await main().getByText(CLOSED_NAME, { exact: true }).first().waitFor();
        await expandTask(UNASSIGNED_NAME);
        await taskView(UNASSIGNED_NAME).getByText('9000000012', { exact: true }).first().waitFor();
        assert.equal(await taskView(UNASSIGNED_NAME).getByRole('button', { name: 'Dial on phone', exact: true }).first().isDisabled(), false, 'Managers dial any in-scope task');
        await noOverflow(`Manager follow-ups at ${width}`);
        report.checks.push({ width, managerFullContacts: 'pass', managerCorrectDate: 'pass' });
    }

    /* 8. An admin: every customer, so no "Within your access" label, and no link coverage. */
    await signIn(USERS.admin, 1440);
    await page.goto(`${base}/crm/customer/${KEY}`);
    await region('Customer Identity').getByText('Source record', { exact: true }).waitFor();
    const adminHistory = await region('All available history').innerText();
    assert.doesNotMatch(adminHistory, /Within your access/i);
    const adminBills = await billsTabText();
    assert.match(adminBills, /All available bill records · latest/i);
    assert.doesNotMatch(adminBills, /Within your access/i);
    await page.goto(`${base}/crm/customers`);
    await main().getByRole('link', { name: ASSIGNED_NAME, exact: true }).first().waitFor();
    assert.doesNotMatch(await main().innerText(), /Within your access|masked for your role/);
    assert.equal(await page.getByRole('button', { name: /^Data coverage/ }).count(), 0, 'Admins see customers, not CEO-only link coverage');
    report.checks.push({ adminFullBusiness: 'pass', adminNoCoverage: 'pass' });

    /* 9. Inventory is not a Customer 360 role: the route sends it away before any customer read. */
    await signIn(USERS.inventory, 1440);
    report.requests = [];
    await page.goto(`${base}/crm/customers`);
    await page.waitForURL((url) => url.pathname === '/unauthorized');
    await page.goto(`${base}/crm/customer/${KEY}`);
    await page.waitForURL((url) => url.pathname === '/unauthorized');
    assert.equal(report.requests.some((entry) => entry.endpoint.startsWith('/crm/customer')), false, 'Inventory makes no customer request');
    assert.equal(await navLinks('/crm/customers'), 0, 'No Customer Directory link for inventory');
    report.checks.push({ inventoryRefused: 'pass' });

    report.confirmCalls += await page.evaluate(() => window.__confirmCalls || 0);
    report.liveEvents = { ...liveEventsStats };
    assert.deepEqual(report.writes, [], 'The pages only read; the realtime ticket is the one allowed POST');
    assert.equal(report.confirmCalls, 0, 'window.confirm is never used');
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.blockedExternal, []);
} catch (error) {
    report.failure = error.message;
    if (page) {
        report.failureBody = await page.locator('body').innerText().catch(() => 'Unavailable');
        await page.screenshot({ path: path.join(output, 'customer360-access-failure.png'), fullPage: true }).catch(() => {});
    }
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'customer360-access-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, writes: report.writes, liveEvents: report.liveEvents, pageErrors: report.pageErrors }, null, 2));
