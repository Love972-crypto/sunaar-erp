/* Customer Purchase MIS: the "Never purchased" and "History unknown"
 * history-age filters (owner decision U214, 19-Sep-2026). Every /api call is
 * answered with synthetic data; every other origin is blocked.
 *
 * Proves, on the real page:
 *   1. While the sales history start is not configured, "Never purchased" is
 *      listed but disabled with a short explanation, and "No purchase seen ·
 *      history unknown" applies as a real server-side filter with fixed-50
 *      pages; the CSV export writes exactly that view.
 *   2. Once the service reports the start configured, "Never purchased" is
 *      enabled, and it stays enabled while the next report loads (it does not
 *      flip to disabled on every filter change).
 *   3. A transient failure of a never-purchased report reads as a load error,
 *      never as "the start is not set", and keeps the option enabled.
 *   4. The service's refusal (400) is explained in the table, is not retried,
 *      and disables the option again.
 *
 * Writes: answerLiveEvents answers only POST /api/events/ticket; any other
 * non-GET is recorded in unexpectedWrites and fails the run.
 *
 *   SUNAAR_QA_BASE=http://127.0.0.1:5441 node web/test/customer-mis-never-purchased.browser.mjs
 * Optional SUNAAR_QA_EVIDENCE_DIR writes a JSON report and a screenshot. */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { clearStaleFailure } from './helpers/evidenceDir.mjs';
import { answerLiveEvents, liveEventsStats } from './helpers/liveEvents.mjs';
import { sweepPhoneAll } from './helpers/phone-sweep-all.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5441';
const evidenceDir = process.env.SUNAAR_QA_EVIDENCE_DIR ? path.resolve(process.env.SUNAAR_QA_EVIDENCE_DIR) : null;
clearStaleFailure(evidenceDir, 'customer-mis-never-purchased-failure.png');   // null when evidence is not requested: a no-op
const report = { fixtureOnly: true, checks: [], pageErrors: [], blockedExternal: [], unexpectedWrites: [], misRequests: [], routeErrors: [], phoneLayout: [] };

const user = { id: 999996, role: 'super_admin', account_type: 'admin', full_name: 'MIS History QA Fixture', role_display: 'Super Admin' };
const emptyEnvelope = { rows: [], total: 0, pages: 0, page: 1, perPage: 50 };
const BLOCKED = 'Never purchased needs the sales history start date, which is not set yet. Choose another history age.';
const HINT = 'Available once the sales history start date is set';
const NEVER_LABEL = 'Never purchased · complete history';
const UNKNOWN_LABEL = 'No purchase seen · history unknown';
const TOTAL = 55;

/* Fixture state the steps change: the configured start (null = not set, so
   the service refuses "Never purchased"), synthetic 503s, and a held reply. */
const state = { historyStart: null, failures: 0, hold: null, refused: 0 };
const deferred = () => {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
};

const SHOWROOMS = [
    { branch_id: 1, code: 'S01', name: 'Synthetic showroom 1', active_since: '2020-01-01', closed: false, coverage_state: 'observed_source', coverage: true, bill_count: 10, net_amount: '1000.00', excluded_bills: 0 },
    { branch_id: 2, code: 'S02', name: 'Synthetic showroom 2', active_since: '2021-02-01', closed: false, coverage_state: 'observed_source', coverage: true, bill_count: 5, net_amount: '500.00', excluded_bills: 0 },
];
/* A customer of the requested history age. The two no-purchase reasons carry
   no purchase at all; the service's recency is 'unknown' and the reason is
   inactivity_bucket, exactly as crmCustomerMis returns them. */
