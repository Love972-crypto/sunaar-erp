import test from 'node:test';
import assert from 'node:assert/strict';
import { categoryProductAutoNorm, categoryProductAutoNormSlabs } from '../src/services/categoryNormAuto.rules.js';

test('product auto norm sums complete pcs × avg pairs', () => {
    assert.equal(categoryProductAutoNorm([
        { norm_pcs: 3, avg_weight: '1.123456789012345678' },
    ]), '3.370370367037037034');
    assert.equal(categoryProductAutoNorm([
        { norm_pcs: 10, avg_weight: '4.000' },
        { norm_pcs: 5, avg_weight: '8' },
    ]), '80.000');
});

test('BABY BANGLE × CHK rollup matches product-editor NORM WEIGHT cells', () => {
    // Product editor: slab 0-5 avg 4 g → NORM PCS 12 → NORM WEIGHT 48 g
    // Next slab: NORM PCS 10 → NORM WEIGHT 40 g (10 × 4)
    // Incomplete sibling slabs (no pcs, or pcs without avg) are skipped.
    assert.equal(categoryProductAutoNorm([
        { norm_pcs: 12, avg_weight: '4' },
        { norm_pcs: 10, avg_weight: '4' },
    ]), '88');
    assert.equal(categoryProductAutoNorm([
        { norm_pcs: 12, avg_weight: '4' },
        { norm_pcs: 10, avg_weight: '4' },
        { norm_pcs: null, avg_weight: '8' },
    ]), '88');
    assert.equal(categoryProductAutoNorm([
        { norm_pcs: 12, avg_weight: '4' },
        { norm_pcs: 10, avg_weight: '4' },
        { norm_pcs: null, avg_weight: null },
    ]), '88');
    assert.equal(categoryProductAutoNorm([
        { norm_pcs: 12, avg_weight: '4' },
        { norm_pcs: 10, avg_weight: '4' },
        { norm_pcs: 5, avg_weight: null },
    ]), '88');
});

test('missing pcs does not invent zero; real zero pcs stays zero', () => {
    assert.equal(categoryProductAutoNorm([{ norm_pcs: null, avg_weight: '4' }]), null);
    assert.equal(categoryProductAutoNorm([]), null);
    assert.equal(categoryProductAutoNorm([{ norm_pcs: 0, avg_weight: '1' }]), '0');
});

test('incomplete pairs are skipped; only zero complete pairs stays not set', () => {
    assert.equal(categoryProductAutoNorm([{ norm_pcs: 2, avg_weight: null }]), null);
    assert.equal(categoryProductAutoNorm([
        { norm_pcs: 10, avg_weight: '4.000' },
        { norm_pcs: null, avg_weight: null },
    ]), '40.000');
    assert.equal(categoryProductAutoNorm([
        { norm_pcs: 10, avg_weight: '4.000' },
        { norm_pcs: 3, avg_weight: null },
    ]), '40.000');
});

/* Partial-norm disclosure (24-Sep-2026): the auto norm skips incomplete slabs,
   so it must also say how many slabs it is made of. Value and count come from
   one pass over one predicate. */
test('auto norm reports counted of total slabs from the same pass as its value', () => {
    // 5 slabs, 2 with no average weight: the value is the 3 complete slabs.
    const partial = categoryProductAutoNormSlabs([
        { norm_pcs: 12, avg_weight: '4' },
        { norm_pcs: 10, avg_weight: '4' },
        { norm_pcs: 2, avg_weight: '10.5' },
        { norm_pcs: 6, avg_weight: null },
        { norm_pcs: 3, avg_weight: '' },
    ]);
    assert.deepEqual(partial, { value: '109.0', counted: 3, total: 5 });
    assert.equal(categoryProductAutoNorm([
        { norm_pcs: 12, avg_weight: '4' }, { norm_pcs: 10, avg_weight: '4' }, { norm_pcs: 2, avg_weight: '10.5' },
    ]), partial.value, 'the partial value equals the sum of the complete slabs alone');
    // A missing piece target skips a slab exactly like a missing weight.
    assert.deepEqual(categoryProductAutoNormSlabs([{ norm_pcs: null, avg_weight: '4' }, { norm_pcs: 1, avg_weight: '4' }]),
        { value: '4', counted: 1, total: 2 });
    // Every slab complete: complete.
    assert.deepEqual(categoryProductAutoNormSlabs([{ norm_pcs: 10, avg_weight: '4.000' }, { norm_pcs: 5, avg_weight: '8' }]),
        { value: '80.000', counted: 2, total: 2 });
    // None usable: null, never 0 - and counted 0.
    assert.deepEqual(categoryProductAutoNormSlabs([{ norm_pcs: 2, avg_weight: null }, { norm_pcs: null, avg_weight: '1' }]),
        { value: null, counted: 0, total: 2 });
    // A real zero is a counted slab and stays zero.
    assert.deepEqual(categoryProductAutoNormSlabs([{ norm_pcs: 0, avg_weight: '1' }]), { value: '0', counted: 1, total: 1 });
    assert.deepEqual(categoryProductAutoNormSlabs([]), { value: null, counted: 0, total: 0 });
});
