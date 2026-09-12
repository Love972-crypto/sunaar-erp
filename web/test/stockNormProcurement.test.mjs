import assert from 'node:assert/strict';
import test from 'node:test';
import { buildNormCatalogUrl, normHasCoverage, normReturnUrl } from '../src/utils/stockNormProcurement.js';

const context = {
    main: 'gold-plain', product: { id: 12, name: 'BABY BANGLE' },
    branch: { id: 3, code: 'CHK', name: 'Sector 22' }, date: '2026-09-11',
};
const paramsOf = (url) => new URL(url, 'http://localhost').searchParams;

test('norm slab matches exact product with an exclusive nonfinal gram boundary', () => {
    const params = paramsOf(buildNormCatalogUrl({ ...context, slab: { id: 1, min_weight: 0, max_weight: 5 }, topSlabId: 2 }));
    assert.equal(params.get('product_name'), 'BABY BANGLE');
    assert.equal(params.get('net_weight_min'), '0');
    assert.equal(params.get('net_weight_max'), '5');
    assert.equal(params.get('range_max_exclusive'), 'true');
    assert.equal(params.get('norm_slab_id'), '1');
    assert.equal(params.get('branch_id'), '3');
});

test('final and point slabs retain inclusive upper boundaries', () => {
    for (const slab of [{ id: 2, min_weight: 5, max_weight: 10 }, { id: 1, min_weight: 5, max_weight: 5 }]) {
        const params = paramsOf(buildNormCatalogUrl({ ...context, slab, topSlabId: 2 }));
        assert.equal(params.get('range_max_exclusive'), 'false');
    }
});

test('diamond slabs use diamond carats and never gram bounds', () => {
    const params = paramsOf(buildNormCatalogUrl({ ...context, main: 'diamond-jewellery', slab: { id: 4, min_weight: 0.2, max_weight: 0.5 }, topSlabId: 5 }));
    assert.equal(params.get('carat_min'), '0.2');
    assert.equal(params.has('net_weight_min'), false);
});

test('category targets do not become per-item weight filters', () => {
    const params = paramsOf(buildNormCatalogUrl({ ...context, source: 'category' }));
    assert.equal(params.has('net_weight_min'), false);
    assert.equal(params.has('carat_min'), false);
    assert.equal(normReturnUrl(params), '/stock/cat-norms/gold-plain?product=12&date=2026-09-11');
});

test('MFG context is disclosed separately from exact catalogue filters', () => {
    const params = paramsOf(buildNormCatalogUrl({ ...context, source: 'mfg', mfgName: 'Casting' }));
    assert.equal(params.get('norm_mfg_name'), 'Casting');
    assert.equal(params.has('mfg_type'), false);
    assert.equal(normReturnUrl(params), '/stock/norms/gold-plain?product=12&date=2026-09-11&tab=mfg_type');
});

test('return links are confined to supported norm routes', () => {
    assert.equal(normReturnUrl(new URLSearchParams('master_category=https://example.com&norm_source=product')), null);
    assert.equal(normReturnUrl(new URLSearchParams('master_category=gold-plain&norm_source=../../outside')), null);
});

test('missing branch coverage cannot manufacture a shortage', () => {
    const grid = { branches: [{ id: 1 }, { id: 2 }], coverage: { 1: true, 2: false } };
    assert.equal(normHasCoverage(grid, 1), true);
    assert.equal(normHasCoverage(grid, 2), false);
    assert.equal(normHasCoverage(grid, 3), false);
    assert.equal(normHasCoverage(grid), false);
    assert.equal(normHasCoverage(null), false);
    assert.equal(normHasCoverage({ branches: [{ id: 1 }], coverage: { 1: true } }), true);
});