const customer = (n, recency) => {
    const noPurchase = recency === 'never_purchased' || recency === 'history_unknown';
    return {
        unique_customer_id: `7/${String(n).padStart(4, '0')}`, customer_code: String(n).padStart(4, '0'),
        customer_name: `MIS History Customer ${n}`, branch_id: 1, branch_code: 'S01', branch_closed: false,
        history_since: '2020-01-01',
        first_observed_purchase: noPurchase ? null : '2023-06-02', last_observed_purchase: noPurchase ? null : '2024-06-24',
        observed_bill_count: noPurchase ? null : 3, period_bill_count: null, period_gross: null, period_returns: null, period_net: null,
        cohort: noPurchase ? 'unknown' : 'existing', recency: noPurchase ? 'unknown' : 'within_3',
        inactivity_bucket: noPurchase ? recency : 'active',
    };
};
const misResponse = (params) => {
    const recency = params.get('recency') || 'all';
    const page = Math.min(Number(params.get('page')) || 1, Math.ceil(TOTAL / 50));
    const first = (page - 1) * 50 + 1;
    const rows = Array.from({ length: Math.max(0, Math.min(50, TOTAL - first + 1)) }, (_, index) => customer(first + index, recency));
    return {
        rows, total: TOTAL, page, perPage: 50, pages: Math.ceil(TOTAL / 50),
        summary: {
            eligible_bills: 0, purchasing_customers: 0, unlinked_bills: 0, ambiguous_bills: 0,
            never_purchased_customers: recency === 'never_purchased' ? TOTAL : 0,
            history_unknown_customers: recency === 'history_unknown' ? TOTAL : 0,
            history_start: '2020-01-01', history_start_latest: '2021-02-01', verified_new_customers: null,
        },
        showrooms: SHOWROOMS,
        range: { from: params.get('from'), to: params.get('to') },
        filters: { branchIds: [], cohort: params.get('cohort') || 'all', recency, q: params.get('q') || '', minPeriodBills: null, minPeriodNet: null },
        thresholds: ['2026-06-19', '2026-03-19', '2025-09-19'], timezone: 'Asia/Kolkata',
        coverage: {
            unlinked_in_scope: false, closed_showrooms: 'retained_in_results',
            sales_history_start: state.historyStart, sales_history_start_state: state.historyStart ? 'configured' : 'not_configured',
            never_purchased_filter: state.historyStart ? 'available' : 'history_start_not_set',
        },
    };
};

/* A held reply can outlive its request (the page aborts a superseded report), so a
   failed fulfil is recorded rather than thrown out of the route handler. */
