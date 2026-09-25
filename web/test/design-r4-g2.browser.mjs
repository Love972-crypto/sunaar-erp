import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

/* DESIGN-R4-G2, rendered twin of web/test/design-r4-g2.test.mjs: the report's
   as-of stamp measured in a real browser (approved-canvas deviation
   D-Main-Dashboard-mobile-39-21, "as-of provenance tone").

   The source twin renders the component with esbuild and reads the markup; the
   round-4 review's open point was that the MERGED chip — the longer label — had
   never been measured at 390px, the viewport the deviation is about. This
   fixture mounts the shared filters with the Main Dashboard's own two
   provenance props (test/fixtures/design-r4-g2.jsx) and proves, at 390 and
   1440:
   - the common production shape (the applied range ends today, so the sales
     load the figures are "as of" IS today's feed) renders ONE ice chip that
     carries both facts and prints the 13:40 reading once;
   - that chip carries no state tone (superseded by OWNER_DECISIONS batch 18,
     24-Sep-2026: the ice-blue --color-provenance tokens are gone from the
     owner's design) and keeps the 12px leading clock icon;
   - it wraps inside the chip strip: no horizontal page scroll at 390px;
   - a range wider than today keeps TWO ice chips, as the canvas's dashboard
     frame draws them (design-canvas/main.body.html) — the merge is scoped to
     equal instants by decision, not by accident.

   Synthetic instants only. The harness makes no /api call at all; the handler
   still allows exactly the realtime ticket POST and fails the run on any other
   write, as every read-only fixture does.

   Run from the repository root against a fixture-mode Vite:
     node web/test/run-fixtures.mjs design-r4-g2 --port 5463 --evidence <dir>
   (SUNAAR_QA_NODE_MODULES must name a node_modules that holds playwright.) */
const require = createRequire(import.meta.url);
const moduleRoot = process.env.SUNAAR_QA_NODE_MODULES;
const { chromium } = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5463';
const out = evidenceDir();
clearStaleFailure(out, 'design-r4-g2-failure.png');

const NOW = new Date('2026-09-14T08:15:00Z');   // 13:45 IST on 14-Sep-2026
const HARNESS = '/test/fixtures/design-r4-g2.html';
const MERGED = 'Sales data as of 14-Sep-2026 13:40 IST · today’s feed till then';
const AS_OF_0612 = 'Sales data as of 14-Sep-2026 06:12 IST';
const FEED_1340 = 'Today’s feed till 13:40 IST';
const OLDEST_0612 = 'oldest selected showroom load 14-Sep-2026 06:12 IST';
/* DESIGN-R4-G2-FU5: under 768px the canvas draws the two stamps as one chip
   (design-canvas/DashboardMobile.dc.html:341). It drops the load's date only
   because that frame's own load falls on the day the second reading names; a
   load from an EARLIER day keeps the canvas short date. */
