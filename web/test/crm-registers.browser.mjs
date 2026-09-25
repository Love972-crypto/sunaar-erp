/* W5-07 — Customer References and Google Reviews registers.
 *
 * Fixture-only: every /api call is answered with synthetic data from this file
 * and every other external origin is aborted. Nothing is written to the repo;
 * set SUNAAR_QA_EVIDENCE_DIR to keep the JSON report and failure screenshot.
 *
 * Run from the repo root against a local Vite server:
 *   SUNAAR_QA_NODE_MODULES=<dir with playwright> SUNAAR_QA_BASE=http://127.0.0.1:5286 \
 *     node web/test/crm-registers.browser.mjs
 *
 * Covers: overview 500 + list 200 never shows '0' / '0%' KPIs (both pages),
 * and (owner answer U093) shows exactly one error alert with one "Try again"
 * above the sections while every overview section reads "Unavailable"; one
 * click refetches the overview once and recovers;
 * KPI skeleton while pending; a real zero renders '0' and zero denominators
 * render '—'; list 500 is one inline error without a toast; one export
 * sequence per double-click (references, and reviews with "Unassigned only");
 * phone cards show the date; review Details panel shows the full comment and
 * reply; dirty Add Reference guards Escape; option-load failures retry;
 * invalid submit focuses the first field; duplicate-check failure hint;
 * AppFilterBar drawer and 44px edit target on phones; assign scope
 * radiogroup; manager Save disabled + one-time confirm; admin unassign saves
 * without a confirm; no raw <select>/<button> in GoogleReviews.jsx; no page
 * overflow at 360-1920; both registers pass the phone layout probe
 * (helpers/mobile-probe.mjs) at 360 / 390 / 430 on a touch screen.
 *
 * W9-02 follow-up 9 (U168): the References showroom filter lists the
 * overview's showroom_options, including an active showroom with no reference
 * in the window (QA3); when the roster read failed (showroom_options null) it
 * falls back to byShowroom and says the list may be incomplete. An RSO gets
 * masked rows (contact_masked: true) and sees them labelled as masked in the
 * table, on phone cards and in the CSV, with the full-number search rule.
 *
 * Writes: answerLiveEvents answers only POST /api/events/ticket. The only
 * other writes allowed are the ones under test (POST /customer-references,
 * PATCH /google-reviews/:id/rso); any other non-GET is recorded in
 * unexpectedWrites and fails the run.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { answerLiveEvents, liveEventsStats } from './helpers/liveEvents.mjs';
import { clearStaleFailure } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { sweepPhoneLayout } from './helpers/mobile-probe.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5286';
const evidenceDir = process.env.SUNAAR_QA_EVIDENCE_DIR || '';
clearStaleFailure(evidenceDir, 'crm-registers-failure.png');
const here = path.dirname(fileURLToPath(import.meta.url));
const WIDTHS = [360, 390, 430, 768, 1024, 1280, 1440, 1920];

const deferred = () => {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
};

/* ── Synthetic data ──────────────────────────────────────────────────── */

const empty = { rows: [], total: 0, pages: 0, page: 1, perPage: 50, data: [], pagination: { total: 0, pages: 0, page: 1, perPage: 50 } };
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

/* An active showroom in the viewer's roster with no reference in the window:
   it is in showroom_options and never in byShowroom. */
const ROSTER_ONLY = { branch_id: 903, showroom_code: 'QA3', showroom_name: 'Synthetic Three' };
const ROSTER = [...SHOWROOMS, ROSTER_ONLY];

const refRows = Array.from({ length: 55 }, (_, i) => {
    const shop = SHOWROOMS[i % 2];
    const rso = RSOS[i % 3];
    return {
        id: 5000 + i,
        ref_date: day(i),
        branch_id: shop.branch_id,
        showroom_code: shop.showroom_code,
        showroom_name: shop.showroom_name,
        rso_emp_code: rso.emp_code,
        rso_name: rso.rso_name,
        referrer_name: `Synthetic Referrer ${i + 1}`,
        referred_name: `Synthetic Customer ${i + 1}`,
        referred_mobile: `98765${String(43000 + i)}`,
    };
});
/* The server masks a referred mobile below manager (OQ-05): '******' plus the
   last 4 digits, and the row carries contact_masked: true. */
const maskedRefRow = (row) => ({ ...row, referred_mobile: `******${String(row.referred_mobile).slice(-4)}`, contact_masked: true });
/* showroom_options is the viewer's active roster (every showroom in scope);
   'roster-unavailable' is the server's answer when that read failed. */
const rosterFor = (user) => (user?.role === 'user' ? ROSTER.filter((s) => user.branch_ids.includes(s.branch_id)) : ROSTER);
const refOverview = (mode, user) => {
    const roster = mode === 'roster-unavailable'
        ? { showroom_options: null, showroom_options_status: 'unavailable' }
        : { showroom_options: rosterFor(user), showroom_options_status: 'ok' };
    return mode === 'zero'
        ? { range: {}, totals: { total: 0, showrooms: 0, rsos: 0, unique_mobiles: 0 }, byShowroom: [], byRso: [], ...roster }
        : {
            range: {},
            totals: { total: 20, showrooms: 2, rsos: 3, unique_mobiles: 20 },
            byShowroom: SHOWROOMS.map((s) => ({ ...s, references_count: 10, rso_count: 2 })),
            byRso: RSOS.map((r, i) => ({ rso_emp_code: r.emp_code, rso_name: r.rso_name, showroom_code: r.showroom_code, references_count: 7 - i })),
            ...roster,
        };
};
const formOptions = {
    showrooms: SHOWROOMS.map(({ showroom_code, showroom_name }) => ({ showroom_code, showroom_name })),
    rsos: RSOS.map(({ emp_code, rso_name, showroom_code }) => ({ emp_code, rso_name, showroom_code })),
};

