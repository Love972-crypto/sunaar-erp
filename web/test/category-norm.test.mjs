import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { normDecimal, normDifference, normValueTitle, normValueLabel, normTurnValue, normSourceLabel,
    categoryNormTotals, decodeCategoryNormGrid, confirmNormVisibility, cellDifference, rowTurnTotals } from '../src/pages/stock/categoryNormModel.js';
import { totalDifference } from '../src/pages/stock/categoryNormCoverage.js';

/* FIXTURE EXTENDED OPENLY (24-Sep-2026): the grid response now carries two
   more fields the decoder requires - `sells` on every branch (false marks a
   warehouse, which is never compared with a norm) and `autoNormSlabs` (how
   many slabs each auto norm is made of, so a partial norm is disclosed). Both
   showrooms here sell and both norms are single, complete slabs, so every
   value and every expectation below is unchanged. */
const grid = () => ({ products: [{ id: 1, name: 'Ring', configured: true, is_hidden: false }],
    branches: [{ id: 4, name: 'Trading', sells: true }, { id: 5, name: 'Registered', sells: true }],
    actuals: { 1: { 4: '9007199254740993.001', 5: null } }, autoNorms: { 1: { 4: '9007199254740993.000', 5: '5' } },
    autoNormSlabs: { 1: { 4: { counted: 1, total: 1 }, 5: { counted: 1, total: 1 } } },
    actualStates: { 1: { 4: { state: 'complete', complete: true }, 5: { state: 'not_trading', complete: false } } },
    sales: { 1: { 4: { qty: '-2', netWeight: '-0.1234567890123', carat: null }, 5: null } },
    coverage: { branches: [{ branchId: 4, state: 'complete' }, { branchId: 5, state: 'not_trading' }] }, sourceVersion: 'fixture',
    meta: { main_category: 'gold-plain', snapshotDate: '2026-09-13', norm_type: 'product', unit: 'g' } });
const scope = { main: 'gold-plain', date: '2026-09-13', normType: 'product' };
test('exact signed decimal differences and full values survive compact display', () => {
    assert.equal(normDifference('9007199254740993.001', '9007199254740993.000'), '0.001');
    assert.equal(normDifference('-0.01', '0.02'), '-0.03');
    assert.equal(normValueTitle('9007199254740993.001', 'g'), '9,00,71,99,25,47,40,993.001 g');
    assert.match(normValueLabel('9007199254740993.001'), /[A-Za-z]/);
});
test('missing and malformed values never become zero', () => {
    for (const value of [null, undefined, '', 'NaN', true, {}, '2e3']) assert.equal(normDecimal(value), null);
    assert.equal(normValueLabel(null), 'Not available'); assert.equal(normDifference(null, '5'), null);
    assert.equal(normValueLabel('0'), '0.000'); assert.equal(normTurnValue(null, 2), null);
});
test('turn display preserves signed returns and keeps configured no-division choice', () => {
    assert.equal(normTurnValue('-3', 2, true), '-1'); assert.equal(normTurnValue('-0.5', 2), '-0.25');
    assert.equal(normTurnValue('-0.1234567890123', null), '-0.1234567890123');
    assert.equal(normTurnValue('-0.0000001', 2), '-0.00000005');
});
/* PREMISE CHANGED OPENLY. Owner decision 24-Sep-2026: every Category Norms total is the plain sum of the numbers shown in its column/row, field by field; "Not available" adds nothing.
   This test used to assert that the grand AUTO NORM left out the not-trading
   showroom's norm of 5 (grand norm = Ring at 4 alone, and actual − norm =
   0.001). The not-trading cell SHOWS its norm of 5, so the grand AUTO NORM now
   includes it; it shows no actual and no difference, so the grand ACTUAL and
   DIFFERENCE are unchanged. Every other assertion is kept as it was. */
/* PREMISE CHANGED OPENLY, AGAIN. Owner decision 5-Oct-2026 (OWNER_DECISIONS batch 26): a total counts only the cells that show a difference; its AUTO NORM and ACTUAL are their sums and its DIFFERENCE is ACTUAL − AUTO NORM. A total with no such cell shows its plain sums and no difference.
   So the grand AUTO NORM is again Ring at the trading showroom alone: the
   not-trading showroom's norm of 5 compares with nothing. Its own column still
   shows that 5, with no actual and no difference. */
