import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { sweepPhoneLayout } from './helpers/mobile-probe.mjs';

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

   Batch-18 anvatrix Home (owner-approved): period, head and Kitty figures are
   Stat tiles (.ax-stat), sections are <section id> with an h2, showroom rows
   are RecordList cards read from /sales/showrooms-range, notes are Banners,
   and phone checks run in a touch context (a coarse pointer, as phones
   report). Round-2 business features the new page no longer has are collected
   in `dropped` and fail the run at the end (an owner question, not design).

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
/* /sales/showrooms-range rows (salesInsights.showroomsByRange): QA3 sent no
   records (coverage false → "No data", never ₹0); QA4 opens after the range. */
const mixRow = (code, name, value, bills, mix) => ({ branch_code: code, branch_name: name, coverage: true, coverage_state: 'data_present', value, bills,
    pieces: bills, avg_ticket: Math.round(value / bills), by_category: [
        { slug: 'gold-plain', value: mix[0] }, { slug: 'diamond-jewellery', value: mix[1] }, { slug: 'pjws', value: mix[2] },
        { slug: 'others', value: mix[3], unclassified: { value: mix[4], pieces: mix[4] ? 1 : 0 } }] });
const noRecords = (code, name, coverageState) => ({ branch_code: code, branch_name: name, coverage: false, coverage_state: coverageState, value: null, bills: null,
    pieces: null, avg_ticket: null, by_category: ['gold-plain', 'diamond-jewellery', 'pjws', 'others'].map(slug => ({ slug, value: null })) });
/* Each row carries its showroom's trading date, as the server sends it
   (active_since), so QA2 reads "Trading since" and QA4 "Opens" (HOME-28). */
const showroomsRange = () => ({ total: 4, page: 1, perPage: 50, pages: 1, rows: [
    mixRow('QA1', 'Synthetic Showroom One', 300, 5, [170, 80, 40, 10, 2]),
    mixRow('QA2', 'Synthetic Showroom Two', 200, 4, [125, 50, 20, 5, 0]),
    noRecords('QA3', 'Synthetic Showroom Three', 'missing'),
    noRecords('QA4', 'Synthetic Showroom Four', 'not_open')]
    .map(row => ({ ...row, active_since: STORES.find(store => store.branch_code === row.branch_code).active_since })) });
/* /sales/kitty-window (kittyWindow.service.js): Kitty is stored per month
   here (no day grain), so a range is answered by the month that covers it,
   so far, marked exact only when the range IS that month. */
