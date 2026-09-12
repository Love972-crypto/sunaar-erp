import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { listAll } from '../src/controllers/vendorProduct.controller.js';
import { listAllVendorProducts } from '../src/services/vendorProduct.service.js';

const clauses = {
    oldest: 'COALESCE(p.submitted_at, p.created_at) ASC, p.id ASC',
    newest: 'COALESCE(p.submitted_at, p.created_at) DESC, p.id DESC',
    vendor: "LOWER(COALESCE(v.vendor_name, '')) ASC, p.id ASC",
    pieces: 'COALESCE(p.stock_pcs, 0) DESC, p.id DESC',
    default: 'p.created_at DESC, p.id DESC',
};
const response = () => {
    const state = { status: 200, body: null };
    const res = { status(code) { state.status = code; return res; }, json(body) { state.body = body; return body; } };
    return { state, res };
};
const product = (id, extra = {}) => ({ id, status: 'submitted', active_order_count: 0, vendor_id: 7, ...extra });

async function withReadStub(rows, work) {
    const original = pool.query, calls = [];
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        assert.match(sql, /^\s*SELECT /, 'sort tests must only issue SELECT statements');
        if (/^\s*SELECT COUNT/.test(sql)) return { rows: [{ total: rows.length }] };
        const clause = sql.match(/ORDER BY ([^\n]+)\n\s*LIMIT/)?.[1].trim();
        const byDate = (a, b) => Date.parse(a.submitted_at || a.created_at) - Date.parse(b.submitted_at || b.created_at);
        const comparators = {
            [clauses.oldest]: (a, b) => byDate(a, b) || a.id - b.id,
            [clauses.newest]: (a, b) => byDate(b, a) || b.id - a.id,
            [clauses.vendor]: (a, b) => String(a.vendor_name || '').toLowerCase().localeCompare(String(b.vendor_name || '').toLowerCase()) || a.id - b.id,
            [clauses.pieces]: (a, b) => (b.stock_pcs ?? 0) - (a.stock_pcs ?? 0) || b.id - a.id,
            [clauses.default]: (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id,
        };
        assert.equal(typeof comparators[clause], 'function', `unexpected sort SQL: ${clause}`);
        const [limit, offset] = params.slice(-2);
        return { rows: [...rows].sort(comparators[clause]).slice(offset, offset + limit) };
    };
    try { return await work(calls); } finally { pool.query = original; }
}

test('FIFO orders the complete submitted queue before three fixed-15 pages, with created fallback and stable ties', async () => {
    const rows = Array.from({ length: 31 }, (_, index) => {
        const id = index + 1, submitted = new Date(Date.UTC(2026, 8, 1 + Math.floor(index / 2))).toISOString();
        return product(id, { submitted_at: id === 20 ? null : submitted, created_at: id === 20 ? submitted : new Date(Date.UTC(2026, 7, 32 - id)).toISOString() });
    });
    await withReadStub(rows, async calls => {
        const seen = [];
        for (const page of [1, 2, 3]) {
            const { res, state } = response();
            await listAll({ user: { role: 'admin' }, query: { sort: 'oldest', page: String(page), perPage: '100' } }, res);
            assert.equal(state.status, 200);
            assert.deepEqual(state.body.pagination, { page, perPage: 15, total: 31, pages: 3 });
            assert.deepEqual(state.body.applied_statuses, ['submitted']);
            seen.push(...state.body.data.map(row => row.id));
        }
        assert.deepEqual(seen, Array.from({ length: 31 }, (_, index) => index + 1));
        assert.equal(new Set(seen).size, 31);
        const dataCalls = calls.filter(call => /^\s*SELECT p\.id/.test(call.sql));
        assert.deepEqual(dataCalls.map(call => call.params.slice(-2)), [[15, 0], [15, 15], [15, 30]]);
        for (const call of dataCalls) assert(call.sql.includes(`ORDER BY ${clauses.oldest}`));
    });
});

test('newest uses submission time and descending ID rather than created time', async () => {
    const rows = [product(1, { submitted_at: '2026-09-02', created_at: '2026-08-03' }), product(2, { submitted_at: '2026-09-02', created_at: '2026-08-02' }), product(3, { submitted_at: null, created_at: '2026-09-01' })];
    await withReadStub(rows, async () => {
        const result = await listAllVendorProducts({ actorRole: 'inventory', sort: 'newest' });
        assert.deepEqual(result.rows.map(row => row.id), [2, 1, 3]);
    });
});

test('vendor and pieces sorting include deterministic ties and safe null values', async () => {
    const rows = [product(1, { vendor_name: 'Beta', stock_pcs: null }), product(2, { vendor_name: 'alpha', stock_pcs: 4 }), product(3, { vendor_name: 'Alpha', stock_pcs: 4 }), product(4, { vendor_name: null, stock_pcs: 0 })];
    await withReadStub(rows, async () => {
        const byVendor = await listAllVendorProducts({ actorRole: 'admin', sort: 'vendor' });
        assert.deepEqual(byVendor.rows.map(row => row.id), [4, 2, 3, 1]);
        const byPieces = await listAllVendorProducts({ actorRole: 'admin', sort: 'pieces' });
        assert.deepEqual(byPieces.rows.map(row => row.id), [3, 2, 4, 1]);
    });
});

test('missing, malformed and hostile sort inputs preserve the original catalogue order without SQL interpolation', async () => {
    for (const sort of [undefined, '', null, 'OLDEST', 'oldest; DROP TABLE vendors.products', ['oldest'], { value: 'oldest' }, true, 1, '__proto__', 'constructor']) {
        await withReadStub([], async calls => {
            const { res, state } = response();
            await listAll({ user: { role: 'admin' }, query: { sort, status: 'approved' } }, res);
            assert.equal(state.status, 200);
            const sql = calls.find(call => /^\s*SELECT p\.id/.test(call.sql)).sql;
            assert(sql.includes(`ORDER BY ${clauses.default}`));
            assert(!sql.includes('DROP TABLE'));
        });
    }
});

test('sort does not change filter parameters, status authorization, counts or pagination', async () => {
    await withReadStub([], async calls => {
        const query = { q: ' ring ', vendor_id: ['7', '8'], master_category: 'diamond-jewellery', status: 'submitted', page: '2' };
        for (const sort of ['oldest', 'newest', 'vendor', 'pieces']) {
            const { res, state } = response();
            await listAll({ user: { role: 'manager' }, query: { ...query, sort } }, res);
            assert.equal(state.status, 200);
            assert.deepEqual(state.body.applied_statuses, ['approved', 'ordered']);
        }
        const dataCalls = calls.filter(call => /^\s*SELECT p\.id/.test(call.sql));
        for (const call of dataCalls) {
            assert.deepEqual(call.params, dataCalls[0].params);
            assert.match(call.sql, /p\.status = ANY\(/);
            assert(call.params.some(value => Array.isArray(value) && value.includes('approved') && value.includes('ordered')));
            assert(call.params.some(value => Array.isArray(value) && value.includes(7) && value.includes(8)));
            assert.deepEqual(call.params.slice(-2), [15, 15]);
        }
        const counts = calls.filter(call => /^\s*SELECT COUNT/.test(call.sql));
        for (const count of counts) assert.deepEqual(count.params, dataCalls[0].params.slice(0, -2));
    });
});
