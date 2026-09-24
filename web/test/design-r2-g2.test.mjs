/* DESIGN-R2-G2: retargeted for Anvatrix. norms-editor.css, sales-overview.css
 * and vendors-pages.css are gone; norms live on norms-bridge + globals/shared,
 * vendor chrome on layer.css, overview on sales-overview-bridge.
 *   node --test web/test/design-r2-g2.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
const rules = (css, selector) => {
    const found = [...code(css).matchAll(new RegExp(`(?:^|[}\\n])\\s*${escape(selector)}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]);
    assert.ok(found.length, `rule ${selector} exists`);
    return found.join('\n');
};

const globals = read('src/styles/globals.css');
const shared = read('src/components/shared/shared.css');
const stock = read('src/anvatrix/norms-bridge.css');
const salesOverview = read('src/anvatrix/sales-overview-bridge.css');
const vendorsCss = read('src/anvatrix/layer.css');
const tokens = read('src/anvatrix/design/tokens.css');
const peek = read('src/components/vendor/OrderPeekDrawer.jsx');

const OLD_NORM_LITERALS = [/#5a3f17/i, /#1f4863/i, /#7a1f18/i];

test('D-tokens-1: stock norms diffs sit on semantic tokens', () => {
    for (const [state, fg, bg] of [['is-pos', 'success', 'success-soft'], ['is-neg', 'danger', 'danger-soft'], ['is-zero', 'ink-muted', 'surface-sunken']]) {
        const css = rules(globals, `.stock-norms-page .np-stat-diff.${state}`);
        assert.match(css, new RegExp(`color:\\s*var\\(--${fg}\\)`), `${state} text`);
        assert.match(css, new RegExp(`background:\\s*var\\(--${bg}\\)`), `${state} surface`);
    }
    assert.match(rules(globals, '.stock-norms-page .np-stat-norm'), /var\(--surface-sunken\)|var\(--ink-muted\)|--border/);
    for (const css of [globals, shared, stock]) {
        const source = code(css);
        for (const literal of OLD_NORM_LITERALS) assert.doesNotMatch(source, literal);
    }
});

test('D-tokens-1: norms-bridge keeps group and act on Anvatrix ink/surface', () => {
    assert.match(code(stock), /\.stock-norms-page/);
    assert.match(code(stock), /var\(--ink\)/);
    assert.match(code(stock), /var\(--surface-sunken\)/);
    assert.doesNotMatch(code(stock), /--gold|--emerald/);
});

test('sales-overview-bridge keeps caps tracking tokens', () => {
    assert.match(code(salesOverview), /letter-spacing:\s*var\(--letter-spacing-caps-/);
    assert.match(code(salesOverview), /\.sov-entity__name \{[^}]*letter-spacing: 0\.02em/);
});

test('vendor layer: waiting pills and selected cards use semantic tokens', () => {
    assert.match(rules(vendorsCss, '.vnx-pill--waiting'), /var\(--warning-soft\)/);
    assert.match(rules(vendorsCss, '.vnx .vp-card.is-selected'), /var\(--surface-selected\)/);
    assert.match(rules(vendorsCss, '.vnx .vp-card.is-selected'), /var\(--ink\)/);
});

test('OrderPeekDrawer no longer imports deleted vendors-pages.css', () => {
    assert.doesNotMatch(peek, /import\s+['"][^'"]*vendors-pages\.css['"]/);
});

test('Anvatrix tokens keep Roboto Condensed only', () => {
    assert.match(tokens, /font-family: "Roboto Condensed"/);
    assert.doesNotMatch(code(tokens), /Oswald|Italiana|Cormorant|Manrope/i);
});