test('totals exclude unopened branches while preserving exact source and signed FY', () => {
    const g = grid(), totals = categoryNormTotals(g, g.products);
    assert.equal(totals.eligibleBranches, 1); assert.equal(totals.grand.actual, '9007199254740993.001');
    assert.equal(totals.grand.sales.qty, '-2'); assert.equal(totals.grand.sales.netWeight, '-0.1234567890123');
    assert.equal(totals.byBranch[5].actual, null); assert.equal(totals.byBranch[5].norm, '5');
    assert.equal(totals.grand.complete, true);
    assert.equal(totals.grand.norm, '9007199254740993.000', 'the not-trading showroom\'s norm compares with nothing');
    assert.equal(totalDifference(totals.grand), '0.001');
    assert.equal(normDifference(totals.grand.actual, totals.grand.norm), totalDifference(totals.grand), 'DIFFERENCE = ACTUAL − AUTO NORM');
    assert.equal(totalDifference(totals.byBranch[5]), null);
});
/* PREMISE CHANGED OPENLY, THREE TIMES (24-Sep-2026, then 5-Oct-2026).
   1. This test first asserted that Bangle's 10 g of stock - which has NO auto
      norm - counted as surplus in the column DIFFERENCE ('10.001'). That was
      the defect; the true column difference is Ring's alone, '0.001'.
   2. Owner decision 24-Sep-2026: every Category Norms total is the plain sum of the numbers shown in its column/row, field by field; "Not available" adds nothing.
      So the column ACTUAL is again every shown stock, Bangle's 10 g included
      ('9007199254741003.001'), while the column DIFFERENCE is the sum of the
      shown differences - Ring's '0.001' - never actual − norm of the total.
   3. Owner decision 5-Oct-2026 (batch 26) replaced point 2: a total counts only
      the cells that show a difference, so the column ACTUAL is Ring's alone
      ('9007199254740993.001') and its DIFFERENCE is ACTUAL − AUTO NORM, '0.001'.
   Every other assertion here is kept as it was. */
test('one missing member does not wipe the column total; unavailable only when none exist', () => {
    const g = grid();
    g.products.push({ id: 2, name: 'Bangle', configured: true, is_hidden: false });
    g.actuals[2] = { 4: '10.000', 5: null };
    g.autoNorms[2] = { 4: null, 5: null };
    g.actualStates[2] = { 4: { state: 'interim', complete: false }, 5: { state: 'not_trading', complete: false } };
    g.sales[2] = { 4: { qty: '0', netWeight: '0', carat: null }, 5: null };
    const totals = categoryNormTotals(g, g.products);
    // Owner decision 5-Oct-2026 (OWNER_DECISIONS batch 26): a total counts only the cells that show a difference; its AUTO NORM and ACTUAL are their sums and its DIFFERENCE is ACTUAL − AUTO NORM. A total with no such cell shows its plain sums and no difference.
    // Ring alone shows a difference; Bangle's 10 g of stock has no norm and no longer adds.
    assert.equal(totals.byBranch[4].norm, '9007199254740993.000');
    assert.equal(totals.byBranch[4].actual, '9007199254740993.001');
    assert.equal(totalDifference(totals.byBranch[4]), '0.001');
    assert.equal(totals.byBranch[4].compared, 1);
    assert.equal(totals.byBranch[4].cells, 2);
    // Sales still sum every known member.
    assert.equal(totals.byBranch[4].sales.qty, '-2');
    assert.equal(totals.byBranch[4].sales.netWeight, '-0.1234567890123');
    assert.equal(totals.byBranch[4].complete, false);
    // A not-yet-trading showroom keeps its norm (what it will need), no actual.
    assert.equal(totals.byBranch[5].norm, '5');
    assert.equal(totals.byBranch[5].actual, null);
    assert.equal(totals.byBranch[5].sales.qty, null);
    g.coverage.branches[1].state = 'missing';
    // Branch 5 is now trading, but its Ring cell has a norm and no actual, so it
    // shows no difference: the grand total is still Ring at branch 4 alone.
    assert.equal(categoryNormTotals(g, g.products).grand.actual, '9007199254740993.001');
    assert.equal(totalDifference(categoryNormTotals(g, g.products).grand), '0.001');
    assert.equal(categoryNormTotals(g, []).grand.actual, null);
    assert.equal(categoryNormTotals(g, []).byBranch[4].norm, null);
});

