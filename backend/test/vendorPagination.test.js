import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';

import { pool } from '../src/config/db.js';
import {
    exportVendors as exportVendorAccounts,
    listVendors as listVendorAccounts,
    lookupVendors,
} from '../src/controllers/vendor.controller.js';
import vendorRouter from '../src/routes/vendor.routes.js';
import * as vendorSvc from '../src/services/vendor.service.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';

const responseHarness = () => {
    const state = {
        status: 200,
        body: null,
        headers: {},
        ended: null,
    };
    const res = {
        status(code) {
            state.status = code;
            return res;
        },
        setHeader(name, value) {
            state.headers[String(name).toLowerCase()] = String(value);
            return res;
        },
        json(body) {
            state.body = body;
            return body;
        },
        end(body) {
            state.ended = body;
            return body;
        },
    };
    return { res, state };
};

test('vendor operational list stays fixed at PAGINATION_PAGE_SIZE and counts category filters server-side', async () => {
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
                perPage: PAGINATION_PAGE_SIZE,
                total: 125,
                pages: Math.ceil(125 / PAGINATION_PAGE_SIZE),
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
                PAGINATION_PAGE_SIZE,
                PAGINATION_PAGE_SIZE,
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
        assert.deepEqual(directDataCall.params, [PAGINATION_PAGE_SIZE, 0]);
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

test('vendor XLSX export reuses filters, returns every matching row, and excludes secrets', async () => {
    const originalQuery = pool.query;
    const calls = [];
    const rows = Array.from({ length: 17 }, (_, index) => ({
        id: 101 + index,
        vendor_name: index === 0 ? '\t=HYPERLINK("https://bad.example")' : `Vendor ${index + 1}`,
        contact_person: index === 0 ? ' +SUM(1,2)' : `Contact ${index + 1}`,
        email: index === 0 ? '-formula@example.com' : `vendor${index + 1}@example.com`,
        mobile: index === 0 ? '@SUM(1,2)' : `90000000${String(index).padStart(2, '0')}`,
        is_active: index !== 0,
        main_categories: index === 0 ? ['gold-plain', 'pjws'] : ['gold-plain'],
        last_login_at: index === 0 ? null : new Date('2026-07-22T18:30:00.000Z'),
        created_at: new Date('2026-07-23T00:00:00.000Z'),
        updated_at: new Date('2026-07-23T12:34:56.000Z'),
        password_hash: 'hash-secret-must-not-export',
        created_by_id: 999,
        updated_by_id: 1000,
    }));

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            return { rows, rowCount: rows.length };
        };

        const { res, state } = responseHarness();
        await exportVendorAccounts({
            query: {
                q: 'Acme',
                is_active: 'true',
                main_categories: 'gold-plain,pjws,gold-plain,not-a-category',
                page: '9',
                perPage: '1',
            },
        }, res);

        assert.equal(state.status, 200);
        assert.equal(
            state.headers['content-type'],
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        assert.match(state.headers['content-disposition'], /^attachment; filename="vendor-list-\d{4}-\d{2}-\d{2}\.xlsx"$/);
        assert.equal(Number(state.headers['content-length']), state.ended.length);
        assert.ok(Buffer.isBuffer(state.ended));

        assert.equal(calls.length, 1, 'export must use one unpaged data query');
        assert.deepEqual(calls[0].params, [
            '%Acme%',
            true,
            ['gold-plain', 'pjws'],
        ]);
        assert.match(calls[0].sql, /vendor_name ILIKE \$1/i);
        assert.match(calls[0].sql, /is_active = \$2/i);
        assert.match(calls[0].sql, /main_categories\s*&&\s*\$3::text\[\]/i);
        assert.doesNotMatch(calls[0].sql, /\bLIMIT\b|\bOFFSET\b|COUNT\(\*\)/i);
        assert.doesNotMatch(calls[0].sql, /password_hash|created_by|updated_by/i);

        const workbook = XLSX.read(state.ended, { type: 'buffer' });
        /* Report info (filters, IST generation time) comes first (SEC-19). */
        assert.deepEqual(workbook.SheetNames, ['Report info', 'Vendor List']);
        const sheetRows = XLSX.utils.sheet_to_json(workbook.Sheets['Vendor List'], {
            header: 1,
            defval: '',
        });
        assert.deepEqual(sheetRows[0], [
            'Vendor ID',
            'Vendor Name',
            'Contact Person',
            'Email',
            'Mobile',
            'Main Categories',
            'Status',
            'Last Login',
            'Created At',
            'Updated At',
        ]);
        assert.equal(sheetRows.length, 18, 'all 17 matching vendors must be exported');
        assert.match(sheetRows[1][1], /^'/, 'leading-whitespace formula text must be escaped');
        assert.match(sheetRows[1][2], /^'/, 'leading-whitespace plus formula text must be escaped');
        assert.match(sheetRows[1][3], /^'/, 'minus-prefixed formula text must be escaped');
        assert.match(sheetRows[1][4], /^'/, 'at-prefixed formula text must be escaped');
        assert.equal(sheetRows[1][5], 'Gold Plain, PJWS Jewellery');
        assert.equal(sheetRows[1][6], 'Inactive');
        assert.equal(sheetRows[1][7], '');
        assert.equal(sheetRows[1][8], '23-Jul-2026 05:30:00 IST');
        assert.equal(sheetRows[1][9], '23-Jul-2026 18:04:56 IST');

        /* Owner decision U139: the internal Vendor ID is a number cell, so the
           column sorts 1, 2, 10; Mobile is a code-like value and stays text. */
        const vendorSheet = workbook.Sheets['Vendor List'];
        for (let rowNumber = 2; rowNumber <= 18; rowNumber += 1) {
            const idCell = vendorSheet[`A${rowNumber}`];
            assert.equal(idCell?.t, 'n', `Vendor ID in row ${rowNumber} must be a number cell`);
            assert.equal(idCell.v, 99 + rowNumber, `Vendor ID in row ${rowNumber} must keep its value`);
            assert.equal(vendorSheet[`E${rowNumber}`]?.t, 's', `Mobile in row ${rowNumber} must stay a text cell`);
        }
        assert.equal(vendorSheet.E3.v, '9000000001', 'a mobile keeps every digit as text');

        /* Every sheet, Report info included, must stay free of secrets and audit IDs. */
        const workbookText = workbook.SheetNames
            .flatMap((name) => XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, defval: '' }).flat())
            .join(' | ');
        assert.doesNotMatch(workbookText, /hash-secret-must-not-export|999|1000/);
    } finally {
        pool.query = originalQuery;
    }
});

test('vendor XLSX route is ordered before /:id and has a narrower role guard', () => {
    const routeLayers = vendorRouter.stack.filter((layer) => layer.route);
    const routePaths = routeLayers.map((layer) => layer.route.path);
    assert.ok(routePaths.indexOf('/export.xlsx') < routePaths.indexOf('/:id'));

    const callGuard = (guard, role) => {
        let nextCalled = false;
        const { res, state } = responseHarness();
        guard({ user: { role } }, res, () => {
            nextCalled = true;
        });
        return { ...state, nextCalled };
    };

    const exportLayer = routeLayers.find((layer) => layer.route.path === '/export.xlsx');
    assert.ok(exportLayer?.route.methods.get);
    const exportGuard = exportLayer.route.stack[0].handle;
    for (const role of ['super_admin', 'admin', 'inventory']) {
        assert.equal(callGuard(exportGuard, role).nextCalled, true, `${role} should export`);
    }
    for (const role of ['branch_manager', 'manager', 'user', 'vendor']) {
        assert.equal(callGuard(exportGuard, role).status, 403, `${role} should not export`);
    }

    const listLayer = routeLayers.find((layer) => layer.route.path === '/' && layer.route.methods.get);
    assert.ok(listLayer);
    assert.equal(
        callGuard(listLayer.route.stack[0].handle, 'branch_manager').nextCalled,
        true,
        'existing branch_manager list permission must remain unchanged',
    );
});

test('vendor XLSX controller returns a calm error without leaking database details', async () => {
    const originalQuery = pool.query;
    const originalConsoleError = console.error;

    try {
        pool.query = async () => {
            throw new Error('database password leaked in raw error');
        };
        console.error = () => {};

        const { res, state } = responseHarness();
        await exportVendorAccounts({ query: {} }, res);

        assert.equal(state.status, 500);
        assert.deepEqual(state.body, {
            message: 'Unable to export the vendor list. Please try again.',
        });
        assert.doesNotMatch(JSON.stringify(state.body), /database|password|raw error/i);
        assert.equal(state.ended, null);
    } finally {
        pool.query = originalQuery;
        console.error = originalConsoleError;
    }
});
