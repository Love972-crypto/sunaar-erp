import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { sweepPhoneLayout } from './helpers/mobile-probe.mjs';

/* MoM / YoY comparisons on Home (#dbx-compare) and Sales (#sov-compare),
   in the Anvatrix layout. Synthetic data only; the one write allowed is the
   realtime ticket. The pulse payloads are the pulseInsights `comparable`
   shape: the page must state the basis (same days), name a showroom left out
   because it opened later, and never show 0% or +100% for a missing or ₹0
   base. */
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const out = evidenceDir();
clearStaleFailure(out, 'dashboard-comparisons-failure.png');
const NOW = new Date('2026-09-24T06:30:00Z');   // 12:00 IST on 24-Sep-2026
const report = { checks: [], writes: [], errors: [], showroomReads: [], kittyReads: [] };
/* /sales/kitty-window: Kitty is stored per month and per period (K = 3 in
   September: 1-10, 11-20, 21-30). A range inside period 3 is answered by
   period 3 so far; month to date by the month table. */
const kittyFor = (from, to) => {
    const inPeriod3 = from >= '2026-09-21';
    const window = inPeriod3
        ? { available: true, from: '2026-09-21', to: '2026-09-24', exact: from === '2026-09-21', soFar: true,
            pieces: [{ month: '2026-09', kind: 'periods', periodNos: [3], start: '2026-09-21', end: '2026-09-30' }] }
        : { available: true, from: '2026-09-01', to: '2026-09-24', exact: from === '2026-09-01', soFar: true,
            pieces: [{ month: '2026-09', kind: 'month', periodNos: [], start: '2026-09-01', end: '2026-09-30' }] };
    const gross = inPeriod3 ? 400_000 : 3_370_000;
    return {
        range: { from, to }, today: '2026-09-24', selection: { branchCodes: [], valid: true },
        kitty: { status: 'ok', window, stores: [{ branch_id: 1, branch_code: 'DLK', status: 'ok', gross_new_value: gross, new_accounts: inPeriod3 ? 3 : 37 }],
            total: { gross_new_value: gross, new_accounts: inPeriod3 ? 3 : 37, observedShowrooms: 1, eligibleShowrooms: 1 } },
        collection: { status: 'ok', window: { ...window, from: '2026-09-01', exact: false,
            pieces: [{ month: '2026-09', kind: 'month', periodNos: [], start: '2026-09-01', end: '2026-09-30' }] },
            stores: [], total: { collection_value: 30_900_000, observedShowrooms: 1, eligibleShowrooms: 1 } },
    };
};
/* One showroom row per applied range: August sells ₹5Cr, September ₹7.07Cr,
   so a showroom section that ignores the dates shows the wrong one. */
const showroomRow = (value) => {
    const cats = value === 70_700_000 ? [48_900_000, 4_310_000, 17_490_000, 0] : [30_000_000, 5_000_000, 15_000_000, 0];
    return { _branch_id: 1, branch_code: 'DLK', branch_name: 'Synthetic DLK', coverage: true, coverage_state: 'data_present',
        value, bills: 411, pieces: 900, avg_ticket: value / 411,
        by_category: ['gold-plain', 'diamond-jewellery', 'pjws', 'others'].map((slug, index) => ({ slug, value: cats[index], pieces: 1 })) };
};
const USER = { id: 999999, full_name: 'QA Fixture', role: 'super_admin', account_type: 'admin', emp_code: '900001' };

