import test from 'node:test';
import assert from 'node:assert/strict';
import { normDecimal, normDifference, normValueTitle, normValueLabel, normTurnValue, normSourceLabel,
    categoryNormTotals, decodeCategoryNormGrid, confirmNormVisibility } from '../src/pages/stock/categoryNormModel.js';

const grid = () => ({ products: [{ id: 1, name: 'Ring', configured: true, is_hidden: false }],
    branches: [{ id: 4, name: 'Trading' }, { id: 5, name: 'Registered' }],
    actuals: { 1: { 4: '9007199254740993.001', 5: null } }, autoNorms: { 1: { 4: '9007199254740993.000', 5: '5' } },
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
test('totals exclude unopened branches while preserving exact source and signed FY', () => {
    const g = grid(), totals = categoryNormTotals(g, g.products);
    assert.equal(totals.eligibleBranches, 1); assert.equal(totals.grand.actual, '9007199254740993.001');
    assert.equal(totals.grand.sales.qty, '-2'); assert.equal(totals.grand.sales.netWeight, '-0.1234567890123');
    assert.equal(totals.byBranch[5].actual, null); assert.equal(totals.byBranch[5].norm, '5');
    assert.equal(totals.grand.complete, true);
    assert.equal(normDifference(totals.grand.actual, totals.grand.norm), '0.001');
});
test('one missing member does not wipe the column total; unavailable only when none exist', () => {
    const g = grid();
    g.products.push({ id: 2, name: 'Bangle', configured: true, is_hidden: false });
    g.actuals[2] = { 4: '10.000', 5: null };
    g.autoNorms[2] = { 4: null, 5: null };
    g.actualStates[2] = { 4: { state: 'interim', complete: false }, 5: { state: 'not_trading', complete: false } };
    g.sales[2] = { 4: { qty: '0', netWeight: '0', carat: null }, 5: null };
    const totals = categoryNormTotals(g, g.products);
    assert.equal(totals.byBranch[4].norm, '9007199254740993.000');
    assert.equal(totals.byBranch[4].actual, '9007199254741003.001');
    assert.equal(normDifference(totals.byBranch[4].actual, totals.byBranch[4].norm), '10.001');
    assert.equal(totals.byBranch[4].sales.qty, '-2');
    assert.equal(totals.byBranch[4].sales.netWeight, '-0.1234567890123');
    assert.equal(totals.byBranch[4].complete, false);
    assert.equal(totals.byBranch[5].norm, '5');
    assert.equal(totals.byBranch[5].actual, null);
    assert.equal(totals.byBranch[5].sales.qty, null);
    g.coverage.branches[1].state = 'missing';
    assert.equal(categoryNormTotals(g, g.products).grand.actual, '9007199254741003.001');
    assert.equal(categoryNormTotals(g, []).grand.actual, null);
    assert.equal(categoryNormTotals(g, []).byBranch[4].norm, null);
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
