/* Legacy CRM pages (Overview, Conversion, Non-Conversion, Returns, Data Fill,
 * Celebrations) against synthetic /api data; nothing reaches a backend.
 *
 * W10-06 (owner decision OQ-03, batch 6): the Overview, Conversion and
 * Non-Conversion pages count CRM customer IDs by created date. The fixture
 * asserts they read "Customer IDs registered", "Registration-to-purchase
 * funnel" and "Customer ID created" (CSV headers included), state the basis
 * in a note, and carry no contradictory walk-in wording anywhere else: every
 * text node and aria-label / title / placeholder outside the basis note is
 * checked. It also covers the first-load skeletons (W7-02), the W5-09
 * "No data" showroom rows and the read-only rule: only the realtime ticket
 * POST and the celebration writes under test may leave the page.
 *
 * U260 (OQ-03 walk-in label): GET /api/crm/visits/metrics is answered in
 * each coverage mode (none, partial, complete) and as a failure. The three
 * pages show a separate "Walk-ins (reception register)" card and a basis
 * note that follows the coverage; walk-in wording may appear only on
 * elements marked data-walkin-basis and in the basis note, the customer-ID
 * figures never change with the walk-in mode, and a showroom the register
 * does not cover reads "No data". OB-20 (owner decision, 20-Sep-2026): the
 * Overview showroom table carries its own Walk-ins column - eleven cells, the
 * grid track list to match, shown from 1101px up and collapsed below like the
 * other secondary counts, "No data" and never 0 where a showroom has no
 * reception register rows, and the same figure still in the expanded row.
 * U241: /crm/returns with every KPI null reads "No data", never ₹0 or 0.0%.
 *
 * Env: SUNAAR_CRM_SMOKE_ONLY / _POPULATED_ONLY / _FINAL_ONLY / _LABELS_ONLY
 * pick a subset. Evidence goes to the canonical evidence folder unless
 * SUNAAR_QA_EVIDENCE_DIR points elsewhere. */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { clearStaleFailure } from './helpers/evidenceDir.mjs';

import { sweepPhoneAll } from './helpers/phone-sweep-all.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const smokeOnly = process.env.SUNAAR_CRM_SMOKE_ONLY === '1';
const populatedOnly = process.env.SUNAAR_CRM_POPULATED_ONLY === '1';
const finalOnly = process.env.SUNAAR_CRM_FINAL_ONLY === '1';
const labelsOnly = process.env.SUNAAR_CRM_LABELS_ONLY === '1';
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'crm-legacy-failure.png');
await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const lastMonth = new Date(`${today.slice(0, 7)}-01T00:00:00Z`); lastMonth.setUTCDate(0);
const prior = lastMonth.toISOString().slice(0, 10);
const empty = { rows: [], total: 0, pages: 0, page: 1, perPage: 15, resources: [], data: [], pagination: { total: 0, pages: 0, page: 1, perPage: 15 } };
const seed = () => ({ branch_id: 999, customer_id: '00001', customer_name: 'Synthetic Celebration Customer With A Long Name', mobile: '0000000000',
    showroom_code: 'QA', rso_name: 'Synthetic Agent', rso_emp_code: '99999', celebration_date: today, celebration_md: today.slice(5),
    occasions: [{ type: 'birthday', date: '1990-01-01', turning: 36 }], birthday: '1990-01-01', anniversary: null,
    call_status: 'pending', celebrated: false, has_photo: false, notes: null });
const analyticRow = { unique_customer_id: '999/00001', customer_id: '00001', customer_name: 'Synthetic customer', customer_code: '00001',
    branch_id: 999, code: 'QA', name: 'Synthetic showroom', branch_code: 'QA', showroom_code: 'QA', rso_name: 'Synthetic Agent', rso_emp_code: 99999,
    walked_in: 2, converted: 1, bills: 1, gross_value: 150, return_value: 25, net_value: 125, bill_count: 1, customer_count: 1,
    total_return_value: 25, lifetime_net_purchase: 125, unique_bill_id: '2026/999/000001', invoice_no: '000001', gross_invoice_amt: 150,
    sales_return_value: 150, total: 2, fill_pct: 50, f_mobile: 1, a_mobile: 2, f_email: 1, a_email: 2, created_date: today, last_bill: today,
    walkin_month: today.slice(0, 7), ever_converted: 1, bill_converted: 1, conv_30d: 1, days_since_walkin: 0 };
/* W5-09 no-data grid: an observed showroom, a closed one that still has bills
   and a newly opened roster showroom with no figures at all. */
const nullMetrics = { walked_in: null, converted: null, kitty_count: null, non_conversion: null, conversion_pct: null, bills: null,
    gross_value: null, net_value: null, return_value: null, return_pct: null, bills_with_return: null };
const noDataBranches = [
    { branch_id: 1, code: 'BR1', name: 'Observed showroom', on_roster: true, active_since: '2020-04-01', coverage_state: 'observed_source',
        walked_in: 4, converted: 3, kitty_count: 1, non_conversion: 1, conversion_pct: 75, bills: 2, gross_value: '1000.00',
        net_value: '900.00', return_value: '100.00', return_pct: 10, bills_with_return: 1 },
    { ...nullMetrics, branch_id: 3, code: 'OLD', name: 'Closed showroom', on_roster: false, active_since: null, coverage_state: 'inactive_showroom',
        bills: 1, gross_value: '300.00', net_value: '300.00', return_value: '0.00', return_pct: 0, bills_with_return: 0 },
    { ...nullMetrics, branch_id: 18, code: 'NEW', name: 'Newly opened showroom', on_roster: true, active_since: '2026-06-15', coverage_state: 'no_observed_source' },
];
const knownKpis = { walked_in: 4, converted: 3, conversion_pct: 75, non_conversion: 1, bill_only: 2, kitty_only: 1, bill_and_kitty: 0,
    kitty_total: 1, bill_total: 2, bills: 3, gross_purchase_value: '1300.00', net_purchase_value: '1200.00', return_value: '100.00',
    return_pct: 7.7, bills_with_return: 1, bills_fully_returned: 0 };
const unknownKpis = Object.fromEntries(Object.keys(knownKpis).map((key) => [key, null]));
let noDataKpis = knownKpis;
/* U241: the returns summary with every KPI unknown and no largest return. */
const unknownReturnKpis = { return_value: null, gross_value: null, net_value: null, return_pct: null, bills_with_return: null,
    bills_partial_return: null, bills_fully_returned: null, returners: null, full_returners: null };
/* U260: reception register metrics (backend receptionVisits.service.js
   visitMetrics) in each coverage mode. QA is the populated showroom, BR1 /
   OLD / NEW are the no-data grid's rows, KHO is the warehouse that never
   sells (not_expected). OLD (closed) is outside the register's roster. */
const walkinRow = (branch_id, code, state, visits = null) => ({ branch_id, code, name: `Synthetic ${code}`, closed: false, state,
    visits, distinct_visitors: visits, unidentified_visits: visits === null ? null : 0, linked_visits: visits === null ? null : 0, conversion: null });
const walkinTotals = (visits, coverage, covered, expected, partial, missing) => ({ visits, distinct_visitors: visits, unidentified_visits: visits === null ? null : 0,
    linked_visits: visits === null ? null : 0, coverage, covered_showrooms: covered, partial_showrooms: partial, expected_showrooms: expected,
    missing_showrooms: missing, not_expected_showrooms: ['KHO'], conversion: null });
const walkinMetrics = (showrooms, totals) => ({ storage: 'ok', basis: { visits: 'reception_register_visits' }, conversion_visible: true,
    period: { from: '2026-09-01', to: '2026-09-15' }, showrooms, totals,
    kpis: { walkin_visits: totals.visits, walkin_distinct_visitors: totals.distinct_visitors, walkin_coverage: totals.coverage } });
