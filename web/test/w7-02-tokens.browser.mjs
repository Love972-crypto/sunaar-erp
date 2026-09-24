/* W7-02 token adoption, as a repository fixture (U132; promoted from the
 * 18-Sep scratch fixture and converted to ABSOLUTE assertions — it no longer
 * captures or diffs a baseline, so it proves the four facts on its own).
 *
 * Fixture-only: every /api call is answered with synthetic data below, every
 * off-origin request is aborted, and the ONLY non-GET allowed is the realtime
 * ticket POST (answerLiveEvents); any other write fails the run.
 *
 * The four fact groups:
 *  (a) no computed indigo / violet / sky literal of the retired palette on any
 *      .sov-, .crx, .gr-, .celeb-, .df- or .brand-loader element of the nine
 *      audited routes, at 360, 768 and 1440.
 *  (b) touch targets: .sov-pager__btn and .sov-card__toggle are at least
 *      44 x 44 wherever a finger drives them (360 and 768), the collapse
 *      toggle keeps its 44px hit area on the desktop too
 *      (D-Main-Dashboard-desktop-1-11), and the pager button is NOT forced to
 *      44 at 1440, where a mouse drives it (section-card.css D-tokens-16).
 *      .sov-chip, .sov-date and .sov-iconbtn are deliberately NOT audited:
 *      they are dead class names, present only in styles/sales-overview.css
 *      and rendered by no JSX, while .sov-pager__btn renders in
 *      components/shared/Pager.jsx and .sov-card__toggle in
 *      components/shared/SectionCard.jsx.
 *  (c) the boot splash carries no logo image, no Anvatrix brand, the
 *      typographic "Sunaar The Jeweller" wordmark, and token colours.
 *      BrandLoader is only ever rendered `fullscreen` (App.jsx,
 *      ProtectedRoute.jsx), and web/test/route-suspense.browser.mjs already
 *      proves no BrandLoader appears on an in-shell route switch, so there is
 *      no in-page loader to audit here.
 *  (d) SectionCard error, empty and stale text keeps at least 4.5:1 contrast
 *      in the dark theme.
 *
 * Run from the repository root against a fixture-mode Vite:
 *   npm run test:browser -- w7-02-tokens        (from web/)
 * run-fixtures.mjs picks the file up by glob, supplies SUNAAR_QA_BASE and
 * SUNAAR_QA_EVIDENCE_DIR, checks free memory and never uses port 5174. */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';

const require = createRequire(import.meta.url);
const moduleRoot = process.env.SUNAAR_QA_NODE_MODULES;
const { chromium } = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const outDir = evidenceDir();
clearStaleFailure(outDir, 'w7-02-tokens-failure.png');
await assertFixtureServer(base);
const WIDTHS = [360, 768, 1440];
/* Both widths where a finger drives the controls: the phone block and the
   tablet edge of the (max-width: 1024px) rule in shared/section-card.css. */
const TOUCH_WIDTHS = [360, 768];

