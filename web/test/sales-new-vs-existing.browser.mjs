/* OB-22 — new vs existing customer business, in the browser.
 *
 * Owner decision, 20-Sep-2026 (OWNER_DECISIONS_2026-09-14.md, eleventh batch).
 * Every /api call is answered with synthetic data; every other origin is
 * blocked. Both surfaces the owner asked for are covered:
 *   - the Sales Dashboard card: the three buckets for sales AND for Kitty
 *     separately, count and value, the basis toggle, the basis named on
 *     screen, the warning that the rows do not add up, the history window as
 *     the section's provenance line, and its own loading / empty / error
 *     states;
 *   - the card's own showroom table: the canonical fixed 50 rows with a REAL
 *     server page, so a company-wide bucket total never sits over a silently
 *     truncated list;
 *   - the basis note: a viewer whose C360 scope is not the whole business is
 *     told, beside the basis, that the history stopped at their own showrooms
 *     (the report would otherwise print "New to Sunaar" over a figure that is
 *     not first-purchase-anywhere);
 *   - the showroom register's New-customers figure (OB-22 item 3);
 *   - an RSO reads the card for their OWN customers (owner decision
 *     25-Sep-2026, "as per hierarchy"): the card is titled "My customers",
 *     prints the server's own words for whose customers these are, and shows
 *     the figure instead of "Not available for your role";
 *   - the phone layout probe with the card and a showroom row open;
 *   - the Customer MIS section: the showroom-wise and RSO-wise table with a
 *     server-side search, sort and the canonical fixed 50 rows, and an export
 *     whose rights are the view's because it reads the SAME endpoint.
 * Both pages are read-only: the ONE write allowed is the realtime stream
 * ticket, and any other write fails the fixture.
 *
 *   SUNAAR_QA_BASE=http://127.0.0.1:5613 node web/test/sales-new-vs-existing.browser.mjs
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import { sweepPhoneLayout } from './helpers/mobile-probe.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES
    || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5613';
const out = evidenceDir();
const report = { fixtureOnly: true, checks: [], pageErrors: [], requests: [], unexpectedWrites: [] };

const user = { id: 999996, role: 'super_admin', account_type: 'admin', full_name: 'New vs existing QA', role_display: 'Super Admin' };
const RANGE = { from: '2026-09-01', to: '2026-09-20' };
const emptyEnvelope = { rows: [], data: [], items: [], total: 0, pages: 0, page: 1, perPage: 50 };

/* 55 showrooms and 3 RSOs, so the branch grain needs a second page of 50 and
   the RSO grain does not. Every figure differs between the two bases, so a
   toggle that did nothing would fail. */
const SHOWROOMS = Array.from({ length: 55 }, (_, index) => ({
    code: `S${String(index + 1).padStart(2, '0')}`, name: `Synthetic showroom ${index + 1}`, activeSince: '2024-01-01',
}));
const bucket = (customers, bills, value, kittyAccounts, kittyValue) => ({
    bills, value, customers, kittyAccounts, kittyValue,
});
/* The company figures. "New to this showroom" counts one person twice, so it
   has MORE new customers and more new sales than "New to Sunaar" - exactly the
   double count the card warns about. */
const COMPANY = {
    sunaar: {
        new: bucket(12, 18, 180000, 3, 30000),
        existing: bucket(40, 61, 610000, 5, 50000),
        history_unknown: bucket(7, 9, 90000, 1, 10000),
    },
    showroom: {
        new: bucket(19, 27, 270000, 4, 40000),
        existing: bucket(33, 52, 520000, 4, 40000),
        history_unknown: bucket(7, 9, 90000, 1, 10000),
    },
};
const rowFor = (label, name, empCode, index, basis) => {
    const scale = (value) => Math.round(value / (index + 2));
    const source = COMPANY[basis];
    const shape = (key) => bucket(Math.max(0, source[key].customers - index), Math.max(0, source[key].bills - index),
        scale(source[key].value), Math.max(0, source[key].kittyAccounts - index), scale(source[key].kittyValue));
    const buckets = { new: shape('new'), existing: shape('existing'), history_unknown: shape('history_unknown') };
    return {
        key: empCode == null ? `B:${index + 1}` : `R:${empCode}:${label}`,
        branchId: empCode == null ? index + 1 : null,
        label, name, empCode, buckets,
        totals: { bills: buckets.new.bills + buckets.existing.bills + buckets.history_unknown.bills,
            value: buckets.new.value + buckets.existing.value + buckets.history_unknown.value },
    };
};
const RSOS = [['Asha Kumari', 11], ['Bhavya Rao', 22], ['Chandni Devi', 33]];

