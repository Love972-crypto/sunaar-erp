import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
/* The one place the tests read the compact breakpoint and the width
   ladder from: it derives both from the app's own shared viewport hook
   (web/src/components/shared/useCompactView.js). OB-10 / CLEANUP-R4-G2-FU2. */
import { COMPACT_BREAKPOINT, WIDTHS } from './helpers/viewport.mjs';
/* Main dashboard fixture. Synthetic data only; writes: answerLiveEvents
   answers the realtime ticket (POST /api/events/ticket) and any other write
   fails the run. Founder flows (W8-06 / U156) cover each unavailable reason
   from flowUnavailable in Dashboard.jsx: not available for the role, source
   not configured, and one failed figure beside the trend and the other one. */
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const out = evidenceDir();
clearStaleFailure(out, 'dashboard-failure.png');
const NOW = new Date('2026-09-01T00:15:00Z');   // 05:45 IST on 01-Sep-2026; device clock is Los Angeles (31-Aug)
const report = { fixtureOnly: true, viewports: [], roles: [], checks: [], requests: [], writes: [], errors: [] };
const state = { mode: 'success', flows: 'ok', gates: {} };

const USERS = {
    super_admin: { id: 999999, full_name: 'QA Fixture', role: 'super_admin', account_type: 'admin', emp_code: '900001' },
    branch_manager: { id: 999998, full_name: 'QA Manager', role: 'branch_manager', account_type: 'admin', branch_name: 'Synthetic Targeted Showroom' },
    user: { id: 999997, full_name: 'QA Counter', role: 'user', account_type: 'admin', emp_code: '101', branch_name: 'Synthetic Targeted Showroom' },
};

/* ── synthetic payloads ──────────────────────────────────────────────── */
const head = (actual, baseTarget, extra = {}) => ({
    actual, target: baseTarget, base_target: baseTarget, base_tier: baseTarget == null ? null : 1,
    achievement_pct: actual != null && baseTarget > 0 ? Math.round((actual / baseTarget) * 1000) / 10 : null,
    state: baseTarget == null ? 'not-set' : 'set', is_ratio: false, param: null, pending: false, active_tier: baseTarget == null ? null : 1,
    tiers: baseTarget == null ? [] : [{ tier: 1, target: baseTarget, is_ratio: false, param: null }],
    actual_unit: 'INR', target_unit: 'INR', ...extra,
});
const ratioHead = (actual, param, saleActual) => {
    const target = Math.round((param * saleActual) / 100);
    return head(actual, target, { is_ratio: true, param, base_is_ratio: true, base_param: param, tiers: [{ tier: 1, target, is_ratio: true, param }] });
};
const noHeads = () => ({ sale: head(null, null), diamond: head(null, null), antique: head(null, null), kitty: head(null, null) });
const kitty = (gross, extra = {}) => ({
    grossNewValue: gross, newAccounts: null, preMaturedValue: null, preMaturedAccounts: null, netValue: null, netAccounts: null,
    collectionValue: null, observed: gross != null, status: { kitty: 'ok', collection: 'ok' },
    linkedInvoiceSales: { available: false, reason: 'source_not_configured' }, ...extra,
});
const store = (id, code, name, extra) => ({
    branch_id: id, branch_code: code, branch_name: name, active_since: '2024-04-01', coverage_state: 'data_present', coverage: true,
    scope: 'showroom_total', category_unclassified: { value: 0, pieces: 0, included_in: 'others' }, ...extra,
});
const STORES = [
    store(1, 'QA1', 'Synthetic Targeted Showroom', {
        heads: { sale: head(50, 100), diamond: ratioHead(5, 10, 50), antique: head(20, 40), kitty: head(30, 60) },
        category_actuals: { gold_plain: 20, diamond: 5, pjws: 20, others: 5 },
        kitty: kitty(30, { newAccounts: 3, preMaturedValue: 10, preMaturedAccounts: 1, netValue: 20, netAccounts: 2, collectionValue: 15 }),
    }),
    store(2, 'QA2', 'Synthetic Registered Showroom With No Target', {
        active_since: null, coverage_state: 'registered', coverage: false, heads: noHeads(),
        category_actuals: { gold_plain: null, diamond: null, pjws: null, others: null }, category_unclassified: null, kitty: kitty(null),
    }),
    store(3, 'QA3', 'Synthetic Untargeted Showroom With Recorded Sales', {
        heads: { sale: head(1000, null), diamond: head(0, null), antique: head(0, null), kitty: head(null, null) },
        category_actuals: { gold_plain: 1000, diamond: 0, pjws: 0, others: 0 }, kitty: kitty(null),
    }),
    store(4, 'QA4', 'Synthetic High Achiever', {
        heads: { sale: head(300, 300), diamond: ratioHead(30, 10, 300), antique: head(60, 60), kitty: head(90, 90) },
        category_actuals: { gold_plain: 150, diamond: 30, pjws: 60, others: 60 },
        kitty: kitty(90, { newAccounts: 9, preMaturedValue: 30, preMaturedAccounts: 3, netValue: 60, netAccounts: 6, collectionValue: 40 }),
    }),
    store(5, 'QA5', 'Synthetic Missing Records', {
        coverage_state: 'missing', coverage: false, heads: { ...noHeads(), sale: head(null, 200) },
        category_actuals: { gold_plain: null, diamond: null, pjws: null, others: null }, category_unclassified: null, kitty: kitty(null),
    }),
];
const RSOS = [
    { emp_code: '900001', branch_code: 'QA1', rso_name: 'QA Fixture', heads: {
        sale: { actual: null, target: 100, achievement_pct: null, actual_unit: 'INR', target_unit: 'INR' },
        diamond: { actual: 0, target: 0, achievement_pct: null, actual_unit: 'INR', target_unit: 'INR' },
        kitty: { actual: 50, target: null, achievement_pct: null, actual_unit: 'INR', target_unit: 'INR' },
    } },
    { emp_code: '101', branch_code: 'QA1', rso_name: 'QA Counter', heads: {
        sale: { actual: 40, target: 80, achievement_pct: 50, actual_unit: 'INR', target_unit: 'INR' },
    } },
];

