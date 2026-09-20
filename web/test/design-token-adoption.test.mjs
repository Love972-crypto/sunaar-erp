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

const theme = await read('src/styles/theme.css');
/* The :root block holds the light (default) scale; the tokens below are not
   theme-dependent, so they must live there and nowhere else. */
const rootBlock = theme.slice(theme.indexOf(':root {'), theme.indexOf(':root[data-theme="system-dark"]'));

const TRACKED = [
    'src/components/shared/section-card.css',
    'src/styles/sales-overview.css',
    'src/styles/crm-pages.css',
    'src/components/shared/brand-loader.css',
];

/** { '--letter-spacing-caps-08': 0.08, ... } from the :root block. */
const capsTokens = Object.fromEntries([...rootBlock.matchAll(/(--letter-spacing-caps-\d+):\s*([\d.]+)em;/g)]
    .map(([, name, value]) => [name, Number(value)]));

/** Strip comments so a quoted old value in a comment never counts. */
const code = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

test('theme: each caps token is named by its hundredths of an em, so a swap keeps the geometry', () => {
    const names = Object.keys(capsTokens);
    assert.ok(names.length >= 9, `caps tokens found in :root: ${names.join(', ')}`);
    for (const [name, value] of Object.entries(capsTokens)) {
        const hundredths = Number(name.split('-').pop());
        assert.equal(Math.round(value * 100), hundredths, `${name} is ${value}em`);
    }
    assert.match(rootBlock, /--font-weight-light:\s*300;/);
    assert.match(rootBlock, /--space-2-5:\s*0\.625rem;/);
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
        ['src/components/shared/section-card.css', '.sov-card__title {', 'caps-04'],
        ['src/components/shared/section-card.css', '.sov-card__sub {', 'caps-08'],
        ['src/components/shared/section-card.css', '.sov-pager__btn {', 'caps-05'],
        ['src/styles/sales-overview.css', '.sov-tr--head {\n', 'caps-10'],
        ['src/styles/sales-overview.css', '.sov-tr--head { font-size: var(--fs-3xs);', 'caps-03'],
        ['src/styles/sales-overview.css', '.sov-code {', 'caps-08'],
        ['src/styles/sales-overview.css', '.sov-legend__item {', 'caps-06'],
        ['src/styles/crm-pages.css', '.crx .crx-bar__label {', 'caps-03'],
        ['src/styles/crm-pages.css', '.crx .crx-metrics span {', 'caps-09'],
        ['src/styles/crm-pages.css', '.crx .crx-total .crx-total__label {', 'caps-10'],
        ['src/styles/crm-pages.css', '.crx .crx-pill {', 'caps-06'],
        ['src/styles/crm-pages.css', '.crx .crx-badge {', 'caps-08'],
        ['src/styles/crm-pages.css', '.crx .celeb-issues__block h4 {', 'caps-06'],
        ['src/components/shared/brand-loader.css', '.brand-loader__label {', 'caps-18'],
        ['src/components/shared/brand-loader.css', '.brand-loader .brand-loader__brand .brand-line {', 'caps-22'],
    ];
    for (const [file, selector, token] of expected) {
        const css = await read(file);
        const start = css.indexOf(selector);
        assert.ok(start >= 0, `${file}: rule ${selector.trim()} exists`);
        const rule = css.slice(start, css.indexOf('}', start));
        assert.match(rule, new RegExp(`letter-spacing:\\s*var\\(--letter-spacing-${token}\\);`), `${file} ${selector.trim()} → ${token}`);
    }
    /* 0.02em has no caps token and stays a literal. */
    assert.match(code(await read('src/styles/sales-overview.css')), /\.sov-entity__name \{[^}]*letter-spacing: 0\.02em;/);
    /* The loader wordmark's optical-centring indent tracks the same token. */
    assert.match(await read('src/components/shared/brand-loader.css'), /text-indent:\s*var\(--letter-spacing-caps-22\);/);
});

test('crm-pages: the light meta weight reads --font-weight-light, no bare 300', async () => {
    const css = code(await read('src/styles/crm-pages.css'));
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
    assert.match(drawer, /\.opd-banner \{[^}]*padding: var\(--space-2-5\) var\(--space-3\);/);
});

test('vendor-turn fixture checks the spacing scale instead of banning --space-2-5', async () => {
    const fixture = await read('test/vendor-turn.browser.mjs');
    assert.doesNotMatch(fixture, /doesNotMatch\(cssSource, \/--space-2-5\//);
    assert.match(fixture, /definedSpaces/);
    /* The same check, run here: every --space-* vendor-turn.css reads exists. */
    const defined = new Set([...rootBlock.matchAll(/^\s*(--space-[\w-]+)\s*:/gm)].map((m) => m[1]));
    const used = [...new Set([...(await read('src/styles/vendor-turn.css')).matchAll(/var\(\s*(--space-[\w-]+)/g)].map((m) => m[1]))];
    assert.ok(used.length > 0);
    assert.deepEqual(used.filter((token) => !defined.has(token)), []);
});
