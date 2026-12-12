import test from 'node:test';
import assert from 'node:assert/strict';
import { buildComparison, nameKey } from '../src/services/stockReclass.rules.js';

const row = (tag, branch, main, cat, product, mfg, nw, extra = {}) => ({
    _tag_id: tag, _branch_id: branch, _main_category: main, Categary: cat, Product: product, MFG_Type: mfg, NW: nw, ...extra,
});
const cols = ['_tag_id', '_branch_id', '_main_category', 'Categary', 'Product', 'MFG_Type', 'NW'];

const oldRows = [
    row('T1', 1, 'gold-plain', 'GOLD PLAIN', 'RING LADIES', 'CASTING', '4.5'),
    row('T2', 1, 'gold-plain', 'GOLD PLAIN', 'RING LADIES', 'CASTING', '5'),
    row('T3', 2, 'gold-plain', 'GOLD PLAIN', 'RING LADIES', 'HANDMADE', '6'),
    row('T4', 2, 'gold-plain', 'GOLD PLAIN', 'CHAIN', 'MACHINE', '10'),
    row('T5', 2, 'diamond-jewellery', 'DIAMOND', 'DMD RING', 'CAD', '3'),   // sold before today
];
const newRows = [
    row('T1', 1, 'gold-plain', 'GOLD PLAIN', 'FINGER RING LADIES', 'CASTING', '4.5', { Design: 'D-01' }),
    row('T2', 1, 'gold-plain', 'GOLD PLAIN', 'FINGER RING LADIES', 'CASTING', '5', { Design: 'D-02' }),
    row('T3', 2, 'gold-plain', 'GOLD PLAIN', 'BAND RING', 'HAND MADE', '6', { Design: 'D-03' }),
    row('T4', 2, 'gold-plain', 'GOLD PLAIN', 'chain ', 'MACHINE', '10', { Design: 'D-04' }),
    row('T6', 1, null, 'GOLD FANCY', 'KADA', 'CASTING', '20', { Design: 'D-05' }),        // new stock, unmapped category
    row('T1', 2, 'gold-plain', 'GOLD PLAIN', 'FINGER RING LADIES', 'CASTING', '4.5'),    // same-day transfer duplicate
];
const categories = [{ category_name: 'Gold Plain', main_category: 'gold-plain' }, { category_name: 'DIAMOND', main_category: 'diamond-jewellery' }];
const norms = [
    { id: 1, main_category: 'gold-plain', name: 'Ring Ladies', norm_type: 'product' },
    { id: 2, main_category: 'gold-plain', name: 'Chain', norm_type: 'product' },
    { id: 3, main_category: 'gold-plain', name: 'Machine', norm_type: 'mfg_type', parent_product_id: 2 },
    { id: 4, main_category: 'gold-plain', name: 'Old Hidden', norm_type: 'product', is_active: false },
];

const result = buildComparison({ oldDate: '2026-10-09', newDate: '2026-12-09',
    oldColumns: cols, newColumns: [...cols, 'Design'], oldRows, newRows, categories, norms });

test('tags are matched across days and same-day duplicates counted once', () => {
    assert.equal(result.meta.common_tags, 4);
    assert.equal(result.meta.old_only_tags, 1);
    assert.equal(result.meta.new_only_tags, 1);
    assert.equal(result.meta.new_same_day_duplicates, 1);
});

test('columns sheet flags a new column and the fields that changed', () => {
    const byName = Object.fromEntries(result.columns.map((c) => [c.column, c]));
    assert.equal(byName.Design.status, 'NEW COLUMN');
    assert.equal(byName.Product.tags_changed, 3);        // chain vs CHAIN is not a change
    assert.equal(byName.MFG_Type.tags_changed, 1);
    assert.equal(byName.Categary.status, 'same');
    assert.equal(byName.NW.status, 'same');
});

test('product renames: a clean rename and a split', () => {
    const ring = result.renames.product.find((r) => r.old_value === 'RING LADIES');
    assert.equal(ring.kind, 'SPLIT');
    assert.equal(ring.proposed_new_value, 'FINGER RING LADIES');
    assert.equal(ring.common_pcs, 3);
    assert.equal(ring.share_pct, 66.7);
    assert.ok(!result.renames.product.some((r) => r.old_value === 'CHAIN'));
    const mfg = result.renames.mfg;
    assert.deepEqual(mfg.map((r) => [r.old_value, r.proposed_new_value, r.kind]), [['HANDMADE', 'HAND MADE', 'RENAME']]);
});

test('norms that lost their stock are flagged; inactive norms skipped', () => {
    const byName = Object.fromEntries(result.norms.map((n) => [n.name, n]));
    assert.equal(byName['Ring Ladies'].status, 'LOST MATCH');
    assert.equal(byName['Ring Ladies'].old_pcs, 3);
    assert.equal(byName['Ring Ladies'].new_pcs, 0);
    assert.equal(byName.Chain.status, 'ok');
    assert.equal(byName.Machine.parent_product, 'Chain');
    assert.equal(byName.Machine.new_pcs, 1);
    assert.equal(byName['Old Hidden'], undefined);
    assert.equal(result.norms[0].status, 'LOST MATCH');
});

test('unmapped categories and products without a norm are listed', () => {
    assert.deepEqual(result.unmappedCategories.map((c) => [c.category, c.bucket_now, c.pcs]), [['GOLD FANCY', 'others', 1]]);
    const unmatched = result.unmatchedProducts.map((p) => nameKey(p.product));
    assert.ok(unmatched.includes('FINGER RING LADIES'));
    assert.ok(unmatched.includes('BAND RING'));
    assert.ok(!unmatched.includes('CHAIN'));
});

test('values and totals per main category', () => {
    const kada = result.values.product.find((v) => v.value === 'KADA');
    assert.equal(kada.status, 'NEW ONLY');
    const dmd = result.values.product.find((v) => v.value === 'DMD RING');
    assert.equal(dmd.status, 'GONE NOW');
    const gold = result.totals.find((t) => t.main_category === 'gold-plain');
    assert.equal(gold.old_pcs, 4);
    assert.equal(gold.new_pcs, 5);
    assert.equal(gold.old_nw, 25.5);
    assert.equal(gold.new_nw, 30);
});

test('a missing source field yields empty sheets, not a crash', () => {
    const noMfg = buildComparison({ oldDate: 'a', newDate: 'b', oldColumns: ['Product'], newColumns: ['Product'],
        oldRows: [{ _tag_id: 'X', Product: 'A' }], newRows: [{ _tag_id: 'X', Product: 'B' }], norms: [{ id: 1, main_category: 'others', name: 'M', norm_type: 'mfg_type' }] });
    assert.deepEqual(noMfg.renames.mfg, []);
    assert.equal(noMfg.norms[0].status, 'SOURCE FIELD MISSING');
    assert.equal(noMfg.renames.product[0].proposed_new_value, 'B');
});
