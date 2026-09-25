/* Dashboard definitions (W8-06: DASH-04/05/06/12/16/17/19) on the Main and
 * Sales dashboards. Synthetic data only: every /api call is answered here; any
 * write other than POST /api/events/ticket (the realtime stream ticket) fails
 * the run. Covers the FTD card and its filter field (OQ-01), the five-bucket
 * category grid with Unclassified, founder flows (old gold from GEP, customer
 * ID conversion; admin and above; one figure failing on its own, OQ-18), the
 * complete-month day-count disclosure, missing showrooms as No data, the RSO's
 * showroom total label, identical figures on both dashboards, and no page
 * overflow at 360 and 1440. Rewritten for the owner-approved Anvatrix pages
 * (batch 18); definitions the old pages showed and the new ones do not are
 * collected by gap() and fail the run at the end, listed by name.
 * Needs SUNAAR_QA_NODE_MODULES (a node_modules with playwright) and a Vite dev
 * server at SUNAAR_QA_BASE (default http://127.0.0.1:5174) whose API proxy is
 * never reached. Evidence goes through helpers/evidenceDir.mjs
 * (SUNAAR_QA_EVIDENCE_DIR, with SUNAAR_QA_EVIDENCE still accepted; default: the
 * canonical evidence folder). */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { sweepPhoneLayout } from './helpers/mobile-probe.mjs';
import { assertOneLineLabels } from './helpers/label-lines.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const out = evidenceDir();
clearStaleFailure(out, 'w806-failure.png');
const NOW = new Date('2026-09-01T00:15:00Z');   // 05:45 IST on 01-Sep-2026 → FTD default 31-Aug-2026
const TODAY_IST = '2026-09-01';
const report = { fixtureOnly: true, checks: [], requests: [], writes: [], errors: [] };

