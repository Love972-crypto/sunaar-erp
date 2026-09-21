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
 *   - the card's own showroom table: the canonical fixed 15 rows with a REAL
 *     server page, so a company-wide bucket total never sits over a silently
 *     truncated list;
 *   - the basis note: a viewer whose C360 scope is not the whole business is
 *     told, beside the basis, that the history stopped at their own showrooms
 *     (the report would otherwise print "New to Sunaar" over a figure that is
 *     not first-purchase-anywhere);
 *   - the Showroom Performance table's New-customers column (OB-22 item 3);
 *   - the Customer MIS section: the showroom-wise and RSO-wise table with a
 *     server-side search, sort and the canonical fixed 15 rows, and an export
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

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES
    || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5613';
const out = evidenceDir();
const report = { fixtureOnly: true, checks: [], pageErrors: [], requests: [], unexpectedWrites: [] };

const user = { id: 999996, role: 'super_admin', account_type: 'admin', full_name: 'New vs existing QA', role_display: 'Super Admin' };
const RANGE = { from: '2026-09-01', to: '2026-09-20' };
const emptyEnvelope = { rows: [], data: [], items: [], total: 0, pages: 0, page: 1, perPage: 15 };

/* 20 showrooms and 3 RSOs, so the branch grain needs a second page of 15 and
   the RSO grain does not. Every figure differs between the two bases, so a
   toggle that did nothing would fail. */
