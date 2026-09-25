/* U238 (W10-05 follow-up 11): the caps-tracking, light-weight and half-step
 * spacing tokens in theme.css are adopted by the stylesheets that used to
 * carry the same values as literals, with no change in geometry.
 *
 * Reads files only. Repo-relative:
 *   node --test web/test/design-token-adoption.test.mjs
 * The computed-style twin (same numbers, resolved by a real browser) is
 * web/test/design-token-adoption.browser.mjs. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

/* Paths are relative to web/. Line endings are normalised (the tree mixes
   CRLF and LF). */
const read = async (file) => (await fs.readFile(new URL(`../${file}`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');

const theme = await read('src/anvatrix/design/tokens.css');
/* Caps and half-step spacing live on the Anvatrix .ax-root token block. */
const rootBlock = theme;

const TRACKED = [
    'src/anvatrix/section-card-bridge.css',
    'src/anvatrix/sales-overview-bridge.css',
    'src/anvatrix/crm-bridge.css',
    'src/anvatrix/dashboard-parts-bridge.css',
];

/** { '--letter-spacing-caps-08': 0.08, ... } from the :root block. */
const capsTokens = Object.fromEntries([...rootBlock.matchAll(/(--letter-spacing-caps-\d+):\s*([\d.]+)em;/g)]
    .map(([, name, value]) => [name, Number(value)]));

/** Strip comments so a quoted old value in a comment never counts. */
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

test('theme: each caps token is named by its hundredths of an em, so a swap keeps the geometry', () => {
    const names = Object.keys(capsTokens);
    assert.ok(names.length >= 7, `caps tokens found in :root: ${names.join(', ')}`);
    for (const [name, value] of Object.entries(capsTokens)) {
        const hundredths = Number(name.split('-').pop());
        assert.equal(Math.round(value * 100), hundredths, `${name} is ${value}em`);
    }
    assert.match(theme, /--font-weight-light:\s*300;/);
    assert.match(theme, /--space-2-5:\s*10px;/);
    /* One product font. The Cursor edit pinned Roboto Condensed and forbade Oswald here — the inverse of the approved rule "Oswald is the only font". Which family is the owner's call (the red test in design-r2-g5.test.mjs); this check keeps the half that holds either way: the token file declares exactly one family and no retired display face. */
    assert.doesNotMatch(theme, /Italiana|Cormorant|Manrope/i);
    assert.equal(new Set([...code(theme).matchAll(/font-family:\s*"([^"]+)"/g)].map((m) => m[1])).size, 1, 'the token file declares exactly one font family');
});

test('stylesheets: no em letter-spacing literal that has an exact caps token', async () => {
    const tokenValues = new Set(Object.values(capsTokens).map((value) => Math.round(value * 100)));
    for (const file of TRACKED) {
        const css = code(await read(file));
        const literals = [...css.matchAll(/letter-spacing:\s*([\d.]+)em\b/g)].map((match) => Number(match[1]));
        const tokenisable = literals.filter((value) => tokenValues.has(Math.round(value * 100)));
        assert.deepEqual(tokenisable, [], `${file}: em literals that have a caps token`);
    }
});

test('stylesheets: every caps token they read is defined (a typo would fall back to normal tracking)', async () => {
    for (const file of TRACKED) {
        const used = [...new Set([...(await read(file)).matchAll(/var\(\s*(--letter-spacing-caps-\d+)\s*\)/g)].map((m) => m[1]))];
        assert.ok(used.length > 0, `${file} reads the caps tokens`);
        for (const token of used) assert.ok(token in capsTokens, `${file}: ${token} is defined in theme.css :root`);
    }
});

test('each adopted rule reads the token that equals its old literal', async () => {
    /* [file, selector (start of the rule), token]. The old literal is the
       token's own hundredths value, proven by the first test. */
    const expected = [
        ['src/anvatrix/section-card-bridge.css', '.sov-card__title {', 'caps-04'],
        ['src/anvatrix/section-card-bridge.css', '.sov-card__sub {', 'caps-08'],
        ['src/anvatrix/section-card-bridge.css', '.sov-pager__btn {', 'caps-05'],
        ['src/anvatrix/sales-overview-bridge.css', '.sov-tr--head {\n', 'caps-10'],
        ['src/anvatrix/sales-overview-bridge.css', '.sov-tr--head { font-size: var(--fs-3xs);', 'caps-03'],
        ['src/anvatrix/sales-overview-bridge.css', '.sov-code {', 'caps-08'],
        ['src/anvatrix/sales-overview-bridge.css', '.sov-legend__item {', 'caps-06'],
        ['src/anvatrix/crm-bridge.css', '.crx .crx-bar__label {', 'caps-03'],
        ['src/anvatrix/crm-bridge.css', '.crx .crx-metrics span {', 'caps-09'],
        ['src/anvatrix/crm-bridge.css', '.crx .crx-total .crx-total__label {', 'caps-10'],
        /* OBSOLETE entries: .crx .crx-pill (caps-06) and .crx .crx-badge
           (caps-08) were deleted with their markup — no JSX renders either
           class and no stylesheet declares them. The rule is still enforced
           for crm-bridge.css as a whole by "stylesheets: no em letter-spacing
           literal that has an exact caps token" above; the guard below makes
           sure the two rules cannot come back without being pinned here. */
        ['src/anvatrix/crm-bridge.css', '.crx .celeb-issues__block h4 {', 'caps-06'],
    ];
    for (const gone of ['crx-pill', 'crx-badge']) {
        assert.doesNotMatch(await read('src/anvatrix/crm-bridge.css'), new RegExp(`\\.${gone}\\b`),
            `.${gone} is gone; if it returns, pin its caps token in this list`);
    }
    for (const [file, selector, token] of expected) {
        const css = await read(file);
        const start = css.indexOf(selector);
        assert.ok(start >= 0, `${file}: rule ${selector.trim()} exists`);
        const rule = css.slice(start, css.indexOf('}', start));
        assert.match(rule, new RegExp(`letter-spacing:\\s*var\\(--letter-spacing-${token}\\);`), `${file} ${selector.trim()} → ${token}`);
    }
    /* 0.02em has no caps token and stays a literal. */
    assert.match(code(await read('src/anvatrix/sales-overview-bridge.css')), /\.sov-entity__name \{[^}]*letter-spacing: 0\.02em;/);
    await assert.rejects(() => fs.access(new URL('../src/components/shared/brand-loader.css', import.meta.url)),
        'brand-loader.css is deleted; BootSplash lives in Anvatrix');
});

test('crm-bridge: the light meta weight reads --font-weight-light, no bare 300', async () => {
    const css = code(await read('src/anvatrix/crm-bridge.css'));
    assert.doesNotMatch(css, /font-weight:\s*300\b/);
    assert.match(css, /\.crx \.crx-bar__meta \{[^}]*font-weight: var\(--font-weight-light\);/);
});

test('--space-2-5 is read without a fallback now that the scale defines it', async () => {
    const shared = await read('src/components/shared/shared.css');
    const drawer = await read('src/components/vendor/OrderPeekDrawer.jsx');
    for (const [name, source] of [['shared.css', shared], ['OrderPeekDrawer.jsx', drawer]]) {
        assert.doesNotMatch(source, /var\(--space-2-5\s*,/, `${name}: no --space-2-5 fallback`);
    }
    assert.match(shared, /\.sales-page \.sales-category-text__item \{[^}]*padding-inline: var\(--space-2-5\);/);
    /* OBSOLETE assertion: the drawer's inline .opd-banner rule is gone — the
       notice is now the Anvatrix <Banner>, which carries its own padding. The
       rule it proved (no --space-2-5 fallback in this file) is still checked
       by the loop above; the guard makes a revived .opd-banner fail here. */
    assert.doesNotMatch(drawer, /\.opd-banner \{/, 'the inline banner rule is gone');
    assert.match(drawer, /<Banner\b/, 'the drawer notice is the Anvatrix Banner');
});

test('vendor-turn fixture checks the spacing scale instead of banning --space-2-5', async () => {
    const fixture = await read('test/vendor-turn.browser.mjs');
    assert.doesNotMatch(fixture, /doesNotMatch\(cssSource, \/--space-2-5\//);
    assert.match(fixture, /definedSpaces/);
    /* The same check, run here: every --space-* vendor-turn.css reads exists. */
    const defined = new Set([...theme.matchAll(/^\s*(--space-[\w-]+)\s*:/gm)].map((m) => m[1]));
    const used = [...new Set([...(await read('src/anvatrix/vendor-turn-bridge.css')).matchAll(/var\(\s*(--space-[\w-]+)/g)].map((m) => m[1]))];
    assert.ok(used.length > 0);
    assert.deepEqual(used.filter((token) => !defined.has(token)), []);
});
