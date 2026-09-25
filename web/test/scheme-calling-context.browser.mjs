/* Scheme Calling customer context fixture (owner decision OQ-14, U275).
 *
 * The expanded scheme profile shows the customer's purchases from the
 * calling context (crmInsights callingContext):
 * The block is headed "Purchases and linked records" (OB-03, owner 20-Sep-2026),
 * because it carries both halves:
 *   - "Eligible purchases": eligible sale bills only (count · net · last
 *     eligible bill date), beside the "Linked invoice records" facts, which
 *     come from payment documents and so include advance and booking records;
 *   - a stale notice with bills_as_of when the bill figures are stale;
 *   - "Unavailable right now" when the eligible part failed, never a zero.
 *
 * SCH-01 (owner decision 25-Sep-2026, restored): opening the queue reads no
 * account profile; each account's detail is read when its card is opened.
 *
 * Every /api call is answered with synthetic data; every other origin is
 * aborted. Opening a profile writes nothing: the realtime ticket POST is the
 * one write allowed (helpers/liveEvents.mjs) and any other write fails.
 *
 * Run against a Vite started with SUNAAR_QA_FIXTURE=1 (helpers/qaGuard.mjs):
 *   SUNAAR_QA_NODE_MODULES=<dir with playwright> SUNAAR_QA_BASE=http://127.0.0.1:<port> \
 *     SUNAAR_QA_EVIDENCE_DIR=<dir> node web/test/scheme-calling-context.browser.mjs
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
await assertFixtureServer(base);

const istDay = (offset = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + offset * 86_400_000));
const month = istDay().slice(0, 7);
const empty = { rows: [], total: 0, pages: 0, page: 1, perPage: 15 };
const noRestriction = { restriction: 'unknown', restricted: false, reason: null, source: null, updated_at: null, updated_by_name: null, storage: 'configured' };
const row = { task_id: 41, cycle_month: month, branch_id: 999, showroom_code: 'QA', customer_id: '00041', customer_name: 'Synthetic Scheme Customer',
    mobile: '9000000041', scheme_group_id: 'G1', account_number: 'A41', scheme_type: 'Monthly', scheme_amount: 1000, enrollment_date: '2026-01-01', maturity_date: '2026-12-01',
    rso_name: 'QA RSO', rso_emp_code: 123, installment_amount: 1000, total_installments: 12, paid_installments: 7, maturity_amount: 12000, last_payment_date: '2026-08-05',
    draw_no: 8, draw_date: '2099-01-10', pending_installments: 1, has_pending: true, call_status: 'pending', call_result: null, customer_outcome: null, latest_event_id: null,
    remark: null, follow_up_date: null, last_called_by: null, last_called_at: null, source_active: true, carried_call_status: null, carried_follow_up_date: null,
    carried_remark: null, carried_from_cycle: null, contact_masked: false, contact_restriction: noRestriction };

/* The calling context in the U275 response shape. The linked totals hold an
   advance document, so they exceed the eligible sale bills. */
