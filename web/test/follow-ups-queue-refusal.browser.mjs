/* Customer Follow-ups: list refusals and the dial note of a closed task
 * (DESIGN-R2-G3 review fix, 20-Sep-2026). Every /api call is intercepted with
 * synthetic data; no backend, database or external service is reached and
 * any other origin is aborted. The only write answered is the realtime
 * ticket; any other write is recorded and fails the run.
 *
 * Covers:
 *   D-Calling-workspace-deskto-12  a list refusal (a 4xx such as a filter
 *     the server does not accept) shows the server's own reason and is not
 *     retried; a 5xx still reads "Try again; if it keeps failing, tell your
 *     manager." after the app's one retry.
 *   D-Calling-workspace-mobile-7  the dial note waits for the form only while
 *     the detail is loading or failed: on a loaded closed task (no call log
 *     for an RSO; Reopen for a manager) it never says "once the form loads"
 *     or "log it below".
 * Width 1440 without horizontal overflow. */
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
clearStaleFailure(output, 'follow-ups-queue-refusal-failure.png');

const RSO = { id: 8, role: 'user', account_type: 'employee', full_name: 'Synthetic Agent', role_display: 'RSO', branch_ids: [999], emp_code: '0008' };
const MANAGER = { id: 20, role: 'branch_manager', account_type: 'employee', full_name: 'Synthetic Manager', role_display: 'Branch Manager', branch_ids: [999], emp_code: '0020' };
const report = { fixtureOnly: true, checks: [], pageErrors: [], blockedExternal: [], unexpectedWrites: [], listRequests: [], phoneLayout: [] };
const OPEN = 'Synthetic Open Customer';
const CLOSED = 'Synthetic Closed Customer';
const REFUSAL = 'Choose a valid follow-up state.';
const inHours = (hours) => new Date(Date.now() + hours * 3_600_000).toISOString();
const istDay = (at) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
const taskRow = (id, values) => ({
    id, workflow: 'manual_follow_up', task_state: 'assigned', version: 1, source_type: 'manual', source_ref: null, branch_id: 999, branch_code: 'QA',
    due_at: inHours(1), attempt_count: 0, last_outcome: null, last_attempt_at: null, other_active_tasks: 0, claim_active: false, claimed_by_name: null,
    claimed_at: null, overdue: false, assignee_name: 'Synthetic Agent', assigned_employee_id: 8, customer_id: `4${id}`, unique_customer_id: `999/0000${id}`,
    customer_code: `0000${id}`, customer_name: `Synthetic Customer ${id}`, reason: `Synthetic reason ${id}`, mobile: '0000000000', contact_masked: false,
    customer_profile_access: true, ...values,
});
const tasks = () => [
    taskRow('4', { customer_name: OPEN }),
    taskRow('7', { customer_name: CLOSED, task_state: 'completed', completed_at: inHours(-2), due_at: inHours(-3) }),
];
const detail = (id) => ({
    task: tasks().find((row) => row.id === String(id)) || taskRow(String(id)),
    history: [], total: 0, page: 1, perPage: 15, pages: 0, telephony: 'manual_logging_only',
    dispositions: [{ value: 'satisfied', label: 'Satisfied' }], claim_lease_minutes: 30, contact_actions: { can_set: false, can_clear: false },
    context: {
        other_active_tasks: [], kitty_accounts: [], occasions: [], unavailable: [], source: { type: 'manual', ref: null },
        recent_customer_calls: [], recent_scheme_calls: [],
        bill_context: { purchase_status: 'ok', eligible_bills: 1, eligible_net: 86400, last_bill_date: '2026-09-13', stale: false },
        bill_context_reason: null, recent_bills: null, recent_bills_reason: 'restricted',
    },
});
const COUNTS = { due_today: 1, overdue: 0, thank_you: 0, active: 1 };
const options = {
    showrooms: [{ branch_id: 999, code: 'QA', name: 'Synthetic showroom' }], assignees: [], assignee_filter: false, bill_references: true,
    workflows: ['manual_follow_up'], outcomes: ['connected', 'no_answer', 'busy', 'switched_off', 'wrong_number'],
    call_results: ['connected', 'no_answer', 'busy', 'switched_off', 'wrong_number'], queue_counts: Object.keys(COUNTS),
    dispositions: [{ value: 'satisfied', label: 'Satisfied' }], next_actions: ['callback'], claim_lease_minutes: 30, attempt_backdate_hours: 24,
    timezone: 'Asia/Kolkata',
};
/* 'normal', 'refused' (400 with the server's reason) or 'error' (a plain 500). */
let listMode = 'normal';

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
try {
    const open = async (user) => {
        const context = await browser.newContext({ timezoneId: 'Asia/Kolkata' });
        await context.addInitScript(({ value, origin }) => {
            if (window.location.origin !== origin) return;
            localStorage.setItem('sunaar.token', 'isolated-follow-ups-queue-refusal-fixture');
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
                report.unexpectedWrites.push(`${request.method()} ${endpoint}`);
                return route.fulfill({ status: 405, json: { message: 'Unexpected write in the queue-refusal fixture.' } });
            }
            let data = { rows: [], total: 0, pages: 0, page: 1, perPage: 15 };
            if (endpoint === '/auth/me') data = { user };
            else if (endpoint === '/crm/follow-ups/filter-options') data = options;
            else if (/^\/crm\/follow-ups\/\d+$/.test(endpoint)) data = detail(endpoint.split('/').pop());
            else if (endpoint === '/crm/follow-ups') {
                report.listRequests.push({ mode: listMode, search: url.search });
                if (listMode === 'refused') return route.fulfill({ status: 400, json: { message: REFUSAL, field: 'state' } });
                if (listMode === 'error') return route.fulfill({ status: 500, json: { message: 'Synthetic list failure.' } });
                const rows = tasks();
                data = { rows, total: rows.length, pages: 1, page: 1, perPage: 15, timezone: 'Asia/Kolkata', contact_eligibility: 'all',
                    contact_eligibility_default: true, contact_restricted_skipped: null, search: null, search_bills: null, counts: COUNTS };
            } else if (endpoint === '/crm/work-queue') {
                data = { view: 'today', business_date: istDay(Date.now()), rows: [], total: 0, pages: 0, page: 1, perPage: 15,
                    counts: { today: 1, overdue: 0 }, summary: { tasks: 1, scheme_callbacks: 0, occasions: 0 } };
            }
            return route.fulfill({ status: 200, json: data });
        });
        page = await context.newPage();
        page.setDefaultTimeout(15000);
        page.setDefaultNavigationTimeout(60000);
        page.on('pageerror', (error) => report.pageErrors.push(error.message));
        return context;
    };
    const main = () => page.locator('#main-content');
    const queue = () => main().getByRole('listbox', { name: 'Follow-up queue', exact: true });
    const option = (name) => queue().getByRole('option').filter({ hasText: name });
    const callPanel = () => main().getByRole('region', { name: 'Call panel', exact: true });
    const load = async () => {
        await page.goto('about:blank');
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(`${base}/crm/follow-ups`);
    };
    const noOverflow = async (label) => {
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.ok(overflow <= 0, `${label}: page overflows by ${overflow}px`);
    };
    /* The note once it reads `expected`: a note that still waits for the
       form after the detail loaded never matches, and the wait fails. */
    const dialNote = async (expected) => {
        const note = callPanel().locator('p.customer360-note').filter({ hasText: /Opens your phone's dialer/ }).filter({ hasText: expected });
        await note.waitFor();
        return note.innerText();
    };

    /* ── An RSO: a closed task takes no call log, and the note says so. ── */
    const rsoContext = await open(RSO);
    await load();
    await option(CLOSED).waitFor({ timeout: 45000 });
    await option(CLOSED).click();
    const closedNote = await dialNote('This follow-up is closed');
    assert.match(closedNote, /This follow-up is closed, so no call is logged on it\./, closedNote);
    assert.doesNotMatch(closedNote, /once the form loads|log it below|reopen it/);
    assert.equal(await callPanel().getByRole('form').count(), 0, 'no action form for an RSO on a closed task');
    assert.equal(await callPanel().getByRole('region', { name: 'Log a call', exact: true }).count(), 0, 'no loading or error card once the detail loaded');
    await option(OPEN).click();
    await callPanel().getByRole('form', { name: 'Log a call form', exact: true }).waitFor();
    assert.match(await dialNote('so log it below'), /The app cannot see whether the call connected, so log it below\./, 'an open task still points at its call log');
    await noOverflow('Closed task at 1440');
    await page.screenshot({ path: path.join(output, 'follow-ups-queue-refusal-closed-1440.png'), fullPage: true });
    report.checks.push({ role: 'RSO', closedTaskNote: 'pass', openTaskNote: 'pass' });

    /* deskto-12: a refusal shows the server's reason and is not retried. */
    listMode = 'refused';
    report.listRequests.length = 0;
    await load();
    const queuePanel = main().locator('#follow-ups-queue-panel');
    await queuePanel.getByText(REFUSAL, { exact: true }).waitFor({ timeout: 45000 });
    await queuePanel.getByText('Follow-ups could not load', { exact: true }).waitFor();
    assert.doesNotMatch(await queuePanel.innerText(), /if it keeps failing|migration/);
    /* The app retries a transient failure once, 1.5 s later: wait past that. */
    await page.waitForTimeout(2500);
    const refusedCalls = report.listRequests.filter((entry) => entry.mode === 'refused');
    const perQuery = refusedCalls.reduce((all, entry) => ({ ...all, [entry.search]: (all[entry.search] || 0) + 1 }), {});
    assert.ok(refusedCalls.length >= 1 && Object.values(perQuery).every((count) => count === 1), `a refusal is not retried: ${JSON.stringify(perQuery)}`);
    report.checks.push({ listRefusal: 'pass', retried: false });
    /* Phone layout (owner, 24-Sep-2026): the refused queue, its reason and
       the page around it, at 360 / 390 / 430 on a touch screen
       (helpers/mobile-probe.mjs). */
    await sweepPhoneAll(page, 'follow-ups-queue-refusal refused', {
        results: report.phoneLayout,
        shots: output,
        open: async () => {
            await page.goto(`${base}/crm/follow-ups`);
            await queuePanel.getByText(REFUSAL, { exact: true }).waitFor({ timeout: 45000 });
        },
    });

    /* A 5xx still reads as a plain retry, after the app's one retry. */
    listMode = 'error';
    report.listRequests.length = 0;
    await load();
    await queuePanel.getByText('Try again; if it keeps failing, tell your manager.', { exact: true }).waitFor({ timeout: 45000 });
    assert.doesNotMatch(await queuePanel.innerText(), /Synthetic list failure|Choose a valid/);
    const errorCalls = report.listRequests.filter((entry) => entry.mode === 'error');
    const errorPerQuery = errorCalls.reduce((all, entry) => ({ ...all, [entry.search]: (all[entry.search] || 0) + 1 }), {});
    assert.ok(Object.values(errorPerQuery).some((count) => count === 2), `a 5xx is retried once: ${JSON.stringify(errorPerQuery)}`);
    report.checks.push({ listServerError: 'pass', retried: true });
    listMode = 'normal';
    report.rsoConfirmCalls = await page.evaluate(() => window.__confirmCalls || 0);
    await rsoContext.close();

    /* ── A manager: a closed task offers Reopen, and the note says so. ── */
    const managerContext = await open(MANAGER);
    await load();
    await option(CLOSED).waitFor({ timeout: 45000 });
    await option(CLOSED).click();
    await callPanel().getByRole('form', { name: 'Reopen task form', exact: true }).waitFor();
    const managerNote = await dialNote('This follow-up is closed');
    assert.match(managerNote, /This follow-up is closed, so no call is logged on it; reopen it to log one\./, managerNote);
    assert.doesNotMatch(managerNote, /once the form loads|log it below/);
    report.checks.push({ role: 'branch_manager', closedTaskNote: 'pass' });
    /* Phone layout: the closed task's drawer with its Reopen form. The drawer
       covers the page on purpose, so it skips the floating check. */
    await sweepPhoneAll(page, 'follow-ups-queue-refusal reopen drawer', {
        results: report.phoneLayout,
        shots: output,
        checks: DIALOG_CHECKS,
        open: async () => {
            await page.goto(`${base}/crm/follow-ups`);
            await option(CLOSED).click({ timeout: 45000 });
            await page.getByRole('dialog').getByRole('form', { name: 'Reopen task form', exact: true }).waitFor();
        },
    });
    report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });
    report.managerConfirmCalls = await page.evaluate(() => window.__confirmCalls || 0);
    await managerContext.close();

    report.liveEvents = { ...liveEventsStats };
    assert.deepEqual(report.unexpectedWrites, [], 'only the realtime ticket is written');
    assert.equal(report.rsoConfirmCalls + report.managerConfirmCalls, 0, 'window.confirm is never used');
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.blockedExternal, []);
} catch (error) {
    report.failure = error.message;
    if (page) await page.screenshot({ path: path.join(output, 'follow-ups-queue-refusal-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'follow-ups-queue-refusal-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, unexpectedWrites: report.unexpectedWrites, liveEvents: report.liveEvents, pageErrors: report.pageErrors }, null, 2));