/* PREMISE CHANGED OPENLY. Owner decision 24-Sep-2026: every Category Norms total is the plain sum of the numbers shown in its column/row, field by field; "Not available" adds nothing.
   This test compared normDifference(grand.actual, grand.norm) over the cells
   with both figures. The grand DIFFERENCE is now the sum of the differences the
   cells SHOW. Here every source is interim (incomplete), so no cell shows a
   difference and the grand DIFFERENCE is "Not available" - never the +13 kg
   the warehouse-like stock would give as actual − norm. With complete sources
   it is the two showrooms' shortage, -1,908.961, exactly as before. */
test('the grand total cannot read OVER norm when every showroom reads short (24-Sep defect)', () => {
    // The owner's screen, reduced: two selling showrooms each short of norm, and
    // a branch holding a lot of stock with no norm at all.
    const g = {
        products: [{ id: 1, name: 'Ring', configured: true, is_hidden: false }],
        branches: [{ id: 10, name: 'N18' }, { id: 11, name: 'PRA' }, { id: 12, name: 'KHO' }],
        autoNorms: { 1: { 10: '20026.250', 11: '20246.125', 12: null } },
        actuals: { 1: { 10: '19201.820', 11: '19161.594', 12: '15000.000' } },
        actualStates: { 1: { 10: { state: 'interim', complete: false }, 11: { state: 'interim', complete: false },
            12: { state: 'interim', complete: false } } },
        sales: { 1: { 10: null, 11: null, 12: null } },
        coverage: { branches: [{ branchId: 10, state: 'interim' }, { branchId: 11, state: 'interim' },
            { branchId: 12, state: 'interim' }] },
    };
    const t = categoryNormTotals(g, g.products);
    assert.equal(normDifference(t.byBranch[10].actual, t.byBranch[10].norm), '-824.430');
    assert.equal(normDifference(t.byBranch[11].actual, t.byBranch[11].norm), '-1084.531');
    // The branch with no norm has no difference - not a +15 kg one.
    assert.equal(totalDifference(t.byBranch[12]), null);
    assert.equal(totalDifference(t.grand), null, 'incomplete sources show no difference, so none is summed');
    assert.equal(t.grand.cells, 3);
    for (const id of [10, 11, 12]) g.actualStates[1][id] = { state: 'complete', complete: true };
    const done = categoryNormTotals(g, g.products);
    assert.equal(totalDifference(done.byBranch[10]), '-824.430');
    assert.equal(totalDifference(done.byBranch[11]), '-1084.531');
    assert.equal(totalDifference(done.byBranch[12]), null);
    // The grand DIFFERENCE is the sum of the two shown differences: SHORT.
    assert.equal(totalDifference(done.grand), '-1908.961');
    assert.equal(normDifference(done.grand.actual, done.grand.norm), '-1908.961', 'DIFFERENCE = ACTUAL − AUTO NORM (batch 26): the no-norm stock adds nothing');
    assert.equal(done.grand.compared, 2);
    assert.equal(done.grand.cells, 3);
});

/* PREMISE CHANGED OPENLY, TWICE. Under the 24-Sep rule the column AUTO NORM read
   5 + 7 and the ACTUAL 0 + 3 (each field the plain sum of what its cells show).
   Owner decision 5-Oct-2026 (batch 26): a total counts only the cells that show a
   difference, so the column is A alone: AUTO NORM 5 against a real ACTUAL of 0,
   DIFFERENCE -5. A norm with no stock is not a shortage, stock with no norm is
   not a surplus, and neither adds to any field of the total. */
