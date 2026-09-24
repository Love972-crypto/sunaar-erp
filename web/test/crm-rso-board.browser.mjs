/* GAP-04 (owner decision 20-Sep-2026, batch 14) — the CRM screens must never
 * caption or total a capped list as if it held everything.
 *
 * CRM Overview, "RSO Pulse":
 *   - every salesperson the server sends is listed and pageable (the fixture
 *     sends 18, well past the old Top-10 cap);
 *   - the footer total is the SERVER's own aggregate over every RSO in scope,
 *     not a sum of the visible rows, and its customer count is a DISTINCT
 *     count: a shopper billed by several salespeople is counted ONCE, so the
 *     footer must NOT equal the sum of the rows' own customer column;
 *   - ADMIN (the shared counter login, which is not an RSO) never appears in
 *     the list even if a response carries it, and the sub-line names it with
 *     its value, so the RSO total and the Net Purchase card reconcile;
 *   - a search narrows the list: the footer says the rows are the matching
 *     ones and leaves the distinct customer cell EMPTY, because a distinct
 *     count is not additive;
 *   - missing is not zero: an RSO whose net the server did not send reads
 *     "No data", never Rs 0.
 *
 * Returns Analysis, "Top Returners":
 *   - the leaderboard names its cap against the Returners KPI on the same
 *     screen ("Top 50 of 480 returners"), and its money figure is named as
 *     "returned by these 50", never as the window's return value;
 *   - a window with fewer returners than the cap hides nothing and says so.
 *
 * Read-only rule: only the realtime ticket POST may leave these pages; any
 * other write is recorded and fails the run. Nothing reaches a backend.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { evidenceDir, clearStaleFailure } from './helpers/evidenceDir.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'crm-rso-board-failure.png');
await assertFixtureServer(base);

const empty = { rows: [], total: 0, pages: 0, page: 1, perPage: 50, data: [], pagination: { total: 0, pages: 0, page: 1, perPage: 50 } };
const sessionUser = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'QA Fixture', branch_ids: [] };

/* ── CRM Overview fixture ───────────────────────────────────────────────
   18 salespeople — past the old Top-10 cap and past one 15-row page. Each
   shows 2 customers of its own, so the rows add up to 36 while the true
   distinct total is 25: the same shoppers were billed by several of them.
   RSO 18 has no net value at all (missing is not zero). ADMIN-9 is in the
   payload on purpose: the page must drop it whatever the server sends. */
const rsoRow = (n) => ({
    rso_name: `RSO ${String(n).padStart(2, '0')}-${200 + n}`,
    rso_emp_code: String(200 + n),
    bills: 2,
    customers: 2,
    net_value: n === 18 ? null : '1000.00',
    return_value: n === 1 ? '500.00' : '0.00',
    bills_with_return: n === 1 ? 1 : 0,
});
const RSOS = [
    ...Array.from({ length: 55 }, (unused, index) => rsoRow(index + 1)),
    { rso_name: 'ADMIN-9', rso_emp_code: '9', bills: 4, customers: 4, net_value: '3000.00', return_value: '0.00', bills_with_return: 0 },
];
const ROW_CUSTOMER_SUM = RSOS.slice(0, 18).reduce((sum, row) => sum + row.customers, 0);   // 36
const RSO_TOTALS = { rsos: 18, bills: 36, customers: 25, net_value: '17000.00', return_value: '500.00', bills_with_return: 1 };
const ADMIN_COUNTER = { rsos: 1, bills: 4, customers: 4, net_value: '3000.00', return_value: '0.00', bills_with_return: 0 };
/* The company card on the same screen: 17,000 of RSO net + 3,000 of ADMIN. */
const DASHBOARD_KPIS = {
    walked_in: 40, converted: 25, conversion_pct: 62.5, non_conversion: 15, bill_only: 20, kitty_only: 5, bill_and_kitty: 0,
    kitty_total: 5, bill_total: 20, bills: 40, gross_purchase_value: '20500.00', net_purchase_value: '20000.00',
    return_value: '500.00', return_pct: 2.4, bills_with_return: 1, bills_fully_returned: 0,
};
const DASHBOARD = {
    range: { from: '2026-09-01', to: '2026-09-20' },
    basis: 'crm_customer_created_date',
    kpis: DASHBOARD_KPIS,
    branches: [{ branch_id: 1, code: 'BR1', name: 'Synthetic showroom', on_roster: true, active_since: '2020-04-01',
        coverage_state: 'observed_source', walked_in: 40, converted: 25, kitty_count: 5, non_conversion: 15, conversion_pct: 62.5,
        bills: 40, gross_value: '20500.00', net_value: '20000.00', return_value: '500.00', return_pct: 2.4, bills_with_return: 1 }],
    rsos: RSOS,
    rso_totals: RSO_TOTALS,
    rso_admin_counter: ADMIN_COUNTER,
};

/* ── Returns fixture ────────────────────────────────────────────────────
   A capped leaderboard (50 rows) beside a Returners KPI of 480, and a small
   window where nothing is hidden. */