const nveResponse = (params) => {
    const basis = params.get('basis') === 'showroom' ? 'showroom' : 'sunaar';
    const grain = params.get('groupBy') === 'rso' ? 'rso' : 'branch';
    const term = String(params.get('q') || '').trim().toUpperCase();
    const all = params.get('all') === '1';
    let rows = grain === 'branch'
        ? SHOWROOMS.map((showroom, index) => rowFor(showroom.code, showroom.name, null, index, basis))
        : RSOS.map(([name, code], index) => rowFor(name, null, code, index, basis));
    if (term) {
        rows = rows.filter((row) => row.label.toUpperCase().includes(term)
            || String(row.name || '').toUpperCase().includes(term) || String(row.empCode ?? '').includes(term));
    }
    if (params.get('sortBy') === 'label_asc') rows = [...rows].sort((a, b) => a.label.localeCompare(b.label));
    if (params.get('sortBy') === 'value_desc') rows = [...rows].sort((a, b) => b.totals.value - a.totals.value);
    const total = rows.length;
    const pages = Math.max(1, Math.ceil(total / 50));
    const page = Math.min(Math.max(1, Number(params.get('page')) || 1), pages);
    return {
        range: RANGE, basis,
        basisLabel: basis === 'sunaar' ? 'New to Sunaar' : 'New to this showroom',
        groupBy: grain, page: all ? 1 : page, perPage: 50, total, pages: all ? 1 : pages,
        sortBy: params.get('sortBy') || 'new_value_desc', sortLabel: 'New-customer sales, high to low',
        query: term, truncated: false,
        buckets: COMPANY[basis],
        totals: {
            bills: 88, value: 880000, customers: 59, kittyAccounts: 9,
            unlinkedBills: 4, unlinkedValue: 40000,
        },
        rows: all ? rows : rows.slice((page - 1) * 50, page * 50),
        showrooms: SHOWROOMS,
        history: { configuredStart: '2024-01-01', state: 'configured', asOf: RANGE.to, rule: 'effective start per showroom' },
        links: { status: 'ok' },
        /* Set for any viewer whose scope is not the whole business. */
        basisNote: nveScopeMode === 'authorized_showrooms' ? 'across the showrooms you can see' : null,
        metadata: { customersAdditive: false, containsCustomerIdentity: false, kittyIncludedInSales: false,
            kittyValueBasis: 'kitty.scheme_customer_accounts.scheme_amount',
            rosterFilter: 'rows_is_active_true__history_unfiltered',
            scopeLimitsHistory: nveScopeMode === 'authorized_showrooms',
            scope: nveScopeMode },
    };
};