/* ── Synthetic data: Sales Dashboard (mirrors sales-reporting.browser.mjs) ── */
const salesUser = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'QA Fixture', emp_code: '900001', branch_ids: [] };
const ROSTER = [
    { id: 1, code: 'QA1', name: 'Synthetic One', active_since: '2024-04-01' },
    { id: 2, code: 'QA2', name: 'Synthetic Two', active_since: '2024-04-01' },
    { id: 3, code: 'QA3', name: 'Synthetic Three', active_since: '2024-04-01' },
];
const FACTS = { QA1: { value: 600, bills: 3, pieces: 6 }, QA2: { value: 900, bills: 3, pieces: 6 }, QA3: { value: null, bills: 1, pieces: 2 } };
const codesOf = (url) => (url.searchParams.get('branchCodes') || '').split(',').filter(Boolean);
const selectedOf = (url) => { const codes = codesOf(url); return ROSTER.filter((b) => !codes.length || codes.includes(b.code)); };
const strictTotal = (rows, key) => (rows.some((r) => r[key] == null) ? null : rows.reduce((s, r) => s + r[key], 0));
const tenth = (v) => Math.round(v * 10) / 10;
const pulseFor = (url) => {
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    const facts = selectedOf(url).map((b) => FACTS[b.code]);
    const value = strictTotal(facts, 'value');
    const known = value != null;
    const bills = facts.reduce((s, r) => s + r.bills, 0);
    const pieces = facts.reduce((s, r) => s + r.pieces, 0);
    const split = pieces === 12 ? [6, 2, 2, 2] : [pieces, 0, 0, 0];
    const part = (ratio) => (known ? Math.round(value * ratio) : null);
    const share = (amount) => (known && value > 0 ? tenth(amount / value * 100) : null);
    const byCategory = [
        { slug: 'gold-plain', label: 'Gold Plain', value: part(0.6), pieces: split[0], net_weight_g: known ? 12.5 : null, dmd_carat: 0, weight_unit: 'g' },
        { slug: 'diamond-jewellery', label: 'Diamond', value: part(0.2), pieces: split[1], net_weight_g: 0.8, dmd_carat: known ? 1.25 : null, weight_unit: 'ct' },
        { slug: 'pjws', label: 'Antique / PJWS', value: part(0.1), pieces: split[2], net_weight_g: known ? 3 : null, dmd_carat: 0, weight_unit: 'g' },
        { slug: 'others', label: 'Others', value: part(0.1), pieces: split[3], net_weight_g: null, dmd_carat: 0, weight_unit: 'g',
            unclassified: { value: known ? 100 : null, pieces: 2, includedIn: 'others' } },
    ].map((c) => ({ ...c, pct: c.value == null ? null : share(c.value) }));
    return {
        asOf: to, rangeMode: true, selection: { valid: true, branchCodes: codesOf(url).length ? codesOf(url) : null },
        thisMtd: {
            window: { from, to },
            coverage: { basis: 'observed_records', completeness: 'unverified', showrooms: facts.length, eligibleShowrooms: facts.length,
                observedShowrooms: facts.length, registeredShowrooms: 0, notOpenShowrooms: 0, missingShowrooms: 0 },
            totals: { value, bills, pieces, avgTicket: known ? value / bills : null, branches: facts.length, rsos: 2, activeDays: 3,
                grossSaleValue: known ? value + 100 : null, returnValue: known ? -100 : null, returnLines: 1, undirectedLines: 0,
                returnRatioPct: known ? tenth(100 / (value + 100) * 100) : null },
            byCategory,
        },
        lmMtd: { window: { from: '2026-07-01', to: '2026-07-31' }, coverage: { observedShowrooms: 3 }, totals: { value: 1000, branches: 3 } },
        lyMtd: { window: { from: '2025-08-01', to: '2025-08-31' }, coverage: { observedShowrooms: 2 }, totals: { value: 800, branches: 2 } },
        growth: { mom: { value: 999 }, yoy: { value: 888 } },
        comparable: {
            mom: { window: { from: '2026-07-01', to: '2026-07-31', available: true, reason: null }, branchCount: 2, basis: 'observed-records',
                thisMtd: { value: 900, avgTicket: 300 }, lmMtd: { value: 600, avgTicket: 200 }, growth: { value: 50 } },
            yoy: { window: { from: '2025-08-01', to: '2025-08-31', available: true, reason: null }, branchCount: 2, basis: 'observed-records',
                thisMtd: { value: 900 }, lyMtd: { value: 800 }, growth: { value: 12.5 } },
        },
        freshness: { lastSyncAt: '2026-09-14T00:42:00.000Z', oldestBranchSyncAt: '2026-09-13T20:00:00.000Z', source: 'sales.branch_day_sync',
            eligibleShowrooms: facts.length, showroomsWithSyncRecord: facts.length },
    };
};
const head = (actual, tiers = []) => ({
    method: tiers.length ? 'absolute' : null, param: tiers[0] ?? null, is_ratio: false, target: tiers[0] ?? null, actual,
    achievement_pct: actual != null && tiers[0] > 0 ? tenth(actual / tiers[0] * 100) : null, pending: false,
    state: tiers.length ? 'set' : 'not-set', coverage: actual != null,
    tiers: tiers.map((target, index) => ({ tier: index + 1, method: 'absolute', param: target, is_ratio: false, target })),
    tier_count: tiers.length, active_tier: tiers.length ? 1 : null, base_tier: tiers.length ? 1 : null,
    base_target: tiers.length ? tiers[0] : null, actual_unit: 'INR', target_unit: 'INR',
});
const STORES = {
    QA1: { coverage_state: 'data_present', heads: { sale: head(50, [100]), diamond: head(8), antique: head(5, [0]), kitty: head(30, [40]) } },
    QA2: { coverage_state: 'data_present', heads: { sale: head(300, [300]), diamond: head(60), antique: head(20), kitty: head(10) } },
    QA3: { coverage_state: 'missing', heads: { sale: head(null, [1000]), diamond: head(null), antique: head(null), kitty: head(null) } },
};
const targetsFor = (url) => {
    const month = url.searchParams.get('month') || '2026-08';
    return {
        scheme: null, rsos: [],
        stores: selectedOf(url).map((b) => ({ branch_id: b.id, branch_code: b.code, branch_name: b.name, active_since: b.active_since,
            state: 'set', coverage: STORES[b.code].coverage_state === 'data_present', scope: 'showroom_total', ...STORES[b.code], kitty: null })),
        kittySummary: null, kittySyncedAt: null,
        selection: { valid: true, branchCodes: codesOf(url) },
        actualWindow: { from: `${month}-01`, to: `${month}-31`, available: true },
        storeScope: { scope: 'showroom_total' },
    };
};
const showroomsFor = (url) => {
    const rows = selectedOf(url).map((b) => {
        const f = FACTS[b.code];
        return { _branch_id: b.id, branch_code: b.code, branch_name: b.name, active_since: b.active_since, coverage: true, coverage_state: 'data_present',
            value: f.value, bills: f.bills, pieces: f.pieces, avg_ticket: f.value == null ? null : f.value / f.bills,
            ratio_pct: f.value == null ? null : tenth(f.value / 1500 * 100),
            by_category: ['gold-plain', 'diamond-jewellery', 'pjws', 'others'].map((slug, i) => ({ slug,
                value: f.value == null ? null : i ? 0 : f.value, pieces: i ? 0 : f.pieces, pct: f.value == null ? null : i ? 0 : 100 })) };
    });
    return { range: { from: url.searchParams.get('from'), to: url.searchParams.get('to') }, rows, page: 1, pages: rows.length ? 1 : 0, total: rows.length, perPage: 15,
        rangeTotal: { value: 1500, bills: 7, pieces: 14 },
        filteredTotal: { value: strictTotal(rows, 'value'), bills: rows.reduce((s, r) => s + r.bills, 0), pieces: rows.reduce((s, r) => s + r.pieces, 0) },
        coverage: { basis: 'observed_records', completeness: 'unverified', showrooms: rows.length, eligibleShowrooms: rows.length, observedShowrooms: rows.length } };
};
const listFor = (url, kind) => {
    const label = codesOf(url).join('+') || 'ALL';
    const rows = Array.from({ length: 4 }, (_, i) => (kind === 'vendor'
        ? { key: `vendor-${label}-${i}`, name: `Vendor ${i + 1} for ${label}`, value: 100 - i * 10, pct: 40 - i * 5, pieces: 1 + i, bills: 1, netWeight: 1 }
        : { key: `rso-${label}-${i}`, name: `RSO ${i + 1} for ${label}`, emp_code: `90000${i + 2}`, value: 100 - i * 10, pct: 40 - i * 5, bills: 1, avgTicket: 100,
            byCategory: [], currentBranch: { code: 'QA1', name: 'Synthetic One' } }));
    return { rows, total: rows.length, pages: 1, page: 1, perPage: 15 };
};
const overviewFor = (url) => {
    const pulse = pulseFor(url);
    return { range: pulse.thisMtd.window, selection: pulse.selection, coverage: pulse.thisMtd.coverage,
        totals: { ...pulse.thisMtd.totals, showrooms: pulse.thisMtd.coverage.showrooms, showroomsTrading: pulse.thisMtd.coverage.observedShowrooms },
        categories: [], branches: ROSTER.map((b) => ({ code: b.code, name: b.name, activeSince: b.active_since, traded: true })),
        dailyTrend: [
            { date: '2026-08-03', observed: true, value: 500, bills: 2, pieces: 4, avgTicket: 250, byCategory: [] },
            { date: '2026-08-02', observed: false, value: null, bills: null, pieces: null, avgTicket: null, byCategory: [] },
            { date: '2026-08-01', observed: true, value: -200, bills: 1, pieces: 1, avgTicket: -200, byCategory: [] },
        ],
        trend: [], freshness: pulse.freshness };
};

