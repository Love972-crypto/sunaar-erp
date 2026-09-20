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
const records = (compact) => page.locator(compact
    ? '.app-data-table__mobile-record'
    : '.app-data-table__table > tbody > tr:not(.app-data-table__expanded-row)');
const rupees = (value) => Number(String(value).replace(/[^\d.-]/g, ''));
/* U157: the 'Observed total' footer row over the whole selection. */
const FOOTER_DESKTOP = /Observed total · 4 showrooms ?₹500 ?₹98 ?₹25 ?₹40 · not in total ?₹400 ?87\.5% ?100\.0% ?4 of 5 open/;
const FOOTER_MOBILE = /Observed total · 4 showrooms.*Total sales ?₹500.*Sale target · base tier ?₹400.*Sale achievement ?87\.5%.*Diamond ?₹98.*Antique \/ PJWS ?₹25.*Kitty gross new ?₹40 · not in total.*Coverage ?4 of 5 open/;
const footer = (compact) => page.locator(compact ? '.app-data-table__mobile-summary' : '.app-data-table__table > tfoot > tr.app-data-table__summary-row');
const noPageOverflow = async (label) => assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    `${label}: the page must not scroll horizontally`,
);

try {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    await context.route('**/*', (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(base).origin || url.pathname.startsWith('/api/')) {
            report.blockedRequests.push(`${route.request().method()} ${url.pathname}`);
            return route.abort();
        }
        return route.continue();
    });
    page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.errors.push(error.message));
    page.on('dialog', (dialog) => { report.errors.push(`native ${dialog.type()} dialog`); dialog.dismiss(); });

    for (const width of WIDTHS) {
        const compact = width < 768;
        await page.setViewportSize({ width, height: 1000 });
        await page.goto(fixture);
        await page.locator('.showroom-target-table .app-pagination').waitFor();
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
        assert.match(summary, /2 of 3 targeted showrooms · 1 without actual records · 4 of 18 showrooms with sale records/);

        assert.equal(await records(compact).count(), 15, `${width}: fixed 15-row page`);
        /* U157: one footer row, outside the 15 records, pagination and selection. */
        assert.equal(await footer(compact).count(), 1, `${width}: one Observed total row`);
        assert.match(await text(footer(compact)), compact ? FOOTER_MOBILE : FOOTER_DESKTOP, `${width}: observed totals`);
        if (compact) {
            assert.equal(await page.getByRole('group', { name: 'Observed total · 4 showrooms' }).count(), 1);
            assert.equal(await footer(true).locator('input[type="checkbox"], .app-data-table__expand-button').count(), 0, `${width}: the summary card is not a record`);
        } else {
            assert.equal(await page.locator('.app-data-table__table > tbody > tr.app-data-table__summary-row').count(), 0, `${width}: the total is not a body row`);
            assert.equal(await footer(false).locator('th[scope="row"]').innerText(), 'Observed total · 4 showrooms');
            assert.equal(await footer(false).locator('button, input').count(), 0, `${width}: no expansion or selection on the total`);
            const title = await footer(false).locator('td').nth(5).locator('[title]').first().getAttribute('title');
            assert.equal(title, '₹350 ÷ ₹400 base-tier target', `${width}: Σ actual ÷ Σ base target`);
            const overflow = await page.evaluate(() => {
                const wrap = document.querySelector('.showroom-target-table .app-data-table__desktop');
                return wrap.getBoundingClientRect().right - document.documentElement.clientWidth;
            });
            assert.ok(overflow <= 1, `${width}: the table frame stays inside the page`);
        }
        assert.match(await text(page.locator('.showroom-target-table .app-pagination')), /Total pages: ?2 ?\|? ?Records: ?18/);
        /* The phone card's identity is ShowroomName — a code chip beside the
           name — so 'CODE · Name' is only in its title attribute there; the
           desktop ShowroomIdentity still prints it. Rows are matched on the
           name, which is unique across the 18 synthetic showrooms. */
        assert.match(await text(records(compact).first()), compact ? /QA2 Synthetic Tiered Two/ : /QA2 · Synthetic Tiered Two/, 'highest achievement first');
        const qa1 = records(compact).filter({ hasText: 'Synthetic Targeted One' });
        const qa1Text = await text(qa1);
        for (const expected of [/₹50/, /₹100/, /50\.0%/]) assert.match(qa1Text, expected, `${width}: QA1 ${expected}`);
        if (!compact) {
            /* Share of selection and Kitty gross new are desktop columns; on a
               phone they moved into the expanded card, asserted below. */
            for (const expected of [/10\.0%/, /₹30/]) assert.match(qa1Text, expected, `${width}: QA1 ${expected}`);
            assert.match(qa1Text, /₹8/, 'Diamond column');
            assert.match(qa1Text, /₹5/, 'Antique / PJWS column');
            assert.match(await text(page.locator('.app-data-table__table thead')), /Total Sales.*Diamond.*Antique \/ PJWS.*Kitty · gross new \(month\).*Sale target.*Sale achievement %.*Share of selection %/i);
        } else {
            /* D-Main-Dashboard-mobile-39-1: the phone card carries exactly the
               three figures — Sales / Target / Achv. — and a coverage chip ONLY
               for an exception row (ShowroomTargetTable mobileCard). A normal
               showroom shows no chip and no coverage note, so the exception
               still reads as an exception. */
            /* allTextContents, not allInnerTexts: the shared type scale
               upper-cases the field labels visually. */
            assert.deepEqual((await qa1.locator('.mobile-data-card__row dt').allTextContents()).map((label) => label.trim()),
                ['Sales', 'Target', 'Achv.'], `${width}: the phone card's three fields`);
            assert.equal(await qa1.locator('.showroom-target-card__coverage').count(), 0,
                `${width}: a showroom with records carries no coverage chip`);
            assert.equal(await qa1.locator('[data-coverage-note="missing"]').count(), 0,
                `${width}: and no missing-records note`);
            const missingCard = records(compact).filter({ hasText: 'Synthetic Missing Records' });
            assert.equal(await missingCard.locator('.showroom-target-card__coverage').count(), 1,
                `${width}: the exception row carries the coverage chip`);
            assert.equal(await missingCard.locator('[data-coverage-note="missing"]').count(), 1,
                `${width}: with its visible note, because a phone reader cannot reach a tooltip`);
        }
        assert.match(await text(records(compact).filter({ hasText: 'Synthetic Tiered Two' })),
            compact ? /₹300.*Base tier of 2.*100\.0%/ : /₹300.*Base tier of 2.*100\.0%.*60\.0%/);
        /* A showroom without records never reads Rs 0: the phone card states it
           in the chip, in a visible note and in the achievement cell. */
        assert.match(await text(records(compact).filter({ hasText: 'Synthetic Missing Records' })),
            compact ? /Missing records.*No actual records · not counted as zero.*No data.*₹1k.*Excluded · no records/i
                : /No actual records available.*No data.*₹1k.*Not available/);
        assert.match(await text(records(compact).filter({ hasText: 'Synthetic Untargeted Sales' })),
            compact ? /₹150.*Target not set.*Target not set/ : /₹150.*Target not set.*Target not set.*30\.0%/);
        /* A real zero stays ₹0 and is never 'No data'. The 0.0% beside it is
           the desktop share-of-selection column, which the phone card drops. */
        assert.match(await text(records(compact).filter({ hasText: 'QA6' })), compact ? /Sales ?₹0/i : /₹0.*0\.0%/, 'real zero stays zero');

        /* Keyboard expansion. Under 768px the expanded showroom is ONE compact
           card (ShowroomTargetTable CompactDetail, D-Main-Dashboard-mobile-39-15)
           carrying the buckets, Kitty gross new and share of selection, then the
           two drill buttons; at 768px and up it is still the category grid, the
           four head blocks and the Kitty detail card. */
        const show = page.getByRole('button', { name: 'Show QA1 target and Kitty breakdown' });
        await show.focus();
        await page.keyboard.press('Enter');
        const region = page.getByRole('region', { name: 'QA1 target and Kitty breakdown details' });
        await region.waitFor();
        assert.equal(await page.getByRole('button', { name: 'Hide QA1 target and Kitty breakdown' }).getAttribute('aria-expanded'), 'true');
        if (compact) {
            const card = region.locator('.showroom-target-detail__card');
            assert.equal(await card.count(), 1, `${width}: one compact detail card`);
            const cardText = await text(card);
            /* U154: Unclassified keeps its own row, never folded into Others. */
            assert.match(cardText, /Gold Plain ?₹30.*Diamond ?₹8.*Antique \/ PJWS ?₹5.*Others ?₹4.*Unclassified ?₹3/i, `${width}: five buckets on the card`);
            /* The two figures the phone row no longer carries. */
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
        assert.match(await region.locator('.showroom-target-table__kitty .mobile-data-card__row').filter({ hasText: 'collection_value' }).locator('dd span').first().getAttribute('title'),
            /collection_value as recorded in JewelDB/, 'U216: the value title names the JewelDB source');
        assert.match(kitty, /Gross new value ?₹30.*New accounts ?3.*Pre-matured · pre_value_total ?₹12 · 1 account.*Net · net_value_total ?₹18.*Collection · collection_value ?₹55.*Linked invoice sales ?Source not configured/);
        }
        assert.equal(await region.getByRole('button', { name: 'Open showroom QA1' }).count(), 1);
        assert.equal(await region.getByRole('button', { name: 'Open achievement for September 2026' }).count(), 1);
        const clipped = await region.evaluate((node) => {
            const box = node.getBoundingClientRect();
            return [...node.querySelectorAll('.mobile-data-card, .sales-cat-grid, .app-button')]
                .filter((child) => { const b = child.getBoundingClientRect(); return b.left < box.left - 1 || b.right > box.right + 1; })
                .map((child) => child.className);
        });
        assert.deepEqual(clipped, [], `${width}: expanded content stays inside its region`);
        if (compact) {
            const tap = await page.getByRole('button', { name: 'Hide QA1 target and Kitty breakdown' }).boundingBox();
            assert.ok(tap.height >= 44, `${width}: 44px expand target`);
        }
        await noPageOverflow(`${width} expanded`);
        if ([360, 1440].includes(width)) await page.locator('.showroom-target-table').screenshot({ path: path.join(out, `showroom-target-table-${width}.png`) });

        /* Registered showroom stays listed and cannot expand. */
        await page.getByRole('textbox', { name: 'Search showroom targets' }).fill('qa4');
        await page.waitForFunction((selector) => document.querySelectorAll(selector).length === 1, compact
            ? '.app-data-table__mobile-record'
            : '.app-data-table__table > tbody > tr:not(.app-data-table__expanded-row)');
        assert.match(await text(records(compact).first()),
            compact ? /QA4 Synthetic Registered.*Registered/ : /QA4 · Synthetic Registered.*Registered · not yet trading/);
        const registeredToggle = page.getByRole('button', { name: 'Show QA4 target and Kitty breakdown' });
        if (compact) assert.equal(await registeredToggle.count(), 0, `${width}: a registered card offers no expansion`);
        else assert.equal(await registeredToggle.isDisabled(), true, `${width}: a registered row cannot expand`);
        await noPageOverflow(`${width} search`);
        report.viewports.push(width);
    }
    report.checks.push('Observed total footer row (tfoot / pinned summary card): ₹500, ₹400 base target, 87.5%, Kitty ₹40 · not in total, 4 of 5 open; body still 15 rows',
        '87.5% overall from Σ actual ÷ Σ base-tier target at 8 widths', 'fixed 15-row pagination',
        'keyboard Enter expansion: desktop category grid, 4 head blocks and Kitty detail; phones one compact card with the five buckets, Kitty gross new and share of selection',
        'registered showroom non-expandable',
        'Target not set vs Not available vs real zero', 'no horizontal page overflow 360-1920');

    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(fixture);
    await page.getByRole('button', { name: 'Show QA2 target and Kitty breakdown' }).click();
    const qa2 = page.getByRole('region', { name: 'QA2 target and Kitty breakdown details' });
    await qa2.waitFor();
    const qa2Heads = qa2.locator('.showroom-target-table__head');
    assert.match(await text(qa2Heads.nth(0)), /Target · base tier ?₹300.*Achievement ?100\.0%.*Tier 1: ₹300 \(base, met\).*Tier 2: ₹450 \(current\).*Tier 2 achievement ?66\.7%/);
    assert.match(await text(qa2Heads.nth(1)), /Actual ?₹60.*Target · base tier ?₹0.*Achievement ?Not available/, 'zero target is Not available');
    assert.match(await text(qa2Heads.nth(2)), /Actual ?₹20.*Target not set.*Achievement ?Target not set/);
    assert.match(await text(qa2.locator('.showroom-target-table__kitty')), /New accounts ?No data.*Pre-matured · pre_value_total ?No data.*Linked invoice sales ?Source not configured/);
    assert.match(await text(qa2), /Category figures are not available for this showroom/);
    report.checks.push('base/current/met tier labels; zero target Not available; absent Kitty detail is No data');

    /* U154 fallback: an older payload (no category_buckets) keeps four cells and discloses Unclassified inside Others. */
    await page.getByRole('button', { name: 'Show QA5 target and Kitty breakdown' }).click();
    const qa5 = page.getByRole('region', { name: 'QA5 target and Kitty breakdown details' });
    await qa5.waitFor();
    assert.equal(await qa5.locator('.sales-cat-grid__cell').count(), 4, 'older payload: four-bucket fallback');
    assert.match(await text(qa5.locator('.sales-cat-grid__cell').nth(3)), /Others.*₹20.*Includes ₹5 unclassified \(1 line\)/);
    report.checks.push('five-bucket grid from category_buckets (cells sum to the total); four-bucket fallback discloses Unclassified inside Others');

    await page.goto(fixture);
    await page.getByRole('button', { name: 'Show QA1 target and Kitty breakdown' }).click();
    await page.getByRole('button', { name: 'Open showroom QA1' }).click();
    const showroomUrl = new URL(await page.getByTestId('location').innerText(), base);
    assert.equal(showroomUrl.pathname, '/sales/branch/QA1');
    assert.equal(showroomUrl.searchParams.get('from'), '2026-09-01');
    assert.equal(showroomUrl.searchParams.get('to'), '2026-09-14');
    assert.equal(showroomUrl.searchParams.get('branches'), 'QA1');
    assert.equal(showroomUrl.searchParams.get('originBranches'), 'QA1,QA2,QA3');
    await page.goto(fixture);
    await page.getByRole('button', { name: 'Show QA1 target and Kitty breakdown' }).click();
    await page.getByRole('button', { name: 'Open achievement for September 2026' }).click();
    const achievementUrl = new URL(await page.getByTestId('location').innerText(), base);
    assert.equal(achievementUrl.pathname, '/sales/achievement');
    assert.equal(achievementUrl.searchParams.get('month'), '2026-09');
    report.checks.push('Open showroom keeps actual window and selection; Open achievement carries ?month');

    await page.goto(fixture);
    await page.getByRole('combobox', { name: 'Sort showroom targets' }).click();
    await page.getByRole('option', { name: 'Total sales, high first' }).click();
    assert.match(await text(records(false).nth(0)), /QA2/);
    assert.match(await text(records(false).nth(1)), /QA5/);
    assert.match(await text(records(false).nth(2)), /QA1/);
    await page.getByRole('button', { name: 'Next page' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.app-data-table__table > tbody > tr:not(.app-data-table__expanded-row)').length === 3);
    assert.match(await text(records(false).last()), /QA4 · Synthetic Registered/, 'closed showrooms sort last');
    assert.match(await text(footer(false)), FOOTER_DESKTOP, 'page 2 keeps the whole-selection total');
    assert.match(await text(page.locator('.showroom-target-table .app-pagination')), /Total pages: ?2 ?\|? ?Records: ?18/, 'the total is not a record');
    report.checks.push('sort by total sales; page 2 holds the remaining 3 records');

    await page.goto(`${fixture}?state=loading`);
    await page.locator('.showroom-target-table .app-data-table.is-loading').waitFor();
    assert.equal(await page.getByRole('group', { name: 'Selection total' }).count(), 0, 'no figures while loading');
    assert.equal(await page.locator('.app-data-table__summary-row, .app-data-table__mobile-summary').count(), 0, 'no total row while loading');
    await page.goto(`${fixture}?state=error`);
    const alert = page.locator('.showroom-target-table [role="alert"]');
    await alert.waitFor();
    assert.match(await text(alert), /Showroom targets are temporarily unavailable/);
    assert.equal(await page.getByRole('group', { name: 'Selection total' }).count(), 0, 'no stale figures beside an error');
    assert.equal(await page.locator('.app-data-table__summary-row, .app-data-table__mobile-summary').count(), 0, 'no total row beside an error');
    await page.getByRole('button', { name: 'Retry targets' }).click();
    assert.equal(await page.getByTestId('retries').innerText(), '1');
    await page.goto(`${fixture}?state=empty`);
    assert.match(await text(page.locator('.showroom-target-table .app-data-table')), /No Authorized Showrooms/);
    assert.equal(await page.locator('.app-data-table__summary-row, .app-data-table__mobile-summary').count(), 0, 'no total row for an empty selection');
    await page.goto(`${fixture}?window=unstarted`);
    assert.match(await text(page.locator('.showroom-target-table__context')), /Targets · October 2026 \(whole month\) · actuals not available · the month has not started/);
    await page.getByRole('button', { name: 'Show QA1 target and Kitty breakdown' }).click();
    assert.equal(await page.getByRole('button', { name: 'Open showroom QA1' }).isDisabled(), true, 'no drill into a month that has not started');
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
