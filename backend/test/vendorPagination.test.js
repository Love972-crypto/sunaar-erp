import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import {
    listVendors as listVendorAccounts,
    lookupVendors,
} from '../src/controllers/vendor.controller.js';
import * as vendorSvc from '../src/services/vendor.service.js';

const responseHarness = () => {
    const state = { status: 200, body: null };
    const res = {
        status(code) {
            state.status = code;
            return res;
        },
        json(body) {
            state.body = body;
            return body;
        },
    };
    return { res, state };
};

test('vendor operational list stays fixed at 15 and counts category filters server-side', async () => {
    const originalQuery = pool.query;

    try {
        for (const requestedPerPage of [undefined, 20, 100, 500]) {
            const calls = [];
            pool.query = async (sql, params = []) => {
                calls.push({ sql, params });
                if (/SELECT COUNT\(\*\)/i.test(sql)) {
                    return { rows: [{ total: 125 }], rowCount: 1 };
                }
                return { rows: [{ id: 1, vendor_name: 'Acme Jewels' }], rowCount: 1 };
            };

            const query = {
                page: '2',
                q: 'Acme',
                is_active: 'true',
                main_categories: 'gold-plain,pjws',
            };
            if (requestedPerPage !== undefined) query.perPage = String(requestedPerPage);

            const { res, state } = responseHarness();
            await listVendorAccounts({ query }, res);

            assert.equal(state.status, 200);
            assert.deepEqual(state.body.pagination, {
                page: 2,
                perPage: 15,
                total: 125,
                pages: 9,
            });

            const countCall = calls.find(({ sql }) => /SELECT COUNT\(\*\)/i.test(sql));
            const dataCall = calls.find(({ sql }) => /ORDER BY created_at/i.test(sql));
            assert.ok(countCall);
            assert.ok(dataCall);
            assert.match(countCall.sql, /main_categories\s*&&\s*\$3::text\[\]/);
            assert.match(dataCall.sql, /main_categories\s*&&\s*\$3::text\[\]/);
            assert.deepEqual(countCall.params, [
                '%Acme%',
                true,
                ['gold-plain', 'pjws'],
            ]);
            assert.deepEqual(dataCall.params, [
                '%Acme%',
                true,
                ['gold-plain', 'pjws'],
                15,
                15,
            ]);
        }

        const directCalls = [];
        pool.query = async (sql, params = []) => {
            directCalls.push({ sql, params });
            if (/SELECT COUNT\(\*\)/i.test(sql)) {
                return { rows: [{ total: 0 }], rowCount: 1 };
            }
            return { rows: [], rowCount: 0 };
        };

        await vendorSvc.listVendors();
        const directDataCall = directCalls.find(({ sql }) => /ORDER BY created_at/i.test(sql));
        assert.deepEqual(directDataCall.params, [15, 0]);
    } finally {
        pool.query = originalQuery;
    }
});

test('vendor lookup returns minimal sorted options without an operational page cap', async () => {
    const originalQuery = pool.query;
    const calls = [];
    const rows = [
        { id: 1, vendor_name: 'Acme Jewels', is_active: true, main_categories: ['gold-plain'] },
        { id: 2, vendor_name: 'Zenith Gems', is_active: false, main_categories: ['diamond-jewellery'] },
    ];

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            return { rows, rowCount: rows.length };
        };

        const { res, state } = responseHarness();
        await lookupVendors({ query: {} }, res);

        assert.equal(state.status, 200);
        assert.deepEqual(state.body, { data: rows });
        assert.equal(calls.length, 1);
        assert.deepEqual(calls[0].params, []);
        assert.match(calls[0].sql, /SELECT id, vendor_name, is_active, main_categories/i);
        assert.match(calls[0].sql, /ORDER BY is_active DESC, LOWER\(vendor_name\) ASC, id ASC/i);
        assert.doesNotMatch(calls[0].sql, /contact_person|email|mobile|password_hash/i);
        assert.doesNotMatch(calls[0].sql, /\bLIMIT\b|\bOFFSET\b/i);
    } finally {
        pool.query = originalQuery;
    }
});
