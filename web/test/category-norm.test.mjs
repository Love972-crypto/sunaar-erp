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
    assert.equal(normValueLabel(null), '—'); assert.equal(normDifference(null, '5'), null);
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
    assert.equal(totals.byBranch[5].actual, null); assert.equal(totals.byBranch[5].norm, null); assert.equal(totals.grand.complete, true);
});
test('included missing cell makes total unknown; observed unverified cell prevents complete comparison', () => {
    const g = grid(); g.coverage.branches[1].state = 'missing';
    assert.equal(categoryNormTotals(g, g.products).grand.actual, null);
    g.coverage.branches[1].state = 'not_trading'; g.actualStates[1][4] = { state: 'unverified', complete: false };
    assert.equal(categoryNormTotals(g, g.products).grand.complete, false);
    assert.equal(categoryNormTotals(g, []).grand.actual, null);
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
