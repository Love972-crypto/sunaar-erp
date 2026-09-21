/* DESIGN-R4-G1: approved-canvas deviations fixed on the Main Dashboard, round 4.
 * Reads source files only — no browser, no server, nothing written to disk:
 *   node --test web/test/design-r4-g1.test.mjs
 *
 * Items covered (design-qa audit refs):
 *  - D-Main-Dashboard-desktop-1-14  the page opens on the filter card: no
 *    greeting strip, no roster-coverage paragraph and no "Dates control…"
 *    paragraph in the reading flow, and the target window / achievement rule is
 *    stated once, under the showroom table.
 *  - D-Main-Dashboard-mobile-39-16  phones: the filter trigger and the
 *    icon-only Refresh / Export actions share one row, and the two long notes
 *    sit behind an "About these figures" disclosure (44px, aria-expanded).
 *  - D-Main-Dashboard-mobile-39-24  the quick-access tiles are one column under
 *    480px and their label and description wrap instead of truncating.
 *  - D-Main-Dashboard-mobile-39-20  ONE red panel with ONE retry for one failed
 *    /targets/dashboard read; the sections that read it say so in one quiet
 *    line, and a panel's title is never smaller than its message.
 *  - D-Main-Dashboard-desktop-1-18  a KPI headline that is a reason, not a
 *    figure, renders muted and smaller through KpiCard's `missing` state (the
 *    audit's `valueState`), passed by every card on the page.
 *  - D-Main-Dashboard-desktop-1-19 / -mobile-39-17 (owner answer): MTD stays
 *    LIVE through today, labelled "Includes today till HH:MM", and the shared
 *    reportingRange('mtd') default is untouched.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const jsx = (src) => src.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
/** The body of the first @media block whose condition matches `query`. */
const media = (css, query) => {
    const source = code(css);
    const at = source.indexOf(`@media ${query}`);
    assert.ok(at >= 0, `@media ${query} exists`);
    let depth = 0;
    for (let index = source.indexOf('{', at); index < source.length; index += 1) {
        if (source[index] === '{') depth += 1;
        else if (source[index] === '}') {
            depth -= 1;
            if (depth === 0) return source.slice(source.indexOf('{', at) + 1, index);
        }
    }
    throw new Error(`unterminated @media ${query}`);
};

const dashboard = read('src/pages/Dashboard.jsx');
const dashboardJsx = jsx(dashboard);
const dashboardCss = read('src/styles/dashboard.css');
const filtersCss = read('src/components/sales/sales-reporting-filters.css');
const kpiCard = read('src/components/shared/KpiCard.jsx');
const kpiCss = read('src/components/shared/kpi.css');
const salesReporting = read('src/utils/salesReporting.js');

/* ── D-Main-Dashboard-desktop-1-14 ──────────────────────────────────────── */