const lifetime = { total_bills: 3, lifetime_gross: '160000.00', lifetime_return: '0.00', lifetime_net: '160000.00', first_purchase: '2025-05-10', last_purchase: '2026-08-20' };
const CONTEXTS = {
    stale: {
        identity: { customer_name: row.customer_name, mobile: row.mobile, customer_code: row.customer_id, rso_name: 'QA RSO' },
        lifetime, lifetime_status: 'ok', link_basis: 'source_links_then_current_manual_overrides',
        history_basis: 'all_available_linked_records', access_scope: 'full_business',
        purchase_history: { status: 'ok', basis: 'observed_qualifying_mis_definition', as_of: istDay(), eligible_bill_count: 2, eligible_net: '110000.00',
            average_bill_value: '55000.00', last_bill: { unique_bill_id: '2026/999/000077', invoice_no: '000077', purchase_date: '2026-08-12', net: '60000.00' } },
        /* OB-30 (owner 20-Sep-2026, batch 13): "Customer since" is the creation
           date of that showroom's customer ID, with the OLDEST linked
           showroom's date leading. Here the customer is also known at QB. */
        customer_since: { date: '2021-06-15', unique_customer_id: '998/00077', branch_code: 'QB', branch_name: 'Synthetic showroom two',
            basis: 'oldest_showroom_customer_id_creation_date_across_linked_ids' },
        customer_since_status: 'ok',
        bills_as_of: '2026-09-17T02:30:00Z', stale: true, stale_reason: 'refresh_failed',
    },
    failed: {
        identity: { customer_name: row.customer_name, mobile: row.mobile, customer_code: row.customer_id, rso_name: 'QA RSO' },
        lifetime: null, lifetime_status: 'failed', link_basis: null,
        history_basis: 'all_available_linked_records', access_scope: 'full_business',
        purchase_history: { status: 'failed', basis: 'observed_qualifying_mis_definition', as_of: istDay(), eligible_bill_count: null, eligible_net: null,
            average_bill_value: null, last_bill: null },
        /* OB-30, the missing-data case: BOTH figures absent. The meta line must
           read "Not available" for each, never 0 and never a blank. */
        customer_since: null, customer_since_status: 'failed',
        bills_as_of: '2026-09-19T02:30:00Z', stale: false, stale_reason: null,
    },
    none: {
        identity: { customer_name: row.customer_name, mobile: row.mobile, customer_code: row.customer_id, rso_name: 'QA RSO' },
        lifetime: { ...lifetime, total_bills: 1, lifetime_gross: '5000.00', lifetime_net: '5000.00', first_purchase: '2026-08-20' }, lifetime_status: 'ok',
        link_basis: 'source_links_then_current_manual_overrides', history_basis: 'all_available_linked_records', access_scope: 'full_business',
        purchase_history: { status: 'ok', basis: 'observed_qualifying_mis_definition', as_of: istDay(), eligible_bill_count: 0, eligible_net: null,
            average_bill_value: null, last_bill: null },
        /* Zero eligible bills is a real 0 here, and this ID is known at one
           showroom only, so its own creation date leads. */
        customer_since: { date: '2024-05-01', unique_customer_id: '999/000041', branch_code: 'QA', branch_name: 'Synthetic showroom',
            basis: 'oldest_showroom_customer_id_creation_date_across_linked_ids' },
        customer_since_status: 'ok',
        bills_as_of: '2026-09-19T02:30:00Z', stale: false, stale_reason: null,
    },
};
let contextMode = 'stale';
/* SCH-01: a queue of several accounts, so "one detail read per account on
   open" (the batch-18 regression: 50 reads on a real page) is measurable. */
