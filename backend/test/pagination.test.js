import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
    operationalPagination,
    paged,
    pagination,
    PAGINATION_PAGE_SIZE,
} from '../src/utils/pagination.js';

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

test('pagination supports an exact fixed page-size override', () => {
    for (const perPage of [undefined, 20, 100, 500]) {
        assert.deepEqual(
            pagination({ page: 2.9, perPage }, { fixedPerPage: 50 }),
            {
                page: 2,
                perPage: 50,
                limit: 50,
                offset: 50,
            },
        );
    }
});

test('operationalPagination ignores omitted, smaller, and larger page-size requests', () => {
    for (const query of [
        {},
        { perPage: 20 },
        { perPage: 50 },
        { perPage: 100 },
        { perPage: 5000 },
    ]) {
        assert.deepEqual(
            operationalPagination({ page: 2, ...query }),
            {
                page: 2,
                perPage: PAGINATION_PAGE_SIZE,
                limit: PAGINATION_PAGE_SIZE,
                offset: PAGINATION_PAGE_SIZE,
            },
        );
    }
});

test('operationalPagination normalizes a fractional page before calculating its offset', () => {
    assert.deepEqual(operationalPagination({ page: 2.9, perPage: 5000 }), {
        page: 2,
        perPage: PAGINATION_PAGE_SIZE,
        limit: PAGINATION_PAGE_SIZE,
        offset: PAGINATION_PAGE_SIZE,
    });
});

/* The page size is ONE owner setting (approved as fixed 15; currently the value
   below). It is not pinned here: every test derives from the constant. What is
   pinned is that it is a positive whole number and that the web mirror
   (web/src/constants/pagination.js) carries the same number, so the pager the
   screen draws always matches the page the server returns. */
test('canonical operational page size is one positive whole number, mirrored exactly by the web constant', async () => {
    assert.ok(Number.isSafeInteger(PAGINATION_PAGE_SIZE) && PAGINATION_PAGE_SIZE > 0);
    const web = await readFile(new URL('../../web/src/constants/pagination.js', import.meta.url), 'utf8');
    const match = web.match(/export const PAGINATION_PAGE_SIZE\s*=\s*(\d+)\s*;/);
    assert.ok(match, 'the web mirror declares PAGINATION_PAGE_SIZE as a literal number');
    assert.equal(Number(match[1]), PAGINATION_PAGE_SIZE, 'backend and web page sizes must be changed together');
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
