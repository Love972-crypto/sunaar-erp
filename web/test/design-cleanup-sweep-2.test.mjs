/* CLEANUP-SWEEP session 2: the D-tokens-18 accent sweep that was routed as
 * seven separate follow-ups but is one rule, plus the shared-component homes
 * three page stylesheets were still borrowing. Reads source files only;
 * nothing is written and no server or browser starts.
 *   node --test web/test/design-cleanup-sweep-2.test.mjs
 *
 * Items proved here:
 *   D-tokens-18 (DESIGN-R2-G5-FU1..FU7)  one gold rule token: a hairline rule,
 *                                  border or marker is --color-accent-hover,
 *                                  gold TEXT is --color-accent-active, and bare
 *                                  --color-accent is left for action fills.
 *   DESIGN-R1-G5-FU2               the selected SelectableKpi recipe (ice fill,
 *                                  ink bar) lives once, in the shared kpi.css,
 *                                  and the .vnx override is deleted.
 *   DESIGN-R2-G1-FU7               the AppDataTable head-expand geometry is in
 *                                  shared.css, not dashboard.css.
 *   DESIGN-R2-G1-FU8               .kpi__head wrapping and .kpi__status
 *                                  end-alignment are generic, not .dbx-scoped.
 *   DESIGN-R3-G1-FU1 / R4-G1-FU3   FtdKpiCard and the shared head grid guard
 *                                  their missing figures (TargetHeadKpi was
 *                                  deleted by OB-26 step 3),
 *                                  so a reason never renders at figure size.
 *   CLEANUP-R2-G3-FU3              a non-figure headline wraps between words.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
/** CSS with comments stripped, so a token named in prose never passes a test. */
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
/** JSX with both comment forms stripped, for the same reason. */
const jsx = (src) => src.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
const allRules = (css, selector) => [...code(css).matchAll(new RegExp(`(?:^|[}\\n])\\s*${escape(selector)}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]);
const rules = (css, selector) => {
    const found = allRules(css, selector);
    assert.ok(found.length, `rule ${selector} exists`);
    return found.join('\n');
};

const kpiCss = read('src/components/shared/kpi.css');
const sharedCss = read('src/components/shared/shared.css');
const dashboardCss = read('src/styles/dashboard.css');
const vendorsCss = read('src/styles/vendors-pages.css');
const shellCss = read('src/styles/shell.css');
const globalsCss = read('src/styles/globals.css');
const brandLoaderCss = read('src/components/shared/brand-loader.css');
const targetsPagesCss = read('src/styles/targets-pages.css');
const targetDashboardCss = read('src/pages/targets/TargetDashboard.css');
const dashboardParts = read('src/components/sales/DashboardParts.jsx');

/* ── D-tokens-18: one token for a gold rule ───────────────────────────── */

/* Every stylesheet the seven routed follow-ups named, with the rules each one
   was asked to move off bare --color-accent. Each entry is checked twice: the
   rule now uses --color-accent-hover, and the file keeps no bare accent on a
   rule/marker declaration at all. */
const SWEPT = [
    ['src/styles/targets-pages.css', targetsPagesCss, '.tgx .tva-tierbadge.is-active', /border-color:\s*var\(--color-accent-hover\)/],
    ['src/pages/targets/TargetDashboard.css', targetDashboardCss, '.tgx.tgx--achievement .tva-tierbadge.is-active', /border-color:\s*var\(--color-accent-hover\)/],
    ['src/styles/shell.css', shellCss, '.sb-brand .brand-rule', /background:\s*var\(--color-accent-hover\)/],
    ['src/styles/vendors-pages.css', vendorsCss, '.vnx-banner:hover', /border-color:\s*var\(--color-accent-hover\)/],
    ['src/styles/vendors-pages.css', vendorsCss, '.drawer .order-timeline__dot', /background:\s*var\(--color-accent-hover\)/],
    ['src/styles/globals.css', globalsCss, '.ss-create:not(:disabled):hover', /border-color:\s*var\(--color-accent-hover\)/],
    ['src/components/shared/brand-loader.css', brandLoaderCss, '.brand-loader__ring', /border-top-color:\s*var\(--color-accent-hover\)/],
    ['src/components/shared/brand-loader.css', brandLoaderCss, '.brand-loader .brand-loader__brand .brand-rule', /background:\s*var\(--color-accent-hover\)/],
];

test('D-tokens-18: every swept rule, marker and hairline is --color-accent-hover', () => {
    for (const [file, css, selector, expected] of SWEPT) {
        assert.match(rules(css, selector), expected, `${file} ${selector}`);
    }
    /* The active-leaf border in the sidebar is the one !important rule. */
    assert.match(code(shellCss), /border-color:\s*var\(--color-accent-hover\)\s*!important/,
        'shell.css active-leaf border uses accent-hover');
    assert.doesNotMatch(code(shellCss), /border-color:\s*var\(--color-accent\)\s*!important/);
});

test('D-tokens-18: no swept stylesheet paints a rule or marker with bare --color-accent', () => {
    /* `background` is included because three of the swept rules are hairlines
       and dots, which paint with background rather than a border. The negative
       lookahead keeps -hover / -active / -soft / -border out of the match. */
    const BARE = /(?:border(?:-top|-bottom|-left|-right)?-color|background(?:-color)?)\s*:\s*var\(--color-accent\)(?![-a-z])/;
    for (const [file, css] of [
        ['targets-pages.css', targetsPagesCss],
        ['TargetDashboard.css', targetDashboardCss],
        ['shell.css', shellCss],
        ['brand-loader.css', brandLoaderCss],
        ['kpi.css', kpiCss],
    ]) {
        assert.doesNotMatch(code(css), BARE, `${file} has no bare --color-accent rule or marker left`);
    }
    /* Gold TEXT is --color-accent-active, never bare accent, in the same files. */
    for (const [file, css] of [['targets-pages.css', targetsPagesCss], ['TargetDashboard.css', targetDashboardCss]]) {
        assert.doesNotMatch(code(css), /(^|[^-])color:\s*var\(--color-accent\)(?![-a-z])/m, `${file} gold text uses --color-accent-active`);
    }
});

/* ── DESIGN-R1-G5-FU2: one home for the selected-tile recipe ──────────── */

test('DESIGN-R1-G5-FU2: the selected SelectableKpi recipe lives once, in kpi.css', () => {
    const selected = rules(kpiCss, '.kpi-select.is-on .kpi');
    assert.match(selected, /background:\s*var\(--color-row-selected\);/);
    assert.match(selected, /border-color:\s*var\(--color-border-strong\);/);
    assert.match(selected, /box-shadow:\s*inset calc\(var\(--app-border-width\) \* 3\) 0 0 var\(--color-text\),\s*var\(--shadow-card\);/);
    assert.doesNotMatch(selected, /--color-accent|--gold/, 'a selected tile is never gold (D-tokens-7)');
    assert.doesNotMatch(code(vendorsCss), /\.kpi-select\.is-on/, 'the .vnx-scoped copy is deleted, not left as a duplicate');
});

/* ── DESIGN-R2-G1-FU7 / FU8: shared geometry in the shared stylesheets ── */

test('DESIGN-R2-G1-FU7: the AppDataTable head-expand geometry is in shared.css', () => {
    assert.match(rules(sharedCss, '.app-data-table__mobile-head'), /justify-content:\s*space-between;/);
    assert.match(rules(sharedCss, '.app-data-table__mobile-head-title'), /flex:\s*1 1 auto;/);
    assert.match(rules(sharedCss, '.app-data-table__expand-button--icon.app-button'), /min-height:\s*var\(--touch-target\);/);
    assert.match(rules(sharedCss, '.app-data-table__mobile-record.has-head-expand .mobile-data-card__identity'), /flex:\s*1 1 auto;/);
    for (const selector of ['.app-data-table__mobile-head', '.app-data-table__mobile-head-title',
        '.app-data-table__expand-button--icon.app-button', '.app-data-table__mobile-record.has-head-expand .mobile-data-card__identity']) {
        assert.deepEqual(allRules(dashboardCss, selector), [], `${selector} no longer lives in dashboard.css`);
    }
});

test('DESIGN-R2-G1-FU8: .kpi__head wraps and .kpi__status end-aligns for every card', () => {
    assert.match(rules(kpiCss, '.kpi__head'), /flex-wrap:\s*wrap;/);
    const status = rules(kpiCss, '.kpi__status');
    assert.match(status, /display:\s*inline-flex;/);
    assert.match(status, /min-width:\s*0;/);
    assert.match(status, /max-width:\s*100%;/);
    assert.match(status, /margin-inline-start:\s*auto;/);
    /* dashboard.css keeps only the .dbx extras, never a second copy. */
    const dbxStatus = rules(dashboardCss, '.dbx .kpi__status');
    for (const repeated of ['display', 'min-width', 'max-width', 'margin-inline-start']) {
        assert.doesNotMatch(dbxStatus, new RegExp(`${repeated}\\s*:`), `.dbx .kpi__status no longer restates ${repeated}`);
    }
    assert.doesNotMatch(rules(dashboardCss, '.dbx .kpi__head'), /flex-wrap\s*:/);
});

/* ── the missing-figure headline ──────────────────────────────────────── */

test('DESIGN-R3-G1-FU1 / R4-G1-FU3: the shared FTD and head cards pass `missing`', () => {
    const source = jsx(dashboardParts);
    assert.match(source, /const NOT_A_FIGURE = \['No data', 'No observed sales', 'Not available'\];/);
    assert.match(source, /missing=\{NOT_A_FIGURE\.includes\(value\)\}/, 'FtdKpiCard marks a reason as missing');
    /* RETARGETED 21-Sep-2026: OB-26 step (3) deleted TargetHeadKpi once both
        dashboards moved onto the shared SalesHeadGrid. The rule it was pinning -
        a head whose actual is unknown is drawn as MISSING, never as a figure -
        now lives in SalesHeadGrid, where the same guard is asserted. */
    assert.doesNotMatch(source, /TargetHeadKpi/, 'the retired head card is deleted, not merely unmounted');
    const headGrid = /export const SalesHeadGrid = [\s\S]*?\n\};/.exec(source);
    assert.ok(headGrid, 'the shared head grid exists');
    assert.match(headGrid[0], /headAmount\(/, 'the head amount goes through the shared guarded formatter');
    assert.match(headGrid[0], /const headAmount = \(value\) => \(observed \? moneyText\(value\) : hasReport \? 'No observed sales' : 'No data'\);/,
        'and an unknown head actual reads its own reason, never a figure or 0');
    /* Every string FtdKpiCard can put in `value` other than money is covered. */
    for (const reason of ['Not available', 'No observed sales', 'No data']) {
        assert.ok(source.includes(`'${reason}'`), `FtdKpiCard still produces ${reason}`);
    }
});

test('CLEANUP-R2-G3-FU3: a non-figure KPI headline wraps between words', () => {
    const missingRule = rules(kpiCss, '.kpi .kpi__value.kpi__value--missing');
    assert.match(missingRule, /overflow-wrap:\s*break-word;/);
    /* A figure keeps `anywhere`, so no long grouped number can overflow. */
    assert.match(rules(kpiCss, '.kpi__value'), /overflow-wrap:\s*anywhere;/);
    /* Customer 360's "Unavailable" receivable card is the case that was broken. */
    const c360 = jsx(read('src/pages/crm/Customer360.jsx'));
    assert.match(c360, /label="Outstanding receivable"[\s\S]{0,200}?value="Unavailable" missing/);
});
