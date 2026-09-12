import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateNormOrderCapacity, assertNormOrderCapacity } from '../src/services/normOrderCapacity.service.js';

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const line = (quantity = 1, overrides = {}) => ({
    product_id: 101, name: 'RING', master_category: 'gold-plain', net_weight: '1.000', quantity, ...overrides,
});
const config = (overrides = {}) => ({
    norm_product_id: 1, name: 'RING', main_category: 'gold-plain',
    slab_id: 11, min_weight: '0', max_weight: '10', avg_weight: '1', norm_pcs: 100, ...overrides,
});
const stock = (pcs = 70, weight = '1', overrides = {}) => ({ main_category: 'gold-plain', name: 'RING', weight, pcs, ...overrides });
const commitment = (pcs = 20, weight = '1', overrides = {}) => stock(pcs, weight, { branch_id: 1, ...overrides });

const database = (options = {}) => {
    const calls = [];
    const client = { query: async (sql, params = []) => {
        calls.push({ sql, params });
        if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
        if (sql.includes('FROM core.v_active_branches')) return { rows: options.branch === null ? [] : [{ id: 1, active_since: '2026-01-01', ...options.branch }] };
        if (sql.includes('MAX(snapshot_date)')) return { rows: [{ snapshot_date: options.snapshotDate === undefined ? today() : options.snapshotDate }] };
        if (sql.includes('SELECT EXISTS')) return { rows: [{ covered: options.covered !== false }] };
        if (sql.includes('FROM inventory.stock_norm_products n')) return { rows: options.configs || [config()] };
        if (sql.includes('information_schema.columns')) {
            const column_name = sql.includes('item|product|article') ? 'Product' : sql.includes('carat|cts') ? 'Carat' : 'NW';
            return { rows: options.missingColumns ? [] : [{ column_name }] };
        }
        if (sql.includes('current_stock AS MATERIALIZED')) {
            if (options.stockError) throw Error('Stock database unavailable');
            return { rows: options.stock || [stock()] };
        }
        if (sql.includes('FROM vendors.orders')) return { rows: options.commitments || [commitment()] };
        throw Error(`Unexpected capacity SQL: ${sql.slice(0, 100)}`);
    } };
    return { client, calls };
};

test('norm 100 minus showroom 70 minus open 20 admits 10 and rejects 11 for every caller', async () => {
    for (const quantity of [10, 11]) {
        const { client } = database();
        const result = await evaluateNormOrderCapacity(client, { branchId: 1, lines: [line(quantity)] });
        assert.equal(result.allowed, quantity === 10);
        assert.equal(result.items[0].maxQuantity, 10);
        assert.equal(result.items[0].availablePcs, 10);
        assert.equal(result.items[0].availableWeight, 10);
        assert.equal(result.items[0].normWeight, 100);
    }
});

test('global transaction admission lock precedes reads and denial carries the current allowance', async () => {
    const { client, calls } = database();
    await assert.rejects(() => assertNormOrderCapacity(client, { branchId: 1, lines: [line(11)] }), (error) => {
        assert.equal(error.status, 409);
        assert.equal(error.code, 'NORM_CAPACITY_EXCEEDED');
        assert.equal(error.capacity.items[0].maxQuantity, 10);
        return true;
    });
    assert.match(calls[0].sql, /pg_advisory_xact_lock\(hashtext\('inventory\.norm_order_admission'\), 0\)/);
});

test('selected items share one slab allowance; splitting product lines cannot multiply it', async () => {
    for (const quantity of [5, 6]) {
        const { client } = database();
        const result = await evaluateNormOrderCapacity(client, { branchId: 1, lines: [line(quantity), line(quantity, { product_id: 102 })] });
        assert.equal(result.allowed, quantity === 5);
        assert.deepEqual(result.items.map((item) => item.maxQuantity), quantity === 5 ? [5, 5] : [4, 4]);
    }
});

test('actual item weight limits capacity even when more pieces fit the slab norm', async () => {
    const { client } = database();
    const result = await evaluateNormOrderCapacity(client, { branchId: 1, lines: [line(6, { net_weight: '2' })] });
    assert.equal(result.items[0].availablePcs, 10);
    assert.equal(result.items[0].availableWeight, 10);
    assert.equal(result.items[0].maxQuantity, 5);
    assert.equal(result.allowed, false);
});

