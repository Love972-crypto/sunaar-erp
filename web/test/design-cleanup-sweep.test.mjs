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
const targetDashboardCss = read('src/pages/targets/TargetDashboard.css');

/* ── D-Main-Dashboard-desktop-1-1 ─────────────────────────────────────── */

test('desktop-1-1: the category tile is a plain surface, not a wash of its category colour', () => {
    const cell = rules(shared, '.sales-cat-grid__cell');
    assert.match(cell, /background:\s*var\(--color-surface\)/, 'the tile background is the plain surface token');
    assert.match(cell, /border:\s*var\(--app-border-width\)\s*solid\s*var\(--color-border\)/, 'and the plain border token');
    assert.doesNotMatch(cell, /color-mix/, 'no colour-mix wash of the category colour');
    assert.doesNotMatch(cell, /#[0-9a-f]{3,8}\b/i, 'and no hard-coded white');
    /* The colour still has to reach the parts that carry meaning. */
    assert.match(cell, /--sales-cat-color:/, 'the tile still defines the category colour for its own parts');
    assert.match(rules(shared, '.sales-cat-grid__cell-head strong'), /color:\s*var\(--sales-cat-color\)/, 'the label keeps the category colour');
    /* The dot is painted inline from CAT_META, so its rule carries geometry only. */
    const dot = rules(shared, '.sales-cat-grid__dot');
    assert.doesNotMatch(dot, /background|color-mix|#[0-9a-f]{3,8}\b/i, 'the dot takes its colour from CAT_META, not from CSS');
    assert.match(jsx(cadence), /className="sales-cat-grid__dot" aria-hidden style=\{\{ background: c\.color \}\}/, 'and that colour is the category colour');
    /* The four categories read the approved tokens, never a legacy gem alias. */
    const meta = /const CAT_META = \{([\s\S]*?)\n\};/.exec(jsx(cadence));
    assert.ok(meta, 'CAT_META exists');
    for (const token of ['--color-category-gold', '--color-category-diamond', '--color-category-pjws', '--color-category-others']) {
        assert.match(meta[1], new RegExp(escape(token)), `${token} is the category colour`);
    }
    assert.doesNotMatch(meta[1], /--gold-deep|--sapphire|--ruby|color-mix/, 'no legacy gem alias and no mixed Others colour');
});

/* ── D-Main-Dashboard-mobile-39-7 (owner answer) ──────────────────────── */

test('mobile-39-7: the redeemed meaning appears only when the API says the source is available', () => {
    const parts = jsx(dashboardParts);
    assert.match(parts, /title="Linked invoice sales" meta=\{linked\?\.available === true \? 'Redeemed into bills' : undefined\}/,
        'the Sales dashboard card states the meaning only when the source is available');
    assert.doesNotMatch(parts, /Kitty value redeemed into invoices/, 'the unconfirmed meaning is not stated unconditionally');
    assert.match(jsx(dashboard), /sub=\{linkedAvailable \? linkedNote : undefined\}/, 'the Main dashboard card does the same');
    assert.doesNotMatch(jsx(dashboard), /Kitty value redeemed into invoices/);
    /* The source field names stay, because their meanings are still unconfirmed. */
    for (const field of ['pre_value_total', 'net_value_total', 'collection_value']) {
        assert.match(parts, new RegExp(escape(field)), `${field} keeps its source field name`);
    }
    /* The Kitty card shows no bill count at all: the canvas's '58 bills' has no
       source, and the only bill figure in this module is the sales one, which is
       guarded by countText (unknown reads 'No data', never 0). */
    const kitty = /export const KittyOverview = [\s\S]*?\n\};/.exec(parts);
    assert.ok(kitty, 'KittyOverview exists');
    assert.doesNotMatch(kitty[0], /\.bills\b|plural\(/, 'the Kitty cards read no bill count from the payload');
    assert.doesNotMatch(kitty[0], /\d+\s*bills/, 'and print no bill count');
});

/* ── D-Main-Dashboard-mobile-39-21 ────────────────────────────────────── */

test('mobile-39-21: the Kitty sync stamp is a provenance chip on both dashboards', () => {
    const parts = jsx(dashboardParts);
    assert.match(parts, /className="sales-reporting-filters__chip sales-reporting-filters__chip--cell sales-reporting-filters__chip--provenance"[\s\S]{0,120}data-kitty-synced=/,
        'the Sales dashboard renders the stamp as the shared provenance chip');
    assert.match(parts, /import '\.\/sales-reporting-filters\.css';/, 'and imports the stylesheet that chip needs');
    /* The muted note must not carry the stamp as a sentence any more. */
    const note = /<p className="dbx-report-note">([\s\S]*?)<\/p>/.exec(parts);
    assert.ok(note, 'the Kitty report note exists');
    assert.doesNotMatch(note[1], /Kitty synced|sync time unavailable/, 'provenance left the muted sentence');
    /* Same words and the same tone as the Main dashboard's own stamp. */
    assert.match(parts, /Kitty synced \$\{synced\}/);
    assert.match(parts, /'Kitty sync time unavailable'/);
    assert.match(jsx(dashboard), /data-kitty-synced=\{synced \? 'yes' : 'no'\}/);
});

/* ── D-Main-Dashboard-desktop-1-11 ────────────────────────────────────── */

test('desktop-1-11: the expand control is an icon-only 44px chevron with a named row', () => {
    const table = jsx(dataTable);
    assert.match(table, /expandIconOnly/, 'AppDataTable takes the icon-only expand prop');
    assert.match(table, /aria-label=\{`\$\{isExpanded \? 'Hide' : 'Show'\} \$\{expansionName\(row, isExpanded\)\}`\}/,
        "the toggle is named '<Show|Hide> <row> details'");
    assert.match(jsx(showroomTable), /expandIconOnly=\{performance\}/, 'the dashboard showroom table asks for it');
    assert.match(jsx(showroomTable), /expandLabel=\{\(row\) => `\$\{row\.code\}/, 'and the name starts with the showroom code');
    /* 44 x 44 at every width, not only inside a phone media block. */
    const button = rules(shared, '.app-data-table__expand-button.app-button');
    assert.match(button, /min-width:\s*var\(--touch-target\)/);
    assert.match(button, /min-height:\s*var\(--touch-target\)/);
    const pager = rules(shared, '.app-pagination__btn');
    assert.match(pager, /min-width:\s*var\(--touch-target\)/);
    assert.match(pager, /min-height:\s*var\(--touch-target\)/);
});

/* ── D-Norm-coverage-to-order-t-10 ────────────────────────────────────── */

test('norm-coverage-t-10: every accented KPI passes an icon, so its accent is drawn', () => {
    const section = jsx(normCoverage);
    /* KpiCard draws the accent only on its icon chip, so an accent without an
       icon reads neutral and Blocked would not stand out. */
    for (const [label, accent, icon] of [
        ['Slabs open for ordering', 'success', 'IconCheckCircle'],
        ['Over norm', 'warning', 'IconTrendUp'],
        ['Blocked', 'danger', 'IconLock'],
    ]) {
        const card = new RegExp(`label="${escape(label)}"[^/]*accent="${accent}"[^/]*icon=\\{<${icon} size=\\{16\\} />\\}`);
        assert.match(section, card, `${label} carries ${icon} beside accent="${accent}"`);
    }
    assert.match(section, /import \{ IconCheckCircle, IconClock, IconDownload, IconLock, IconTrendUp \}/, 'the icons are imported');
    /* The fourth card stays neutral, and no page CSS recolours a number. */
    assert.match(section, /label="Completed, not yet verified" loading=\{query\.loading\}\s*\n?\s*value=/, 'the fourth card has no accent and no icon');
    const kpiCard = jsx(read('src/components/shared/KpiCard.jsx'));
    assert.match(kpiCard, /kpi__icon/, 'KpiCard still draws the accent on its icon chip');
});

/* ── dead rules the same items left behind ────────────────────────────── */

test('the retired achievement-tab and month rules are gone from TargetDashboard.css', () => {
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
