/* DESIGN-R1-G5: retargeted for Anvatrix. section-card.css, vendors-pages.css,
 * NormOrderDrawer.css and kpi.css are gone; rules live on bridges + layer.
 *   node --test web/test/design-r1-g5.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const rule = (css, selector) => {
    const source = code(css);
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    const match = source.match(new RegExp(`(^|[}\\n])\\s*${escaped}\\s*\\{([^}]*)\\}`));
    assert.ok(match, `rule ${selector} exists`);
    return match[2];
};

const shared = read('src/components/shared/shared.css');
const sectionCard = read('src/anvatrix/section-card-bridge.css');
const responsive = read('src/styles/responsive-system.css');
const vendorsCss = read('src/anvatrix/layer.css');
const normCss = read('src/anvatrix/norm-order-bridge.css');
const normJsx = read('src/components/stock/NormOrderDrawer.jsx');
const cartJsx = read('src/components/vendor/VendorCartDrawer.jsx');
const tokens = read('src/anvatrix/design/tokens.css');

test('D-Norm-coverage-to-order-t-3: text buttons stay box-less on hover; Refresh allowance no longer stretches', () => {
    /* Ported to Anvatrix and restored to the 58668d4 strictness. The shared
       .app-button--text is gone; <Button variant="text"> renders .ax-btn-text
       (on top of the ghost geometry), styled in layer.css. Pearl's gold text
       token (--color-accent-hover) is Anvatrix's action ink --brand-ink. */
    /* Superseded by OWNER_DECISIONS batch 18 (24-Sep-2026): the old rule was
       "the text variant carries its own .ax-btn-text class: box-less, --brand-ink
       text, underlined on hover" (a component visual variant) — the owner's
       own Button.jsx renders variant="text" as its ghost button
       (`variant === 'text' ? 'ghost'`, bundle.css .ax-btn-ghost). The
       .ax-btn-text assertions are removed; the button is still a real, named
       <button> and still does not stretch. */
    const button = read('src/anvatrix/Button.jsx');
    assert.match(button, /const tone = variant === 'text' \? 'ghost' : variant;/, 'the text variant is the owner\'s ghost button');
    assert.match(code(read('src/anvatrix/design/bundle.css')), /\.ax-btn-ghost \{[^}]*background: transparent;/, 'and the ghost button carries no fill');
    assert.match(rule(normCss, '.norm-order > .ax-btn'), /justify-self:\s*start;/);
    assert.match(normJsx, /<Button label="Refresh allowance" variant="text"/, 'Refresh allowance is that text action');
});

test('D-Norm-coverage-to-order-t-4: one Vendor item per row, the drawer list has no 64rem minimum', () => {
    /* Ported: the drawer's AppDataTable became an Anvatrix RecordList, so the
       old "one Vendor item column" is one Vendor item fact per row, and the
       64rem table minimum cannot come back (no min-width in the bridge). */
    assert.match(normJsx, /\{ k: 'Vendor item', v: itemTitle\(row\) \}/);
    for (const old of ["key: 'vendor_name', label: 'Vendor'", "label: 'Product'", "label: 'Vendor pieces'"]) {
        assert.ok(!normJsx.includes(old), `old column ${old} is gone`);
    }
    assert.match(normJsx, /aria-label=\{`Pieces for \$\{row\.name\}`\}/, 'the pieces field keeps its accessible name');
    assert.match(normJsx, /<Button label="Add to cart"/);
    assert.match(normJsx, /`\$\{Number\(value\)\.toFixed\(3\)\} g net`/);
    assert.match(normJsx, /title: itemTitle\(row\),\s*meta: vendorItemMeta\(row, selection\.unit\),/, 'the phone row: item title and vendor meta');
    assert.match(normJsx, /<RecordList items=\{productItems\}/);
    assert.doesNotMatch(code(normCss), /64rem|min-width:\s*(?!0\b|max-content)[1-9]/, 'no fixed minimum width in the drawer');
    assert.match(rule(normCss, '.norm-order__selection'), /grid-template-columns:\s*minmax\(0, 1fr\) auto;/);
    assert.match(rule(normCss, '.norm-order__selection .ax-field-input'), /min-height:\s*var\(--touch-target\);/);
    assert.match(rule(normCss, '.norm-order__selection > .ax-btn'), /min-height:\s*var\(--touch-target\);/);
});

test('D-tokens-5: training-pages.css is removed; viewer styles live on Anvatrix', () => {
    assert.equal(fs.existsSync(new URL('../src/styles/training-pages.css', import.meta.url)), false);
    const layer = code(read('src/anvatrix/layer.css'));
    assert.match(layer, /\.ax-training-viewer__/);
    assert.doesNotMatch(layer, /var\(--emerald(-soft)?\)/);
});

test('D-Main-Dashboard-desktop-1-11: section toggle is a touch target', () => {
    assert.match(rule(sectionCard, '.sov-card__toggle'), /min-height:\s*var\(--touch-target\);/);
});

test('D-Main-Dashboard-mobile-39-10: card title outranks its meta when present', () => {
    if (code(shared).includes('.mobile-data-card__title')) {
        assert.match(rule(shared, '.mobile-data-card__title'), /font-size:\s*var\(--fs-md\);/);
    }
    assert.match(responsive, /--fs-table-cell-compact:/);
});

