/* The exact ₹ behind compact figures (RESTORE_LIST "shared causes" #4).
 *
 * The Cursor rewrite (724b0c0) rendered every tile and list-card figure as a
 * compact ₹1.2L with no way to read the exact rupees; the old pages carried
 * them in a hover title. The anvatrix <Stat> and <RecordList> in
 * src/anvatrix/Data.jsx now take an optional exact figure:
 *
 *   <Stat ... exact="₹1,23,456" />        → title on the value, attribute only
 *   items: [{ ..., figure, exact, exactLabel }]
 *                                          → title on the figure, and (a phone
 *                                            has no hover) the first fact of
 *                                            the opened card
 *
 * Unused, both render exactly the markup they rendered before, so the approved
 * look cannot move. A "Loading" / "No data" tile, or a card with no figure,
 * never carries a number.
 *
 * Rendered on the server with the repo's esbuild (CSS as empty, React bundled
 * in). Nothing is written to disk, no browser, no server:
 *   node --test web/test/anvatrix-exact-figure.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.resolve(here, '..');
const { buildSync } = createRequire(import.meta.url)('esbuild');

const bundle = buildSync({
    stdin: {
        contents: `import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Stat, RecordList } from './src/anvatrix/Data.jsx';
export const stat = (props) => renderToStaticMarkup(createElement(Stat, props));
export const list = (props) => renderToStaticMarkup(createElement(RecordList, props));`,
        resolveDir: web,
        loader: 'jsx',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    jsx: 'automatic',
    loader: { '.css': 'empty', '.jsx': 'jsx', '.svg': 'empty', '.png': 'empty', '.webp': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(pathToFileURL(path.resolve(web, 'package.json')).href)});` },
    logLevel: 'silent',
});
const { stat, list } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const valueOf = (html) => {
    const match = html.match(/<div class="ax-stat-value[^"]*"[^>]*>/);
    assert.ok(match, 'the tile renders its value');
    return match[0];
};
const figureOf = (html) => {
    const match = html.match(/<span class="ax-list-figure"[^>]*>/);
    assert.ok(match, 'the card renders its figure');
    return match[0];
};
/* Everything from the opened card's fact grid onward. */
const factsOf = (html) => {
    const open = '<div class="ax-list-facts">';
    const at = html.indexOf(open);
    return at < 0 ? '' : html.slice(at + open.length);
};

/* The markup both components rendered before `exact` existed (taken from
   Data.jsx as it stood, byte for byte). Unused, nothing may change. */
const STAT_BEFORE = '<div class="ax-stat"><div class="ax-stat-eyebrow">Sales</div><div class="ax-stat-value">₹1.2L</div><div class="ax-stat-foot"><span>This month</span></div></div>';
const card = { id: 'b1', title: 'Rajouri Garden', meta: 'N18', figure: '₹1.2L', facts: [{ k: 'Bills', v: '14' }] };

test('an unused Stat renders the markup it always did', () => {
    assert.equal(stat({ label: 'Sales', value: '₹1.2L', caption: 'This month' }), STAT_BEFORE);
    assert.equal(stat({ label: 'Sales', value: '₹1.2L', caption: 'This month', exact: undefined }), STAT_BEFORE);
    assert.equal(stat({ label: 'Sales', value: '₹1.2L', caption: 'This month', exact: '' }), STAT_BEFORE);
});

test('Stat exact becomes the hover title of the compact value, and only that', () => {
    const html = stat({ label: 'Sales', value: '₹1.2L', caption: 'This month', exact: '₹1,23,456' });
    assert.equal(valueOf(html), '<div class="ax-stat-value" title="₹1,23,456">');
    assert.equal(html, STAT_BEFORE.replace('<div class="ax-stat-value">', '<div class="ax-stat-value" title="₹1,23,456">'),
        'the title is the only difference: no new element, class or text');
});

test('a real zero still carries its exact figure', () => {
    assert.match(valueOf(stat({ label: 'Returns', value: '₹0', exact: '₹0' })), /title="₹0"/);
    assert.match(valueOf(stat({ label: 'Bills', value: 0, exact: 0 })), /title="0"/);
});