/* ── Synthetic data: CRM registers (mirrors crm-registers.browser.mjs) ── */
const SHOWROOMS = [
    { branch_id: 901, showroom_code: 'QA1', showroom_name: 'Synthetic One' },
    { branch_id: 902, showroom_code: 'QA2', showroom_name: 'Synthetic Two' },
];
const RSOS = [
    { emp_code: 90001, rso_name: 'Synthetic Agent A', branch_id: 901, showroom_code: 'QA1' },
    { emp_code: 90002, rso_name: 'Synthetic Agent B', branch_id: 902, showroom_code: 'QA2' },
    { emp_code: 90003, rso_name: 'Synthetic Agent C', branch_id: 901, showroom_code: 'QA1' },
];
const day = (i) => `2026-09-${String(1 + (i % 14)).padStart(2, '0')}`;
const refRows = Array.from({ length: 20 }, (_, i) => ({
    id: 5000 + i, ref_date: day(i), showroom_code: SHOWROOMS[i % 2].showroom_code, showroom_name: SHOWROOMS[i % 2].showroom_name,
    rso_emp_code: RSOS[i % 3].emp_code, rso_name: RSOS[i % 3].rso_name,
    referrer_name: `Synthetic Referrer ${i + 1}`, referred_name: `Synthetic Customer ${i + 1}`, referred_mobile: `98765${String(43000 + i)}`,
}));
const refOverview = {
    range: {}, totals: { total: 20, showrooms: 2, rsos: 3, unique_mobiles: 20 },
    byShowroom: SHOWROOMS.map((s) => ({ ...s, references_count: 10, rso_count: 2 })),
    byRso: RSOS.map((r, i) => ({ rso_emp_code: r.emp_code, rso_name: r.rso_name, showroom_code: r.showroom_code, references_count: 7 - i })),
};
const revRows = Array.from({ length: 18 }, (_, i) => {
    const shop = SHOWROOMS[i % 2];
    const mapped = i % 3 === 1;
    return {
        id: 7000 + i, review_ts: `${day(i)}T10:00:00.000Z`, branch_id: shop.branch_id, showroom_code: shop.showroom_code, showroom_name: shop.showroom_name,
        customer_name: `Synthetic Reviewer ${i + 1}`, rating: 5 - (i % 5), rating_raw: `${5 - (i % 5)} stars`, comment: `Synthetic comment ${i + 1}`,
        reply: null, ai_rso_name: i % 3 === 2 ? null : `Synthetic Guess ${i + 1}`,
        rso_emp_code: mapped ? RSOS[0].emp_code : null, assigned_rso_name: mapped ? RSOS[0].rso_name : null, rso_manager_locked: false,
    };
});
const unassignedRows = revRows.filter((r) => r.rso_emp_code == null && r.ai_rso_name);
const revOverview = {
    range: {}, totals: { total: 18, avg_rating: 3.2, five_star: 4, replied: 1, assigned: 6, showrooms: 2 },
    ratingDist: [{ rating: 5, cnt: 4 }, { rating: 4, cnt: 4 }, { rating: 3, cnt: 4 }, { rating: 2, cnt: 3 }, { rating: 1, cnt: 3 }],
    byShowroom: SHOWROOMS.map((s, i) => ({ ...s, reviews_count: 9, avg_rating: 3.4 - i * 0.4, replied: 1 - i })),
    byRso: [{ rso_emp_code: RSOS[0].emp_code, rso_name: RSOS[0].rso_name, reviews_count: 6, avg_rating: 3.5, five_star: 2 }],
};
const unassignedSummary = {
    total: unassignedRows.length,
    byShowroom: [{ branch_id: 901, showroom_code: 'QA1', cnt: unassignedRows.length }],
    byAiName: [{ branch_id: 901, showroom_code: 'QA1', ai_rso_name: 'Synthetic Guess 1', cnt: 1 }],
};
const pageOf = (rows, url) => {
    const pageNo = Math.max(1, Number(url.searchParams.get('page')) || 1);
    const perPage = Math.max(1, Number(url.searchParams.get('perPage')) || 50);
    const start = (pageNo - 1) * perPage;
    return { range: {}, page: pageNo, perPage, total: rows.length, pages: Math.max(1, Math.ceil(rows.length / perPage)), rows: rows.slice(start, start + perPage) };
};

