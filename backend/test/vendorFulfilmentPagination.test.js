import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as XLSX from 'xlsx';

import { pool } from '../src/config/db.js';
import {
    vendorExport as vendorExportController,
    vendorList,
} from '../src/controllers/fulfilment.controller.js';
import { exportVendorFulfilmentsXlsx } from '../src/services/fulfilment.service.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';

const responseHarness = () => {
    const state = { status: 200, body: null, headers: {} };
    const res = {
        status(code) {
            state.status = code;
            return res;
        },
        setHeader(name, value) {
            state.headers[name.toLowerCase()] = value;
            return res;
        },
        json(body) {
            state.body = body;
            return body;
        },
        end(body) {
            state.body = body;
            return body;
        },
    };
    return { res, state };
};

test('vendor advance-order register fixes omitted, 10, 50, and 200 requests at the fixed PAGINATION_PAGE_SIZE', async () => {
    const originalQuery = pool.query;
    const calls = [];

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/CREATE\s+SCHEMA\s+IF\s+NOT\s+EXISTS\s+orders/i.test(sql)) {
                return { rows: [], rowCount: 0 };
            }
            if (/^\s*SELECT\s+COUNT\(\*\)::int\s+AS\s+total/i.test(sql)) {
                return { rows: [{ total: 123 }], rowCount: 1 };
            }
            if (/LIMIT\s+\$3\s+OFFSET\s+\$4/i.test(sql)) {
                return {
                    rows: [{ id: 9, stage: 'sent_to_vendor', requested_category: null }],
                    rowCount: 1,
                };
            }
            throw new Error(`Unexpected SQL in vendor fulfilment pagination test: ${sql}`);
        };

        for (const expected of [
            { page: 1, perPage: undefined, offset: 0 },
            { page: 2, perPage: 10, offset: PAGINATION_PAGE_SIZE },
            { page: 3, perPage: 50, offset: 2 * PAGINATION_PAGE_SIZE },
            { page: 4, perPage: 200, offset: 3 * PAGINATION_PAGE_SIZE },
        ]) {
            calls.length = 0;
            const query = { status: 'confirm', page: String(expected.page) };
            if (expected.perPage !== undefined) query.perPage = String(expected.perPage);
            const { res, state } = responseHarness();

            await vendorList({
                user: { role: 'vendor', sub: 7 },
                query,
            }, res);

            assert.equal(state.status, 200);
            assert.equal(state.body.page, expected.page);
            assert.equal(state.body.perPage, PAGINATION_PAGE_SIZE);
            assert.equal(state.body.total, 123);
            assert.equal(state.body.pages, Math.ceil(123 / PAGINATION_PAGE_SIZE));
            assert.equal(state.body.rows[0]?.id, 9);

            const countCall = calls.find(({ sql }) => /^\s*SELECT\s+COUNT\(\*\)::int\s+AS\s+total/i.test(sql));
            const dataCall = calls.find(({ sql }) => /LIMIT\s+\$3\s+OFFSET\s+\$4/i.test(sql));
            assert.deepEqual(countCall.params, [7, ['sent_to_vendor']]);
            assert.deepEqual(dataCall.params, [7, ['sent_to_vendor'], PAGINATION_PAGE_SIZE, expected.offset]);
        }
    } finally {
        pool.query = originalQuery;
    }
});

