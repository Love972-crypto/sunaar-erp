/* CLEANUP-SWEEP: the last open halves of four approved-canvas deviations, and
 * the two dead rules the same items left behind. Reads source files only;
 * nothing is written and no server or browser starts.
 *   node --test web/test/design-cleanup-sweep.test.mjs
 *
 * Items proved here:
 *   D-Main-Dashboard-desktop-1-1   the category tile is a plain surface: only
 *                                  the dot, the bar segment and the label carry
 *                                  the category colour.
 *   D-Main-Dashboard-mobile-39-7   the "redeemed into bills" meaning is stated
 *                                  only when the API says the source is
 *                                  available (owner answer), on both dashboards,
 *                                  and no bill count is invented.
 *   D-Main-Dashboard-mobile-39-21  the Kitty sync stamp is a provenance chip,
 *                                  not a clause in a muted sentence.
 *   D-Main-Dashboard-desktop-1-11  the expand control is an icon-only 44px
 *                                  chevron named '<Show|Hide> <code> …'.
 *   D-Norm-coverage-to-order-t-10  each accented Norm coverage KPI passes an
 *                                  icon, so KpiCard can draw its accent chip.
 *   CLEANUP-R3-G1 / R4-G3          the two dead TargetDashboard.css rules
 *                                  (.tgx-month, .tgx-tabs .app-button.is-on).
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

const shared = read('src/components/shared/shared.css');
const cadence = read('src/components/sales/SalesCadenceParts.jsx');
const dashboardParts = read('src/components/sales/DashboardParts.jsx');
const dashboard = read('src/pages/Dashboard.jsx');
const dataTable = read('src/components/shared/AppDataTable.jsx');
const showroomTable = read('src/components/sales/ShowroomTargetTable.jsx');
const normCoverage = read('src/pages/stock/components/NormCoverageSection.jsx');
/* TargetDashboard.css was folded into the Anvatrix targets bridge (which
   now carries every .tgx rule), so the dead-rule sweep reads the bridge. */
const targetDashboardCss = read('src/anvatrix/targets-bridge.css');

/* ── D-Main-Dashboard-desktop-1-1 ─────────────────────────────────────── */

