/* W5-08 — Daily Stock Ledger browser fixture.
 *
 * Every /api call is intercepted with synthetic data; nothing reaches a
 * backend. Run from the repository root against a local Vite server:
 *   SUNAAR_QA_BASE=http://127.0.0.1:5287 node web/test/daily-ledger.browser.mjs
 * SUNAAR_QA_EVIDENCE_DIR (default: the canonical evidence folder) receives the
 * JSON report and screenshots.
 *
 * Covers: static source guards (no raw controls/hex/fetch in the page, no
 * .ledger- selectors in stock-pages.css, a tokenised daily-ledger.css);
 * first-load skeleton with no brand loader; computed_at in
 * IST; missing figures shown as "No data" while explicit zeros stay 0;
 * absent category reads No data; unavailable anomaly check; filter-aware TOTAL
 * label; single category cell under a category filter; verified inward drill;
 * filtered export fired once on a double click; stale-refresh note; per-row
 * review failure; a 500 as one friendly inline alert with no toast and a
 * working Retry; the unverified fallback labels; a 401 redirect to sign-in;
 * and the phone Filters sheet, 44px targets and no horizontal overflow at
 * 360/390/430/768/1024/1280/1440/1920. Roster coverage (W5-08 / U096): a
 * roster showroom missing from the build gets the "Built for X of Y
 * showrooms · missing" notice above the totals, a "No data for this date"
 * row (never zeros) and a "no data" dropdown entry, at 360 and 1440; picking
 * it shows the "No data for this date" state.
 * OB-13 (owner decision 20-Sep-2026): a CLOSED showroom keeps its historical
 * ledger rows, so for a PAST date the Showroom dropdown offers it labelled
 * "<code> - <name> - Closed showroom" and its rows stay reachable; for today
 * or a future date it is not offered at all, and a closed showroom left
 * selected falls back to All showrooms instead of leaving a dangling chip.
 * A closed showroom never gains ordering scope (the server reads the roster). U095: the showroom
 * heads are disclosure buttons (aria-controls) whose aria-expanded toggles.
 * Restored 25-Sep-2026 (owner: "sab wapas lao, naye design me"): the
 * "Unexplained out" tile between Outflows and Closing (LED-03), each
 * showroom's Total / Category total with "partial" coverage (LED-02) and its
 * per-category In / Out movement lines with the unexplained out in the
 * danger tone (LED-01), also on an opened card at phone widths.
 * Writes: only POST
 * /api/events/ticket (the realtime stream) and the page's own anomaly-review
 * are answered; any other write fails the run. */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { assertPhoneLayout, PHONE_WIDTHS } from './helpers/mobile-probe.mjs';
import { DIALOG_CHECKS, settleAnimations } from './helpers/phone-touch.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'daily-ledger-failure.png');
const widths = [360, 390, 430, 768, 1024, 1280, 1440, 1920];
const report = { fixtureOnly: true, checks: [], viewports: [], measurements: {}, errors: [], phoneLayout: [] };
const check = (name) => report.checks.push(name);

