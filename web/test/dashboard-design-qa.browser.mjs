import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

/* Main Dashboard design QA against the approved canvas (DESIGN-R1-G2,
   20-Sep-2026). Synthetic data only; every /api call is stubbed. Writes: the
   realtime ticket POST is answered by answerLiveEvents and any other write
   fails the run.

   Covers:
   - D-Main-Dashboard-mobile-39-2   phone period tab group, ALWAYS exactly
     Today / FTD / MTD, 44px tabs, ink (not gold) selection, keyboard; there is
     no Selected-period or Avg Bill card at any range — the selected period's
     total, bills, average bill and comparisons live in Sales by head
     (#dbx-heads); the category-mix bar sits in its Total sales column.
   - D-Main-Dashboard-mobile-39-12  Today: Partial day chip, "N of M open
     showrooms sent bills so far", "bills received till HH:MM IST" (ice).
   - D-Main-Dashboard-desktop-1-9   no observed sales: Returns never Rs 0, an
     all-null trend shows the empty line instead of a zero baseline.
   - D-Main-Dashboard-desktop-1-15  one PAGE-LEVEL targets error with one
     "Retry targets"; Kitty and Showroom performance read
     "Unavailable · targets could not load".
   - D-Main-Dashboard-desktop-1-16  loading copy uses the applied range (which
     now sits behind "About these figures").
   - D-Main-Dashboard-desktop-1-12  body text 13px desktop, 12px phone.
   - D-Main-Dashboard-mobile-39-13  icon-only Sign out is at least 44 × 44.
   - D-tokens-3 date control, D-tokens-4 sidebar head / open group / nested
     line, D-tokens-10 skeleton shimmer, busy spinners and the route
     fallback table: computed styles equal the Pearl tokens.

   Run from the repository root against a fixture-mode Vite:
     SUNAAR_QA_BASE=http://127.0.0.1:5463 SUNAAR_QA_NODE_MODULES=<dir with playwright> \
       node web/test/dashboard-design-qa.browser.mjs */
const require = createRequire(import.meta.url);
const moduleRoot = process.env.SUNAAR_QA_NODE_MODULES;
const { chromium } = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5463';
const out = evidenceDir();
clearStaleFailure(out, 'dashboard-design-qa-failure.png');

const NOW = new Date('2026-09-14T08:15:00Z');   // 13:45 IST on 14-Sep-2026
const HELD_CHUNK = '/src/pages/org/RecentActivity.jsx';
const report = { fixtureOnly: true, base, checks: [], writes: [], errors: [], requests: [] };
const state = { mode: 'ok', gates: {}, holdChunk: false, releaseChunk: () => {}, heldChunks: 0 };
const USER = { id: 999999, full_name: 'QA Fixture', role: 'super_admin', role_display: 'Super Admin', account_type: 'admin', emp_code: '900001' };