const LONG_COMMENT = `${'Synthetic review comment written long on purpose so the register clamps it while the details panel shows every word. '.repeat(3).trim()} END-OF-COMMENT`;
const revRows = Array.from({ length: 55 }, (_, i) => {
    const shop = SHOWROOMS[i % 2];
    const mapped = i % 3 === 1;
    return {
        id: 7000 + i,
        review_ts: `${day(i)}T10:00:00.000Z`,
        branch_id: shop.branch_id,
        showroom_code: shop.showroom_code,
        showroom_name: shop.showroom_name,
        customer_name: `Synthetic Reviewer ${i + 1}`,
        rating: 5 - (i % 5),
        rating_raw: `${5 - (i % 5)} stars`,
        comment: i === 0 ? LONG_COMMENT : `Synthetic comment ${i + 1}`,
        reply: i === 0 ? 'Synthetic owner reply END-OF-REPLY' : null,
        ai_rso_name: i % 3 === 2 ? null : `Synthetic Guess ${i + 1}`,
        rso_emp_code: mapped ? RSOS[0].emp_code : null,
        assigned_rso_name: mapped ? RSOS[0].rso_name : null,
        rso_manager_locked: false,
    };
});
const unassignedRows = revRows.filter((r) => r.rso_emp_code == null && r.ai_rso_name);
const revOverview = (mode) => (mode === 'zero'
    ? { range: {}, totals: { total: 0, avg_rating: null, five_star: 0, replied: 0, assigned: 0, showrooms: 0 }, ratingDist: [], byShowroom: [], byRso: [] }
    : {
        range: {},
        totals: { total: 18, avg_rating: 3.2, five_star: 4, replied: 1, assigned: 6, showrooms: 2 },
        ratingDist: [{ rating: 5, cnt: 4 }, { rating: 4, cnt: 4 }, { rating: 3, cnt: 4 }, { rating: 2, cnt: 3 }, { rating: 1, cnt: 3 }],
        byShowroom: SHOWROOMS.map((s, i) => ({ ...s, reviews_count: 9, avg_rating: 3.4 - i * 0.4, replied: 1 - i })),
        byRso: [{ rso_emp_code: RSOS[0].emp_code, rso_name: RSOS[0].rso_name, reviews_count: 6, avg_rating: 3.5, five_star: 2 }],
    });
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

/* ── Fixture state ───────────────────────────────────────────────────── */

const report = { fixtureOnly: true, checks: [], pageErrors: [], blockedExternal: [], writes: [], unexpectedWrites: [], downloads: 0, appFindings: [] };
const requests = [];
const session = { user: null };
const state = {};
const resetState = () => Object.assign(state, {
    refOverview: 'ok', refList: 'ok', formOptions: 'ok', checkMobile: 'ok',
    revOverview: 'ok', revList: 'ok', rsoOptions: 'ok', allRsoOptions: 'ok',
    holdOverview: null, holdList: null,
});
resetState();

const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const handleRoute = async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/api')) {
        if (url.origin === new URL(base).origin) return route.continue();
        report.blockedExternal.push(url.origin);
        return route.abort();
    }
    const live = answerLiveEvents(route);
    if (live) return live;
    const endpoint = url.pathname.replace(/^\/api/, '');
    const method = request.method();
    requests.push({ method, endpoint, search: url.search });
    const fail = (status = 503) => json(route, { message: 'Synthetic service unavailable' }, status);

    if (endpoint === '/auth/me') return json(route, { user: session.user });

    if (endpoint === '/customer-references/overview' || endpoint === '/google-reviews/overview') {
        const gate = state.holdOverview;
        if (gate) await gate.promise;
        const isRef = endpoint.startsWith('/customer-references');
        const mode = isRef ? state.refOverview : state.revOverview;
        if (mode === 'error') return fail(500);
        return json(route, isRef ? refOverview(mode, session.user) : revOverview(mode));
    }
    if (endpoint === '/customer-references/form-options') {
        return state.formOptions === 'error' ? fail() : json(route, formOptions);
    }
    if (endpoint === '/customer-references/check-mobile') {
        return state.checkMobile === 'error' ? fail() : json(route, { exists: false });
    }
    if (endpoint === '/customer-references' && method === 'POST') {
        report.writes.push({ endpoint, body: request.postDataJSON() });
        return json(route, { action: 'inserted' });
    }
    if (endpoint === '/customer-references' && method === 'GET') {
        const gate = state.holdList;
        if (gate) await gate.promise;
        if (state.refList === 'error') return fail(500);
        const branchId = url.searchParams.get('branchId');
        const scoped = branchId ? refRows.filter((r) => String(r.branch_id) === branchId) : refRows;
        return json(route, pageOf(session.user?.role === 'user' ? scoped.map(maskedRefRow) : scoped, url));
    }
    if (endpoint === '/google-reviews/unassigned') return json(route, unassignedSummary);
    if (endpoint === '/google-reviews/rso-options') {
        const branchId = url.searchParams.get('branchId');
        if ((branchId ? state.rsoOptions : state.allRsoOptions) === 'error') return fail();
        return json(route, RSOS
            .filter((r) => !branchId || String(r.branch_id) === branchId)
            .map(({ emp_code, rso_name, branch_id }) => ({ emp_code, rso_name, branch_id })));
    }
    if (/^\/google-reviews\/\d+\/rso$/.test(endpoint) && method === 'PATCH') {
        const body = request.postDataJSON();
        report.writes.push({ endpoint, body });
        const rso = RSOS.find((r) => String(r.emp_code) === String(body.empCode));
        return json(route, {
            id: Number(endpoint.split('/')[2]),
            rso_emp_code: rso ? rso.emp_code : null,
            rso_name: rso ? rso.rso_name : null,
            rso_manager_locked: session.user?.role === 'manager',
        });
    }
    if (endpoint === '/google-reviews' && method === 'GET') {
        const gate = state.holdList;
        if (gate) await gate.promise;
        if (state.revList === 'error') return fail(500);
        const source = url.searchParams.get('unassigned') === '1' ? unassignedRows : revRows;
        return json(route, pageOf(source, url));
    }
    if (method !== 'GET' && method !== 'HEAD') {
        report.unexpectedWrites.push({ method, endpoint });
        return json(route, { message: 'Unexpected write in a fixture run' }, 405);
    }
    return json(route, empty);
};

/* ── Browser helpers ─────────────────────────────────────────────────── */

const admin = { id: 999701, role: 'super_admin', account_type: 'admin', full_name: 'QA Fixture Admin', branch_ids: [] };
const manager = { id: 999702, role: 'manager', account_type: 'employee', full_name: 'QA Fixture Manager', emp_code: 99970, branch_ids: [901] };
const rsoUser = { id: 999703, role: 'user', account_type: 'employee', full_name: 'QA Fixture RSO', emp_code: 90001, branch_ids: [901] };

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let context;
let page;

const openSession = async (user) => {
    if (context) await context.close();
    session.user = user;
    /* Touch screen: phone touch targets are sized for a coarse pointer (anvatrix layer). */
    context = await browser.newContext({ acceptDownloads: true, hasTouch: true });
    await context.addInitScript((u) => {
        localStorage.setItem('sunaar.token', 'isolated-crm-registers-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(u));
    }, user);
    await context.route('**/*', handleRoute);
    page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));
    page.on('download', () => { report.downloads += 1; });
};

