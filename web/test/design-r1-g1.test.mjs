/* DESIGN-R1-G1: approved-canvas deviations on the Main Dashboard category and
 * coverage parts and on Order Exceptions. Reads source files only; nothing is
 * written. The rendered checks are web/test/order-exceptions.browser.mjs (the
 * exceptions page) and web/test/showroom-target-table.browser.mjs (coverage).
 *   node --test web/test/design-r1-g1.test.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
/** The declarations of the first rule whose selector list is exactly `selector`. */
const rule = (css, selector) => {
    const source = code(css);
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    const match = source.match(new RegExp(`(^|[}\\n])\\s*${escaped}\\s*\\{([^}]*)\\}`));
    assert.ok(match, `rule ${selector} exists`);
    return match[2];
};

const theme = read('src/anvatrix/design/tokens.css');
const cadence = read('src/components/sales/SalesCadenceParts.jsx');
const filtersCss = read('src/anvatrix/sales-reporting-bridge.css');
const targetTable = read('src/components/sales/ShowroomTargetTable.jsx');
const exceptions = read('src/pages/vendors/VendorOrderExceptions.jsx');

test('D-Main-Dashboard-mobile-39-3 / desktop-1-1: category colours use Anvatrix chart tokens', () => {
    const meta = cadence.match(/const CAT_META = \{([\s\S]*?)\n\};/)[1];
    for (const [slug, token] of [['gold-plain', 'chart-4'], ['diamond-jewellery', 'chart-3'], ['pjws', 'chart-2'], ['others', 'chart-5']]) {
        assert.match(meta, new RegExp(`'${slug}':\\s*\\{[^}]*color: 'var\\(--${token}\\)'`), `${slug} uses --${token}`);
    }
    assert.match(meta, /'unclassified':\s*\{[^}]*color: 'var\(--ink-muted\)'/);
    assert.doesNotMatch(meta, /--gold-deep|--sapphire|--ruby|color-mix/, 'no legacy palette variables or the retired Others mix');
    for (const token of ['chart-2', 'chart-3', 'chart-4', 'chart-5']) {
        assert.ok((code(theme).match(new RegExp(`--${token}:`, 'g')) || []).length >= 2, `${token} has light and dark values`);
    }
    /* One product font. The Cursor edit pinned Roboto Condensed and forbade Oswald here — the inverse of the approved rule "Oswald is the only font". Which family is the owner's call (the red test in design-r2-g5.test.mjs); this check keeps the half that holds either way: the token file declares exactly one family and no retired display face. */
    assert.doesNotMatch(code(theme), /Italiana|Cormorant|Manrope/i, 'no retired display face');
    assert.equal(new Set([...code(theme).matchAll(/font-family:\s*"([^"]+)"/g)].map((m) => m[1])).size, 1, 'the token file declares exactly one font family');
});

test('D-Main-Dashboard-desktop-1-13: coverage chips stay on one line with a leading line icon', () => {
    /* Ported: the chip is now an Anvatrix .ax-list-meta carrying
       data-coverage, so the one-line recipe keys on that attribute (it
       out-ranks .ax-list-meta's ellipsis and its phone white-space:normal). */
    /* Superseded by OWNER_DECISIONS batch 18 (24-Sep-2026): the old rule was
       "a .ax-list-meta[data-coverage] override keeps the coverage chip on one
       line at max-content width, never cut to an ellipsis" (a chip layout) —
       the owner's own design renders the chip as a plain .ax-list-meta
       (bundle.css: one line with an ellipsis, wrapping on phones) and puts
       the full coverage sentence in its title. The CSS override assertions
       are removed; the chip's words, icon and missing-is-not-zero wording
       are still pinned below. */
    assert.match(targetTable, /title=\{`\$\{coverageLabel\(store\)\}\. A showroom without records is not counted as zero\.`\}/,
        'the full coverage reason, and that missing is not zero, is always available on the chip');
    /* The report status chips above the table keep wrapping: the status strip
       (.sales-reporting-filters__chips) wraps its items. */
    assert.match(rule(filtersCss, '.sales-reporting-filters__chips'), /flex-wrap:\s*wrap;/);
    const chip = targetTable.match(/const CoverageChip = \(\{ store \}\) => \{([\s\S]*?)\n\};/)[1];
    assert.match(chip, /className="ax-list-meta"[\s\S]*data-coverage=\{store\.coverage_state\}/);
    assert.match(chip, /<Icon size=\{12\} \/>\s*\{chip\.text\}/, 'the line icon leads the text');
    const chips = targetTable.match(/const COVERAGE_CHIPS = \{([\s\S]*?)\n\};/)[1];
    assert.match(chips, /data_present: \{ text: 'Observed', tone: 'provenance', Icon: IconCheck \}/);
    assert.match(chips, /missing: \{ text: 'Missing records', tone: 'warning', Icon: IconInfo \}/);
    /* OBSOLETE (this one assertion): the totals ROW and its neutral coverage
       chip are gone — totals are now an "Observed totals" facts card whose
       Coverage is a plain fact, so there is no totals chip left to wrap. The
       card's coverage fact is pinned instead. */
    assert.match(targetTable, /\{ key: 'coverage', label: 'Coverage', value: coverage \}/, 'the totals card still states coverage');
});

test('D-Main-Dashboard-mobile-39-7: Kitty amounts keep their JewelDB source names; no redeemed-bill count is invented', () => {
    const kitty = targetTable.match(/const KittyDetail = [\s\S]*?\n\};/)[0];
    for (const label of ["'Pre-matured · pre_value_total'", "'Net · net_value_total'", "'Collection · collection_value'"]) {
        assert.ok(kitty.includes(label), `${label} keeps its source name`);
    }
    assert.match(kitty, /linked\?\.available === true && isKnown\(linked\.value\) \? <Money value=\{linked\.value\} \/> : 'Source not configured'/);
    assert.doesNotMatch(targetTable, /Redeemed into bills|bill_count|billCount/);
});

test('D-Order-exceptions: tab strip, provenance note, age chip, open pieces card and no zero pager', () => {
    /* VO-2: the KPI grid and the type dropdown are gone; a tablist replaces them. */
    assert.doesNotMatch(exceptions, /Exceptions by type|KpiCard|SelectableKpi|kpiGrid|label="Exception type"/);
    assert.match(exceptions, /role="tablist" aria-label="Exception types"/);
    assert.match(exceptions, /role="tab"\s+aria-selected=\{active\}\s+aria-controls="order-exceptions-panel"\s+tabIndex=\{active \? 0 : -1\}/);
    /* The active underline is theme-aware: --ink is never redefined for dark mode. */
    assert.match(exceptions, /boxShadow: 'inset 0 -2px 0 var\(--ink\)'/);
    assert.match(exceptions, /background: 'var\(--surface-sunken\)'/);
    assert.match(exceptions, /fontSize: 'var\(--fs-caption\)'/);
    assert.match(exceptions, /if \(event\.key === 'ArrowRight'\)/);
    /* VO-4: Anvatrix Pager only once the queue has loaded. */
    assert.match(exceptions, /\{queue \?\s*<Pager/);
    assert.match(exceptions, /records=\{queue\.pagination\?\.total \?\? 0\}/);
    /* VO-5: no hard-coded 30-day overdue rule; the chip reads row.sla first. */
    assert.doesNotMatch(exceptions, /age_days > 30/);
    assert.match(exceptions, /if \(row\.sla\?\.overdue\) return 'danger';/);
    assert.match(exceptions, /`\$\{fullN\(row\.age_days\)\} d`/);
    /* VO-6: the note and as-of line use the ice provenance tokens; the footnotes are gone. */
    assert.match(exceptions, /role="note" style=\{typeNote\}/);
    assert.match(exceptions, /background: 'var\(--brand-soft\)'/);
    assert.match(exceptions, /border: 'var\(--app-border-width\) solid var\(--border\)'/);
    assert.match(exceptions, /`As of \$\{istDateTime\(generatedAt\)\}`/);
    assert.doesNotMatch(exceptions, /These counts cover every type|read from one snapshot/);
    /* VO-1: showroom code chip, one-line vendor, bounded wrapping reason. */
    assert.match(exceptions, /\{ k: 'Showroom', v: branchText\(row\.branch\) \}/);
    assert.match(exceptions, /No showroom recorded/);
    assert.match(exceptions, /whiteSpace: 'normal'/);
    assert.match(exceptions, /actions: rowActions\(row\)/);
    /* VO-3: open pieces from the server's open_pieces view, warning-token shading, never gold. */
    assert.match(exceptions, /vendorOrderApi\.ageing\(\{ group_by: 'vendor', view: 'open_pieces', \.\.\.filters \}\)/);
    assert.match(exceptions, /color-mix\(in srgb, var\(--warning\) \$\{mix\}%, var\(--warning-soft\)\)/);
    /* Dark mode: the darkest step must keep --color-text at 4.5:1 (46% measured 3.8:1). */
    const heatMix = JSON.parse(exceptions.match(/const HEAT_MIX = (\[[^\]]*\]);/)[1]);
    assert.equal(heatMix.length, 5);
    assert.ok(Math.max(...heatMix) <= 34, `the top heat step is capped at 34% (${heatMix.join(', ')})`);
    assert.doesNotMatch(exceptions, /--gold|--color-accent/);
    assert.match(exceptions, /including orders\s+still awaiting approval, are under No date recorded/);
    assert.match(exceptions, /PAGINATION_PAGE_SIZE/);
    /* The page owns the card's read: Refresh and live order events refetch it with the queue. */
    assert.match(exceptions, /Promise\.allSettled\(\[summaryQ\.refetch\(\), listQ\.refetch\(\), openPiecesQ\.refetch\(\)\]\)/);
    assert.match(exceptions, /useRealTimeEvents\(allowed \? LIVE_EVENTS : \[\], refresh\)/);
    assert.match(exceptions, /<OpenPiecesByVendorAge query=\{openPiecesQ\}/);
    /* U246: the server's overdue_total and the 2-day verify deadline stay on screen. */
    assert.match(exceptions, /summary\.overdue_total/);
    assert.match(exceptions, /past the owner deadline across all types/);
    assert.match(exceptions, /receipt_awaiting_verification: '[^']*Owner deadline: verify within 2 days of arrival\./);
});
