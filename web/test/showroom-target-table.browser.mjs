/* ShowroomTargetTable browser fixture (W3-07). Synthetic data, every /api and
 * off-origin request aborted. Run from the repo root with SUNAAR_QA_NODE_MODULES
 * (a node_modules holding playwright) and SUNAAR_QA_BASE (a local Vite server
 * started from web/). SUNAAR_QA_EVIDENCE_DIR (legacy SUNAAR_QA_EVIDENCE) overrides
 * the evidence directory through helpers/evidenceDir.mjs. */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { sweepPhoneLayout } from './helpers/mobile-probe.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const out = evidenceDir();
clearStaleFailure(out, 'showroom-target-table-failure.png');
const fixture = `${base}/test/fixtures/showroom-target-table.html`;
const WIDTHS = [360, 390, 430, 768, 1024, 1280, 1440, 1920];
const report = { fixtureOnly: true, viewports: [], checks: [], errors: [], blockedRequests: [] };

await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
let page;
const text = async (locator) => (await locator.innerText()).replace(/\s+/g, ' ');
/* Anvatrix layout (batch 18): one RecordList of cards at every width. Each
   card head is a disclosure button (title 'CODE · Name', coverage meta, sale
   figure); its body holds the column facts and, for a trading showroom, the
   expanded breakdown. The 'Observed total' row is its own one-card list in
   the summary status, outside the records and the Pager. */
const recordList = () => page.locator('.showroom-target-table > .ax-list');
const records = () => recordList().locator(':scope > .ax-list-card');
const card = (name) => records().filter({ hasText: name });
const head = (name) => card(name).locator(':scope > .ax-list-head');
const totalCard = () => page.locator('.showroom-target-table__summary[role="status"] .ax-list-card');
const pager = () => page.locator('.showroom-target-table > nav.ax-pager');
const openCard = async (locator) => {
    const toggle = locator.locator(':scope > .ax-list-head');
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
    await locator.locator(':scope > .ax-list-body').waitFor({ state: 'visible' });
};
const facts = (locator) => locator.locator(':scope > .ax-list-body .ax-list-facts').first();
const factKeys = async (locator) => (await facts(locator).locator('.ax-list-fact-k').allTextContents()).map((label) => label.trim());
const rupees = (value) => Number(String(value).replace(/[^\d.-]/g, ''));
/* U157: the 'Observed total' card over the whole selection. */
const TOTAL = /Observed total · 4 showrooms.*Total sales ?₹500.*Sale target · base tier ?₹400.*Sale achievement ?87\.5%.*Diamond ?₹98.*Antique \/ PJWS ?₹25.*Kitty gross new ?₹40 · not in total · 3 of 5 open with Kitty records.*Coverage ?4 of 5 open/;
const FACT_KEYS = ['Total Sales', 'Diamond', 'Antique / PJWS', 'Kitty · gross new (month)', 'Sale target', 'Sale achievement %', 'Share of selection %', 'Coverage'];
const noPageOverflow = async (label) => assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    `${label}: the page must not scroll horizontally`,
);

