import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

/* Main Dashboard against the approved design canvas, round 2 (DESIGN-R2-G1,
   20-Sep-2026). Synthetic data only; every /api call is stubbed. The only
   write allowed is the realtime ticket POST (answerLiveEvents); any other
   write fails the run.

   Covers:
   - D-Main-Dashboard-desktop-1-2   three period cards in one row (Today with a
     'Partial day' status chip, FTD with its date picker in the card header,
     MTD with days elapsed, target achievement, showrooms with sales, bills);
     no Selected-period or Avg Bill card; no FTD field in the filter bar.
   - D-Main-Dashboard-desktop-1-3   'Sales by head · MTD': Total sales plus
     Gold plain, Diamond, Antique / PJWS, Others in one row; head targets for
     Diamond and Antique / PJWS; "Target not set" with the dashed bar for Gold
     plain and Others; the category-mix bar; the footnote; no Kitty head.
   - D-Main-Dashboard-desktop-1-4   'Showroom performance' columns in canvas
     order, exception-only sub-lines, 'Excluded · no records', 'Opens <date>',
     the Kitty divider, the observed total row and one footnote.
   - D-Main-Dashboard-desktop-1-6   the expanded row: head targets, the
     showroom's Today / FTD / MTD read on expand ('Not available' on a failed
     read, never ₹0) and the drill links.
   - D-Main-Dashboard-desktop-1-8 / mobile-39-8  neutral ink bars and
     percentages; a dashed track for an unknown achievement.
   - D-Main-Dashboard-desktop-1-5   'Kitty · MTD' figures with source names and
     the pre-matured / net disclosure.
   - D-Main-Dashboard-mobile-39-1 / -39-4 / -39-15  phone showroom cards
     (three figures, a 44px chevron in the header), the 2 × 2 head grid and
     the compact expanded card.
   - The targets error: one "Retry targets"; Kitty and Showroom performance
     read "Unavailable · targets could not load".
   - OQ-18 section independence for an RSO ('user'): the showroom-scope note,
     'My targets' and the head target lines all come from /targets/dashboard,
     so an empty AND a failed sales pulse must leave every one of them on show,
     with no amount reading ₹0. The period cards carry '· My sales' and the
     expanded row's period band is labelled 'Periods · my sales', because
     /sales/branch/:code is own-sales for that role while the row beside it is
     the showroom total.

   Run from the repository root against a fixture-mode Vite:
     node web/test/run-fixtures.mjs design-r2-g1 --port 5460 --evidence <dir>
   (SUNAAR_QA_NODE_MODULES must name a node_modules that holds playwright.) */
const require = createRequire(import.meta.url);
const moduleRoot = process.env.SUNAAR_QA_NODE_MODULES;
const { chromium } = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5460';
const out = evidenceDir();
clearStaleFailure(out, 'design-r2-g1-failure.png');

const NOW = new Date('2026-09-14T08:15:00Z');   // 13:45 IST on 14-Sep-2026
const TODAY = '2026-09-14';
const FTD_DEFAULT = '2026-09-13';
const report = { fixtureOnly: true, base, checks: [], writes: [], errors: [], requests: [], measurements: {} };
const USER = { id: 999999, full_name: 'QA Fixture', role: 'super_admin', role_display: 'Super Admin', account_type: 'admin', emp_code: '900001' };
/* The RSO ('user' role): the server scopes their sales reads to their own
   lines, and /targets/dashboard reports the showroom scope plus their own row. */
const RSO = { id: 888888, full_name: 'QA Counter', role: 'user', role_display: 'RSO', account_type: 'user', emp_code: '153', branch_ids: [1] };
const state = { mode: 'ok', ftdDetailError: false, user: USER, ownSales: false, salesObserved: true, pulseError: false };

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
const pulseFor = (from, to) => ({
    asOf: to, rangeMode: true, selection: { branchCodes: [], valid: true },
    thisMtd: {
        window: { from, to },
        coverage: { showrooms: 4, eligibleShowrooms: 3, observedShowrooms: 2, missingShowrooms: 1, registeredShowrooms: 0, notOpenShowrooms: 1 },
        totals: { value: 4866, pieces: 48, bills: 12, avgTicket: 405.5, rsos: 3, branches: 2, grossSaleValue: 5000, returnValue: -134, returnLines: 2, undirectedLines: 0, returnRatioPct: 2.7 },
        buckets: BUCKETS,
    },
    comparable: {
        mom: { window: { from: shiftMonths(from, -1), to: shiftMonths(to, -1), available: true }, basis: 'observed-records',
            branchCount: 2, thisMtd: { value: 4866 }, lmMtd: { value: 4556 }, growth: { value: 6.8 } },
        yoy: { window: { from: shiftMonths(from, -12), to: shiftMonths(to, -12), available: true }, basis: 'observed-records',
            branchCount: 2, thisMtd: { value: 4866 }, lyMtd: { value: 4965 }, growth: { value: -2 } },
    },
    freshness: { lastSyncAt: '2026-09-14T00:42:00.000Z', oldestBranchSyncAt: '2026-09-14T00:42:00.000Z', eligibleShowrooms: 3, showroomsWithSyncRecord: 2 },
});
/* A range the invoice source has no lines for: the amounts are unknown, the
   piece and bill counts are a true zero and there are no buckets at all, so
   the unclassified reconciliation cannot be claimed either. */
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
    branchFreshness: { lastSyncAt: '2026-09-14T08:10:00.000Z', eligibleShowrooms: 9, showroomsWithSyncRecord: 5 },
});
/* The signed-in RSO's own heads, as /targets/dashboard reports them. Antique
   has neither an actual nor a target, so it must read "No data / Target not
   set" — never ₹0. */
