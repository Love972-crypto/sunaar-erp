import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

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
    const open = async (width, { waitForTable = true } = {}) => {
        await page.setViewportSize({ width, height: 1000 });
        await page.goto(`${base}/dashboard`);
        await page.locator('.dbx-kpis .kpi__value', { hasText: /₹|No observed sales|No data/ }).first().waitFor({ state: 'attached' });
        if (waitForTable) await page.locator('.showroom-perf-table, .showroom-target-card').first().waitFor();
    };

    /* ── Desktop 1440: D-Main-Dashboard-desktop-1-14 ──────────────────── */
    await open(1440);
    assert.equal(await page.locator('.dbx-greet').count(), 0, 'no greeting strip before the first figure');
    assert.equal(await page.getByText(/^Hello,/).count(), 0, 'no "Hello, <name>" line');
    const firstKpi = page.locator('.dbx-kpis .kpi').first();
    const firstKpiTop = Math.round((await box(firstKpi)).y);
    report.measurements.firstKpiTop1440 = firstKpiTop;
    assert.ok(firstKpiTop < 420, `the first figure is no longer pushed past the fold (y=${firstKpiTop}, audit measured 424)`);
    /* The filter card is what the page opens on. */
    const filterTop = Math.round((await box(page.locator('.sales-reporting-filters--card'))).y);
    report.measurements.filterCardTop1440 = filterTop;
    assert.ok(filterTop < firstKpiTop, 'the filter card comes first, as on the canvas');
    check('desktop-1-14: the page opens on the filter card; the first KPI sits above y=420');

    /* The two long notes are behind ONE disclosure, closed by default. */
    const about = page.locator('#dbx-about');
    /* By aria-controls, because the head renames itself once it is open. */
    const aboutHead = page.locator('button[aria-controls="dbx-about"]');
    assert.equal(await aboutHead.count(), 1, 'one disclosure head controls the panel');
    assert.equal(await page.getByRole('button', { name: /^About these figures$/ }).count(), 1,
        'named "About these figures" while it is closed');
    assert.equal(await aboutHead.getAttribute('aria-expanded'), 'false', 'it starts closed');
    assert.equal(await about.isVisible(), false, 'the definitions are not a paragraph in the flow');
    const headBox = await box(aboutHead);
    report.measurements.aboutHead = headBox;
    assert.ok(headBox.height >= 40, `the disclosure head keeps a touch target (${headBox.height})`);
    await aboutHead.click();
    assert.equal(await aboutHead.getAttribute('aria-expanded'), 'true');
    const aboutText = await text(about);
    report.measurements.aboutText = aboutText;
    match(aboutText, /showrooms selected · .* with sales records/, 'the roster-coverage breakdown is here');
    match(aboutText, /Applied range · \d{2}-Sep-2026 – \d{2}-Sep-2026 · IST · 4 showrooms selected/,
        'and it names the window it counts, not just the counts');
    match(aboutText, /Today and MTD are fixed to today in India/, 'and the period definitions');
    await aboutHead.click();
    assert.equal(await about.isVisible(), false, 'it closes again');
    check('desktop-1-14 / mobile-39-16: both long notes sit behind one closed "About these figures" disclosure');

    /* The coverage note: sentence and tooltip from ONE read and ONE window,
       and since OWNER_DECISIONS batch 10 that read is the APPLIED-RANGE pulse.
       The target month reports 2 observed / 1 without records and names QA3;
       neither half of this note may say any of that. */
    const coverageNote = page.locator('.dbx-note--warn[data-coverage-note="missing"]');
    assert.equal(await coverageNote.count(), 1, 'one coverage note');
    const noteText = await text(coverageNote);
    const noteTitle = await coverageNote.getAttribute('title');
    report.measurements.coverageNote = { text: noteText, title: noteTitle };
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
    /* The title is the applied-range breakdown, naming the same window. */
    assert.ok(noteTitle.includes(`${observed} with sales records`),
        `the title observed count agrees with the sentence (${noteTitle})`);
    assert.ok(noteTitle.includes(`${APPLIED_COVERAGE.missingShowrooms} without records`),
        `and so does the gap it states (${noteTitle})`);
    assert.ok(noteTitle.includes(`applied range ${window}`), `the title names the same window (${noteTitle})`);
    assert.ok(!noteTitle.includes('showroom records for'), 'the overruled target-month tooltip copy is gone');
    /* The fixture really does model two different windows, and the target
       month figures reach neither half. */
    const targetObserved = STORES.filter(row => row.coverage).length;
    const targetNotOpen = STORES.filter(row => row.coverage_state === 'not_open').length;
    assert.notEqual(appliedGap, STORES.length - targetObserved - targetNotOpen,
        'the fixture really does model two different windows');
    assert.ok(!noteTitle.includes(`${targetObserved} with sales records`),
        `the target month observed count never reaches the title (${noteTitle})`);
    check('desktop-1-14: the coverage note title and sentence come from one read of one window - the applied range (owner batch 10)');

    /* The target window and achievement rule are stated once, under the table. */
    const headsFootnote = await text(page.locator('#dbx-heads .dbx-headgrid__note'));
    report.measurements.headsFootnote = headsFootnote;
    assert.doesNotMatch(headsFootnote, /target actuals/i, 'Sales by head no longer repeats the target window');
    match(await text(page.locator('.showroom-target-table__footnote')),
        /Overall achievement = total actual ÷ total base-tier target/, 'the one achievement rule is under the showroom table');
    assert.ok(await noOverflow(), '1440: no horizontal scroll');
    await page.screenshot({ path: path.join(out, 'design-r4-g1-1440.png'), fullPage: true });
    check('desktop-1-14: the achievement rule and target window are stated once, under the showroom table');

    /* ── Phone 390: D-Main-Dashboard-mobile-39-16 ─────────────────────── */
    await open(390);
    assert.equal(await page.locator('.dbx-greet').count(), 0, '390: no greeting strip either');
    const trigger = page.getByRole('button', { name: /^Report filters/ });
    const refresh = page.getByRole('button', { name: 'Refresh figures' });
    const exportBtn = page.getByRole('button', { name: 'Export XLSX', exact: true });
    for (const [name, control] of [['Report filters', trigger], ['Refresh figures', refresh], ['Export XLSX', exportBtn]]) {
        assert.equal(await control.count(), 1, `${name} is one control on the phone`);
    }
    const boxes = await Promise.all([trigger, refresh, exportBtn].map(control => box(control)));
    const rowTops = boxes.map(item => Math.round(item.y));
    report.measurements.phoneFilterRowTops = rowTops;
    assert.ok(Math.max(...rowTops) - Math.min(...rowTops) <= 8,
        `the filter trigger, Refresh and Export share one row (${rowTops.join(', ')})`);
    assert.equal((await text(exportBtn)).length, 0, 'Export carries no visible text on a phone');
    for (const [name, item] of [['Refresh', boxes[1]], ['Export', boxes[2]]]) {
        assert.ok(item.width >= 40 && item.height >= 40, `${name} keeps a 44px target (${item.width} × ${item.height})`);
    }
    report.measurements.phoneActionBoxes = { refresh: boxes[1], export: boxes[2] };
    assert.ok(await noOverflow(), '390: one row does not push the page sideways');
    check('mobile-39-16: at 390 the filter trigger and the icon-only Refresh / Export share one row, names kept');

    /* The quick-access tiles were removed by the owner on 20-Sep
       (OWNER_DECISIONS_2026-09-14.md:169), so mobile-39-24's tile geometry
       is no longer a thing this page can show. The 390 evidence shot stays;
       web/test/design-r4-g1.test.mjs pins the removal itself. */
    await page.screenshot({ path: path.join(out, 'design-r4-g1-390.png'), fullPage: true });

    /* ── D-Main-Dashboard-mobile-39-20: one failed target read ─────────── */
    state.targetsFail = true;
    await open(390, { waitForTable: false });
    const panels = page.locator('.dbx-state--error');
    await panels.first().waitFor();
    const panelText = await Promise.all(
        Array.from({ length: await panels.count() }, (_, index) => text(panels.nth(index))),
    );
    report.measurements.errorPanels = panelText;
    const targetPanels = panelText.filter(copy => /Targets could not load/i.test(copy));
    assert.equal(targetPanels.length, 1, `one panel for the failed target read (${panelText.length} panel(s) shown)`);
    assert.equal(await page.getByRole('button', { name: /Retry targets/ }).count(), 1, 'and one retry for it');
    for (const copy of panelText) {
        assert.doesNotMatch(copy, /Kitty figures could not load|Showroom targets could not load/, 'no repeated panel');
    }
    /* The sections that read the same query: one quiet line, no second retry. */
    for (const id of ['dbx-kitty', 'dbx-showrooms']) {
        const section = page.locator('section.sov-card', { has: page.locator(`#${id}`) });
        const empty = section.locator('.sov-card__state--empty');
        await empty.waitFor();
        const copy = await text(empty);
        report.measurements[`${id}Empty`] = copy;
        match(copy, /Unavailable · targets could not load Uses the same target data · retry above/, copy);
        assert.equal(await section.getByRole('button', { name: /Try again|Retry/ }).count(), 0,
            `${id} offers no second retry for the same read`);
    }
    /* The red title leads its message. */
    const panel = panels.filter({ hasText: 'Targets could not load' }).first();
    const titleSize = parseFloat((await styleOf(panel.locator('.dbx-state__copy strong'), ['font-size']))['font-size']);
    const messageSize = parseFloat((await styleOf(panel.locator('.dbx-state__copy span'), ['font-size']))['font-size']);
    report.measurements.panelType = { titleSize, messageSize };
    assert.ok(titleSize >= messageSize, `the title is not smaller than its message (${titleSize} vs ${messageSize})`);
    /* The sales figures are untouched by the failed target read (OQ-18). */
    match(await text(page.locator('.dbx-kpis')), /₹/, 'the sales cards still carry their figures');
    assert.ok(await noOverflow(), '390: the failure state does not push the page sideways');
    await page.screenshot({ path: path.join(out, 'design-r4-g1-390-targets-failed.png'), fullPage: true });
    check('mobile-39-20: one red panel, one retry, one quiet line per dependent section, title leads');
    state.targetsFail = false;

    assert.deepEqual(report.writes, [], 'no writes except POST /api/events/ticket');
    assert.deepEqual(report.errors, []);
    await context.close();
} catch (error) {
    report.failure = error.message;
    await page?.screenshot({ path: path.join(out, 'design-r4-g1-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(out, 'design-r4-g1-browser.json'), JSON.stringify({ ...report, requests: report.requests.length }, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, measurements: report.measurements, errors: report.errors }));
