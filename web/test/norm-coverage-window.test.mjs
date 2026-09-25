/* OB-06 (OWNER_DECISIONS batch 10, 20-Sep-2026) — the Norm Coverage note
 * speaks for the APPLIED FILTER WINDOW.
 *
 *   The note under the provenance chips must say which window every figure and
 *   the stock time cover, and it must stay honest while the filter changes.
 *   Both facts come from report.filters — the selection the SERVER answered —
 *   never from the dropdowns, so a report still in hand is never relabelled
 *   with a selection it was not measured for.
 *
 *   coverageWindowText(report)              the window the report answers
 *   coverageWindowStale(report, selection)  the controls have moved on
 *   keepReportWithinCategory(main)          the placeholder that keeps that
 *                                           report in hand while the new one
 *                                           loads, within one category only
 *
 * Built with the repo's esbuild exactly as design-r1-g4-shared-states.test.mjs
 * does (CSS as empty, JSX compiled). Nothing is written to disk.
 *
 *   node --test web/test/norm-coverage-window.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const { buildSync } = createRequire(import.meta.url)('esbuild');

const entry = `
export { coverageWindowText, coverageWindowStale, keepReportWithinCategory } from './src/pages/stock/components/NormCoverageSection.jsx';
`;
const bundle = buildSync({
    stdin: { contents: entry, resolveDir: path.resolve(here, '..'), loader: 'js' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    jsx: 'automatic',
    loader: { '.css': 'empty', '.jsx': 'jsx', '.svg': 'empty', '.png': 'empty', '.webp': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(pathToFileURL(path.resolve(here, '..', 'package.json')).href)});` },
    logLevel: 'silent',
});
const { coverageWindowText, coverageWindowStale, keepReportWithinCategory } = await import(
    `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const BRANCHES = [{ id: 1, code: 'S01', name: 'Sector 1' }, { id: 18, code: 'N18', name: 'Sector 18' }];
const PRODUCTS = [{ id: 6, name: 'Ring' }, { id: 7, name: 'Chain' }];
/* The shape getNormCoverage returns: filters is the server's echo of what it
   actually measured, branches the whole roster, products the category's. */
const report = (filters) => ({ branches: BRANCHES, products: PRODUCTS, filters: { branch_ids: [], norm_product_id: null, data_health: null, over_norm_only: false, ...filters } });

test('OB-06: the note names the window the server answered, showroom, product and status', () => {
    assert.equal(coverageWindowText(report({})), 'all showrooms · all products · all slabs');
    assert.equal(coverageWindowText(report({ branch_ids: [18] })), 'N18 · all products · all slabs');
    assert.equal(coverageWindowText(report({ branch_ids: [1], norm_product_id: 7 })), 'S01 · Chain · all slabs');
    assert.equal(coverageWindowText(report({ branch_ids: [1, 18] })), 'S01, N18 · all products · all slabs');
    for (const [health, word] of [['ready', 'data ready'], ['blocked', 'blocked'], ['stale', 'stock expired'],
        ['unreviewed', 'scope not reviewed'], ['norm_missing', 'no norm configured'], ['norm_zero', 'norm set to zero']]) {
        assert.equal(coverageWindowText(report({ data_health: health })), `all showrooms · all products · ${word}`, health);
    }
    /* over_norm_only is its own window, not a data-health one. */
    assert.equal(coverageWindowText(report({ over_norm_only: true })), 'all showrooms · all products · over norm');
    /* A showroom or product the report does not name is still named honestly by
       its id, never silently dropped from the window. */
    assert.equal(coverageWindowText(report({ branch_ids: [99], norm_product_id: 42 })), 'showroom 99 · product 42 · all slabs');
    /* No report, or one without the server's filters echo: no claim at all. */
    assert.equal(coverageWindowText(null), null);
    assert.equal(coverageWindowText({ branches: BRANCHES }), null);
});

test('OB-06: the window is stale exactly while the controls differ from the report the figures came from', () => {
    const selection = (extra = {}) => ({ branchId: 'all', productId: 'all', show: 'all', ...extra });
    assert.equal(coverageWindowStale(report({}), selection()), false, 'the report answers this selection');
    assert.equal(coverageWindowStale(report({}), selection({ branchId: '18' })), true, 'a new showroom is not loaded yet');
    assert.equal(coverageWindowStale(report({ branch_ids: [18] }), selection({ branchId: '18' })), false);
    assert.equal(coverageWindowStale(report({ branch_ids: [18] }), selection()), true, 'clearing the showroom is not loaded yet');
    assert.equal(coverageWindowStale(report({ branch_ids: [1, 18] }), selection({ branchId: '18' })), true, 'a wider window is not this selection');
    assert.equal(coverageWindowStale(report({ norm_product_id: 7 }), selection({ productId: '7' })), false);
    assert.equal(coverageWindowStale(report({ norm_product_id: 7 }), selection({ productId: '6' })), true);
    assert.equal(coverageWindowStale(report({ data_health: 'blocked' }), selection({ show: 'blocked' })), false);
    assert.equal(coverageWindowStale(report({ data_health: 'blocked' }), selection({ show: 'stale' })), true);
    assert.equal(coverageWindowStale(report({ over_norm_only: true }), selection({ show: 'over' })), false);
    assert.equal(coverageWindowStale(report({ over_norm_only: true }), selection()), true);
    assert.equal(coverageWindowStale(report({ data_health: 'ready' }), selection({ show: 'over' })), true);
    /* Nothing to compare: never a false alarm. */
    assert.equal(coverageWindowStale(null, selection()), false);
    assert.equal(coverageWindowStale(report({}), null), false);
});