const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    .catch((error) => { report.routeErrors.push(error.message); });

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
try {
    const context = await browser.newContext();
    await context.addInitScript((fixtureUser) => {
        localStorage.setItem('sunaar.token', 'isolated-mis-history-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(fixtureUser));
        /* Capture what a CSV download would contain, without leaving the page. */
        window.__downloads = [];
        const createObjectURL = URL.createObjectURL.bind(URL);
        URL.createObjectURL = (blob) => {
            try { blob.text().then((text) => window.__downloads.push(text)); } catch { /* not a Blob */ }
            return createObjectURL(blob);
        };
    }, user);
    await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/api')) {
            if (url.origin === new URL(base).origin) return route.continue();
            report.blockedExternal.push(url.origin);
            return route.abort();
        }
        const live = answerLiveEvents(route);
        if (live) return live;
        const endpoint = url.pathname.slice(4);
        if (request.method() !== 'GET') {
            report.unexpectedWrites.push({ method: request.method(), endpoint });
            return json(route, { message: 'Writes are not allowed in this fixture.' }, 405);
        }
        if (endpoint === '/auth/me') return json(route, { user });
        if (endpoint === '/crm/customers/filter-options') {
            return json(route, { showrooms: SHOWROOMS.map(({ branch_id: id, code, name }) => ({ branch_id: id, code, name })), owners: [], access_scope: 'full_business', sections: { showrooms: 'ok', owners: 'ok' } });
        }
        if (endpoint === '/crm/customer-mis') {
            const params = Object.fromEntries(url.searchParams);
            report.misRequests.push(params);
            if (state.hold) await state.hold.promise;
            if (state.failures > 0) {
                state.failures -= 1;
                return json(route, { message: 'Synthetic service unavailable' }, 503);
            }
            /* The service refuses "Never purchased" until the history start is configured. */
            if (url.searchParams.get('recency') === 'never_purchased' && !state.historyStart) {
                state.refused += 1;
                return json(route, { message: 'Never purchased needs the sales history start date, which is not configured yet. Choose "No purchase seen · history unknown" or another history age.' }, 400);
            }
            return json(route, misResponse(url.searchParams));
        }
        return json(route, emptyEnvelope);
    });
    page = await context.newPage();
    page.on('pageerror', (error) => report.pageErrors.push(error.message));

    const misRequest = (predicate = () => true) => page.waitForRequest((request) => {
        const url = new URL(request.url());
        return url.pathname === '/api/crm/customer-mis' && predicate(url.searchParams);
    });
    /* The report's own Tools bar (Apply report, Reset filters, Refresh, Export CSV). */
    const filterBar = page.locator('form .ax-appbar-tools');
    const barButton = (name) => filterBar.getByRole('button', { name, exact: true }).filter({ visible: true }).first();
    const ageBox = page.getByRole('combobox', { name: 'Age of latest observed purchase', exact: true });
    const option = (label) => page.getByRole('option', { name: new RegExp(`^${label}`) });
    /* The customer list: the record list whose cards open a customer. One
       link per card head (the card body repeats it inside its facts). */
    const customerTable = page.locator('.ax-list').filter({ has: page.locator('.ax-list-head').getByRole('link', { name: /^MIS History Customer \d+$/ }) });
    const customerLinks = () => customerTable.locator('.ax-list-head').getByRole('link', { name: /^MIS History Customer \d+$/ }).count();
    /* A card's history age is one of its facts, shown once the card is open. */
    const historyAgeShown = async (label) => {
        const card = customerTable.locator('.ax-list-card').first();
        if ((await card.getAttribute('data-open')) !== 'true') await card.locator('.ax-list-caret').click();
        await card.locator('.ax-list-facts').getByText(label, { exact: true }).first().waitFor();
    };
    const records = async (count, message) => {
        await page.waitForFunction((expected) => {
            const summary = document.querySelector('.ax-pager .ax-pager-stats');
            return Boolean(summary) && new RegExp(`Records:\\s*${expected}(?!\\d)`).test(summary.textContent || '');
        }, count, { timeout: 15000 }).catch(() => { throw new Error(message); });
    };
    const openAges = async () => { await ageBox.click(); await option(NEVER_LABEL).waitFor(); };
    const closeAges = async () => { await page.keyboard.press('Escape'); await option(NEVER_LABEL).waitFor({ state: 'hidden' }); };
    const neverEnabled = () => page.waitForFunction((label) => [...document.querySelectorAll('[role="option"]')]
        .some((node) => (node.textContent || '').startsWith(label) && !node.hasAttribute('aria-disabled')), NEVER_LABEL, { timeout: 15000 });

    await page.setViewportSize({ width: 1440, height: 900 });
    let loaded = misRequest();
    await page.goto(`${base}/crm/customer-mis`);
    await loaded;
    await customerTable.getByRole('link', { name: 'MIS History Customer 2', exact: true }).first().waitFor({ timeout: 20000 });

    /* 1. Start not configured: Never purchased disabled with its reason. */
    await openAges();
    const never = option(NEVER_LABEL);
    assert.equal(await never.getAttribute('aria-disabled'), 'true', 'Never purchased is disabled until the history start is set');
    assert.match((await never.textContent()) || '', new RegExp(HINT), 'the disabled option says why');
    assert.equal(await option(UNKNOWN_LABEL).getAttribute('aria-disabled'), null, 'History unknown is always available');
    await never.click({ force: true });
    await option(NEVER_LABEL).waitFor();
    assert.equal(await ageBox.textContent().then((text) => (text || '').includes(NEVER_LABEL)), false, 'a disabled option cannot be chosen');
    let applied = misRequest((params) => params.get('recency') === 'history_unknown' && params.get('page') === '1');
    await option(UNKNOWN_LABEL).click();
    await barButton('Apply report').click();
    await applied;
    await historyAgeShown(UNKNOWN_LABEL);
    await records(TOTAL, 'the history-unknown view lists every matching customer');
    assert.equal(await customerLinks(), 50, 'fixed 50 rows per page');
    applied = misRequest((params) => params.get('recency') === 'history_unknown' && params.get('page') === '2');
    await page.getByRole('button', { name: 'Next page', exact: true }).first().click();
    await applied;
    await customerTable.getByRole('link', { name: 'MIS History Customer 51', exact: true }).first().waitFor();
    assert.equal(await customerLinks(), TOTAL - 50, 'page 2 holds the remaining rows, filtered by the server');
    assert.equal(state.refused, 0, 'the page never asked for Never purchased while the start was not set');
    report.checks.push({ step: 'start not set: Never purchased disabled with a hint; History unknown filters server-side in pages of 50', status: 'pass' });

    /* Export = view: every page of the same filter, each row labelled. */
    const before = report.misRequests.length;
    await barButton('Export CSV').click();
    await page.waitForFunction(() => window.__downloads.length > 0, null, { timeout: 30000 });
    const csv = await page.evaluate(() => window.__downloads[0]);
    const exportRequests = report.misRequests.slice(before);
    assert.ok(exportRequests.length >= 2, 'the export reads every page');
    assert.ok(exportRequests.every((params) => params.recency === 'history_unknown'), 'the export reads the applied history-age filter');
    const lines = csv.split('\n');
    const header = lines.findIndex((line) => line.startsWith('Customer ID,'));
    const showroomHeading = lines.findIndex((line) => line === 'Showroom coverage');
    const rows = lines.slice(header + 1, showroomHeading - 1).filter((line) => line.trim() !== '');
    assert.equal(rows.length, TOTAL, 'every customer of the view is exported');
    assert.ok(rows.every((line) => line.includes(`,${UNKNOWN_LABEL},`)), 'each exported row carries its history age');
    assert.ok(csv.includes(`History age,${UNKNOWN_LABEL}`), 'the export metadata names the history-age filter');
    assert.ok(csv.includes('Sales history start not configured, so no customer is labelled never purchased'), 'the export states the never-purchased rule');
    report.checks.push({ step: 'export writes exactly the history-unknown view with its filter in the metadata', status: 'pass', rows: rows.length });

    /* 2. Start configured: Never purchased is enabled, and stays enabled while
          the next report loads. */
    state.historyStart = '2022-04-01';
    let refreshed = misRequest((params) => params.get('recency') === 'history_unknown');
    await barButton('Refresh').click();
    await refreshed;
    await openAges();
    await neverEnabled();
    assert.doesNotMatch((await option(NEVER_LABEL).textContent()) || '', new RegExp(HINT), 'no hint once the start is set');
    await closeAges();
    state.hold = deferred();
    const held = misRequest((params) => params.get('q') === 'History');
    await page.getByRole('searchbox', { name: 'Customer name or ID', exact: true }).fill('History');
    await barButton('Apply report').click();
    await held;
    await openAges();
    assert.equal(await option(NEVER_LABEL).getAttribute('aria-disabled'), null, 'the option keeps its last known state while the next report loads');
    await option(NEVER_LABEL).click();
    applied = misRequest((params) => params.get('recency') === 'never_purchased' && params.get('q') === 'History');
    await barButton('Apply report').click();
    assert.equal(await page.getByText(BLOCKED).count(), 0, 'no "not set" validation while a report is still loading');
    state.hold.resolve();
    state.hold = null;
    await applied;
    await historyAgeShown(NEVER_LABEL);
    /* The applied history age is named on the bar itself, with no unapplied change pending. */
    assert.ok(((await ageBox.textContent()) || '').includes(NEVER_LABEL), 'the bar names the applied history age');
    assert.equal(await page.getByText('Filters changed. Apply report to update the data.', { exact: true }).count(), 0);
    report.checks.push({ step: 'start configured: Never purchased enabled, not flickering while loading, and applies as a filter', status: 'pass' });

    /* 3. A transient failure is a load error, not "the start is not set". */
    state.failures = 2; // the first request and its one retry
    const failedCount = report.misRequests.length;
    await page.getByRole('button', { name: 'Next page', exact: true }).first().click();
    await page.getByText('Customer report could not load.', { exact: true }).first().waitFor({ timeout: 20000 });
    assert.equal(report.misRequests.length - failedCount, 2, 'a transient failure is retried once');
    assert.equal(await page.getByText(BLOCKED).count(), 0, 'a transient failure never claims the start is not set');
    await openAges();
    assert.equal(await option(NEVER_LABEL).getAttribute('aria-disabled'), null, 'a transient failure keeps Never purchased available');
    await closeAges();
    report.checks.push({ step: 'a transient failure reads as a load error and keeps Never purchased enabled', status: 'pass' });

    /* 4. The start is unset on the server: the refusal is explained, not
          retried, and the option is disabled again. */
    state.historyStart = null;
    const refusedBefore = state.refused;
    await page.getByRole('button', { name: 'Retry', exact: true }).first().click();
    await page.getByText(BLOCKED, { exact: true }).first().waitFor({ timeout: 20000 });
    await page.waitForTimeout(2500); // longer than the 1.5 s retry delay
    assert.equal(state.refused - refusedBefore, 1, 'a refusal is not retried');
    await openAges();
    assert.equal(await option(NEVER_LABEL).getAttribute('aria-disabled'), 'true', 'a refusal disables Never purchased again');
    assert.match((await option(NEVER_LABEL).textContent()) || '', new RegExp(HINT));
    await closeAges();
    if (evidenceDir) {
        await fs.mkdir(evidenceDir, { recursive: true });
        await page.screenshot({ path: path.join(evidenceDir, 'customer-mis-never-purchased-refused-1440.png'), fullPage: true });
    }
    await barButton('Reset filters').click();
    await customerTable.getByRole('link', { name: 'MIS History Customer 2', exact: true }).first().waitFor();
    report.checks.push({ step: 'a refusal is explained once, not retried, and disables Never purchased again', status: 'pass' });

    /* 5. Phone layout (owner, 24-Sep-2026): the report with its first card
          opened on its history age, at 360 / 390 / 430 on a touch screen
          (helpers/mobile-probe.mjs). */
    await sweepPhoneAll(page, 'customer-mis-never-purchased', {
        results: report.phoneLayout,
        shots: evidenceDir,
        open: async () => {
            await page.goto(`${base}/crm/customer-mis`);
            const card = customerTable.locator('.ax-list-card').first();
            await card.locator('.ax-list-caret').click();
            await card.locator('.ax-list-facts').waitFor();
        },
    });
    report.checks.push({ step: 'phone layout probe at 360 / 390 / 430', status: 'pass' });

    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.blockedExternal, []);
    assert.deepEqual(report.unexpectedWrites, [], 'only the realtime ticket POST is allowed');
    report.liveEvents = { ...liveEventsStats };
} catch (error) {
    report.failure = error.message;
    if (page) {
        report.failureBody = (await page.locator('body').innerText().catch(() => 'Unavailable')).slice(0, 4000);
        if (evidenceDir) {
            await fs.mkdir(evidenceDir, { recursive: true });
            await page.screenshot({ path: path.join(evidenceDir, 'customer-mis-never-purchased-failure.png'), fullPage: true }).catch(() => {});
        }
    }
    throw error;
} finally {
    state.hold?.resolve();
    if (evidenceDir) {
        await fs.mkdir(evidenceDir, { recursive: true });
        await fs.writeFile(path.join(evidenceDir, 'customer-mis-never-purchased-browser.json'), JSON.stringify(report, null, 2));
    }
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors, unexpectedWrites: report.unexpectedWrites, misRequests: report.misRequests.length, liveEvents: report.liveEvents }, null, 2));