const pad = n => String(n).padStart(2, '0');
const shiftMonths = (ymd, months) => {
    const [year, month, day] = ymd.split('-').map(Number);
    const first = new Date(Date.UTC(year, month - 1 + months, 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    return `${first.getUTCFullYear()}-${pad(first.getUTCMonth() + 1)}-${pad(Math.min(day, last))}`;
};
const monthEndOf = month => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);

const resolveSelection = (role, param) => {
    const allowed = role === 'super_admin' ? STORES.map(row => row.branch_code) : ['QA1'];
    const codes = String(param || '').split(',').map(code => code.trim().toUpperCase()).filter(Boolean);
    const valid = codes.every(code => allowed.includes(code));
    return { chosen: !valid ? [] : codes.length ? codes : allowed, selection: { branchCodes: codes, valid } };
};

const pulseFor = (from, to, selection) => {
    const multiMonth = from.slice(0, 7) !== to.slice(0, 7);
    return {
        asOf: to, rangeMode: true, selection,
        thisMtd: {
            window: { from, to },
            coverage: { showrooms: 5, eligibleShowrooms: 4, observedShowrooms: 3, missingShowrooms: 1, registeredShowrooms: 1, notOpenShowrooms: 0 },
            totals: { value: from === '2026-09-01' ? 500 : 1000, pieces: 12, bills: 4, avgTicket: 250, rsos: 2, branches: 3,
                grossSaleValue: 1200, returnValue: -200, returnLines: 1, undirectedLines: 0, returnRatioPct: 16.7 },
            byCategory: [
                { slug: 'gold-plain', value: 500, pieces: 6, pct: 50 },
                { slug: 'diamond-jewellery', value: 300, pieces: 3, pct: 30 },
                { slug: 'pjws', value: 200, pieces: 3, pct: 20 },
                { slug: 'others', value: 0, pieces: 0, pct: 0, unclassified: { value: 0, pieces: 0, includedIn: 'others' } },
            ],
        },
        growth: { mom: { value: 999 }, yoy: { value: 888 } },
        comparable: {
            mom: multiMonth
                ? { window: { from: null, to: null, available: false, reason: 'range_overlaps_comparison' }, basis: 'comparison-unavailable',
                    branchCount: 0, thisMtd: { value: null }, lmMtd: { value: null }, growth: { value: null } }
                : { window: { from: shiftMonths(from, -1), to: shiftMonths(to, -1), available: true }, basis: 'observed-records',
                    branchCount: 1, thisMtd: { value: 690 }, lmMtd: { value: 600 }, growth: { value: 15 } },
            yoy: { window: { from: shiftMonths(from, -12), to: shiftMonths(to, -12), available: true }, basis: 'observed-records',
                branchCount: 1, thisMtd: { value: 900 }, lyMtd: { value: 1000 }, growth: { value: -10 } },
        },
        freshness: state.mode === 'no-freshness'
            ? { lastSyncAt: null, oldestBranchSyncAt: null, eligibleShowrooms: 4, showroomsWithSyncRecord: 0 }
            : { lastSyncAt: '2026-08-31T08:10:00.000Z', oldestBranchSyncAt: '2026-08-31T07:00:00.000Z', eligibleShowrooms: 4, showroomsWithSyncRecord: 3 },
    };
};

const targetsFor = (month, role, resolved) => {
    let stores = STORES.filter(row => resolved.chosen.includes(row.branch_code)).map(row => structuredClone(row));
    if (state.mode === 'zero') stores = [store(1, 'QA1', 'Synthetic Targeted Showroom', { heads: { ...noHeads(), sale: head(0, 100) },
        category_actuals: { gold_plain: 0, diamond: 0, pjws: 0, others: 0 }, kitty: kitty(null) })];
    if (state.mode === 'no-targets') stores = stores.map(row => ({ ...row, heads: { ...noHeads(), sale: head(row.heads.sale.actual, null) } }));
    const end = monthEndOf(month);
    return {
        stores,
        /* /targets/dashboard reports the target month's coverage over exactly
           these rows; Dashboard.jsx builds the one coverage note from it, so a
           showroom with no records is named instead of counted as zero. */
        coverage: {
            showrooms: stores.length,
            observedShowrooms: stores.filter(row => row.coverage_state === 'data_present').length,
            registeredShowrooms: stores.filter(row => row.coverage_state === 'registered').length,
            notOpenShowrooms: stores.filter(row => row.coverage_state === 'not_open').length,
        },
        storeScope: { scope: 'showroom_total', label: 'Showroom total (all RSOs)', viewerSalesScope: role === 'user' ? 'own_sales' : 'showroom_sales' },
        kittySummary: { ...kitty(120, { newAccounts: 12, preMaturedValue: 40, preMaturedAccounts: 4, netValue: 80, netAccounts: 8, collectionValue: 55 }),
            month, showrooms: stores.length, observedShowrooms: 2, unattributedRows: 0 },
        kittySyncedAt: '2026-08-31T00:42:00.000Z',
        rsos: RSOS.filter(row => role === 'super_admin' || (role === 'user' ? row.emp_code === '101' : true)),
        selection: resolved.selection,
        actualWindow: { from: `${month}-01`, to: end < '2026-09-01' ? end : '2026-09-01', available: true },
    };
};

const trend = () => ({
    months: [], rows: [],
    monthlyTotals: Array.from({ length: 13 }, (_, index) => {
        const month = shiftMonths('2025-08-01', index).slice(0, 7);
        const gap = month === '2026-02';
        return { month, value: gap ? null : 800 + index * 50, bills: gap ? null : 4, pieces: gap ? null : 10, avgTicket: gap ? null : 200, coverage: !gap };
    }),
    /* W8-06 (OQ-13 batch 6, OQ-03 label): /sales/branches-trend founderFlows, old gold from the payments GEP mode. */
    founderFlows: founderFlows(),
});
/* state.flows: 'ok'; 'role' (the server withholds founder flows from this
   role); 'storage' (old gold's source is not configured); 'error' (the
   conversion read failed on its own savepoint, OQ-18). */
const OLD_GOLD_OK = { status: 'ok', value: 5000, documents: 1, paymentDocuments: 2, observedShowrooms: 1, showrooms: 5, includedInTotalSales: false };
const CONVERSION_OK = { status: 'ok', registered: 3, converted: 2, billConverted: 1, kittyOnly: 1, conversionPct: 66.7 };
const founderFlows = () => {
    if (state.flows === 'role') return { available: false, reason: 'role_not_permitted' };
    if (state.flows === 'storage') return { available: true, customerIdConversion: CONVERSION_OK,
        oldGoldReceived: { status: 'storage_not_configured', value: null, documents: null, paymentDocuments: null, observedShowrooms: null, showrooms: 5, includedInTotalSales: false } };
    if (state.flows === 'error') return { available: true, oldGoldReceived: OLD_GOLD_OK,
        customerIdConversion: { status: 'error', registered: null, converted: null, billConverted: null, kittyOnly: null, conversionPct: null } };
    return { available: true, oldGoldReceived: OLD_GOLD_OK, customerIdConversion: CONVERSION_OK };
};

const hold = name => { let release; const promise = new Promise(resolve => { release = resolve; }); state.gates[name] = { promise, release }; };
const releaseGate = name => { state.gates[name]?.release(); delete state.gates[name]; };
const waitUntil = async (predicate, label, timeout = 15000) => {
    const started = Date.now();
    while (Date.now() - started < timeout) {
        if (predicate()) return;
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`Timed out: ${label}`);
};

/* ── browser ─────────────────────────────────────────────────────────── */
await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
const openRole = async (role) => {
    const user = USERS[role];
    const context = await browser.newContext({ timezoneId: 'America/Los_Angeles', acceptDownloads: true });
    await context.addInitScript(saved => { localStorage.setItem('sunaar.token', 'isolated-fixture'); localStorage.setItem('sunaar.user', JSON.stringify(saved)); }, user);
    await context.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (!url.pathname.startsWith('/api/')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        /* The realtime ticket is the one write a read-only page makes. */
        const live = answerLiveEvents(route);
        if (live) return live;
        if (route.request().method() !== 'GET') {
            report.writes.push(`${route.request().method()} ${url.pathname}`);
            return route.fulfill({ status: 405, json: { message: 'Fixture is read-only' } });
        }
        const endpoint = url.pathname.slice(4);
        const branchCodes = url.searchParams.get('branchCodes') || '';
        const entry = { role, endpoint, branchCodes };
        let data = { rows: [], data: [] };
        if (endpoint === '/auth/me') data = { user };
        if (endpoint === '/sales/insights') report.requests.push(entry);
        if (endpoint === '/sales/reporting-roster') {
            report.requests.push(entry);
            if (state.gates.roster) await state.gates.roster.promise;
            const resolved = resolveSelection(role, branchCodes);
            const allowed = resolveSelection(role, '').chosen;
            data = { roster: STORES.filter(row => allowed.includes(row.branch_code)).map(row => ({ id: row.branch_id, code: row.branch_code,
                name: row.branch_name, active_since: row.active_since, selected: resolved.chosen.includes(row.branch_code) })), selection: resolved.selection };
        }
        if (endpoint === '/sales/pulse') {
            const from = url.searchParams.get('from'), to = url.searchParams.get('to');
            report.requests.push({ ...entry, from, to });
            if (state.mode === 'pulse-bg-error' && from === '2026-08-01') return route.fulfill({ status: 503, json: { message: 'Fixture pulse unavailable' } });
            data = pulseFor(from, to, resolveSelection(role, branchCodes).selection);
        }
        if (endpoint === '/sales/day') {
            report.requests.push({ ...entry, date: url.searchParams.get('date') });
            if (state.mode === 'sales-error') return route.fulfill({ status: 503, json: { message: 'Fixture sales unavailable' } });
            data = { date: url.searchParams.get('date'), selection: resolveSelection(role, branchCodes).selection,
                totals: { value: 400, pieces: 2, bills: 1, avgTicket: 400 }, freshness: { refreshed: true, lastSyncAt: '2026-09-01T00:05:00.000Z' },
                branchFreshness: { lastSyncAt: '2026-09-01T00:10:00.000Z', eligibleShowrooms: 4, showroomsWithSyncRecord: 2 } };
        }
        if (endpoint === '/targets/dashboard') {
            const month = url.searchParams.get('month');
            report.requests.push({ ...entry, month });
            if (state.gates.targets) await state.gates.targets.promise;
            if (state.mode === 'target-error') return route.fulfill({ status: 503, json: { message: 'Fixture targets unavailable' } });
            data = targetsFor(month, role, resolveSelection(role, branchCodes));
        }
        /* OB-15 (owner batch 10): the expanded showroom row reads this for its
           period lines, and the "Open <n> MTD bills" drill link takes its count
           from the SAME cached read. The bill count differs per window, so a
           link that read the wrong window would show the wrong number. */
        if (endpoint.startsWith('/sales/branch/')) {
            const from = url.searchParams.get('from'), to = url.searchParams.get('to');
            report.requests.push({ ...entry, from, to });
            /* The MTD window on this fixture's clock is 01-Sep-2026 only. */
            const bills = from === '2026-09-01' && to === '2026-09-01' ? 1234 : 7;
            data = { code: endpoint.split('/')[3], name: 'Synthetic showroom',
                totals: { value: 400, bills, sourceLines: 9, avgTicket: 400, coverage: true,
                    rsos: 1, vendors: 1, discount: 0 },
                byCategory: [], trend: [], trendTotals: {} };
        }
        if (endpoint === '/sales/branches-trend') {
            report.requests.push({ ...entry, from: url.searchParams.get('from'), to: url.searchParams.get('to') });
            data = trend();
        }
        /* OB-21 (owner batch 10): the founder figures have their own call now,
           so a slow or failed founder read never holds up the trend. */
        if (endpoint === '/sales/founder-insights') {
            report.requests.push({ ...entry, from: url.searchParams.get('from'), to: url.searchParams.get('to') });
            data = founderFlows();
        }
        if (endpoint === '/sales/showrooms-range/export.xlsx') {
            report.requests.push({ ...entry, from: url.searchParams.get('from'), to: url.searchParams.get('to') });
            return route.fulfill({ status: 200, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: Buffer.from('PK fixture workbook') });
        }
        return route.fulfill({ status: 200, json: data });
    });
    const rolePage = await context.newPage();
    rolePage.setDefaultNavigationTimeout(60000);
    rolePage.setDefaultTimeout(20000);
    rolePage.on('pageerror', error => {
        if (new URL(rolePage.url()).pathname === '/dashboard') report.errors.push(`${role}: ${error.message}`);
    });
    await rolePage.clock.install({ time: NOW });
    return { context, page: rolePage };
};

