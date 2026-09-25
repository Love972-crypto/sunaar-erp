/* Sales reporting browser fixture. Synthetic data only; every /api request is
 * answered by the route handler below and every off-origin request is aborted.
 *
 * Part 1 — the isolated filter fixture (test/fixtures/sales-reporting.html):
 *   draft vs applied scope, reload/back, invalid dates, and the closed
 *   showroom control's tooltips for a long single name and "N selected".
 * Part 2 — the real /sales/dashboard route (W4-02), batch-18 (anvatrix) page:
 *   /targets/dashboard carries the applied `to` month and branchCodes; the
 *   achievement is total actual over total base target; "Target not set"
 *   stays distinct from a saved zero target; the Kitty block beside sales;
 *   the month-on-month pair names its basis and never the raw growth; the
 *   heads plus unclassified add up to Total sales; a null-amount showroom
 *   reads No data; a multi-month range has no month-on-month percentage;
 *   after Apply with a 1.5 s delayed second scope no first-scope row is shown
 *   and the list shows its loading frame; and the Main Dashboard shows the
 *   same selected-period value and overall achievement for identical stubs.
 *   Restored 25-Sep-2026 and checked hard again: "Sales data as of" / "Sync
 *   time unavailable" (SD-23), figures read "Loading…" while their reads are
 *   pending (SD-26), the per-showroom targets with the Selection total and a
 *   breakdown (SD-05), a saved zero target reads "Not available" (SD-17) and
 *   a same-scope sort keeps its rows (SD-12).
 *   What the pre-batch-18 dashboard showed and this one does not yet (daily
 *   trend, weights, Kitty source fields, ...) is recorded by gap() and
 *   fails the fixture at the end as one named list (owner decisions).
 * Run from the repo root with SUNAAR_QA_NODE_MODULES (a node_modules holding
 * playwright) and SUNAAR_QA_BASE (a local Vite server started from web/). */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
/* The compact breakpoint and the width ladder come from the shared
   viewport helper, which derives them from the app's own hook
   (web/src/components/shared/useCompactView.js). OB-10 / CLEANUP-R4-G2-FU2. */