const returner = (n) => ({
    unique_customer_id: `1/${String(n).padStart(5, '0')}`,
    customer_id: String(n).padStart(5, '0'),
    customer_name: `Synthetic returner ${n}`,
    branch_code: 'BR1',
    return_bills: 1,
    total_bills: 2,
    total_return_value: '100.00',
    lifetime_net_purchase: '900.00',
});
const RETURNS_CAPPED = {
    range: { from: '2026-09-01', to: '2026-09-20' },
    kpis: { bills_with_return: 620, bills_fully_returned: 12, bills_partial_return: 608, return_value: '90000.00',
        gross_value: '900000.00', net_value: '810000.00', return_pct: 10, returners: 480, full_returners: 11 },
    top_returners: Array.from({ length: 50 }, (unused, index) => returner(index + 1)),
    top_returners_limit: 50,
    full_bill_returns: [],
    full_bill_pagination: { page: 1, perPage: 50, total: 0, pages: 1, largest_return: null },
};
const RETURNS_SMALL = {
    ...RETURNS_CAPPED,
    kpis: { ...RETURNS_CAPPED.kpis, returners: 3 },
    top_returners: Array.from({ length: 3 }, (unused, index) => returner(index + 1)),
};

let returnsMode = 'capped';
const report = { fixtureOnly: true, checks: [], pageErrors: [], unexpectedWrites: [], blockedExternal: [] };
const check = (name, detail) => report.checks.push({ name, detail });

