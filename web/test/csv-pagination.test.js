import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchAllPages } from '../src/utils/csv.js';

test('export traverses a total-only response with a server-capped page size', async () => {
    const calls = [];
    const source = Array.from({ length: 120 }, (_, id) => ({ id, amount: id + 0.25 }));
    const result = await fetchAllPages(async args => {
        calls.push(args);
        return { page: args.page, perPage: 50, total: 120, rows: source.slice((args.page - 1) * 50, args.page * 50) };
    }, { from: '2026-08-01', branchCode: 'QA1' });
    assert.deepEqual(result, { rows: source, total: 120 });
    assert.deepEqual(calls.map(call => call.page), [1, 2, 3]);
    assert.ok(calls.every(call => call.from === '2026-08-01' && call.branchCode === 'QA1'));
});

test('nested pagination and dynamic columns survive multi-page export', async () => {
    const columns = [{ key: 'id' }];
    const result = await fetchAllPages(async ({ page }) => ({ rows: [{ id: page }], columns,
        pagination: { page, pages: 2, total: 2 } }));
    assert.deepEqual(result, { rows: [{ id: 1 }, { id: 2 }], total: 2, columns });
});

test('early empty page and an understated page count reject incomplete reports', async () => {
    await assert.rejects(fetchAllPages(async ({ page }) => ({ page, total: 3, rows: page === 1 ? [{ id: 1 }] : [] })), /before all records/);
    await assert.rejects(fetchAllPages(async () => ({ pages: 1, total: 3, rows: [{ id: 1 }] })), /before all records/);
});

test('moving totals and repeated page responses reject inconsistent reports', async () => {
    await assert.rejects(fetchAllPages(async ({ page }) => ({ page, total: page === 1 ? 3 : 4, rows: [{ id: page }] })), /changed during export/);
    await assert.rejects(fetchAllPages(async () => ({ page: 1, total: 3, rows: [{ id: 1 }] })), /pagination is inconsistent/);
});

test('empty and unpaged results are legitimate complete exports', async () => {
    assert.deepEqual(await fetchAllPages(async () => ({ rows: [], pages: 0, total: 0 })), { rows: [], total: 0 });
    assert.deepEqual(await fetchAllPages(async () => ({ rows: [{ id: 1 }] })), { rows: [{ id: 1 }], total: 1 });
});

test('invalid metadata and downstream failure never produce partial success', async () => {
    await assert.rejects(fetchAllPages(async () => ({ rows: [], total: 'bad' })), /pagination is inconsistent/);
    await assert.rejects(fetchAllPages(async ({ page }) => {
        if (page === 2) throw new Error('source unavailable');
        return { rows: [{ id: 1 }], total: 2 };
    }), /source unavailable/);
});
