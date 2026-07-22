import test from 'node:test';
import assert from 'node:assert/strict';

import { paged, pagination } from '../src/utils/pagination.js';

test('pagination defaults to page 1 with 50 records', () => {
    assert.deepEqual(pagination(), {
        page: 1,
        perPage: 50,
        limit: 50,
        offset: 0,
    });
});

test('pagination calculates a 50-record offset for page 2', () => {
    assert.deepEqual(pagination({ page: 2 }), {
        page: 2,
        perPage: 50,
        limit: 50,
        offset: 50,
    });
});

test('pagination normalizes invalid and below-minimum values', () => {
    assert.deepEqual(pagination({ page: 'invalid', perPage: 'invalid' }), {
        page: 1,
        perPage: 50,
        limit: 50,
        offset: 0,
    });
    assert.deepEqual(pagination({ page: -4, perPage: -8 }), {
        page: 1,
        perPage: 1,
        limit: 1,
        offset: 0,
    });
});

test('pagination caps the requested page size at 50', () => {
    assert.deepEqual(pagination({ page: 2, perPage: 500 }), {
        page: 2,
        perPage: 50,
        limit: 50,
        offset: 50,
    });
});

test('paged returns rows with complete pagination metadata', () => {
    const rows = [{ id: 1 }, { id: 2 }];

    assert.deepEqual(paged(rows, '125', { page: 2, perPage: 50 }), {
        data: rows,
        pagination: {
            page: 2,
            perPage: 50,
            total: 125,
            pages: 3,
        },
    });
});
