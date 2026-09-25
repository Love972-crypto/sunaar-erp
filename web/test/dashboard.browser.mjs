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
import { sweepPhoneLayout } from './helpers/mobile-probe.mjs';
import { assertOneLineLabels, wrappedLabels } from './helpers/label-lines.mjs';
/* Main dashboard fixture. Synthetic data only; writes: answerLiveEvents
   answers the realtime ticket (POST /api/events/ticket) and any other write
   fails the run. Founder flows (W8-06 / U156) cover each unavailable reason
   from flowUnavailable in Dashboard.jsx: not available for the role, source
   not configured, and one failed figure beside the trend and the other one.
   Rewritten for the owner-approved Anvatrix Home (batch 18); features the
   old Home showed and the new one does not are collected by gap() below and
   fail the run at the end, listed by name, for the owner to restore or retire. */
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

const CATEGORY_SLUGS = { gold_plain: 'gold-plain', diamond: 'diamond-jewellery', pjws: 'pjws', others: 'others' };
const showroomRow = row => ({
    _branch_id: row.branch_id, branch_code: row.branch_code, branch_name: row.branch_name,
    coverage: row.coverage, coverage_state: row.coverage_state,
    value: row.coverage ? row.heads.sale.actual : null, bills: row.coverage ? 2 : null, pieces: row.coverage ? 4 : null,
    avg_ticket: row.coverage ? row.heads.sale.actual / 2 : null,
    by_category: Object.entries(CATEGORY_SLUGS).map(([key, slug]) => ({ slug, value: row.category_actuals?.[key] ?? null, pieces: 1 })),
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
const openRole = async (role, options = {}) => {
    const user = USERS[role];
    const context = await browser.newContext({ timezoneId: 'America/Los_Angeles', acceptDownloads: true, ...options });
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
            if (state.mode === 'pulse-error') return route.fulfill({ status: 503, json: { message: 'Fixture pulse unavailable' } });
            data = pulseFor(from, to, resolveSelection(role, branchCodes).selection);
        }
        if (endpoint === '/sales/day') {
            report.requests.push({ ...entry, date: url.searchParams.get('date') });
            if (state.gates.day) await state.gates.day.promise;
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
        /* Showroom performance on Home reads the APPLIED range from
           /sales/showrooms-range (one row per selling showroom, its own
           category split); targets stay whole-month from /targets/dashboard. */
        if (endpoint === '/sales/showrooms-range') {
            report.requests.push({ ...entry, from: url.searchParams.get('from'), to: url.searchParams.get('to') });
            const chosen = resolveSelection(role, branchCodes).chosen;
            const rows = STORES.filter(row => chosen.includes(row.branch_code)).map(showroomRow);
            /* Its own coverage, for exactly the rows it sums (salesInsights
               showroomsByRange), as the server sends it. */
            const count = test => rows.filter(test).length;
            const registered = count(row => row.coverage_state === 'registered');
            const notOpen = count(row => row.coverage_state === 'not_open');
            const observed = count(row => row.coverage === true);
            const eligible = rows.length - registered - notOpen;
            data = { rows, total: rows.length, page: 1, pages: 1, coverage: { basis: 'observed_records', showrooms: rows.length,
                observedShowrooms: observed, eligibleShowrooms: eligible, missingShowrooms: eligible - observed,
                registeredShowrooms: registered, notOpenShowrooms: notOpen } };
        }
        if (endpoint === '/sales/kitty-window') {
            const from = url.searchParams.get('from'), to = url.searchParams.get('to');
            report.requests.push({ ...entry, from, to });
            if (state.mode === 'kitty-error') return route.fulfill({ status: 503, json: { message: 'Fixture Kitty unavailable' } });
            const chosen = resolveSelection(role, branchCodes).chosen;
            data = kittyWindowFor(from, to, STORES.filter(row => chosen.includes(row.branch_code)), '2026-09-01');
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

/* Batch 18 (owner-approved Anvatrix Home, web/src/pages/Dashboard.jsx): every
   figure is an Anvatrix Stat (.ax-stat: eyebrow, value, foot). Sales by head
   (#dbx-heads) is one [data-head-col="total"] Stat plus one per SALES_HEADS
   entry, each foot carrying its target line; the period cards are
   #dbx-periods; the comparisons are #dbx-compare; Showroom performance is a
   RecordList of .ax-list-card disclosures; page-level notes are Banners. */
const headCol = (target, slug) => target.locator(`#dbx-heads [data-head-col="${slug}"]`);
const targetLine = (target, slug) => headCol(target, slug).locator('.ax-stat-foot');
const headValue = async (target, slug) => (await headCol(target, slug).locator('.ax-stat-value').innerText()).trim();
const statIn = (target, scope, label) => target.locator(`${scope} .ax-stat`)
    .filter({ has: target.locator('.ax-stat-eyebrow', { hasText: label }) });
const statValue = async (locator) => (await locator.locator('.ax-stat-value').innerText()).trim();
const statFoot = async (locator) => (await locator.locator('.ax-stat-foot').innerText()).replace(/\s+/g, ' ').trim();
const showroomCard = (target, code) => target.locator('#dbx-showrooms .ax-list-card')
    .filter({ has: target.locator('.ax-list-title', { hasText: new RegExp(`^${code}$`) }) });
const waitForSale = (target, text) => targetLine(target, 'total').filter({ hasText: text }).waitFor();
const noOverflow = target => target.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const requestsFor = endpoint => report.requests.filter(r => r.endpoint === endpoint);
const check = name => report.checks.push(name);

/* Features the pre-batch-18 Home showed that the approved Anvatrix Home does
   not. Each entry runs the ORIGINAL business assertion against the page; a
   miss is recorded (once) and fails the run at the very end, after every other
   check has run, so the gap stays visible until the owner either restores the
   feature or retires it. Nothing here is weakened to pass. */
const gaps = new Map();
const gap = async (name, fn) => {
    try { await fn(); } catch (error) { if (!gaps.has(name)) gaps.set(name, String(error.message).split('\n')[0]); }
};

try {
    const admin = await openRole('super_admin');
    page = admin.page;

    for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
        await waitForSale(page, '87.5%');
        /* Five columns: Total sales plus the four heads (SALES_HEADS). Kitty
           has its own section (#dbx-kitty). */
        assert.equal(await page.locator('#dbx-heads [data-head-col]').count(), 5, 'Total sales and the four heads');
        assert.equal(await page.locator('#dbx-heads [data-head-col]:not([data-head-col="total"])').count(), 4,
            'Gold plain, Diamond, Antique / PJWS and Others');
        const totalLine = (await targetLine(page, 'total').innerText()).replace(/\s+/g, ' ');
        assert.match(totalLine, /87\.5% of ₹400 target/, 'Σ actual ÷ Σ base target, not the 75% average');
        /* The targeted showroom with no actual records (QA5, ₹200 target) is
           left out of the ₹400 and said so, never silently dropped. */
        assert.match(totalLine, /2 of 3 targeted showrooms · 1 without actual records/,
            `the excluded targeted showroom is stated (${totalLine})`);
        assert.match(await headCol(page, 'diamond-jewellery').innerText(), /Diamond.*100\.0% of ₹/is);
        assert.match(await headCol(page, 'pjws').innerText(), /Antique \/ PJWS.*80\.0% of ₹/is);
        assert.equal(await headValue(page, 'total'), '₹1K');
        assert.equal(await headValue(page, 'gold-plain'), '₹500');

        /* The selected-period comparison is its own section now (#dbx-compare;
           its wording is pinned in dashboard-comparisons.browser.mjs): the
           same-showroom figure, never the raw growth numbers. */
        const mom = page.locator('#dbx-compare [data-comparison="mom"]');
        assert.equal(await statValue(mom), '+15.0%');
        assert.match(await statFoot(mom), /1–31 Aug 2026 vs 1–31 Jul 2026 · ₹690 vs ₹600 · 1 showroom trading in both/);
        for (const id of ['dbx-heads', 'dbx-compare', 'dbx-periods']) {
            assert.doesNotMatch(await page.locator(`#${id}`).innerText(), /999|888/, `${id}: headline deltas use the same-showroom comparison`);
        }
        /* The applied reporting window is one tap away behind 'About these figures'. */
        await page.getByRole('button', { name: 'About these figures', exact: true }).click();
        assert.match(await page.locator('#dbx-about').innerText(), /Applied range · 01-Aug-2026 – 31-Aug-2026 · IST/);
        await page.getByRole('button', { name: 'Hide about these figures', exact: true }).click();
        const periods = (await page.locator('#dbx-periods').innerText()).replace(/\s+/g, ' ');
        assert.match(periods, /MTD · Month to date.*₹500.*01-Sep-2026/is);
        assert.match(periods, /Today.*₹400.*bills received till 05:40 IST/is, 'Today shows the selected showrooms’ own sync time');
        assert.match(periods, /2 of 4 open showrooms sent bills so far/, 'Today says how many showrooms have reported');
        if (width === 1440) {
            /* HOME-09 / HOME-10 / HOME-11 / HOME-12 (restored): each period
               card says how complete it is — the date, bills, average bill,
               the showrooms that sent sales, days elapsed and the FTD against
               the same date last month and last year, with both amounts. */
            assert.equal(await statFoot(statIn(page, '#dbx-periods', 'Today')),
                'Partial day · 01-Sep-2026 · bills received till 05:40 IST · 1 bill · 2 of 4 open showrooms sent bills so far');
            assert.equal(await statFoot(statIn(page, '#dbx-periods', 'FTD')),
                '31-Aug-2026 · IST · 4 bills · avg ₹250 · 3 of 4 open showrooms sent sales · +15.0% vs 31-Jul · 1 showroom · ₹690 vs ₹600 · −10.0% vs 31-Aug-2025 · 1 showroom · ₹900 vs ₹1K');
            assert.match(await statFoot(statIn(page, '#dbx-periods', 'MTD')),
                /Includes today till 05:40 IST · 87\.5% of ₹400 target · .* · 1 of 30 days elapsed · 3 showrooms with sales · 4 bills$/);
            /* HOME-15 / HOME-16: the selected period's average bill; each head's
               source lines (this payload reports no weight) and its share. */
            assert.match(await statFoot(headCol(page, 'total')), /01-Aug-2026 – 31-Aug-2026 · IST · 4 bills · avg ₹250 · 87\.5% of ₹400 target/);
            assert.match(await statFoot(headCol(page, 'gold-plain')), / · 6 source lines · 50\.0% of Total sales$/);
            assert.match(await statFoot(headCol(page, 'diamond-jewellery')), / · 3 source lines · 30\.0% of Total sales$/);
        }

        /* The target window is stated on the showroom list itself. */
        assert.match(await page.locator('#dbx-showrooms .ax-section-title').innerText(), /Showroom performance · Selected period/);
        assert.match(await page.locator('#dbx-showrooms .ax-section-sub').innerText(),
            /01-Aug-2026 – 31-Aug-2026 · IST · 5 selling showrooms · warehouses omitted · targets Aug 2026/);
        /* The RSO's own heads stay visible when missing (No data) and when zero (₹0). */
        const myHeads = page.locator('#dbx-my-targets .ax-stat');
        assert.equal(await myHeads.count(), 3, 'Missing and zero RSO target heads remain visible');
        assert.equal(await statValue(myHeads.nth(0)), 'No data');
        assert.match(await statFoot(myHeads.nth(0)), /Not available of ₹100/);
        assert.equal(await statValue(myHeads.nth(1)), '₹0');
        assert.match(await statFoot(myHeads.nth(1)), /Not available of ₹0/);
        assert.equal(await statValue(myHeads.nth(2)), '₹50');
        assert.match(await statFoot(myHeads.nth(2)), /Target not set/);

        /* HOME-01 (restored 25-Sep-2026): when the selected showrooms' sales
           were loaded — the latest and the oldest load, in words, so a phone
           reader has it too. */
        const asOf = page.locator('[data-sales-asof]');
        assert.equal((await asOf.innerText()).trim(),
            'Sales data as of 31-Aug-2026 13:40 IST · oldest selected showroom load 31-Aug-2026 12:30 IST');
        assert.equal(await asOf.getAttribute('title'),
            'Latest showroom load 31-Aug-2026 13:40 IST · oldest selected showroom load 31-Aug-2026 12:30 IST');
        assert.equal(await page.locator('[data-sync-gap]').count(), 0, 'the coverage note already states the gap');
        /* …and when this page read them. */
        assert.match(await page.locator('[data-updated-at]').textContent(), /^ · Updated \d{2}:\d{2} IST$/);
        /* ONE coverage sentence, in words, for the applied range (OWNER_DECISIONS
           batch 10): 3 of 4 open showrooms, gap 1, no borrowed target-month codes. */
        const coverageNote = page.locator('.ax-banner').filter({ has: page.locator('.ax-banner-title', { hasText: /^Coverage$/ }) });
        assert.equal(await coverageNote.count(), 1, 'one coverage note');
        const coverageText = await coverageNote.innerText();
        assert.match(coverageText,
            /3 of 4 open showrooms sent sales in 01-Aug-2026 . 31-Aug-2026 . IST\. 1 showroom has no records and is not counted as zero\./,
            `the note names the applied range (${coverageText})`);
        assert.doesNotMatch(coverageText, /Aug 2026\./, 'and never the target month alone');
        assert.doesNotMatch(coverageText, /QA5/, 'target-month showroom codes are not borrowed by an applied-range note');

        /* Kitty: the gross new value for the target month, beside and never
           inside Total sales; FTD beside it never pro-rates a month into a day. */
        const kittyGross = page.locator('#dbx-kitty [data-kitty="gross-month"]');
        assert.equal(await statValue(kittyGross), '₹120');
        assert.match(await statFoot(kittyGross), /80\.0% of ₹150 target · Aug 2026/);
        const kittyFtd = page.locator('#dbx-kitty [data-kitty="gross-ftd"]');
        assert.equal(await statValue(kittyFtd), 'FTD not available', '31-Aug was not recorded by day, so no FTD figure is invented');
        assert.match(await statFoot(kittyFtd), /31-Aug-2026 · not recorded by day · 1–31 Aug 2026: ₹120 \(2 of 4 showrooms\)/);
        const kittyText = await page.locator('#dbx-kitty').innerText();
        assert.match(kittyText, /Not added to Total Sales/);
        assert.equal(await statValue(page.locator('#dbx-kitty [data-kitty="linked"]')), 'Source not configured');
        /* U216: the unconfirmed Kitty amounts read as recorded in JewelDB. */
        const kittyCollection = page.locator('#dbx-kitty [data-kitty="collection-month"]');
        assert.equal(await statValue(kittyCollection), '₹55');
        assert.match(await statFoot(kittyCollection), /as recorded in JewelDB · meaning not yet confirmed/);
        /* HOME-19 / HOME-20 / HOME-22 (restored): the Kitty sync time, the
           JewelDB source fields behind their own disclosure, and a new account
           queuing a thank-you call. */
        assert.match(kittyText, /Kitty synced 31-Aug-2026 06:12 IST/);
        assert.match(await statFoot(page.locator('#dbx-kitty [data-kitty="accounts-month"]')), /each queues a thank-you call for the enrolling RSO/);
        const sourceHead = page.locator('#dbx-kitty .ax-list-head', { hasText: 'Kitty source fields' });
        assert.equal(await sourceHead.getAttribute('aria-expanded'), 'false', 'the source fields start closed');
        await sourceHead.click();
        const sourceFacts = (await page.locator('#dbx-kitty [data-kitty-source] .ax-list-facts').innerText()).replace(/\s+/g, ' ');
        assert.match(sourceFacts, /Pre-matured ₹40 · pre_value_total Pre-matured accounts 4 · pre_acc_total Net ₹80 · net_value_total Net accounts 8 · net_acc_total With Kitty records 2 of 5 showrooms/, sourceFacts);
        assert.match(await page.locator('#dbx-kitty [data-kitty-source]').innerText(), /Amounts as recorded in JewelDB · meaning not yet confirmed/);

        const insights = page.locator('#dbx-insights');
        await insights.locator('.ax-list-card').first().waitFor();
        const insightsText = await insights.innerText();
        const shortfall = statIn(page, '#dbx-insights', 'Target shortfall and run-rate');
        assert.equal(await statValue(shortfall), '₹50 short');
        /* HOME-29 (restored): every head's shortfall, a met head says so, and
           the closed month is stated once. */
        assert.equal(await statFoot(shortfall),
            'Sale · Aug 2026 is closed · Diamond: Target met · Antique / PJWS: ₹20 short · Kitty · gross new: ₹30 short · Aug 2026');
        const returns = statIn(page, '#dbx-insights', 'Return ratio');
        assert.equal(await statValue(returns), '16.7%');
        /* HOME-31: the amounts behind the ratio, in full rupees. */
        assert.equal(await statFoot(returns), 'Return value −₹200 of ₹1,200 gross · 1 return line · 01-Aug-2026 – 31-Aug-2026 · IST');
        assert.equal(await returns.locator('.ax-stat-value').getAttribute('title'), '|₹200| ÷ ₹1,200');
        /* HOME-34: one footnote with every definition (and OQ-03's walk-in line). */
        const footnote = await page.locator('#dbx-insights [data-insights-footnote]').innerText();
        assert.match(footnote, /Return ratio = return value ÷ gross sale value · 01-Aug-2026 – 31-Aug-2026/);
        assert.match(footnote, /Target shortfall = base-tier target − actual .* · Aug 2026 is closed/);
        assert.match(footnote, /Walk-in conversion from reception visits will appear alongside once visits are imported/);
        const oldGold = statIn(page, '#dbx-insights', 'Old gold received');
        assert.equal(await statValue(oldGold), '₹5K');
        /* HOME-32: the documents and showrooms behind the figure. */
        assert.equal(await statFoot(oldGold),
            'Payments GEP · never a sales head · 01-Aug-2026 – 31-Aug-2026 · GEP payment documents 1 · Showrooms with payment records 1 of 5');
        assert.equal(await statValue(statIn(page, '#dbx-insights', 'Customer ID conversion')), '66.7%');
        /* HOME-33: registered and converted counts; never walk-ins (OQ-03). */
        assert.equal(await statFoot(statIn(page, '#dbx-insights', 'Customer ID conversion')), 'Customer IDs registered 3 · Converted 2 · never walk-ins');
        assert.doesNotMatch(insightsText, /Source not configured/);
        assert.doesNotMatch(insightsText, /Walk-in conversion ·/, 'OQ-03: customer-ID figures are never titled as walk-ins');
        /* The 13-month trend is a month list now. A month without records is a
           gap, never ₹0. */
        const months = insights.locator('.ax-list-card');
        assert.ok(await months.count() >= 12, '13-month trend listed');
        assert.equal(await months.filter({ has: page.locator('.ax-list-figure', { hasText: /^₹0$/ }) }).count(), 0, 'no month is shown as ₹0');
        /* HOME-35 (restored): all 13 months stay; the month without records
           (Feb 2026) is a gap, listed as No data, never dropped and never ₹0. */
        assert.equal(await months.count(), 13, 'all 13 months are listed');
        const february = months.filter({ has: page.locator('.ax-list-title', { hasText: 'Feb 2026' }) });
        assert.equal(await february.count(), 1, 'the month without records is not dropped');
        assert.equal((await february.locator('.ax-list-figure').innerText()).trim(), 'No data');

        assert.ok(await page.getByText('Synthetic Registered Showroom With No Target').count() > 0, 'Registered showroom stays listed');
        /* One-line labels (owner decision 25-Sep-2026, "UI bahut hi achha
           ho"): on a phone no tile, field or card-fact label wraps. A label
           too long for a half-width tile ("Gross new · Aug 2026", "Customer
           ID conversion", "MTD · Month to date") takes its short phone form
           (PhoneLabel.jsx) and keeps the full words for a screen reader.
           Wider screens are recorded, not asserted. */
        report.wrappedLabels = report.wrappedLabels || {};
        report.wrappedLabels[width] = await wrappedLabels(page);
        if (width < COMPACT_BREAKPOINT) assert.deepEqual(report.wrappedLabels[width], [], `${width}: every tile, field and fact label is one line`);
        assert.ok(await noOverflow(page), `Dashboard overflow ${width}`);
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(out, `dashboard-${width}.png`), fullPage: true });
        report.viewports.push(width);
    }
    check('head strip Σ/Σ with the excluded targeted showroom stated, at 8 widths without overflow');
    assert.ok(requestsFor('/sales/day').every(r => r.date === '2026-09-01'), 'Today uses India date rather than device date');
    /* Targets are whole-month figures for the month the applied range ends in;
       the MTD card reads THIS month's targets as a second whole-month request. */
    const targetMonths = [...new Set(requestsFor('/targets/dashboard').map(r => r.month))].sort();
    assert.deepEqual(targetMonths, ['2026-08', '2026-09'],
        `whole-month targets: the selected period end, plus this month for the MTD card; saw ${targetMonths.join(', ')}`);
    assert.equal(requestsFor('/sales/insights').length, 0, '/sales/insights is never requested on /dashboard');
    assert.ok(requestsFor('/sales/reporting-roster').length > 0, 'The picker reads the reporting roster');
    check('India date, target month, no /sales/insights, roster for picker');

    /* Phone layout (owner, 24-Sep-2026: "Mobile me UI ache se align nahi
       hai"): Home at 360 / 390 / 430 on a touch screen, with the showroom
       cards closed and with one opened (web/test/helpers/mobile-probe.mjs):
       no sideways scroll, nothing past the edge, one top edge and height per
       control line, equal tiles, nothing pinned over the last control, 44px
       targets. */
    {
        const phone = await openRole('super_admin', { hasTouch: true });
        const openHome = async () => {
            await phone.page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
            await waitForSale(phone.page, '87.5%');
            await phone.page.locator('#dbx-insights .ax-list-card').first().waitFor();
            await assertOneLineLabels(phone.page, 'Home');
        };
        report.phoneLayout = [];
        await sweepPhoneLayout(phone.page, '/dashboard', { results: report.phoneLayout, open: openHome });
        await sweepPhoneLayout(phone.page, '/dashboard QA1 open', {
            results: report.phoneLayout,
            open: async () => {
                await openHome();
                await showroomCard(phone.page, 'QA1').locator('button.ax-list-head').click();
                await showroomCard(phone.page, 'QA1').getByRole('button', { name: /Open .*bills/ }).waitFor();
                await assertOneLineLabels(phone.page, 'Home, QA1 open');
            },
        });
        await phone.context.close();
        check('phone layout probe: Home at 360 / 390 / 430 on a touch screen, showroom card closed and open');
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    await waitForSale(page, '87.5%');
    /* Each showroom row is a RecordList disclosure: keyboard opens it and it
       says so (aria-expanded). */
    const qa1 = showroomCard(page, 'QA1');
    const expand = qa1.locator('button.ax-list-head');
    await expand.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => [...document.querySelectorAll('#dbx-showrooms .ax-list-card')]
        .some(card => card.querySelector('.ax-list-title')?.textContent === 'QA1'
            && card.querySelector('button.ax-list-head')?.getAttribute('aria-expanded') === 'true'));
    /* HOME-24: the open row reads its own Today, FTD and MTD (MTD on this
       fixture's clock is 01-Sep only, so its bill count is the 1,234 the
       one-day branch read returns). */
    await qa1.locator('.ax-list-facts', { hasText: /MTD\s*₹400 · 1,234 bills/ }).waitFor();
    const qa1Facts = (await qa1.locator('.ax-list-facts').innerText()).replace(/\s+/g, ' ');
    /* QA1's OWN category split for the applied range (₹20 + ₹5 + ₹20 + ₹5 of
       ₹50); ₹500 is the page-wide Gold plain column asserted on #dbx-heads. */
    assert.match(qa1Facts, /Period 01-Aug-2026 – 31-Aug-2026 · IST Bills 2 Avg ticket ₹25/, qa1Facts);
    assert.match(qa1Facts, /Gold plain ₹20 · 40\.0% Diamond ₹5 · 10\.0% Antique \/ PJWS ₹20 · 40\.0% Others ₹5 · 10\.0%/, qa1Facts);
    assert.match(qa1Facts, /Sale target 50\.0% of ₹100 · Aug 2026 Kitty gross new ₹30 · 1–31 Aug 2026/, qa1Facts);
    /* HOME-23 (restored): each head target of the month, actual of target,
       the ratio and the achievement, with the tiers in the note below. */
    assert.match(qa1Facts, /Diamond target ₹5 of ₹5 · 10% of sale · 100\.0% Antique \/ PJWS target ₹20 of ₹40 · 50\.0% Kitty target ₹30 of ₹60 · 50\.0%/, qa1Facts);
    assert.match(qa1Facts, /Today ₹400 · 1,234 bills · partial day FTD · 31-Aug ₹400 · 7 bills MTD ₹400 · 1,234 bills Average bill · MTD ₹400/, qa1Facts);
    assert.match(await qa1.locator('[data-head-targets-note]').innerText(),
        /^Head targets · set separately from the ₹100 showroom target · Aug 2026 \(whole month\) · Diamond Tier 1: 10% of sale \(₹5\) \(base, current, met\)/);
    /* …and every tier can be read at 1440: the note wraps, never cut to "…"
       (innerText reads clipped text too, so the box is measured). */
    assert.deepEqual(await qa1.locator('[data-head-targets-note]').evaluate(node => ({
        whiteSpace: getComputedStyle(node).whiteSpace, clipped: node.scrollWidth > node.clientWidth + 1,
    })), { whiteSpace: 'normal', clipped: false }, 'the tier list wraps in full');
    /* HOME-26 (restored): the whole selection over every page, beside the
       month target and Kitty; plain sums of what the rows show. */
    const totals = page.locator('#dbx-showrooms [data-showroom-total] > .ax-stat');
    assert.deepEqual((await totals.locator('.ax-stat-eyebrow').allInnerTexts()).map((label) => label.trim().toUpperCase()),
        ['SELECTION TOTAL', 'SALE TARGET', 'KITTY GROSS NEW']);
    assert.equal(await statValue(totals.nth(0)), '₹1.4K');
    assert.equal(await totals.nth(0).locator('.ax-stat-value').getAttribute('title'), '₹1,350', 'the exact rupees behind ₹1.4K');
    assert.equal(await statFoot(totals.nth(0)), 'Whole selection · every page · 6 bills · avg ₹225 · Partial: 3 of 4 open showrooms sent sales');
    assert.equal(await statValue(totals.nth(1)), '87.5%');
    assert.equal(await statFoot(totals.nth(1)), '₹350 of ₹400 base-tier target · Aug 2026 · 2 of 3 targeted showrooms · 1 without actual records');
    assert.equal(await statValue(totals.nth(2)), '₹120');
    assert.equal(await statFoot(totals.nth(2)), '1–31 Aug 2026 · not in Total sales · 2 of 4 showrooms with records');
    /* HOME-17: the showroom list's footnote names the target left out. */
    assert.match(await page.locator('#dbx-showrooms [data-showroom-footnote]').innerText(),
        /Overall achievement = total actual ÷ total base-tier target .* never an average of percentages · QA5's ₹200 target stays out until its records arrive/);
    const qa2 = showroomCard(page, 'QA2');
    assert.match(await qa2.locator('.ax-list-meta').first().innerText(), /Registered/);
    assert.equal((await qa2.locator('.ax-list-figure').innerText()).trim(), 'No data', 'a registered showroom is No data, never ₹0');
    assert.doesNotMatch(await qa2.locator('.ax-list-facts').textContent(), /₹0/, 'no ₹0 anywhere in the registered row');
    // Retired: pre-batch-18 design (a registered row offered no expand toggle; every RecordList card is a disclosure).
    check('keyboard expansion with the head actuals; registered row reads No data, never ₹0');

    /* ── The expanded row opens that showroom's bills ──────────────────── */
    /* Superseded OB-15 premise: the showroom rows follow the APPLIED range
       now (see dashboard-comparisons.browser.mjs), so Open bills carries it.
       HOME-25 (restored): the drill names its bill count, lands on the Bills
       section, and the row also opens the month's achievement and, for an
       admin, the head-target editor. */
    assert.deepEqual((await qa1.locator('.ax-list-actions button').allInnerTexts()).map((label) => label.trim()),
        ['Open 2 bills', 'Open achievement', 'Edit head targets']);
    await qa1.getByRole('button', { name: 'Open 2 bills', exact: true }).click();
    await page.waitForURL(/\/sales\/branch\/QA1/, { timeout: 20000 });
    const drilled = new URL(page.url());
    assert.equal(drilled.pathname, '/sales/branch/QA1', 'the showroom is in the path');
    assert.equal(drilled.searchParams.get('from'), '2026-08-01', 'and the applied window in the URL');
    assert.equal(drilled.searchParams.get('to'), '2026-08-31');
    assert.equal(drilled.searchParams.get('branches'), 'QA1');
    assert.equal(drilled.hash, '#branch-bills', 'OB-15: the drill lands on the Bills section, not the top of the report');
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    await waitForSale(page, '87.5%');
    await showroomCard(page, 'QA1').locator('button.ax-list-head').click();
    await showroomCard(page, 'QA1').getByRole('button', { name: 'Open achievement', exact: true }).click();
    await page.waitForURL(/\/sales\/achievement\?month=2026-08/);
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    await waitForSale(page, '87.5%');
    check('the expanded row opens /sales/branch/QA1 with the applied window');

    report.requests.length = 0;
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31&branches=QA3,QA1`);
    await waitForSale(page, '50.0%');
    for (const endpoint of ['/sales/pulse', '/sales/day', '/sales/reporting-roster', '/targets/dashboard', '/sales/showrooms-range']) {
        assert.ok(requestsFor(endpoint).some(r => r.branchCodes === 'QA1,QA3'), `${endpoint} shares the normalized showroom scope`);
    }
    assert.equal(await page.locator('#dbx-showrooms .ax-list-card').count(), 2, 'Stores come server-scoped to the selection');
    assert.equal((await page.locator('.ax-appbar-count').innerText()).trim(), '2 of 5 showrooms');
    /* The applied codes are the checked options of the Showrooms picker. */
    const showroomsPicker = page.getByRole('button', { name: 'Showrooms', exact: true });
    assert.equal((await showroomsPicker.innerText()).trim(), '2 selected');
    await showroomsPicker.click();
    const checked = await page.getByRole('option', { selected: true }).allInnerTexts();
    assert.deepEqual(checked.map(text => text.trim()).sort(),
        ['QA1 · Synthetic Targeted Showroom', 'QA3 · Synthetic Untargeted Showroom With Recorded Sales']);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Export XLSX', exact: true }).click();
    await waitUntil(() => requestsFor('/sales/showrooms-range/export.xlsx').length > 0, 'export request');
    const exported = requestsFor('/sales/showrooms-range/export.xlsx')[0];
    assert.deepEqual({ from: exported.from, to: exported.to, branchCodes: exported.branchCodes }, { from: '2026-08-01', to: '2026-08-31', branchCodes: 'QA1,QA3' },
        'Export requests exactly the applied dates and showrooms');
    check('server-scoped selection on every request; applied codes checked in the picker; export matches applied filters');

    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    await waitForSale(page, '87.5%');
    await page.getByRole('combobox', { name: 'Period', exact: true }).click();
    await page.getByRole('option', { name: 'This financial year' }).click();
    await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
    await page.waitForURL(/from=2026-04-01/);
    /* A multi-month range refuses last month's comparison in words, and no
       period card carries a vs-last-month figure. */
    const fyMom = page.locator('#dbx-compare [data-comparison="mom"]');
    await fyMom.locator('.ax-stat-value', { hasText: 'Not comparable' }).waitFor();
    assert.match(await statFoot(fyMom), /month or longer/);
    assert.doesNotMatch(await page.locator('#dbx-periods').innerText(), /vs last month|vs LM/, 'the period cards carry no vs LM figure');
    await waitForSale(page, '87.5%');
    /* The target-window note belongs to the page, not to one section. */
    const multiMonth = page.locator('.ax-banner').filter({ hasText: 'Multi-month range' });
    assert.equal(await multiMonth.evaluate(node => node.closest('section') === null), true, 'page-level note');
    assert.match(await multiMonth.innerText(), /Selected period spans multiple months; targets cover Sep 2026 only\./);
    check('FY preset refuses vs LM and notes the multi-month target month');

    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    await waitForSale(page, '87.5%');
    hold('roster');
    const rosterCalls = requestsFor('/sales/reporting-roster').length;
    await page.clock.fastForward(61_000);
    await waitUntil(() => requestsFor('/sales/reporting-roster').length > rosterCalls, 'background roster refetch');
    const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
    assert.equal(await refresh.isEnabled(), true, 'Refresh is not busy during a background refetch');
    assert.equal(await refresh.getAttribute('aria-busy'), null);
    const picker = page.getByRole('button', { name: 'Showrooms', exact: true });
    assert.equal(await picker.isEnabled(), true, 'Showroom picker stays enabled during the refetch');
    await picker.click();
    const option = page.getByRole('option', { name: /Synthetic High Achiever/ });
    await option.waitFor();
    await option.click();
    /* HOME-02 (restored): a picked-but-unapplied showroom is a draft. The page
       says the changes are not applied and what the figures still show; the
       count stays the APPLIED selection until Apply. */
    const pendingNote = page.locator('.ax-banner', { hasText: 'Changes not applied' });
    await pendingNote.waitFor();
    assert.match(await pendingNote.innerText(), /The figures still show 01-Aug-2026 – 31-Aug-2026 · IST · all selling showrooms in scope\. Apply filters to update them\./);
    assert.equal((await page.locator('.ax-appbar-count').innerText()).trim(), '5 of 5 showrooms', 'the count is the applied selection');
    assert.equal(new URL(page.url()).searchParams.get('branches'), null, 'a picked showroom is a draft until Apply');
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('button', { name: 'Apply filters', exact: true }).isEnabled(), true, 'Apply is live while a change is pending');
    releaseGate('roster');
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    await waitForSale(page, '87.5%');
    assert.equal(await page.getByRole('button', { name: 'Apply filters', exact: true }).isEnabled(), false, 'nothing pending, nothing to apply');
    assert.equal(await pendingNote.count(), 0);
    check('showroom picker usable during 60s refetch; Refresh not busy');

    hold('targets');
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    await statIn(page, '#dbx-periods', 'Today').locator('.ax-stat-value', { hasText: '₹400' }).waitFor();
    const loadingGross = page.locator('#dbx-kitty [data-kitty="gross-month"]');
    await loadingGross.waitFor();
    assert.doesNotMatch(await loadingGross.innerText(), /₹/, 'no Kitty month figure before the targets arrive');
    /* HOME-18 (restored): while targets load, the Kitty month figures say so —
       never "No data" or "Target not set". So do the other target figures. */
    assert.equal(await statValue(loadingGross), 'Loading…');
    assert.equal(await statFoot(loadingGross), 'Loading target…');
    assert.doesNotMatch(await page.locator('#dbx-kitty').innerText(), /No data|Target not set|Source not configured/);
    assert.equal(await statValue(statIn(page, '#dbx-insights', 'Target shortfall and run-rate')), 'Loading…');
    releaseGate('targets');
    await waitForSale(page, '87.5%');
    check('KPIs render before slow targets');

    state.mode = 'target-error';
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    /* ONE red panel for ONE failed read (D-Main-Dashboard-mobile-39-20): the
       alert is page-level, above the period cards, and the sections that read
       the same query point at it. HOME-07 (restored): the alert carries its
       own "Retry targets"; the page Refresh retries too. */
    const targetsAlert = page.locator('.ax-banner[role="alert"]').filter({ hasText: 'Targets could not load' });
    await targetsAlert.waitFor();
    assert.equal(await targetsAlert.count(), 1, 'one alert, not one per section');
    assert.equal(await targetsAlert.getByRole('button', { name: 'Retry targets', exact: true }).count(), 1, 'the alert offers its own retry');
    assert.equal(await targetsAlert.evaluate(node => node.closest('section') === null), true, 'the alert is not a section state');
    assert.equal(await targetsAlert.evaluate(node => Boolean(node.compareDocumentPosition(document.querySelector('#dbx-periods'))
        & Node.DOCUMENT_POSITION_FOLLOWING)), true, 'it sits above the period cards');
    /* The Kitty month figures come from the failed read: they say so in the
       words of every figure that reads it (Linked invoice sales beside them),
       never "No data" (nothing recorded) and never ₹0. */
    const failedGross = page.locator('#dbx-kitty [data-kitty="gross-month"]');
    assert.equal(await statValue(failedGross), 'Unavailable · targets could not load');
    assert.equal(await statFoot(failedGross), 'Uses the same target data · retry above');
    assert.doesNotMatch(await page.locator('#dbx-kitty .ax-field-grid').innerText(), /No data|₹0/);
    /* The showroom rows are sales figures and stay; their month target says
       it is unavailable, never ₹0 or Target not set. */
    const failedFacts = await showroomCard(page, 'QA1').locator('.ax-list-facts').textContent();
    assert.match(failedFacts, /Sale targetTarget unavailable · Aug 2026/);
    await statIn(page, '#dbx-periods', 'Today').locator('.ax-stat-value', { hasText: '₹400' }).waitFor();
    assert.equal(await headValue(page, 'total'), '₹1K', 'Sales figures stay visible when targets fail');
    assert.match(await targetLine(page, 'total').innerText(), /Target unavailable/);
    assert.doesNotMatch(await page.locator('#main-content').innerText(), /Fixture targets unavailable|not available for your role/i);
    state.mode = 'success';
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await waitForSale(page, '87.5%');
    assert.equal(await targetsAlert.count(), 0, 'the alert clears on recovery');
    check('targets 503 keeps KPIs with one page-level alert; Refresh recovers');

    /* HOME-08 (restored): while the Today read is in flight the card says
       so, never the "No data" of an empty day and never a figure. */
    const todayStat = statIn(page, '#dbx-periods', 'Today');
    hold('day');
    await page.goto(`${base}/dashboard`);
    await todayStat.locator('.ax-stat-value', { hasText: 'Loading…' }).waitFor();
    assert.doesNotMatch(await todayStat.innerText(), /No data|₹/, 'in flight is neither missing data nor a figure');
    releaseGate('day');
    await todayStat.locator('.ax-stat-value', { hasText: '₹400' }).waitFor();
    check('Today reads Loading… while its read is in flight');

    state.mode = 'sales-error';
    /* HOME-05 (restored): a failed Today read says it could not load, under
       ONE page alert with "Retry sales" — never the "No data" of an empty day
       and never ₹0. */
    const dayFailed = page.waitForResponse(response => response.url().includes('/api/sales/day') && response.status() === 503);
    await page.goto(`${base}/dashboard`);
    await dayFailed;
    await page.clock.runFor(2000);          // let the one retry fall due
    await todayStat.locator('.ax-stat-value', { hasText: 'Not available · could not load' }).waitFor({ timeout: 30000 });
    assert.doesNotMatch(await todayStat.innerText(), /₹0|No data/);
    const salesAlert = page.locator('.ax-banner[role="alert"]').filter({ hasText: 'Some sales figures could not load' });
    assert.equal(await salesAlert.count(), 1, 'one alert for the failed sales read');
    assert.match(await salesAlert.innerText(), /nothing is shown as ₹0/);
    state.mode = 'success';
    await salesAlert.getByRole('button', { name: 'Retry sales', exact: true }).click();
    await todayStat.locator('.ax-stat-value', { hasText: '₹400' }).waitFor();
    assert.equal(await salesAlert.count(), 0, 'the alert clears once the read succeeds');
    check('a failed Today read says it could not load under one alert; Retry sales recovers it');

    /* HOME-26: the selection total's coverage is the range read's own, so a
       failed pulse read never drops "Partial" from a total that is shown. */
    state.mode = 'pulse-error';
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    const pulseFailedTotal = page.locator('#dbx-showrooms [data-showroom-total] > .ax-stat').nth(0);
    await pulseFailedTotal.locator('.ax-stat-value', { hasText: '₹1.4K' }).waitFor();
    assert.equal(await statFoot(pulseFailedTotal), 'Whole selection · every page · 6 bills · avg ₹225 · Partial: 3 of 4 open showrooms sent sales');
    state.mode = 'success';
    check('a failed pulse read leaves the selection total labelled Partial from its own coverage');

    /* HOME-05: a failed Kitty FTD read says it could not load, never "No data". */
    state.mode = 'kitty-error';
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    await page.clock.runFor(2000);          // let the one retry fall due
    const failedKittyFtd = page.locator('#dbx-kitty [data-kitty="gross-ftd"]');
    await failedKittyFtd.locator('.ax-stat-value', { hasText: 'Not available · could not load' }).waitFor({ timeout: 30000 });
    assert.doesNotMatch(await failedKittyFtd.innerText(), /No data|₹/);
    state.mode = 'success';
    check('a failed Kitty FTD read says it could not load, never No data');

    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    await waitForSale(page, '87.5%');
    state.mode = 'pulse-bg-error';
    const appliedPulses = () => requestsFor('/sales/pulse').filter(r => r.from === '2026-08-01').length;
    const pulseCalls = appliedPulses();
    await page.clock.fastForward(61_000);
    await waitUntil(() => appliedPulses() > pulseCalls, 'background pulse refetch');
    await page.waitForTimeout(500);
    assert.equal(await headValue(page, 'total'), '₹1K', 'Stale figures stay visible');
    /* HOME-06 (restored): and they say they are stale, with their time. */
    await page.clock.runFor(2000);          // let the one retry fall due
    const staleNote = page.locator('.ax-banner')
        .filter({ has: page.locator('.ax-banner-title', { hasText: /^Refresh failed · showing sales figures from \d{2}:\d{2} IST$/ }) });
    await staleNote.waitFor({ timeout: 15000 });
    assert.equal(await headValue(page, 'total'), '₹1K', 'the last figures stay beside the note');
    state.mode = 'success';
    await staleNote.getByRole('button', { name: 'Try again', exact: true }).click();
    await staleNote.waitFor({ state: 'detached' });
    check('failed background refresh keeps the last figures and says they are stale; Try again clears it');

    /* HOME-01: no load time recorded reads "Sync time unavailable" in the
       warning tone, never a made-up time. */
    state.mode = 'no-freshness';
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    await waitForSale(page, '87.5%');
    const noSync = page.locator('[data-sales-asof="unavailable"]');
    await noSync.waitFor();
    assert.equal((await noSync.innerText()).trim(), 'Sync time unavailable');
    assert.equal(await noSync.locator('.ax-badge-warning').count(), 1, 'in the warning tone');
    assert.doesNotMatch(await page.locator('.ax-pagehead-sub').innerText(), /Sales data as of/);
    state.mode = 'success';
    check('no sales load time reads Sync time unavailable');

    state.mode = 'zero';
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    await waitForSale(page, '0.0%');
    assert.match(await targetLine(page, 'total').innerText(), /0\.0% of ₹100 target/, '₹0 on a ₹100 target is 0.0%, not a dash');
    // Retired: pre-batch-18 design (the "₹0 ÷ ₹100 base-tier target" tooltip on the target line).
    state.mode = 'no-targets';
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    /* No saved target anywhere: every target line says so in words. */
    await targetLine(page, 'total').filter({ hasText: 'Target not set' }).waitFor();
    assert.match(await page.locator('#dbx-showrooms').textContent(), /Target not set/);
    state.mode = 'success';
    check('zero vs missing achievement, no-target wording');

    /* Founder flows (W8-06 / U156): each reason a figure is missing has its
       own copy (flowUnavailable), never ₹0 or No data; one failed figure
       leaves the 13-month trend and the other figure in place. */
    const insightsCard = label => statIn(page, '#dbx-insights', label);
    const OLD_GOLD_FOOT = 'Payments GEP · never a sales head · 01-Aug-2026 – 31-Aug-2026';
    const loadFlows = async mode => {
        state.flows = mode;
        await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
        await waitForSale(page, '87.5%');
        await page.locator('#dbx-insights .ax-list-card').first().waitFor();
        return { oldGold: await insightsCard('Old gold received').innerText(), conversion: await insightsCard('Customer ID conversion').innerText() };
    };
    await page.setViewportSize({ width: 1440, height: 900 });
    const FLOW_LABEL = { oldGold: 'Old gold received', conversion: 'Customer ID conversion' };
    const flowValue = async name => statValue(insightsCard(FLOW_LABEL[name]));
    /* The card names the reason and shows no figure at all — not a rupee, not
       a percentage, not a count. Its foot is the fixed definition line (the
       old gold one carries the applied dates, so it is pinned exactly). */
    const roleFlows = await loadFlows('role');
    for (const [name, cardText] of Object.entries(roleFlows)) {
        assert.equal(await flowValue(name), 'Not available for your role', `${name}: the value says the role cannot see it: ${cardText}`);
        assert.doesNotMatch(cardText, /₹|%|No data|Source not configured|Could not load/, `${name}: no figure and no other reason`);
        assert.doesNotMatch(await flowValue(name), /\d/, `${name}: and no count is invented either: ${cardText}`);
    }
    assert.equal(await statFoot(insightsCard('Old gold received')), OLD_GOLD_FOOT);
    assert.doesNotMatch(roleFlows.conversion, /\d/, 'conversion: no count invented');
    const storageFlows = await loadFlows('storage');
    assert.equal(await flowValue('oldGold'), 'Source not configured', `Old gold: source not configured: ${storageFlows.oldGold}`);
    assert.doesNotMatch(storageFlows.oldGold, /₹0|No data|Could not load/);
    assert.equal(await statFoot(insightsCard('Old gold received')), OLD_GOLD_FOOT, 'an unconfigured source invents no count');
    assert.equal(await flowValue('conversion'), '66.7%', 'The other figure still shows');
    const errorFlows = await loadFlows('error');
    assert.equal(await flowValue('conversion'), 'Could not load · retry shortly', `Conversion: failed read: ${errorFlows.conversion}`);
    assert.doesNotMatch(errorFlows.conversion, /0\.0%|No data|Source not configured/, 'A failed read is never 0% or No data');
    assert.doesNotMatch(errorFlows.conversion, /\d/, 'a failed read invents no count either');
    assert.equal(await flowValue('oldGold'), '₹5K', 'Old gold still shows');
    assert.equal(await page.locator('#dbx-insights').getByText('The 13-month trend could not load').count(), 0, 'The trend still loads');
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
            assert.equal(await rolePage.locator('#dbx-showrooms .ax-list-card').count(), 1, `${role} sees only its authorized showroom`);
            /* No target-editing affordance for either role: the one showroom
               row, opened, offers its bills and the month's achievement
               (HOME-25), never "Edit head targets". */
            await showroomCard(rolePage, 'QA1').locator('button.ax-list-head').click();
            assert.deepEqual((await showroomCard(rolePage, 'QA1').locator('.ax-list-actions button').allInnerTexts()).map(t => t.trim()),
                ['Open 2 bills', 'Open achievement']);
            assert.equal(await rolePage.getByRole('button', { name: /Set .*targets|Edit head targets/i }).count(), 0, `${role} cannot set targets`);
            await showroomCard(rolePage, 'QA1').locator('button.ax-list-head').click();
            const periodsText = await rolePage.locator('#dbx-periods').innerText();
            const scopeBanner = rolePage.locator('.ax-banner').filter({ has: rolePage.locator('.ax-banner-title', { hasText: 'Showroom total (all RSOs)' }) });
            if (role === 'user') {
                assert.equal(await scopeBanner.count(), 1, 'RSO sees the showroom total label');
                assert.match(periodsText, /Today · My sales/i);
                assert.match(await rolePage.locator('#dbx-my-targets .ax-section-title').innerText(), /My targets · Aug 2026/);
                const mySale = statIn(rolePage, '#dbx-my-targets', 'Sale');
                assert.equal(await statValue(mySale), '₹40', 'the RSO reads their own actual');
                assert.match(await statFoot(mySale), /50\.0% of ₹80/, 'against their own target');
            } else {
                assert.equal(await scopeBanner.count(), 0);
                assert.doesNotMatch(periodsText, /My sales/i);
                assert.equal(await rolePage.locator('#dbx-my-targets').count(), 0, 'no RSO block for a branch manager');
            }
            assert.ok(await noOverflow(rolePage), `${role} overflow ${width}`);
        }
        report.roles.push(role);
        await scoped.context.close();
    }
    assert.ok(report.requests.filter(r => r.role !== 'super_admin' && r.endpoint === '/targets/dashboard').length > 0);
    assert.equal(report.requests.filter(r => r.role !== 'super_admin' && r.endpoint === '/sales/branches-trend').length, 0, 'Non-admin roles never load the trend');
    /* OB-21: the founder figures kept the admin-and-above scope. */
    assert.equal(report.requests.filter(r => r.role !== 'super_admin' && r.endpoint === '/sales/founder-insights').length, 0, 'Non-admin roles never load the founder figures');
    check('branch_manager and user role fixtures');
    assert.deepEqual(report.writes, [], 'No writes except POST /api/events/ticket');
    assert.deepEqual(report.errors, []);
    report.gaps = Object.fromEntries(gaps);
    assert.deepEqual([...gaps.keys()], [],
        `Features the pre-batch-18 Home showed and the approved Home does not (owner decision needed):\n - ${[...gaps.entries()].map(([k, v]) => `${k} [${v}]`).join('\n - ')}`);
} catch (error) {
    report.failure = error.message;
    report.gaps = Object.fromEntries(gaps);
    report.body = await page?.locator('body').innerText().catch(() => null);
    await page?.screenshot({ path: path.join(out, 'dashboard-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    for (const gate of Object.keys(state.gates)) releaseGate(gate);
    await fs.writeFile(path.join(out, 'dashboard-browser.json'), JSON.stringify({ ...report, requests: report.requests.length }, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ viewports: report.viewports, roles: report.roles, checks: report.checks, errors: report.errors }));