/* The anvatrix KPI strip: a labelled .ax-field-grid of Stat tiles. */
const kpiSlot = (label) => page.locator(`.ax-field-grid[aria-label="${label}"]`);
/* The export sits at the end of the page's date toolbar (anvatrix Tools). */
const TOOLBAR_END = '.ax-appbar-trailing';
const noOverflow = async (label) => {
    const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
    assert.ok(widths.scroll <= widths.inner, `${label}: page overflows horizontally (${widths.scroll} > ${widths.inner})`);
};
const assertNoLoadToast = async (label) => {
    await page.waitForTimeout(400);
    const toasts = await page.locator('[role="status"][aria-live]').allInnerTexts();
    assert.ok(!toasts.some((text) => /request failed|status code|synthetic service|could not load/i.test(text)), `${label}: load failure raised a toast: ${JSON.stringify(toasts)}`);
    const body = await page.locator('body').innerText();
    assert.ok(!/Request failed with status code/i.test(body), `${label}: raw request error text rendered`);
};
const assertKpiHasNoFigures = async (label, slotLabel) => {
    const text = await kpiSlot(slotLabel).innerText();
    assert.ok(!/\d/.test(text), `${label}: KPI region shows a figure while the overview is unavailable: ${text}`);
};
const kpiValue = (slotLabel, cardLabel) => kpiSlot(slotLabel).locator('.ax-stat')
    .filter({ has: page.locator('.ax-stat-eyebrow', { hasText: new RegExp(`^${cardLabel}$`) }) }).locator('.ax-stat-value');
/* A register card by its title; its body (facts, actions) opens from the head. */
const cardFor = (register, title) => page.locator(register).locator('.ax-list-card')
    .filter({ has: page.locator('.ax-list-title', { hasText: new RegExp(`^${title}$`) }) }).first();
const openCard = async (card) => {
    const head = card.locator('button.ax-list-head');
    if (await head.getAttribute('aria-expanded') !== 'true') await card.locator('.ax-list-caret').click();
    await card.locator('.ax-list-body').waitFor();
    await page.waitForTimeout(250); /* the body opens with a 180ms grid transition */
};
const buttonWithText = (scope, pattern) => scope.locator('button', { hasText: pattern });
const listGets = (endpoint) => requests.filter((r) => r.method === 'GET' && r.endpoint === endpoint);
/* Owner answer U093: when the one overview request fails, the page shows ONE
   error (role="alert") with ONE "Try again", above the sections, and every
   overview section reads "Unavailable" instead of repeating the error. */
const assertSingleOverviewError = async (label, { banner, slotLabel, cards, sections }) => {
    const alert = page.locator(banner);
    await alert.waitFor();
    assert.equal(await page.getByRole('alert').count(), 1, `${label}: exactly one error alert on the page`);
    assert.equal(await alert.getAttribute('role'), 'alert', `${label}: the page-level banner is the alert`);
    assert.equal(await page.getByRole('button', { name: 'Try again', exact: true }).count(), 1, `${label}: exactly one Try again button`);
    assert.equal(await alert.getByRole('button', { name: 'Try again', exact: true }).count(), 1, `${label}: the Try again button is on the banner`);
    const bannerBox = await alert.boundingBox();
    const slotBox = await kpiSlot(slotLabel).boundingBox();
    assert.ok(bannerBox.y + bannerBox.height <= slotBox.y + 1, `${label}: the error sits above the sections`);
    assert.equal(await kpiSlot(slotLabel).locator(banner).count(), 0, `${label}: the error is page level, not inside the totals`);
    for (const card of cards) {
        assert.equal((await kpiValue(slotLabel, card).innerText()).trim(), 'Unavailable', `${label}: ${card} reads Unavailable`);
    }
    const values = await kpiSlot(slotLabel).locator('.ax-stat-value').allInnerTexts();
    assert.ok(values.every((text) => !/\d/.test(text)), `${label}: a KPI shows a figure while the overview is unavailable: ${values}`);
    for (const title of sections) {
        const section = page.locator(`section.ax-section[aria-label="${title}"]`);
        await section.waitFor();
        /* innerText is the rendered text, and a collapsed card's sub is uppercased by CSS. */
        assert.match(await section.innerText(), /Unavailable/i, `${label}: the ${title} section reads Unavailable`);
        assert.equal(await section.getByRole('alert').count(), 0, `${label}: the ${title} section repeats the error`);
    }
};
/* One click on the single Try again refetches the overview exactly once and recovers. */
const retryOverviewOnce = async (label, endpoint, banner, recovered) => {
    const before = listGets(endpoint).length;
    await page.locator(banner).getByRole('button', { name: 'Try again', exact: true }).click();
    await recovered();
    await page.locator(banner).waitFor({ state: 'detached' });
    assert.equal(listGets(endpoint).length - before, 1, `${label}: Try again refetches the overview once`);
    assert.equal(await page.getByRole('alert').count(), 0, `${label}: no error remains after the retry`);
};

