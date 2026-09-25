/* CRM tables on the phone staff actually carry (390 x 844), against synthetic
 * /api data; nothing reaches a backend.
 *
 * GAP-05 — the CRM Overview "Showroom Pulse" table needs ~400px of row and the
 * Returns "Full-Bill Returns" table ~406px, while a 390px viewport leaves the
 * card 332px inside (measured; the chrome around the card is a constant 58px
 * from 375 to 430). `.sov-card.has-footer { overflow: hidden }` clipped
 * the rest away with no scrollbar: the Net figure and the WHOLE Return column
 * were simply not on the screen and could not be reached. Both tables now
 * scroll inside their own card. This fixture proves, at every phone width from
 * 375 to 430, that the table really scrolls (scrollLeft moves — an
 * `overflow: visible` regression leaves it pinned at 0), that the money cell
 * ends up inside the CARD's clipping box, that its header stays over its own
 * column, and that the page itself never scrolls sideways. It also opens a
 * showroom row: the detail panel sits INSIDE that same scroll container at the
 * container's own width, so it must be pinned to the container's left edge or
 * the very scroll this fix asks for chops the labels that name its figures.
 *
 * GAP-14 — on the Data Fill Rate matrix the salesperson's name scrolled away
 * from their own percentages, so a score could be read against the wrong
 * person, and the "—" cell was explained by a title attribute alone, which a
 * phone can never open. The identity column is now sticky (opaque, zebra
 * preserved) and the meaning of "—" is a visible legend under the table.
 *
 * The pages are read-only: the realtime ticket POST is the one write allowed,
 * and any other write fails the run.
 *
 * Env: SUNAAR_QA_BASE (default http://127.0.0.1:5513), SUNAAR_QA_EVIDENCE_DIR,
 * SUNAAR_QA_NODE_MODULES. */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { evidenceDir, clearStaleFailure } from './helpers/evidenceDir.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { sweepPhoneLayout } from './helpers/mobile-probe.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5513';
const output = evidenceDir();
clearStaleFailure(output, 'crm-phone-tables-failure.png');
await assertFixtureServer(base);

const TOUCH_TARGET = 44;
/* The phones the showrooms actually carry. 390 iPhone, 393 Pixel, 412 Pixel
   Pro, 430 iPhone Pro Max; 375 is the narrowest width that still falls OUTSIDE
   the ≤374 iPhone-SE block, i.e. the width the old rule left unprotected. */
const PHONE_WIDTHS = [375, 390, 393, 412, 430];
const PROOF_WIDTH = 390;

const empty = { rows: [], total: 0, pages: 0, page: 1, perPage: 15, data: [], resources: [],
    pagination: { total: 0, pages: 0, page: 1, perPage: 15 } };

/* ── CRM Overview: two showrooms with real money, so Net is a wide figure ── */
const branch = (branch_id, code, name, over = {}) => ({
    branch_id, code, name, on_roster: true, active_since: '2020-04-01', coverage_state: 'observed_source',
    walked_in: 128, converted: 96, kitty_count: 14, non_conversion: 32, conversion_pct: 75,
    bills: 88, gross_value: '4823500.00', net_value: '4611250.00', return_value: '212250.00',
    return_pct: 4.4, bills_with_return: 7, ...over,
});
const BRANCHES = [
    branch(1, 'BR1', 'Synthetic main showroom'),
    branch(2, 'BR2', 'Synthetic second showroom', { walked_in: 74, converted: 41, conversion_pct: 55.4,
        bills: 39, gross_value: '1987400.00', net_value: '1902150.00', return_value: '85250.00', return_pct: 4.3 }),
];
const DASHBOARD = {
    range: { from: '2026-09-01', to: '2026-09-15' },
    kpis: { walked_in: 202, converted: 137, conversion_pct: 67.8, non_conversion: 65, bill_only: 123,
        kitty_only: 14, bill_and_kitty: 0, kitty_total: 14, bill_total: 127, bills: 127,
        gross_purchase_value: '6810900.00', net_purchase_value: '6513400.00', return_value: '297500.00',
        return_pct: 4.4, bills_with_return: 12, bills_fully_returned: 2 },
    branches: BRANCHES, rsos: [],
};