test('desktop-1-14: no greeting strip before the first figure', () => {
    assert.doesNotMatch(dashboardJsx, /dbx-greet/, 'the .dbx-greet block is gone from the page');
    assert.doesNotMatch(dashboardJsx, /Hello, \{/, 'no "Hello, <name>" line');
    assert.doesNotMatch(dashboardJsx, /Reports Console/, 'no eyebrow naming the console');
    assert.doesNotMatch(dashboardJsx, /ROLE_GREETING/, 'the role tagline table is gone');
    assert.doesNotMatch(code(dashboardCss), /\.dbx-greet/, 'its styles are gone too');
    /* The shell header still names the page, so nothing was lost. */
    assert.match(dashboard, /usePageHeaderSet\(\{ label: 'Home', title: 'Dashboard' \}\)/);
    /* The filter card is the first thing the page renders. */
    const container = dashboardJsx.indexOf('<PageContainer className="dbx">');
    assert.ok(container >= 0, 'the page container is there');
    assert.match(dashboardJsx.slice(container, container + 400), /<SalesReportingFilters/,
        'the filter card comes first, as on the canvas');
});

test('desktop-1-14: the two long page notes are not paragraphs in the flow', () => {
    /* The roster-coverage sentence is built once and read inside the disclosure
       — never as a paragraph between the figures. */
    assert.match(dashboard, /const rosterCoverageText = coverage/, 'the sentence is built once');
    /* PREMISE UPDATED 21-Sep-2026 (owner decision, OWNER_DECISIONS batch 10):
       the coverage note now speaks for the APPLIED FILTER WINDOW, so its title
       is this same applied-range sentence. It is therefore read twice - the
       disclosure line and the note's title - instead of once. */
    assert.equal((dashboardJsx.match(/rosterCoverageText/g) || []).length, 3,
        'declared once, then the disclosure line and the coverage note title');
    /* It counts the APPLIED range, so it names that range wherever it is read. */
    /* The label is a separate field, so the line still reads as a sentence when
       monthRange is the "Reporting range unavailable" failure copy. */
    assert.match(dashboardJsx, /\{`Applied range · \$\{monthRange\} · \$\{rosterCoverageText\}`\}/,
        'the disclosure line is self-describing about its window');
    /* The coverage note's title comes from the read its own sentence comes
       from - the pulse, over the applied range, and it names that window. */
    assert.match(dashboardJsx, /title=\{`\$\{rosterCoverageText\} · Counted from the sales records of the applied range \$\{appliedWindowText\}/,
        'it is the coverage warning note\'s title (desktop-1-14)');
    assert.doesNotMatch(dashboardJsx, /targetCoverageText/, 'the overruled target-month title is gone');
    /* The "Dates control…" copy is inside the disclosure panel, not loose. */
    const about = /<div id="dbx-about"([\s\S]*?)<\/div>/.exec(dashboardJsx);
    assert.ok(about, 'the disclosure panel exists');
    assert.match(about[1], /Today and MTD are fixed to today in India/, 'the definitions moved inside it');
    assert.equal((dashboardJsx.match(/Today and MTD are fixed to today in India/g) || []).length, 1,
        'the copy is not repeated outside the panel');
});

test('desktop-1-14: both halves of the coverage note come from one read', () => {
    /* PREMISE UPDATED 21-Sep-2026, owner-approved behaviour change: this test
       used to require both halves to come from the TARGET-MONTH read.
       OWNER_DECISIONS_2026-09-14.md batch 10 overruled the window itself --
       "the coverage note speaks for the applied filter window" -- so the rule
       is unchanged but the read it points at is now the pulse: the sentence,
       the title and the window named must all come from the APPLIED-RANGE
       read, or a Today / financial-year range puts a gap in the tooltip that
       contradicts the sentence above it. */
    const derived = /const rosterCoverageText = coverage([\s\S]*?)\n    const selectedDeltas/.exec(dashboard);
    assert.ok(derived, 'rosterCoverageText is built once, beside the pulse coverage');
    assert.doesNotMatch(derived[1], /targetCoverage/, 'the target-month coverage is not read for it');
    for (const field of ['showrooms', 'observedShowrooms', 'registeredShowrooms', 'notOpenShowrooms', 'missingShowrooms']) {
        assert.match(derived[1], new RegExp(`coverage\\.${field}`), `it reads coverage.${field}`);
    }
    /* The applied-range payload DOES carry its own missingShowrooms count, so
       the title reads it instead of deriving a second one. */
    assert.match(dashboard, /coverage\.missingShowrooms/, 'the title reads the pulse gap the server counted');
    /* Nothing on this page reads the target-month coverage for the note any
       more -- not the sentence, not the title, not the showroom codes. */
    assert.doesNotMatch(dashboard, /const targetCoverage\b/, 'the target-month coverage block is gone');
    assert.doesNotMatch(dashboard, /const missingCodes\b/, 'and so are the target-month showroom codes');
});

test('desktop-1-14: the target window and achievement rule are stated once', () => {
    /* OB-26 (owner batch 13): the Sales-by-head grid AND its footnote moved into
       the shared SalesHeadGrid, which both dashboards mount, so the sentence is
       built ONCE for the whole app instead of once per page. */
    const parts = read('src/components/sales/DashboardParts.jsx');
    const grid = /export const SalesHeadGrid = [\s\S]*?\n\};/.exec(parts);
    assert.ok(grid, 'the shared Sales by head grid exists');
    const footnote = /const footnote = \[([\s\S]*?)\]\.join/.exec(grid[0]);
    assert.ok(footnote, 'the Sales by head footnote is built once');
    assert.doesNotMatch(footnote[1], /tvaWindowText/, 'it no longer repeats the target actual window');
    assert.doesNotMatch(dashboard, /tvaWindowText/, 'the duplicate window sentence is gone from the page');
    assert.doesNotMatch(parts, /tvaWindowText/, 'and from the shared grid');
    assert.doesNotMatch(dashboard, /const headFootnote = /, 'the page keeps no second footnote of its own');
    assert.equal((parts.match(/dbx-headgrid__note/g) || []).length, 1, 'exactly one head-grid footnote in the app');
    /* The one remaining statement is the showroom table's own footnote. */
    const table = read('src/components/sales/ShowroomTargetTable.jsx');
    assert.match(table, /Overall achievement = total actual ÷ total base-tier target/,
        'the achievement rule lives under the showroom table');
    assert.match(table, /showroom-target-table__footnote/, 'as that table\'s one footnote');
});

/* ── D-Main-Dashboard-mobile-39-16 ──────────────────────────────────────── */

test('mobile-39-16: "About these figures" is a 44px disclosure with aria-expanded', () => {
    assert.match(dashboardJsx, /<DisclosureButton className="dbx-disclosure" expanded=\{aboutOpen\} controls="dbx-about"/,
        'the shared DisclosureButton carries aria-expanded and aria-controls');
    assert.match(dashboardJsx, /\{aboutOpen \? 'Hide about these figures' : 'About these figures'\}/);
    assert.match(dashboard, /const \[aboutOpen, setAboutOpen\] = useState\(false\)/, 'it starts closed');
    assert.match(dashboardJsx, /<div id="dbx-about" className="dbx-about" hidden=\{!aboutOpen\}>/,
        'the panel is hidden until it is opened');
    /* .dbx-disclosure is the existing ghost head: 44px tall, nothing new. */
    assert.match(code(dashboardCss), /\.dbx-disclosure \{[^}]*min-height: var\(--touch-target\)/);
    assert.match(code(dashboardCss), /\.dbx-about \{[^}]*display: grid/);
    assert.match(code(dashboardCss), /\.dbx-about\[hidden\] \{ display: none; \}/);
});

test('mobile-39-16: Refresh and Export are icon-only on a phone, with their names kept', () => {
    assert.match(dashboardJsx, /className="sales-reporting-filters__icon-action"[\s\S]{0,200}aria-label="Refresh figures"/,
        'Refresh stays icon-only with its accessible name');
    const exportBtn = /icon=\{<IconDownload size=\{14\} \/>\} onClick=\{exportXlsx\}([\s\S]*?)<\/AppButton>/.exec(dashboardJsx);
    assert.ok(exportBtn, 'the Export action is there');
    assert.match(exportBtn[1], /className=\{compact \? 'sales-reporting-filters__icon-action' : undefined\}/,
        'Export is icon-only under 768px');
    assert.match(exportBtn[1], /aria-label="Export XLSX" title="Export XLSX"/, 'its name and tooltip stay');
    assert.match(exportBtn[1], /\{compact \? null : 'Export XLSX'\}/, 'the label only shows from 768px up');
    /* An empty label span must not add padding beside the icon. */
    assert.match(code(filtersCss), /\.sales-reporting-filters__icon-action \.app-button__label:empty \{ display: none; \}/);
    assert.match(code(filtersCss), /\.sales-reporting-filters__icon-action\.app-button \{[^}]*min-width: var\(--touch-target\)/);
});

test('mobile-39-16: the filter trigger and the actions share one row under 768px', () => {
    const phone = media(filtersCss, '(max-width: 767px)');
    assert.match(phone, /\.sales-reporting-filters--card \.app-filter-bar__mobile \{[^}]*flex-direction: row/,
        'the shared bar\'s column stack is overridden for this bar only');
    assert.match(phone, /\.sales-reporting-filters--card \.app-filter-bar__mobile > \.app-button \{ flex: 1 1 auto; min-width: 0; \}/,
        'the trigger takes the free width');
    assert.match(phone, /\.sales-reporting-filters--card \.app-filter-bar__mobile-actions \{[^}]*width: auto/,
        'the actions stop being a full-width second row');
    assert.match(phone, /\.sales-reporting-filters--card \.app-filter-bar__mobile-actions \{[^}]*flex-wrap: nowrap/);
    /* The shared bar still gives every control in that row a 44px target. */
    assert.match(code(read('src/components/shared/shared.css')),
        /\.app-filter-bar__mobile \.app-button,[\s\S]{0,140}?min-height: var\(--touch-target\)/,
        'the shared phone rule keeps those buttons 44px');
});

/* ── D-Main-Dashboard-mobile-39-24 ──────────────────────────────────────── */

test('mobile-39-24: the quick-access tiles are gone, and so is every rule for them', () => {
    /* The owner removed the 9-tile grid at the bottom of the Home dashboard on
       20-Sep (OWNER_DECISIONS_2026-09-14.md:169): the sidebar already carries
       every link and the canvas has none. The tile-geometry assertions this
       test used to make are assertions about a feature that no longer exists,
       so they are retired with it; what is pinned instead is the removal. */
    assert.doesNotMatch(dashboardCss, /\.dbx-links?\b/, 'no quick-access rule survives in dashboard.css');
    assert.doesNotMatch(dashboard, /QUICK_LINKS|dbx-link/, 'no quick-access markup survives on the page');
});

/* ── D-Main-Dashboard-mobile-39-20 ──────────────────────────────────────── */

test('mobile-39-20: one failed target read shows one panel with one retry', () => {
    /* The only red panel for /targets/dashboard, with the only retry. */
    const panels = [...dashboardJsx.matchAll(/<InlineError[\s\S]*?\/>/g)].map((match) => match[0]);
    const targetPanels = panels.filter((panel) => /Targets could not load/.test(panel));
    assert.equal(targetPanels.length, 1, 'one "Targets could not load" panel');
    assert.match(targetPanels[0], /retryLabel="Retry targets"/);
    assert.doesNotMatch(dashboardJsx, /Kitty figures could not load/, 'no second panel for Kitty');
    assert.doesNotMatch(dashboardJsx, /Showroom targets could not load/, 'no third panel for the showrooms');
    /* The sections that read the same query state it in ONE quiet line. */
    assert.match(dashboard, /const TARGETS_SAME_READ = 'Uses the same target data · retry above';/);
    assert.equal((dashboardJsx.match(/emptyMessage=\{TARGETS_SAME_READ\}/g) || []).length, 2,
        'Kitty and Showroom performance both carry the one-line reason');
    for (const id of ['dbx-kitty', 'dbx-showrooms']) {
        const at = dashboardJsx.indexOf(`id="${id}"`);
        assert.ok(at >= 0, `${id} is a SectionCard`);
        assert.match(dashboardJsx.slice(at, at + 900),
            /empty=\{Boolean\(tvaQ\.error\)\} emptyTitle=\{TARGETS_UNAVAILABLE\} emptyMessage=\{TARGETS_SAME_READ\}/,
            `${id} shows the quiet empty state, never a second alert`);
    }
    /* SectionCard's empty state renders no retry button of its own. */
    const sectionCard = read('src/components/shared/SectionCard.jsx');
    const empty = /showEmpty\) \{([\s\S]*?)\n    \} else \{/.exec(sectionCard);
    assert.ok(empty, 'the empty branch is there');
    assert.doesNotMatch(empty[1], /retryButton/, 'an empty section offers no retry of its own');
});

test('mobile-39-20: a failure panel\'s title is never smaller than its message', () => {
    /* The same pair as the shared SectionCard state, so both panels read alike.
       --fs-sm would clamp to 12px on a phone, UNDER --fs-helper's 12.48px —
       which is how the title came to read smaller than its own message. */
    const copy = /\.dbx-state__copy strong \{([^}]*)\}/.exec(code(dashboardCss));
    assert.ok(copy, '.dbx-state__copy strong has its own rule');
    assert.match(copy[1], /font-size: var\(--fs-body-sm\)/, 'the title is --fs-body-sm');
    assert.match(code(dashboardCss), /\.dbx-state__copy span \{[^}]*font-size: var\(--fs-caption\)/,
        'the message is --fs-caption, under the title at every width');
    const shared = code(read('src/components/shared/section-card.css'));
    assert.match(shared, /\.sov-card__state-copy strong \{[^}]*font-size: var\(--fs-body-sm\)/,
        'the shared section state uses the same title size');
    assert.match(shared, /\.sov-card__state-copy span \{[^}]*font-size: var\(--fs-caption\)/,
        'and the same message size');
    /* --fs-sm is a clamp; --fs-helper and --fs-caption are fixed rem, so the
       pair above is the only one that holds at 390 as well as 1440. */
    const tokens = read('src/styles/responsive-system.css');
    assert.match(tokens, /--fs-helper: 0\.78rem;/, 'the phone --fs-helper is 12.48px');
    assert.match(tokens, /--fs-body-sm: 0\.86rem;/, 'the phone title size is 13.76px, so it still leads');
});

/* ── D-Main-Dashboard-desktop-1-18 ──────────────────────────────────────── */

test('desktop-1-18: a missing headline renders muted and smaller, through one prop', () => {
    /* KpiCard already owns this state; the audit's `valueState` IS `missing`. */
    assert.match(kpiCard, /valueState="missing"/, 'the prop doc names the audit ref');
    assert.match(kpiCard, /missing = false/, 'the prop exists');
    assert.match(kpiCard, /kpi__value\$\{missing \? ' kpi__value--missing' : ''\}/, 'it adds the one modifier');
    assert.match(kpiCard, /'data-value-missing': 'true'/, 'and marks the state for fixtures');
    assert.doesNotMatch(kpiCard, /valueState,/, 'no second prop was added beside it');
    assert.match(code(kpiCss), /\.kpi \.kpi__value\.kpi__value--missing \{[^}]*color: var\(--color-text-muted\)/,
        'the modifier is muted');
    assert.match(code(kpiCss), /\.kpi \.kpi__value\.kpi__value--missing \{[^}]*font-size: var\(--fs-md\)/,
        'and drops from the display size to body size');
    /* Every card on the dashboard passes it, so no reason reads as a figure.
       DESIGN-R2-G1-FU5 moved the FTD card out to DashboardParts' shared
       FtdKpiCard, so one of them is counted there instead — with the same
       rule, NOT_A_FIGURE.includes(value). */
    /* OB-26 (owner batch 13): the four Kitty cards moved with KittyMtd into the
       shared DashboardParts, which the page mounts, so the count spans the page
       AND the shared parts it renders - the rule itself is unchanged: every
       KpiCard either page shows passes `missing`. */
    const parts = read('src/components/sales/DashboardParts.jsx');
    const partsJsx = jsx(parts);
    const pageCards = (dashboardJsx.match(/<KpiCard/g) || []).length;
    const sharedCards = (partsJsx.match(/<KpiCard/g) || []).length;
    const cards = pageCards + sharedCards;
    assert.ok(cards >= 10, `the dashboard shows ${cards} KPI cards`);
    assert.equal((dashboardJsx.match(/missing=\{/g) || []).length, pageCards, 'every one on the page passes `missing`');
    assert.equal((partsJsx.match(/missing=\{/g) || []).length, sharedCards, 'and so does every shared one');
    assert.match(parts, /missing=\{NOT_A_FIGURE\.includes\(value\)\}/, 'and so does the shared FTD card');
    assert.doesNotMatch(dashboardJsx, /const FtdCard = /, 'the page keeps no second FTD card');
    assert.match(dashboard, /const MISSING_VALUES = new Set\(\['No data', 'No observed sales', 'Not available'/,
        'the reasons the audit lists are the ones the page treats as missing');
});

/* ── D-Main-Dashboard-desktop-1-19 / -mobile-39-17 (owner answer) ───────── */

test('desktop-1-19 / mobile-39-17: MTD stays live through today, and says so', () => {
    /* Owner answer, 19-Sep-2026: MTD is NOT switched to complete days only. */
    assert.match(dashboard, /const mtdRange = reportingRange\('mtd', todayYmd\);/, 'MTD runs to today');
    assert.doesNotMatch(dashboard, /ftdDefaultDate\(today/, 'no complete-days-only window was introduced');
    assert.match(dashboardJsx, /data-mtd-live="true"/, 'the MTD card carries the live chip');
    assert.match(dashboardJsx, /\{todaySyncedAt \? `Includes today till \$\{todaySyncedAt\}` : 'Includes today so far'\}/,
        'labelled "Includes today till HH:MM", as the owner asked');
    /* The chip is the ice provenance tone, not a warning. */
    const chip = /const StatusChip = \(\{ tone = '([a-z]+)'/.exec(dashboard);
    assert.equal(chip?.[1], 'provenance', 'the status chip defaults to the ice provenance tone');
    /* The shared default the filters read is untouched, so Today / FTD and every
       other reporting page keep their windows. */
    assert.match(salesReporting, /case 'mtd':\s*\n?\s*return \{ from: [^\n]*, to: today \};|'mtd'/,
        'reportingRange still has its own mtd case');
    assert.doesNotMatch(salesReporting, /Complete days only/, 'no complete-days-only default was added to the shared util');
});
