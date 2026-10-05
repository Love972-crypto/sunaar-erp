/* Category Norms TOTALS (owner decisions, 24-Sep-2026 and 5-Oct-2026).
 *
 * Owner decision 5-Oct-2026 (OWNER_DECISIONS batch 26), replacing the 24-Sep
 * rule: the owner reported "Diff ≠ Actual − Norm" and chose "sirf jahan dono
 * hain". A TOTAL counts only the cells that show a difference; its AUTO NORM
 * and ACTUAL are their sums and its DIFFERENCE is ACTUAL − AUTO NORM. A total
 * with no such cell (warehouse, not trading, no norm) shows the plain sums of
 * its cells and no difference. Nothing to sum is "Not available", never 0.
 *
 * Owner decision 24-Sep-2026 ("faltu text nahi chahiye"): no coverage/partial/
 * exclusion text on the Category Norms totals - numbers only. The tests below
 * that used to assert "Compared on ..." / partial-norm / exclusion sentences now
 * assert that no such sentence is rendered.
 *
 *   node --test web/test/category-norm-coverage.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { categoryNormTotals, normValueLabel, normDifference, cellDifference } from '../src/pages/stock/categoryNormModel.js';
import * as coverage from '../src/pages/stock/categoryNormCoverage.js';

const { totalDifference } = coverage;
const complete = { state: 'complete', complete: true };
/* Two trading showrooms, three products. At S1 only Ring has both a norm and
   stock; Chain has stock but no norm; Bangle has a norm but no stock reading.
   At S2 nothing has a norm. */
const grid = () => ({
    products: [{ id: 1, name: 'Ring' }, { id: 2, name: 'Chain' }, { id: 3, name: 'Bangle' }],
    branches: [{ id: 10, code: 'S1' }, { id: 11, code: 'S2' }],
    autoNorms: { 1: { 10: '50.000', 11: null }, 2: { 10: null, 11: null }, 3: { 10: '20.000', 11: null } },
    actuals: { 1: { 10: '42.000', 11: '7.000' }, 2: { 10: '300.000', 11: '1.000' }, 3: { 10: null, 11: '2.000' } },
    actualStates: { 1: { 10: complete, 11: complete }, 2: { 10: complete, 11: complete }, 3: { 10: complete, 11: complete } },
    sales: {},
    coverage: { branches: [{ branchId: 10, state: 'complete' }, { branchId: 11, state: 'complete' }] },
});
const pageSource = () => fs.readFileSync(new URL('../src/pages/stock/StockCategoryNorms.jsx', import.meta.url), 'utf8');

/* PREMISE CHANGED OPENLY, AGAIN. Owner decision 5-Oct-2026 (batch 26): a total counts only the cells that show a difference.
   Under the 24-Sep rule this test read the S1 total as AUTO NORM 50 + 20, ACTUAL
   42 + 300 and DIFFERENCE -8: the "Diff ≠ Actual − Norm" the owner reported.
   Only Ring compares at S1, so the S1 total is Ring's alone: 50, 42 and -8. */
test('a total counts only the cells that show a difference, so DIFFERENCE = ACTUAL − AUTO NORM', () => {
    const g = grid();
    const totals = categoryNormTotals(g, g.products);
    const s1 = totals.byBranch[10];
    assert.equal(s1.norm, '50.000', 'not Bangle\'s 20: it shows no stock');
    assert.equal(s1.actual, '42.000', 'not Chain\'s 300: it has no norm');
    assert.equal(totalDifference(s1), '-8.000');
    assert.equal(normDifference(s1.actual, s1.norm), totalDifference(s1), 'DIFFERENCE = ACTUAL − AUTO NORM');
    assert.equal(s1.compared, 1);
    assert.equal(s1.cells, 3);
    // Ring's row: S2 shows stock but no norm, so the row total is S1 alone.
    assert.equal(totals.byProduct[1].norm, '50.000');
    assert.equal(totals.byProduct[1].actual, '42.000');
    assert.equal(totalDifference(totals.byProduct[1]), '-8.000');
    // A row that compares nothing shows the plain sums of its cells and no difference.
    assert.deepEqual([totals.byProduct[2].norm, totals.byProduct[2].actual, totalDifference(totals.byProduct[2])], [null, '301.000', null], 'Chain: stock, no norm');
    assert.deepEqual([totals.byProduct[3].norm, totals.byProduct[3].actual, totalDifference(totals.byProduct[3])], ['20.000', '2.000', null], 'Bangle: norm and stock never at one showroom');
    assert.equal(totals.grand.norm, '50.000');
    assert.equal(totals.grand.actual, '42.000');
    assert.equal(totalDifference(totals.grand), '-8.000');
    assert.equal(totals.grand.compared, 1);
    assert.equal(totals.grand.cells, 6);
});