test('vendor XLSX export is ownership-scoped, filtered, unpaged, safe, and parseable', async () => {
    const originalQuery = pool.query;
    const calls = [];

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/CREATE\s+SCHEMA\s+IF\s+NOT\s+EXISTS\s+orders/i.test(sql)) {
                return { rows: [], rowCount: 0 };
            }
            if (/SELECT\s+f\.id,\s*f\.fy_year/i.test(sql)) {
                return {
                    rows: [{
                        id: 81,
                        fy_year: 2026,
                        branch_code: '  +SUM(1,2)',
                        order_id: 49,
                        order_no: ' \t=2+2',
                        stage: 'rejected_by_vendor',
                        sent_at: '2026-07-22T20:30:00.000Z',
                        confirmed_at: null,
                        rejected_at: '2026-07-23T01:00:00.000Z',
                        dispatched_at: null,
                        inventory_remark: '\u00a0=HYPERLINK("https://bad.example")',
                        requested_category: 'diamond',
                        gross_weight_min: null,
                        gross_weight_max: null,
                        net_weight_min: null,
                        net_weight_max: null,
                        gold_carat: '18K',
                        diamond_color: 'F',
                        diamond_clarity: 'VVS2',
                        gold_color: 'White',
                        diamond_carat_min: '0.5',
                        diamond_carat_max: '0.75',
                        product: '\r@unsafe-product',
                        order_date: '2026-07-20',
                        delivery_date: '2026-08-02',
                        total_order_wt: '8.125',
                        weight_range: '=7-9',
                        size: '-14',
                        qty: 1,
                        dest_branch_name: '\n-unsafe-showroom',
                        photo_count: 2,
                        customer_name: 'customer-secret',
                        rso_name: 'rso-secret',
                        goldrate: 70000,
                        src_vendor_name: 'source-vendor-secret',
                        notification_error: 'smtp-secret',
                    }],
                    rowCount: 1,
                };
            }
            throw new Error(`Unexpected SQL in vendor fulfilment export test: ${sql}`);
        };

        const { res, state } = responseHarness();
        await vendorExportController({
            user: { role: 'vendor', sub: '7' },
            query: { status: 'history', vendor_id: '999' },
        }, res);

        assert.equal(state.status, 200);
        assert.ok(Buffer.isBuffer(state.body));
        assert.equal(
            state.headers['content-type'],
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        assert.match(
            state.headers['content-disposition'],
            /^attachment; filename="vendor-advance-orders-history-\d{4}-\d{2}-\d{2}\.xlsx"$/,
        );
        assert.equal(state.headers['content-length'], state.body.length);

        const dataCall = calls.find(({ sql }) => /SELECT\s+f\.id,\s*f\.fy_year/i.test(sql));
        assert.ok(dataCall, 'export must issue the shared vendor fulfilment row query');
        assert.deepEqual(dataCall.params, [7, ['rejected_by_vendor', 'dispatched']]);
        assert.doesNotMatch(dataCall.sql, /\bLIMIT\b|\bOFFSET\b/i, 'export query must not paginate matching rows');
        assert.doesNotMatch(
            dataCall.sql,
            /\bcustomer\b|\brso\b|\bgoldrate\b|\bsrc_vendor\b|\bnotification_error\b/i,
            'vendor export query must select vendor-safe fields only',
        );

        const workbook = XLSX.read(state.body, { type: 'buffer' });
        /* Report info (scope, filters, IST generation time) comes first (SEC-19). */
        assert.deepEqual(workbook.SheetNames, ['Report info', 'Advance Orders']);
        const sheetRows = XLSX.utils.sheet_to_json(workbook.Sheets['Advance Orders'], {
            header: 1,
            raw: true,
        });
        assert.equal(sheetRows.length, 2);
        const headers = sheetRows[0];
        const exported = Object.fromEntries(headers.map((header, index) => [header, sheetRows[1][index]]));

        assert.match(exported['Order No'], /^'/);
        assert.match(exported['Branch Code'], /^'/);
        assert.match(exported.Showroom, /^'/);
        assert.match(exported.Product, /^'/);
        assert.match(exported['Weight Range'], /^'/);
        assert.match(exported.Size, /^'/);
        assert.match(exported['Instructions / Remark'], /^'/);
        assert.equal(exported.FY, '2026-27');
        assert.equal(exported['Order Weight (g)'], 8.125);
        assert.equal(exported.Quantity, 1);
        assert.equal(exported.Photos, 2);
        assert.match(exported['Sent (IST)'], /23 Jul 2026/);
        assert.equal(exported.Stage, 'Rejected by vendor');

        /* Every sheet, Report info included, must stay free of staff-only fields. */
        const flattened = workbook.SheetNames
            .flatMap((name) => XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, raw: true }).flat())
            .join('|');
        for (const forbidden of [
            'customer-secret',
            'rso-secret',
            '70000',
            'source-vendor-secret',
            'smtp-secret',
        ]) {
            assert.doesNotMatch(flattened, new RegExp(forbidden));
        }
    } finally {
        pool.query = originalQuery;
    }
});

test('vendor XLSX export rejects non-vendors at the service boundary before querying', async () => {
    const originalQuery = pool.query;
    let queryCalled = false;
    try {
        pool.query = async () => {
            queryCalled = true;
            throw new Error('database should not be reached');
        };
        await assert.rejects(
            () => exportVendorFulfilmentsXlsx({
                user: { role: 'inventory', sub: 7 },
                status: 'all',
            }),
            (error) => error.status === 403 && error.message === 'Vendor only.',
        );
        assert.equal(queryCalled, false);
    } finally {
        pool.query = originalQuery;
    }
});

test('vendor XLSX controller returns a calm error without exposing internals', async () => {
    const originalQuery = pool.query;
    const originalConsoleError = console.error;
    try {
        pool.query = async () => {
            throw new Error('database-password=do-not-expose');
        };
        console.error = () => {};
        const { res, state } = responseHarness();
        await vendorExportController({
            user: { role: 'vendor', sub: 7 },
            query: { status: 'all' },
        }, res);
        assert.equal(state.status, 500);
        assert.deepEqual(state.body, { message: 'Something went wrong.' });
        assert.doesNotMatch(JSON.stringify(state.body), /password|do-not-expose/i);
    } finally {
        pool.query = originalQuery;
        console.error = originalConsoleError;
    }
});

test('vendor XLSX route is guarded by the vendor-only middleware', async () => {
    const routes = await readFile(new URL('../src/routes/advanceOrders.routes.js', import.meta.url), 'utf8');
    assert.match(
        routes,
        /router\.get\s*\(\s*'\/fulfilment\/vendor\/export\.xlsx'\s*,\s*(?:requireExport\('vendorFulfilment'\)\s*,\s*)?allowVendor\s*,\s*ful\.vendorExport\s*\)/,
    );
});