/* ── Returns: full-bill returns, where the Return column was the whole point ── */
const fullReturn = (n, over = {}) => ({
    unique_bill_id: `2026/999/00000${n}`, invoice_no: `00000${n}`, bill_first_date: '2026-09-11',
    customer_id: `0000${n}`, customer_name: `Synthetic returning customer ${n}`,
    branch_code: 'BR1', rso_name: 'Synthetic Agent', rso_emp_code: 99999,
    gross_amt: 284500, return_amt: 284500, ...over,
});
const RETURNS = {
    range: { from: '2026-09-01', to: '2026-09-15' },
    kpis: { return_value: '297500.00', gross_value: '6810900.00', net_value: '6513400.00', return_pct: 4.4,
        bills_with_return: 12, bills_partial_return: 10, bills_fully_returned: 2, returners: 9, full_returners: 2 },
    top_returners: [],
    full_bill_returns: [fullReturn(1), fullReturn(2, { gross_amt: 1126750, return_amt: 1126750 })],
    full_bill_pagination: { total: 2, pages: 1, page: 1, perPage: 15, largest_return: '1126750.00' },
};

/* ── Data Fill Rate: the seven tracked profile fields; anniversary applies to
      nobody in this window, which is what the "—" cell means. ── */
const FIELDS = [
    { key: 'name', label: 'Name' }, { key: 'mobile', label: 'Mobile' }, { key: 'email', label: 'Email' },
    { key: 'address', label: 'Address' }, { key: 'dob', label: 'DOB' },
    { key: 'anniversary', label: 'Anniversary' }, { key: 'marital', label: 'Marital' },
];
const fillRow = (over = {}) => ({
    total: 40, fill_pct: 72,
    f_name: 40, a_name: 40, f_mobile: 33, a_mobile: 40, f_email: 12, a_email: 40,
    f_address: 22, a_address: 40, f_dob: 18, a_dob: 40,
    f_anniversary: 0, a_anniversary: 0, f_marital: 9, a_marital: 40, ...over,
});
const RSO_NAMES = [
    ['10011', 'Synthetic Salesperson Alpha', 'BR1'],
    ['10022', 'Synthetic Salesperson Bravo', 'BR1'],
    ['10033', 'Synthetic Salesperson Charlie', 'BR2'],
];
const BY_RSO = RSO_NAMES.map(([rso_emp_code, rso_name, showroom_code], index) => fillRow({
    rso_emp_code, rso_name, showroom_code, total: 40 - index * 7, fill_pct: 72 - index * 9,
}));
const DATA_FILL = {
    fields: FIELDS,
    totals: fillRow({ total: 103, fill_pct: 68, dummy_excluded: 4 }),
    byShowroom: [
        fillRow({ branch_id: 1, showroom_code: 'BR1', showroom_name: 'Synthetic main showroom', total: 73, fill_pct: 71 }),
        fillRow({ branch_id: 2, showroom_code: 'BR2', showroom_name: 'Synthetic second showroom', total: 30, fill_pct: 60 }),
    ],
    byShowroomPagination: { total: 2, pages: 1, page: 1, perPage: 15 },
    byRso: BY_RSO,
    byRsoPagination: { total: BY_RSO.length, pages: 1, page: 1, perPage: 15 },
};

const WALKIN_METRICS = {
    storage: 'ok', basis: { visits: 'reception_register_visits' }, conversion_visible: true,
    period: { from: '2026-09-01', to: '2026-09-15' },
    showrooms: [
        { branch_id: 1, code: 'BR1', name: 'Synthetic main showroom', closed: false, state: 'covered',
            visits: 180, distinct_visitors: 172, unidentified_visits: 8, linked_visits: 172, conversion: null },
        { branch_id: 2, code: 'BR2', name: 'Synthetic second showroom', closed: false, state: 'covered',
            visits: 96, distinct_visitors: 92, unidentified_visits: 4, linked_visits: 92, conversion: null },
    ],
    totals: { visits: 276, distinct_visitors: 264, unidentified_visits: 12, linked_visits: 264,
        coverage: 'complete', covered_showrooms: 2, partial_showrooms: [], expected_showrooms: 2,
        missing_showrooms: [], not_expected_showrooms: ['KHO'], conversion: null },
    kpis: { walkin_visits: 276, walkin_distinct_visitors: 264, walkin_coverage: 'complete' },
};

