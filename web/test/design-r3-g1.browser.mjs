import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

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
    const sectionOf = id => page.locator('section.sov-card', { has: page.locator(`#${id}`) });
    const open = async (width, query = '') => {
        await page.setViewportSize({ width, height: 1000 });
        await page.goto(`${base}/dashboard${query}`);
        await page.locator('.dbx-kpis .kpi__value', { hasText: /₹|No observed sales|No data/ }).first().waitFor({ state: 'attached' });
        await page.locator('.showroom-perf-table').waitFor();
    };

    /* ── Desktop 1440 ─────────────────────────────────────────────────── */
    await open(1440);

    /* D-Main-Dashboard-desktop-1-10: the filter card. */
    const card = page.locator('.sales-reporting-filters--card');
    assert.equal(await card.count(), 1, 'the filters sit in a card');
    const cardStyle = await styleOf(card, ['background-color', 'border-top-width', 'border-radius']);
    assert.equal(cardStyle['background-color'], await token('--color-surface', 'background-color'), 'the card is the Pearl surface');
    assert.ok(parseFloat(cardStyle['border-top-width']) > 0, 'the card has the shared border');
    const apply = page.getByRole('button', { name: 'Apply filters' });
    const refresh = page.getByRole('button', { name: 'Refresh figures' });
    const exportBtn = page.getByRole('button', { name: /Export XLSX/ });
    assert.equal(await refresh.count(), 1, 'Refresh is one icon-only button named "Refresh figures"');
    assert.equal((await text(refresh)).length, 0, 'the Refresh button carries no visible text');
    const refreshBox = await box(refresh);
    assert.ok(refreshBox.width >= 40 && refreshBox.height >= 40, `Refresh keeps a touch target (${refreshBox.width} × ${refreshBox.height})`);
    const rows = await Promise.all([apply, refresh, exportBtn].map(async control => Math.round((await box(control)).y)));
    report.measurements.filterActionRowTops = rows;
    assert.ok(Math.max(...rows) - Math.min(...rows) <= 8, `Apply, Refresh and Export share one row (${rows.join(', ')})`);
    match(await text(page.locator('.sales-reporting-filters__summary')),
        /Applied: This month · 01-Sep-2026 – 14-Sep-2026 · IST · All authorized showrooms \(4\)/);
    const chips = page.locator('.sales-reporting-filters__chip');
    const chipText = await text(page.locator('.sales-reporting-filters__chips'));
    match(chipText, /Today’s feed till 13:40 IST/, 'the as-of chip names today’s feed');
    assert.doesNotMatch(chipText, /without a sync record/,
        'the chip is dropped because the note now states the same applied-range gap');
    assert.doesNotMatch(chipText, /open showrooms sent sales/, 'the coverage chip is a note now');
    const asOf = chips.filter({ hasText: 'Today’s feed till' });
    assert.match(await asOf.getAttribute('class'), /sales-reporting-filters__chip--provenance/, 'ice-blue provenance, never neutral grey');
    assert.equal((await styleOf(asOf, ['color'])).color, await token('--color-provenance'), 'the as-of chip is on the provenance token');
    check('desktop-1-10: filter card, one action row, icon-only Refresh, preset + authorized count, ice-blue as-of chip');

    /* D-Main-Dashboard-mobile-39-11, with the owner's batch-10 window: one
       coverage note, its counts and its window from the ONE applied-range
       read. PREMISE UPDATED 21-Sep-2026 — it used to assert the target month
       and the code QA3; the owner overruled the window, and an applied-range
       read carries no codes, so the gap is a count. */
    const note = page.locator('.dbx-note--warn[data-coverage-note="missing"]');
    assert.equal(await note.count(), 1, 'exactly one coverage note');
    const noteText = '2 of 3 open showrooms sent sales in 01-Sep-2026 – 14-Sep-2026 · IST. 1 showroom has no records and is not counted as zero.';
    assert.equal(await text(note), noteText);
    assert.doesNotMatch(noteText, /QA3|Sep 2026\./, 'the target month and its codes never reach this note');
    const noteStyle = await styleOf(note, ['color', 'background-color']);
    assert.equal(noteStyle.color, await token('--color-warning'), 'the note is on the warning token');
    assert.equal(noteStyle['background-color'], await token('--color-warning-soft', 'background-color'));
    check('mobile-39-11: one warning note stating the applied range and its gap, on the warning tokens, in place of two chips');

    /* THE OWNER'S TEST (OWNER_DECISIONS batch 10): change the filter and the
       note must follow it. A ONE-DAY applied range whose pulse reports 1 of 3
       observed must give a DIFFERENT sentence and a DIFFERENT window — under
       the old target-month rule this sentence did not move at all. The chip is
       dropped here too, because the note states that same gap. */
    await open(1440, `?from=${TODAY}&to=${TODAY}`);
    const dayNote = page.locator('.dbx-note--warn[data-coverage-note="missing"]');
    const dayNoteText = await text(dayNote);
    report.measurements.oneDayRangeNote = dayNoteText;
    assert.equal(dayNoteText, '1 of 3 open showrooms sent sales in 14-Sep-2026 – 14-Sep-2026 · IST. 2 showrooms have no records and are not counted as zero.',
        'the note speaks for the applied filter window and changes with it');
    assert.notEqual(dayNoteText, noteText, 'the sentence really did move with the filter');
    const dayChips = await text(page.locator('.sales-reporting-filters__chips'));
    report.measurements.oneDayRangeChips = dayChips;
    assert.doesNotMatch(dayChips, /without a sync record in this window/,
        'and the chip is not repeated beside a note that already states that gap');
    match(await text(page.locator('.sales-reporting-filters__summary')), /Applied: Today · 14-Sep-2026 – 14-Sep-2026/);
    check('mobile-39-11: the note follows the APPLIED filter window (owner batch 10) and the gap chip is not repeated');
    await open(1440);

    /* D-Main-Dashboard-desktop-1-7: the toolbar does not stick over the rows. */
    const toolbar = page.locator('.showroom-target-table .showroom-target-toolbar');
    const toolbarStyle = await styleOf(toolbar, ['position', 'background-color']);
    assert.equal(toolbarStyle.position, 'static', 'the search and sort bar is not sticky');
    assert.equal(toolbarStyle['background-color'], await token('--color-surface', 'background-color'), 'and it is on the Pearl surface');
    const before = Math.round((await box(toolbar)).y);
    await page.evaluate(() => window.scrollBy(0, 400));
    const after = Math.round((await box(toolbar)).y);
    report.measurements.toolbarScroll = { before, after };
    assert.ok(before - after > 200, `the toolbar scrolls with the table (${before} → ${after})`);
    await page.evaluate(() => window.scrollTo(0, 0));
    check('desktop-1-7: the showroom toolbar scrolls away with the table instead of covering the rows');

    /* D-Main-Dashboard-desktop-1-20: the insights strip, trend and one footnote. */
    const insights = sectionOf('dbx-insights');
    assert.ok((await box(sectionOf('dbx-showrooms'))).y < (await box(insights)).y, 'Business Insights stays below Showroom performance');
    assert.equal(await insights.locator('.kpi[data-insight]').count(), 4, 'four KpiCards, one per founder figure');
    assert.equal(await insights.locator('.mobile-data-card').count(), 0, 'no card-in-card grammar left');
    const insightTops = await insights.locator('.kpi[data-insight]').evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().top)));
    assert.equal(new Set(insightTops).size, 1, 'the strip is one row at 1440');
    /* Sale is the headline (₹1k of base-tier target − ₹500 observed, QA3's
       target left out for having no records); the other heads are sub-lines. */
    match(await text(insights.locator('[data-insight="shortfall"]')),
        /Target shortfall and run-rate ₹500 short Sale · ₹29\/day over 17 days left Diamond: ₹170 short/);
    match(await text(insights.locator('[data-insight="returns"]')), /Return ratio 2\.7% Return value −₹134 of ₹5k gross Return lines 2/);
    match(await text(insights.locator('[data-insight="old-gold"]')), /Old gold received ₹5k GEP payment documents 1 Showrooms with payment records 1 of 2/);
    match(await text(insights.locator('[data-insight="conversion"]')), /Customer ID conversion 66\.7% Customer IDs registered 3 Converted 2/);
    await insights.locator('svg[aria-label="Last 13 months sales trend"]').waitFor();
    const footnote = insights.locator('.dbx-insights__note');
    assert.equal(await footnote.count(), 1, 'exactly one footnote');
    assert.ok((await box(insights.locator('.dbx-insights__trend'))).y < (await box(footnote)).y, 'the footnote sits under the trend');
    match(await text(footnote), /Target shortfall = base-tier target − actual.*Return ratio = return value ÷ gross sale value.*never counted as sales.*a gap, never zero/);
    await page.screenshot({ path: path.join(out, 'design-r3-g1-1440.png'), fullPage: true });
    assert.ok(await noOverflow(), '1440: no horizontal scroll');
    check('desktop-1-20: Business Insights is one KpiCard strip below Showroom performance, trend then one footnote');

    /* ── Phone 390 ────────────────────────────────────────────────────── */
    await open(390);

    /* D-Main-Dashboard-mobile-39-14: a static one-row toolbar. */
    const phoneToolbar = page.locator('.showroom-target-table .showroom-target-toolbar');
    assert.equal((await styleOf(phoneToolbar, ['position'])).position, 'static', '390: the toolbar does not stick under the topbar');
    const search = phoneToolbar.locator('.entity-toolbar__search');
    const sort = phoneToolbar.locator('.entity-toolbar__actions');
    const searchBox = await box(search);
    const sortBox = await box(sort);
    assert.ok(Math.abs(searchBox.y - sortBox.y) <= 4, `search and sort share one row (${searchBox.y} vs ${sortBox.y})`);
    assert.ok(searchBox.width > sortBox.width, 'the search is the flexible half');
    const toolbarHeight = (await box(phoneToolbar)).height;
    report.measurements.phoneToolbarHeight = toolbarHeight;
    assert.ok(toolbarHeight <= 80, `the toolbar is one row, not 122px (${toolbarHeight}px)`);
    assert.ok(await page.locator('.showroom-target-table .showroom-target-toolbar .ss-trigger').first().evaluate(node => node.getBoundingClientRect().height >= 40),
        'the sort control keeps its touch target');
    check('mobile-39-14: a static, one-row search and sort bar inside 80px on a phone');

    /* D-Main-Dashboard-mobile-39-6: ONE Kitty card. */
    const kittySection = sectionOf('dbx-kitty');
    assert.equal(await kittySection.locator('.dbx-kitty-kpi').count(), 0, '390: no four-card strip');
    const kittyCard = kittySection.locator('.dbx-kitty-card');
    assert.equal(await kittyCard.count(), 1, '390: one Kitty card');
    const kittyText = await text(kittyCard);
    match(kittyText, /Gross new Kitty value ₹50 50\.0% of ₹100 base-tier target/);
    match(kittyText, /New accounts opened 4/);
    match(kittyText, /Collection · collection_value ₹90/);
    match(kittyText, /Linked invoice sales Source not configured/);
    match(kittyText, /Showrooms with Kitty records 2 of 3/);
    assert.doesNotMatch(kittyText, /pre_value_total|net_value_total/, 'the source fields stay behind the disclosure');
    const disclosure = kittySection.locator('.dbx-disclosure');
    assert.equal(await disclosure.getAttribute('aria-expanded'), 'false');
    assert.equal(await text(disclosure), 'More Kitty fields');
    assert.ok((await box(disclosure)).height >= 44, 'the disclosure keeps a 44px touch target');
    const kittyHeight = (await box(kittySection)).height;
    report.measurements.phoneKittySectionHeight = kittyHeight;
    assert.ok(kittyHeight <= 520, `the Kitty section is one card, not ~860px (${kittyHeight}px)`);
    await disclosure.click();
    assert.equal(await disclosure.getAttribute('aria-expanded'), 'true');
    match(await text(kittySection.locator('#dbx-kitty-source')), /pre_value_total ₹7.*net_value_total ₹11/);
    check('mobile-39-6: one Kitty card with the achievement bar and a short list, source fields behind the disclosure');

    /* D-Main-Dashboard-mobile-39-11 on the phone card. */
    const qa3 = page.locator('.showroom-perf-table .app-data-table__mobile-record')
        .filter({ has: page.locator('.dbx-code', { hasText: /^QA3$/ }) });
    const qa3Text = await text(qa3);
    match(qa3Text, /Missing records No actual records · not counted as zero/, qa3Text);
    match(qa3Text, /Excluded · no records/, 'Achv. still reads Excluded');
    const qa3Note = qa3.locator('[data-coverage-note="missing"]');
    assert.equal(await qa3Note.count(), 1, 'the phone card states it visibly, not only in a title');
    assert.equal((await styleOf(qa3Note, ['color'])).color, await token('--color-warning'));
    await page.screenshot({ path: path.join(out, 'design-r3-g1-390.png'), fullPage: true });
    assert.ok(await noOverflow(), '390: no horizontal scroll');
    check('mobile-39-11: the phone showroom card states "not counted as zero" where a reader can see it');

    /* ── D-Main-Dashboard-mobile-39-9: a missing headline is muted text ── */
    state.salesObserved = false;
    state.linkedKitty = true;                 // the linked source IS connected now
    await open(390);
    /* D-Main-Dashboard-mobile-39-6: redeemed Kitty value is already inside
       invoice sales, so the phone card keeps that provenance WITH the figure —
       otherwise a phone reader adds it to Total Sales twice (the desktop card
       says it in its sub-line). */
    const linkedRow = page.locator('.dbx-kitty-card .mobile-data-card__row', { hasText: 'Redeemed into bills' });
    assert.equal(await linkedRow.count(), 1, 'the phone Kitty card names the redeemed figure');
    const linkedText = await text(linkedRow);
    report.measurements.phoneLinkedKittyField = linkedText;
    match(linkedText, /Redeemed into bills ₹12k · 3 bills · already counted in invoice sales/, linkedText);
    assert.ok(await noOverflow(), '390: the longer field value does not push the page sideways');
    check('mobile-39-6: the phone Kitty card carries "already counted in invoice sales" with the redeemed figure');
    const mtdTab = page.locator('.dbx-period-tabs [role="tab"]', { hasText: /^MTD$/i });
    await mtdTab.click();
    const mtdValue = page.locator('[data-period-card="mtd"] .kpi__value');
    assert.equal(await text(mtdValue), 'No observed sales');
    assert.equal(await mtdValue.getAttribute('data-value-missing'), 'true', 'the card marks the headline as missing');
    const missingStyle = await styleOf(mtdValue, ['font-size', 'font-weight', 'color']);
    report.measurements.missingHeadline = missingStyle;
    assert.equal(missingStyle.color, await token('--color-text-muted'), 'a missing headline is muted');
    assert.ok(parseFloat(missingStyle['font-size']) <= 18, `and small, not a 35px figure (${missingStyle['font-size']})`);
    assert.ok(Number(missingStyle['font-weight']) <= 400, `and not bold (${missingStyle['font-weight']})`);
    /* The missing style must also win on a card carrying a value modifier:
       `.kpi--compact .kpi__value` sets its own font-size and Customer 360
       passes kpi--compact ten times, so the shared prop must not silently do
       nothing there. */
    const compactMissing = await mtdValue.evaluate(node => {
        const card = node.closest('.kpi');
        card.classList.add('kpi--compact');
        const size = getComputedStyle(node).fontSize;
        card.classList.remove('kpi--compact');
        return size;
    });
    report.measurements.missingHeadlineWithCompact = compactMissing;
    assert.equal(compactMissing, missingStyle['font-size'], 'kpi--compact cannot re-inflate a missing headline');
    await page.locator('.dbx-period-tabs [role="tab"]', { hasText: /^Today$/i }).click();
    const todayValue = page.locator('[data-period-card="today"] .kpi__value');
    match(await text(todayValue), /₹1\.86 L|₹186,000|₹1\.9 L/);
    const figureStyle = await styleOf(todayValue, ['font-size', 'font-weight']);
    report.measurements.figureHeadline = figureStyle;
    assert.ok(parseFloat(figureStyle['font-size']) > parseFloat(missingStyle['font-size']) + 4,
        `a real figure stays the big headline (${figureStyle['font-size']} vs ${missingStyle['font-size']})`);
    assert.equal(await todayValue.getAttribute('data-value-missing'), null, 'a figure is never marked missing');
    check('mobile-39-9: "No observed sales" reads as quiet muted text while a real figure keeps the KPI headline');
    state.salesObserved = true;
    state.linkedKitty = false;

    assert.deepEqual(report.writes, [], 'no writes except POST /api/events/ticket');
    assert.deepEqual(report.errors, []);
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