/* ── synthetic payloads ──────────────────────────────────────────────── */
const head = (actual, target) => ({
    actual, target, base_target: target, base_tier: target == null ? null : 1,
    achievement_pct: actual != null && target > 0 ? Math.round((actual / target) * 1000) / 10 : null,
    state: target == null ? 'not-set' : 'set', is_ratio: false, param: null, pending: false, active_tier: target == null ? null : 1,
    tiers: target == null ? [] : [{ tier: 1, target, is_ratio: false, param: null }], actual_unit: 'INR', target_unit: 'INR',
});
const kitty = (gross) => ({
    grossNewValue: gross, newAccounts: gross == null ? null : 4, preMaturedValue: null, preMaturedAccounts: null, netValue: null, netAccounts: null,
    collectionValue: null, observed: gross != null, status: { kitty: 'ok', collection: 'ok' },
    linkedInvoiceSales: { available: false, reason: 'source_not_configured' },
});
const STORES = [
    { branch_id: 1, branch_code: 'QA1', branch_name: 'Synthetic Showroom One', active_since: '2024-04-01', coverage_state: 'data_present', coverage: true,
        scope: 'showroom_total', heads: { sale: head(300, 600), diamond: head(80, 200), antique: head(40, 100), kitty: head(30, 60) },
        category_actuals: { gold_plain: 180, diamond: 80, pjws: 40, others: 0 }, category_unclassified: { value: 0, pieces: 0, included_in: 'others' }, kitty: kitty(30) },
    { branch_id: 2, branch_code: 'QA2', branch_name: 'Synthetic Showroom Two', active_since: '2024-04-01', coverage_state: 'data_present', coverage: true,
        scope: 'showroom_total', heads: { sale: head(200, 400), diamond: head(50, 100), antique: head(20, 50), kitty: head(20, 40) },
        category_actuals: { gold_plain: 130, diamond: 50, pjws: 20, others: 0 }, category_unclassified: { value: 0, pieces: 0, included_in: 'others' }, kitty: kitty(20) },
];
const BUCKETS = [
    { slug: 'gold-plain', value: 3020, pieces: 30, pct: 62.1 },
    { slug: 'diamond-jewellery', value: 1220, pieces: 10, pct: 25.1 },
    { slug: 'pjws', value: 473, pieces: 5, pct: 9.7 },
    { slug: 'others', value: 148, pieces: 2, pct: 3.0 },
    { slug: 'unclassified', value: 5, pieces: 1, pct: 0.1 },
];
const pad = n => String(n).padStart(2, '0');
const shiftMonths = (ymd, months) => {
    const [year, month, day] = ymd.split('-').map(Number);
    const first = new Date(Date.UTC(year, month - 1 + months, 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    return `${first.getUTCFullYear()}-${pad(first.getUTCMonth() + 1)}-${pad(Math.min(day, last))}`;
};
const pulseFor = (from, to) => {
    const empty = state.mode === 'empty';
    return {
        asOf: to, rangeMode: true, selection: { branchCodes: [], valid: true },
        thisMtd: {
            window: { from, to },
            coverage: { showrooms: 2, eligibleShowrooms: 2, observedShowrooms: empty ? 0 : 2, missingShowrooms: empty ? 2 : 0, registeredShowrooms: 0, notOpenShowrooms: 0 },
            totals: empty
                ? { value: null, pieces: 0, bills: 0, avgTicket: null, rsos: 0, branches: 0, grossSaleValue: 0, returnValue: 0, returnLines: 0, undirectedLines: 0, returnRatioPct: null }
                : { value: 4866, pieces: 48, bills: 12, avgTicket: 405.5, rsos: 3, branches: 2, grossSaleValue: 5000, returnValue: -134, returnLines: 2, undirectedLines: 0, returnRatioPct: 2.7 },
            buckets: empty ? BUCKETS.map(bucket => ({ ...bucket, value: null, pieces: 0, pct: null })) : BUCKETS,
        },
        comparable: {
            mom: { window: { from: shiftMonths(from, -1), to: shiftMonths(to, -1), available: true }, basis: 'observed-records',
                branchCount: 2, thisMtd: { value: 4866 }, lmMtd: { value: 4556 }, growth: { value: empty ? null : 6.8 } },
            yoy: { window: { from: shiftMonths(from, -12), to: shiftMonths(to, -12), available: true }, basis: 'observed-records',
                branchCount: 2, thisMtd: { value: 4866 }, lyMtd: { value: 4965 }, growth: { value: empty ? null : -2 } },
        },
        freshness: { lastSyncAt: '2026-09-14T00:42:00.000Z', oldestBranchSyncAt: '2026-09-14T00:42:00.000Z', eligibleShowrooms: 2, showroomsWithSyncRecord: 2 },
    };
};
const dayFor = (date) => ({
    date, selection: { branchCodes: [], valid: true },
    totals: state.mode === 'empty' ? { value: null, pieces: 0, bills: 0, avgTicket: null } : { value: 186000, pieces: 50, bills: 46, avgTicket: 4043 },
    freshness: { refreshed: true, lastSyncAt: '2026-09-14T08:05:00.000Z' },
    branchFreshness: { lastSyncAt: '2026-09-14T08:10:00.000Z', eligibleShowrooms: 9, showroomsWithSyncRecord: 5 },
});
const targetsFor = (month) => ({
    stores: structuredClone(STORES),
    storeScope: { scope: 'showroom_total', label: 'Showroom total (all RSOs)', viewerSalesScope: 'showroom_sales' },
    kittySummary: { ...kitty(50), month, showrooms: 2, observedShowrooms: 2, unattributedRows: 0 },
    kittySyncedAt: '2026-09-14T00:42:00.000Z', rsos: [], selection: { branchCodes: [], valid: true },
    actualWindow: { from: `${month}-01`, to: '2026-09-14', available: true },
});
const trend = () => ({
    months: [], rows: [],
    monthlyTotals: Array.from({ length: 13 }, (_, index) => {
        const month = shiftMonths('2025-09-01', index).slice(0, 7);
        return state.mode === 'empty'
            ? { month, value: null, bills: null, pieces: null, avgTicket: null, coverage: false }
            : { month, value: 800 + index * 50, bills: 4, pieces: 10, avgTicket: 200, coverage: true };
    }),
    founderFlows: { available: true,
        oldGoldReceived: { status: 'ok', value: 5000, documents: 1, paymentDocuments: 2, observedShowrooms: 1, showrooms: 2, includedInTotalSales: false },
        customerIdConversion: { status: 'ok', registered: 3, converted: 2, billConverted: 1, kittyOnly: 1, conversionPct: 66.7 } },
});

const hold = name => { let release; const promise = new Promise(resolve => { release = resolve; }); state.gates[name] = { promise, release }; };
const releaseGate = name => { state.gates[name]?.release(); delete state.gates[name]; };
const requests = endpoint => report.requests.filter(entry => entry.endpoint === endpoint);
const check = name => { report.checks.push(name); };

/* ── browser ─────────────────────────────────────────────────────────── */
await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' }).catch(() => chromium.launch({ headless: true }));
let page;
try {
    const context = await browser.newContext({ timezoneId: 'Asia/Kolkata' });
    await context.addInitScript(saved => { localStorage.setItem('sunaar.token', 'isolated-fixture'); localStorage.setItem('sunaar.user', JSON.stringify(saved)); }, USER);
    await context.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== new URL(base).origin) return route.abort();
        if (!url.pathname.startsWith('/api/')) {
            if (state.holdChunk && url.pathname === HELD_CHUNK) {
                state.heldChunks += 1;
                await new Promise(resolve => { state.releaseChunk = resolve; });
            }
            return route.continue();
        }
        const live = answerLiveEvents(route);
        if (live) return live;
        if (request.method() !== 'GET') {
            report.writes.push(`${request.method()} ${url.pathname}`);
            return route.fulfill({ status: 405, json: { message: 'Fixture is read-only' } });
        }
        const endpoint = url.pathname.slice(4);
        report.requests.push({ endpoint, from: url.searchParams.get('from'), to: url.searchParams.get('to') });
        let data = { rows: [], data: [], items: [], pagination: { page: 1, perPage: 15, total: 0, pages: 0 } };
        if (endpoint === '/auth/me') data = { user: USER };
        if (endpoint === '/sales/reporting-roster') {
            data = { roster: STORES.map(row => ({ id: row.branch_id, code: row.branch_code, name: row.branch_name, active_since: row.active_since, selected: true })),
                selection: { branchCodes: [], valid: true } };
        }
        if (endpoint === '/sales/pulse') {
            const from = url.searchParams.get('from');
            const to = url.searchParams.get('to');
            const main = from !== to;
            if (main && state.gates.pulse) await state.gates.pulse.promise;
            if (main && state.mode === 'pulse-error') return route.fulfill({ status: 503, json: { message: 'Fixture pulse unavailable' } });
            data = pulseFor(from, to);
        }
        if (endpoint === '/sales/day') data = dayFor(url.searchParams.get('date'));
        if (endpoint === '/targets/dashboard') {
            if (state.mode === 'target-error') return route.fulfill({ status: 503, json: { message: 'Fixture targets unavailable' } });
            data = targetsFor(url.searchParams.get('month'));
        }
        if (endpoint === '/sales/branches-trend') data = trend();
        /* OB-21: the founder figures on their own endpoint. */
        if (endpoint === '/sales/founder-insights') data = trend().founderFlows;
        return route.fulfill({ status: 200, json: data });
    });
    page = await context.newPage();
    page.setDefaultNavigationTimeout(90000);
    page.setDefaultTimeout(30000);
    page.on('pageerror', error => { if (new URL(page.url()).pathname === '/dashboard') report.errors.push(error.message); });
    await page.clock.install({ time: NOW });

    /* Resolved token values, read through a probe element. */
    const token = (name, property = 'color') => page.evaluate(({ name, property }) => {
        const probe = document.createElement('div');
        probe.style.setProperty(property, `var(${name})`);
        document.body.appendChild(probe);
        const value = getComputedStyle(probe).getPropertyValue(property);
        probe.remove();
        return value;
    }, { name, property });
    const styleOf = (locator, properties, pseudo = null) => locator.evaluate((element, { properties, pseudo }) => {
        const style = getComputedStyle(element, pseudo);
        return Object.fromEntries(properties.map(property => [property, style.getPropertyValue(property)]));
    }, { properties, pseudo });
    const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    const fits = selector => page.locator(selector).evaluateAll(nodes => nodes
        .filter(node => node.offsetParent !== null)
        .every(node => node.scrollWidth <= node.clientWidth + 1));
    const kpiCard = label => page.locator('.dbx-kpis .kpi').filter({ has: page.locator('.kpi__label', { hasText: label }) });
    const sectionOf = id => page.locator('section.sov-card', { has: page.locator(`#${id}`) });
    const open = async (query, width) => {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/dashboard${query}`);
        await page.locator('.dbx-kpis .kpi__value', { hasText: /₹|No observed sales|No data/ }).first().waitFor({ state: 'attached' });
    };

    /* ── Desktop 1440, range = this month (MTD) ── */
    await open('', 1440);
    await kpiCard('MTD · Month to date').locator('.kpi__value').first().waitFor();
    assert.equal(await page.locator('.dbx-period-tabs').count(), 0, '1440: no tab group from 768px up');
    assert.equal(await page.locator('.dbx-kpis > .kpi').count(), 3, '1440: Today, FTD and MTD only');
    const kpisMtd = await page.locator('.dbx-kpis').textContent();
    assert.doesNotMatch(kpisMtd, /Selected-period Sales|Avg Bill/, 'no Selected-period or Avg Bill card');
    const mtdText = await kpiCard('MTD · Month to date').textContent();
    assert.match(mtdText, /₹4\.87k/);
    assert.match(mtdText, /01-Sep-2026 – 14-Sep-2026 · IST · 14 of 30 days elapsed/, `MTD sub carries its window and days elapsed: ${mtdText}`);
    assert.match(mtdText, /50\.0% of ₹1(\.0+)?k target · 2 showrooms with sales · 12 bills/, `MTD sub carries this month's achievement: ${mtdText}`);
    /* Round 2 moved the selected-period comparison, bill count and average bill
       off the period cards into Sales by head's Total sales column
       (Dashboard.jsx:1082-1095), so they are asserted there instead — no
       figure is dropped, and the MTD card must now carry no delta at all. */
    assert.equal(await kpiCard('MTD · Month to date').locator('.kpi-delta').count(), 0, 'MTD carries no delta of its own');
    const totalCol = page.locator('#dbx-heads [data-head-col="total"]');
    const totalColText = (await totalCol.innerText()).replace(/\s+/g, ' ');
    assert.match(totalColText, /12 bills · avg ₹406/, totalColText);
    assert.match(totalColText, /\+6\.8% vs LM 01-Aug–14-Aug-2026 · 2 showrooms/, totalColText);
    check('1440: three period cards; the selected-period deltas, bills and average bill sit in Sales by head');

    const todayCard = kpiCard('Today');
    /* The partial-day flag is a StatusChip in the card header now
       (Dashboard.jsx:810-813), not a .dbx-partial span in the card body. */
    const partialChip = todayCard.locator('.kpi__status [data-today-state="partial"]');
    assert.equal((await partialChip.textContent()).trim(), 'Partial day', 'Today is flagged as a partial day');
    const todaySub = (await todayCard.locator('.kpi__sub').innerText()).replace(/\s+/g, ' ');
    assert.match(todaySub, /14-Sep-2026 · bills received till 13:40 IST/, todaySub);
    assert.match(todaySub, /46 bills · 5 of 9 open showrooms sent bills so far/, todaySub);
    const provenance = await styleOf(todayCard.locator('.dbx-provenance'), ['color', 'background-color']);
    assert.equal(provenance.color, await token('--color-provenance'), 'bills received till … reads in the ice provenance colour');
    assert.equal(provenance['background-color'], await token('--color-provenance-soft', 'background-color'));
    const partial = await styleOf(partialChip, ['color']);
    assert.equal(partial.color, await token('--color-warning'), 'Partial day chip is warning-toned');
    check('Today: Partial day chip, open showrooms that sent bills, bills received till (ice)');

    assert.equal(await page.evaluate(() => getComputedStyle(document.body).fontSize), '13px', '1440 body text is 13px (U044)');
    assert.ok(await fits('.dbx-report-note'), '1440 report notes fit');
    assert.ok(await fits('.kpi__foot'), '1440 KPI feet fit');
    assert.ok(await noOverflow(), '1440 no horizontal scroll');
    await page.locator('#dbx-insights .dbx-kpi-lines span').first().waitFor();
    assert.ok(await fits('#dbx-insights .dbx-kpi-lines span'), '1440 insight sub-lines fit');
    assert.ok(await fits('.dbx-insights__note'), '1440 the insights footnote fits');
    /* The five-bucket category grid became the five columns of Sales by head:
       one [data-head-col="total"] plus the four heads (Dashboard.jsx:1174 ff).
       Unclassified is no longer a sixth cell — it is a slice of the category-mix
       bar and is named in the .dbx-headgrid__note footnote, so the bucket is
       still reported rather than folded away. */
    assert.equal(await page.locator('#dbx-categories').count(), 0, 'no separate Sales by Category section');
    assert.equal(await page.locator('#dbx-heads .dbx-headcol').count(), 5, 'Sales by head keeps five columns');
    assert.equal(await page.locator('#dbx-heads [data-head-col="total"]').count(), 1, 'one Total sales column beside the four heads');
    assert.match(await page.locator('#dbx-heads .dbx-mix__bar[role="img"]').getAttribute('aria-label'), /Unclassified 0\.1%/,
        'Unclassified is a slice of the category-mix bar');
    assert.match(await page.locator('#dbx-heads .dbx-headgrid__note').innerText(), /unclassified/i,
        'and it is named in the head footnote');
    check('1440: body 13px, notes and insight lines fit; five head columns with Unclassified in the mix bar and the footnote');

    /* D-tokens-3: the shared date control. */
    const dateWrap = page.locator('.date-display-input-wrap').first();
    if (!(await dateWrap.isVisible())) await page.getByRole('button', { name: /Filters/ }).first().click();
    await dateWrap.waitFor();
    const dateStyle = await styleOf(dateWrap, ['background-color', 'border-top-color', 'border-top-width', 'box-shadow', 'min-height']);
    assert.equal(dateStyle['background-color'], await token('--color-surface-muted', 'background-color'), 'date control surface is --color-surface-muted');
    assert.equal(dateStyle['border-top-color'], await token('--color-border'), 'date control line is --color-border');
    assert.equal(dateStyle['box-shadow'], 'none', 'date control has no warm shadow');
    assert.equal(dateStyle['min-height'], '44px', 'date control min-height is --control-height-md');
    await dateWrap.hover();
    assert.equal((await styleOf(dateWrap, ['border-top-color']))['border-top-color'], await token('--color-border-strong'), 'hover strengthens the line');
    const focusRule = await page.evaluate(() => {
        for (const sheet of document.styleSheets) {
            let rules;
            try { rules = sheet.cssRules; } catch { continue; }
            for (const rule of rules) if (rule.selectorText === '.date-display-input-wrap:focus-visible') return rule.style.cssText;
        }
        return null;
    });
    assert.match(focusRule || '', /border-color: var\(--color-focus\)/);
    assert.match(focusRule || '', /box-shadow: 0px 0px 0px 4px var\(--color-focus-ring\)|box-shadow: 0 0 0 4px var\(--color-focus-ring\)/);
    assert.doesNotMatch(focusRule || '', /rgba|gold/, 'no literal old-gold focus ring');
    await page.keyboard.press('Escape');
    check('date control: surface-muted, platinum line, no shadow, 44px, hover strong line, focus ring tokens');

    /* D-tokens-4: sidebar head, open group, nested line. */
    const sbHead = await styleOf(page.locator('.sb-head'), ['background-color', 'border-bottom-color']);
    assert.equal(sbHead['background-color'], 'rgba(0, 0, 0, 0)', 'side head sits plain on the sidebar');
    assert.equal(sbHead['border-bottom-color'], await token('--color-border'));
    const sidebar = await page.evaluate(() => {
        const host = document.querySelector('.sb-nav') || document.querySelector('.sb');
        const wrap = document.createElement('div');
        wrap.innerHTML = '<div class="sb-group is-open"><button type="button" class="sb-group-head"><span>Open</span></button><div class="sb-children">'
            + '<div class="sb-group is-open sb-group-nested"><button type="button" class="sb-subgroup-head"><span>Nested</span></button><div class="sb-children"><a class="sb-sublink" href="#x">x</a></div></div></div></div>'
            + '<div class="sb-group is-route-active"><button type="button" class="sb-group-head"><span>Route</span></button></div>';
        host.appendChild(wrap);
        const css = (selector, property) => getComputedStyle(wrap.querySelector(selector)).getPropertyValue(property);
        const result = {
            openBg: css('.sb-group.is-open > .sb-group-head', 'background-color'),
            openBorder: css('.sb-group.is-open > .sb-group-head', 'border-top-color'),
            routeBg: css('.sb-group.is-route-active > .sb-group-head', 'background-color'),
            routeBorder: css('.sb-group.is-route-active > .sb-group-head', 'border-top-color'),
            nestedLine: css('.sb-group-nested > .sb-children', 'border-left-color'),
        };
        wrap.remove();
        return result;
    });
    const inset = await token('--color-surface-inset', 'background-color');
    assert.equal(sidebar.openBg, inset, 'open group head is pearl-2 (surface-inset)');
    assert.equal(sidebar.routeBg, inset, 'route-active group head is pearl-2 (surface-inset)');
    assert.equal(sidebar.openBorder, 'rgba(0, 0, 0, 0)', 'open group head border is transparent');
    assert.equal(sidebar.routeBorder, 'rgba(0, 0, 0, 0)', 'route-active group head border is transparent');
    assert.equal(sidebar.nestedLine, await token('--color-border'), 'nested children line is --color-border');
    check('sidebar: plain head, open group pearl-2 with transparent border, nested line platinum');

    /* D-tokens-10: skeleton shimmer and busy spinners. */
    const busy = await page.evaluate(() => {
        const host = document.querySelector('#main-content') || document.body;
        const wrap = document.createElement('div');
        wrap.innerHTML = ['table-wrap is-busy', 'async-content-region is-busy', 'dt-wrap is-busy', 'dt-cards is-busy', 'norms-grid-wrap is-loading-shell']
            .map(name => `<div class="${name}" data-busy="${name}"></div>`).join('')
            + '<table class="app-data-table__table table-skeleton"><thead><tr><th><span class="sk-th"></span></th></tr></thead><tbody><tr class="sk-tr"><td><span class="sk-cell"></span></td></tr></tbody></table>';
        host.appendChild(wrap);
        const rows = [...wrap.querySelectorAll('[data-busy]')].map(node => {
            const after = getComputedStyle(node, '::after');
            const before = getComputedStyle(node, '::before');
            return { name: node.dataset.busy, arc: after.borderTopColor, track: after.borderRightColor, width: after.borderTopWidth, veil: before.backgroundColor };
        });
        const th = getComputedStyle(wrap.querySelector('.sk-th')).backgroundImage;
        const cell = getComputedStyle(wrap.querySelector('.sk-cell')).backgroundImage;
        wrap.remove();
        return { rows, th, cell };
    });
    const muted = await token('--color-text-muted');
    const line = await token('--color-border');
    const veil = await token('--glass-fill-soft', 'background-color');
    for (const row of busy.rows) {
        assert.equal(row.arc, muted, `${row.name}: spinner arc is --color-text-muted`);
        assert.equal(row.track, line, `${row.name}: spinner track is --color-border`);
        assert.equal(row.width, '1px', `${row.name}: spinner ring is --app-border-width`);
        assert.equal(row.veil, veil, `${row.name}: veil is --glass-fill-soft`);
    }
    assert.equal(busy.th, busy.cell, 'header shimmer is the same token gradient as the cells');
    assert.doesNotMatch(busy.th, /141, 101, 40/, 'header shimmer is not old gold');
    check('busy spinners and veils platinum; header shimmer equals the token cell shimmer');

    /* ── Target error: one alert, one retry, quiet siblings ── */
    state.mode = 'target-error';
    await open('?from=2026-08-01&to=2026-08-31', 1440);
    const retryTargets = page.getByRole('button', { name: 'Retry targets', exact: true });
    await retryTargets.waitFor();
    /* ONE alert for ONE failed read, and it is page-level now
       (D-Main-Dashboard-mobile-39-20): it sits above the period cards, outside
       every section, and the sections that read the same query point at it
       instead of repeating it. */
    const targetsAlert = page.locator('.dbx-state--error[role="alert"]');
    assert.equal(await targetsAlert.count(), 1, 'exactly one targets error block on the page');
    assert.equal(await retryTargets.evaluate(node => node.closest('section.sov-card') === null), true,
        'the one retry is not inside a section');
    assert.equal(await targetsAlert.evaluate(node => Boolean(node.compareDocumentPosition(document.querySelector('.dbx-kpis'))
        & Node.DOCUMENT_POSITION_FOLLOWING)), true, 'the alert sits above the period cards');
    assert.equal(await page.locator('.sov-card__state--error').count(), 0, 'no section repeats the error');
    assert.equal(await page.getByRole('button', { name: /^Retry (targets|Kitty|showroom targets)$/ }).count(), 1, 'one retry for one failed request');
    for (const id of ['dbx-kitty', 'dbx-showrooms']) {
        const status = sectionOf(id).locator('.sov-card__state--empty[role="status"]');
        const statusText = (await status.innerText()).replace(/\s+/g, ' ').trim();
        assert.match(statusText, /^Unavailable · targets could not load/, `${id}: quiet unavailable line`);
        assert.match(statusText, /Uses the same target data · retry above/,
            `${id}: it points at the one page-level retry instead of offering a second one`);
        assert.equal(await sectionOf(id).getByRole('button', { name: /Retry|Try again/ }).count(), 0, `${id}: no second retry button`);
        assert.equal(await sectionOf(id).getByRole('alert').count(), 0, `${id}: no alert`);
    }
    const shortfallCard = page.locator('#dbx-insights .kpi[data-insight="shortfall"]');
    await shortfallCard.waitFor();
    assert.match(await shortfallCard.innerText(), /Unavailable · targets could not load/);
    assert.match(await page.locator('.dbx-kpis').textContent(), /₹4\.87k/, 'sales cards stay');
    const targetCalls = requests('/targets/dashboard').length;
    state.mode = 'ok';
    await page.getByRole('button', { name: 'Retry targets', exact: true }).click();
    await sectionOf('dbx-kitty').locator('.dbx-kitty, .mobile-data-card').first().waitFor();
    assert.ok(requests('/targets/dashboard').length > targetCalls, 'the one retry refetches the targets');
    assert.equal(await page.locator('.sov-card__state--empty', { hasText: 'Unavailable · targets could not load' }).count(), 0, 'all target sections recover together');
    check('targets 503: one page-level alert with Retry targets; Kitty and Showroom performance read Unavailable; retry recovers all');

    /* ── Loading copy uses the applied range; failure says unavailable ── */
    /* The applied reporting window moved behind the "About these figures"
       disclosure (D-Main-Dashboard-mobile-39-16). The rule it carries has not
       changed: while the read is still in flight it states the range it is
       loading, and only a real failure reads "Reporting range unavailable"
       (Dashboard.jsx:583-585). */
    const appliedLine = async () => {
        await page.getByRole('button', { name: 'About these figures', exact: true }).click();
        const line = (await page.locator('#dbx-about .dbx-report-note').first().innerText()).trim();
        await page.getByRole('button', { name: 'Hide about these figures', exact: true }).click();
        return line;
    };
    hold('pulse');
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    await sectionOf('dbx-heads').and(page.locator('[aria-busy="true"]')).waitFor();
    assert.match(await appliedLine(), /^Applied range · 01-Aug-2026 – 31-Aug-2026 · IST/, 'loading: the applied range, not "unavailable"');
    releaseGate('pulse');
    await page.locator('#dbx-heads .dbx-headcol').first().waitFor();
    state.mode = 'pulse-error';
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    /* A failed sales read is one page-level alert with one "Retry sales"
       (Dashboard.jsx:981-984); the head TARGETS stay on show beside it. */
    await page.getByRole('button', { name: 'Retry sales', exact: true }).waitFor();
    assert.match(await appliedLine(), /^Applied range · Reporting range unavailable/, 'a failed pulse keeps "Reporting range unavailable"');
    state.mode = 'ok';
    check('applied range: the range it is loading while in flight, unavailable only on failure');

    /* ── Desktop, custom range: STILL exactly three period cards ── */
    await open('?from=2026-08-01&to=2026-08-31', 1440);
    await page.locator('#dbx-heads [data-head-col="total"] .dbx-headcol__value').waitFor();
    /* The period cards are fixed at Today / FTD / MTD for every range
       (Dashboard.jsx:883-887): the selected period IS Sales by head, whose
       title says so and whose Total column carries its bills and average bill. */
    assert.equal(await page.locator('.dbx-kpis > .kpi').count(), 3, 'custom range: still three period cards');
    assert.doesNotMatch(await page.locator('.dbx-kpis').textContent(), /Selected-period Sales|Avg Bill/,
        'custom range: no Selected-period or Avg Bill card either');
    assert.equal(await kpiCard('MTD · Month to date').locator('.kpi-delta').count(), 0, 'custom range: MTD has no selected-period deltas');
    assert.doesNotMatch(await kpiCard('MTD · Month to date').textContent(), /avg/, 'custom range: the average bill is not on the MTD card');
    assert.equal((await sectionOf('dbx-heads').locator('.sov-card__title').first().textContent()).trim(), 'Sales by head · Selected period');
    const customTotal = (await page.locator('#dbx-heads [data-head-col="total"]').innerText()).replace(/\s+/g, ' ');
    assert.match(customTotal, /12 bills · avg ₹406/, customTotal);
    check('1440 custom range: three period cards; the selected period is Sales by head, with its bills and average bill');

    /* ── Empty: no observed sales, all-null trend ── */
    state.mode = 'empty';
    await open('?from=2026-08-01&to=2026-08-31', 1440);
    /* The Returns figure is a KpiCard in the insights strip now
       ([data-insight="returns"], Dashboard.jsx:1209-1216): its label is the
       ratio, its value says why there is none, and the three amounts it used to
       list row by row are one honest sub-line (Dashboard.jsx:775). */
    const returns = page.locator('#dbx-insights .kpi[data-insight="returns"]');
    await returns.waitFor();
    const returnsText = (await returns.innerText()).replace(/\s+/g, ' ');
    assert.match(returnsText, /Return ratio/i, returnsText);
    assert.equal((await returns.locator('.kpi__value').innerText()).trim(), 'No observed sales');
    assert.match(returnsText, /Return value, gross value and lines: No observed sales/, returnsText);
    assert.doesNotMatch(returnsText, /₹\s*0\b|Rs 0|\b0\.0%/, `Returns never shows 0 without sales: ${returnsText}`);
    await page.locator('#dbx-insights .dbx-empty', { hasText: 'No monthly sales records for the selected showrooms.' }).waitFor();
    assert.equal(await page.locator('#dbx-insights svg[aria-label="Last 13 months sales trend"]').count(), 0, 'no zero-baseline chart');
    assert.match(await page.locator('.dbx-kpis').textContent(), /No observed sales/);
    state.mode = 'ok';
    check('no observed sales: Returns reads No observed sales / Not available; all-null trend shows the empty line');

    /* ── Phone 390, range = this month ── */
    await open('', 390);
    const tabs = page.getByRole('tablist', { name: 'Sales period' });
    await tabs.waitFor();
    assert.deepEqual((await tabs.getByRole('tab').allTextContents()).map(text => text.trim()), ['Today', 'FTD', 'MTD'], 'MTD range: no Selected tab');
    const selectedTab = tabs.getByRole('tab', { selected: true });
    assert.equal((await selectedTab.textContent()).trim(), 'MTD', 'MTD is selected by default');
    for (const box of await tabs.getByRole('tab').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height))) {
        assert.ok(box >= 44, `tab height ${box} is at least 44px`);
    }
    const tabStyle = await styleOf(selectedTab, ['color', 'background-color', 'border-top-color']);
    assert.equal(tabStyle.color, await token('--color-text'), 'selected tab is ink');
    assert.equal(tabStyle['background-color'], await token('--color-surface', 'background-color'), 'selected tab sits on the surface');
    assert.equal(tabStyle['border-top-color'], line, 'selected tab has the platinum line');
    const gold = [await token('--color-accent'), await token('--color-accent-hover'), await token('--color-accent-soft', 'background-color'), await token('--color-accent-border')];
    const tabColours = await tabs.getByRole('tab').evaluateAll(nodes => nodes.flatMap(node => {
        const style = getComputedStyle(node);
        return [style.color, style.backgroundColor, style.borderTopColor, style.borderBottomColor];
    }));
    assert.ok(tabColours.every(colour => !gold.includes(colour)), 'no gold on the tabs');
    const tabBar = await styleOf(tabs, ['border-top-color', 'background-color']);
    assert.equal(tabBar['border-top-color'], line);
    assert.equal(tabBar['background-color'], inset);
    const visibleKpis = page.locator('.dbx-kpis .kpi:visible');
    assert.equal(await visibleKpis.count(), 1, 'one period card shows at a time');
    await visibleKpis.first().locator('.kpi__value').first().waitFor();
    /* The comparison and the average bill are in Sales by head, not on the MTD
       card, so the card is read for what it does carry. */
    const phoneMtd = (await visibleKpis.first().innerText()).replace(/\s+/g, ' ');
    assert.match(phoneMtd, /MTD · Month to date/i, phoneMtd);
    assert.match(phoneMtd, /₹4\.87k/, phoneMtd);
    assert.match(phoneMtd, /01-Sep-2026 – 14-Sep-2026 · IST · 14 of 30 days elapsed/, phoneMtd);
    assert.equal(await visibleKpis.first().locator('.kpi-delta').count(), 0, 'the phone MTD card carries no delta either');
    assert.equal(await page.locator('.dbx-kpis').getByText('Selected-period Sales').count(), 0, 'no Selected-period card at any range');
    check('390 MTD range: tab group Today/FTD/MTD, 44px, ink selection, no gold, one card visible');

    /* Keyboard and click move the selection with the ARIA tabs pattern. */
    await selectedTab.focus();
    await page.keyboard.press('ArrowLeft');
    assert.equal((await tabs.getByRole('tab', { selected: true }).textContent()).trim(), 'FTD');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), 'FTD', 'focus follows the selection');
    await page.getByRole('tabpanel', { name: 'FTD' }).waitFor();
    assert.match(await page.getByRole('tabpanel', { name: 'FTD' }).textContent(), /FTD · For the day/);
    await page.keyboard.press('Home');
    assert.equal((await tabs.getByRole('tab', { selected: true }).textContent()).trim(), 'Today');
    const todayPanel = page.getByRole('tabpanel', { name: 'Today' });
    /* Round 2 reads the day first — date and feed time on one line, then the
       bills and how many open showrooms have sent them. */
    assert.match(await todayPanel.textContent(), /Partial day.*bills received till 13:40 IST.*5 of 9 open showrooms sent bills so far/s);
    await page.keyboard.press('End');
    assert.equal((await tabs.getByRole('tab', { selected: true }).textContent()).trim(), 'MTD');
    await tabs.getByRole('tab', { name: 'FTD' }).click();
    assert.equal(await page.getByRole('tabpanel', { name: 'FTD' }).isVisible(), true);
    check('390 tabs: Arrow/Home/End keys and click select panels; Today panel shows the partial-day state');

    /* Category mix under the hero. */
    const mix = page.locator('.dbx-mix__bar[role="img"]');
    assert.equal(await mix.getAttribute('aria-label'),
        'Category mix, 01-Sep-2026 – 14-Sep-2026 · IST: Gold Plain 62.1%, Diamond 25.1%, Antique / PJWS 9.7%, Others 3.0%, Unclassified 0.1%');
    const sliceColours = await mix.locator('.dbx-mix__slice').evaluateAll(nodes => nodes.map(node => [node.dataset.mix, getComputedStyle(node).backgroundColor]));
    const expected = {
        'gold-plain': await token('--color-category-gold', 'background-color'),
        'diamond-jewellery': await token('--color-category-diamond', 'background-color'),
        pjws: await token('--color-category-pjws', 'background-color'),
        others: await token('--color-category-others', 'background-color'),
        unclassified: await token('--color-text-muted', 'background-color'),
    };
    assert.deepEqual(sliceColours, Object.entries(expected), 'each slice is coloured by CAT_COLOR, in bucket order');
    const widths = await mix.locator('.dbx-mix__slice').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().width));
    assert.ok(widths[0] > widths[1] && widths[1] > widths[2] && widths[2] > widths[3], `slices sized by share: ${widths}`);
    assert.equal(await page.locator('#dbx-heads .dbx-headcol').count(), 5, 'the five head columns stay below the bar');
    check('390 category mix: stacked bar with aria-label shares and CAT_COLOR slices; five head columns kept');

    /* Sign out touch target, body size, fit. */
    const signOut = page.locator('.topbar-signout');
    const signBox = await signOut.boundingBox();
    assert.ok(signBox.width >= 44 && signBox.height >= 44, `Sign out is ${signBox.width}×${signBox.height}`);
    assert.equal(await signOut.getAttribute('aria-label'), 'Sign out');
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).fontSize), '12px', '390 body text is 12px (U044)');
    assert.ok(await fits('.dbx-report-note'), '390 report notes fit');
    assert.ok(await fits('.kpi__foot'), '390 KPI feet fit');
    await page.locator('#dbx-insights .dbx-kpi-lines span').first().waitFor();
    assert.ok(await fits('#dbx-insights .dbx-kpi-lines span'), '390 insight sub-lines fit');
    assert.ok(await fits('.dbx-insights__note'), '390 the insights footnote fits');
    assert.ok(await noOverflow(), '390 no horizontal scroll');
    await page.screenshot({ path: path.join(out, 'dashboard-design-qa-390.png'), fullPage: false });
    check('390: Sign out ≥ 44×44 with its aria-label; body 12px; no horizontal scroll');

    /* ── Phone 390, custom range: the SAME three tabs ── */
    await open('?from=2026-08-01&to=2026-08-31', 390);
    await tabs.waitFor();
    /* The tab group is fixed at Today / FTD / MTD for every range
       (Dashboard.jsx:883-887): there is no fourth "Selected" tab, because the
       selected period is Sales by head below the group, not a period card. */
    assert.deepEqual((await tabs.getByRole('tab').allTextContents()).map(text => text.trim()), ['Today', 'FTD', 'MTD']);
    assert.equal((await tabs.getByRole('tab', { selected: true }).textContent()).trim(), 'MTD', 'a custom range still opens on MTD');
    assert.equal(await page.locator('.dbx-kpis .kpi:visible').count(), 1, 'one period card at a time');
    assert.equal((await sectionOf('dbx-heads').locator('.sov-card__title').first().textContent()).trim(), 'Sales by head · Selected period');
    const phoneCustomTotal = (await page.locator('#dbx-heads [data-head-col="total"]').innerText()).replace(/\s+/g, ' ');
    assert.match(phoneCustomTotal, /12 bills · avg ₹406/, phoneCustomTotal);
    assert.match(await mix.getAttribute('aria-label'), /^Category mix, 01-Aug-2026 – 31-Aug-2026 · IST: /);
    assert.ok(await noOverflow(), '390 custom range: no horizontal scroll');
    for (const width of [360, 430]) {
        await page.setViewportSize({ width, height: 900 });
        assert.ok(await noOverflow(), `${width}: no horizontal scroll`);
    }
    await page.setViewportSize({ width: 768, height: 900 });
    await page.locator('.dbx-kpis > .kpi').first().waitFor();
    assert.equal(await page.locator('.dbx-period-tabs').count(), 0, '768: back to the grid');
    assert.equal(await page.locator('.dbx-kpis > .kpi').count(), 3, '768: the same three period cards');
    check('390 custom range: the same three tabs, MTD default, selected period in Sales by head; 360/430 fit; 768 grid');

    /* ── Route fallback skeleton wears the Pearl table skin ── */
    for (const width of [390, 1440]) {
        await open('', width);
        state.holdChunk = true;
        state.heldChunks = 0;
        await page.evaluate(() => { window.history.pushState({}, '', '/org/activity'); window.dispatchEvent(new PopStateEvent('popstate')); });
        const skeleton = page.locator('#main-content > [aria-busy="true"] table.table-skeleton');
        await skeleton.waitFor();
        assert.ok(state.heldChunks >= 1, `${width}: the page chunk is held`);
        assert.match(await skeleton.getAttribute('class'), /\bapp-data-table__table\b/, `${width}: route skeleton uses the Pearl table class`);
        assert.doesNotMatch(await skeleton.getAttribute('class'), /\bdata-table\b/, `${width}: not the legacy cream .data-table`);
        const th = await styleOf(skeleton.locator('thead th').first(), ['background-color']);
        assert.equal(th['background-color'], await token('--color-surface-muted', 'background-color'), `${width}: header cell is surface-muted`);
        const cells = await skeleton.locator('tbody td').evaluateAll(nodes => [...new Set(nodes.map(node => getComputedStyle(node).backgroundColor))]);
        assert.ok(cells.every(colour => !['rgb(255, 253, 248)', 'rgb(251, 246, 236)', 'rgb(251, 243, 228)'].includes(colour)), `${width}: no cream cells (${cells})`);
        assert.doesNotMatch(await skeleton.locator('.sk-th').first().evaluate(node => getComputedStyle(node).backgroundImage), /141, 101, 40/, `${width}: no old-gold header shimmer`);
        assert.ok(await noOverflow(), `${width}: route skeleton fits the page`);
        if (width === 1440) await page.screenshot({ path: path.join(out, 'dashboard-design-qa-route-skeleton-1440.png') });
        state.holdChunk = false;
        state.releaseChunk();
        await page.locator('#main-content > [aria-busy="true"] table.table-skeleton').waitFor({ state: 'detached' });
    }
    check('route fallback skeleton: app-data-table__table skin, no cream or gold, fits at 390 and 1440');

    assert.deepEqual(report.writes, [], 'No writes except POST /api/events/ticket');
    assert.deepEqual(report.errors, []);
} catch (error) {
    report.failure = error.message;
    await page?.screenshot({ path: path.join(out, 'dashboard-design-qa-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    for (const gate of Object.keys(state.gates)) releaseGate(gate);
    state.releaseChunk();
    await fs.writeFile(path.join(out, 'dashboard-design-qa-browser.json'), JSON.stringify({ ...report, requests: report.requests.length }, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, errors: report.errors }));
