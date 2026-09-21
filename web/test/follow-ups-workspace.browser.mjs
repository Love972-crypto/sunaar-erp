/* Customer Follow-ups as the canvas calling workspace (DESIGN-R1-G3,
 * 20-Sep-2026). Every /api call is intercepted with synthetic data; no
 * backend, database or external service is reached, and any other origin is
 * aborted. The writes this fixture answers are the realtime ticket POST and
 * the call log POST for task 3; any other write is recorded and fails the run.
 *
 * Covers the design items:
 *   D-Calling-workspace-deskto-1  "My queue" beside the call panel from the
 *     tablet breakpoint (768px) up: queue tabs, a customer finder, More
 *     filters behind a funnel button, one selectable row per task
 *     (aria-selected, row-selected background); the chosen task opens in the
 *     side panel outside any table, so the queue does not move, a list
 *     refetch never dims or resets the form, and a page change keeps the task
 *     open; the policy text sits behind a toggle. A queue tab keeps unapplied
 *     More filters entries; the collapsed regions exist for aria-controls;
 *     Close task returns focus to the task's row and waits for a save.
 *   D-Calling-workspace-deskto-2  gold for actions only: option chips are
 *     secondary buttons with an ink border and a radio dot; selected tabs are
 *     ink-filled; Save call log stays gold.
 *   D-Calling-workspace-deskto-5  "In progress · you" for your own claim, a
 *     lock chip "<name> is on this call · N min" with the lease end as its
 *     tooltip for a colleague's; no "Claimed for 30 minutes".
 *   D-Calling-workspace-mobile-1  on a 390px phone the task opens in a
 *     full-width drawer titled with the customer; its header holds "My queue
 *     · N due today" and a 44px external-link Open Customer 360 button beside
 *     Close; flat steps and no repeated name; the drawer's guard reads the
 *     call draft (never window.confirm) and no close path works while a save
 *     is in flight; closing returns to the queue with the row in view.
 * Queue due times always carry IST.
 *   D-Calling-workspace-mobile-2  the save bar: pinned in the drawer footer on
 *     phones with a full-width 48px Save call log beside Discard draft; on
 *     wider screens it is a direct child of the form.
 *   D-Calling-workspace-mobile-5  pill tones: workflow gold-soft, due time and
 *     "Logged by hand" neutral, previous remarks green only when the call got
 *     through.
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
clearStaleFailure(output, 'follow-ups-workspace-failure.png');

const user = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'QA Fixture', role_display: 'Super Admin', branch_ids: [] };
const report = { fixtureOnly: true, checks: [], pageErrors: [], blockedExternal: [], unexpectedWrites: [], writes: [], listQueries: [], lookups: [] };
const OWN = 'Synthetic Own Claim Customer';
const COLLEAGUE = 'Synthetic Colleague Claim Customer';
const OVERDUE = 'Synthetic Overdue Customer';
const DISPOSITIONS = [{ value: 'satisfied', label: 'Satisfied' }, { value: 'interested_in_more', label: 'Interested in more' }];
const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const inHours = (hours) => new Date(Date.now() + hours * 3_600_000).toISOString();
const taskRow = (id, values) => ({
    id, workflow: 'manual_follow_up', task_state: 'assigned', version: 1, source_type: 'manual', source_ref: null, branch_id: 999, branch_code: 'QA',
    due_at: inHours(1), attempt_count: 0, last_outcome: null, last_attempt_at: null, other_active_tasks: 0, claim_active: false, claimed_by_name: null,
    claimed_at: null, overdue: false, assignee_name: 'Synthetic Agent', assigned_employee_id: 8, customer_id: `4${id}`, unique_customer_id: `999/0000${id}`,
    customer_code: `0000${id}`, customer_name: `Synthetic Customer ${id}`, reason: `Synthetic reason ${id}`, mobile: '0000000000', contact_masked: false,
    customer_profile_access: true, ...values,
});
const tasks = () => [
    taskRow('1', { customer_name: OWN, task_state: 'in_progress', claim_active: true, claimed_by_type: 'admin', claimed_by_id: 999999, claimed_by_name: 'QA Fixture', claimed_at: minutesAgo(5) }),
    taskRow('2', { customer_name: COLLEAGUE, task_state: 'in_progress', claim_active: true, claimed_by_type: 'employee', claimed_by_id: 12, claimed_by_name: 'Priya Synthetic',
        claimed_at: minutesAgo(2), claim_expires_at: new Date(Date.now() + 28 * 60_000).toISOString() }),
    taskRow('3', { customer_name: OVERDUE, workflow: 'thank_you_purchase', due_at: minutesAgo(600), overdue: true, reason: 'Synthetic thank-you call for a new purchase' }),
];
const secondPage = () => [4, 5, 6].map((n) => taskRow(String(n), { customer_name: `Synthetic Second Page ${n}` }));
const detail = (id) => {
    const task = [...tasks(), ...secondPage()].find((row) => row.id === String(id)) || taskRow(String(id));
    return {
        task, history: [], total: 0, page: 1, perPage: 15, pages: 0, telephony: 'manual_logging_only', dispositions: DISPOSITIONS, claim_lease_minutes: 30,
        context: {
            other_active_tasks: [], kitty_accounts: [], occasions: [], source: { type: 'manual', ref: null }, unavailable: [],
            recent_customer_calls: [
                { id: '91', task_id: '8', business_outcome: 'connected', disposition: 'satisfied', remark: 'Synthetic reached remark', actor_name: 'Synthetic Agent', attempt_at: minutesAgo(3000) },
                { id: '92', task_id: '8', business_outcome: 'no_answer', disposition: null, remark: 'Synthetic unreached remark', actor_name: 'Synthetic Agent', attempt_at: minutesAgo(4000) },
            ],
            recent_scheme_calls: [{ event_id: '5', account_number: 'A1', call_result: 'busy', customer_outcome: null, call_status: 'busy', remark: 'Synthetic scheme remark', actor_name: 'Scheme Agent', created_at: minutesAgo(5000) }],
            bill_context: null, bill_context_reason: 'restricted', recent_bills: null, recent_bills_reason: 'restricted',
        },
    };
};
const options = {
    showrooms: [{ branch_id: 999, code: 'QA', name: 'Synthetic showroom' }], assignees: [{ id: 8, full_name: 'Synthetic Agent', emp_code: '0008' }], assignee_filter: true,
    bill_references: true, workflows: ['manual_follow_up', 'thank_you_purchase'], outcomes: ['connected', 'follow_up', 'no_answer', 'busy', 'switched_off', 'wrong_number'],
    dispositions: DISPOSITIONS, next_actions: ['callback'], claim_lease_minutes: 30, attempt_backdate_hours: 24, timezone: 'Asia/Kolkata',
};
const ALLOWED_WRITES = [['POST', /^\/crm\/follow-ups\/3\/calls$/]];
/* While set, the call log POST is answered only after this many ms, so a
   save in flight can be observed. */
