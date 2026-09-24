import test from 'node:test';
import assert from 'node:assert/strict';
import { categoryProductAutoNorm } from '../src/services/categoryNormAuto.rules.js';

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