test('D-Norm-coverage-to-order-t-7: the cart still reads norm scope allowance', () => {
    assert.match(cartJsx, /groupNormScopes/);
    assert.match(cartJsx, /normVendors|allowance/);
    assert.match(normJsx, /rememberNormScope/);
});

test('D-Norm-coverage-to-order-t-8: stepper names its item', () => {
    assert.ok(cartJsx.includes('aria-label={`Pieces of ${p.name}`}') || cartJsx.includes('Pieces of'));
});

test('D-tokens-7: selected vendor cards use the ink bar on the selected surface, never an action colour', () => {
    /* Ported: both card lists render Anvatrix .ax-card now — the approval
       queue inside .vaq-list, My Products inside .ax-card-grid — so the
       selected recipe is pinned on the selectors that actually match them
       (and on the page JSX that applies is-selected there). Restored to the
       58668d4 strictness: border, ink bar, surface, and no action colour
       (Pearl's "never gold" is Anvatrix "never --brand / --accent"). */
    const queueJsx = read('src/pages/vendors/VendorApprovalQueue.jsx');
    const productsJsx = read('src/pages/vendors/VendorMyProducts.jsx');
    assert.match(queueJsx, /className=\{`vaq-list/);
    assert.match(queueJsx, /ax-card[^`]*\$\{isSelected \? ' is-selected' : ''\}/);
    assert.match(productsJsx, /className=\{`ax-card-grid/);
    assert.match(productsJsx, /ax-card[^`]*\$\{selected \? ' is-selected' : ''\}/);
    for (const selector of ['.vnx .vaq-list > .ax-card.is-selected', '.vnx .vp-card.is-selected,\n.vnx .vp-grid > .ax-card.is-selected,\n.vnx .ax-card-grid > .ax-card.is-selected']) {
        const body = rule(vendorsCss, selector);
        assert.match(body, /box-shadow:\s*inset calc\(var\(--app-border-width\) \* 3\) 0 0 var\(--ink\);/, selector);
        assert.match(body, /background:\s*var\(--surface-selected\);/, selector);
        assert.match(body, /border-color:\s*var\(--border-strong\);/, selector);
        assert.doesNotMatch(body, /--brand|--accent|--gold/, `${selector} wears no action colour`);
    }
    for (const selector of ['.vp-card:hover', '.vp-card.is-selected', '.vp-card.is-selected:hover']) {
        assert.doesNotMatch(rule(shared, selector), /--gold|--brand|--accent/, `${selector} has no action colour`);
    }
    assert.match(rule(shared, '.vp-card.is-selected'), /inset calc\(var\(--app-border-width\) \* 3\) 0 0 var\(--ink\)/);
    assert.match(rule(shared, '.vp-card:hover'), /border-color:\s*var\(--border-strong\);/);
    const kpi = rule(read('src/anvatrix/kpi-bridge.css'), '.kpi-select.is-on .kpi');
    assert.match(kpi, /background:\s*var\(--surface-selected\);/);
    assert.match(kpi, /border-color:\s*var\(--border-strong\);/);
    assert.match(kpi, /box-shadow:\s*inset calc\(var\(--app-border-width\) \* 3\) 0 0 var\(--ink\),\s*var\(--shadow-card\);/);
    assert.doesNotMatch(kpi, /--brand|--accent|--gold/);
    assert.doesNotMatch(code(vendorsCss), /\.vnx \.kpi-select\.is-on/, 'no duplicated .vnx kpi-select override');
});

test('D-tokens-12: EntityToolbar exists; dead cream copies are gone', () => {
    assert.match(code(shared), /\.entity-toolbar\s*\{/);
    assert.doesNotMatch(code(shared), /rgba\(255,\s*250,\s*240,\s*0\.97\)/);
    assert.equal(fs.existsSync(new URL('../src/pages/org/BranchesList.css', import.meta.url)), false);
});

test('D-tokens-9: order waiting states use the warn chip', () => {
    assert.match(rule(vendorsCss, '.vnx-pill--waiting'), /background:\s*var\(--warning-soft\)/);
    assert.match(rule(vendorsCss, '.vnx-pill--waiting'), /color:\s*var\(--warning\)/);
    assert.doesNotMatch(code(vendorsCss), /vnx-pill--accent/);
    const list = read('src/pages/vendors/VendorOrdersList.jsx');
    assert.match(list, /pending_approval:\s+'waiting'/);
});

test('the token file keeps one product font', () => {
    /* One product font. The Cursor edit pinned Roboto Condensed and forbade Oswald here — the inverse of the approved rule "Oswald is the only font". Which family is the owner's call (the red test in design-r2-g5.test.mjs); this check keeps the half that holds either way: the token file declares exactly one family and no retired display face. */
    assert.doesNotMatch(code(tokens), /Italiana|Cormorant|Manrope/i);
    assert.equal(new Set([...code(tokens).matchAll(/font-family:\s*"([^"]+)"/g)].map((m) => m[1])).size, 1, 'the token file declares exactly one font family');
});
