/* Dashboard definitions (W8-06: DASH-04/05/06/12/16/17/19) on the Main and
 * Sales dashboards. Synthetic data only: every /api call is answered here; any
 * write other than POST /api/events/ticket (the realtime stream ticket) fails
 * the run. Covers the FTD card and its filter field (OQ-01), the five-bucket
 * category grid with Unclassified, founder flows (old gold from GEP, customer
 * ID conversion; admin and above; one figure failing on its own, OQ-18), the
 * complete-month day-count disclosure, the showroom table's coverage chip and
 * bar, the RSO's showroom total label on Kitty, identical figures on both
 * dashboards, and no page overflow at 360 and 1440.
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
const openRole = async (role) => {
    const user = USERS[role];
    const context = await browser.newContext({ timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce' });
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
        if (endpoint === '/sales/branches-trend') data = trendFor(role);
        /* OB-21: the founder figures on their own endpoint. */
        if (endpoint === '/sales/founder-insights') data = trendFor(role).founderFlows;
        if (endpoint === '/sales/insights') data = { range: { from: url.searchParams.get('from'), to: url.searchParams.get('to') }, selection: { valid: true },
            coverage: {}, totals: {}, categories: [], branches: [], trend: [],
            dailyTrend: [{ date: url.searchParams.get('to'), observed: true, value: 500, bills: 2, pieces: 4, avgTicket: 250, byCategory: [] }] };
        if (endpoint === '/sales/showrooms-range') data = { rows: [], total: 0, pages: 0, page: 1, perPage: 15, rangeTotal: { value: null }, filteredTotal: { value: null }, coverage: {} };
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
const text = async (locator) => (await locator.innerText()).replace(/\s+/g, ' ');
const kpi = (target, label) => target.locator('.kpi').filter({ hasText: label });
const noOverflow = (target) => target.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
/* The resolved value of a theme token, so a colour assertion compares like
   with like instead of pinning a literal that a theme change would break. */
const inkSoft = (target) => target.evaluate(() => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--color-text-soft)';
    document.body.appendChild(probe);
    const value = getComputedStyle(probe).color;
    probe.remove();
    return value;
});
const check = (name) => report.checks.push(name);