import { COMPACT_BREAKPOINT, WIDTHS } from './helpers/viewport.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'sales-reporting-failure.png');
const LONG_LABEL = 'Synthetic Four Carrying An Exceptionally Lengthy Display Title For Closed Control Tooltips · QA4';
const report = { fixtureOnly: true, viewports: [], dashboardViewports: [], checks: [], requests: [], errors: [] };
await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
/* Behaviour the pre-batch-18 pages had and the approved ones do not (see gap() in Part 2). */
const gaps = new Map();
const noOverflow = async (label) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Overflow ${label}`);

/* ── Synthetic reporting service for Part 2 ─────────────────────────── */
const user = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'QA Fixture', emp_code: '900001' };
const ROSTER = [
    { id: 1, code: 'QA1', name: 'Synthetic One', active_since: '2024-04-01' },
    { id: 2, code: 'QA2', name: 'Synthetic Two', active_since: '2024-04-01' },
    { id: 3, code: 'QA3', name: 'Synthetic Three', active_since: '2024-04-01' },
];
/* QA3 has records whose amount is unknown: every total that includes it is null. */
const FACTS = { QA1: { value: 600, bills: 3, pieces: 6 }, QA2: { value: 900, bills: 3, pieces: 6 }, QA3: { value: null, bills: 1, pieces: 2 } };
const codesOf = (url) => (url.searchParams.get('branchCodes') || '').split(',').filter(Boolean);
const selectedOf = (url) => { const codes = codesOf(url); return ROSTER.filter((branch) => !codes.length || codes.includes(branch.code)); };
const strictTotal = (rows, key) => (rows.some((r) => r[key] == null) ? null : rows.reduce((sum, r) => sum + r[key], 0));
const tenth = (value) => Math.round(value * 10) / 10;

const pulseFor = (url) => {
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    const facts = selectedOf(url).map((branch) => FACTS[branch.code]);
    const value = strictTotal(facts, 'value');
    const known = value != null;
    const bills = facts.reduce((sum, r) => sum + r.bills, 0);
    const pieces = facts.reduce((sum, r) => sum + r.pieces, 0);
    const split = pieces === 12 ? [6, 2, 2, 2] : [pieces, 0, 0, 0];
    const part = (ratio) => (known ? Math.round(value * ratio) : null);
    const share = (amount) => (known && value > 0 ? tenth(amount / value * 100) : null);
    const byCategory = [
        { slug: 'gold-plain', label: 'Gold Plain', value: part(0.6), pieces: split[0], net_weight_g: known ? 12.5 : null, dmd_carat: 0, weight_unit: 'g' },
        { slug: 'diamond-jewellery', label: 'Diamond', value: part(0.2), pieces: split[1], net_weight_g: 0.8, dmd_carat: known ? 1.25 : null, weight_unit: 'ct' },
        { slug: 'pjws', label: 'Antique / PJWS', value: part(0.1), pieces: split[2], net_weight_g: known ? 3 : null, dmd_carat: 0, weight_unit: 'g' },
        { slug: 'others', label: 'Others', value: part(0.1), pieces: split[3], net_weight_g: null, dmd_carat: 0, weight_unit: 'g',
            unclassified: { value: known ? 100 : null, pieces: 2, includedIn: 'others' } },
    ].map((category) => ({ ...category, pct: category.value == null ? null : share(category.value) }));
    /* The five disjoint buckets (U154): Others is mapped Others only and the
       ₹100 with no main category is its own Unclassified bucket. */
    const unclassifiedValue = known ? 100 : null;
    const buckets = [
        { ...byCategory[0] }, { ...byCategory[1] }, { ...byCategory[2] },
        { slug: 'others', label: 'Others', value: known ? part(0.1) - 100 : null, pieces: Math.max(0, split[3] - 2), net_weight_g: null, dmd_carat: 0, weight_unit: 'g' },
        { slug: 'unclassified', label: 'Unclassified', value: unclassifiedValue, pieces: 2, net_weight_g: known ? 0.5 : null, dmd_carat: 0, weight_unit: 'g' },
    ].map(({ unclassified, ...bucket }) => ({ ...bucket, pct: bucket.value == null ? null : share(bucket.value) }));
    const multiMonth = from.slice(0, 7) !== to.slice(0, 7);
    const momWindow = multiMonth
        ? { from: null, to: null, available: false, reason: 'range_overlaps_comparison' }
        : { from: '2026-07-01', to: '2026-07-31', available: true, reason: null };
    return {
        asOf: to, rangeMode: true, selection: { valid: true, branchCodes: codesOf(url).length ? codesOf(url) : null },
        thisMtd: {
            window: { from, to },
            coverage: { basis: 'observed_records', completeness: 'unverified', showrooms: facts.length, eligibleShowrooms: facts.length,
                observedShowrooms: facts.length, registeredShowrooms: 0, notOpenShowrooms: 0, missingShowrooms: 0 },
            totals: { value, bills, pieces, avgTicket: known ? value / bills : null, branches: facts.length, rsos: 2, activeDays: 3,
                grossSaleValue: known ? value + 100 : null, returnValue: known ? -100 : null, returnLines: 1, undirectedLines: 0,
                returnRatioPct: known ? tenth(100 / (value + 100) * 100) : null },
            byCategory,
            buckets,
        },
        lmMtd: { window: momWindow.available ? { from: momWindow.from, to: momWindow.to } : momWindow,
            coverage: { observedShowrooms: 3 }, totals: { value: momWindow.available ? 1000 : null, branches: 3 } },
        lyMtd: { window: { from: '2025-08-01', to: '2025-08-31' }, coverage: { observedShowrooms: 2 }, totals: { value: 800, branches: 2 } },
        /* Raw all-selected growth that must never be shown as the headline. */
        growth: { mom: { value: 999 }, yoy: { value: 888 } },
        comparable: {
            mom: momWindow.available
                ? { window: momWindow, branchCount: 2, basis: 'observed-records', thisMtd: { value: 900, avgTicket: 300 }, lmMtd: { value: 600, avgTicket: 200 }, growth: { value: 50 } }
                : { window: momWindow, branchCount: 0, basis: 'comparison-unavailable', thisMtd: { value: null }, lmMtd: { value: null }, growth: { value: null } },
            yoy: { window: { from: '2025-08-01', to: '2025-08-31', available: true, reason: null }, branchCount: 2, basis: 'observed-records',
                thisMtd: { value: 900 }, lyMtd: { value: 800 }, growth: { value: 12.5 } },
        },
        freshness: known
            ? { lastSyncAt: '2026-09-14T00:42:00.000Z', oldestBranchSyncAt: '2026-09-13T20:00:00.000Z', source: 'sales.branch_day_sync', eligibleShowrooms: facts.length, showroomsWithSyncRecord: facts.length }
            : { lastSyncAt: null, oldestBranchSyncAt: null, source: 'sales.branch_day_sync', eligibleShowrooms: facts.length, showroomsWithSyncRecord: 0 },
        ...(syncGap && known ? { freshness: { lastSyncAt: '2026-09-14T00:42:00.000Z', oldestBranchSyncAt: '2026-09-13T20:00:00.000Z', source: 'sales.branch_day_sync',
            eligibleShowrooms: facts.length, showroomsWithSyncRecord: facts.length - 1 } } : {}),
    };
};

const head = (actual, tiers = []) => ({
    method: tiers.length ? 'absolute' : null, param: tiers[0] ?? null, is_ratio: false, target: tiers[0] ?? null, actual,
    achievement_pct: actual != null && tiers[0] > 0 ? tenth(actual / tiers[0] * 100) : null, pending: false,
    state: tiers.length ? 'set' : 'not-set', coverage: actual != null,
    tiers: tiers.map((target, index) => ({ tier: index + 1, method: 'absolute', param: target, is_ratio: false, target })),
    tier_count: tiers.length, active_tier: tiers.length ? 1 : null, base_tier: tiers.length ? 1 : null,
    base_target: tiers.length ? tiers[0] : null, actual_unit: 'INR', target_unit: 'INR',
});
const STORES = {
    /* QA1: sale 50 of 100; Diamond has no saved target; Antique / PJWS has a saved zero target. */
    QA1: { coverage_state: 'data_present', heads: { sale: head(50, [100]), diamond: head(8), antique: head(5, [0]), kitty: head(30, [40]) },
        category_actuals: { gold_plain: 30, diamond: 8, pjws: 5, others: 7 } },
    QA2: { coverage_state: 'data_present', heads: { sale: head(300, [300]), diamond: head(60), antique: head(20), kitty: head(10) } },
    QA3: { coverage_state: 'missing', heads: { sale: head(null, [1000]), diamond: head(null), antique: head(null), kitty: head(null) } },
};
const KITTY = {
    QA1: { grossNewValue: 30, newAccounts: 3, preMaturedValue: 12, preMaturedAccounts: 1, netValue: 18, collectionValue: 55 },
    QA2: { grossNewValue: 10, newAccounts: 1, preMaturedValue: 0, preMaturedAccounts: 0, netValue: 10, collectionValue: 0 },
};
const targetsFor = (url) => {
    const month = url.searchParams.get('month');
    const selected = selectedOf(url);
    const kittyRows = selected.map((branch) => KITTY[branch.code]).filter(Boolean);
    const sum = (key) => (kittyRows.length ? kittyRows.reduce((total, row) => total + row[key], 0) : null);
    return {
        scheme: null, rsos: [],
        stores: selected.map((branch) => ({
            branch_id: branch.id, branch_code: branch.code, branch_name: branch.name, active_since: branch.active_since,
            state: 'set', coverage: STORES[branch.code].coverage_state === 'data_present', scope: 'showroom_total', ...STORES[branch.code],
            kitty: KITTY[branch.code] ? { ...KITTY[branch.code], linkedInvoiceSales: { available: false, reason: 'source_not_configured' } } : null,
        })),
        kittySummary: { grossNewValue: sum('grossNewValue'), newAccounts: sum('newAccounts'), preMaturedValue: sum('preMaturedValue'),
            preMaturedAccounts: sum('preMaturedAccounts'), netValue: sum('netValue'), collectionValue: sum('collectionValue'),
            syncedAt: '2026-09-14T01:00:00.000Z', granularity: 'month', includedInTotalSales: false,
            linkedInvoiceSales: { available: false, reason: 'source_not_configured' } },
        kittySyncedAt: '2026-09-14T01:00:00.000Z',
        selection: { valid: true, branchCodes: codesOf(url) },
        actualWindow: { from: `${month}-01`, to: `${month}-${month === '2026-08' ? '31' : '14'}`, available: true },
        storeScope: { scope: 'showroom_total' },
    };
};
const showroomsFor = (url) => {
    const rows = selectedOf(url).map((branch) => {
        const facts = FACTS[branch.code];
        return { _branch_id: branch.id, branch_code: branch.code, branch_name: branch.name, active_since: branch.active_since,
            coverage: true, coverage_state: 'data_present', value: facts.value, bills: facts.bills, pieces: facts.pieces,
            avg_ticket: facts.value == null ? null : facts.value / facts.bills,
            ratio_pct: facts.value == null ? null : tenth(facts.value / 1500 * 100),
            by_category: ['gold-plain', 'diamond-jewellery', 'pjws', 'others'].map((slug, index) => ({ slug,
                value: facts.value == null ? null : index ? 0 : facts.value, pieces: index ? 0 : facts.pieces,
                pct: facts.value == null ? null : index ? 0 : 100 })) };
    });
    if (url.searchParams.get('sortBy') === 'value_asc') rows.reverse();
    return { range: { from: url.searchParams.get('from'), to: url.searchParams.get('to') }, rows, page: 1,
        pages: rows.length ? 1 : 0, total: rows.length, perPage: 15,
        rangeTotal: { value: 1500, bills: 7, pieces: 14 },
        filteredTotal: { value: strictTotal(rows, 'value'), bills: rows.reduce((s, r) => s + r.bills, 0), pieces: rows.reduce((s, r) => s + r.pieces, 0) },
        coverage: { basis: 'observed_records', completeness: 'unverified', showrooms: rows.length, eligibleShowrooms: rows.length, observedShowrooms: rows.length } };
};
const listFor = (url, kind) => {
    const label = codesOf(url).join('+') || 'ALL';
    const row = kind === 'vendor'
        ? { key: `vendor-${label}`, name: `Vendor for ${label}`, value: 100, pct: 100, pieces: 1, bills: 1, netWeight: 1 }
        : { key: `rso-${label}`, name: `RSO for ${label}`, emp_code: '900002', value: 100, pct: 100, bills: 1, avgTicket: 100, byCategory: [] };
    return { rows: [row], total: 1, pages: 1, page: 1, perPage: 15 };
};
const overviewFor = (url) => {
    const pulse = pulseFor(url);
    return { range: pulse.thisMtd.window, selection: pulse.selection, coverage: pulse.thisMtd.coverage,
        totals: { ...pulse.thisMtd.totals, showrooms: pulse.thisMtd.coverage.showrooms, showroomsTrading: pulse.thisMtd.coverage.observedShowrooms },
        categories: [], branches: ROSTER.map((branch) => ({ code: branch.code, name: branch.name, activeSince: branch.active_since, traded: true })),
        /* Newest first, as the service returns it: a day, a gap, a net-negative day. */
        dailyTrend: [
            { date: '2026-08-03', observed: true, value: 500, bills: 2, pieces: 4, avgTicket: 250, byCategory: [] },
            { date: '2026-08-02', observed: false, value: null, bills: null, pieces: null, avgTicket: null, byCategory: [] },
            { date: '2026-08-01', observed: true, value: -200, bills: 1, pieces: 1, avgTicket: -200, byCategory: [] },
        ],
        trend: [], freshness: pulse.freshness };
};

let delay = null;   // { endpoints, codes, sortBy?, ms }
let failTargets = false;   // /targets/dashboard answers 503 (SD-05 Retry showroom targets)
let syncGap = false;       // one open showroom has no sync record (SD-23 sync-gap line)

try {
    /* ── Part 1: isolated filters ───────────────────────────────────── */
    const context = await browser.newContext({ timezoneId: 'America/Los_Angeles' });
    await context.route('**/*', route => {
        const url = new URL(route.request().url());
        return url.origin === new URL(base).origin && !url.pathname.startsWith('/api/') ? route.continue() : route.abort();
    });
    page = await context.newPage();
    page.setDefaultNavigationTimeout(60000);
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => report.errors.push(error.message));
    const applied = () => page.getByTestId('applied').textContent().then(JSON.parse);
    /* Batch-18: SalesReportingFilters is built on the anvatrix Tools bar. From 600px the
       period, dates and showrooms sit inline; below it they live in the "Filters" sheet
       (opened by the Filters button) while Apply stays on the bar. Dates are picked from
       the calendar (the field is read-only), showrooms from a multi-select. */
    const filtersSheet = () => page.getByRole('dialog', { name: 'Filters', exact: true });
    /* The Tools bar decides its own phone shape (a container query), so the
       fixture asks the page rather than restating that width: the inline
       filters are hidden exactly when they move into the Filters sheet. */
    const toolsInSheet = async () => {
        await page.locator('.ax-appbar-tools').first().waitFor();
        return page.locator('.ax-appbar-wide').first().isHidden();
    };
    const openFilters = async (phone) => {
        if (!phone) return page.locator('.ax-appbar-wide');
        await page.getByRole('button', { name: /^Filters/ }).click();
        await filtersSheet().waitFor();
        return filtersSheet();
    };
    const closeFilters = async (phone) => {
        if (!phone) return;
        await filtersSheet().locator('.ax-modal-foot').getByRole('button', { name: 'Done', exact: true }).click();
        await filtersSheet().waitFor({ state: 'hidden' });
    };
    const closePicker = () => page.locator('.ax-pop-foot').filter({ visible: true }).last().getByRole('button', { name: 'Done', exact: true }).click();
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const pickDate = async (scope, label, ymd) => {
        const [year, month, day] = ymd.split('-').map(Number);
        await scope.locator(`input[aria-label="${label}"]`).click();
        const heading = page.locator('.ax-dp-switch').filter({ visible: true }).last();
        await heading.waitFor();
        for (let guard = 0; guard < 24; guard += 1) {
            const [name, shownYear] = (await heading.innerText()).trim().split(/\s+/);
            const delta = (year - Number(shownYear)) * 12 + (month - 1 - MONTHS.indexOf(name));
            if (!delta) break;
            await page.getByRole('button', { name: delta > 0 ? 'Next month' : 'Previous month', exact: true }).filter({ visible: true }).last().click();
        }
        await page.locator('.ax-dp-grid').filter({ visible: true }).last()
            .locator('button.ax-dp-day:not([data-outside])', { hasText: new RegExp(`^${day}$`) }).click();
        await heading.waitFor({ state: 'hidden' });
    };
    for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/test/fixtures/sales-reporting.html?from=2026-08-01&to=2026-08-31&section=vendors`);
        const phone = await toolsInSheet();
        let scope = await openFilters(phone);
        const picker = scope.getByRole('button', { name: 'Showrooms', exact: true });
        await picker.click();
        await page.getByRole('option', { name: /Synthetic One/ }).click();
        await page.getByRole('option', { name: /Synthetic Two With/ }).click();
        await closePicker();
        await closeFilters(phone);
        assert.deepEqual((await applied()).branchCodes, [], 'Draft selection cannot change reported data');
        await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
        await page.waitForFunction(() => JSON.parse(document.querySelector('[data-testid="applied"]').textContent).branchCodes.length === 2);
        assert.deepEqual((await applied()).branchCodes, ['QA1', 'QA2']);
        assert.equal(new URL(page.url()).searchParams.get('section'), 'vendors');
        await noOverflow(width);
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `sales-filters-${width}.png`), fullPage: true });
        await page.reload();
        assert.deepEqual((await applied()).branchCodes, ['QA1', 'QA2'], 'Reload restores applied scope');
        await page.goBack();
        await page.waitForFunction(() => JSON.parse(document.querySelector('[data-testid="applied"]').textContent).branchCodes.length === 0);
        /* An impossible range is refused with its reason, and nothing is applied. */
        scope = await openFilters(phone);
        await pickDate(scope, 'From', '2026-09-15');
        await closeFilters(phone);
        await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
        /* The field's own error (and, on a phone, the bar's copy of it) name the reason. */
        await page.getByRole('alert').filter({ hasText: 'Start date must be on or before end date.' }).first().waitFor();
        assert.equal((await applied()).from, '2026-08-01');
        if (!phone) {
            const invalidDate = page.locator('.ax-appbar-wide input[aria-label="From"]');
            assert.equal(await invalidDate.getAttribute('aria-invalid'), 'true');
            await page.waitForFunction(() => document.activeElement?.getAttribute('aria-invalid') === 'true');
            assert.match(await invalidDate.evaluate(field => (field.getAttribute('aria-describedby') || '').split(/\s+/)
                .map(id => document.getElementById(id)?.textContent || '').join(' ')), /Start date must be on or before end date/);
        } else {
            // Retired: pre-batch-18 design (the Report filters drawer stayed open on an invalid range); Apply now sits on the bar, so the sheet is reopened to see the field.
            scope = await openFilters(phone);
            assert.equal(await scope.locator('input[aria-label="From"]').getAttribute('aria-invalid'), 'true');
            await closeFilters(phone);
        }
        scope = await openFilters(phone);
        await pickDate(scope, 'From', '2026-08-02');
        await closeFilters(phone);
        await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
        await page.waitForFunction(() => JSON.parse(document.querySelector('[data-testid="applied"]').textContent).from === '2026-08-02');
        assert.equal(await page.getByRole('alert').filter({ hasText: 'Start date must be on or before end date.' }).count(), 0);
        report.viewports.push(width);
    }
    report.checks.push('draft vs applied filters at 8 widths; an impossible range is refused with a visible reason and an invalid field');
    await context.close();

    /* ── Part 2: the Sales Dashboard on the synthetic reporting service ── */
    const app = await browser.newContext({ reducedMotion: 'reduce' });
    await app.addInitScript((value) => {
        localStorage.setItem('sunaar.token', 'isolated-test-fixture'); localStorage.setItem('sunaar.user', JSON.stringify(value));
    }, user);
    await app.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (!url.pathname.startsWith('/api')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        const endpoint = url.pathname.slice(4);
        report.requests.push({ endpoint, query: Object.fromEntries(url.searchParams) });
        if (delay && delay.endpoints.includes(endpoint) && codesOf(url).join(',') === delay.codes
            && (!delay.sortBy || url.searchParams.get('sortBy') === delay.sortBy)) {
            await new Promise((resolve) => setTimeout(resolve, delay.ms));
        }
        let data = { rows: [], data: [], total: 0, pages: 0, page: 1, perPage: 15 };
        if (endpoint === '/auth/me') data = { user };
        if (endpoint === '/sales/reporting-roster') data = { roster: ROSTER.map((branch) => ({ ...branch, selected: false })), selection: { valid: true, branchCodes: null } };
        if (endpoint === '/sales/pulse') data = pulseFor(url);
        if (endpoint === '/sales/insights') data = overviewFor(url);
        if (endpoint === '/sales/day') data = { date: url.searchParams.get('date'), selection: { valid: true },
            totals: { value: 42, bills: 1, pieces: 1, avgTicket: 42 }, byCategory: [], coverage: { showrooms: 1, observedShowrooms: 1 } };
        if (endpoint === '/targets/dashboard' && failTargets) return route.fulfill({ status: 503, json: { message: 'Synthetic targets outage' } });
        if (endpoint === '/targets/dashboard') data = targetsFor(url);
        if (endpoint === '/sales/showrooms-range') data = showroomsFor(url);
        if (endpoint === '/sales/vendors') data = listFor(url, 'vendor');
        if (endpoint === '/sales/rsos') data = listFor(url, 'rso');
        return route.fulfill({ status: 200, json: data });
    });
    page = await app.newPage();
    page.setDefaultNavigationTimeout(60000);
    page.setDefaultTimeout(20000);
    page.on('pageerror', (error) => report.errors.push(error.message));
    const dashboard = (query) => `${base}/sales/dashboard?${query}`;
    const pair = 'from=2026-08-01&to=2026-08-31&branches=QA1,QA2';
    /* Batch-18 Sales Dashboard: every figure is an anvatrix Stat (label, value, caption) and the
       showrooms, vendors and RSOs are RecordList cards. Behaviour the pre-batch-18 dashboard had and
       the approved one does not is recorded by gap() and reported together at the end (owner
       decisions), so every retained rule below still runs. */
    const gap = async (name, fn) => {
        if (gaps.has(name)) return;
        try { await fn(); } catch (error) { gaps.set(name, String(error.message).split('\n')[0]); }
    };
    const quick = { timeout: 3000 };
    const stat = (label) => page.locator('.ax-stat').filter({ has: page.locator('.ax-stat-eyebrow', { hasText: new RegExp(`^${label}$`) }) });
    const value = (label) => stat(label).locator('.ax-stat-value');
    const caption = (label) => stat(label).locator('.ax-stat-foot');
    /* A phone tile says "Selected period" (one line); the page subtitle says net sale. */
    const selectedValue = () => value('Selected period(?: · Net sale)?');
    const listCard = (sectionId, title) => page.locator(`#${sectionId} .ax-list-card`)
        .filter({ has: page.locator('.ax-list-title', { hasText: new RegExp(`^${title}$`) }) });
    const showroomCard = (code) => listCard('sov-showrooms', code);
    const rupees = (text) => {
        const match = /(−|-)?₹([\d,.]+)\s*(K|L|Cr)?/.exec(String(text));
        assert.ok(match, `a rupee figure: ${text}`);
        return (match[1] ? -1 : 1) * Number(match[2].replace(/,/g, '')) * ({ K: 1e3, L: 1e5, Cr: 1e7 }[match[3]] || 1);
    };

    /* DASH-21: the closed showroom control shows a 90-character name and "N selected" without
       overflow, and names the full selection in its tooltip. */
    const tooltipGap = 'The closed showroom control carries the full selection as its tooltip: a long single name, and every label behind "N selected" (DASH-21)';
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/test/fixtures/sales-reporting.html?from=2026-08-01&to=2026-08-31`);
        const phone = await toolsInSheet();
        const scope = await openFilters(phone);
        const picker = scope.getByRole('button', { name: 'Showrooms', exact: true });
        await picker.click();
        await page.getByRole('option', { name: /Synthetic Four Carrying/ }).click();
        await closePicker();
        const shown = picker.locator('.ax-select-value');
        assert.equal(await shown.textContent(), LONG_LABEL);
        await noOverflow(`long showroom label ${width}`);
        await gap(tooltipGap, async () => assert.equal(await shown.getAttribute('title'), LONG_LABEL, `${width}: single selected label tooltip`));
        await picker.click();
        await page.getByRole('option', { name: /Synthetic One/ }).click();
        await closePicker();
        assert.equal(await shown.textContent(), '2 selected');
        await gap(tooltipGap, async () => {
            const listed = await shown.getAttribute('title');
            assert.ok(listed?.includes('Synthetic One · QA1') && listed.includes(LONG_LABEL), `${width}: N selected tooltip lists every label: ${listed}`);
        });
        await noOverflow(`multi showroom label ${width}`);
        await closeFilters(phone);
    }
    report.checks.push('closed showroom control: a 90-character name and "2 selected" without overflow at 360 and 1440');

    /* SD-26: while the reads are pending every figure reads "Loading…", never
       "No data", "Target not set" or ₹0. First the sales reads (the target and
       Kitty sections wait in their loading frame), then the targets read alone
       (the heads show their sales, the Kitty month waits). */
    await page.setViewportSize({ width: 1440, height: 900 });
    delay = { endpoints: ['/sales/pulse', '/sales/day', '/targets/dashboard', '/sales/kitty-window'], codes: 'QA1,QA2', ms: 4000 };
    await page.goto(dashboard(pair));
    await selectedValue().filter({ hasText: 'Loading…' }).waitFor();
    const pending = await page.locator('.ax-stat').evaluateAll((tiles) => tiles.map((tile) => tile.innerText.replace(/\s+/g, ' ')));
    assert.ok(pending.length >= 6, `the headline tiles are on screen while loading (${pending.length})`);
    for (const label of ['Today', 'FTD · For the day', 'Current MTD', 'Average ticket', 'Return ratio']) {
        assert.equal(await value(label).innerText(), 'Loading…', `${label} reads Loading… while its read is pending`);
    }
    assert.ok(pending.every((tile) => !/No data|No observed|Target not set|₹0\b/.test(tile)), `no tile claims a figure while loading: ${pending.join(' | ')}`);
    assert.equal(await page.locator('#sov-targets .ax-skel-group').count(), 1, 'the target section waits in its loading frame');
    delay = { endpoints: ['/targets/dashboard'], codes: 'QA1,QA2', ms: 4000 };
    await page.goto(dashboard(pair));
    await value('Gold plain').filter({ hasText: '₹900' }).waitFor();
    assert.match(await caption('Diamond').innerText(), /Loading target…/);
    assert.match(await caption('Total sales').innerText(), /Loading target…/);
    assert.equal(await value('Gross new · Aug 2026').innerText(), 'Loading…', 'the Kitty month waits for its read, never No data');
    assert.doesNotMatch(await caption('Gross new · Aug 2026').innerText(), /Target not set/);
    assert.equal(await value('New accounts · Aug 2026').innerText(), 'Loading…');
    /* While the targets read is pending, Showroom targets names the month's own window, never "not reported". */
    const loadingWindow = (await page.locator('#sov-showroom-targets .showroom-target-table__context').innerText()).replace(/\s+/g, ' ');
    assert.match(loadingWindow, /Targets · August 2026 \(whole month\) · actuals 01-Aug-2026 – 31-Aug-2026 · IST/);
    assert.doesNotMatch(loadingWindow, /not reported/, 'a pending read is not a missing window');
    delay = null;
    await selectedValue().filter({ hasText: '₹1.5K' }).waitFor();
    await value('Gross new · Aug 2026').filter({ hasText: '₹40' }).waitFor();
    report.checks.push('every tile reads Loading… while its read is pending (sales reads, then the targets read), never No data, Target not set or ₹0');

    /* Targets: the applied `to` month and showrooms, the same service as Main. The achievement is
       total actual over total base-tier target (350 / 400), never an average of percentages, and
       "Target not set" (no saved target) stays distinct from a saved zero target. */
    const targetRequest = report.requests.findLast((request) => request.endpoint === '/targets/dashboard');
    assert.equal(targetRequest.query.month, '2026-08');
    assert.equal(targetRequest.query.branchCodes, 'QA1,QA2');
    await caption('Total sales').filter({ hasText: /87\.5% of ₹400 target/ }).waitFor();
    for (const head of ['Diamond', 'Gold plain', 'Others'])
        assert.match(await caption(head).innerText(), /Target not set/i, `${head}: no invented target`);
    const antique = await caption('Antique / PJWS').innerText();
    assert.doesNotMatch(antique, /Target not set/i, 'A saved zero target is not "Target not set"');
    assert.doesNotMatch(antique, /\d%/, 'and nothing is divided by it');
    /* SD-16: the rupees behind the achievement, visible (a phone has no hover). */
    assert.match(await caption('Total sales').innerText(), /87\.5% of ₹400 target · ₹350 ÷ ₹400 · 2 of 2 targeted showrooms/);
    assert.match(antique, /Not available · no showroom has both a positive target and actual records/, 'A saved zero target reads Not available');
    report.checks.push('targets request carries month 2026-08 and branchCodes QA1,QA2; 87.5% of ₹400; Target not set stays distinct from a saved zero target (Not available)');

    /* SD-05: the per-showroom targets, their Selection total and a breakdown. */
    const targetsSection = page.locator('#sov-showroom-targets');
    const selectionTotal = targetsSection.getByRole('group', { name: 'Selection total' });
    await selectionTotal.waitFor();
    const selectionText = (await selectionTotal.innerText()).replace(/\s+/g, ' ');
    assert.match(selectionText, /Total sales ?₹350/);
    assert.match(selectionText, /Sale target · base tier ?₹400/);
    assert.match(selectionText, /Sale achievement ?87\.5%/, 'Σ actual ÷ Σ base target, the same 87.5% as Target vs Achievement');
    assert.match(selectionText, /Kitty gross new · not in Total Sales ?₹40/);
    const qa1Target = targetsSection.locator('.ax-list-card').filter({ has: page.locator('.ax-list-title', { hasText: /^QA1 · Synthetic One$/ }) });
    await qa1Target.locator(':scope > .ax-list-head').click();
    const qa1Heads = qa1Target.locator('.showroom-target-table__head');
    await qa1Heads.first().waitFor();
    assert.match((await qa1Heads.nth(0).innerText()).replace(/\s+/g, ' '), /Sale.*Actual ?₹50.*Target · base tier ?₹100.*Achievement ?50\.0%/);
    assert.match((await qa1Heads.nth(1).innerText()).replace(/\s+/g, ' '), /Diamond.*Target not set/, 'QA1 Diamond: no saved target');
    assert.match((await qa1Heads.nth(2).innerText()).replace(/\s+/g, ' '), /Antique \/ PJWS.*Achievement ?Not available/, 'QA1 Antique / PJWS: a saved zero target');
    assert.match((await qa1Target.locator('.showroom-target-table__kitty').innerText()).replace(/\s+/g, ' '), /Linked invoice sales ?Source not configured/);
    assert.equal(await qa1Target.locator('.ax-list-figure').getAttribute('title'), '₹50', 'the exact total sales behind the card figure');
    report.checks.push('Showroom targets: Selection total ₹350 of ₹400 = 87.5%, Kitty ₹40 not in Total Sales; QA1 breakdown: Diamond Target not set, Antique / PJWS Not available');

    /* Kitty: its own block, never inside Total sales or Today. */
    const kitty = page.locator('#sov-kitty');
    assert.equal(await kitty.locator('.ax-section-title').innerText(), 'Kitty · Aug 2026', 'the section names the month it covers');
    const kittyText = await kitty.innerText();
    assert.match(kittyText, /Not added to Total Sales/i);
    assert.match(kittyText, /beside invoice sales, never inside/i);
    assert.equal(await value('Gross new · Aug 2026').innerText(), '₹40');
    assert.match(await caption('Gross new · Aug 2026').innerText(), /75\.0% of ₹40/);
    assert.equal(await value('New accounts · Aug 2026').innerText(), '4');
    assert.equal(await value('Collection · Aug 2026').innerText(), '₹55');
    assert.match(await caption('Collection · Aug 2026').innerText(), /as recorded in JewelDB/, 'collection_value is named as the JewelDB figure');
    assert.doesNotMatch(await stat('Today').innerText(), /kitty/i, 'Today carries no Kitty value');
    assert.equal(rupees(await selectedValue().innerText()), 1500, 'Kitty is not added into the selected-period sale');
    /* SD-20, SD-21, SD-22, SD-16 (restored 25-Sep-2026, in the Home dashboard's words). */
    assert.match(await kitty.locator('.ax-section-sub').first().innerText(), /Kitty synced 14-Sep-2026 06:30 IST/);
    assert.match(await kitty.locator('[data-kitty="linked"]').innerText(), /Linked invoice sales\s*Source not configured/i);
    const sourceCard = kitty.locator('[data-kitty-source] .ax-list-card');
    await sourceCard.locator('.ax-list-head').click();
    assert.match((await sourceCard.locator('.ax-list-facts').innerText()).replace(/\s+/g, ' '),
        /Pre-matured ₹12 · pre_value_total Pre-matured accounts 1 · pre_acc_total Net ₹28 · net_value_total/);
    assert.match(await caption('Gross new · Aug 2026').innerText(), /75\.0% of ₹40 · ₹30 ÷ ₹40/);
    report.checks.push('Kitty block: gross new ₹40 at 75.0% of ₹40, 4 new accounts, collection ₹55 named as JewelDB, not in Total Sales or Today');

    /* Comparisons: the same-showroom pair and its basis, never the raw all-selected growth. */
    const compare = page.locator('#sov-compare');
    const mom = compare.locator('[data-comparison="mom"]');
    assert.equal(await mom.locator('.ax-stat-value').innerText(), '+50.0%');
    const momText = await mom.innerText();
    assert.match(momText, /1–31 Aug 2026 vs 1–31 Jul 2026/);
    assert.match(momText, /₹900 vs ₹600/);
    assert.match(momText, /2 showrooms trading in both/i);
    const yoy = compare.locator('[data-comparison="yoy"]');
    assert.equal(await yoy.locator('.ax-stat-value').innerText(), '+12.5%');
    assert.match(await yoy.innerText(), /₹900 vs ₹800/);
    assert.doesNotMatch(await page.locator('#main-content').innerText(), /\b(999|888)(\.0)?%/, 'Raw all-selected growth never headlines');
    await gap('The LM figure for all selected showrooms beside the same-showroom pair ("All selected showrooms ₹1k")',
        async () => assert.match(await compare.innerText(), /All selected showrooms/i));
    assert.equal(await value('Return ratio').innerText(), '6.3%');
    assert.match(await caption('Return ratio').innerText(), /Return value ÷ gross/i);
    const asOf = page.getByText('Sales data as of 14-Sep-2026 06:12 IST', { exact: true });
    await asOf.waitFor();
    assert.equal(await asOf.getAttribute('title'), 'Latest showroom load 14-Sep-2026 06:12 IST · oldest selected showroom load 14-Sep-2026 01:30 IST');
    assert.match(await page.locator('[data-sales-completeness]').innerText(), /2 of 2 trading showrooms have observed records\. Complete synchronization is unverified\./);
    /* SD-23: when the page last read its figures. */
    assert.match(await page.locator('[data-sales-completeness] [data-updated-at]').innerText(), /^Updated \d{2}:\d{2} IST$/);
    assert.equal(await page.locator('[data-sync-gap]').count(), 0, 'every open showroom has a sync record, so no gap is claimed');
    report.checks.push('vs last month +50.0% (₹900 vs ₹600, 2 showrooms trading in both, windows named); vs last year +12.5%; no raw 999/888; return ratio 6.3%');

    /* Sales by head from the pulse buckets: Antique / PJWS is one label, Others is mapped Others
       only, and the ₹100 with no main category is stated, so the heads add up to Total sales. */
    const heads = [['Gold plain', 900], ['Diamond', 300], ['Antique / PJWS', 150], ['Others', 50]];
    for (const [label, amount] of heads) assert.equal(rupees(await value(label).innerText()), amount, `${label} amount`);
    const targetsSub = await page.locator('#sov-targets .ax-section-sub').first().innerText();
    assert.match(targetsSub, /Head sales plus ₹100 unclassified \(2 lines, no main category\) add up to Total sales/);
    assert.equal(heads.reduce((sum, [, amount]) => sum + amount, 0) + rupees(/plus (₹[\d,.]+\s*(?:K|L|Cr)?) unclassified/.exec(targetsSub)[1]),
        rupees(await value('Total sales').innerText()), 'the four heads and unclassified sum to Total sales');
    assert.equal(rupees(await value('Total sales').innerText()), 1500);
    /* SD-15: the weight of each head, carats for Diamond, and "No weight data" when unknown. */
    assert.match(await caption('Gold plain').innerText(), /12\.5 g net weight/);
    assert.match(await caption('Diamond').innerText(), /1\.25 ct diamond weight/);
    assert.match(await caption('Antique / PJWS').innerText(), /3 g net weight/);
    assert.match(await caption('Others').innerText(), /No weight data/);
    report.checks.push('sales by head: ₹900 + ₹300 + ₹150 + ₹50 + ₹100 unclassified = ₹1,500 Total sales; Antique / PJWS label');

    /* The same figures on a phone; missing Kitty counts are never a zero. */
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(dashboard(pair));
    /* One-line labels in a half-width phone tile: the month without its year
       (the section title and the captions name Aug 2026). */
    await value('Gross new · Aug').filter({ hasText: '₹40' }).waitFor();
    assert.match(await caption('Gross new · Aug').innerText(), /75\.0% of ₹40.*Aug 2026/);
    /* "New accounts" is "New a/c" on a phone (owner decision 25-Sep-2026: no
       label wraps); the full label follows it, visually hidden, for a screen
       reader, so the label's text is both, separated by a space (never run
       together as "New a/c · AugNew accounts · Aug"). */
    assert.equal(await value('New a/c · Aug New accounts · Aug').innerText(), '4');
    assert.match(await stat('New a/c · Aug New accounts · Aug').locator('.ax-stat-eyebrow [aria-hidden="true"]').innerText(), /^New a\/c · Aug$/i);
    assert.equal((await stat('New a/c · Aug New accounts · Aug').locator('.ax-stat-eyebrow').innerText()).replace(/\s+/g, ' ').trim().toUpperCase(),
        'NEW A/C · AUG NEW ACCOUNTS · AUG', 'copy or find in page reads both forms, apart');
    assert.equal(await value('Collection · Aug').innerText(), '₹55');
    const phoneLabels = await page.locator('#main-content .ax-stat-eyebrow').evaluateAll((nodes) => nodes
        .map((node) => ({ text: node.textContent, lines: Math.round(node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight)) }))
        .filter((label) => label.lines > 1));
    assert.deepEqual(phoneLabels, [], '390: every tile label is one line');
    const phoneKitty = await kitty.innerText();
    assert.match(phoneKitty, /Not added to Total Sales/i);
    assert.doesNotMatch(phoneKitty, /₹\s*0\b|\b0 of \d+\b|Redeemed into bills/, 'no zero stands in for missing data and no unconfirmed meaning is stated');
    // Retired: pre-batch-18 design (one phone Kitty card at 390 and four Kitty cards at 1440, and the disclosure's wording).
    /* The Home dashboard's one-line label for "Showrooms with Kitty records". */
    assert.match(phoneKitty, /With Kitty records\s*No data/i, 'no showroom counts in the payload read No data');
    await page.screenshot({ path: path.join(output, 'sales-dashboard-kitty-390.png'), fullPage: true });
    report.checks.push('Kitty on a phone: the same gross new, target, accounts and collection; no zero for a missing count');

    for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(dashboard(pair));
        await selectedValue().filter({ hasText: '₹1.5K' }).waitFor();
        await showroomCard('QA2').waitFor();
        await page.evaluate(() => document.fonts.ready);
        await noOverflow(`sales dashboard ${width}`);
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `sales-dashboard-${width}.png`), fullPage: true });
        assert.match((await page.locator('#sov-showroom-targets').getByRole('group', { name: 'Selection total' }).innerText()).replace(/\s+/g, ' '),
            /Sale achievement ?87\.5%/, `${width}: the showroom targets' Selection total`);
        /* SD-13: the signed daily line, every day a slot (a net-negative day, a labelled gap). */
        await page.locator('#sov-daily svg[role="img"]').waitFor();
        assert.match(await page.locator('#sov-daily .ax-section-sub').innerText(), /^3 days · 2 with records · 1 without/);
        assert.equal(await page.locator('#sov-daily [data-missing-point]').count(), 1, `${width}: the day without records is a gap, not a zero`);
        report.dashboardViewports.push(width);
    }
    report.checks.push('Sales Dashboard renders targets, figures and registers with no body overflow at 8 widths');

    /* DASH-14: a delayed second scope never shows first-scope rows. */
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(dashboard('from=2026-08-01&to=2026-08-31&branches=QA1'));
    await showroomCard('QA1').waitFor();
    await listCard('sov-vendors', 'Vendor for QA1').waitFor();
    await listCard('sov-rsos', 'RSO for QA1').waitFor();
    delay = { endpoints: ['/sales/showrooms-range', '/sales/vendors', '/sales/rsos'], codes: 'QA2', ms: 1500 };
    const picker = page.locator('.ax-appbar-wide').getByRole('button', { name: 'Showrooms', exact: true });
    await picker.click();
    await page.getByRole('option', { name: /Synthetic One/ }).click();
    await page.getByRole('option', { name: /Synthetic Two/ }).click();
    await closePicker();
    await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
    await page.locator('#sov-showrooms .ax-skel-group').waitFor({ timeout: 1200 });
    assert.equal(await showroomCard('QA1').count(), 0, 'no first-scope showroom row after Apply');
    assert.equal(await page.getByText('Vendor for QA1', { exact: true }).count(), 0, 'no first-scope vendor row after Apply');
    assert.equal(await page.getByText('RSO for QA1', { exact: true }).count(), 0, 'no first-scope RSO row after Apply');
    await showroomCard('QA2').waitFor({ timeout: 10000 });
    await listCard('sov-vendors', 'Vendor for QA2').waitFor();
    assert.equal(await showroomCard('QA1').count(), 0);
    delay = { endpoints: ['/sales/showrooms-range'], codes: 'QA2', sortBy: 'value_asc', ms: 1500 };
    const sorted = page.waitForResponse((response) => response.url().includes('showrooms-range') && response.url().includes('sortBy=value_asc'));
    /* The page's own Tools sort (the Showroom targets section has its own). */
    await page.getByRole('group', { name: 'Sales overview filters' }).getByRole('combobox', { name: 'Sort', exact: true }).click();
    await page.getByRole('option', { name: 'Sale low to high', exact: true }).click();
    assert.equal(await showroomCard('QA2').count(), 1, 'a same-scope sort keeps the loaded showroom rows while it refreshes');
    assert.equal(await page.locator('#sov-showrooms .ax-skel-group').count(), 0, 'and shows no loading frame for them');
    await sorted;
    delay = null;
    await showroomCard('QA2').waitFor();
    report.checks.push('after Apply with a 1.5 s delayed scope: loading frame and no first-scope showroom, vendor or RSO row');

    /* A showroom whose amounts are unknown reads No data, never ₹0. */
    await page.goto(dashboard('from=2026-08-01&to=2026-08-31&branches=QA3'));
    await selectedValue().filter({ hasText: 'No data' }).waitFor();
    const qa3 = showroomCard('QA3');
    assert.equal(await qa3.locator('.ax-list-figure').innerText(), 'No data');
    assert.doesNotMatch(await qa3.innerText(), /₹0(?![.,\d])/);
    assert.equal(await value('Gold plain').innerText(), 'No data', 'an unknown head amount is No data');
    await page.locator('.ax-banner-title', { hasText: /^Sync time unavailable$/ }).waitFor();
    assert.equal(await page.getByText(/^Sales data as of/).count(), 0, 'no load time is invented');
    assert.match(await page.locator('.ax-banner', { has: page.locator('.ax-banner-title', { hasText: /^Sync time unavailable$/ }) }).innerText(),
        /1 of 1 open showroom without a sync record in this window/, 'the showroom without a sync record is counted');
    report.checks.push('null-amount showroom: selected period, head and showroom card read No data');

    /* SD-23: an open showroom with no sync record is counted on the as-of line, never implied fresh. */
    syncGap = true;
    await page.goto(dashboard(pair));
    await page.locator('[data-sync-gap]').waitFor();
    assert.equal(await page.locator('[data-sync-gap]').innerText(), '1 of 2 open showrooms without a sync record in this window');
    assert.match(await page.locator('[data-sales-completeness]').innerText(), /^Sales data as of 14-Sep-2026 06:12 IST/);
    syncGap = false;
    report.checks.push('sync gap: "1 of 2 open showrooms without a sync record in this window" beside the as-of time');

    /* SD-05: a failed targets read says so in the section, with its own retry that recovers it;
       the page banner carries the retry the target figures point at ("retry above"). */
    failTargets = true;
    await page.goto(dashboard(pair));
    const targetsRetry = page.locator('#sov-showroom-targets').getByRole('button', { name: 'Retry showroom targets', exact: true });
    await targetsRetry.waitFor();
    assert.match(await page.locator('#sov-showroom-targets').innerText(), /Showroom targets could not load/);
    assert.equal(await page.locator('#sov-showroom-targets').getByRole('group', { name: 'Selection total' }).count(), 0, 'no figures beside the failure');
    const targetsBanner = page.locator('.ax-banner', { has: page.locator('.ax-banner-title', { hasText: /^Targets could not load$/ }) });
    assert.equal(await targetsBanner.getByRole('button', { name: 'Retry targets', exact: true }).count(), 1, 'the retry above the target figures');
    assert.match(await page.locator('#sov-kitty [data-kitty="linked"]').innerText(), /retry above/);
    failTargets = false;
    const targetReads = report.requests.filter((request) => request.endpoint === '/targets/dashboard').length;
    await targetsRetry.click();
    await page.locator('#sov-showroom-targets').getByRole('group', { name: 'Selection total' }).waitFor();
    assert.equal(report.requests.filter((request) => request.endpoint === '/targets/dashboard').length, targetReads + 1, 'one re-read');
    assert.equal(await targetsBanner.count(), 0, 'the page banner goes once targets load');
    report.checks.push('targets 503: the section says so with Retry showroom targets (one re-read recovers it); the page banner has Retry targets');

    /* A multi-month range: no month-on-month percentage, the reason stated; targets for the end month. */
    await page.goto(dashboard('from=2026-04-01&to=2026-08-31&branches=QA1,QA2'));
    await selectedValue().filter({ hasText: '₹1.5K' }).waitFor();
    await page.locator('#sov-compare [data-comparison="mom"]').waitFor();
    assert.equal(await page.locator('#sov-compare [data-comparison="mom"] .ax-stat-value').innerText(), 'Not comparable');
    assert.match(await page.locator('#sov-compare [data-comparison="mom"]').innerText(), /month or longer, so it would overlap last month/);
    assert.equal(report.requests.findLast((request) => request.endpoint === '/targets/dashboard').query.month, '2026-08');
    assert.match(await page.locator('#sov-targets .ax-section-title').innerText(), /Aug 2026/);
    /* SD-18: a multi-month range says the targets cover only its end month. */
    assert.match(await page.getByTestId('target-window-note').innerText(), /spans more than one month\. Targets and Kitty cover only Aug 2026, the month of the end date/);
    assert.match(await page.locator('#sov-targets .ax-section-sub').first().innerText(), /Targets · Aug 2026 \(whole month\) · actuals 01-Aug-2026 – 31-Aug-2026 · IST/);
    report.checks.push('multi-month range: vs last month Not comparable with its reason; targets limited to the end month');

    /* Same numbers as the Main Dashboard for identical stubs. */
    await page.goto(dashboard(pair));
    await selectedValue().filter({ hasText: '₹' }).waitFor();
    const salesValue = await selectedValue().innerText();
    await caption('Total sales').filter({ hasText: /% of ₹400 target/ }).waitFor();
    const salesAchievement = /([\d.]+%) of ₹400 target/.exec(await caption('Total sales').innerText())?.[1];
    assert.equal(salesValue, '₹1.5K');
    assert.equal(salesAchievement, '87.5%');
    await page.goto(`${base}/dashboard?${pair}`);
    await page.waitForFunction(([amount, pct]) => document.body.innerText.includes(amount) && document.body.innerText.includes(pct),
        [salesValue, salesAchievement], { timeout: 45000 });
    report.checks.push(`Main Dashboard shows the same selected-period value (${salesValue}) and overall sale achievement (${salesAchievement})`);

    assert.deepEqual(report.errors, []);
    report.gaps = Object.fromEntries(gaps);
    assert.deepEqual([...gaps.keys()], [],
        `Sales reporting behaviour the pre-batch-18 pages had and the approved ones do not (owner decision needed):\n - ${[...gaps.entries()].map(([k, v]) => `${k} [${v}]`).join('\n - ')}`);
} catch (error) {
    report.failure = error.stack || error.message;
    report.gaps = Object.fromEntries(gaps);
    report.body = await page?.locator('body').innerText().catch(() => null);
    await page?.screenshot({ path: path.join(output, 'sales-reporting-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'sales-reporting-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ viewports: report.viewports, dashboardViewports: report.dashboardViewports, checks: report.checks, errors: report.errors }));