const USERS = {
    super_admin: { id: 999999, full_name: 'QA Fixture', role: 'super_admin', account_type: 'admin', emp_code: '900001' },
    admin: { id: 999996, full_name: 'QA Admin', role: 'admin', account_type: 'admin' },
    branch_manager: { id: 999998, full_name: 'QA Manager', role: 'branch_manager', account_type: 'admin', branch_name: 'Synthetic One' },
    user: { id: 999997, full_name: 'QA Counter', role: 'user', account_type: 'admin', emp_code: '101', branch_name: 'Synthetic One' },
};
const ROSTER = [
    { id: 1, code: 'QA1', name: 'Synthetic One', active_since: '2024-04-01' },
    { id: 2, code: 'QA2', name: 'Synthetic Registered', active_since: null },
    { id: 5, code: 'QA5', name: 'Synthetic Missing', active_since: '2024-04-01' },
];
const pad = (n) => String(n).padStart(2, '0');
const monthEnd = (ymd) => new Date(Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)), 0)).toISOString().slice(0, 10);
const shift = (ymd, months) => {
    const [year, month, day] = ymd.split('-').map(Number);
    const first = new Date(Date.UTC(year, month - 1 + months, 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    return `${first.getUTCFullYear()}-${pad(first.getUTCMonth() + 1)}-${pad(Math.min(day, last))}`;
};
const days = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
/* The server rule (reportingComparisonWindow): elapsed complete months against
   complete months; anything else, including a month still trading today, the
   same elapsed days. */
const window = (from, to, months) => {
    const complete = from.slice(8) === '01' && to === monthEnd(to) && to < TODAY_IST;
    const wFrom = shift(from, -months);
    const wTo = complete ? monthEnd(shift(to, -months)) : shift(to, -months);
    if (wTo >= from) return { from: null, to: null, available: false, reason: 'range_overlaps_comparison', elapsedDays: days(from, to), comparisonDays: null };
    return { from: wFrom, to: wTo, available: true, reason: null, elapsedDays: days(from, to), comparisonDays: days(wFrom, wTo) };
};
const BUCKETS = [['gold-plain', 1000], ['diamond-jewellery', 400], ['pjws', 200], ['others', 50], ['unclassified', 125]];
const windowReport = (from, to, value) => {
    const scale = value / 1775;
    const buckets = BUCKETS.map(([slug, amount]) => ({ slug, value: Math.round(amount * scale), pieces: slug === 'unclassified' ? 2 : 3,
        pct: Math.round(amount / 1775 * 1000) / 10, net_weight_g: slug === 'diamond-jewellery' ? 0 : 1.5, dmd_carat: slug === 'diamond-jewellery' ? 2 : 0,
        weight_unit: slug === 'diamond-jewellery' ? 'ct' : 'g', label: slug === 'unclassified' ? 'Unclassified' : slug }));
    const byCategory = buckets.slice(0, 4).map((entry) => (entry.slug === 'others'
        ? { ...entry, value: entry.value + buckets[4].value, unclassified: { value: buckets[4].value, pieces: 2, includedIn: 'others' } } : entry));
    return {
        window: { from, to },
        coverage: { basis: 'observed_records', completeness: 'unverified', showrooms: 3, eligibleShowrooms: 2, observedShowrooms: 1,
            registeredShowrooms: 1, notOpenShowrooms: 0, missingShowrooms: 1 },
        totals: { value, pieces: 13, bills: 5, avgTicket: Math.round(value / 5), rsos: 2, branches: 1,
            grossSaleValue: value + 100, returnValue: -100, returnLines: 1, undirectedLines: 0, returnRatioPct: 5.3 },
        byCategory, buckets,
    };
};
const comparisonPair = (from, to, current) => ({
    mom: { window: window(from, to, 1), branchCount: 1, basis: window(from, to, 1).available ? 'observed-records' : 'comparison-unavailable',
        thisMtd: { value: current, avgTicket: 300 }, lmMtd: { value: 800, avgTicket: 250 },
        growth: { value: window(from, to, 1).available ? Math.round((current - 800) / 800 * 1000) / 10 : null } },
    yoy: { window: window(from, to, 12), branchCount: 1, basis: 'observed-records',
        thisMtd: { value: current }, lyMtd: { value: 1000 }, growth: { value: Math.round((current - 1000) / 1000 * 1000) / 10 } },
});
const pulseFor = (url, role) => {
    const asOf = url.searchParams.get('asOf');
    const from = url.searchParams.get('from') || `${asOf.slice(0, 7)}-01`;
    const to = url.searchParams.get('to') || asOf;
    const own = role === 'user';
    const value = from === to ? (own ? 111 : 777) : (own ? 555 : 1775);
    const body = { thisMtd: windowReport(from, to, value), lmMtd: {}, lyMtd: {}, growth: { mom: { value: 999 }, yoy: { value: 888 } },
        comparable: comparisonPair(from, to, value),
        freshness: { lastSyncAt: '2026-08-31T08:10:00.000Z', oldestBranchSyncAt: '2026-08-31T07:00:00.000Z', eligibleShowrooms: 2, showroomsWithSyncRecord: 1 } };
    return { asOf: asOf || to, rangeMode: Boolean(url.searchParams.get('from')), selection: { valid: true, branchCodes: null }, ...body,
        ftd: asOf ? { date: asOf, ...body, thisMtd: windowReport(asOf, asOf, own ? 111 : 777), comparable: comparisonPair(asOf, asOf, own ? 111 : 777) } : null,
        metadata: { comparisonRule: 'elapsed_complete_months_vs_complete_months;partial_or_in_progress_periods_vs_same_elapsed_days_day_clamped' } };
};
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
const head = (actual, target) => ({ actual, target, base_target: target, state: target == null ? 'not-set' : 'set',
    tiers: target == null ? [] : [{ tier: 1, target, is_ratio: false, param: null }], active_tier: target == null ? null : 1,
    achievement_pct: actual != null && target > 0 ? Math.round(actual / target * 1000) / 10 : null, is_ratio: false, pending: false });
const targetsFor = (url, role) => {
    const month = url.searchParams.get('month');
    const kitty = { grossNewValue: 30, newAccounts: 3, preMaturedValue: 12, preMaturedAccounts: 1, netValue: 18, netAccounts: 2,
        collectionValue: 55, status: { kitty: 'ok', collection: 'ok' }, linkedInvoiceSales: { available: false, reason: 'source_not_configured' } };
    const stores = [
        { branch_id: 1, branch_code: 'QA1', branch_name: 'Synthetic One', active_since: '2024-04-01', coverage: true, coverage_state: 'data_present',
            scope: 'showroom_total', heads: { sale: head(80, 100), diamond: head(20, 40), antique: head(10, 20), kitty: head(30, 40) },
            category_actuals: { gold_plain: 40, diamond: 20, pjws: 10, others: 10 }, category_unclassified: { value: 4, pieces: 1, included_in: 'others' },
            category_buckets: { gold_plain: 40, diamond: 20, pjws: 10, others: 6, unclassified: 4 }, kitty },
        ...(role === 'user' ? [] : [
            { branch_id: 2, branch_code: 'QA2', branch_name: 'Synthetic Registered', active_since: null, coverage: false, coverage_state: 'registered',
                scope: 'showroom_total', heads: { sale: head(null, null), diamond: head(null, null), antique: head(null, null), kitty: head(null, null) },
                category_actuals: null, category_unclassified: null, category_buckets: null, kitty: null },
            { branch_id: 5, branch_code: 'QA5', branch_name: 'Synthetic Missing', active_since: '2024-04-01', coverage: false, coverage_state: 'missing',
                scope: 'showroom_total', heads: { sale: head(null, 200), diamond: head(null, null), antique: head(null, null), kitty: head(null, null) },
                category_actuals: null, category_unclassified: null, category_buckets: null, kitty: null },
        ]),
    ];
    return { stores, rsos: role === 'user' ? [{ emp_code: '101', branch_code: 'QA1', rso_name: 'QA Counter', heads: { sale: { actual: 40, target: 80, achievement_pct: 50 } } }] : [],
        storeScope: { scope: 'showroom_total', label: 'Showroom total (all RSOs)', viewerSalesScope: role === 'user' ? 'own_sales' : 'showroom_sales' },
        kittySummary: { ...kitty, month, showrooms: stores.length, observedShowrooms: 1, unattributedRows: 0, syncedAt: '2026-08-31T00:42:00.000Z' },
        kittySyncedAt: '2026-08-31T00:42:00.000Z', selection: { valid: true, branchCodes: null },
        actualWindow: { from: `${month}-01`, to: monthEnd(`${month}-01`) < '2026-09-01' ? monthEnd(`${month}-01`) : '2026-09-01', available: true } };
};
/* super_admin gets both founder figures; admin gets old gold as a failed read
   (status 'error', OQ-18) to prove the other figure and the trend still show. */
const trendFor = (role) => ({ months: [], rows: [],
    monthlyTotals: Array.from({ length: 13 }, (_, index) => ({ month: shift('2025-08-01', index).slice(0, 7), value: 800 + index * 50, bills: 4, pieces: 10, avgTicket: 200, coverage: true })),
    founderFlows: ['super_admin', 'admin'].includes(role) ? { available: true,
        oldGoldReceived: role === 'admin'
            ? { status: 'error', value: null, documents: null, paymentDocuments: null, observedShowrooms: null, showrooms: 3, includedInTotalSales: false }
            : { status: 'ok', value: 5000, documents: 1, paymentDocuments: 2, observedShowrooms: 1, showrooms: 3, includedInTotalSales: false },
        customerIdConversion: { status: 'ok', registered: 3, converted: 2, billConverted: 1, kittyOnly: 1, conversionPct: 66.7 } }
        : { available: false, reason: 'role_not_permitted' } });

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
const openRole = async (role, options = {}) => {
    const user = USERS[role];
    const context = await browser.newContext({ timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce', ...options });
    await context.addInitScript((saved) => { localStorage.setItem('sunaar.token', 'isolated-fixture'); localStorage.setItem('sunaar.user', JSON.stringify(saved)); }, user);
    await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/api/')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        const endpoint = url.pathname.slice(4);
        if (request.method() !== 'GET') {
            if (request.method() === 'POST' && endpoint === '/events/ticket') return route.fulfill({ status: 200, json: { ticket: 'fixture-ticket' } });
            report.writes.push(`${request.method()} ${endpoint}`);
            return route.fulfill({ status: 405, json: { message: 'Fixture is read-only' } });
        }
        report.requests.push({ role, endpoint, query: Object.fromEntries(url.searchParams) });
        let data = { rows: [], data: [], total: 0, pages: 0, page: 1, perPage: 15 };
        if (endpoint === '/auth/me') data = { user };
        if (endpoint === '/sales/reporting-roster') data = { roster: ROSTER.map((branch) => ({ ...branch, selected: false })), selection: { valid: true, branchCodes: null } };
        if (endpoint === '/sales/pulse') data = pulseFor(url, role);
        if (endpoint === '/sales/day') data = { date: url.searchParams.get('date'), selection: { valid: true }, totals: { value: 400, pieces: 2, bills: 1, avgTicket: 400 },
            freshness: { refreshed: true, lastSyncAt: '2026-09-01T00:05:00.000Z' }, branchFreshness: { lastSyncAt: '2026-09-01T00:10:00.000Z' } };
        if (endpoint === '/targets/dashboard') data = targetsFor(url, role);
        if (endpoint === '/sales/kitty-window') data = kittyWindowFor(url.searchParams.get('from'), url.searchParams.get('to'),
            targetsFor(new URL(`${base}/?month=${url.searchParams.get('from').slice(0, 7)}`), role).stores, TODAY_IST);
        if (endpoint === '/sales/branches-trend') data = trendFor(role);
        /* OB-21: the founder figures on their own endpoint. */
        if (endpoint === '/sales/founder-insights') data = trendFor(role).founderFlows;
        if (endpoint === '/sales/insights') data = { range: { from: url.searchParams.get('from'), to: url.searchParams.get('to') }, selection: { valid: true },
            coverage: {}, totals: {}, categories: [], branches: [], trend: [],
            dailyTrend: [{ date: url.searchParams.get('to'), observed: true, value: 500, bills: 2, pieces: 4, avgTicket: 250, byCategory: [] }] };
        /* Showroom performance reads the applied range here: one row per
           selling showroom with its own category split; Others carries the
           unclassified lines it holds, disclosed (showroomMixModel). */
        if (endpoint === '/sales/showrooms-range') {
            const rows = targetsFor(new URL(`${base}/?month=${(url.searchParams.get('to') || '').slice(0, 7)}`), role).stores.map((store) => ({ _branch_id: store.branch_id, branch_code: store.branch_code,
                branch_name: store.branch_name, coverage: store.coverage, coverage_state: store.coverage_state,
                value: store.coverage ? store.heads.sale.actual : null, bills: store.coverage ? 5 : null, pieces: store.coverage ? 13 : null,
                avg_ticket: store.coverage ? 16 : null,
                by_category: store.category_actuals ? [
                    { slug: 'gold-plain', value: store.category_actuals.gold_plain, pieces: 3 },
                    { slug: 'diamond-jewellery', value: store.category_actuals.diamond, pieces: 3 },
                    { slug: 'pjws', value: store.category_actuals.pjws, pieces: 3 },
                    { slug: 'others', value: store.category_actuals.others, pieces: 4, unclassified: { value: store.category_unclassified.value, pieces: 1 } },
                ] : [] }));
            data = { rows, total: rows.length, pages: 1, page: 1, perPage: 50, rangeTotal: { value: null }, filteredTotal: { value: null }, coverage: {} };
        }
        if (endpoint === '/events/stream') return route.fulfill({ status: 204, body: '' });
        return route.fulfill({ status: 200, json: data });
    });
    const rolePage = await context.newPage();
    rolePage.setDefaultNavigationTimeout(60000);
    rolePage.setDefaultTimeout(20000);
    rolePage.on('pageerror', (error) => report.errors.push(`${role}: ${error.message}`));
    rolePage.on('dialog', (dialog) => { report.errors.push(`native ${dialog.type()} dialog`); dialog.dismiss(); });
    await rolePage.clock.install({ time: NOW });
    return { context, page: rolePage };
};
const text = async (locator) => (await locator.innerText()).replace(/\s+/g, ' ').trim();
/* Batch 18 (owner-approved Anvatrix pages): every figure is an Anvatrix Stat
   (.ax-stat: eyebrow, value, foot), found by its eyebrow label. */
const stat = (target, label, scope = '#main-content') => target.locator(`${scope} .ax-stat`)
    .filter({ has: target.locator('.ax-stat-eyebrow', { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) });
const statValue = async (locator) => (await locator.locator('.ax-stat-value').innerText()).trim();
const statFoot = async (locator) => text(locator.locator('.ax-stat-foot'));
const noOverflow = (target) => target.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const check = (name) => report.checks.push(name);
/* Definitions the pre-batch-18 dashboards showed that the approved pages do
   not. Each runs the ORIGINAL assertion; a miss is recorded once and fails the
   run at the end, after every other check, for the owner to restore or retire. */
const gaps = new Map();
const gap = async (name, fn) => {
    try { await fn(); } catch (error) { if (!gaps.has(name)) gaps.set(name, String(error.message).split('\n')[0]); }
};

try {
    await fs.mkdir(out, { recursive: true });
    const admin = await openRole('super_admin');
    page = admin.page;
    const figures = {};

    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
        // Retired: pre-batch-18 design (under 768px the period cards were one Today / FTD / MTD tab group).
        const ftd = stat(page, 'FTD · For the day', '#dbx-periods');
        await ftd.locator('.ax-stat-value').filter({ hasText: '₹777' }).waitFor();
        /* HOME-10 / HOME-11 (restored 25-Sep-2026): the one business date,
           its bills, average bill and showroom coverage, and the same date
           last month and last year over the same showrooms, both amounts
           written out so the percentage can be checked on a phone. */
        assert.equal(await statFoot(ftd),
            '31-Aug-2026 · IST · 5 bills · avg ₹155 · 1 of 2 open showrooms sent sales · −2.9% vs 31-Jul · 1 showroom · ₹777 vs ₹800 · −22.3% vs 31-Aug-2025 · 1 showroom · ₹777 vs ₹1K',
            'FTD is the one business date, and says how complete it is');
        const order = await page.locator('#dbx-periods .ax-stat-eyebrow').allTextContents();
        assert.deepEqual(order.slice(0, 3).map((label) => label.split(' ·')[0].trim()), ['Today', 'FTD', 'MTD'], 'FTD sits beside Today and MTD');
        const ftdRequest = report.requests.findLast((request) => request.endpoint === '/sales/pulse' && request.query.asOf);
        assert.deepEqual({ from: ftdRequest.query.from, to: ftdRequest.query.to, asOf: ftdRequest.query.asOf }, { from: '2026-08-31', to: '2026-08-31', asOf: '2026-08-31' });

        /* Sales by head (#dbx-heads): one Total sales column plus the four heads.
           The unclassified sales that belong to no head are reported in full —
           amount and line count — in the section note, so nothing unmapped
           hides inside Others and the heads never silently fall short of Total. */
        const heads = page.locator('#dbx-heads [data-head-col]');
        await heads.nth(4).waitFor();
        assert.equal(await heads.count(), 5, 'Total sales and the four heads');
        const headNote = await text(page.locator('#dbx-heads .ax-section-sub').last());
        assert.match(headNote, /₹125 unclassified \(2 lines, no main category\) add up to Total sales/);
        assert.match(await text(page.locator('#dbx-heads [data-head-col="others"]')), /Others ₹50/i, 'Others is mapped Others only');
        assert.doesNotMatch(await text(page.locator('#dbx-heads')), /Includes ₹/);
        assert.equal(await statValue(page.locator('#dbx-heads [data-head-col="total"]')), '₹1.8K');
        const totalFoot = await statFoot(page.locator('#dbx-heads [data-head-col="total"]'));
        /* HOME-15 (restored): the selected period's average bill. */
        assert.match(totalFoot, /5 bills · avg ₹355/i);
        /* HOME-37 (restored): the exact rupees behind ₹1.8K — the hover title,
           and on a phone (no hover) the end of the caption. */
        assert.equal(await page.locator('#dbx-heads [data-head-col="total"] .ax-stat-value').getAttribute('title'), '₹1,775');
        if (width === 360) assert.match(totalFoot, / · exact ₹1,775$/, 'a phone reads the exact rupees in the caption');
        else assert.doesNotMatch(totalFoot, /exact ₹/, 'a pointer reads them in the title');

        const insights = page.locator('#dbx-insights');
        const conversionCard = stat(page, 'Customer ID conversion', '#dbx-insights');
        await conversionCard.waitFor();
        assert.equal(await statValue(conversionCard), '66.7%');
        /* OQ-03: customer-ID figures are never titled as walk-ins. */
        assert.match(await statFoot(conversionCard), /never walk-ins/);
        const insightsText = await text(insights);
        assert.doesNotMatch(insightsText, /Walk-in conversion · customer IDs/);
        /* HOME-34 (restored): OQ-03's note in the insights footnote. */
        assert.match(insightsText, /Walk-in conversion from reception visits will appear alongside once visits are imported/);
        const oldGold = stat(page, 'Old gold received', '#dbx-insights');
        assert.equal(await statValue(oldGold), '₹5K');
        assert.match(await statFoot(oldGold), /^Payments GEP · never a sales head/, 'old gold is the payments GEP mode, never counted as sales');
        /* HOME-32 / HOME-33 (restored): the documents and showrooms behind
           old gold, and the counts behind the conversion rate. */
        assert.equal(await statFoot(oldGold),
            'Payments GEP · never a sales head · 01-Aug-2026 – 31-Aug-2026 · GEP payment documents 1 · Showrooms with payment records 1 of 3');
        assert.equal(await statFoot(conversionCard), 'Customer IDs registered 3 · Converted 2 · never walk-ins');
        assert.doesNotMatch(insightsText, /Source not configured/);

        /* Showroom performance: one card per showroom; the achievement is in
           the card head, and a showroom without actual records reads No data,
           never ₹0. */
        const card = (code) => page.locator('#dbx-showrooms .ax-list-card')
            .filter({ has: page.locator('.ax-list-title', { hasText: new RegExp(`^${code}$`) }) });
        assert.match(await text(card('QA1').locator('.ax-list-head')), /QA1 Synthetic One · 80\.0% of Aug 2026 target ₹80/);
        assert.match(await text(card('QA5').locator('.ax-list-head')), /QA5 Synthetic Missing · No data No data/);
        assert.doesNotMatch(await card('QA5').textContent(), /₹0/, 'a showroom without records is never ₹0');
        assert.match(await text(card('QA2').locator('.ax-list-head')), /Registered/);
        // Retired: pre-batch-18 design (table columns, coverage chip, neutral-ink achievement bar).
        await card('QA1').locator('button.ax-list-head').click();
        const qa1Detail = await text(card('QA1').locator('.ax-list-body'));
        /* The row's own category split: the unclassified ₹4 is inside Others
           and said so, never hidden in it. */
        assert.match(qa1Detail, /Others ₹10 · 12\.5% · incl\. ₹4 unclassified/);
        assert.match(qa1Detail, /Sale target 80\.0% of ₹100 · Aug 2026/);
        assert.match(qa1Detail, /Kitty gross new ₹30 · 1–31 Aug 2026/);
        /* HOME-23 (restored): each head target of the month, its own actual
           of its own base-tier target. */
        assert.match(qa1Detail, /Diamond target ₹20 of ₹40 · 50\.0% Antique \/ PJWS target ₹10 of ₹20 · 50\.0% Kitty target ₹30 of ₹40 · 75\.0%/, qa1Detail);
        assert.match(qa1Detail, /Head targets · set separately from the ₹100 showroom target · Aug 2026 \(whole month\)/i);
        await card('QA1').locator('button.ax-list-head').click();
        assert.ok(await noOverflow(page), `Main dashboard overflow at ${width}`);
        await page.screenshot({ path: path.join(out, `w806-dashboard-${width}.png`), fullPage: true });
        if (width === 1440) {
            /* The same four figures, read from where Home shows them. */
            figures.main = {
                ftd: await statValue(ftd),
                unclassified: headNote.match(/plus (\S+) unclassified/)[1],
                kitty: await statValue(page.locator('#dbx-kitty [data-kitty="gross-month"]')),
                saleAchievement: totalFoot.match(/(\S+%) of ₹100 target/)[1],
            };
        }
    }
    check('Main: FTD card beside Today and MTD; Sales by head with the unclassified amount in its note; founder flow figures; showroom cards with missing as No data; no overflow at 360/1440');

    /* FTD date in the report filters: kept in the URL, sent as asOf. */
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31&ftd=2026-08-15`);
    const mainFtd = stat(page, 'FTD · For the day', '#dbx-periods');
    await mainFtd.locator('.ax-stat-foot', { hasText: '15-Aug-2026 · IST' }).waitFor();
    assert.ok(report.requests.some((request) => request.endpoint === '/sales/pulse' && request.query.asOf === '2026-08-15' && request.query.from === '2026-08-15'));
    /* The FTD date is a field of the Home filters (Anvatrix Tools). */
    assert.equal(await page.getByRole('group', { name: 'Home filters' }).getByLabel('FTD date', { exact: true }).inputValue(), '15-Aug-2026');
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31&ftd=2026-09-05`);
    await mainFtd.locator('.ax-stat-value', { hasText: 'The FTD date cannot be after today in India.' }).waitFor();
    assert.equal(report.requests.some((request) => request.query.asOf === '2026-09-05'), false, 'An FTD after today is never requested');
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31&ftd=2026-08-15`);
    await mainFtd.locator('.ax-stat-foot', { hasText: '15-Aug-2026 · IST' }).waitFor();
    await page.getByRole('button', { name: 'Open Sales Dashboard', exact: true }).click();
    await page.waitForURL(/\/sales\/dashboard/);
    assert.equal(new URL(page.url()).searchParams.get('ftd'), '2026-08-15', 'Drill navigation keeps the FTD date');
    const salesFtd = stat(page, 'FTD · For the day');
    await salesFtd.locator('.ax-stat-foot', { hasText: '15-Aug-2026 · one IST business day' }).waitFor();
    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    await page.waitForFunction(() => !new URL(location.href).searchParams.has('ftd'));
    await salesFtd.locator('.ax-stat-foot', { hasText: '31-Aug-2026 · one IST business day' }).waitFor();
    assert.equal(await page.getByRole('group', { name: 'Sales overview filters' }).getByLabel('FTD date', { exact: true }).inputValue(), '31-Aug-2026',
        'Reset leaves nothing pending');
    check('FTD date comes from the URL filter, is sent as a one-day pulse with asOf, a future FTD date is refused without a request, drill navigation keeps it and Reset returns to yesterday');

    /* An elapsed complete month (June, on 01-Sep): 30 days against 31 are stated. */
    await page.goto(`${base}/dashboard?from=2026-06-01&to=2026-06-30`);
    const juneMom = page.locator('#dbx-compare [data-comparison="mom"]');
    await juneMom.locator('.ax-stat-foot', { hasText: '30 days vs 31 days' }).waitFor();
    assert.match(await statFoot(juneMom), /^1–30 Jun 2026 vs 1–31 May 2026 · 30 days vs 31 days/);
    assert.equal(await page.locator('#dbx-periods .ax-stat').count(), 3, 'three period cards at every range');
    check('complete month against the whole previous month; unequal day counts disclosed; still exactly three period cards');

    /* The Sales Dashboard: the same shared parts, the same figures. */
    await page.goto(`${base}/sales/dashboard?from=2026-08-01&to=2026-08-31`);
    await salesFtd.locator('.ax-stat-value').filter({ hasText: '₹777' }).waitFor();
    const salesTotal = stat(page, 'Total sales', '#sov-targets');
    await salesTotal.locator('.ax-stat-foot', { hasText: 'target' }).waitFor();
    const salesTargetsNote = await text(page.locator('#sov-targets .ax-section-sub'));
    const salesTotalFoot = await statFoot(salesTotal);
    figures.sales = {
        ftd: await statValue(salesFtd),
        unclassified: (salesTargetsNote.match(/plus (\S+) unclassified/) || [])[1],
        kitty: await statValue(page.locator('#sov-kitty [data-kitty="gross-month"]')),
        saleAchievement: (salesTotalFoot.match(/(\S+%) of ₹100 target/) || [])[1],
    };
    assert.deepEqual(figures.sales, figures.main, 'Both dashboards show identical figures for the same fixture');
    assert.match(salesTotalFoot, /80\.0% of ₹100 target/, 'the sale achievement reads the same words as the Main Dashboard');
    assert.match(salesTargetsNote, /sum of actual ÷ sum of base-tier target/, 'and the section states the base-tier basis');
    assert.equal(await statValue(page.locator('#sov-kitty [data-kitty="collection-month"]')), '₹55');
    assert.equal(await page.locator('#dbx-insights').count(), 0, 'Business insights stay on the Main Dashboard');
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        assert.ok(await noOverflow(page), `Sales dashboard overflow at ${width}`);
        await page.screenshot({ path: path.join(out, `w806-sales-dashboard-${width}.png`), fullPage: true });
    }
    check(`Sales Dashboard: same FTD card, unclassified note, Kitty and sale achievement; identical figures ${JSON.stringify(figures.main)}`);
    await admin.context.close();

    /* Admin sees founder flows; one failed figure reads "Could not load" while the
       other figure and the 13-month trend still show. A branch manager never requests them. */
    const plainAdmin = await openRole('admin');
    await plainAdmin.page.setViewportSize({ width: 1440, height: 900 });
    await plainAdmin.page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    const adminInsights = plainAdmin.page.locator('#dbx-insights');
    await adminInsights.getByText('66.7%').waitFor();
    const oldGoldCard = stat(plainAdmin.page, 'Old gold received', '#dbx-insights');
    assert.equal(await statValue(oldGoldCard), 'Could not load · retry shortly');
    assert.doesNotMatch(await text(oldGoldCard), /₹0|No data/, 'A failed read is never ₹0 or No data');
    await adminInsights.locator('.ax-list-card').first().waitFor();
    assert.ok(await adminInsights.locator('.ax-list-card').count() > 0, 'The trend still shows');
    assert.equal(await adminInsights.getByText('The 13-month trend could not load').count(), 0);
    await plainAdmin.context.close();
    const manager = await openRole('branch_manager');
    await manager.page.setViewportSize({ width: 1440, height: 900 });
    await manager.page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    await stat(manager.page, 'FTD · For the day', '#dbx-periods').locator('.ax-stat-value').filter({ hasText: '₹777' }).waitFor();
    assert.equal(await manager.page.locator('#dbx-insights').count(), 0);
    assert.equal(report.requests.filter((request) => request.role === 'branch_manager' && request.endpoint === '/sales/branches-trend').length, 0);
    assert.equal(report.requests.filter((request) => request.role === 'branch_manager' && request.endpoint === '/sales/founder-insights').length, 0);
    await manager.context.close();
    check('customer ID conversion and old gold for admin and super_admin only; a failed founder figure reads its reason, never Rs 0 or No data, and leaves the other figure and the trend');

    /* The RSO: own figures (· My sales) and the showroom total, labelled. */
    const rso = await openRole('user');
    await rso.page.setViewportSize({ width: 390, height: 900 });
    await rso.page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    const rsoFtd = stat(rso.page, 'FTD · For the day · My sales', '#dbx-periods');
    await rsoFtd.locator('.ax-stat-value').filter({ hasText: '₹111' }).waitFor();
    const scopeBanner = rso.page.locator('.ax-banner').filter({ has: rso.page.locator('.ax-banner-title', { hasText: 'Showroom total (all RSOs)' }) });
    await scopeBanner.waitFor();
    assert.match(await text(scopeBanner), /covers every RSO in your showroom; the sales figures show your own sales/);
    /* HOME-21 (restored): the Kitty block is the whole showroom for an RSO. */
    assert.match(await text(rso.page.locator('#dbx-kitty')), /Showroom total \(all RSOs\) · your whole showroom/);
    assert.equal(await rso.page.locator('#dbx-showrooms .ax-list-card').count(), 1, 'Own showroom only');
    assert.ok(await noOverflow(rso.page), 'RSO overflow at 390');
    await rso.page.screenshot({ path: path.join(out, 'w806-dashboard-rso-390.png'), fullPage: true });
    await rso.page.goto(`${base}/sales/dashboard?from=2026-08-01&to=2026-08-31`);
    await stat(rso.page, 'FTD · For the day · My sales').locator('.ax-stat-value').filter({ hasText: '₹111' }).waitFor();
    await rso.context.close();
    check('RSO: FTD is own sales (· My sales); the page carries the Showroom total label; own showroom only');

    /* Phone layout (owner, 24-Sep-2026: "Mobile me UI ache se align nahi
       hai"): the Sales Dashboard for an admin, and Home and the Sales
       Dashboard for an RSO (My sales, My targets), at 360 / 390 / 430 on a
       touch screen (web/test/helpers/mobile-probe.mjs). */
    report.phoneLayout = [];
    const phoneAdmin = await openRole('super_admin', { hasTouch: true });
    await sweepPhoneLayout(phoneAdmin.page, '/sales/dashboard', {
        results: report.phoneLayout,
        open: async () => {
            await phoneAdmin.page.goto(`${base}/sales/dashboard?from=2026-08-01&to=2026-08-31`);
            await stat(phoneAdmin.page, 'FTD · For the day').locator('.ax-stat-value').filter({ hasText: '₹777' }).waitFor();
            await stat(phoneAdmin.page, 'Total sales', '#sov-targets').locator('.ax-stat-foot', { hasText: 'target' }).waitFor();
            /* Owner decision 25-Sep-2026: no label wraps on a phone. */
            await assertOneLineLabels(phoneAdmin.page, '/sales/dashboard');
        },
    });
    await phoneAdmin.context.close();
    const phoneRso = await openRole('user', { hasTouch: true });
    for (const route of ['/dashboard', '/sales/dashboard']) {
        await sweepPhoneLayout(phoneRso.page, `RSO ${route}`, {
            results: report.phoneLayout,
            open: async () => {
                await phoneRso.page.goto(`${base}${route}?from=2026-08-01&to=2026-08-31`);
                await stat(phoneRso.page, 'FTD · For the day · My sales').locator('.ax-stat-value').filter({ hasText: '₹111' }).waitFor();
                /* One-line labels: "My sales" moves from the half-width labels
                   to the start of their captions on a phone, never dropped. */
                await assertOneLineLabels(phoneRso.page, `RSO ${route}`);
                const ftdFoot = await stat(phoneRso.page, 'FTD · For the day · My sales').locator('.ax-stat-foot').innerText();
                assert.match(ftdFoot, /^My sales · /, `RSO ${route}: the FTD caption carries My sales on a phone`);
            },
        });
    }
    await phoneRso.context.close();
    check('phone layout probe: Sales Dashboard (admin) and Home and Sales Dashboard (RSO) at 360 / 390 / 430 on a touch screen');

    assert.deepEqual(report.writes, [], 'No writes except POST /api/events/ticket');
    assert.deepEqual(report.errors, []);
    report.gaps = Object.fromEntries(gaps);
    assert.deepEqual([...gaps.keys()], [],
        `Definitions the pre-batch-18 dashboards showed and the approved pages do not (owner decision needed):\n - ${[...gaps.entries()].map(([k, v]) => `${k} [${v}]`).join('\n - ')}`);
} catch (error) {
    report.failure = error.stack || error.message;
    report.gaps = Object.fromEntries(gaps);
    report.body = await page?.locator('body').innerText().catch(() => null);
    await page?.screenshot({ path: path.join(out, 'w806-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(out, 'w806-dashboards-browser.json'), JSON.stringify({ ...report, requests: report.requests.length }, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, errors: report.errors, writes: report.writes }));