test('a real zero is compared; a missing value on either side is not', () => {
    const g = {
        products: [{ id: 1, name: 'A', configured: true, is_hidden: false }, { id: 2, name: 'B', configured: true, is_hidden: false },
            { id: 3, name: 'C', configured: true, is_hidden: false }],
        branches: [{ id: 4, name: 'Trading' }],
        // A: zero stock against a norm of 5 - a real shortage of 5.
        // B: a norm of 7 and no stock reading at all - not a shortage.
        // C: 3 g of stock and no norm - not a surplus.
        autoNorms: { 1: { 4: '5' }, 2: { 4: '7' }, 3: { 4: null } },
        actuals: { 1: { 4: '0' }, 2: { 4: null }, 3: { 4: '3' } },
        actualStates: { 1: { 4: { state: 'complete', complete: true } }, 2: { 4: { state: 'complete', complete: true } },
            3: { 4: { state: 'complete', complete: true } } },
        sales: { 1: { 4: null }, 2: { 4: null }, 3: { 4: null } },
        coverage: { branches: [{ branchId: 4, state: 'complete' }] },
    };
    // Owner decision 5-Oct-2026 (OWNER_DECISIONS batch 26): a total counts only the cells that show a difference; its AUTO NORM and ACTUAL are their sums and its DIFFERENCE is ACTUAL − AUTO NORM. A total with no such cell shows its plain sums and no difference.
    // Only A compares: the total is its norm of 5 against its real zero.
    const t = categoryNormTotals(g, g.products);
    assert.equal(t.byBranch[4].norm, '5', 'not B\'s 7: B shows no stock');
    assert.equal(t.byBranch[4].actual, '0', 'not C\'s 3: C has no norm');
    assert.equal(totalDifference(t.byBranch[4]), '-5');
    assert.equal(t.byBranch[4].compared, 1);
    assert.equal(t.byBranch[4].cells, 3);
    // Nothing compares: the plain sums of the cells and no DIFFERENCE, never zero.
    g.actuals[1][4] = null;
    const none = categoryNormTotals(g, g.products);
    assert.equal(none.byBranch[4].norm, '12');
    assert.equal(none.byBranch[4].actual, '3');
    assert.equal(totalDifference(none.byBranch[4]), null);
    assert.equal(none.byBranch[4].compared, 0);
    // Nothing shown in any field: every total is Not available, never 0.
    g.actuals[3][4] = null; g.autoNorms[1][4] = null; g.autoNorms[2][4] = null;
    const empty = categoryNormTotals(g, g.products);
    assert.equal(empty.byBranch[4].norm, null); assert.equal(empty.byBranch[4].actual, null);
    assert.equal(totalDifference(empty.byBranch[4]), null);
});
test('strict grid acknowledgement rejects wrong scope and malformed cells', () => {
    assert.deepEqual(decodeCategoryNormGrid(grid(), scope), grid());
    for (const mutate of [g => { g.meta.unit = 'ct'; }, g => { delete g.actualStates; }, g => { delete g.actuals[1][4]; },
        g => { g.products[0].configured = undefined; }, g => { g.sourceVersion = null; }, g => { g.products.push(g.products[0]); }]) {
        const g = grid(); mutate(g); assert.throws(() => decodeCategoryNormGrid(g, scope));
    }
});
test('visibility acknowledgement requires exact identity category and raw boolean', () => {
    const p = grid().products[0]; assert.equal(confirmNormVisibility({ id: '1', main_category: 'gold-plain', is_hidden: true }, p, 'gold-plain'), true);
    for (const raw of [{ ok: true }, { id: 2, main_category: 'gold-plain', is_hidden: true }, { id: 1, main_category: 'gold-plain', is_hidden: 1 }]) {
        assert.throws(() => confirmNormVisibility(raw, p, 'gold-plain'));
    }
    assert.equal(normSourceLabel('measurement_unknown'), 'Measurement unavailable');
});