const MY_RSO = {
    emp_code: RSO.emp_code, rso_name: 'QA COUNTER-153', branch_code: 'QA1',
    heads: {
        sale: { actual: 120, target: 300, achievement_pct: 40 },
        diamond: { actual: 30, target: 100, achievement_pct: 30 },
        antique: { actual: null, target: null, achievement_pct: null },
        kitty: { actual: 10, target: 40, achievement_pct: 25 },
    },
};
const targetsFor = (month) => ({
    stores: structuredClone(STORES),
    storeScope: state.ownSales
        ? { scope: 'showroom_total', label: 'Showroom total (all RSOs)', viewerSalesScope: 'own_sales' }
        : { scope: 'showroom_total', label: 'Showroom total (all RSOs)', viewerSalesScope: 'showroom_sales' },
    kittySummary: { ...kitty(50), month, showrooms: 3, observedShowrooms: 2, unattributedRows: 0 },
    kittySyncedAt: '2026-09-14T00:42:00.000Z',
    rsos: state.ownSales ? [structuredClone(MY_RSO)] : [],
    selection: { branchCodes: [], valid: true },
    actualWindow: { from: `${month}-01`, to: TODAY, available: true },
});
const branchDetailFor = (code, from, to) => {
    if (from === to && from === TODAY) return { totals: { value: 1200, bills: 5, avgTicket: 240, coverage: true } };
    if (from === to) return { totals: { value: 900, bills: 3, avgTicket: 300, coverage: true } };
    return { totals: { value: 30000, bills: 21, avgTicket: 1428.57, coverage: true } };
};
const trend = () => ({
    months: [], rows: [],
    monthlyTotals: Array.from({ length: 13 }, (_, index) => ({ month: shiftMonths('2025-09-01', index).slice(0, 7), value: 800 + index * 50, bills: 4, pieces: 10, avgTicket: 200, coverage: true })),
    founderFlows: { available: true,
        oldGoldReceived: { status: 'ok', value: 5000, documents: 1, paymentDocuments: 2, observedShowrooms: 1, showrooms: 2, includedInTotalSales: false },
        customerIdConversion: { status: 'ok', registered: 3, converted: 2, billConverted: 1, kittyOnly: 1, conversionPct: 66.7 } },
});
const requests = endpoint => report.requests.filter(entry => entry.endpoint === endpoint || entry.endpoint.startsWith(endpoint));
const check = name => { report.checks.push(name); };
/* innerText follows text-transform (uppercase labels), so text matches ignore case. */
const match = (actual, pattern, message) => assert.match(actual, new RegExp(pattern.source, `${pattern.flags.replace('i', '')}i`), message);

