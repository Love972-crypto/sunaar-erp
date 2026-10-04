/* CRM export verification fixture (W7-05). Synthetic data only: every /api call
 * is answered here, every other origin is blocked, and the only write allowed is
 * the realtime POST /api/events/ticket.
 *   - Customer follow-ups: full filtered export over 3 mocked pages
 *   - Scheme calling: full filtered export over 3 mocked pages, the Call
 *     status filter on the one register route, coverage and source refresh in
 *     the metadata (the screen of the owner's request of 2-Oct-2026); a draw
 *     date picked in the Draw date calendar (owner request 4-Oct-2026) is
 *     carried by every export page, named in the metadata and the file name
 *   - Follow-up MIS agents export uses the shared preamble
 *   - Celebrations: metadata rows and the 366-day picker limit
 * Asserts: CSV rows equal total, metadata header present, '0012' stays text,
 * '=cmd' is neutralised, no page errors, no overflow at 360 and 1440.
 *
 *   SUNAAR_QA_BASE=http://127.0.0.1:5174 node web/test/crm-exports.browser.mjs
 * Optional SUNAAR_QA_EVIDENCE_DIR writes crm-exports-browser.json. */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents, liveEventsStats } from './helpers/liveEvents.mjs';
import { clearStaleFailure } from './helpers/evidenceDir.mjs';
import { sweepPhoneAll } from './helpers/phone-sweep-all.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

const require = createRequire(import.meta.url);
const moduleRoot = process.env.SUNAAR_QA_NODE_MODULES;
const { chromium } = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const evidence = process.env.SUNAAR_QA_EVIDENCE_DIR || '';
clearStaleFailure(evidence, 'crm-exports-failure.png');
const report = { fixtureOnly: true, checks: [], pageErrors: [], blockedExternal: [], writes: [], requests: [], phoneLayout: [] };

const user = { id: 999996, role: 'super_admin', account_type: 'admin', full_name: 'W7-05 QA Fixture', branch_ids: [] };
const empty = { rows: [], total: 0, pages: 0, page: 1, perPage: 50, data: [], pagination: { total: 0, pages: 0, page: 1, perPage: 50 } };

