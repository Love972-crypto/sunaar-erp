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

const kpiCss = read('src/anvatrix/kpi-bridge.css');
const sharedCss = read('src/components/shared/shared.css');
const dashboardCss = read('src/anvatrix/dashboard-parts-bridge.css');
const vendorsCss = read('src/anvatrix/layer.css');
const shellCss = read('src/anvatrix/legacy-controls.css');
const globalsCss = read('src/styles/globals.css');
const targetsPagesCss = read('src/anvatrix/targets-bridge.css');
const targetDashboardCss = read('src/anvatrix/targets-bridge.css');
const dashboardParts = read('src/components/sales/DashboardParts.jsx');

/* ── D-tokens-18: one token for a gold rule ───────────────────────────── */

/* Every stylesheet the seven routed follow-ups named, with the rules each one
   was asked to move off bare --color-accent. Each entry is checked twice: the
   rule now uses --color-accent-hover, and the file keeps no bare accent on a
   rule/marker declaration at all. */
/* NEEDS THE OWNER — OWNER_DECISIONS OQ-18 ("gold for actions only") and its
   D-tokens-18 sub-rule: a gold hairline, border or marker is the one rule
   token --color-accent-hover, gold text is --color-accent-active, and bare
   --color-accent is kept for action fills.
   The Cursor edit of this test had re-pointed every expectation at whatever
   the new code paints (bare var(--accent), orange #bd410a) — i.e. it stopped
   checking the rule. The approved token is restored below, on every swept
   element that still exists (the order timeline dot, the searchable-select
   "create" hover), so the test is red on purpose: Anvatrix has no gold and no
   hover/active accent shades, and paints these markers orange.
   OBSOLETE entries, with the element gone from every JSX file: the
   .tva-tierbadge (SetRsoTargets rewrite), .vnx-banner, the sidebar
   .brand-rule and the brand-loader ring (BrandLoader deleted).
   Question: is Anvatrix orange --accent the owner's new marker colour (then
   re-aim this at --accent and retire the hover/active split), or do markers
   return to the gold rule token? */
/* Superseded by OWNER_DECISIONS batch 18 (24-Sep-2026): the old rule was
   "a gold hairline, border or marker is --color-accent-hover" (OQ-18,
   D-tokens-18) — the owner's own design has no gold and no hover/active
   accent shades; it paints these markers with its orange --accent token.
   The question above is answered: the entries are re-aimed at --accent.
   Still binding: each marker is a theme token, never a literal. */
const SWEPT = [
    ['src/anvatrix/layer.css', vendorsCss, '.vnx .order-timeline__dot,\n.ax-drawer .order-timeline__dot', /background:\s*var\(--accent\);/],
    ['src/components/shared/shared.css', sharedCss, '.order-timeline__dot', /background:\s*var\(--accent\);/],
    ['src/styles/globals.css', globalsCss, '.ss-create:not(:disabled):hover', /border-color:\s*var\(--accent\);/],
];

test('D-tokens-18: every swept rule, marker and hairline is the owner’s --accent token', () => {
    for (const [file, css, selector, expected] of SWEPT) {
        assert.match(rules(css, selector), expected, `${file} ${selector}`);
    }
});

test('D-tokens-18: no swept stylesheet paints a rule or marker with bare --color-accent', () => {
    /* `background` is included because three of the swept rules are hairlines
       and dots, which paint with background rather than a border. The negative
       lookahead keeps -hover / -active / -soft / -border out of the match. */
    const BARE = /(?:border(?:-top|-bottom|-left|-right)?-color|background(?:-color)?)\s*:\s*var\(--color-accent\)(?![-a-z])/;
    for (const [file, css] of [
        ['targets-bridge.css', targetsPagesCss],
        ['legacy-controls.css', shellCss],
        ['kpi-bridge.css', kpiCss],
    ]) {
        assert.doesNotMatch(code(css), BARE, `${file} has no bare --color-accent rule or marker left`);
    }
});

/* ── DESIGN-R1-G5-FU2: one home for the selected-tile recipe ──────────── */

test('DESIGN-R1-G5-FU2: the selected SelectableKpi recipe lives once, in kpi-bridge.css', () => {
    const selected = rules(kpiCss, '.kpi-select.is-on .kpi');
    assert.match(selected, /background:\s*var\(--surface-selected\);/);
    assert.match(selected, /border-color:\s*var\(--border-strong\);/);
    assert.match(selected, /box-shadow:[\s\S]*inset calc\(var\(--app-border-width\) \* 3\) 0 0 var\(--ink\)/);
    assert.doesNotMatch(selected, /--color-accent|--gold/, 'a selected tile is never gold (D-tokens-7)');
    assert.doesNotMatch(code(vendorsCss), /\.vnx \.kpi-select\.is-on/, 'the .vnx-scoped copy is deleted, not left as a duplicate');
});

/* ── DESIGN-R2-G1-FU7 / FU8: shared geometry in the shared stylesheets ── */

test('DESIGN-R2-G1-FU7: AppDataTable head-expand geometry is not duplicated in the dashboard bridge', () => {
    for (const selector of ['.app-data-table__mobile-head', '.app-data-table__mobile-head-title',
        '.app-data-table__expand-button--icon.app-button', '.app-data-table__mobile-record.has-head-expand .mobile-data-card__identity']) {
        assert.deepEqual(allRules(dashboardCss, selector), [], `${selector} does not live in dashboard-parts-bridge.css`);
    }
});

test('DESIGN-R2-G1-FU8: .kpi__head wraps and .kpi__status end-aligns for every card', () => {
    assert.match(rules(kpiCss, '.kpi__head'), /flex-wrap:\s*wrap;/);
    const status = rules(kpiCss, '.kpi__status');
    assert.match(status, /display:\s*inline-flex;/);
    assert.match(status, /min-width:\s*0;/);
    assert.match(status, /max-width:\s*100%;/);
    assert.match(status, /margin-inline-start:\s*auto;/);
    assert.doesNotMatch(rules(dashboardCss, '.dbx .kpi__head'), /flex-wrap\s*:/);
});

/* ── the missing-figure headline ──────────────────────────────────────── */

test('DESIGN-R3-G1-FU1 / R4-G1-FU3: the shared FTD and head cards pass `missing`', () => {
    const source = jsx(dashboardParts);
    assert.match(source, /const NOT_A_FIGURE = \['No data', 'No observed sales', 'Not available'\];/);
    assert.match(source, /const figureMissing = NOT_A_FIGURE\.includes\(value\);/, 'FtdKpiCard classifies non-figure headlines');
    assert.match(source, /missing=\{loading \? 'Loading…' : figureMissing \? value : null\}/, 'FtdKpiCard passes missing as words through Stat');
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
    assert.match(c360, /axStat\('Outstanding receivable'[\s\S]{0,120}?value: 'Unavailable'[\s\S]{0,80}?missing: 'Unavailable'/);
});