/* ── Synthetic data: legacy CRM analytics (mirrors crm-legacy populated mode) ── */
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const empty = { rows: [], total: 0, pages: 0, page: 1, perPage: 15, resources: [], data: [], pagination: { total: 0, pages: 0, page: 1, perPage: 15 } };
const analyticRow = { unique_customer_id: '999/00001', customer_id: '00001', customer_name: 'Synthetic customer', customer_code: '00001',
    branch_id: 999, code: 'QA', name: 'Synthetic showroom', branch_code: 'QA', showroom_code: 'QA', rso_name: 'Synthetic Agent', rso_emp_code: 99999,
    walked_in: 2, converted: 1, bills: 1, gross_value: 150, return_value: 25, net_value: 125, bill_count: 1, customer_count: 1,
    total_return_value: 25, lifetime_net_purchase: 125, unique_bill_id: '2026/999/000001', invoice_no: '000001', gross_invoice_amt: 150,
    sales_return_value: 150, total: 2, fill_pct: 50, f_mobile: 1, a_mobile: 2, f_email: 1, a_email: 2, created_date: today, last_bill: today,
    walkin_month: today.slice(0, 7), ever_converted: 1, bill_converted: 1, conv_30d: 1, days_since_walkin: 0 };
const celebRow = { branch_id: 999, customer_id: '00001', customer_name: 'Synthetic Celebration Customer With A Long Name', mobile: '0000000000',
    showroom_code: 'QA', rso_name: 'Synthetic Agent', rso_emp_code: '99999', celebration_date: today, celebration_md: today.slice(5),
    occasions: [{ type: 'birthday', date: '1990-01-01', turning: 36 }], birthday: '1990-01-01', anniversary: null,
    call_status: 'pending', celebrated: false, has_photo: false, notes: null };