/* Owner decision 5-Oct-2026 (batch 26): a total with no cell that compares shows the plain sums of its cells and no difference. */
test('a field with nothing shown totals "Not available", never 0; a real 0 adds 0', () => {
    const g = grid();
    const totals = categoryNormTotals(g, g.products);
    const s2 = totals.byBranch[11];
    assert.equal(s2.norm, null);
    assert.equal(normValueLabel(s2.norm), 'Not available');
    assert.equal(s2.actual, '10.000');
    assert.equal(totalDifference(s2), null);
    assert.equal(normValueLabel(totalDifference(s2)), 'Not available');
    assert.equal(s2.compared, 0);
    /* A real zero shown is a figure: zero stock against a zero norm compares, and is the S2 total. */
    g.autoNorms[2][11] = '0'; g.actuals[2][11] = '0';
    const zero = categoryNormTotals(g, g.products).byBranch[11];
    assert.equal(zero.norm, '0');
    assert.equal(totalDifference(zero), '0');
    assert.equal(zero.actual, '0', 'Ring\'s 7 and Bangle\'s 2 have no norm: they no longer add');
});

/* totalDifference reads the difference categoryNormTotals computed (since
   5-Oct-2026: actual − norm over the cells that compare). It never computes one
   itself from a total's norm and actual. */
test('totalDifference reads the total\'s own difference, or null', () => {
    assert.equal(totalDifference({ norm: '10', actual: '12', difference: '2' }), '2');
    assert.equal(totalDifference({ norm: '10', actual: '10', difference: '0' }), '0', 'a real zero stays zero');
    assert.equal(totalDifference({ norm: '10', actual: '500', difference: '-3' }), '-3', 'the stored figure, never recomputed');
    assert.equal(totalDifference({ norm: '5', actual: null, difference: null }), null);
    assert.equal(totalDifference({ norm: '5', actual: '5' }), null, 'no shown difference, no figure');
    assert.equal(totalDifference({ difference: 'NaN' }), null);
    assert.equal(totalDifference(undefined), null);
});

/* Owner decision 24-Sep-2026 ("faltu text nahi chahiye"): no coverage/partial/exclusion text on the Category Norms totals — numbers only. */
test('every TOTAL on the page uses the shown-sum difference, and no coverage sentence is rendered', () => {
    const source = pageSource();
    /* No total subtracts its own norm and actual. */
    for (const bare of ['normDifference(bAct, bNorm)', 'normDifference(rA, rN)', 'normDifference(a, n)', 'normDifference(totals.grand.actual, totals.grand.norm)']) {
        assert.equal(source.includes(bare), false, `a total still uses ${bare}`);
    }
    for (const call of ['totalDifference(totals.byBranch[branch.id])', 'totalDifference(totals.byProduct[p.id])',
        'totalDifference(totals.byBranch[b.id])', 'totalDifference(totals.grand)']) {
        assert.ok(source.includes(call), `${call} is used`);
    }
    /* The per-cell difference is the same helper the totals sum. */
    assert.ok(source.includes('cellDifference(grid, productId, branchId)'));
    /* No disclosure sentence, and nothing that could build one. */
    for (const text of ['Compared on', 'coverageNote', 'totalCoverageNote', 'COVERAGE_UNITS', 'autoNormSlabNote', 'cellNote',
        'WAREHOUSE_CELL_NOTE', 'partial norm', 'Partial norm', ' of ${slabs', 'not trading yet', 'not included', 'not compared with a selling norm']) {
        assert.equal(source.includes(text), false, `the page renders or builds "${text}"`);
    }
    /* The helper module offers only the difference, so a note cannot be re-added by import. */
    assert.deepEqual(Object.keys(coverage).sort(), ['totalDifference']);
});

