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
 *   - a window with fewer returners than the cap hides nothing and says so;
 *   - RET-01: each returner's compact figures carry their exact rupees, and a
 *     missing return value, with every count or share built on a missing
 *     figure, reads "No data", never 0 or 0.0%.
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
import { sweepPhoneAll } from './helpers/phone-sweep-all.mjs';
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
   55 salespeople — past the old Top-10 cap and past one 50-row page. Each
   shows 2 customers of its own, so the rows add up to 110 while the true
   distinct total is 70: the same shoppers were billed by several of them.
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
const ROW_CUSTOMER_SUM = RSOS.slice(0, 55).reduce((sum, row) => sum + row.customers, 0);   // 110
const RSO_TOTALS = { rsos: 55, bills: 110, customers: 70, net_value: '54000.00', return_value: '500.00', bills_with_return: 1 };
const ADMIN_COUNTER = { rsos: 1, bills: 4, customers: 4, net_value: '3000.00', return_value: '0.00', bills_with_return: 0 };
/* The company card on the same screen: 54,000 of RSO net + 3,000 of ADMIN. */
const DASHBOARD_KPIS = {
    walked_in: 40, converted: 25, conversion_pct: 62.5, non_conversion: 15, bill_only: 20, kitty_only: 5, bill_and_kitty: 0,
    kitty_total: 5, bill_total: 20, bills: 114, gross_purchase_value: '57500.00', net_purchase_value: '57000.00',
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
/* The small window also carries lakh-sized figures, so the exact rupees
   differ from the compact ones, and a last returner whose return value and
   bill count the server did not send (sorted last, as NULLS LAST does). */
const RETURNS_SMALL = {
    ...RETURNS_CAPPED,
    kpis: { ...RETURNS_CAPPED.kpis, returners: 3 },
    top_returners: [
        { ...returner(1), total_return_value: '284500.00', lifetime_net_purchase: '1126750.00' },
        { ...returner(2), total_return_value: '142250.00' },
        { ...returner(3), total_return_value: null, total_bills: null },
    ],
};

let returnsMode = 'capped';
const report = { fixtureOnly: true, checks: [], pageErrors: [], unexpectedWrites: [], blockedExternal: [], phoneLayout: [] };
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
    /* The RSO Pulse is an anvatrix section (id on the <section>) whose list
       is one card per RSO, then one Total card. */
    const section = page.locator('section#crx-rsos');
    await section.waitFor();
    const table = page.locator('#crx-rsos-table');
    const rsoCards = table.locator('.ax-list-card').filter({ hasNot: page.locator('.ax-list-title', { hasText: /^Total/ }) });
    await rsoCards.first().waitFor();
    /* The card title is the RSO name as sent (e.g. "RSO 18-218"); its meta is the emp code. */
    const cardFor = (title) => table.locator('.ax-list-card').filter({ has: page.locator('.ax-list-title', { hasText: new RegExp(`^${title}(-[0-9]+)?$`) }) }).first();
    const factsOf = async (card) => {
        if (await card.locator('.ax-list-head').getAttribute('aria-expanded') !== 'true') await card.locator('.ax-list-caret').click();
        return Object.fromEntries(await card.locator('.ax-list-facts > div').evaluateAll((nodes) => nodes.map((node) => [
            node.querySelector('.ax-list-fact-k').textContent.trim(), node.querySelector('.ax-list-fact-v').textContent.trim()])));
    };

    const pageOne = await rsoCards.count();
    assert.equal(pageOne, 50, 'the first page shows a full 50 rows, so nothing is capped at ten');
    check('rso-rows-page-1', pageOne);

    const sub = (await section.locator('.ax-section-sub').first().textContent()).replace(/\s+/g, ' ').trim();
    assert.match(sub, /Every RSO who billed in this window/, 'the sub-line must not imply a top-N cap');
    assert.match(sub, /55 RSOs/, 'ADMIN is dropped, so 56 payload rows read as 55 RSOs');
    assert.match(sub, /excludes ADMIN counter login \(₹3k\)/, 'the sub-line names the exclusion and its value');
    check('rso-subline', sub);

    /* ADMIN is never a listed row, whatever the response carried. */
    const listedText = (await table.innerText()).replace(/\s+/g, ' ');
    assert.doesNotMatch(listedText, /ADMIN/i, 'the shared counter login is not an RSO and never appears in the list');
    check('admin-not-listed', true);

    /* The Total card is the server aggregate, not a sum of the rows. */
    const totalCard = table.locator('.ax-list-card').filter({ has: page.locator('.ax-list-title', { hasText: /^Total/ }) }).first();
    await totalCard.waitFor();
    assert.match((await totalCard.locator('.ax-list-title').textContent()).trim(), /^Total · 55 RSOs$/, 'the footer states how many RSOs it covers');
    const totals = await factsOf(totalCard);
    assert.equal(totals.Net, '₹54k', 'the footer net is the server total over every RSO');
    /* CRMD-01 (owner decision 25-Sep-2026, restored): the compact figure
       carries its exact rupees as a tooltip, on the card head and on the Net
       fact alike, as the old "₹17,000" title on the total net cell did. */
    assert.equal(await totalCard.locator('.ax-list-figure [title]').getAttribute('title'), '₹54,000',
        'the exact footer net is reachable behind the compact ₹54k');
    const netFactOf = (card) => card.locator('.ax-list-facts > div')
        .filter({ has: page.locator('.ax-list-fact-k', { hasText: /^Net$/ }) }).locator('.ax-list-fact-v [title]');
    assert.equal(await netFactOf(totalCard).getAttribute('title'), '₹54,000', 'the opened footer names the exact net too');
    const returnsFact = totalCard.locator('.ax-list-facts > div')
        .filter({ has: page.locator('.ax-list-fact-k', { hasText: /^Returns$/ }) }).locator('.ax-list-fact-v [title]');
    assert.equal(await returnsFact.getAttribute('title'), '₹500', 'and the exact returns');
    check('exact-rupees-behind-compact', '₹54k → ₹54,000');
    assert.equal(totals.Bills, '110', 'bills are additive and come from the server');
    assert.equal(totals.Customers, '70', 'the distinct customer total counts a shared shopper once');
    assert.notEqual(totals.Customers, String(ROW_CUSTOMER_SUM),
        'adding the rows customer column would give 110 — the bug this replaced');
    check('rso-total-row', totals);

    /* The reader can reconcile: RSO total + ADMIN = the Net Purchase card. */
    const kpiText = (await page.locator('#main-content .ax-field-grid').first().innerText()).replace(/\s+/g, ' ');
    assert.match(kpiText, /Net Purchase ₹57k/i, 'the company card the RSO total must agree with');
    const netKpi = page.locator('#main-content .ax-field-grid .ax-stat').filter({ has: page.locator('.ax-stat-eyebrow', { hasText: /^Net Purchase$/ }) });
    assert.equal(await netKpi.locator('.ax-stat-value [title]').getAttribute('title'), '₹57,000', 'CRMD-01: the Net Purchase card names its exact rupees');
    const returnKpi = page.locator('#main-content .ax-field-grid .ax-stat').filter({ has: page.locator('.ax-stat-eyebrow', { hasText: /^Return Value$/ }) });
    assert.equal(await returnKpi.locator('.ax-stat-value [title]').getAttribute('title'), '₹500', 'CRMD-01: and the Return Value card');
    assert.equal(Number(RSO_TOTALS.net_value) + Number(ADMIN_COUNTER.net_value), Number(DASHBOARD_KPIS.net_purchase_value),
        'the fixture figures reconcile, and the page states both of them');
    check('cards-reconcile', '54000 + 3000 = 57000');

    /* Missing is not zero: RSO 18 has no net value. */
    const rso18 = cardFor('RSO 18');
    assert.equal((await rso18.locator('.ax-list-meta').first().textContent()).trim(), '218', 'the eighteenth salesperson is listed by emp code');
    assert.equal((await rso18.locator('.ax-list-figure').textContent()).trim(), 'No data', 'an RSO whose net the server did not send reads "No data", never ₹0');
    assert.equal(await rso18.locator('.ax-list-figure [title]').count(), 0, 'a missing net has no exact-rupee tooltip (never "₹0")');
    assert.equal((await factsOf(rso18)).Net, 'No data');
    /* A present RSO net carries its exact rupees (CRMD-01). */
    assert.equal(await cardFor('RSO 02').locator('.ax-list-figure [title]').getAttribute('title'), '₹1,000');
    check('missing-is-not-zero', true);

    /* Every RSO is pageable: the 55th is on page two. */
    await table.getByRole('navigation', { name: 'Pagination' }).getByRole('button', { name: 'Next page' }).click();
    await page.waitForFunction(() => [...document.querySelectorAll('#crx-rsos-table .ax-list-card .ax-list-title')]
        .filter((node) => !/^Total/.test(node.textContent)).length === 5);
    await cardFor('RSO 55').waitFor();
    check('rso-page-2', 5);

    /* A search narrows the list: the footer says so and does not state the
       distinct customer count, which cannot be summed. */
    await section.getByLabel('Search RSOs').fill('RSO 01');
    await page.waitForFunction(() => [...document.querySelectorAll('#crx-rsos-table .ax-list-card .ax-list-title')]
        .filter((node) => !/^Total/.test(node.textContent)).length === 1);
    assert.match((await totalCard.locator('.ax-list-title').textContent()).trim(), /^Total of the 1 matching RSOs$/, 'a narrowed footer never claims to be the company total');
    const matching = await factsOf(totalCard);
    assert.doesNotMatch(matching.Customers, /\d/, `a distinct customer count is not additive, so no figure is given (saw "${matching.Customers}")`);
    check('rso-search-total', matching);
    await page.screenshot({ path: path.join(output, 'crm-rso-board.png'), fullPage: true });

    /* ── 2) Returns Analysis: the capped leaderboard ─────────────────── */
    await page.goto(`${base}/crm/returns`);
    const returners = page.locator('section#crx-returners');
    await returners.waitFor();
    await returners.locator('.ax-list-card').first().waitFor();
    assert.equal(await returners.locator('.ax-list-card').count(), 50, 'the capped leaderboard lists its 50');
    const cappedSub = (await returners.locator('.ax-section-sub').first().textContent()).replace(/\s+/g, ' ').trim();
    assert.match(cappedSub, /^Top 50 of 480 returners/, 'the cap is named against the Returners KPI on the same screen');
    assert.match(cappedSub, /returned by these 50/, 'the money figure is named as the listed rows, not the window');
    assert.doesNotMatch(cappedSub, /^50 customers/, 'fifty rows are never captioned as the whole returner base');
    check('returners-capped-subline', cappedSub);
    const returnsKpiText = (await page.locator('#main-content .ax-field-grid').first().innerText()).replace(/\s+/g, ' ');
    assert.match(returnsKpiText, /Returners 480/i, 'the Returners KPI the sub-line refers to is on screen');

    returnsMode = 'small';
    await page.goto(`${base}/crm/returns`);
    await returners.locator('.ax-list-card').first().waitFor();
    await page.waitForFunction(() => document.querySelectorAll('section#crx-returners .ax-list-card').length === 3);
    const smallSub = (await returners.locator('.ax-section-sub').first().textContent()).replace(/\s+/g, ' ').trim();
    assert.match(smallSub, /^3 returners/, 'below the cap nothing is hidden, so no cap is claimed');
    assert.doesNotMatch(smallSub, /Top 3 of/);
    check('returners-uncapped-subline', smallSub);

    /* RET-01 (owner decision 25-Sep-2026, restored): a returner's compact
       figures carry their exact rupees, on the card head and on the opened
       Return value and Lifetime net facts. A return value the server did not
       send reads "No data" with no tooltip, and so does every count, rate or
       share built on a missing figure: never 0 or 0.0% beside it. */
    const returnerCard = (n) => returners.locator('.ax-list-card')
        .filter({ has: page.locator('.ax-list-title', { hasText: new RegExp(`^Synthetic returner ${n}$`) }) }).first();
    const exactFact = (card, name) => card.locator('.ax-list-facts > div')
        .filter({ has: page.locator('.ax-list-fact-k', { hasText: new RegExp(`^${name}$`) }) }).locator('.ax-list-fact-v [title]');
    const largest = returnerCard(1);
    assert.equal(await largest.locator('.ax-list-figure [title]').getAttribute('title'), '₹2,84,500',
        'RET-01: the returner figure names its exact rupees behind the compact −₹2.85L');
    const largestFacts = await factsOf(largest);
    assert.equal(await exactFact(largest, 'Return value').getAttribute('title'), '₹2,84,500', 'RET-01: and the opened Return value fact');
    assert.equal(await exactFact(largest, 'Lifetime net').getAttribute('title'), '₹11,26,750', 'RET-01: and the Lifetime net fact');
    assert.equal(largestFacts['Share of largest returner'], '100.0%');
    assert.equal((await factsOf(returnerCard(2)))['Share of largest returner'], '50.0%', 'a share of two known figures is still a figure');
    const unknownReturner = returnerCard(3);
    assert.equal((await unknownReturner.locator('.ax-list-figure').textContent()).trim(), 'No data', 'a missing return value reads "No data", never ₹0');
    assert.equal(await unknownReturner.locator('.ax-list-figure [title]').count(), 0, 'a missing return value has no exact-rupee tooltip');
    const unknownFacts = await factsOf(unknownReturner);
    assert.deepEqual(
        { returnValue: unknownFacts['Return value'], share: unknownFacts['Share of largest returner'], bills: unknownFacts.Bills, rate: unknownFacts['Return-bill %'] },
        { returnValue: 'No data', share: 'No data', bills: 'No data', rate: 'No data' },
        'the share, bill count and return-bill % of a returner with missing figures read "No data", never 0 or 0.0%');
    assert.equal(unknownFacts['Return bills'], '1', 'a count the server did send is still shown');
    assert.equal(await exactFact(unknownReturner, 'Return value').count(), 0, 'no tooltip on the missing Return value fact');
    check('returner-exact-and-missing', { exact: '₹2,84,500', lifetime: '₹11,26,750', missing: unknownFacts });
    await page.screenshot({ path: path.join(output, 'crm-returners-cap.png'), fullPage: true });

    /* ── 3) Phone layout (owner, 24-Sep-2026) ───────────────────────── */
    /* The RSO board with its search, 50 cards and pager, and the returners
       leaderboard, at 360 / 390 / 430 on a touch screen (helpers/mobile-probe.mjs). */
    await sweepPhoneAll(page, 'crm-rso-board /crm/dashboard', {
        results: report.phoneLayout,
        shots: output,
        open: async () => {
            await page.goto(`${base}/crm/dashboard`);
            await rsoCards.first().waitFor();
            await table.getByRole('navigation', { name: 'Pagination' }).waitFor();
        },
    });
    await sweepPhoneAll(page, 'crm-rso-board /crm/returns', {
        results: report.phoneLayout,
        shots: output,
        open: async () => {
            await page.goto(`${base}/crm/returns`);
            await returners.locator('.ax-list-card').first().waitFor();
        },
    });
    check('phone-layout-probe', [360, 390, 430]);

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