/* ── Route handler ───────────────────────────────── */
const report = { fixtureOnly: true, base, pages: {}, loader: {}, indigo: {}, touch: {}, dark: null, errors: [], blocked: [], writes: [] };
const holds = { authMe: null, crmDashboard: null };
const handle = async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/api')) {
        if (url.origin === new URL(base).origin) return route.continue();
        report.blocked.push(url.origin);
        return route.abort();
    }
    const live = answerLiveEvents(route); if (live) return live;
    const method = request.method();
    if (method !== 'GET') { report.writes.push(`${method} ${url.pathname}`); return route.fulfill({ status: 405, json: { message: 'read-only fixture' } }); }
    const endpoint = url.pathname.slice(4);
    const json = (data) => route.fulfill({ status: 200, json: data });
    if (endpoint === '/auth/me') { if (holds.authMe) await holds.authMe; return json({ user: salesUser }); }
    if (endpoint === '/sales/reporting-roster') return json({ roster: ROSTER.map((b) => ({ ...b, selected: false })), selection: { valid: true, branchCodes: null } });
    if (endpoint === '/sales/pulse') return json(pulseFor(url));
    if (endpoint === '/sales/insights') return json(overviewFor(url));
    if (endpoint === '/sales/day') return json({ date: url.searchParams.get('date'), selection: { valid: true }, totals: { value: 42, bills: 1, pieces: 1, avgTicket: 42 }, byCategory: [], coverage: { showrooms: 1, observedShowrooms: 1 } });
    if (endpoint === '/targets/dashboard') return json(targetsFor(url));
    if (endpoint === '/sales/showrooms-range') return json(showroomsFor(url));
    if (endpoint === '/sales/vendors') return json(listFor(url, 'vendor'));
    if (endpoint === '/sales/rsos') return json(listFor(url, 'rso'));
    if (endpoint === '/customer-references/overview') return json(refOverview);
    if (endpoint === '/google-reviews/overview') return json(revOverview);
    if (endpoint === '/customer-references/form-options') return json({ showrooms: SHOWROOMS, rsos: RSOS });
    if (endpoint === '/customer-references') return json(pageOf(refRows, url));
    if (endpoint === '/google-reviews/unassigned') return json(unassignedSummary);
    if (endpoint === '/google-reviews/rso-options') return json(RSOS.map(({ emp_code, rso_name, branch_id }) => ({ emp_code, rso_name, branch_id })));
    if (endpoint === '/google-reviews') return json(pageOf(url.searchParams.get('unassigned') === '1' ? unassignedRows : revRows, url));
    const pagination = { ...empty, total: 1, pages: 1 };
    if (endpoint === '/crm/dashboard') { if (holds.crmDashboard) await holds.crmDashboard; return json({ kpis: { walked_in: 2, converted: 1, bills: 1 }, branches: [analyticRow], rsos: [analyticRow] }); }
    if (endpoint === '/crm/conversion') return json({ cohort: [analyticRow], histogram: [{ bucket: 'same_day', n: 1 }] });
    if (endpoint === '/crm/returns') return json({ kpis: { bills_with_return: 1 }, top_returners: [analyticRow], full_bill_returns: [analyticRow], full_bill_pagination: pagination });
    if (endpoint === '/crm/non-conversion') return json({ ...pagination, rows: [analyticRow] });
    if (endpoint === '/crm/data-fill') return json({ fields: [{ key: 'mobile', label: 'Mobile' }, { key: 'email', label: 'Email' }], totals: analyticRow, byShowroom: [analyticRow], byRso: [analyticRow], byShowroomPagination: pagination, byRsoPagination: pagination });
    if (endpoint === '/crm/celebrations/filter-options') return json({ showrooms: [{ branch_id: 999, showroom_code: 'QA' }], rsos: [{ branch_id: 999, rso_emp_code: 99999, rso_name: 'Synthetic Agent' }] });
    if (endpoint === '/crm/celebrations/issues') return json({ ...empty, totals: { affected: 0, flagged: 0, corrected: 0 }, byShowroom: [], byRso: [] });
    if (endpoint === '/crm/celebrations/report') return json({ total: 0, byShowroom: [], byRso: [] });
    if (endpoint === '/crm/celebrations') return json({ ...empty, rows: [celebRow], total: 1, pages: 1, kpis: { total: 1, pending: 1, wished: 0, celebrated: 0 } });
    return json(empty);
};

/* ── Page helpers ──────────────────────────────────────────────────── */
const ROUTES = [
    { key: 'sales-dashboard', path: '/sales/dashboard?from=2026-08-01&to=2026-08-31&branches=QA1,QA2',
        ready: async (page) => {
            await page.getByRole('group', { name: 'Selection total' }).waitFor();
            await page.locator('.showroom-performance').getByText('QA2 · Synthetic Two', { exact: true }).filter({ visible: true }).waitFor();
            await page.locator('#sov-daily svg[role="img"]').waitFor();
            await page.locator('#sov-vendors-table .sov-tr').nth(2).waitFor();
        } },
    { key: 'customer-references', path: '/customer-references',
        ready: async (page) => {
            await page.locator('section.cref-register').getByText('Synthetic Customer 1', { exact: true }).first().waitFor();
            await page.locator('section.crx-kpi-slot .kpi:not(.is-loading)').nth(3).waitFor();
        } },
    { key: 'google-reviews', path: '/google-reviews',
        ready: async (page) => {
            await page.locator('section.gr-register').getByText('Synthetic Reviewer 1', { exact: true }).first().waitFor();
            await page.locator('section.crx-kpi-slot .kpi:not(.is-loading)').nth(3).waitFor();
        } },
    { key: 'crm-dashboard', path: '/crm/dashboard', ready: async (page) => { await page.locator('.sov-table [role="row"]').nth(1).waitFor(); } },
    { key: 'crm-conversion', path: '/crm/conversion', ready: async (page) => { await page.locator('.sov-table [role="row"], .crx-bar').nth(1).waitFor(); } },
    { key: 'crm-returns', path: '/crm/returns', ready: async (page) => { await page.locator('.sov-table [role="row"]').nth(1).waitFor(); } },
    { key: 'crm-non-conversion', path: '/crm/non-conversion', ready: async (page) => { await page.locator('.sov-table [role="row"]').nth(1).waitFor(); } },
    { key: 'crm-data-fill', path: '/crm/data-fill', ready: async (page) => {
        await page.locator('.crx-bar').nth(1).waitFor();
        await page.locator('.sov-card__toggle', { hasText: 'RSO Leaderboard' }).click();
        await page.locator('.df-table tbody tr').first().waitFor();
    } },
    { key: 'crm-celebrations', path: '/crm/celebrations', ready: async (page) => { await page.locator('.celeb-status-control:visible').first().waitFor(); } },
];