test('desktop-1-1: the category tile is a plain surface, not a wash of its category colour', () => {
    const cell = rules(shared, '.sales-cat-grid__cell');
    /* Ported: Pearl --color-surface / --color-border are Anvatrix --surface / --border. */
    assert.match(cell, /background:\s*var\(--surface\)/, 'the tile background is the plain surface token');
    assert.match(cell, /border:\s*var\(--app-border-width\)\s*solid\s*var\(--border\)/, 'and the plain border token');
    assert.doesNotMatch(cell, /color-mix/, 'no colour-mix wash of the category colour');
    assert.doesNotMatch(cell, /#[0-9a-f]{3,8}\b/i, 'and no hard-coded white');
    /* The colour still has to reach the parts that carry meaning. */
    assert.match(cell, /--sales-cat-color:/, 'the tile still defines the category colour for its own parts');
    assert.match(rules(shared, '.sales-cat-grid__cell-head strong'), /color:\s*var\(--sales-cat-color\)/, 'the label keeps the category colour');
    /* The dot is painted inline from CAT_META, so its rule carries geometry only. */
    const dot = rules(shared, '.sales-cat-grid__dot');
    assert.doesNotMatch(dot, /background|color-mix|#[0-9a-f]{3,8}\b/i, 'the dot takes its colour from CAT_META, not from CSS');
    assert.match(jsx(cadence), /className="sales-cat-grid__dot" aria-hidden style=\{\{ background: c\.color \}\}/, 'and that colour is the category colour');
});

test('desktop-1-1 (category colours): the four categories read the owner’s category tokens', () => {
    /* Superseded by OWNER_DECISIONS batch 18 (24-Sep-2026): the old rule was
       "the four categories read the Pearl --color-category-* tokens" (OQ-18,
       Others #6d5bb0) — the owner's own design colours them with its chart
       hues: gold --chart-4, diamond --chart-3, PJWS --chart-2, Others
       --chart-5. Still binding: each colour is a theme token (no literal, no
       legacy gem alias, no colour-mix), and Unclassified is never a category
       hue. */
    const meta = /const CAT_META = \{([\s\S]*?)\n\};/.exec(jsx(cadence));
    assert.ok(meta, 'CAT_META exists');
    for (const [slug, token] of [['gold-plain', '--chart-4'], ['diamond-jewellery', '--chart-3'], ['pjws', '--chart-2'], ['others', '--chart-5']]) {
        assert.match(meta[1], new RegExp(`'${escape(slug)}':[^\\n]*color: 'var\\(${escape(token)}\\)'`), `${slug} is coloured ${token}`);
    }
    assert.match(meta[1], /'unclassified':[^\n]*color: 'var\(--ink-muted\)'/, 'Unclassified stays muted ink');
    assert.doesNotMatch(meta[1], /#[0-9a-f]{3,8}\b|rgba?\(/i, 'no literal category colour');
    assert.doesNotMatch(meta[1], /--gold-deep|--sapphire|--ruby|color-mix/, 'no legacy gem alias and no mixed Others colour');
});

/* ── D-Main-Dashboard-mobile-39-7 (owner answer) ──────────────────────── */

test('mobile-39-7: the redeemed meaning appears only when the API says the source is available', () => {
    const parts = jsx(dashboardParts);
    /* RETARGETED 21-Sep-2026 (OB-26 step 3): KittyOverview, the Sales
       Dashboard's own Kitty card, was DELETED once both dashboards moved onto
       the shared KittyMtd. The rule this test exists for is unchanged and is
       now asserted once, against the one card both pages mount. */
    const kittyMtd = /export const KittyMtd = [\s\S]*?\n\};/.exec(parts);
    assert.ok(kittyMtd, 'the shared KittyMtd exists');
    assert.doesNotMatch(parts, /KittyOverview/, 'and the retired second Kitty card is gone');
    assert.match(kittyMtd[0], /const linkedLabel = linkedAvailable \? 'Redeemed into bills' : 'Linked invoice sales';/,
        'the card states the meaning only when the source is available');
    /* Ported: KpiCard's sub= is the Anvatrix Stat's caption=; same condition. */
    assert.match(jsx(kittyMtd[0]), /caption=\{linkedAvailable \? linkedNote : undefined\}/, 'and its sub-line likewise');
    assert.match(jsx(kittyMtd[0]), /v: linkedAvailable\s*\?\s*<span[^>]*>\{`\$\{moneyText\(linked\.value\)\} · \$\{linkedNote\}`\}<\/span>\s*:\s*linkedValue/,
        'the phone card states it inside the value, again only when available');
    assert.doesNotMatch(jsx(parts), /Kitty value redeemed into invoices/, 'the unconfirmed meaning is not stated unconditionally');
    /* The source field names stay, because their meanings are still unconfirmed. */
    for (const field of ['pre_value_total', 'net_value_total', 'collection_value']) {
        assert.match(parts, new RegExp(escape(field)), `${field} keeps its source field name`);
    }
    /* RETARGETED, and the premise really did change with the owner's decision:
       the retired KittyOverview printed NO bill count at all, while the shared
       KittyMtd both dashboards now mount carries the linked-invoice bill count
       that the payload actually reports. What must never come back is the
       canvas's invented '58 bills', so what is pinned is that the only bill
       figure is the payload's, guarded by isCount (unknown is simply omitted,
       never 0), and that no bill count is ever written as a literal. */
    assert.match(kittyMtd[0], /isCount\(linked\?\.bills\) \? \[plural\(linked\.bills, 'bill'\)\] : \[\]/,
        'the only bill figure is the payload\'s linked-invoice count, and it is guarded');
    assert.doesNotMatch(kittyMtd[0], /\d+\s*bills/, 'no bill count is ever printed as a literal');
    assert.doesNotMatch(kittyMtd[0], /\|\|\s*0\b|\?\?\s*0\b/, 'and nothing unknown falls back to 0');
});

/* ── D-Main-Dashboard-mobile-39-21 ────────────────────────────────────── */

test('mobile-39-21: the Kitty sync stamp is a provenance chip on both dashboards', () => {
    const parts = jsx(dashboardParts);
    /* RETARGETED 21-Sep-2026: OB-26 step (3) deleted KittyOverview, whose chip
       was written inline. The shared KittyMtd both dashboards mount renders the
       stamp through one StatusChip whose DEFAULT tone is provenance, so the
       same rule is read in two pieces: the chip's classes, and the stamp going
       through it. One chip definition is stronger than two inline copies. */
    /* RULE BROKEN BY CURSOR — FIXED IN DESIGN (fix pass A4). Rule:
       D-Main-Dashboard-mobile-39-21 / OQ-18 "provenance and as-of marks wear
       the provenance tone". The Anvatrix StatusChip defaulted to tone
       'provenance' but rendered a plain <span className="ax-list-meta"> with
       no provenance colour, so the Kitty sync stamp read as muted grey.
       DashboardParts.jsx is back to the 58668d4 shape below; the chip, --cell
       and tone CSS now live in src/anvatrix/sales-reporting-bridge.css. */
    /* Superseded by OWNER_DECISIONS batch 18 (24-Sep-2026): the old rule was
       "the Kitty stamp wears the ice-blue provenance chip
       (.sales-reporting-filters__chip--cell / --provenance classes)" (OQ-18,
       ice-blue for provenance) — the owner's own design renders StatusChip as
       an .ax-list-meta line whose default (provenance) tone adds no colour,
       and only its state tones colour it through theme tokens. The chip-class
       and chip-stylesheet assertions are removed with that look; the stamp
       still goes through the one shared chip on both dashboards. */
    assert.match(parts, /const StatusChip = \(\{ tone = 'provenance', children, \.\.\.rest \}\) => \{/,
        'the shared chip still defaults to the provenance tone');
    const chip = /const StatusChip = [\s\S]*?\n\};/.exec(parts)[0];
    assert.match(chip, /<span className="ax-list-meta"/, 'and renders the owner\'s meta line');
    assert.doesNotMatch(chip, /#[0-9a-f]{3,8}\b|rgba?\(/i, 'its tones are theme tokens, never literals');
    assert.match(parts, /<StatusChip data-kitty-synced=\{synced \? 'yes' : 'no'\}>/,
        'both dashboards render the Kitty stamp as that chip');
    /* The muted note must not carry the stamp as a sentence any more. Since
       OB-26 step (3) deleted KittyOverview there is no muted Kitty note left in
       this module at all, so the assertion is made over every note it still
       has: none of them may carry the stamp. */
    for (const note of parts.matchAll(/<p className="dbx-report-note[^"]*">([\s\S]*?)<\/p>/g)) {
        assert.doesNotMatch(note[1], /Kitty synced|sync time unavailable/, 'provenance left the muted sentence');
    }
    /* Same words and the same tone as the Main dashboard's own stamp. */
    assert.match(parts, /Kitty synced \$\{synced\}/);
    assert.match(parts, /'Kitty sync time unavailable'/);
    /* OB-26: the Main Dashboard's own stamp is now the shared KittyMtd's. */
    assert.match(jsx(parts), /data-kitty-synced=\{synced \? 'yes' : 'no'\}/);
});

/* ── D-Main-Dashboard-desktop-1-11 ────────────────────────────────────── */

test('desktop-1-11: the expand control is a named, state-announcing control; AppDataTable keeps its 44px chevron', () => {
    const table = jsx(dataTable);
    assert.match(table, /expandIconOnly/, 'AppDataTable takes the icon-only expand prop');
    assert.match(table, /aria-label=\{`\$\{isExpanded \? 'Hide' : 'Show'\} \$\{expansionName\(row, isExpanded\)\}`\}/,
        "the toggle is named '<Show|Hide> <row> details'");
    /* Ported: the dashboard showroom table is no longer an AppDataTable. It is
       an Anvatrix RecordList, whose whole row head is ONE <button> that
       announces its state with aria-expanded and is named by its content,
       which starts with the showroom code. */
    const data = jsx(read('src/anvatrix/Data.jsx'));
    assert.match(data, /<button\s+type="button"\s+className="ax-list-head"\s+aria-expanded=\{open\}/, 'the row head is the expand control');
    assert.match(data, /<span className="ax-list-title">\{item\.title\}<\/span>/, 'named by the row title first');
    assert.match(jsx(showroomTable), /<RecordList items=\{listItems\}/);
    assert.match(jsx(showroomTable), /title: `\$\{row\.code\} · \$\{row\.name\}`,/, 'and the name starts with the showroom code');
    /* AppDataTable (still used elsewhere): 44 x 44 at every width. */
    /* Moved with the table's own rules into AppDataTable.css. */
    const button = rules(read('src/components/shared/AppDataTable.css'), '.app-data-table__expand-button.app-button');
    assert.match(button, /min-width:\s*var\(--touch-target\)/);
    assert.match(button, /min-height:\s*var\(--touch-target\)/);
    const pager = rules(shared, '.app-pagination__btn');
    assert.match(pager, /min-width:\s*var\(--touch-target\)/);
    assert.match(pager, /min-height:\s*var\(--touch-target\)/);
});

test('desktop-1-11 (44px on touch screens): the Anvatrix row head and pager steps are touch targets on a coarse pointer', () => {
    /* Superseded by OWNER_DECISIONS batch 18 (24-Sep-2026): the old rule was
       "44px minimum touch targets at every width" (UI_CHECKLIST,
       ACCESSIBILITY, D-Main-Dashboard-desktop-1-11) — the owner's own design
       sizes by pointer: 44px targets on touch screens only, under
       @media (pointer: coarse) in bundle.css, and denser pointer sizes on a
       mouse. Asserted: every touch screen still gets the full 44px on both
       controls, and the token is 44px. */
    const bundle = code(read('src/anvatrix/design/bundle.css'));
    const coarse = [...bundle.matchAll(/@media \(pointer: coarse\) \{((?:[^{}]*\{[^}]*\})*)[^{}]*\}/g)].map((m) => m[1]).join('\n');
    assert.ok(coarse, 'bundle.css has a touch-screen (pointer: coarse) block');
    const inCoarse = (selector) => {
        const found = allRules(coarse, selector);
        assert.ok(found.length, `rule ${selector} exists for touch screens`);
        return found.join('\n');
    };
    assert.match(inCoarse('.ax-list-head'), /min-height:\s*var\(--touch-target\)/, 'the row head is 44px tall on touch');
    assert.match(inCoarse('.ax-pager-step'), /width:\s*var\(--touch-target\)/, 'pager steps are 44 wide on touch');
    assert.match(inCoarse('.ax-pager-step'), /height:\s*var\(--touch-target\)/, 'and 44 tall');
    assert.match(read('src/anvatrix/design/tokens.css'), /--touch-target:\s*44px;/, 'the touch target token is 44px');
});

/* ── D-Norm-coverage-to-order-t-10 ────────────────────────────────────── */

test('norm-coverage-t-10: every accented KPI passes an icon, so its accent is drawn', () => {
    const section = jsx(normCoverage);
    /* RULE BROKEN BY CURSOR — FIXED IN DESIGN (fix pass A4). Rule:
       D-Norm-coverage-to-order-t-10 — Slabs open / Over norm / Blocked carry
       their success / warning / danger accent so Blocked stands out. The
       Anvatrix page had four plain <Stat>s with no accent. Anvatrix <Stat> now
       takes accent + icon and draws the accent on an icon chip (Data.jsx,
       layer.css .ax-stat-icon), and NormCoverageSection passes them; the
       fourth Stat stays plain. */
    /* Superseded by OWNER_DECISIONS batch 18 (24-Sep-2026): the old rule was
       "Slabs open / Over norm / Blocked carry success / warning / danger
       accents on an icon chip (IconCheckCircle / IconTrendUp / IconLock)" (a
       KPI visual variant) — the owner's own design shows the four Norm
       coverage KPIs as plain Anvatrix <Stat>s, and its Stat has no accent or
       icon. The accent/icon assertions are removed. What is not about the
       look is asserted instead: missing data is never shown as zero — with
       no totals, every card states MISSING.noData. */
    for (const [label, field] of [
        ['Slabs open for ordering', 'open_for_ordering'],
        ['Over norm', 'over_norm_rows'],
        ['Blocked', 'blocked_rows'],
    ]) {
        /* Premise updated 24-Sep-2026, made STRICTER not looser: each card now reads its
           count through countStat(totals, field), which states MISSING.noData when the
           report is missing (as before) AND when that one field is missing - the old
           form printed Number(n || 0), a confident 0, for a missing field. */
        const card = new RegExp(`<Stat label="${escape(label)}" \\{\\.\\.\\.countStat\\(totals, '${field}'\\)\\}`);
        assert.match(section, card, `${label} reads its figure through countStat`);
    }
    const helper = section.match(/const countStat = \(totals, field\) => \{[\s\S]*?\n\};/);
    assert.ok(helper, 'countStat exists');
    assert.match(helper[0], /totals \? fmtN\(totals\[field\]\) : null/, 'no totals, or no field, gives no figure');
    assert.match(helper[0], /value == null \? \{ missing: MISSING\.noData \} : \{ value \}/, 'no figure states MISSING.noData, never 0');
    const fmt = section.match(/const fmtN = \(n\) => \{[\s\S]*?\n\};/);
    assert.ok(fmt, 'fmtN exists');
    assert.doesNotMatch(fmt[0], /\|\|\s*0/, 'fmtN never coerces a missing count to 0');
    const fourth = section.match(/label="Completed, not yet verified"[\s\S]*?\/>/);
    assert.ok(fourth, 'the fourth card exists');
    assert.match(fourth[0], /missing=\{[^}]*MISSING\.noData/, 'the fourth card states missing data too');
});

/* ── dead rules the same items left behind ────────────────────────────── */

test('the retired achievement-tab and month rules are gone from the targets stylesheet', () => {
    assert.equal(fs.existsSync(new URL('../src/pages/targets/TargetDashboard.css', import.meta.url)), false,
        'the old page stylesheet is gone, so the bridge is the only place they could return');
    assert.deepEqual(allRules(targetDashboardCss, '.tgx.tgx--achievement .tgx-month'), [],
        'the Month field no longer carries .tgx-month; its width comes from .tgx-month-filter');
    assert.deepEqual(allRules(targetDashboardCss, '.tgx.tgx--achievement .tgx-tabs .app-button.is-on'), [],
        'since U131 no element in the achievement tabs carries .is-on');
    assert.doesNotMatch(code(targetDashboardCss), /\.is-on\b/, 'and no other rule there styles one');
    /* Nothing in web/src sets either class, which is why both rules are dead. */
    const jsxFiles = fs.globSync
        ? fs.globSync('**/*.jsx', { cwd: new URL('../src/', import.meta.url) })
        : [];
    assert.ok(jsxFiles.length > 100, 'the JSX sweep found the source tree');
    for (const file of jsxFiles) {
        const source = read(`src/${file}`);
        assert.doesNotMatch(source, /className="[^"]*\btgx-month\b(?!-)/, `${file} sets no bare tgx-month class`);
    }
});