test('a Loading / No data tile never carries a number', () => {
    for (const missing of ['Loading', 'No data', 'Target not set']) {
        const html = stat({ label: 'Sales', value: '₹1.2L', missing, exact: '₹1,23,456' });
        assert.equal(valueOf(html), '<div class="ax-stat-value ax-stat-missing">', `${missing}: no title`);
        assert.ok(!html.includes('1,23,456'), `${missing}: the exact figure is nowhere in the tile`);
    }
    assert.ok(!stat({ label: 'Sales', value: null, exact: '₹1,23,456' }).includes('title='), 'no value, no exact');
});

test('an unused RecordList card renders the markup it always did', () => {
    const before = list({ items: [card] });
    assert.ok(!before.includes('title='), 'no title anywhere');
    assert.ok(!before.includes('data-exact'), 'no exact line');
    assert.equal(list({ items: [{ ...card, exact: null }] }), before);
    assert.equal(list({ items: [{ ...card, exact: '' }] }), before);
    assert.match(figureOf(before), /^<span class="ax-list-figure">$/);
});

test('a card exact is the figure hover title and the first fact of the opened card', () => {
    const html = list({ items: [{ ...card, exact: '₹1,23,456' }], openId: 'b1' });
    assert.equal(figureOf(html), '<span class="ax-list-figure" title="₹1,23,456">');
    assert.match(html, /data-open="true"/);
    const facts = factsOf(html);
    assert.ok(facts.startsWith('<div data-exact=""><div class="ax-list-fact-k">Exact value</div><div class="ax-list-fact-v">₹1,23,456</div></div>'),
        `the exact line leads the facts, in the existing fact look (${facts})`);
    assert.match(facts, /<div class="ax-list-fact-k">Bills<\/div><div class="ax-list-fact-v">14<\/div>/, 'the page facts follow, unchanged');
    assert.equal(html.match(/1,23,456/g).length, 2, 'title + one visible line, nothing more');
});

test('the exact line is inside the collapsible body, so a closed card shows only the hover', () => {
    const html = list({ items: [{ ...card, exact: '₹1,23,456' }] });
    assert.match(html, /data-open="false"/);
    const head = html.slice(html.indexOf('<button'), html.indexOf('</button>'));
    assert.ok(!head.includes('Exact value'), 'the row head gains no text');
    const body = html.slice(html.indexOf('class="ax-list-body"'));
    assert.ok(body.includes('Exact value'), 'the line lives in the body the card opens');
});

test('exactLabel renames the line, false keeps the exact hover-only', () => {
    assert.match(factsOf(list({ items: [{ ...card, exact: '1,234 bills', exactLabel: 'Exact count' }] })),
        /<div class="ax-list-fact-k">Exact count<\/div><div class="ax-list-fact-v">1,234 bills<\/div>/);
    const hoverOnly = list({ items: [{ ...card, exact: '₹1,23,456', exactLabel: false }] });
    assert.equal(figureOf(hoverOnly), '<span class="ax-list-figure" title="₹1,23,456">');
    assert.equal(hoverOnly, list({ items: [card] }).replace('<span class="ax-list-figure">', '<span class="ax-list-figure" title="₹1,23,456">'),
        'hover-only differs from unused by the title alone');
});

test('a card with no facts still shows its exact line when opened', () => {
    const html = list({ items: [{ id: 'x', title: 'Kitty', figure: '₹4.5K', exact: '₹4,512' }], openId: 'x' });
    assert.match(factsOf(html), /Exact value<\/div><div class="ax-list-fact-v">₹4,512/);
});

test('no figure, no exact: a card never shows a number it does not display', () => {
    const html = list({ items: [{ id: 'y', title: 'N18', facts: [{ k: 'Bills', v: '3' }], exact: '₹9,999' }], openId: 'y' });
    assert.ok(!html.includes('9,999'), 'the exact figure appears nowhere');
    assert.ok(!html.includes('data-exact'), 'no exact line');
});
