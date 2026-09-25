import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { sweepPhoneLayout } from './helpers/mobile-probe.mjs';

/* Main Dashboard against the approved design canvas, round 3 (DESIGN-R3-G1,
   20-Sep-2026). Synthetic data only; every /api call is stubbed. The only write
   allowed is the realtime ticket POST (answerLiveEvents); any other write fails
   the run. The source twin (props, classes and tokens read as text) is
   web/test/design-r3-g1.test.mjs.

   Covers, as rendered:
   - D-Main-Dashboard-desktop-1-10  the filter CARD: Apply, an icon-only Refresh
     ("Refresh figures") and Export XLSX on one row; the applied line names the
     preset and the authorized count; the as-of chip is ice-blue provenance and
     names today's feed; no second "without a sync record" chip.
   - D-Main-Dashboard-mobile-39-11  ONE coverage warning note stating the
     showrooms without records, and the phone showroom card stating "not
     counted as zero" visibly instead of only in a title. PREMISE UPDATED
     21-Sep-2026 (OWNER_DECISIONS_2026-09-14.md batch 10, the eleven small
     visual choices): the note speaks for the APPLIED FILTER WINDOW, so its
     counts and the window it names both come from the applied-range pulse
     read, and a one-day range must move BOTH — it used to be pinned to the
     target month and to move for neither. The sync-gap chip is then dropped
     as a repeat, because it states the same applied-range gap.
   - D-Main-Dashboard-desktop-1-7 / -mobile-39-14  the showroom search and sort
     bar is static (it does not stick over the rows while the column header
     scrolls away) and sits on the Pearl surface; on a phone search and sort
     share one row inside ~80px.
   - D-Main-Dashboard-mobile-39-9  a headline that is a reason, not a figure,
     renders as quiet muted text, not the bold KPI figure.
   - D-Main-Dashboard-mobile-39-6  one Kitty card on a phone, with the source
     fields behind the disclosure, and "already counted in invoice sales" beside
     the redeemed figure when the linked source IS connected.
   - D-Main-Dashboard-desktop-1-20  Business Insights stays below Showroom
     performance for admin, as four KpiCards with the trend and ONE footnote.

   Batch-18 anvatrix Home (owner-approved): Stat tiles, <section id> with an
   h2, Banner notes, RecordList showroom cards from /sales/showrooms-range and
   a month list for the trend; phone checks run in a touch context.

   Run from the repository root against a fixture-mode Vite:
     node web/test/run-fixtures.mjs design-r3-g1 --port 5460 --evidence <dir>
   (SUNAAR_QA_NODE_MODULES must name a node_modules that holds playwright.) */
const require = createRequire(import.meta.url);
const moduleRoot = process.env.SUNAAR_QA_NODE_MODULES;
const { chromium } = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5460';
const out = evidenceDir();
clearStaleFailure(out, 'design-r3-g1-failure.png');

const NOW = new Date('2026-09-14T08:15:00Z');   // 13:45 IST on 14-Sep-2026
const TODAY = '2026-09-14';
const report = { fixtureOnly: true, base, checks: [], writes: [], errors: [], requests: [], measurements: {} };
const USER = { id: 999999, full_name: 'QA Fixture', role: 'super_admin', role_display: 'Super Admin', account_type: 'admin', emp_code: '900001' };
const state = { user: USER, salesObserved: true, linkedKitty: false };

