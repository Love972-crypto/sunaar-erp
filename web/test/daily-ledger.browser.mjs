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
 * first-load skeleton with stable heights and no brand loader; computed_at in
 * IST; missing figures shown as "No data"/"—" while explicit zeros stay 0;
 * absent category placeholder; unavailable anomaly check; filter-aware TOTAL
 * label; single category cell under a category filter; verified inward drill;
 * filtered export fired once on a double click; stale-refresh note; per-row
 * review failure; a 500 as one friendly inline alert with no toast and a
 * working Retry; the unverified fallback labels; a 401 redirect to sign-in;
 * and the phone filter drawer, 44px targets and no horizontal overflow at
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
 * A closed showroom never gains ordering scope (the server reads the roster). U095: the showroom and
 * anomalies heads are the shared DisclosureButton (.app-disclosure), their
 * aria-expanded toggles, and the no-issues head carries no aria-expanded.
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

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'daily-ledger-failure.png');
const widths = [360, 390, 430, 768, 1024, 1280, 1440, 1920];
const report = { fixtureOnly: true, checks: [], viewports: [], measurements: {}, errors: [] };
const check = (name) => report.checks.push(name);

/* ─── Static source guards ─────────────────────────────────────────── */
const source = (file) => fs.readFile(path.resolve(file), 'utf8');
const pageSource = await source('web/src/pages/stock/DailyLedgerDashboard.jsx');
assert.doesNotMatch(pageSource, /<(input|button|select)\b/, 'The ledger page uses shared controls only.');
assert.doesNotMatch(pageSource, /#[0-9a-fA-F]{6}\b/, 'The ledger page has no inline hex colours.');
assert.doesNotMatch(pageSource, /\bfetch\(|localStorage|BrandLoader|window\.confirm/, 'The ledger page uses the shared api client and no brand loader.');
const stockCss = await source('web/src/styles/stock-pages.css');
assert.doesNotMatch(stockCss, /\.ledger-/, 'stock-pages.css no longer repaints ledger classes.');
assert.doesNotMatch(stockCss, /#4f46e5|#7c3aed|#6366f1|#4338ca|rgba\(99,\s*102,\s*241|rgba\(18,\s*28,\s*60/i, 'stock-pages.css has no indigo or navy literals.');
const ledgerCss = await source('web/src/styles/daily-ledger.css');
assert.doesNotMatch(ledgerCss, /#[0-9a-fA-F]{3,8}\b|rgba?\(|linear-gradient|--font-mono|var\(--gold|\d+px\b/, 'daily-ledger.css is tokenised.');
/* U095: the two expandable heads are the shared DisclosureButton. */
for (const file of ['web/src/pages/stock/ledger/LedgerBranchRow.jsx', 'web/src/pages/stock/ledger/LedgerAnomaliesCard.jsx']) {
    const headSource = await source(file);
    assert.doesNotMatch(headSource, /<button\b/, `${file} has no raw <button>; its head is DisclosureButton.`);
    assert.match(headSource, /<DisclosureButton\b/, `${file} renders its head with DisclosureButton.`);
}
check('static: shared controls, no hex/fetch/BrandLoader in the page; no .ledger- in stock-pages.css; tokenised daily-ledger.css; both ledger heads are DisclosureButton');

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
    const context = await browser.newContext({ acceptDownloads: true, reducedMotion: 'reduce' });
    await context.addInitScript((qaUser) => {
        if (location.pathname === '/login') return;
        localStorage.setItem('sunaar.token', 'isolated-ledger-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(qaUser));
    }, user);
    await context.route('**/*', async (route) => {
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

    const freshPage = async (viewport = { width: 1440, height: 1000 }) => {
        if (page) await page.close();
        page = await context.newPage();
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
    const ledgerPage = () => page.locator('.daily-ledger-page');
    const toasts = () => page.locator('.t-toast').count();
    const kpiValue = (label) => ledgerPage().locator('.kpi').filter({ has: page.locator('.kpi__label', { hasText: new RegExp(`^${label}$`) }) }).locator('.kpi__value');
    const desktopBar = () => ledgerPage().locator('.ledger-toolbar .app-filter-bar__desktop');
    const waitForLedger = (predicate) => page.waitForResponse((response) => response.url().includes('/api/stock/daily-ledger?') && predicate(new URL(response.url())));

    /* ─── 1. First load: skeleton, then data at the same height ─────── */
    await freshPage();
    ledgerMode = 'hold';
    holdPromise = new Promise((resolve) => { releaseHold = resolve; });
    await open();
    await ledgerPage().locator('.kpi.is-loading').nth(4).waitFor();
    assert.equal(await ledgerPage().locator('.kpi.is-loading').count(), 5, 'Five KPI skeleton cards.');
    assert.equal(await ledgerPage().locator('.ledger-row.is-skeleton').count(), 5, 'Five showroom skeleton rows.');
    assert.equal(await ledgerPage().locator('.ledger-flow.is-skeleton').count(), 7, 'Movement table skeleton rows.');
    assert.equal(await page.locator('.brand-loader').count(), 0, 'No brand loader while the ledger loads.');
    const loadingHeights = await page.evaluate(() => ({
        kpis: document.querySelector('.ledger-kpis').getBoundingClientRect().height,
        flows: document.querySelector('#stx-flows').getBoundingClientRect().height,
    }));
    ledgerMode = 'ok';
    releaseHold();
    await ledgerPage().getByText('Verified inward', { exact: true }).waitFor();
    await page.waitForTimeout(150);
    const loadedHeights = await page.evaluate(() => ({
        kpis: document.querySelector('.ledger-kpis').getBoundingClientRect().height,
        flows: document.querySelector('#stx-flows').getBoundingClientRect().height,
    }));
    report.measurements.firstLoad = { loadingHeights, loadedHeights };
    assert.ok(Math.abs(loadingHeights.kpis - loadedHeights.kpis) <= 8, `KPI strip height stable: ${JSON.stringify(report.measurements.firstLoad)}`);
    assert.ok(Math.abs(loadingHeights.flows - loadedHeights.flows) <= 8, `Movement section height stable: ${JSON.stringify(report.measurements.firstLoad)}`);
    check('first load renders KPI/table skeletons (no brand loader) and keeps KPI + movement heights within 8px');

    /* ─── 2. Freshness, honest figures, labels ──────────────────────── */
    await desktopBar().getByText(`Ledger computed ${COMPUTED_IST}`, { exact: true }).waitFor();
    assert.equal((await kpiValue('Inflows').innerText()).trim(), 'No data');
    assert.equal((await kpiValue('Outflows').innerText()).trim(), 'No data');
    assert.equal((await kpiValue('Opening Pcs').innerText()).trim(), '120');
    assert.equal((await kpiValue('Unexplained Out').innerText()).trim(), '3');
    assert.equal(await kpiValue('Inflows').getAttribute('title'), 'Not reported by the ledger for this date');
    const flowRow = (key) => ledgerPage().locator(`[data-flow="${key}"]`);
    assert.equal((await flowRow('tin').locator('.ledger-flow__value').innerText()).trim(), '0', 'An explicit zero stays 0.');
    assert.match(await flowRow('sale').locator('.ledger-flow__value').innerText(), /^—\s*not reported$/, 'Missing sale pieces are not 0.');
    assert.match(await flowRow('ret').locator('.num').nth(1).innerText(), /^—\s*not reported$/, 'Missing return weight is not 0 g.');
    assert.equal((await flowRow('vin').locator('.ledger-flow__value').innerText()).trim(), '+6');
    assert.equal((await flowRow('uarr').locator('.ledger-flow__value').innerText()).trim(), '+3');
    assert.equal(await flowRow('uarr').locator('.ledger-flow__flag').count(), 0, 'No mismatch flag without a reported conflict.');
    await flowRow('unk').getByText('Unexplained out (adjustment candidate)', { exact: true }).waitFor();
    assert.ok(await flowRow('unk').evaluate((row) => row.classList.contains('ledger-flow--risk')));
    const flowColours = await page.evaluate(() => {
        const dot = (key) => getComputedStyle(document.querySelector(`[data-flow="${key}"] .ledger-flow__dot`)).backgroundColor;
        return { in: dot('tin'), out: dot('sale'), risk: dot('unk') };
    });
    assert.deepEqual(flowColours, { in: 'rgb(23, 99, 68)', out: 'rgb(135, 87, 0)', risk: 'rgb(166, 50, 41)' }, 'Flow colours come from the semantic tokens.');
    await ledgerPage().getByText('Anomaly check unavailable for 13-Sep-2026', { exact: true }).waitFor();
    assert.ok(!(await ledgerPage().innerText()).includes('reconciled cleanly'), 'Missing anomaly counts never read as a clean day.');
    assert.equal((await ledgerPage().locator('.ledger-total__label').innerText()).trim(), 'All branches');
    assert.equal(await ledgerPage().locator('[data-coverage-notice]').count(), 0, 'A complete build shows no coverage notice.');
    assert.equal(await ledgerPage().locator('[data-no-data="true"]').count(), 0);
    const codeStyle = await ledgerPage().locator('.ledger-row__code').first().evaluate((el) => {
        const style = getComputedStyle(el);
        return { fontFamily: style.fontFamily, backgroundImage: style.backgroundImage };
    });
    assert.match(codeStyle.fontFamily, /^Oswald/, 'Branch codes use Oswald.');
    assert.equal(codeStyle.backgroundImage, 'none', 'Branch codes have no gradient.');
    /* U095: every expandable showroom head is a DisclosureButton (the page's
       no-data and TOTAL rows are plain div heads with nothing to expand). */
    const branchHeads = await ledgerPage().locator('button.ledger-row__head').evaluateAll((nodes) => nodes.map((node) => ({
        text: node.textContent.trim().slice(0, 20), disclosure: node.classList.contains('app-disclosure'), type: node.getAttribute('type'),
        expanded: node.getAttribute('aria-expanded'), controls: node.getAttribute('aria-controls'),
    })));
    report.measurements.branchHeads = branchHeads;
    assert.equal(branchHeads.length, 3, `One button head per showroom row: ${JSON.stringify(branchHeads)}`);
    assert.ok(branchHeads.every((head) => head.disclosure && head.type === 'button' && head.expanded === 'false' && /^ledger-row-\d+-detail$/.test(head.controls || '')),
        `Showroom heads carry app-disclosure, type=button, aria-expanded=false and aria-controls: ${JSON.stringify(branchHeads)}`);
    /* No issues: the anomalies head is a disabled DisclosureButton with no aria-expanded or aria-controls. */
    const quietHead = ledgerPage().locator('.ledger-anomalies-card__head');
    assert.equal(await quietHead.evaluate((node) => node.tagName === 'BUTTON' && node.classList.contains('app-disclosure')), true, 'The anomalies head is a DisclosureButton.');
    assert.equal(await quietHead.isDisabled(), true, 'Nothing to disclose: the anomalies head is disabled.');
    assert.equal(await quietHead.getAttribute('aria-expanded'), null, 'Nothing to disclose: no aria-expanded on the anomalies head.');
    assert.equal(await quietHead.getAttribute('aria-controls'), null, 'Nothing to disclose: no aria-controls on the anomalies head.');
    const betaHead = ledgerPage().locator('button.ledger-row__head', { hasText: 'Beta' });
    await betaHead.click();
    const beta = ledgerPage().locator('#ledger-row-2-detail');
    await beta.getByText('No movement data', { exact: true }).waitFor();
    assert.equal(await betaHead.getAttribute('aria-expanded'), 'true', 'Opening a showroom row sets aria-expanded=true.');
    assert.equal(await betaHead.getAttribute('aria-controls'), 'ledger-row-2-detail');
    assert.equal(await beta.locator('.ledger-cat-cell').count(), 4);
    await beta.getByText('Total · partial', { exact: true }).waitFor();
    await betaHead.click();
    await beta.waitFor({ state: 'detached' });
    assert.equal(await betaHead.getAttribute('aria-expanded'), 'false', 'Closing a showroom row sets aria-expanded=false.');
    await betaHead.click();
    await beta.getByText('No movement data', { exact: true }).waitFor();
    assert.equal(await betaHead.getAttribute('aria-expanded'), 'true');
    assert.equal(await toasts(), 0);
    check('computed_at shown in IST; missing totals read No data / — with explicit 0 kept; absent category placeholder; anomaly check unavailable; Oswald code chip without gradient; token flow colours');
    check('U095: showroom heads and the anomalies head are DisclosureButton (app-disclosure, type=button); a row head toggles aria-expanded false → true → false → true; the no-issues anomalies head is disabled with no aria-expanded/aria-controls');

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
    await desktopBar().getByRole('combobox', { name: 'Category' }).click();
    await Promise.all([
        waitForLedger((url) => url.searchParams.get('mainCategory') === 'diamond-jewellery'),
        page.getByRole('option', { name: 'Diamond', exact: true }).click(),
    ]);
    await ledgerPage().locator('.ledger-total__label', { hasText: 'Filtered total · Diamond' }).waitFor();
    await desktopBar().getByRole('combobox', { name: 'Category' }).click();
    assert.equal(await page.getByRole('option', { name: 'Diamond', exact: true }).getAttribute('aria-selected'), 'true', 'The chosen category is selected, not colour-only.');
    await page.keyboard.press('Escape');
    /* Desktop shows the choice in the control AND, since U071, the removable chip
       beside it, so the chip is asserted as a real visible control here. */
    await ledgerPage().getByRole('button', { name: 'Remove Category: Diamond filter' }).waitFor();
    assert.match(await desktopBar().getByRole('combobox', { name: 'Category' }).innerText(), /Diamond/);
    await ledgerPage().locator('.ledger-row__head', { hasText: 'Alpha' }).click();
    const alpha = ledgerPage().locator('#ledger-row-1-detail');
    await alpha.locator('.ledger-cat-cell').first().waitFor();
    assert.equal(await alpha.locator('.ledger-cat-cell').count(), 1, 'A category filter renders only that category cell.');
    await alpha.getByText('Diamond', { exact: true }).waitFor();

    /* Hold the showroom answer: the Diamond-only figures stay on screen, so
       they must keep the Diamond label and read as updating, never borrow the
       A01 label from the control. A MutationObserver records every label the
       TOTAL shows across the whole transition. */
    const totalLabel = ledgerPage().locator('.ledger-total__label');
    const kpiStrip = ledgerPage().locator('.ledger-kpis');
    await page.evaluate(() => {
        const log = [];
        window.__ledgerLabelLog = log;
        const record = () => {
            const label = document.querySelector('.daily-ledger-page .ledger-total__label');
            const kpis = document.querySelector('.daily-ledger-page .ledger-kpis');
            const text = label ? label.textContent.trim() : null;
            const busy = kpis?.getAttribute('aria-busy') === 'true';
            const last = log[log.length - 1];
            if (!last || last.label !== text || last.busy !== busy) log.push({ label: text, busy });
        };
        record();
        window.__ledgerLabelObserver = new MutationObserver(record);
        window.__ledgerLabelObserver.observe(document.querySelector('.daily-ledger-page'), {
            subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-busy'],
        });
    });
    ledgerMode = 'hold';
    holdPromise = new Promise((resolve) => { releaseHold = resolve; });
    await desktopBar().getByRole('combobox', { name: 'Showroom' }).click();
    await Promise.all([
        page.waitForRequest((request) => request.url().includes('/api/stock/daily-ledger?') && new URL(request.url()).searchParams.get('branchId') === '1'),
        page.getByRole('option', { name: 'A01 · Alpha', exact: true }).click(),
    ]);
    await kpiStrip.and(page.locator('[aria-busy="true"]')).waitFor();
    await page.waitForTimeout(400);
    assert.equal((await totalLabel.innerText()).trim(), 'Filtered total · Diamond', 'Held: the figures keep the label of the answer they came from.');
    assert.ok(await kpiStrip.evaluate((el) => el.classList.contains('is-updating')), 'Held: the KPI figures read as updating.');
    assert.ok(await ledgerPage().locator('.ledger-flows[role="table"]').evaluate((el) => el.classList.contains('is-updating')), 'Held: the movement table reads as updating.');
    assert.equal(await alpha.locator('.ledger-cat-cell').count(), 1, 'Held: the Diamond cell stays the only category cell.');
    /* SectionCard puts the id on its body; the sub lives in the header. */
    const flowsSub = ledgerPage().locator('section.sov-card', { has: page.locator('#stx-flows') }).locator('.sov-card__sub');
    assert.equal((await flowsSub.evaluate((el) => el.textContent)).trim(), 'Updating to A01 · Alpha · Diamond…',
        'Held: the section says which selection is loading.');
    ledgerMode = 'ok';
    const landed = waitForLedger((url) => url.searchParams.get('branchId') === '1');
    releaseHold();
    await landed;
    await totalLabel.filter({ hasText: 'Filtered total · A01 · Alpha · Diamond' }).waitFor();
    await page.waitForFunction(() => !document.querySelector('.daily-ledger-page .ledger-kpis[aria-busy="true"]'));
    const labelLog = await page.evaluate(() => {
        window.__ledgerLabelObserver.disconnect();
        return window.__ledgerLabelLog;
    });
    report.measurements.heldFilterLabels = labelLog;
    assert.ok(labelLog.some((entry) => entry.busy && entry.label === 'Filtered total · Diamond'), `The hold was observed: ${JSON.stringify(labelLog)}`);
    assert.deepEqual(labelLog.filter((entry) => entry.busy && /A01/.test(entry.label || '')), [], `No updating figures carried the new filter's label: ${JSON.stringify(labelLog)}`);
    assert.ok(labelLog.every((entry) => entry.busy || !entry.label || entry.label === 'Filtered total · Diamond' || entry.label === 'Filtered total · A01 · Alpha · Diamond'),
        `Settled labels only ever named a loaded answer: ${JSON.stringify(labelLog)}`);
    assert.notEqual((await totalLabel.innerText()).trim(), 'All branches');

    const exportButton = desktopBar().getByRole('button', { name: 'Export XLSX' });
    await exportButton.dblclick();
    await page.waitForResponse((response) => response.url().includes('/export.xlsx'));
    await page.waitForFunction(() => !document.querySelector('.ledger-toolbar .app-filter-bar__desktop .app-button.is-loading'));
    assert.equal(exportReads.length, 1, `Double-click triggers one export: ${JSON.stringify(exportReads)}`);
    await exportButton.evaluate((button) => { button.click(); button.click(); });
    await page.waitForResponse((response) => response.url().includes('/export.xlsx'));
    await page.waitForFunction(() => !document.querySelector('.ledger-toolbar .app-filter-bar__desktop .app-button.is-loading'));
    assert.equal(exportReads.length, 2, `Two synchronous clicks trigger one export: ${JSON.stringify(exportReads)}`);
    const exportParams = new URLSearchParams(exportReads[0]);
    assert.equal(exportParams.get('date'), DATE);
    assert.equal(exportParams.get('branchId'), '1');
    assert.equal(exportParams.get('mainCategory'), 'diamond-jewellery');
    assert.equal(await toasts(), 0);
    check('category and showroom filters drive the request, selection is exposed, the TOTAL label names the filter, one category cell renders, and the export carries date/branchId/mainCategory once per double click');

    /* The unfiltered ledger is still fresh in the query cache, so a reset
       repaints it without a new request. */
    await desktopBar().getByRole('button', { name: 'Reset filters', exact: true }).click();
    await totalLabel.filter({ hasText: /^All branches$/ }).waitFor();
    assert.match(await desktopBar().getByRole('combobox', { name: 'Category' }).innerText(), /All categories/);
    assert.match(await desktopBar().getByRole('combobox', { name: 'Showroom' }).innerText(), /All showrooms/);

    /* A filter that empties a built date is not "no ledger for this date". */
    ledgerMode = 'filtered404';
    await desktopBar().getByRole('combobox', { name: 'Category' }).click();
    await Promise.all([
        waitForLedger((url) => url.searchParams.get('mainCategory') === 'pjws'),
        page.getByRole('option', { name: 'PJWS', exact: true }).click(),
    ]);
    const filteredEmpty = ledgerPage().locator('.entity-empty');
    await filteredEmpty.getByText('No ledger rows for this filter', { exact: true }).waitFor();
    assert.equal((await filteredEmpty.locator('.entity-empty__hint').innerText()).trim(),
        'No ledger rows for PJWS on 13-Sep-2026. The ledger for this date is built, so choose another showroom or category.');
    assert.ok(!(await ledgerPage().innerText()).includes('appears after the 00:35 IST build'), 'The unbuilt-date copy is not used for an empty filter.');
    assert.equal(await ledgerPage().locator('[role="alert"]').count(), 0);
    assert.equal(await toasts(), 0);
    ledgerMode = 'ok';
    await filteredEmpty.getByRole('button', { name: 'Reset filters', exact: true }).click();
    await totalLabel.filter({ hasText: /^All branches$/ }).waitFor();
    assert.match(await desktopBar().getByRole('combobox', { name: 'Category' }).innerText(), /All categories/);
    check('a filtered 404 on a built date shows filter-aware empty copy with a Reset action, not the unbuilt-date message');

    /* ─── 5. Background refresh failure keeps data with a stale note ── */
    ledgerMode = 'fail500';
    await desktopBar().getByRole('button', { name: 'Refresh ledger' }).click();
    const stale = ledgerPage().locator('.ledger-stale[role="status"]');
    await stale.getByText(`Refresh failed · showing data computed at ${COMPUTED_IST}`, { exact: true }).waitFor();
    await ledgerPage().locator('.ledger-row__head', { hasText: 'Gamma' }).waitFor();
    assert.equal(await toasts(), 0, 'A failed refresh does not toast.');
    ledgerMode = 'ok';
    await stale.getByRole('button', { name: 'Retry' }).click();
    await stale.waitFor({ state: 'detached' });
    check('a failed background refresh keeps the rows with a stale note and Retry clears it');

    /* ─── 6. Failed Mark Reviewed shows a per-row alert ─────────────── */
    anomalyMode = 'issues';
    await freshPage();
    await open();
    await ledgerPage().locator('.ledger-anomalies-card.has-issues').waitFor();
    /* The unverified total is +3, yet a cell conflicts: the flag follows the anomaly count. */
    assert.equal((await flowRow('uarr').locator('.ledger-flow__value').innerText()).trim(), '+3');
    await flowRow('uarr').locator('.ledger-flow__flag', { hasText: 'Verification mismatch' }).waitFor();
    assert.ok(await flowRow('uarr').evaluate((row) => row.classList.contains('ledger-flow--risk')));
    const issuesHead = ledgerPage().locator('.ledger-anomalies-card__head');
    assert.equal(await issuesHead.evaluate((node) => node.classList.contains('app-disclosure')), true, 'The anomalies head is a DisclosureButton.');
    assert.equal(await issuesHead.getAttribute('aria-expanded'), 'false', 'Issues, closed: aria-expanded=false.');
    assert.equal(await issuesHead.getAttribute('aria-controls'), 'ledger-anomalies-body');
    await issuesHead.click();
    await ledgerPage().locator('#ledger-anomalies-body').waitFor();
    assert.equal(await issuesHead.getAttribute('aria-expanded'), 'true', 'Issues, opened: aria-expanded=true.');
    await ledgerPage().getByRole('button', { name: 'Mark Reviewed' }).click();
    await ledgerPage().locator('.ledger-anomalies-row [role="alert"]', { hasText: 'Could not mark reviewed. Try again.' }).waitFor();
    assert.ok((await ledgerPage().locator('.ledger-anomalies-card__summary').innerText()).startsWith('Anomalies · 13-Sep-2026'));
    assert.equal(await toasts(), 0);
    anomalyMode = 'missing';
    check('a failed Mark Reviewed shows an inline role=alert on its row; the card is dated, not "today"');
    check('U095: with issues, the anomalies DisclosureButton names ledger-anomalies-body and toggles aria-expanded false → true');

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
    assert.equal(await ledgerPage().locator('.kpi').count(), 0, 'No invented KPI values beside the error.');
    ledgerMode = 'ok';
    await alert.getByRole('button', { name: 'Retry' }).click();
    await ledgerPage().getByText('Verified inward', { exact: true }).waitFor();
    assert.equal(await ledgerPage().locator('[role="alert"]').count(), 0);
    check('a 500 shows one friendly role=alert with no HTTP text and no toast; Retry loads the ledger');

    /* ─── 8. Without receipt verification arrivals stay unsplit ─────── */
    verification = false;
    await freshPage();
    await open();
    await ledgerPage().getByText('New arrivals', { exact: true }).waitFor();
    await ledgerPage().getByText('Receipt verification is unavailable for this ledger, so arrivals are not split.', { exact: true }).waitFor();
    assert.equal(await ledgerPage().getByRole('button', { name: 'View receipt tags' }).count(), 0);
    assert.match(await flowRow('arr').locator('.ledger-flow__value').innerText(), /^—\s*not reported$/);
    verification = true;
    check('without receipt verification the movement table shows unsplit New arrivals and no drill');

    /* ─── 9. Phone and desktop widths ──────────────────────────────── */
    for (const width of widths) {
        await freshPage({ width, height: 900 });
        await open();
        await ledgerPage().getByText('Verified inward', { exact: true }).waitFor();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `No horizontal overflow at ${width}.`);
        const small = (boxes) => boxes.filter((box) => box.visible && (box.height < 43.5 || box.width < 43.5));
        const measure = (selector) => page.locator(selector).evaluateAll((nodes) => nodes.map((node) => {
            const box = node.getBoundingClientRect();
            return { label: node.getAttribute('aria-label') || node.textContent.trim().slice(0, 40), width: box.width, height: box.height, visible: box.width > 0 && box.height > 0 && getComputedStyle(node).visibility !== 'hidden' };
        }));
        if (width < 768) {
            const trigger = ledgerPage().locator('.ledger-toolbar .app-filter-bar__mobile > .app-button').first();
            await trigger.waitFor();
            const barBoxes = await measure('.daily-ledger-page .ledger-toolbar .app-filter-bar__mobile .app-button, .daily-ledger-page .ledger-row__head, .daily-ledger-page .ledger-anomalies-card__head');
            assert.deepEqual(small(barBoxes), [], `Phone targets at ${width}: ${JSON.stringify(small(barBoxes))}`);
            /* U095: the 44px heads measured above are the shared DisclosureButton. */
            const disclosureHeads = await measure('.daily-ledger-page button.app-disclosure:is(.ledger-row__head, .ledger-anomalies-card__head)');
            assert.equal(disclosureHeads.length, 4, `Three showroom heads and the anomalies head are DisclosureButton at ${width}: ${JSON.stringify(disclosureHeads)}`);
            assert.deepEqual(small(disclosureHeads), [], `DisclosureButton heads at ${width}: ${JSON.stringify(small(disclosureHeads))}`);
            const toolbarHeight = await page.locator('.daily-ledger-page .ledger-toolbar').evaluate((el) => el.getBoundingClientRect().height);
            report.measurements[`toolbar-${width}`] = toolbarHeight;
            assert.ok(toolbarHeight < 180, `Phone toolbar stays within the Filters button plus two control rows at ${width}: ${toolbarHeight}`);
            await trigger.click();
            const dialog = page.getByRole('dialog', { name: 'Ledger filters' });
            await dialog.waitFor();
            const drawerBoxes = await dialog.locator('.date-display-input-wrap, .ss-trigger').evaluateAll((nodes) => nodes.map((node) => {
                const box = node.getBoundingClientRect();
                return { height: box.height, left: box.left, right: box.right };
            }));
            assert.equal(drawerBoxes.length, 3, 'Date, category and showroom are in the drawer.');
            assert.ok(drawerBoxes.every((box) => box.height >= 43.5 && box.left >= 0 && box.right <= width), `Drawer controls at ${width}: ${JSON.stringify(drawerBoxes)}`);
            await page.keyboard.press('Escape');
            await dialog.waitFor({ state: 'hidden' });
            /* useDialogFocus restores focus on the next animation frame. */
            const triggerHandle = await trigger.elementHandle();
            await page.waitForFunction((el) => document.activeElement === el, triggerHandle, { timeout: 5000 })
                .catch(() => { throw new Error(`Escape returns focus to the Filters button at ${width}.`); });
            await triggerHandle.dispose();
        } else {
            const fieldBoxes = await measure('.daily-ledger-page .ledger-toolbar .app-filter-bar__desktop :is(.date-display-input-wrap, .ss-trigger, .app-button)');
            assert.deepEqual(small(fieldBoxes), [], `Desktop toolbar targets at ${width}: ${JSON.stringify(small(fieldBoxes))}`);
        }
        if (width === 360 || width === 1440) {
            await page.mouse.move(0, 0);
            await page.screenshot({ path: path.join(output, `daily-ledger-${width}.png`), fullPage: true, animations: 'disabled' });
        }
        report.viewports.push(width);
        process.stdout.write(`Daily ledger ${width} passed\n`);
    }
    check('no horizontal overflow at every width; phone Filters drawer with 44px date/category/showroom controls, 44px actions and rows, Escape focus return; desktop toolbar controls at least 44px');

    /* ─── 9b. Roster coverage: a showroom the build missed (U096) ────── */
    coverageMode = 'missing';
    for (const width of [360, 1440]) {
        await freshPage({ width, height: 900 });
        await open();
        const notice = ledgerPage().locator('[data-coverage-notice][role="status"]');
        await notice.getByText('Built for 3 of 4 showrooms · missing: D04', { exact: true }).waitFor();
        const order = await page.evaluate(() => ({
            notice: document.querySelector('.daily-ledger-page [data-coverage-notice]').getBoundingClientRect().top,
            kpis: document.querySelector('.daily-ledger-page .ledger-kpis').getBoundingClientRect().top,
        }));
        assert.ok(order.notice < order.kpis, `The notice sits above the totals at ${width}: ${JSON.stringify(order)}`);
        const noData = ledgerPage().locator('[data-no-data="true"]');
        await noData.getByText('No data for this date · the ledger build has no rows for this showroom', { exact: true }).waitFor();
        assert.equal(await noData.count(), 1, 'One no-data row, for D04 only.');
        /* The visible line is the key phrase alone and is never cut off;
           the reason is its tooltip and screen-reader text. */
        const noDataLine = noData.locator('[data-no-data-line]');
        assert.equal(await noDataLine.getAttribute('title'), 'The ledger build has no rows for this showroom');
        const lineFit = await noDataLine.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth,
            visible: el.childNodes[0]?.textContent }));
        assert.equal(lineFit.visible, 'No data for this date');
        assert.ok(lineFit.scroll <= lineFit.client, `The no-data line is not cut off at ${width}: ${JSON.stringify(lineFit)}`);
        assert.equal((await noData.locator('.ledger-row__code').innerText()).trim(), 'D04');
        const noDataText = await noData.innerText();
        assert.match(noDataText, /Delta/);
        assert.match(noDataText, /NO DATA/);
        assert.doesNotMatch(noDataText, /Open|Close|pcs/, 'The missing showroom shows no figures.');
        assert.doesNotMatch(noDataText.replace('D04', ''), /\d/, 'No digit other than its code: never zeros.');
        assert.equal(await noData.locator('button').count(), 0, 'Nothing to expand on a showroom with no rows.');
        const sectionSub = ledgerPage().locator('section.sov-card', { has: page.locator('#stx-ledger-branch-list') }).locator('.sov-card__sub');
        assert.equal((await sectionSub.evaluate((el) => el.textContent)).trim(), '3 showrooms · 1 with no data · open → close per category');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `No horizontal overflow with the notice at ${width}.`);
        await page.mouse.move(0, 0);
        await page.screenshot({ path: path.join(output, `daily-ledger-coverage-${width}.png`), fullPage: true, animations: 'disabled' });
        if (width === 1440) {
            await desktopBar().getByRole('combobox', { name: 'Showroom' }).click();
            await page.getByRole('option', { name: 'A01 · Alpha', exact: true }).waitFor();
            const missingOption = page.getByRole('option', { name: 'D04 · Delta · no data', exact: true });
            await missingOption.waitFor();
            await Promise.all([
                page.waitForResponse((response) => response.url().includes('/api/stock/daily-ledger?') && new URL(response.url()).searchParams.get('branchId') === '4'),
                missingOption.click(),
            ]);
            const empty = ledgerPage().locator('.entity-empty');
            await empty.getByText('No data for this date', { exact: true }).waitFor();
            assert.equal((await empty.locator('.entity-empty__hint').innerText()).trim(),
                'The ledger for 13-Sep-2026 was built without D04 · Delta, so it has no figures for this date. Choose another showroom or date.');
            assert.equal(await ledgerPage().locator('.kpi').count(), 0, 'No zero KPIs for the missing showroom.');
            await desktopBar().getByRole('combobox', { name: 'Showroom' }).click();
            await page.getByRole('option', { name: 'D04 · Delta · no data', exact: true }).waitFor();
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
    await ledgerPage().getByText('Verified inward', { exact: true }).waitFor();
    await desktopBar().getByRole('combobox', { name: 'Showroom' }).click();
    const closedOption = page.getByRole('option', { name: 'E05 · Epsilon · Closed showroom', exact: true });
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
    await ledgerPage().getByText('Verified inward', { exact: true }).waitFor();
    assert.match(await desktopBar().getByRole('combobox', { name: 'Showroom' }).innerText(), /E05 · Epsilon · Closed showroom/,
        'The control keeps the closed label while the closed showroom is selected.');
    assert.match(await ledgerPage().locator('.ledger-total__label').innerText(), /E05 · Epsilon · Closed showroom/,
        'and the figures on screen say which showroom they answer for.');

    /* TODAY: the server does not offer it, and the page must not carry it over
       from the remembered list — nothing current may be filed against a closed
       showroom. The dangling selection falls back to All showrooms. */
    await page.goto(`${base}/stock/daily-ledger?date=${istToday()}`, { waitUntil: 'domcontentloaded' });
    await ledgerPage().getByText('Verified inward', { exact: true }).waitFor();
    await desktopBar().getByRole('combobox', { name: 'Showroom' }).click();
    await page.getByRole('option', { name: 'A01 · Alpha', exact: true }).waitFor();
    const todayOptionLabels = await page.getByRole('option').allInnerTexts();
    report.measurements.closedShowroomOptionsToday = todayOptionLabels;
    assert.equal(todayOptionLabels.filter((label) => label.includes('Closed showroom')).length, 0,
        `A closed showroom is never offered for today: ${JSON.stringify(todayOptionLabels)}`);
    assert.equal(todayOptionLabels.filter((label) => label.includes('E05')).length, 0,
        'not even unlabelled, and not from the remembered list');
    await page.keyboard.press('Escape');
    assert.match(await desktopBar().getByRole('combobox', { name: 'Showroom' }).innerText(), /All showrooms/,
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
