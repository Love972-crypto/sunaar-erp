import test from 'node:test';
import assert from 'node:assert/strict';
import { normMfgActorKey, mfgPieceInput, decodeMfgGrid, mfgDraftPayload, confirmMfgSave, retainedMfgContext, decodeMfgCurrent, applyMfgCurrent } from '../src/pages/stock/normMfgEditorModel.js';

const grid = () => ({ product: { id: 6, main_category: 'gold-plain' }, branches: [{ id: 4 }],
    slabs: [{ id: 7, product_id: 6 }], mfgTypes: [{ id: 20 }], values: { 20: { 7: { 4: 12 } } }, revisions: { 20: { 7: { 4: '2026-09-14T00:00:00.000001Z' } } } });

test('remount recovers actor/category product and date, prioritizing unresolved writes over newer drafts', () => {
    const row = (actor, main, product, date, saving, dirty, updated) => ({ queryKey: ['stock', 'mfg-editor', actor, main, product, date], state: { data: { saving, dirty }, dataUpdatedAt: updated } });
    const rows = [row('actor', 'gold-plain', '9', '2026-09-01', true, { cell: '0' }, 1),
        row('actor', 'gold-plain', '6', '2026-09-14', false, { cell: '5' }, 2),
        row('other', 'gold-plain', '8', '2026-09-14', true, {}, 3)];
    assert.deepEqual(retainedMfgContext(rows, 'actor', 'gold-plain'), { productId: '9', date: '2026-09-01' });
    assert.equal(retainedMfgContext(rows, 'actor', 'pjws'), null);
    assert.equal(retainedMfgContext([], 'actor', 'gold-plain'), null);
});

test('same principal representations preserve ownership while actor/role/showroom changes separate drafts', () => {
    const user = { account_type: 'admin', id: 8, role: 'branch_manager', branch_ids: [4, 2] };
    assert.equal(normMfgActorKey(user), normMfgActorKey({ ...user, id: '8', branch_ids: ['2', '4', '4'] }));
    for (const change of [{ id: 9 }, { role: 'admin' }, { account_type: 'vendor' }, { branch_ids: [2] }]) {
        assert.notEqual(normMfgActorKey(user), normMfgActorKey({ ...user, ...change }));
    }
});

test('blank editing is allowed but cannot save; explicit zero and maximum whole PCS remain distinct', () => {
    for (const text of ['', '0', '12', '2147483647']) assert.equal(mfgPieceInput(text), true);
    for (const value of [null, true, 2, '-1', '1.5', '1e2', ' 2', '2147483648', 'Infinity']) assert.equal(mfgPieceInput(value), false);
    assert.equal(mfgDraftPayload({ '20-7-4': '' }, grid()).items.length, 0);
    assert.match(mfgDraftPayload({ '20-7-4': '' }, grid()).errors['20-7-4'], /Use 0/);
    assert.deepEqual(mfgDraftPayload({ '20-7-4': '0' }, grid()), { items: [{ mfg_type_id: 20, slab_id: 7, branch_id: 4, norm_pcs: 0, expected_revision: '2026-09-14T00:00:00.000001Z' }], errors: {} });
});

test('draft cells must belong to the decoded product slabs, MFG types and current authorized showroom set', () => {
    for (const key of ['21-7-4', '20-8-4', '20-7-5', '20-7-4-extra']) {
        const result = mfgDraftPayload({ [key]: '10' }, grid());
        assert.equal(result.items.length, 0); assert.match(result.errors[key], /no longer belongs/);
    }
    for (const value of [true, false, null, undefined, {}, -1, 2.5, '']) assert.ok(mfgDraftPayload({ '20-7-4': value }, grid()).errors['20-7-4']);
});

test('read responses must identify the requested product/category and complete matrix collections', () => {
    assert.equal(decodeMfgGrid(grid(), '6', 'gold-plain').product.id, 6);
    for (const invalid of [null, {}, { ...grid(), product: { id: 9, main_category: 'gold-plain' } },
        { ...grid(), product: { id: 6, main_category: 'diamond-jewellery' } }, { ...grid(), branches: [{ id: 4 }, { id: '4' }] },
        { ...grid(), slabs: [{ id: 7, product_id: 9 }] }, { ...grid(), values: undefined }]) {
        assert.throws(() => decodeMfgGrid(invalid, 6, 'gold-plain'), /incomplete/);
    }
});

test('only an exact raw saved-count acknowledgement may clear a nonempty draft', () => {
    const expected = [{ mfg_type_id: 20, slab_id: 7, branch_id: 4, norm_pcs: 12 }];
    const cells = [{ ...expected[0], revision: '2026-09-14T00:00:00.000002Z' }];
    assert.doesNotThrow(() => confirmMfgSave({ saved: 1, cells }, expected));
    for (const invalid of [null, {}, { saved: '1' }, { saved: true }, { saved: 0 }, { saved: 3 }, { saved: 1.5 }, { saved: 1 },
        { saved: 1, cells: [{ ...cells[0], norm_pcs: 13 }] }, { saved: 1, cells: [{ ...cells[0], branch_id: 5 }] }]) {
        assert.throws(() => confirmMfgSave(invalid, expected), /not confirmed/);
    }
});

test('conflict review preserves explicit absence and requires every exact submitted cell once', () => {
    const expected = [{ mfg_type_id: 20, slab_id: 7, branch_id: 4, norm_pcs: 12 }];
    const current = [{ ...expected[0], norm_pcs: null, revision: null }];
    assert.equal(decodeMfgCurrent(current, expected), current);
    const before = grid(), after = applyMfgCurrent(before, current);
    assert.equal(before.values[20][7][4], 12); assert.equal(after.values[20][7][4], undefined); assert.equal(after.revisions[20][7][4], undefined);
    assert.equal(mfgDraftPayload({ '20-7-4': '0' }, after).items[0].expected_revision, null);
    for (const invalid of [[], [current[0], current[0]], [{ ...current[0], revision: '' }], [{ ...current[0], branch_id: 5 }]]) {
        assert.throws(() => decodeMfgCurrent(invalid, expected), /not confirmed/);
    }
});