const settle = (page) => page.evaluate(async () => {
    await document.fonts.ready;
    const transitions = document.getAnimations().filter((a) => a instanceof CSSTransition);
    await Promise.all(transitions.map((t) => t.finished.catch(() => {})));
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
});

/* Indigo / violet / sky / fuchsia / orange literals of the retired palette. */
const auditIndigo = (page) => page.evaluate(() => {
    const RETIRED = ['79, 70, 229', '99, 102, 241', '124, 58, 237', '139, 92, 246', '14, 165, 233', '37, 99, 235', '217, 70, 239', '34, 184, 240', '245, 80, 10', '67, 56, 202'];
    const OWNED = /(^|\s)(sov-|crx|gr-|celeb-|df-|brand-loader)/;
    const props = ['color', 'backgroundColor', 'backgroundImage', 'borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor', 'boxShadow', 'outlineColor'];
    const hits = [];
    for (const el of document.querySelectorAll('*')) {
        const cls = typeof el.className === 'string' ? el.className : '';
        if (!OWNED.test(cls)) continue;
        for (const pseudo of [null, '::before', '::after']) {
            const cs = getComputedStyle(el, pseudo);
            for (const p of props) {
                const v = cs[p] || '';
                if (RETIRED.some((rgb) => v.includes(`rgb(${rgb}`) || v.includes(`rgba(${rgb}`))) hits.push({ cls: cls.slice(0, 80), pseudo, prop: p, value: v.slice(0, 160) });
            }
        }
    }
    return hits;
});
/* SectionCard states, injected so the dark-theme contrast is measured on the
   real CSS rather than on whichever state a stubbed page happens to be in. */
const STATES = `
<section class="sov-card" id="w702-states"><div class="sov-card__body">
  <div class="sov-card__state sov-card__state--error" role="alert"><span class="sov-card__state-icon">!</span><div class="sov-card__state-copy"><strong>Could not load this section</strong><span>Try again. If this keeps happening, contact support.</span></div></div>
  <div class="sov-card__state sov-card__state--empty" role="status"><div class="sov-card__state-copy"><strong>Nothing to show</strong><span>No rows for this period.</span></div></div>
  <div class="sov-card__stale" role="status"><span>Refresh failed · showing data from 10:15 IST</span></div>
</div></section>`;

/* The two live sov controls, measured with the min-height the cascade gave
   them, so a rule that stops applying at a width is caught as well as a box
   that is simply too small. */
const TOUCH_SELECTORS = ['.sov-pager__btn', '.sov-card__toggle'];
const touchTargets = (page) => page.evaluate((selectors) => (
    [...document.querySelectorAll(selectors.join(', '))]
        .filter((el) => {
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== 'hidden';
        })
        .map((el) => {
            const rect = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            return {
                sel: selectors.find((selector) => el.matches(selector)),
                cls: (typeof el.className === 'string' ? el.className : '').slice(0, 80),
                w: Math.round(rect.width * 10) / 10, h: Math.round(rect.height * 10) / 10,
                minHeight: cs.minHeight, minWidth: cs.minWidth,
            };
        })
), TOUCH_SELECTORS);

/* --touch-target as the browser resolves it, so the assertions never hardcode
   a pixel the token could move. */
const cssLength = (page, token) => page.evaluate((name) => {
    const probe = document.createElement('div');
    probe.style.cssText = `position:absolute;visibility:hidden;height:var(${name})`;
    document.body.appendChild(probe);
    const value = getComputedStyle(probe).height;
    probe.remove();
    return value;
}, token);

/* A token colour as the browser paints it, for the same reason. */
const tokenColor = (page, token) => page.evaluate((name) => {
    const probe = document.createElement('div');
    probe.style.cssText = `position:absolute;visibility:hidden;color:var(${name})`;
    document.body.appendChild(probe);
    const value = getComputedStyle(probe).color;
    probe.remove();
    return value;
}, token);

const injectStates = (page) => page.evaluate((markup) => {
    document.querySelector('#w702-states')?.remove();
    (document.querySelector('#main-content') || document.body).insertAdjacentHTML('beforeend', markup);
}, STATES);

const overflow = (page) => page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth }));


