import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { sweepPhoneLayout } from './helpers/mobile-probe.mjs';

/* Main Dashboard design QA against the approved canvas (DESIGN-R1-G2,
   20-Sep-2026). Synthetic data only; every /api call is stubbed. Writes: the
   realtime ticket POST is answered by answerLiveEvents and any other write
   fails the run.

   Covers (rewritten for the owner-approved Anvatrix Home, batch 18):
   - always exactly three period cards (Today / FTD / MTD) at every range and
     width; the selected period is Sales by head (#dbx-heads) and its
     comparison #dbx-compare.
   - Today: Partial day, "bills received till HH:MM IST", "N of M open
     showrooms sent bills so far", in the provenance tone.
   - no observed sales: Returns never Rs 0; an all-null trend shows the empty
     state instead of a zero baseline.
   - one PAGE-LEVEL targets error; Kitty and Showroom performance read
     "Unavailable · targets could not load"; Refresh recovers them together.
   - loading copy uses the applied range (behind "About these figures").
   - stat feet 13px and never cut off; Sign out at least 44 × 44 on a phone;
     no horizontal scroll at 360-1440; the route fallback announces loading.

   Run from the repository root against a fixture-mode Vite:
     SUNAAR_QA_BASE=http://127.0.0.1:5463 SUNAAR_QA_NODE_MODULES=<dir with playwright> \
       node web/test/dashboard-design-qa.browser.mjs */
const require = createRequire(import.meta.url);
const moduleRoot = process.env.SUNAAR_QA_NODE_MODULES;
const { chromium } = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5463';
const out = evidenceDir();
clearStaleFailure(out, 'dashboard-design-qa-failure.png');

const NOW = new Date('2026-09-14T08:15:00Z');   // 13:45 IST on 14-Sep-2026
const HELD_CHUNK = '/src/pages/org/RecentActivity.jsx';
const report = { fixtureOnly: true, base, checks: [], writes: [], errors: [], requests: [] };
const state = { mode: 'ok', gates: {}, holdChunk: false, releaseChunk: () => {}, heldChunks: 0 };
const USER = { id: 999999, full_name: 'QA Fixture', role: 'super_admin', role_display: 'Super Admin', account_type: 'admin', emp_code: '900001' };