/* ─── Static source guards ─────────────────────────────────────────── */
const source = (file) => fs.readFile(path.resolve(file), 'utf8');
const pageSource = await source('web/src/pages/stock/DailyLedgerDashboard.jsx');
assert.match(pageSource, /from '..\/..\/anvatrix\//, 'The ledger page is on the Anvatrix layer.');
assert.match(pageSource, /RecordList|FieldGrid|Pager|Stat/, 'The ledger page uses Anvatrix list / field / pager / stat.');
assert.doesNotMatch(pageSource, /AppDataTable|AppFilterBar|KpiCard/, 'The ledger page no longer uses the old collection components.');
assert.doesNotMatch(pageSource, /\bfetch\(|localStorage|BrandLoader|window\.confirm/, 'The ledger page uses the shared api client and no brand loader.');
assert.doesNotMatch(pageSource, /daily-ledger\.css|stock-pages\.css/, 'The ledger page does not import the retired ledger stylesheets.');
const anomalies = await source('web/src/pages/stock/ledger/LedgerAnomaliesCard.jsx');
assert.match(anomalies, /from '..\/..\/..\/anvatrix\//, 'Anomalies card is on Anvatrix.');
assert.doesNotMatch(anomalies, /DisclosureButton|AppButton|framer-motion/, 'Anomalies card dropped the old disclosure / AppButton / motion stack.');
check('static: Anvatrix ledger + anomalies; no AppDataTable; no daily-ledger.css');

/* ─── Synthetic API ────────────────────────────────────────────────── */
const DATE = '2026-09-13';
const COMPUTED = '2026-09-13T19:05:00.000Z';          // 14-Sep-2026 00:35 IST
const COMPUTED_IST = '14-Sep-2026 00:35 IST';
const user = { id: 999961, account_type: 'admin', role: 'super_admin', branch_ids: [], full_name: 'Ledger QA' };
const CATS = ['gold-plain', 'diamond-jewellery', 'pjws', 'others'];
const BRANCHES = [
    { _branch_id: 1, branch_code: 'A01', branch_name: 'Alpha', cats: CATS },
    { _branch_id: 2, branch_code: 'B02', branch_name: 'Beta', cats: ['gold-plain', 'diamond-jewellery', 'others'] },
    { _branch_id: 3, branch_code: 'C03', branch_name: 'Gamma', cats: CATS },
];

let ledgerMode = 'ok';          // ok | hold | fail500 | unauth401
let anomalyMode = 'missing';    // missing | issues
let coverageMode = 'complete';  // complete | missing (D04 is on the roster, open, and the build missed it)
/* OB-13: E05 is CLOSED (core.branches.is_active = FALSE). The server offers it
   in branch_options only for a date already past, carrying closed: true; for
   today or later it is left out entirely. */
let closedMode = false;
const CLOSED_BRANCH = { _branch_id: 5, branch_code: 'E05', branch_name: 'Epsilon', cats: ['gold-plain'] };
/* Today in IST, exactly as the page computes it, so "past" means the same on
   both sides of the fixture whatever day this runs on. */
const istToday = () => {
    const ist = new Date(Date.now() + (5 * 60 + 30) * 60 * 1000);
    return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}-${String(ist.getUTCDate()).padStart(2, '0')}`;
};
const closedOffered = (date) => closedMode && String(date) < istToday();
const MISSING_ROSTER = [{ id: 4, code: 'D04', name: 'Delta' }];
const unexpectedWrites = [];
let verification = true;
let releaseHold = () => {};
let holdPromise = Promise.resolve();
const ledgerReads = [];
const exportReads = [];
const eventReads = [];

const categoryRow = (slug, index) => ({
    main_category: slug,
    open_pcs: 10 + index, close_pcs: 11 + index,
    new_arrival_pcs: 3,
    verified_inward_pcs: verification ? 2 : null,
    unverified_arrival_pcs: verification ? 1 : null,
    transfer_in_pcs: 0, customer_return_pcs: 1, sale_pcs: 2, transfer_out_pcs: 0, unknown_out_pcs: 1,
    open_net_weight: 5, close_net_weight: 6, close_carat: 0.5, recon_status: 'OK',
});

const ledgerBody = (url) => {
    const branchId = Number(url.searchParams.get('branchId')) || null;
    const mainCategory = url.searchParams.get('mainCategory') || null;
    const q = (url.searchParams.get('q') || '').toLowerCase();
    /* A closed showroom keeps its historical rows, so it is in the register
       for a past date exactly like any other showroom with rows. */
    const dated = closedOffered(url.searchParams.get('date')) ? [...BRANCHES, CLOSED_BRANCH] : BRANCHES;
    const all = dated.filter((b) => !branchId || b._branch_id === branchId).map((b, i) => ({
        _branch_id: b._branch_id, branch_code: b.branch_code, branch_name: b.branch_name,
        open_pcs: 40, close_pcs: 44, open_net_weight: 20, close_net_weight: 24,
        recon_status: i === 1 ? 'WARN' : 'OK',
        categories: b.cats.filter((slug) => !mainCategory || slug === mainCategory).map(categoryRow),
    }));
    /* The server lists each expected roster showroom the build missed as a
       no_data register entry with no figures, sorted in by code. */
    const missing = (coverageMode === 'missing' ? MISSING_ROSTER : []).filter((m) => !branchId || m.id === branchId);
    const register = [...all, ...missing.map((m) => ({
        _branch_id: m.id, branch_code: m.code, branch_name: m.name, no_data: true, categories: [],
    }))];
    const matching = q ? register.filter((b) => `${b.branch_code} ${b.branch_name}`.toLowerCase().includes(q)) : register;
    /* new_arrival_pcs, sale_pcs and customer_return_weight are deliberately
       absent; transfer_in_pcs is an explicit zero. */
    const totals = {
        open_pcs: 120, close_pcs: 132, open_net_weight: 60, close_net_weight: 72.5,
        transfer_in_pcs: 0, transfer_in_weight: 0, customer_return_pcs: 3,
        transfer_out_pcs: 0, transfer_out_weight: 0, unknown_out_pcs: 3, unknown_out_weight: 1.25,
        new_arrival_weight: 9, sale_weight: 3,
        verified_inward_pcs: verification ? 6 : null, verified_inward_weight: verification ? 5 : null,
        unverified_arrival_pcs: verification ? 3 : null, unverified_arrival_weight: verification ? 4 : null,
        recon_status: 'WARN', recon_failures_count: 0,
    };
    const anomalies = anomalyMode === 'issues'
        ? {
            unknown_out_pcs: 1, unknown_out_weight: 1.25, same_day_churn_pcs: 0, same_day_churn_value: 0,
            orphan_sale_pcs: 0, recon_failures_count: 0, arrival_verification_conflicts: 1,
            unknown_out_items: [{ tag_id: 'TAGX1', branch_name: 'Alpha', value: 12345 }],
            same_day_churn_items: [], orphan_sale_items: [],
        }
        : {};
    return {
        date: url.searchParams.get('date'), page: 1, perPage: 15, total: matching.length, pages: 1,
        branch_total: all.length, filters: { branchId, mainCategory, q: q || null }, totals,
        receipt_verification: { available: verification, basis: 'synthetic' },
        branches: matching,
        branch_options: branchOptions(url.searchParams.get('date')),
        coverage: coverageOf(branchId),
        anomalies, computed_at: COMPUTED,
    };
};

/* Every showroom with rows for the date plus the missing roster showroom,
   whatever the filters (as the server sends them). Every entry carries the
   OB-13 `closed` flag, as ledger.controller.js does. */
const branchOptions = (date) => [
    ...BRANCHES.map(({ _branch_id, branch_code, branch_name }) => ({ _branch_id, branch_code, branch_name, no_data: false, closed: false })),
    ...(closedOffered(date) ? [{ _branch_id: CLOSED_BRANCH._branch_id, branch_code: CLOSED_BRANCH.branch_code,
        branch_name: CLOSED_BRANCH.branch_name, no_data: false, closed: true }] : []),
    ...(coverageMode === 'missing' ? MISSING_ROSTER : []).map((m) => ({ _branch_id: m.id, branch_code: m.code, branch_name: m.name, no_data: true, closed: false })),
];
const coverageOf = (branchId) => {
    const expected = [...BRANCHES.map((b) => b._branch_id), ...(coverageMode === 'missing' ? MISSING_ROSTER.map((m) => m.id) : [])]
        .filter((id) => !branchId || id === branchId);
    const missing = (coverageMode === 'missing' ? MISSING_ROSTER : []).filter((m) => !branchId || m.id === branchId);
    return {
        eligibleShowrooms: expected.length, coveredShowrooms: expected.length - missing.length,
        missingShowrooms: missing, complete: missing.length === 0, basis: 'synthetic',
    };
};

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
try {
    await fs.mkdir(output, { recursive: true });
    /* Phones are touch devices: the anvatrix layer sizes controls to 44px for a
       coarse pointer, so widths under 768 run in a hasTouch / isMobile context. */
    const makeContext = async (phone) => {
        const ctx = await browser.newContext({ acceptDownloads: true, reducedMotion: 'reduce', hasTouch: phone, isMobile: phone });
        await ctx.addInitScript((qaUser) => {
            if (location.pathname === '/login') return;
            localStorage.setItem('sunaar.token', 'isolated-ledger-fixture');
            localStorage.setItem('sunaar.user', JSON.stringify(qaUser));
        }, user);
        await ctx.route('**/*', async (route) => {
            const req = route.request();
            const url = new URL(req.url());
            if (!url.pathname.startsWith('/api/')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
            if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user } });
            /* The one write a read-only page makes: the realtime stream ticket. */
            const live = answerLiveEvents(route);
            if (live) return live;
            if (req.method() !== 'GET' && url.pathname !== '/api/stock/daily-ledger/anomaly-review') {
                unexpectedWrites.push(`${req.method()} ${url.pathname}`);
                return route.fulfill({ status: 500, json: { message: 'Unexpected write in the ledger fixture.' } });
            }
            if (url.pathname === '/api/stock/daily-ledger') {
                ledgerReads.push(url.search);
                if (ledgerMode === 'hold') await holdPromise;
                if (ledgerMode === 'fail500') return route.fulfill({ status: 500, json: { message: 'Could not load ledger.' } });
                if (ledgerMode === 'unauth401') return route.fulfill({ status: 401, json: { message: 'Session expired.' } });
                /* The missing roster showroom picked on its own: a built date with
                   no rows for it, and the body names it as missing. */
                if (coverageMode === 'missing' && url.searchParams.get('branchId') === '4') {
                    return route.fulfill({ status: 404, json: {
                        error: 'No ledger rows match the showroom or category filter for this date', date: url.searchParams.get('date'),
                        ledger_built: true, filters: { branchId: 4, mainCategory: url.searchParams.get('mainCategory') },
                        coverage: coverageOf(4), branch_options: branchOptions(url.searchParams.get('date')),
                    } });
                }
                if (ledgerMode === 'filtered404' && (url.searchParams.get('branchId') || url.searchParams.get('mainCategory'))) {
                    return route.fulfill({ status: 404, json: {
                        error: 'No ledger rows match the showroom or category filter for this date', date: url.searchParams.get('date'),
                        ledger_built: true, filters: { branchId: null, mainCategory: url.searchParams.get('mainCategory') },
                    } });
                }
                return route.fulfill({ json: ledgerBody(url) });
            }
            if (url.pathname === '/api/stock/daily-ledger/events') {
                eventReads.push(url.search);
                return route.fulfill({ json: {
                    date: DATE, eventType: url.searchParams.get('eventType'), available: true, rowCount: 2,
                    rows: [
                        { _tag_id: 'T1', to_branch_id: 1, to_branch_code: 'A01', to_branch_name: 'Alpha', main_category: 'gold-plain', receipt_reference: 'RCPT-1', proof_snapshot_date: '2026-09-15', net_weight: 1 },
                        { _tag_id: 'T2', to_branch_id: 1, to_branch_code: 'A01', to_branch_name: 'Alpha', main_category: 'gold-plain', receipt_reference: 'RCPT-2', proof_snapshot_date: DATE, net_weight: 2 },
                    ],
                } });
            }
            if (url.pathname === '/api/stock/daily-ledger/export.xlsx') {
                exportReads.push(url.search);
                await new Promise((resolve) => setTimeout(resolve, 400));
                return route.fulfill({ status: 200, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: Buffer.from('synthetic-xlsx') });
            }
            if (url.pathname === '/api/stock/daily-ledger/anomaly-review') {
                return route.fulfill({ status: 500, json: { message: 'Could not save review.' } });
            }
            return route.fulfill({ json: { data: [], rows: [], resources: [], pagination: { page: 1, pages: 1, total: 0, perPage: 15 } } });
        });
        return ctx;
    };
    const context = await makeContext(false);
    let touchContext = null;

    const freshPage = async (viewport = { width: 1440, height: 1000 }) => {
        if (page) await page.close();
        const phone = viewport.width < 768;
        if (phone && !touchContext) touchContext = await makeContext(true);
        page = await (phone ? touchContext : context).newPage();
        page.setDefaultTimeout(30000);
        await page.setViewportSize(viewport);
        page.on('pageerror', (error) => report.errors.push(error.message));
        page.on('console', (message) => {
            if (message.type() === 'error' && /same key|unique.*key/i.test(message.text())) report.errors.push(message.text());
        });
    };
    const open = async () => {
        await page.goto(`${base}/stock/daily-ledger?date=${DATE}`, { waitUntil: 'domcontentloaded' });
    };
    /* Anvatrix layer: Stat totals, RecordList cards (title / meta / figure /
       facts), Tools filters (a Filters sheet on phones) and Banners. */
    const ledgerPage = () => page.locator('.daily-ledger-page');
    const toasts = () => page.locator('.t-toast').count();
    const tools = () => ledgerPage().getByRole('group', { name: 'Ledger filters' });
    const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const statOf = (label) => ledgerPage().locator('.ax-stat').filter({ has: page.locator('.ax-stat-eyebrow', { hasText: new RegExp(`^${escapeRe(label)}$`) }) });
    const statValue = async (label) => (await statOf(label).locator('.ax-stat-value').innerText()).trim();
    const cardIn = (section, title) => ledgerPage().locator(`${section} .ax-list-card`)
        .filter({ has: page.locator('.ax-list-title', { hasText: new RegExp(`^${escapeRe(title)}$`) }) });
    const flowCard = (title) => cardIn('#stx-flows', title);
    const branchCard = (title) => cardIn('#stx-ledger-branches', title);
    const factsOf = (card) => card.evaluate((node) => Object.fromEntries([...node.querySelectorAll('.ax-list-facts > div')]
        .map((fact) => [fact.querySelector('.ax-list-fact-k').textContent.trim(), fact.querySelector('.ax-list-fact-v').textContent.trim()])));
    const figureOf = async (card) => (await card.locator('.ax-list-figure').innerText()).trim();
    const metaOf = async (card) => (await card.locator('.ax-list-meta').first().innerText()).trim();
    const BRANCH_FACTS = ['Type', 'Open', 'Close', 'Close weight', 'Total', 'Category total'];
    /* LED-01: each showroom card's detail lists, per visible category, its
       In and Out movement lines ("<Category> movement" → [in, out]). */
    const movementOf = (card) => card.evaluate((node) => Object.fromEntries([...node.querySelectorAll('.ax-list-detail [data-ledger-category]')]
        .map((group) => [group.querySelector('.ax-list-fact-k').textContent.trim(),
            [...group.querySelectorAll('.ax-list-fact-v')].map((line) => line.textContent.trim())])));
    const IN_VERIFIED = 'In +4: verified inward +2 · unverified arrivals +1 · transfers in 0 · customer returns +1';
    const OUT_LINE = 'Out −3: sales −2 · transfers out 0 · unexplained out −1';
    const categoryFacts = async (card) => Object.entries(await factsOf(card)).filter(([key]) => !BRANCH_FACTS.includes(key));
    /* The TOTAL line under the showroom list names what its figures answer. */
    const totalLine = () => ledgerPage().locator('#stx-ledger-branches p.ax-muted').filter({ hasText: /^TOTAL · / });
    const totalLabel = async () => (await totalLine().innerText()).match(/^TOTAL · (.*?): open/)?.[1] ?? null;
    const waitForTotal = (label) => page.waitForFunction((expected) => [...document.querySelectorAll('.daily-ledger-page #stx-ledger-branches p.ax-muted')]
        .some((node) => node.textContent.match(/^TOTAL · (.*?): open/)?.[1] === expected), label);
    const waitForLedger = (predicate) => page.waitForResponse((response) => response.url().includes('/api/stock/daily-ledger?') && predicate(new URL(response.url())));
    /* Accessibility rules the new UI breaks are recorded here and asserted at
       the end, so the rest of the fixture still runs and reports. */
    const a11yFindings = [];
    report.a11yFindings = a11yFindings;

    /* ─── 1. First load: skeleton, never invented figures ───────────── */
    await freshPage();
    ledgerMode = 'hold';
    holdPromise = new Promise((resolve) => { releaseHold = resolve; });
    await open();
    await ledgerPage().locator('.ax-skel-group').first().waitFor();
    assert.ok(await ledgerPage().locator('.ax-skel-group').count() >= 3, 'Totals, movement and showroom skeletons while the ledger loads.');
    assert.equal(await ledgerPage().locator('.ax-stat').count(), 0, 'No figures before the ledger answers.');
    assert.equal(await page.locator('.brand-loader').count(), 0, 'No brand loader while the ledger loads.');
    // Retired: pre-batch-18 design (5 KPI / 5 row / 7 flow skeleton counts and the 8px KPI/movement height-stability measurement).
    ledgerMode = 'ok';
    releaseHold();
    await flowCard('Verified inward').waitFor();
    check('first load renders skeletons (no brand loader) and no figures until the ledger answers');

    /* ─── 2. Freshness, honest figures, labels ──────────────────────── */
    await ledgerPage().getByText(`Ledger computed ${COMPUTED_IST}`, { exact: true }).waitFor();
    assert.equal(await statValue('Inflows'), 'No data', 'new_arrival_pcs is absent: Inflows cannot be summed.');
    assert.equal(await statValue('Outflows'), 'No data', 'sale_pcs is absent: Outflows cannot be summed.');
    assert.equal(await statValue('Opening pcs'), '120');
    assert.equal(await statValue('Closing pcs'), '132');
    // An explicit zero stays 0, a missing figure reads No data.
    assert.equal((await statOf('Outflows').locator('.ax-stat-foot').innerText()).trim(), 'sales No data · transfers out 0 · unexplained 3');
    /* LED-03 (restored 25-Sep-2026): "Unexplained out" is its own tile again,
       between Outflows and Closing, with its weight. */
    assert.deepEqual(await ledgerPage().locator('.ax-field-grid .ax-stat-eyebrow').allInnerTexts().then((labels) => labels.map((label) => label.trim().toLowerCase())),
        ['opening pcs', 'inflows', 'outflows', 'unexplained out', 'closing pcs'], 'Five totals, Unexplained out between Outflows and Closing.');
    assert.equal(await statValue('Unexplained out'), '3');
    assert.equal((await statOf('Unexplained out').locator('.ax-stat-foot').innerText()).trim(), '1.25 g · adjustment candidates');
    // Retired: pre-batch-18 design (the KPI title tooltip 'Not reported by the ledger for this date'); the value itself reads No data.
    assert.equal((await factsOf(flowCard('Transfers in'))).Pieces, '0', 'An explicit zero stays 0.');
    assert.equal(await figureOf(flowCard('Transfers in')), '+0');
    assert.equal(await figureOf(flowCard('Sales')), 'No data', 'Missing sale pieces are not 0.');
    assert.equal((await factsOf(flowCard('Sales'))).Pieces, 'No data');
    assert.deepEqual(await factsOf(flowCard('Customer returns')), { Pieces: '3', Weight: 'No data' }, 'Missing return weight is not 0 g.');
    assert.equal(await figureOf(flowCard('Verified inward')), '+6');
    assert.equal(await figureOf(flowCard('Unverified arrivals')), '+3');
    assert.doesNotMatch(await metaOf(flowCard('Unverified arrivals')), /Verification mismatch/, 'No mismatch flag without a reported conflict.');
    assert.match(await metaOf(flowCard('Unexplained out (adjustment candidate)')), /Review$/, 'The unexplained-out row is flagged for review.');
    // Retired: pre-batch-18 design (flow dot colours rgb(23,99,68) / rgb(135,87,0) / rgb(166,50,41) and the .ledger-flow--risk class).
    await ledgerPage().getByText('Anomaly check unavailable for 13-Sep-2026', { exact: true }).waitFor();
    assert.ok(!(await ledgerPage().innerText()).includes('reconciled cleanly'), 'Missing anomaly counts never read as a clean day.');
    assert.equal(await totalLabel(), 'All branches');
    assert.equal(await ledgerPage().getByText('Roster coverage', { exact: true }).count(), 0, 'A complete build shows no coverage notice.');
    assert.equal(await ledgerPage().getByText('No data for this date', { exact: true }).count(), 0);
    // Retired: pre-batch-18 design (Oswald branch-code chip without a gradient).
    /* U095: every showroom head is a disclosure button naming the body it opens. */
    const branchHeads = await ledgerPage().locator('#stx-ledger-branches button.ax-list-head').evaluateAll((nodes) => nodes.map((node) => ({
        text: node.textContent.trim().slice(0, 20), type: node.getAttribute('type'),
        expanded: node.getAttribute('aria-expanded'), controls: node.getAttribute('aria-controls'),
        controlled: Boolean(node.getAttribute('aria-controls') && document.getElementById(node.getAttribute('aria-controls'))),
    })));
    report.measurements.branchHeads = branchHeads;
    assert.equal(branchHeads.length, 3, `One button head per showroom row: ${JSON.stringify(branchHeads)}`);
    assert.ok(branchHeads.every((head) => head.type === 'button' && head.expanded === 'false' && head.controlled),
        `Showroom heads carry type=button, aria-expanded=false and an aria-controls that exists: ${JSON.stringify(branchHeads)}`);
    // Retired: pre-batch-18 design (the collapsible anomalies DisclosureButton); the anomalies Banner and rows are always shown.
    const beta = branchCard('Beta');
    const betaHead = beta.locator('button.ax-list-head');
    await betaHead.click();
    assert.equal(await betaHead.getAttribute('aria-expanded'), 'true', 'Opening a showroom row sets aria-expanded=true.');
    assert.equal(await beta.getAttribute('data-open'), 'true');
    /* Beta has no PJWS rows: its PJWS cell reads No data, never a gap or 0. */
    assert.deepEqual((await categoryFacts(beta)).map(([key]) => key), ['Gold Plain', 'Diamond', 'PJWS', 'Others'], 'Every category has a cell.');
    assert.equal((await factsOf(beta)).PJWS, 'No data', 'The absent category reads No data.');
    /* LED-02: the showroom total adds only the categories it has and says so. */
    assert.equal((await factsOf(beta)).Total, 'open 33 → close 36 pcs · +12 in · −9 out · partial: 3 of 4 categories complete');
    /* LED-01: each category's in / out flows; the missing one reads No data. */
    await beta.getByRole('group', { name: 'B02 movement by category' }).waitFor();
    assert.deepEqual(await movementOf(beta), {
        'Gold Plain movement': [IN_VERIFIED, OUT_LINE],
        'Diamond movement': [IN_VERIFIED, OUT_LINE],
        'PJWS movement': ['No data'],
        'Others movement': [IN_VERIFIED, OUT_LINE],
    });
    const unexplained = beta.locator('[data-ledger-category="gold-plain"] [data-flow="unexp"]');
    assert.match(await unexplained.getAttribute('style'), /var\(--danger\)/, 'Unexplained out is in the danger tone.');
    assert.equal(await beta.locator('[data-ledger-category="gold-plain"] [data-flow="sale"]').getAttribute('style'), null, 'Sales are not flagged.');
    const alphaFull = await factsOf(branchCard('Alpha'));
    assert.equal(alphaFull.Total, 'open 46 → close 50 pcs · +16 in · −12 out', 'A showroom with every category is not partial.');
    await betaHead.click();
    assert.equal(await betaHead.getAttribute('aria-expanded'), 'false', 'Closing a showroom row sets aria-expanded=false.');
    await betaHead.click();
    assert.equal(await betaHead.getAttribute('aria-expanded'), 'true');
    assert.equal(await toasts(), 0);
    check('computed_at shown in IST; missing totals read No data with explicit 0 kept; absent category reads No data; anomaly check unavailable');
    check('U095: showroom heads are disclosure buttons (type=button, aria-controls) toggling aria-expanded false → true → false → true');

    /* ─── 3. Verified inward drill ─────────────────────────────────── */
    await Promise.all([
        page.waitForResponse((response) => response.url().includes('/api/stock/daily-ledger/events') && response.url().includes('eventType=verified_inward')),
        ledgerPage().getByRole('button', { name: 'View receipt tags', exact: true }).click(),
    ]);
    const drill = page.getByRole('region', { name: 'Verified inward receipt tags' });
    await drill.getByText('T1', { exact: true }).first().waitFor();
    await drill.getByText('T2', { exact: true }).first().waitFor();
    await drill.getByText('RCPT-1', { exact: true }).first().waitFor();
    check('verified inward drill lists the receipt tags');

    /* ─── 4. Category and showroom filters, TOTAL label, export ─────── */
    await tools().getByRole('combobox', { name: 'Category' }).click();
    await Promise.all([
        waitForLedger((url) => url.searchParams.get('mainCategory') === 'diamond-jewellery'),
        page.getByRole('option', { name: 'Diamond', exact: true }).click(),
    ]);
    await waitForTotal('Filtered total · Diamond');
    await tools().getByRole('combobox', { name: 'Category' }).click();
    assert.equal(await page.getByRole('option', { name: 'Diamond', exact: true }).getAttribute('aria-selected'), 'true', 'The chosen category is selected, not colour-only.');
    await page.keyboard.press('Escape');
    // Retired: pre-batch-18 design (the U071 removable 'Remove Category: Diamond filter' chip); the control itself shows the choice.
    assert.match(await tools().getByRole('combobox', { name: 'Category' }).innerText(), /Diamond/);
    const alpha = branchCard('Alpha');
    await alpha.locator('button.ax-list-head').click();
    assert.deepEqual(await categoryFacts(alpha), [['Diamond', 'open 10 → close 11 · 0.5 ct']], 'A category filter renders only that category cell.');
    assert.equal((await factsOf(alpha))['Category total'], 'open 10 → close 11 pcs · +4 in · −3 out', 'Under a category filter the total is that category alone.');
    assert.deepEqual(await movementOf(alpha), { 'Diamond movement': [IN_VERIFIED, OUT_LINE] }, 'and only its movement is listed.');

    /* Hold the showroom answer: the Diamond-only figures stay on screen, so
       they must keep the Diamond label and read as updating, never borrow the
       A01 label from the control. A MutationObserver records every label the
       TOTAL shows across the whole transition. */
    await page.evaluate(() => {
        const log = [];
        window.__ledgerLabelLog = log;
        const record = () => {
            const line = [...document.querySelectorAll('.daily-ledger-page #stx-ledger-branches p.ax-muted')].find((node) => node.textContent.startsWith('TOTAL · '));
            const text = line ? (line.textContent.match(/^TOTAL · (.*?): open/)?.[1] ?? null) : null;
            const busy = [...document.querySelectorAll('.daily-ledger-page p[role="status"]')].some((node) => node.textContent.startsWith('Updating the ledger'));
            const last = log[log.length - 1];
            if (!last || last.label !== text || last.busy !== busy) log.push({ label: text, busy });
        };
        record();
        window.__ledgerLabelObserver = new MutationObserver(record);
        window.__ledgerLabelObserver.observe(document.querySelector('.daily-ledger-page'), { subtree: true, childList: true, characterData: true });
    });
    ledgerMode = 'hold';
    holdPromise = new Promise((resolve) => { releaseHold = resolve; });
    await tools().getByRole('combobox', { name: 'Showroom' }).click();
    await Promise.all([
        page.waitForRequest((request) => request.url().includes('/api/stock/daily-ledger?') && new URL(request.url()).searchParams.get('branchId') === '1'),
        page.getByRole('option', { name: 'A01 · Alpha', exact: true }).click(),
    ]);
    const updating = ledgerPage().getByRole('status').filter({ hasText: 'Updating the ledger to A01 · Alpha · Diamond.' });
    await updating.waitFor();
    await page.waitForTimeout(400);
    assert.equal(await totalLabel(), 'Filtered total · Diamond', 'Held: the figures keep the label of the answer they came from.');
    // Retired: pre-batch-18 design (.is-updating dimming on the KPI strip and movement table); the page says it is updating instead.
    assert.equal((await ledgerPage().locator('#stx-flows .ax-section-sub').textContent()).trim(), 'Updating to A01 · Alpha · Diamond…',
        'Held: the movement section says which selection is loading.');
    assert.equal((await categoryFacts(alpha)).length, 1, 'Held: the Diamond cell stays the only category cell.');
    ledgerMode = 'ok';
    const landed = waitForLedger((url) => url.searchParams.get('branchId') === '1');
    releaseHold();
    await landed;
    await waitForTotal('Filtered total · A01 · Alpha · Diamond');
    await updating.waitFor({ state: 'detached' });
    const labelLog = await page.evaluate(() => {
        window.__ledgerLabelObserver.disconnect();
        return window.__ledgerLabelLog;
    });
    report.measurements.heldFilterLabels = labelLog;
    assert.ok(labelLog.some((entry) => entry.busy && entry.label === 'Filtered total · Diamond'), `The hold was observed: ${JSON.stringify(labelLog)}`);
    assert.deepEqual(labelLog.filter((entry) => entry.busy && /A01/.test(entry.label || '')), [], `No updating figures carried the new filter's label: ${JSON.stringify(labelLog)}`);
    assert.ok(labelLog.every((entry) => entry.busy || !entry.label || entry.label === 'Filtered total · Diamond' || entry.label === 'Filtered total · A01 · Alpha · Diamond'),
        `Settled labels only ever named a loaded answer: ${JSON.stringify(labelLog)}`);
    assert.notEqual(await totalLabel(), 'All branches');

    const exportIdle = () => page.waitForFunction(() => [...document.querySelectorAll('.daily-ledger-page button')]
        .some((button) => button.textContent.trim() === 'Export XLSX' && !button.disabled));
    const exportButton = ledgerPage().getByRole('button', { name: 'Export XLSX' });
    await exportButton.dblclick();
    await page.waitForResponse((response) => response.url().includes('/export.xlsx'));
    await exportIdle();
    assert.equal(exportReads.length, 1, `Double-click triggers one export: ${JSON.stringify(exportReads)}`);
    await exportButton.evaluate((button) => { button.click(); button.click(); });
    await page.waitForResponse((response) => response.url().includes('/export.xlsx'));
    await exportIdle();
    assert.equal(exportReads.length, 2, `Two synchronous clicks trigger one export: ${JSON.stringify(exportReads)}`);
    const exportParams = new URLSearchParams(exportReads[0]);
    assert.equal(exportParams.get('date'), DATE);
    assert.equal(exportParams.get('branchId'), '1');
    assert.equal(exportParams.get('mainCategory'), 'diamond-jewellery');
    assert.equal(await toasts(), 0);
    check('category and showroom filters drive the request, selection is exposed, the TOTAL label names the filter, one category cell renders, and the export carries date/branchId/mainCategory once per double click');

    /* The unfiltered ledger is still fresh in the query cache, so a reset
       repaints it without a new request. */
    await tools().getByRole('button', { name: 'Reset filters', exact: true }).click();
    await waitForTotal('All branches');
    assert.match(await tools().getByRole('combobox', { name: 'Category' }).innerText(), /All categories/);
    assert.match(await tools().getByRole('combobox', { name: 'Showroom' }).innerText(), /All showrooms/);

    /* A filter that empties a built date is not "no ledger for this date". */
    ledgerMode = 'filtered404';
    await tools().getByRole('combobox', { name: 'Category' }).click();
    await Promise.all([
        waitForLedger((url) => url.searchParams.get('mainCategory') === 'pjws'),
        page.getByRole('option', { name: 'PJWS', exact: true }).click(),
    ]);
    const filteredEmpty = ledgerPage().locator('.ax-empty');
    await filteredEmpty.getByText('No ledger rows for this filter', { exact: true }).waitFor();
    assert.equal((await filteredEmpty.locator('.ax-empty-body').innerText()).trim(), 'No ledger rows for PJWS on 13-Sep-2026.');
    assert.ok(!(await ledgerPage().innerText()).includes('appears after the 00:35 IST build'), 'The unbuilt-date copy is not used for an empty filter.');
    assert.equal(await ledgerPage().locator('[role="alert"]').count(), 0);
    assert.equal(await toasts(), 0);
    ledgerMode = 'ok';
    await filteredEmpty.getByRole('button', { name: 'Reset filters', exact: true }).click();
    await waitForTotal('All branches');
    assert.match(await tools().getByRole('combobox', { name: 'Category' }).innerText(), /All categories/);
    check('a filtered 404 on a built date shows filter-aware empty copy with a Reset action, not the unbuilt-date message');

    /* ─── 5. Background refresh failure keeps data with a stale note ── */
    ledgerMode = 'fail500';
    await ledgerPage().getByRole('button', { name: 'Refresh', exact: true }).click();
    const stale = ledgerPage().getByRole('status').filter({ hasText: 'Refresh failed' });
    await stale.getByText(`Showing data computed at ${COMPUTED_IST}`, { exact: true }).waitFor();
    await branchCard('Gamma').waitFor();
    assert.equal(await toasts(), 0, 'A failed refresh does not toast.');
    ledgerMode = 'ok';
    await stale.getByRole('button', { name: 'Retry' }).click();
    await stale.waitFor({ state: 'detached' });
    check('a failed background refresh keeps the rows with a stale note and Retry clears it');

    /* ─── 6. Failed Mark reviewed shows a per-row alert ─────────────── */
    anomalyMode = 'issues';
    await freshPage();
    await open();
    await ledgerPage().getByText('Anomalies · 13-Sep-2026', { exact: true }).waitFor();
    /* The unverified total is +3, yet a cell conflicts: the flag follows the anomaly count. */
    assert.equal(await figureOf(flowCard('Unverified arrivals')), '+3');
    assert.match(await metaOf(flowCard('Unverified arrivals')), /Verification mismatch$/);
    const tagRow = cardIn('.ax-section', 'TAGX1');
    await tagRow.locator('button.ax-list-head').click();
    await tagRow.getByRole('button', { name: 'Mark reviewed', exact: true }).click();
    await tagRow.getByRole('alert').filter({ hasText: 'Could not mark reviewed. Try again.' }).waitFor();
    assert.equal(await toasts(), 0);
    anomalyMode = 'missing';
    check('a failed Mark reviewed shows an inline role=alert on its row; the card is dated, not "today"');

    /* ─── 7. A 500 is one friendly inline alert, no toast, Retry works ─ */
    ledgerMode = 'fail500';
    await freshPage();
    await open();
    const alert = ledgerPage().locator('[role="alert"]');
    await alert.filter({ hasText: 'Could not load the daily ledger' }).waitFor();
    await page.waitForTimeout(2500);
    assert.equal(await alert.count(), 1, 'Exactly one alert.');
    const pageText = await ledgerPage().innerText();
    assert.ok(!/HTTP\s*500|status code 500/i.test(pageText), 'No raw HTTP status text.');
    assert.equal(await toasts(), 0, 'No toast for a load failure.');
    assert.equal(await ledgerPage().locator('.ax-stat').count(), 0, 'No invented KPI values beside the error.');
    ledgerMode = 'ok';
    await alert.getByRole('button', { name: 'Retry' }).click();
    await flowCard('Verified inward').waitFor();
    assert.equal(await ledgerPage().locator('[role="alert"]').count(), 0);
    check('a 500 shows one friendly role=alert with no HTTP text and no toast; Retry loads the ledger');

    /* ─── 8. Without receipt verification arrivals stay unsplit ─────── */
    verification = false;
    await freshPage();
    await open();
    await flowCard('New arrivals').waitFor();
    await ledgerPage().getByText('Receipt verification is unavailable for this ledger, so arrivals are not split.', { exact: true }).waitFor();
    assert.equal(await ledgerPage().getByRole('button', { name: 'View receipt tags' }).count(), 0);
    assert.equal(await figureOf(flowCard('New arrivals')), 'No data');
    /* LED-01 without verification: arrivals stay unsplit per category too. */
    await branchCard('Alpha').locator('button.ax-list-head').click();
    assert.deepEqual((await movementOf(branchCard('Alpha')))['Gold Plain movement'],
        ['In +4: new arrivals +3 · transfers in 0 · customer returns +1', OUT_LINE]);
    verification = true;
    check('without receipt verification the movement table shows unsplit New arrivals and no drill');

    /* ─── 9. Phone and desktop widths ──────────────────────────────── */
    for (const width of widths) {
        await freshPage({ width, height: 900 });
        await open();
        await flowCard('Verified inward').waitFor();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `No horizontal overflow at ${width}.`);
        /* Phone layout (owner request 24-Sep-2026): the probe holds the page to
           the owner's alignment rules on this touch screen. */
        if (PHONE_WIDTHS.includes(width)) await assertPhoneLayout(page, `/stock/daily-ledger ${width}`, { results: report.phoneLayout });
        /* LED-01: an opened showroom card (its category movement lines) holds
           the same phone rules. */
        if (PHONE_WIDTHS.includes(width)) {
            const betaHead = branchCard('Beta').locator('button.ax-list-head');
            await betaHead.click();
            await branchCard('Beta').getByRole('group', { name: 'B02 movement by category' }).waitFor();
            await settleAnimations(page);
            await assertPhoneLayout(page, `/stock/daily-ledger ${width} showroom open`, { results: report.phoneLayout });
            await betaHead.click();
        }
        const small = (boxes) => boxes.filter((box) => box.visible && (box.height < 43.5 || box.width < 43.5));
        const measure = (locator) => locator.evaluateAll((nodes) => nodes.map((node) => {
            const box = node.getBoundingClientRect();
            return { label: node.getAttribute('aria-label') || node.textContent.trim().slice(0, 40), width: box.width, height: box.height, visible: box.width > 0 && box.height > 0 && getComputedStyle(node).visibility !== 'hidden' };
        }));
        if (width < 768) {
            /* Every row head is a 44px touch target on a phone or small tablet. */
            const heads = await measure(ledgerPage().locator('button.ax-list-head'));
            assert.ok(heads.length >= 3, `Row heads at ${width}`);
            assert.deepEqual(small(heads), [], `Row heads at ${width}: ${JSON.stringify(small(heads))}`);
        }
        if (width < 600) {
            /* Below 600px the filters leave the bar for the Filters sheet. */
            const trigger = page.locator('button.ax-fab').filter({ hasText: /^Filters/ });
            await trigger.waitFor();
            assert.deepEqual(small(await measure(trigger)), [], `Filters button at ${width}`);
            // Retired: pre-batch-18 design (the phone toolbar height budget under 180px).
            await trigger.click();
            const dialog = page.getByRole('dialog', { name: 'Filters' });
            await dialog.waitFor();
            if (PHONE_WIDTHS.includes(width)) {
                await settleAnimations(page);
                await assertPhoneLayout(page, `daily ledger Filters sheet ${width}`, { results: report.phoneLayout, checks: DIALOG_CHECKS });
            }
            const controls = await dialog.locator('.ax-modal-body').locator('button, input').evaluateAll((nodes) => nodes
                .filter((node) => node.getBoundingClientRect().width > 0)
                .map((node) => { const box = node.getBoundingClientRect(); return { label: node.getAttribute('aria-label') || node.textContent.trim().slice(0, 30), height: box.height, left: box.left, right: box.right }; }));
            report.measurements[`filters-sheet-${width}`] = controls;
            for (const name of ['Category', 'Showroom']) assert.equal(await dialog.getByRole('combobox', { name }).count(), 1, `${name} is in the Filters sheet at ${width}`);
            assert.ok(controls.length >= 3, `Date, category and showroom are in the sheet: ${JSON.stringify(controls)}`);
            assert.ok(controls.every((box) => box.height >= 43.5 && box.left >= 0 && box.right <= width), `Sheet controls at ${width}: ${JSON.stringify(controls)}`);
            /* A modal sheet must close on Escape and give focus back to its trigger. */
            await page.keyboard.press('Escape');
            const closed = await dialog.waitFor({ state: 'hidden', timeout: 3000 }).then(() => true, () => false);
            if (!closed) {
                a11yFindings.push(`Filters sheet (anvatrix Tools/PhoneFilters) does not close on Escape at ${width}`);
                await dialog.getByRole('button', { name: 'Done', exact: true }).click();
                await dialog.waitFor({ state: 'hidden' });
            }
            const returned = await page.waitForFunction(() => document.activeElement?.matches('button.ax-fab'), null, { timeout: 3000 }).then(() => true, () => false);
            if (!returned) a11yFindings.push(`Closing the Filters sheet does not return focus to the Filters button at ${width}`);
        }
        // Retired: pre-batch-18 design (44px desktop toolbar controls at 768 and wider; 44px is the phone rule).
        if (width === 360 || width === 1440) {
            await page.mouse.move(0, 0);
            await page.screenshot({ path: path.join(output, `daily-ledger-${width}.png`), fullPage: true, animations: 'disabled' });
        }
        report.viewports.push(width);
        process.stdout.write(`Daily ledger ${width} passed\n`);
    }
    check('no horizontal overflow at every width; phone Filters sheet with 44px date/category/showroom controls and 44px row heads');
    check('phone layout probe on the page and its Filters sheet at 360, 390 and 430');

    /* ─── 9b. Roster coverage: a showroom the build missed (U096) ────── */
    coverageMode = 'missing';
    for (const width of [360, 1440]) {
        await freshPage({ width, height: 900 });
        await open();
        const notice = ledgerPage().getByRole('status').filter({ hasText: 'Roster coverage' });
        await notice.getByText('Built for 3 of 4 showrooms · missing: D04', { exact: true }).waitFor();
        const order = await page.evaluate(() => ({
            notice: [...document.querySelectorAll('.daily-ledger-page .ax-banner')].find((node) => node.textContent.includes('Roster coverage')).getBoundingClientRect().top,
            kpis: document.querySelector('.daily-ledger-page .ax-stat').getBoundingClientRect().top,
        }));
        assert.ok(order.notice < order.kpis, `The notice sits above the totals at ${width}: ${JSON.stringify(order)}`);
        const noData = ledgerPage().locator('#stx-ledger-branches .ax-list-card').filter({ hasText: 'No data for this date' });
        assert.equal(await noData.count(), 1, 'One no-data row, for D04 only.');
        assert.equal((await noData.locator('.ax-list-title').innerText()).trim(), 'Delta');
        assert.match(await metaOf(noData), /^D04 · No data$/);
        assert.equal(await figureOf(noData), 'No data');
        assert.equal((await factsOf(noData)).Coverage, 'No data for this date');
        const noDataText = await noData.textContent();
        assert.doesNotMatch(noDataText, /Open|Close|pcs/, 'The missing showroom shows no figures.');
        assert.doesNotMatch(noDataText.replace('D04', ''), /\d/, 'No digit other than its code: never zeros.');
        // Retired: pre-batch-18 design (the no-data line's title tooltip, its clip measurement and a head with no button).
        assert.equal((await ledgerPage().locator('#stx-ledger-branches .ax-section-sub').textContent()).trim(), '3 showrooms · 1 with no data · warehouses tagged');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `No horizontal overflow with the notice at ${width}.`);
        await page.mouse.move(0, 0);
        await page.screenshot({ path: path.join(output, `daily-ledger-coverage-${width}.png`), fullPage: true, animations: 'disabled' });
        if (width === 1440) {
            await tools().getByRole('combobox', { name: 'Showroom' }).click();
            await page.getByRole('option', { name: 'A01 · Alpha', exact: true }).waitFor();
            const missingOption = page.getByRole('option', { name: /^D04 · Delta · no data/ });
            await missingOption.waitFor();
            await Promise.all([
                page.waitForResponse((response) => response.url().includes('/api/stock/daily-ledger?') && new URL(response.url()).searchParams.get('branchId') === '4'),
                missingOption.click(),
            ]);
            const empty = ledgerPage().locator('.ax-empty');
            await empty.getByText('No data for this date', { exact: true }).waitFor();
            assert.equal((await empty.locator('.ax-empty-body').innerText()).trim(),
                'The ledger for 13-Sep-2026 was built without D04 · Delta, so it has no figures for this date.');
            assert.equal(await ledgerPage().locator('.ax-stat').count(), 0, 'No zero KPIs for the missing showroom.');
            await tools().getByRole('combobox', { name: 'Showroom' }).click();
            await page.getByRole('option', { name: /^D04 · Delta · no data/ }).waitFor();
            await page.keyboard.press('Escape');
            await empty.getByRole('button', { name: 'Reset filters', exact: true }).click();
            await notice.waitFor();
        }
        process.stdout.write(`Daily ledger coverage ${width} passed\n`);
    }
    coverageMode = 'complete';
    check('a roster showroom the build missed: "Built for 3 of 4 showrooms · missing: D04" above the totals, one "No data for this date" row with no figures, a "no data" dropdown entry whose 404 reads "No data for this date", at 360 and 1440');

    /* ─── 10. OB-13: a closed showroom, past dates only ─────────── */
    /* Owner decision 20-Sep-2026: "a closed showroom is shown in the dropdown
       for past dates labelled Closed showroom, never for today or a future
       date, and it never gets new ordering scope." The backend contract
       (ledger.controller.js: b.is_active on both branch reads, closed on every
       branch_options entry, offered only when the date is strictly before
       today IST) is covered by ledgerPagination; this is the visible half. */
    closedMode = true;
    await freshPage();
    await open();
    await flowCard('Verified inward').waitFor();
    await tools().getByRole('combobox', { name: 'Showroom' }).click();
    const closedOption = page.getByRole('option', { name: /^E05 · Epsilon · Closed showroom/ });
    await closedOption.waitFor();
    assert.equal(await closedOption.count(), 1, 'A closed showroom is offered for a past date, labelled "Closed showroom".');
    /* The wording is the label, not a second "no data" note, and no OTHER
       showroom picked it up. */
    const pastOptionLabels = await page.getByRole('option').allInnerTexts();
    report.measurements.closedShowroomOptions = pastOptionLabels;
    assert.equal(pastOptionLabels.filter((label) => label.includes('Closed showroom')).length, 1,
        `Exactly one option carries the closed label: ${JSON.stringify(pastOptionLabels)}`);
    assert.ok(pastOptionLabels.some((label) => label.trim() === 'A01 · Alpha'), 'An open showroom keeps its plain label.');
    /* Its historical rows stay reachable: picking it asks for branchId=5. */
    await Promise.all([
        waitForLedger((url) => url.searchParams.get('branchId') === '5'),
        closedOption.click(),
    ]);
    await flowCard('Verified inward').waitFor();
    assert.match(await tools().getByRole('combobox', { name: 'Showroom' }).innerText(), /E05 · Epsilon · Closed showroom/,
        'The control keeps the closed label while the closed showroom is selected.');
    await waitForTotal('Filtered total · E05 · Epsilon · Closed showroom');
    assert.match(await totalLabel(), /E05 · Epsilon · Closed showroom/, 'and the figures on screen say which showroom they answer for.');

    /* TODAY: the server does not offer it, and the page must not carry it over
       from the remembered list — nothing current may be filed against a closed
       showroom. The dangling selection falls back to All showrooms. */
    await page.goto(`${base}/stock/daily-ledger?date=${istToday()}`, { waitUntil: 'domcontentloaded' });
    await flowCard('Verified inward').waitFor();
    await tools().getByRole('combobox', { name: 'Showroom' }).click();
    await page.getByRole('option', { name: 'A01 · Alpha', exact: true }).waitFor();
    const todayOptionLabels = await page.getByRole('option').allInnerTexts();
    report.measurements.closedShowroomOptionsToday = todayOptionLabels;
    assert.equal(todayOptionLabels.filter((label) => label.includes('Closed showroom')).length, 0,
        `A closed showroom is never offered for today: ${JSON.stringify(todayOptionLabels)}`);
    assert.equal(todayOptionLabels.filter((label) => label.includes('E05')).length, 0,
        'not even unlabelled, and not from the remembered list');
    await page.keyboard.press('Escape');
    assert.match(await tools().getByRole('combobox', { name: 'Showroom' }).innerText(), /All showrooms/,
        'A closed showroom left selected falls back to All showrooms, never a dangling "Showroom 5" chip.');
    assert.doesNotMatch(await ledgerPage().innerText(), /Showroom 5/, 'and no fallback id leaks into the page.');
    closedMode = false;
    check('OB-13: a closed showroom is offered for a PAST date labelled "Closed showroom" with its rows reachable, is not offered for today, and a stale selection falls back to All showrooms');

    /* ─── 11. A 401 signs the user out through the shared client ───── */
    ledgerMode = 'unauth401';
    await freshPage();
    await open();
    await page.waitForURL((url) => new URL(url).pathname === '/login');
    ledgerMode = 'ok';
    check('a 401 from the ledger redirects to sign-in via the shared api client');

    assert.deepEqual(a11yFindings, [], 'Phone Filters sheet: Escape closes it and returns focus to its trigger.');
    assert.deepEqual(report.errors, []);
    assert.deepEqual(unexpectedWrites, [], 'Only the realtime ticket and the page\'s anomaly review may write.');
    report.requests = { ledgerReads: ledgerReads.length, exportReads, eventReads, unexpectedWrites };
    await fs.writeFile(path.join(output, 'daily-ledger-browser.json'), JSON.stringify(report, null, 2));
    process.stdout.write(`Daily ledger fixture passed (${report.checks.length} checks)\n`);
} catch (error) {
    report.errors.push(error.message);
    await fs.writeFile(path.join(output, 'daily-ledger-browser.json'), JSON.stringify(report, null, 2)).catch(() => {});
    if (page) await page.screenshot({ path: path.join(output, 'daily-ledger-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await browser.close();
}