const parseColor = (value) => {
    const m = String(value).match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const [r, g, b, a = 1] = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return { r, g, b, a };
};
const over = (top, bottom) => ({ r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a), b: top.b * top.a + bottom.b * (1 - top.a), a: 1 });
const lum = ({ r, g, b }) => { const c = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }; return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b); };
const ratio = (a, b) => { const [h, l] = [lum(a), lum(b)].sort((x, y) => y - x); return (h + 0.05) / (l + 0.05); };
const contrastOf = async (page, selector) => {
    const stack = await page.evaluate((sel) => {
        const node = document.querySelector(sel);
        const layers = [];
        for (let n = node; n; n = n.parentElement) {
            const bg = getComputedStyle(n).backgroundColor;
            if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') { layers.push(bg); if (!bg.startsWith('rgba')) break; }
        }
        return { color: getComputedStyle(node).color, layers };
    }, selector);
    let bg = { r: 255, g: 255, b: 255, a: 1 };
    for (const layer of [...stack.layers].reverse()) bg = over(parseColor(layer), bg);
    const fg = over(parseColor(stack.color), bg);
    return { selector, ratio: Number(ratio(fg, bg).toFixed(2)), color: stack.color, layers: stack.layers };
};


/* ── Run ───────────────────────────────────────────────────────────── */
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
try {
    await fs.mkdir(outDir, { recursive: true });
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    await context.addInitScript((user) => {
        localStorage.setItem('sunaar.token', 'isolated-w7-02-tokens-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(user));
    }, salesUser);
    await context.route('**/*', handle);
    page = await context.newPage();
    page.setDefaultTimeout(30000);
    page.setDefaultNavigationTimeout(90000);
    page.on('pageerror', (error) => report.errors.push(error.message));

    const touchTarget = await (async () => {
        await page.setViewportSize({ width: 360, height: 900 });
        await page.goto(`${base}/customer-references`);
        await ROUTES[1].ready(page);
        return cssLength(page, '--touch-target');
    })();
    const minTouch = Number.parseFloat(touchTarget);
    assert.ok(Number.isFinite(minTouch) && minTouch >= 44, `--touch-target resolves to ${touchTarget}, which is under 44px`);
    report.touchTarget = touchTarget;

    /* (a) and (b): the nine audited routes at three widths. */
    for (const route of ROUTES) {
        report.pages[route.key] = {};
        for (const width of WIDTHS) {
            await page.setViewportSize({ width, height: 900 });
            await page.goto(`${base}${route.path}`);
            await route.ready(page);
            await settle(page);
            const indigoHits = await auditIndigo(page);
            const controls = await touchTargets(page);
            const box = await overflow(page);
            report.pages[route.key][width] = { indigo: indigoHits, controls: controls.length, scrollWidth: box.scrollWidth, innerWidth: box.innerWidth };

            /* (a) no retired palette literal anywhere the audit owns. */
            assert.deepEqual(indigoHits, [], `${route.key} @${width}: retired palette still computed: ${JSON.stringify(indigoHits.slice(0, 4))}`);
            assert.ok(box.scrollWidth <= box.innerWidth, `${route.key} @${width}: horizontal overflow (${box.scrollWidth} > ${box.innerWidth})`);

            /* (b) the touch targets. */
            if (TOUCH_WIDTHS.includes(width)) {
                const small = controls.filter((control) => control.w < minTouch || control.h < minTouch);
                assert.deepEqual(small, [], `${route.key} @${width}: sov controls under ${touchTarget}: ${JSON.stringify(small)}`);
                report.touch[`${route.key}@${width}`] = { controls: controls.length, small: small.length };
            } else {
                /* Desktop: the collapse toggle keeps its 44px hit area; the
                   pager button is the mouse-sized control the CSS intends. */
                for (const control of controls.filter((item) => item.sel === '.sov-card__toggle')) {
                    assert.equal(control.minHeight, touchTarget, `${route.key} @${width}: the collapse toggle lost its ${touchTarget} hit area`);
                    assert.ok(control.h >= minTouch, `${route.key} @${width}: collapse toggle is ${control.h}px tall`);
                }
                for (const control of controls.filter((item) => item.sel === '.sov-pager__btn')) {
                    assert.notEqual(control.minHeight, touchTarget,
                        `${route.key} @${width}: the phone/tablet pager rule leaked to a mouse-driven width`);
                    assert.ok(control.h > 0, `${route.key} @${width}: pager button has no height`);
                }
            }
        }
    }
    report.checks = ['no retired indigo/violet/sky literal on the audited routes at 360, 768 and 1440',
        'the pager button and the collapse toggle are at least the --touch-target square at 360 and 768',
        'the collapse toggle keeps that hit area at 1440 while the pager button stays the mouse-sized control'];

    /* (d) SectionCard state text in the dark theme. */
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${base}/customer-references`);
    await ROUTES[1].ready(page);
    await injectStates(page);
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await settle(page);
    report.dark = [
        await contrastOf(page, '#w702-states .sov-card__state--error strong'),
        await contrastOf(page, '#w702-states .sov-card__state--error .sov-card__state-copy span'),
        await contrastOf(page, '#w702-states .sov-card__state--empty strong'),
        await contrastOf(page, '#w702-states .sov-card__state--empty .sov-card__state-copy span'),
        await contrastOf(page, '#w702-states .sov-card__stale span'),
    ];
    await page.locator('#w702-states').screenshot({ path: path.join(outDir, 'w7-02-tokens-states-dark.png') });
    await page.evaluate(() => document.documentElement.removeAttribute('data-theme'));
    for (const item of report.dark) {
        assert.ok(item.ratio >= 4.5, `dark ${item.selector}: contrast ${item.ratio} is under 4.5:1`);
    }
    report.checks.push('SectionCard error, empty and stale text keeps at least 4.5:1 contrast in the dark theme');

    /* (c) the boot splash, while /auth/me is pending. */
    /* D-tokens-18: the ring arc and the wordmark rule paint --color-accent-hover. */
    const accentHover = await tokenColor(page, '--color-accent-hover');
    const muted = await tokenColor(page, '--color-text-muted');
    const canvas = await page.evaluate(() => {
        const probe = document.createElement('div');
        probe.style.cssText = 'position:absolute;visibility:hidden;background:var(--color-canvas)';
        document.body.appendChild(probe);
        const value = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return value;
    });
    for (const width of [360, 1440]) {
        let release;
        holds.authMe = new Promise((resolve) => { release = resolve; });
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/customer-references`);
        const loader = page.locator('.brand-loader--fullscreen');
        await loader.waitFor();
        await settle(page);
        const boot = await loader.evaluate((node) => {
            const cs = getComputedStyle(node);
            const before = getComputedStyle(node, '::before');
            const after = getComputedStyle(node, '::after');
            const ring = node.querySelector('.brand-loader__ring');
            const label = node.querySelector('.brand-loader__label');
            const brand = node.querySelector('.brand-loader__brand');
            return {
                imgs: node.querySelectorAll('img, svg').length,
                text: node.innerText,
                backgroundColor: cs.backgroundColor, backgroundImage: cs.backgroundImage,
                beforeContent: before.content, afterContent: after.content,
                ring: ring ? { borderTopColor: getComputedStyle(ring).borderTopColor, backgroundImage: getComputedStyle(ring).backgroundImage } : null,
                label: label ? { color: getComputedStyle(label).color, text: label.textContent } : null,
                brand: brand ? { text: brand.textContent, color: getComputedStyle(brand).color } : null,
                html: node.outerHTML.slice(0, 600),
            };
        });
        report.loader[`fullscreen-${width}`] = boot;
        await page.screenshot({ path: path.join(outDir, `w7-02-tokens-boot-${width}.png`) });
        release(); holds.authMe = null;
        await page.locator('section.cref-register').waitFor();

        assert.equal(boot.imgs, 0, `boot splash @${width}: renders a logo image or svg`);
        assert.doesNotMatch(`${boot.text}${boot.beforeContent}${boot.afterContent}${boot.html}`, /anvatrix/i,
            `boot splash @${width}: an Anvatrix brand is still in the splash`);
        assert.equal(boot.brand?.text, 'Sunaar The Jeweller', `boot splash @${width}: the typographic wordmark is missing`);
        assert.equal(boot.backgroundColor, canvas, `boot splash @${width}: background is not the canvas token`);
        assert.equal(boot.backgroundImage, 'none', `boot splash @${width}: a grid or aurora wash is still painted`);
        assert.equal(boot.beforeContent, 'none', `boot splash @${width}: a gradient topline is still drawn`);
        assert.equal(boot.ring?.borderTopColor, accentHover, `boot splash @${width}: the ring arc is not --color-accent-hover`);
        assert.equal(boot.ring?.backgroundImage, 'none', `boot splash @${width}: the ring still carries a gradient`);
        assert.equal(boot.label?.color, muted, `boot splash @${width}: the label is not --color-text-muted`);
    }
    /* BrandLoader is fullscreen-only, so no in-shell loader may appear here. */
    assert.equal(await page.locator('.brand-loader:not(.brand-loader--fullscreen)').count(), 0,
        'BrandLoader is only ever rendered fullscreen');
    report.checks.push('the boot splash carries no logo, no Anvatrix brand, the typographic wordmark and token colours, and BrandLoader is fullscreen-only');

    assert.deepEqual(report.errors, [], 'no page errors');
    assert.deepEqual(report.blocked, [], 'no off-origin requests');
    assert.deepEqual(report.writes, [], 'no writes besides the realtime ticket');
} catch (error) {
    report.failure = error.stack;
    if (page) await page.screenshot({ path: path.join(outDir, 'w7-02-tokens-failure.png'), fullPage: true, timeout: 60000 }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(outDir, 'w7-02-tokens-browser.json'), `${JSON.stringify(report, null, 1)}\n`);
    await browser.close();
}
console.log(JSON.stringify({ touchTarget: report.touchTarget, touch: report.touch, checks: report.checks,
    dark: report.dark?.map((item) => `${item.selector.split(' ').slice(-2).join(' ')}=${item.ratio}`),
    loader: Object.keys(report.loader) }, null, 1));