/* ── browser ─────────────────────────────────────────────────────────── */
await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' }).catch(() => chromium.launch({ headless: true }));
let page;
try {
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
        report.requests.push({ endpoint, from, to, month: url.searchParams.get('month') });
        let data = { rows: [], data: [], items: [], pagination: { page: 1, perPage: 15, total: 0, pages: 0 } };
        if (endpoint === '/auth/me') data = { user: state.user };
        if (endpoint === '/sales/reporting-roster') {
            data = { roster: STORES.map(row => ({ id: row.branch_id, code: row.branch_code, name: row.branch_name, active_since: row.active_since, selected: true })),
                selection: { branchCodes: [], valid: true } };
        }
        if (endpoint === '/sales/pulse') {
            if (state.pulseError) return route.fulfill({ status: 503, json: { message: 'Fixture sales unavailable' } });
            data = state.salesObserved ? pulseFor(from, to) : emptyPulseFor(from, to);
        }
        if (endpoint === '/sales/day') data = dayFor(url.searchParams.get('date'));
        if (endpoint === '/targets/dashboard') {
            if (state.mode === 'target-error') return route.fulfill({ status: 503, json: { message: 'Fixture targets unavailable' } });
            data = targetsFor(url.searchParams.get('month'));
        }
        if (endpoint.startsWith('/sales/branch/')) {
            if (state.ftdDetailError && from === to && from !== TODAY) return route.fulfill({ status: 503, json: { message: 'Fixture branch detail unavailable' } });
            data = branchDetailFor(decodeURIComponent(endpoint.slice('/sales/branch/'.length)), from, to);
        }
        if (endpoint === '/sales/branches-trend') data = trend();
        /* OB-21: the founder figures on their own endpoint. */
        if (endpoint === '/sales/founder-insights') data = trend().founderFlows;
        return route.fulfill({ status: 200, json: data });
    };
    /* One signed-in user per context, so the same stubs can serve the RSO case
       below. `page` always names the live page, so the helpers and the failure
       screenshot follow it. */
    const signIn = async (who) => {
        state.user = who;
        const context = await browser.newContext({ timezoneId: 'Asia/Kolkata', reducedMotion: 'reduce' });
        await context.addInitScript(saved => { localStorage.setItem('sunaar.token', 'isolated-fixture'); localStorage.setItem('sunaar.user', JSON.stringify(saved)); }, who);
        await context.route('**/*', handleRoute);
        const fresh = await context.newPage();
        fresh.setDefaultNavigationTimeout(90000);
        fresh.setDefaultTimeout(30000);
        fresh.on('pageerror', error => report.errors.push(error.message));
        fresh.on('dialog', dialog => { report.errors.push(`native ${dialog.type()} dialog`); dialog.dismiss(); });
        await fresh.clock.install({ time: NOW });
        page = fresh;
        return context;
    };
    await signIn(USER);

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
    const kpiCard = label => page.locator('.dbx-kpis .kpi').filter({ has: page.locator('.kpi__label', { hasText: label }) });
    const open = async (query, width) => {
        await page.setViewportSize({ width, height: 1000 });
        await page.goto(`${base}/dashboard${query}`);
        await page.locator('.dbx-kpis .kpi__value', { hasText: /₹|No observed sales|No data/ }).first().waitFor({ state: 'attached' });
        await page.locator('.dbx-headcol--total .dbx-headcol__value').waitFor();
        await page.locator('.showroom-perf-table').waitFor();
    };

    /* ── Desktop 1440 ─────────────────────────────────────────────────── */
    await open('', 1440);

    /* D-Main-Dashboard-desktop-1-2: three period cards in one row. */
    const periodCards = page.locator('.dbx-kpis.dbx-kpis--periods > .kpi');
    assert.equal(await periodCards.count(), 3, 'three period cards');
    const labels = await periodCards.locator('.kpi__label').allInnerTexts();
    assert.deepEqual(labels.map(label => label.trim().toUpperCase()), ['TODAY', 'FTD · FOR THE DAY', 'MTD · MONTH TO DATE']);
    const tops = await periodCards.evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().top)));
    assert.equal(new Set(tops).size, 1, `period cards share one row at 1440 (${tops})`);
    assert.doesNotMatch(await text(page.locator('.dbx-kpis')), /Selected-period|Avg Bill/i, 'no Selected-period or Avg Bill card');
    const todayCard = kpiCard('Today');
    const partial = todayCard.locator('.kpi__status [data-today-state="partial"]');
    assert.equal((await text(partial)), 'Partial day', 'Today: Partial day chip in the header status slot');
    assert.equal(await todayCard.locator('.kpi__icon').count(), 0, 'the status chip replaces the icon chip');
    assert.equal((await styleOf(partial, ['color'])).color, await token('--color-warning'), 'Partial day is warning-toned');
    const todaySub = await text(todayCard.locator('.kpi__sub'));
    match(todaySub, /14-Sep-2026 · bills received till 13:40 IST/, todaySub);
    match(todaySub, /46 bills · 5 of 9 open showrooms sent bills so far/, todaySub);
    check('desktop-1-2: Today, FTD, MTD in one row; Partial day status chip; bills till and showrooms so far');

    const ftdCard = kpiCard('FTD');
    const ftdInput = ftdCard.locator('.kpi__status .dbx-ftd-picker input[type="date"]');
    assert.equal(await ftdInput.count(), 1, 'the FTD date picker sits in the FTD card header');
    assert.equal(await ftdInput.inputValue(), FTD_DEFAULT, 'FTD defaults to yesterday in IST');
    assert.equal(await page.locator('input[type="date"][aria-label="FTD date"]').count(), 1, 'no second FTD date field in the filter bar');
    assert.equal(await page.locator('.sales-reporting-filters [data-date-field="ftd"], .app-filter-bar [data-date-field="ftd"]').count(), 0, 'filter bar has no FTD field');
    match(await text(ftdCard.locator('.kpi__sub')), /13-Sep-2026 · one complete business day · IST/);
    await ftdInput.fill('2026-09-10');
    await page.waitForURL(/[?&]ftd=2026-09-10/);
    await ftdCard.locator('.kpi__sub', { hasText: '10-Sep-2026' }).waitFor();
    assert.ok(report.requests.some(entry => entry.endpoint === '/sales/pulse' && entry.from === '2026-09-10' && entry.to === '2026-09-10'),
        'picking a date reads that day');
    check('desktop-1-2: FTD date picker in the card header writes the URL ftd param (OQ-01)');
    await open('', 1440);

    const mtdCard = kpiCard('MTD');
    const mtdSub = await text(mtdCard.locator('.kpi__sub'));
    match(mtdSub, /01-Sep-2026 – 14-Sep-2026 · IST · 14 of 30 days elapsed/, mtdSub);
    match(mtdSub, /50\.0% of ₹1(\.0+)?k target · 2 showrooms with sales · 12 bills/, mtdSub);
    match(await text(mtdCard.locator('.kpi__status')), /Includes today till 13:40 IST/, 'MTD live window label (owner answer 1-19)');
    assert.equal(await mtdCard.locator('.kpi-delta').count(), 0, 'comparisons moved to Sales by head');
    check('desktop-1-2: MTD days elapsed, sale achievement, showrooms with sales and bills');

    /* D-Main-Dashboard-desktop-1-3: Sales by head. */
    assert.equal(await page.locator('#dbx-categories').count(), 0, 'no separate Sales by Category section');
    assert.equal(await page.locator('#dbx-tva').count(), 0, 'no separate Target vs Achievement section');
    const heads = sectionOf('dbx-heads');
    assert.equal(await text(heads.locator('.sov-card__title')), 'Sales by head · MTD');
    match(await text(heads.locator('.sov-card__sub')), /01-Sep → 14-Sep-2026 · actual against September target/i);
    const openSales = heads.getByRole('button', { name: 'Open Sales Dashboard' });
    assert.equal(await openSales.count(), 1, 'ghost Open Sales Dashboard button');
    match(await openSales.getAttribute('class'), /app-button--ghost/);
    const cols = heads.locator('.dbx-headcol');
    assert.deepEqual(await cols.evaluateAll(nodes => nodes.map(node => node.dataset.headCol)), ['total', 'gold-plain', 'diamond-jewellery', 'pjws', 'others']);
    const colBoxes = await cols.evaluateAll(nodes => nodes.map(node => { const rect = node.getBoundingClientRect(); return { top: Math.round(rect.top), width: Math.round(rect.width) }; }));
    assert.equal(new Set(colBoxes.map(entry => entry.top)).size, 1, `five head columns in one row (${JSON.stringify(colBoxes)})`);
    assert.ok(colBoxes[0].width > colBoxes[1].width * 1.7, 'Total sales is about twice as wide');
    const total = heads.locator('[data-head-col="total"]');
    const totalText = await text(total);
    match(totalText, /Total sales ₹4\.87k/, totalText);
    match(totalText, /50\.0% of ₹1(\.0+)?k/, totalText);
    match(totalText, /12 bills · avg ₹406/, totalText);
    match(totalText, /\+6\.8% vs LM 01-Aug–14-Aug-2026 · 2 showrooms/, totalText);
    const mix = total.locator('.dbx-mix__bar[role="img"]');
    match(await mix.getAttribute('aria-label'), /Gold Plain 62\.1%, Diamond 25\.1%, Antique \/ PJWS 9\.7%, Others 3\.0%, Unclassified 0\.1%/);
    assert.equal((await styleOf(mix.locator('[data-mix="gold-plain"]'), ['background-color']))['background-color'], await token('--color-category-gold', 'background-color'));
    const gold = await text(heads.locator('[data-head-col="gold-plain"]'));
    match(gold, /Gold plain ₹3\.02k Target not set 262\.6 g net weight/, gold);
    const diamond = await text(heads.locator('[data-head-col="diamond-jewellery"]'));
    match(diamond, /Diamond ₹1\.22k 43\.3% of ₹300 3\.19 ct diamond weight/, diamond);
    const antique = await text(heads.locator('[data-head-col="pjws"]'));
    match(antique, /Antique \/ PJWS ₹473 40\.0% of ₹150 52\.5 g net weight/, antique);
    const others = await text(heads.locator('[data-head-col="others"]'));
    match(others, /Others ₹148 Target not set 2 source lines/, others);
    assert.equal(await heads.locator('[data-head-col*="kitty"]').count(), 0, 'Kitty is not in Sales by head');
    const note = await text(heads.locator('.dbx-headgrid__note'));
    match(note, /Head sales plus ₹5 unclassified \(1 line, no main category\) add up to Total sales/, note);
    match(note, /Antique and PJWS are one head · head targets \(₹450\) are set separately from showroom totals \(₹1(\.0+)?k\)/, note);
    check('desktop-1-3: Sales by head, five columns, head targets, Target not set, mix bar, footnote, no Kitty head');

    /* D-Main-Dashboard-desktop-1-8 / mobile-39-8: neutral ink, dashed unknown. */
    const fill = heads.locator('[data-head-col="diamond-jewellery"] .dbx-bar__fill');
    assert.equal((await styleOf(fill, ['background-color']))['background-color'], await token('--color-text-soft', 'background-color'), 'bar fill is neutral ink');
    assert.equal((await styleOf(heads.locator('[data-head-col="diamond-jewellery"] .dbx-pct'), ['color'])).color, await token('--color-text'), 'percentage is ink');
    const dashed = heads.locator('[data-head-col="gold-plain"] .dbx-bar');
    const dashedStyle = await styleOf(dashed, ['visibility', 'background-image', 'display']);
    assert.equal(dashedStyle.visibility, 'visible');
    match(dashedStyle['background-image'], /repeating-linear-gradient/, 'Target not set draws a dashed track');
    assert.ok((await box(dashed)).height > 0, 'the dashed track has height');
    const sheetsHealth = await page.evaluate(() => {
        const found = [];
        for (const sheet of document.styleSheets) {
            let rules;
            try { rules = sheet.cssRules; } catch { continue; }
            for (const rule of rules) if (/\.dbx-(bar|pct)\.is-(low|warm|good)/.test(rule.selectorText || '')) found.push(rule.selectorText);
        }
        return found;
    });
    assert.deepEqual(sheetsHealth, [], 'no health colour rules for bars or percentages');
    check('desktop-1-8 / mobile-39-8: neutral ink bars and percentages, dashed empty track');

    /* D-Main-Dashboard-desktop-1-5: Kitty · MTD. */
    const kittySection = sectionOf('dbx-kitty');
    assert.equal(await text(kittySection.locator('.sov-card__title')), 'Kitty · MTD');
    match(await text(kittySection), /Scheme business · reported beside invoice sales, never inside them/i);
    match(await text(kittySection), /Not added to Total Sales/);
    const kittyCards = kittySection.locator('.dbx-kitty-kpi');
    assert.equal(await kittyCards.count(), 4, 'four Kitty figures');
    const kittyTops = await kittyCards.evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().top)));
    assert.equal(new Set(kittyTops).size, 1, 'Kitty figures in one row at 1440');
    match(await text(kittySection.locator('[data-kitty="gross"]')), /Gross new Kitty value ₹50 50\.0% of ₹100 target/);
    match(await text(kittySection.locator('[data-kitty="accounts"]')), /New accounts opened 4 Each one queues a thank-you call for the enrolling RSO/);
    match(await text(kittySection.locator('[data-kitty="collections"]')), /Collection · collection_value ₹90 Amount as recorded in JewelDB · meaning not yet confirmed/);
    match(await text(kittySection.locator('[data-kitty="linked"]')), /Linked invoice sales Source not configured/);
    assert.doesNotMatch(await text(kittySection), /Redeemed into bills|Installment collections/, 'no unconfirmed plain-language labels');
    match(await text(kittySection.locator('[data-kitty-synced]')), /Kitty synced 14-Sep-2026 06:12 IST/);
    const disclosure = kittySection.locator('.dbx-disclosure');
    assert.equal(await disclosure.getAttribute('aria-expanded'), 'false');
    assert.equal(await kittySection.locator('#dbx-kitty-source').isVisible(), false, 'pre-matured and net stay behind the disclosure');
    await disclosure.click();
    assert.equal(await disclosure.getAttribute('aria-expanded'), 'true');
    match(await text(kittySection.locator('#dbx-kitty-source')), /pre_value_total ₹7.*net_value_total ₹11/);
    check('desktop-1-5: Kitty · MTD headline with target, accounts, collection_value, linked source, disclosure');

    /* D-Main-Dashboard-desktop-1-4: Showroom performance. */
    const perf = sectionOf('dbx-showrooms');
    assert.equal(await text(perf.locator('.sov-card__title')), 'Showroom performance · MTD');
    match(await text(perf), /4 showrooms in roster · expand a row for head targets and drill-down/i);
    const row = code => perf.locator('.app-data-table__table tbody tr', { has: page.locator('.dbx-code', { hasText: new RegExp(`^${code}$`) }) });
    const headers = (await perf.locator('.app-data-table__table thead th').allInnerTexts()).map(value => value.trim().toUpperCase());
    assert.deepEqual(headers, ['SHOWROOM', 'TOTAL SALES', 'TARGET', 'ACHIEVEMENT', 'GOLD PLAIN', 'DIAMOND', 'ANTIQUE / PJWS', 'OTHERS', 'KITTY NEW · SEPARATE', 'COVERAGE', 'DETAILS']);
    assert.equal(await perf.locator('thead th.app-data-table__expand-head .sr-only').count(), 1, 'the expand column header is visually hidden');
    assert.equal(await row('QA4').locator('.app-data-table__expand-button').count(), 0, 'a not-open showroom has no expand toggle');
    const chevron = row('QA1').locator('.app-data-table__expand-button--icon');
    const chevronBox = await box(chevron);
    assert.ok(chevronBox.width >= 44 && chevronBox.height >= 44 && chevronBox.width <= 52, `icon-only 44px chevron (${chevronBox.width} x ${chevronBox.height})`);
    assert.equal((await chevron.innerText()).trim(), '', 'the chevron has no visible text');
    assert.equal(await perf.locator('.showroom-target-table__summary, .showroom-target-table__context').count(), 0, 'no selection strip or context lines');
    assert.equal(await perf.locator('.showroom-target-table__footnote').count(), 1, 'one footnote');
    const qa1 = await text(row('QA1'));
    match(qa1, /QA1 Synthetic Showroom One ₹300 ₹600 50\.0% ₹170 ₹80 ₹40 ₹8 ₹30 Observed/, qa1);
    assert.doesNotMatch(qa1, /Observed records|Trading since/, 'no sub-line for an ordinary showroom');
    match(await text(row('QA2')), /Trading since 02-Sep-2026/, 'trading since a date inside the month');
    const qa3 = await text(row('QA3'));
    match(qa3, /No actual records this month.*No data ₹500 Excluded · no records No data No data No data No data No data Missing records/, qa3);
    match(await text(row('QA4')), /Opens 01-Oct-2026/, 'not-open showroom shows when it opens');
    const tableScroll = await perf.locator('.app-data-table__desktop').evaluate(node => node.scrollWidth - node.clientWidth);
    report.measurements.tableOverflow1440 = tableScroll;
    report.measurements.columnWidths = await perf.locator('.app-data-table__table thead th').evaluateAll(nodes => nodes.map(node => `${node.innerText.trim()}:${Math.round(node.getBoundingClientRect().width)}`));
    assert.ok(tableScroll <= 1, `the showroom table fits 1440 without scrolling (${tableScroll}px over)`);
    const nameFits = await row('QA2').locator('.showroom-identity__note').evaluate(node => node.scrollWidth <= node.clientWidth + 1);
    assert.ok(nameFits, 'an exception sub-line is not truncated');
    const qa1Height = (await box(row('QA1'))).height;
    report.measurements.qa1RowHeight = qa1Height;
    assert.ok(qa1Height <= 64, `an ordinary row stays compact (${qa1Height}px)`);
    const kittyCell = row('QA1').locator('td.showroom-target-table__kitty-col');
    assert.equal((await styleOf(kittyCell, ['border-left-width']))['border-left-width'], '1px', 'Kitty column sits behind a divider');
    const footer = await text(perf.locator('tfoot tr.app-data-table__summary-row'));
    match(footer, /Observed total · 2 showrooms ₹500 ₹1(\.0+)?k 50\.0% ₹295 ₹130 ₹60 ₹13 ₹50 · not in total 2 of 3 open/, footer);
    const footnote = await text(perf.locator('.showroom-target-table__footnote'));
    match(footnote, /never an average of percentages\. QA3's ₹500 target stays out until its records arrive\. ₹2 of unclassified sales/, footnote);
    match(perf.locator('.app-pagination').first() ? await text(perf.locator('.app-pagination').first()) : '', /Records:? ?4/i);
    check('desktop-1-4: canvas columns, exception-only sub-lines, Excluded / Opens, Kitty divider, observed total, one footnote');

    /* D-Main-Dashboard-desktop-1-6: the expanded row. */
    state.ftdDetailError = true;
    await row('QA1').getByRole('button', { name: /Show QA1/ }).click();
    const detail = perf.locator('.showroom-perf-detail');
    await detail.waitFor();
    const blocks = detail.locator('.showroom-perf-detail__block');
    assert.equal(await blocks.count(), 3, 'three blocks');
    const blockTops = await blocks.evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().top)));
    assert.equal(new Set(blockTops).size, 1, 'one band of three blocks');
    const headsText = await text(detail.locator('.showroom-perf-detail__heads'));
    match(headsText, /Gold plain ₹170 Target not set/, headsText);
    match(headsText, /Diamond ₹80 of ₹200 40\.0%/, headsText);
    match(headsText, /Antique \/ PJWS ₹40 of ₹100 40\.0%/, headsText);
    match(headsText, /Others ₹8 Target not set/, headsText);
    match(headsText, /Kitty gross new ₹30 of ₹60 50\.0%/, headsText);
    match(await text(detail), /Head targets · set separately from the ₹600 showroom target/);
    await detail.locator('[data-period="mtd"] dd', { hasText: '₹' }).waitFor();
    await detail.locator('[data-period="ftd"] dd', { hasText: 'Not available' }).waitFor();
    const periodsText = await text(detail.locator('.showroom-perf-detail__periods'));
    match(periodsText, /Today · partial day ₹1\.2k · 5 bills · partial/, periodsText);
    match(periodsText, /FTD · 13-Sep-2026 Not available/, 'a failed period read says Not available, never ₹0');
    match(periodsText, /MTD · Month to date · 01-Sep–14-Sep-2026 ₹30k · 21 bills/, periodsText);
    match(periodsText, /Average bill · MTD ₹1\.43k/, periodsText);
    const detailCalls = requests('/sales/branch/QA1');
    assert.deepEqual([...new Set(detailCalls.map(entry => `${entry.from}|${entry.to}`))].sort(),
        ['2026-09-01|2026-09-14', '2026-09-13|2026-09-13', '2026-09-14|2026-09-14'], 'periods read on expand for today, FTD and MTD');
    const links = await detail.locator('.showroom-perf-detail__links .app-button').allInnerTexts();
    /* PREMISE CHANGED by the owner's OB-15 (batch 10, 21-Sep-2026): the MTD
       bills drill is now the FIRST link. Its count is the SAME 21 bills the
       MTD period line above reads, and the request set asserted just above
       proves it came from that cached read rather than a second one. */
    assert.deepEqual(links.map(value => value.trim()),
        ['Open 21 MTD bills', 'Showroom sales report', 'Open achievement', 'Edit head targets']);
    const detailHeight = (await box(perf.locator('.app-data-table__expanded-row'))).height;
    report.measurements.expandedRowHeight = detailHeight;
    assert.ok(detailHeight <= 320, `expanded row stays a compact band (${detailHeight}px)`);
    report.measurements.ftdPeriodBeforeShot = await text(detail.locator('[data-period="ftd"] dd'));
    await page.screenshot({ path: path.join(out, 'design-r2-g1-1440.png'), fullPage: true });
    report.measurements.ftdPeriodAfterShot = await text(detail.locator('[data-period="ftd"] dd'));
    report.measurements.branchDetailCalls = requests('/sales/branch/QA1').length;
    state.ftdDetailError = false;
    check('desktop-1-6: head targets, lazily-read periods (Not available on failure), drill links, one band');
    assert.ok(await noOverflow(), '1440: no horizontal scroll');

    /* ── Tablet widths: three period cards in a row, nothing overflows ── */
    for (const width of [768, 1024]) {
        await open('', width);
        const widthTops = await page.locator('.dbx-kpis.dbx-kpis--periods > .kpi').evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().top)));
        assert.equal(widthTops.length, 3, `${width}: three period cards`);
        assert.equal(new Set(widthTops).size, 1, `${width}: period cards share one row (${widthTops})`);
        const totalBox = await box(page.locator('[data-head-col="total"]'));
        const goldBox = await box(page.locator('[data-head-col="gold-plain"]'));
        if (width < 1024) assert.ok(goldBox.y > totalBox.y, `${width}: Total sales sits on its own row above the heads`);
        else assert.equal(Math.round(goldBox.y), Math.round(totalBox.y), `${width}: the five head columns share one row`);
        assert.ok(await noOverflow(), `${width}: no horizontal page scroll`);
        await page.screenshot({ path: path.join(out, `design-r2-g1-${width}.png`), fullPage: false });
    }
    check('tablet 768 / 1024: three period cards in a row; Total sales above a 2-column head grid at 768, one row from 1024; no page overflow');

    /* ── Phone 390 ─────────────────────────────────────────────────────── */
    await open('', 390);
    const tabs = await page.locator('.dbx-period-tabs [role="tab"]').allInnerTexts();
    assert.deepEqual(tabs.map(value => value.trim().toUpperCase()), ['TODAY', 'FTD', 'MTD']);
    const phoneCols = await page.locator('.dbx-headcol').evaluateAll(nodes => nodes.map(node => {
        const rect = node.getBoundingClientRect();
        return { id: node.dataset.headCol, top: Math.round(rect.top), left: Math.round(rect.left), width: Math.round(rect.width) };
    }));
    const byId = Object.fromEntries(phoneCols.map(entry => [entry.id, entry]));
    assert.ok(byId.total.width > byId['gold-plain'].width * 1.7, 'Total sales spans the row on phones');
    assert.equal(byId['gold-plain'].top, byId['diamond-jewellery'].top, 'Gold plain and Diamond share a row');
    assert.equal(byId.pjws.top, byId.others.top, 'Antique / PJWS and Others share a row');
    assert.ok(byId.pjws.top > byId['gold-plain'].top, 'heads form a 2 × 2 grid');
    check('mobile-39-4: head values as a compact 2 × 2 grid under Total sales');

    const cards = page.locator('.showroom-perf-table .app-data-table__mobile-record');
    await cards.first().waitFor();
    assert.equal(await cards.count(), 4);
    const qa1Card = cards.filter({ has: page.locator('.dbx-code', { hasText: /^QA1$/ }) });
    const qa1CardText = await text(qa1Card);
    match(qa1CardText, /QA1 Synthetic Showroom One SALES ₹300 TARGET ₹600 ACHV\. 50\.0%/i, qa1CardText);
    assert.doesNotMatch(qa1CardText, /Observed|Kitty|Share of selection|Details/, 'no Observed chip, Kitty, share or Details footer on a phone card');
    const qa1CardHeight = (await box(qa1Card)).height;
    report.measurements.phoneCardHeight = qa1CardHeight;
    assert.ok(qa1CardHeight <= 150, `phone card stays compact (${qa1CardHeight}px)`);
    const listColumns = await qa1Card.locator('.mobile-data-card__list').evaluate(node => getComputedStyle(node).gridTemplateColumns.split(' ').length);
    assert.equal(listColumns, 3, 'Sales / Target / Achv. in three columns');
    const expand = qa1Card.locator('.mobile-data-card__head .app-data-table__expand-button--head');
    assert.equal(await expand.count(), 1, 'the chevron sits in the card header');
    const expandBox = await box(expand);
    assert.ok(expandBox.width >= 44 && expandBox.height >= 44, `44 × 44 expand button (${expandBox.width} × ${expandBox.height})`);
    assert.equal(await expand.getAttribute('aria-expanded'), 'false');
    match(await expand.getAttribute('aria-label'), /^Show QA1/);
    const qa3Card = cards.filter({ has: page.locator('.dbx-code', { hasText: /^QA3$/ }) });
    match(await text(qa3Card), /Missing records.*Excluded · no records/, 'exception chip only where needed');
    match(await text(cards.filter({ has: page.locator('.dbx-code', { hasText: /^QA4$/ }) })), /Not open yet.*Opens 01-Oct-2026/);
    check('mobile-39-1: compact showroom cards, three figures, chip only for exceptions, 44px header chevron');

    await expand.click();
    assert.equal(await expand.getAttribute('aria-expanded'), 'true');
    const panel = page.locator(`#${await expand.getAttribute('aria-controls')}`);
    await panel.waitFor();
    const compactCards = panel.locator('.showroom-target-detail__card');
    assert.equal(await compactCards.count(), 1, 'one compact card');
    const compactText = await text(panel);
    match(compactText, /Gold Plain ₹170 Diamond ₹80 · 40\.0% Antique \/ PJWS ₹40 · 40\.0% Others ₹8 Unclassified ₹2 Kitty gross new ₹30 · 50\.0% Share of selection 60\.0%/, compactText);
    const openShowroom = panel.getByRole('button', { name: 'Open showroom QA1' });
    const openBox = await box(openShowroom);
    assert.ok(openBox.height >= 44, 'Open showroom is 44px tall');
    const panelHeight = (await box(panel)).height;
    report.measurements.phoneExpandedHeight = panelHeight;
    assert.ok(panelHeight <= 520, `the phone detail stays compact (${panelHeight}px)`);
    assert.equal(await panel.locator('.showroom-perf-detail__periods').count(), 0, 'phones do not read the per-showroom periods');
    await page.screenshot({ path: path.join(out, 'design-r2-g1-390.png'), fullPage: true });
    assert.ok(await noOverflow(), '390: no horizontal scroll');
    check('mobile-39-15: one compact expanded card with head achievements, Kitty and share, then full-width buttons');

    /* ── Targets error ────────────────────────────────────────────────── */
    state.mode = 'target-error';
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${base}/dashboard?from=2026-09-01&to=2026-09-13`);
    await page.getByRole('button', { name: 'Retry targets' }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Retry targets' }).count(), 1, 'one Retry targets');
    await page.locator('[data-head-col="diamond-jewellery"] [data-head-target="error"]').waitFor();
    match(await text(page.locator('[data-head-col="diamond-jewellery"]')), /Target unavailable/);
    match(await text(page.locator('[data-head-col="gold-plain"]')), /Target not set/, 'no target head still reads Target not set');
    match(await text(sectionOf('dbx-kitty')), /Unavailable · targets could not load/);
    match(await text(sectionOf('dbx-showrooms')), /Unavailable · targets could not load/);
    assert.equal(await text(sectionOf('dbx-heads').locator('.sov-card__title')), 'Sales by head · Selected period');
    check('targets error: one Retry targets; sales figures stay; Kitty and Showroom performance read Unavailable');

    /* ── RSO ('user'): target figures never ride on the sales pulse ────────
       The showroom-scope note, 'My targets' and the head target lines all come
       from /targets/dashboard, so an empty or failed sales read must leave
       every one of them on show (OQ-18). An RSO early in a month, or a quiet
       counter, is exactly the common case. */
    state.mode = 'ok';
    state.ownSales = true;
    state.salesObserved = false;      // the applied range has no observed lines
    const rsoContext = await signIn(RSO);
    await open('', 1440);

    const periodLabels = await page.locator('.dbx-kpis.dbx-kpis--periods > .kpi .kpi__label').allInnerTexts();
    assert.deepEqual(periodLabels.map(label => label.trim().toUpperCase()),
        ['TODAY · MY SALES', 'FTD · FOR THE DAY · MY SALES', 'MTD · MONTH TO DATE · MY SALES'],
        'every period card names the own-sales scope');
    const scopeNote = page.locator('.dbx-scope-note');
    assert.equal(await scopeNote.count(), 1, 'one showroom-scope note');
    match(await text(scopeNote), /Showroom total \(all RSOs\) · target achievement covers every RSO in your showroom; the sales figures show your own sales/);
    assert.equal(await sectionOf('dbx-heads').locator('.dbx-scope-note').count(), 0,
        'the scope note is not inside the pulse-driven Sales by head card');

    const mine = sectionOf('dbx-my-targets');
    assert.equal(await mine.count(), 1, 'My targets is its own section, not a child of Sales by head');
    match(await text(mine.locator('.sov-card__title')), /My targets · Sep 2026/);
    const mineText = await text(mine);
    match(mineText, /Sale ₹120 \/ ₹300 40\.0%/, mineText);
    match(mineText, /Diamond ₹30 \/ ₹100 30\.0%/, mineText);
    match(mineText, /Antique \/ PJWS No data \/ Target not set Not available/, mineText);
    match(mineText, /Kitty ₹10 \/ ₹40 25\.0%/, mineText);
    match(await text(mine.locator('.dbx-code--emp')), /^153$/, 'the emp code chip stays with the block');
    assert.equal(await sectionOf('dbx-heads').locator('.dbx-myrso__grid').count(), 0, 'My targets left the pulse-driven card');

    /* The pulse loaded with nothing observed: the head targets are still here
       and every amount says so instead of reading ₹0. */
    assert.equal(await page.locator('[data-heads-state="no-observed-sales"]').count(), 1, 'the card says why the amounts are missing');
    const emptyHeads = await text(sectionOf('dbx-heads'));
    /* The amount is the RSO's own sales while the target is the showroom's, so
       the target line says "showroom target" exactly as the MTD card does. */
    match(await text(page.locator('[data-head-col="total"]')), /Total sales · My sales No observed sales 50\.0% of ₹1(\.0+)?k showroom target/, emptyHeads);
    match(await text(page.locator('[data-head-col="diamond-jewellery"]')), /Diamond No observed sales 43\.3% of ₹300 showroom target/,
        'a Diamond head target survives a sales range with no observed lines');
    match(await text(page.locator('[data-head-col="pjws"]')), /Antique \/ PJWS No observed sales 40\.0% of ₹150 showroom target/, emptyHeads);
    match(await text(page.locator('[data-head-col="gold-plain"]')), /Gold plain No observed sales Target not set/, emptyHeads);
    /* The grid alone: the note above it quotes “never ₹0” on purpose. */
    assert.doesNotMatch(await text(page.locator('.dbx-headgrid')), /₹0(?![\d.])/,
        'no amount reads ₹0 for a range without observed sales');
    match(await text(sectionOf('dbx-heads').locator('.dbx-headgrid__note')),
        /Unclassified sales not reported, so the head sales cannot be reconciled with Total sales · unclassified lines not reported/,
        'an unknown unclassified amount is never reported as a reconciled zero');
    check('RSO, empty sales pulse: My targets, the scope note and the head targets all stay; no amount reads ₹0');

    /* The expanded row: /sales/branch/:code is own-sales for this role while
       the head targets and columns beside it are the showroom total. */
    const rsoPerf = sectionOf('dbx-showrooms');
    await rsoPerf.locator('.app-data-table__table tbody tr', { has: page.locator('.dbx-code', { hasText: /^QA1$/ }) })
        .getByRole('button', { name: /Show QA1/ }).click();
    const rsoDetail = rsoPerf.locator('.showroom-perf-detail');
    await rsoDetail.waitFor();
    const periodsLabel = rsoDetail.locator('[data-periods-scope]');
    assert.equal(await periodsLabel.getAttribute('data-periods-scope'), 'own_sales');
    match(await text(periodsLabel), /Periods · my sales/, 'the period band names its own-sales scope');
    match(await periodsLabel.getAttribute('title'), /showroom total \(all RSOs\)/,
        'the title says the figures beside it are the showroom total');
    match(await text(rsoDetail), /Head targets · set separately from the ₹600 showroom target/);
    await page.screenshot({ path: path.join(out, 'design-r2-g1-rso-1440.png'), fullPage: true });
    check('RSO expanded row: Periods · my sales beside the showroom-total head targets (OQ-13 scope)');

    /* The same blocks on a phone, where they are page-level children now. */
    await open('', 390);
    assert.equal(await sectionOf('dbx-my-targets').count(), 1, '390: My targets is its own section here too');
    assert.equal(await page.locator('.dbx-scope-note').count(), 1, '390: the scope note stays');
    match(await text(sectionOf('dbx-my-targets')), /Sale ₹120 \/ ₹300 40\.0%/);
    assert.ok(await noOverflow(), '390: no horizontal scroll for an RSO');
    await page.screenshot({ path: path.join(out, 'design-r2-g1-rso-390.png'), fullPage: true });
    check('RSO at 390: the scope note and My targets survive the phone layout with no page overflow');

    /* A failed sales read is the other half of the same rule. */
    state.pulseError = true;
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${base}/dashboard`);
    await page.locator('.showroom-perf-table').waitFor();
    await page.clock.runFor(4000);          // let the one retry (1.5s) fall due
    await page.locator('[data-heads-state="sales-error"]').waitFor();
    match(await text(page.locator('[data-head-col="diamond-jewellery"]')), /Diamond No data 43\.3% of ₹300 showroom target/,
        'a failed sales read never hides the head targets');
    assert.equal(await sectionOf('dbx-my-targets').count(), 1, 'My targets survives a failed sales read');
    assert.equal(await scopeNote.count(), 1, 'the scope note survives a failed sales read');
    assert.doesNotMatch(await text(page.locator('.dbx-headgrid')), /₹0(?![\d.])/, 'a failed sales read never invents ₹0');
    await page.screenshot({ path: path.join(out, 'design-r2-g1-rso-sales-error-1440.png'), fullPage: true });
    check('RSO, failed sales pulse: the targets-driven blocks stay and amounts read No data');
    state.pulseError = false;
    state.salesObserved = true;
    state.ownSales = false;
    await rsoContext.close();

    assert.deepEqual(report.writes, [], 'no writes except POST /api/events/ticket');
    assert.deepEqual(report.errors, []);
} catch (error) {
    report.failure = error.message;
    await page?.screenshot({ path: path.join(out, 'design-r2-g1-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(out, 'design-r2-g1-browser.json'), JSON.stringify({ ...report, requests: report.requests.length }, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, measurements: report.measurements, errors: report.errors }));
