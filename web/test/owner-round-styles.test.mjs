/* Owner-round style pins, retargeted for Anvatrix. theme.css / norms-editor.css /
 * dashboard.css / vendors-pages.css / crm-pages.css are gone.
 *   node --test web/test/owner-round-styles.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
const rule = (css, selector) => {
    const source = code(css);
    const match = source.match(new RegExp(`(^|[}\\n])\\s*${escape(selector)}\\s*\\{([^}]*)\\}`));
    assert.ok(match, `rule ${selector} exists`);
    return match[2];
};

const shared = read('src/components/shared/shared.css');
const globals = read('src/styles/globals.css');
const normsEditor = read('src/anvatrix/norms-bridge.css');
const tokens = read('src/anvatrix/design/tokens.css');
const layer = read('src/anvatrix/layer.css');
const crm = read('src/anvatrix/crm-bridge.css');

test('OB-01: daily ledger moved onto Anvatrix', () => {
    const page = read('src/pages/stock/DailyLedgerDashboard.jsx');
    assert.match(page, /PageHeader|<Surface/);
    assert.doesNotMatch(page, /daily-ledger\.css/);
    assert.equal(fs.existsSync(new URL('../src/styles/daily-ledger.css', import.meta.url)), false);
});

test('OB-06: norm-weight confidence still distinguishes high vs fallback', () => {
    assert.match(globals + shared + normsEditor, /ng-norm-weight\.is-(high|fallback)/);
    if (code(globals).includes('.ng-stack .ng-norm-weight.is-fallback')) {
        assert.match(rule(globals, '.ng-stack .ng-norm-weight.is-fallback'), /var\(--warning/);
    }
});

test('OB-08: pill-danger and pill-info read semantic tokens', () => {
    const danger = rule(globals, '.pill-danger');
    assert.match(danger, /var\(--danger-soft\)/);
    assert.match(danger, /var\(--danger\)/);
    const info = rule(globals, '.pill-info');
    assert.match(info, /var\(--/);
});

test('OB-08: danger/info tokens exist across themes in Anvatrix tokens', () => {
    const theme = code(tokens);
    for (const token of ['--danger', '--danger-soft', '--brand-ink', '--brand-soft']) {
        const definitions = [...theme.matchAll(new RegExp(`${token}:\\s*[^;]+;`, 'g'))];
        assert.ok(definitions.length >= 1, `${token} is defined`);
    }
});

test('deleted Pearl sheets stay deleted', () => {
    for (const file of [
        'src/styles/theme.css',
        'src/styles/dashboard.css',
        'src/styles/vendors-pages.css',
        'src/styles/crm-pages.css',
        'src/pages/stock/norms-editor.css',
    ]) {
        assert.equal(fs.existsSync(new URL(`../${file}`, import.meta.url)), false, file);
    }
});

test('Anvatrix bridges are the homes for norms, CRM and vendor chrome', () => {
    assert.match(code(normsEditor), /\.stock-norms-page/);
    assert.match(code(crm), /\.crx /);
    assert.match(code(layer), /\.vnx /);
});

test('Anvatrix tokens keep Roboto Condensed only', () => {
    assert.match(tokens, /font-family: "Roboto Condensed"/);
    assert.doesNotMatch(code(tokens), /Oswald|Italiana|Cormorant|Manrope/i);
});

test('OB-27: shared focus rings do not reintroduce --gold', () => {
    assert.doesNotMatch(code(shared), /:focus-visible[^{]*\{[^}]*var\(--gold/);
    assert.doesNotMatch(code(globals), /:focus-visible[^{]*\{[^}]*var\(--gold/);
});
