/* DESIGN-R3-G1: approved-canvas deviations fixed on the Main Dashboard, round 3.
 * Reads source files only — no browser, no server, nothing written to disk:
 *   node --test web/test/design-r3-g1.test.mjs
 *
 * Items covered (design-qa audit refs):
 *  - D-Main-Dashboard-desktop-1-7 / -mobile-39-14  the showroom search and sort
 *    bar is no longer sticky over the rows (performance variant and phones) and
 *    sits on a Pearl token, never the old warm cream.
 *  - D-Main-Dashboard-desktop-1-10  the filter card: one row for Apply, an
 *    icon-only Refresh and Export; an ice-blue as-of chip that can name today's
 *    feed; the applied line with its preset name and the authorized count.
 *  - D-Main-Dashboard-mobile-39-11  ONE coverage warning note in place of two
 *    overlapping chips, and the phone showroom card states "not counted as
 *    zero" visibly.
 *    PREMISE UPDATED 21-Sep-2026, owner-approved behaviour change: this file
 *    used to assert that the note named the TARGET MONTH and the missing
 *    showroom CODES. OWNER_DECISIONS_2026-09-14.md batch 10 (the eleven small
 *    visual choices, which answer DESIGN-R3-G1-FU8) overruled that: "the
 *    coverage note speaks for the applied filter window". The note now counts
 *    the pulse's applied-range coverage and names that window; it states the
 *    gap as a COUNT, because the applied-range payload carries no per-showroom
 *    rows (salesInsights.service.js reportCoverage) and naming target-month
 *    codes beside applied-range counts is the very mixing the old design
 *    avoided. The assertions below were rewritten to the new premise, not
 *    weakened: each still pins where the figures come from and which window
 *    is named.
 *  - D-Main-Dashboard-mobile-39-9  a KPI headline that is a reason, not a
 *    figure, reads as quiet muted text (KpiCard `missing`).
 *  - D-Main-Dashboard-mobile-39-6  one Kitty card on phones, with the source
 *    fields behind the disclosure.
 *  - D-Main-Dashboard-mobile-39-5  owner Option A: the target heads stay sale /
 *    diamond / antique / kitty; Gold plain and Others are actuals only.
 *  - D-Main-Dashboard-desktop-1-20 owner answer: Business Insights stays below
 *    Showroom performance for admin and above, as one KpiCard strip with the
 *    trend below and one footnote.
 *  - D-Main-Dashboard-mobile-39-18  a loading reporting range reads the applied
 *    dates, not "Reporting range unavailable".
 *  - D-Main-Dashboard-mobile-39-19  no bare inline link as an empty-state
 *    action on the dashboard.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
/** Every page under src/pages that renders `component`, repo-relative to web/. */
const pagesUsing = (component) => {
    const root = new URL('../src/pages/', import.meta.url);
    const walk = (dir) => fs.readdirSync(new URL(dir, root), { withFileTypes: true }).flatMap((entry) => (
        entry.isDirectory() ? walk(`${dir}${entry.name}/`)
            : entry.name.endsWith('.jsx') && read(`src/pages/${dir}${entry.name}`).includes(`<${component}`)
                ? [`src/pages/${dir}${entry.name}`] : []
    ));
    return walk('');
};
const readRepo = (file) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const jsx = (src) => src.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
/** Declarations of every rule whose selector list is exactly `selector`. */
const rules = (css, selector) => {
    const found = [...code(css).matchAll(new RegExp(`(?:^|[}\\n])\\s*${escape(selector)}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]);
    assert.ok(found.length, `rule ${selector} exists`);
    return found.join('\n');
};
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

const shared = read('src/components/shared/shared.css');
const kpiCss = read('src/components/shared/kpi.css');
const kpiCard = read('src/components/shared/KpiCard.jsx');
const dashboardCss = read('src/styles/dashboard.css');
const dashboard = jsx(read('src/pages/Dashboard.jsx'));
const filters = jsx(read('src/components/sales/SalesReportingFilters.jsx'));
const filtersCss = read('src/components/sales/sales-reporting-filters.css');
const table = jsx(read('src/components/sales/ShowroomTargetTable.jsx'));
const targetsService = readRepo('backend/src/services/targets.service.js');

/* ── D-Main-Dashboard-desktop-1-7 / -mobile-39-14 ───────────────────────── */

test('desktop-1-7 / mobile-39-14: the toolbar is on a theme token, never the warm cream', () => {
    for (const [name, css] of [['shared.css', shared], ['dashboard.css', dashboardCss], ['sales-reporting-filters.css', filtersCss]]) {
        assert.doesNotMatch(css, /rgba\(\s*255,\s*250,\s*240/, `${name} has no hard-coded warm cream`);
    }
    assert.match(rules(shared, '.entity-toolbar'), /background:\s*var\(--glass-fill-strong\)/);
});

test('desktop-1-7: the performance toolbar does not stick over the rows', () => {
    assert.match(table, /className=\{`showroom-target-toolbar\$\{performance \? ' showroom-target-toolbar--performance' : ''\}`\}/);
    const staticRule = rules(dashboardCss, '.showroom-target-toolbar--performance.entity-toolbar,\n.showroom-target-table--performance .showroom-target-toolbar.entity-toolbar');
    assert.match(staticRule, /position:\s*static/);
    assert.match(staticRule, /background:\s*var\(--color-surface\)/);
    assert.match(staticRule, /box-shadow:\s*none/);
});

test('mobile-39-14: phones get a static one-row toolbar', () => {
    const phone = media(dashboardCss, '(max-width: 767px)');
    const toolbar = rules(phone, '.showroom-target-table .showroom-target-toolbar.entity-toolbar');
    assert.match(toolbar, /position:\s*static/);
    assert.match(toolbar, /flex-wrap:\s*nowrap/, 'search and sort share one row');
    assert.match(toolbar, /background:\s*var\(--color-surface\)/);
    assert.match(rules(phone, '.showroom-target-table .showroom-target-toolbar .entity-toolbar__search'), /flex:\s*1 1 auto/);
    const actions = rules(phone, '.showroom-target-table .showroom-target-toolbar .entity-toolbar__actions');
    assert.match(actions, /flex:\s*0 1 45%/, 'the sort stays compact beside the search');
    assert.match(actions, /margin-left:\s*var\(--space-0\)/);
});

/* ── D-Main-Dashboard-desktop-1-10 ──────────────────────────────────────── */

test('desktop-1-10: the as-of chip is ice-blue provenance and can name today’s feed', () => {
    assert.match(filters, /todayFeedAt/, 'the filters take a Today feed instant');
    assert.match(filters, /label:\s*`Today’s feed till \$\{feedText\}`/);
    assert.match(filters, /tone:\s*'provenance',\s*label:\s*`Updated \$\{updatedText\}`/);
    assert.doesNotMatch(filters, /tone:\s*'neutral',\s*label:\s*`Updated/, 'the as-of chip is never neutral grey');
});

test('desktop-1-10: the applied line names the preset and the authorized count, only where the page asks', () => {
    assert.match(filters, /const appliedPresetLabel = presets\.find\(item => item\.value === presetOf\(value\)\)/,
        'the summary names the APPLIED preset, not the pending draft');
    /* Gated like the card surface: the five other reporting pages that share
       this component keep their dates-only applied line. */
    assert.match(filters, /appliedPreset = false/, 'pages opt into the preset name and the count');
    assert.match(filters, /Applied: \{appliedPreset && `\$\{appliedPresetLabel\} · `\}\{prettyDate\(value\.from\)\} – \{prettyDate\(value\.to\)\} · IST · \{appliedShowrooms\}/);
    assert.match(filters, /const authorizedCount = appliedPreset && showrooms\.length > 0 \? showrooms\.length : null/);
    assert.match(filters, /\$\{emptyShowroomsLabel\}\$\{authorizedCount === null \? '' : ` \(\$\{authorizedCount\}\)`\}/);
    assert.match(dashboard, /<SalesReportingFilters card appliedPreset value=\{ftd\.value\}/, 'the dashboard opts in');
    /* No other page opts in, so no other page's copy changed. */
    const consumers = pagesUsing('SalesReportingFilters');
    assert.ok(consumers.length >= 4, `the shared component has other consumers (${consumers.join(', ')})`);
    for (const file of consumers.filter(name => !name.endsWith('Dashboard.jsx'))) {
        assert.doesNotMatch(jsx(read(file)), /appliedPreset/, `${file} keeps the dates-only applied line`);
    }
});

test('desktop-1-10: the filter card is the shared card surface and keeps one row', () => {
    assert.match(filters, /card = false/, 'pages opt into the card surface');
    assert.match(filters, /sales-reporting-filters\$\{card \? ' sales-reporting-filters--card' : ''\}/);
    const card = rules(filtersCss, '.sales-reporting-filters--card');
    assert.match(card, /background:\s*var\(--color-surface\)/);
    assert.match(card, /border:\s*var\(--app-border-width\) solid var\(--color-border\)/);
    assert.match(card, /border-radius:\s*var\(--r-card\)/);
    const wide = media(filtersCss, '(min-width: 1025px)');
    assert.match(rules(wide, '.sales-reporting-filters--card .app-filter-bar.app-filter-bar--aligned > .app-filter-bar__desktop'),
        /grid-template-columns:\s*minmax\(0, 1fr\) max-content/);
    const iconAction = rules(filtersCss, '.sales-reporting-filters__icon-action.app-button');
    assert.match(iconAction, /min-width:\s*var\(--touch-target\)/);
});

test('desktop-1-10: the dashboard renders the card with an icon-only Refresh beside Apply', () => {
    assert.match(dashboard, /<SalesReportingFilters card appliedPreset value=\{ftd\.value\}/);
    assert.match(dashboard, /todayFeedAt=\{today\?\.branchFreshness\?\.lastSyncAt \?\? today\?\.freshness\?\.lastSyncAt \?\? null\}/);
    const refresh = /<AppButton[^>]*className="sales-reporting-filters__icon-action"[\s\S]*?loading=\{manualRefresh\} \/>/.exec(dashboard);
    assert.ok(refresh, 'Refresh is an icon-only AppButton');
    assert.match(refresh[0], /aria-label="Refresh figures"/);
    assert.doesNotMatch(refresh[0], />Refresh</, 'no visible label beside the icon');
});

/* ── D-Main-Dashboard-mobile-39-11 ──────────────────────────────────────── */

test('mobile-39-11: one coverage note replaces the two overlapping chips', () => {
    assert.doesNotMatch(dashboard, /key: 'coverage'/, 'the coverage status chip is gone');
    /* Owner decision, batch 10: the note names the APPLIED FILTER WINDOW. */
    assert.match(dashboard, /open showroom\$\{eligible === 1 \? '' : 's'\} sent sales in \$\{appliedWindowText\}\./,
        'the note names the applied filter window it counts, never the target month');
    assert.doesNotMatch(dashboard, /sent sales in \$\{prettyMonth\(month\)\}/,
        'the overruled target-month wording is gone');
    assert.doesNotMatch(dashboard, /const missingCodes/,
        'target-month showroom codes are no longer borrowed by an applied-range note');
    assert.match(dashboard, /no records and \$\{is\} not counted as zero\./);
    assert.match(dashboard, /className="dbx-note--warn" role="status" data-coverage-note="missing"/);
    const note = rules(dashboardCss, '.dbx-note--warn');
    assert.match(note, /border:\s*var\(--app-border-width\) solid var\(--color-warning\)/);
    assert.match(note, /background:\s*var\(--color-warning-soft\)/);
    assert.match(note, /color:\s*var\(--color-warning\)/);
});

test('mobile-39-11: the note’s counts and its window come from ONE read', () => {
    /* Owner decision, batch 10: both the counts and the window named must come
       from the APPLIED-RANGE pulse read. The target-month coverage is not read
       here at all, so the sentence can never mix two windows. */
    const note = /const coverageNote = useMemo\(\(\) => \{([\s\S]*?)\n    \}, \[([^\]]*)\]\);/.exec(dashboard);
    assert.ok(note, 'coverageNote is built in one memo');
    assert.match(dashboard, /const coverage = pulse\?\.thisMtd\?\.coverage;/);
    assert.doesNotMatch(note[1], /targetCoverage/, 'the target-month coverage is not read here');
    assert.doesNotMatch(note[1], /prettyMonth/, 'the target month is not named here');
    assert.match(note[1], /coverage\?\.showrooms, coverage\?\.observedShowrooms/);
    assert.match(note[1], /coverage\?\.registeredShowrooms, coverage\?\.notOpenShowrooms/);
    assert.match(note[1], /const eligible = selected - registered - notOpen;/);
    assert.match(note[1], /const gap = eligible - observed;/);
    assert.match(note[1], /showroom\$\{gap === 1 \? '' : 's'\} \$\{has\} no records/,
        'the gap is stated as a count, because the applied-range read carries no showroom codes');
    assert.match(note[2], /coverage/);
    assert.match(note[2], /appliedWindowText/, 'the memo re-runs when the applied window changes');
    /* The window named is the server's echo of the range it measured, falling
       back to the applied dates while that read is in flight — never the
       failure copy, so the note can always name its own window. */
    assert.match(dashboard, /const appliedWindowText = `\$\{rangeLabel\(reportedWindow\?\.from && !windowUnavailable \? reportedWindow : filters\)\} · IST`;/);
    /* The note and the chip now count the same window, so the chip is dropped
       exactly when the note is there, and kept whenever it is not. */
    assert.match(dashboard, /const noteCoversAppliedRange = Boolean\(coverageNote\);/);
    assert.match(dashboard, /syncGapChip=\{!noteCoversAppliedRange\}/);
});