const COMPACT_390 = 'Days synced 06:12 · today till 13:40';
const COMPACT_CROSS_DAY_390 = 'Days synced 31-Aug 13:40 · today till 05:40';
const TARGETS = 'Targets · September 2026';
const report = { fixtureOnly: true, base, checks: [], writes: [], apiCalls: [], errors: [], measurements: {} };

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' }).catch(() => chromium.launch({ headless: true }));
let page;
try {
    await fs.mkdir(out, { recursive: true });
    const context = await browser.newContext({ timezoneId: 'Asia/Kolkata', reducedMotion: 'reduce' });
    await context.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== new URL(base).origin) return route.abort();
        if (!url.pathname.startsWith('/api/')) return route.continue();
        const live = answerLiveEvents(route);
        if (live) return live;
        report.apiCalls.push(`${request.method()} ${url.pathname}`);
        if (request.method() !== 'GET') report.writes.push(`${request.method()} ${url.pathname}`);
        return route.fulfill({ status: 405, json: { message: 'Fixture is read-only' } });
    });
    page = await context.newPage();
    page.setDefaultNavigationTimeout(90000);
    page.setDefaultTimeout(30000);
    page.on('pageerror', error => report.errors.push(error.message));
    page.on('dialog', dialog => { report.errors.push(`native ${dialog.type()} dialog`); dialog.dismiss(); });
    await page.clock.install({ time: NOW });

    const token = (name, property = 'color') => page.evaluate(({ name, property }) => {
        const probe = document.createElement('div');
        probe.style.setProperty(property, `var(${name})`);
        document.body.appendChild(probe);
        const value = getComputedStyle(probe).getPropertyValue(property);
        probe.remove();
        return value;
    }, { name, property });
    const styleOf = (locator, properties) => locator.evaluate((element, properties) => {
        const style = getComputedStyle(element);
        return Object.fromEntries(properties.map(property => [property, style.getPropertyValue(property)]));
    }, properties);
    /* textContent, not innerText: the exact copy, unchanged by text-transform,
       and an inline icon contributes no characters to it. */
    const words = async locator => (await locator.textContent()).replace(/\s+/g, ' ').trim();
    /* Superseded by OWNER_DECISIONS batch 18 (24-Sep-2026): chips were found by
       the old ice-blue chip classes (.sales-reporting-filters__chip and its
       --stamp modifier) — the owner's design renders every status chip as an
       <li className="ax-list-meta"> inside the
       <ul className="sales-reporting-filters__chips" aria-label="Report status">
       list, with no stamp modifier. As in the node twin (design-r4-g2.test.mjs,
       chipsOf), the chips are that list's items, and the stamp is identified by
       its content: the one chip that states the sales load reading ("Sales
       data as of …" or, compacted, "Days synced …"). */
    const chips = () => page.locator('.sales-reporting-filters__chips > li');
    const stamp = () => chips().filter({ hasText: /^\s*(Sales data as of|Days synced)/ });
    const strip = () => page.locator('.sales-reporting-filters__chips');
    const chipWords = async () => Promise.all((await chips().all()).map(words));
    /* Superseded by OWNER_DECISIONS batch 18 (24-Sep-2026): the stamp was held to
       the ice-blue --color-provenance / -soft / -border tokens — the owner's
       palette has no provenance tokens; a provenance chip is the plain
       .ax-list-meta ink, and only a state tone (var(--warning) …) colours a
       chip inline. What still carries meaning: a provenance stamp never wears
       a state colour, so it can never be read as a warning. */
    const assertProvenanceTone = async (locator, label) => {
        const inline = await locator.evaluate(element => element.style.color);
        assert.equal(inline, '', `${label}: a provenance stamp carries no state tone (inline color "${inline}")`);
        /* The owner applies a state tone ONLY as an inline var(--warning) /
           var(--danger) … on the <li>, so the inline style is the tone. The
           computed colour is not compared with a token: this isolated harness
           does not load the anvatrix token sheet, so --warning resolves to the
           same default ink as a plain chip and the comparison would mean
           nothing. */
        return (await styleOf(locator, ['color'])).color;
    };
    const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
    const open = async (width, shape) => {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}${HARNESS}?shape=${shape}`);
        await strip().waitFor();
        await page.evaluate(() => document.fonts.ready);
    };

    /* ── Phone 390: the merged stamp, the viewport the deviation is about ── */
    await open(390, 'equal');
    assert.match(await words(page.locator('.sales-reporting-filters__summary')),
        /01-Sep-2026 – 14-Sep-2026 · IST/, 'the filter card rendered its applied line');
    assert.deepEqual(await chipWords(), [MERGED, TARGETS],
        'one instant, one chip: the as-of chip and today’s feed are ONE ice chip beside the scope chip');
    assert.equal(await stamp().count(), 1);
    const stripWords = await words(strip());
    assert.equal((stripWords.match(/13:40 IST/g) || []).length, 1, `the same clock reading is printed once (${stripWords})`);
    assert.equal(await words(chips().first()), MERGED, 'the stamp leads the strip');
    const stampStyle = await styleOf(stamp(), ['color', 'background-color', 'border-top-color', 'font-size']);
    report.measurements.stamp390 = stampStyle;
    await assertProvenanceTone(stamp(), 'merged stamp at 390');
    /* The canvas draws this chip with a 12px leading line clock. */
    const icon = stamp().locator('svg');
    assert.equal(await icon.count(), 1, 'the stamp leads with one clock icon');
    const iconBox = await icon.boundingBox();
    const stampBox = await stamp().boundingBox();
    const stripBox = await strip().boundingBox();
    report.measurements.stampBox390 = { chip: stampBox, icon: iconBox, strip: stripBox };
    assert.ok(Math.round(iconBox.width) === 12 && Math.round(iconBox.height) === 12, `a 12px icon (${iconBox.width} × ${iconBox.height})`);
    assert.ok(iconBox.x >= stampBox.x && iconBox.x < stampBox.x + 24, 'the icon leads the label');
    assert.ok(stampBox.width <= stripBox.width + 1, `the longer merged label wraps inside the strip (${stampBox.width} ≤ ${stripBox.width})`);
    assert.ok(stampBox.height > iconBox.height, 'the chip is at least one text line tall');
    assert.ok(await noOverflow(), '390: no horizontal scroll with the merged stamp');
    await page.screenshot({ path: path.join(out, 'design-r4-g2-390.png'), fullPage: true });
    report.checks.push('39-21 at 390: ONE provenance chip "Sales data as of … · today’s feed till then", 12px clock icon, no state tone (batch 18: no ice-blue tokens), wrapped inside the strip, no horizontal scroll');

    /* A range wider than today keeps two chips — the canvas's dashboard frame,
       and the shape design-r3-g1.browser.mjs fixtures. The two stamps are
       ADJACENT, as design-canvas/main.body.html:22-23 draws them, with the
       page's scope chip after them (DESIGN-R4-G2-FU6). */
    await open(390, 'wider');
    assert.deepEqual(await chipWords(), [COMPACT_390, TARGETS],
        'DESIGN-R4-G2-FU5: under 768px two different instants compact into ONE ice chip, as the 390 canvas frame draws');
    assert.equal(await stamp().count(), 1, 'the compact stamp is the only stamp');
    assert.equal(await words(stamp()), COMPACT_390);
    assert.equal(await chips().filter({ hasText: 'feed till' }).count(), 0, 'the separate feed chip is gone at 390');
    /* The compaction replaces the freshness chip AND its title, so the title it
       puts in their place has to carry the oldest-showroom reading too. */
    const compactTitle = await stamp().getAttribute('title');
    report.measurements.compactStampTitle390 = compactTitle;
    for (const expected of [AS_OF_0612, OLDEST_0612, FEED_1340]) {
        assert.ok(compactTitle.includes(expected), `the compact stamp's title still carries "${expected}" (${compactTitle})`);
    }
    await assertProvenanceTone(stamp(), 'compact stamp at 390');
    assert.equal(await stamp().locator('svg').count(), 1, 'the canvas draws the compact chip with the leading clock');
    assert.ok(await noOverflow(), '390: no horizontal scroll with the compact stamp');
    await page.screenshot({ path: path.join(out, 'design-r4-g2-390-compact.png'), fullPage: true });
    report.checks.push('39-21 / FU5 at 390: a range wider than today compacts the two ice chips into one "Days synced … · today till …" stamp whose title keeps both full readings');

    /* FU5, the cross-day case: the Main Dashboard's own fixture payload is a
       31-Aug sales load with today's 1-Sep feed. The compaction may drop the
       load's DATE only when both readings fall on ONE IST day; here they do
       not, so the canvas short date stays in the visible label. A phone can
       never open a title, so the label is the only place the day can be read. */
    await open(390, 'earlier');
    assert.deepEqual(await chipWords(), [COMPACT_CROSS_DAY_390, TARGETS],
        'DESIGN-R4-G2-FU5: a sales load from an earlier day names its day in the compacted stamp');
    assert.equal(await stamp().count(), 1, 'it is still ONE compacted stamp');
    const crossDayTitle = await stamp().getAttribute('title');
    report.measurements.compactStampTitleCrossDay390 = crossDayTitle;
    for (const expected of ['Sales data as of 31-Aug-2026 13:40 IST', 'oldest selected showroom load 31-Aug-2026 12:30 IST', 'Today’s feed till 05:40 IST']) {
        assert.ok(crossDayTitle.includes(expected), `the cross-day title carries "${expected}" (${crossDayTitle})`);
    }
    assert.ok(await noOverflow(), '390: no horizontal scroll with the dated compact stamp');
    await page.screenshot({ path: path.join(out, 'design-r4-g2-390-compact-cross-day.png'), fullPage: true });
    report.checks.push('39-21 / FU5 at 390: a sales load from an earlier IST day compacts to "Days synced 31-Aug 13:40 · today till 05:40" — its day stays in the visible label, never only in the title');

    await open(1440, 'earlier');
    assert.deepEqual(await chipWords(), ['Sales data as of 31-Aug-2026 13:40 IST', 'Today’s feed till 05:40 IST', TARGETS],
        'the desktop keeps its two full stamps for a cross-day load as well');

    /* ── Desktop 1440: the same two shapes, one row ───────────────────── */
    await open(1440, 'wider');
    assert.deepEqual(await chipWords(), [AS_OF_0612, FEED_1340, TARGETS],
        'the desktop keeps the canvas’s two ice chips: the compaction is gated on width');
    assert.equal(await chips().filter({ hasText: 'Days synced' }).count(), 0, 'the compact copy never reaches a desktop width');
    const tops = await Promise.all((await chips().all()).map(async chip => Math.round((await chip.boundingBox()).y)));
    report.measurements.chipTops1440 = tops;
    /* Superseded by OWNER_DECISIONS batch 18 (24-Sep-2026): "the chip strip is
       one row at 1440" (the canvas's horizontal pill strip) — the owner's
       design renders the status chips as a stacked list of .ax-list-meta lines,
       one per line, at every width (batch 18: "the page layouts as built").
       Not about the look, so still pinned: the chips appear on screen in the
       fixed order the words above assert, never reordered by layout. */
    for (let index = 1; index < tops.length; index += 1) {
        assert.ok(tops[index] >= tops[index - 1], `the chips read in their fixed order on screen at 1440 (${tops.join(', ')})`);
    }
    assert.ok(await noOverflow(), '1440: no horizontal scroll');
    await page.screenshot({ path: path.join(out, 'design-r4-g2-1440.png'), fullPage: true });

    await open(1440, 'equal');
    assert.deepEqual(await chipWords(), [MERGED, TARGETS], 'equality merges at every width, not only on a phone');
    await assertProvenanceTone(stamp(), 'merged stamp at 1440');
    assert.ok(await noOverflow(), '1440: no horizontal scroll with the merged stamp');
    report.checks.push('39-21 at 1440: the chips keep their fixed order (batch 18: stacked list, not one row); equal instants merge at every width while unequal instants keep the canvas’s two chips');

    assert.deepEqual(report.apiCalls, [], 'the isolated stamp harness needs no API call');
    assert.deepEqual(report.writes, [], 'no writes except POST /api/events/ticket');
    assert.deepEqual(report.errors, []);
    await context.close();
} catch (error) {
    report.failure = error.message;
    await page?.screenshot({ path: path.join(out, 'design-r4-g2-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(out, 'design-r4-g2-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, measurements: report.measurements, errors: report.errors }));