/* RFC 4180 reader: quoted cells may hold commas, doubled quotes and newlines. */
const parseCsv = (text) => {
    const records = []; let record = []; let cell = ''; let quoted = false;
    for (let i = 0; i < text.length; i += 1) {
        const c = text[i];
        if (quoted) {
            if (c === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') quoted = false; else cell += c;
        } else if (c === '"') quoted = true;
        else if (c === ',') { record.push(cell); cell = ''; } else if (c === '\n') { record.push(cell); records.push(record); record = []; cell = ''; } else cell += c;
    }
    record.push(cell); records.push(record);
    return records;
};
const splitReport = (csv) => {
    const records = parseCsv(csv.replace(/^\uFEFF/, ''));
    const blank = records.findIndex((r) => r.length === 1 && r[0] === '');
    assert.ok(blank > 0, 'a blank line ends the metadata');
    const meta = Object.fromEntries(records.slice(0, blank).map((r) => { assert.ok(r[0].startsWith('# '), `preamble row ${r[0]}`); return [r[0].slice(2), r[1]]; }));
    const header = records[blank + 1];
    let body = records.slice(blank + 2);
    if (body.length && body.at(-1).length === 1 && body.at(-1)[0] === '') body = body.slice(0, -1);
    return { meta, header, body };
};

/* ── Follow-ups: 120 tasks over 3 fixed-50 pages ── */
const TASKS = 120;
const task = (n) => ({
    id: String(100 + n), unique_customer_id: `999/${String(n).padStart(5, '0')}`, customer_id: String(n),
    customer_code: n === 1 ? '0012' : String(n).padStart(5, '0'), customer_name: `Synthetic Customer ${n}`,
    branch_id: 999, branch_code: 'QA', mobile: '0000000000',
    reason: n === 2 ? "=cmd|' /C calc'!A0" : n === 3 ? 'Asked for "gold" rates, call after 5' : 'Synthetic follow-up',
    workflow: n % 2 ? 'manual_follow_up' : 'thank_you_purchase', source_type: n === 4 ? 'kitty_account' : 'manual', source_ref: n === 4 ? '999/00004/G1/A1' : null,
    due_at: '2026-09-20T04:30:00Z', task_state: 'assigned', assigned_employee_id: 8, assignee_name: n === 5 ? null : 'Synthetic Agent', version: 1,
    attempt_count: n === 6 ? 0 : 2, last_outcome: n === 6 ? null : 'busy', last_attempt_at: n === 6 ? null : '2026-09-18T06:00:00Z',
    other_active_tasks: 1, claim_active: false, overdue: n === 7,
});
const followUps = (params) => {
    const page = Number(params.get('page')) || 1;
    const rows = Array.from({ length: Math.max(0, Math.min(50, TASKS - (page - 1) * 50)) }, (_, i) => task((page - 1) * 50 + i + 1));
    return { rows, total: TASKS, page, perPage: 50, pages: Math.ceil(TASKS / 50), timezone: 'Asia/Kolkata' };
};

/* ── Scheme calling: 120 accounts over 3 pages ── */
const ACCOUNTS = 120;
/* The calling month is this month in India: the page lists the current
   register only, so a fixed month would go stale when the month turns. */
const SCHEME_MONTH = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
/* Every account has its draw on this one date, so the Draw date filter keeps
   all of them or none. */
const SCHEME_DRAW_DATE = '2026-09-25';
const account = (n) => ({
    task_id: 500 + n, cycle_month: SCHEME_MONTH, branch_id: 999, showroom_code: 'QA', customer_id: n === 1 ? '0012' : String(n).padStart(5, '0'),
    customer_name: `Synthetic Scheme Customer ${n}`, mobile: '0987654321', scheme_group_id: 'G01', account_number: String(n).padStart(6, '0'),
    scheme_type: 'Monthly', scheme_amount: 1000, enrollment_date: '2026-01-05', maturity_date: '2026-12-05', rso_name: 'Synthetic RSO', rso_emp_code: 7,
    installment_amount: 1000, total_installments: 11, paid_installments: 8, maturity_amount: n === 3 ? null : 8000, last_payment_date: '2026-08-05',
    draw_no: 9, draw_date: SCHEME_DRAW_DATE, pending_installments: 1, has_pending: true, call_status: n === 2 ? 'follow_up' : 'pending', latest_event_id: n === 2 ? 9002 : null,
    call_result: n === 2 ? 'connected' : null, customer_outcome: n === 2 ? 'follow_up' : null,
    remark: n === 2 ? '=HYPERLINK("http://example.invalid")' : null, follow_up_date: n === 2 ? '2026-09-19' : null, last_called_by: n === 2 ? 'Scheme Agent' : null,
    last_called_at: n === 2 ? '2026-09-18T05:00:00Z' : null,
    /* The two columns the list adds: the calculated pending amount (none for
       the fourth account, which has no installment amount in this response)
       and the group of the calling order. */
    pending_amount: n === 4 ? null : 1000, queue_group: n === 2 ? 'callback_due' : 'not_called',
});
/* The Draw date filter (drawDate) keeps the accounts of that draw: every one
   of them on SCHEME_DRAW_DATE, none on any other date. The screen's request
   also asks for the draw dates of the list (withDrawDates), which the Draw
   date calendar marks; the export's pages never do. */
const schemeList = (params) => {
    const page = Number(params.get('page')) || 1;
    const drawDate = params.get('drawDate') || null;
    const listed = !drawDate || drawDate === SCHEME_DRAW_DATE ? ACCOUNTS : 0;
    /* One account has a call and one has no installment amount: every figure
       that leaves one out counts the others. */
    const others = Math.max(0, listed - 1);
    const rows = Array.from({ length: Math.max(0, Math.min(50, listed - (page - 1) * 50)) }, (_, i) => account((page - 1) * 50 + i + 1));
    return {
        rows, total: listed, page, perPage: 50, pages: Math.max(1, Math.ceil(listed / 50)), cycleMonth: SCHEME_MONTH, editable: true,
        kpis: { total: listed, accounts_with_pending: listed, pending_installments: listed, overdue: 0, due_soon: listed, contacted: listed - others, untouched: others },
        callbacks: { callbacks_due_today: listed - others, callbacks_overdue: 0 },
        pending: { accounts: listed, customers: listed, installments: listed, amount: others * 1000, amount_accounts: others },
        queue: { callback_due: listed - others, not_called: others, retry: 0, waiting: 0, closed: 0 },
        drawDate,
        drawDates: params.get('withDrawDates') === '1' ? { dates: [{ draw_date: SCHEME_DRAW_DATE, accounts: ACCOUNTS }], undated: 0 } : null,
        register: { built: true },
        scope: { kind: 'all', rso_emp_code: null, resolved: true },
        coverage: { eligibleShowrooms: 2, coveredShowrooms: 1, missingShowrooms: [{ id: 998, code: 'QB' }], complete: false },
        sync: { status: 'success', finished_at: '2026-09-18T03:30:00.000Z', last_good_at: '2026-09-18T03:30:00.000Z' },
    };
};

/* ── Celebrations ── */
const celebrationRows = [1, 2].map((n) => ({
    branch_id: 999, customer_id: n === 1 ? '0012' : '00002', customer_name: `Synthetic Celebrant ${n}`, mobile: '0900000000', showroom_code: 'QA',
    rso_emp_code: 7, rso_name: 'Synthetic RSO', celebration_date: '2026-09-18', celebration_md: '18 Sep', occasions: [{ type: 'birthday', turning: 30 }],
    birthday: '1996-09-18', anniversary: null, call_status: 'pending', celebrated: false, has_photo: false, notes: n === 2 ? '=cmd' : null,
}));

const listRequests = (endpoint) => report.requests.filter((r) => r.endpoint === endpoint);

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript((fixtureUser) => {
        localStorage.setItem('sunaar.token', 'isolated-w7-05-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(fixtureUser));
        window.__confirmCalls = 0;
        window.confirm = () => { window.__confirmCalls += 1; return false; };
        window.__downloads = [];
        const createObjectURL = URL.createObjectURL.bind(URL);
        URL.createObjectURL = (blob) => {
            try { blob.text().then((text) => window.__downloads.push(text)); } catch { /* not a Blob */ }
            return createObjectURL(blob);
        };
        /* The file name of each download: a CSV leaves through a link that carries it. */
        window.__downloadNames = [];
        const click = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function recordedClick(...args) {
            if (this.download) window.__downloadNames.push(this.download);
            return click.apply(this, args);
        };
    }, user);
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
        if (method !== 'GET') {
            report.writes.push({ method, endpoint });
            return route.fulfill({ status: 405, json: { message: 'Fixture is read-only.' } });
        }
        report.requests.push({ endpoint, ...Object.fromEntries(url.searchParams) });
        let data = empty;
        if (endpoint === '/auth/me') data = { user };
        else if (endpoint === '/crm/follow-ups/filter-options') {
            data = { showrooms: [{ branch_id: 999, code: 'QA', name: 'Synthetic showroom' }], assignees: [{ id: 8, full_name: 'Synthetic Agent', emp_code: '0008' }],
                assignee_filter: true, bill_references: true, workflows: ['manual_follow_up', 'thank_you_purchase'], outcomes: ['busy', 'no_answer'], claim_lease_minutes: 30 };
        } else if (endpoint === '/crm/follow-ups') data = followUps(url.searchParams);
        else if (endpoint === '/crm/follow-ups/mis') {
            data = { tasks_created: 3, tasks_assigned: 3, tasks_completed: 1, open_active: 2, active_overdue_now: 0, attempts: 4, unique_customers_contacted: 2,
                connected_calls: null, connected_calls_basis: 'manual_logging_only', outcomes: { busy: 4 }, callbacks_scheduled: 0, callbacks_completed_on_time: 0, completed_in_period: 1,
                thank_you_sla: null, scheme_calls: { events: 1, distinct_tasks: 1 },
                agents: [{ key: 'e8', name: '=Agent', actor_type: 'employee', open_active: 2, overdue: 0, completed: 1, attempts: 4, unique_customers: 2 }], workflows: [] };
        } else if (endpoint === '/crm/scheme-calling/filter-options') {
            data = { showrooms: [{ branch_id: 999, showroom_code: 'QA', name: 'Synthetic showroom', coverage_state: 'covered' }], rsos: [], cycles: [SCHEME_MONTH] };
        } else if (endpoint === '/crm/scheme-calling' || endpoint === '/crm/scheme-calling/callbacks') data = schemeList(url.searchParams);
        else if (endpoint === '/crm/celebrations') data = { rows: celebrationRows, total: 2, page: 1, perPage: 50, year: 2026, kpis: { total: 2, wished: 0, celebrated: 0, pending: 2 } };
        else if (endpoint === '/crm/celebrations/filter-options') data = { showrooms: [{ branch_id: 999, showroom_code: 'QA' }], rsos: [], hasUnassigned: false };
        else if (endpoint === '/crm/celebrations/report') data = { total: 0, byShowroom: [], byRso: [], from: url.searchParams.get('from'), to: url.searchParams.get('to') };
        else if (endpoint === '/crm/celebrations/issues') data = { rows: [], total: 0, page: 1, perPage: 50, pages: 0, byShowroom: [], byRso: [], totals: { affected: 0 } };
        return route.fulfill({ status: 200, json: data });
    });
    page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));
    const noOverflow = async (label) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${label}: page overflow`);
    const nextDownload = async () => {
        const before = await page.evaluate(() => window.__downloads.length);
        return async () => {
            await page.waitForFunction((count) => window.__downloads.length > count, before, { timeout: 30000 });
            return page.evaluate((index) => window.__downloads[index], before);
        };
    };
    const choose = async (label, option, scope = page) => {
        await scope.getByRole('combobox', { name: label, exact: true }).click();
        await page.getByRole('option', { name: option, exact: true }).click();
    };
    /* The anvatrix DateField opens a month picker. Its heading names the month
       on show, and its Previous month and Next month buttons step to any
       other, however far the date is from today. */
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const showMonth = async (pop, year, month) => {
        for (let step = 0; step < 60; step++) {
            const [shownMonth, shownYear] = (await pop.locator('.ax-dp-switch').innerText()).trim().split(/\s+/);
            const delta = (year - Number(shownYear)) * 12 + (month - 1 - MONTHS.indexOf(shownMonth));
            if (delta === 0) break;
            await pop.getByRole('button', { name: delta < 0 ? 'Previous month' : 'Next month', exact: true }).click();
        }
    };

    /* 1. Customer follow-ups: applied filters, 3 pages, 120 rows. */
    await page.goto(`${base}/crm/follow-ups`);
    await page.getByText('Synthetic Customer 1', { exact: true }).first().waitFor();
    /* The queue filters are anvatrix Tools selects. At 1440 the queue column
       is narrower than the Tools container breakpoint (600px), so they sit
       behind the toolbar's own Filters button, which opens the Filters sheet. */
    const queueTools = page.getByRole('group', { name: 'Follow-up queue filters', exact: true });
    const inlineState = queueTools.getByRole('combobox', { name: 'Task state', exact: true });
    if (await inlineState.isVisible()) {
        await choose('Task state', 'All states', queueTools);
    } else {
        await queueTools.getByRole('button', { name: /^Filters/ }).click();
        const sheet = page.getByRole('dialog', { name: 'Filters', exact: true });
        await choose('Task state', 'All states', sheet);
        await sheet.getByRole('button', { name: 'Done', exact: true }).click();
        await sheet.waitFor({ state: 'hidden' });
    }
    await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
    await page.waitForFunction(() => true);
    await page.getByText('Records: 120', { exact: false }).first().waitFor().catch(() => {});
    const beforeExport = listRequests('/crm/follow-ups').length;
    let take = await nextDownload();
    await page.getByRole('button', { name: 'Export CSV', exact: true }).click();
    let csv = await take();
    await page.getByText('120 follow-ups downloaded.', { exact: true }).waitFor();
    let parsed = splitReport(csv);
    assert.equal(parsed.meta.Report, 'Customer follow-up tasks');
    assert.equal(parsed.meta['Filter: Task state'], 'All states', 'metadata names the APPLIED task state');
    assert.equal(parsed.meta['Filter: Showrooms'], 'All your showrooms');
    assert.equal(parsed.meta.Timezone, 'Asia/Kolkata');
    assert.match(parsed.meta['Generated at'], /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} IST$/);
    assert.ok(parsed.meta['Date basis']);
    assert.ok(parsed.meta.Coverage);
    assert.equal(parsed.meta.Rows, String(TASKS));
    assert.deepEqual(parsed.header.slice(0, 5), ['Task ID', 'Workflow', 'Customer Code', 'Customer', 'Showroom']);
    assert.equal(parsed.body.length, TASKS, 'follow-up CSV rows equal the total');
    assert.ok(parsed.body.every((r) => r.length === parsed.header.length), 'every follow-up row keeps its cells');
    const col = (name) => parsed.header.indexOf(name);
    assert.equal(parsed.body[0][col('Customer Code')], '="0012"', "'0012' stays text");
    assert.equal(parsed.body[0][col('Task ID')], '="101"');
    assert.equal(parsed.body[1][col('Reason')], "'=cmd|' /C calc'!A0", "'=cmd' is neutralised");
    assert.equal(parsed.body[2][col('Reason')], 'Asked for "gold" rates, call after 5');
    assert.equal(parsed.body[0][col('Due · IST')], '2026-09-20 10:00 IST');
    assert.equal(parsed.body[4][col('Assigned To')], 'Unassigned');
    assert.equal(parsed.body[5][col('Last Outcome')], 'Not attempted');
    assert.equal(parsed.body[3][col('Source')], 'Kitty account · 999/00004/G1/A1');
    const exportCalls = listRequests('/crm/follow-ups').slice(beforeExport);
    assert.deepEqual(exportCalls.map((r) => r.page), ['1', '2', '3'], `export walks 3 pages, got ${JSON.stringify(exportCalls.map((r) => r.page))}`);
    assert.ok(exportCalls.every((r) => r.state === 'all' && r.perPage === undefined), 'every export page uses the applied filters and the server page size');
    report.checks.push({ step: 'follow-ups export: 3 pages, 120 rows, metadata, text code, neutralised remark', status: 'pass' });

    /* 1b. Follow-up MIS agents export uses the shared preamble. */
    await page.getByRole('tab', { name: 'Follow-up MIS', exact: true }).click();
    await page.getByRole('button', { name: 'Export agents CSV', exact: true }).waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Export agents CSV') && !b.disabled));
    take = await nextDownload();
    await page.getByRole('button', { name: 'Export agents CSV', exact: true }).click();
    csv = await take();
    parsed = splitReport(csv);
    assert.equal(parsed.meta.Report, 'CRM follow-up operations MIS — agents');
    assert.equal(parsed.meta.Rows, '1');
    assert.equal(parsed.meta['Connected calls'], 'Unavailable — calls are logged by hand');
    assert.equal(parsed.body[0][0], "'=Agent", 'agent names pass the formula guard');
    report.checks.push({ step: 'follow-up MIS agents export uses toReportCsv', status: 'pass' });

    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/crm/follow-ups`);
        await page.getByText('Synthetic Customer 1', { exact: true }).first().waitFor();
        await page.getByRole('button', { name: 'Export CSV', exact: true }).waitFor();
        await page.evaluate(() => document.fonts.ready);
        await noOverflow(`follow-ups ${width}`);
        report.checks.push({ page: 'follow-ups', width, overflow: 'pass' });
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    /* 2. Scheme calling: register export over 3 pages. */
    await page.goto(`${base}/crm/scheme-calling`);
    await page.getByText('Synthetic Scheme Customer 1', { exact: true }).first().waitFor();
    let before = listRequests('/crm/scheme-calling').length;
    const exportButton = () => page.getByRole('button', { name: 'Export CSV', exact: true });
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Export CSV' && !b.disabled && b.offsetParent));
    take = await nextDownload();
    await exportButton().click();
    csv = await take();
    await page.getByText('120 accounts downloaded.', { exact: true }).waitFor();
    parsed = splitReport(csv);
    assert.equal(parsed.meta.Report, 'Scheme calling queue');
    /* Owner request 2-Oct-2026: the list is this month's pending accounts
       only, so the Installment status and Callbacks filters are gone. The
       filter lines are Showroom, RSO, Call status, Draw date (owner request
       4-Oct-2026) and Search, in that order (Customer ID is written only
       under a customer focus). */
    assert.deepEqual(Object.keys(parsed.meta).filter((key) => key.startsWith('Filter: ')),
        ['Filter: Showroom', 'Filter: RSO', 'Filter: Call status', 'Filter: Draw date', 'Filter: Search'], 'the filter lines, in order');
    assert.equal(parsed.meta['Filter: Showroom'], 'All showrooms');
    assert.equal(parsed.meta['Filter: RSO'], 'All RSOs');
    assert.equal(parsed.meta['Filter: Call status'], 'All call statuses');
    assert.equal(parsed.meta['Filter: Draw date'], 'All draw dates');
    assert.equal(parsed.meta['Filter: Search'], 'None');
    assert.equal(parsed.meta['As of'], '2026-09-18 09:00:00 IST', 'as-of is the source refresh in IST');
    assert.equal(parsed.meta.Coverage, '1 of 2 eligible showrooms · no source data: QB · missing showrooms are not counted as zero');
    assert.equal(parsed.meta.Rows, String(ACCOUNTS));
    assert.equal(parsed.body.length, ACCOUNTS, 'scheme CSV rows equal the total');
    const scol = (name) => parsed.header.indexOf(name);
    assert.equal(parsed.body[0][scol('Customer ID')], '="0012"', "'0012' stays text");
    assert.equal(parsed.body[0][scol('Mobile')], '="0987654321"', 'mobile keeps its leading zero');
    assert.equal(parsed.body[0][scol('Account Number')], '="000001"');
    assert.equal(parsed.body[0][scol('Calling Month')], `="${SCHEME_MONTH}"`, "the calling month is the response's, this month in India");
    /* The calculated pending amount sits after Pending Installments; when it
       cannot be calculated the cell is blank, never 0. */
    assert.equal(scol('Pending Amount (INR, calculated)'), scol('Pending Installments') + 1, 'the pending amount column follows Pending Installments');
    assert.equal(parsed.body[0][scol('Pending Amount (INR, calculated)')], '1000');
    assert.equal(parsed.body[3][scol('Pending Amount (INR, calculated)')], '', 'an amount that cannot be calculated stays blank, never 0');
    assert.equal(parsed.body[1][scol('Call Result')], 'Connected');
    assert.equal(parsed.body[1][scol('Customer Outcome')], 'Callback requested');
    assert.equal(parsed.body[1][scol('Latest Remark')], '\'=HYPERLINK("http://example.invalid")', 'remark formula neutralised');
    /* The third synthetic account has no maturity amount; a missing figure stays
       blank in the CSV, never 0 (SchemeCalling csvNumber). */
    assert.ok(scol('Maturity Amount as recorded in JewelDB (INR)') >= 0, 'the maturity amount column is exported');
    assert.equal(parsed.body[2][scol('Maturity Amount as recorded in JewelDB (INR)')], '', 'a missing figure stays blank, never 0');
    assert.equal(parsed.body[1][scol('Last Called · IST')], '2026-09-18 10:30 IST');
    let calls = listRequests('/crm/scheme-calling').slice(before);
    assert.deepEqual(calls.map((r) => r.page), ['1', '2', '3']);
    /* The export walks every page in the server's own stable order: it names
       no month (the server picks the current register) and never asks for the
       calling order, which moves when a call is saved, or for the draw dates
       of the list (withDrawDates), which only the Draw date calendar reads.
       The screen's own request does ask for both. */
    assert.ok(calls.every((r) => r.dueStatus === 'pending' && r.order === undefined && r.cycleMonth === undefined && r.queue === undefined),
        `scheme export pages use the applied filters, with no order and no month: ${JSON.stringify(calls)}`);
    assert.ok(calls.every((r) => r.withDrawDates === undefined && r.drawDate === undefined),
        `with no draw date chosen the export pages name none, and never ask for the draw dates: ${JSON.stringify(calls)}`);
    const screenCalls = listRequests('/crm/scheme-calling').slice(0, before);
    assert.ok(screenCalls.length > 0 && screenCalls.every((r) => r.order === 'queue' && r.dueStatus === 'pending' && r.cycleMonth === undefined),
        `the screen asks for the pending list in calling order: ${JSON.stringify(screenCalls)}`);
    assert.ok(screenCalls.every((r) => r.withDrawDates === '1' && r.drawDate === undefined), `the screen asks for the draw dates of its list: ${JSON.stringify(screenCalls)}`);

    /* 2b. The Call status filter narrows the ONE register route (the separate
           /crm/scheme-calling/callbacks sub-route was removed, and the
           Callbacks filter became Call status = Callbacks due with the owner's
           request of 2-Oct-2026): every export page carries queue, and the
           metadata names the filter. */
    await choose('Call status', 'Callbacks due');
    await page.waitForFunction(() => true);
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Export CSV' && !b.disabled && b.offsetParent));
    await page.waitForTimeout(500);
    before = listRequests('/crm/scheme-calling').length;
    take = await nextDownload();
    await exportButton().click();
    csv = await take();
    parsed = splitReport(csv);
    assert.equal(parsed.meta['Filter: Call status'], 'Callbacks due');
    assert.equal(parsed.body.length, ACCOUNTS);
    calls = listRequests('/crm/scheme-calling').slice(before);
    assert.deepEqual(calls.map((r) => r.page), ['1', '2', '3']);
    assert.ok(calls.every((r) => r.queue === 'callback_due' && r.dueStatus === 'pending' && r.order === undefined && r.cycleMonth === undefined && r.callbackStatus === undefined),
        `every export page keeps the Call status filter, with no order and no month: ${JSON.stringify(calls)}`);
    assert.equal(listRequests('/crm/scheme-calling/callbacks').length, 0, 'the callback sub-route is gone');
    assert.equal(listRequests('/crm/scheme-calling/summary').length, 0, 'the list export never reads the summary');
    report.checks.push({ step: 'scheme calling export: register route with the Call status filter, 3 pages, coverage and as-of', status: 'pass' });

    /* 2c. The Draw date filter (owner request 4-Oct-2026): a date picked in
           the calendar narrows the export as it narrows the screen. Every
           export page carries drawDate beside the Call status already
           applied and none asks for the draw dates of the list; the metadata
           and the file name both name the date. */
    assert.doesNotMatch(await page.evaluate(() => window.__downloadNames.at(-1)), /draw-/, 'with no draw date chosen the file name names none');
    const drawDateField = page.getByRole('group', { name: 'Calling list filters', exact: true }).getByRole('textbox', { name: 'Draw date', exact: true });
    const [drawYear, drawMonth, drawDay] = SCHEME_DRAW_DATE.split('-').map(Number);
    before = listRequests('/crm/scheme-calling').length;
    await drawDateField.click();
    const calendar = page.locator('.ax-dp-pop');
    await calendar.waitFor();
    await showMonth(calendar, drawYear, drawMonth);
    /* The one draw date is a marked day, named in full with its number of accounts. */
    await calendar.locator('.ax-dp-day:not([data-outside])')
        .and(page.getByRole('button', { name: `${drawDay} ${MONTHS[drawMonth - 1]} ${drawYear}, ${ACCOUNTS} accounts`, exact: true })).click();
    await calendar.waitFor({ state: 'detached' });
    assert.equal(await drawDateField.inputValue(), '25-Sep-2026', 'the field shows the chosen date');
    await page.waitForFunction(() => true);
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Export CSV' && !b.disabled && b.offsetParent));
    await page.waitForTimeout(500);
    const datedScreenCalls = listRequests('/crm/scheme-calling').slice(before);
    assert.ok(datedScreenCalls.length > 0 && datedScreenCalls.every((r) => r.drawDate === SCHEME_DRAW_DATE && r.withDrawDates === '1' && r.queue === 'callback_due' && r.order === 'queue'),
        `the screen reads the list of that draw and still asks for the draw dates: ${JSON.stringify(datedScreenCalls)}`);
    before = listRequests('/crm/scheme-calling').length;
    take = await nextDownload();
    await exportButton().click();
    csv = await take();
    parsed = splitReport(csv);
    assert.equal(parsed.meta['Filter: Draw date'], '25-Sep-2026', 'the metadata names the draw date as the screen prints it');
    assert.equal(parsed.meta['Filter: Call status'], 'Callbacks due', 'the Call status stays applied');
    assert.equal(parsed.meta.Rows, String(ACCOUNTS));
    assert.equal(parsed.body.length, ACCOUNTS);
    assert.ok(parsed.body.every((r) => r[scol('Draw Date')] === SCHEME_DRAW_DATE), 'every exported account has its draw on that date');
    calls = listRequests('/crm/scheme-calling').slice(before);
    assert.deepEqual(calls.map((r) => r.page), ['1', '2', '3']);
    assert.ok(calls.every((r) => r.drawDate === SCHEME_DRAW_DATE && r.withDrawDates === undefined && r.queue === 'callback_due' && r.dueStatus === 'pending' && r.order === undefined && r.cycleMonth === undefined),
        `every export page carries the draw date and none asks for the draw dates: ${JSON.stringify(calls)}`);
    assert.match(await page.evaluate(() => window.__downloadNames.at(-1)), new RegExp(`^scheme-calling-${SCHEME_MONTH}-callback_due-draw-${SCHEME_DRAW_DATE}-\\d{4}-\\d{2}-\\d{2}\\.csv$`),
        'the file name names the Call status and the draw date');
    report.checks.push({ step: 'scheme calling export: the Draw date filter on every export page, in the metadata and the file name', status: 'pass' });

    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/crm/scheme-calling`);
        await page.getByText('Synthetic Scheme Customer 1', { exact: true }).first().waitFor();
        await page.evaluate(() => document.fonts.ready);
        await noOverflow(`scheme calling ${width}`);
        report.checks.push({ page: 'scheme-calling', width, overflow: 'pass' });
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    /* 3. Celebrations: metadata rows and the 366-day picker limit. */
    await page.goto(`${base}/crm/celebrations?from=2026-09-01&to=2026-09-30`);
    await page.getByText('Synthetic Celebrant 1', { exact: true }).first().waitFor();
    /* The anvatrix DateField has no min/max attributes: the limits are the
       days its month picker disables. Probe each edge day and its neighbour. */
    const toolbar = page.getByRole('group', { name: 'Celebrations filters', exact: true });
    const dayDisabled = async (label, ymd) => {
        const [year, month, day] = ymd.split('-').map(Number);
        await toolbar.getByRole('textbox', { name: label, exact: true }).click();
        const pop = page.locator('.ax-dp-head').last().locator('..');
        await showMonth(pop, year, month);
        const disabled = await pop.locator('.ax-dp-day:not([data-outside])').getByText(String(day), { exact: true }).isDisabled();
        await page.keyboard.press('Escape');
        await pop.waitFor({ state: 'detached' });
        return disabled;
    };
    const limits = {
        fromMin: [await dayDisabled('From date', '2025-09-29'), await dayDisabled('From date', '2025-09-30')],
        fromMax: [await dayDisabled('From date', '2026-09-30'), await dayDisabled('From date', '2026-10-01')],
        toMin: [await dayDisabled('To date', '2026-08-31'), await dayDisabled('To date', '2026-09-01')],
        toMax: [await dayDisabled('To date', '2027-09-01'), await dayDisabled('To date', '2027-09-02')],
    };
    assert.deepEqual(limits, { fromMin: [true, false], fromMax: [false, true], toMin: [true, false], toMax: [false, true] },
        `picker limits (from 2025-09-30..2026-09-30, to 2026-09-01..2027-09-01) ${JSON.stringify(limits)}`);
    take = await nextDownload();
    await toolbar.getByRole('button', { name: 'Export CSV', exact: true }).click();
    csv = await take();
    parsed = splitReport(csv);
    assert.equal(parsed.meta.Report, 'Celebrations register — birthdays and anniversaries');
    assert.equal(parsed.meta['Filter: From'], '2026-09-01');
    assert.equal(parsed.meta['Filter: To'], '2026-09-30');
    assert.equal(parsed.meta.Rows, '2');
    assert.equal(parsed.body.length, 2);
    assert.equal(parsed.body[0][parsed.header.indexOf('Cust ID')], '="0012"');
    report.checks.push({ step: 'celebrations export metadata and 366-day picker limits', status: 'pass' });

    /* 4. Phone layout (owner, 24-Sep-2026): the three exporting pages - and
          the Follow-up MIS tab - at 360 / 390 / 430 on a touch screen: the
          export buttons and filters stay inside the page, one top edge and
          height per control line, 44px targets (helpers/mobile-probe.mjs). */
    for (const [label, route, ready] of [
        ['follow-ups', '/crm/follow-ups', () => page.getByText('Synthetic Customer 1', { exact: true }).first().waitFor()],
        ['follow-up MIS', '/crm/follow-ups', async () => {
            await page.getByRole('tab', { name: 'Follow-up MIS', exact: true }).click();
            await page.getByRole('button', { name: 'Export agents CSV', exact: true }).waitFor();
        }],
        ['scheme-calling', '/crm/scheme-calling', () => page.getByText('Synthetic Scheme Customer 1', { exact: true }).first().waitFor()],
        ['celebrations', '/crm/celebrations?from=2026-09-01&to=2026-09-30', () => page.getByText('Synthetic Celebrant 1', { exact: true }).first().waitFor()],
    ]) {
        await sweepPhoneAll(page, `crm-exports ${label}`, {
            results: report.phoneLayout,
            shots: evidence || null,
            open: async () => { await page.goto(`${base}${route}`); await ready(); },
        });
    }
    report.checks.push({ step: 'phone layout probe at 360 / 390 / 430', status: 'pass' });

    assert.deepEqual(report.pageErrors, [], 'no page errors');
    assert.deepEqual(report.writes, [], 'no writes other than the realtime ticket');
    assert.equal(await page.evaluate(() => window.__confirmCalls), 0, 'window.confirm never used');
    report.liveEvents = { ...liveEventsStats };
    report.ok = true;
    console.log(JSON.stringify({ ok: true, ...report, requests: report.requests.length }, null, 1));
} catch (error) {
    report.ok = false;
    report.failure = error.stack || String(error);
    if (evidence && page) {
        await fs.mkdir(evidence, { recursive: true });
        await page.screenshot({ path: path.join(evidence, 'crm-exports-failure.png'), fullPage: true }).catch(() => {});
    }
    console.log(JSON.stringify({ ok: false, error: error.stack || String(error), pageErrors: report.pageErrors, writes: report.writes, checks: report.checks }, null, 1));
    process.exitCode = 1;
} finally {
    if (evidence) {
        await fs.mkdir(evidence, { recursive: true });
        await fs.writeFile(path.join(evidence, 'crm-exports-browser.json'),
            JSON.stringify({ ...report, requests: report.requests.length }, null, 2));
    }
    await browser.close();
}