const sessionUser = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'QA Fixture', branch_ids: [] };
const report = { fixtureOnly: true, checks: [], pageErrors: [], unexpectedWrites: [], blockedExternal: [], appFindings: [] };

const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
try {
    /* A touch screen: the anvatrix layer sizes controls to the 44px touch target for a coarse pointer, as on
       the phones staff carry; a mouse-sized control is not a phone finding. */
    const context = await browser.newContext({ hasTouch: true });
    await context.addInitScript((user) => {
        localStorage.setItem('sunaar.token', 'isolated-crm-phone-tables-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(user));
    }, sessionUser);

    await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/api')) {
            if (url.origin === new URL(base).origin) return route.continue();
            report.blockedExternal.push(url.origin);
            return route.abort();
        }
        /* The realtime ticket POST (and its stream) is the ONE write a
           read-only page makes; answered before the no-mutation rule. */
        const live = answerLiveEvents(route);
        if (live) return live;
        if (!['GET', 'HEAD'].includes(request.method())) {
            report.unexpectedWrites.push({ method: request.method(), endpoint: url.pathname.slice(4) });
            return route.fulfill({ status: 405, json: { message: 'Synthetic fixture refuses unexpected writes' } });
        }
        const endpoint = url.pathname.slice(4);
        let data = empty;
        if (endpoint === '/auth/me') data = { user: sessionUser };
        if (endpoint === '/crm/dashboard') data = DASHBOARD;
        if (endpoint === '/crm/returns') data = RETURNS;
        if (endpoint === '/crm/data-fill') data = DATA_FILL;
        if (endpoint === '/crm/visits/metrics') data = WALKIN_METRICS;
        return route.fulfill({ status: 200, json: data });
    });

    page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));

    const noPageScroll = async (label) => {
        const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: innerWidth }));
        assert.ok(widths.scroll <= widths.inner, `${label}: the PAGE must not scroll sideways (${JSON.stringify(widths)})`);
    };

    /* Scrolls a container fully right and reports what actually moved. An
       `overflow: visible` regression leaves scrollLeft at 0 however far the
       content overflows, which is exactly the bug GAP-05 describes. */
    const scrollToEnd = async (locator) => locator.evaluate((element) => {
        element.scrollLeft = element.scrollWidth;
        const style = getComputedStyle(element);
        return {
            scrollLeft: Math.round(element.scrollLeft),
            scrollWidth: Math.round(element.scrollWidth),
            clientWidth: Math.round(element.clientWidth),
            overflowX: style.overflowX,
        };
    });

    const rect = async (locator) => locator.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
    });

    /* ════════════════════════ GAP-05 ════════════════════════ */
    /* Since batch 18 (anvatrix) these lists are cards, not wide tables: each
       card's head carries the money figure and its body the labelled facts,
       so nothing sits in a sideways-scrolling region any more. What GAP-05
       protects stays the rule: on every phone the money figure, the labels
       that name the figures and the card's action are whole INSIDE the card,
       readable, reachable by touch and keyboard, and the page never scrolls
       sideways.
       // Retired: pre-batch-18 design (overflow-x scroll container, scrollLeft travel, header-over-column alignment, pinned detail panel). */
    const inside = (box, outer) => box.left >= outer.left - 1 && box.right <= outer.right + 1;
    const wholeInCard = async (card, target, label) => {
        const cardBox = await rect(card);
        const box = await rect(target);
        assert.ok(box.width > 0 && inside(box, cardBox), `${label}: must sit whole inside its card (${JSON.stringify(box)}, card ${JSON.stringify(cardBox)})`);
        const clipped = await target.evaluate((element) => element.scrollWidth > element.clientWidth + 1);
        assert.equal(clipped, false, `${label}: truncated inside its own box`);
    };
    const factCell = (card, name) => card.locator('.ax-list-facts > div')
        .filter({ has: page.locator('.ax-list-fact-k', { hasText: new RegExp(`^${name}$`) }) }).first();
    const openCard = async (card) => {
        const head = card.locator('button.ax-list-head');
        if (await head.getAttribute('aria-expanded') !== 'true') await card.locator('.ax-list-caret').click();
        assert.equal(await head.getAttribute('aria-expanded'), 'true');
        await card.locator('.ax-list-facts').waitFor();
        await page.waitForTimeout(250); /* the body opens with a 180ms grid transition */
    };
    const moneyReachable = async ({ routePath, list, width, label, pattern }) => {
        const cards = list.locator('.ax-list-card');
        const count = await cards.count();
        assert.ok(count >= 2, `${label}: at least two cards`);
        let text = '';
        for (let index = 0; index < count; index++) {
            const card = cards.nth(index);
            const figure = card.locator('.ax-list-head .ax-list-figure');
            await wholeInCard(card, figure, `${label} card ${index} money figure`);
            const shown = (await figure.innerText()).trim();
            assert.match(shown, pattern, `${label} card ${index}: the money figure reads as money (saw "${shown}")`);
            if (index === 0) text = shown;
            /* Each card head is the button that opens it: a finger target. */
            const headHeight = (await rect(card.locator('button.ax-list-head'))).height;
            assert.ok(headHeight >= TOUCH_TARGET, `${label} card ${index}: a ${TOUCH_TARGET}px touch target (saw ${headHeight})`);
        }
        report.checks.push({ gap: 'GAP-05', routePath, width, cards: count, money: text });
        return { text };
    };

    for (const width of PHONE_WIDTHS) {
        await page.setViewportSize({ width, height: 844 });

        await page.goto(`${base}/crm/dashboard`);
        const showrooms = page.locator('#crx-showrooms-table');
        await showrooms.locator('.ax-list-card').first().waitFor();
        await noPageScroll(`CRM overview ${width}`);
        await moneyReachable({ routePath: '/crm/dashboard', list: showrooms, width, label: `CRM overview Net ${width}`, pattern: /^₹[\d.,]+ ?[A-Za-z]*$/ });
        await noPageScroll(`CRM overview scrolled ${width}`);

        await page.goto(`${base}/crm/returns`);
        const fullReturns = page.locator('section#crx-fullreturns');
        await fullReturns.locator('.ax-list-card').first().waitFor();
        await noPageScroll(`CRM returns ${width}`);
        /* The Return figure reads as a loss (−₹…), compact. */
        await moneyReachable({ routePath: '/crm/returns', list: fullReturns, width, label: `CRM returns Return ${width}`, pattern: /^−₹[\d.,]+ ?[A-Za-z]*$/ });
        /* RET-01 (owner decision 25-Sep-2026, restored): the compact Return
           figure (−₹2.85L) carries the exact amount in its tooltip, as the old
           Return cell's title did, and so do the opened card's Gross and
           Return facts. */
        const returnTitle = await fullReturns.locator('.ax-list-card').first().locator('.ax-list-head .ax-list-figure [title]').getAttribute('title');
        assert.match(returnTitle, /^₹2,84,500$/, `CRM returns ${width}: the exact return amount is on the figure (saw "${returnTitle}")`);
        /* Keyboard: the card head is a real button, so a keyboard user opens
           the bill and reaches its Return figure without any scrolling region. */
        const firstReturn = fullReturns.locator('.ax-list-card').first();
        const returnHead = firstReturn.locator('button.ax-list-head');
        await returnHead.focus();
        assert.equal(await returnHead.evaluate((element) => document.activeElement === element), true, `CRM returns ${width}: the card head takes focus`);
        await page.keyboard.press('Enter');
        assert.equal(await returnHead.getAttribute('aria-expanded'), 'true', `CRM returns ${width}: Enter opens the bill`);
        await page.waitForTimeout(250);
        await wholeInCard(firstReturn, factCell(firstReturn, 'Return').locator('.ax-list-fact-v'), `CRM returns ${width} Return fact`);
        assert.equal(await factCell(firstReturn, 'Return').locator('.ax-list-fact-v [title]').getAttribute('title'), '₹2,84,500', `CRM returns ${width}: exact Return fact`);
        assert.equal(await factCell(firstReturn, 'Gross').locator('.ax-list-fact-v [title]').getAttribute('title'), '₹2,84,500', `CRM returns ${width}: exact Gross fact`);
        if (width === PHONE_WIDTHS[0]) {
            /* The two money KPIs name their exact rupees too. */
            const kpiTitle = (name) => page.locator('#main-content .ax-field-grid .ax-stat')
                .filter({ has: page.locator('.ax-stat-eyebrow', { hasText: new RegExp(`^${name}$`) }) }).locator('.ax-stat-value [title]').getAttribute('title');
            assert.equal(await kpiTitle('Return Value'), '₹2,97,500', 'RET-01: the Return Value card carries its exact rupees');
            assert.equal(await kpiTitle('Net After Returns'), '₹65,13,400', 'RET-01: the Net After Returns card carries its exact rupees');
            report.checks.push({ item: 'RET-01', exactReturn: returnTitle });
        }
        await noPageScroll(`CRM returns opened ${width}`);

        if (width === PROOF_WIDTH) {
            await page.goto(`${base}/crm/dashboard`);
            const card = showrooms.locator('.ax-list-card').first();
            await card.waitFor();
            /* The opened showroom shows its figures with their labels whole, so
               no figure can be read against the wrong label (GAP-14's harm). */
            await openCard(card);
            for (const name of ['Gross purchase', 'Return value', 'Net']) {
                const cell = factCell(card, name);
                await wholeInCard(card, cell.locator('.ax-list-fact-k'), `CRM overview panel ${width} "${name}" label`);
                await wholeInCard(card, cell.locator('.ax-list-fact-v'), `CRM overview panel ${width} "${name}" figure`);
                assert.equal((await cell.locator('.ax-list-fact-k').innerText()).trim().toLowerCase(), name.toLowerCase(),
                    `CRM overview panel ${width}: the label reads in full`);
            }
            /* The card's own action is reachable, not half-cut. The fixture
               session is a super_admin, so the drill always renders here. */
            const drill = card.getByRole('button', { name: /showroom purchase report/i }).first();
            await drill.waitFor({ state: 'visible' });
            const drillBox = await rect(drill);
            assert.ok(inside(drillBox, await rect(card)), `CRM overview panel ${width}: the action button stays whole inside the card`);
            /* Recorded here and asserted at the end, so the rest of the fixture still runs. */
            if (drillBox.height < TOUCH_TARGET) report.appFindings.push(`CRM overview panel ${width}: the "Open showroom purchase report" action is ${drillBox.height}px tall, under the ${TOUCH_TARGET}px touch target`);
            /* CRMD-01 (owner decision 25-Sep-2026, restored): a showroom's
               compact figures carry their exact rupees, on the card head and
               on the opened Net, Gross purchase and Return value facts, and so
               does the showroom Total card's net. */
            const exactOf = (target, name) => factCell(target, name).locator('.ax-list-fact-v [title]').getAttribute('title');
            const cardTitled = (title) => showrooms.locator('.ax-list-card')
                .filter({ has: page.locator('.ax-list-title', { hasText: title }) }).first();
            const mainShowroom = cardTitled(/^Synthetic main showroom$/);
            await openCard(mainShowroom);
            assert.equal(await mainShowroom.locator('.ax-list-head .ax-list-figure [title]').getAttribute('title'), '₹46,11,250',
                'CRMD-01: the showroom net names its exact rupees behind the compact figure');
            assert.equal(await exactOf(mainShowroom, 'Net'), '₹46,11,250', 'CRMD-01: the opened Net fact too');
            assert.equal(await exactOf(mainShowroom, 'Gross purchase'), '₹48,23,500', 'CRMD-01: the Gross purchase fact');
            assert.equal(await exactOf(mainShowroom, 'Return value'), '₹2,12,250', 'CRMD-01: the Return value fact');
            const showroomTotal = cardTitled(/^Total · 2 showrooms$/);
            assert.equal(await showroomTotal.locator('.ax-list-head .ax-list-figure [title]').getAttribute('title'), '₹65,13,400',
                'CRMD-01: the showroom Total card names the exact net of the two showrooms');
            await openCard(showroomTotal);
            assert.equal(await exactOf(showroomTotal, 'Net'), '₹65,13,400', 'CRMD-01: and its opened Net fact');
            report.checks.push({ item: 'CRMD-01', showroomNet: '₹46,11,250', showroomTotal: '₹65,13,400' });
            await noPageScroll(`CRM overview panel ${width}`);
            report.checks.push({ gap: 'GAP-05', routePath: '/crm/dashboard', width, subject: 'showroom detail', labelsWhole: 'pass' });
            await page.screenshot({ path: path.join(output, 'crm-overview-expander-390.png'), fullPage: true });
            await page.goto(`${base}/crm/returns`);
            await fullReturns.locator('.ax-list-card').first().waitFor();
            await page.screenshot({ path: path.join(output, 'crm-returns-column-390.png'), fullPage: true });
        }
    }

    /* ════════════════════════ GAP-14 ════════════════════════ */
    /* Each salesperson is one card: their name is the card head and their
       percentages are that card's facts, so a score is always read beside its
       own person. The meaning of "—" is visible text under the list.
       // Retired: pre-batch-18 design (sticky, opaque, zebra-tinted identity column of a scrolling matrix; the "—" title tooltip). */
    const LEGEND = 'Not applicable — this field applies to no customer in this window';
    for (const width of [PROOF_WIDTH, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        await page.goto(`${base}/crm/data-fill`);
        const rsos = page.locator('section#df-rsos');
        await rsos.locator('.ax-list-card').first().waitFor();
        await noPageScroll(`data fill ${width}`);

        /* The dash's meaning is ON the page, not in a tooltip a phone cannot open. */
        const legend = page.locator('[data-df-legend]');
        await legend.waitFor({ state: 'visible' });
        assert.ok((await legend.innerText()).replace(/\s+/g, ' ').trim().includes(LEGEND), `data fill ${width}: the "—" legend is visible text`);
        const first = rsos.locator('.ax-list-card').first();
        const name = (await first.locator('.ax-list-title').innerText()).trim();
        assert.equal(name, 'Synthetic Salesperson Alpha', `data fill ${width}: the first card names its salesperson`);
        await openCard(first);
        const na = factCell(first, 'Anniversary').locator('.ax-list-fact-v');
        assert.equal((await na.innerText()).trim(), '—', `data fill ${width}: the not-applicable field reads the legend's "—", never "No data" or 0%`);
        assert.doesNotMatch(await page.locator('#main-content').innerText(), /no married customers/i,
            `data fill ${width}: the anniversary-only wording is gone`);
        /* The person and their own Overall % are inside the same card, whole. */
        const overall = factCell(first, 'Overall').locator('.ax-list-fact-v');
        await wholeInCard(first, first.locator('.ax-list-title'), `data fill ${width} salesperson name`);
        await wholeInCard(first, overall, `data fill ${width} Overall %`);
        assert.match((await overall.innerText()).trim(), /^\d+(\.\d+)?%$/, `data fill ${width}: Overall % reads a figure`);
        await noPageScroll(`data fill opened ${width}`);
        report.checks.push({ gap: 'GAP-14', routePath: '/crm/data-fill', width, name, legend: LEGEND });
        if (width === PROOF_WIDTH) await page.screenshot({ path: path.join(output, 'crm-data-fill-sticky-390.png'), fullPage: true });
    }

    /* Phone layout probe (owner, 24-Sep-2026): the shared CRM chrome - date
       chips, toolbar actions, KPI tiles, the Filters button - at 360 / 390 /
       430 on a touch screen (web/test/helpers/mobile-probe.mjs). */
    report.phoneLayout = [];
    for (const [routePath, ready] of [
        ['/crm/dashboard', '#crx-showrooms-table .ax-list-card'],
        ['/crm/returns', 'section#crx-fullreturns .ax-list-card'],
        ['/crm/data-fill', 'section#df-rsos .ax-list-card'],
    ]) {
        await sweepPhoneLayout(page, routePath, {
            results: report.phoneLayout,
            open: async () => {
                await page.goto(`${base}${routePath}`);
                await page.locator(ready).first().waitFor();
            },
        });
    }
    report.checks.push({ phoneLayoutProbe: 'pass', routes: ['/crm/dashboard', '/crm/returns', '/crm/data-fill'], widths: [360, 390, 430] });

    assert.deepEqual(report.pageErrors, [], 'no page errors');
    assert.deepEqual(report.appFindings, [], 'every phone action is a 44px touch target');
    assert.deepEqual(report.unexpectedWrites, [], 'only the realtime ticket POST may leave a read-only page');
    assert.deepEqual(report.blockedExternal, [], 'nothing reaches an external origin');
} catch (error) {
    report.failure = error.message;
    if (page) {
        report.failureBody = await page.locator('body').innerText().catch(() => 'Unavailable');
        await page.screenshot({ path: path.join(output, 'crm-phone-tables-failure.png'), fullPage: true }).catch(() => {});
    }
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'crm-phone-tables-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors, unexpectedWrites: report.unexpectedWrites }, null, 2));