/* ── synthetic payloads ──────────────────────────────────────────────── */
const head = (actual, target) => ({
    actual, target, base_target: target, base_tier: target == null ? null : 1,
    achievement_pct: actual != null && target > 0 ? Math.round((actual / target) * 1000) / 10 : null,
    state: target == null ? 'not-set' : 'set', is_ratio: false, param: null, pending: false, active_tier: target == null ? null : 1,
    tiers: target == null ? [] : [{ tier: 1, target, is_ratio: false, param: null }], actual_unit: 'INR', target_unit: 'INR',
});
const kitty = (gross) => ({
    grossNewValue: gross, newAccounts: gross == null ? null : 4, preMaturedValue: gross == null ? null : 7, preMaturedAccounts: gross == null ? null : 1,
    netValue: gross == null ? null : 11, netAccounts: gross == null ? null : 2, collectionValue: gross == null ? null : 90,
    observed: gross != null, status: { kitty: 'ok', collection: 'ok' },
    linkedInvoiceSales: { available: false, reason: 'source_not_configured' },
});
const STORES = [
    { branch_id: 1, branch_code: 'QA1', branch_name: 'Synthetic Showroom One', active_since: '2024-04-01', coverage_state: 'data_present', coverage: true,
        scope: 'showroom_total', heads: { sale: head(300, 600), diamond: head(80, 200), antique: head(40, 100), kitty: head(30, 60) },
        category_buckets: { gold_plain: 170, diamond: 80, pjws: 40, others: 8, unclassified: 2 }, kitty: kitty(30) },
    { branch_id: 2, branch_code: 'QA2', branch_name: 'Synthetic Showroom Two', active_since: '2026-09-02', coverage_state: 'data_present', coverage: true,
        scope: 'showroom_total', heads: { sale: head(200, 400), diamond: head(50, 100), antique: head(20, 50), kitty: head(20, 40) },
        category_buckets: { gold_plain: 125, diamond: 50, pjws: 20, others: 5, unclassified: 0 }, kitty: kitty(20) },
    /* The showroom the coverage note must name: a saved target, no records. */
    { branch_id: 3, branch_code: 'QA3', branch_name: 'Synthetic Showroom Three', active_since: '2024-04-01', coverage_state: 'missing', coverage: false,
        scope: 'showroom_total', heads: { sale: head(null, 500), diamond: head(null, null), antique: head(null, null), kitty: head(null, null) },
        category_buckets: null, kitty: kitty(null) },
    { branch_id: 4, branch_code: 'QA4', branch_name: 'Synthetic Showroom Four', active_since: '2026-10-01', coverage_state: 'not_open', coverage: false,
        scope: 'showroom_total', heads: { sale: head(null, null), diamond: head(null, null), antique: head(null, null), kitty: head(null, null) },
        category_buckets: null, kitty: kitty(null) },
];
const BUCKETS = [
    { slug: 'gold-plain', value: 3020, pieces: 30, pct: 62.1, net_weight_g: 262.61 },
    { slug: 'diamond-jewellery', value: 1220, pieces: 10, pct: 25.1, dmd_carat: 3.19 },
    { slug: 'pjws', value: 473, pieces: 5, pct: 9.7, net_weight_g: 52.54 },
    { slug: 'others', value: 148, pieces: 2, pct: 3.0 },
    { slug: 'unclassified', value: 5, pieces: 1, pct: 0.1 },
];
const pad = n => String(n).padStart(2, '0');
const shiftMonths = (ymd, months) => {
    const [year, month, day] = ymd.split('-').map(Number);
    const first = new Date(Date.UTC(year, month - 1 + months, 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    return `${first.getUTCFullYear()}-${pad(first.getUTCMonth() + 1)}-${pad(Math.min(day, last))}`;
};
/* Coverage: 3 open showrooms, 2 with records over the applied month range —
   the gap the note must state. A ONE-DAY applied range deliberately reports a
   DIFFERENT pulse gap (1 of 3 observed), and since the owner's 14-Sep decision
   (OWNER_DECISIONS batch 10) that is exactly what the note must follow: it
   speaks for the APPLIED FILTER WINDOW, so changing the filter must change
   both the counts and the window it names. The target month's own coverage
   (2 observed, 1 missing, codes QA3) must never reach this note. */
const oneDay = (from, to) => Boolean(from) && from === to;
const pulseFor = (from, to) => ({
    asOf: to, rangeMode: true, selection: { branchCodes: [], valid: true },
    thisMtd: {
        window: { from, to },
        coverage: oneDay(from, to)
            ? { showrooms: 4, eligibleShowrooms: 3, observedShowrooms: 1, missingShowrooms: 2, registeredShowrooms: 0, notOpenShowrooms: 1 }
            : { showrooms: 4, eligibleShowrooms: 3, observedShowrooms: 2, missingShowrooms: 1, registeredShowrooms: 0, notOpenShowrooms: 1 },
        totals: { value: 4866, pieces: 48, bills: 12, avgTicket: 405.5, rsos: 3, branches: 2, grossSaleValue: 5000, returnValue: -134, returnLines: 2, undirectedLines: 0, returnRatioPct: 2.7 },
        buckets: BUCKETS,
    },
    comparable: {},
    freshness: { lastSyncAt: '2026-09-14T00:42:00.000Z', oldestBranchSyncAt: '2026-09-14T00:42:00.000Z',
        eligibleShowrooms: 3, showroomsWithSyncRecord: oneDay(from, to) ? 1 : 2 },
});
const emptyPulseFor = (from, to) => ({
    asOf: to, rangeMode: true, selection: { branchCodes: [], valid: true },
    thisMtd: {
        window: { from, to },
        coverage: { showrooms: 4, eligibleShowrooms: 3, observedShowrooms: 0, missingShowrooms: 3, registeredShowrooms: 0, notOpenShowrooms: 1 },
        totals: { value: null, pieces: 0, bills: 0, avgTicket: null, rsos: 0, branches: 0 },
        buckets: [],
    },
    comparable: {},
    freshness: { lastSyncAt: '2026-09-14T00:42:00.000Z', eligibleShowrooms: 3, showroomsWithSyncRecord: 0 },
});
const dayFor = (date) => ({
    date, selection: { branchCodes: [], valid: true },
    totals: { value: 186000, pieces: 50, bills: 46, avgTicket: 4043 },
    freshness: { refreshed: true, lastSyncAt: '2026-09-14T08:05:00.000Z' },
    branchFreshness: { lastSyncAt: '2026-09-14T08:10:00.000Z', eligibleShowrooms: 3, showroomsWithSyncRecord: 2 },
});
/* The server counts `coverage` over the very `stores[]` rows it returns
   (targets.service.js): showrooms = stores.length, observedShowrooms = rows with
   records, registered / notOpen = the rows that are not eligible for the month.
   The coverage note must read its counts from here, beside the codes. */
const targetsFor = (month) => ({
    stores: structuredClone(STORES),
    storeScope: { scope: 'showroom_total', label: 'Showroom total (all RSOs)', viewerSalesScope: 'showroom_sales' },
    kittySummary: { ...kitty(50), month, showrooms: 3, observedShowrooms: 2, unattributedRows: 0,
        linkedInvoiceSales: state.linkedKitty
            ? { available: true, value: 12000, bills: 3 }
            : { available: false, reason: 'source_not_configured' } },
    kittySyncedAt: '2026-09-14T00:42:00.000Z',
    coverage: { basis: 'observed_records', completeness: 'unverified',
        showrooms: STORES.length,
        observedShowrooms: STORES.filter(row => row.coverage).length,
        registeredShowrooms: STORES.filter(row => row.coverage_state === 'registered').length,
        notOpenShowrooms: STORES.filter(row => row.coverage_state === 'not_open').length },
    rsos: [],
    selection: { branchCodes: [], valid: true },
    actualWindow: { from: `${month}-01`, to: TODAY, available: true },
});
const trend = () => ({
    months: [], rows: [],
    monthlyTotals: Array.from({ length: 13 }, (_, index) => ({ month: shiftMonths('2025-09-01', index).slice(0, 7), value: 800 + index * 50, bills: 4, pieces: 10, avgTicket: 200, coverage: true })),
    founderFlows: { available: true,
        oldGoldReceived: { status: 'ok', value: 5000, documents: 1, paymentDocuments: 2, observedShowrooms: 1, showrooms: 2, includedInTotalSales: false },
        customerIdConversion: { status: 'ok', registered: 3, converted: 2, billConverted: 1, kittyOnly: 1, conversionPct: 66.7 } },
});
/* /sales/showrooms-range rows: QA3 sent no records (No data, never ₹0). */
const mixRow = (code, name, value, bills, mix) => ({ branch_code: code, branch_name: name, coverage: true, coverage_state: 'data_present', value, bills,
    pieces: bills, avg_ticket: Math.round(value / bills), by_category: [
        { slug: 'gold-plain', value: mix[0] }, { slug: 'diamond-jewellery', value: mix[1] }, { slug: 'pjws', value: mix[2] },
        { slug: 'others', value: mix[3], unclassified: { value: mix[4], pieces: mix[4] ? 1 : 0 } }] });
const noRecords = (code, name, coverageState) => ({ branch_code: code, branch_name: name, coverage: false, coverage_state: coverageState, value: null, bills: null,
    pieces: null, avg_ticket: null, by_category: ['gold-plain', 'diamond-jewellery', 'pjws', 'others'].map(slug => ({ slug, value: null })) });
const showroomsRange = () => ({ total: 4, page: 1, perPage: 50, pages: 1, rows: [
    mixRow('QA1', 'Synthetic Showroom One', 300, 5, [170, 80, 40, 10, 2]),
    mixRow('QA2', 'Synthetic Showroom Two', 200, 4, [125, 50, 20, 5, 0]),
    noRecords('QA3', 'Synthetic Showroom Three', 'missing'),
    noRecords('QA4', 'Synthetic Showroom Four', 'not_open')] });
const check = name => { report.checks.push(name); };
/* innerText follows text-transform (uppercase labels), so matches ignore case. */
const match = (actual, pattern, message) => assert.match(actual, new RegExp(pattern.source, `${pattern.flags.replace('i', '')}i`), message);

/* ── browser ─────────────────────────────────────────────────────────── */
await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' }).catch(() => chromium.launch({ headless: true }));
let page;
try {
    await fs.mkdir(out, { recursive: true });
    const handleRoute = async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== new URL(base).origin) return route.abort();
        if (!url.pathname.startsWith('/api/')) return route.continue();
        const live = answerLiveEvents(route);
        if (live) return live;
        if (request.method() !== 'GET') {
            report.writes.push(`${request.method()} ${url.pathname}`);
            return route.fulfill({ status: 405, json: { message: 'Fixture is read-only' } });
        }
        const endpoint = url.pathname.slice(4);
        const from = url.searchParams.get('from');
        const to = url.searchParams.get('to');
        report.requests.push({ endpoint, from, to });
        let data = { rows: [], data: [], items: [], pagination: { page: 1, perPage: 15, total: 0, pages: 0 } };
        if (endpoint === '/auth/me') data = { user: state.user };
        if (endpoint === '/sales/reporting-roster') {
            data = { roster: STORES.map(row => ({ id: row.branch_id, code: row.branch_code, name: row.branch_name, active_since: row.active_since, selected: true })),
                selection: { branchCodes: [], valid: true } };
        }
        if (endpoint === '/sales/pulse') data = state.salesObserved ? pulseFor(from, to) : emptyPulseFor(from, to);
        if (endpoint === '/sales/day') data = dayFor(url.searchParams.get('date'));
        if (endpoint === '/targets/dashboard') data = targetsFor(url.searchParams.get('month'));
        if (endpoint.startsWith('/sales/branch/')) data = { totals: { value: 900, bills: 3, avgTicket: 300, coverage: true } };
        if (endpoint === '/sales/showrooms-range') data = showroomsRange();
        if (endpoint === '/sales/branches-trend') data = trend();
        /* OB-21: the founder figures on their own endpoint. */
        if (endpoint === '/sales/founder-insights') data = trend().founderFlows;
        return route.fulfill({ status: 200, json: data });
    };
    const context = await browser.newContext({ timezoneId: 'Asia/Kolkata', reducedMotion: 'reduce' });
    await context.addInitScript(saved => {
        localStorage.setItem('sunaar.token', 'isolated-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(saved));
    }, USER);
    await context.route('**/*', handleRoute);
    page = await context.newPage();
    page.setDefaultNavigationTimeout(90000);
    page.setDefaultTimeout(30000);
    page.on('pageerror', error => report.errors.push(error.message));
    page.on('dialog', dialog => { report.errors.push(`native ${dialog.type()} dialog`); dialog.dismiss(); });
    await page.clock.install({ time: NOW });

    const token = (name, property = 'color') => page.evaluate(({ name, property }) => {
        const probe = document.createElement('div');
        probe.style.setProperty(property, `var(${name})`);
        document.body.appendChild(probe);
        const value = getComputedStyle(probe).getPropertyValue(property);
        probe.remove();
        return value;
    }, { name, property });
    const styleOf = (locator, properties) => locator.evaluate((element, properties) => {
        const style = getComputedStyle(element);
        return Object.fromEntries(properties.map(property => [property, style.getPropertyValue(property)]));
    }, properties);
    const text = async locator => (await locator.innerText()).replace(/\s+/g, ' ').trim();
    const box = async locator => locator.boundingBox();
    const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
    const sectionOf = id => page.locator(`section#${id}`);
    const open = async (width, query = '') => {
        await page.setViewportSize({ width, height: 1000 });
        await page.goto(`${base}/dashboard${query}`);
        await page.locator('#dbx-periods .ax-stat-value', { hasText: /₹|No observed sales|No data/ }).first().waitFor({ state: 'attached' });
        await page.locator('#dbx-showrooms .ax-list-card, #dbx-showrooms .ax-empty').first().waitFor();
    };

    /* ── Desktop 1440 ─────────────────────────────────────────────────── */
    await open(1440);

    /* D-Main-Dashboard-desktop-1-10: the filter bar and its actions. */
    const filters = page.getByRole('group', { name: 'Home filters', exact: true });
    assert.equal(await filters.count(), 1, 'one filter bar');
    assert.equal(await filters.getByRole('button', { name: 'Apply filters' }).count(), 1, 'Apply filters');
    assert.equal(await page.getByRole('button', { name: /^Refresh/ }).count(), 1, 'one Refresh, named');
    assert.equal(await page.getByRole('button', { name: /Export XLSX/ }).count(), 1, 'Export XLSX');
    match(await text(filters.locator('.ax-appbar-count')), /^4 of 4 showrooms$/, 'the authorized showroom count');
    /* The as-of for today names today's feed. */
    match(await text(page.locator('#dbx-periods > .ax-stat').first().locator('.ax-stat-foot')), /bills received till 13:40 IST/, 'today names its feed time');
    assert.doesNotMatch(await text(page.locator('#main-content')), /without a sync record/, 'no second sync-gap chip beside the coverage note');
    /* HOME-01 (restored 25-Sep-2026): when the selected showrooms' sales
       were loaded, stated once when the latest and the oldest load agree. */
    assert.equal(await text(page.locator('[data-sales-asof]')), 'Sales data as of 14-Sep-2026 06:12 IST');
    // Retired: pre-batch-18 design (the filter CARD on --color-surface, the icon-only "Refresh figures", one action row, the "Applied: …" summary line and the ice as-of chip).
    check('desktop-1-10: filter bar with Apply, Refresh and Export, the authorized count and today\'s feed time');

    /* D-Main-Dashboard-mobile-39-11, with the owner's batch-10 window: one
       coverage note, its counts and its window from the ONE applied-range
       read. */
    const note = page.locator('.ax-banner', { hasText: 'open showrooms sent sales' });
    assert.equal(await note.count(), 1, 'exactly one coverage note');
    const noteText = '2 of 3 open showrooms sent sales in 01-Sep-2026 – 14-Sep-2026 · IST. 1 showroom has no records and is not counted as zero.';
    assert.equal(await text(note.locator('.ax-banner-body')), noteText);
    assert.doesNotMatch(noteText, /QA3|Sep 2026\./, 'the target month and its codes never reach this note');
    // Retired: pre-batch-18 design (the note on the --color-warning / --color-warning-soft tokens).
    check('mobile-39-11: one coverage note stating the applied range and its gap');

    /* THE OWNER'S TEST (OWNER_DECISIONS batch 10): change the filter and the
       note must follow it. */
    await open(1440, `?from=${TODAY}&to=${TODAY}`);
    const dayNoteText = await text(page.locator('.ax-banner', { hasText: 'open showrooms sent sales' }).locator('.ax-banner-body'));
    report.measurements.oneDayRangeNote = dayNoteText;
    match(dayNoteText, /^1 of 3 open showrooms sent sales in 14-Sep-2026( – 14-Sep-2026)? · IST\. 2 showrooms have no records and are not counted as zero\.$/,
        'the note speaks for the applied filter window and changes with it');
    assert.notEqual(dayNoteText, noteText, 'the sentence really did move with the filter');
    assert.doesNotMatch(await text(page.locator('#main-content')), /without a sync record in this window/, 'the gap is not repeated beside the note');
    check('mobile-39-11: the note follows the APPLIED filter window (owner batch 10)');
    await open(1440);

    // Retired: pre-batch-18 design (the static, Pearl-surface showroom search / sort toolbar; the showroom list has no toolbar now).

    /* D-Main-Dashboard-desktop-1-20: Business insights below Showroom performance. */
    const insights = sectionOf('dbx-insights');
    assert.ok((await box(sectionOf('dbx-showrooms'))).y < (await box(insights)).y, 'Business Insights stays below Showroom performance');
    const insight = label => insights.locator('.ax-stat').filter({ has: page.locator('.ax-stat-eyebrow', { hasText: label }) });
    assert.equal(await insights.locator('.ax-field-grid > .ax-stat').count(), 4, 'four figures, one per founder figure');
    match(await text(insight('Target shortfall')), /Target shortfall and run-rate ₹500 short Sale · ₹29(\.\d+)?\/day over 17 days left/);
    match(await text(insight('Return ratio')), /Return ratio 2\.7%/);
    match(await text(insight('Old gold received')), /Old gold received ₹5K Payments GEP · never a sales head/);
    match(await text(insight('Customer ID conversion')), /Customer ID conversion 66\.7% .*never walk-ins/);
    const months = insights.locator('[data-insights-trend] .ax-list-card');
    assert.equal(await months.count(), 13, 'the 13-month trend, one card a month');
    // Retired: pre-batch-18 design (the SVG trend chart and its single footnote; the trend is a month list now).
    await page.screenshot({ path: path.join(out, 'design-r3-g1-1440.png'), fullPage: true });
    assert.ok(await noOverflow(), '1440: no horizontal scroll');
    check('desktop-1-20: Business insights is four figures below Showroom performance, then the 13-month list');

    /* ── Phone 390 (touch) ────────────────────────────────────────────── */
    const phoneContext = await browser.newContext({ timezoneId: 'Asia/Kolkata', reducedMotion: 'reduce', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await phoneContext.addInitScript(saved => {
        localStorage.setItem('sunaar.token', 'isolated-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(saved));
    }, USER);
    await phoneContext.route('**/*', handleRoute);
    page = await phoneContext.newPage();
    page.setDefaultNavigationTimeout(90000);
    page.setDefaultTimeout(30000);
    page.on('pageerror', error => report.errors.push(error.message));
    page.on('dialog', dialog => { report.errors.push(`native ${dialog.type()} dialog`); dialog.dismiss(); });
    await page.clock.install({ time: NOW });
    await open(390);
    // Retired: pre-batch-18 design (mobile-39-14 one-row search / sort bar and mobile-39-6 single Kitty card with its disclosure).

    /* D-Main-Dashboard-mobile-39-11 on the phone card: no records is No data, never ₹0. */
    const qa3 = sectionOf('dbx-showrooms').locator('.ax-list-card').filter({ has: page.locator('.ax-list-title', { hasText: /^QA3$/ }) });
    const qa3Text = await text(qa3.locator('.ax-list-head'));
    match(qa3Text, /QA3 Synthetic Showroom Three · No data No data/, qa3Text);
    assert.doesNotMatch(qa3Text, /₹0(?![\d.])/, 'a showroom with no records is never ₹0');
    assert.ok((await box(qa3.locator('.ax-list-head'))).height >= 44, 'the card disclosure is a 44px target');
    await page.screenshot({ path: path.join(out, 'design-r3-g1-390.png'), fullPage: true });
    assert.ok(await noOverflow(), '390: no horizontal scroll');
    check('mobile-39-11: the phone showroom card reads No data for a showroom without records');
    /* Phone layout (owner, 24-Sep-2026: "Mobile me UI ache se align nahi
       hai"): Home at 360 / 390 / 430 on this touch phone, then back to 390
       for the checks below (web/test/helpers/mobile-probe.mjs). */
    report.phoneLayout = [];
    const reopen = async () => {
        await page.goto(`${base}/dashboard`);
        await page.locator('#dbx-periods .ax-stat-value', { hasText: /₹|No observed sales|No data/ }).first().waitFor({ state: 'attached' });
        await page.locator('#dbx-showrooms .ax-list-card, #dbx-showrooms .ax-empty').first().waitFor();
    };
    await sweepPhoneLayout(page, '/dashboard', { results: report.phoneLayout, open: reopen });
    check('phone layout probe: Home at 360 / 390 / 430 on a touch phone');

    /* ── D-Main-Dashboard-mobile-39-9: a missing headline is muted text ── */
    state.salesObserved = false;
    state.linkedKitty = true;                 // the linked source IS connected now
    await open(390);
    /* D-Main-Dashboard-mobile-39-6, HOME-22 (restored): redeemed Kitty value
       is ALREADY inside invoice sales, so its figure says so, with its bill
       count — a reader who sees the amount alone could add it to Total Sales
       twice. */
    const linked = sectionOf('dbx-kitty').locator('.ax-stat').filter({ has: page.locator('.ax-stat-eyebrow', { hasText: 'Linked invoice sales' }) });
    const linkedText = await text(linked);
    report.measurements.phoneLinkedKittyField = linkedText;
    match(linkedText, /Linked invoice sales ₹12K 3 bills · already counted in invoice sales/, linkedText);
    assert.doesNotMatch(linkedText, /never mixed into Total sales/, 'never the opposite of what the figure is');
    assert.ok(await noOverflow(), '390: the longer field value does not push the page sideways');
    check('mobile-39-6: the linked Kitty figure says it is already counted in invoice sales, with its bills');
    const mtdValue = page.locator('#dbx-periods > .ax-stat').filter({ has: page.locator('.ax-stat-eyebrow', { hasText: /^MTD/ }) }).locator('.ax-stat-value');
    assert.equal(await text(mtdValue), 'No observed sales');
    assert.match(await mtdValue.getAttribute('class'), /\bax-stat-missing\b/, 'the tile marks the headline as missing');
    const missingStyle = await styleOf(mtdValue, ['font-size', 'font-weight', 'color']);
    report.measurements.missingHeadline = missingStyle;
    assert.equal(missingStyle.color, await token('--ink-muted'), 'a missing headline is muted');
    assert.ok(parseFloat(missingStyle['font-size']) <= 18, `and small, not a 28px figure (${missingStyle['font-size']})`);
    assert.ok(Number(missingStyle['font-weight']) <= 500, `and not bold (${missingStyle['font-weight']})`);
    const todayValue = page.locator('#dbx-periods > .ax-stat').first().locator('.ax-stat-value');
    match(await text(todayValue), /₹1\.86L|₹1,86,000|₹1\.9L/);
    const figureStyle = await styleOf(todayValue, ['font-size', 'font-weight']);
    report.measurements.figureHeadline = figureStyle;
    assert.ok(parseFloat(figureStyle['font-size']) > parseFloat(missingStyle['font-size']) + 4,
        `a real figure stays the big headline (${figureStyle['font-size']} vs ${missingStyle['font-size']})`);
    assert.doesNotMatch(await todayValue.getAttribute('class'), /ax-stat-missing/, 'a figure is never marked missing');
    check('mobile-39-9: "No observed sales" reads as quiet muted text while a real figure keeps the headline');
    /* The same probe with no observed sales and the linked Kitty source connected. */
    state.salesObserved = false;
    state.linkedKitty = true;
    await sweepPhoneLayout(page, '/dashboard no observed sales', { results: report.phoneLayout, open: reopen });
    check('phone layout probe: Home with no observed sales at 360 / 390 / 430');
    state.salesObserved = true;
    state.linkedKitty = false;

    assert.deepEqual(report.writes, [], 'no writes except POST /api/events/ticket');
    assert.deepEqual(report.errors, []);
    await phoneContext.close();
    await context.close();
} catch (error) {
    report.failure = error.message;
    await page?.screenshot({ path: path.join(out, 'design-r3-g1-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(out, 'design-r3-g1-browser.json'), JSON.stringify({ ...report, requests: report.requests.length }, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, measurements: report.measurements, errors: report.errors }));