const kittyWindowFor = (from) => {
    const month = from.slice(0, 7);
    const end = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const window = { available: true, from: `${month}-01`, to: end < TODAY ? end : TODAY, exact: false,
        soFar: end >= TODAY, pieces: [{ month, kind: 'month', periodNos: [], start: `${month}-01`, end }] };
    const stores = STORES.map(row => ({ branch_id: row.branch_id, branch_code: row.branch_code, status: 'ok',
        gross_new_value: row.kitty?.grossNewValue ?? null, new_accounts: row.kitty?.newAccounts ?? null }));
    const observed = stores.filter(row => row.gross_new_value != null);
    const sum = key => observed.reduce((total, row) => total + Number(row[key] ?? 0), 0);
    return { range: { from, to: from }, today: TODAY, selection: { branchCodes: [], valid: true },
        kitty: { status: 'ok', window, stores, total: { gross_new_value: sum('gross_new_value'), new_accounts: sum('new_accounts'),
            observedShowrooms: observed.length, eligibleShowrooms: stores.length } },
        collection: { status: 'ok', window, stores: [], total: { collection_value: 180, observedShowrooms: observed.length, eligibleShowrooms: stores.length } } };
};
const dropped = [];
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
        if (endpoint === '/sales/showrooms-range') data = showroomsRange();
        if (endpoint === '/sales/kitty-window') data = kittyWindowFor(from);
        if (endpoint === '/sales/branches-trend') data = trend();
        /* OB-21: the founder figures on their own endpoint. */
        if (endpoint === '/sales/founder-insights') data = trend().founderFlows;
        return route.fulfill({ status: 200, json: data });
    };
    /* One signed-in user per context, so the same stubs can serve the RSO case
       below. `page` always names the live page, so the helpers and the failure
       screenshot follow it. */
    const signIn = async (who, options = {}) => {
        state.user = who;
        const context = await browser.newContext({ timezoneId: 'Asia/Kolkata', reducedMotion: 'reduce', ...options });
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
    const sectionOf = id => page.locator(`section#${id}`);
    const kpiCard = label => page.locator('#dbx-periods > .ax-stat').filter({ has: page.locator('.ax-stat-eyebrow', { hasText: label }) });
    const settle = async () => {
        await page.locator('#dbx-periods .ax-stat-value', { hasText: /₹|No observed sales|No data/ }).first().waitFor({ state: 'attached' });
        await page.locator('[data-head-col="total"] .ax-stat-value').waitFor();
        await page.locator('#dbx-showrooms .ax-list-card, #dbx-showrooms .ax-empty').first().waitFor();
    };
    const open = async (query, width) => {
        await page.setViewportSize({ width, height: 1000 });
        await page.goto(`${base}/dashboard${query}`);
        await settle();
    };
    /* A phone: its own touch context for the signed-in user. */
    const phoneOpen = async () => {
        await signIn(state.user, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
        await page.goto(`${base}/dashboard`);
        await settle();
    };

    /* ── Desktop 1440 ─────────────────────────────────────────────────── */
    await open('', 1440);

    /* D-Main-Dashboard-desktop-1-2: three period figures in one row. */
    const periodCards = page.locator('#dbx-periods > .ax-stat');
    assert.equal(await periodCards.count(), 3, 'three period cards');
    const labels = await periodCards.locator('.ax-stat-eyebrow').allInnerTexts();
    assert.deepEqual(labels.map(label => label.trim().toUpperCase()), ['TODAY', 'FTD · FOR THE DAY', 'MTD · MONTH TO DATE']);
    // Retired: pre-batch-18 design (the three period cards sharing one row at 1440; the anvatrix field grid wraps them).
    assert.doesNotMatch(await text(page.locator('#dbx-periods')), /Selected-period|Avg Bill/i, 'no Selected-period or Avg Bill card');
    const todayCard = kpiCard('Today');
    const todaySub = await text(todayCard.locator('.ax-stat-foot'));
    /* HOME-09 (restored 25-Sep-2026): the date beside Partial day, and "46 bills". */
    match(todaySub, /^Partial day · 14-Sep-2026 · bills received till 13:40 IST · 46 bills · 5 of 9 open showrooms sent bills so far$/, todaySub);
    // Retired: pre-batch-18 design (the Partial day status chip in the card header in --color-warning).
    check('desktop-1-2: Today, FTD, MTD; Partial day, bills till and showrooms so far');

    const ftdCard = kpiCard('FTD');
    const ftdInput = page.getByRole('group', { name: 'Home filters' }).getByRole('textbox', { name: 'FTD date', exact: true });
    assert.equal(await ftdInput.count(), 1, 'one FTD date field, in the filter bar');
    assert.equal(await ftdInput.inputValue(), '13-Sep-2026', 'FTD defaults to yesterday in IST');
    /* HOME-10 / HOME-11 (restored): bills, average bill, the showrooms that
       sent sales, and the same date last month and last year. */
    assert.equal(await text(ftdCard.locator('.ax-stat-foot')),
        '13-Sep-2026 · IST · 12 bills · avg ₹406 · 2 of 3 open showrooms sent sales · +6.8% vs 13-Aug · 2 showrooms · ₹4.9K vs ₹4.6K · −2.0% vs 13-Sep-2025 · 2 showrooms · ₹4.9K vs ₹5K');
    /* HOME-37: the exact pair behind each compact comparison is its hover title. */
    assert.deepEqual(await ftdCard.locator('.ax-stat-foot [title]').evaluateAll(nodes => nodes.map(node => node.title)),
        ['₹4,866 vs ₹4,556', '₹4,866 vs ₹4,965']);
    // Retired: pre-batch-18 design (the FTD date picker inside the FTD card header; it is the "FTD date" filter now).
    /* OQ-01: the URL's ftd param is the FTD business date — the card and the read follow it. */
    await open('?ftd=2026-09-10', 1440);
    await ftdCard.locator('.ax-stat-foot', { hasText: '10-Sep-2026' }).waitFor();
    assert.equal(await ftdInput.inputValue(), '10-Sep-2026', 'the FTD field shows the URL date');
    assert.ok(report.requests.some(entry => entry.endpoint === '/sales/pulse' && entry.from === '2026-09-10' && entry.to === '2026-09-10'),
        'an FTD date reads that one day');
    check('desktop-1-2: the URL ftd param drives the FTD card and its one-day read (OQ-01)');
    await open('', 1440);

    const mtdCard = kpiCard('MTD');
    const mtdSub = await text(mtdCard.locator('.ax-stat-foot'));
    match(mtdSub, /01-Sep-2026 – 14-Sep-2026 · IST · Includes today till 13:40 IST · 50\.0% of ₹1(\.0+)?K target/, mtdSub);
    /* HOME-12 (restored): days elapsed, showrooms with sales and bills. */
    match(mtdSub, / · 14 of 30 days elapsed · 2 showrooms with sales · 12 bills$/, mtdSub);
    check('desktop-1-2: MTD window, live-window label (owner answer 1-19) and sale achievement');

    /* D-Main-Dashboard-desktop-1-3: Sales by head. */
    assert.equal(await page.locator('#dbx-categories').count(), 0, 'no separate Sales by Category section');
    assert.equal(await page.locator('#dbx-tva').count(), 0, 'no separate Target vs Achievement section');
    const heads = sectionOf('dbx-heads');
    assert.equal(await text(heads.locator('h2')), 'Sales by head · MTD');
    match(await text(heads.locator('.ax-section-sub--provenance')), /01-Sep-2026 – 14-Sep-2026 · IST · actual against Sep 2026 target/i);
    assert.equal(await heads.getByRole('button', { name: 'Open Sales Dashboard' }).count(), 1, 'Open Sales Dashboard');
    const cols = heads.locator('[data-head-col]');
    assert.deepEqual(await cols.evaluateAll(nodes => nodes.map(node => node.dataset.headCol)), ['total', 'gold-plain', 'diamond-jewellery', 'pjws', 'others']);
    const totalText = await text(heads.locator('[data-head-col="total"]'));
    match(totalText, /Total sales ₹4\.9K/, totalText);
    match(totalText, /12 bills · avg ₹406/, totalText);
    match(totalText, /50\.0% of ₹1(\.0+)?K target/, totalText);
    match(await text(heads.locator('[data-head-col="gold-plain"]')), /Gold plain ₹3(\.0)?K .*Target not set/);
    match(await text(heads.locator('[data-head-col="diamond-jewellery"]')), /Diamond ₹1\.2K .*43\.3% of ₹300/);
    match(await text(heads.locator('[data-head-col="pjws"]')), /Antique \/ PJWS ₹473 .*40\.0% of ₹150/);
    match(await text(heads.locator('[data-head-col="others"]')), /Others ₹148 .*Target not set/);
    assert.equal(await heads.locator('[data-head-col*="kitty"]').count(), 0, 'Kitty is not in Sales by head');
    const note = await text(heads.locator('.ax-pagehead'));
    match(note, /Kitty is not inside Total sales/, note);
    /* The heads leave out sales with no main category: the card says how much. */
    match(note, /Head sales plus ₹5 unclassified \(1 line, no main category\) add up to Total sales/, note);
    /* HOME-16 (restored): each head's weight (or source lines) and its share
       of Total sales, in words; HOME-17: the heads footnote. */
    const headFoot = async slug => text(heads.locator(`[data-head-col="${slug}"] .ax-stat-foot`));
    match(await headFoot('gold-plain'), / · 262\.6 g net weight · 62\.1% of Total sales$/);
    match(await headFoot('diamond-jewellery'), / · 3\.19 ct diamond weight · 25\.1% of Total sales$/);
    match(await headFoot('pjws'), / · 52\.5 g net weight · 9\.7% of Total sales$/);
    match(await headFoot('others'), / · 2 source lines · 3\.0% of Total sales$/);
    match(note, /Antique and PJWS are one head · head targets \(₹450\) are set separately from showroom totals \(₹1K\) · Gold plain and Others have no target head/, note);
    // Retired: pre-batch-18 design (the category-mix bar and --color-category-gold swatch; neutral ink / dashed achievement bars).
    check('desktop-1-3: Sales by head, five columns, head targets, weights and shares, Target not set, unclassified disclosure, footnote, no Kitty head');

    /* D-Main-Dashboard-desktop-1-5: Kitty · MTD. */
    const kittySection = sectionOf('dbx-kitty');
    assert.equal(await text(kittySection.locator('h2')), 'Kitty · MTD');
    match(await text(kittySection), /Scheme business · beside invoice sales, never inside Total sales/i);
    match(await text(kittySection), /Not added to Total Sales/);
    /* FTD beside MTD per measure (Gross new, New accounts, Collection), then
       the linked invoice figure: seven figures. */
    const kittyFigure = id => kittySection.locator(`[data-kitty="${id}"]`);
    assert.equal(await kittySection.locator('.ax-stat').count(), 7, 'three FTD | MTD pairs and the linked figure');
    match(await text(kittyFigure('gross-month')), /^Gross new · MTD ₹50 50\.0% of ₹100 target · Sep 2026$/);
    match(await text(kittyFigure('gross-ftd')), /^Gross new · FTD FTD not available 13-Sep-2026 · not recorded by day · 1–14 Sep 2026 · so far: ₹50/);
    /* A new account queues a thank-you call (owner decision 14-Sep-2026). */
    match(await text(kittyFigure('accounts-month')), /^New accounts · MTD 4 Sep 2026 · each queues a thank-you call for the enrolling RSO$/);
    match(await text(kittyFigure('collection-month')), /^Collection · MTD ₹90 Sep 2026 · as recorded in JewelDB · meaning not yet confirmed$/);
    match(await text(kittyFigure('linked')), /^Linked invoice sales Source not configured$/, 'no meaning is asserted over a source that is not configured');
    assert.doesNotMatch(await text(kittySection), /Redeemed into bills|Installment collections/, 'no unconfirmed plain-language labels');
    /* HOME-19 (restored): the Kitty sync time. */
    match(await text(kittySection.locator('.ax-pagehead')), /Kitty synced 14-Sep-2026 06:12 IST/);
    /* HOME-20 (restored): the pre-matured and net JewelDB source fields,
       behind their own disclosure, closed until asked for. */
    const sourceHead = kittySection.locator('[data-kitty-source] .ax-list-head');
    assert.equal(await sourceHead.getAttribute('aria-expanded'), 'false');
    await sourceHead.click();
    match(await text(kittySection.locator('[data-kitty-source] .ax-list-facts')),
        /^Pre-matured ₹7 · pre_value_total Pre-matured accounts 1 · pre_acc_total Net ₹11 · net_value_total Net accounts 2 · net_acc_total With Kitty records 2 of 3 showrooms$/);
    await sourceHead.click();
    check('desktop-1-5: Kitty FTD | MTD with target, accounts (thank-you call), collection, linked source, sync time and the JewelDB source fields');

    /* D-Main-Dashboard-desktop-1-4: Showroom performance. */
    const perf = sectionOf('dbx-showrooms');
    match(await text(perf.locator('h2')), /^Showroom performance · MTD$/);
    const card = code => sectionOf('dbx-showrooms').locator('.ax-list-card').filter({ has: page.locator('.ax-list-title', { hasText: new RegExp(`^${code}$`) }) });
    assert.equal(await perf.locator('.ax-list-card').count(), 4, 'every showroom in the roster has a card');
    match(await text(card('QA1').locator('.ax-list-head')), /QA1 Synthetic Showroom One · 50\.0% of Sep 2026 target ₹300/);
    const qa3 = await text(card('QA3').locator('.ax-list-head'));
    match(qa3, /QA3 Synthetic Showroom Three · No data No data/, `a showroom with no records reads No data, never ₹0 (${qa3})`);
    assert.doesNotMatch(qa3, /₹0(?![\d.])/, 'a showroom with no records is not ₹0');
    match(await text(card('QA4').locator('.ax-list-head')), /Not open in this range/, 'a not-open showroom says so');
    await card('QA1').locator('.ax-list-head').click();
    assert.equal(await card('QA1').locator('.ax-list-head').getAttribute('aria-expanded'), 'true');
    /* HOME-24 (restored): the open card reads ITS showroom's Today, FTD and
       MTD on expand (only this card; no request per row). */
    await card('QA1').locator('.ax-list-facts', { hasText: /MTD\s*₹30,000 · 21 bills/ }).waitFor();
    const qa1Facts = await text(card('QA1').locator('.ax-list-facts'));
    match(qa1Facts, /Gold plain ₹170 · 56\.7%/, qa1Facts);
    match(qa1Facts, /Sale target 50\.0% of ₹600 · Sep 2026/, qa1Facts);
    match(qa1Facts, /Kitty gross new ₹30 · 1–14 Sep 2026 · so far/, qa1Facts);
    /* HOME-23 (restored): each head target of the month, its actual of its
       base-tier target and the achievement; the tiers in the note below. */
    match(qa1Facts, /Diamond target ₹80 of ₹200 · 40\.0% Antique \/ PJWS target ₹40 of ₹100 · 40\.0% Kitty target ₹30 of ₹60 · 50\.0%/, qa1Facts);
    match(qa1Facts, /Today ₹1,200 · 5 bills · partial day FTD · 13-Sep ₹900 · 3 bills MTD ₹30,000 · 21 bills Average bill · MTD ₹1,429/, qa1Facts);
    match(await text(card('QA1').locator('[data-head-targets-note]')),
        /^Head targets · set separately from the ₹600 showroom target · Sep 2026 \(whole month\) · Diamond Tier 1: ₹200 \(base, current\)/);
    assert.equal(requests('/sales/branch/QA2').length, 0, 'a closed card reads nothing');
    /* HOME-25 (restored): the drill names its bill count; the month's
       achievement and, for an admin, the head-target editor. */
    assert.deepEqual((await card('QA1').locator('.ax-list-actions button').allInnerTexts()).map(label => label.trim()),
        ['Open 5 bills', 'Open achievement', 'Edit head targets']);
    /* HOME-28 (restored): opening dates. */
    await card('QA2').locator('.ax-list-head').click();
    match(await text(card('QA2').locator('.ax-list-facts')), /Trading since 02-Sep-2026/);
    await card('QA4').locator('.ax-list-head').click();
    match(await text(card('QA4').locator('.ax-list-facts')), /Opens 01-Oct-2026/);
    /* HOME-26 (restored): the whole selection over every page — plain sums of
       what the rows show, with their coverage — beside the month target and
       Kitty; HOME-17: the list footnote names the target left out. */
    const totals = perf.locator('[data-showroom-total] > .ax-stat');
    assert.deepEqual((await totals.locator('.ax-stat-eyebrow').allInnerTexts()).map(label => label.trim().toUpperCase()),
        ['SELECTION TOTAL', 'SALE TARGET', 'KITTY GROSS NEW']);
    match(await text(totals.nth(0)), /^Selection total ₹500 Whole selection · every page · 9 bills · avg ₹56 · Partial: 2 of 3 open showrooms sent sales$/);
    match(await text(totals.nth(1)), /^Sale target 50\.0% ₹500 of ₹1K base-tier target · Sep 2026 · 2 of 3 targeted showrooms · 1 without actual records$/);
    assert.equal(await totals.nth(1).locator('.ax-stat-value').getAttribute('title'), '₹500 of ₹1,000');
    match(await text(totals.nth(2)), /^Kitty gross new ₹50 1–14 Sep 2026 · so far · not in Total sales · 2 of 4 showrooms with records$/);
    match(await text(perf.locator('[data-showroom-footnote]')), /QA3's ₹500 target stays out until its records arrive · Targets · Sep 2026 \(whole month\); sales follow the applied dates$/);
    assert.ok(await noOverflow(), '1440: no horizontal scroll');
    await page.screenshot({ path: path.join(out, 'design-r2-g1-1440.png'), fullPage: true });
    // Retired: pre-batch-18 design (the showroom AppDataTable columns, 44px icon chevron and Kitty divider).
    check('desktop-1-4 / 1-6: showroom cards with achievement, No data for no records, Not open, category mix, head targets, periods on expand, drills, opening dates, whole-selection total and footnote');

    /* HOME-24: a failed FTD read of the open card says so on its own line,
       never ₹0; the other periods stay. */
    state.ftdDetailError = true;
    await open('', 1440);
    await card('QA1').locator('.ax-list-head').click();
    await card('QA1').locator('.ax-list-facts', { hasText: /FTD · 13-Sep\s*Not available · could not load/ }).waitFor();
    match(await text(card('QA1').locator('.ax-list-facts')), /Today ₹1,200 · 5 bills · partial day FTD · 13-Sep Not available · could not load MTD ₹30,000 · 21 bills/);
    state.ftdDetailError = false;
    check("desktop-1-6: the open card's failed FTD read says it could not load");

    /* ── Tablet widths: three period cards in a row, nothing overflows ── */
    for (const width of [768, 1024]) {
        await open('', width);
        const widthTops = await page.locator('#dbx-periods > .ax-stat').evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().top)));
        assert.equal(widthTops.length, 3, `${width}: three period cards`);
        assert.ok(await noOverflow(), `${width}: no horizontal page scroll`);
        await page.screenshot({ path: path.join(out, `design-r2-g1-${width}.png`), fullPage: false });
    }
    check('tablet 768 / 1024: three period cards; no page overflow');

    /* ── Phone 390 (a coarse pointer, as phones report) ───────────────── */
    await phoneOpen();
    /* HOME-37 on a phone (no hover): the exact pair is written beside it. */
    match(await text(kpiCard('FTD').locator('.ax-stat-foot')),
        /· ₹4\.9K vs ₹4\.6K · exact ₹4,866 vs ₹4,556 · −2\.0% vs 13-Sep-2025 · 2 showrooms · ₹4\.9K vs ₹5K · exact ₹4,866 vs ₹4,965/);
    const phoneHead = card('QA1').locator('.ax-list-head');
    const headBox = await box(phoneHead);
    assert.ok(headBox.height >= 44, `the showroom card disclosure is a 44px target (${headBox.height})`);
    assert.equal(await phoneHead.getAttribute('aria-expanded'), 'false');
    await phoneHead.click();
    assert.equal(await phoneHead.getAttribute('aria-expanded'), 'true');
    const openBills = card('QA1').getByRole('button', { name: /^Open .*bills$/ });
    assert.ok((await box(openBills)).height >= 44, 'Open bills is 44px tall on a phone');
    await page.screenshot({ path: path.join(out, 'design-r2-g1-390.png'), fullPage: true });
    assert.ok(await noOverflow(), '390: no horizontal scroll');
    // Retired: pre-batch-18 design (Today / FTD / MTD phone tabs, the 2 × 2 head grid and the compact phone table cards).
    check('mobile-39-1: 44px showroom disclosure and drill on a phone; no page overflow');
    /* Phone layout (owner, 24-Sep-2026: "Mobile me UI ache se align nahi
       hai"): Home at 360 / 390 / 430 on this touch phone
       (web/test/helpers/mobile-probe.mjs). */
    report.phoneLayout = [];
    await sweepPhoneLayout(page, '/dashboard', { results: report.phoneLayout, open: async () => { await page.goto(`${base}/dashboard`); await settle(); } });
    check('phone layout probe: Home at 360 / 390 / 430 on a touch phone');
    await page.context().close();
    await signIn(USER);

    /* ── Targets error ────────────────────────────────────────────────── */
    state.mode = 'target-error';
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${base}/dashboard?from=2026-09-01&to=2026-09-13`);
    const targetsBanner = page.locator('.ax-banner', { hasText: 'Targets could not load' });
    await targetsBanner.waitFor();
    assert.equal(await targetsBanner.count(), 1, 'one targets error, not one per section');
    match(await text(targetsBanner), /Sales figures on this page are unaffected/);
    /* HOME-07 (restored): the error carries its own "Retry targets". */
    assert.equal(await targetsBanner.getByRole('button', { name: 'Retry targets', exact: true }).count(), 1, 'Retry targets beside the error');
    await page.locator('[data-head-col="diamond-jewellery"]', { hasText: 'Target unavailable' }).waitFor();
    match(await text(page.locator('[data-head-col="diamond-jewellery"]')), /Diamond ₹1\.2K/, 'the sales figure stays when targets fail');
    match(await text(sectionOf('dbx-kitty')), /Unavailable · targets could not load/);
    await sectionOf('dbx-showrooms').locator('.ax-list-card').first().waitFor();
    await card('QA1').locator('.ax-list-head').click();
    /* The card's month targets say they are unavailable; its Kitty reads
       its own endpoint and stays. */
    match(await text(card('QA1').locator('.ax-list-facts')),
        /Sale target Target unavailable · Sep 2026 Kitty gross new ₹30 · 1–14 Sep 2026 · so far Diamond target Target unavailable/);
    assert.equal(await text(sectionOf('dbx-heads').locator('h2')), 'Sales by head · Selected period');
    check('targets error: one error; sales figures stay; Kitty and the showroom targets read unavailable, never ₹0');
    await page.context().close();

    /* ── RSO ('user'): target figures never ride on the sales pulse ────────
       The showroom-scope note, 'My targets' and the head target lines all come
       from /targets/dashboard, so an empty or failed sales read must leave
       every one of them on show (OQ-18). */
    state.mode = 'ok';
    state.ownSales = true;
    state.salesObserved = false;      // the applied range has no observed lines
    const rsoContext = await signIn(RSO);
    await open('', 1440);

    const periodLabels = await page.locator('#dbx-periods > .ax-stat .ax-stat-eyebrow').allInnerTexts();
    assert.deepEqual(periodLabels.map(label => label.trim().toUpperCase()),
        ['TODAY · MY SALES', 'FTD · FOR THE DAY · MY SALES', 'MTD · MONTH TO DATE · MY SALES'],
        'every period card names the own-sales scope');
    const scopeNote = page.locator('.ax-banner', { hasText: 'Showroom total (all RSOs)' });
    assert.equal(await scopeNote.count(), 1, 'one showroom-scope note');
    match(await text(scopeNote), /Target achievement covers every RSO in your showroom; the sales figures show your own sales/);
    assert.equal(await sectionOf('dbx-heads').locator('.ax-banner').count(), 0, 'the scope note is not inside the pulse-driven Sales by head card');
    /* HOME-21 (restored): the Kitty block is the whole showroom. */
    match(await text(sectionOf('dbx-kitty').locator('.ax-pagehead')), /Showroom total \(all RSOs\) · your whole showroom/);

    const mine = sectionOf('dbx-my-targets');
    assert.equal(await mine.count(), 1, 'My targets is its own section, not a child of Sales by head');
    match(await text(mine.locator('h2')), /My targets · Sep 2026/);
    const mineText = await text(mine);
    match(mineText, /Sale ₹120 40\.0% of ₹300/, mineText);
    match(mineText, /Diamond ₹30 30\.0% of ₹100/, mineText);
    match(mineText, /Antique \/ PJWS No data Target not set/, mineText);
    match(mineText, /Kitty ₹10 25\.0% of ₹40/, mineText);
    match(mineText, /Employee 153/, 'the emp code stays with the block');

    /* The pulse loaded with nothing observed: the head targets are still here
       and every amount says so instead of reading ₹0. */
    match(await text(page.locator('[data-head-col="total"]')), /Total sales · My sales No observed sales .*50\.0% of ₹1(\.0+)?K target/);
    match(await text(page.locator('[data-head-col="diamond-jewellery"]')), /Diamond No observed sales .*43\.3% of ₹300/,
        'a Diamond head target survives a sales range with no observed lines');
    match(await text(page.locator('[data-head-col="pjws"]')), /Antique \/ PJWS No observed sales .*40\.0% of ₹150/);
    match(await text(page.locator('[data-head-col="gold-plain"]')), /Gold plain No observed sales .*Target not set/);
    assert.doesNotMatch(await text(sectionOf('dbx-heads').locator('.ax-field-grid')), /₹0(?![\d.])/, 'no amount reads ₹0 for a range without observed sales');
    /* HOME-26: an RSO's selection total is their own sales and says so; the
       sale target and Kitty beside it are the whole showroom's. */
    assert.equal(await text(sectionOf('dbx-showrooms').locator('h2')), 'Showroom performance · MTD · My sales');
    const rsoTotals = sectionOf('dbx-showrooms').locator('[data-showroom-total] > .ax-stat');
    match(await text(rsoTotals.nth(0)), /^Selection total ₹500 My sales · Whole selection · every page · /);
    match(await text(rsoTotals.nth(1)), / · Showroom total \(all RSOs\)$/);
    match(await text(rsoTotals.nth(2)), / · Showroom total \(all RSOs\)$/);
    // Retired: pre-batch-18 design (the "showroom target" wording on each head line; the scope banner states it once).
    check('RSO, empty sales pulse: My targets, the scope note and the head targets all stay; no amount reads ₹0');

    /* The same blocks on a phone. */
    await phoneOpen();
    assert.equal(await sectionOf('dbx-my-targets').count(), 1, '390: My targets is its own section here too');
    assert.equal(await page.locator('.ax-banner', { hasText: 'Showroom total (all RSOs)' }).count(), 1, '390: the scope note stays');
    match(await text(sectionOf('dbx-my-targets')), /Sale ₹120 40\.0% of ₹300/);
    assert.ok(await noOverflow(), '390: no horizontal scroll for an RSO');
    await page.screenshot({ path: path.join(out, 'design-r2-g1-rso-390.png'), fullPage: true });
    /* The RSO's Home on a phone: My targets, the scope note and head targets
       with no observed sales, at 360 / 390 / 430. */
    await sweepPhoneLayout(page, 'RSO /dashboard', { results: report.phoneLayout, open: async () => { await page.goto(`${base}/dashboard`); await settle(); } });
    check('phone layout probe: the RSO Home at 360 / 390 / 430 on a touch phone');
    await page.context().close();
    check('RSO at 390: the scope note and My targets survive the phone layout with no page overflow');

    /* A failed sales read is the other half of the same rule. */
    state.pulseError = true;
    await signIn(RSO);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${base}/dashboard`);
    await sectionOf('dbx-my-targets').waitFor();
    await page.clock.runFor(4000);          // let any retry fall due
    /* HOME-05 (restored): a failed read says it could not load, never the
       "No data" of an empty range. */
    await page.locator('[data-head-col="diamond-jewellery"] .ax-stat-missing', { hasText: 'Not available · could not load' }).waitFor();
    match(await text(page.locator('[data-head-col="diamond-jewellery"]')), /Diamond Not available · could not load .*43\.3% of ₹300/,
        'a failed sales read never hides the head targets');
    assert.equal(await page.locator('.ax-banner[role="alert"]', { hasText: 'Some sales figures could not load' }).count(), 1, 'one alert, with its retry');
    assert.equal(await sectionOf('dbx-my-targets').count(), 1, 'My targets survives a failed sales read');
    assert.equal(await page.locator('.ax-banner', { hasText: 'Showroom total (all RSOs)' }).count(), 1, 'the scope note survives a failed sales read');
    assert.doesNotMatch(await text(sectionOf('dbx-heads').locator('.ax-field-grid')), /₹0(?![\d.])/, 'a failed sales read never invents ₹0');
    await page.screenshot({ path: path.join(out, 'design-r2-g1-rso-sales-error-1440.png'), fullPage: true });
    check('RSO, failed sales pulse: the targets-driven blocks stay and amounts say they could not load');
    state.pulseError = false;
    state.salesObserved = true;
    state.ownSales = false;
    await rsoContext.close().catch(() => {});

    assert.deepEqual(report.writes, [], 'no writes except POST /api/events/ticket');
    assert.deepEqual(report.errors, []);
    report.dropped = dropped;
    /* Features of the approved round-2 dashboard that the batch-18 page no
       longer has. A business question for the owner, not a design detail, so
       the fixture keeps failing on them until they are restored or retired. */
    assert.deepEqual(dropped, [], 'every round-2 business feature is still on the page');
} catch (error) {
    report.failure = error.message;
    await page?.screenshot({ path: path.join(out, 'design-r2-g1-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(out, 'design-r2-g1-browser.json'), JSON.stringify({ ...report, requests: report.requests.length }, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, measurements: report.measurements, errors: report.errors }));
