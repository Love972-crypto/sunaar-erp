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
const report = { fixtureOnly: true, checks: [], pageErrors: [], unexpectedWrites: [], blockedExternal: [] };

const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let page;
try {
    const context = await browser.newContext();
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
    /* The card is the clipping box: `.sov-card.has-footer { overflow: hidden }`.
       A money cell is only "reachable" when it lands inside THAT box. */
    const moneyReachable = async ({ routePath, tableSelector, moneySelector, headerIndex, headerText, width, label }) => {
        const table = page.locator(tableSelector);
        const card = page.locator(`section.sov-card:has(${tableSelector})`);
        assert.ok((await card.getAttribute('class')).includes('has-footer'), `${label}: the card clips (has-footer)`);

        const money = table.locator(moneySelector).first();
        const before = await rect(money);
        const cardBox = await rect(card);
        const hiddenBefore = before.right > cardBox.right + 1;

        const scrolled = await scrollToEnd(table);
        assert.equal(scrolled.overflowX, 'auto', `${label}: the table must scroll inside its card, not overflow it`);
        assert.ok(scrolled.scrollWidth > scrolled.clientWidth + 1,
            `${label}: the row is wider than the card interior (${JSON.stringify(scrolled)})`);
        assert.ok(scrolled.scrollLeft > 0,
            `${label}: the table did not move — the money column cannot be reached (${JSON.stringify(scrolled)})`);

        const after = await rect(money);
        assert.ok(after.left >= cardBox.left - 1 && after.right <= cardBox.right + 1,
            `${label}: the money cell must sit INSIDE the card after scrolling to the end `
            + `(cell ${JSON.stringify(after)}, card ${JSON.stringify(cardBox)})`);
        /* Reachable is not enough: the figure must also be readable in full. */
        const clipped = await money.evaluate((element) => element.scrollWidth > element.clientWidth + 1);
        assert.equal(clipped, false, `${label}: the money figure is truncated inside its own cell`);
        const text = (await money.innerText()).trim();
        assert.match(text, /\d/, `${label}: the money cell shows a figure (saw "${text}")`);

        /* Columns stay aligned: the header sits over its own data cell. */
        const header = table.locator('.sov-tr--head [role="columnheader"]').nth(headerIndex);
        /* The header is uppercased by CSS, so compare the words, not the case. */
        assert.equal((await header.innerText()).trim().toLowerCase(), headerText.toLowerCase(), `${label}: header index ${headerIndex}`);
        const headerBox = await rect(header);
        assert.ok(Math.abs(headerBox.right - after.right) <= 1,
            `${label}: "${headerText}" must stay over its own column (header ${headerBox.right}, cell ${after.right})`);

        report.checks.push({ gap: 'GAP-05', routePath, width, hiddenBefore, ...scrolled, money: text });
        return { hiddenBefore, scrolled, text };
    };

    for (const width of PHONE_WIDTHS) {
        await page.setViewportSize({ width, height: 844 });

        await page.goto(`${base}/crm/dashboard`);
        await page.locator('#crx-showrooms-table button.sov-tr').first().waitFor();
        await noPageScroll(`CRM overview ${width}`);
        const overview = await moneyReachable({
            routePath: '/crm/dashboard', tableSelector: '#crx-showrooms-table',
            /* HEADER INDEX UPDATED 21-Sep-2026, owner-approved (OB-20): the
               CRM Overview showroom table gained a Walk-ins column at index 2,
               so Net moved 7 -> 8. The column it names is unchanged. */
            moneySelector: 'button.sov-tr [role="cell"].num.strong', headerIndex: 8, headerText: 'Net',
            width, label: `CRM overview Net ${width}`,
        });
        /* Net is the second-to-last column (the chevron follows it), so it is
           the Net figure itself that falls off the card on the narrower
           phones. Above 393 the chevron takes the clipping and Net just fits —
           the row is still wider than the card at every one of these widths,
           which is what the scroll assertion above proves. */
        if (width <= 393) {
            assert.equal(overview.hiddenBefore, true,
                `CRM overview ${width}: the Net figure starts outside the card — that is the gap this scroll fixes`);
        }
        /* The rows are buttons that open a showroom's detail: a finger target. */
        const rowHeights = await page.locator('#crx-showrooms-table button.sov-tr')
            .evaluateAll((rows) => rows.map((element) => Math.round(element.getBoundingClientRect().height)));
        assert.ok(rowHeights.length >= 2 && rowHeights.every((height) => height >= TOUCH_TARGET),
            `CRM overview ${width}: every showroom row is a ${TOUCH_TARGET}px touch target (saw ${JSON.stringify(rowHeights)})`);
        await noPageScroll(`CRM overview scrolled ${width}`);

        await page.goto(`${base}/crm/returns`);
        await page.locator('#crx-fullreturns-list .sov-tr:not(.sov-tr--head)').first().waitFor();
        await noPageScroll(`CRM returns ${width}`);
        const returns = await moneyReachable({
            routePath: '/crm/returns', tableSelector: '#crx-fullreturns-list',
            moneySelector: '.sov-tr:not(.sov-tr--head) [role="cell"].num.strong.crx-neg',
            headerIndex: 6, headerText: 'Return',
            width, label: `CRM returns Return ${width}`,
        });
        assert.equal(returns.hiddenBefore, true,
            `CRM returns ${width}: the Return column starts outside the card — that is the gap this scroll fixes`);
        /* The cell shows the compact figure (−₹2.85 L) and carries the exact
           amount in its title, as every money cell in this app does. Both are
           worthless when the column is off the screen, which is the gap. */
        assert.match(returns.text, /^−?₹[\d.,]+( [A-Za-z]+)?$/,
            `CRM returns ${width}: the return amount reads as money (saw "${returns.text}")`);
        const returnTitle = await page.locator('#crx-fullreturns-list .sov-tr:not(.sov-tr--head) [role="cell"].num.strong.crx-neg')
            .first().getAttribute('title');
        assert.match(returnTitle, /2,84,500/,
            `CRM returns ${width}: the exact return amount is on the reachable cell (saw "${returnTitle}")`);
        await noPageScroll(`CRM returns scrolled ${width}`);
        /* Every cell in these rows is a plain <span>, so the scroll container has no
           focusable descendant: without its own tabindex a keyboard user cannot scroll
           it and cannot reach the Return column at all (axe scrollable-region-focusable,
           WCAG 2.1.1). The Showroom Pulse table needs none - its rows are buttons. */
        const reachedByKeyboard = await page.locator('#crx-fullreturns-list').evaluate((element) => {
            element.scrollLeft = 0;
            element.focus();
            const focused = document.activeElement === element;
            element.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
            return { tabIndex: element.tabIndex, focused, scrollable: element.scrollWidth > element.clientWidth + 1 };
        });
        assert.equal(reachedByKeyboard.scrollable, true, `CRM returns ${width}: the container really does scroll here`);
        assert.equal(reachedByKeyboard.tabIndex, 0, `CRM returns ${width}: the scroll container is in the tab order`);
        assert.equal(reachedByKeyboard.focused, true, `CRM returns ${width}: a keyboard user can focus it and scroll to the Return column`);

        if (width === PROOF_WIDTH) {
            await page.goto(`${base}/crm/dashboard`);
            await page.locator('#crx-showrooms-table button.sov-tr').first().waitFor();

            /* The expanded showroom detail panel is a plain sibling of the rows
               inside that SAME scroll container, so it takes the container's
               332px content width, not the 400px row width. Unpinned it slides
               left with the rows, and the part that leaves the card is its
               LABEL column — "Gross purchase", "Return value", "Return rate" —
               exactly when the reader scrolls right to reach Net. A figure
               whose label is chopped can be read as the wrong figure, which is
               the harm GAP-14 was raised for. */
            const showroomsTable = page.locator('#crx-showrooms-table');
            const showroomsCard = page.locator('section.sov-card:has(#crx-showrooms-table)');
            await page.locator('#crx-showrooms-table button.sov-tr').first().click();
            const panel = page.locator('#crx-showrooms-table .crx-exp').first();
            await panel.waitFor({ state: 'visible' });
            const grossLabel = panel.locator('.crx-metrics > div > span').filter({ hasText: /^Gross purchase$/ }).first();
            await grossLabel.waitFor({ state: 'visible' });

            const tableBox = await rect(showroomsTable);
            const panelBefore = await rect(panel);
            const panelScroll = await scrollToEnd(showroomsTable);
            assert.ok(panelScroll.scrollLeft > 0,
                `CRM overview panel ${width}: the table must still scroll with a row open, or this check proves `
                + `nothing (${JSON.stringify(panelScroll)})`);

            /* Pinned means the panel HOLDS the scroll container's left edge
               while the rows travel. It carries a 2px margin of its own, so
               allow the margin but nothing like the scroll distance: unpinned,
               the panel is dragged the full scrollLeft (measured: left −39 at
               scrollLeft 68) and its label column leaves the card. */
            const panelAfter = await rect(panel);
            const travelled = panelBefore.left - panelAfter.left;
            assert.ok(panelAfter.left >= tableBox.left - 1 && panelAfter.left - tableBox.left <= 4,
                `CRM overview panel ${width}: the detail panel must stay pinned to the table's left edge while the `
                + `rows scroll — it is narrower than a row, so an unpinned panel is dragged left by the whole `
                + `scroll distance and its label column is chopped `
                + `(before ${JSON.stringify(panelBefore)}, after ${JSON.stringify(panelAfter)}, `
                + `table left ${tableBox.left}, scrollLeft ${panelScroll.scrollLeft})`);
            assert.ok(travelled <= 4,
                `CRM overview panel ${width}: the panel travelled ${travelled}px while the rows travelled `
                + `${panelScroll.scrollLeft}px — it must not travel with them`);

            const cardBox = await rect(showroomsCard);
            const labelBox = await rect(grossLabel);
            assert.ok(labelBox.left >= cardBox.left - 1 && labelBox.right <= cardBox.right + 1,
                `CRM overview panel ${width}: "Gross purchase" must stay whole inside the card after the scroll `
                + `(label ${JSON.stringify(labelBox)}, card ${JSON.stringify(cardBox)})`);
            /* The label is uppercased by CSS, so compare the words, not the case. */
            assert.equal((await grossLabel.innerText()).trim().toLowerCase(), 'gross purchase',
                `CRM overview panel ${width}: the label still reads in full, not "CHASE"`);
            assert.ok(panelAfter.left >= cardBox.left - 1 && panelAfter.right <= cardBox.right + 1,
                `CRM overview panel ${width}: the whole panel stays inside the card (panel ${JSON.stringify(panelAfter)}, `
                + `card ${JSON.stringify(cardBox)})`);

            /* The panel's own action is its far end: reachable, not half-cut.
               The fixture session is a super_admin, so the drill always renders
               here — an absent button is a failure worth hearing about. */
            const drill = panel.getByRole('button', { name: /showroom purchase report/i }).first();
            await drill.waitFor({ state: 'visible' });
            const drillBox = await rect(drill);
            assert.ok(drillBox.left >= cardBox.left - 1 && drillBox.right <= cardBox.right + 1,
                `CRM overview panel ${width}: the panel's action button stays whole inside the card `
                + `(button ${JSON.stringify(drillBox)}, card ${JSON.stringify(cardBox)})`);
            await noPageScroll(`CRM overview panel ${width}`);
            report.checks.push({ gap: 'GAP-05', routePath: '/crm/dashboard', width, subject: 'showroom detail panel',
                tableLeft: Math.round(tableBox.left), panelLeft: Math.round(panelAfter.left),
                panelWidth: Math.round(panelAfter.width), ...panelScroll });
            await page.screenshot({ path: path.join(output, 'crm-overview-expander-390.png'), fullPage: true });

            /* Close it again so the Net screenshot below shows the plain table. */
            await page.locator('#crx-showrooms-table button.sov-tr').first().click();
            await panel.waitFor({ state: 'detached' });

            await page.locator('#crx-showrooms-table').evaluate((element) => { element.scrollLeft = element.scrollWidth; });
            await page.screenshot({ path: path.join(output, 'crm-overview-net-390.png'), fullPage: true });
            await page.goto(`${base}/crm/returns`);
            await page.locator('#crx-fullreturns-list .sov-tr:not(.sov-tr--head)').first().waitFor();
            await page.locator('#crx-fullreturns-list').evaluate((element) => { element.scrollLeft = element.scrollWidth; });
            await page.screenshot({ path: path.join(output, 'crm-returns-column-390.png'), fullPage: true });
        }
    }

    /* ════════════════════════ GAP-14 ════════════════════════ */
    const LEGEND = 'Not applicable — this field applies to no customer in this window';
    for (const width of [PROOF_WIDTH, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        await page.goto(`${base}/crm/data-fill`);
        /* The RSO Leaderboard ships collapsed; open it the way staff do. */
        const toggle = page.locator('.sov-card__toggle').filter({ hasText: 'RSO Leaderboard' });
        await toggle.waitFor();
        if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
        const wrap = page.locator('.df-tablewrap');
        await wrap.locator('.df-table tbody tr').first().waitFor();
        await noPageScroll(`data fill ${width}`);

        /* The dash's meaning is ON the page, not in a tooltip a phone cannot open. */
        const legend = page.locator('[data-df-legend]');
        await legend.waitFor({ state: 'visible' });
        assert.match((await legend.innerText()).replace(/\s+/g, ' ').trim(), new RegExp(LEGEND.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
            `data fill ${width}: the "—" legend is visible text`);
        const naCell = wrap.locator('.df-table tbody tr').first().locator('td.df-pct--none').first();
        assert.equal((await naCell.innerText()).trim(), '—', `data fill ${width}: the not-applicable cell`);
        assert.equal(await naCell.getAttribute('title'), LEGEND,
            `data fill ${width}: the title says the same thing as the legend, for every field — not "no married customers"`);
        assert.doesNotMatch(await page.locator('#main-content').innerText(), /no married customers/i,
            `data fill ${width}: the anniversary-only wording is gone`);

        const firstIdentity = wrap.locator('.df-table tbody tr').first().locator('td').first();
        const identityBefore = (await firstIdentity.innerText()).replace(/\s+/g, ' ').trim();
        const sticky = await firstIdentity.evaluate((element) => {
            const style = getComputedStyle(element);
            return { position: style.position, left: style.left, background: style.backgroundColor, zIndex: style.zIndex };
        });
        assert.equal(sticky.position, 'sticky', `data fill ${width}: the identity column is pinned`);
        assert.equal(sticky.left, '0px', `data fill ${width}: pinned to the left edge`);
        assert.doesNotMatch(sticky.background, /rgba\([^)]*,\s*0(\.0+)?\)|transparent/,
            `data fill ${width}: the pinned cell must be OPAQUE or the scrolled cells bleed through (saw ${sticky.background})`);

        const scrolled = await scrollToEnd(wrap);
        if (width === PROOF_WIDTH) {
            assert.ok(scrolled.scrollLeft > 0,
                `data fill ${width}: the matrix scrolls sideways (${JSON.stringify(scrolled)})`);
            const wrapBox = await rect(wrap);
            const identityAfter = await rect(firstIdentity);
            assert.ok(identityAfter.left >= wrapBox.left - 1 && identityAfter.left <= wrapBox.left + 1,
                `data fill ${width}: the salesperson's name must still sit at the wrap's left edge after scrolling `
                + `(cell ${JSON.stringify(identityAfter)}, wrap ${JSON.stringify(wrapBox)})`);
            assert.ok(identityAfter.right <= wrapBox.right + 1, `data fill ${width}: the pinned name stays inside the wrap`);
            assert.equal((await firstIdentity.innerText()).replace(/\s+/g, ' ').trim(), identityBefore,
                `data fill ${width}: the same salesperson is still named beside their own percentages`);
            /* Their own Overall % is on screen at the same time as their name. */
            const overall = wrap.locator('.df-table tbody tr').first().locator('td').last();
            const overallBox = await rect(overall);
            assert.ok(overallBox.right <= wrapBox.right + 1 && overallBox.left >= identityAfter.right - 1,
                `data fill ${width}: the Overall % is readable beside the pinned name `
                + `(overall ${JSON.stringify(overallBox)}, name ${JSON.stringify(identityAfter)})`);
            assert.match((await overall.innerText()).trim(), /^\d+(\.\d+)?%$/, `data fill ${width}: Overall % reads a figure`);
        }

        /* Zebra survives the opaque background: row 1 and row 2 still differ. */
        const stripes = await wrap.locator('.df-table tbody tr td:first-child')
            .evaluateAll((cells) => cells.slice(0, 2).map((element) => getComputedStyle(element).backgroundColor));
        assert.equal(stripes.length, 2, `data fill ${width}: two rows to compare`);
        assert.notEqual(stripes[0], stripes[1],
            `data fill ${width}: the alternate-row tint must survive on the pinned cell (both ${stripes[0]})`);
        const rowTints = await wrap.locator('.df-table tbody tr')
            .evaluateAll((rows) => rows.slice(0, 2).map((element) => getComputedStyle(element).backgroundColor));
        assert.equal(stripes[1], rowTints[1],
            `data fill ${width}: the pinned cell wears its own row's tint (cell ${stripes[1]}, row ${rowTints[1]})`);

        await noPageScroll(`data fill scrolled ${width}`);
        report.checks.push({ gap: 'GAP-14', routePath: '/crm/data-fill', width, ...scrolled, stripes, legend: LEGEND });
        if (width === PROOF_WIDTH) await page.screenshot({ path: path.join(output, 'crm-data-fill-sticky-390.png'), fullPage: true });
    }

    assert.deepEqual(report.pageErrors, [], 'no page errors');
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