/* Strict decoding of the two new fields (24-Sep-2026). */
test('strict grid acknowledgement accepts slab counts and sells, and refuses malformed ones', () => {
    const partial = grid();
    partial.autoNormSlabs[1][4] = { counted: 3, total: 5 };
    partial.branches[1].sells = false;
    assert.deepEqual(decodeCategoryNormGrid(partial, scope), partial, 'a partial norm and a warehouse are valid');
    const none = grid(); none.autoNorms[1][5] = null; none.autoNormSlabs[1][5] = { counted: 0, total: 2 };
    assert.deepEqual(decodeCategoryNormGrid(none, scope), none, 'no usable slab: null norm with counted 0');
    /* PREMISE CHANGED OPENLY (5-Oct-2026, batch 26): an MFG norm now carries its slab counts like a product's,
       so an MFG grid with a norm and no counts is refused; with counts, or with neither, it is valid. */
    const mfg = grid(); mfg.meta.norm_type = 'mfg_type'; mfg.autoNormSlabs[1][4] = { counted: 1, total: 4 };
    assert.deepEqual(decodeCategoryNormGrid(mfg, { ...scope, normType: 'mfg_type' }), mfg, 'MFG mode reports its counts');
    const mfgNone = grid(); mfgNone.meta.norm_type = 'mfg_type'; mfgNone.autoNorms[1][5] = null; mfgNone.autoNormSlabs[1][5] = null;
    assert.deepEqual(decodeCategoryNormGrid(mfgNone, { ...scope, normType: 'mfg_type' }), mfgNone, 'no norm and no slabs: valid');
    const mfgBare = grid(); mfgBare.meta.norm_type = 'mfg_type'; mfgBare.autoNormSlabs[1][4] = null;
    assert.throws(() => decodeCategoryNormGrid(mfgBare, { ...scope, normType: 'mfg_type' }), 'an MFG norm without its counts could pass a partial norm as complete');
    for (const mutate of [
        g => { delete g.autoNormSlabs; },
        g => { delete g.autoNormSlabs[1][4]; },
        g => { g.autoNormSlabs[1][4] = null; },                      // a product-mode norm without its counts
        g => { g.autoNormSlabs[1][4] = { counted: 0, total: 1 }; },  // counted 0 but a norm is shown
        g => { g.autoNorms[1][4] = null; },                          // counted 1 but no norm
        g => { g.autoNormSlabs[1][4] = { counted: 6, total: 5 }; },
        g => { g.autoNormSlabs[1][4] = { counted: -1, total: 5 }; },
        g => { g.autoNormSlabs[1][4] = { counted: 1, total: 0 }; },
        g => { g.autoNormSlabs[1][4] = { counted: '1', total: 1 }; },
        g => { g.autoNormSlabs[1][4] = { counted: 1.5, total: 2 }; },
        g => { g.autoNormSlabs[1][4] = [1, 1]; },
        g => { delete g.branches[0].sells; },
        g => { g.branches[0].sells = null; },
        g => { g.branches[0].sells = 'false'; },
        g => { g.branches[0].sells = 0; },
    ]) { const g = grid(); mutate(g); assert.throws(() => decodeCategoryNormGrid(g, scope)); }
});

/* The warehouse defect (owner's Gold Plain screen, 24-Sep-2026). KHO is the
   warehouse (sells = FALSE). Its auto norm is a REAL zero for some products,
   so its cells were "comparable" and its 3,882.305 g of stock counted as a
   surplus that offset the showrooms' shortage: the grand total read -2,500.472
   g when the seven selling showrooms are 6,382.777 g short. The per-showroom
   norms, actuals and differences below are the owner's own column figures;
   the split into two products is arbitrary. */
const ownerGoldPlain = () => {
    const selling = [['CHK', '20000.000', '18732.792'], ['DLK', '20000.000', '18847.161'], ['DRG', '20000.000', '19399.288'],
        ['JMI', '20000.000', '19813.684'], ['MMK', '20000.000', '18888.513'], ['N18', '20000.000', '19152.904'],
        ['PRA', '20996.500', '19779.381']];
    const branches = [...selling.map(([code], i) => ({ id: 10 + i, code, name: code, sells: true })),
        { id: 30, code: 'KHO', name: 'Warehouse', sells: false },
        { id: 40, code: 'GZA', name: 'GZA', sells: true }, { id: 41, code: 'MC3', name: 'MC3', sells: true }];
    const products = [{ id: 1, name: 'A' }, { id: 2, name: 'B' }];
    const autoNorms = { 1: {}, 2: {} }, actuals = { 1: {}, 2: {} }, actualStates = { 1: {}, 2: {} };
    const coverage = { branches: [] };
    selling.forEach(([, norm, actual], i) => {
        const id = 10 + i;
        autoNorms[1][id] = '12000.000'; autoNorms[2][id] = normDifference(norm, '12000.000');
        actuals[1][id] = '11000.000'; actuals[2][id] = normDifference(actual, '11000.000');
        coverage.branches.push({ branchId: id, state: 'complete' });
    });
    autoNorms[1][30] = '0'; autoNorms[2][30] = '0'; actuals[1][30] = '2000.000'; actuals[2][30] = '1882.305';
    coverage.branches.push({ branchId: 30, state: 'complete' });
    for (const id of [40, 41]) {
        autoNorms[1][id] = '5000.000'; autoNorms[2][id] = '5000.000'; actuals[1][id] = null; actuals[2][id] = null;
        coverage.branches.push({ branchId: id, state: 'not_trading' });
    }
    for (const p of products) for (const b of branches) {
        actualStates[p.id][b.id] = b.id >= 40 ? { state: 'not_trading', complete: false } : { state: 'complete', complete: true };
    }
    return { products, branches, autoNorms, actuals, actualStates, sales: {}, coverage };
};