try {
    const reviewsSource = await fs.readFile(path.join(here, '..', 'src', 'pages', 'crm', 'GoogleReviews.jsx'), 'utf8');
    assert.ok(!/<select\b/.test(reviewsSource), 'GoogleReviews.jsx still contains a raw <select>');
    assert.ok(!/<button\b/.test(reviewsSource), 'GoogleReviews.jsx still contains a raw <button>');
    report.checks.push({ reviewsSourceHasNoRawSelectOrButton: 'pass' });

    await openSession(admin);
    await page.setViewportSize({ width: 1440, height: 900 });

    /* ── Customer References ─────────────────────────────────────────── */

    // Overview 500 + list 200 → ONE page-level error with ONE "Try again" above
    // the sections; totals, showroom breakdown and RSO leaderboard read
    // "Unavailable"; no figures, no toast; one click refetches once and recovers (U093).
    resetState(); state.refOverview = 'error';
    await page.goto(`${base}/customer-references`);
    const refRegister = page.locator('section#cref-list');
    await refRegister.getByText('Synthetic Customer 1', { exact: true }).waitFor();
    await assertSingleOverviewError('references overview 500', {
        banner: '.cref-overview-error', slotLabel: 'Reference totals', cards: ['Total References', 'Showrooms', 'Active RSOs', 'Unique Mobiles'],
        sections: ['Showroom-wise', 'RSO Leaderboard'],
    });
    await assertNoLoadToast('references overview 500');
    state.refOverview = 'ok';
    await retryOverviewOnce('references', '/customer-references/overview', '.cref-overview-error',
        () => kpiValue('Reference totals', 'Total References').filter({ hasText: /^20$/ }).waitFor());
    report.checks.push({ referencesOverview500NoZeroKpis: 'pass', referencesOverviewOneErrorOneRetry: 'pass', referencesSectionsUnavailable: 'pass', referencesKpiRetry: 'pass' });

    // Overview pending → four skeleton KPI cards and a leaderboard skeleton, no figures.
    resetState(); state.holdOverview = deferred();
    await page.goto(`${base}/customer-references`);
    /* One skeleton block holds the four tiles' place (anvatrix SkeletonRows);
       // Retired: pre-batch-18 design (four separate .kpi.is-loading cards). */
    await kpiSlot('Reference totals').locator('.ax-skel-group').waitFor();
    assert.equal(await kpiSlot('Reference totals').getAttribute('aria-busy'), 'true');
    assert.equal(await kpiSlot('Reference totals').locator('.ax-stat').count(), 0);
    await assertKpiHasNoFigures('references overview pending', 'Reference totals');
    await page.locator('section#cref-rsos .ax-skel-group').waitFor();
    state.holdOverview.resolve(); state.holdOverview = null;
    await kpiValue('Reference totals', 'Total References').filter({ hasText: /^20$/ }).waitFor();
    report.checks.push({ referencesKpiSkeletonWhilePending: 'pass', leaderboardSkeletonInsideTable: 'pass' });

    // A real zero renders '0'.
    resetState(); state.refOverview = 'zero';
    await page.goto(`${base}/customer-references`);
    await kpiValue('Reference totals', 'Total References').filter({ hasText: /^0$/ }).waitFor();
    report.checks.push({ referencesRealZeroRendersZero: 'pass' });

    // List 500 → exactly one inline error with retry inside the register, no toast.
    resetState(); state.refList = 'error';
    await page.goto(`${base}/customer-references`);
    await refRegister.getByRole('alert').waitFor();
    assert.equal(await refRegister.getByRole('alert').count(), 1);
    assert.equal(await refRegister.getByRole('alert').getByRole('button', { name: 'Retry', exact: true }).count(), 1);
    await kpiValue('Reference totals', 'Total References').filter({ hasText: /^20$/ }).waitFor();
    await assertNoLoadToast('references list 500');
    state.refList = 'ok';
    await refRegister.getByRole('alert').getByRole('button', { name: 'Retry', exact: true }).click();
    await refRegister.getByText('Synthetic Customer 1', { exact: true }).waitFor();
    report.checks.push({ referencesList500SingleInlineError: 'pass' });

    // Double-click Export → one fetch sequence (pages 1 and 2), busy while pending.
    resetState();
    await page.goto(`${base}/customer-references`);
    await refRegister.getByText('Synthetic Customer 1', { exact: true }).waitFor();
    const refExport = buttonWithText(page.locator(TOOLBAR_END), /Export CSV|Exporting/);
    await page.waitForFunction((end) => [...document.querySelectorAll(`${end} button`)].some((b) => b.textContent.includes('Export CSV') && !b.disabled), TOOLBAR_END);
    const refBefore = listGets('/customer-references').length;
    const downloadsBefore = report.downloads;
    let gate = deferred(); state.holdList = gate;
    await refExport.evaluate((button) => { button.click(); button.click(); });
    await page.waitForFunction((end) => [...document.querySelectorAll(`${end} button[aria-busy="true"]`)].some((b) => b.textContent.includes('Exporting')), TOOLBAR_END);
    assert.equal(await refExport.getAttribute('aria-busy'), 'true');
    await refExport.dblclick({ force: true, timeout: 2000 }).catch(() => {});
    state.holdList = null; gate.resolve();
    await page.getByText(`${refRows.length} rows downloaded.`).waitFor();
    await page.waitForTimeout(600);
    const refExportPages = listGets('/customer-references').slice(refBefore).map((r) => new URLSearchParams(r.search).get('page'));
    assert.deepEqual(refExportPages, ['1', '2'], `export must run one page sequence, got ${JSON.stringify(refExportPages)}`);
    assert.ok(report.downloads - downloadsBefore <= 1, 'double-click must not download twice');
    assert.equal(await page.getByText(`${refRows.length} rows downloaded.`).count(), 1);
    report.checks.push({ referencesDoubleClickExportOneSequence: 'pass', exportDownloads: report.downloads - downloadsBefore });

    // Add Reference: option-load failure + retry, invalid focus, duplicate-check hint, dirty Escape guard.
    resetState(); state.formOptions = 'error'; state.checkMobile = 'error';
    await page.goto(`${base}/customer-references`);
    await refRegister.getByText('Synthetic Customer 1', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Add Reference', exact: true }).click();
    const refDrawer = page.getByRole('dialog', { name: 'Add Reference' });
    await refDrawer.getByText('Showroom and RSO lists unavailable').waitFor();
    await refDrawer.getByText('Could not load showrooms', { exact: true }).waitFor();
    state.formOptions = 'ok';
    await refDrawer.getByRole('button', { name: 'Try again' }).click();
    const refShowroom = refDrawer.getByRole('combobox', { name: 'Showroom', exact: true });
    await refDrawer.locator('[role="combobox"][aria-label="Showroom"]:not([disabled])').waitFor();
    assert.equal(await refDrawer.getByText('Showroom and RSO lists unavailable').count(), 0);
    await refDrawer.getByRole('button', { name: 'Save Reference' }).click();
    await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'combobox'
        && document.activeElement.getAttribute('aria-label') === 'Showroom');
    assert.equal(await refShowroom.evaluate((element) => document.activeElement === element), true, 'invalid submit focuses the Showroom picker');
    await page.keyboard.press('Enter');
    await page.getByRole('option', { name: 'Synthetic One (QA1)' }).click();
    /* FIXTURE CORRECTED 21-Sep-2026, openly (OB-23): this typed 9876543210,
       which is a STRAIGHT RUN of digits - since the owner's one reachability
       rule (mobileIdentity.service.js) the form refuses it as a placeholder,
       so the duplicate check this block is about never ran. A real number
       keeps the block testing what it is for. The placeholder refusal itself
       is proved in backend/test/mobileRuleCallers.test.js and
       web/test/mobile-identity-parity.test.mjs. */
    /* OB-23 (owner decision 20-Sep-2026, batch 12): the form asks the ONE
       reachability rule, so a placeholder and a straight run are named as
       what they are - nobody can be called on either, and a referral is a
       lead somebody will call. The rule lives in
       web/src/utils/mobileIdentity.js, mirrored from
       backend/src/services/mobileIdentity.service.js and held to it by
       web/test/mobile-identity-parity.test.mjs. */
    const mobileField = refDrawer.getByLabel('Referred customer mobile');
    for (const placeholder of ['9999999999', '1234567890', '9876543210']) {
        await mobileField.fill(placeholder);
        await refDrawer.getByText('That is a placeholder number, not a real mobile.').waitFor();
    }
    await mobileField.fill('98123');
    await refDrawer.getByText('10-digit number starting 6–9.').waitFor();
    /* A number the Data Fill Rate rule refuses is still REACHABLE, and the
       two rules stay apart: this one draws the repeated-digit message, not
       the placeholder one. */
    await mobileField.fill('9922000000');
    await refDrawer.getByText('Same digit can’t repeat 6 times.').waitFor();
    assert.equal(await refDrawer.getByText('That is a placeholder number, not a real mobile.').count(), 0,
        'a real number with a repeated digit is never called a placeholder');
    /* REVIEW FOLLOW-UP, 21-Sep-2026 (same OB-23 clause): the form and the
       server must count repeated digits over the SAME digit string.
       customer_reference.ingest_referral() normalises first
       (v_mobile := right(digits, 10)) and only then calls
       crm.valid_mobile(v_mobile), so the form now counts over
       normaliseMobile(raw) too. The rule itself is proved in
       web/test/mobile-identity-parity.test.mjs, which shows the two counts
       disagreeing on '+91 9999911111'. HERE the field is capped at ten
       characters (maxLength={10}), so a +91 prefix cannot be typed into it at
       all - which is why the divergence was never visible and why this check
       is about the RULE, on the ten digits the field does accept. */
    const repeatMessage = refDrawer.getByText('Same digit can’t repeat 6 times.');
    const placeholderMessage = refDrawer.getByText('That is a placeholder number, not a real mobile.');
    await mobileField.fill('9999911111');
    await repeatMessage.waitFor({ state: 'hidden' });
    await placeholderMessage.waitFor({ state: 'hidden' });
    assert.equal(await repeatMessage.count(), 0, 'five 9s and five 1s: no digit repeats six times, so the server would take it');
    /* And a number whose ten digits really do repeat is still refused. */
    await mobileField.fill('9999990000');
    await repeatMessage.waitFor();
    assert.equal(await mobileField.inputValue(), '9999990000', 'the field holds ten characters and no more');
    report.checks.push({ case: 'OB-23 reachable mobile rule on the References form', placeholders: 'refused', shortNumber: 'refused',
        repeatedDigit: 'own message', repeatedDigitBasis: 'normalised last 10, as the server counts' });

    await mobileField.fill('9812345678');
    await refDrawer.getByText('Could not check for duplicates — it will be verified on save.').waitFor();
    const referrer = refDrawer.getByLabel('Who gave the reference?');
    await referrer.fill('Synthetic Referrer Draft');
    await referrer.focus();
    await page.keyboard.press('Escape');
    const discard = page.getByRole('alertdialog', { name: 'Discard this reference?' });
    await discard.waitFor();
    await discard.getByRole('button', { name: 'Keep editing' }).click();
    await discard.waitFor({ state: 'hidden' });
    assert.equal(await referrer.inputValue(), 'Synthetic Referrer Draft');
    assert.equal(await refDrawer.isVisible(), true);
    await referrer.focus();
    await page.keyboard.press('Escape');
    await discard.waitFor();
    await discard.getByRole('button', { name: 'Discard', exact: true }).click();
    await refDrawer.waitFor({ state: 'hidden' });
    assert.equal(report.writes.length, 0, 'discarded reference must not be written');
    report.checks.push({ addReferenceOptionsRetry: 'pass', invalidSubmitFocusesShowroom: 'pass', duplicateCheckFailureHint: 'pass', dirtyEscapeOpensDiscard: 'pass' });

    // Phone: every reference is a card that shows its date.
    await page.setViewportSize({ width: 360, height: 800 });
    resetState();
    await page.goto(`${base}/customer-references`);
    const refCards = page.locator('section#cref-list .ax-list-card:not(.ax-list-empty)');
    await refCards.first().waitFor();
    assert.equal(await refCards.count(), 50);
    const refCardTexts = await refCards.allInnerTexts();
    refCardTexts.forEach((text, index) => assert.match(text, /\d{2}-Sep-2026/, `reference card ${index} has no date`));
    await noOverflow('references 360');
    report.checks.push({ referencesPhoneCardsShowDate: 'pass' });

    // U168: the showroom filter lists showroom_options, the whole active roster,
    // including QA3 which has no reference in the window (absent from byShowroom).
    await page.setViewportSize({ width: 1440, height: 900 });
    resetState();
    await page.goto(`${base}/customer-references`);
    await refRegister.getByText('Synthetic Customer 1', { exact: true }).waitFor();
    await kpiValue('Reference totals', 'Total References').filter({ hasText: /^20$/ }).waitFor();
    const refFilters = page.locator('section#cref-list .ax-appbar-tools');
    const shopFilter = refFilters.getByRole('combobox', { name: 'Showroom' });
    await shopFilter.click();
    await page.getByRole('option', { name: /^QA3/ }).waitFor();
    for (const { showroom_code: code } of ROSTER) {
        assert.equal(await page.getByRole('option', { name: new RegExp(`^${code}`) }).count(), 1, `showroom filter must list ${code}`);
    }
    assert.equal(await page.getByRole('option').count(), ROSTER.length + 1, 'All showrooms + every roster showroom');
    assert.match(await page.getByRole('option', { name: /^QA3/ }).innerText(), /Synthetic Three/, 'option shows the showroom name beside the code');
    assert.equal(await page.getByText(/may be incomplete/).count(), 0, 'a complete roster needs no incomplete-list note');
    if (evidenceDir) {
        await fs.mkdir(evidenceDir, { recursive: true });
        await page.screenshot({ path: path.join(evidenceDir, 'crm-registers-roster-filter-1440.png'), fullPage: false });
    }
    await page.getByRole('option', { name: /^QA3/ }).click();
    await page.waitForURL(/branchId=903/);
    await refRegister.getByText('This showroom has no references in the selected dates.').waitFor();
    assert.equal(await refRegister.getByText('Synthetic Customer 1', { exact: true }).count(), 0);
    assert.equal((await shopFilter.innerText()).trim(), 'QA3', 'the picked roster-only showroom stays labelled by its code');
    report.checks.push({ referencesFilterListsRosterShowroomWithoutReferences: 'pass' });

    // Roster read failed (showroom_options null) → byShowroom fallback plus an incomplete-list note.
    resetState(); state.refOverview = 'roster-unavailable';
    await page.goto(`${base}/customer-references`);
    await refRegister.getByText('Synthetic Customer 1', { exact: true }).waitFor();
    await page.getByText(/showroom list could not load in full.*may be incomplete/).waitFor();
    await shopFilter.click();
    await page.getByRole('option', { name: /^QA2/ }).waitFor();
    assert.equal(await page.getByRole('option', { name: /^QA3/ }).count(), 0, 'the fallback lists only showrooms with references');
    assert.equal(await page.getByRole('option').count(), SHOWROOMS.length + 1);
    await page.keyboard.press('Escape');
    report.checks.push({ referencesFilterFallbackSaysIncomplete: 'pass' });

    // U168: an RSO gets masked rows (contact_masked: true), labelled on screen, on cards and in the CSV.
    await openSession(rsoUser);
    await page.setViewportSize({ width: 1440, height: 900 });
    resetState();
    await page.goto(`${base}/customer-references`);
    const rsoRegister = page.locator('section#cref-list');
    await rsoRegister.getByText('Synthetic Customer 1', { exact: true }).waitFor();
    await openCard(rsoRegister.locator('.ax-list-card').first());
    const maskedCell = rsoRegister.locator('.ax-list-card').first().locator('.cref-masked-mobile');
    await maskedCell.waitFor();
    assert.equal(await maskedCell.getAttribute('title'), 'Mobile masked for your role');
    assert.match(await maskedCell.innerText(), /\*{6}3000[\s\S]*Masked/i);
    assert.equal(await rsoRegister.locator('.ax-list-card .cref-masked-mobile').count(), 50, 'every masked row carries the label');
    await page.getByText('Mobile numbers are masked for your role. To find a customer by mobile, search the full 10-digit number.').waitFor();
    assert.equal(await page.locator('section#cref-list input[placeholder*="full 10-digit mobile"]').count(), 1, 'search placeholder names the full-number rule');
    assert.ok(!(await page.locator('body').innerText()).includes('9876543000'), 'a masked viewer must never see the full number');
    await page.waitForFunction((end) => [...document.querySelectorAll(`${end} button`)].some((b) => b.textContent.includes('Export CSV') && !b.disabled), TOOLBAR_END);
    const [maskedDownload] = await Promise.all([
        page.waitForEvent('download'),
        buttonWithText(page.locator(TOOLBAR_END), /Export CSV/).click(),
    ]);
    const maskedCsv = await fs.readFile(await maskedDownload.path(), 'utf8');
    assert.ok(maskedCsv.includes('******3000 (masked)'), 'CSV labels a masked mobile');
    assert.match(maskedCsv, /# Contacts,Mobile masked for your role/);
    assert.ok(!maskedCsv.includes('9876543000'), 'CSV must carry the same masking as the screen');
    await page.getByText(`${refRows.length} rows downloaded.`).waitFor();
    report.checks.push({ referencesMaskedRowsLabelled: 'pass', referencesMaskedSearchRule: 'pass', referencesMaskedCsvLabelled: 'pass' });

    await page.setViewportSize({ width: 360, height: 800 });
    await page.reload();
    const rsoCards = page.locator('section#cref-list .ax-list-card:not(.ax-list-empty)');
    await rsoCards.first().waitFor();
    await openCard(rsoCards.first());
    const maskedMeta = rsoCards.first().locator('.ax-list-facts .cref-masked-mobile');
    await maskedMeta.waitFor();
    assert.ok(await maskedMeta.isVisible(), 'the opened phone card shows the masked mobile');
    assert.equal(await maskedMeta.getAttribute('title'), 'Mobile masked for your role');
    assert.match(await maskedMeta.innerText(), /\*{6}3000[\s\S]*Masked/i);
    await noOverflow('references masked 360');
    if (evidenceDir) {
        await fs.mkdir(evidenceDir, { recursive: true });
        await page.screenshot({ path: path.join(evidenceDir, 'crm-registers-masked-360.png'), fullPage: true });
    }
    report.checks.push({ referencesMaskedPhoneCardLabelled: 'pass' });
    await openSession(admin);

    /* ── Google Reviews ──────────────────────────────────────────────── */

    await page.setViewportSize({ width: 1440, height: 900 });
    const revRegister = page.locator('section#gr-list');

    // Overview 500 + list 200 → ONE page-level error with ONE "Try again";
    // totals, RSO performance, ratings and showroom breakdown read "Unavailable" (U093).
    resetState(); state.revOverview = 'error';
    await page.goto(`${base}/google-reviews`);
    await revRegister.getByText('Synthetic Reviewer 1', { exact: true }).waitFor();
    await assertSingleOverviewError('reviews overview 500', {
        banner: '.gr-overview-error', slotLabel: 'Review totals', cards: ['Total Reviews', 'Average Rating', '5-Star Reviews', 'Mapped to RSO'],
        sections: ['RSO Performance', 'Rating Distribution', 'Showroom-wise'],
    });
    await assertNoLoadToast('reviews overview 500');
    state.revOverview = 'ok';
    await retryOverviewOnce('reviews', '/google-reviews/overview', '.gr-overview-error',
        () => kpiValue('Review totals', 'Total Reviews').filter({ hasText: /^\d+$/ }).waitFor());
    report.checks.push({ reviewsOverview500NoZeroKpis: 'pass', reviewsOverviewOneErrorOneRetry: 'pass', reviewsSectionsUnavailable: 'pass', reviewsOverviewRetry: 'pass' });

    // Zero totals: '0' for counts, '—' for every percentage.
    resetState(); state.revOverview = 'zero';
    await page.goto(`${base}/google-reviews`);
    await kpiValue('Review totals', 'Total Reviews').filter({ hasText: /^0$/ }).waitFor();
    const zeroText = await kpiSlot('Review totals').innerText();
    assert.ok(!/\b0(\.0)?%/.test(zeroText), `zero denominators must not render 0%: ${zeroText}`);
    /* A zero denominator reads the app's missing mark ("No data" since batch 18, "—" before), never 0%. */
    assert.match(zeroText, /(—|No data) of total/);
    assert.match(zeroText, /(—|No data) tagged · (—|No data) replied/);
    assert.match((await kpiValue('Review totals', 'Average Rating').innerText()).trim(), /^(—|No data)$/);
    report.checks.push({ reviewsZeroDenominatorsRenderDash: 'pass' });

    // List 500 → single inline error, no toast.
    resetState(); state.revList = 'error';
    await page.goto(`${base}/google-reviews`);
    await revRegister.getByRole('alert').waitFor();
    assert.equal(await revRegister.getByRole('alert').count(), 1);
    await assertNoLoadToast('reviews list 500');
    report.checks.push({ reviewsList500SingleInlineError: 'pass' });

    // Unassigned only: the Assignment filter, URL, filtered list, export passes unassigned, one sequence.
    // Retired: pre-batch-18 design ("Unassigned only" aria-pressed toggle); the anvatrix toolbar makes it an Assignment select.
    resetState();
    await page.goto(`${base}/google-reviews`);
    await revRegister.getByText('Synthetic Reviewer 1', { exact: true }).waitFor();
    const assignmentFilter = () => page.locator('section#gr-list .ax-appbar-tools').getByRole('combobox', { name: 'Assignment', exact: true });
    assert.equal((await assignmentFilter().innerText()).trim(), 'All reviews');
    await assignmentFilter().click();
    await page.getByRole('option', { name: 'Unassigned only', exact: true }).click();
    await page.waitForURL(/unassigned=1/);
    assert.equal((await assignmentFilter().innerText()).trim(), 'Unassigned only');
    await page.waitForFunction((expected) => document.querySelectorAll('section#gr-list .ax-list-card:not(.ax-list-empty)').length === expected, unassignedRows.length);
    assert.equal(await revRegister.getByText('Synthetic Reviewer 2', { exact: true }).count(), 0, 'mapped reviews must leave the unassigned register');
    const revExport = buttonWithText(page.locator(TOOLBAR_END), /Export CSV|Exporting/);
    const revBefore = listGets('/google-reviews').length;
    gate = deferred(); state.holdList = gate;
    await revExport.evaluate((button) => { button.click(); button.click(); });
    await page.waitForFunction((end) => [...document.querySelectorAll(`${end} button[aria-busy="true"]`)].some((b) => b.textContent.includes('Exporting')), TOOLBAR_END);
    state.holdList = null; gate.resolve();
    await page.getByText(`${unassignedRows.length} rows downloaded.`).waitFor();
    await page.waitForTimeout(600);
    const revExportCalls = listGets('/google-reviews').slice(revBefore);
    assert.equal(revExportCalls.length, 1, `unassigned export must be one page request, got ${revExportCalls.length}`);
    assert.equal(new URLSearchParams(revExportCalls[0].search).get('unassigned'), '1', 'export must pass the unassigned filter');
    await page.reload();
    await page.waitForFunction((expected) => document.querySelectorAll('section#gr-list .ax-list-card:not(.ax-list-empty)').length === expected, unassignedRows.length);
    assert.equal((await assignmentFilter().innerText()).trim(), 'Unassigned only', 'unassigned filter must survive reload');
    report.checks.push({ unassignedFilterAppliedAndInUrl: 'pass', reviewsExportPassesUnassigned: 'pass', reviewsDoubleClickExportOneSequence: 'pass' });

    // Admin assign: radiogroup scope with arrow keys, unchanged Save disabled, unassign saves without confirm.
    resetState();
    await page.goto(`${base}/google-reviews`);
    await revRegister.getByText('Synthetic Reviewer 2', { exact: true }).waitFor();
    const reviewer2 = cardFor('section#gr-list', 'Synthetic Reviewer 2');
    await openCard(reviewer2);
    await reviewer2.getByRole('button', { name: 'Change RSO', exact: true }).click();
    let assignDrawer = page.getByRole('dialog', { name: 'Assign RSO' });
    const scope = assignDrawer.getByRole('radiogroup', { name: 'RSO list scope' });
    const radios = scope.getByRole('radio');
    assert.equal(await radios.count(), 2);
    assert.equal(await radios.nth(0).getAttribute('aria-checked'), 'true');
    assert.equal(await assignDrawer.locator('[role="tablist"]').count(), 0);
    await radios.nth(0).focus();
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'radio'
        && document.activeElement.getAttribute('aria-checked') === 'true'
        && document.activeElement.textContent.includes('All showrooms'));
    let saveButton = assignDrawer.getByRole('button', { name: 'Save', exact: true });
    assert.equal(await saveButton.isDisabled(), true, 'unchanged mapping must not be savable');
    const assignPicker = () => assignDrawer.getByRole('combobox', { name: /^RSO \(employee\)/ });
    await assignDrawer.locator('[role="combobox"][aria-label^="RSO (employee)"]:not([disabled])').waitFor();
    await assignPicker().click();
    await page.getByRole('option', { name: '— Unassign —' }).click();
    // W9-01: clearing an existing mapping is a reassignment and needs a reason.
    assert.equal(await saveButton.isDisabled(), true, 'a reassignment cannot save without a reason');
    await assignDrawer.locator('#gr-assign-reason').fill('Synthetic reassignment');
    assert.equal(await saveButton.isDisabled(), false);
    await saveButton.click();
    await assignDrawer.waitFor({ state: 'hidden' });
    assert.equal(await page.getByRole('alertdialog').count(), 0, 'admin save must not ask for a one-time confirm');
    assert.deepEqual(report.writes.at(-1).body, { empCode: '', reason: 'Synthetic reassignment' });
    report.checks.push({ assignScopeRadiogroup: 'pass', adminUnassignWithoutConfirm: 'pass' });

    // Phones: filter sheet, 44px edit target, cards with dates, the opened card shows the full comment and reply.
    await page.setViewportSize({ width: 390, height: 844 });
    resetState();
    await page.goto(`${base}/google-reviews`);
    const revCards = page.locator('section#gr-list .ax-list-card:not(.ax-list-empty)');
    await revCards.first().waitFor();
    /* Below 600px the register's filters open from its own Filters button
       (the page's first toolbar, the dates, owns the floating one). */
    await revRegister.getByRole('button', { name: /^Filters/ }).click();
    const filterDrawer = page.getByRole('dialog', { name: 'Filters', exact: true });
    await filterDrawer.locator('.ax-field-label', { hasText: 'Rating' }).waitFor();
    assert.equal(await filterDrawer.getByRole('combobox', { name: 'Assignment', exact: true }).count(), 1, 'the unassigned filter is in the phone sheet');
    await filterDrawer.getByRole('button', { name: 'Done', exact: true }).click();
    await filterDrawer.waitFor({ state: 'hidden' });
    const firstReview = revCards.first();
    await openCard(firstReview);
    const editBox = await firstReview.getByRole('button', { name: /^(Change|Assign) RSO$/ }).first().boundingBox();
    /* Recorded here and asserted at the end, so the rest of the fixture still runs. */
    if (!(editBox && editBox.height >= 43.5 && editBox.width >= 43.5)) report.appFindings.push(`reviews 390: edit target below 44px: ${JSON.stringify(editBox)}`);
    await noOverflow('reviews 390');
    report.checks.push({ reviewsPhoneFilterSheet: 'pass', editTarget44px: editBox });

    await page.setViewportSize({ width: 360, height: 800 });
    await page.reload();
    await revCards.first().waitFor();
    assert.equal(await revCards.count(), 50);
    (await revCards.locator('.ax-list-head').allInnerTexts()).forEach((text, index) => assert.match(text, /\d{2}-Sep-2026/, `review card ${index} has no date`));
    const reviewer1 = cardFor('section#gr-list', 'Synthetic Reviewer 1');
    await openCard(reviewer1);
    const detail = reviewer1.locator('.ax-list-body');
    assert.ok(await detail.getByText(/END-OF-COMMENT/).first().isVisible(), 'the opened card shows the full comment');
    assert.ok(await detail.getByText(/END-OF-REPLY/).first().isVisible(), 'the opened card shows the full reply');
    await noOverflow('reviews 360 details');
    report.checks.push({ reviewsPhoneCardsShowDate: 'pass', detailsShowFullCommentAndReply: 'pass' });

    // Manager: Save disabled until an RSO is picked, option-load retry, one-time confirm.
    await openSession(manager);
    await page.setViewportSize({ width: 1440, height: 900 });
    resetState(); state.rsoOptions = 'error';
    await page.goto(`${base}/google-reviews`);
    // Locators are bound to a page: rebuild them for the manager session.
    const managerRegister = page.locator('section#gr-list');
    await managerRegister.getByText('Synthetic Reviewer 1', { exact: true }).waitFor();
    const managerReview = cardFor('section#gr-list', 'Synthetic Reviewer 1');
    await openCard(managerReview);
    await managerReview.getByRole('button', { name: 'Assign RSO', exact: true }).click();
    assignDrawer = page.getByRole('dialog', { name: 'Assign RSO' });
    await assignDrawer.getByText('RSO list unavailable').waitFor();
    await assignDrawer.getByText('Could not load RSOs', { exact: true }).waitFor();
    assert.equal(await assignDrawer.getByRole('radiogroup').count(), 0);
    saveButton = assignDrawer.getByRole('button', { name: 'Save', exact: true });
    assert.equal(await saveButton.isDisabled(), true);
    state.rsoOptions = 'ok';
    await assignDrawer.getByRole('button', { name: 'Try again' }).click();
    await assignDrawer.locator('[role="combobox"][aria-label^="RSO (employee)"]:not([disabled])').waitFor();
    assert.equal(await saveButton.isDisabled(), true, 'manager Save must stay disabled until an RSO is picked');
    await assignDrawer.getByRole('combobox', { name: /^RSO \(employee\)/ }).click();
    await page.getByRole('option', { name: '90001 — Synthetic Agent A' }).waitFor();
    assert.equal(await page.getByRole('option', { name: '— Unassign —' }).count(), 0);
    await page.getByRole('option', { name: '90001 — Synthetic Agent A' }).click();
    assert.equal(await saveButton.isDisabled(), false);
    const writesBeforeConfirm = report.writes.length;
    await saveButton.click();
    const confirm = page.getByRole('alertdialog', { name: 'Map this review to Synthetic Agent A?' });
    await confirm.waitFor();
    assert.equal(report.writes.length, writesBeforeConfirm, 'a one-time mapping must not save before confirmation');
    await confirm.getByRole('button', { name: 'Map RSO' }).click();
    await assignDrawer.waitFor({ state: 'hidden' });
    assert.deepEqual(report.writes.at(-1).body, { empCode: '90001' });
    report.checks.push({ managerSaveDisabledUntilPicked: 'pass', rsoOptionsRetry: 'pass', managerOneTimeConfirm: 'pass' });

    // Phone layout (owner screenshot 24-Sep-2026, Customer References at 430):
    // the wordmark was cut, the range chips and Add / Upload / Export ran off
    // the edge, the KPI cards filled the first screen. The probe holds both
    // registers at 360 / 390 / 430 on a touch screen: no sideways scroll, no
    // control past the edge, one top edge and height per control line, equal
    // tiles, nothing pinned over the last control, 44px targets.
    await openSession(admin);
    report.phoneLayout = [];
    for (const [route, register, firstRow] of [
        ['/customer-references', 'section#cref-list', 'Synthetic Customer 1'],
        ['/google-reviews', 'section#gr-list', 'Synthetic Reviewer 1'],
    ]) {
        await sweepPhoneLayout(page, route, {
            results: report.phoneLayout,
            open: async () => {
                resetState();
                await page.goto(`${base}${route}`);
                await page.locator(register).getByText(firstRow, { exact: true }).first().waitFor();
                await page.locator('.ax-field-grid[aria-label] .ax-stat').nth(3).waitFor();
            },
        });
    }
    report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });

    // Responsive sweep: both registers render without page overflow at every width.
    for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        resetState();
        for (const [route, register, firstRow] of [
            ['/customer-references', 'section#cref-list', 'Synthetic Customer 1'],
            ['/google-reviews', 'section#gr-list', 'Synthetic Reviewer 1'],
        ]) {
            await page.goto(`${base}${route}`);
            await page.locator(register).getByText(firstRow, { exact: true }).first().waitFor();
            await page.locator('.ax-field-grid[aria-label] .ax-stat').nth(3).waitFor();
            await noOverflow(`${route} ${width}`);
            if (evidenceDir && [360, 1440].includes(width)) {
                await fs.mkdir(evidenceDir, { recursive: true });
                await page.screenshot({ path: path.join(evidenceDir, `crm-registers${route.replace(/\//g, '-')}-${width}.png`), fullPage: true });
            }
        }
        report.checks.push({ width, responsiveSweep: 'pass' });
    }

    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.appFindings, [], 'every phone action is a 44px touch target');
    assert.deepEqual(report.blockedExternal, []);
    assert.deepEqual(report.unexpectedWrites, [], 'only the ticket POST and the writes under test are allowed');
    report.liveEvents = { ...liveEventsStats };
} catch (error) {
    report.failure = error.message;
    if (page) {
        report.failureUrl = page.url();
        report.failureBody = (await page.locator('body').innerText().catch(() => 'Unavailable')).slice(0, 4000);
        if (evidenceDir) {
            await fs.mkdir(evidenceDir, { recursive: true });
            await page.screenshot({ path: path.join(evidenceDir, 'crm-registers-failure.png'), fullPage: true }).catch(() => {});
        }
    }
    throw error;
} finally {
    state.holdOverview?.resolve?.();
    state.holdList?.resolve?.();
    if (evidenceDir) {
        await fs.mkdir(evidenceDir, { recursive: true });
        await fs.writeFile(path.join(evidenceDir, 'crm-registers-browser.json'), JSON.stringify(report, null, 2));
    }
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors, writes: report.writes.length, unexpectedWrites: report.unexpectedWrites, liveEvents: report.liveEvents }, null, 2));