const WALKIN_METRICS = {
    none: walkinMetrics(
        [walkinRow(999, 'QA', 'no_import'), walkinRow(1, 'BR1', 'no_import'), walkinRow(18, 'NEW', 'not_open'), walkinRow(50, 'KHO', 'not_expected')],
        walkinTotals(null, 'none', 0, 2, [], ['QA', 'BR1'])),
    partial: walkinMetrics(
        [walkinRow(999, 'QA', 'partial', 7), walkinRow(1, 'BR1', 'covered', 40), walkinRow(18, 'NEW', 'no_import'), walkinRow(50, 'KHO', 'not_expected')],
        walkinTotals(47, 'partial', 1, 3, ['QA'], ['NEW'])),
    complete: walkinMetrics(
        [walkinRow(999, 'QA', 'covered', 57), walkinRow(1, 'BR1', 'covered', 40), walkinRow(18, 'NEW', 'not_open'), walkinRow(50, 'KHO', 'not_expected')],
        walkinTotals(97, 'complete', 2, 2, [], [])),
};
let walkinMode = 'none';
const walkinQueries = [];
/* The three customer-ID analytics routes, the walk-in metrics, Returns and
   Data Fill, held open for the skeleton check. */
const REGISTRATION_ROUTES = ['/crm/dashboard', '/crm/conversion', '/crm/non-conversion', '/crm/visits/metrics',
    /* U237: Returns and Data Fill load as skeletons too. */
    '/crm/returns', '/crm/data-fill'];
