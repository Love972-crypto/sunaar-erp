import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';

const freshNormService = (name) => import(`../src/services/norm.service.js?initialization-test=${name}`);

test('concurrent product/category reads share successful schema setup and never repeat DDL', async () => {
    const originalQuery = pool.query;
    const calls = [];
    try {
        pool.query = async (sql) => {
            calls.push(sql);
            return { rows: [], rowCount: 1 };
        };
        const service = await freshNormService('single-flight');
        await Promise.all(Array.from({ length: 5 }, () => service.ensureMfgSchema()).concat(
            Array.from({ length: 5 }, () => service.ensureCategoryNormSchema()),
        ));
        assert.equal(calls.filter((sql) => sql.includes('CREATE TABLE IF NOT EXISTS inventory.stock_norm_migrations')).length, 1);
        assert.equal(calls.filter((sql) => sql.includes('CREATE TABLE IF NOT EXISTS inventory.stock_cat_norm_values')).length, 1);
        const completedCalls = calls.length;
        await service.ensureMfgSchema();
        await service.ensureCategoryNormSchema();
        assert.equal(calls.length, completedCalls, 'warm reads must not acquire any schema locks');
    } finally { pool.query = originalQuery; }
});

test('a failed schema setup is retryable, including a failed final backfill check', async () => {
    const originalQuery = pool.query;
    try {
        const service = await freshNormService('retry');
        let fail = true;
        pool.query = async (sql) => {
            if (fail && sql.includes("flag = 'backfill_avg_weight_v1'")) throw Error('Temporary migration failure');
            return { rows: [], rowCount: 1 };
        };
        await assert.rejects(() => service.ensureMfgSchema(), /Temporary migration failure/);
        fail = false;
        await service.ensureMfgSchema();
        pool.query = async () => { throw Error('Successful setup must be cached'); };
        await service.ensureMfgSchema();
    } finally { pool.query = originalQuery; }
});

test('discovery reads one current snapshot, preserves blank buckets and shares concurrent requests', async () => {
    const originalQuery = pool.query;
    const calls = [];
    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (sql.includes('information_schema.columns')) return { rows: [{ column_name: 'Product' }], rowCount: 1 };
            if (sql.includes('MAX(snapshot_date)')) return { rows: [{ today: '2026-09-11', latest: '2026-09-11' }], rowCount: 1 };
            if (sql.includes('INSERT INTO stock_norm_products')) return { rows: [], rowCount: 3 };
            throw Error(`Unexpected discovery SQL: ${sql.slice(0, 80)}`);
        };
        const service = await freshNormService('discovery');
        await Promise.all(Array.from({ length: 5 }, () => service.autoDiscoverNames('gold-plain', 'product')));
        const inserts = calls.filter(({ sql }) => sql.includes('INSERT INTO stock_norm_products'));
        assert.equal(inserts.length, 1);
        assert.match(inserts[0].sql, /ss\.snapshot_date = \$3::date/);
        assert.match(inserts[0].sql, /COALESCE\(NULLIF\(UPPER\(TRIM/);
        assert.match(inserts[0].sql, /'\(BLANK\)'/);
        assert.match(inserts[0].sql, /ON CONFLICT .* DO NOTHING/);
        assert.deepEqual(inserts[0].params, ['gold-plain', 'product', '2026-09-11']);
        assert.ok(calls.every(({ sql }) => !/DELETE|UPDATE/.test(sql)), 'old configured products remain intact');
        const completedCalls = calls.length;
        await service.autoDiscoverNames('gold-plain', 'product');
        assert.equal(calls.length, completedCalls);
        service.invalidateDiscoveryCache('gold-plain');
        await service.autoDiscoverNames('gold-plain', 'product');
        assert.equal(calls.filter(({ sql }) => sql.includes('INSERT INTO stock_norm_products')).length, 2);
    } finally { pool.query = originalQuery; }
});
