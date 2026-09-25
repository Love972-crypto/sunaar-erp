import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { sweepPhoneLayout } from './helpers/mobile-probe.mjs';

/* Main Dashboard against the approved design canvas, round 4 (DESIGN-R4-G1,
   20-Sep-2026). Synthetic data only; every /api call is stubbed. The only write
   allowed is the realtime ticket POST (answerLiveEvents); any other write fails
   the run. The source twin (props, classes and tokens read as text) is
   web/test/design-r4-g1.test.mjs.

   Items measured here:
   - D-Main-Dashboard-desktop-1-14  the page opens on the filter card (no
     greeting strip), the first figure sits far higher, and the two long notes
     are behind the "About these figures" disclosure instead of the flow. The
     pulse coverage here is deliberately DIVERGENT from the target coverage
     (APPLIED_COVERAGE), so the run proves the coverage note's tooltip and its
     visible sentence come from the same read of the same window, and that the
     applied-range breakdown behind the disclosure names its own window.
   - D-Main-Dashboard-mobile-39-16  at 390 the filter trigger and the icon-only
     Refresh / Export share ONE row, each 44px, with their names kept.
   - D-Main-Dashboard-mobile-39-20  one failed /targets/dashboard read shows ONE
     red panel with ONE retry; Kitty and Showroom performance read one quiet
     line, and the panel's title is never smaller than its message.

   Batch-18 anvatrix Home (owner-approved): Stat tiles, <section id> with an
   h2, Banner notes and errors, RecordList showroom cards from
   /sales/showrooms-range; phone checks run in a touch context.

     SUNAAR_QA_BASE=http://127.0.0.1:5460 node web/test/design-r4-g1.browser.mjs
   or
     node web/test/run-fixtures.mjs design-r4-g1 --port 5460 --evidence <dir>
   (SUNAAR_QA_NODE_MODULES must name a node_modules that holds playwright.) */
const require = createRequire(import.meta.url);
const moduleRoot = process.env.SUNAAR_QA_NODE_MODULES;
const { chromium } = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5460';
const out = evidenceDir();
clearStaleFailure(out, 'design-r4-g1-failure.png');

const NOW = new Date('2026-09-14T08:15:00Z');   // 13:45 IST on 14-Sep-2026
const TODAY = '2026-09-14';
const report = { fixtureOnly: true, base, checks: [], writes: [], errors: [], requests: [], measurements: {} };
const USER = { id: 999999, full_name: 'QA Fixture', role: 'super_admin', role_display: 'Super Admin', account_type: 'admin', emp_code: '900001' };
const state = { user: USER, targetsFail: false };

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
    /* The showroom the coverage note names: a saved target, no records. */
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
/* The applied-range coverage /sales/pulse reports. It is deliberately DIVERGENT
   from the target-month coverage targetsFor() derives from STORES (2 observed,
   1 without records): the pulse counts the applied filter range,
   /targets/dashboard counts the whole target month, so a Today or
   financial-year range makes the two disagree. PREMISE UPDATED 21-Sep-2026
   (OWNER_DECISIONS batch 10): the coverage note's sentence AND its title must
   now both come from THIS applied-range read and name this window - the rule
   "one read, one window" is unchanged; the read it points at was overruled. */