try {
    await fs.mkdir(out, { recursive: true });
    const admin = await openRole('super_admin');
    page = admin.page;
    const figures = {};

    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
        /* Under 768px the three period cards are one tab group and only the
           active panel is shown (Dashboard.jsx PeriodTabs; .dbx-period-panel
           [hidden] { display: none }), so the FTD card is opened by its tab
           instead of being waited for while it is hidden. MTD is the default
           panel. */
        if (width < 768) await page.getByRole('tablist', { name: 'Sales period' }).getByRole('tab', { name: 'FTD', exact: true }).click();
        const ftd = kpi(page, 'FTD · For the day');
        await ftd.locator('.kpi__value').filter({ hasText: '₹777' }).waitFor();
        const ftdText = await text(ftd);
        /* The Main Dashboard mounts FtdKpiCard with `stacked`, whose day line
           reads '· one complete business day · IST'; the Sales Dashboard keeps
           the one-line '· one IST business day' wording asserted further down. */
        assert.match(ftdText, /31-Aug-2026 · one complete business day · IST/);
        assert.match(ftdText, /5 bills · avg ₹155/);
        assert.match(ftdText, /1 of 2 open showrooms sent sales/);
        assert.match(ftdText, /vs 31-Jul · 1 showroom/, 'FTD compares the same date last month');
        assert.match(ftdText, /vs 31-Aug-2025 · 1 showroom/, 'and the same date last year');
        assert.doesNotMatch(ftdText, /vs LM/);
        const order = await page.locator('.dbx-kpis .kpi__label').allTextContents();
        assert.deepEqual(order.slice(0, 3).map((label) => label.split(' ·')[0]), ['Today', 'FTD', 'MTD'], 'FTD sits beside Today and MTD');
        const ftdRequest = report.requests.findLast((request) => request.endpoint === '/sales/pulse' && request.query.asOf);
        assert.deepEqual({ from: ftdRequest.query.from, to: ftdRequest.query.to, asOf: ftdRequest.query.asOf }, { from: '2026-08-31', to: '2026-08-31', asOf: '2026-08-31' });

        /* Round 2 replaced the five-bucket grid with 'Sales by head'
           (#dbx-heads): one Total sales column plus the four heads. The
           unclassified sales that belong to no head are still reported in
           full — amount and line count — in the grid's footnote, so nothing
           unmapped hides inside Others. */
        const heads = page.locator('#dbx-heads [data-head-col]');
        await heads.nth(4).waitFor();
        assert.equal(await heads.count(), 5, 'Total sales and the four heads');
        const headNote = await text(page.locator('#dbx-heads .dbx-headgrid__note'));
        assert.match(headNote, /₹125 unclassified \(2 lines, no main category\) add up to Total sales/);
        assert.match(await text(page.locator('#dbx-heads [data-head-col="others"]')), /Others ₹50/i, 'Others is mapped Others only');
        assert.doesNotMatch(await text(page.locator('#dbx-heads')), /Includes ₹/);
        assert.match(await text(page.locator('#dbx-heads [data-head-col="total"] .dbx-headcol__value')), /^₹1\.78k$/);
        assert.match(await text(page.locator('#dbx-heads [data-head-col="total"] .dbx-headcol__meta')), /5 bills · avg ₹355/i);

        const insights = page.locator('#dbx-insights');
        /* Business Insights is one KpiCard strip now (Dashboard.jsx:1307 ff.),
           with ONE footnote under it instead of a meta line per card. */
        const conversionCard = insights.locator('.kpi[data-insight="conversion"]');
        await conversionCard.waitFor();
        assert.equal((await conversionCard.locator('.kpi__label').textContent()).trim(), 'Customer ID conversion');
        /* OQ-03: customer-ID figures are never titled as walk-ins; the note says where walk-in conversion will appear. */
        assert.match(await text(insights.locator('.dbx-insights__note')), /Walk-in conversion from reception visits will appear alongside once visits are imported/);
        const insightsText = await text(insights);
        assert.doesNotMatch(insightsText, /Walk-in conversion · customer IDs/);
        assert.match(await text(insights.locator('.kpi[data-insight="old-gold"]')), /Old gold received ?₹5k.*GEP payment documents ?1.*Showrooms with payment records ?1 of 3/i);
        assert.match(await text(insights.locator('.dbx-insights__note')), /Old gold received is the payments GEP mode.*never counted as sales/);
        assert.match(await text(conversionCard), /Customer ID conversion ?66\.7%.*Customer IDs registered ?3.*Converted ?2/i);
        assert.doesNotMatch(insightsText, /Source not configured/);

        const table = page.locator('.showroom-target-table');
        if (width >= 768) {
            /* The Main Dashboard mounts variant="performance": one
               'Achievement' column, the four category columns beside it, and
               share of selection in the expanded card (ShowroomTargetTable
               performanceColumns). */
            assert.match(await text(table.locator('thead')),
                /Showroom.*Total sales.*Target.*Achievement.*Gold plain.*Diamond.*Antique \/ PJWS.*Others.*Kitty new · separate.*Coverage/i);
            /* ShowroomName renders the code as a chip and the name beside it,
               so 'CODE · Name' is only in the title attribute. */
            const qa1 = table.locator('tbody tr').filter({ has: page.locator('.dbx-code', { hasText: 'QA1' }) });
            assert.match(await text(qa1), /80\.0%.*Observed/);
            /* D-Main-Dashboard-desktop-1-8: the achievement bar is neutral ink
               at every state (dashboard.css .dbx-bar__fill), never a health
               colour; healthClass still marks the unknown, unfilled state. */
            assert.equal(await qa1.locator('.dbx-bar').count(), 1, 'One achievement bar in the row');
            assert.equal(await qa1.locator('.dbx-bar__fill').evaluate((node) => getComputedStyle(node).backgroundColor), await inkSoft(page),
                'Achievement bar is neutral ink');
            assert.match(await text(table.locator('tbody tr').filter({ has: page.locator('.dbx-code', { hasText: 'QA5' }) })), /Missing records/);
            /* The five buckets are the row's own category columns now, and the
               unclassified amount that belongs to none of them is stated in the
               table footnote — it is never folded into Others (₹6, not ₹10). */
            assert.equal(await text(qa1.locator('td').nth(7)), '₹6', 'Others holds no unclassified sales');
            assert.match(await text(table.locator('.showroom-target-table__footnote')),
                /₹4 of unclassified sales \(no main category\) is in Total sales but in no category column/);
            await page.getByRole('button', { name: 'Show QA1 head targets and drill-down' }).click();
            const detail = page.getByRole('region', { name: 'QA1 head targets and drill-down details' });
            await detail.waitFor();
            assert.match(await text(detail), /Head targets · set separately from the ₹100 showroom target/i);
        } else {
            /* Phones (D-Main-Dashboard-mobile-39-1): the card carries Sales /
               Target / Achv., and the coverage chip ONLY for an exception row,
               where a showroom without records also says so in a visible note
               rather than being shown as zero. */
            const records = table.locator('.app-data-table__mobile-record');
            const qa1Card = records.filter({ has: page.locator('.dbx-code', { hasText: 'QA1' }) });
            assert.match(await text(qa1Card), /Sales.*₹80.*Target.*₹100.*Achv\..*80\.0%/i);
            assert.equal(await qa1Card.locator('[data-coverage]').count(), 0, 'no coverage chip on an observed showroom');
            const qa5Card = records.filter({ has: page.locator('.dbx-code', { hasText: 'QA5' }) });
            assert.equal(await qa5Card.locator('[data-coverage="missing"]').count(), 1, 'coverage chip on the exception row');
            assert.match(await text(qa5Card), /No actual records · not counted as zero/i);
        }
        assert.ok(await noOverflow(page), `Main dashboard overflow at ${width}`);
        await page.screenshot({ path: path.join(out, `w806-dashboard-${width}.png`), fullPage: true });
        if (width === 1440) {
            /* The same four figures, read from where the round-2 page shows
               them: the unclassified amount is in the Sales by head footnote,
               the Kitty headline is the gross-new KpiCard, and the sale head's
               achievement is the target line on the Total sales column (the
               Main Dashboard has no 'sale' head KPI any more). */
            figures.main = {
                ftd: await ftd.locator('.kpi__value').innerText(),
                unclassified: headNote.match(/plus (\S+) unclassified/)[1],
                kitty: await page.locator('#dbx-kitty [data-kitty="gross"] .kpi__value').innerText(),
                saleAchievement: await page.locator('#dbx-heads [data-head-col="total"] .dbx-headcol__target .dbx-pct').innerText(),
            };
        }
    }
    check('Main: FTD card beside Today and MTD (behind the phone period tabs) with same-date deltas; Sales by head with the unclassified amount in its footnote; founder flow KpiCards; coverage chip and a neutral-ink achievement bar; Others holds no unclassified sales; expanded head targets; no overflow at 360/1440');

    /* FTD date in the report filters: applied with the other filters, kept in the URL, sent as asOf. */
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31&ftd=2026-08-15`);
    await kpi(page, 'FTD · For the day').getByText('15-Aug-2026 · one complete business day · IST', { exact: false }).waitFor();
    assert.ok(report.requests.some((request) => request.endpoint === '/sales/pulse' && request.query.asOf === '2026-08-15' && request.query.from === '2026-08-15'));
    /* The FTD date moved out of the reporting filter bar into the FTD card's
       status slot (D-Main-Dashboard-desktop-1-2), so the field is inside the
       KpiCard and the filter bar carries none. */
    assert.equal(await page.locator('.kpi__status .dbx-ftd-picker input[type="date"]').getAttribute('aria-label'), 'FTD date');
    assert.equal(await page.locator('.sales-reporting-filters').getByLabel(/FTD date/i).count(), 0, 'no FTD field in the filter bar');
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31&ftd=2026-09-05`);
    /* The refusal reads twice on this card now — once as the card's sub-line
       and once as the date field's own error — so the wait takes the first. */
    await kpi(page, 'FTD · For the day').getByText('The FTD date cannot be after today in India.').first().waitFor();
    assert.equal(report.requests.some((request) => request.query.asOf === '2026-09-05'), false, 'An FTD after today is never requested');
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31&ftd=2026-08-15`);
    await kpi(page, 'FTD · For the day').getByText('15-Aug-2026 · one complete business day · IST', { exact: false }).waitFor();
    await page.getByRole('button', { name: 'Open Sales Dashboard', exact: true }).click();
    await page.waitForURL(/\/sales\/dashboard/);
    assert.equal(new URL(page.url()).searchParams.get('ftd'), '2026-08-15', 'Drill navigation keeps the FTD date');
    await kpi(page, 'FTD · For the day').getByText('15-Aug-2026 · one IST business day', { exact: false }).waitFor();
    await page.getByRole('button', { name: 'Reset filters', exact: true }).click();
    await page.waitForFunction(() => !new URL(location.href).searchParams.has('ftd'));
    await kpi(page, 'FTD · For the day').getByText('31-Aug-2026 · one IST business day', { exact: false }).waitFor();
    assert.equal(await page.locator('.sales-reporting-filters__summary').getByText('Changes not applied').count(), 0, 'Reset leaves nothing pending');
    check('FTD date comes from the URL filter, is sent as a one-day pulse with asOf, a future FTD date is refused without a request, drill navigation keeps it and Reset returns to yesterday');

    /* An elapsed complete month (June, on 01-Sep): 30 days against 31 are stated. */
    await page.goto(`${base}/dashboard?from=2026-06-01&to=2026-06-30`);
    /* The selected period's total, bills, average bill and comparisons live in
       the Sales by head Total column now (Dashboard.jsx:1203-1216); there is no
       'Selected-period Sales' card on the Main Dashboard. */
    const juneTotal = page.locator('#dbx-heads [data-head-col="total"]');
    await juneTotal.getByText('vs LM compares 30 days against 31', { exact: false }).waitFor();
    assert.equal(await page.locator('.dbx-kpis .kpi').count(), 3, 'three period cards at every range');
    const junePill = await juneTotal.locator('.dbx-delta').first().getAttribute('title');
    assert.match(junePill, /LM window 01-May-2026 – 31-May-2026 IST · 30 days against 31/);
    check('complete month against the whole previous month; unequal day counts disclosed in the Sales by head Total column and the delta title; still exactly three period cards');

    /* The Sales Dashboard: the same shared parts, the same figures. */
    await page.goto(`${base}/sales/dashboard?from=2026-08-01&to=2026-08-31`);
    const salesFtd = kpi(page, 'FTD · For the day');
    await salesFtd.locator('.kpi__value').filter({ hasText: '₹777' }).waitFor();
    const salesCells = page.locator('#sov-cats .sales-cat-grid__cell');
    await salesCells.nth(4).waitFor();
    assert.equal(await salesCells.count(), 5);
    /* OB-26 (owner batch 13, DESIGN-R2-G1-FU10): the Sales Dashboard now mounts
       the SAME shared parts the Main Dashboard does, so both figures are read
       through the SAME selectors on both pages - [data-kitty="gross"] for the
       Kitty headline and the Sales-by-head Total column for the sale
       achievement. The assertion is stronger, not weaker: one selector can no
       longer find two different numbers on the two pages. */
    await page.locator('#sov-kitty [data-kitty="gross"] .kpi__value').waitFor();
    const salesTotalHead = page.locator('#sov-targets [data-head-col="total"]');
    await salesTotalHead.waitFor();
    figures.sales = {
        ftd: await salesFtd.locator('.kpi__value').innerText(),
        unclassified: await salesCells.nth(4).locator('.sales-cat-grid__cell-value').innerText(),
        kitty: await page.locator('#sov-kitty [data-kitty="gross"] .kpi__value').innerText(),
        saleAchievement: await salesTotalHead.locator('.dbx-headcol__target .dbx-pct').innerText(),
    };
    assert.deepEqual(figures.sales, figures.main, 'Both dashboards show identical figures for the same fixture');
    assert.match(await text(salesTotalHead.locator('.dbx-headcol__target')), /80\.0% of ₹100/,
        'the sale achievement reads the same words as the Main Dashboard');
    assert.match(await salesTotalHead.locator('.dbx-headcol__target').getAttribute('title'),
        /₹80 ÷ ₹100 base-tier target/, 'and its title still states the base-tier basis');
    assert.match(await text(page.locator('#sov-kitty')), /Collection · collection_value ?₹55/i);
    assert.equal(await page.locator('#dbx-insights').count(), 0, 'Business insights stay on the Main Dashboard');
    for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        assert.ok(await noOverflow(page), `Sales dashboard overflow at ${width}`);
        await page.screenshot({ path: path.join(out, `w806-sales-dashboard-${width}.png`), fullPage: true });
    }
    check(`Sales Dashboard: same FTD card, five buckets, Kitty and head strip; identical figures ${JSON.stringify(figures.main)}`);
    await admin.context.close();

    /* Admin sees founder flows; one failed figure reads "Could not load" while the
       other figure and the 13-month trend still show. A branch manager never requests them. */
    const plainAdmin = await openRole('admin');
    await plainAdmin.page.setViewportSize({ width: 1440, height: 900 });
    await plainAdmin.page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    const adminInsights = plainAdmin.page.locator('#dbx-insights');
    await adminInsights.getByText('66.7%').waitFor();
    const oldGoldCard = adminInsights.locator('.kpi[data-insight="old-gold"]');
    /* A failed founder read states its reason as the headline. Its sub-lines
       are the provenance line, not repeated 'Could not load' figures: the
       rebuilt card drops the per-figure lines when there is no figure
       (Dashboard.jsx oldGoldLines), so only the headline is asserted here. */
    assert.match(await text(oldGoldCard), /Old gold received ?Could not load · retry shortly/i);
    assert.doesNotMatch(await text(oldGoldCard), /₹0|No data/, 'A failed read is never ₹0 or No data');
    assert.match(await text(adminInsights), /Last 13 months/, 'The trend still shows');
    assert.equal(await adminInsights.getByText('The 13-month trend could not load.').count(), 0);
    await plainAdmin.context.close();
    const manager = await openRole('branch_manager');
    await manager.page.setViewportSize({ width: 1440, height: 900 });
    await manager.page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    await kpi(manager.page, 'FTD · For the day').locator('.kpi__value').filter({ hasText: '₹777' }).waitFor();
    assert.equal(await manager.page.locator('#dbx-insights').count(), 0);
    assert.equal(report.requests.filter((request) => request.role === 'branch_manager' && request.endpoint === '/sales/branches-trend').length, 0);
    await manager.context.close();
    check('customer ID conversion and old gold for admin and super_admin only; a failed founder figure reads its reason, never Rs 0 or No data, and leaves the other figure and the trend (its per-figure sub-lines are dropped with the figure, so only the headline reason is pinned)');

    /* The RSO: own figures (· My sales) and the showroom total, labelled, on Kitty. */
    const rso = await openRole('user');
    await rso.page.setViewportSize({ width: 390, height: 900 });
    await rso.page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    /* 390 is under the 768px compact breakpoint, so the FTD panel is opened
       by its tab before the card is read. */
    await rso.page.getByRole('tablist', { name: 'Sales period' }).getByRole('tab', { name: 'FTD', exact: true }).click();
    const rsoFtd = kpi(rso.page, 'FTD · For the day · My sales');
    await rsoFtd.locator('.kpi__value').filter({ hasText: '₹111' }).waitFor();
    await rso.page.locator('#dbx-kitty').getByText('Showroom total (all RSOs) · your whole showroom').waitFor();
    assert.match(await text(rso.page.locator('#dbx-kitty')), /Showroom total \(all RSOs\) · your whole showroom/);
    /* Showroom performance replaced the old #dbx-tva section; its footnote
       carries the same scope label for an own-sales viewer. */
    assert.match(await text(rso.page.locator('#dbx-showrooms')), /Showroom total \(all RSOs\)/);
    assert.equal(await rso.page.locator('.showroom-target-table .app-data-table__mobile-record').count(), 1, 'Own showroom only');
    assert.ok(await noOverflow(rso.page), 'RSO overflow at 390');
    await rso.page.screenshot({ path: path.join(out, 'w806-dashboard-rso-390.png'), fullPage: true });
    await rso.page.goto(`${base}/sales/dashboard?from=2026-08-01&to=2026-08-31`);
    await kpi(rso.page, 'FTD · For the day · My sales').locator('.kpi__value').filter({ hasText: '₹111' }).waitFor();
    await rso.context.close();
    check('RSO: FTD is own sales (· My sales); Kitty and targets carry the Showroom total label; own showroom only');

    assert.deepEqual(report.writes, [], 'No writes except POST /api/events/ticket');
    assert.deepEqual(report.errors, []);
} catch (error) {
    report.failure = error.stack || error.message;
    report.body = await page?.locator('body').innerText().catch(() => null);
    await page?.screenshot({ path: path.join(out, 'w806-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(out, 'w806-dashboards-browser.json'), JSON.stringify({ ...report, requests: report.requests.length }, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, errors: report.errors, writes: report.writes }));