test('different slabs share the displayed category auto-norm weight target', async () => {
    const { client, calls } = database({
        configs: [config({ max_weight: 5, norm_pcs: 10 }), config({ slab_id: 12, min_weight: 5, max_weight: 10, norm_pcs: 10, avg_weight: 5 })],
        stock: [stock(8, '1'), stock(8, '5')], commitments: [],
    });
    const result = await evaluateNormOrderCapacity(client, { branchId: 1, lines: [line(2, { net_weight: '4' }), line(1, { product_id: 102, net_weight: '9' })] });
    assert.equal(result.items[0].normWeight, 60);
    assert.equal(result.items[0].actualWeight, 48);
    assert.equal(result.items[0].availableWeight, 12);
    assert.equal(result.allowed, false);
    assert.ok(calls.every(({ sql }) => !sql.includes('stock_cat_norm_values')), 'legacy manual values cannot replace the displayed auto target');
});

test('slab boundaries are half-open, except the top maximum and point slabs', async () => {
    const configs = [config({ max_weight: 5 }), config({ slab_id: 12, min_weight: 5, max_weight: 10, avg_weight: 10 })];
    for (const [weight, slabId] of [['4.999', 11], ['5', 12], ['10', 12]]) {
        const { client } = database({ configs, stock: [], commitments: [] });
        const result = await evaluateNormOrderCapacity(client, { branchId: 1, lines: [line(1, { net_weight: weight })] });
        assert.equal(result.allowed, true);
        assert.equal(result.items[0].slabId, slabId);
    }
    const { client } = database({ configs: [config({ min_weight: 2, max_weight: 2, avg_weight: 2 })], stock: [], commitments: [] });
    assert.equal((await evaluateNormOrderCapacity(client, { branchId: 1, lines: [line(1, { net_weight: 2 })] })).allowed, true);
});

test('diamond capacity uses carat and never substitutes net/gross grams', async () => {
    const main_category = 'diamond-jewellery';
    const { client } = database({
        configs: [config({ main_category, avg_weight: '0.100', max_weight: '1' })],
        stock: [stock(70, '0.100', { main_category })], commitments: [commitment(20, '0.100', { main_category })],
    });
    const result = await evaluateNormOrderCapacity(client, { branchId: 1, lines: [line(10, {
        master_category: main_category, net_weight: '100', gross_weight: '200', diamond_carat: '0.100',
    })] });
    assert.equal(result.items[0].unit, 'ct');
    assert.equal(result.items[0].maxQuantity, 10);
    assert.equal(result.items[0].normWeight, 10);
    assert.equal(result.allowed, true);
});

test('decimal precision does not admit an extra piece at a small carat boundary', async () => {
    const main_category = 'diamond-jewellery';
    const { client } = database({
        configs: [config({ main_category, norm_pcs: 3, avg_weight: '0.100', max_weight: '1' })],
        stock: [stock(1, '0.100', { main_category })], commitments: [commitment(1, '0.100', { main_category })],
    });
    const result = await evaluateNormOrderCapacity(client, { branchId: 1, lines: [line(1, { master_category: main_category, diamond_carat: '0.100' })] });
    assert.equal(result.items[0].maxQuantity, 1);
    assert.equal(result.items[0].availableWeight, 0.1);
});

test('missing norm, missing branch cell, overlapping slabs and missing averages all deny orders', async () => {
    for (const [configs, code] of [
        [[], 'NORM_NOT_SET'],
        [[config({ norm_pcs: null })], 'NORM_NOT_SET'],
        [[config(), config({ slab_id: 12, min_weight: 0, max_weight: 3 })], 'AMBIGUOUS_NORM'],
        [[config({ avg_weight: null })], 'NORM_WEIGHT_NOT_SET'],
    ]) {
        const { client } = database({ configs });
        const result = await evaluateNormOrderCapacity(client, { branchId: 1, lines: [line()] });
        assert.equal(result.items[0].reasonCode, code);
        assert.equal(result.items[0].maxQuantity, 0);
    }
});

test('explicit zero norm remains configured and permits zero new pieces', async () => {
    const { client } = database({ configs: [config({ norm_pcs: 0, avg_weight: null })], stock: [], commitments: [] });
    const result = await evaluateNormOrderCapacity(client, { branchId: 1, lines: [line()] });
    assert.equal(result.items[0].reasonCode, 'NORM_CAPACITY_EXCEEDED');
    assert.equal(result.items[0].normPcs, 0);
    assert.equal(result.items[0].maxQuantity, 0);
});

test('historical, uncovered and pre-trading stock cannot be used to admit a current order', async () => {
    for (const [options, code] of [
        [{ snapshotDate: '2020-01-01' }, 'STALE_STOCK'],
        [{ covered: false }, 'MISSING_STOCK'],
        [{ branch: { active_since: null } }, 'BRANCH_NOT_TRADING'],
        [{ branch: { active_since: '2999-01-01' } }, 'BRANCH_NOT_TRADING'],
        [{ branch: null }, 'INACTIVE_BRANCH'],
    ]) {
        const { client } = database(options);
        const result = await evaluateNormOrderCapacity(client, { branchId: 1, lines: [line()] });
        assert.equal(result.covered, false);
        assert.equal(result.items[0].reasonCode, code);
        assert.equal(result.items[0].actualPcs, null);
    }
});