test('OB-06: the note itself carries the window sentence, and no other copy moved', () => {
    const source = fs.readFileSync(path.resolve(here, '..', 'src/pages/stock/components/NormCoverageSection.jsx'), 'utf8');
    /* "on this card", not "above": the note renders inside .norm-coverage__chips,
       so the KPI cards and the table it speaks for are BELOW it. */
    assert.match(source, /Every figure on this card, and the stock time, covers the filter applied: \$\{windowText\}\./,
        'the note says which window it covers');
    assert.doesNotMatch(source, /Every figure above/, 'the note never points at a part of the card that holds no figures');
    /* PREMISE CHANGE, stated openly (24-Sep-2026): the Cursor rebuild moved
       this card onto the Anvatrix layer. The clause is now a ternary with an
       explicit '' (it was `a && b && '…'`, which could render `false`), and
       the notes are <p className="ax-muted" role="note"> rather than
       .norm-coverage__note, with the stock-time provenance as its own note
       instead of the .norm-coverage__asof chip. The rules are unchanged:
       the window sentence lives in the slab-rule note, there are still
       exactly two explanatory notes plus the provenance line, and the
       window is never appended to the provenance. */
    assert.match(source, /windowText && windowStale \? ' Your new selection is still loading\.' : ''/,
        'and says so while the controls have moved on');
    assert.match(source, /coverageWindowStale\(report, \{ branchId, productId, show \}\)/,
        'staleness compares the live controls with the report in hand');
    /* Without placeholderData the query key change empties `data`, so there is
       no previous report to speak for: the window sentence AND the "still
       loading" clause would both be dead code (behaviour proved in the test
       below; here only that the coverage read actually passes it). */
    assert.match(source, /\{ placeholderData: keepReportWithinCategory\(main\) \}/,
        'the previous report really is in hand while a new selection loads');
    /* keepReportWithinCategory reads queryKey[4]; pin the key shape so that
       index cannot drift away from the filter object unnoticed. */
    assert.match(source, /useApiQuery\(\['stock', 'norm-coverage', user\?\.id, user\?\.role, \{ main, branchId, productId, show, page \}\]/,
        'the filter object is still the fifth element of the coverage query key');
    /* The window sentence lives in the existing note. The provenance chip's
       visible text and the two-note layout are pinned by
       norm-coverage-page.browser.mjs, so neither may grow a third note or a
       longer chip. */
    const notes = [...source.matchAll(/<p className="ax-muted" role="note">([\s\S]*?)<\/p>/g)].map((m) => m[1]);
    assert.equal(notes.length, 3, 'the provenance line, the slab rule (with the window) and the formula — no third explanatory note');
    const [asof, slabRule, formula] = notes;
    assert.match(asof, /Verified stock/, 'the provenance line is still there');
    assert.doesNotMatch(asof, /windowText/, 'the window is not appended to the provenance line');
    assert.match(slabRule, /windowText/, 'the window sentence sits in the slab-rule note');
    assert.match(formula, /never read as zero/);
    assert.doesNotMatch(formula, /windowText/);
});

/* The review that followed the first build found the "still loading" clause
   unreachable: the coverage query keys on the controls and passed no
   placeholderData, so `data` was undefined the instant anything changed and
   the note rendered neither sentence. This is the behaviour that fixes it,
   tested by calling the placeholder the query actually passes. */
test('OB-06: the report the figures came from stays in hand while a new selection loads, within one category', () => {
    const keep = keepReportWithinCategory('gold-plain');
    const previous = report({ branch_ids: [18] });
    const keyFor = (main, filters) => ({ queryKey: ['stock', 'norm-coverage', 7, 'admin', { main, ...filters }] });

    /* A new showroom, product, status or page in the SAME category: the
       previous report is still the one the figures belong to. */
    assert.equal(keep(previous, keyFor('gold-plain', { branchId: '18', productId: 'all', show: 'all', page: 1 })), previous);
    assert.equal(keep(previous, keyFor('gold-plain', { branchId: 'all', productId: '7', show: 'over', page: 3 })), previous);
    /* Another main category: dropped, because report.filters never echoes the
       category — Diamond figures must not sit under Gold plain for a moment. */
    assert.equal(keep(previous, keyFor('diamond-jewellery', { branchId: 'all' })), undefined);
    /* Nothing to keep, or a key shape this cannot read: the card falls back to
       its plain loading state rather than guessing. */
    assert.equal(keep(undefined, keyFor('gold-plain', {})), undefined);
    assert.equal(keep(previous, undefined), undefined);
    assert.equal(keep(previous, { queryKey: ['stock', 'norm-coverage'] }), undefined);
    assert.equal(keepReportWithinCategory(undefined)(previous, keyFor('gold-plain', {})), undefined,
        'an undefined category never matches a real one');
});
