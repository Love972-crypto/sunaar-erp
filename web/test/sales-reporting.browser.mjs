/* Sales reporting browser fixture. Synthetic data only; every /api request is
 * answered by the route handler below and every off-origin request is aborted.
 *
 * Part 1 — the isolated filter fixture (test/fixtures/sales-reporting.html):
 *   draft vs applied scope, reload/back, invalid dates, and the closed
 *   showroom control's tooltips for a long single name and "N selected".
 * Part 2 — the real /sales/dashboard route (W4-02):
 *   /targets/dashboard carries the applied `to` month and branchCodes;
 *   "Target not set" and "Not available" stay distinct; Kitty card and detail;
 *   the LM card shows the same-showroom pair with the all-selected secondary;
 *   the headline delta names its basis; freshness; unclassified, weights and
 *   the Antique / PJWS label; a signed daily line with a labelled gap; a
 *   null-amount showroom reads No data; a multi-month range hides "vs LM";
 *   after Apply with a 1.5 s delayed second scope no first-scope row is shown
 *   and the table shows its loading frame, while a same-scope sort keeps rows;
 *   and the Main Dashboard shows the same selected-period value and overall
 *   achievement for identical stubs.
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
    for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/test/fixtures/sales-reporting.html?from=2026-08-01&to=2026-08-31&section=vendors`);
        const mobile = page.getByRole('button', { name: /Report filters/ });
        if (await mobile.isVisible()) await mobile.click();
        const picker = page.getByRole('combobox', { name: 'Showrooms', exact: true });
        await picker.click();
        await page.getByRole('option', { name: /Synthetic One/ }).click();
        await page.getByRole('option', { name: /Synthetic Two With/ }).click();
        await picker.press('Escape');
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
        if (await mobile.isVisible()) await mobile.click();
        const dateFrom = page.locator('input[type="date"][aria-label="From"]:visible');
        await dateFrom.fill('');
        await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
        await page.getByRole('alert').filter({ hasText: 'Choose a valid start date.' }).waitFor();
        const invalidDate = page.locator('[data-date-field="from"] [role="button"]:visible');
        assert.equal(await invalidDate.getAttribute('aria-invalid'), 'true');
        await page.waitForFunction(() => document.activeElement?.getAttribute('aria-invalid') === 'true');
        assert.match(await invalidDate.evaluate(field => document.getElementById(field.getAttribute('aria-describedby'))?.textContent || ''), /Choose a valid start date/);
        assert.equal(await dateFrom.getAttribute('aria-describedby'), await invalidDate.getAttribute('aria-describedby'));
        if (width < COMPACT_BREAKPOINT) assert.equal(await page.getByRole('dialog', { name: 'Report filters' }).isVisible(), true, 'Invalid range keeps drawer open');
        assert.equal((await applied()).from, '2026-08-01');
        await dateFrom.fill('2026-08-02');
        await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
        await page.waitForFunction(() => JSON.parse(document.querySelector('[data-testid="applied"]').textContent).from === '2026-08-02');
        report.viewports.push(width);
    }
    /* DASH-21: the closed control truncates, so its tooltip carries the full selection. */
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/test/fixtures/sales-reporting.html?from=2026-08-01&to=2026-08-31`);
        const mobile = page.getByRole('button', { name: /Report filters/ });
        if (await mobile.isVisible()) await mobile.click();
        const picker = page.getByRole('combobox', { name: 'Showrooms', exact: true });
        await picker.click();
        await page.getByRole('option', { name: /Synthetic Four Carrying/ }).click();
        await picker.press('Escape');
        const shown = picker.locator('.ss-val');
        assert.equal(await shown.getAttribute('title'), LONG_LABEL, `${width}: single selected label tooltip`);
        assert.equal(await shown.textContent(), LONG_LABEL);
        await noOverflow(`long showroom label ${width}`);
        await picker.click();
        await page.getByRole('option', { name: /Synthetic One/ }).click();
        await picker.press('Escape');
        assert.equal(await shown.textContent(), '2 selected');
        const listed = await shown.getAttribute('title');
        assert.ok(listed.includes('Synthetic One · QA1') && listed.includes(LONG_LABEL), `${width}: N selected tooltip lists every label: ${listed}`);
        await noOverflow(`multi showroom label ${width}`);
    }
    report.checks.push('draft vs applied filters at 8 widths', 'closed showroom control tooltips for a 90-character name and N selected');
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
    const kpi = (label) => page.locator('.kpi').filter({ hasText: label });
    const selectedValue = () => kpi('Selected period · Net sale').locator('.kpi__value');
    const section = page.locator('.showroom-performance');
    const pair = 'from=2026-08-01&to=2026-08-31&branches=QA1,QA2';
    /* Freshness is a status chip in the shared reporting filters. */
    const freshnessChip = () => page.locator('.sales-reporting-filters__chip').filter({ hasText: /Sales data as of|Sync time unavailable/ });

    for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(dashboard(pair));
        await page.getByRole('group', { name: 'Selection total' }).waitFor();
        await selectedValue().filter({ hasText: '₹1.5k' }).waitFor();
        await section.getByText('QA2 · Synthetic Two', { exact: true }).filter({ visible: true }).waitFor();
        await page.locator('#sov-daily svg[role="img"]').waitFor();
        await page.evaluate(() => document.fonts.ready);
        await noOverflow(`sales dashboard ${width}`);
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `sales-dashboard-${width}.png`), fullPage: true });
        report.dashboardViewports.push(width);
    }
    report.checks.push('Sales Dashboard renders targets, KPIs, registers and trend with no body overflow at 8 widths');

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(dashboard(pair));
    await page.getByRole('group', { name: 'Selection total' }).waitFor();

    /* Targets: the applied `to` month and showrooms, the same service as Main. */
    const targetRequest = report.requests.findLast((request) => request.endpoint === '/targets/dashboard');
    assert.equal(targetRequest.query.month, '2026-08');
    assert.equal(targetRequest.query.branchCodes, 'QA1,QA2');
    /* OB-26 (owner batch 13, DESIGN-R2-G1-FU10): the TargetHeadKpi strip is now
       the SAME Sales-by-head grid the Main Dashboard shows, so a head's amount
       is the observed sale value and its target rides under it as the shared
       HeadTarget line. The rules pinned here are unchanged: the achievement is
       total actual over total base-tier target (never an average), and "Target
       not set" (no saved target) stays distinct from "Not available" (a saved
       target with nothing to divide). */
    const totalHead = page.locator('#sov-targets [data-head-col="total"]');
    const totalTarget = totalHead.locator('.dbx-headcol__target');
    await totalTarget.locator('.dbx-pct').waitFor();
    assert.match(await totalTarget.innerText(), /87\.5% of ₹400/i, 'total actual / total base target, not an average');
    assert.match(await totalTarget.getAttribute('title'), /₹350 ÷ ₹400 base-tier target/i,
        'and the rupees behind the percentage');
    assert.match(await page.locator('#sov-targets [data-head-col="diamond-jewellery"] .dbx-headcol__target').innerText(),
        /Target not set/i);
    const antiqueTarget = page.locator('#sov-targets [data-head-col="pjws"] .dbx-headcol__target');
    const antique = await antiqueTarget.innerText();
    assert.match(antique, /Not available/i);
    assert.equal(await antiqueTarget.getAttribute('title'), 'No showroom has both a positive target and actual records');
    assert.doesNotMatch(antique, /Target not set/i, 'A saved zero target is not "Target not set"');
    /* Gold plain and Others have no target head at all: no invented targets. */
    for (const slug of ['gold-plain', 'others']) {
        assert.match(await page.locator(`#sov-targets [data-head-col="${slug}"] .dbx-headcol__target`).innerText(),
            /Target not set/i, `${slug} has no target head`);
    }
    await page.getByRole('button', { name: 'Show QA1 target and Kitty breakdown' }).click();
    const qa1 = page.getByRole('region', { name: 'QA1 target and Kitty breakdown details' });
    await qa1.waitFor();
    const qa1Heads = qa1.locator('.showroom-target-table__head');
    assert.match(await qa1Heads.nth(1).innerText(), /Target not set/i);
    assert.match(await qa1Heads.nth(2).innerText(), /Not available/i);
    assert.doesNotMatch(await qa1Heads.nth(2).innerText(), /Target not set/i);
    report.checks.push('targets request carries month 2026-08 and branchCodes QA1,QA2; Target not set and Not available stay distinct');

    /* Kitty: gross new value headline, detail, never part of sales or Today. */
    const kittySection = page.locator('section.sov-card', { has: page.locator('#sov-kitty') });
    const kittyCard = page.locator('#sov-kitty [data-kitty="gross"]');
    await kittyCard.waitFor();
    assert.equal(await kittyCard.locator('.kpi__value').innerText(), '₹40');
    assert.match(await kittyCard.innerText(), /Gross new Kitty value/i);
    assert.match(await kittyCard.innerText(), /75\.0% of ₹40 target/i);
    assert.match(await kittyCard.locator('.dbx-headcol__target').getAttribute('title'),
        /₹30 ÷ ₹40 base-tier target/i, 'the rupees behind the Kitty achievement');
    const sectionText = await kittySection.innerText();
    assert.match(sectionText, /Kitty · Aug 2026/i, 'the section names the month it covers');
    assert.match(sectionText, /Not added to Total Sales/i);
    assert.match(sectionText, /reported beside invoice sales, never inside them/i);
    const kittyBody = await page.locator('#sov-kitty').innerText();
    for (const expected of [/Kitty synced 14-Sep-2026 06:30 IST/i, /New accounts opened\s*4/i,
        /Collection · collection_value\s*₹55/i, /Linked invoice sales\s*Source not configured/i])
        assert.match(kittyBody, expected);
    /* Pre-matured and net keep their JewelDB source names, behind the ONE
       disclosure the shared card uses at every width (OB-26). */
    const deskDisclosure = page.locator('#sov-kitty .dbx-disclosure');
    assert.equal((await deskDisclosure.innerText()).trim(), 'Show Kitty source fields');
    assert.equal(await page.locator('#sov-kitty #dbx-kitty-source').isVisible(), false);
    await deskDisclosure.click();
    await page.locator('#sov-kitty #dbx-kitty-source').waitFor();
    const deskSource = await page.locator('#sov-kitty #dbx-kitty-source').innerText();
    for (const expected of [/Pre-matured accounts · pre_acc_total\s*1/i, /Pre-matured · pre_value_total\s*₹12/i,
        /Net · net_value_total\s*₹28/i, /Amounts as recorded in JewelDB · meaning not yet confirmed/i])
        assert.match(deskSource, expected);
    /* U216: the unconfirmed amount fields read as the JewelDB source values. */
    for (const field of ['pre_value_total', 'net_value_total']) {
        const title = await page.locator('#sov-kitty .mobile-data-card__row').filter({ hasText: field }).locator('dd span').first().getAttribute('title');
        assert.match(title, new RegExp(`${field} as recorded in JewelDB`), `${field}: value title names the JewelDB source`);
    }
    assert.match(await page.locator('#sov-kitty [data-kitty="collections"] .kpi__value span').getAttribute('title'),
        /collection_value as recorded in JewelDB/, 'collection_value: value title names the JewelDB source');
    assert.doesNotMatch(await kpi('Today · IST').innerText(), /kitty/i, 'Today carries no Kitty value');
    report.checks.push('Kitty card and detail: gross new value, target, fields under source names, not in Total Sales, sync time');

    /* DESIGN-R2-G1-FU11 / D-Main-Dashboard-mobile-39-6 / OB-26: at 1440 the four
       shared Kitty cards; on a phone the SAME single .dbx-kitty-card the Main
       Dashboard shows, the source fields behind the same disclosure. */
    const kittyCards = page.locator('#sov-kitty .mobile-data-card:visible');
    assert.equal(await page.locator('#sov-kitty .dbx-kitty-kpi').count(), 4, 'four Kitty cards at 1440');
    assert.equal(await page.locator('#sov-kitty .dbx-kitty-card').count(), 0, 'and no phone Kitty card on the desktop shape');

    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(dashboard(pair));
    await page.locator('#sov-kitty .dbx-kitty-card').waitFor();
    assert.equal(await kittyCards.count(), 1, 'exactly ONE Kitty card at 390 before the disclosure is opened');
    const phoneKitty = await page.locator('#sov-kitty .dbx-kitty-card').innerText();
    for (const expected of [/Gross new Kitty value/i, /₹40/, /75\.0% of ₹40 base-tier target/i,
        /New accounts opened\s*4/i, /Collection · collection_value\s*₹55/i,
        /Linked invoice sales\s*Source not configured/i, /Showrooms with Kitty records\s*No data/i])
        assert.match(phoneKitty, expected);
    /* The payload reports no showroom counts, so the card says so — never 0. */
    assert.doesNotMatch(phoneKitty, /₹\s*0\b|\b0 of \d+\b|Redeemed into bills/,
        'no zero stands in for missing data and no unconfirmed meaning is stated');
    /* The provenance chip reads the same at both widths; since OB-26 the "not
       added to Total Sales" statement is the section's own chip, so it is read
       from the section rather than from a paragraph inside the card. */
    const phoneSection = await page.locator('#sov-kitty').innerText();
    assert.match(await kittySection.innerText(), /Not added to Total Sales/i);
    assert.match(phoneSection, /Kitty synced 14-Sep-2026 06:30 IST/i);
    /* The source fields are behind the disclosure, closed, and open on click. */
    assert.equal(await page.locator('#sov-kitty #dbx-kitty-source').isVisible(), false,
        'pre-matured and net stay behind the disclosure on a phone');
    const phoneDisclosure = page.locator('#sov-kitty .dbx-disclosure');
    assert.equal((await phoneDisclosure.innerText()).trim(), 'More Kitty fields');
    assert.equal(await phoneDisclosure.getAttribute('aria-expanded'), 'false');
    await phoneDisclosure.click();
    await page.locator('#sov-kitty #dbx-kitty-source').waitFor();
    const opened = await page.locator('#sov-kitty #dbx-kitty-source').innerText();
    for (const expected of [/pre_value_total\s*₹12/i, /pre_acc_total\s*1/i, /net_value_total\s*₹28/i, /net_acc_total\s*No data/i])
        assert.match(opened, expected);
    assert.doesNotMatch(opened, /Showrooms with Kitty records/, 'the showroom count is not repeated inside the disclosure');
    assert.equal(await phoneDisclosure.getAttribute('aria-expanded'), 'true');
    assert.equal((await phoneDisclosure.innerText()).trim(), 'Hide Kitty source fields');
    await page.screenshot({ path: path.join(output, 'sales-dashboard-kitty-390.png'), fullPage: true });
    report.checks.push('Sales Dashboard Kitty: ONE phone card at 390 with the gross-new headline, four fields and the source-field disclosure; four cards at 1440');

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(dashboard(pair));
    await page.getByRole('group', { name: 'Selection total' }).waitFor();

    /* Comparable pair (DASH-07) and the delta basis. */
    const lm = page.locator('[data-comparison="mom"]');
    assert.equal(await lm.locator('.kpi__value').innerText(), '₹600');
    const lmText = await lm.innerText();
    assert.match(lmText, /Same 2 showrooms/i);
    assert.match(lmText, /current ₹900/i);
    assert.match(lmText, /All selected showrooms ₹1k/i);
    assert.match(await lm.locator('[data-comparison-all]').getAttribute('title'), /₹1,000/);
    const lmDelta = kpi('Selected period · Net sale').locator('.kpi-delta').filter({ hasText: 'vs LM' });
    assert.equal(await lmDelta.count(), 1);
    const basis = await lmDelta.getAttribute('title');
    assert.ok(basis.includes('(₹900 − ₹600) ÷ ₹600') && basis.includes('2 showrooms observed in both windows')
        && basis.includes('01-Jul-2026 – 31-Jul-2026'), `delta basis: ${basis}`);
    assert.doesNotMatch(await page.locator('.sov-kpis').first().innerText(), /999|888/, 'Raw all-selected growth never headlines');
    assert.equal(await kpi('Return ratio').locator('.kpi__value').innerText(), '6.3%');
    assert.match(await kpi('Return ratio').innerText(), /Return value ÷ gross sale value/i);
    await freshnessChip().filter({ hasText: 'Sales data as of' }).waitFor();
    assert.equal((await freshnessChip().textContent()).trim(), 'Sales data as of 14-Sep-2026 06:12 IST');
    report.checks.push('LM card ₹600 · Same 2 showrooms · all selected ₹1,000; delta title states (₹900 − ₹600) ÷ ₹600; freshness in IST');

    /* Category mix from pulse: five buckets (U154), Antique / PJWS, weights,
       and Unclassified as its own visible cell, never folded into Others. */
    const cells = page.locator('#sov-cats .sales-cat-grid__cell');
    assert.equal(await cells.count(), 5);
    assert.deepEqual(await cells.evaluateAll((nodes) => nodes.map((node) => node.dataset.bucket)),
        ['gold-plain', 'diamond-jewellery', 'pjws', 'others', 'unclassified']);
    assert.match(await cells.nth(0).innerText(), /12\.5 g/);
    assert.match(await cells.nth(1).innerText(), /1\.25 ct/);
    const pjws = await cells.nth(2).innerText();
    assert.match(pjws, /Antique \/ PJWS/i);
    assert.match(pjws, /3 g/);
    const others = await cells.nth(3).innerText();
    assert.match(others, /Others.*₹50/is, 'Others is mapped Others only');
    assert.doesNotMatch(others, /Includes .* unclassified/i, 'no disclosure note once Unclassified has its own cell');
    assert.match(others, /No weight data/i);
    const unclassified = await cells.nth(4).innerText();
    assert.match(unclassified, /Unclassified.*₹100.*2 source lines.*0\.5 g/is);
    assert.match(unclassified, /No main category mapped · counted in the total, never dropped/i);
    const rupees = (text) => Number(String(text).replace(/[^\d.-]/g, ''));
    const cellValues = await page.locator('#sov-cats .sales-cat-grid__cell-value').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('title')));
    const gridTotal = await page.locator('#sov-cats .sales-cat-grid__total-value').getAttribute('title');
    assert.equal(cellValues.reduce((sum, value) => sum + rupees(value), 0), rupees(gridTotal), `five cells sum to the total: ${cellValues.join(' + ')} = ${gridTotal}`);
    assert.equal(rupees(gridTotal), 1500);
    report.checks.push('category mix: five buckets summing to the ₹1,500 total; Unclassified ₹100 its own cell; Others mapped only; Antique / PJWS label, grams and carats, No weight data');

    /* Daily trend: signed baseline and a labelled gap. */
    const daily = page.locator('#sov-daily');
    await daily.locator('svg[role="img"]').waitFor();
    assert.match(await daily.locator('li[data-missing]').first().textContent(), /02-Aug-2026: No records/);
    assert.equal(await daily.locator('[data-missing-point="2026-08-02"]').count(), 1);
    const negativeLabel = await daily.locator('circle[aria-label^="01-Aug-2026"]').getAttribute('aria-label');
    assert.ok(negativeLabel.includes('-₹200'), `negative day label: ${negativeLabel}`);
    const geometry = await daily.evaluate((element) => ({
        base: Number(element.querySelector('line[data-zero-baseline]').getAttribute('y1')),
        negative: Number(element.querySelector('circle[aria-label^="01-Aug-2026"]').getAttribute('cy')),
        positive: Number(element.querySelector('circle[aria-label^="03-Aug-2026"]').getAttribute('cy')),
    }));
    assert.ok(geometry.negative > geometry.base && geometry.positive < geometry.base, `signed geometry: ${JSON.stringify(geometry)}`);
    report.checks.push('daily trend: negative day below the zero baseline labelled -₹200; missing day labelled No records');

    /* DASH-14: a delayed second scope never shows first-scope rows. */
    await page.goto(dashboard('from=2026-08-01&to=2026-08-31&branches=QA1'));
    await section.getByText('QA1 · Synthetic One', { exact: true }).filter({ visible: true }).waitFor();
    await page.getByText('Vendor for QA1', { exact: true }).waitFor();
    await page.getByText('RSO for QA1', { exact: true }).waitFor();
    delay = { endpoints: ['/sales/showrooms-range', '/sales/vendors', '/sales/rsos'], codes: 'QA2', ms: 1500 };
    const picker = page.getByRole('combobox', { name: 'Showrooms', exact: true });
    await picker.click();
    await page.getByRole('option', { name: /Synthetic One/ }).click();
    await page.getByRole('option', { name: /Synthetic Two/ }).click();
    await picker.press('Escape');
    await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
    await section.locator('.app-data-table.is-loading').waitFor({ timeout: 1200 });
    assert.equal(await section.getByText('QA1 · Synthetic One', { exact: true }).count(), 0, 'no first-scope showroom row after Apply');
    assert.equal(await page.getByText('Vendor for QA1', { exact: true }).count(), 0, 'no first-scope vendor row after Apply');
    assert.equal(await page.getByText('RSO for QA1', { exact: true }).count(), 0, 'no first-scope RSO row after Apply');
    await section.getByText('QA2 · Synthetic Two', { exact: true }).filter({ visible: true }).waitFor({ timeout: 10000 });
    await page.getByText('Vendor for QA2', { exact: true }).waitFor();
    assert.equal(await section.getByText('QA1 · Synthetic One', { exact: true }).count(), 0);
    delay = { endpoints: ['/sales/showrooms-range'], codes: 'QA2', sortBy: 'value_asc', ms: 1500 };
    const sorted = page.waitForResponse((response) => response.url().includes('showrooms-range') && response.url().includes('sortBy=value_asc'));
    await section.getByRole('combobox', { name: 'Sort showroom performance' }).click();
    await page.getByRole('option', { name: 'Lowest value', exact: true }).click();
    await section.locator('.app-data-table.is-refreshing').waitFor({ timeout: 1200 });
    assert.equal(await section.getByText('QA2 · Synthetic Two', { exact: true }).filter({ visible: true }).count(), 1, 'a same-scope sort keeps the loaded rows');
    await sorted;
    delay = null;
    report.checks.push('after Apply with a 1.5 s delayed scope: loading frame and no first-scope showroom, vendor or RSO row; same-scope sort keeps rows while refreshing');

    /* A showroom whose amounts are unknown reads No data, never ₹0. */
    await page.goto(dashboard('from=2026-08-01&to=2026-08-31&branches=QA3'));
    await section.getByText('QA3 · Synthetic Three', { exact: true }).filter({ visible: true }).waitFor();
    await selectedValue().filter({ hasText: 'No data' }).waitFor();
    assert.match(await page.locator('#sov-cats .sales-cat-grid__cell').first().innerText(), /No data/);
    const qa3Row = await section.getByRole('row').filter({ hasText: 'QA3 · Synthetic Three' }).innerText();
    assert.match(qa3Row, /No data/);
    assert.doesNotMatch(qa3Row, /₹0(?![.,\d])/);
    await freshnessChip().filter({ hasText: 'Sync time unavailable' }).waitFor();
    report.checks.push('null-amount showroom: selected period, category and showroom row read No data; freshness reads Sync time unavailable');

    /* A multi-month range: no "vs LM" pill, explicit notes. */
    await page.goto(dashboard('from=2026-04-01&to=2026-08-31&branches=QA1,QA2'));
    await selectedValue().filter({ hasText: '₹1.5k' }).waitFor();
    await page.getByRole('group', { name: 'Selection total' }).waitFor();
    assert.equal(await page.locator('.kpi-delta').filter({ hasText: 'vs LM' }).count(), 0);
    assert.match(await kpi('Selected period · Net sale').innerText(), /Comparison unavailable for multi-month ranges/i);
    assert.equal(await page.locator('[data-comparison="mom"] .kpi__value').innerText(), 'Not available');
    assert.match(await page.getByTestId('target-window-note').innerText(), /spans more than one month/);
    assert.equal(report.requests.findLast((request) => request.endpoint === '/targets/dashboard').query.month, '2026-08');
    report.checks.push('multi-month range: no vs LM pill, Comparison unavailable note, targets limited to the end month');

    /* Same numbers as the Main Dashboard for identical stubs. */
    await page.goto(dashboard(pair));
    await selectedValue().filter({ hasText: '₹' }).waitFor();
    const salesValue = await selectedValue().innerText();
    const summary = await page.getByRole('group', { name: 'Selection total' }).innerText();
    const salesAchievement = /Sale achievement\s*([\d.]+%)/i.exec(summary)?.[1];
    assert.equal(salesValue, '₹1.5k');
    assert.equal(salesAchievement, '87.5%');
    await page.goto(`${base}/dashboard?${pair}`);
    await page.waitForFunction(([value, pct]) => document.body.innerText.includes(value) && document.body.innerText.includes(pct),
        [salesValue, salesAchievement], { timeout: 45000 });
    report.checks.push(`Main Dashboard shows the same selected-period value (${salesValue}) and overall sale achievement (${salesAchievement})`);

    assert.deepEqual(report.errors, []);
} catch (error) {
    report.failure = error.stack || error.message;
    report.body = await page?.locator('body').innerText().catch(() => null);
    await page?.screenshot({ path: path.join(output, 'sales-reporting-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'sales-reporting-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ viewports: report.viewports, dashboardViewports: report.dashboardViewports, checks: report.checks, errors: report.errors }));