const QUEUE = [41, 42, 43, 44, 45].map((id) => (id === row.task_id ? row : {
    ...row, task_id: id, customer_id: `000${id}`, customer_name: `Synthetic Queue Customer ${id}`, mobile: `90000000${id}`, account_number: `A${id}`,
}));
let queueMode = 'one';

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = { fixtureOnly: true, checks: [], pageErrors: [], unexpectedWrites: [], blockedExternal: [], detailReads: 0, detailReadsByTask: {}, phoneLayout: [] };
try {
    const context = await browser.newContext();
    const user = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'QA Fixture', role_display: 'Super Admin', branch_ids: [] };
    await context.addInitScript(({ sessionUser, origin }) => {
        if (window.location.origin !== origin) return;
        localStorage.setItem('sunaar.token', 'isolated-scheme-calling-context-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(sessionUser));
    }, { sessionUser: user, origin: new URL(base).origin });
    await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/api')) {
            if (url.origin === new URL(base).origin) return route.continue();
            report.blockedExternal.push(url.origin);
            return route.abort();
        }
        const live = answerLiveEvents(route); if (live) return live;
        const endpoint = url.pathname.slice(4);
        if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
            report.unexpectedWrites.push(`${request.method()} ${endpoint}`);
            return route.fulfill({ status: 500, json: { message: 'Unexpected write in the Scheme Calling context fixture.' } });
        }
        let data = empty;
        if (endpoint === '/auth/me') data = { user };
        if (endpoint === '/crm/scheme-calling/filter-options') data = { cycleMonth: month, showrooms: [{ branch_id: 999, showroom_code: 'QA', name: 'Synthetic', coverage_state: 'covered' }],
            rsos: [], cycles: [month], callStatuses: [], dueStatuses: [], callbackStatuses: ['due_today', 'overdue'] };
        if (endpoint === '/crm/scheme-calling') {
            const rows = queueMode === 'many' ? QUEUE : [row];
            data = { rows, total: rows.length, pages: 1, page: 1, perPage: 15, cycleMonth: month, editable: true,
                kpis: { total: rows.length, accounts_with_pending: rows.length, pending_installments: rows.length, overdue: 0, due_soon: 0, contacted: 0, untouched: rows.length, callbacks_due_today: 0, callbacks_overdue: 0 },
                callbacks: { callbacks_due_today: 0, callbacks_overdue: 0 },
                coverage: { eligibleShowrooms: 1, coveredShowrooms: 1, missingShowrooms: [], complete: true },
                sync: { status: 'success', finished_at: '2026-09-19T00:30:00Z' }, contact_restriction_storage: 'configured' };
        }
        const detail = /^\/crm\/scheme-calling\/(\d+)$/.exec(endpoint);
        const task = detail ? QUEUE.find((item) => item.task_id === Number(detail[1])) : null;
        if (task) {
            report.detailReads += 1;
            report.detailReadsByTask[task.task_id] = (report.detailReadsByTask[task.task_id] || 0) + 1;
            data = { task, accounts: [], call_history: [], customer_profile: CONTEXTS[contextMode], contact_masked: false, editable: true, callable: true };
        }
        return route.fulfill({ status: 200, json: data });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));
    const main = () => page.locator('#main-content');
    const openContext = async (width) => {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/crm/scheme-calling`);
        /* The queue row is a RecordList card; its head is the disclosure that opens the profile. */
        const head = main().locator('button.ax-list-head').filter({ hasText: row.customer_name }).first();
        await head.click();
        assert.equal(await head.getAttribute('aria-expanded'), 'true', `the ${row.customer_name} card opened`);
        const block = main().getByRole('region', { name: 'Purchases and linked records', exact: true }).first();
        await block.waitFor();
        return block;
    };
    /* OB-30: the richer meta line under the customer name, in the profile's
       identity header (not the Customer 360 block). */
    const metaLine = async () => (await main().locator('.scheme-call-profile__meta').first().innerText()).replace(/\s+/g, ' ').trim();

    /* SCH-01 (owner decision 25-Sep-2026, restored): opening the calling
       queue reads NO account profile; an account's detail is read when its
       card is opened, one read for that account only, as the old expanded
       row did. A shut card holds no call form (nothing hidden in the tab
       order). */
    queueMode = 'many';
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/crm/scheme-calling`);
    const queueHead = (id) => main().locator('button.ax-list-head').filter({ hasText: `Synthetic Queue Customer ${id}` }).first();
    await queueHead(45).waitFor();
    /* The fixture answers at once; the batch-18 page fired every read on mount. */
    await page.waitForTimeout(1500);
    assert.deepEqual(report.detailReadsByTask, {}, `the queue opened without reading any account profile (read ${JSON.stringify(report.detailReadsByTask)})`);
    assert.equal(await main().locator('.scheme-call-form').count(), 0, 'no hidden call form while every card is shut');
    const detailRead = (id) => page.waitForResponse((response) => new URL(response.url()).pathname === `/api/crm/scheme-calling/${id}`);
    let read = detailRead(43);
    await queueHead(43).click();
    await read;
    await main().getByRole('region', { name: 'Purchases and linked records', exact: true }).first().waitFor();
    assert.deepEqual(report.detailReadsByTask, { 43: 1 }, 'opening one account reads that account only');
    read = detailRead(44);
    await queueHead(44).click();
    await read;
    await page.waitForFunction(() => document.querySelectorAll('#main-content .scheme-call-profile').length === 1);
    await main().getByRole('region', { name: 'Purchases and linked records', exact: true }).first().waitFor();
    assert.deepEqual(report.detailReadsByTask, { 43: 1, 44: 1 }, 'the next account is read when it is opened');
    assert.equal(await queueHead(43).getAttribute('aria-expanded'), 'false', 'the first account closed as the next opened');
    report.checks.push({ item: 'SCH-01', readsOnOpen: 0, readsAfterTwoOpens: { ...report.detailReadsByTask } });
    queueMode = 'one';
    report.detailReads = 0;

    for (const width of [360, 1440]) {
        contextMode = 'stale';
        let block = await openContext(width);
        let text = await block.innerText();
        /* Eligible sale bills: count · net · last eligible bill date. */
        assert.match(text, /Eligible purchases\s+2 bills · .+ · last 12 Aug 2026/i, `eligible purchases at ${width}: ${text}`);
        /* OB-03: the block heading names both halves. */
        assert.match(text, /Purchases and linked records/, `block heading at ${width}: ${text}`);
        /* The linked-record facts stay, labelled as records, not bills. */
        assert.match(text, /Linked invoice records\s+3/i);
        assert.match(text, /Latest linked record\s+20 Aug 2026/i);
        assert.match(text, /Bill figures last refreshed .+ and may be out of date\./, 'a stale notice names bills_as_of');
        assert.match(text, /Eligible purchases count sale bills only/);
        /* OB-30: the eligible-bill count (the same field the block renders
           below) and "Customer since", DD-Mon-YYYY like the rest of the app. */
        assert.equal(await metaLine(), '2 eligible bills Customer since 15-Jun-2021 · QB', `meta line at ${width}`);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `overflow at ${width}`);
        await block.screenshot({ path: path.join(output, `scheme-calling-context-stale-${width}.png`) });

        contextMode = 'failed';
        block = await openContext(width);
        text = await block.innerText();
        assert.match(text, /Eligible purchases\s+Unavailable right now/i, 'a failed eligible part is unavailable, never zero');
        assert.match(text, /Linked invoice totals are unavailable right now\./);
        assert.doesNotMatch(text, /Eligible purchases\s+0\b/);
        assert.doesNotMatch(text, /may be out of date/, 'fresh figures carry no stale notice');
        /* OB-30, the missing-data case: each absent figure reads "Not
           available" — never 0, never a blank. */
        assert.equal(await metaLine(), 'Eligible bills not available Customer since not available', `missing meta line at ${width}`);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `overflow with the missing meta line at ${width}`);

        contextMode = 'none';
        block = await openContext(width);
        text = await block.innerText();
        assert.match(text, /Eligible purchases\s+No eligible sale bill/i, 'a linked advance record is not a purchase');
        assert.match(text, /Linked invoice records\s+1/i);
        /* Zero eligible bills is a real zero, so it is shown as one. */
        assert.equal(await metaLine(), '0 eligible bills Customer since 01-May-2024 · QA', `zero meta line at ${width}`);
        report.checks.push({ width, eligiblePurchases: 'pass', staleNotice: 'pass', failedPartUnavailable: 'pass', noEligibleBill: 'pass', metaLine: 'pass' });
    }
    /* Phone layout (owner, 24-Sep-2026): the scheme calling queue with a
       customer's card opened on its calling profile (stale figures, the
       longest notice), at 360 / 390 / 430 on a touch screen
       (helpers/mobile-probe.mjs). */
    await sweepPhoneAll(page, 'scheme-calling-context profile', {
        results: report.phoneLayout,
        shots: output,
        open: async () => {
            contextMode = 'stale';
            await page.goto(`${base}/crm/scheme-calling`);
            await main().locator('button.ax-list-head').filter({ hasText: row.customer_name }).first().click();
            await main().getByRole('region', { name: 'Purchases and linked records', exact: true }).first().waitFor();
        },
    });
    report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });
    assert.ok(report.detailReads >= 6, 'each profile read its calling context');
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.unexpectedWrites, [], 'opening a profile writes nothing');
} finally {
    await fs.writeFile(path.join(output, 'scheme-calling-context-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors, unexpectedWrites: report.unexpectedWrites }, null, 2));