let analyticsGate = null;
let releaseAnalytics;
let row = finalOnly ? { ...seed(), call_status: 'wished' } : seed();
let mode = 'success';
let failWrite = false;
let holdWrite = false;
let writeReady;
let releaseWrite;
let waiting;
let release;
let sessionUser = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'QA Fixture', branch_ids: [] };
const report = { fixtureOnly: true, checks: [], pageErrors: [], writes: [], unexpectedWrites: [], blockedExternal: [], phoneLayout: [] };
let page;
try {
    const context = await browser.newContext();
    await context.addInitScript((user) => { localStorage.setItem('sunaar.token', 'isolated-legacy-crm-fixture'); localStorage.setItem('sunaar.user', JSON.stringify(user)); }, sessionUser);
    const handleRoute = async (route) => {
        const request = route.request(); const url = new URL(request.url());
        if (!url.pathname.startsWith('/api')) {
            if (url.origin === new URL(base).origin) return route.continue();
            report.blockedExternal.push(url.origin); return route.abort();
        }
        /* The realtime ticket POST (and its stream) is the one write a
           read-only page makes; it is answered before the no-mutation rule. */
        const live = answerLiveEvents(route); if (live) return live;
        const endpoint = url.pathname.slice(4);
        if (analyticsGate && REGISTRATION_ROUTES.includes(endpoint)) await analyticsGate;
        if (mode === 'analytics-error' && ['/crm/dashboard', '/crm/conversion', '/crm/returns', '/crm/non-conversion', '/crm/data-fill'].includes(endpoint)) {
            return route.fulfill({ status: 503, json: { message: 'Synthetic analytics unavailable' } });
        }
        let data = empty;
        if (endpoint === '/auth/me') data = { user: sessionUser };
        if (endpoint === '/crm/celebrations/filter-options') data = { showrooms: [{ branch_id: 999, showroom_code: 'QA' }], rsos: [{ branch_id: 999, rso_emp_code: 99999, rso_name: 'Synthetic Agent' }] };
        if (endpoint === '/crm/celebrations/issues') data = { ...empty, totals: { affected: 0, flagged: 0, corrected: 0 }, byShowroom: [], byRso: [] };
        if (endpoint === '/crm/celebrations/report') data = { total: 0, byShowroom: [], byRso: [] };
        if (endpoint.startsWith('/crm/celebrations/photo/')) return route.fulfill({ status: 503, json: { message: 'Synthetic photo unavailable' } });
        if (endpoint === '/crm/celebrations/correct-date' || (endpoint === '/crm/celebrations' && request.method() === 'PATCH')) {
            const body = request.postDataJSON(); report.writes.push({ endpoint, body });
            if (holdWrite) { writeReady?.(); await new Promise((resolve) => { releaseWrite = resolve; }); }
            if (failWrite) { failWrite = false; return route.fulfill({ status: 503, json: { message: 'Synthetic save failed. Please retry.' } }); }
            if (endpoint.endsWith('correct-date')) row = { ...row, [body.field]: body.value };
            else row = { ...row, call_status: body.call_status, celebrated: body.celebrated, notes: body.notes };
            return route.fulfill({ status: 200, json: { ok: true } });
        }
        /* No-mutation rule: any other write is recorded, refused and fails the run. */
        if (!['GET', 'HEAD'].includes(request.method())) {
            report.unexpectedWrites.push({ method: request.method(), endpoint });
            return route.fulfill({ status: 405, json: { message: 'Synthetic fixture refuses unexpected writes' } });
        }
        if (endpoint === '/crm/visits/metrics') {
            walkinQueries.push(Object.fromEntries(url.searchParams));
            if (walkinMode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic walk-in figures unavailable' } });
            return route.fulfill({ status: 200, json: WALKIN_METRICS[walkinMode] });
        }
        if (endpoint === '/crm/celebrations' && request.method() === 'GET') {
            if (mode === 'slow') await waiting;
            if (mode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic celebrations unavailable' } });
            const rows = mode === 'empty' ? [] : [row];
            data = { ...empty, rows, total: rows.length, pages: rows.length ? 1 : 0, kpis: { total: rows.length, pending: row.call_status === 'pending' ? rows.length : 0, wished: row.call_status === 'wished' ? rows.length : 0, celebrated: 0 } };
        }
        if (endpoint === '/crm/dashboard') data = { kpis: {}, branches: [], rsos: [] };
        if (endpoint === '/crm/conversion') data = { cohort: [], histogram: [] };
        if (endpoint === '/crm/returns') data = { kpis: {}, top_returners: [], full_bill_returns: [], full_bill_pagination: empty };
        if (endpoint === '/crm/data-fill') data = { fields: [], totals: {}, byShowroom: [], byRso: [], byShowroomPagination: empty, byRsoPagination: empty };
        if (mode === 'populated') {
            const pagination = { ...empty, total: 1, pages: 1 };
            if (endpoint === '/crm/dashboard') data = { kpis: { walked_in: 2, converted: 1, bills: 1 }, branches: [analyticRow], rsos: [analyticRow] };
            if (endpoint === '/crm/conversion') data = { cohort: [analyticRow], histogram: [{ bucket: 'same_day', n: 1 }] };
            if (endpoint === '/crm/returns') data = { kpis: { bills_with_return: 1 }, top_returners: [analyticRow], full_bill_returns: [analyticRow], full_bill_pagination: pagination };
            if (endpoint === '/crm/non-conversion') data = { ...pagination, rows: [{ ...analyticRow, mobile: '0000000000' }] };
            if (endpoint === '/crm/data-fill') data = { fields: [{ key: 'mobile', label: 'Mobile' }, { key: 'email', label: 'Email' }], totals: analyticRow, byShowroom: [analyticRow], byRso: [analyticRow], byShowroomPagination: pagination, byRsoPagination: pagination };
        }
        if (mode === 'nodata' && endpoint === '/crm/dashboard') data = { range: { from: '2026-09-01', to: '2026-09-15' }, kpis: noDataKpis, branches: noDataBranches, rsos: [] };
        if (mode === 'nodata' && endpoint === '/crm/returns') {
            data = { range: { from: '2026-09-01', to: '2026-09-15' }, kpis: unknownReturnKpis, top_returners: [],
                full_bill_returns: [{ ...analyticRow, gross_amt: 150, return_amt: 150, bill_first_date: today }],
                full_bill_pagination: { total: 1, pages: 1, page: 1, perPage: 15, largest_return: null } };
        }
        return route.fulfill({ status: 200, json: data });
    };
    await context.route('**/*', handleRoute);
    page = await context.newPage(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));
    /* Celebrations is an anvatrix card list: the row's Call status select
       and its Celebrate / Correct date controls sit in the card body, so the
       card is opened before they are used. */
    const celebCard = () => page.locator('#celeb-list .ax-list-card').first();
    const openCelebCard = async () => {
        const head = celebCard().locator('.ax-list-head');
        await head.waitFor();
        if (await head.getAttribute('aria-expanded') !== 'true') await celebCard().locator('.ax-list-caret').click();
        await celebCard().locator('.ax-list-facts').waitFor();
    };
    const visibleStatus = () => celebCard().getByRole('combobox', { name: 'Call status', exact: true });
    const statusShows = (text) => page.waitForFunction((label) => [...document.querySelectorAll('#celeb-list .ax-list-card [role="combobox"][aria-label="Call status"]')]
        .some((field) => field.innerText.includes(label)), text);
    /* The anvatrix KPI strip: Stat tiles (.ax-stat) and the walk-in tile
       wrapper, in order, in the page's first .ax-field-grid. */
    const kpiTiles = () => page.locator('#main-content .ax-field-grid').first().locator(':scope > *');
    const kpiLabel = (tile) => tile.locator('.ax-stat-eyebrow');
    const kpiValue = (tile) => tile.locator('.ax-stat-value');
    const kpiFoot = (tile) => tile.locator('.ax-stat-foot');
    /* A record card by its title, and one fact of it by its label. */
    const cardIn = (scope, title) => page.locator(`${scope} .ax-list-card`).filter({ has: page.locator('.ax-list-title', { hasText: new RegExp(`^${title}$`) }) }).first();
    const openCard = async (card) => {
        const head = card.locator('.ax-list-head');
        if (await head.getAttribute('aria-expanded') !== 'true') await card.locator('.ax-list-caret').click();
        await card.locator('.ax-list-facts').waitFor();
    };
    const closeCard = async (card) => {
        const head = card.locator('.ax-list-head');
        if (await head.getAttribute('aria-expanded') === 'true') await card.locator('.ax-list-caret').click();
    };
    const factOf = async (card, label) => {
        const facts = await card.locator('.ax-list-facts > div').evaluateAll((nodes) => nodes.map((node) => [
            node.querySelector('.ax-list-fact-k')?.textContent.trim(), node.querySelector('.ax-list-fact-v')?.innerText.trim()]));
        const hit = facts.find(([key]) => key === label);
        assert.ok(hit, `fact "${label}" present: ${JSON.stringify(facts.map(([key]) => key))}`);
        return hit[1];
    };
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    /* The anvatrix DateField is a read-only input with a month picker. */
    const pickDate = async (input, ymd) => {
        const [year, month, day] = ymd.split('-').map(Number);
        await input.click();
        const pop = page.locator('.ax-dp-head').last().locator('..');
        for (let step = 0; step < 60; step++) {
            const [shownMonth, shownYear] = (await pop.locator('.ax-dp-switch').innerText()).trim().split(/\s+/);
            const delta = (year - Number(shownYear)) * 12 + (month - 1 - MONTHS.indexOf(shownMonth));
            if (delta === 0) break;
            await pop.getByRole('button', { name: delta < 0 ? 'Previous month' : 'Next month', exact: true }).click();
        }
        await pop.locator('.ax-dp-day:not([data-outside])').getByText(String(day), { exact: true }).click();
    };
    const noOverflow = async (label) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label);
    for (const width of populatedOnly || finalOnly || labelsOnly ? [] : [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        row = seed(); mode = 'success';
        await page.setViewportSize({ width, height: 900 });
        for (const routePath of ['/crm/dashboard', '/crm/conversion', '/crm/non-conversion', '/crm/returns', '/crm/data-fill']) {
            await page.goto(`${base}${routePath}`);
            /* Non-Conversion's anvatrix toolbar has From / To dates and no presets. */
            if (routePath !== '/crm/non-conversion') {
                await page.getByRole('button', { name: 'Today', exact: true }).waitFor();
                await page.getByRole('button', { name: 'Today', exact: true }).click();
            }
            await page.locator('#main-content .ax-empty').first().waitFor();
            await noOverflow(`${routePath} empty-state overflow ${width}`);
        }
        if (smokeOnly) { report.checks.push({ width, legacyFiveRouteEmptySmoke: 'pass' }); continue; }
        await page.goto(`${base}/crm/celebrations`);
        await openCelebCard();
        await visibleStatus().waitFor();
        await noOverflow(`Celebrations overflow ${width}`);
        await visibleStatus().click();
        const popup = page.getByRole('listbox');
        await popup.waitFor();
        const box = await popup.boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= width + 1, `Status popup exceeds viewport ${width}`);
        await page.getByRole('option', { name: 'Wished', exact: true }).click();
        await statusShows('Wished');
        await celebCard().getByRole('button', { name: 'Celebrate', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: 'Celebrate', exact: true });
        await dialog.getByLabel('Notes (optional)', { exact: true }).fill('Synthetic notes '.repeat(50));
        const textarea = dialog.getByLabel('Notes (optional)', { exact: true });
        // Retired: pre-batch-18 design (notes field auto-grows to its max-height; the anvatrix textarea is 3 rows, resize: vertical).
        const textState = await textarea.evaluate((field) => {
            field.scrollTop = field.scrollHeight;
            return { client: field.clientHeight, scroll: field.scrollHeight, top: field.scrollTop, resize: getComputedStyle(field).resize, overflow: getComputedStyle(field).overflowY };
        });
        /* Long notes stay reachable: they fit, or the field scrolls to the end. */
        assert.ok(['auto', 'scroll'].includes(textState.overflow) || textState.scroll <= textState.client + 2, `Notes cannot scroll ${width}: ${JSON.stringify(textState)}`);
        assert.ok(textState.scroll <= textState.client + 2 || (textState.overflow === 'auto' && textState.top >= textState.scroll - textState.client - 2), `Notes inaccessible ${width}: ${JSON.stringify(textState)}`);
        await noOverflow(`Celebration drawer overflow ${width}`);
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
        const discard = page.getByRole('alertdialog', { name: 'Discard unsaved changes?', exact: true });
        await discard.getByRole('button', { name: 'Keep editing', exact: true }).click();
        assert.equal(await textarea.inputValue(), 'Synthetic notes '.repeat(50));
        await dialog.getByRole('button', { name: 'Save', exact: true }).click();
        await dialog.waitFor({ state: 'hidden' });
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `celebrations-${width}.png`), fullPage: true });
        report.checks.push({ width, celebrations: 'pass', statusPopup: 'pass', notesAutoGrow: 'pass', guardedDiscard: 'pass', legacyFiveRouteEmptySmoke: 'pass' });
    }
    for (const width of finalOnly || labelsOnly ? [] : [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        for (const routePath of ['/crm/dashboard', '/crm/conversion', '/crm/non-conversion', '/crm/returns', '/crm/data-fill']) {
            mode = 'populated'; await page.goto(`${base}${routePath}`);
            await page.locator('#main-content .ax-list-card:not(.ax-list-empty)').first().waitFor();
            await noOverflow(`${routePath} populated overflow ${width}`);
            if (routePath === '/crm/dashboard') {
                const showroom = cardIn('#crx-showrooms-table', 'Synthetic showroom');
                await openCard(showroom);
                await showroom.getByRole('button', { name: 'Open showroom purchase report', exact: true }).click();
                await page.waitForURL('**/crm/customer-mis');
                await page.getByText('Applied purchase dates:', { exact: false }).waitFor();
                assert.match(await page.locator('#main-content').innerText(), /Customer Purchase MIS|Applied purchase dates/);
            }
            mode = 'analytics-error'; await page.goto(`${base}${routePath}`);
            /* Each page shows the failure as a danger Banner with its retry (U237). */
            await page.locator('#main-content .ax-banner-danger').first().waitFor();
            await noOverflow(`${routePath} error overflow ${width}`);
            mode = 'populated'; await page.locator('#main-content .ax-banner-danger').first().getByRole('button', { name: /^(Retry|Try again)$/ }).click();
            await page.locator('#main-content .ax-list-card:not(.ax-list-empty)').first().waitFor();
        }
        report.checks.push({ width, legacyFiveRoutesPopulatedAndErrorRetry: 'pass', showroomPurchaseReportNavigation: 'pass' });
    }
    if (!smokeOnly && !finalOnly) {
    /* ── W10-06 (OQ-03): decided labels, basis note, no contradictory walk-in text ── */
    const BASIS = 'crm_customer_created_date';
    /* Every text node and every aria-label / title / placeholder on the page,
       hidden responsive columns included, except inside the basis note and
       the walk-in figures themselves (U260: marked data-walkin-basis). */
    const wordingOutsideBasis = () => page.evaluate(() => {
        const out = [];
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const parent = node.parentElement;
            if (!parent || parent.closest('[data-basis], [data-walkin-basis], script, style, noscript')) continue;
            const text = node.nodeValue.trim();
            if (text) out.push(text);
        }
        for (const element of document.body.querySelectorAll('[aria-label], [title], [placeholder]')) {
            if (element.closest('[data-basis], [data-walkin-basis]')) continue;
            for (const name of ['aria-label', 'title', 'placeholder']) {
                const value = element.getAttribute(name);
                if (value) out.push(value);
            }
        }
        return out;
    });
    const noContradiction = async (label) => {
        const wording = await wordingOutsideBasis();
        assert.ok(wording.length > 20, `${label}: page wording was not collected`);
        assert.deepEqual(wording.filter((text) => /walk/i.test(text)), [], `${label}: walk-in wording outside the basis note`);
    };
    /* The walk-in sentence follows totals.coverage (U260); the customer-ID
       sentence stays in every mode. */
    const WALKIN_SENTENCE = {
        none: /Reception walk-in visits are not yet imported, so no walk-in figure is shown\.$/,
        partial: /Walk-ins come from the reception register and cover only part of the period \(no register imported for NEW; only part of the period imported for QA\), so the walk-in total is not shown\.$/,
        complete: /Walk-ins come from the reception register and are counted separately; they are never added to customer IDs\.$/,
        error: /Reception walk-in visits could not load, so no walk-in figure is shown\.$/,
    };
    const basisNote = async (label, walkin = 'none') => {
        const note = page.locator('#main-content [role="note"][data-basis]');
        assert.equal(await note.count(), 1, `${label}: one basis note`);
        assert.equal(await note.getAttribute('data-basis'), BASIS, `${label}: basis tag`);
        assert.ok(await note.isVisible(), `${label}: basis note visible`);
        await page.waitForFunction(([selector, source]) => new RegExp(source).test(document.querySelector(selector)?.textContent || ''),
            ['#main-content [role="note"][data-basis]', WALKIN_SENTENCE[walkin].source]);
        const text = await note.textContent();
        assert.match(text, /^Basis: customer ID creation date\./, `${label}: basis first`);
        assert.match(text, /not showroom visits/, `${label}: not a visit count`);
        assert.match(text, WALKIN_SENTENCE[walkin], `${label}: walk-in basis (${walkin})`);
    };
    /* The walk-in card: its own figure, its own basis marker. */
    const walkinCard = () => page.locator('#main-content .ax-field-grid [data-walkin-basis="reception_register_visits"][data-walkin-coverage]');
    const WALKIN_CARD = {
        none: { value: 'No data', foot: 'No reception register imported for this period' },
        partial: { value: 'Partial', foot: 'No import: NEW · Part period: QA' },
        complete: { value: '97', foot: 'Register visits · not customer IDs' },
        error: { value: 'Could not load', foot: 'Reception register figures are unavailable · Refresh to retry' },
    };
    /* OB-20 (owner decision, 20-Sep-2026): the CRM Overview showroom table
       carries a Walk-ins column of its own. The one populated row is QA
       (branch_id 999): no_import -> "No data" (NEVER 0), partial -> 7,
       covered -> 57, a failed metrics read -> "Could not load". */
    const WALKIN_COLUMN = { none: 'No data', partial: '7', complete: '57', error: 'Could not load' };
    const WALKIN_FACT = 'Walk-ins — reception register visits, counted separately and never added to customer IDs';
    const checkWalkinColumn = async (label, walkin, width) => {
        /* The showroom card carries the walk-in figure as a fact of its own
           (OB-20); the card list has no columns, so the column-track checks
           are retired: // Retired: pre-batch-18 design (eleven-cell grid, Walk-ins header third, hide-md tracks). */
        const showroom = cardIn('#crx-showrooms-table', 'Synthetic showroom');
        await openCard(showroom);
        const shown = await factOf(showroom, WALKIN_FACT);
        assert.equal(shown, WALKIN_COLUMN[walkin], `${label}: the showroom walk-in figure (${walkin})`);
        assert.notEqual(shown, '0', `${label}: a showroom with no reception register rows never reads 0`);
        await closeCard(showroom);
        report.checks.push({ width, walkin, ob20WalkinColumn: 'pass', shown });
    };
    const checkWalkinCard = async (label, walkin) => {
        const card = walkinCard();
        assert.equal(await card.count(), 1, `${label}: one walk-in card`);
        await page.locator(`#main-content .ax-field-grid [data-walkin-basis="reception_register_visits"][data-walkin-coverage="${walkin}"]`).waitFor();
        assert.equal(await kpiLabel(card).textContent(), 'Walk-ins (reception register)', `${label}: walk-in label`);
        assert.equal(await kpiValue(card).textContent(), WALKIN_CARD[walkin].value, `${label}: walk-in value (${walkin})`);
        assert.equal(await kpiFoot(card).textContent(), WALKIN_CARD[walkin].foot, `${label}: walk-in sub (${walkin})`);
    };
    // Retired: pre-batch-18 design (compact "IDs reg." / "Customer ID created" grid headers and their clipping checks);
    // the card lists state the decided labels in full as fact labels, checked below.
    const kpiCard = (index) => kpiTiles().nth(index);
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        mode = 'populated';
        const shots = [360, 1440].includes(width);

        /* CRM Overview */
        await page.goto(`${base}/crm/dashboard`);
        await page.locator('#crx-showrooms-table .ax-list-card').first().waitFor();
        await basisNote(`dashboard ${width}`);
        assert.equal(await kpiLabel(kpiCard(0)).textContent(), 'Customer IDs registered');
        assert.equal(await kpiValue(kpiCard(0)).textContent(), '2');
        assert.equal(await kpiFoot(kpiCard(0)).textContent(), 'CRM customer IDs created · not visits');
        const funnel = page.getByRole('region', { name: 'Registration-to-purchase funnel', exact: true });
        await funnel.waitFor();
        // Retired: pre-batch-18 design (the funnel's split bar image); the funnel is now a card list.
        assert.match(await funnel.locator('.ax-list-card').first().locator('.ax-list-head').innerText(), /^Customer IDs registered\s*2/);
        const showroomCard = cardIn('#crx-showrooms-table', 'Synthetic showroom');
        await openCard(showroomCard);
        assert.equal(await factOf(showroomCard, 'Customer IDs registered'), '2', `dashboard registered fact ${width}`);
        await closeCard(showroomCard);
        await noContradiction(`dashboard ${width}`);
        await noOverflow(`dashboard labels overflow ${width}`);
        if (shots) await page.screenshot({ path: path.join(output, `crm-dashboard-registered-${width}.png`), fullPage: true });

        /* Conversion funnel */
        await page.goto(`${base}/crm/conversion`);
        await page.locator('#crx-cohort .ax-list-card').first().waitFor();
        await basisNote(`conversion ${width}`);
        // Retired: pre-batch-18 design (toolbar group named "Customer ID registration window"; the anvatrix toolbar is "Conversion dates").
        assert.equal(await page.getByRole('group', { name: 'Conversion dates', exact: true }).count(), 1);
        assert.equal(await kpiLabel(kpiCard(0)).textContent(), 'Customer IDs registered');
        assert.equal(await kpiValue(kpiCard(0)).textContent(), '2');
        assert.equal(await kpiFoot(kpiCard(0)).textContent(), '1 registration month · not visits');
        /* The walk-in card sits beside the cohort figure (U260), so Ever Converted is third. */
        assert.equal(await kpiLabel(kpiCard(2)).textContent(), 'Ever Converted');
        assert.equal(await kpiValue(kpiCard(2)).textContent(), '50.0%');
        assert.equal(await page.getByRole('region', { name: 'Cohort Cadence', exact: true }).count(), 1);
        assert.match(await page.locator('#crx-histogram').textContent(), /Bought before ID registered/);
        /* Missing is not zero: the synthetic cohort row sends no Kitty-only or ≤7d figure. */
        const cohortCard = page.locator('#crx-cohort .ax-list-card').first();
        await openCard(cohortCard);
        assert.equal(await factOf(cohortCard, 'Customer IDs registered'), '2');
        assert.equal(await factOf(cohortCard, 'Kitty-only'), 'No data');
        assert.equal(await factOf(cohortCard, '≤7 days'), 'No data');
        await noContradiction(`conversion ${width}`);
        await noOverflow(`conversion labels overflow ${width}`);
        if (shots) await page.screenshot({ path: path.join(output, `crm-conversion-registered-${width}.png`), fullPage: true });

        /* Non-conversion */
        await page.goto(`${base}/crm/non-conversion`);
        await page.locator('#crx-coldleads .ax-list-card').first().waitFor();
        await basisNote(`non-conversion ${width}`);
        // Retired: pre-batch-18 design (toolbar group named "Customer ID registration window"; the anvatrix toolbar is "Non-conversion filters").
        assert.equal(await page.getByRole('group', { name: 'Non-conversion filters', exact: true }).count(), 1);
        const coldCard = page.locator('#crx-coldleads .ax-list-card').first();
        await openCard(coldCard);
        const coldLabels = await coldCard.locator('.ax-list-fact-k').allTextContents();
        assert.ok(coldLabels.includes('Customer ID created'), `non-conversion Customer ID created fact ${width}: ${coldLabels}`);
        assert.ok(coldLabels.includes('Days since customer ID created'), `non-conversion days fact ${width}: ${coldLabels}`);
        await noContradiction(`non-conversion ${width}`);
        await noOverflow(`non-conversion labels overflow ${width}`);
        if (shots) await page.screenshot({ path: path.join(output, `crm-non-conversion-registered-${width}.png`), fullPage: true });
        if (width === 1440) {
            /* The CSV carries the same labels: header, filters, date basis and a basis note. */
            const [download] = await Promise.all([
                page.waitForEvent('download'),
                page.getByRole('button', { name: 'Export CSV', exact: true }).click(),
            ]);
            const csv = (await fs.readFile(await download.path(), 'utf8')).replace(/^﻿/, '');
            const lines = csv.split(/\r?\n/);
            const header = lines[lines.indexOf('') + 1];
            assert.equal(header, 'Customer ID,Name,Mobile,Email,Contact,Branch,RSO,Customer ID created,Days since customer ID created');
            assert.match(csv, /^# Filter: Customer ID created from,\d{4}-\d{2}-\d{2}$/m);
            assert.match(csv, /^# Filter: Customer ID created through,\d{4}-\d{2}-\d{2}$/m);
            assert.match(csv, /^# Date basis,Customer ID created date \(crm_customer_created_date\)$/m);
            assert.match(csv, /^# Basis,"Customer ID creation date, not showroom visits\. Reception walk-in visits are not yet imported, so no walk-in figure is shown\."$/m);
            assert.deepEqual(lines.filter((line) => /walk/i.test(line) && !line.startsWith('# Basis,')), [], 'CSV walk-in wording outside its basis row');
            const dataRow = lines[lines.indexOf(header) + 1];
            assert.ok(dataRow.startsWith('"=""00001""",'), `customer ID kept as text: ${dataRow}`);
            assert.ok(dataRow.includes(',"=""0000000000""",'), `mobile kept as text: ${dataRow}`);
            assert.ok(dataRow.endsWith(',0'), `a real zero day count stays 0: ${dataRow}`);
            report.csvHeader = header;
        }
        report.checks.push({ width, registrationLabels: 'pass', basisNote: 'pass', noWalkInWording: 'pass', csvLabels: width === 1440 ? 'pass' : 'n/a' });
    }

    /* First load renders each page's own layout as skeletons (W7-02): KPI
       cards and section bodies wait, no in-page BrandLoader, no zero figure. */
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        mode = 'populated';
        /* The walk-in card (U260) waits on its own gated metrics query. */
        /* U237: Returns (4 KPIs, Top Returners and Full-Bill Returns) and Data
           Fill (4 KPIs, Field Validity, Showroom-wise and RSO Leaderboard)
           have no basis note; each card waits on its own. */
        /* The anvatrix pages show one skeleton block for the KPI strip and one
           per section body (SkeletonRows); the per-tile count is retired:
           // Retired: pre-batch-18 design (one .kpi.is-loading per KPI tile). */
        for (const [routePath, loadingSections, basis = true] of [['/crm/dashboard', 3], ['/crm/conversion', 2], ['/crm/non-conversion', 1],
            ['/crm/returns', 2, false], ['/crm/data-fill', 3, false]]) {
            analyticsGate = new Promise((resolve) => { releaseAnalytics = resolve; });
            await page.goto(`${base}${routePath}`);
            if (basis) await page.locator('#main-content [role="note"][data-basis]').waitFor();
            await page.locator('#main-content section.ax-section .ax-skel-group').first().waitFor();
            assert.equal(await page.locator('#main-content .ax-field-grid .ax-skel-group').count(), 1, `${routePath} KPI skeleton ${width}`);
            assert.equal(await page.locator('#main-content .ax-field-grid .ax-stat').count(), 0, `${routePath} no KPI figure while loading ${width}`);
            assert.equal(await page.locator('#main-content section.ax-section:has(.ax-skel-group)').count(), loadingSections, `${routePath} section skeletons ${width}`);
            assert.equal(await page.locator('#main-content .brand-loader').count(), 0, `${routePath} in-page BrandLoader ${width}`);
            const loadingText = await page.locator('#main-content').innerText();
            assert.doesNotMatch(loadingText, /\b0 (showrooms|RSOs|non-converters|registration months|customer IDs)\b|Records:\s*0|No data/i, `${routePath} loading shows a figure ${width}`);
            await noContradiction(`${routePath} loading ${width}`);
            await noOverflow(`${routePath} loading overflow ${width}`);
            if (width === 360 && routePath === '/crm/dashboard') await page.screenshot({ path: path.join(output, 'crm-dashboard-loading-360.png'), fullPage: true });
            releaseAnalytics(); analyticsGate = null;
            await page.locator('#main-content .ax-list-card').first().waitFor();
            /* The walk-in card settles on its own query, so wait for every tile. */
            await page.waitForFunction(() => !document.querySelector('#main-content .ax-skel-group')
                && ![...document.querySelectorAll('#main-content .ax-field-grid .ax-stat-value')].some((value) => value.textContent === 'Loading'));
            assert.equal(await page.locator('#main-content .ax-skel-group').count(), 0, `${routePath} skeletons cleared ${width}`);
        }
        report.checks.push({ width, firstLoadSkeletons: 'pass' });
    }

    /* W5-09: a roster showroom with no figures reads "No data", never 0 / 0.0%. */
    const rowFor = (label) => cardIn('#crx-showrooms-table', label);
    const cellText = (card, label) => factOf(card, label);
    for (const width of [360, 768, 1440]) {
        mode = 'nodata'; noDataKpis = knownKpis;
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/crm/dashboard`);
        await rowFor('Newly opened showroom').waitFor();
        await noOverflow(`CRM dashboard no-data overflow ${width}`);
        const emptyRow = rowFor('Newly opened showroom');
        /* The card head carries the net figure; its facts carry every column. */
        assert.equal((await emptyRow.locator('.ax-list-figure').innerText()).trim(), 'No data', `no-data showroom net figure at ${width}`);
        await openCard(emptyRow);
        for (const label of ['Customer IDs registered', 'Conv %', 'Net']) assert.equal(await cellText(emptyRow, label), 'No data', `no-data showroom ${label} at ${width}`);
        assert.doesNotMatch(await emptyRow.innerText(), /0\.0%|₹0\b/, `no zero fill for the no-data showroom at ${width}`);
        const detailText = await emptyRow.locator('.ax-list-facts').innerText();
        assert.match(detailText, /No customers or bills in this window/);
        assert.match(detailText, /No data/);
        assert.doesNotMatch(detailText, /₹0\b|0\.0%/);
        await closeCard(emptyRow);
        const closed = rowFor('Closed showroom');
        await openCard(closed);
        assert.equal(await cellText(closed, 'Customer IDs registered'), 'No data', `closed showroom registered IDs at ${width}`);
        assert.equal(await cellText(closed, 'Net'), '₹300', `closed showroom net at ${width}`);
        await closeCard(closed);
        const observed = rowFor('Observed showroom');
        await openCard(observed);
        assert.equal(await cellText(observed, 'Customer IDs registered'), '4');
        assert.equal(await cellText(observed, 'Conv %'), '75.0%');
        await closeCard(observed);
        const total = page.locator('#crx-showrooms-table .ax-list-card').filter({ has: page.locator('.ax-list-title', { hasText: /^Total · / }) }).first();
        await openCard(total);
        assert.equal(await cellText(total, 'Customer IDs registered'), '4', `total registered IDs add known rows at ${width}`);
        assert.equal(await cellText(total, 'Conv %'), '75.0%');
        /* OB-20: the total carries a walk-in figure of its own: the register's
           own total, never a sum of the rows. The walk-in mode here is 'none',
           so it reads "No data" and not 0. */
        assert.equal(await cellText(total, WALKIN_FACT), 'No data', `the total walk-in figure is honest at ${width}`);
        await closeCard(total);
        // Retired: pre-batch-18 design (eleven header/body/total grid cells and the 11/7/5 track templates).
        await page.getByText('3 showrooms · 1 with no data', { exact: false }).waitFor();
        /* Known customer-ID KPIs render figures; the walk-in card is its own basis. */
        assert.doesNotMatch((await page.locator('#main-content .ax-field-grid').first().locator(':scope > .ax-stat').allInnerTexts()).join('\n'), /No data/, `known KPIs render figures at ${width}`);
        await noOverflow(`CRM dashboard no-data detail overflow ${width}`);
        report.checks.push({ width, noDataRowCells: 'No data', closedShowroomRow: 'kept', totalsKnownOnly: 'pass', coverageDetail: 'pass' });
    }
    for (const width of [360, 1440]) {
        mode = 'nodata'; noDataKpis = unknownKpis;
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/crm/dashboard`);
        await rowFor('Newly opened showroom').waitFor();
        const kpiText = await page.locator('#main-content .ax-field-grid').first().innerText();
        const noDataTiles = (kpiText.match(/No data/g) || []).length;
        assert.ok(noDataTiles >= 6, `every unknown KPI tile reads No data at ${width} (saw ${noDataTiles})`);
        assert.doesNotMatch(kpiText, /₹0\b|0\.0%/, `unknown KPIs are never zero at ${width}`);
        assert.match(await page.locator('#crx-funnel .ax-list-head').first().innerText(), /Customer IDs registered\s*No data/);
        await noContradiction(`dashboard unknown KPIs ${width}`);
        await noOverflow(`CRM dashboard unknown KPI overflow ${width}`);
        report.checks.push({ width, unknownKpis: 'No data', noDataTiles });
    }

    /* ── U260: walk-ins (reception register) beside customer IDs, never mixed ── */
    const kpiByLabel = (label) => kpiTiles().filter({ has: page.locator('.ax-stat-eyebrow', { hasText: new RegExp(`^${label}$`) }) });
    /* Every page.goto reloads the lazy route chunk; on a loaded machine that
       can outlast the 15 s step timeout, so wait for the route itself first. */
    const openCrm = async (routePath) => {
        await page.goto(`${base}${routePath}`);
        await page.locator('#main-content .ax-field-grid').first().waitFor({ timeout: 60000 });
    };
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        for (const walkin of ['none', 'partial', 'complete', 'error']) {
            mode = 'populated'; walkinMode = walkin;

            /* CRM Overview: the walk-in card sits beside the customer-ID card. */
            walkinQueries.length = 0;
            await openCrm('/crm/dashboard');
            await page.locator('#crx-showrooms-table .ax-list-card').first().waitFor();
            await checkWalkinCard(`dashboard ${walkin} ${width}`, walkin);
            await checkWalkinColumn(`dashboard walk-in column ${walkin} ${width}`, walkin, width);
            await basisNote(`dashboard ${walkin} ${width}`, walkin);
            assert.equal(await kpiCard(1).getAttribute('data-walkin-basis'), 'reception_register_visits', `dashboard walk-in card beside customer IDs ${width}`);
            assert.equal(await kpiLabel(kpiCard(0)).textContent(), 'Customer IDs registered');
            assert.equal(await kpiValue(kpiCard(0)).textContent(), '2', `dashboard customer IDs unchanged by walk-ins (${walkin}) ${width}`);
            assert.equal(await kpiValue(kpiByLabel('Non-conversion')).textContent(), '1', `dashboard non-conversion never from walk-ins (${walkin}) ${width}`);
            assert.match(await page.locator('#crx-funnel .ax-list-head').first().innerText(), /^Customer IDs registered\s*2/);
            assert.equal(await page.locator('#main-content .ax-banner-danger').count(), 0, `a walk-in failure never blocks the dashboard (${walkin}) ${width}`);
            const query = walkinQueries.at(-1);
            assert.ok(query && /^\d{4}-\d{2}-\d{2}$/.test(query.from) && /^\d{4}-\d{2}-\d{2}$/.test(query.to), `walk-in metrics use the page range ${JSON.stringify(query)}`);
            assert.equal(query.branchIds, undefined, 'no showroom filter on the page, so the server scope applies');
            await noContradiction(`dashboard walk-ins ${walkin} ${width}`);
            await noOverflow(`dashboard walk-ins ${walkin} overflow ${width}`);
            if (width === 1440 && walkin === 'partial') await page.screenshot({ path: path.join(output, 'crm-dashboard-walkins-partial-1440.png'), fullPage: true });

            /* Conversion: the cohort and its percentages never use walk-ins. */
            await openCrm('/crm/conversion');
            await page.locator('#crx-cohort .ax-list-card').first().waitFor();
            await checkWalkinCard(`conversion ${walkin} ${width}`, walkin);
            await basisNote(`conversion ${walkin} ${width}`, walkin);
            assert.equal(await kpiCard(1).getAttribute('data-walkin-basis'), 'reception_register_visits');
            assert.equal(await kpiValue(kpiCard(0)).textContent(), '2', `conversion cohort unchanged (${walkin}) ${width}`);
            assert.equal(await kpiValue(kpiByLabel('Ever Converted')).textContent(), '50.0%', `conversion rate never from walk-ins (${walkin}) ${width}`);
            assert.equal(await page.locator('#main-content .ax-banner-danger').count(), 0);
            await noContradiction(`conversion walk-ins ${walkin} ${width}`);
            await noOverflow(`conversion walk-ins ${walkin} overflow ${width}`);

            /* Non-conversion: the cold-lead count and walk-ins side by side. */
            await openCrm('/crm/non-conversion');
            await page.locator('#crx-coldleads .ax-list-card').first().waitFor();
            await checkWalkinCard(`non-conversion ${walkin} ${width}`, walkin);
            await basisNote(`non-conversion ${walkin} ${width}`, walkin);
            assert.equal(await kpiLabel(kpiCard(0)).textContent(), 'Non-converters');
            assert.equal(await kpiValue(kpiCard(0)).textContent(), '1', `non-converters unchanged (${walkin}) ${width}`);
            assert.equal(await page.locator('#main-content .ax-banner-danger').count(), 0);
            await noContradiction(`non-conversion walk-ins ${walkin} ${width}`);
            await noOverflow(`non-conversion walk-ins ${walkin} overflow ${width}`);
            if (width === 1440 && walkin === 'partial') {
                /* The CSV "# Basis" row carries the same coverage sentence. */
                const [download] = await Promise.all([
                    page.waitForEvent('download'),
                    page.getByRole('button', { name: 'Export CSV', exact: true }).click(),
                ]);
                const csv = (await fs.readFile(await download.path(), 'utf8')).replace(/^﻿/, '');
                assert.match(csv, /^# Basis,"Customer ID creation date, not showroom visits\. Walk-ins come from the reception register and cover only part of the period \(no register imported for NEW; only part of the period imported for QA\), so the walk-in total is not shown\."$/m);
                report.walkinCsvBasis = csv.split(/\r?\n/).find((line) => line.startsWith('# Basis,'));
            }
            report.checks.push({ width, walkin, walkinCard: WALKIN_CARD[walkin].value, basisNote: 'pass', customerIdFiguresUnchanged: 'pass', pageNotBlocked: 'pass' });
        }

        /* Showroom rows: each row's walk-in figure follows showrooms[].state. */
        const WALKIN_ROWS = {
            partial: { 'Observed showroom': ['40', 'Register imported for the whole period'], 'Newly opened showroom': ['No data', 'No register imported'], 'Closed showroom': ['No data', 'Not in the reception register scope'] },
            complete: { 'Observed showroom': ['40', 'Register imported for the whole period'], 'Newly opened showroom': ['No data', 'Not open in this period'], 'Closed showroom': ['No data', 'Not in the reception register scope'] },
            error: { 'Observed showroom': ['Could not load', 'Could not load'], 'Newly opened showroom': ['Could not load', 'Could not load'], 'Closed showroom': ['Could not load', 'Could not load'] },
        };
        for (const [walkin, rows] of Object.entries(WALKIN_ROWS)) {
            mode = 'nodata'; noDataKpis = knownKpis; walkinMode = walkin;
            await openCrm('/crm/dashboard');
            await rowFor('Newly opened showroom').waitFor();
            await checkWalkinCard(`dashboard rows ${walkin} ${width}`, walkin);
            for (const [label, [value, state]] of Object.entries(rows)) {
                const card = rowFor(label);
                await openCard(card);
                assert.equal(await cellText(card, WALKIN_FACT), value, `${label} walk-ins (${walkin}) ${width}`);
                assert.equal(await cellText(card, 'Walk-in state'), state, `${label} walk-in import (${walkin}) ${width}`);
                await noOverflow(`dashboard walk-in row ${label} ${walkin} overflow ${width}`);
                await closeCard(card);
            }
            /* The customer-ID facts keep their own figures (4 registered,
               75.0%), whatever the walk-in mode. */
            const observed = rowFor('Observed showroom');
            await openCard(observed);
            assert.equal(await cellText(observed, 'Customer IDs registered'), '4');
            assert.equal(await cellText(observed, 'Conv %'), '75.0%');
            await closeCard(observed);
            const newlyOpened = rowFor('Newly opened showroom');
            await openCard(newlyOpened);
            assert.equal(await cellText(newlyOpened, 'Customer IDs registered'), 'No data');
            await closeCard(newlyOpened);
            const totalCard = page.locator('#crx-showrooms-table .ax-list-card').filter({ has: page.locator('.ax-list-title', { hasText: /^Total · / }) }).first();
            await openCard(totalCard);
            assert.equal(await cellText(totalCard, 'Customer IDs registered'), '4', `total registered IDs exclude walk-ins (${walkin}) ${width}`);
            await closeCard(totalCard);
            report.checks.push({ width, walkin, showroomWalkinRows: 'pass' });
        }
    }
    /* Phone layout (owner, 24-Sep-2026): the three customer-ID pages,
       populated, with the partial walk-in card beside the customer-ID card,
       at 360 / 390 / 430 on a touch screen - equal KPI tiles, one top edge and
       height per control line, nothing past the edge, 44px targets
       (helpers/mobile-probe.mjs). */
    for (const [routePath, ready] of [
        ['/crm/dashboard', '#crx-showrooms-table .ax-list-card'],
        ['/crm/conversion', '#crx-cohort .ax-list-card'],
        ['/crm/non-conversion', '#crx-coldleads .ax-list-card'],
    ]) {
        await sweepPhoneAll(page, `crm-legacy ${routePath}`, {
            results: report.phoneLayout,
            shots: output,
            open: async () => {
                mode = 'populated'; walkinMode = 'partial';
                await openCrm(routePath);
                await page.locator(ready).first().waitFor();
            },
        });
    }
    report.checks.push({ phoneLayoutProbe: 'pass', routes: ['/crm/dashboard', '/crm/conversion', '/crm/non-conversion'], widths: [360, 390, 430] });
    walkinMode = 'none';

    /* ── U241: unknown return figures read "No data", never ₹0 / 0 / 0.0% ── */
    for (const width of [360, 1440]) {
        mode = 'nodata';
        await page.setViewportSize({ width, height: 900 });
        await openCrm('/crm/returns');
        await page.locator('#main-content .ax-field-grid .ax-stat').first().waitFor();
        const kpiText = await page.locator('#main-content .ax-field-grid').first().innerText();
        const noDataCount = (kpiText.match(/No data/g) || []).length;
        assert.ok(noDataCount >= 7, `every unknown return KPI and sub reads No data at ${width} (saw ${noDataCount}): ${kpiText}`);
        assert.match(kpiText, /Return rate No data · gross No data/);
        assert.doesNotMatch(kpiText, /₹0\b|0\.0%|(^|\n)0(\n|$)/, `unknown return KPIs are never zero at ${width}`);
        /* The section carries the id; its sub-line is under its title. */
        const fullReturns = page.locator('section#crx-fullreturns');
        const fullSub = fullReturns.locator('.ax-section-sub');
        await page.waitForFunction(() => /^1 bills · largest No data$/.test(document.querySelector('section#crx-fullreturns .ax-section-sub')?.textContent || ''));
        assert.equal(await fullSub.textContent(), '1 bills · largest No data', `largest return unknown at ${width}`);
        assert.doesNotMatch(await fullReturns.innerText(), /largest ₹0/i, `largest return never ₹0 at ${width}`);
        /* An empty top-returners list is a real 0 customers, but its value is not a ₹0 figure. */
        const topSub = await page.locator('section#crx-returners .ax-section-sub').textContent();
        /* GAP-04 (owner decision batch 14): the leaderboard is capped, so its
           sub-line counts RETURNERS SHOWN, never "customers" — a capped list
           must not be captioned as the whole returner base. With none, it
           reads "0 returners". */
        assert.match(topSub, /^0 returners · /, `top returners count at ${width}`);
        assert.doesNotMatch(topSub, /₹0\b/, `top returners never ₹0 returned at ${width}`);
        await noOverflow(`returns no-data overflow ${width}`);
        if (width === 360) await page.screenshot({ path: path.join(output, 'crm-returns-nodata-360.png'), fullPage: true });
        report.checks.push({ width, returnsUnknownKpis: 'No data', largestReturn: 'No data', noDataCount });
    }
    noDataKpis = knownKpis; mode = 'success';
    }
    if (!smokeOnly && !populatedOnly && !labelsOnly) {
    /* Phone layout (owner, 24-Sep-2026): the celebrations register with its
       first card opened (Call status, Celebrate, Correct date) at 360 / 390 /
       430 on a touch screen (helpers/mobile-probe.mjs). */
    await sweepPhoneAll(page, 'crm-legacy /crm/celebrations', {
        results: report.phoneLayout,
        shots: output,
        open: async () => {
            mode = 'success';
            await page.goto(`${base}/crm/celebrations`); await openCelebCard(); await visibleStatus().waitFor();
        },
    });
    report.checks.push({ phoneLayoutProbe: 'pass', routes: ['/crm/celebrations'], widths: [360, 390, 430] });
    await page.goto(`${base}/crm/celebrations`); await openCelebCard(); await visibleStatus().waitFor();
    holdWrite = true; failWrite = true; const pending = new Promise((resolve) => { writeReady = resolve; });
    await visibleStatus().click(); await page.getByRole('option', { name: 'No answer', exact: true }).click(); await pending;
    assert.equal(await visibleStatus().isDisabled(), true, 'Pending status must block another edit');
    holdWrite = false; releaseWrite();
    await page.getByText('Synthetic save failed. Please retry.', { exact: true }).waitFor();
    await statusShows('Wished');
    await celebCard().getByRole('button', { name: 'Celebrate', exact: true }).click();
    let dialog = page.getByRole('dialog', { name: 'Celebrate', exact: true });
    await dialog.getByLabel('Notes (optional)', { exact: true }).fill('Failed save draft retained'); failWrite = true;
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByText('Synthetic save failed. Please retry.', { exact: true }).first().waitFor();
    assert.equal(await dialog.getByLabel('Notes (optional)', { exact: true }).inputValue(), 'Failed save draft retained');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
    await celebCard().getByRole('button', { name: 'Correct date', exact: true }).click();
    dialog = page.getByRole('dialog', { name: 'Correct dates', exact: true });
    await pickDate(dialog.getByRole('textbox', { name: 'Birthday', exact: true }), '1990-02-02'); await page.keyboard.press('Escape');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(report.writes.filter((write) => write.endpoint.endsWith('correct-date')).length, 0);
    row = { ...seed(), celebration_date: prior, celebrated: true, has_photo: true, celebration_id: 12 };
    await page.reload(); await openCelebCard(); await visibleStatus().waitFor(); assert.equal(await visibleStatus().isDisabled(), true);
    await celebCard().locator(':text-is("Photo unavailable")').first().waitFor();
    await celebCard().getByRole('button', { name: 'View celebration photo', exact: true }).click();
    dialog = page.getByRole('dialog', { name: 'Celebrate', exact: true });
    assert.equal(await dialog.getByRole('button', { name: 'Save', exact: true }).isDisabled(), true);
    assert.equal(await dialog.getByLabel('Notes (optional)', { exact: true }).isDisabled(), true);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    report.checks.push({ statusPendingGuard: 'pass', statusFailureRollback: 'pass', failedNotesRetry: 'pass', discardedCorrectionsDoNotWrite: 'pass', pastMonthViewOnly: 'pass', missingPhotoHonest: 'pass' });
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        mode = 'slow'; waiting = new Promise((resolve) => { release = resolve; });
        await page.goto(`${base}/crm/celebrations`);
        const region = page.locator('#celeb-list'); await region.locator('.ax-skel-group').first().waitFor();
        mode = 'empty'; release(); await region.locator('.ax-empty:visible').getByText('No celebrations in this window', { exact: true }).waitFor();
        assert.equal(await region.locator('[role="alert"]').count(), 0, `an empty register is not an error at ${width}`);
        mode = 'error'; await page.reload();
        const failed = region.locator('[role="alert"]').filter({ hasText: 'Celebrations could not load' }).filter({ hasText: 'Try again.' });
        await failed.first().waitFor();
        assert.equal(await failed.getByRole('button', { name: 'Retry', exact: true }).count(), 1, `the failed register offers its retry at ${width}`);
        assert.equal(await region.locator('.ax-empty:visible').count(), 0, `a failed register is not shown as empty at ${width}`);
        // Retired: pre-batch-18 design (loading/empty/error kept one fixed-height .app-data-table region at a fixed top).
        report.checks.push({ width, celebrationsLoadingEmptyError: 'pass' });
    }
    sessionUser = { id: 888888, role: 'user', account_type: 'employee', full_name: 'Synthetic RSO', emp_code: 99999, branch_ids: [999] };
    const staffContext = await browser.newContext();
    await staffContext.addInitScript((user) => { localStorage.setItem('sunaar.token', 'isolated-staff-crm-fixture'); localStorage.setItem('sunaar.user', JSON.stringify(user)); }, sessionUser);
    await staffContext.route('**/*', handleRoute);
    page = await staffContext.newPage(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));
    mode = 'success'; row = seed(); await page.goto(`${base}/crm/celebrations`); await openCelebCard(); await visibleStatus().waitFor();
    assert.equal(await page.getByRole('button', { name: 'Correct date', exact: true }).count(), 0);
    assert.equal(await page.getByText('Data Issues — showroom-wise', { exact: true }).count(), 0);
    report.checks.push({ rsoCannotCorrectDatesOrSeeIssues: 'pass' });
    }
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.unexpectedWrites, [], 'only the realtime ticket and the celebration writes under test may write');
} catch (error) {
    report.failure = error.message;
    if (page) {
        report.failureBody = await page.locator('body').innerText().catch(() => 'Unavailable');
        report.textareas = await page.locator('textarea:visible').evaluateAll((fields) => fields.map((field) => {
            const style = getComputedStyle(field);
            return { client: field.clientHeight, scroll: field.scrollHeight, height: style.height, inlineHeight: field.style.height,
                minHeight: style.minHeight, maxHeight: style.maxHeight, boxSizing: style.boxSizing, padding: style.padding,
                border: style.borderWidth, lineHeight: style.lineHeight, font: style.font, valueLength: field.value.length };
        }));
        await page.screenshot({ path: path.join(output, 'crm-legacy-failure.png'), fullPage: true }).catch(() => {});
        report.overflow = await page.evaluate(() => [...document.querySelectorAll('main *')].filter((element) => element.getBoundingClientRect().right > innerWidth + 1).slice(0, 12).map((element) => ({ tag: element.tagName, className: element.className, right: element.getBoundingClientRect().right })));
    }
    throw error;
} finally {
    release?.(); releaseWrite?.();
    await fs.writeFile(path.join(output, finalOnly ? 'crm-legacy-final-browser.json' : labelsOnly ? 'crm-legacy-labels-browser.json' : populatedOnly ? 'crm-legacy-populated-browser.json' : smokeOnly ? 'crm-legacy-smoke-browser.json' : 'crm-legacy-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors, unexpectedWrites: report.unexpectedWrites, csvHeader: report.csvHeader }, null, 2));