test('mobile-39-11: the filters can drop the sync-gap chip on request', () => {
    assert.match(filters, /const freshnessChips = \(freshness, syncGap = true\)/);
    assert.match(filters, /if \(syncGap && eligible !== null && synced !== null && synced < eligible\)/);
    assert.match(filters, /freshnessChips\(freshness, syncGapChip\)/);
});

test('mobile-39-11: the phone showroom card states "not counted as zero" visibly', () => {
    assert.match(table, /missing && <span className="showroom-target-card__note" data-coverage-note="missing">No actual records · not counted as zero<\/span>/);
    assert.match(table, /value: missing \? <Excluded \/> : <Achievement head=\{sale\} \/>/, 'Achv. still reads Excluded for a missing showroom');
    assert.match(rules(dashboardCss, '.showroom-target-card__note'), /color:\s*var\(--color-warning\)/);
});

/* ── D-Main-Dashboard-mobile-39-9 ───────────────────────────────────────── */

test('mobile-39-9: a missing KPI value is quiet muted text, not a 35px figure', () => {
    assert.match(kpiCard, /missing = false/);
    assert.match(kpiCard, /className=\{`kpi__value\$\{missing \? ' kpi__value--missing' : ''\}`\}/);
    /* (0,3,0): it must outrank `.kpi--compact .kpi__value` (font-size) and
       `.kpi--value-danger/-muted .kpi__value` (colour), which a caller can
       combine with a missing headline on the same card. */
    const rule = rules(kpiCss, '.kpi .kpi__value.kpi__value--missing');
    assert.doesNotMatch(code(kpiCss), /(^|[}\n])\s*\.kpi__value--missing\s*\{/, 'no low-specificity duplicate is left behind');
    assert.match(rule, /font-size:\s*var\(--fs-md\)/);
    assert.match(rule, /font-weight:\s*var\(--font-weight-body\)/);
    assert.match(rule, /color:\s*var\(--color-text-muted\)/);
});