const sumOf = values => values.filter(value => normDecimal(value) !== null)
    .reduce((acc, value) => normDifference(acc, normDifference('0', value)), '0');
/* Since 5-Oct-2026 (batch 26) the grand total is the sum of the totals that
   compare; a total that compares nothing (warehouse, not trading) shows its
   own plain sums and is not part of it. Every total that compares has
   DIFFERENCE = ACTUAL − AUTO NORM. */
const assertGrandIsSumOfTotals = (t, g) => {
    const comparing = totals => totals.filter(total => total.compared > 0);
    for (const field of ['norm', 'actual', 'difference']) {
        const read = total => (field === 'difference' ? totalDifference(total) : total[field]);
        assert.equal(normDifference(sumOf(comparing(g.branches.map(b => t.byBranch[b.id])).map(read)), read(t.grand)), '0.000', `grand ${field} = Σ TOTAL row`);
        assert.equal(normDifference(sumOf(comparing(g.products.map(p => t.byProduct[p.id])).map(read)), read(t.grand)), '0.000', `grand ${field} = Σ TOTAL column`);
    }
    for (const total of [t.grand, ...comparing(Object.values(t.byBranch)), ...comparing(Object.values(t.byProduct))]) {
        assert.equal(normDifference(total.actual, total.norm), totalDifference(total), 'DIFFERENCE = ACTUAL − AUTO NORM');
    }
};

/* PREMISE CHANGED OPENLY. Owner decision 5-Oct-2026 (OWNER_DECISIONS batch 26): a total counts only the cells that show a difference; its AUTO NORM and ACTUAL are their sums and its DIFFERENCE is ACTUAL − AUTO NORM. A total with no such cell shows its plain sums and no difference.
   Under the 24-Sep rule the grand total read AUTO NORM 160,996.500, ACTUAL
   138,496.028 and DIFFERENCE -6,382.777: "Diff ≠ Actual − Norm". It now reads
   the seven selling showrooms alone: 140,996.500, 134,613.723 and -6,382.777. */
test('a warehouse shows no difference: the grand DIFFERENCE is the selling showrooms alone (-6,382.777, not -2,500.472)', () => {
    const g = ownerGoldPlain(), t = categoryNormTotals(g, g.products);
    // Before the warehouse fix KHO's +3,882.305 offset the shortage: -2,500.472.
    assert.equal(totalDifference(t.grand), '-6382.777');
    // AUTO NORM and ACTUAL are the seven selling showrooms alone: not KHO's
    // real-zero norm and its stock, nor the not-trading showrooms' norms.
    assert.equal(t.grand.norm, '140996.500');
    assert.equal(t.grand.actual, '134613.723');
    assert.equal(normDifference(t.grand.actual, t.grand.norm), '-6382.777', 'DIFFERENCE = ACTUAL − AUTO NORM');
    assert.equal(t.eligibleBranches, 7);
    // Each selling column keeps the owner's own figure.
    const expected = { 10: '-1267.208', 11: '-1152.839', 12: '-600.712', 13: '-186.316', 14: '-1111.487', 15: '-847.096', 16: '-1217.119' };
    for (const [id, diff] of Object.entries(expected)) assert.equal(totalDifference(t.byBranch[id]), diff, `branch ${id}`);
    assert.equal(t.byBranch[16].norm, '20996.500'); assert.equal(t.byBranch[16].actual, '19779.381');
    // The warehouse column: its own norm and stock, but no difference, and not in the grand total.
    assert.equal(t.byBranch[30].warehouse, true);
    assert.equal(t.byBranch[30].norm, '0');
    assert.equal(t.byBranch[30].actual, '3882.305');
    assert.equal(totalDifference(t.byBranch[30]), null);
    // Nor does any warehouse cell, even with a real-zero norm and real stock.
    assert.equal(cellDifference(g, 1, 30), null);
    assert.equal(cellDifference(g, 2, 30), null);
    assert.equal(cellDifference(g, 1, 10), '-1000.000');
    // Not-trading columns: their norms, no actual, no difference.
    assert.equal(t.byBranch[40].norm, '10000.000'); assert.equal(t.byBranch[40].actual, null);
    assert.equal(totalDifference(t.byBranch[40]), null);
    // The grand DIFFERENCE is the sum of the SELLING columns' differences.
    assert.equal(normDifference(sumOf(Object.keys(expected).map(id => totalDifference(t.byBranch[id]))), totalDifference(t.grand)), '0.000');
    // Grand = Σ TOTAL column = Σ TOTAL row, for all three fields.
    assertGrandIsSumOfTotals(t, g);
});