let nveMode = 'ok';
let nveScopeMode = 'full_business';
/* 'slow' holds the card's read until releaseNve(), so its loading frame can be read. */
let nveHold = null;
let releaseNve = () => {};
await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' }).catch(() => chromium.launch({ headless: true }));
let page;
try {
    await fs.mkdir(out, { recursive: true });
    const context = await browser.newContext({ timezoneId: 'Asia/Kolkata', reducedMotion: 'reduce' });
    await context.addInitScript((fixtureUser) => {
        localStorage.setItem('sunaar.token', 'isolated-test-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(fixtureUser));
    }, user);
    const handleRoute = async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/api')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        const live = answerLiveEvents(route);
        if (live) return live;
        const endpoint = url.pathname.slice(4);
        /* Both pages are read-only: the realtime ticket above is the only write. */
        if (request.method() !== 'GET') {
            report.unexpectedWrites.push(`${request.method()} ${endpoint}`);
            return route.fulfill({ status: 405, json: { message: 'This fixture allows no write but the live-events ticket.' } });
        }
        let data = emptyEnvelope;
        if (endpoint === '/auth/me') data = { user };
        else if (endpoint === '/sales/new-vs-existing') {
            report.requests.push({ endpoint: 'new-vs-existing', ...Object.fromEntries(url.searchParams) });
            if (nveMode === 'slow') await nveHold;
            if (nveMode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic customer history unavailable' } });
            if (nveMode === 'empty') {
                data = { ...nveResponse(url.searchParams), rows: [], total: 0, pages: 1,
                    totals: { bills: 0, value: 0, customers: 0, kittyAccounts: 0, unlinkedBills: 0, unlinkedValue: 0 } };
            } else data = nveResponse(url.searchParams);
        } else if (endpoint === '/sales/showrooms-range') {
            /* Two showrooms, so the New-customers column has rows to render. */
            data = { page: 1, pages: 1, total: 2, perPage: 50,
                rows: [1, 2].map((index) => ({
                    _branch_id: index, branch_code: SHOWROOMS[index - 1].code, branch_name: SHOWROOMS[index - 1].name,
                    value: 100000 * index, bills: 10 * index, pieces: 20 * index, avg_ticket: 10000,
                    ratio_pct: 50, coverage: true, coverage_state: 'data_present', active_since: '2024-01-01', by_category: [],
                })),
                filteredTotal: { value: 300000, bills: 30, pieces: 60 },
                coverage: { observedShowrooms: 2, eligibleShowrooms: 2 } };
        } else if (endpoint === '/sales/reporting-roster') {
            data = { roster: SHOWROOMS.map((row, index) => ({ id: index + 1, code: row.code, name: row.name, active_since: row.activeSince, selected: true })),
                selection: { branchCodes: [], valid: true } };
        } else if (endpoint === '/crm/customers/filter-options') {
            data = { showrooms: SHOWROOMS.map((row, index) => ({ branch_id: index + 1, code: row.code, name: row.name })),
                owners: [], access_scope: 'full_business', sections: { showrooms: 'ok', owners: 'ok' } };
        }
        return route.fulfill({ status: 200, json: data });
    };
    await context.route('**/*', handleRoute);
    page = await context.newPage();
    page.setDefaultTimeout(30000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));

    const lastRequest = () => report.requests.at(-1);
    const nveCard = () => page.getByRole('region', { name: 'New vs existing customers', exact: true });
    const text = async (locator) => (await locator.innerText()).replace(/\s+/g, ' ').trim();
    const salesUrl = `${base}/sales/dashboard?from=${RANGE.from}&to=${RANGE.to}`;

    /* The Customer MIS section runs first, then the Sales Dashboard card
       (sections 1-3), restored 25-Sep-2026. */
    /* ── 4. The Customer MIS section ─────────────────────────────────────── */
    await page.setViewportSize({ width: 1440, height: 1000 });
    /* The SAME qualification is printed here, so the two surfaces cannot say
       different things about what the basis covered. */
    nveScopeMode = 'authorized_showrooms';
    await page.goto(`${base}/crm/customer-mis?from=${RANGE.from}&to=${RANGE.to}`);
    const scopedToggle = page.getByRole('button', { name: /New vs Existing Customers/ });
    await scopedToggle.waitFor();
    await scopedToggle.click();
    await page.locator('[data-nve-scope-note]').first().waitFor();
    assert.equal(await text(page.locator('[data-nve-scope-note]').first()), 'across the showrooms you can see');
    nveScopeMode = 'full_business';
    await page.goto(`${base}/crm/customer-mis?from=${RANGE.from}&to=${RANGE.to}`);
    const misToggle = page.getByRole('button', { name: /New vs Existing Customers/ });
    await misToggle.waitFor();
    await misToggle.click();
    const misSection = page.getByRole('region', { name: 'New vs Existing Customers', exact: true });
    await misSection.waitFor();
    await misSection.getByText('S01', { exact: false }).first().waitFor();
    assert.equal(await page.locator('#customer-mis-nve .ax-list-card').count(), 50, 'the canonical fixed 50 rows');
    assert.match(await text(misSection.locator('[data-nve-basis-note]')), /Basis: New to Sunaar/);
    assert.match(await text(misSection.locator('[data-nve-basis-note]')), /History covers 01-Jan-2024/i);
    assert.match(await text(misSection.locator('[data-nve-company="new"]')), /12 customers/);
    assert.match(await text(misSection.locator('[data-nve-company="history_unknown"]')), /7 customers/);
    /* Page 2 is a SERVER page. */
    await misSection.getByRole('button', { name: 'Next page', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('#customer-mis-nve .ax-list-card').length > 0);
    await page.waitForTimeout(300);
    assert.equal(lastRequest().page, '2', 'the page number goes to the server');
    /* The RSO grain is the same endpoint with another groupBy. */
    await page.getByRole('combobox', { name: 'New vs existing grain', exact: true }).click();
    await page.getByRole('option', { name: 'RSO-wise', exact: true }).click();
    await misSection.getByText('Asha Kumari', { exact: false }).first().waitFor();
    assert.equal(lastRequest().groupBy, 'rso');
    assert.equal(lastRequest().page, '1', 'a new grain returns to page 1');
    /* The search is the server's. */
    await misSection.getByRole('searchbox', { name: 'Search new vs existing rows', exact: true }).fill('bhavya');
    await page.waitForFunction(() => document.querySelectorAll('#customer-mis-nve .ax-list-card').length === 1);
    assert.equal(lastRequest().q, 'bhavya');
    /* And so is the sort. */
    await page.getByRole('combobox', { name: 'Sort new vs existing rows', exact: true }).click();
    await page.getByRole('option', { name: 'Name, A to Z', exact: true }).click();
    await page.waitForTimeout(400);
    assert.equal(lastRequest().sortBy, 'label_asc');
    report.checks.push('Customer MIS section: showroom-wise and RSO-wise, fixed 50 rows, server-side page, grain, search and sort');

    /* ── 5. The export reads the SAME endpoint, so rights equal the view ── */
    await misSection.getByRole('searchbox', { name: 'Search new vs existing rows', exact: true }).fill('');
    await page.waitForTimeout(400);
    const downloading = page.waitForEvent('download');
    await misSection.getByRole('button', { name: 'Export CSV', exact: true }).click();
    const download = await downloading;
    const csv = await fs.readFile(await download.path(), 'utf8');
    const exportRequest = lastRequest();
    assert.equal(exportRequest.all, '1', 'the export is the same read without the page window');
    assert.equal(exportRequest.groupBy, 'rso', 'and carries exactly the grain on screen');
    assert.match(csv, /^\uFEFF?# Report,New vs existing customer business/);
    assert.match(csv, /# Filter: Basis,New to Sunaar/);
    assert.match(csv, /# Buckets,"New, Existing and History unknown/);
    assert.match(csv, /# Kitty,/);
    assert.match(csv, /# Export rights,Equal to view rights/);
    assert.match(csv, /RSO,Name,Employee code/);
    assert.match(csv, /Asha Kumari/);
    await page.screenshot({ path: path.join(out, 'new-vs-existing-mis-1440.png'), fullPage: true });
    report.checks.push('the export is the same endpoint with all=1 and opens with the Report info preamble');

    /* ── 1-3. The Sales Dashboard card ────────────────────────────────── */
    /* Restored 25-Sep-2026 (owner: every role within its scope, SD-01..04):
       the card is an anvatrix section (#sov-new-vs-existing) with Stat tiles,
       RecordList showroom cards and a Pager; the register's New-customers
       figure is a card fact. Each check below is a hard assertion again. */
    const section = page.locator('#sov-new-vs-existing');
    const cardReads = () => report.requests.filter((request) => request.endpoint === 'new-vs-existing' && request.all !== '1');
    await page.setViewportSize({ width: 1440, height: 1000 });
    report.requests.length = 0;
    await page.goto(salesUrl);
    await page.locator('#sov-showrooms').waitFor();

    /* ── 1. The Sales Dashboard card ─────────────────────────────────────── */
    await nveCard().waitFor();
    await nveCard().locator('[data-nve-sales="new"]').waitFor();
    const opening = cardReads()[0];
    assert.equal(opening.basis, 'sunaar', 'the card opens on "New to Sunaar"');
    assert.equal(opening.from, RANGE.from);
    assert.equal(opening.to, RANGE.to);
    assert.equal(opening.groupBy, 'branch');
    /* The three buckets, for SALES: count and value, each on its own tile. */
    for (const [key, customers] of [['new', 12], ['existing', 40], ['history_unknown', 7]]) {
        const card = nveCard().locator(`[data-nve-sales="${key}"]`);
        assert.equal(await card.count(), 1, `${key} has a sales tile`);
        assert.match(await text(card), new RegExp(`${customers} customers`), `${key} states its customer count`);
    }
    assert.equal(await text(nveCard().locator('[data-nve-sales="new"] .ax-stat-value')), '₹1.8L', 'the new bucket shows its value, not only a count');
    assert.equal(await nveCard().locator('[data-nve-sales="new"] .ax-stat-value').getAttribute('title'), '₹1,80,000', 'with the exact rupees behind it');
    /* Kitty is a SEPARATE strip, never added into the sales figures. */
    for (const key of ['new', 'existing', 'history_unknown']) {
        assert.equal(await nveCard().locator(`[data-nve-kitty="${key}"]`).count(), 1, `${key} has its own Kitty tile`);
    }
    assert.match(await text(nveCard().locator('[data-nve-kitty="new"]')), /3 accounts/);
    assert.match(await text(nveCard()), /scheme_amount/, 'the Kitty value names its source column');
    assert.match(await text(nveCard()), /never inside them/i, 'and says Kitty is beside sales');
    /* The basis is NAMED, and the warning is on screen, not in a title. */
    assert.match(await text(nveCard().locator('[data-nve-basis-note]')), /Basis: New to Sunaar/);
    assert.match(await text(nveCard().locator('[data-nve-basis-note]')), /do not add up to the company total/);
    /* The history window is the section's own provenance line. */
    assert.match(await text(section.locator('.ax-section-sub--provenance').first()), /History covers 01-Jan-2024/i);
    /* Bills that belong to no bucket are reported so the figures reconcile. */
    assert.match(await text(nveCard()), /Bills without a customer: 4 · ₹40K/);
    report.checks.push('Sales Dashboard card: three buckets for sales and for Kitty, count and value (exact ₹ in the title), basis named, warning shown, history provenance, unlinked bills stated');

    /* ── 1b. The card's showroom rows are a REAL server page ─────────────── */
    /* 55 showrooms and a fixed 50-row page: the bucket tiles above are
       company-wide, so a list that silently stopped at fifty would invite the
       reader to treat the visible rows as the whole company. */
    const cardRows = section.locator('.ax-list-card');
    await page.waitForFunction(() => document.querySelectorAll('#sov-new-vs-existing .ax-list-card').length === 50);
    assert.equal(await cardRows.count(), 50, 'the canonical fixed 50 rows');
    assert.match(await text(cardRows.first().locator('.ax-list-head')), /S01 · Synthetic showroom 1/);
    const nextInCard = section.getByRole('button', { name: 'Next page', exact: true });
    assert.equal(await nextInCard.count(), 1, 'and a pagination control, so every showroom is reachable');
    await nextInCard.click();
    await page.waitForFunction(() => document.querySelectorAll('#sov-new-vs-existing .ax-list-card').length === 5);
    assert.equal(cardReads().at(-1).page, '2', 'the page number goes to the server, it is not a browser-side slice');
    assert.equal(await cardRows.count(), 5, 'page 2 holds the remaining five showrooms');
    /* A row opens to its buckets, with the exact sales first. */
    await cardRows.first().locator('.ax-list-head').click();
    assert.match(await text(cardRows.first().locator('.ax-list-facts')), /Exact sales ?₹[\d,]+.*New ?\d+ · ₹.*Existing ?\d+ · ₹.*History unknown.*Sales ?₹/);
    await section.getByRole('button', { name: 'Previous page', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('#sov-new-vs-existing .ax-list-card').length === 50);
    report.checks.push('the card\'s showroom rows are the fixed 50 with a real server page, so the company totals never sit over a truncated list');

    /* ── 1c. OB-22 item (3): the showroom register's New-customers figure ── */
    const register = page.locator('#sov-showrooms');
    const s01 = register.locator('.ax-list-card').filter({ has: page.locator('.ax-list-title', { hasText: /^S01$/ }) });
    await s01.locator('.ax-list-head').click();
    const newFact = s01.locator('.ax-list-facts > div').filter({ has: page.locator('.ax-list-fact-k', { hasText: /^New customers$/ }) });
    /* 55 showrooms are two card pages, so the register reads every showroom once (all=1). */
    await newFact.locator('.ax-list-fact-v', { hasText: '12 · ₹90K' }).waitFor();
    assert.ok(report.requests.some((request) => request.endpoint === 'new-vs-existing' && request.all === '1' && request.basis === 'sunaar'),
        'the register reads every showroom with all=1');
    assert.match(await text(register), /New customers is the New to Sunaar bucket/, 'the register names the basis');
    assert.match(await text(register), /do not add up to the company total/, 'and repeats the non-additive warning');
    report.checks.push('OB-22 item 3: each register showroom carries its New customers figure, the basis named and the non-additive warning');

    /* ── 2. The basis toggle really changes the answer ───────────────────── */
    const newSales = () => text(nveCard().locator('[data-nve-sales="new"] .ax-stat-value'));
    const beforeToggle = await newSales();
    assert.equal(await nveCard().locator('[data-nve-basis="sunaar"]').getAttribute('title'), 'First purchase anywhere, following linked customer IDs');
    await nveCard().locator('[data-nve-basis="showroom"]').click();
    await page.waitForFunction(() => document.querySelector('[data-nve-basis-note]')?.textContent?.includes('New to this showroom'));
    const toggled = cardReads().at(-1);
    assert.equal(toggled.basis, 'showroom', 'the basis goes to the server, it is not a browser-side relabel');
    assert.equal(toggled.page, '1', 'a new basis starts its rows at page 1');
    assert.notEqual(await newSales(), beforeToggle, 'and the figure changes with it');
    assert.match(await text(nveCard().locator('[data-nve-basis-note]')), /Basis: New to this showroom/);
    assert.equal(await nveCard().locator('[data-nve-basis="showroom"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await nveCard().locator('[data-nve-basis="sunaar"]').getAttribute('aria-pressed'), 'false');
    await nveCard().locator('[data-nve-basis="sunaar"]').click();
    await page.waitForFunction(() => document.querySelector('[data-nve-basis-note]')?.textContent?.includes('New to Sunaar'));
    report.checks.push('the basis toggle is a server round trip: the request carries it, the figures change, aria-pressed follows');

    /* ── 2b. The basis is qualified when the history is not the whole firm ─ */
    /* "New to Sunaar" means first purchase ANYWHERE. For a viewer whose C360
       scope is their own showrooms the history stops there, so the label must
       not be printed bare - the same customer can read new to them and
       existing to a super admin. */
    nveScopeMode = 'authorized_showrooms';
    await page.goto(salesUrl);
    await nveCard().locator('[data-nve-sales="new"]').waitFor();
    assert.equal(await text(nveCard().locator('[data-nve-scope-note]')), 'across the showrooms you can see');
    assert.match(await text(nveCard().locator('[data-nve-basis-note]')),
        /Basis: New to Sunaar \(across the showrooms you can see\)/);
    nveScopeMode = 'full_business';
    await page.goto(salesUrl);
    await nveCard().locator('[data-nve-sales="new"]').waitFor();
    assert.equal(await nveCard().locator('[data-nve-scope-note]').count(), 0,
        'a whole-business viewer reads the basis unqualified, because for them it really is the whole firm');
    report.checks.push('a viewer who cannot see the whole firm is told so beside the basis; a full-business viewer is not');

    /* ── 3. Its own loading, error and empty states ──────────────────────── */
    nveMode = 'slow';
    nveHold = new Promise((resolve) => { releaseNve = resolve; });
    await page.goto(salesUrl);
    await section.locator('.ax-skel-group').waitFor();
    assert.doesNotMatch(await text(section), /No data|No observed customer business|₹0\b/, 'a loading card claims nothing');
    nveMode = 'ok';
    releaseNve();
    await nveCard().locator('[data-nve-sales="new"]').waitFor();
    nveMode = 'error';
    await page.goto(salesUrl);
    await section.getByRole('alert').first().waitFor({ timeout: 60000 });
    assert.match(await text(section), /New vs existing customers could not load/);
    assert.match(await text(section), /Every other figure on this page is unaffected/);
    assert.ok(await page.locator('#sov-targets').count() > 0 && await page.locator('#sov-showrooms').count() > 0,
        'one failed customer read never hides the rest of the page');
    const failedReads = cardReads().length;
    nveMode = 'ok';
    await section.getByRole('button', { name: 'Retry new vs existing', exact: true }).click();
    await nveCard().locator('[data-nve-sales="new"]').waitFor();
    assert.ok(cardReads().length > failedReads, 'Retry reads again');
    nveMode = 'empty';
    await page.goto(salesUrl);
    await section.getByText('No observed customer business', { exact: false }).first().waitFor();
    assert.doesNotMatch(await text(section), /₹0\b/, 'an empty period is not dressed up as a zero figure');
    nveMode = 'ok';
    report.checks.push('the card has its own loading (no figure), error with Retry new vs existing, and empty states');

    /* ── 3b. The RSO: their OWN customers (owner decision 25-Sep-2026) ───── */
    /* The server narrows the window to the bills that carry the RSO's sales
       lines and their own Kitty (crmCustomerMis.service.js); the figures here
       differ from the company's, so a card still showing those would fail. */
    const rsoUser = { ...user, id: 999995, role: 'user', account_type: 'staff', full_name: 'RSO QA', role_display: 'RSO' };
    const rsoRows = [
        { new: bucket(2, 3, 25000, 1, 5000), existing: bucket(3, 4, 40000, 0, 0), history_unknown: bucket(1, 1, 9000, 0, 0) },
        { new: bucket(1, 1, 20000, 0, 0), existing: bucket(2, 2, 20000, 0, 0), history_unknown: bucket(0, 0, 0, 0, 0) },
    ].map((buckets, index) => ({
        key: `B:${index + 1}`, branchId: index + 1, label: SHOWROOMS[index].code, name: SHOWROOMS[index].name, empCode: null, buckets,
        totals: { bills: buckets.new.bills + buckets.existing.bills + buckets.history_unknown.bills,
            value: buckets.new.value + buckets.existing.value + buckets.history_unknown.value },
    }));
    const rsoNveResponse = (params) => ({
        ...nveResponse(params),
        page: 1, pages: 1, total: rsoRows.length, rows: rsoRows, showrooms: SHOWROOMS.slice(0, 2),
        buckets: { new: bucket(3, 4, 45000, 1, 5000), existing: bucket(5, 6, 60000, 0, 0), history_unknown: bucket(1, 1, 9000, 0, 0) },
        totals: { bills: 11, value: 114000, customers: 9, kittyAccounts: 1, unlinkedBills: 1, unlinkedValue: 7000 },
        basisNote: 'across the showrooms you can see',
        customerScope: { key: 'own_bills', label: 'My customers',
            note: 'The customers on the bills that carry your sales lines, and your own Kitty enrolments. '
                + 'Sales values count your own lines only. '
                + 'New or existing is still decided by every earlier purchase in the showrooms you can see.' },
        metadata: { customersAdditive: false, containsCustomerIdentity: false, kittyIncludedInSales: false,
            scope: 'own_and_assigned_customers', scopeLimitsHistory: true,
            rsoAttribution: 'bill_with_a_sale_line_of_the_rso__kitty_account_of_the_rso', rsoValue: 'own_sale_lines_only' },
    });
    /* 'no_emp_code': the server's refusal of an RSO account without an employee
       code (crmCustomerMis.service.js NEW_VS_EXISTING_NO_EMP_CODE), word for word. */
    let rsoNveMode = 'ok';
    const NO_EMP_CODE = 'Your account has no employee code, so your own customers cannot be identified. '
        + 'Ask an administrator to add your employee code.';
    const rsoRoute = async (route) => {
        const url = new URL(route.request().url());
        const pathname = url.pathname;
        if (pathname === '/api/auth/me') return route.fulfill({ status: 200, json: { user: rsoUser } });
        if (pathname === '/api/sales/new-vs-existing') {
            report.requests.push({ endpoint: 'new-vs-existing', viewer: 'rso', ...Object.fromEntries(url.searchParams) });
            if (rsoNveMode === 'no_emp_code') return route.fulfill({ status: 403, json: { message: NO_EMP_CODE } });
            return route.fulfill({ status: 200, json: rsoNveResponse(url.searchParams) });
        }
        /* The server labels an RSO's targets as the whole showroom's. */
        if (pathname === '/api/targets/dashboard') {
            return route.fulfill({ status: 200, json: { stores: [], rsos: [], selection: { valid: true, branchCodes: [] },
                storeScope: { scope: 'showroom_total', viewerSalesScope: 'own_sales', label: 'Showroom total (all RSOs)' } } });
        }
        return handleRoute(route);
    };
    {
        const rsoContext = await browser.newContext({ timezoneId: 'Asia/Kolkata', reducedMotion: 'reduce' });
        await rsoContext.addInitScript((fixtureUser) => {
            localStorage.setItem('sunaar.token', 'isolated-test-fixture');
            localStorage.setItem('sunaar.user', JSON.stringify(fixtureUser));
        }, rsoUser);
        await rsoContext.route('**/*', rsoRoute);
        const rsoPage = await rsoContext.newPage();
        rsoPage.on('pageerror', (error) => report.pageErrors.push(`rso: ${error.message}`));
        await rsoPage.goto(salesUrl);
        /* The card is titled as theirs, so it is never read as the showroom's. */
        const rsoCard = rsoPage.getByRole('region', { name: 'New vs existing customers · My customers', exact: true });
        await rsoCard.locator('[data-nve-sales="new"]').waitFor();
        const rsoRead = report.requests.filter((request) => request.viewer === 'rso' && request.all !== '1').at(-1);
        assert.ok(rsoRead, 'the RSO\'s card reads the endpoint');
        assert.equal(rsoRead.basis, 'sunaar');
        assert.equal(rsoRead.groupBy, 'branch');
        assert.equal(await rsoCard.getByText('Not available for your role', { exact: true }).count(), 0, 'no longer refused');
        assert.doesNotMatch(await text(rsoCard), /showroom-wide figure/);
        /* The server's own words for whose customers these are. */
        assert.match(await text(rsoCard.locator('[data-nve-own]')),
            /^My customers: The customers on the bills that carry your sales lines, and your own Kitty enrolments\. Sales values count your own lines only\. New or existing is still decided by every earlier purchase in the showrooms you can see\.$/);
        /* Their own figure, not the company's (12 customers / ₹1.8L). */
        assert.match(await text(rsoCard.locator('[data-nve-sales="new"]')), /3 customers · 4 bills/);
        assert.equal(await text(rsoCard.locator('[data-nve-sales="new"] .ax-stat-value')), '₹45K');
        assert.match(await text(rsoCard.locator('[data-nve-kitty="new"]')), /1 account/);
        assert.match(await text(rsoCard.locator('[data-nve-basis-note]')), /Basis: New to Sunaar \(across the showrooms you can see\)/);
        assert.equal(await rsoCard.locator('[data-nve-basis]').count(), 2, 'the basis toggle, as for every other role');
        assert.equal(await rsoCard.locator('.ax-list-card').count(), 2, 'their showrooms, one card each');
        assert.match(await text(rsoCard), /Bills without a customer: 1 · ₹7K/);
        /* The register's New-customers figure is theirs too, and says so. */
        const rsoRegister = rsoPage.locator('#sov-showrooms');
        const rsoS01 = rsoRegister.locator('.ax-list-card').filter({ has: rsoPage.locator('.ax-list-title', { hasText: /^S01$/ }) });
        await rsoS01.locator('.ax-list-head').click();
        await rsoS01.locator('.ax-list-facts > div').filter({ has: rsoPage.locator('.ax-list-fact-k', { hasText: /^New customers$/ }) })
            .locator('.ax-list-fact-v', { hasText: '2 · ₹25K' }).waitFor();
        assert.match(await text(rsoRegister), /New customers is the New to Sunaar bucket of your own customers \(across the showrooms you can see\)/);
        /* SD-19: the RSO's targets and Kitty are labelled as the whole showroom. */
        const scopeBanner = rsoPage.locator('#sov-targets .ax-banner', { has: rsoPage.locator('.ax-banner-title', { hasText: /^Showroom total \(all RSOs\)$/ }) });
        assert.match(await text(scopeBanner), /covers every RSO in your showroom; the sales figures show your own sales/);
        assert.match(await text(rsoPage.locator('#sov-kitty .ax-section-sub').first()), /Showroom total \(all RSOs\) · your whole showroom/);
        /* An RSO account with no employee code: the card says the server's
           reason, offers no retry that could never succeed, and shows no figure. */
        rsoNveMode = 'no_emp_code';
        await rsoPage.goto(salesUrl);
        const refusal = rsoCard.getByRole('alert').first();
        await refusal.waitFor({ timeout: 60000 });
        assert.equal(await text(refusal.locator('.ax-banner-title')), 'New vs existing customers is not available');
        assert.match(await text(refusal), /Your account has no employee code, so your own customers cannot be identified\. Ask an administrator to add your employee code\. Every other figure on this page is unaffected\./);
        assert.equal(await rsoCard.getByRole('button', { name: 'Retry new vs existing', exact: true }).count(), 0, 'no retry on a refusal');
        assert.doesNotMatch(await text(rsoCard), /₹0\b|No observed customer business|could not load/);
        const refusedS01 = rsoPage.locator('#sov-showrooms .ax-list-card').filter({ has: rsoPage.locator('.ax-list-title', { hasText: /^S01$/ }) });
        await refusedS01.locator('.ax-list-head').click();
        const refusedFact = refusedS01.locator('.ax-list-facts > div').filter({ has: rsoPage.locator('.ax-list-fact-k', { hasText: /^New customers$/ }) });
        assert.doesNotMatch(await text(refusedFact.locator('.ax-list-fact-v')), /^0\b|₹0\b/, 'the register never reads a refusal as zero');
        rsoNveMode = 'ok';
        await rsoContext.close();
        report.checks.push('RSO: the card is titled My customers, reads the endpoint and shows their own figures with the server\'s words, the register\'s New customers is theirs, and targets and Kitty say they are the whole showroom');
        report.checks.push('RSO without an employee code: the card shows the server\'s reason, no retry and no figure');
    }

    /* ── Phone layout (owner, 24-Sep-2026) with the card and a showroom row open ─ */
    {
        const touch = await browser.newContext({ timezoneId: 'Asia/Kolkata', reducedMotion: 'reduce', hasTouch: true });
        await touch.addInitScript((fixtureUser) => {
            localStorage.setItem('sunaar.token', 'isolated-test-fixture');
            localStorage.setItem('sunaar.user', JSON.stringify(fixtureUser));
        }, user);
        await touch.route('**/*', handleRoute);
        const phone = await touch.newPage();
        phone.on('pageerror', (error) => report.pageErrors.push(`phone: ${error.message}`));
        report.phoneLayout = [];
        await sweepPhoneLayout(phone, 'sales dashboard, new vs existing open', {
            results: report.phoneLayout,
            open: async () => {
                await phone.goto(salesUrl);
                const phoneCard = phone.locator('#sov-new-vs-existing');
                await phoneCard.locator('[data-nve-sales="new"]').waitFor();
                /* No hover on a phone: the exact rupees are in the tile's caption. */
                assert.match(await text(phoneCard.locator('[data-nve-sales="new"] .ax-stat-foot')), /12 customers · 18 bills · exact ₹1,80,000/);
                await phoneCard.locator('.ax-list-card').first().locator('.ax-list-head').click();
                await phoneCard.locator('.ax-list-card').first().locator('.ax-list-body').waitFor({ state: 'visible' });
                /* ...and in the opened row, beside each bucket's compact figure. */
                const firstNew = phoneCard.locator('.ax-list-card').first().locator('.ax-list-facts > div')
                    .filter({ has: phone.locator('.ax-list-fact-k', { hasText: /^New$/ }) });
                assert.equal(await text(firstNew.locator('.ax-list-fact-v')), '12 · ₹90K · exact ₹90,000');
            },
        });
        await touch.close();
        /* The RSO's page on a phone: their own card and the showroom-total targets. */
        const rsoTouch = await browser.newContext({ timezoneId: 'Asia/Kolkata', reducedMotion: 'reduce', hasTouch: true });
        await rsoTouch.addInitScript((fixtureUser) => {
            localStorage.setItem('sunaar.token', 'isolated-test-fixture');
            localStorage.setItem('sunaar.user', JSON.stringify(fixtureUser));
        }, rsoUser);
        await rsoTouch.route('**/*', rsoRoute);
        const rsoPhone = await rsoTouch.newPage();
        rsoPhone.on('pageerror', (error) => report.pageErrors.push(`rso phone: ${error.message}`));
        await sweepPhoneLayout(rsoPhone, 'RSO sales dashboard', {
            results: report.phoneLayout,
            open: async (width) => {
                await rsoPhone.goto(salesUrl);
                await rsoPhone.locator('#sov-new-vs-existing [data-nve-own]').waitFor();
                await rsoPhone.locator('#sov-new-vs-existing [data-nve-sales="new"]').waitFor();
                await rsoPhone.locator('#sov-showrooms .ax-list-card').first().waitFor();
                /* The title stays one line on a phone: "My customers" is only
                   visually hidden (the note under it says so), and the region
                   and a screen reader keep the full title. */
                await rsoPhone.evaluate(() => document.fonts.ready);
                const lines = await rsoPhone.locator('#sov-new-vs-existing .ax-section-title').evaluate((node) => {
                    const probe = node.cloneNode(false);
                    probe.textContent = 'X';
                    Object.assign(probe.style, { position: 'absolute', visibility: 'hidden' });
                    node.parentNode.appendChild(probe);
                    const one = probe.getBoundingClientRect().height;
                    probe.remove();
                    return Math.round(node.getBoundingClientRect().height / one);
                });
                assert.equal(lines, 1, `the RSO's card title is one line at ${width}`);
                assert.equal(await text(rsoPhone.locator('#sov-new-vs-existing .ax-section-title')), 'New vs existing customers · My customers',
                    'the full title is still its text');
                assert.equal(await rsoPhone.getByRole('region', { name: 'New vs existing customers · My customers', exact: true }).count(), 1);
            },
        });
        await rsoTouch.close();
        report.checks.push('phone layout probe: the Sales Dashboard with the new vs existing card and a showroom row open, and the RSO\'s page, 360 / 390 / 430 on a touch screen');
    }

    await page.goto(salesUrl);
    await page.locator('#sov-showrooms').waitFor();
    for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 1000 });
        await page.evaluate(() => document.fonts.ready);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `overflow at ${width}`);
        await page.screenshot({ path: path.join(out, `new-vs-existing-card-${width}.png`), fullPage: true });
    }
    report.checks.push('the Sales Dashboard does not overflow at either width');

    assert.deepEqual(report.unexpectedWrites, [], 'neither page writes anything but the live-events ticket');
    assert.deepEqual(report.pageErrors, []);
    report.passed = true;
    await context.close();
} finally {
    await browser.close();
    await fs.writeFile(path.join(out, 'sales-new-vs-existing.browser.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify({ passed: report.passed === true, checks: report.checks.length }));