let writeDelay = 0;
/* The task list's answer: 'normal', 'slow' (held until released), 'empty'
   or 'error', for the queue's loading, empty and error states. */
let listMode = 'normal';
let releaseList = () => {};
let listGate = Promise.resolve();

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
try {
    const context = await browser.newContext({ timezoneId: 'Asia/Kolkata' });
    await context.addInitScript(({ value, origin }) => {
        if (window.location.origin !== origin) return;
        localStorage.setItem('sunaar.token', 'isolated-follow-ups-workspace-fixture');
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
                return route.fulfill({ status: 405, json: { message: 'Unexpected write in the follow-ups workspace fixture.' } });
            }
            report.writes.push({ method, endpoint, body: request.postDataJSON() });
            if (writeDelay) await new Promise((resolve) => setTimeout(resolve, writeDelay));
            return route.fulfill({ status: 201, json: { task: { ...detail('3').task, version: 2 }, callId: '1' } });
        }
        let data = { rows: [], total: 0, pages: 0, page: 1, perPage: 15 };
        if (endpoint === '/auth/me') data = { user };
        else if (endpoint === '/crm/follow-ups/filter-options') data = options;
        else if (endpoint === '/crm/follow-ups/customers') {
            report.lookups.push(url.searchParams.get('q'));
            data = { rows: [{ unique_customer_id: '999/00003', customer_code: '00003', customer_name: OVERDUE, branch_code: 'QA', contact_restriction: null }] };
        } else if (/^\/crm\/follow-ups\/\d+$/.test(endpoint)) data = detail(endpoint.split('/').pop());
        else if (endpoint === '/crm/follow-ups' && listMode !== 'normal') {
            if (listMode === 'slow') await listGate;
            if (listMode === 'error') return route.fulfill({ status: 500, json: { message: 'Synthetic list failure.' } });
            data = { rows: [], total: 0, pages: 0, page: 1, perPage: 15, timezone: 'Asia/Kolkata', contact_eligibility: 'all', contact_restricted_skipped: null };
        } else if (endpoint === '/crm/follow-ups') {
            const params = Object.fromEntries(url.searchParams);
            report.listQueries.push(params);
            const pageNo = Number(params.page) || 1;
            const rows = params.state === 'overdue' ? tasks().filter((row) => row.overdue)
                : params.customerId ? tasks().filter((row) => row.unique_customer_id === params.customerId)
                    : pageNo === 2 ? secondPage() : tasks();
            const paged = !params.customerId && params.state !== 'overdue';
            data = { rows, total: paged ? 6 : rows.length, pages: paged ? 2 : (rows.length ? 1 : 0), page: paged ? pageNo : 1, perPage: 3, timezone: 'Asia/Kolkata',
                contact_eligibility: 'all', contact_eligibility_default: true, contact_restricted_skipped: null };
        } else if (endpoint === '/crm/work-queue') {
            data = { view: url.searchParams.get('view') || 'today', business_date: '2026-09-20', rows: [], total: 0, pages: 0, page: 1, perPage: 15,
                counts: { today: 5, overdue: 1 }, summary: { tasks: 3, scheme_callbacks: 1, occasions: 1 } };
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
    const cssValue = (property, value) => page.evaluate(([prop, val]) => {
        const probe = document.createElement('span');
        probe.style.setProperty(prop, val);
        probe.style.borderStyle = 'solid';
        document.body.append(probe);
        const computed = getComputedStyle(probe).getPropertyValue(prop);
        probe.remove();
        return computed;
    }, [property, value]);
    const noOverflow = async (label) => {
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.ok(overflow <= 0, `${label}: page overflows by ${overflow}px`);
    };
    const load = async (width) => {
        await page.goto('about:blank');
        await page.setViewportSize({ width, height: 844 });
        await page.goto(`${base}/crm/follow-ups`);
        await option(OVERDUE).waitFor({ timeout: 45000 });
        await page.evaluate(() => document.fonts.ready);
    };
    /* More filters inside the narrow queue card: every field keeps a usable
       width (never squeezed beside the actions) and Reset / Apply sit below. */
    const filterLayoutFits = async (width) => {
        const layout = await main().locator('#follow-ups-more-filters').evaluate((node) => {
            const fields = node.querySelector('.app-filter-bar__fields').getBoundingClientRect();
            const actions = node.querySelector('.app-filter-bar__actions').getBoundingClientRect();
            const widths = [...node.querySelectorAll('.app-filter-bar__fields :is(.ss-trigger, .date-display-input-wrap)')].map((element) => element.getBoundingClientRect().width);
            return { count: widths.length, narrowest: Math.min(...widths), actionsBelow: actions.top >= fields.bottom - 1 };
        });
        assert.ok(layout.count >= 6, `More filters shows its fields at ${width} (${layout.count})`);
        assert.ok(layout.narrowest >= 150, `Every filter field keeps a usable width at ${width} (${layout.narrowest}px)`);
        assert.ok(layout.actionsBelow, `Reset and Apply sit below the fields at ${width}`);
    };
    const waitFor = async (check, label) => {
        for (let attempt = 0; attempt < 100; attempt++) {
            if (await check()) return;
            await page.waitForTimeout(100);
        }
        assert.fail(label);
    };

    /* ── Desktop 1440 ───────────────────────────────────────────────────── */
    await load(1440);
    const queueCard = main().getByRole('region', { name: 'My queue', exact: true });
    const callPanel = main().getByRole('region', { name: 'Call panel', exact: true });
    assert.equal(await main().getByRole('table').count(), 0, 'No task table: the queue is a list');
    assert.equal(await main().getByRole('button', { name: /^Show Actions and history/ }).count(), 0, 'No row expansion');
    await callPanel.getByText('Choose a follow-up from your queue', { exact: true }).waitFor();
    const queueTabs = queueCard.getByRole('tablist', { name: 'Follow-up queue', exact: true });
    /* Four tabs since the ninth batch: OWNER_DECISIONS_2026-09-14.md, "Calling:
       queue tabs" — Due today / Overdue / Thank-you / All active. */
    assert.deepEqual(await queueTabs.getByRole('tab').evaluateAll((nodes) => nodes.map((node) => node.textContent.trim())), ['Due today', 'Overdue', 'Thank-you', 'All active']);
    assert.equal(await queueTabs.getByRole('tab', { name: 'All active', exact: true }).getAttribute('aria-selected'), 'true');

    /* deskto-2: selected tabs are ink-filled, never gold. */
    const ink = await cssValue('background-color', 'var(--color-text)');
    for (const selectedTab of [page.getByRole('tab', { name: 'Follow-up tasks', exact: true }), queueTabs.getByRole('tab', { name: 'All active', exact: true })]) {
        assert.equal(await selectedTab.evaluate((node) => getComputedStyle(node).backgroundColor), ink, 'A selected tab is ink-filled');
    }
    assert.match(await main().innerText(), /Choose a follow-up to call or update it/);
    assert.doesNotMatch(await main().innerText(), /Each celebration day/, 'The long queue policy is behind a toggle');
    /* A collapsed region still exists, so aria-controls names a real element. */
    const controlsExist = (button) => button.evaluate((node) => {
        const id = node.getAttribute('aria-controls');
        return Boolean(id) && id.split(/\s+/).every((part) => document.getElementById(part));
    });
    const rulesToggle = main().getByRole('button', { name: 'Queue rules', exact: true });
    assert.equal(await controlsExist(rulesToggle), true, 'Queue rules controls an element that exists while collapsed');
    await rulesToggle.click();
    assert.match(await main().innerText(), /Each celebration day/);

    /* Queue due times always say IST, today's and other days' alike. */
    const dues = await queue().locator('.customer360-queue__due').allInnerTexts();
    assert.ok(dues.length >= 3 && dues.every((text) => /^due .+ IST$/.test(text)), `Every queue due time carries IST (${dues.join(' | ')})`);

    /* deskto-5: claim labels. */
    assert.match(await option(OWN).innerText(), /In progress · you/i);
    const colleague = option(COLLEAGUE).locator('.customer360-claim');
    assert.match(await colleague.innerText(), /Priya Synthetic is on this call · [23] min/i);
    assert.match(await colleague.getAttribute('title'), /^Claim ends \d{2}:\d{2} IST$/);
    assert.equal(await colleague.locator('svg').count(), 1, 'A lock icon marks a colleague\'s claim');
    assert.doesNotMatch(await main().innerText(), /Claimed for \d+ minutes/);

    /* deskto-1: More filters behind the funnel button. */
    const moreFilters = queueCard.getByRole('button', { name: 'More filters', exact: true });
    assert.equal(await moreFilters.getAttribute('aria-expanded'), 'false');
    assert.equal(await controlsExist(moreFilters), true, 'More filters controls an element that exists while collapsed');
    assert.equal(await main().getByRole('combobox', { name: 'Task state', exact: true }).count(), 0);
    await moreFilters.click();
    await main().getByRole('combobox', { name: 'Task state', exact: true }).waitFor();
    assert.equal(await moreFilters.getAttribute('aria-expanded'), 'true');
    await filterLayoutFits(1440);
    /* A queue tab applies its state at once and keeps what is still being
       typed into More filters (unapplied). */
    const dueFrom = main().locator('input[type="date"][aria-label="Due from · IST"]');
    await dueFrom.fill('2099-01-01');
    await main().getByText('Filters changed. Apply filters to update the queue.', { exact: true }).waitFor();
    const tabQueries = report.listQueries.length;
    await queueTabs.getByRole('tab', { name: 'Due today', exact: true }).click();
    await waitFor(async () => report.listQueries.slice(tabQueries).some((query) => query.state === 'due_today'), 'The Due today tab asks for due-today tasks');
    assert.ok(report.listQueries.slice(tabQueries).every((query) => !query.dueFrom), 'The unapplied due date is not sent');
    assert.equal(await dueFrom.inputValue(), '2099-01-01', 'A queue tab keeps the unapplied More filters entry');
    await main().getByText('Filters changed. Apply filters to update the queue.', { exact: true }).waitFor();
    await dueFrom.fill('');
    await queueTabs.getByRole('tab', { name: 'All active', exact: true }).click();
    await option(OVERDUE).waitFor();
    await moreFilters.click();

    /* deskto-1: choosing a task keeps the queue where it is. */
    /* Document position: the queue's own place on the page, whatever the scroll. */
    const queueTop = () => queue().evaluate((node) => {
        /* Every scrolling ancestor, the document element included. */
        let top = node.getBoundingClientRect().top;
        for (let element = node.parentElement; element; element = element.parentElement) top += element.scrollTop;
        return top;
    });
    const before = await queueTop();
    await option(OVERDUE).click();
    const form = callPanel.getByRole('form', { name: 'Log a call form', exact: true });
    await form.waitFor();
    const after = await queueTop();
    assert.ok(Math.abs(after - before) <= 1, `The queue does not move (${before} → ${after})`);
    assert.equal(await option(OVERDUE).getAttribute('aria-selected'), 'true');
    assert.equal(await option(OVERDUE).evaluate((node) => getComputedStyle(node).backgroundColor), await cssValue('background-color', 'var(--color-row-selected)'));
    assert.ok(await option(OWN).evaluate((node) => { const box = node.getBoundingClientRect(); return box.bottom > 0 && box.top < innerHeight; }), 'Other tasks stay in view');
    assert.equal(await callPanel.getByRole('heading', { level: 2, name: OVERDUE }).count(), 1, 'The customer is the panel heading (h2)');
    assert.equal(await main().getByRole('table').filter({ has: form }).count(), 0, 'The call form is not inside a table');

    /* deskto-2: option chips are white with an ink border and radio dot; Save stays gold. */
    const results = form.getByRole('radiogroup', { name: 'Call result', exact: true });
    /* Step 1 starts with nothing chosen ("Choose whether the call got through.
       Nothing is chosen for you." — D-Calling-workspace-deskto-4, and
       follow-ups-call-steps.browser.mjs asserts it), so the CHOSEN-option
       styling is measured on an option this fixture picks. "No answer" keeps
       step 2 on its unreached branch and changes nothing else on the form. */
    assert.equal(await results.getByRole('radio', { checked: true }).count(), 0, 'nothing is pre-selected');
    await results.getByRole('radio', { name: 'No answer', exact: true }).click();
    const checked = results.getByRole('radio', { checked: true });
    await checked.waitFor();
    /* The option chip transitions its border colour, so the computed style is
       read only once every transition has finished — a mid-flight grey would
       otherwise be compared against the resting ink. */
    const settle = async () => {
        await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== 'running'));
        await page.waitForTimeout(80);
    };
    await settle();
    const checkedStyle = await checked.evaluate((node) => ({ bg: getComputedStyle(node).backgroundColor, border: getComputedStyle(node).borderTopColor,
        dot: getComputedStyle(node, '::before').borderTopWidth, dotColour: getComputedStyle(node, '::before').borderTopColor }));
    assert.equal(checkedStyle.bg, await cssValue('background-color', 'var(--color-surface)'), 'A chosen option is not gold');
    assert.equal(checkedStyle.border, await cssValue('border-top-color', 'var(--color-text)'));
    assert.equal(checkedStyle.dot, '4px', 'A chosen option shows a filled radio dot');
    const unchecked = results.getByRole('radio', { checked: false }).first();
    assert.equal(await unchecked.evaluate((node) => getComputedStyle(node, '::before').borderTopWidth), '1px');
    assert.ok((await checked.boundingBox()).height >= 43.5, 'Options keep the 44px control height');
    const save = form.getByRole('button', { name: 'Save call log', exact: true });
    assert.equal(await save.evaluate((node) => getComputedStyle(node).backgroundColor), await cssValue('background-color', 'var(--color-accent-hover)'), 'Save call log stays gold');
    assert.equal(await form.locator('.app-button--primary').count(), 1, 'Save call log is the only gold control in the call form');

    /* mobile-5: chip tones. D-Calling-workspace-deskto-6 replaced this page's
       legacy `pill pill-*` family with the workspace's own token-built
       `.customer360-chip`, where the success tone is reserved for a call that
       actually reached the customer. Class TOKENS are compared rather than the
       whole attribute string: the thank-you chip also holds a
       `<span class="customer360-chip__icon">` and a chip may carry a non-tone
       modifier such as `.customer360-claim`. */
    const chipTones = (locator) => locator.evaluate((node) => [...node.classList].sort().join(' '));
    assert.equal(await chipTones(callPanel.locator('.customer360-chip', { hasText: 'Thank you purchase' }).first()), 'customer360-chip');
    assert.equal(await chipTones(callPanel.locator('.customer360-chip', { hasText: /^Due / })), 'customer360-chip');
    assert.equal(await chipTones(callPanel.locator('.customer360-chip', { hasText: 'Logged by hand' })), 'customer360-chip');
    const remarks = callPanel.getByRole('list', { name: 'Previous remarks', exact: true });
    await remarks.waitFor();
    assert.equal(await chipTones(remarks.locator('.customer360-chip', { hasText: /^Connected/ })), 'customer360-chip customer360-chip--success');
    assert.equal(await chipTones(remarks.locator('.customer360-chip', { hasText: /^No answer/ })), 'customer360-chip');
    assert.equal(await chipTones(remarks.locator('.customer360-chip', { hasText: /^Busy/ })), 'customer360-chip');
    assert.equal(await callPanel.locator('.pill').count(), 0, 'no legacy .pill survives in the call panel');

    /* mobile-2: the save bar is a direct child of the form. */
    assert.equal(await form.evaluate((node) => [...node.children].some((child) => child.classList.contains('customer360-form-footer'))), true);

    /* deskto-1: a refetch never dims or resets the form. */
    const remark = form.getByLabel('Remarks', { exact: true });
    await remark.fill('Synthetic desk remark');
    const queries = report.listQueries.length;
    await main().getByRole('button', { name: 'Refresh', exact: true }).click();
    await waitFor(async () => report.listQueries.length > queries, 'The queue refetched');
    await page.waitForTimeout(300);
    assert.equal(await remark.inputValue(), 'Synthetic desk remark', 'The remark survives a queue refetch');
    assert.equal(await form.evaluate((node) => {
        for (let element = node; element; element = element.parentElement) if (Number(getComputedStyle(element).opacity) < 1) return false;
        return true;
    }), true, 'Nothing above the form is dimmed');

    /* deskto-1: a page change keeps the chosen task open. */
    await queueCard.getByRole('button', { name: 'Next page', exact: true }).click();
    await option('Synthetic Second Page 4').waitFor();
    assert.match(await callPanel.innerText(), /not on this page of the queue/i);
    assert.equal(await remark.inputValue(), 'Synthetic desk remark');
    await queueCard.getByRole('button', { name: 'Previous page', exact: true }).click();
    await option(OVERDUE).waitFor();

    /* deskto-1: queue tabs change the state at once. */
    await queueTabs.getByRole('tab', { name: 'Overdue', exact: true }).click();
    await waitFor(async () => report.listQueries.some((query) => query.state === 'overdue'), 'The Overdue tab asks for overdue tasks');
    assert.equal(await queueTabs.getByRole('tab', { name: 'Overdue', exact: true }).getAttribute('aria-selected'), 'true');
    await queueTabs.getByRole('tab', { name: 'All active', exact: true }).click();

    /* D-Calling-workspace-deskto-3: the customer finder is gone. The queue's own
       search bar filters the queue on the server (debounced 300 ms into
       filters.q), so the list query carries q and no per-customer lookup is
       made from this page any more. */
    await queueCard.getByRole('textbox', { name: 'Search follow-ups by customer, phone or bill', exact: true }).fill('Synth');
    await waitFor(async () => report.listQueries.some((query) => query.q === 'Synth'), 'The queue itself is searched on the server');
    assert.equal(await queueCard.getByRole('region', { name: 'Customer matches', exact: true }).count(), 0, 'no separate match list');
    assert.deepEqual(report.lookups, [], 'GET /crm/follow-ups/customers is not called from this page');
    /* A search is not repeated in the applied-filters line (the search box already
       shows it), so it is cleared from the box rather than by Clear filters. */
    await queueCard.getByRole('button', { name: 'Clear search', exact: true }).click();
    await waitFor(async () => !report.listQueries.at(-1)?.q, 'Clearing the search asks for the unfiltered queue');

    /* The call saves from the panel; Close task waits for the save. */
    const closeTask = callPanel.getByRole('button', { name: 'Close task', exact: true });
    writeDelay = 1500;
    await form.getByRole('button', { name: 'Save call log', exact: true }).click();
    await waitFor(async () => report.writes.length === 1, 'The call log was sent');
    assert.equal(await closeTask.isDisabled(), true, 'Close task waits while the save is in flight');
    await waitFor(async () => !(await closeTask.isDisabled()), 'Close task is offered again once the save answers');
    writeDelay = 0;
    assert.equal(report.writes[0].body.remark, 'Synthetic desk remark');
    /* Close task hands focus back to the task's row in the queue. */
    await closeTask.click();
    await callPanel.getByText('Choose a follow-up from your queue', { exact: true }).waitFor();
    await waitFor(() => option(OVERDUE).evaluate((node) => document.activeElement === node), 'Close task returns focus to the task\'s queue row');
    await noOverflow('Follow-ups at 1440');
    await page.screenshot({ path: path.join(output, 'follow-ups-workspace-1440.png'), fullPage: true });
    report.checks.push({ width: 1440, queueBesidePanel: 'pass', claimLabels: 'pass', palette: 'pass', pills: 'pass', refetchKeepsForm: 'pass', pageKeepsTask: 'pass', queueTabs: 'pass', finder: 'pass',
        dueTimesIst: 'pass', ariaControlsExist: 'pass', moreFiltersFit: 'pass', queueTabKeepsDraft: 'pass', closeTaskWaitsAndRefocuses: 'pass' });

    /* ── Tablet 768, 1024 and 1100 (the sidebar is shown above 1024): the
       queue sits beside the call panel from the tablet breakpoint up, so it
       stays in view while calling. */
    for (const width of [768, 1024, 1100]) {
        await load(width);
        assert.equal(await page.getByRole('dialog').count(), 0);
        const queueTopBefore = await queueTop();
        await option(OWN).click();
        const tabletForm = callPanel.getByRole('form', { name: 'Log a call form', exact: true });
        await tabletForm.waitFor();
        await page.waitForTimeout(300);
        assert.ok(Math.abs((await queueTop()) - queueTopBefore) <= 1, `The queue does not move at ${width}`);
        const queueBox = await queueCard.boundingBox();
        const panelBox = await callPanel.boundingBox();
        assert.ok(panelBox.x >= queueBox.x + queueBox.width - 1, `The call panel sits beside the queue at ${width} (${queueBox.x}+${queueBox.width} → ${panelBox.x})`);
        assert.ok(Math.abs(panelBox.y - queueBox.y) <= 1, `Queue and panel start on one row at ${width}`);
        assert.ok(panelBox.width >= 380, `The call panel keeps a usable width at ${width} (${panelBox.width})`);
        assert.ok(await option(OWN).evaluate((node) => { const box = node.getBoundingClientRect(); return box.bottom > 0 && box.top < innerHeight; }),
            `The chosen row stays in view at ${width}`);
        assert.equal(await page.getByRole('dialog').count(), 0, 'No drawer above phone width');
        await noOverflow(`Follow-ups at ${width}`);
        await page.screenshot({ path: path.join(output, `follow-ups-workspace-${width}.png`) });
        await queueCard.getByRole('button', { name: 'More filters', exact: true }).click();
        await main().getByRole('combobox', { name: 'Task state', exact: true }).waitFor();
        await filterLayoutFits(width);
        await noOverflow(`More filters at ${width}`);
        if (width === 768) await queueCard.screenshot({ path: path.join(output, 'follow-ups-workspace-768-more-filters.png') });
        report.checks.push({ width, queueBesidePanel: 'pass', moreFiltersFit: 'pass' });
    }

    /* ── Phone 390: the call opens in a drawer. */
    await load(390);
    assert.equal(await main().getByRole('button', { name: 'More filters', exact: true }).count(), 0, 'Phones use the filter bar\'s own drawer');
    await main().getByRole('button', { name: /^Filters/ }).waitFor();
    await option(OVERDUE).click();
    const drawer = page.getByRole('dialog', { name: OVERDUE, exact: true });
    await drawer.getByRole('form', { name: 'Log a call form', exact: true }).waitFor();
    await drawer.locator('.customer360-provenance', { hasText: 'My queue · 5 due today' }).waitFor();
    assert.equal(await drawer.getByRole('heading', { level: 2, name: OVERDUE }).count(), 0, 'The name is not repeated in the drawer');
    /* mobile-1: Open Customer 360 is a 44px external-link icon button in the
       drawer header, beside Close, and is not repeated in the body. */
    const head = drawer.locator('.drawer-head');
    const open360 = head.getByRole('button', { name: 'Open Customer 360', exact: true });
    const openBox = await open360.boundingBox();
    assert.ok(openBox.width >= 43.5 && openBox.height >= 43.5, 'Open Customer 360 is a 44px button');
    assert.equal(await drawer.getByRole('button', { name: 'Open Customer 360', exact: true }).count(), 1, 'Open Customer 360 appears once, in the header');
    assert.equal(await open360.locator('svg path').count(), 3, 'Open Customer 360 carries the external-link icon');
    const closeBox = await head.getByRole('button', { name: 'Close', exact: true }).boundingBox();
    const titleBox = await head.getByRole('heading', { name: OVERDUE, exact: true }).boundingBox();
    const crumbBox = await head.locator('.customer360-provenance').boundingBox();
    assert.ok(openBox.x + openBox.width <= closeBox.x + 1 && openBox.x >= titleBox.x + titleBox.width - 1, 'Open Customer 360 sits between the title and Close');
    assert.ok(crumbBox.y + crumbBox.height <= titleBox.y + 1, 'The provenance label sits above the customer name');
    const step = drawer.getByRole('group', { name: '1 · Call attempt', exact: true });
    assert.equal(await step.evaluate((node) => getComputedStyle(node).borderLeftWidth), '0px', 'Steps are flat in the drawer');
    const drawerWidth = (await drawer.boundingBox()).width;
    assert.ok(drawerWidth >= 389, `The drawer is full width (${drawerWidth})`);
    const foot = drawer.locator('.drawer-foot');
    const drawerSave = foot.getByRole('button', { name: 'Save call log', exact: true });
    const drawerDiscard = foot.getByRole('button', { name: 'Discard draft', exact: true });
    const drawerForm = drawer.getByRole('form', { name: 'Log a call form', exact: true });
    assert.equal(await drawerSave.getAttribute('form'), await drawerForm.getAttribute('id'), 'The pinned Save submits the call form');
    const saveBox = await drawerSave.boundingBox();
    const discardBox = await drawerDiscard.boundingBox();
    assert.ok(saveBox.height >= 47.5, `Save call log is 48px tall (${saveBox.height})`);
    assert.ok(saveBox.width > discardBox.width * 1.5, 'Save call log fills the width beside Discard draft');
    assert.ok(saveBox.y + saveBox.height <= 844, 'Save call log is visible without scrolling');
    assert.equal(await drawerForm.locator('.customer360-form-actions').count(), 0, 'The save bar is not repeated inside the form');

    /* mobile-1: the drawer guard keeps or discards the call draft. */
    await drawerForm.getByLabel('Remarks', { exact: true }).fill('Synthetic phone remark');
    await page.keyboard.press('Escape');
    const guard = page.getByRole('alertdialog', { name: 'Discard Call Log Draft?', exact: true });
    await guard.waitFor();
    await guard.getByRole('button', { name: 'Keep editing', exact: true }).click();
    assert.equal(await drawerForm.getByLabel('Remarks', { exact: true }).inputValue(), 'Synthetic phone remark');
    await page.keyboard.press('Escape');
    await guard.getByRole('button', { name: 'Discard draft', exact: true }).click();
    await drawer.waitFor({ state: 'detached' });
    await waitFor(() => option(OVERDUE).evaluate((node) => document.activeElement === node),
        'Closing returns focus to the queue row the drawer was opened from');
    const returned = await option(OVERDUE).evaluate((node) => {
        const box = node.getBoundingClientRect();
        return { top: box.top, bottom: box.bottom, height: innerHeight };
    });
    /* scrollIntoView lands the row flush with the fold, so allow a pixel of
       sub-pixel rounding rather than demanding an exact fit. */
    assert.ok(returned.top >= -1 && returned.bottom <= returned.height + 1,
        `and with that row in view (top ${returned.top}, bottom ${returned.bottom}, viewport ${returned.height})`);
    await option(OVERDUE).click();
    await drawer.getByRole('form', { name: 'Log a call form', exact: true }).waitFor();
    assert.equal(await drawer.getByLabel('Remarks', { exact: true }).inputValue(), '', 'Discard cleared the call draft');
    await noOverflow('Follow-ups drawer at 390');
    await page.screenshot({ path: path.join(output, 'follow-ups-workspace-390-drawer.png') });
    await drawer.getByLabel('Remarks', { exact: true }).fill('Synthetic phone save');
    /* Step 1 starts with nothing chosen and Save call log waits for a result
       (D-Calling-workspace-mobile-4), so the discarded draft's result has to be
       picked again before the drawer can save. */
    assert.equal(await drawerSave.isDisabled(), true, 'the pinned Save waits for a call result');
    await drawerForm.getByRole('radiogroup', { name: 'Call result', exact: true })
        .getByRole('radio', { name: 'No answer', exact: true }).click();
    /* No close path works while the save is in flight: Close is disabled and
       Escape neither closes the drawer nor opens the discard guard. */
    writeDelay = 1500;
    await drawerSave.click();
    await waitFor(async () => report.writes.length === 2, 'The pinned Save sends the call log');
    assert.equal(await drawer.getAttribute('aria-busy'), 'true', 'The drawer is busy while the save is in flight');
    assert.equal(await head.getByRole('button', { name: 'Close', exact: true }).isDisabled(), true, 'Close waits for the save');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    assert.equal(await guard.count(), 0, 'No discard guard opens during a save');
    assert.equal(await drawer.count(), 1, 'The drawer stays open during a save');
    await waitFor(async () => (await drawer.getAttribute('aria-busy')) === null, 'The drawer is released once the save answers');
    writeDelay = 0;
    assert.equal(report.writes[1].body.remark, 'Synthetic phone save');
    report.checks.push({ width: 390, drawer: 'pass', headerOpen360: 'pass', pinnedSave: 'pass', dirtyGuard: 'pass', busyGuard: 'pass', flatSteps: 'pass' });

    /* The queue's loading, empty and error states keep one height, so the
       card never jumps (the old task table's states did not either). */
    for (const width of [390, 1440]) {
        await page.goto('about:blank');
        await page.setViewportSize({ width, height: 844 });
        listMode = 'slow'; listGate = new Promise((resolve) => { releaseList = resolve; });
        await page.goto(`${base}/crm/follow-ups`);
        const queuePanel = main().locator('#follow-ups-queue-panel');
        await queuePanel.locator('.sov-card__state--loading').waitFor({ timeout: 45000 });
        const loadingHeight = (await queuePanel.boundingBox()).height;
        listMode = 'empty'; releaseList();
        await queuePanel.getByText('No follow-ups in this queue', { exact: true }).waitFor();
        const emptyHeight = (await queuePanel.boundingBox()).height;
        listMode = 'error';
        await page.reload();
        await queuePanel.getByText('Follow-ups could not load', { exact: true }).waitFor({ timeout: 45000 });
        const errorHeight = (await queuePanel.boundingBox()).height;
        assert.ok(Math.abs(loadingHeight - emptyHeight) <= 2 && Math.abs(emptyHeight - errorHeight) <= 2,
            `Queue states keep one height at ${width} (${loadingHeight} / ${emptyHeight} / ${errorHeight})`);
        await noOverflow(`Queue error state at ${width}`);
        report.checks.push({ width, queueStateHeights: [loadingHeight, emptyHeight, errorHeight] });
    }
    listMode = 'normal';

    report.confirmCalls = await page.evaluate(() => window.__confirmCalls || 0);
    report.liveEvents = { ...liveEventsStats };
    assert.deepEqual(report.unexpectedWrites, [], 'Only the realtime ticket and the call logs are written');
    assert.equal(report.confirmCalls, 0, 'window.confirm is never used');
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.blockedExternal, []);
} catch (error) {
    report.failure = error.message;
    if (page) await page.screenshot({ path: path.join(output, 'follow-ups-workspace-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'follow-ups-workspace-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, unexpectedWrites: report.unexpectedWrites, liveEvents: report.liveEvents, pageErrors: report.pageErrors }, null, 2));