/* A selling showroom with a real-zero norm compares, so it is part of every total (rule of 5-Oct-2026, batch 26:
   a total counts the cells that show a difference; DIFFERENCE = ACTUAL − AUTO NORM). */
test('a SELLING showroom with a real zero norm still shows its difference: its stock is a genuine surplus', () => {
    const g = ownerGoldPlain();
    g.branches.find(b => b.code === 'KHO').sells = true;   // the same figures at a showroom that sells
    const t = categoryNormTotals(g, g.products);
    assert.equal(totalDifference(t.byBranch[30]), '3882.305');
    assert.equal(t.byBranch[30].warehouse, undefined);
    assert.equal(cellDifference(g, 1, 30), '2000.000');
    assert.equal(totalDifference(t.grand), '-2500.472', 'a selling showroom is part of the comparison');
    assert.equal(t.eligibleBranches, 8);
    assertGrandIsSumOfTotals(t, g);
});

/* PREMISE CHANGED OPENLY. Owner decision 5-Oct-2026 (OWNER_DECISIONS batch 26): a total counts only the cells that show a difference; its AUTO NORM and ACTUAL are their sums and its DIFFERENCE is ACTUAL − AUTO NORM. A total with no such cell shows its plain sums and no difference.
   This test pinned the 24-Sep rule: PRA's ACTUAL total 11,500 (B's 500 g with no
   norm included) against a DIFFERENCE of -1,000 - the "Diff ≠ Actual − Norm" the
   owner reported on 5-Oct-2026. B no longer adds to any field of the total. */
test('stock without a norm adds to no total field: DIFFERENCE = ACTUAL − AUTO NORM', () => {
    const g = ownerGoldPlain();
    // PRA (16): product B now shows 500 g of stock but no norm.
    g.autoNorms[2][16] = null; g.actuals[2][16] = '500.000';
    const t = categoryNormTotals(g, g.products);
    assert.equal(t.byBranch[16].norm, '12000.000', 'A alone');
    assert.equal(t.byBranch[16].actual, '11000.000', 'A alone: B has no norm');
    assert.equal(totalDifference(t.byBranch[16]), '-1000.000');
    assert.equal(totalDifference(t.byBranch[16]), normDifference(t.byBranch[16].actual, t.byBranch[16].norm),
        'the DIFFERENCE total is ACTUAL total − AUTO NORM total');
    assert.equal(cellDifference(g, 2, 16), null);
    assertGrandIsSumOfTotals(t, g);
});

/* Owner request 5-Oct-2026 (OWNER_DECISIONS batch 26): a total prints its full
   figure. The lakh shorthand printed the 24-Sep Gold Plain grand norm of
   1,60,996.500 g as "1.61L g" (and the batch-26 figure would read "1.41L g"),
   rounded to 100 g, so it could not be checked against the TOTAL row. */
test('a total prints its full figure with Indian grouping, so it can be added up', () => {
    assert.equal(normValueLabel('140996.5'), '1,40,996.500');
    assert.equal(normValueLabel('134613.723'), '1,34,613.723');
    assert.equal(normValueLabel('-6382.777'), '-6,382.777');
    assert.equal(normValueLabel('115501.75', 0), '1,15,502');
    assert.equal(normValueLabel('99999999.999'), '9,99,99,999.999', 'up to 100 crore in full');
    assert.match(normValueLabel('9007199254740993.001'), /[A-Za-z]/, 'only an absurd figure is shortened');
});

/* Owner request 5-Oct-2026 (batch 26): the TURN figures of a row TOTAL are the
   sum of the TURN its cells show (each cell rounded up), never the turn of the
   summed sales: seven cells of "3 pcs" read 21, not ceil(70 ÷ 4) = 18. */