test('mobile-39-9: the dashboard marks every non-figure headline as missing', () => {
    assert.match(dashboard, /const MISSING_VALUES = new Set\(\['No data', 'No observed sales', 'Not available'/);
    for (const value of ['No data', 'No observed sales', 'Not available', 'Source not configured']) {
        assert.match(dashboard, new RegExp(escape(`'${value}'`)), `${value} is a known missing value`);
    }
    assert.match(dashboard, /value=\{todayValue\} missing=\{isMissingValue\(todayValue\)\}/);
    assert.match(dashboard, /value=\{mtdValue\} missing=\{isMissingValue\(mtdValue\)\}/);
    /* DESIGN-R2-G1-FU5 deleted the Main Dashboard's local copy of the FTD
       card; the page now mounts DashboardParts' shared FtdKpiCard, whose
       equivalent rule is NOT_A_FIGURE.includes(value). Same rule, one
       component. */
    const parts = fs.readFileSync(new URL('../src/components/sales/DashboardParts.jsx', import.meta.url), 'utf8');
    assert.match(parts, /missing=\{NOT_A_FIGURE\.includes\(value\)\}/, 'the FTD card too');
    assert.match(parts, /const NOT_A_FIGURE = \['No data', 'No observed sales', 'Not available'\]/,
        'and it treats the same three reasons as missing');
    assert.doesNotMatch(dashboard, /const FtdCard = /, 'no second FTD card survives on the page');
    /* OB-26 (owner batch 13): the Kitty cards are now the SHARED KittyMtd in
       DashboardParts, mounted by both dashboards, so the same two assertions
       are made where the markup now lives. The shared module's own guard is
       isKnown() (toPaise-based), the same "unknown, never zero" rule. */
    assert.match(parts, /missing=\{!isKnown\(summary\?\.grossNewValue\)\}/, 'the Kitty headline too');
    assert.match(parts, /missing=\{!linkedAvailable\}/);
});

/* ── D-Main-Dashboard-mobile-39-6 ───────────────────────────────────────── */

test('mobile-39-6: phones get ONE Kitty card, source fields behind the disclosure', () => {
    /* OB-26 (owner batch 13): KittyMtd was lifted out of Dashboard.jsx into the
       shared DashboardParts so the Main and the Sales dashboard mount ONE
       implementation. Every assertion below is unchanged in substance; it is
       made against the file that now holds the markup. */
    const parts = fs.readFileSync(new URL('../src/components/sales/DashboardParts.jsx', import.meta.url), 'utf8');
    const kittyMtd = /export const KittyMtd = [\s\S]*?\n\};/.exec(parts);
    assert.ok(kittyMtd, 'KittyMtd lives in DashboardParts');
    assert.match(parts, /export const KittyMtd = \(\{ targets, kittyHead, compact = false \}\)/);
    assert.match(dashboard, /<KittyMtd targets=\{tva\} kittyHead=\{kittySummary\} compact=\{compact\} \/>/);
    const salesDashboard = fs.readFileSync(new URL('../src/pages/sales/SalesDashboard.jsx', import.meta.url), 'utf8');
    assert.match(salesDashboard, /<KittyMtd targets=\{targets\} kittyHead=\{kittyHead\} compact=\{compact\} \/>/,
        'and the Sales Dashboard mounts the same component');
    const compactBlock = /if \(compact\) \{([\s\S]*?)\n    \}/.exec(kittyMtd[0]);
    assert.ok(compactBlock, 'KittyMtd has a compact branch');
    /* No data-kitty prop here: MobileDataCard takes no ...rest, so it would
       never reach the DOM; the class is the selector. */
    assert.match(compactBlock[1], /<MobileDataCard className="dbx-kitty-card"\n/);
    assert.doesNotMatch(parts, /<MobileDataCard[^>]*\sdata-/, 'a data attribute on MobileDataCard would be dropped');
    assert.match(compactBlock[1], /dbx-kitty-card__value/, 'the gross new value is the card headline');
    assert.match(compactBlock[1], /<HeadTarget state="ready" summary=\{kittyHead\} configured=\{configured\} suffix=" base-tier target" \/>/);
    for (const label of ['New accounts opened', 'Collection · collection_value', 'Showrooms with Kitty records']) {
        assert.match(compactBlock[1], new RegExp(escape(label)), `${label} stays on the card`);
    }
    /* Redeemed Kitty value is already inside invoice sales, so the phone card
       carries that provenance with the figure (the desktop card says it in its
       sub-line); a phone reader must never be able to add it to Total Sales. */
    assert.match(parts, /const linkedNote = \[\.\.\.\(isCount\(linked\?\.bills\) \? \[plural\(linked\.bills, 'bill'\)\] : \[\]\), 'already counted in invoice sales'\]\.join\(' · '\);/);
    assert.match(compactBlock[1], /value: linkedAvailable\s*\n\s*\? <span title=\{moneyTitle\(linked\.value\)\}>\{`\$\{moneyText\(linked\.value\)\} · \$\{linkedNote\}`\}<\/span>\s*\n\s*: linkedValue/);
    assert.match(kittyMtd[0], /sub=\{linkedAvailable \? linkedNote : undefined\}/, 'the desktop card says the same thing');
    /* Owner answer for D-Main-Dashboard-mobile-39-7: the redeemed meaning is
       stated only when the API says the source is available, so an unavailable
       source carries no sub-line asserting it. */
    assert.doesNotMatch(parts, /Kitty value redeemed into invoices/);
    assert.match(kittyMtd[0], /'More Kitty fields'/, 'the disclosure names the extra Kitty fields on a phone');
    assert.match(kittyMtd[0], /\.\.\.\(compact \? \[\] : \[\{ key: 'showrooms'/, 'the showroom count is not repeated in the disclosure');
    /* No Kitty card in the phone head strip: the Kitty section holds it. */
    const heads = /export const SALES_HEADS = \[([\s\S]*?)\];/.exec(parts);
    assert.ok(heads, 'SALES_HEADS exists');
    assert.doesNotMatch(heads[1], /kitty/i, 'the head strip has no Kitty card');
    const value = rules(dashboardCss, '.dbx-kitty-card__value');
    assert.match(value, /font-size:\s*var\(--fs-2xl\)/);
    assert.match(rules(dashboardCss, '.dbx-kitty-card__value.is-missing'), /color:\s*var\(--color-text-muted\)/);
});

/* ── D-Main-Dashboard-mobile-39-5 (owner Option A) ──────────────────────── */

test('mobile-39-5: the target heads are unchanged; Gold plain and Others are actuals only', () => {
    assert.match(targetsService, /export const STAFF_HEADS\s+= \['sale', 'diamond', 'antique', 'kitty'\];/);
    const targetHeads = /export const TARGET_HEADS = \[([\s\S]*?)\];/.exec(table);
    assert.ok(targetHeads, 'TARGET_HEADS exists');
    assert.deepEqual([...targetHeads[1].matchAll(/slug: '([a-z_]+)'/g)].map((m) => m[1]), ['sale', 'diamond', 'antique', 'kitty']);
    /* OB-26: SALES_HEADS moved with the shared grid into DashboardParts. */
    const parts = fs.readFileSync(new URL('../src/components/sales/DashboardParts.jsx', import.meta.url), 'utf8');
    const heads = /export const SALES_HEADS = \[([\s\S]*?)\];/.exec(parts)[1];
    for (const slug of ['gold-plain', 'others']) {
        const row = new RegExp(`slug: '${slug}'[^\\n]*head: null`).test(heads);
        assert.ok(row, `${slug} has no target head`);
    }
    assert.match(heads, /slug: 'diamond-jewellery'[^\n]*head: 'diamond'/);
    assert.match(heads, /slug: 'pjws'[^\n]*head: 'antique'/);
    assert.match(parts, /'Gold plain and Others have no target head'/);
    /* The expanded showroom reads the same way: no invented head targets. */
    assert.match(table, /\{ key: 'gold_plain', label: 'Gold plain', actual: row\.buckets\.gold_plain, head: null \}/);
    assert.match(table, /\{ key: 'others', label: 'Others', actual: row\.buckets\.others, head: null \}/);
});

/* ── D-Main-Dashboard-desktop-1-20 (owner answer) ───────────────────────── */

test('desktop-1-20: Business Insights stays, admin-only, as one KpiCard strip with one footnote', () => {
    const section = /\{isAdmin && \(\s*<SectionCard id="dbx-insights"([\s\S]*?)\n                    \)\}/.exec(dashboard);
    assert.ok(section, 'the admin-only Business Insights section is still below Showroom performance');
    assert.ok(dashboard.indexOf('id="dbx-showrooms"') < dashboard.indexOf('id="dbx-insights"'), 'it sits below Showroom performance');
    const body = section[1];
    for (const insight of ['shortfall', 'returns', 'old-gold', 'conversion']) {
        assert.match(body, new RegExp(`data-insight="${insight}"`), `${insight} is a KpiCard in the strip`);
    }
    assert.equal((body.match(/<KpiCard /g) || []).length, 4, 'four KpiCards, one per figure');
    assert.doesNotMatch(body, /<MobileDataCard/, 'the four figures are KpiCards now');
    assert.match(body, /label="Target shortfall and run-rate"/);
    assert.match(body, /label="Return ratio"/);
    assert.match(body, /label="Old gold received"/);
    assert.match(body, /label="Customer ID conversion"/);
    assert.ok(body.indexOf('dbx-insights__trend') < body.indexOf('dbx-insights__note'), 'the trend sits above the one footnote');
    assert.equal((body.match(/className="dbx-report-note dbx-insights__note"/g) || []).length, 1, 'exactly one footnote');
    /* Every figure still fails on its own and never reads as zero. */
    assert.match(body, /loading=\{tvaQ\.loading\}/);
    assert.match(body, /loading=\{pulseQ\.loading\}/);
    /* OB-21 (owner batch 10): the two founder figures moved to their own
       /sales/founder-insights read, so they load and fail with founderQ while
       the 13-month trend beside them still loads and fails with trendQ. Each
       figure ALSO still fails on its own savepoint server-side. */
    assert.match(body, /loading=\{founderQ\.loading\}/);
    assert.match(body, /\{trendQ\.loading \? <SkeletonLines/, 'the trend keeps its own loading state');
    assert.match(body, /title="The founder figures could not load\."/, 'and the founder read owns its failure');
    assert.match(body, /retryLabel="Retry founder figures"/);
    assert.match(body, /retryLabel="Retry trend"/, 'beside the trend own retry');
    assert.match(dashboard, /const returnsLines = pulseQ\.error \? \['Sales could not load'\]/);
    assert.match(dashboard, /'Return value, gross value and lines: No observed sales'/);
    const footnote = /const insightsFootnote = \[([\s\S]*?)\]\.join/.exec(dashboard);
    assert.ok(footnote, 'the footnote is built once');
    for (const part of ['Target shortfall = base-tier target', 'Return ratio = return value ÷ gross sale value',
        'never counted as sales', 'Customer ID conversion counts customer IDs', 'a gap, never zero']) {
        assert.match(footnote[1], new RegExp(escape(part)), `the footnote states: ${part}`);
    }
});

/* ── D-Main-Dashboard-mobile-39-18 ──────────────────────────────────────── */

test('mobile-39-18: a loading reporting range reads the applied dates', () => {
    assert.match(dashboard, /const windowUnavailable = reportedWindow\?\.available === false;/);
    /* 21-Sep-2026: the two identical arms were named `appliedWindowText` so
       the coverage note (owner decision, batch 10) can quote the same window
       without ever quoting the failure copy. Same three branches, same
       behaviour; the assertion follows the rename. */
    assert.match(dashboard, /const appliedWindowText = `\$\{rangeLabel\(reportedWindow\?\.from && !windowUnavailable \? reportedWindow : filters\)\} · IST`;/);
    assert.match(dashboard, /const monthRange = reportedWindow\?\.from && !windowUnavailable \? appliedWindowText\s*\n\s*: filterError \|\| pulseQ\.error \|\| windowUnavailable \? 'Reporting range unavailable'\s*\n\s*: appliedWindowText;/);
    assert.match(dashboard, /const mtdRangeText = mtdWindow\?\.from && mtdWindow\?\.available !== false \? `\$\{rangeLabel\(mtdWindow\)\} · IST`/);
    assert.equal((dashboard.match(/'Reporting range unavailable'/g) || []).length, 2, 'only the two failure branches say unavailable');
});

/* ── D-Main-Dashboard-mobile-39-19 ──────────────────────────────────────── */

test('mobile-39-19: no bare inline link as a dashboard action', () => {
    const links = [...dashboard.matchAll(/<Link\b[\s\S]*?>/g)].map((match) => match[0]);
    /* The quick-access grid that held the last <Link> was removed on the
       owner's 20-Sep answer (OWNER_DECISIONS_2026-09-14.md:169), so the page
       has no <Link> at all now. */
    assert.equal(links.length, 0, 'the quick-access grid is gone (owner decision, 20-Sep)');
    assert.doesNotMatch(dashboard, /Set Targets/, 'no inline Set Targets link under the 44px target');
    assert.doesNotMatch(dashboard, /emptyAction=\{<Link/, 'an empty-state action is never a bare link');
});