const unavailable = (elapsedDays) => ({
    window: { from: null, to: null, available: false, reason: 'range_overlaps_comparison', elapsedDays, comparisonDays: null },
    basis: 'comparison-unavailable', branchCount: 0, openedLater: [],
    thisMtd: { value: null }, lmMtd: { value: null }, lyMtd: { value: null }, growth: { value: null },
});
const pulseFor = (from, to) => {
    const mtd = from === '2026-09-01';
    return {
        asOf: to, rangeMode: true, selection: { branchCodes: [], valid: true },
        thisMtd: {
            window: { from, to },
            coverage: { showrooms: 4, eligibleShowrooms: 4, observedShowrooms: 4, missingShowrooms: 0, registeredShowrooms: 0, notOpenShowrooms: 0 },
            totals: { value: 1500, pieces: 12, bills: 4, avgTicket: 375, returnRatioPct: 0 },
            buckets: [],
        },
        comparable: mtd ? {
            mom: { window: { from: '2026-08-01', to: '2026-08-24', available: true, reason: null, elapsedDays: 24, comparisonDays: 24 },
                basis: 'observed-records', branchCount: 3, openedLater: [{ code: 'N18', activeSince: '2026-08-15' }],
                thisMtd: { value: 1200 }, lmMtd: { value: 1000 }, growth: { value: 20 } },
            yoy: { window: { from: '2025-09-01', to: '2025-09-24', available: true, reason: null, elapsedDays: 24, comparisonDays: 24 },
                basis: 'no-common-observations', branchCount: 0, openedLater: [{ code: 'N18', activeSince: '2026-08-15' }],
                thisMtd: { value: null }, lyMtd: { value: null }, growth: { value: null } },
        } : {
            mom: unavailable(177),
            yoy: { window: { from: '2025-04-01', to: '2025-09-24', available: true, reason: null, elapsedDays: 177, comparisonDays: 177 },
                basis: 'observed-records', branchCount: 2, openedLater: [],
                thisMtd: { value: 500 }, lyMtd: { value: 0 }, growth: { value: null } },
        },
    };
};

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
try {
    const context = await browser.newContext({ timezoneId: 'America/Los_Angeles' });
    await context.addInitScript(saved => { localStorage.setItem('sunaar.token', 'isolated-fixture'); localStorage.setItem('sunaar.user', JSON.stringify(saved)); }, USER);
    const handleRoute = async route => {
        const url = new URL(route.request().url());
        if (!url.pathname.startsWith('/api/')) return url.origin === new URL(base).origin ? route.continue() : route.abort();
        const live = answerLiveEvents(route);
        if (live) return live;
        if (route.request().method() !== 'GET') {
            report.writes.push(`${route.request().method()} ${url.pathname}`);
            return route.fulfill({ status: 405, json: { message: 'Fixture is read-only' } });
        }
        const endpoint = url.pathname.slice(4);
        let data = { rows: [], data: [], total: 0, page: 1, pages: 1 };
        if (endpoint === '/auth/me') data = { user: USER };
        if (endpoint === '/sales/reporting-roster') data = { roster: [], selection: { branchCodes: [], valid: true } };
        if (endpoint === '/sales/pulse') data = pulseFor(url.searchParams.get('from'), url.searchParams.get('to'));
        if (endpoint === '/sales/day') data = { date: url.searchParams.get('date'), selection: { branchCodes: [], valid: true }, totals: { value: 100, pieces: 1, bills: 1 } };
        if (endpoint === '/targets/dashboard') data = { stores: [{ branch_id: 1, branch_code: 'DLK', branch_name: 'Synthetic DLK', coverage: true,
            heads: { sale: { actual: 1, target: 2, achievement_pct: 50 } }, kitty: { grossNewValue: 1_250_000 } }],
            rsos: [], selection: { branchCodes: [], valid: true } };
        if (endpoint === '/sales/kitty-window') {
            const from = url.searchParams.get('from'), to = url.searchParams.get('to');
            report.kittyReads.push(`${from}..${to}`);
            data = kittyFor(from, to);
        }
        if (endpoint === '/sales/showrooms-range') {
            const from = url.searchParams.get('from'), to = url.searchParams.get('to');
            report.showroomReads.push(`${from}..${to}`);
            data = { total: 1, page: 1, pages: 1, rows: [showroomRow(from === '2026-08-01' ? 50_000_000 : 70_700_000)] };
        }
        if (endpoint === '/sales/branches-trend') data = { monthlyTotals: [
            { month: '2026-09', value: 526000000, bills: 10, pieces: 20, avgTicket: 100, coverage: true },
            { month: '2026-08', value: 500000000, bills: 10, pieces: 20, avgTicket: 100, coverage: true },
        ] };
        if (endpoint === '/sales/founder-insights') data = { available: false, reason: 'role_not_permitted' };
        return route.fulfill({ status: 200, json: data });
    };
    await context.route('**/*', handleRoute);
    page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.on('pageerror', error => report.errors.push(error.message));
    await page.clock.install({ time: NOW });

    const figure = (section, kind) => page.locator(`#${section} [data-comparison="${kind}"]`);
    const valueOf = async (section, kind) => (await figure(section, kind).locator('.ax-stat-value').innerText()).trim();
    const captionOf = async (section, kind) => (await figure(section, kind).locator('.ax-stat-foot').innerText()).trim();
    const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

    for (const [route, section] of [['/dashboard', 'dbx-compare'], ['/sales/dashboard', 'sov-compare']]) {
        for (const width of [360, 1440]) {
            await page.setViewportSize({ width, height: 900 });
            await page.goto(`${base}${route}`);
            await figure(section, 'mom').locator('.ax-stat-value').filter({ hasText: '+20.0%' }).waitFor();
            assert.equal(await valueOf(section, 'mom'), '+20.0%');
            /* The Sales Dashboard writes the exact pair on a phone (no hover there). */
            assert.equal(await captionOf(section, 'mom'),
                `1–24 Sep 2026 vs 1–24 Aug 2026 · same 24 days · ₹1.2K vs ₹1K · 3 showrooms trading in both · includes today so far · N18 opened 15-Aug-2026 · left out${section === 'sov-compare' && width < 768 ? ' · exact ₹1,200 vs ₹1,000' : ''}`,
                `${route}: MTD against the same days last month, with the showroom left out named`);
            assert.equal(await valueOf(section, 'yoy'), 'No data', `${route}: no showroom traded in both years`);
            assert.doesNotMatch(await figure(section, 'yoy').innerText(), /%/, `${route}: never 0% or +100% without a base`);
            assert.match(await captionOf(section, 'yoy'), /^1–24 Sep 2026 vs 1–24 Sep 2025 · same 24 days · No showroom has sales in both periods/);
            assert.ok(await noOverflow(), `${route} overflow at ${width}`);
            if (route === '/dashboard') {
                /* Owner bug: the first month row sat flush against the Business
                   insights cards. It must start one card gap below them. */
                await page.locator('#dbx-insights .ax-list-card').first().waitFor();
                const gap = await page.evaluate(() => {
                    const grid = document.querySelector('#dbx-insights .ax-field-grid');
                    const first = document.querySelector('#dbx-insights .ax-list-card');
                    return { space: first.getBoundingClientRect().top - grid.getBoundingClientRect().bottom,
                        cardGap: parseFloat(getComputedStyle(grid).rowGap) };
                });
                assert.ok(gap.cardGap > 0 && Math.abs(gap.space - gap.cardGap) <= 1,
                    `${width}: the month list starts one card gap below the cards (${JSON.stringify(gap)})`);
                report.checks.push(`${width}: insights month list gap ${gap.space}px = card gap ${gap.cardGap}px`);
            }
            if (width === 1440) await page.screenshot({ path: path.join(out, `${section}-${width}.png`), fullPage: true });
        }
        report.checks.push(`${route}: MoM same-day basis, N18 left out, YoY No data`);

        await page.goto(`${base}${route}?from=2026-04-01&to=2026-09-24`);
        await figure(section, 'mom').locator('.ax-stat-value').filter({ hasText: 'Not comparable' }).waitFor();
        assert.match(await captionOf(section, 'mom'), /month or longer/);
        assert.equal(await valueOf(section, 'yoy'), 'Not comparable', `${route}: a ₹0 base gives no percentage`);
        assert.match(await captionOf(section, 'yoy'), /Last year was ₹0 · no % change on a base of ₹0 or less/);
        assert.doesNotMatch(await figure(section, 'yoy').innerText(), /\+100|0\.0%/);
        report.checks.push(`${route}: FY range — MoM not comparable, YoY ₹0 base not comparable`);
    }
    /* Showroom cards: the category mix, avg ticket and Kitty on both pages,
       and Home's showroom section follows the applied dates. */
    const kittySection = { '/dashboard': 'dbx-kitty', '/sales/dashboard': 'sov-kitty' };
    const openCard = async (section) => {
        const head = page.locator(`#${section} .ax-list-head`, { hasText: 'DLK' });
        await head.waitFor();
        if (await head.getAttribute('aria-expanded') !== 'true') await head.click();
        return page.locator(`#${section} .ax-list-card`, { hasText: 'DLK' });
    };
    for (const [route, section] of [['/dashboard', 'dbx-showrooms'], ['/sales/dashboard', 'sov-showrooms']]) {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(`${base}${route}`);
        const card = await openCard(section);
        const text = (await card.innerText()).replace(/\s+/g, ' ');
        for (const line of ['Gold plain ₹4.89Cr · 69.2%', 'Diamond ₹43.1L · 6.1%', 'Antique / PJWS ₹1.75Cr · 24.7%', 'Others ₹0 · 0.0%',
            'Avg ticket ₹1.72L', 'Kitty gross new ₹33.7L · 1–24 Sep 2026 · so far']) {
            assert.ok(text.includes(line), `${route}: "${line}" in the DLK card (${text})`);
        }
        /* Owner rule: every field label in the card is one line. */
        const labelLines = await card.locator('.ax-list-fact-k').evaluateAll((nodes) => nodes.map((node) => ({
            text: node.textContent, lines: Math.round(node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight)) })));
        assert.ok(labelLines.every((label) => label.lines === 1), `${route}: one-line card labels (${JSON.stringify(labelLines)})`);
        report.checks.push(`${route}: DLK card shows the category mix, avg ticket and Kitty; ${labelLines.length} labels on one line`);

        /* One day: Kitty is the stored period that covers it, so far — never the month. */
        await page.goto(`${base}${route}?from=2026-09-24&to=2026-09-24`);
        const dayCard = await openCard(section);
        await dayCard.getByText('₹4L · 21–24 Sep 2026 · period 3 · so far').waitFor();
        assert.doesNotMatch(await dayCard.innerText(), /33\.7L/);
        /* The Kitty line never says the month; Home's head-target note does
           name the whole target month (HOME-23), which is right there. */
        const dayKitty = dayCard.locator('.ax-list-facts > div').filter({ has: page.locator('.ax-list-fact-k', { hasText: /^Kitty gross new$/ }) });
        assert.doesNotMatch(await dayKitty.innerText(), /whole month|· 1–24 Sep 2026/);
        assert.match(await page.locator(`#${section}`).innerText(),
            /Kitty for 24-Sep-2026 was not recorded by day · shows 21–24 Sep 2026 · period 3 · so far/);
        report.checks.push(`${route}: a one-day range shows Kitty period 3 so far with the grain note`);

        /* Kitty block: FTD beside MTD per measure, FTD honestly unavailable. */
        const block = page.locator(`#${kittySection[route]} [data-kitty-block]`);
        await block.locator('[data-kitty="gross-ftd"] .ax-stat-value', { hasText: 'FTD not available' }).waitFor();
        assert.match(await block.locator('[data-kitty="gross-ftd"]').innerText(),
            /23-Sep-2026 · not recorded by day · 21–24 Sep 2026 · period 3 · so far: ₹4L/);
        assert.match(await block.locator('[data-kitty="collection-ftd"]').innerText(), /Collection is recorded per month · 1–24 Sep 2026 · so far: ₹3\.09Cr/);
        const rows = await block.evaluate((grid) => [...grid.querySelectorAll('[data-kitty$="-ftd"]')].map((ftd) => {
            const mtd = grid.querySelector(`[data-kitty="${ftd.dataset.kitty.replace('-ftd', '-month')}"]`);
            const a = ftd.getBoundingClientRect(), b = mtd.getBoundingClientRect();
            const eyebrows = [ftd, mtd].map((cell) => { const e = cell.querySelector('.ax-stat-eyebrow');
                return Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight)); });
            return { top: [a.top, b.top], height: [a.height, b.height], stat: [ftd.firstElementChild.getBoundingClientRect().height, mtd.firstElementChild.getBoundingClientRect().height], eyebrows };
        }));
        assert.equal(rows.length, 3, 'gross new, new accounts and collection');
        for (const row of rows) {
            assert.equal(row.top[0], row.top[1], `${route}: FTD and MTD share a row (${JSON.stringify(row)})`);
            assert.ok(Math.abs(row.stat[0] - row.stat[1]) <= 1, `${route}: equal-height cards (${JSON.stringify(row)})`);
            assert.deepEqual(row.eyebrows, [1, 1], `${route}: one-line Kitty labels`);
        }
        report.checks.push(`${route}: Kitty block FTD | MTD rows aligned, equal height, FTD not available with the period figure`);
    }
    report.showroomReads.length = 0;
    await page.goto(`${base}/dashboard?from=2026-08-01&to=2026-08-31`);
    const august = await openCard('dbx-showrooms');
    await august.locator('.ax-list-figure', { hasText: '₹5Cr' }).waitFor();
    assert.ok(report.showroomReads.includes('2026-08-01..2026-08-31'), `Home read the showrooms for the applied range (${report.showroomReads})`);
    assert.ok(!report.showroomReads.includes('2026-09-01..2026-09-24'), 'and never the hard-coded MTD');
    assert.match((await august.innerText()).replace(/\s+/g, ' '), /Gold plain ₹3Cr · 60\.0%/);
    /* HOME-25: the drill names its bill count. */
    await august.getByRole('button', { name: 'Open 411 bills', exact: true }).click();
    await page.waitForURL(/\/sales\/branch\/DLK/);
    const drilled = new URL(page.url());
    assert.equal(drilled.searchParams.get('from'), '2026-08-01', 'Open bills carries the applied range');
    assert.equal(drilled.searchParams.get('to'), '2026-08-31');
    report.checks.push('Home: the showroom section and Open bills follow the applied date range');

    /* Phone layout (owner, 24-Sep-2026: "Mobile me UI ache se align nahi
       hai"): the one-day range - the longest Kitty FTD | MTD captions and
       grain note - on both pages with the DLK card open, at 360 / 390 / 430
       on a touch screen (web/test/helpers/mobile-probe.mjs). */
    {
        const phoneContext = await browser.newContext({ timezoneId: 'America/Los_Angeles', hasTouch: true });
        await phoneContext.addInitScript(saved => { localStorage.setItem('sunaar.token', 'isolated-fixture'); localStorage.setItem('sunaar.user', JSON.stringify(saved)); }, USER);
        await phoneContext.route('**/*', handleRoute);
        const phone = await phoneContext.newPage();
        phone.setDefaultTimeout(20000);
        phone.on('pageerror', error => report.errors.push(`phone: ${error.message}`));
        await phone.clock.install({ time: NOW });
        report.phoneLayout = [];
        for (const [route, section, kitty] of [['/dashboard', 'dbx-showrooms', 'dbx-kitty'], ['/sales/dashboard', 'sov-showrooms', 'sov-kitty']]) {
            await sweepPhoneLayout(phone, `${route} one day, DLK open`, {
                results: report.phoneLayout,
                open: async () => {
                    await phone.goto(`${base}${route}?from=2026-09-24&to=2026-09-24`);
                    await phone.locator(`#${kitty} [data-kitty="gross-ftd"] .ax-stat-value`, { hasText: 'FTD not available' }).waitFor();
                    const head = phone.locator(`#${section} .ax-list-head`, { hasText: 'DLK' });
                    await head.click();
                    await phone.locator(`#${section} .ax-list-card`, { hasText: 'DLK' }).getByText('₹4L · 21–24 Sep 2026 · period 3 · so far').waitFor();
                },
            });
        }
        await phoneContext.close();
        report.checks.push('phone layout probe: one-day range on Home and the Sales Dashboard, DLK open, at 360 / 390 / 430 on a touch screen');
    }

    assert.deepEqual(report.writes, []);
    assert.deepEqual(report.errors, []);
} catch (error) {
    report.failure = error.message;
    report.body = await page?.locator('body').innerText().catch(() => null);
    await page?.screenshot({ path: path.join(out, 'dashboard-comparisons-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(out, 'dashboard-comparisons-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, errors: report.errors }));
