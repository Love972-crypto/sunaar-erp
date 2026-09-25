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
const dashboardCss = read('src/anvatrix/dashboard-parts-bridge.css');
const filtersCss = read('src/anvatrix/sales-reporting-bridge.css');
const kpiCard = read('src/components/shared/KpiCard.jsx');
const kpiCss = read('src/anvatrix/kpi-bridge.css');
const salesReporting = read('src/utils/salesReporting.js');

/* ── D-Main-Dashboard-desktop-1-14 ──────────────────────────────────────── */

test('desktop-1-14: no greeting strip before the first figure', () => {
    assert.doesNotMatch(dashboardJsx, /dbx-greet/, 'the .dbx-greet block is gone from the page');
    assert.doesNotMatch(dashboardJsx, /Hello, \{/, 'no "Hello, <name>" line');
    assert.doesNotMatch(dashboardJsx, /Reports Console/, 'no eyebrow naming the console');
    assert.doesNotMatch(dashboardJsx, /ROLE_GREETING/, 'the role tagline table is gone');
    assert.doesNotMatch(code(dashboardCss), /\.dbx-greet/, 'its styles are gone too');
    /* Titles live in Anvatrix PageHeader in the page body — pages must not
       register a chrome-bar title via usePageHeaderSet. */
    assert.doesNotMatch(dashboard, /usePageHeaderSet/, 'the page does not set a shell chrome title');
    assert.match(dashboardJsx, /<PageHeader[\s\S]*?title="Home"/, 'the page title is Anvatrix PageHeader');
    /* Surface roots the page; PageHeader then the period filters. */
    const container = dashboardJsx.indexOf('<Surface');
    assert.ok(container >= 0, 'the page Surface is there');
    const head = dashboardJsx.indexOf('<PageHeader', container);
    /* Ported: the dashboard's period filters are now the Anvatrix <Tools>
       toolbar (it no longer mounts SalesReportingFilters). Restored to the
       58668d4 strictness: the filters are the FIRST thing after the page
       title — nothing (no greeting, no strip) sits between them. */
    const filters = dashboardJsx.search(/<(?:SalesReportingFilters|FieldGrid|Tools)\b/);
    assert.ok(head >= 0 && filters > head, 'PageHeader precedes the filter fields');
    const between = dashboardJsx.slice(head, filters);
    const tags = [...between.matchAll(/<([A-Za-z][\w.]*)/g)].map((match) => match[1]);
    assert.equal(tags[0], 'PageHeader');
    assert.deepEqual(tags.filter((tag) => tag !== 'PageHeader' && tag !== 'Button'), [],
        'nothing renders between the page title (and its own action buttons) and the filters');
    assert.equal(tags.filter((tag) => tag === 'PageHeader').length, 1);
    assert.match(between, /\/>\s*$/, 'the PageHeader closes right before the filters');
});

test('desktop-1-14: the two long page notes are not paragraphs in the flow', () => {
    assert.match(dashboard, /const coverageNote = useMemo/, 'coverage is built once');
    assert.match(dashboardJsx, /coverageNote \? <Banner title="Coverage" body=\{coverageNote\} \/>/,
        'coverage renders as a Banner, not a loose paragraph');
    assert.match(dashboardJsx, /id="dbx-about"/, 'the about panel exists');
    assert.match(dashboardJsx, /Today and MTD are fixed to today in India/, 'the definitions live in the about copy');
    assert.equal((dashboardJsx.match(/Today and MTD are fixed to today in India/g) || []).length, 1,
        'the copy is not repeated outside the panel');
});

test('desktop-1-14: both halves of the coverage note come from one read', () => {
    assert.match(dashboard, /const coverageNote = useMemo/, 'coverageNote is built once from the pulse coverage');
    assert.match(dashboard, /coverage\?\.showrooms|coverage\.showrooms/);
    assert.match(dashboard, /observedShowrooms/);
    assert.match(dashboard, /registeredShowrooms/);
    assert.match(dashboard, /notOpenShowrooms/);
    assert.match(dashboard, /periodCaption/);
    assert.doesNotMatch(dashboard, /const targetCoverage\b/, 'the target-month coverage block is gone');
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

test('mobile-39-16: "About these figures" is a disclosure that starts closed', () => {
    assert.match(dashboard, /const \[aboutOpen, setAboutOpen\] = useState\(false\)/, 'it starts closed');
    assert.match(dashboardJsx, /label=\{aboutOpen \? 'Hide about these figures' : 'About these figures'\}/);
    assert.match(dashboardJsx, /<p id="dbx-about" className="ax-section-sub">/,
        'the panel uses Anvatrix section sub copy when open');
    assert.match(code(dashboardCss), /\.dbx-about \{[^}]*display: grid/);
    assert.match(code(dashboardCss), /\.dbx-about\[hidden\] \{ display: none; \}/);
});

test('mobile-39-16: Refresh and Export live in PageHeader with visible labels', () => {
    assert.match(dashboardJsx, /label=\{manualRefresh \? 'Refreshing…' : 'Refresh'\}/, 'Refresh keeps its name');
    assert.match(dashboardJsx, /label="Export XLSX"/, 'Export keeps its name');
    assert.match(dashboardJsx, /primary=\{<Button label="Export XLSX"/, 'Export is the PageHeader primary');
    assert.match(dashboardJsx, /secondary=\{<Button label=\{manualRefresh/, 'Refresh is the PageHeader secondary');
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

test('mobile-39-20: one failed target read shows one Banner', () => {
    assert.match(dashboardJsx, /title="Targets could not load"/, 'one Targets could not load Banner');
    assert.equal((dashboardJsx.match(/title="Targets could not load"/g) || []).length, 1);
    assert.doesNotMatch(dashboardJsx, /Kitty figures could not load/, 'no second panel for Kitty');
    assert.doesNotMatch(dashboardJsx, /Showroom targets could not load/, 'no third panel for the showrooms');
    assert.match(dashboardJsx, /id="dbx-kitty"/, 'Kitty section remains');
    assert.match(dashboardJsx, /id="dbx-showrooms"/, 'Showroom section remains');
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
    const shared = code(read('src/anvatrix/section-card-bridge.css'));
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
    assert.match(kpiCard, /valueState="missing"/, 'the prop doc names the audit ref');
    assert.match(kpiCard, /missing = false/, 'the prop exists');
    assert.match(kpiCard, /kpi__value\$\{missing \? ' kpi__value--missing' : ''\}/, 'it adds the one modifier');
    assert.match(kpiCard, /'data-value-missing': 'true'/, 'and marks the state for fixtures');
    assert.match(code(kpiCss), /\.kpi \.kpi__value\.kpi__value--missing \{[^}]*color: var\(--ink-muted\)/,
        'the modifier is muted (Anvatrix --ink-muted)');
    assert.match(code(kpiCss), /\.kpi \.kpi__value\.kpi__value--missing \{[^}]*font-size: var\(--fs-md\)/,
        'and drops from the display size to body size');
    const pageStats = (dashboardJsx.match(/<Stat/g) || []).length;
    assert.ok(pageStats >= 8, 'the dashboard shows Stat cards');
    assert.equal((dashboardJsx.match(/missing=\{/g) || []).length, pageStats, 'every Stat on the page passes missing');
    assert.match(dashboardJsx, /moneyOrMissing|MISSING\.noData/, 'reasons are words, not figures');
});

test('desktop-1-19 / mobile-39-17: MTD stays live through today, and says so', () => {
    assert.match(dashboard, /const mtdRange = reportingRange\('mtd', todayYmd\);/, 'MTD runs to today');
    assert.match(dashboardJsx, /Includes today till \$\{todaySyncedAt\}/, 'labelled Includes today till HH:MM');
    assert.match(dashboardJsx, /Includes today so far/, 'fallback label when sync time unknown');
    assert.match(salesReporting, /['"]mtd['"]/, 'reportingRange still has its own mtd case');
    assert.doesNotMatch(salesReporting, /Complete days only/, 'no complete-days-only default was added to the shared util');
});
