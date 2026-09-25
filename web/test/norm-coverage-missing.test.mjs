/* Norm Coverage: a missing count is never shown as zero (24-Sep-2026).
 *
 *   The page formatted every count with Number(n || 0), so a figure the report
 *   did not carry - a slab total whose sum is unknown, a vendor-item count, one
 *   of the KPI tiles - printed as a confident 0. On a stock page a false 0 reads
 *   as "nothing to order" or "nothing blocked". OWNER_DECISIONS keeps "missing
 *   data is never shown as zero" (restated in batch 18, which approved the owner's
 *   new design and changed nothing about honesty of figures). A real 0 is still 0.
 *
 * Built with the repo's esbuild exactly as norm-coverage-window.test.mjs does.
 *
 *   node --test web/test/norm-coverage-missing.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const { buildSync } = createRequire(import.meta.url)('esbuild');
const SOURCE = path.resolve(here, '..', 'src', 'pages', 'stock', 'components', 'NormCoverageSection.jsx');

const bundle = buildSync({
    stdin: { contents: `export { knownTotal } from './src/pages/stock/components/NormCoverageSection.jsx';`,
        resolveDir: path.resolve(here, '..'), loader: 'js' },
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
const { knownTotal } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

test('a slab total whose sum is missing is unknown, never "0 pcs"', () => {
    assert.equal(knownTotal({ sum: null, unknown_rows: 0 }, 5), null, 'missing sum');
    assert.equal(knownTotal({ sum: undefined, unknown_rows: 0 }, 5), null, 'absent sum');
    assert.equal(knownTotal({ sum: '', unknown_rows: 0 }, 5), null, 'empty sum');
    assert.equal(knownTotal({ sum: 'not a number', unknown_rows: 0 }, 5), null, 'unreadable sum');
});

test('a real zero is still zero, and real figures keep the Indian grouping', () => {
    assert.equal(knownTotal({ sum: 0, unknown_rows: 0 }, 5), '0 pcs');
    assert.equal(knownTotal({ sum: '0', unknown_rows: 0 }, 5), '0 pcs');
    assert.equal(knownTotal({ sum: 12, unknown_rows: 0 }, 5), '12 pcs');
    assert.equal(knownTotal({ sum: 120000, unknown_rows: 0 }, 5), '1,20,000 pcs');
});

test('the rules knownTotal already had are unchanged', () => {
    assert.equal(knownTotal(null, 5), null, 'no entry');
    assert.equal(knownTotal({ sum: 40, unknown_rows: 5 }, 5), null, 'every row unknown');
});

test('the KPI tiles and the vendor-item count cannot print a missing figure as 0', () => {
    const source = fs.readFileSync(SOURCE, 'utf8');
    // Match the code shape (an arrow returning the coercion), not the explanatory comment
    // that names the old form.
    assert.doesNotMatch(source, /=>\s*Number\(\s*n\s*\|\|\s*0\s*\)/, 'the formatter must not coerce a missing count to 0');
    for (const field of ['open_for_ordering', 'over_norm_rows', 'blocked_rows']) {
        assert.match(source, new RegExp(`countStat\\(totals, '${field}'\\)`), `${field} goes through countStat`);
    }
    assert.match(source, /v: fmtN\(row\.matching_vendor_items\) \?\? MISSING\.noData/, 'vendor items say No data when missing');
});