/* Partial auto norms: the counts are data only (24-Sep-2026). A product-mode
 * auto norm skips slabs that have no piece target or no average weight; the
 * totals count shown partial norms as `partialNorms`. */
const withSlabs = () => {
    const g = grid();
    /* Ring at S1 is a partial norm (3 of 5 slabs), Bangle at S1 complete. */
    g.autoNormSlabs = { 1: { 10: { counted: 3, total: 5 }, 11: null }, 2: { 10: null, 11: null }, 3: { 10: { counted: 2, total: 2 }, 11: null } };
    return g;
};

/* Partial norms are counted among the shown norms (data only); the total itself compares Ring alone (5-Oct-2026, batch 26). */
test('partial norms are counted among the shown norms, and change no figure', () => {
    const g = withSlabs(), totals = categoryNormTotals(g, g.products);
    assert.equal(totals.byBranch[10].partialNorms, 1);
    assert.equal(totals.grand.partialNorms, 1);
    assert.equal(totals.byBranch[10].norm, '50.000');
    assert.equal(totalDifference(totals.byBranch[10]), '-8.000');
    /* Bangle's norm is shown, so a partial Bangle norm counts too. */
    g.autoNormSlabs[3][10] = { counted: 1, total: 2 };
    assert.equal(categoryNormTotals(g, g.products).byBranch[10].partialNorms, 2);
});

/* Owner decision 5-Oct-2026 (batch 26): the warehouse and a not-trading showroom add nothing to a total that compares;
   their own column shows its plain sums and no difference ("KHO column ka apna total alag dikhega, par Difference wahan nahi"). */
test('not-trading showrooms and warehouses add nothing to the grand total; their own column shows its sums and no difference', () => {
    const g = withSlabs();
    g.branches.push({ id: 12, code: 'S3' }, { id: 13, code: 'KHO', sells: false });
    g.coverage.branches.push({ branchId: 12, state: 'not_trading' }, { branchId: 13, state: 'complete' });
    for (const p of g.products) {
        g.autoNorms[p.id][12] = p.id === 1 ? '9.000' : null; g.actuals[p.id][12] = null;
        g.autoNorms[p.id][13] = '0'; g.actuals[p.id][13] = '100.000';
        g.actualStates[p.id][12] = { state: 'not_trading', complete: false }; g.actualStates[p.id][13] = complete;
    }
    const totals = categoryNormTotals(g, g.products);
    // The grand total is Ring at S1 alone, the only cell that compares.
    assert.equal(totalDifference(totals.grand), '-8.000');
    assert.equal(totals.grand.compared, 1);
    assert.equal(totals.grand.cells, 12);
    assert.equal(totals.grand.norm, '50.000', 'not the not-trading S3\'s 9 or the warehouse\'s 0');
    assert.equal(totals.grand.actual, '42.000', 'not the warehouse\'s 300 or the no-norm stock');
    assert.equal(normDifference(totals.grand.actual, totals.grand.norm), totalDifference(totals.grand));
    // The warehouse column: its own figures, no difference, in the column and in every cell.
    assert.equal(totals.byBranch[13].warehouse, true);
    assert.equal(totals.byBranch[13].norm, '0');
    assert.equal(totals.byBranch[13].actual, '300.000');
    assert.equal(totalDifference(totals.byBranch[13]), null);
    for (const p of g.products) assert.equal(cellDifference(g, p.id, 13), null);
    // A row that compares nothing never adds the warehouse: Chain's KHO 100 g and 0 norm stay out.
    assert.deepEqual([totals.byProduct[2].norm, totals.byProduct[2].actual, totalDifference(totals.byProduct[2])], [null, '301.000', null]);
    // The not-trading column keeps its norm and has no actual or difference.
    assert.equal(totals.byBranch[12].norm, '9.000');
    assert.equal(totals.byBranch[12].actual, null);
    assert.equal(totalDifference(totals.byBranch[12]), null);
    for (const p of g.products) assert.equal(cellDifference(g, p.id, 12), null);
    assert.equal(totals.eligibleBranches, 2);
});