/* ── synthetic payloads ──────────────────────────────────────────────── */
const head = (actual, target) => ({
    actual, target, base_target: target, base_tier: target == null ? null : 1,
    achievement_pct: actual != null && target > 0 ? Math.round((actual / target) * 1000) / 10 : null,
    state: target == null ? 'not-set' : 'set', is_ratio: false, param: null, pending: false, active_tier: target == null ? null : 1,
    tiers: target == null ? [] : [{ tier: 1, target, is_ratio: false, param: null }], actual_unit: 'INR', target_unit: 'INR',
});
const kitty = (gross) => ({
    grossNewValue: gross, newAccounts: gross == null ? null : 4, preMaturedValue: null, preMaturedAccounts: null, netValue: null, netAccounts: null,
    collectionValue: null, observed: gross != null, status: { kitty: 'ok', collection: 'ok' },
    linkedInvoiceSales: { available: false, reason: 'source_not_configured' },
});
const STORES = [
    { branch_id: 1, branch_code: 'QA1', branch_name: 'Synthetic Showroom One', active_since: '2024-04-01', coverage_state: 'data_present', coverage: true,
        scope: 'showroom_total', heads: { sale: head(300, 600), diamond: head(80, 200), antique: head(40, 100), kitty: head(30, 60) },
        category_actuals: { gold_plain: 180, diamond: 80, pjws: 40, others: 0 }, category_unclassified: { value: 0, pieces: 0, included_in: 'others' }, kitty: kitty(30) },
    { branch_id: 2, branch_code: 'QA2', branch_name: 'Synthetic Showroom Two', active_since: '2024-04-01', coverage_state: 'data_present', coverage: true,
        scope: 'showroom_total', heads: { sale: head(200, 400), diamond: head(50, 100), antique: head(20, 50), kitty: head(20, 40) },
        category_actuals: { gold_plain: 130, diamond: 50, pjws: 20, others: 0 }, category_unclassified: { value: 0, pieces: 0, included_in: 'others' }, kitty: kitty(20) },
];
const BUCKETS = [
    { slug: 'gold-plain', value: 3020, pieces: 30, pct: 62.1 },
    { slug: 'diamond-jewellery', value: 1220, pieces: 10, pct: 25.1 },
    { slug: 'pjws', value: 473, pieces: 5, pct: 9.7 },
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
const pulseFor = (from, to) => {
    const empty = state.mode === 'empty';
    return {
        asOf: to, rangeMode: true, selection: { branchCodes: [], valid: true },
        thisMtd: {
            window: { from, to },
            coverage: { showrooms: 2, eligibleShowrooms: 2, observedShowrooms: empty ? 0 : 2, missingShowrooms: empty ? 2 : 0, registeredShowrooms: 0, notOpenShowrooms: 0 },
            totals: empty
                ? { value: null, pieces: 0, bills: 0, avgTicket: null, rsos: 0, branches: 0, grossSaleValue: 0, returnValue: 0, returnLines: 0, undirectedLines: 0, returnRatioPct: null }
                : { value: 4866, pieces: 48, bills: 12, avgTicket: 405.5, rsos: 3, branches: 2, grossSaleValue: 5000, returnValue: -134, returnLines: 2, undirectedLines: 0, returnRatioPct: 2.7 },
            buckets: empty ? BUCKETS.map(bucket => ({ ...bucket, value: null, pieces: 0, pct: null })) : BUCKETS,
        },
        comparable: {
            mom: { window: { from: shiftMonths(from, -1), to: shiftMonths(to, -1), available: true }, basis: 'observed-records',
                branchCount: 2, thisMtd: { value: 4866 }, lmMtd: { value: 4556 }, growth: { value: empty ? null : 6.8 } },
            yoy: { window: { from: shiftMonths(from, -12), to: shiftMonths(to, -12), available: true }, basis: 'observed-records',
                branchCount: 2, thisMtd: { value: 4866 }, lyMtd: { value: 4965 }, growth: { value: empty ? null : -2 } },
        },
        freshness: { lastSyncAt: '2026-09-14T00:42:00.000Z', oldestBranchSyncAt: '2026-09-14T00:42:00.000Z', eligibleShowrooms: 2, showroomsWithSyncRecord: 2 },
    };
};
const dayFor = (date) => ({
    date, selection: { branchCodes: [], valid: true },
    totals: state.mode === 'empty' ? { value: null, pieces: 0, bills: 0, avgTicket: null } : { value: 186000, pieces: 50, bills: 46, avgTicket: 4043 },
    freshness: { refreshed: true, lastSyncAt: '2026-09-14T08:05:00.000Z' },
    branchFreshness: { lastSyncAt: '2026-09-14T08:10:00.000Z', eligibleShowrooms: 9, showroomsWithSyncRecord: 5 },
});
const targetsFor = (month) => ({
    stores: structuredClone(STORES),
    storeScope: { scope: 'showroom_total', label: 'Showroom total (all RSOs)', viewerSalesScope: 'showroom_sales' },
    kittySummary: { ...kitty(50), month, showrooms: 2, observedShowrooms: 2, unattributedRows: 0 },
    kittySyncedAt: '2026-09-14T00:42:00.000Z', rsos: [], selection: { branchCodes: [], valid: true },
    actualWindow: { from: `${month}-01`, to: '2026-09-14', available: true },
});
const trend = () => ({
    months: [], rows: [],
    monthlyTotals: Array.from({ length: 13 }, (_, index) => {
        const month = shiftMonths('2025-09-01', index).slice(0, 7);
        return state.mode === 'empty'
            ? { month, value: null, bills: null, pieces: null, avgTicket: null, coverage: false }
            : { month, value: 800 + index * 50, bills: 4, pieces: 10, avgTicket: 200, coverage: true };
    }),
    founderFlows: { available: true,
        oldGoldReceived: { status: 'ok', value: 5000, documents: 1, paymentDocuments: 2, observedShowrooms: 1, showrooms: 2, includedInTotalSales: false },
        customerIdConversion: { status: 'ok', registered: 3, converted: 2, billConverted: 1, kittyOnly: 1, conversionPct: 66.7 } },
});

/* /sales/kitty-window (kittyWindow.service.js): Kitty is stored per month
   (no day grain), so a range is answered by the whole month that covers it,
   marked exact only when the range IS that month. */
const kittyWindowFor = (from, to, rows, today) => {
    const month = from.slice(0, 7);
    const end = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const window = { available: true, from: `${month}-01`, to: end < today ? end : today, exact: from === `${month}-01` && to === end,
        soFar: end >= today, pieces: [{ month, kind: 'month', periodNos: [], start: `${month}-01`, end }] };
    const stores = rows.map(row => ({ branch_id: row.branch_id, branch_code: row.branch_code,
        status: row.coverage_state === 'registered' ? 'registered' : 'ok',
        gross_new_value: row.kitty?.grossNewValue ?? null, new_accounts: row.kitty?.newAccounts ?? null }));
    const observed = stores.filter(row => row.gross_new_value != null);
    const sum = key => (observed.length ? observed.reduce((total, row) => total + Number(row[key] ?? 0), 0) : null);
    return { range: { from, to }, today, selection: { branchCodes: [], valid: true },
        kitty: { status: 'ok', window, stores, total: { gross_new_value: sum('gross_new_value'), new_accounts: sum('new_accounts'),
            observedShowrooms: observed.length, eligibleShowrooms: stores.filter(row => row.status !== 'registered').length } },
        collection: { status: 'ok', window, stores: [], total: { collection_value: rows.reduce((total, row) => total + Number(row.kitty?.collectionValue ?? 0), 0) || null,
            observedShowrooms: observed.length, eligibleShowrooms: stores.filter(row => row.status !== 'registered').length } } };
};
const hold = name => { let release; const promise = new Promise(resolve => { release = resolve; }); state.gates[name] = { promise, release }; };
const releaseGate = name => { state.gates[name]?.release(); delete state.gates[name]; };
const requests = endpoint => report.requests.filter(entry => entry.endpoint === endpoint);
const check = name => { report.checks.push(name); };

/* ── browser ─────────────────────────────────────────────────────────── */
await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' }).catch(() => chromium.launch({ headless: true }));
let page;
try {
    const context = await browser.newContext({ timezoneId: 'Asia/Kolkata' });
    await context.addInitScript(saved => { localStorage.setItem('sunaar.token', 'isolated-fixture'); localStorage.setItem('sunaar.user', JSON.stringify(saved)); }, USER);
    const routeApi = async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== new URL(base).origin) return route.abort();
        if (!url.pathname.startsWith('/api/')) {
            if (state.holdChunk && url.pathname === HELD_CHUNK) {
                state.heldChunks += 1;
                await new Promise(resolve => { state.releaseChunk = resolve; });
            }
            return route.continue();
        }
        const live = answerLiveEvents(route);
        if (live) return live;
        if (request.method() !== 'GET') {
            report.writes.push(`${request.method()} ${url.pathname}`);
            return route.fulfill({ status: 405, json: { message: 'Fixture is read-only' } });
        }
        const endpoint = url.pathname.slice(4);
        report.requests.push({ endpoint, from: url.searchParams.get('from'), to: url.searchParams.get('to') });
        let data = { rows: [], data: [], items: [], pagination: { page: 1, perPage: 15, total: 0, pages: 0 } };
        if (endpoint === '/auth/me') data = { user: USER };
        if (endpoint === '/sales/reporting-roster') {
            data = { roster: STORES.map(row => ({ id: row.branch_id, code: row.branch_code, name: row.branch_name, active_since: row.active_since, selected: true })),
                selection: { branchCodes: [], valid: true } };
        }
        if (endpoint === '/sales/pulse') {
            const from = url.searchParams.get('from');
            const to = url.searchParams.get('to');
            const main = from !== to;
            if (main && state.gates.pulse) await state.gates.pulse.promise;
            if (main && state.mode === 'pulse-error') return route.fulfill({ status: 503, json: { message: 'Fixture pulse unavailable' } });
            data = pulseFor(from, to);
        }
        if (endpoint === '/sales/day') data = dayFor(url.searchParams.get('date'));
        if (endpoint === '/targets/dashboard') {
            if (state.mode === 'target-error') return route.fulfill({ status: 503, json: { message: 'Fixture targets unavailable' } });
            data = targetsFor(url.searchParams.get('month'));
        }
        if (endpoint === '/sales/showrooms-range') {
            const rows = STORES.map(row => ({ _branch_id: row.branch_id, branch_code: row.branch_code, branch_name: row.branch_name,
                coverage: true, coverage_state: 'data_present', value: row.heads.sale.actual, bills: 6, pieces: 24, avg_ticket: row.heads.sale.actual / 6,
                by_category: [['gold-plain', 'gold_plain'], ['diamond-jewellery', 'diamond'], ['pjws', 'pjws'], ['others', 'others']]
                    .map(([slug, key]) => ({ slug, value: row.category_actuals[key], pieces: 1 })) }));
            data = { rows, total: rows.length, page: 1, pages: 1 };
        }
        if (endpoint === '/sales/kitty-window') data = kittyWindowFor(url.searchParams.get('from'), url.searchParams.get('to'), STORES, '2026-09-14');
        if (endpoint === '/sales/branches-trend') data = trend();
        /* OB-21: the founder figures on their own endpoint. */
        if (endpoint === '/sales/founder-insights') data = trend().founderFlows;
        return route.fulfill({ status: 200, json: data });
    };
    await context.route('**/*', routeApi);
    page = await context.newPage();
    page.setDefaultNavigationTimeout(90000);
    page.setDefaultTimeout(30000);
    page.on('pageerror', error => { if (new URL(page.url()).pathname === '/dashboard') report.errors.push(error.message); });
    await page.clock.install({ time: NOW });

    /* Resolved token values, read through a probe element. */
    const token = (name, property = 'color') => page.evaluate(({ name, property }) => {
        const probe = document.createElement('div');
        probe.style.setProperty(property, `var(${name})`);
        document.body.appendChild(probe);
        const value = getComputedStyle(probe).getPropertyValue(property);
        probe.remove();
        return value;
    }, { name, property });
    const styleOf = (locator, properties, pseudo = null) => locator.evaluate((element, { properties, pseudo }) => {
        const style = getComputedStyle(element, pseudo);
        return Object.fromEntries(properties.map(property => [property, style.getPropertyValue(property)]));
    }, { properties, pseudo });
    const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    const fits = selector => page.locator(selector).evaluateAll(nodes => nodes
        .filter(node => node.offsetParent !== null)
        .every(node => node.scrollWidth <= node.clientWidth + 1));
    /* Batch 18 (owner-approved Anvatrix Home): every figure is an Anvatrix
       Stat (.ax-stat: eyebrow, value, foot) found by its eyebrow; the period
       cards are #dbx-periods, sections are section.ax-section, page-level
       notes are Banners. Checks of the retired Pearl canvas (phone period
       tabs, category-mix bar, sidebar/date/spinner tokens, 13/12px body type)
       are retired below with a one-line note each. Behaviour the old Home had
       and the new one does not is collected by gap() and fails the run at the
       end, listed by name. */
    const stat = (label, scope = '#main-content') => page.locator(`${scope} .ax-stat`)
        .filter({ has: page.locator('.ax-stat-eyebrow', { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) });
    const statValue = async locator => (await locator.locator('.ax-stat-value').innerText()).trim();
    const statFoot = async locator => (await locator.locator('.ax-stat-foot').innerText()).replace(/\s+/g, ' ').trim();
    const gaps = new Map();
    const gap = async (name, fn) => {
        try { await fn(); } catch (error) { if (!gaps.has(name)) gaps.set(name, String(error.message).split('\n')[0]); }
    };
    const open = async (query, width) => {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/dashboard${query}`);
        await page.locator('#dbx-periods .ax-stat-value', { hasText: /₹|No observed sales|No data/ }).first().waitFor({ state: 'attached' });
    };

    /* ── Desktop 1440, range = this month (MTD) ── */
    await open('', 1440);
    const mtdCard = stat('MTD · Month to date', '#dbx-periods');
    await mtdCard.locator('.ax-stat-value', { hasText: '₹' }).waitFor();
    assert.equal(await page.locator('#dbx-periods > .ax-stat').count(), 3, '1440: Today, FTD and MTD only');
    assert.doesNotMatch(await page.locator('#dbx-periods').innerText(), /Selected-period Sales|Avg Bill/i, 'no Selected-period or Avg Bill card');
    assert.equal(await statValue(mtdCard), '₹4.9K');
    await mtdCard.locator('.ax-stat-foot', { hasText: 'target' }).waitFor();
    const mtdFoot = await statFoot(mtdCard);
    assert.match(mtdFoot, /^01-Sep-2026 – 14-Sep-2026 · IST/, `MTD foot carries its window: ${mtdFoot}`);
    assert.match(mtdFoot, /50\.0% of ₹1K target · 2 of 2 targeted showrooms/, `MTD foot carries this month's achievement: ${mtdFoot}`);
    /* HOME-12 (restored 25-Sep-2026): days elapsed, showrooms with sales and bills. */
    assert.match(mtdFoot, /· 14 of 30 days elapsed · 2 showrooms with sales · 12 bills$/, mtdFoot);
    /* The selected-period comparison is its own section (#dbx-compare); the
       MTD card carries none. */
    assert.doesNotMatch(await mtdCard.innerText(), /vs last month|vs LM|%.*vs/i, 'MTD carries no delta of its own');
    const totalFoot = await statFoot(page.locator('#dbx-heads [data-head-col="total"]'));
    /* HOME-15 (restored): the selected period's average bill, in whole rupees. */
    assert.match(totalFoot, /12 bills · avg ₹406/, totalFoot);
    const mom = page.locator('#dbx-compare [data-comparison="mom"]');
    assert.equal(await statValue(mom), '+6.8%');
    assert.match(await statFoot(mom), /^1–14 Sep 2026 vs 1–14 Aug 2026 · ₹4\.9K vs ₹4\.6K · 2 showrooms trading in both/);
    check('1440: three period cards; the selected-period comparison in its own section, bills in Sales by head');

    const todayCard = stat('Today', '#dbx-periods');
    const todayFoot = await statFoot(todayCard);
    /* HOME-09 (restored): the date beside "Partial day", and the bill count. */
    assert.equal(todayFoot, 'Partial day · 14-Sep-2026 · bills received till 13:40 IST · 46 bills · 5 of 9 open showrooms sent bills so far');
    /* The feed time reads in the provenance tone: the Stat foot's provenance
       modifier, coloured by the brand ink token (anvatrix/layer.css). */
    const provenance = todayCard.locator('.ax-stat-foot--provenance');
    assert.equal(await provenance.count(), 1, 'Today foot is a provenance line');
    assert.equal((await styleOf(provenance, ['color'])).color, await token('--brand-ink'), 'provenance foot is --brand-ink');
    // Retired: pre-batch-18 design (Partial day as a warning-toned StatusChip; ice provenance chip background).
    check('Today: partial day, bills received till, open showrooms that sent bills (provenance tone)');

    /* Stat feet are 13px (anvatrix design/bundle.css) and never cut off. */
    // Retired: pre-batch-18 design (U044 body text 13px desktop / 12px phone; body type is the Anvatrix scale now).
    assert.equal((await styleOf(todayCard.locator('.ax-stat-foot'), ['font-size']))['font-size'], '13px', '1440 stat feet are 13px');
    assert.ok(await fits('.ax-stat-foot > span'), '1440 stat feet fit');
    assert.ok(await fits('#main-content .ax-section-sub'), '1440 section notes fit');
    assert.ok(await noOverflow(), '1440 no horizontal scroll');
    await page.locator('#dbx-insights .ax-stat').first().waitFor();
    /* HOME-31 (restored): the amounts behind the return ratio, in full rupees. */
    await stat('Return ratio', '#dbx-insights').locator('.ax-stat-value', { hasText: '2.7%' }).waitFor();
    assert.equal(await statFoot(stat('Return ratio', '#dbx-insights')),
        'Return value −₹134 of ₹5,000 gross · 2 return lines · 01-Sep-2026 – 14-Sep-2026 · IST');
    /* Sales by head: one Total sales column beside the four heads, and the
       unclassified amount that belongs to none of them stated in the note. */
    assert.equal(await page.locator('#dbx-categories').count(), 0, 'no separate Sales by Category section');
    assert.equal(await page.locator('#dbx-heads [data-head-col]').count(), 5, 'Sales by head keeps five columns');
    assert.equal(await page.locator('#dbx-heads [data-head-col="total"]').count(), 1, 'one Total sales column beside the four heads');
    assert.match(await page.locator('#dbx-heads .ax-section-sub').last().innerText(),
        /Head sales plus ₹5 unclassified \(1 line, no main category\) add up to Total sales/, 'unclassified is named in the head note');
    // Retired: pre-batch-18 design (category-mix bar with CAT_COLOR slices).
    check('1440: stat feet 13px and fit; five head columns with Unclassified named in the note');

    /* The date control: keyboard focus is visible. */
    const dateInput = page.getByRole('group', { name: 'Home filters' }).getByLabel('Start date', { exact: true });
    await dateInput.focus();
    const dateFocus = await dateInput.evaluate(node => {
        const own = getComputedStyle(node);
        const wrap = getComputedStyle(node.closest('.ax-combo-control') || node);
        return { outline: own.outlineStyle, shadow: own.boxShadow, wrapShadow: wrap.boxShadow, wrapOutline: wrap.outlineStyle };
    });
    assert.ok([dateFocus.outline, dateFocus.wrapOutline].some(v => v !== 'none') || [dateFocus.shadow, dateFocus.wrapShadow].some(v => v !== 'none'),
        `date control shows keyboard focus: ${JSON.stringify(dateFocus)}`);
    await page.keyboard.press('Escape');
    // Retired: pre-batch-18 design (D-tokens-3 date control surface/line/44px tokens, D-tokens-4 sidebar head/group/nested line, D-tokens-10 spinner and shimmer tokens).
    check('date control: visible keyboard focus');

    /* ── Target error: one alert, one retry, quiet siblings ── */
    state.mode = 'target-error';
    await open('?from=2026-08-01&to=2026-08-31', 1440);
    const targetsAlert = page.locator('.ax-banner[role="alert"]');
    await targetsAlert.filter({ hasText: 'Targets could not load' }).waitFor();
    /* ONE alert for ONE failed read, page-level, above the period cards and
       outside every section; the sections that read the same query point at
       it and the page Refresh is the one retry. */
    assert.equal(await targetsAlert.count(), 1, 'exactly one targets error block on the page');
    assert.equal(await targetsAlert.evaluate(node => node.closest('section') === null), true, 'the alert is not inside a section');
    assert.equal(await targetsAlert.evaluate(node => Boolean(node.compareDocumentPosition(document.querySelector('#dbx-periods'))
        & Node.DOCUMENT_POSITION_FOLLOWING)), true, 'the alert sits above the period cards');
    assert.equal(await page.locator('section.ax-section [role="alert"]').count(), 0, 'no section repeats the error');
    assert.equal(await page.locator('section.ax-section').getByRole('button', { name: /Retry|Try again/ }).count(), 0, 'no second retry button');
    /* The Kitty month figures come from the failed read and say so quietly;
       its FTD half reads its own endpoint and stays. */
    const kittyMonth = page.locator('#dbx-kitty [data-kitty="gross-month"]');
    assert.equal(await statValue(kittyMonth), 'Unavailable · targets could not load',
        'Kitty month: no figure from a failed read, and it says so as the tiles beside it do');
    assert.equal(await statFoot(kittyMonth), 'Uses the same target data · retry above');
    assert.equal(await page.locator('#dbx-kitty [role="alert"]').count(), 0, 'Kitty: no second alert');
    /* Showroom performance is a sales read and stays; each row's month target
       says it is unavailable instead of a figure. */
    assert.equal(await page.locator('#dbx-showrooms .ax-list-card').count(), 2, 'showroom rows stay');
    assert.match(await page.locator('#dbx-showrooms .ax-list-card').first().locator('.ax-list-facts').textContent(), /Target unavailable/);
    const shortfallCard = stat('Target shortfall and run-rate', '#dbx-insights');
    await shortfallCard.waitFor();
    assert.doesNotMatch(await shortfallCard.innerText(), /₹0|short/, 'no shortfall figure without targets');
    /* HOME-30 (restored): it says why it is empty, never "No data". */
    assert.equal(await statValue(shortfallCard), 'Unavailable · targets could not load');
    assert.equal(await statFoot(shortfallCard), 'Uses the same target data · retry above');
    assert.match(await page.locator('#dbx-periods').innerText(), /₹4\.9K/, 'sales cards stay');
    const targetCalls = requests('/targets/dashboard').length;
    state.mode = 'ok';
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await page.locator('#dbx-kitty [data-kitty="gross-month"] .ax-stat-value', { hasText: '₹' }).waitFor();
    assert.ok(requests('/targets/dashboard').length > targetCalls, 'the one retry refetches the targets');
    assert.equal(await page.getByText(/targets could not load/).count(), 0, 'all target sections recover together');
    assert.equal(await page.locator('#dbx-showrooms').getByText('Target unavailable').count(), 0, 'the showroom targets recover with them');
    check('targets 503: one page-level alert; Kitty month and showroom targets say the targets could not load; Refresh recovers all');

    /* ── Loading copy uses the applied range ── */
    const appliedLine = async () => {
        await page.getByRole('button', { name: 'About these figures', exact: true }).click();
        const line = (await page.locator('#dbx-about').innerText()).trim();
        await page.getByRole('button', { name: 'Hide about these figures', exact: true }).click();
        return line;
    };
    hold('pulse');
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    await page.locator('#dbx-heads .ax-skel-group').waitFor();
    assert.match(await appliedLine(), /^Applied range · 01-Aug-2026 – 31-Aug-2026 · IST/, 'loading: the applied range, not "unavailable"');
    /* HOME-08 (restored): a period card still loading says so, never the
       "No data" of a finished empty read. */
    assert.equal(await statValue(mtdCard), 'Loading…');
    /* Its caption claims no bills or showrooms before the read lands (the
       target line reads its own, already loaded, target query). */
    assert.doesNotMatch(await statFoot(mtdCard), /No data|No observed|bills|showrooms with sales/);
    releaseGate('pulse');
    await page.locator('#dbx-heads [data-head-col]').first().waitFor();
    state.mode = 'pulse-error';
    const pulseFailed = page.waitForResponse(response => response.url().includes('/api/sales/pulse') && response.status() === 503);
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    await pulseFailed;
    await page.locator('#dbx-compare [data-comparison="mom"] .ax-stat-foot', { hasText: 'Could not load · retry shortly' }).waitFor();
    assert.doesNotMatch(await page.locator('#dbx-heads').innerText(), /₹0\b/, 'a failed sales read shows no ₹0');
    /* HOME-05 (restored): ONE page-level alert with its retry, and each
       figure says it could not load instead of reading "No data". */
    const salesAlert = page.locator('.ax-banner[role="alert"]').filter({ hasText: 'Some sales figures could not load' });
    await salesAlert.waitFor();
    assert.equal(await salesAlert.count(), 1, 'one alert for the failed sales reads');
    assert.equal(await salesAlert.getByRole('button', { name: 'Retry sales', exact: true }).count(), 1);
    assert.equal(await statValue(page.locator('#dbx-heads [data-head-col="total"]')), 'Not available · could not load');
    assert.equal(await statValue(mtdCard), 'Not available · could not load');
    assert.doesNotMatch(await page.locator('#dbx-heads .ax-field-grid').innerText(), /No data/, 'a failed read is not missing data');
    state.mode = 'ok';
    await salesAlert.getByRole('button', { name: 'Retry sales', exact: true }).click();
    await page.locator('#dbx-heads [data-head-col="total"] .ax-stat-value', { hasText: '₹' }).waitFor();
    assert.equal(await salesAlert.count(), 0, 'the alert clears once the reads succeed');
    check('applied range: the range it is loading while in flight; a failed pulse shows no ₹0, one alert and Retry sales recovers');

    /* ── Desktop, custom range: STILL exactly three period cards ── */
    await open('?from=2026-08-01&to=2026-08-31', 1440);
    await page.locator('#dbx-heads [data-head-col="total"] .ax-stat-value', { hasText: '₹' }).waitFor();
    assert.equal(await page.locator('#dbx-periods > .ax-stat').count(), 3, 'custom range: still three period cards');
    assert.doesNotMatch(await page.locator('#dbx-periods').innerText(), /Selected-period Sales|Avg Bill/i,
        'custom range: no Selected-period or Avg Bill card either');
    assert.doesNotMatch(await mtdCard.innerText(), /avg|vs last month/i, 'custom range: MTD has no selected-period figures');
    assert.equal((await page.locator('#dbx-heads .ax-section-title').innerText()).trim(), 'Sales by head · Selected period');
    assert.match(await statFoot(page.locator('#dbx-heads [data-head-col="total"]')), /12 bills/);
    check('1440 custom range: three period cards; the selected period is Sales by head, with its bills');

    /* ── Empty: no observed sales, all-null trend ── */
    state.mode = 'empty';
    await open('?from=2026-08-01&to=2026-08-31', 1440);
    const returns = stat('Return ratio', '#dbx-insights');
    await returns.waitFor();
    assert.equal(await statValue(returns), 'No observed sales');
    assert.doesNotMatch(await returns.innerText(), /₹\s*0\b|Rs 0|\b0\.0%/, 'Returns never shows 0 without sales');
    /* HOME-31: without observed sales its amounts say so, never ₹0. */
    assert.match(await statFoot(returns), /^Return value, gross value and lines: No observed sales/);
    await page.locator('#dbx-insights .ax-empty', { hasText: 'No monthly sales records' }).waitFor();
    assert.equal(await page.locator('#dbx-insights .ax-list-card:not(.ax-list-empty)').count(), 0, 'no zero-baseline month rows');
    assert.match(await page.locator('#dbx-periods').innerText(), /No observed sales/);
    state.mode = 'ok';
    check('no observed sales: Returns reads No observed sales; all-null trend shows the empty state');

    /* ── Phone 390 ── */
    // Retired: pre-batch-18 design (phone Today / FTD / MTD tab group, its keyboard pattern and ink/no-gold tab colours; the three period cards stack on a phone).
    await open('', 390);
    await mtdCard.locator('.ax-stat-value', { hasText: '₹' }).waitFor();
    assert.equal(await page.locator('#dbx-periods > .ax-stat').count(), 3, '390: the same three period cards');
    assert.match(await statFoot(todayCard), /Partial day · 14-Sep-2026 · bills received till 13:40 IST · 46 bills · 5 of 9 open showrooms sent bills so far/);
    /* Touch targets: the design grows small controls to --touch-target under
       (pointer: coarse), so they are measured on a real touch phone context
       (hasTouch + isMobile), not on a desktop pointer at phone width. */
    const touch = await browser.newContext({ timezoneId: 'Asia/Kolkata', hasTouch: true, isMobile: true, viewport: { width: 390, height: 900 } });
    try {
        await touch.addInitScript(saved => { localStorage.setItem('sunaar.token', 'isolated-fixture'); localStorage.setItem('sunaar.user', JSON.stringify(saved)); }, USER);
        await touch.route('**/*', routeApi);
        const phone = await touch.newPage();
        phone.setDefaultTimeout(30000);
        phone.on('pageerror', error => report.errors.push(`touch: ${error.message}`));
        await phone.clock.install({ time: NOW });
        await phone.goto(`${base}/dashboard`);
        const signOut = phone.getByRole('button', { name: 'Sign out', exact: true });
        await signOut.waitFor();
        const signBox = await signOut.boundingBox();
        assert.ok(signBox.width >= 44 && signBox.height >= 44, `touch 390: Sign out is ${signBox.width}×${signBox.height}`);
        const pagerSteps = phone.locator('#dbx-showrooms .ax-pager-step');
        await pagerSteps.first().waitFor({ state: 'attached' });
        for (const box of await pagerSteps.evaluateAll(nodes => nodes.map(node => { const r = node.getBoundingClientRect(); return [r.width, r.height]; }))) {
            assert.ok(box[0] >= 44 && box[1] >= 44, `touch 390: pager step is ${box[0]}×${box[1]}`);
        }
        /* Phone layout (owner, 24-Sep-2026: "Mobile me UI ache se align
           nahi hai"): Home at 360 / 390 / 430 on this touch phone
           (web/test/helpers/mobile-probe.mjs). */
        report.phoneLayout = [];
        await sweepPhoneLayout(phone, '/dashboard', {
            results: report.phoneLayout,
            open: async () => {
                await phone.goto(`${base}/dashboard`);
                await phone.locator('#dbx-periods > .ax-stat').filter({ has: phone.locator('.ax-stat-eyebrow', { hasText: /^MTD/ }) })
                    .locator('.ax-stat-foot', { hasText: 'target' }).waitFor();
                await phone.locator('#dbx-showrooms .ax-list-card').first().waitFor();
                await phone.locator('#dbx-insights .ax-list-card').first().waitFor();
            },
        });
        check('phone layout probe: Home at 360 / 390 / 430 on a touch phone');
    } finally {
        await touch.close();
    }
    assert.equal((await styleOf(todayCard.locator('.ax-stat-foot'), ['font-size']))['font-size'], '13px', '390 stat feet are 13px');
    assert.ok(await fits('.ax-stat-foot > span'), '390 stat feet fit');
    assert.ok(await fits('#main-content .ax-section-sub'), '390 section notes fit');
    assert.ok(await noOverflow(), '390 no horizontal scroll');
    await page.screenshot({ path: path.join(out, 'dashboard-design-qa-390.png'), fullPage: false });
    check('390: three period cards; Sign out ≥ 44×44; stat feet fit; no horizontal scroll');

    await open('?from=2026-08-01&to=2026-08-31', 390);
    assert.equal((await page.locator('#dbx-heads .ax-section-title').innerText()).trim(), 'Sales by head · Selected period');
    assert.match(await statFoot(page.locator('#dbx-heads [data-head-col="total"]')), /12 bills/);
    assert.ok(await noOverflow(), '390 custom range: no horizontal scroll');
    for (const width of [360, 430, 768]) {
        await page.setViewportSize({ width, height: 900 });
        assert.ok(await noOverflow(), `${width}: no horizontal scroll`);
    }
    assert.equal(await page.locator('#dbx-periods > .ax-stat').count(), 3, '768: the same three period cards');
    check('390 custom range: selected period in Sales by head; 360/430/768 fit');

    /* ── Route fallback while a page chunk loads ── */
    for (const width of [390, 1440]) {
        await open('', width);
        state.holdChunk = true;
        state.heldChunks = 0;
        await page.evaluate(() => { window.history.pushState({}, '', '/org/activity'); window.dispatchEvent(new PopStateEvent('popstate')); });
        const skeleton = page.locator('#main-content [aria-busy="true"]').filter({ has: page.locator('.ax-skel-group') });
        await skeleton.waitFor();
        assert.ok(state.heldChunks >= 1, `${width}: the page chunk is held`);
        assert.equal(await skeleton.getByRole('status').innerText(), 'Loading page', `${width}: the fallback announces it is loading`);
        assert.ok(await noOverflow(), `${width}: route skeleton fits the page`);
        if (width === 1440) await page.screenshot({ path: path.join(out, 'dashboard-design-qa-route-skeleton-1440.png') });
        state.holdChunk = false;
        state.releaseChunk();
        await skeleton.waitFor({ state: 'detached' });
    }
    // Retired: pre-batch-18 design (route skeleton as the Pearl app-data-table__table with surface-muted header cells).
    check('route fallback skeleton: Anvatrix skeleton rows with a Loading page status, fits at 390 and 1440');

    assert.deepEqual(report.writes, [], 'No writes except POST /api/events/ticket');
    assert.deepEqual(report.errors, []);
    report.gaps = Object.fromEntries(gaps);
    assert.deepEqual([...gaps.keys()], [],
        `Behaviour the pre-batch-18 Home showed and the approved Home does not (owner decision needed):\n - ${[...gaps.entries()].map(([k, v]) => `${k} [${v}]`).join('\n - ')}`);
} catch (error) {
    report.failure = error.message;
    await page?.screenshot({ path: path.join(out, 'dashboard-design-qa-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    for (const gate of Object.keys(state.gates)) releaseGate(gate);
    state.releaseChunk();
    await fs.writeFile(path.join(out, 'dashboard-design-qa-browser.json'), JSON.stringify({ ...report, requests: report.requests.length }, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, errors: report.errors }));
