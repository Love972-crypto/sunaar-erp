/* DESIGN-R4-G2 — approved-canvas deviation D-Main-Dashboard-mobile-39-21,
 * "as-of provenance tone": the shared reporting filters render the as-of chip as
 * ice-blue provenance with the canvas's leading clock icon and, when the instant
 * it would name is the very instant the sales data is already stated to be
 * "as of", the two chips become ONE chip that still carries both facts in
 * words — a chip never leans on colour alone, and the same IST clock reading is
 * never printed twice beside itself.
 *
 * Scope of the merge, decided against the approved canvas itself (round 4
 * review): the canvas's Main Dashboard frame carries TWO ice chips ("Complete
 * days synced 14-Sep 06:12 IST" and "Today's feed till 13:40 IST",
 * design-canvas/main.body.html) and only its 390px frame compacts them into one
 * ("Days synced 06:12 · today till 13:40", DashboardMobile.dc.html). So two
 * DIFFERENT instants keep two chips here — merging them at every width would
 * create a new deviation on the desktop frame — while the same instant never
 * prints twice. The phone-width compaction rewrites the stamp copy of every
 * page that mounts these filters under 768px and is pinned by fixtures outside
 * this component (dashboard.browser.mjs, advance-orders.browser.mjs,
 * sales-reporting.browser.mjs), so it is routed to the round that can amend
 * those fixtures in the same change.
 *
 * SalesReportingFilters is rendered on the server with the repo's esbuild (CSS
 * as empty, React bundled in). Nothing is written to disk, no browser, no
 * server, no database:
 *   node --test web/test/design-r4-g2.test.mjs
 * The rendered twin — the merged chip measured in a real browser at 390px, on
 * the provenance tokens, with no horizontal scroll — is
 * web/test/design-r4-g2.browser.mjs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const { buildSync } = createRequire(import.meta.url)('esbuild');
const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const source = read('src/components/sales/SalesReportingFilters.jsx');

const entry = `
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SalesReportingFilters } from './src/components/sales/SalesReportingFilters.jsx';
export const render = (props) => renderToStaticMarkup(createElement(SalesReportingFilters, {
    value: { from: '2026-09-01', to: '2026-09-14', branchCodes: [] },
    onApply: () => {},
    showrooms: [{ code: 'QA1', name: 'Synthetic One' }, { code: 'QA2', name: 'Synthetic Two' }],
    ...props,
}));
`;
const bundle = buildSync({
    stdin: { contents: entry, resolveDir: path.resolve(here, '..'), loader: 'jsx' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    jsx: 'automatic',
    loader: { '.css': 'empty', '.jsx': 'jsx', '.svg': 'empty', '.png': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    /* react-dom/server's CommonJS build requires Node built-ins at run time. */
    banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(pathToFileURL(path.resolve(here, '..', 'package.json')).href)});` },
    logLevel: 'silent',
});
const { render } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const decode = (html) => html
    .replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&middot;/g, '·');
/** Every status chip of a render: its class, visible words, title and whether
 *  it leads with an inline icon. */
const chipsOf = (html) => [...html.matchAll(/<li\b([^>]*class="sales-reporting-filters__chip[^"]*"[^>]*)>([\s\S]*?)<\/li>/g)]
    .map(([, attrs, inner]) => ({
        className: decode(/class="([^"]*)"/.exec(attrs)?.[1] || ''),
        title: decode(/title="([^"]*)"/.exec(attrs)?.[1] || ''),
        text: decode(inner.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim(),
        icon: /^\s*<svg\b/.test(inner),
    }));

/* 14-Sep-2026 13:40 IST, the canvas instant, and two neighbours. */
const LOAD_1340 = '2026-09-14T08:10:00.000Z';
const LOAD_0612 = '2026-09-14T00:42:00.000Z';
const YESTERDAY_1340 = '2026-09-13T08:10:00.000Z';
const freshnessAt = (lastSyncAt, extra = {}) => ({
    lastSyncAt, oldestBranchSyncAt: LOAD_0612, eligibleShowrooms: 2, showroomsWithSyncRecord: 2, ...extra,
});

/* The phone-width compaction is gated through the shared useCompactView
   hook, which reads window.matchMedia. renderToStaticMarkup runs no effect,
   so the hook's first read decides: a stub that matches IS the phone width.
   The stub is removed again, so no other render in this file sees it. */
const renderCompact = (props) => {
    const had = Object.prototype.hasOwnProperty.call(globalThis, 'window');
    const previous = globalThis.window;
    globalThis.window = {
        innerWidth: 390,
        matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
        addEventListener() {}, removeEventListener() {},
    };
    try {
        return render(props);
    } finally {
        if (had) globalThis.window = previous;
        else delete globalThis.window;
    }
};

test('39-21: one instant, one chip — today’s feed merges into "Sales data as of"', () => {
    const chips = chipsOf(render({ freshness: freshnessAt(LOAD_1340), todayFeedAt: LOAD_1340 }));
    assert.equal(chips.length, 1, `the two as-of chips merge into one (${chips.map((chip) => chip.text).join(' | ')})`);
    const [chip] = chips;
    assert.equal(chip.text, 'Sales data as of 14-Sep-2026 13:40 IST · today’s feed till then');
    assert.ok(chip.className.includes('sales-reporting-filters__chip--provenance'),
        `ice-blue provenance, never neutral grey (${chip.className})`);
    /* Chips carry words, not colour alone: both facts stay readable, and the
       as-of chip's own sentence survives in the merged title. */
    assert.match(chip.title, /Latest showroom load 14-Sep-2026 13:40 IST/);
    assert.match(chip.title, /oldest selected showroom load 14-Sep-2026 06:12 IST/);
    assert.match(chip.title, /The latest sales load received for today in the selected showrooms/);
    assert.equal((chip.text.match(/13:40 IST/g) || []).length, 1, 'the same clock reading is never printed twice');
});

test('39-21: the page’s own fetch time merges the same way, naming the page', () => {
    const chips = chipsOf(render({ freshness: freshnessAt(LOAD_1340), updatedAt: Date.parse(LOAD_1340) }));
    assert.equal(chips.length, 1, `merged (${chips.map((chip) => chip.text).join(' | ')})`);
    assert.equal(chips[0].text, 'Sales data as of 14-Sep-2026 13:40 IST · this page updated then');
    assert.ok(chips[0].className.includes('sales-reporting-filters__chip--provenance'));
    assert.match(chips[0].title, /When the figures on this page were last fetched/);
});

test('39-21: different instants keep both chips, each ice-blue provenance', () => {
    const feed = chipsOf(render({ freshness: freshnessAt(LOAD_0612), todayFeedAt: LOAD_1340 }));
    assert.deepEqual(feed.map((chip) => chip.text),
        ['Sales data as of 14-Sep-2026 06:12 IST', 'Today’s feed till 13:40 IST']);
    for (const chip of feed) {
        assert.ok(chip.className.includes('sales-reporting-filters__chip--provenance'), chip.className);
    }
    const updated = chipsOf(render({ freshness: freshnessAt(LOAD_0612), updatedAt: Date.parse(LOAD_1340) }));
    assert.deepEqual(updated.map((chip) => chip.text),
        ['Sales data as of 14-Sep-2026 06:12 IST', 'Updated 13:40 IST']);
});

test('39-21: the same clock on a different day is a different instant — no merge', () => {
    const chips = chipsOf(render({ freshness: freshnessAt(YESTERDAY_1340), todayFeedAt: LOAD_1340 }));
    assert.deepEqual(chips.map((chip) => chip.text),
        ['Sales data as of 13-Sep-2026 13:40 IST', 'Today’s feed till 13:40 IST'],
        'two days that share a clock reading are not one instant');
});

test('39-21: a missing sync time never merges, and stays the warning it is', () => {
    const chips = chipsOf(render({ freshness: null, todayFeedAt: LOAD_1340 }));
    assert.deepEqual(chips.map((chip) => chip.text), ['Sync time unavailable', 'Today’s feed till 13:40 IST']);
    assert.ok(chips[0].className.includes('sales-reporting-filters__chip--warning'), chips[0].className);
    assert.ok(chips[1].className.includes('sales-reporting-filters__chip--provenance'), chips[1].className);
});

/* DESIGN-R4-G2-FU6: the approved canvas draws the strip as sync stamp,
   feed-or-updated stamp, the page's own scope chips, and the WARNING chip
   LAST (design-canvas/main.body.html:22-25). The coverage warning is never
   left between the two ice stamps, and merging drops none of them. */
test('39-21 / FU6: merging keeps the coverage warning and the page’s scope chips, in the canvas’s order', () => {
    const chips = chipsOf(render({
        freshness: freshnessAt(LOAD_1340, { showroomsWithSyncRecord: 1 }),
        todayFeedAt: LOAD_1340,
        statusChips: [{ key: 'targets', label: 'Targets · Sep 2026', title: 'The target month' }],
    }));
    assert.deepEqual(chips.map((chip) => chip.text), [
        'Sales data as of 14-Sep-2026 13:40 IST · today’s feed till then',
        'Targets · Sep 2026',
        '1 of 2 open showrooms without a sync record in this window',
    ]);
    assert.ok(chips[2].className.includes('sales-reporting-filters__chip--warning'), chips[2].className);

    /* Unmerged, the warning still comes after BOTH ice stamps and the scope
       chip, never between them. */
    const twoStamps = chipsOf(render({
        freshness: freshnessAt(LOAD_0612, { showroomsWithSyncRecord: 1 }),
        todayFeedAt: LOAD_1340,
        statusChips: [{ key: 'targets', label: 'Targets · Sep 2026', title: 'The target month' }],
    }));
    assert.deepEqual(twoStamps.map((chip) => chip.text), [
        'Sales data as of 14-Sep-2026 06:12 IST',
        'Today’s feed till 13:40 IST',
        'Targets · Sep 2026',
        '1 of 2 open showrooms without a sync record in this window',
    ]);
});

test('39-21: a page with no status props still renders no chip strip at all', () => {
    const html = render({});
    assert.equal(chipsOf(html).length, 0);
    assert.doesNotMatch(html, /sales-reporting-filters__chips/, 'undefined freshness shows nothing');
});

test('39-21: the stamp carries the canvas’s clock icon; a chip with no reading carries none', () => {
    const merged = chipsOf(render({ freshness: freshnessAt(LOAD_1340), todayFeedAt: LOAD_1340 }));
    assert.equal(merged.length, 1);
    assert.equal(merged[0].icon, true, 'the merged stamp leads with the clock icon');
    assert.match(merged[0].className, /sales-reporting-filters__chip--stamp/, 'and is spaced by the stamp modifier');
    /* Unmerged, the stamp is still the chip that states the load time. */
    const two = chipsOf(render({ freshness: freshnessAt(LOAD_0612), todayFeedAt: LOAD_1340 }));
    assert.deepEqual(two.map((chip) => [chip.text, chip.icon]), [
        ['Sales data as of 14-Sep-2026 06:12 IST', true],
        ['Today’s feed till 13:40 IST', false],
    ], 'the canvas draws the clock on the days-synced chip only');
    /* No reading, no clock: the warning, the coverage gap and a page's own
       status chips are words and counts, never a stamp. */
    const warning = chipsOf(render({
        freshness: null, updatedAt: Date.parse(LOAD_1340),
        statusChips: [{ key: 'targets', label: 'Targets · Sep 2026' }],
    }));
    /* The two provenance stamps are adjacent and the page's scope chip
       follows them, as the canvas draws it (DESIGN-R4-G2-FU6). */
    assert.deepEqual(warning.map((chip) => [chip.text, chip.icon]), [
        ['Sync time unavailable', false], ['Updated 13:40 IST', false], ['Targets · Sep 2026', false],
    ]);
    const gap = chipsOf(render({ freshness: freshnessAt(LOAD_1340, { showroomsWithSyncRecord: 1 }) }));
    assert.equal(gap[1].icon, false, `the coverage-gap chip carries no clock (${gap[1].text})`);
    for (const chip of [...merged, ...two, ...warning, ...gap]) {
        assert.equal(chip.className.includes('sales-reporting-filters__chip--stamp'), chip.icon,
            `only an icon chip takes the stamp modifier (${chip.text})`);
    }
});

test('39-21: the stamp’s spacing lives in a stylesheet the component imports', () => {
    assert.match(source, /import '\.\/sales-reporting-stamp\.css';/, 'the component loads the stamp rules');
    const stamp = read('src/components/sales/sales-reporting-stamp.css');
    assert.match(stamp, /\.sales-reporting-filters__chip--stamp \{ gap: var\(--space-1\); \}/,
        'the icon is spaced on the shared space token, never a literal');
    assert.match(stamp, /\.sales-reporting-filters__chip--stamp > svg \{ flex: none; \}/,
        'the icon never shrinks while the long stamp wraps');
    assert.doesNotMatch(stamp.replace(/\/\*[\s\S]*?\*\//g, ''), /#[0-9a-f]{3}|white-space|min-width/i,
        'the stamp rules add spacing only — tones and wrapping stay in sales-reporting-filters.css');
});

/* The round-4 review asked the parent to settle whether unequal instants should
   merge too. They must not: the approved canvas keeps two ice chips on its
   dashboard frame and compacts them only at 390px. Recorded here as well as in
   the component, so a later round reads the decision instead of reopening it. */
test('39-21: unequal instants keep two chips by decision, and the file says so', () => {
    assert.match(source, /two different\s+\*?\s*instants keep two chips/,
        'the todayFeedAt doc states the decision');
    assert.match(source, /main\.body\.html/, 'and names the canvas frame that keeps two chips');
    assert.match(source, /DashboardMobile\.dc\.html/, 'and the 390px frame that compacts them');
});

/* The rendered twin mounts these filters with the Main Dashboard's own two
   provenance props, so what it measures at 390px is what the dashboard shows. */
test('39-21: the browser twin is fed the Main Dashboard’s own provenance props', () => {
    const dashboard = read('src/pages/Dashboard.jsx');
    assert.match(dashboard, /freshness=\{filterError \|\| !pulse \? undefined : pulse\.freshness \?\? null\}/);
    assert.match(dashboard, /todayFeedAt=\{today\?\.branchFreshness\?\.lastSyncAt \?\? today\?\.freshness\?\.lastSyncAt \?\? null\}/);
    const harness = read('test/fixtures/design-r4-g2.jsx');
    assert.match(harness, /freshness=\{scenario\.freshness\}/);
    assert.match(harness, /todayFeedAt=\{scenario\.todayFeedAt\}/);
    assert.match(harness, /lastSyncAt/, 'the harness states the instants as the pulse payload does');
    const fixture = read('test/design-r4-g2.browser.mjs');
    assert.match(fixture, /clearStaleFailure\(out, 'design-r4-g2-failure\.png'\)/, 'U015: no stale failure screenshot');
    assert.match(fixture, /--color-provenance/, 'it reads the provenance token from the running page');
    assert.match(fixture, /scrollWidth <= innerWidth/, 'and proves no horizontal scroll');
    assert.match(fixture, /390/, 'at the phone width the deviation is about');
});

/* DESIGN-R4-G2-FU5: the phone compaction is built beside the chips, not inside
   freshnessChips(), so the helper signature and its single call site stay as
   DESIGN-R3-G1 pinned them (the test below still holds). */
test('FU5: under 768px the two provenance stamps compact into one canvas chip', () => {
    assert.match(source, /const compact = useCompactView\(\);/, 'the width comes from the shared hook, never a fourth copy');
    assert.match(source, /useCompactView,?\s*\} from '\.\.\/shared\/index\.js';/, 'imported from the shared barrel');
    assert.match(source, /const compactStamp = compact && syncClock && asOfClock && asOfChip && !mergedAsOf/,
        'it compacts only when there are two separate stamps to compact');
    const block = /const compactStamp = [\s\S]*?\n        : null;/.exec(source);
    assert.ok(block, 'the compact stamp is built in one block');
    assert.match(block[0], /label: `Days synced \$\{syncDate\}\$\{syncClock\} · \$\{feedText \? 'today till' : 'updated'\} \$\{asOfClock\}`/,
        'the canvas copy: "Days synced 06:12 · today till 13:40", with the date only when it is needed');
    /* The label reads the bare clock, so it drops the IST mark exactly as the
       390px canvas frame does — and the DATE with it ONLY when the two
       readings fall on one IST day, which is the case that frame draws.
       `syncDate` is empty just then; a sales load from an earlier day keeps
       the canvas short date, because a phone can never reveal the title the
       full stamp lives in. The rendered twin below proves both cases. */
    const label = block[0].slice(0, block[0].indexOf('title:'));
    assert.doesNotMatch(label, /IST|istDateTime|prettyDate/, 'the compact label carries no IST suffix and no full stamp');
    assert.match(source, /const syncDay = istDayOnly\(freshness\?\.lastSyncAt\);/, 'the sales load’s IST day is read');
    assert.match(source, /const asOfDay = istDayOnly\(feedText \? todayFeedAt : updatedAt\);/, 'and the as-of reading’s day beside it');
    assert.match(source, /const syncDate = syncDay && asOfDay && syncDay !== asOfDay \? `\$\{istShortDate\(freshness\?\.lastSyncAt\)\} ` : '';/,
        'the date is dropped on the two readings sharing one IST day, never on the width alone');
    assert.match(source, /const istClockOnly = \(at\) => \{/, 'the bare clock has its own helper');
    assert.match(source, /const syncClock = istClockOnly\(freshness\?\.lastSyncAt\);/);
    assert.match(source, /const asOfClock = istClockOnly\(feedText \? todayFeedAt : updatedAt\);/);
    /* The title keeps both full stamps AND the oldest-showroom reading the
       freshness chip states in its own title, which the compaction replaces. */
    assert.match(block[0], /title: \[`Sales data as of \$\{istDateTime\(freshness\?\.lastSyncAt\)\}`,\s*oldestLoad \? `oldest selected showroom load \$\{oldestLoad\}` : null,\s*asOfChip\.label, asOfChip\.title\]/,
        'the compact chip\u2019s title carries both full readings and the oldest selected showroom load');
    /* The desktop shape is untouched: two chips whenever there is no compaction. */
    assert.match(source, /\.\.\.\(asOfChip && !mergedAsOf && !compactStamp \? \[asOfChip\] : \[\]\)/,
        'the second stamp is dropped only when the compact stamp replaced it');
});

/* DESIGN-R4-G2-FU5, the rendered twin of the rule above: the compaction may
   drop the sales load's DATE only when that load falls on the day the second
   reading names. A load from an earlier day is a normal state here (a range
   that ended days ago, a showroom whose last sync is old), and on a phone the
   chip's title can never be opened, so the label has to say the day itself. */
test('FU5: the compacted stamp keeps the sales load’s date when it is not the as-of day', () => {
    const sameDay = chipsOf(renderCompact({ freshness: freshnessAt(LOAD_0612), todayFeedAt: LOAD_1340 }));
    const sameStamp = sameDay.find(chip => chip.text.startsWith('Days synced'));
    assert.ok(sameStamp, 'under 768px the two ice stamps compact into one');
    assert.equal(sameStamp.text, 'Days synced 06:12 · today till 13:40',
        'one IST day: the canvas copy, no date (design-canvas/DashboardMobile.dc.html:341)');
    assert.equal(sameDay.filter(chip => chip.text.includes('Today’s feed till')).length, 0,
        'the feed stamp is folded into the compact one, never printed twice');

    /* dashboard.browser.mjs's own payload: a 31-Aug load with today's 1-Sep feed. */
    const crossDay = chipsOf(renderCompact({
        freshness: { lastSyncAt: '2026-08-31T08:10:00.000Z', oldestBranchSyncAt: '2026-08-31T07:00:00.000Z', eligibleShowrooms: 2, showroomsWithSyncRecord: 2 },
        todayFeedAt: '2026-09-01T00:10:00.000Z',
    }));
    const crossStamp = crossDay.find(chip => chip.text.startsWith('Days synced'));
    assert.ok(crossStamp, 'a cross-day reading still compacts into one chip');
    assert.equal(crossStamp.text, 'Days synced 31-Aug 13:40 · today till 05:40',
        'the load from an earlier day names its day, so a phone never reads it as today’s');
    for (const reading of [
        'Sales data as of 31-Aug-2026 13:40 IST',
        'oldest selected showroom load 31-Aug-2026 12:30 IST',
        'Today’s feed till 05:40 IST',
    ]) {
        assert.ok(crossStamp.title.includes(reading),
            `the compacted title keeps "${reading}" (${crossStamp.title})`);
    }

    /* The desktop frame is untouched: no width, no compaction. */
    const desktop = chipsOf(render({ freshness: freshnessAt(LOAD_0612), todayFeedAt: LOAD_1340 }));
    assert.equal(desktop.filter(chip => chip.text.includes('Days synced')).length, 0,
        'the compact copy never reaches a desktop width');
    assert.equal(desktop.filter(chip => chip.text.startsWith('Sales data as of')).length, 1);
    assert.equal(desktop.filter(chip => chip.text.startsWith('Today’s feed till')).length, 1);
});

/* The merge is done on the chips freshnessChips() returns, so the helper keeps
   the signature and the single call site DESIGN-R3-G1 pinned. */
test('39-21: the freshness helper and its one call site are unchanged', () => {
    assert.match(source, /const freshnessChips = \(freshness, syncGap = true\)/);
    assert.match(source, /freshnessChips\(freshness, syncGapChip\)/);
    assert.match(source, /label:\s*`Today’s feed till \$\{feedText\}`/);
    assert.match(source, /tone:\s*'provenance',\s*label:\s*`Updated \$\{updatedText\}`/);
    assert.doesNotMatch(source, /tone:\s*'neutral',\s*label:\s*`Updated/, 'the as-of chip is never neutral grey');
});