test('unassigned legacy commitments block only their matching product', async () => {
    const { client } = database({
        configs: [config(), config({ norm_product_id: 2, name: 'CHAIN', slab_id: 21 })],
        stock: [], commitments: [commitment(1, '1', { branch_id: null })],
    });
    const result = await evaluateNormOrderCapacity(client, { branchId: 1, lines: [line(), line(1, { product_id: 102, name: 'CHAIN' })] });
    assert.equal(result.items[0].reasonCode, 'UNASSIGNED_COMMITMENT');
    assert.equal(result.items[1].allowed, true);
});

test('a branch opening at tomorrow IST midnight is not admitted on its previous UTC date', async () => {
    const tomorrowMidnight = new Date(`${today()}T00:00:00+05:30`);
    tomorrowMidnight.setTime(tomorrowMidnight.getTime() + 24 * 60 * 60 * 1000);
    assert.equal(tomorrowMidnight.toISOString().slice(0, 10), today());
    const { client, calls } = database({ branch: { active_since: tomorrowMidnight } });
    const result = await evaluateNormOrderCapacity(client, { branchId: 1, lines: [line()] });
    assert.equal(result.items[0].reasonCode, 'BRANCH_NOT_TRADING');
    assert.equal(result.allowed, false);
    assert.equal(calls.length, 1);
});

test('commitment query reserves completed orders until verified, excludes drafts, and excludes the current order', async () => {
    const { client, calls } = database();
    await evaluateNormOrderCapacity(client, { branchId: 1, lines: [line()], excludeOrderId: 7 });
    const query = calls.find(({ sql }) => sql.includes('FROM vendors.orders'));
    assert.match(query.sql, /'pending_approval', 'sent_to_vendor', 'confirmed_by_vendor'/);
    assert.match(query.sql, /o\.status = 'completed'.*stock_receipt_verified_at.*IS NULL/s);
    assert.doesNotMatch(query.sql, /draft_cart|snapshot_date/);
    assert.match(query.sql, /o\.branch_id = \$1 OR o\.branch_id IS NULL/);
    assert.match(query.sql, /UPPER\(TRIM\(oi\.snapshot_name\)\) = r\.name/);
    assert.match(query.sql, /snapshot_master_category/);
    assert.equal(query.params[2], 7);
    /* completed_at appears only inside the NORM_RECEIPT_ENFORCED_FROM guard.
       With the variable unset ($4 IS NULL) the guard is a no-op, so EVERY
       unverified completed order still reserves capacity — the default must
       never quietly release legacy commitments. */
    assert.match(query.sql, /\$4::date IS NULL\s*\n?\s*OR COALESCE\(o\.completed_at, o\.created_at\) >= \$4::date/);
    assert.equal(query.params[3], null);
});

test('invalid measurements and database errors never become a zero-stock allowance', async () => {
    const invalid = database({ stock: [stock(70, null)] });
    assert.equal((await evaluateNormOrderCapacity(invalid.client, { branchId: 1, lines: [line()] })).items[0].reasonCode, 'INVALID_STOCK_WEIGHT');
    const failed = database({ stockError: true });
    await assert.rejects(() => evaluateNormOrderCapacity(failed.client, { branchId: 1, lines: [line()] }), /Stock database unavailable/);
});

test('zero stock or committed net weight and diamond carat block rather than undercount consumption', async () => {
    for (const category of ['gold-plain', 'diamond-jewellery']) {
        for (const source of ['stock', 'commitments']) {
            const options = {
                configs: [config({ main_category: category })], stock: [], commitments: [],
                [source]: [stock(1, '0.000', { main_category: category, branch_id: 1 })],
            };
            const { client } = database(options);
            const result = await evaluateNormOrderCapacity(client, {
                branchId: 1, lines: [line(1, { master_category: category, diamond_carat: '1.000' })],
            });
            assert.equal(result.allowed, false, `${category} ${source}`);
            assert.equal(result.items[0].reasonCode, 'INVALID_STOCK_WEIGHT');
            assert.equal(result.items[0].maxQuantity, 0);
            assert.equal(result.items[0].availableWeight, null);
        }
    }
});

test('branchless and fractional/negative requests fail before any SQL', async () => {
    for (const options of [
        { branchId: null, lines: [line()] },
        { branchId: 1, lines: [line(0.5)] },
        { branchId: 1, lines: [line(-1)] },
    ]) {
        const { client, calls } = database();
        await assert.rejects(() => evaluateNormOrderCapacity(client, options), (error) => error.status === 422);
        assert.equal(calls.length, 0);
    }
});
