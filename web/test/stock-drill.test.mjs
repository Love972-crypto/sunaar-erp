import test from 'node:test';
import assert from 'node:assert/strict';
import { PAGINATION_PAGE_SIZE } from '../src/constants/pagination.js';
import { drillFilters, drillRowId, drillNumber, drillNumberTitle, drillValue, decodeDrillResponse } from '../src/components/stock/stockDrilldownModel.js';
const row = (branch, key = branch) => ({ id: String(key), snapshot_date: '2026-09-13', _branch_id: branch, _tag_id: 'SAME/TAG', NW: '1.2345678901234', Stock_Value: null });
const response = () => ({ date: '2026-09-13', category: 'gold-plain', rows: [row(1), row(2)], columns: ['NW', 'Stock_Value'],
    total: 2, branches: 2, sourceVersion: 'fixture', coverage: { branches: [{ branchId: 1 }, { branchId: 2 }] },
    pagination: { page: 1, perPage: PAGINATION_PAGE_SIZE, pages: 1, total: 2 }, metrics: { pieces: 2, netWeight: '2.4691357802468', carat: '0', stockValue: null } });
const expected = { cat: 'gold-plain', date: '2026-09-13', page: 1 };
test('canonical drill tuple preserves zero slab bounds and ignores irrelevant properties', () => {
    assert.deepEqual(drillFilters({ slabMin: 0, slabMax: '5.5', branchId: 2, product: ' RING ', ignored: 'secret' }),
        { product: 'RING', branchId: '2', slabMin: '0', slabMax: '5.5' });
});
/* 5-Oct-2026: a POS name ending in a tab or a no-break space is its own Category Norms row,
   so its drill keeps that character, as the SQL TRIM it is matched with does. */
test('a product or MFG name loses its edge spaces only; other filters still trim', () => {
    assert.deepEqual(drillFilters({ product: ' RING\t', mfgType: 'CAST\u00a0 ', branchCode: ' PRA\t' }),
        { product: 'RING\t', mfgType: 'CAST\u00a0', branchCode: 'PRA' });
});
test('same tag in two branches and distinct actual IDs do not collapse', () => {
    assert.notEqual(drillRowId(row(1)), drillRowId(row(2)));
    assert.notEqual(drillRowId(row(1)), drillRowId(row(1, 3)));
    assert.deepEqual(decodeDrillResponse(response(), expected), response());
});
test('strict read decoder rejects stale context, row identity/scope, schema and pagination', () => {
    for (const mutate of [r => { r.date = '2026-09-12'; }, r => { r.category = 'diamond'; }, r => { r.rows[0]._branch_id = 3; },
        r => { r.rows[0].id = null; }, r => { r.pagination.page = 2; }, r => { r.pagination.total = 3; },
        r => { r.pagination.perPage = 15; }, r => { r.sourceVersion = ''; }, r => { r.metrics.stockValue = undefined; },
        r => { r.columns.push('NW'); }, r => { r.rows[1] = r.rows[0]; }]) {
        const raw = response(); mutate(raw); assert.throws(() => decodeDrillResponse(raw, expected));
    }
});
test('unknown metrics remain unavailable and exact source digits survive display formatting', () => {
    for (const value of [null, undefined, '', true, 'not a number']) assert.equal(drillNumber(value), 'Not available');
    assert.equal(drillNumber('0'), '0'); assert.equal(drillValue(null, 'Stock_Value'), 'Not available');
    assert.equal(drillValue(null, 'Product'), '—');
    assert.equal(drillNumberTitle('9007199254740993.01', 'g'), '9,00,71,99,25,47,40,993.01 g');
    assert.equal(drillNumber('9'.repeat(400)), 'Large value');
    assert.equal(drillNumberTitle('9'.repeat(400), 'ct'), `${'9'.repeat(400)} ct`);
    assert.equal(drillValue('00123', 'Product'), '00123');
});
/* CLEANUP-R2-G7-FU3: the client export validator is gone with the client
   export (U245 made it a server workbook). decodeDrillResponse still refuses a
   page that repeats a row, which is the check that runs on every read. */
test('the live decoder, not a dropped export validator, rejects a repeated row', async () => {
    const module = await import('../src/components/stock/stockDrilldownModel.js');
    for (const name of ['validateDrillExport', 'drillSourceLabel']) assert.equal(module[name], undefined, name);
    assert.equal(typeof module.decodeDrillResponse, 'function');
});