test('the TURN figures of a row TOTAL are the sum of the turns its cells show', () => {
    const branches = Array.from({ length: 7 }, (_, i) => ({ id: 10 + i }));
    const sales = { 1: Object.fromEntries(branches.map(b => [b.id, { qty: '10', netWeight: '10', carat: '0.5' }])) };
    const g = { branches, sales };
    const chain = { id: 1, stock_turn_divisor: 4 };
    assert.deepEqual(rowTurnTotals(g, chain), { qty: '21', weight: '17.5' });
    assert.equal(normTurnValue('70', 4, true), '18', 'the old TOTAL: the turn of the summed sales');
    assert.deepEqual(rowTurnTotals(g, chain, 'carat'), { qty: '21', weight: '0.875' });
    // Returns keep their sign; a cell with no sales adds nothing; no divisor, no turn.
    sales[1][10] = { qty: '-3', netWeight: '-1.5', carat: null }; sales[1][11] = null;
    assert.deepEqual(rowTurnTotals(g, chain), { qty: '15', weight: '12.125' });
    assert.equal(rowTurnTotals(g, { id: 1, stock_turn_divisor: null }), null);
    assert.deepEqual(rowTurnTotals({ branches, sales: {} }, chain), { qty: null, weight: null }, 'nothing shown is Not available, never 0');
    // TURN WEIGHT/CARAT adds the figures the cells print (3 decimals, half-expand), not the exact quotients:
    // two cells of 10.002 g ÷ 4 print 2.501 g each and read 5.002 g; seven cells of 0.125 ct ÷ 4 print 0.031 ct.
    const two = { branches: branches.slice(0, 2), sales: { 1: { 10: { qty: '10', netWeight: '10.002' }, 11: { qty: '10', netWeight: '10.002' } } } };
    assert.deepEqual(rowTurnTotals(two, chain), { qty: '6', weight: '5.002' });
    const seven = { branches, sales: { 1: Object.fromEntries(branches.map(b => [b.id, { qty: '1', carat: '0.125' }])) } };
    assert.equal(rowTurnTotals(seven, chain, 'carat').weight, '0.217');
    // The page hands the row TOTAL these sums, and the cell renderer prints them instead of working its own out.
    const page = fs.readFileSync(new URL('../src/pages/stock/StockCategoryNorms.jsx', import.meta.url), 'utf8');
    assert.ok(page.includes("turnTotal: rowTurnTotals(grid, p, isDiamond ? 'carat' : 'netWeight')"));
    assert.ok(page.includes('const turnQty = turnTotal ? turnTotal.qty : normTurnValue(saleQty, d, true);'));
    assert.ok(page.includes('const turnWt = turnTotal ? turnTotal.weight : normTurnValue(saleWt, d);'));
});

/* Batch 26 (5-Oct-2026), review the same day: when nothing on the page compares
   (every source interim, early in the day), a total shows plain sums and no
   difference - but never the warehouse's stock or a not-trading showroom's norm
   when it has selling, trading cells. Only the warehouse column and a not-trading
   column sum their own figures. */
test('nothing compares: the grand total is the plain sums of the selling, trading showrooms; KHO and not-trading columns keep their own', () => {
    const g = ownerGoldPlain();
    for (const p of g.products) for (const b of g.branches) {
        if (b.id < 40) g.actualStates[p.id][b.id] = { state: 'interim', complete: false };
    }
    const t = categoryNormTotals(g, g.products);
    assert.equal(t.grand.compared, 0);
    assert.equal(t.grand.norm, '140996.500', 'not KHO\'s 0 nor GZA/MC3\'s 20,000');
    assert.equal(t.grand.actual, '134613.723', 'not KHO\'s 3,882.305');
    assert.equal(totalDifference(t.grand), null);
    // The warehouse and a not-trading column still show their own sums.
    assert.equal(t.byBranch[30].norm, '0'); assert.equal(t.byBranch[30].actual, '3882.305');
    assert.equal(t.byBranch[40].norm, '10000.000'); assert.equal(t.byBranch[40].actual, null);
    // A product row sums its selling, trading showrooms only.
    assert.equal(t.byProduct[1].norm, '84000.000'); assert.equal(t.byProduct[1].actual, '77000.000');
    assert.equal(totalDifference(t.byProduct[1]), null);
});