const APPLIED_COVERAGE = { showrooms: 4, eligibleShowrooms: 3, observedShowrooms: 0, missingShowrooms: 3, registeredShowrooms: 0, notOpenShowrooms: 1 };
const pad = n => String(n).padStart(2, '0');
const shiftMonths = (ymd, months) => {
    const [year, month, day] = ymd.split('-').map(Number);
    const first = new Date(Date.UTC(year, month - 1 + months, 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    return `${first.getUTCFullYear()}-${pad(first.getUTCMonth() + 1)}-${pad(Math.min(day, last))}`;
};
const pulseFor = (from, to) => ({
    asOf: to, rangeMode: true, selection: { branchCodes: [], valid: true },
    thisMtd: {
        window: { from, to },
        coverage: APPLIED_COVERAGE,
        totals: { value: 4866, pieces: 48, bills: 12, avgTicket: 405.5, rsos: 3, branches: 2, grossSaleValue: 5000, returnValue: -134, returnLines: 2, undirectedLines: 0, returnRatioPct: 2.7 },
        buckets: BUCKETS,
    },
    comparable: {},
    freshness: { lastSyncAt: '2026-09-14T00:42:00.000Z', oldestBranchSyncAt: '2026-09-14T00:42:00.000Z',
        eligibleShowrooms: 3, showroomsWithSyncRecord: 2 },
});
const dayFor = (date) => ({
    date, selection: { branchCodes: [], valid: true },
    totals: { value: 186000, pieces: 50, bills: 46, avgTicket: 4043 },
    freshness: { refreshed: true, lastSyncAt: '2026-09-14T08:05:00.000Z' },
    branchFreshness: { lastSyncAt: '2026-09-14T08:10:00.000Z', eligibleShowrooms: 3, showroomsWithSyncRecord: 2 },
});
const targetsFor = (month) => ({
    stores: structuredClone(STORES),
    storeScope: { scope: 'showroom_total', label: 'Showroom total (all RSOs)', viewerSalesScope: 'showroom_sales' },
    kittySummary: { ...kitty(50), month, showrooms: 3, observedShowrooms: 2, unattributedRows: 0 },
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
        if (endpoint === '/sales/pulse') data = pulseFor(from, to);
        if (endpoint === '/sales/day') data = dayFor(url.searchParams.get('date'));
        if (endpoint === '/targets/dashboard') {
            if (state.targetsFail) return route.fulfill({ status: 500, json: { message: 'Synthetic target failure' } });
            data = targetsFor(url.searchParams.get('month'));
        }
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

    const styleOf = (locator, properties) => locator.evaluate((element, properties) => {
        const style = getComputedStyle(element);
        return Object.fromEntries(properties.map(property => [property, style.getPropertyValue(property)]));
    }, properties);
    const text = async locator => (await locator.innerText()).replace(/\s+/g, ' ').trim();
    const box = async locator => locator.boundingBox();
    const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
    const open = async (width) => {
        await page.setViewportSize({ width, height: 1000 });
        await page.goto(`${base}/dashboard`);
        await page.locator('#dbx-periods .ax-stat-value', { hasText: /₹|No observed sales|No data/ }).first().waitFor({ state: 'attached' });
        await page.locator('#dbx-showrooms .ax-list-card, #dbx-showrooms .ax-empty').first().waitFor();
    };
    /* Accessibility findings are collected and asserted at the end, so the
       other checks still run. */
    const findings = [];

    /* ── Desktop 1440: D-Main-Dashboard-desktop-1-14 ──────────────────── */
    await open(1440);
    assert.equal(await page.getByText(/^Hello,/).count(), 0, 'no "Hello, <name>" greeting before the first figure');
    const firstKpi = page.locator('#dbx-periods > .ax-stat').first();
    const firstKpiTop = Math.round((await box(firstKpi)).y);
    report.measurements.firstKpiTop1440 = firstKpiTop;
    assert.ok(firstKpiTop < 420, `the first figure is not pushed past the fold (y=${firstKpiTop}, audit measured 424)`);
    const filterTop = Math.round((await box(page.getByRole('group', { name: 'Home filters', exact: true }))).y);
    report.measurements.filterBarTop1440 = filterTop;
    assert.ok(filterTop < firstKpiTop, 'the filter bar comes first');
    check('desktop-1-14: the page opens on the filters; the first figure sits above y=420');

    /* The long notes are behind ONE disclosure, closed by default. */
    const aboutHead = page.getByRole('button', { name: /^(About|Hide about) these figures$/ });
    assert.equal(await aboutHead.count(), 1, 'one disclosure head');
    assert.equal(await page.getByRole('button', { name: /^About these figures$/ }).count(), 1, 'named "About these figures" while it is closed');
    assert.equal(await page.locator('#dbx-about').count(), 0, 'the definitions are not a paragraph in the flow');
    const headBox = await box(aboutHead);
    report.measurements.aboutHead = headBox;
    if ((await aboutHead.getAttribute('aria-expanded')) !== 'false') findings.push('"About these figures" is a disclosure without aria-expanded (closed state not announced)');
    await aboutHead.click();
    const about = page.locator('#dbx-about');
    await about.waitFor();
    if ((await aboutHead.getAttribute('aria-expanded')) !== 'true') findings.push('"About these figures" does not report aria-expanded="true" when open');
    if ((await aboutHead.getAttribute('aria-controls')) !== 'dbx-about') findings.push('"About these figures" does not point aria-controls at the panel it opens');
    const aboutText = await text(about);
    report.measurements.aboutText = aboutText;
    match(aboutText, /Applied range · \d{2}-Sep-2026 – \d{2}-Sep-2026 · IST/, 'it names the window it describes');
    match(aboutText, /Today and MTD are fixed to today in India/, 'and the period definitions');
    /* HOME-14 (restored 25-Sep-2026): the applied range's roster coverage,
       from the same applied-range read as the coverage note. */
    match(aboutText, /· IST · 4 showrooms selected · 0 with sales records · 3 without records · 0 registered · 1 not yet open\./, aboutText);
    await aboutHead.click();
    assert.equal(await about.count(), 0, 'it closes again');
    // Retired: pre-batch-18 design (the coverage note's title tooltip; its breakdown is the About text above).
    check('desktop-1-14 / mobile-39-16: the long notes sit behind one closed "About these figures" disclosure');

    /* The coverage note: counts and window from ONE read — the APPLIED-RANGE
       pulse (OWNER_DECISIONS batch 10). The target month reports 2 observed /
       1 without records and names QA3; the note may say none of that. */
    const coverageNote = page.locator('.ax-banner', { hasText: 'open showrooms sent sales' });
    assert.equal(await coverageNote.count(), 1, 'one coverage note');
    const noteText = await text(coverageNote.locator('.ax-banner-body'));
    report.measurements.coverageNote = noteText;
    const appliedEligible = APPLIED_COVERAGE.showrooms - APPLIED_COVERAGE.registeredShowrooms - APPLIED_COVERAGE.notOpenShowrooms;
    const appliedGap = appliedEligible - APPLIED_COVERAGE.observedShowrooms;
    const sent = /(\d+) of (\d+) open showrooms? sent sales in (.+?) · IST\./.exec(noteText);
    assert.ok(sent, `the note states its window (${noteText})`);
    const [, observed, eligible, window] = sent;
    assert.equal(Number(observed), APPLIED_COVERAGE.observedShowrooms, 'the sentence counts the applied range');
    assert.equal(Number(eligible), appliedEligible, 'over the applied range own eligible showrooms');
    match(window, /^\d{2}-Sep-2026 – \d{2}-Sep-2026$/, `and names the applied window (${window})`);
    match(noteText, new RegExp(`${appliedGap} showrooms? (has|have) no records and (is|are) not counted as zero\\.`),
        'the gap is stated as a count, because the applied-range read carries no showroom codes');
    assert.doesNotMatch(noteText, /QA3/, 'the target month codes never reach an applied-range note');
    const targetObserved = STORES.filter(row => row.coverage).length;
    const targetNotOpen = STORES.filter(row => row.coverage_state === 'not_open').length;
    assert.notEqual(appliedGap, STORES.length - targetObserved - targetNotOpen, 'the fixture really does model two different windows');
    assert.notEqual(Number(observed), targetObserved, 'the target month observed count never reaches the note');
    /* HOME-17 (restored): the heads footnote and the showroom list's
       footnote state the rules and name the target left out. */
    match(await text(page.locator('#dbx-heads .ax-pagehead')),
        /Antique and PJWS are one head · head targets \(₹450\) are set separately from showroom totals \(₹1K\) · Gold plain and Others have no target head/);
    match(await text(page.locator('#dbx-showrooms [data-showroom-footnote]')),
        /^Overall achievement = total actual ÷ total base-tier target .* never an average of percentages · QA3's ₹500 target stays out until its records arrive · Targets · Sep 2026 \(whole month\); sales follow the applied dates$/);
    assert.ok(await noOverflow(), '1440: no horizontal scroll');
    await page.screenshot({ path: path.join(out, 'design-r4-g1-1440.png'), fullPage: true });
    check('desktop-1-14: the coverage note comes from one read of one window - the applied range (owner batch 10)');

    /* ── Phone 390 (touch): D-Main-Dashboard-mobile-39-16 ─────────────── */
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
    assert.equal(await page.getByText(/^Hello,/).count(), 0, '390: no greeting either');
    const actions = { Refresh: page.getByRole('button', { name: /^Refresh/ }), 'Export XLSX': page.getByRole('button', { name: 'Export XLSX', exact: true }),
        'Apply filters': page.getByRole('button', { name: 'Apply filters', exact: true }) };
    const actionBoxes = {};
    for (const [name, control] of Object.entries(actions)) {
        assert.equal(await control.count(), 1, `${name} is one named control on the phone`);
        const item = await box(control);
        actionBoxes[name] = item;
        if (item.height < 44) findings.push(`390 (touch): ${name} is ${Math.round(item.width)} × ${Math.round(item.height)}, under the 44px touch target`);
    }
    report.measurements.phoneActionBoxes = actionBoxes;
    assert.ok(await noOverflow(), '390: the actions do not push the page sideways');
    // Retired: pre-batch-18 design (the "Report filters" trigger with icon-only Refresh / Export on one phone row).
    check('mobile-39-16: at 390 Refresh, Export and Apply keep their names and 44px targets');
    await page.screenshot({ path: path.join(out, 'design-r4-g1-390.png'), fullPage: true });
    /* Phone layout (owner, 24-Sep-2026: "Mobile me UI ache se align nahi
       hai"): Home at 360 / 390 / 430 on this touch phone, and again with the
       target read failed (web/test/helpers/mobile-probe.mjs). */
    const reopen = async () => {
        await page.goto(`${base}/dashboard`);
        await page.locator('#dbx-periods .ax-stat-value', { hasText: /₹|No observed sales|No data/ }).first().waitFor({ state: 'attached' });
        await page.locator('#dbx-showrooms .ax-list-card, #dbx-showrooms .ax-empty').first().waitFor();
    };
    report.phoneLayout = [];
    await sweepPhoneLayout(page, '/dashboard', { results: report.phoneLayout, open: reopen });
    check('phone layout probe: Home at 360 / 390 / 430 on a touch phone');

    /* ── D-Main-Dashboard-mobile-39-20: one failed target read ─────────── */
    state.targetsFail = true;
    await sweepPhoneLayout(page, '/dashboard targets failed', {
        results: report.phoneLayout,
        open: async () => { await reopen(); await page.locator('.ax-banner-danger', { hasText: 'Targets could not load' }).waitFor(); },
    });
    check('phone layout probe: Home with the target read failed at 360 / 390 / 430');
    await open(390);
    const errorBanners = page.locator('.ax-banner-danger');
    await errorBanners.first().waitFor();
    const bannerText = await Promise.all(Array.from({ length: await errorBanners.count() }, (_, index) => text(errorBanners.nth(index))));
    report.measurements.errorPanels = bannerText;
    assert.equal(bannerText.filter(copy => /Targets could not load/i.test(copy)).length, 1, `one panel for the failed target read (${bannerText.length} shown)`);
    for (const copy of bannerText) assert.doesNotMatch(copy, /Kitty figures could not load|Showroom targets could not load/, 'no repeated panel');
    if (await page.getByRole('button', { name: /Retry targets/ }).count() !== 1) findings.push('a failed /targets/dashboard read offers no "Retry targets" action (only the page Refresh)');
    /* Kitty reads the same query: its month figures and the linked figure
       say why they are empty in one quiet line each, with no second retry;
       the FTD half reads its own endpoint. */
    const kitty = page.locator('section#dbx-kitty');
    const kittyLinked = await text(kitty.locator('[data-kitty="linked"]'));
    report.measurements.kittyLinked = kittyLinked;
    match(kittyLinked, /Unavailable · targets could not load Uses the same target data · retry above/, kittyLinked);
    match(await text(kitty.locator('[data-kitty="gross-month"]')), /Unavailable · targets could not load Uses the same target data · retry above$/);
    assert.equal(await kitty.getByRole('button', { name: /Try again|Retry/ }).count(), 0, 'Kitty offers no second retry for the same read');
    /* The showroom figures stay; only their month target is unavailable. */
    const qa1 = page.locator('section#dbx-showrooms .ax-list-card').filter({ has: page.locator('.ax-list-title', { hasText: /^QA1$/ }) });
    await qa1.locator('.ax-list-head').click();
    match(await text(qa1), /₹300.*Sale target Target unavailable · Sep 2026/, 'the showroom figure stays, its target says unavailable');
    /* The red title leads its message. */
    const panel = errorBanners.filter({ hasText: 'Targets could not load' }).first();
    const titleSize = parseFloat((await styleOf(panel.locator('.ax-banner-title'), ['font-size']))['font-size']);
    const messageSize = parseFloat((await styleOf(panel.locator('.ax-banner-body'), ['font-size']))['font-size']);
    report.measurements.panelType = { titleSize, messageSize };
    assert.ok(titleSize >= messageSize, `the title is not smaller than its message (${titleSize} vs ${messageSize})`);
    /* The sales figures are untouched by the failed target read (OQ-18). */
    match(await text(page.locator('#dbx-periods')), /₹/, 'the sales cards still carry their figures');
    assert.ok(await noOverflow(), '390: the failure state does not push the page sideways');
    await page.screenshot({ path: path.join(out, 'design-r4-g1-390-targets-failed.png'), fullPage: true });
    check('mobile-39-20: one red panel, one quiet line for Kitty, showroom figures stay, title leads');
    state.targetsFail = false;

    assert.deepEqual(report.writes, [], 'no writes except POST /api/events/ticket');
    assert.deepEqual(report.errors, []);
    await phoneContext.close();
    await context.close();
    report.findings = findings;
    assert.deepEqual(findings, [], 'accessibility / business findings on Home');
} catch (error) {
    report.failure = error.message;
    await page?.screenshot({ path: path.join(out, 'design-r4-g1-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(out, 'design-r4-g1-browser.json'), JSON.stringify({ ...report, requests: report.requests.length }, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, measurements: report.measurements, errors: report.errors }));
