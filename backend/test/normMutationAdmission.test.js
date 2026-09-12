import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import {
    ensureMfgSchema, createProduct, bulkCreateProducts, updateProduct, deleteProduct,
    createSlab, updateSlab, deleteSlab, upsertValues, saveCategoryValues, saveMfgValues,
} from '../src/services/norm.service.js';

test('all norm writes share the order admission lock before changing their budget or bucket', async () => {
    const previousQuery = pool.query, previousConnect = pool.connect;
    const calls = [];
    let releases = 0;
    try {
        pool.query = async () => ({ rows: [], rowCount: 1 });
        await ensureMfgSchema();
        pool.connect = async () => ({
            query: async (sql, params) => { calls.push({ sql, params }); return { rows: [{ id: 1 }], rowCount: 1 }; },
            release: () => { releases += 1; },
        });
        const operations = [
            () => createProduct({ main_category: 'gold-plain', name: 'RING' }),
            () => bulkCreateProducts({ main_category: 'gold-plain', names: ['RING'] }),
            () => updateProduct(1, { name: 'CHAIN', is_active: true }),
            () => deleteProduct(1),
            () => createSlab({ product_id: 1, min_weight: 0, max_weight: 5, avg_weight: 2 }),
            () => updateSlab(1, { avg_weight: 1 }),
            () => deleteSlab(1),
            () => upsertValues([{ slab_id: 1, branch_id: 2, norm_pcs: 80 }]),
            () => saveCategoryValues([{ product_id: 1, branch_id: 2, norm_value: 80 }]),
            () => saveMfgValues([{ mfg_type_id: 1, slab_id: 1, branch_id: 2, norm_pcs: 80 }]),
        ];
        for (const operation of operations) {
            calls.length = 0;
            await operation();
            assert.equal(calls[0].sql, 'BEGIN');
            assert.match(calls[1].sql, /pg_advisory_xact_lock\(hashtext\('inventory\.norm_order_admission'\), 0\)/);
            assert.match(calls[2].sql, /INSERT INTO stock_|UPDATE stock_|DELETE FROM stock_/);
            assert.equal(calls.at(-1).sql, 'COMMIT');
        }
        assert.equal(releases, operations.length);
    } finally { pool.query = previousQuery; pool.connect = previousConnect; }
});

test('a norm decrease waits for in-flight admission and a failed edit rolls back before releasing', async () => {
    const previousConnect = pool.connect;
    const calls = [];
    let unlock, reachedLock, released = false;
    const holdingAdmission = new Promise((resolve) => { unlock = resolve; });
    const lockReached = new Promise((resolve) => { reachedLock = resolve; });
    try {
        pool.connect = async () => ({
            query: async (sql) => {
                calls.push(sql);
                if (sql.includes('pg_advisory_xact_lock')) { reachedLock(); await holdingAdmission; }
                if (sql.includes('INSERT INTO stock_norm_values')) throw Error('Norm write failed');
                return { rows: [], rowCount: 0 };
            },
            release: () => { released = true; },
        });
        const edit = upsertValues([{ slab_id: 1, branch_id: 2, norm_pcs: 80 }]);
        await lockReached;
        assert.equal(calls.length, 2, 'the new norm must not be written while an order is being admitted');
        unlock();
        await assert.rejects(() => edit, /Norm write failed/);
        assert.equal(calls.at(-1), 'ROLLBACK');
        assert.equal(released, true);
    } finally { pool.connect = previousConnect; }
});