const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
try {
    const context = await browser.newContext();
    await context.addInitScript((user) => {
        localStorage.setItem('sunaar.token', 'isolated-rso-board-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(user));
    }, sessionUser);

    await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/api')) {
            if (url.origin === new URL(base).origin) return route.continue();
            report.blockedExternal.push(url.origin);
            return route.abort();
        }
        /* The realtime ticket POST is the ONE write a read-only page makes. */
        const live = answerLiveEvents(route);
        if (live) return live;
        if (!['GET', 'HEAD'].includes(request.method())) {
            report.unexpectedWrites.push({ method: request.method(), endpoint: url.pathname.slice(4) });
            return route.fulfill({ status: 405, json: { message: 'Synthetic fixture refuses unexpected writes' } });
        }
        const endpoint = url.pathname.slice(4);
        let data = empty;
        if (endpoint === '/auth/me') data = { user: sessionUser };
        if (endpoint === '/crm/dashboard') data = DASHBOARD;
        if (endpoint === '/crm/returns') data = returnsMode === 'capped' ? RETURNS_CAPPED : RETURNS_SMALL;
        if (endpoint === '/crm/visits/metrics') return route.fulfill({ status: 503, json: { message: 'Synthetic walk-in figures unavailable' } });
        return route.fulfill({ status: 200, json: data });
    });

    page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));

    /* ── 1) CRM Overview: the RSO board ─────────────────────────────── */
    await page.goto(`${base}/crm/dashboard`);
    /* SectionCard puts `id` on its BODY; the sub note, the search box and the
       pager live in the header and footer beside it, inside the card. */
    const body = page.locator('#crx-rsos');
    await body.waitFor();
    const section = body.locator('..');
    const table = page.locator('#crx-rsos-table');
    await table.locator('.sov-tr--click').first().waitFor();

    const pageOne = await table.locator('.sov-tr--click').count();
    assert.equal(pageOne, 50, 'the first page shows a full 50 rows, so nothing is capped at ten');
    check('rso-rows-page-1', pageOne);

    /* textContent, not innerText: the card CSS uppercases the sub note. */
    const sub = (await section.locator('.sov-card__sub').first().textContent()).replace(/\s+/g, ' ').trim();
    assert.match(sub, /Every RSO who billed in this window/, 'the sub-line must not imply a top-N cap');
    assert.match(sub, /18 RSOs/, 'ADMIN is dropped, so 19 payload rows read as 18 RSOs');
    assert.match(sub, /excludes ADMIN counter login \(₹3k\)/, 'the sub-line names the exclusion and its value');
    check('rso-subline', sub);

    /* ADMIN is never a listed row, whatever the response carried. */
    const listedText = (await table.innerText()).replace(/\s+/g, ' ');
    assert.doesNotMatch(listedText, /ADMIN/i, 'the shared counter login is not an RSO and never appears in the list');
    check('admin-not-listed', true);

    /* The footer is the server aggregate, not a sum of the rows. */
    const totalRow = table.locator('[data-rso-total]');
    await totalRow.waitFor();
    assert.equal(await totalRow.getAttribute('data-rso-total'), 'all');
    const totalCells = await totalRow.locator('[role="cell"]').evaluateAll((nodes) =>
        nodes.map((node) => ({ text: node.textContent.trim(), title: node.getAttribute('title') })));
    assert.match(totalCells[0].text, /^Total · 18 RSOs$/, 'the footer states how many RSOs it covers');
    assert.equal(totalCells[1].text, '₹17k');
    assert.equal(totalCells[1].title, '₹17,000', 'the footer net is the server total over every RSO');
    assert.equal(totalCells[3].text, '36', 'bills are additive and come from the server');
    assert.equal(totalCells[5].text, '25', 'the distinct customer total counts a shared shopper once');
    assert.notEqual(totalCells[5].text, String(ROW_CUSTOMER_SUM),
        'adding the rows customer column would give 36 — the bug this replaced');
    check('rso-total-row', totalCells.map((cell) => cell.text));

    /* The reader can reconcile: RSO total + ADMIN = the Net Purchase card. */
    const kpiText = (await page.locator('.sov-kpis').innerText()).replace(/\s+/g, ' ');
    assert.match(kpiText, /Net Purchase ₹20k/i, 'the company card the RSO total must agree with');
    assert.equal(Number(RSO_TOTALS.net_value) + Number(ADMIN_COUNTER.net_value), Number(DASHBOARD_KPIS.net_purchase_value),
        'the fixture figures reconcile, and the page states both of them');
    check('cards-reconcile', '17000 + 3000 = 20000');

    /* Missing is not zero: RSO 18 has no net value. */
    await page.getByRole('navigation', { name: 'CRM RSO pagination' }).getByRole('button', { name: 'Next page' }).click();
    await page.waitForFunction(() => document.querySelectorAll('#crx-rsos-table .sov-tr--click').length === 3);
    const lastPageText = (await table.innerText()).replace(/\s+/g, ' ');
    /* RsoCell renders an emp-code chip plus the clean name (utils/rso.js). */
    assert.match(lastPageText, /\b218 RSO 18\b/, 'the eighteenth salesperson is reachable');
    assert.match(lastPageText, /No data/i, 'an RSO whose net the server did not send reads "No data", never ₹0');
    check('missing-is-not-zero', true);

    /* A search narrows the list: the footer says so and drops the distinct
       customer cell, which cannot be summed. */
    await section.getByLabel('Search RSOs').fill('RSO 01');
    await page.waitForFunction(() => document.querySelectorAll('#crx-rsos-table .sov-tr--click').length === 1);
    assert.equal(await totalRow.getAttribute('data-rso-total'), 'matching');
    const matchingCells = await totalRow.locator('[role="cell"]').evaluateAll((nodes) => nodes.map((node) => node.textContent.trim()));
    assert.match(matchingCells[0], /^Total of the 1 matching RSOs$/, 'a narrowed footer never claims to be the company total');
    assert.equal(matchingCells[5], '', 'a distinct customer count is not additive, so the cell is left empty');
    check('rso-search-total', matchingCells);
    await page.screenshot({ path: path.join(output, 'crm-rso-board.png'), fullPage: true });

    /* ── 2) Returns Analysis: the capped leaderboard ─────────────────── */
    await page.goto(`${base}/crm/returns`);
    const returnersBody = page.locator('#crx-returners');
    await returnersBody.waitFor();
    const returners = returnersBody.locator('..');
    await returnersBody.locator('.sov-tr--click').first().waitFor();
    const cappedSub = (await returners.locator('.sov-card__sub').first().textContent()).replace(/\s+/g, ' ').trim();
    assert.match(cappedSub, /^Top 50 of 480 returners/, 'the cap is named against the Returners KPI on the same screen');
    assert.match(cappedSub, /returned by these 50/, 'the money figure is named as the listed rows, not the window');
    assert.doesNotMatch(cappedSub, /^50 customers/, 'fifty rows are never captioned as the whole returner base');
    check('returners-capped-subline', cappedSub);
    const returnsKpiText = (await page.locator('.sov-kpis').innerText()).replace(/\s+/g, ' ');
    assert.match(returnsKpiText, /Returners 480/i, 'the Returners KPI the sub-line refers to is on screen');

    returnsMode = 'small';
    await page.goto(`${base}/crm/returns`);
    await returnersBody.locator('.sov-tr--click').first().waitFor();
    await page.waitForFunction(() => document.querySelectorAll('#crx-returners .sov-tr--click').length === 3);
    const smallSub = (await returners.locator('.sov-card__sub').first().textContent()).replace(/\s+/g, ' ').trim();
    assert.match(smallSub, /^3 returners/, 'below the cap nothing is hidden, so no cap is claimed');
    assert.doesNotMatch(smallSub, /Top 3 of/);
    check('returners-uncapped-subline', smallSub);
    await page.screenshot({ path: path.join(output, 'crm-returners-cap.png'), fullPage: true });

    assert.deepEqual(report.unexpectedWrites, [], 'these pages are read-only apart from the realtime ticket');
    assert.deepEqual(report.pageErrors, [], 'no page error');
    assert.deepEqual(report.blockedExternal, [], 'nothing left the fixture');
    report.ok = true;
} catch (error) {
    report.ok = false;
    report.error = error.message;
    if (page) await page.screenshot({ path: path.join(output, 'crm-rso-board-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'crm-rso-board.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ fixture: 'crm-rso-board', ok: report.ok, checks: report.checks.length }));