try {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const handleRoute = (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(base).origin || url.pathname.startsWith('/api/')) {
            report.blockedRequests.push(`${route.request().method()} ${url.pathname}`);
            return route.abort();
        }
        return route.continue();
    };
    await context.route('**/*', handleRoute);
    page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.errors.push(error.message));
    page.on('dialog', (dialog) => { report.errors.push(`native ${dialog.type()} dialog`); dialog.dismiss(); });

    for (const width of WIDTHS) {
        const compact = width < 768;
        await page.setViewportSize({ width, height: 1000 });
        await page.goto(fixture);
        await pager().waitFor();
        await page.evaluate(() => document.fonts.ready);

        const context = await text(page.locator('.showroom-target-table__context'));
        assert.match(context, /Targets · September 2026 \(whole month\) · actuals 01-Sep-2026 – 14-Sep-2026 · IST/);
        assert.match(context, /Showroom total \(all RSOs\)/);
        const summary = await text(page.getByRole('group', { name: 'Selection total' }));
        assert.match(summary, /Sale achievement ?87\.5%/, `${width}: Σ actual ÷ Σ base target`);
        assert.doesNotMatch(summary, /75\.0%|63\.6%/, `${width}: never the average or the active tier`);
        assert.match(summary, /Total sales ?₹500/);
        assert.match(summary, /Sale target · base tier ?₹400/);
        assert.match(summary, /Kitty gross new · not in Total Sales ?₹40/);
        assert.match(summary, /2 of 3 targeted showrooms · 1 without actual records · 4 of 18 showrooms with sale records · 3 of 18 showrooms with Kitty records/,
            `${width}: the partial Kitty sum says how many showrooms it covers`);
        /* The target window, the achievement rule and the coverage line wrap; none ends in an ellipsis. */
        const cut = await page.locator('.showroom-target-table__context .ax-list-meta, .showroom-target-table__summary[role="group"] .ax-list-meta')
            .evaluateAll((nodes) => nodes.filter((node) => node.scrollWidth > node.clientWidth + 1).map((node) => node.textContent.slice(0, 60)));
        assert.deepEqual(cut, [], `${width}: no honesty line is cut off`);
        /* A phone cannot hover: the achievement's own basis is written out there, and only there. */
        if (compact) assert.match(summary, /Exact · Achievement ₹350 ÷ ₹400/, `${width}: the achievement basis on a phone`);
        else assert.equal(await page.locator('.showroom-target-table [data-exact-line]').count(), 0, `${width}: exact lines are phone-only`);

        assert.equal(await records().count(), 18, `${width}: all 18 showrooms fit on the fixed 50-row page`);
        /* U157: one total card, outside the records, the pagination and selection. */
        assert.equal(await totalCard().count(), 1, `${width}: one Observed total`);
        assert.equal(await recordList().getByText('Observed total', { exact: false }).count(), 0, `${width}: the total is not a record`);
        await openCard(totalCard());
        assert.match(await text(totalCard()), TOTAL, `${width}: observed totals`);
        assert.equal(await totalCard().locator('[title="₹350 ÷ ₹400 base-tier target"]').count(), 1, `${width}: Σ actual ÷ Σ base target`);
        if (compact) assert.match(await text(totalCard()), /Sale achievement ?87\.5% ?₹350 ÷ ₹400 base-tier target/, `${width}: and on a phone in words`);
        assert.equal(await totalCard().locator('input, .ax-list-detail').count(), 0, `${width}: no selection or breakdown on the total`);
        assert.match(await text(pager()), /Total pages: ?1 ?\|? ?Records: ?18/);
        assert.match(await text(records().first().locator(':scope > .ax-list-head')), /QA2 · Synthetic Tiered Two/, 'highest achievement first');

        const qa1 = card('Synthetic Targeted One');
        await openCard(qa1);
        /* The exact total sales behind the compact figure: the figure's title
           and, since a phone has no hover, the opened card's first fact. */
        assert.deepEqual(await factKeys(qa1), ['Exact total sales', ...FACT_KEYS], `${width}: the exact sales, then every column as a card fact`);
        assert.equal(await qa1.locator(':scope > .ax-list-head .ax-list-figure').getAttribute('title'), '₹50');
        assert.match(await text(facts(qa1)), /^Exact total sales ?₹50 /);
        const qa1Facts = await text(facts(qa1));
        for (const expected of [/Total Sales ?₹50/, /Sale target ?₹100/, /Sale achievement % ?50\.0%/, /Share of selection % ?10\.0%/,
            /Kitty · gross new \(month\) ?₹30/, /Diamond ?₹8/, /Antique \/ PJWS ?₹5/, /Coverage ?Observed/]) {
            assert.match(qa1Facts, expected, `${width}: QA1 ${expected}`);
        }
        const tiered = card('Synthetic Tiered Two');
        await openCard(tiered);
        assert.match(await text(facts(tiered)), /Total Sales ?₹300.*Sale target ?₹300 ?Base tier of 2.*Sale achievement % ?100\.0%.*Share of selection % ?60\.0%/);
        /* A showroom without records never reads Rs 0: its head says so in
           visible text (not only a tooltip) and its achievement is not available. */
        const missingCard = card('Synthetic Missing Records');
        assert.match(await text(head('Synthetic Missing Records')), /QA3 · Synthetic Missing Records ?No actual records available · Trading since 01-Apr-2024 ?No data/);
        assert.match(await text(head('Synthetic Targeted One')), /Observed records · Trading since 01-Apr-2024/, `${width}: the trading start date under the name`);
        assert.doesNotMatch(await text(head('F01')), /Trading since/, `${width}: a showroom not open yet says Opens, never Trading since`);
        await openCard(missingCard);
        assert.match(await text(facts(missingCard)), /Total Sales ?No data.*Sale target ?₹1k.*Sale achievement % ?Not available.*Coverage ?Missing records/);
        assert.equal(await facts(missingCard).locator('[data-exact]').count(), 0, `${width}: no exact figure for a missing total`);
        assert.doesNotMatch(await text(facts(missingCard)), /Total Sales ?₹0/, `${width}: missing is never zero`);
        assert.match(await missingCard.locator('[title^="Not available: no actual records"]').first().getAttribute('title'), /left out of the overall/);
        const untargeted = card('Synthetic Untargeted Sales');
        await openCard(untargeted);
        assert.match(await text(facts(untargeted)), /Total Sales ?₹150.*Sale target ?Target not set.*Sale achievement % ?Target not set.*Share of selection % ?30\.0%/);
        /* A real zero stays ₹0 and is never 'No data'. */
        assert.match(await text(head('QA6')), /₹0/, 'real zero stays zero');
        const qa6 = card('QA6');
        await openCard(qa6);
        assert.match(await text(facts(qa6)), /Total Sales ?₹0.*Share of selection % ?0\.0%/, 'real zero stays zero');

        /* Keyboard expansion. Under 768px the expanded showroom is ONE compact
           card (CompactDetail) with the buckets, Kitty gross new and share of
           selection, then the drill buttons; at 768px and up it is the category
           grid, the four head blocks and the Kitty detail. */
        await page.goto(fixture);
        await pager().waitFor();
        const qa1Head = head('Synthetic Targeted One');
        await qa1Head.focus();
        await page.keyboard.press('Enter');
        assert.equal(await qa1Head.getAttribute('aria-expanded'), 'true');
        const region = page.locator(`[id="${await qa1Head.getAttribute('aria-controls')}"]`);
        await region.waitFor({ state: 'visible' });
        if (compact) {
            const detailCard = region.locator('.showroom-target-detail__card');
            assert.equal(await detailCard.count(), 1, `${width}: one compact detail card`);
            const cardText = await text(detailCard);
            /* U154: Unclassified keeps its own row, never folded into Others. */
            assert.match(cardText, /Gold Plain ?₹30.*Diamond ?₹8.*Antique \/ PJWS ?₹5.*Others ?₹4.*Unclassified ?₹3/i, `${width}: five buckets on the card`);
            assert.match(cardText, /Kitty gross new ?₹30/i, `${width}: Kitty gross new on the card`);
            assert.match(cardText, /Share of selection ?10\.0%/i, `${width}: share of selection on the card`);
            assert.equal(await region.locator('.sales-cat-grid__cell, .showroom-target-table__head, .showroom-target-table__kitty').count(), 0,
                `${width}: the phone panel is one card, not the desktop blocks`);
        } else {
        /* U154: five buckets from category_buckets, Unclassified its own cell. */
        const bucketCells = region.locator('.sales-cat-grid__cell');
        assert.equal(await bucketCells.count(), 5, `${width}: five-bucket category grid`);
        assert.deepEqual(await bucketCells.evaluateAll((nodes) => nodes.map((node) => node.dataset.bucket)),
            ['gold-plain', 'diamond-jewellery', 'pjws', 'others', 'unclassified']);
        assert.match(await text(bucketCells.nth(4)), /Unclassified.*₹3.*No main category mapped/);
        assert.match(await text(bucketCells.nth(3)), /Others.*₹4/);
        assert.match(await text(region.locator('.sales-cat-grid__total')), /₹50/);
        const cellTitles = await region.locator('.sales-cat-grid__cell-value').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('title')));
        assert.equal(cellTitles.reduce((sum, value) => sum + rupees(value), 0),
            rupees(await region.locator('.sales-cat-grid__total-value').getAttribute('title')), `${width}: the five cells sum to the total`);
        const heads = region.locator('.showroom-target-table__head');
        assert.equal(await heads.count(), 4, `${width}: four head blocks`);
        assert.match(await text(heads.nth(0)), /Sale.*Actual ?₹50.*Target · base tier ?₹100.*Achievement ?50\.0%/);
        assert.match(await text(heads.nth(1)), /Diamond.*Actual ?₹8.*₹10 · 20% of sale.*Achievement ?80\.0%/);
        assert.match(await text(heads.nth(2)), /Antique \/ PJWS.*Actual ?₹5.*₹20.*Achievement ?25\.0%/);
        assert.match(await text(heads.nth(3)), /Kitty · gross new value.*not in Total Sales.*Gross new value ?₹30.*₹40.*Achievement ?75\.0%/);
        const kitty = await text(region.locator('.showroom-target-table__kitty'));
        assert.match(kitty, /Kitty detail · September 2026/);
        assert.match(kitty, /Monthly source — not included in Total Sales · amounts as recorded in JewelDB, meaning not yet confirmed/);
        assert.match(await region.locator('.showroom-target-table__kitty [title*="collection_value"]').first().getAttribute('title'),
            /collection_value as recorded in JewelDB/, 'U216: the value title names the JewelDB source');
        assert.match(kitty, /Gross new value ?₹30.*New accounts ?3.*Pre-matured · pre_value_total ?₹12 · 1 account.*Net · net_value_total ?₹18.*Collection · collection_value ?₹55.*Linked invoice sales ?Source not configured/);
        }
        assert.equal(await region.getByRole('button', { name: 'Open showroom QA1' }).count(), 1);
        assert.equal(await region.getByRole('button', { name: 'Open achievement for September 2026' }).count(), 1);
        const clipped = await region.evaluate((node) => {
            const box = node.getBoundingClientRect();
            return [...node.querySelectorAll('.ax-list-facts, .sales-cat-grid, .ax-btn, .showroom-target-detail__card')]
                .filter((child) => { const b = child.getBoundingClientRect(); return b.left < box.left - 1 || b.right > box.right + 1; })
                .map((child) => child.className);
        });
        assert.deepEqual(clipped, [], `${width}: expanded content stays inside its card`);
        if (compact) {
            const tap = await qa1Head.boundingBox();
            assert.ok(tap.height >= 44, `${width}: 44px expand target`);
        }
        await noPageOverflow(`${width} expanded`);
        if ([360, 1440].includes(width)) await page.locator('.showroom-target-table').screenshot({ path: path.join(out, `showroom-target-table-${width}.png`) });

        /* Registered showroom stays listed and has no breakdown to open. */
        await page.getByRole('searchbox', { name: 'Search showroom targets' }).fill('qa4');
        await page.waitForFunction(() => document.querySelectorAll('.showroom-target-table > .ax-list > .ax-list-card').length === 1);
        assert.match(await text(records().first().locator(':scope > .ax-list-head')), /QA4 · Synthetic Registered.*Registered · not yet trading/);
        await openCard(records().first());
        assert.equal(await records().first().locator('.ax-list-detail').count(), 0, `${width}: a registered showroom has no breakdown`);
        assert.equal(await page.getByRole('button', { name: 'Open showroom QA4' }).count(), 0, `${width}: and no drill`);
        await noPageOverflow(`${width} search`);
        report.viewports.push(width);
    }
    report.checks.push('Observed total card (outside the records list and pager): ₹500, ₹400 base target, 87.5%, Kitty ₹40 · not in total, 4 of 5 open',
        '87.5% overall from Σ actual ÷ Σ base-tier target at 8 widths', 'fixed 50-row pagination (18 rows fit on one page)',
        'keyboard Enter expansion: desktop category grid, 4 head blocks and Kitty detail; phones one compact card with the five buckets, Kitty gross new and share of selection',
        'registered showroom has no breakdown',
        'Target not set vs Not available vs real zero; missing records never ₹0', 'no horizontal page overflow 360-1920');

    /* Exact rupees (owner rule, 25-Sep-2026): a phone has no hover, so the
       full amount behind every compact figure is written in the opened card;
       a wide screen keeps it in the title. */
    for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 1000 });
        await page.goto(`${fixture}?large=1`);
        await pager().waitFor();
        const ql1 = card('Synthetic Lakh Scale');
        await openCard(ql1);
        const summary = await text(page.getByRole('group', { name: 'Selection total' }));
        const ql1Facts = await text(facts(ql1));
        if (width < 768) {
            assert.match(summary, /Exact · Total sales ₹6,12,845 · Sale target ₹7,00,400 · Achievement ₹6,12,695 ÷ ₹7,00,400 · Kitty gross new ₹33,373/);
            for (const expected of [/Diamond ?₹[\d.]+ ?L ?₹1,23,456/, /Antique \/ PJWS ?₹[\d.]+ ?k ?₹54,321/i, /Kitty · gross new \(month\) ?₹[\d.]+ ?k ?₹33,333/i,
                /Sale target ?₹7 ?L ?₹7,00,000/]) {
                assert.match(ql1Facts, expected, `${width}: QL1 ${expected}`);
            }
            assert.doesNotMatch(ql1Facts, /Total Sales ?₹[\d.]+ ?L ?₹6,12,345/, 'the first fact already carries the exact total sales');
            const detail = await text(ql1.locator('.showroom-target-detail__card'));
            assert.match(detail, /Gold Plain ?₹4 ?L ?₹4,00,000.*Diamond ?₹[\d.]+ ?L ?₹1,23,456.*Kitty gross new ?₹[\d.]+ ?k ?₹33,333/i, `${width}: the phone breakdown card`);
            await openCard(totalCard());
            assert.match(await text(totalCard()), /Kitty gross new ?₹[\d.]+ ?k · not in total · 4 of 6 open with Kitty records ?₹33,373/i);
        } else {
            assert.equal(await page.locator('.showroom-target-table [data-exact-line]').count(), 0, `${width}: no exact lines on a wide screen`);
            assert.equal(await facts(ql1).locator('[title="₹1,23,456"]').count(), 1, `${width}: Diamond's exact rupees are its title`);
        }
    }
    report.checks.push('exact rupees: written in the opened card and the Selection total on a phone, the title on a wide screen');

    /* Phone layout (owner, 24-Sep-2026: "Mobile me UI ache se align nahi
       hai"): the table at 360 / 390 / 430 on a touch screen, as opened and
       with a trading showroom's breakdown open (web/test/helpers/mobile-probe.mjs). */
    {
        const touch = await browser.newContext({ reducedMotion: 'reduce', hasTouch: true });
        await touch.route('**/*', handleRoute);
        const phone = await touch.newPage();
        phone.on('pageerror', (error) => report.errors.push(`phone: ${error.message}`));
        const openTable = async () => {
            await phone.goto(fixture);
            await phone.locator('.showroom-target-table > nav.ax-pager').waitFor();
        };
        /* The harness has no Shell, so its Filters button is not the Shell's
           pinned FAB: the floating check is left out, as for the Tools
           harness in filter-alignment.browser.mjs. */
        const checks = ['overflow', 'edges', 'rows', 'tiles', 'touch'];
        report.phoneLayout = [];
        await sweepPhoneLayout(phone, 'showroom target table', { checks, results: report.phoneLayout, open: openTable });
        await sweepPhoneLayout(phone, 'showroom target table QA1 open', {
            checks,
            results: report.phoneLayout,
            open: async () => {
                await openTable();
                const qa1 = phone.locator('.showroom-target-table > .ax-list > .ax-list-card').filter({ hasText: 'Synthetic Targeted One' });
                await qa1.locator(':scope > .ax-list-head').click();
                await qa1.locator(':scope > .ax-list-body').waitFor({ state: 'visible' });
            },
        });
        await touch.close();
        report.checks.push('phone layout probe: the table at 360 / 390 / 430 on a touch screen, closed and with a breakdown open');
    }

    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(fixture);
    await openCard(card('Synthetic Tiered Two'));
    const qa2 = card('Synthetic Tiered Two').locator('.ax-list-detail');
    const qa2Heads = qa2.locator('.showroom-target-table__head');
    assert.match(await text(qa2Heads.nth(0)), /Target · base tier ?₹300.*Achievement ?100\.0%.*Tier 1: ₹300 \(base, met\).*Tier 2: ₹450 \(current\).*Tier 2 achievement ?66\.7%/);
    assert.match(await text(qa2Heads.nth(1)), /Actual ?₹60.*Target · base tier ?₹0.*Achievement ?Not available/, 'zero target is Not available');
    assert.match(await text(qa2Heads.nth(2)), /Actual ?₹20.*Target not set.*Achievement ?Target not set/);
    assert.match(await text(qa2.locator('.showroom-target-table__kitty')), /New accounts ?No data.*Pre-matured · pre_value_total ?No data.*Linked invoice sales ?Source not configured/);
    assert.match(await text(qa2), /Category figures are not available for this showroom/);
    report.checks.push('base/current/met tier labels; zero target Not available; absent Kitty detail is No data');

    /* U154 fallback: an older payload (no category_buckets) keeps four cells and discloses Unclassified inside Others. */
    await openCard(card('Synthetic Untargeted Sales'));
    const qa5 = card('Synthetic Untargeted Sales').locator('.ax-list-detail');
    assert.equal(await qa5.locator('.sales-cat-grid__cell').count(), 4, 'older payload: four-bucket fallback');
    assert.match(await text(qa5.locator('.sales-cat-grid__cell').nth(3)), /Others.*₹20.*Includes ₹5 unclassified \(1 line\)/);
    report.checks.push('five-bucket grid from category_buckets (cells sum to the total); four-bucket fallback discloses Unclassified inside Others');

    await page.goto(fixture);
    await openCard(card('Synthetic Targeted One'));
    await card('Synthetic Targeted One').getByRole('button', { name: 'Open showroom QA1' }).click();
    const showroomUrl = new URL(await page.getByTestId('location').innerText(), base);
    assert.equal(showroomUrl.pathname, '/sales/branch/QA1');
    assert.equal(showroomUrl.searchParams.get('from'), '2026-09-01');
    assert.equal(showroomUrl.searchParams.get('to'), '2026-09-14');
    assert.equal(showroomUrl.searchParams.get('branches'), 'QA1');
    assert.equal(showroomUrl.searchParams.get('originBranches'), 'QA1,QA2,QA3');
    await page.goto(fixture);
    await openCard(card('Synthetic Targeted One'));
    await card('Synthetic Targeted One').getByRole('button', { name: 'Open achievement for September 2026' }).click();
    const achievementUrl = new URL(await page.getByTestId('location').innerText(), base);
    assert.equal(achievementUrl.pathname, '/sales/achievement');
    assert.equal(achievementUrl.searchParams.get('month'), '2026-09');
    report.checks.push('Open showroom keeps actual window and selection; Open achievement carries ?month');

    await page.goto(fixture);
    await page.getByRole('combobox', { name: 'Sort', exact: true }).click();
    await page.getByRole('option', { name: 'Total sales, high first' }).click();
    const heads = records().locator(':scope > .ax-list-head');
    assert.match(await text(heads.nth(0)), /QA2/);
    assert.match(await text(heads.nth(1)), /QA5/);
    assert.match(await text(heads.nth(2)), /QA1/);
    assert.match(await text(heads.last()), /QA4 · Synthetic Registered/, 'closed showrooms sort last');
    await openCard(totalCard());
    assert.match(await text(totalCard()), TOTAL, 'the whole-selection total stays with one page');
    assert.match(await text(pager()), /Total pages: ?1 ?\|? ?Records: ?18/, 'the total is not a record');
    report.checks.push('sort by total sales; all 18 records fit on one fixed-50 page');

    await page.goto(`${fixture}?state=loading`);
    await page.locator('.showroom-target-table .ax-skel-group').waitFor();
    assert.equal(await page.getByRole('group', { name: 'Selection total' }).count(), 0, 'no figures while loading');
    assert.equal(await totalCard().count(), 0, 'no total while loading');
    await page.goto(`${fixture}?state=error`);
    const alert = page.locator('.showroom-target-table [role="alert"]');
    await alert.waitFor();
    assert.match(await text(alert), /Showroom targets are temporarily unavailable/);
    assert.equal(await page.getByRole('group', { name: 'Selection total' }).count(), 0, 'no stale figures beside an error');
    assert.equal(await totalCard().count(), 0, 'no total beside an error');
    await page.getByRole('button', { name: 'Retry targets' }).click();
    assert.equal(await page.getByTestId('retries').innerText(), '1');
    await page.goto(`${fixture}?state=empty`);
    assert.match(await text(page.locator('.showroom-target-table')), /No authorized showrooms/);
    assert.equal(await totalCard().count(), 0, 'no total for an empty selection');
    await page.goto(`${fixture}?window=unstarted`);
    assert.match(await text(page.locator('.showroom-target-table__context')), /Targets · October 2026 \(whole month\) · actuals not available · the month has not started/);
    await openCard(card('Synthetic Targeted One'));
    assert.equal(await card('Synthetic Targeted One').getByRole('button', { name: 'Open showroom QA1' }).isDisabled(), true, 'no drill into a month that has not started');
    report.checks.push('loading, error with retry, empty and not-started month states');

    assert.deepEqual(report.errors, []);
    assert.deepEqual(report.blockedRequests, [], 'the table makes no requests of its own');
} catch (error) {
    report.failure = error.stack;
    if (page) await page.screenshot({ path: path.join(out, 'showroom-target-table-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(out, 'showroom-target-table-browser.json'), `${JSON.stringify(report, null, 2)}\n`);
    await browser.close();
}
console.log(JSON.stringify({ viewports: report.viewports, checks: report.checks, errors: report.errors }));