const SHOWROOMS = Array.from({ length: 20 }, (_, index) => ({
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
    const pages = Math.max(1, Math.ceil(total / 15));
    const page = Math.min(Math.max(1, Number(params.get('page')) || 1), pages);
    return {
        range: RANGE, basis,
        basisLabel: basis === 'sunaar' ? 'New to Sunaar' : 'New to this showroom',
        groupBy: grain, page: all ? 1 : page, perPage: 15, total, pages: all ? 1 : pages,
        sortBy: params.get('sortBy') || 'new_value_desc', sortLabel: 'New-customer sales, high to low',
        query: term, truncated: false,
        buckets: COMPANY[basis],
        totals: {
            bills: 88, value: 880000, customers: 59, kittyAccounts: 9,
            unlinkedBills: 4, unlinkedValue: 40000,
        },
        rows: all ? rows : rows.slice((page - 1) * 15, page * 15),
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
    await context.route('**/*', async (route) => {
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
            if (nveMode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic customer history unavailable' } });
            if (nveMode === 'empty') {
                data = { ...nveResponse(url.searchParams), rows: [], total: 0, pages: 1,
                    totals: { bills: 0, value: 0, customers: 0, kittyAccounts: 0, unlinkedBills: 0, unlinkedValue: 0 } };
            } else data = nveResponse(url.searchParams);
        } else if (endpoint === '/sales/showrooms-range') {
            /* Two showrooms, so the New-customers column has rows to render. */
            data = { page: 1, pages: 1, total: 2, perPage: 15,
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
    });
    page = await context.newPage();
    page.setDefaultTimeout(30000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));

    const lastRequest = () => report.requests.at(-1);
    const nveCard = () => page.getByRole('region', { name: 'New vs existing customers', exact: true });
    const text = async (locator) => (await locator.innerText()).replace(/\s+/g, ' ').trim();
    const salesUrl = `${base}/sales/dashboard?from=${RANGE.from}&to=${RANGE.to}`;

    /* ── 1. The Sales Dashboard card ─────────────────────────────────────── */
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(salesUrl);
    await nveCard().waitFor();
    await nveCard().locator('[data-nve-sales="new"]').waitFor();
    const opening = lastRequest();
    assert.equal(opening.endpoint, 'new-vs-existing');
    assert.equal(opening.basis, 'sunaar', 'the card opens on "New to Sunaar"');
    assert.equal(opening.from, RANGE.from);
    assert.equal(opening.to, RANGE.to);
    assert.equal(opening.groupBy, 'branch');

    /* The three buckets, for SALES: count and value, each on its own card. */
    for (const [key, customers] of [['new', 12], ['existing', 40], ['history_unknown', 7]]) {
        const card = nveCard().locator(`[data-nve-sales="${key}"]`);
        assert.equal(await card.count(), 1, `${key} has a sales card`);
        assert.match(await text(card), new RegExp(`${customers} customers`), `${key} states its customer count`);
    }
    assert.match(await text(nveCard().locator('[data-nve-sales="new"]')), /1\.8 L|₹1\.8L|₹1\.80 L|1\.80L/i,
        'the new bucket shows its value, not only a count');
    /* Kitty is a SEPARATE strip, never added into the sales figures. */
    for (const key of ['new', 'existing', 'history_unknown']) {
        assert.equal(await nveCard().locator(`[data-nve-kitty="${key}"]`).count(), 1, `${key} has its own Kitty card`);
    }
    assert.match(await text(nveCard().locator('[data-nve-kitty="new"]')), /3 accounts/);
    assert.match(await text(nveCard()), /scheme_amount/, 'the Kitty value names its source column');
    assert.match(await text(nveCard()), /never inside them/i, 'and says Kitty is beside sales');
    /* The basis is NAMED, and the warning is on screen, not in a title. */
    assert.match(await text(nveCard().locator('[data-nve-basis-note]')), /Basis: New to Sunaar/);
    assert.match(await text(nveCard().locator('[data-nve-basis-note]')), /do not add up to the company total/);
    /* The history window is the section's own provenance line. */
    const section = page.locator('section.sov-card', { has: page.locator('#sov-new-vs-existing') });
    assert.match(await text(section), /History covers 01-Jan-2024/i);
    /* Bills that belong to no bucket are reported so the figures reconcile. */
    assert.match(await text(nveCard()), /Bills without a customer: 4/);
    report.checks.push('Sales Dashboard card: three buckets for sales and for Kitty, count and value, basis named, warning shown, history provenance, unlinked bills stated');

    /* ── 1b. The card's showroom table is a REAL server page ─────────────── */
    /* 20 showrooms and a fixed 15-row page: the bucket cards above are
       company-wide, so a table that silently stopped at fifteen would invite
       the reader to treat the visible rows as the whole company. */
    const cardTable = nveCard().locator('table tbody tr');
    await page.waitForFunction(() => document.querySelectorAll('#sov-new-vs-existing table tbody tr').length === 15);
    assert.equal(await cardTable.count(), 15, 'the canonical fixed 15 rows');
    const nextInCard = nveCard().getByRole('button', { name: 'Next page', exact: true });
    assert.equal(await nextInCard.count(), 1, 'and a pagination control, so every showroom is reachable');
    await nextInCard.click();
    await page.waitForFunction(() => {
        const rows = document.querySelectorAll('#sov-new-vs-existing table tbody tr');
        return rows.length === 5;
    });
    assert.equal(lastRequest().page, '2', 'the page number goes to the server, it is not a browser-side slice');
    assert.equal(await cardTable.count(), 5, 'page 2 holds the remaining five showrooms');
    await nveCard().getByRole('button', { name: 'Previous page', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('#sov-new-vs-existing table tbody tr').length === 15);
    report.checks.push('the card\'s showroom table is the fixed 15 with a real server page, so the company totals never sit over a truncated list');

    /* ── 1c. OB-22 item (3): the Showroom Performance column ─────────────── */
    const showroomTable = page.locator('#sov-showrooms-table');
    await showroomTable.getByText('S01', { exact: false }).first().waitFor();
    const columnHeader = await text(showroomTable.locator('thead'));
    /* The header is upper-cased by the table's own style, so the text is read
       case-insensitively; what is pinned is that the BASIS travels with it. */
    assert.match(columnHeader, /New customers · New to Sunaar/i, 'the column names its basis in the header');
    const firstRow = await text(showroomTable.locator('tbody tr').first());
    assert.match(firstRow, /\d/, 'the column renders a figure for the showroom');
    assert.match(await text(page.locator('#sov-showrooms')), /do not add up to the company total/,
        'and the section repeats the non-additive warning');
    report.checks.push('OB-22 item 3: the Showroom Performance table carries a New-customers column with its basis and the non-additive warning');

    /* ── 2. The basis toggle really changes the answer ───────────────────── */
    const newSales = () => text(nveCard().locator('[data-nve-sales="new"] .kpi__value'));
    const beforeToggle = await newSales();
    await nveCard().locator('[data-nve-basis="showroom"]').click();
    await page.waitForFunction(() => document.querySelector('[data-nve-basis-note]')?.textContent?.includes('New to this showroom'));
    const toggled = lastRequest();
    assert.equal(toggled.basis, 'showroom', 'the basis goes to the server, it is not a browser-side relabel');
    assert.notEqual(await newSales(), beforeToggle, 'and the figure changes with it');
    assert.match(await text(nveCard().locator('[data-nve-basis-note]')), /Basis: New to this showroom/);
    assert.equal(await nveCard().locator('[data-nve-basis="showroom"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await nveCard().locator('[data-nve-basis="sunaar"]').getAttribute('aria-pressed'), 'false');
    await nveCard().locator('[data-nve-basis="sunaar"]').click();
    await page.waitForFunction(() => document.querySelector('[data-nve-basis-note]')?.textContent?.includes('New to Sunaar'));
    report.checks.push('the basis toggle is a server round trip: the request carries it and the figures change');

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

    /* ── 3. Its own error and empty states, and no page overflow ─────────── */
    nveMode = 'error';
    await page.goto(salesUrl);
    await section.getByRole('alert').first().waitFor({ timeout: 60000 });
    assert.match(await text(section), /New vs existing customers could not load/);
    assert.ok(await page.getByRole('region', { name: 'Category Mix', exact: true }).isVisible()
        || await page.locator('#sov-cats').count() > 0, 'one failed customer read never hides the rest of the page');
    nveMode = 'empty';
    await page.goto(salesUrl);
    await section.getByText('No observed customer business', { exact: false }).first().waitFor();
    assert.doesNotMatch(await text(section), /₹0\b/, 'an empty period is not dressed up as a zero figure');
    nveMode = 'ok';
    await page.goto(salesUrl);
    await nveCard().locator('[data-nve-sales="new"]').waitFor();
    for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 1000 });
        await page.evaluate(() => document.fonts.ready);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `overflow at ${width}`);
        await page.screenshot({ path: path.join(out, `new-vs-existing-card-${width}.png`), fullPage: true });
    }
    report.checks.push('the card owns its loading, empty and error states, and neither width overflows');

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
    assert.equal(await page.locator('#customer-mis-nve tbody tr').count(), 15, 'the canonical fixed 15 rows');
    assert.match(await text(misSection.locator('[data-nve-basis-note]')), /Basis: New to Sunaar/);
    assert.match(await text(misSection.locator('[data-nve-basis-note]')), /History covers 01-Jan-2024/i);
    assert.match(await text(misSection.locator('[data-nve-company="new"]')), /12 customers/);
    assert.match(await text(misSection.locator('[data-nve-company="history_unknown"]')), /7 customers/);
    /* Page 2 is a SERVER page. */
    await misSection.getByRole('button', { name: 'Next page', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('#customer-mis-nve tbody tr').length > 0);
    await page.waitForTimeout(300);
    assert.equal(lastRequest().page, '2', 'the page number goes to the server');
    /* The RSO grain is the same endpoint with another groupBy. */
    await page.getByRole('combobox', { name: 'New vs existing grain', exact: true }).click();
    await page.getByRole('option', { name: 'RSO-wise', exact: true }).click();
    await misSection.getByText('Asha Kumari', { exact: false }).first().waitFor();
    assert.equal(lastRequest().groupBy, 'rso');
    assert.equal(lastRequest().page, '1', 'a new grain returns to page 1');
    /* The search is the server's. */
    await misSection.getByRole('textbox', { name: 'Search new vs existing rows', exact: true }).fill('bhavya');
    await page.waitForFunction(() => document.querySelectorAll('#customer-mis-nve tbody tr').length === 1);
    assert.equal(lastRequest().q, 'bhavya');
    /* And so is the sort. */
    await page.getByRole('combobox', { name: 'Sort new vs existing rows', exact: true }).click();
    await page.getByRole('option', { name: 'Name, A to Z', exact: true }).click();
    await page.waitForTimeout(400);
    assert.equal(lastRequest().sortBy, 'label_asc');
    report.checks.push('Customer MIS section: showroom-wise and RSO-wise, fixed 15 rows, server-side page, grain, search and sort');

    /* ── 5. The export reads the SAME endpoint, so rights equal the view ── */
    await misSection.getByRole('textbox', { name: 'Search new vs existing rows', exact: true }).fill('');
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

    assert.deepEqual(report.unexpectedWrites, [], 'neither page writes anything but the live-events ticket');
    assert.deepEqual(report.pageErrors, []);
    report.passed = true;
    await context.close();
} finally {
    await browser.close();
    await fs.writeFile(path.join(out, 'sales-new-vs-existing.browser.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify({ passed: report.passed === true, checks: report.checks.length }));