/* Round 2 replaced the Target-vs-Achievement KpiCard strip with 'Sales by
   head' (#dbx-heads): one `[data-head-col="total"]` column for Total sales
   plus one per SALES_HEADS entry, each carrying a `[data-head-target]` line
   instead of a KpiCard sub-line. */
const headCol = (target, slug) => target.locator(`#dbx-heads .dbx-headcol[data-head-col="${slug}"]`);
const targetLine = (target, slug) => headCol(target, slug).locator('.dbx-headcol__target');
const sectionOf = (target, id) => target.locator('section.sov-card', { has: target.locator(`#${id}`) });
const waitForSale = (target, text) => targetLine(target, 'total').filter({ hasText: text }).waitFor();
const noOverflow = target => target.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const requestsFor = endpoint => report.requests.filter(r => r.endpoint === endpoint);
const check = name => report.checks.push(name);

try {
    const admin = await openRole('super_admin');
    page = admin.page;

    for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
        await waitForSale(page, '87.5%');
        /* Five columns: Total sales plus the four heads (SALES_HEADS). The
           Kitty head is no longer one of them — it has its own section — so it
           is asserted with #dbx-kitty below. */
        assert.equal(await page.locator('#dbx-heads .dbx-headcol').count(), 5, 'Total sales and the four heads');
        assert.equal(await page.locator('#dbx-heads .dbx-headcol:not([data-head-col="total"])').count(), 4,
            'Gold plain, Diamond, Antique / PJWS and Others');
        assert.match(await targetLine(page, 'total').textContent(), /87\.5% of ₹400/,
            'Σ actual ÷ Σ base target, not the 75% average');
        assert.match(await targetLine(page, 'total').getAttribute('title'),
            /₹350 ÷ ₹400 base-tier target · 2 of 3 targeted showrooms · 1 without actual records/,
            'the rupees behind the percentage, and the excluded targeted showroom');
        /* The ratio-target wording is no longer on this strip (HeadTarget shows
           the achievement and the target only); it is still asserted on the
           expanded showroom row's Diamond head below. */
        assert.match(await headCol(page, 'diamond-jewellery').textContent(), /Diamond.*100\.0% of ₹/s);
        assert.match(await headCol(page, 'pjws').textContent(), /Antique \/ PJWS.*80\.0% of ₹/s);

        const headsText = await page.locator('#dbx-heads').textContent();
        assert.equal((await headCol(page, 'total').locator('.dbx-headcol__value').textContent()).trim(), '₹1k');
        assert.match(headsText, /\+15\.0%\s*vs LM 01-Jul–31-Jul-2026 · 1 showroom/);
        assert.doesNotMatch(headsText, /999|888/, 'Headline deltas use the same-showroom comparison');
        /* The applied reporting window moved behind 'About these figures'
           (D-Main-Dashboard-mobile-39-16); it is one tap away, never gone. */
        await page.getByRole('button', { name: /About these figures/ }).click();
        assert.match(await page.locator('#dbx-about').innerText(), /Applied range · 01-Aug-2026 – 31-Aug-2026 · IST/);
        await page.getByRole('button', { name: /Hide about these figures/ }).click();
        const kpis = await page.locator('.dbx-kpis').textContent();
        assert.doesNotMatch(kpis, /999|888/, 'Period cards carry no raw growth figures');
        assert.match(kpis, /MTD · Month to date.*₹500.*01-Sep-2026/s);
        assert.match(kpis, /Today.*₹400.*bills received till 05:40 IST/s, 'Today shows the selected showrooms’ own sync time');
        /* The five reporting buckets are the head columns now; the RSO count the
           old Selected-period card carried is not shown anywhere on this page,
           so it is not asserted rather than matched against a looser string. */
        assert.equal((await headCol(page, 'gold-plain').locator('.dbx-headcol__value').textContent()).trim(), '₹500');

        /* The target window is stated once, in the showroom table's footnote
           (D-Main-Dashboard-desktop-1-14). */
        assert.match(await page.locator('#dbx-showrooms .showroom-target-table__footnote').textContent(),
            /Targets · August 2026 \(whole month\) · actuals 01-Aug-2026 – 31-Aug-2026 · IST/);
        assert.equal(await page.locator('.dbx-head').count(), 3, 'Missing and zero RSO target heads remain visible');
        assert.match(await page.locator('.dbx-head').nth(0).textContent(), /No data.*₹100.*Not available/);
        assert.match(await page.locator('.dbx-head').nth(1).textContent(), /₹0.*₹0.*Not available/);
        assert.match(await page.locator('.dbx-head').nth(2).textContent(), /₹50.*Target not set.*Not available/);

        const status = await page.locator('.sales-reporting-filters__chips').textContent();
        /* Provenance stamps (DESIGN-R4-G2-FU5): the approved canvas draws TWO
           ice chips at 768px and up (design-canvas/main.body.html:22) and ONE
           compacted chip under it (DashboardMobile.dc.html:341). Neither width
           loses a reading. This payload is the cross-day case: the sales load
           is 31-Aug 13:40 IST while today's feed is 1-Sep 05:40 IST, so the
           compacted label has to keep the load's day - a bare "13:40" beside
           "today till 05:40" would read as a load from this morning, and a
           phone can never open the title the full stamps live in. Both shapes
           are asserted, not the looser union. */
        const stamps = page.locator('.sales-reporting-filters__chip--provenance');
        if (width < COMPACT_BREAKPOINT) {
            const compactStamp = stamps.filter({ hasText: /Days synced/ });
            assert.equal(await compactStamp.count(), 1, `${width}: one compact ice stamp`);
            assert.equal((await compactStamp.innerText()).replace(/\s+/g, ' ').trim(),
                'Days synced 31-Aug 13:40 · today till 05:40',
                `${width}: the compacted stamp names the day of a load that is not today’s`);
            const compactTitle = await compactStamp.getAttribute('title');
            for (const reading of ['Sales data as of 31-Aug-2026 13:40 IST',
                'oldest selected showroom load 31-Aug-2026 12:30 IST',
                'Today’s feed till 05:40 IST']) {
                assert.ok(compactTitle.includes(reading),
                    `${width}: the compact stamp still carries "${reading}" (${compactTitle})`);
            }
            assert.equal(await stamps.filter({ hasText: /Today’s feed till/ }).count(), 0,
                `${width}: the feed stamp is folded into the compact one, never printed twice`);
        } else {
            assert.match(status, /Sales data as of 31-Aug-2026 13:40 IST/);
            /* The as-of stamp names today's feed, in the ice-blue provenance
               tone (OQ-18); 'Updated HH:MM' is only the fallback for a page
               with no feed instant. */
            const feedChip = stamps.filter({ hasText: /Today’s feed till/ });
            assert.equal(await feedChip.count(), 1, `${width}: one ice-blue today-feed stamp`);
            assert.match(await feedChip.innerText(), /Today’s feed till \d{2}:\d{2} IST/);
        }
        assert.match(status, /Targets · Aug 2026/);
        /* ONE coverage sentence, in words (D-Main-Dashboard-mobile-39-11).
           PREMISE UPDATED 21-Sep-2026, owner-approved: OWNER_DECISIONS batch 10
           says "the coverage note speaks for the applied filter window", so the
           sentence now counts the PULSE coverage of the applied range
           (showrooms 5 / observed 3 / registered 1 / not open 0 => 3 of 4, gap
           1) and names that range instead of the target month. It states the
           gap as a count, because the applied-range read carries no showroom
           codes. The filter bar's own "without a sync record in this window"
           chip is suppressed while the note states the same gap (syncGapChip). */
        assert.doesNotMatch(status, /without a sync record in this window/, 'the note replaces the duplicate chip');
        const coverageNote = page.locator('.dbx-note--warn[data-coverage-note="missing"]');
        const coverageText = await coverageNote.innerText();
        assert.match(coverageText,
            /3 of 4 open showrooms sent sales in 01-Aug-2026 . 31-Aug-2026 . IST\. 1 showroom has no records and is not counted as zero\./,
            `the note names the applied range (${coverageText})`);
        assert.doesNotMatch(coverageText, /Aug 2026\./, 'and never the target month alone');
        assert.doesNotMatch(coverageText, /QA5/, 'target-month showroom codes are not borrowed by an applied-range note');

        /* Kitty (D-Main-Dashboard-desktop-1-5): the gross new value is the
           headline — one KpiCard at 768px and up, one card on a phone — and the
           JewelDB source fields sit behind a disclosure. */
        const kittyHeadline = width < COMPACT_BREAKPOINT
            ? page.locator('#dbx-kitty .dbx-kitty-card__value')
            : page.locator('#dbx-kitty [data-kitty="gross"] .kpi__value');
        assert.equal((await kittyHeadline.textContent()).trim(), '₹120');
        const kittyText = await page.locator('#dbx-kitty').textContent();
        assert.match(kittyText, /₹120.*80\.0%/s);
        assert.match(await sectionOf(page, 'dbx-kitty').textContent(), /Not added to Total Sales/);
        assert.match(kittyText, /Kitty synced 31-Aug-2026 06:12 IST/);
        assert.match(kittyText, /Linked invoice sales.*Source not configured/s);
        await page.getByRole('button', { name: /More Kitty fields|Show Kitty source fields/ }).click();
        const kittySource = page.locator('#dbx-kitty-source');
        const sourceText = await kittySource.innerText();
        assert.match(sourceText, /Pre-matured · pre_value_total/);
        /* U216: the unconfirmed Kitty amounts read as recorded in JewelDB (Scheme Calling / Customer 360 wording). */
        assert.match(sourceText, /Kitty source fields\s*Amounts as recorded in JewelDB · meaning not yet confirmed/);
        assert.match(await kittySource.locator('.mobile-data-card__row').filter({ hasText: 'net_value_total' }).locator('dd span').first().getAttribute('title'),
            /net_value_total as recorded in JewelDB/);
        await page.getByRole('button', { name: 'Hide Kitty source fields' }).click();

        const insights = page.locator('#dbx-insights');
        await insights.locator('svg[aria-label="Last 13 months sales trend"]').waitFor();
        const insightsText = await insights.textContent();
        /* The shortfall KpiCard states its own pace sentence now — 'Sale · Aug
           2026 is closed' — and carries one line per other head
           (Dashboard.jsx:1189-1207); 'month closed' was the retired shorthand.
           Read the card itself so a shortfall going missing still fails. */
        const shortfall = insights.locator('.kpi[data-insight="shortfall"]');
        const shortfallText = (await shortfall.innerText()).replace(/\s+/g, ' ');
        /* The KpiCard label is upper-cased by the shared type scale, so the
           label match is case-insensitive; the figures are not. */
        assert.match(shortfallText, /Target shortfall and run-rate ₹50 short Sale · Aug 2026 is closed/i);
        assert.match(shortfallText, /Antique \/ PJWS: ₹20 short · Aug 2026 is closed/);
        assert.match(shortfallText, /Kitty · gross new: ₹30 short · Aug 2026 is closed/);
        /* The ratio is defined once, in the section footnote (Dashboard.jsx:1254). */
        assert.match(insightsText, /Return ratio = return value ÷ gross sale value/);
        assert.match(insightsText, /16\.7%/);
        assert.match(insightsText, /Old gold received.*₹5k.*GEP payment documents 1.*Showrooms with payment records 1 of 5/s);
        assert.match(insightsText, /never counted as sales/, 'the provenance is in the one footnote now');
        assert.match(insightsText, /Customer ID conversion66\.7%.*Customer IDs registered 3.*Converted 2/s);
        assert.doesNotMatch(insightsText, /Source not configured/);
        assert.doesNotMatch(insightsText, /Walk-in conversion ·/, 'OQ-03: customer-ID figures are never titled as walk-ins');

        assert.ok(await page.getByText('Synthetic Registered Showroom With No Target').count() > 0, 'Registered showroom stays listed');
        assert.ok(await page.locator('.kpi-delta').evaluateAll(elements => elements.every(el => el.scrollWidth <= el.clientWidth + 1)), 'Comparison labels remain fully visible');
        assert.ok(await noOverflow(page), `Dashboard overflow ${width}`);
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(out, `dashboard-${width}.png`), fullPage: true });
        report.viewports.push(width);
    }
    check('head strip Σ/Σ at 8 widths without overflow');
    assert.ok(requestsFor('/sales/day').every(r => r.date === '2026-09-01'), 'Today uses India date rather than device date');
    /* Targets are whole-month figures for the month the applied range ends in.
       The MTD card always states THIS month's achievement, so when the range
       ends in another month the current month's targets are read as a second,
       separate whole-month request (Dashboard.jsx:525-530) — two months, never
       a partial range. The exact set is asserted so a stray month still fails. */
    const targetMonths = [...new Set(requestsFor('/targets/dashboard').map(r => r.month))].sort();
    assert.deepEqual(targetMonths, ['2026-08', '2026-09'],
        `whole-month targets: the selected period end, plus this month for the MTD card; saw ${targetMonths.join(', ')}`);
    assert.equal(requestsFor('/sales/insights').length, 0, '/sales/insights is never requested on /dashboard');
    assert.ok(requestsFor('/sales/reporting-roster').length > 0, 'The picker reads the reporting roster');
    check('India date, target month, no /sales/insights, roster for picker');

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    await waitForSale(page, '87.5%');
    /* The Main Dashboard's table is variant="performance", whose expanded row
       is the head-targets / periods / drill-down detail; the category buckets
       are the row's own columns and Kitty has its own section, so the Kitty
       detail card is not repeated here (its provenance is asserted against
       #dbx-kitty-source above). */
    const expand = page.getByRole('button', { name: 'Show QA1 head targets and drill-down' });
    await expand.focus();
    await page.keyboard.press('Enter');
    const detail = page.getByRole('region', { name: 'QA1 head targets and drill-down details' });
    await detail.waitFor();
    assert.equal(await detail.locator('.showroom-perf-detail__head').count(), 5,
        'Gold plain, Diamond, Antique / PJWS, Others and Kitty gross new');
    assert.match(await detail.locator('[data-head-row="diamond"]').textContent(), /10% of sale/);
    assert.match(await detail.locator('[data-head-row="kitty"]').textContent(), /₹30.*₹60.*50\.0%/s);
    /* QA1's OWN Gold plain actual (category_actuals.gold_plain = 20 above);
       ₹500 is the page-wide Gold plain column, asserted on #dbx-heads. With no
       head target the row says so instead of printing a 0% achievement. */
    assert.match(await detail.locator('[data-head-row="gold_plain"]').textContent(),
        /Gold plain.*₹20.*Target not set.*No achievement without a target/s,
        'the category figure the old expanded grid carried, with no faked achievement');
    const registeredRow = page.locator('.showroom-target-table tbody tr', { hasText: 'Synthetic Registered Showroom With No Target' });
    assert.match(await registeredRow.textContent(), /Registered · not trading yet/);
    /* The performance table expands through the icon-only toggle
       (expandIconOnly, ShowroomTargetTable.jsx:1075), and AppDataTable renders
       NO toggle at all for a row that cannot expand (AppDataTable.jsx:297) —
       a registered showroom therefore offers none, rather than a disabled one. */
    assert.equal(await registeredRow.getByRole('button', { name: /Show QA2/ }).count(), 0,
        'Registered showroom cannot expand');
    check('keyboard expansion with the five head rows and the ratio target; registered row not expandable');

    /* ── OB-15: the "Open <n> MTD bills" drill link ──────────────────────── */
    /* The owner asked for the Main Dashboard's expanded showroom row to open
       that showroom's MTD bills. The count in the label is the one the period
       block already fetched, so no second read is made; the link carries the
       showroom AND the MTD window, and lands on the Bills section itself. */
    const billsLink = detail.getByRole('button', { name: 'Open MTD bills for QA1' });
    await billsLink.waitFor();
    await page.waitForFunction(() => {
        const node = document.querySelector('[data-drill="mtd-bills"]');
        return node && /Open 1,234 MTD bills/.test(node.textContent || '');
    }, null, { timeout: 20000 });
    assert.match(await billsLink.textContent(), /Open 1,234 MTD bills/,
        'the label carries the MTD bill count the period block already read');
    /* The count came from the cached period read: the MTD window was requested
       once for this showroom, not twice. */
    const mtdReads = report.requests.filter(r => r.endpoint === '/sales/branch/QA1'
        && r.from === '2026-09-01' && r.to === '2026-09-01');
    assert.equal(mtdReads.length, 1, `the drill link reuses the cached MTD read; saw ${mtdReads.length}`);
    await billsLink.click();
    await page.waitForURL(/\/sales\/branch\/QA1/, { timeout: 20000 });
    const drilled = new URL(page.url());
    assert.equal(drilled.pathname, '/sales/branch/QA1', 'the showroom is in the path');
    assert.equal(drilled.searchParams.get('from'), '2026-09-01', 'and the MTD window in the URL, not the applied range');
    assert.equal(drilled.searchParams.get('to'), '2026-09-01');
    assert.equal(drilled.hash, '#branch-bills', 'the drill lands on the Bills section, not the top of the report');
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    await waitForSale(page, '87.5%');
    check('OB-15: the expanded row opens "Open 1,234 MTD bills" on /sales/branch/QA1 with the MTD window and #branch-bills');

    report.requests.length = 0;
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31&branches=QA3,QA1`);
    await waitForSale(page, '50.0%');
    for (const endpoint of ['/sales/pulse', '/sales/day', '/sales/reporting-roster', '/targets/dashboard']) {
        assert.ok(requestsFor(endpoint).some(r => r.branchCodes === 'QA1,QA3'), `${endpoint} shares the normalized showroom scope`);
    }
    assert.equal(await page.locator('.showroom-target-table tbody tr').count(), 2, 'Stores come server-scoped to the selection');
    assert.match(await page.locator('.sales-reporting-filters__summary').textContent(), /2 showrooms: QA1, QA3/);
    assert.match(await page.locator('.sales-reporting-filters__codes').getAttribute('title'), /QA1 · Synthetic Targeted Showroom, QA3 · Synthetic Untargeted Showroom/);
    await page.getByRole('button', { name: 'Export XLSX', exact: true }).click();
    await waitUntil(() => requestsFor('/sales/showrooms-range/export.xlsx').length > 0, 'export request');
    const exported = requestsFor('/sales/showrooms-range/export.xlsx')[0];
    assert.deepEqual({ from: exported.from, to: exported.to, branchCodes: exported.branchCodes }, { from: '2026-08-01', to: '2026-08-31', branchCodes: 'QA1,QA3' },
        'Export requests exactly the applied dates and showrooms');
    check('server-scoped selection on every request; applied codes listed; export matches applied filters');

    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    await waitForSale(page, '87.5%');
    await page.getByRole('combobox', { name: 'Period', exact: true }).click();
    await page.getByRole('option', { name: 'This financial year' }).click();
    await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
    await page.waitForURL(/from=2026-04-01/);
    /* Round 2 moved the selected-range comparison off the period cards and on
       to the Total sales column's meta line (Dashboard.jsx:1086-1094), so the
       refusal and the absent vs-LM pill are read there. The period cards are
       checked as well, so a stray delta re-appearing on them still fails. */
    const totalMeta = headCol(page, 'total').locator('.dbx-headcol__meta');
    await totalMeta.getByText('Comparison unavailable for multi-month ranges').waitFor();
    assert.doesNotMatch(await totalMeta.innerText(), /vs LM/, 'FY preset shows no vs LM pill');
    assert.doesNotMatch((await page.locator('.dbx-kpis .kpi-delta').allTextContents()).join(' '), /vs LM/,
        'the period cards carry no vs LM pill either');
    await waitForSale(page, '87.5%');
    /* The scope and target-window notes belong to the page, not to one section
       (OQ-18), so a slow or failed section can never hide them. */
    assert.match(await page.locator('.dbx-report-note--warn').textContent(), /Selected period spans multiple months; targets cover Sep 2026 only\./);
    check('FY preset hides vs LM and notes the multi-month target month');

    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    await waitForSale(page, '87.5%');
    hold('roster');
    const rosterCalls = requestsFor('/sales/reporting-roster').length;
    await page.clock.fastForward(61_000);
    await waitUntil(() => requestsFor('/sales/reporting-roster').length > rosterCalls, 'background roster refetch');
    /* Refresh is icon-only in the round-2 filter bar; its accessible name is
       the aria-label 'Refresh figures' (Dashboard.jsx:960). */
    assert.equal(await page.getByRole('button', { name: 'Refresh figures', exact: true }).getAttribute('aria-busy'), null,
        'Refresh is not busy during a background refetch');
    const picker = page.getByRole('combobox', { name: 'Showrooms', exact: true });
    assert.notEqual(await picker.getAttribute('aria-disabled'), 'true', 'Showroom picker stays enabled during the refetch');
    await picker.click();
    const option = page.getByRole('option', { name: /Synthetic High Achiever/ });
    await option.waitFor();
    await option.click();
    await page.locator('.sales-reporting-filters__summary').getByText('Changes not applied').waitFor();
    await picker.press('Escape');
    releaseGate('roster');
    check('showroom dropdown usable during 60s refetch; Refresh not busy');

    hold('targets');
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    await page.locator('.dbx-kpis .kpi__value', { hasText: '₹400' }).waitFor();
    assert.equal(await sectionOf(page, 'dbx-kitty').getAttribute('aria-busy'), 'true', 'Target-fed section shows its own skeleton');
    releaseGate('targets');
    await waitForSale(page, '87.5%');
    check('KPIs render before slow targets');

    state.mode = 'target-error';
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    await page.getByRole('button', { name: 'Retry targets', exact: true }).waitFor();
    /* ONE red panel with ONE retry for ONE failed read
       (D-Main-Dashboard-mobile-39-20): the alert is page-level, above the
       period cards, and the sections that read the same query point at it. */
    const targetsAlert = page.locator('.dbx-state--error[role="alert"]').filter({ hasText: 'Targets could not load' });
    await targetsAlert.waitFor();
    assert.equal(await targetsAlert.count(), 1, 'one alert, not one per section');
    assert.equal(await targetsAlert.evaluate((node) => node.closest('section.sov-card') === null), true,
        'the alert is not a section state');
    assert.equal(await targetsAlert.evaluate((node) => Boolean(node.compareDocumentPosition(document.querySelector('.dbx-kpis'))
        & Node.DOCUMENT_POSITION_FOLLOWING)), true, 'it sits above the period cards');
    for (const id of ['dbx-kitty', 'dbx-showrooms']) {
        assert.match(await page.locator(`#${id}`).textContent(), /Unavailable · targets could not load/, `${id} points at the one retry`);
    }
    await page.locator('.dbx-kpis .kpi__value', { hasText: '₹400' }).waitFor();
    assert.match(await page.locator('#dbx-heads').textContent(), /₹1k/, 'Sales figures stay visible when targets fail');
    assert.doesNotMatch(await page.locator('.dbx').textContent(), /Fixture targets unavailable|not available for your role/);
    state.mode = 'success';
    await page.getByRole('button', { name: 'Retry targets', exact: true }).click();
    await waitForSale(page, '87.5%');
    check('targets 503 keeps KPIs with a danger alert and retry');

    state.mode = 'sales-error';
    await page.goto(`${base}/dashboard`);
    await page.getByRole('button', { name: 'Retry sales' }).waitFor({ timeout: 30000 });
    assert.match(await page.locator('.dbx-kpis .kpi').first().textContent(), /No data/);
    assert.doesNotMatch(await page.locator('.dbx-kpis .kpi').first().textContent(), /₹0/);
    state.mode = 'success';
    await page.getByRole('button', { name: 'Retry sales' }).click();
    await page.waitForFunction(() => document.querySelector('.dbx-kpis .kpi__value')?.textContent === '₹400');
    check('sales failure stays No data with independent retry');

    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    await waitForSale(page, '87.5%');
    state.mode = 'pulse-bg-error';
    await page.clock.fastForward(61_000);
    await page.locator('.dbx-stale').filter({ hasText: /Refresh failed · showing sales figures from \d{2}:\d{2} IST/ }).waitFor({ timeout: 30000 });
    assert.match(await page.locator('#dbx-heads').textContent(), /₹1k/, 'Stale figures stay visible');
    state.mode = 'success';
    check('failed background refresh shows a stale note');

    state.mode = 'zero';
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    await waitForSale(page, '0.0%');
    /* The head column's amount is the pulse total; the ₹0 actual behind the
       percentage is in the target line's own title. */
    assert.match(await targetLine(page, 'total').textContent(), /0\.0% of ₹100/, '₹0 on a ₹100 target is 0.0%, not a dash');
    assert.match(await targetLine(page, 'total').getAttribute('title'), /₹0 ÷ ₹100 base-tier target/);
    state.mode = 'no-targets';
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    /* No saved target anywhere: every target line says so in words. The old
       'No showroom has both a target and reported actuals for Aug 2026.' empty
       state no longer exists on this page, so the same fact is read where the
       page does state it. */
    await targetLine(page, 'total').filter({ hasText: 'Target not set' }).waitFor();
    assert.match(await page.locator('#dbx-showrooms').textContent(), /Target not set/);
    state.mode = 'no-freshness';
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    await page.locator('.sales-reporting-filters__chips').getByText('Sync time unavailable').waitFor();
    state.mode = 'success';
    check('zero vs missing achievement, no-target note, sync time unavailable');

    /* Founder flows (W8-06 / U156): each reason a figure is missing has its
       own copy (flowUnavailable), never ₹0 or No data; one failed figure
       leaves the 13-month trend and the other figure in place. */
    const insightsCard = slug => page.locator(`#dbx-insights .kpi[data-insight="${slug}"]`);
    const loadFlows = async mode => {
        state.flows = mode;
        await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
        await waitForSale(page, '87.5%');
        await page.locator('#dbx-insights svg[aria-label="Last 13 months sales trend"]').waitFor();
        return { oldGold: await insightsCard('old-gold').textContent(), conversion: await insightsCard('conversion').textContent() };
    };
    await page.setViewportSize({ width: 1440, height: 900 });
    /* Round 2 states the reason ONCE, in the KpiCard's own value, with the
       definition line beneath it; the retired three-row card repeated it in
       every row. What must not change: the card names the reason and shows no
       figure at all — not a rupee, not a percentage, not a count. */
    const FLOW_SLUG = { oldGold: 'old-gold', conversion: 'conversion' };
    const flowValue = async name => (await insightsCard(FLOW_SLUG[name]).locator('.kpi__value').innerText()).trim();
    const roleFlows = await loadFlows('role');
    for (const [name, cardText] of Object.entries(roleFlows)) {
        assert.equal(await flowValue(name), 'Not available for your role', `${name}: the value says the role cannot see it: ${cardText}`);
        assert.doesNotMatch(cardText, /₹|%|No data|Source not configured|Could not load/, `${name}: no figure and no other reason`);
        assert.doesNotMatch(cardText, /\d/, `${name}: and no count is invented either: ${cardText}`);
    }
    const storageFlows = await loadFlows('storage');
    assert.equal(await flowValue('oldGold'), 'Source not configured', `Old gold: source not configured: ${storageFlows.oldGold}`);
    assert.doesNotMatch(storageFlows.oldGold, /₹0|No data|Could not load/);
    assert.doesNotMatch(storageFlows.oldGold, /\d/, 'an unconfigured source invents no count');
    assert.match(storageFlows.conversion, /Customer ID conversion66\.7%.*Customer IDs registered 3.*Converted 2/s, 'The other figure still shows');
    const errorFlows = await loadFlows('error');
    assert.equal(await flowValue('conversion'), 'Could not load · retry shortly', `Conversion: failed read: ${errorFlows.conversion}`);
    assert.doesNotMatch(errorFlows.conversion, /0\.0%|No data|Source not configured/, 'A failed read is never 0% or No data');
    assert.doesNotMatch(errorFlows.conversion, /\d/, 'a failed read invents no count either');
    assert.match(errorFlows.oldGold, /Old gold received.*₹5k.*GEP payment documents 1/s, 'Old gold still shows');
    assert.equal(await page.locator('#dbx-insights').getByText('The 13-month trend could not load.').count(), 0, 'The trend still loads');
    state.flows = 'ok';
    check('founder flows: "Not available for your role", "Source not configured" and "Could not load · retry shortly" each shown for the right payload; the trend and the other figure still render');

    await page.getByRole('button', { name: 'Open Sales Dashboard', exact: true }).click();
    await page.waitForURL(/\/sales\/dashboard/);
    assert.equal(new URL(page.url()).searchParams.get('from'), '2026-08-01', 'Drill navigation preserves the applied range');
    await admin.context.close();

    for (const role of ['branch_manager', 'user']) {
        const scoped = await openRole(role);
        const rolePage = scoped.page;
        for (const width of [390, 1440]) {
            await rolePage.setViewportSize({ width, height: 900 });
            await rolePage.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
            await waitForSale(rolePage, '50.0%');
            assert.equal(await rolePage.locator('#dbx-insights').count(), 0, `${role} does not see business insights`);
            const rows = width < COMPACT_BREAKPOINT ? rolePage.locator('.showroom-target-table .app-data-table__mobile-record') : rolePage.locator('.showroom-target-table tbody tr');
            assert.equal(await rows.count(), 1, `${role} sees only its authorized showroom`);
            /* The Main Dashboard carries no 'Set Targets' button any more; the
               only target-editing affordance on it is 'Edit head targets' in an
               expanded showroom row, and it is admin-only (canEditTargets). */
            if (width >= COMPACT_BREAKPOINT) {
                await rolePage.getByRole('button', { name: 'Show QA1 head targets and drill-down' }).click();
                await rolePage.getByRole('region', { name: 'QA1 head targets and drill-down details' }).waitFor();
                assert.equal(await rolePage.getByRole('button', { name: 'Edit head targets for QA1' }).count(), 0, `${role} cannot set targets`);
                await rolePage.getByRole('button', { name: 'Hide QA1 head targets and drill-down' }).click();
            }
            const kpiText = await rolePage.locator('.dbx-kpis').textContent();
            const showroomsText = await rolePage.locator('#dbx-showrooms').textContent();
            if (role === 'user') {
                assert.match(showroomsText, /Showroom total \(all RSOs\)/, 'RSO sees the showroom total label');
                assert.match(kpiText, /Today · My sales/);
                /* The month is in the SectionCard's own heading, which sits
                   beside #dbx-my-targets rather than inside it, so the whole
                   section is read (sectionOf). */
                assert.match(await sectionOf(rolePage, 'dbx-my-targets').textContent(), /My targets · Aug 2026/);
                assert.match(await rolePage.locator('#dbx-my-targets').textContent(), /Sale₹40 \/ ₹8050\.0%/,
                    'the RSO reads their own actual against their own target');
            } else {
                assert.doesNotMatch(showroomsText, /Showroom total \(all RSOs\) ·/);
                assert.doesNotMatch(kpiText, /My sales/);
                assert.equal(await rolePage.locator('#dbx-my-targets').count(), 0, 'no RSO block for a branch manager');
            }
            assert.ok(await noOverflow(rolePage), `${role} overflow ${width}`);
        }
        report.roles.push(role);
        await scoped.context.close();
    }
    assert.ok(report.requests.filter(r => r.role !== 'super_admin' && r.endpoint === '/targets/dashboard').length > 0);
    assert.equal(report.requests.filter(r => r.role !== 'super_admin' && r.endpoint === '/sales/branches-trend').length, 0, 'Non-admin roles never load the trend');
    /* OB-21: the founder figures moved to their own call and kept the same
       admin-and-above scope, so a non-admin role never asks for them either. */
    assert.equal(report.requests.filter(r => r.role !== 'super_admin' && r.endpoint === '/sales/founder-insights').length, 0, 'Non-admin roles never load the founder figures');
    check('branch_manager and user role fixtures');
    assert.deepEqual(report.writes, [], 'No writes except POST /api/events/ticket');
    assert.deepEqual(report.errors, []);
} catch (error) {
    report.failure = error.message;
    report.body = await page?.locator('body').innerText().catch(() => null);
    await page?.screenshot({ path: path.join(out, 'dashboard-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    for (const gate of Object.keys(state.gates)) releaseGate(gate);
    await fs.writeFile(path.join(out, 'dashboard-browser.json'), JSON.stringify({ ...report, requests: report.requests.length }, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ viewports: report.viewports, roles: report.roles, checks: report.checks, errors: report.errors }));
