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

test('D-Norm-coverage-to-order-t-3: norm-order refresh stays start-aligned', () => {
    assert.match(rule(normCss, '.norm-order > .app-button'), /justify-self:\s*start;/);
});

test('D-Norm-coverage-to-order-t-4: drawer table has no 64rem minimum', () => {
    assert.match(rule(normCss, '.norm-order__table .app-data-table__table'), /min-width:\s*0;/);
    assert.match(rule(normCss, '.norm-order__selection'), /grid-template-columns:\s*minmax\(0, 1fr\) auto;/);
    assert.match(normJsx, /Vendor item|vendorItemMeta|Add to cart/);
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

test('D-tokens-7: selected vendor cards use the ink bar on ice', () => {
    for (const selector of ['.vnx .vaq-card.is-selected', '.vnx .vp-card.is-selected']) {
        const body = rule(vendorsCss, selector);
        assert.match(body, /box-shadow:\s*inset calc\(var\(--app-border-width\) \* 3\) 0 0 var\(--ink\);/, selector);
        assert.match(body, /background:\s*var\(--surface-selected\);/, selector);
    }
    const kpi = rule(read('src/anvatrix/kpi-bridge.css'), '.kpi-select.is-on .kpi');
    assert.match(kpi, /background:\s*var\(--surface-selected\);/);
    assert.match(kpi, /var\(--ink\)/);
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

test('Anvatrix tokens keep Roboto Condensed only', () => {
    assert.match(tokens, /font-family: "Roboto Condensed"/);
    assert.doesNotMatch(code(tokens), /Oswald|Italiana|Cormorant|Manrope/i);
});
